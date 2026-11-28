/* ============================================================================
   Wikipedia — service.

   The module owns three things and nothing else:
     - searching Wikipedia (through ./client.js);
     - fetching one article's text;
     - rendering that article to a PDF file in a private temp directory, which
       the IPC layer then hands to the ordinary import path so the result is an
       ordinary book: real page count, real cover, real reader.

   It never touches the library store, never writes into the books directory and
   never decides what a book is called in the catalogue. That separation is what
   lets the import behave exactly like a dropped PDF, and what makes this module
   testable with a fake fetch: nothing below writes outside `dir`.
   ========================================================================== */

'use strict';

const os = require('node:os');
const path = require('node:path');
const fsp = require('node:fs/promises');

const { createClient, WikiError } = require('./client');
const { articleToPdf } = require('./pdf');

/** A filename the filesystem will accept, close to the article's own title. */
function safeTitle(raw, fallback = 'Wikipedia article') {
  const text = String(raw == null ? '' : raw)
    .replace(/[\u0000-\u001f<>:"/\\|?*]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    // A leading dot-dot would be an odd name even though no separator survives.
    .replace(/^[.\s]+/, '');
  if (!text) return fallback;
  return text.slice(0, 120).replace(/[. ]+$/, '') || fallback;
}

function createWikipedia(options = {}) {
  const log = typeof options.log === 'function' ? options.log : () => {};
  const now = typeof options.now === 'function' ? options.now : () => new Date();
  const client = createClient({ fetchImpl: options.fetchImpl, log, lang: options.lang, timeoutMs: options.timeoutMs });

  async function search(rawQuery, params = {}) {
    const limit = Number(params.limit);
    return client.search(rawQuery, {
      limit: Number.isFinite(limit) && limit > 0 ? limit : 12,
      lang: params.lang
    });
  }

  async function article(rawTitle, params = {}) {
    return client.article(rawTitle, { lang: params.lang });
  }

  /**
   * Render a fetched article to a PDF in its own temp directory.
   *
   * The caller owns the directory: `cleanup()` removes it, and the IPC layer
   * calls it after the import has copied the file into the library. A render
   * that is never imported leaves one small directory in the system temp space,
   * which is where temp files are supposed to live.
   */
  async function render(doc) {
    if (!doc || !doc.title || !doc.text) {
      throw new WikiError('There is no article text to render.', { code: 'invalid' });
    }
    const bytes = await articleToPdf({
      title: doc.title,
      url: doc.url,
      text: doc.text,
      lang: doc.lang,
      retrievedAt: now()
    });
    const dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'flipbook-wikipedia-'));
    const filePath = path.join(dir, `${safeTitle(doc.title)}.pdf`);
    await fsp.writeFile(filePath, bytes);
    log(`[wikipedia] rendered ${bytes.length} bytes for ${doc.title}`);
    return {
      filePath,
      bytes: bytes.length,
      cleanup: async () => {
        await fsp.rm(dir, { recursive: true, force: true }).catch(() => {});
      }
    };
  }

  function status() {
    return { available: true, engine: 'MediaWiki API', needsKey: false, pdf: 'local (pdf-lib)' };
  }

  return { search, article, render, status };
}

module.exports = { createWikipedia, safeTitle, WikiError };
