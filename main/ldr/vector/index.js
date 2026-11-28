/* ============================================================================
   LDR vector store — pluggable retrieval over an injected collection store.

   A small, dependency-free retriever. Documents are embedded either by an
   injected `embedder.embed(text)` or, when no embedder is supplied, by a
   deterministic hashed bag-of-words embedder (FNV-1a bucket + sign, L2
   normalised). Similarity is the real cosine between the stored and query
   vectors — no placeholder or fabricated scores.

   The in-memory index is a Map of storage key -> records, lazily hydrated from
   the injected store and written back atomically by the store on every upsert.
   All public methods are async and never throw: they return contracts.ok(value)
   or contracts.fail(error, code). No Electron, DOM, network or new packages.
   ========================================================================== */

'use strict';

const contracts = require('../contracts');

const PREFIX = 'vector.';
const MAX_DOCS = 5000;
const MAX_TEXT_CHARS = 8000;
const MAX_ID_CHARS = 200;
const MAX_VECTOR_DIM = 4096;
const DEFAULT_TOP_K = 10;
const MAX_TOP_K = 5000;
const HASH_DIM = 256;

const NAME_OK = /^[a-z0-9_-]+$/;
const CONTROL = /[\u0000-\u001f\u007f]+/g;
const TOKENS = /[\p{L}\p{N}]+/gu;

/* ------------------------------------------------------------------ helpers */

function invalid(message) {
  return Object.assign(new Error(message), { code: contracts.CODES.invalid });
}

/** Map an untrusted collection name onto a strict [a-z0-9_-] basename. */
function safeCollection(raw) {
  const name = String(raw == null ? '' : raw)
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '_')
    .replace(/^[_-]+|[_-]+$/g, '')
    .slice(0, 100)
    .replace(/[_-]+$/g, '');
  if (!name) throw invalid('A vector collection name is required.');
  return name;
}

/** Storage key handed to the store (the store sanitises the dot itself). */
function storageKey(name) {
  return PREFIX + name;
}

/** Accept both the dotted in-process key and the store's underscored basename. */
function logicalFromStorage(value) {
  const text = String(value == null ? '' : value);
  if (text.startsWith(PREFIX)) return text.slice(PREFIX.length);
  if (text.startsWith('vector_')) return text.slice('vector_'.length);
  return '';
}

/** Whitespace-safe free text, bounded. Control characters become spaces so
 *  tokenisation cannot glue two words together across a newline. */
function cleanBody(raw, max) {
  const pre = String(raw == null ? '' : raw).replace(CONTROL, ' ');
  return contracts.cleanText(pre, max);
}

/** Timestamp source that cannot break a write. */
function stamp(now) {
  try {
    const value = typeof now === 'function' ? now() : new Date().toISOString();
    const text = String(value || '');
    return text || new Date().toISOString();
  } catch (_) {
    return new Date().toISOString();
  }
}

/** JSON-safe copy of caller metadata; unserialisable values become null. */
function safeClone(value) {
  if (value === null || value === undefined) return null;
  if (typeof value !== 'object') return value;
  try {
    return JSON.parse(JSON.stringify(value));
  } catch (_) {
    return null;
  }
}

/** Validate/normalise a numeric vector without trusting its source. */
function validVector(value) {
  if (!Array.isArray(value)) throw invalid('An embedding must be an array of numbers.');
  if (value.length > MAX_VECTOR_DIM) {
    throw invalid(`An embedding cannot exceed ${MAX_VECTOR_DIM} dimensions.`);
  }
  const out = new Array(value.length);
  for (let i = 0; i < value.length; i += 1) {
    const number = Number(value[i]);
    if (!Number.isFinite(number)) throw invalid('An embedding contains a non-finite number.');
    out[i] = number;
  }
  return out;
}

/** Tolerant variant used when reading records back from disk. */
function storedVector(value) {
  try {
    return validVector(value);
  } catch (_) {
    return null;
  }
}

/** L2 normalisation; a zero vector stays a zero vector. */
function l2(vector) {
  let sum = 0;
  for (const x of vector) sum += x * x;
  const norm = Math.sqrt(sum);
  if (!Number.isFinite(norm) || norm === 0) return vector.map(() => 0);
  return vector.map((x) => x / norm);
}

/** FNV-1a with an explicit seed — stable across runs and processes. */
function fnv1a(text, seed) {
  let hash = seed >>> 0;
  for (let i = 0; i < text.length; i += 1) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash >>> 0;
}

/** Deterministic hashed bag-of-words embedding, L2 normalised. */
function hashedEmbedding(text) {
  const vector = new Array(HASH_DIM).fill(0);
  const tokens = String(text || '').toLowerCase().match(TOKENS) || [];
  for (const token of tokens) {
    const bucket = fnv1a(token, 0x811c9dc5) % HASH_DIM;
    const sign = (fnv1a(token, 0x9e3779b9) & 1) ? 1 : -1;
    vector[bucket] += sign;
  }
  // Six decimals keep persisted vectors compact without changing similarity.
  return l2(vector).map((x) => Math.round(x * 1e6) / 1e6);
}

/** Real cosine similarity. A zero-norm or dimension-mismatched pair scores 0. */
function cosine(a, b) {
  if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length || a.length === 0) return 0;
  let dot = 0;
  let na = 0;
  let nb = 0;
  for (let i = 0; i < a.length; i += 1) {
    const x = Number(a[i]);
    const y = Number(b[i]);
    if (!Number.isFinite(x) || !Number.isFinite(y)) return 0;
    dot += x * y;
    na += x * x;
    nb += y * y;
  }
  if (na <= 0 || nb <= 0) return 0;
  const score = dot / (Math.sqrt(na) * Math.sqrt(nb));
  if (!Number.isFinite(score)) return 0;
  return Math.max(-1, Math.min(1, score));
}

/** Rebuild a record read back from the store; drop anything malformed. */
function coerceRecord(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const id = cleanBody(raw.id, MAX_ID_CHARS);
  const text = cleanBody(raw.text, MAX_TEXT_CHARS);
  if (!id || !text) return null;
  const embedding = storedVector(raw.embedding);
  if (!embedding) return null;
  return {
    id,
    text,
    metadata: raw.metadata == null ? null : safeClone(raw.metadata),
    embedding,
    createdAt: typeof raw.createdAt === 'string' ? raw.createdAt : '',
    updatedAt: typeof raw.updatedAt === 'string' ? raw.updatedAt : ''
  };
}

/** Guard: async, never throws, always an { ok } envelope. */
function guard(fn) {
  return async function guarded(...args) {
    try {
      const value = await fn.apply(null, args);
      const enveloped = value && typeof value === 'object' && typeof value.ok === 'boolean' &&
        ('value' in value || 'error' in value);
      return enveloped ? value : contracts.ok(value);
    } catch (error) {
      const code = (error && error.code) || contracts.CODES.error;
      return contracts.fail(error, code);
    }
  };
}

/* ------------------------------------------------------------------ factory */

/**
 * @param {object}  options
 * @param {object}  options.store     collection store exposing read/write/remove/list
 * @param {object}  [options.embedder] injected { embed(text) -> number[] }
 * @param {function} [options.now]    ISO timestamp source
 */
function createVectorStore({ store, embedder, now } = {}) {
  const db = store && typeof store === 'object' ? store : null;
  const hasRead = Boolean(db && typeof db.read === 'function');
  const hasWrite = Boolean(db && typeof db.write === 'function');
  const hasRemove = Boolean(db && typeof db.remove === 'function');
  const injected = Boolean(embedder && typeof embedder.embed === 'function');

  /** key -> records. Lazily hydrated, authoritative after a successful write. */
  const cache = new Map();

  function requireRead() {
    if (!hasRead) throw new Error('The vector store has no readable backing store.');
  }

  function requireWrite() {
    if (!hasWrite) throw new Error('The vector store has no writable backing store.');
  }

  /** Load (and cache) a collection, tolerating corrupt or absent files. */
  function load(key) {
    requireRead();
    if (cache.has(key)) return cache.get(key).slice();
    let raw;
    try {
      raw = db.read(key, []);
    } catch (_) {
      raw = [];
    }
    const records = Array.isArray(raw)
      ? raw.map(coerceRecord).filter(Boolean)
      : [];
    cache.set(key, records);
    return records.slice();
  }

  async function embed(text) {
    if (!injected) return hashedEmbedding(text);
    const value = await embedder.embed(text);
    return validVector(value);
  }

  /** Logical names of every collection with persisted or cached data. */
  function collectionNames() {
    const names = new Set();
    for (const key of cache.keys()) {
      const name = key.startsWith(PREFIX) ? key.slice(PREFIX.length) : '';
      if (name && NAME_OK.test(name)) names.add(name);
    }
    if (db && typeof db.list === 'function') {
      let listed = [];
      try {
        listed = db.list() || [];
      } catch (_) {
        listed = [];
      }
      for (const entry of listed) {
        const name = logicalFromStorage(entry);
        if (name && NAME_OK.test(name)) names.add(name);
      }
    }
    return Array.from(names).sort((a, b) => a.localeCompare(b));
  }

  /** Insert or replace documents by id, bounded, then persist atomically. */
  async function upsert(rawCollection, docs) {
    const name = safeCollection(rawCollection);
    if (!Array.isArray(docs)) throw invalid('docs must be an array.');
    requireWrite();
    requireRead();

    const key = storageKey(name);
    const records = load(key);
    const positions = new Map();
    for (let i = 0; i < records.length; i += 1) positions.set(records[i].id, i);

    const createdAt = stamp(now);
    const pending = [];
    for (let i = 0; i < docs.length; i += 1) {
      const doc = docs[i];
      if (!doc || typeof doc !== 'object' || Array.isArray(doc)) {
        throw invalid(`docs[${i}] must be an object.`);
      }
      const id = cleanBody(doc.id, MAX_ID_CHARS);
      const text = cleanBody(doc.text, MAX_TEXT_CHARS);
      if (!id) throw invalid(`docs[${i}] needs a non-empty id.`);
      if (!text) throw invalid(`docs[${i}] needs non-empty text.`);
      const embedding = await embed(text);
      pending.push({
        id,
        text,
        metadata: safeClone(doc.metadata),
        embedding,
        createdAt,
        updatedAt: createdAt
      });
    }

    for (const record of pending) {
      const at = positions.get(record.id);
      if (at === undefined) {
        positions.set(record.id, records.length);
        records.push(record);
      } else {
        record.createdAt = records[at].createdAt || createdAt;
        records[at] = record;
      }
    }

    const kept = records.slice(-MAX_DOCS);
    db.write(key, kept);
    cache.set(key, kept);
    return {
      collection: name,
      stored: pending.length,
      total: kept.length,
      ids: pending.map((record) => record.id)
    };
  }

  /** Rank all stored documents by real cosine similarity to the query. */
  async function query(rawCollection, text, topK) {
    const name = safeCollection(rawCollection);
    const question = cleanBody(text, MAX_TEXT_CHARS);
    if (!question) throw invalid('Query text is required.');

    let limit = DEFAULT_TOP_K;
    if (topK !== undefined && topK !== null && topK !== '') {
      limit = Number(topK);
      if (!Number.isFinite(limit)) throw invalid('topK must be a finite number.');
    }
    limit = Math.max(1, Math.min(Math.floor(limit), MAX_TOP_K));

    const queryVector = await embed(question);
    const records = load(storageKey(name));
    const results = records.map((record) => ({
      id: record.id,
      score: cosine(queryVector, record.embedding),
      text: record.text,
      metadata: record.metadata
    }));
    results.sort((a, b) => b.score - a.score || String(a.id).localeCompare(String(b.id)));
    return results.slice(0, limit);
  }

  /** Drop the index entry and delete the persisted collection. */
  async function remove(rawCollection) {
    const name = safeCollection(rawCollection);
    const key = storageKey(name);
    let removed = false;
    if (hasRemove) {
      try {
        removed = Boolean(db.remove(key));
      } catch (_) {
        removed = false;
      }
    } else if (hasWrite) {
      db.write(key, []);
      removed = true;
    } else {
      throw new Error('The vector store cannot remove collections.');
    }
    cache.delete(key);
    return { collection: name, removed };
  }

  /** Global counts and configuration, derived from the real index. */
  async function stats() {
    const names = collectionNames();
    const byCollection = [];
    let documents = 0;
    for (const name of names) {
      let count = 0;
      try {
        count = load(storageKey(name)).length;
      } catch (_) {
        count = 0;
      }
      documents += count;
      byCollection.push({ collection: name, documents: count });
    }
    return {
      collections: names.length,
      documents,
      byCollection,
      embedder: injected ? 'injected' : 'hashed-bow',
      dimension: injected ? null : HASH_DIM,
      storagePrefix: PREFIX,
      maxDocsPerCollection: MAX_DOCS,
      maxTextChars: MAX_TEXT_CHARS
    };
  }

  return {
    upsert: guard(upsert),
    query: guard(query),
    list: guard(collectionNames),
    remove: guard(remove),
    stats: guard(stats)
  };
}

module.exports = {
  createVectorStore,
  PREFIX,
  MAX_DOCS,
  MAX_TEXT_CHARS,
  HASH_DIM
};
