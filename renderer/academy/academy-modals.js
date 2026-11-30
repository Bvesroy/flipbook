/* ============================================================================
   Academy Modals (window.AcademyModals)
   Provides 4 modals ported from Corsoe and styled with Flipbook tokens.css:
   1. LearningPathsModal (9 paths, progress, Apply Path)
   2. NewCollectionModal
   3. CollectionExportImportModal (file picker, drag/drop, JSON paste,
      merge/replace, download/copy)
   4. AddCourseModal (creates custom-* courses)
   ========================================================================== */
(() => {
  'use strict';

  const STYLE_ID = 'acad-modals-styles';
  const SCHEMA_URL = 'https://athenaeum.library/schemas/collections-v1.json';

  let backdropEl = null;
  let keyHandler = null;
  let activeCloseCb = null;

  function ensureStyles() {
    if (document.getElementById(STYLE_ID)) return;
    const style = document.createElement('style');
    style.id = STYLE_ID;
    style.textContent = `
      .acad-modal-backdrop {
        position: fixed;
        inset: 0;
        z-index: var(--z-modal, 50);
        background: var(--bg-scrim, rgba(30, 28, 26, 0.35));
        backdrop-filter: blur(4px);
        overflow-y: auto;
        display: flex;
        align-items: center;
        justify-content: center;
        padding: var(--space-4, 16px);
        animation: acadModalFadeIn var(--duration-base, 180ms) var(--ease-out);
      }
      .acad-modal-dialog {
        width: 100%;
        background: var(--bg-elevated, #ffffff);
        border: 1px solid var(--border-strong);
        border-radius: var(--radius-xl, 14px);
        box-shadow: var(--shadow-modal);
        color: var(--fg-primary);
        font-family: var(--font-ui);
        overflow: hidden;
        animation: acadModalScaleIn var(--duration-base, 180ms) var(--ease-spring, cubic-bezier(0.34, 1.3, 0.64, 1));
      }
      .acad-modal-dialog--sm { max-width: 448px; }
      .acad-modal-dialog--md { max-width: 540px; }
      .acad-modal-dialog--lg { max-width: 680px; }
      .acad-modal-dialog--xl { max-width: 780px; }
      .acad-modal__head {
        padding: var(--space-4, 16px) var(--space-6, 24px);
        border-bottom: 1px solid var(--border-hairline);
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: var(--space-3, 12px);
      }
      .acad-modal__title {
        margin: 0;
        font-family: var(--font-display);
        font-size: var(--text-lg, 17px);
        font-weight: var(--weight-semibold, 600);
        color: var(--fg-primary);
      }
      .acad-modal__sub {
        margin: 2px 0 0 0;
        font-size: var(--text-sm, 12px);
        color: var(--fg-tertiary);
      }
      .acad-modal__body {
        padding: var(--space-5, 20px) var(--space-6, 24px);
        max-height: 75vh;
        overflow-y: auto;
        display: flex;
        flex-direction: column;
        gap: var(--space-4, 16px);
      }
      .acad-modal__foot {
        padding-top: var(--space-4, 16px);
        border-top: 1px solid var(--border-hairline);
        display: flex;
        align-items: center;
        justify-content: flex-end;
        gap: var(--space-2, 8px);
      }
      .acad-mbtn {
        height: var(--control-lg, 32px);
        padding: 0 var(--space-4, 16px);
        border-radius: var(--radius-md, 6px);
        border: 1px solid var(--border-strong);
        background: var(--bg-elevated);
        color: var(--fg-primary);
        font-family: var(--font-ui);
        font-size: var(--text-sm, 12px);
        font-weight: var(--weight-semibold, 600);
        cursor: pointer;
        display: inline-flex;
        align-items: center;
        justify-content: center;
        gap: 6px;
        transition: background var(--duration-fast) var(--ease-out);
      }
      .acad-mbtn:hover:not(:disabled) { background: var(--bg-hover); }
      .acad-mbtn:disabled { opacity: 0.45; cursor: not-allowed; }
      .acad-mbtn--primary {
        background: var(--accent);
        border-color: var(--accent);
        color: var(--fg-on-accent, #ffffff);
      }
      .acad-mbtn--primary:hover:not(:disabled) {
        background: var(--accent-pressed);
        border-color: var(--accent-pressed);
      }
      .acad-mbtn--ghost {
        border-color: transparent;
        background: transparent;
        color: var(--fg-secondary);
      }
      .acad-mbtn--sm {
        height: var(--control-md, 28px);
        padding: 0 var(--space-3, 12px);
        font-size: var(--text-xs, 11px);
      }
      .acad-field-label {
        display: block;
        font-size: var(--text-sm, 12px);
        font-weight: var(--weight-semibold, 600);
        color: var(--fg-secondary);
        margin-bottom: 6px;
      }
      .acad-input, .acad-select, .acad-mtextarea {
        width: 100%;
        box-sizing: border-box;
        padding: 8px 12px;
        border-radius: var(--radius-md, 6px);
        border: 1px solid var(--border-input);
        background: var(--bg-input);
        color: var(--fg-primary);
        font-family: var(--font-ui);
        font-size: var(--text-base, 13px);
      }
      .acad-input--mono, .acad-mtextarea--mono {
        font-family: var(--font-mono);
        font-size: var(--text-sm, 12px);
      }
      .acad-input:focus, .acad-select:focus, .acad-mtextarea:focus {
        outline: none;
        background: var(--bg-input-focus);
        border-color: var(--accent);
        box-shadow: var(--focus-ring);
      }
      .acad-grid-2 {
        display: grid;
        grid-template-columns: repeat(2, minmax(0, 1fr));
        gap: var(--space-3, 12px);
      }
      .acad-grid-3 {
        display: grid;
        grid-template-columns: repeat(3, minmax(0, 1fr));
        gap: var(--space-3, 12px);
      }
      .acad-path-card {
        padding: var(--space-5, 20px);
        border-radius: var(--radius-lg, 10px);
        border: 1px solid var(--border-hairline);
        background: var(--bg-raised);
        display: flex;
        flex-direction: column;
        gap: var(--space-3, 12px);
      }
      .acad-path-progress-bar {
        height: 6px;
        width: 100%;
        background: var(--bg-input);
        border-radius: var(--radius-pill);
        overflow: hidden;
      }
      .acad-path-progress-fill {
        height: 100%;
        background: var(--success);
        border-radius: var(--radius-pill);
      }
      .acad-dropzone {
        border: 1.5px dashed var(--border-strong);
        border-radius: var(--radius-lg, 10px);
        padding: var(--space-6, 24px);
        text-align: center;
        cursor: pointer;
        background: var(--bg-raised);
        transition: border-color var(--duration-fast) var(--ease-out), background var(--duration-fast) var(--ease-out);
      }
      .acad-dropzone.is-dragging {
        border-color: var(--accent);
        background: var(--accent-subtle);
      }
      .acad-banner {
        padding: 10px 12px;
        border-radius: var(--radius-md, 6px);
        font-size: var(--text-sm, 12px);
      }
      .acad-banner--ok {
        background: var(--success-subtle);
        color: var(--success);
        border: 1px solid var(--success);
      }
      .acad-banner--err {
        background: var(--danger-subtle);
        color: var(--danger);
        border: 1px solid var(--danger);
      }
      .acad-mtabs {
        display: flex;
        gap: var(--space-5, 20px);
        padding: 0 var(--space-6, 24px);
        border-bottom: 1px solid var(--border-hairline);
        background: var(--bg-raised);
      }
      .acad-mtab {
        position: relative;
        padding: 12px 0;
        border: 0;
        background: transparent;
        color: var(--fg-tertiary);
        font-family: var(--font-ui);
        font-size: var(--text-base, 13px);
        font-weight: var(--weight-medium, 500);
        cursor: pointer;
      }
      .acad-mtab.is-active {
        color: var(--fg-primary);
        font-weight: var(--weight-semibold, 600);
      }
      .acad-mtab.is-active::after {
        content: '';
        position: absolute;
        left: 0;
        right: 0;
        bottom: -1px;
        height: 2px;
        background: var(--fg-primary);
      }
      @keyframes acadModalFadeIn {
        from { opacity: 0; }
        to { opacity: 1; }
      }
      @keyframes acadModalScaleIn {
        from { opacity: 0; transform: scale(0.97); }
        to { opacity: 1; transform: scale(1); }
      }
      @media (prefers-reduced-motion: reduce) {
        .acad-modal-backdrop, .acad-modal-dialog { animation: none !important; }
      }
    `;
    document.head.appendChild(style);
  }

  function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined && text !== null) node.textContent = String(text);
    return node;
  }

  function closeAll() {
    if (keyHandler) {
      window.removeEventListener('keydown', keyHandler);
      keyHandler = null;
    }
    if (backdropEl && backdropEl.parentNode) {
      backdropEl.parentNode.removeChild(backdropEl);
    }
    backdropEl = null;
    const cb = activeCloseCb;
    activeCloseCb = null;
    if (typeof cb === 'function') cb();
  }

  function createDialogShell(sizeClass, titleText, subtitleText, onClose) {
    ensureStyles();
    if (backdropEl) closeAll();
    activeCloseCb = onClose || null;

    backdropEl = el('div', 'acad-modal-backdrop');
    backdropEl.setAttribute('role', 'dialog');
    backdropEl.setAttribute('aria-modal', 'true');
    backdropEl.setAttribute('aria-label', titleText);
    backdropEl.addEventListener('click', (e) => {
      if (e.target === backdropEl) closeAll();
    });

    const dialog = el('div', `acad-modal-dialog ${sizeClass}`);
    const head = el('div', 'acad-modal__head');
    const titleWrap = el('div');
    titleWrap.appendChild(el('h3', 'acad-modal__title', titleText));
    if (subtitleText) titleWrap.appendChild(el('p', 'acad-modal__sub', subtitleText));
    head.appendChild(titleWrap);

    const closeBtn = el('button', 'acad-mbtn acad-mbtn--ghost acad-mbtn--sm', '✕');
    closeBtn.type = 'button';
    closeBtn.setAttribute('aria-label', 'Close modal');
    closeBtn.addEventListener('click', closeAll);
    head.appendChild(closeBtn);

    dialog.appendChild(head);
    backdropEl.appendChild(dialog);
    document.body.appendChild(backdropEl);

    keyHandler = (e) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        closeAll();
      }
    };
    window.addEventListener('keydown', keyHandler);

    return dialog;
  }

  function calcReadingTime(text, wpm = 200) {
    const clean = (text || '').trim();
    if (!clean) return { wordCount: 0, label: '1 min read' };
    const words = clean.split(/\s+/).filter(Boolean);
    const mins = Math.max(1, Math.ceil(words.length / wpm));
    return { wordCount: words.length, label: `${mins} min read` };
  }

  function triggerDownload(content, filename) {
    const blob = new Blob([content], { type: 'application/json;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  function validateAndParseCollectionsJSON(rawJson) {
    if (!rawJson || !rawJson.trim()) {
      return { valid: false, collections: [], error: 'The uploaded file or input is empty.', totalCoursesCount: 0 };
    }
    let parsed;
    try {
      parsed = JSON.parse(rawJson);
    } catch (err) {
      return { valid: false, collections: [], error: `Invalid JSON syntax: ${err.message}`, totalCoursesCount: 0 };
    }

    let rawList = [];
    if (Array.isArray(parsed)) {
      rawList = parsed;
    } else if (parsed && typeof parsed === 'object') {
      if (Array.isArray(parsed.collections)) rawList = parsed.collections;
      else if (typeof parsed.name === 'string') rawList = [parsed];
      else {
        return {
          valid: false,
          collections: [],
          error: 'Unrecognized format: Expected a "collections" array or an array of collection objects.',
          totalCoursesCount: 0
        };
      }
    } else {
      return { valid: false, collections: [], error: 'JSON root must be an object or an array.', totalCoursesCount: 0 };
    }

    if (rawList.length === 0) {
      return { valid: false, collections: [], error: 'No collections found in the file.', totalCoursesCount: 0 };
    }

    const validCollections = [];
    const uniqueCourseIds = new Set();
    for (let i = 0; i < rawList.length; i++) {
      const item = rawList[i];
      if (!item || typeof item !== 'object') continue;
      if (!item.name || typeof item.name !== 'string' || !item.name.trim()) continue;
      const courseIds = Array.isArray(item.courseIds)
        ? Array.from(new Set(item.courseIds.filter((id) => typeof id === 'string' && id.trim()).map((id) => id.trim())))
        : [];
      courseIds.forEach((id) => uniqueCourseIds.add(id));
      validCollections.push({
        id: typeof item.id === 'string' && item.id.trim()
          ? item.id.trim()
          : `col-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
        name: item.name.trim(),
        description: typeof item.description === 'string' ? item.description.trim() : '',
        courseIds,
        createdAt: typeof item.createdAt === 'string' && !isNaN(Date.parse(item.createdAt))
          ? item.createdAt
          : new Date().toISOString(),
        color: typeof item.color === 'string' ? item.color : undefined
      });
    }

    if (validCollections.length === 0) {
      return {
        valid: false,
        collections: [],
        error: 'None of the items met the requirements for a collection.',
        totalCoursesCount: 0
      };
    }

    return { valid: true, collections: validCollections, totalCoursesCount: uniqueCourseIds.size };
  }

  /* --------------------------------------------------------------------------
     1. LearningPathsModal
     -------------------------------------------------------------------------- */
  async function openLearningPaths(opts = {}) {
    const dialog = createDialogShell(
      'acad-modal-dialog--xl',
      'Curated Academic Learning Paths',
      'Sequential university lecture tracks designed for foundational mastery',
      opts.onClose
    );

    const body = el('div', 'acad-modal__body');
    let paths = Array.isArray(opts.paths) ? opts.paths : [];
    let courses = Array.isArray(opts.courses) ? opts.courses : [];
    const completedMap = opts.completedLessonsMap || {};

    if (paths.length === 0 && window.flipbook?.academy?.listLearningPaths) {
      try {
        const res = await window.flipbook.academy.listLearningPaths();
        paths = Array.isArray(res) ? res : (res?.paths || []);
      } catch {}
    }
    if (courses.length === 0 && window.flipbook?.academy?.listCourses) {
      try {
        const res = await window.flipbook.academy.listCourses();
        courses = Array.isArray(res) ? res : (res?.courses || []);
      } catch {}
    }

    if (paths.length === 0) {
      body.appendChild(el('div', 'acad-modal__sub', 'No learning paths available.'));
      dialog.appendChild(body);
      return;
    }

    paths.forEach((path) => {
      const matched = (path.courseIds || [])
        .map((id) => courses.find((c) => c.id === id))
        .filter(Boolean);

      let totalLessons = 0;
      let doneLessons = 0;
      matched.forEach((c) => {
        const mods = Array.isArray(c.modules) ? c.modules : [];
        const done = Array.isArray(completedMap[c.id]) ? completedMap[c.id] : [];
        totalLessons += mods.length;
        doneLessons += mods.filter((m) => done.includes(m.id)).length;
      });
      const pct = totalLessons > 0 ? Math.round((doneLessons / totalLessons) * 100) : 0;

      const card = el('div', 'acad-path-card');
      const top = el('div');
      top.style.display = 'flex';
      top.style.justifyContent = 'space-between';
      top.style.alignItems = 'flex-start';
      top.style.gap = '12px';

      const info = el('div');
      const meta = el(
        'div',
        '',
        `${(path.level || '').toUpperCase()} · ${path.totalHours || 0} Hours · ${matched.length || (path.courseIds || []).length} Courses · ${pct}% Complete`
      );
      meta.style.fontFamily = 'var(--font-mono)';
      meta.style.fontSize = 'var(--text-xs)';
      meta.style.color = 'var(--accent-fg)';
      info.appendChild(meta);

      const title = el('h4', '', path.title);
      title.style.margin = '4px 0 0 0';
      title.style.fontFamily = 'var(--font-display)';
      title.style.fontSize = 'var(--text-md)';
      info.appendChild(title);
      top.appendChild(info);

      const applyBtn = el('button', 'acad-mbtn acad-mbtn--primary', 'Apply Path →');
      applyBtn.type = 'button';
      applyBtn.addEventListener('click', () => {
        const cb = opts.onApplyPath || opts.onSelectPath;
        if (typeof cb === 'function') cb(path);
        closeAll();
      });
      top.appendChild(applyBtn);
      card.appendChild(top);

      // Progress Bar
      const pbar = el('div', 'acad-path-progress-bar');
      const pfill = el('div', 'acad-path-progress-fill');
      pfill.style.width = `${pct}%`;
      pbar.appendChild(pfill);
      card.appendChild(pbar);

      const desc = el('p', '', path.description || '');
      desc.style.margin = '0';
      desc.style.fontSize = 'var(--text-base)';
      desc.style.color = 'var(--fg-secondary)';
      card.appendChild(desc);

      // Sequence Strip
      const seqWrap = el('div');
      seqWrap.style.display = 'flex';
      seqWrap.style.flexWrap = 'wrap';
      seqWrap.style.gap = '6px';
      matched.forEach((c, idx) => {
        const pill = el('span', '', `0${idx + 1} ${c.code || ''} · ${c.title}`);
        pill.style.padding = '4px 8px';
        pill.style.borderRadius = 'var(--radius-sm)';
        pill.style.border = '1px solid var(--border-hairline)';
        pill.style.background = 'var(--bg-elevated)';
        pill.style.fontSize = 'var(--text-xs)';
        pill.style.fontFamily = 'var(--font-mono)';
        seqWrap.appendChild(pill);
      });
      card.appendChild(seqWrap);

      if (Array.isArray(path.highlights) && path.highlights.length > 0) {
        const ul = el('ul');
        ul.style.margin = '0';
        ul.style.paddingLeft = '18px';
        ul.style.fontSize = 'var(--text-sm)';
        ul.style.color = 'var(--fg-tertiary)';
        path.highlights.forEach((h) => ul.appendChild(el('li', '', h)));
        card.appendChild(ul);
      }

      body.appendChild(card);
    });

    dialog.appendChild(body);
  }

  /* --------------------------------------------------------------------------
     2. NewCollectionModal
     -------------------------------------------------------------------------- */
  function openNewCollection(opts = {}) {
    const dialog = createDialogShell(
      'acad-modal-dialog--sm',
      'Create New Collection',
      null,
      opts.onClose
    );

    const form = el('form', 'acad-modal__body');
    const nameGroup = el('div');
    nameGroup.appendChild(el('label', 'acad-field-label', 'Collection Name *'));
    const nameInput = el('input', 'acad-input');
    nameInput.type = 'text';
    nameInput.required = true;
    nameInput.placeholder = 'e.g. Machine Learning Core or Fall Math Review';
    nameGroup.appendChild(nameInput);
    form.appendChild(nameGroup);

    const descGroup = el('div');
    descGroup.appendChild(el('label', 'acad-field-label', 'Description (Optional)'));
    const descInput = el('textarea', 'acad-mtextarea');
    descInput.rows = 3;
    descInput.placeholder = 'Brief goal or study timeline for this collection...';
    descGroup.appendChild(descInput);
    form.appendChild(descGroup);

    const foot = el('div', 'acad-modal__foot');
    foot.style.justifyContent = 'space-between';

    if (typeof opts.onOpenImportExport === 'function') {
      const impBtn = el('button', 'acad-mbtn acad-mbtn--ghost acad-mbtn--sm', 'Import JSON');
      impBtn.type = 'button';
      impBtn.style.color = 'var(--accent-fg)';
      impBtn.addEventListener('click', () => {
        closeAll();
        opts.onOpenImportExport();
      });
      foot.appendChild(impBtn);
    } else {
      foot.appendChild(el('div'));
    }

    const rightBtns = el('div');
    rightBtns.style.display = 'flex';
    rightBtns.style.gap = '8px';
    const cancelBtn = el('button', 'acad-mbtn acad-mbtn--ghost', 'Cancel');
    cancelBtn.type = 'button';
    cancelBtn.addEventListener('click', closeAll);
    const submitBtn = el('button', 'acad-mbtn acad-mbtn--primary', 'Create Collection');
    submitBtn.type = 'submit';
    submitBtn.disabled = true;

    nameInput.addEventListener('input', () => {
      submitBtn.disabled = !nameInput.value.trim();
    });

    rightBtns.appendChild(cancelBtn);
    rightBtns.appendChild(submitBtn);
    foot.appendChild(rightBtns);
    form.appendChild(foot);

    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      const name = nameInput.value.trim();
      if (!name) return;
      const desc = descInput.value.trim();
      const cb = opts.onCreateCollection || opts.onCreate;
      if (typeof cb === 'function') {
        await cb(name, desc);
      } else if (window.flipbook?.academy?.createCollection) {
        await window.flipbook.academy.createCollection({ name, description: desc });
      }
      closeAll();
    });

    dialog.appendChild(form);
    setTimeout(() => nameInput.focus(), 20);
  }

  /* --------------------------------------------------------------------------
     3. CollectionExportImportModal
     -------------------------------------------------------------------------- */
  function openExportImport(opts = {}) {
    const collections = Array.isArray(opts.collections) ? opts.collections : [];
    const dialog = createDialogShell(
      'acad-modal-dialog--lg',
      'Backup & Transfer Collections',
      'Export your curated syllabi to JSON or restore from a backup file',
      opts.onClose
    );

    const state = {
      activeTab: opts.initialTab || 'export',
      selectedIds: collections.map((c) => c.id),
      showPreview: false,
      copied: false,
      importMode: 'merge',
      importInputType: 'file',
      rawJson: '',
      fileName: null,
      validation: null,
      successMsg: null
    };

    const tabsBar = el('div', 'acad-mtabs');
    const body = el('div', 'acad-modal__body');
    dialog.appendChild(tabsBar);
    dialog.appendChild(body);

    function buildExportPayload(list) {
      const uniqueIds = new Set();
      list.forEach((c) => (c.courseIds || []).forEach((id) => uniqueIds.add(id)));
      return {
        $schema: SCHEMA_URL,
        version: 1,
        appName: 'Athenaeum Course Library',
        exportedAt: new Date().toISOString(),
        collectionCount: list.length,
        totalCoursesReferenced: uniqueIds.size,
        collections: list
      };
    }

    function render() {
      tabsBar.innerHTML = '';
      body.innerHTML = '';

      [
        { id: 'export', label: `Export Collections (${collections.length})` },
        { id: 'import', label: 'Import Collections' }
      ].forEach((t) => {
        const btn = el('button', `acad-mtab ${state.activeTab === t.id ? 'is-active' : ''}`, t.label);
        btn.type = 'button';
        btn.addEventListener('click', () => {
          state.activeTab = t.id;
          render();
        });
        tabsBar.appendChild(btn);
      });

      if (state.activeTab === 'export') {
        if (collections.length === 0) {
          body.appendChild(el('div', 'acad-modal__sub', 'No collections created yet. Create a collection first to export it.'));
          return;
        }
        const selectedCols = collections.filter((c) => state.selectedIds.includes(c.id));

        const sumBar = el('div');
        sumBar.style.display = 'flex';
        sumBar.style.justifyContent = 'space-between';
        sumBar.style.alignItems = 'center';
        sumBar.style.padding = '10px 12px';
        sumBar.style.borderRadius = 'var(--radius-md)';
        sumBar.style.background = 'var(--bg-raised)';
        sumBar.style.border = '1px solid var(--border-hairline)';
        sumBar.style.fontSize = 'var(--text-sm)';
        const totalRef = selectedCols.reduce((a, c) => a + (c.courseIds?.length || 0), 0);
        sumBar.appendChild(el('span', '', `Selected: ${state.selectedIds.length}/${collections.length} · Courses: ${totalRef}`));
        const selAllBtn = el(
          'button',
          'acad-mbtn acad-mbtn--ghost acad-mbtn--sm',
          state.selectedIds.length === collections.length ? 'Deselect All' : 'Select All'
        );
        selAllBtn.type = 'button';
        selAllBtn.addEventListener('click', () => {
          state.selectedIds = state.selectedIds.length === collections.length ? [] : collections.map((c) => c.id);
          render();
        });
        sumBar.appendChild(selAllBtn);
        body.appendChild(sumBar);

        const listBox = el('div');
        listBox.style.display = 'flex';
        listBox.style.flexDirection = 'column';
        listBox.style.gap = '6px';
        listBox.style.maxHeight = '220px';
        listBox.style.overflowY = 'auto';

        collections.forEach((col) => {
          const checked = state.selectedIds.includes(col.id);
          const row = el('div');
          row.style.display = 'flex';
          row.style.alignItems = 'center';
          row.style.justifyContent = 'space-between';
          row.style.padding = '10px 12px';
          row.style.borderRadius = 'var(--radius-md)';
          row.style.border = `1px solid ${checked ? 'var(--accent)' : 'var(--border-hairline)'}`;
          row.style.background = checked ? 'var(--accent-subtle)' : 'var(--bg-elevated)';
          row.style.cursor = 'pointer';
          row.addEventListener('click', () => {
            state.selectedIds = checked
              ? state.selectedIds.filter((i) => i !== col.id)
              : [...state.selectedIds, col.id];
            render();
          });

          const left = el('div');
          left.style.display = 'flex';
          left.style.alignItems = 'center';
          left.style.gap = '10px';
          const cb = document.createElement('input');
          cb.type = 'checkbox';
          cb.checked = checked;
          cb.addEventListener('click', (e) => e.stopPropagation());
          cb.addEventListener('change', () => {
            state.selectedIds = cb.checked
              ? [...state.selectedIds, col.id]
              : state.selectedIds.filter((i) => i !== col.id);
            render();
          });
          left.appendChild(cb);
          const txt = el('div');
          const nm = el('div', '', col.name);
          nm.style.fontWeight = '600';
          nm.style.fontSize = 'var(--text-sm)';
          txt.appendChild(nm);
          txt.appendChild(el('div', 'acad-modal__sub', `${col.courseIds?.length || 0} courses`));
          left.appendChild(txt);
          row.appendChild(left);

          const dlOne = el('button', 'acad-mbtn acad-mbtn--sm', 'Download');
          dlOne.type = 'button';
          dlOne.addEventListener('click', (e) => {
            e.stopPropagation();
            const safe = col.name.toLowerCase().replace(/[^a-z0-9_-]+/g, '_').slice(0, 32);
            triggerDownload(
              JSON.stringify(buildExportPayload([col]), null, 2),
              `collection_${safe}_${new Date().toISOString().slice(0, 10)}.json`
            );
          });
          row.appendChild(dlOne);
          listBox.appendChild(row);
        });
        body.appendChild(listBox);

        const prevControls = el('div');
        prevControls.style.display = 'flex';
        prevControls.style.justifyContent = 'space-between';
        const togglePrevBtn = el(
          'button',
          'acad-mbtn acad-mbtn--ghost acad-mbtn--sm',
          state.showPreview ? 'Hide JSON Preview' : 'Preview Formatted JSON'
        );
        togglePrevBtn.type = 'button';
        togglePrevBtn.addEventListener('click', () => {
          state.showPreview = !state.showPreview;
          render();
        });
        prevControls.appendChild(togglePrevBtn);

        const copyBtn = el('button', 'acad-mbtn acad-mbtn--ghost acad-mbtn--sm', state.copied ? '✓ Copied' : 'Copy JSON');
        copyBtn.type = 'button';
        copyBtn.disabled = selectedCols.length === 0;
        copyBtn.addEventListener('click', async () => {
          try {
            await navigator.clipboard.writeText(JSON.stringify(buildExportPayload(selectedCols), null, 2));
            state.copied = true;
            render();
            setTimeout(() => {
              state.copied = false;
              if (backdropEl) render();
            }, 2000);
          } catch {}
        });
        prevControls.appendChild(copyBtn);
        body.appendChild(prevControls);

        if (state.showPreview) {
          const pre = el('pre', '', JSON.stringify(buildExportPayload(selectedCols), null, 2));
          pre.style.margin = '0';
          pre.style.padding = '12px';
          pre.style.borderRadius = 'var(--radius-md)';
          pre.style.background = 'var(--paper-dark-bg)';
          pre.style.color = 'var(--paper-dark-fg)';
          pre.style.fontFamily = 'var(--font-mono)';
          pre.style.fontSize = 'var(--text-xs)';
          pre.style.maxHeight = '160px';
          pre.style.overflow = 'auto';
          body.appendChild(pre);
        }

        const foot = el('div', 'acad-modal__foot');
        const cancelBtn = el('button', 'acad-mbtn acad-mbtn--ghost', 'Cancel');
        cancelBtn.type = 'button';
        cancelBtn.addEventListener('click', closeAll);
        const dlBtn = el(
          'button',
          'acad-mbtn acad-mbtn--primary',
          `Download ${selectedCols.length} Collection${selectedCols.length === 1 ? '' : 's'} (.json)`
        );
        dlBtn.type = 'button';
        dlBtn.disabled = selectedCols.length === 0;
        dlBtn.addEventListener('click', () => {
          triggerDownload(
            JSON.stringify(buildExportPayload(selectedCols), null, 2),
            `athenaeum_collections_${new Date().toISOString().slice(0, 10)}.json`
          );
        });
        foot.appendChild(cancelBtn);
        foot.appendChild(dlBtn);
        body.appendChild(foot);
      } else {
        // IMPORT TAB
        const modeBar = el('div');
        modeBar.style.display = 'flex';
        modeBar.style.gap = '8px';
        const fileTabBtn = el(
          'button',
          `acad-mbtn acad-mbtn--sm ${state.importInputType === 'file' ? 'acad-mbtn--primary' : ''}`,
          'File Upload (.json)'
        );
        fileTabBtn.type = 'button';
        fileTabBtn.addEventListener('click', () => {
          state.importInputType = 'file';
          render();
        });
        const pasteTabBtn = el(
          'button',
          `acad-mbtn acad-mbtn--sm ${state.importInputType === 'text' ? 'acad-mbtn--primary' : ''}`,
          'Paste Raw JSON'
        );
        pasteTabBtn.type = 'button';
        pasteTabBtn.addEventListener('click', () => {
          state.importInputType = 'text';
          render();
        });
        modeBar.appendChild(fileTabBtn);
        modeBar.appendChild(pasteTabBtn);
        body.appendChild(modeBar);

        const processFile = (file) => {
          if (!file) return;
          const reader = new FileReader();
          reader.onload = (ev) => {
            state.rawJson = String(ev.target?.result || '');
            state.fileName = file.name;
            state.validation = validateAndParseCollectionsJSON(state.rawJson);
            state.successMsg = null;
            render();
          };
          reader.readAsText(file);
        };

        if (state.importInputType === 'file') {
          const drop = el('div', 'acad-dropzone');
          const fileInput = document.createElement('input');
          fileInput.type = 'file';
          fileInput.accept = '.json,application/json';
          fileInput.style.display = 'none';
          fileInput.addEventListener('change', (e) => processFile(e.target.files?.[0]));
          drop.appendChild(fileInput);
          drop.appendChild(
            el(
              'div',
              '',
              state.fileName ? `Selected: ${state.fileName}` : 'Drop your collections JSON file here, or click to browse'
            )
          );
          drop.appendChild(el('div', 'acad-modal__sub', 'Supports Athenaeum export files, arrays, or single collection JSON'));
          drop.addEventListener('click', () => fileInput.click());
          drop.addEventListener('dragover', (e) => {
            e.preventDefault();
            drop.classList.add('is-dragging');
          });
          drop.addEventListener('dragleave', (e) => {
            e.preventDefault();
            drop.classList.remove('is-dragging');
          });
          drop.addEventListener('drop', (e) => {
            e.preventDefault();
            drop.classList.remove('is-dragging');
            processFile(e.dataTransfer?.files?.[0]);
          });
          body.appendChild(drop);
        } else {
          const ta = el('textarea', 'acad-mtextarea acad-mtextarea--mono');
          ta.rows = 6;
          ta.placeholder = '{\n  "collections": [\n    { "name": "Distributed Systems", "courseIds": ["mit-6-824"] }\n  ]\n}';
          ta.value = state.rawJson;
          ta.addEventListener('input', () => {
            state.rawJson = ta.value;
            state.validation = validateAndParseCollectionsJSON(ta.value);
            state.successMsg = null;
            renderValidationAndFooter(valSlot);
          });
          body.appendChild(ta);
        }

        const valSlot = el('div');
        valSlot.style.display = 'flex';
        valSlot.style.flexDirection = 'column';
        valSlot.style.gap = '12px';
        body.appendChild(valSlot);
        renderValidationAndFooter(valSlot);
      }
    }

    function renderValidationAndFooter(container) {
      container.innerHTML = '';
      if (state.validation) {
        if (state.validation.valid) {
          container.appendChild(
            el(
              'div',
              'acad-banner acad-banner--ok',
              `Valid Backup: Detected ${state.validation.collections.length} collection(s) with ${state.validation.totalCoursesCount} unique course references.`
            )
          );

          const stratGrid = el('div', 'acad-grid-2');
          [
            ['merge', 'Merge with Existing', 'Preserves current collections and merges matching names.'],
            ['replace', 'Replace All', 'Overwrites all existing collections with this backup.']
          ].forEach(([val, title, desc]) => {
            const lbl = el('label');
            lbl.style.padding = '10px 12px';
            lbl.style.borderRadius = 'var(--radius-md)';
            lbl.style.border = `1px solid ${state.importMode === val ? 'var(--accent)' : 'var(--border-hairline)'}`;
            lbl.style.background = state.importMode === val ? 'var(--accent-subtle)' : 'var(--bg-elevated)';
            lbl.style.cursor = 'pointer';
            lbl.style.display = 'flex';
            lbl.style.gap = '8px';
            const r = document.createElement('input');
            r.type = 'radio';
            r.name = 'acadImportMode';
            r.value = val;
            r.checked = state.importMode === val;
            r.addEventListener('change', () => {
              state.importMode = val;
              renderValidationAndFooter(container);
            });
            lbl.appendChild(r);
            const txt = el('div');
            const t = el('div', '', title);
            t.style.fontWeight = '600';
            t.style.fontSize = 'var(--text-sm)';
            txt.appendChild(t);
            txt.appendChild(el('div', 'acad-modal__sub', desc));
            lbl.appendChild(txt);
            stratGrid.appendChild(lbl);
          });
          container.appendChild(stratGrid);
        } else {
          container.appendChild(el('div', 'acad-banner acad-banner--err', `Invalid File: ${state.validation.error}`));
        }
      }

      if (state.successMsg) {
        container.appendChild(el('div', 'acad-banner acad-banner--ok', state.successMsg));
      }

      const foot = el('div', 'acad-modal__foot');
      const cancelBtn = el('button', 'acad-mbtn acad-mbtn--ghost', 'Cancel');
      cancelBtn.type = 'button';
      cancelBtn.addEventListener('click', closeAll);
      const impBtn = el(
        'button',
        'acad-mbtn acad-mbtn--primary',
        `Import ${state.validation?.collections?.length || 0} Collection(s)`
      );
      impBtn.type = 'button';
      impBtn.disabled = !state.validation?.valid;
      impBtn.addEventListener('click', async () => {
        if (!state.validation?.valid) return;
        const imported = state.validation.collections;
        const cb = opts.onImportCollections || opts.onImport;
        if (typeof cb === 'function') {
          await cb(imported, state.importMode);
        } else if (window.flipbook?.academy?.importCollections) {
          await window.flipbook.academy.importCollections(imported, state.importMode);
        }
        state.successMsg = `Successfully ${state.importMode === 'replace' ? 'replaced with' : 'imported'} ${imported.length} collection(s).`;
        renderValidationAndFooter(container);
        setTimeout(closeAll, 1100);
      });
      foot.appendChild(cancelBtn);
      foot.appendChild(impBtn);
      container.appendChild(foot);
    }

    render();
  }

  /* --------------------------------------------------------------------------
     4. AddCourseModal
     -------------------------------------------------------------------------- */
  function openAddCourse(opts = {}) {
    const dialog = createDialogShell(
      'acad-modal-dialog--md',
      'Add Course to Catalog',
      'Index a university video lecture series or online courseware',
      opts.onClose
    );

    const form = el('form', 'acad-modal__body');

    const row1 = el('div', 'acad-grid-2');
    const codeWrap = el('div');
    codeWrap.appendChild(el('label', 'acad-field-label', 'Course Code *'));
    const codeInput = el('input', 'acad-input acad-input--mono');
    codeInput.type = 'text';
    codeInput.required = true;
    codeInput.placeholder = 'e.g. MIT 6.042J';
    codeWrap.appendChild(codeInput);

    const instWrap = el('div');
    instWrap.appendChild(el('label', 'acad-field-label', 'Institution *'));
    const instSelect = el('select', 'acad-select');
    [
      ['MIT', 'MIT'],
      ['Stanford University', 'Stanford University'],
      ['Harvard University', 'Harvard University'],
      ['UC Berkeley', 'UC Berkeley'],
      ['Carnegie Mellon', 'Carnegie Mellon'],
      ['Caltech', 'Caltech'],
      ['University of Victoria', 'University of Victoria'],
      ['Independent / University', 'Independent University']
    ].forEach(([v, l]) => {
      const o = el('option', '', l);
      o.value = v;
      instSelect.appendChild(o);
    });
    instWrap.appendChild(instSelect);
    row1.appendChild(codeWrap);
    row1.appendChild(instWrap);
    form.appendChild(row1);

    const titleWrap = el('div');
    titleWrap.appendChild(el('label', 'acad-field-label', 'Course Title *'));
    const titleInput = el('input', 'acad-input');
    titleInput.type = 'text';
    titleInput.required = true;
    titleInput.placeholder = 'e.g. Mathematics for Computer Science';
    titleWrap.appendChild(titleInput);
    form.appendChild(titleWrap);

    const row2 = el('div', 'acad-grid-2');
    const catWrap = el('div');
    catWrap.appendChild(el('label', 'acad-field-label', 'Category *'));
    const catSelect = el('select', 'acad-select');
    [
      ['cs', 'Computer Science'],
      ['ai', 'Artificial Intelligence'],
      ['calculus', 'Calculus'],
      ['math', 'Mathematics'],
      ['physics', 'Physics & Astronomy'],
      ['chemistry', 'Chemistry & Biology'],
      ['robotics', 'Robotics'],
      ['engineering', 'Engineering']
    ].forEach(([v, l]) => {
      const o = el('option', '', l);
      o.value = v;
      catSelect.appendChild(o);
    });
    catWrap.appendChild(catSelect);

    const subWrap = el('div');
    subWrap.appendChild(el('label', 'acad-field-label', 'Subtopic'));
    const subInput = el('input', 'acad-input');
    subInput.type = 'text';
    subInput.placeholder = 'e.g. Discrete Math & Logic';
    subWrap.appendChild(subInput);
    row2.appendChild(catWrap);
    row2.appendChild(subWrap);
    form.appendChild(row2);

    const row3 = el('div', 'acad-grid-3');
    const diffWrap = el('div');
    diffWrap.appendChild(el('label', 'acad-field-label', 'Difficulty'));
    const diffSelect = el('select', 'acad-select');
    ['Introductory', 'Intermediate', 'Advanced'].forEach((d) => {
      const o = el('option', '', d);
      o.value = d;
      if (d === 'Intermediate') o.selected = true;
      diffSelect.appendChild(o);
    });
    diffWrap.appendChild(diffSelect);

    const hrsWrap = el('div');
    hrsWrap.appendChild(el('label', 'acad-field-label', 'Hours'));
    const hrsInput = el('input', 'acad-input acad-input--mono');
    hrsInput.type = 'number';
    hrsInput.value = '30';
    hrsWrap.appendChild(hrsInput);

    const lecWrap = el('div');
    lecWrap.appendChild(el('label', 'acad-field-label', 'Lectures'));
    const lecInput = el('input', 'acad-input acad-input--mono');
    lecInput.type = 'number';
    lecInput.value = '20';
    lecWrap.appendChild(lecInput);

    row3.appendChild(diffWrap);
    row3.appendChild(hrsWrap);
    row3.appendChild(lecWrap);
    form.appendChild(row3);

    const instrWrap = el('div');
    instrWrap.appendChild(el('label', 'acad-field-label', 'Instructor'));
    const instrInput = el('input', 'acad-input');
    instrInput.type = 'text';
    instrInput.placeholder = 'e.g. Prof. Albert R. Meyer';
    instrWrap.appendChild(instrInput);
    form.appendChild(instrWrap);

    const urlWrap = el('div');
    urlWrap.appendChild(el('label', 'acad-field-label', 'Course URL (Playlist, MIT OCW, or Course Portal) *'));
    const urlInput = el('input', 'acad-input acad-input--mono');
    urlInput.type = 'url';
    urlInput.required = true;
    urlInput.placeholder = 'https://ocw.mit.edu/courses/...';
    urlWrap.appendChild(urlInput);
    form.appendChild(urlWrap);

    const descWrap = el('div');
    const descHead = el('div');
    descHead.style.display = 'flex';
    descHead.style.justifyContent = 'space-between';
    descHead.appendChild(el('label', 'acad-field-label', 'Course Description'));
    const rtBadge = el('span', 'acad-modal__sub', '1 min read (0 words)');
    rtBadge.style.fontFamily = 'var(--font-mono)';
    descHead.appendChild(rtBadge);
    descWrap.appendChild(descHead);

    const descInput = el('textarea', 'acad-mtextarea');
    descInput.rows = 3;
    descInput.placeholder = 'Detailed curriculum overview, core themes, and analytical focus...';
    descInput.addEventListener('input', () => {
      const rt = calcReadingTime(descInput.value);
      rtBadge.textContent = `${rt.label} (${rt.wordCount} words)`;
    });
    descWrap.appendChild(descInput);
    form.appendChild(descWrap);

    const foot = el('div', 'acad-modal__foot');
    const cancelBtn = el('button', 'acad-mbtn acad-mbtn--ghost', 'Cancel');
    cancelBtn.type = 'button';
    cancelBtn.addEventListener('click', closeAll);
    const submitBtn = el('button', 'acad-mbtn acad-mbtn--primary', 'Index Course');
    submitBtn.type = 'submit';
    foot.appendChild(cancelBtn);
    foot.appendChild(submitBtn);
    form.appendChild(foot);

    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      const title = titleInput.value.trim();
      const sourceUrl = urlInput.value.trim();
      if (!title || !sourceUrl) return;

      const institution = instSelect.value;
      const category = catSelect.value;
      const subtopic = subInput.value.trim();

      const newCourse = {
        id: `custom-${Date.now()}`,
        code: codeInput.value.trim() || 'CUSTOM 101',
        title,
        description: descInput.value.trim() || `Course on ${subtopic || title} from ${institution}.`,
        category,
        subtopic: subtopic || 'General Studies',
        instructor: instrInput.value.trim() || 'Distinguished Faculty',
        institution,
        platform: institution.includes('MIT')
          ? 'MIT OCW'
          : institution.includes('Stanford')
          ? 'Stanford Online'
          : 'YouTube',
        difficulty: diffSelect.value,
        durationHours: Number(hrsInput.value) || 30,
        lectureCount: Number(lecInput.value) || 20,
        sourceUrl,
        thumbnailPattern:
          category === 'ai'
            ? 'ai-neural'
            : category === 'physics'
            ? 'quantum-wave'
            : category === 'calculus'
            ? 'calculus-curve'
            : category === 'math'
            ? 'linear-algebra'
            : 'algorithms-graph',
        prerequisites: ['Introductory university coursework'],
        learningOutcomes: [
          `Understand core principles and theoretical frameworks of ${subtopic || title}`,
          `Complete assignments and video lectures provided by ${institution}`,
          'Apply techniques to practical problem sets and systems'
        ],
        modules: [
          { id: 1, title: `${title}: Introductory Lecture`, duration: '50m', topic: subtopic || 'Foundations' },
          { id: 2, title: 'Core Theoretical Framework & Analysis', duration: '55m', topic: subtopic || 'Analysis' },
          { id: 3, title: 'Problem Solving & Advanced Invariants', duration: '52m', topic: subtopic || 'Advanced' }
        ],
        year: new Date().getFullYear(),
        language: 'English',
        rating: 4.9,
        viewsEstimate: 'Custom Entry',
        format: 'Curated Video Lectures',
        repoOrder: (opts.totalCoursesCount || 0) + 1,
        repoSource: 'custom'
      };

      const cb = opts.onAddCourse || opts.onCreate;
      if (typeof cb === 'function') {
        await cb(newCourse);
      } else if (window.flipbook?.academy?.createCourse) {
        await window.flipbook.academy.createCourse(newCourse);
      }
      closeAll();
    });

    dialog.appendChild(form);
    setTimeout(() => codeInput.focus(), 20);
  }

  window.AcademyModals = {
    openLearningPaths,
    openNewCollection,
    openExportImport,
    openAddCourse,
    closeAll,
    isOpen: () => Boolean(backdropEl)
  };
})();
