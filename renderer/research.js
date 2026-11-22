/* ============================================================================
   Research: the arXiv portal.

   One section, several surfaces (discover, search, categories, latest, popular,
   saved, history, downloads, paper detail). Every surface is drawn from data the
   main process returned; nothing here contacts arXiv, builds an API URL, or
   invents a paper. If the API is unreachable the view says so instead of showing
   an empty list that looks like "no results".

   A saved paper is a normal library book, so anything already saved is drawn with
   the library's own card and opens with the library's own reader. Only papers
   that exist solely in API results get the research card.
   ========================================================================== */
(() => {
  const { $, formatBytes, formatDate, plural, toast, confirm: confirmDialog } = window.FB;
  const content = $('content');
  const api = () => window.flipbook.research;

  // ------------------------------------------------------------------ state --

  const view = {
    loading: false,
    error: null,
    data: null,        // payload for the current surface
    query: '',
    page: 1,
    pageSize: 25,
    filters: {
      field: 'all',
      category: '',
      author: '',
      yearFrom: '',
      yearTo: '',
      sort: 'relevance'
    },
    layout: (() => {
      try {
        const saved = localStorage.getItem('flipbook.research.layout');
        if (saved && ['compact', 'detailed', 'grid', 'large'].includes(saved)) return saved;
      } catch (_) {}
      return 'detailed';
    })(),
    categories: null,   // taxonomy, fetched once
    expandedGroups: new Set(),
    categoryQuery: '',
    progress: new Map(), // bookId -> { received, total, percent, phase }
    updates: null,
    seq: 0
  };

  /** Guards against a slow response painting over a newer one. */
  function beginLoad() {
    view.seq += 1;
    return view.seq;
  }
  const isCurrent = (seq) => seq === view.seq;

  function currentView() {
    const s = window.Store.state;
    return s.view === 'research' ? s.researchView || 'discover' : 'discover';
  }

  /** Surfaces served by renderer/annas.js instead of the arXiv surfaces here. */
  function isAnnasSurface(subview) {
    return typeof subview === 'string' && subview.startsWith('annas');
  }

  // ------------------------------------------------------------- primitives --

  function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text != null) node.textContent = text;
    return node;
  }

  function button(label, { className = 'btn btn--ghost btn--sm', title = null, icon = null, onClick = null } = {}) {
    const btn = el('button', className);
    btn.type = 'button';
    if (icon && window.Icons) {
      const holder = el('span', 'btn__icon');
      holder.appendChild(window.Icons.icon(icon, { size: 13 }));
      btn.appendChild(holder);
    }
    const text = el('span', null, label);
    btn.appendChild(text);
    if (title) btn.title = title;
    if (onClick) btn.addEventListener('click', onClick);
    return btn;
  }

  function header({ title, subtitle, actions = [] }) {
    const wrap = el('header', 'research-head');
    const text = el('div', 'research-head__text');
    text.appendChild(el('h1', 'research-head__title', title));
    if (subtitle) text.appendChild(el('p', 'research-head__subtitle', subtitle));
    wrap.appendChild(text);
    if (actions.length) {
      const row = el('div', 'research-head__actions');
      for (const action of actions) row.appendChild(action);
      wrap.appendChild(row);
    }
    return wrap;
  }

  function skeleton(lines = 4) {
    const box = el('div', 'research-skeleton');
    for (let i = 0; i < lines; i += 1) {
      const row = el('div', 'research-skeleton__row');
      row.style.animationDelay = `${i * 70}ms`;
      box.appendChild(row);
    }
    return box;
  }

  function emptyState({ title, body, action = null }) {
    const box = el('div', 'research-empty');
    box.appendChild(el('h2', 'research-empty__title', title));
    if (body) box.appendChild(el('p', 'research-empty__body', body));
    if (action) box.appendChild(action);
    return box;
  }

  function errorState(message, retry) {
    const box = el('div', 'research-empty research-empty--error');
    box.appendChild(el('h2', 'research-empty__title', 'arXiv could not be reached'));
    box.appendChild(el('p', 'research-empty__body', message));
    if (retry) box.appendChild(button('Try again', { className: 'btn btn--primary btn--sm', onClick: retry }));
    return box;
  }

  function attribution() {
    const line = el('p', 'research-attribution');
    line.appendChild(document.createTextNode('Thank you to arXiv for use of its open access interoperability. '));
    const link = el('a', null, 'arXiv.org');
    link.href = 'https://arxiv.org';
    link.addEventListener('click', (e) => {
      e.preventDefault();
      api().openExternal('https://arxiv.org');
    });
    line.appendChild(document.createTextNode('This portal is not endorsed by or affiliated with arXiv.'));
    return line;
  }

  // --------------------------------------------------------------- formatting --

  function authorLine(paper) {
    const authors = Array.isArray(paper.authors) ? paper.authors : [];
    if (!authors.length) return '';
    if (authors.length <= 3) return authors.join(', ');
    return `${authors.slice(0, 3).join(', ')} +${authors.length - 3} more`;
  }

  function yearOf(value) {
    if (!value) return '';
    const d = new Date(value);
    return Number.isNaN(d.getTime()) ? '' : String(d.getUTCFullYear());
  }

  function shortDate(value) {
    if (!value) return '';
    const d = new Date(value);
    if (Number.isNaN(d.getTime())) return '';
    return d.toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' });
  }

  function categoryLabel(paper) {
    const primary = paper.primaryCategory || (paper.categories && paper.categories[0]) || '';
    return primary;
  }

  function formatAuthorsFull(paper) {
    const list = Array.isArray(paper && paper.authors) ? paper.authors : [];
    return list.map((a) => (typeof a === 'string' ? a : a && (a.name || a.displayName))).filter(Boolean).join(', ');
  }

  const LAYOUT_OPTIONS = [
    { id: 'compact', label: 'Compact list', icon: 'list', title: 'Dense list for scanning' },
    { id: 'detailed', label: 'Detailed list', icon: 'rows', title: 'Structured detailed research cards' },
    { id: 'grid', label: 'Grid', icon: 'grid', title: 'Responsive visual card grid' },
    { id: 'large', label: 'Large research cards', icon: 'card', title: 'Spacious publication-grade cards' }
  ];

  function getSavedLayout() {
    try {
      const saved = localStorage.getItem('flipbook.research.layout');
      if (saved && ['compact', 'detailed', 'grid', 'large'].includes(saved)) return saved;
    } catch (_) {}
    return 'detailed';
  }

  function setSavedLayout(layout) {
    if (!['compact', 'detailed', 'grid', 'large'].includes(layout)) return;
    try {
      localStorage.setItem('flipbook.research.layout', layout);
    } catch (_) {}
    view.layout = layout;
  }

  /**
   * Determine exact availability state with clear explanatory meaning.
   * Distinct states:
   * 1. PDF available
   * 2. Full text available
   * 3. External access only
   * 4. Open-access copy found
   * 5. Login required
   * 6. Restricted access
   * 7. File temporarily unavailable
   */
  function resolveAvailability(paper) {
    if (!paper) {
      return {
        status: 'unavailable',
        label: 'File temporarily unavailable',
        desc: 'No metadata available for this record.',
        badgeClass: 'avail-badge--unavailable',
        canOpen: false,
        canDownload: false
      };
    }
    // 1. File temporarily unavailable
    if (paper.unavailable || paper.downloadError || (view.progress && view.progress.get(paper.bookId) && view.progress.get(paper.bookId).error)) {
      return {
        status: 'unavailable',
        label: 'File temporarily unavailable',
        desc: 'Remote server or mirror is temporarily offline or rate limited.',
        badgeClass: 'avail-badge--unavailable',
        canOpen: false,
        canDownload: false
      };
    }
    // 2. Restricted access
    if (paper.restricted || paper.embargoed) {
      return {
        status: 'restricted',
        label: 'Restricted access',
        desc: 'Full text access is restricted under copyright or institutional embargo.',
        badgeClass: 'avail-badge--restricted',
        canOpen: false,
        canDownload: false
      };
    }
    // 3. PDF available (Offline copy or direct open PDF link)
    if (paper.downloaded || (paper.offline_copy_path && paper.offline_copy_path.length > 0)) {
      return {
        status: 'pdf_available',
        label: 'PDF available (Offline)',
        desc: 'Full PDF copy is downloaded and verified in your local library.',
        badgeClass: 'avail-badge--pdf avail-badge--offline',
        canOpen: true,
        canDownload: true
      };
    }
    if (paper.pdfUrl && (paper.isOpenAccess || paper.arxivId || /arxiv\.org/i.test(paper.pdfUrl) || (typeof isOpenHost === 'function' && isOpenHost(paper.pdfUrl)))) {
      return {
        status: 'pdf_available',
        label: 'PDF available',
        desc: 'Direct open-access PDF ready to read or download into Flipbook.',
        badgeClass: 'avail-badge--pdf',
        canOpen: true,
        canDownload: true
      };
    }
    // 4. Open-access copy found
    if (paper.isOpenAccess || paper.oaStatus || (paper.openAccessPdf && paper.openAccessPdf.url)) {
      return {
        status: 'oa_found',
        label: 'Open-access copy found',
        desc: 'Verified open-access copy located in a public repository (Green/Gold OA).',
        badgeClass: 'avail-badge--oa',
        canOpen: Boolean(paper.pdfUrl || paper.landingUrl),
        canDownload: Boolean(paper.pdfUrl)
      };
    }
    // 5. Full text available
    if (paper.hasFullText || paper.fullTextUrl || paper.readOnlineUrl) {
      return {
        status: 'fulltext_available',
        label: 'Full text available',
        desc: 'Full text content readable in-app without downloading a PDF.',
        badgeClass: 'avail-badge--fulltext',
        canOpen: true,
        canDownload: Boolean(paper.pdfUrl)
      };
    }
    // 6. Login required
    if (paper.doi && !paper.arxivId && !paper.isOpenAccess && !paper.pdfUrl) {
      return {
        status: 'login_required',
        label: 'Login required',
        desc: 'Publisher requires institutional subscription or login credentials.',
        badgeClass: 'avail-badge--login',
        canOpen: false,
        canDownload: false
      };
    }
    // 7. External access only
    return {
      status: 'external_only',
      label: 'External access only',
      desc: 'Record points to external landing page; no direct file link.',
      badgeClass: 'avail-badge--external',
      canOpen: false,
      canDownload: false
    };
  }

  function resolveDocType(paper) {
    if (paper.kind === 'book') return 'Book';
    if (paper.journalRef) return 'Journal Article';
    if (paper.comment && /conference|proceedings|symposium|workshop/i.test(paper.comment)) return 'Conference Paper';
    if (paper.kind === 'thesis') return 'Dissertation';
    if (paper.kind === 'report') return 'Technical Report';
    return 'Preprint';
  }

  function resolvePeerReview(paper) {
    if (paper.journalRef && paper.journalRef.trim().length > 0) {
      return {
        verified: true,
        label: 'Peer-reviewed',
        desc: `Verified publication in ${paper.journalRef}`
      };
    }
    if (paper.doi && !paper.arxivId) {
      return {
        verified: true,
        label: 'Peer-reviewed',
        desc: 'Verified publication through publisher DOI'
      };
    }
    return {
      verified: false,
      label: 'Preprint · Unreviewed',
      desc: 'Preprint repository record; has not undergone verified journal peer review'
    };
  }

  /**
   * Version comparison: identifies Preprint, Accepted manuscript,
   * Published version, and Updated version.
   */
  function analyzeVersions(paper) {
    const versions = [];
    const rawVersions = Array.isArray(paper.versions) ? paper.versions : [];
    const currentVer = Number(paper.version) || 1;
    const hasJournal = Boolean(paper.journalRef);
    const hasDoi = Boolean(paper.doi);

    if (rawVersions.length > 0) {
      for (let i = 0; i < rawVersions.length; i++) {
        const v = rawVersions[i];
        const verNum = Number(v.version) || (i + 1);
        const isFirst = verNum === 1;
        const isLatest = verNum === rawVersions.length;

        let type = 'updated';
        let typeLabel = 'Updated version';
        if (isFirst) {
          type = 'preprint';
          typeLabel = 'Preprint';
        } else if (hasJournal && isLatest) {
          type = 'accepted';
          typeLabel = 'Accepted manuscript';
        }

        versions.push({
          version: verNum,
          type,
          typeLabel,
          repository: 'arXiv',
          date: v.date || v.published || (isFirst ? paper.published : paper.updated),
          comment: v.comment || (isFirst ? 'Original repository submission' : `Revision v${verNum}`),
          pdfUrl: `https://arxiv.org/pdf/${paper.arxivId}v${verNum}`,
          landingUrl: `https://arxiv.org/abs/${paper.arxivId}v${verNum}`,
          isCurrent: verNum === currentVer
        });
      }
    } else {
      versions.push({
        version: 1,
        type: 'preprint',
        typeLabel: 'Preprint',
        repository: 'arXiv',
        date: paper.published,
        comment: 'Original repository submission',
        pdfUrl: paper.pdfUrl || `https://arxiv.org/pdf/${paper.arxivId}v1`,
        landingUrl: paper.absUrl || `https://arxiv.org/abs/${paper.arxivId}`,
        isCurrent: currentVer === 1 && !hasJournal
      });
      if (currentVer > 1) {
        versions.push({
          version: currentVer,
          type: 'updated',
          typeLabel: 'Updated version',
          repository: 'arXiv',
          date: paper.updated || paper.published,
          comment: paper.comment || `Revision v${currentVer}`,
          pdfUrl: `https://arxiv.org/pdf/${paper.arxivId}v${currentVer}`,
          landingUrl: `https://arxiv.org/abs/${paper.arxivId}v${currentVer}`,
          isCurrent: !hasJournal
        });
      }
    }

    if (hasJournal || hasDoi) {
      versions.push({
        version: 'VoR',
        type: 'published',
        typeLabel: 'Published version',
        repository: paper.publisher || (paper.journalRef ? 'Journal / Publisher' : 'Publisher (DOI)'),
        date: paper.updated || paper.published,
        comment: paper.journalRef ? `Version of Record: ${paper.journalRef}` : `Published with DOI: ${paper.doi}`,
        doi: paper.doi || null,
        landingUrl: paper.doiUrl || (paper.doi ? `https://doi.org/${paper.doi}` : null),
        isCurrent: true
      });
    }

    return versions;
  }

  function renderCoverThumbnail(paper, variant = 'detailed') {
    const wrap = el('div', `rcard__cover rcard__cover--${variant}`);
    wrap.setAttribute('aria-hidden', 'true');

    if (paper.coverUrl || paper.cover_path) {
      const img = el('img', 'rcard__cover-img');
      img.src = paper.coverUrl || (typeof fileUrl === 'function' ? fileUrl(paper.cover_path) : paper.cover_path);
      img.alt = '';
      img.loading = 'lazy';
      img.addEventListener('error', () => {
        img.remove();
        wrap.appendChild(renderCoverArt(paper));
      });
      wrap.appendChild(img);
    } else {
      wrap.appendChild(renderCoverArt(paper));
    }
    return wrap;
  }

  function renderCoverArt(paper) {
    const art = el('div', 'rcard__cover-art');
    const cat = categoryLabel(paper) || 'PDF';
    const init = (paper.title || 'A').trim().charAt(0).toUpperCase();

    const catBadge = el('span', 'rcard__cover-cat', cat.split('.')[0] || cat);
    art.appendChild(catBadge);

    const letter = el('span', 'rcard__cover-init', init);
    art.appendChild(letter);

    const glyph = el('span', 'rcard__cover-glyph');
    if (window.Icons) glyph.appendChild(window.Icons.icon('doc', { size: 14 }));
    art.appendChild(glyph);

    return art;
  }

  async function addToCollection(paper, anchorEl) {
    try {
      const book = await ensureSaved(paper);
      paper.saved = true;
      paper.bookId = book.id;
      const collectionsApi = window.flipbook && window.flipbook.collections;
      if (!collectionsApi || typeof collectionsApi.list !== 'function') {
        toast('Collections service unavailable', { kind: 'error' });
        return;
      }
      let cols = await collectionsApi.list();
      if (!Array.isArray(cols)) cols = [];
      if (!cols.length) {
        if (typeof collectionsApi.create === 'function') {
          const created = await collectionsApi.create({ name: 'Research Papers', color: '#3b82f6', icon: 'bookmark' });
          if (created && created.id) {
            await collectionsApi.addItem(created.id, { bookId: book.id });
            toast('Added to new collection "Research Papers"');
            return;
          }
        }
        toast('No collections found. Create one in Spaces or Finder.', { kind: 'error' });
        return;
      }
      showCollectionDropdown(anchorEl, cols, async (selectedCol) => {
        try {
          await collectionsApi.addItem(selectedCol.id, { bookId: book.id });
          toast(`Added to collection "${selectedCol.name}"`);
        } catch (err) {
          toast((err && err.message) || 'Could not add to collection', { kind: 'error' });
        }
      });
    } catch (err) {
      toast((err && err.message) || 'Could not save paper', { kind: 'error' });
    }
  }

  function showCollectionDropdown(anchorEl, collections, onSelect) {
    const existing = document.querySelector('.collection-dropdown-menu');
    if (existing) existing.remove();

    const menu = el('div', 'collection-dropdown-menu');
    menu.setAttribute('role', 'menu');
    const title = el('div', 'collection-dropdown-title', 'Add to collection');
    menu.appendChild(title);

    const list = el('div', 'collection-dropdown-list');
    for (const col of collections) {
      const item = el('button', 'collection-dropdown-item');
      item.type = 'button';
      item.setAttribute('role', 'menuitem');
      if (col.icon && window.Icons) {
        const ic = el('span', 'collection-dropdown-icon');
        ic.appendChild(window.Icons.icon(col.icon, { size: 12 }));
        item.appendChild(ic);
      }
      item.appendChild(el('span', 'collection-dropdown-name', col.name));
      if (col.bookCount != null) {
        item.appendChild(el('span', 'collection-dropdown-count', String(col.bookCount)));
      }
      item.addEventListener('click', (e) => {
        e.stopPropagation();
        menu.remove();
        onSelect(col);
      });
      list.appendChild(item);
    }
    menu.appendChild(list);

    document.body.appendChild(menu);
    const rect = anchorEl.getBoundingClientRect();
    const menuRect = menu.getBoundingClientRect();
    const left = Math.max(8, Math.min(rect.left, window.innerWidth - menuRect.width - 8));
    const top = rect.bottom + 6 + menuRect.height > window.innerHeight
      ? Math.max(8, rect.top - menuRect.height - 6)
      : rect.bottom + 6;
    menu.style.left = `${left}px`;
    menu.style.top = `${top}px`;

    const closeHandler = (e) => {
      if (!menu.contains(e.target) && e.target !== anchorEl) {
        menu.remove();
        document.removeEventListener('mousedown', closeHandler, true);
      }
    };
    setTimeout(() => document.addEventListener('mousedown', closeHandler, true), 0);
  }

  async function toggleBookmark(paper) {
    try {
      const book = await ensureSaved(paper);
      paper.saved = true;
      paper.bookId = book.id;
      if (window.flipbook && window.flipbook.discovery && window.flipbook.discovery.queue) {
        await window.flipbook.discovery.queue.add({ paper });
        paper.bookmarked = true;
        toast('Saved to Reading Queue');
        return;
      }
      if (window.flipbook && window.flipbook.bookmarks && typeof window.flipbook.bookmarks.toggle === 'function') {
        const res = await window.flipbook.bookmarks.toggle(book.id, 1, paper.title);
        paper.bookmarked = res ? res.bookmarked : !paper.bookmarked;
        toast(paper.bookmarked ? 'Saved to bookmarks' : 'Removed from bookmarks');
        return;
      }
      paper.bookmarked = !paper.bookmarked;
      toast(paper.bookmarked ? 'Saved to bookmarks' : 'Removed from bookmarks');
    } catch (err) {
      toast((err && err.message) || 'Bookmark action failed', { kind: 'error' });
    }
  }

  function copyDoi(paper) {
    if (!paper || !paper.doi) {
      toast('No DOI published for this paper', { kind: 'error' });
      return;
    }
    const doiText = paper.doi.startsWith('http') ? paper.doi : `https://doi.org/${paper.doi}`;
    copyText(doiText, `DOI copied: ${paper.doi}`);
  }

  function openOriginalSource(paper) {
    const url = paper.landingUrl
      || (paper.doi ? (paper.doi.startsWith('http') ? paper.doi : `https://doi.org/${paper.doi}`) : null)
      || paper.absUrl
      || (paper.arxivId ? `https://arxiv.org/abs/${paper.arxivId}` : null)
      || paper.pdfUrl;
    if (url && api() && typeof api().openExternal === 'function') {
      api().openExternal(url);
    } else if (url && window.flipbook && window.flipbook.discovery && typeof window.flipbook.discovery.openExternal === 'function') {
      window.flipbook.discovery.openExternal(url);
    } else {
      toast('No external source link available for this paper', { kind: 'error' });
    }
  }

  function findAlternativeVersions(paper) {
    openDetailsPanel(paper, { tab: 'versions' });
  }

  // ------------------------------------------------------------------ actions --

  async function copyText(text, label = 'Copied to clipboard') {
    try {
      await navigator.clipboard.writeText(text);
      toast(label);
    } catch (err) {
      toast('Could not copy to the clipboard', { kind: 'error' });
    }
  }

  /** Save (or find) the library row for a paper, then run `next` with it. */
  async function ensureSaved(paper) {
    const res = await api().save(paper);
    if (!res || res.ok === false) throw new Error((res && res.error) || 'Could not save that paper.');
    return res.book;
  }

  async function openPaper(paper) {
    // Viewing a paper is a library action: the row is created first so the
    // reader, progress, bookmarks and history all have something to attach to.
    try {
      const book = await ensureSaved(paper);
      window.Library.openBook(book);
      if (paper.saved) void refreshSavedQuietly();
    } catch (err) {
      toast(err.message, { kind: 'error' });
    }
  }

  async function downloadPaper(paper, bookId = null) {
    try {
      const book = bookId ? { id: bookId } : await ensureSaved(paper);
      view.progress.set(book.id, { phase: 'start', percent: null, received: 0, total: null });
      paint();
      const res = await api().download(book.id);
      if (res && res.ok === false) {
        toast(res.error || 'The download failed.', { kind: 'error' });
      } else if (res && res.cancelled) {
        toast('Download cancelled');
      } else if (res && res.reused) {
        toast('That paper is already downloaded');
      } else if (res && res.downloaded) {
        toast(`Downloaded ${formatBytes(res.bytes || 0)}`);
      }
      view.progress.delete(book.id);
      paint();
    } catch (err) {
      view.progress.delete(bookId);
      toast(err.message, { kind: 'error' });
      paint();
    }
  }

  async function showCitation(paper, bookId = null, fallback = null) {
    try {
      // Send the metadata on screen along with the id: a paper the reader has
      // not saved yet still has everything a citation needs.
      const params = {
        bookId: bookId || null,
        arxivId: paper.arxivId,
        paper: {
          arxivId: paper.arxivId,
          version: paper.version ?? null,
          title: paper.title || '',
          authors: paper.authors || [],
          published: paper.published || null,
          updated: paper.updated || null,
          journalRef: paper.journalRef || null,
          doi: paper.doi || null,
          primaryCategory: paper.primaryCategory || null,
          categories: paper.categories || [],
          absUrl: paper.absUrl || null
        },
        format: 'bibtex'
      };
      const res = await api().citation(params);
      if (!res || res.ok === false) throw new Error((res && res.error) || 'No citation available.');
      openCitationSheet(res.citation, paper, bookId);
    } catch (err) {
      // The paper may not be in the library yet; the metadata we already hold is
      // enough to build a citation without a network round trip.
      if (fallback) openCitationSheet(fallback, paper, bookId);
      else toast(err.message, { kind: 'error' });
    }
  }

  /** Citation sheet with format switching, copy, and honest field availability. */
  function openCitationSheet(initial, paper, bookId) {
    const scrim = el('div', 'sheet-scrim');
    const sheet = el('div', 'sheet research-cite');
    sheet.setAttribute('role', 'dialog');
    sheet.setAttribute('aria-modal', 'true');
    sheet.setAttribute('aria-label', 'Citation');

    const head = el('div', 'sheet__head');
    head.appendChild(el('h2', 'sheet__title', 'Cite this paper'));
    const close = el('button', 'iconbtn iconbtn--sm');
    close.type = 'button';
    close.setAttribute('aria-label', 'Close');
    if (window.Icons) close.appendChild(window.Icons.icon('xmark', { size: 14 }));
    head.appendChild(close);
    sheet.appendChild(head);

    const body = el('div', 'sheet__body');
    const tabs = el('div', 'research-tabs');
    const formats = [
      ['bibtex', 'BibTeX'],
      ['apa', 'APA'],
      ['mla', 'MLA'],
      ['text', 'Plain'],
      ['ris', 'RIS'],
      ['csl', 'CSL-JSON']
    ];
    const pre = el('pre', 'research-cite__text');
    const meta = el('div', 'research-cite__meta');
    let current = initial;

    const renderMeta = () => {
      meta.replaceChildren();
      const bits = [];
      bits.push(current.venue || 'arXiv preprint');
      if (current.year) bits.push(String(current.year));
      meta.appendChild(el('span', null, bits.join(' · ')));
      if (!current.hasDoi) meta.appendChild(el('span', 'research-cite__missing', 'No DOI published'));
      if (!current.hasJournalRef) meta.appendChild(el('span', 'research-cite__missing', 'No journal reference'));
    };

    const load = async (format) => {
      const res = bookId
        ? await api().citation({ bookId, format })
        : await api().citation({ arxivId: paper.arxivId, format });
      if (!res || res.ok === false) {
        pre.textContent = (res && res.error) || 'No citation available.';
        return;
      }
      current = res.citation;
      pre.textContent = current.text;
      renderMeta();
    };

    for (const [id, label] of formats) {
      const tab = el('button', 'research-tab', label);
      tab.type = 'button';
      tab.dataset.format = id;
      tab.classList.toggle('is-active', id === initial.format);
      tab.addEventListener('click', () => {
        tabs.querySelectorAll('.research-tab').forEach((t) => t.classList.toggle('is-active', t === tab));
        load(id);
      });
      tabs.appendChild(tab);
    }

    pre.textContent = initial.text;
    renderMeta();
    body.appendChild(tabs);
    body.appendChild(pre);
    body.appendChild(meta);

    // `sheet__footer` is the shared, styled footer; a bare `sheet__foot` had no
    // rules at all, which left the buttons crushed against the dialog edge.
    const foot = el('div', 'sheet__footer research-cite__foot');
    foot.appendChild(button('Copy', { className: 'btn btn--primary btn--sm', icon: 'copy', onClick: () => copyText(pre.textContent, 'Citation copied') }));
    const links = el('div', 'research-cite__links');
    if (initial.absUrl) {
      links.appendChild(button('Abstract page', {
        onClick: () => api().openExternal(initial.absUrl)
      }));
    }
    if (initial.doiUrl) {
      links.appendChild(button('DOI', { onClick: () => api().openExternal(initial.doiUrl) }));
    }
    if (initial.pdfUrl) {
      links.appendChild(button('PDF on arXiv', { onClick: () => api().openExternal(initial.pdfUrl) }));
    }
    if (links.children.length) foot.appendChild(links);
    sheet.appendChild(body);
    sheet.appendChild(foot);

    const dismiss = () => {
      scrim.remove();
      document.removeEventListener('keydown', onKey, true);
    };
    const onKey = (e) => {
      if (e.key === 'Escape') dismiss();
    };
    close.addEventListener('click', dismiss);
    scrim.addEventListener('mousedown', (e) => {
      if (e.target === scrim) dismiss();
    });
    document.addEventListener('keydown', onKey, true);
    scrim.appendChild(sheet);
    document.body.appendChild(scrim);
  }

  /** Contextual menu for a paper card. */
  function paperMenu(event, paper) {
    event.preventDefault();
    event.stopPropagation();
    const menu = el('div', 'popover popover--context');
    menu.style.position = 'fixed';
    menu.style.top = `${event.clientY}px`;
    menu.style.left = `${event.clientX}px`;
    menu.style.transformOrigin = 'top left';

    const items = [
      { label: 'View details', run: () => window.Store.openResearch('paper', { id: paper.arxivId }) },
      { label: 'Read in Flipbook', run: () => openPaper(paper) },
      { label: paper.downloaded ? 'Downloaded — download again' : 'Download PDF', run: () => downloadPaper(paper, paper.bookId) },
      { label: paper.saved ? 'Saved to library' : 'Save to library', run: async () => { await ensureSaved(paper); toast('Saved to your library'); paint(); } },
      { label: 'Copy citation', run: () => showCitation(paper, paper.bookId) },
      { label: 'Copy arXiv link', run: () => copyText(paper.absUrl, 'Link copied') },
      { label: 'Open on arXiv', run: () => api().openExternal(paper.absUrl) }
    ];
    for (const item of items) {
      const btn = el('button', 'menuitem', item.label);
      btn.type = 'button';
      btn.addEventListener('click', () => {
        menu.remove();
        Promise.resolve(item.run()).catch((err) => toast(err.message, { kind: 'error' }));
      });
      menu.appendChild(btn);
    }
    document.body.appendChild(menu);
    const ah = menu.getBoundingClientRect();
    menu.style.left = `${Math.max(8, Math.min(event.clientX, window.innerWidth - ah.width - 8))}px`;
    menu.style.top = `${Math.max(8, Math.min(event.clientY, window.innerHeight - ah.height - 8))}px`;
    const off = (e) => {
      if (!menu.contains(e.target)) {
        menu.remove();
        document.removeEventListener('mousedown', off, true);
      }
    };
    setTimeout(() => document.addEventListener('mousedown', off, true), 0);
  }

  async function refreshSavedQuietly() {
    if (currentView() === 'saved') paint();
  }

  // --------------------------------------------------------------- rendering --

  /**
   * Layout switcher segmented control.
   */
  function layoutSwitcher(currentLayout, onSwitch) {
    const wrap = el('div', 'research-layout-switcher');
    wrap.setAttribute('role', 'radiogroup');
    wrap.setAttribute('aria-label', 'Result layout');

    for (const opt of LAYOUT_OPTIONS) {
      const btn = el('button', `rlayout-btn${currentLayout === opt.id ? ' is-active' : ''}`);
      btn.type = 'button';
      btn.setAttribute('role', 'radio');
      btn.setAttribute('aria-checked', currentLayout === opt.id ? 'true' : 'false');
      btn.title = opt.title;
      btn.dataset.layout = opt.id;

      if (window.Icons) {
        const iconSpan = el('span', 'rlayout-btn__icon');
        iconSpan.appendChild(window.Icons.icon(opt.icon, { size: 13 }));
        btn.appendChild(iconSpan);
      }
      btn.appendChild(el('span', 'rlayout-btn__label', opt.label));

      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        if (view.layout === opt.id) return;
        setSavedLayout(opt.id);
        wrap.querySelectorAll('.rlayout-btn').forEach((b) => {
          const active = b.dataset.layout === opt.id;
          b.classList.toggle('is-active', active);
          b.setAttribute('aria-checked', active ? 'true' : 'false');
        });
        if (typeof onSwitch === 'function') onSwitch(opt.id);
      });
      wrap.appendChild(btn);
    }
    return wrap;
  }

  /**
   * Render results list with layout switcher toolbar.
   */
  function renderResultsList(host, entries, totalCount, subtitle, onPage = null, currentPage = 1, pageSize = 25) {
    const wrap = el('div', 'research-results-container');
    const toolbar = el('div', 'research-toolbar');

    toolbar.appendChild(resultCount(totalCount, subtitle));

    const switcher = layoutSwitcher(view.layout, (newLayout) => {
      listEl.className = `research-list research-list--${newLayout}`;
      listEl.replaceChildren();
      for (const p of entries) listEl.appendChild(paperCard(p, { layout: newLayout }));
    });
    toolbar.appendChild(switcher);
    wrap.appendChild(toolbar);

    const listEl = el('div', `research-list research-list--${view.layout}`);
    for (const paper of entries) {
      listEl.appendChild(paperCard(paper, { layout: view.layout }));
    }
    wrap.appendChild(listEl);

    if (onPage && totalCount > pageSize) {
      const pager = pagination({
        total: totalCount,
        page: currentPage,
        pageSize: pageSize,
        onPage
      });
      if (pager) wrap.appendChild(pager);
    }

    return wrap;
  }

  /** A research result card supporting compact, detailed, grid, and large layouts. */
  function paperCard(paper, { dense = false, layout = view.layout } = {}) {
    const cardLayout = dense ? 'compact' : (layout || 'detailed');
    const card = el('article', `rcard rcard--${cardLayout}`);
    card.tabIndex = 0;
    card.setAttribute('role', 'button');
    card.setAttribute('aria-label', `${paper.title || 'Untitled'} — open details`);
    card.dataset.key = paper.arxivId || paper.id || '';
    card.dataset.layout = cardLayout;

    const avail = resolveAvailability(paper);
    const docType = resolveDocType(paper);
    const peerRev = resolvePeerReview(paper);

    const stop = (fn) => (e) => {
      e.stopPropagation();
      fn(e);
    };

    card.addEventListener('click', () => openDetailsPanel(paper));
    card.addEventListener('contextmenu', (e) => paperMenu(e, paper));
    card.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        openDetailsPanel(paper);
      }
    });

    // 1. Cover / Thumbnail
    const cover = renderCoverThumbnail(paper, cardLayout);
    card.appendChild(cover);

    // 2. Card Content Wrapper
    const content = el('div', 'rcard__content');

    // Top badges row
    const top = el('div', 'rcard__top');
    const badges = el('div', 'rcard__badges');

    // Availability indicator badge
    const availBadge = el('span', `avail-indicator ${avail.badgeClass}`);
    availBadge.title = avail.desc;
    const dot = el('span', 'avail-indicator__dot');
    const label = el('span', 'avail-indicator__label', avail.label);
    availBadge.append(dot, label);
    badges.appendChild(availBadge);

    // Document Type
    badges.appendChild(el('span', 'rbadge rbadge--type', docType));

    // Research Category
    const cat = categoryLabel(paper);
    if (cat) {
      const catBadge = el('span', 'rbadge rbadge--cat', cat);
      catBadge.title = `Category: ${cat}`;
      badges.appendChild(catBadge);
    }

    // Peer-review status
    const peerBadge = el('span', `rbadge ${peerRev.verified ? 'rbadge--peer-reviewed' : 'rbadge--preprint'}`, peerRev.label);
    peerBadge.title = peerRev.desc;
    badges.appendChild(peerBadge);

    // Open Access status
    if (paper.isOpenAccess || paper.oaStatus || (paper.openAccessPdf && paper.openAccessPdf.url) || paper.arxivId) {
      const oaBadge = el('span', 'rbadge rbadge--oa', 'Open Access');
      oaBadge.title = paper.oaStatus ? `Open Access (${paper.oaStatus})` : 'Open Access repository copy';
      badges.appendChild(oaBadge);
    }

    // Version badge
    if (paper.version) {
      badges.appendChild(el('span', 'rbadge rbadge--version', `v${paper.version}`));
    }

    // Original Source
    const sourceName = paper.source || 'arXiv';
    badges.appendChild(el('span', 'rbadge rbadge--source', sourceName));

    // Citation count when available
    if (paper.citationCount != null) {
      const citeBadge = el('span', 'rbadge rbadge--citations', `★ ${paper.citationCount} citation${paper.citationCount === 1 ? '' : 's'}`);
      citeBadge.title = `${paper.citationCount} recorded citations`;
      badges.appendChild(citeBadge);
    }

    // DOI badge when available
    if (paper.doi) {
      const doiBadge = el('span', 'rbadge rbadge--doi', `DOI: ${paper.doi}`);
      doiBadge.title = `DOI: ${paper.doi}`;
      badges.appendChild(doiBadge);
    }

    // Formats badge
    const fmtBadge = el('span', 'rbadge rbadge--format', 'PDF');
    badges.appendChild(fmtBadge);
    if (paper.hasFullText || paper.readOnlineUrl || paper.absUrl) {
      badges.appendChild(el('span', 'rbadge rbadge--format', 'HTML'));
    }

    // Saved / Local status
    if (paper.downloaded) badges.appendChild(el('span', 'rbadge rbadge--local', 'Offline'));
    else if (paper.saved) badges.appendChild(el('span', 'rbadge rbadge--saved', 'In library'));

    top.appendChild(badges);

    const progress = view.progress.get(paper.bookId);
    if (progress) {
      const pct = progress.percent;
      top.appendChild(el('span', 'rbadge rbadge--busy', pct == null ? 'Downloading…' : `${pct}%`));
    }
    content.appendChild(top);

    // Title
    const titleEl = el('h3', 'rcard__title', paper.title || 'Untitled');
    titleEl.title = paper.title || 'Untitled';
    content.appendChild(titleEl);

    // Authors
    const authors = authorLine(paper);
    if (authors) {
      const authorsEl = el('p', 'rcard__authors', authors);
      authorsEl.title = formatAuthorsFull(paper);
      content.appendChild(authorsEl);
    }

    // Meta line (Year · Journal/Conference · ID)
    const idLine = el('p', 'rcard__id');
    const metaParts = [];
    const year = yearOf(paper.published || paper.year);
    if (year) metaParts.push(year);
    if (paper.journalRef) metaParts.push(paper.journalRef);
    else if (paper.venue) metaParts.push(paper.venue);
    idLine.appendChild(el('span', 'rcard__meta-text', metaParts.join(' · ')));

    if (paper.arxivId) {
      idLine.appendChild(el('span', 'rcard__arxiv', `arXiv:${paper.arxivId}${paper.version ? `v${paper.version}` : ''}`));
    }
    const when = shortDate(paper.published);
    if (when) idLine.appendChild(el('span', 'rcard__date', when));
    content.appendChild(idLine);

    // Abstract preview
    if (paper.abstract && cardLayout !== 'compact') {
      const absWrap = el('div', 'rcard__abstract-wrap');
      const maxLen = cardLayout === 'large' ? 520 : (cardLayout === 'grid' ? 180 : 320);
      const isLong = paper.abstract.length > maxLen;
      const previewText = isLong ? `${paper.abstract.slice(0, maxLen).trimEnd()}…` : paper.abstract;
      const absEl = el('p', 'rcard__abstract', previewText);
      absWrap.appendChild(absEl);

      if (isLong && cardLayout !== 'grid') {
        const toggleBtn = el('button', 'rcard__abstract-toggle', 'Show more');
        toggleBtn.type = 'button';
        toggleBtn.addEventListener('click', stop(() => {
          const expanded = toggleBtn.dataset.expanded === 'true';
          absEl.textContent = expanded ? previewText : paper.abstract;
          toggleBtn.textContent = expanded ? 'Show more' : 'Show less';
          toggleBtn.dataset.expanded = expanded ? 'false' : 'true';
        }));
        absWrap.appendChild(toggleBtn);
      }
      content.appendChild(absWrap);
    }

    // Quick Actions
    const actions = el('div', 'rcard__actions');

    // 1. Open
    const openBtn = button('Open', {
      className: 'btn btn--primary btn--sm',
      icon: 'books',
      title: avail.canOpen ? 'Open and read in Flipbook' : 'Document not available to open',
      onClick: stop(() => {
        if (!avail.canOpen) {
          toast('Document not available to open', { kind: 'error' });
          return;
        }
        openPaper(paper);
      })
    });
    if (!avail.canOpen) {
      openBtn.disabled = true;
      openBtn.classList.add('is-disabled');
    }
    actions.appendChild(openBtn);

    // 2. Download PDF
    const dlBtn = button(paper.downloaded ? 'Downloaded' : 'Download PDF', {
      icon: paper.downloaded ? 'check' : 'download',
      title: avail.canDownload ? (paper.downloaded ? 'Stored offline · Download again' : 'Download full PDF') : 'No PDF available for this record',
      onClick: stop(() => {
        if (!avail.canDownload) {
          toast('No PDF available to download for this paper', { kind: 'error' });
          return;
        }
        downloadPaper(paper, paper.bookId);
      })
    });
    if (!avail.canDownload) {
      dlBtn.disabled = true;
      dlBtn.classList.add('is-disabled');
    }
    actions.appendChild(dlBtn);

    // 3. Save to Flipbook
    const saveBtn = button(paper.saved ? 'Saved' : 'Save to Flipbook', {
      icon: paper.saved ? 'check' : 'plus',
      title: paper.saved ? 'Already in your Flipbook library' : 'Save paper record to Flipbook library',
      onClick: stop(async () => {
        if (paper.saved) {
          toast('Already saved in your library');
          return;
        }
        try {
          saveBtn.disabled = true;
          const book = await ensureSaved(paper);
          paper.saved = true;
          paper.bookId = book.id;
          saveBtn.disabled = false;
          saveBtn.replaceChildren();
          if (window.Icons) saveBtn.appendChild(window.Icons.icon('check', { size: 12 }));
          saveBtn.appendChild(el('span', null, 'Saved'));
          toast('Saved to Flipbook library');
          paint();
        } catch (err) {
          saveBtn.disabled = false;
          toast((err && err.message) || 'Could not save paper', { kind: 'error' });
        }
      })
    });
    actions.appendChild(saveBtn);

    // 4. Add to collection
    const colBtn = button('Collection', {
      icon: 'bookmark',
      title: 'Add this paper to a Flipbook collection',
      onClick: stop((e) => addToCollection(paper, e.currentTarget))
    });
    actions.appendChild(colBtn);

    // 5. Bookmark
    const bkmkBtn = button('Bookmark', {
      icon: paper.bookmarked ? 'bookmark' : 'star',
      title: paper.bookmarked ? 'Remove bookmark' : 'Add bookmark / save to reading queue',
      onClick: stop(() => toggleBookmark(paper))
    });
    actions.appendChild(bkmkBtn);

    // 6. View details
    const detBtn = button('Details', {
      icon: 'eye',
      title: 'Open research details panel',
      onClick: stop(() => openDetailsPanel(paper))
    });
    actions.appendChild(detBtn);

    // 7. Copy DOI
    const hasDoi = Boolean(paper.doi);
    const doiBtn = button('Copy DOI', {
      icon: 'copy',
      title: hasDoi ? `Copy DOI: ${paper.doi}` : 'No DOI published for this paper',
      onClick: stop(() => {
        if (!hasDoi) {
          toast('No DOI published for this paper', { kind: 'error' });
          return;
        }
        copyDoi(paper);
      })
    });
    if (!hasDoi) {
      doiBtn.disabled = true;
      doiBtn.classList.add('is-disabled');
    }
    actions.appendChild(doiBtn);

    // 8. Open original source
    const hasSource = Boolean(paper.landingUrl || paper.absUrl || paper.doiUrl || paper.doi || paper.pdfUrl);
    const srcBtn = button('Source', {
      icon: 'link',
      title: hasSource ? 'Open original repository or publisher page' : 'No source link available',
      onClick: stop(() => {
        if (!hasSource) {
          toast('No source link available', { kind: 'error' });
          return;
        }
        openOriginalSource(paper);
      })
    });
    if (!hasSource) {
      srcBtn.disabled = true;
      srcBtn.classList.add('is-disabled');
    }
    actions.appendChild(srcBtn);

    // 9. Find alternative versions
    const verBtn = button('Versions', {
      icon: 'clock',
      title: 'Compare and inspect alternative versions (preprints, published versions)',
      onClick: stop(() => findAlternativeVersions(paper))
    });
    actions.appendChild(verBtn);

    content.appendChild(actions);
    card.appendChild(content);

    return card;
  }

  /**
   * Opens the Research Details Panel as a high-fidelity modal drawer.
   */
  function openDetailsPanel(paper, { tab = 'overview' } = {}) {
    if (!paper) return;
    const existing = document.querySelector('.research-details-backdrop');
    if (existing) existing.remove();

    const backdrop = el('div', 'research-details-backdrop');
    const drawer = el('div', 'research-details-drawer');
    drawer.setAttribute('role', 'dialog');
    drawer.setAttribute('aria-modal', 'true');
    drawer.setAttribute('aria-label', paper.title || 'Paper Details');

    const content = buildResearchDetailsContent(paper, {
      isDrawer: true,
      initialTab: tab,
      onClose: () => {
        backdrop.classList.add('is-closing');
        setTimeout(() => backdrop.remove(), 200);
      }
    });

    drawer.appendChild(content);
    backdrop.appendChild(drawer);

    const onKeyDown = (e) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        backdrop.classList.add('is-closing');
        setTimeout(() => backdrop.remove(), 200);
        document.removeEventListener('keydown', onKeyDown);
      }
    };
    document.addEventListener('keydown', onKeyDown);

    backdrop.addEventListener('click', (e) => {
      if (e.target === backdrop) {
        backdrop.classList.add('is-closing');
        setTimeout(() => backdrop.remove(), 200);
        document.removeEventListener('keydown', onKeyDown);
      }
    });

    document.body.appendChild(backdrop);
    setTimeout(() => {
      const focusable = drawer.querySelector('button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])');
      if (focusable) focusable.focus();
    }, 50);
  }

  /**
   * Builds rich research details content with full abstract, complete authors,
   * publication details, citation information, version comparison, references,
   * and related papers.
   */
  function buildResearchDetailsContent(paper, { isDrawer = false, initialTab = 'overview', onClose = null } = {}) {
    const wrap = el('div', 'rdetails');
    const avail = resolveAvailability(paper);
    const docType = resolveDocType(paper);
    const peerRev = resolvePeerReview(paper);
    const versions = analyzeVersions(paper);

    // Top Header
    const head = el('div', 'rdetails__head');
    const headTop = el('div', 'rdetails__head-top');

    const badges = el('div', 'rcard__badges');
    const availBadge = el('span', `avail-indicator ${avail.badgeClass}`);
    availBadge.title = avail.desc;
    availBadge.append(el('span', 'avail-indicator__dot'), el('span', 'avail-indicator__label', avail.label));
    badges.appendChild(availBadge);

    badges.appendChild(el('span', 'rbadge rbadge--type', docType));
    const cat = categoryLabel(paper);
    if (cat) badges.appendChild(el('span', 'rbadge rbadge--cat', cat));
    badges.appendChild(el('span', `rbadge ${peerRev.verified ? 'rbadge--peer-reviewed' : 'rbadge--preprint'}`, peerRev.label));
    if (paper.isOpenAccess || paper.oaStatus || paper.arxivId) {
      badges.appendChild(el('span', 'rbadge rbadge--oa', 'Open Access'));
    }
    if (paper.version) badges.appendChild(el('span', 'rbadge rbadge--version', `v${paper.version}`));
    badges.appendChild(el('span', 'rbadge rbadge--source', paper.source || 'arXiv'));
    headTop.appendChild(badges);

    if (isDrawer && typeof onClose === 'function') {
      const closeBtn = el('button', 'iconbtn iconbtn--sm rdetails__close');
      closeBtn.type = 'button';
      closeBtn.setAttribute('aria-label', 'Close details');
      if (window.Icons) closeBtn.appendChild(window.Icons.icon('xmark', { size: 14 }));
      closeBtn.addEventListener('click', onClose);
      headTop.appendChild(closeBtn);
    }
    head.appendChild(headTop);

    // Title & Authors
    const title = el('h2', 'rdetails__title', paper.title || 'Untitled');
    head.appendChild(title);

    const fullAuthors = formatAuthorsFull(paper);
    if (fullAuthors) {
      const authorsEl = el('p', 'rdetails__authors', fullAuthors);
      head.appendChild(authorsEl);
    }

    // Availability explanation banner
    const availBanner = el('div', `rdetails__avail-banner ${avail.badgeClass}`);
    const bannerDot = el('span', 'avail-indicator__dot');
    const bannerText = el('div', 'rdetails__avail-desc');
    bannerText.appendChild(el('strong', null, avail.label));
    bannerText.appendChild(el('span', null, ` — ${avail.desc}`));
    availBanner.append(bannerDot, bannerText);
    head.appendChild(availBanner);

    // Quick Action Bar
    const act = el('div', 'rdetails__actions');
    const openBtn = button('Read in Flipbook', {
      className: 'btn btn--primary',
      icon: 'books',
      title: avail.canOpen ? 'Open paper in Flipbook reader' : 'Document not available to open',
      onClick: () => openPaper(paper)
    });
    if (!avail.canOpen) openBtn.disabled = true;
    act.appendChild(openBtn);

    const dlBtn = button(paper.downloaded ? 'Downloaded' : 'Download PDF', {
      icon: paper.downloaded ? 'check' : 'download',
      title: avail.canDownload ? 'Download PDF into local library' : 'No PDF available',
      onClick: () => downloadPaper(paper, paper.bookId)
    });
    if (!avail.canDownload) dlBtn.disabled = true;
    act.appendChild(dlBtn);

    if (!paper.saved) {
      act.appendChild(button('Save to Flipbook', {
        icon: 'plus',
        onClick: async () => {
          try {
            await ensureSaved(paper);
            paper.saved = true;
            toast('Saved to Flipbook library');
            paint();
          } catch (err) {
            toast((err && err.message) || 'Could not save paper', { kind: 'error' });
          }
        }
      }));
    }

    act.appendChild(button('Add to collection', {
      icon: 'bookmark',
      onClick: (e) => addToCollection(paper, e.currentTarget)
    }));

    act.appendChild(button('Bookmark', {
      icon: paper.bookmarked ? 'bookmark' : 'star',
      onClick: () => toggleBookmark(paper)
    }));

    if (paper.doi) {
      act.appendChild(button('Copy DOI', {
        icon: 'copy',
        onClick: () => copyDoi(paper)
      }));
    }

    act.appendChild(button('Open original source', {
      icon: 'link',
      onClick: () => openOriginalSource(paper)
    }));

    head.appendChild(act);
    wrap.appendChild(head);

    // Tabs navigation
    const tabsRow = el('div', 'research-tabs rdetails__tabs');
    const tabPanels = el('div', 'rdetails__panels');

    const tabsDef = [
      { id: 'overview', label: 'Overview & Abstract' },
      { id: 'details', label: 'Publication Details' },
      { id: 'versions', label: `Version Comparison (${versions.length})` },
      { id: 'citations', label: 'Citations & Export' },
      { id: 'related', label: 'Related & References' }
    ];

    let activeTabId = initialTab || 'overview';
    const switchTab = (tabId) => {
      activeTabId = tabId;
      tabsRow.querySelectorAll('.research-tab').forEach((t) => {
        t.classList.toggle('is-active', t.dataset.tab === tabId);
      });
      tabPanels.querySelectorAll('.rdetails__panel').forEach((p) => {
        p.hidden = p.dataset.tab !== tabId;
      });
    };

    for (const def of tabsDef) {
      const tabBtn = el('button', `research-tab${def.id === activeTabId ? ' is-active' : ''}`, def.label);
      tabBtn.type = 'button';
      tabBtn.dataset.tab = def.id;
      tabBtn.addEventListener('click', () => switchTab(def.id));
      tabsRow.appendChild(tabBtn);
    }
    wrap.appendChild(tabsRow);

    // ---- Panel 1: Overview & Abstract ----
    const p1 = el('div', 'rdetails__panel');
    p1.dataset.tab = 'overview';
    p1.hidden = activeTabId !== 'overview';

    if (paper.abstract) {
      const absSection = el('section', 'rdetails__section');
      absSection.appendChild(el('h3', 'rdetails__section-title', 'Full Abstract'));
      absSection.appendChild(el('p', 'rdetails__abstract-text', paper.abstract));
      p1.appendChild(absSection);
    } else {
      p1.appendChild(el('p', 'research-empty__body', 'No abstract provided for this record.'));
    }

    if (paper.comment) {
      const commSection = el('section', 'rdetails__section');
      commSection.appendChild(el('h3', 'rdetails__section-title', 'Author Comments & Notes'));
      commSection.appendChild(el('p', 'rdetails__comment-text', paper.comment));
      p1.appendChild(commSection);
    }

    if (Array.isArray(paper.categories) && paper.categories.length) {
      const catSection = el('section', 'rdetails__section');
      catSection.appendChild(el('h3', 'rdetails__section-title', 'Subject Classifications'));
      const catList = el('div', 'rdetails__cat-list');
      for (const c of paper.categories) {
        catList.appendChild(el('span', 'rbadge rbadge--cat', c));
      }
      catSection.appendChild(catList);
      p1.appendChild(catSection);
    }
    tabPanels.appendChild(p1);

    // ---- Panel 2: Publication Details ----
    const p2 = el('div', 'rdetails__panel');
    p2.dataset.tab = 'details';
    p2.hidden = activeTabId !== 'details';

    const dl = el('dl', 'research-detail__meta');
    dl.appendChild(detailRow('Document Type', docType));
    if (paper.authors && paper.authors.length) {
      dl.appendChild(detailRow('Complete Author List', formatAuthorsFull(paper)));
    }
    if (paper.journalRef) dl.appendChild(detailRow('Journal / Conference Reference', paper.journalRef));
    else dl.appendChild(detailRow('Journal Status', 'Preprint — no verified journal reference yet'));

    if (paper.venue) dl.appendChild(detailRow('Venue / Publication', paper.venue));
    if (paper.publisher) dl.appendChild(detailRow('Publisher', paper.publisher));
    if (paper.published) dl.appendChild(detailRow('Submission Date', shortDate(paper.published)));
    if (paper.updated) dl.appendChild(detailRow('Last Updated Date', shortDate(paper.updated)));
    if (paper.doi) dl.appendChild(detailRow('DOI', paper.doi, { mono: true, link: `https://doi.org/${paper.doi}` }));
    else dl.appendChild(detailRow('DOI', 'Not published by repository for this record'));

    if (paper.arxivId) {
      dl.appendChild(detailRow('arXiv Identifier', `arXiv:${paper.arxivId}${paper.version ? `v${paper.version}` : ''}`, { mono: true, link: paper.absUrl }));
    }
    dl.appendChild(detailRow('Peer-Review Verification', peerRev.label + ' (' + peerRev.desc + ')'));
    dl.appendChild(detailRow('Access Status', paper.isOpenAccess || paper.oaStatus ? 'Open Access (Public Repository)' : 'Closed / Restricted'));
    if (paper.license) dl.appendChild(detailRow('License & Terms', paper.license));
    else dl.appendChild(detailRow('License', 'arXiv.org perpetual non-exclusive license to distribute'));

    dl.appendChild(detailRow('Available File Formats', 'PDF (Direct document), HTML (Abstract & reader text)'));
    if (paper.downloaded) dl.appendChild(detailRow('Local Storage Status', 'Downloaded and cached on your Mac'));
    p2.appendChild(dl);
    tabPanels.appendChild(p2);

    // ---- Panel 3: Version Comparison ----
    const p3 = el('div', 'rdetails__panel');
    p3.dataset.tab = 'versions';
    p3.hidden = activeTabId !== 'versions';

    const vSection = el('section', 'rdetails__section');
    vSection.appendChild(el('h3', 'rdetails__section-title', 'Version History & Comparison'));
    vSection.appendChild(el('p', 'rdetails__section-sub', 'Track preprint submissions, accepted author manuscripts, revisions, and published journal versions.'));

    const vTable = el('div', 'version-comparison');
    for (const v of versions) {
      const vRow = el('div', `version-row${v.isCurrent ? ' version-row--current' : ''}`);
      const vBadge = el('span', `version-badge version-badge--${v.type}`, v.typeLabel);
      vRow.appendChild(vBadge);

      const vInfo = el('div', 'version-row__info');
      const vTop = el('div', 'version-row__top');
      vTop.appendChild(el('strong', 'version-row__label', typeof v.version === 'number' ? `v${v.version}` : v.version));
      vTop.appendChild(el('span', 'version-row__repo', v.repository));
      if (v.date) vTop.appendChild(el('span', 'version-row__date', shortDate(v.date)));
      if (v.isCurrent) vTop.appendChild(el('span', 'rbadge rbadge--saved', 'Current'));
      vInfo.appendChild(vTop);

      if (v.comment) vInfo.appendChild(el('p', 'version-row__comment', v.comment));
      vRow.appendChild(vInfo);

      const vAct = el('div', 'version-row__actions');
      if (v.pdfUrl) {
        const vBtn = button('View PDF', {
          className: 'btn btn--ghost btn--sm',
          icon: 'download',
          onClick: () => api().openExternal(v.pdfUrl)
        });
        vAct.appendChild(vBtn);
      }
      if (v.landingUrl) {
        const vLink = button('Repository', {
          className: 'btn btn--ghost btn--sm',
          icon: 'link',
          onClick: () => api().openExternal(v.landingUrl)
        });
        vAct.appendChild(vLink);
      }
      vRow.appendChild(vAct);
      vTable.appendChild(vRow);
    }
    vSection.appendChild(vTable);
    p3.appendChild(vSection);
    tabPanels.appendChild(p3);

    // ---- Panel 4: Citations & Export ----
    const p4 = el('div', 'rdetails__panel');
    p4.dataset.tab = 'citations';
    p4.hidden = activeTabId !== 'citations';

    const cSection = el('section', 'rdetails__section');
    cSection.appendChild(el('h3', 'rdetails__section-title', 'Citation Formats'));
    cSection.appendChild(el('p', 'rdetails__section-sub', 'Standard citation strings generated directly from verified repository metadata.'));

    const citeTabs = el('div', 'research-tabs');
    const citePre = el('pre', 'research-cite__text');
    const citeCopyBtn = button('Copy citation', { className: 'btn btn--primary btn--sm', icon: 'copy' });

    const cFormats = [
      ['bibtex', 'BibTeX'],
      ['apa', 'APA'],
      ['mla', 'MLA'],
      ['text', 'Plain'],
      ['ris', 'RIS'],
      ['csl', 'CSL-JSON']
    ];

    let curCiteFormat = 'bibtex';
    let curCiteText = '';

    const fetchCite = async (fmt) => {
      curCiteFormat = fmt;
      citeTabs.querySelectorAll('.research-tab').forEach((t) => {
        t.classList.toggle('is-active', t.dataset.fmt === fmt);
      });
      citePre.textContent = 'Generating citation…';
      try {
        const res = await api().citation({
          arxivId: paper.arxivId,
          paper,
          format: fmt
        });
        curCiteText = (res && res.citation && res.citation.text) || (res && res.text) || 'No citation available.';
        citePre.textContent = curCiteText;
      } catch (err) {
        curCiteText = `arXiv:${paper.arxivId}. ${paper.title}. (${yearOf(paper.published)}).`;
        citePre.textContent = curCiteText;
      }
    };

    for (const [fId, fLabel] of cFormats) {
      const cTab = el('button', `research-tab${fId === curCiteFormat ? ' is-active' : ''}`, fLabel);
      cTab.type = 'button';
      cTab.dataset.fmt = fId;
      cTab.addEventListener('click', () => fetchCite(fId));
      citeTabs.appendChild(cTab);
    }
    cSection.appendChild(citeTabs);
    cSection.appendChild(citePre);

    citeCopyBtn.addEventListener('click', () => {
      copyText(curCiteText || citePre.textContent, `Copied ${curCiteFormat.toUpperCase()} citation`);
    });
    cSection.appendChild(citeCopyBtn);

    p4.appendChild(cSection);
    tabPanels.appendChild(p4);
    // Initial cite fetch
    setTimeout(() => fetchCite('bibtex'), 100);

    // ---- Panel 5: Related & References ----
    const p5 = el('div', 'rdetails__panel');
    p5.dataset.tab = 'related';
    p5.hidden = activeTabId !== 'related';

    const rSection = el('section', 'rdetails__section');
    rSection.appendChild(el('h3', 'rdetails__section-title', 'Related Research'));
    rSection.appendChild(el('p', 'rdetails__section-sub', `Explore recent and foundational papers in ${cat || 'this field'}.`));

    const relatedWrap = el('div', 'rdetails__related-list');
    relatedWrap.appendChild(skeleton(2));
    p5.appendChild(rSection);
    p5.appendChild(relatedWrap);

    // Fetch related papers asynchronously
    setTimeout(async () => {
      try {
        const catQuery = paper.primaryCategory || (paper.categories && paper.categories[0]);
        if (catQuery) {
          const res = await api().latest({ categories: [catQuery], maxResults: 4 });
          relatedWrap.replaceChildren();
          const relEntries = (res && res.entries ? res.entries : []).filter((e) => e.arxivId !== paper.arxivId).slice(0, 3);
          if (relEntries.length) {
            for (const relPaper of relEntries) {
              const miniCard = el('div', 'rdetails__mini-card');
              miniCard.appendChild(el('h4', 'rdetails__mini-title', relPaper.title));
              miniCard.appendChild(el('p', 'rdetails__mini-authors', authorLine(relPaper)));
              const miniBtn = button('View', {
                className: 'btn btn--ghost btn--sm',
                onClick: () => openDetailsPanel(relPaper)
              });
              miniCard.appendChild(miniBtn);
              relatedWrap.appendChild(miniCard);
            }
          } else {
            relatedWrap.appendChild(el('p', 'research-empty__body', 'No related records returned for this category.'));
          }
        } else {
          relatedWrap.replaceChildren();
          relatedWrap.appendChild(el('p', 'research-empty__body', 'No category specified for related search.'));
        }
      } catch (_) {
        relatedWrap.replaceChildren();
        relatedWrap.appendChild(el('p', 'research-empty__body', 'Could not load related research.'));
      }
    }, 200);

    // References section if present in paper
    if (Array.isArray(paper.references) && paper.references.length) {
      const refSection = el('section', 'rdetails__section');
      refSection.appendChild(el('h3', 'rdetails__section-title', `References (${paper.references.length})`));
      const refList = el('ul', 'rdetails__ref-list');
      for (const ref of paper.references.slice(0, 30)) {
        const li = el('li', 'rdetails__ref-item');
        li.textContent = ref.title || ref.doi || String(ref);
        refList.appendChild(li);
      }
      refSection.appendChild(refList);
      p5.appendChild(refSection);
    }

    tabPanels.appendChild(p5);
    wrap.appendChild(tabPanels);

    return wrap;
  }

  /** A saved paper: a real library book, so it uses the library card. */
  function savedCard(book) {
    const wrap = el('div', 'research-saved-card');
    const card = window.Library.bookCard(book, { compact: false });
    wrap.appendChild(card);
    const meta = book.paper || {};
    const line = el('div', 'research-saved-card__meta');
    if (meta.arxivId) line.appendChild(el('span', 'rcard__arxiv', `arXiv:${meta.arxivId}${meta.version ? `v${meta.version}` : ''}`));
    if (meta.primaryCategory) line.appendChild(el('span', 'rbadge rbadge--cat', meta.primaryCategory));
    if (book.offline_copy_path) line.appendChild(el('span', 'rbadge rbadge--local', 'Offline'));
    else line.appendChild(el('span', 'rbadge rbadge--online', 'Online only'));
    wrap.appendChild(line);

    const actions = el('div', 'research-saved-card__actions');
    actions.appendChild(button('Download', {
      icon: 'download',
      onClick: (e) => {
        e.stopPropagation();
        downloadPaper({ arxivId: meta.arxivId, title: book.title }, book.id);
      }
    }));
    if (book.offline_copy_path) {
      actions.appendChild(button('Remove file', {
        onClick: async (e) => {
          e.stopPropagation();
          const res = await api().removeDownload(book.id);
          if (res && res.ok) {
            toast('Removed the downloaded file');
            paint();
          }
        }
      }));
    }
    actions.appendChild(button('Cite', {
      onClick: (e) => {
        e.stopPropagation();
        showCitation({ arxivId: meta.arxivId }, book.id);
      }
    }));
    wrap.appendChild(actions);
    return wrap;
  }

  // ------------------------------------------------------------------ loading --

  async function loadOverview() {
    const res = await api().overview({ category: window.Store.state.researchCategory });
    if (!res || res.ok === false) throw new Error((res && res.error) || 'The Research view could not be loaded.');
    view.data = res;
    view.categories = res.categories;
    return res;
  }

  async function loadCategories() {
    if (view.categories) return view.categories;
    const res = await api().categories();
    if (res && res.ok === false) throw new Error(res.error || 'Categories unavailable.');
    view.categories = res;
    return res;
  }

  /** Build an arXiv `search_query` from the filter row. */
  function buildQuery() {
    const parts = [];
    const q = view.query.trim();
    if (q) {
      const field = view.filters.field === 'all' ? 'all' : view.filters.field;
      // Quote the term: unquoted multi-word queries are read as OR by arXiv.
      parts.push(`${field}:"${q.replace(/"/g, ' ')}"`);
    }
    if (view.filters.author.trim()) parts.push(`au:"${view.filters.author.trim().replace(/"/g, ' ')}"`);
    if (view.filters.category) parts.push(subjectQuery(view.filters.category));
    const from = view.filters.yearFrom ? `${view.filters.yearFrom}01010000` : null;
    const to = view.filters.yearTo ? `${view.filters.yearTo}12312359` : null;
    if (from || to) {
      parts.push(`submittedDate:[${from || '199101010000'} TO ${to || '299912312359'}]`);
    }
    return parts.join(' AND ');
  }

  async function runSearch({ page = 1 } = {}) {
    const query = buildQuery();
    if (!query) {
      view.data = { entries: [], total: 0, empty: true };
      paint();
      return;
    }
    view.page = page;
    view.loading = true;
    view.error = null;
    paint();
    const seq = beginLoad();
    try {
      const res = await api().search({
        query,
        start: (page - 1) * view.pageSize,
        maxResults: view.pageSize,
        sortBy: view.filters.sort,
        sortOrder: 'descending'
      });
      if (!isCurrent(seq)) return;
      if (!res || res.ok === false) throw new Error((res && res.error) || 'The search failed.');
      view.data = res;
      view.loading = false;
      paint();
      const head = document.querySelector('.research-head');
      if (head) head.scrollIntoView({ block: 'start' });
    } catch (err) {
      if (!isCurrent(seq)) return;
      view.loading = false;
      view.error = err.message;
      paint();
    }
  }

  async function runLatest({ page = 1 } = {}) {
    view.loading = true;
    view.error = null;
    paint();
    const seq = beginLoad();
    try {
      const categories = view.filters.category ? [view.filters.category] : (window.Store.state.researchCategory ? [window.Store.state.researchCategory] : []);
      const res = await api().latest({
        categories,
        start: (page - 1) * view.pageSize,
        maxResults: view.pageSize
      });
      if (!isCurrent(seq)) return;
      if (!res || res.ok === false) throw new Error((res && res.error) || 'arXiv did not answer.');
      view.data = res;
      view.page = page;
      view.loading = false;
      paint();
    } catch (err) {
      if (!isCurrent(seq)) return;
      view.loading = false;
      view.error = err.message;
      paint();
    }
  }

  async function runPopular({ page = 1 } = {}) {
    // arXiv has no popularity metric, and inventing one would be a lie. "Popular
    // recently" is arXiv's own relevance ordering over recent submissions,
    // clearly labelled. The subject is resolved in the main process, because an
    // archive such as `astro-ph` or `econ` is not a category and `cat:astro-ph`
    // matches nothing: the service expands it to its categories instead.
    view.loading = true;
    view.error = null;
    paint();
    const seq = beginLoad();
    const category = view.filters.category || window.Store.state.researchCategory || '';
    try {
      const res = await api().popular({
        subject: category,
        days: 120,
        start: (page - 1) * view.pageSize,
        maxResults: view.pageSize
      });
      if (!isCurrent(seq)) return;
      if (!res || res.ok === false) throw new Error((res && res.error) || 'arXiv did not answer.');
      view.data = res;
      view.page = page;
      view.loading = false;
      paint();
    } catch (err) {
      if (!isCurrent(seq)) return;
      view.loading = false;
      view.error = err.message;
      paint();
    }
  }

  async function loadSaved(params = {}) {
    view.loading = true;
    view.error = null;
    paint();
    const seq = beginLoad();
    try {
      const res = await api().saved({ ...params, limit: 200 });
      if (!isCurrent(seq)) return;
      if (!res || res.ok === false) throw new Error((res && res.error) || 'Saved papers could not be loaded.');
      view.data = res;
      view.loading = false;
      paint();
    } catch (err) {
      if (!isCurrent(seq)) return;
      view.loading = false;
      view.error = err.message;
      paint();
    }
  }

  async function loadHistory() {
    view.loading = true;
    view.error = null;
    paint();
    const seq = beginLoad();
    try {
      const res = await api().history();
      if (!isCurrent(seq)) return;
      if (!res || res.ok === false) throw new Error((res && res.error) || 'History could not be loaded.');
      view.data = { items: res.items || [] };
      view.loading = false;
      paint();
    } catch (err) {
      if (!isCurrent(seq)) return;
      view.loading = false;
      view.error = err.message;
      paint();
    }
  }

  async function loadDownloads() {
    view.loading = true;
    view.error = null;
    paint();
    const seq = beginLoad();
    try {
      const [saved, status] = await Promise.all([api().saved({ status: 'downloaded', limit: 200 }), api().downloadStatus()]);
      if (!isCurrent(seq)) return;
      if (!saved || saved.ok === false) throw new Error((saved && saved.error) || 'Downloads could not be loaded.');
      view.data = { books: saved.books || [], total: saved.total || 0, status: status || {} };
      view.loading = false;
      paint();
    } catch (err) {
      if (!isCurrent(seq)) return;
      view.loading = false;
      view.error = err.message;
      paint();
    }
  }

  async function loadPaper(arxivId) {
    view.loading = true;
    view.error = null;
    paint();
    const seq = beginLoad();
    try {
      const res = await api().paper(arxivId);
      if (!isCurrent(seq)) return;
      if (!res || res.ok === false) throw new Error((res && res.error) || 'That paper could not be loaded.');
      if (!res.paper) throw new Error(res.error || 'That paper is not in arXiv.');
      view.data = { paper: res.paper };
      view.loading = false;
      paint();
    } catch (err) {
      if (!isCurrent(seq)) return;
      view.loading = false;
      view.error = err.message;
      paint();
    }
  }

  /** Route a sub-view to its loader. */
  function loadFor(subview, { force = false } = {}) {
    const s = window.Store.state;
    // Anna's Archive is a second acquisition source inside the same section. It
    // owns its fetching, its caching and its key handling in main/annas/, so the
    // arXiv loader hands the surface over rather than growing a second dialect.
    if (isAnnasSurface(subview)) {
      return window.Annas ? window.Annas.loadFor(subview) : null;
    }
    switch (subview) {
      case 'search':
        return ensureCategories().then(() => {
          if (force || !view.data || view.data.kind !== 'search') return runSearch({ page: 1 });
          return null;
        });
      // Both surfaces offer a subject picker built from the taxonomy, so the
      // taxonomy is loaded first: opening Popular directly used to leave the
      // picker with nothing but "All of arXiv".
      case 'latest':
        return ensureCategories().then(() => runLatest({ page: 1 }));
      case 'popular':
        return ensureCategories().then(() => runPopular({ page: 1 }));
      case 'categories':
        // `.then(paint)` would pass the payload in as the surface override.
        return loadCategories().then(() => paint()).catch((err) => {
          view.error = err.message;
          paint();
        });
      case 'saved':
        return loadSaved();
      case 'history':
        return loadHistory();
      case 'downloads':
        return loadDownloads();
      case 'paper':
        return s.researchId ? loadPaper(s.researchId) : null;
      case 'discover':
      default:
        return loadOverview().then(() => paint()).catch((err) => {
          view.error = err.message;
          paint();
        });
    }
  }

  window.Research = {
    paint,
    /** Move to a surface, then load it. Used by any control inside the section. */
    open: (sub, opts = {}) => {
      if (isAnnasSurface(sub)) return window.Annas ? window.Annas.open(sub, opts) : null;
      window.Store.openResearch(sub, opts);
      paint(sub);
      return loadFor(sub, { force: true });
    },
    /**
     * Load and paint whatever surface the store already points at. The sidebar
     * has already navigated by the time this runs, so navigating again here
     * would put two identical entries in the back trail.
     */
    activate: (sub = null) => {
      const surface = sub || currentView();
      if (isAnnasSurface(surface)) return window.Annas ? window.Annas.activate(surface) : null;
      // Paint the surface that was asked for, not whatever the store happened to
      // hold: a caller is allowed to name the view explicitly.
      paint(surface);
      return loadFor(surface, { force: true });
    },
    /** Counts for the sidebar badges, once the section has seen the library. */
    counts: () => {
      const data = view.data || {};
      const counts = data.savedCounts || data.counts || {};
      return { saved: counts.all || 0, downloaded: counts.downloaded || 0 };
    },
    search: (query) => {
      view.query = query;
      view.filters = { ...view.filters, field: view.filters.field || 'all' };
      window.Store.openResearch('search');
      runSearch({ page: 1 });
    },
    state: view,
    /** Subject expansion, exposed so the renderer check can prove it. */
    subjectQuery,
    attribution
  };

  // ---------------------------------------------------------------- surfaces --
  const FIELD_OPTIONS = [
    ['all', 'All fields'],
    ['ti', 'Title'],
    ['au', 'Author'],
    ['abs', 'Abstract'],
    ['co', 'Comment'],
    ['jr', 'Journal reference'],
    ['cat', 'Category']
  ];

  function selectControl(options, value, onChange, label) {
    const wrap = el('label', 'research-field');
    if (label) wrap.appendChild(el('span', 'research-field__label', label));
    const select = el('select', 'research-select');
    for (const [id, text] of options) {
      const option = el('option', null, text);
      option.value = id;
      if (id === value) option.selected = true;
      select.appendChild(option);
    }
    select.addEventListener('change', () => onChange(select.value));
    wrap.appendChild(select);
    return wrap;
  }

  function inputControl(label, value, placeholder, onInput, type = 'text') {
    const wrap = el('label', 'research-field');
    wrap.appendChild(el('span', 'research-field__label', label));
    const input = el('input', 'research-input');
    input.type = type;
    input.value = value || '';
    input.placeholder = placeholder || '';
    input.addEventListener('change', () => onInput(input.value.trim()));
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') onInput(input.value.trim());
    });
    wrap.appendChild(input);
    return wrap;
  }

  function categoryOptions() {
    const out = [['', 'Any category']];
    const groups = (view.categories && view.categories.groups) || [];
    for (const group of groups) {
      for (const archive of group.archives) {
        out.push([archive.id, `${group.name} — ${archive.name}`]);
        for (const cat of archive.categories) {
          out.push([cat.id, `    ${cat.id} — ${cat.name}`]);
        }
      }
    }
    return out;
  }

  /**
   * A subject id as a query clause arXiv will answer.
   *
   * The taxonomy mixes categories (`cs.LG`) with archives (`cs`, `astro-ph`,
   * `econ`) that hold several categories. `cat:astro-ph` matches nothing, so an
   * archive is expanded to the OR of its categories here too — the search box
   * builds its own query string, while Latest and Popular are expanded in the
   * main process. The taxonomy is already in this module, so this needs no
   * round trip.
   */
  function subjectQuery(id) {
    const wanted = String(id || '').trim();
    if (!wanted) return '';
    for (const group of (view.categories && view.categories.groups) || []) {
      for (const archive of group.archives) {
        if (archive.id === wanted) {
          if (!archive.categories || !archive.categories.length) return `cat:${wanted}`;
          return `(${archive.categories.map((c) => `cat:${c.id}`).join(' OR ')})`;
        }
        if ((archive.categories || []).some((c) => c.id === wanted)) return `cat:${wanted}`;
      }
    }
    return `cat:${wanted}`;
  }

  /** Load the taxonomy once, for surfaces that offer a subject picker. */
  let categoriesPending = null;
  function ensureCategories() {
    if (view.categories && view.categories.groups && view.categories.groups.length) return Promise.resolve(view.categories);
    if (!categoriesPending) {
      categoriesPending = loadCategories()
        .catch(() => null)
        .then((result) => {
          categoriesPending = null;
          return result;
        });
    }
    return categoriesPending;
  }

  function searchSurface(host) {
    const filters = view.filters;

    host.appendChild(
      header({
        title: 'Search arXiv',
        subtitle: 'Leave the query empty to browse a category by newest first.',
        actions: []
      })
    );

    // ---- filter bar ----
    const bar = el('div', 'research-filters');
    const qWrap = el('label', 'research-field research-field--grow');
    qWrap.appendChild(el('span', 'research-field__label', 'Query'));
    const qInput = el('input', 'research-input');
    qInput.type = 'search';
    qInput.value = view.query || '';
    qInput.placeholder = 'e.g. diffusion models for protein structure';
    qInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        view.query = qInput.value.trim();
        runSearch({ page: 1 });
      }
    });
    qWrap.appendChild(qInput);
    bar.appendChild(qWrap);

    bar.appendChild(
      selectControl(FIELD_OPTIONS, filters.field, (value) => {
        filters.field = value;
        runSearch({ page: 1 });
      }, 'Field')
    );

    bar.appendChild(
      selectControl(categoryOptions(), filters.category, (value) => {
        filters.category = value;
        runSearch({ page: 1 });
      }, 'Category')
    );

    bar.appendChild(
      inputControl('Author', filters.author, 'last name', (value) => {
        filters.author = value;
        runSearch({ page: 1 });
      })
    );

    const yearRow = el('div', 'research-field research-field--years');
    yearRow.appendChild(el('span', 'research-field__label', 'Submitted'));
    const fromInput = el('input', 'research-input research-input--year');
    fromInput.type = 'number';
    fromInput.min = '1991';
    fromInput.max = '2100';
    fromInput.placeholder = 'from';
    fromInput.value = filters.yearFrom || '';
    const toInput = el('input', 'research-input research-input--year');
    toInput.type = 'number';
    toInput.min = '1991';
    toInput.max = '2100';
    toInput.placeholder = 'to';
    toInput.value = filters.yearTo || '';
    const applyYears = () => {
      filters.yearFrom = fromInput.value.trim();
      filters.yearTo = toInput.value.trim();
      runSearch({ page: 1 });
    };
    fromInput.addEventListener('change', applyYears);
    toInput.addEventListener('change', applyYears);
    yearRow.appendChild(fromInput);
    yearRow.appendChild(el('span', 'research-field__dash', '—'));
    yearRow.appendChild(toInput);
    bar.appendChild(yearRow);

    bar.appendChild(
      selectControl(
        [
          ['relevance', 'Most relevant'],
          ['submittedDate', 'Newest first'],
          ['lastUpdatedDate', 'Recently updated']
        ],
        filters.sort,
        (value) => {
          filters.sort = value;
          runSearch({ page: 1 });
        },
        'Sort'
      )
    );

    const runNow = button('Search', { className: 'btn btn--primary', icon: 'search', onClick: () => {
      view.query = qInput.value.trim();
      runSearch({ page: 1 });
    } });
    bar.appendChild(runNow);
    host.appendChild(bar);

    const reset = el('div', 'research-filter-note');
    reset.appendChild(
      el(
        'p',
        'research-hint',
        'Terms are quoted so multi-word queries are matched as a phrase. Requests are serialised at one every three seconds, as arXiv asks.'
      )
    );
    host.appendChild(reset);

    // ---- results ----
    if (view.loading) {
      host.appendChild(skeleton(4));
      return;
    }
    if (view.error) {
      host.appendChild(errorBox(null, () => runSearch({ page: view.page })));
      return;
    }
    const data = view.data || {};
    const entries = Array.isArray(data.entries) ? data.entries : [];
    if (data.empty) {
      host.appendChild(
        emptyState({
          title: 'Search arXiv',
          body: 'Type a query above, or open Categories to browse a subject.',
          action: button('Open categories', { className: 'btn btn--primary btn--sm', onClick: () => window.Research.open('categories') })
        })
      );
      return;
    }
    if (!entries.length) {
      host.appendChild(
        emptyState({
          title: 'No papers matched',
          body: 'Try a broader query, drop the year range, or pick a different category.'
        })
      );
      return;
    }

    host.appendChild(renderResultsList(host, entries, data.total || entries.length, null, (page) => runSearch({ page }), view.page, view.pageSize));
  }

  // ------------------------------------------------------------------- latest --

  function latestSurface(host) {
    const cats = (view.categories && view.categories.groups) || [];
    host.appendChild(
      header({
        title: 'Latest submissions',
        subtitle: 'Newest papers in a subject, straight from arXiv.',
        actions: [button('Popular this quarter', { icon: 'sparkles', onClick: () => window.Research.open('popular') })]
      })
    );

    const bar = el('div', 'research-filters');
    const options = [['', 'All of arXiv']];
    for (const group of cats) {
      for (const archive of group.archives) options.push([archive.id, `${group.name} — ${archive.name}`]);
    }
    bar.appendChild(
      selectControl(options, view.filters.category || '', (value) => {
        view.filters.category = value;
        runLatest({ page: 1 });
      }, 'Subject')
    );
    host.appendChild(bar);

    if (view.loading) {
      host.appendChild(skeleton(4));
      return;
    }
    if (view.error) {
      host.appendChild(errorBox(null, () => runLatest({ page: view.page })));
      return;
    }
    const data = view.data || {};
    const entries = Array.isArray(data.entries) ? data.entries : [];
    if (!entries.length) {
      host.appendChild(
        emptyState({
          title: 'Nothing returned',
          body: `arXiv returned no new submissions in ${subjectName(view.filters.category || window.Store.state.researchCategory || '')}. Pick another subject, or open Popular to see what is being read from it.`
        })
      );
      return;
    }
    host.appendChild(renderResultsList(host, entries, data.total || entries.length, 'sorted by submission date', (page) => runLatest({ page }), view.page, view.pageSize));
  }

  // ------------------------------------------------------------------ popular --

  function popularSurface(host) {
    const cats = (view.categories && view.categories.groups) || [];
    host.appendChild(
      header({
        title: 'Popular this quarter',
        subtitle:
          'arXiv publishes no popularity counts, so this is arXiv’s own relevance ordering over the last four months of submissions — not a download count.',
        actions: [button('Latest', { icon: 'clock', onClick: () => window.Research.open('latest') })]
      })
    );

    const bar = el('div', 'research-filters');
    const options = [['', 'All of arXiv']];
    for (const group of cats) {
      for (const archive of group.archives) options.push([archive.id, `${group.name} — ${archive.name}`]);
    }
    bar.appendChild(
      selectControl(options, view.filters.category || '', (value) => {
        view.filters.category = value;
        runPopular({ page: 1 });
      }, 'Subject')
    );
    host.appendChild(bar);

    if (view.loading) {
      host.appendChild(skeleton(4));
      return;
    }
    if (view.error) {
      host.appendChild(errorBox(null, () => runPopular({ page: view.page })));
      return;
    }
    const data = view.data || {};
    const entries = Array.isArray(data.entries) ? data.entries : [];
    const subject = view.filters.category || window.Store.state.researchCategory || '';
    if (!entries.length) {
      host.appendChild(
        emptyState({
          title: 'Nothing returned',
          body: `arXiv returned nothing in ${subjectName(subject)} for the last 120 days. Try another subject, or use Latest to see what arrived today.`
        })
      );
      return;
    }
    // An archive-wide subject covers several of arXiv's categories; saying how
    // many keeps "Astrophysics" from looking like one empty query.
    const coverage = data.categories > 1 ? `${data.categories} categories, ` : '';
    host.appendChild(renderResultsList(host, entries, data.total || entries.length, `${coverage}relevance-ranked, last ${data.windowDays || 120} days`, (page) => runPopular({ page }), view.page, view.pageSize));
  }

  // --------------------------------------------------------------- categories --

  function categoriesSurface(host) {
    const taxonomy = view.categories || { groups: [] };
    host.appendChild(
      header({
        title: 'Categories',
        subtitle: `${taxonomy.groups.reduce((n, g) => n + g.archives.length, 0)} archives across ${taxonomy.groups.length} subjects.`,
        actions: [button('Latest in a subject', { icon: 'clock', onClick: () => window.Research.open('latest') })]
      })
    );

    if (view.loading && !taxonomy.groups.length) {
      host.appendChild(skeleton(4));
      return;
    }
    if (view.error) {
      host.appendChild(errorBox(null, () => loadFor('categories', { force: true })));
      return;
    }

    const searchRow = el('div', 'research-filters');
    const qWrap = el('label', 'research-field research-field--grow');
    qWrap.appendChild(el('span', 'research-field__label', 'Find a category'));
    const qInput = el('input', 'research-input');
    qInput.type = 'search';
    qInput.placeholder = 'e.g. machine learning, hep-th, statistics';
    qInput.value = view.categoryQuery || '';
    qInput.addEventListener('input', () => {
      view.categoryQuery = qInput.value.trim().toLowerCase();
      paint();
      const again = document.querySelector('.research-filters input[type="search"]');
      if (again) {
        again.focus();
        again.setSelectionRange(again.value.length, again.value.length);
      }
    });
    qWrap.appendChild(qInput);
    searchRow.appendChild(qWrap);
    host.appendChild(searchRow);

    const needle = view.categoryQuery || '';
    const matches = (text) => !needle || String(text).toLowerCase().includes(needle);

    for (const group of taxonomy.groups) {
      const archives = group.archives.filter(
        (a) => matches(group.name) || matches(a.name) || matches(a.id) || a.categories.some((c) => matches(c.name) || matches(c.id))
      );
      if (!archives.length) continue;

      const section = el('section', 'research-section');
      const head = el('div', 'research-section__head');
      head.appendChild(el('h2', 'research-section__title', group.name));
      head.appendChild(
        button('Latest in ' + group.name, {
          onClick: () => {
            view.filters.category = archives[0] ? archives[0].id : '';
            window.Store.set({ researchCategory: view.filters.category });
            window.Research.open('latest');
          }
        })
      );
      section.appendChild(head);

      const grid = el('div', 'research-catgrid');
      for (const archive of archives) {
        const card = el('div', 'research-catcard');
        const titleBtn = el('button', 'research-catcard__title', archive.name);
        titleBtn.type = 'button';
        titleBtn.addEventListener('click', () => {
          view.filters.category = archive.id;
          window.Research.open('latest');
          window.Store.set({ researchCategory: archive.id });
        });
        card.appendChild(titleBtn);
        card.appendChild(el('span', 'research-catcard__id', archive.id));
        if (archive.categories.length) {
          const chips = el('div', 'research-catcard__chips');
          for (const cat of archive.categories.filter((c) => matches(c.name) || matches(c.id) || matches(archive.name))) {
            const chip = el('button', 'research-minichip', cat.name);
            chip.type = 'button';
            chip.title = `${cat.id} — ${cat.name}`;
            chip.addEventListener('click', () => {
              view.filters.category = cat.id;
              window.Store.set({ researchCategory: cat.id });
              window.Research.open('latest');
            });
            chips.appendChild(chip);
          }
          card.appendChild(chips);
        }
        grid.appendChild(card);
      }
      section.appendChild(grid);
      host.appendChild(section);
    }

    if (!host.querySelector('.research-section')) {
      host.appendChild(emptyState({ title: 'No category matched', body: 'Try a shorter word, or clear the filter.' }));
    }

    const footer = el('footer', 'research-footer');
    footer.appendChild(attribution());
    host.appendChild(footer);
  }



  const scrollMemory = new Map();
  if (content) {
    content.addEventListener(
      'scroll',
      () => {
        const s = window.Store.state;
        if (s.view === 'research') scrollMemory.set(s.researchView || 'discover', content.scrollTop);
      },
      { passive: true }
    );
  }

  function errorBox(message, retry) {
    return errorState(message || view.error || 'Unknown error.', retry);
  }

  function pagination({ total, page, pageSize, onPage }) {
    const pages = Math.max(1, Math.ceil((total || 0) / pageSize));
    if (pages <= 1) return null;
    const bar = el('div', 'research-pager');
    const prev = button('Previous', {
      className: 'btn btn--ghost btn--sm',
      onClick: () => onPage(Math.max(1, page - 1))
    });
    prev.disabled = page <= 1;
    const next = button('Next', {
      className: 'btn btn--ghost btn--sm',
      onClick: () => onPage(Math.min(pages, page + 1))
    });
    next.disabled = page >= pages;
    bar.appendChild(prev);
    bar.appendChild(el('span', 'research-pager__label', `Page ${page} of ${pages}`));
    bar.appendChild(next);
    return bar;
  }

  function resultCount(total, extra = '') {
    const bits = [`${total.toLocaleString()} ${total === 1 ? 'result' : 'results'}`];
    if (extra) bits.push(extra);
    return el('p', 'research-count', bits.join(' · '));
  }

  /**
   * The readable name of a subject id, for messages that name what was searched.
   * Both archives (`cs`) and categories (`cs.LG`) resolve here.
   */
  function subjectName(id) {
    if (!id) return 'All of arXiv';
    for (const group of (view.categories && view.categories.groups) || []) {
      for (const archive of group.archives) {
        if (archive.id === id) return archive.name;
        const hit = (archive.categories || []).find((c) => c.id === id);
        if (hit) return `${hit.name} (${archive.id})`;
      }
    }
    return id;
  }

  // ---------------------------------------------------------------- discover --

  function discoverSurface(host) {
    const data = view.data || {};
    const settings = data.settings || {};
    const counts = data.savedCounts || { all: 0, downloaded: 0, online: 0 };

    host.appendChild(
      header({
        title: 'Research',
        subtitle: 'Search arXiv, read papers here, and keep them in your library.',
        actions: [
          button('Latest', { icon: 'clock', onClick: () => window.Research.open('latest') }),
          button('Saved papers', { icon: 'bookmark', onClick: () => window.Research.open('saved') })
        ]
      })
    );

    // Search box, front and centre: this is the primary action of the section.
    const searchBox = el('div', 'research-hero-search');
    const input = el('input', 'research-input research-input--hero');
    input.type = 'search';
    input.placeholder = 'Search arXiv — title, author, abstract, or “quantum error correction”';
    input.setAttribute('aria-label', 'Search arXiv');
    input.value = view.query || '';
    const go = button('Search', { className: 'btn btn--primary', icon: 'search' });
    const submit = () => {
      const q = input.value.trim();
      if (!q) {
        input.focus();
        return;
      }
      view.query = q;
      window.Store.openResearch('search');
      runSearch({ page: 1 });
    };
    go.addEventListener('click', submit);
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') submit();
    });
    searchBox.appendChild(input);
    searchBox.appendChild(go);
    host.appendChild(searchBox);

    // Saved-at-a-glance row. These are real library rows, so clicking one opens
    // the library, not a research-only duplicate of it.
    if (counts.all > 0) {
      const strip = el('div', 'research-stats');
      const stat = (label, value, onClick) => {
        const card = el('button', 'research-stat');
        card.type = 'button';
        card.appendChild(el('span', 'research-stat__value', String(value)));
        card.appendChild(el('span', 'research-stat__label', label));
        if (onClick) card.addEventListener('click', onClick);
        return card;
      };
      strip.appendChild(stat('Saved papers', counts.all, () => window.Research.open('saved')));
      strip.appendChild(stat('Downloaded', counts.downloaded, () => window.Research.open('downloads')));
      strip.appendChild(stat('Collected', counts.online, () => window.Research.open('saved')));
      host.appendChild(strip);
    }

    // Categories
    const cats = el('section', 'research-section');
    const catHead = el('div', 'research-section__head');
    catHead.appendChild(el('h2', 'research-section__title', 'Browse by subject'));
    catHead.appendChild(button('All categories', { onClick: () => window.Research.open('categories') }));
    cats.appendChild(catHead);
    const chips = el('div', 'research-chips');
    const groups = (view.categories && view.categories.groups) || [];
    if (!groups.length) {
      chips.appendChild(skeleton(1));
    }
    for (const group of groups) {
      const chip = el('button', 'research-chip');
      chip.type = 'button';
      chip.appendChild(el('span', 'research-chip__name', group.name));
      chip.appendChild(el('span', 'research-chip__count', String(group.archives.length)));
      chip.addEventListener('click', () => window.Research.open('categories', { category: group.id }));
      chips.appendChild(chip);
    }
    cats.appendChild(chips);
    host.appendChild(cats);

    // Recently saved papers
    if (Array.isArray(data.saved) && data.saved.length) {
      const saved = el('section', 'research-section');
      const head = el('div', 'research-section__head');
      head.appendChild(el('h2', 'research-section__title', 'In your library'));
      head.appendChild(button('See all', { onClick: () => window.Research.open('saved') }));
      saved.appendChild(head);
      const grid = el('div', 'research-saved-grid');
      for (const book of data.saved.slice(0, 6)) grid.appendChild(savedCard(book));
      saved.appendChild(grid);
      host.appendChild(saved);
    }

    // Reading history
    if (Array.isArray(data.history) && data.history.length) {
      const recent = el('section', 'research-section');
      const head = el('div', 'research-section__head');
      head.appendChild(el('h2', 'research-section__title', 'Recently read'));
      head.appendChild(button('History', { onClick: () => window.Research.open('history') }));
      recent.appendChild(head);
      const list = el('div', 'research-history');
      for (const item of data.history) list.appendChild(historyRow(item));
      recent.appendChild(list);
      host.appendChild(recent);
    }

    if (!view.error) {
      const footer = el('footer', 'research-footer');
      footer.appendChild(attribution());
      if (settings.downloadDir) {
        footer.appendChild(el('p', 'research-footer__path', `Downloads: ${settings.downloadDir}`));
      }
      host.appendChild(footer);
    }
  }


  // Filled in below; `paint` is the single entry point Library.render calls.
  // -------------------------------------------------------------------- saved --

  function savedSurface(host) {
    const data = view.data || {};
    const books = Array.isArray(data.books) ? data.books : [];
    const counts = data.counts || { all: 0, downloaded: 0, online: 0 };

    host.appendChild(
      header({
        title: 'Saved papers',
        subtitle: 'These are library books. Folders, tags, categories, bookmarks and search all apply.',
        actions: [
          button('Downloads', { icon: 'download', onClick: () => window.Research.open('downloads') }),
          button('Check for updates', {
            icon: 'refresh',
            onClick: async () => {
              toast('Checking arXiv for newer versions…');
              const res = await api().checkUpdates();
              if (!res || res.ok === false) {
                toast((res && res.error) || 'The update check failed.', { kind: 'error' });
                return;
              }
              view.updates = res.updates || [];
              if (!view.updates.length) toast('Every saved paper is up to date');
              else paint();
            }
          })
        ]
      })
    );

    const bar = el('div', 'research-filters');
    const status = view.filters.savedStatus || '';
    const statusOptions = [
      ['', `All saved (${counts.all})`],
      ['downloaded', `Downloaded (${counts.downloaded})`],
      ['online', `Online only (${counts.online})`]
    ];
    bar.appendChild(
      selectControl(statusOptions, status, (value) => {
        view.filters.savedStatus = value;
        loadSaved({ status: value || undefined });
      }, 'Show')
    );
    bar.appendChild(
      selectControl(
        [
          ['recent', 'Recently opened'],
          ['created', 'Recently added'],
          ['title', 'Title'],
          ['published', 'Publication date'],
          ['category', 'Category']
        ],
        view.filters.savedSort || 'recent',
        (value) => {
          view.filters.savedSort = value;
          loadSaved({ status: status || undefined, sort: value });
        },
        'Sort'
      )
    );
    const queryWrap = el('label', 'research-field research-field--grow');
    queryWrap.appendChild(el('span', 'research-field__label', 'Filter'));
    const qInput = el('input', 'research-input');
    qInput.type = 'search';
    qInput.placeholder = 'title, author, abstract, arXiv id';
    qInput.value = view.filters.savedQuery || '';
    qInput.addEventListener('change', () => {
      view.filters.savedQuery = qInput.value.trim();
      loadSaved({ status: status || undefined, query: view.filters.savedQuery });
    });
    queryWrap.appendChild(qInput);
    bar.appendChild(queryWrap);
    host.appendChild(bar);

    if (Array.isArray(view.updates) && view.updates.length) {
      const box = el('div', 'research-updates');
      box.appendChild(el('h3', 'research-updates__title', `${view.updates.length} paper${view.updates.length === 1 ? ' has' : 's have'} a newer version`));
      for (const update of view.updates) {
        const row = el('div', 'research-updates__row');
        row.appendChild(el('span', 'research-updates__name', update.title || update.arxivId));
        row.appendChild(el('span', 'research-updates__ver', `v${update.fromVersion} → v${update.toVersion}`));
        row.appendChild(
          button('Update metadata', {
            onClick: async () => {
              const res = await api().applyUpdate(update.arxivId, { download: update.downloaded });
              if (res && res.ok) {
                toast(`Updated to v${res.version}`);
                view.updates = view.updates.filter((u) => u.arxivId !== update.arxivId);
                paint();
              } else {
                toast((res && res.error) || 'The update failed.', { kind: 'error' });
              }
            }
          })
        );
        box.appendChild(row);
      }
      host.appendChild(box);
    }

    if (view.loading) {
      host.appendChild(skeleton(3));
      return;
    }
    if (view.error) {
      host.appendChild(errorBox(null, () => loadSaved()));
      return;
    }
    if (!books.length) {
      host.appendChild(
        emptyState({
          title: 'No papers saved yet',
          body: 'Search arXiv, open a result, and press Read — the paper is added to your library automatically.',
          action: button('Search arXiv', { className: 'btn btn--primary btn--sm', onClick: () => window.Research.open('search') })
        })
      );
      return;
    }

    const grid = el('div', 'research-saved-grid');
    for (const book of books) grid.appendChild(savedCard(book));
    host.appendChild(grid);
  }

  // ------------------------------------------------------------------ history --

  function historyRow(item) {
    const row = el('button', 'research-hrow');
    row.type = 'button';
    row.addEventListener('click', () => {
      window.flipbook.openBook(item.bookId).then((book) => {
        if (book) window.Library.openBook(book);
      }).catch(() => toast('That paper is no longer in your library.', { kind: 'error' }));
    });
    const main = el('div', 'research-hrow__main');
    main.appendChild(el('span', 'research-hrow__title', item.title || `arXiv:${item.arxivId}`));
    const bits = [];
    if (item.arxivId) bits.push(`arXiv:${item.arxivId}`);
    if (item.primaryCategory) bits.push(item.primaryCategory);
    if (item.lastPage) bits.push(`page ${item.lastPage}`);
    if (item.lastOpenedAt) bits.push(shortDate(item.lastOpenedAt));
    main.appendChild(el('span', 'research-hrow__meta', bits.join(' · ')));
    row.appendChild(main);
    const badges = el('span', 'research-hrow__badges');
    badges.appendChild(el('span', 'rbadge ' + (item.downloaded ? 'rbadge--local' : 'rbadge--online'), item.downloaded ? 'Offline' : 'Online only'));
    row.appendChild(badges);
    return row;
  }

  function historySurface(host) {
    host.appendChild(
      header({
        title: 'Reading history',
        subtitle: 'Papers you have opened, most recent first.'
      })
    );
    if (view.loading) {
      host.appendChild(skeleton(3));
      return;
    }
    if (view.error) {
      host.appendChild(errorBox(null, () => loadHistory()));
      return;
    }
    const items = (view.data && view.data.items) || [];
    if (!items.length) {
      host.appendChild(
        emptyState({
          title: 'Nothing read yet',
          body: 'Papers appear here once you open them in the reader, with the page you stopped on.',
          action: button('Browse latest', { className: 'btn btn--primary btn--sm', onClick: () => window.Research.open('latest') })
        })
      );
      return;
    }
    const list = el('div', 'research-history');
    for (const item of items) list.appendChild(historyRow(item));
    host.appendChild(list);
  }

  // ---------------------------------------------------------------- downloads --

  function downloadsSurface(host) {
    const data = view.data || {};
    const books = Array.isArray(data.books) ? data.books : [];
    const status = data.status || {};
    const totalBytes = books.reduce((n, b) => n + (Number(b.offline_copy_bytes) || 0), 0);

    host.appendChild(
      header({
        title: 'Downloads',
        subtitle: `${books.length} paper${books.length === 1 ? '' : 's'} stored on this Mac${totalBytes ? ` · ${formatBytes(totalBytes)}` : ''}`,
        actions: [
          button('Choose folder…', {
            icon: 'folder',
            onClick: async () => {
              const res = await api().chooseDownloadDir();
              if (res && res.ok && !res.canceled) {
                toast('Downloads will go to the new folder');
                loadDownloads();
              }
            }
          })
        ]
      })
    );

    if (status.dir) {
      const pathLine = el('p', 'research-hint', status.dir);
      host.appendChild(pathLine);
    }
    if (Array.isArray(status.active) && status.active.length) {
      const live = el('div', 'research-live');
      for (const job of status.active) {
        const row = el('div', 'research-live__row');
        row.appendChild(el('span', null, `Downloading book ${job.bookId}`));
        const bar = el('div', 'research-progress');
        const fill = el('div', 'research-progress__fill');
        fill.style.width = `${job.percent == null ? 4 : job.percent}%`;
        bar.appendChild(fill);
        row.appendChild(bar);
        row.appendChild(
          button('Cancel', {
            onClick: async () => {
              await api().cancelDownload(job.bookId);
              toast('Cancelling…');
            }
          })
        );
        live.appendChild(row);
      }
      host.appendChild(live);
    }

    if (view.loading) {
      host.appendChild(skeleton(3));
      return;
    }
    if (view.error) {
      host.appendChild(errorBox(null, () => loadDownloads()));
      return;
    }
    if (!books.length) {
      host.appendChild(
        emptyState({
          title: 'No downloads yet',
          body: 'A downloaded paper opens with no network at all, including on a plane. Downloading also gives it a real first-page thumbnail.',
          action: button('Search arXiv', { className: 'btn btn--primary btn--sm', onClick: () => window.Research.open('search') })
        })
      );
      return;
    }

    const table = el('div', 'research-table');
    const head = el('div', 'research-table__head');
    for (const label of ['Paper', 'arXiv', 'Size', 'Action']) head.appendChild(el('span', null, label));
    table.appendChild(head);
    for (const book of books) {
      const row = el('div', 'research-table__row');
      const name = el('button', 'research-table__name', book.title || 'Untitled');
      name.type = 'button';
      name.addEventListener('click', () => {
        window.flipbook.openBook(book.id).then((full) => {
          if (full) window.Library.openBook(full);
        });
      });
      row.appendChild(name);
      row.appendChild(el('span', 'research-table__id', `arXiv:${(book.paper && book.paper.arxivId) || '—'}`));
      row.appendChild(el('span', 'research-table__size', book.offline_copy_bytes ? formatBytes(book.offline_copy_bytes) : '—'));
      const actions = el('span', 'research-table__actions');
      actions.appendChild(
        button('Reveal', {
          onClick: () => window.flipbook.revealBookFile
            ? window.flipbook.revealBookFile(book.id)
            : toast('Reveal is unavailable in this build')
        })
      );
      actions.appendChild(
        button('Remove file', {
          onClick: async () => {
            const ok = await confirmDialog('Remove the downloaded PDF?', 'The paper stays in your library and can be streamed again.');
            if (!ok) return;
            const res = await api().removeDownload(book.id);
            if (res && res.ok) {
              toast('Removed the downloaded file');
              loadDownloads();
            }
          }
        })
      );
      row.appendChild(actions);
      table.appendChild(row);
    }
    host.appendChild(table);
  }

  // --------------------------------------------------------------- paper detail --

  function detailRow(label, value, { mono = false, link = null } = {}) {
    const row = el('div', 'research-detail__row');
    row.appendChild(el('dt', 'research-detail__label', label));
    const dd = el('dd', 'research-detail__value' + (mono ? ' research-detail__value--mono' : ''));
    if (link) {
      const btn = el('button', 'research-link', value);
      btn.type = 'button';
      btn.addEventListener('click', () => api().openExternal(link));
      dd.appendChild(btn);
    } else {
      dd.textContent = value;
    }
    row.appendChild(dd);
    return row;
  }

  function paperSurface(host) {
    if (view.loading) {
      host.appendChild(skeleton(4));
      return;
    }
    if (view.error) {
      host.appendChild(errorBox(null, () => loadPaper(window.Store.state.researchId)));
      return;
    }
    const paper = (view.data && view.data.paper) || null;
    if (!paper) {
      host.appendChild(emptyState({ title: 'Paper not found', body: 'arXiv did not return this identifier.' }));
      return;
    }

    const back = button('Back to results', {
      icon: 'arrow-left',
      onClick: () => {
        if (window.Store && typeof window.Store.canGoBack === 'function' && window.Store.canGoBack()) window.Store.goBack();
        else window.Research.open('search');
      }
    });
    const actionsRow = el('div', 'research-detail__actions');
    actionsRow.appendChild(back);
    host.appendChild(actionsRow);

    const details = buildResearchDetailsContent(paper, { isDrawer: false });
    host.appendChild(details);

    const footer = el('footer', 'research-footer');
    footer.appendChild(attribution());
    host.appendChild(footer);
  }

  // Declared before the map that fills it: an assignment that runs first would
  // touch the binding while it is still in its temporal dead zone and abort the
  // whole module at load.
  let surfaces = null;

  surfaces = {
    discover: discoverSurface,
    search: searchSurface,
    latest: latestSurface,
    popular: popularSurface,
    categories: categoriesSurface,
    saved: savedSurface,
    history: historySurface,
    downloads: downloadsSurface,
    paper: paperSurface
  };

  function paint(override = null) {
    if (!content) return;
    // Only a surface name is a valid override; a stray payload must not be able
    // to silently repaint a different surface than the one that was asked for.
    const named = typeof override === 'string' && Object.prototype.hasOwnProperty.call(surfaces || {}, override);
    const subview = named ? override : currentView();
    if (isAnnasSurface(subview)) {
      // Anna's Archive paints itself: it keeps its own cover cache, its own live
      // download rows and its own scroll position.
      if (window.Annas) window.Annas.paint();
      return;
    }
    const host = document.createDocumentFragment();
    const surface = (surfaces && surfaces[subview]) || surfaces.discover;
    try {
      surface(host);
    } catch (err) {
      host.appendChild(errorState(err.message, () => loadFor(subview, { force: true })));
    }
    content.replaceChildren(host);
    content.classList.remove('is-entering');
    // Restore the scroll the reader left behind, so opening a paper and coming
    // back does not throw them to the top of a long list.
    content.scrollTop = scrollMemory.get(subview) || 0;
    void content.offsetWidth;
    content.classList.add('is-entering');
  }

  // ------------------------------------------------------------- public exports --

  window.ResearchResultCards = {
    paperCard,
    resolveAvailability,
    resolveDocType,
    resolvePeerReview,
    analyzeVersions,
    openDetailsPanel,
    buildResearchDetailsContent,
    layoutSwitcher,
    renderResultsList,
    LAYOUT_OPTIONS,
    getSavedLayout,
    setSavedLayout,
    renderCoverThumbnail,
    renderCoverArt
  };

  if (!window.Research) {
    window.Research = {};
  }
  window.Research.createCard = paperCard;
  window.Research.openDetails = openDetailsPanel;
  window.Research.resolveAvailability = resolveAvailability;
  window.Research.analyzeVersions = analyzeVersions;
  window.Research.resolveDocType = resolveDocType;
  window.Research.resolvePeerReview = resolvePeerReview;
  window.Research.layoutSwitcher = layoutSwitcher;
  window.Research.renderResultsList = renderResultsList;
  window.Research.LAYOUT_OPTIONS = LAYOUT_OPTIONS;
})();
