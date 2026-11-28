/* ============================================================================
   Local Deep Research bridge — run exporter.

   createExporter({ service, store, fsModule }) ->
     { markdown(runId), pdf(runId), save(runId, format, dir) }

   Design rules (from docs/ldr-v2-contract.md:56-60 and the swarm task):

   * Everything is rendered from the stored run returned by service.getRun().
     No paper, URL, score, date or snippet is ever invented. A field that is
     absent is printed as "Not recorded" / "no ... were recorded".
   * markdown() resolves to the document TEXT (the verification harness slices
     the result), never to an envelope, and never throws or rejects.
   * pdf() does not hand-roll a PDF. It lazily probes main/export-pdf.js for a
     function that can actually render text/markdown to a PDF. The existing
     exportAnnotatedPdf() flattens ink onto an existing PDF and is therefore
     NOT suitable here, so an honest `unavailable` envelope is returned.
   * save() writes through the injected fsModule using a sanitised filename and
     a temp-file + rename so a reader never observes a partial document.
   * CommonJS, Node built-ins only, no new dependencies, no Electron/DOM.
   ========================================================================== */

'use strict';

const path = require('node:path');

// The shared contract module is pure and local; still probe it defensively so
// this file can be required in isolation during a swarm build.
let contracts = null;
try {
  contracts = require('../contracts');
} catch (_) {
  contracts = null;
}

const CODES = (contracts && contracts.CODES) || {
  invalid: 'invalid',
  notFound: 'not-found',
  blocked: 'blocked',
  unavailable: 'unavailable',
  error: 'error'
};

function ok(value) {
  return contracts && typeof contracts.ok === 'function'
    ? contracts.ok(value)
    : { ok: true, value };
}

function fail(error, code) {
  if (contracts && typeof contracts.fail === 'function') {
    return contracts.fail(error, code);
  }
  const message = error && error.message ? error.message : String(error || 'The request failed.');
  return { ok: false, error: message, code: code || (error && error.code) || CODES.error };
}

/* ------------------------------------------------------------------ helpers */

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/** First argument that is not undefined, null or the empty string. */
function firstDefined(...values) {
  for (const value of values) {
    if (value !== undefined && value !== null && value !== '') return value;
  }
  return undefined;
}

function asText(raw) {
  if (raw === undefined || raw === null) return '';
  if (typeof raw === 'string') return raw;
  if (typeof raw === 'number' || typeof raw === 'boolean') return String(raw);
  try {
    return JSON.stringify(raw);
  } catch (_) {
    return String(raw);
  }
}

/** Filename-safe fragment derived from a real run id; never contains a slash. */
function safeId(raw) {
  const text = asText(raw).trim();
  return text.replace(/[^A-Za-z0-9._-]+/g, '_').replace(/^[._]+/, '').slice(0, 80);
}

function safeFilename(runId) {
  return `ldr-${safeId(runId) || 'run'}`;
}

/** Escape text for use inside a Markdown table cell. */
function mdCell(raw) {
  return asText(raw)
    .replace(/\\/g, '\\\\')
    .replace(/\|/g, '\\|')
    .replace(/\r?\n/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/** Escape text for inline prose (headings, list items). */
function mdInline(raw) {
  return asText(raw).replace(/\r?\n/g, ' ').trim();
}

function formatDate(raw) {
  if (raw === undefined || raw === null || raw === '') return 'Not recorded';
  if (typeof raw === 'number') {
    if (!Number.isFinite(raw)) return 'Not recorded';
    try {
      return new Date(raw).toISOString();
    } catch (_) {
      return 'Not recorded';
    }
  }
  const text = String(raw).trim();
  if (!text) return 'Not recorded';
  const numeric = Number(text);
  if (Number.isFinite(numeric) && String(numeric) === text) {
    try {
      return new Date(numeric).toISOString();
    } catch (_) {
      return text;
    }
  }
  return text;
}

/** Validate a source URL through the shared guard; null means "do not link". */
function safeUrl(raw) {
  const text = asText(raw).trim();
  if (!text) return null;
  if (contracts && typeof contracts.assertPublicUrl === 'function') {
    try {
      return contracts.assertPublicUrl(text);
    } catch (_) {
      return null;
    }
  }
  try {
    const parsed = new URL(text);
    if (parsed.protocol === 'http:' || parsed.protocol === 'https:') return parsed.toString();
  } catch (_) { /* not a usable link */ }
  return null;
}

/** A table cell that links only verified public URLs, otherwise plain text. */
function linkCell(raw) {
  const text = asText(raw).trim();
  if (!text) return '(not recorded)';
  const verified = safeUrl(text);
  if (!verified) return `${mdCell(text)} (unverified)`;
  return `[${mdCell(text)}](<${verified.replace(/>/g, '%3E')}>)`;
}

/* --------------------------------------------------------------- run reading */

async function loadRun(service, runId) {
  try {
    if (!service || typeof service.getRun !== 'function') {
      return fail(new Error('Run service is unavailable.'), CODES.unavailable);
    }
    let raw = service.getRun(runId);
    if (raw && typeof raw.then === 'function') raw = await raw;

    // The real service returns a bare sanitized run on success and a fail
    // envelope on error; injected/stub services commonly use { ok, value }.
    if (isPlainObject(raw) && typeof raw.ok === 'boolean') {
      if (!raw.ok) {
        return fail(
          { message: asText(raw.error) || 'Could not load run.', code: raw.code },
          raw.code || CODES.error
        );
      }
      raw = raw.value;
    }
    if (!isPlainObject(raw)) {
      return fail(new Error(`Run ${safeId(runId) || String(runId)} was not found.`), CODES.notFound);
    }
    return ok(raw);
  } catch (error) {
    return fail(error, CODES.error);
  }
}

function resultOf(run) {
  return isPlainObject(run.result) ? run.result : {};
}

function getFindings(run) {
  const value = firstDefined(run.findings, resultOf(run).findings);
  return Array.isArray(value) ? value.filter(isPlainObject) : [];
}

function getSummary(run) {
  const value = firstDefined(run.summary, resultOf(run).summary, resultOf(run).answer, resultOf(run).text);
  return value === undefined ? '' : asText(value);
}

function getSources(run) {
  const value = firstDefined(run.sources, resultOf(run).sources);
  return Array.isArray(value) ? value : [];
}

function getTitle(run) {
  const params = isPlainObject(run.params) ? run.params : {};
  const value = firstDefined(run.query, run.question, run.title, params.query, resultOf(run).query);
  const text = value === undefined ? '' : mdInline(value);
  if (text) return text;
  const id = safeId(run.id);
  return id ? `Research run ${id}` : 'Research run';
}

function getStopReason(run) {
  const value = firstDefined(
    run.stopReason, run.stop_reason, run.reason,
    resultOf(run).stopReason, resultOf(run).reason
  );
  if (value !== undefined && mdInline(value)) return mdInline(value);
  if (run.error) {
    const message = mdInline(isPlainObject(run.error) ? firstDefined(run.error.message, run.error) : run.error);
    if (message) return message;
  }
  if (run.state) return `Final state: ${mdInline(run.state)}`;
  return 'Not recorded';
}

function getDate(run) {
  return formatDate(firstDefined(run.finishedAt, run.createdAt, run.startedAt, run.updatedAt));
}

function sourceCell(raw) {
  if (isPlainObject(raw)) {
    const label = firstDefined(raw.title, raw.name, raw.label, raw.source, raw.url);
    const url = firstDefined(raw.url, raw.link, raw.href);
    if (url !== undefined) return `${mdCell(label === undefined ? '(untitled source)' : label)} — ${linkCell(url)}`;
    return label === undefined ? '(not recorded)' : mdCell(label);
  }
  const text = asText(raw).trim();
  if (!text) return '(not recorded)';
  const verified = safeUrl(text);
  return verified ? linkCell(text) : mdCell(text);
}

/* -------------------------------------------------------------- markdown out */

function renderMarkdown(run) {
  const lines = [];
  const id = safeId(run.id);

  lines.push(`# ${getTitle(run)}`);
  lines.push('');

  lines.push('| Field | Value |');
  lines.push('| --- | --- |');
  lines.push(`| Run ID | ${mdCell(id || 'Not recorded')} |`);
  lines.push(`| Strategy | ${mdCell(firstDefined(run.strategy, '(not recorded)'))} |`);
  lines.push(`| Date | ${mdCell(getDate(run))} |`);
  lines.push(`| Stop reason | ${mdCell(getStopReason(run))} |`);
  lines.push('');

  lines.push('## Summary');
  lines.push('');
  const summary = getSummary(run);
  lines.push(summary ? summary : '_No summary was recorded for this run._');
  lines.push('');

  lines.push('## Findings');
  lines.push('');
  const findings = getFindings(run);
  if (!findings.length) {
    lines.push('_No findings were recorded for this run._');
  } else {
    lines.push('| Title | Source | URL | Snippet |');
    lines.push('| --- | --- | --- | --- |');
    for (const finding of findings) {
      const title = firstDefined(finding.title, finding.name, finding.heading);
      const source = firstDefined(finding.source, finding.engine);
      const url = firstDefined(finding.url, finding.link, finding.href);
      const snippet = firstDefined(finding.snippet, finding.text, finding.content, finding.description);
      lines.push(
        `| ${mdCell(title === undefined ? '(title not recorded)' : title)}` +
        ` | ${mdCell(source === undefined ? '(not recorded)' : source)}` +
        ` | ${linkCell(url)}` +
        ` | ${mdCell(snippet === undefined ? '(not recorded)' : snippet)} |`
      );
    }
  }
  lines.push('');

  lines.push('## Sources');
  lines.push('');
  const sources = getSources(run);
  if (!sources.length) {
    lines.push('_No sources were recorded for this run._');
  } else {
    for (const source of sources) lines.push(`- ${sourceCell(source)}`);
  }
  lines.push('');

  lines.push('## Not included');
  lines.push('');
  lines.push('This export contains only the findings, sources and metadata recorded for this run.');
  lines.push('It does not include full source documents, raw HTTP responses, chat or digest data,');
  lines.push('annotation layers, or the interactive flipbook rendering. Values shown as');
  lines.push('"Not recorded" were absent from the stored run; nothing has been inferred or invented.');
  lines.push('');

  return lines.join('\n');
}

async function buildMarkdown(service, runId) {
  const loaded = await loadRun(service, runId);
  if (!loaded.ok) return loaded;
  return ok(renderMarkdown(loaded.value));
}

/* ------------------------------------------------------------------ pdf out */

const PDF_UNAVAILABLE = 'PDF exporter not available in this build.';

function unavailablePdf() {
  return { ok: false, code: CODES.unavailable, error: PDF_UNAVAILABLE };
}

// Function names that genuinely turn run text/markdown into a PDF. The shipped
// main/export-pdf.js exports exportAnnotatedPdf(), which needs an existing PDF
// plus an annotation sidecar and therefore does NOT qualify.
const SUITABLE_PDF_FACTORIES = [
  'exportRunPdf', 'exportMarkdownPdf', 'markdownToPdf', 'textToPdf',
  'exportTextPdf', 'renderTextPdf', 'pdfFromText', 'fromMarkdown',
  'exportMarkdown', 'generatePdf', 'exportPdf', 'createPdf', 'writePdf'
];

let pdfChecked = false;
let pdfFactory = null;

function findPdfFactory() {
  if (pdfChecked) return pdfFactory;
  pdfChecked = true;
  // Two places can legitimately own a text/markdown -> PDF writer: the app's
  // own exporter (main/export-pdf.js) and this feature's renderer
  // (main/ldr/export/pdf.js, pdf-lib based). The second is preferred when
  // present because it takes the exported document rather than a source PDF.
  const candidates = ['./pdf', '../../export-pdf'];
  for (const candidate of candidates) {
    try {
      const mod = require(candidate);
      if (!mod || (typeof mod !== 'object' && typeof mod !== 'function')) continue;
      for (const name of SUITABLE_PDF_FACTORIES) {
        if (typeof mod[name] === 'function') return (pdfFactory = mod[name]);
      }
      if (typeof mod === 'function' && !/annotat/i.test(mod.name || '')) return (pdfFactory = mod);
    } catch (_) {
      // Not present in this build: try the next candidate.
    }
  }
  pdfFactory = null;
  return pdfFactory;
}

function normalizeDelegateResult(result) {
  if (isPlainObject(result) && typeof result.ok === 'boolean') {
    if (!result.ok) {
      return {
        ok: false,
        code: result.code || CODES.error,
        error: asText(result.error) || 'PDF export failed.'
      };
    }
    return ok(result.value !== undefined ? result.value : result);
  }
  return ok(result);
}

/* ------------------------------------------------------------------ disk out */

function atomicWrite(fs, dir, filename, content, encoding) {
  const directory = String(dir || '.');
  fs.mkdirSync(directory, { recursive: true });
  const finalPath = path.join(directory, filename);
  const tempPath = path.join(
    directory,
    `.${filename}.${process.pid}.${Date.now().toString(36)}.tmp`
  );
  try {
    if (encoding) fs.writeFileSync(tempPath, content, encoding);
    else fs.writeFileSync(tempPath, content);
    fs.renameSync(tempPath, finalPath);
    return finalPath;
  } catch (error) {
    try {
      if (fs.existsSync(tempPath)) fs.unlinkSync(tempPath);
    } catch (_) { /* best-effort cleanup */ }
    throw error;
  }
}

/* ------------------------------------------------------------------- factory */

function createExporter(options = {}) {
  const opts = options && typeof options === 'object' ? options : {};
  const service = opts.service;
  // store is accepted for interface parity; export renders only stored run data
  // and keeps no cache of its own, so it needs no store handle.
  const fs = (opts.fsModule && typeof opts.fsModule.writeFileSync === 'function')
    ? opts.fsModule
    : require('node:fs');

  /** Promise<string> — the rendered document. Never throws or rejects. */
  async function markdown(runId) {
    try {
      const built = await buildMarkdown(service, runId);
      if (built.ok) return built.value;
      return `> Unable to export run ${safeId(runId) || String(runId)}: ${built.error}\n`;
    } catch (error) {
      return `> Unable to export run ${safeId(runId) || String(runId)}: ${(error && error.message) || String(error)}\n`;
    }
  }

  /** Promise<envelope> — delegates to a real PDF writer or reports unavailable. */
  async function pdf(runId) {
    try {
      const factory = findPdfFactory();
      if (!factory) return unavailablePdf();

      const loaded = await loadRun(service, runId);
      if (!loaded.ok) return loaded;
      const document = renderMarkdown(loaded.value);

      let result;
      try {
        result = await factory(document, loaded.value, { runId });
      } catch (_) {
        result = await factory({ markdown: document, run: loaded.value, runId });
      }
      return normalizeDelegateResult(result);
    } catch (error) {
      return fail(error, CODES.error);
    }
  }

  /** Promise<envelope> — atomically write the export into `dir`. */
  async function save(runId, format, dir) {
    try {
      const kind = String(format || 'markdown').toLowerCase();
      if (kind !== 'markdown' && kind !== 'md' && kind !== 'pdf') {
        return fail(new Error(`Unsupported export format: ${String(format)}`), CODES.invalid);
      }

      if (kind === 'pdf') {
        const produced = await pdf(runId);
        if (!produced.ok) return produced;
        const value = produced.value;
        if (Buffer.isBuffer(value)) {
          const filePath = atomicWrite(fs, dir, `${safeFilename(runId)}.pdf`, value);
          return ok({ path: filePath, format: 'pdf', bytes: value.length });
        }
        if (typeof value === 'string' && value) return ok({ path: value, format: 'pdf' });
        if (isPlainObject(value) && firstDefined(value.filePath, value.destPath, value.path) !== undefined) {
          return ok(Object.assign({ format: 'pdf' }, value));
        }
        return ok({ format: 'pdf', value });
      }

      const built = await buildMarkdown(service, runId);
      if (!built.ok) return built;
      const document = built.value;
      const filePath = atomicWrite(fs, dir, `${safeFilename(runId)}.md`, document, 'utf8');
      return ok({
        path: filePath,
        format: 'markdown',
        bytes: Buffer.byteLength(document, 'utf8')
      });
    } catch (error) {
      return fail(error, CODES.error);
    }
  }

  return { markdown, pdf, save };
}

module.exports = { createExporter };
