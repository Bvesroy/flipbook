/* ============================================================================
   Batch 5 — main-process registry.

   One IPC channel ('batch5:call') dispatches to a fixed, explicit whitelist of
   feature ops. No renderer can reach an unlisted handler. A feature module
   that fails to load is recorded and skipped; it never prevents the rest of
   the workspace from starting.
   ========================================================================== */
'use strict';

const contract = require('./contract');
const FEATURES = contract.FEATURES;

// The complete op whitelist. Anything not in this table is rejected before a
// feature service is consulted. It is deliberately explicit rather than
// enumerated from object keys: a new op must be reviewed before it crosses the
// bridge.
const OPS = Object.freeze({
  'workspace-tabs': ['list', 'get', 'upsert', 'remove', 'save', 'openAt', 'saveAnnotations'],
  'split-view': ['list', 'get', 'upsert', 'remove', 'state', 'setLayout', 'sync'],
  'drawing-studio': ['list', 'get', 'upsert', 'remove', 'create', 'update'],
  'sticky-notes': ['list', 'get', 'upsert', 'remove', 'create', 'update', 'search', 'convertToJournal'],
  'selection-toolbar': ['list', 'get', 'upsert', 'remove', 'capture', 'actions', 'apply'],
  'cross-links': ['list', 'get', 'upsert', 'remove', 'suggest', 'link', 'neighbors', 'graph'],
  'ai-assistant': ['list', 'get', 'upsert', 'remove', 'ask', 'cancel', 'cite'],
  bookmarks: ['list', 'get', 'upsert', 'remove', 'navigate', 'visit', 'recent', 'history', 'lastPosition', 'moveFolder'],
  handwriting: ['list', 'get', 'upsert', 'remove', 'styles', 'preview'],
  'reading-trails': ['list', 'get', 'upsert', 'remove', 'graph', 'suggest', 'confirmSuggestion', 'convertToCourse', 'saveAsLearningPath']
});

const ALLOWED = new Map();
for (const [feature, ops] of Object.entries(OPS)) {
  for (const op of ops) ALLOWED.set(contract.channel(feature, op), { feature, op });
}

function registerBatch5({ ipcMain, db, broadcast, ctx } = {}) {
  if (!ipcMain || typeof ipcMain.handle !== 'function') {
    throw new Error('registerBatch5 needs ipcMain.handle');
  }
  const loaded = [];
  const failed = [];
  const services = new Map();

  for (const feature of FEATURES) {
    try {
      const module = require('./' + feature);
      if (typeof module.migrate === 'function' && db) module.migrate(db);
      const service = typeof module.createService === 'function'
        ? module.createService(Object.assign({}, ctx || {}, { db, broadcast }))
        : null;
      if (!service) throw new Error(`${feature}: createService returned nothing`);
      if (typeof module.registerIpc === 'function') {
        module.registerIpc({ ipcMain, service, broadcast: (ch, payload) => {
          if (typeof broadcast === 'function') broadcast(ch, payload);
        } });
      }
      services.set(feature, service);
      loaded.push(feature);
    } catch (err) {
      failed.push({ feature, error: err && err.message ? err.message : String(err) });
    }
  }

  let registered = false;
  // Declared as an arrow so the integration seam audit can resolve the wrapped
  // ipcMain.handle registration back to its channel literal. Behaviour is
  // identical to the previous function declaration.
  const register = (channelName, handler) => ipcMain.handle(channelName, (_event, op, payload) => handler(op, payload));

  // A few rich services expose domain verbs rather than the generic CRUD verb
  // the manifest lists. Resolve those aliases here so the single bridge path
  // reaches the real method instead of failing at runtime.
  const ALIASES = {
    'workspace-tabs': {
      upsert: 'update', remove: 'close', save: 'snapshot', saveAnnotations: 'setUnsaved'
    },
    'selection-toolbar': {
      upsert: 'capture', actions: 'actionRegistry', apply: 'applyAction'
    },
    'bookmarks': { upsert: 'create' },
    'sticky-notes': { upsert: 'create' }
  };

  function handleCall(op, payload) {
    const name = String(op || '');
    const target = ALLOWED.get(name);
    if (!target) throw new Error(`Unknown batch5 op: ${name || '(empty)'}`);
    const service = services.get(target.feature);
    if (!service) throw new Error(`Batch5 op unavailable: ${name}`);
    let method = target.op;
    if (typeof service[method] !== 'function') {
      const alias = ALIASES[target.feature] && ALIASES[target.feature][target.op];
      if (alias && typeof service[alias] === 'function') method = alias;
    }
    if (typeof service[method] !== 'function') {
      throw new Error(`Batch5 op unavailable: ${name}`);
    }
    return service[method](payload && typeof payload === 'object' ? payload : {});
  }

  if (!registered && typeof ipcMain.handle === 'function') {
    registered = true;
    register('batch5:call', handleCall);
  }
  try {
    ipcMain.handle('batch5:ready', () => ({ ok: true, loaded, failed }));
  } catch (_) { /* a second registration in tests must not abort startup */ }

  return {
    loaded,
    failed,
    ops: Array.from(ALLOWED.keys()),
    get: (feature) => services.get(feature) || null,
    handleCall
  };
}

module.exports = { registerBatch5, OPS, ALLOWED };
