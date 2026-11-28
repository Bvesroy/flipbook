/* ============================================================================
   LDR engine: Internet Archive Wayback Machine (CDX API).

   Uses the CDX JSON endpoint with statuscode:200, urlkey collapse and an
   explicit field list. Results point at the archived snapshot, never at a
   fabricated page. All network access is through ctx.http.getJson.
   ========================================================================== */
'use strict';

const contracts = require('../contracts');

const ID = 'wayback';
const LABEL = 'Wayback Machine';
const CDX = 'https://web.archive.org/cdx/search/cdx';

function log(ctx, message) {
  if (ctx && typeof ctx.log === 'function') {
    try { ctx.log(message); } catch (_) { /* ignore */ }
  }
}

function webAllowed(egress) {
  if (!egress) return true;
  if (typeof egress === 'string') return egress === 'public' || egress === 'unprotected' || egress === 'adaptive';
  if (typeof egress !== 'object') return true;
  if (egress.allowed === false) return false;
  const descriptor = egress.descriptor && typeof egress.descriptor === 'object' ? egress.descriptor : egress;
  return descriptor.allowWeb !== false;
}

function limitOf(ctx) {
  const value = Number(ctx && ctx.limit);
  if (!Number.isFinite(value) || value <= 0) return 20;
  return Math.max(1, Math.min(100, Math.floor(value)));
}

function payloadOf(result) {
  if (!result || typeof result !== 'object') return null;
  if (result.ok === false) return null;
  if (Object.prototype.hasOwnProperty.call(result, 'json')) return result.json;
  return result;
}

function isoDate(timestamp) {
  if (!/^\d{14}$/.test(timestamp)) return null;
  const year = timestamp.slice(0, 4);
  const month = timestamp.slice(4, 6);
  const day = timestamp.slice(6, 8);
  const date = new Date(`${year}-${month}-${day}T${timestamp.slice(8, 10)}:${timestamp.slice(10, 12)}:${timestamp.slice(12, 14)}Z`);
  if (Number.isNaN(date.getTime())) return null;
  return date.toISOString();
}

function describeOriginal(original) {
  try {
    const parsed = new URL(original);
    return `${parsed.host}${parsed.pathname === '/' ? '' : parsed.pathname}`.slice(0, 200);
  } catch (_) {
    return String(original).slice(0, 200);
  }
}

function toResults(payload, limit) {
  if (!Array.isArray(payload) || payload.length < 2) return [];
  const rows = [];
  const hasHeader = Array.isArray(payload[0]) && String(payload[0][0]) === 'timestamp';
  for (let i = hasHeader ? 1 : 0; i < payload.length && rows.length < limit; i += 1) {
    const row = payload[i];
    if (!Array.isArray(row)) continue;
    const timestamp = String(row[0] || '').trim();
    const original = String(row[1] || '').trim();
    if (!/^\d{14}$/.test(timestamp) || !original) continue;

    // The archived original must clear the public-URL guard before it is
    // embedded into a snapshot URL; no private host or credential gets through.
    let checked;
    try {
      checked = contracts.assertPublicUrl(original);
    } catch (_) {
      continue;
    }
    let url;
    try {
      url = contracts.assertPublicUrl(`https://web.archive.org/web/${timestamp}/${checked}`);
    } catch (_) {
      continue;
    }

    const publishedAt = isoDate(timestamp);
    const label = describeOriginal(checked);
    const rowResult = {
      title: label || 'Archived page',
      url,
      snippet: `Archived snapshot of ${checked} captured ${publishedAt ? publishedAt.slice(0, 10) : timestamp}.`,
      source: ID
    };
    if (publishedAt) rowResult.publishedAt = publishedAt;
    rows.push(rowResult);
  }
  return rows;
}

async function search(query, ctx) {
  const c = ctx && typeof ctx === 'object' ? ctx : {};
  try {
    const q = typeof query === 'string' ? query.trim() : '';
    if (!q) return [];
    if (!webAllowed(c.egress)) {
      log(c, `[ldr:${ID}] skipped: egress descriptor does not allow web engines.`);
      return [];
    }
    if (!c.http || typeof c.http.getJson !== 'function') {
      log(c, `[ldr:${ID}] skipped: no HTTP client was supplied.`);
      return [];
    }

    const limit = limitOf(c);
    // Fixed query parameters are written literally; only the user value is
    // percent-encoded, so the CDX contract stays easy to inspect.
    const url = `${CDX}?url=${encodeURIComponent(q)}&output=json&filter=statuscode:200&collapse=urlkey&fl=timestamp,original&limit=${limit}`;

    const limiter = c.rateLimiter;
    if (limiter && typeof limiter.take === 'function') {
      try { await limiter.take(ID); } catch (_) { /* best-effort only */ }
    }

    const options = c.signal ? { signal: c.signal } : undefined;
    const result = await c.http.getJson(url, options);
    const payload = payloadOf(result);
    if (payload == null) {
      log(c, `[ldr:${ID}] CDX request failed or returned no JSON for: ${q}`);
      return [];
    }

    const rows = toResults(payload, limit);
    if (!rows.length) log(c, `[ldr:${ID}] no archived snapshots for: ${q}`);
    return rows;
  } catch (err) {
    log(c, `[ldr:${ID}] search failed: ${(err && err.message) || String(err)}`);
    return [];
  }
}

module.exports = {
  id: ID,
  label: LABEL,
  kind: 'web',
  public: true,
  requiresKey: false,
  search
};
