/* ============================================================================
   Research Lab: report export renderers.

   `render(report, format)` is deliberately SYNCHRONOUS and returns a plain,
   IPC-cloneable object `{ content, mimeType, filename, binary?, fallback? }`.
   Callers may call it directly or `await` it — awaiting a plain object is a
   no-op — so both styles used across the app work without a Promise-only API.

   Text formats (markdown/bibtex/ris) are pure string renders. PDF is a small
   hand-written PDF 1.4 writer (object table + xref, Helvetica/Helvetica-Bold,
   WinAnsi-safe text) so no renderer, browser or new dependency is needed.
   DOCX is a minimal Office Open XML package built with `adm-zip`, which is
   already a dependency. Both binary loaders are `require`d lazily inside
   try/catch; if a binary cannot be produced the function returns a structured
   Markdown fallback with `fallback: true` instead of a corrupt file.

   Provenance rule: bibliography entries are built ONLY from evidence records
   carried in the report. No title, author, year, DOI, URL or identifier is
   invented. An evidence id without metadata is shown as unresolved, never
   dressed up as a citation with fabricated fields.
   ========================================================================== */

'use strict';

const { EXPORT_FORMATS, oneLine } = require('./contracts');

const FORMATS = Object.freeze({
  markdown: { ext: 'md', mime: 'text/markdown; charset=utf-8' },
  pdf: { ext: 'pdf', mime: 'application/pdf' },
  docx: { ext: 'docx', mime: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' },
  bibtex: { ext: 'bib', mime: 'application/x-bibtex; charset=utf-8' },
  ris: { ext: 'ris', mime: 'application/x-research-info-systems; charset=utf-8' }
});

const ALIASES = Object.freeze({
  md: 'markdown', txt: 'markdown', text: 'markdown',
  bib: 'bibtex', 'bibtex': 'bibtex', 'ris': 'ris',
  pdf: 'pdf', doc: 'docx', docx: 'docx', word: 'docx'
});

const MAX_PDF_LINES = 6000;
const MAX_DOCX_PARAGRAPHS = 6000;

/* ------------------------------------------------------------------------- */
/* Small pure helpers                                                         */
/* ------------------------------------------------------------------------- */

function isObject(value) {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function asArray(value) {
  if (Array.isArray(value)) return value;
  if (value == null) return [];
  return [value];
}

function str(value) {
  if (value == null) return '';
  return oneLine(value);
}

function unique(list) {
  const seen = new Set();
  const out = [];
  for (const value of asArray(list)) {
    if (value == null) continue;
    const key = String(value).toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(String(value));
  }
  return out;
}

function formatOf(format) {
  const raw = str(format || EXPORT_FORMATS.MARKDOWN).toLowerCase();
  return ALIASES[raw] || (FORMATS[raw] ? raw : null);
}

function filenameOf(report, ext) {
  const title = str(report && report.title) || str(report && report.payload && report.payload.title) || 'research-report';
  const slug = title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 60);
  return `${slug || 'research-report'}.${ext}`;
}

/** Accept an array, a semicolon/' and '-separated string, or a single name. */
function authorList(value) {
  if (Array.isArray(value)) return unique(value.map(str)).filter(Boolean);
  const text = str(value);
  if (!text) return [];
  return unique(text.split(/\s+and\s+|;\s*/).map(str)).filter(Boolean);
}

function citationIds(value) {
  const ids = [];
  for (const item of asArray(value)) {
    if (item == null) continue;
    if (typeof item === 'string' || typeof item === 'number') ids.push(String(item));
    else if (isObject(item)) ids.push(str(item.evidenceId || item.id || item.key));
  }
  return unique(ids.filter(Boolean));
}

/* ------------------------------------------------------------------------- */
/* Report normalisation                                                       */
/* ------------------------------------------------------------------------- */

/** Pull real evidence metadata out of a record without inventing any field. */
function evidenceEntry(record) {
  if (!isObject(record)) {
    return { evidenceId: str(record), incomplete: true };
  }
  const meta = isObject(record.metadata) ? record.metadata : {};
  const pick = (...names) => {
    for (const name of names) {
      if (record[name] != null && str(record[name])) return str(record[name]);
      if (meta[name] != null && str(meta[name])) return str(meta[name]);
    }
    return '';
  };
  const evidenceId = pick('id', 'evidenceId', 'key', 'identifier');
  const venue = pick('journal', 'venue', 'booktitle', 'howpublished');
  const source = pick('source', 'sourceType');
  return {
    evidenceId,
    key: pick('citeKey', 'citationKey', 'key', 'identifier') || evidenceId,
    title: pick('title'),
    authors: authorList(record.authors != null ? record.authors : meta.authors),
    year: pick('year', 'date'),
    doi: pick('doi'),
    url: pick('url', 'sourceUrl'),
    identifier: pick('identifier', 'arxivId', 'isbn'),
    venue,
    source,
    abstract: pick('abstract'),
    location: isObject(record.location) ? record.location : null,
    incomplete: !evidenceId
  };
}

function normalizeReport(report) {
  const root = isObject(report) ? report : {};
  const payload = isObject(root.payload) ? root.payload : {};
  const sections = asArray(payload.sections || root.sections).filter(isObject);
  const rawRecords = asArray(
    payload.evidenceRecords || root.evidenceRecords ||
    payload.evidenceItems || root.evidenceItems ||
    payload.evidence || root.evidence
  );
  const recordMap = new Map();
  for (const record of rawRecords) {
    if (!isObject(record)) continue;
    const key = str(record.id || record.evidenceId || record.key);
    if (key) recordMap.set(key, record);
  }
  // Strings in `evidence` are ids only; resolve them against embedded records.
  const evidenceIds = unique(asArray(payload.evidence || root.evidence).map((item) =>
    typeof item === 'object' && item !== null ? str(item.id || item.evidenceId || item.key) : str(item)
  ).filter(Boolean));
  for (const id of evidenceIds) {
    if (!recordMap.has(id)) recordMap.set(id, { id });
  }
  for (const section of sections) {
    for (const id of citationIds(section.citations || section.evidence)) {
      if (!recordMap.has(id)) recordMap.set(id, { id });
    }
  }

  const bibliographySource = asArray(payload.bibliography || root.bibliography);
  const bibliography = [];
  const seen = new Set();
  const pushEntry = (entry) => {
    const id = entry.evidenceId || '';
    if (id && seen.has(id)) return;
    if (id) seen.add(id);
    bibliography.push(entry);
  };
  for (const item of bibliographySource) {
    if (typeof item === 'string') {
      const record = recordMap.get(item) || { id: item };
      pushEntry(evidenceEntry(record));
    } else if (isObject(item)) {
      const id = str(item.evidenceId || item.id || item.key);
      const record = id && recordMap.get(id);
      // Prefer the stored evidence record for bibliographic fields; keep any
      // extra fields the caller supplied that the record does not carry.
      pushEntry(record ? { ...evidenceEntry(item), ...evidenceEntry(record) } : evidenceEntry(item));
    }
  }
  if (!bibliography.length) {
    for (const record of recordMap.values()) pushEntry(evidenceEntry(record));
  }

  return {
    title: str(root.title || payload.title) || 'Research report',
    createdAt: str(root.createdAt || payload.generatedAt),
    content: typeof root.content === 'string' ? root.content : '',
    sections,
    evidenceIds,
    evidenceRecords: Array.from(recordMap.values()),
    recordMap,
    bibliography,
    payload
  };
}

/* ------------------------------------------------------------------------- */
/* Markdown                                                                   */
/* ------------------------------------------------------------------------- */

function citationSuffix(ids, text) {
  const existing = new Set();
  const re = /\[([^\]]+)\]/g;
  let match;
  while ((match = re.exec(String(text || '')))) existing.add(match[1]);
  const fresh = ids.filter((id) => !existing.has(id));
  return fresh.length ? ` ${fresh.map((id) => `[${id}]`).join('')}` : '';
}

function tableMarkdown(rows, columns) {
  const list = asArray(rows).filter(isObject);
  if (!list.length) return '';
  const keys = unique(asArray(columns).map(str)).filter((key) => list.some((row) => row[key] != null));
  const cols = keys.length ? keys : unique(list.flatMap((row) => Object.keys(row))).slice(0, 12);
  if (!cols.length) return '';
  const cell = (value) => str(value).replace(/\|/g, '\\|').replace(/\r?\n/g, ' ');
  const head = `| ${cols.map(cell).join(' | ')} |`;
  const rule = `| ${cols.map(() => '---').join(' | ')} |`;
  const body = list.map((row) => `| ${cols.map((col) => cell(row[col])).join(' | ')} |`);
  return [head, rule, ...body].join('\n');
}

function chartMarkdown(chart, index) {
  const obj = isObject(chart) ? chart : {};
  const title = str(obj.title || obj.label) || `Chart ${index + 1}`;
  const lines = [`#### ${title}`];
  const labels = asArray(obj.labels || obj.categories || obj.x);
  const series = asArray(obj.series || obj.data);
  if (labels.length || series.length) {
    const data = { type: str(obj.type) || 'bar', labels, series };
    lines.push('```json');
    lines.push(JSON.stringify(data, null, 2));
    lines.push('```');
  } else if (Array.isArray(chart)) {
    lines.push('```json');
    lines.push(JSON.stringify(chart));
    lines.push('```');
  }
  const citations = citationIds(obj.citations || obj.evidence);
  if (citations.length) lines.push(`Source evidence: ${citations.map((id) => `[${id}]`).join(' ')}`);
  return lines.join('\n');
}

function bibliographyLine(entry) {
  const id = entry.evidenceId;
  const parts = [];
  if (entry.authors && entry.authors.length) parts.push(entry.authors.join(', '));
  if (entry.year) parts.push(`(${entry.year})`);
  if (entry.title) parts.push(`${entry.title}.`);
  if (entry.venue) parts.push(`${entry.venue}.`);
  if (entry.identifier) parts.push(`${entry.identifier}.`);
  if (entry.doi) parts.push(`DOI: ${entry.doi}.`);
  if (entry.url) parts.push(entry.url);
  if (!parts.length) {
    return `- [${id || 'unknown'}] Evidence record; metadata unavailable in this export.`;
  }
  return `- [${id || 'unknown'}] ${parts.join(' ')}`;
}

function sectionMarkdown(section, index) {
  const title = str(section.title || section.heading) || str(section.id) || `Section ${index + 1}`;
  const lines = [`## ${title}`];
  const rawContent = section.content != null ? section.content : section.text;
  const citations = citationIds(section.citations || section.evidence);
  if (typeof rawContent === 'string' && rawContent.trim()) {
    const text = rawContent.trim();
    lines.push(text + citationSuffix(citations, text));
  } else if (Array.isArray(rawContent)) {
    for (const item of rawContent) {
      const text = isObject(item) ? str(item.text || item.label || item.title) : str(item);
      if (text) lines.push(`- ${text}`);
    }
    if (citations.length) lines.push(citations.map((id) => `[${id}]`).join(' '));
  }

  const table = section.rows || section.table || (Array.isArray(rawContent) ? rawContent : null);
  if (table && (section.type === 'table' || section.columns || Array.isArray(table))) {
    const rendered = tableMarkdown(table, section.columns);
    if (rendered) lines.push('', rendered);
  }

  if (section.type === 'charts' || section.charts) {
    asArray(section.charts).forEach((chart, i) => lines.push('', chartMarkdown(chart, i)));
  }

  if (section.type === 'bibliography' || section.id === 'bibliography') {
    const entries = asArray(section.entries || section.bibliography);
    if (entries.length) {
      lines.push('', ...entries.map((entry) => bibliographyLine(isObject(entry) ? evidenceEntry(entry) : { evidenceId: str(entry) })));
    }
  }

  if (!lines.slice(1).join('').trim() && citations.length) {
    lines.push(citations.map((id) => `[${id}]`).join(' '));
  }
  return lines.join('\n');
}

function renderMarkdown(report, data) {
  const lines = [`# ${data.title}`];
  if (data.createdAt) lines.push(`_Generated ${data.createdAt}_`);
  if (data.evidenceIds.length) lines.push(`_Evidence records cited: ${data.evidenceIds.length}_`);

  if (data.sections.length) {
    lines.push('');
    data.sections.forEach((section, index) => lines.push(sectionMarkdown(section, index), ''));
  } else if (data.content.trim()) {
    lines.push('', data.content.trim(), '');
  }

  lines.push('## Bibliography');
  if (data.bibliography.length) {
    for (const entry of data.bibliography) lines.push(bibliographyLine(entry));
  } else {
    lines.push('_No evidence records were available for this report; no citations are asserted._');
  }
  lines.push('');
  return lines.join('\n');
}

/* ------------------------------------------------------------------------- */
/* BibTeX and RIS                                                            */
/* ------------------------------------------------------------------------- */

function escapeLatex(value) {
  return str(value)
    .replace(/\\/g, '\\textbackslash{}')
    .replace(/([{}&%$#_])/g, '\\$1')
    .replace(/~/g, '\\textasciitilde{}')
    .replace(/\^/g, '\\textasciicircum{}');
}

function bibtexKey(entry, index) {
  const raw = str(entry.key || entry.identifier || entry.evidenceId);
  const slug = raw.replace(/[^A-Za-z0-9_-]/g, '').replace(/^[^A-Za-z]+/, '');
  return slug || `ref${index + 1}`;
}

function renderBibtex(report, data) {
  const used = new Map();
  const blocks = [];
  data.bibliography.forEach((entry, index) => {
    if (entry.incomplete && !entry.title && !entry.authors.length) return;
    const base = bibtexKey(entry, index);
    const seen = used.get(base) || 0;
    used.set(base, seen + 1);
    const key = seen === 0 ? base : `${base}${String.fromCharCode(96 + Math.min(26, seen))}`;
    const type = entry.venue ? 'article' : 'misc';
    const fields = [];
    const push = (name, value) => {
      const text = str(value);
      if (text) fields.push(`  ${name} = {${escapeLatex(text)}}`);
    };
    push('title', entry.title);
    if (entry.authors.length) fields.push(`  author = {${entry.authors.map(escapeLatex).join(' and ')}}`);
    push('year', entry.year);
    if (entry.venue) push(type === 'article' ? 'journal' : 'howpublished', entry.venue);
    push('doi', entry.doi);
    push('url', entry.url);
    push('identifier', entry.identifier);
    // Evidence identity is always preserved, even when no metadata exists.
    if (entry.evidenceId && entry.evidenceId !== key) push('note', `evidence:${entry.evidenceId}`);
    blocks.push(`@${type}{${key},\n${fields.join(',\n')}\n}`);
  });
  return `${blocks.join('\n\n')}${blocks.length ? '\n' : ''}`;
}

function renderRis(report, data) {
  const blocks = [];
  for (const entry of data.bibliography) {
    if (entry.incomplete && !entry.title && !entry.authors.length) continue;
    const lines = [`TY  - ${entry.venue ? 'JOUR' : 'GEN'}`];
    if (entry.authors.length) for (const author of entry.authors) lines.push(`AU  - ${author.replace(/\r?\n/g, ' ')}`);
    if (entry.title) lines.push(`TI  - ${entry.title.replace(/\r?\n/g, ' ')}`);
    if (entry.year) lines.push(`PY  - ${entry.year}`);
    if (entry.venue) lines.push(`JO  - ${entry.venue.replace(/\r?\n/g, ' ')}`);
    if (entry.doi) lines.push(`DO  - ${entry.doi}`);
    if (entry.url) lines.push(`UR  - ${entry.url}`);
    if (entry.identifier) lines.push(`ID  - ${entry.identifier}`);
    if (entry.evidenceId) lines.push(`AN  - evidence:${entry.evidenceId}`);
    if (entry.source) lines.push(`DB  - ${entry.source.replace(/\r?\n/g, ' ')}`);
    if (entry.abstract) lines.push(`AB  - ${entry.abstract.replace(/\r?\n/g, ' ')}`);
    lines.push('ER  - ');
    blocks.push(lines.join('\n'));
  }
  return `${blocks.join('\n\n')}${blocks.length ? '\n' : ''}`;
}

/* ------------------------------------------------------------------------- */
/* Shared plain-text line model for PDF and DOCX                             */
/* ------------------------------------------------------------------------- */

function plainLines(data) {
  const lines = [{ text: data.title, size: 18, bold: true, style: 'Heading1' }];
  if (data.createdAt) lines.push({ text: `Generated ${data.createdAt}`, size: 9, style: 'Normal' });
  if (data.evidenceIds.length) lines.push({ text: `Evidence records cited: ${data.evidenceIds.length}`, size: 9, style: 'Normal' });
  lines.push({ text: '', size: 6, style: 'Normal' });

  for (const section of data.sections) {
    lines.push({ text: str(section.title || section.id) || 'Section', size: 13, bold: true, style: 'Heading2' });
    const content = section.content != null ? section.content : section.text;
    const citations = citationIds(section.citations || section.evidence);
    if (typeof content === 'string' && content.trim()) {
      for (const paragraph of content.trim().split(/\n{1,}/)) {
        const text = str(paragraph);
        if (text) lines.push({ text: text + citationSuffix(citations, text), size: 10, style: 'Normal' });
      }
    } else if (Array.isArray(content)) {
      for (const item of content) {
        const text = isObject(item) ? str(item.text || item.label || item.title) : str(item);
        if (text) lines.push({ text: `- ${text}`, size: 10, style: 'ListParagraph' });
      }
    }
    const table = section.rows || section.table || (Array.isArray(content) ? content : null);
    if (table && (section.type === 'table' || section.columns || Array.isArray(table))) {
      const md = tableMarkdown(table, section.columns);
      if (md) for (const row of md.split('\n')) lines.push({ text: row, size: 8, style: 'Normal' });
    }
    if (section.type === 'charts' || section.charts) {
      asArray(section.charts).forEach((chart, index) => {
        const obj = isObject(chart) ? chart : {};
        lines.push({ text: str(obj.title || obj.label) || `Chart ${index + 1}`, size: 10, bold: true, style: 'Normal' });
        const labels = asArray(obj.labels || obj.categories || obj.x);
        if (labels.length) lines.push({ text: `Labels: ${labels.map(str).join(', ')}`, size: 8, style: 'Normal' });
        const series = asArray(obj.series || obj.data);
        for (const s of series) {
          const values = isObject(s) ? asArray(s.data || s.values) : asArray(s);
          lines.push({ text: `${isObject(s) ? str(s.name || s.label) : 'Series'}: ${values.map(str).join(', ')}`, size: 8, style: 'Normal' });
        }
      });
    }
    lines.push({ text: '', size: 6, style: 'Normal' });
  }

  lines.push({ text: 'Bibliography', size: 13, bold: true, style: 'Heading2' });
  if (data.bibliography.length) {
    for (const entry of data.bibliography) lines.push({ text: bibliographyLine(entry), size: 9, style: 'ListParagraph' });
  } else {
    lines.push({ text: 'No evidence records were available for this report; no citations are asserted.', size: 9, style: 'Normal' });
  }
  return lines;
}

/* ------------------------------------------------------------------------- */
/* Minimal PDF writer (no dependency)                                        */
/* ------------------------------------------------------------------------- */

const TRANSLITERATE = Object.freeze({
  '\u2018': "'", '\u2019': "'", '\u201a': ',', '\u201c': '"', '\u201d': '"',
  '\u2013': '-', '\u2014': '--', '\u2212': '-', '\u2026': '...', '\u2022': '*',
  '\u00a0': ' ', '\u2192': '->', '\u2264': '<=', '\u2265': '>=', '\u00d7': 'x',
  '\u00ad': '-', '\u200b': '', '\u00a9': '(c)', '\u00ae': '(R)', '\u2122': '(TM)'
});

function pdfSafe(value) {
  let out = '';
  for (const char of String(value == null ? '' : value)) {
    if (char === '\n' || char === '\r') { out += ' '; continue; }
    if (TRANSLITERATE[char]) { out += TRANSLITERATE[char]; continue; }
    const code = char.codePointAt(0);
    if (code < 32 || code === 127) continue;
    if (code <= 126) { out += char; continue; }
    if (code >= 0x00c0 && code <= 0x017f) {
      const folded = char.normalize('NFD').replace(/[\u0300-\u036f]/g, '');
      out += /^[\x20-\x7e]$/.test(folded) ? folded : '?';
      continue;
    }
    out += '?';
  }
  return out;
}

function pdfEscape(value) {
  return pdfSafe(value).replace(/\\/g, '\\\\').replace(/\(/g, '\\(').replace(/\)/g, '\\)');
}

function pdfWrap(text, size, width) {
  const words = pdfSafe(text).split(/\s+/).filter(Boolean);
  if (!words.length) return [''];
  const lines = [];
  let line = '';
  for (const word of words) {
    const candidate = line ? `${line} ${word}` : word;
    if (candidate.length * size * 0.5 <= width || !line) {
      line = candidate;
      while (line.length * size * 0.5 > width && line.length > 1) {
        lines.push(line.slice(0, -1));
        line = line.slice(-1);
      }
    } else {
      lines.push(line);
      line = word;
    }
  }
  if (line) lines.push(line);
  return lines;
}

function buildMinimalPdf(lines, title) {
  const PAGE_W = 595;
  const PAGE_H = 842;
  const MARGIN = 54;
  const pages = [[]];
  let y = PAGE_H - MARGIN;

  function put(item) {
    if (pages[pages.length - 1].length >= MAX_PDF_LINES) {
      pages.push([]);
      y = PAGE_H - MARGIN;
    }
    const size = Number(item.size) || 10;
    const leading = Math.round(size * 1.42);
    if (y - leading < MARGIN) {
      pages.push([]);
      y = PAGE_H - MARGIN;
    }
    if (!item.text) {
      y -= Math.round(size);
      return;
    }
    for (const segment of pdfWrap(item.text, size, PAGE_W - MARGIN * 2)) {
      if (y - leading < MARGIN) {
        pages.push([]);
        y = PAGE_H - MARGIN;
      }
      y -= leading;
      pages[pages.length - 1].push(
        `BT /${item.bold ? 'F2' : 'F1'} ${size} Tf 1 0 0 1 ${MARGIN} ${y.toFixed(2)} Tm (${pdfEscape(segment)}) Tj ET`
      );
    }
  }
  for (const line of lines.slice(0, MAX_PDF_LINES)) put(line);

  const objects = [];
  objects[0] = null; // object numbers start at 1
  const push = (body) => { objects.push(body); return objects.length - 1; };
  push('<< /Type /Catalog /Pages 2 0 R >>');                     // 1
  const pagesObj = push('');                                      // 2
  const pageIds = [];
  const contentIds = [];
  for (let i = 0; i < pages.length; i += 1) {
    pageIds.push(push(''));
    contentIds.push(push(''));
  }
  const fontRegular = push('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>');
  const fontBold = push('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>');
  const infoObj = push(`<< /Title (${pdfEscape(title)}) /Producer (Flipbook Research Lab) /Creator (Flipbook Research Lab) >>`);

  objects[pagesObj] = `<< /Type /Pages /Kids [${pageIds.map((id) => `${id} 0 R`).join(' ')}] /Count ${pageIds.length} >>`;
  pageIds.forEach((id, index) => {
    objects[id] = `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${PAGE_W} ${PAGE_H}] ` +
      `/Resources << /Font << /F1 ${fontRegular} 0 R /F2 ${fontBold} 0 R >> >> /Contents ${contentIds[index]} 0 R >>`;
  });
  contentIds.forEach((id, index) => {
    const stream = `${pages[index].join('\n')}\n`;
    objects[id] = `<< /Length ${Buffer.byteLength(stream, 'latin1')} >>\nstream\n${stream}endstream`;
  });

  const chunks = [Buffer.from('%PDF-1.4\n%\xE2\xE3\xCF\xD3\n', 'latin1')];
  let length = chunks[0].length;
  const offsets = new Array(objects.length);
  for (let i = 1; i < objects.length; i += 1) {
    offsets[i] = length;
    const chunk = Buffer.from(`${i} 0 obj\n${objects[i]}\nendobj\n`, 'latin1');
    chunks.push(chunk);
    length += chunk.length;
  }
  let xref = `xref\n0 ${objects.length}\n0000000000 65535 f \n`;
  for (let i = 1; i < objects.length; i += 1) {
    xref += `${String(offsets[i]).padStart(10, '0')} 00000 n \n`;
  }
  const trailer = `${xref}trailer\n<< /Size ${objects.length} /Root 1 0 R /Info ${infoObj} 0 R >>\nstartxref\n${length}\n%%EOF\n`;
  chunks.push(Buffer.from(trailer, 'latin1'));
  return Buffer.concat(chunks);
}

/* ------------------------------------------------------------------------- */
/* Minimal DOCX (Office Open XML zip via the existing adm-zip dependency)     */
/* ------------------------------------------------------------------------- */

function xml(text) {
  return String(text == null ? '' : text)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;')
    .replace(/[\x00-\x08\x0B\x0C\x0E-\x1F]/g, '');
}

const CONTENT_TYPES = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
  '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
  '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
  '<Default Extension="xml" ContentType="application/xml"/>' +
  '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>' +
  '<Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/>' +
  '</Types>';

const ROOT_RELS = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
  '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
  '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>' +
  '</Relationships>';

const DOC_RELS = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
  '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
  '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>' +
  '</Relationships>';

const STYLES = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
  '<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">' +
  '<w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Calibri" w:hAnsi="Calibri"/><w:sz w:val="22"/></w:rPr></w:rPrDefault></w:docDefaults>' +
  '<w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/></w:style>' +
  '<w:style w:type="paragraph" w:styleId="Heading1"><w:name w:val="heading 1"/><w:basedOn w:val="Normal"/><w:rPr><w:b/><w:sz w:val="36"/></w:rPr></w:style>' +
  '<w:style w:type="paragraph" w:styleId="Heading2"><w:name w:val="heading 2"/><w:basedOn w:val="Normal"/><w:rPr><w:b/><w:sz w:val="28"/></w:rPr></w:style>' +
  '<w:style w:type="paragraph" w:styleId="ListParagraph"><w:name w:val="List Paragraph"/><w:basedOn w:val="Normal"/></w:style>' +
  '</w:styles>';

function buildMinimalDocx(lines) {
  // Lazy load: adm-zip is an existing dependency, never required for text or
  // PDF exports. A failure here is reported as a fallback, never as a crash.
  const AdmZip = require('adm-zip');
  const paragraphs = lines.slice(0, MAX_DOCX_PARAGRAPHS).map((line) => {
    const style = ['Heading1', 'Heading2', 'ListParagraph'].includes(line.style) ? line.style : 'Normal';
    const bold = line.bold && style === 'Normal' ? '<w:rPr><w:b/></w:rPr>' : '';
    return `<w:p><w:pPr><w:pStyle w:val="${style}"/></w:pPr><w:r>${bold}<w:t xml:space="preserve">${xml(line.text)}</w:t></w:r></w:p>`;
  });
  const document = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
    '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>' +
    paragraphs.join('') +
    '<w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1134" w:right="1134" w:bottom="1134" w:left="1134"/></w:sectPr>' +
    '</w:body></w:document>';

  const zip = new AdmZip();
  zip.addFile('[Content_Types].xml', Buffer.from(CONTENT_TYPES, 'utf8'));
  zip.addFile('_rels/.rels', Buffer.from(ROOT_RELS, 'utf8'));
  zip.addFile('word/document.xml', Buffer.from(document, 'utf8'));
  zip.addFile('word/_rels/document.xml.rels', Buffer.from(DOC_RELS, 'utf8'));
  zip.addFile('word/styles.xml', Buffer.from(STYLES, 'utf8'));
  return zip.toBuffer();
}

/* ------------------------------------------------------------------------- */
/* Public render                                                             */
/* ------------------------------------------------------------------------- */

function fallback(report, requested, data, reason) {
  return {
    content: renderMarkdown(report, data),
    mimeType: FORMATS.markdown.mime,
    filename: filenameOf(report, FORMATS.markdown.ext),
    fallback: true,
    requestedFormat: requested,
    reason: str(reason) || 'Binary renderer unavailable'
  };
}

/**
 * Render an intelligence report to an export artifact.
 *
 * @param {object} report a stored report (`{ title, content, payload, ... }`)
 * @param {string} format one of markdown|pdf|docx|bibtex|ris (aliases accepted)
 * @returns {{content: string|Buffer, mimeType: string, filename: string,
 *            binary?: boolean, fallback?: boolean, requestedFormat?: string,
 *            reason?: string}}
 */
function render(report, format) {
  const data = normalizeReport(report);
  const requested = str(format || EXPORT_FORMATS.MARKDOWN).toLowerCase();
  const key = formatOf(format);

  if (!key) return fallback(report, requested, data, `Unsupported export format: ${requested || 'empty'}`);

  if (key === EXPORT_FORMATS.MARKDOWN) {
    return {
      content: renderMarkdown(report, data),
      mimeType: FORMATS.markdown.mime,
      filename: filenameOf(report, FORMATS.markdown.ext)
    };
  }
  if (key === EXPORT_FORMATS.BIBTEX) {
    return {
      content: renderBibtex(report, data),
      mimeType: FORMATS.bibtex.mime,
      filename: filenameOf(report, FORMATS.bibtex.ext)
    };
  }
  if (key === EXPORT_FORMATS.RIS) {
    return {
      content: renderRis(report, data),
      mimeType: FORMATS.ris.mime,
      filename: filenameOf(report, FORMATS.ris.ext)
    };
  }
  if (key === EXPORT_FORMATS.PDF) {
    try {
      const content = buildMinimalPdf(plainLines(data), data.title);
      return {
        content,
        mimeType: FORMATS.pdf.mime,
        filename: filenameOf(report, FORMATS.pdf.ext),
        binary: true
      };
    } catch (err) {
      return fallback(report, requested, data, err && err.message);
    }
  }
  if (key === EXPORT_FORMATS.DOCX) {
    try {
      const content = buildMinimalDocx(plainLines(data));
      return {
        content,
        mimeType: FORMATS.docx.mime,
        filename: filenameOf(report, FORMATS.docx.ext),
        binary: true
      };
    } catch (err) {
      return fallback(report, requested, data, err && err.message);
    }
  }
  return fallback(report, requested, data, 'No renderer for format');
}

module.exports = {
  render,
  // Exposed for unit checks and for callers that prefer an explicit promise.
  renderAsync: (report, format) => Promise.resolve(render(report, format)),
  normalizeReport,
  evidenceEntry,
  renderMarkdown,
  renderBibtex,
  renderRis,
  buildMinimalPdf,
  buildMinimalDocx,
  FORMATS
};
