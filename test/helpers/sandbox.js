// test/helpers/sandbox.js
// Give a UI test its own userData directory.
//
// These tests open documents, create workspaces and write notes. Pointed at the
// real userData they leave that state behind on the machine that ran the suite:
// the overview grows duplicate "Scratch" workspaces and the library database
// picks up synthetic page text. Copying the database and the saved session into
// a temp directory keeps the test realistic (it still opens a real book) while
// leaving the operator's workspace untouched.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

/** Copy what a test needs to see a normal library: the db and the session. */
function useSandboxUserData(app, { name = 'flipbook-spaces' } = {}) {
  const source = path.join(app.getPath('appData'), 'flipbook');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `${name}-`));

  for (const file of ['flipbook.db', 'flipbook.db-wal', 'flipbook.db-shm', 'workspace.json']) {
    const from = path.join(source, file);
    if (!fs.existsSync(from)) continue;
    try {
      fs.copyFileSync(from, path.join(dir, file));
    } catch (_) {
      // A missing copy only costs the test some set-up state, not correctness.
    }
  }

  app.setPath('userData', dir);
  return dir;
}

module.exports = { useSandboxUserData };
