/* ============================================================================
   Discovery v2 — OpenlibExtended & Anna's Archive workspace pane.

   Hosts OpenlibExtended (bridges.annas) and Anna's Archive catalogue
   (bridges.discoveryHub.books) in four sub-tabs: Search Books, Saved Books,
   Downloads, and Settings, plus an inline book detail drawer.

   Security & privacy invariants:
   - Never requires Electron or files outside renderer/discovery-v2/.
   - Never interpolates untrusted HTML (DOM via createElement + textContent).
   - Never stores, logs, or echoes the Anna's Archive account secret key.
   ========================================================================== */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) {
    root.FDE = root.FDE || {};
    root.FDE.workspaces = root.FDE.workspaces || {};
    root.FDE.workspaces.createOpenlibPane = api.createOpenlibPane;
  }
})(typeof window !== 'undefined' ? window : (typeof globalThis !== 'undefined' ? globalThis : null), function () {
  'use strict';

  const SUBTABS = [
    { id: 'search', label: 'Search Books' },
    { id: 'saved', label: 'Saved Books' },
    { id: 'downloads', label: 'Downloads' },
    { id: 'settings', label: 'Settings' }
  ];

  const FORMATS = [
    ['', 'Any format'], ['pdf', 'PDF'], ['epub', 'EPUB'], ['mobi', 'MOBI'],
    ['azw3', 'AZW3'], ['djvu', 'DJVU'], ['fb2', 'FB2'], ['cbz', 'CBZ'], ['txt', 'TXT']
  ];

  const LANGUAGES = [
    ['', 'Any language'], ['en', 'English'], ['es', 'Spanish'], ['fr', 'French'],
    ['de', 'German'], ['zh', 'Chinese'], ['ru', 'Russian'], ['ja', 'Japanese'],
    ['pt', 'Portuguese'], ['it', 'Italian']
  ];

  const SORTS = [
    ['relevance', 'Relevance'], ['downloads', 'Most downloaded'],
    ['year', 'Newest'], ['title', 'Title'], ['author', 'Author'], ['size', 'Largest file']
  ];

  const SOURCE_MODES = [
    ['both', 'OpenlibExtended + Catalogue'],
    ['annas', 'OpenlibExtended only'],
    ['catalogue', "Anna's Catalogue only"]
  ];

  function make(doc, tag, className, text) {
    const node = doc.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined && text !== null) node.textContent = String(text);
    return node;
  }

  function clear(node) {
    while (node && node.firstChild) node.removeChild(node.firstChild);
  }

  function btn(doc, label, className, onClick, attrs) {
    const b = make(doc, 'button', className || 'fde-ws__btn', label);
    b.setAttribute('type', 'button');
    if (attrs) {
      Object.keys(attrs).forEach((k) => {
        if (attrs[k] != null) b.setAttribute(k, String(attrs[k]));
      });
    }
    if (typeof onClick === 'function') b.addEventListener('click', onClick);
    return b;
  }

  function selectEl(doc, options, value, ariaLabel, onChange) {
    const s = make(doc, 'select', 'fde-ws__select');
    if (ariaLabel) s.setAttribute('aria-label', ariaLabel);
    options.forEach(([id, label]) => {
      const opt = make(doc, 'option', null, label);
      opt.value = id;
      if (id === String(value == null ? '' : value)) opt.selected = true;
      s.appendChild(opt);
    });
    if (typeof onChange === 'function') s.addEventListener('change', () => onChange(s.value));
    return s;
  }

  function formatBytes(bytes) {
    const n = Number(bytes) || 0;
    if (n <= 0) return '0 B';
    if (n < 1024) return n + ' B';
    const units = ['KB', 'MB', 'GB', 'TB'];
    let v = n / 1024;
    let i = 0;
    while (v >= 1024 && i < units.length - 1) { v /= 1024; i += 1; }
    return v.toFixed(v >= 10 ? 0 : 1) + ' ' + units[i];
  }

  function isSafeCoverUrl(url) {
    return typeof url === 'string' && (/^data:image\//i.test(url) || /^https?:\/\//i.test(url));
  }

  function recordPayload(record) {
    return {
      md5: record.md5,
      title: record.title,
      author: record.author,
      format: record.format,
      coverUrl: record.coverUrl,
      sourceUrl: record.sourceUrl,
      downloads: record.downloads,
      sizeBytes: record.sizeBytes,
      year: record.year,
      language: record.language,
      contentType: record.contentType,
      publisher: record.publisher || null,
      isbn: record.isbn || null
    };
  }

  function createOpenlibPane(opts) {
    const options = opts || {};
    const doc = options.document || (typeof document !== 'undefined' ? document : null);
    const actions = options.actions || {};
    const bridges = options.bridges || (actions && actions.bridges) || {};
    const initialState = options.state && typeof options.state.get === 'function' ? options.state.get() : {};

    let destroyed = false;
    let view = initialState || {};
    let subtab = 'search';
    let sourceMode = 'both';
    let queryText = (view.query && view.query.text) || '';
    let lastSyncedQuery = queryText;
    let page = 1;
    let limit = 20;
    let sort = 'relevance';
    let filters = { format: '', language: '', yearFrom: '', yearTo: '', withCover: false, order: 'desc' };

    let loading = false;
    let error = null;
    let errorCode = null;
    let notice = null;
    let annasData = null;
    let catalogueData = null;
    let catalogueError = null;
    let savedState = { records: [], counts: null, kind: '', query: '' };
    let downloadsState = { items: [], total: 0, status: null };
    let keyInfo = null;
    let settingsInfo = null;
    let mirrorsList = [];
    let detail = null;
    let detailLoading = false;
    let detailError = null;
    let detailChoice = { pathIndex: null, domainIndex: null };
    let seq = 0;

    const covers = new Map();
    const progress = new Map();
    const busy = new Set();
    const unsubs = [];

    const el = make(doc, 'section', 'fde-ws fde-openlib');
    el.setAttribute('aria-label', "OpenlibExtended and Anna's Archive");

    function annasApi() {
      return bridges.annas || null;
    }

    function hubApi() {
      return bridges.discoveryHub || null;
    }

    function openExternalUrl(url) {
      if (!url) return;
      const a = annasApi();
      if (a && typeof a.openExternal === 'function') {
        void Promise.resolve(a.openExternal(url)).catch(() => {});
        return;
      }
      if (actions && typeof actions.openExternal === 'function') {
        void Promise.resolve(actions.openExternal(url)).catch(() => {});
      }
    }

    function openBookInReader(bookId) {
      if (!bookId) return;
      if (actions && typeof actions.openBook === 'function') {
        void Promise.resolve(actions.openBook(bookId)).catch(() => {});
      }
    }

    function setNotice(msg) {
      notice = msg ? String(msg) : null;
      const noticeEl = el.querySelector ? el.querySelector('.fde-openlib__toast') : null;
      if (noticeEl) {
        noticeEl.textContent = notice || '';
        noticeEl.hidden = !notice;
      }
    }

    function nextSeq() {
      seq += 1;
      return seq;
    }

    async function refreshKeyAndSettings() {
      const a = annasApi();
      if (!a) return;
      try {
        const calls = [];
        if (typeof a.keyStatus === 'function') calls.push(a.keyStatus().catch(() => null));
        else if (typeof a.status === 'function') calls.push(a.status().catch(() => null));
        else calls.push(Promise.resolve(null));

        if (typeof a.settings === 'function') calls.push(a.settings().catch(() => null));
        else calls.push(Promise.resolve(null));

        if (typeof a.status === 'function') calls.push(a.status().catch(() => null));
        else calls.push(Promise.resolve(null));

        const [kRes, sRes, stRes] = await Promise.all(calls);
        if (destroyed) return;
        if (kRes && kRes.ok !== false) {
          keyInfo = kRes.key || (Object.prototype.hasOwnProperty.call(kRes, 'configured') ? kRes : keyInfo);
        }
        if (stRes && stRes.ok !== false) {
          if (!keyInfo && stRes.key) keyInfo = stRes.key;
          if (Array.isArray(stRes.mirrors)) mirrorsList = stRes.mirrors;
        }
        if (sRes && sRes.ok !== false) {
          settingsInfo = sRes.settings || sRes;
          if (settingsInfo && settingsInfo.pageSize) limit = Number(settingsInfo.pageSize) || limit;
        }
        render();
      } catch (_) { /* non-fatal */ }
    }

    async function loadCovers(records) {
      const a = annasApi();
      if (!a || typeof a.covers !== 'function') return;
      const wanted = (records || []).filter((r) => r && r.md5 && r.coverUrl && !covers.has(r.md5));
      if (!wanted.length) return;
      const unique = [];
      const seen = new Set();
      for (const r of wanted) {
        if (seen.has(r.md5)) continue;
        seen.add(r.md5);
        unique.push({ md5: r.md5, coverUrl: r.coverUrl });
        if (unique.length >= 24) break;
      }
      try {
        const res = await a.covers(unique);
        if (destroyed || !res || res.ok === false) return;
        for (const c of res.covers || []) {
          if (c && c.md5 && isSafeCoverUrl(c.coverData)) covers.set(c.md5, c.coverData);
        }
        applyCovers();
      } catch (_) { /* placeholder stays */ }
    }

    function applyCovers() {
      if (!el.querySelectorAll) return;
      const nodes = el.querySelectorAll('[data-openlib-cover]');
      for (const slot of nodes) {
        const md5 = slot.getAttribute('data-openlib-cover');
        const data = covers.get(md5);
        if (!data || !isSafeCoverUrl(data)) continue;
        if (slot.firstChild && slot.firstChild.tagName === 'IMG') continue;
        clear(slot);
        const img = make(doc, 'img', 'fde-openlib__cover-img');
        img.src = data;
        img.alt = '';
        slot.appendChild(img);
      }
    }

    function paintProgressNodes() {
      if (!el.querySelectorAll) return;
      const nodes = el.querySelectorAll('[data-openlib-progress]');
      for (const node of nodes) {
        const md5 = node.getAttribute('data-openlib-progress');
        const st = progress.get(md5);
        if (!st) { node.hidden = true; continue; }
        node.hidden = false;
        const fill = node.querySelector('.fde-openlib__progress-fill');
        const label = node.querySelector('.fde-openlib__progress-label');
        const pct = st.percent == null ? null : Math.max(0, Math.min(100, Number(st.percent)));
        if (fill) {
          fill.style.width = st.phase === 'error' || st.phase === 'cancelled'
            ? '0%'
            : (pct == null ? '18%' : pct + '%');
        }
        if (label) {
          if (st.phase === 'error') label.textContent = st.message || 'Download failed';
          else if (st.phase === 'cancelled') label.textContent = 'Cancelled';
          else if (st.phase === 'start') label.textContent = 'Resolving…';
          else if (st.phase === 'retry') label.textContent = 'Retrying (' + (st.attempt || 1) + ')…';
          else if (st.phase === 'download') {
            label.textContent = pct == null
              ? formatBytes(st.received) + ' downloaded'
              : formatBytes(st.received) + ' / ' + formatBytes(st.total || 0) + ' (' + pct + '%)';
          } else if (st.phase === 'done') label.textContent = 'Finished';
          else label.textContent = String(st.phase || '');
        }
      }
    }

    async function runSearch(targetPage) {
      const q = String(queryText || '').trim();
      page = targetPage || 1;
      if (!q) {
        annasData = null;
        catalogueData = null;
        error = null;
        catalogueError = null;
        render();
        return;
      }

      const id = nextSeq();
      loading = true;
      error = null;
      errorCode = null;
      catalogueError = null;
      if (page === 1) { annasData = null; catalogueData = null; }
      render();

      const a = annasApi();
      const hub = hubApi();
      const wantAnnas = (sourceMode === 'both' || sourceMode === 'annas') && a && typeof a.search === 'function';
      const wantCat = (sourceMode === 'both' || sourceMode === 'catalogue') && hub && typeof hub.books === 'function';

      const annasPromise = wantAnnas
        ? Promise.resolve(a.search({ query: q, page, limit, sort, filters })).catch((err) => ({ ok: false, error: err && err.message ? err.message : 'OpenlibExtended search failed.' }))
        : Promise.resolve(null);

      const catPromise = wantCat
        ? Promise.resolve(hub.books({ query: q, page, limit: 24, sort, filters })).catch((err) => ({ ok: false, error: err && err.message ? err.message : "Anna's Catalogue search failed." }))
        : Promise.resolve(null);

      const [aRes, cRes] = await Promise.all([annasPromise, catPromise]);
      if (destroyed || id !== seq) return;

      if (wantAnnas) {
        if (!aRes || aRes.ok === false) {
          error = (aRes && aRes.error) || 'OpenlibExtended search failed.';
          errorCode = (aRes && aRes.code) || null;
          annasData = null;
        } else {
          annasData = aRes;
        }
      }

      if (wantCat) {
        if (!cRes || cRes.ok === false || (cRes && cRes.error)) {
          catalogueError = (cRes && cRes.error) || "Anna's Catalogue search failed.";
          catalogueData = null;
        } else {
          catalogueData = cRes.value || cRes.data || cRes;
        }
      }

      loading = false;
      render();
      if (annasData && Array.isArray(annasData.results)) void loadCovers(annasData.results);
    }

    async function openDetail(md5, recordHint, force) {
      const a = annasApi();
      if (!md5) return;
      detailChoice = { pathIndex: null, domainIndex: null };
      detailError = null;
      if (recordHint) {
        detail = Object.assign({}, recordHint, {
          authors: recordHint.authors || (recordHint.author ? [recordHint.author] : [])
        });
      }
      if (!a || typeof a.detail !== 'function') {
        render();
        return;
      }
      detailLoading = true;
      render();
      try {
        const res = await a.detail({ md5, force: Boolean(force) });
        if (destroyed) return;
        if (!res || res.ok === false) {
          detailError = (res && res.error) || 'Could not load book details.';
        } else {
          detail = Object.assign({}, detail || {}, res);
          if (isSafeCoverUrl(res.coverData)) covers.set(md5, res.coverData);
        }
      } catch (err) {
        if (!destroyed) detailError = err && err.message ? err.message : 'Could not load book details.';
      } finally {
        if (!destroyed) {
          detailLoading = false;
          render();
          if (detail && detail.coverUrl && !covers.has(detail.md5)) void loadCovers([detail]);
        }
      }
    }

    async function startAnnasDownload(record) {
      const a = annasApi();
      if (!a || typeof a.download !== 'function' || !record || !record.md5) return;
      if (busy.has(record.md5)) return;
      busy.add(record.md5);
      progress.set(record.md5, { phase: 'start', received: 0, total: record.sizeBytes || null, percent: null, title: record.title });
      paintProgressNodes();
      try {
        const useChoice = detail && detail.md5 === record.md5 ? detailChoice : {};
        const res = await a.download({
          md5: record.md5,
          record: recordPayload(record),
          pathIndex: useChoice.pathIndex == null ? null : useChoice.pathIndex,
          domainIndex: useChoice.domainIndex == null ? null : useChoice.domainIndex
        });
        if (destroyed) return;
        if (!res || res.ok === false) {
          progress.set(record.md5, { phase: 'error', message: (res && res.error) || 'Download failed.', title: record.title });
          setNotice(res && res.code === 'auth' ? "Add your Anna's Archive key in Settings." : ((res && res.error) || 'Download failed.'));
        } else if (res.cancelled) {
          progress.set(record.md5, { phase: 'cancelled', title: record.title });
        } else {
          progress.set(record.md5, { phase: 'done', received: res.bytes || 0, total: res.bytes || 0, percent: 100, title: record.title });
          setNotice(res.reused ? 'Already in your library.' : 'Added "' + (record.title || record.md5) + '" to library.');
          record.saved = true;
          record.inLibrary = true;
          if (res.bookId) record.bookId = res.bookId;
        }
      } catch (err) {
        progress.set(record.md5, { phase: 'error', message: err && err.message ? err.message : 'Download failed.', title: record.title });
        setNotice(err && err.message ? err.message : 'Download failed.');
      } finally {
        busy.delete(record.md5);
        render();
      }
    }

    async function saveRecord(record) {
      const a = annasApi();
      if (!a || typeof a.save !== 'function' || !record || !record.md5) return;
      if (busy.has(record.md5)) return;
      busy.add(record.md5);
      try {
        const res = await a.save(recordPayload(record), { mode: 'reference' });
        if (!res || res.ok === false) {
          setNotice((res && res.error) || 'Could not save book.');
        } else {
          record.saved = true;
          setNotice('Saved to your book list.');
          if (subtab === 'saved') void loadSaved();
          else render();
        }
      } catch (err) {
        setNotice(err && err.message ? err.message : 'Could not save book.');
      } finally {
        busy.delete(record.md5);
      }
    }

    async function unsaveRecord(target, deleteFile) {
      const a = annasApi();
      if (!a || typeof a.unsave !== 'function') return;
      try {
        const res = await a.unsave(target, { deleteFile: Boolean(deleteFile) });
        if (!res || res.ok === false) {
          setNotice((res && res.error) || 'Could not remove book.');
          return;
        }
        setNotice(deleteFile ? 'Removed from library.' : 'Removed from saved books.');
        if (detail && (detail.md5 === target || detail.bookId === target)) detail.saved = false;
        if (subtab === 'saved') void loadSaved();
        else if (subtab === 'downloads') void loadDownloads();
        else render();
      } catch (err) {
        setNotice(err && err.message ? err.message : 'Could not remove book.');
      }
    }

    async function loadSaved() {
      const a = annasApi();
      if (!a || typeof a.saved !== 'function') { render(); return; }
      const id = nextSeq();
      loading = true;
      error = null;
      render();
      try {
        const res = await a.saved({ kind: savedState.kind || null, query: savedState.query || '', limit: 200 });
        if (destroyed || id !== seq) return;
        if (!res || res.ok === false) {
          error = (res && res.error) || 'Could not load saved books.';
        } else {
          savedState = {
            records: res.records || [],
            counts: res.counts || null,
            kind: savedState.kind,
            query: savedState.query
          };
        }
      } catch (err) {
        if (!destroyed && id === seq) error = err && err.message ? err.message : 'Could not load saved books.';
      } finally {
        if (!destroyed && id === seq) {
          loading = false;
          render();
          void loadCovers(savedState.records);
        }
      }
    }

    async function loadDownloads() {
      const a = annasApi();
      if (!a || typeof a.downloads !== 'function') { render(); return; }
      const id = nextSeq();
      loading = true;
      error = null;
      render();
      try {
        const [dlRes, stRes] = await Promise.all([
          a.downloads({ limit: 100 }),
          typeof a.downloadStatus === 'function' ? a.downloadStatus().catch(() => null) : Promise.resolve(null)
        ]);
        if (destroyed || id !== seq) return;
        if (!dlRes || dlRes.ok === false) {
          error = (dlRes && dlRes.error) || 'Could not load downloads.';
        } else {
          downloadsState = {
            items: dlRes.items || [],
            total: dlRes.total || 0,
            status: stRes && stRes.ok !== false ? stRes : null
          };
        }
      } catch (err) {
        if (!destroyed && id === seq) error = err && err.message ? err.message : 'Could not load downloads.';
      } finally {
        if (!destroyed && id === seq) {
          loading = false;
          render();
        }
      }
    }

    function switchSubtab(nextId) {
      subtab = nextId;
      error = null;
      errorCode = null;
      if (subtab === 'saved') void loadSaved();
      else if (subtab === 'downloads') void loadDownloads();
      else if (subtab === 'settings') void refreshKeyAndSettings();
      else render();
    }

    function buildCover(record, className) {
      const slot = make(doc, 'div', className || 'fde-openlib__cover');
      if (record.md5) slot.setAttribute('data-openlib-cover', record.md5);
      const cached = record.md5 ? covers.get(record.md5) : null;
      const direct = isSafeCoverUrl(record.coverData) ? record.coverData : (isSafeCoverUrl(record.thumbnail) ? record.thumbnail : null);
      const src = cached || direct;
      if (src) {
        const img = make(doc, 'img', 'fde-openlib__cover-img');
        img.src = src;
        img.alt = '';
        slot.appendChild(img);
      } else {
        slot.appendChild(make(doc, 'span', 'fde-openlib__cover-badge', String(record.format || 'BOOK').toUpperCase().slice(0, 4)));
      }
      return slot;
    }

    function buildProgressRow(md5) {
      const wrap = make(doc, 'div', 'fde-openlib__progress');
      wrap.setAttribute('data-openlib-progress', md5);
      const bar = make(doc, 'div', 'fde-openlib__progress-bar');
      bar.appendChild(make(doc, 'div', 'fde-openlib__progress-fill'));
      const label = make(doc, 'span', 'fde-openlib__progress-label');
      const cancel = btn(doc, 'Cancel', 'fde-ws__btn fde-ws__btn--xs', () => {
        const a = annasApi();
        if (a && typeof a.cancelDownload === 'function') void a.cancelDownload(md5);
      });
      wrap.appendChild(bar);
      wrap.appendChild(label);
      wrap.appendChild(cancel);
      return wrap;
    }

    function renderAnnasCard(record) {
      const card = make(doc, 'article', 'fde-openlib__card');
      const coverBtn = make(doc, 'button', 'fde-openlib__cover-btn');
      coverBtn.setAttribute('type', 'button');
      coverBtn.setAttribute('aria-label', 'Details for ' + (record.title || 'book'));
      coverBtn.appendChild(buildCover(record));
      coverBtn.addEventListener('click', () => void openDetail(record.md5, record));
      card.appendChild(coverBtn);

      const body = make(doc, 'div', 'fde-openlib__card-body');
      const titleBtn = btn(doc, record.title || 'Untitled record', 'fde-openlib__card-title', () => void openDetail(record.md5, record));
      body.appendChild(titleBtn);
      if (record.author) body.appendChild(make(doc, 'div', 'fde-openlib__card-author', record.author));

      const meta = make(doc, 'div', 'fde-openlib__card-meta');
      if (record.format) meta.appendChild(make(doc, 'span', 'fde-openlib__badge', String(record.format).toUpperCase()));
      if (record.sizeLabel || record.sizeBytes) meta.appendChild(make(doc, 'span', null, record.sizeLabel || formatBytes(record.sizeBytes)));
      if (record.year) meta.appendChild(make(doc, 'span', null, String(record.year)));
      if (record.language) meta.appendChild(make(doc, 'span', null, String(record.language).toUpperCase()));
      if (record.inLibrary) meta.appendChild(make(doc, 'span', 'fde-openlib__badge fde-openlib__badge--ok', 'In library'));
      else if (record.saved) meta.appendChild(make(doc, 'span', 'fde-openlib__badge', 'Saved'));
      body.appendChild(meta);

      const rowActions = make(doc, 'div', 'fde-openlib__card-actions');
      rowActions.appendChild(btn(doc, 'Details', 'fde-ws__btn fde-ws__btn--sm', () => void openDetail(record.md5, record)));
      rowActions.appendChild(btn(doc, record.inLibrary ? 'Add copy' : 'Download', 'fde-ws__btn fde-ws__btn--primary fde-ws__btn--sm', () => void startAnnasDownload(record)));
      if (!record.saved) {
        rowActions.appendChild(btn(doc, 'Save', 'fde-ws__btn fde-ws__btn--sm', () => void saveRecord(record)));
      } else {
        rowActions.appendChild(btn(doc, 'Unsave', 'fde-ws__btn fde-ws__btn--sm', () => void unsaveRecord(record.bookId || record.md5, false)));
      }
      if (record.bookId) {
        rowActions.appendChild(btn(doc, 'Open Book', 'fde-ws__btn fde-ws__btn--sm', () => openBookInReader(record.bookId)));
      }
      body.appendChild(rowActions);

      if (progress.has(record.md5)) body.appendChild(buildProgressRow(record.md5));
      card.appendChild(body);
      return card;
    }

    function renderCatalogueCard(item) {
      const card = make(doc, 'article', 'fde-openlib__card fde-openlib__card--catalogue');
      const body = make(doc, 'div', 'fde-openlib__card-body');
      const eyebrow = make(doc, 'div', 'fde-openlib__card-meta');
      eyebrow.appendChild(make(doc, 'span', 'fde-openlib__badge', item.source || "Anna's Catalogue"));
      if (item.extension || item.format) eyebrow.appendChild(make(doc, 'span', 'fde-openlib__badge', String(item.extension || item.format).toUpperCase()));
      if (item.year) eyebrow.appendChild(make(doc, 'span', null, String(item.year)));
      if (item.filesize || item.sizeBytes) eyebrow.appendChild(make(doc, 'span', null, item.filesize || formatBytes(item.sizeBytes)));
      body.appendChild(eyebrow);

      body.appendChild(make(doc, 'div', 'fde-openlib__card-title', item.title || 'Untitled'));
      const authors = Array.isArray(item.authors) ? item.authors.join(', ') : (item.author || '');
      if (authors) body.appendChild(make(doc, 'div', 'fde-openlib__card-author', authors));

      const rowActions = make(doc, 'div', 'fde-openlib__card-actions');
      const url = item.landingUrl || item.url || item.sourceUrl;
      if (url && actions && typeof actions.openInBrowser === 'function') {
        rowActions.appendChild(btn(doc, 'Open in Browser', 'fde-ws__btn fde-ws__btn--sm', () => actions.openInBrowser(url)));
      } else if (url) {
        rowActions.appendChild(btn(doc, 'Open Link', 'fde-ws__btn fde-ws__btn--sm', () => openExternalUrl(url)));
      }
      if (item.md5 && annasApi() && typeof annasApi().detail === 'function') {
        rowActions.appendChild(btn(doc, 'Inspect in OpenlibExtended', 'fde-ws__btn fde-ws__btn--sm', () => void openDetail(item.md5, item)));
      }
      if (item.pdfUrl || item.downloadUrl) {
        rowActions.appendChild(btn(doc, 'Queue Download', 'fde-ws__btn fde-ws__btn--primary fde-ws__btn--sm', () => {
          if (actions && typeof actions.enqueueDownload === 'function') {
            void actions.enqueueDownload(item);
          } else if (hubApi() && typeof hubApi().download === 'function') {
            void hubApi().download([item]);
          }
          setNotice('Queued "' + (item.title || 'book') + '" for download.');
        }));
      }
      body.appendChild(rowActions);
      card.appendChild(body);
      return card;
    }

    function renderDetailDrawer(host) {
      if (!detail && !detailLoading) return;
      const drawer = make(doc, 'aside', 'fde-openlib__drawer');
      drawer.setAttribute('aria-label', 'Book details');
      const dHead = make(doc, 'div', 'fde-openlib__drawer-head');
      dHead.appendChild(make(doc, 'h3', 'fde-openlib__drawer-title', (detail && detail.title) || 'Book details'));
      dHead.appendChild(btn(doc, 'Close', 'fde-ws__btn fde-ws__btn--sm', () => {
        detail = null;
        detailError = null;
        render();
      }));
      drawer.appendChild(dHead);

      if (detailLoading && !detail) {
        drawer.appendChild(make(doc, 'p', 'fde-ws__muted', 'Loading record from mirror…'));
        host.appendChild(drawer);
        return;
      }
      if (detailError) {
        drawer.appendChild(make(doc, 'p', 'fde-ws__error', detailError));
      }
      if (!detail) {
        host.appendChild(drawer);
        return;
      }

      const top = make(doc, 'div', 'fde-openlib__drawer-top');
      top.appendChild(buildCover(detail, 'fde-openlib__cover fde-openlib__cover--lg'));
      const info = make(doc, 'div', 'fde-openlib__drawer-info');
      const authors = Array.isArray(detail.authors) ? detail.authors.join(', ') : (detail.author || '');
      if (authors) info.appendChild(make(doc, 'p', 'fde-openlib__card-author', authors));
      const pairs = [
        ['Publisher', detail.publisher],
        ['Year', detail.year],
        ['ISBN', detail.isbn],
        ['Language', detail.language],
        ['Pages', detail.pages],
        ['Format', detail.format ? String(detail.format).toUpperCase() : null],
        ['Size', detail.sizeLabel || (detail.sizeBytes ? formatBytes(detail.sizeBytes) : null)],
        ['MD5', detail.md5],
        ['Mirror', detail.mirror]
      ];
      const dl = make(doc, 'dl', 'fde-openlib__dl');
      pairs.forEach(([k, v]) => {
        if (v == null || v === '') return;
        dl.appendChild(make(doc, 'dt', null, k));
        dl.appendChild(make(doc, 'dd', null, String(v)));
      });
      info.appendChild(dl);
      top.appendChild(info);
      drawer.appendChild(top);

      if (detail.description) {
        drawer.appendChild(make(doc, 'p', 'fde-openlib__drawer-desc', detail.description));
      }

      const fast = detail.fastDownload;
      if (fast && ((Array.isArray(fast.servers) && fast.servers.length > 1) || (Array.isArray(fast.paths) && fast.paths.length > 1))) {
        const pickers = make(doc, 'div', 'fde-openlib__pickers');
        if (Array.isArray(fast.servers) && fast.servers.length > 1) {
          const optsList = [['', 'Mirror default server']].concat(fast.servers.map((s) => [String(s.domainIndex), s.label || ('Server ' + s.domainIndex)]));
          pickers.appendChild(selectEl(doc, optsList, detailChoice.domainIndex == null ? '' : String(detailChoice.domainIndex), 'Fast download server', (val) => {
            detailChoice.domainIndex = val === '' ? null : Number(val);
          }));
        }
        if (Array.isArray(fast.paths) && fast.paths.length > 1) {
          const optsList = [['', 'Mirror default collection']].concat(fast.paths.map((p) => [String(p.pathIndex), p.label || ('Collection ' + p.pathIndex)]));
          pickers.appendChild(selectEl(doc, optsList, detailChoice.pathIndex == null ? '' : String(detailChoice.pathIndex), 'Fast download collection', (val) => {
            detailChoice.pathIndex = val === '' ? null : Number(val);
          }));
        }
        drawer.appendChild(pickers);
      }

      const dActions = make(doc, 'div', 'fde-openlib__card-actions');
      dActions.appendChild(btn(doc, 'Download to library', 'fde-ws__btn fde-ws__btn--primary', () => void startAnnasDownload(detail)));
      dActions.appendChild(btn(doc, detail.saved ? 'Remove from saved' : 'Save reference', 'fde-ws__btn', () => (
        detail.saved ? void unsaveRecord(detail.bookId || detail.md5, false) : void saveRecord(detail)
      )));
      if (detail.bookId) {
        dActions.appendChild(btn(doc, 'Open Book', 'fde-ws__btn', () => openBookInReader(detail.bookId)));
      }
      if (detail.sourceUrl) {
        dActions.appendChild(btn(doc, 'Open on mirror', 'fde-ws__btn', () => openExternalUrl(detail.sourceUrl)));
      }
      drawer.appendChild(dActions);
      if (progress.has(detail.md5)) drawer.appendChild(buildProgressRow(detail.md5));
      host.appendChild(drawer);
    }

    function renderSearchTab(host) {
      if (keyInfo && keyInfo.configured === false) {
        const banner = make(doc, 'div', 'fde-openlib__banner');
        banner.appendChild(make(doc, 'span', null, "OpenlibExtended requires your Anna's Archive account key in Settings (stored in Keychain). "));
        banner.appendChild(btn(doc, 'Configure Key', 'fde-ws__btn fde-ws__btn--primary fde-ws__btn--sm', () => switchSubtab('settings')));
        host.appendChild(banner);
      }

      const form = make(doc, 'form', 'fde-ws__bar');
      const input = make(doc, 'input', 'fde-ws__input');
      input.type = 'search';
      input.placeholder = "Title, author, ISBN, or MD5 for OpenlibExtended & Anna's Archive…";
      input.value = queryText;
      input.setAttribute('aria-label', "Search OpenlibExtended and Anna's Archive");
      input.addEventListener('input', () => { queryText = input.value; });

      const submitBtn = make(doc, 'button', 'fde-ws__btn fde-ws__btn--primary', loading ? 'Searching…' : 'Search Books');
      submitBtn.type = 'submit';
      submitBtn.disabled = loading;

      form.appendChild(input);
      form.appendChild(selectEl(doc, SOURCE_MODES, sourceMode, 'Book source mode', (val) => {
        sourceMode = val;
        if (queryText.trim()) void runSearch(1);
        else render();
      }));
      form.appendChild(submitBtn);
      form.addEventListener('submit', (e) => {
        e.preventDefault();
        queryText = input.value.trim();
        void runSearch(1);
      });
      host.appendChild(form);

      const filterBar = make(doc, 'div', 'fde-openlib__filters');
      filterBar.appendChild(selectEl(doc, FORMATS, filters.format, 'Format', (v) => { filters.format = v; if (queryText.trim()) void runSearch(1); }));
      filterBar.appendChild(selectEl(doc, LANGUAGES, filters.language, 'Language', (v) => { filters.language = v; if (queryText.trim()) void runSearch(1); }));
      filterBar.appendChild(selectEl(doc, SORTS, sort, 'Sort books', (v) => { sort = v; if (queryText.trim()) void runSearch(1); }));

      const yFrom = make(doc, 'input', 'fde-ws__input fde-ws__input--year');
      yFrom.type = 'number';
      yFrom.placeholder = 'From yr';
      yFrom.setAttribute('aria-label', 'Year from');
      yFrom.value = filters.yearFrom || '';
      yFrom.addEventListener('change', () => { filters.yearFrom = yFrom.value; if (queryText.trim()) void runSearch(1); });

      const yTo = make(doc, 'input', 'fde-ws__input fde-ws__input--year');
      yTo.type = 'number';
      yTo.placeholder = 'To yr';
      yTo.setAttribute('aria-label', 'Year to');
      yTo.value = filters.yearTo || '';
      yTo.addEventListener('change', () => { filters.yearTo = yTo.value; if (queryText.trim()) void runSearch(1); });

      const coverLabel = make(doc, 'label', 'fde-openlib__check');
      const coverBox = make(doc, 'input');
      coverBox.type = 'checkbox';
      coverBox.checked = Boolean(filters.withCover);
      coverBox.addEventListener('change', () => { filters.withCover = coverBox.checked; if (queryText.trim()) void runSearch(1); });
      coverLabel.appendChild(coverBox);
      coverLabel.appendChild(make(doc, 'span', null, 'Has cover'));

      const resetBtn = btn(doc, 'Reset', 'fde-ws__btn fde-ws__btn--sm', () => {
        filters = { format: '', language: '', yearFrom: '', yearTo: '', withCover: false, order: 'desc' };
        sort = 'relevance';
        if (queryText.trim()) void runSearch(1);
        else render();
      });

      filterBar.appendChild(yFrom);
      filterBar.appendChild(yTo);
      filterBar.appendChild(coverLabel);
      filterBar.appendChild(resetBtn);
      host.appendChild(filterBar);

      if (loading) {
        host.appendChild(make(doc, 'p', 'fde-ws__muted', 'Searching OpenlibExtended & Anna’s Archive…'));
      }

      if (error) {
        const errBox = make(doc, 'div', 'fde-ws__error-box');
        errBox.appendChild(make(doc, 'p', 'fde-ws__error', error));
        if (errorCode === 'auth') {
          errBox.appendChild(btn(doc, 'Go to Settings', 'fde-ws__btn fde-ws__btn--primary fde-ws__btn--sm', () => switchSubtab('settings')));
        } else {
          errBox.appendChild(btn(doc, 'Retry', 'fde-ws__btn fde-ws__btn--sm', () => void runSearch(page)));
        }
        host.appendChild(errBox);
      }

      const split = make(doc, 'div', 'fde-openlib__split');
      const resultsCol = make(doc, 'div', 'fde-openlib__results');

      if (!annasData && !catalogueData && !loading && !error) {
        resultsCol.appendChild(make(doc, 'p', 'fde-ws__empty', "Enter a title, author, ISBN, or MD5 to search OpenlibExtended and Anna's Archive."));
      }

      if (annasData) {
        const annasResults = Array.isArray(annasData.results) ? annasData.results : [];
        const section = make(doc, 'section', 'fde-openlib__section');
        section.appendChild(make(doc, 'h3', 'fde-openlib__section-title', 'OpenlibExtended (' + annasResults.length + ' on page ' + (annasData.page || page) + ')'));
        if (!annasResults.length) {
          section.appendChild(make(doc, 'p', 'fde-ws__muted', 'No OpenlibExtended records matched this page.'));
        } else {
          const grid = make(doc, 'div', 'fde-openlib__grid');
          annasResults.forEach((r) => grid.appendChild(renderAnnasCard(r)));
          section.appendChild(grid);

          const pager = make(doc, 'div', 'fde-openlib__pager');
          const prev = btn(doc, 'Previous', 'fde-ws__btn fde-ws__btn--sm', () => void runSearch(Math.max(1, (annasData.page || page) - 1)));
          prev.disabled = (annasData.page || page) <= 1;
          const next = btn(doc, 'Next', 'fde-ws__btn fde-ws__btn--sm', () => void runSearch((annasData.page || page) + 1));
          next.disabled = !annasData.hasMore;
          pager.appendChild(prev);
          pager.appendChild(make(doc, 'span', 'fde-ws__muted', 'Page ' + (annasData.page || page)));
          pager.appendChild(next);
          section.appendChild(pager);
        }
        resultsCol.appendChild(section);
      }

      if (catalogueError) {
        resultsCol.appendChild(make(doc, 'p', 'fde-ws__error', "Anna's Catalogue: " + catalogueError));
      } else if (catalogueData) {
        const catItems = Array.isArray(catalogueData.items) ? catalogueData.items : [];
        const catSection = make(doc, 'section', 'fde-openlib__section');
        catSection.appendChild(make(doc, 'h3', 'fde-openlib__section-title', "Anna's Archive Catalogue (" + catItems.length + ')'));
        if (!catItems.length) {
          catSection.appendChild(make(doc, 'p', 'fde-ws__muted', "No Anna's Catalogue items matched."));
        } else {
          const grid = make(doc, 'div', 'fde-openlib__grid');
          catItems.forEach((item) => grid.appendChild(renderCatalogueCard(item)));
          catSection.appendChild(grid);
        }
        resultsCol.appendChild(catSection);
      }

      split.appendChild(resultsCol);
      renderDetailDrawer(split);
      host.appendChild(split);
    }

    function renderSavedTab(host) {
      const a = annasApi();
      if (!a || typeof a.saved !== 'function') {
        host.appendChild(make(doc, 'p', 'fde-ws__muted', 'OpenlibExtended bridge is unavailable.'));
        return;
      }
      const bar = make(doc, 'div', 'fde-openlib__filters');
      const counts = savedState.counts || {};
      [['', 'All', counts.all], ['download', 'In library', counts.downloads], ['reference', 'References', counts.references]].forEach(([id, label, count]) => {
        const text = count != null ? label + ' (' + count + ')' : label;
        const chip = btn(doc, text, 'fde-ws__chip' + ((savedState.kind || '') === id ? ' is-active' : ''), () => {
          savedState.kind = id;
          void loadSaved();
        });
        bar.appendChild(chip);
      });
      const filterInput = make(doc, 'input', 'fde-ws__input');
      filterInput.type = 'search';
      filterInput.placeholder = 'Filter saved books…';
      filterInput.value = savedState.query || '';
      filterInput.setAttribute('aria-label', 'Filter saved books');
      filterInput.addEventListener('change', () => {
        savedState.query = filterInput.value.trim();
        void loadSaved();
      });
      bar.appendChild(filterInput);
      bar.appendChild(btn(doc, 'Refresh', 'fde-ws__btn fde-ws__btn--sm', () => void loadSaved()));
      host.appendChild(bar);

      if (loading) { host.appendChild(make(doc, 'p', 'fde-ws__muted', 'Loading saved books…')); return; }
      if (error) { host.appendChild(make(doc, 'p', 'fde-ws__error', error)); return; }

      const records = savedState.records || [];
      if (!records.length) {
        host.appendChild(make(doc, 'p', 'fde-ws__empty', 'No saved books yet. Save or download a book from Search Books.'));
        return;
      }

      const split = make(doc, 'div', 'fde-openlib__split');
      const grid = make(doc, 'div', 'fde-openlib__grid');
      records.forEach((entry) => {
        const card = make(doc, 'article', 'fde-openlib__card');
        card.appendChild(buildCover(entry));
        const body = make(doc, 'div', 'fde-openlib__card-body');
        body.appendChild(btn(doc, entry.title || 'Untitled record', 'fde-openlib__card-title', () => void openDetail(entry.md5, entry)));
        if (entry.author) body.appendChild(make(doc, 'div', 'fde-openlib__card-author', entry.author));
        const meta = make(doc, 'div', 'fde-openlib__card-meta');
        if (entry.format) meta.appendChild(make(doc, 'span', 'fde-openlib__badge', String(entry.format).toUpperCase()));
        if (entry.year) meta.appendChild(make(doc, 'span', null, String(entry.year)));
        meta.appendChild(make(doc, 'span', 'fde-openlib__badge' + (entry.book ? ' fde-openlib__badge--ok' : ''), entry.book ? 'In library' : 'Reference'));
        body.appendChild(meta);

        const acts = make(doc, 'div', 'fde-openlib__card-actions');
        if (entry.book && entry.book.id) {
          acts.appendChild(btn(doc, 'Open Book', 'fde-ws__btn fde-ws__btn--primary fde-ws__btn--sm', () => openBookInReader(entry.book.id)));
        } else {
          acts.appendChild(btn(doc, 'Download', 'fde-ws__btn fde-ws__btn--primary fde-ws__btn--sm', () => void startAnnasDownload(entry)));
        }
        acts.appendChild(btn(doc, 'Remove', 'fde-ws__btn fde-ws__btn--sm', () => void unsaveRecord(entry.book ? entry.book.id : entry.md5, false)));
        body.appendChild(acts);
        card.appendChild(body);
        grid.appendChild(card);
      });
      split.appendChild(grid);
      renderDetailDrawer(split);
      host.appendChild(split);
    }

    function renderDownloadsTab(host) {
      const a = annasApi();
      if (!a || typeof a.downloads !== 'function') {
        host.appendChild(make(doc, 'p', 'fde-ws__muted', 'OpenlibExtended downloads bridge is unavailable.'));
        return;
      }
      const head = make(doc, 'div', 'fde-openlib__filters');
      head.appendChild(btn(doc, 'Refresh', 'fde-ws__btn fde-ws__btn--sm', () => void loadDownloads()));
      if (typeof a.revealLibrary === 'function') {
        head.appendChild(btn(doc, 'Open Library Folder', 'fde-ws__btn fde-ws__btn--sm', () => void a.revealLibrary()));
      }
      host.appendChild(head);

      const active = Array.from(progress.entries()).filter(([, st]) => !['done', 'error', 'cancelled'].includes(st.phase));
      if (active.length) {
        const sec = make(doc, 'section', 'fde-openlib__section');
        sec.appendChild(make(doc, 'h3', 'fde-openlib__section-title', 'In Progress (' + active.length + ')'));
        active.forEach(([md5, st]) => {
          const row = make(doc, 'div', 'fde-openlib__dl-row');
          row.appendChild(make(doc, 'strong', null, st.title || md5));
          row.appendChild(buildProgressRow(md5));
          sec.appendChild(row);
        });
        host.appendChild(sec);
      }

      if (loading && !(downloadsState.items || []).length) {
        host.appendChild(make(doc, 'p', 'fde-ws__muted', 'Loading OpenlibExtended downloads…'));
        return;
      }
      if (error) { host.appendChild(make(doc, 'p', 'fde-ws__error', error)); return; }

      const items = downloadsState.items || [];
      if (!items.length) {
        host.appendChild(make(doc, 'p', 'fde-ws__empty', 'No OpenlibExtended downloads recorded yet.'));
        return;
      }

      const list = make(doc, 'div', 'fde-openlib__dl-list');
      items.forEach((item) => {
        const row = make(doc, 'div', 'fde-openlib__dl-row');
        const info = make(doc, 'div', 'fde-openlib__dl-info');
        info.appendChild(btn(doc, item.title || item.md5, 'fde-openlib__card-title', () => void openDetail(item.md5, item)));
        const bits = [];
        if (item.format) bits.push(String(item.format).toUpperCase());
        if (item.bytes) bits.push(formatBytes(item.bytes));
        if (item.mirror) bits.push(item.mirror);
        if (item.state) bits.push(item.state);
        info.appendChild(make(doc, 'div', 'fde-openlib__card-meta', bits.join(' · ')));
        if (item.error) info.appendChild(make(doc, 'div', 'fde-ws__error', item.error));
        row.appendChild(info);

        const acts = make(doc, 'div', 'fde-openlib__card-actions');
        if (item.bookId) {
          acts.appendChild(btn(doc, 'Open Book', 'fde-ws__btn fde-ws__btn--primary fde-ws__btn--sm', () => openBookInReader(item.bookId)));
        }
        if (item.state === 'downloading' && typeof a.cancelDownload === 'function') {
          acts.appendChild(btn(doc, 'Cancel', 'fde-ws__btn fde-ws__btn--sm', () => void a.cancelDownload(item.md5)));
        }
        if ((item.state === 'failed' || item.state === 'cancelled') && item.md5) {
          acts.appendChild(btn(doc, 'Retry', 'fde-ws__btn fde-ws__btn--sm', () => void startAnnasDownload({ md5: item.md5, title: item.title, format: item.format })));
        }
        if (typeof a.removeDownload === 'function') {
          acts.appendChild(btn(doc, 'Remove', 'fde-ws__btn fde-ws__btn--sm', async () => {
            await a.removeDownload(item.id || item.md5);
            void loadDownloads();
          }));
        }
        row.appendChild(acts);
        if (progress.has(item.md5)) row.appendChild(buildProgressRow(item.md5));
        list.appendChild(row);
      });
      host.appendChild(list);
    }

    function renderSettingsTab(host) {
      const a = annasApi();
      if (!a) {
        host.appendChild(make(doc, 'p', 'fde-ws__muted', 'OpenlibExtended bridge is unavailable.'));
        return;
      }
      const key = keyInfo || {};
      const settings = settingsInfo || {};

      const keySec = make(doc, 'section', 'fde-openlib__section');
      keySec.appendChild(make(doc, 'h3', 'fde-openlib__section-title', 'Account Secret Key'));
      const statusLine = make(doc, 'div', 'fde-openlib__card-meta');
      statusLine.appendChild(make(doc, 'span', 'fde-openlib__badge' + (key.configured ? ' fde-openlib__badge--ok' : ''), key.configured ? 'Saved' : 'Not saved'));
      if (key.configured && key.storage) statusLine.appendChild(make(doc, 'span', null, 'Stored in ' + key.storage));
      if (key.configured && key.hint) statusLine.appendChild(make(doc, 'span', null, 'Key ' + key.hint));
      keySec.appendChild(statusLine);
      if (key.warning) keySec.appendChild(make(doc, 'p', 'fde-ws__muted', key.warning));

      const keyForm = make(doc, 'form', 'fde-ws__bar');
      const keyInput = make(doc, 'input', 'fde-ws__input');
      keyInput.type = 'password';
      keyInput.autocomplete = 'off';
      keyInput.spellcheck = false;
      keyInput.placeholder = key.configured ? 'Replace with a new key' : 'Paste your account secret key';
      keyInput.setAttribute('aria-label', "Anna's Archive account secret key");

      const verifyWrap = make(doc, 'label', 'fde-openlib__check');
      const verifyBox = make(doc, 'input');
      verifyBox.type = 'checkbox';
      verifyBox.checked = true;
      verifyWrap.appendChild(verifyBox);
      verifyWrap.appendChild(make(doc, 'span', null, 'Verify with mirror'));

      const saveBtn = make(doc, 'button', 'fde-ws__btn fde-ws__btn--primary', 'Save Key');
      saveBtn.type = 'submit';
      keyForm.appendChild(keyInput);
      keyForm.appendChild(verifyWrap);
      keyForm.appendChild(saveBtn);

      keyForm.addEventListener('submit', async (e) => {
        e.preventDefault();
        const raw = keyInput.value.trim();
        keyInput.value = '';
        if (!raw) { setNotice('Paste your account secret key first.'); return; }
        if (typeof a.setKey !== 'function') return;
        saveBtn.disabled = true;
        try {
          const res = await a.setKey(raw, { verify: verifyBox.checked });
          if (res && res.key) keyInfo = res.key;
          if (!res || res.ok === false) setNotice((res && res.message) || 'Key could not be saved.');
          else if (res.verified && res.verified.ok === false) setNotice(res.message || 'Saved, but mirror rejected key.');
          else setNotice(res.verified && res.verified.ok ? 'Key saved and verified.' : 'Key saved.');
        } catch (err) {
          setNotice(err && err.message ? err.message : 'Failed to save key.');
        } finally {
          saveBtn.disabled = false;
          render();
        }
      });
      keySec.appendChild(keyForm);

      const keyActions = make(doc, 'div', 'fde-openlib__card-actions');
      if (typeof a.verifyKey === 'function') {
        keyActions.appendChild(btn(doc, 'Verify Saved Key', 'fde-ws__btn fde-ws__btn--sm', async () => {
          const res = await a.verifyKey();
          setNotice(res && res.ok ? 'Mirror accepted your saved key.' : ((res && res.message) || 'Key verification failed.'));
          void refreshKeyAndSettings();
        }));
      }
      if (key.configured && typeof a.removeKey === 'function') {
        keyActions.appendChild(btn(doc, 'Remove Key', 'fde-ws__btn fde-ws__btn--sm', async () => {
          const res = await a.removeKey();
          keyInfo = (res && res.key) || { configured: false };
          setNotice(res && res.removed ? 'Key removed.' : 'No key was stored.');
          render();
        }));
      }
      keySec.appendChild(keyActions);
      host.appendChild(keySec);

      const storageSec = make(doc, 'section', 'fde-openlib__section');
      storageSec.appendChild(make(doc, 'h3', 'fde-openlib__section-title', 'Mirror & Library Storage'));

      if (mirrorsList.length && typeof a.settings === 'function') {
        const mirrorRow = make(doc, 'div', 'fde-openlib__setting-row');
        mirrorRow.appendChild(make(doc, 'span', null, 'Mirror'));
        mirrorRow.appendChild(selectEl(doc, mirrorsList.map((m) => [m.tld, m.label]), settings.tld || '', 'Select mirror', async (val) => {
          const res = await a.settings({ tld: val });
          if (res && res.ok) {
            settingsInfo = res.settings;
            setNotice('Mirror updated.');
            render();
          }
        }));
        storageSec.appendChild(mirrorRow);
      }

      const dirRow = make(doc, 'div', 'fde-openlib__setting-row');
      dirRow.appendChild(make(doc, 'span', null, 'Library folder'));
      dirRow.appendChild(make(doc, 'code', 'fde-openlib__path', settings.libraryDir || 'Default app library'));
      storageSec.appendChild(dirRow);

      const storeActions = make(doc, 'div', 'fde-openlib__card-actions');
      if (typeof a.chooseLibraryDir === 'function') {
        storeActions.appendChild(btn(doc, 'Choose Folder…', 'fde-ws__btn fde-ws__btn--sm', async () => {
          const res = await a.chooseLibraryDir();
          if (res && res.ok && !res.canceled) {
            settingsInfo = res.settings;
            setNotice('Library folder updated.');
            render();
          }
        }));
      }
      if (typeof a.revealLibrary === 'function') {
        storeActions.appendChild(btn(doc, 'Reveal Library', 'fde-ws__btn fde-ws__btn--sm', () => void a.revealLibrary()));
      }
      if (typeof a.clearCache === 'function') {
        storeActions.appendChild(btn(doc, 'Clear Cache', 'fde-ws__btn fde-ws__btn--sm', async () => {
          const res = await a.clearCache();
          covers.clear();
          setNotice(res && res.ok ? 'Cached searches and covers cleared.' : 'Could not clear cache.');
        }));
      }
      storageSec.appendChild(storeActions);
      host.appendChild(storageSec);
    }

    function render() {
      if (destroyed || !doc) return;
      clear(el);

      const header = make(doc, 'header', 'fde-ws__head');
      const titleBox = make(doc, 'div', 'fde-ws__head-text');
      titleBox.appendChild(make(doc, 'h2', 'fde-ws__title', "OpenlibExtended & Anna's Archive"));
      titleBox.appendChild(make(doc, 'p', 'fde-ws__sub', 'Book discovery, fast downloads, saved books, and mirror settings.'));
      header.appendChild(titleBox);

      const subtabs = make(doc, 'div', 'fde-openlib__subtabs');
      subtabs.setAttribute('role', 'tablist');
      subtabs.setAttribute('aria-label', 'OpenlibExtended sections');
      SUBTABS.forEach((tab) => {
        const active = subtab === tab.id;
        const tBtn = btn(doc, tab.label, 'fde-ws__tab' + (active ? ' is-active' : ''), () => switchSubtab(tab.id), {
          role: 'tab',
          'aria-selected': String(active),
          'data-openlib-tab': tab.id
        });
        subtabs.appendChild(tBtn);
      });
      header.appendChild(subtabs);
      el.appendChild(header);

      const toastEl = make(doc, 'div', 'fde-openlib__toast', notice || '');
      toastEl.setAttribute('role', 'status');
      toastEl.setAttribute('aria-live', 'polite');
      toastEl.hidden = !notice;
      el.appendChild(toastEl);

      const content = make(doc, 'div', 'fde-openlib__body');
      if (subtab === 'saved') renderSavedTab(content);
      else if (subtab === 'downloads') renderDownloadsTab(content);
      else if (subtab === 'settings') renderSettingsTab(content);
      else renderSearchTab(content);
      el.appendChild(content);

      paintProgressNodes();
    }

    const a = annasApi();
    if (a) {
      if (typeof a.onProgress === 'function') {
        unsubs.push(a.onProgress((payload) => {
          if (!payload || !payload.md5) return;
          const prev = progress.get(payload.md5) || {};
          progress.set(payload.md5, Object.assign({}, prev, payload));
          paintProgressNodes();
          if (subtab === 'downloads' && (payload.phase === 'done' || payload.phase === 'error' || payload.phase === 'cancelled')) {
            void loadDownloads();
          }
        }));
      }
      if (typeof a.onChanged === 'function') {
        unsubs.push(a.onChanged(() => {
          void refreshKeyAndSettings();
          if (subtab === 'saved') void loadSaved();
          else if (subtab === 'downloads') void loadDownloads();
        }));
      }
      void refreshKeyAndSettings();
    }

    render();

    return {
      el,
      update(nextView) {
        if (destroyed || !nextView) return;
        view = nextView;
        const incoming = (nextView.query && nextView.query.text) || '';
        if (incoming && incoming !== lastSyncedQuery) {
          lastSyncedQuery = incoming;
          if (!queryText) {
            queryText = incoming;
            render();
          }
        }
      },
      destroy() {
        destroyed = true;
        while (unsubs.length) {
          const off = unsubs.pop();
          if (typeof off === 'function') try { off(); } catch (_) { /* ignore */ }
        }
        clear(el);
      }
    };
  }

  return { createOpenlibPane };
});
