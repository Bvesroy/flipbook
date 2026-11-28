'use strict';

// Direct-import integration tests (INTERFACE.md §9-§10). Plain Node only:
// the destination is a throwaway temp directory and every side effect (HTTP,
// store, extractor, indexer) is injected. Skips if the module is not present.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
function optionalRequire(rel) {
  const file = path.join(ROOT, rel);
  if (!fs.existsSync(file)) return null;
  try { return require(file); } catch (err) {
    if (err && err.code === 'MODULE_NOT_FOUND') return null;
    throw err;
  }
}
const importModule = optionalRequire('main/discovery-unified/import/index.js');

function serviceFor(t, config, http) {
  if (!importModule || typeof importModule.createImportService !== 'function') {
    t.skip('main/discovery-unified/import is not available yet');
    return null;
  }
  return importModule.createImportService({
    store: {}, http, extract: null, indexer: {}, config: config || {}
  });
}

async function tempDir(t) {
  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'fde-import-test-'));
  t.after(async () => fsp.rm(dir, { recursive: true, force: true }));
  return dir;
}

const PAYLOAD = Buffer.from('%PDF-1.7\n% synthetic discovery import fixture\n');
const GOOD_SHA = crypto.createHash('sha256').update(PAYLOAD).digest('hex');

function mockHttp(calls) {
  // http.download has the highest priority in the service, so the global
  // fetch implementation can never reach the network from these tests.
  return {
    download: async (url, target) => {
      const t = target && typeof target === 'object' ? target : (url && typeof url === 'object' ? url : {});
      const dest = t.dest || t.destPath || t.path || t.filePath;
      await fsp.writeFile(dest, PAYLOAD);
      calls.push({ url: t.url || url, dest });
      return { bytes: PAYLOAD.length };
    },
    getBuffer: async () => { throw new Error('unexpected getBuffer hook'); }
  };
}

function makeDoc(extra) {
  return Object.assign({
    id: 'oa:1', fingerprint: 'fp:oa:1', kind: 'book', title: 'Open Access Primer',
    authors: [{ name: 'Ada Lovelace' }], year: 2024, publishedAt: '2024-06-01T00:00:00Z',
    source: 'arxiv', sourceName: 'arXiv', sourceUrl: 'https://example.org/oa',
    downloadUrl: 'https://example.org/oa/primer.pdf', previewUrl: null,
    availability: 'open_access', openAccess: true, license: 'CC-BY-4.0', rights: null,
    fileFormats: ['pdf'], sha256: GOOD_SHA, bytes: PAYLOAD.length,
    doi: null, isbn: null, identifiers: {}, keywords: ['open access'], subjects: [],
    entities: [], references: [], relations: [], raw: {},
    provenance: { connector: 'arxiv', query: 'primer', endpoint: 'mock', fetchedAt: '2026-11-25T00:00:00Z' },
    retrievedAt: '2026-11-25T00:00:00Z'
  }, extra || {});
}

test('open_access document is downloaded, verified, installed and attributed', async (t) => {
  const dir = await tempDir(t);
  const calls = [];
  const service = serviceFor(t, { destinationDir: dir }, mockHttp(calls));
  if (!service) return;
  const document = makeDoc();

  const plan = service.plan(document);
  assert.equal(plan.ok, true);
  assert.equal(plan.duplicate, false);
  assert.equal(plan.imported, false, 'planning performs no I/O');
  assert.deepEqual(plan.steps.slice(0, 2), ['dedupe', 'legal']);
  assert.ok(plan.steps.includes('download') && plan.steps.includes('verify'));
  assert.equal(plan.download.url, document.downloadUrl);
  assert.match(plan.licenseNote, /CC-BY-4\.0/);
  assert.equal(calls.length, 0, 'plan() never downloads');

  const result = await service.importOne(document);
  assert.equal(result.ok, true);
  assert.equal(result.imported, true);
  assert.equal(result.duplicate, false);
  assert.equal(typeof result.path, 'string');
  assert.equal((await fsp.readFile(result.path)).toString(), PAYLOAD.toString());
  assert.equal(calls.length, 1, 'exactly one HTTP download');
  assert.equal(calls[0].url, document.downloadUrl);
  assert.match(result.licenseNote, /Source: arXiv/);
  assert.match(result.licenseNote, /Downloaded from a connector-asserted open-access URL/);
  assert.ok(Array.isArray(result.warnings));
  assert.equal(service.status(result.id).phase, 'complete');
});

test('restricted document refuses download and returns a legal link', async (t) => {
  const dir = await tempDir(t);
  const calls = [];
  const service = serviceFor(t, { destinationDir: dir }, mockHttp(calls));
  if (!service) return;
  const document = makeDoc({
    id: 'restricted:1', fingerprint: 'fp:restricted:1', title: 'Paywalled Monograph',
    availability: 'restricted', openAccess: false, license: 'All rights reserved',
    downloadUrl: 'https://example.org/paywall/file.pdf',
    previewUrl: 'https://example.org/book/preview', sourceUrl: 'https://example.org/book'
  });

  const decision = importModule.checkLegalAccess(document, {});
  assert.equal(decision.allowed, false);
  assert.equal(decision.downloadUrl, null, 'no download URL is returned for a restricted resource');
  assert.equal(decision.legalLink, document.previewUrl);

  const plan = service.plan(document);
  assert.equal(plan.ok, false);
  assert.equal(plan.download, null);
  assert.ok(plan.steps.includes('metadata-only') && !plan.steps.includes('download'));
  assert.equal(plan.legalLink, document.previewUrl);

  const result = await service.importOne(document);
  assert.equal(result.ok, false);
  assert.equal(result.imported, false);
  assert.equal(result.duplicate, false);
  assert.equal(result.path, undefined);
  assert.equal(result.reason, 'restricted');
  assert.equal(result.legalLink, document.previewUrl);
  assert.ok(result.warnings.some((w) => /Legal link:/.test(w)));
  assert.match(result.licenseNote, /No file downloaded/);
  assert.equal(calls.length, 0, 'restricted resources never trigger the download hook');
  assert.deepEqual(await fsp.readdir(dir), [], 'no files were written');
});

test('a second import of the same document is detected as a duplicate', async (t) => {
  const dir = await tempDir(t);
  const calls = [];
  const service = serviceFor(t, { destinationDir: dir }, mockHttp(calls));
  if (!service) return;
  const document = makeDoc();

  const first = await service.importOne(document);
  assert.equal(first.imported, true);
  const second = await service.importOne(makeDoc({ id: 'oa:1-copy' }));
  // Different id, same fingerprint: duplicate identity still matches.
  assert.equal(second.ok, true);
  assert.equal(second.imported, false);
  assert.equal(second.duplicate, true);
  assert.equal(second.reason, 'duplicate');
  assert.equal(calls.length, 1, 'the duplicate caused no second download');
  assert.equal(service.plan(document).duplicate, true);
  assert.ok(second.warnings.some((w) => /Already imported/.test(w)));
});

test('a hash mismatch fails verification and leaves no installed file', async (t) => {
  const dir = await tempDir(t);
  const calls = [];
  const service = serviceFor(t, { destinationDir: dir }, mockHttp(calls));
  if (!service) return;
  const document = makeDoc({
    id: 'bad:1', fingerprint: 'fp:bad:1', title: 'Corrupt Download',
    sha256: '0'.repeat(64), bytes: PAYLOAD.length + 7
  });

  const result = await service.importOne(document);
  assert.equal(result.ok, false);
  assert.equal(result.imported, false);
  assert.equal(result.path, undefined);
  assert.match(result.reason, /mismatch/, 'the verification reason is explicit');
  assert.ok(result.warnings.some((w) => /SHA-256|bytes/.test(w)));
  assert.equal(service.status(result.id).phase, result.reason);
  assert.equal(calls.length, 1, 'bytes were fetched but not installed');
  assert.deepEqual(await fsp.readdir(dir), [], 'failed downloads leave no .part or installed file');
});
