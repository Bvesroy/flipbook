/**
 * Build the scanned-page fixture the OCR tests and benchmark need.
 *
 * The repository's other fixtures are either text-layer PDFs or photographs with
 * almost no words, so neither can prove that the OCR path reads *words*. This
 * draws a paragraph to a canvas, embeds the raster in a one-page PDF with no text
 * layer, and writes it next to the benchmark. Running it twice produces the same
 * bytes, so the benchmark's numbers stay comparable.
 *
 *   ELECTRON_RUN_AS_NODE=1 ./node_modules/.bin/electron benchmarks/text/make-fixture.js
 */

const fs = require('node:fs');
const path = require('node:path');

const OUT_DIR = path.join(__dirname, '.fixtures');
const OUT = path.join(OUT_DIR, 'scanned-text.pdf');

const LINES = [
  'Retrieval augmented generation returns passages',
  'that support an answer, and the evidence engine',
  'refuses to quote a sentence it did not retrieve.',
  'The reader can select a word, a sentence or a whole',
  'paragraph, and the geometry of that selection is',
  'expressed in page space so a highlight survives',
  'zooming, scrolling and a change of display.',
  'A scanned page has no text layer at all, which is',
  'why the classifier reports it as a scan and why',
  'optical recognition runs only when it is asked for.'
];

function build() {
  const canvas = require('canvas');
  const { PDFDocument } = require('pdf-lib');

  const width = 1240;
  const height = 1754;
  const el = canvas.createCanvas(width, height);
  const ctx = el.getContext('2d');
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, width, height);
  ctx.fillStyle = '#101010';
  ctx.font = '34px Helvetica';
  const left = 110;
  let y = 150;
  for (const line of LINES) {
    ctx.fillText(line, left, y);
    y += 56;
  }
  // A rule under the paragraph, so the page is not mistaken for a blank scan by
  // any heuristic that looks at ink coverage.
  ctx.strokeStyle = '#202020';
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.moveTo(left, y + 20);
  ctx.lineTo(width - left, y + 20);
  ctx.stroke();

  const png = el.toBuffer('image/png');
  return PDFDocument.create()
    .then((doc) => doc.embedPng(png).then((image) => {
      const page = doc.addPage([612, 792]);
      page.drawImage(image, { x: 0, y: 0, width: 612, height: 792 });
      return doc.save();
    }))
    .then((bytes) => {
      fs.mkdirSync(OUT_DIR, { recursive: true });
      fs.writeFileSync(OUT, bytes);
      return { file: OUT, bytes: bytes.length };
    });
}

module.exports = { build, OUT };

if (require.main === module) {
  build()
    .then((out) => process.stdout.write(`wrote ${path.relative(process.cwd(), out.file)} (${out.bytes} bytes)\n`))
    .catch((err) => {
      process.stderr.write(`${err && err.stack ? err.stack : err}\n`);
      process.exitCode = 1;
    });
}