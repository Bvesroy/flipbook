/* ============================================================================
   Research Discovery: the research profile.

   The profile answers "what is this reader working on?", built from evidence the
   app already holds — the library, the reading queue, catalogue papers — without
   ever pretending to know more than it has been shown. Every number that leaves
   here is derived from rows, not from speculation, and `origin` records where an
   interest came from so the UI can tell the reader "from your library" vs "from
   a discovery run" instead of presenting a black-box profile.

   On being careful about claims: a profile is a description of stored evidence.
   If the library is empty there is no profile, and this file says so rather than
   inventing one from nothing.
   ========================================================================== */

const { DOMAINS, classifyDomains } = require('./text');

/** Weights for where an interest came from; discovery runs weigh least. */
const ORIGIN_WEIGHT = { manual: 3, library: 2, queue: 2, read: 1.5, auto: 1 };

/**
 * @param {object} options
 * @param {object} options.store
 * @param {object} [options.textClassifier] - text.classifyDomains, injectable for tests
 * @param {boolean} [options.includeLibrary=true] - whether the library may feed the profile
 */
function createProfileManager(options = {}) {
  const store = options.store;
  const classify = options.textClassifier || classifyDomains;
  const includeLibrary = options.includeLibrary !== false;

  /** Update the stored interest row, folding a new observation into the old. */
  function observe(domain, weight, origin) {
    if (!domain) return;
    const existing = store.researchInterestGet(domain);
    const combined = existing
      ? (existing.weight * 0.7) + (weight * 0.3)
      : weight;
    store.upsertResearchInterest(domain, Math.min(20, combined), origin);
  }

  /**
   * Rebuild interests from the library + queue + catalogue.
   *
   * Called on demand and after a queue/library change, not on every keystroke.
   * Books without any extractable abstract contribute their metadata (title,
   * keywords, arXiv categories) which is still honest evidence.
   *
   * @returns {{ domains: Array<object>, authors: Array<object>, venues: Array<object>, sample: number }}
   */
  function recompute() {
    const sources = [];

    // The library's paper metadata (from the existing arXiv/finder/quelle layers).
    if (includeLibrary && typeof store.getAllResearchLibrary === 'function') {
      try {
        for (const entry of store.getAllResearchLibrary() || []) {
          sources.push({ meta: entry, origin: 'library', weight: ORIGIN_WEIGHT.library });
        }
      } catch (err) {
        // The library feed is best-effort; the profile still works from the queue.
      }
    }

    // The reading queue and catalogue of discovered papers.
    for (const entry of store.researchQueueList(null, 200)) {
      const paper = store.getResearchPaper(entry.canonicalKey);
      if (paper) sources.push({ meta: paper, origin: 'queue', weight: ORIGIN_WEIGHT.queue });
    }
    for (const paper of store.recentResearchPapers(120)) {
      sources.push({ meta: paper, origin: 'auto', weight: ORIGIN_WEIGHT.auto });
    }

    const domainAcc = new Map();
    const authorAcc = new Map();
    const venueAcc = new Map();

    for (const source of sources) {
      const meta = source.meta || {};
      const text = [meta.title, meta.abstract, (meta.keywords || []).join(' ')].filter(Boolean).join(' ');
      // Fold in declared domains when the paper brings its own classification,
      // otherwise classify the text we actually have.
      let domains = Array.isArray(meta.domains) && meta.domains.length
        ? meta.domains.map((domain) => (typeof domain === 'string' ? domain : domain.id)).filter(Boolean)
        : classify(text).map((entry) => entry.id);

      for (const domain of domains.slice(0, 3)) {
        const current = domainAcc.get(domain) || { count: 0, weight: 0 };
        current.count += 1;
        current.weight += source.weight;
        domainAcc.set(domain, current);
      }
      for (const author of meta.authors || []) {
        const key = String(author || '').trim();
        if (!key) continue;
        authorAcc.set(key, (authorAcc.get(key) || { count: 0, weight: 0 }));
        authorAcc.get(key).count += 1;
        authorAcc.get(key).weight += source.weight;
      }
      if (meta.venue) {
        venueAcc.set(meta.venue, (venueAcc.get(meta.venue) || { count: 0, weight: 0 }));
        venueAcc.get(meta.venue).count += 1;
        venueAcc.get(meta.venue).weight += source.weight;
      }
    }

    const domains = [...domainAcc.entries()]
      .map(([id, value]) => ({ id, ...value, label: domainLabel(id), share: 0 }))
      .sort((a, b) => b.weight - a.weight);
    const totalWeight = domains.reduce((sum, entry) => sum + entry.weight, 0) || 1;
    for (const entry of domains) entry.share = Number((entry.weight / totalWeight).toFixed(3));

    for (const entry of domains.slice(0, 5)) {
      observe(entry.id, entry.weight, 'auto');
    }

    return {
      domains: domains.slice(0, 8),
      authors: [...authorAcc.entries()]
        .map(([name, value]) => ({ name, ...value }))
        .sort((a, b) => b.weight - a.weight).slice(0, 8),
      venues: [...venueAcc.entries()]
        .map(([title, value]) => ({ title, ...value }))
        .sort((a, b) => b.weight - a.weight).slice(0, 6),
      sample: sources.length,
      empty: sources.length === 0
    };
  }

  /** Human label for a domain id. */
  function domainLabel(id) {
    const hit = DOMAINS.find((entry) => entry.id === id);
    return hit ? hit.label : String(id || '').replace(/-/g, ' ');
  }

  /**
   * Current standing interests, sorted by weight, in display form.
   *
   * `shared` is true for interests the reader affirmed manually; `origin` is
   * per-row so the UI can explain each one.
   */
  function interests() {
    const rows = store.researchInterests();
    return rows.map((row) => ({
      ...row,
      label: domainLabel(row.domain),
      manual: row.origin === 'manual'
    }));
  }

  /** A research topic suggestion derived from the reinforced interests. */
  function suggestion() {
    const top = interests().slice(0, 3);
    if (!top.length) return { topic: 'machine learning', reason: 'no profile yet — using the broadest default', grounded: false };
    return {
      topic: top[0].label,
      reason: `your strongest recorded interest (weight ${top[0].weight})`,
      grounded: true,
      domains: top.map((entry) => entry.domain)
    };
  }

  /** Reinforce an interest the reader explicitly named. */
  function prime(domain, weight = 2) {
    if (!domain) return { ok: false };
    store.upsertResearchInterest(domain, weight, 'manual');
    return { ok: true };
  }

  return { recompute, interests, suggestion, prime };
}

module.exports = { createProfileManager, ORIGIN_WEIGHT };