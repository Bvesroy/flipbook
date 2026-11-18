/* ============================================================================
   Quelle runtime: find a usable CLI, run it with a fixed argument vector, and
   turn its exit status into a typed result.

   Non-negotiables encoded here:

   - No shell. Every invocation is `spawn(command, [...args])` with a literal
     array; a query is appended after `--` so it can only ever be a positional
     argument. There is no string concatenation to inject into.
   - A bounded run. Every call has a timeout, an abort signal, and a hard kill,
     so a hung HTTP request inside Quelle cannot freeze the app's queue.
   - A verified binary. A candidate is only accepted when `--version` exits 0
     and answers with `quelle X.Y.Z`; a path that merely exists is not a
     runtime.
   - An honest diagnosis. Every candidate probe is returned, including the ones
     that failed and why, because "Quelle is not installed" and "your Python is
     3.11" are different problems with different fixes.
   ========================================================================== */

const { spawn } = require('node:child_process');
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');

const { EXIT_CODES } = require('./contracts');

const PROBE_TIMEOUT_MS = 8000;
const DEFAULT_TIMEOUT_MS = 45000;
const DOWNLOAD_TIMEOUT_MS = 180000;
const MAX_OUTPUT_BYTES = 8 * 1024 * 1024;

/** An expected failure from Quelle, carrying the app-level code and context. */
class QuelleError extends Error {
  constructor(message, { code = 'error', exitCode = null, stderr = '', cause = null } = {}) {
    super(message);
    this.name = 'QuelleError';
    this.code = code;
    this.exitCode = exitCode;
    this.stderr = stderr;
    this.cause = cause || null;
  }
}

function exists(file) {
  try {
    fs.accessSync(file, fs.constants.X_OK);
    return true;
  } catch (_) {
    return false;
  }
}

/**
 * Where a `quelle` binary might live on this machine.
 *
 * The packaged app is started by Finder with a four-directory PATH, so the
 * usual `which` answer is unavailable: every plausible location is probed by
 * absolute path instead of trusting `$PATH`. Order is deliberate — an explicit
 * setting wins, then the app's own managed runtime, then a user-level install.
 */
function candidates({ settings = {}, userData = null, resourcesPath = null, env = process.env } = {}) {
  const list = [];
  const add = (source, command, argsPrefix = [], extra = {}) => {
    if (!command) return;
    if (list.some((c) => c.command === command && c.argsPrefix.join(' ') === argsPrefix.join(' '))) return;
    list.push({ source, command, argsPrefix, ...extra });
  };

  if (settings.executablePath) add('configured', settings.executablePath);
  if (settings.pythonPath) add('configured-python', settings.pythonPath, ['-m', 'quelle']);
  if (env.FLIPBOOK_QUELLE) add('environment', env.FLIPBOOK_QUELLE);
  if (env.QUELLE_PYTHON) add('environment-python', env.QUELLE_PYTHON, ['-m', 'quelle']);

  // A runtime Flipbook manages itself: an isolated venv under Application
  // Support. This is what works inside the packaged app with no user Python.
  if (userData) {
    const venvBin = path.join(userData, 'quelle-runtime', '.venv', 'bin');
    add('managed', path.join(venvBin, 'quelle'));
    add('managed-python', path.join(venvBin, 'python3'), ['-m', 'quelle']);
  }

  // A runtime shipped inside the app bundle (electron-builder extraResources).
  // Optional: the app works without it, but a build that includes it is
  // self-contained and needs no network on first run.
  const bundledRoot = resourcesPath ? path.join(resourcesPath, 'quelle') : null;
  if (bundledRoot) {
    add('bundled', path.join(bundledRoot, 'bin', 'quelle'));
    add('bundled-python', path.join(bundledRoot, 'bin', 'python3'), ['-m', 'quelle']);
  }

  // A normal user-level install (`pipx install quelle`, `uv tool install`).
  const home = os.homedir();
  for (const dir of [
    path.join(home, '.local', 'bin'),
    '/opt/homebrew/bin',
    '/usr/local/bin',
    path.join(home, '.local', 'share', 'uv', 'tools', 'quelle', 'bin')
  ]) {
    add('system', path.join(dir, 'quelle'));
  }

  // Last resort: an interpreter that already has the package importable. Only
  // accepted after `--version` proves the import works, so a bare python3 that
  // cannot import quelle is reported as a failed candidate, not used.
  for (const dir of ['/opt/homebrew/bin', '/usr/local/bin', '/usr/bin']) {
    for (const name of ['python3.12', 'python3']) {
      add('interpreter', path.join(dir, name), ['-m', 'quelle']);
    }
  }

  return list.filter((c) => exists(c.command));
}

/** A bounded, shell-free run. Resolves with the outcome; never rejects. */
function run(command, args, { timeoutMs = DEFAULT_TIMEOUT_MS, env = process.env, cwd = null, signal = null, maxBytes = MAX_OUTPUT_BYTES } = {}) {
  return new Promise((resolve) => {
    if (signal && signal.aborted) {
      resolve({ code: null, signal: 'aborted', timedOut: false, aborted: true, stdout: '', stderr: '', truncated: false });
      return;
    }

    let child;
    try {
      child = spawn(command, args, {
        cwd: cwd || undefined,
        env,
        stdio: ['ignore', 'pipe', 'pipe'],
        windowsHide: true,
        // A new process group lets a cancel take the whole tree down, including
        // the HTTP client's workers.
        detached: process.platform !== 'win32'
      });
    } catch (err) {
      resolve({ code: null, signal: null, timedOut: false, aborted: false, stdout: '', stderr: '', spawnError: err, truncated: false });
      return;
    }

    const out = [];
    const errOut = [];
    let outBytes = 0;
    let errBytes = 0;
    let truncated = false;
    let timedOut = false;
    let aborted = false;

    const kill = () => {
      try {
        if (process.platform === 'win32') child.kill('SIGKILL');
        else process.kill(-child.pid, 'SIGKILL');
      } catch (_) {
        try { child.kill('SIGKILL'); } catch (_) { /* already gone */ }
      }
    };

    const timer = setTimeout(() => {
      timedOut = true;
      kill();
    }, Math.max(1000, Number(timeoutMs) || DEFAULT_TIMEOUT_MS));
    if (timer.unref) timer.unref();

    const onAbort = () => {
      aborted = true;
      kill();
    };
    if (signal) {
      signal.addEventListener('abort', onAbort, { once: true });
      // The abort can land between `spawn()` and this line. Without a re-check
      // the event is already spent and the child would outlive the cancel,
      // which is exactly the leak a cancel button exists to prevent.
      if (signal.aborted) onAbort();
    }

    child.stdout.on('data', (chunk) => {
      if (outBytes >= maxBytes) { truncated = true; return; }
      outBytes += chunk.length;
      out.push(chunk);
    });
    child.stderr.on('data', (chunk) => {
      if (errBytes >= maxBytes) return;
      errBytes += chunk.length;
      errOut.push(chunk);
    });

    const finish = (code, sig, spawnError) => {
      clearTimeout(timer);
      if (signal) signal.removeEventListener('abort', onAbort);
      resolve({
        code,
        signal: sig || null,
        timedOut,
        aborted: aborted || Boolean(signal && signal.aborted),
        stdout: Buffer.concat(out).toString('utf8'),
        stderr: Buffer.concat(errOut).toString('utf8'),
        spawnError: spawnError || null,
        truncated
      });
    };

    child.on('error', (err) => finish(null, null, err));
    child.on('close', (code, sig) => finish(code, sig, null));
  });
}

/** `quelle --version` -> `"0.10.0"`, or null when this candidate is not Quelle. */
async function probeVersion(candidate, { env, timeoutMs = PROBE_TIMEOUT_MS } = {}) {
  const result = await run(candidate.command, [...candidate.argsPrefix, '--version'], { env, timeoutMs: timeoutMs });
  if (result.code !== 0) {
    return {
      ok: false,
      reason: result.spawnError
        ? result.spawnError.code || result.spawnError.message
        : result.timedOut
          ? 'timeout'
          : `exit-${result.code}`,
      stderr: (result.stderr || '').slice(0, 400)
    };
  }
  const match = /^quelle\s+(\d+\.\d+\.\d+)/m.exec(result.stdout || '');
  if (!match) return { ok: false, reason: 'not-quelle', stderr: (result.stdout || '').slice(0, 200) };
  return { ok: true, version: match[1] };
}

/**
 * The environment Quelle runs in. Deliberately minimal: the CLI needs PATH to
 * reach nothing in particular (it does its own HTTP), HOME for platformdirs,
 * and the locale so argparse/rich do not fall back to ASCII.
 */
function buildEnv({ settings = {}, base = process.env } = {}) {
  const env = {};
  for (const key of ['PATH', 'HOME', 'TMPDIR', 'LANG', 'LC_ALL', 'SYSTEMROOT', 'USERPROFILE', 'APPDATA', 'LOCALAPPDATA', 'XDG_CONFIG_HOME', 'XDG_DATA_HOME', 'XDG_CACHE_HOME']) {
    if (base[key] != null) env[key] = base[key];
  }
  // The polite-pool contact address is what keeps Crossref/OpenAlex traffic
  // inside the terms the sources publish. It is set by the reader once.
  if (settings.contactEmail) env.QUELLE_CONTACT_EMAIL = String(settings.contactEmail);
  if (settings.httpTimeout) env.QUELLE_HTTP_TIMEOUT = String(settings.httpTimeout);
  if (settings.configDir) env.QUELLE_CONFIG_DIR = String(settings.configDir);
  if (settings.dataDir) env.QUELLE_DATA_DIR = String(settings.dataDir);
  if (settings.cacheDir) env.QUELLE_CACHE_DIR = String(settings.cacheDir);
  return env;
}

/** Map a finished run onto a JSON payload or a typed error. */
function interpret(result, command) {
  const label = command || 'quelle';
  if (result.spawnError) {
    throw new QuelleError(`${label} could not be started (${result.spawnError.code || result.spawnError.message}).`, {
      code: 'missing',
      cause: result.spawnError
    });
  }
  if (result.aborted) throw new QuelleError('The lookup was cancelled.', { code: 'cancelled', exitCode: null });
  if (result.timedOut) {
    throw new QuelleError('Quelle did not answer within its time limit.', { code: 'timeout', exitCode: null });
  }
  if (result.truncated) {
    throw new QuelleError('Quelle returned more output than the app will hold.', { code: 'output-too-large' });
  }
  if (result.code !== 0) {
    const mapped = EXIT_CODES[result.code] || { code: 'error', message: 'Quelle failed.' };
    // stderr is Quelle's own structured error line ("NotFoundError: ..."), which
    // is the most specific thing the reader can be shown.
    const detail = firstLine(result.stderr);
    throw new QuelleError(detail || mapped.message, {
      code: mapped.code,
      exitCode: result.code,
      stderr: result.stderr
    });
  }
  const text = String(result.stdout || '').trim();
  if (!text) throw new QuelleError('Quelle returned no data.', { code: 'empty' });
  try {
    return JSON.parse(text);
  } catch (err) {
    throw new QuelleError('Quelle returned something that is not JSON.', { code: 'parse', cause: err });
  }
}

function firstLine(text) {
  const line = String(text || '').split('\n').map((l) => l.trim()).find(Boolean);
  return line || '';
}

/**
 * A discovered, version-verified runtime.
 *
 * `detect()` is memoised for a short while because the inspector asks for the
 * status on every open, but the answer only changes when something is
 * installed — and `refresh()` exists for exactly that moment.
 */
function createRuntime({ userData = null, resourcesPath = null, log = () => {}, now = () => Date.now() } = {}) {
  let cached = null;
  let cachedAt = 0;
  let inflight = null;
  const PROBE_TTL_MS = 20000;

  async function detect({ settings = {}, force = false } = {}) {
    if (!force && cached && now() - cachedAt < PROBE_TTL_MS) return cached;
    if (inflight) return inflight;
    const env = buildEnv({ settings });
    inflight = (async () => {
      const attempts = [];
      let chosen = null;
      for (const candidate of candidates({ settings, userData, resourcesPath })) {
        const probe = await probeVersion(candidate, { env });
        attempts.push({
          source: candidate.source,
          command: candidate.command,
          argsPrefix: candidate.argsPrefix,
          ok: probe.ok,
          version: probe.ok ? probe.version : null,
          reason: probe.ok ? null : probe.reason
        });
        if (probe.ok) {
          chosen = { ...candidate, version: probe.version };
          break;
        }
      }
      const result = {
        available: Boolean(chosen),
        runtime: chosen,
        attempts,
        env
      };
      cached = result;
      cachedAt = now();
      log(chosen ? `using quelle ${chosen.version} (${chosen.source}: ${chosen.command})` : 'no usable quelle runtime found');
      return result;
    })();
    try {
      return await inflight;
    } finally {
      inflight = null;
    }
  }

  function invalidate() {
    cached = null;
    cachedAt = 0;
  }

  /** Run a Quelle subcommand and return parsed JSON. */
  async function invoke(args, { settings = {}, timeoutMs = DEFAULT_TIMEOUT_MS, signal = null } = {}) {
    const detection = await detect({ settings });
    if (!detection.available) {
      throw new QuelleError(
        'Quelle is not installed or could not be started. Set it up in Settings → Publication lookup.',
        { code: 'missing' }
      );
    }
    const { command, argsPrefix } = detection.runtime;
    const result = await run(command, [...argsPrefix, ...args], {
      timeoutMs,
      env: detection.env,
      cwd: userData || null,
      signal
    });
    return interpret(result, path.basename(command));
  }

  return { detect, invalidate, invoke, run, probeVersion, buildEnv, candidates };
}

/**
 * Create the app-managed runtime: an isolated virtual environment under
 * Application Support, populated from PyPI with `uv` when available and
 * `python -m venv` + `pip` otherwise.
 *
 * Isolation is the point. Nothing is installed into a system interpreter, no
 * `--user` site-packages are touched, and the venv can be deleted by deleting
 * one directory. Returns the commands it ran so the reader can see what
 * happened instead of a progress bar that lies.
 */
async function setupManagedRuntime({ userData, version = '0.10.0', onProgress = () => {} }) {
  if (!userData) throw new QuelleError('No application data directory is available.', { code: 'config' });
  const root = path.join(userData, 'quelle-runtime');
  const venv = path.join(root, '.venv');
  const python = path.join(venv, 'bin', process.platform === 'win32' ? 'python.exe' : 'python3');
  const steps = [];

  await fsp.mkdir(root, { recursive: true });

  const uv = ['/opt/homebrew/bin/uv', '/usr/local/bin/uv', path.join(os.homedir(), '.local', 'bin', 'uv')]
    .find((p) => exists(p)) || null;

  if (!exists(python)) {
    onProgress({ phase: 'venv', message: 'Creating an isolated Quelle environment' });
    const basePython = ['/opt/homebrew/bin/python3.12', '/usr/local/bin/python3.12', '/usr/bin/python3']
      .find((p) => exists(p)) || null;
    const useUv = Boolean(uv);
    const command = useUv ? uv : (basePython || 'python3');
    const args = useUv
      ? ['venv', '--python', basePython || '3.12', venv]
      : ['-m', 'venv', venv];
    const result = await run(command, args, { timeoutMs: 120000 });
    steps.push({ step: 'venv', command, args, code: result.code, stderr: firstLine(result.stderr) });
    if (result.code !== 0 || !exists(python)) {
      throw new QuelleError(
        `Could not create the Quelle environment (${result.code === 0 ? 'interpreter missing' : firstLine(result.stderr) || `exit ${result.code}`}).`,
        { code: 'setup', exitCode: result.code }
      );
    }
  }

  // Reuse an environment that already has the exact version this build was
  // tested against; anything else is reinstalled so two machines running the
  // same app resolve metadata with the same rules.
  const existing = await probeVersion({ command: path.join(venv, 'bin', 'quelle'), argsPrefix: [] }, { env: process.env });
  steps.push({ step: 'probe', code: existing.ok ? 0 : 1, version: existing.ok ? existing.version : null });
  if (!existing.ok || existing.version !== version) {
    onProgress({ phase: 'install', message: `Installing quelle ${version}` });
    const spec = `quelle==${version}`;
    const command = uv || python;
    const args = uv
      ? ['pip', 'install', '--python', python, spec]
      : ['-m', 'pip', 'install', '--disable-pip-version-check', spec];
    const result = await run(command, args, { timeoutMs: 300000 });
    steps.push({ step: 'install', command, args, code: result.code, stderr: firstLine(result.stderr) });
    if (result.code !== 0) {
      throw new QuelleError(
        `Could not install quelle (${firstLine(result.stderr) || `exit ${result.code}`}).`,
        { code: 'setup', exitCode: result.code }
      );
    }
  }

  const verified = await probeVersion({ command: path.join(venv, 'bin', 'quelle'), argsPrefix: [] }, { env: process.env });
  steps.push({ step: 'verify', code: verified.ok ? 0 : 1, version: verified.ok ? verified.version : null, reason: verified.ok ? null : verified.reason });
  if (!verified.ok) {
    throw new QuelleError('The Quelle runtime was installed but does not start.', { code: 'setup' });
  }
  return { ok: true, version: verified.version, python, venv, steps };
}

module.exports = {
  QuelleError,
  DEFAULT_TIMEOUT_MS,
  DOWNLOAD_TIMEOUT_MS,
  PROBE_TIMEOUT_MS,
  createRuntime,
  setupManagedRuntime,
  candidates,
  run,
  probeVersion,
  buildEnv,
  firstLine
};
