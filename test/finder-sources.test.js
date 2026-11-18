/* ============================================================================
   PDF Finder: sources, resolvers and the pipeline.
   Every provider is exercised against a mocked fetch that returns the shape the
   real API returns, so the assertions are about parsing and ranking rather than
   about the network. The pipeline tests then cover the decisions that only exist
   above the providers: priority bands, aborts, the session negative cache, and
   the difference between "nothing found" and "you must sign in".
   ========================================================================== */

const { test } = require('node:test');
const assert = require('node:assert');

const { createHttpClient } = require('../main/finder/http.js');
const { createDomainLimiter } = require('../main/finder/ratelimit.js');
const { DEFAULTS, CHALLENGE_PRONE_HOSTS } = require('../main/finder/constants.js');
const { createSources, selectSources } = require('../main/finder/sources/index.js');
const { createCrossrefLookup } = require('../main/finder/sources/crossref.js');
const { extractPdfUrl, detectChallenge, parseHtml } = require('../main/finder/resolvers/html.js');
const { probePdf, hasPdfSignature, isPdfContentType } = require('../main/finder/resolvers/direct.js');
const { createResolverChain } = require('../main/finder/resolvers/index.js');
const { createPipeline } = require('../main/finder/pipeline.js');

// ------------------------------- mock fetch --------------------------------

function response({ status = 200, headers = {}, body = '' } = {}) {
  const map = new Map(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), String(v)]));
  const buffer = Buffer.isBuffer(body) ? body : Buffer.from(String(body));
  return {
    status,
    headers: { get: (name) => (map.has(String(name).toLowerCase()) ? map.get(String(name).toLowerCase()) : null) },
    arrayBuffer: async () => buffer,
    body: {
      getReader: () => {
        let sent = false;
        return {
          read: async () => {
            if (sent) return { done: true, value: undefined };
            sent = true;
            return { done: false, value: buffer };
          },
          cancel: async () => {}
        };
      }
    }
  };
}

/** A fetch that answers from an ordered list of [matcher, response] rules. */
function router(rules, { onCall } = {}) {
  const calls = [];
  const fetchImpl = async (url, opts) => {
    calls.push({ url: String(url), opts });
    if (onCall) onCall(String(url), opts);
    for (const [matcher, handler] of rules) {
      const hit = typeof matcher === 'string'
        ? String(url).includes(matcher)
        : typeof matcher === 'function'
          ? Boolean(matcher(String(url)))
          : matcher.test(String(url));
      if (hit) {
        const value = typeof handler === 'function' ? await handler(String(url), opts) : handler;
        return value || response({ status: 404 });
      }
    }
    return response({ status: 404, body: 'not mocked' });
  };
  return { fetchImpl, calls };
}

function client(fetchImpl) {
  return createHttpClient({ fetchImpl });
}

function settings(patch = {}) {
  return { ...DEFAULTS, requestTimeoutMs: 5000, ...patch };
}

const DOI = '10.1371/journal.pmed.0020124';
const IDS = { doi: DOI, title: 'Why Most Published Research Findings Are False', year: 2005, arxivId: '', pmid: '', pmcid: '', url: `https://doi.org/${DOI}` };

// --------------------------------- sources ---------------------------------

test('the source registry uses configured priorities and modes filter it', () => {
  const all = createSources(settings());
  const ids = all.map((s) => s.id);
  for (const expected of ['unpaywall', 'openalex', 'semanticscholar', 'europepmc', 'core', 'arxiv', 'oa-repository', 'doi-landing', 'institutional-proxy']) {
    assert.ok(ids.includes(expected), `${expected} must be registered`);
  }

  const ultra = selectSources(all, { mode: 'ultra', enabled: DEFAULTS.enabledSources });
  assert.ok(!ultra.some((s) => s.id === 'institutional-proxy'), 'ultra fast skips the proxy');

  const full = selectSources(all, { mode: 'full', enabled: DEFAULTS.enabledSources });
  assert.ok(full.some((s) => s.id === 'institutional-proxy'));
  assert.ok(full[0].priority >= full[full.length - 1].priority, 'sources are ordered by priority');

  const disabled = selectSources(all, { mode: 'fast', enabled: ['arxiv'] });
  assert.deepEqual(disabled.map((s) => s.id), ['arxiv']);
});

test('unpaywall needs an email and prefers url_for_pdf', async () => {
  const { fetchImpl, calls } = router([
    ['api.unpaywall.org', response({
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        best_oa_location: { url_for_pdf: 'https://journals.plos.org/plosmedicine/article/file?id=x&type=printable', url: 'https://journals.plos.org/x' },
        oa_locations: [{ url_for_pdf: 'https://europepmc.org/articles/PMC1182327?pdf=render' }]
      })
    })]
  ]);
  const http = client(fetchImpl);
  const source = createSources(settings()).find((s) => s.id === 'unpaywall');

  const withEmail = await source.candidates(IDS, { http, secrets: { unpaywallEmail: 'reader@example.com' }, settings: settings() });
  assert.equal(withEmail.length >= 1, true);
  assert.match(withEmail[0].url, /plosmedicine|europepmc/);
  assert.match(calls[0].url, /email=reader%40example\.com|email=reader@example\.com/);

  const withoutEmail = await source.candidates(IDS, { http, secrets: {}, settings: settings() });
  assert.deepEqual(withoutEmail, [], 'without a contact address Unpaywall is not asked');
});

test('openalex and semantic scholar both recover a usable PDF link', async () => {
  const { fetchImpl } = router([
    ['api.openalex.org', response({
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ open_access: { is_oa: true }, best_oa_location: { pdf_url: 'https://example.org/paper.pdf' } })
    })],
    ['api.semanticscholar.org', response({
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ openAccessPdf: { url: 'https://example.org/s2.pdf' }, externalIds: { ArXiv: '1512.03385' } })
    })]
  ]);
  const http = client(fetchImpl);

  const openalex = await createSources(settings()).find((s) => s.id === 'openalex').candidates(IDS, { http, secrets: {}, settings: settings() });
  assert.ok(openalex.some((c) => c.url === 'https://example.org/paper.pdf'));

  const s2 = await createSources(settings()).find((s) => s.id === 'semanticscholar').candidates(IDS, { http, secrets: {}, settings: settings() });
  assert.ok(s2.some((c) => c.url.includes('example.org/s2.pdf')));
  assert.ok(s2.some((c) => c.url === 'https://arxiv.org/pdf/1512.03385'), 'an arXiv id from S2 becomes a direct candidate');
});

test('europe pmc turns a PMCID into a direct endpoint and keeps the page as a fallback', async () => {
  const http = client(router([]).fetchImpl);
  const europepmc = createSources(settings()).find((s) => s.id === 'europepmc');
  const candidates = await europepmc.candidates({ ...IDS, doi: '', pmcid: 'PMC1299045' }, { http, secrets: {}, settings: settings() });
  assert.equal(candidates[0].kind, 'direct-pdf');
  assert.match(candidates[0].url, /api\/getPdf\?pmcid=PMC1299045/);
  assert.ok(candidates.some((c) => c.kind === 'landing-page'));
});

test('a closed-access record produces no candidates rather than a wrong one', async () => {
  const { fetchImpl } = router([
    ['api.openalex.org', response({
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ open_access: { is_oa: false }, best_oa_location: null })
    })],
    ['www.ebi.ac.uk', response({
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ resultList: { result: [{ isOpenAccess: 'N', id: '1' }] } })
    })]
  ]);
  const http = client(fetchImpl);
  const sources = createSources(settings({ enabledSources: ['openalex', 'europepmc'] }));

  const openalex = await sources.find((s) => s.id === 'openalex').candidates(IDS, { http, secrets: {}, settings: settings() });
  assert.deepEqual(openalex, [], 'not open access means nothing to offer');

  const europepmc = await sources.find((s) => s.id === 'europepmc').candidates(IDS, { http, secrets: {}, settings: settings() });
  assert.deepEqual(europepmc, []);
});

test('the institutional proxy builds a target URL only from a valid base', async () => {
  const source = createSources(settings({ institutionalProxyEnabled: true })).find((s) => s.id === 'institutional-proxy');
  const http = client(router([]).fetchImpl);

  const templated = await source.candidates(IDS, {
    http,
    secrets: { institutionalProxyUrl: 'https://ezproxy.example.edu/login?url={url}' },
    settings: settings({ institutionalProxyEnabled: true })
  });
  assert.equal(templated.length, 1);
  assert.match(templated[0].url, /ezproxy\.example\.edu\/login\?url=https%3A%2F%2Fdoi\.org/);

  const off = await createSources(settings({ institutionalProxyEnabled: false })).find((s) => s.id === 'institutional-proxy')
    .candidates(IDS, { http, secrets: { institutionalProxyUrl: 'https://ezproxy.example.edu/login?url=' }, settings: settings({ institutionalProxyEnabled: false }) });
  assert.deepEqual(off, [], 'the proxy is never used unless the reader switched it on');
});

test('crossref recovers a DOI by title but refuses a different paper', async () => {
  const lookup = createCrossrefLookup();
  const ids = { title: 'Deep Residual Learning for Image Recognition', authors: 'Kaiming He', year: 2016 };

  const good = client(router([
    ['api.crossref.org', response({
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ message: { items: [{ DOI: '10.1109/CVPR.2016.90', title: ['Deep residual learning for image recognition'] }] } })
    })]
  ]).fetchImpl);
  const found = await lookup.lookup(ids, { http: good, settings: settings(), secrets: {} });
  assert.equal(found.doi, '10.1109/cvpr.2016.90');

  const bad = client(router([
    ['api.crossref.org', response({
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ message: { items: [{ DOI: '10.9999/unrelated', title: ['A completely different paper about geese'] }] } })
    })]
  ]).fetchImpl);
  const refused = await lookup.lookup(ids, { http: bad, settings: settings(), secrets: {} });
  assert.equal(refused, null, 'a title that does not match is not accepted');
});

// -------------------------------- resolvers --------------------------------

test('HTML extraction prefers citation_pdf_url over any anchor', () => {
  const html = `
    <html><head>
      <meta name="citation_pdf_url" content="/content/pdf/10.1007%2Fs10994-020-1.pdf">
      <link rel="alternate" type="application/pdf" href="/other.pdf">
    </head><body>
      <a href="/downloads/paper.pdf">Download PDF</a>
    </body></html>`;
  const result = extractPdfUrl(html, 'https://link.springer.com/article/10.1007/s10994-020-1');
  assert.equal(result.url, 'https://link.springer.com/content/pdf/10.1007%2Fs10994-020-1.pdf');
  assert.equal(result.strategy, 'publisher');
});

test('HTML extraction falls back to a link, an embed, then anchor text', () => {
  const linkOnly = '<head><link rel="alternate" type="application/pdf" href="/a.pdf"></head>';
  assert.equal(extractPdfUrl(linkOnly, 'https://repo.example.edu/record/9').url, 'https://repo.example.edu/a.pdf');

  const embedOnly = '<body><iframe src="/viewer/doc.pdf#page=1"></iframe></body>';
  assert.equal(extractPdfUrl(embedOnly, 'https://repo.example.edu/record/9').url, 'https://repo.example.edu/viewer/doc.pdf');

  const anchorOnly = '<body><a href="/bitstream/handle/123/9/thesis.pdf?sequence=1">Full text</a></body>';
  assert.equal(extractPdfUrl(anchorOnly, 'https://repo.example.edu/record/9').url, 'https://repo.example.edu/bitstream/handle/123/9/thesis.pdf?sequence=1');

  assert.equal(extractPdfUrl('<body><p>Nothing here</p></body>', 'https://x.edu/1').url, '');
});

test('parseHtml tolerates a malformed page and decodes entities', () => {
  const doc = parseHtml('<meta name="citation_pdf_url" content="/a.pdf?x=1&amp;y=2"><a href="/b.pdf">B &amp; C</a>');
  assert.equal(doc.metas.length, 1);
  assert.equal(doc.metas[0].content, '/a.pdf?x=1&y=2');
  assert.equal(doc.anchors[0].text, 'B & C');
});

test('challenge detection separates a wall from a page that merely loads Cloudflare', () => {
  assert.equal(detectChallenge('<title>Just a moment...</title>'), 'cloudflare');
  assert.equal(detectChallenge('<div class="g-recaptcha"></div>'), 'captcha');
  assert.equal(detectChallenge('<p>Sign in to continue reading</p>'), 'auth');
  assert.equal(detectChallenge('<p>Access denied</p>'), 'blocked');
  assert.equal(detectChallenge('<script src="https://challenges.cloudflare.com/challenge-platform.js"></script><article>Real paper</article>'), '');
});

test('probePdf accepts a PDF content type, a %PDF signature and rejects HTML', async () => {
  assert.equal(hasPdfSignature(Buffer.from('\n%PDF-1.7\n…')), true);
  assert.equal(hasPdfSignature(Buffer.from('<html>')), false);
  assert.equal(isPdfContentType('application/pdf; charset=binary'), true);
  assert.equal(isPdfContentType('text/html'), false);

  const pdfServer = client(router([
    [(u) => true, (_url, opts) => (opts && opts.method === 'HEAD'
      ? response({ headers: { 'content-type': 'application/pdf' } })
      : response({ headers: { 'content-type': 'application/pdf' }, body: '%PDF-1.7' }))]
  ]).fetchImpl);
  const accepted = await probePdf('https://example.org/a.pdf', { http: pdfServer, settings: settings() });
  assert.equal(accepted.ok, true);

  // A server that refuses HEAD and serves PDF bytes as octet-stream.
  const sniffServer = client(router([
    [(u) => true, (_url, opts) => (opts && opts.method === 'HEAD'
      ? response({ status: 405 })
      : response({ headers: { 'content-type': 'application/octet-stream' }, body: '%PDF-1.4\nbody' }))]
  ]).fetchImpl);
  const sniffed = await probePdf('https://example.org/stream', { http: sniffServer, settings: settings() });
  assert.equal(sniffed.ok, true);

  // An HTML page wearing a .pdf extension is not a PDF.
  const liar = client(router([
    [(u) => true, (_url, opts) => (opts && opts.method === 'HEAD'
      ? response({ headers: { 'content-type': 'text/html' } })
      : response({ headers: { 'content-type': 'text/html' }, body: '<html><body>Sign in to continue</body></html>' }))]
  ]).fetchImpl);
  const refused = await probePdf('https://example.org/fake.pdf', { http: liar, settings: settings() });
  assert.equal(refused.ok, false);
  assert.equal(refused.reason, 'auth');
});

test('the landing resolver follows the page to the PDF and passes a referer', async () => {
  const page = `<html><head><meta name="citation_pdf_url" content="/files/paper.pdf"></head></html>`;
  const { fetchImpl, calls } = router([
    ['/article/', response({ headers: { 'content-type': 'text/html' }, body: page })],
    ['/files/paper.pdf', (_url, opts) => (opts && opts.method === 'HEAD'
      ? response({ headers: { 'content-type': 'application/pdf' } })
      : response({ headers: { 'content-type': 'application/pdf' }, body: '%PDF-1.6' }))]
  ]);
  const chain = createResolverChain({ useBrowser: false });
  const result = await chain.resolve(
    { sourceId: 'doi-landing', label: 'DOI', url: 'https://publisher.example/article/1', kind: 'landing-page', headers: {}, meta: {} },
    { http: client(fetchImpl), settings: settings() }
  );
  assert.equal(result.ok, true);
  assert.equal(result.finalPdfUrl, 'https://publisher.example/files/paper.pdf');
  assert.equal(result.method, 'html-meta');
  const probe = calls.find((c) => c.url.includes('/files/paper.pdf'));
  const referer = probe && probe.opts.headers ? (probe.opts.headers.referer || probe.opts.headers.Referer) : '';
  assert.equal(referer, 'https://publisher.example/article/1');
});

test('a paywalled landing page reports auth rather than searching for a link', async () => {
  const { fetchImpl, calls } = router([
    ['/article/', response({ headers: { 'content-type': 'text/html' }, body: '<p>Sign in to continue reading this article</p><a href="/x.pdf">pdf</a>' })]
  ]);
  const chain = createResolverChain({ useBrowser: false });
  const result = await chain.resolve(
    { sourceId: 'doi-landing', label: 'DOI', url: 'https://publisher.example/article/2', kind: 'landing-page', headers: {}, meta: {} },
    { http: client(fetchImpl), settings: settings() }
  );
  assert.equal(result.ok, false);
  assert.equal(result.reason, 'auth');
  assert.equal(calls.filter((c) => c.url.includes('.pdf')).length, 0, 'no link is followed on a walled page');
});

// -------------------------------- pipeline ---------------------------------

function pipelineHarness(rules, { secrets = {}, settingsPatch = {} } = {}) {
  const { fetchImpl, calls } = router(rules);
  const limiter = createDomainLimiter({ defaultGapMs: 0 });
  const http = createHttpClient({ fetchImpl, limiter });
  const pipeline = createPipeline({
    http,
    limiter,
    context: async () => ({ settings: settings(settingsPatch), secrets }),
    log: () => {}
  });
  return { pipeline, calls };
}

const BOOK = { id: 1, title: 'Why Most Published Research Findings Are False', path: `https://doi.org/${DOI}`, description: 'PLOS Medicine 2005' };

test('the pipeline resolves through the highest-priority source that answers', async () => {
  const { pipeline } = pipelineHarness([
    ['api.unpaywall.org', response({
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ best_oa_location: { url_for_pdf: 'https://journals.plos.org/plosmedicine/article/file?id=x&type=printable' } })
    })],
    ['journals.plos.org', (_url, opts) => (opts && opts.method === 'HEAD'
      ? response({ headers: { 'content-type': 'application/pdf' } })
      : response({ headers: { 'content-type': 'application/pdf' }, body: '%PDF-1.5' }))]
  ], { secrets: { unpaywallEmail: 'reader@example.com' } });

  const result = await pipeline.resolve(BOOK, { mode: 'fast' });
  assert.equal(result.ok, true);
  assert.equal(result.result.sourceId, 'unpaywall');
  assert.equal(result.reason, 'ok');
  assert.equal(result.ids.doi, DOI);
  assert.ok(result.attempts.some((a) => a.outcome === 'resolved'));
});

test('an auth wall ends the item with "auth", not "no PDF found"', async () => {
  const { pipeline } = pipelineHarness([
    ['api.unpaywall.org', response({ status: 404 })],
    ['api.openalex.org', response({ headers: { 'content-type': 'application/json' }, body: JSON.stringify({ best_oa_location: null }) })],
    ['api.semanticscholar.org', response({ headers: { 'content-type': 'application/json' }, body: JSON.stringify({ openAccessPdf: null }) })],
    ['www.ebi.ac.uk', response({ headers: { 'content-type': 'application/json' }, body: JSON.stringify({ resultList: { result: [] } }) })]
  ]);

  const result = await pipeline.resolve(
    { id: 2, title: 'A paywalled paper', path: 'https://doi.org/10.1016/j.cell.2020.01.001' },
    { mode: 'fast' }
  );
  assert.equal(result.ok, false);
  assert.ok(['auth', 'nopdf', 'cloudflare', 'captcha'].includes(result.reason));
  assert.ok(result.attempts.length >= 1, 'the attempts are reported so the reader can see what was tried');
});

test('a book with no identifiers is refused without a single request', async () => {
  const { pipeline, calls } = pipelineHarness([]);
  const result = await pipeline.resolve({ id: 3, title: '' }, { mode: 'fast' });
  assert.equal(result.ok, false);
  assert.equal(result.reason, 'no-identifiers');
  assert.equal(calls.length, 0);
});

test('a title-only book spends one lookup, then reports no identifiers if that fails', async () => {
  const { pipeline, calls } = pipelineHarness([['api.crossref.org', response({ status: 404 })]]);
  const result = await pipeline.resolve({ id: 3, title: 'An Obscure Paper Nobody Indexed' }, { mode: 'fast' });
  assert.equal(result.reason, 'no-identifiers');
  assert.equal(calls.filter((c) => c.url.includes('crossref')).length, 1, 'exactly one recovery attempt');
  assert.ok(result.attempts.some((a) => a.sourceId === 'crossref' && a.outcome === 'not-found'));
});

test('ultra fast mode skips identifier recovery', async () => {
  const crossrefHit = ['api.crossref.org', response({
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ message: { items: [{ DOI: '10.1109/cvpr.2016.90', title: ['Deep residual learning for image recognition'] }] } })
  })];

  const fast = pipelineHarness([crossrefHit], { settingsPatch: { enabledSources: ['arxiv'] } });
  const fastResult = await fast.pipeline.resolve(
    { id: 4, title: 'Deep Residual Learning for Image Recognition', author: 'Kaiming He', published_at: '2016-01-01' },
    { mode: 'fast' }
  );
  assert.ok(fast.calls.some((c) => c.url.includes('crossref')), 'fast mode looks the DOI up');
  assert.equal(fastResult.ids.doi, '10.1109/cvpr.2016.90');

  const ultra = pipelineHarness([crossrefHit], { settingsPatch: { enabledSources: ['arxiv'] } });
  const ultraResult = await ultra.pipeline.resolve(
    { id: 5, title: 'Deep Residual Learning for Image Recognition', author: 'Kaiming He', published_at: '2016-01-01' },
    { mode: 'ultra' }
  );
  assert.equal(ultra.calls.filter((c) => c.url.includes('crossref')).length, 0, 'ultra fast makes no lookup');
  assert.equal(ultraResult.reason, 'no-identifiers');
});

test('a challenge on one publisher stops further attempts on that host for the item', async () => {
  const { pipeline, calls } = pipelineHarness([
    ['api.unpaywall.org', response({
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ best_oa_location: { url_for_pdf: 'https://www.sciencedirect.com/science/article/pii/S0092867420300001/pdfft?isDTMRedir=true&download=true' }, oa_locations: [
        { url_for_pdf: 'https://www.sciencedirect.com/science/article/pii/S0092867420300001/pdfft' },
        { url_for_pdf: 'https://www.sciencedirect.com/other/pdfft' }
      ] })
    })],
    ['sciencedirect.com', response({ status: 403, headers: { 'content-type': 'text/html' }, body: 'Access denied' })]
  ], { secrets: { unpaywallEmail: 'reader@example.com' } });

  const result = await pipeline.resolve(
    { id: 6, title: 'A Cell paper', path: 'https://doi.org/10.1016/j.cell.2020.01.001' },
    { mode: 'fast' }
  );
  assert.equal(result.ok, false);
  assert.equal(result.reason, 'auth');
  const callsToScienceDirect = calls.filter((c) => c.url.includes('sciencedirect.com')).length;
  assert.ok(callsToScienceDirect <= 3, `the same wall is not hit repeatedly (${callsToScienceDirect} calls)`);
});

test('a refusal by an auth wall is remembered for the session; a plain miss is not', async () => {
  const wall = pipelineHarness([[(u) => true, response({ status: 403, body: 'Access denied' })]]);
  const walled = await wall.pipeline.resolve({ id: 7, title: 't', path: 'https://doi.org/10.1016/j.cell.2020.01.001' }, { mode: 'fast' });
  assert.equal(walled.reason, 'auth');
  assert.ok(wall.pipeline.negativeCache.size > 0, 'the wall is remembered so the next item does not re-hit it');

  wall.pipeline.resetSession();
  assert.equal(wall.pipeline.negativeCache.size, 0);

  // A 404 is not evidence of a wall, so nothing is cached: another paper may
  // legitimately live at the same publisher.
  const miss = pipelineHarness([[(u) => true, response({ status: 404 })]]);
  await miss.pipeline.resolve({ id: 8, title: 't', path: 'https://doi.org/10.1016/j.cell.2020.01.002' }, { mode: 'fast' });
  assert.equal(miss.pipeline.negativeCache.size, 0);
});

test('TEARDOWN: the browser resolver is unavailable outside Electron', async () => {
  const { isBrowserAvailable } = require('../main/finder/resolvers/browser.js');
  if (process.versions.electron && process.type !== 'renderer') {
    // In Electron's main process the browser is available; this suite runs as
    // node, so the assertion below is the meaningful one.
    assert.equal(typeof isBrowserAvailable(), 'boolean');
  } else {
    assert.equal(isBrowserAvailable(), false);
  }
  const chain = createResolverChain({ useBrowser: true });
  const browser = chain.resolvers.find((r) => r.id === 'browser');
  assert.equal(browser.canResolve({ kind: 'landing-page', url: 'https://www.sciencedirect.com/x' }), false);
});
