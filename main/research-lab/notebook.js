/* ============================================================================
   Research Lab: notebook, projects, intelligence reports and exports.

   Thin synchronous wrappers over the Batch 1 `createLabStore`. The methods are
   plain functions returning plain, IPC-cloneable objects (awaiting them is a
   no-op, so both `nb.createNote(...)` and `await nb.createNote(...)` work).
   All persistence goes through the store; this module never opens SQLite and
   never invents evidence. Books and graph concepts are attached to a note only
   when an evidence record actually carries their ids.

   Note types cover questions, hypotheses, findings, quotes, evidence,
   references, methodologies, observations, summaries, personal notes and
   research gaps. Collections are stored as `collection:<name>` tags on notes
   and as ordinary tags on projects, so no schema change is needed.
   ========================================================================== */

'use strict';

const {
  REPORT_SECTIONS,
  EXPORT_FORMATS,
  FAILURE,
  nowIso,
  oneLine,
  uniqueStrings,
  fail
} = require('./contracts');

const NOTE_TYPES = Object.freeze({
  QUESTION: 'question',
  HYPOTHESIS: 'hypothesis',
  FINDING: 'finding',
  QUOTE: 'quote',
  EVIDENCE: 'evidence',
  REFERENCE: 'reference',
  METHODOLOGY: 'methodology',
  OBSERVATION: 'observation',
  SUMMARY: 'summary',
  NOTE: 'note',
  GAP: 'gap'
});

const TYPE_ALIASES = Object.freeze({
  questions: NOTE_TYPES.QUESTION, question: NOTE_TYPES.QUESTION,
  hypotheses: NOTE_TYPES.HYPOTHESIS, hypothesis: NOTE_TYPES.HYPOTHESIS,
  findings: NOTE_TYPES.FINDING, finding: NOTE_TYPES.FINDING,
  quotes: NOTE_TYPES.QUOTE, quote: NOTE_TYPES.QUOTE,
  evidence: NOTE_TYPES.EVIDENCE, evidences: NOTE_TYPES.EVIDENCE,
  references: NOTE_TYPES.REFERENCE, reference: NOTE_TYPES.REFERENCE, citation: NOTE_TYPES.REFERENCE,
  methodologies: NOTE_TYPES.METHODOLOGY, methodology: NOTE_TYPES.METHODOLOGY, method: NOTE_TYPES.METHODOLOGY,
  observations: NOTE_TYPES.OBSERVATION, observation: NOTE_TYPES.OBSERVATION,
  summaries: NOTE_TYPES.SUMMARY, summary: NOTE_TYPES.SUMMARY,
  notes: NOTE_TYPES.NOTE, note: NOTE_TYPES.NOTE, personal: NOTE_TYPES.NOTE,
  'personal-note': NOTE_TYPES.NOTE, 'personal notes': NOTE_TYPES.NOTE,
  gaps: NOTE_TYPES.GAP, gap: NOTE_TYPES.GAP,
  'research-gap': NOTE_TYPES.GAP, 'research gaps': NOTE_TYPES.GAP
});

const COLLECTION_PREFIX = 'collection:';

const SECTION_TITLES = Object.freeze({
  'executive-summary': 'Executive summary',
  objectives: 'Research objectives',
  methodology: 'Methodology',
  background: 'Background',
  'historical-development': 'Historical development',
  theories: 'Theories',
  findings: 'Findings',
  agreement: 'Areas of agreement',
  conflicts: 'Conflicts and disagreement',
  evidence: 'Evidence base',
  comparison: 'Comparison tables',
  charts: 'Charts (data)',
  limitations: 'Limitations',
  gaps: 'Research gaps',
  conclusions: 'Conclusions',
  bibliography: 'Bibliography'
});

/** Required order: the canonical sections plus the notebook-specific ones. */
const REPORT_SECTION_ORDER = Object.freeze([
  'executive-summary', 'objectives', 'methodology', 'background',
  'historical-development', 'theories', 'findings', 'agreement', 'conflicts',
  'evidence', 'comparison', 'charts', 'limitations', 'gaps',
  'conclusions', 'bibliography'
]);

/* ------------------------------------------------------------------------- */
/* Pure helpers                                                               */
/* ------------------------------------------------------------------------- */

function isObject(value) {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function arr(value) {
  if (Array.isArray(value)) return value;
  if (value == null) return [];
  return [value];
}

function text(value) {
  if (value == null) return '';
  return oneLine(value);
}

function contentOf(value) {
  if (value == null) return '';
  if (typeof value === 'string') return value;
  if (typeof value === 'object') {
    try { return JSON.stringify(value, null, 2); } catch (_) { return ''; }
  }
  return String(value);
}

function aborted(signal) {
  return !!(signal && signal.aborted);
}

function idOf(value) {
  if (value == null) return '';
  if (typeof value === 'object') return text(value.id || value.evidenceId || value.nodeId || value.key);
  return text(value);
}

function noteTypeOf(value) {
  const key = text(value).toLowerCase();
  return TYPE_ALIASES[key] || (key && NOTE_TYPES[key]) || NOTE_TYPES.NOTE;
}

function normalizeTags(params = {}) {
  const list = [];
  for (const tag of arr(params.tags)) {
    const value = isObject(tag) ? text(tag.name || tag.label || tag.id) : text(tag);
    if (value) list.push(value);
  }
  const collections = params.collections != null ? arr(params.collections)
    : (params.collection != null ? [params.collection] : []);
  for (const collection of collections) {
    const value = isObject(collection) ? text(collection.name || collection.id || collection.title) : text(collection);
    if (value) list.push(`${COLLECTION_PREFIX}${value}`);
  }
  return uniqueStrings(list, 100);
}

function collectionsOf(tags) {
  return uniqueStrings(arr(tags)
    .map((tag) => String(tag))
    .filter((tag) => tag.startsWith(COLLECTION_PREFIX))
    .map((tag) => tag.slice(COLLECTION_PREFIX.length)));
}

function plainTags(tags) {
  return uniqueStrings(arr(tags).map((tag) => String(tag)).filter((tag) => !tag.startsWith(COLLECTION_PREFIX)));
}

function withCommon(entity, extra = {}) {
  const base = isObject(entity) ? entity : {};
  return {
    ...base,
    id: text(base.id) || undefined,
    createdAt: text(base.createdAt) || nowIso(),
    evidence: arr(extra.evidence || base.evidence).map(idOf).filter(Boolean),
    ...extra
  };
}

/** Evidence ids that are actually present in a note's links_json. */
function evidenceFromLinks(store, links) {
  let known = new Set();
  if (store && typeof store.listEvidence === 'function') {
    try {
      known = new Set(arr(store.listEvidence(null, { limit: 1000 })).map((row) => text(row && row.id)).filter(Boolean));
    } catch (_) { /* a stub store may not implement listing */ }
  }
  return uniqueStrings(arr(links).map(idOf).filter((id) => known.has(id)));
}

/**
 * Resolve caller-supplied evidence ids/objects against real stored records.
 * Unresolved ids are returned separately and never acquire metadata.
 */
function resolveEvidence(store, params = {}) {
  const ids = [];
  const supplied = new Map();
  const add = (item) => {
    if (item == null || item === '') return;
    if (typeof item === 'string' || typeof item === 'number') {
      const id = String(item);
      if (!ids.includes(id)) ids.push(id);
      return;
    }
    if (typeof item === 'object') {
      const id = text(item.id || item.evidenceId || item.key);
      if (!id) return;
      if (!ids.includes(id)) ids.push(id);
      supplied.set(id, item);
    }
  };
  arr(params.evidenceRecords).forEach(add);
  arr(params.evidence).forEach(add);
  arr(params.evidenceIds).forEach(add);

  let stored = [];
  if (store && typeof store.listEvidence === 'function') {
    try {
      stored = arr(store.listEvidence(params.sessionId || null, { limit: 1000 }));
    } catch (_) { stored = []; }
    if (!stored.length && params.sessionId) {
      try { stored = arr(store.listEvidence(null, { limit: 1000 })); } catch (_) { stored = []; }
    }
  }
  const byId = new Map();
  for (const record of stored) {
    const id = text(record && (record.id || record.evidenceId));
    if (id) byId.set(id, record);
  }

  const records = new Map();
  const unresolved = [];
  for (const id of ids) {
    const storedRecord = byId.get(id);
    const callerRecord = supplied.get(id);
    if (storedRecord) records.set(id, { ...(callerRecord || {}), ...storedRecord });
    else if (callerRecord) records.set(id, callerRecord);
    else unresolved.push(id);
  }
  return { ids, records, unresolved, byId };
}

/** Book ids and graph node ids that the evidence records really carry. */
function resolveLinked(records, ids, retrieval, log) {
  const books = [];
  const concepts = [];
  for (const id of ids) {
    const record = records.get(id);
    if (!isObject(record)) continue;
    const meta = isObject(record.metadata) ? record.metadata : {};
    const documentId = text(record.documentId || meta.documentId || meta.bookId);
    if (documentId) books.push(documentId);

    const candidates = arr(record.concepts || record.graphNodes || record.nodeIds ||
      meta.concepts || meta.graphConcepts || meta.graphNodes || meta.nodeIds);
    for (const candidate of candidates) {
      const nodeId = idOf(candidate);
      if (!nodeId) continue;
      if (retrieval && typeof retrieval.graphNeighborhood === 'function') {
        try {
          const result = retrieval.graphNeighborhood(nodeId, {});
          if (result && typeof result.then === 'function') continue;
          const nodes = arr(result && result.nodes);
          const found = nodes.some((node) => idOf(node) === nodeId);
          if (found) concepts.push(nodeId);
          continue;
        } catch (err) {
          if (log) { try { log(`graph resolution failed for ${nodeId}: ${err && err.message}`); } catch (_) {} }
          continue;
        }
      }
      // No graph source injected: the id still came from a real evidence record.
      concepts.push(nodeId);
    }
  }
  return { books: uniqueStrings(books), concepts: uniqueStrings(concepts) };
}

/** Bibliography derived only from real evidence records. */
function bibliographyOf(info, renderModule) {
  const entries = [];
  for (const id of info.ids) {
    const record = info.records.get(id);
    if (!record) {
      entries.push({ evidenceId: id, incomplete: true });
      continue;
    }
    if (renderModule && typeof renderModule.evidenceEntry === 'function') {
      entries.push(renderModule.evidenceEntry(record));
    } else {
      entries.push({
        evidenceId: text(record.id || id),
        title: text(record.title),
        authors: text(record.authors),
        year: text(record.year),
        doi: text(record.doi),
        url: text(record.url),
        identifier: text(record.identifier)
      });
    }
  }
  return entries;
}

function listify(value) {
  if (value == null) return [];
  return arr(value).map((item) => (isObject(item)
    ? (text(item.text || item.claim || item.analysis || item.abstract || item.title) || JSON.stringify(item))
    : text(item))).filter(Boolean);
}

/* ------------------------------------------------------------------------- */
/* Report section generation                                                 */
/* ------------------------------------------------------------------------- */

function evidenceBySource(info) {
  const counts = new Map();
  for (const id of info.ids) {
    const record = info.records.get(id) || {};
    const source = text(record.sourceType || record.source || (record.metadata && record.metadata.source) || 'unknown');
    counts.set(source, (counts.get(source) || 0) + 1);
  }
  return Array.from(counts.entries())
    .map(([source, count]) => ({ source, records: count }))
    .sort((a, b) => b.records - a.records || a.source.localeCompare(b.source));
}

function buildSections(params, info, bibliography, renderModule) {
  const ids = info.ids.slice();
  const question = text(params.question || params.objective);
  const bySource = evidenceBySource(info);
  const supplied = isObject(params.sections) ? params.sections : {};

  const tableRows = arr(params.comparisonTables || params.comparison || supplied.comparison);
  const comparisonTables = tableRows.length ? tableRows : bySource;
  const charts = arr(params.charts || supplied.charts);
  const chartData = charts.length ? charts : [{
    id: 'evidence-by-source',
    title: 'Evidence records by source',
    type: 'bar',
    labels: bySource.map((row) => row.source),
    series: [{ name: 'Records', data: bySource.map((row) => row.records) }],
    citations: ids.slice()
  }];

  const evidenceLines = ids.map((id) => {
    const record = info.records.get(id) || {};
    const bits = [];
    if (text(record.title)) bits.push(text(record.title));
    if (text(record.authors)) bits.push(text(record.authors));
    if (text(record.year)) bits.push(`(${text(record.year)})`);
    if (text(record.sourceType || record.source)) bits.push(`[${text(record.sourceType || record.source)}]`);
    if (isObject(record.location) && text(record.location.page)) bits.push(`p. ${text(record.location.page)}`);
    return { id, text: bits.join(' ') || `Evidence record ${id}` };
  });

  const findings = listify(params.findings || supplied.findings);
  const findingLines = findings.length ? findings : ids.map((id) => {
    const record = info.records.get(id) || {};
    // analysis/abstract/quote are real fields already stored on the evidence.
    return { id, text: text(record.analysis || record.abstract || record.quote || record.title) || `Evidence record ${id}` };
  }).filter((line) => line.text);

  const limitations = listify(params.limitations || supplied.limitations);
  if (info.unresolved.length) {
    limitations.push(`${info.unresolved.length} cited evidence id(s) had no resolvable metadata in the store.`);
  }
  if (!ids.length) limitations.push('No evidence records were available; no source-backed claims are made.');

  const gaps = listify(params.gaps || supplied.gaps);
  const conclusions = listify(params.conclusions || supplied.conclusions);

  const content = {
    'executive-summary': supplied['executive-summary'] || params.executiveSummary || params.summary ||
      (question
        ? `This report synthesises ${ids.length} evidence record(s) in response to: ${question}. Claims are limited to the cited records.`
        : `This report synthesises ${ids.length} evidence record(s). Claims are limited to the cited records.`),
    objectives: supplied.objectives || params.objectives ||
      (question ? [`Research question: ${question}`] : ['No explicit objective was supplied with this report request.']),
    methodology: supplied.methodology || params.methodology ||
      'Evidence included in this report is drawn from the cited records; no source was added without a corresponding evidence record.',
    findings: findingLines,
    evidence: evidenceLines,
    comparison: comparisonTables,
    charts: chartData,
    limitations,
    gaps,
    conclusions: conclusions.length ? conclusions : ['Conclusions are limited to the evidence cited in this report.'],
    bibliography
  };

  const rawSections = [];
  for (const key of REPORT_SECTION_ORDER) {
    if (!REPORT_SECTIONS.includes(key) && key !== 'charts') continue;
    if (['background', 'historical-development', 'theories', 'agreement', 'conflicts'].includes(key) &&
      params[key] == null && supplied[key] == null) continue;
    const override = supplied[key];
    const section = {
      id: key,
      title: SECTION_TITLES[key] || key,
      type: key === 'comparison' ? 'table' : (key === 'charts' ? 'charts' : (key === 'bibliography' ? 'bibliography' : 'text')),
      content: override != null ? override : content[key],
      editable: true,
      citations: ids.slice()
    };
    if (key === 'comparison') {
      section.columns = tableRows.length && isObject(tableRows[0]) ? Object.keys(tableRows[0]) : ['source', 'records'];
      section.rows = comparisonTables;
    }
    if (key === 'charts') section.charts = chartData;
    if (key === 'bibliography') section.entries = bibliography;
    if (isObject(override) && override.citations) section.citations = arr(override.citations).map(idOf);
    rawSections.push(section);
  }

  return { sections: rawSections, comparisonTables, charts: chartData, bibliography };
}

/* ------------------------------------------------------------------------- */
/* Factory                                                                   */
/* ------------------------------------------------------------------------- */

function createNotebook({ store, retrieval, model, research, log = () => {}, exporter } = {}) {
  if (!store) throw new TypeError('Research Lab notebook needs a store');
  const renderModule = exporter || require('./exports');

  const say = (message) => {
    if (typeof log !== 'function') return;
    try { log(message); } catch (_) { /* logging must never break a CRUD call */ }
  };

  function markdownFor(report) {
    if (renderModule && typeof renderModule.render === 'function') {
      try {
        const result = renderModule.render(report, EXPORT_FORMATS.MARKDOWN);
        if (result && typeof result.content === 'string') return result.content;
      } catch (err) {
        say(`markdown render failed: ${err && err.message}`);
      }
    }
    return [`# ${report.title || 'Research report'}`, String(report.content || '')].join('\n\n');
  }

  /* ------------------------------- notes -------------------------------- */

  function createNote(params = {}) {
    if (aborted(params.signal)) return fail('Cancelled', FAILURE.CANCELLED);
    const info = resolveEvidence(store, params);
    const linked = resolveLinked(info.records, info.ids, retrieval, say);
    const links = uniqueStrings([
      ...arr(params.links).map(idOf),
      ...info.ids,
      ...linked.books,
      ...linked.concepts
    ]);
    const note = store.createNote({
      id: params.id,
      projectId: params.projectId || null,
      type: noteTypeOf(params.type),
      title: text(params.title),
      content: contentOf(params.content),
      format: text(params.format) || 'markdown',
      tags: normalizeTags(params),
      links
    });
    return withCommon(note, {
      evidence: info.ids,
      collections: collectionsOf(note && note.tags),
      linkedBooks: linked.books,
      linkedConcepts: linked.concepts,
      unresolved: info.unresolved
    });
  }

  function updateNote(params = {}, patchArg) {
    let id;
    let patch;
    if (typeof params === 'string') {
      id = params;
      patch = isObject(patchArg) ? patchArg : {};
    } else {
      patch = isObject(params) ? params : {};
      id = text(patch.id || patch.noteId);
    }
    if (!id) return fail('noteId is required', 'invalid-params');
    if (aborted(patch.signal)) return fail('Cancelled', FAILURE.CANCELLED);

    const previous = store.getNote ? store.getNote(id) : null;
    const info = resolveEvidence(store, patch);
    const storePatch = {};
    if (patch.title != null) storePatch.title = text(patch.title);
    if (patch.content != null) storePatch.content = contentOf(patch.content);
    if (patch.format != null) storePatch.format = text(patch.format);
    if (patch.type != null) storePatch.type = noteTypeOf(patch.type);
    if (patch.projectId !== undefined) storePatch.projectId = patch.projectId || null;
    if (patch.tags !== undefined || patch.collections !== undefined) {
      storePatch.tags = normalizeTags({
        tags: patch.tags !== undefined ? patch.tags : (previous && previous.tags),
        collections: patch.collections
      });
    }
    if (patch.links !== undefined || patch.evidence !== undefined || patch.evidenceIds !== undefined) {
      const base = patch.links !== undefined ? arr(patch.links).map(idOf) : arr(previous && previous.links).map(idOf);
      storePatch.links = uniqueStrings([...base, ...info.ids]);
    }
    const note = store.updateNote(id, storePatch);
    if (!note) return fail('Note not found', 'not-found');
    return withCommon(note, {
      evidence: evidenceFromLinks(store, note.links),
      collections: collectionsOf(note.tags)
    });
  }

  function listNotes(params = {}) {
    const rows = arr(store.listNotes({
      projectId: params.projectId || params.project_id || null,
      limit: params.limit
    }));
    const wantedType = params.type ? noteTypeOf(params.type) : null;
    const wantedTag = text(params.tag);
    const wantedCollection = text(params.collection || params.collections);
    return rows.filter((note) => {
      if (wantedType && note.type !== wantedType) return false;
      if (wantedTag && !arr(note.tags).includes(wantedTag)) return false;
      if (wantedCollection && !collectionsOf(note.tags).includes(wantedCollection)) return false;
      return true;
    }).map((note) => withCommon(note, {
      evidence: evidenceFromLinks(store, note.links),
      collections: collectionsOf(note.tags)
    }));
  }

  function getNote(noteId) {
    const note = store.getNote ? store.getNote(String(noteId)) : null;
    if (!note) return null;
    return withCommon(note, {
      evidence: evidenceFromLinks(store, note.links),
      collections: collectionsOf(note.tags)
    });
  }

  function linkEvidence(params = {}) {
    if (aborted(params.signal)) return fail('Cancelled', FAILURE.CANCELLED);
    const id = text(params.noteId || params.id);
    if (!id) return fail('noteId is required', 'invalid-params');
    const note = store.getNote ? store.getNote(id) : null;
    if (!note) return fail('Note not found', 'not-found');

    const info = resolveEvidence(store, params);
    const linked = resolveLinked(info.records, info.ids, retrieval, say);
    const links = uniqueStrings([
      ...arr(note.links).map(idOf),
      ...info.ids,
      ...linked.books,
      ...linked.concepts
    ]);
    const updated = store.updateNote(id, { links });
    if (!updated) return fail('Note not found', 'not-found');
    return withCommon(updated, {
      evidence: uniqueStrings(info.ids.filter((evidenceId) => links.includes(evidenceId))),
      collections: collectionsOf(updated.tags),
      linkedEvidence: info.ids,
      linkedBooks: linked.books,
      linkedConcepts: linked.concepts,
      unresolved: info.unresolved
    });
  }

  /* ----------------------------- projects ------------------------------- */

  function createProject(params = {}) {
    if (aborted(params.signal)) return fail('Cancelled', FAILURE.CANCELLED);
    const project = store.createProject({
      id: params.id,
      title: text(params.title) || 'Untitled project',
      description: text(params.description),
      tags: uniqueStrings(arr(params.tags).map(text).filter(Boolean), 100)
    });
    return withCommon(project, { evidence: arr(params.evidence).map(idOf).filter(Boolean) });
  }

  function listProjects(params = {}) {
    const rows = arr(store.listProjects());
    const wantedTag = text(params.tag);
    return rows.filter((project) => !wantedTag || arr(project.tags).includes(wantedTag))
      .map((project) => withCommon(project, { evidence: [] }));
  }

  function getProject(projectId) {
    const project = store.getProject ? store.getProject(String(projectId)) : null;
    return project ? withCommon(project, { evidence: [] }) : null;
  }

  /* ------------------------------ reports ------------------------------- */

  function createReport(params = {}) {
    if (aborted(params.signal)) return fail('Cancelled', FAILURE.CANCELLED);

    const info = resolveEvidence(store, params);
    // A session can supply evidence through the orchestrator's `research` handle
    // without the caller listing ids explicitly. Only plain, sync results are
    // consumed here; nothing is awaited in this synchronous CRUD layer.
    if (!info.ids.length && params.sessionId && research && typeof research.get === 'function') {
      try {
        const session = research.get(params.sessionId);
        if (session && typeof session.then !== 'function') {
          const extra = arr(session.evidence);
          if (extra.length) {
            const merged = resolveEvidence(store, { ...params, evidence: extra });
            info.ids.push(...merged.ids.filter((id) => !info.ids.includes(id)));
            for (const [id, record] of merged.records) info.records.set(id, record);
          }
        }
      } catch (err) {
        say(`research lookup failed: ${err && err.message}`);
      }
    }

    const bibliography = bibliographyOf(info, renderModule);
    const built = buildSections(params, info, bibliography, renderModule);
    const title = text(params.title) || 'Intelligence report';
    const payload = {
      version: 1,
      title,
      question: text(params.question || params.objective),
      generatedAt: nowIso(),
      sections: built.sections,
      bibliography,
      comparisonTables: built.comparisonTables,
      charts: built.charts,
      evidence: info.ids.slice(),
      evidenceRecords: info.ids.map((id) => info.records.get(id)).filter(Boolean),
      unresolved: info.unresolved.slice(),
      // Generation is deterministic local analysis; no provider call is made.
      offline: true
    };
    const report = store.createReport({
      id: params.id,
      projectId: params.projectId || null,
      sessionId: params.sessionId || null,
      title,
      format: EXPORT_FORMATS.MARKDOWN,
      content: markdownFor({ title, payload, content: '' }),
      payload
    });
    return withCommon(report, {
      evidence: info.ids.slice(),
      sections: built.sections,
      bibliography,
      offline: true
    });
  }

  function updateReport(params = {}, patchArg) {
    let id;
    let patch;
    if (typeof params === 'string') {
      id = params;
      patch = isObject(patchArg) ? patchArg : {};
    } else {
      patch = isObject(params) ? params : {};
      id = text(patch.id || patch.reportId);
    }
    if (!id) return fail('reportId is required', 'invalid-params');
    if (aborted(patch.signal)) return fail('Cancelled', FAILURE.CANCELLED);

    const current = store.getReport ? store.getReport(id) : null;
    const previous = (current && isObject(current.payload)) ? current.payload : {};
    const storePatch = {};
    if (patch.title != null) storePatch.title = text(patch.title);
    if (patch.projectId !== undefined) storePatch.projectId = patch.projectId || null;
    if (patch.sessionId !== undefined) storePatch.sessionId = patch.sessionId || null;

    let payloadChanged = false;
    const nextPayload = { ...previous };
    if (patch.sections !== undefined) { nextPayload.sections = arr(patch.sections); payloadChanged = true; }
    if (patch.bibliography !== undefined) { nextPayload.bibliography = arr(patch.bibliography); payloadChanged = true; }
    if (patch.charts !== undefined) { nextPayload.charts = arr(patch.charts); payloadChanged = true; }
    if (patch.comparisonTables !== undefined) { nextPayload.comparisonTables = arr(patch.comparisonTables); payloadChanged = true; }
    if (patch.evidence !== undefined) {
      nextPayload.evidence = arr(patch.evidence).map(idOf).filter(Boolean);
      payloadChanged = true;
    }
    if (patch.question !== undefined) { nextPayload.question = text(patch.question); payloadChanged = true; }
    if (payloadChanged) {
      nextPayload.version = (Number(previous.version) || 1) + 1;
      storePatch.payload = nextPayload;
      if (patch.content == null) {
        storePatch.content = markdownFor({ title: storePatch.title || (current && current.title), payload: nextPayload, content: '' });
      }
    }
    if (patch.content != null) storePatch.content = contentOf(patch.content);

    const report = store.updateReport(id, storePatch);
    if (!report) return fail('Report not found', 'not-found');
    const finalPayload = isObject(report.payload) ? report.payload : {};
    return withCommon(report, {
      evidence: arr(finalPayload.evidence).map(idOf).filter(Boolean),
      sections: arr(finalPayload.sections),
      bibliography: arr(finalPayload.bibliography),
      offline: finalPayload.offline !== false
    });
  }

  function listReports(params = {}) {
    const rows = arr(store.listReports({
      projectId: params.projectId || params.project_id || null,
      limit: params.limit
    }));
    return rows.map((report) => {
      const payload = isObject(report.payload) ? report.payload : {};
      return withCommon(report, {
        evidence: arr(payload.evidence).map(idOf).filter(Boolean),
        sections: arr(payload.sections),
        bibliography: arr(payload.bibliography)
      });
    });
  }

  function getReport(reportId) {
    const report = store.getReport ? store.getReport(String(reportId)) : null;
    if (!report) return null;
    const payload = isObject(report.payload) ? report.payload : {};
    return withCommon(report, {
      evidence: arr(payload.evidence).map(idOf).filter(Boolean),
      sections: arr(payload.sections),
      bibliography: arr(payload.bibliography)
    });
  }

  function exportReport(id, format = EXPORT_FORMATS.MARKDOWN) {
    const report = store.getReport ? store.getReport(String(id)) : null;
    if (!report) return fail('Report not found', 'not-found');
    if (!renderModule || typeof renderModule.render !== 'function') {
      return fail('Exporter unavailable', 'unavailable');
    }
    return renderModule.render(report, format || EXPORT_FORMATS.MARKDOWN);
  }

  /* --------------------------- version history -------------------------- */

  function listVersions(params = {}) {
    const entityType = text(params.entityType || params.type || 'note');
    const entityId = text(params.entityId || params.id || params.noteId || params.reportId);
    if (!entityId) return [];
    if (!store.listVersions) return [];
    return arr(store.listVersions(entityType, entityId)).map((version) => ({
      id: version.id,
      entityType,
      entityId,
      version: version.version,
      content: version.content,
      payload: version.payload == null ? null : version.payload,
      evidence: [],
      createdAt: text(version.createdAt) || nowIso()
    }));
  }

  return {
    createNote, updateNote, listNotes, getNote, linkEvidence,
    createProject, listProjects, getProject,
    createReport, updateReport, listReports, getReport, exportReport,
    listVersions,
    versionHistory: listVersions,
    NOTE_TYPES,
    REPORT_SECTION_ORDER
  };
}

module.exports = { createNotebook, NOTE_TYPES };
