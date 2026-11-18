// Synthetic PDF fixtures for the cloud-streaming benchmarks.
//
// Written by hand rather than with pdf-lib so the *byte layout* is under our
// control: a real cloud corpus mixes linearised files (page 1 near the front)
// with the far more common non-linearised files (xref at the tail, page tree at
// the tail). Both shapes exercise different fetch orders in the reader, and the
// benchmark is meaningless without both.
//
// Nothing here is a "fake" PDF: each fixture is a well-formed PDF 1.7 with a
// catalog, page tree, font, per-page content streams, a classic cross-reference
// table and a trailer.

const PAGE_TEXT = (n) => `q BT /F1 14 Tf 72 720 Td (Benchmark page ${n}) Tj ET Q\n`;

/** Printable filler that is cheap to generate and impossible to compress. */
function filler(length, seed = 1) {
  const alphabet = 'abcdefghijklmnopqrstuvwxyz0123456789';
  let x = seed >>> 0 || 1;
  let out = '%';
  for (let i = 0; i < length; i++) {
    // xorshift32 keeps this deterministic across runs.
    x ^= x << 13; x >>>= 0;
    x ^= x >> 17;
    x ^= x << 5; x >>>= 0;
    out += alphabet[x % alphabet.length];
  }
  return out + '\n';
}

/**
 * Build a non-linearised PDF: page objects in page order, xref at the tail.
 *
 * @param {{pages?: number, contentBytes?: number, title?: string}} opts
 * @returns {Buffer}
 */
function buildPlainPdf({ pages = 8, contentBytes = 200, title = 'Benchmark' } = {}) {
  const objects = new Map();
  objects.set(1, '<< /Type /Catalog /Pages 2 0 R >>');
  const kids = [];
  for (let i = 1; i <= pages; i++) kids.push(`${4 + (i - 1) * 2} 0 R`);
  objects.set(2, `<< /Type /Pages /Kids [${kids.join(' ')}] /Count ${pages} >>`);
  objects.set(3, '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>');

  for (let i = 1; i <= pages; i++) {
    const pageObj = 4 + (i - 1) * 2;
    const contentObj = pageObj + 1;
    objects.set(pageObj,
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] ` +
      `/Resources << /Font << /F1 3 0 R >> >> /Contents ${contentObj} 0 R >>`);
    const stream = PAGE_TEXT(i) + filler(contentBytes, i);
    objects.set(contentObj, `<< /Length ${Buffer.byteLength(stream, 'latin1')} >>\nstream\n${stream}endstream`);
  }

  return assemblePdf(objects, { rootObj: 1, title, order: [...objects.keys()] });
}

/**
 * Build a linearised PDF: a linearisation parameter dictionary first, a
 * first-page cross-reference section right behind it, the first page's objects
 * before the rest, and the main cross-reference at the tail.
 *
 * The layout is what makes a progressive read cheap: a reader that understands
 * the hint can render page 1 after one small head fetch instead of a head fetch
 * plus a tail fetch plus a page-tree fetch.
 */
function buildLinearizedPdf({ pages = 8, contentBytes = 200, title = 'Benchmark linearised' } = {}) {
  const pageObj = (i) => 5 + (i - 1) * 2;
  const contentObj = (i) => pageObj(i) + 1;

  const offsets = new Map();

  const header = '%PDF-1.7\n%\xe2\xe3\xcf\xd3\n';
  let position = Buffer.byteLength(header, 'latin1');

  // Fixed-width numeric placeholders so patching does not shift later offsets.
  const W = 10;
  const pad = (n) => String(n).padStart(W, '0');
  const linDict = () =>
    `1 0 obj\n<< /Linearized 1 /L ${pad(0)} /H [${pad(0)} ${pad(0)}] /O ${pageObj(1)} ` +
    `/E ${pad(0)} /N ${pages} /T ${pad(0)} /P 0 >>\nendobj\n`;

  const headText = linDict();
  const headLen = Buffer.byteLength(headText, 'latin1');
  const linOffset = position;
  offsets.set(1, linOffset);
  position += headLen;

  // Objects and their serialised bytes. Page 1 comes first.
  const objects = new Map();
  objects.set(2, '<< /Type /Catalog /Pages 3 0 R >>');
  const kids = [];
  for (let i = 1; i <= pages; i++) kids.push(`${pageObj(i)} 0 R`);
  objects.set(3, `<< /Type /Pages /Kids [${kids.join(' ')}] /Count ${pages} >>`);
  objects.set(4, '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>');
  for (let i = 1; i <= pages; i++) {
    objects.set(pageObj(i),
      `<< /Type /Page /Parent 3 0 R /MediaBox [0 0 612 792] ` +
      `/Resources << /Font << /F1 4 0 R >> >> /Contents ${contentObj(i)} 0 R >>`);
    const stream = PAGE_TEXT(i) + filler(contentBytes, i);
    objects.set(contentObj(i), `<< /Length ${Buffer.byteLength(stream, 'latin1')} >>\nstream\n${stream}endstream`);
  }

  const emit = (num) => {
    const text = `${num} 0 obj\n${objects.get(num)}\nendobj\n`;
    offsets.set(num, position);
    position += Buffer.byteLength(text, 'latin1');
    return text;
  };

  const parts = [header, headText];

  const totalObjects = 1 + objects.size;

  const buildXref = (entries) => {
    let text = '';
    const nums = [...entries.keys()].sort((a, b) => a - b);
    // Classic xref subsections must be contiguous; emit one subsection per run.
    let i = 0;
    while (i < nums.length) {
      let j = i;
      while (j + 1 < nums.length && nums[j + 1] === nums[j] + 1) j++;
      text += `${nums[i]} ${j - i + 1}\n`;
      for (let k = i; k <= j; k++) {
        text += `${String(entries.get(nums[k])).padStart(10, '0')} 00000 n \n`;
      }
      i = j + 1;
    }
    return text;
  };

  // The first-page cross-reference sits immediately behind the linearisation
  // dictionary: that is the section a linearisation-aware reader jumps to. All
  // entry lines are fixed width, so its size is known before any offset is.
  const frontXrefWith = (entries) =>
    `xref\n${buildXref(entries)}trailer\n<< /Size ${totalObjects + 1} /Root 2 0 R /Info ${totalObjects} 0 R >>\n`;
  const dummyEntries = new Map();
  for (const num of [1, ...objects.keys(), totalObjects]) dummyEntries.set(num, 0);
  const frontXrefLength = Buffer.byteLength(frontXrefWith(dummyEntries), 'latin1');
  const frontXrefOffset = position;
  position += frontXrefLength;

  // First-page section: the objects page 1 needs, and nothing else.
  parts.push(null); // placeholder slot for the front xref
  parts.push(emit(pageObj(1)), emit(contentObj(1)));
  const endFirst = position;

  // Everything else, then the main cross-reference.
  parts.push(emit(2), emit(3), emit(4));
  for (let i = 2; i <= pages; i++) {
    parts.push(emit(pageObj(i)), emit(contentObj(i)));
  }

  const infoText = `${totalObjects} 0 obj\n<< /Title (${title}) /Producer (Flipbook bench fixtures) >>\nendobj\n`;
  offsets.set(totalObjects, position);
  parts.push(infoText);
  position += Buffer.byteLength(infoText, 'latin1');

  const frontXref = frontXrefWith(offsets);
  if (Buffer.byteLength(frontXref, 'latin1') !== frontXrefLength) {
    throw new Error('first-page xref changed length while laying out the file');
  }
  parts[2] = frontXref;

  const mainXref = frontXrefWith(offsets);
  const mainXrefOffset = position;
  parts.push(mainXref);
  position += Buffer.byteLength(mainXref, 'latin1');

  const tail = `startxref\n${mainXrefOffset}\n%%EOF\n`;
  parts.push(tail);
  position += Buffer.byteLength(tail, 'latin1');

  const totalLength = position;

  // Patch the placeholder numbers in the linearisation dictionary.
  const patchedHead = headText
    .replace(`/L ${pad(0)}`, `/L ${pad(totalLength)}`)
    .replace(`/H [${pad(0)} ${pad(0)}]`, `/H [${pad(frontXrefOffset)} ${pad(frontXref.length)}]`)
    .replace(`/E ${pad(0)}`, `/E ${pad(endFirst)}`)
    .replace(`/T ${pad(0)}`, `/T ${pad(mainXrefOffset)}`);

  if (Buffer.byteLength(patchedHead, 'latin1') !== headLen) {
    throw new Error('linearisation dictionary patch changed its length');
  }

  const out = parts.join('');
  if (Buffer.byteLength(out, 'latin1') !== totalLength) {
    throw new Error(`linearised fixture length mismatch: ${Buffer.byteLength(out, 'latin1')} vs ${totalLength}`);
  }
  return Buffer.from(out.replace(headText, patchedHead), 'latin1');
}

/** Serialise an object map into a plain PDF with a classic xref table. */
function assemblePdf(objects, { rootObj = 1, title = 'Benchmark', order = [] } = {}) {
  const parts = ['%PDF-1.7\n%\xe2\xe3\xcf\xd3\n'];
  let position = Buffer.byteLength(parts[0], 'latin1');
  const offsets = new Map();

  for (const num of order) {
    const text = `${num} 0 obj\n${objects.get(num)}\nendobj\n`;
    offsets.set(num, position);
    position += Buffer.byteLength(text, 'latin1');
    parts.push(text);
  }

  const size = Math.max(...order) + 1;
  let xref = 'xref\n0 ' + size + '\n0000000000 65535 f \n';
  for (let i = 1; i < size; i++) {
    xref += `${String(offsets.get(i) || 0).padStart(10, '0')} 00000 n \n`;
  }
  const xrefOffset = position;
  parts.push(xref);
  parts.push(`trailer\n<< /Size ${size} /Root ${rootObj} 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`);
  return Buffer.from(parts.join(''), 'latin1');
}

module.exports = { buildPlainPdf, buildLinearizedPdf, filler };
