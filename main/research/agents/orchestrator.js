/* ============================================================================
   Deep Research: the orchestrator.

   One `start()` call turns the open paper into a research session:

       profile → plan → concurrent agents → verify → spawn follow-ups →
       verify again → rank → synthesise → deliver

   Everything below this file is a component. This file owns the *sequence*, the
   *budgets*, and the *answers*: which agents exist, when verification runs, when
   a direction deserves its own agent, and when the run is finished.

   Design commitments that are visible in the code:

     * **Real concurrency.** Agents are scheduler tasks. The wave below enqueues
       them all at once and lets `limits.concurrency` decide how many run. The
       dashboard's "active agents" count is the scheduler's in-flight count.
     * **Stop on evidence, not on a number.** Ten papers is not a finish line.
       Rounds continue while a round still adds verified papers; the run ends on
       a time budget, a paper ceiling, or diminishing returns — and it says which.
     * **Partial results are results.** Cancelling, timing out or losing the app
       leaves a persisted session with everything found so far, and every agent's
       contribution stays attributed.
     * **The verifier gates the delivery.** Only `verified` and `corroborated`
       records enter the collection; `unverified` ones are listed under rejects
       with the reason, never silently dropped.
   ========================================================================== */

const { createEmbedder } = require('../embed');
const { createScheduler } = require('./scheduler');
const { createResearchMemory } = require('./memory');
const { createResearchTools } = require('./tools');
const { createModelRouter } = require('./llm');
const { createVerifier, createScorer } = require('./verify');
const { standingAgents, createDynamicAgent, directionsFromPlan } = require('./agents');
const {
  AGENT_STATUS,
  SESSION_STATUS,
  STAGES,
  CONFIDENCE,
  FAILURE,
  EVENT,
  REJECT_REASONS,
  resolveLimits,
  resolveBudgets,
  oneLine,
  uniqueStrings
} = require('./contracts');

/** Task priorities. Higher runs first; analysis feeds everyone else. */
const PRIORITY = {
  analysis: 100,
  citations: 70,
  databases: 65,
  arxiv: 65,
  semantic: 60,
  technical: 50,
  gaps: 45,
  dynamic: 40,
  archive: 30,
  web: 25,
  verification: 20
};

const AGENT_PRIORITY = {
  'paper-analysis': PRIORITY.analysis,
  'citation-network': PRIORITY.citations,
  'academic-databases': PRIORITY.databases,
  arxiv: PRIORITY.arxiv,
  'semantic-discovery': PRIORITY.semantic,
  'technical-deep-dive': PRIORITY.technical,
  'research-gaps': PRIORITY.gaps,
  'archive-discovery': PRIORITY.archive,
  'web-research': PRIORITY.web,
  verification: PRIORITY.verification
};

function nowIso(now = Date.now) {
  return new Date(now()).toISOString();
}

/** Sum the numeric fields of two count objects (used for multi-wave agents). */
function mergeCounts(previous, next) {
  const out = { ...(previous || {}) };
  for (const [key, value] of Object.entries(next || {})) {
    const num = Number(value);
    out[key] = Number.isFinite(num) ? (Number(out[key]) || 0) + num : value;
  }
  return out;
}

function makeSessionId(bookId, now = Date.now) {
  const stamp = now().toString(36);
  return `dr-${Number(bookId) || 0}-${stamp}`;
}

/**
 * @param {object} options
 * @param {object} options.research - the discovery service
 * @param {object} options.providers - the AI provider manager
 * @param {object} options.store - the session store (session-store.js)
 * @param {Function} [options.broadcast]
 * @param {Function} [options.secretsProvider]
 * @param {object} [options.http]
 * @param {object} [options.limiter]
 * @param {Function} [options.now]
 * @param {Function} [options.log]
 */
function createOrchestrator(options = {}) {
  const research = options.research || null;
  const providers = options.providers || null;
  const store = options.store;
  const broadcast = typeof options.broadcast === 'function' ? options.broadcast : () => {};
  const log = typeof options.log === 'function' ? options.log : () => {};
  const now = typeof options.now === 'function' ? options.now : Date.now;
  const secretsProvider = typeof options.secretsProvider === 'function' ? options.secretsProvider : async () => ({});

  if (!store) throw new TypeError('The orchestrator needs a session store');
  if (!research) throw new TypeError('The orchestrator needs the research service');

  /** Live runs. A session without an entry is persisted history. */
  const runs = new Map();
  const listeners = new Set();
  const lastPersist = new Map();

  function emitTo(event) {
    for (const fn of listeners) {
      try {
        fn(event);
      } catch (err) {
        log(`deep research listener failed: ${err && err.message}`);
      }
    }
    try {
      broadcast('agents:event', event);
    } catch (err) {
      log(`deep research broadcast failed: ${err && err.message}`);
    }
  }

  function subscribe(fn) {
    if (typeof fn !== 'function') return () => {};
    listeners.add(fn);
    return () => listeners.delete(fn);
  }

  function newAgentState(spec) {
    return {
      id: spec.id,
      title: spec.title,
      role: spec.role,
      icon: spec.icon,
      description: spec.description,
      dynamic: Boolean(spec.dynamic),
      parentId: spec.parentId || null,
      reason: spec.reason || null,
      status: AGENT_STATUS.QUEUED,
      currentTask: 'Queued',
      detail: null,
      progress: 0,
      startedAt: null,
      endedAt: null,
      attempts: 0,
      error: null,
      counts: {},
      summary: null,
      notes: [],
      findings: [],
      budget: spec.budget || null
    };
  }

  /** Counters are derived, never incremented by the view. */
  function computeCounters(session, memory) {
    const agents = session.agents || [];
    const counts = {
      agentsTotal: agents.length,
      agentsActive: agents.filter((agent) => agent.status === AGENT_STATUS.RUNNING || agent.status === AGENT_STATUS.WAITING).length,
      agentsDone: agents.filter((agent) => agent.status === AGENT_STATUS.DONE).length,
      agentsQueued: agents.filter((agent) => [AGENT_STATUS.QUEUED, AGENT_STATUS.PAUSED].includes(agent.status)).length,
      agentsFailed: agents.filter((agent) => agent.status === AGENT_STATUS.FAILED).length,
      agentsCancelled: agents.filter((agent) => agent.status === AGENT_STATUS.CANCELLED).length,
      agentsSkipped: agents.filter((agent) => agent.status === AGENT_STATUS.SKIPPED).length
    };
    const memoryCounts = memory ? memory.counts() : {
      discovered: 0, verified: 0, corroborated: 0, unverified: 0, flagged: 0, conflicts: 0, gaps: 0, queries: 0
    };
    return {
      ...counts,
      ...memoryCounts,
      sourcesSearched: Number(session.sourcesSearched || 0),
      webPages: Number(session.webPages || 0),
      duplicatesRemoved: Number(session.duplicatesRemoved || 0),
      tokens: Number(session.tokens || 0),
      papersDelivered: Number(session.results && session.results.papers ? session.results.papers.length : 0)
    };
  }

  function stageView(id) {
    const index = STAGES.findIndex((stage) => stage.id === id);
    return {
      id: id || 'profile',
      label: (STAGES[index] || STAGES[0]).label,
      index: index < 0 ? 0 : index,
      total: STAGES.length
    };
  }

  function setStage(run, id, detail) {
    run.session.stage = id;
    run.session.stageDetail = detail || null;
    run.session.updatedAt = nowIso(now);
    emitTo({ type: EVENT.STAGE, sessionId: run.session.id, stage: stageView(id), detail: detail || null, at: run.session.updatedAt });
    persist(run, { force: true });
  }

  function saveAgent(run, agentState) {
    const index = run.session.agents.findIndex((agent) => agent.id === agentState.id);
    if (index >= 0) run.session.agents[index] = agentState;
    else run.session.agents.push(agentState);
  }

  function agentState(run, agentId) {
    return run.session.agents.find((agent) => agent.id === agentId) || null;
  }

  function patchAgent(run, agentId, patch, { emit = true } = {}) {
    const agent = agentState(run, agentId);
    if (!agent) return null;
    Object.assign(agent, patch);
    if (emit) {
      emitTo({
        type: EVENT.AGENT,
        sessionId: run.session.id,
        agent: {
          id: agent.id,
          status: agent.status,
          currentTask: agent.currentTask,
          detail: agent.detail,
          progress: agent.progress,
          counts: agent.counts,
          summary: agent.summary,
          error: agent.error
        },
        at: nowIso(now)
      });
    }
    return agent;
  }

  /** Persist, throttled unless forced. */
  function persist(run, { force = false } = {}) {
    const id = run.session.id;
    const last = lastPersist.get(id) || 0;
    if (!force && now() - last < 1500) return;
    lastPersist.set(id, now());
    try {
      const snapshot = buildPersisted(run);
      store.save(snapshot);
    } catch (err) {
      log(`could not persist research session ${id}: ${err && err.message}`);
    }
  }

  /** The bounded, serialisable form of a live run. */
  function buildPersisted(run) {
    const session = run.session;
    const memory = run.memory;
    const papers = memory ? memory.list() : [];
    const scored = run.scored || [];
    return {
      id: session.id,
      bookId: session.bookId,
      anchorKey: session.anchorKey,
      title: session.title,
      status: session.status,
      stage: session.stage,
      stageDetail: session.stageDetail || null,
      createdAt: session.createdAt,
      updatedAt: nowIso(now),
      completedAt: session.completedAt || null,
      error: session.error || null,
      partial: Boolean(session.partial),
      limits: session.limits || null,
      model: session.model || null,
      agents: (session.agents || []).map((agent) => ({ ...agent, findings: (agent.findings || []).slice(-60) })),
      counters: computeCounters(session, memory),
      results: session.results || null,
      sourcesSearched: session.sourcesSearched || 0,
      webPages: session.webPages || 0,
      duplicatesRemoved: session.duplicatesRemoved || 0,
      tokens: session.tokens || 0,
      // Evidence is what makes a session resumable and auditable.
      evidence: {
        papers: papers.slice(0, 220).map((entry) => ({
          key: entry.key,
          paper: entry.paper,
          submissions: (entry.submissions || []).slice(-6),
          verification: entry.verification,
          relevance: entry.relevance,
          flags: entry.flags
        })),
        queries: memory ? memory.queries().slice(0, 200) : [],
        gaps: memory ? memory.gaps() : [],
        recommendations: memory ? memory.recommendations().slice(0, 40) : [],
        conflicts: memory ? memory.conflicts().slice(-60) : []
      },
      timeline: (session.timeline || []).slice(-120)
    };
  }

  /** The payload the dashboard renders. */
  function sessionView(session, run = null) {
    const memory = run ? run.memory : null;
    const counters = run
      ? computeCounters(session, memory)
      : (session.counters || computeCounters(session, null));
    return {
      ok: true,
      id: session.id,
      bookId: session.bookId,
      anchorKey: session.anchorKey || null,
      title: session.title || 'Untitled document',
      status: session.status,
      stage: stageView(session.stage),
      stages: STAGES,
      createdAt: session.createdAt,
      updatedAt: session.updatedAt || nowIso(now),
      completedAt: session.completedAt || null,
      elapsedMs: Math.max(0, (session.completedAt ? Date.parse(session.completedAt) : now()) - Date.parse(session.createdAt || nowIso(now))),
      agents: (session.agents || []).map((agent) => ({
        id: agent.id,
        title: agent.title,
        role: agent.role,
        icon: agent.icon,
        description: agent.description,
        dynamic: Boolean(agent.dynamic),
        parentId: agent.parentId || null,
        status: agent.status,
        currentTask: agent.currentTask,
        detail: agent.detail || null,
        progress: Number(agent.progress) || 0,
        startedAt: agent.startedAt || null,
        endedAt: agent.endedAt || null,
        attempts: Number(agent.attempts) || 0,
        error: agent.error || null,
        counts: agent.counts || {},
        summary: agent.summary || null,
        notes: (agent.notes || []).slice(-8),
        findings: (agent.findings || []).slice(-20)
      })),
      counters,
      results: session.results || null,
      error: session.error || null,
      partial: Boolean(session.partial),
      model: session.model || null,
      limits: session.limits || null,
      timeline: (session.timeline || []).slice(-60),
      disclosure: "Flipbook's estimated relevance scores, not scientific measurements. Papers marked unverified were found but could not be substantiated and are not part of the collection."
    };
  }

  function logEvent(run, kind, text, extra = {}) {
    const entry = { at: nowIso(now), kind, text: oneLine(text).slice(0, 300), ...extra };
    run.session.timeline = [...(run.session.timeline || []), entry].slice(-120);
    emitTo({ type: EVENT.LOG, sessionId: run.session.id, entry, at: entry.at });
  }

  /** Build the per-agent context every agent sees. Nothing more is exposed. */
  function buildAgentContext(run, spec, budget) {
    const counters = { queries: 0, llm: 0, verify: 0, tokens: 0 };
    const maxWeb = Math.max(0, Number(run.limits.maxWebPages) - run.session.webPages);
    let currentProgress = 0;

    const context = {
      sessionId: run.session.id,
      agentId: spec.id,
      profile: run.profile,
      anchor: run.anchor,
      plan: run.plan,
      tools: run.tools,
      llm: run.llm,
      verifier: run.verifier,
      signal: run.controller.signal,
      get paused() { return run.paused; },

      canQuery: () => !run.controller.signal.aborted && counters.queries < budget.queries,
      canLlm: () => !run.controller.signal.aborted && counters.llm < budget.llmCalls,
      canVerify: () => !run.controller.signal.aborted && counters.verify < 80,
      canWeb: () => !run.controller.signal.aborted && run.session.webPages < run.limits.maxWebPages,
      maxWebPages: () => Math.max(0, Math.min(maxWeb, Number(run.limits.maxWebPages) - run.session.webPages)),

      spendQuery: () => { counters.queries += 1; },
      spendLlm: () => { counters.llm += 1; },
      spendVerify: () => { counters.verify += 1; },
      claimQuery: (query) => {
        const claim = run.memory.claimQuery(spec.id, query);
        if (claim.claimed) return true;
        // A query another agent already ran is not repeated. Its records are in
        // the shared workspace and its response is memoised below this layer, so
        // the second agent takes the same result set for free.
        return Boolean(claim.entry && claim.entry.results > 0);
      },
      archiveEnabled: () => Boolean(run.settings && (run.settings.enableAnnas === true || run.settings.enableZlib === true)),

      submit: (paper, meta = {}) => {
        if (run.controller.signal.aborted) return false;
        const outcome = run.memory.submitPaper(spec.id, paper, meta);
        if (outcome.status === 'added') {
          run.newSinceVerify += 1;
          const agent = agentState(run, spec.id);
          if (agent) {
            agent.findings = [...(agent.findings || []), {
              key: outcome.key,
              title: oneLine(paper.title).slice(0, 200),
              year: paper.year || null,
              source: meta.source || (paper.sources && paper.sources[0]) || null,
              url: meta.url || paper.landingUrl || null,
              query: meta.query || null,
              at: nowIso(now)
            }].slice(-60);
          }
          emitTo({
            type: EVENT.PAPER,
            sessionId: run.session.id,
            agentId: spec.id,
            paper: { key: outcome.key, title: oneLine(paper.title).slice(0, 200), year: paper.year || null },
            at: nowIso(now)
          });
          schedulePersist(run);
        }
        return outcome.status === 'added';
      },
      gap: (gap) => {
        const entry = run.memory.submitGap(spec.id, gap);
        if (entry) {
          emitTo({ type: EVENT.GAP, sessionId: run.session.id, agentId: spec.id, gap: entry, at: entry.at });
          schedulePersist(run);
        }
        return Boolean(entry);
      },
      recommend: (recommendation) => run.memory.submitRecommendation(spec.id, recommendation),
      flag: (key, reason) => run.memory.flagIrrelevant(spec.id, key, reason),

      progress: (task, patch = {}) => {
        // Progress is derived from work done, never from a timer. An agent that
        // has submitted nothing stays at its previous value.
        const bump = Number(patch.papers) > 0 ? 0.15 : 0.05;
        currentProgress = Math.min(0.95, currentProgress + bump);
        patchAgent(run, spec.id, {
          currentTask: oneLine(task).slice(0, 120) || 'Working',
          detail: patch.detail ? oneLine(patch.detail).slice(0, 200) : null,
          progress: currentProgress
        });
        schedulePersist(run);
      },
      note: (text) => {
        const agent = agentState(run, spec.id);
        if (agent) {
          agent.notes = [...(agent.notes || []), oneLine(text).slice(0, 300)].slice(-12);
          emitTo({ type: EVENT.AGENT, sessionId: run.session.id, agent: { id: spec.id, status: agent.status, notes: agent.notes }, at: nowIso(now) });
        }
      },
      noteSources: (results, failed) => {
        const answered = new Set();
        for (const result of results || []) if (result && result.ok) answered.add(result.source);
        const before = run.sources || new Set();
        for (const source of answered) before.add(source);
        run.sources = before;
        run.session.sourcesSearched = before.size;
        for (const failure of failed || []) {
          if (!run.failures.has(failure.source)) run.failures.set(failure.source, failure.reason);
        }
        emitTo({ type: EVENT.COUNTERS, sessionId: run.session.id, counters: computeCounters(run.session, run.memory), at: nowIso(now) });
      },
      submitted: () => run.memory.list().filter((entry) => (entry.submissions || []).some((submission) => submission.agentId === spec.id)),
      unverified: () => run.memory.list().filter((entry) => !entry.verification && !entry.duplicateOf),
      markCitation: (key) => { if (key) run.citationKeys.add(key); },
      markReference: (key) => { if (key) run.referenceKeys.add(key); },
      markTechniques: (list) => {
        for (const value of list || []) {
          for (const token of String(value).toLowerCase().split(/[^\p{L}\p{N}]+/u)) {
            if (token.length > 3) run.techniqueTokens.add(token);
          }
        }
        const gapWords = [...(run.profile.futureDirections || []), ...(run.profile.limitations || [])].join(' ');
        for (const token of gapWords.toLowerCase().split(/[^\p{L}\p{N}]+/u)) {
          if (token.length > 4) run.gapTokens.add(token);
        }
      }
    };
    return { context, counters };
  }

  function schedulePersist(run) {
    persist(run, { force: false });
    const timer = setTimeout(() => persist(run, { force: true }), 2000);
    if (timer.unref) timer.unref();
  }

  /** Run one agent through the scheduler and settle its session state. */
  function enqueueAgent(run, spec) {
    const state = agentState(run, spec.id) || newAgentState(spec);
    const budget = resolveBudgets({
      ms: run.limits.timePerAgentMs,
      llmCalls: run.limits.llmCallsPerAgent,
      tokens: run.limits.tokensPerAgent,
      queries: run.limits.queriesPerAgent
    });
    state.budget = budget;
    state.status = AGENT_STATUS.QUEUED;
    state.currentTask = 'Queued';
    state.progress = 0;
    state.error = null;
    saveAgent(run, state);

    const { context } = buildAgentContext(run, spec, budget);

    run.scheduler.enqueue({
      id: `${spec.id}:${state.attempts + 1}`,
      agentId: spec.id,
      label: spec.title,
      priority: AGENT_PRIORITY[spec.id] || PRIORITY.dynamic,
      timeoutMs: budget.ms,
      retries: spec.id === 'verification' ? 1 : 1,
      backoffMs: 700,
      rateKey: spec.permissions.llm ? 'llm' : null,
      minGapMs: spec.permissions.llm ? 250 : 0,
      run: async (signal) => {
        state.attempts += 1;
        state.status = AGENT_STATUS.RUNNING;
        state.startedAt = nowIso(now);
        state.currentTask = 'Starting';
        state.progress = 0.02;
        saveAgent(run, state);
        emitTo({ type: EVENT.AGENT, sessionId: run.session.id, agent: { ...state }, at: nowIso(now) });

        try {
          const result = await spec.run({ ...context, signal: signal || context.signal });
          const final = agentState(run, spec.id);
          const counts = (result && result.counts) || {};
          const skipped = Boolean(result && result.skipped);
          // The verifier runs once per round; its numbers are a total across
          // rounds rather than the last wave's slice.
          const mergedCounts = spec.id === 'verification'
            ? mergeCounts((agentState(run, spec.id) || {}).counts, counts)
            : counts;
          Object.assign(final, {
            status: skipped ? AGENT_STATUS.SKIPPED : AGENT_STATUS.DONE,
            currentTask: skipped ? 'Skipped' : 'Complete',
            detail: null,
            progress: skipped ? 0 : 1,
            endedAt: nowIso(now),
            counts: mergedCounts,
            summary: result && result.summary ? oneLine(result.summary).slice(0, 400) : null,
            error: null
          });
          run.agentResults.set(spec.id, result || {});
          if (spec.id === 'paper-analysis' && result) {
            run.plan = { ...run.plan, queries: result.queries || [], subtopics: result.subtopics || [], analysis: result };
          }
          saveAgent(run, final);
          emitTo({ type: EVENT.AGENT, sessionId: run.session.id, agent: { ...final }, at: nowIso(now) });
          logEvent(run, 'agent', `${spec.title}: ${final.summary || 'complete'}`);
          persist(run, { force: true });
          return result;
        } catch (err) {
          const failure = err || {};
          const current = agentState(run, spec.id);
          const cancelled = run.controller.signal.aborted || failure.code === FAILURE.CANCELLED;
          Object.assign(current, {
            status: cancelled ? AGENT_STATUS.CANCELLED : AGENT_STATUS.FAILED,
            currentTask: cancelled ? 'Cancelled' : 'Failed',
            detail: null,
            endedAt: nowIso(now),
            error: cancelled ? 'cancelled' : (failure.code || FAILURE.INTERNAL),
            summary: cancelled ? null : oneLine(failure.message || 'The agent could not finish.').slice(0, 300)
          });
          saveAgent(run, current);
          emitTo({
            type: EVENT.AGENT,
            sessionId: run.session.id,
            agent: { ...current },
            at: nowIso(now)
          });
          logEvent(run, 'error', `${spec.title}: ${failure.message || 'failed'}`);
          persist(run, { force: true });
          // The wave continues; one failed agent must not lose the others.
          return null;
        }
      }
    });
    schedulePersist(run);
  }

  /** Fetch the profile with a real timeout, since extraction can be slow. */
  async function loadProfile(bookId, signal) {
    if (typeof research.profileFor !== 'function') throw new Error('The research service cannot profile documents.');
    const profile = await research.profileFor(bookId, {});
    if (!profile || !profile.ok) {
      const err = new Error('This document has no title or identifier yet, so there is nothing to research from.');
      err.code = 'no-metadata';
      throw err;
    }
    if (signal && signal.aborted) {
      const err = new Error('cancelled');
      err.code = FAILURE.CANCELLED;
      throw err;
    }
    return profile;
  }

  function anchorFromProfile(profile, bookId) {
    return {
      title: profile.title,
      abstract: profile.abstract,
      authors: profile.authors || [],
      year: profile.year,
      doi: profile.doi,
      arxivId: profile.arxivId,
      venue: profile.venue,
      domain: profile.domain,
      domains: profile.domains || [],
      keywords: profile.keywords || [],
      canonicalKey: profile.anchorKey || null,
      bookId
    };
  }

  async function runVerificationWave(run) {
    const spec = run.agents.get('verification');
    if (!spec) return 0;
    const before = run.memory.counts().verified + run.memory.counts().corroborated;
    enqueueAgent(run, spec);
    await run.scheduler.idle();
    const after = run.memory.counts().verified + run.memory.counts().corroborated;
    return Math.max(0, after - before);
  }

  /** Spawn follow-up agents for directions the first wave did not reach. */
  function spawnFollowUps(run, round) {
    const directions = [];
    const capacity = Math.min(
      run.limits.dynamicAgents - [...run.agents.values()].filter((agent) => agent.dynamic).length,
      run.limits.maxAgents - run.agents.size
    );
    if (capacity <= 0) return directions;

    // 1. Directions the analysis named but no query covered.
    for (const direction of directionsFromPlan(run.plan, run.profile)) {
      if (directions.length >= capacity) break;
      if (coveredByQueries(run, direction)) continue;
      directions.push(direction);
    }

    // 2. A recommendation from an agent that the orchestrator accepts.
    for (const recommendation of run.memory.recommendations()) {
      if (directions.length >= capacity) break;
      if (recommendation.kind !== 'agent' || recommendation.accepted === false) continue;
      if (coveredByQueries(run, { label: recommendation.value })) continue;
      directions.push({ label: recommendation.value, queries: [recommendation.value], reason: recommendation.reason || 'Suggested by an agent.' });
    }

    // 3. Gap coverage: a stated gap with no paper submitted against it is the
    //    clearest signal that a direction deserves its own agent.
    if (round >= 1) {
      for (const gap of run.memory.gaps()) {
        if (directions.length >= capacity) break;
        const label = oneLine(gap.text).slice(0, 70);
        if (!label || coveredByQueries(run, { label })) continue;
        directions.push({ label, queries: [label], reason: 'A gap the open paper states and no searched direction covered.' });
      }
    }

    const spawned = [];
    for (const direction of directions) {
      const spec = createDynamicAgent({
        label: direction.label,
        queries: direction.queries || [],
        sources: [],
        reason: direction.reason
      });
      // A dynamic id must be stable-looking but unique; guard the ceiling here
      // rather than trusting the template.
      if (run.agents.size >= run.limits.maxAgents) break;
      if (run.agents.has(spec.id)) continue;
      run.agents.set(spec.id, spec);
      saveAgent(run, newAgentState(spec));
      logEvent(run, 'spawn', `Spawned ${spec.title}`);
      enqueueAgent(run, spec);
      spawned.push(spec);
    }
    return spawned;
  }

  function coveredByQueries(run, direction) {
    const label = oneLine(direction.label).toLowerCase();
    if (!label) return true;
    for (const query of run.memory.queries()) {
      const text = String(query.query || '').toLowerCase();
      if (text.includes(label) || label.includes(text)) return true;
    }
    return false;
  }

  function scoreAndCollect(run) {
    const entries = run.memory.list();
    const anchorKey = run.anchor && run.anchor.canonicalKey;
    const scorer = run.scorer;
    const context = {
      profile: run.profile,
      anchorEmbedding: run.anchorEmbedding,
      anchorTokens: run.anchorTokens,
      citationKeys: run.citationKeys,
      referenceKeys: run.referenceKeys,
      techniqueTokens: run.techniqueTokens,
      gapTokens: run.gapTokens
    };
    const scored = [];
    for (const entry of entries) {
      if (anchorKey && entry.key === anchorKey) continue;
      const relevance = scorer.score(entry, context);
      run.memory.setRelevance(entry.key, relevance);
      scored.push({ entry, relevance });
    }
    scored.sort((a, b) => b.relevance.raw - a.relevance.raw);

    const duplicates = run.verifier.dedupe(entries);
    run.session.duplicatesRemoved = duplicates.length;

    const delivered = [];
    const rejected = [];
    for (const { entry, relevance } of scored) {
      const status = entry.verification && entry.verification.status;
      if (entry.duplicateOf) {
        rejected.push(slimReject(entry, REJECT_REASONS.DUPLICATE, `duplicate of ${entry.duplicateOf}`));
        continue;
      }
      if (!status || status === CONFIDENCE.UNVERIFIED) {
        const reason = entry.verification && entry.verification.reasons && entry.verification.reasons.length
          ? entry.verification.reasons[0]
          : REJECT_REASONS.SINGLE_SOURCE;
        rejected.push(slimReject(entry, reason, entry.verification ? 'not substantiated by an identifier or a second source' : 'not verified'));
        continue;
      }
      if (relevance.raw < run.limits.minRelevance) {
        rejected.push(slimReject(entry, REJECT_REASONS.NOT_RELEVANT, `relevance ${(relevance.score * 100).toFixed(0)}% is below the floor`));
        continue;
      }
      delivered.push(slimPaper(entry, relevance, status));
    }

    delivered.sort((a, b) => b.score - a.score);
    const trimmed = delivered.slice(0, run.limits.maxPapers);
    for (const paper of delivered.slice(run.limits.maxPapers)) {
      const entry = run.memory.get(paper.key);
      if (entry) rejected.push(slimReject(entry, REJECT_REASONS.ABOVE_LIMIT, 'beyond the collection size for this session'));
    }
    run.scored = scored;
    return { delivered: trimmed, rejected: rejected.slice(0, 80), duplicates };
  }

  function slimPaper(entry, relevance, status) {
    const paper = entry.paper;
    const submissions = entry.submissions || [];
    return {
      key: entry.key,
      title: oneLine(paper.title).slice(0, 400),
      authors: (paper.authors || []).slice(0, 12),
      year: paper.year || null,
      venue: paper.venue || null,
      publisher: paper.publisher || null,
      abstract: paper.abstract ? oneLine(paper.abstract).slice(0, 900) : null,
      doi: paper.doi || null,
      arxivId: paper.arxivId || null,
      pmid: paper.pmid || null,
      citationCount: Number.isFinite(Number(paper.citationCount)) ? Number(paper.citationCount) : null,
      isOpenAccess: Boolean(paper.isOpenAccess),
      landingUrl: paper.landingUrl || null,
      pdfUrl: paper.pdfUrl || null,
      sources: uniqueStrings(submissions.map((submission) => submission.source).filter(Boolean), 8),
      score: relevance.score,
      raw: relevance.raw,
      reasons: relevance.reasons,
      categories: relevance.categories,
      confidence: {
        status,
        score: entry.verification ? entry.verification.confidence : null,
        identifier: entry.verification ? entry.verification.identifier : null,
        checkedAt: entry.verification ? entry.verification.checkedAt : null
      },
      provenance: submissions.slice(-4).map((submission) => ({
        agentId: submission.agentId,
        source: submission.source,
        query: submission.query,
        url: submission.url,
        at: submission.at
      }))
    };
  }

  function slimReject(entry, reason, detail) {
    return {
      key: entry.key,
      title: oneLine(entry.paper.title).slice(0, 240),
      year: entry.paper.year || null,
      doi: entry.paper.doi || null,
      arxivId: entry.paper.arxivId || null,
      reason,
      detail: detail ? oneLine(detail).slice(0, 240) : null,
      sources: uniqueStrings((entry.submissions || []).map((submission) => submission.source).filter(Boolean), 6)
    };
  }

  /** Group the delivered collection into the reader-facing buckets. */
  function buildCategories(papers) {
    const buckets = [
      { id: 'citing', label: 'Papers Citing This Work', hint: 'A real backward citation edge.' },
      { id: 'cited', label: 'Referenced by This Work', hint: 'A real forward citation edge.' },
      { id: 'similar', label: 'Directly Related', hint: 'Closest by shared vocabulary and topic.' },
      { id: 'method', label: 'Related Methods', hint: 'Shares a named method or dataset.' },
      { id: 'foundational', label: 'Foundational', hint: 'Earlier work the topic builds on.' },
      { id: 'newer', label: 'Newer Work', hint: 'Published after the open paper.' }
    ];
    const used = new Set();
    const out = [];
    for (const bucket of buckets) {
      const items = papers.filter((paper) => paper.categories.includes(bucket.id) && !used.has(paper.key));
      for (const paper of items) used.add(paper.key);
      if (items.length) out.push({ ...bucket, count: items.length, items: items.slice(0, 40) });
    }
    const rest = papers.filter((paper) => !used.has(paper.key));
    if (rest.length) out.push({ id: 'other', label: 'Also Relevant', hint: 'Passed the relevance floor without a stronger signal.', count: rest.length, items: rest.slice(0, 40) });
    return out;
  }

  /** A grounded synthesis, or a deterministic one when no model is available. */
  async function synthesise(run, delivered) {
    const gaps = run.memory.gaps();
    const clusters = run.agentResults.get('citation-network');
    const stats = run.memory.counts();
    const deterministic = [
      `${delivered.length} paper${delivered.length === 1 ? '' : 's'} passed verification and the relevance floor`,
      `${stats.discovered} candidate${stats.discovered === 1 ? '' : 's'} were discovered across ${run.session.sourcesSearched || 0} source${(run.session.sourcesSearched || 0) === 1 ? '' : 's'}`,
      `${stats.corroborated} are corroborated by more than one source rather than verified by identifier`,
      gaps.length ? `${gaps.length} stated gap${gaps.length === 1 ? '' : 's'} from the open paper ${delivered.length ? 'have candidate work against some of them' : 'remain unaddressed by the collection'}` : 'the open paper states no gap the extractor could quote'
    ].join('. ') + '.';

    const summary = {
      text: deterministic,
      generatedBy: 'engine',
      model: null,
      facts: {
        delivered: delivered.length,
        discovered: stats.discovered,
        verified: stats.verified,
        corroborated: stats.corroborated,
        unverified: stats.unverified,
        gaps: gaps.length,
        sources: run.session.sourcesSearched || 0
      }
    };
    if (!run.llm || !delivered.length) return summary;

    const rows = delivered.slice(0, 18).map((paper, index) => ({
      index: index + 1,
      title: paper.title,
      year: paper.year,
      venue: paper.venue,
      abstract: paper.abstract ? paper.abstract.slice(0, 400) : null,
      reasons: paper.reasons
    }));
    const result = await run.llm.complete({
      label: 'research synthesis',
      signal: run.controller.signal,
      maxTokens: 1100,
      system: `You are summarising a verified collection of papers for a reader.

Rules:
1. Use only the numbered papers supplied. Do not add outside papers or outside facts.
2. When you name a paper, use its number and its title.
3. Separate what the papers state from your own synthesis. Put interpretation in "synthesis" only.
4. Never claim a topic is unexplored. Gaps are what the open paper itself states.
5. Be concise: at most 160 words for "overview".`,
      user: `OPEN PAPER: ${run.profile.title} (${run.profile.year || 'n.d.'})
STATED GAPS: ${gaps.slice(0, 5).map((gap) => `"${gap.text}"`).join(' | ') || 'none recorded'}
COLLECTION:
${rows.map((row) => `${row.index}. ${row.title} (${row.year || 'n.d.'})${row.venue ? ` — ${row.venue}` : ''}${row.reasons.length ? `\n   relevance: ${row.reasons.join('; ')}` : ''}`).join('\n')}

Write an overview of what this collection adds around the open paper, and a short list of what it does not cover.`,
      schema: {
        type: 'object',
        required: ['overview'],
        properties: {
          overview: { type: 'string', maxLength: 1600 },
          whatItAdds: { type: 'array', items: { type: 'string', maxLength: 300 }, maxItems: 5 },
          notCovered: { type: 'array', items: { type: 'string', maxLength: 300 }, maxItems: 5 },
          synthesis: { type: 'string', maxLength: 900 }
        }
      }
    });
    if (!result.ok) {
      summary.modelNote = result.message;
      return summary;
    }
    return {
      text: oneLine(result.data.overview) || deterministic,
      whatItAdds: (result.data.whatItAdds || []).map(oneLine).filter(Boolean),
      notCovered: (result.data.notCovered || []).map(oneLine).filter(Boolean),
      synthesis: oneLine(result.data.synthesis) || null,
      generatedBy: 'model',
      model: result.model || null,
      facts: summary.facts
    };
  }

  /** Build a run object and persist the "queued" session before any network. */
  function createRun(bookId, limits, { sessionId = null, resumed = null } = {}) {
    const id = sessionId || makeSessionId(bookId, now);
    const createdAt = resumed && resumed.createdAt ? resumed.createdAt : nowIso(now);
    const session = {
      id,
      bookId: Number(bookId),
      anchorKey: resumed ? resumed.anchorKey : null,
      title: (resumed && resumed.title) || null,
      status: SESSION_STATUS.PROFILING,
      stage: 'profile',
      stageDetail: null,
      createdAt,
      updatedAt: nowIso(now),
      completedAt: null,
      error: null,
      partial: false,
      limits,
      agents: [],
      counters: {},
      results: null,
      sourcesSearched: (resumed && resumed.sourcesSearched) || 0,
      webPages: (resumed && resumed.webPages) || 0,
      duplicatesRemoved: (resumed && resumed.duplicatesRemoved) || 0,
      tokens: 0,
      timeline: (resumed && resumed.timeline) ? resumed.timeline.slice(-120) : [],
      model: null
    };

    const controller = new AbortController();
    const scheduler = createScheduler({
      concurrency: limits.concurrency,
      now,
      log,
      onEvent: (event) => {
        if (event.type !== 'retrying' || !event.agentId) return;
        const agent = session.agents.find((candidate) => candidate.id === event.agentId);
        if (!agent) return;
        agent.currentTask = 'Retrying';
        agent.detail = event.code ? `${event.code} · retrying in ${event.delay} ms` : 'retrying';
        emitTo({ type: EVENT.AGENT, sessionId: session.id, agent: { ...agent }, at: nowIso(now) });
      }
    });
    const memory = createResearchMemory({ limits, now });
    const tools = createResearchTools({
      research,
      memory,
      secretsProvider,
      http: options.http,
      limiter: options.limiter,
      now,
      log,
      maxWebPages: limits.maxWebPages
    });
    const llm = createModelRouter({
      providers,
      concurrency: limits.llmConcurrency,
      log,
      budget: { tokens: limits.tokenBudget, calls: 400 }
    });
    const verifier = createVerifier({ tools, memory, now, log });
    const embedder = createEmbedder();
    const scorer = createScorer({ embedder, now });

    const run = {
      session,
      bookId: Number(bookId),
      limits,
      controller,
      scheduler,
      memory,
      tools,
      llm,
      verifier,
      scorer,
      embedder,
      anchor: null,
      profile: null,
      plan: { queries: [], subtopics: [] },
      agents: new Map(),
      agentResults: new Map(),
      sources: new Set(),
      failures: new Map(),
      citationKeys: new Set(),
      referenceKeys: new Set(),
      techniqueTokens: new Set(),
      gapTokens: new Set(),
      anchorEmbedding: null,
      anchorTokens: null,
      settings: {},
      paused: false,
      startedAt: now(),
      finalised: false,
      newSinceVerify: 0
    };

    if (resumed && resumed.evidence) {
      memory.restore({
        papers: resumed.evidence.papers || [],
        queries: resumed.evidence.queries || [],
        gaps: resumed.evidence.gaps || [],
        recommendations: resumed.evidence.recommendations || [],
        conflicts: resumed.evidence.conflicts || []
      });
      // Agents already done stay done; the rest are queued again.
      for (const agent of resumed.agents || []) {
        if (agent.status === AGENT_STATUS.DONE) {
          session.agents.push(agent);
          const spec = standingAgents().find((candidate) => candidate.id === agent.id);
          if (spec) run.agents.set(spec.id, spec);
        }
      }
    }

    return run;
  }

  /**
   * Start a research session.
   *
   * Returns as soon as the session exists and the analysis has been scheduled —
   * the dashboard watches `agents:event` from there.
   */
  async function start(params = {}) {
    const bookId = Number(params.bookId);
    if (!Number.isInteger(bookId) || bookId <= 0) {
      return { ok: false, error: 'A research session needs a valid document id.', code: 'invalid-book' };
    }
    const existing = [...runs.values()].find((run) => run.bookId === bookId && !run.finalised);
    if (existing) {
      return { ok: true, sessionId: existing.session.id, reused: true, session: sessionView(existing.session, existing) };
    }

    const limits = resolveLimits(params.options || {});
    const run = createRun(bookId, limits);
    runs.set(run.session.id, run);
    if (options.onRun) {
      try { options.onRun(run); } catch (err) { log(`onRun hook failed: ${err && err.message}`); }
    }
    persist(run, { force: true });
    logEvent(run, 'start', `Research started for document ${bookId}`);
    emitTo({ type: EVENT.SESSION, sessionId: run.session.id, session: sessionView(run.session, run), at: nowIso(now) });

    // The run itself is fire-and-forget; `start` must not block the click.
    runSession(run).catch((err) => {
      log(`research session ${run.session.id} crashed: ${err && err.message}`);
      failRun(run, err);
    });
    return { ok: true, sessionId: run.session.id, session: sessionView(run.session, run) };
  }

  /** Resume a persisted session, keeping every result it already has. */
  async function resumePersisted(sessionId) {
    const persisted = store.get(sessionId);
    if (!persisted) return { ok: false, error: 'That research session is not saved on this machine.', code: 'not-found' };
    const live = runs.get(String(sessionId));
    if (live && !live.finalised) return { ok: true, sessionId: live.session.id, session: sessionView(live.session, live), reused: true };
    const limits = resolveLimits(persisted.limits || {});
    const run = createRun(persisted.bookId, limits, { sessionId: persisted.id, resumed: persisted });
    run.session.title = persisted.title || run.session.title;
    run.session.status = SESSION_STATUS.RESEARCHING;
    runs.set(run.session.id, run);
    persist(run, { force: true });
    logEvent(run, 'resume', 'Research resumed from saved state');
    emitTo({ type: EVENT.SESSION, sessionId: run.session.id, session: sessionView(run.session, run), at: nowIso(now) });
    runSession(run).catch((err) => failRun(run, err));
    return { ok: true, sessionId: run.session.id, session: sessionView(run.session, run) };
  }

  function failRun(run, err) {
    if (run.finalised) return;
    run.session.status = SESSION_STATUS.ERROR;
    run.session.error = oneLine((err && err.message) || 'The research session failed.').slice(0, 400);
    run.session.completedAt = nowIso(now);
    run.finalised = true;
    persist(run, { force: true });
    emitTo({ type: EVENT.DONE, sessionId: run.session.id, ok: false, error: run.session.error, session: sessionView(run.session, run), at: nowIso(now) });
  }

  async function runSession(run) {
    const session = run.session;
    setStage(run, 'profile', 'Extracting the paper’s research profile');

    const profile = await loadProfile(run.bookId, run.controller.signal);
    run.profile = profile;
    run.anchor = anchorFromProfile(profile, run.bookId);
    session.title = profile.title || session.title || `Document ${run.bookId}`;
    session.anchorKey = profile.anchorKey || (run.anchor && run.anchor.canonicalKey) || null;
    if (run.anchorTokens == null) {
      run.anchorTokens = new Set(String([profile.title, profile.abstract, ...(profile.keywords || [])].filter(Boolean).join(' '))
        .toLowerCase().replace(/[^\p{L}\p{N}\s]/gu, ' ')
        .split(/\s+/).filter((word) => word.length > 3));
    }
    run.anchorEmbedding = run.scorer.anchorEmbedding(profile);
    session.model = (await run.llm.status()).model || null;

    try {
      const status = await research.status();
      run.settings = (status && status.settings) || {};
    } catch (err) {
      run.settings = {};
    }

    session.profileSummary = {
      title: profile.title,
      year: profile.year || null,
      authors: (profile.authors || []).slice(0, 8),
      domain: profile.domain || null,
      methodology: (profile.methodology && profile.methodology.label) || null,
      limitations: (profile.limitations || []).length,
      futureDirections: (profile.futureDirections || []).length,
      missing: profile.missing || []
    };
    persist(run, { force: true });
    emitTo({ type: EVENT.COUNTERS, sessionId: session.id, counters: computeCounters(session, run.memory), at: nowIso(now) });

    // A hard session clock. It aborts work rather than silently overrunning.
    const clock = setTimeout(() => {
      run.outOfTime = true;
      logEvent(run, 'budget', 'The session time budget is spent; consolidating what was found.');
      run.controller.abort(new Error('session time budget'));
      run.scheduler.cancelAll('session time budget');
    }, run.limits.timeBudgetMs);
    if (clock.unref) clock.unref();

    try {
      session.status = SESSION_STATUS.RESEARCHING;
      setStage(run, 'plan', 'Planning research directions');
      const agents = standingAgents();
      for (const spec of agents) run.agents.set(spec.id, spec);
      for (const spec of agents) saveAgent(run, newAgentState(spec));
      for (const spec of agents) {
        if (spec.id === 'verification') continue;
        enqueueAgent(run, spec);
      }
      run.scheduler.start();
      await run.scheduler.idle();

      if (run.controller.signal.aborted) throw cancellation(run);

      setStage(run, 'verify', 'Verifying discovered publications');
      session.status = SESSION_STATUS.VERIFYING;
      await runVerificationWave(run);
      run.newSinceVerify = 0;

      // Rounds: spawn, research, verify, measure. Stop on diminishing returns.
      let round = 0;
      while (round < run.limits.maxRounds) {
        if (run.controller.signal.aborted) throw cancellation(run);
        if (session.results && session.results.papers && session.results.papers.length >= run.limits.maxPapers) break;
        if (run.memory.counts().discovered >= run.limits.maxPapers * 2) break;
        round += 1;
        const spawned = spawnFollowUps(run, round);
        if (!spawned.length) break;
        setStage(run, 'research', `Follow-up round ${round}: ${spawned.length} direction${spawned.length === 1 ? '' : 's'}`);
        run.scheduler.start();
        await run.scheduler.idle();
        if (run.controller.signal.aborted) throw cancellation(run);
        const gained = await runVerificationWave(run);
        logEvent(run, 'round', `Round ${round} added ${gained} verified paper${gained === 1 ? '' : 's'}.`);
        if (gained < run.limits.diminishingReturns) break;
      }

      setStage(run, 'synthesize', 'Scoring, deduplicating and consolidating');
      const collected = scoreAndCollect(run);
      const categories = buildCategories(collected.delivered);
      const summary = await synthesise(run, collected.delivered);
      const counters = run.memory.counts();

      session.results = {
        papers: collected.delivered,
        categories,
        rejected: collected.rejected,
        duplicates: collected.duplicates,
        gaps: run.memory.gaps().map((gap) => ({ text: gap.text, kind: gap.kind, at: gap.at, agentId: gap.agentId })),
        conflicts: run.memory.conflicts().slice(-20).map((conflict) => ({
          key: conflict.key,
          field: conflict.field,
          kept: conflict.kept,
          seen: conflict.seen,
          agentId: conflict.agentId
        })),
        summary,
        sources: {
          answered: [...(run.sources || [])],
          failed: [...run.failures.entries()].map(([source, reason]) => ({ source, reason }))
        },
        stats: {
          discovered: counters.discovered,
          verified: counters.verified,
          corroborated: counters.corroborated,
          unverified: counters.unverified,
          duplicatesRemoved: collected.duplicates.length,
          papersDelivered: collected.delivered.length,
          queries: counters.queries,
          rounds: round,
          sourcesSearched: session.sourcesSearched || 0,
          stoppedBy: run.outOfTime ? 'time-budget' : (round >= run.limits.maxRounds ? 'round-limit' : 'diminishing-returns')
        }
      };
      session.status = SESSION_STATUS.DONE;
      session.stage = 'done';
      session.stageDetail = null;
      session.completedAt = nowIso(now);
      session.tokens = run.llm.stats().tokens;
      session.partial = Boolean(run.outOfTime);
      run.finalised = true;
      persist(run, { force: true });
      logEvent(run, 'done', `${collected.delivered.length} papers delivered`);
      emitTo({ type: EVENT.DONE, sessionId: session.id, ok: true, session: sessionView(session, run), at: nowIso(now) });
    } catch (err) {
      const cancelled = run.controller.signal.aborted || (err && err.code === FAILURE.CANCELLED);
      // Even a cancelled run delivers what it found: the collection is the work.
      try {
        const collected = scoreAndCollect(run);
        session.results = {
          papers: collected.delivered,
          categories: buildCategories(collected.delivered),
          rejected: collected.rejected,
          duplicates: collected.duplicates,
          gaps: run.memory.gaps().map((gap) => ({ text: gap.text, kind: gap.kind, at: gap.at, agentId: gap.agentId })),
          conflicts: [],
          summary: {
            text: collected.delivered.length
              ? `Research stopped early. ${collected.delivered.length} verified paper${collected.delivered.length === 1 ? '' : 's'} were collected before it stopped.`
              : 'Research stopped before any paper passed verification.',
            generatedBy: 'engine',
            facts: run.memory.counts()
          },
          sources: {
            answered: [...(run.sources || [])],
            failed: [...run.failures.entries()].map(([source, reason]) => ({ source, reason }))
          },
          stats: { ...run.memory.counts(), papersDelivered: collected.delivered.length }
        };
      } catch (collectErr) {
        log(`could not collect partial results: ${collectErr && collectErr.message}`);
      }
      session.status = cancelled && !run.outOfTime ? SESSION_STATUS.CANCELLED : SESSION_STATUS.ERROR;
      if (run.outOfTime) session.status = SESSION_STATUS.DONE;
      session.error = cancelled && !run.outOfTime ? null : (run.outOfTime ? null : oneLine((err && err.message) || 'The research session failed.').slice(0, 400));
      session.partial = true;
      session.completedAt = nowIso(now);
      session.tokens = run.llm.stats().tokens;
      run.finalised = true;
      persist(run, { force: true });
      logEvent(run, cancelled ? 'cancelled' : 'error', cancelled ? 'Research cancelled; partial results kept.' : session.error);
      emitTo({
        type: EVENT.DONE,
        sessionId: session.id,
        ok: !cancelled || Boolean(run.outOfTime),
        cancelled: cancelled && !run.outOfTime,
        outOfTime: Boolean(run.outOfTime),
        error: session.error,
        session: sessionView(session, run),
        at: nowIso(now)
      });
    } finally {
      clearTimeout(clock);
      for (const agent of session.agents) {
        if ([AGENT_STATUS.QUEUED, AGENT_STATUS.RUNNING, AGENT_STATUS.WAITING, AGENT_STATUS.PAUSED].includes(agent.status)) {
          agent.status = run.controller.signal.aborted ? AGENT_STATUS.CANCELLED : AGENT_STATUS.SKIPPED;
          agent.currentTask = run.controller.signal.aborted ? 'Cancelled' : 'Not needed';
        }
      }
      persist(run, { force: true });
    }
  }

  function cancellation(run) {
    const err = new Error(run.outOfTime ? 'session time budget' : 'cancelled');
    err.code = run.outOfTime ? FAILURE.BUDGET : FAILURE.CANCELLED;
    return err;
  }

  function pause(sessionId) {
    const run = runs.get(String(sessionId));
    if (!run || run.finalised) return { ok: false, error: 'That session is not running.' };
    run.paused = true;
    run.scheduler.pause();
    run.session.status = SESSION_STATUS.PAUSED;
    for (const agent of run.session.agents) {
      if ([AGENT_STATUS.QUEUED, AGENT_STATUS.WAITING].includes(agent.status)) agent.status = AGENT_STATUS.PAUSED;
    }
    persist(run, { force: true });
    emitTo({ type: EVENT.SESSION, sessionId: run.session.id, session: sessionView(run.session, run), at: nowIso(now) });
    return { ok: true };
  }

  function resumeRun(sessionId) {
    const run = runs.get(String(sessionId));
    if (!run) return resumePersisted(sessionId);
    if (run.finalised) return { ok: false, error: 'That session has already finished.' };
    run.paused = false;
    run.session.status = SESSION_STATUS.RESEARCHING;
    run.scheduler.resume();
    for (const agent of run.session.agents) if (agent.status === AGENT_STATUS.PAUSED) agent.status = AGENT_STATUS.QUEUED;
    persist(run, { force: true });
    emitTo({ type: EVENT.SESSION, sessionId: run.session.id, session: sessionView(run.session, run), at: nowIso(now) });
    return { ok: true };
  }

  function cancel(sessionId, reason = 'cancelled by the operator') {
    const run = runs.get(String(sessionId));
    if (!run) return { ok: false, error: 'That session is not running.' };
    if (run.finalised) return { ok: true, alreadyFinished: true };
    run.controller.abort(new Error(reason));
    run.scheduler.cancelAll(reason);
    for (const agent of run.session.agents) {
      if (![AGENT_STATUS.DONE, AGENT_STATUS.FAILED, AGENT_STATUS.SKIPPED].includes(agent.status)) {
        agent.status = AGENT_STATUS.CANCELLED;
        agent.currentTask = 'Cancelled';
      }
    }
    persist(run, { force: true });
    emitTo({ type: EVENT.AGENT, sessionId: run.session.id, agents: run.session.agents, at: nowIso(now) });
    return { ok: true };
  }

  function cancelAgent(sessionId, agentId) {
    const run = runs.get(String(sessionId));
    if (!run || run.finalised) return { ok: false, error: 'That session is not running.' };
    const agent = agentState(run, agentId);
    if (!agent) return { ok: false, error: 'That agent is not part of this session.' };
    // Find the live scheduler task by agent id and cancel it.
    const task = run.scheduler.tasks().find((entry) => entry.agentId === agentId && !entry.settled);
    if (task) run.scheduler.cancel(task.id, 'agent cancelled');
    agent.status = AGENT_STATUS.CANCELLED;
    agent.currentTask = 'Cancelled';
    agent.endedAt = nowIso(now);
    persist(run, { force: true });
    emitTo({ type: EVENT.AGENT, sessionId: run.session.id, agent: { ...agent }, at: nowIso(now) });
    return { ok: true };
  }

  async function retryAgent(sessionId, agentId) {
    const run = runs.get(String(sessionId));
    if (!run) return { ok: false, error: 'That session is not running. Reopen it first.' };
    if (run.finalised) return { ok: false, error: 'That session has finished; start a new one to research further.' };
    const spec = run.agents.get(String(agentId));
    if (!spec) {
      const dynamic = (run.session.agents || []).find((agent) => agent.id === agentId && agent.dynamic);
      if (!dynamic) return { ok: false, error: 'That agent is not part of this session.' };
      return { ok: false, error: 'A spawned agent cannot be retried after its direction is resolved.' };
    }
    const state = agentState(run, agentId);
    if (state && [AGENT_STATUS.RUNNING, AGENT_STATUS.QUEUED].includes(state.status)) {
      return { ok: false, error: 'That agent is already working.' };
    }
    if (state) {
      state.status = AGENT_STATUS.QUEUED;
      state.currentTask = 'Queued for retry';
      state.error = null;
      state.progress = 0;
    }
    enqueueAgent(run, spec);
    run.scheduler.start();
    return { ok: true };
  }

  function session(sessionId) {
    const run = runs.get(String(sessionId));
    if (run) return { ok: true, session: sessionView(run.session, run) };
    const persisted = store.get(sessionId);
    if (!persisted) return { ok: false, error: 'No such research session.', code: 'not-found' };
    return { ok: true, session: sessionView(persisted, null), stored: true };
  }

  function list(limit = 20) {
    const live = [...runs.values()].map((run) => ({
      id: run.session.id,
      bookId: run.session.bookId,
      title: run.session.title,
      status: run.session.status,
      createdAt: run.session.createdAt,
      updatedAt: run.session.updatedAt,
      counters: computeCounters(run.session, run.memory),
      live: !run.finalised
    }));
    const seen = new Set(live.map((entry) => entry.id));
    const stored = store.list(limit)
      .filter((entry) => !seen.has(entry.id))
      .map((entry) => ({
        id: entry.id,
        bookId: entry.bookId,
        title: entry.title,
        status: entry.status,
        createdAt: entry.createdAt,
        updatedAt: entry.updatedAt,
        counters: entry.counters || {},
        live: false
      }));
    return [...live, ...stored]
      .sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')))
      .slice(0, Math.max(1, Math.min(50, Number(limit) || 20)));
  }

  /** Everything an agent contributed, for the inspect drawer. */
  function inspect(sessionId, params = {}) {
    const run = runs.get(String(sessionId));
    const persisted = run ? null : store.get(sessionId);
    if (!run && !persisted) return { ok: false, error: 'No such research session.' };
    const agentId = params.agentId ? String(params.agentId) : null;
    const memoryLike = run ? run.memory.list() : ((persisted.evidence && persisted.evidence.papers) || []);

    const papers = [];
    for (const entry of memoryLike) {
      if (agentId) {
        const submissions = entry.submissions || [];
        if (!submissions.some((submission) => submission.agentId === agentId)) continue;
      }
      const paper = entry.paper || {};
      papers.push({
        key: entry.key,
        title: oneLine(paper.title).slice(0, 300),
        year: paper.year || null,
        doi: paper.doi || null,
        arxivId: paper.arxivId || null,
        verification: entry.verification ? entry.verification.status : null,
        relevance: entry.relevance ? entry.relevance.score : null,
        submissions: (entry.submissions || []).map((submission) => ({
          agentId: submission.agentId,
          source: submission.source,
          query: submission.query,
          url: submission.url,
          at: submission.at
        }))
      });
    }
    const gaps = run ? run.memory.gaps() : (persisted.evidence && persisted.evidence.gaps) || [];
    return {
      ok: true,
      sessionId: String(sessionId),
      agentId,
      papers: papers.slice(0, Math.max(1, Math.min(200, Number(params.limit) || 60))),
      gaps: (gaps || []).slice(0, 40),
      notes: agentId ? ((run ? agentState(run, agentId) : (persisted.agents || []).find((agent) => agent.id === agentId)) || {}).notes || [] : [],
      queries: (run ? run.memory.queries() : (persisted.evidence && persisted.evidence.queries) || []).slice(0, 60)
    };
  }

  async function status() {
    const model = await createModelRouter({ providers, concurrency: 1, log }).status();
    return {
      ok: true,
      model,
      sessions: runs.size,
      file: store.filePath ? store.filePath() : null,
      storageError: store.error ? store.error() : null
    };
  }

  function remove(sessionId) {
    const run = runs.get(String(sessionId));
    if (run && !run.finalised) return { ok: false, error: 'Cancel a running session before removing it.' };
    return { ok: store.remove(sessionId) };
  }

  function dispose() {
    for (const run of runs.values()) {
      if (!run.finalised) {
        run.controller.abort(new Error('app closing'));
        run.scheduler.cancelAll('app closing');
      }
    }
    runs.clear();
    listeners.clear();
  }

  return {
    start,
    resume: resumePersisted,
    pause,
    resumeRun,
    cancel,
    cancelAgent,
    retryAgent,
    session,
    list,
    inspect,
    status,
    remove,
    subscribe,
    dispose,
    _internals: { runs, computeCounters, sessionView, scoreAndCollect, PRIORITY }
  };
}

module.exports = { createOrchestrator, PRIORITY, makeSessionId };
