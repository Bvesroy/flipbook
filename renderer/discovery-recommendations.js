(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) root.DiscoveryRecommendations = api;
})(typeof window !== 'undefined' ? window : (typeof globalThis !== 'undefined' ? globalThis : null), function () {
  'use strict';

  const DAY_MS = 24 * 60 * 60 * 1000;
  const STOPWORDS = new Set((
    'about after all also although always among an and another any are around as at ' +
    'based been before being between both but by can cannot could did do does doing ' +
    'down during each either enough especially every few first for from further get ' +
    'got had has have having he her here hers herself him himself his how i if in ' +
    'into is it its just like many may maybe me might more most much must neither ' +
    'new no nor not of off on once only onto or other our ours out over own same ' +
    'she should since so some such than that the their them then there these they ' +
    'this those through to too under until up upon us very was we were what when ' +
    'where which while who whom why will with within without would you your yours ' +
    'research ' +
    'study studies paper papers article articles introduction analysis review results ' +
    'approach method methods model models system systems new using'
  ).split(/\s+/));

  function timestamp(value) {
    if (typeof value === 'number' && Number.isFinite(value)) return value;
    const parsed = Date.parse(String(value || ''));
    return Number.isFinite(parsed) ? parsed : null;
  }

  function words(value) {
    const text = Array.isArray(value) ? value.join(' ') : String(value || '');
    return (text.toLocaleLowerCase().match(/[\p{L}\p{N}][\p{L}\p{N}-]{2,}/gu) || [])
      .map((word) => word.replace(/^-+|-+$/g, ''))
      .filter((word) => word.length >= 3 && !STOPWORDS.has(word));
  }

  function itemText(item) {
    const value = item && typeof item === 'object' ? item : {};
    return [
      value.title,
      value.abstract,
      value.description,
      value.extract,
      value.subject,
      value.category,
      value.genre,
      value.domain,
      value.primaryCategory,
      value.categories,
      value.subjects,
      value.keywords,
      value.tags,
      value.query
    ].filter(Boolean).join(' ');
  }

  function freshness(value, now, halfLifeDays = 120) {
    const at = timestamp(value);
    if (at == null) return 0.55;
    const age = Math.max(0, now - at);
    return Math.exp(-age / (halfLifeDays * DAY_MS));
  }

  function recordWeight(kind, record) {
    const item = record && typeof record === 'object' ? record : { title: record };
    if (kind === 'saved') return 2.2;
    if (kind === 'reading') {
      const minutes = Math.max(0, Number(item.totalActiveMs || item.activeMs) || 0) / 60000;
      const sessions = Math.max(0, Number(item.sessionCount || item.sessions) || 0);
      const progress = Math.max(0, Math.min(1, Number(item.progressPercent || item.progress) || 0));
      return 1.15 + Math.min(1.2, Math.log1p(minutes) / 3) + Math.min(0.9, Math.log1p(sessions) / 2) + progress * 0.45;
    }
    if (kind === 'browsing') return 0.8;
    if (kind === 'searches') return 0.9;
    if (kind === 'viewed') return 1.25 + Math.min(0.8, Math.max(0, Number(item.viewCount) - 1) * 0.12);
    if (kind === 'library') return 0.65;
    return 0.7;
  }

  function recordsOf(values) {
    if (!Array.isArray(values)) return [];
    return values.slice(0, 120).filter(Boolean);
  }

  function buildProfile(activity = {}, now = Date.now()) {
    const weights = new Map();
    let signalCount = 0;
    const kinds = ['reading', 'saved', 'viewed', 'searches', 'browsing', 'library'];

    for (const kind of kinds) {
      const records = recordsOf(activity[kind]);
      for (const record of records) {
        const item = record && typeof record === 'object' ? record : { title: record };
        const terms = new Set(words(itemText(item)));
        if (!terms.size) continue;
        signalCount += 1;
        const when = item.lastReadAt || item.last_read_at || item.savedAt || item.viewedAt || item.timestamp || item.date;
        const signal = recordWeight(kind, item) * freshness(when, now, kind === 'reading' ? 180 : 90);
        const titleTerms = new Set(words(item.title || item.query));
        for (const term of terms) {
          const titleBoost = titleTerms.has(term) ? 1.45 : 1;
          weights.set(term, (weights.get(term) || 0) + signal * titleBoost);
        }
      }
    }

    const topics = Array.from(weights, ([term, weight]) => ({ term, weight }))
      .sort((a, b) => b.weight - a.weight || a.term.localeCompare(b.term))
      .slice(0, 24);

    return {
      topics,
      signalCount,
      updatedAt: now,
      totalWeight: topics.reduce((sum, topic) => sum + topic.weight, 0)
    };
  }

  function queryFromProfile(profile, limit = 4) {
    const topics = profile && Array.isArray(profile.topics) ? profile.topics : [];
    return topics.slice(0, Math.max(1, Math.min(6, Number(limit) || 4)))
      .map((topic) => typeof topic === 'string' ? topic : topic && topic.term)
      .filter(Boolean)
      .join(' ')
      .slice(0, 180);
  }

  function overlapScore(item, profile) {
    const topics = profile && Array.isArray(profile.topics) ? profile.topics : [];
    if (!topics.length) return 0;
    const itemTerms = new Set(words(itemText(item)));
    let matched = 0;
    const total = topics.slice(0, 18).reduce((sum, topic) => {
      const term = typeof topic === 'string' ? topic : topic && topic.term;
      const weight = typeof topic === 'string' ? 1 : Math.max(0, Number(topic.weight) || 0);
      if (!term) return sum;
      if (itemTerms.has(term)) matched += weight;
      return sum + weight;
    }, 0);
    return total > 0 ? Math.min(1, matched / total * Math.min(2.2, 1 + itemTerms.size / 18)) : 0;
  }

  function rankItems(items, profile, options = {}) {
    const now = Number.isFinite(Number(options.now)) ? Number(options.now) : Date.now();
    const mode = options.mode === 'novelty' ? 'novelty' : 'interest';
    const excluded = new Set(Array.isArray(options.excludeIds) ? options.excludeIds.map(String) : []);
    return (Array.isArray(items) ? items : [])
      .filter((item) => item && item.title && !excluded.has(String(item.id || item.title)))
      .map((item) => {
        const interest = overlapScore(item, profile);
        const recent = freshness(item.published || item.publicationDate || item.updatedAt || item.year, now, 365);
        const score = mode === 'novelty'
          ? (1 - interest) * 0.72 + recent * 0.28
          : interest * 0.84 + recent * 0.16;
        return {
          ...item,
          recommendationScore: Math.round(score * 1000) / 1000,
          recommendationOverlap: Math.round(interest * 1000) / 1000,
          recommendationReason: interest > 0.18
            ? 'Matches topics in your reading and saved items'
            : mode === 'novelty' ? 'A newer topic outside your usual reading' : 'Recently published in a nearby field'
        };
      })
      .sort((a, b) => b.recommendationScore - a.recommendationScore || String(a.title).localeCompare(String(b.title)));
  }

  return { buildProfile, queryFromProfile, rankItems, words, itemText };
});