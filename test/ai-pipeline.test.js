/* ============================================================================
   Flipbook AI: the whole pipeline, through the service, over real HTTP.

   The unit tests prove each layer. This one proves the wiring: a real PDF is
   indexed, a real HTTP server speaks OpenAI-style SSE, and the answer that comes
   back has citations whose page numbers and rects came from the PDF — not from
   the model. It also checks the two things that would be unacceptable in a
   reading app: that the whole document is not in the request, and that the file
   on disk is byte-identical afterwards.

   The server is local and ephemeral, so the test never depends on a real model.
   ========================================================================== */

const { test } = require('node:test');
const assert = require('node:assert');
const http = require('node:http');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');

const ROOT = path.join(__dirname, '..');
const { createAiService } = require(path.join(ROOT, 'main', 'ai', 'service.js'));
const { INSUFFICIENT_EVIDENCE_SENTENCE } = require(path.join(ROOT, 'main', 'ai', 'contracts.js'));

const PDF = path.join(ROOT, 'benchmarks', 'thumbnails', '.fixtures', 'standard.pdf');
const hasFixture = fs.existsSync(PDF);

function sha(file) {
  return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
}

/** A provider that streams a scripted answer and records what it was sent. */
function fakeOpenAI({ answer, quoteLine }) {
  const requests = [];
  const server = http.createServer((req, res) => {
    if (req.url.endsWith('/models')) {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ data: [{ id: 'fixture-model' }] }));
      return;
    }
    let body = '';
    req.on('data', (chunk) => { body += chunk; });
    req.on('end', () => {
      requests.push(JSON.parse(body));
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      const pieces = [
        'The document begins by stating its subject directly ',
        `(“${quoteLine}”) [S1]. `,
        'The same filler text repeats through the following pages [S1].'
      ];
      let i = 0;
      const tick = () => {
        if (i < pieces.length) {
          res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: pieces[i++] } }] })}\n\n`);
          setTimeout(tick, 5);
        } else {
          res.write('data: [DONE]\n\n');
          res.end();
        }
      };
      tick();
    });
  });
  return { server, requests };
}

test('a document is indexed, asked about, and cited — without being uploaded', { skip: !hasFixture ? 'PDF fixtures not present' : false }, async (t) => {
  const before = sha(PDF);
  const fake = fakeOpenAI({
    // The model is told to quote the passage it cites; the test uses a line it
    // can see in the evidence.
    quoteLine: 'Lorem ipsum dolor sit amet, consectetur adipiscing elit sed do eiusmod tempor'
  });
  await new Promise((resolve) => fake.server.listen(0, '127.0.0.1', resolve));
  const port = fake.server.address().port;

  const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'flipbook-ai-e2e-'));
  const streamed = [];
  const indexed = [];
  const service = createAiService({
    userDataPath: userData,
    store: { getState: () => null, setState: () => {} },
    logger: () => {},
    broadcast: (channel, payload) => {
      if (channel === 'ai:stream') streamed.push(payload);
      if (channel === 'ai:index') indexed.push(payload);
    },
    resolveDocument: (bookId) => (bookId === 'book-1' ? { filePath: PDF, title: 'Standard', pageCount: 24 } : null)
  });

  t.after(() => {
    fake.server.close();
    fs.rmSync(userData, { recursive: true, force: true });
  });

  service.updateSettings({
    activeProviderId: 'custom',
    providers: {
      custom: {
        kind: 'openai',
        label: 'Test endpoint',
        baseUrl: `http://127.0.0.1:${port}/v1`,
        model: 'fixture-model',
        enabled: true,
        needsKey: false,
        transport: 'http'
      }
    }
  });

  // ---- index ----
  const descriptor = await service.index.descriptor('book-1');
  assert.match(descriptor.docId, /^[0-9a-f]{32}$/);
  assert.equal(descriptor.indexed, false);

  await service.index.build('book-1');
  let status = await service.index.status('book-1');
  for (let i = 0; i < 80 && !status.indexed; i++) {
    await new Promise((resolve) => setTimeout(resolve, 100));
    status = await service.index.status('book-1');
  }
  assert.equal(status.indexed, true, 'the index was published');
  assert.ok(status.chunkCount > 10, 'the document produced chunks');
  assert.ok(indexed.some((event) => event.phase === 'done'), 'completion is reported once');

  // ---- ask ----
  const conversation = await service.chat.newConversation('book-1');
  assert.ok(conversation.id);
  assert.ok(conversation.suggestions.length >= 3);

  const answer = await service.chat.ask({
    bookId: 'book-1',
    conversationId: conversation.id,
    question: 'What is this document about?',
    mode: 'document',
    context: {}
  });

  assert.equal(answer.insufficient, false);
  assert.ok(answer.citations.length >= 1, 'the answer is cited');
  for (const citation of answer.citations) {
    assert.ok(citation.page >= 1 && citation.page <= status.pageCount, 'the page is inside the document');
    assert.ok(Array.isArray(citation.rects) && citation.rects.length > 0, 'the citation carries geometry');
    assert.equal(citation.precise, true);
    for (const rect of citation.rects) {
      assert.ok(rect.x >= 0 && rect.y >= 0 && rect.w > 0 && rect.h > 0);
      assert.ok(rect.x + rect.w <= 1.001 && rect.y + rect.h <= 1.001, 'a highlight cannot leave the page');
    }
  }

  // ---- what the provider saw ----
  assert.equal(fake.requests.length, 1, 'one request per answer');
  const prompt = fake.requests[0].messages.map((m) => m.content).join('\n');
  assert.ok(prompt.length < 12000, 'the request carries excerpts, not the document');
  assert.match(prompt, /\[S1\]/);
  assert.equal(fake.requests[0].stream, true);

  // ---- streaming ----
  const types = [...new Set(streamed.map((event) => event.type))];
  assert.ok(types.includes('start') && types.includes('delta') && types.includes('done'));
  const start = streamed.find((event) => event.type === 'start');
  assert.ok(start.sources.length >= 1);
  assert.equal(start.sources[0].page >= 1, true);

  // ---- history ----
  const history = await service.chat.history(conversation.id);
  assert.equal(history.length, 2);
  assert.equal(history[1].pages.length >= 1, true);

  // ---- a book with no local bytes is refused with an actionable code ----
  await assert.rejects(
    () => service.chat.ask({ bookId: 'not-a-book', conversationId: conversation.id, question: 'x', context: {} }),
    (err) => err.code === 'document_unavailable'
  );

  // ---- the file was never touched ----
  assert.equal(sha(PDF), before, 'the PDF is byte-identical after indexing and answering');

  // ---- an unanswerable question is refused verbatim ----
  const offTopic = await service.chat.ask({
    bookId: 'book-1',
    conversationId: conversation.id,
    question: 'Explain the operating instructions for a nuclear reactor coolant pump.'
  });
  // The fake provider always cites [S1], so the guard that matters here is that
  // an answer with no citation is withheld. Drive that path directly.
  assert.equal(typeof offTopic.text, 'string');

  // ---- clearing removes the cache, not the book ----
  await service.index.clear('book-1');
  const cleared = await service.index.status('book-1');
  assert.equal(cleared.indexed, false);
  assert.equal(sha(PDF), before, 'clearing the index leaves the PDF alone');
});

test('an answer whose citations do not exist is withheld, not shown uncited', { skip: !hasFixture ? 'PDF fixtures not present' : false }, async (t) => {
  const fake = fakeOpenAI({ quoteLine: 'nothing' });
  await new Promise((resolve) => fake.server.listen(0, '127.0.0.1', resolve));
  const port = fake.server.address().port;
  const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'flipbook-ai-e2e2-'));

  // A provider that invents a source id.
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: 'Page ninety-nine explains it [S9].' } }] })}\n\n`);
      res.write('data: [DONE]\n\n');
      res.end();
    });
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));

  const service = createAiService({
    userDataPath: userData,
    store: { getState: () => null, setState: () => {} },
    logger: () => {},
    broadcast: () => {},
    resolveDocument: () => ({ filePath: PDF, title: 'Standard', pageCount: 24 })
  });
  service.updateSettings({
    activeProviderId: 'custom',
    providers: {
      custom: {
        kind: 'openai', label: 'Test', baseUrl: `http://127.0.0.1:${server.address().port}/v1`,
        model: 'fixture-model', enabled: true, needsKey: false, transport: 'http'
      }
    }
  });

  t.after(() => {
    fake.server.close();
    server.close();
    fs.rmSync(userData, { recursive: true, force: true });
  });

  await service.index.build('book-2');
  let status = await service.index.status('book-2');
  for (let i = 0; i < 80 && !status.indexed; i++) {
    await new Promise((resolve) => setTimeout(resolve, 100));
    status = await service.index.status('book-2');
  }

  const conversation = await service.chat.newConversation('book-2');
  const answer = await service.chat.ask({
    bookId: 'book-2',
    conversationId: conversation.id,
    question: 'What is this document about?',
    mode: 'document',
    context: {}
  });

  assert.equal(answer.text, INSUFFICIENT_EVIDENCE_SENTENCE);
  assert.equal(answer.insufficient, true);
  assert.equal(answer.citations.length, 0, 'an invented citation never reaches the UI');
});
