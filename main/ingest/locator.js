/* ============================================================================
   Research Ingest: where a verified paper can legitimately be read.

   The invariant: **a candidate exists because a field of the verified discovery
   record carried it**, never because this module guessed an address. Exactly two
   URLs are derived — `https://arxiv.org/pdf/<id>` from a normalised arXiv id and
   `https://doi.org/<doi>` from a normalised DOI — and the DOI link is a *landing*
   candidate, never a PDF.

   This file performs **no network I/O** and **invents no URL**: no socket, no
   DNS, no file read, no write. `locate` is a pure ranking pass over metadata, so
   it is testable offline, and the finder — which owns the SSRF floor — does the
   fetching while verify.js decides what the bytes are. Tiers come from
   contracts.js (docs/research-ingest.md §3), so the locator, the pipeline and the
   export cannot drift on the ordering, and a closed copy is recorded, not routed
   around.
   ========================================================================== */

const { CANDIDATE_KIND, SOURCE_TIER_BY_ID, normalizeSettings, tierFor } = require('./contracts');
const { canonicalKeyFor } = require('../research/dedupe');
const { normalizeDoi, normalizeArxivId, normalizePmid, arxivVersionOf, DOI_PREFIX_HOSTS } = require('../finder/identifiers');
const { hostMatches } = require('../finder/security');

const { PDF, HTML, LANDING, METADATA } = CANDIDATE_KIND;
/** Kind order inside one tier: a PDF beats a page, a page beats a pointer. */
const KIND_RANK = Object.freeze({ pdf: 0, html: 1, landing: 2, metadata: 3 });
const kindRank = (kind) => (KIND_RANK[kind] == null ? 9 : KIND_RANK[kind]);
const SOURCE_LABELS = Object.freeze({
  'publisher-oa': 'Publisher open access', arxiv: 'arXiv', repository: 'Institutional repository',
  author: 'Author-hosted copy', aggregator: 'Open-access aggregator', pmc: 'PubMed Central / Europe PMC',
  html: 'HTML full text', archive: 'Catalogue record'
});
const ARXIV_HOSTS = ['arxiv.org', 'ar5iv.labs.arxiv.org', 'export.arxiv.org'];
const PMC_HOSTS = ['ncbi.nlm.nih.gov', 'europepmc.org', 'pmc.ncbi.nlm.nih.gov', 'www.ebi.ac.uk'];
const AGGREGATOR_HOSTS = ['core.ac.uk', 'openalex.org', 'unpaywall.org', 'semanticscholar.org', 'openaire.eu'];
const PUBLISHER_HOSTS = [...new Set(Object.values(DOI_PREFIX_HOSTS))];
/** Hosts that serve files without authentication: a repository by construction. */
const REPOSITORY_MARKERS = ['hal.science', 'hal.archives-ouvertes.fr', 'zenodo', 'osf.io', 'figshare', 'ssrn', 'biorxiv', 'medrxiv',
  'doaj', 'escholarship', 'oapen', 'psyarxiv', 'preprints.org', 'researchsquare', 'authorea', 'peerj', 'scholar.archive.org'];
const VERSION_LABELS = Object.freeze({
  publishedVersion: 'Published version', acceptedVersion: 'Accepted manuscript', submittedVersion: 'Submitted preprint'
});
const EVIDENCE_MAX = 8;
const EVIDENCE_CHARS = 160;

/** Collapsed one-line text; never throws on null, objects or arrays. */
const text = (value) => (typeof value === 'string' ? value.replace(/\s+/g, ' ').trim()
  : typeof value === 'number' || typeof value === 'boolean' ? String(value) : '');
/** The first non-empty string among the candidates. */
const firstText = (...values) => values.map(text).find(Boolean) || '';

/** Dedupe key for a URL: http(s) only, lowercase host, no fragment or trailing slash, query kept. */
function normalizeUrl(value) {
  const raw = text(value);
  if (!/^https?:\/\//i.test(raw)) return '';
  let url; try { url = new URL(raw); } catch (_) { return ''; }
  if (!url.hostname || url.username || url.password) return '';
  return `${url.protocol}//${url.hostname.toLowerCase()}${url.pathname ? url.pathname.replace(/\/+$/, '') || '/' : '/'}${url.search || ''}`;
}
/** True when the URL plainly names a file rather than a page. */
function isPdfUrl(value) {
  const raw = text(value);
  return /\.pdf(?:[?#]|$)/i.test(raw) || /\/(?:pdfft|pdfdirect|epdf|pdfdownload|doi\/pdf)\b/i.test(raw) || /[?&](?:pdf=render|type=printable)\b/i.test(raw);
}
/** The source id a URL belongs to; `paper.hostType` (OpenAlex/Unpaywall) may refine it. */
function sourceForUrl(url, paper) {
  const key = normalizeUrl(url);
  if (!key) return 'author';
  const host = new URL(key).hostname.toLowerCase();
  const hostType = paper ? text(paper.hostType) : '';
  if (hostMatches(host, ARXIV_HOSTS)) return 'arxiv';
  if (hostMatches(host, PMC_HOSTS) || /(?:^|\.)pmc\./.test(host)) return 'pmc';
  const repoHost = /(?:^|\.)edu(?:\.[a-z]{2})?$/.test(host) || REPOSITORY_MARKERS.some((m) => host === m || host.endsWith(`.${m}`) || host.includes(m));
  if (repoHost || hostType === 'repository') return 'repository';
  if (hostMatches(host, AGGREGATOR_HOSTS)) return 'aggregator';
  // Publisher open access needs both halves: a publisher host, and a record that
  // asserts open access. Anything else is an author-hosted copy at tier 70.
  return paper && paper.isOpenAccess === true && hostMatches(host, PUBLISHER_HOSTS) ? 'publisher-oa' : 'author';
}
/** The tier a URL's source carries. Exported: the pipeline ranks plans by it. */
const tierForUrl = (url, paper) => tierFor(sourceForUrl(url, paper));

/** An arXiv version suffix (`v2`) in a URL or identifier, or null. */
function detectVersion(value) {
  const version = arxivVersionOf(text(value));
  return version ? version.toLowerCase() : null;
}
/** arXiv / PMC / repository hosts serve open files without a subscription. */
const isOpenByHost = (source) => source === 'arxiv' || source === 'pmc' || source === 'repository';

/** First four-digit year in a value, as a number, or null. */
function yearOf(value) {
  if (typeof value === 'number' && value >= 1400 && value <= 2200) return Math.trunc(value);
  const match = text(value).match(/(1[5-9]\d{2}|20\d{2})/);
  return match ? Number(match[1]) : null;
}
/** A display label for an OpenAlex/Unpaywall version value. */
function versionLabel(value) {
  const clean = text(value);
  if (!clean) return 'Version';
  return VERSION_LABELS[clean] || (/^v\d+$/i.test(clean) ? `arXiv ${clean.toLowerCase()}` : clean);
}
/** Author names as clean strings, whatever shape the record used. */
function normalizeAuthors(value) {
  const out = [];
  for (const entry of Array.isArray(value) ? value : value ? [value] : []) {
    const name = text(typeof entry === 'string' ? entry : entry && typeof entry === 'object' ? firstText(entry.name, entry.displayName, [firstText(entry.given, entry.first), firstText(entry.family, entry.last)].filter(Boolean).join(' ')) : '');
    if (name && !out.includes(name)) out.push(name);
  }
  return out;
}
/** One candidate record, or null when the URL cannot be fetched. */
function makeCandidate(url, input = {}) {
  const key = normalizeUrl(url);
  if (!key) return null;
  const source = SOURCE_LABELS[input.source] ? input.source : 'author';
  const tier = SOURCE_TIER_BY_ID[source] == null ? tierFor(source) : SOURCE_TIER_BY_ID[source];
  return {
    id: null, url: text(url), kind: KIND_RANK[input.kind] == null ? LANDING : input.kind,
    source, sourceLabel: SOURCE_LABELS[source], tier, method: input.method || 'landing-page',
    openAccess: input.openAccess === true, license: text(input.license) || null,
    version: text(input.version) || null, priority: tier, note: text(input.note), key
  };
}
/** A supplementary link, deduped by URL, its kind read from the address or the label. */
function supplementaryEntries(record) {
  const out = [];
  const seen = new Set();
  for (const list of [record.supplementary, record.supplement, record.links]) {
    if (!Array.isArray(list)) continue;
    for (const entry of list) {
      const url = typeof entry === 'string' ? text(entry) : firstText(entry && entry.url, entry && entry.href, entry && entry.link);
      const key = normalizeUrl(url);
      if (!key || seen.has(key)) continue;
      seen.add(key);
      const label = firstText(entry && entry.label, entry && entry.title, entry && entry.name, entry && entry.type) || 'Supplementary link';
      const hay = `${url} ${label}`.toLowerCase();
      const kind = /\.pdf(?:[?#]|$)/.test(hay) ? 'pdf' : /github|gitlab|bitbucket|sourceforge|\.git\b/.test(hay) ? 'code' : /zenodo|figshare|dryad|dataverse|datacite|osf\.io|dataset/.test(hay) ? 'dataset' : /supplement|appendix|supporting/.test(hay) ? 'supplement' : 'unknown';
      out.push({ url: text(url), label, kind });
    }
  }
  return out;
}
/** The open-access locations and the version trail a record carries. */
function trails(record, arxivId) {
  const locations = [];
  for (const list of [record.oaLocations, record.oa_locations, record.openLocations]) {
    if (!Array.isArray(list)) continue;
    for (const entry of list) {
      if (!entry || typeof entry !== 'object') continue;
      const pdf = firstText(entry.url_for_pdf, entry.urlForPdf, entry.pdf_url, entry.pdfUrl);
      const landing = firstText(entry.url, entry.url_for_landing_page, entry.landing_page_url, entry.landingPageUrl, entry.urlForLandingPage);
      const base = {
        hostType: firstText(entry.host_type, entry.hostType).toLowerCase(),
        isOa: entry.is_oa === true || entry.isOa === true || entry.isOpenAccess === true,
        version: firstText(entry.version, entry.versionType), license: firstText(entry.license, entry.licence)
      };
      if (pdf) locations.push({ ...base, url: pdf, isPdf: true });
      if (landing) locations.push({ ...base, url: landing, isPdf: isPdfUrl(landing) });
    }
  }

  const year = yearOf(record.year);
  const versions = [];
  if (arxivId) {
    versions.push({ source: 'arxiv', label: 'arXiv preprint', url: `https://arxiv.org/pdf/${arxivId}`, version: detectVersion(record.arxivId), year, isPreprint: true });
  }
  const listed = locations.map((l) => ({ url: l.url, version: l.version, hostType: l.hostType, isOa: l.isOa, updated: null }))
    .concat((Array.isArray(record.versions) ? record.versions : []).filter((e) => e && typeof e === 'object')
      .map((e) => ({ url: firstText(e.url, e.link, e.landingUrl), version: firstText(e.version, e.id), hostType: '', isOa: false, updated: e.updated })));
  for (const item of listed) {
    if (!normalizeUrl(item.url)) continue;
    const source = sourceForUrl(item.url, { ...record, isOpenAccess: item.isOa === true, hostType: item.hostType });
    versions.push({ source, label: versionLabel(item.version), url: text(item.url), version: item.version || null,
      year: yearOf(item.updated) || year,
      isPreprint: item.version === 'submittedVersion' || /submitted|preprint/i.test(text(item.version)) || source === 'arxiv' || Boolean(detectVersion(item.url)) });
  }
  const seen = new Set();
  return {
    locations,
    versions: versions.filter((entry) => {
      const key = `${entry.source}|${normalizeUrl(entry.url)}`;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    }),
    supplementary: supplementaryEntries(record)
  };
}
/** Collapse candidates that name the same URL, keeping the highest tier and every reporter. */
function dedupeByUrl(list) {
  const winners = new Map();
  const notes = new Map();
  const reporters = new Map();
  let collapsed = 0;
  for (const entry of list) {
    const note = notes.get(entry.key) || new Set();
    for (const part of entry.note.split('; ')) if (part) note.add(part);
    notes.set(entry.key, note);
    const seen = reporters.get(entry.key) || new Set();
    seen.add(entry.source);
    reporters.set(entry.key, seen);
    const existing = winners.get(entry.key);
    if (!existing) { winners.set(entry.key, { ...entry }); continue; }
    collapsed += 1;
    const better = entry.tier > existing.tier || (entry.tier === existing.tier && kindRank(entry.kind) < kindRank(existing.kind));
    const winner = better ? entry : existing;
    const loser = better ? existing : entry;
    winners.set(entry.key, {
      ...winner, openAccess: winner.openAccess === true || loser.openAccess === true,
      license: winner.license || loser.license, version: winner.version || loser.version
    });
  }
  const merged = [...winners.values()].map((entry) => {
    const others = [...(reporters.get(entry.key) || [])].filter((id) => id !== entry.source);
    const note = [...(notes.get(entry.key) || [])].join('; ');
    return { ...entry, note: others.length ? `${note} (${others.join(', ')})` : note };
  });
  return { list: merged, collapsed };
}
/** A sentence that fits the evidence budget. */
function sentence(value) {
  const clean = text(value);
  if (!clean) return '';
  const trimmed = clean.length > EVIDENCE_CHARS - 1 ? `${clean.slice(0, EVIDENCE_CHARS - 2)}…` : clean;
  return /[.!?]$/.test(trimmed) ? trimmed : `${trimmed}.`;
}
/** Rank candidates: tier desc, then pdf > html > landing > metadata. */
function rankCandidates(candidates, options = {}) {
  const list = Array.isArray(candidates) ? candidates.filter((entry) => entry && typeof entry === 'object') : [];
  const ranked = list.slice().sort((a, b) => {
    const tierDelta = (Number(b.tier) || 0) - (Number(a.tier) || 0);
    return tierDelta || (kindRank(a.kind) - kindRank(b.kind)) || text(a.url).localeCompare(text(b.url));
  });
  const limit = Number(options && options.limit);
  return Number.isFinite(limit) && limit > 0 ? ranked.slice(0, Math.trunc(limit)) : ranked;
}

/** @param {object} [options] @param {Function} [options.log] */
function createLocator(options = {}) {
  const log = typeof options.log === 'function' ? options.log : () => {};

  /** Enumerate and rank every legitimate copy the record lets us name. */
  async function locate(paper, locateOptions = {}) {
    const record = paper && typeof paper === 'object' ? paper : {};
    if (paper && typeof paper !== 'object') log('[ingest] locator received a non-object record');
    const settings = normalizeSettings((locateOptions && locateOptions.settings) || {});
    const doi = normalizeDoi(record.doi);
    const arxivId = normalizeArxivId(record.arxivId);
    const title = text(record.title);
    const identity = { key: canonicalKeyFor(record) || null, title, authors: normalizeAuthors(record.authors),
      year: yearOf(record.year), doi: doi || null, arxivId: arxivId || null, pmid: normalizePmid(record.pmid) || null };
    if (!title && !doi && !arxivId) {
      return { ...identity, candidates: [], versions: [], supplementary: [], accessible: false, reason: 'no-identifier',
        evidence: ['The record has no title or identifier.'] };
    }

    const asserted = record.isOpenAccess === true;
    const license = text(record.license) || null;
    const info = [];
    const raw = [];
    const push = (entry) => { if (entry && normalizeUrl(entry.url)) raw.push(entry); };

    // arXiv: the one PDF this file is allowed to derive.
    if (arxivId) {
      push(makeCandidate(`https://arxiv.org/pdf/${arxivId}`, { kind: PDF, source: 'arxiv', method: 'arxiv-pdf', openAccess: true, version: detectVersion(record.arxivId), note: 'arxivId' }));
      info.push(sentence(`arXiv id ${arxivId} gives a preprint PDF at tier ${SOURCE_TIER_BY_ID.arxiv}`));
    }
    // The URLs the record already carries.
    if (normalizeUrl(record.pdfUrl)) {
      const source = sourceForUrl(record.pdfUrl, record);
      push(makeCandidate(record.pdfUrl, { kind: PDF, source, method: 'direct-pdf', openAccess: asserted || isOpenByHost(source), license, version: detectVersion(record.pdfUrl), note: 'pdfUrl' }));
      info.push(sentence(`pdfUrl names a PDF at tier ${tierFor(source)} (${source})`));
    }
    if (normalizeUrl(record.landingUrl)) {
      const source = sourceForUrl(record.landingUrl, record);
      push(makeCandidate(record.landingUrl, { kind: isPdfUrl(record.landingUrl) ? PDF : HTML, source, method: 'landing-page', openAccess: asserted || isOpenByHost(source), license, version: detectVersion(record.landingUrl), note: 'landingUrl' }));
    }
    // A DOI resolves to a landing page: a pointer, never a PDF.
    const doiUrl = doi ? `https://doi.org/${doi}` : '';
    if (doiUrl) {
      push(makeCandidate(doiUrl, { kind: LANDING, source: sourceForUrl(doiUrl, record), method: 'doi-landing', openAccess: false, license, note: 'doi' }));
    }
    // Open-access locations reported by a source that is allowed to say so.
    const { locations, versions, supplementary } = trails(record, arxivId);
    for (const location of locations) {
      const source = sourceForUrl(location.url, { ...record, isOpenAccess: location.isOa, hostType: location.hostType });
      push(makeCandidate(location.url, { kind: location.isPdf ? PDF : HTML, source, method: location.isPdf ? 'oa-location' : 'landing-page', openAccess: location.isOa || isOpenByHost(source), license: location.license, version: location.version, note: 'oa-location' }));
    }
    if (locations.length) {
      const best = rankCandidates(raw.filter((entry) => entry.note.includes('oa-location')))[0];
      info.push(sentence(`${locations.length} open-access location(s) reported${best ? `; the best is tier ${best.tier} (${best.source})` : ''}`));
    }
    // The version trail can name a copy the record did not already give us.
    for (const version of versions) {
      if (version.source === 'arxiv' && arxivId) continue; // already a candidate
      const isPdf = isPdfUrl(version.url);
      push(makeCandidate(version.url, { kind: isPdf ? PDF : HTML, source: version.source, method: isPdf ? 'direct-pdf' : 'landing-page', openAccess: asserted || isOpenByHost(version.source), version: version.version, note: 'versions' }));
    }

    // Settings: open access only, and HTML full text.
    let candidates = raw;
    let closedDropped = 0;
    let htmlDropped = 0;
    if (settings.openAccessOnly) {
      candidates = candidates.filter((entry) => { if (entry.openAccess === true) return true; closedDropped += 1; return false; });
      if (closedDropped) info.push(sentence(`openAccessOnly is on: ${closedDropped} candidate(s) without a positive open-access flag were dropped`));
    }
    if (!settings.htmlFullText) {
      candidates = candidates.filter((entry) => { const drop = entry.kind === HTML || entry.kind === LANDING; if (drop) htmlDropped += 1; return !drop; });
      if (htmlDropped) info.push(sentence('HTML full text is disabled, so landing pages were not offered'));
    }
    const deduped = dedupeByUrl(candidates);
    if (deduped.collapsed) info.push(sentence(`${deduped.collapsed} duplicate URL(s) collapsed to the higher tier`));
    if (versions.length) info.push(sentence(`${versions.length} version(s) recorded${versions.some((v) => v.isPreprint) ? ', including a preprint' : ''}`));
    if (supplementary.length) info.push(sentence(`${supplementary.length} supplementary link(s) kept beside the paper`));

    // Exactly one metadata candidate, always last: the record and its source link.
    const linkUrl = normalizeUrl(record.landingUrl) ? text(record.landingUrl)
      : doiUrl || (deduped.list.find((entry) => normalizeUrl(entry.url)) || {}).url || '';
    const metadata = { id: null, url: linkUrl, kind: METADATA, source: 'archive', sourceLabel: SOURCE_LABELS.archive, tier: tierFor('archive'), method: 'metadata-only', openAccess: false, license, version: null, priority: tierFor('archive'), note: 'record' };
    const final = rankCandidates([...deduped.list, metadata]).map((entry, index) => {
      const copy = { ...entry, id: `c${index + 1}` };
      delete copy.key;
      return copy;
    });

    // The verdict: a PDF or HTML copy at tier 40 or above is readable.
    const readable = final.filter((entry) => (entry.kind === PDF || entry.kind === HTML) && entry.tier >= 40
      && (settings.openAccessOnly ? entry.openAccess === true : true));
    const accessible = readable.length > 0;
    const best = readable[0] || null;
    let reason = 'ok';
    if (!accessible) {
      if (record.isOpenAccess === false) reason = 'paywalled';
      else if (settings.openAccessOnly && closedDropped > 0) reason = 'paywalled';
      else reason = 'no-open-copy';
    }
    const verdict = accessible ? sentence(`Accessible: ${best.kind} at tier ${best.tier} (${best.source})`)
      : sentence(reason === 'paywalled'
        ? 'No open copy: every enumerated copy is closed access, so the record imports as metadata only'
        : 'No open copy was enumerated from the record, so it imports as metadata only');

    return { ...identity, candidates: final, versions, supplementary, accessible, reason,
      evidence: [...info.slice(0, EVIDENCE_MAX - 1), verdict].map(sentence).filter(Boolean) };
  }

  return { locate, rankCandidates, tierForUrl, detectVersion };
}

module.exports = { createLocator, rankCandidates, tierForUrl, detectVersion };
