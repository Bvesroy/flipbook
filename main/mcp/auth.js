/**
 * main/mcp/auth.js
 *
 * The bearer token that protects the HTTP transport.
 *
 * The token is generated once per installation into <userData>/mcp/token with
 * owner-only permissions (0600). It is never sent to a renderer, never written
 * to a log, and never printed in full: `describe()` returns a masked form for
 * display and the real value only to the code that writes the discovery file.
 *
 * Comparison is constant-time. A request that presents no token, a wrong token,
 * or a token for a different installation is rejected identically, so probing
 * cannot distinguish "wrong" from "missing".
 */

'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

function createAuth({ userData, log = () => {} } = {}) {
  const dir = path.join(userData, 'mcp');
  const file = path.join(dir, 'token');
  // Declared before `load()` runs: load may mint a token, and a `let` whose
  // initializer assigns through `rotate()` is a temporal-dead-zone error.
  let token = null;

  function load() {
    try {
      const stored = fs.readFileSync(file, 'utf8').trim();
      if (stored.length >= 32) return stored;
    } catch (err) {
      if (err.code !== 'ENOENT') log(`[mcp] token unreadable, generating a new one: ${err.message}`);
    }
    return rotate();
  }

  function rotate() {
    const next = crypto.randomBytes(32).toString('base64url');
    try {
      fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
      fs.writeFileSync(file, `${next}\n`, { encoding: 'utf8', mode: 0o600 });
      fs.chmodSync(file, 0o600);
    } catch (err) {
      log(`[mcp] could not persist the token: ${err.message}`);
    }
    token = next;
    return next;
  }

  token = load();

  /** Constant-time check of an Authorization header value. */
  function verify(headerValue) {
    const presented = extract(headerValue);
    if (!presented) return false;
    const a = Buffer.from(presented);
    const b = Buffer.from(token);
    if (a.length !== b.length) {
      // Compare against a same-length digest so timing does not leak length.
      crypto.timingSafeEqual(crypto.createHash('sha256').update(a).digest(), crypto.createHash('sha256').update(b).digest());
      return false;
    }
    return crypto.timingSafeEqual(a, b);
  }

  function extract(headerValue) {
    if (!headerValue || typeof headerValue !== 'string') return null;
    const match = /^Bearer\s+(.+)$/i.exec(headerValue.trim());
    return match ? match[1].trim() : null;
  }

  return {
    file,
    value: () => token,
    describe: () => `${token.slice(0, 6)}…${token.slice(-4)}`,
    verify,
    rotate
  };
}

module.exports = { createAuth };
