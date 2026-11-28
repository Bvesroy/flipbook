'use strict';

/**
 * Local recommendation engine (INTERFACE.md §10):
 *   createRecommendationEngine({store,profile,embed,config})
 *     -> { recommend(userId, limits), feedback(item, signal),
 *          profileFor(userId), why(item) }
 *
 * Three honest categories are produced from OBSERVED signals only:
 *   based-on-interests, explore-related-topics, discover-something-new.
 * Content similarity (tokens + deterministic embeddings), behavioural
 * affinity (imports / opens / dwell / pages / completions / bookmarks /
 * collections / repeated searches / feedback) and evidence-backed graph
 * signals (co-occurrence of topics in the same observed events) are combined,
 * then an MMR pass with an exploration-diversity knob prevents echo chambers.
 *
 * CommonJS, zero dependencies, no Electron. Every injected dependency is
 * optional and accessed defensively so the engine works in plain Node tests.
 */

const P = require('./profile');

const CATEGORY_IDS = Object.freeze([
  'based-on-interests', 'explore-related-topics', 'discover-something-new'
]);

const CATEGORY_LABELS = Object.freeze({
  'based-on-interests': 'Based on your interests',
  'explore-related-topics': 'Explore related topics',
  'discover-something-new': 'Discover something new'
});

const DEFAULT_CONFIG = Object.freeze({
  perCategory: 5,
  maxTotal: 15,
  explorationDiversity: 0.35, // 0 = pure relevance, 1 = maximum novelty
  maxPerTopic: 2,
  maxPerSource: 3,
  graphDecay: 0.6,
  noveltyFloor: 0.2,
  profileKeyPrefix: 'discovery.recommendations.profile.',
  itemsKey: 'discovery.recommendations.items',
  signalsKey: 'discovery.recommendations.signals',
  defaultUserId: 'default'
});

const clamp01 = (x) => (Number.isFinite(Number(x)) ? Math.max(0, Math.min(1, Number(x))) : 0);
const round6 = (x) => Math.round(x * 1e6) / 1e6;
const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

/** Deterministic FNV-1a tie-break salt — no Math.random anywhere in this file. */
function salt(text) {
  let h = 0x811c9dc5;
  const s = String(text == null ? '' : text);
  for (let i = 0; i < s.length; i += 1) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return (h % 100000) / 100000;
}

/** Stable hashed bag-of-words embedding, used only when no model is injected. */
function hashedEmbedding(text, dimensions) {
  const dims = Number.isFinite(dimensions) && dimensions > 0 ? Math.floor(dimensions) : 256;
  const vector = new Array(dims).fill(0);
  const tokens = P.tokenizeTerms(text);
  for (const token of tokens) {
    let h1 = 0x811c9dc5;
    let h2 = 0x9e3779b9;
    for (let i = 0; i < token.length; i += 1) {
      h1 = Math.imul(h1 ^ token.charCodeAt(i), 0x01000193) >>> 0;
      h2 = Math.imul(h2 ^ token.charCodeAt(i), 0x01000193) >>> 0;
    }
    vector[h1 % dims] += (h2 & 1) === 0 ? 1 : -1;
  }
  let norm = 0;
  for (const value of vector) norm += value * value;
  if (norm === 0) return vector;
  return vector.map((value) => round6(value / Math.sqrt(norm)));
}

function cosine(a, b) {
  if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length || a.length === 0) return 0;
  let dot = 0; let na = 0; let nb = 0;
  for (let i = 0; i < a.length; i += 1) {
    const x = Number(a[i]); const y = Number(b[i]);
    if (!Number.isFinite(x) || !Number.isFinite(y)) return 0;
    dot += x * y; na += x * x; nb += y * y;
  }
  if (na <= 0 || nb <= 0) return 0;
  return Math.max(-1, Math.min(1, dot / Math.sqrt(na * nb)));
}

/** Cosine between two sparse topic-weight maps. */
function sparseCosine(a, b) {
  const keys = new Set(Object.keys(a).concat(Object.keys(b)));
  let dot = 0; let na = 0; let nb = 0;
  for (const key of keys) {
    const x = Number(a[key]) || 0;
    const y = Number(b[key]) || 0;
    dot += x * y; na += x * x; nb += y * y;
  }
  if (na <= 0 || nb <= 0) return 0;
  return clamp01(dot / Math.sqrt(na * nb));
}

function itemText(item) {
  const d = typeof item === 'string' ? { title: item } : (isObject(item) ? item : {});
  return [
    d.title, d.subtitle, d.abstract, d.description,
    (Array.isArray(d.keywords) ? d.keywords : []).join(' '),
    (Array.isArray(d.subjects) ? d.subjects : []).join(' '),
    (Array.isArray(d.entities) ? d.entities : []).map((e) => (isObject(e) ? e.name : e)).join(' ')
  ].filter((x) => typeof x === 'string').join(' ');
}

function itemId(item) {
  if (typeof item === 'string') return item;
  if (!isObject(item)) return '';
  for (const key of ['id', 'itemId', 'canonicalKey', 'fingerprint', 'md5', 'sourceRecordId']) {
    if (typeof item[key] === 'string' && item[key]) return item[key];
    if (typeof item[key] === 'number' && Number.isFinite(item[key])) return String(item[key]);
  }
  return P.normalizeTopic(item.title || '') || '';
}

function normalizeItem(raw) {
  if (typeof raw === 'string') return { id: raw, title: raw };
  const item = isObject(raw) ? Object.assign({}, raw) : {};
  if (!item.id) item.id = itemId(item);
  if (!item.title) item.title = item.name || '';
  return item;
}

function userIdOf(value, config) {
  if (typeof value === 'string' && value) return value;
  if (isObject(value) && typeof value.userId === 'string' && value.userId) return value.userId;
  return config.defaultUserId;
}

function normalizeLimits(limits, config) {
  const out = {
    basedOnInterests: config.perCategory,
    exploreRelatedTopics: config.perCategory,
    discoverSomethingNew: config.perCategory,
    total: config.maxTotal
  };
  if (Number.isFinite(Number(limits))) {
    const n = Math.max(0, Math.floor(Number(limits)));
    out.basedOnInterests = n;
    out.exploreRelatedTopics = n;
    out.discoverSomethingNew = n;
    out.total = n * 3;
    return out;
  }
  const l = isObject(limits) ? limits : {};
  const aliases = {
    basedOnInterests: ['basedOnInterests', 'based-on-interests', 'interests', 'similar'],
    exploreRelatedTopics: ['exploreRelatedTopics', 'explore-related-topics', 'explore', 'related'],
    discoverSomethingNew: ['discoverSomethingNew', 'discover-something-new', 'discover', 'new'],
    total: ['total', 'maxTotal', 'limit']
  };
  for (const key of Object.keys(aliases)) {
    for (const alias of aliases[key]) {
      if (Number.isFinite(Number(l[alias]))) {
        out[key] = Math.max(0, Math.floor(Number(l[alias])));
        break;
      }
    }
  }
  return out;
}

function createRecommendationEngine(options) {
  const opts = isObject(options) ? options : {};
  const store = opts.store || {};
  const profileStore = opts.profile || null;
  const embedder = opts.embed || null;
  const config = Object.assign({}, DEFAULT_CONFIG, isObject(opts.config) ? opts.config : {});
  config.explorationDiversity = clamp01(config.explorationDiversity);
  const embeddingDims = Number.isFinite(Number(config.embeddingDimensions)) && Number(config.embeddingDimensions) > 0
    ? Math.floor(Number(config.embeddingDimensions)) : 256;

  const profiles = new Map();
  let lastCandidates = new Map();

  function callFirst(obj, names, argsList) {
    for (const name of names) {
      if (obj && typeof obj[name] === 'function') {
        let result;
        try { result = obj[name].apply(obj, argsList[name] || []); } catch (_) { continue; }
        if (result && typeof result.then === 'function') return result.then((value) => ({ ok: true, value }), () => ({ ok: false, value: null }));
        return Promise.resolve({ ok: true, value: result });
      }
    }
    return Promise.resolve({ ok: false, value: null });
  }

  /** Inject a text->vector model if present; deterministic fallback otherwise. */
  function embedText(text) {
    const value = typeof text === 'string' ? text : '';
    if (embedder) {
      try {
        let vector = null;
        if (typeof embedder.embed === 'function') vector = embedder.embed(value);
        else if (typeof embedder === 'function') vector = embedder(value);
        else if (typeof embedder.embedBatch === 'function') vector = embedder.embedBatch([value])[0];
        if (Array.isArray(vector) && vector.length > 0 && vector.every((x) => Number.isFinite(Number(x)))) {
          return vector.map((x) => Number(x));
        }
      } catch (_) { /* fall through to the deterministic fallback */ }
    }
    return hashedEmbedding(value, embeddingDims);
  }

  async function loadProfile(userId) {
    if (profiles.has(userId)) return profiles.get(userId);
    let raw = null;
    if (profileStore) {
      let result = await callFirst(profileStore,
        ['profileFor', 'forUser', 'getProfile', 'getUserProfile', 'get', 'load', 'read'],
        { profileFor: [userId], forUser: [userId], getProfile: [userId], getUserProfile: [userId], get: [userId], load: [userId], read: [userId] });
      if (result.ok && result.value) raw = result.value;
      else if (isObject(profileStore[userId])) raw = profileStore[userId];
      else if (isObject(profileStore.profiles) && isObject(profileStore.profiles[userId])) raw = profileStore.profiles[userId];
      else if (P.SIGNAL_WEIGHTS && isObject(profileStore.topics)) raw = profileStore; // a bare profile object
    }
    if (!raw && typeof store.getState === 'function') {
      try {
        const text = store.getState(config.profileKeyPrefix + userId);
        if (typeof text === 'string' && text) raw = P.deserializeProfile(text, config);
        else if (isObject(text)) raw = text;
      } catch (_) { /* storage is best-effort */ }
    }
    if (!raw && typeof store.getItem === 'function') {
      try { raw = store.getItem(config.profileKeyPrefix + userId); } catch (_) { /* ignore */ }
    }
    const profile = P.normalizeProfile(raw, config);
    profiles.set(userId, profile);
    return profile;
  }

  async function persistProfile(userId, profile) {
    const normalized = P.normalizeProfile(profile, config);
    profiles.set(userId, normalized);
    const text = P.serializeProfile(normalized, config);
    if (profileStore) {
      await callFirst(profileStore,
        ['setProfile', 'saveProfile', 'save', 'set', 'put', 'update'],
        { setProfile: [userId, normalized], saveProfile: [userId, normalized], save: [userId, normalized], set: [userId, normalized], put: [userId, normalized], update: [userId, normalized] });
    }
    if (typeof store.setState === 'function') {
      try { store.setState(config.profileKeyPrefix + userId, text); } catch (_) { /* ignore */ }
    }
    if (typeof store.setItem === 'function') {
      try { store.setItem(config.profileKeyPrefix + userId, text); } catch (_) { /* ignore */ }
    }
    return normalized;
  }

  async function loadItems() {
    if (Array.isArray(config.items)) return config.items.map(normalizeItem);
    const names = ['getAllItems', 'listItems', 'getItems', 'allItems', 'getAllBooks',
      'getBooks', 'getAllResearchLibrary', 'getResearchLibrary', 'recentResearchPapers',
      'getDiscoveryItems', 'listDiscoveryItems'];
    const args = { recentResearchPapers: [500] };
    const result = await callFirst(store, names, args);
    let raw = result.ok ? result.value : null;
    if (!Array.isArray(raw)) {
      if (Array.isArray(store.items)) raw = store.items;
      else if (Array.isArray(store.books)) raw = store.books;
    }
    if (!Array.isArray(raw) && typeof store.getState === 'function') {
      try {
        const parsed = JSON.parse(store.getState(config.itemsKey) || '[]');
        if (Array.isArray(parsed)) raw = parsed;
      } catch (_) { /* ignore */ }
    }
    return Array.isArray(raw) ? raw.map(normalizeItem) : [];
  }

  /** Ingest injected signals once, keyed by signal.id when supplied. */
  async function collectSignals(userId) {
    const sources = [];
    if (Array.isArray(config.signals)) sources.push.apply(sources, config.signals);
    if (profileStore) {
      const result = await callFirst(profileStore, ['signalsFor', 'signals', 'listSignals', 'getSignals'],
        { signalsFor: [userId], signals: [userId], listSignals: [userId], getSignals: [userId] });
      if (result.ok && Array.isArray(result.value)) sources.push.apply(sources, result.value);
    }
    for (const name of ['getSignals', 'listSignals', 'recommendationSignals', 'getRecommendationSignals']) {
      const result = await callFirst(store, [name], { [name]: [userId] });
      if (result.ok && Array.isArray(result.value)) sources.push.apply(sources, result.value);
    }
    if (typeof store.getState === 'function') {
      try {
        const parsed = JSON.parse(store.getState(config.signalsKey + '.' + userId) || '[]');
        if (Array.isArray(parsed)) sources.push.apply(sources, parsed);
      } catch (_) { /* ignore */ }
    }
    return sources;
  }

  /** Evidence-backed topic co-occurrence from observed events only. */
  function buildGraph(profile) {
    const neighbors = new Map();
    const cooccurrence = new Map();
    const byTopic = new Map();
    for (const event of profile.events) {
      if (!event.itemId || !Array.isArray(event.topics) || event.topics.length === 0) continue;
      for (const topic of event.topics) {
        if (!byTopic.has(topic)) byTopic.set(topic, []);
        const list = byTopic.get(topic);
        if (list.length < 40) list.push({ id: event.itemId, weight: event.weight });
        for (const other of event.topics) {
          if (other === topic) continue;
          let map = cooccurrence.get(topic);
          if (!map) { map = new Map(); cooccurrence.set(topic, map); }
          map.set(other, (map.get(other) || 0) + 1);
        }
      }
    }
    for (const list of byTopic.values()) {
      for (let i = 0; i < list.length; i += 1) {
        for (let j = i + 1; j < list.length; j += 1) {
          if (!neighbors.has(list[i].id)) neighbors.set(list[i].id, new Map());
          if (!neighbors.has(list[j].id)) neighbors.set(list[j].id, new Map());
          neighbors.get(list[i].id).set(list[j].id, Math.max(neighbors.get(list[i].id).get(list[j].id) || 0, 1));
          neighbors.get(list[j].id).set(list[i].id, 1);
        }
      }
    }
    return { neighbors, cooccurrence };
  }

  function profileText(profile, items) {
    const parts = P.rankTopics(profile, 20, config).map((e) => e.topic);
    parts.push.apply(parts, profile.followed.slice(0, 10));
    for (const id of profile.liked.slice(0, 10)) {
      const item = items.find((entry) => entry.id === id);
      if (item) parts.push(item.title || '');
    }
    return parts.filter(Boolean).join(' ');
  }

  function makeCandidate(item, profile, context) {
    const id = itemId(item);
    const topicWeights = P.itemTopicWeights(item, config);
    const topics = Object.keys(topicWeights);
    const interest = sparseCosine(topicWeights, profile.topics);
    const embedding = cosine(context.profileEmbedding, embedText(itemText(item)));
    const author = typeof item.author === 'string' ? P.normalizeTopic(item.author) : '';
    const source = typeof item.source === 'string' ? P.normalizeTopic(item.source) : '';
    const behaviorBase = profile.items[id] || 0;
    const behavior = clamp01(
      Math.max(0, behaviorBase) / 3 +
      (author ? Math.max(0, profile.authors[author] || 0) / 4 : 0) +
      (source ? Math.max(0, profile.sources[source] || 0) / 4 : 0)
    );
    let affinityFromNeighbors = 0;
    const neighborMap = context.graph.neighbors.get(id);
    if (neighborMap) {
      for (const neighborId of neighborMap.keys()) {
        const affinity = profile.items[neighborId] || 0;
        if (affinity > 0) affinityFromNeighbors = Math.max(affinityFromNeighbors, affinity);
      }
    }
    const graph = clamp01(affinityFromNeighbors * config.graphDecay / 3);
    let relatedRaw = 0;
    let adjacentTopics = 0;
    for (const topic of topics) {
      const cooc = context.graph.cooccurrence.get(topic);
      if (cooc) {
        for (const [other, count] of cooc) {
          if ((profile.topics[other] || 0) > 0) relatedRaw += Math.min(3, count) * Math.min(1, profile.topics[other]);
        }
      }
      if (profile.topics[topic] === undefined || profile.topics[topic] <= 0) adjacentTopics += 1;
      if (profile.followed.indexOf(topic) !== -1) relatedRaw += 1.5;
    }
    const related = clamp01(relatedRaw / Math.max(1, topics.length * 2));
    const adjacent = clamp01(adjacentTopics / Math.max(1, topics.length));
    const similarity = Math.max(interest, embedding, graph, behavior * 0.8);
    const novelty = clamp01(1 - similarity);
    const quality = clamp01(
      (Number.isFinite(Number(item.citationCount)) ? Math.log1p(Math.max(0, Number(item.citationCount))) / 10 : 0) +
      (item.availability === 'open_access' ? 0.15 : 0)
    );
    const seenPenalty = clamp01(Math.max(0, behaviorBase) / 6);
    const scores = {
      'based-on-interests': clamp01(0.45 * interest + 0.20 * behavior + 0.20 * embedding + 0.10 * graph + 0.05 * quality - 0.12 * seenPenalty),
      'explore-related-topics': clamp01(0.34 * related + 0.24 * embedding + 0.16 * graph + 0.18 * adjacent + 0.08 * quality),
      'discover-something-new': clamp01(0.52 * novelty + 0.18 * adjacent + 0.15 * quality + 0.15 * salt(id))
    };
    const reasons = {
      'based-on-interests': [
        { factor: 'interestMatch', weight: 0.45, detail: 'topic overlap with observed interests=' + round6(interest) },
        { factor: 'behavior', weight: 0.20, detail: 'past interactions with this item/author/source=' + round6(behavior) },
        { factor: 'contentSimilarity', weight: 0.20, detail: 'text/embedding similarity=' + round6(embedding) },
        { factor: 'graph', weight: 0.10, detail: 'co-occurrence with interacted items=' + round6(graph) },
        { factor: 'quality', weight: 0.05, detail: 'citations/open access signal=' + round6(quality) }
      ],
      'explore-related-topics': [
        { factor: 'topicAdjacency', weight: 0.34, detail: 'topics adjacent to your interests=' + round6(related) },
        { factor: 'contentSimilarity', weight: 0.24, detail: 'text/embedding similarity=' + round6(embedding) },
        { factor: 'graph', weight: 0.16, detail: 'evidence-backed co-occurrence=' + round6(graph) },
        { factor: 'newTopics', weight: 0.18, detail: 'share of topics outside your profile=' + round6(adjacent) },
        { factor: 'quality', weight: 0.08, detail: 'quality signal=' + round6(quality) }
      ],
      'discover-something-new': [
        { factor: 'novelty', weight: 0.52, detail: '1 - similarity to your profile=' + round6(novelty) },
        { factor: 'newTopics', weight: 0.18, detail: 'unseen topic share=' + round6(adjacent) },
        { factor: 'quality', weight: 0.15, detail: 'quality signal=' + round6(quality) },
        { factor: 'deterministicOrder', weight: 0.15, detail: 'stable tie-break, not a random pick' }
      ]
    };
    return {
      id, item, topics, topicWeights, interest, embedding, behavior, graph,
      related, adjacent, novelty, quality, scores, reasons,
      source: source || null, author: author || null
    };
  }

  /** Pairwise similarity for MMR; only evidence from item metadata. */
  function pairSimilarity(a, b) {
    let sim = 0;
    if (a.embedding !== undefined && b.embedding !== undefined) sim = Math.max(sim, Math.abs(cosine(a.embedding, b.embedding)) * 0.7);
    const setA = new Set(a.topics);
    let intersection = 0;
    for (const topic of b.topics) if (setA.has(topic)) intersection += 1;
    if (intersection) sim = Math.max(sim, intersection / (setA.size + new Set(b.topics).size - intersection));
    if (a.source && a.source === b.source) sim = Math.max(sim, 0.35);
    if (a.author && a.author === b.author) sim = Math.max(sim, 0.5);
    return clamp01(sim);
  }

  function selectCategory(candidates, categoryId, limit, used, cfg) {
    if (limit <= 0) return [];
    const eligible = candidates.filter((candidate) => {
      if (used.has(candidate.id)) return false;
      if (categoryId === 'based-on-interests') {
        return candidate.scores[categoryId] > 0.02;
      }
      if (categoryId === 'explore-related-topics') {
        return candidate.related > 0.04 || (candidate.embedding > 0.15 && candidate.novelty > 0.2);
      }
      return candidate.novelty >= cfg.noveltyFloor;
    });
    eligible.sort((a, b) => (
      (b.scores[categoryId] - a.scores[categoryId]) ||
      (salt(b.id) - salt(a.id)) ||
      (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)
    ));

    // explorationDiversity=0 -> lambda 1 (pure score); =1 -> lambda 0 (pure diversity)
    const lambda = 1 - cfg.explorationDiversity;
    const chosen = [];
    const topicCount = new Map();
    const sourceCount = new Map();
    const pool = eligible.slice(0, Math.max(limit * 6, 30));
    while (chosen.length < limit && pool.length > 0) {
      let best = null; let bestUtility = -Infinity;
      for (const candidate of pool) {
        let maxSim = 0;
        for (const picked of chosen) maxSim = Math.max(maxSim, pairSimilarity(candidate, picked));
        const topicPenalty = candidate.topics.some((topic) => (topicCount.get(topic) || 0) >= cfg.maxPerTopic) ? 0.25 : 0;
        const sourcePenalty = (sourceCount.get(candidate.source) || 0) >= cfg.maxPerSource ? 0.15 : 0;
        const utility = lambda * candidate.scores[categoryId] - (1 - lambda) * maxSim - topicPenalty - sourcePenalty;
        if (best === null || utility > bestUtility + 1e-12 ||
            (Math.abs(utility - bestUtility) <= 1e-12 && (candidate.id < best.id ? -1 : 0))) {
          best = candidate; bestUtility = utility;
        }
      }
      chosen.push(best);
      used.add(best.id);
      for (const topic of best.topics) topicCount.set(topic, (topicCount.get(topic) || 0) + 1);
      if (best.source) sourceCount.set(best.source, (sourceCount.get(best.source) || 0) + 1);
      pool.splice(pool.indexOf(best), 1);
    }
    return chosen.map((candidate) => decorate(candidate, categoryId));
  }

  function decorate(candidate, categoryId) {
    const reasons = candidate.reasons[categoryId].filter((reason) => reason.weight > 0);
    return Object.assign({}, candidate.item, {
      score: round6(candidate.scores[categoryId]),
      category: categoryId,
      recommendations: {
        category: categoryId,
        score: round6(candidate.scores[categoryId]),
        reasons,
        topics: candidate.topics.slice(0, 12),
        factors: {
          interestMatch: round6(candidate.interest),
          contentSimilarity: round6(Math.abs(candidate.embedding)),
          behavior: round6(candidate.behavior),
          graph: round6(candidate.graph),
          novelty: round6(candidate.novelty)
        }
      },
      explanations: reasons.slice(),
      explanation: CATEGORY_LABELS[categoryId] + ': ' + reasons.map((r) => r.factor + '=' + r.detail.split('=').pop()).join('; ')
    });
  }

  async function recommend(userId, limits) {
    const uid = userIdOf(userId, config);
    const lim = normalizeLimits(limits, config);
    let profile = await loadProfile(uid);
    const signals = await collectSignals(uid);
    if (signals.length) profile = await persistProfile(uid, P.applySignals(profile, signals, config));
    const items = await loadItems();
    const hidden = new Set(profile.hidden.concat(profile.disliked));
    const candidates = items.filter((item) => !hidden.has(itemId(item))).map((item) => makeCandidate(item, profile, {
      graph: buildGraph(profile),
      profileEmbedding: embedText(profileText(profile, items))
    }));
    lastCandidates = new Map(candidates.map((candidate) => [candidate.id, candidate]));

    const used = new Set();
    const byCategory = {
      'based-on-interests': selectCategory(candidates, 'based-on-interests', lim.basedOnInterests, used, config),
      'explore-related-topics': selectCategory(candidates, 'explore-related-topics', lim.exploreRelatedTopics, used, config),
      'discover-something-new': selectCategory(candidates, 'discover-something-new', lim.discoverSomethingNew, used, config)
    };
    const categories = CATEGORY_IDS.map((id) => ({
      id, label: CATEGORY_LABELS[id], items: byCategory[id].slice(0, lim.total)
    }));
    const result = {
      basedOnInterests: byCategory['based-on-interests'],
      exploreRelatedTopics: byCategory['explore-related-topics'],
      discoverSomethingNew: byCategory['discover-something-new'],
      'based-on-interests': byCategory['based-on-interests'],
      'explore-related-topics': byCategory['explore-related-topics'],
      'discover-something-new': byCategory['discover-something-new'],
      categories,
      byCategory,
      total: categories.reduce((sum, cat) => sum + cat.items.length, 0),
      userId: uid
    };
    return result;
  }

  async function feedback(item, signal) {
    const uid = userIdOf(isObject(signal) ? signal.userId : (isObject(item) ? item.userId : null), config);
    const id = itemId(item);
    let action = '';
    let payload = signal;
    if (typeof signal === 'string') {
      action = P.deriveAction({ type: signal });
      payload = { type: signal, itemId: id };
    } else if (isObject(signal)) {
      payload = Object.assign({}, signal);
      action = P.deriveAction(payload) || P.deriveAction({ type: payload.value });
      if (!payload.itemId && id) payload.itemId = id;
    }
    let next = await loadProfile(uid);
    if (action === 'reset') {
      next = P.createEmptyProfile(config.now);
    } else if (action === 'edit') {
      next = P.applySignal(next, Object.assign({}, payload, { type: 'edit' }), config);
    } else {
      next = P.applySignal(next, payload, config);
    }
    await persistProfile(uid, next);
    return Object.assign({ ok: true, action: action || 'unknown', userId: uid, itemId: id }, P.profileSummary(next, config));
  }

  async function profileFor(userId) {
    return P.normalizeProfile(await loadProfile(userIdOf(userId, config)), config);
  }

  function why(item) {
    const id = itemId(item);
    const candidate = lastCandidates.get(id);
    if (!candidate) {
      const fallback = normalizeItem(item);
      const topics = P.topicsFromItem(fallback, config);
      return {
        itemId: id,
        category: null,
        score: 0,
        topics,
        reasons: [{ factor: 'noEvidence', weight: 0, detail: 'not in the last recommendation set' }],
        explanation: 'No recommendation evidence is available for this item yet.'
      };
    }
    const category = candidate.reasons['based-on-interests'] ? 'based-on-interests' : null;
    const reasons = candidate.reasons['based-on-interests'];
    return {
      itemId: id,
      category,
      score: round6(candidate.scores['based-on-interests']),
      topics: candidate.topics.slice(0, 12),
      reasons,
      explanation: reasons.map((reason) => reason.factor + '=' + reason.detail.split('=').pop()).join('; ')
    };
  }

  function resetProfile(userId) {
    return feedback(null, { type: 'reset', userId: userIdOf(userId, config) });
  }

  function editProfile(userId, patch) {
    return feedback(null, Object.assign({}, isObject(patch) ? patch : {}, {
      type: 'edit', userId: userIdOf(userId, config)
    }));
  }

  return {
    recommend,
    feedback,
    profileFor,
    why,
    resetProfile,
    editProfile,
    categoryIds: CATEGORY_IDS,
    config: Object.freeze({ explorationDiversity: config.explorationDiversity })
  };
}

module.exports = {
  createRecommendationEngine,
  CATEGORY_IDS,
  CATEGORY_LABELS,
  DEFAULT_CONFIG
};
