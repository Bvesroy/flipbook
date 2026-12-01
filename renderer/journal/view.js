/* ============================================================================
   Journals: the library section.

   A journal is a document type in Flipbook, so this file is a *section*, not an
   application. It lists journals, creates them, and opens one as a tab — the
   tab system, the split view, the page-flip engine, bookmarks, notes, search and
   the annotation layer all treat `journal:<id>` exactly like a book id, because
   that is what it is.

   Two design rules decide what is on screen:

     * every card shows the first page as the page actually looks — painted with
       the same renderer the reader uses, not a generated placeholder, so the
       shelf cannot disagree with the document;
     * nothing is edited by accident. Rename, settings and page editing are
       explicit panels, and a delete asks for the title to be typed.

   The editor here is page *text*. Ink is drawn in the reader with the existing
   pen, and it is stored as strokes on the same page, which is why this panel
   does not touch strokes at all.
   ========================================================================== */
(() => {
  'use strict';

  const api = () => window.flipbook && window.flipbook.journal;
  const M = () => window.JournalModel;
  const R = () => window.JournalPageRenderer;
  const toast = (msg, tone) => (window.FB && window.FB.toast ? window.FB.toast(msg, tone) : null);

  const PAPER_LABELS = {
    ruled: 'Ruled',
    plain: 'Plain',
    dotted: 'Dotted',
    grid: 'Grid',
    parchment: 'Parchment',
    vintage: 'Vintage',
    blueprint: 'Blueprint',
    scientific: 'Scientific',
    aged: 'Aged',
    cream: 'Cream',
    kraft: 'Kraft',
    black: 'Black'
  };

  const FORMAT_LABELS = { a5: 'A5', a4: 'A4', letter: 'Letter', square: 'Square', wide: 'Wide' };

  const NOTEBOOK_TYPE_LABELS = {
    standard: 'Standard',
    research: 'Research',
    daily: 'Daily'
  };

  const WORKSPACE_MODES = [
    { id: 'library', label: 'Library', icon: 'book' },
    { id: 'studio', label: 'Studio', icon: 'pen' },
    { id: 'daily', label: 'Daily', icon: 'sun' },
    { id: 'research', label: 'Research', icon: 'bookmark' },
    { id: 'graph', label: 'Knowledge Graph', icon: 'share' },
    { id: 'organize', label: 'Organize', icon: 'layers' }
  ];

  const state = {
    journals: [],
    query: '',
    collection: 'all',
    sort: 'recent',
    selectedId: null,
    studioJournalId: null,
    loaded: false,
    editing: null,
    draft: '',
    pageNumber: 1,
    mode: 'library',
    aiOpen: false,
    activePanel: null,
    aiPanel: null,
    selectionToolbarCleanup: null
  };

  // --------------------------------- helpers --------------------------------

  function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text != null) node.textContent = text;
    return node;
  }

  function button(label, className, onClick, icon = null) {
    const node = el('button', className || 'jbtn', null);
    node.type = 'button';
    if (icon && window.Icons) {
      const wrap = el('span', 'jbtn__icon');
      wrap.appendChild(window.Icons.icon(icon, { size: 14 }));
      node.appendChild(wrap);
    }
    if (label) node.appendChild(el('span', 'jbtn__label', label));
    node.addEventListener('click', onClick);
    return node;
  }

  function journalIdOf(bookId) {
    return String(bookId || '').replace(/^journal:/, '');
  }

  function bookIdOf(id) {
    return `journal:${id}`;
  }

  function readSetting(key, fallback) {
    try {
      const fromStore = window.FlipbookSettings?.store?.get?.(key);
      if (fromStore !== undefined && fromStore !== null) return fromStore;
    } catch (_) {
      /* fall back to localStorage */
    }
    try {
      for (const storageKey of ['flipbook.settings.v1', 'flipbook.settings.v2']) {
        const raw = localStorage.getItem(storageKey);
        if (!raw) continue;
        const parsed = JSON.parse(raw);
        const values = parsed && parsed.values && typeof parsed.values === 'object' ? parsed.values : parsed;
        if (values && values[key] !== undefined && values[key] !== null) return values[key];
      }
    } catch (_) {
      /* ignore malformed storage */
    }
    return fallback;
  }

  function defaultJournalPrefs() {
    const rawFormat = readSetting('general.journalDefaultFormat', 'a5');
    const rawPaper = readSetting('general.journalDefaultPaper', 'ruled');
    return {
      format: Object.prototype.hasOwnProperty.call(FORMAT_LABELS, rawFormat) ? rawFormat : 'a5',
      paper: Object.prototype.hasOwnProperty.call(PAPER_LABELS, rawPaper) ? rawPaper : 'ruled'
    };
  }

  function todayIsoDate() {
    const now = new Date();
    const year = String(now.getFullYear());
    const month = String(now.getMonth() + 1).padStart(2, '0');
    const day = String(now.getDate()).padStart(2, '0');
    return `${year}-${month}-${day}`;
  }

  async function reload() {
    const journal = api();
    if (!journal) return;
    try {
      const sortOpts = state.sort === 'title' ? { sort: 'title', order: 'asc' } : { sort: 'updatedAt', order: 'desc' };
      state.journals = await journal.list({ query: state.query || undefined, ...sortOpts });
      state.loaded = true;
    } catch (err) {
      toast('Could not list journals: ' + err.message, { kind: 'error' });
      state.journals = [];
    }
  }

  /** Paint the first page of a journal into a card's canvas. */
  function paintCover(canvas, id) {
    if (!canvas || !R()) return;
    const journal = state.journals.find((entry) => entry.id === id);
    void paintCoverFromDoc(canvas, journal);
  }

  async function paintCoverFromDoc(canvas, summary) {
    if (!canvas || !summary) return;
    try {
      const doc = await api().get(summary.id);
      if (!doc) return;
      const width = Math.max(120, Math.round(canvas.clientWidth || canvas.parentElement?.clientWidth || 180));
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const format = M().formatOf(doc.format);
      const height = Math.round(width * (format.height / format.width));
      canvas.width = Math.round(width * dpr);
      canvas.height = Math.round(height * dpr);
      canvas.style.height = `${height}px`;
      const ctx = canvas.getContext('2d');
      const page = (doc.pages && doc.pages[0]) || {};
      R().draw(ctx, { page, index: 0, width: canvas.width, height: canvas.height });
    } catch (_) {
      /* a card without a painted cover still shows its title */
    }
  }

  // --------------------------------- opening --------------------------------

  async function openJournal(id, pageNumber = null) {
    state.selectedId = id;
    const p = pageNumber != null ? Math.max(1, Math.round(Number(pageNumber) || 1)) : null;
    const opts = p ? { view: { page: p, zoom: 100 } } : {};
    let res;
    // The reader owns tab creation; asking TabManager directly would skip the
    // view mode and page the journal remembers from the last session.
    if (window.Reader && window.Reader.openJournal) {
      res = await window.Reader.openJournal(id, opts);
    } else if (window.TabManager && window.TabManager.openJournal) {
      res = await window.TabManager.openJournal(id, opts);
    } else if (window.TabManager && window.TabManager.openBook) {
      res = await window.TabManager.openBook(bookIdOf(id));
    }
    if (p && window.Reader && typeof window.Reader.goToPageNumber === 'function') {
      setTimeout(() => {
        try {
          window.Reader.goToPageNumber(p);
        } catch (_) {
          /* ignore if reader is still mounting */
        }
      }, 150);
    }
    return res;
  }

  async function openBookAtPage(bookId, pageNumber = null) {
    if (bookId == null) return false;
    const raw = String(bookId);
    if (raw.startsWith('journal:')) {
      return openJournal(journalIdOf(raw), pageNumber);
    }
    const p = pageNumber != null ? Math.max(1, Math.round(Number(pageNumber) || 1)) : null;
    let res = false;
    if (window.Reader && typeof window.Reader.openBook === 'function') {
      res = await window.Reader.openBook(bookId);
    } else if (window.TabManager && typeof window.TabManager.openBook === 'function') {
      res = await window.TabManager.openBook(bookId);
    } else if (window.FB && typeof window.FB.openBook === 'function') {
      res = await window.FB.openBook(bookId);
    } else if (window.flipbook && typeof window.flipbook.openBook === 'function') {
      res = await window.flipbook.openBook(bookId);
    }
    if (p && window.Reader && typeof window.Reader.goToPageNumber === 'function') {
      setTimeout(() => {
        try {
          window.Reader.goToPageNumber(p);
        } catch (_) {
          /* ignore if reader is still mounting */
        }
      }, 180);
    }
    return res;
  }

  function handleGraphNavigate(nav) {
    if (!nav) return;
    if (nav.type === 'journal' || nav.type === 'journal_page') {
      if (nav.journalId) void openJournal(nav.journalId, nav.page || 1);
      return;
    }
    if (nav.type === 'book') {
      if (nav.bookId) void openBookAtPage(nav.bookId, nav.page || 1);
      return;
    }
    if (nav.type === 'course' || nav.type === 'lecture') {
      const courseId = nav.courseId;
      const lessonId = nav.type === 'lecture' && nav.lessonId != null ? nav.lessonId : null;
      if (courseId) {
        if (window.Store && typeof window.Store.openCorsoe === 'function') {
          window.Store.openCorsoe(courseId, lessonId);
        } else if (window.Store && typeof window.Store.navigate === 'function') {
          window.Store.navigate('corsoe', { academyCourseId: courseId, academyLessonId: lessonId });
        }
        if (window.AcademyView && typeof window.AcademyView.openCourse === 'function') {
          setTimeout(() => {
            try {
              void window.AcademyView.openCourse(courseId, lessonId);
            } catch (_) {}
          }, 60);
        }
      }
      return;
    }
    if (nav.type === 'paper') {
      if (window.Discovery && typeof window.Discovery.openPaper === 'function') {
        void window.Discovery.openPaper(nav.paperKey);
      } else {
        toast(nav.label ? `Paper: ${nav.label}` : 'Open Discovery to view this paper');
      }
    }
  }

  async function getActiveContext() {
    if (state.editing) {
      const page = state.editing.pages?.[state.pageNumber - 1];
      return {
        journal: state.editing,
        journalId: state.editing.id,
        pageNumber: state.pageNumber,
        pageText: state.draft || blocksToText(page?.text || [])
      };
    }
    const targetId = state.selectedId || state.journals[0]?.id;
    if (!targetId || !api()) return { journal: null, pageNumber: 1, pageText: '' };
    try {
      const doc = await api().get(targetId);
      const pageNumber = Math.max(1, Math.min(doc?.pageCount || 1, doc?.lastPage || 1));
      const page = doc?.pages?.[pageNumber - 1];
      return {
        journal: doc,
        journalId: doc?.id || targetId,
        pageNumber,
        pageText: blocksToText(page?.text || [])
      };
    } catch (_) {
      return { journal: null, pageNumber: 1, pageText: '' };
    }
  }

  async function handleInsertBlock(text, style = 'body', source = null) {
    const cleanText = String(text || '').trim();
    if (!cleanText) return;
    const blockStyle = String(style || 'body');

    if (state.editing) {
      const doc = state.editing;
      const pageIndex = Math.max(0, state.pageNumber - 1);
      const page = doc.pages?.[pageIndex] || {};
      const existing = Array.isArray(page.text) ? page.text.slice() : textToBlocks(state.draft, page.text);
      const newBlock = { style: blockStyle, text: cleanText };
      if (source && typeof source === 'object') newBlock.source = source;
      existing.push(newBlock);
      try {
        await api().updatePage(doc.id, state.pageNumber, { text: existing });
        state.editing = await api().get(doc.id);
        state.draft = blocksToText(state.editing.pages?.[pageIndex]?.text || existing);
        paintEditor();
        if (window.TabManager && window.TabManager.reloadDocument) {
          window.TabManager.reloadDocument(bookIdOf(doc.id));
        }
        toast('Inserted into page ' + state.pageNumber, { kind: 'success' });
      } catch (err) {
        toast('Could not insert block: ' + err.message, { kind: 'error' });
      }
      return;
    }

    const targetId = state.selectedId || state.journals[0]?.id;
    if (!targetId || !api()) {
      toast('Select or create a journal first');
      return;
    }
    try {
      const doc = await api().get(targetId);
      if (!doc) return;
      const pageNumber = Math.max(1, Math.min(doc.pageCount || 1, doc.lastPage || 1));
      const page = doc.pages?.[pageNumber - 1] || {};
      const existing = Array.isArray(page.text) ? page.text.slice() : [];
      const newBlock = { style: blockStyle, text: cleanText };
      if (source && typeof source === 'object') newBlock.source = source;
      existing.push(newBlock);
      await api().updatePage(doc.id, pageNumber, { text: existing });
      if (window.TabManager && window.TabManager.reloadDocument) {
        window.TabManager.reloadDocument(bookIdOf(doc.id));
      }
      toast(`Inserted into "${doc.title}" (Page ${pageNumber})`, { kind: 'success' });
    } catch (err) {
      toast('Could not insert block: ' + err.message, { kind: 'error' });
    }
  }

  async function createJournal(patch) {
    const created = await api().create(patch);
    if (created && created.journal) {
      state.selectedId = created.journal.id;
      if (state.mode === 'studio') state.studioJournalId = created.journal.id;
    }
    await reload();
    paint(window.__journalContent || document.getElementById('content'));
    if (created && created.journal && state.mode !== 'studio') await openJournal(created.journal.id);
    return created;
  }

  async function openDailyJournal() {
    const { format, paper } = defaultJournalPrefs();
    try {
      await createJournal({
        title: todayIsoDate(),
        notebookType: 'daily',
        format: { preset: format },
        paper: { type: paper },
        direction: 'ltr',
        pageCount: 24
      });
    } catch (err) {
      toast('Could not create daily journal: ' + err.message, { kind: 'error' });
    }
  }

  async function deleteJournal(summary) {
    const typed = await askText({
      title: `Delete “${summary.title}”?`,
      lede: 'The journal file and its pages are removed from this Mac. This cannot be undone.',
      label: 'Type DELETE to confirm',
      placeholder: 'DELETE',
      confirmLabel: 'Delete journal',
      danger: true
    });
    if (typed == null) return;
    if (String(typed).trim().toUpperCase() !== 'DELETE') {
      toast('Nothing deleted — the word did not match');
      return;
    }
    try {
      await api().remove(summary.id);
      if (state.editing && state.editing.id === summary.id) closeEditor();
      if (state.selectedId === summary.id) state.selectedId = null;
      if (state.studioJournalId === summary.id) state.studioJournalId = null;
      // A deleted document must not stay open: an open tab would keep painting
      // a journal that no longer exists.
      if (window.TabManager && window.TabManager.closeTab && window.TabManager.workspace) {
        const bookId = bookIdOf(summary.id);
        for (const tab of window.TabManager.workspace.tabs.slice()) {
          if (tab.bookId === bookId) await window.TabManager.closeTab(tab.id);
        }
      }
      await reload();
      paint(window.__journalContent || document.getElementById('content'));
      toast('Journal deleted');
    } catch (err) {
      toast('Could not delete: ' + err.message, { kind: 'error' });
    }
  }

  async function renameJournal(summary) {
    const title = await askText({
      title: 'Rename journal',
      label: 'Journal title',
      value: summary.title,
      confirmLabel: 'Rename'
    });
    if (title == null || !title.trim()) return;
    try {
      await api().rename(summary.id, title.trim());
      await reload();
      paint(window.__journalContent || document.getElementById('content'));
      if (window.TabManager && window.TabManager.reloadDocument) window.TabManager.reloadDocument(bookIdOf(summary.id));
    } catch (err) {
      toast('Could not rename: ' + err.message, { kind: 'error' });
    }
  }

  // -------------------------------- the sheet -------------------------------

  /** One line of text from the operator.
   *
   *  Electron removed `window.prompt`, so a sheet is the only way to ask for a
   *  name. Resolves with the value as typed, or null when the sheet is dismissed.
   */
  function askText({ title, lede, label, value = '', placeholder = '', confirmLabel = 'Save', danger = false }) {
    return new Promise((resolve) => {
      const backdrop = el('div', 'jsheet');
      const panel = el('div', 'jsheet__panel');
      panel.setAttribute('role', 'dialog');
      panel.setAttribute('aria-label', title);

      panel.appendChild(el('h2', 'jsheet__title', title));
      if (lede) panel.appendChild(el('p', 'jsheet__lede', lede));

      const input = el('input', 'jfield__input');
      input.type = 'text';
      input.value = value;
      input.placeholder = placeholder;
      const field = el('label', 'jfield');
      field.appendChild(el('span', 'jfield__label', label || 'Value'));
      field.appendChild(input);
      panel.appendChild(field);

      const actions = el('div', 'jsheet__actions');
      let settled = false;
      const finish = (result) => {
        if (settled) return;
        settled = true;
        document.removeEventListener('keydown', onKey, true);
        backdrop.remove();
        resolve(result);
      };

      const onKey = (event) => {
        if (event.key === 'Escape') {
          event.preventDefault();
          event.stopPropagation();
          finish(null);
        }
      };

      actions.appendChild(button('Cancel', 'jbtn jbtn--quiet', () => finish(null)));
      const confirm = button(confirmLabel, danger ? 'jbtn jbtn--danger' : 'jbtn jbtn--primary', () => finish(input.value));
      actions.appendChild(confirm);
      panel.appendChild(actions);

      backdrop.appendChild(panel);
      backdrop.addEventListener('click', (event) => {
        if (event.target === backdrop) finish(null);
      });
      input.addEventListener('keydown', (event) => {
        if (event.key === 'Enter') {
          event.preventDefault();
          finish(input.value);
        }
      });
      document.addEventListener('keydown', onKey, true);
      document.body.appendChild(backdrop);
      setTimeout(() => {
        input.focus();
        input.select();
      }, 10);
    });
  }

  function openCreateSheet() {
    const backdrop = el('div', 'jsheet');
    const panel = el('div', 'jsheet__panel');
    panel.setAttribute('role', 'dialog');
    panel.setAttribute('aria-label', 'New journal');

    panel.appendChild(el('h2', 'jsheet__title', 'New journal'));
    panel.appendChild(el('p', 'jsheet__lede', 'A journal is a document: it opens in a tab, turns like a book, and keeps its own pages.'));

    const titleInput = el('input', 'jfield__input');
    titleInput.type = 'text';
    titleInput.value = 'Untitled Journal';
    titleInput.placeholder = 'Title';
    const titleField = el('label', 'jfield');
    titleField.appendChild(el('span', 'jfield__label', 'Title'));
    titleField.appendChild(titleInput);

    const defaults = defaultJournalPrefs();

    const formatSelect = el('select', 'jfield__input');
    for (const [value, label] of Object.entries(FORMAT_LABELS)) {
      const option = el('option', null, label);
      option.value = value;
      formatSelect.appendChild(option);
    }
    formatSelect.value = defaults.format;
    const formatField = el('label', 'jfield');
    formatField.appendChild(el('span', 'jfield__label', 'Page size'));
    formatField.appendChild(formatSelect);

    const paperSelect = el('select', 'jfield__input');
    for (const [value, label] of Object.entries(PAPER_LABELS)) {
      const option = el('option', null, label);
      option.value = value;
      paperSelect.appendChild(option);
    }
    paperSelect.value = defaults.paper;
    const paperField = el('label', 'jfield');
    paperField.appendChild(el('span', 'jfield__label', 'Paper'));
    paperField.appendChild(paperSelect);

    const directionSelect = el('select', 'jfield__input');
    const ltr = el('option', null, 'Left to right');
    ltr.value = 'ltr';
    const rtl = el('option', null, 'Right to left');
    rtl.value = 'rtl';
    directionSelect.appendChild(ltr);
    directionSelect.appendChild(rtl);
    const directionField = el('label', 'jfield');
    directionField.appendChild(el('span', 'jfield__label', 'Reading direction'));
    directionField.appendChild(directionSelect);

    const pagesInput = el('input', 'jfield__input');
    pagesInput.type = 'number';
    pagesInput.min = '1';
    pagesInput.max = '2000';
    pagesInput.value = '24';
    const pagesField = el('label', 'jfield');
    pagesField.appendChild(el('span', 'jfield__label', 'Pages'));
    pagesField.appendChild(pagesInput);

    const typeSelect = el('select', 'jfield__input');
    for (const [value, label] of Object.entries(NOTEBOOK_TYPE_LABELS)) {
      const option = el('option', null, label);
      option.value = value;
      typeSelect.appendChild(option);
    }
    typeSelect.value = 'standard';
    const typeField = el('label', 'jfield');
    typeField.appendChild(el('span', 'jfield__label', 'Notebook type'));
    typeField.appendChild(typeSelect);

    const grid = el('div', 'jsheet__grid');
    for (const field of [titleField, typeField, formatField, paperField, directionField, pagesField]) grid.appendChild(field);
    panel.appendChild(grid);

    const actions = el('div', 'jsheet__actions');
    const cancel = button('Cancel', 'jbtn jbtn--quiet', () => backdrop.remove());
    const create = button('Create journal', 'jbtn jbtn--primary', async () => {
      create.disabled = true;
      try {
        await createJournal({
          title: titleInput.value.trim() || 'Untitled Journal',
          notebookType: typeSelect.value,
          format: { preset: formatSelect.value },
          paper: { type: paperSelect.value },
          direction: directionSelect.value,
          pageCount: Math.max(1, Math.min(2000, Math.round(Number(pagesInput.value) || 24)))
        });
        backdrop.remove();
      } catch (err) {
        create.disabled = false;
        toast('Could not create the journal: ' + err.message, { kind: 'error' });
      }
    });
    actions.appendChild(cancel);
    actions.appendChild(create);
    panel.appendChild(actions);

    backdrop.appendChild(panel);
    backdrop.addEventListener('click', (event) => {
      if (event.target === backdrop) backdrop.remove();
    });
    titleInput.addEventListener('keydown', (event) => {
      if (event.key === 'Enter') create.click();
      if (event.key === 'Escape') backdrop.remove();
    });
    document.body.appendChild(backdrop);
    setTimeout(() => {
      titleInput.focus();
      titleInput.select();
    }, 10);
  }

  // ------------------------------- the editor -------------------------------

  /** Blocks → one editable string. Headings keep a marker so the round trip
   *  preserves the styles the page already had instead of flattening them. */
  function blocksToText(blocks) {
    return (blocks || [])
      .map((block) => {
        const text = String(block.text || '');
        if (block.style === 'title') return `# ${text}`;
        if (block.style === 'heading') return `## ${text}`;
        if (block.style === 'quote') return `> ${text}`;
        if (block.style === 'caption') return `— ${text}`;
        return text;
      })
      .join('\n');
  }

  function textToBlocks(text, previous) {
    const byText = new Map();
    for (const block of previous || []) byText.set(String(block.text || ''), block);
    const out = [];
    for (const raw of String(text || '').split(/\r?\n/)) {
      const line = raw.trim();
      if (!line) continue;
      if (line.startsWith('## ')) out.push({ style: 'heading', text: line.slice(3) });
      else if (line.startsWith('# ')) out.push({ style: 'title', text: line.slice(2) });
      else if (line.startsWith('> ')) out.push({ style: 'quote', text: line.slice(2) });
      else if (line.startsWith('— ') || line.startsWith('- ')) out.push({ style: 'caption', text: line.slice(2) });
      else out.push({ style: 'body', text: line });
    }
    // Keep a block's own size/alignment/box when its text survived the edit.
    return out.map((block) => {
      const match = byText.get(block.text);
      return match ? { ...match, style: block.style } : block;
    });
  }

  async function savePage(doc) {
    const page = doc.pages[state.pageNumber - 1] || {};
    const blocks = textToBlocks(state.draft, page.text);
    await api().updatePage(doc.id, state.pageNumber, { text: blocks });
    if (window.TabManager && window.TabManager.reloadDocument) window.TabManager.reloadDocument(bookIdOf(doc.id));
    return blocks.length;
  }

  async function openEditor(id) {
    let doc = null;
    try {
      doc = await api().get(id);
    } catch (err) {
      toast('Could not open that journal: ' + err.message, { kind: 'error' });
      return;
    }
    if (!doc) return;
    state.editing = doc;
    state.pageNumber = Math.max(1, Math.min(doc.pageCount, state.pageNumber || 1));
    state.draft = blocksToText(doc.pages[state.pageNumber - 1]?.text || []);
    paintEditor();
  }

  function closeEditor() {
    if (typeof state.selectionToolbarCleanup === 'function') {
      state.selectionToolbarCleanup();
      state.selectionToolbarCleanup = null;
    }
    state.editing = null;
    state.draft = '';
    const drawer = document.getElementById('journalEditor');
    if (drawer) drawer.remove();
  }

  function paintEditor() {
    const doc = state.editing;
    if (!doc) return;
    let drawer = document.getElementById('journalEditor');
    if (!drawer) {
      drawer = el('aside', 'jeditor');
      drawer.id = 'journalEditor';
      document.body.appendChild(drawer);
    }
    drawer.replaceChildren();

    const head = el('div', 'jeditor__head');
    head.appendChild(el('h2', 'jeditor__title', doc.title));
    const close = button('', 'jbtn jbtn--icon', closeEditor, 'xmark');
    close.setAttribute('aria-label', 'Close editor');
    head.appendChild(close);
    drawer.appendChild(head);

    // Document settings: title, direction, paper.
    const settings = el('div', 'jeditor__settings');
    const titleInput = el('input', 'jfield__input');
    titleInput.value = doc.title;
    const titleField = el('label', 'jfield');
    titleField.appendChild(el('span', 'jfield__label', 'Title'));
    titleField.appendChild(titleInput);

    const directionSelect = el('select', 'jfield__input');
    for (const [value, label] of [['ltr', 'Left to right'], ['rtl', 'Right to left']]) {
      const option = el('option', null, label);
      option.value = value;
      directionSelect.appendChild(option);
    }
    directionSelect.value = doc.direction || 'ltr';
    const directionField = el('label', 'jfield');
    directionField.appendChild(el('span', 'jfield__label', 'Direction'));
    directionField.appendChild(directionSelect);

    const paperSelect = el('select', 'jfield__input');
    for (const [value, label] of Object.entries(PAPER_LABELS)) {
      const option = el('option', null, label);
      option.value = value;
      paperSelect.appendChild(option);
    }
    paperSelect.value = (doc.paper && doc.paper.type) || 'ruled';
    const paperField = el('label', 'jfield');
    paperField.appendChild(el('span', 'jfield__label', 'Paper'));
    paperField.appendChild(paperSelect);

    for (const field of [titleField, directionField, paperField]) settings.appendChild(field);
    drawer.appendChild(settings);

    const apply = button('Save settings', 'jbtn', async () => {
      try {
        state.editing = await api().update(doc.id, {
          title: titleInput.value.trim() || doc.title,
          direction: directionSelect.value,
          paper: { ...(doc.paper || {}), type: paperSelect.value }
        });
        await reload();
        paint(window.__journalContent || document.getElementById('content'));
        paintEditor();
        if (window.TabManager && window.TabManager.reloadDocument) window.TabManager.reloadDocument(bookIdOf(doc.id));
        toast('Journal updated');
      } catch (err) {
        toast('Could not save: ' + err.message, { kind: 'error' });
      }
    });
    drawer.appendChild(apply);

    // Page navigation.
    const nav = el('div', 'jeditor__nav');
    const prev = button('', 'jbtn jbtn--icon', () => {
      if (state.pageNumber > 1) {
        state.pageNumber -= 1;
        state.draft = blocksToText(doc.pages[state.pageNumber - 1]?.text || []);
        paintEditor();
      }
    }, 'arrowLeft');
    prev.setAttribute('aria-label', 'Previous page');
    prev.disabled = state.pageNumber <= 1;
    const next = button('', 'jbtn jbtn--icon', () => {
      if (state.pageNumber < doc.pageCount) {
        state.pageNumber += 1;
        state.draft = blocksToText(doc.pages[state.pageNumber - 1]?.text || []);
        paintEditor();
      }
    }, 'arrowLeft');
    next.setAttribute('aria-label', 'Next page');
    next.disabled = state.pageNumber >= doc.pageCount;
    next.style.transform = 'scaleX(-1)';
    nav.appendChild(prev);
    nav.appendChild(el('span', 'jeditor__page', `Page ${state.pageNumber} of ${doc.pageCount}`));
    nav.appendChild(next);
    drawer.appendChild(nav);

    // Page text.
    if (typeof state.selectionToolbarCleanup === 'function') {
      state.selectionToolbarCleanup();
      state.selectionToolbarCleanup = null;
    }
    const area = el('textarea', 'jeditor__text');
    area.value = state.draft;
    area.rows = 16;
    area.spellcheck = true;
    area.setAttribute('aria-label', `Text of page ${state.pageNumber}`);
    area.addEventListener('input', () => {
      state.draft = area.value;
    });
    drawer.appendChild(area);
    if (window.JournalAiPanel && typeof window.JournalAiPanel.attachSelectionToolbar === 'function') {
      if (state.aiPanel && typeof state.aiPanel.attachSelectionToolbar === 'function') {
        state.selectionToolbarCleanup = state.aiPanel.attachSelectionToolbar(area);
      } else {
        state.selectionToolbarCleanup = window.JournalAiPanel.attachSelectionToolbar(area, (action, selectedText) => {
          if (!state.aiOpen) {
            state.aiOpen = true;
            paint(window.__journalContent || document.getElementById('content'));
          }
          if (state.aiPanel) {
            if (action === 'ask') {
              void state.aiPanel.runAsk(`Explain: "${selectedText.slice(0, 120)}"`);
            } else {
              void state.aiPanel.runTransform(action, selectedText);
            }
          }
        });
      }
    }
    drawer.appendChild(
      el('p', 'jeditor__hint', '# title    ## heading    > quote    — caption. One line is one block; blank lines are ignored.')
    );

    const row = el('div', 'jeditor__row');
    row.appendChild(
      button('Save page', 'jbtn jbtn--primary', async () => {
        try {
          const count = await savePage(doc);
          state.editing = await api().get(doc.id);
          state.draft = blocksToText(state.editing.pages[state.pageNumber - 1]?.text || []);
          paintEditor();
          toast(count ? 'Page saved' : 'Page cleared');
        } catch (err) {
          toast('Could not save the page: ' + err.message, { kind: 'error' });
        }
      })
    );
    row.appendChild(
      button('Add page after', 'jbtn', async () => {
        try {
          await savePage(doc);
          const updated = state.editing || (await api().get(doc.id));
          const pages = updated.pages.slice();
          pages.splice(state.pageNumber, 0, M().blankPage(updated, state.pageNumber));
          state.editing = await api().update(doc.id, { pages });
          state.pageNumber += 1;
          state.draft = '';
          await reload();
          paint(window.__journalContent || document.getElementById('content'));
          paintEditor();
          if (window.TabManager && window.TabManager.reloadDocument) window.TabManager.reloadDocument(bookIdOf(doc.id));
        } catch (err) {
          toast('Could not add a page: ' + err.message, { kind: 'error' });
        }
      })
    );
    row.appendChild(
      button('Delete page', 'jbtn jbtn--danger', async () => {
        try {
          const current = state.editing || (await api().get(doc.id));
          if (current.pageCount <= 1) {
            toast('A journal keeps one page');
            return;
          }
          const pages = current.pages.slice();
          pages.splice(state.pageNumber - 1, 1);
          // The last page is emptied, never removed: a book with no pages has no
          // spine, and the flip engine needs a page to open on.
          if (!pages.length) pages.push(M().blankPage(current, 0));
          state.editing = await api().update(doc.id, { pages });
          state.pageNumber = Math.max(1, Math.min(state.editing.pageCount, state.pageNumber));
          state.draft = blocksToText(state.editing.pages[state.pageNumber - 1]?.text || []);
          await reload();
          paint(window.__journalContent || document.getElementById('content'));
          paintEditor();
          if (window.TabManager && window.TabManager.reloadDocument) window.TabManager.reloadDocument(bookIdOf(doc.id));
        } catch (err) {
          toast('Could not delete page: ' + err.message, { kind: 'error' });
        }
      })
    );
    drawer.appendChild(row);
  }

  // -------------------------------- painting --------------------------------

  function cardFor(summary) {
    const card = el('article', 'jcard');
    card.dataset.journalId = summary.id;
    if (state.selectedId === summary.id) card.classList.add('is-selected');

    const open = el('button', 'jcard__open');
    open.type = 'button';
    open.setAttribute('aria-label', `Open ${summary.title}`);
    const cover = el('figure', 'jcard__cover');
    const canvas = el('canvas', 'jcard__canvas');
    cover.appendChild(canvas);
    open.appendChild(cover);
    const meta = el('div', 'jcard__meta');
    meta.appendChild(el('h3', 'jcard__title', summary.title));
    if (summary.subtitle) meta.appendChild(el('p', 'jcard__subtitle', summary.subtitle));
    const facts = [
      `${summary.pageCount} ${summary.pageCount === 1 ? 'page' : 'pages'}`,
      PAPER_LABELS[summary.paper] || summary.paper,
      summary.direction === 'rtl' ? 'Right to left' : 'Left to right'
    ];
    meta.appendChild(el('p', 'jcard__facts', facts.filter(Boolean).join(' · ')));
    open.appendChild(meta);
    open.addEventListener('click', () => {
      state.selectedId = summary.id;
      void openJournal(summary.id);
    });
    card.appendChild(open);

    const actions = el('div', 'jcard__actions');
    actions.appendChild(button('Studio', 'jbtn jbtn--small jbtn--primary', () => {
      state.selectedId = summary.id;
      state.studioJournalId = summary.id;
      setMode('studio');
    }, 'layers'));
    actions.appendChild(button('Edit', 'jbtn jbtn--small', () => void openEditor(summary.id), 'pen'));
    actions.appendChild(button('Rename', 'jbtn jbtn--small', () => void renameJournal(summary), 'pencil'));
    actions.appendChild(button('Duplicate', 'jbtn jbtn--small', async () => {
      try {
        const copy = await api().duplicate(summary.id, {});
        await reload();
        paint(window.__journalContent || document.getElementById('content'));
        if (copy && copy.journal) await openJournal(copy.journal.id);
      } catch (err) {
        toast('Could not duplicate: ' + err.message, { kind: 'error' });
      }
    }, 'copy'));
    actions.appendChild(button('', 'jbtn jbtn--small jbtn--danger', () => void deleteJournal(summary), 'trash'));
    card.appendChild(actions);

    void paintCoverFromDoc(canvas, summary);
    return card;
  }

  function destroyActivePanel() {
    if (state.activePanel && typeof state.activePanel.destroy === 'function') {
      try {
        state.activePanel.destroy();
      } catch (_) {
        /* ignore cleanup errors */
      }
    }
    state.activePanel = null;
  }

  function destroyAiPanel() {
    if (state.aiPanel && typeof state.aiPanel.destroy === 'function') {
      try {
        state.aiPanel.destroy();
      } catch (_) {
        /* ignore cleanup errors */
      }
    }
    state.aiPanel = null;
  }

  function setMode(mode) {
    const next = WORKSPACE_MODES.some((m) => m.id === mode) ? mode : 'library';
    if (state.mode === next) return;
    state.mode = next;
    paint(window.__journalContent || document.getElementById('content'));
  }

  function mountModePanel(host) {
    destroyActivePanel();
    if (state.mode === 'studio') {
      if (!window.JournalStudio) {
        host.appendChild(el('p', 'journals__empty-body', 'Journal Studio is unavailable.'));
        return false;
      }
      const hasStudioTarget = state.studioJournalId && state.journals.some((j) => j.id === state.studioJournalId);
      const hasSelectedTarget = state.selectedId && state.journals.some((j) => j.id === state.selectedId);
      const targetId = (hasStudioTarget && state.studioJournalId)
        || (hasSelectedTarget && state.selectedId)
        || (state.journals[0] && state.journals[0].id);
      if (!targetId) {
        const empty = el('div', 'journals__empty');
        empty.appendChild(el('p', 'journals__empty-body', 'Create a journal first to open it in Studio.'));
        empty.appendChild(button('New journal', 'jbtn jbtn--primary', openCreateSheet, 'plus'));
        host.appendChild(empty);
        return true;
      }
      state.studioJournalId = targetId;
      state.activePanel = window.JournalStudio.create({
        container: host,
        api,
        journalId: targetId,
        getJournals: () => state.journals,
        onClose: () => setMode('library'),
        onOpenReader: (id, page) => void openJournal(id, page),
        onNewJournal: openCreateSheet,
        onDocUpdated: () => void reload()
      });
      return true;
    }
    if (state.mode === 'daily') {
      if (!window.JournalDailyView) {
        host.appendChild(el('p', 'journals__empty-body', 'Daily Journal view is unavailable.'));
        return false;
      }
      state.activePanel = window.JournalDailyView.create({
        container: host,
        api,
        onOpenJournalPage: (journalId, page) => void openJournal(journalId, page)
      });
      return true;
    }
    if (state.mode === 'research') {
      if (!window.JournalResearchView) {
        host.appendChild(el('p', 'journals__empty-body', 'Research view is unavailable.'));
        return false;
      }
      state.activePanel = window.JournalResearchView.create({
        container: host,
        api,
        getContext: getActiveContext,
        onInsertBlock: (text, style, source) => void handleInsertBlock(text, style, source),
        onOpenBookPage: (bookId, page) => void openBookAtPage(bookId, page)
      });
      return true;
    }
    if (state.mode === 'graph') {
      if (!window.JournalGraphView) {
        host.appendChild(el('p', 'journals__empty-body', 'Knowledge Graph view is unavailable.'));
        return false;
      }
      state.activePanel = window.JournalGraphView.create({
        container: host,
        api,
        getContext: getActiveContext,
        onNavigate: handleGraphNavigate
      });
      return true;
    }
    if (state.mode === 'organize') {
      if (!window.JournalOrganizeView) {
        host.appendChild(el('p', 'journals__empty-body', 'Organize view is unavailable.'));
        return false;
      }
      state.activePanel = window.JournalOrganizeView.create({
        container: host,
        api,
        journalId: state.selectedId || '',
        onOpenJournalPage: (journalId, page) => void openJournal(journalId, page)
      });
      return true;
    }
    return false;
  }

  function renderLibraryBody(libraryHost) {
    if (!libraryHost) return;
    libraryHost.replaceChildren();
    if (!state.journals.length) {
      const empty = el('div', 'journals__empty');
      empty.appendChild(el('h2', 'journals__empty-title', state.query ? 'No journal matches that' : 'No journals yet'));
      empty.appendChild(
        el(
          'p',
          'journals__empty-body',
          state.query
            ? 'Try a shorter word, or clear the search.'
            : 'A journal holds pages you write yourself. Create one to open its pages in the journal reader.'
        )
      );
      if (!state.query) empty.appendChild(button('New journal', 'jbtn jbtn--primary', openCreateSheet, 'plus'));
      libraryHost.appendChild(empty);
      return;
    }
    const collections = ['all', ...new Set(state.journals.map((j) => (j.collection && j.collection.trim()) || 'General'))];
    if (state.collection !== 'all' && !collections.includes(state.collection)) {
      state.collection = 'all';
    }
    if (collections.length > 2) {
      const colBar = el('div', 'journals__collections');
      for (const col of collections) {
        const pill = button(col === 'all' ? 'All Notebooks' : col, `jbtn jbtn--tiny${state.collection === col ? ' is-active' : ''}`, () => {
          state.collection = col;
          renderLibraryBody(libraryHost);
        });
        colBar.appendChild(pill);
      }
      libraryHost.appendChild(colBar);
    }
    const shelf = el('div', 'journals__shelf');
    const visible = state.collection === 'all'
      ? state.journals
      : state.journals.filter((j) => ((j.collection && j.collection.trim()) || 'General') === state.collection);
    for (const summary of visible) shelf.appendChild(cardFor(summary));
    libraryHost.appendChild(shelf);
  }

  let searchSeq = 0;

  function paint(content) {
    if (!content) return;
    window.__journalContent = content;
    content.classList.add('content--journals');
    destroyActivePanel();
    destroyAiPanel();

    const wrap = el('div', 'journals');

    const head = el('header', 'journals__head');
    const titles = el('div', 'journals__titles');
    titles.appendChild(el('h1', 'journals__title', 'Journals'));
    titles.appendChild(
      el(
        'p',
        'journals__lede',
        'Your notebooks, all in one place. Open a journal to write, sketch, and find your pages.'
      )
    );
    head.appendChild(titles);

    const workspace = el('div', `journals__workspace${state.aiOpen ? ' has-ai' : ''}`);
    const main = el('div', 'journals__main');
    const libraryHost = state.mode === 'library' ? el('div', 'journals__library') : null;

    const tools = el('div', 'journals__tools');
    if (state.mode === 'library') {
      const search = el('input', 'jfield__input journals__search');
      search.type = 'search';
      search.placeholder = 'Search journals';
      search.setAttribute('aria-label', 'Search journals');
      search.value = state.query;
      search.addEventListener('input', async () => {
        state.query = search.value;
        const seq = ++searchSeq;
        await reload();
        if (seq !== searchSeq) return;
        renderLibraryBody(libraryHost);
      });
      tools.appendChild(search);

      const sortSelect = el('select', 'jfield__input journals__sort');
      sortSelect.setAttribute('aria-label', 'Sort journals');
      for (const [value, label] of [['recent', 'Recent'], ['title', 'Title']]) {
        const option = el('option', null, label);
        option.value = value;
        sortSelect.appendChild(option);
      }
      sortSelect.value = state.sort;
      sortSelect.addEventListener('change', async () => {
        state.sort = sortSelect.value === 'title' ? 'title' : 'recent';
        await reload();
        renderLibraryBody(libraryHost);
      });
      tools.appendChild(sortSelect);
    }

    tools.appendChild(button('Daily Journal', 'jbtn journals__daily', () => void openDailyJournal(), 'sun'));
    tools.appendChild(button('New journal', 'jbtn jbtn--primary', openCreateSheet, 'plus'));
    head.appendChild(tools);
    wrap.appendChild(head);

    // Workspace mode switcher + AI Assistant toggle
    const modeBar = el('nav', 'journals__modes');
    modeBar.setAttribute('aria-label', 'Journal workspace modes');
    const modeTabs = el('div', 'jmode__tabs');
    for (const m of WORKSPACE_MODES) {
      const cls = `jmode__tab${state.mode === m.id ? ' is-active' : ''}`;
      const tabBtn = button(m.label, cls, () => setMode(m.id), m.icon);
      tabBtn.setAttribute('aria-pressed', state.mode === m.id ? 'true' : 'false');
      modeTabs.appendChild(tabBtn);
    }
    modeBar.appendChild(modeTabs);

    const aiBtn = button(
      'AI Assistant',
      `jbtn jmode__ai-btn${state.aiOpen ? ' is-active' : ''}`,
      () => {
        state.aiOpen = !state.aiOpen;
        paint(content);
      },
      'sparkles'
    );
    aiBtn.setAttribute('aria-pressed', state.aiOpen ? 'true' : 'false');
    modeBar.appendChild(aiBtn);
    wrap.appendChild(modeBar);

    if (state.mode === 'library') {
      renderLibraryBody(libraryHost);
      main.appendChild(libraryHost);
    } else {
      const panelHost = el('div', `journals__panel journals__panel--${state.mode}`);
      main.appendChild(panelHost);
      mountModePanel(panelHost);
    }

    workspace.appendChild(main);

    if (state.aiOpen && window.JournalAiPanel) {
      const aiDrawer = el('aside', 'journals__ai-drawer');
      aiDrawer.setAttribute('aria-label', 'AI Assistant Drawer');
      const aiHost = el('div', 'journals__ai-host');
      aiDrawer.appendChild(aiHost);
      workspace.appendChild(aiDrawer);
      state.aiPanel = window.JournalAiPanel.create({
        container: aiHost,
        api,
        getContext: getActiveContext,
        onInsertBlock: (text, style, source) => void handleInsertBlock(text, style, source),
        onOpenJournalPage: (journalId, page) => void openJournal(journalId, page)
      });
      if (state.editing) {
        const area = document.querySelector('#journalEditor .jeditor__text');
        if (area && typeof state.aiPanel.attachSelectionToolbar === 'function') {
          if (typeof state.selectionToolbarCleanup === 'function') state.selectionToolbarCleanup();
          state.selectionToolbarCleanup = state.aiPanel.attachSelectionToolbar(area);
        }
      }
    }

    wrap.appendChild(workspace);

    content.replaceChildren(wrap);
    void content.offsetWidth;
    content.classList.add('is-entering');
  }

  async function load() {
    if (!api()) return false;
    // A first launch shows a journal rather than an empty shelf: the welcome
    // document is a real journal, and it doubles as the fixture the UI tests open.
    try {
      if (!state.loaded) await api().welcome();
    } catch (_) {
      /* the welcome journal is a convenience, not a requirement */
    }
    await reload();
    return true;
  }

  window.JournalView = {
    load,
    paint,
    reload,
    setMode,
    create: createJournal,
    open: openJournal,
    editor: openEditor,
    sheet: openCreateSheet,
    state
  };
})();
