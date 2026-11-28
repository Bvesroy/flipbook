/* ============================================================================
   Research Lab: the orchestrator (Features 11 and 12).

   One `start()` call turns a question into a multi-agent research session:

       objective -> decompose -> discover -> retrieve -> extract -> compare ->
       gaps -> synthesize -> done

   The sequence, the budgets and the *answers* live here. The specialist agents
   do not write essays: they collect real evidence into the shared, persisted
   pool, and report structured findings (facts / hypotheses / evidence ids /
   remaining questions). The synthesizer builds a report in which every claim
   carries the ids of the evidence that supports it.

   Design commitments that are visible in the code:

     * **Real bounded concurrency.** Specialist agents are enqueued together and
       pass through a counting semaphore of `DEFAULTS.concurrency` slots, hard
       capped at `CEILINGS.concurrency`. "Active agents" is the in-flight count.
     * **Cancellation between every async unit.** A small internal AbortController
       implementation backs a per-session controller map; the caller's optional
       signal is linked to it. Every retrieval round, evidence write and agent
       transition checks it. Pause uses an explicit gate, not a timer.
     * **No fabrication.** Evidence is created only from the injected retrieval /
       evidence builder. Model text is stored in `analysis`, never in `quote`.
       Zero collected evidence ends in an honest insufficient-evidence report
       and an explicit error entry, not an invented answer.
     * **Partial results are results.** Every transition is persisted and
       broadcast; a crashed, cancelled or failed agent leaves a usable session
       that survives an app restart. One agent's failure never kills the session.
     * **Additive.** CommonJS, no new dependencies, no changes to Batch 1 files.
       All state is in the `lab_*` tables through the injected store.
   ========================================================================== */

'use strict';

const {
  MODES, STAGES, SESSION_STATUS, TERMINAL_SESSION_STATUS, AGENT_STATUS,
  AGENT_ROLES, ROLE_LIST, EVIDENCE_KIND, SOURCE_TYPE, CEILINGS, DEFAULTS,
  FAILURE, EVENT, clampInt, nowIso, id: makeId, oneLine, tokenize,
  splitSentences, uniqueStrings, evidenceKey, confidenceFor
} = require('./contracts');

/* ------------------------------------------------------------------------- *
 * Mode scaling. Every count stays <= ROLE_LIST.length and <= CEILINGS.agents.
 * `stages` is the subset of STAGES a mode actually shows; 'done' is implicit.
 * ------------------------------------------------------------------------- */

const ALL_STAGES = Object.freeze(STAGES.map((stage) => stage.id));

const MODE_CONFIG = Object.freeze({
  [MODES.QUICK]: {
    agents: 3,
    specialists: ['academic'],
    limit: 60,
    depth: 1,
    stages: ['objective', 'decompose', 'discover', 'retrieve', 'extract', 'synthesize', 'done']
  },
  [MODES.DETAILED]: {
    agents: 6,
    specialists: ['physics', 'chemistry', 'engineering', 'academic'],
    limit: DEFAULTS.evidence,
    depth: 2,
    stages: ALL_STAGES
  },
  [MODES.DEEP]: {
    agents: 7,
    specialists: ['physics', 'chemistry', 'engineering', 'academic', 'general'],
    limit: CEILINGS.evidence,
    depth: 3,
    stages: ALL_STAGES
  },
  [MODES.LITERATURE]: {
    agents: 5,
    specialists: ['academic', 'general', 'physics'],
    limit: 160,
    depth: 2,
    stages: ['objective', 'decompose', 'discover', 'retrieve', 'extract', 'gaps', 'synthesize', 'done']
  },
  [MODES.TECHNICAL]: {
    agents: 5,
    specialists: ['engineering', 'physics', 'chemistry'],
    limit: 140,
    depth: 3,
    stages: ['objective', 'decompose', 'discover', 'retrieve', 'extract', 'compare', 'synthesize', 'done']
  },
  [MODES.COMPARATIVE]: {
    agents: 6,
    specialists: ['physics', 'chemistry', 'academic', 'general'],
    limit: 160,
    depth: 2,
    stages: ALL_STAGES
  }
});

/** Query framing only. These words are instructions, never claims of fact. */
const ROLE_FOCUS = Object.freeze({
  [AGENT_ROLES.PHYSICS]: { label: 'Physics specialist', terms: ['physical model', 'theory', 'mechanism', 'measurement'] },
  [AGENT_ROLES.CHEMISTRY]: { label: 'Chemistry specialist', terms: ['chemical', 'material', 'compound', 'reaction'] },
  [AGENT_ROLES.ENGINEERING]: { label: 'Engineering specialist', terms: ['engineering', 'design', 'system', 'application'] },
  [AGENT_ROLES.ACADEMIC]: { label: 'Academic researcher', terms: ['study', 'method', 'publication', 'review'] },
  [AGENT_ROLES.GENERAL]: { label: 'General researcher', terms: ['overview', 'background', 'context'] },
  [AGENT_ROLES.CRITIC]: { label: 'Evidence critic', terms: [] },
  [AGENT_ROLES.SYNTHESIZER]: { label: 'Report synthesizer', terms: [] }
});

/* ------------------------------------------------------------------------- *
 * Local primitives: AbortController-like signal and a real counting semaphore.
 * ------------------------------------------------------------------------- */

function createController(log) {
  const listeners = new Set();
  const signal = {
    aborted: false,
    reason: undefined,
    addEventListener(type, fn) {
      if (type === 'abort' && typeof fn === 'function') listeners.add(fn);
    },
    removeEventListener(type, fn) {
      if (type === 'abort') listeners.delete(fn);
    }
  };
  return {
    signal,
    abort(reason) {
      if (signal.aborted) return false;
      signal.aborted = true;
      signal.reason = reason;
      for (const fn of [...listeners]) {
        try { fn({ type: 'abort', target: signal, reason }); }
        catch (err) { log(`lab abort listener failed: ${err && err.message}`); }
      }
      listeners.clear();
      return true;
    }
  };
}

function abortError(reason) {
  const message = oneLine((reason && reason.message) || reason) || 'cancelled';
  const err = new Error(message);
  err.code = FAILURE.CANCELLED;
  return err;
}

function isAbort(err) {
  return Boolean(err && (err.code === FAILURE.CANCELLED || /cancel/i.test(String(err && err.message))));
}

/**
 * acquire(signal) -> Promise<release>. A queued waiter rejected by its signal is
 * dropped when the next slot opens; release() is idempotent per acquisition.
 */
function createSemaphore(limit) {
  const max = Math.max(1, clampInt(limit, 1, CEILINGS.concurrency, DEFAULTS.concurrency));
  const queue = [];
  let active = 0;

  function pump() {
    while (active < max && queue.length) {
      const waiter = queue.shift();
      if (waiter.signal && waiter.signal.aborted) {
        waiter.reject(abortError(waiter.signal.reason));
        continue;
      }
      active += 1;
      let released = false;
      waiter.resolve(() => {
        if (released) return;
        released = true;
        active = Math.max(0, active - 1);
        pump();
      });
    }
  }

  return {
    acquire(signal) {
      return new Promise((resolve, reject) => {
        if (signal && signal.aborted) return reject(abortError(signal.reason));
        const waiter = { resolve, reject, signal };
        queue.push(waiter);
        if (signal && typeof signal.addEventListener === 'function') {
          const onAbort = () => {
            const index = queue.indexOf(waiter);
            if (index === -1) return; // already admitted or resolved
            queue.splice(index, 1);
            signal.removeEventListener('abort', onAbort);
            reject(abortError(signal.reason));
          };
          signal.addEventListener('abort', onAbort, { once: true });
        }
        pump();
      });
    },
    active: () => active,
    waiting: () => queue.length,
    capacity: max
  };
}

/* ------------------------------------------------------------------------- *
 * Pure planning helpers.
 * ------------------------------------------------------------------------- */

function configFor(mode) {
  return MODE_CONFIG[mode] || MODE_CONFIG[MODES.DETAILED];
}

function agentIdFor(sessionId, role) {
  return `${sessionId}:${role}`;
}

function planAgents(mode, maxAgents) {
  const config = configFor(mode);
  const cap = Math.min(
    config.agents,
    ROLE_LIST.length,
    CEILINGS.agents,
    clampInt(maxAgents, 3, CEILINGS.agents, config.agents)
  );
  const roles = config.specialists.slice(0, Math.max(1, cap - 2))
    .concat([AGENT_ROLES.CRITIC, AGENT_ROLES.SYNTHESIZER]);
  return roles.map((role) => ({
    role,
    label: (ROLE_FOCUS[role] || {}).label || role,
    specialist: role !== AGENT_ROLES.CRITIC && role !== AGENT_ROLES.SYNTHESIZER
  }));
}

function stageView(id) {
  const index = STAGES.findIndex((stage) => stage.id === id);
  const stage = index >= 0 ? STAGES[index] : STAGES[0];
  return {
    id: stage.id,
    label: stage.label,
    order: stage.order,
    index: Math.max(0, index),
    total: STAGES.length
  };
}

function deterministicDecompose(question) {
  const text = String(question || '').trim();
  const terms = uniqueStrings(tokenize(text), 24);
  const sentences = splitSentences(text).slice(0, 5)
    .map((part) => `${part.replace(/[.?!]+$/, '')}?`);
  return {
    objective: oneLine(text).slice(0, 600) || 'No objective was supplied.',
    terms,
    subquestions: sentences.length ? sentences : [`What evidence answers: ${text}?`],
    generatedBy: 'deterministic',
    offline: true
  };
}

function normalizeDecomposition(data, question) {
  if (!data || typeof data !== 'object') return deterministicDecompose(question);
  const fallback = deterministicDecompose(question);
  const objective = oneLine(data.objective || data.summary || data.goal || '').slice(0, 600) || fallback.objective;
  const terms = uniqueStrings(
    [].concat(data.terms || data.keywords || data.subtopics || data.queries || []), 32
  );
  const subquestions = uniqueStrings(
    [].concat(data.subquestions || data.questions || data.subQuestions || []), 20
  );
  return {
    objective,
    terms: terms.length ? terms : fallback.terms,
    subquestions: subquestions.length ? subquestions : fallback.subquestions,
    generatedBy: 'model',
    offline: Boolean(data.offline)
  };
}

/**
 * Lazy prompt lookup. `prompts.js` is a sibling module owned by another Batch 2
 * agent; resolving it inside the function keeps this file loadable in a partial
 * tree. The inline fallback is a prompt, not an invented answer.
 */
function promptSpec(name, context) {
  try {
    // eslint-disable-next-line global-require
    const prompts = require('./prompts');
    if (prompts && typeof prompts[name] === 'function') {
      const built = prompts[name](context);
      if (built && typeof built.system === 'string' && typeof built.prompt === 'string') return built;
    }
  } catch (_) {
    // Fall through to the deterministic prompt below.
  }
  const question = oneLine(context && context.question) || 'No question was supplied.';
  const lines = Array.isArray(context && context.evidence)
    ? context.evidence.slice(0, 24).map((item, index) =>
      `${index + 1}. [${item.id || item.key || 'evidence'}] ${oneLine(item.quote || item.abstract || item.title || '').slice(0, 300)}`)
    : [];
  return {
    system: 'You are a research analyst. Use only the supplied material. Put interpretation in analysis; never invent a source, quote, author, DOI or page.',
    prompt: `QUESTION: ${question}\n\nSUPPLIED EVIDENCE:\n${lines.join('\n') || 'none supplied'}\n\nReturn only the requested JSON shape.`,
    schema: { type: 'object', required: ['analysis'], properties: { analysis: { type: 'string' } } }
  };
}

/* ------------------------------------------------------------------------- *
 * Factory.
 * ------------------------------------------------------------------------- */

function createLabOrchestrator(options = {}) {
  const store = options.store || null;
  const retrieval = options.retrieval || null;
  const evidence = options.evidence || null;
  const model = options.model || null;
  const broadcast = typeof options.broadcast === 'function' ? options.broadcast : () => {};
  const log = typeof options.log === 'function' ? options.log : () => {};
  const now = typeof options.now === 'function' ? options.now : Date.now;

  if (!store || typeof store.getSession !== 'function') {
    throw new TypeError('createLabOrchestrator needs a research-lab store');
  }

  /** Live runs. A session without an entry is persisted history. */
  const runs = new Map();
  let disposed = false;

  function stamp() {
    return nowIso(now);
  }

  function safeLog(text) {
    try { log(oneLine(text).slice(0, 400)); } catch (_) { /* logging must not break a run */ }
  }

  /* ------------------------- events and persistence ----------------------- */

  function emit(run, type, payload = {}) {
    const envelope = { sessionId: run.session.id, type, payload: { ...payload, at: stamp() } };
    try { broadcast('lab:event', envelope); }
    catch (err) { safeLog(`lab broadcast failed: ${err && err.message}`); }
    try { store.appendEvent(run.session.id, type, envelope.payload); }
    catch (err) { safeLog(`lab event write failed: ${err && err.message}`); }
  }

  function persist(run, force = false) {
    if (!force && now() - (run.lastPersist || 0) < 1200) return;
    run.lastPersist = now();
    run.session.payload = { ...run.session.payload, ...run.payload };
    try {
      store.updateSession(run.session.id, {
        status: run.session.status,
        stage: run.session.stage,
        progress: run.session.progress,
        error: run.session.error || null,
        projectId: run.session.projectId || null,
        payload: run.session.payload
      });
    } catch (err) {
      safeLog(`lab session write failed: ${err && err.message}`);
    }
  }

  function addError(run, entry) {
    const normalized = {
      code: oneLine(entry && entry.code) || FAILURE.INTERNAL,
      source: entry && entry.source ? oneLine(entry.source).slice(0, 120) : null,
      agentId: entry && entry.agentId ? String(entry.agentId) : null,
      message: oneLine(entry && entry.message).slice(0, 400) || 'The source could not be used.'
    };
    run.errors = [...run.errors, normalized].slice(-80);
    // Errors must survive a restart and be visible through get(). A paused
    // run must also wake its gate waiters so an abort cannot deadlock it.
    run.payload.errors = run.errors.slice(-40);
    emit(run, EVENT.ERROR, normalized);
    persist(run);
    return normalized;
  }

  function counters(run) {
    const views = [...run.agentViews.values()];
    const count = (status) => views.filter((agent) => agent.status === status).length;
    return {
      agentsTotal: views.length,
      agentsActive: count(AGENT_STATUS.RUNNING) + count(AGENT_STATUS.WAITING),
      agentsDone: count(AGENT_STATUS.DONE),
      agentsFailed: count(AGENT_STATUS.FAILED),
      agentsQueued: count(AGENT_STATUS.QUEUED),
      agentsCancelled: count(AGENT_STATUS.CANCELLED),
      evidence: run.pool.length,
      errors: run.errors.length,
      sourcesUnavailable: run.payload.sources
        ? run.payload.sources.filter((source) => source.ready === false || source.configured === false || source.enabled === false).length
        : 0
    };
  }

  function emitCounters(run) {
    run.payload.counters = counters(run);
    emit(run, EVENT.PROGRESS, { counters: run.payload.counters });
    persist(run);
  }

  function stageEnabled(run, id) {
    return id === 'done' || configFor(run.session.mode).stages.includes(id);
  }

  function setStage(run, id, detail) {
    if (!stageEnabled(run, id)) return;
    run.session.stage = id;
    run.payload.stageDetail = detail ? oneLine(detail).slice(0, 300) : null;
    run.session.progress = Math.min(0.95, (stageView(id).index + 1) / (STAGES.length + 1));
    emit(run, EVENT.STAGE, { stage: stageView(id), detail: run.payload.stageDetail });
    persist(run, true);
  }

  /* ------------------------------- agents --------------------------------- */

  function baseAgent(run, spec, task) {
    return {
      id: spec.id,
      sessionId: run.session.id,
      role: spec.role,
      label: spec.label,
      status: AGENT_STATUS.QUEUED,
      task: task || {},
      findings: {
        facts: [], hypotheses: [], evidenceIds: [], remainingQuestions: [],
        conflicts: [], reliability: [], summary: null, analysis: null
      },
      evidence: [],
      progress: 0,
      error: null,
      createdAt: stamp(),
      updatedAt: stamp()
    };
  }

  function saveAgent(run, view) {
    const next = { ...view, updatedAt: stamp() };
    let saved = view;
    try {
      saved = store.upsertAgent({
        id: next.id,
        sessionId: next.sessionId,
        role: next.role,
        label: next.label,
        status: next.status,
        task: next.task || {},
        findings: next.findings || {},
        evidence: next.evidence || [],
        progress: next.progress || 0,
        error: next.error || null
      });
    } catch (err) {
      safeLog(`lab agent write failed: ${err && err.message}`);
    }
    run.agentViews.set(next.id, saved && saved.id ? saved : next);
    emit(run, EVENT.AGENT, { agent: slimAgent(run.agentViews.get(next.id)) });
    return run.agentViews.get(next.id);
  }

  function agentView(run, id) {
    return run.agentViews.get(id) || null;
  }

  function patchAgent(run, id, patch) {
    const current = run.agentViews.get(id);
    if (!current) return null;
    return saveAgent(run, { ...current, ...patch });
  }

  function slimAgent(agent) {
    if (!agent) return null;
    return {
      id: agent.id,
      sessionId: agent.sessionId || null,
      role: agent.role,
      label: agent.label,
      status: agent.status,
      task: agent.task || {},
      findings: agent.findings || {},
      evidence: Array.isArray(agent.evidence) ? agent.evidence.slice(-40) : [],
      progress: Number(agent.progress) || 0,
      error: agent.error || null,
      createdAt: agent.createdAt || null,
      updatedAt: agent.updatedAt || null
    };
  }

  function sessionView(run) {
    return {
      id: run.session.id,
      question: run.session.question,
      mode: run.session.mode,
      status: run.session.status,
      stage: run.session.stage,
      stageInfo: stageView(run.session.stage),
      progress: Number(run.session.progress) || 0,
      projectId: run.session.projectId || null,
      createdAt: run.session.createdAt,
      updatedAt: stamp(),
      completedAt: run.session.completedAt || null,
      error: run.session.error || null,
      partial: Boolean(run.session.partial),
      offline: Boolean(run.payload.offline),
      counters: counters(run),
      decomposition: run.payload.decomposition || null,
      plan: (run.payload.plan || []).map((spec) => ({
        id: agentIdFor(run.session.id, spec.role), role: spec.role, label: spec.label
      })),
      report: run.payload.report || null,
      errors: run.errors.slice(-40),
      evidenceCount: run.pool.length,
      agents: [...run.agentViews.values()].map(slimAgent)
    };
  }

  /* --------------------------- cancellation gate -------------------------- */

  async function gate(run) {
    if (run.controller.signal.aborted) throw abortError(run.controller.signal.reason);
    if (run.paused) {
      await new Promise((resolve) => run.pauseWaiters.add(resolve));
    }
    if (run.controller.signal.aborted) throw abortError(run.controller.signal.reason);
  }

  function releasePause(run) {
    const waiters = [...run.pauseWaiters];
    run.pauseWaiters.clear();
    for (const resolve of waiters) {
      try { resolve(); } catch (err) { safeLog(`lab resume failed: ${err && err.message}`); }
    }
  }

  /* -------------------------- decomposition ------------------------------- */

  async function decompose(run) {
    setStage(run, 'objective', 'Understanding the objective');
    let result = null;

    // 1. A model that exposes decomposition directly.
    if (model && typeof model.decompose === 'function') {
      try {
        const direct = await model.decompose({
          question: run.session.question,
          mode: run.session.mode,
          documentIds: run.input.documentIds,
          sources: run.input.sources,
          signal: run.controller.signal
        });
        if (direct && (direct.ok === false)) {
          addError(run, { code: direct.code || FAILURE.NO_PROVIDER, message: direct.message || 'Model decomposition unavailable' });
        } else {
          result = normalizeDecomposition(direct.data || direct, run.session.question);
        }
      } catch (err) {
        addError(run, { code: isAbort(err) ? FAILURE.CANCELLED : FAILURE.INTERNAL, message: err && err.message });
        if (isAbort(err)) throw err;
      }
    }

    // 2. A model with completeJson + the documented prompts contract.
    if (!result && model && typeof model.completeJson === 'function') {
      await gate(run);
      const spec = promptSpec('decompose', {
        question: run.session.question,
        mode: run.session.mode,
        documentIds: run.input.documentIds,
        sources: run.input.sources
      });
      try {
        const outcome = await model.completeJson({
          system: spec.system,
          prompt: spec.prompt,
          schema: spec.schema,
          label: 'lab-decompose',
          signal: run.controller.signal
        });
        if (outcome && outcome.ok && outcome.data) {
          result = normalizeDecomposition(outcome.data, outcome);
          result.offline = Boolean(outcome.offline);
        } else if (outcome && outcome.ok === false) {
          addError(run, { code: outcome.code || FAILURE.NO_PROVIDER, message: outcome.reason || outcome.message || 'Model decomposition unavailable' });
        }
      } catch (err) {
        addError(run, { code: isAbort(err) ? FAILURE.CANCELLED : FAILURE.INTERNAL, message: err && err.message });
        if (isAbort(err)) throw err;
      }
    }

    // 3. Deterministic fallback: derived from the question, invents nothing.
    if (!result) result = deterministicDecompose(run.session.question);
    run.payload.decomposition = result;
    run.payload.offline = Boolean(result.offline);
    emit(run, EVENT.LOG, { kind: 'decompose', text: `Objective decomposed into ${result.terms.length} term(s) by ${result.generatedBy}.` });
    setStage(run, 'decompose', `Decomposed into ${result.terms.length} search term(s)`);
    persist(run, true);
    return result;
  }

  /* ---------------------------- source discovery -------------------------- */

  async function discoverSources(run) {
    setStage(run, 'discover', 'Checking configured sources');
    if (!retrieval || typeof retrieval.sourceStatus !== 'function') return [];
    await gate(run);
    let statuses = [];
    try {
      const outcome = await retrieval.sourceStatus();
      statuses = Array.isArray(outcome) ? outcome : (outcome && Array.isArray(outcome.sources) ? outcome.sources : []);
    } catch (err) {
      addError(run, { code: FAILURE.NETWORK, source: 'source-status', message: err && err.message });
      return [];
    }
    run.payload.sources = statuses.map((source) => ({
      id: source && source.id ? String(source.id) : null,
      label: oneLine(source && source.label).slice(0, 120) || String(source && source.id || 'source'),
      ready: source && source.ready !== false,
      configured: source && source.configured !== false,
      enabled: source && source.enabled !== false
    }));
    for (const source of run.payload.sources) {
      if (!source.ready || !source.configured || !source.enabled) {
        addError(run, {
          code: 'source-unavailable',
          source: source.id || source.label,
          message: `${source.label} is not available (ready=${source.ready}, configured=${source.configured}, enabled=${source.enabled}).`
        });
      }
    }
    emitCounters(run);
    return run.payload.sources;
  }

  /* --------------------------- evidence collection ------------------------ */

  function safeEvidenceFn(name, args, fallback) {
    if (!evidence || typeof evidence[name] !== 'function') return fallback;
    try { return evidence[name](...args); }
    catch (err) {
      addError(runSafe(), { code: FAILURE.INTERNAL, source: `evidence.${name}`, message: err && err.message });
      return fallback;
    }
  }

  function runSafe() {
    // `safeEvidenceFn` is only called from within a run; the nearest live run is
    // supplied via the activeRun variable set by executeAgent.
    return activeRun;
  }

  let activeRun = null;

  async function fallbackCollect(run, task, term) {
    const items = [];
    const errors = [];
    if (retrieval && typeof retrieval.searchLibrary === 'function') {
      try {
        const outcome = await retrieval.searchLibrary(term, {
          documentIds: task.documentIds,
          limit: Math.max(1, Math.min(20, task.limit)),
          signal: run.controller.signal
        });
        for (const passage of (outcome && outcome.passages) || []) {
          if (!passage) continue;
          items.push({
            kind: EVIDENCE_KIND.PASSAGE,
            sourceType: SOURCE_TYPE.LIBRARY,
            sourceId: passage.documentId || null,
            documentId: passage.documentId || null,
            title: passage.title || '',
            location: passage.location || null,
            quote: passage.text || null,
            abstract: null,
            score: passage.score,
            metadata: passage.metadata || {}
          });
        }
        for (const failure of (outcome && outcome.errors) || []) {
          errors.push({
            code: 'source-unavailable',
            source: (failure && failure.source) || 'library',
            message: oneLine((failure && (failure.reason || failure.message)) || failure).slice(0, 300) || 'Library search failed.'
          });
        }
      } catch (err) {
        errors.push({ code: isAbort(err) ? FAILURE.CANCELLED : FAILURE.NETWORK, source: 'library', message: err && err.message });
      }
    }
    if (retrieval && typeof retrieval.searchExternal === 'function') {
      try {
        const outcome = await retrieval.searchExternal(term, {
          sources: task.sources,
          limit: Math.max(1, Math.min(20, task.limit)),
          signal: run.controller.signal
        });
        for (const record of (outcome && outcome.records) || []) {
          if (!record) continue;
          items.push({
            kind: EVIDENCE_KIND.ABSTRACT,
            sourceType: SOURCE_TYPE.EXTERNAL,
            sourceId: record.source || record.id || null,
            title: record.title || '',
            authors: Array.isArray(record.authors) ? record.authors.join(', ') : (record.authors || ''),
            year: record.year || null,
            url: record.url || null,
            doi: record.doi || null,
            identifier: record.identifier || null,
            abstract: record.abstract || null,
            quote: null,
            score: record.score,
            metadata: record.metadata || {}
          });
        }
        for (const failure of (outcome && outcome.errors) || []) {
          errors.push({
            code: 'source-unavailable',
            source: (failure && failure.source) || 'external',
            message: oneLine((failure && (failure.reason || failure.message)) || failure).slice(0, 300) || 'External search failed.'
          });
        }
      } catch (err) {
        errors.push({ code: isAbort(err) ? FAILURE.CANCELLED : FAILURE.NETWORK, source: 'external', message: err && err.message });
      }
    }
    return { evidence: items, errors };
  }

  function toEvidenceRow(item, run, agentId) {
    const source = oneLine(item && (item.sourceId || item.documentId || item.url || item.source)).toLowerCase();
    const key = oneLine(item && item.key) || evidenceKey(item || {});
    let quote = typeof item.quote === 'string' ? item.quote : null;
    let analysis = typeof item.analysis === 'string' ? item.analysis : null;
    // Defensive provenance: anything the model wrote is analysis, never a quote.
    if ((item && (item.generatedBy === 'model' || item.fromModel === true)) && quote) {
      analysis = [analysis, quote].filter(Boolean).join('\n');
      quote = null;
    }
    const score = Number(item.score) || 0;
    const confidence = item.confidence == null
      ? confidenceFor(score, item.corroborations).score
      : Number(item.confidence) || 0;
    return {
      id: oneLine(item && item.id) || makeId('evidence'),
      key,
      sessionId: run.session.id,
      agentId,
      kind: oneLine(item && item.kind) || EVIDENCE_KIND.PASSAGE,
      sourceType: oneLine(item && item.sourceType) || SOURCE_TYPE.LIBRARY,
      sourceId: source || null,
      documentId: item.documentId || (item.location && item.location.documentId) || null,
      title: oneLine(item.title).slice(0, 400),
      authors: oneLine(Array.isArray(item.authors) ? item.authors.join(', ') : item.authors).slice(0, 300),
      year: item.year == null ? null : String(item.year),
      url: item.url || null,
      doi: item.doi || null,
      identifier: item.identifier || null,
      location: item.location || null,
      quote,
      abstract: item.abstract || null,
      analysis,
      metadata: item.metadata && typeof item.metadata === 'object' ? item.metadata : {},
      score,
      confidence
    };
  }

  function dedupeItems(run, items) {
    if (evidence && typeof evidence.dedupe === 'function') {
      try {
        const deduped = evidence.dedupe(items);
        if (Array.isArray(deduped)) return deduped;
      } catch (err) {
        addError(run, { code: FAILURE.INTERNAL, source: 'evidence.dedupe', message: err && err.message });
      }
    }
    const seen = new Set();
    const out = [];
    for (const item of items || []) {
      const key = (item && item.key) || evidenceKey(item || {});
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(item);
    }
    return out;
  }

  function integrateEvidence(run, agentId, items) {
    const added = [];
    for (const item of items || []) {
      const row = toEvidenceRow(item, run, agentId);
      if (!row.key || run.poolKeys.has(row.key)) continue;
      let saved = null;
      try {
        saved = store.addEvidence(row);
      } catch (err) {
        run.poolKeys.delete(row.key);
        addError(run, { code: FAILURE.INTERNAL, source: 'evidence-write', message: err && err.message });
        continue;
      }
      if (!saved || !saved.id) continue;
      run.poolKeys.add(row.key);
      run.pool.push(saved);
      added.push(saved);
      emit(run, EVENT.EVIDENCE, {
        evidenceId: saved.id,
        key: saved.key,
        title: saved.title,
        kind: saved.kind,
        sourceType: saved.sourceType,
        agentId
      });
    }
    if (added.length) emitCounters(run);
    return added;
  }

  async function collectForTask(run, spec, task) {
    const collected = [];
    const errors = [];
    const terms = task.terms && task.terms.length ? task.terms : [run.session.question];
    const rounds = task.depth >= 3 ? 2 : 1;

    for (let round = 0; round < rounds; round += 1) {
      await gate(run);
      if (collected.length >= task.limit) break;
      const queryTerms = round === 0
        ? terms
        : uniqueStrings([
          ...(run.payload.decomposition ? run.payload.decomposition.subquestions : []),
          ...(task.remainingQuestions || [])
        ], 3);
      if (round > 0 && !queryTerms.length) break;

      for (const term of queryTerms) {
        await gate(run);
        if (collected.length >= task.limit) break;
        const params = {
          sessionId: run.session.id,
          agentId: spec.id,
          question: term,
          terms: [term],
          documentIds: task.documentIds,
          sources: task.sources,
          limit: Math.max(1, Math.min(task.limit - collected.length, Math.ceil(task.limit / Math.max(1, queryTerms.length)))),
          signal: run.controller.signal
        };
        let outcome = null;
        if (evidence && typeof evidence.collect === 'function') {
          try { outcome = await evidence.collect(params); }
          catch (err) {
            errors.push({ code: isAbort(err) ? FAILURE.CANCELLED : FAILURE.INTERNAL, source: 'evidence.collect', message: err && err.message });
            if (isAbort(err)) throw err;
          }
        } else {
          outcome = await fallbackCollect(run, task, term);
        }
        for (const item of (outcome && outcome.evidence) || []) {
          if (item) collected.push(item);
        }
        for (const failure of (outcome && outcome.errors) || []) {
          errors.push(failure || { code: FAILURE.NETWORK, source: 'unknown', message: 'A source returned no usable result.' });
        }
      }
    }

    for (const failure of errors) {
      addError(run, {
        code: failure.code || FAILURE.NETWORK,
        source: failure.source,
        agentId: spec.id,
        message: failure.reason || failure.message || 'A source was unavailable.'
      });
    }
    return dedupeItems(run, collected);
  }

  /* ------------------------------- findings ------------------------------- */

  function validateItem(run, item) {
    if (evidence && typeof evidence.validate === 'function') {
      try { return evidence.validate(item) || { valid: false, reason: 'No validation result.' }; }
      catch (err) { return { valid: false, reason: oneLine(err && err.message).slice(0, 200) || 'Validation failed.' }; }
    }
    return { valid: Boolean(item && (item.quote || item.abstract || item.title)), reason: null };
  }

  function summarize(run, items) {
    if (evidence && typeof evidence.summarize === 'function') {
      try {
        const text = evidence.summarize(items);
        if (typeof text === 'string' && text.trim()) return oneLine(text).slice(0, 600);
      } catch (_) { /* fall through to the derived summary */ }
    }
    if (!items.length) return 'No evidence was collected from the available sources.';
    const byType = {};
    for (const item of items) {
      const kind = item.kind || EVIDENCE_KIND.PASSAGE;
      byType[kind] = (byType[kind] || 0) + 1;
    }
    return `${items.length} evidence item(s) collected: ${Object.entries(byType).map(([kind, count]) => `${count} ${kind}`).join(', ')}.`;
  }

  function coverageFor(run, items) {
    const fallback = { covered: [], missing: [] };
    if (!evidence || typeof evidence.coverage !== 'function') return fallback;
    try {
      const result = evidence.coverage(items, run.session.question);
      return result && typeof result === 'object' ? result : fallback;
    } catch (_) { return fallback; }
  }

  function buildFindings(run, items) {
    const facts = [];
    const hypotheses = [];
    const evidenceIds = [];
    for (const item of items) {
      const validation = validateItem(run, item);
      // The statement is the retrieved text, never a model-authored sentence.
      const statement = oneLine(item.quote || item.abstract || item.title).slice(0, 500);
      if (validation.valid && statement) {
        facts.push({
          id: item.id,
          kind: item.kind,
          statement,
          analysis: item.analysis || null,
          evidenceIds: [item.id]
        });
        evidenceIds.push(item.id);
      } else {
        hypotheses.push({
          statement: statement || 'A source record could not be stated precisely.',
          reason: validation.reason || 'Not substantiated by retrieved text.',
          evidenceIds: []
        });
      }
    }
    const coverage = coverageFor(run, items);
    const missing = uniqueStrings(coverage.missing || [], 12);
    for (const gap of missing) {
      hypotheses.push({ statement: `Unresolved: ${gap}`, evidenceIds: [], kind: 'hypothesis' });
    }
    return {
      facts,
      hypotheses,
      evidenceIds,
      remainingQuestions: missing,
      conflicts: [],
      reliability: [],
      summary: summarize(run, items),
      analysis: null
    };
  }

  /* ------------------------------ agent work ------------------------------ */

  function buildTask(run, spec, index, specialistCount) {
    const decomposition = run.payload.decomposition || deterministicDecompose(run.session.question);
    const focus = ROLE_FOCUS[spec.role] || ROLE_FOCUS[AGENT_ROLES.GENERAL];
    const assigned = decomposition.terms.length
      ? decomposition.terms.filter((_, position) => position % specialistCount === index)
      : [run.session.question];
    const terms = uniqueStrings([...assigned, ...(run.input.documentIds || [])], 16);
    const phrased = [];
    for (const term of (terms.length ? terms : [run.session.question]).slice(0, 8)) {
      for (const word of focus.terms.slice(0, 2)) phrased.push(`${term} ${word}`);
    }
    return {
      id: spec.id,
      role: spec.role,
      question: run.session.question,
      objective: decomposition.objective,
      terms: uniqueStrings(phrased.length ? phrased : (terms.length ? terms : [run.session.question]), 18),
      documentIds: (run.input.documentIds || []).slice(),
      sources: (run.input.sources || []).slice(),
      limit: Math.max(8, Math.round(configFor(run.session.mode).limit / Math.max(1, specialistCount))),
      depth: configFor(run.session.mode).depth,
      instructions: `Collect real evidence for your assigned terms. Attribute every item to its source. Put model-written interpretation in analysis only.`
    };
  }

  async function specialistWork(run, spec) {
    const view = agentView(run, spec.id) || baseAgent(run, spec);
    const items = await collectForTask(run, spec, view.task || buildTask(run, spec, 0, 1));
    const added = integrateEvidence(run, spec.id, items);
    const findings = buildFindings(run, added);
    return {
      findings,
      evidenceIds: added.map((item) => item.id),
      summary: findings.summary,
      remainingQuestions: findings.remainingQuestions
    };
  }

  async function sourceReliability(run) {
    if (!retrieval || typeof retrieval.sourceStatus !== 'function') {
      return (run.payload.sources || []).map((source) => ({
        id: source.id, label: source.label, reliable: source.ready && source.configured && source.enabled
      }));
    }
    await gate(run);
    try {
      const outcome = await retrieval.sourceStatus();
      const statuses = Array.isArray(outcome) ? outcome : (outcome && Array.isArray(outcome.sources) ? outcome.sources : []);
      run.payload.sources = statuses.map((source) => ({
        id: source && source.id ? String(source.id) : null,
        label: oneLine(source && source.label).slice(0, 120) || String(source && source.id || 'source'),
        ready: source && source.ready !== false,
        configured: source && source.configured !== false,
        enabled: source && source.enabled !== false
      }));
    } catch (err) {
      addError(run, { code: FAILURE.NETWORK, source: 'source-status', message: err && err.message });
    }
    return (run.payload.sources || []).map((source) => ({
      id: source.id,
      label: source.label,
      reliable: Boolean(source.ready && source.configured && source.enabled)
    }));
  }

  async function criticWork(run, spec) {
    const pool = run.pool.slice();
    let conflicts = [];
    if (evidence && typeof evidence.conflicts === 'function') {
      try { conflicts = evidence.conflicts(pool) || []; }
      catch (err) {
        addError(run, { code: FAILURE.INTERNAL, source: 'evidence.conflicts', message: err && err.message });
      }
    }
    const reliability = await sourceReliability(run);
    const invalid = pool.filter((item) => !validateItem(run, item).valid);
    const findings = {
      facts: [],
      hypotheses: invalid.map((item) => ({
        statement: oneLine(item.quote || item.abstract || item.title).slice(0, 300),
        reason: (validateItem(run, item) || {}).reason || 'Not substantiated by retrieved text.',
        evidenceIds: [item.id]
      })),
      evidenceIds: pool.map((item) => item.id),
      remainingQuestions: [],
      conflicts: conflicts.map((conflict) => ({
        a: conflict.a || null,
        b: conflict.b || null,
        reason: oneLine(conflict.reason).slice(0, 300),
        evidence: Array.isArray(conflict.evidence) ? conflict.evidence.slice(0, 12) : []
      })),
      reliability,
      summary: `${pool.length} evidence item(s) reviewed; ${conflicts.length} conflict(s); ${invalid.length} unsubstantiated item(s).`,
      analysis: null
    };
    return {
      findings,
      evidenceIds: pool.map((item) => item.id),
      summary: findings.summary
    };
  }

  function buildReport(run) {
    const pool = run.pool.slice();
    const factClaims = [];
    const factsByRole = new Map();
    for (const view of run.agentViews.values()) {
      for (const fact of ((view.findings && view.findings.facts) || [])) {
        if (fact.evidenceIds && fact.evidenceIds.length) {
          factClaims.push({ text: fact.statement, evidenceIds: fact.evidenceIds.slice(), sourceRole: view.role });
          factsByRole.set(view.role, (factsByRole.get(view.role) || 0) + 1);
        }
      }
    }
    const conflicts = [];
    const missing = [];
    for (const view of run.agentViews.values()) {
      const findings = view.findings || {};
      for (const conflict of (findings.conflicts || [])) {
        conflicts.push({ reason: conflict.reason, evidenceIds: (conflict.evidence || []).slice() });
      }
      for (const question of (findings.remainingQuestions || [])) missing.push(oneLine(question));
    }
    const insufficient = pool.length < DEFAULTS.minEvidence;
    const summary = insufficient
      ? 'Insufficient evidence: no usable source material was retrieved for this question, so no answer is offered.'
      : `A structured report grounded in ${pool.length} evidence item(s) across ${factClaims.length} claim(s).`;
    const sections = [
      {
        id: 'executive-summary',
        title: 'Executive summary',
        claims: [{
          text: insufficient
            ? 'No evidence was retrieved from the available sources; the findings below are empty by design.'
            : summary,
          evidenceIds: pool.slice(0, 12).map((item) => item.id)
        }]
      },
      {
        id: 'findings',
        title: 'Findings',
        claims: factClaims.length
          ? factClaims
          : [{ text: 'No evidence-backed finding could be established.', evidenceIds: [] }]
      },
      {
        id: 'agreement',
        title: 'Agreement across specialists',
        claims: [...factsByRole.entries()].map(([role, count]) => ({
          text: `${role} contributed ${count} evidence-backed finding(s).`,
          evidenceIds: pool.filter((item) => item.sourceType).slice(0, 8).map((item) => item.id)
        }))
      },
      {
        id: 'conflicts',
        title: 'Conflicts',
        claims: conflicts.length
          ? conflicts.map((conflict) => ({ text: conflict.reason || 'Conflicting evidence.', evidenceIds: conflict.evidenceIds }))
          : [{ text: 'No conflicts were reported by the critic.', evidenceIds: [] }]
      },
      {
        id: 'gaps',
        title: 'Gaps and remaining questions',
        claims: uniqueStrings(missing, 12).length
          ? uniqueStrings(missing, 12).map((question) => ({ text: `Not covered: ${question}`, evidenceIds: [] }))
          : [{ text: 'No further gaps were identified from the collected evidence.', evidenceIds: [] }]
      },
      {
        id: 'limitations',
        title: 'Limitations',
        claims: [{
          text: insufficient
            ? 'This report is marked insufficient-evidence; it must not be cited as a finding.'
            : 'Claims are limited to the retrieved evidence identified by their ids; model-written interpretation is kept separate.',
          evidenceIds: []
        }]
      }
    ];
    return {
      id: makeId('report'),
      sessionId: run.session.id,
      question: run.session.question,
      mode: run.session.mode,
      createdAt: stamp(),
      generatedBy: 'engine',
      insufficient,
      offline: Boolean(run.payload.offline),
      evidenceIds: pool.map((item) => item.id),
      sections,
      summary,
      conflicts,
      gaps: uniqueStrings(missing, 12),
      analysis: null,
      stats: {
        evidence: pool.length,
        claims: factClaims.length,
        conflicts: conflicts.length,
        gaps: uniqueStrings(missing, 12).length
      }
    };
  }

  function modelAvailable() {
    if (!model) return false;
    try {
      if (typeof model.available === 'function') return Boolean(model.available());
      return typeof model.completeJson === 'function';
    } catch (_) { return false; }
  }

  async function synthesizerWork(run, spec) {
    const report = buildReport(run);
    if (modelAvailable() && typeof model.completeJson === 'function') {
      await gate(run);
      const specPrompt = promptSpec('synthesize', {
        question: run.session.question,
        mode: run.session.mode,
        evidence: run.pool.slice(0, 24),
        findings: report.stats
      });
      try {
        const outcome = await model.completeJson({
          system: specPrompt.system,
          prompt: specPrompt.prompt,
          schema: specPrompt.schema,
          label: 'lab-synthesize',
          signal: run.controller.signal
        });
        if (outcome && outcome.ok) {
          // Model prose lives in `analysis`; it never becomes a quote or a claim.
          report.analysis = oneLine(outcome.data && (
            outcome.data.analysis || outcome.data.summary || outcome.data.text ||
            outcome.data.overview
          )).slice(0, 4000) || null;
        } else if (outcome && outcome.ok === false) {
          addError(run, { code: outcome.code || FAILURE.NO_PROVIDER, message: outcome.reason || outcome.message || 'Model synthesis unavailable' });
        }
      } catch (err) {
        addError(run, { code: isAbort(err) ? FAILURE.CANCELLED : FAILURE.INTERNAL, message: err && err.message });
        if (isAbort(err)) throw err;
      }
    }
    run.payload.report = report;
    persist(run, true);
    return {
      findings: {
        facts: [],
        hypotheses: [],
        evidenceIds: report.evidenceIds.slice(),
        remainingQuestions: report.gaps.slice(),
        conflicts: report.conflicts,
        reliability: [],
        summary: report.summary,
        analysis: report.analysis
      },
      evidenceIds: report.evidenceIds.slice(),
      summary: report.summary,
      report
    };
  }

  async function executeAgent(run, spec) {
    const previous = agentView(run, spec.id) || baseAgent(run, spec, buildTask(run, spec, 0, 1));
    activeRun = run;
    try {
      await gate(run);
      const view = patchAgent(run, spec.id, {
        status: AGENT_STATUS.RUNNING,
        progress: 0.05,
        error: null
      }) || previous;
      emit(run, EVENT.LOG, { kind: 'agent-start', agentId: spec.id, role: spec.role });

      let result;
      if (spec.role === AGENT_ROLES.CRITIC) result = await criticWork(run, spec);
      else if (spec.role === AGENT_ROLES.SYNTHESIZER) result = await synthesizerWork(run, spec);
      else result = await specialistWork(run, spec);

      await gate(run);
      patchAgent(run, spec.id, {
        status: AGENT_STATUS.DONE,
        progress: 1,
        findings: result.findings,
        evidence: result.evidenceIds || [],
        error: null
      });
      emit(run, EVENT.LOG, { kind: 'agent-done', agentId: spec.id, role: spec.role, text: result.summary });
      emitCounters(run);
      return result;
    } catch (err) {
      const cancelled = run.controller.signal.aborted || isAbort(err);
      patchAgent(run, spec.id, {
        status: cancelled ? AGENT_STATUS.CANCELLED : AGENT_STATUS.FAILED,
        error: cancelled ? null : {
          code: (err && err.code) || FAILURE.INTERNAL,
          message: oneLine(err && err.message).slice(0, 400) || 'The agent could not finish.'
        }
      });
      if (!cancelled) {
        addError(run, { code: (err && err.code) || FAILURE.INTERNAL, agentId: spec.id, message: err && err.message });
      }
      // One failed agent never kills the session: the wave continues.
      return null;
    } finally {
      activeRun = null;
    }
  }

  /** Enqueue one agent behind the semaphore. Returns its result or null. */
  function scheduleAgent(run, spec) {
    const task = (async () => {
      let release = null;
      try {
        release = await run.semaphore.acquire(run.controller.signal);
        await gate(run);
        return await executeAgent(run, spec);
      } catch (err) {
        if (!isAbort(err)) {
          addError(run, { code: (err && err.code) || FAILURE.INTERNAL, agentId: spec.id, message: err && err.message });
        }
        return null;
      } finally {
        if (release) release();
      }
    })();
    return task;
  }

  async function executeWave(run, specs) {
    setStage(run, 'retrieve', `Running ${specs.length} specialist agent(s)`);
    setStage(run, 'extract', 'Collecting and deduplicating evidence');
    const results = await Promise.all(specs.map((spec) => scheduleAgent(run, spec)));
    if (run.controller.signal.aborted) throw abortError(run.controller.signal.reason);
    emitCounters(run);
    return results.filter(Boolean);
  }

  /* ------------------------------ run lifecycle --------------------------- */

  function finalize(run, flags = {}) {
    if (run.finalised) return sessionView(run);
    const cancelled = Boolean(flags.cancelled);
    const failed = Boolean(flags.failed);
    run.session.status = failed
      ? SESSION_STATUS.ERROR
      : (cancelled ? SESSION_STATUS.CANCELLED : SESSION_STATUS.DONE);
    run.session.stage = 'done';
    run.payload.stageDetail = null;
    run.session.progress = 1;
    run.session.partial = Boolean(flags.partial || run.outOfTime || cancelled || failed);
    run.session.error = failed
      ? oneLine(flags.error || 'The research session failed.').slice(0, 400)
      : null;
    run.session.completedAt = stamp();
    run.finalised = true;
    if (run.timer) { clearTimeout(run.timer); run.timer = null; }
    releasePause(run);
    if (run.unlink) { try { run.unlink(); } catch (_) {} run.unlink = null; }

    for (const view of run.agentViews.values()) {
      if ([AGENT_STATUS.QUEUED, AGENT_STATUS.RUNNING, AGENT_STATUS.WAITING].includes(view.status)) {
        view.status = cancelled || run.controller.signal.aborted ? AGENT_STATUS.CANCELLED : AGENT_STATUS.DONE;
        view.updatedAt = stamp();
        try {
          store.upsertAgent({
            id: view.id, sessionId: view.sessionId, role: view.role, label: view.label,
            status: view.status, task: view.task || {}, findings: view.findings || {},
            evidence: view.evidence || [], progress: view.progress || 0, error: view.error || null
          });
        } catch (err) { safeLog(`lab final agent write failed: ${err && err.message}`); }
      }
    }

    if (!run.payload.report) run.payload.report = buildReport(run);
    emitCounters(run);
    persist(run, true);
    emit(run, EVENT.DONE, {
      ok: !failed && !cancelled,
      cancelled,
      partial: run.session.partial,
      insufficient: Boolean(run.payload.report && run.payload.report.insufficient),
      session: sessionView(run)
    });
    return sessionView(run);
  }

  function failRun(run, err) {
    if (run.finalised) return;
    addError(run, { code: (err && err.code) || FAILURE.INTERNAL, message: err && err.message });
    finalize(run, { failed: true, error: err && err.message });
  }

  async function runSession(run, resumed = false) {
    try {
      let decomposition = run.payload.decomposition;
      if (!resumed || !decomposition) decomposition = await decompose(run);

      if (!resumed) {
        run.payload.plan = planAgents(run.session.mode, run.input.maxAgents);
        for (const spec of run.payload.plan) {
          const id = agentIdFor(run.session.id, spec.role);
          run.specs.set(id, { ...spec, id });
          const task = spec.specialist
            ? buildTask(run, { ...spec, id }, run.specs.size - 1, Math.max(1, run.payload.plan.filter((s) => s.specialist).length))
            : { id, role: spec.role, question: run.session.question, terms: [], documentIds: run.input.documentIds || [], sources: run.input.sources || [] };
          if (!agentView(run, id)) saveAgent(run, baseAgent(run, { ...spec, id }, task));
        }
        emit(run, EVENT.LOG, { kind: 'plan', text: `Planned ${run.payload.plan.length} agent(s) for ${run.session.mode} mode.` });
        persist(run, true);
        await discoverSources(run);
      }

      const specialists = [...run.specs.values()].filter((spec) => spec.specialist);
      const critic = [...run.specs.values()].find((spec) => spec.role === AGENT_ROLES.CRITIC);
      const synthesizer = [...run.specs.values()].find((spec) => spec.role === AGENT_ROLES.SYNTHESIZER);

      await executeWave(run, specialists);

      const insufficient = run.pool.length < DEFAULTS.minEvidence;
      if (insufficient && !resumed) {
        addError(run, {
          code: FAILURE.NO_EVIDENCE,
          message: 'No usable evidence was collected from any configured source. No answer is inferred.'
        });
      }

      // The critic and synthesizer are planned agents too, but run at their own
      // barriers so their report sees the whole shared evidence pool.
      await gate(run);
      setStage(run, 'compare', 'Comparing findings and checking conflicts');
      if (critic) {
        if (run.semaphore.capacity < 1) throw abortError('invalid semaphore');
        const release = await run.semaphore.acquire(run.controller.signal);
        try { await executeAgent(run, critic); }
        finally { release(); }
      }

      await gate(run);
      setStage(run, 'gaps', 'Identifying remaining questions');
      const missing = [];
      for (const view of run.agentViews.values()) {
        if (view.findings && Array.isArray(view.findings.remainingQuestions)) missing.push(...view.findings.remainingQuestions);
      }
      const gaps = uniqueStrings(missing, 20);
      run.payload.gaps = gaps;
      if (gaps.length) {
        emit(run, EVENT.LOG, { kind: 'gaps', text: `${gaps.length} question(s) remain unresolved.` });
      }
      emitCounters(run);

      await gate(run);
      setStage(run, 'synthesize', 'Building the evidence-linked report');
      if (synthesizer) {
        const release = await run.semaphore.acquire(run.controller.signal);
        try { await executeAgent(run, synthesizer); }
        finally { release(); }
      }
      if (!run.payload.report) run.payload.report = buildReport(run);

      await gate(run);
      run.session.status = SESSION_STATUS.DONE;
      finalize(run, { partial: Boolean(run.outOfTime) || insufficient });
    } catch (err) {
      if (isAbort(err)) finalize(run, { cancelled: !run.outOfTime, partial: true });
      else failRun(run, err);
    }
  }

  function clockFor(run) {
    const budget = clampInt(run.input.timeMs, 10000, CEILINGS.timeMs, DEFAULTS.timeMs);
    const timer = setTimeout(() => {
      if (run.finalised) return;
      run.outOfTime = true;
      addError(run, { code: FAILURE.TIMEOUT, message: 'The session time budget was spent; keeping the work completed so far.' });
      releasePause(run);
      run.controller.abort(new Error('session time budget'));
    }, budget);
    if (timer.unref) timer.unref();
    return timer;
  }

  function linkExternalSignal(run, signal) {
    if (!signal || typeof signal.addEventListener !== 'function') return () => {};
    const listener = () => {
      releasePause(run);
      run.controller.abort(signal.reason || new Error('cancelled by caller'));
    };
    if (signal.aborted) {
      listener();
      return () => {};
    }
    signal.addEventListener('abort', listener);
    return () => {
      try { signal.removeEventListener('abort', listener); }
      catch (_) { /* an already-detached signal is fine */ }
    };
  }

  function createRun(session, input, resumed = null) {
    const controller = createController(safeLog);
    const run = {
      session: {
        id: session.id,
        question: session.question,
        mode: session.mode,
        status: session.status,
        stage: session.stage,
        progress: Number(session.progress) || 0,
        projectId: session.projectId || null,
        payload: session.payload || {},
        error: session.error || null,
        createdAt: session.createdAt,
        updatedAt: stamp(),
        completedAt: null,
        partial: false
      },
      input: {
        documentIds: (input.documentIds || []).slice(),
        sources: (input.sources || []).slice(),
        maxAgents: input.maxAgents,
        timeMs: input.timeMs,
        signal: input.signal || null
      },
      payload: {
        ...(session.payload || {}),
        decomposition: resumed ? (session.payload || {}).decomposition : null,
        plan: resumed ? (session.payload || {}).plan || [] : [],
        report: resumed ? (session.payload || {}).report || null : null,
        gaps: resumed ? (session.payload || {}).gaps || [] : [],
        errors: [],
        sources: []
      },
      controller,
      semaphore: createSemaphore(DEFAULTS.concurrency),
      paused: false,
      pauseWaiters: new Set(),
      specs: new Map(),
      agentViews: new Map(),
      pool: [],
      poolKeys: new Set(),
      errors: [],
      lastPersist: 0,
      outOfTime: false,
      finalised: false,
      timer: null,
      unlink: null
    };

    if (resumed) {
      const savedEvidence = store.listEvidence(run.session.id, { limit: CEILINGS.evidence }) || [];
      for (const row of savedEvidence) {
        run.pool.push(row);
        if (row.key) run.poolKeys.add(row.key);
      }
      for (const agent of (store.listAgents(run.session.id) || [])) {
        run.agentViews.set(agent.id, agent);
      }
      for (const spec of (run.payload.plan || [])) {
        const id = agentIdFor(run.session.id, spec.role);
        run.specs.set(id, { ...spec, id });
      }
      if (!run.specs.size) {
        for (const spec of planAgents(run.session.mode, run.input.maxAgents)) {
          const id = agentIdFor(run.session.id, spec.role);
          run.specs.set(id, { ...spec, id });
        }
        run.payload.plan = [...run.specs.values()];
      }
      run.errors = Array.isArray(session.payload.errors) ? session.payload.errors.slice(-80) : [];
      run.payload.errors = run.errors;
    }

    run.unlink = linkExternalSignal(run, run.input.signal);
    return run;
  }

  function hydrateSession(sessionId) {
    return store.getSession(String(sessionId));
  }

  /* ------------------------------ public API ------------------------------ */

  async function start(params = {}) {
    if (disposed) return { ok: false, code: FAILURE.INTERNAL, error: 'The orchestrator has been disposed.' };
    const question = oneLine(params.question);
    if (!question) return { ok: false, code: 'invalid-question', error: 'A research session needs a question.' };
    const mode = Object.values(MODES).includes(params.mode) ? params.mode : MODES.DETAILED;
    const id = oneLine(params.id) || makeId('session');
    const session = store.createSession({
      id,
      question,
      mode,
      status: SESSION_STATUS.QUEUED,
      stage: 'objective',
      progress: 0,
      projectId: params.projectId || null,
      // Scoped inputs are persisted so a restart can resume/retry against the
      // same selection instead of silently searching the whole library.
      payload: {
        mode,
        offline: false,
        documentIds: Array.isArray(params.documentIds) ? params.documentIds.slice(0, 100) : [],
        sources: Array.isArray(params.sources) ? params.sources.slice(0, 40) : [],
        maxAgents: Number.isFinite(Number(params.maxAgents)) ? Number(params.maxAgents) : undefined,
        timeMs: Number.isFinite(Number(params.timeMs)) ? Number(params.timeMs) : undefined
      }
    });
    if (!session) return { ok: false, code: FAILURE.INTERNAL, error: 'The session could not be persisted.' };

    const run = createRun(session, {
      documentIds: Array.isArray(params.documentIds) ? params.documentIds.slice(0, 100) : [],
      sources: Array.isArray(params.sources) ? params.sources.slice(0, 40) : [],
      maxAgents: params.maxAgents,
      timeMs: params.timeMs,
      signal: params.signal || null
    });
    runs.set(run.session.id, run);
    run.timer = clockFor(run);
    persist(run, true);
    emit(run, EVENT.SESSION, { session: sessionView(run) });

    // Fire-and-forget: the caller gets the session immediately, work continues
    // in the background behind the semaphore.
    setImmediate(() => {
      if (run.finalised) return;
      run.session.status = SESSION_STATUS.RUNNING;
      persist(run, true);
      runSession(run).catch((err) => failRun(run, err));
    });

    return sessionView(run);
  }

  function get(sessionId) {
    const session = hydrateSession(sessionId);
    if (!session) return null;
    const agents = (store.listAgents(session.id) || []).map(slimAgent);
    const evidence = store.listEvidence(session.id, { limit: CEILINGS.evidence }) || [];
    const events = store.listEvents(session.id, { limit: 500 }) || [];
    const run = runs.get(session.id);
    const payload = session.payload || {};
    const counts = {
      agentsTotal: agents.length,
      agentsActive: agents.filter((agent) => [AGENT_STATUS.RUNNING, AGENT_STATUS.WAITING].includes(agent.status)).length,
      agentsDone: agents.filter((agent) => agent.status === AGENT_STATUS.DONE).length,
      agentsFailed: agents.filter((agent) => agent.status === AGENT_STATUS.FAILED).length,
      evidence: evidence.length,
      errors: Array.isArray(payload.errors) ? payload.errors.length : 0
    };
    return {
      ...session,
      stageInfo: stageView(session.stage),
      live: Boolean(run && !run.finalised),
      counters: payload.counters || counts,
      decomposition: payload.decomposition || null,
      plan: payload.plan || [],
      report: payload.report || null,
      gaps: payload.gaps || [],
      errors: payload.errors || [],
      agents,
      evidence,
      events
    };
  }

  function list(params = {}) {
    return (store.listSessions(params || {}) || []).map((session) => ({
      ...session,
      stageInfo: stageView(session.stage),
      live: Boolean(runs.get(session.id) && !runs.get(session.id).finalised)
    }));
  }

  function pause(sessionId) {
    const run = runs.get(String(sessionId));
    if (!run || run.finalised) {
      const session = hydrateSession(sessionId);
      if (!session || TERMINAL_SESSION_STATUS.has(session.status)) {
        return { ok: false, error: 'That session is not running.' };
      }
      const paused = store.updateSession(session.id, { status: SESSION_STATUS.PAUSED });
      return paused ? { ...paused, ok: true } : { ok: false, error: 'That session is not saved.' };
    }
    run.paused = true;
    run.session.status = SESSION_STATUS.PAUSED;
    releasePause(run);
    // Stop the clock while paused. A paused session must not burn its budget
    // and finalise as a partial success behind the user's back.
    if (run.timer) {
      clearTimeout(run.timer);
      run.timer = null;
      run.pausedAt = now();
    }
    persist(run, true);
    emit(run, EVENT.SESSION, { session: sessionView(run), paused: true });
    return sessionView(run);
  }

  function resume(sessionId) {
    const run = runs.get(String(sessionId));
    if (run && !run.finalised && !run.controller.signal.aborted) {
      if (!run.paused) return sessionView(run);
      run.paused = false;
      run.session.status = SESSION_STATUS.RUNNING;
      if (run.pausedAt) {
        const spent = Number(now()) - Number(run.pausedAt);
        run.input.timeMs = Math.max(10000, Number(run.input.timeMs || 0) - spent);
        run.pausedAt = null;
        if (run.timer) clearTimeout(run.timer);
        run.timer = clockFor(run);
      }
      releasePause(run);
      persist(run, true);
      emit(run, EVENT.SESSION, { session: sessionView(run), resumed: true });
      return sessionView(run);
    }
    const session = hydrateSession(sessionId);
    if (!session) return { ok: false, error: 'That research session is not saved on this machine.' };
    if (TERMINAL_SESSION_STATUS.has(session.status)) {
      return { ok: false, error: 'That session has already finished.' };
    }
    const saved = session.payload || {};
    const rebuilt = createRun(session, {
      documentIds: Array.isArray(saved.documentIds) ? saved.documentIds : [],
      sources: Array.isArray(saved.sources) ? saved.sources : [],
      maxAgents: Number.isFinite(Number(saved.maxAgents)) ? Number(saved.maxAgents) : undefined,
      timeMs: Number.isFinite(Number(saved.timeMs)) ? Number(saved.timeMs) : undefined
    }, session);
    runs.set(rebuilt.session.id, rebuilt);
    rebuilt.timer = clockFor(rebuilt);
    rebuilt.session.status = SESSION_STATUS.RUNNING;
    persist(rebuilt, true);
    emit(rebuilt, EVENT.SESSION, { session: sessionView(rebuilt), resumed: true });
    setImmediate(() => {
      if (rebuilt.finalised) return;
      runSession(rebuilt, true).catch((err) => failRun(rebuilt, err));
    });
    return sessionView(rebuilt);
  }

  function cancel(sessionId) {
    const run = runs.get(String(sessionId));
    if (!run || run.finalised) {
      const session = hydrateSession(sessionId);
      if (!session || TERMINAL_SESSION_STATUS.has(session.status)) {
        return { ok: false, error: 'That session is not running.' };
      }
      const cancelled = store.updateSession(session.id, { status: SESSION_STATUS.CANCELLED });
      for (const agent of (store.listAgents(session.id) || [])) {
        if (![AGENT_STATUS.DONE, AGENT_STATUS.FAILED, AGENT_STATUS.CANCELLED].includes(agent.status)) {
          store.upsertAgent({
            id: agent.id, sessionId: agent.sessionId, role: agent.role, label: agent.label,
            status: AGENT_STATUS.CANCELLED, task: agent.task || {}, findings: agent.findings || {},
            evidence: agent.evidence || [], progress: agent.progress || 0, error: agent.error || null
          });
        }
      }
      return cancelled ? { ...cancelled, ok: true, cancelled: true } : { ok: false, error: 'That session is not saved.' };
    }
    releasePause(run);
    run.controller.abort(new Error('cancelled by the operator'));
    run.session.status = SESSION_STATUS.CANCELLED;
    for (const view of run.agentViews.values()) {
      if (![AGENT_STATUS.DONE, AGENT_STATUS.FAILED, AGENT_STATUS.CANCELLED].includes(view.status)) {
        saveAgent(run, { ...view, status: AGENT_STATUS.CANCELLED });
      }
    }
    persist(run, true);
    if (run.timer) { clearTimeout(run.timer); run.timer = null; }
    if (run.unlink) { try { run.unlink(); } catch (_) {} run.unlink = null; }
    emit(run, EVENT.LOG, { kind: 'cancelled', text: 'Research cancelled; completed work is kept.' });
    return sessionView(run);
  }

  async function retryAgent(sessionId, agentId) {
    const id = String(agentId);
    const run = runs.get(String(sessionId));
    const session = hydrateSession(sessionId);
    if (!session) return { ok: false, error: 'That research session is not saved on this machine.' };
    if (TERMINAL_SESSION_STATUS.has(session.status)) {
      return { ok: false, error: 'That session has finished; start a new one to research further.' };
    }
    let live = run;
    if (!live || live.finalised) {
      const saved = session.payload || {};
      const rebuilt = createRun(session, {
        documentIds: Array.isArray(saved.documentIds) ? saved.documentIds : [],
        sources: Array.isArray(saved.sources) ? saved.sources : [],
        maxAgents: Number.isFinite(Number(saved.maxAgents)) ? Number(saved.maxAgents) : undefined,
        timeMs: Number.isFinite(Number(saved.timeMs)) ? Number(saved.timeMs) : undefined
      }, session);
      runs.set(rebuilt.session.id, rebuilt);
      live = rebuilt;
    }
    const spec = live.specs.get(id);
    if (!spec) return { ok: false, error: 'That agent is not part of this session.' };
    const view = live.agentViews.get(id);
    if (view && [AGENT_STATUS.RUNNING, AGENT_STATUS.QUEUED].includes(view.status)) {
      return { ok: false, error: 'That agent is already working.' };
    }
    saveAgent(live, {
      ...(view || baseAgent(live, spec, buildTask(live, spec, 0, 1))),
      status: AGENT_STATUS.QUEUED,
      progress: 0,
      error: null
    });
    if (live.controller.signal.aborted) {
      // A rebuilt run starts with a fresh controller; a live aborted one cannot retry.
      return { ok: false, error: 'That session was cancelled; resume it first.' };
    }
    const result = await scheduleAgent(live, spec);
    if (spec.role === AGENT_ROLES.SYNTHESIZER) {
      live.payload.report = buildReport(live);
      persist(live, true);
    }
    return result
      ? slimAgent(live.agentViews.get(id))
      : { ok: false, error: 'The agent could not be retried.', agent: slimAgent(live.agentViews.get(id)) };
  }

  function remove(sessionId) {
    const run = runs.get(String(sessionId));
    if (run) {
      run.controller.abort(new Error('session removed'));
      releasePause(run);
      if (run.timer) clearTimeout(run.timer);
      if (run.unlink) run.unlink();
      run.finalised = true;
      runs.delete(String(sessionId));
    }
    return store.deleteSession(String(sessionId)) || { deleted: false };
  }

  function status() {
    let sessions = 0;
    try { sessions = (store.listSessions({ limit: 500 }) || []).length; }
    catch (err) { safeLog(`lab status failed: ${err && err.message}`); }
    let active = 0;
    for (const run of runs.values()) if (!run.finalised) active += 1;
    return {
      available: !disposed,
      sessions,
      active,
      model: modelAvailable(),
      disposed
    };
  }

  function dispose() {
    if (disposed) return;
    disposed = true;
    for (const run of runs.values()) {
      run.controller.abort(new Error('orchestrator disposed'));
      releasePause(run);
      if (run.timer) clearTimeout(run.timer);
      if (run.unlink) run.unlink();
      run.finalised = true;
    }
    runs.clear();
  }

  return {
    start, get, list, pause, resume, cancel, retryAgent, remove, status, dispose
  };
}

module.exports = { createLabOrchestrator };
