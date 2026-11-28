'use strict';

/**
 * Evidence extraction for the unified knowledge graph (INTERFACE.md §6).
 *
 * THE RULE: an edge is a claim, and a claim needs a named source. Every helper
 * here returns records that carry the EXACT field path the value came from
 * (`raw.authors[0].name`, `raw.concepts[2]`, `references[1]`, ...). The builder
 * refuses any edge whose evidence string is empty, so a connector that omits a
 * field simply produces fewer edges — never an invented relationship.
 *
 * All helpers are total functions over hostile input: no throws, no mutation of
 * the source document, no Electron APIs, no dependencies.
 */

/** @param {unknown} v @returns {boolean} */
function isObj(v) {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

/** @param {unknown} v @returns {string} */
function clean(v) {
  return typeof v === 'string' ? v.replace(/\s+/g, ' ').trim() : '';
}

/** @param {unknown} v @returns {unknown[]} */
function list(v) {
  if (Array.isArray(v)) return v;
  if (typeof v === 'string' && v) return [v];
  return [];
}

/**
 * Build a human-readable evidence string that NAMES the fields used.
 * Example: `raw.authors[0].name="Ada Lovelace" + authors[0].name="Ada Lovelace" (docs: a,b)`.
 * @param {Array<{path:string, value:unknown}>} fields
 * @param {string} [note]
 * @returns {string}
 */
function makeEvidence(fields, note) {
  const parts = (Array.isArray(fields) ? fields : [])
    .filter((f) => f && typeof f.path === 'string' && f.path)
    .map((f) => `${f.path}=${JSON.stringify(clean(f.value) || String(f.value == null ? '' : f.value))}`);
  if (!parts.length) return '';
  return parts.join(' + ') + (clean(note) ? ` (${clean(note)})` : '');
}

/** @param {unknown} value @returns {boolean} true only for a real evidence string */
function hasEvidence(value) {
  return typeof value === 'string' && value.trim().length > 0;
}

/** Strip a DOI URL prefix and case-fold for identity comparison. */
function normalizeRef(value) {
  const s = clean(value).replace(/^https?:\/\/(?:dx\.)?doi\.org\//i, '').replace(/\s+/g, '');
  return s.toLowerCase();
}

/** Extract a stable external researcher id, if one is actually present. */
function researcherId(entry) {
  if (!isObj(entry)) return '';
  for (const key of ['orcid', 'openalexId', 'wikidataId']) {
    const value = clean(entry[key]);
    if (value) return `${key}:${value}`;
  }
  if (isObj(entry.identifiers)) {
    for (const key of ['orcid', 'openalexId', 'wikidataId']) {
      const value = clean(entry.identifiers[key]);
      if (value) return `${key}:${value}`;
    }
  }
  return '';
}

const CONCEPT_ENTITY_TYPES = new Set(['topic', 'technology', 'discipline', 'concept']);
const CONCEPT_RAW_FIELDS = ['concepts', 'topics', 'keywords', 'subjects', 'categories', 'tags'];

/**
 * Concepts/topics/technologies/disciplines stated on a document.
 * @param {object} doc
 * @returns {Array<{name:string,path:string,kind:string,value:unknown}>}
 */
function extractConcepts(doc) {
  const out = [];
  const seen = new Set();
  const d = isObj(doc) ? doc : {};
  const raw = isObj(d.raw) ? d.raw : {};

  const add = (value, path, kind) => {
    const name = clean(value && typeof value === 'object'
      ? (value.name || value.label || value.title || value.term)
      : value);
    if (!name || name.length > 160) return;
    const key = `${kind}\u0000${name.toLowerCase()}`;
    if (seen.has(key)) return;
    seen.add(key);
    out.push({ name, path, kind, value });
  };

  (Array.isArray(d.entities) ? d.entities : []).forEach((e, i) => {
    if (isObj(e) && CONCEPT_ENTITY_TYPES.has(e.type)) add(e.name, `entities[${i}].name`, e.type === 'concept' ? 'topic' : e.type);
  });
  for (const field of CONCEPT_RAW_FIELDS) {
    list(raw[field]).forEach((item, i) => add(item, `raw.${field}[${i}]`, 'topic'));
  }
  for (const field of ['keywords', 'subjects']) {
    list(d[field]).forEach((item, i) => add(item, `${field}[${i}]`, 'topic'));
  }
  return out;
}

/**
 * Authors from the canonical field and from raw.authors.
 * @param {object} doc
 * @returns {Array<{name:string,path:string,orcid:string,affiliation:string,externalId:string}>}
 */
function extractAuthors(doc) {
  const out = [];
  const seen = new Set();
  const d = isObj(doc) ? doc : {};
  const raw = isObj(d.raw) ? d.raw : {};

  const add = (entry, path) => {
    const value = typeof entry === 'string' ? { name: entry } : entry;
    if (!isObj(value)) return;
    const name = clean(value.name || value.display_name || value.displayName);
    if (!name || name.length > 120) return;
    const key = name.toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    out.push({
      name,
      path,
      orcid: clean(value.orcid),
      affiliation: clean(value.affiliation),
      externalId: researcherId(value)
    });
  };

  (Array.isArray(d.authors) ? d.authors : []).forEach((a, i) => add(a, `authors[${i}].name`));
  (Array.isArray(raw.authors) ? raw.authors : []).forEach((a, i) => add(a, `raw.authors[${i}].name`));
  (Array.isArray(d.entities) ? d.entities : []).forEach((e, i) => {
    if (isObj(e) && (e.type === 'author' || e.type === 'researcher')) add(e, `entities[${i}].name`);
  });
  return out;
}

/** Institutions from entities, raw.institutions and author affiliations. */
function extractInstitutions(doc) {
  const out = [];
  const seen = new Set();
  const d = isObj(doc) ? doc : {};
  const raw = isObj(d.raw) ? d.raw : {};
  const add = (value, path) => {
    const name = clean(value && typeof value === 'object' ? (value.name || value.label) : value);
    if (!name || name.length > 160) return;
    const key = name.toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    out.push({ name, path });
  };
  (Array.isArray(d.entities) ? d.entities : []).forEach((e, i) => {
    if (isObj(e) && e.type === 'institution') add(e.name, `entities[${i}].name`);
  });
  list(raw.institutions).forEach((v, i) => add(v, `raw.institutions[${i}]`));
  (Array.isArray(d.authors) ? d.authors : []).forEach((a, i) => {
    if (isObj(a) && clean(a.affiliation)) add(a.affiliation, `authors[${i}].affiliation`);
  });
  (Array.isArray(raw.authors) ? raw.authors : []).forEach((a, i) => {
    if (isObj(a) && clean(a.affiliation)) add(a.affiliation, `raw.authors[${i}].affiliation`);
  });
  return out;
}

/** References (DOIs / ids) from the canonical field and raw payload. */
function extractReferences(doc) {
  const out = [];
  const seen = new Set();
  const d = isObj(doc) ? doc : {};
  const raw = isObj(d.raw) ? d.raw : {};
  const add = (value, path) => {
    const ref = clean(value && typeof value === 'object'
      ? (value.doi || value.id || value.targetId || value.arxivId)
      : value);
    if (!ref) return;
    const key = normalizeRef(ref);
    if (!key || seen.has(key)) return;
    seen.add(key);
    out.push({ ref, key, path });
  };
  (Array.isArray(d.references) ? d.references : []).forEach((r, i) => add(r, `references[${i}]`));
  for (const field of ['references', 'citedReferences', 'citations']) {
    list(raw[field]).forEach((r, i) => add(r, `raw.${field}[${i}]`));
  }
  return out;
}

/** Publication venue, stated in the raw payload. Never inferred from connector id. */
function extractVenue(doc) {
  const d = isObj(doc) ? doc : {};
  const raw = isObj(d.raw) ? d.raw : {};
  for (const field of ['venue', 'journal', 'journalName', 'journal_name', 'container_title', 'containerTitle', 'series', 'publisher']) {
    const value = raw[field];
    const name = clean(value && typeof value === 'object' ? (value.name || value.title || value.label) : value);
    if (name) return { name, path: `raw.${field}` };
  }
  return null;
}

/** Collections/folders stated in the raw payload. */
function extractCollections(doc) {
  const out = [];
  const seen = new Set();
  const raw = isObj(doc) && isObj(doc.raw) ? doc.raw : {};
  for (const field of ['collection', 'collections', 'folder', 'folders', 'shelf', 'project', 'library']) {
    list(raw[field]).forEach((value, i) => {
      const name = clean(value && typeof value === 'object' ? (value.name || value.title || value.label || value.id) : value);
      if (!name) return;
      const key = name.toLowerCase();
      if (seen.has(key)) return;
      seen.add(key);
      out.push({ name, path: Array.isArray(raw[field]) ? `raw.${field}[${i}]` : `raw.${field}` });
    });
  }
  return out;
}

/**
 * Declared relations (INTERFACE.md §1) with their evidence field path.
 * A relation without an evidence string is returned with an empty evidence
 * field; the builder drops the resulting edge rather than inventing one.
 */
function extractRelations(doc) {
  const out = [];
  const d = isObj(doc) ? doc : {};
  (Array.isArray(d.relations) ? d.relations : []).forEach((r, i) => {
    if (!isObj(r) || !clean(r.targetId) || !clean(r.type)) return;
    out.push({
      type: clean(r.type),
      targetId: clean(r.targetId),
      evidence: clean(r.evidence),
      path: `relations[${i}].evidence`
    });
  });
  return out;
}

/**
 * DOI co-citation: pairs of documents that cite the same reference. Each pair
 * carries the field path from BOTH documents. These are candidate edges derived
 * from stated references, not guesses about subject matter.
 * @param {Array<{id:string, references:Array<{key:string,path:string}>}>} records
 */
function extractCoCitations(records, opts) {
  const maxPairs = Number.isFinite(opts && opts.maxPairs) ? Math.max(1, opts.maxPairs) : 20000;
  const byRef = new Map();
  for (const rec of records) {
    for (const ref of rec.references) {
      if (!byRef.has(ref.key)) byRef.set(ref.key, []);
      byRef.get(ref.key).push({ id: rec.id, path: ref.path, ref: ref.ref });
    }
  }
  const pairs = [];
  const seen = new Set();
  for (const entries of byRef.values()) {
    for (let i = 0; i < entries.length && pairs.length < maxPairs; i += 1) {
      for (let j = i + 1; j < entries.length && pairs.length < maxPairs; j += 1) {
        const a = entries[i];
        const b = entries[j];
        if (a.id === b.id) continue;
        const key = [a.id, b.id].sort().join('\u0000');
        if (seen.has(key)) continue;
        seen.add(key);
        pairs.push({
          a: a.id,
          b: b.id,
          reference: a.ref,
          fields: [{ path: a.path, value: a.ref }, { path: b.path, value: b.ref }]
        });
      }
    }
  }
  return pairs;
}

/**
 * Literal mentions of a term inside document text. Used only to ADD evidence to
 * an already-declared concept — never to create a concept from free text.
 */
function extractTextMentions(doc, terms) {
  const d = isObj(doc) ? doc : {};
  const fields = [];
  for (const field of ['abstract', 'description']) {
    const text = clean(d[field]);
    if (!text) continue;
    for (const term of terms) {
      const name = clean(term);
      if (name && text.toLowerCase().includes(name.toLowerCase())) {
        fields.push({ path: field, value: name });
      }
    }
  }
  return fields;
}

module.exports = {
  isObj,
  clean,
  list,
  makeEvidence,
  hasEvidence,
  normalizeRef,
  researcherId,
  extractConcepts,
  extractAuthors,
  extractInstitutions,
  extractReferences,
  extractVenue,
  extractCollections,
  extractRelations,
  extractCoCitations,
  extractTextMentions
};
