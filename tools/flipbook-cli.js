#!/usr/bin/env node
/**
 * tools/flipbook-cli.js
 *
 * The entry point behind `bin/flipbook`.
 *
 * Two runtimes are possible and the shim picks one:
 *
 *   node          — remote mode: plain HTTP against a running app. No native
 *                   modules, so an ordinary Node install is enough.
 *   Electron node — local mode (--local): better-sqlite3 only loads inside
 *                   Electron, so the shim re-execs the app's own binary with
 *                   ELECTRON_RUN_AS_NODE=1.
 */

'use strict';

const { run } = require('../main/cli');

run()
  .then((code) => {
    process.exitCode = code;
  })
  .catch((err) => {
    const message = String((err && err.message) || err);
    if (/NODE_MODULE_VERSION|ERR_DLOPEN_FAILED|better_sqlite3/.test(message)) {
      process.stderr.write(
        'INTERNAL  The native SQLite module is not loadable in this runtime.\n' +
          'For --local, run the shim (bin/flipbook) which uses the app\'s Electron binary;\n' +
          'or drop --local to talk to a running FlipBook over HTTP.\n'
      );
    } else {
      process.stderr.write(`INTERNAL  ${message}\n`);
    }
    process.exitCode = 1;
  });
