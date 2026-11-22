/* ============================================================================
   Reader mode without a browser tab.

   The embedded browser is the normal way to look at a page, but it is a heavy
   object: one per window, with a session, a renderer process and cookies. When
   the reader only wants the words — to quote a paragraph into the assistant, or
   to keep a page next to a book while the network is down — fetching the HTML in
   the main process and extracting text is cheaper, safer and testable.

   Two rules:

     - the page is never rendered. The result is plain text assembled from block
       elements, so no script from the page can run in the app;
     - the fetch is bounded (bytes, time, redirects) and the extraction is done
       with a small tag walker rather than a dependency, because this module must
       behave the same on every OS and in tests with a fake fetch.
   ========================================================================== */

const { READ_LIMITS } = require('./constants');

const BLOCK_TAGS = new Set([
  'p', 'div', 'section', 'article', 'header', 'footer', 'main', 'aside', 'nav',
  'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'li', 'tr', 'br', 'blockquote', 'pre',
  'figcaption', 'dd', 'dt'
]);

const SKIP_TAGS = new Set(['script', 'style', 'noscript', 'template', 'svg', 'iframe', 'canvas', 'form', 'nav', 'aside']);

function decodeEntities(text) {
  return String(text || '')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&mdash;/gi, '—')
    .replace(/&ndash;/gi, '–')
    .replace(/&hellip;/gi, '…')
    .replace(/&#(\d+);/g, (m, code) => {
      const n = Number(code);
      return Number.isFinite(n) && n > 0 && n < 0x110000 ? String.fromCodePoint(n) : m;
    })
    .replace(/&#x([0-9a-f]+);/gi, (m, hex) => {
      const n = parseInt(hex, 16);
      return Number.isFinite(n) && n > 0 && n < 0x110000 ? String.fromCodePoint(n) : m;
    });
}

/**
 * HTML to readable text.
 *
 * Deliberately not a parser: this walks tags once, keeps text nodes, skips
 * `script`/`style`/`nav`, and turns block boundaries into blank lines. It never
 * builds markup, so there is nothing to sanitise downstream.
 */
function extractText(html, { maxChars = READ_LIMITS.maxChars } = {}) {
  const source = String(html || '');
  const pieces = [];
  const stack = [];
  let i = 0;
  let skipping = 0;

  const push = (text) => {
    if (skipping) return;
    const clean = text.replace(/\s+/g, ' ');
    if (clean.trim()) pieces.push(clean);
  };

  while (i < source.length) {
    const lt = source.indexOf('<', i);
    if (lt === -1) {
      push(decodeEntities(source.slice(i)));
      break;
    }
    if (lt > i) push(decodeEntities(source.slice(i, lt)));

    const gt = source.indexOf('>', lt);
    if (gt === -1) break;
    const tagText = source.slice(lt + 1, gt).trim();

    if (tagText.startsWith('!--')) {
      i = gt + 1;
      continue;
    }

    const closing = tagText.startsWith('/');
    const nameMatch = /^\/?\s*([a-zA-Z0-9:-]+)/.exec(tagText);
    const name = nameMatch ? nameMatch[1].toLowerCase() : '';
    const selfClosing = /\/$/.test(tagText) || ['br', 'hr', 'img', 'meta', 'link', 'input'].includes(name);

    if (name && !selfClosing) {
      if (closing) {
        const at = stack.lastIndexOf(name);
        if (at !== -1) {
          stack.splice(at);
          if (SKIP_TAGS.has(name)) skipping = Math.max(0, skipping - 1);
        }
      } else {
        stack.push(name);
        if (SKIP_TAGS.has(name)) skipping += 1;
      }
    }

    if (!closing && BLOCK_TAGS.has(name)) pieces.push('\n\n');
    if (!closing && name === 'li') pieces.push('\n• ');

    i = gt + 1;
    if (pieces.join('').length > maxChars * 2) break;
  }

  const text = pieces
    .join('')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n[ \t]+/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();

  const clipped = text.length > maxChars ? `${text.slice(0, maxChars).trimEnd()}…` : text;
  return { text: clipped, truncated: text.length > maxChars, chars: clipped.length };
}

function titleOf(html) {
  const match = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(String(html || ''));
  return match ? decodeEntities(match[1]).replace(/\s+/g, ' ').trim() : '';
}

function descriptionOf(html) {
  const match = /<meta[^>]+name=["']description["'][^>]*content=["']([^"']*)["']/i.exec(String(html || ''))
    || /<meta[^>]+property=["']og:description["'][^>]*content=["']([^"']*)["']/i.exec(String(html || ''));
  return match ? decodeEntities(match[1]).replace(/\s+/g, ' ').trim() : '';
}

function createReader({
  fetchImpl = globalThis.fetch,
  maxBytes = READ_LIMITS.maxBytes,
  timeoutMs = READ_LIMITS.timeoutMs,
  log = () => {}
} = {}) {
  async function read(url) {
    const target = /^https?:\/\//i.test(String(url || '')) ? String(url) : null;
    if (!target) return { ok: false, error: 'That is not a page I can read.' };

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const res = await fetchImpl(target, {
        signal: controller.signal,
        redirect: 'follow',
        headers: {
          // Identify honestly. Some publishers answer a bare fetch with a
          // consent wall; a text-only request avoids most of that.
          'user-agent': 'Flipbook/0.1 (reader mode; +https://github.com/flipbook)',
          accept: 'text/html,application/xhtml+xml,text/plain;q=0.9,*/*;q=0.5',
          'accept-language': 'en'
        }
      });
      if (!res.ok) {
        return { ok: false, error: `That page answered ${res.status}.`, status: res.status };
      }
      const type = String(res.headers && res.headers.get ? res.headers.get('content-type') || '' : '');
      const body = await res.text();
      if (body.length > maxBytes) {
        return { ok: false, error: 'That page is too large to read here.' };
      }
      if (/text\/plain/i.test(type)) {
        const text = body.slice(0, READ_LIMITS.maxChars).trim();
        return { ok: true, url: target, title: '', description: '', text, chars: text.length, truncated: body.length > READ_LIMITS.maxChars };
      }
      const extracted = extractText(body);
      return {
        ok: true,
        url: target,
        title: titleOf(body),
        description: descriptionOf(body),
        text: extracted.text,
        chars: extracted.chars,
        truncated: extracted.truncated
      };
    } catch (err) {
      const aborted = err && (err.name === 'AbortError' || err.code === 'ABORT_ERR');
      log(`[discovery] read failed ${target.slice(0, 80)}: ${err && err.message}`);
      return { ok: false, error: aborted ? 'That page took too long to answer.' : (err && err.message) || 'That page could not be read.' };
    } finally {
      clearTimeout(timer);
    }
  }

  return { read, extractText, titleOf, descriptionOf, decodeEntities };
}

module.exports = { createReader, extractText, decodeEntities, titleOf, READ_LIMITS };
