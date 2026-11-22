// main/annotations.js
//
// Storage for a book's annotations and for its layer state.
//
// Two files per book, both written atomically:
//
//   <id>.annotations.json  the objects (array, backwards compatible with the
//                          pre-CAP sidecar that only held highlight rects)
//   <id>.layers.json       visibility/lock/stack order, one object
//
// The previous version of each file is kept as `.bak` and is read when the
// primary file is missing or unparseable. That is the recovery path for an
// unexpected termination during a write: the rename is atomic, so either the
// old file or the new one exists, and the backup covers the corrupt case a
// partial flush could produce.
const fs = require('node:fs');
const path = require('node:path');

function annotationsFilePath(bookId, dir) {
  return path.join(dir, `${bookId}.annotations.json`);
}

function layersFilePath(bookId, dir) {
  return path.join(dir, `${bookId}.layers.json`);
}

function unlinkIfExists(filePath) {
  try {
    fs.unlinkSync(filePath);
  } catch (err) {
    if (err.code !== 'ENOENT') throw err;
  }
}

/**
 * A sidecar bigger than this is not a sidecar any more. Refusing to parse it
 * keeps a runaway or hostile file from being pulled into the main process.
 */
const MAX_SIDECAR_BYTES = 32 * 1024 * 1024;

/** Temp files are `<file>.tmp.<pid>-<n>`; the `.tmp` marker stays a prefix. */
const TMP_MARKER = '.tmp';
let tmpCounter = 0;

function nextTmpPath(filePath) {
  tmpCounter += 1;
  return `${filePath}${TMP_MARKER}.${process.pid}-${tmpCounter}`;
}

/** Best effort: some platforms refuse to fsync a directory handle. */
function fsyncDir(dirPath) {
  let fd = null;
  try {
    fd = fs.openSync(dirPath, 'r');
    fs.fsyncSync(fd);
  } catch (_) {
    /* not supported here, the rename durability is unchanged */
  } finally {
    if (fd !== null) {
      try {
        fs.closeSync(fd);
      } catch (_) {
        /* ignore */
      }
    }
  }
}

/**
 * Write JSON to `filePath` via a temporary file, keeping the previous content
 * as `<filePath>.bak`. A reader therefore always sees a complete document.
 *
 * The temp name is unique per write (pid + counter) so two writers targeting
 * the same file can never share a scratch file, and the temp file is unlinked
 * on any throw: a crash mid-write cannot leave a readable partial document.
 */
function writeJsonAtomic(filePath, value) {
  const bakPath = `${filePath}.bak`;
  const tmpPath = nextTmpPath(filePath);
  const payload = JSON.stringify(value, null, 2);
  // A first save in a fresh or restored profile must not fail because the
  // books directory has not been created yet: annotations are user work.
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  let fd = null;
  try {
    fd = fs.openSync(tmpPath, 'w');
    fs.writeFileSync(fd, payload);
    fs.fsyncSync(fd);
    fs.closeSync(fd);
    fd = null;
    if (fs.existsSync(filePath)) {
      // Rename the old file out of the way; a crash here leaves `.bak` readable
      // and the loader prefers the primary, then falls back to this.
      try {
        fs.renameSync(filePath, bakPath);
      } catch (_) {
        /* a missing primary is fine */
      }
    }
    fs.renameSync(tmpPath, filePath);
    fsyncDir(path.dirname(filePath));
  } catch (err) {
    if (fd !== null) {
      try {
        fs.closeSync(fd);
      } catch (_) {
        /* ignore */
      }
    }
    unlinkIfExists(tmpPath);
    throw err;
  }
}

/**
 * Reads the primary file, then its backup. A file above MAX_SIDECAR_BYTES is
 * skipped without being read. An unparseable file is reported as missing and
 * is left on disk untouched.
 */
function readJsonWithRecovery(filePath) {
  const candidates = [filePath, `${filePath}.bak`];
  for (const candidate of candidates) {
    let raw;
    try {
      const stat = fs.statSync(candidate);
      if (!stat.isFile()) continue;
      if (stat.size > MAX_SIDECAR_BYTES) {
        console.warn(`[annotations] ${candidate} is ${stat.size} bytes, not reading it`);
        continue;
      }
      raw = fs.readFileSync(candidate, 'utf8');
    } catch (err) {
      if (err.code === 'ENOENT') continue;
      throw err;
    }
    if (!raw.trim()) continue;
    try {
      return { value: JSON.parse(raw), recovered: candidate !== filePath };
    } catch (err) {
      // Corrupt: the file stays exactly as it is, and the backup gets a turn.
      console.warn(`[annotations] ${candidate} is not valid JSON`);
    }
  }
  return { value: null, recovered: false };
}

/**
 * Write serialisation, keyed by resolved file path. Two writes to one file
 * queue behind each other so their renames cannot interleave; different files
 * use different keys and proceed in parallel. Internal only: the exported
 * writers stay synchronous.
 */
const writeQueues = new Map();

function enqueueWrite(filePath, task) {
  const key = path.resolve(filePath);
  const previous = writeQueues.get(key) || Promise.resolve();
  // Run after the predecessor settles either way: one failed write must not
  // wedge the queue for the next one.
  const run = previous.then(task, task);
  const tail = run.then(
    () => {},
    () => {}
  );
  writeQueues.set(key, tail);
  const release = () => {
    if (writeQueues.get(key) === tail) writeQueues.delete(key);
  };
  tail.then(release, release);
  return run;
}

function writeJsonAtomicAsync(filePath, value) {
  return enqueueWrite(filePath, () => writeJsonAtomic(filePath, value));
}

const LAYER_IDS_FOR_SAVE = ['ink', 'shape', 'connector', 'note', 'text', 'ai'];

/**
 * A book id becomes a file name, so it is reduced to a safe token first. A
 * folder-opened book can carry anything at all in that field.
 */
function safeBookId(bookId) {
  const raw = String(bookId == null ? '' : bookId).trim();
  const token = raw
    .replace(/[^A-Za-z0-9._-]/g, '_')
    .replace(/^\.+/, '')
    .slice(0, 128);
  if (!token || token === '.' || token === '..') throw new Error('invalid bookId');
  return token;
}

function loadAnnotations(bookId, dir) {
  const { value, recovered } = readJsonWithRecovery(annotationsFilePath(safeBookId(bookId), dir));
  if (recovered) {
    // Keep a permanent note of the recovery so a report can see it happened.
    console.warn(`[annotations] recovered ${bookId} from backup`);
  }
  if (Array.isArray(value)) return value;
  // An envelope written by a newer renderer still has to load as a plain list
  // for every existing caller.
  if (value && typeof value === 'object' && Array.isArray(value.annotations)) return value.annotations;
  return [];
}

/**
 * Accepts either a bare array (the original sidecar shape) or the envelope
 * `{ schemaVersion, documentId, annotations, layers }` written by the CAP
 * bridge. Layer state, when present, goes to its own file.
 */
function saveAnnotations(bookId, list, dir) {
  const id = safeBookId(bookId);
  const { annotations, layers } = splitSavePayload(list);
  writeJsonAtomic(annotationsFilePath(id, dir), annotations);
  persistLayerState(id, layers, dir);
}

/** Same work as `saveAnnotations`, on the serialised (async) write path. */
function saveAnnotationsAsync(bookId, list, dir) {
  const id = safeBookId(bookId);
  const { annotations, layers } = splitSavePayload(list);
  return writeJsonAtomicAsync(annotationsFilePath(id, dir), annotations).then(() =>
    persistLayerState(id, layers, dir)
  );
}

function splitSavePayload(list) {
  if (Array.isArray(list)) return { annotations: list, layers: null };
  if (list && typeof list === 'object') {
    return {
      annotations: Array.isArray(list.annotations) ? list.annotations : [],
      layers: list.layers || null
    };
  }
  return { annotations: [], layers: null };
}

function persistLayerState(id, layers, dir) {
  if (!layers || typeof layers !== 'object') return;
  const order = LAYER_IDS_FOR_SAVE.slice();
  const state = {};
  for (const layerId of LAYER_IDS_FOR_SAVE) {
    const src = layers[layerId] || {};
    state[layerId] = { visible: src.visible !== false, locked: src.locked === true };
  }
  try {
    saveLayerState(id, { version: 1, order, layers: state }, dir);
  } catch (err) {
    console.warn('[annotations] layer state not saved:', err && err.message);
  }
}

const LAYER_IDS = ['ink', 'shape', 'connector', 'note', 'text', 'ai'];

function normaliseLayerState(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const order = Array.isArray(raw.order) ? raw.order.filter((id) => LAYER_IDS.includes(id)) : [];
  for (const id of LAYER_IDS) if (!order.includes(id)) order.push(id);
  const layers = {};
  for (const id of LAYER_IDS) {
    const src = (raw.layers && raw.layers[id]) || {};
    layers[id] = { visible: src.visible !== false, locked: src.locked === true };
  }
  return { version: 1, order, layers };
}

function loadLayerState(bookId, dir) {
  const { value } = readJsonWithRecovery(layersFilePath(safeBookId(bookId), dir));
  return normaliseLayerState(value);
}

function saveLayerState(bookId, state, dir) {
  const normalised = normaliseLayerState(state);
  if (!normalised) return;
  writeJsonAtomic(layersFilePath(safeBookId(bookId), dir), normalised);
}

function saveLayerStateAsync(bookId, state, dir) {
  const normalised = normaliseLayerState(state);
  if (!normalised) return Promise.resolve();
  return writeJsonAtomicAsync(layersFilePath(safeBookId(bookId), dir), normalised);
}

/** Drops leftovers from an interrupted write, which used a unique temp name. */
function removeStrayTemps(filePath) {
  const directory = path.dirname(filePath);
  const prefix = `${path.basename(filePath)}${TMP_MARKER}`;
  let names;
  try {
    names = fs.readdirSync(directory);
  } catch (err) {
    if (err.code === 'ENOENT') return;
    throw err;
  }
  for (const name of names) {
    if (name.startsWith(prefix)) unlinkIfExists(path.join(directory, name));
  }
}

/** Remove both files and both backups when a book leaves the library. */
function removeAnnotationFiles(bookId, dir) {
  const id = safeBookId(bookId);
  for (const filePath of [annotationsFilePath(id, dir), layersFilePath(id, dir)]) {
    unlinkIfExists(filePath);
    unlinkIfExists(`${filePath}.bak`);
    removeStrayTemps(filePath);
  }
}

module.exports = {
  annotationsFilePath,
  layersFilePath,
  loadAnnotations,
  saveAnnotations,
  loadLayerState,
  saveLayerState,
  removeAnnotationFiles,
  normaliseLayerState,
  writeJsonAtomic,
  // Extra internals, used by tests and by callers that want the serialised
  // async write path. No existing export changed shape.
  saveAnnotationsAsync,
  saveLayerStateAsync,
  writeJsonAtomicAsync,
  enqueueWrite,
  MAX_SIDECAR_BYTES
};
