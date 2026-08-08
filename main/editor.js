const fs = require('node:fs');
const { PDFDocument, degrees } = require('pdf-lib');

function unlinkIfExists(filePath) {
  if (!filePath) return;
  try {
    fs.unlinkSync(filePath);
  } catch (err) {
    if (err.code !== 'ENOENT') throw err;
  }
}

async function writeAtomic(targetPath, saveFn) {
  const tmpPath = `${targetPath}.tmp`;
  try {
    await saveFn(tmpPath);
    fs.renameSync(tmpPath, targetPath);
  } catch (err) {
    unlinkIfExists(tmpPath);
    throw err;
  }
}

async function readDoc(src) {
  return PDFDocument.load(fs.readFileSync(src));
}

async function copyPagesTo(dest, srcDoc, indices) {
  const pages = await dest.copyPages(srcDoc, indices);
  for (const page of pages) dest.addPage(page);
}

async function rotatePdf(src, pages, deg) {
  const doc = await readDoc(src);
  for (const i of pages) doc.getPage(i).setRotation(degrees(deg));
  await writeAtomic(src, async (tmp) => fs.writeFileSync(tmp, await doc.save()));
  return { pageCount: doc.getPageCount() };
}

async function deletePdfPages(src, pages) {
  const doc = await readDoc(src);
  for (const i of [...pages].sort((a, b) => b - a)) doc.removePage(i);
  await writeAtomic(src, async (tmp) => fs.writeFileSync(tmp, await doc.save()));
  return { pageCount: doc.getPageCount() };
}

async function reorderPdf(src, newOrder) {
  const srcDoc = await readDoc(src);
  const dest = await PDFDocument.create();
  await copyPagesTo(dest, srcDoc, newOrder);
  await writeAtomic(src, async (tmp) => fs.writeFileSync(tmp, await dest.save()));
  return { pageCount: dest.getPageCount() };
}

async function extractPdf(src, pages, outPath) {
  const srcDoc = await readDoc(src);
  const dest = await PDFDocument.create();
  await copyPagesTo(dest, srcDoc, pages);
  await writeAtomic(outPath, async (tmp) => fs.writeFileSync(tmp, await dest.save()));
  return { pageCount: dest.getPageCount() };
}

async function mergePdfs(srcs, outPath) {
  const dest = await PDFDocument.create();
  for (const src of srcs) {
    const srcDoc = await readDoc(src);
    await copyPagesTo(dest, srcDoc, srcDoc.getPageIndices());
  }
  await writeAtomic(outPath, async (tmp) => fs.writeFileSync(tmp, await dest.save()));
  return { pageCount: dest.getPageCount() };
}

module.exports = { rotatePdf, deletePdfPages, reorderPdf, extractPdf, mergePdfs };
