/* ============================================================================
   Honest availability / licensing matrix.

   One row per connector id. `availability` is the value used on normalized
   documents; `access` says what a caller must supply; `note` is shown verbatim
   in source lists and health reports. No row claims full-text access that the
   upstream interface does not actually grant.
   ========================================================================== */

'use strict';

/** Every existing main/research/sources connector (27 factories in 28 files). */
const EXISTING_NOTES = {
  arxiv: ['open_access', 'open', false, 'arXiv API metadata and PDF links are open; arXiv asks for no more than one request every three seconds.'],
  semanticscholar: ['unknown', 'open', false, 'Semantic Scholar API metadata is public; abstract/full-text availability varies per paper and the unkeyed tier is rate limited.'],
  openalex: ['open_access', 'open', false, 'OpenAlex metadata is CC0; full text depends on the linked OA location, not on this API.'],
  crossref: ['unknown', 'open', false, 'Crossref metadata is open; abstracts and any full text are publisher-controlled.'],
  europepmc: ['unknown', 'open', false, 'Europe PMC metadata is open; only the OA subset has accessible full text.'],
  pmc: ['unknown', 'open', false, 'PubMed Central metadata is open; full text is available only for OA and authorized items.'],
  pubmed: ['unknown', 'open', false, 'PubMed metadata is open; abstracts and links are not a full-text grant.'],
  doaj: ['open_access', 'open', false, 'DOAJ indexes open-access journals; links go to publisher pages.'],
  openaire: ['unknown', 'open', false, 'OpenAIRE metadata is open; availability follows the linked repository record.'],
  opencitations: ['unknown', 'open', false, 'COCI citation metadata is open; records are often DOI-only and need hydration.'],
  unpaywall: ['unknown', 'required-key', true, 'Unpaywall requires a contact email and returns OA locations only; no content is fetched here.'],
  nasaads: ['unknown', 'required-key', true, 'NASA ADS requires an API key; full text is restricted to the OA/authorized subset.'],
  ieee: ['restricted', 'required-key', true, 'IEEE API requires a key; metadata and preview links only, no full-text download.'],
  core: ['open_access', 'required-key', true, 'CORE requires an API key for reliable access; OA full text depends on the deposited item.'],
  zenodo: ['open_access', 'open', false, 'Zenodo deposits are usually open; per-record licence must be read from metadata.'],
  hal: ['open_access', 'open', false, 'HAL archives are commonly open; per-record licence and access state still apply.'],
  base: ['unknown', 'open', false, 'BASE indexes institutional repositories; availability is per document.'],
  biorxiv: ['open_access', 'open', false, 'bioRxiv preprints are open access; no citation graph is exposed.'],
  medrxiv: ['open_access', 'open', false, 'medRxiv preprints are open access; no citation graph is exposed.'],
  openreview: ['open_access', 'open', false, 'OpenReview metadata and papers are openly accessible subject to venue settings.'],
  osf: ['unknown', 'open', false, 'OSF project metadata is open; file access is per project.'],
  archive: ['licensed', 'open', false, 'Internet Archive metadata is open; scanned-book borrowing and downloads are item-specific and may require an account.'],
  openlibrary: ['restricted', 'open', false, 'Open Library bibliographic metadata is open; lending copies are restricted.'],
  googlebooks: ['preview', 'open', false, 'Google Books API returns bibliographic metadata and preview/source links only; no full text.'],
  gutenberg: ['open_access', 'open', false, 'Project Gutenberg titles are public domain in their source jurisdiction; local law may differ.'],
  annas: ['preview', 'opt-in', false, 'Bibliographic metadata only through an explicitly enabled, metadata-only existing client; never downloads.'],
  zlib: ['restricted', 'opt-in', false, 'Existing Z-Library surface is opt-in and download-capable; this adapter exposes metadata/preview only and never resolves a file.']
};

/** New connectors in connectors/sources/ (plus aliases created by the registry). */
const NEW_NOTES = {
  'googlebooks-unified': ['preview', 'open', false, 'Direct volumes API; metadata and preview/source links only, subject to Google\'s unkeyed quota.'],
  wikisource: ['open_access', 'open', false, 'Wikisource hosts public-domain and freely licensed texts; per-work licence must be checked on the page.'],
  wikidata: ['open_access', 'open', false, 'Wikidata structured data is CC0; the public SPARQL endpoint is rate limited and this connector returns entity metadata only.'],
  'wikimedia-commons': ['open_access', 'open', false, 'Commons files carry per-file licences read from extmetadata; this connector emits links only and never downloads a file.'],
  github: ['unknown', 'optional-key', false, 'Public repository metadata is free; code licences are per repository and unkeyed API limits are low. GITHUB_TOKEN raises the limit.'],
  'nasa-ntrs': ['unknown', 'open', false, 'NASA NTRS citation metadata is public; the OA subset has downloadable reports, which this connector leaves as links only.'],
  hathitrust: ['restricted', 'authorized-only', true, 'HathiTrust Bib API is identifier-based and authorized-use only; unavailable without a configured credential, never a full-text bypass.'],
  'annas-legal': ['preview', 'metadata-only', true, 'Metadata-only through an explicitly supplied legal interface. Never bypasses auth, paywall or DRM; emits source/preview links only.'],
  googlebooks: ['preview', 'open', false, 'Google Books API: bibliographic metadata and preview/source links only. The id is shared with the existing books.js source; the registry aliases duplicates.'],
  wikipedia: ['open_access', 'open', false, 'Wikipedia MediaWiki API returns CC-BY-SA-4.0 article summaries, thumbnails, and HTML/PDF links; media files carry per-file licences.'],
  searxng: ['preview', 'optional-key', false, 'SearXNG queries a user-configured instance (ldr.searxng.url / SEARXNG_URL) with format=json; unavailable unless configured.'],
  wikinews: ['open_access', 'open', false, 'Wikinews MediaWiki search returns CC-BY-2.5 news article metadata and source links.'],
  wayback: ['preview', 'open', false, 'Wayback Machine queries CDX snapshots for URL/domain searches and archive.org metadata for keyword queries; preview/source links only.'],
  'annas-openlib': ['preview', 'required-key', true, "Anna's Archive / OpenlibExtended delegates to the configured local acquisition service when an account key is set; unavailable otherwise."]
};

/** Human labels kept separate so the notes table stays scannable. */
const EXISTING_LABELS = {
  arxiv: 'arXiv', semanticscholar: 'Semantic Scholar', openalex: 'OpenAlex', crossref: 'Crossref',
  europepmc: 'Europe PMC', pmc: 'PubMed Central', pubmed: 'PubMed', doaj: 'DOAJ', openaire: 'OpenAIRE',
  opencitations: 'OpenCitations', unpaywall: 'Unpaywall', nasaads: 'NASA ADS', ieee: 'IEEE Xplore',
  core: 'CORE', zenodo: 'Zenodo', hal: 'HAL', base: 'BASE', biorxiv: 'bioRxiv', medrxiv: 'medRxiv',
  openreview: 'OpenReview', osf: 'OSF', archive: 'Internet Archive', openlibrary: 'Open Library',
  googlebooks: 'Google Books', gutenberg: 'Project Gutenberg', annas: 'Anna’s Archive (catalogue)',
  zlib: 'Z-Library (opt-in surface)'
};
const NEW_LABELS = {
  'googlebooks-unified': 'Google Books (direct)', wikisource: 'Wikisource', wikidata: 'Wikidata (SPARQL)',
  'wikimedia-commons': 'Wikimedia Commons', github: 'GitHub', 'nasa-ntrs': 'NASA NTRS',
  hathitrust: 'HathiTrust (authorized)', 'annas-legal': 'Anna’s Archive (legal metadata)',
  wikipedia: 'Wikipedia', searxng: 'SearXNG', wikinews: 'Wikinews',
  wayback: 'Wayback Machine', 'annas-openlib': "Anna's Archive / OpenlibExtended"
};

const AVAILABILITY_MATRIX = Object.create(null);

function addRow(id, name, row) {
  AVAILABILITY_MATRIX[id] = {
    id,
    name,
    availability: row[0],
    access: row[1],
    requiresAuth: row[2],
    note: row[3]
  };
}

for (const id of Object.keys(EXISTING_NOTES)) addRow(id, EXISTING_LABELS[id] || id, EXISTING_NOTES[id]);
for (const id of Object.keys(NEW_NOTES)) addRow(id, NEW_LABELS[id] || id, NEW_NOTES[id]);

function listAvailability() {
  return Object.keys(AVAILABILITY_MATRIX).sort().map((id) => Object.assign({}, AVAILABILITY_MATRIX[id]));
}

function getAvailability(id) {
  const row = AVAILABILITY_MATRIX[String(id)];
  return row ? Object.assign({}, row) : null;
}

function availabilityNoteFor(id) {
  const row = AVAILABILITY_MATRIX[String(id)];
  return row ? row.note : `No availability information is declared for ${String(id)}.`;
}

module.exports = {
  AVAILABILITY_MATRIX,
  EXISTING_NOTES,
  NEW_NOTES,
  listAvailability,
  getAvailability,
  availabilityNoteFor
};
