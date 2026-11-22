/* ============================================================================
   The OCR engine.

   One object, two backends, one output shape. Its whole contract is:

     - report honestly whether OCR is available and which engine would run;
     - read a PNG of a page into normalized words, lines and a mean confidence;
     - be cancellable per request and never leave a temp file behind.

   It is deliberately *not* in charge of when to run. The engine decides that,
   per page, from the classifier's verdict and from whether a user asked for text
   on that page. An OCR module that decides its own schedule is how OCR-first
   architectures happen.
   ========================================================================== */

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFile } = require('node:child_process');

const { OCR_QUALITY, DEFAULT_QUALITY, qualityPreset, LIMITS, TEXT_ERROR, textError } = require('../contracts');
const { createVisionBridge } = require('./vision-bridge');
const { parseTsv, CANDIDATE_BINS, tesseractLanguages } = require('./tesseract');
const { assemble } = require('./assemble');

function run(bin, args, { timeout = LIMITS.ocrTimeoutMs, signal = null } = {}) {
  return new Promise((resolve) => {
    let child;
    try {
      child = execFile(bin, args, { timeout, maxBuffer: 32 * 1024 * 1024 }, (error, stdout, stderr) => {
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
      const kill = () => { try { child.kill('SIGTERM'); } catch (_) { /* gone */ } };
      if (signal.aborted) kill();
      else signal.addEventListener('abort', kill, { once: true });
    }
  });
}

/**
 * @param {Object} opts
 * @param {string} opts.userDataPath          cache root for the compiled helper
 * @param {string} [opts.quality]             fast | balanced | accurate
 * @param {string[]} [opts.languages]         BCP-47-ish codes; mapped per engine
 * @param {string[]} [opts.binCandidates]     tesseract paths to probe
 * @param {Function} [opts.logger]
 */
function createOcrEngine({
  userDataPath,
  quality = DEFAULT_QUALITY,
  languages = ['en'],
  binCandidates = CANDIDATE_BINS,
  logger = () => {},
  vision = null,
  platform = process.platform
} = {}) {
  const presetDefault = qualityPreset(quality);
  const binDir = path.join(userDataPath || os.tmpdir(), 'text-ocr', 'bin');
  const tmpRoot = path.join(userDataPath || os.tmpdir(), 'text-ocr', 'tmp');
  const bridge = vision || createVisionBridge({ binDir, platform, logger });
  let probePromise = null;
  let counters = { requests: 0, pages: 0, failures: 0, cancelled: 0, ms: 0 };

  /** Probe both backends once. Vision wins on macOS when it compiles; tesseract
   *  is the fallback everywhere else. The result is cached as a promise so
   *  concurrent callers cannot race two compiles. */
  function probe() {
    if (!probePromise) {
      probePromise = (async () => {
        const visionStatus = await bridge.probe();
        if (visionStatus.available) {
          return {
            available: true,
            engine: 'vision',
            version: 'Apple Vision',
            reason: null,
            quality: presetDefault.name,
            languages,
            backends: { vision: true, tesseract: null }
          };
        }
        for (const bin of binCandidates) {
          const res = await run(bin, ['--version'], { timeout: 8000 });
          if (res.code === 0) {
            const version = String(res.stdout || '').split('\n')[0].trim();
            return {
              available: true,
              engine: 'tesseract',
              version,
              reason: visionStatus.reason ? `vision unavailable (${visionStatus.reason})` : null,
              quality: presetDefault.name,
              languages,
              backends: { vision: false, tesseract: bin }
            };
          }
        }
        return {
          available: false,
          engine: null,
          version: null,
          reason: visionStatus.reason || 'no ocr backend found',
          quality: presetDefault.name,
          languages,
          backends: { vision: false, tesseract: null }
        };
      })();
    }
    return probePromise;
  }

  function tmpDirFor() {
    fs.mkdirSync(tmpRoot, { recursive: true });
    return fs.mkdtempSync(path.join(tmpRoot, 'page-'));
  }

  /**
   * Recognize one rendered page.
   *
   * @param {Buffer} png              the page as a PNG
   * @param {Object} opts { width, height (pixels), quality, languages, signal }
   * @returns {Promise<{engine, text, items, lines, conf, words}>}
   */
  async function recognize(png, { width, height, quality: qualityName = null, languages: langs = null, signal = null } = {}) {
    const status = await probe();
    if (!status.available) {
      throw textError(TEXT_ERROR.OCR_UNAVAILABLE, 'No OCR engine is available on this machine.', {
        reason: status.reason,
        engine: null
      });
    }
    if (signal && signal.aborted) {
      counters.cancelled += 1;
      throw textError(TEXT_ERROR.OCR_CANCELLED, 'OCR was cancelled.');
    }
    if (!png || !png.length) throw textError(TEXT_ERROR.OCR_FAILED, 'There is no page image to read.');

    const preset = qualityPreset(qualityName || status.quality);
    const dir = tmpDirFor();
    const file = path.join(dir, 'page.png');
    const started = Date.now();
    counters.requests += 1;

    try {
      fs.writeFileSync(file, png);
      if (status.engine === 'vision') {
        const results = await bridge.recognizeFiles([file], {
          level: preset.visionLevel,
          correction: preset.languageCorrection,
          minHeight: preset.minHeight || 0.008,
          languages: langs || languages || [],
          signal
        });
        const page = results.find((r) => r && !r.error && Array.isArray(r.words));
        if (!page) {
          counters.failures += 1;
          const failure = results.find((r) => r && r.error);
          throw textError(TEXT_ERROR.OCR_FAILED, 'Vision could not read this page.', {
            engine: 'vision',
            detail: (failure && failure.error) || 'no observations'
          });
        }
        const words = page.words.map((w) => ({
          t: w.t,
          x: Math.max(0, Math.min(1, w.x)),
          y: Math.max(0, Math.min(1, w.y)),
          w: Math.max(0.0001, Math.min(1, w.w)),
          h: Math.max(0.0001, Math.min(1, w.h)),
          c: Number.isFinite(w.c) ? w.c : 0
        })).filter((w) => w.c >= preset.minConfidence || w.c === 0);
        const assembled = assemble(words);
        counters.pages += 1;
        counters.ms += Date.now() - started;
        return { engine: 'vision', ...assembled, words };
      }

      const langs2 = tesseractLanguages(langs || languages);
      const res = await run(status.backends.tesseract, [
        file, 'stdout', '-l', langs2,
        '--oem', String(preset.tesseract.oem),
        '--psm', String(preset.tesseract.psm)
      ], { timeout: LIMITS.ocrTimeoutMs, signal });
      if (signal && signal.aborted) {
        counters.cancelled += 1;
        throw textError(TEXT_ERROR.OCR_CANCELLED, 'OCR was cancelled.');
      }
      if (res.code !== 0) {
        counters.failures += 1;
        throw textError(TEXT_ERROR.OCR_FAILED, 'Tesseract could not read this page.', {
          engine: 'tesseract',
          detail: (res.stderr || '').split('\n')[0]
        });
      }
      const words = parseTsv(res.stdout, width || 1, height || 1, {
        minConfidence: 100 * preset.minConfidence
      });
      const assembled = assemble(words);
      counters.pages += 1;
      counters.ms += Date.now() - started;
      return { engine: 'tesseract', ...assembled, words };
    } finally {
      try { fs.unlinkSync(file); } catch (_) { /* already gone */ }
      try { fs.rmdirSync(dir); } catch (_) { /* not empty or already gone */ }
    }
  }

  function stats() {
    return {
      ...counters,
      averageMs: counters.pages ? Math.round((counters.ms / counters.pages) * 10) / 10 : 0
    };
  }

  return {
    probe,
    recognize,
    stats,
    resetProbe() { probePromise = null; },
    get qualities() { return Object.keys(OCR_QUALITY); }
  };
}

module.exports = { createOcrEngine, OCR_QUALITY };