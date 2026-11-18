/* ============================================================================
   PDF Finder: is this URL actually a PDF?

   This is the step that stops a landing page being saved as a book. It is
   deliberately cheaper than a download:

     1. HEAD first. If the server says `application/pdf`, that is the answer.
     2. Otherwise ask for the first 2 KB with a Range request and look for the
        `%PDF-` signature. Servers that ignore Range send the whole file; the
        prefix is still the first bytes, so the read is cancelled after the first
        chunk rather than buffered.
     3. A text/html answer is classified rather than retried: a verification page
        becomes `captcha`/`cloudflare`, a login page becomes `auth`, an article
        page with no link becomes `nopdf`.

   Some publisher PDF endpoints legitimately do not end in `.pdf`, so a URL
   pattern is never used as proof on its own — only as the fallback when a server
   refuses HEAD *and* the ranged GET.
   ========================================================================== */

const { detectChallenge } = require('./html');
const { headerValue } = require('../http');
const { FinderError } = require('../errors');

const PDF_MAGIC = Buffer.from('%PDF-', 'latin1');
const PREFIX_BYTES = 2048;

/** True when the first bytes carry the PDF signature. */
function hasPdfSignature(buffer) {
  if (!buffer || !buffer.length) return false;
  const limit = Math.min(buffer.length, 1024) - PDF_MAGIC.length;
  for (let i = 0; i <= limit; i += 1) {
    if (buffer[i] === 0x25 && buffer[i + 1] === 0x50 && buffer[i + 2] === 0x44 && buffer[i + 3] === 0x46 && buffer[i + 4] === 0x2d) {
      return true;
    }
  }
  return false;
}

/** `application/pdf`, `application/x-pdf`, `application/octet-stream`+magic. */
function isPdfContentType(value) {
  const type = String(value || '').toLowerCase();
  return type.includes('application/pdf') || type.includes('application/x-pdf');
}

/** Read only the first chunk(s) of a stream, up to `maxBytes`, then cancel. */
async function readPrefix(reader, maxBytes) {
  if (!reader) return Buffer.alloc(0);
  const chunks = [];
  let total = 0;
  try {
    while (total < maxBytes) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value || !value.length) continue;
      const slice = value.length > maxBytes - total ? value.subarray(0, maxBytes - total) : value;
      chunks.push(Buffer.from(slice));
      total += slice.length;
      if (total >= maxBytes) break;
    }
  } finally {
    try { await reader.cancel(); } catch (_) { /* already closed */ }
  }
  return Buffer.concat(chunks);
}

function classifyHtml(buffer, contentType) {
  const text = buffer ? buffer.toString('utf8', 0, Math.min(buffer.length, 20000)) : '';
  const challenge = detectChallenge(text);
  if (challenge) return challenge;
  if (String(contentType || '').toLowerCase().includes('text/html')) return 'nopdf';
  return 'nopdf';
}

/**
 * Check a candidate URL without downloading the whole file.
 *
 * @param {string} url
 * @param {object} ctx - { http, signal, settings, allowPrivateHost, headers }
 * @returns {Promise<{ok: true, finalUrl: string, contentType: string} | {ok: false, reason: string}>}
 */
async function probePdf(url, ctx = {}) {
  const http = ctx.http;
  if (!http) throw new FinderError('probePdf needs an http client', { reason: 'unsupported' });
  const signal = ctx.signal || null;
  const headers = { ...(ctx.headers || {}) };
  const allowPrivateHost = ctx.allowPrivateHost || '';
  const timeoutMs = Math.min((ctx.settings && ctx.settings.requestTimeoutMs) || 15000, 20000);

  // 1. HEAD. Cheap, and it also resolves the final URL after redirects.
  let head = null;
  try {
    head = await http.request(url, {
      method: 'HEAD',
      headers: { accept: 'application/pdf,*/*;q=0.8', ...headers },
      timeoutMs,
      body: 'none',
      allowPrivateHost,
      signal
    });
  } catch (err) {
    if (err && err.name === 'AbortError') throw err;
    head = null;
  }

  if (head && head.ok && isPdfContentType(head.contentType)) {
    return { ok: true, finalUrl: head.url || url, contentType: head.contentType };
  }
  if (head && !head.ok && head.reason === 'auth') return { ok: false, reason: 'auth' };
  if (head && !head.ok && head.reason === 'blocked') return { ok: false, reason: 'blocked' };

  // 2. Ranged prefix read.
  let res;
  try {
    res = await http.request(url, {
      headers: {
        accept: 'application/pdf,*/*;q=0.8',
        range: `bytes=0-${PREFIX_BYTES - 1}`,
        ...headers
      },
      timeoutMs,
      body: 'stream',
      allowPrivateHost,
      signal
    });
  } catch (err) {
    if (err && err.name === 'AbortError') throw err;
    const reason = err && err.reason ? err.reason : 'network';
    return { ok: false, reason };
  }

  if (!res.ok) return { ok: false, reason: res.reason || 'nopdf' };

  const prefix = await readPrefix(res.reader, PREFIX_BYTES);
  if (isPdfContentType(res.contentType) || hasPdfSignature(prefix)) {
    return { ok: true, finalUrl: res.url || url, contentType: res.contentType || 'application/pdf' };
  }

  const reason = classifyHtml(prefix, res.contentType);
  return { ok: false, reason };
}

/**
 * A direct-pdf candidate: it claims to be a file, so it is checked as one.
 * The candidate's URL pattern is never accepted as evidence.
 */
function createDirectResolver() {
  return {
    id: 'direct',
    canResolve(candidate) {
      return candidate.kind === 'direct-pdf';
    },
    async resolve(candidate, ctx) {
      const result = await probePdf(candidate.url, {
        http: ctx.http,
        signal: ctx.signal,
        settings: ctx.settings,
        headers: candidate.headers,
        allowPrivateHost: ctx.allowPrivateHost
      });
      if (!result.ok) return { ok: false, reason: result.reason };
      return {
        ok: true,
        finalPdfUrl: result.finalUrl,
        method: 'direct',
        contentType: result.contentType,
        sourceId: candidate.sourceId,
        label: candidate.label
      };
    }
  };
}

module.exports = {
  createDirectResolver,
  probePdf,
  hasPdfSignature,
  isPdfContentType,
  readPrefix,
  PDF_MAGIC
};
