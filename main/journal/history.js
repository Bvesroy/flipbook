/* ============================================================================
   Journal version history store.

   Stores up to 30 deduplicated snapshots per journal under:
     <userData>/journals/history/<journalId>.json

   Writes are atomic (temp file + rename).
   ========================================================================== */

'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const schema = require('./schema');

const HISTORY_VERSION = 1;
const MAX_SNAPSHOTS = 30;

function sanitizeId(value, label) {
  const raw = String(value || '').trim();
  if (!raw || !/^[a-zA-Z0-9_-]+$/.test(raw)) {
    throw new Error(`invalid ${label}`);
  }
  return raw;
}

function docContentHash(doc) {
  const { updatedAt, lastOpenedAt, ...rest } = doc;
  return crypto.createHash('sha256').update(JSON.stringify(rest)).digest('hex');
}

function createJournalHistory({ dir, userData, fsModule = fs, now = () => new Date().toISOString() } = {}) {
  const baseDir = dir || (userData ? path.join(String(userData), 'journals', 'history') : '');
  if (!baseDir) throw new Error('createJournalHistory needs a directory');
  const root = path.resolve(String(baseDir));

  function ensureRoot() {
    fsModule.mkdirSync(root, { recursive: true });
    return root;
  }

  function historyFile(journalId) {
    const safeId = sanitizeId(journalId, 'journal id');
    const target = path.resolve(root, `${safeId}.json`);
    if (!target.startsWith(root + path.sep)) {
      throw new Error('invalid history path');
    }
    return { safeId, target };
  }

  function writeAtomicJson(target, data) {
    const tmp = `${target}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`;
    try {
      fsModule.writeFileSync(tmp, JSON.stringify(data, null, 2), 'utf8');
      fsModule.renameSync(tmp, target);
    } catch (err) {
      try {
        fsModule.unlinkSync(tmp);
      } catch (_) {
        /* best effort cleanup */
      }
      throw err;
    }
  }

  function loadHistory(journalId) {
    const { safeId, target } = historyFile(journalId);
    try {
      const raw = JSON.parse(fsModule.readFileSync(target, 'utf8'));
      if (raw && raw.version === HISTORY_VERSION && Array.isArray(raw.snapshots)) {
        return { safeId, target, data: raw };
      }
    } catch (_) {
      /* missing or corrupt history starts fresh */
    }
    return {
      safeId,
      target,
      data: { version: HISTORY_VERSION, journalId: safeId, snapshots: [] }
    };
  }

  function summarize(snap) {
    return {
      id: snap.id,
      createdAt: snap.createdAt,
      label: snap.label,
      pageCount: snap.pageCount
    };
  }

  function saveSnapshot(journalId, doc, label = '') {
    ensureRoot();
    const { safeId, target, data } = loadHistory(journalId);
    const normalized = schema.normalizeJournal({ ...(doc || {}), id: safeId }, { keepId: true });
    const cleanLabel = String(label || '').replace(/\s+/g, ' ').trim().slice(0, 120);
    const hash = docContentHash(normalized);

    // Deduplicate against the most recent snapshot when content is identical.
    if (data.snapshots.length > 0 && data.snapshots[0].hash === hash) {
      const latest = data.snapshots[0];
      if (cleanLabel && cleanLabel !== latest.label) {
        latest.label = cleanLabel;
        writeAtomicJson(target, data);
      }
      return summarize(latest);
    }

    const entry = {
      id: schema.newId('snap'),
      createdAt: now(),
      label: cleanLabel || 'Snapshot',
      pageCount: normalized.pageCount,
      hash,
      doc: normalized
    };

    data.snapshots = [entry, ...data.snapshots].slice(0, MAX_SNAPSHOTS);
    writeAtomicJson(target, data);
    return summarize(entry);
  }

  function listSnapshots(journalId) {
    try {
      const { data } = loadHistory(journalId);
      return data.snapshots.map(summarize);
    } catch (_) {
      return [];
    }
  }

  function getSnapshot(journalId, snapshotId) {
    const snapId = String(snapshotId || '').trim();
    if (!snapId) return null;
    try {
      const { data } = loadHistory(journalId);
      const found = data.snapshots.find((entry) => entry.id === snapId);
      if (!found || !found.doc) return null;
      return schema.normalizeJournal(found.doc, { keepId: true });
    } catch (_) {
      return null;
    }
  }

  function deleteJournalHistory(journalId) {
    let target;
    try {
      ({ target } = historyFile(journalId));
    } catch (_) {
      return false;
    }
    try {
      fsModule.unlinkSync(target);
      return true;
    } catch (_) {
      return false;
    }
  }

  return {
    dir: root,
    MAX_SNAPSHOTS,
    saveSnapshot,
    listSnapshots,
    getSnapshot,
    deleteJournalHistory
  };
}

module.exports = { createJournalHistory, MAX_SNAPSHOTS };
