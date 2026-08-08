// main/annotations.js
const fs = require('node:fs');
const path = require('node:path');

function annotationsFilePath(bookId, dir) {
  return path.join(dir, `${bookId}.annotations.json`);
}

function unlinkIfExists(filePath) {
  try {
    fs.unlinkSync(filePath);
  } catch (err) {
    if (err.code !== 'ENOENT') throw err;
  }
}

function loadAnnotations(bookId, dir) {
  const filePath = annotationsFilePath(bookId, dir);
  let raw;
  try {
    raw = fs.readFileSync(filePath, 'utf8');
  } catch (err) {
    if (err.code === 'ENOENT') return [];
    throw err;
  }
  try {
    return JSON.parse(raw);
  } catch (err) {
    return [];
  }
}

function saveAnnotations(bookId, list, dir) {
  const filePath = annotationsFilePath(bookId, dir);
  const tmpPath = `${filePath}.tmp`;
  fs.writeFileSync(tmpPath, JSON.stringify(list, null, 2));
  fs.renameSync(tmpPath, filePath);
}

module.exports = { loadAnnotations, saveAnnotations };
