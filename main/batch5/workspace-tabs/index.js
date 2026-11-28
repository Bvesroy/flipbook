/* Batch 5 / Feature 41 — unlimited multi-PDF tab workspace.
   Uses the feature's own rich model/service/store; the shared batch5 core is
   not involved here. Additive only. */
'use strict';

const { createService } = require('./service');
const store = require('./store');

function migrate(db) {
  return store.migrate(db);
}

function create(ctx) {
  const db = ctx && ctx.db;
  const adapter = db && typeof db.prepare === 'function' ? store.createSqliteAdapter(db) : store.createMemoryAdapter();
  return createService(Object.assign({}, ctx || {}, { adapter }));
}

function registerIpc({ ipcMain, service, broadcast } = {}) {
  if (!ipcMain || typeof ipcMain.handle !== 'function') throw new Error('registerIpc needs ipcMain.handle');
  const emit = (op, payload) => {
    try { if (typeof broadcast === 'function') broadcast('batch5:workspace-tabs:' + op, payload || {}); } catch (_) {}
  };
  const wrap = (op, fn) => ipcMain.handle('batch5:workspace-tabs:' + op, (_event, payload) => {
    const result = fn(payload || {});
    if (result && typeof result.then === 'function') {
      return result.then((value) => { emit(op, value); return value; }, (err) => { emit(op, { error: err.message }); throw err; });
    }
    emit(op, result);
    return result;
  });
  const reads = ['list', 'state', 'listTabs', 'get', 'groupList', 'recent', 'snapshots', 'budget', 'workspace'];
  const edits = ['create', 'openAt', 'update', 'rename', 'setColor', 'pin', 'activate', 'reorder',
    'duplicate', 'setUnsaved', 'setStatus', 'close', 'closeGroup', 'closeAll', 'groupCreate',
    'groupUpdate', 'groupAssign', 'groupCollapse', 'groupDelete', 'reopen', 'suspend', 'resume',
    'setBudget', 'applyBudget', 'snapshot', 'restore', 'deleteSnapshot'];
  for (const op of reads) {
    if (typeof service[op] === 'function') ipcMain.handle('batch5:workspace-tabs:' + op, (_e, p) => service[op](p || {}));
  }
  for (const op of edits) {
    if (typeof service[op] === 'function') wrap(op, (p) => {
      // Single-argument mutators take an id as their first argument; the
      // renderer sends { id, ...patch } consistently, so unwrap it here.
      if (op === 'rename' || op === 'pin' || op === 'setColor' || op === 'activate' || op === 'reorder') {
        return service[op](p.id, p.value != null ? p.value : p.patch);
      }
      if (op === 'close' || op === 'closeGroup' || op === 'groupDelete' || op === 'deleteSnapshot') {
        return service[op](p.id, p);
      }
      return service[op](p);
    });
  }
  return true;
}

module.exports = { name: 'workspace-tabs', version: 1, migrate, createService: create, registerIpc };
