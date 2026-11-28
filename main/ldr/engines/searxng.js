/* ============================================================================
   LDR engine: SearXNG (self-hosted or public instance, JSON API only).

   If the instance has disabled `format=json`, this engine reports the failure
   and returns [] — it never scrapes HTML or invents results. Every request
   goes through ctx.http.getJson; the instance URL is validated with the
   shared public-URL guard before it is used.
   ========================================================================== */
'use strict';

const contracts = require('../contracts');

const ID = 'searxng';
const LABEL = 'SearXNG';
const CONFIG_KEY = 'engines.searxng.instanceUrl';
const DEFAULT_INSTANCE = 'https://searx.be';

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

/** ctx.config may be a plain object, a dotted-key store, or a getter. */
function instanceUrl(ctx) {
  const config = ctx && ctx.config;
  let raw;
  try {
    if (typeof config === 'function') raw = config(CONFIG_KEY);
    else if (config && typeof config.get === 'function') raw = config.get(CONFIG_KEY);
    else if (config && config.engines && config.engines.searxng) raw = config.engines.searxng.instanceUrl;
    else if (config && Object.prototype.hasOwnProperty.call(config, CONFIG_KEY)) raw = config[CONFIG_KEY];
  } catch (err) {
    log(ctx, `[ldr:${ID}] could not read ${CONFIG_KEY}: ${(err && err.message) || String(err)}`);
  }
  const value = String(raw == null || raw === '' ? DEFAULT_INSTANCE : raw).trim().replace(/\/+$/, '');
  try {
    return contracts.assertPublicUrl(value, { httpsOnly: true });
  } catch (err) {
    log(ctx, `[ldr:${ID}] instance URL blocked (${value}): ${err.message}`);
    return null;
  }
}

function limitOf(ctx) {
  const value = Number(ctx && ctx.limit);
  if (!Number.isFinite(value) || value <= 0) return 10;
  return Math.max(1, Math.min(50, Math.floor(value)));
}

function payloadOf(result) {
  if (!result || typeof result !== 'object') return null;
  if (result.ok === false) return { __error: result.error || result.code || 'The request failed.' };
  if (Object.prototype.hasOwnProperty.call(result, 'json')) {
    return result.json && typeof result.json === 'object' ? result.json : null;
  }
  return result;
}

function toResults(payload, limit) {
  const rows = [];
  const items = Array.isArray(payload && payload.results) ? payload.results : [];
  for (const item of items) {
    if (rows.length >= limit) break;
    if (!item || typeof item !== 'object') continue;
    let url;
    try {
      url = contracts.assertPublicUrl(item.url);
    } catch (_) {
      continue;
    }
    const title = String(item.title == null ? '' : item.title).replace(/\s+/g, ' ').trim() || url;
    const snippet = String(item.content == null ? '' : item.content).replace(/\s+/g, ' ').trim().slice(0, 500);
    const row = { title, url, snippet, source: ID };
    const publishedAt = item.publishedDate || item.publishedAt;
    if (typeof publishedAt === 'string' && publishedAt) row.publishedAt = publishedAt;
    rows.push(row);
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

    const base = instanceUrl(c);
    if (!base) return [];
    const limit = limitOf(c);
    const url = `${base}/search?${new URLSearchParams({ q, format: 'json' })}`;

    const limiter = c.rateLimiter;
    if (limiter && typeof limiter.take === 'function') {
      try { await limiter.take(ID); } catch (_) { /* best-effort only */ }
    }

    const options = c.signal ? { signal: c.signal } : undefined;
    const result = await c.http.getJson(url, options);
    const payload = payloadOf(result);
    if (!payload) {
      log(c, `[ldr:${ID}] ${base} returned no readable JSON (JSON output may be disabled); no results.`);
      return [];
    }
    if (payload.__error) {
      const disabled = /json|parse|valid/i.test(String(payload.__error));
      log(c, disabled
        ? `[ldr:${ID}] JSON output is disabled at ${base} or the response was not JSON (${payload.__error}); no results.`
        : `[ldr:${ID}] search failed at ${base}: ${payload.__error}`);
      return [];
    }
    if (payload.error) {
      log(c, `[ldr:${ID}] ${base} reported an error: ${String(payload.error).slice(0, 200)}`);
      return [];
    }
    if (!Array.isArray(payload.results)) {
      log(c, `[ldr:${ID}] ${base} returned an unexpected response (no results array); no results.`);
      return [];
    }

    const rows = toResults(payload, limit);
    if (!rows.length) log(c, `[ldr:${ID}] no results for: ${q}`);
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
