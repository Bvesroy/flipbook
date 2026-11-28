/* ============================================================================
   LDR bridge — academic engines (arXiv, PubMed, Semantic Scholar).

   Everything here runs against stubbed HTTP. No test opens a socket, and no
   test asserts anything the engine did not actually derive from the stub's
   body: the point is that parsing, bounding, URL validation and failure
   behaviour hold, not that a remote API is reachable.
   ========================================================================== */
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const contracts = require('../main/ldr/contracts');
const registry = require('../main/ldr/engines');

/* ------------------------------------------------------------------ helpers */

/** A ctx whose `http` answers from a route table keyed by URL substring. */
function ctxWith(routes, overrides = {}) {
  const calls = [];
  function pick(url) {
    for (const [needle, value] of Object.entries(routes)) {
      if (url.includes(needle)) return value;
    }
    return { ok: false, code: 'not-found', status: 404 };
  }
  return Object.assign({
    log: () => {},
    limit: 5,
    calls,
    http: {
      async getJson(url, opts) {
        calls.push({ kind: 'json', url, opts });
        const value = pick(url);
        return typeof value === 'function' ? value(url, opts) : value;
      },
      async getText(url, opts) {
        calls.push({ kind: 'text', url, opts });
        const value = pick(url);
        return typeof value === 'function' ? value(url, opts) : value;
      }
    },
    config: { get: () => undefined }
  }, overrides);
}

function atomFeed(entries) {
  return `<?xml version="1.0" encoding="UTF-8"?>
<feed xmlns="http://www.w3.org/2005/Atom" xmlns:arxiv="http://arxiv.org/schemas/atom">
  <title>arXiv Query</title>
  ${entries.join('\n')}
</feed>`;
}

function atomEntry({ id, title, summary, published, authors = [], doi = '', journal = '' }) {
  return `<entry>
    <id>${id}</id>
    <updated>${published}</updated>
    <published>${published}</published>
    <title>${title}</title>
    <summary>${summary}</summary>
    ${authors.map((name) => `<author><name>${name}</name><arxiv:affiliation>X</arxiv:affiliation></author>`).join('')}
    ${doi ? `<arxiv:doi>${doi}</arxiv:doi>` : ''}
    ${journal ? `<arxiv:journal_ref>${journal}</arxiv:journal_ref>` : ''}
    <link href="${id}" rel="alternate" type="text/html"/>
    <link title="pdf" href="${id.replace('/abs/', '/pdf/')}" rel="related" type="application/pdf"/>
  </entry>`;
}

/* ------------------------------------------------------------------- arXiv */

test('arxiv: parses an Atom feed into canonical rows and rebuilds https links', async () => {
  const engine = registry.getEngine('arxiv');
  assert.ok(engine, 'arxiv engine must load');
  const ctx = ctxWith({
    'export.arxiv.org/api/query': {
      ok: true,
      status: 200,
      text: atomFeed([
        atomEntry({
          id: 'http://arxiv.org/abs/2301.12345v2',
          title: 'Attention &amp; Sparsity in Long Contexts',
          summary: 'We study  sparse attention.\nAcross 512 experiments.',
          published: '2023-01-24T18:00:00Z',
          authors: ['A. Researcher', 'B. Scientist', 'C. Author', 'D. Fourth'],
          doi: '10.1000/xyz123',
          journal: 'Journal of Tests'
        }),
        atomEntry({
          id: 'http://arxiv.org/abs/math.GT/0309136',
          title: 'Old style identifier',
          summary: 'Older archive.',
          published: '2003-09-15T00:00:00Z',
          authors: ['E. Geometra']
        })
      ])
    }
  });

  const rows = await engine.search('sparse attention', ctx);
  assert.equal(rows.length, 2);
  assert.equal(rows[0].source, 'arxiv');
  assert.equal(rows[0].url, 'https://arxiv.org/abs/2301.12345v2');
  assert.match(rows[0].title, /Attention & Sparsity/);
  assert.match(rows[0].snippet, /sparse attention/);
  assert.match(rows[0].snippet, /A\. Researcher/);
  assert.match(rows[0].snippet, /et al\./);
  assert.match(rows[0].snippet, /doi:10\.1000\/xyz123/);
  assert.equal(rows[0].publishedAt, '2023-01-24T18:00:00Z');
  assert.equal(rows[1].url, 'https://arxiv.org/abs/math.GT/0309136');

  const call = ctx.calls.find((entry) => entry.kind === 'text');
  const params = new URL(call.url).searchParams;
  assert.equal(params.get('search_query'), 'all:sparse attention');
  assert.equal(params.get('sortBy'), 'relevance');
  assert.equal(params.get('sortOrder'), 'descending');
  assert.equal(params.get('max_results'), '5');
});

test('arxiv: rebuilds every link on arxiv.org and drops non-identifier ids', async () => {
  const engine = registry.getEngine('arxiv');
  const rows = await engine.search('x', ctxWith({
    'export.arxiv.org/api/query': {
      ok: true,
      text: atomFeed([
        // Hostile feed: a foreign host that still carries a valid identifier.
        // The row is kept but the URL is rebuilt from the identifier, so the
        // clicked link can only ever land on arxiv.org.
        atomEntry({ id: 'https://evil.example/abs/2301.12345', title: 'Repointed', summary: 's', published: '2024-01-01T00:00:00Z' }),
        // Not an identifier at all: dropped, never turned into a link.
        atomEntry({ id: 'https://evil.example/abs/not-an-id', title: 'Dropped', summary: 's', published: '2024-01-01T00:00:00Z' }),
        atomEntry({ id: 'http://arxiv.org/abs/2401.00001', title: 'Kept', summary: 's', published: '2024-01-01T00:00:00Z' })
      ])
    }
  }));
  assert.equal(rows.length, 2);
  assert.deepEqual(rows.map((row) => row.url), [
    'https://arxiv.org/abs/2301.12345',
    'https://arxiv.org/abs/2401.00001'
  ]);
  assert.ok(rows.every((row) => !row.url.includes('evil.example')));
});

test('arxiv: honours the configured sort order and clamps max_results', async () => {
  const engine = registry.getEngine('arxiv');
  const ctx = ctxWith({
    'export.arxiv.org/api/query': { ok: true, text: atomFeed([]) }
  }, {
    limit: 500,
    config: { get: (key) => (key === 'engines.arxiv.sortBy' ? 'submittedDate' : key === 'engines.arxiv.sortOrder' ? 'ascending' : undefined) }
  });
  await engine.search('q', ctx);
  const params = new URL(ctx.calls[0].url).searchParams;
  assert.equal(params.get('sortBy'), 'submittedDate');
  assert.equal(params.get('sortOrder'), 'ascending');
  assert.equal(params.get('max_results'), '50');
});

test('arxiv: HTTP failure, missing client and abort all return an empty list', async () => {
  const engine = registry.getEngine('arxiv');
  assert.deepEqual(await engine.search('q', ctxWith({ 'export.arxiv.org': { ok: false, code: 'offline', status: 0 } })), []);
  assert.deepEqual(await engine.search('q', { limit: 3 }), []);
  const controller = new AbortController();
  controller.abort();
  const ctx = ctxWith({ 'export.arxiv.org': { ok: true, text: atomFeed([]) } }, { signal: controller.signal });
  assert.deepEqual(await engine.search('q', ctx), []);
  assert.equal(ctx.calls.length, 0, 'an aborted signal must not spend a request');
});

test('arxiv: an empty query and a throwing client both degrade to []', async () => {
  const engine = registry.getEngine('arxiv');
  assert.deepEqual(await engine.search('   ', ctxWith({})), []);
  const ctx = ctxWith({}, { http: { getText: async () => { throw new Error('boom'); } } });
  assert.deepEqual(await engine.search('q', ctx), []);
});

/* ------------------------------------------------------------------ PubMed */

function pubmedRoutes({ ids = ['111', '222'], summaries = {}, abstracts = null } = {}) {
  return {
    'esearch.fcgi': {
      ok: true,
      json: { esearchresult: { count: String(ids.length), idlist: ids } }
    },
    'esummary.fcgi': {
      ok: true,
      json: {
        result: {
          uids: ids,
          ...summaries
        }
      }
    },
    'efetch.fcgi': abstracts == null
      ? { ok: false, code: 'unavailable', status: 503 }
      : { ok: true, text: abstracts }
  };
}

const PUBMED_ABSTRACTS = `<PubmedArticleSet>
  <PubmedArticle>
    <MedlineCitation><PMID Version="1">111</PMID>
      <Article><Abstract>
        <AbstractText Label="BACKGROUND">Sparse attention reduces cost.</AbstractText>
        <AbstractText Label="RESULTS">It matched dense baselines.</AbstractText>
      </Abstract></Article>
    </MedlineCitation>
  </PubmedArticle>
</PubmedArticleSet>`;

test('pubmed: esearch → esummary → efetch produces abstract-first rows', async () => {
  const engine = registry.getEngine('pubmed');
  assert.ok(engine, 'pubmed engine must load');
  const ctx = ctxWith(pubmedRoutes({
    summaries: {
      111: {
        uid: '111',
        title: 'Sparse attention in clinical text',
        fulljournalname: 'Journal of Clinical Tests',
        pubdate: '2024 Mar',
        authors: [{ name: 'Smith J' }, { name: 'Doe A' }, { name: 'Roe B' }, { name: 'Poe C' }],
        elocationid: 'doi: 10.1000/abc'
      },
      222: {
        uid: '222',
        title: 'A second paper',
        source: 'BMJ',
        pubdate: '2023',
        authors: [{ name: 'Ng K' }]
      }
    },
    abstracts: PUBMED_ABSTRACTS
  }), { limit: 2 });

  const rows = await engine.search('sparse attention', ctx);
  assert.equal(rows.length, 2);
  assert.equal(rows[0].source, 'pubmed');
  assert.equal(rows[0].url, 'https://pubmed.ncbi.nlm.nih.gov/111/');
  assert.match(rows[0].snippet, /Sparse attention reduces cost/);
  assert.match(rows[0].snippet, /It matched dense baselines/);
  assert.match(rows[0].snippet, /Smith J, Doe A, Roe B, et al\./);
  assert.match(rows[0].snippet, /Journal of Clinical Tests/);
  assert.equal(rows[0].publishedAt, '2024 Mar');
  assert.equal(rows[1].url, 'https://pubmed.ncbi.nlm.nih.gov/222/');

  const search = new URL(ctx.calls.find((c) => c.url.includes('esearch')).url);
  assert.equal(search.searchParams.get('db'), 'pubmed');
  assert.equal(search.searchParams.get('retmode'), 'json');
  assert.equal(search.searchParams.get('sort'), 'relevance');
  const fetched = new URL(ctx.calls.find((c) => c.url.includes('efetch')).url);
  assert.equal(fetched.searchParams.get('retmode'), 'xml');
});

test('pubmed: drops non-PMID ids and survives a failed efetch', async () => {
  const engine = registry.getEngine('pubmed');
  const rows = await engine.search('x', ctxWith(pubmedRoutes({
    ids: ['111', '../../etc/passwd', 'abc', '222'],
    summaries: { 111: { title: 'Kept' } }
  }), { limit: 4 }));
  assert.equal(rows.length, 2);
  assert.ok(rows.every((row) => /^https:\/\/pubmed\.ncbi\.nlm\.nih\.gov\/\d+\/$/.test(row.url)));
  assert.match(rows[0].snippet, /Kept/);
});

test('pubmed: daysLimit adds a [dp] clause and identity params ride along', async () => {
  const engine = registry.getEngine('pubmed');
  const ctx = ctxWith(pubmedRoutes({ ids: ['111'], summaries: { 111: { title: 'T' } } }), {
    limit: 1,
    config: {
      get: (key) => ({
        'engines.pubmed.daysLimit': 30,
        'engines.pubmed.apiKey': 'k-123',
        'engines.pubmed.email': 'a@b.test',
        'engines.pubmed.abstracts': false
      })[key]
    }
  });
  await engine.search('crispr', ctx);
  const search = new URL(ctx.calls.find((c) => c.url.includes('esearch')).url);
  assert.equal(search.searchParams.get('term'), 'crispr AND ("last 30 days"[dp])');
  assert.equal(search.searchParams.get('api_key'), 'k-123');
  assert.equal(search.searchParams.get('email'), 'a@b.test');
  assert.equal(ctx.calls.some((c) => c.url.includes('efetch')), false, 'abstracts:false must skip efetch');
});

test('pubmed: empty esearch result and a failed esearch both return []', async () => {
  const engine = registry.getEngine('pubmed');
  assert.deepEqual(await engine.search('x', ctxWith(pubmedRoutes({ ids: [] }))), []);
  assert.deepEqual(await engine.search('x', ctxWith({
    'esearch.fcgi': { ok: false, code: 'rate-limited', status: 429 }
  })), []);
});

test('pubmed: a negative count is treated as no results, not an error page', async () => {
  const engine = registry.getEngine('pubmed');
  const rows = await engine.search('x', ctxWith({
    'esearch.fcgi': { ok: true, json: { esearchresult: { count: '-1', idlist: [] } } }
  }));
  assert.deepEqual(rows, []);
});

/* -------------------------------------------------------- Semantic Scholar */

const S2_PAPER = {
  paperId: 'a'.repeat(40),
  title: 'Graph embeddings for literature search',
  abstract: 'Long abstract text about embeddings.',
  url: 'https://www.semanticscholar.org/paper/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
  venue: 'NeurIPS',
  publicationVenue: { name: 'NeurIPS 2023' },
  year: 2023,
  publicationDate: '2023-12-01',
  authors: [{ name: 'Ada L' }, { name: 'Grace H' }],
  externalIds: { DOI: '10.1000/s2-1' },
  citationCount: 42,
  tldr: { text: 'Embeddings make literature search cheap.' }
};

test('semantic-scholar: TLDR-first snippets, real citation counts, validated links', async () => {
  const engine = registry.getEngine('semantic-scholar');
  assert.ok(engine, 'semantic-scholar engine must load');
  const ctx = ctxWith({
    'api.semanticscholar.org/graph/v1/paper/search': { ok: true, json: { total: 1, data: [S2_PAPER] } }
  }, { limit: 3 });

  const rows = await engine.search('literature embeddings', ctx);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].source, 'semantic-scholar');
  assert.equal(rows[0].url, S2_PAPER.url);
  assert.match(rows[0].snippet, /Embeddings make literature search cheap/);
  assert.match(rows[0].snippet, /NeurIPS 2023/);
  assert.match(rows[0].snippet, /cited by 42/);
  assert.equal(rows[0].publishedAt, '2023-12-01');

  const params = new URL(ctx.calls[0].url).searchParams;
  assert.equal(params.get('query'), 'literature embeddings');
  assert.equal(params.get('limit'), '3');
  assert.match(params.get('fields'), /tldr/);
  assert.match(params.get('fields'), /citationCount/);
});

test('semantic-scholar: falls back to a DOI link, then to the S2 permalink', async () => {
  const engine = registry.getEngine('semantic-scholar');
  const doiOnly = Object.assign({}, S2_PAPER, {
    url: 'javascript:alert(1)',
    paperId: 'not-a-paper-id',
    externalIds: { DOI: '10.1000/fallback' }
  });
  const paperOnly = Object.assign({}, S2_PAPER, {
    url: '',
    externalIds: {}
  });
  const rows = await engine.search('x', ctxWith({
    'api.semanticscholar.org/graph/v1/paper/search': { ok: true, json: { data: [doiOnly, paperOnly] } }
  }));
  assert.equal(rows.length, 2);
  assert.equal(rows[0].url, 'https://doi.org/10.1000/fallback');
  assert.equal(rows[1].url, `https://www.semanticscholar.org/paper/${'a'.repeat(40)}`);
});

test('semantic-scholar: drops a paper with no usable link instead of inventing one', async () => {
  const engine = registry.getEngine('semantic-scholar');
  const rows = await engine.search('x', ctxWith({
    'api.semanticscholar.org/graph/v1/paper/search': {
      ok: true,
      json: { data: [{ title: 'Nothing', url: 'file:///etc/passwd', paperId: '', externalIds: {} }] }
    }
  }));
  assert.deepEqual(rows, []);
});

test('semantic-scholar: sends the API key, year range and fields when configured', async () => {
  const engine = registry.getEngine('semantic-scholar');
  const ctx = ctxWith({
    'api.semanticscholar.org/graph/v1/paper/search': { ok: true, json: { data: [S2_PAPER] } }
  }, {
    config: {
      get: (key) => ({
        'engines.semantic-scholar.apiKey': 's2-key',
        'engines.semantic-scholar.yearFrom': 2020,
        'engines.semantic-scholar.yearTo': 2024,
        'engines.semantic-scholar.fieldsOfStudy': 'Computer Science, Medicine'
      })[key]
    }
  });
  await engine.search('x', ctx);
  const call = ctx.calls[0];
  assert.equal(call.opts.headers['x-api-key'], 's2-key');
  const params = new URL(call.url).searchParams;
  assert.equal(params.get('year'), '2020-2024');
  assert.equal(params.get('fieldsOfStudy'), 'Computer Science,Medicine');
});

test('semantic-scholar: 429 and malformed bodies return [] without throwing', async () => {
  const engine = registry.getEngine('semantic-scholar');
  assert.deepEqual(await engine.search('x', ctxWith({
    'api.semanticscholar.org': { ok: false, code: 'rate-limited', status: 429 }
  })), []);
  assert.deepEqual(await engine.search('x', ctxWith({
    'api.semanticscholar.org': { ok: true, json: null }
  })), []);
});

/* ------------------------------------------------------- registry + egress */

test('contracts: the three academic engines are registered web engines', () => {
  assert.deepEqual([...contracts.ACADEMIC_ENGINES], ['arxiv', 'pubmed', 'semantic-scholar']);
  for (const id of contracts.ACADEMIC_ENGINES) {
    assert.ok(contracts.ENGINES.includes(id), id);
    const descriptor = registry.listEngines().find((entry) => entry.id === id);
    assert.ok(descriptor, `${id} descriptor`);
    assert.equal(descriptor.kind, 'web');
    assert.equal(descriptor.academic, true);
    assert.equal(descriptor.requiresKey, false);
    assert.ok(contracts.resolveEgress('public', id, 'web').allowWeb, id);
  }
});

test('searchMany: one academic engine failing does not affect the others', async () => {
  const out = await registry.searchMany({
    query: 'sparse attention',
    engines: ['arxiv', 'pubmed', 'semantic-scholar', 'wikipedia'],
    limit: 5,
    ctx: ctxWith({
      'export.arxiv.org': { ok: true, text: atomFeed([atomEntry({
        id: 'http://arxiv.org/abs/2401.00002',
        title: 'Kept paper',
        summary: 'Short summary.',
        published: '2024-01-02T00:00:00Z'
      })]) },
      'esearch.fcgi': { ok: false, code: 'offline', status: 0 },
      'api.semanticscholar.org': { ok: true, json: { data: [S2_PAPER] } }
    })
  });
  const sources = new Set(out.results.map((row) => row.source));
  assert.ok(sources.has('arxiv'));
  assert.ok(sources.has('semantic-scholar'));
  assert.ok(Array.isArray(out.failed));
  assert.ok(out.results.every((row) => row.url.startsWith('https://')));
  assert.ok(out.results.length <= 5);
});

test('all three academic engines advertise themselves for UI discovery', () => {
  for (const id of contracts.ACADEMIC_ENGINES) {
    const engine = registry.getEngine(id);
    assert.equal(engine.id, id);
    assert.equal(engine.academic, true);
    assert.equal(typeof engine.label, 'string');
    assert.ok(engine.label.length > 0);
  }
});
