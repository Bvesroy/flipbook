/* ============================================================================
   Workspace persistence for the tab system.

   The renderer owns the model; this module only guarantees that whatever it
   hands over survives a crash. Two properties matter and everything here
   exists to provide them:

   1. A write is atomic. The file is written to a sibling temp file, flushed,
      then renamed over the previous copy. A crash mid-write therefore leaves
      either the old workspace or the new one, never half of either.
   2. The previous good copy is kept. If the primary file is ever truncated or
      replaced by something unparseable, load() falls back to the rotated copy
      instead of deciding the user has no workspace.

   Writes are driven by the renderer, which debounces them; nothing here keeps
   a timer, so the disk is touched once per real change and never on a tick.
   ========================================================================== */
const fs = require('node:fs');
const path = require('node:path');

const PRIMARY = 'workspace.json';
const PREVIOUS = 'workspace.prev.json';
const SNAPSHOT_DIR = 'workspace-snapshots';
const MAX_BYTES = 8 * 1024 * 1024;

/**
 * Reject anything that is not the shape the renderer promised.
 *
 * Two shapes are legitimate: a single flat tab workspace, and the multi-space
 * document whose workspaces each carry their own tab state. Accepting both
 * means the store never has to know which layer wrote the file.
 */
function isWorkspace(value) {
  if (!value || typeof value !== 'object') return false;
  if (Array.isArray(value.workspaces)) {
    return value.workspaces.every((ws) => ws && typeof ws === 'object' && isWorkspace(ws.tabState));
  }
  if (!Array.isArray(value.tabs)) return false;
  if (!value.tabs.every((tab) => tab && typeof tab === 'object')) return false;
  if (value.groups != null && (!Array.isArray(value.groups) || !value.groups.every((group) => group && typeof group === 'object'))) return false;
  return true;
}

function readJson(file) {
  try {
    const stat = fs.statSync(file);
    if (!stat.isFile() || stat.size === 0 || stat.size > MAX_BYTES) return null;
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (_) {
    return null;
  }
}

function writeAtomicSync(file, text) {
  const dir = path.dirname(file);
  fs.mkdirSync(dir, { recursive: true });
  const tmp = path.join(dir, `.${path.basename(file)}.${process.pid}.${Date.now()}.tmp`);
  const fd = fs.openSync(tmp, 'w', 0o600);
  try {
    fs.writeFileSync(fd, text, 'utf8');
    // The rename is only durable once the bytes are; flush before replacing a
    // file the next launch depends on.
    try {
      fs.fsyncSync(fd);
    } catch (_) {
      /* fsync is best-effort on some filesystems */
    }
  } finally {
    fs.closeSync(fd);
  }
  fs.renameSync(tmp, file);
}

/**
 * A workspace store rooted at `dir`. Exported as a factory so the behaviour
 * above can be tested against a throwaway directory, and so the IPC layer is
 * the only part that needs Electron.
 */
function createWorkspaceStore({ dir }) {
  if (!dir) throw new Error('workspace store needs a directory');

  const primaryPath = path.join(dir, PRIMARY);
  const previousPath = path.join(dir, PREVIOUS);

  function load() {
    const primary = readJson(primaryPath);
    if (isWorkspace(primary)) return primary;
    const previous = readJson(previousPath);
    if (isWorkspace(previous)) {
      return { ...previous, recoveredFromBackup: true };
    }
    if (fs.existsSync(primaryPath) || fs.existsSync(previousPath)) return { loadFailed: true };
    return null;
  }

  function save(payload) {
    if (!isWorkspace(payload)) {
      throw new Error('refusing to save a workspace without a tabs array');
    }
    const text = JSON.stringify(payload);
    if (Buffer.byteLength(text, 'utf8') > MAX_BYTES) {
      throw new Error('workspace is larger than the 8 MB session budget');
    }
    // Rotate the current file to the backup slot first, so an unreadable new
    // write still leaves something to open.
    const current = readJson(primaryPath);
    if (isWorkspace(current)) {
      try {
        writeAtomicSync(previousPath, JSON.stringify(current));
      } catch (_) {
        /* backup rotation is best-effort: never block the primary write */
      }
    }
    writeAtomicSync(primaryPath, text);
    return { path: primaryPath, bytes: Buffer.byteLength(text, 'utf8'), savedAt: payload.savedAt || null };
  }

  function snapshot(payload, label) {
    if (!isWorkspace(payload)) throw new Error('refusing to snapshot a workspace without a tabs array');
    const safe = String(label || 'workspace')
      .replace(/[^a-z0-9_-]+/gi, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 48) || 'workspace';
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    const target = path.join(dir, SNAPSHOT_DIR, `${stamp}-${safe}.json`);
    writeAtomicSync(target, JSON.stringify(payload));
    return { path: target };
  }

  function listSnapshots() {
    const folder = path.join(dir, SNAPSHOT_DIR);
    try {
      return fs
        .readdirSync(folder)
        .filter((name) => name.endsWith('.json'))
        .sort()
        .reverse()
        .map((name) => {
          const full = path.join(folder, name);
          const stat = fs.statSync(full);
          return { name, path: full, savedAt: stat.mtime.toISOString(), bytes: stat.size };
        });
    } catch (_) {
      return [];
    }
  }

  function clear() {
    for (const file of [primaryPath, previousPath]) {
      try {
        fs.unlinkSync(file);
      } catch (_) {
        /* already gone */
      }
    }
  }

  return { dir, primaryPath, previousPath, load, save, snapshot, listSnapshots, clear };
}

/** Wire the store to IPC. Called once from registerIpc(). */
function registerSessionIpc(ctx = {}) {
  const { ipcMain, app } = require('electron');
  const store = ctx.store || createWorkspaceStore({ dir: app.getPath('userData') });

  ipcMain.handle('session:load', () => store.load());
  ipcMain.handle('session:save', (_e, payload) => store.save(payload));
  ipcMain.handle('session:snapshot', (_e, payload, label) => store.snapshot(payload, label));
  ipcMain.handle('session:snapshots', () => store.listSnapshots());
  ipcMain.handle('session:clear', () => {
    store.clear();
    return true;
  });
  ipcMain.handle('session:path', () => store.primaryPath);
  // Synchronous variant used from `pagehide`: an invoke() started while the
  // window is going away is not guaranteed to finish, and losing the last
  // workspace is exactly the failure this subsystem exists to prevent.
  ipcMain.on('session:saveSync', (event, payload) => {
    let result = { ok: false };
    try {
      const info = store.save(payload);
      result = { ok: true, ...info };
    } catch (err) {
      result = { ok: false, error: err.message };
    }
    event.returnValue = result;
  });

  return store;
}

module.exports = { createWorkspaceStore, registerSessionIpc, isWorkspace, PRIMARY, PREVIOUS };