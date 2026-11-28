/* ============================================================================
   Batch 5 / Feature 45 — service composition root.

   Every capability that needs text, search, AI or course/notebook machinery is
   delegated through ctx. This module never constructs an AI, OCR or search
   client of its own. Absent services degrade honestly to
   { ok:false, reason:'service unavailable' }.
   ========================================================================== */
'use strict';

const { fail, asString, clamp } = require('../contract');
const model = require('./model');
const storeModule = require('./store');

const ACTIONS = Object.freeze([
  'highlight', 'underline', 'strikethrough', 'note', 'copy', 'searchLibrary',
  'relatedConcepts', 'similarExplanations', 'explain', 'questions',
  'notebook', 'course', 'flashcard', 'references'
].map((id) => Object.freeze({
  id,
  name: id,
  label: id.replace(/([A-Z])/g, ' $1').replace(/^./, (c) => c.toUpperCase())
})));

/** Resolve the first callable among a list of candidate objects/functions. */
function resolve(candidates, methodNames) {
  for (const candidate of candidates) {
    if (!candidate) continue;
    if (typeof candidate === 'function') return { obj: null, fn: candidate };
    if (typeof candidate === 'object') {
      for (const key of methodNames) {
        if (typeof candidate[key] === 'function') return { obj: candidate, fn: candidate[key] };
      }
    }
  }
  return null;
}

function abort(signal) {
  if (signal && signal.aborted) throw fail('operation cancelled', 'ECANCELLED');
}

/** Call a ctx service, accepting both {ok,data} envelopes and raw returns. */
async function invoke(resolved, args, signal) {
  if (!resolved) return { ok: false, reason: 'service unavailable', result: null };
  abort(signal);
  let out;
  try {
    out = await resolved.fn.apply(resolved.obj, args);
  } catch (err) {
    return { ok: false, reason: String((err && err.message) || err), result: null };
  }
  abort(signal);
  if (out && typeof out === 'object' && Object.prototype.hasOwnProperty.call(out, 'ok')) {
    if (out.ok === false) {
      return { ok: false, reason: String(out.reason || out.message || 'operation failed'), result: out.data == null ? null : out.data };
    }
    return { ok: true, result: out.data === undefined ? out : out.data };
  }
  return { ok: true, result: out == null ? null : out };
}

/** Local, dependency-free tokenizer used only to feed ctx concept services. */
function terms(text) {
  return [...new Set(String(text || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().match(/[\p{L}\p{N}]{2,40}/gu) || [])]
    .filter((t) => !new Set(['the', 'and', 'for', 'with', 'that', 'this', 'from', 'into', 'are', 'was', 'were']).has(t))
    .slice(0, 24);
}

function createService(ctx = {}) {
  const c = ctx && typeof ctx === 'object' ? ctx : {};
  const db = c.db || (c.store && typeof c.store.getDb === 'function' ? c.store.getDb() : null);
  if (!db || typeof db.prepare !== 'function') throw fail('selection-toolbar: a db handle is required', 'EINVAL');
  storeModule.migrate(db);
  const store = storeModule.createStore({ db });
  const log = typeof c.log === 'function' ? c.log : () => {};

  function capture(input, options = {}) {
    abort(options && options.signal);
    const record = model.capture(input);
    store.insert(record);
    return record;
  }

  function list(filters = {}) { return store.list(filters); }
  function get(id) { return store.get(id); }
  function remove(id) { return store.remove(id); }

  function requireSelection(id) {
    const record = store.get(id);
    if (!record) throw fail(`unknown selection: ${id}`, 'ENOENT');
    return record;
  }

  const searchTargets = () => [c.search, c.searchService, c.searchEngine, c.text && c.text.search, c.app && c.app.search];
  const conceptTargets = () => [c.knowledge, c.search, c.searchService, c.concepts, c.ai && c.ai.concepts];
  const aiTargets = () => [c.ai, c.assistant, c.knowledge, c.app && c.app.ai];

  async function searchLibrary(quote, options = {}) {
    const text = model.validQuote(quote);
    const opts = options && typeof options === 'object' ? options : {};
    const resolved = resolve(searchTargets(), ['search', 'query', 'searchLibrary', 'recommend']);
    if (!resolved) return { ok: false, reason: 'service unavailable', query: text, results: [], total: 0 };
    const result = await invoke(resolved, [text, opts.filters || {}, {
      limit: clamp(opts.limit, 1, 500, 20),
      signal: opts.signal || null
    }], opts.signal);
    if (!result.ok) return { ok: false, reason: result.reason, query: text, results: [], total: 0 };
    const payload = result.result && typeof result.result === 'object' ? result.result : {};
    const results = Array.isArray(payload.results) ? payload.results : (Array.isArray(payload) ? payload : []);
    return {
      ok: true,
      query: text,
      results,
      total: Number(payload.total) || results.length,
      source: 'library'
    };
  }

  async function relatedConcepts(captureId, options = {}) {
    const record = requireSelection(captureId);
    const opts = options && typeof options === 'object' ? options : {};
    const resolved = resolve(conceptTargets(), ['expandConcepts', 'conceptsFor', 'relatedConcepts', 'concepts']);
    if (!resolved) return { ok: false, reason: 'service unavailable', selectionId: record.id, concepts: [] };
    const result = await invoke(resolved, [terms(record.quote)], opts.signal);
    if (!result.ok) return { ok: false, reason: result.reason, selectionId: record.id, concepts: [] };
    const raw = result.result;
    let concepts = [];
    if (raw instanceof Map) {
      concepts = [...raw.entries()].map(([term, meta]) => ({ term, weight: Number((meta && meta.weight) || 0), via: (meta && meta.via) || [] }));
    } else if (Array.isArray(raw)) {
      concepts = raw.map((item) => (typeof item === 'string' ? { term: item } : item));
    } else if (raw && typeof raw === 'object' && Array.isArray(raw.concepts)) {
      concepts = raw.concepts;
    }
    concepts.sort((a, b) => (Number(b.weight) || 0) - (Number(a.weight) || 0));
    return { ok: true, selectionId: record.id, concepts: concepts.slice(0, clamp(opts.limit, 1, 100, 12)), source: 'ctx' };
  }

  async function similarExplanations(captureId, options = {}) {
    const record = requireSelection(captureId);
    const opts = options && typeof options === 'object' ? options : {};
    const found = await searchLibrary(record.quote, { limit: clamp(opts.limit, 1, 100, 20) + 1, signal: opts.signal });
    if (!found.ok) return { ok: false, reason: found.reason, selectionId: record.id, results: [] };
    const results = found.results.filter((hit) => {
      const bookId = hit && (hit.bookId != null ? hit.bookId : hit.id);
      return bookId == null || Number(bookId) !== record.source.bookId;
    }).slice(0, clamp(opts.limit, 1, 100, 20));
    return { ok: true, selectionId: record.id, results, source: 'library' };
  }

  function actionRegistry() { return ACTIONS.map((action) => Object.assign({}, action)); }

  async function applyAction(id, action, payload = {}, options = {}) {
    const record = requireSelection(id);
    const name = String(action || '');
    if (!ACTIONS.some((a) => a.id === name)) throw fail(`unknown action: ${name}`, 'EINVAL');
    const data = payload && typeof payload === 'object' ? payload : {};
    const opts = options && typeof options === 'object' ? options : {};
    const signal = opts.signal || data.signal || null;
    abort(signal);

    let outcome;
    if (name === 'copy') {
      outcome = { ok: true, result: { text: record.quote, source: record.source } };
    } else if (name === 'references') {
      outcome = { ok: true, result: { citations: [Object.assign({}, record.source, {
        quote: record.quote,
        confidence: record.confidence,
        source: record.method === 'ocr' ? 'ocr' : 'book'
      })] } };
    } else if (name === 'searchLibrary') {
      const res = await searchLibrary(record.quote, { limit: data.limit, filters: data.filters, signal });
      outcome = res.ok ? { ok: true, result: res } : { ok: false, reason: res.reason, result: res };
    } else if (name === 'relatedConcepts') {
      const res = await relatedConcepts(record.id, { limit: data.limit, signal });
      outcome = res.ok ? { ok: true, result: res } : { ok: false, reason: res.reason, result: res };
    } else if (name === 'similarExplanations') {
      const res = await similarExplanations(record.id, { limit: data.limit, signal });
      outcome = res.ok ? { ok: true, result: res } : { ok: false, reason: res.reason, result: res };
    } else if (name === 'explain' || name === 'questions') {
      const resolved = resolve(aiTargets(), ['ask', 'explain', 'generate', 'run']);
      if (!resolved) outcome = { ok: false, reason: 'service unavailable', result: null };
      else outcome = await invoke(resolved, [{
        scope: 'selection',
        mode: name,
        question: asString(data.question, 'question', 20000) || (name === 'explain' ? `Explain: ${record.quote}` : `Generate questions about: ${record.quote}`),
        selectionRef: { id: record.id, ...record.source, quote: record.quote }
      }], signal);
    } else {
      const resolved = resolve([
        c.annotations, c.annotation, c.knowledge, c.learn, c.notes, c.notebook, c.courses, c.app && c.app.annotations
      ], ['upsert', 'add', 'apply', 'record', 'create']);
      if (!resolved) outcome = { ok: false, reason: 'service unavailable', result: null };
      else outcome = await invoke(resolved, [{
        type: name,
        selectionRef: { id: record.id, ...record.source, quote: record.quote },
        quote: record.quote,
        ...data
      }], signal);
    }

    try { store.recordAction(record.id, name, data, outcome); }
    catch (err) { log(`[selection-toolbar] could not record action ${name}: ${err.message}`); }
    return Object.assign({ ok: outcome.ok, action: name, id: record.id },
      outcome.ok ? { result: outcome.result } : { reason: outcome.reason || 'service unavailable', result: outcome.result });
  }

  return {
    db,
    capture,
    list,
    get,
    remove,
    searchLibrary,
    relatedConcepts,
    similarExplanations,
    actionRegistry,
    applyAction,
    listActions: store.listActions,
    get store() { return store; }
  };
}

module.exports = { createService, ACTIONS, resolve, invoke, terms };
