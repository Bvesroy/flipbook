/* ============================================================================
   Diagnostics: real measurements, sampled on demand.

   The rule for this file is one sentence long: if a number cannot be measured it
   is not reported. A section either has a value with the window it was measured
   over, or it has `available: false` and a reason a person can act on.

   Cost discipline:
     - nothing here runs on a timer of its own; `sample()` is called by the
       settings window while the diagnostics panel is open;
     - CPU is a delta between two readings of `os.cpus()`, so it describes the
       machine rather than one instantaneous scheduler tick;
     - the storage walk (the only genuinely expensive part) is opt-in through
       `deepScan`, because walking a library with thousands of books takes long
       enough to be felt;
     - directory sizes are cached for a minute so opening the panel twice does
       not re-walk every folder.

   No figure here is synthetic, estimated or rounded up to look plausible.
   ========================================================================== */

const fs = require('node:fs');
const fsp = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');

const DIR_CACHE_MS = 60 * 1000;

function nowMs() {
  return Number(process.hrtime.bigint() / 1000000n);
}

function round(value, places = 1) {
  const factor = 10 ** places;
  return Math.round(value * factor) / factor;
}

function bytes(n) {
  return Number.isFinite(n) ? n : 0;
}

/** One directory's size and file count, or `null` when it does not exist. */
async function measureDir(dir, { signal = null } = {}) {
  if (!dir) return null;
  let total = 0;
  let files = 0;
  const stack = [dir];
  while (stack.length) {
    if (signal && signal.aborted) throw new Error('aborted');
    const current = stack.pop();
    let entries;
    try {
      entries = await fsp.readdir(current, { withFileTypes: true });
    } catch (_) {
      continue;
    }
    for (const entry of entries) {
      const full = path.join(current, entry.name);
      if (entry.isDirectory()) {
        stack.push(full);
      } else if (entry.isFile()) {
        try {
          const stat = await fsp.stat(full);
          total += stat.size;
          files += 1;
        } catch (_) {
          /* a file that vanished mid-walk is not an error worth reporting */
        }
      }
    }
  }
  return { path: dir, bytes: total, files };
}

/** Sum the CPU times in one `os.cpus()` snapshot. */
function cpuSnapshot() {
  const cpus = os.cpus() || [];
  let idle = 0;
  let total = 0;
  for (const cpu of cpus) {
    const times = cpu.times || {};
    idle += times.idle || 0;
    total += (times.user || 0) + (times.nice || 0) + (times.sys || 0) + (times.irq || 0) + (times.idle || 0);
  }
  return { idle, total, cores: cpus.length };
}

/**
 * @param {object} options
 * @param {() => number} [options.now]
 * @param {string} [options.userDataPath]  app.getPath('userData')
 * @param {string} [options.libraryPath]   the library database file
 * @param {string} [options.offlineDir]    offline copies
 * @param {string[]} [options.cacheDirs]   thumbnail and range caches
 * @param {object} [options.providers]     feature health probes, keyed by section
 * @param {() => object} [options.appInfo] version, build, channel
 */
function createDiagnostics(options = {}) {
  const now = options.now || Date.now;
  const userDataPath = options.userDataPath || null;
  const providers = options.providers || {};
  const cacheDirs = (options.cacheDirs || []).filter(Boolean);
  const dirCache = new Map();
  const setting = typeof options.settings === 'function' ? options.settings : () => undefined;

  /**
   * The sampling policy the settings page offers, read on every sample rather
   * than cached, so moving a control changes the next measurement instead of
   * the next launch.
   */
  function policy() {
    const interval = Number(setting('diagnostics.sampling.intervalSec'));
    const cpuWindow = Number(setting('diagnostics.sampling.cpuWindowSec'));
    return {
      intervalSec: Number.isFinite(interval) && interval >= 1 && interval <= 60 ? Math.round(interval) : 5,
      cpuWindowSec: Number.isFinite(cpuWindow) && cpuWindow >= 1 && cpuWindow <= 30 ? Math.round(cpuWindow) : 5,
      deepScan: setting('diagnostics.storage.deepScan') === true
    };
  }

  async function cachedDir(dir, { deepScan }) {
    const key = dir;
    const hit = dirCache.get(key);
    if (!deepScan && hit && now() - hit.at < DIR_CACHE_MS) return hit.value;
    const value = await measureDir(dir);
    dirCache.set(key, { at: now(), value });
    return value;
  }

  /** CPU over `windowMs`, measured, not read from a single tick. */
  async function cpu(windowMs) {
    const first = cpuSnapshot();
    await new Promise((resolve) => setTimeout(resolve, Math.max(120, Math.min(1500, windowMs))));
    const second = cpuSnapshot();
    const totalDelta = second.total - first.total;
    const idleDelta = second.idle - first.idle;
    if (totalDelta <= 0) return null;
    const used = totalDelta - idleDelta;
    return {
      percent: round((used / totalDelta) * 100, 1),
      cores: second.cores,
      windowMs: Math.max(120, Math.min(1500, windowMs)),
      loadAverage: os.loadavg().map((value) => round(value, 2))
    };
  }

  async function storage({ deepScan }) {
    const out = { available: true, sections: [], totalBytes: 0, freeBytes: null, diskBytes: null };
    const targets = [
      { label: 'Library database', key: 'library', dir: false, path: options.libraryPath },
      { label: 'Offline copies', key: 'offline', dir: true, path: options.offlineDir }
    ];
    for (const dir of cacheDirs) targets.push({ label: `Cache: ${path.basename(dir)}`, key: `cache:${path.basename(dir)}`, dir: true, path: dir });

    for (const target of targets) {
      if (!target.path) continue;
      try {
        const stat = await fsp.stat(target.path);
        if (stat.isDirectory()) {
          const measured = await cachedDir(target.path, { deepScan });
          if (!measured) continue;
          out.sections.push({ key: target.key, label: target.label, bytes: measured.bytes, files: measured.files, path: target.path });
          out.totalBytes += measured.bytes;
        } else {
          out.sections.push({ key: target.key, label: target.label, bytes: bytes(stat.size), files: 1, path: target.path });
          out.totalBytes += bytes(stat.size);
        }
      } catch (_) {
        /* not present yet: no row rather than a zero that looks like a measurement */
      }
    }

    if (userDataPath) {
      try {
        const stats = await fsp.statfs(userDataPath);
        out.diskBytes = stats.blocks * stats.bsize;
        out.freeBytes = stats.bavail * stats.bsize;
      } catch (_) {
        /* statfs is unavailable on some platforms; the panel says so by omission */
      }
    }
    out.deepScan = !!deepScan;
    out.walkedAt = new Date(now()).toISOString();
    return out;
  }

  function background() {
    const sections = [];
    for (const [key, probe] of Object.entries(providers)) {
      let result;
      try {
        result = typeof probe === 'function' ? probe() : probe;
      } catch (err) {
        sections.push({ key, label: key, available: false, reason: err.message });
        continue;
      }
      if (result === undefined || result === null) {
        sections.push({ key, label: key, available: false, reason: 'This build registers no probe for this subsystem.' });
        continue;
      }
      sections.push({ key, label: result.label || key, available: true, ...result, label: result.label || key });
    }
    return { available: sections.length > 0, sections };
  }

  async function sample({ deepScan = null, cpuWindowMs = null, includeStorage = true } = {}) {
    const started = nowMs();
    // An explicit option wins (a caller may need one heavy scan); otherwise the
    // measurement follows the settings page.
    const policyNow = policy();
    if (deepScan === null) deepScan = policyNow.deepScan;
    if (cpuWindowMs === null) cpuWindowMs = policyNow.cpuWindowSec * 1000;
    const memory = process.memoryUsage();
    const out = {
      measuredAt: new Date(now()).toISOString(),
      sampleId: Math.random().toString(36).slice(2, 10),
      app: typeof options.appInfo === 'function' ? options.appInfo() : (options.appInfo || {}),
      process: {
        available: true,
        pid: process.pid,
        uptimeSec: Math.round(process.uptime()),
        memory: {
          rss: memory.rss,
          heapUsed: memory.heapUsed,
          heapTotal: memory.heapTotal,
          external: memory.external
        },
        heapLimit: typeof require('node:v8').getHeapStatistics === 'function' ? require('node:v8').getHeapStatistics().heap_size_limit : null
      },
      system: {
        available: true,
        platform: process.platform,
        arch: process.arch,
        version: process.versions.electron ? `Electron ${process.versions.electron}` : `Node ${process.versions.node}`,
        totalMemory: os.totalmem(),
        freeMemory: os.freemem(),
        cpus: (os.cpus() || []).length
      },
      sampling: { ...policyNow, cpuWindowMs: Math.max(120, Math.min(1500, cpuWindowMs)) },
      cpu: await cpu(cpuWindowMs),
      storage: includeStorage ? await storage({ deepScan }) : { available: false, reason: 'Storage was not measured in this sample.' },
      subsystems: background(),
      log: readLogTail(),
      durationMs: null
    };
    out.durationMs = nowMs() - started;
    return out;
  }

  /** The tail of the app's own log, if this build writes one. */
  function readLogTail() {
    const candidates = [options.logPath, userDataPath ? path.join(userDataPath, 'logs', 'flipbook.log') : null].filter(Boolean);
    for (const file of candidates) {
      try {
        const stat = fs.statSync(file);
        const readBytes = Math.min(stat.size, 16 * 1024);
        const fd = fs.openSync(file, 'r');
        const buffer = Buffer.alloc(readBytes);
        fs.readSync(fd, buffer, 0, readBytes, Math.max(0, stat.size - readBytes));
        fs.closeSync(fd);
        const lines = buffer.toString('utf8').split('\n').filter(Boolean).slice(-200);
        const errors = lines.filter((line) => /\[error\]|\berror\b/i.test(line)).slice(-20);
        return { available: true, path: file, bytes: stat.size, lines: lines.length, errors };
      } catch (_) {
        /* try the next candidate */
      }
    }
    return { available: false, reason: 'This build writes no diagnostic log file; errors are reported live in the interface.' };
  }

  /** Drop cached sizes, so the next sample measures the disk again. */
  function invalidate() {
    dirCache.clear();
  }

  return { sample, policy, invalidate, measureDir: (dir) => measureDir(dir) };
}

/* ---------------------------------------------------------------------------
   Report redaction: the `privacy.redact.reports` setting, made real.

   A diagnostic report is the document a person sends to somebody else, so it is
   the one place where a home directory, a library path or an account name must
   not survive. Redaction keeps the shape and the numbers and replaces the
   identifying parts: a path keeps its last component so support can still tell
   a cache from a database, and keys whose value can identify a person go
   entirely.
   ------------------------------------------------------------------------ */

const PATH_LIKE = /^(?:[A-Za-z]:[\\/]|\/|~\/)/;
const IDENTIFYING_KEY = /(token|secret|passphrase|api[_-]?key|authorization|cookie|email|account|username|mailbox)/i;
const REDACTED = '[redacted]';

function redactString(value) {
  if (!PATH_LIKE.test(value)) return value;
  const parts = value.split(/[\\/]/).filter(Boolean);
  const base = parts[parts.length - 1];
  return base ? `[path]/${base}` : '[path]';
}

function redactReport(value, { depth = 0, seen = new WeakSet() } = {}) {
  if (value == null || typeof value === 'number' || typeof value === 'boolean') return value;
  if (typeof value === 'string') return redactString(value);
  if (depth > 12) return REDACTED;
  if (typeof value !== 'object') return value;
  if (seen.has(value)) return REDACTED;
  seen.add(value);
  if (Array.isArray(value)) return value.map((entry) => redactReport(entry, { depth: depth + 1, seen }));
  const out = {};
  for (const [key, entry] of Object.entries(value)) {
    if (IDENTIFYING_KEY.test(key) && typeof entry === 'string') {
      out[key] = REDACTED;
      continue;
    }
    out[key] = redactReport(entry, { depth: depth + 1, seen });
  }
  return out;
}

module.exports = { createDiagnostics, measureDir, redactReport };
