/* ============================================================================
   main/search/query.js — Query understanding.

   One place that turns the string a reader typed into the four things the rest
   of the engine needs:

     1. a boolean tree (AND / OR / NOT / phrases / near-groups),
     2. field directives (`author:`, `tag:`, `folder:`, `type:`, `page:` ...),
     3. a compiled FTS5 MATCH expression for the strict pass and a relaxed one
        for the recall pass,
     4. the natural-language residue that the semantic channel expands.

   Everything here is pure: no database, no I/O. That is what makes the parser
   testable on its own and lets the renderer run the same syntax highlighter.
   ========================================================================== */

'use strict';

const { tokenize, fold, STOPWORDS } = require('../text/search');

/** Field aliases → canonical filter key. Anything not listed is a bare term. */
const FIELD_ALIASES = Object.freeze({
  title: 'title',
  t: 'title',
  author: 'author',
  by: 'author',
  tag: 'tag',
  tags: 'tag',
  folder: 'folder',
  dir: 'folder',
  path: 'folder',
  type: 'format',
  format: 'format',
  ext: 'format',
  kind: 'kind',
  section: 'kind',
  page: 'page',
  isbn: 'isbn',
  doi: 'doi',
  publisher: 'publisher',
  subject: 'subject',
  category: 'category',
  after: 'after',
  before: 'before',
  year: 'year',
  status: 'status',
  cloud: 'availability'
});

const OPERATORS = new Set(['AND', 'OR', 'NOT', 'and', 'or', 'not']);
const NEGATION_PREFIX = '-';

/** Split on whitespace but keep quoted runs and `field:"two words"` intact. */
function lex(raw) {
  const out = [];
  let i = 0;
  const src = String(raw == null ? '' : raw);
  while (i < src.length) {
    const ch = src[i];
    if (/\s|,/.test(ch)) { i += 1; continue; }
    if (ch === '(' || ch === ')') { out.push({ type: 'paren', value: ch }); i += 1; continue; }
    if (ch === '"') {
      const end = src.indexOf('"', i + 1);
      const value = end === -1 ? src.slice(i + 1) : src.slice(i + 1, end);
      out.push({ type: 'phrase', value: value.trim() });
      i = end === -1 ? src.length : end + 1;
      continue;
    }
    // A run of non-space, non-quote characters, possibly `field:"with spaces"`.
    let j = i;
    let text = '';
    let quoted = false;
    while (j < src.length) {
      const c = src[j];
      if (c === '"') {
        const end = src.indexOf('"', j + 1);
        text += end === -1 ? src.slice(j + 1) : src.slice(j + 1, end);
        j = end === -1 ? src.length : end + 1;
        quoted = true;
        continue;
      }
      if (/\s/.test(c) || c === ',' || c === '(' || c === ')') break;
      text += c;
      j += 1;
    }
    i = j;
    if (!text) continue;

    if (/^(AND|OR|NOT)$/i.test(text)) { out.push({ type: 'op', value: text.toUpperCase() }); continue; }

    let negated = false;
    if (text.startsWith(NEGATION_PREFIX) && text.length > 1) {
      negated = true;
      text = text.slice(1);
    }

    const fieldMatch = /^([a-zA-Z_]+):(.*)$/.exec(text);
    if (fieldMatch && FIELD_ALIASES[fieldMatch[1].toLowerCase()] && fieldMatch[2] !== '') {
      out.push({
        type: 'field',
        field: FIELD_ALIASES[fieldMatch[1].toLowerCase()],
        value: fieldMatch[2],
        negated,
        quoted
      });
      continue;
    }

    if (quoted) out.push({ type: 'phrase', value: text, negated });
    else out.push({ type: 'term', value: text, negated });
  }
  return out;
}

function stemOf(text) {
  const tokens = tokenize(text);
  return tokens.length ? tokens[0] : fold(text);
}

function ftsQuote(text) {
  return `"${String(text).replace(/"/g, '""')}"`;
}

/**
 * Parse into a normalised plan.
 *
 * @param {string} raw
 * @param {object} filters  filters coming from the UI (merged, UI wins on ties)
 */
function parseQuery(raw, filters = {}) {
  const src = String(raw == null ? '' : raw).trim();
  const tokens = lex(src);

  const plan = {
    raw: src,
    terms: [],          // { text, stem, negated, group }
    phrases: [],        // { text, negated, group }
    sequence: [],       // ordered positive units with the operator in front
    weak: [],           // stopwords, used only if nothing stronger survives
    negations: [],
    filters: {},
    groups: 1,
    hasBoolean: false,
    semanticText: ''
  };

  // ---- group bookkeeping -------------------------------------------------
  // A group is an OR-alternative set of positive units. Without an explicit
  // OR everything lands in group 0 and is ANDed, which is the precision-first
  // reading of a search box. `a OR b c` becomes (a OR b) AND c, matching what
  // most people mean and what FTS5 can express directly.
  // ---- boolean sequence --------------------------------------------------
  // Each positive unit remembers the operator in front of it, because that is
  // exactly what FTS5 can express. AND binds tighter than OR in FTS5, which is
  // also how people read `a AND b OR c`, so no tree rewrite is needed.
  let pendingOp = 'AND';

  const pushTerm = (node) => {
    const text = String(node.value || '').trim();
    if (!text) return;
    if (node.negated) {
      plan.negations.push(text);
      return;
    }
    const isPhrase = node.type === 'phrase' || (node.quoted && text.includes(' '));
    if (!isPhrase && STOPWORDS.has(fold(text)) && !node.quoted) {
      // "how do you observe galaxies" must not retrieve the whole library on the
      // strength of "how" and "you". Function words are held back, and only
      // restored if the query is nothing but function words.
      plan.weak.push(text);
      pendingOp = 'AND';
      return;
    }
    if (isPhrase) {
      plan.phrases.push({ text, group: plan.sequence.length, negated: false });
      plan.sequence.push({ kind: 'phrase', text, op: plan.sequence.length ? pendingOp : 'AND' });
    } else {
      for (const part of text.split(/\s+/).filter(Boolean)) {
        plan.terms.push({ text: part, stem: stemOf(part), group: plan.sequence.length, negated: false });
        plan.sequence.push({ kind: 'term', text: part, op: plan.sequence.length ? pendingOp : 'AND' });
      }
    }
    pendingOp = 'AND';
    if (plan.sequence.length > 1) plan.groups = 2;
  };

  for (const node of tokens) {
    if (node.type === 'op') {
      plan.hasBoolean = true;
      if (node.value === 'OR') pendingOp = 'OR';
      else if (node.value === 'NOT') plan.expectNegation = true;
      else pendingOp = 'AND';
      continue;
    }
    if (node.type === 'paren') continue;
    if (node.type === 'field') {
      if (node.negated) {
        plan.filters[`not_${node.field}`] = node.value;
        continue;
      }
      if (node.field === 'page') {
        plan.filters.page = Number(node.value) || null;
        continue;
      }
      if (node.field === 'after') { plan.filters.after = node.value; continue; }
      if (node.field === 'before') { plan.filters.before = node.value; continue; }
      plan.filters[node.field] = node.value;
      continue;
    }
    if (plan.expectNegation) {
      plan.expectNegation = false;
      plan.negations.push(node.value);
      continue;
    }
    pushTerm(node);
  }

  // A query made only of function words ("the and of") is a query about those
  // words, so give the reader what they typed rather than an empty page.
  if (!plan.sequence.length && plan.weak.length) {
    const words = plan.weak;
    plan.weak = [];
    for (const word of words) pushTerm({ type: 'term', value: word });
  }

  // ---- explicit UI filters win over nothing: they are ANDed on top --------
  for (const [key, value] of Object.entries(filters || {})) {
    if (value == null || value === '' || value === 'all' || (Array.isArray(value) && !value.length)) continue;
    if (key === 'query') continue;
    plan.filters[key] = value;
  }

  plan.semanticText = [
    ...plan.terms.map((t) => t.text),
    ...plan.phrases.map((p) => p.text)
  ].join(' ');

  return plan;
}

/** One positive unit rendered as FTS5. */
function unitToFts(unit) {
  if (unit.kind === 'phrase') return ftsQuote(unit.text);
  return `${ftsQuote(unit.text)}*`;
}

function groupsToFts(units, joiner) {
  const byGroup = new Map();
  for (const unit of units) {
    const list = byGroup.get(unit.group || 0) || [];
    list.push(unitToFts(unit));
    byGroup.set(unit.group || 0, list);
  }
  const branches = [];
  for (const [, list] of [...byGroup.entries()].sort((a, b) => a[0] - b[0])) {
    branches.push(list.length > 1 ? `(${list.join(' AND ')})` : list[0]);
  }
  if (!branches.length) return '';
  if (branches.length === 1) return branches[0];
  return branches.join(joiner === 'OR' ? ' OR ' : ' AND ');
}


/**
 * Two MATCH expressions: `strict` keeps the reader's boolean structure, `relaxed`
 * ORs everything so a query that only half-matches still retrieves something.
 */
function compile(plan) {
  const units = plan.sequence || [];
  if (!units.length) {
    return { strict: '', relaxed: '', hasUnits: false, units: [] };
  }
  const parts = units.map((unit, index) => {
    const expression = unitToFts(unit);
    return index === 0 ? expression : `${unit.op === 'OR' ? 'OR' : 'AND'} ${expression}`;
  });
  const strict = parts.length > 1 ? `(${parts.join(' ')})` : parts[0];
  const relaxed = units.length > 1 ? units.map(unitToFts).join(' OR ') : '';
  return {
    strict,
    relaxed: relaxed === strict ? '' : relaxed,
    hasUnits: true,
    units
  };
}

/** Terms for the negative filter, folded. */
function negationTerms(plan) {
  const out = [];
  for (const text of plan.negations) {
    for (const token of tokenize(text)) out.push(token);
  }
  return [...new Set(out)];
}

/**
 * Turn a raw query into a display-safe description of what was understood,
 * used by the palette's "how this was read" strip.
 */
function describe(plan) {
  const parts = [];
  if (plan.phrases.length) parts.push(`${plan.phrases.length} phrase${plan.phrases.length > 1 ? 's' : ''}`);
  if (plan.terms.length) parts.push(`${plan.terms.length} term${plan.terms.length > 1 ? 's' : ''}`);
  if (plan.negations.length) parts.push(`${plan.negations.length} excluded`);
  const filterKeys = Object.keys(plan.filters).filter((k) => !k.startsWith('not_'));
  if (filterKeys.length) parts.push(filterKeys.map((k) => `${k}:${plan.filters[k]}`).join(' '));
  return parts.join(' · ');
}

module.exports = { parseQuery, compile, describe, negationTerms, lex, ftsQuote, FIELD_ALIASES };
