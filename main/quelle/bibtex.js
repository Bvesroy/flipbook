/* ============================================================================
   BibTeX export.

   Quelle emits JSON and CSL-JSON; BibTeX is the one citation format it does not
   produce, and the one most reference managers still import. The serializer
   lives here so the rule set is in one place:

   - Only fields the record actually has are written. A missing year produces no
     `year = {}` line, because a BibTeX entry that claims an empty year is worse
     than one that omits it.
   - Every value is escaped for LaTeX: `&`, `%`, `$`, `#`, `_` and friends are
     literal text in a title and special characters in TeX. The title keeps its
     capitalisation by being brace-protected, which is what `--` in BibTeX means.
   - The entry key is Quelle's CiteKey when present, falling back to a locally
     derived key, and is always reduced to `[A-Za-z0-9]` because a key becomes a
     file name in half the tools that read it.
   ========================================================================== */

const ENTRY_TYPES = {
  article: 'article',
  preprint: 'misc',
  book: 'book',
  'book-chapter': 'incollection',
  web: 'misc',
  media: 'misc'
};

/** The LaTeX characters that must not reach a `.bib` file unescaped. */
const LATEX_MAP = {
  '\\': '\\textbackslash{}',
  '{': '\\{',
  '}': '\\}',
  '&': '\\&',
  '%': '\\%',
  $: '\\$',
  '#': '\\#',
  _: '\\_',
  '~': '\\textasciitilde{}',
  '^': '\\textasciicircum{}'
};

function escapeLatex(value) {
  return String(value == null ? '' : value)
    // A literal backslash must be handled before the characters it introduces;
    // a single pass over the character class does that, because the replacement
    // is inserted into the output, not re-scanned.
    .replace(/[\\{}&%$#_~^]/g, (ch) => LATEX_MAP[ch]);
}

/** Collapse whitespace so a field is always one line. */
function oneLine(value) {
  return String(value == null ? '' : value).replace(/\s+/g, ' ').trim();
}

function safeKey(record) {
  const raw = record.citekey || record.citationKey || '';
  const clean = String(raw).replace(/[^A-Za-z0-9]/g, '');
  if (clean) return clean;
  const surname = (record.authors && record.authors[0] && record.authors[0].name || '')
    .split(/\s+/)
    .filter(Boolean)
    .pop() || 'Unknown';
  const family = surname.replace(/[^A-Za-z0-9]/g, '') || 'Unknown';
  return `${family}${record.year || 'ND'}`;
}

/**
 * Serialise a normalized record as one BibTeX entry.
 *
 * Returns `{ bibtex, key, entryType, fields }` so the caller can show what was
 * written without re-parsing the text.
 */
function toBibtex(record) {
  if (!record || !record.title) {
    const err = new Error('A citation needs at least a title.');
    err.code = 'invalid';
    throw err;
  }
  const entryType = ENTRY_TYPES[record.kind] || 'misc';
  const key = safeKey(record);
  const fields = [];

  const push = (name, value) => {
    const clean = oneLine(value);
    if (!clean) return;
    fields.push([name, clean]);
  };

  // Title is brace-protected as a whole so BibTeX styles do not lowercase the
  // proper nouns inside it.
  fields.push(['title', null]);
  const authorNames = (record.authors || []).map((a) => oneLine(a.name)).filter(Boolean);
  push('author', authorNames.join(' and '));
  if (record.year) push('year', String(record.year));
  if (entryType === 'article') {
    push('journal', record.venue);
  } else if (entryType === 'book') {
    push('publisher', record.publisher);
  } else if (entryType === 'incollection') {
    push('booktitle', record.venue || record.publisher);
    push('publisher', record.publisher);
  } else {
    push('howpublished', record.venue || record.publisher);
  }
  push('volume', record.journalVolume);
  push('number', record.journalIssue);
  push('pages', record.pageRange ? String(record.pageRange).replace(/-/g, '--') : null);
  if (entryType !== 'book' && entryType !== 'incollection') push('publisher', record.publisher);
  if (record.edition) push('edition', record.edition);
  if (record.isbn13 || record.isbn10) push('isbn', record.isbn13 || record.isbn10);
  push('doi', record.doi);
  push('url', record.sourceUrl || record.pdfUrl);
  if (record.arxivId) {
    push('eprint', record.arxivId);
    push('archiveprefix', 'arXiv');
  }
  if (record.abstract) push('abstract', record.abstract);

  const lines = [`@${entryType}{${key},`];
  for (const [name, value] of fields) {
    if (name === 'title') {
      lines.push(`  title = {{${escapeLatex(oneLine(record.title))}}},`);
      continue;
    }
    lines.push(`  ${name} = {${escapeLatex(value)}},`);
  }
  const last = lines.length - 1;
  lines[last] = lines[last].replace(/,$/, '');
  lines.push('}');

  return {
    bibtex: lines.join('\n'),
    key,
    entryType,
    fields: fields.filter(([name]) => name !== 'title').map(([name]) => name)
  };
}

module.exports = { toBibtex, escapeLatex, safeKey, ENTRY_TYPES };
