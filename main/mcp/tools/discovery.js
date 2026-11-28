/**
 * main/mcp/tools/discovery.js
 *
 * Finding and acquiring papers. These tools compose the services Flipbook
 * already has — the arXiv client, Anna's Archive, the finder's downloader and
 * the library importer — rather than reaching the network themselves. Nothing
 * here writes a byte to the network without the download capability.
 */

'use strict';

const fs = require('node:fs');
const { z } = require('zod');

const { CAPABILITIES } = require('../permissions');
const { McpError, CODES, notFound, invalid } = require('../errors');
const { clampText } = require('./util');
const { clampLimit } = require('../envelope');

function registerDiscoveryTools(registry, ctx) {
  const { store, discovery, research, finder } = ctx.services;

  const needDiscovery = () => {
    if (!discovery) {
      throw new McpError(CODES.UNAVAILABLE, 'The discovery hub is not available in this build.', {
        hint: 'arXiv and Anna’s Archive search need the discovery service; start the full app and retry.'
      });
    }
    return discovery;
  };

  registry.tool({
    name: 'search_papers',
    title: 'Search papers',
    description:
      'Search arXiv (and, when configured, Anna’s Archive) for papers. Returns normalised records with identifiers and open PDF links.',
    capability: CAPABILITIES.DISCOVERY_SEARCH,
    idempotent: true,
    inputSchema: {
      query: z.string().min(1).max(300),
      sources: z.array(z.enum(['arxiv', 'annas'])).max(4).optional().describe('Defaults to arXiv only.'),
      limit: z.coerce.number().int().min(1).optional(),
      page: z.coerce.number().int().min(1).max(50).optional(),
      sort: z.enum(['relevance', 'newest']).optional(),
      filters: z.record(z.string(), z.unknown()).optional()
    },
    handler: async (args) => {
      const hub = needDiscovery();
      const limit = clampLimit(args.limit, { fallback: 10, max: 50 });
      const result = await hub.search({
        query: args.query,
        sources: args.sources && args.sources.length ? args.sources : ['arxiv'],
        limit,
        page: args.page || 1,
        sort: args.sort || 'relevance',
        filters: args.filters || {}
      });
      return {
        query: result.query,
        total: result.total,
        page: result.page,
        limit: result.limit,
        hasMore: Boolean(result.hasMore),
        tookMs: result.tookMs,
        error: result.error || null,
        legs: (result.legs || []).map((leg) => ({ source: leg.source, ok: leg.ok, count: leg.count, error: leg.error || null })),
        papers: (result.items || []).map(shapePaper)
      };
    }
  });

  registry.tool({
    name: 'get_paper_details',
    title: 'Get paper details',
    description:
      'Full record for one paper, by arXiv id, DOI or a known library book id. Reads the local research catalogue first and falls back to arXiv.',
    capability: CAPABILITIES.DISCOVERY_SEARCH,
    idempotent: true,
    inputSchema: {
      arxiv_id: z.string().max(60).optional(),
      doi: z.string().max(200).optional(),
      book_id: z.coerce.number().int().positive().optional()
    },
    handler: async (args) => {
      if (!args.arxiv_id && !args.doi && !args.book_id) {
        throw invalid('Supply arxiv_id, doi or book_id.');
      }
      let catalogue = null;
      if (args.arxiv_id && store.getResearchPaperByArxiv) catalogue = store.getResearchPaperByArxiv(args.arxiv_id);
      if (!catalogue && args.doi && store.getResearchPaperByDoi) catalogue = store.getResearchPaperByDoi(args.doi);
      if (!catalogue && args.book_id) {
        const row = store.getBook(args.book_id);
        if (!row) throw notFound(`No book with id ${args.book_id}.`);
        const meta = store.getPaperMeta ? store.getPaperMeta(args.book_id) : null;
        return {
          source: 'library',
          book: { id: row.id, title: row.title, author: row.author, pageCount: row.page_count, path: row.path },
          paperMeta: meta ? mapPaperMeta(meta) : null,
          catalogue: null
        };
      }

      let remote = null;
      if (args.arxiv_id && research) {
        try {
          const result = await research.paper(args.arxiv_id);
          remote = result && result.paper ? result.paper : null;
        } catch (err) {
          remote = null;
        }
      }
      if (!catalogue && !remote) {
        throw notFound('No paper matched that identifier.', { arxivId: args.arxiv_id || null, doi: args.doi || null });
      }
      return {
        source: remote ? 'arxiv' : 'catalogue',
        paper: remote ? shapePaper(remote) : mapCataloguePaper(catalogue),
        catalogue: catalogue ? mapCataloguePaper(catalogue) : null
      };
    }
  });

  registry.tool({
    name: 'download_paper',
    title: 'Download a paper',
    description:
      'Queue an open-access PDF for download. Returns the job descriptors immediately; use get_operation_logs or the app’s download list to follow progress.',
    capability: CAPABILITIES.DISCOVERY_DOWNLOAD,
    inputSchema: {
      arxiv_id: z.string().max(60).optional(),
      doi: z.string().max(200).optional(),
      pdf_url: z.string().url().max(2000).optional(),
      title: z.string().max(400).optional(),
      folder_id: z.coerce.number().int().positive().optional()
    },
    handler: async (args) => {
      const hub = needDiscovery();
      if (args.folder_id != null && !store.getFolder(args.folder_id)) {
        throw notFound(`No folder with id ${args.folder_id}.`);
      }
      let paper = null;
      if (args.arxiv_id) {
        if (research) {
          const result = await research.paper(args.arxiv_id);
          paper = result && result.paper ? result.paper : null;
        }
        if (!paper) paper = { arxivId: args.arxiv_id, title: args.title || `arXiv ${args.arxiv_id}`, pdfUrl: args.pdf_url || null };
      } else if (args.pdf_url) {
        paper = { title: args.title || 'Untitled paper', pdfUrl: args.pdf_url, doi: args.doi || null };
      } else {
        throw invalid('Supply arxiv_id or pdf_url.');
      }
      if (args.pdf_url && !paper.pdfUrl) paper.pdfUrl = args.pdf_url;
      if (!paper.pdfUrl && !paper.arxivId && !paper.doi) {
        throw invalid('That paper has no open PDF, DOI or arXiv id to fetch.');
      }

      const result = hub.download([{ kind: 'paper', id: paper.arxivId || paper.doi || paper.title, title: paper.title, raw: paper }], {
        folderId: args.folder_id ?? null
      });
      return {
        started: Array.isArray(result.jobs) ? result.jobs.length : 0,
        skipped: result.skipped || [],
        jobs: (result.jobs || []).map((job) => ({
          id: job.id,
          kind: job.kind,
          label: job.label,
          detail: job.detail,
          url: job.url || null
        })),
        paper: shapePaper(paper)
      };
    }
  });

  registry.tool({
    name: 'import_paper',
    title: 'Import a paper into the library',
    description:
      'Import a paper as a library book. Give a local PDF path, or a paper record (arXiv id / DOI / PDF url) to fetch and import. Returns the created book.',
    capability: CAPABILITIES.DISCOVERY_DOWNLOAD,
    inputSchema: {
      path: z.string().max(4000).optional().describe('A PDF already on disk, inside an approved directory.'),
      arxiv_id: z.string().max(60).optional(),
      doi: z.string().max(200).optional(),
      pdf_url: z.string().url().max(2000).optional(),
      title: z.string().max(400).optional(),
      folder_id: z.coerce.number().int().positive().optional(),
      wait_seconds: z.coerce.number().int().min(0).max(120).optional().describe('How long to wait for a remote fetch to land.')
    },
    handler: async (args, scoped) => {
      if (args.folder_id != null && !store.getFolder(args.folder_id)) {
        throw notFound(`No folder with id ${args.folder_id}.`);
      }
      if (args.path) {
        const source = ctx.permissions.resolvePath(args.path, { mustExist: true });
        const stat = fs.statSync(source);
        if (!stat.isFile() || !/\.pdf$/i.test(source)) throw invalid('import_paper needs a PDF file path.', { path: source });
        const { importPdf } = require('../../books');
        const book = await importPdf(store, source, ctx.services.booksDir);
        if (args.folder_id != null) store.setBookFolders(book.id, args.folder_id);
        if (args.title) store.updateBook(book.id, { title: args.title });
        scoped.capture({ kind: 'book.delete-row', payload: { bookId: book.id } });
        if (ctx.services.onLibraryChanged) ctx.services.onLibraryChanged('mcp:import-paper');
        return { imported: true, via: 'local-file', book: { id: book.id, title: store.getBook(book.id).title } };
      }

      if (!args.arxiv_id && !args.doi && !args.pdf_url) {
        throw invalid('Supply path, arxiv_id, doi or pdf_url.');
      }
      if (!finder || typeof finder.importDiscovered !== 'function') {
        throw new McpError(CODES.UNAVAILABLE, 'The finder service is not available, so remote papers cannot be fetched.');
      }

      let paper = null;
      if (args.arxiv_id && research) {
        const result = await research.paper(args.arxiv_id).catch(() => null);
        paper = result && result.paper ? result.paper : null;
      }
      if (!paper) {
        paper = {
          title: args.title || args.arxiv_id || args.doi || 'Untitled paper',
          arxivId: args.arxiv_id || null,
          doi: args.doi || null,
          pdfUrl: args.pdf_url || null
        };
      }
      const result = await withTimeout(
        finder.importDiscovered(paper, { folderId: args.folder_id ?? null }),
        Math.max(1, args.wait_seconds || 45) * 1000
      );
      if (result && result.ok === false) {
        return { imported: false, reason: result.reason || 'unknown', message: result.message || null, paper: shapePaper(paper) };
      }
      const bookId = result && (result.bookId || (result.book && result.book.id));
      if (bookId) scoped.capture({ kind: 'book.delete-row', payload: { bookId } });
      if (ctx.services.onLibraryChanged) ctx.services.onLibraryChanged('mcp:import-paper');
      return {
        imported: true,
        via: 'finder',
        bookId: bookId || null,
        book: bookId ? { id: bookId, title: (store.getBook(bookId) || {}).title } : null,
        detail: result && result.path ? { path: result.path } : null,
        paper: shapePaper(paper)
      };
    }
  });
}

function shapePaper(paper) {
  if (!paper) return null;
  return {
    id: paper.id || paper.arxivId || paper.doi || null,
    kind: paper.kind || 'paper',
    source: paper.source || 'arxiv',
    arxivId: paper.arxivId || null,
    doi: paper.doi || null,
    title: paper.title || '',
    authors: Array.isArray(paper.authors) ? paper.authors.slice(0, 40) : [],
    year: paper.year || null,
    published: paper.published || null,
    venue: paper.venue || null,
    publisher: paper.publisher || null,
    primaryCategory: paper.primaryCategory || null,
    categories: Array.isArray(paper.categories) ? paper.categories.slice(0, 8) : [],
    citationCount: paper.citationCount == null ? null : Number(paper.citationCount),
    abstract: paper.abstract ? clampText(paper.abstract, 4000).text : null,
    pdfUrl: paper.pdfUrl || null,
    landingUrl: paper.landingUrl || null,
    openAccess: paper.isOpenAccess === undefined ? null : Boolean(paper.isOpenAccess)
  };
}

function mapCataloguePaper(row) {
  if (!row) return null;
  return {
    id: row.canonicalKey || row.title,
    source: 'catalogue',
    arxivId: row.arxivId || null,
    doi: row.doi || null,
    title: row.title,
    authors: [],
    year: row.year == null ? null : Number(row.year),
    venue: row.venue || null,
    publisher: row.publisher || null,
    abstract: row.abstract ? clampText(row.abstract, 4000).text : null,
    citationCount: row.citationCount == null ? null : Number(row.citationCount),
    pdfUrl: row.pdfUrl || null,
    landingUrl: row.landingUrl || null
  };
}

function mapPaperMeta(meta) {
  if (!meta) return null;
  return {
    arxivId: meta.arxivId || meta.arxiv_id || null,
    doi: meta.doi || null,
    version: meta.version || null,
    primaryCategory: meta.primaryCategory || null,
    pdfUrl: meta.pdfUrl || null
  };
}

async function withTimeout(promise, ms) {
  let timer = null;
  const timeout = new Promise((resolve) => {
    timer = setTimeout(() => resolve({ ok: false, reason: 'timeout', message: `No result within ${Math.round(ms / 1000)}s.` }), ms);
  });
  try {
    return await Promise.race([promise, timeout]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

module.exports = { registerDiscoveryTools, shapePaper };
