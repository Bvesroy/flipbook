/* ============================================================================
   Z-Library: reading the EAPI's JSON.

   Z-Library's mobile API (the "EAPI" the Android client uses) answers in JSON
   over five documented endpoints:

     POST /eapi/user/login           email + password -> user{id, remix_userkey}
     GET  /eapi/user/profile         the account and today's download quota
     POST /eapi/book/search          message, page, limit, extensions[], languages[]
     GET  /eapi/book/{id}/{hash}     one book's full record
     GET  /eapi/book/{id}/{hash}/file  redirects to the file itself

   The documentation is unofficial (baroxyton/zlibrary-eapi-documentation) and
   the field names below were cross-checked against four independent open-source
   clients — sertraline/zlibrary, bipinkrish/Zlibrary-API, heartleo/zlib and the
   balldk browser extension — because they disagree in exactly the places that
   matter:

     - a search response carries its books under `books`, and some gateways
       answer with `ebooks` instead. Both are read;
     - `filesize` is a byte count in the Android model and a human string
       ("23.46 MB") in the web responses. Both are parsed to bytes, and an
       unparseable size stays `null` rather than becoming `0`;
     - a failure is sometimes `{success: 0, error: "..."}`, sometimes a
       `validationError` object, and sometimes an HTTP error with an HTML body.
       All three are classified here so the UI can name what happened.

   Nothing in this file throws on a malformed payload: a record that cannot be
   identified is dropped, and a response that is not the documented shape is
   reported as `invalid` instead of being half-read.
   ========================================================================== */

const { cleanText, safeInt, safeBookId, safeHash, safeFormat, safeCoverUrl, safeLanguage } = require('./sanitize');

/** The error sentences Z-Library actually returns, mapped to a vocabulary. */
const MESSAGE_CODES = [
  [/daily limit|download limit|more than \d+ (?:books|downloads)|quota/i, 'quota'],
  [/authorization failed|not authorized|please (?:sign|log)[ -]?in|session (?:expired|invalid)|invalid.*(?:key|token)/i, 'auth'],
  [/wrong (?:email|password)|incorrect (?:email|password)|invalid (?:email|password|credentials|login)/i, 'auth'],
  [/invalid.*(?:id|hash|book)|book not found|not found/i, 'notfound'],
  [/captcha|diamwall|verify you are human|access denied|forbidden/i, 'blocked'],
  [/too many requests|rate limit/i, 'blocked']
];

/** Classify a sentence a mirror wrote into a code the app speaks. */
function classifyMessage(text) {
  const value = String(text == null ? '' : text);
  for (const [pattern, code] of MESSAGE_CODES) {
    if (pattern.test(value)) return code;
  }
  return 'error';
}

/** Bytes from a number, a numeric string, or "23.46 MB" / "1,234,567". */
function sizeBytes(value) {
  if (value === null || value === undefined) return null;
  if (typeof value === 'number') return Number.isFinite(value) && value >= 0 ? Math.trunc(value) : null;
  const text = String(value).trim();
  if (!text) return null;
  const human = /^([\d.,]+)\s*(B|KB|MB|GB|TB)$/i.exec(text);
  if (human) {
    const amount = Number(human[1].replace(/,/g, ''));
    if (!Number.isFinite(amount) || amount < 0) return null;
    const unit = human[2].toUpperCase();
    const scale = unit === 'TB' ? 1024 ** 4 : unit === 'GB' ? 1024 ** 3 : unit === 'MB' ? 1024 ** 2 : unit === 'KB' ? 1024 : 1;
    return Math.round(amount * scale);
  }
  const digits = text.replace(/[^0-9]/g, '');
  if (!digits) return null;
  const n = Number(digits);
  return Number.isFinite(n) ? n : null;
}

/** A year from `year`, `date` or `issue_date`, or null. Null is not 1970. */
function yearOf(raw) {
  for (const candidate of [raw.year, raw.date, raw.issue_year, raw.publication_year]) {
    if (candidate === null || candidate === undefined || candidate === '') continue;
    const match = String(candidate).match(/(1[4-9]\d{2}|20\d{2}|21\d{2})/);
    if (match) return Number(match[1]);
  }
  return null;
}

/** Authors may arrive as a string, a list of strings, or a list of objects. */
function authorsOf(raw) {
  const value = raw.authors || raw.author || null;
  if (!value) return [];
  const list = Array.isArray(value) ? value : String(value).split(/\s*;\s*|\s+\band\b\s+/i);
  const out = [];
  const seen = new Set();
  for (const entry of list) {
    const name = cleanText(typeof entry === 'object' && entry ? entry.author || entry.name : entry, 120);
    if (!name) continue;
    const key = name.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(name);
    if (out.length >= 24) break;
  }
  return out;
}

/**
 * One book, in the shape the rest of Flipbook reads.
 *
 * A record with no valid id cannot be addressed again, and a record with no
 * title cannot be shown, so both are requirements. Everything else degrades to
 * null, which the normaliser already treats as "the source did not say".
 */
function normalizeBook(raw, { domain = null } = {}) {
  if (!raw || typeof raw !== 'object') return null;
  const id = safeBookId(raw.id || raw.book_id || raw.bookId);
  if (!id) return null;
  const detail = raw.book && typeof raw.book === 'object' ? raw.book : raw;
  const hash = safeHash(detail.hash || detail.file_hash || raw.hash) || null;
  const title = cleanText(detail.title || detail.name || detail.book_title, 400);
  if (!title) return null;
  const extension = safeFormat(
    detail.extension || detail.format || detail.file_type ||
    (typeof detail.download === 'string' ? detail.download.split('.').pop() : '')
  );
  const cover = safeCoverUrl(detail.cover || detail.cover_url || detail.image);
  // The EAPI reports ISBN-13 and ISBN-10 in one comma-separated `identifier`
  // field. Gluing them together would invent a 23-digit "ISBN", so only the
  // first token is kept — the identifier, not a concatenation of two.
  const isbn = (cleanText(detail.isbn || detail.isbn13 || detail.isbn_13 || detail.identifier, 64)
    .split(/[,;\s]+/)
    .find(Boolean) || '')
    .replace(/[^0-9Xx-]/g, '') || null;

  return {
    id,
    hash,
    title,
    authors: authorsOf(detail),
    year: yearOf(detail),
    publisher: cleanText(detail.publisher, 200) || null,
    language: safeLanguage(detail.language) || null,
    extension,
    sizeBytes: sizeBytes(detail.filesize || detail.file_size || detail.size),
    pages: safeInt(detail.pages || detail.page_count, { max: 20000 }) || null,
    isbn,
    description: cleanText(detail.description || detail.annotation || detail.summary, 6000) || null,
    categories: categoryList(detail.categories),
    coverUrl: cover,
    // The catalogue page a reader can open in a browser. `href` is the canonical
    // form the mirror itself returns (it carries a short token), and a bare
    // /book/<id> is only a fallback. Never a download address: the file address
    // is resolved separately, by the client, for an authenticated account.
    landingUrl: recordHref(detail, domain, id),
    // Z-Library's own online reader, offered as a link. It is a normal https
    // address, opened in the browser, never an embedded page.
    readOnlineUrl: safeCoverUrl(detail.readOnlineUrl) || null,
    kind: /article|paper/i.test(String(detail.content_type || '')) ? 'article' : 'book'
  };
}

/** Categories arrive as a list, or as `{id: label}` from the search endpoint. */
function categoryList(value) {
  if (Array.isArray(value)) {
    return value.map((entry) => cleanText(entry && entry.title ? entry.title : entry, 80)).filter(Boolean).slice(0, 8);
  }
  if (value && typeof value === 'object') {
    return Object.values(value).map((entry) => cleanText(entry, 80)).filter(Boolean).slice(0, 8);
  }
  return cleanText(value, 200);
}

/** The record page, only when the mirror itself supplied an https one. */
function recordHref(detail, domain, id) {
  const href = safeCoverUrl(detail.href);
  if (href) return href;
  return domain && id ? `https://${domain}/book/${id}` : null;
}

/** `{success: 1, books: [...]}` or `{success: 0, error: "..."}`. */
function parseSearch(json, options = {}) {
  if (!json || typeof json !== 'object') return { ok: false, code: 'invalid', message: 'The search answer was not JSON.' };
  if (json.success === 0 || json.success === '0') {
    const message = cleanText(json.error || json.message || 'The search was refused.', 300);
    return { ok: false, code: classifyMessage(message), message };
  }
  const list = Array.isArray(json.books) ? json.books : Array.isArray(json.ebooks) ? json.ebooks : null;
  if (!list) return { ok: false, code: 'invalid', message: 'The search answer had no book list.' };

  const books = [];
  const seen = new Set();
  for (const entry of list) {
    const book = normalizeBook(entry, options);
    if (!book || seen.has(book.id)) continue;
    seen.add(book.id);
    books.push(book);
  }
  const pagination = json.pagination && typeof json.pagination === 'object' ? json.pagination : {};
  return {
    ok: true,
    books,
    page: safeInt(pagination.current_page || pagination.current || pagination.page || json.page) || 1,
    totalPages: safeInt(pagination.total_pages || pagination.pages) || null,
    totalItems: safeInt(pagination.total_items || pagination.total || json.total) || null
  };
}

/** One book from `/eapi/book/{id}/{hash}`. */
function parseBook(json, options = {}) {
  if (!json || typeof json !== 'object') return { ok: false, code: 'invalid', message: 'The book answer was not JSON.' };
  if (json.success === 0 || json.success === '0') {
    const message = cleanText(json.error || json.message || 'That book could not be read.', 300);
    return { ok: false, code: classifyMessage(message), message };
  }
  const book = normalizeBook(json.book || json, options);
  if (!book) return { ok: false, code: 'invalid', message: 'That book record had no id or no title.' };
  return { ok: true, book };
}

/**
 * The account behind a login or profile answer.
 *
 * `remix_userkey` is the account credential. It is returned to the caller so the
 * service can keep it in memory for the session — it is never written to a log,
 * a row or a renderer payload, and this function does not print it.
 */
function parseUser(json) {
  if (!json || typeof json !== 'object') return { ok: false, code: 'invalid', message: 'The account answer was not JSON.' };
  if (json.success === 0 || json.success === '0') {
    const validation = json.validationError && typeof json.validationError === 'object'
      ? Object.values(json.validationError).map((value) => cleanText(value, 200)).filter(Boolean).join(' ')
      : '';
    const message = cleanText(validation || json.error || json.message || 'The account was refused.', 300);
    return { ok: false, code: classifyMessage(message), message };
  }
  const user = json.user && typeof json.user === 'object' ? json.user : null;
  if (!user) return { ok: false, code: 'invalid', message: 'The account answer named no user.' };

  const id = safeBookId(user.id || user.user_id || user.remix_userid);
  const key = cleanText(user.remix_userkey || user.remix_user_key || user.userkey, 400);
  if (!id || !key) return { ok: false, code: 'invalid', message: 'The account answer carried no session credential.' };

  const used = safeInt(user.downloads_today != null ? user.downloads_today : user.downloaded_today, { max: 100000 });
  const limit = safeInt(
    user.download_limit != null ? user.download_limit
      : user.downloads_limit != null ? user.downloads_limit
        : user.daily_limit,
    { max: 100000 }
  );

  return {
    ok: true,
    user: {
      id,
      key,
      email: cleanText(user.email, 200) || null,
      name: cleanText(user.name, 120) || null,
      // Quota is reported only when the mirror reported it: a null is "the
      // mirror did not say", never "zero downloads used".
      downloadsToday: used,
      downloadLimit: limit,
      premium: user.is_premium === true || user.premium === true || Boolean(user.plan && /premium|paid/i.test(String(user.plan)))
    }
  };
}

/**
 * An error body from a file endpoint.
 *
 * `/eapi/book/{id}/{hash}/file` answers with JSON instead of bytes when the
 * request cannot be served — a spent quota, an expired session, a removed book.
 * That JSON arrives with a 200 status often enough that the content type, not
 * the status, is what this function is for.
 */
function parseFileError(text) {
  const raw = String(text == null ? '' : text);
  const trimmed = raw.trim();
  if (!trimmed) return { code: 'invalid', message: 'The download answer was empty.' };
  if (/^\s*[[{]/.test(trimmed)) {
    try {
      const json = JSON.parse(trimmed);
      const message = cleanText(json.error || json.message || (json.response && json.response.error) || '', 300);
      if (message) return { code: classifyMessage(message), message };
    } catch (_) {
      // Fall through to the sentence scan below.
    }
  }
  const sentence = cleanText(trimmed.replace(/<[^>]+>/g, ' '), 300);
  if (/diamwall|captcha|verify you are human/i.test(trimmed)) {
    return { code: 'blocked', message: 'Z-Library asked this request to prove it is a browser. Open the mirror in your browser, finish the check, then try again.' };
  }
  return { code: classifyMessage(sentence || trimmed), message: sentence || 'The download was refused.' };
}

module.exports = {
  classifyMessage,
  sizeBytes,
  normalizeBook,
  parseSearch,
  parseBook,
  parseUser,
  parseFileError
};