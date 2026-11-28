'use strict';

/* ============================================================================
   Batch 6 — Ideas engine (Feature 53).

   The idea incubator is an ORCHESTRATION LAYER over `pkStore.ideas` (which owns
   the single shared SQLite handle). This file deliberately:

     - opens no database and creates no second store (CONTRACT.md §0 rule 2);
     - writes only `pk_ideas` / `pk_idea_links`, through `ctx.store.ideas`;
     - validates every caller payload with `require('../validation').validate`
       before it reaches the store;
     - accepts the friendly capture vocabulary (relatedConcepts,
       supportingEvidence, potentialApplications, ...) and maps it onto the
       canonical column names the schema and validator actually use;
     - never throws across IPC: every public method returns
       `{ ok:true, ... }` or `{ ok:false, code, message }` (§0 rule 8);
     - treats AI output as UNVERIFIED suggestions: `suggest` writes only links
       with origin 'ai' plus evidence, never edits an idea's title, description
       or any other user field, and never overwrites an existing link (§0 rule 9).

   A `sourceLink` is a REFERENCE (book:/concept:/note:/paper:/url/manual label),
   never a copy of a document passage. relatedConcepts have no dedicated column
   in the additive schema, so they are normalised to canonical `concept:<slug>`
   references and stored in `source_links`; they are projected back out on read.
   ========================================================================== */

/* ------------------------------------------------------------------- imports */

function optionalRequire(id) {
  try {
    return require(id);
  } catch (_) {
    return null;
  }
}

const validation = optionalRequire('../validation') || {};
const validate = typeof validation.validate === 'function' ? validation.validate : null;

function ctxContracts(ctx) {
  if (ctx && ctx.contracts && typeof ctx.contracts === 'object') return ctx.contracts;
  return optionalRequire('../contracts') || {};
}

/* ----------------------------------------------------------- fallback vocab */

const FALLBACK_STATUSES = ['captured', 'exploring', 'researching', 'validating', 'developing', 'on-hold', 'completed', 'archived'];
const FALLBACK_PRIORITIES = ['low', 'medium', 'high'];
const FALLBACK_ORIGINS = ['library', 'catalogue', 'metadata', 'extracted', 'user', 'citation', 'ai', 'reading', 'taxonomy', 'derived', 'research-lab'];
const FALLBACK_KINDS = ['explains', 'depends-on', 'contradicts', 'extends', 'cites', 'applies-to', 'similar-to', 'derived-from', 'discovered-through', 'related-to'];
const FALLBACK_CAVEAT = 'AI suggestions are unverified proposals, not verified facts.';

/* ------------------------------------------------------------------ helpers */

function isObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value) && !(value instanceof Date);
}

function pick(input, names, fallback) {
  if (isObject(input)) {
    for (const name of names) {
      if (Object.prototype.hasOwnProperty.call(input, name) && input[name] !== undefined && input[name] !== null) {
        return input[name];
      }
    }
  }
  return fallback;
}

function enumList(value, fallback) {
  if (!Array.isArray(value) || !value.length) return fallback;
  const out = value.map((item) => (item && typeof item === 'object' && typeof item.id === 'string' ? item.id : item))
    .filter((item) => typeof item === 'string' && item.length > 0);
  return out.length ? out : fallback;
}

function oneOfCi(value, allowed, fallback) {
  if (value === undefined || value === null) return fallback;
  const text = String(value).trim().toLowerCase();
  for (const item of allowed) {
    if (String(item) === text) return item;
  }
  return fallback;
}

function asText(value) {
  if (value === undefined || value === null) return '';
  if (typeof value === 'string') return value;
  if (Array.isArray(value)) return value.map(asText).filter(Boolean).join('\n');
  if (isObject(value)) {
    try { return JSON.stringify(value); } catch (_) { return ''; }
  }
  return String(value);
}

/** Any stored list column may be an array or a JSON string; never throw. */
function parseList(value) {
  if (Array.isArray(value)) return value;
  if (typeof value !== 'string' || !value.trim()) return [];
  try {
    const parsed = JSON.parse(value);
    return Array.isArray(parsed) ? parsed : [value];
  } catch (_) {
    return [value];
  }
}

function dedupe(values) {
  const seen = new Set();
  const out = [];
  for (const value of values) {
    const text = String(value == null ? '' : value).trim();
    if (!text || seen.has(text)) continue;
    seen.add(text);
    out.push(text);
  }
  return out;
}

function foldText(value, C) {
  if (C && typeof C.fold === 'function') {
    try {
      const folded = C.fold(value);
      if (typeof folded === 'string') return folded;
    } catch (_) { /* fall through */ }
  }
  return String(value == null ? '' : value).toLowerCase().trim();
}

function slug(value, C) {
  if (C && typeof C.slugify === 'function') {
    try {
      const result = C.slugify(value);
      if (typeof result === 'string' && result) return result;
    } catch (_) { /* fall through */ }
  }
  return String(value == null ? '' : value).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 80);
}

const CANONICAL_REF_PREFIX = /^(?:pk:[a-z][a-z0-9_-]*:|book:|paper:|concept:|author:|topic:|subtopic:|subject:|collection:|note:|highlight:|venue:|https?:\/\/)/i;

/** Reduce a reference-bearing value to bounded strings; never copy content. */
function referenceStrings(value) {
  const items = Array.isArray(value) ? value : parseList(value);
  return items.map((item) => {
    if (typeof item === 'string') return item.trim();
    if (isObject(item)) {
      const ref = pick(item, ['ref', 'id', 'url', 'source', 'nodeId', 'node_id', 'value']);
      return ref === undefined ? '' : asText(ref).trim();
    }
    return asText(item).trim();
  }).filter(Boolean);
}

/** relatedConcepts are references, normalised to canonical concept node keys. */
function conceptRefs(value, C) {
  return referenceStrings(value).map((ref) => (CANONICAL_REF_PREFIX.test(ref) ? ref : `concept:${slug(ref, C)}`))
    .filter((ref) => !ref.endsWith('concept:'));
}

function conceptRefsFromLinks(links) {
  return referenceStrings(links).filter((ref) => /^concept:/i.test(ref));
}

function cleanId(value) {
  if (typeof validation.cleanId === 'function') {
    const cleaned = validation.cleanId(value);
    return cleaned === null || cleaned === undefined ? null : String(cleaned);
  }
  if (value === undefined || value === null) return null;
  const text = String(value).trim();
  return text && text.length <= 200 && /^[A-Za-z0-9][A-Za-z0-9._:/-]*$/.test(text) ? text : null;
}

function bounded(value, fallback, ceiling) {
  const number = Number(value);
  if (!Number.isFinite(number) || number <= 0) return fallback;
  return Math.min(ceiling, Math.max(1, Math.floor(number)));
}

function clamp01(value, fallback) {
  const number = Number(value);
  if (!Number.isFinite(number)) return fallback;
  return Math.min(1, Math.max(0, number));
}

function tagTerms(value, C) {
  let items;
  if (Array.isArray(value)) items = value;
  else if (typeof value === 'string') items = value.split(/[,;|]/);
  else items = parseList(value);
  return dedupe(items.map((item) => foldText(item, C)));
}

function stringArray(value) {
  const items = referenceStrings(value);
  return items.length ? items : [];
}

/* ------------------------------------------------------------ engine factory */

/**
 * @param {object} ctx - { store, contracts, settings, log, emit, services }
 * @returns {{list,get,save,remove,connect,suggest}}
 */
function createIdeasEngine(ctx) {
  const context = isObject(ctx) ? ctx : {};
  const C = ctxContracts(context);
  const store = context.store;

  const STATUSES = enumList(C.IDEA_STATUSES, FALLBACK_STATUSES);
  const PRIORITIES = enumList(C.IDEA_PRIORITIES, FALLBACK_PRIORITIES);
  const ORIGINS = enumList(C.ORIGINS, FALLBACK_ORIGINS);
  const KINDS = enumList(C.RELATIONSHIP_KINDS, FALLBACK_KINDS);

  const LIMITS = isObject(C.LIMITS) ? C.LIMITS : {};
  const DEFAULTS = isObject(C.DEFAULTS) ? C.DEFAULTS : {};
  const SCAN_CAP = bounded(LIMITS.ideas, 10000, 10000);
  const DEFAULT_LIMIT = bounded(DEFAULTS.listLimit, 50, 200);
  const MAX_LIMIT = bounded(LIMITS.listItems, 200, 1000);
  const SUGGEST_CAP = bounded(LIMITS.recommendations, 40, 100);
  const LINK_CAP = bounded(LIMITS.linksPerIdea, 100, 200);

  function ok(data, extra) {
    if (C && typeof C.ok === 'function') {
      try { return C.ok(data, extra); } catch (_) { /* fall through */ }
    }
    return Object.assign({}, isObject(data) ? data : {}, isObject(extra) ? extra : {}, { ok: true });
  }

  function fail(code, message, extra) {
    if (C && typeof C.fail === 'function') {
      try { return C.fail(message, code, extra); } catch (_) { /* fall through */ }
    }
    return Object.assign({}, isObject(extra) ? extra : {}, { ok: false, code, message });
  }

  function caveat() {
    const base = C.CAVEATS && typeof C.CAVEATS.connection === 'string' ? C.CAVEATS.connection : FALLBACK_CAVEAT;
    return base + ' AI suggestions here are unverified proposals, not facts; confirm or dismiss each one. Your idea text and other user fields are never changed by a suggestion.';
  }

  function notify(type, payload) {
    if (typeof context.emit !== 'function') return;
    try { context.emit('pk:event', Object.assign({ type }, payload || {})); } catch (_) { /* broadcast is best-effort */ }
  }

  function logger(message) {
    if (typeof context.log !== 'function') return;
    try { context.log(message); } catch (_) { /* logging is best-effort */ }
  }

  /** No exception may cross the engine boundary (§0 rule 8). */
  function guard(method, fn) {
    return function guarded(params) {
      try {
        const input = isObject(params) ? params : {};
        const result = fn(input);
        if (result && typeof result === 'object' && typeof result.ok === 'boolean') return result;
        return ok({ data: result === undefined ? null : result });
      } catch (error) {
        logger(`[pk:ideas] ${method} failed: ${error && error.message ? error.message : String(error)}`);
        return fail('INTERNAL_ERROR', error && error.message ? String(error.message) : `${method} failed`);
      }
    };
  }

  function requireStore() {
    if (!store || !isObject(store.ideas)) {
      return fail('STORE_UNAVAILABLE', 'The personal knowledge store is not available.');
    }
    return null;
  }

  function normaliseKind(value) {
    const text = String(value === undefined || value === null ? '' : value).trim().toLowerCase();
    if (!text) return 'related-to';
    const known = KINDS.find((kind) => String(kind).toLowerCase() === text);
    return known || text.slice(0, 64);
  }

  /** Accept the friendly capture vocabulary and map it to canonical columns. */
  function canonicalPayload(input, existing) {
    const base = isObject(existing) ? existing : {};
    const out = {};

    const id = pick(input, ['id', 'ideaId']);
    if (id !== undefined) out.id = id;

    out.title = pick(input, ['title'], base.title);
    out.description = pick(input, ['description'], base.description);
    out.tags = pick(input, ['tags'], base.tags);

    const evidence = pick(input, ['supportingEvidence', 'evidence'], base.evidence);
    out.evidence = asText(evidence); // validator declares `evidence` as text

    const links = pick(input, ['sourceLinks', 'source_links'], base.source_links);
    const related = pick(input, ['relatedConcepts', 'related_concepts']);
    out.source_links = dedupe([
      ...stringArray(links),
      ...(related === undefined ? [] : conceptRefs(related, C))
    ]);

    out.applications = stringArray(pick(input, ['potentialApplications', 'applications'], base.applications));
    out.next_steps = stringArray(pick(input, ['nextSteps', 'next_steps'], base.next_steps));

    out.status = pick(input, ['status'], base.status);
    out.priority = pick(input, ['priority'], base.priority);
    out.origin = pick(input, ['origin'], base.origin);
    out.book_id = pick(input, ['bookId', 'book_id'], base.book_id);
    out.node_ref = pick(input, ['nodeRef', 'node_ref'], base.node_ref);
    if (base.created_at !== undefined) out.created_at = base.created_at;

    // Drop keys that are not canonical idea columns before validation runs.
    const columns = ['id', 'title', 'description', 'tags', 'status', 'priority', 'evidence',
      'source_links', 'applications', 'next_steps', 'origin', 'book_id', 'node_ref', 'created_at'];
    const filtered = {};
    for (const key of columns) if (Object.prototype.hasOwnProperty.call(out, key)) filtered[key] = out[key];
    return filtered;
  }

  /* --------------------------------------------------------------- methods */

  const list = guard('list', (input) => {
    const unavailable = requireStore();
    if (unavailable) return unavailable;

    const statusRaw = pick(input, ['status']);
    const status = statusRaw === undefined ? null : oneOfCi(String(statusRaw).trim(), STATUSES, null);
    if (statusRaw !== undefined && status === null) {
      return fail('INVALID_STATUS', `Unknown idea status: ${asText(statusRaw)}`);
    }

    const wantedTags = tagTerms(pick(input, ['tags']), C);
    const tagMode = String(pick(input, ['tagMode'], 'any')).toLowerCase() === 'all' ? 'all' : 'any';
    const query = foldText(pick(input, ['query', 'q'], ''), C);
    const limit = bounded(pick(input, ['limit']), DEFAULT_LIMIT, MAX_LIMIT);
    const offset = Math.max(0, Math.floor(Number(pick(input, ['offset'], 0)) || 0));

    const options = { order: 'created_at DESC', limit: SCAN_CAP };
    if (status) options.where = { status };

    const rows = store.ideas.list(options);
    if (!Array.isArray(rows)) {
      return rows && rows.ok === false ? rows : fail('STORE_ERROR', 'Ideas could not be listed.');
    }

    const matched = [];
    for (const row of rows) {
      if (!isObject(row)) continue;
      if (wantedTags.length) {
        const have = tagTerms(row.tags, C);
        const hit = tagMode === 'all'
          ? wantedTags.every((tag) => have.indexOf(tag) !== -1)
          : wantedTags.some((tag) => have.indexOf(tag) !== -1);
        if (!hit) continue;
      }
      if (query) {
        const haystack = [row.title, row.description]
          .concat(parseList(row.tags), parseList(row.applications), parseList(row.next_steps))
          .map((part) => foldText(part, C)).join(' ');
        if (haystack.indexOf(query) === -1) continue;
      }
      matched.push(row);
    }

    const total = matched.length;
    const items = matched.slice(offset, offset + limit);
    const truncated = rows.length >= SCAN_CAP || total > offset + items.length;
    return ok({ items, total, truncated });
  });

  const get = guard('get', (input) => {
    const unavailable = requireStore();
    if (unavailable) return unavailable;

    const id = cleanId(pick(input, ['id', 'ideaId']));
    if (!id) return fail('MISSING_ID', 'An idea id is required.');

    const idea = store.ideas.get(id);
    if (!idea || (idea.ok === false && !idea.id)) return fail('NOT_FOUND', `Idea not found: ${id}`);

    const connections = store.ideas.connectionsFor(id);
    const links = Array.isArray(connections) ? connections : [];
    const relatedConcepts = conceptRefsFromLinks(idea.source_links || idea.sourceLinks);

    return ok(Object.assign({}, idea, {
      idea,
      links,
      connections: links,
      relatedConcepts,
      caveat: null
    }));
  });

  const save = guard('save', (input) => {
    const unavailable = requireStore();
    if (unavailable) return unavailable;
    if (!validate) return fail('VALIDATION_UNAVAILABLE', 'main/pk/validation.js is not available.');

    const requestedId = pick(input, ['id', 'ideaId']);
    let existing = null;
    if (requestedId !== undefined) {
      existing = store.ideas.get(cleanId(requestedId) || String(requestedId));
      if (!existing || existing.ok === false) return fail('NOT_FOUND', `Idea not found: ${asText(requestedId)}`);
    }

    const canonical = canonicalPayload(input, existing);
    if (!isObject(canonical) || Object.prototype.hasOwnProperty.call(canonical, 'title') && !asText(canonical.title).trim()) {
      // Let validation produce the canonical MISSING_FIELD error when possible.
      if (canonical.title === undefined) canonical.title = '';
    }

    const checked = validate(canonical, 'idea');
    if (!checked || checked.ok === false) {
      return fail(checked && checked.code ? checked.code : 'VALIDATION_FAILED',
        checked && checked.message ? checked.message : 'The idea could not be validated.');
    }

    const value = isObject(checked.value) ? checked.value : {};
    value.status = oneOfCi(value.status, STATUSES, STATUSES[0]);
    if (value.priority !== undefined) value.priority = oneOfCi(value.priority, PRIORITIES, PRIORITIES[0] || 'medium');
    value.origin = oneOfCi(value.origin, ORIGINS, 'user');

    const saved = store.ideas.save(value);
    if (!saved || saved.ok === false) return saved;

    const row = isObject(saved.idea) ? saved.idea : store.ideas.get(saved.id);
    const relatedConcepts = conceptRefsFromLinks(row && (row.source_links || row.sourceLinks));
    notify('ideas:saved', { id: saved.id });
    return ok({
      id: saved.id,
      idea: row,
      sourceLinks: row && (row.source_links || row.sourceLinks) || [],
      relatedConcepts
    });
  });

  const remove = guard('remove', (input) => {
    const unavailable = requireStore();
    if (unavailable) return unavailable;

    const id = cleanId(pick(input, ['id', 'ideaId']));
    if (!id) return fail('MISSING_ID', 'An idea id is required.');

    const existing = store.ideas.get(id);
    if (!existing || existing.ok === false) return fail('NOT_FOUND', `Idea not found: ${id}`);

    const before = store.ideas.connectionsFor(id);
    const linksRemoved = Array.isArray(before) ? before.length : 0;

    const result = store.ideas.remove(id);
    if (!result || result.ok === false) return result;

    notify('ideas:removed', { id });
    return ok({ id, removed: Number(result.removed) || 0, linksRemoved });
  });

  const connect = guard('connect', (input) => {
    const unavailable = requireStore();
    if (unavailable) return unavailable;

    const fromId = cleanId(pick(input, ['fromId', 'from_id', 'from', 'source']));
    const toId = cleanId(pick(input, ['toId', 'to_id', 'to', 'target']));
    if (!fromId || !toId) return fail('MISSING_IDS', 'An idea link needs fromId and toId.');
    if (fromId === toId) return fail('SELF_LINK', 'An idea cannot be linked to itself.');

    const fromIdea = store.ideas.get(fromId);
    if (!fromIdea || fromIdea.ok === false) return fail('NOT_FOUND', `Idea not found: ${fromId}`);
    if (/^pk:idea:/i.test(toId)) {
      const toIdea = store.ideas.get(toId);
      if (!toIdea || toIdea.ok === false) return fail('NOT_FOUND', `Idea not found: ${toId}`);
    }

    const link = {
      from_id: fromId,
      to_id: toId,
      kind: normaliseKind(pick(input, ['kind', 'relationship'])),
      strength: clamp01(pick(input, ['strength', 'score', 'confidence']), 0.5),
      evidence: pick(input, ['evidence'], []),
      origin: oneOfCi(pick(input, ['origin']), ORIGINS, 'user')
    };

    const result = store.ideas.connect(link);
    if (!result || result.ok === false) return result;

    notify('ideas:connected', { fromId, toId, kind: link.kind });
    return ok(Object.assign({ id: result.id }, link));
  });

  /**
   * AI suggestions are recorded ONLY as `pk_idea_links` rows with origin 'ai'
   * and an evidence string. The source idea row is read but never saved, so a
   * suggestion cannot rewrite the user's title, description or any other field.
   */
  const suggest = guard('suggest', (input) => {
    const unavailable = requireStore();
    if (unavailable) return unavailable;

    const id = cleanId(pick(input, ['id', 'ideaId']));
    if (!id) return fail('MISSING_ID', 'An idea id is required.');

    const idea = store.ideas.get(id);
    if (!idea || idea.ok === false) return fail('NOT_FOUND', `Idea not found: ${id}`);

    const limit = bounded(pick(input, ['limit']), SUGGEST_CAP, LINK_CAP);
    const existingLinks = store.ideas.connectionsFor(id);
    const claimed = new Set();
    if (Array.isArray(existingLinks)) {
      for (const link of existingLinks) {
        claimed.add(`${link.from_id || link.fromId}>${link.to_id || link.toId}|${link.kind}`);
      }
    }

    const proposals = Array.isArray(pick(input, ['suggestions', 'candidates'])) ? pick(input, ['suggestions', 'candidates']) : [];
    const candidates = [];

    // 1. Proposals supplied by a caller (an AI service or the renderer).
    for (const proposal of proposals.slice(0, limit)) {
      if (!isObject(proposal)) continue;
      const toId = cleanId(pick(proposal, ['toId', 'to_id', 'to', 'nodeId', 'node_id', 'target']));
      if (!toId || toId === id) continue;
      const key = `${id}>${toId}|${normaliseKind(pick(proposal, ['kind']))}`;
      if (claimed.has(key)) continue; // never overwrite a user-authored link
      claimed.add(key);
      candidates.push({
        toId,
        kind: normaliseKind(pick(proposal, ['kind'])),
        strength: clamp01(pick(proposal, ['strength', 'score', 'confidence']), 0.5),
        evidence: asText(pick(proposal, ['evidence', 'reason'], 'AI proposal; no source passage was recorded.')),
        reason: asText(pick(proposal, ['reason', 'why'], 'Proposed as a related idea or concept.')),
        origin: 'ai'
      });
      if (candidates.length >= limit) break;
    }

    // 2. Local, deterministic fallback: shared tags are honest evidence.
    if (candidates.length < limit) {
      const others = store.ideas.list({ order: 'created_at DESC', limit: SCAN_CAP });
      const ownTags = tagTerms(idea.tags, C);
      if (Array.isArray(others) && ownTags.length) {
        for (const other of others) {
          if (!isObject(other) || other.id === id) continue;
          const shared = tagTerms(other.tags, C).filter((tag) => ownTags.indexOf(tag) !== -1);
          if (!shared.length) continue;
          const kind = 'related-to';
          const key = `${id}>${other.id}|${kind}`;
          if (claimed.has(key)) continue;
          claimed.add(key);
          candidates.push({
            toId: other.id,
            kind,
            strength: Math.min(1, 0.3 + 0.1 * shared.length),
            evidence: `Shared tag${shared.length === 1 ? '' : 's'}: ${shared.join(', ')} (recorded on both ideas).`,
            reason: `Both ideas are tagged ${shared.join(', ')}.`,
            origin: 'ai'
          });
          if (candidates.length >= limit) break;
        }
      }
    }

    const written = [];
    for (const candidate of candidates) {
      const result = store.ideas.connect({
        from_id: id,
        to_id: candidate.toId,
        kind: candidate.kind,
        strength: candidate.strength,
        evidence: candidate.evidence || 'AI proposal; no source passage was recorded.',
        origin: 'ai'
      });
      if (result && result.ok !== false) {
        written.push(Object.assign({ id: result.id }, candidate, { verified: false }));
      }
    }

    // Research directions are suggestions derived only from recorded refs and
    // tags. They are not persisted and never presented as verified.
    const subjects = dedupe([
      ...conceptRefsFromLinks(idea.source_links || idea.sourceLinks).map((ref) => ref.slice('concept:'.length)),
      ...parseList(idea.tags).map((tag) => asText(tag))
    ]);
    const researchDirections = subjects.slice(0, Math.max(0, limit - written.length)).map((subject) => ({
      subject,
      reason: `Appears in this idea's recorded tags or concept references; worth checking against the library.`,
      evidence: `Recorded on idea ${id}.`,
      verified: false
    }));

    notify('ideas:suggested', { id, count: written.length });
    return ok({
      ideaId: id,
      suggestions: written,
      researchDirections,
      caveat: caveat()
    });
  });

  return { list, get, save, remove, connect, suggest };
}

module.exports = { createIdeasEngine };
