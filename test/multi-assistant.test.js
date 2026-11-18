// test/multi-assistant.test.js
// The multi-document assistant is mostly prompt assembly and citation plumbing,
// so it is tested with a stub provider: what matters is that retrieval is
// balanced across documents, that every citation can be traced to a document and
// a page, and that the model cannot smuggle in a page number of its own.
const test = require('node:test');
const assert = require('node:assert/strict');

const { createMultiAssistant, buildMultiSources, buildMultiMessages, classifyQuestion } = require('../main/ai/multi');

function doc(bookId, docId, title, chunks) {
  return {
    bookId,
    docId,
    title,
    index: {
      docId,
      title,
      chunks: chunks.map((c, i) => ({
        id: `${docId}_c${i}`,
        text: c.text,
        pageStart: c.page,
        pageEnd: c.page,
        section: c.section || null,
        parts: [{ page: c.page, start: 0, end: c.text.length }]
      })),
      pages: [],
      sections: []
    }
  };
}

function stubProvider(answer) {
  const calls = [];
  return {
    calls,
    resolve: async () => ({
      id: 'stub',
      model: 'stub-1',
      local: true,
      chat: async ({ messages, onDelta }) => {
        calls.push(messages);
        if (onDelta) for (const piece of answer.split(/(?<= )/)) onDelta(piece);
        return { text: answer, model: 'stub-1', usage: { total: 10 } };
      }
    })
  };
}

test('sources are balanced across documents instead of letting the longest win', () => {
  const hitsByDoc = new Map([
    ['a', { meta: { bookId: 1, title: 'A' }, hits: [1, 2, 3, 4].map((n) => ({ chunk: { text: `a${n}`, pageStart: n }, score: 1 - n / 10 })) }],
    ['b', { meta: { bookId: 2, title: 'B' }, hits: [{ chunk: { text: 'b1', pageStart: 1 }, score: 0.5 }] }]
  ]);
  const sources = buildMultiSources({ hitsByDoc, perDoc: 3, maxSources: 6 });
  const fromA = sources.filter((s) => s.docId === 'a').length;
  const fromB = sources.filter((s) => s.docId === 'b').length;
  assert.ok(fromA >= 1 && fromB >= 1, 'both documents contribute');
  assert.ok(fromB >= 2 || sources.length >= 4, 'the smaller document is not starved');
  assert.equal(sources[0].id, 'S1');
  assert.ok(sources.every((s) => s.docId && s.page >= 1));
});

test('the prompt names the documents and forbids invented pages', () => {
  const sources = [
    { id: 'S1', docId: 'a', page: 3, quote: 'attention is all you need', span: { start: 0, end: 10 } },
    { id: 'S2', docId: 'b', page: 7, quote: 'masked language modelling', span: { start: 0, end: 10 } }
  ];
  const { messages, sources: included } = buildMultiMessages({
    question: 'How do these two differ?',
    sources,
    documents: [{ bookId: 1, docId: 'a', title: 'Transformer' }, { bookId: 2, docId: 'b', title: 'BERT' }],
    history: []
  });
  assert.equal(included.length, 2);
  const system = messages[0].content;
  assert.match(system, /cite every factual claim/i);
  assert.match(system, /never invent a page/i);
  assert.match(system, /Interpretation:/);
  const user = messages[messages.length - 1].content;
  assert.match(user, /Transformer/);
  assert.match(user, /BERT/);
  assert.match(user, /S1/);
});

test('a question is classified so comparison questions are asked as comparisons', () => {
  const compare = classifyQuestion('How do these two papers differ in method?');
  assert.equal(compare.compare, true);
  assert.equal(compare.method, true);
  assert.equal(classifyQuestion('What is the training objective?').compare, false);
});

test('every citation carries its document, page and rects, and invented markers are dropped', async () => {
  const docs = [
    doc(1, 'a', 'Transformer', [
      { text: 'The Transformer relies entirely on attention mechanisms.', page: 1 },
      { text: 'Multi-head attention runs several attention functions in parallel.', page: 2 }
    ]),
    doc(2, 'b', 'BERT', [{ text: 'BERT pre-trains bidirectional representations with masked language modelling.', page: 4 }])
  ];
  const provider = stubProvider('In «Transformer», the model uses attention alone [S1]. BERT adds masking [S2]. It also happens to be on [page 999] [S99].');
  const assistant = createMultiAssistant({ providers: provider, getSettings: () => ({}) });
  const answer = await assistant.ask({ docs, question: 'How do attention and masked language modelling relate?' });

  assert.equal(answer.mode, 'multi');
  assert.ok(answer.citations.length >= 2, 'both sources are cited');
  for (const citation of answer.citations) {
    assert.ok(citation.bookId === 1 || citation.bookId === 2, 'a citation knows its document');
    assert.ok(citation.documentTitle === 'Transformer' || citation.documentTitle === 'BERT');
    assert.ok(Number.isInteger(citation.page) && citation.page >= 1, 'a citation knows its page');
    assert.ok(citation.sourceId);
  }
  assert.ok(!answer.text.includes('[S99]'), 'a marker that refers to no source is stripped');
  assert.ok(!answer.text.includes('999'), 'a page marker the model wrote itself is removed');
  assert.ok(answer.documents.length === 2);
  assert.equal(provider.calls.length, 1);
});

test('the assistant refuses to answer without an indexed document', async () => {
  const assistant = createMultiAssistant({ providers: stubProvider('x') });
  await assert.rejects(() => assistant.ask({ docs: [], question: 'Anything?' }), /indexed document/i);
  await assert.rejects(
    () => assistant.ask({ docs: [doc(1, 'a', 'A', [{ text: 'x', page: 1 }])], question: '   ' }),
    /question/i
  );
});

test('changing the document set starts a fresh conversation instead of mixing citations', async () => {
  const provider = stubProvider('Answer [S1].');
  const assistant = createMultiAssistant({ providers: provider });
  const a = doc(1, 'a', 'A', [{ text: 'alpha beta', page: 1 }]);
  const b = doc(2, 'b', 'B', [{ text: 'alpha gamma', page: 1 }]);
  const first = await assistant.ask({ docs: [a], question: 'alpha?' });
  const second = await assistant.ask({ conversationId: first.conversationId, docs: [a, b], question: 'alpha again?' });
  assert.equal(second.conversationId, first.conversationId);
  const history = assistant.history(first.conversationId);
  assert.equal(history.documents.length, 2, 'the document set follows the new question');
  assert.equal(history.messages.length, 2, 'the previous turns were dropped with the old document set');
});

test('the conversation keeps turns and can be cleared', async () => {
  const provider = stubProvider('Answer [S1].');
  const assistant = createMultiAssistant({ providers: provider });
  const docs = [doc(1, 'a', 'A', [{ text: 'alpha beta', page: 1 }])];
  const first = await assistant.ask({ docs, question: 'alpha?' });
  await assistant.ask({ conversationId: first.conversationId, docs, question: 'beta?' });
  const history = assistant.history(first.conversationId);
  assert.equal(history.messages.length, 4);
  assistant.clear(first.conversationId);
  assert.equal(assistant.history(first.conversationId).messages.length, 0);
});