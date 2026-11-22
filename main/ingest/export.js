/* ============================================================================
   Research Ingest: exporting a collection.

   Six formats, one source of truth. Everything written here comes from the
   session view the service computed from the database — there is no second
   copy of the metadata and no field that was invented for the export.

   The rules that make an export trustworthy:

     * **a field that does not exist is absent.** A missing DOI produces no
       `doi = {}` line, because an empty field is a claim that the value is
       empty. The RIS writer omits the tag; the CSV writer leaves the cell empty
       and says so in the manifest.
     * **every paper keeps its provenance.** Source URL, final PDF URL,
       SHA-256 and the verification verdict travel with the citation, so a
       reader can re-check any line of the bibliography.
     * **the reading order is exported as an argument.** The roadmap carries the
       rationale for each position, not just a list.
     * **the rejects are exported too.** A report that hides what could not be
       retrieved is a sales document, not a research record.
   ========================================================================== */

const { escapeLatex } = require('../quelle/bibtex');
const { READING_STAGES } = require('./contracts');

const MANIFEST_SCHEMA = 1;

/** A one-line, deterministic value: no newlines in a cell or a field. */
function oneLine(value) {
  return String(value == null ? '' : value).replace(/\s+/g, ' ').trim();
}

function authorList(document) {
  return Array.isArray(document.authors) ? document.authors.map(oneLine).filter(Boolean) : [];
}

/** A citation key that survives being used as a file name: Surname2021word. */
function citeKeyFor(document, index) {
  const authors = authorList(document);
  const surname = (authors.length ? authors[0].split(/\s+/).pop() : 'Anon') || 'Anon';
  const year = document.year || 'nd';
  const word = String(document.title || '')
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .split(/\s+/)
    .filter((token) => token.length > 3)[0] || 'paper';
  const cleaned = `${surname}${year}${word}`.replace(/[^A-Za-z0-9]/g, '');
  return cleaned || `ref${index + 1}`;
}

/** Make keys unique without changing the first one: He2016deep, He2016deepa… */
function uniqueKeys(papers) {
  const used = new Map();
  return papers.map((paper, index) => {
    const base = citeKeyFor(paper, index);
    const seen = used.get(base) || 0;
    used.set(base, seen + 1);
    if (seen === 0) return base;
    return `${base}${String.fromCharCode(96 + Math.min(26, seen))}`;
  });
}

function bibtex(document, key) {
  const type = document.venue ? 'article' : (document.arxivId ? 'misc' : 'misc');
  const fields = [];
  const push = (name, value) => {
    const text = oneLine(value);
    if (text) fields.push(`  ${name} = {${escapeLatex(text)}}`);
  };
  push('title', document.title);
  const authors = authorList(document);
  if (authors.length) fields.push(`  author = {${authors.map(escapeLatex).join(' and ')}}`);
  if (document.year) fields.push(`  year = {${document.year}}`);
  if (document.venue) push(type === 'article' ? 'journal' : 'howpublished', document.venue);
  push('doi', document.doi);
  if (document.arxivId) {
    push('eprint', document.arxivId);
    fields.push('  archivePrefix = {arXiv}');
  }
  push('url', document.sourceUrl || document.pdfUrl);
  if (document.publisher) push('publisher', document.publisher);
  push('note', document.note);
  return `@${type}{${key},\n${fields.join(',\n')}\n}`;
}

function ris(document) {
  const lines = ['TY  - JOUR'];
  const authors = authorList(document);
  for (const author of authors) lines.push(`AU  - ${author}`);
  if (document.title) lines.push(`TI  - ${oneLine(document.title)}`);
  if (document.year) lines.push(`PY  - ${document.year}`);
  if (document.venue) lines.push(`JO  - ${oneLine(document.venue)}`);
  if (document.doi) lines.push(`DO  - ${oneLine(document.doi)}`);
  if (document.sourceUrl || document.pdfUrl) lines.push(`UR  - ${oneLine(document.sourceUrl || document.pdfUrl)}`);
  if (document.arxivId) lines.push(`AN  - arXiv:${oneLine(document.arxivId)}`);
  if (document.abstract) lines.push(`AB  - ${oneLine(document.abstract)}`);
  if (document.note) lines.push(`N1  - ${oneLine(document.note)}`);
  lines.push('ER  - ', '');
  return lines.join('\n');
}

/** RFC 4180: quote every field that could contain a delimiter, quote or break. */
function csvCell(value) {
  const text = oneLine(value);
  if (!/[",\n\r]/.test(text)) return text;
  return `"${text.replace(/"/g, '""')}"`;
}

const CSV_COLUMNS = [
  ['title', (d) => d.title],
  ['authors', (d) => authorList(d).join('; ')],
  ['year', (d) => d.year],
  ['venue', (d) => d.venue],
  ['doi', (d) => d.doi],
  ['arxiv_id', (d) => d.arxivId],
  ['stage', (d) => d.stage],
  ['position', (d) => d.position],
  ['status', (d) => d.status],
  ['acquisition', (d) => d.acquisition],
  ['source', (d) => d.source],
  ['source_url', (d) => d.sourceUrl],
  ['pdf_url', (d) => d.pdfUrl],
  ['sha256', (d) => d.sha256],
  ['bytes', (d) => d.bytes],
  ['pages', (d) => d.pageCount],
  ['verified', (d) => (d.verified ? 'yes' : 'no')],
  ['reject_reason', (d) => d.rejectReason],
  ['note', (d) => d.note]
];

function papersOf(session) {
  const documents = Array.isArray(session.documents) ? session.documents : [];
  const queue = (session.queue && session.queue.items) || [];
  const byDocument = new Map(queue.map((item) => [item.documentId, item]));
  return documents
    .map((document) => {
      const item = byDocument.get(document.id) || null;
      return {
        ...document,
        stage: (item && item.stage) || document.stage || null,
        position: item ? item.position : (document.position == null ? null : document.position),
        note: item ? item.note : null,
        queueStatus: item ? item.status : null,
        rationale: (item && item.rationale) || document.rationale || null
      };
    })
    .sort((a, b) => {
      const stageA = stageOrder(a.stage);
      const stageB = stageOrder(b.stage);
      if (stageA !== stageB) return stageA - stageB;
      const posA = a.position == null ? 9999 : a.position;
      const posB = b.position == null ? 9999 : b.position;
      return posA - posB;
    });
}

function stageOrder(stageId) {
  const stage = READING_STAGES.find((entry) => entry.id === stageId);
  return stage ? stage.order : 99;
}

function manifest(session, generatedAt) {
  const papers = papersOf(session);
  const stages = READING_STAGES.map((stage) => ({
    id: stage.id,
    label: stage.label,
    hint: stage.hint,
    count: papers.filter((paper) => paper.stage === stage.id).length
  }));
  return JSON.stringify({
    schema: MANIFEST_SCHEMA,
    generatedAt,
    generator: 'Flipbook Research Ingest',
    session: {
      id: session.id,
      title: session.title,
      status: session.status,
      createdAt: session.createdAt,
      completedAt: session.completedAt || null,
      collection: session.collection || null,
      anchor: session.anchor || null,
      order: session.order || null,
      counters: session.counters || {}
    },
    stages,
    papers: papers.map((paper) => ({
      title: paper.title,
      authors: authorList(paper),
      year: paper.year || null,
      venue: paper.venue || null,
      doi: paper.doi || null,
      arxivId: paper.arxivId || null,
      abstract: paper.abstract || null,
      status: paper.status,
      acquisition: paper.acquisition,
      source: paper.source || null,
      sourceLabel: paper.sourceLabel || null,
      sourceUrl: paper.sourceUrl || null,
      pdfUrl: paper.pdfUrl || null,
      file: paper.filePath || null,
      sha256: paper.sha256 || null,
      bytes: paper.bytes == null ? null : Number(paper.bytes),
      mime: paper.mime || null,
      pageCount: paper.pageCount == null ? null : Number(paper.pageCount),
      verification: paper.verification || null,
      rejectReason: paper.rejectReason || null,
      rejectDetail: paper.rejectDetail || null,
      stage: paper.stage || null,
      position: paper.position == null ? null : Number(paper.position),
      rationale: paper.rationale || null,
      queueStatus: paper.queueStatus || null,
      note: paper.note || null,
      candidates: (paper.candidates || []).map((candidate) => ({
        source: candidate.source,
        url: candidate.url,
        kind: candidate.kind,
        tier: candidate.tier,
        openAccess: Boolean(candidate.openAccess)
      }))
    })),
    rejects: papers
      .filter((paper) => ['failed', 'skipped', 'metadata-only'].includes(paper.status))
      .map((paper) => ({
        title: paper.title,
        doi: paper.doi || null,
        reason: paper.rejectReason || paper.status,
        detail: paper.rejectDetail || null
      }))
  }, null, 2);
}

function bibtexDocument(session) {
  const papers = papersOf(session).filter((paper) => paper.status !== 'skipped');
  const header = `% ${oneLine(session.title)}\n% Exported from Flipbook Research Ingest, ${new Date().toISOString().slice(0, 10)}\n% ${papers.length} record${papers.length === 1 ? '' : 's'}\n`;
  const keys = uniqueKeys(papers);
  return `${header}\n${papers.map((paper, index) => bibtex(paper, keys[index])).join('\n\n')}\n`;
}

function risDocument(session) {
  const papers = papersOf(session).filter((paper) => paper.status !== 'skipped');
  return papers.map(ris).join('\n');
}

function csvDocument(session) {
  const papers = papersOf(session);
  const header = CSV_COLUMNS.map(([name]) => name).join(',');
  const rows = papers.map((paper) => CSV_COLUMNS.map(([, get]) => csvCell(get(paper))).join(','));
  return `${[header, ...rows].join('\r\n')}\r\n`;
}

function bibliographyBlock(papers) {
  const lines = [];
  for (const paper of papers) {
    const authors = authorList(paper);
    const authorText = authors.length > 3 ? `${authors.slice(0, 3).join(', ')} et al.` : authors.join(', ');
    const pieces = [
      authorText ? `${authorText}.` : '',
      paper.year ? `(${paper.year}).` : '',
      oneLine(paper.title) ? `${oneLine(paper.title)}.` : '',
      paper.venue ? `${oneLine(paper.venue)}.` : '',
      paper.doi ? `https://doi.org/${oneLine(paper.doi)}` : (paper.sourceUrl ? oneLine(paper.sourceUrl) : '')
    ].filter(Boolean);
    lines.push(pieces.join(' '));
  }
  return lines;
}

function markdownReport(session, generatedAt) {
  const papers = papersOf(session);
  const lines = [];
  lines.push(`# ${oneLine(session.title)}`);
  lines.push('');
  lines.push(`Research collection exported from Flipbook on ${generatedAt.slice(0, 10)}.`);
  lines.push('');
  if (session.anchor && session.anchor.title) {
    lines.push(`**Open paper:** ${oneLine(session.anchor.title)}`);
    lines.push('');
  }
  if (session.order && session.order.disclosure) {
    lines.push(`**Reading order:** ${oneLine(session.order.disclosure)}`);
    lines.push('');
  }
  lines.push('## Collection');
  lines.push('');
  lines.push('| # | Paper | Year | Status | Full text |');
  lines.push('| --- | --- | --- | --- | --- |');
  papers.forEach((paper, index) => {
    const fullText = paper.filePath ? 'yes' : (paper.acquisition === 'metadata' ? 'metadata only' : 'no');
    lines.push(`| ${index + 1} | ${oneLine(paper.title)} | ${paper.year || '—'} | ${paper.status} | ${fullText} |`);
  });
  lines.push('');

  lines.push('## Reading roadmap');
  lines.push('');
  for (const stage of READING_STAGES) {
    const stagePapers = papers.filter((paper) => paper.stage === stage.id);
    if (!stagePapers.length) continue;
    lines.push(`### Stage ${stage.order} — ${stage.label}`);
    lines.push('');
    lines.push(stage.hint);
    lines.push('');
    for (const paper of stagePapers) {
      lines.push(`**${oneLine(paper.title)}**${paper.year ? ` (${paper.year})` : ''}`);
      lines.push('');
      if (paper.rationale) {
        if (paper.rationale.why) lines.push(`- **Why here:** ${oneLine(paper.rationale.why)}`);
        if (paper.rationale.prerequisites) lines.push(`- **Before reading:** ${oneLine(paper.rationale.prerequisites)}`);
        if (paper.rationale.focus) lines.push(`- **Focus on:** ${oneLine(paper.rationale.focus)}`);
        if (paper.rationale.connectsToPrevious) lines.push(`- **Connects to:** ${oneLine(paper.rationale.connectsToPrevious)}`);
        if (paper.rationale.lookForNext) lines.push(`- **Sets up:** ${oneLine(paper.rationale.lookForNext)}`);
      }
      if (paper.note) lines.push(`- **Note:** ${oneLine(paper.note)}`);
      if (paper.sourceUrl) lines.push(`- **Source:** ${paper.sourceUrl}`);
      lines.push('');
    }
  }

  lines.push('## Citations');
  lines.push('');
  const citations = bibliographyBlock(papers.filter((paper) => paper.status !== 'skipped'));
  citations.forEach((citation, index) => lines.push(`${index + 1}. ${citation}`));
  lines.push('');

  const rejects = papers.filter((paper) => ['failed', 'skipped', 'metadata-only'].includes(paper.status));
  lines.push('## Not retrieved');
  lines.push('');
  if (!rejects.length) {
    lines.push('Every paper in this collection has a verified full text.');
  } else {
    lines.push('These papers are part of the collection but could not be retrieved. The reason is recorded, not guessed.');
    lines.push('');
    lines.push('| Paper | Reason | Detail |');
    lines.push('| --- | --- | --- |');
    for (const paper of rejects) {
      const reason = paper.rejectReason || paper.status;
      lines.push(`| ${oneLine(paper.title)} | ${reason} | ${oneLine(paper.rejectDetail || '')} |`);
    }
  }
  lines.push('');
  lines.push('---');
  lines.push('');
  lines.push('*Reading order, stages and rationales are Flipbook’s analysis of this collection. They are an argument from the recorded signals, not a measurement.*');
  lines.push('');
  return lines.join('\n');
}

function roadmap(session, generatedAt) {
  const papers = papersOf(session);
  const lines = [];
  lines.push(`# Reading roadmap — ${oneLine(session.title)}`);
  lines.push('');
  lines.push(`Generated ${generatedAt.slice(0, 10)}. ${session.order && session.order.disclosure ? oneLine(session.order.disclosure) : 'Ordered from citation, method and year signals.'}`);
  lines.push('');
  let total = 0;
  for (const stage of READING_STAGES) {
    const stagePapers = papers.filter((paper) => paper.stage === stage.id);
    if (!stagePapers.length) continue;
    lines.push(`## Stage ${stage.order} — ${stage.label}`);
    lines.push('');
    for (const paper of stagePapers) {
      total += 1;
      const done = paper.queueStatus === 'completed' ? 'x' : ' ';
      lines.push(`- [${done}] **${oneLine(paper.title)}**${paper.year ? ` (${paper.year})` : ''}`);
      if (paper.rationale && paper.rationale.why) lines.push(`  - Why here: ${oneLine(paper.rationale.why)}`);
      if (paper.rationale && paper.rationale.focus) lines.push(`  - Focus: ${oneLine(paper.rationale.focus)}`);
      if (paper.note) lines.push(`  - Note: ${oneLine(paper.note)}`);
      if (!paper.filePath) lines.push(`  - No full text: ${paper.rejectReason || 'metadata only'}`);
    }
    lines.push('');
  }
  lines.push(`---`);
  lines.push('');
  lines.push(`${total} paper${total === 1 ? '' : 's'} in ${READING_STAGES.filter((stage) => papers.some((paper) => paper.stage === stage.id)).length} stage(s).`);
  lines.push('');
  return lines.join('\n');
}

const FORMATS = {
  manifest: { label: 'Collection manifest (JSON)', extension: 'json', mime: 'application/json', build: manifest, filename: () => 'research-collection.json' },
  bibtex: { label: 'BibTeX', extension: 'bib', mime: 'application/x-bibtex', build: bibtexDocument, filename: () => 'research-collection.bib' },
  ris: { label: 'RIS', extension: 'ris', mime: 'application/x-research-info-systems', build: risDocument, filename: () => 'research-collection.ris' },
  csv: { label: 'CSV', extension: 'csv', mime: 'text/csv', build: csvDocument, filename: () => 'research-collection.csv' },
  markdown: { label: 'Markdown research report', extension: 'md', mime: 'text/markdown', build: markdownReport, filename: () => 'research-report.md' },
  roadmap: { label: 'Reading roadmap', extension: 'md', mime: 'text/markdown', build: roadmap, filename: () => 'reading-roadmap.md' }
};

function createExporter() {
  /**
   * @param {string} format
   * @param {object} collection - { session, generatedAt }
   */
  function build(format, collection = {}) {
    const entry = FORMATS[format];
    if (!entry) return { ok: false, error: `Unknown export format “${format}”.`, code: 'unknown-format' };
    const session = collection.session || {};
    const generatedAt = collection.generatedAt || new Date().toISOString();
    let content;
    try {
      content = entry.build(session, generatedAt);
    } catch (err) {
      return { ok: false, error: `The ${entry.label} export could not be built: ${err && err.message}`, code: 'export-failed' };
    }
    const slug = oneLine(session.title || 'research').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 60) || 'research';
    return {
      ok: true,
      format,
      label: entry.label,
      extension: entry.extension,
      mime: entry.mime,
      filename: `${slug}-${entry.filename()}`.replace(/-research-collection/, '-collection').replace(/-research-report/, '-report').replace(/-reading-roadmap/, '-roadmap'),
      content,
      bytes: Buffer.byteLength(content, 'utf8'),
      count: Array.isArray(session.documents) ? session.documents.length : 0,
      generatedAt
    };
  }

  return { build, formats: Object.keys(FORMATS), citeKeyFor, oneLine };
}

module.exports = { createExporter, FORMATS, citeKeyFor, csvCell, MANIFEST_SCHEMA };
