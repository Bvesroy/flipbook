/* ============================================================================
   Local Deep Research bridge — Brave Search engine.

   Keyed public web engine. The subscription token is read ONLY from
   `ctx.config.get('engines.brave.apiKey')`; it is never read from the
   environment, never logged and never persisted by this module.

   Every result URL passes contracts.assertPublicUrl before it is returned.
   Failures degrade to [] plus a redacted ctx.log message — never a throw.
   ========================================================================== */

'use strict';

const { assertPublicUrl } = require('../contracts');

const ID = 'brave';
const ENDPOINT = 'https://api.search.brave.com/res/v1/web/search';

/** config.get with a keyless-boot-safe fallback. */
function readConfig(config, key) {
  try {
    if (config && typeof config.get === 'function') return config.get(key);
  } catch (_) {
    /* A missing or throwing config still lets the app boot without keys. */
  }
  return undefined;
}

/** Last line of defence: remove key material from anything that reaches a log. */
function redact(text, secrets) {
  let out = String(text == null ? '' : text);
  for (const secret of secrets) {
    if (typeof secret === 'string' && secret.length >= 4) out = out.split(secret).join('[redacted]');
  }
  return out
    .replace(/(Bearer\s+)[^\s"',}]+/gi, '$1[redacted]')
    .replace(/(X-Subscription-Token\s*[:=]\s*)[^\s"',}]+/gi, '$1[redacted]');
}

function makeLogger(log, secrets) {
  return (message) => {
    try {
      log(redact(message, secrets));
    } catch (_) {
      /* A throwing logger must never break a search. */
    }
  };
}

function readLimit(raw) {
  const n = Number(raw);
  if (!Number.isFinite(n) || n <= 0) return 10;
  return Math.max(1, Math.min(100, Math.floor(n)));
}

function clean(value) {
  return String(value == null ? '' : value).replace(/\s+/g, ' ').trim();
}

module.exports = {
  id: ID,
  label: 'Brave Search',
  kind: 'web',
  public: true,
  requiresKey: true,

  async search(query, ctx) {
    const context = ctx && typeof ctx === 'object' ? ctx : {};
    const apiKey = clean(readConfig(context.config, 'engines.brave.apiKey'));
    const secrets = [apiKey, encodeURIComponent(apiKey)].filter(
      (value, index, all) => value && value.length >= 4 && all.indexOf(value) === index
    );
    const log = makeLogger(typeof context.log === 'function' ? context.log : () => {}, secrets);

    if (!apiKey) {
      log('[brave] skipped: no API key configured (engines.brave.apiKey).');
      return [];
    }
    const q = clean(query);
    if (!q) {
      log('[brave] skipped: empty query.');
      return [];
    }

    const http = context.http || {};
    if (typeof http.getJson !== 'function') {
      log('[brave] skipped: http.getJson is not available.');
      return [];
    }

    const limit = readLimit(context.limit);
    try {
      const params = new URLSearchParams({ q });
      if (limit < 20) params.set('count', String(limit));

      const result = await http.getJson(`${ENDPOINT}?${params.toString()}`, {
        headers: {
          accept: 'application/json',
          'X-Subscription-Token': apiKey
        },
        signal: context.signal
      });

      if (!result || result.ok !== true) {
        log(`[brave] request failed: ${(result && result.code) || 'error'}.`);
        return [];
      }

      const web = result.json && result.json.web;
      const rows = web && Array.isArray(web.results) ? web.results : [];
      const out = [];
      for (const row of rows) {
        if (out.length >= limit) break;
        if (!row || typeof row !== 'object') continue;

        let url;
        try {
          url = assertPublicUrl(row.url);
        } catch (_) {
          continue;
        }
        const title = clean(row.title);
        const snippet = clean(row.description);
        if (!title && !snippet) continue;

        const item = { title: title || url, url, snippet, source: ID };
        const publishedAt = clean(row.age);
        if (publishedAt) item.publishedAt = publishedAt;
        out.push(item);
      }
      return out;
    } catch (err) {
      log(`[brave] error: ${err && err.message ? err.message : String(err)}`);
      return [];
    }
  }
};
