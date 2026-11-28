/* ============================================================================
   Batch 1 — Feature 4: automatic concept extraction.

   LOCAL, DETERMINISTIC, DEPENDENCY-FREE. Every emitted concept is an unverified
   suggestion with a verbatim quote. A page number is attached only when the
   quote was found in that supplied page's text; otherwise it stays null.
   ========================================================================== */
'use strict';

function optional(name) { try { return require(name); } catch { return null; } }

const CONTRACTS = optional('./contracts');
const TAXONOMY = optional('../knowledge/taxonomy');
const RTEXT = optional('../research/text');

const VOCAB = {
  'scientific-theory': [
    'ideal gas law', 'perfect gas law', 'isentropic flow', 'Saint-Robert law',
    'Vieille law', 'de Laval nozzle theory', 'conservation of mass',
    'conservation of momentum', 'conservation of energy', 'Bernoulli principle'
  ],
  'technical-term': [
    'solid propellant', 'composite propellant', 'ammonium perchlorate',
    'hydroxyl terminated polybutadiene', 'HTPB', 'aluminum powder',
    'grain geometry', 'burning rate', 'regression rate', 'pressure exponent',
    'internal ballistics', 'chamber pressure', 'combustion chamber',
    'motor case', 'nozzle throat', 'expansion ratio', 'converging-diverging nozzle',
    'thrust coefficient', 'specific impulse', 'mass flow rate', 'erosive burning',
    'Kn ratio', 'characteristic velocity', 'steady-state combustion',
    'condensed phase', 'exhaust plume', 'igniter', 'Mach number'
  ],
  technology: [
    'solid rocket motor', 'solid rocket booster', 'carbon-carbon nozzle',
    'graphite nozzle', 'finite-element solver'
  ],
  method: [
    'finite-element analysis', 'computational fluid dynamics', 'CFD',
    'method of characteristics', 'Runge-Kutta integration',
    'finite difference method', 'static fire test', 'strand burner test',
    'thermogravimetric analysis', 'burn-rate measurement'
  ],
  experiment: [
    'static motor firing', 'strand burner experiment', 'burn rate test',
    'chamber pressure measurement', 'thrust stand calibration', 'ignition test'
  ],
  scientist: ['Isaac Newton', 'Newton', 'Lagrange', 'de Laval', 'Saint-Robert', 'Vieille'],
  'named-entity': [
    'NASA', 'JPL', 'AIAA', 'ESA',
    'American Institute of Aeronautics and Astronautics',
    'Jet Propulsion Laboratory'
  ]
};

const CAPS = {
  'subject-category': 14, 'prerequisite-hint': 12, 'scientific-theory': 12,
  'technical-term': 24, technology: 10, method: 10, experiment: 8,
  scientist: 8, 'named-entity': 12, 'mathematical-formula': 8
};
const BASE = {
  'subject-category': 0.66, 'prerequisite-hint': 0.5, 'scientific-theory': 0.62,
  'technical-term': 0.58, technology: 0.56, method: 0.54, experiment: 0.52,
  scientist: 0.55, 'named-entity': 0.55, 'mathematical-formula': 0.6
};
const ACRONYM_STOP = new Set(['THE', 'AND', 'FOR', 'WITH', 'THIS', 'THAT', 'FROM', 'ARE', 'NOT', 'BUT', 'HAS', 'ITS', 'ALL', 'ONE', 'TWO', 'THREE', 'IN', 'ON', 'OF', 'TO', 'IS', 'IT', 'AS', 'AT', 'BY', 'OR', 'IF']);

function fold(value) {
  return String(value || '').toLowerCase().normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]+/g, ' ')
    .replace(/\s+/g, ' ').trim();
}

/** Raw sentences with no whitespace rewriting, so quotes are exact substrings. */
function sentences(text) {
  const out = [];
  const re = /[^.!?\n]+[.!?]?/g;
  let match;
  while ((match = re.exec(text)) !== null) {
    const trimmed = match[0].trim();
    if (trimmed) out.push(trimmed);
  }
  return out;
}

function quoteFor(text, surface) {
  const needle = String(surface || '');
  if (needle.length < 3) return null;
  const lowered = needle.toLowerCase();
  for (const sentence of sentences(text)) {
    if (!sentence.toLowerCase().includes(lowered)) continue;
    let quote = sentence;
    if (quote.length > 320) {
      const cut = quote.slice(0, 320);
      const space = cut.lastIndexOf(' ');
      quote = space > 190 ? cut.slice(0, space) : cut;
      if (!quote.toLowerCase().includes(lowered)) {
        const at = sentence.toLowerCase().indexOf(lowered);
        quote = sentence.slice(Math.max(0, at - 70), at + needle.length + 130);
      }
    }
    return quote.trim();
  }
  const at = text.toLowerCase().indexOf(lowered);
  if (at < 0) return null;
  return text.slice(Math.max(0, at - 90), Math.min(text.length, at + needle.length + 180)).trim();
}

function pagesOf(input) {
  if (!Array.isArray(input)) return [];
  const pages = [];
  for (const entry of input.slice(0, 4000)) {
    if (!entry || typeof entry !== 'object') continue;
    const text = String(entry.text || '').slice(0, 20000);
    if (!text.trim()) continue;
    pages.push({ page: Number.isInteger(entry.page) ? entry.page : null, text });
  }
  return pages;
}

function count(text, surface) {
  const hay = text.toLowerCase();
  const needle = String(surface || '').toLowerCase();
  let n = 0;
  let at = hay.indexOf(needle);
  while (at >= 0 && n < 50) { n += 1; at = hay.indexOf(needle, at + needle.length); }
  return n;
}

function createExtraction(context = {}) {
  const { db, store, deps, emit, log } = context;
  const c = context.contracts || CONTRACTS || {};
  const clamp01 = typeof c.clamp01 === 'function' ? c.clamp01 : (v) => Math.min(1, Math.max(0, Number(v) || 0));
  const slugify = typeof c.slugify === 'function' ? c.slugify : (v) => String(v || '').toLowerCase().replace(/[^a-z0-9]+/g, '-');
  const nodeId = typeof c.nodeId === 'function' ? c.nodeId : (kind, ref) => `${kind}:${ref}`;
  const caveat = String((c.CAVEATS && c.CAVEATS.concept) || 'Extracted concepts are machine suggestions until you confirm them. Each records the exact text it came from.');
  const limit = (c.LIMITS && c.LIMITS.concepts) || 200;
  const edgeLimit = (c.LIMITS && c.LIMITS.edges) || 400;
  const emitSafe = typeof emit === 'function' ? emit : () => {};
  const logSafe = typeof log === 'function' ? log : () => {};
  const hasStore = store && typeof store.upsertConcept === 'function' && typeof store.upsertEdge === 'function';

  function fail(reason, bookId = null) {
    return {
      ok: false, reason, bookId, concepts: [], edges: [],
      counts: { concepts: 0, edges: 0, pages: 0, emitted: 0, byKind: {} },
      caveat, unverified: true
    };
  }

  function buildCandidates(text) {
    const list = [];
    const seen = new Set();
    const add = (label, kind, surfaces = [], explanation = '') => {
      const name = String(label || '').trim();
      if (!name) return;
      const key = `${kind}|${fold(name)}`;
      if (seen.has(key)) return;
      seen.add(key);
      list.push({ label: name, kind, surfaces: [name, ...surfaces].filter((s) => s && s.length >= 3), explanation });
    };

    if (TAXONOMY && typeof TAXONOMY.matchSubjects === 'function') {
      for (const match of (TAXONOMY.matchSubjects(text, { limit: 32 }) || [])) {
        const subject = TAXONOMY.subjectById(match.id);
        add(match.label, 'subject-category',
          [match.matched, match.id.replace(/-/g, ' '), ...(subject && subject.aliases ? subject.aliases : [])],
          `Curated vocabulary phrase found verbatim; discipline ${match.discipline || 'unknown'}. Not a verified claim.`);
        for (const id of (subject && subject.prerequisites) || []) {
          const prerequisite = TAXONOMY.subjectById(id);
          if (!prerequisite || text.toLowerCase().indexOf(prerequisite.label.toLowerCase()) < 0) continue;
          add(`Prerequisite: ${prerequisite.label}`, 'prerequisite-hint',
            [prerequisite.label, prerequisite.id.replace(/-/g, ' ')],
            `The curated curriculum lists ${prerequisite.label} as a prerequisite of ${match.label}. This is a hint, not a claim verified from the text.`);
        }
      }
    }

    if (RTEXT && typeof RTEXT.classifyDomains === 'function') {
      for (const domain of (RTEXT.classifyDomains(text) || []).slice(0, 6)) {
        add(domain.label, 'subject-category', domain.hits || [],
          `Local domain rule matched ${(domain.hits || []).slice(0, 4).join(', ')}; a retrieval signal, not a verified classification.`);
      }
    }
    if (RTEXT && typeof RTEXT.keyphrases === 'function') {
      for (const entry of (RTEXT.keyphrases(text, { minCount: 2, maxTerms: 18 }) || [])) {
        add(entry.phrase, 'technical-term', [], `Recurring content words (${entry.count} occurrences) found verbatim in supplied text.`);
      }
    }
    if (RTEXT && typeof RTEXT.keywords === 'function') {
      for (const word of (RTEXT.keywords(text, 12) || [])) add(word, 'technical-term', [], 'Frequent content word found verbatim in supplied text.');
    }

    for (const [kind, values] of Object.entries(VOCAB)) {
      for (const value of values) add(value, kind, [], `Vocabulary term found verbatim in supplied text; not verified against an external source.`);
    }

    for (const acronym of [...new Set(text.match(/\b[A-Z][A-Z0-9]{1,7}\b/g) || [])]) {
      if (!ACRONYM_STOP.has(acronym)) add(acronym, 'named-entity', [], 'Upper-case acronym found verbatim; expansion is not inferred.');
    }

    const formulaRe = /[A-Za-z_\\][A-Za-z0-9_{}\\]{0,24}\s*=\s*[^.\n;]{1,90}/g;
    let match;
    while ((match = formulaRe.exec(text)) !== null) {
      let raw = match[0].trim();
      const comma = raw.indexOf(',');
      if (comma > 12) raw = raw.slice(0, comma).trim();
      if (raw.length > 120 || !/[=*/^+_\\]/.test(raw.slice(raw.indexOf('=') + 1))) continue;
      if (/^The\b|^This\b/i.test(raw)) continue;
      add(raw, 'mathematical-formula', [], 'Formula-like expression found verbatim; symbols were not semantically validated.');
    }
    return list.slice(0, 260);
  }

  function extract(request) {
    const req = request && typeof request === 'object' ? request : {};
    const bookId = req.bookId == null ? null : req.bookId;
    if (!db || typeof db.prepare !== 'function' || !hasStore) return fail('store-unavailable', bookId);

    const pages = pagesOf(req.pages);
    const supplied = String(req.text || '');
    const text = (supplied.trim() || pages.map((p) => p.text).join('\n')).slice(0, 200000);
    let emitted = 0;
    const progress = (stage, done, total) => {
      if (emitted >= 12) return;
      try {
        emitSafe({ type: 'extraction:progress', bookId, stage, unitsDone: done, unitsTotal: total });
        emitted += 1;
      } catch (err) { logSafe(`[kintel] progress emit failed: ${err && err.message ? err.message : err}`); }
    };

    const empty = (reason) => ({
      ok: true, bookId, concepts: [], edges: [], reason,
      counts: { concepts: 0, edges: 0, pages: pages.length, textChars: text.length, emitted, byKind: {} },
      caveat, unverified: true
    });
    if (!text.trim() && !pages.length) return empty('empty-text');

    try {
      progress('start', 0, 1);
      const candidates = buildCandidates(text).map((item) => ({
        ...item,
        occurrences: Math.max(1, ...item.surfaces.map((s) => count(text, s)))
      }));
      progress('candidates', candidates.length, candidates.length);
      candidates.sort((a, b) => (CAPS[b.kind] || 8) - (CAPS[a.kind] || 8)
        || b.occurrences - a.occurrences || a.label.localeCompare(b.label));

      const concepts = [];
      const byKind = {};
      const seenSlugs = new Set();
      const maxConcepts = Math.max(1, Math.min(limit, Math.floor(edgeLimit / 2) - 1));

      for (const candidate of candidates) {
        if (concepts.length >= maxConcepts) break;
        if ((byKind[candidate.kind] || 0) >= (CAPS[candidate.kind] || 8)) continue;
        let found = null;
        for (const page of pages) {
          for (const surface of candidate.surfaces) {
            if (page.text.toLowerCase().indexOf(surface.toLowerCase()) < 0) continue;
            const quote = quoteFor(page.text, surface);
            if (quote) { found = { quote, page: page.page }; break; }
          }
          if (found) break;
        }
        if (!found) {
          for (const surface of candidate.surfaces) {
            if (text.toLowerCase().indexOf(surface.toLowerCase()) < 0) continue;
            const quote = quoteFor(text, surface);
            if (quote) { found = { quote, page: null }; break; }
          }
        }
        if (!found) continue;
        const slug = slugify(candidate.label);
        if (!slug || seenSlugs.has(slug)) continue;
        const confidence = clamp01(Math.min(0.7,
          (BASE[candidate.kind] || 0.5) + Math.min(0.06, Math.max(0, candidate.occurrences - 1) * 0.01)
        ));
        const record = {
          slug, label: candidate.label, kind: candidate.kind,
          bookId: bookId == null ? null : String(bookId),
          chapter: typeof req.chapter === 'string' && req.chapter.trim() ? req.chapter.trim() : null,
          page: found.page, quote: found.quote, source: 'local-extract', confidence,
          evidence: [{ field: 'text', quote: found.quote, page: found.page }],
          status: 'unverified',
          note: candidate.explanation || 'Locally extracted; not verified.'
        };
        if (!store.upsertConcept(record) || store.upsertConcept(record).ok === false) continue;
        seenSlugs.add(slug);
        byKind[candidate.kind] = (byKind[candidate.kind] || 0) + 1;
        concepts.push(record);
        if (concepts.length % 25 === 0) progress('concepts', concepts.length, candidates.length);
      }

      const edges = [];
      const docNode = bookId == null ? null : nodeId('book', String(bookId));
      const chapterLabel = typeof req.chapter === 'string' && req.chapter.trim() ? req.chapter.trim() : null;
      const chapterNode = chapterLabel ? nodeId('chapter', slugify(chapterLabel)) : null;
      const addEdge = (edge) => {
        if (edges.length >= edgeLimit) return;
        const written = store.upsertEdge({ ...edge, origin: 'local-extract', status: 'unverified', confidence: clamp01(Math.min(0.7, edge.confidence)) });
        if (written && written.ok !== false) edges.push({ ...edge, origin: 'local-extract', status: 'unverified' });
      };
      for (const concept of concepts) {
        const why = `"${concept.label}" was found verbatim in the supplied text${concept.page == null ? '' : ` on page ${concept.page}`}; it is an unverified local suggestion.`;
        if (docNode) addEdge({ fromId: docNode, toId: nodeId('concept', concept.slug), kind: 'contains', confidence: concept.confidence, explanation: why, evidence: concept.evidence });
        if (chapterNode) addEdge({ fromId: chapterNode, toId: nodeId('concept', concept.slug), kind: 'contains', confidence: concept.confidence, explanation: `${why} Chapter label came from the request.`, evidence: concept.evidence });
      }
      if (docNode && chapterNode) {
        const first = pages.length
          ? { quote: pages[0].text.slice(0, 200), page: pages[0].page }
          : { quote: text.slice(0, 200), page: null };
        if (first.quote) addEdge({
          fromId: docNode, toId: chapterNode, kind: 'contains', confidence: 0.6,
          explanation: `Chapter "${chapterLabel}" was supplied with this document; this link records that supplied label only.`,
          evidence: [{ field: 'text', quote: first.quote, page: first.page }]
        });
      }
      progress('done', 1, 1);

      return {
        ok: true, bookId, concepts, edges,
        counts: {
          concepts: concepts.length, edges: edges.length, pages: pages.length,
          textChars: text.length, emitted, byKind, truncated: concepts.length >= maxConcepts
        },
        caveat, unverified: true
      };
    } catch (err) {
      logSafe(`[kintel] extraction failed: ${err && err.message ? err.message : err}`);
      return { ...fail('extraction-error', bookId), error: String(err && err.message ? err.message : err) };
    }
  }

  function status(bookId) {
    if (!store || typeof store.listConcepts !== 'function' || typeof store.listEdges !== 'function') {
      return { ok: false, reason: 'store-unavailable', caveat, bookId: bookId == null ? null : String(bookId) };
    }
    try {
      const concepts = store.listConcepts({ bookId, limit: 500 }) || [];
      const edges = store.listEdges({ limit: 1000 }) || [];
      const byStatus = {}; const bySource = {};
      for (const concept of concepts) {
        byStatus[concept.status] = (byStatus[concept.status] || 0) + 1;
        bySource[concept.source] = (bySource[concept.source] || 0) + 1;
      }
      const edgesByOrigin = {}; const edgesByStatus = {};
      for (const edge of edges) {
        edgesByOrigin[edge.origin] = (edgesByOrigin[edge.origin] || 0) + 1;
        edgesByStatus[edge.status] = (edgesByStatus[edge.status] || 0) + 1;
      }
      return {
        ok: true, bookId: bookId == null ? null : String(bookId),
        concepts: { total: concepts.length, byStatus, bySource },
        edges: { total: edges.length, byOrigin: edgesByOrigin, byStatus: edgesByStatus },
        caveat
      };
    } catch (err) {
      return { ok: false, reason: 'store-error', caveat, error: String(err && err.message ? err.message : err) };
    }
  }

  function review(slug, options = {}) {
    if (!store || typeof store.reviewConcept !== 'function') return { ok: false, reason: 'store-unavailable', caveat };
    const opts = options && typeof options === 'object' ? { ...options } : {};
    if (!opts.status && opts.action) {
      const map = { confirm: 'confirmed', reject: 'rejected', correct: 'user-corrected' };
      opts.status = map[String(opts.action)] || null;
    }
    try {
      const result = store.reviewConcept(slug, opts);
      if (!result || result.ok === false) return { ok: false, reason: (result && result.reason) || 'review-failed', caveat };
      const concept = result.concept;
      return { ok: true, slug, concept, status: concept && concept.status, label: concept && concept.label, kind: concept && concept.kind, caveat };
    } catch (err) {
      return { ok: false, reason: 'review-error', caveat, error: String(err && err.message ? err.message : err) };
    }
  }

  return { extract, status, review };
}

module.exports = { createExtraction };
