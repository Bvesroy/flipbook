/* ============================================================================
   arXiv service: the one place the app turns "a paper" into library state.

   Layers below this file do the mechanical work (main/arxiv/atom.js parses,
   main/arxiv/client.js obeys the API terms, main/offline.js validates a
   downloaded file); this file owns the decisions - what a saved paper is, where
   a downloaded PDF goes, what happens when arXiv publishes a new version, and
   how a paper becomes a row the rest of Flipbook already understands.

   A paper is a book. Saving a paper creates a normal `books` row (streamable
   from arXiv) plus one `paper_meta` row holding the scholarly fields; every
   existing surface - grid, list, folders, tags, categories, search, AI
   organization, bookmarks, reading progress, backup - then works on it without
   being taught about arXiv. Downloading a paper records the bytes through the
   offline-copy columns, which is Flipbook's existing notion of "readable with no
   network", so the reader needs no arXiv-specific branch either.
   ========================================================================== */

const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');

const { createArxivClient, ArxivError } = require('./client');
const { isArxivId, splitArxivId, oneLine } = require('./atom');
const { checkIntegrity, freeSpace } = require('../offline');
const { buildCitation } = require('./citation');
const categoriesData = require('./categories.json');

// Only arXiv may be contacted for a paper's bytes. A PDF URL that came from a
// feed is data, not a trusted instruction, so it is checked before use.
const ALLOWED_PDF_HOSTS = new Set(['arxiv.org', 'www.arxiv.org', 'export.arxiv.org']);
const DOWNLOAD_RETRIES = 2;
const UPDATE_CHECK_LIMIT = 50;

/** The subject group a category belongs to, for the on-disk layout. */
function groupForCategory(category) {
  const id = String(category || '');
  if (!id) return { id: 'other', name: 'Other' };
  for (const group of categoriesData.groups) {
    if (group.id === id || group.archives.some((a) => a.id === id || a.categories.some((c) => c.id === id))) {
      return { id: group.id, name: group.name };
    }
  }
  return { id: 'other', name: 'Other' };
}

function slugify(value, max = 60) {
  return String(value || '')
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^A-Za-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .toLowerCase()
    .slice(0, max)
    .replace(/-+$/g, '');
}

/** `hep-th/9901001` -> `hep-th-9901001` so it can be a file name. */
function fileSafeId(arxivId) {
  return String(arxivId || '').replace(/[^A-Za-z0-9.-]+/g, '-');
}

/** Reject any PDF URL that is not on arXiv. */
function assertArxivPdfUrl(url) {
  let parsed;
  try {
    parsed = new URL(String(url));
  } catch (_) {
    throw new ArxivError('That paper has no valid PDF address.', { code: 'invalid' });
  }
  if (parsed.protocol !== 'https:' || !ALLOWED_PDF_HOSTS.has(parsed.host)) {
    throw new ArxivError('Refusing to download from a host that is not arXiv.', { code: 'invalid' });
  }
  return parsed.toString();
}

/** Canonical versioned PDF URL: the file we save matches the version we record. */
function pdfUrlFor(paper) {
  const id = paper.arxivId || splitArxivId(paper.rawId).id;
  const version = paper.version;
  const suffix = version ? `v${version}` : '';
  return `https://arxiv.org/pdf/${id}${suffix}`;
}

/**
 * Turn a subject into a query clause arXiv will actually answer.
 *
 * The taxonomy the app ships has two kinds of node: a *category* (`cs.LG`,
 * `hep-th`, `astro-ph.CO`) and an *archive* (`cs`, `econ`, `astro-ph`) that
 * holds several categories. `cat:<archive>` is not a thing: arXiv answers it
 * with zero entries, which is why "Popular → Astrophysics" used to come back
 * empty. An archive is therefore expanded to the OR of its categories, and a
 * node that is already a category is used as-is.
 */
function subjectClause(subject) {
  const id = oneLine(subject);
  if (!id) return '';
  for (const group of categoriesData.groups) {
    for (const archive of group.archives) {
      if (archive.id === id && archive.categories && archive.categories.length) {
        return `(${archive.categories.map((c) => `cat:${c.id}`).join(' OR ')})`;
      }
      if (archive.id === id) return `cat:${id}`;
      if (archive.categories.some((c) => c.id === id)) return `cat:${id}`;
    }
  }
  return `cat:${id}`;
}

/** The number of entries a subject covers, for stating what was searched. */
function subjectCategoryCount(subject) {
  const id = oneLine(subject);
  for (const group of categoriesData.groups) {
    for (const archive of group.archives) {
      if (archive.id === id) return Math.max(1, archive.categories.length);
    }
  }
  return 1;
}

function createArxivService({
  store,
  userData,
  client = null,
  fetchImpl = null,
  thumbnails = null,
  onProgress = null,
  onChange = null,
  log = () => {},
  now = () => Date.now()
} = {}) {
  if (!store) throw new Error('createArxivService needs a store');
  const doFetch = fetchImpl || globalThis.fetch;
  const api = client || createArxivClient({ store, log });

  const downloads = new Map(); // bookId -> { controller, received, total, promise }
  const settingsKey = 'research.settings';

  // ------------------------------- settings --------------------------------

  function defaultDownloadDir() {
    // Application Support, never the source repository: a downloaded paper is
    // user data, and user data does not belong inside an app bundle.
    return path.join(userData || process.cwd(), 'Research', 'arXiv');
  }

  function settings() {
    let parsed = {};
    try {
      parsed = JSON.parse(store.getState(settingsKey) || '{}');
    } catch (_) {
      parsed = {};
    }
    return {
      downloadDir: parsed.downloadDir || defaultDownloadDir(),
      downloadDirIsDefault: !parsed.downloadDir,
      lastCategory: parsed.lastCategory || 'cs.LG',
      includeUpdatesInLatest: parsed.includeUpdatesInLatest !== false
    };
  }

  function updateSettings(patch = {}) {
    const current = settings();
    const next = { ...current, ...patch };
    delete next.downloadDirIsDefault;
    store.setState(settingsKey, JSON.stringify({
      downloadDir: patch.downloadDir === null ? null : next.downloadDir,
      lastCategory: next.lastCategory,
      includeUpdatesInLatest: next.includeUpdatesInLatest
    }));
    return settings();
  }

  function ensureDir(dir) {
    fs.mkdirSync(dir, { recursive: true });
    return dir;
  }

  // ------------------------------ search / API -----------------------------

  /** Attach the library's own state to a batch of API papers. */
  function decorate(papers = []) {
    if (!papers.length) return [];
    return papers.map((paper) => {
      const meta = store.getPaperMetaByArxiv(paper.arxivId);
      const book = meta ? store.getBook(meta.bookId) : null;
      const downloaded = !!(book && book.offline_copy_path);
      return {
        ...paper,
        saved: !!book,
        bookId: book ? book.id : null,
        downloaded,
        localBytes: book ? book.offline_copy_bytes || null : null,
        reading: book ? { lastPage: book.last_page || null, lastOpenedAt: book.last_opened_at || null } : null
      };
    });
  }

  async function search(params = {}) {
    const result = await api.search(params);
    return {
      ...result,
      entries: decorate(result.entries),
      page: Math.floor((result.start || 0) / Math.max(1, result.max || 1)) + 1,
      hasMore: (result.start || 0) + result.entries.length < (result.total || 0)
    };
  }

  async function paper(arxivId) {
    const id = splitArxivId(arxivId).id;
    const result = await api.getPaper(id);
    if (!result.paper) return { paper: null, error: result.error || 'That paper is not in arXiv.', saved: false };
    const [decorated] = decorate([result.paper]);
    return { paper: decorated, error: null, cached: !!result.cached };
  }

  function latest({ categories = [], maxResults = 25, start = 0, sortBy = 'newest' } = {}) {
    const categories_ = Array.isArray(categories) ? categories.filter(Boolean) : [categories].filter(Boolean);
    const clauses = categories_.map(subjectClause).filter(Boolean);
    return search({
      search_query: clauses.join(' OR '),
      start,
      max_results: maxResults,
      sortBy,
      sortOrder: 'descending'
    });
  }

  /**
   * "Popular this quarter" is not a metric arXiv publishes, so it is stated as
   * what it is: arXiv's own relevance ordering over recent submissions. The
   * subject is expanded the same way as everywhere else, so an archive-wide
   * view returns that archive's papers instead of nothing.
   */
  function popular({ subject = '', days = 120, start = 0, maxResults = 25 } = {}) {
    const id = oneLine(subject);
    const window_ = Math.max(7, Math.min(730, Number(days) || 120));
    const since = new Date(Date.now() - window_ * 24 * 3600 * 1000);
    const stamp = `${since.getUTCFullYear()}${String(since.getUTCMonth() + 1).padStart(2, '0')}${String(since.getUTCDate()).padStart(2, '0')}0000`;
    const clause = id ? subjectClause(id) : '';
    const query = clause
      ? `submittedDate:[${stamp} TO 299912312359] AND ${clause}`
      : `submittedDate:[${stamp} TO 299912312359]`;
    return search({
      search_query: query,
      start: Math.max(0, Number(start) || 0),
      max_results: Math.max(1, Math.min(100, Number(maxResults) || 25)),
      sortBy: 'relevance',
      sortOrder: 'descending'
    }).then((result) => ({
      ...result,
      subject: id || null,
      // How many of arXiv's categories the chosen subject actually covers, so
      // the surface can say "cs — all 40 categories" instead of pretending an
      // archive is one category.
      categories: id ? subjectCategoryCount(id) : 0,
      windowDays: window_
    }));
  }

  /** The taxonomy the app ships, generated from arXiv's own page. */
  function categories() {
    return {
      source: categoriesData.source,
      retrieved: categoriesData.retrieved,
      groups: categoriesData.groups
    };
  }

  function findCategory(id) {
    const wanted = oneLine(id);
    for (const group of categoriesData.groups) {
      for (const archive of group.archives) {
        if (archive.id === wanted) return { ...archive, group: group.id, groupName: group.name };
        const hit = archive.categories.find((c) => c.id === wanted);
        if (hit) return { ...hit, group: group.id, groupName: group.name };
      }
    }
    return null;
  }

  // ---------------------------- library integration -------------------------

  /**
   * Add a paper to the library as a streamable book, or return the row that
   * already represents it. Nothing is downloaded here.
   */
  function savePaper(input, { folderId = null } = {}) {
    const paper = input && input.arxivId ? input : null;
    if (!paper) throw new ArxivError('A paper with an arXiv identifier is required.', { code: 'invalid' });
    if (!isArxivId(paper.arxivId)) throw new ArxivError('That is not a valid arXiv identifier.', { code: 'invalid' });

    const existingMeta = store.getPaperMetaByArxiv(paper.arxivId);
    if (existingMeta) {
      const row = store.getBook(existingMeta.bookId);
      if (row) {
        // Refresh the scholarly fields: abstracts get revised, DOIs get added.
        store.upsertPaperMeta(row.id, paper);
        return { book: store.getBook(row.id), created: false };
      }
      // The book is gone but its metadata outlived it; drop the orphan.
      store.removePaperMeta(existingMeta.bookId);
    }

    const pdfUrl = assertArxivPdfUrl(pdfUrlFor(paper));
    const title = oneLine(paper.title) || `arXiv ${paper.arxivId}`;
    const authors = Array.isArray(paper.authors) ? paper.authors.join(', ') : '';
    const bookId = store.addBook({
      title,
      author: authors || null,
      path: pdfUrl,                 // a URL until it is downloaded, never a file
      pageCount: null,
      sizeBytes: null,
      folderId,
      format: 'pdf'
    });
    store.updateBook(bookId, {
      origin: 'remote',
      source: 'remote',
      remoteUrl: pdfUrl,
      remoteProvider: 'arxiv',
      remoteId: paper.arxivId,
      storageStatus: 'available',
      description: paper.abstract || null,
      publishedAt: paper.published || null
    });
    store.upsertPaperMeta(bookId, paper);
    notifyChange(bookId);
    return { book: store.getBook(bookId), created: true };
  }

  /** Remove a paper from the library. A downloaded file is kept unless asked. */
  async function unsave(bookId, { deleteFile = false } = {}) {
    const row = store.getBook(Number(bookId));
    if (!row) return { removed: false };
    const file = row.offline_copy_path || null;
    if (deleteFile && file) {
      await fsp.rm(file, { force: true }).catch(() => {});
    }
    store.removePaperMeta(row.id);
    store.removeBook(row.id);
    notifyChange(row.id);
    return { removed: true, deletedFile: deleteFile && !!file };
  }

  function savedList({ status = null, sort = 'recent', order = 'desc', query = '', limit = 200, offset = 0 } = {}) {
    const rows = store.listPaperBooks({ status, sort, order, query, limit, offset });
    return {
      books: rows,
      total: store.countPaperBooks({ status, query }),
      counts: {
        all: store.countPaperBooks({}),
        downloaded: store.countPaperBooks({ status: 'downloaded' }),
        online: store.countPaperBooks({ status: 'online' })
      }
    };
  }

  function history(limit = 40) {
    const rows = store.listPaperBooks({ sort: 'recent', order: 'desc', limit });
    return rows
      .filter((row) => row.last_opened_at)
      .map((row) => ({
        bookId: row.id,
        title: row.title,
        arxivId: row.paper.arxivId,
        lastPage: row.last_page || null,
        lastOpenedAt: row.last_opened_at,
        downloaded: !!row.offline_copy_path,
        primaryCategory: row.paper.primaryCategory
      }));
  }

  // -------------------------------- downloads -------------------------------

  function targetPathFor(paper) {
    const dir = settings().downloadDir;
    const group = groupForCategory(paper.primaryCategory);
    const folder = path.join(dir, group.name.replace(/[^A-Za-z0-9]+/g, '-'));
    const name = `${fileSafeId(paper.arxivId)}-${slugify(paper.title) || 'paper'}.pdf`;
    return { dir: folder, file: path.join(folder, name), group };
  }

  function emitProgress(payload) {
    if (typeof onProgress !== 'function') return;
    try {
      onProgress(payload);
    } catch (_) {
      /* a listener must never break a download */
    }
  }

  function notifyChange(bookId) {
    if (typeof onChange !== 'function') return;
    try {
      onChange(bookId);
    } catch (_) {
      /* ignore */
    }
  }

  function isDownloading(bookId) {
    return downloads.has(Number(bookId));
  }

  function cancelDownload(bookId) {
    const job = downloads.get(Number(bookId));
    if (!job) return false;
    job.controller.abort();
    return true;
  }

  /**
   * Download one paper's PDF into the research directory and register it as an
   * offline copy of the library row.
   *
   * The file is written to `.part` and only moved into place after it validates
   * as a complete PDF, so an interrupted download can never be read as a
   * truncated book. An existing copy of the same version is reused rather than
   * downloaded again.
   */
  async function downloadPaper(arxivIdOrBook, { force = false, folderId = null } = {}) {
    const row = resolveRow(arxivIdOrBook);
    if (!row) throw new ArxivError('Save the paper before downloading it.', { code: 'invalid' });
    const meta = store.getPaperMeta(row.id);
    if (!meta) throw new ArxivError('That book is not an arXiv paper.', { code: 'invalid' });

    const paper = {
      arxivId: meta.arxivId,
      version: meta.version,
      title: row.title,
      primaryCategory: meta.primaryCategory,
      pdfUrl: meta.pdfUrl
    };

    if (!force && row.offline_copy_path && row.offline_state === 'complete') {
      const check = checkIntegrity(row.offline_copy_path, { expectedBytes: row.offline_copy_bytes, format: 'pdf' });
      if (check.ok) {
        return { book: row, downloaded: false, reused: true, path: row.offline_copy_path };
      }
      await fsp.rm(row.offline_copy_path, { force: true }).catch(() => {});
    }

    const running = downloads.get(row.id);
    if (running) return running.promise;

    const controller = new AbortController();
    const job = { controller, received: 0, total: null, promise: null };
    downloads.set(row.id, job);

    const target = targetPathFor(paper);
    const url = assertArxivPdfUrl(meta.pdfUrl || pdfUrlFor(paper));
    const tmpPath = `${target.file}.part`;

    job.promise = (async () => {
      store.updateBook(row.id, { offlineState: 'downloading', offlineError: null });
      emitProgress({ bookId: row.id, arxivId: paper.arxivId, phase: 'start', received: 0, total: null });

      const attempt = async () => {
        const space = freeSpace(target.dir);
        if (space != null && space < 20 * 1024 * 1024) {
          throw new ArxivError('There is not enough free disk space to download this paper.', { code: 'disk' });
        }
        const res = await doFetch(url, {
          redirect: 'follow',
          signal: controller.signal,
          headers: { accept: 'application/pdf', 'user-agent': 'Flipbook/1.0 (arXiv research portal)' }
        });
        if (!res.ok) {
          throw new ArxivError(`arXiv returned HTTP ${res.status} for that PDF.`, {
            code: res.status === 429 ? 'rate-limit' : 'http',
            status: res.status
          });
        }
        const type = String(res.headers.get('content-type') || '').toLowerCase();
        if (type.includes('text/html')) {
          throw new ArxivError('arXiv returned a web page instead of a PDF.', { code: 'parse' });
        }
        const declared = Number(res.headers.get('content-length')) || null;
        job.total = declared;
        await ensureDir(target.dir);
        const handle = await fsp.open(tmpPath, 'w');
        try {
          const body = res.body;
          if (body && typeof body.getReader === 'function') {
            const reader = body.getReader();
            for (;;) {
              const { done, value } = await reader.read();
              if (done) break;
              if (value && value.length) {
                await handle.write(Buffer.from(value));
                job.received += value.length;
                emitProgress({
                  bookId: row.id,
                  arxivId: paper.arxivId,
                  phase: 'download',
                  received: job.received,
                  total: declared,
                  percent: declared ? Math.min(100, Math.round((job.received / declared) * 100)) : null
                });
              }
            }
          } else {
            // A fetch implementation without a readable body stream still has to
            // report progress, or the UI would sit at "Downloading…" with no
            // number until the file is already on disk.
            const buffer = Buffer.from(await res.arrayBuffer());
            await handle.write(buffer);
            job.received = buffer.length;
            emitProgress({
              bookId: row.id,
              arxivId: paper.arxivId,
              phase: 'download',
              received: job.received,
              total: declared,
              percent: declared ? Math.min(100, Math.round((job.received / declared) * 100)) : 100
            });
          }
        } finally {
          await handle.close();
        }
        return job.received;
      };

      try {
        let lastError = null;
        for (let i = 0; i <= DOWNLOAD_RETRIES; i += 1) {
          try {
            await attempt();
            lastError = null;
            break;
          } catch (err) {
            lastError = err;
            if (err.name === 'AbortError' || err.code === 'disk' || controller.signal.aborted) break;
            if (i === DOWNLOAD_RETRIES) break;
            await new Promise((resolve) => setTimeout(resolve, 800 * (i + 1)));
            job.received = 0;
          }
        }
        if (lastError) throw lastError;

        const check = checkIntegrity(tmpPath, { expectedBytes: job.total, format: 'pdf' });
        if (!check.ok) throw new ArxivError(check.reason, { code: 'invalid' });

        await ensureDir(target.dir);
        await fsp.rename(tmpPath, target.file);
        const size = check.sizeBytes;
        store.updateBook(row.id, {
          offlineCopyPath: target.file,
          offlineCopyAt: new Date().toISOString(),
          offlineCopyBytes: size,
          offlineState: 'complete',
          offlineError: null,
          storageStatus: 'available',
          sizeBytes: row.size_bytes || size
        });
        // A first-page thumbnail is part of being a library book, offline PDFs
        // included.
        if (thumbnails && typeof thumbnails.request === 'function') {
          Promise.resolve()
            .then(() => thumbnails.request(row.id))
            .then(() => notifyChange(row.id))
            .catch(() => {});
        }
        emitProgress({ bookId: row.id, arxivId: paper.arxivId, phase: 'done', received: size, total: size, percent: 100 });
        const updated = store.getBook(row.id);
        notifyChange(row.id);
        return { book: updated, downloaded: true, path: target.file, bytes: size, group: target.group.name };
      } catch (err) {
        await fsp.rm(tmpPath, { force: true }).catch(() => {});
        const aborted = controller.signal.aborted || err.name === 'AbortError';
        store.updateBook(row.id, {
          offlineState: row.offline_state === 'complete' ? 'complete' : 'none',
          offlineError: aborted ? null : err.message
        });
        emitProgress({
          bookId: row.id,
          arxivId: paper.arxivId,
          phase: aborted ? 'cancelled' : 'error',
          message: aborted ? 'Download cancelled' : err.message
        });
        notifyChange(row.id);
        if (aborted) return { book: store.getBook(row.id), downloaded: false, cancelled: true };
        throw err instanceof ArxivError ? err : new ArxivError(err.message, { code: 'network', cause: err });
      } finally {
        downloads.delete(row.id);
      }
    })();

    return job.promise;
  }

  /** Remove a downloaded PDF, leaving the library row as a streamable paper. */
  async function removeDownload(bookId) {
    const row = store.getBook(Number(bookId));
    if (!row || !row.offline_copy_path) return { removed: false };
    await fsp.rm(row.offline_copy_path, { force: true }).catch(() => {});
    store.updateBook(row.id, {
      offlineCopyPath: null,
      offlineCopyAt: null,
      offlineCopyBytes: null,
      offlineState: 'none',
      offlineError: null
    });
    notifyChange(row.id);
    return { removed: true };
  }

  /** Download queue / progress view. */
  function downloadStatus() {
    return {
      active: [...downloads.entries()].map(([bookId, job]) => ({
        bookId,
        received: job.received,
        total: job.total,
        percent: job.total ? Math.round((job.received / job.total) * 100) : null
      })),
      dir: settings().downloadDir
    };
  }

  // --------------------------- versions and updates -------------------------

  /**
   * Ask arXiv whether any saved paper has a newer version.
   *
   * One request per paper would be a request storm, so identifiers are batched
   * through `getPapers` and the whole check is capped. This is the only place
   * the app re-fetches metadata for papers the user already has.
   */
  async function checkUpdates({ limit = UPDATE_CHECK_LIMIT } = {}) {
    const saved = store.listPaperBooks({ sort: 'recent', order: 'desc', limit });
    const ids = saved.map((row) => row.paper.arxivId).filter(Boolean);
    if (!ids.length) return { checked: 0, updates: [] };
    const { papers } = await api.getPapers(ids.slice(0, UPDATE_CHECK_LIMIT));
    const updates = [];
    for (const paper of papers) {
      const meta = store.getPaperMetaByArxiv(paper.arxivId);
      if (!meta) continue;
      const known = Number(meta.version) || 0;
      const current = Number(paper.version) || 0;
      if (current > known) {
        const row = store.getBook(meta.bookId);
        updates.push({
          bookId: meta.bookId,
          arxivId: paper.arxivId,
          title: row ? row.title : paper.title,
          fromVersion: known,
          toVersion: current,
          updated: paper.updated,
          downloaded: !!(row && row.offline_copy_path)
        });
      }
    }
    return { checked: Math.min(ids.length, UPDATE_CHECK_LIMIT), updates };
  }

  /**
   * Adopt a newer version: refresh the stored metadata, and re-download only when
   * the user asked for it. The old PDF is never replaced silently - the caller
   * chooses, and this only runs on that choice.
   */
  async function applyUpdate(arxivId, { download = false } = {}) {
    const { paper: fresh, error } = await paper(arxivId);
    if (!fresh) throw new ArxivError(error || 'arXiv did not return that paper.', { code: 'invalid' });
    const meta = store.getPaperMetaByArxiv(fresh.arxivId);
    if (!meta) throw new ArxivError('That paper is not in the library.', { code: 'invalid' });
    const row = store.getBook(meta.bookId);
    const hadDownload = !!(row && row.offline_copy_path);
    store.updateBook(row.id, { remoteUrl: assertArxivPdfUrl(pdfUrlFor(fresh)), title: fresh.title || row.title });
    store.upsertPaperMeta(row.id, fresh);
    let downloaded = false;
    if (download && hadDownload) {
      const result = await downloadPaper(row.id, { force: true });
      downloaded = !!result.downloaded;
    }
    notifyChange(row.id);
    return { book: store.getBook(row.id), downloaded, version: fresh.version };
  }

  // -------------------------------- citations -------------------------------

  function citation({ bookId = null, arxivId = null, paper = null, format = 'bibtex' } = {}) {
    let meta = null;
    let row = null;
    if (bookId != null) {
      row = store.getBook(Number(bookId));
      meta = row ? store.getPaperMeta(row.id) : null;
    } else if (arxivId) {
      meta = store.getPaperMetaByArxiv(splitArxivId(arxivId).id);
      row = meta ? store.getBook(meta.bookId) : null;
    }

    // A paper the reader is merely looking at still deserves a citation. The
    // metadata on screen is enough to build one; requiring a library row first
    // meant "Copy citation" failed on every paper before it was saved.
    if (!meta && paper && paper.arxivId) {
      const id = splitArxivId(paper.arxivId);
      if (!isArxivId(id.id)) throw new ArxivError('That is not a valid arXiv identifier.', { code: 'invalid' });
      return buildCitation(
        {
          arxivId: id.id,
          version: paper.version ?? id.version ?? null,
          title: oneLine(paper.title || ''),
          author: Array.isArray(paper.authors) ? paper.authors.join(', ') : paper.author || '',
          published: paper.published || null,
          updated: paper.updated || null,
          journalRef: paper.journalRef || null,
          doi: paper.doi || null,
          primaryCategory: paper.primaryCategory || null,
          categories: Array.isArray(paper.categories) ? paper.categories : [],
          absUrl: paper.absUrl || `https://arxiv.org/abs/${id.id}`
        },
        format
      );
    }

    if (!meta) throw new ArxivError('That paper is not in the library, so a citation cannot be built.', { code: 'invalid' });
    return buildCitation({
      arxivId: meta.arxivId,
      version: meta.version,
      title: row ? row.title : '',
      author: row ? row.author : '',
      published: meta.published,
      updated: meta.updated,
      journalRef: meta.journalRef,
      doi: meta.doi,
      primaryCategory: meta.primaryCategory,
      categories: meta.categories,
      absUrl: meta.absUrl
    }, format);
  }

  // --------------------------------- helpers --------------------------------

  function resolveRow(arxivIdOrBook) {
    if (arxivIdOrBook == null) return null;
    if (typeof arxivIdOrBook === 'number') return store.getBook(arxivIdOrBook);
    const text = String(arxivIdOrBook);
    if (/^\d+$/.test(text)) {
      const byId = store.getBook(Number(text));
      if (byId) return byId;
    }
    const meta = store.getPaperMetaByArxiv(splitArxivId(text).id);
    return meta ? store.getBook(meta.bookId) : null;
  }

  /** Everything the Research view needs for its first paint. */
  function overview({ category = null, maxResults = 8 } = {}) {
    const chosen = category || settings().lastCategory;
    const saved = savedList({ sort: 'recent', limit: 8 });
    return {
      settings: settings(),
      categories: categories(),
      saved: saved.books,
      savedCounts: saved.counts,
      history: history(6),
      category: chosen,
      updatedAt: new Date().toISOString()
    };
  }

  function status() {
    return {
      ...api.inspect(),
      downloads: downloadStatus(),
      settings: settings(),
      saved: store.countPaperBooks({}),
      downloaded: store.countPaperBooks({ status: 'downloaded' }),
      authenticated: false,
      endpoint: api.API_ENDPOINT,
      attribution: 'Thank you to arXiv for use of its open access interoperability.'
    };
  }

  return {
    // API
    search,
    paper,
    latest,
    popular,
    categories,
    findCategory,
    checkUpdates,
    applyUpdate,
    // library
    savePaper,
    unsave,
    savedList,
    history,
    citation,
    // storage
    downloadPaper,
    removeDownload,
    cancelDownload,
    isDownloading,
    downloadStatus,
    // meta
    settings,
    updateSettings,
    overview,
    status,
    // exposed for tests
    subjectClause,
    groupForCategory,
    targetPathFor,
    pdfUrlFor,
    assertArxivPdfUrl,
    client: api
  };
}

module.exports = {
  createArxivService,
  subjectClause,
  groupForCategory,
  slugify,
  fileSafeId,
  assertArxivPdfUrl,
  pdfUrlFor,
  ALLOWED_PDF_HOSTS
};