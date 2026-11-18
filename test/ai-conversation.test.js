// test/ai-conversation.test.js
//
// Executable evidence for the conversation manager, the citation gate and the
// evidence scopes. Every collaborator is injected through the same seams
// main/ai/service.js uses — providers.resolve(), indexer, search, getSettings,
// emit — so nothing here touches the network, the disk, Electron or a clock.
//
// The fakes are deliberately tiny and deterministic:
//   * makeProvider()        records every chat() call and answers from a script;
//                           scripts may stream chunk by chunk, throw an
//                           AIProviderError, or hang until the AbortSignal fires.
//   * createFakeSearch()    returns the index's own chunks, filtered by the
//                           pageFilter it was handed, and records the arguments
//                           of every search — that is how the scopes are read.
//   * buildFixtureIndex()   six pages, one chunk each, with real text geometry,
//                           so citations can be traced back to a page and rects.

const test = require('node:test');
const assert = require('node:assert/strict');

const { createConversationManager } = require('../main/ai/conversation');
const { AI_ERROR, LIMITS, INSUFFICIENT_EVIDENCE_SENTENCE } = require('../main/ai/contracts');
const { AIProviderError } = require('../main/ai/providers/base');

// --------------------------------------------------------------- fixtures --

const LONG_PASSAGE = (
  'The selection covers a long stretch of prose that should be capped by the quote budget rather than echoed back in full. '
).repeat(10).trim();

const PAGE_TEXT = {
  1: 'Chapter One: Foundations. The quick brown fox jumps over the lazy dog. Foundational definitions appear on this page.',
  2: 'Chapter Two: Retrieval. Retrieval finds passages that answer the question. Ranking blends keyword and vector signals.',
  3: 'Chapter Three: Learning. Learning adjusts the weights of the network so predictions improve with practice. The training loop repeats over the dataset.',
  4: 'Chapter Four: Evaluation. Evaluation measures whether the answer is grounded in the retrieved passage. Precision and recall are reported together.',
  5: 'Chapter Five: Limits. The limits of the approach are discussed here. Long context is expensive to process.',
  6: `Selection page. ${LONG_PASSAGE}`
};

const SECTION_OF = { 1: 'Foundations', 3: 'Learning' };

function buildFixtureIndex() {
  const pages = [];
  const chunks = [];
  for (let n = 1; n <= 6; n += 1) {
    const text = PAGE_TEXT[n];
    pages.push({
      n,
      w: 612,
      h: 792,
      rot: 0,
      text,
      // [start, end, x, y, w, h, dir] — already normalized page space.
      items: [[0, text.length, 0.12, 0.2, 0.76, 0.03, 0]],
      lines: [],
      ocr: false,
      sections: SECTION_OF[n] ? [{ start: 0, title: SECTION_OF[n] }] : []
    });
    chunks.push({
      id: `c${n - 1}`,
      index: n - 1,
      pageStart: n,
      pageEnd: n,
      offsetStart: 0,
      offsetEnd: text.length,
      text,
      section: SECTION_OF[n] || '',
      parts: [],
      chars: text.length
    });
  }
  return {
    docId: 'doc-a',
    title: 'A Test Book',
    pageCount: 6,
    pages,
    chunks,
    sections: [
      { title: 'Foundations', page: 1 },
      { title: 'Learning', page: 3 }
    ],
    version: 3
  };
}

/** Records every call and answers with the chunks that survive the pageFilter. */
function createFakeSearch({ returnNothing = false } = {}) {
  const calls = [];
  return {
    calls,
    search(index, query, options = {}) {
      calls.push({ index, query, options });
      if (returnNothing) return { hits: [], mode: 'none', terms: [] };
      const topK = Math.max(1, Number(options.topK) || LIMITS.defaultTopK);
      const inScope = (index.chunks || []).filter((chunk) => {
        if (!options.pageFilter) return true;
        return chunk.pageStart <= options.pageFilter.to && chunk.pageEnd >= options.pageFilter.from;
      });
      const hits = inScope.slice(0, topK).map((chunk, i) => ({
        chunk,
        score: 1 - i / 10,
        parts: { keyword: 1 - i / 10, vector: 0, phrase: 0 }
      }));
      return { hits, mode: 'keyword', terms: [] };
    }
  };
}

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function abortedError() {
  return new AIProviderError('Generation cancelled', { code: AI_ERROR.ABORTED });
}

function makeProvider(chatImpl, { id = 'fake-provider', model = 'fake-model-1', local = true } = {}) {
  const calls = [];
  return {
    id,
    model,
    local,
    calls,
    async chat(request) {
      calls.push({
        messages: request.messages,
        modelOverride: request.modelOverride === undefined ? null : request.modelOverride,
        signal: request.signal,
        abortedAtCall: request.signal ? request.signal.aborted : null
      });
      return chatImpl(request, calls.length - 1);
    }
  };
}

/** A provider turn that streams `text` as one chunk and returns it whole. */
function saying(text, { model = 'fake-model-1', usage = null } = {}) {
  return async ({ onDelta }) => {
    onDelta(text);
    return { text, model, usage };
  };
}

function makeManager({ provider, search = createFakeSearch(), settings = {} } = {}) {
  const events = [];
  const index = buildFixtureIndex();
  const manager = createConversationManager({
    providers: { resolve: async () => provider },
    indexer: { readIndex: async () => index, ensure: async () => index },
    search,
    getSettings: () => ({ topK: 2, ...settings }),
    emit: (event) => events.push(event),
    logger: () => {}
  });
  return { manager, events, index };
}

// ------------------------------------------------------- 1. streaming order --

test('ask() emits start -> delta(s) -> done in order, and done carries the finalized answer', async () => {
  const pieces = ['Learning adjusts the weights ', 'of the network so predictions improve [S2].'];
  const usage = { prompt_tokens: 41, completion_tokens: 12 };
  const provider = makeProvider(async ({ onDelta }) => {
    for (const piece of pieces) onDelta(piece);
    return { text: pieces.join(''), model: 'fake-model-9', usage };
  });
  const { manager, events, index } = makeManager({ provider });
  const { id: conversationId } = manager.create('doc-a', 'A Test Book');

  const result = await manager.ask({
    conversationId,
    docId: 'doc-a',
    index,
    question: 'How does learning work?'
  });

  assert.deepEqual(events.map((event) => event.type), ['start', 'delta', 'delta', 'done']);
  for (const event of events) {
    assert.equal(event.conversationId, conversationId);
    assert.equal(event.turnId, result.turnId);
  }

  const start = events[0];
  assert.equal(start.providerId, 'fake-provider');
  assert.equal(start.model, 'fake-model-1');
  assert.equal(start.local, true);
  assert.equal(start.searchMode, 'keyword');
  assert.equal(start.context.mode, 'document');
  assert.equal(start.sources.length, 2);
  assert.ok(start.usedChars > 0, 'start reports how much prompt budget the sources used');

  assert.equal(events[1].text + events[2].text, pieces.join(''), 'deltas are the raw stream');

  const done = events[3];
  assert.equal(done.text, result.text);
  assert.match(done.text, /\[S2\]/);
  assert.equal(done.insufficient, false);
  assert.equal(done.citations.length, 1);
  assert.equal(done.citations[0].sourceId, 'S2');
  assert.equal(done.citations[0].page, 2);
  assert.deepEqual(done.citations[0].rects, start.sources[1].rects);
  assert.deepEqual(done.usage, usage);
  assert.equal(done.model, 'fake-model-9');
  assert.equal(done.providerId, 'fake-provider');

  assert.equal(result.text, pieces.join(''));
  assert.equal(result.citations[0].page, start.sources[1].page);

  // The turn reaches history only after finalization.
  const turns = manager.history(conversationId);
  assert.deepEqual(turns.map((turn) => turn.role), ['user', 'assistant']);
  assert.equal(turns[0].text, 'How does learning work?');
  assert.equal(turns[1].text, result.text);
  assert.equal(turns[1].citations.length, 1);
  assert.equal(manager.isRunning(conversationId), false);
});

// ------------------------------------------------------- 2. the citation gate --

test('citation gate: [S2] becomes the real page, [S9] is dropped and counted, [p. 42] is stripped, invented quotes are flagged', async () => {
  const answer = [
    'Retrieval finds passages that answer the question [S2].',
    'An invented claim [S9] is unsupported.',
    'See [p. 42] for the page.',
    'The author writes “the moon is made of cheese and all evidence is optional” in the same passage [S2].'
  ].join(' ');
  const provider = makeProvider(saying(answer));
  const { manager, events, index } = makeManager({ provider });
  const { id: conversationId } = manager.create('doc-a');

  const result = await manager.ask({
    conversationId,
    docId: 'doc-a',
    index,
    question: 'What is retrieval?'
  });

  const start = events[0];
  assert.equal(start.sources.length, 2);
  assert.equal(start.sources[1].id, 'S2');
  assert.equal(start.sources[1].page, 2);
  assert.ok(start.sources[1].rects.length > 0, 'geometry comes from the extractor');

  // [S2] -> the page the evidence actually came from, never a model page number.
  assert.match(result.text, /\[S2\]/);
  assert.equal(result.citations.length, 1);
  assert.equal(result.citations[0].sourceId, 'S2');
  assert.equal(result.citations[0].page, start.sources[1].page);
  assert.deepEqual(result.citations[0].rects, start.sources[1].rects);
  assert.equal(result.citations[0].precise, true);

  // [S9] -> removed and counted.
  assert.doesNotMatch(result.text, /\[S9\]/);
  assert.equal(
    result.warnings.filter((warning) => /Removed 1 citation/.test(warning)).length,
    1,
    'the dropped citation is counted exactly once'
  );

  // [p. 42] -> stripped; page numbers only travel through citations.
  assert.doesNotMatch(result.text, /p\.\s*42/);
  assert.doesNotMatch(result.text, /42/);

  // An unverifiable quotation is reported rather than presented as the author's.
  // The flag rides on the `done` event (the return value of ask() omits it), so
  // the streaming UI is the surface that can show it.
  const done = events.find((event) => event.type === 'done');
  assert.ok(done, 'a done event is emitted');
  assert.equal(done.unverifiedQuotes.length, 1);
  assert.match(done.unverifiedQuotes[0], /^the moon is made of cheese/);
  assert.equal(
    result.warnings.filter((warning) => /quotation could not be matched/.test(warning)).length,
    1
  );
  assert.equal(result.insufficient, false);
});

// ------------------------------------------------- 3. insufficient evidence --

test('no retrieved evidence: the exact INSUFFICIENT_EVIDENCE_SENTENCE is returned', async () => {
  const search = createFakeSearch({ returnNothing: true });
  const provider = makeProvider(saying('The appendix says prices rise by 4% every year [S9].'));
  const { manager, events, index } = makeManager({ provider, search });
  const { id: conversationId } = manager.create('doc-a');

  const result = await manager.ask({
    conversationId,
    docId: 'doc-a',
    index,
    question: 'What does the appendix say about pricing?'
  });

  assert.equal(result.text, INSUFFICIENT_EVIDENCE_SENTENCE);
  assert.equal(result.insufficient, true);
  assert.deepEqual(result.citations, []);
  assert.equal(manager.INSUFFICIENT_EVIDENCE_SENTENCE, INSUFFICIENT_EVIDENCE_SENTENCE);

  assert.equal(events[0].sources.length, 0);
  assert.match(
    provider.calls[0].messages.at(-1).content,
    /No source passages were retrieved/,
    'the prompt tells the model there is nothing to answer from'
  );
  assert.ok(result.warnings.some((warning) => /not backed by any retrieved passage/.test(warning)));

  const assistantTurn = manager.history(conversationId)[1];
  assert.equal(assistantTurn.text, INSUFFICIENT_EVIDENCE_SENTENCE);
  assert.equal(assistantTurn.insufficient, true);
});

test('sources exist but the answer cites none: the answer is withheld, not shown uncited', async () => {
  const provider = makeProvider(saying('Learning is about adjusting the weights of a network.'));
  const { manager, events, index } = makeManager({ provider });
  const { id: conversationId } = manager.create('doc-a');

  const result = await manager.ask({
    conversationId,
    docId: 'doc-a',
    index,
    question: 'How does learning work?'
  });

  assert.ok(events[0].sources.length > 0, 'evidence was retrieved');
  assert.equal(result.text, INSUFFICIENT_EVIDENCE_SENTENCE);
  assert.equal(result.insufficient, true);
  assert.deepEqual(result.citations, []);
  const done = events.at(-1);
  assert.equal(done.type, 'done');
  assert.equal(done.text, INSUFFICIENT_EVIDENCE_SENTENCE);
});

test('a provider that returns no text at all still yields the required sentence', async () => {
  const provider = makeProvider(async () => ({ text: '', model: 'fake-model-1' }));
  const { manager, events, index } = makeManager({ provider });
  const { id: conversationId } = manager.create('doc-a');

  const result = await manager.ask({ conversationId, docId: 'doc-a', index, question: 'How does learning work?' });

  assert.equal(result.text, INSUFFICIENT_EVIDENCE_SENTENCE);
  assert.equal(result.insufficient, true);
  assert.deepEqual(events.map((event) => event.type), ['start', 'done']);
});

test('allowExternalKnowledge is the documented escape hatch for an uncited answer', async () => {
  const provider = makeProvider(saying('General knowledge: the moon is made of cheese.'));
  const { manager, index } = makeManager({ provider, settings: { allowExternalKnowledge: true } });
  const { id: conversationId } = manager.create('doc-a');

  const result = await manager.ask({ conversationId, docId: 'doc-a', index, question: 'What is the moon made of?' });

  assert.equal(result.text, 'General knowledge: the moon is made of cheese.');
  assert.equal(result.insufficient, false);
  assert.deepEqual(result.citations, []);
  assert.match(provider.calls[0].messages.at(-1).content, /allowed general knowledge/);
});

// --------------------------------------------------------------- 4. cancel --

test('cancel() aborts an in-flight stream and no delta follows the cancellation', async (t) => {
  const firstDelta = deferred();
  const provider = makeProvider(({ onDelta, signal }) => {
    onDelta('partial answer [S1 ');
    firstDelta.resolve();
    return new Promise((resolve, reject) => {
      const onAbort = () => reject(abortedError());
      if (signal.aborted) return onAbort();
      signal.addEventListener('abort', onAbort, { once: true });
    });
  });
  const { manager, events, index } = makeManager({ provider });
  const { id: conversationId } = manager.create('doc-a');
  t.after(() => manager.cancelAll());

  const pending = manager.ask({ conversationId, docId: 'doc-a', index, question: 'How does learning work?' });
  await firstDelta.promise;
  assert.equal(manager.isRunning(conversationId), true);
  assert.deepEqual(events.map((event) => event.type), ['start', 'delta']);

  const ack = manager.cancel(conversationId);
  assert.equal(ack.cancelled, true);
  assert.equal(typeof ack.turnId, 'string');

  // Cancellation resolves the turn; it does not reject it.
  const result = await pending;
  assert.equal(result.cancelled, true);
  assert.equal(result.text, '');
  assert.deepEqual(result.citations, []);
  assert.equal(result.turnId, ack.turnId);

  assert.deepEqual(events.map((event) => event.type), ['start', 'delta', 'cancelled']);
  const cancelled = events[2];
  assert.equal(cancelled.code, AI_ERROR.ABORTED);
  assert.equal(cancelled.message, 'Generation stopped.');
  assert.equal(events.some((event) => event.type === 'done'), false);

  const ackIndex = events.findIndex((event) => event.type === 'cancelled');
  assert.equal(
    events.slice(ackIndex + 1).filter((event) => event.type === 'delta').length,
    0,
    'nothing streams after the cancellation acknowledgement'
  );

  assert.equal(manager.isRunning(conversationId), false);
  assert.deepEqual(manager.history(conversationId), [], 'a cancelled turn is not committed');
  assert.deepEqual(manager.cancel(conversationId), { cancelled: false }, 'cancelling twice is a no-op');
  assert.deepEqual(manager.cancel('not-a-conversation'), { cancelled: false });
});

// ------------------------------------------- 5. history, clear, ownership --

test('history() is ordered, clear() empties it, and another book is refused with CONVERSATION_MISMATCH', async () => {
  const provider = makeProvider(async ({ onDelta }, call) => {
    const text = call === 0 ? 'First answer [S1].' : 'Second answer [S2].';
    onDelta(text);
    return { text, model: 'fake-model-1' };
  });
  const { manager, events, index } = makeManager({ provider });
  const created = manager.create('doc-a', 'A Test Book');
  assert.match(created.id, /^[0-9a-f]{16}$/);
  assert.deepEqual(created.messages, []);
  assert.equal(created.docId, 'doc-a');
  assert.equal(created.title, 'A Test Book');
  const conversationId = created.id;

  await manager.ask({ conversationId, docId: 'doc-a', index, question: 'What is chapter one about?' });
  await manager.ask({ conversationId, docId: 'doc-a', index, question: 'What is chapter two about?' });

  const turns = manager.history(conversationId);
  assert.deepEqual(turns.map((turn) => turn.role), ['user', 'assistant', 'user', 'assistant']);
  assert.deepEqual(turns.map((turn) => turn.text), [
    'What is chapter one about?',
    'First answer [S1].',
    'What is chapter two about?',
    'Second answer [S2].'
  ]);
  assert.equal(turns[1].citations[0].page, 1);
  assert.equal(turns[3].citations[0].page, 2);
  assert.equal(new Date(turns[0].at).toISOString(), turns[0].at);

  // Previous turns are replayed to the provider as conversation context.
  const secondCall = provider.calls[1].messages;
  assert.deepEqual(secondCall.map((message) => message.role), ['system', 'user', 'assistant', 'user']);
  assert.equal(secondCall[1].content, 'What is chapter one about?');
  assert.equal(secondCall[2].content, 'First answer [S1].');

  assert.deepEqual(manager.clear(conversationId), { cleared: true });
  assert.deepEqual(manager.history(conversationId), []);
  assert.deepEqual(manager.clear('not-a-conversation'), { cleared: false });

  // One conversation belongs to exactly one document.
  const before = provider.calls.length;
  await assert.rejects(
    () => manager.ask({ conversationId, docId: 'doc-b', index, question: 'What is this?' }),
    (err) => {
      assert.ok(err instanceof AIProviderError);
      assert.equal(err.code, AI_ERROR.CONVERSATION_MISMATCH);
      return true;
    }
  );
  await assert.rejects(
    () => manager.ask({ conversationId: 'not-a-conversation', docId: 'doc-a', index, question: 'What is this?' }),
    (err) => err.code === AI_ERROR.CONVERSATION_MISMATCH
  );
  assert.equal(provider.calls.length, before, 'a refused ask never reaches the provider');
  assert.equal(events.filter((event) => event.type === 'error' || event.type === 'done').length, 2);
});

// ------------------------------------------------ 6. one turn at a time --

test('a second ask supersedes the streaming turn: the first is cancelled, the second runs to done', async () => {
  const firstDelta = deferred();
  const secondStreaming = deferred();
  const releaseSecond = deferred();
  const provider = makeProvider(({ onDelta, signal }, call) => {
    if (call === 0) {
      onDelta('first turn delta ');
      firstDelta.resolve();
      return new Promise((resolve, reject) => {
        signal.addEventListener('abort', () => reject(abortedError()), { once: true });
      });
    }
    onDelta('second turn delta ');
    secondStreaming.resolve();
    return releaseSecond.promise.then(() => ({ text: 'second turn delta [S1].', model: 'fake-model-1' }));
  });
  const { manager, events, index } = makeManager({ provider });
  const { id: conversationId } = manager.create('doc-a');

  const first = manager.ask({ conversationId, docId: 'doc-a', index, question: 'First question?' });
  await firstDelta.promise;
  assert.equal(manager.isRunning(conversationId), true);

  const second = manager.ask({ conversationId, docId: 'doc-a', index, question: 'Second question?' });

  const firstResult = await first;
  assert.equal(firstResult.cancelled, true, 'the superseded turn is cancelled, not left running');
  await secondStreaming.promise;
  assert.equal(provider.calls.length, 2);
  assert.equal(provider.calls[0].signal.aborted, true, 'the first abort signal was fired');
  assert.equal(provider.calls[1].signal.aborted, false, 'the live turn was not aborted by the supersede');

  releaseSecond.resolve();
  const secondResult = await second;
  assert.equal(secondResult.cancelled, undefined);
  assert.match(secondResult.text, /\[S1\]/);

  const cancelled = events.filter((event) => event.type === 'cancelled');
  assert.equal(cancelled.length, 1);
  assert.equal(cancelled[0].turnId, firstResult.turnId);
  const done = events.filter((event) => event.type === 'done');
  assert.equal(done.length, 1);
  assert.equal(done[0].turnId, secondResult.turnId);
  assert.equal(events.filter((event) => event.type === 'error').length, 0);

  // Only the turn that completed is committed.
  const turns = manager.history(conversationId);
  assert.deepEqual(turns.map((turn) => turn.role), ['user', 'assistant']);
  assert.equal(turns[0].text, 'Second question?');
  assert.equal(manager.isRunning(conversationId), false);
});

test('a superseded turn cannot free the replacement turn’s slot', async () => {
    const firstDelta = deferred();
    const secondStreaming = deferred();
    const releaseSecond = deferred();
    const provider = makeProvider(({ onDelta, signal }, call) => {
      if (call === 0) {
        onDelta('first turn delta ');
        firstDelta.resolve();
        return new Promise((resolve, reject) => {
          signal.addEventListener('abort', () => reject(abortedError()), { once: true });
        });
      }
      onDelta('second turn delta ');
      secondStreaming.resolve();
      return releaseSecond.promise.then(() => ({ text: 'second turn delta [S1].', model: 'fake-model-1' }));
    });
    const { manager, index } = makeManager({ provider });
    const { id: conversationId } = manager.create('doc-a');

    const first = manager.ask({ conversationId, docId: 'doc-a', index, question: 'First question?' });
    await firstDelta.promise;
    const second = manager.ask({ conversationId, docId: 'doc-a', index, question: 'Second question?' });

    try {
      const firstResult = await first;
      assert.equal(firstResult.cancelled, true);
      await secondStreaming.promise;

      // The second turn is streaming right now, so both of these must be true.
      assert.equal(manager.isRunning(conversationId), true);
      assert.equal(manager.cancel(conversationId).cancelled, true);
    } finally {
      releaseSecond.resolve();
      await second;
    }
  }
);

// ------------------------------------------------------ 7. empty question --

test('an empty or whitespace question is refused with EMPTY_QUESTION before any provider call', async () => {
  const provider = makeProvider(saying('unused'));
  const { manager, events, index } = makeManager({ provider });
  const { id: conversationId } = manager.create('doc-a');

  for (const question of ['', '   ', '\n\t ', undefined, null]) {
    await assert.rejects(
      () => manager.ask({ conversationId, docId: 'doc-a', index, question }),
      (err) => {
        assert.ok(err instanceof AIProviderError);
        assert.equal(err.code, AI_ERROR.EMPTY_QUESTION);
        assert.equal(err.message, 'Type a question first.');
        return true;
      }
    );
  }
  assert.equal(provider.calls.length, 0, 'no provider work for an empty question');
  assert.deepEqual(events, []);
  assert.deepEqual(manager.history(conversationId), []);

  // Surrounding whitespace is trimmed, not treated as an error.
  await manager.ask({ conversationId, docId: 'doc-a', index, question: '  What is retrieval?  ' });
  assert.equal(provider.calls.length, 1);
  assert.equal(manager.history(conversationId)[0].text, 'What is retrieval?');
  assert.match(provider.calls[0].messages.at(-1).content, /Question: What is retrieval\?/);
});

test('a document with no extracted chunks is refused with NOT_INDEXED', async () => {
  const provider = makeProvider(saying('unused'));
  const { manager, events, index } = makeManager({ provider });
  const { id: conversationId } = manager.create('doc-a');

  await assert.rejects(
    () => manager.ask({
      conversationId,
      docId: 'doc-a',
      index: { ...index, chunks: [], pages: [] },
      question: 'What is retrieval?'
    }),
    (err) => err.code === AI_ERROR.NOT_INDEXED
  );
  assert.equal(provider.calls.length, 0);
  assert.deepEqual(events, []);
});

// ---------------------------------------------------- 8. context scopes --

test('document/page/selection/section narrow retrieval differently, and the selection quote is capped', async () => {
  const search = createFakeSearch();
  const provider = makeProvider(saying('Answer from the scope [S1].'));
  const { manager, events, index } = makeManager({ provider, search });
  const { id: conversationId } = manager.create('doc-a');

  async function runAsk(args) {
    events.length = 0;
    search.calls.length = 0;
    const result = await manager.ask({ conversationId, docId: 'doc-a', index, ...args });
    return {
      result,
      start: events[0],
      calls: [...search.calls]
    };
  }

  // Document mode: no page filter; the current page is only a ranking boost.
  const documentMode = await runAsk({ question: 'What is retrieval?', mode: 'document', context: { page: 3 } });
  assert.equal(documentMode.calls.length, 1, 'one retrieval per turn');
  assert.equal(documentMode.calls[0].index, index, 'the caller\'s index is the index searched');
  assert.equal(documentMode.calls[0].options.pageFilter, null);
  assert.deepEqual(documentMode.calls[0].options.pageBoost, [3]);
  assert.equal(documentMode.calls[0].options.sectionFilter, '');
  assert.equal(documentMode.start.context.mode, 'document');
  assert.deepEqual(documentMode.start.context.pages, []);
  assert.deepEqual(documentMode.result.sources.map((source) => source.page), [1, 2]);

  // Page mode: a hard filter over the current page and the next one.
  const pageMode = await runAsk({ question: 'What is here?', mode: 'page', context: { page: 3 } });
  assert.deepEqual(pageMode.calls[0].options.pageFilter, { from: 3, to: 4 });
  assert.deepEqual(pageMode.calls[0].options.pageBoost, [3]);
  assert.equal(pageMode.start.context.mode, 'page');
  assert.deepEqual(pageMode.start.context.pages, [3, 4]);
  assert.deepEqual(pageMode.result.sources.map((source) => source.page), [3, 4]);

  // Selection mode: located by text, pinned to that page, and S1 is the selection itself.
  const selectionText = 'The limits of the approach are discussed here.';
  const selectionMode = await runAsk({
    question: 'What does this mean?',
    mode: 'selection',
    context: { page: 5, selection: selectionText }
  });
  assert.deepEqual(selectionMode.calls[0].options.pageFilter, { from: 5, to: 5 });
  assert.deepEqual(selectionMode.calls[0].options.pageBoost, [5]);
  assert.equal(selectionMode.start.context.mode, 'selection');
  assert.match(selectionMode.start.context.note, /page 5/);
  assert.equal(selectionMode.result.sources[0].id, 'S1');
  assert.equal(selectionMode.result.sources[0].page, 5);
  assert.ok(selectionMode.result.sources.every((source) => source.page === 5));

  // A long selection is capped, not echoed whole.
  const longSelection = await runAsk({
    question: 'What is the long passage about?',
    mode: 'selection',
    context: { page: 6, selection: LONG_PASSAGE }
  });
  const anchored = longSelection.result.sources[0];
  assert.equal(anchored.page, 6);
  assert.equal(anchored.id, 'S1');
  assert.ok(anchored.quote.length <= LIMITS.maxQuoteChars, 'quote respects LIMITS.maxQuoteChars');
  assert.ok(anchored.quote.length < LONG_PASSAGE.length, 'the whole selection is not sent back');
  assert.ok(anchored.rects.length > 0, 'the selection carries real geometry');

  // Section mode: a filter from the heading to the page before the next heading.
  const sectionMode = await runAsk({
    question: 'Summarize the learning chapter.',
    mode: 'section',
    context: { section: 'Learning' }
  });
  assert.equal(sectionMode.calls[0].options.sectionFilter, 'Learning');
  assert.deepEqual(sectionMode.calls[0].options.pageFilter, { from: 3, to: 6 });
  assert.equal(sectionMode.start.context.mode, 'section');
  assert.equal(sectionMode.start.context.section, 'Learning');
});

// -------------------------------------------------- 9. provider failures --

test('a provider failure emits an error event, rejects ask(), and is never committed to history', async () => {
  const failure = new AIProviderError('The provider is rate limiting requests.', {
    code: AI_ERROR.PROVIDER_RATE_LIMIT,
    status: 429,
    retryable: true,
    providerId: 'fake-provider'
  });
  const provider = makeProvider(async ({ onDelta }) => {
    onDelta('half an answer');
    throw failure;
  });
  const { manager, events, index } = makeManager({ provider });
  const { id: conversationId } = manager.create('doc-a');

  await assert.rejects(
    () => manager.ask({ conversationId, docId: 'doc-a', index, question: 'What is retrieval?' }),
    (err) => {
      assert.equal(err, failure);
      assert.equal(err.code, AI_ERROR.PROVIDER_RATE_LIMIT);
      return true;
    }
  );

  assert.deepEqual(events.map((event) => event.type), ['start', 'delta', 'error']);
  assert.equal(events[2].code, AI_ERROR.PROVIDER_RATE_LIMIT);
  assert.equal(events[2].message, 'The provider is rate limiting requests.');
  assert.equal(events.some((event) => event.type === 'done'), false);
  assert.deepEqual(manager.history(conversationId), [], 'a failed turn leaves no half-answer in history');
  assert.equal(manager.isRunning(conversationId), false);
});
