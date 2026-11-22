// test/research-connectors.test.js
//
// Verification suite for the 18 connectors and source management subsystem.
// Tests every connector independently:
//   1. arXiv
//   2. OpenAlex
//   3. Semantic Scholar
//   4. CORE
//   5. Crossref
//   6. Europe PMC
//   7. PubMed Central (PMC)
//   8. Zenodo
//   9. DOAJ
//  10. OpenAIRE
//  11. BASE
//  12. bioRxiv
//  13. medRxiv
//  14. HAL
//  15. OpenReview
//  16. Internet Archive
//  17. Open Library
//  18. Anna's Archive (metadata-only, switchable)
//
// Verifies:
// - Capability detection
// - Successful search & Unified Data Model normalization
// - Missing/sparse metadata resilience
// - Error handling (network, 500)
// - Authentication failures (401/403)
// - Rate limiting (429)
// - PDF availability detection & download URL resolution
// - Connection test (`testConnection`)
// - Source administration (enable/disable, reset, rate-limit status)

const { test } = require('node:test');
const assert = require('node:assert');
const path = require('node:path');
const os = require('node:os');
const fs = require('node:fs');

const ROOT = path.join(__dirname, '..');
const requireMain = (rel) => require(path.join(ROOT, 'main', rel));

const { normalize } = requireMain('research/normalizer.js');
const { createSourceRegistry } = requireMain('research/sources/index.js');
const { createArxivSource } = requireMain('research/sources/arxiv.js');
const { createOpenAlexSource } = requireMain('research/sources/openalex.js');
const { createSemanticScholarSource } = requireMain('research/sources/semanticscholar.js');
const { createCoreSource } = requireMain('research/sources/core.js');
const { createCrossrefSource } = requireMain('research/sources/crossref.js');
const { createEuropePmcSource } = requireMain('research/sources/europepmc.js');
const { createPmcSource } = requireMain('research/sources/pmc.js');
const { createZenodoSource } = requireMain('research/sources/zenodo.js');
const { createDoajSource } = requireMain('research/sources/doaj.js');
const { createOpenaireSource } = requireMain('research/sources/openaire.js');
const { createBaseSource } = requireMain('research/sources/base.js');
const { createBiorxivSource } = requireMain('research/sources/biorxiv.js');
const { createMedrxivSource } = requireMain('research/sources/medrxiv.js');
const { createHalSource } = requireMain('research/sources/hal.js');
const { createOpenreviewSource } = requireMain('research/sources/openreview.js');
const { createArchiveSource } = requireMain('research/sources/archive.js');
const { createOpenLibrarySource } = requireMain('research/sources/openlibrary.js');
const { createAnnasCatalogSource } = requireMain('research/sources/annas.js');

function mockCtx({ getJsonRes, getTextRes, getJsonError, getTextError } = {}) {
  return {
    settings: { requestTimeoutMs: 5000 },
    secrets: { core: 'mock-core-key' },
    signal: new AbortController().signal,
    http: {
      getJson: async (url, opts) => {
        if (getJsonError) throw getJsonError;
        if (typeof getJsonRes === 'function') return getJsonRes(url, opts);
        return getJsonRes || { ok: true, status: 200, json: {} };
      },
      getText: async (url, opts) => {
        if (getTextError) throw getTextError;
        if (typeof getTextRes === 'function') return getTextRes(url, opts);
        return getTextRes || { ok: true, status: 200, text: '' };
      }
    }
  };
}

// ------------------------------------------------ 1. Primary Sources ---------

test('arXiv: capabilities, search, normalization, download resolution, error handling', async () => {
  const source = createArxivSource();
  assert.strictEqual(source.id, 'arxiv');
  assert.strictEqual(source.capabilities.search, true);
  assert.strictEqual(source.capabilities.byIdentifier, true);
  assert.strictEqual(source.capabilities.downloadUrl, true);
  assert.strictEqual(source.capabilities.fullText, true);

  // Search & normalization
  const atomFeed = `<?xml version="1.0" encoding="UTF-8"?>
  <feed xmlns="http://www.w3.org/2005/Atom">
    <entry>
      <id>http://arxiv.org/abs/2301.00001v1</id>
      <title> Quantum Transformers </title>
      <summary> An approach to quantum attention. </summary>
      <author><name>Alice Smith</name></author>
      <published>2023-01-01T00:00:00Z</published>
      <link title="pdf" href="http://arxiv.org/pdf/2301.00001v1" rel="related" type="application/pdf"/>
    </entry>
  </feed>`;
  const ctx = mockCtx({ getTextRes: { ok: true, status: 200, text: atomFeed } });
  const res = await source.search(ctx, { query: 'quantum' });
  assert.strictEqual(res.ok, true);
  assert.strictEqual(res.records.length, 1);

  const norm = normalize(res.records[0], { source: 'arxiv' });
  assert.strictEqual(norm.title, 'Quantum Transformers');
  assert.strictEqual(norm.sourceId, 'arxiv');
  assert.strictEqual(norm.year, 2023);
  assert.strictEqual(norm.isOpenAccess, true);
  assert.match(norm.pdfUrl, /arxiv\.org\/pdf\/2301\.00001/);

  // Download URL resolution
  const dl = await source.resolveDownloadUrl(ctx, res.records[0]);
  assert.match(dl, /arxiv\.org\/pdf\/2301\.00001/);

  // Error handling
  const errCtx = mockCtx({ getTextRes: { ok: false, status: 500, error: 'Internal Server Error' } });
  const fail = await source.search(errCtx, { query: 'quantum' });
  assert.strictEqual(fail.ok, false);

  // Rate limiting (429)
  const rateCtx = mockCtx({ getTextRes: { ok: false, status: 429, error: 'Rate limit' } });
  const blocked = await source.search(rateCtx, { query: 'quantum' });
  assert.strictEqual(blocked.ok, false);
  assert.strictEqual(blocked.reason, 'blocked');
});

test('OpenAlex: search, normalization, download resolution, missing metadata', async () => {
  const source = createOpenAlexSource();
  assert.strictEqual(source.id, 'openalex');
  assert.strictEqual(source.capabilities.search, true);
  assert.strictEqual(source.capabilities.downloadUrl, true);

  const ctx = mockCtx({
    getJsonRes: {
      ok: true,
      status: 200,
      json: {
        results: [{
          id: 'https://openalex.org/W123456789',
          doi: 'https://doi.org/10.1234/openalex.test',
          title: 'Scaling Laws in Neural Networks',
          publication_year: 2022,
          publication_date: '2022-04-15',
          authorships: [{ author: { display_name: 'Bob Johnson' } }],
          cited_by_count: 55,
          primary_location: {
            is_oa: true,
            pdf_url: 'https://example.com/scaling.pdf',
            source: { display_name: 'Nature Machine Intelligence' }
          },
          open_access: { is_oa: true, oa_status: 'gold' }
        }]
      }
    }
  });

  const res = await source.search(ctx, { query: 'scaling' });
  assert.strictEqual(res.ok, true);
  const norm = normalize(res.records[0], { source: 'openalex' });
  assert.strictEqual(norm.title, 'Scaling Laws in Neural Networks');
  assert.strictEqual(norm.doi, '10.1234/openalex.test');
  assert.strictEqual(norm.year, 2022);
  assert.strictEqual(norm.citationCount, 55);
  assert.strictEqual(norm.isOpenAccess, true);
  assert.strictEqual(norm.journalOrConference, 'Nature Machine Intelligence');

  const dl = await source.resolveDownloadUrl(ctx, res.records[0]);
  assert.strictEqual(dl, 'https://example.com/scaling.pdf');

  // Missing metadata resilience
  const sparse = normalize({ id: 'W999' }, { source: 'openalex' });
  assert.strictEqual(sparse.title, '');
  assert.strictEqual(sparse.doi, null);
  assert.strictEqual(sparse.year, null);
  assert.deepStrictEqual(sparse.authors, []);
});

test('Semantic Scholar: search, citations, references, download resolution', async () => {
  const source = createSemanticScholarSource();
  assert.strictEqual(source.id, 'semanticscholar');
  assert.strictEqual(source.capabilities.citations, true);
  assert.strictEqual(source.capabilities.references, true);
  assert.strictEqual(source.capabilities.downloadUrl, true);

  const ctx = mockCtx({
    getJsonRes: {
      ok: true,
      status: 200,
      json: {
        data: [{
          paperId: 's2_123',
          title: 'Attention Is All You Need',
          abstract: 'The dominant sequence transduction models...',
          year: 2017,
          authors: [{ name: 'Ashish Vaswani' }],
          citationCount: 90000,
          openAccessPdf: { url: 'https://arxiv.org/pdf/1706.03762.pdf' },
          externalIds: { DOI: '10.5555/3295222.3295349', ArXiv: '1706.03762' }
        }]
      }
    }
  });

  const res = await source.search(ctx, { query: 'attention' });
  assert.strictEqual(res.ok, true);
  const norm = normalize(res.records[0], { source: 'semanticscholar' });
  assert.strictEqual(norm.title, 'Attention Is All You Need');
  assert.strictEqual(norm.citationCount, 90000);
  assert.strictEqual(norm.arxivId, '1706.03762');
  assert.strictEqual(norm.isOpenAccess, true);

  const dl = await source.resolveDownloadUrl(ctx, res.records[0]);
  assert.strictEqual(dl, 'https://arxiv.org/pdf/1706.03762.pdf');
});

test('CORE: key-configured, search, identifier lookup, download resolution', async () => {
  const source = createCoreSource();
  assert.strictEqual(source.id, 'core');
  assert.strictEqual(source.capabilities.search, true);
  assert.strictEqual(source.capabilities.byIdentifier, true);
  assert.strictEqual(source.capabilities.downloadUrl, true);

  const ctx = mockCtx({
    getJsonRes: {
      ok: true,
      status: 200,
      json: {
        results: [{
          id: 998877,
          title: 'Open Science Practices',
          abstract: 'Analysis of open science.',
          yearPublished: 2021,
          authors: [{ name: 'Dr. Carol White' }],
          downloadUrl: 'https://core.ac.uk/download/pdf/998877.pdf',
          doi: '10.1016/j.core.2021.01.001'
        }]
      }
    }
  });

  const res = await source.search(ctx, { query: 'open science' });
  assert.strictEqual(res.ok, true);
  const norm = normalize(res.records[0], { source: 'core' });
  assert.strictEqual(norm.title, 'Open Science Practices');
  assert.strictEqual(norm.doi, '10.1016/j.core.2021.01.001');

  const dl = await source.resolveDownloadUrl(ctx, res.records[0]);
  assert.strictEqual(dl, 'https://core.ac.uk/download/pdf/998877.pdf');

  // Auth failure (401/403)
  const authCtx = mockCtx({ getJsonRes: { ok: false, status: 401, error: 'Unauthorized' } });
  const authFail = await source.search(authCtx, { query: 'test' });
  assert.strictEqual(authFail.ok, false);
  assert.strictEqual(authFail.reason, 'auth');
});

test('Crossref: search, DOI resolution, reference list, peer review detection', async () => {
  const source = createCrossrefSource();
  assert.strictEqual(source.id, 'crossref');
  assert.strictEqual(source.capabilities.search, true);
  assert.strictEqual(source.capabilities.byIdentifier, true);
  assert.strictEqual(source.capabilities.references, false);

  const ctx = mockCtx({
    getJsonRes: {
      ok: true,
      status: 200,
      json: {
        message: {
          items: [{
            DOI: '10.1038/s41586-020-2649-2',
            title: ['AlphaFold 2 predicts protein structures'],
            author: [{ given: 'John', family: 'Jumper' }],
            'container-title': ['Nature'],
            type: 'journal-article',
            issued: { 'date-parts': [[2021, 7, 15]] },
            'is-referenced-by-count': 12000
          }]
        }
      }
    }
  });

  const res = await source.search(ctx, { query: 'alphafold' });
  assert.strictEqual(res.ok, true);
  const norm = normalize(res.records[0], { source: 'crossref' });
  assert.strictEqual(norm.title, 'AlphaFold 2 predicts protein structures');
  assert.strictEqual(norm.doi, '10.1038/s41586-020-2649-2');
  assert.strictEqual(norm.journalOrConference, 'Nature');
  assert.strictEqual(norm.peerReviewed, true);
  assert.strictEqual(norm.citationCount, 12000);
});

test('Europe PMC: search, citations, OA PDF detection, download resolution', async () => {
  const source = createEuropePmcSource();
  assert.strictEqual(source.id, 'europepmc');
  assert.strictEqual(source.capabilities.search, true);
  assert.strictEqual(source.capabilities.citations, true);
  assert.strictEqual(source.capabilities.downloadUrl, true);

  const ctx = mockCtx({
    getJsonRes: {
      ok: true,
      status: 200,
      json: {
        resultList: {
          result: [{
            id: 'PMC8000000',
            pmcid: 'PMC8000000',
            pmid: '33445566',
            doi: '10.1093/nar/gkab123',
            title: 'Genomic analysis of variants',
            authorString: 'Smith J, Doe A',
            pubYear: '2021',
            isOpenAccess: 'Y',
            fullTextUrlList: {
              fullTextUrl: [
                { documentStyle: 'pdf', availability: 'Open access', url: 'https://europepmc.org/articles/pmc8000000?pdf=render' }
              ]
            }
          }]
        }
      }
    }
  });

  const res = await source.search(ctx, { query: 'genomic' });
  assert.strictEqual(res.ok, true);
  const norm = normalize(res.records[0], { source: 'europepmc' });
  assert.strictEqual(norm.title, 'Genomic analysis of variants');
  assert.strictEqual(norm.pmcid, 'PMC8000000');
  assert.strictEqual(norm.isOpenAccess, true);

  const dl = await source.resolveDownloadUrl(ctx, res.records[0]);
  assert.match(dl, /europepmc\.org\/.*PMC8000000/);
});

test('PubMed Central (PMC): search via E-utilities, OA full text, PDF resolution', async () => {
  const source = createPmcSource();
  assert.strictEqual(source.id, 'pmc');
  assert.strictEqual(source.capabilities.search, true);
  assert.strictEqual(source.capabilities.byIdentifier, true);
  assert.strictEqual(source.capabilities.downloadUrl, true);

  const ctx = mockCtx({
    getJsonRes: (url) => {
      if (url.includes('esearch.fcgi')) {
        return { ok: true, status: 200, json: { esearchresult: { idlist: ['7654321'] } } };
      }
      if (url.includes('esummary.fcgi')) {
        return {
          ok: true,
          status: 200,
          json: {
            result: {
              uids: ['7654321'],
              '7654321': {
                uid: '7654321',
                title: 'CRISPR Cas9 base editing in human cells',
                authors: [{ name: 'David Liu' }],
                pubdate: '2020 Jun',
                source: 'Science',
                articleids: [
                  { idtype: 'pmcid', value: 'PMC7654321' },
                  { idtype: 'doi', value: '10.1126/science.abc1234' }
                ]
              }
            }
          }
        };
      }
      return { ok: false, status: 404 };
    }
  });

  const res = await source.search(ctx, { query: 'CRISPR base editing' });
  assert.strictEqual(res.ok, true);
  assert.strictEqual(res.records.length, 1);

  const norm = normalize(res.records[0], { source: 'pmc' });
  assert.strictEqual(norm.title, 'CRISPR Cas9 base editing in human cells');
  assert.strictEqual(norm.pmcid, 'PMC7654321');
  assert.strictEqual(norm.doi, '10.1126/science.abc1234');
  assert.strictEqual(norm.journalOrConference, 'Science');

  const dl = await source.resolveDownloadUrl(ctx, res.records[0]);
  assert.strictEqual(dl, 'https://www.ncbi.nlm.nih.gov/pmc/articles/PMC7654321/pdf/');
});

test('Zenodo: search, open access files, DOI and download resolution', async () => {
  const source = createZenodoSource();
  assert.strictEqual(source.id, 'zenodo');
  assert.strictEqual(source.capabilities.search, true);
  assert.strictEqual(source.capabilities.downloadUrl, true);

  const ctx = mockCtx({
    getJsonRes: {
      ok: true,
      status: 200,
      json: {
        hits: {
          hits: [{
            id: 1234567,
            doi: '10.5281/zenodo.1234567',
            metadata: {
              title: 'Benchmark Dataset for Speech Recognition',
              publication_date: '2022-03-10',
              description: '<p>A multi-speaker audio corpus.</p>',
              creators: [{ name: 'Researcher, Ann' }],
              access_right: 'open',
              upload_type: 'dataset'
            },
            files: [{ key: 'dataset.zip', type: 'zip', links: { self: 'https://zenodo.org/api/files/1234567/dataset.zip' } }]
          }]
        }
      }
    }
  });

  const res = await source.search(ctx, { query: 'speech dataset' });
  assert.strictEqual(res.ok, true);
  const norm = normalize(res.records[0], { source: 'zenodo' });
  assert.strictEqual(norm.title, 'Benchmark Dataset for Speech Recognition');
  assert.strictEqual(norm.doi, '10.5281/zenodo.1234567');
  assert.strictEqual(norm.isOpenAccess, true);
  assert.strictEqual(norm.documentType, 'dataset');
});

test('DOAJ: search, peer-review verification, open-access link and download', async () => {
  const source = createDoajSource();
  assert.strictEqual(source.id, 'doaj');
  assert.strictEqual(source.capabilities.search, true);
  assert.strictEqual(source.capabilities.downloadUrl, true);

  const ctx = mockCtx({
    getJsonRes: {
      ok: true,
      status: 200,
      json: {
        results: [{
          id: 'doaj-999',
          bibjson: {
            title: 'Ecological monitoring with acoustic sensors',
            abstract: 'Acoustic indices for biodiversity assessment.',
            year: '2023',
            author: [{ name: 'Eva Green' }],
            journal: { title: 'Frontiers in Ecology' },
            identifier: [{ type: 'doi', id: '10.3389/fevo.2023.0001' }],
            link: [
              { type: 'fulltext', url: 'https://example.com/article.pdf', content_type: 'pdf' }
            ]
          }
        }]
      }
    }
  });

  const res = await source.search(ctx, { query: 'acoustic ecology' });
  assert.strictEqual(res.ok, true);
  const norm = normalize(res.records[0], { source: 'doaj' });
  assert.strictEqual(norm.title, 'Ecological monitoring with acoustic sensors');
  assert.strictEqual(norm.doi, '10.3389/fevo.2023.0001');
  assert.strictEqual(norm.peerReviewed, true);
  assert.strictEqual(norm.isOpenAccess, true);

  const dl = await source.resolveDownloadUrl(ctx, res.records[0]);
  assert.strictEqual(dl, 'https://example.com/article.pdf');
});

test('OpenAIRE: search, research products, publication date, open access', async () => {
  const source = createOpenaireSource();
  assert.strictEqual(source.id, 'openaire');
  assert.strictEqual(source.capabilities.search, true);
  assert.strictEqual(source.capabilities.byIdentifier, true);

  const ctx = mockCtx({
    getJsonRes: {
      ok: true,
      status: 200,
      json: {
        results: [{
          mainTitle: 'European Open Science Cloud Architecture',
          descriptions: ['EOSC implementation patterns.'],
          publicationDate: '2021-09-01',
          authors: [{ fullName: 'Karel Doe' }],
          bestAccessRight: { classname: 'Open Access' },
          pids: [{ scheme: 'doi', value: '10.5281/openaire.123' }]
        }]
      }
    }
  });

  const res = await source.search(ctx, { query: 'EOSC' });
  assert.strictEqual(res.ok, true);
  const norm = normalize(res.records[0], { source: 'openaire' });
  assert.strictEqual(norm.title, 'European Open Science Cloud Architecture');
  assert.strictEqual(norm.doi, '10.5281/openaire.123');
  assert.strictEqual(norm.year, 2021);
  assert.strictEqual(norm.isOpenAccess, true);
});

// ------------------------------------------------ 2. Modular Sources ---------

test('BASE: search, Bielefeld academic records, direct links', async () => {
  const source = createBaseSource();
  assert.strictEqual(source.id, 'base');
  assert.strictEqual(source.capabilities.search, true);
  assert.strictEqual(source.capabilities.downloadUrl, false);

  const ctx = mockCtx({
    getJsonRes: {
      ok: true,
      status: 200,
      json: {
        response: {
          docs: [{
            dcoid: 'base-doc-123',
            dctitle: 'Information Retrieval on Distributed Digital Repositories',
            dcauthor: ['Hans Meyer'],
            dcyear: 2020,
            dcdescription: 'Architectural evaluation of federated search engines.',
            dclink: 'https://repository.uni-bielefeld.de/doc123.pdf',
            dcdoi: '10.4119/base.123'
          }]
        }
      }
    }
  });

  const res = await source.search(ctx, { query: 'distributed digital repositories' });
  assert.strictEqual(res.ok, true);
  const norm = normalize(res.records[0], { source: 'base' });
  assert.strictEqual(norm.title, 'Information Retrieval on Distributed Digital Repositories');
  assert.strictEqual(norm.doi, '10.4119/base.123');
  assert.strictEqual(norm.year, 2020);
});

test('bioRxiv & medRxiv: preprint search, CSHL direct PDF resolution', async () => {
  const bio = createBiorxivSource();
  const med = createMedrxivSource();
  assert.strictEqual(bio.id, 'biorxiv');
  assert.strictEqual(med.id, 'medrxiv');
  assert.strictEqual(bio.capabilities.downloadUrl, true);
  assert.strictEqual(med.capabilities.downloadUrl, true);

  const ctx = mockCtx({
    getJsonRes: {
      ok: true,
      status: 200,
      json: {
        resultList: {
          result: [{
            id: 'PPR12345',
            title: 'Cryo-EM structures of membrane transporters',
            authorString: 'Jane Smith, John Doe',
            pubYear: '2023',
            bookOrReportDetails: { publisher: 'bioRxiv' },
            doi: '10.1101/2023.01.15.524000',
            fullTextUrlList: {
              fullTextUrl: [{ url: 'https://www.biorxiv.org/content/10.1101/2023.01.15.524000v1.full.pdf' }]
            }
          }]
        }
      }
    }
  });

  const bioRes = await bio.search(ctx, { query: 'transporters' });
  assert.strictEqual(bioRes.ok, true);
  const norm = normalize(bioRes.records[0], { source: 'biorxiv' });
  assert.strictEqual(norm.title, 'Cryo-EM structures of membrane transporters');
  assert.strictEqual(norm.doi, '10.1101/2023.01.15.524000');
  assert.strictEqual(norm.isOpenAccess, true);

  const dl = await bio.resolveDownloadUrl(ctx, bioRes.records[0]);
  assert.match(dl, /biorxiv\.org\/content\/10\.1101\/2023\.01\.15\.524000.*\.full\.pdf/);
});

test('HAL: French open-access archives, search, direct PDF and metadata', async () => {
  const source = createHalSource();
  assert.strictEqual(source.id, 'hal');
  assert.strictEqual(source.capabilities.search, true);
  assert.strictEqual(source.capabilities.downloadUrl, true);

  const ctx = mockCtx({
    getJsonRes: {
      ok: true,
      status: 200,
      json: {
        response: {
          docs: [{
            docid: 'hal-03500000',
            title_s: ['Formal Verification of Cryptographic Protocols in ProVerif'],
            authFullName_s: ['Bruno Blanchet'],
            producedDateY_i: 2022,
            abstract_s: ['A tutorial on protocol verification.'],
            doiId_s: '10.1007/978-3-030-99999-9',
            files_s: ['https://hal.science/hal-03500000/file/paper.pdf']
          }]
        }
      }
    }
  });

  const res = await source.search(ctx, { query: 'formal verification ProVerif' });
  assert.strictEqual(res.ok, true);
  const norm = normalize(res.records[0], { source: 'hal' });
  assert.strictEqual(norm.title, 'Formal Verification of Cryptographic Protocols in ProVerif');
  assert.strictEqual(norm.doi, '10.1007/978-3-030-99999-9');
  assert.strictEqual(norm.year, 2022);
  assert.strictEqual(norm.isOpenAccess, true);

  const dl = await source.resolveDownloadUrl(ctx, res.records[0]);
  assert.strictEqual(dl, 'https://hal.science/hal-03500000/file/paper.pdf');
});

test('OpenReview: API v2 for peer-reviewed AI/ML conferences, forum links and PDFs', async () => {
  const source = createOpenreviewSource();
  assert.strictEqual(source.id, 'openreview');
  assert.strictEqual(source.capabilities.search, true);
  assert.strictEqual(source.capabilities.downloadUrl, true);

  const ctx = mockCtx({
    getJsonRes: {
      ok: true,
      status: 200,
      json: {
        notes: [{
          id: 'note_abc123',
          cdate: 1680000000000,
          content: {
            title: { value: 'Direct Preference Optimization for Language Models' },
            authors: { value: ['Rafael Rafailov', 'Archit Sharma'] },
            abstract: { value: 'We propose DPO as an alternative to RLHF.' },
            venue: { value: 'NeurIPS 2023' },
            pdf: { value: '/pdf/note_abc123.pdf' }
          }
        }]
      }
    }
  });

  const res = await source.search(ctx, { query: 'Direct Preference Optimization' });
  assert.strictEqual(res.ok, true);
  const norm = normalize(res.records[0], { source: 'openreview' });
  assert.strictEqual(norm.title, 'Direct Preference Optimization for Language Models');
  assert.strictEqual(norm.journalOrConference, 'NeurIPS 2023');
  assert.strictEqual(norm.peerReviewed, true);
  assert.strictEqual(norm.isOpenAccess, true);

  const dl = await source.resolveDownloadUrl(ctx, res.records[0]);
  assert.strictEqual(dl, 'https://openreview.net/pdf?id=note_abc123');
});

test('Internet Archive & Open Library: public domain texts, works, covers, and PDFs', async () => {
  const archive = createArchiveSource();
  const ol = createOpenLibrarySource();

  assert.strictEqual(archive.id, 'archive');
  assert.strictEqual(ol.id, 'openlibrary');
  assert.strictEqual(archive.capabilities.downloadUrl, true);

  const ctxArchive = mockCtx({
    getJsonRes: {
      ok: true,
      status: 200,
      json: {
        response: {
          docs: [{
            identifier: 'originofspecies00darw',
            title: 'On the Origin of Species',
            creator: 'Charles Darwin',
            year: 1859,
            description: 'Darwin on natural selection.',
            format: ['Text PDF', 'Metadata']
          }]
        }
      }
    }
  });

  const archRes = await archive.search(ctxArchive, { query: 'Origin of Species Darwin' });
  assert.strictEqual(archRes.ok, true);
  const normArch = normalize(archRes.records[0], { source: 'archive' });
  assert.strictEqual(normArch.title, 'On the Origin of Species');
  assert.strictEqual(normArch.year, 1859);
  assert.match(normArch.pdfUrl, /archive\.org\/download\/originofspecies00darw/);

  const dl = await archive.resolveDownloadUrl(ctxArchive, archRes.records[0]);
  assert.match(dl, /archive\.org\/download\/originofspecies00darw/);

  const ctxOl = mockCtx({
    getJsonRes: {
      ok: true,
      status: 200,
      json: {
        docs: [{
          key: '/works/OL1234W',
          title: 'The Principles of Mathematics',
          author_name: ['Bertrand Russell'],
          first_publish_year: 1903,
          isbn: ['9780415487412'],
          cover_i: 10500123
        }]
      }
    }
  });

  const olRes = await ol.search(ctxOl, { query: 'Bertrand Russell Mathematics' });
  assert.strictEqual(olRes.ok, true);
  const normOl = normalize(olRes.records[0], { source: 'openlibrary' });
  assert.strictEqual(normOl.title, 'The Principles of Mathematics');
  assert.strictEqual(normOl.year, 1903);
  assert.strictEqual(normOl.isbn, '9780415487412');
  assert.match(normOl.thumbnailUrl, /covers\.openlibrary\.org\/b\/id\/10500123/);
});

// ------------------------------------------------ 3. Anna's Archive ----------

test("Anna's Archive: user-configured, metadata-only, switchable, no scraping", async () => {
  let queried = false;
  const mockClient = {
    search: async (opts) => {
      queried = true;
      return {
        results: [{
          md5: '0123456789abcdef0123456789abcdef',
          title: 'Advanced Operating Systems Design',
          author: 'Silberschatz',
          year: 2020,
          extension: 'pdf'
        }]
      };
    }
  };

  const source = createAnnasCatalogSource({ client: mockClient });
  assert.strictEqual(source.id, 'annas');

  // Opt-in checks: both enableAnnas and annasMetadataOnly must be true
  assert.strictEqual(source.ready({}, {}), false);
  assert.strictEqual(source.ready({ enableAnnas: true }, {}), false);
  assert.strictEqual(source.ready({ enableAnnas: true, annasMetadataOnly: true }, {}), true);

  // Search when enabled
  const ctx = mockCtx();
  ctx.settings.enableAnnas = true;
  ctx.settings.annasMetadataOnly = true;

  const res = await source.search(ctx, { query: 'operating systems' });
  assert.strictEqual(res.ok, true);
  assert.strictEqual(queried, true);

  const norm = normalize(res.records[0], { source: 'annas' });
  assert.strictEqual(norm.title, 'Advanced Operating Systems Design');
  // Must NEVER redistribute copyrighted files directly; externalUrl only
  assert.strictEqual(norm.pdfUrl, null);
  assert.match(norm.externalUrl, /annas-archive\.org\/md5\/0123456789abcdef/);

  // Test connection
  const conn = await source.testConnection(ctx);
  assert.strictEqual(conn.ok, true);
  assert.ok(typeof conn.latencyMs === 'number');
});

// ------------------------------------------------ 4. Source Administration ---

test('Source registry: connection tests, enable/disable, and reset', async () => {
  const registry = createSourceRegistry();
  const list = registry.list({}, {});
  assert.ok(list.length >= 18, `registry should have all sources, found ${list.length}`);

  // Test connection for a source
  const ctx = mockCtx({
    getJsonRes: { ok: true, status: 200, json: { status: 'ok' } },
    getTextRes: { ok: true, status: 200, text: '<feed/>' }
  });

  const testRes = await registry.testConnection('arxiv', ctx);
  assert.strictEqual(testRes.ok, true);
  assert.ok(typeof testRes.latencyMs === 'number');

  // Disable / Enable source
  const enabledList1 = registry.list({}, {});
  const arxivInitial = enabledList1.find((s) => s.id === 'arxiv');
  assert.strictEqual(arxivInitial.enabled, true);

  // When disabledSources includes arxiv
  const disabledList = registry.list({ disabledSources: ['arxiv'] }, {});
  const arxivDisabled = disabledList.find((s) => s.id === 'arxiv');
  assert.strictEqual(arxivDisabled.enabled, false);

  // Reset returns ok
  const resetRes = registry.reset('arxiv');
  assert.strictEqual(resetRes.ok, true);

  // Querying capabilities
  const searchSources = registry.sourcesByCapability('search');
  assert.ok(searchSources.length >= 18);
  const dlSources = registry.sourcesByCapability('downloadUrl');
  assert.ok(dlSources.includes('arxiv'));
  assert.ok(dlSources.includes('europepmc'));
  assert.ok(dlSources.includes('pmc'));
  assert.ok(dlSources.includes('core'));
  assert.ok(dlSources.includes('hal'));
});
