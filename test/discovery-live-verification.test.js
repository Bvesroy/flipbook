'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
const os = require('node:os');

const { createSourceRegistry } = require('../main/research/sources/index');
const { createHubSearch } = require('../main/discovery/search');
const { createDiscoveryService } = require('../main/discovery/service');
const { parseQuery, checkTypos, getRelatedKeywords, getSuggestions } = require('../main/discovery/intelligence');
const { applyFilters } = require('../main/discovery/filters');
const { sortResults } = require('../main/discovery/sorting');
const { mergeSearchResults } = require('../main/discovery/merging');

test('LIVE VERIFICATION: Universal Multi-Source Research Search Engine', async (t) => {
  // Setup temporary data directory for clean persistence testing
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'flipbook-discovery-live-'));
  const storePath = path.join(tmpDir, 'store.json');
  const fakeStore = {
    _data: {},
    getState(k) { return this._data[k]; },
    setState(k, v) { this._data[k] = v; }
  };

  const registry = createSourceRegistry({
    settings: {
      enableArxiv: true,
      enableCrossref: true,
      enableOpenAlex: true,
      enableSemanticScholar: true,
      enableEuropePmc: true,
      enableDoaj: true
    }
  });

  const fakeQueue = {
    add: () => ({ ok: true, id: 'dl-1' }),
    list: () => [],
    stats: () => ({ running: 0, queued: 0, done: 0, failed: 0, bytes: 0, bytesPerSecond: 0, concurrency: 4, paused: false }),
    cancel: () => {},
    cancelAll: () => {},
    retryFailed: () => {},
    clearFinished: () => {},
    pause: () => {},
    resume: () => {},
    setConcurrency: () => {}
  };

  const hubSearch = createHubSearch({
    sourceRegistry: registry,
    research: null,
    annas: null
  });

  const service = createDiscoveryService({
    store: fakeStore,
    queue: fakeQueue,
    search: hubSearch,
    assistant: null,
    browserHost: null,
    sourceRegistry: registry
  });

  await t.test('1. Search Intelligence: Query parsing, suggestions, typo check, related keywords', async () => {
    // DOI detection
    const doiParsed = parseQuery('10.1145/3313831.3376723');
    assert.equal(doiParsed.type, 'doi');
    assert.equal(doiParsed.identifier, '10.1145/3313831.3376723');

    // ISBN detection
    const isbnParsed = parseQuery('978-3-16-148410-0');
    assert.equal(isbnParsed.type, 'isbn');

    // arXiv ID detection
    const arxivParsed = parseQuery('arXiv:2301.07041');
    assert.equal(arxivParsed.type, 'arxiv');
    assert.equal(arxivParsed.identifier, '2301.07041');

    // Typo tolerance
    const typoCorrection = checkTypos('artifitial inteligence');
    assert.ok(typoCorrection);
    assert.match(typoCorrection.didYouMean, /artificial intelligence/i);

    // Related keywords
    const related = getRelatedKeywords('reinforcement learning');
    assert.ok(Array.isArray(related));
    assert.ok(related.length > 0);
    assert.ok(related.some(k => /q-learning|policy gradient|actor-critic/i.test(k)));

    // Suggestions
    const suggs = getSuggestions('neural', ['neural network', 'neural radiance fields', 'quantum computing']);
    assert.ok(Array.isArray(suggs));
    assert.ok(suggs.includes('neural network'));
  });

  await t.test('2. Live Query Execution: Real queries against enabled research sources', async () => {
    const query = 'Autonomous navigation using reinforcement learning';
    const progressUpdates = [];
    const broadcast = (channel, payload) => {
      if (channel === 'discovery:search:progress') {
        progressUpdates.push(payload);
      }
    };

    const res = await hubSearch.search({
      query,
      sources: ['arxiv', 'openalex', 'crossref', 'semanticscholar'],
      limit: 15,
      broadcast
    });

    assert.equal(res.query, query);
    assert.ok(Array.isArray(res.items));
    assert.ok(Array.isArray(res.legs));
    assert.ok(res.legs.length > 0);

    for (const leg of res.legs) {
      assert.ok(leg.source);
      assert.equal(typeof leg.ok, 'boolean');
      assert.equal(typeof leg.ms, 'number');
    }

    // If network was reached, verify items structure
    if (res.items.length > 0) {
      const first = res.items[0];
      assert.ok(first.id);
      assert.ok(first.title);
      assert.ok(Array.isArray(first.sources));
    }
  });

  await t.test('3. Advanced Filters: filters genuinely change results', async () => {
    const sampleItems = [
      {
        id: 'p1',
        title: 'Deep Q-Learning for Robotics',
        authors: ['Alice Smith'],
        year: 2021,
        source: 'arxiv',
        sources: ['arxiv'],
        openAccess: true,
        pdfUrl: 'https://arxiv.org/pdf/p1.pdf',
        publicationType: 'preprint',
        domain: 'Computer Science'
      },
      {
        id: 'p2',
        title: 'Solid-State Battery Review',
        authors: ['Bob Jones'],
        year: 2024,
        source: 'crossref',
        sources: ['crossref'],
        openAccess: false,
        pdfUrl: null,
        publicationType: 'journal',
        peerReviewed: true,
        journal: 'Nature Energy',
        domain: 'Materials Science'
      },
      {
        id: 'p3',
        title: 'Neural Architecture Search',
        authors: ['Carol White'],
        year: 2024,
        source: 'openalex',
        sources: ['openalex'],
        openAccess: true,
        pdfUrl: 'https://openalex.org/p3.pdf',
        publicationType: 'conference',
        peerReviewed: true,
        conference: 'NeurIPS',
        license: 'cc-by',
        domain: 'Computer Science'
      }
    ];

    // Filter by year range
    const yearFiltered = applyFilters(sampleItems, { yearFrom: 2023, yearTo: 2025 });
    assert.equal(yearFiltered.length, 2);
    assert.ok(yearFiltered.every(i => i.year >= 2023 && i.year <= 2025));

    // Filter by Open Access only
    const oaFiltered = applyFilters(sampleItems, { openAccessOnly: true });
    assert.equal(oaFiltered.length, 2);
    assert.ok(oaFiltered.every(i => i.openAccess === true));

    // Filter by PDF availability
    const pdfFiltered = applyFilters(sampleItems, { hasPdf: true });
    assert.equal(pdfFiltered.length, 2);
    assert.ok(pdfFiltered.every(i => Boolean(i.pdfUrl)));

    // Combined conjunctive filters: year 2024 + openAccess + peerReviewed
    const multiFiltered = applyFilters(sampleItems, {
      yearFrom: 2024,
      openAccessOnly: true,
      peerReviewed: true
    });
    assert.equal(multiFiltered.length, 1);
    assert.equal(multiFiltered[0].id, 'p3');

    // Filter by domain
    const domainFiltered = applyFilters(sampleItems, { domain: 'Materials Science' });
    assert.equal(domainFiltered.length, 1);
    assert.equal(domainFiltered[0].id, 'p2');
  });

  await t.test('4. Sorting: All modes work truthfully without inventing citations', async () => {
    const items = [
      { id: '1', title: 'Zebra Navigation', year: 2018, citationCount: 1500, updated: '2020-01-01', score: 0.5 },
      { id: '2', title: 'Alpha Navigation', year: 2023, citationCount: 10, updated: '2023-05-01', score: 0.9 },
      { id: '3', title: 'Beta Navigation', year: 2020, citationCount: null, updated: '2021-02-01', score: 0.7 }
    ];

    // Most cited
    const cited = sortResults(items, 'cited');
    assert.equal(cited[0].id, '1');
    assert.equal(cited[1].id, '2');
    assert.equal(cited[2].id, '3'); // null citations at end

    // Newest
    const newest = sortResults(items, 'newest');
    assert.equal(newest[0].id, '2');
    assert.equal(newest[1].id, '3');
    assert.equal(newest[2].id, '1');

    // Oldest
    const oldest = sortResults(items, 'oldest');
    assert.equal(oldest[0].id, '1');
    assert.equal(oldest[1].id, '3');
    assert.equal(oldest[2].id, '2');

    // Title alphabetical
    const titleSorted = sortResults(items, 'title');
    assert.equal(titleSorted[0].id, '2'); // Alpha
    assert.equal(titleSorted[1].id, '3'); // Beta
    assert.equal(titleSorted[2].id, '1'); // Zebra

    // Most relevant
    const relevant = sortResults(items, 'relevance', 'navigation');
    assert.ok(relevant.length === 3);
  });

  await t.test('5. Duplicate Detection & Merging: Merges records, preserves sourceLinks & PDF locations, distinguishes versions', async () => {
    const arxivPreprint = {
      id: 'arxiv:2106.09685',
      title: 'LoRA: Low-Rank Adaptation of Large Language Models',
      authors: ['Edward Hu', 'Yelong Shen', 'Phillip Wallis'],
      year: 2021,
      source: 'arxiv',
      arxivId: '2106.09685',
      doi: '10.48550/arXiv.2106.09685',
      pdfUrl: 'https://arxiv.org/pdf/2106.09685.pdf',
      landingUrl: 'https://arxiv.org/abs/2106.09685',
      publicationType: 'preprint',
      openAccess: true
    };

    const publishedVersion = {
      id: 'openalex:W4287519398',
      title: 'LoRA: Low-Rank Adaptation of Large Language Models',
      authors: ['Edward J. Hu', 'Yelong Shen', 'Phillip Wallis', 'Zeyuan Allen-Zhu'],
      year: 2022,
      source: 'openalex',
      doi: '10.48550/arXiv.2106.09685',
      pdfUrl: 'https://openreview.net/pdf?id=nZeVKeeFYf9',
      landingUrl: 'https://openalex.org/W4287519398',
      citationCount: 4200,
      citationSource: 'openalex',
      conference: 'ICLR 2022',
      publicationType: 'conference',
      peerReviewed: true,
      openAccess: true
    };

    const thirdSource = {
      id: 'crossref:10.48550/arXiv.2106.09685',
      title: 'LoRA: Low-Rank Adaptation of Large Language Models',
      authors: ['Edward Hu', 'Yelong Shen'],
      year: 2021,
      source: 'crossref',
      doi: '10.48550/arXiv.2106.09685',
      landingUrl: 'https://doi.org/10.48550/arXiv.2106.09685',
      openAccess: true
    };

    const merged = mergeSearchResults([arxivPreprint, publishedVersion, thirdSource]);

    // Merged into 1 single result
    assert.equal(merged.length, 1);
    const item = merged[0];

    // Preserves all sources
    assert.ok(item.sources.includes('arxiv'));
    assert.ok(item.sources.includes('openalex'));
    assert.ok(item.sources.includes('crossref'));

    // Preserves all source links
    assert.ok(Array.isArray(item.sourceLinks));
    assert.equal(item.sourceLinks.length, 3);
    assert.ok(item.sourceLinks.some(l => l.source === 'arxiv' && l.url.includes('arxiv.org/abs')));
    assert.ok(item.sourceLinks.some(l => l.source === 'openalex'));
    assert.ok(item.sourceLinks.some(l => l.source === 'crossref'));

    // Preserves individual PDF locations
    assert.ok(Array.isArray(item.pdfLocations));
    assert.ok(item.pdfLocations.length >= 2);
    assert.ok(item.pdfLocations.some(p => p.url.includes('arxiv.org/pdf')));
    assert.ok(item.pdfLocations.some(p => p.url.includes('openreview.net/pdf')));

    // Distinguishes versions: contains both preprint and published
    assert.ok(Array.isArray(item.versions));
    assert.ok(item.versions.some(v => v.version === 'preprint'));
    assert.ok(item.versions.some(v => v.version === 'published'));

    // Truthful citation count kept
    assert.equal(item.citationCount, 4200);
    assert.equal(item.citationSource, 'openalex');
  });

  await t.test('6. Resilience: Failed sources do not block successful sources', async () => {
    // Inject a dummy failing source along with a working source
    const failingRegistry = {
      list: () => [
        { id: 'failingSource', name: 'Broken Mirror', enabled: true, capabilities: { search: true } },
        { id: 'workingSource', name: 'Working Mirror', enabled: true, capabilities: { search: true } }
      ],
      get: (id) => {
        if (id === 'failingSource') {
          return {
            id: 'failingSource',
            capabilities: { search: true },
            search: async () => {
              throw new Error('503 Service Unavailable: Rate limited');
            }
          };
        }
        return {
          id: 'workingSource',
          capabilities: { search: true },
          search: async () => ({
            ok: true,
            records: [
              {
                id: 'w1',
                title: 'Resilient Distributed Search',
                authors: ['Alice Researcher'],
                year: 2024,
                source: 'workingSource'
              }
            ]
          })
        };
      }
    };

    const resilientSearch = createHubSearch({
      sourceRegistry: failingRegistry,
      research: null,
      annas: null
    });

    const res = await resilientSearch.search({
      query: 'Resilient Distributed Search',
      sources: ['failingSource', 'workingSource'],
      limit: 10
    });

    // Check that results from workingSource succeeded
    assert.ok(res.items.length >= 1);
    assert.equal(res.items[0].title, 'Resilient Distributed Search');
    assert.ok(res.items[0].sources.includes('workingSource'));

    // Check legs: failingSource recorded the error
    const failLeg = res.legs.find(l => l.source === 'failingSource');
    assert.ok(failLeg);
    assert.equal(failLeg.ok, false);
    assert.match(failLeg.error, /503 Service Unavailable/);

    // Working leg succeeded
    const workLeg = res.legs.find(l => l.source === 'workingSource');
    assert.ok(workLeg);
    assert.equal(workLeg.ok, true);
  });

  await t.test('7. Search Cancellation: In-flight search aborts cleanly', async () => {
    let searchStarted = false;
    let searchAborted = false;

    const slowRegistry = {
      list: () => [{ id: 'slowSource', name: 'Slow', enabled: true, capabilities: { search: true } }],
      get: () => ({
        id: 'slowSource',
        capabilities: { search: true },
        search: async (ctx, opts) => {
          searchStarted = true;
          return new Promise((resolve, reject) => {
            const timer = setTimeout(() => resolve({ ok: true, records: [] }), 2000);
          });
        }
      })
    };

    const abortableSearch = createHubSearch({
      sourceRegistry: slowRegistry
    });

    const searchPromise = abortableSearch.search({
      searchId: 'test-abort-1',
      query: 'Slow query test',
      sources: ['slowSource']
    });

    // Cancel after 20ms
    setTimeout(() => {
      abortableSearch.cancel('test-abort-1');
    }, 20);

    const res = await searchPromise;
    assert.equal(res.cancelled, true);
    assert.ok(searchStarted);
  });

  await t.test('8. Persistence: Search history and saved searches persist properly', async () => {
    // Add history
    const entry = service.addSearchHistory({
      query: 'Neural network optimization',
      filters: { yearFrom: 2022 },
      sort: 'cited'
    });
    assert.ok(entry);
    assert.ok(entry.id);

    // Read history
    const history = service.getSearchHistory();
    assert.equal(history.length, 1);
    assert.equal(history[0].query, 'Neural network optimization');

    // Save search
    const saved = service.saveSearch({
      name: 'My RL Search',
      query: 'Autonomous navigation',
      filters: { domain: 'Robotics' },
      sort: 'newest'
    });
    assert.ok(saved);
    assert.ok(saved.id);

    // Read saved searches
    const savedList = service.getSavedSearches();
    assert.equal(savedList.length, 1);
    assert.equal(savedList[0].name, 'My RL Search');
    assert.equal(savedList[0].query, 'Autonomous navigation');

    // Delete single history item
    service.deleteSearchHistory(entry.id);
    assert.equal(service.getSearchHistory().length, 0);

    // Delete saved search
    service.deleteSavedSearch(saved.id);
    assert.equal(service.getSavedSearches().length, 0);
  });

  // Cleanup
  fs.rmSync(tmpDir, { recursive: true, force: true });
});
