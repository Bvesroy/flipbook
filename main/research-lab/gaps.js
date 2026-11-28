/* ============================================================================
   Research Lab: research-gap discovery.

   This is the feature where the honest thing to do is almost always to say less.
   The failure mode it exists to prevent is the one that reads well and is wrong:

       "This topic has never been researched."

   A search that returns little usually means the query used the wrong vocabulary,
   the sources that cover the field were not the ones queried, or the work is
   published under a name nobody guessed. Reporting that as a gap is actionable
   and false, so this module never makes that claim. Every gap is one of:

       acknowledged  a retrieved passage says so in the author's own words;
                     the exact sentence is carried in `supportingPassage`;
       inferred      a pattern in the evidence this run actually collected
                     (a year hole, a thin subject, a discipline bridge);
       speculative   an unverified lead (uncovered question, curated hint),
                     labelled as such with no evidence behind it.

   Three structural rules keep it honest; they are not presentation advice:

     1. Quotes are verbatim slices of retrieved text. Nothing a model writes is
        ever put in a `quote` or in `supportingPassage.text` — model wording goes
        only into `description`.
     2. Every gap carries `supportingEvidence` (ids that really exist in this
        run's `evidence` array) and a `citations` list of the same ids. A gap with
        no real evidence is forced to `speculative`, never `acknowledged`.
     3. Every result carries `coverage` with real source/document counts and a
        `disclosure` string. `broadEnoughForAbsenceClaim` is computed from those
        counts; even when true this module still does not use the word "never",
        because breadth in one corpus is not knowledge of the literature.

   The default analysis is deterministic and local (token counts, year histograms,
   keyword themes). A model, when injected, is used only to rephrase `description`
   — never to create ids, quotes, counts or claims.
   ========================================================================== */

const contracts = require('./contracts');
const {
  FEATURES, GAP_KINDS, EVIDENCE_KIND, SOURCE_TYPE, FAILURE, EVENT, CEILINGS,
  clampInt, nowIso, id: makeId, oneLine, tokenize, splitSentences,
  uniqueStrings, confidenceFor, evidenceKey
} = contracts;

/** Below this many real evidence items, distributions are noise, not findings. */
const MIN_CORPUS = 5;

/** Output caps. These are safety bounds, not targets. */
const MAX_CUE_GAPS = 8;
const MAX_INFERRED_GAPS = 8;
const MAX_SPECULATIVE_GAPS = 6;
const MAX_EVIDENCE_PER_GAP = 6;
const MAX_PASSAGE_CHARS = 600;
const MAX_HOLE_GAPS = 3;
const MAX_THIN_GAPS = 4;
const MAX_BRIDGE_GAPS = 3;

/**
 * Cue phrases actually looked for in retrieved text. The five named in the
 * feature brief lead; the rest are ordinary synonyms a paper uses for the same
 * act. A gap is only `acknowledged` when one of these appears verbatim.
 */
const GAP_CUES = Object.freeze([
  'future work',
  'remains unexplored',
  'not yet investigated',
  'limitation',
  'open question',
  'future research',
  'further research',
  'remain unexplored',
  'open problem',
  'left open',
  'unresolved',
  'not addressed',
  'unaddressed',
  'little is known',
  'understudied',
  'rarely studied',
  'gap in the literature',
  'has not been studied',
  'have not been studied'
]);

/** Carried on every result; the UI is expected to show it with the gap list. */
const CAVEAT = 'These are observations about the evidence collected in this run, not a claim about '
  + 'the wider literature. A small or narrow corpus makes everything look underexplored.';

const DISCLOSURE = 'Gap detection searched only the documents and sources available to this run. '
  + 'A topic not appearing here may still be well studied elsewhere, under different terms or in '
  + 'sources that were not queried. Gap descriptions are leads to verify, not statements of '
  + 'novelty or absence.';

const EMPTY_DISCLOSURE = 'No evidence was collected, so no gap can be reported. This says nothing '
  + 'about whether the topic has been studied.';

/**
 * Themes used to group cue sentences so five papers saying "small dataset"
 * produce one gap, not five. Order matters: the explicitly-gap themes come first
 * so "future work" is not swallowed by the generic "scope" limitation theme.
 */
const CUE_THEMES = Object.freeze([
  { id: 'unexplored', label: 'Explicitly described as unexplored', terms: ['remains unexplored', 'remain unexplored', 'not yet investigated', 'unexplored', 'understudied', 'rarely studied', 'has not been studied', 'have not been studied', 'gap in the literature'] },
  { id: 'future-work', label: 'Work explicitly deferred to the future', terms: ['future work', 'future research', 'further research'] },
  { id: 'open-question', label: 'An open question the authors leave unanswered', terms: ['open question', 'open problem', 'left open', 'unresolved', 'little is known', 'not well understood'] },
  { id: 'unaddressed', label: 'Not addressed by the work surveyed', terms: ['not addressed', 'unaddressed', 'does not consider', 'do not consider', 'not considered'] },
  { id: 'scope', label: 'Narrow study scope', terms: ['limited to', 'only consider', 'restricted to', 'single task', 'narrow'] },
  { id: 'generalisation', label: 'Generalisation beyond the study setting', terms: ['generaliz', 'real-world', 'real world', 'external valid', 'single hospital', 'single center', 'single centre', 'domain shift', 'out-of-distribution'] },
  { id: 'scale', label: 'Scale and sample size', terms: ['small sample', 'small dataset', 'limited sample', 'sample size', 'limited data', 'few subjects', 'small cohort', 'small-scale'] },
  { id: 'sim-to-real', label: 'Simulation-to-reality transfer', terms: ['sim-to-real', 'sim to real', 'simulation to reality', 'simulated environ', 'synthetic data', 'reality gap'] },
  { id: 'compute', label: 'Compute and cost', terms: ['computational cost', 'expensive', 'prohibitive', 'compute budget', 'training time', 'resource intensive'] },
  { id: 'labelling', label: 'Dependence on labelled data', terms: ['annotation', 'labelled data', 'labeled data', 'manual label', 'supervision'] },
  { id: 'temporal', label: 'Temporal and distributional drift', terms: ['temporal', 'over time', 'drift', 'seasonal'] },
  { id: 'interpretability', label: 'Interpretability', terms: ['interpretab', 'explainab', 'black box', 'black-box'] },
  { id: 'robustness', label: 'Robustness and failure modes', terms: ['robust', 'failure', 'adversarial', 'sensitivity to'] },
  { id: 'evaluation', label: 'Evaluation methodology', terms: ['benchmark', 'no standard', 'lack of comparab', 'metric'] }
]);

/**
 * A deliberately small, local discipline lexicon. It is a hint, not a taxonomy:
 * bridging claims are labelled as derived and never as facts about a field.
 */
const DISCIPLINE_HINTS = Object.freeze({
  physics: ['physics', 'quantum', 'relativ', 'particle', 'thermodynam', 'optics', 'photon', 'magnet'],
  chemistry: ['chemistry', 'chemical', 'molecul', 'catalys', 'reaction', 'compound', 'organic', 'polymer'],
  biology: ['biology', 'biological', 'genom', 'protein', 'cell', 'neuro', 'ecolog', 'evolution', 'enzyme'],
  medicine: ['clinical', 'patient', 'disease', 'therap', 'diagnos', 'hospital', 'trial', 'medical'],
  engineering: ['engineering', 'robot', 'circuit', 'control', 'aerosp', 'mechanical', 'structural', 'embedded'],
  'computer science': ['algorithm', 'machine learning', 'neural network', 'software', 'comput', 'database', 'classifier'],
  mathematics: ['mathemat', 'theorem', 'proof', 'algebra', 'statistic', 'optimiz', 'probabil', 'geometry'],
  'social science': ['social', 'societ', 'econom', 'policy', 'behavior', 'education', 'community'],
  humanities: ['history', 'philosoph', 'literature', 'ethic', 'culture', 'art', 'linguistic']
});

/** Method-family hints, used only to fill `existingApproaches` from real text. */
const METHOD_HINTS = Object.freeze({
  'survey / review': ['survey', 'review', 'meta-analysis', 'systematic review'],
  'experiment': ['experiment', 'empirical', 'randomized', 'measurement'],
  'simulation': ['simulation', 'simulated', 'monte carlo', 'numerical model'],
  'case study / observation': ['case study', 'field study', 'observational'],
  'theoretical / analytical': ['theoretical', 'theorem', 'proof', 'analytical'],
  'qualitative': ['qualitative', 'interview', 'ethnograph'],
  'benchmark / dataset': ['benchmark', 'dataset', 'corpus']
});

/* ------------------------------------------------------------------------- */
/* Small pure helpers                                                         */
/* ------------------------------------------------------------------------- */

function cancelled(signal) {
  return Boolean(signal && signal.aborted);
}

function finite(value, fallback = 0) {
  const n = Number(value);
  return Number.isFinite(n) ? n : fallback;
}

function yearOf(value) {
  const n = Number(value);
  return Number.isInteger(n) && n >= 1500 && n <= 2100 ? n : null;
}

function byString(a, b) {
  return String(a).localeCompare(String(b));
}

function safe(fn, fallback) {
  try { return fn(); } catch (_) { return fallback; }
}

function emit(log, message) {
  safe(() => { if (typeof log === 'function') log(message); }, null);
}

function modeOf(kind) {
  if (kind === GAP_KINDS.ACKNOWLEDGED) return 'acknowledged';
  if (kind === GAP_KINDS.SPECULATIVE) return 'speculative';
  return 'inferred';
}

/** Verify every cited id is one this run actually surfaced. */
function knownIds(items) {
  return new Set(items.map((item) => item.id));
}

function filterCitations(ids, valid) {
  if (!Array.isArray(ids)) return [];
  const out = [];
  for (const value of ids) {
    const key = String(value || '');
    if (key && valid.has(key) && !out.includes(key)) out.push(key);
  }
  return out;
}

/* --------------------------- evidence shapes ------------------------------ */

/** Normalize a library passage from `retrieval.searchLibrary`. */
function normalizePassage(passage) {
  if (!passage || typeof passage !== 'object') return null;
  const text = String(passage.text == null ? '' : passage.text);
  const clean = text.replace(/\s+/g, ' ').trim();
  if (!clean) return null;
  const location = passage.location && typeof passage.location === 'object'
    ? passage.location
    : { documentId: passage.documentId || null, page: passage.page || null, chapter: passage.chapter || null };
  return {
    kind: EVIDENCE_KIND.PASSAGE,
    sourceType: SOURCE_TYPE.LIBRARY,
    sourceId: passage.source || 'library',
    documentId: passage.documentId || null,
    title: oneLine(passage.title),
    year: null,
    url: null, doi: null, identifier: null,
    quote: clean,
    abstract: null,
    text,
    score: finite(passage.score),
    location,
    metadata: passage.metadata && typeof passage.metadata === 'object' ? passage.metadata : {}
  };
}

/** Normalize an external record from `retrieval.searchExternal`. */
function normalizeRecord(record) {
  if (!record || typeof record !== 'object') return null;
  const abstract = String(record.abstract == null ? '' : record.abstract).replace(/\s+/g, ' ').trim();
  const title = oneLine(record.title);
  if (!abstract && !title) return null;
  return {
    kind: abstract ? EVIDENCE_KIND.ABSTRACT : EVIDENCE_KIND.METADATA,
    sourceType: SOURCE_TYPE.EXTERNAL,
    sourceId: record.source || 'external',
    documentId: null,
    title,
    year: yearOf(record.year),
    url: record.url || null,
    doi: record.doi || null,
    identifier: record.identifier || null,
    quote: null,
    abstract: abstract || null,
    text: abstract || title,
    score: finite(record.score),
    location: null,
    metadata: record.metadata && typeof record.metadata === 'object' ? record.metadata : {}
  };
}

/**
 * Normalize an item returned by the injected `evidence.collect`. Accept both the
 * lab-evidence row shape and an already-normalized internal item.
 */
function normalizeEvidenceItem(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const quote = raw.quote == null ? '' : String(raw.quote);
  const abstract = raw.abstract == null ? '' : String(raw.abstract);
  const text = raw.text != null ? String(raw.text) : (quote || abstract);
  const clean = text.replace(/\s+/g, ' ').trim();
  if (!clean) return null;
  const sourceType = raw.sourceType || raw.source_type || (raw.documentId ? SOURCE_TYPE.LIBRARY : SOURCE_TYPE.EXTERNAL);
  return {
    id: raw.id ? String(raw.id) : null,
    key: raw.key ? String(raw.key) : null,
    kind: raw.kind || (quote ? EVIDENCE_KIND.PASSAGE : (abstract ? EVIDENCE_KIND.ABSTRACT : EVIDENCE_KIND.METADATA)),
    sourceType,
    sourceId: raw.sourceId || raw.source_id || (sourceType === SOURCE_TYPE.LIBRARY ? 'library' : 'external'),
    documentId: raw.documentId || raw.document_id || null,
    title: oneLine(raw.title),
    year: yearOf(raw.year),
    url: raw.url || null,
    doi: raw.doi || null,
    identifier: raw.identifier || null,
    quote: quote ? String(raw.quote) : null,
    abstract: abstract ? String(raw.abstract) : null,
    text,
    score: finite(raw.score),
    confidence: finite(raw.confidence),
    location: raw.location && typeof raw.location === 'object' ? raw.location : null,
    metadata: raw.metadata && typeof raw.metadata === 'object' ? raw.metadata : {}
  };
}

/** Content dedupe by the shared evidenceKey (duplicate-source elimination). */
function dedupeItems(items) {
  const seen = new Set();
  const out = [];
  for (const item of items) {
    if (!item) continue;
    const key = item.key || evidenceKey(item);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ ...item, key });
  }
  return out;
}

/** Assign stable ids and keep an IPC-safe copy of every item for the payload. */
function finalizeItems(items) {
  const used = new Set();
  return items.map((item) => {
    let id = item.id && !used.has(item.id) ? item.id : makeId('ge', item.key || item.text || item.title);
    while (used.has(id)) id = makeId('ge', id);
    used.add(id);
    return { ...item, id };
  });
}

/* --------------------------- cue extraction ------------------------------- */

/**
 * Return a verbatim slice of `text` around the first occurrence of `cue`.
 * Whitespace is preserved exactly: this string becomes `supportingPassage.text`
 * and must be checkable against the retrieved source.
 */
function extractCuePassage(text, cue) {
  const raw = String(text == null ? '' : text);
  const needle = String(cue || '').toLowerCase();
  if (!needle) return null;
  const at = raw.toLowerCase().indexOf(needle);
  if (at < 0) return null;
  let start = 0;
  for (let i = at - 1; i >= 0; i -= 1) {
    if (/[.!?\n]/.test(raw[i])) { start = i + 1; break; }
  }
  let end = raw.length;
  for (let i = at + needle.length; i < raw.length; i += 1) {
    if (/[.!?\n]/.test(raw[i])) { end = i + 1; break; }
  }
  const passage = raw.slice(start, end).trim();
  if (!passage) return null;
  return passage.length > MAX_PASSAGE_CHARS ? `${passage.slice(0, MAX_PASSAGE_CHARS - 1)}\u2026` : passage;
}

/** First cue phrase present in a text, or null. */
function firstCue(text) {
  const lower = String(text == null ? '' : text).toLowerCase();
  let found = null;
  let at = Infinity;
  for (const cue of GAP_CUES) {
    const index = lower.indexOf(cue);
    if (index >= 0 && index < at) { at = index; found = cue; }
  }
  return found;
}

/** Map a cue sentence onto one of the deterministic themes. */
function themeOf(text) {
  const lower = String(text == null ? '' : text).toLowerCase();
  for (const theme of CUE_THEMES) {
    if (theme.terms.some((term) => lower.includes(term))) return theme;
  }
  return { id: 'other', label: 'A limitation stated by the source', terms: [] };
}

/** One finding per (evidence item, cue sentence). */
function findCueFindings(items) {
  const findings = [];
  for (const item of items) {
    const text = item.text || '';
    if (!text) continue;
    const sentences = splitSentences(text);
    const candidates = sentences.length ? sentences : [text];
    for (const sentence of candidates) {
      const cue = firstCue(sentence);
      if (!cue) continue;
      const passage = extractCuePassage(text, cue);
      if (!passage) continue;
      findings.push({
        evidenceId: item.id,
        cue,
        passage,
        theme: themeOf(`${cue} ${sentence}`),
        sourceType: item.sourceType,
        title: item.title,
        year: item.year,
        location: item.location,
        fromQuote: Boolean(item.quote && item.quote.includes(passage))
      });
    }
  }
  return findings;
}

/* ------------------------ derived local signals --------------------------- */

/** Approach families mentioned in the real text, not guessed. */
function methodsIn(items) {
  const found = new Map();
  for (const item of items) {
    const lower = `${item.title} ${item.text}`.toLowerCase();
    for (const [label, terms] of Object.entries(METHOD_HINTS)) {
      if (terms.some((term) => lower.includes(term))) found.set(label, (found.get(label) || 0) + 1);
    }
  }
  return [...found.entries()]
    .sort((a, b) => b[1] - a[1] || byString(a[0], b[0]))
    .map(([label, count]) => `${label} (${count} item${count === 1 ? '' : 's'})`);
}

/** Discipline hints present in a piece of text. */
function disciplinesIn(text) {
  const lower = String(text == null ? '' : text).toLowerCase();
  const out = [];
  for (const [discipline, terms] of Object.entries(DISCIPLINE_HINTS)) {
    if (terms.some((term) => lower.includes(term))) out.push(discipline);
  }
  return out;
}

/** Document frequency of content tokens across evidence items. */
function termDocFrequency(items) {
  const df = new Map();
  for (const item of items) {
    const terms = new Set(uniqueStrings(tokenize(`${item.title} ${item.text}`), 60));
    for (const term of terms) df.set(term, (df.get(term) || 0) + 1);
  }
  return df;
}

/** Items that mention a given term (by tokenized text). */
function itemsForTerm(items, term) {
  const needle = String(term || '').toLowerCase();
  return items.filter((item) => uniqueStrings(tokenize(`${item.title} ${item.text}`), 60)
    .some((value) => value.toLowerCase() === needle));
}

/**
 * Year holes: runs of consecutive years with no evidence, bounded by years that
 * are represented on both sides. A trailing open run is deliberately ignored —
 * the newest year is often just not indexed yet.
 */
function timelineHoles(items) {
  const counts = new Map();
  for (const item of items) {
    const year = yearOf(item.year);
    if (year == null) continue;
    counts.set(year, (counts.get(year) || 0) + 1);
  }
  const present = [...counts.keys()].sort((a, b) => a - b);
  if (present.length < 2) return [];
  const min = present[0];
  const max = present[present.length - 1];
  if (max - min > 80) return [];
  const holes = [];
  let run = [];
  for (let year = min; year <= max; year += 1) {
    if (!counts.has(year)) {
      run.push(year);
      continue;
    }
    if (run.length) {
      holes.push({
        from: run[0],
        to: run[run.length - 1],
        years: run.slice(),
        before: year - 1,
        after: year,
        beforeItems: items.filter((item) => yearOf(item.year) === year - 1).map((item) => item.id),
        afterItems: items.filter((item) => yearOf(item.year) === year).map((item) => item.id)
      });
      run = [];
    }
  }
  return holes;
}

/** Local stand-in for `evidence.coverage` when the builder is not injected. */
function localCoverage(items, topic) {
  const df = termDocFrequency(items);
  const covered = [];
  const missing = [];
  for (const term of uniqueStrings(tokenize(topic), 20)) {
    if ((df.get(term) || 0) > 0) covered.push(term);
    else missing.push(`No collected item mentions "${term}"`);
  }
  return { covered, missing };
}

function countGaps(gaps) {
  if (!gaps || typeof gaps !== 'object') return 0;
  return Object.keys(gaps).reduce((sum, key) => sum + (Array.isArray(gaps[key]) ? gaps[key].length : 0), 0);
}

/* ------------------------------------------------------------------------- */
/* Factory                                                                    */
/* ------------------------------------------------------------------------- */

function createGapDiscovery({ store, retrieval, evidence, knowledge, model, log } = {}) {
  const logger = typeof log === 'function' ? log : () => {};

  /**
   * Collect real evidence for this run. The injected evidence builder is the
   * primary path; direct retrieval supplements it so acknowledged gaps have
   * verbatim passages even when the builder returns metadata only.
   */
  async function collectItems(params, ctx) {
    const topic = ctx.topic;
    const limit = ctx.limit;
    let items = [];
    const errors = [];
    const terms = uniqueStrings(tokenize(topic), 24);

    if (evidence && typeof evidence.collect === 'function') {
      try {
        const result = await evidence.collect({
          sessionId: params.sessionId || null,
          agentId: params.agentId || 'gap-discovery',
          question: topic,
          terms,
          documentIds: ctx.documentIds,
          sources: ctx.sources,
          limit,
          signal: ctx.signal
        });
        for (const raw of (result && Array.isArray(result.evidence) ? result.evidence : [])) {
          const item = normalizeEvidenceItem(raw);
          if (item) items.push(item);
        }
        for (const err of (result && Array.isArray(result.errors) ? result.errors : [])) {
          errors.push(oneLine(err && err.message ? err.message : err));
        }
      } catch (err) {
        errors.push(oneLine((err && err.message) || 'evidence.collect failed'));
        emit(logger, `gap discovery: evidence.collect failed: ${err && err.message}`);
      }
    }

    // Supplement with cue-phrase searches. Each query is scoped to the caller's
    // document ids / sources and checks cancellation between unit operations.
    if (retrieval && !cancelled(ctx.signal)) {
      for (const cue of GAP_CUES.slice(0, 5)) {
        if (cancelled(ctx.signal)) break;
        const query = topic ? `${topic} ${cue}` : cue;
        const tasks = [];
        if (typeof retrieval.searchLibrary === 'function') {
          tasks.push(Promise.resolve().then(() => retrieval.searchLibrary(query, {
            documentIds: ctx.documentIds, limit: 6, signal: ctx.signal
          })).then((res) => {
            for (const passage of (res && Array.isArray(res.passages) ? res.passages : [])) {
              const item = normalizePassage(passage);
              if (item) items.push(item);
            }
            for (const err of (res && Array.isArray(res.errors) ? res.errors : [])) {
              errors.push(oneLine(err && err.message ? err.message : err));
            }
          }).catch((err) => {
            errors.push(oneLine((err && err.message) || 'searchLibrary failed'));
          }));
        }
        if (typeof retrieval.searchExternal === 'function') {
          tasks.push(Promise.resolve().then(() => retrieval.searchExternal(query, {
            sources: ctx.sources, limit: 6, signal: ctx.signal
          })).then((res) => {
            for (const record of (res && Array.isArray(res.records) ? res.records : [])) {
              const item = normalizeRecord(record);
              if (item) items.push(item);
            }
            for (const err of (res && Array.isArray(res.errors) ? res.errors : [])) {
              errors.push(oneLine(err && err.message ? err.message : err));
            }
          }).catch((err) => {
            errors.push(oneLine((err && err.message) || 'searchExternal failed'));
          }));
        }
        await Promise.all(tasks);
      }
    }

    // Fallback: no builder and no cue text yet — use broad retrieval once so the
    // analysis still rests on something real instead of an empty assumption.
    if (!items.length && retrieval && !cancelled(ctx.signal)) {
      const tasks = [];
      if (typeof retrieval.searchLibrary === 'function') {
        tasks.push(Promise.resolve().then(() => retrieval.searchLibrary(topic, {
          documentIds: ctx.documentIds, limit, signal: ctx.signal
        })).then((res) => {
          for (const passage of (res && Array.isArray(res.passages) ? res.passages : [])) {
            const item = normalizePassage(passage);
            if (item) items.push(item);
          }
          for (const err of (res && Array.isArray(res.errors) ? res.errors : [])) {
            errors.push(oneLine(err && err.message ? err.message : err));
          }
        }).catch((err) => {
          errors.push(oneLine((err && err.message) || 'searchLibrary fallback failed'));
        }));
      }
      if (typeof retrieval.searchExternal === 'function') {
        tasks.push(Promise.resolve().then(() => retrieval.searchExternal(topic, {
          sources: ctx.sources, limit, signal: ctx.signal
        })).then((res) => {
          for (const record of (res && Array.isArray(res.records) ? res.records : [])) {
            const item = normalizeRecord(record);
            if (item) items.push(item);
          }
          for (const err of (res && Array.isArray(res.errors) ? res.errors : [])) {
            errors.push(oneLine(err && err.message ? err.message : err));
          }
        }).catch((err) => {
          errors.push(oneLine((err && err.message) || 'searchExternal fallback failed'));
        }));
      }
      await Promise.all(tasks);
    }

    let finalItems = dedupeItems(items).slice(0, limit);
    if (evidence && typeof evidence.dedupe === 'function') {
      finalItems = normalizeEvidenceList(evidence.dedupe(finalItems)) || finalItems;
    }
    return { items: finalizeItems(finalItems), errors: uniqueStrings(errors, 20) };
  }

  function normalizeEvidenceList(list) {
    if (!Array.isArray(list)) return null;
    return list.map(normalizeEvidenceItem).filter(Boolean);
  }

  /**
   * Advisory hints from the knowledge side, used ONLY to seed speculative gaps.
   * They are never promoted to acknowledged and never given evidence ids.
   */
  function knowledgeHints(topic, signal) {
    const hints = [];
    if (cancelled(signal)) return hints;
    const candidates = [
      retrieval && retrieval.knowledgeGaps,
      knowledge && knowledge.knowledgeGaps,
      knowledge && knowledge.gaps
    ];
    for (const fn of candidates) {
      if (typeof fn !== 'function') continue;
      try {
        const result = fn.call(fn === (knowledge && knowledge.gaps) ? knowledge : (retrieval || knowledge), topic, { signal });
        const rows = Array.isArray(result) ? result : (result && Array.isArray(result.gaps) ? result.gaps : []);
        for (const row of rows.slice(0, 6)) {
          const text = oneLine(row && (row.description || row.label || row.title || row.reason || row));
          if (text) hints.push(text);
        }
      } catch (err) {
        emit(logger, `gap discovery: knowledge hint lookup failed: ${err && err.message}`);
      }
    }
    return uniqueStrings(hints, 8);
  }

  /** Model is used for wording only; it can never add ids, quotes or claims. */
  async function polishWording(candidates, topic, signal) {
    if (!model || typeof model.completeJson !== 'function') return { candidates, used: false, offline: true };
    if (typeof model.available === 'function' && !model.available()) return { candidates, used: false, offline: true };
    if (cancelled(signal)) return { candidates, used: false, offline: true };
    const schema = {
      type: 'object',
      properties: {
        rewrites: {
          type: 'array',
          items: {
            type: 'object',
            properties: { id: { type: 'string' }, description: { type: 'string' } },
            required: ['id', 'description']
          }
        }
      },
      required: ['rewrites']
    };
    const prompt = `Rephrase the description of each research-gap lead below for clarity. `
      + `Do not add facts, claims, sources, identifiers or novelty statements. `
      + `Keep each description scoped to the evidence collected for topic: ${topic}. `
      + `Return only ids you were given.\n\n`
      + JSON.stringify(candidates.map((gap) => ({ id: gap.id, description: gap.description })), null, 2);
    try {
      const result = await model.completeJson({
        system: 'You edit wording only. You never invent evidence or assert that a topic is unstudied.',
        prompt,
        schema,
        label: 'identify-gaps-wording',
        signal
      });
      if (!result || result.ok !== true) return { candidates, used: false, offline: result && result.offline !== false };
      const rewrites = result.data && Array.isArray(result.data.rewrites) ? result.data.rewrites : [];
      const byId = new Map(candidates.map((gap) => [gap.id, gap]));
      let used = false;
      for (const rewrite of rewrites) {
        const gap = byId.get(String(rewrite && rewrite.id));
        if (!gap) continue;
        const text = oneLine(rewrite.description);
        if (!text || text.length > 600) continue;
        gap.description = text;
        used = true;
      }
      return { candidates, used, offline: false };
    } catch (err) {
      emit(logger, `gap discovery: model wording failed: ${err && err.message}`);
      return { candidates, used: false, offline: true };
    }
  }

  /** Shape a stored report so analyze(), list() and get() agree. */
  function shapeReport(report) {
    if (!report || !report.payload || report.payload.kind !== 'gaps') return null;
    const payload = report.payload;
    return {
      ...payload,
      id: report.id,
      createdAt: report.createdAt,
      updatedAt: report.updatedAt,
      kind: 'gaps',
      title: report.title,
      projectId: report.projectId || null,
      sessionId: report.sessionId || null,
      evidence: Array.isArray(payload.evidence) ? payload.evidence.slice() : []
    };
  }

  /**
   * Analyse a topic and persist the result as a `gaps` report.
   *
   * @param {object} params
   * @param {string} params.topic
   * @param {string[]} [params.documentIds]
   * @param {string[]} [params.sources]
   * @param {object} [params.signal]
   * @returns {Promise<object>} plain, IPC-cloneable result
   */
  async function analyze(params = {}) {
    const signal = params.signal || null;
    const topic = oneLine(params.topic);
    const limit = clampInt(params.limit, 1, CEILINGS.evidence, 120);
    const context = {
      topic,
      limit,
      signal,
      documentIds: Array.isArray(params.documentIds) ? params.documentIds.map(String) : [],
      sources: Array.isArray(params.sources) ? params.sources.map(String) : []
    };

    if (cancelled(signal)) {
      return { ok: false, code: FAILURE.CANCELLED, id: null, createdAt: nowIso(), evidence: [], gaps: {}, topic };
    }

    const collected = await collectItems(params, context);
    const items = collected.items;
    if (cancelled(signal)) {
      return { ok: false, code: FAILURE.CANCELLED, id: null, createdAt: nowIso(), evidence: items.map((item) => item.id), gaps: {}, topic };
    }

    const known = knownIds(items);
    const gaps = {
      [GAP_KINDS.ACKNOWLEDGED]: [],
      [GAP_KINDS.INFERRED]: [],
      [GAP_KINDS.SPECULATIVE]: []
    };

    const allText = items.map((item) => `${item.title} ${item.text}`).join(' ');
    const approaches = methodsIn(items);
    const disciplineLabels = uniqueStrings(disciplinesIn(`${topic} ${allText}`), 6);
    const years = items.map((item) => yearOf(item.year)).filter((year) => year != null).sort((a, b) => a - b);
    const sourceIds = uniqueStrings(items.map((item) => item.sourceId), 50);
    const libraryCount = items.filter((item) => item.sourceType === SOURCE_TYPE.LIBRARY).length;
    const externalCount = items.filter((item) => item.sourceType === SOURCE_TYPE.EXTERNAL).length;

    /** Fields every gap carries, filled from real observations only. */
    function common(overrides) {
      return {
        existingApproaches: approaches.slice(0, 6),
        knownLimitations: [],
        relatedDisciplines: disciplineLabels.slice(),
        potentialQuestions: [],
        ...overrides
      };
    }

    /* ---- (a) acknowledged: cue phrases in verbatim retrieved text -------- */
    const cueFindings = findCueFindings(items);
    const acknowledgedByTheme = new Map();
    for (const finding of cueFindings) {
      if (!known.has(finding.evidenceId)) continue;
      let group = acknowledgedByTheme.get(finding.theme.id);
      if (!group) {
        group = { theme: finding.theme, findings: [] };
        acknowledgedByTheme.set(finding.theme.id, group);
      }
      if (group.findings.length < MAX_EVIDENCE_PER_GAP) group.findings.push(finding);
    }
    for (const group of [...acknowledgedByTheme.values()].slice(0, MAX_CUE_GAPS)) {
      const ids = filterCitations(group.findings.map((finding) => finding.evidenceId), known);
      const lead = group.findings[0];
      gaps[GAP_KINDS.ACKNOWLEDGED].push(common({
        id: makeId('gap', `ack:${group.theme.id}`),
        kind: GAP_KINDS.ACKNOWLEDGED,
        description: `A retrieved passage explicitly flags ${group.theme.label.toLowerCase()} (cue: "${lead.cue}").`,
        supportingEvidence: ids,
        citations: ids.slice(),
        supportingPassage: {
          evidenceId: lead.evidenceId,
          text: lead.passage,
          cue: lead.cue,
          theme: group.theme.id,
          title: lead.title || null,
          sourceType: lead.sourceType,
          location: lead.location || null
        },
        knownLimitations: [group.theme.label],
        potentialQuestions: uniqueStrings([
          `What work addresses ${group.theme.label.toLowerCase()}?`,
          `Has "${lead.cue}" been followed up since this source was published?`
        ], 4),
        confidence: confidenceFor(lead.fromQuote ? 0.8 : 0.65, Math.max(0, ids.length - 1)),
        evidenceQuality: lead.fromQuote ? 'primary-passage' : 'source-abstract',
        cue: lead.cue,
        theme: group.theme.id,
        occurrenceCount: group.findings.length
      }));
    }

    const acknowledgedLimitations = gaps[GAP_KINDS.ACKNOWLEDGED]
      .map((gap) => gap.knownLimitations[0])
      .filter(Boolean);

    const enoughCorpus = items.length >= MIN_CORPUS;

    /* ---- (b) publication timeline holes ---------------------------------- */
    if (enoughCorpus) {
      for (const hole of timelineHoles(items).slice(0, MAX_HOLE_GAPS)) {
        const span = hole.from === hole.to ? String(hole.from) : `${hole.from}\u2013${hole.to}`;
        const ids = filterCitations(hole.beforeItems.concat(hole.afterItems), known).slice(0, MAX_EVIDENCE_PER_GAP);
        gaps[GAP_KINDS.INFERRED].push(common({
          id: makeId('gap', `timeline:${hole.from}:${hole.to}`),
          kind: GAP_KINDS.INFERRED,
          description: `No publication year in the ${items.length} collected items falls in ${span}, `
            + `between ${hole.before} and ${hole.after}, both of which are represented.`,
          supportingEvidence: ids,
          citations: ids.slice(),
          knownLimitations: acknowledgedLimitations.slice(0, 3),
          potentialQuestions: uniqueStrings([
            `Were publications from ${span} missed by these sources or under a different term?`,
            `Did the field pause between ${hole.before} and ${hole.after}, or is this a metadata gap?`
          ], 4),
          confidence: confidenceFor(0.45, ids.length ? 1 : 0),
          evidenceQuality: 'metadata',
          detector: 'timeline-hole',
          years: { from: hole.from, to: hole.to, before: hole.before, after: hole.after }
        }));
      }
    }

    /* ---- (c) subject clusters with low coverage -------------------------- */
    if (enoughCorpus) {
      const df = termDocFrequency(items);
      const candidates = uniqueStrings(
        tokenize(topic).concat([...df.entries()].sort((a, b) => b[1] - a[1] || byString(a[0], b[0])).slice(0, 12).map((entry) => entry[0])),
        24
      );
      const thinMax = Math.max(2, Math.floor(items.length * 0.2));
      const thin = [];
      for (const term of candidates) {
        const hits = df.get(term) || 0;
        // Zero hits is absence of evidence, not a gap; it is handled as
        // speculative below. "Thin" means some, but few.
        if (hits < 1 || hits > thinMax) continue;
        const hitIds = itemsForTerm(items, term).map((item) => item.id);
        thin.push({ term, hits, ids: filterCitations(hitIds, known) });
      }
      thin.sort((a, b) => a.hits - b.hits || byString(a.term, b.term));
      for (const entry of thin.slice(0, MAX_THIN_GAPS)) {
        gaps[GAP_KINDS.INFERRED].push(common({
          id: makeId('gap', `thin:${entry.term}`),
          kind: GAP_KINDS.INFERRED,
          description: `The subject term "${entry.term}" appears in only ${entry.hits} of the `
            + `${items.length} collected items, while other terms in this set are better represented.`,
          supportingEvidence: entry.ids.slice(0, MAX_EVIDENCE_PER_GAP),
          citations: entry.ids.slice(0, MAX_EVIDENCE_PER_GAP),
          knownLimitations: acknowledgedLimitations.slice(0, 3),
          potentialQuestions: uniqueStrings([
            `Search explicitly for "${entry.term}" before treating it as underexplored — it may appear under another name.`,
            `Which sources would confirm whether "${entry.term}" is thin or just differently indexed?`
          ], 4),
          confidence: confidenceFor(0.4 + Math.min(0.15, entry.hits * 0.03), entry.ids.length ? 1 : 0),
          evidenceQuality: entry.ids.length ? 'primary-passage' : 'derived',
          detector: 'thin-cluster',
          term: entry.term,
          hits: entry.hits,
          corpusSize: items.length
        }));
      }
    }

    /* ---- (d) cross-disciplinary bridge candidates ------------------------ */
    if (enoughCorpus) {
      const byDiscipline = new Map();
      for (const item of items) {
        for (const discipline of uniqueStrings(disciplinesIn(`${item.title} ${item.text}`), 6)) {
          if (!byDiscipline.has(discipline)) byDiscipline.set(discipline, []);
          byDiscipline.get(discipline).push(item.id);
        }
      }
      const ranked = [...byDiscipline.entries()]
        .map(([discipline, ids]) => ({ discipline, ids: filterCitations(ids, known) }))
        .sort((a, b) => b.ids.length - a.ids.length || byString(a.discipline, b.discipline));
      if (ranked.length >= 2) {
        for (const thinSide of ranked.slice(1, 1 + MAX_BRIDGE_GAPS)) {
          const strongSide = ranked[0];
          if (thinSide.ids.length >= strongSide.ids.length) continue;
          gaps[GAP_KINDS.INFERRED].push(common({
            id: makeId('gap', `bridge:${strongSide.discipline}:${thinSide.discipline}`),
            kind: GAP_KINDS.INFERRED,
            description: `The collected topic spans ${strongSide.discipline} and ${thinSide.discipline}, `
              + `but ${thinSide.discipline} appears in ${thinSide.ids.length} item(s) against `
              + `${strongSide.ids.length} for ${strongSide.discipline}.`,
            supportingEvidence: thinSide.ids.slice(0, MAX_EVIDENCE_PER_GAP),
            citations: thinSide.ids.slice(0, MAX_EVIDENCE_PER_GAP),
            knownLimitations: acknowledgedLimitations.slice(0, 3),
            relatedDisciplines: [strongSide.discipline, thinSide.discipline],
            potentialQuestions: uniqueStrings([
              `Does work in ${strongSide.discipline} transfer to ${thinSide.discipline} for this topic?`,
              `Which ${thinSide.discipline} sources are missing from this run?`
            ], 4),
            confidence: confidenceFor(0.4, thinSide.ids.length ? 1 : 0),
            evidenceQuality: thinSide.ids.length ? 'primary-passage' : 'derived',
            detector: 'discipline-bridge',
            disciplines: [strongSide.discipline, thinSide.discipline]
          }));
        }
      }
    }

    /* ---- (e) questions left unanswered by evidence coverage -------------- */
    let coverageResult = null;
    if (evidence && typeof evidence.coverage === 'function') {
      try {
        const result = evidence.coverage(items, topic);
        coverageResult = {
          covered: Array.isArray(result && result.covered) ? result.covered.map(oneLine) : [],
          missing: Array.isArray(result && result.missing) ? result.missing.map(oneLine) : []
        };
      } catch (err) {
        emit(logger, `gap discovery: evidence.coverage failed: ${err && err.message}`);
      }
    }
    if (!coverageResult) coverageResult = localCoverage(items, topic);
    const missingQuestions = uniqueStrings(coverageResult.missing, 20).filter(Boolean);
    const hints = knowledgeHints(topic, signal);

    // Zero-hit leads are speculative by construction: absence of evidence is
    // never presented as evidence of absence.
    for (const question of missingQuestions.slice(0, MAX_SPECULATIVE_GAPS)) {
      gaps[GAP_KINDS.SPECULATIVE].push(common({
        id: makeId('gap', `uncovered:${question}`),
        kind: GAP_KINDS.SPECULATIVE,
        description: `The evidence collected in this run does not cover: ${question}. `
          + 'This is an unverified lead — the question may be well answered in sources not queried.',
        supportingEvidence: [],
        citations: [],
        knownLimitations: acknowledgedLimitations.slice(0, 3),
        potentialQuestions: [question],
        confidence: confidenceFor(0.2),
        evidenceQuality: 'derived',
        detector: 'coverage-missing',
        unverified: true
      }));
    }
    for (const hint of hints) {
      if (gaps[GAP_KINDS.SPECULATIVE].length >= MAX_SPECULATIVE_GAPS) break;
      gaps[GAP_KINDS.SPECULATIVE].push(common({
        id: makeId('gap', `hint:${hint}`),
        kind: GAP_KINDS.SPECULATIVE,
        description: `Advisory hint (not evidence-backed): ${hint}. Treat as a lead to check, `
          + 'not as a statement that this area is unstudied.',
        supportingEvidence: [],
        citations: [],
        potentialQuestions: [`Verify whether "${hint}" is supported by sources outside this run.`],
        confidence: confidenceFor(0.25),
        evidenceQuality: 'derived',
        detector: 'knowledge-hint',
        unverified: true
      }));
    }

    // Enforce the provenance invariant once, centrally: no gap with kind
    // acknowledged/inferred may cite an id that is not in this run's evidence.
    const evidenceIds = items.map((item) => item.id);
    const allCandidates = Object.keys(gaps).reduce((out, key) => out.concat(gaps[key]), []);
    for (const gap of allCandidates) {
      gap.citations = filterCitations(gap.citations, known);
      gap.supportingEvidence = filterCitations(gap.supportingEvidence, known);
      if (gap.kind !== GAP_KINDS.SPECULATIVE && !gap.citations.length) {
        gap.kind = GAP_KINDS.SPECULATIVE;
        gap.unverified = true;
        gap.confidence = confidenceFor(0.2);
        gap.evidenceQuality = 'derived';
        gaps[GAP_KINDS.INFERRED] = gaps[GAP_KINDS.INFERRED].filter((entry) => entry !== gap);
        gaps[GAP_KINDS.ACKNOWLEDGED] = gaps[GAP_KINDS.ACKNOWLEDGED].filter((entry) => entry !== gap);
        gaps[GAP_KINDS.SPECULATIVE].push(gap);
      }
    }

    const polished = await polishWording(allCandidates, topic, signal);
    const used = polished.used;
    const offline = polished.offline;

    const distinctYears = new Set(years);
    const broadEnough = sourceIds.length >= 3 && items.length >= 20 && distinctYears.size >= 5;
    const coverage = {
      topic,
      sourceCount: sourceIds.length,
      sourcesQueried: Array.isArray(params.sources) ? params.sources.map(String) : [],
      sourceIds,
      documentCount: context.documentIds.length,
      documentIdsQueried: context.documentIds,
      libraryItems: libraryCount,
      externalItems: externalCount,
      evidenceItems: items.length,
      years: {
        min: years.length ? years[0] : null,
        max: years.length ? years[years.length - 1] : null,
        distinct: distinctYears.size,
        histogram: [...new Set(years)].sort((a, b) => a - b).map((year) => ({
          year, count: years.filter((value) => value === year).length
        }))
      },
      disciplines: disciplineLabels.slice(),
      breadth: broadEnough ? 'broad' : (items.length >= MIN_CORPUS ? 'moderate' : 'narrow'),
      broadEnoughForAbsenceClaim: broadEnough,
      disclosure: items.length ? DISCLOSURE : EMPTY_DISCLOSURE
    };

    const heuristics = {
      acknowledged: 'Sentence-level cue scan over verbatim retrieved text; the matching sentence is '
        + 'stored as supportingPassage.text. A gap stays acknowledged only while it cites a real id.',
      timeline: `Year histogram on real publication years; only holes bounded by represented years on `
        + `both sides are reported, and only with at least ${MIN_CORPUS} items. Trailing open runs ignored.`,
      thinClusters: 'Document frequency between 1 and 20% of the corpus; zero-hit terms are excluded '
        + 'from inferred gaps and moved to speculative leads.',
      bridges: 'Discipline keyword hints; a bridge is reported only when both sides appear in the '
        + 'collected items and one side is strictly thinner.',
      unanswered: 'coverage.missing from the evidence builder (or a local topic-term check); every '
        + 'lead is labelled unverified with no evidence ids.',
      falseClaimGuards: [
        'No gap asserts that a topic is unstudied or absent from the wider literature.',
        'Absence of retrieved evidence is reported as an unverified lead, never as a fact.',
        'Every acknowledged/inferred gap must cite at least one id present in this run\'s evidence array.',
        'Model wording cannot create ids, quotes, counts or claims.',
        'coverage.broadEnoughForAbsenceClaim requires 3+ sources, 20+ items and 5+ distinct years.'
      ]
    };

    const basis = {
      feature: FEATURES.GAPS,
      topic,
      terms: uniqueStrings(tokenize(topic), 24),
      evidenceItems: items.length,
      cueFindings: cueFindings.length,
      gapsByKind: {
        acknowledged: gaps[GAP_KINDS.ACKNOWLEDGED].length,
        inferred: gaps[GAP_KINDS.INFERRED].length,
        speculative: gaps[GAP_KINDS.SPECULATIVE].length
      },
      errors: collected.errors
    };

    const candidates = Object.keys(gaps).reduce((out, key) => out.concat(gaps[key]), []);
    const createdAt = nowIso();
    const reportId = makeId('gaps', topic);
    const payload = {
      kind: 'gaps',
      topic,
      createdAt,
      gaps,
      candidates,
      evidence: evidenceIds,
      evidenceDetails: items,
      coverage,
      disclosure: coverage.disclosure,
      caveat: CAVEAT,
      basis,
      heuristics,
      errors: collected.errors,
      offline,
      modelUsed: used,
      explanation: candidates.length
        ? null
        : (items.length
          ? 'No gap pattern was detected in the evidence collected for this topic.'
          : EMPTY_DISCLOSURE)
    };

    let report = null;
    let persisted = false;
    if (store && typeof store.createReport === 'function') {
      try {
        report = store.createReport({
          id: reportId,
          sessionId: params.sessionId || null,
          projectId: params.projectId || null,
          title: topic ? `Research gaps: ${topic.slice(0, 120)}` : 'Research gaps',
          format: 'json',
          content: renderDigest(payload),
          payload
        });
        persisted = Boolean(report);
      } catch (err) {
        emit(logger, `gap discovery: createReport failed: ${err && err.message}`);
      }
    }
    if (store && typeof store.appendEvent === 'function') {
      const eventPayload = {
        stage: 'gaps', kind: 'gaps', reportId,
        topic, gapCount: candidates.length,
        gapsByKind: basis.gapsByKind,
        coverage: { evidenceItems: items.length, sourceCount: sourceIds.length, breadth: coverage.breadth }
      };
      safe(() => store.appendEvent(params.sessionId || null, EVENT.STAGE, eventPayload), null);
      safe(() => store.appendEvent(params.sessionId || null, 'gaps', eventPayload), null);
    }

    const shaped = shapeReport(report);
    if (shaped) return { ...shaped, ok: true, persisted: true, errors: collected.errors, offline, modelUsed: used };
    return {
      ...payload,
      id: reportId,
      createdAt,
      ok: true,
      persisted: false,
      projectId: params.projectId || null,
      sessionId: params.sessionId || null,
      errors: collected.errors,
      offline,
      modelUsed: used
    };
  }

  /** Human-readable digest stored in the report's `content` column. */
  function renderDigest(payload) {
    const lines = [`# Research gaps: ${payload.topic || '(no topic)'}`, '', payload.disclosure, ''];
    for (const kind of Object.values(GAP_KINDS)) {
      const rows = payload.gaps[kind] || [];
      lines.push(`## ${kind} (${rows.length})`, '');
      if (!rows.length) lines.push('None detected.', '');
      for (const gap of rows) {
        lines.push(`- ${gap.description}`);
        if (gap.supportingPassage && gap.supportingPassage.text) {
          lines.push(`  > ${gap.supportingPassage.text}`);
        }
        lines.push(`  - confidence: ${gap.confidence.level} (${gap.confidence.score})`);
        lines.push(`  - evidence: ${gap.supportingEvidence.join(', ') || 'none (unverified)'}`);
      }
      lines.push('');
    }
    lines.push(`Coverage: ${payload.coverage.evidenceItems} evidence items from `
      + `${payload.coverage.sourceCount} source(s); breadth ${payload.coverage.breadth}.`);
    return lines.join('\n');
  }

  /** List saved gap reports. Never returns reports from another feature. */
  async function list(params = {}) {
    const limit = clampInt(params.limit, 1, 500, 100);
    const reports = safe(() => (store && typeof store.listReports === 'function'
      ? store.listReports({ limit, projectId: params.projectId })
      : []), []) || [];
    return reports
      .filter((report) => report && report.payload && report.payload.kind === 'gaps')
      .filter((report) => !params.sessionId || report.sessionId === params.sessionId)
      .filter((report) => !params.topic
        || String(report.payload.topic || '').toLowerCase().includes(String(params.topic).toLowerCase()))
      .map((report) => ({
        id: report.id,
        createdAt: report.createdAt,
        updatedAt: report.updatedAt,
        kind: 'gaps',
        title: report.title,
        topic: report.payload.topic || null,
        projectId: report.projectId || null,
        sessionId: report.sessionId || null,
        evidence: Array.isArray(report.payload.evidence) ? report.payload.evidence.slice() : [],
        gapCount: countGaps(report.payload.gaps),
        breadth: report.payload.coverage ? report.payload.coverage.breadth : null
      }));
  }

  /** Get one gap report by id; null for a missing or non-gaps report. */
  async function get(id) {
    const report = safe(() => (store && typeof store.getReport === 'function'
      ? store.getReport(id)
      : null), null);
    return shapeReport(report);
  }

  return { analyze, list, get };
}

module.exports = {
  createGapDiscovery,
  GAP_CUES,
  CUE_THEMES,
  CAVEAT,
  DISCLOSURE,
  MIN_CORPUS,
  // Pure helpers exported for deterministic unit testing.
  extractCuePassage,
  themeOf,
  timelineHoles,
  termDocFrequency,
  dedupeItems
};
