/* ============================================================================
   Anna's Archive: the metadata record (`aarecord_elasticsearch`) as records.

   `/db/aarecord_elasticsearch/md5:<hash>` returns the cached search-index
   record for one file. It is the richest description of a book the mirror
   publishes, and it is not HTML to be guessed at — it is structured data:

     id                    "md5:<hash>" — the identity, echoed by the API
     file_unified_data     the merged best-of field set from every source
                           collection (title/author/publisher/year/ISBN,
                           extension, size, description, cover, identifiers)
     source_records        which collection said what, and why it was trusted
     search_only_fields    what the search index keeps (never displayed raw)
     additional            derived late: `/md5/<hash>` path, language names,
                           per-collection download links, IPFS gateways,
                           torrent paths, and the table row the site renders

   The page that serves this JSON says plainly that it is not an API and asks
   for programmatic access to be had from the published mirrors instead. So this
   module treats the record as *one more source*, never as the only one: the
   detail page still exists, still parses, and is still the fallback when a
   record is missing (that is what `parsed:false` means to the caller).

   Field rules, same as everywhere else in this feature:
     - a field the record does not state is null, never a guess;
     - every string is untrusted and is cleaned and capped before it leaves;
     - collection names, formats and years are allowlisted, not passed through.
   ========================================================================== */

const { cleanText, safeUrl, safeMd5, safeFormat, safeInt, safeYear } = require('./sanitize');

const MAX_FIELD = 400;
const MAX_DESCRIPTION = 6000;
const MAX_AUTHORS = 12;

/** Author strings are "A, B" (a list) or "Boldrin, Michele" (one inverted name). */
function splitAuthors(value) {
  const text = cleanText(value, MAX_FIELD);
  if (!text) return [];
  const out = [];
  for (const chunk of text.split(/\s*;\s*|\s+and\s+/i)) {
    const part = chunk.trim();
    if (!part) continue;
    const commaParts = part.split(/\s*,\s*/).filter(Boolean);
    // "Michele Boldrin, David K. Levine" is two people; "Boldrin, Michele" is
    // one. Splitting a comma list only when every piece has two or more words
    // keeps inverted single names intact.
    if (commaParts.length > 1 && commaParts.every((piece) => piece.split(/\s+/).filter(Boolean).length >= 2)) {
      out.push(...commaParts);
    } else {
      out.push(part);
    }
  }
  return out;
}

/** De-duplicate names, keeping the first spelling seen. "Boldrin, Michele" and
 * "Michele Boldrin" are the same person, so the comparison is on the sorted
 * word set rather than the string. */
function uniqueNames(list) {
  const seen = new Set();
  const out = [];
  for (const name of list) {
    const key = name
      .toLowerCase()
      .replace(/[^a-z0-9\s]/g, ' ')
      .split(/\s+/)
      .filter(Boolean)
      .sort()
      .join(' ');
    if (!key || seen.has(key)) continue;
    seen.add(key);
    out.push(name);
  }
  return out.slice(0, MAX_AUTHORS);
}

/** A string list from `file_unified_data`, cleaned and capped. */
function textList(value, max = 12) {
  if (!Array.isArray(value)) return [];
  const out = [];
  for (const entry of value) {
    if (typeof entry !== 'string') continue;
    const text = cleanText(entry, MAX_FIELD);
    if (text && !out.includes(text)) out.push(text);
    if (out.length >= max) break;
  }
  return out;
}

/** `page_count` / `last_page` only ever appears inside the metadata comments. */
function pageCount(fu, topBox) {
  const chunks = [];
  for (const entry of Array.isArray(fu.comments_multiple) ? fu.comments_multiple : []) {
    if (typeof entry === 'string') chunks.push(entry);
    else if (entry && typeof entry === 'object') chunks.push(JSON.stringify(entry));
  }
  if (topBox && Array.isArray(topBox.freeform_fields)) {
    for (const field of topBox.freeform_fields) {
      if (Array.isArray(field) && typeof field[1] === 'string') chunks.push(field[1]);
    }
  }
  for (const chunk of chunks) {
    const match = /"(?:last_page|page_count|pages)"\s*:\s*(\d{1,6})/.exec(chunk);
    if (match) {
      const n = safeInt(match[1]);
      if (n && n > 0 && n < 100000) return n;
    }
  }
  return null;
}

/**
 * Read a record's `download_urls` list: `[[name, url, note], …]` or objects.
 * These name other sites; nothing here is opened. They are display material and
 * a reminder that the mirror is one source among several.
 */
function readDownloadLinks(additional) {
  const raw = additional && Array.isArray(additional.download_urls) ? additional.download_urls : [];
  const out = [];
  for (const entry of raw) {
    let name = '';
    let url = null;
    let note = '';
    if (Array.isArray(entry)) {
      name = cleanText(entry[0], 80);
      url = safeUrl(entry[1]);
      note = cleanText(entry[2], 200);
    } else if (entry && typeof entry === 'object') {
      name = cleanText(entry.name || entry.label, 80);
      url = safeUrl(entry.url);
      note = cleanText(entry.note || entry.description, 200);
    }
    if (!name) continue;
    out.push({ name, url, note: note || null });
    if (out.length >= 12) break;
  }
  return out;
}

function readIpfsLinks(additional) {
  const raw = additional && Array.isArray(additional.ipfs_urls) ? additional.ipfs_urls : [];
  const out = [];
  for (const entry of raw) {
    if (!entry || typeof entry !== 'object') continue;
    const url = safeUrl(entry.url);
    if (!url) continue;
    out.push({ name: cleanText(entry.name, 60) || 'IPFS gateway', url });
    if (out.length >= 6) break;
  }
  return out;
}

function readTorrents(additional) {
  const raw = additional && Array.isArray(additional.torrent_paths) ? additional.torrent_paths : [];
  const out = [];
  for (const entry of raw) {
    if (!entry || typeof entry !== 'object') continue;
    const path = cleanText(entry.torrent_path, 300);
    if (!path) continue;
    out.push({
      collection: cleanText(entry.collection, 60) || null,
      path,
      file: cleanText(entry.file_level1, 120) || null
    });
    if (out.length >= 6) break;
  }
  return out;
}

/**
 * Map one `aarecord_elasticsearch` record onto the record shape the rest of the
 * app already understands (the same shape `parseDetailPage` returns, plus the
 * fields only a JSON record can carry).
 *
 * @param {unknown} record  the parsed JSON body
 * @param {{ md5?: string, baseUrl?: string }} [options]
 * @returns {object|null} null when the input is not a record object at all
 */
function recordFromJson(record, { md5 = null, baseUrl = 'https://annas-archive.gd' } = {}) {
  if (!record || typeof record !== 'object' || Array.isArray(record)) return null;

  const fu = record.file_unified_data && typeof record.file_unified_data === 'object' ? record.file_unified_data : {};
  const additional = record.additional && typeof record.additional === 'object' ? record.additional : {};
  const search = record.search_only_fields && typeof record.search_only_fields === 'object' ? record.search_only_fields : {};
  const ids = fu.identifiers_unified && typeof fu.identifiers_unified === 'object' ? fu.identifiers_unified : {};
  const classified = fu.classifications_unified && typeof fu.classifications_unified === 'object' ? fu.classifications_unified : {};
  const topBox = additional.top_box && typeof additional.top_box === 'object' ? additional.top_box : {};

  const idText = typeof record.id === 'string' ? record.id : '';
  const hash =
    safeMd5(idText.startsWith('md5:') ? idText.slice(4) : null) ||
    safeMd5(Array.isArray(ids.md5) ? ids.md5[0] : null) ||
    safeMd5(md5);

  const authorBest = cleanText(fu.author_best, MAX_FIELD);
  const authors = uniqueNames([
    ...splitAuthors(authorBest),
    ...(Array.isArray(fu.author_additional) ? fu.author_additional.flatMap((entry) => splitAuthors(entry)) : [])
  ]);

  const isbn13List = Array.isArray(ids.isbn13) ? ids.isbn13.map((v) => cleanText(v, 20)).filter(Boolean) : [];
  const isbn10List = Array.isArray(ids.isbn10) ? ids.isbn10.map((v) => cleanText(v, 20)).filter(Boolean) : [];

  const extensions = [
    safeFormat(fu.extension_best),
    ...(Array.isArray(fu.extension_additional) ? fu.extension_additional.map((v) => safeFormat(v)) : []),
    safeFormat(search.search_extension)
  ].filter(Boolean);
  const formats = [...new Set(extensions)];

  const languages = Array.isArray(fu.language_codes) ? fu.language_codes.map((v) => cleanText(v, 12)).filter(Boolean) : [];
  const languageNames = Array.isArray(additional.most_likely_language_names)
    ? additional.most_likely_language_names.map((v) => cleanText(v, 60)).filter(Boolean)
    : [];

  const descriptionParts = [cleanText(fu.stripped_description_best, MAX_DESCRIPTION)];
  for (const entry of Array.isArray(fu.stripped_description_additional) ? fu.stripped_description_additional : []) {
    const text = cleanText(entry, 2000);
    if (text && !descriptionParts.includes(text) && descriptionParts.join(' ').length < MAX_DESCRIPTION - 200) {
      descriptionParts.push(text);
    }
    if (descriptionParts.length >= 3) break;
  }
  const description = descriptionParts.filter(Boolean).join(' — ').slice(0, MAX_DESCRIPTION);

  const path = typeof additional.path === 'string' ? additional.path : '';
  const recordPath = /^\/md5\/[a-f0-9]{32}$/i.test(path) ? path : `/md5/${hash || ''}`;
  const host = (() => {
    try {
      return new URL(String(baseUrl || '')).hostname;
    } catch (_) {
      return null;
    }
  })();

  const title = cleanText(fu.title_best || search.search_title || topBox.title, MAX_FIELD);
  const publisher = cleanText(fu.publisher_best, 200) || null;
  const year = safeYear(parseInt(String(fu.year_best == null ? '' : fu.year_best).replace(/[^\d]/g, ''), 10));

  const collections = Array.isArray(classified.collection)
    ? classified.collection.map((v) => cleanText(v, 40)).filter(Boolean)
    : [];

  return {
    md5: hash,
    parsed: !!(title || publisher || isbn13List.length || formats.length),
    metadataSource: 'record',
    // --- the same fields the HTML parser fills ---
    title,
    authors,
    publisher,
    year,
    isbn: isbn13List[0] || isbn10List[0] || null,
    language: languages[0] || null,
    languageName: languageNames[0] || null,
    pages: pageCount(fu, topBox),
    sizeLabel: null,
    sizeBytes: safeInt(fu.filesize_best) || (Array.isArray(classified.filesize_bytes) ? safeInt(classified.filesize_bytes[0]) : null),
    format: formats[0] || null,
    description,
    coverUrl: safeUrl(fu.cover_url_best),
    formats,
    sourceUrl: host ? safeUrl(`https://${host}${recordPath}`) : null,
    mirror: host,
    // --- fields only the JSON record carries ---
    edition: cleanText(fu.edition_varia_best, 200) || null,
    isbn13: isbn13List.slice(0, 8),
    isbn10: isbn10List.slice(0, 8),
    languagesAll: languages.slice(0, 8),
    contentType: cleanText(fu.content_type_best, 40) || null,
    collections,
    recordSourceCount: Array.isArray(record.source_records) ? record.source_records.length : 0,
    hasDownloads: additional.has_aa_downloads === 1 || additional.has_aa_downloads === true,
    originalFilename: cleanText(additional.original_filename_best || fu.original_filename_best, 300) || null,
    downloadLinks: readDownloadLinks(additional),
    ipfsLinks: readIpfsLinks(additional),
    torrents: readTorrents(additional),
    baseUrl: String(baseUrl || '').replace(/\/+$/, '')
  };
}

/**
 * Parse a raw response body into a record.
 * A body the mirror described as an error (`{error: "Invalid md5"}`) is not a
 * record: it is returned as `{ error }` so the caller can report the sentence.
 */
function parseRecordBody(text) {
  const body = String(text == null ? '' : text).trim();
  if (!body) return { record: null, error: null, reason: 'empty' };
  let data = null;
  try {
    data = JSON.parse(body);
  } catch (_) {
    return { record: null, error: null, reason: 'not-json' };
  }
  if (!data || typeof data !== 'object') return { record: null, error: null, reason: 'not-an-object' };
  if (typeof data.error === 'string' && data.error.trim()) {
    return { record: null, error: cleanText(data.error, 300), reason: 'error' };
  }
  return { record: data, error: null, reason: null };
}

module.exports = {
  recordFromJson,
  parseRecordBody,
  splitAuthors
};
