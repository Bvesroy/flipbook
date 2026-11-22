/**
 * Feature 3 benchmark: native text detection, geometry, search and OCR fallback.
 *
 * Every number here is measured on this machine at run time and written to
 * results/text.json. Nothing is estimated: if a stage cannot run (no OCR engine,
 * missing fixture) the row is omitted and the reason is recorded, so a missing
 * measurement never becomes a fabricated one.
 *
 * Run with the Electron-as-node binary the other benchmarks use:
 *
 *   ELECTRON_RUN_AS_NODE=1 ./node_modules/electron/dist/Electron.app/Contents/MacOS/Electron \
 *     benchmarks/text/bench.js
 *
 *   npm run bench:text
 *
 * Writes results/text.json and prints a markdown table; `npm run bench:text:report`
 * regenerates docs/benchmarks/text-engine.md from that file.
 */

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { createTextEngine } = require('../../main/text/engine');
const { createOcrEngine } = require('../../main/text/ocr');
const { createPngRenderer, loadPdfjs } = require('../../main/text/render');
const { classifyPage } = require('../../main/text/classify');
const { wordsFromPage } = require('../../main/text/geometry');
const { percentiles, round } = require('../thumbnails/lib');

const RESULTS_DIR = path.join(__dirname, 'results');
const FIXTURES = path.join(__dirname, '..', 'thumbnails', '.fixtures');

function fixture(name) {
  const file = path.join(FIXTURES, `${name}.pdf`);
  return fs.existsSync(file) ? file : null;
}

async function timeIt(fn) {
  const t0 = process.hrtime.bigint();
  const value = await fn();
  return { ms: Number(process.hrtime.bigint() - t0) / 1e6, value };
}

async function sample(times) {
  const list = [];
  for (const fn of times) list.push((await timeIt(fn)));
  return list;
}

function makeWorkspace(label) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), `flipbook-text-bench-${label}-`));
  const userData = path.join(root, 'userData');
  fs.mkdirSync(userData, { recursive: true });
  return { root, userData, cleanup: () => fs.rmSync(root, { recursive: true, force: true }) };
}

/** Render a page to PNG with the same renderer the application uses, so OCR
 *  timing includes the raster cost the user actually pays. */
function makeRenderer() {
  const render = createPngRenderer();
  if (!render) return null;
  return async (page, scale) => {
    const viewport = page.getViewport({ scale });
    const png = await render(page, scale);
    return { png, width: Math.ceil(viewport.width), height: Math.ceil(viewport.height) };
  };
}

// ------------------------------------------------------------------ stages --

/** Cold extraction over a whole document, then a repeat read of the same pages. */
async function benchNative(file, label) {
  const ws = makeWorkspace(`native-${label}`);
  const engine = createTextEngine({ userDataPath: ws.userData, logger: () => {} });
  try {
    await engine.openBook({ bookId: 'doc', filePath: file });
    // The document length is learned from the first parse; read page 1 to learn
    // it, then measure the rest.
    const first = await engine.page('doc', 1, { ocr: 'never' });
    const total = first.n ? engine.stats().documents[0].pageCount : 1;
    const pages = first.n ? Math.min(total, 12) : 1;

    const cold = [];
    for (let n = 1; n <= pages; n++) {
      const r = await timeIt(() => engine.page('doc', n, { ocr: 'never' }));
      cold.push(r.ms);
      if (r.value.fromCache) cold.pop(); // a cached page is not a cold read
    }
    const warm = [];
    for (let n = 1; n <= pages; n++) {
      const r = await timeIt(() => engine.page('doc', n, { ocr: 'never' }));
      warm.push(r.ms);
    }
    const records = [];
    for (let n = 1; n <= pages; n++) records.push(await engine.page('doc', n, { ocr: 'never' }));
    const chars = records.reduce((sum, p) => sum + p.text.length, 0);
    const items = records.reduce((sum, p) => sum + p.items.length, 0);
    const stats = engine.stats();
    return {
      fixture: label,
      pageCount: engine.stats().documents[0].pageCount,
      pages,
      chars,
      items,
      coldMs: percentiles(cold),
      warmMs: percentiles(warm),
      msPerPage: round(cold.reduce((a, b) => a + b, 0) / Math.max(1, cold.length)),
      pageBytes: stats.pageCache.bytes,
      ocrPages: stats.ocrPages
    };
  } finally {
    await engine.closeBook('doc').catch(() => {});
    engine && ws.cleanup();
  }
}

/** The second process opening the same document: does the disk cache pay off? */
async function benchResume(file, label) {
  const ws = makeWorkspace(`resume-${label}`);
  try {
    const first = createTextEngine({ userDataPath: ws.userData, logger: () => {} });
    await first.openBook({ bookId: 'doc', filePath: file });
    await first.page('doc', 1, { ocr: 'never' });
    await first.closeBook('doc');

    const second = createTextEngine({ userDataPath: ws.userData, logger: () => {} });
    const opened = await second.openBook({ bookId: 'doc', filePath: file });
    const read = await timeIt(() => second.page('doc', 1, { ocr: 'never' }));
    await second.closeBook('doc');
    return {
      fixture: label,
      manifestResumed: Boolean(opened.cachedPages),
      cachedPages: opened.cachedPages,
      firstReadMs: round(read.ms),
      fromCache: Boolean(read.value && read.value.fromCache)
    };
  } finally {
    ws.cleanup();
  }
}

/** Classification cost per page, measured on already-extracted records. */
async function benchClassify(file, label) {
  const ws = makeWorkspace(`classify-${label}`);
  const engine = createTextEngine({ userDataPath: ws.userData, logger: () => {} });
  try {
    await engine.openBook({ bookId: 'doc', filePath: file });
    const page = await engine.page('doc', 1, { ocr: 'never' });
    const total = Math.min(engine.stats().documents[0].pageCount || 1, 8);
    const records = [page];
    for (let n = 2; n <= total; n++) records.push(await engine.page('doc', n, { ocr: 'never' }));
    const times = [];
    for (const record of records) {
      const r = await timeIt(() => classifyPage(record, { imageArea: record.classify?.facts?.imageArea ?? 0, ops: 0 }));
      times.push(r.ms);
    }
    return { fixture: label, pages: records.length, ms: percentiles(times) };
  } finally {
    await engine.closeBook('doc').catch(() => {});
    ws.cleanup();
  }
}

/** Selection latency: word, sentence and paragraph at real offsets. */
async function benchSelection(file, label) {
  const ws = makeWorkspace(`select-${label}`);
  const engine = createTextEngine({ userDataPath: ws.userData, logger: () => {} });
  try {
    await engine.openBook({ bookId: 'doc', filePath: file });
    const page = await engine.page('doc', 1, { ocr: 'never' });
    const words = wordsFromPage(page);
    if (!words.length) return null;
    const offsets = words.slice(0, Math.min(40, words.length)).map((w) => w.start);
    const out = {};
    for (const unit of ['word', 'sentence', 'paragraph']) {
      const times = [];
      for (const offset of offsets) {
        const r = await timeIt(() => engine.selectUnit('doc', { page: 1, offset, unit }));
        if (r.value) times.push(r.ms);
      }
      out[unit] = percentiles(times);
    }
    const quote = page.text.slice(words[0].start, Math.min(page.text.length, words[0].start + 60));
    const q = await timeIt(() => engine.selectQuote('doc', { page: 1, quote }));
    out.quoteMs = round(q.ms);
    out.words = words.length;
    return out;
  } finally {
    await engine.closeBook('doc').catch(() => {});
    ws.cleanup();
  }
}

/** First search (eager, partial) versus a search against a finished index. */
async function benchSearch(file, label) {
  const ws = makeWorkspace(`search-${label}`);
  const engine = createTextEngine({ userDataPath: ws.userData, logger: () => {} });
  try {
    await engine.openBook({ bookId: 'doc', filePath: file });
    await engine.page('doc', 1, { ocr: 'never' });
    const total = Math.min(engine.stats().documents[0].pageCount || 1, 12);
    const words = [];
    for (let n = 1; n <= total; n++) {
      const p = await engine.page('doc', n, { ocr: 'never' });
      const found = (p.text.match(/[A-Za-z]{6,}/g) || []).slice(0, 5);
      words.push(...found);
    }
    const query = words[Math.min(3, words.length - 1)] || 'the';
    const first = await timeIt(() => engine.search('doc', query, { limit: 20 }));
    // Wait for the background build the first search started.
    const buildStart = process.hrtime.bigint();
    while (!engine.indexState('doc').ready) {
      await new Promise((r) => setTimeout(r, 25));
      if (Number(process.hrtime.bigint() - buildStart) / 1e6 > 60000) break;
    }
    const buildMs = Number(process.hrtime.bigint() - buildStart) / 1e6;
    const steady = [];
    for (let i = 0; i < 5; i++) {
      const r = await timeIt(() => engine.search('doc', query, { limit: 20 }));
      steady.push(r.ms);
    }
    return {
      fixture: label,
      query,
      firstSearchMs: round(first.ms),
      firstPartial: Boolean(first.value && first.value.partial),
      firstHits: first.value ? first.value.hits : 0,
      backgroundBuildMs: round(buildMs),
      steadyMs: percentiles(steady),
      indexedPages: engine.indexState('doc').pages
    };
  } finally {
    await engine.closeBook('doc').catch(() => {});
    ws.cleanup();
  }
}

/** Probe cost, then OCR of one scanned page at each quality preset.
 *
 * The fixture is generated by `make-fixture.js`: a paragraph drawn as a raster
 * with no text layer, which is what a scan looks like to the classifier. Every
 * preset is run three times after a warm-up, because Vision pays a one-off model
 * load on the first accurate request and a single sample would report that as the
 * steady-state cost.
 */
async function benchOcr(label) {
  const fixturePath = path.join(__dirname, '.fixtures', 'scanned-text.pdf');
  if (!fs.existsSync(fixturePath)) {
    return { available: false, reason: 'scanned fixture missing (run benchmarks/text/make-fixture.js)' };
  }
  const ws = makeWorkspace(`ocr-${label}`);
  const render = makeRenderer();
  if (!render) return { available: false, reason: 'no canvas implementation' };
  const engine = createOcrEngine({ userDataPath: ws.userData, logger: () => {}, languages: ['en'] });
  try {
    const probe = await timeIt(() => engine.probe());
    const probeWarm = await timeIt(() => engine.probe());
    if (!probe.value || !probe.value.available) {
      return { available: false, reason: (probe.value && probe.value.reason) || 'no engine' };
    }
    const pdfjs = loadPdfjs();
    const data = new Uint8Array(fs.readFileSync(fixturePath));
    const doc = await pdfjs.getDocument({
      data,
      disableFontFace: true,
      standardFontDataUrl: require('../../main/text/native').STANDARD_FONTS_DIR
    }).promise;
    try {
      const page = await doc.getPage(1);
      const viewport = page.getViewport({ scale: 2 });
      const rendered = await timeIt(() => render(page, 2));
      const out = {
        available: true,
        engine: probe.value.engine,
        probeMs: round(probe.ms),
        probeWarmMs: round(probeWarm.ms),
        renderMs: round(rendered.ms),
        presets: {}
      };
      // Warm-up: the first Vision request loads its model.
      const warm = await timeIt(() => engine.recognize(rendered.value.png, {
        width: rendered.value.width, height: rendered.value.height, quality: 'fast'
      }));
      out.firstRunMs = round(warm.ms);
      out.words = warm.value && warm.value.words ? warm.value.words.length : 0;
      out.chars = warm.value && warm.value.text ? warm.value.text.length : 0;
      out.sample = warm.value ? warm.value.text.slice(0, 48) : '';
      for (const quality of ['fast', 'balanced', 'accurate']) {
        const samples = [];
        let last = null;
        for (let i = 0; i < 3; i++) {
          const r = await timeIt(() => engine.recognize(rendered.value.png, {
            width: rendered.value.width, height: rendered.value.height, quality
          }));
          samples.push(r.ms);
          last = r.value;
        }
        out.presets[quality] = {
          ...percentiles(samples),
          words: last && last.words ? last.words.length : 0,
          chars: last && last.text ? last.text.length : 0,
          conf: last && Number.isFinite(last.conf) ? round(last.conf, 3) : null
        };
      }
      return out;
    } finally {
      await doc.destroy();
    }
  } finally {
    ws.cleanup();
  }
}

// ------------------------------------------------------------------ runner --

async function main() {
  fs.mkdirSync(RESULTS_DIR, { recursive: true });
  const started = new Date();
  const results = {
    version: 1,
    generatedAt: started.toISOString(),
    platform: `${process.platform} ${process.arch}`,
    node: process.version,
    electron: process.versions && process.versions.electron ? process.versions.electron : null,
    stages: {},
    skipped: []
  };

  const plan = [
    ['native', fixture('standard'), () => benchNative(fixture('standard'), 'standard')],
    ['nativeLarge', fixture('large'), () => benchNative(fixture('large'), 'large')],
    ['resume', fixture('standard'), () => benchResume(fixture('standard'), 'standard')],
    ['classify', fixture('standard'), () => benchClassify(fixture('standard'), 'standard')],
    ['selection', fixture('standard'), () => benchSelection(fixture('standard'), 'standard')],
    ['search', fixture('standard'), () => benchSearch(fixture('standard'), 'standard')],
    ['searchLarge', fixture('large'), () => benchSearch(fixture('large'), 'large')],
    ['ocr', path.join(__dirname, '.fixtures', 'scanned-text.pdf'), () => benchOcr('scanned')]
  ];

  for (const [key, file, fn] of plan) {
    if (!file || !fs.existsSync(file)) {
      results.skipped.push({ stage: key, reason: `fixture ${file ? path.basename(file) : 'unknown'} not installed` });
      process.stdout.write(`skip ${key}: fixture missing\n`);
      continue;
    }
    const t0 = process.hrtime.bigint();
    const value = await fn();
    const ms = Number(process.hrtime.bigint() - t0) / 1e6;
    if (value == null) {
      results.skipped.push({ stage: key, reason: 'no measurable input' });
      continue;
    }
    results.stages[key] = { ...value, totalMs: round(ms) };
    process.stdout.write(`done ${key} (${round(ms)} ms)\n`);
  }

  const file = path.join(RESULTS_DIR, 'text.json');
  fs.writeFileSync(file, JSON.stringify(results, null, 2));
  process.stdout.write(`\nwrote ${path.relative(process.cwd(), file)}\n\n`);
  process.stdout.write(renderTable(results));
  return results;
}

function row(name, value) {
  return `| ${name} | ${value} |`;
}

function renderTable(results) {
  const s = results.stages;
  const lines = [];
  lines.push('| Stage | Measurement |');
  lines.push('| --- | --- |');
  if (s.native) {
    lines.push(row('Native extraction (cold)', `${s.native.coldMs.p50} ms p50 / ${s.native.coldMs.p95} ms p95 over ${s.native.pages} pages`));
    lines.push(row('Native extraction (memory hit)', `${s.native.warmMs.p50} ms p50`));
    lines.push(row('Text per page', `${s.native.chars} chars, ${s.native.items} items`));
  }
  if (s.resume) {
    lines.push(row('Disk cache resume', `${s.resume.firstReadMs} ms, fromCache=${s.resume.fromCache}`));
  }
  if (s.classify) {
    lines.push(row('Page classification', `${s.classify.ms.p50} ms p50`));
  }
  if (s.selection) {
    lines.push(row('Select word', `${s.selection.word.p50} ms p50`));
    lines.push(row('Select sentence', `${s.selection.sentence.p50} ms p50`));
    lines.push(row('Select paragraph', `${s.selection.paragraph.p50} ms p50`));
  }
  if (s.search) {
    lines.push(row('First search (partial index)', `${s.search.firstSearchMs} ms, ${s.search.firstHits} hits`));
    lines.push(row('Search, warm index', `${s.search.steadyMs.p50} ms p50`));
    lines.push(row('Background index build', `${s.search.backgroundBuildMs} ms for ${s.search.indexedPages} pages`));
  }
  if (s.ocr && s.ocr.available) {
    lines.push(row('OCR probe (cold, compiles helper)', `${s.ocr.probeMs} ms (${s.ocr.engine})`));
    lines.push(row('OCR probe (cached)', `${s.ocr.probeWarmMs} ms`));
    lines.push(row('Page raster (2x)', `${s.ocr.renderMs} ms`));
    lines.push(row('OCR first request', `${s.ocr.firstRunMs} ms, ${s.ocr.words} words`));
    for (const [preset, value] of Object.entries(s.ocr.presets || {})) {
      lines.push(row(`OCR page, ${preset}`, `${value.p50} ms p50, ${value.words} words, conf ${value.conf}`));
    }
  } else if (s.ocr) {
    lines.push(row('OCR', `unavailable: ${s.ocr.reason}`));
  }
  if (results.skipped.length) {
    lines.push(row('Skipped', results.skipped.map((x) => `${x.stage}: ${x.reason}`).join('; ')));
  }
  return `${lines.join('\n')}\n`;
}

module.exports = { main, renderTable };

if (require.main === module) {
  main().catch((err) => {
    process.stderr.write(`${err && err.stack ? err.stack : err}\n`);
    process.exitCode = 1;
  });
}