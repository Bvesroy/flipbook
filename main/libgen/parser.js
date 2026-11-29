const { DEFAULT_MIRRORS } = require('./constants');

const NAMED_ENTITIES = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
  ndash: '–',
  mdash: '—',
  hellip: '…',
  copy: '©',
  reg: '®',
  trade: '™'
};

function decodeHtmlEntities(input) {
  if (input == null) return '';
  return String(input).replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (match, entity) => {
    const lower = entity.toLowerCase();
    if (lower.startsWith('#x')) {
      const code = Number.parseInt(lower.slice(2), 16);
      return Number.isFinite(code) && code > 0 ? String.fromCodePoint(code) : match;
    }
    if (lower.startsWith('#')) {
      const code = Number.parseInt(lower.slice(1), 10);
      return Number.isFinite(code) && code > 0 ? String.fromCodePoint(code) : match;
    }
    return Object.prototype.hasOwnProperty.call(NAMED_ENTITIES, lower)
      ? NAMED_ENTITIES[lower]
      : match;
  });
}

function stripTags(html) {
  return decodeHtmlEntities(String(html || '').replace(/<[^>]+>/g, ' '))
    .replace(/\s+/g, ' ')
    .trim();
}

function resolveUrl(base, href) {
  const raw = decodeHtmlEntities(String(href || '').trim());
  if (!raw) return '';
  try {
    return new URL(raw, base).toString();
  } catch (_) {
    return raw;
  }
}

function hasSearchTable(html) {
  return /<table\b[^>]*\bid=["']?tablelibgen["']?[^>]*>/i.test(String(html || ''));
}

function extractTableHtml(html) {
  const match = String(html || '').match(
    /<table\b[^>]*\bid=["']?tablelibgen["']?[^>]*>([\s\S]*?)<\/table>/i
  );
  return match ? match[1] : null;
}

function extractMd5FromHref(href) {
  if (!href) return '';
  const queryMatch = String(href).match(/[?&]md5=([a-f0-9]{32})\b/i);
  if (queryMatch) return queryMatch[1].toLowerCase();
  const pathMatch = String(href).match(/\/md5\/([a-f0-9]{32})\b/i);
  if (pathMatch) return pathMatch[1].toLowerCase();
  return '';
}

function extractTitleAndId(cellHtml) {
  let id = '';
  const idMatch = String(cellHtml || '').match(
    /<a\b(?:[^>"']|"[^"]*"|'[^']*')*\bhref=["'][^"']*edition\.php\?[^"']*\bid=(\d+)[^"']*["']/i
  ) || String(cellHtml || '').match(
    /<a\b(?:[^>"']|"[^"]*"|'[^']*')*\bhref=["'][^"']*[?&]id=(\d+)[^"']*["']/i
  );
  if (idMatch) {
    id = idMatch[1];
  }

  // Strip <i>...</i> tags (edition numbers, ISBNs) before extracting title text.
  // Also strip badge spans if present in real LibGen HTML.
  let cleaned = String(cellHtml || '')
    .replace(/<i\b[^>]*>[\s\S]*?<\/i>/gi, '')
    .replace(/<span\b[^>]*\bclass=["'][^"']*\bbadge\b[^"']*["'][^>]*>[\s\S]*?<\/span>/gi, '');

  const editionLinks = [];
  const allLinks = [];
  const linkRe = /<a\b((?:[^>"']|"[^"]*"|'[^']*')*)>([\s\S]*?)<\/a>/gi;
  let m;
  while ((m = linkRe.exec(cleaned)) !== null) {
    const attrs = m[1] || '';
    const text = stripTags(m[2]);
    if (!text) continue;
    allLinks.push(text);
    if (/edition\.php/i.test(attrs)) {
      editionLinks.push(text);
    }
  }

  let title = '';
  if (editionLinks.length > 0) {
    title = editionLinks.join(' ').replace(/\s+/g, ' ').trim();
  } else if (allLinks.length > 0) {
    title = allLinks.join(' ').replace(/\s+/g, ' ').trim();
  } else {
    title = stripTags(cleaned);
  }

  return { id, title };
}

function parseSearchHtml(html, baseMirror = DEFAULT_MIRRORS[0]) {
  const tableHtml = extractTableHtml(html);
  if (!tableHtml) return [];

  const mirrorBase = String(baseMirror || DEFAULT_MIRRORS[0]).replace(/\/+$/, '');
  const books = [];

  const tbodyMatch = tableHtml.match(/<tbody\b[^>]*>([\s\S]*?)<\/tbody>/i);
  const rowsSource = tbodyMatch ? tbodyMatch[1] : tableHtml;

  const rowRe = /<tr\b[^>]*>([\s\S]*?)<\/tr>/gi;
  let rowMatch;
  while ((rowMatch = rowRe.exec(rowsSource)) !== null) {
    const rowHtml = rowMatch[1];
    const tds = [];
    const tdRe = /<td\b[^>]*>([\s\S]*?)<\/td>/gi;
    let tdMatch;
    while ((tdMatch = tdRe.exec(rowHtml)) !== null) {
      tds.push(tdMatch[1]);
    }

    if (tds.length < 9) continue;

    let hasCover = false;
    let coverUrl = null;
    const coverImgMatch = tds[0].match(/<img\b[^>]*\bsrc=["']([^"']+)["']/i);
    if (coverImgMatch && (/covers/i.test(coverImgMatch[1]) || tds.length >= 10)) {
      hasCover = true;
      coverUrl = resolveUrl(mirrorBase, coverImgMatch[1]).replace('_small', '');
    }

    const offset = hasCover ? 1 : 0;
    if (tds.length < offset + 9) continue;

    const { id, title } = extractTitleAndId(tds[offset]);
    if (!title) continue;

    const author = stripTags(tds[offset + 1]);
    const publisher = stripTags(tds[offset + 2]);
    const year = stripTags(tds[offset + 3]);
    const language = stripTags(tds[offset + 4]);
    const pages = stripTags(tds[offset + 5]);
    const size = stripTags(tds[offset + 6]);
    const extension = stripTags(tds[offset + 7]).toLowerCase();

    const mirrors = [];
    let md5 = '';
    const mirrorCell = tds[offset + 8];
    const mirrorLinkRe = /<a\b[^>]*\bhref=["']([^"']+)["'][^>]*>/gi;
    let mlMatch;
    while ((mlMatch = mirrorLinkRe.exec(mirrorCell)) !== null) {
      const absUrl = resolveUrl(mirrorBase, mlMatch[1]);
      if (absUrl) {
        mirrors.push(absUrl);
        if (!md5) {
          md5 = extractMd5FromHref(absUrl);
        }
      }
    }

    if (!md5 && coverUrl) {
      const coverMd5 = coverUrl.match(/\/([a-f0-9]{32})(?:_small)?\.[a-z]+$/i);
      if (coverMd5) md5 = coverMd5[1].toLowerCase();
    }

    books.push({
      id,
      title,
      author,
      publisher,
      year,
      language,
      pages,
      size,
      extension,
      md5,
      mirrors,
      coverUrl
    });
  }

  return books;
}

function parseAdsDownloadLink(html, adsUrl) {
  const source = String(html || '');
  const linkRe = /<a\b[^>]*\bhref=["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi;
  let match;
  while ((match = linkRe.exec(source)) !== null) {
    const label = stripTags(match[2]).toUpperCase();
    if (label === 'GET') {
      return resolveUrl(adsUrl, match[1]);
    }
  }
  return null;
}

module.exports = {
  decodeHtmlEntities,
  stripTags,
  hasSearchTable,
  parseSearchHtml,
  parseAdsDownloadLink
};
