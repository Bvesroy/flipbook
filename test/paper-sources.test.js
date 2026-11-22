// test/paper-sources.test.js
//
// Each online source is a small adapter over a third party's JSON. The failures
// worth testing are the ones that would let an unusable texture reach the shelf:
// a licence field that does not list a licence, a file URL that is not https, a
// source that is down while the others are fine, an Unsplash key that is missing.
//
// Every request is answered by a fake client; nothing here touches the network.
const { test } = require('node:test');
const assert = require('node:assert');

const { createSources, LICENSE_FILTERS } = require('../main/paper/sources/index.js');
const { createOpenverse } = require('../main/paper/sources/openverse.js');
const { createWikimedia } = require('../main/paper/sources/wikimedia.js');
const { createAmbientCg } = require('../main/paper/sources/ambientcg.js');
const { createPolyHaven } = require('../main/paper/sources/polyhaven.js');
const { createUnsplash } = require('../main/paper/sources/unsplash.js');

function fakeHttp(routes) {
  const calls = [];
  const match = (url) => {
    for (const route of routes) {
      if (typeof route.match === 'function' ? route.match(url) : url.includes(route.match)) return route;
    }
    return null;
  };
  return {
    calls,
    async getJson(url) {
      calls.push(url);
      const route = match(url);
      if (!route) throw Object.assign(new Error(`unrouted: ${url}`), { code: 'ENOTROUTE' });
      if (route.error) throw new Error(route.error);
      return typeof route.body === 'function' ? route.body(url) : route.body;
    }
  };
}

const httpsOnly = (url) => url == null || /^https:\/\//.test(url);

// --------------------------------------------------------------- openverse

const openverseBody = {
  result_count: 3,
  page_count: 1,
  results: [
    {
      id: 'a1',
      title: 'Handmade paper',
      creator: 'Ada',
      license: 'cc0',
      license_version: '1.0',
      license_url: 'https://creativecommons.org/publicdomain/zero/1.0/',
      foreign_landing_url: 'https://example.test/a1',
      url: 'https://example.test/a1.jpg',
      thumbnail: 'https://example.test/a1-thumb.jpg',
      width: 1200,
      height: 800,
      filetype: 'jpg',
      tags: [{ name: 'paper' }]
    },
    {
      id: 'a2',
      title: 'Commercial scan',
      license: 'by-nc',
      license_url: 'https://creativecommons.org/licenses/by-nc/4.0/',
      url: 'https://example.test/a2.jpg',
      thumbnail: 'https://example.test/a2-thumb.jpg'
    },
    {
      id: 'a3',
      title: 'No licence at all',
      url: 'https://example.test/a3.jpg'
    }
  ]
};

test('Openverse rows carry their licence, and unusable ones are marked refused', async () => {
  const http = fakeHttp([{ match: 'api.openverse.org', body: openverseBody }]);
  const adapter = createOpenverse({ http });
  const envelope = await adapter.search({ query: 'paper' });

  assert.equal(envelope.sourceId, 'openverse');
  assert.equal(envelope.results.length, 3, 'the adapter reports every row; the registry filters');
  const [cc0, nc, unknown] = envelope.results;
  assert.equal(cc0.license.id, 'cc0');
  assert.equal(cc0.licenseOk, true);
  assert.equal(nc.licenseOk, false, 'a noncommercial row was accepted');
  assert.equal(unknown.licenseOk, false, 'a row with no licence was accepted');
  assert.equal(envelope.total, 3);
  assert.ok(httpsOnly(cc0.imageUrl));
  assert.equal(cc0.sourceId, 'openverse');

  // The registry is where a search result becomes a texture the reader can add.
  const sources = createSources({ http, accessKey: async () => null });
  const filtered = await sources.search({ source: 'openverse', query: 'paper' });
  assert.equal(filtered.results.length, 1);
  assert.equal(filtered.hiddenByLicense, 2);
});

// ---------------------------------------------------------------- wikimedia

const wikimediaBody = {
  query: {
    searchinfo: { totalhits: 2 },
    pages: [
      {
        pageid: 11,
        title: 'File:Linen paper.jpg',
        imageinfo: [
          {
            url: 'https://upload.wikimedia.org/linen.jpg',
            thumburl: 'https://upload.wikimedia.org/linen-480.jpg',
            descriptionurl: 'https://commons.wikimedia.org/wiki/File:Linen_paper.jpg',
            width: 2000,
            height: 1400,
            mime: 'image/jpeg',
            size: 900000,
            extmetadata: {
              ObjectName: { value: 'Linen paper' },
              Artist: { value: 'Someone' },
              LicenseShortName: { value: 'CC BY-SA 4.0' },
              LicenseUrl: { value: 'https://creativecommons.org/licenses/by-sa/4.0/' },
              Categories: { value: 'Paper|Textures' }
            }
          }
        ]
      },
      {
        pageid: 12,
        title: 'File:Restricted scan.jpg',
        imageinfo: [
          {
            url: 'https://upload.wikimedia.org/restricted.jpg',
            descriptionurl: 'https://commons.wikimedia.org/wiki/File:Restricted_scan.jpg',
            extmetadata: { LicenseShortName: { value: 'All rights reserved' } }
          }
        ]
      }
    ]
  }
};

test('Commons results are shaped from imageinfo and gated on extmetadata', async () => {
  const http = fakeHttp([{ match: 'commons.wikimedia.org', body: wikimediaBody }]);
  const adapter = createWikimedia({ http });
  const envelope = await adapter.search({ query: 'linen' });

  assert.equal(envelope.sourceId, 'wikimedia');
  assert.equal(envelope.results.length, 2);
  const item = envelope.results[0];
  assert.equal(item.title, 'Linen paper');
  assert.equal(item.license.id, 'by-sa');
  assert.equal(item.licenseOk, true);
  assert.equal(envelope.results[1].licenseOk, false, 'an all-rights-reserved scan was accepted');
  assert.deepEqual(item.tags, ['Paper', 'Textures']);
  assert.ok(httpsOnly(item.imageUrl) && httpsOnly(item.previewUrl));
});

// ---------------------------------------------------------------- ambientcg

const ambientBody = {
  numberOfResults: 1,
  foundAssets: [
    {
      assetId: 'Paper001',
      displayName: 'Paper 001',
      previewImage: { '512-PNG': 'https://acg.test/p512.png', '1024-PNG': 'https://acg.test/p1024.png' },
      tags: ['paper', 'fabric'],
      downloadFolders: {
        default: {
          downloadFiletypeCategories: {
            zip: {
              downloads: [
                { attribute: '1K-JPG', downloadLink: 'https://acg.test/Paper001_1K.zip', size: 1000 },
                { attribute: '4K-JPG', downloadLink: 'https://acg.test/Paper001_4K.zip', size: 9000 }
              ]
            }
          }
        }
      }
    }
  ]
};

test('ambientCG is CC0 by construction and offers a zip to extract', async () => {
  const http = fakeHttp([{ match: 'ambientcg.com/api', body: ambientBody }]);
  const adapter = createAmbientCg({ http });
  const envelope = await adapter.search({ query: 'paper' });
  const item = envelope.results[0];
  assert.equal(item.license.id, 'cc0');
  assert.equal(item.licenseOk, true);
  assert.ok(/^https:\/\//.test(item.previewUrl));

  const prepared = await adapter.prepare(item);
  assert.ok(prepared.archive, 'ambientCG resolves to an archive');
  assert.match(prepared.url, /1K-JPG|_1K\.zip|Paper001_1K/);
  assert.ok(httpsOnly(prepared.url));
});

// ---------------------------------------------------------------- polyhaven

const polyAssets = {
  Paper003: {
    name: 'Paper 003',
    authors: { Someone: 'x' },
    category: 'paper',
    tags: ['paper'],
    thumbnail_url: 'https://ph.test/p3.png',
    dimensions: [2048, 2048]
  },
  Rock001: {
    name: 'Rock 001',
    authors: { Someone: 'x' },
    category: 'rock',
    tags: ['rock'],
    thumbnail_url: 'https://ph.test/r1.png'
  }
};

test('Poly Haven is searched locally and paper-like textures sort first', async () => {
  const http = fakeHttp([
    { match: 'api.polyhaven.com/assets', body: polyAssets },
    {
      match: 'api.polyhaven.com/files',
      body: {
        Diffuse: {
          '1k': { jpg: { url: 'https://dl.polyhaven.com/p3_1k.jpg', size: 100 } },
          '2k': { jpg: { url: 'https://dl.polyhaven.com/p3_2k.jpg', size: 400 } }
        }
      }
    }
  ]);
  const adapter = createPolyHaven({ http });
  const envelope = await adapter.search({ query: '' });
  assert.equal(envelope.results[0].id, 'Paper003', 'a rock sorted above paper');
  assert.equal(envelope.results[0].license.id, 'cc0');

  const prepared = await adapter.prepare(envelope.results[0]);
  assert.equal(prepared.archive, null);
  assert.match(prepared.url, /https:\/\/dl\.polyhaven\.com\//);
});

// ----------------------------------------------------------------- unsplash

test('Unsplash without a key says so instead of failing the whole search', async () => {
  const http = fakeHttp([]);
  const adapter = createUnsplash({ http, accessKey: async () => null });
  const envelope = await adapter.search({ query: 'paper' });
  assert.equal(envelope.results.length, 0);
  assert.equal(envelope.needsKey, true);
  assert.ok(envelope.notice);
  assert.equal(http.calls.length, 0, 'no request should be made without a key');
});

// ----------------------------------------------------------------- all-of-it

test('a search across every source survives one source being down', async () => {
  const http = fakeHttp([
    { match: 'api.openverse.org', body: openverseBody },
    { match: 'commons.wikimedia.org', body: wikimediaBody },
    { match: 'ambientcg.com/api', body: ambientBody },
    { match: 'api.polyhaven.com/assets', body: polyAssets },
    { match: 'api.unsplash.com', body: { results: [] } }
  ]);
  const sources = createSources({ http, accessKey: async () => null });
  const result = await sources.search({ query: 'paper' });

  assert.equal(result.sourceId, 'all');
  assert.ok(result.results.length >= 3, 'fewer results than sources that answered');
  assert.equal(result.perSource.length, 5);
  const unsplash = result.perSource.find((entry) => entry.sourceId === 'unsplash');
  assert.ok(unsplash.notice, 'the source that needed a key should have said so');
  assert.ok(result.hiddenByLicense >= 1, 'the noncommercial and unlicensed rows should be counted');
  for (const item of result.results) {
    assert.ok(item.licenseOk, `${item.title} reached the grid without a usable licence`);
    assert.ok(httpsOnly(item.previewUrl), `${item.title} has a non-https preview`);
  }
});

test('a source that throws is reported as a notice, and the rest still answer', async () => {
  const http = fakeHttp([
    { match: 'api.openverse.org', error: 'the host is down' },
    { match: 'commons.wikimedia.org', body: wikimediaBody },
    { match: 'ambientcg.com/api', body: ambientBody },
    { match: 'api.polyhaven.com/assets', body: polyAssets }
  ]);
  const sources = createSources({ http, accessKey: async () => null });
  const result = await sources.search({ query: 'paper' });
  assert.ok(result.results.length >= 1);
  const openverse = result.perSource.find((entry) => entry.sourceId === 'openverse');
  assert.ok(openverse.notice);
});

test('the licence filter narrows to public domain without hiding the reason', async () => {
  const http = fakeHttp([
    { match: 'api.openverse.org', body: openverseBody },
    { match: 'commons.wikimedia.org', body: wikimediaBody },
    { match: 'ambientcg.com/api', body: ambientBody },
    { match: 'api.polyhaven.com/assets', body: polyAssets }
  ]);
  const sources = createSources({ http, accessKey: async () => null });
  const cc0 = await sources.search({ query: 'paper', license: 'cc0' });
  for (const item of cc0.results) {
    assert.ok(item.license.id === 'cc0' || item.license.id === 'pd', `${item.title} is ${item.license.id}`);
  }
  assert.ok(LICENSE_FILTERS.some((filter) => filter.id === 'cc0'));
});

test('an unknown source id is a refusal, not a crash', async () => {
  const sources = createSources({ http: fakeHttp([]), accessKey: async () => null });
  await assert.rejects(() => sources.search({ source: 'nope' }), /Unknown texture source/);
});

test('availability explains each source, including the one that needs a key', async () => {
  const withKey = createSources({ http: fakeHttp([]), accessKey: async () => 'key' });
  const without = createSources({ http: fakeHttp([]), accessKey: async () => null });
  const a = await withKey.availability();
  const b = await without.availability();
  const unsplashWith = a.find((source) => source.id === 'unsplash');
  const unsplashWithout = b.find((source) => source.id === 'unsplash');
  assert.equal(unsplashWith.available, true);
  assert.equal(unsplashWithout.available, false);
  assert.ok(unsplashWithout.reason);
});
