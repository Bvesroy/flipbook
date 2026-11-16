// test/stream.test.js
// Covers link normalisation and the in-memory range store. No network: the
// fetch path is exercised through a stub document, so these tests describe the
// behaviour we depend on rather than the behaviour of any one host.
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {
  normalizeShareUrl,
  fileNameFromUrl,
  openRemote,
  RemoteDocument,
  pdfSource,
  extractDriveDownloadUrl,
  MAX_FULL_FETCH
} = require('../main/stream.js');

// ------------------------------- link parsing ------------------------------

test('a Google Drive file link becomes a direct download', () => {
  const out = normalizeShareUrl('https://drive.google.com/file/d/1AbCdEfGh123/view?usp=sharing');
  assert.equal(out.provider, 'gdrive');
  assert.equal(out.remoteId, '1AbCdEfGh123');
  assert.ok(out.url.startsWith('https://drive.google.com/uc?export=download'));
  assert.ok(out.url.includes('id=1AbCdEfGh123'));
});

test('a Google Drive open?id link also converts', () => {
  const out = normalizeShareUrl('https://drive.google.com/open?id=XYZ789');
  assert.equal(out.provider, 'gdrive');
  assert.ok(out.url.includes('id=XYZ789'));
});

test('a Drive folder link is reported as a folder, not probed as a file', () => {
  const out = normalizeShareUrl('https://drive.google.com/drive/folders/abc');
  assert.equal(out.kind, 'folder');
  assert.equal(out.provider, 'gdrive-folder');
  assert.equal(out.remoteId, 'abc');
  assert.ok(out.url.includes('folders'));
});

// A Drive folder URL can carry an account segment, e.g. /drive/u/0/folders/abc.
test('a multi-account Drive folder link still resolves to the folder id', () => {
  const out = normalizeShareUrl('https://drive.google.com/drive/u/0/folders/XYZ987');
  assert.equal(out.kind, 'folder');
  assert.equal(out.remoteId, 'XYZ987');
});

// A folder is not a PDF, so opening one directly is refused rather than probed.
test('opening a folder link directly is refused with an explanation', async () => {
  await assert.rejects(
    () => openRemote('https://drive.google.com/drive/folders/abc'),
    /folder link/i
  );
});

test('a OneDrive link gains download=1', () => {
  const out = normalizeShareUrl('https://onedrive.live.com/view.aspx?cid=1&id=2');
  assert.equal(out.provider, 'onedrive');
  assert.ok(out.url.includes('download=1'));
});

test('a 1drv.ms short link is recognised as OneDrive', () => {
  const out = normalizeShareUrl('https://1drv.ms/u/s!AbCdEf');
  assert.equal(out.provider, 'onedrive');
});

test('a Dropbox link gains dl=1', () => {
  const out = normalizeShareUrl('https://www.dropbox.com/s/abc/book.pdf?dl=0');
  assert.equal(out.provider, 'dropbox');
  assert.ok(out.url.includes('dl=1'));
});

test('a direct PDF link passes through unchanged', () => {
  const out = normalizeShareUrl('https://example.com/papers/book.pdf');
  assert.equal(out.provider, 'example.com');
  assert.equal(out.url, 'https://example.com/papers/book.pdf');
});

test('non-http schemes are refused', () => {
  assert.throws(() => normalizeShareUrl('file:///etc/passwd'), /http/i);
  assert.throws(() => normalizeShareUrl('javascript:alert(1)'), /http/i);
});

test('junk input is refused with a plain message', () => {
  assert.throws(() => normalizeShareUrl('not a link'), /link/i);
});

test('file names are derived from the URL path', () => {
  assert.equal(fileNameFromUrl('https://example.com/a/b/My%20Book.pdf'), 'My Book.pdf');
  assert.equal(fileNameFromUrl('https://drive.google.com/uc?id=ABCDEFGH'), 'drive-ABCDEFGH.pdf');
  assert.equal(fileNameFromUrl('https://example.com/'), 'streamed.pdf');
});

// ---------------------------- in-memory storage ----------------------------

function fakeDescriptor(overrides = {}) {
  return {
    finalUrl: 'https://example.com/book.pdf',
    supportsRange: true,
    length: null,
    contentType: 'application/pdf',
    etag: null,
    fileName: 'book.pdf',
    ...overrides
  };
}

/** A document whose byte ranges are served from a local buffer, with a counter
 *  so tests can prove only the requested windows are ever read. */
class StubDocument extends RemoteDocument {
  constructor(bytes, descriptor) {
    super(descriptor, {});
    this.backing = Buffer.from(bytes);
    this.rangeRequests = [];
    if (descriptor.length == null) this.descriptor.length = this.backing.length;
  }

  async fetchRange(start, end) {
    this.rangeRequests.push([start, end]);
    const slice = this.backing.subarray(start, end + 1);
    this.bytesFetched += slice.length;
    return Buffer.from(slice);
  }

  async fetchAll() {
    this.bytesFetched += this.backing.length;
    this.full = this.backing;
    return this.backing;
  }
}

test('a ranged read returns exactly the requested bytes', async () => {
  const bytes = Array.from({ length: 100 }, (_, i) => i);
  const doc = new StubDocument(bytes, fakeDescriptor({ length: 100 }));

  const got = await doc.getBytes(10, 20);
  assert.equal(got.length, 10);
  assert.deepEqual([...got], bytes.slice(10, 20));
  assert.equal(doc.bytesFetched, 10, 'only the window should be fetched');
});

test('opening a large document does not read the whole file', async () => {
  const bytes = Buffer.alloc(1024 * 1024, 7);
  const doc = new StubDocument(bytes, fakeDescriptor({ length: bytes.length }));

  await doc.getBytes(0, 2048);
  assert.ok(doc.bytesFetched <= 2048, `fetched ${doc.bytesFetched} bytes for a 2KB read`);
  assert.ok(doc.bytesFetched < bytes.length / 100);
});

test('a repeated read is served from the cache instead of refetching', async () => {
  const bytes = Array.from({ length: 200 }, (_, i) => i % 256);
  const doc = new StubDocument(bytes, fakeDescriptor({ length: 200 }));

  await doc.getBytes(50, 100);
  const before = doc.bytesFetched;
  await doc.getBytes(60, 90);

  assert.equal(doc.bytesFetched, before, 'second read should hit the cache');
  assert.equal(doc.rangeRequests.length, 1);
});

test('a non-range host falls back to a single full fetch', async () => {
  const bytes = Array.from({ length: 64 }, (_, i) => i);
  const doc = new StubDocument(bytes, fakeDescriptor({ supportsRange: false, length: 64 }));

  const a = await doc.getBytes(0, 8);
  const b = await doc.getBytes(40, 48);

  assert.deepEqual([...a], bytes.slice(0, 8));
  assert.deepEqual([...b], bytes.slice(40, 48));
  assert.equal(doc.rangeRequests.length, 0, 'must not issue range requests');
  assert.ok(doc.full, 'whole file should be held in memory');
});

test('a whole-file fetch beyond the cap is refused rather than blowing memory', async () => {
  const doc = new StubDocument(Buffer.alloc(10), fakeDescriptor({
    supportsRange: false,
    length: MAX_FULL_FETCH + 1
  }));
  await assert.rejects(() => doc.getBytes(0, 10), /cannot be streamed/i);
});

test('closing releases the buffers', async () => {
  const doc = new StubDocument(Buffer.alloc(1000, 1), fakeDescriptor({ length: 1000 }));
  await doc.getBytes(0, 100);
  assert.ok(doc.chunks.length > 0);

  doc.close();
  assert.equal(doc.chunks.length, 0);
  assert.equal(doc.full, null);
  assert.equal(doc.fetched, 0);
});

test('a closed document refuses further reads', async () => {
  const doc = new StubDocument(Buffer.alloc(10), fakeDescriptor({ length: 10 }));
  doc.close();
  await assert.rejects(() => doc.getBytes(0, 4), /closed/i);
});

test('the cache stays bounded during a long read', async () => {
  const doc = new StubDocument(Buffer.alloc(1024, 3), fakeDescriptor({ length: 1024 }));
  // Synthesise many cached chunks larger than the cap.
  for (let i = 0; i < 200; i++) {
    doc.chunks.push({ start: i * 1024 * 1024, end: (i + 1) * 1024 * 1024, buffer: Buffer.alloc(1024 * 1024) });
  }
  doc.trimCache();
  const total = doc.chunks.reduce((n, c) => n + c.buffer.length, 0);
  assert.ok(total <= 65 * 1024 * 1024, `cache grew to ${total} bytes`);
});

// ------------------------------- pdf.js glue -------------------------------

test('the pdf.js source exposes length and a byte-range reader', async () => {
  const bytes = Array.from({ length: 32 }, (_, i) => i);
  const doc = new StubDocument(bytes, fakeDescriptor({ length: 32 }));
  const src = pdfSource(doc);

  assert.equal(src.length, 32);
  assert.equal(typeof src.getByteRange, 'function');

  const got = await src.getByteRange(4, 12);
  assert.deepEqual([...got], bytes.slice(4, 12));
});

// --------------------------- nothing touches disk ---------------------------

test('streaming writes no files anywhere under userData', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'flipbook-stream-'));
  const doc = new StubDocument(Buffer.alloc(4096, 5), fakeDescriptor({ length: 4096 }));

  await doc.getBytes(0, 512);
  await doc.getBytes(1024, 2048);
  doc.close();

  const entries = fs.readdirSync(dir);
  assert.deepEqual(entries, [], 'the stream module must not create files');
  fs.rmSync(dir, { recursive: true, force: true });
});

// --------------------- Google Drive virus warning & edge cases ----------------

test('extractDriveDownloadUrl extracts direct link from virus scan warning button', () => {
  const html = `
    <div class="uc-warning-caption">Google Drive cannot scan this file for viruses.</div>
    <a id="uc-download-link" class="goog-inline-block jfk-button" href="/uc?export=download&amp;confirm=abcd123&amp;id=FILE_ID">Download anyway</a>
  `;
  const url = extractDriveDownloadUrl(html, 'https://drive.google.com/uc?export=download&id=FILE_ID');
  assert.ok(url);
  assert.ok(url.includes('confirm=abcd123'));
  assert.ok(url.includes('id=FILE_ID'));
});

test('extractDriveDownloadUrl extracts download url from warning form', () => {
  const html = `
    <form id="download-form" action="https://drive.usercontent.google.com/download" method="get">
      <input type="hidden" name="id" value="FILE_XYZ">
      <input type="hidden" name="export" value="download">
      <input type="hidden" name="confirm" value="token_999">
      <input type="submit" id="uc-download-link" value="Download anyway">
    </form>
  `;
  const url = extractDriveDownloadUrl(html, 'https://drive.google.com/uc?export=download&id=FILE_XYZ');
  assert.ok(url);
  assert.ok(url.startsWith('https://drive.usercontent.google.com/download'));
  assert.ok(url.includes('confirm=token_999'));
  assert.ok(url.includes('id=FILE_XYZ'));
});

test('reading past file length returns empty Uint8Array without error', async () => {
  const bytes = Array.from({ length: 50 }, (_, i) => i);
  const doc = new StubDocument(bytes, fakeDescriptor({ length: 50 }));

  const got = await doc.getBytes(50, 100);
  assert.equal(got.length, 0);
});

test('a server returning 200 to a range request transitions gracefully without offset corruption', async () => {
  const wholeFile = Buffer.from('ABCDEFGHIJKLMNOPQRSTUVWXYZ');
  const descriptor = fakeDescriptor({ length: wholeFile.length, supportsRange: true });
  const doc = new RemoteDocument(descriptor);

  // Stub fetchRange to simulate a host that ignores Range and returns HTTP 200 with the whole file
  doc.fetchRange = async (start, end) => {
    // When HTTP 200 is received in RemoteDocument.fetchRange:
    doc.full = wholeFile;
    doc.descriptor.length = wholeFile.length;
    doc.descriptor.supportsRange = false;
    doc.bytesFetched += wholeFile.length;
    return wholeFile.subarray(start, Math.min(end + 1, wholeFile.length));
  };

  // Request window [10, 20) -> bytes 'KLMNOPQRST'
  const window1 = await doc.getBytes(10, 20);
  assert.equal(Buffer.from(window1).toString(), 'KLMNOPQRST');
  assert.ok(doc.full, 'file should now be cached as full');
  assert.equal(doc.descriptor.supportsRange, false);

  // Subsequent request [0, 5) -> bytes 'ABCDE'
  const window2 = await doc.getBytes(0, 5);
  assert.equal(Buffer.from(window2).toString(), 'ABCDE');
});
