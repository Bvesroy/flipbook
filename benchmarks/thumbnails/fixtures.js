/**
 * Thumbnail benchmark fixtures.
 *
 * Real documents, generated on demand so the benchmark never depends on
 * anything that happens to sit in a user's library. Each fixture pins one
 * property the thumbnail engine has to survive:
 *
 *   small.pdf       1 page, no images            — the trivial case
 *   standard.pdf    24 pages of text             — an ordinary textbook
 *   large.pdf       400 pages of text            — xref depth, page tree size
 *   image-heavy.pdf 6 pages, full-page 1600x2200 RGB noise + image
 *                                               — the worst render path
 *   landscape.pdf   1 page 1224x792              — non-portrait aspect
 *   tall.pdf        1 page 300x1800              — extreme aspect ratio
 *   sparse.pdf      1 page, empty media box      — degenerate dimensions
 *   encrypted.pdf   1 page, password protected   — inaccessible document
 *   corrupted.pdf   truncated PDF bytes          — corrupt document
 *   junk.bin        not a PDF at all             — wrong format
 */

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { PDFDocument, StandardFonts, rgb } = require('pdf-lib');

const DEFAULT_DIR = path.join(__dirname, '.fixtures');

function noisePng(width, height) {
  const canvas = require('canvas');
  const c = canvas.createCanvas(width, height);
  const ctx = c.getContext('2d');
  const img = ctx.createImageData(width, height);
  const data = img.data;
  for (let i = 0; i < data.length; i += 4) {
    data[i] = (i * 2654435761) & 0xff;
    data[i + 1] = (i * 40503) & 0xff;
    data[i + 2] = (i * 69069 + 12345) & 0xff;
    data[i + 3] = 255;
  }
  ctx.putImageData(img, 0, 0);
  return c.toBuffer('image/png');
}

function textPage(page, font, index) {
  page.drawText(`Page ${index + 1}`, { x: 56, y: 736, size: 22, font, color: rgb(0.05, 0.05, 0.08) });
  page.drawRectangle({ x: 56, y: 700, width: 480, height: 2, color: rgb(0.7, 0.2, 0.15) });
  for (let line = 0; line < 22; line++) {
    const y = 660 - line * 26;
    const text = 'Lorem ipsum dolor sit amet, consectetur adipiscing elit sed do eiusmod tempor';
    page.drawText(text, { x: 56, y, size: 11, font, color: rgb(0.15, 0.15, 0.18) });
  }
}

async function textPdf(pageCount, { width = 612, height = 792 } = {}) {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  for (let i = 0; i < pageCount; i++) {
    const page = doc.addPage([width, height]);
    textPage(page, font, i);
  }
  return Buffer.from(await doc.save());
}

async function imageHeavyPdf(pages = 6) {
  const doc = await PDFDocument.create();
  const png = noisePng(1600, 2200);
  const image = await doc.embedPng(png);
  const font = await doc.embedFont(StandardFonts.HelveticaBold);
  for (let i = 0; i < pages; i++) {
    const page = doc.addPage([612, 792]);
    page.drawImage(image, { x: 0, y: 0, width: 612, height: 792 });
    page.drawText(`Scan ${i + 1}`, { x: 40, y: 40, size: 28, font, color: rgb(1, 1, 1) });
  }
  return Buffer.from(await doc.save());
}

async function degeneratePdf(kind) {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  if (kind === 'landscape') {
    const page = doc.addPage([1224, 792]);
    textPage(page, font, 0);
  } else if (kind === 'tall') {
    const page = doc.addPage([300, 1800]);
    textPage(page, font, 0);
  } else {
    // A page whose media box is a sliver. Real exports do ship these.
    const page = doc.addPage([12, 12]);
    page.drawText('x', { x: 0, y: 0, size: 8, font });
  }
  return Buffer.from(await doc.save());
}

async function encryptedPdf() {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  textPage(doc.addPage([612, 792]), font, 0);
  return Buffer.from(await doc.save({
    userPassword: 'secret',
    ownerPassword: 'owner-secret',
    permissions: { printing: 'lowResolution' }
  }));
}

/**
 * Build every fixture into `dir`. Idempotent: files are only written when the
 * bytes changed, so repeated benchmark runs pay nothing for setup.
 */
async function buildFixtures({ dir = DEFAULT_DIR, quiet = false } = {}) {
  fs.mkdirSync(dir, { recursive: true });
  const write = (name, buf) => {
    const target = path.join(dir, name);
    if (fs.existsSync(target) && fs.readFileSync(target).equals(buf)) return target;
    fs.writeFileSync(target, buf);
    if (!quiet) process.stdout.write(`fixture: ${name} (${buf.length} bytes)\n`);
    return target;
  };

  const out = {};
  out.small = write('small.pdf', await textPdf(1));
  out.standard = write('standard.pdf', await textPdf(24));
  out.large = write('large.pdf', await textPdf(400));
  out.imageHeavy = write('image-heavy.pdf', await imageHeavyPdf(6));
  out.landscape = write('landscape.pdf', await degeneratePdf('landscape'));
  out.tall = write('tall.pdf', await degeneratePdf('tall'));
  out.sparse = write('sparse.pdf', await degeneratePdf('sliver'));
  out.encrypted = write('encrypted.pdf', await encryptedPdf());

  const standard = fs.readFileSync(out.standard);
  out.corrupted = write('corrupted.pdf', standard.subarray(0, Math.floor(standard.length * 0.35)));

  const junk = crypto.randomBytes(4096);
  out.junk = write('junk.bin', junk);

  out.dir = dir;
  return out;
}

module.exports = { buildFixtures, DEFAULT_DIR };

if (require.main === module) {
  buildFixtures().then((f) => {
    process.stdout.write(`\nfixtures ready in ${f.dir}\n`);
  }).catch((err) => {
    process.stderr.write(`fixture build failed: ${err.message}\n`);
    process.exit(1);
  });
}
