'use strict';

/**
 * Direct import/download service (INTERFACE.md §9 and §10).
 *
 * Composition root only. Every side effect is injected: HTTP, metadata
 * extraction, thumbnails, indexing and persistence. PDF/EPUB parsing is NEVER
 * reimplemented here — the injected `extract` hook owns it. `legal.js` decides
 * whether a byte may be fetched at all; a refusal always yields a legal link.
 *
 * Injections (all optional except where a step needs them):
 *   store   { findDuplicate?, recordImport?, ... } — best-effort, duck typed
 *   http    { download? | getStream? | fetch? | getBuffer? }
 *   extract { extract? | extractMetadata? | metadata? } + optional .thumbnail
 *   indexer { index? | indexDocument? | addDocument? } + optional .thumbnail
 *   config  { destinationDir, authorizedAccess, authorizedSources, maxBytes,
 *             timeoutMs, retries, backoffMs, fileNameFor, expectedSha256For,
 *             expectedBytesFor, thumbnail, idFor, onEvent, fetchImpl, ... }
 *
 * `ctx`: { signal, onProgress, timeoutMs, destinationDir, fileName, overwrite,
 *          headers, resume, ... }. All hooks are guarded; no hook failure
 * throws across the caller boundary. CommonJS, zero deps, no Electron APIs.
 */

const nodeFs = require('node:fs');
const fsp = require('node:fs/promises');
const nodePath = require('node:path');
const nodeOs = require('node:os');

const { checkLegalAccess, licenseNoteFor, normalizeDoi, safeHttpUrl } = require('./legal');
const verify = require('./verify');

const DEFAULT_MAX_BYTES = 200 * 1024 * 1024;
const DEFAULT_TIMEOUT_MS = 30000;
const RETRYABLE = new Set(['network', 'timeout', 'rate-limited', 'server', 'unavailable', 'http']);

/** @param {unknown} value @returns {boolean} */
function isPlainObject(value) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

/** Number with fallback, clamped to [min, max]. */
function num(value, fallback, min, max) {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, n));
}

/** Full-jitter exponential backoff: retry storms are not acceptable here. */
function backoffDelay(attempt, base, max) {
  const ceiling = Math.min(max, base * (2 ** Math.max(0, attempt - 1)));
  return Math.round(ceiling / 2 + Math.random() * (ceiling / 2));
}

function abortError() {
  const err = new Error('Import was aborted');
  err.name = 'AbortError';
  err.code = 'ABORTED';
  return err;
}

function hookError(err, fallbackCode) {
  if (err && err.name === 'AbortError') return err;
  const out = new Error((err && err.message) || String(err || 'unknown error'));
  out.code = (err && (err.code || err.reason)) || fallbackCode;
  out.status = err && err.status ? err.status : null;
  return out;
}

function sleep(ms, signal) {
  return new Promise((resolve) => {
    if (!Number.isFinite(ms) || ms <= 0) return resolve();
    let done = false;
    const finish = () => { if (!done) { done = true; clearTimeout(timer); if (signal) signal.removeEventListener('abort', finish); resolve(); } };
    const timer = setTimeout(finish, ms);
    if (signal) {
      if (signal.aborted) finish();
      else signal.addEventListener('abort', finish, { once: true });
    }
  });
}

/** Header lookup that works with Headers instances and plain objects. */
function headerValue(headers, name) {
  if (!headers) return null;
  if (typeof headers.get === 'function') {
    try { return headers.get(name); } catch (_) { return null; }
  }
  if (!isPlainObject(headers)) return null;
  const key = Object.keys(headers).find((k) => k.toLowerCase() === name.toLowerCase());
  return key ? headers[key] : null;
}

/** Accept a Node Readable, a Web ReadableStream, or a Response-like object. */
function streamOf(value) {
  if (!value) return null;
  if (typeof value[Symbol.asyncIterator] === 'function') return value;
  if (typeof value.getReader === 'function') {
    const reader = value.getReader();
    return {
      async *[Symbol.asyncIterator]() {
        try {
          for (;;) {
            const { done, value: chunk } = await reader.read();
            if (done) return;
            yield Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
          }
        } finally {
          if (typeof reader.releaseLock === 'function') reader.releaseLock();
        }
      },
      destroy(reason) { if (typeof reader.cancel === 'function') reader.cancel(reason).catch(() => {}); }
    };
  }
  if (value.body) return streamOf(value.body);
  return null;
}

function responseStatus(value) {
  const n = Number((value && (value.statusCode || value.status)) || 0);
  return Number.isFinite(n) && n > 0 ? n : 200;
}

function statusCode(code) {
  if (code === 429) return 'rate-limited';
  if (code === 401 || code === 403) return 'auth';
  if (code >= 500) return 'server';
  return 'http';
}

function safeFilePart(value, fallback) {
  const cleaned = String(value == null ? '' : value)
    .replace(/[^a-zA-Z0-9._-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 80);
  return cleaned || fallback;
}

/** §9 result: the five required keys always exist; extras are additive. */
function makeResult(document, fields) {
  const f = isPlainObject(fields) ? fields : {};
  const out = {
    ok: f.ok !== false,
    document,
    imported: f.imported === true,
    duplicate: f.duplicate === true,
    warnings: Array.isArray(f.warnings) ? f.warnings.slice() : [],
    licenseNote: typeof f.licenseNote === 'string' ? f.licenseNote : ''
  };
  if (f.path) out.path = f.path;
  for (const key of Object.keys(f)) {
    if (!['ok', 'document', 'imported', 'duplicate', 'warnings', 'licenseNote', 'path'].includes(key)) out[key] = f[key];
  }
  return out;
}

function createImportService(options = {}) {
  const o = isPlainObject(options) ? options : {};
  const store = isPlainObject(o.store) ? o.store : {};
  const http = isPlainObject(o.http) ? o.http : {};
  const extract = o.extract;
  const indexer = isPlainObject(o.indexer) ? o.indexer : {};
  const config = isPlainObject(o.config) ? o.config : {};

  const maxBytes = num(config.maxBytes, DEFAULT_MAX_BYTES, 1, 20 * 1024 * 1024 * 1024);
  const timeoutMs = num(config.timeoutMs, DEFAULT_TIMEOUT_MS, 100, 600000);
  const retries = Math.max(1, Math.min(5, Math.round(num(config.retries, 2, 1, 5))));
  const baseBackoff = num(config.backoffMs, 400, 0, 10000);
  const maxBackoff = num(config.maxBackoffMs, 8000, 1, 30000);
  const jobs = new Map();
  const seen = new Map();
  let sequence = 0;

  function emit(type, fields) {
    const hook = typeof config.onEvent === 'function' ? config.onEvent : null;
    if (!hook) return;
    try { hook({ type, at: new Date().toISOString(), ...fields }); } catch (_) { /* telemetry is optional */ }
  }

  function identityFor(doc) {
    if (typeof config.idFor === 'function') {
      try {
        const explicit = config.idFor(doc);
        if (typeof explicit === 'string' && explicit) return explicit;
      } catch (_) { /* fall through */ }
    }
    return typeof doc.id === 'string' && doc.id ? doc.id : `import-${++sequence}`;
  }

  function keysFor(doc) {
    const keys = [];
    const push = (value) => { if (typeof value === 'string' && value && keys.indexOf(value) === -1) keys.push(value); };
    push(doc.fingerprint);
    push(doc.id);
    const doi = normalizeDoi(doc.doi);
    if (doi) push(`doi:${doi}`);
    if (typeof doc.isbn === 'string') {
      const isbn = doc.isbn.replace(/[^0-9Xx]/g, '').toUpperCase();
      if (isbn.length >= 10) push(`isbn:${isbn}`);
    }
    return keys;
  }

  /** Find an already-imported record. Pure sync: safe to call from plan(). */
  function lookupDuplicate(doc, keys, allowAsync) {
    for (const key of keys) {
      const found = seen.get(key);
      if (found) return { record: found, by: 'session' };
    }
    const methods = [
      'findDuplicate', 'findImportDuplicate', 'findImportByFingerprint',
      'findByFingerprint', 'findByDoi', 'findByIsbn', 'findImport'
    ];
    for (const name of methods) {
      if (typeof store[name] !== 'function') continue;
      try {
        const value = store[name]({ document: doc, fingerprint: doc.fingerprint, doi: doc.doi, isbn: doc.isbn, keys });
        if (value && typeof value.then === 'function') {
          if (!allowAsync) continue;
          // Async methods are awaited by findDuplicateAsync below, not here.
          continue;
        }
        if (value) return { record: value, by: name };
      } catch (_) { /* a failing lookup is not a duplicate */ }
    }
    for (const collection of [store.imports, store.records, store.documents]) {
      const items = collection instanceof Map ? Array.from(collection.values())
        : (Array.isArray(collection) ? collection : null);
      if (!items) continue;
      for (const item of items) {
        if (!isPlainObject(item)) continue;
        const candidate = isPlainObject(item.document) ? item.document : item;
        const candidateKeys = keysFor(candidate);
        if (candidateKeys.some((key) => keys.indexOf(key) !== -1)) return { record: item, by: 'store' };
      }
    }
    return null;
  }

  async function findDuplicate(doc, keys) {
    const immediate = lookupDuplicate(doc, keys, true);
    if (immediate) return immediate;
    for (const name of ['findDuplicate', 'findImportDuplicate', 'findImportByFingerprint', 'findByFingerprint', 'findByDoi', 'findByIsbn', 'findImport']) {
      if (typeof store[name] !== 'function') continue;
      try {
        const value = await store[name]({ document: doc, fingerprint: doc.fingerprint, doi: doc.doi, isbn: doc.isbn, keys });
        if (value) return { record: value, by: name };
      } catch (_) { /* ignore */ }
    }
    if (typeof store.listImports === 'function') {
      try {
        const items = await store.listImports();
        if (Array.isArray(items)) {
          for (const item of items) {
            const candidate = isPlainObject(item) && isPlainObject(item.document) ? item.document : item;
            if (isPlainObject(candidate) && keysFor(candidate).some((key) => keys.indexOf(key) !== -1)) {
              return { record: item, by: 'listImports' };
            }
          }
        }
      } catch (_) { /* ignore */ }
    }
    return null;
  }

  function remember(doc, keys, record) {
    for (const key of keys) if (!seen.has(key)) seen.set(key, record);
  }

  async function persist(record, doc, keys) {
    for (const name of ['recordImport', 'saveImport', 'putImport', 'addImport', 'saveDocument']) {
      if (typeof store[name] !== 'function') continue;
      try {
        await store[name](record);
        remember(doc, keys, record);
        return null;
      } catch (err) {
        return `Import could not be saved to the store: ${(err && err.message) || String(err)}`;
      }
    }
    if (!Array.isArray(store.imports)) store.imports = [];
    store.imports.push(record);
    remember(doc, keys, record);
    return null;
  }

  async function indexRecord(record, doc) {
    for (const name of ['index', 'indexDocument', 'addDocument', 'upsert']) {
      if (typeof indexer[name] !== 'function') continue;
      try {
        await (name === 'indexDocument'
          ? indexer[name](doc, record)
          : indexer[name](record));
        return null;
      } catch (err) {
        return `Indexing hook failed: ${(err && err.message) || String(err)}`;
      }
    }
    return 'No indexing hook was injected; the record was saved but not indexed.';
  }

  async function extractMetadata(path, doc, signal) {
    const ctx = { document: doc, path, signal, fileName: nodePath.basename(path) };
    const candidates = [];
    if (isPlainObject(extract)) {
      for (const name of ['extract', 'extractMetadata', 'metadata']) {
        if (typeof extract[name] === 'function') candidates.push([extract[name], name]);
      }
    } else if (typeof extract === 'function') {
      candidates.push([extract, 'extract']);
    }
    for (const [fn, name] of candidates) {
      try {
        const value = await fn(path, ctx);
        if (isPlainObject(value)) return { metadata: value, warning: null, extractor: name };
      } catch (err) {
        return { metadata: {}, warning: `Metadata extractor ${name} failed: ${(err && err.message) || String(err)}`, extractor: name };
      }
    }
    return { metadata: {}, warning: 'No injected extractor returned metadata; existing PDF/EPUB extractors were not reimplemented.', extractor: null };
  }

  async function makeCover(doc, metadata, path, signal) {
    let cover = doc.thumbnailUrl
      || metadata.cover || metadata.coverUrl || metadata.thumbnail || metadata.thumbnailUrl
      || null;
    const hook = config.thumbnail
      || (isPlainObject(extract) ? extract.thumbnail : null)
      || (isPlainObject(indexer) ? indexer.thumbnail : null);
    if (typeof hook !== 'function') return { cover, warning: null };
    try {
      const value = await hook({ document: doc, path, metadata, cover, signal });
      const url = typeof value === 'string' ? value
        : (isPlainObject(value) ? (value.url || value.path || value.cover || null) : null);
      if (typeof url === 'string' && url) cover = url;
      return { cover, warning: null };
    } catch (err) {
      return { cover, warning: `Thumbnail hook failed: ${(err && err.message) || String(err)}` };
    }
  }

  function targetFor(doc, documentId, context) {
    const dir = typeof context.destinationDir === 'string' && context.destinationDir
      ? context.destinationDir
      : (typeof config.destinationDir === 'string' && config.destinationDir
        ? config.destinationDir
        : nodePath.join(nodeOs.tmpdir(), 'flipbook-discovery-imports'));
    let base = null;
    if (typeof config.fileNameFor === 'function') {
      try { base = config.fileNameFor(doc); } catch (_) { /* fall through */ }
    }
    if (typeof base !== 'string' || !base) base = nodePath.basename(String(doc.title || documentId || 'import'));
    const formats = Array.isArray(doc.fileFormats) ? doc.fileFormats : [];
    const rawExt = typeof formats[0] === 'string' ? formats[0] : 'pdf';
    const ext = /^[a-z0-9]{1,8}$/i.test(rawExt) ? rawExt.toLowerCase() : 'pdf';
    const fileName = context.fileName
      ? safeFilePart(context.fileName, 'import')
      : `${safeFilePart(documentId, 'import')}-${safeFilePart(base, 'document')}.${ext}`;
    const dest = nodePath.resolve(dir, fileName.endsWith(`.${ext}`) ? fileName : `${fileName}.${ext}`);
    return { dest, part: verify.partPathFor(dest) };
  }

  function combineSignal(context, state, timeout) {
    const controller = new AbortController();
    const external = context.signal;
    const onExternal = () => controller.abort(abortError());
    if (external) {
      if (external.aborted) onExternal();
      else external.addEventListener('abort', onExternal, { once: true });
    }
    const timer = timeout > 0 ? setTimeout(() => controller.abort(Object.assign(new Error('Download timed out'), { code: 'timeout' })), timeout) : null;
    state.controller = controller;
    state.cleanup = () => {
      if (timer) clearTimeout(timer);
      if (external) {
        try { external.removeEventListener('abort', onExternal); } catch (_) { /* ignore */ }
      }
    };
    return controller.signal;
  }

  function report(state, context, patch) {
    Object.assign(state, patch, { updatedAt: new Date().toISOString() });
    const progress = typeof context.onProgress === 'function' ? context.onProgress : null;
    if (progress) {
      try {
        progress({
          id: state.id, phase: state.phase, bytes: state.bytes, total: state.total,
          imported: state.imported, cancelled: state.cancelled, reason: state.reason || null
        });
      } catch (_) { /* progress must never break an import */ }
    }
    emit('import-progress', { id: state.id, phase: state.phase, bytes: state.bytes, total: state.total });
  }

  /** Write a streamed body to the .part file; returns bytes written. */
  async function writeBody(body, partPath, opts) {
    const { append, signal, max: ceiling, onChunk, headers } = opts;
    const chunks = streamOf(body);
    if (!chunks) throw hookError(new Error('The injected HTTP client returned no readable body'), 'invalid-response');
    if (chunks.destroy) {
      signal.addEventListener('abort', () => chunks.destroy(abortError()), { once: true });
    }
    const handle = await fsp.open(partPath, append ? 'a' : 'w');
    let count = 0;
    try {
      for await (const chunk of chunks) {
        if (signal.aborted) throw abortError();
        const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
        count += bytes.length;
        if (count > ceiling) {
          const err = new Error(`Download exceeded the ${ceiling}-byte ceiling`);
          err.code = 'too-large';
          throw err;
        }
        await handle.write(bytes);
        onChunk(count);
      }
    } finally {
      await handle.close().catch(() => {});
    }
    return count;
  }

  /**
   * Retrieve bytes through the injected HTTP hook, resuming a .part file when
   * the server honours Range. Returns {bytes, resumed, via}.
   */
  async function download(url, opts) {
    const { partPath, appendStart, signal, headers, timeout, onChunk, doc } = opts;
    const rangeHeaders = appendStart > 0 ? { ...headers, Range: `bytes=${appendStart}-` } : { ...headers };
    const request = { url, signal, timeoutMs: timeout, headers: rangeHeaders, resumeFrom: appendStart };

    if (typeof http.download === 'function') {
      const target = { ...request, dest: partPath, destPath: partPath, path: partPath, filePath: partPath, onProgress: ({ bytes }) => onChunk(Number(bytes) || 0) };
      const result = typeof http.download.length === 0
        ? await http.download(target)
        : await http.download(url, target);
      const bytes = isPlainObject(result) && Number(result.bytes) > 0
        ? Number(result.bytes)
        : (await fsp.stat(partPath)).size;
      return { bytes, resumed: appendStart > 0, via: 'http.download' };
    }

    if (typeof http.getStream === 'function') {
      const res = await http.getStream(url, request);
      const code = responseStatus(res);
      const stream = streamOf(res);
      if (!stream) throw hookError(new Error('getStream returned no body'), 'invalid-response');
      let append = appendStart > 0;
      if (code !== 200 && code !== 206) throw Object.assign(new Error(`HTTP ${code}`), { code: statusCode(code), status: code });
      if (append && code !== 206) {
        append = false;
        await fsp.truncate(partPath, 0);
        onChunk(0);
      }
      const bytes = await writeBody(stream, partPath, {
        append, signal, max: maxBytes, onChunk, headers: rangeHeaders
      });
      return { bytes, resumed: append, via: 'http.getStream' };
    }

    const fetchImpl = typeof config.fetchImpl === 'function' ? config.fetchImpl
      : (typeof http.fetch === 'function' ? http.fetch
        : (typeof globalThis.fetch === 'function' ? globalThis.fetch.bind(globalThis) : null));
    if (fetchImpl) {
      const res = await fetchImpl(url, { ...request, method: 'GET' });
      const code = Number(res.status) || 200;
      if (!res.ok && code !== 200 && code !== 206) throw Object.assign(new Error(`HTTP ${code}`), { code: statusCode(code), status: code });
      let append = appendStart > 0;
      if (append && code !== 206) {
        append = false;
        await fsp.truncate(partPath, 0);
        onChunk(0);
      }
      const total = Number(headerValue(res.headers, 'content-length')) || null;
      if (total) opts.onTotal(total);
      const bytes = await writeBody(streamOf(res), partPath, {
        append, signal, max: maxBytes, onChunk, headers: rangeHeaders
      });
      return { bytes, resumed: append, via: 'fetch' };
    }

    if (typeof http.getBuffer === 'function') {
      const buffer = await http.getBuffer(url, request);
      const bytes = Buffer.isBuffer(buffer) ? buffer : Buffer.from(buffer || []);
      if (bytes.length > maxBytes) throw Object.assign(new Error('Download exceeded the byte ceiling'), { code: 'too-large' });
      await fsp.writeFile(partPath, bytes);
      onChunk(bytes.length);
      return { bytes: bytes.length, resumed: false, via: 'http.getBuffer' };
    }
    throw hookError(new Error('No injected HTTP download hook was provided'), 'no-download-hook');
  }

  function stateFor(id) {
    const state = {
      id, phase: 'queued', bytes: 0, total: null, startedAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(), cancelled: false, imported: false,
      error: null, reason: null, path: null, controller: null, cleanup: null
    };
    jobs.set(id, state);
    return state;
  }

  /** Public: describe what WOULD happen. No I/O, no download, no writes. */
  function plan(document) {
    const doc = isPlainObject(document) ? document : {};
    const id = identityFor(doc);
    const keys = keysFor(doc);
    const duplicate = lookupDuplicate(doc, keys, false);
    const legal = checkLegalAccess(doc, config);
    const licenseNote = licenseNoteFor(doc, legal);
    const warnings = [];
    /** @type {string[]} */
    let steps;
    /** @type {object|null} */
    let download = null;

    if (duplicate) {
      steps = ['dedupe'];
      warnings.push(`Already imported (${duplicate.by}); nothing will be downloaded.`);
    } else if (!legal.allowed) {
      steps = ['dedupe', 'legal', 'metadata-only', 'index'];
      warnings.push(legal.rationale);
      if (legal.legalLink) warnings.push(`Legal link: ${legal.legalLink}`);
    } else {
      steps = ['dedupe', 'legal', 'download', 'verify', 'extract', 'thumbnail', 'index', 'save'];
      const target = targetFor(doc, id, {});
      download = {
        url: legal.downloadUrl, dest: target.dest, part: target.part, maxBytes,
        resume: true, headers: legal.credentialHeaders ? Object.keys(legal.credentialHeaders) : []
      };
      if (!extract) warnings.push('No extractor injected; metadata extraction will be skipped honestly.');
    }

    return makeResult(doc, {
      ok: !duplicate && legal.allowed,
      imported: false,
      duplicate: Boolean(duplicate),
      warnings,
      licenseNote,
      id,
      duplicateOf: duplicate ? (duplicate.record && (duplicate.record.id || duplicate.record.path)) || null : null,
      legal,
      legalLink: legal.legalLink,
      download,
      steps
    });
  }

  /** Public: perform one import. Never throws; every outcome is a result. */
  async function importOne(document, ctx) {
    const context = isPlainObject(ctx) ? ctx : {};
    const doc = isPlainObject(document) ? document : {};
    const id = identityFor(doc);
    const keys = keysFor(doc);
    const state = stateFor(id);
    const warnings = [];
    const legalFallback = checkLegalAccess(doc, config);
    let licenseNote = licenseNoteFor(doc, legalFallback);
    let signal = null;
    let partPath = null;

    const finish = (fields) => {
      state.cleanup && state.cleanup();
      state.imported = fields.imported === true;
      state.reason = fields.reason || null;
      if (fields.path) state.path = fields.path;
      report(state, context, { phase: fields.imported ? 'complete' : (fields.reason || 'finished') });
      return makeResult(doc, { ...fields, id, warnings, licenseNote });
    };

    try {
      const duplicate = await findDuplicate(doc, keys);
      if (duplicate) {
        warnings.push(`Already imported (${duplicate.by}); no download was attempted.`);
        remember(doc, keys, duplicate.record);
        return finish({ ok: true, imported: false, duplicate: true, reason: 'duplicate',
          duplicateOf: (duplicate.record && (duplicate.record.id || duplicate.record.path)) || null });
      }

      const legal = checkLegalAccess(doc, config);
      licenseNote = licenseNoteFor(doc, legal);
      if (!legal.allowed) {
        warnings.push(legal.rationale);
        if (legal.legalLink) warnings.push(`Legal link: ${legal.legalLink}`);
        const target = targetFor(doc, id, context);
        const record = {
          id, documentId: doc.id || null, fingerprint: doc.fingerprint || null,
          title: doc.title || '', authors: (doc.authors || []).slice(),
          doi: doc.doi || null, isbn: doc.isbn || null,
          publication: { year: doc.year || null, publishedAt: doc.publishedAt || null, publisher: null },
          source: doc.source || null, sourceName: doc.sourceName || null,
          sourceUrl: safeHttpUrl(doc.sourceUrl), legalLink: legal.legalLink,
          cover: doc.thumbnailUrl || null,
          citation: { citationCount: doc.citationCount || null, referencedByCount: doc.referencedByCount || null, references: (doc.references || []).slice() },
          license: doc.license || null, rights: doc.rights || null, licenseNote,
          attribution: { source: doc.sourceName || doc.source || null, sourceUrl: safeHttpUrl(doc.sourceUrl), license: doc.license || null, doi: normalizeDoi(doc.doi) || null },
          path: null, imported: false, legalReason: legal.reason, metadata: {},
          importedAt: new Date().toISOString()
        };
        const saveWarning = await persist(record, doc, keys);
        if (saveWarning) warnings.push(saveWarning);
        const indexWarning = await indexRecord(record, doc);
        if (indexWarning) warnings.push(indexWarning);
        return finish({ ok: false, imported: false, duplicate: false, reason: legal.reason,
          legalLink: legal.legalLink, path: null });
      }

      const target = targetFor(doc, id, context);
      partPath = target.part;
      const headers = { ...(isPlainObject(context.headers) ? context.headers : {}), ...(legal.credentialHeaders || {}) };
      signal = combineSignal(context, state, num(context.timeoutMs, timeoutMs, 100, 600000));
      await fsp.mkdir(nodePath.dirname(target.dest), { recursive: true });

      let appendStart = 0;
      if (context.resume !== false) {
        try { appendStart = (await fsp.stat(partPath)).size; } catch (_) { appendStart = 0; }
      }
      if (appendStart > 0) report(state, context, { phase: 'resuming', bytes: appendStart });

      let lastError = null;
      let downloaded = null;
      let attemptsUsed = 0;
      for (let attempt = 1; attempt <= retries; attempt += 1) {
        attemptsUsed = attempt;
        if (state.cancelled) { lastError = abortError(); break; }
        report(state, context, { phase: attempt > 1 ? 'retrying' : 'downloading', reason: null });
        try {
          if (attempt > 1) {
            const delay = backoffDelay(attempt, baseBackoff, maxBackoff);
            await sleep(delay, signal);
            try { appendStart = (await fsp.stat(partPath)).size; } catch (_) { appendStart = 0; }
          }
          downloaded = await download(legal.downloadUrl, {
            partPath, appendStart, signal, headers, timeout: num(context.timeoutMs, timeoutMs, 100, 600000),
            doc,
            onChunk: (bytes) => report(state, context, { phase: 'downloading', bytes }),
            onTotal: (total) => report(state, context, { total })
          });
          lastError = null;
          break;
        } catch (err) {
          lastError = hookError(err, 'network');
          if (lastError.name === 'AbortError' || state.cancelled) break;
          if (!RETRYABLE.has(String(lastError.code)) || attempt === retries) break;
        }
      }
      if (downloaded === null) throw lastError || hookError(new Error('Download failed'), 'network');

      report(state, context, { phase: 'verifying', bytes: downloaded.bytes });
      const declaredHash = typeof config.expectedSha256For === 'function'
        ? config.expectedSha256For(doc) : (doc.sha256 || (doc.identifiers && doc.identifiers.sha256) || null);
      const declaredBytes = typeof config.expectedBytesFor === 'function'
        ? config.expectedBytesFor(doc) : (doc.bytes || null);
      const verdict = await verify.validateFile(partPath, {
        expectedSha256: declaredHash, expectedBytes: declaredBytes,
        minBytes: 1, maxBytes, fs: Object.assign({}, fsp, { createReadStream: nodeFs.createReadStream })
      });
      if (!verdict.ok) {
        await fsp.unlink(partPath).catch(() => {});
        throw Object.assign(new Error(verdict.detail || 'File verification failed'), {
          code: verdict.reason || 'verification-failed', status: verdict.status
        });
      }

      report(state, context, { phase: 'installing' });
      const installed = await verify.atomicRename(partPath, target.dest, {
        overwrite: context.overwrite === true, fs: fsp
      });

      const extraction = await extractMetadata(installed.path, doc, signal);
      if (extraction.warning) warnings.push(extraction.warning);
      const metadata = extraction.metadata;
      const cover = await makeCover(doc, metadata, installed.path, signal);
      if (cover.warning) warnings.push(cover.warning);

      const record = {
        id, documentId: doc.id || null, fingerprint: doc.fingerprint || null,
        title: metadata.title || doc.title || '', authors: (doc.authors || []).slice(),
        doi: doc.doi || null, isbn: doc.isbn || null,
        publication: {
          year: metadata.year || doc.year || null,
          publishedAt: metadata.publishedAt || doc.publishedAt || null,
          publisher: metadata.publisher || metadata.publication || null
        },
        source: doc.source || null, sourceName: doc.sourceName || null,
        sourceUrl: safeHttpUrl(doc.sourceUrl), downloadUrl: legal.downloadUrl,
        legalLink: legal.legalLink, cover: cover.cover,
        citation: {
          citationCount: doc.citationCount != null ? doc.citationCount : (metadata.citationCount || null),
          referencedByCount: doc.referencedByCount || null,
          references: (doc.references || []).slice()
        },
        license: doc.license || null, rights: doc.rights || null, licenseNote,
        attribution: {
          source: doc.sourceName || doc.source || null,
          sourceUrl: safeHttpUrl(doc.sourceUrl), license: doc.license || null,
          doi: normalizeDoi(doc.doi) || null, licenseNote
        },
        path: installed.path, imported: true, bytes: verdict.size, sha256: verdict.sha256,
        verification: verdict, metadata, extractor: extraction.extractor,
        download: { via: downloaded.via, resumed: downloaded.resumed, attempts: attemptsUsed },
        importedAt: new Date().toISOString()
      };
      const saveWarning = await persist(record, doc, keys);
      if (saveWarning) warnings.push(saveWarning);
      const indexWarning = await indexRecord(record, doc);
      if (indexWarning) warnings.push(indexWarning);
      return finish({ ok: true, imported: true, duplicate: false, path: installed.path,
        reason: null, verification: verdict, metadata, cover: cover.cover, record });
    } catch (err) {
      const failure = hookError(err, 'import-failed');
      warnings.push(failure.message);
      return finish({ ok: false, imported: false, duplicate: false, path: null,
        reason: failure.code, error: failure.message, status: failure.status || null });
    }
  }

  /** Public: immutable snapshot of one import's progress. */
  function status(id) {
    const state = jobs.get(id);
    if (!state) return null;
    return {
      id: state.id, phase: state.phase, bytes: state.bytes, total: state.total,
      startedAt: state.startedAt, updatedAt: state.updatedAt,
      cancelled: state.cancelled, imported: state.imported,
      error: state.error, reason: state.reason, path: state.path
    };
  }

  /** Public: cooperative cancellation. Keeps the .part file for a later resume. */
  function cancel(id) {
    const state = jobs.get(id);
    if (!state) return { cancelled: false, id, reason: 'unknown-import-id' };
    state.cancelled = true;
    if (state.controller && !state.controller.signal.aborted) {
      state.controller.abort(abortError());
    }
    report(state, {}, { phase: 'cancelling', reason: 'cancelled' });
    return { cancelled: true, id, reason: 'cancelled' };
  }

  return { plan, importOne, status, cancel };
}

module.exports = {
  createImportService,
  makeResult,
  backoffDelay,
  RETRYABLE,
  DEFAULT_MAX_BYTES,
  DEFAULT_TIMEOUT_MS
};
