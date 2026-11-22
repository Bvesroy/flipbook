/* ============================================================================
   Apple Vision bridge.

   Compiles `vision.swift` once per source revision into the user's data
   directory and runs it in batches. Nothing is downloaded, nothing is bundled:
   the helper is built from the source that ships with the app, against the
   Vision framework that is already on the machine.

   Failure is expected and handled: a machine without the Xcode command line
   tools cannot compile Swift. In that case this reports `available: false` with
   the compiler's own first line, and the caller falls back to tesseract or tells
   the user plainly that OCR is unavailable. It never pretends to have read a
   page.
   ========================================================================== */

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { execFile } = require('node:child_process');
const { TEXT_ERROR, textError } = require('../contracts');

const SWIFT_SOURCE = path.join(__dirname, 'vision.swift');

/** Where to look for a compiler. `/usr/bin/swiftc` is the Xcode CLT shim and
 *  exists on machines with the tools installed; the rest are for completeness. */
const SWIFT_CANDIDATES = ['/usr/bin/swiftc', '/usr/local/bin/swiftc', '/opt/homebrew/bin/swiftc'];

const COMPILE_TIMEOUT_MS = 180000;
const RUN_TIMEOUT_MS = 120000;

function run(bin, args, { timeout = RUN_TIMEOUT_MS, signal = null, cwd = null } = {}) {
  return new Promise((resolve) => {
    let child;
    try {
      child = execFile(bin, args, {
        timeout,
        maxBuffer: 64 * 1024 * 1024,
        cwd: cwd || undefined,
        env: { ...process.env, SWIFT_DETERMINISTIC_HASHING: '1' }
      }, (error, stdout, stderr) => {
        resolve({
          code: error && typeof error.code === 'number' ? error.code : error ? 1 : 0,
          stdout: String(stdout || ''),
          stderr: String(stderr || '')
        });
      });
    } catch (err) {
      resolve({ code: 1, stdout: '', stderr: String(err && err.message) });
      return;
    }
    if (signal) {
      if (signal.aborted) {
        try { child.kill('SIGTERM'); } catch (_) { /* already gone */ }
      } else {
        signal.addEventListener('abort', () => {
          try { child.kill('SIGTERM'); } catch (_) { /* already gone */ }
        }, { once: true });
      }
    }
  });
}

/** SHA-256 of the helper source: the cache key that makes "recompile when the
 *  source changes" true without a version number to forget to bump. */
function sourceHash() {
  try {
    return crypto.createHash('sha256').update(fs.readFileSync(SWIFT_SOURCE)).digest('hex').slice(0, 16);
  } catch (err) {
    return null;
  }
}

function createVisionBridge({ binDir, platform = process.platform, logger = () => {} } = {}) {
  if (!binDir) throw new Error('createVisionBridge needs a binDir');
  let probePromise = null;

  async function compile() {
    if (platform !== 'darwin') return { available: false, reason: 'not-macos', bin: null };
    const hash = sourceHash();
    if (!hash) return { available: false, reason: 'helper-source-missing', bin: null };
    const bin = path.join(binDir, `vision-ocr-${hash}`);
    try {
      // A previously compiled helper is reused even if the compiler has since
      // been uninstalled; that is the right trade — the binary is ours.
      await fs.promises.access(bin, fs.constants.X_OK);
      return { available: true, reason: null, bin, compiled: false };
    } catch (err) { /* not built yet */ }

    const swiftc = await (async () => {
      for (const candidate of SWIFT_CANDIDATES) {
        const res = await run(candidate, ['--version'], { timeout: 10000 });
        if (res.code === 0) return candidate;
      }
      return null;
    })();
    if (!swiftc) {
      return { available: false, reason: 'no-swift-compiler', bin: null };
    }

    await fs.promises.mkdir(binDir, { recursive: true });
    // swiftc insists on `main.swift` for top-level code when more than one file
    // could be involved; staging it under that name removes the ambiguity.
    const stage = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'flipbook-vision-'));
    const staged = path.join(stage, 'main.swift');
    const tmpOut = path.join(binDir, `vision-ocr-${hash}.tmp`);
    try {
      await fs.promises.copyFile(SWIFT_SOURCE, staged);
      const res = await run(swiftc, ['-O', '-o', tmpOut, staged,
        '-framework', 'Vision', '-framework', 'AppKit'], { timeout: COMPILE_TIMEOUT_MS });
      if (res.code !== 0) {
        const first = (res.stderr || '').split('\n').find((line) => line.trim().length > 0) || 'swiftc failed';
        logger(`vision helper did not compile: ${first}`);
        try { await fs.promises.unlink(tmpOut); } catch (_) { /* never written */ }
        return { available: false, reason: `compile-failed: ${first}`.slice(0, 400), bin: null };
      }
      await fs.promises.rename(tmpOut, bin);
      await fs.promises.chmod(bin, 0o755);
      return { available: true, reason: null, bin, compiled: true };
    } catch (err) {
      return { available: false, reason: `compile-error: ${err && err.message}`, bin: null };
    } finally {
      try { await fs.promises.rm(stage, { recursive: true, force: true }); } catch (_) { /* tmp */ }
    }
  }

  /** Detection is memoized as the *promise* so two callers probing at the same
   *  moment (the panel's status line and the first page) cannot compile twice. */
  function probe() {
    if (!probePromise) probePromise = compile();
    return probePromise;
  }

  /**
   * Recognize a batch of PNG files.
   *
   * @param {string[]} files
   * @param {Object} opts { level:'fast'|'accurate', correction:boolean, minHeight:number, languages:string[], signal }
   * @returns {Promise<Array<{file, width, height, words, lines}|{file, error}>>}
   */
  async function recognizeFiles(files, { level = 'accurate', correction = true, minHeight = 0.008, languages = [], signal = null } = {}) {
    const availability = await probe();
    if (!availability.available || !files || !files.length) return [];
    const args = ['--level', level, '--correction', correction ? '1' : '0',
      '--min-height', String(minHeight)];
    if (languages.length) args.push('--languages', languages.join(','));
    args.push(...files);
    const collect = (res) => {
      const out = [];
      for (const line of String(res.stdout || '').split('\n')) {
        const trimmed = line.trim();
        if (!trimmed || trimmed[0] !== '{') continue;
        try {
          const parsed = JSON.parse(trimmed);
          if (parsed && parsed.ok) out.push(parsed);
          else out.push({ file: parsed && parsed.file, error: (parsed && parsed.error) || 'recognition failed' });
        } catch (err) { /* a truncated line is a failed page, not a failed batch */ }
      }
      return out;
    };

    let res = await run(availability.bin, args, { timeout: RUN_TIMEOUT_MS, signal });
    let out = collect(res);
    if (!out.length && !(signal && signal.aborted)) {
      // A helper process can die before it prints anything (a resource limit, a
      // window-server hiccup, a SIGKILL from the OS). One retry costs a process
      // spawn and turns a transient non-answer into a reading.
      await new Promise((resolve) => setTimeout(resolve, 120));
      res = await run(availability.bin, args, { timeout: RUN_TIMEOUT_MS, signal });
      out = collect(res);
      if (!out.length) {
        throw textError(TEXT_ERROR.OCR_FAILED, 'The OCR helper did not answer.', {
          engine: 'vision',
          exitCode: res.code,
          detail: String(res.stderr || '').split('\n')[0] || 'no output'
        });
      }
    }
    return out;
  }

  return { probe, recognizeFiles, get sourcePath() { return SWIFT_SOURCE; } };
}

module.exports = { createVisionBridge, sourceHash, SWIFT_SOURCE };
