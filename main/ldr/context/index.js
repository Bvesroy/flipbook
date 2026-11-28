/* ============================================================================
   Local Deep Research bridge — deterministic context assembly.

   Pure, synchronous, dependency-free helpers that turn a list of findings into
   a bounded text blob for a prompt. No model is called and nothing is fetched.
   Every public function is defensive: bad input degrades to a sane empty value
   instead of throwing.
   ========================================================================== */

'use strict';

const STOPWORDS = new Set(('a an and are as at be been but by can could did do does for from had has have how i if in into is it its me my no not of on or our she so than that the their them then there these they this to was we were what when where which who why will with would you your').split(' '));
const MIN_SNIPPET_CHARS = 40;
const NEAR_DUPLICATE_JACCARD = 0.9;

function isObject(value) {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function number(value, fallback) {
  const n = Number(value);
  return Number.isFinite(n) ? n : fallback;
}

function cleanText(value, max) {
  return String(value == null ? '' : value)
    .replace(/[\u0000-\u001f\u007f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, max);
}

// Token estimate = ceil(chars / 4). This is an ESTIMATE, not a tokenizer count:
// no tokenizer is loaded and no model call is made. It is a fast, roughly
// conservative proxy used only for budgeting, so real counts may differ.
function estimateTokens(text) {
  return Math.ceil(String(text == null ? '' : text).length / 4);
}

function tokensToChars(budget) {
  return Math.max(0, Math.floor(number(budget, 0))) * 4;
}

/** Cut a string so that estimateTokens(result) <= budget. */
function sliceByTokens(text, budget) {
  try {
    const str = String(text == null ? '' : text);
    const maxChars = tokensToChars(budget);
    if (str.length <= maxChars) return str;
    let cut = str.slice(0, maxChars);
    const boundary = Math.max(cut.lastIndexOf(' '), cut.lastIndexOf('\n'));
    if (boundary >= Math.floor(maxChars * 0.7)) cut = cut.slice(0, boundary);
    return cut;
  } catch (_) {
    return '';
  }
}

function tokenize(text) {
  return String(text == null ? '' : text).toLowerCase().match(/[a-z0-9]+/g) || [];
}

function queryTerms(query) {
  const kept = tokenize(query).filter((t) => t.length >= 2 && !STOPWORDS.has(t));
  return Array.from(new Set(kept.length ? kept : tokenize(query)));
}

function contentTokens(text) {
  const set = new Set();
  for (const token of tokenize(text)) {
    if (token.length >= 2 && !STOPWORDS.has(token)) set.add(token);
  }
  return set;
}

function isNearDuplicate(tokens, others) {
  if (!tokens.size) return false;
  for (const other of others) {
    if (!other.size) continue;
    const smaller = tokens.size <= other.size ? tokens : other;
    const larger = tokens.size <= other.size ? other : tokens;
    let shared = 0;
    for (const token of smaller) if (larger.has(token)) shared += 1;
    const union = tokens.size + other.size - shared;
    if (union > 0 && shared / union >= NEAR_DUPLICATE_JACCARD) return true;
  }
  return false;
}

/** Timestamp from common fields. Deliberately no Date.now(): ranking stays deterministic. */
function toTimestamp(value) {
  if (value == null) return null;
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) return null;
    return value < 1e12 ? value * 1000 : value;
  }
  if (typeof value === 'string') {
    const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(value.trim());
    if (match) return Date.UTC(+match[1], +match[2] - 1, +match[3]);
    const parsed = Date.parse(value);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

function findingTime(finding) {
  return toTimestamp(finding.publishedAt != null ? finding.publishedAt
    : finding.date != null ? finding.date
      : finding.timestamp);
}

/**
 * Deterministic lexical score in [0,1]: term frequency (capped), a title boost,
 * a coverage component and a small recency boost relative to the newest item
 * in the set. Ties break on original order. Inputs are never mutated.
 */
function rank(findings, query) {
  try {
    const list = Array.isArray(findings) ? findings.filter(isObject) : [];
    const terms = queryTerms(query);
    const stamps = list.map(findingTime);
    const known = stamps.filter((t) => t != null);
    const minT = known.length ? Math.min.apply(null, known) : 0;
    const maxT = known.length ? Math.max.apply(null, known) : 0;

    const decorated = list.map((finding, idx) => {
      let score;
      if (terms.length) {
        const titleCounts = new Map();
        for (const token of tokenize(finding.title)) titleCounts.set(token, (titleCounts.get(token) || 0) + 1);
        const bodyCounts = new Map();
        for (const token of tokenize(finding.snippet != null ? finding.snippet : finding.text)) {
          bodyCounts.set(token, (bodyCounts.get(token) || 0) + 1);
        }
        let raw = 0;
        let matched = 0;
        for (const term of terms) {
          const inBody = Math.min(bodyCounts.get(term) || 0, 8);
          const inTitle = Math.min(titleCounts.get(term) || 0, 4);
          raw += inBody + inTitle * 2; // title boost
          if (inBody || inTitle) matched += 1;
        }
        const tf = raw / (raw + 6);
        const coverage = matched / terms.length;
        const stamp = stamps[idx];
        const recency = stamp == null || maxT === minT ? 0 : 0.15 * ((stamp - minT) / (maxT - minT));
        score = Math.min(1, tf * 0.85 + coverage * 0.15 + recency);
      } else {
        const given = number(finding.score, 0);
        score = Math.max(0, Math.min(1, given));
      }
      return { finding, idx, score };
    });

    decorated.sort((a, b) => b.score - a.score || a.idx - b.idx);
    return decorated.map((entry) => Object.assign({}, entry.finding, { score: entry.score }));
  } catch (_) {
    return [];
  }
}

function blockHead(item) {
  const title = item.title || 'Untitled source';
  const source = item.source || '';
  const url = item.url || '';
  const meta = source || url ? 'Source: ' + source + (source && url ? ' — ' : '') + url : '';
  return meta ? title + '\n' + meta : title;
}

function formatBlock(item) {
  const head = blockHead(item);
  return item.snippet ? head + '\n' + item.snippet : head;
}

/** Rank, dedupe near-identical snippets, then fit within a token budget. */
function prepare(findings, query, budget, reservedChars) {
  const ranked = rank(findings, query);
  const charCap = Math.max(0, tokensToChars(budget) - Math.max(0, number(reservedChars, 0)));
  const items = [];
  const included = [];
  const truncated = [];
  const dropped = [];
  const seen = [];
  let duplicates = 0;
  let used = 0;

  ranked.forEach((finding, idx) => {
    const id = finding.id != null ? String(finding.id) : 'f' + idx;
    const snippet = String(finding.snippet == null ? '' : finding.snippet);
    const tokens = contentTokens(snippet);

    if (isNearDuplicate(tokens, seen)) {
      duplicates += 1;
      dropped.push(id);
      return;
    }
    if (tokens.size) seen.push(tokens);

    const item = {
      id,
      title: String(finding.title == null ? '' : finding.title),
      url: String(finding.url == null ? '' : finding.url),
      source: String(finding.source == null ? '' : finding.source),
      snippet,
      score: number(finding.score, 0)
    };
    const separator = items.length ? 2 : 0;
    const block = formatBlock(item);

    if (!snippet) {
      if (used + separator + block.length <= charCap) {
        used += separator + block.length;
        items.push(item);
        included.push(id);
      } else {
        dropped.push(id);
      }
      return;
    }

    const overhead = blockHead(item).length + 1 + separator; // +1 for the newline before the snippet
    const allowance = charCap - used - overhead;
    if (allowance >= MIN_SNIPPET_CHARS) {
      const kept = sliceByTokens(snippet, Math.floor(allowance / 4));
      used += overhead + kept.length;
      items.push(Object.assign({}, item, { snippet: kept }));
      included.push(id);
      if (kept.length < snippet.length) truncated.push(id);
    } else {
      dropped.push(id);
    }
  });

  return { items, included, truncated, dropped, duplicates };
}

function buildPrefix(query, book) {
  const lines = [];
  const q = cleanText(query, 500);
  if (q) lines.push('Research query: ' + q);
  if (isObject(book)) {
    const title = cleanText(book.title, 300);
    const authors = cleanText(Array.isArray(book.authors) ? book.authors.join(', ') : book.authors, 300);
    if (title) lines.push('Book: ' + title);
    if (authors) lines.push('Authors: ' + authors);
  }
  return lines.length ? lines.join('\n') + '\n\n' : '';
}

function emptyStats() {
  return { tokensEstimate: 0, sources: 0, dropped: 0 };
}

function createContextBuilder(options) {
  let maxTokens = 6000;
  let tokenBudget = 200000;
  try {
    const opts = isObject(options) ? options : {};
    maxTokens = Math.max(0, Math.floor(number(opts.maxTokens, 6000)));
    tokenBudget = Math.max(0, Math.floor(number(opts.tokenBudget, 200000)));
  } catch (_) {
    /* keep the defaults */
  }

  function buildContext(params) {
    try {
      const input = isObject(params) ? params : {};
      const query = typeof input.query === 'string' ? input.query : '';
      let budget = Math.min(maxTokens, tokenBudget);
      if (input.maxChars != null) {
        budget = Math.min(budget, Math.floor(Math.max(0, number(input.maxChars, 0)) / 4));
      }
      budget = Math.max(0, budget);

      const prefix = buildPrefix(query, input.book);
      const blockBudget = Math.max(0, budget - estimateTokens(prefix));
      const prepared = prepare(input.findings, query, blockBudget, 0);
      const text = prefix + prepared.items.map(formatBlock).join('\n\n');

      return {
        text,
        included: prepared.included,
        truncated: prepared.truncated,
        stats: {
          tokensEstimate: estimateTokens(text),
          sources: prepared.included.length,
          dropped: prepared.dropped.length
        }
      };
    } catch (_) {
      return { text: '', included: [], truncated: [], stats: emptyStats() };
    }
  }

  function compressFindings(findings, budget, query) {
    try {
      const cap = Math.max(0, number(budget, maxTokens));
      const prepared = prepare(findings, typeof query === 'string' ? query : '', cap, 0);
      return {
        items: prepared.items,
        included: prepared.included,
        truncated: prepared.truncated,
        dropped: prepared.dropped,
        stats: {
          tokensEstimate: prepared.items.reduce((sum, item) => sum + estimateTokens(formatBlock(item)), 0),
          sources: prepared.included.length,
          dropped: prepared.dropped.length,
          duplicates: prepared.duplicates
        }
      };
    } catch (_) {
      return { items: [], included: [], truncated: [], dropped: [], stats: Object.assign(emptyStats(), { duplicates: 0 }) };
    }
  }

  return {
    buildContext,
    rank,
    sliceByTokens,
    compressFindings,
    estimateTokens,
    maxTokens,
    tokenBudget
  };
}

module.exports = { createContextBuilder, rank, sliceByTokens, estimateTokens };
