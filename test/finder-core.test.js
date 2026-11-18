/* ============================================================================
   PDF Finder: foundations.
   URL safety, rate limiting, the HTTP client's contract, settings clamping and
   identifier extraction. These are the layers everything else is built on, so
   each assertion here is about a rule the rest of the finder relies on.
   ========================================================================== */

const { test } = require('node:test');
const assert = require('node:assert');

const {
  checkUrl,
  isPrivateAddress,
  isSafeUrl,
  nextRedirect,
  headersForHop,
  safeFilename,
  hostMatches,
  normalizeHost
} = require('../main/finder/security.js');
const { createDomainLimiter, gapForHost } = require('../main/finder/ratelimit.js');
const { createHttpClient, headerValue } = require('../main/finder/http.js');
const { FinderError, classifyError, describeReason } = require('../main/finder/errors.js');
const { normalizeSettings, DEFAULT_SETTINGS_FOR_TEST } = require('../main/finder/settings.js');
const { DEFAULTS, REASONS, REASON_SEVERITY } = require('../main/finder/constants.js');
const {
  extractIdentifiers,
  canSearch,
  mergeIdentifiers,
  normalizeDoi,
  isDoi,
  normalizeArxivId,
  normalizePmcid,
  normalizeIsbn,
  titleSimilarity,
  publisherHostForDoi,
  domainOf
} = require('../main/finder/identifiers.js');

// ------------------------------- URL safety --------------------------------

test('checkUrl rejects loopback, link-local, private hosts and non-http schemes', () => {
  for (const bad of [
    'http://127.0.0.1/x.pdf',
    'http://localhost:8080/x.pdf',
    'http://169.254.169.254/latest/meta-data/',
    'http://10.1.2.3/x.pdf',
    'http://192.168.0.4/a.pdf',
    'file:///etc/passwd',
    'javascript:alert(1)',
    'ftp://example.com/x.pdf'
  ]) {
    const result = checkUrl(bad);
    assert.equal(result.ok, false, `${bad} must be refused`);
  }
  assert.equal(checkUrl('https://arxiv.org/pdf/1512.03385').ok, true);
});

test('isPrivateAddress covers RFC1918, CGNAT, link-local and IPv6', () => {
  assert.equal(isPrivateAddress('10.0.0.1'), true);
  assert.equal(isPrivateAddress('172.16.5.4'), true);
  assert.equal(isPrivateAddress('192.168.1.1'), true);
  assert.equal(isPrivateAddress('100.64.1.1'), true);
  assert.equal(isPrivateAddress('169.254.169.254'), true);
  assert.equal(isPrivateAddress('127.0.0.1'), true);
  assert.equal(isPrivateAddress('::1'), true);
  assert.equal(isPrivateAddress('fd00::1'), true);
  assert.equal(isPrivateAddress('8.8.8.8'), false);
  assert.equal(isPrivateAddress('44.218.25.202'), false);
  // A NAT64 address is exactly as public as the IPv4 it carries; rejecting the
  // prefix would break every carrier-grade-NAT network.
  assert.equal(isPrivateAddress('64:ff9b::2cda:19ca'), false);
  assert.equal(isPrivateAddress('64:ff9b::7f00:1'), true);
});

test('nextRedirect refuses an https to http downgrade and cross-host auth reuse', () => {
  assert.equal(nextRedirect('https://a.com/x', 'https://b.com/y').ok, true);
  assert.equal(nextRedirect('https://a.com/x', 'http://b.com/y').ok, false);
  assert.equal(nextRedirect('https://a.com/x', 'https://127.0.0.1/y').ok, false);

  const same = headersForHop({ authorization: 'Bearer x', cookie: 'a=b', accept: 'pdf' }, 'https://a.com/1', 'https://a.com/2');
  assert.equal(same.authorization, 'Bearer x', 'same-host redirect keeps credentials');

  const cross = headersForHop({ authorization: 'Bearer x', cookie: 'a=b', referer: 'https://a.com', accept: 'pdf' }, 'https://a.com/1', 'https://b.com/2');
  assert.equal(cross.authorization, undefined);
  assert.equal(cross.cookie, undefined);
  assert.equal(cross.referer, undefined);
  assert.equal(cross.accept, 'pdf');
});

test('safeFilename never produces a path, a dotfile, or a reserved name', () => {
  assert.equal(safeFilename('Attention Is All You Need: A/B test?'), 'attention-is-all-you-need-a-b-test.pdf');
  assert.equal(safeFilename('../../etc/passwd'), 'etc-passwd.pdf');
  assert.equal(safeFilename('   '), 'document.pdf');
  assert.equal(safeFilename('CON'), 'con-file.pdf');
  assert.ok(!safeFilename('a'.repeat(400)).includes('/'));
  assert.ok(safeFilename('a'.repeat(400)).length <= 94);
  assert.equal(safeFilename('.hidden'), 'hidden.pdf');
});

test('hostMatches accepts a subdomain and refuses a lookalike', () => {
  assert.equal(normalizeHost('WWW.ArXiv.org.'), 'www.arxiv.org');
  assert.equal(hostMatches('link.springer.com', ['springer.com']), true);
  assert.equal(hostMatches('www.researchgate.net', ['researchgate.net']), true);
  assert.equal(hostMatches('notspringer.com', ['springer.com']), false);
  assert.equal(hostMatches('springer.com.evil.example', ['springer.com']), false);
});

// ------------------------------- rate limiting -----------------------------

test('the limiter waits between requests to the same host and not between hosts', async () => {
  // The clock is real here on purpose: a frozen clock would make the assertion
  // vacuous, because the limiter's delay is measured in wall time.
  const limiter = createDomainLimiter({ defaultGapMs: 220, random: () => 0.5 });
  await limiter.wait('a.com');

  const otherStart = Date.now();
  await limiter.wait('b.com');
  assert.ok(Date.now() - otherStart < 60, 'a different host is not delayed');

  const started = Date.now();
  await limiter.wait('a.com');
  const waited = Date.now() - started;
  assert.ok(waited >= 100, `same host must wait its gap, waited ${waited}ms`);
});

test('three challenges put a host in a long cooldown; one success clears it', async () => {
  let clock = 0;
  const limiter = createDomainLimiter({ defaultGapMs: 0, now: () => clock });
  limiter.noteFailure('publisher.com', 'captcha');
  limiter.noteFailure('publisher.com', 'captcha');
  assert.equal(limiter.isCoolingDown('publisher.com'), false, 'two challenges are not a cooldown');
  limiter.noteFailure('publisher.com', 'captcha');
  assert.equal(limiter.isCoolingDown('publisher.com'), true);
  assert.ok(limiter.cooldownRemaining('publisher.com') > 60 * 1000);

  const other = createDomainLimiter({ defaultGapMs: 0, now: () => clock });
  other.noteSuccess('ok.com');
  assert.equal(other.isCoolingDown('ok.com'), false);
  other.noteFailure('ok.com', 'captcha');
  other.noteSuccess('ok.com');
  other.noteFailure('ok.com', 'captcha');
  other.noteFailure('ok.com', 'captcha');
  assert.equal(other.isCoolingDown('ok.com'), false, 'a success between failures resets the count');
});

test('per-host gaps are published for the known APIs and configurable', () => {
  assert.ok(gapForHost('arxiv.org') >= 1000);
  assert.ok(gapForHost('api.openalex.org') <= gapForHost('arxiv.org'));
  const limiter = createDomainLimiter({ defaultGapMs: 500 });
  assert.equal(limiter.configure({ defaultGapMs: 2500 }), 2500);
  assert.equal(limiter.gapForHost('unknown.example'), 2500);
});

// ------------------------------- HTTP client -------------------------------

function fakeResponse({ status = 200, headers = {}, body = '', stream = null } = {}) {
  const map = new Map(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), String(v)]));
  return {
    status,
    headers: { get: (name) => (map.has(String(name).toLowerCase()) ? map.get(String(name).toLowerCase()) : null) },
    arrayBuffer: async () => Buffer.from(body),
    body: stream
  };
}

function streamOf(chunks) {
  let index = 0;
  return {
    getReader: () => ({
      read: async () => (index < chunks.length
        ? { done: false, value: Buffer.from(chunks[index++]) }
        : { done: true, value: undefined }),
      cancel: async () => {}
    })
  };
}

test('the http client follows a redirect and refuses a downgrade', async () => {
  const seen = [];
  const fetchImpl = async (url) => {
    seen.push(url);
    if (url === 'https://a.com/start') return fakeResponse({ status: 302, headers: { location: 'https://a.com/final' } });
    if (url === 'https://a.com/final') return fakeResponse({ body: 'ok' });
    if (url === 'https://b.com/start') return fakeResponse({ status: 301, headers: { location: 'http://b.com/no' } });
    return fakeResponse({ status: 404 });
  };
  const http = createHttpClient({ fetchImpl });

  const res = await http.request('https://a.com/start', { dns: null });
  assert.equal(res.ok, true);
  assert.equal(res.url, 'https://a.com/final');
  assert.equal(res.bytes.toString(), 'ok');
  assert.deepEqual(seen, ['https://a.com/start', 'https://a.com/final']);

  await assert.rejects(() => http.request('https://b.com/start'), (err) => err instanceof FinderError && err.reason === 'unsupported');
});

test('the http client maps status codes onto the finder vocabulary', async () => {
  const http = createHttpClient({
    fetchImpl: async (url) => {
      if (url.includes('429')) return fakeResponse({ status: 429, headers: { 'retry-after': '7' } });
      if (url.includes('401')) return fakeResponse({ status: 401 });
      if (url.includes('404')) return fakeResponse({ status: 404 });
      if (url.includes('500')) return fakeResponse({ status: 500 });
      return fakeResponse({ status: 200, headers: { 'content-type': 'application/pdf' }, body: '%PDF-1.4' });
    }
  });
  assert.equal((await http.request('https://x.com/429')).reason, 'blocked');
  assert.equal((await http.request('https://x.com/401')).reason, 'auth');
  assert.equal((await http.request('https://x.com/404')).reason, 'nopdf');
  assert.equal((await http.request('https://x.com/500')).reason, 'network');
  const ok = await http.request('https://x.com/ok');
  assert.equal(ok.ok, true);
  assert.equal(ok.contentType, 'application/pdf');
});

test('the http client enforces the byte ceiling on a buffered body', async () => {
  const http = createHttpClient({ fetchImpl: async () => fakeResponse({ body: 'x'.repeat(5000) }) });
  await assert.rejects(() => http.request('https://x.com/big', { maxBytes: 1000 }), (err) => err instanceof FinderError && err.reason === 'invalid');
});

test('the http client converts an aborted fetch into a timeout reason', async () => {
  const http = createHttpClient({
    fetchImpl: async (url, opts) => {
      await new Promise((resolve, reject) => {
        const timer = setTimeout(resolve, 500);
        if (opts && opts.signal) {
          opts.signal.addEventListener('abort', () => {
            clearTimeout(timer);
            reject(Object.assign(new Error('aborted'), { name: 'AbortError' }));
          });
        }
      });
      return fakeResponse({});
    }
  });
  await assert.rejects(() => http.request('https://x.com/slow', { timeoutMs: 30 }), (err) => err.reason === 'timeout');
});

// -------------------------------- settings ---------------------------------

// settings.js needs a store and a credential store; normalization is the unit
// worth testing in isolation, so it is exercised through the same defaults the
// service uses.
test('settings clamp out-of-range values instead of trusting them', () => {
  const fallbackDir = '/Users/reader/Documents/PDF Finder';
  const normalized = normalizeSettings(
    {
      concurrency: 99,
      requestTimeoutMs: 1,
      maxDownloadBytes: 10,
      retries: 40,
      domainGapMs: -5,
      downloadDir: 'relative/path',
      enabledSources: ['unpaywall', 'nonsense', 'unpaywall'],
      priorities: { unpaywall: 500, core: -4 }
    },
    { defaultDownloadDir: fallbackDir }
  );
  assert.equal(normalized.concurrency, 6);
  assert.equal(normalized.requestTimeoutMs, 2000);
  assert.equal(normalized.maxDownloadBytes, 1024 * 1024);
  assert.equal(normalized.retries, 3);
  assert.equal(normalized.domainGapMs, 0);
  assert.equal(normalized.downloadDir, fallbackDir, 'a relative path must not be accepted');
  assert.deepEqual(normalized.enabledSources, ['unpaywall']);
  assert.equal(normalized.priorities.unpaywall, 200);
  assert.equal(normalized.priorities.core, 1);
});

test('every failure reason has text and a severity, and no reason is invented', () => {
  for (const key of Object.keys(REASONS)) {
    assert.equal(typeof REASONS[key], 'string');
    assert.ok(REASONS[key].length > 3);
    assert.equal(describeReason(key), REASONS[key]);
    // `ok` is the success value and deliberately ranks below every failure, so
    // only the failure vocabulary carries a severity.
    if (key !== 'ok') assert.ok(REASON_SEVERITY[key] != null, `${key} needs a severity`);
  }
  assert.equal(describeReason('something-else'), 'Something went wrong');
});

test('classifyError separates cancellation, rate limiting, auth and network faults', () => {
  const { cancellationError } = require('../main/finder/errors.js');
  assert.equal(classifyError(cancellationError()), 'cancelled');
  // A bare AbortError is what a timeout looks like, not what a cancellation does.
  assert.equal(classifyError(Object.assign(new Error('x'), { name: 'AbortError' })), 'timeout');
  const tooMany = new FinderError('slow down', { reason: 'blocked', status: 429, retryAfterMs: 5000 });
  assert.equal(tooMany.retryable, true);
  const auth = new FinderError('sign in', { reason: 'auth', status: 401 });
  assert.equal(auth.retryable, false);
  const noId = new FinderError('nothing to search', { reason: 'no-identifiers' });
  assert.equal(noId.retryable, false);
});

// ------------------------------- identifiers -------------------------------

const HEDGEHOG = {
  id: 7,
  title: 'Deep Residual Learning for Image Recognition',
  author: 'Kaiming He, Xiangyu Zhang',
  path: 'https://arxiv.org/abs/1512.03385v1',
  description: 'Proceedings of the IEEE conference, 2016. DOI: 10.1109/CVPR.2016.90',
  published_at: '2016-06-27'
};

test('extractIdentifiers recovers DOI, arXiv id and year from a library row', () => {
  const ids = extractIdentifiers(HEDGEHOG);
  assert.equal(ids.doi, '10.1109/cvpr.2016.90');
  assert.equal(ids.arxivId, '1512.03385');
  assert.equal(ids.year, 2016);
  assert.equal(ids.title, HEDGEHOG.title);
  assert.ok(ids.authors.includes('Kaiming He'));
  assert.equal(ids.bookId, 7);
  assert.equal(canSearch(ids), true);
});

test('extractIdentifiers reads PMID, PMCID and ISBN from a description', () => {
  const ids = extractIdentifiers({
    id: 9,
    title: 'A paper',
    description: 'PMID: 12345678 PMCID: PMC1299045 ISBN 978-3-16-148410-0'
  });
  assert.equal(ids.pmid, '12345678');
  assert.equal(ids.pmcid, 'PMC1299045');
  assert.ok(ids.isbn);
});

test('an aggregator URL is not treated as an open-access source', () => {
  const ids = extractIdentifiers({
    id: 10,
    title: 'Something',
    path: 'https://www.researchgate.net/publication/1234_something'
  });
  assert.ok(!ids.url, 'aggregator links are dropped, not downloaded');
  assert.ok(!ids.itemUrl);
});

test('normalizers accept the forms DOIs and identifiers really arrive in', () => {
  assert.equal(normalizeDoi('https://doi.org/10.1109/CVPR.2016.90'), '10.1109/cvpr.2016.90');
  assert.equal(normalizeDoi('doi:10.1000/XYZ'), '10.1000/xyz');
  assert.equal(normalizeDoi('10.1000/ABC.'), '10.1000/abc');
  assert.equal(isDoi('not a doi'), false);
  assert.equal(normalizeArxivId('arXiv:1512.03385v2'), '1512.03385');
  assert.equal(normalizeArxivId('https://arxiv.org/pdf/1706.03762.pdf'), '1706.03762');
  assert.equal(normalizePmcid('pmcid: pmc1299045'), 'PMC1299045');
  assert.equal(normalizeIsbn('978-3-16-148410-0'), '9783161484100');
});

test('titleSimilarity separates the same paper from its neighbours', () => {
  const exact = titleSimilarity('Attention Is All You Need', 'Attention is all you need');
  assert.equal(exact.match, true);
  const near = titleSimilarity(
    'Deep Residual Learning for Image Recognition',
    'Deep residual learning for image recognition (extended abstract)'
  );
  assert.equal(near.match, true);
  const other = titleSimilarity('Deep Residual Learning for Image Recognition', 'Image Recognition with Residual Networks');
  assert.equal(other.match, false);
  assert.ok(exact.score > other.score);
});

test('mergeIdentifiers fills gaps without overwriting what was already known', () => {
  const merged = mergeIdentifiers({ doi: '10.1/a', title: 'T' }, { doi: '10.1/b', arxivId: '1234.5678' });
  assert.equal(merged.doi, '10.1/a');
  assert.equal(merged.arxivId, '1234.5678');
});

test('publisherHostForDoi maps the prefixes we have rules for and stays silent otherwise', () => {
  assert.equal(publisherHostForDoi('10.1007/978-3-319-24574-4_28'), 'link.springer.com');
  assert.equal(publisherHostForDoi('10.1109/cvpr.2016.90'), 'ieeexplore.ieee.org');
  assert.equal(publisherHostForDoi('10.9999/unknown'), '');
  assert.equal(domainOf('https://Sub.Example.COM/a/b.pdf'), 'sub.example.com');
});
