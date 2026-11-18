/* ============================================================================
   Citations for arXiv papers.

   The rule this file exists to obey: never invent a field. arXiv does not give
   every paper a journal reference or a DOI, and a citation that prints a made-up
   volume number is worse than one that stops at the preprint. So a missing DOI
   is absent from every format rather than rendered as an empty placeholder, and
   `hasJournalRef`/`hasDoi` are reported alongside the text so a UI can say what
   was not available instead of quietly implying it was.
   ========================================================================== */

const { oneLine } = require('./atom');

const MONTHS = ['Jan.', 'Feb.', 'Mar.', 'Apr.', 'May', 'Jun.', 'Jul.', 'Aug.', 'Sept.', 'Oct.', 'Nov.', 'Dec.'];

function asDate(value) {
  if (!value) return null;
  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? null : d;
}

function authorList(author) {
  const raw = Array.isArray(author) ? author : String(author || '').split(/\s*,\s*(?=[A-Z])/);
  return raw.map((name) => oneLine(name)).filter(Boolean);
}

/** "Ashish Vaswani" -> { first: 'Ashish', last: 'Vaswani' } */
function splitName(name) {
  const clean = oneLine(name);
  if (!clean) return { first: '', last: '', full: '' };
  const parts = clean.split(/\s+/);
  if (parts.length === 1) return { first: '', last: parts[0], full: clean };
  return { first: parts.slice(0, -1).join(' '), last: parts[parts.length - 1], full: clean };
}

function initials(first) {
  return String(first || '')
    .split(/\s+/)
    .filter(Boolean)
    .map((word) => `${word[0]}.`)
    .join(' ');
}

/** BibTeX-safe identifier fragment. */
function keyPart(value) {
  return String(value || '')
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^A-Za-z0-9]/g, '');
}

function citationKey(paper) {
  const authors = authorList(paper.author);
  const first = authors.length ? splitName(authors[0]).last : groupOf(paper);
  const year = (asDate(paper.published) || new Date()).getUTCFullYear();
  const word = keyPart(String(oneLine(paper.title) || 'paper').split(/\s+/)
    .filter((w) => w.length > 3 && !/^(the|and|for|with|from|using|toward|towards|into|that|this)$/i.test(w))
    .slice(0, 2)
    .join(''));
  const key = `${keyPart(first) || 'arxiv'}${year}${word || keyPart(String(paper.arxivId || '').replace(/[^0-9]/g, ''))}`;
  return key || `arxiv${year}`;
}

function groupOf(paper) {
  const cat = String(paper.primaryCategory || '');
  return cat ? cat.split('.')[0] : 'arxiv';
}

function yearOf(paper, which = 'published') {
  const d = asDate(which === 'updated' ? paper.updated : paper.published);
  return d ? d.getUTCFullYear() : null;
}

/** "Vaswani, A., Shazeer, N., & Parmar, N." (APA 7, up to 20 authors). */
function apaAuthors(author) {
  const names = authorList(author).map(splitName);
  if (!names.length) return '';
  const formatted = names.slice(0, 20).map((n) => (n.first ? `${n.last}, ${initials(n.first)}` : n.last));
  if (formatted.length === 1) return formatted[0];
  if (formatted.length === 2) return `${formatted[0]}, & ${formatted[1]}`;
  return `${formatted.slice(0, -1).join(', ')}, & ${formatted[formatted.length - 1]}`;
}

/** "Vaswani, Ashish, Noam Shazeer, and Niki Parmar." (Chicago-ish) */
function chicagoAuthors(author) {
  const names = authorList(author).map(splitName);
  if (!names.length) return '';
  if (names.length === 1) return names[0].full;
  const first = names[0].first ? `${names[0].last}, ${names[0].first}` : names[0].last;
  const rest = names.slice(1).map((n) => n.full);
  if (rest.length === 1) return `${first}, and ${rest[0]}`;
  return `${first}, ${rest.slice(0, -1).join(', ')}, and ${rest[rest.length - 1]}`;
}

function bibtexAuthors(author) {
  const names = authorList(author).map(splitName);
  if (!names.length) return '';
  return names.map((n) => (n.first ? `${n.last}, ${n.first}` : n.last)).join(' and ');
}

function bibtex(paper) {
  const fields = [];
  const seen = new Set();
  const push = (key, value) => {
    if (value == null || value === '') return;
    if (seen.has(key)) return; // one field per name: BibTeX silently keeps the last
    seen.add(key);
    fields.push(`  ${key.padEnd(14)}= {${value}}`);
  };
  push('author', bibtexAuthors(paper.author));
  push('title', `{${oneLine(paper.title)}}`);
  push('year', yearOf(paper));
  push('eprint', paper.arxivId);
  push('archivePrefix', 'arXiv');
  if (paper.primaryCategory) push('primaryClass', paper.primaryCategory);
  if (paper.doi) push('doi', paper.doi);
  if (paper.journalRef) push('journal', oneLine(paper.journalRef));
  // One note carries every extra fact, because a second `note` would be dropped.
  const notes = [];
  if (paper.version) notes.push(`arXiv:${paper.arxivId}v${paper.version}`);
  if (paper.updated && yearOf(paper, 'updated') !== yearOf(paper)) notes.push(`revised ${yearOf(paper, 'updated')}`);
  push('note', notes.join('; '));
  if (paper.absUrl) push('url', paper.absUrl);
  const type = paper.journalRef ? 'article' : 'misc';
  return `@${type}{${citationKey(paper).toLowerCase()},\n${fields.join(',\n')}\n}`;
}

function apa(paper) {
  const authors = apaAuthors(paper.author);
  const year = yearOf(paper) || 'n.d.';
  const title = oneLine(paper.title);
  const version = paper.version ? ` (Version ${paper.version})` : '';
  const parts = [`${authors || 'arXiv'} (${year}). ${title}${version}. arXiv.`];
  if (paper.doi) parts.push(`https://doi.org/${String(paper.doi).replace(/^https?:\/\/doi\.org\//, '')}`);
  else if (paper.absUrl) parts.push(paper.absUrl);
  if (paper.journalRef) parts.push(`Published in ${oneLine(paper.journalRef)}.`);
  return parts.join(' ');
}

function mla(paper) {
  const authors = authorList(paper.author).map(splitName);
  let names = '';
  if (authors.length === 1) names = authors[0].full;
  else if (authors.length === 2) names = `${authors[0].full}, and ${authors[1].full}`;
  else if (authors.length > 2) names = `${authors[0].full}, et al`;
  const title = oneLine(paper.title);
  const year = yearOf(paper) || '';
  const id = paper.arxivId ? `arXiv:${paper.arxivId}${paper.version ? `v${paper.version}` : ''}` : 'arXiv';
  return `${names ? `${names}. ` : ''}"${title}." ${id}, ${year}. ${paper.absUrl || ''}`.trim();
}

function plainText(paper, format = 'text') {
  const authors = authorList(paper.author).join(', ');
  const year = yearOf(paper);
  const bits = [];
  if (authors) bits.push(authors);
  if (year) bits.push(`(${year})`);
  bits.push(oneLine(paper.title));
  if (paper.arxivId) bits.push(`arXiv:${paper.arxivId}${paper.version ? `v${paper.version}` : ''}`);
  if (paper.primaryCategory) bits.push(`[${paper.primaryCategory}]`);
  if (paper.doi) bits.push(`doi:${paper.doi}`);
  if (paper.journalRef) bits.push(oneLine(paper.journalRef));
  if (paper.absUrl) bits.push(paper.absUrl);
  return bits.join(format === 'mla' ? '. ' : ' ') + (format === 'mla' ? '' : '.');
}

function ris(paper) {
  const names = authorList(paper.author).map(splitName);
  const lines = ['TY  - GEN'];
  for (const n of names) lines.push(`AU  - ${n.last}${n.first ? `, ${n.first}` : ''}`);
  lines.push(`TI  - ${oneLine(paper.title)}`);
  const d = asDate(paper.published);
  if (d) {
    lines.push(`PY  - ${d.getUTCFullYear()}`);
    lines.push(`DA  - ${d.toISOString().slice(0, 10)}`);
  }
  if (paper.arxivId) {
    lines.push(`AN  - arXiv:${paper.arxivId}${paper.version ? `v${paper.version}` : ''}`);
    lines.push('PB  - arXiv');
    lines.push(`M1  - arXiv:${paper.arxivId}${paper.version ? `v${paper.version}` : ''}`);
  }
  if (paper.primaryCategory) lines.push(`KW  - ${paper.primaryCategory}`);
  if (paper.doi) lines.push(`DO  - ${paper.doi}`);
  if (paper.journalRef) lines.push(`JO  - ${oneLine(paper.journalRef)}`);
  if (paper.absUrl) lines.push(`UR  - ${paper.absUrl}`);
  if (paper.abstract) lines.push(`AB  - ${oneLine(paper.abstract)}`);
  lines.push('ER  - ');
  return lines.join('\n');
}

function cslJson(paper) {
  const names = authorList(paper.author).map(splitName);
  const obj = {
    type: paper.journalRef ? 'article-journal' : 'article',
    title: oneLine(paper.title),
    author: names.map((n) => ({ family: n.last, given: n.first })),
    issued: (() => {
      const d = asDate(paper.published);
      return d ? { 'date-parts': [[d.getUTCFullYear(), d.getUTCMonth() + 1, d.getUTCDate()]] } : undefined;
    })(),
    'container-title': 'arXiv',
    publisher: 'arXiv',
    URL: paper.absUrl || undefined,
    DOI: paper.doi || undefined,
    number: paper.arxivId ? `arXiv:${paper.arxivId}${paper.version ? `v${paper.version}` : ''}` : undefined,
    keyword: Array.isArray(paper.categories) && paper.categories.length ? paper.categories.join(', ') : paper.primaryCategory,
    abstract: paper.abstract ? oneLine(paper.abstract) : undefined,
    'journal-ref': paper.journalRef || undefined
  };
  for (const key of Object.keys(obj)) if (obj[key] === undefined) delete obj[key];
  return JSON.stringify(obj, null, 2);
}

/**
 * Build a citation in one of the supported formats.
 *
 * Returns the text plus what arXiv actually supplied, so a caller can show
 * "DOI not available" instead of leaving an empty slot the reader has to
 * interpret.
 */
function buildCitation(paper, format = 'bibtex') {
  const clean = {
    arxivId: String(paper.arxivId || ''),
    version: paper.version == null ? null : Number(paper.version),
    title: oneLine(paper.title),
    author: paper.author,
    published: paper.published || null,
    updated: paper.updated || null,
    journalRef: paper.journalRef ? oneLine(paper.journalRef) : '',
    doi: paper.doi ? oneLine(paper.doi) : '',
    primaryCategory: paper.primaryCategory || '',
    categories: Array.isArray(paper.categories) ? paper.categories : [],
    abstract: paper.abstract || '',
    absUrl: paper.absUrl || (paper.arxivId ? `https://arxiv.org/abs/${paper.arxivId}` : ''),
    pdfUrl: paper.pdfUrl || (paper.arxivId ? `https://arxiv.org/pdf/${paper.arxivId}` : '')
  };

  const label = String(format || 'bibtex').toLowerCase();
  let text;
  switch (label) {
    case 'bibtex':
    case 'bib':
      text = bibtex(clean);
      break;
    case 'apa':
      text = apa(clean);
      break;
    case 'mla':
      text = mla(clean);
      break;
    case 'ris':
      text = ris(clean);
      break;
    case 'csl':
    case 'csl-json':
    case 'json':
      text = cslJson(clean);
      break;
    case 'text':
    case 'plain':
    default:
      text = plainText(clean);
      break;
  }

  return {
    format: label,
    text,
    key: citationKey(clean),
    arxivId: clean.arxivId,
    version: clean.version,
    absUrl: clean.absUrl,
    pdfUrl: clean.pdfUrl,
    doi: clean.doi || null,
    doiUrl: clean.doi ? `https://doi.org/${String(clean.doi).replace(/^https?:\/\/doi\.org\//, '')}` : null,
    journalRef: clean.journalRef || null,
    hasDoi: !!clean.doi,
    hasJournalRef: !!clean.journalRef,
    // Truthful about provenance: arXiv publishes the preprint, so a citation of
    // it should not claim a venue it does not have.
    venue: clean.journalRef || 'arXiv preprint',
    year: yearOf(clean)
  };
}

module.exports = {
  buildCitation,
  citationKey,
  apa,
  mla,
  bibtex,
  ris,
  cslJson,
  plainText,
  authorList,
  splitName,
  MONTHS
};