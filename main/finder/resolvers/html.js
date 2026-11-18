/* ============================================================================
   PDF Finder: reading a landing page.

   A publisher page is HTML. The PDF is a link inside it. This module turns that
   HTML into a candidate URL, in the order that gives up last:

     1. a publisher-specific rule (Springer, Nature, Wiley, Elsevier, IEEE, …);
     2. `<meta name="citation_pdf_url">` — the scholarly standard, and the one
        Crossref-registered publishers are most reliable about;
     3. `<link rel="alternate" type="application/pdf">`;
     4. an embedded viewer (`iframe`/`embed`/`object` whose src names a PDF);
     5. an anchor whose href or text says "PDF".

   It is a scanner rather than a DOM parser on purpose: the main process has no
   DOM, the pages are large, and the four tag shapes above are the only ones that
   ever carry a PDF link. It is also the part most worth testing, so it is pure:
   HTML in, URL out, no network.
   ========================================================================== */

/** Decode the handful of entities that appear inside href/content values. */
function decodeEntities(value) {
  return String(value || '')
    .replace(/&amp;/gi, '&')
    .replace(/&quot;/gi, '"')
    .replace(/&#0?39;|&apos;/gi, "'")
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&#x2f;/gi, '/');
}

/** Resolve a possibly relative URL against its page. Returns '' on failure. */
function resolveUrl(raw, base) {
  const text = decodeEntities(raw).trim();
  if (!text || text === '#' || /^javascript:/i.test(text) || /^mailto:/i.test(text)) return '';
  try {
    const url = new URL(text, base);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return '';
    return url.href;
  } catch (_) {
    return '';
  }
}

/** Attribute lookup on a raw tag string (`name=value`, `name="value"`, …). */
function attr(tag, name) {
  const pattern = new RegExp(`\\b${name}\\s*=\\s*("([^"]*)"|'([^']*)'|([^\\s>]+))`, 'i');
  const match = String(tag).match(pattern);
  if (!match) return '';
  return decodeEntities(match[2] != null ? match[2] : match[3] != null ? match[3] : match[4] || '');
}

/**
 * Scan the tags this app cares about. Intentionally tolerant: a malformed page
 * should still yield its meta tags rather than throwing.
 */
function parseHtml(html) {
  const source = String(html || '');
  const out = { metas: [], links: [], embeds: [], anchors: [], title: '' };

  const metaPattern = /<meta\b[^>]*>/gi;
  let match;
  while ((match = metaPattern.exec(source))) {
    const tag = match[0];
    out.metas.push({
      name: attr(tag, 'name') || attr(tag, 'property') || attr(tag, 'http-equiv'),
      scheme: attr(tag, 'scheme'),
      content: attr(tag, 'content')
    });
  }

  const linkPattern = /<link\b[^>]*>/gi;
  while ((match = linkPattern.exec(source))) {
    const tag = match[0];
    out.links.push({ rel: attr(tag, 'rel'), type: attr(tag, 'type'), href: attr(tag, 'href') });
  }

  const embedPattern = /<(iframe|embed|object)\b[^>]*>/gi;
  while ((match = embedPattern.exec(source))) {
    const tag = match[0];
    const src = attr(tag, 'src') || attr(tag, 'data');
    if (src) out.embeds.push(src);
  }

  // Anchor text is needed for "Download PDF" style links, so the body between
  // the tags is captured too. Bounded to keep a pathological page cheap.
  const anchorPattern = /<a\b([^>]*)>([\s\S]{0,400}?)<\/a>/gi;
  let anchorCount = 0;
  while ((match = anchorPattern.exec(source)) && anchorCount < 4000) {
    anchorCount += 1;
    const attrs = match[1];
    const href = attr(attrs, 'href');
    if (!href) continue;
    const text = decodeEntities(match[2].replace(/<[^>]*>/g, ' ')).replace(/\s+/g, ' ').trim();
    out.anchors.push({ href, text, title: attr(attrs, 'title'), rel: attr(attrs, 'rel') });
  }

  const titleMatch = source.match(/<title[^>]*>([\s\S]{0,300}?)<\/title>/i);
  if (titleMatch) out.title = decodeEntities(titleMatch[1]).replace(/\s+/g, ' ').trim();

  return out;
}

/**
 * Publisher-specific rules. Each returns a URL or ''. They are tried before the
 * generic chain because they encode what the page actually looks like, which is
 * what makes the difference between "found the PDF" and "found the journal's
 * homepage".
 */
const PUBLISHER_RULES = [
  {
    match: /link\.springer\.com/i,
    pick: (doc, base) => metaUrl(doc, base, 'citation_pdf_url')
      || hrefMatching(doc, base, /(?:c-pdf-download__link|content\/pdf|\.pdf(?:[?#]|$))/i)
  },
  {
    match: /nature\.com/i,
    pick: (doc, base) => metaUrl(doc, base, 'citation_pdf_url')
      || hrefMatching(doc, base, /\.pdf(?:[?#]|$)/i)
  },
  {
    match: /onlinelibrary\.wiley\.com/i,
    pick: (doc, base) => metaUrl(doc, base, 'citation_pdf_url')
      || hrefMatching(doc, base, /(?:pdfdirect|epdf|\.pdf(?:[?#]|$))/i)
  },
  {
    match: /tandfonline\.com/i,
    pick: (doc, base) => metaUrl(doc, base, 'citation_pdf_url')
      || hrefMatching(doc, base, /\/doi\/pdf\/|\/pdf\//i)
  },
  {
    match: /pubs\.acs\.org/i,
    pick: (doc, base) => hrefMatching(doc, base, /\/doi\/pdf\/|\/pdf\//i) || metaUrl(doc, base, 'citation_pdf_url')
  },
  {
    match: /ieeexplore\.ieee\.org/i,
    pick: (doc, base) => metaUrl(doc, base, 'citation_pdf_url')
      || hrefMatching(doc, base, /stampPDF|getPDF|\/ielx?\d*\//i)
  },
  {
    match: /mdpi\.com/i,
    pick: (doc, base) => metaUrl(doc, base, 'citation_pdf_url') || hrefMatching(doc, base, /\/pdf(?:[?#]|$)/i)
  },
  {
    match: /frontiersin\.org/i,
    pick: (doc, base) => metaUrl(doc, base, 'citation_pdf_url') || hrefMatching(doc, base, /\.pdf(?:[?#]|$)/i)
  },
  {
    match: /sciencedirect\.com|linkinghub\.elsevier\.com/i,
    pick: (doc, base) => metaUrl(doc, base, 'citation_pdf_url') || hrefMatching(doc, base, /\/pdfft\?|\/pdfdirect\//i)
  },
  {
    match: /scielo\.(?:br|org)/i,
    pick: (doc, base) => hrefMatching(doc, base, /\/pdf\/|\/scielo\.php.*pdf|\.pdf(?:[?#]|$)/i) || metaUrl(doc, base, 'citation_pdf_url')
  },
  {
    match: /plos\.org/i,
    pick: (doc, base) => metaUrl(doc, base, 'citation_pdf_url') || hrefMatching(doc, base, /article\/file\?type=printable|\.pdf(?:[?#]|$)/i)
  },
  {
    match: /elifesciences\.org/i,
    pick: (doc, base) => metaUrl(doc, base, 'citation_pdf_url') || hrefMatching(doc, base, /\.pdf(?:[?#]|$)/i)
  },
  {
    match: /biomedcentral\.com/i,
    pick: (doc, base) => metaUrl(doc, base, 'citation_pdf_url') || hrefMatching(doc, base, /\/track\/pdf\/|\.pdf(?:[?#]|$)/i)
  },
  {
    match: /(?:academic\.oup\.com|pubs\.rsc\.org|jamanetwork\.com|jama\.com|nejm\.org|annals\.org|ahajournals\.org|circulation\.org|thelancet\.com|bmj\.com|science\.org|cell\.com)/i,
    pick: (doc, base) => metaUrl(doc, base, 'citation_pdf_url') || hrefMatching(doc, base, /\/pdf\/|\/pdfs\/|\.pdf(?:[?#]|$)/i)
  },
  {
    match: /ncbi\.nlm\.nih\.gov|pmc\.ncbi/i,
    pick: (doc, base) => metaUrl(doc, base, 'citation_pdf_url') || hrefMatching(doc, base, /\/pdf\/|\.pdf(?:[?#]|$)/i)
  },
  {
    match: /europepmc\.org/i,
    pick: (doc, base) => metaUrl(doc, base, 'citation_pdf_url') || hrefMatching(doc, base, /\/articles\/PMC\d+\?pdf=render|\/pdf\//i)
  },
  {
    match: /arxiv\.org/i,
    pick: (doc, base) => metaUrl(doc, base, 'citation_pdf_url') || hrefMatching(doc, base, /\/pdf\/[\w.-]+(?:\/|$)/i)
  }
];

function metaUrl(doc, base, name) {
  const wanted = String(name).toLowerCase();
  for (const meta of doc.metas) {
    if (!meta.content) continue;
    if (String(meta.name).toLowerCase() === wanted || String(meta.scheme).toLowerCase() === 'pdf' && wanted === 'dc.identifier') {
      const url = resolveUrl(meta.content, base);
      if (url) return url;
    }
  }
  return '';
}

function hrefMatching(doc, base, pattern) {
  for (const anchor of doc.anchors) {
    if (pattern.test(anchor.href)) {
      const url = resolveUrl(anchor.href, base);
      if (url) return url;
    }
  }
  return '';
}

/** The generic chain, used when no publisher rule applies or it found nothing. */
function genericExtract(doc, base) {
  const meta = metaUrl(doc, base, 'citation_pdf_url')
    || metaUrl(doc, base, 'og:pdf')
    || metaUrl(doc, base, 'eprints.document_url')
    || metaUrl(doc, base, 'bepress_citation_pdf_url');
  if (meta) return meta;

  for (const link of doc.links) {
    const type = String(link.type || '').toLowerCase();
    const rel = String(link.rel || '').toLowerCase();
    if (type.includes('application/pdf') || (rel.includes('alternate') && /\.pdf(?:[?#]|$)/i.test(link.href))) {
      const url = resolveUrl(link.href, base);
      if (url) return url;
    }
  }

  for (const embed of doc.embeds) {
    if (/pdf/i.test(embed)) {
      const url = resolveUrl(String(embed).split('#')[0], base);
      if (url) return url;
    }
  }

  const textHint = /(?:^|\b)(pdf|download pdf|download|full ?text|view pdf|get pdf|read pdf|access pdf)(?:\b|$)/i;
  for (const anchor of doc.anchors) {
    const isPdfHref = /\.pdf(?:[?#]|$)/i.test(anchor.href);
    const isPdfPath = /\/(?:pdf|download|fulltext|full-text|bitstream|file)\//i.test(anchor.href);
    if (isPdfHref || isPdfPath || textHint.test(anchor.text) || textHint.test(anchor.title)) {
      const url = resolveUrl(anchor.href, base);
      if (url && !/#$/.test(url)) return url;
    }
  }

  return '';
}

/**
 * Extract the most likely PDF URL from a landing page.
 *
 * @param {string} html
 * @param {string} baseUrl - the URL the HTML came from (also the redirect target)
 * @returns {{url: string, strategy: 'publisher'|'meta'|'link'|'embed'|'anchor'|'none', title: string}}
 */
function extractPdfUrl(html, baseUrl) {
  const doc = parseHtml(html);
  const host = (() => {
    try { return new URL(baseUrl).hostname.toLowerCase(); } catch (_) { return ''; }
  })();

  for (const rule of PUBLISHER_RULES) {
    if (!rule.match.test(host)) continue;
    const url = rule.pick(doc, baseUrl);
    if (url) return { url, strategy: 'publisher', title: doc.title };
  }

  const meta = metaUrl(doc, baseUrl, 'citation_pdf_url');
  if (meta) return { url: meta, strategy: 'meta', title: doc.title };

  const generic = genericExtract(doc, baseUrl);
  if (generic) {
    const strategy = /^https?:/i.test(generic) && doc.anchors.some((a) => resolveUrl(a.href, baseUrl) === generic)
      ? 'anchor'
      : 'link';
    return { url: generic, strategy, title: doc.title };
  }

  return { url: '', strategy: 'none', title: doc.title };
}

/**
 * Decide whether an HTML page is a paywall/verification wall rather than a
 * document page. This is what turns a silent "no PDF found" into the actionable
 * "Authentication required" the reader can act on.
 */
function detectChallenge(html) {
  const text = String(html || '').toLowerCase();
  if (!text) return '';
  // Cloudflare's interstitial. The marker text is what distinguishes it from a
  // normal page that merely *loads* Cloudflare's challenge-platform script —
  // many publishers embed that script and still serve their article.
  if (/cf-chl-|cf_chl_|just a moment\.\.\.|attention required! \| cloudflare|enable javascript and cookies to continue|checking your browser before accessing/.test(text)) {
    return 'cloudflare';
  }
  if (/g-recaptcha|h-captcha|hcaptcha|recaptcha|are you a robot|verify you are (?:a )?human|i'?m not a robot/.test(text)) {
    return 'captcha';
  }
  if (/access denied|403 forbidden|request blocked|you don'?t have access to this (?:page|content)/.test(text)) return 'blocked';
  if (/sign in to (?:continue|access|view)|log in to (?:continue|access|view)|institutional (?:login|sign in)|shibboleth login|purchase (?:this )?article|buy (?:this )?article|subscribe to (?:read|view)|get access to this article/.test(text)) {
    return 'auth';
  }
  return '';
}

module.exports = {
  parseHtml,
  extractPdfUrl,
  detectChallenge,
  resolveUrl,
  decodeEntities,
  attr,
  PUBLISHER_RULES
};
