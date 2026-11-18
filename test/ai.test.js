/* ============================================================================
   Flipbook AI: the rules that make evidence trustworthy.

   These assertions are about the invariants the feature rests on, not about
   formatting:

     - a quote sliced from a page always yields rects that lie inside the page,
       on the visual line the words are on;
     - a model cannot introduce a page number that was never retrieved;
     - an answer with no valid citation is withheld, with the exact sentence the
       specification requires;
     - a conversation cannot be asked about a different document;
     - settings never leak a secret and never accept an unsafe endpoint.

   No network, no Keychain, no Electron: the geometry and retrieval layers are
   plain Node, which is the point of keeping them separate from the IPC surface.
   ========================================================================== */

const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const geometry = require('../main/ai/geometry.js');
const { buildChunks, listSections } = require('../main/ai/chunk.js');
const { createSearchEngine } = require('../main/ai/search.js');
const evidence = require('../main/ai/evidence.js');
const { finalizeAnswer, segmentAnswer, normalizeQuote } = require('../main/ai/citations.js');
const { INSUFFICIENT_EVIDENCE_SENTENCE, LIMITS } = require('../main/ai/contracts.js');
const { normalizeSettings, DEFAULT_SETTINGS, providerDescriptor, isSafeUrl, localOf } = require('../main/ai/config.js');
const { fileFingerprint } = require('../main/ai/indexer.js');
const { createConversationManager } = require('../main/ai/conversation.js');
const { parseTsv } = require('../main/ai/ocr.js');

// --------------------------------------------------------------- fixtures --

/** Two pages of realistic length, with geometry expressed the same way the
 *  extractor expresses it: item tuples into a normalized page box. Each page is
 *  long enough to become its own chunk, which is what the retrieval tests need. */
function makePage(n, sentences) {
  const text = sentences.join('\n');
  const items = [];
  let cursor = 0;
  sentences.forEach((sentence, i) => {
    items.push([cursor, cursor + sentence.length, 0.1, 0.08 + i * 0.035, 0.8, 0.028, 0]);
    cursor += sentence.length + 1;
  });
  return { n, w: 612, h: 792, rot: 0, text, items, lines: [], sections: [] };
}

function fixture() {
  const s1 = [
    'The first chapter explains why indexing a document before asking it questions changes the quality of the answer.',
    'Retrieval is only useful when every claim can be traced back to a passage the reader can see on the page.',
    'A keyword index is cheap to build and fails on paraphrase, which is the most common way a reader asks.',
    'A semantic index costs an embedding model and handles paraphrase, but it cannot say why it matched.',
    'Combining the two gives the ranking the rest of this chapter assumes, and it degrades to keywords when no model exists.',
    'The cost of indexing is paid once per document, not once per question, and it is cached by content fingerprint.',
    'Paragraph boundaries matter because a chunk that starts mid-sentence produces a quote that reads as broken.',
    'Page numbers are kept on every chunk so that an answer can be cited without a second lookup pass over the file.',
    'Column order matters: reading a two-column page row by row interleaves two arguments into one incoherent passage.',
    'Rotated pages are projected through the viewport before anything else, so a landscape scan behaves like any other page.'
  ];
  const s2 = [
    'A later chapter returns to the same idea and adds a worked example with a diagram and a short table.',
    'The example shows a reader asking about a specific paragraph and getting a citation to that paragraph.',
    'Nothing in the pipeline decides what the reader meant to ask; the question is used as written and only scope is inferred.',
    'When no passage clears the retrieval threshold the answer is withheld rather than guessed at from model memory.',
    'That rule is the difference between a research tool and a confident liar, and it is enforced on the main process.',
    'The interface never invents a citation either: page numbers arrive with the evidence and are validated before display.',
    'Highlights are drawn from the same rects the quote was sliced from, so a mark cannot land on the wrong line.',
    'They are temporary by construction, living only in the DOM of the open document, never in the file or a sidecar.',
    'Closing the panel or the book removes them, which means the reader cannot mistake a machine mark for their own note.',
    'Temporary marks are cleared when the answer changes, so two answers never paint over each other.'
  ];
  const pages = [makePage(1, s1), makePage(2, s2)];
  pages[0].sections = [{ start: 0, end: 18, title: 'The first chapter', fontSize: 18 }];
  const chunks = buildChunks(pages);
  return { pages, chunks, index: { docId: 'doc-a', title: 'Fixture', pageCount: 2, pages, chunks } };
}

const fakeProvider = (text) => ({
  resolve: async () => ({
    id: 'fake',
    model: 'fake-1',
    local: true,
    chat: async ({ onDelta }) => {
      if (onDelta) onDelta(text.slice(0, 12)), onDelta(text.slice(12));
      return { text, model: 'fake-1' };
    }
  })
});

// --------------------------------------------------------------- geometry --

test('a span on one line produces one rect inside the page', () => {
  const { pages } = fixture();
  const page = pages[0];
  const from = 4;
  const to = 20;
  const rects = geometry.rectsForSpan(page.items, from, to);
  assert.equal(rects.length, 1);
  const r = rects[0];
  assert.ok(r.x >= 0 && r.y >= 0 && r.w > 0 && r.h > 0);
  assert.ok(r.x + r.w <= 1.0001 && r.y + r.h <= 1.0001);
});

test('a span across two lines produces two rects, in reading order', () => {
  const { pages } = fixture();
  const page = pages[0];
  const endOfSecondLine = page.items[1][1];
  const rects = geometry.rectsForSpan(page.items, 10, endOfSecondLine);
  assert.equal(rects.length, 2);
  assert.ok(rects[0].y < rects[1].y, 'the first line is above the second');
});

test('locateText finds a collapsed selection and reports its page offsets', () => {
  const { pages } = fixture();
  const found = geometry.locateText(pages[1].text, 'later chapter returns  to the same idea');
  assert.ok(found);
  assert.equal(pages[1].text.slice(found.start, found.end).startsWith('later chapter'), true);
});

test('sentence and quote windows stay inside the requested region', () => {
  const text = 'Alpha beta gamma. Delta epsilon zeta. Eta theta iota.';
  const window = geometry.bestQuoteWindow(text, 'epsilon', { maxChars: 40 });
  assert.ok(window && window.start >= 0 && window.end <= text.length);
  assert.ok(window.text.toLowerCase().includes('epsilon'));
});

// ------------------------------------------------------------ extraction --

test('a real PDF yields page text plus item geometry in page space', async () => {
  const fixturePath = path.join(__dirname, '..', 'benchmarks', 'thumbnails', '.fixtures', 'standard.pdf');
  if (!fs.existsSync(fixturePath)) return; // fixture set not installed; nothing to assert
  const { extractDocument } = require('../main/ai/extract.js');
  const doc = await extractDocument({ filePath: fixturePath, maxPages: 2 });
  assert.equal(doc.pages.length, 2);
  const page = doc.pages[0];
  assert.ok(page.text.length > 100, 'page 1 should carry text');
  assert.ok(page.items.length > 3, 'page 1 should carry item geometry');
  for (const item of page.items.slice(0, 5)) {
    assert.equal(item.length >= 7, true);
    const [, , x, y, w, h] = item;
    assert.ok(x >= -0.001 && y >= -0.001 && w > 0 && h > 0);
    assert.ok(x + w <= 1.001 && y + h <= 1.001, 'item box must stay inside the page');
  }
});

// --------------------------------------------------------------- chunking --

test('chunks carry a page range, a section and offsets into that page', () => {
  const { chunks, pages } = fixture();
  assert.ok(chunks.length >= 2);
  for (const chunk of chunks) {
    assert.ok(chunk.pageStart >= 1 && chunk.pageEnd <= pages.length);
    assert.ok(chunk.text.length > 0);
    for (const part of chunk.parts) {
      assert.ok(part.page >= 1 && part.page <= pages.length);
      assert.ok(part.end > part.start);
    }
  }
  assert.equal(typeof listSections(pages)[0].title, 'string');
});

// ---------------------------------------------------------------- search --

test('keyword retrieval ranks the matching passage first and reports its mode', () => {
  const { index } = fixture();
  const engine = createSearchEngine();
  const res = engine.search(index, 'retrieval traced back to a passage', { topK: 3 });
  assert.equal(res.mode, 'keyword');
  assert.ok(res.hits.length > 0);
  assert.match(res.hits[0].chunk.text, /trace/i);
});

test('a page filter narrows retrieval to that page', () => {
  const { index } = fixture();
  const engine = createSearchEngine();
  const res = engine.search(index, 'chapter idea example passage', { topK: 5, pageFilter: { from: 2, to: 2 } });
  assert.ok(res.hits.length > 0);
  for (const hit of res.hits) assert.equal(hit.chunk.pageStart, 2);
});

test('vectors change the mode to hybrid and cannot outrank an exact match alone', () => {
  const { index } = fixture();
  // A vector per chunk, orthogonal to the query vector, so the semantic signal
  // contributes nothing and the keyword evidence has to carry the ranking.
  index.chunks = index.chunks.map((c, i) => ({ ...c, vec: [0, 0, 1] }));
  const engine = createSearchEngine();
  const res = engine.search(index, 'content fingerprint', {
    topK: 3,
    queryVector: [0.2, 0.5, 0.1]
  });
  assert.equal(res.mode, 'hybrid');
  assert.ok(res.hits.length > 0);
  assert.match(res.hits[0].chunk.text, /fingerprint/i);
});

// -------------------------------------------------------------- evidence --

test('evidence sources carry a quote, a page and real rects', () => {
  const { index } = fixture();
  const engine = createSearchEngine();
  const built = evidence.buildEvidence(index, engine, { question: 'Why does indexing matter?', mode: 'document' });
  assert.ok(built.sources.length > 0);
  for (const source of built.sources) {
    assert.match(source.id, /^S\d+$/);
    assert.ok(source.page >= 1 && source.page <= index.pageCount);
    assert.ok(source.quote.length > 0);
    assert.ok(Array.isArray(source.rects));
    assert.equal(source.precise, source.rects.length > 0);
  }
});

test('a page-scoped question only draws on that page', () => {
  const { index } = fixture();
  const engine = createSearchEngine();
  const built = evidence.buildEvidence(index, engine, { question: 'What does this say?', mode: 'page', context: { page: 2 } });
  assert.ok(built.sources.length > 0);
  assert.equal(built.sources.every((s) => s.page === 2), true);
});

test('a selection becomes the first source, located by text not by page hint', () => {
  const { index } = fixture();
  const engine = createSearchEngine();
  const selection = 'Retrieval is only useful when every claim can be traced back to a passage';
  const built = evidence.buildEvidence(index, engine, { question: 'Explain this', mode: 'selection', context: { page: 1, selection } });
  assert.equal(built.sources[0].page, 1);
  assert.ok(built.sources[0].quote.length > 10);
  assert.ok(built.sources[0].rects.length >= 1);
});

test('the prompt contains numbered excerpts and the grounding rules, not the document', () => {
  const { index } = fixture();
  const engine = createSearchEngine();
  const built = evidence.buildEvidence(index, engine, { question: 'Summarize this document.' });
  const { messages } = evidence.buildMessages({
    question: 'Summarize this document.',
    sources: built.sources,
    title: index.title,
    pageCount: index.pageCount
  });
  const joined = messages.map((m) => m.content).join('\n');
  assert.match(joined, /\[S1\]/);
  assert.match(joined, /never invent|couldn't find sufficient evidence/i);
  assert.ok(joined.length < 20000, 'the whole document must never be sent');
});

// -------------------------------------------------------------- citations --

test('a page marker written by the model is stripped, because pages come from evidence', () => {
  const sources = [{ id: 'S1', page: 4, quote: 'Real quote from page four.', rects: [{ x: 0.1, y: 0.1, w: 0.2, h: 0.03 }], precise: true }];
  const out = finalizeAnswer({ text: 'As stated earlier [p. 99], this holds. [S1]', sources });
  assert.equal(/\[p\.\s*99\]/.test(out.text), false);
  assert.equal(out.citations.length, 1);
  assert.equal(out.citations[0].page, 4);
});

test('an answer citing only an unknown source is withheld with the exact sentence', () => {
  const sources = [{ id: 'S1', page: 4, quote: 'Real quote.', rects: [], precise: false }];
  const out = finalizeAnswer({ text: 'The book says something entirely different [S9].', sources });
  assert.equal(out.insufficient, true);
  assert.equal(out.citations.length, 0);
  assert.equal(out.text, INSUFFICIENT_EVIDENCE_SENTENCE);
  assert.equal(out.text, "I couldn't find sufficient evidence for this answer in the current document.");
});

test('a quotation that is not in the evidence is reported, not silently accepted', () => {
  const sources = [{ id: 'S1', page: 2, quote: 'The actual sentence in the book.', rects: [], precise: false }];
  const out = finalizeAnswer({ text: 'The author writes “a sentence that never appears” here [S1].', sources });
  assert.equal(out.unverifiedQuotes.length, 1);
  assert.ok(out.warnings.length >= 1);
});

test('a verified quotation produces no warning', () => {
  const sources = [{ id: 'S1', page: 2, quote: 'The actual sentence in the book.', rects: [], precise: false }];
  const out = finalizeAnswer({ text: 'The author writes “The actual sentence in the book.” here [S1].', sources });
  assert.equal(out.unverifiedQuotes.length, 0);
  assert.equal(out.citations[0].page, 2);
});

test('segmentation keeps text and citations in order for the renderer', () => {
  const segments = segmentAnswer('First [S1] then [S2].', ['S1', 'S2']);
  assert.equal(segments.filter((s) => s.type === 'text').length >= 1, true);
  assert.equal(segments.filter((s) => s.type === 'cite').length, 2);
});

test('quote normalization is forgiving about curly quotes and spacing', () => {
  assert.equal(normalizeQuote('“Hello  world.”'), normalizeQuote('hello world'));
});

// ------------------------------------------------------------ conversation --

test('a conversation refuses a question about another document', async () => {
  const { index } = fixture();
  const manager = createConversationManager({ providers: fakeProvider('Answer [S1]'), getSettings: () => ({}) });
  const conv = manager.create(index.docId, index.title);
  await assert.rejects(
    () => manager.ask({ conversationId: conv.id, docId: 'another-doc', index, question: 'Hi' }),
    (err) => err.code === 'conversation_mismatch'
  );
});

test('a turn records history only after the answer survives citation checks', async () => {
  const { index } = fixture();
  const manager = createConversationManager({
    providers: fakeProvider('The chapter explains the reason [S1].'),
    getSettings: () => ({})
  });
  const conv = manager.create(index.docId, index.title);
  const answer = await manager.ask({ conversationId: conv.id, docId: index.docId, index, question: 'Why does indexing matter?', mode: 'document' });
  assert.equal(answer.insufficient, false);
  assert.ok(answer.citations.length >= 1);
  const history = manager.history(conv.id);
  assert.equal(history.length, 2);
  assert.equal(history[0].role, 'user');
  assert.ok(history[1].pages.length >= 1, 'the cited pages are kept for follow-ups');
});

test('a withheld answer is still recorded as insufficient, without citations', async () => {
  const { index } = fixture();
  const manager = createConversationManager({ providers: fakeProvider('No sources here at all.'), getSettings: () => ({}) });
  const conv = manager.create(index.docId, index.title);
  const answer = await manager.ask({ conversationId: conv.id, docId: index.docId, index, question: 'Anything?' });
  assert.equal(answer.insufficient, true);
  assert.equal(answer.text, INSUFFICIENT_EVIDENCE_SENTENCE);
  assert.equal(answer.citations.length, 0);
});

test('cancelling a turn resolves as cancelled instead of throwing', async () => {
  const { index } = fixture();
  const slowProvider = {
    resolve: async () => ({
      id: 'fake',
      model: 'fake-1',
      local: true,
      chat: ({ signal }) => new Promise((resolve, reject) => {
        signal.addEventListener('abort', () => {
          const err = new Error('cancelled');
          err.code = 'aborted';
          reject(err);
        });
      })
    })
  };
  const manager = createConversationManager({ providers: slowProvider, getSettings: () => ({}) });
  const conv = manager.create(index.docId, index.title);
  const promise = manager.ask({ conversationId: conv.id, docId: index.docId, index, question: 'Why?' });
  await new Promise((r) => setTimeout(r, 10));
  manager.cancel(conv.id);
  const result = await promise;
  assert.equal(result.cancelled, true);
  assert.equal(result.citations.length, 0);
  assert.equal(manager.history(conv.id).length, 0, 'a cancelled turn is not history');
});

test('suggested questions follow the document’s own sections', () => {
  const manager = createConversationManager({ providers: fakeProvider(''), getSettings: () => ({}) });
  const suggestions = manager.suggestQuestions([{ title: 'The first chapter', page: 1 }]);
  assert.ok(suggestions.some((s) => /first chapter/i.test(s.label)));
  assert.ok(suggestions.length >= 3 && suggestions.length <= 6);
});

// ---------------------------------------------------------------- settings --

test('settings reject an unsafe endpoint and clamp a runaway topK', () => {
  const normalized = normalizeSettings({ topK: 500, maxContextChars: 10, providers: { custom: { baseUrl: 'file:///etc/passwd' } } });
  assert.ok(normalized.topK <= LIMITS.maxTopK);
  assert.ok(normalized.maxContextChars >= 1000);
  assert.equal(normalized.providers.custom.baseUrl, '');
  assert.equal(isSafeUrl('javascript:alert(1)'), '');
  assert.equal(isSafeUrl('http://127.0.0.1:11434/'), 'http://127.0.0.1:11434');
});

test('the renderer never receives a credential in provider descriptors', () => {
  const settings = normalizeSettings({});
  const descriptor = providerDescriptor('openai', settings, { configured: true, hint: 'Key stored' });
  const serialized = JSON.stringify(descriptor);
  assert.equal(/apiKey|sk-|secret|token/i.test(serialized), false);
  assert.equal(descriptor.needsKey, true);
  assert.equal(descriptor.configured, true);
});

test('localhost endpoints are treated as local, remote ones are not', () => {
  assert.equal(localOf({ baseUrl: 'http://127.0.0.1:11434' }), true);
  assert.equal(localOf({ baseUrl: 'http://localhost:4096' }), true);
  assert.equal(localOf({ baseUrl: 'https://api.openai.com/v1' }), false);
});

test('default settings keep the assistant offline until a key or model exists', () => {
  assert.equal(DEFAULT_SETTINGS.allowExternalKnowledge, false);
  assert.equal(DEFAULT_SETTINGS.followSources, true);
  assert.equal(DEFAULT_SETTINGS.consent && Object.keys(DEFAULT_SETTINGS.consent).length, 0);
});

// ------------------------------------------------------------- fingerprint --

test('a file fingerprint is stable, and changes when the file does', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ai-fp-'));
  const file = path.join(dir, 'a.pdf');
  fs.writeFileSync(file, Buffer.alloc(4096, 7));
  const first = await fileFingerprint(file);
  const second = await fileFingerprint(file);
  assert.equal(first.docId, second.docId);
  assert.match(first.docId, /^[0-9a-f]{32}$/);
  fs.writeFileSync(file, Buffer.alloc(4096, 9));
  const stat = fs.statSync(file);
  fs.utimesSync(file, stat.atime, new Date(stat.mtimeMs + 5000));
  const third = await fileFingerprint(file);
  assert.notEqual(first.docId, third.docId);
  fs.rmSync(dir, { recursive: true, force: true });
});

// -------------------------------------------------------------------- OCR --

test('OCR geometry is read from tesseract TSV word boxes', () => {
  const tsv = [
    'level\tpage\tblock\tpar\tline\tword\tleft\ttop\twidth\theight\tconf\ttext',
    '1\t1\t0\t0\t0\t0\t0\t0\t1000\t1000\t-1\t',
    '5\t1\t1\t1\t1\t1\t100\t100\t120\t20\t96\tScanned',
    '5\t1\t1\t1\t1\t2\t230\t100\t90\t20\t93\tpage'
  ].join('\n');
  const parsed = parseTsv(tsv, 1000, 1000);
  assert.equal(parsed.items.length, 2);
  assert.match(parsed.text, /Scanned page/);
  const rect = parsed.items[0];
  assert.ok(rect[2] >= 0.09 && rect[2] <= 0.11);
  assert.ok(rect[4] > 0.1 && rect[4] < 0.2);
  assert.ok(parsed.lines.length >= 1);
});
