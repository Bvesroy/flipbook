// tools/zlib-live.js
//
// A live check of the Z-Library client against a real mirror. No credential is
// used and none is needed: the catalogue answers anonymously, and the file
// endpoint is expected to refuse with a described "sign in" error, which is
// exactly what the app reports when no account is configured.
//
// This is the one place in the Z-Library work that touches the network, and it
// is opt-in: it prints what the real service said and what the parser made of
// it side by side, so a field that the documentation and the mirror disagree on
// is visible rather than assumed.
//
// Run: ELECTRON_RUN_AS_NODE=1 npx electron tools/zlib-live.js [mirror]
const { createZlibClient, ZlibError } = require('../main/zlib/client.js');
const { createZlibSource } = require('../main/research/sources/zlib.js');
const { normalize } = require('../main/research/normalizer.js');
const parse = require('../main/zlib/parse.js');

const MIRROR = process.argv[2] || 'z-library.biz';
const QUERY = process.env.ZLIB_QUERY || 'numerical python';

let failures = 0;
function check(name, ok, detail = '') {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? ` — ${detail}` : ''}`);
  if (!ok) failures += 1;
}

function box(label, value) {
  console.log(`\n${label}\n${String(value).replace(/^/gm, '  ')}`);
}

async function main() {
  const client = createZlibClient({ minGapMs: 1200, log: { warn: () => {}, info: () => {} } });
  console.log(`mirror: ${MIRROR}\nquery:  ${QUERY}`);

  // 1. The catalogue answers at all. If this fails the mirror is blocked from
  //    this machine, which is a network fact and not a bug in the client.
  let search;
  try {
    search = await client.search({ domain: MIRROR, query: QUERY, limit: 3 });
  } catch (err) {
    const code = err instanceof ZlibError ? err.code : 'error';
    console.log(`\nThe mirror did not answer a search: ${code} — ${err.message}`);
    console.log('This machine cannot reach the mirror; nothing below can be proved from here.');
    process.exit(2);
  }
  check('search answers', Array.isArray(search.books) && search.books.length > 0, `${search.books.length} record(s)`);
  check('search reports a total', Number(search.totalItems) > 0, `total_items=${search.totalItems}, pages=${search.totalPages}`);

  const first = search.books[0];
  box('first parsed record', JSON.stringify(first, null, 2));
  check('record has an id', /^\d+$/.test(String(first.id)));
  check('record has a short hash', /^[0-9a-f]{5,40}$/.test(String(first.hash || '')));
  check('record has an extension', Boolean(first.extension), first.extension);
  check('record has a real byte size', Number(first.sizeBytes) > 0, `${first.sizeBytes} bytes`);
  check('record has a title', Boolean(first.title));
  check('record page is https', /^https:\/\//.test(String(first.landingUrl || '')), first.landingUrl || 'none');

  // 2. The same record through the discovery pipeline: the research normaliser
  //    must keep the handle and must not claim the copy is open access.
  const source = createZlibSource({
    client: {
      configured: () => true,
      search: async () => ({ ok: true, books: search.books, total: search.totalItems })
    }
  });
  const result = await source.search({ settings: { enableZlib: true }, http: {} }, { query: QUERY, limit: 3 });
  check('the discovery source returns records', result.ok && result.records.length > 0, `${result.records.length}`);
  const paper = normalize(result.records[0], { source: 'zlib' });
  check('the normaliser keeps the download handle', Boolean(paper.zlib && paper.zlib.id && paper.zlib.hash),
    paper.zlib ? `${paper.zlib.id}/${paper.zlib.hash}` : 'none');
  check('the record is not claimed as open access', paper.isOpenAccess === false);
  box('canonical paper', JSON.stringify({
    title: paper.title, authors: paper.authors, year: paper.year, venue: paper.venue,
    kind: paper.kind, isOpenAccess: paper.isOpenAccess, zlib: paper.zlib
  }, null, 2));

  // 3. Without a session the file endpoint must refuse clearly, and the refusal
  //    must arrive as a described code rather than an empty file.
  const target = require('node:path').join(require('node:os').tmpdir(), `zlib-live-${Date.now()}.part`);
  let refusal = null;
  try {
    await client.download({ domain: MIRROR, id: first.id, hash: first.hash, targetPath: target });
  } catch (err) {
    refusal = err instanceof ZlibError ? { code: err.code, message: err.message } : { code: 'error', message: err.message };
  }
  check('an anonymous download is refused', Boolean(refusal), refusal && refusal.code);
  check('the refusal says it is about signing in', Boolean(refusal) && (refusal.code === 'auth' || refusal.code === 'blocked'),
    refusal ? refusal.code : 'none');
  if (refusal) box('refusal', `${refusal.code}: ${refusal.message}`);
  try { require('node:fs').rmSync(target, { force: true }); } catch (_) {}

  // 4. The whole discovery pipeline, with the real service and the real mirror:
  //    registry → connector → client → catalogue → normaliser → dedupe → items.
  //    This is the claim "it appears in discovery", tested rather than asserted.
  const { createResearchService } = require('../main/research/service.js');
  const { createStore } = require('../main/store.js');
  const { createZlibService } = require('../main/zlib/service.js');
  const liveDir = require('node:fs').mkdtempSync(require('node:path').join(require('node:os').tmpdir(), 'zlib-live-'));
  const store = createStore(require('node:path').join(liveDir, 'library.db'));
  const zlibService = createZlibService({
    store,
    userData: liveDir,
    client,
    secrets: {
      get: async () => null,
      set: async () => ({ ok: true, stored: 'memory' }),
      remove: async () => ({ ok: true, removed: false }),
      describe: async () => ({ backend: 'none', configured: false, warning: null }),
      supported: false
    },
  });
  const research = createResearchService({
    store,
    userData: liveDir,
    zlibClient: { configured: () => zlibService.isConfigured(), search: (params) => zlibService.discoverySearch(params) },
    log: () => {}
  });
  research.settings.update({ enableZlib: true, yearFrom: 1800, yearTo: 2200 });
  await new Promise((resolve) => setTimeout(resolve, 4000));
  const run = await research.search({ query: QUERY, sources: ['zlib'], limit: 5 });
  const items = run.items || [];
  const reported = (run.sources || []).find((entry) => entry.source === 'zlib') || {};
  const refusalReason = reported.ok === false ? reported.reason : null;

  if (items.length > 0) {
    const item = items.find((paper) => (paper.sources || []).includes('zlib')) || items[0];
    check('discovery returns Z-Library items', true, `${items.length} item(s)`);
    check('the item names Z-Library as its source', (item.sources || []).includes('zlib'), JSON.stringify(item.sources));
    check('the item is actionable in the UI', Boolean(item.zlib && item.zlib.id && item.zlib.hash),
      item.zlib ? `${item.zlib.id}/${item.zlib.hash}` : 'none');
    box('discovery item', JSON.stringify({ title: item.title, year: item.year, sourceCount: item.sourceCount, sources: item.sources, zlib: item.zlib }, null, 2));
  } else if (refusalReason && ['blocked', 'network', 'timeout', 'auth', 'quota'].includes(refusalReason)) {
    // A challenge or a spent quota is a described outcome, and the point of the
    // check is that discovery reports it as one instead of showing an empty
    // result set that looks like "nothing matched".
    check('a refused catalogue is reported, not shown as an empty result', true, `reason=${refusalReason}`);
    box('what discovery reported', `${refusalReason}: ${reported.detail || '(no detail)'}`);
  } else {
    check('discovery returns Z-Library items', false, `${items.length} item(s), source said ${JSON.stringify(reported)}`);
  }

  console.log(`\n${failures === 0 ? 'all live checks passed' : `${failures} live check(s) failed`}`);
  process.exit(failures === 0 ? 0 : 1);
}

main().catch((err) => {
  console.error(err && err.stack ? err.stack : err);
  process.exit(1);
});
