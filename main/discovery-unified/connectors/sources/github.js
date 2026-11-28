/* GitHub repository search — public metadata; optional token raises the limit. */
'use strict';

const S = require('../support');
const ID = 'github';
const NOTE = 'Public repository metadata is free; the unauthenticated search limit is low (about 10 requests/minute). GITHUB_TOKEN is optional and only raises quota. Code licences are per repository; this connector never clones or downloads code.';

function repoDoc(repo) {
  const license = repo.license && repo.license.spdx_id && repo.license.spdx_id !== 'NOASSERTION'
    ? repo.license.spdx_id : null;
  return {
    id: `${ID}:${repo.id || repo.full_name}`,
    kind: 'code',
    title: repo.full_name || repo.name || '',
    description: repo.description || '',
    abstract: repo.description || '',
    sourceName: 'GitHub',
    sourceUrl: repo.html_url || '',
    sourceCategory: 'general',
    url: repo.html_url || null,
    previewUrl: repo.homepage || null,
    license,
    rights: repo.license && repo.license.name ? `Repository licence: ${repo.license.name}` : null,
    availability: repo.private ? 'restricted' : (license ? 'open_access' : 'unknown'),
    openAccess: !repo.private && Boolean(license),
    fileFormats: [],
    keywords: (repo.topics || []).slice(0, 20),
    language: repo.language || null,
    identifiers: repo.id ? { githubRepoId: String(repo.id) } : {},
    raw: repo
  };
}

function createGithubConnector(options = {}) {
  const config = (options && options.config) || {};
  function token(ctx) { return S.envValue('GITHUB_TOKEN', ctx); }
  return S.makeConnector({
    id: ID,
    name: 'GitHub',
    category: 'general',
    capabilities: ['search', 'metadata', 'preview'],
    requiresAuth: false,
    authEnv: 'GITHUB_TOKEN',
    rateLimit: { requests: 10, perMs: 60000 },
    timeoutMs: 8000,
    enabledByDefault: true,
    availabilityNote: NOTE,

    async *search(query, ctx) {
      const text = S.queryText(query);
      if (!text) throw new S.ConnectorError('Empty query', 'INVALID_RESPONSE');
      await S.waitForSlot(ctx, ID);
      const secret = token(ctx);
      const headers = {
        accept: 'application/vnd.github+json',
        'x-github-api-version': '2022-11-28'
      };
      if (secret) headers.authorization = `Bearer ${secret}`;
      const url = `https://api.github.com/search/repositories?q=${encodeURIComponent(text)}`
        + `&per_page=${S.limitFor(query, ctx, 20)}`;
      const res = await S.request(ctx, url, { timeoutMs: Number(ctx && ctx.timeoutMs) || 8000, headers });
      if (!res.json || !Array.isArray(res.json.items)) throw new S.ConnectorError('Unexpected GitHub search response', 'INVALID_RESPONSE');
      const docs = res.json.items.map((repo) => {
        const doc = S.normalizeRecord(repo, ID, Object.assign({}, repoDoc(repo), { endpoint: url }));
        doc.provenance = S.provenance(S.childCtx(ctx, ID, query), url, NOTE);
        return doc;
      });
      if (docs.length) yield docs;
    },

    async health(ctx) {
      const secret = token(ctx);
      if (ctx && ctx.healthProbe === true) {
        try {
          const headers = secret ? { authorization: `Bearer ${secret}` } : {};
          await S.request(ctx, 'https://api.github.com/rate_limit', { timeoutMs: 5000, headers });
          return { ok: true, detail: secret ? 'GitHub reachable with token' : 'GitHub reachable unauthenticated (low quota)' };
        } catch (err) { return { ok: false, detail: err.message, code: err.code }; }
      }
      return { ok: true, status: 'ok', detail: secret ? 'Token configured; network not probed.' : 'Optional token absent; network not probed. ' + NOTE };
    },

    normalize(payload) { return S.normalizeRecord(payload, ID, repoDoc(payload)); }
  });
}

module.exports = { createGithubConnector };
