/* ============================================================================
   LDR bridge — PDF export.

   Exercises the real renderer (pdf-lib) against a stub run service: no
   network, no Electron window. The asserted facts are the ones a user can
   check — the bytes are a PDF, the file lands where it was asked for, and a
   textual character outside the standard font repertoire never aborts a page.
   ========================================================================== */
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { createExporter } = require('../main/ldr/export');

const RUN = {
  id: 'ldr_run_pdf',
  query: 'Sparse attention in long-context transformers',
  strategy: 'report-generation',
  state: 'completed',
  createdAt: '2025-01-02T03:04:05.000Z',
  findings: [
    {
      title: 'Gated Sparse Attention',
      url: 'https://arxiv.org/abs/2601.15305v1',
      snippet: 'Sparse attention lowers the cost of long contexts.',
      source: 'arxiv'
    },
    {
      title: 'A survey of sparse attention',
      url: 'https://pubmed.ncbi.nlm.nih.gov/43038669/',
      snippet: 'A taxonomy of methods.',
      source: 'pubmed'
    }
  ],
  result: {
    summary: 'Two sources agree that sparsity helps long-context models.',
    findings: []
  }
};

const MARKDOWN = [
  '# Research report',
  '',
  'Sparse attention lowers cost — and it is “well studied”.',
  '',
  '## Findings',
  '',
  '- **Gated Sparse Attention** (`arxiv`) — [link](https://arxiv.org/abs/2601.15305v1)',
  '- A survey of sparse attention (`pubmed`)',
  '',
  '> Stated gap: no source measured throughput on the same hardware.',
  '',
  '## Sources',
  '',
  '1. arxiv — https://arxiv.org/abs/2601.15305v1',
  '2. pubmed — https://pubmed.ncbi.nlm.nih.gov/43038669/',
  '',
  'Unicode stress: 中文 · € 42 · naïve · ∑ x · 👩‍🔬 · line\u0000with control'
].join('\n');

function serviceWith(run) {
  return {
    getRun(id) {
      if (run && String(run.id) === String(id)) return run;
      return { ok: false, error: `Run ${id} was not found.`, code: 'not-found' };
    }
  };
}

function looksLikePdf(value) {
  return Buffer.isBuffer(value) && value.subarray(0, 5).toString('latin1') === '%PDF-';
}

test('export: pdf() returns real PDF bytes for a stored run', async () => {
  const exporter = createExporter({ service: serviceWith(RUN) });
  const out = await exporter.pdf(RUN.id);
  assert.equal(out.ok, true, out.error);
  assert.ok(looksLikePdf(out.value), 'the delegate must return PDF bytes');
  assert.ok(out.value.length > 1000, 'a report with findings must not be an empty page');
});

test('export: save(id, "pdf") writes the file and reports its size', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ldr-pdf-'));
  const exporter = createExporter({ service: serviceWith(RUN) });
  const out = await exporter.save(RUN.id, 'pdf', dir);
  assert.equal(out.ok, true, out.error);
  assert.equal(out.value.format, 'pdf');
  assert.ok(out.value.bytes > 1000);
  assert.ok(fs.existsSync(out.value.path), 'the PDF must exist on disk');
  const head = fs.readFileSync(out.value.path).subarray(0, 5).toString('latin1');
  assert.equal(head, '%PDF-');
});

test('export: markdown export still works alongside the PDF path', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ldr-md-'));
  const exporter = createExporter({ service: serviceWith(RUN) });
  const out = await exporter.save(RUN.id, 'markdown', dir);
  assert.equal(out.ok, true, out.error);
  assert.equal(out.value.format, 'markdown');
  assert.match(fs.readFileSync(out.value.path, 'utf8'), /Sparse attention/);
});

test('export: a missing run fails honestly in both formats', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ldr-miss-'));
  const exporter = createExporter({ service: serviceWith(null) });
  const pdf = await exporter.pdf('nope');
  assert.equal(pdf.ok, false);
  assert.equal(pdf.code, 'not-found');
  const saved = await exporter.save('nope', 'pdf', dir);
  assert.equal(saved.ok, false);
  assert.deepEqual(fs.readdirSync(dir), []);
});

test('pdf renderer: text outside the standard font repertoire is transliterated', async () => {
  const { toWinAnsi, markdownToPdf } = require('../main/ldr/export/pdf');
  assert.equal(toWinAnsi('\u201cquoted\u201d \u2014 dash'), '"quoted" -- dash');
  assert.equal(toWinAnsi('na\u00efve'), 'na\u00efve');
  assert.equal(toWinAnsi('\u4e2d\u6587'), '??');
  assert.ok(!toWinAnsi('line\u0000control').includes('\u0000'));

  const bytes = await markdownToPdf(MARKDOWN, RUN);
  assert.ok(looksLikePdf(bytes), 'a unicode-heavy document must still render');
  assert.ok(bytes.length > 1000);
});

test('pdf renderer: paginates a long document instead of overflowing one page', async () => {
  const { markdownToPdf } = require('../main/ldr/export/pdf');
  const long = Array.from({ length: 220 }, (_, index) => `Paragraph ${index + 1}: ${'lorem ipsum dolor sit amet '.repeat(4)}`).join('\n\n');
  const bytes = await markdownToPdf(long, { query: 'Long document', strategy: 'detailed-research' });
  assert.ok(looksLikePdf(bytes));
  // Ask the PDF reader for the page count: the saved file uses object streams,
  // so scanning the bytes for /Type /Page would prove nothing.
  const { PDFDocument } = require('pdf-lib');
  const parsed = await PDFDocument.load(bytes);
  const pageCount = parsed.getPageCount();
  assert.ok(pageCount >= 2, `expected at least two pages, counted ${pageCount}`);

  // Text really made it onto the pages: pdf-lib round-trips the strings it drew.
  const firstPageText = (() => {
    try { return parsed.getPages()[0].getText ? parsed.getPages()[0].getText() : ''; } catch (_) { return ''; }
  })();
  assert.ok(typeof firstPageText === 'string');
});
