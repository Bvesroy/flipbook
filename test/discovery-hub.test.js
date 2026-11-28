// test/discovery-hub.test.js
//
// The Discovery hub is where the app talks to the outside world, so its pieces
// are tested where each one can be wrong alone: a queue that quietly serialises,
// a per-host cap that starves the second source, a search fan-out that hides a
// dead leg, a reader that runs a page's script, an assistant that sends a whole
// result page and a browser that accepts `file:`.
//
// Everything here is offline: fake executors, fake providers and a fake fetch.
const { test } = require('node:test');
const assert = require('node:assert');

const { createDownloadQueue, hostOf } = require('../main/discovery/queue.js');
const { createHubSearch, normalizePaper, normalizeBook } = require('../main/discovery/search.js');
const { createAssistant } = require('../main/discovery/assistant.js');
const { createReader, extractText } = require('../main/discovery/reader.js');
const { normalizeUrl, resolveAddress, createBrowserHost } = require('../main/discovery/browse.js');
const { createDiscoveryService } = require('../main/discovery/service.js');
const constants = require('../main/discovery/constants.js');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function memoryStore(initial = {}) {
  const map = new Map(Object.entries(initial));
  return {
    getState: (key) => (map.has(key) ? map.get(key) : null),
    setState: (key, value) => { map.set(key, value); },
    _map: map
  };
}

// -------------------------------------------------------------------- queue

test('the queue runs several downloads at once, not one after another', async () => {
  const active = { now: 0, peak: 0 };
  const queue = createDownloadQueue({
    concurrency: 3,
    executors: {
      slow: async (payload, ctx) => {
        active.now += 1;
        active.peak = Math.max(active.peak, active.now);
        await sleep(30);
        ctx.report({ bytes: 10, total: 10 });
        active.now -= 1;
        return { bytes: 10 };
      }
    }
  });

  queue.add(Array.from({ length: 6 }, (_, i) => ({ kind: 'slow', label: `job ${i}` })));
  const status = await queue.drain();
  assert.strictEqual(active.peak, 3, `peak concurrency was ${active.peak}`);
  assert.strictEqual(status.stats.done, 6);
  assert.strictEqual(status.stats.bytes, 60);
});

test('a single host is capped even when there are free workers', async () => {
  let active = 0;
  let peak = 0;
  const queue = createDownloadQueue({
    concurrency: 6,
    perHost: 2,
    executors: {
      slow: async () => {
        active += 1;
        peak = Math.max(peak, active);
        await sleep(20);
        active -= 1;
        return {};
      }
    }
  });

  queue.add(Array.from({ length: 5 }, () => ({ kind: 'slow', label: 'same host', url: 'https://mirror.example/file.pdf' })));
  await queue.drain();
  assert.strictEqual(peak, 2, `per-host cap allowed ${peak} concurrent requests`);
});

test('a failed download is retried once, then reported', async () => {
  let attempts = 0;
  const queue = createDownloadQueue({
    concurrency: 1,
    maxAttempts: 2,
    retryBaseMs: 1,
    executors: {
      bad: async () => {
        attempts += 1;
        throw new Error('mirror closed the connection');
      }
    }
  });

  queue.add({ kind: 'bad', label: 'will fail' });
  const status = await queue.drain();
  assert.strictEqual(attempts, 2);
  assert.strictEqual(status.stats.failed, 1);
  assert.match(status.items[0].error, /mirror closed/);
});

test('a non-retryable failure is not retried', async () => {
  let attempts = 0;
  const queue = createDownloadQueue({
    concurrency: 1,
    maxAttempts: 3,
    executors: {
      bad: async () => {
        attempts += 1;
        throw Object.assign(new Error('that record has no file'), { retryable: false });
      }
    }
  });
  queue.add({ kind: 'bad', label: 'no file' });
  const status = await queue.drain();
  assert.strictEqual(attempts, 1);
  assert.strictEqual(status.stats.failed, 1);
});

test('an unknown job kind is recorded as failed instead of throwing', async () => {
  const queue = createDownloadQueue({ executors: {} });
  const ids = queue.add([{ kind: 'nonsense', label: 'mystery' }]);
  assert.strictEqual(ids.length, 1);
  const status = queue.status();
  assert.strictEqual(status.items[0].state, 'failed');
  assert.match(status.items[0].error, /no downloader/i);
});

test('a cancelled job releases its worker and is marked cancelled', async () => {
  const queue = createDownloadQueue({
    concurrency: 1,
    executors: {
      hang: async (payload, ctx) => {
        await new Promise((resolve, reject) => {
          ctx.signal.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' })));
        });
      }
    }
  });
  const [id] = queue.add({ kind: 'hang', label: 'hangs' });
  await sleep(20);
  assert.strictEqual(queue.status().items[0].state, 'running');
  queue.cancel(id);
  const status = await queue.drain();
  assert.strictEqual(status.items[0].state, 'cancelled');
});

test('retryFailed re-queues only the failures', async () => {
  let fail = true;
  const queue = createDownloadQueue({
    maxAttempts: 1,
    retryBaseMs: 1,
    executors: {
      flaky: async () => {
        if (fail) throw Object.assign(new Error('offline'), { retryable: false });
        return { bytes: 1 };
      }
    }
  });
  queue.add([{ kind: 'flaky', label: 'a' }, { kind: 'flaky', label: 'b' }]);
  await queue.drain();
  assert.strictEqual(queue.stats().failed, 2);
  fail = false;
  const ids = queue.retryFailed();
  assert.strictEqual(ids.length, 2);
  const status = await queue.drain();
  assert.strictEqual(status.stats.done, 2);
  assert.strictEqual(status.stats.failed, 0);
});

test('concurrency is clamped to the contract range', () => {
  const queue = createDownloadQueue({ concurrency: 99, executors: {} });
  assert.strictEqual(queue.concurrency(), constants.DOWNLOAD_LIMITS.maxConcurrency);
  queue.setConcurrency(0);
  assert.strictEqual(queue.concurrency(), constants.DOWNLOAD_LIMITS.minConcurrency);
});

test('a URL host is read without a URL object and defaults to local', () => {
  assert.strictEqual(hostOf('https://annas-archive.gd/dyn/api/x'), 'annas-archive.gd');
  assert.strictEqual(hostOf('not a url'), 'local');
});

// ------------------------------------------------------------------- search

function fakeResearch(entries, opts = {}) {
  return {
    async search({ search_query }) {
      if (opts.throws) throw new Error('arXiv is down');
      if (opts.hang) return new Promise(() => {});
      return { entries: entries.map((e) => ({ ...e, query: search_query })), total: entries.length };
    }
  };
}

function fakeAnnas(results, opts = {}) {
  return {
    async search() {
      if (opts.throws) throw new Error('mirror refused the query');
      if (opts.hang) return new Promise(() => {});
      return { results, total: results.length, page: 1 };
    }
  };
}

test('one query fans out to both catalogues and comes back as one list', async () => {
  const hub = createHubSearch({
    research: fakeResearch([{ arxivId: '2401.00001', title: 'A paper about grain', authors: ['Ada Lovelace'], published: '2024-01-01' }]),
    annas: fakeAnnas([{ md5: 'a'.repeat(32), title: 'A book about grain', authors: 'Grace Hopper', year: '1952' }])
  });
  const result = await hub.search({ query: 'grain' });
  assert.strictEqual(result.items.length, 2);
  assert.deepStrictEqual(result.items.map((i) => i.kind).sort(), ['book', 'paper']);
  assert.strictEqual(result.legs.length, 2);
  assert.ok(result.legs.every((leg) => leg.ok));
  const paper = result.items.find((i) => i.kind === 'paper');
  assert.strictEqual(paper.source, 'arxiv');
  assert.strictEqual(paper.year, 2024);
  assert.strictEqual(paper.landingUrl, 'https://arxiv.org/abs/2401.00001');
});

test('a dead leg is reported, not silently turned into an empty result set', async () => {
  const hub = createHubSearch({
    research: fakeResearch([], { throws: true }),
    annas: fakeAnnas([{ md5: 'b'.repeat(32), title: 'Still here' }])
  });
  const result = await hub.search({ query: 'anything' });
  assert.strictEqual(result.items.length, 1);
  const arxiv = result.legs.find((l) => l.source === 'arxiv');
  assert.strictEqual(arxiv.ok, false);
  assert.match(arxiv.error, /down/);
});

test('a books search where the mirror is unreachable is not cached, so a retry really retries', async () => {
  // Otherwise one bad minute becomes fifteen minutes of "No results found",
  // served from a cache of a failure.
  let calls = 0;
  const hub = createHubSearch({
    annas: {
      async search() {
        calls += 1;
        throw new Error("Anna's Archive could not be reached on any mirror (annas-archive.gd, annas-archive.gl, annas-archive.pk).");
      }
    }
  });

  const first = await hub.books({ query: 'the name of the rose' });
  assert.strictEqual(first.items.length, 0);
  const leg = first.legs.find((l) => l.source === 'annas');
  assert.strictEqual(leg.ok, false, 'the failure is reported, not hidden');
  assert.match(leg.error, /any mirror/);

  await hub.books({ query: 'the name of the rose' });
  assert.strictEqual(calls, 2, 'the second attempt went back to the mirror');
});

test('a books search that answers is cached and names its one source', async () => {
  let calls = 0;
  const hub = createHubSearch({
    annas: {
      async search() {
        calls += 1;
        return { results: [{ md5: 'e'.repeat(32), title: 'The Name of the Rose', author: 'Umberto Eco', year: '1980' }], total: 1 };
      }
    }
  });

  const result = await hub.books({ query: 'the name of the rose' });
  assert.strictEqual(result.items.length, 1);
  assert.strictEqual(result.items[0].kind, 'book');
  assert.strictEqual(result.items[0].source, 'annas');
  assert.strictEqual(result.legs.find((l) => l.source === 'annas').ok, true);

  await hub.books({ query: 'the name of the rose' });
  assert.strictEqual(calls, 1, 'the answered page is reused');
});

test('a leg that exceeds its budget is reported as slow', async () => {  const hub = createHubSearch({
    research: fakeResearch([], { hang: true }),
    annas: fakeAnnas([{ md5: 'c'.repeat(32), title: 'Answered' }]),
    legTimeoutMs: 25
  });
  const result = await hub.search({ query: 'slow network' });
  const arxiv = result.legs.find((l) => l.source === 'arxiv');
  assert.strictEqual(arxiv.ok, false);
  assert.strictEqual(arxiv.slow, true);
});

test('identical titles from the two legs are deduped, different kinds are not', async () => {
  const hub = createHubSearch({
    research: fakeResearch([
      { arxivId: '1', title: 'Same Title' },
      { arxivId: '2', title: 'Other Title' }
    ]),
    annas: fakeAnnas([{ md5: 'd'.repeat(32), title: 'Same Title', year: '2001' }])
  });
  const result = await hub.search({ query: 'xx' });
  const titles = result.items.map((i) => `${i.kind}:${i.title}`);
  assert.deepStrictEqual(titles.sort(), ['book:Same Title', 'paper:Other Title', 'paper:Same Title']);
});

test('a query shorter than the contract minimum does not hit the network', async () => {
  let calls = 0;
  const hub = createHubSearch({
    research: { async search() { calls += 1; return { entries: [] }; } },
    annas: { async search() { calls += 1; return { results: [] }; } }
  });
  const result = await hub.search({ query: 'a' });
  assert.strictEqual(calls, 0);
  assert.match(result.error, /at least/);
});

test('books and papers can be searched on their own', async () => {
  const hub = createHubSearch({
    research: fakeResearch([{ arxivId: '3', title: 'Paper only' }]),
    annas: fakeAnnas([{ md5: 'e'.repeat(32), title: 'Book only' }])
  });
  assert.strictEqual((await hub.papers({ query: 'only' })).items.length, 1);
  assert.strictEqual((await hub.books({ query: 'only' })).items.length, 1);
  assert.strictEqual((await hub.books({ query: 'only' })).items[0].kind, 'book');
});

test('normalisation keeps the raw record so a download can be exact', () => {
  const paper = normalizePaper({ arxivId: '2401.1', title: 'T', pdfUrl: 'https://arxiv.org/pdf/2401.1', thumbnailUrl: 'https://upload.wikimedia.org/paper.jpg' });
  assert.strictEqual(paper.raw.arxivId, '2401.1');
  assert.strictEqual(paper.pdfUrl, 'https://arxiv.org/pdf/2401.1');
  assert.strictEqual(paper.thumbnailUrl, 'https://upload.wikimedia.org/paper.jpg');
  assert.strictEqual(normalizePaper({ title: 'No image', thumbnailUrl: 'http://example.com/paper.jpg' }).thumbnailUrl, null);
  const book = normalizeBook({ md5: 'F'.repeat(32), title: 'B', coverUrl: 'javascript:alert(1)' });
  assert.strictEqual(book.md5, 'f'.repeat(32));
  assert.strictEqual(book.coverUrl, null, 'a non-http cover must not become an img src');
});

// ------------------------------------------------------------------- reader

test('reader extraction drops scripts and styles and keeps block structure', () => {
  const html = `
    <html><head><title>Grain and Paper</title><style>body{color:red}</style></head>
    <body><nav>menu</nav><h1>Grain</h1><p>First&nbsp;paragraph &amp; more.</p>
    <script>alert('x')</script><p>Second paragraph.</p></body></html>`;
  const { text } = extractText(html);
  assert.match(text, /Grain/);
  assert.match(text, /First paragraph & more\./);
  assert.match(text, /Second paragraph/);
  assert.ok(!/alert/.test(text), 'script text leaked into the reader');
  assert.ok(!/color:red/.test(text), 'css leaked into the reader');
  assert.ok(!/menu/.test(text), 'navigation leaked into the reader');
});

test('reader refuses a non-http target before any request', async () => {
  let called = 0;
  const reader = createReader({ fetchImpl: async () => { called += 1; throw new Error('should not run'); } });
  const result = await reader.read('file:///etc/passwd');
  assert.strictEqual(result.ok, false);
  assert.strictEqual(called, 0);
});

test('reader reports an HTTP failure instead of throwing', async () => {
  const reader = createReader({
    fetchImpl: async () => ({ ok: false, status: 403, headers: { get: () => 'text/html' }, text: async () => '' })
  });
  const result = await reader.read('https://example.com/paper');
  assert.strictEqual(result.ok, false);
  assert.match(result.error, /403/);
});

test('reader returns page text for a real fetch', async () => {
  const reader = createReader({
    fetchImpl: async () => ({
      ok: true,
      status: 200,
      headers: { get: () => 'text/html; charset=utf-8' },
      text: async () => '<title>Title</title><p>Body copy.</p>'
    })
  });
  const result = await reader.read('https://example.com');
  assert.strictEqual(result.ok, true);
  assert.strictEqual(result.title, 'Title');
  assert.match(result.text, /Body copy/);
});

// ------------------------------------------------------------------ browser

test('the address bar accepts http(s) only', () => {
  assert.strictEqual(normalizeUrl('https://arxiv.org/abs/1'), 'https://arxiv.org/abs/1');
  assert.strictEqual(normalizeUrl('arxiv.org'), 'https://arxiv.org/');
  assert.strictEqual(normalizeUrl('file:///etc/passwd'), null);
  assert.strictEqual(normalizeUrl('javascript:alert(1)'), null);
  assert.strictEqual(normalizeUrl('data:text/html,<h1>x</h1>'), null);
  assert.strictEqual(normalizeUrl(`https://example.com/${'a'.repeat(4000)}`), null);
});

test('a bare phrase becomes a web search, not a broken host', () => {
  const url = resolveAddress('grain boundary diffusion');
  assert.match(url, /^https:\/\/duckduckgo\.com\/\?q=grain(%20|\+)boundary/);
});

test('the browser host refuses to navigate without a window and reports state', async () => {
  const host = createBrowserHost({ WebContentsViewImpl: class {}, getWindow: () => null });
  const res = await host.navigate('https://example.com');
  assert.strictEqual(res.ok, false);
  assert.match(res.error, /window/i);
  assert.strictEqual(host.state().open, false);
});

// ---------------------------------------------------------------- assistant

function fakeProviders({ fail = false } = {}) {
  return {
    async resolve() {
      if (fail) {
        const err = new Error('No API key is saved for OpenAI.');
        err.code = 'no-credential';
        throw err;
      }
      return {
        id: 'openai',
        label: 'OpenAI-compatible',
        model: 'gpt-4o-mini',
        async chat({ messages, onDelta }) {
          const user = messages[messages.length - 1].content;
          assert.match(user, /Results on screen/);
          if (onDelta) onDelta('Because ');
          if (onDelta) onDelta('the abstract says so.');
          return { text: 'Because the abstract says so.', model: 'gpt-4o-mini', usage: { total_tokens: 12 } };
        }
      };
    }
  };
}

test('the assistant answers from the result list it was given', async () => {
  const assistant = createAssistant({ providers: fakeProviders() });
  const deltas = [];
  const result = await assistant.ask({
    mode: 'summarise',
    context: { query: 'grain', items: [{ title: 'A paper', authors: ['Ada'], year: 2020, abstract: 'About grain.' }] },
    onDelta: (piece) => deltas.push(piece)
  });
  assert.strictEqual(result.ok, true);
  assert.strictEqual(result.answer, 'Because the abstract says so.');
  assert.deepStrictEqual(deltas, ['Because ', 'the abstract says so.']);
});

test('the assistant without a provider explains what to fix instead of throwing', async () => {
  const assistant = createAssistant({ providers: fakeProviders({ fail: true }) });
  const status = await assistant.status();
  assert.strictEqual(status.configured, false);
  assert.match(status.hint, /key/i);
  const result = await assistant.ask({ context: { items: [] } });
  assert.strictEqual(result.ok, false);
  assert.match(result.error, /key/i);
});

test('the assistant context is bounded even for a huge page of results', () => {
  const assistant = createAssistant({ providers: null });
  const items = Array.from({ length: 100 }, (_, i) => ({ title: `T${i}`, abstract: 'x'.repeat(5000) }));
  const text = assistant._internals.buildContext({ items, query: 'q' });
  assert.ok(text.length <= constants.AI_LIMITS.maxContextChars + 1, `context was ${text.length} characters`);
  assert.ok(!/T12/.test(text), 'items past the contract limit were included');
});

// ------------------------------------------------------------------ service

test('the service maps a selection to the right downloader and skips the impossible', async () => {
  const imported = [];
  const downloaded = [];
  const service = createDiscoveryService({
    store: memoryStore(),
    research: fakeResearch([]),
    annas: { async download({ md5 }) { downloaded.push(md5); return { path: '/tmp/x.pdf', bytes: 2048 }; } },
    finder: { async importDiscovered(paper) { imported.push(paper.arxivId); return { ok: true, bytes: 100 }; } },
    ai: null,
    log: () => {}
  });

  const result = service.download([
    { kind: 'paper', title: 'Has a PDF', raw: { arxivId: '2401.1', pdfUrl: 'https://arxiv.org/pdf/2401.1' } },
    { kind: 'paper', title: 'No PDF at all', raw: { title: 'No PDF at all' } },
    { kind: 'book', title: 'Has an md5', md5: 'f'.repeat(32) },
    { kind: 'book', title: 'No md5', md5: '' }
  ]);
  assert.strictEqual(result.queued, 2);
  assert.strictEqual(result.skipped.length, 2);
  const status = await service._internals.queue.drain();
  assert.strictEqual(status.stats.done, 2);
  assert.deepStrictEqual(imported, ['2401.1']);
});

test('the service overview names every pane, source and limit', async () => {
  const service = createDiscoveryService({
    store: memoryStore(),
    research: fakeResearch([]),
    annas: fakeAnnas([]),
    ai: null,
    log: () => {}
  });
  const overview = await service.overview();
  assert.deepStrictEqual(overview.panes, constants.PANES);
  assert.deepStrictEqual(overview.sources.map((s) => s.id), ['arxiv', 'annas', 'web']);
  assert.strictEqual(overview.settings.concurrency, constants.DOWNLOAD_LIMITS.defaultConcurrency);
});

test('settings are clamped and persisted, not trusted', () => {
  const store = memoryStore();
  const service = createDiscoveryService({ store, research: null, annas: null, log: () => {} });
  assert.strictEqual(service.setConcurrency(99), constants.DOWNLOAD_LIMITS.maxConcurrency);
  assert.strictEqual(service.setConcurrency(-3), constants.DOWNLOAD_LIMITS.minConcurrency);
  const stored = JSON.parse(store.getState(constants.SETTINGS_KEY));
  assert.strictEqual(stored.concurrency, constants.DOWNLOAD_LIMITS.minConcurrency);
  const settings = service.updateSettings({ homePage: 'javascript:alert(1)' });
  assert.strictEqual(settings.homePage, constants.DEFAULT_SETTINGS.homePage);
});

test('pane names from the old sidebar still land somewhere sensible', () => {
  const service = createDiscoveryService({ store: memoryStore(), log: () => {} });
  assert.strictEqual(service.paneOf('discover'), 'search');
  assert.strictEqual(service.paneOf('annas'), 'books');
  assert.strictEqual(service.paneOf('queue'), 'downloads');
  assert.strictEqual(service.paneOf('nonsense'), 'search');
});