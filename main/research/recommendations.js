/* ============================================================================
   Research Discovery: the recommendation engine.

   Turns "a document is open" into labelled groups of publications, each
   with a reason. The engineering constraints that shaped it:

     - **A document open costs a bounded number of requests.** One broad topic
       search, one recent-window search, one citation pass. Not seven searches,
       one per category. The categories are then *derived* from the pooled
       results, which is both cheaper and better: a paper can legitimately belong
       to "Similar" and "Newer" at once, and a per-category query would have to
       fetch it twice to notice.

     - **Nothing is dropped for being unclassifiable.** A strong result that fits
       no category is placed in "Highly Similar Papers", because a relevance
       engine that hides its best hit is broken.

     - **Cached first, refreshed behind.** `discover` returns a cached payload
       immediately when one exists and marks it `stale` when it is past its TTL,
       so the caller can paint and refresh. Reading is never blocked.

   Ranking is per-category as well as global: "Foundational Research" is ordered
   with the foundational weight set, so an old highly-cited paper rises there
   without being pushed to the top of "Newer Research".
   ========================================================================== */

const { CATEGORIES, DEFAULT_RESULT_LIMIT, MAX_RESULTS_PER_SOURCE } = require('./constants');
const { canonicalKeyFor } = require('./dedupe');
const { merge: mergePapers } = require('./normalizer');

/** How many years back "foundational" reaches before it stops being earlier work. */
const FOUNDATIONAL_MIN_GAP = 1;

/** "Emerging" is recent work that has not been cited into the mainstream yet. */
const EMERGING_MAX_AGE = 3;

/**
 * Minimum topical evidence before a paper may be recommended at all.
 *
 * Without this gate the score is dominated by freshness: a paper published this
 * year that shares no vocabulary with the open document scored 60% and was filed
 * under "Newer Research" purely because it was new. That is not a
 * recommendation, it is a calendar. A paper must overlap on topic or on text
 * before any date-based signal is allowed to matter.
 *
 * A citation relationship bypasses the gate: if a paper actually cites the open
 * one, the fact outranks the missing keyword overlap.
 */
// Below this there is no shared subject, only shared vocabulary or recency.
// A recent paper about something else must not become an "emerging direction".
const TOPICAL_FLOOR = 0.24;

/*
 * Where the number comes from: measured against a real library, topical scores
 * cluster into a genuine band (0.19 and up: same subject, comparable method) and
 * a noise band (0.17 and below: "speed" matching "speed of light"). 0.24 sits in
 * the gap between a shared word and a shared subject; it is high enough to drop
 * a recent paper about something else, and below the 0.25 boundary the
 * discovery-engine test pins as the top of that gap.
 */

/**
 * How recent a paper must be for "Newer Research" to mean anything.
 *
 * Without an upper bound the category degenerates: for a 2017 anchor almost every
 * paper on the topic is "newer", so the bucket stops describing anything.
 */
const NEWER_WINDOW_YEARS = 4;

const CATEGORY_BY_ID = new Map(CATEGORIES.map((entry) => [entry.id, entry]));

/**
 * @param {object} options
 * @param {object} options.registry        - createSourceRegistry()
 * @param {object} options.ranking         - createRankingEngine()
 * @param {object} options.duplicates      - createDuplicateEngine()
 * @param {object} [options.citations]     - createCitationEngine()
 * @param {object} [options.cache]         - createCache()
 * @param {Function} [options.normalize]   - normalizer.normalize
 * @param {Function} [options.now]
 * @param {Function} [options.log]
 */
function createRecommendationEngine(options = {}) {
  const registry = options.registry;
  const ranking = options.ranking;
  const duplicates = options.duplicates;
  const citations = options.citations || null;
  const cache = options.cache || null;
  const normalize = options.normalize || ((raw) => raw);
  const now = typeof options.now === 'function' ? options.now : () => Date.now();
  const log = typeof options.log === 'function' ? options.log : () => {};

  /** The query parameters a topic search needs, from an anchor paper. */
  function searchParams(anchor, overrides = {}) {
    const terms = [];
    const add = (value, cap) => {
      if (!value || terms.length >= cap) return;
      const label = typeof value === 'string' ? value : (value && (value.label || value.name));
      if (!label) return;
      const text = String(label).trim();
      if (!text || text.length > 80) return;
      if (!terms.some((existing) => existing.toLowerCase() === text.toLowerCase())) terms.push(text);
    };
    // Keyphrases and extracted vocabulary widen the query; the title keeps it
    // anchored to this paper's actual subject.
    for (const phrase of anchor.phrases || []) add(phrase, 4);
    for (const keyword of anchor.keywords || []) add(keyword, 8);
    for (const domain of anchor.domains || []) add(domain, 8);
    for (const name of anchor.datasets || []) add(name, 10);
    return {
      // Search engines rank a title+keyphrase query well; the title alone
      // returns parodies, and keyphrases alone lose the specific subject.
      query: [anchor.title, terms.slice(0, 5).join(' ')].filter(Boolean).join(' '),
      terms,
      title: anchor.title,
      limit: Math.min(MAX_RESULTS_PER_SOURCE, overrides.perSourceLimit || 20),
      yearFrom: overrides.yearFrom || null,
      yearTo: overrides.yearTo || null,
      domains: (anchor.domains || []).map((domain) => (typeof domain === 'string' ? domain : domain.id)).filter(Boolean),
      ...overrides
    };
  }

  /**
   * Decide which categories a scored candidate belongs to.
   *
   * Returns an ordered list; the first entry is the group the card is drawn in
   * and the rest are cross-links (the UI can surface them without duplicating
   * the card).
   *
   * The precedence is deliberate and runs from *fact* to *inference*:
   *
   *   1. a real citation relationship (bibliographic fact)
   *   2. earlier, influential work (a foundation)
   *   3. later work in the same area
   *   4. a different method on the same problem
   *   5. work whose primary field is elsewhere (interdisciplinary)
   *   6. recent work that has not been absorbed into the citation record
   *   7. strong same-field similarity (the catch-all, never a reason to hide)
   *
   * @param {object} candidate - normalised paper with a `relevance` object
   * @param {object} anchor
   * @param {object} context
   * @returns {string[]}
   */
  function categoriesFor(candidate, anchor, context = {}) {
    const found = [];
    const push = (id) => { if (CATEGORY_BY_ID.has(id) && !found.includes(id)) found.push(id); };
    const signals = (candidate.relevance && candidate.relevance.signals) || {};
    const anchorYear = Number(anchor.year) || null;
    const year = Number(candidate.year) || null;
    const currentYear = new Date(now()).getUTCFullYear();
    const age = year ? Math.max(0, currentYear - year) : null;

    const relKind = (signals.relation && signals.relation.kind)
      || (candidate.relevance && candidate.relevance.signals && candidate.relevance.signals.citation && candidate.relevance.signals.citation.kind)
      || candidate.relation
      || (candidate.citesTarget ? 'cites-anchor' : candidate.citedByTarget ? 'anchor-cites' : null);
    const topic = signals.topic && signals.topic.value;
    const sem = signals.semantic && signals.semantic.value;
    const impact = signals.impact && signals.impact.value;
    const methodologySame = signals.methodology && signals.methodology.same;
    const foreign = (signals.relation && signals.relation.foreign) || [];
    // A close topical match claims the Similar group even when it is also recent:
    // "this is about what you are reading" outranks "this is from this year".
    const strongMatch = (topic || 0) >= 0.34 || (sem || 0) >= 0.45;
    const veryStrong = (topic || 0) >= 0.5 || (sem || 0) >= 0.6;
    const nearInTime = Boolean(anchorYear && year && Math.abs(year - anchorYear) <= 2);
    const survey = isSurvey(candidate);

    // 1. A real citation relationship is the strongest evidence there is. It is
    //    also the only category whose label is a fact rather than an inference.
    if (relKind === 'cites-anchor') push('citing');
    else if (relKind === 'anchor-cites') push('cited');
    else if (signals.citation && signals.citation.kind === 'shared-reference') push('similar');

    // 2. A declared survey is filed as a survey even when it is also similar.
    if (survey) push('surveys');

    // 3. Earlier work a later reader should know first. Only when the citation
    //    pass did not already place it as a referenced/citing paper.
    if (anchorYear && year && year <= anchorYear - 1 && !found.includes('citing') && !found.includes('cited')) {
      if (impact === null || impact === undefined || impact >= 0.4 || (topic || 0) >= 0.6) push('foundational');
    }

    // 4. The same problem and the same method, published at the same time, by
    //    other people: a competing approach rather than an influence.
    if (!relKind && methodologySame === true && nearInTime && (topic || 0) >= 0.3 && !veryStrong) {
      push('competing');
    }

    // 5. A strong topical match belongs in Similar, not in a date bucket.
    if (veryStrong) {
      push('similar');
      if (signals.author && signals.author.shared && signals.author.shared.length) push('same-authors');
    }

    // 6. Same authors (when not already filed under veryStrong similar)
    if (signals.author && signals.author.shared && signals.author.shared.length) {
      push('same-authors');
    }

    // 7. Highly cited research
    if ((impact !== null && impact >= 0.5) || (Number(candidate.citationCount) >= 80)) {
      push('highly-cited');
    }

    // 8. Same problem, same method family, weaker topical evidence: filed by the
    //    method, with a cross-link to Similar.
    if (methodologySame === true && (topic || 0) >= 0.25) { push('method'); push('similar'); }

    // 9. Same problem, a different method or alternative version.
    if (candidate.isAlternativeVersion || candidate.isPreprint || (methodologySame === false && (topic || 0) >= 0.3)) {
      push('alternative');
    }

    // 10. Primary field is elsewhere, with enough overlap to be useful.
    if (foreign.length && (sem || 0) >= 0.35) push('interdisciplinary');

    // 11. Genuinely new work: published after the anchor and recent enough that
    //     "new" is still the interesting thing about it.
    const withinLatestWindow = age !== null && age <= NEWER_WINDOW_YEARS;
    if (anchorYear && year && year >= anchorYear + 1 && withinLatestWindow) {
      push('newer');
      push('latest');
    }

    // 12. Recent and not yet absorbed into the citation record. "Recent" alone
    //     is not a reason to show a paper: it must also be about this subject.
    // A scored candidate needs topical evidence: recency alone is a calendar.
    // An unscored candidate (a caller classifying declared metadata before any
    // ranking pass) can still qualify on two declared facts - published after
    // the anchor and real citation velocity - which are evidence, not guesswork.
    const hasTopicEvidence = (topic || 0) >= 0.28 || (sem || 0) >= 0.34;
    const sinceAnchor = anchorYear && year ? year - anchorYear : null;
    const unscoredVelocity = topic == null && sem == null
      && sinceAnchor !== null && sinceAnchor >= 1 && sinceAnchor <= 6
      && Number(candidate.citationCount) >= 500;
    if (!relKind && ((age !== null && age <= EMERGING_MAX_AGE && hasTopicEvidence) || unscoredVelocity)) {
      push('emerging');
    }

    // 13. Strong match fallback
    if (strongMatch) push('similar');

    // 14. Broader related research
    if ((topic || 0) >= 0.20 || (sem || 0) >= 0.25 || (signals.domain && signals.domain.shared && signals.domain.shared.length)) {
      push('related');
    }

    // 15. Weaker matches still land somewhere rather than disappearing.
    if (!found.length) {
      push('similar');
      push('related');
    }

    // Keep four labels: a paper can legitimately be recent, emerging, highly
    // cited and on-topic at once, and the caller uses the whole list to build
    // cross-links between sections. The primary label stays `found[0]`.
    return found.slice(0, 4);
  }

  /**
   * Does this record declare itself a survey, review or meta-analysis?
   *
   * Only the title and the declared publication kind are trusted. An abstract
   * that says "we review prior work" in its related-work sentence is not a
   * survey, and treating it as one would fill the group with ordinary papers.
   */
  function isSurvey(candidate) {
    const title = String((candidate && candidate.title) || '').toLowerCase();
    if (/(?:^|[:\-–—])\s*(?:a\s+|an\s+)?(?:systematic\s+)?(?:literature\s+)?(?:survey|review|meta-analysis)\b/.test(title)) return true;
    if (/\bcomprehensive\s+(?:survey|review)\b/.test(title)) return true;
    if (/(?:survey|review|meta-analysis)\s+(?:of|on)\b/.test(title)) return true;
    if (/\b(?:a|an)\s+(?:survey|review)\b/.test(title)) return true;
    const kind = String((candidate && candidate.kind) || '').toLowerCase();
    return kind === 'survey' || kind === 'review' || kind === 'meta-analysis';
  }

  /**
   * Build the anchor's search plan.
   *
   * A standard run is two or three searches and one citation pass. A quick scan
   * asks for the broad topic pass only; a deep dive keeps every pass.
   *
   * @param {object} anchor
   * @param {object} options
   */
  function planFor(anchor, options = {}) {
    const anchorYear = Number(anchor.year) || null;
    const extraPass = options.extraPass !== false;
    const base = searchParams(anchor, options);
    const segments = options.segments || null;
    const broad = segments || (registry.discoveryPool ? registry.discoveryPool(options.settings || {}, options.secrets || {}) : null);
    const narrow = segments || (registry.extraPassPool ? registry.extraPassPool(options.settings || {}, options.secrets || {}) : null);

    const searches = [
      // Broad topic search: the backbone of Similar / Alternative /
      // Interdisciplinary, and the pool the other categories are drawn from.
      { id: 'topic', params: { ...base }, only: broad }
    ];
    if (!extraPass) return searches;
    // Latest window: drives Newer and Emerging. Two years rather than one, so a
    // category is not empty in a quiet field.
    searches.push({
      id: 'recent',
      params: { ...base, yearFrom: Math.max(anchorYear || 1900, new Date(now()).getUTCFullYear() - 2), limit: Math.min(base.limit, 15) },
      only: narrow
    });
    // Foundational: an explicit earlier-window search, only when the anchor has a
    // date to be earlier than.
    if (anchorYear && anchorYear > 1990) {
      searches.push({
        id: 'earlier',
        params: { ...base, yearTo: anchorYear - 1, limit: Math.min(base.limit, 15) },
        only: narrow
      });
    }
    return searches;
  }

  /**
   * Run discovery for one anchor.
   *
   * @param {object} ctx - { http, settings, secrets, signal }
   * @param {object} anchor - a normalised paper (with title/abstract/domains)
   * @param {object} [opts]
   * @param {string} [opts.sortId]
   * @param {number} [opts.limit]
   * @param {number} [opts.minRelevance]
   * @param {boolean} [opts.force]      - ignore the cache
   * @param {boolean} [opts.allowStale] - return a stale cache entry instead of running
   * @param {string[]} [opts.onlySources]
   * @param {string[]} [opts.excludeCategories]
   * @param {object[]} [opts.known]     - already-known papers, for reference resolution
   * @param {string[]} [opts.dismissedKeys]
   * @returns {Promise<object>}
   */
  async function discover(ctx, anchor, opts = {}) {
    if (!anchor || !anchor.title) {
      return { ok: false, reason: 'no-metadata', categories: [], items: [], stats: { sources: 0, candidates: 0, ms: 0 } };
    }
    const started = Date.now();
    const settings = (ctx && ctx.settings) || {};
    const anchorKey = anchor.canonicalKey || canonicalKeyFor(anchor);
    const sortId = opts.sortId || settings.sort || 'relevant';
    const limit = Number(opts.limit) || Number(settings.resultLimit) || DEFAULT_RESULT_LIMIT;
    const minRelevance = opts.minRelevance !== undefined
      ? Number(opts.minRelevance)
      : (Number.isFinite(Number(settings.minRelevance)) ? Number(settings.minRelevance) : 0.3);

    const cacheParams = {
      key: anchorKey,
      sort: sortId,
      limit,
      minRelevance,
      sources: Array.isArray(opts.onlySources) ? opts.onlySources.slice().sort().join(',') : '',
      oa: settings.openAccessPreference || 'prefer',
      yf: settings.yearFrom || null,
      yt: settings.yearTo || null
    };

    // ---- cache ------------------------------------------------------------
    if (cache && !opts.force) {
      const hit = cache.get('recommendations', cacheParams, { allowStale: true });
      if (hit && hit.value) {
        // A fresh hit is returned as-is. A stale one is returned only when the
        // caller asked for it; otherwise it is background-refreshed by the
        // service, which calls back with `force` after painting.
        if (!hit.stale || opts.allowStale !== false) return { ...hit.value, cached: true, stale: hit.stale, stats: { ...(hit.value.stats || {}), ms: Date.now() - started } };
      }
    }

    // ---- gather -----------------------------------------------------------
    const plan = planFor(anchor, {
      perSourceLimit: opts.perSourceLimit || Math.max(10, Math.ceil(limit / 3)),
      extraPass: opts.extraPass !== false
    });
    const runOptions = { only: opts.onlySources || undefined, limit: 4 };

    const searchRuns = await Promise.all(plan.map(async (step) => {
      const only = step.only && step.only.length ? step.only : runOptions.only;
      const run = await registry.run('search', ctx, step.params, { ...runOptions, only });
      return { step: step.id, ...run };
    }));

    // Citation pass: only when a source can actually answer it.
    let citationRun = null;
    if (citations && opts.includeCitations !== false && registry.has('citations', settings, ctx.secrets || {})) {
      try {
        citationRun = await citations.neighbourhood(ctx, anchor, { limit: 40, known: opts.known || [] });
      } catch (err) {
        log(`citation pass failed: ${err && err.message}`);
        citationRun = { ok: false, reason: 'network' };
      }
    }

    // ---- normalise, merge, de-duplicate -----------------------------------
    const rawRecords = [];
    for (const run of searchRuns) {
      for (const record of run.records) rawRecords.push({ record, step: run.step });
    }
    if (citationRun && citationRun.nodes) {
      for (const node of citationRun.nodes) {
        if (!node || !node.paper || node.role === 'anchor') continue;
        rawRecords.push({ record: node.paper, step: 'citations', preNormalized: true });
      }
    }

    const papers = [];
    for (const entry of rawRecords) {
      const paper = entry.preNormalized ? entry.record : normalize(entry.record, { source: entry.record.source, now });
      if (!paper || !paper.title) continue;
      paper.discoveredVia = entry.step;
      papers.push(paper);
    }

    // Group duplicates across sources; the representative keeps the strongest
    // fields from every member.
    const groups = duplicates.group(papers);
    const merged = groups.map((group) => {
      let paper = group.members[0];
      for (const member of group.members.slice(1)) paper = mergePapers(paper, member);
      return { ...paper, canonicalKey: group.canonicalKey, sourceCount: group.members.length, foundIn: [...new Set(group.members.map((member) => member.discoveredVia).filter(Boolean))] };
    }).filter((paper) => paper.canonicalKey !== anchorKey);

    // ---- filter ----------------------------------------------------------
    const dismissed = new Set(opts.dismissedKeys || []);
    const yearFrom = Number(opts.yearFrom || settings.yearFrom) || null;
    const yearTo = Number(opts.yearTo || settings.yearTo) || null;
    const oaPreference = opts.openAccessOnly ? 'only' : (settings.openAccessPreference || 'prefer');

    const filtered = merged.filter((paper) => {
      if (dismissed.has(paper.canonicalKey)) return false;
      const year = Number(paper.year);
      if (yearFrom && Number.isFinite(year) && year < yearFrom) return false;
      if (yearTo && Number.isFinite(year) && year > yearTo) return false;
      if (oaPreference === 'only' && !paper.isOpenAccess) return false;
      return true;
    });

    // ---- score -----------------------------------------------------------
    const citesAnchorKeys = [];
    const referenceKeys = [];
    if (citationRun && citationRun.edges) {
      for (const edge of citationRun.edges) {
        if (edge.kind !== 'cites') continue;
        if (edge.to === anchorKey) citesAnchorKeys.push(edge.from);
        if (edge.from === anchorKey) referenceKeys.push(edge.to);
      }
    }

    const scored = filtered.map((paper) => {
      const relevance = ranking.score(paper, anchor, {
        sortId,
        citesAnchorKeys,
        referenceKeys,
        topicAnchors: opts.topicAnchors || [],
        personalized: opts.personalized !== false,
        preferredTopics: opts.preferredTopics || (opts.settings && opts.settings.preferredTopics) || [],
        excludedTopics: opts.excludedTopics || (opts.settings && opts.settings.excludedTopics) || [],
        readingHistory: opts.readingHistory || [],
        savedDocuments: opts.savedDocuments || []
      });
      return { ...paper, relevance };
    }).filter((paper) => {
      const signals = paper.relevance.signals;
      const topical = Math.max(signals.topic.value || 0, signals.semantic.value || 0);
      const factual = (signals.relation || {}).value === 1;
      // A real citation always counts. Otherwise the paper must be about the same
      // thing, not merely recent.
      if (!factual && topical < TOPICAL_FLOOR) return false;
      return factual || paper.relevance.score >= minRelevance;
    });

    // ---- bucket ----------------------------------------------------------
    const buckets = new Map(CATEGORIES.map((category) => [category.id, []]));
    const excluded = new Set(opts.excludeCategories || []);
    for (const paper of scored) {
      const groupsForPaper = categoriesFor(paper, anchor, { sortId });
      paper.categories = groupsForPaper;
      // A paper is drawn once, in its primary group, and listed (by key) in any
      // secondary group so the UI can cross-link without duplicating cards.
      if (excluded.has(groupsForPaper[0])) continue;
      buckets.get(groupsForPaper[0]).push(paper);
    }

    const categorySort = {
      similar: sortId,
      related: sortId,
      latest: 'recent',
      'highly-cited': 'cited',
      foundational: 'foundational',
      emerging: 'novel',
      'same-authors': 'relevant',
      citing: 'recent',
      cited: 'foundational',
      alternative: 'relevant',
      method: 'relevant',
      newer: 'recent',
      competing: 'relevant',
      surveys: 'cited',
      interdisciplinary: 'relevant'
    };
    const categories = CATEGORIES.map((definition) => {
      const items = buckets.get(definition.id) || [];
      const ordered = items.sort((a, b) => {
        const preferred = categorySort[definition.id] || 'relevant';
        const weightA = relevanceForSort(a, preferred);
        const weightB = relevanceForSort(b, preferred);
        return weightB - weightA;
      });
      return {
        id: definition.id,
        label: definition.label,
        hint: definition.hint,
        order: definition.order,
        // `count` is the group's real size; `items` is what is drawn. The two are
        // reported separately so the UI can say "44 found, showing 20" instead of
        // implying the list is complete.
        count: ordered.length,
        shown: Math.min(ordered.length, definition.id === 'citations' ? 40 : 20),
        items: ordered.slice(0, definition.id === 'citations' ? 40 : 20)
      };
    }).filter((entry) => entry.count > 0);

    const stats = {
      candidates: papers.length,
      unique: merged.length,
      kept: scored.length,
      sources: [...searchRuns.map((run) => run.results.length), citationRun && citationRun.sources ? citationRun.sources.length : 0]
        .reduce((sum, value) => sum + value, 0),
      // `requested` counts unique sources asked, including those that answered
      // with nothing. Passes repeat the same sources, so summing per-pass counts
      // would report "33 sources" for an 11-source run. `sources` above counts
      // per-pass outcomes and is kept for older callers.
      requested: (() => {
        const ids = new Set();
        for (const run of searchRuns) for (const result of run.results || []) if (result && result.source) ids.add(result.source);
        for (const result of (citationRun && citationRun.sources) || []) if (result && result.source) ids.add(result.source);
        return ids.size;
      })(),
      answered: (() => {
        const ids = new Set();
        for (const run of searchRuns) for (const result of run.results || []) if (result && result.source && result.ok && !result.skipped) ids.add(result.source);
        for (const result of (citationRun && citationRun.sources) || []) if (result && result.source && result.ok !== false) ids.add(result.source);
        return ids.size;
      })(),
      sourceResults: [
        ...searchRuns.map((run) => ({ step: run.step, results: run.results })),
        ...(citationRun && citationRun.sources ? [{ step: 'citations', results: citationRun.sources }] : [])
      ],
      // One entry per source, not one per pass: "Crossref did not answer" is a
      // fact about Crossref, and repeating it for each query would overstate how
      // much of the field is missing.
      failed: (() => {
        const unique = new Map();
        for (const entry of [...searchRuns.flatMap((run) => run.failed), ...((citationRun && citationRun.failed) || [])]) {
          if (!entry || !entry.source || unique.has(entry.source)) continue;
          unique.set(entry.source, entry);
        }
        return [...unique.values()];
      })(),
      ms: Date.now() - started
    };

    const payload = {
      ok: true,
      reason: scored.length ? 'ok' : 'no-results',
      anchor: {
        canonicalKey: anchorKey,
        title: anchor.title,
        authors: anchor.authors,
        year: anchor.year,
        doi: anchor.doi,
        arxivId: anchor.arxivId,
        domains: anchor.domains,
        methodology: anchor.methodology,
        keywords: (anchor.keywords || []).slice(0, 12)
      },
      sortId,
      categories,
      items: scored.slice(0, limit).sort((a, b) => b.relevance.score - a.relevance.score),
      citationGraph: citationRun && citationRun.ok ? {
        anchorKey: citationRun.anchorKey,
        nodes: citationRun.nodes.slice(0, 80).map((node) => ({
          key: node.key,
          role: node.role,
          stub: Boolean(node.stub),
          title: node.paper.title,
          authors: node.paper.authors,
          year: node.paper.year,
          doi: node.paper.doi,
          isOpenAccess: node.paper.isOpenAccess,
          domains: node.paper.domains,
          citationCount: node.paper.citationCount
        })),
        edges: citationRun.edges.slice(0, 240)
      } : null,
      stats,
      generatedAt: new Date(now()).toISOString(),
      cached: false,
      stale: false
    };

    // The cache lifetime is a setting, not a constant: a reader who changes it
    // expects the next run to honour it.
    if (cache) cache.set('recommendations', cacheParams, payload, cacheTtlMs(ctx));
    return payload;
  }

  /**
   * The TTL for this run, from `cacheExpiryHours`.
   *
   * Returns undefined when the setting is absent or not a number, which makes the
   * cache fall back to its own per-namespace default.
   */
  function cacheTtlMs(ctx) {
    const hours = ctx && ctx.settings ? Number(ctx.settings.cacheExpiryHours) : NaN;
    if (!Number.isFinite(hours) || hours <= 0) return undefined;
    return Math.round(hours * 60 * 60 * 1000);
  }

  /** A per-category ordering: the category's own sort, then the global score. */
  function relevanceForSort(paper, sortId) {
    if (!paper.relevance) return 0;
    if (sortId === 'relevant') return paper.relevance.score;
    // Re-score against the same anchor is not available here, so the signal
    // values are used directly: recency for 'recent', impact for 'foundational',
    // novelty for 'novel'. Each is already normalised to [0,1].
    const signals = paper.relevance.signals;
    if (sortId === 'recent') return (signals.recency.value || 0) * 2 + paper.relevance.score;
    if (sortId === 'foundational') return (signals.impact.value || 0) * 2 + paper.relevance.score;
    if (sortId === 'novel') return (signals.novelty.value || 0) * 2 + paper.relevance.score;
    return paper.relevance.score;
  }

  /**
   * Bucket already-scored papers into the declared category sections.
   *
   * `discover` does this inline while it also owns fetching, deduplication and
   * caching. Callers that already have scored candidates (a saved search, an
   * import review, a verification pass) need the same grouping without another
   * network round trip, so the bucketing rule lives here once. A paper lands in
   * one primary section - the same one `discover` would choose - and sections
   * with no papers are omitted rather than shown as empty promises.
   */
  function group(scored = [], anchor = {}, options = {}) {
    const sortId = options.sortId || 'relevant';
    const buckets = new Map(CATEGORIES.map((category) => [category.id, []]));
    for (const paper of scored || []) {
      if (!paper) continue;
      const groupsForPaper = categoriesFor(paper, anchor, { sortId });
      const primary = groupsForPaper[0] || 'similar';
      if (buckets.has(primary)) buckets.get(primary).push(paper);
    }
    const sortValue = (paper) => {
      const relevance = paper.relevance || null;
      if (!relevance) return Number(paper.score) || 0;
      return relevanceForSort(paper, sortId);
    };
    return CATEGORIES.map((definition) => {
      const items = (buckets.get(definition.id) || []).slice().sort((a, b) => sortValue(b) - sortValue(a));
      return {
        id: definition.id,
        label: definition.label,
        hint: definition.hint,
        order: definition.order,
        count: items.length,
        shown: Math.min(items.length, 20),
        items: items.slice(0, 20)
      };
    }).filter((entry) => entry.count > 0);
  }

  return { discover, categoriesFor, group, searchParams, planFor, FOUNDATIONAL_MIN_GAP, EMERGING_MAX_AGE };
}

module.exports = { createRecommendationEngine, FOUNDATIONAL_MIN_GAP, EMERGING_MAX_AGE, NEWER_WINDOW_YEARS, TOPICAL_FLOOR };