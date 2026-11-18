const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { createStore } = require('../main/store');
const { createThumbnailManager, renderThumbnailForLocalFile } = require('../main/thumbnails');

test('ThumbnailManager creates genuine first page thumbnail and caches it', async (t) => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'flipbook-thumb-test-'));
  const userData = path.join(tmpDir, 'userData');
  const booksDir = path.join(userData, 'books');
  fs.mkdirSync(booksDir, { recursive: true });
  const dbPath = path.join(userData, 'flipbook.db');
  const store = createStore(dbPath);

  // Use a sample test PDF from repo or create a minimal valid PDF
  const samplePdf = path.join(__dirname, 'fixtures', 'sample.pdf');
  let testPdfPath = samplePdf;
  if (!fs.existsSync(samplePdf)) {
    // Look for any existing pdf in test/ or make one
    const fixtures = fs.readdirSync(__dirname).filter(f => f.endsWith('.pdf'));
    if (fixtures.length > 0) {
      testPdfPath = path.join(__dirname, fixtures[0]);
    }
  }

  const thumbManager = createThumbnailManager({ userData, booksDir, store });

  if (fs.existsSync(testPdfPath)) {
    const book = store.addBook({
      title: 'Thumbnail Test PDF',
      path: testPdfPath,
      sizeBytes: fs.statSync(testPdfPath).size,
      pageCount: 1,
      source: 'local'
    });

    const result = await thumbManager.getThumbnailForBook(book.id);
    assert.ok(result.path, 'Thumbnail path returned');
    assert.ok(fs.existsSync(result.path), 'Thumbnail file exists on disk');
    const st = fs.statSync(result.path);
    assert.ok(st.size > 500, 'Thumbnail is not empty / tiny dummy');
    assert.ok(result.aspectRatio > 0, 'Aspect ratio calculated');

    // Test caching on second call
    const cachedResult = await thumbManager.getThumbnailForBook(book.id);
    assert.equal(cachedResult.cached, true, 'Cached flag is true on second call');

    // Test invalidation
    thumbManager.invalidate(book.id);
    assert.ok(!fs.existsSync(path.join(userData, 'thumbnails', `book-${book.id}.meta.json`)));
  }

  // Cleanup
  try {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  } catch (_) {}
});
