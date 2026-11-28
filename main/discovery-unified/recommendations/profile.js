'use strict';

/**
 * Pure profile update / serialization helpers for the discovery
 * recommendations engine (INTERFACE.md §10 supporting module).
 *
 * The profile is a description of OBSERVED evidence, never speculation:
 * every topic weight comes from an injected signal (import, open, duration,
 * pages, search, bookmark, collection, completion, similarity, feedback, ...).
 * No I/O, no Electron, no randomness, no timers beyond an injected `now`.
 * apply* functions are immutable: they return a new normalized profile and
 * never mutate their arguments.
 */

const DEFAULT_PROFILE_CONFIG = Object.freeze({
  maxTopics: 240,
  maxItems: 1200,
  maxSearches: 200,
  maxEvents: 500,
  maxLists: 200,
  maxWeight: 12,
  maxTopicLength: 80,
  maxSearchLength: 120,
  epsilon: 0.001
});

/** Base weight per signal kind; duration/pages are value-scaled below. */
const SIGNAL_WEIGHTS = Object.freeze({
  import: 1.2,
  open: 0.8,
  duration: 1.0,
  pages: 1.0,
  topic: 1.0,
  search: 0.6,
  repeatedSearch: 1.4,
  bookmark: 1.6,
  collection: 1.3,
  completion: 2.2,
  similarity: 0.9,
  feedback: 1.5,
  like: 1.8,
  dislike: -2.2,
  hide: -4.0,
  follow: 1.5,
  unfollow: -1.5,
  share: 0.8,
  cite: 1.4,
  reset: 0,
  edit: 0
});

/** Mapping from caller vocabulary to the canonical action names above. */
const ACTION_ALIASES = Object.freeze({
  imported: 'import', import_item: 'import', opened: 'open', view: 'open', viewed: 'open',
  read: 'open', dwell: 'duration', time: 'duration', page: 'pages', page_count: 'pages',
  keyword: 'topic', tag: 'topic', query: 'search', searched: 'search',
  repeated_search: 'repeatedSearch', repeat_search: 'repeatedSearch', repeatsearch: 'repeatedSearch',
  saved: 'bookmark', starred: 'bookmark', collected: 'collection',
  complete: 'completion', completed: 'completion', finished: 'completion',
  similar: 'similarity', similar_to: 'similarity',
  loved: 'like', upvote: 'like', up_vote: 'like',
  downvote: 'dislike', down_vote: 'dislike', dislike_item: 'dislike',
  dismiss: 'hide', hidden: 'hide', block: 'hide',
  unfollow_topic: 'unfollow', follow_topic: 'follow',
  clear: 'reset', set: 'edit', update: 'edit'
});

function cfgOf(config) {
  const src = config && typeof config === 'object' ? config : {};
  return {
    now: typeof src.now === 'function' ? src.now : () => Date.now(),
    maxTopics: positiveInt(src.maxTopics, DEFAULT_PROFILE_CONFIG.maxTopics),
    maxItems: positiveInt(src.maxItems, DEFAULT_PROFILE_CONFIG.maxItems),
    maxSearches: positiveInt(src.maxSearches, DEFAULT_PROFILE_CONFIG.maxSearches),
    maxEvents: positiveInt(src.maxEvents, DEFAULT_PROFILE_CONFIG.maxEvents),
    maxLists: positiveInt(src.maxLists, DEFAULT_PROFILE_CONFIG.maxLists),
    maxWeight: positiveNumber(src.maxWeight, DEFAULT_PROFILE_CONFIG.maxWeight),
    maxTopicLength: positiveInt(src.maxTopicLength, DEFAULT_PROFILE_CONFIG.maxTopicLength),
    maxSearchLength: positiveInt(src.maxSearchLength, DEFAULT_PROFILE_CONFIG.maxSearchLength),
    epsilon: positiveNumber(src.epsilon, DEFAULT_PROFILE_CONFIG.epsilon)
  };
}

function positiveInt(value, fallback) {
  return Number.isFinite(Number(value)) && Number(value) > 0 ? Math.floor(Number(value)) : fallback;
}
function positiveNumber(value, fallback) {
  return Number.isFinite(Number(value)) && Number(value) > 0 ? Number(value) : fallback;
}
function isObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}
function clampWeight(value, cfg) {
  if (!Number.isFinite(Number(value))) return 0;
  const capped = Math.max(-cfg.maxWeight, Math.min(cfg.maxWeight, Number(value)));
  const rounded = Math.round(capped * 1e6) / 1e6;
  return Math.abs(rounded) < cfg.epsilon ? 0 : rounded;
}

/** Lowercase NFKC topic label; punctuation is removed, internal hyphens kept. */
function normalizeTopic(value) {
  if (typeof value !== 'string') return '';
  let text = value.normalize('NFKC').toLowerCase()
    .replace(/[\u2018\u2019\u201c\u201d]/g, '')
    .replace(/[^a-z0-9\u00c0-\u024f\u0370-\u03ff\u0400-\u04ff\-/\.]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (text.length > DEFAULT_PROFILE_CONFIG.maxTopicLength) text = text.slice(0, DEFAULT_PROFILE_CONFIG.maxTopicLength).trim();
  return text;
}

/** Unicode word tokens, lowercase NFKC, used as topic fallback for free text. */
function tokenizeTerms(value) {
  if (typeof value !== 'string') return [];
  return (value.normalize('NFKC').toLowerCase().match(/[\p{L}\p{N}]+/gu) || []);
}

/** Canonicalize a signal's action name from its many possible field names. */
function deriveAction(signal) {
  const s = isObject(signal) ? signal : {};
  const raw = String(s.action || s.kind || s.name || s.signal || s.type || '').trim().toLowerCase();
  if (!raw) return '';
  if (Object.prototype.hasOwnProperty.call(ACTION_ALIASES, raw)) return ACTION_ALIASES[raw];
  if (Object.prototype.hasOwnProperty.call(SIGNAL_WEIGHTS, raw)) return raw;
  return raw;
}

/** Canonical empty profile. `now` is injectable for deterministic tests. */
function createEmptyProfile(now) {
  const ts = typeof now === 'function' ? now() : Date.now();
  return {
    version: 1,
    topics: {},
    authors: {},
    sources: {},
    items: {},
    searches: {},
    liked: [],
    disliked: [],
    hidden: [],
    followed: [],
    events: [],
    appliedSignalIds: [],
    updatedAt: ts
  };
}

/** Bound a numeric map to the strongest entries, preserving insertion order. */
function boundMap(map, limit) {
  const entries = Object.keys(map).map((key) => [key, map[key]]);
  if (entries.length <= limit) return map;
  entries.sort((a, b) => (Math.abs(b[1]) - Math.abs(a[1])) || (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
  const kept = {};
  for (const [key, value] of entries.slice(0, limit)) kept[key] = value;
  return kept;
}

function boundList(list, limit) {
  const seen = new Set();
  const out = [];
  for (const item of Array.isArray(list) ? list : []) {
    if (typeof item !== 'string' || !item || seen.has(item)) continue;
    seen.add(item);
    out.push(item);
    if (out.length >= limit) break;
  }
  return out;
}

function normalizeNumberMap(value, cfg) {
  const out = {};
  if (!isObject(value)) return out;
  for (const key of Object.keys(value)) {
    if (typeof key !== 'string' || !key) continue;
    const weight = clampWeight(value[key], cfg);
    if (weight !== 0) out[key.slice(0, cfg.maxTopicLength)] = weight;
  }
  return out;
}

/**
 * Validate + defensively copy a profile. Never throws; hostile fields are
 * dropped rather than repaired into invented interests.
 */
function normalizeProfile(input, config) {
  const cfg = cfgOf(config);
  const p = isObject(input) ? input : {};
  const out = createEmptyProfile(cfg.now);
  out.topics = normalizeNumberMap(p.topics, cfg);
  out.authors = normalizeNumberMap(p.authors, cfg);
  out.sources = normalizeNumberMap(p.sources, cfg);

  if (isObject(p.items)) {
    for (const key of Object.keys(p.items)) {
      if (!key) continue;
      const affinity = clampWeight(p.items[key], cfg);
      if (affinity !== 0) out.items[key.slice(0, 240)] = affinity;
    }
    out.items = boundMap(out.items, cfg.maxItems);
  }
  if (isObject(p.searches)) {
    for (const key of Object.keys(p.searches)) {
      const count = Number(p.searches[key]);
      if (!Number.isFinite(count) || count <= 0) continue;
      out.searches[key.slice(0, cfg.maxSearchLength)] = Math.min(1e6, Math.round(count));
    }
    out.searches = boundMap(out.searches, cfg.maxSearches);
  }

  out.liked = boundList(p.liked, cfg.maxLists);
  out.disliked = boundList(p.disliked, cfg.maxLists);
  out.hidden = boundList(p.hidden, cfg.maxLists);
  out.followed = boundList(p.followed, cfg.maxLists);
  out.appliedSignalIds = boundList(p.appliedSignalIds, cfg.maxLists);

  if (Array.isArray(p.events)) {
    for (const event of p.events) {
      if (!isObject(event)) continue;
      const action = deriveAction(event) || (typeof event.type === 'string' ? event.type : '');
      if (!action) continue;
      out.events.push({
        type: action,
        itemId: typeof event.itemId === 'string' ? event.itemId : null,
        topics: Array.isArray(event.topics) ? event.topics.map(normalizeTopic).filter(Boolean).slice(0, 20) : [],
        weight: clampWeight(event.weight, cfg),
        ts: Number.isFinite(Number(event.ts)) ? Number(event.ts) : out.updatedAt,
        id: typeof event.id === 'string' ? event.id : null
      });
    }
    if (out.events.length > cfg.maxEvents) out.events = out.events.slice(-cfg.maxEvents);
  }
  if (Number.isFinite(Number(p.updatedAt))) out.updatedAt = Number(p.updatedAt);
  return out;
}

/** Stable, deterministic serialization (fixed key insertion order). */
function serializeProfile(profile, config) {
  return JSON.stringify(normalizeProfile(profile, config));
}

/** Parsing never throws: malformed stored JSON yields an honest empty profile. */
function deserializeProfile(text, config) {
  if (typeof text !== 'string' || !text) return createEmptyProfile(cfgOf(config).now);
  try {
    return normalizeProfile(JSON.parse(text), config);
  } catch (_) {
    return createEmptyProfile(cfgOf(config).now);
  }
}

function signalTopics(signal, cfg) {
  const s = isObject(signal) ? signal : {};
  const out = [];
  const raw = [];
  if (typeof s.topic === 'string') raw.push(s.topic);
  if (Array.isArray(s.topics)) raw.push.apply(raw, s.topics);
  if (isObject(s.topics)) {
    for (const key of Object.keys(s.topics)) {
      const value = Number(s.topics[key]);
      const topic = normalizeTopic(key);
      if (topic && Number.isFinite(value) && value !== 0) out.push({ topic, weight: value });
    }
  }
  if (Array.isArray(s.itemTopics)) raw.push.apply(raw, s.itemTopics);
  if (typeof s.text === 'string' && (deriveAction(s) === 'search' || deriveAction(s) === 'repeatedSearch' || !raw.length)) {
    raw.push.apply(raw, tokenizeTerms(s.text).slice(0, 12));
  }
  for (const value of raw) {
    const topic = normalizeTopic(value);
    if (topic && !out.some((entry) => entry.topic === topic)) out.push({ topic, weight: 1 });
  }
  return out.slice(0, 24);
}

function signalWeight(signal, action, cfg) {
  const s = isObject(signal) ? signal : {};
  if (Number.isFinite(Number(s.weight))) return clampWeight(s.weight, cfg);
  const base = Object.prototype.hasOwnProperty.call(SIGNAL_WEIGHTS, action)
    ? SIGNAL_WEIGHTS[action]
    : 0.7;
  const value = Number(s.value);
  if (action === 'duration' && Number.isFinite(value) && value > 0) {
    // value is milliseconds when >= 1000, seconds otherwise; both bounded.
    const minutes = value >= 1000 ? value / 60000 : value / 60;
    return clampWeight(base * Math.min(3, minutes), cfg);
  }
  if (action === 'pages' && Number.isFinite(value) && value > 0) {
    return clampWeight(base * Math.min(2, value / 20), cfg);
  }
  return clampWeight(base, cfg);
}

function without(list, value) {
  return (Array.isArray(list) ? list : []).filter((entry) => entry !== value);
}

/**
 * Apply exactly one signal. Pure: a normalized copy is returned.
 * 'reset' clears everything; 'edit' overwrites explicitly supplied weights.
 */
function applySignal(profile, signal, config) {
  const cfg = cfgOf(config);
  const current = normalizeProfile(profile, config);
  const s = isObject(signal) ? signal : {};
  const action = deriveAction(s);
  if (!action) return current;
  if (action === 'reset') return createEmptyProfile(cfg.now);

  const itemId = typeof s.itemId === 'string' && s.itemId
    ? s.itemId
    : (typeof s.id === 'string' && s.id ? s.id : (typeof s.documentId === 'string' ? s.documentId : null));
  const topics = signalTopics(s, cfg);
  let delta = signalWeight(s, action, cfg);
  if (Object.prototype.hasOwnProperty.call(SIGNAL_WEIGHTS, action) && SIGNAL_WEIGHTS[action] < 0 && delta > 0) delta = -delta;

  if (action === 'edit') {
    if (isObject(s.topics)) {
      for (const entry of topics) current.topics[entry.topic] = clampWeight(entry.weight, cfg);
    }
    for (const key of ['authors', 'sources']) {
      if (isObject(s[key])) for (const [name, value] of Object.entries(s[key])) {
        const weight = clampWeight(value, cfg);
        if (weight !== 0) current[key][name] = weight;
        else delete current[key][name];
      }
    }
    if (Array.isArray(s.followed)) current.followed = boundList(s.followed, cfg.maxLists);
    if (Array.isArray(s.hidden)) current.hidden = boundList(s.hidden, cfg.maxLists);
    current.updatedAt = cfg.now();
    return normalizeProfile(current, config);
  }

  for (const entry of topics) {
    const next = clampWeight((current.topics[entry.topic] || 0) + delta * entry.weight, cfg);
    if (next === 0) delete current.topics[entry.topic];
    else current.topics[entry.topic] = next;
  }
  if (itemId) {
    const next = clampWeight((current.items[itemId] || 0) + delta, cfg);
    if (next === 0) delete current.items[itemId];
    else current.items[itemId] = next;
  }
  if (typeof s.author === 'string' && s.author) {
    const key = normalizeTopic(s.author);
    if (key) current.authors[key] = clampWeight((current.authors[key] || 0) + delta, cfg) || (delete current.authors[key], 0);
  }
  if (typeof s.source === 'string' && s.source) {
    const key = normalizeTopic(s.source);
    if (key) current.sources[key] = clampWeight((current.sources[key] || 0) + delta, cfg) || (delete current.sources[key], 0);
  }

  if (action === 'search' || action === 'repeatedSearch') {
    const key = normalizeTopic(typeof s.text === 'string' ? s.text : (topics[0] && topics[0].topic) || '');
    if (key) {
      current.searches[key] = (current.searches[key] || 0) + (action === 'repeatedSearch' ? 2 : 1);
      if (action === 'repeatedSearch') current.topics[key] = clampWeight((current.topics[key] || 0) + delta, cfg);
    }
  }
  if (action === 'like' && itemId) current.liked = boundList(current.liked.concat(itemId), cfg.maxLists);
  if (action === 'dislike' && itemId) current.disliked = boundList(current.disliked.concat(itemId), cfg.maxLists);
  if (action === 'hide' && itemId) current.hidden = boundList(current.hidden.concat(itemId), cfg.maxLists);
  if (action === 'follow') {
    for (const entry of topics) current.followed = boundList(current.followed.concat(entry.topic), cfg.maxLists);
    if (itemId && !topics.length) current.followed = boundList(current.followed.concat(itemId), cfg.maxLists);
  }
  if (action === 'unfollow') {
    for (const entry of topics) current.followed = without(current.followed, entry.topic);
    if (itemId && !topics.length) current.followed = without(current.followed, itemId);
  }
  if (action === 'dislike' || action === 'hide') {
    if (itemId) current.liked = without(current.liked, itemId);
  }

  current.events.push({
    type: action,
    itemId,
    topics: topics.map((entry) => entry.topic),
    weight: delta,
    ts: Number.isFinite(Number(s.ts)) ? Number(s.ts) : cfg.now(),
    id: typeof s.id === 'string' ? s.id : null
  });
  if (current.events.length > cfg.maxEvents) current.events = current.events.slice(-cfg.maxEvents);
  if (typeof s.id === 'string' && s.id) {
    current.appliedSignalIds = boundList(current.appliedSignalIds.concat(s.id), cfg.maxLists);
  }
  current.updatedAt = cfg.now();
  return normalizeProfile(current, config);
}

/** Sequential application of signals, skipping already-applied ids. */
function applySignals(profile, signals, config) {
  let out = normalizeProfile(profile, config);
  for (const signal of Array.isArray(signals) ? signals : []) {
    if (!isObject(signal)) continue;
    if (typeof signal.id === 'string' && signal.id && out.appliedSignalIds.indexOf(signal.id) !== -1) continue;
    out = applySignal(out, signal, config);
  }
  return out;
}

/** Merge two profiles by summing weights and unioning control lists. */
function mergeProfiles(a, b, config) {
  const cfg = cfgOf(config);
  const left = normalizeProfile(a, config);
  const right = normalizeProfile(b, config);
  const out = createEmptyProfile(cfg.now);
  for (const key of ['topics', 'authors', 'sources', 'items']) {
    for (const name of new Set(Object.keys(left[key]).concat(Object.keys(right[key])))) {
      const weight = clampWeight((left[key][name] || 0) + (right[key][name] || 0), cfg);
      if (weight !== 0) out[key][name] = weight;
    }
  }
  for (const name of Object.keys(left.searches)) out.searches[name] = left.searches[name];
  for (const name of Object.keys(right.searches)) out.searches[name] = (out.searches[name] || 0) + right.searches[name];
  for (const key of ['liked', 'disliked', 'hidden', 'followed', 'appliedSignalIds']) {
    out[key] = boundList(left[key].concat(right[key]), cfg.maxLists);
  }
  out.events = left.events.concat(right.events).slice(-cfg.maxEvents);
  out.updatedAt = Math.max(left.updatedAt, right.updatedAt);
  return normalizeProfile(out, config);
}

/** Topic weights extracted from one item. Title is a weak topic signal. */
function itemTopicWeights(item, config) {
  const cfg = cfgOf(config);
  const out = {};
  const add = (value, weight) => {
    if (typeof value !== 'string' || !value) return;
    const topic = normalizeTopic(value);
    if (topic) out[topic] = Math.max(out[topic] || 0, clampWeight(weight, cfg));
  };
  const doc = typeof item === 'string' ? { title: item } : (isObject(item) ? item : {});
  for (const value of Array.isArray(doc.keywords) ? doc.keywords : []) add(value, 1.2);
  for (const value of Array.isArray(doc.subjects) ? doc.subjects : []) add(value, 1.0);
  for (const entity of Array.isArray(doc.entities) ? doc.entities : []) {
    if (isObject(entity)) add(entity.name || entity.label, entity.type === 'topic' ? 1.4 : 1.1);
  }
  for (const token of tokenizeTerms(doc.title || '').slice(0, 24)) add(token, 0.35);
  for (const token of tokenizeTerms([doc.abstract, doc.description].filter((x) => typeof x === 'string').join(' ')).slice(0, 40)) {
    add(token, 0.12);
  }
  return out;
}

/** Distinct topic labels for an item (descending by extracted weight). */
function topicsFromItem(item, config) {
  const map = itemTopicWeights(item, config);
  return Object.keys(map).sort((a, b) => (map[b] - map[a]) || (a < b ? -1 : a > b ? 1 : 0));
}

/** Strongest interests first; deterministic tie-break by topic name. */
function rankTopics(profile, limit, config) {
  const p = normalizeProfile(profile, config);
  const entries = Object.keys(p.topics)
    .filter((topic) => p.topics[topic] > 0)
    .map((topic) => ({ topic, weight: p.topics[topic] }))
    .sort((a, b) => (b.weight - a.weight) || (a.topic < b.topic ? -1 : a.topic > b.topic ? 1 : 0));
  return Number.isFinite(Number(limit)) && Number(limit) > 0 ? entries.slice(0, Math.floor(Number(limit))) : entries;
}

/** Compact, JSON-safe view for UI/IPC consumers (no live references). */
function profileSummary(profile, config) {
  const p = normalizeProfile(profile, config);
  return {
    version: p.version,
    topics: rankTopics(p, 12, config),
    followed: p.followed.slice(),
    liked: p.liked.slice(),
    disliked: p.disliked.slice(),
    hidden: p.hidden.slice(),
    searches: Object.keys(p.searches).slice(0, 8),
    itemCount: Object.keys(p.items).length,
    eventCount: p.events.length,
    updatedAt: p.updatedAt
  };
}

module.exports = {
  DEFAULT_PROFILE_CONFIG,
  SIGNAL_WEIGHTS,
  ACTION_ALIASES,
  normalizeTopic,
  tokenizeTerms,
  clampWeight,
  deriveAction,
  createEmptyProfile,
  normalizeProfile,
  serializeProfile,
  deserializeProfile,
  applySignal,
  applySignals,
  mergeProfiles,
  itemTopicWeights,
  topicsFromItem,
  rankTopics,
  profileSummary
};
