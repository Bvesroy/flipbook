/* ============================================================================
   test/search-engine.test.js — the universal search engine's contract.

   These are behavioural tests over a real SQLite database and the real indexer;
   nothing is mocked. Each one would fail if the corresponding promise in the
   contract were broken, which is the point: a search feature that "looks right"
   in the UI and returns alphabetical order passes no test here.
   ========================================================================== */

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
const os = require('node:os');

const { createStore } = require('../main/store');
const { createSearchService } = require('../main/search/service');
const { createIndexManager } = require('../main/search/indexer');
const { createSearchEngine, highlight, excerpt } = require('../main/search/engine');
const { parseQuery, compile } = require('../main/search/query');
const { editOneVariants, neighbours } = require('../main/search/fuzzy');
const { expandConcepts, buildDocVector, similarity } = require('../main/search/semantic');
const { fuse, DEFAULT_WEIGHTS } = require('../main/search/rank');

function tmpStore() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fb-sx-'));
  const store = createStore(path.join(dir, 'flipbook.db'));
  return { store, dir };
}

/** A source descriptor with inline text, which is how a note or a test doc arrives. */
function docSource(id, { title, text, folder = '', folderPath = '', format = 'txt', tags = [], author = '', pages = 0, extra = {} }) {
  return {
    doc_id: `book:${id}`,
    kind: 'book',
    book_id: id,
    title,
    filename: `${String(title || '').replace(/\s+/g, '-').toLowerCase()}.${format}`,
    author,
    folder,
    folder_path: folderPath || folder,
    format,
    availability: 'local',
    pages,
    modified_at: new Date().toISOString(),
    text,
    extra: { tags, categories: [], abstract: '', metaText: '', ...extra }
  };
}

async function buildLibrary(specs) {
  const { store, dir } = tmpStore();
  const service = createSearchService({ store });
  const ids = [];
  for (const spec of specs) {
    const book = store.addBook({ title: spec.title, author: spec.author || null, path: spec.path || `/library/${spec.title}.pdf` });
    ids.push(book);
    // eslint-disable-next-line no-await-in-loop
    await service.indexSource(docSource(book, spec));
  }
  return { store, service, ids, dir };
}

/* ------------------------------------------------------------------------- */
/* Query parsing                                                              */
/* ------------------------------------------------------------------------- */

test('query parser reads phrases, booleans, negations and field directives', () => {
  const plan = parseQuery('"James Webb Space Telescope" author:feynman telescope NOT satellite tag:optics');
  assert.deepEqual(plan.phrases.map((p) => p.text), ['James Webb Space Telescope']);
  assert.equal(plan.filters.author, 'feynman');
  assert.equal(plan.filters.tag, 'optics');
  assert.ok(plan.negations.includes('satellite'));
  assert.ok(plan.terms.some((t) => t.text === 'telescope'));
  assert.equal(plan.hasBoolean, true);

  const compiled = compile(plan);
  assert.match(compiled.strict, /"James Webb Space Telescope"/);

  const tolerant = parseQuery('telescope astro*');
  assert.equal(tolerant.terms.length, 2);
  assert.equal(tolerant.filters.author, undefined);
});

test('fuzzy generation produces the real typo neighbours, not the whole alphabet', () => {
  const variants = editOneVariants('telescope');
  assert.ok(variants.has('telescope'.slice(0, -1)), 'deletion of the last character');
  assert.ok(variants.size < 40, `bounded candidate set, got ${variants.size}`);
  assert.equal(variants.has('aelescope'), false, 'substitutions are deliberately not generated');
});

/* ------------------------------------------------------------------------- */
/* The ranked example from the brief                                          */
/* ------------------------------------------------------------------------- */

test('content search finds the passage, the page and the file, and ranks by relevance', async () => {
  const { service } = await buildLibrary([
    {
      title: 'Advanced Telescope Engineering',
      text: 'Chapter 3. Optical tube assemblies. Aperture and focal ratio set the light gathering power; collimation of the primary mirror follows.'
    },
    {
      title: 'Introduction to Astronomy',
      pages: 312,
      text: 'Deep sky objects reward patience. The James Webb Space Telescope resolves nebula structure where earlier instruments saw fog. Observers log each target and the seeing conditions.'
    },
    {
      title: 'Italian Cooking',
      text: 'Pasta dough needs semolina and time. A telescope is mentioned once here, in a paragraph about the history of pasta machines, which is the whole incident.'
    }
  ]);

  const result = service.search('telescope');
  assert.ok(result.total >= 3, 'every document containing the word is returned');

  const titles = result.results.map((r) => r.title);
  assert.equal(titles[0], 'Advanced Telescope Engineering', `title match must rank first, got ${titles.join(' | ')}`);
  assert.ok(titles.indexOf('Italian Cooking') > titles.indexOf('Introduction to Astronomy'),
    'a single incidental mention ranks below a substantive one');

  const astro = result.results.find((r) => r.title === 'Introduction to Astronomy');
  assert.ok(astro.relevance > 0, 'relevance indicator is present');
  assert.match(astro.snippet, /telescope/i, 'the result carries the matching passage');
  assert.match(astro.snippetHtml, /<mark class="sx-mark">/, 'the matching term is highlighted');
  assert.ok(result.tookMs >= 0 && Number.isFinite(result.tookMs), 'timing is reported');
});

test('a relevant document with no title match still ranks above noise', async () => {
  const { service } = await buildLibrary([
    { title: 'Optics Notes', text: 'Aperture diameter determines resolution. Seeing conditions limit what the atmosphere allows through the instrument.' },
    { title: 'Telescope Systems', text: 'Short catalogue entry.' },
    { title: 'Garden Planning', text: 'Tomatoes need support and full sun in a raised bed.' }
  ]);

  const result = service.search('aperture resolution');
  assert.equal(result.results[0].title, 'Optics Notes');
  assert.ok(result.results.every((r) => r.title !== 'Garden Planning'), 'a document with no matching content is not returned');
});

/* ------------------------------------------------------------------------- */
/* Phrases, booleans, content scope                                           */
/* ------------------------------------------------------------------------- */

test('exact phrases are matched verbatim, not as loose terms', async () => {
  const { service } = await buildLibrary([
    { title: 'Instruments', text: 'The James Webb Space Telescope observes in the infrared and sits at the second Lagrange point.' },
    { title: 'Scattered Terms', text: 'Webb wrote about space. Telescope parts arrive from James street suppliers.' }
  ]);

  const phrase = service.search('"James Webb Space Telescope"');
  assert.equal(phrase.total, 1);
  assert.equal(phrase.results[0].title, 'Instruments');

  const loose = service.search('James Webb Space Telescope');
  assert.ok(loose.total >= 2, 'without quotes the same words match both documents');
});

test('boolean operators narrow and subtract', async () => {
  const { service } = await buildLibrary([
    { title: 'Refractor Guide', text: 'A telescope with a glass objective lens. Also discusses tripods.' },
    { title: 'Orbital Survey', text: 'A satellite telescope operating above the atmosphere.' },
    { title: 'Binocular Astronomy', text: 'Binoculars for wide field views of the milky way.' }
  ]);

  const andQuery = service.search('telescope AND satellite');
  assert.equal(andQuery.total, 1);
  assert.equal(andQuery.results[0].title, 'Orbital Survey');

  const orQuery = service.search('telescope OR binoculars');
  assert.equal(orQuery.total, 3);

  const notQuery = service.search('telescope NOT satellite');
  assert.ok(notQuery.total >= 1);
  assert.ok(notQuery.results.every((r) => r.title !== 'Orbital Survey'), 'excluded documents never appear');
});

/* ------------------------------------------------------------------------- */
/* Typos and semantics                                                        */
/* ------------------------------------------------------------------------- */

test('a misspelled query is rescued by the term dictionary', async () => {
  const { service } = await buildLibrary([
    { title: 'Observation Handbook', text: 'Collimation of the telescope is the first maintenance task each season.' }
  ]);

  const typo = service.search('telescpoe');
  assert.equal(typo.total, 1, 'the misspelling still finds the document');
  assert.equal(typo.pass, 'fuzzy');
  assert.ok(typo.rescued.some((r) => r.to === 'telescope'), 'the correction is reported so the UI can offer it');
});

test('semantic search finds a document that never uses the query words', async () => {
  const { service } = await buildLibrary([
    {
      title: 'Instrumentation',
      text: 'Aperture diameter and focal ratio determine how much light reaches the eyepiece. Collimation keeps the mirrors aligned through the night.'
    },
    { title: 'Cooking', text: 'Semolina, water, salt and a long rest make the dough workable.' }
  ]);

  const semantic = service.search('objects used to observe distant galaxies');
  assert.ok(semantic.total >= 1, 'concept expansion must retrieve something');
  assert.equal(semantic.results[0].title, 'Instrumentation',
    `the optical document is the right answer, got ${semantic.results.map((r) => r.title).join(' | ')}`);
  assert.equal(semantic.semanticOnly, true, 'the pass is reported as concept-driven');
});

test('concept rings expand in the direction the reader means', () => {
  const rings = expandConcepts(['galaxies']);
  assert.ok(rings.has('telescope'), 'galaxies and telescope share a concept ring');
  const vector = buildDocVector({ title: 'Telescope optics', body: 'mirror aperture eyepiece galaxies nebula' });
  assert.ok(Array.isArray(vector) && vector.length > 3);
  const query = new Map([['telescope', { weight: 1 }], ['galaxies', { weight: 1 }]]);
  assert.ok(similarity(query, vector) > 0, 'sparse cosine is positive for shared vocabulary');
  assert.equal(similarity(query, []), 0);
});

/* ------------------------------------------------------------------------- */
/* Filters, folders, sections                                                 */
/* ------------------------------------------------------------------------- */

test('deeply nested folders are indexed and filterable', async () => {
  const { service } = await buildLibrary([
    { title: 'Field Guide', text: 'Telescope maintenance in humid climates.', folder: 'Astronomy', folderPath: 'Library / Science / Astronomy / Observing' },
    { title: 'Studio Plans', text: 'Telescope props for the studio set.', folder: 'Studio', folderPath: 'Library / Design / Studio' }
  ]);

  const all = service.search('telescope');
  assert.equal(all.total, 2, 'no folder is excluded from a default search');

  const nested = service.search('telescope', { folder: 'Science / Astronomy' });
  assert.equal(nested.total, 1);
  assert.equal(nested.results[0].title, 'Field Guide');
  assert.equal(nested.results[0].folderPath, 'Library / Science / Astronomy / Observing');

  const scoped = service.search('telescope', { folder: 'Library / Design' });
  assert.equal(scoped.total, 1);
  assert.equal(scoped.results[0].title, 'Studio Plans');
});

test('filters discriminate on format, kind and availability', async () => {
  const { store, service, ids } = await buildLibrary([
    { title: 'Paper One', text: 'Telescope optics and adaptive systems.', format: 'pdf' },
    { title: 'Reader Copy', text: 'Telescope optics for the casual reader.', format: 'epub' }
  ]);

  assert.equal(service.search('telescope', { format: 'pdf' }).total, 1);
  assert.equal(service.search('telescope', { format: 'all' }).total, 2);

  const note = store.addNote(ids[0], 12, 'Remember the collimation tolerance for the telescope mirror.');
  await service.indexDoc(`note:${note.id || store.listNotes(ids[0])[0].id}`);

  const notesOnly = service.search('collimation', { kind: 'note' });
  assert.equal(notesOnly.total, 1);
  assert.equal(notesOnly.results[0].kind, 'note');
  assert.equal(notesOnly.results[0].page, 12, 'a note keeps the page it belongs to');
});

test('search within results narrows without re-running the whole query', async () => {
  const { service } = await buildLibrary([
    { title: 'Alpha', text: 'Telescope alignment and drift.' },
    { title: 'Beta', text: 'Telescope mounting plates.' },
    { title: 'Gamma', text: 'Unrelated cooking notes.' }
  ]);

  const first = service.search('telescope');
  assert.equal(first.total, 2);
  const scope = first.results.map((r) => r.docId);
  const narrowed = service.search('alignment', {}, { scopeDocs: scope });
  assert.equal(narrowed.total, 1);
  assert.equal(narrowed.results[0].title, 'Alpha');
});

/* ------------------------------------------------------------------------- */
/* Ranking fusion                                                             */
/* ------------------------------------------------------------------------- */

test('an exact title match always beats a body-only mention', () => {
  const exact = fuse({ signals: { title: 1, body: 0.1, passage: 0.1, semantic: 0 } });
  const bodyOnly = fuse({ signals: { title: 0, titlePartial: 1, body: 1, passage: 1, phrase: 1, proximity: 1, semantic: 1 } });
  assert.ok(exact.score > bodyOnly.score, `title floor must win: ${exact.score} vs ${bodyOnly.score}`);
  assert.ok(exact.score >= 0.93);
  assert.ok(bodyOnly.score <= 0.92);
});

test('semantic similarity cannot outrank an exact phrase', () => {
  const semanticHeavy = fuse({ signals: { semantic: 1, body: 0.2 } });
  const phrase = fuse({ signals: { phrase: 1, body: 0.5, passage: 0.5, titlePartial: 0.6 } });
  assert.ok(phrase.score > semanticHeavy.score);
  assert.ok(semanticHeavy.breakdown.semantic <= 0.34 + 1e-9, 'semantic contribution is capped');
});

test('weights are configurable and take effect', async () => {
  const { service } = await buildLibrary([
    { title: 'Shelf Copy', text: 'A short entry about mounts.', folder: 'Telescope Archive', folderPath: 'Library / Telescope Archive' },
    { title: 'Long Read', text: 'telescope telescope telescope telescope. '.repeat(30) }
  ]);

  const before = service.search('telescope');
  const shelfBefore = before.results.find((r) => r.title === 'Shelf Copy');
  assert.ok(shelfBefore, 'a folder match is retrievable even when the body never repeats the word');

  const weights = service.setWeights({ folder: 40.0 });
  assert.equal(weights.folder, 40.0);
  const after = service.search('telescope');
  const shelfAfter = after.results.find((r) => r.title === 'Shelf Copy');
  assert.ok(shelfAfter.breakdown.folder > shelfBefore.breakdown.folder,
    'raising the folder weight increases the folder channel for the same document');
  assert.equal(after.results[0].title, 'Shelf Copy', 'a heavy folder weight can reorder the list');
});

/* ------------------------------------------------------------------------- */
/* Lifecycle: modification, removal, duplicates, recovery                     */
/* ------------------------------------------------------------------------- */

test('re-indexing a modified document replaces its passages', async () => {
  const { store, service, ids } = await buildLibrary([
    { title: 'Draft', text: 'This draft discusses tunnels and bridges.' }
  ]);

  assert.equal(service.search('telescope').total, 0);
  assert.equal(service.search('tunnels').total, 1);

  await service.indexSource(docSource(ids[0], { title: 'Draft', text: 'The revised draft discusses the telescope exclusively.' }),
    { force: true });

  assert.equal(service.search('tunnels').total, 0, 'the old passage is gone');
  assert.equal(service.search('telescope').total, 1, 'the new passage is present');

  const coverage = service.coverage();
  assert.equal(coverage.documents, 1, 'no duplicate document row was created');
  assert.equal(coverage.chunks, 1, 'no orphan passage was left behind');
  assert.equal(store.countAll(), 1);
});

test('removing a document removes it from the index and the vocabulary', async () => {
  const { service, ids } = await buildLibrary([
    { title: 'Removable', text: 'Telescope collimation guidance.' },
    { title: 'Keeper', text: 'Telescope mounting guidance.' }
  ]);

  assert.ok(service.search('collimation').results.some((r) => r.title === 'Removable'));
  const removed = service.removeDoc(`book:${ids[0]}`);
  assert.equal(removed.removed, true);

  // The removed document's own words are gone from the index entirely: no
  // passage, no document row, no term contribution.
  assert.equal(service.search('collimation').results.some((r) => r.title === 'Removable'), false);
  assert.equal(service.manager.get(`book:${ids[0]}`), null);
  assert.equal(service.search('telescope').results.some((r) => r.title === 'Removable'), false);
  assert.ok(service.search('telescope').results.some((r) => r.title === 'Keeper'), 'the other document is untouched');
  assert.equal(service.manager.integrity().ok, true);
});

test('duplicate content is detected rather than silently double-indexed', async () => {
  const { store, service } = await buildLibrary([
    { title: 'Original', text: 'Identical body text about telescope mirrors and apertures.' }
  ]);
  const copy = store.addBook({ title: 'Copy', path: '/library/copy.pdf' });
  await service.indexSource(docSource(copy, { title: 'Copy', text: 'Identical body text about telescope mirrors and apertures.' }));

  const duplicates = service.manager.duplicates();
  assert.equal(duplicates.length, 1);
  assert.equal(duplicates[0].count, 2);
  assert.equal(service.search('telescope').total, 2, 'both are still findable');
});

test('an interrupted index is recovered as pending on the next start', async () => {
  const { store, service } = await buildLibrary([
    { title: 'Interrupted', text: 'Telescope text.' }
  ]);
  service.manager.setStatus('book:999', 'indexing');
  const second = createSearchService({ store });
  assert.equal(second.manager.statusOf('book:999').status, 'pending');
  assert.equal(second.manager.integrity().ok, true);
});

test('a whole-library rebuild reproduces the same index', async () => {
  const { store, dir } = tmpStore();
  const service = createSearchService({ store });
  const first = path.join(dir, 'one.txt');
  const second = path.join(dir, 'two.txt');
  fs.writeFileSync(first, 'Telescope optics and lenses. Collimation of the primary mirror.\n');
  fs.writeFileSync(second, 'Mounting and tracking for telescope platforms.\n');
  const b1 = store.addBook({ title: 'One', path: first, format: 'txt' });
  const b2 = store.addBook({ title: 'Two', path: second, format: 'txt' });
  assert.ok(b1 && b2);

  const initial = await service.indexAll({ force: true });
  assert.equal(initial.indexed, 2, 'real files are extracted');

  const before = service.search('telescope');
  assert.equal(before.total, 2);

  const report = await service.rebuild();
  assert.equal(report.indexed, 2);
  const after = service.search('telescope');
  assert.equal(after.total, before.total);
  assert.deepEqual(after.results.map((r) => r.title).sort(), before.results.map((r) => r.title).sort());
  assert.equal(service.manager.integrity({ deep: true }).ok, true);
});

test('unchanged files are not re-extracted', async () => {
  const { store, dir } = tmpStore();
  const service = createSearchService({ store });
  const file = path.join(dir, 'stable.txt');
  fs.writeFileSync(file, 'Telescope text that does not change.\n');
  const bookId = store.addBook({ title: 'Stable', path: file, format: 'txt' });

  await service.indexAll({ force: true });
  const indexed = service.manager.get(`book:${bookId}`);
  assert.ok(indexed, 'the file was indexed');
  assert.ok(indexed.chunk_count > 0);

  const again = await service.indexDoc(`book:${bookId}`);
  assert.equal(again.skipped, true);
  assert.equal(again.reason, 'unchanged');
  assert.equal(service.manager.get(`book:${bookId}`).id, indexed.id);
});

/* ------------------------------------------------------------------------- */
/* Suggestions, history, snippets                                             */
/* ------------------------------------------------------------------------- */

test('suggestions come from titles, the vocabulary and search history', async () => {
  const { service } = await buildLibrary([
    { title: 'Telescope Optics', text: 'Aperture, focal ratio and collimation.' }
  ]);

  service.search('telescope optics');
  const suggestions = service.suggest('tele');
  assert.ok(suggestions.titles.length >= 1, 'title suggestions');
  assert.ok(suggestions.terms.some((t) => t.term.startsWith('tele')), 'vocabulary suggestions');
  assert.ok(service.history(5).length >= 1, 'history is recorded');
  service.clearHistory();
  assert.equal(service.history(5).length, 0);
});

test('snippets window the match and highlight folded text', () => {
  const long = `${'padding '.repeat(60)}the telescope resolves nebula structure ${'trailing '.repeat(60)}`;
  const window = excerpt(long, ['telescope'], { chars: 120 });
  assert.ok(window.includes('telescope'));
  assert.ok(window.length < 200, 'the excerpt is bounded');

  const marked = highlight('The Café telescope', ['cafe', 'telescope']);
  assert.match(marked, /<mark class="sx-mark">Café<\/mark>/);
  assert.match(marked, /<mark class="sx-mark">telescope<\/mark>/);
  assert.equal(highlight('<script>', []), '&lt;script&gt;', 'non-matching text is still escaped');
});

/* ------------------------------------------------------------------------- */
/* Scale                                                                      */
/* ------------------------------------------------------------------------- */

test('a thousand documents stay searchable in the low milliseconds', async () => {
  const { store } = tmpStore();
  const manager = createIndexManager({ db: store.getDb() });
  const engine = createSearchEngine({ db: store.getDb(), indexManager: manager });

  const words = ['telescope', 'aperture', 'mirror', 'galaxy', 'nebula', 'semolina', 'garden', 'voltage', 'statute', 'protein'];
  for (let i = 0; i < 1000; i += 1) {
    const body = Array.from({ length: 40 }, (_, k) => words[(i + k) % words.length]).join(' ');
    manager.save({
      doc_id: `book:${i}`,
      kind: 'book',
      book_id: i,
      title: `Volume ${i}`,
      format: 'txt',
      availability: 'local',
      pages: 100,
      modified_at: new Date().toISOString(),
      extra: {}
    }, [{ page: 1, ord: 0, kind: 'body', text: body }]);
  }

  const started = Date.now();
  const result = engine.search('telescope');
  const elapsed = Date.now() - started;
  assert.ok(result.total > 0);
  assert.ok(elapsed < 400, `cold-ish search over 1000 documents took ${elapsed}ms`);
  assert.equal(manager.integrity().ok, true);
});

test('engine weights are exported with their default values', () => {
  for (const key of ['title', 'body', 'passage', 'phrase', 'semantic', 'meta']) {
    assert.equal(typeof DEFAULT_WEIGHTS[key], 'number', `${key} has a default weight`);
  }
});

test('neighbours of a nonsense word are empty rather than expensive', () => {
  const { store } = tmpStore();
  const manager = createIndexManager({ db: store.getDb() });
  manager.save({ doc_id: 'book:1', kind: 'book', title: 'A', format: 'txt', extra: {} },
    [{ page: 1, ord: 0, kind: 'body', text: 'telescope optics' }]);
  assert.deepEqual(neighbours(store.getDb(), 'zzzzzzzz'), []);
  assert.equal(neighbours(store.getDb(), 'telescoep')[0].term, 'telescope');
});
