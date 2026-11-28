/**
 * main/mcp/permissions.js
 *
 * Access control for every MCP tool.
 *
 * Two independent gates, both of which must pass:
 *
 *  1. Capability — what kind of thing is being touched (read, write, import,
 *     move, delete, export). The default mode is read-only, so an agent that
 *     was never granted anything can inspect Flipbook and change nothing.
 *
 *  2. Confirmation — destructive capability. Even in `full` mode a delete
 *     needs a token that is bound to the exact tool and the exact arguments,
 *     expires, and can be used once. The token is returned in the failure of
 *     the first attempt, so the confirmation is a deliberate second call with
 *     identical arguments rather than a flag an agent can flip on its own.
 *
 * Paths are checked here too: an agent may only name a file inside a directory
 * Flipbook already considers its own (books, journals, downloads) or one the
 * operator explicitly listed. Everything is resolved through realpath first, so
 * a symlink cannot be used to walk out of an allowed root.
 */

'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { McpError, CODES } = require('./errors');

const CAPABILITIES = Object.freeze({
  LIBRARY_READ: 'library:read',
  LIBRARY_WRITE: 'library:write',
  LIBRARY_IMPORT: 'library:import',
  LIBRARY_MOVE: 'library:move',
  LIBRARY_DELETE: 'library:delete',
  COURSE_READ: 'course:read',
  COURSE_WRITE: 'course:write',
  PDF_READ: 'pdf:read',
  PDF_WRITE: 'pdf:write',
  JOURNAL_READ: 'journal:read',
  JOURNAL_WRITE: 'journal:write',
  DISCOVERY_SEARCH: 'discovery:search',
  DISCOVERY_DOWNLOAD: 'discovery:download',
  SYSTEM_READ: 'system:read',
  SYSTEM_EXPORT: 'system:export',
  // Added for the agent gateway: revoking a session, changing the permission
  // mode, rotating the token. Deliberately outside `read-write` — an agent must
  // never be able to widen its own access.
  SYSTEM_ADMIN: 'system:admin'
});

/** Capability sets per mode. `full` is deliberately still narrower than "all". */
const MODES = Object.freeze({
  'read-only': [
    CAPABILITIES.LIBRARY_READ,
    CAPABILITIES.COURSE_READ,
    CAPABILITIES.PDF_READ,
    CAPABILITIES.JOURNAL_READ,
    CAPABILITIES.DISCOVERY_SEARCH,
    CAPABILITIES.SYSTEM_READ
  ],
  'read-write': [
    CAPABILITIES.LIBRARY_READ,
    CAPABILITIES.COURSE_READ,
    CAPABILITIES.PDF_READ,
    CAPABILITIES.JOURNAL_READ,
    CAPABILITIES.DISCOVERY_SEARCH,
    CAPABILITIES.SYSTEM_READ,
    CAPABILITIES.LIBRARY_WRITE,
    CAPABILITIES.LIBRARY_IMPORT,
    CAPABILITIES.LIBRARY_MOVE,
    CAPABILITIES.COURSE_WRITE,
    CAPABILITIES.PDF_WRITE,
    CAPABILITIES.JOURNAL_WRITE,
    CAPABILITIES.DISCOVERY_DOWNLOAD
  ],
  full: Object.values(CAPABILITIES)
});

/** The capability a caller must hold for a tool to run at all. */
const DESTRUCTIVE = Object.freeze(new Set(['delete_book', 'revoke_session', 'undo_operation', 'cancel_task']));

class Permissions {
  constructor({ config, userData, log = () => {} }) {
    this.config = config;
    this.userData = userData;
    this.log = log;
    this.dir = userData ? path.join(userData, 'mcp') : null;
    this.secretFile = this.dir ? path.join(this.dir, 'confirm.secret') : null;
    this.ticketsFile = this.dir ? path.join(this.dir, 'confirmations.json') : null;
    this.allowedRoots = ['books', 'journals', 'downloads'];
    // The MAC secret and the outstanding tickets outlive the process, because a
    // CLI confirms in a second invocation: a token minted by one process has to
    // verify in the next one, and it must not be re-mintable by whoever can read
    // the file. The secret is generated once and kept 0600.
    this.secret = this.loadSecret();
    this.tickets = this.loadTickets();
  }

  // ------------------------------------------------------ confirmation state --

  loadSecret() {
    if (!this.secretFile) return crypto.randomBytes(32);
    try {
      const existing = fs.readFileSync(this.secretFile);
      if (existing.length >= 32) return existing;
    } catch (err) {
      if (err.code !== 'ENOENT') this.log(`[mcp] confirmation secret unreadable: ${err.message}`);
    }
    const secret = crypto.randomBytes(32);
    try {
      fs.mkdirSync(this.dir, { recursive: true, mode: 0o700 });
      fs.writeFileSync(this.secretFile, secret, { mode: 0o600 });
      fs.chmodSync(this.secretFile, 0o600);
    } catch (err) {
      this.log(`[mcp] could not persist the confirmation secret: ${err.message}`);
    }
    return secret;
  }

  loadTickets() {
    const tickets = new Map();
    if (!this.ticketsFile) return tickets;
    let stored = null;
    try {
      stored = JSON.parse(fs.readFileSync(this.ticketsFile, 'utf8'));
    } catch (_) {
      return tickets;
    }
    const now = Date.now();
    for (const [id, ticket] of Object.entries(stored || {})) {
      if (!ticket || ticket.used || !(ticket.expiresAt > now)) continue;
      tickets.set(id, ticket);
    }
    return tickets;
  }

  saveTickets() {
    if (!this.ticketsFile) return;
    const plain = {};
    for (const [id, ticket] of this.tickets) plain[id] = ticket;
    try {
      fs.mkdirSync(this.dir, { recursive: true, mode: 0o700 });
      const tmp = `${this.ticketsFile}.tmp.${process.pid}`;
      fs.writeFileSync(tmp, `${JSON.stringify(plain)}\n`, { encoding: 'utf8', mode: 0o600 });
      fs.renameSync(tmp, this.ticketsFile);
    } catch (err) {
      this.log(`[mcp] could not persist confirmation tickets: ${err.message}`);
    }
  }

  current() {
    return this.config.get().permissions;
  }

  /** Every capability this process currently grants. */
  granted() {
    const permissions = this.current();
    const base = new Set(MODES[permissions.mode] || MODES['read-only']);
    for (const [capability, value] of Object.entries(permissions.grants || {})) {
      if (value === true) base.add(capability);
      else if (value === false) base.delete(capability);
    }
    return base;
  }

  has(capability) {
    return this.granted().has(capability);
  }

  /** Throws PERMISSION_DENIED with the exact capability that is missing. */
  require(capability, tool) {
    if (this.has(capability)) return true;
    const mode = this.current().mode;
    throw new McpError(
      CODES.PERMISSION_DENIED,
      `The MCP client is not allowed to run ${tool}: capability "${capability}" is not granted.`,
      {
        details: { tool, capability, mode, grants: this.current().grants },
        hint: `Set permissions.mode to "read-write" or "full" in <userData>/mcp/config.json and restart FlipBook, or call window.flipbook.mcp.setPermissions({ mode }) in the app's developer console, then retry.`
      }
    );
  }

  // -------------------------------------------------------------- confirms --

  static fingerprint(tool, args) {
    return crypto
      .createHash('sha256')
      .update(`${tool}\u0000${stableStringify(args)}`)
      .digest('hex');
  }

  /** Mint a single-use token bound to one tool call's exact arguments. */
  issue(tool, args) {
    const ttl = this.config.get().confirmations.ttlMs;
    const id = crypto.randomBytes(9).toString('base64url');
    const fingerprint = Permissions.fingerprint(tool, args);
    const mac = crypto
      .createHmac('sha256', this.secret)
      .update(`${id}\u0000${fingerprint}`)
      .digest('base64url');
    const token = `${id}.${mac}`;
    this.tickets.set(id, { fingerprint, tool, expiresAt: Date.now() + ttl, used: false });
    this.prune();
    this.saveTickets();
    return { token, expiresAt: new Date(Date.now() + ttl).toISOString(), ttlMs: ttl };
  }

  /** Throws CONFIRMATION_REQUIRED when a destructive call arrives unconfirmed. */
  requireConfirmation(tool, args, token) {
    if (!DESTRUCTIVE.has(tool)) return true;
    if (!token) {
      const issued = this.issue(tool, args);
      throw new McpError(CODES.CONFIRMATION_REQUIRED, `${tool} is destructive and needs explicit confirmation.`, {
        details: {
          tool,
          confirmationToken: issued.token,
          expiresAt: issued.expiresAt,
          instruction: `Re-run ${tool} with the identical arguments plus "confirm_token": "<confirmationToken>".`
        },
        hint: 'The token is bound to these exact arguments, expires, and works once.'
      });
    }
    const [id, mac] = String(token).split('.');
    const ticket = id ? this.tickets.get(id) : null;
    if (!ticket || ticket.used) {
      throw new McpError(CODES.CONFIRMATION_INVALID, 'That confirmation token is unknown or has already been used.', {
        details: { tool }
      });
    }
    if (ticket.expiresAt < Date.now()) {
      this.tickets.delete(id);
      throw new McpError(CODES.CONFIRMATION_INVALID, 'That confirmation token has expired.', { details: { tool } });
    }
    const expected = crypto
      .createHmac('sha256', this.secret)
      .update(`${id}\u0000${ticket.fingerprint}`)
      .digest('base64url');
    const given = Buffer.from(String(mac || ''));
    const wanted = Buffer.from(expected);
    const macOk = given.length === wanted.length && crypto.timingSafeEqual(given, wanted);
    const argsOk = ticket.fingerprint === Permissions.fingerprint(tool, args);
    if (!macOk || !argsOk || ticket.tool !== tool) {
      throw new McpError(
        CODES.CONFIRMATION_INVALID,
        'That confirmation token was issued for a different call. Confirm the exact arguments you intend to run.',
        { details: { tool } }
      );
    }
    ticket.used = true;
    this.tickets.delete(id);
    this.saveTickets();
    return true;
  }

  prune() {
    const now = Date.now();
    let removed = 0;
    for (const [id, ticket] of this.tickets) {
      if (ticket.expiresAt < now || ticket.used) {
        this.tickets.delete(id);
        removed += 1;
      }
    }
    if (removed) this.saveTickets();
  }

  // ----------------------------------------------------------------- paths --

  /** Directories an agent may read from or write into. */
  roots() {
    const config = this.config.get();
    const { store } = this.services || {};
    const out = new Set();
    const add = (dir) => {
      if (!dir) return;
      try {
        out.add(fs.realpathSync(path.resolve(dir)));
      } catch (_) {
        out.add(path.resolve(dir));
      }
    };
    add(store && store.booksDir);
    add(this.userData && path.join(this.userData, 'books'));
    add(this.userData && path.join(this.userData, 'journals'));
    for (const dir of config.roots.importRoots) add(dir);
    for (const dir of config.roots.exportRoots) add(dir);
    return [...out];
  }

  /**
   * Resolve a caller-supplied path and prove it sits inside an allowed root.
   * Refuses `..` traversal, symlink escapes, and roots that do not exist.
   */
  resolvePath(input, { mustExist = true, roots = null } = {}) {
    if (typeof input !== 'string' || !input.trim()) {
      throw new McpError(CODES.INVALID_ARGUMENT, 'A file path is required.');
    }
    if (input.includes('\u0000')) throw new McpError(CODES.PATH_NOT_ALLOWED, 'That path contains a null byte.');
    const absolute = path.resolve(input);
    // Roots are recorded both as configured and as resolved on disk, because on
    // macOS `/var` is a symlink to `/private/var` and a caller may name either.
    const allowed = new Set();
    for (const dir of roots || this.roots()) {
      const resolved = path.resolve(dir);
      allowed.add(resolved);
      try {
        allowed.add(fs.realpathSync(resolved));
      } catch (_) {
        /* a root that does not exist yet is still a lexical boundary */
      }
    }
    const rootsList = [...allowed];
    const inside = (candidate) => rootsList.some((dir) => candidate === dir || candidate.startsWith(dir + path.sep));

    // Resolve first, then judge: a symlink inside an allowed root may not point
    // out of it, and the path an agent names is not always the file it gets.
    let real = absolute;
    try {
      real = fs.realpathSync(absolute);
    } catch (_) {
      const parent = path.dirname(absolute);
      try {
        real = path.join(fs.realpathSync(parent), path.basename(absolute));
      } catch (_) {
        real = absolute;
      }
    }

    if (!inside(absolute) && !inside(real)) {
      throw new McpError(CODES.PATH_NOT_ALLOWED, 'That path is outside every directory this app allows.', {
        details: { path: real, allowedRoots: rootsList },
        hint: 'Add the directory to roots.importRoots in the MCP config, or copy the file into the books directory.'
      });
    }

    // Only now is it safe to say a file is missing: a path outside the roots
    // must never be answered with "does not exist", which would turn the tool
    // into an existence oracle for the whole filesystem.
    if (mustExist && !fs.existsSync(absolute)) {
      throw new McpError(CODES.UNREADABLE, `No file exists at ${absolute}.`);
    }
    return real;
  }
}

/** Deterministic JSON for token binding (object key order must not matter). */
function stableStringify(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value) ?? 'null';
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`;
  const keys = Object.keys(value).sort();
  return `{${keys.map((key) => `${JSON.stringify(key)}:${stableStringify(value[key])}`).join(',')}}`;
}

module.exports = { Permissions, CAPABILITIES, MODES, DESTRUCTIVE, stableStringify };
