/* ============================================================================
   Journal Studio: Immersive Full-Screen Writing, Drawing & Multimedia Workspace.

   Integrates:
     - JournalSidebar (Notebooks, Collections, Pages, Contents, Search)
     - JournalPageRenderer (12 paper styles, grain, ruling, typography)
     - JournalEditorBlocks (Inline rich blocks, '/' slash menu, editable tables,
       handwriting fonts + size/color/rotation, undo/redo, auto-save)
     - JournalCanvasTools (Stylus/freehand drawing, shapes, sticky notes,
       drag/resize/rotate/z-layer, canvas undo/redo)
     - JournalMultimedia (Drag-and-drop media, links, offline LaTeX math, SVG diagrams)
     - Version History drawer + Flipbook 3D Page-Flip Reader handoff
   ========================================================================== */
(() => {
  'use strict';

  const M = () => (typeof window !== 'undefined' ? window.JournalModel : null);
  const R = () => (typeof window !== 'undefined' ? window.JournalPageRenderer : null);
  const EB = () => (typeof window !== 'undefined' ? window.JournalEditorBlocks : null);
  const CT = () => (typeof window !== 'undefined' ? window.JournalCanvasTools : null);
  const MM = () => (typeof window !== 'undefined' ? window.JournalMultimedia : null);
  const SB = () => (typeof window !== 'undefined' ? window.JournalSidebar : null);
  const toast = (msg, tone) => (typeof window !== 'undefined' && window.FB && window.FB.toast ? window.FB.toast(msg, tone) : null);

  const PAPER_OPTIONS = [
    ['ruled', 'Ruled'],
    ['dotted', 'Dotted'],
    ['grid', 'Grid'],
    ['parchment', 'Parchment'],
    ['vintage', 'Vintage'],
    ['blueprint', 'Blueprint'],
    ['scientific', 'Scientific'],
    ['plain', 'Plain'],
    ['aged', 'Aged'],
    ['cream', 'Cream'],
    ['kraft', 'Kraft'],
    ['black', 'Black']
  ];

  const FORMAT_OPTIONS = [
    ['a5', 'A5'],
    ['a4', 'A4'],
    ['letter', 'Letter'],
    ['square', 'Square'],
    ['wide', 'Wide']
  ];

  const FONT_OPTIONS = [
    ['serif', 'Serif'],
    ['sans', 'Sans'],
    ['mono', 'Mono'],
    ['handwriting-caveat', 'Caveat'],
    ['handwriting-kalam', 'Kalam'],
    ['handwriting-patrick', 'Patrick Hand'],
    ['handwriting-architect', 'Architects']
  ];

  const THEME_CYCLE = ['paper', 'light', 'dark'];
  const THEME_LABELS = { paper: 'Paper', light: 'Light', dark: 'Dark' };

  function ensureStudioStyles() {
    if (typeof document === 'undefined' || document.getElementById('jstudio-inline-styles')) return;
    const style = document.createElement('style');
    style.id = 'jstudio-inline-styles';
    style.textContent = `
      .jstudio[data-theme='paper'] {
        background: #efe8d8;
        color: #23201c;
      }
      .jstudio[data-theme='paper'] .jstudio__toolbar,
      .jstudio[data-theme='paper'] .jstudio__footer,
      .jstudio[data-theme='paper'] .jstudio__history-drawer {
        background: rgba(250, 245, 235, 0.92);
      }
      .jstudio__rot-wrap {
        display: inline-flex;
        align-items: center;
        gap: 4px;
        padding: 0 4px;
        font-size: 11px;
      }
      .jstudio__rot-slider {
        width: 64px;
        accent-color: var(--accent, #8a6a3f);
        cursor: pointer;
      }
      .jstudio__rot-val {
        min-width: 32px;
        text-align: right;
        font-variant-numeric: tabular-nums;
        font-size: 11px;
      }
      .jstudio__size-input {
        width: 48px;
        height: 26px;
        padding: 0 4px;
        font-size: 11px;
        text-align: center;
      }
      .jstudio__popover-backdrop {
        position: fixed;
        inset: 0;
        z-index: 1600;
        background: rgba(15, 13, 10, 0.36);
        backdrop-filter: blur(2px);
        display: flex;
        align-items: center;
        justify-content: center;
        padding: 16px;
      }
      .jstudio__popover {
        width: min(440px, 100%);
        border-radius: 12px;
        border: 1px solid var(--border-hairline, rgba(0, 0, 0, 0.14));
        background: var(--lv-surface-raised, #faf7f0);
        color: var(--fg-primary, #23201c);
        box-shadow: 0 22px 48px rgba(0, 0, 0, 0.24);
        padding: 14px 16px;
        display: flex;
        flex-direction: column;
        gap: 10px;
      }
      .jstudio[data-theme='dark'] .jstudio__popover {
        background: #1f2128;
        color: #ece8df;
        border-color: rgba(255, 255, 255, 0.14);
      }
      .jstudio__popover-head {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 8px;
      }
      .jstudio__popover-title {
        font-size: 13.5px;
        font-weight: 600;
        margin: 0;
      }
      .jstudio__popover-body {
        display: flex;
        flex-direction: column;
        gap: 8px;
      }
      .jstudio__popover-row {
        display: flex;
        gap: 8px;
        align-items: center;
      }
      .jstudio__popover-row > label {
        flex: 1;
        display: flex;
        flex-direction: column;
        gap: 3px;
        font-size: 11px;
        font-weight: 600;
      }
      .jstudio__popover-chips {
        display: flex;
        flex-wrap: wrap;
        gap: 4px;
      }
      .jstudio__popover-preview {
        min-height: 54px;
        max-height: 180px;
        overflow: auto;
        padding: 8px 10px;
        border-radius: 8px;
        border: 1px dashed var(--border-hairline, rgba(0, 0, 0, 0.16));
        background: rgba(255, 255, 255, 0.55);
        display: flex;
        align-items: center;
        justify-content: center;
      }
      .jstudio[data-theme='dark'] .jstudio__popover-preview {
        background: rgba(255, 255, 255, 0.05);
        border-color: rgba(255, 255, 255, 0.14);
      }
      .jstudio__popover-actions {
        display: flex;
        justify-content: flex-end;
        gap: 6px;
        margin-top: 4px;
      }
      .jstudio__history-form {
        display: flex;
        gap: 4px;
        align-items: center;
      }
      .jstudio__history-form input {
        flex: 1;
        min-width: 0;
        height: 26px;
        font-size: 11.5px;
      }
      .jstudio__zoom-btn {
        min-width: 44px;
        font-variant-numeric: tabular-nums;
      }
    `;
    document.head.appendChild(style);
  }

  function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text != null) node.textContent = text;
    return node;
  }

  function btn(label, className, onClick, title) {
    const node = el('button', className || 'jbtn jbtn--small', label);
    node.type = 'button';
    if (title) {
      node.title = title;
      node.setAttribute('aria-label', title);
    }
    node.addEventListener('click', onClick);
    return node;
  }

  function clamp(v, min, max, fallback) {
    const n = Number(v);
    if (!Number.isFinite(n)) return fallback;
    return Math.min(max, Math.max(min, n));
  }

  function create(options = {}) {
    const {
      container,
      api,
      journalId,
      initialPage = 1,
      getJournals,
      onClose,
      onOpenReader,
      onNewJournal,
      onDocUpdated
    } = options;

    ensureStudioStyles();

    let doc = null;
    let pageNumber = Math.max(1, Number(initialPage) || 1);
    let activeTool = 'select';
    let strokeColor = '#1e293b';
    let strokeWidth = 2.5;
    let strokeOpacity = 1;
    let activeFont = 'serif';
    let activeFontSize = 15;
    let activeTextColor = '#23201c';
    let activeRotation = 0;
    let sidebarOpen = true;
    let historyOpen = false;
    let fullscreen = false;
    let themeMode = 'paper'; // 'paper' | 'light' | 'dark'
    let zoom = 1;
    let snapshots = [];

    let sidebarCtrl = null;
    let canvasCtrl = null;
    let editorSession = null;
    let autoSaver = null;
    let stageEl = null;
    let pageCanvas = null;
    let embedLayer = null;
    let blockOverlay = null;
    let statusBadge = null;
    let historyDrawer = null;
    let rootEl = null;
    let pageIndicatorEl = null;
    let zoomLabelBtn = null;
    let undoBtn = null;
    let redoBtn = null;
    let themeBtn = null;
    let fullscreenBtn = null;
    let sidebarToggleBtn = null;
    let historyToggleBtn = null;
    let activePopover = null;
    let toolButtons = new Map();

    // Unified undo/redo source tracking across editorSession and canvasCtrl
    let undoSources = [];
    let redoSources = [];
    let suppressHistoryTrack = false;

    function currentPage() {
      if (!doc || !Array.isArray(doc.pages)) return null;
      const idx = Math.max(0, Math.min(doc.pages.length - 1, pageNumber - 1));
      return doc.pages[idx] || null;
    }

    function updateStatusBadge(next) {
      if (!statusBadge) return;
      const labels = { saved: 'Saved', saving: 'Saving…', dirty: 'Unsaved', error: 'Save error' };
      statusBadge.textContent = labels[next] || 'Saved';
      statusBadge.dataset.status = next || 'saved';
    }

    function updateUndoRedoButtons() {
      const editorCanUndo = Boolean(editorSession && editorSession.canUndo && editorSession.canUndo());
      const canvasCanUndo = Boolean(canvasCtrl && typeof canvasCtrl.canUndo === 'function' && canvasCtrl.canUndo());
      const editorCanRedo = Boolean(editorSession && editorSession.canRedo && editorSession.canRedo());
      const canvasCanRedo = Boolean(canvasCtrl && typeof canvasCtrl.canRedo === 'function' && canvasCtrl.canRedo());

      if (undoBtn) undoBtn.disabled = !(editorCanUndo || canvasCanUndo);
      if (redoBtn) redoBtn.disabled = !(editorCanRedo || canvasCanRedo);
    }

    async function persistCurrentPage() {
      if (!doc || !api()) return;
      const page = currentPage();
      if (!page) return;
      updateStatusBadge('saving');
      try {
        const updated = await api().updatePage(doc.id, pageNumber, page);
        if (updated && updated.pages) {
          doc = updated;
        }
        updateStatusBadge('saved');
        if (window.TabManager && window.TabManager.reloadDocument) {
          window.TabManager.reloadDocument(`journal:${doc.id}`);
        }
        if (typeof onDocUpdated === 'function') onDocUpdated(doc);
        if (sidebarCtrl) sidebarCtrl.render();
      } catch (err) {
        updateStatusBadge('error');
        toast('Auto-save failed: ' + (err && err.message ? err.message : String(err)), { kind: 'error' });
      }
    }

    function scheduleSave() {
      updateStatusBadge('dirty');
      if (autoSaver) autoSaver.markDirty();
      else void persistCurrentPage();
      updateUndoRedoButtons();
    }

    function recordSource(source) {
      if (suppressHistoryTrack) return;
      undoSources.push(source);
      if (undoSources.length > 200) undoSources.shift();
      redoSources = [];
      updateUndoRedoButtons();
    }

    function syncPageFromEditor(nextPage) {
      const page = currentPage();
      if (!page || !nextPage) return;
      page.text = Array.isArray(nextPage.text) ? nextPage.text : [];
      page.tables = Array.isArray(nextPage.tables) ? nextPage.tables : [];
    }

    function performUndo() {
      const top = undoSources[undoSources.length - 1];
      const editorCan = Boolean(editorSession && editorSession.canUndo && editorSession.canUndo());
      const canvasCan = Boolean(canvasCtrl && typeof canvasCtrl.canUndo === 'function' && canvasCtrl.canUndo());

      suppressHistoryTrack = true;
      try {
        if ((top === 'canvas' || !editorCan) && canvasCan) {
          const ok = canvasCtrl.undo();
          if (ok !== false) {
            if (top === 'canvas') undoSources.pop();
            redoSources.push('canvas');
            scheduleSave();
            paintPage();
            return true;
          }
        }
        if (editorCan) {
          const prev = editorSession.undo();
          if (prev) {
            syncPageFromEditor(prev);
            if (top === 'editor') undoSources.pop();
            redoSources.push('editor');
            scheduleSave();
            paintPage();
            return true;
          }
        }
      } finally {
        suppressHistoryTrack = false;
        updateUndoRedoButtons();
      }
      return false;
    }

    function performRedo() {
      const top = redoSources[redoSources.length - 1];
      const editorCan = Boolean(editorSession && editorSession.canRedo && editorSession.canRedo());
      const canvasCan = Boolean(canvasCtrl && typeof canvasCtrl.canRedo === 'function' && canvasCtrl.canRedo());

      suppressHistoryTrack = true;
      try {
        if ((top === 'canvas' || !editorCan) && canvasCan) {
          const ok = canvasCtrl.redo();
          if (ok !== false) {
            if (top === 'canvas') redoSources.pop();
            undoSources.push('canvas');
            scheduleSave();
            paintPage();
            return true;
          }
        }
        if (editorCan) {
          const next = editorSession.redo();
          if (next) {
            syncPageFromEditor(next);
            if (top === 'editor') redoSources.pop();
            undoSources.push('editor');
            scheduleSave();
            paintPage();
            return true;
          }
        }
      } finally {
        suppressHistoryTrack = false;
        updateUndoRedoButtons();
      }
      return false;
    }

    function setActiveTool(toolId) {
      activeTool = toolId;
      if (canvasCtrl) canvasCtrl.setTool(toolId);
      for (const [id, tBtn] of toolButtons.entries()) {
        tBtn.classList.toggle('is-active', id === toolId);
      }
    }

    function paintPage(turnDirection = null) {
      if (!doc || !pageCanvas || !R() || !M()) return;
      const page = currentPage();
      if (!page) return;

      const format = M().formatOf(doc.format);
      const baseWidth = Math.round(620 * zoom);
      const baseHeight = Math.round(baseWidth * (format.height / format.width));
      const dpr = Math.min(window.devicePixelRatio || 1, 2);

      pageCanvas.width = Math.round(baseWidth * dpr);
      pageCanvas.height = Math.round(baseHeight * dpr);
      pageCanvas.style.width = `${baseWidth}px`;
      pageCanvas.style.height = `${baseHeight}px`;

      if (stageEl) {
        stageEl.style.width = `${baseWidth}px`;
        stageEl.style.height = `${baseHeight}px`;
        if (turnDirection) {
          stageEl.classList.remove('is-turning-next', 'is-turning-prev');
          void stageEl.offsetWidth;
          stageEl.classList.add(turnDirection === 'next' ? 'is-turning-next' : 'is-turning-prev');
        }
      }

      const ctx = pageCanvas.getContext('2d');
      if (ctx) {
        // When editorSession is mounted on blockOverlay, it renders interactive
        // text blocks and tables directly on the stage; omit them from canvas paint
        // to avoid double-rendering while keeping them in doc.pages for thumbnails & reader.
        const canvasPage = editorSession
          ? { ...page, paper: page.paper || doc.paper, text: [], tables: [] }
          : { ...page, paper: page.paper || doc.paper };

        R().draw(ctx, {
          page: canvasPage,
          index: pageNumber - 1,
          width: pageCanvas.width,
          height: pageCanvas.height
        });
      }

      if (canvasCtrl) {
        canvasCtrl.redraw();
      }
      if (zoomLabelBtn) {
        zoomLabelBtn.textContent = `${Math.round(zoom * 100)}%`;
      }
      renderEmbeds();
      renderInteractiveFallbackBlocks();
      updateUndoRedoButtons();
    }

    function renderEmbeds() {
      if (!embedLayer || !doc) return;
      embedLayer.replaceChildren();
      const page = currentPage();
      if (!page || !Array.isArray(page.embeds) || !MM()) return;
      for (const embed of page.embeds) {
        const frame = MM().renderEmbedFrame(embed, {
          onNavigatePage: (targetPage) => goToPage(targetPage),
          onOpenPdf: (bookOrPath) => {
            if (window.Reader && window.Reader.openBook) void window.Reader.openBook(bookOrPath);
          },
          onUpdate: (patch) => {
            Object.assign(embed, patch);
            scheduleSave();
            paintPage();
          },
          onBringForward: () => {
            embed.zIndex = Math.min(1000, (Number(embed.zIndex) || 10) + 1);
            scheduleSave();
            paintPage();
          },
          onSendBackward: () => {
            embed.zIndex = Math.max(1, (Number(embed.zIndex) || 10) - 1);
            scheduleSave();
            paintPage();
          },
          onDelete: () => {
            page.embeds = (page.embeds || []).filter((e) => e.id !== embed.id);
            scheduleSave();
            paintPage();
          }
        });
        if (frame) embedLayer.appendChild(frame);
      }
    }

    function renderInteractiveFallbackBlocks() {
      // Only needed if JournalEditorBlocks is unavailable; when editorSession is mounted,
      // editorSession owns blockOverlay and renders all blocks/tables/slash-menu/checklists.
      if (editorSession || !blockOverlay || !doc) return;
      blockOverlay.replaceChildren();
      const page = currentPage();
      if (!page) return;
      for (const block of page.text || []) {
        if (block.style === 'list' && block.listKind === 'check') {
          const cb = el('button', `jstudio__check${block.checked ? ' is-checked' : ''}`, block.checked ? '✓' : '');
          cb.type = 'button';
          cb.style.left = `${(block.x ?? 0.08) * 100}%`;
          cb.style.top = `${(block.y ?? 0.1) * 100}%`;
          cb.title = 'Toggle checklist item';
          cb.addEventListener('click', (e) => {
            e.stopPropagation();
            block.checked = !block.checked;
            scheduleSave();
            paintPage();
          });
          blockOverlay.appendChild(cb);
        }
      }
    }

    function attachEditorSession() {
      if (!blockOverlay || !EB()) return;
      if (editorSession) editorSession.destroy();
      const page = currentPage();
      editorSession = EB().createSession({
        container: blockOverlay,
        page,
        showToolbar: true,
        onChange: (nextPage) => {
          syncPageFromEditor(nextPage);
          recordSource('editor');
          scheduleSave();
        }
      });
    }

    function attachCanvasOverlay() {
      if (!stageEl || !CT()) return;
      if (canvasCtrl) canvasCtrl.destroy();
      const page = currentPage();
      canvasCtrl = CT().attachOverlay(stageEl, {
        page,
        tool: activeTool,
        color: strokeColor,
        width: strokeWidth,
        opacity: strokeOpacity,
        onChange: () => {
          recordSource('canvas');
          scheduleSave();
          paintPage();
        }
      });
    }

    async function goToPage(nextPage) {
      if (!doc) return;
      const clamped = Math.max(1, Math.min(doc.pageCount || doc.pages.length || 1, Math.round(Number(nextPage) || 1)));
      if (clamped === pageNumber) return;
      const dir = clamped > pageNumber ? 'next' : 'prev';
      if (autoSaver && autoSaver.isDirty()) await autoSaver.flush();

      pageNumber = clamped;
      undoSources = [];
      redoSources = [];

      const page = currentPage();
      if (editorSession) {
        editorSession.setPage(page, { recordHistory: false });
      }
      if (canvasCtrl) {
        canvasCtrl.setPage(page);
      }
      paintPage(dir);
      if (sidebarCtrl) sidebarCtrl.render();
      updatePageIndicator();
      updateUndoRedoButtons();
    }

    function updatePageIndicator() {
      if (!pageIndicatorEl || !doc) return;
      pageIndicatorEl.textContent = `Page ${pageNumber} of ${doc.pages.length}`;
    }

    // --------------------- Accessible In-App Popovers ---------------------

    function closePopover() {
      if (activePopover && activePopover.parentNode) {
        activePopover.parentNode.removeChild(activePopover);
      }
      activePopover = null;
    }

    function openPopover({ title, buildBody, submitLabel = 'Insert', onSubmit }) {
      closePopover();
      const backdrop = el('div', 'jstudio__popover-backdrop');
      backdrop.setAttribute('role', 'dialog');
      backdrop.setAttribute('aria-modal', 'true');
      backdrop.setAttribute('aria-label', title);

      const card = el('form', 'jstudio__popover');
      const head = el('div', 'jstudio__popover-head');
      head.appendChild(el('h3', 'jstudio__popover-title', title));
      head.appendChild(btn('×', 'jbtn jbtn--tiny', closePopover, 'Close'));
      card.appendChild(head);

      const body = el('div', 'jstudio__popover-body');
      buildBody(body);
      card.appendChild(body);

      const actions = el('div', 'jstudio__popover-actions');
      actions.appendChild(btn('Cancel', 'jbtn jbtn--small', closePopover));
      const submitBtn = el('button', 'jbtn jbtn--small jbtn--primary', submitLabel);
      submitBtn.type = 'submit';
      actions.appendChild(submitBtn);
      card.appendChild(actions);

      card.addEventListener('submit', (e) => {
        e.preventDefault();
        const ok = onSubmit();
        if (ok !== false) closePopover();
      });
      backdrop.addEventListener('pointerdown', (e) => {
        if (e.target === backdrop) closePopover();
      });
      backdrop.addEventListener('keydown', (e) => {
        if (e.key === 'Escape') {
          e.preventDefault();
          e.stopPropagation();
          closePopover();
        }
      });

      backdrop.appendChild(card);
      (rootEl || document.body).appendChild(backdrop);
      activePopover = backdrop;

      const firstInput = card.querySelector('input, textarea, select');
      if (firstInput) firstInput.focus();
    }

    // --------------------- Block & Multimedia Insertion -------------------

    function focusBlockOnStage(blockId) {
      if (!blockOverlay || !blockId) return;
      requestAnimationFrame(() => {
        const ta = blockOverlay.querySelector(`[data-jeb-id="${blockId}"] textarea`);
        if (ta) ta.focus();
      });
    }

    function insertTextBlock(style = 'body', isHandwriting = false) {
      const page = currentPage();
      if (!page) return;
      setActiveTool('select');

      const fontFamily = isHandwriting && (activeFont === 'serif' || activeFont === 'sans' || activeFont === 'mono')
        ? 'handwriting-caveat'
        : activeFont;
      const defaults = {
        style: isHandwriting ? 'handwriting' : style,
        text: '',
        size: style === 'heading' ? Math.max(20, activeFontSize + 6) : activeFontSize,
        fontFamily,
        color: activeTextColor,
        rotation: activeRotation,
        listKind: style === 'list' ? 'check' : null,
        calloutTone: style === 'callout' ? 'note' : undefined
      };

      if (editorSession) {
        const created = editorSession.addBlock(defaults);
        if (created && created.id) focusBlockOnStage(created.id);
        return;
      }

      if (!Array.isArray(page.text)) page.text = [];
      const yOffset = Math.min(0.82, 0.12 + page.text.length * 0.075);
      page.text.push({
        id: `txt_${Date.now().toString(36)}`,
        x: 0.08,
        y: yOffset,
        w: 0.84,
        h: 0.08,
        zIndex: 10 + page.text.length,
        ...defaults,
        text: style === 'heading' ? 'Heading' : 'New note'
      });
      scheduleSave();
      paintPage();
    }

    function openTablePopover() {
      const page = currentPage();
      if (!page) return;
      setActiveTool('select');

      let rowsInput, colsInput, headerChk, styleSel;
      openPopover({
        title: 'Insert Table',
        submitLabel: 'Insert Table',
        buildBody(body) {
          const row1 = el('div', 'jstudio__popover-row');
          const rLbl = el('label', null, 'Rows (1–12)');
          rowsInput = el('input', 'jfield__input');
          rowsInput.type = 'number';
          rowsInput.min = '1';
          rowsInput.max = '12';
          rowsInput.value = '3';
          rLbl.appendChild(rowsInput);

          const cLbl = el('label', null, 'Columns (1–8)');
          colsInput = el('input', 'jfield__input');
          colsInput.type = 'number';
          colsInput.min = '1';
          colsInput.max = '8';
          colsInput.value = '3';
          cLbl.appendChild(colsInput);
          row1.append(rLbl, cLbl);
          body.appendChild(row1);

          const row2 = el('div', 'jstudio__popover-row');
          const sLbl = el('label', null, 'Table Style');
          styleSel = el('select', 'jfield__input');
          for (const [val, lbl] of [['bordered', 'Bordered'], ['minimal', 'Minimal'], ['striped', 'Striped']]) {
            const opt = el('option', null, lbl);
            opt.value = val;
            styleSel.appendChild(opt);
          }
          sLbl.appendChild(styleSel);

          const hLbl = el('label', null, 'Header Row');
          headerChk = el('input');
          headerChk.type = 'checkbox';
          headerChk.checked = true;
          hLbl.appendChild(headerChk);
          row2.append(sLbl, hLbl);
          body.appendChild(row2);
        },
        onSubmit() {
          const rows = clamp(rowsInput.value, 1, 12, 3);
          const cols = clamp(colsInput.value, 1, 8, 3);
          const headerRow = Boolean(headerChk.checked);
          const style = styleSel.value || 'bordered';

          if (editorSession) {
            editorSession.addTable({ rows, cols, headerRow, style, rotation: activeRotation });
            return true;
          }

          const matrix = Array.from({ length: rows }, (_, r) =>
            Array.from({ length: cols }, (_, c) => (r === 0 && headerRow ? `Col ${c + 1}` : ''))
          );
          if (!Array.isArray(page.tables)) page.tables = [];
          page.tables.push({
            id: `tbl_${Date.now().toString(36)}`,
            x: 0.08,
            y: 0.25,
            w: 0.84,
            h: Math.min(0.45, 0.06 * rows + 0.04),
            rows: matrix,
            headerRow,
            style,
            rotation: activeRotation,
            zIndex: 15
          });
          scheduleSave();
          paintPage();
          return true;
        }
      });
    }

    function openMathPopover() {
      const page = currentPage();
      if (!page || !MM()) return;
      setActiveTool('select');

      let latexInput, previewEl;
      const updatePreview = () => {
        if (!previewEl) return;
        const val = (latexInput.value || '').trim();
        previewEl.innerHTML = val ? MM().renderMathToHtml(val) : '<span style="opacity:0.55">Preview</span>';
      };

      openPopover({
        title: 'Insert Math Equation (LaTeX)',
        submitLabel: 'Insert Equation',
        buildBody(body) {
          const chips = el('div', 'jstudio__popover-chips');
          for (const [lbl, tex] of [
            ['E = mc²', 'E = mc^2'],
            ['Fraction', '\\frac{a}{b}'],
            ['Quadratic', '\\frac{-b \\pm \\sqrt{b^2-4ac}}{2a}'],
            ['Sum', '\\sum_{i=1}^{n} i^2'],
            ['Integral', '\\int_{0}^{\\infty} e^{-x} dx']
          ]) {
            chips.appendChild(
              btn(lbl, 'jbtn jbtn--tiny', () => {
                latexInput.value = tex;
                updatePreview();
                latexInput.focus();
              })
            );
          }
          body.appendChild(chips);

          latexInput = el('textarea', 'jfield__input');
          latexInput.rows = 3;
          latexInput.value = 'E = mc^2';
          latexInput.placeholder = 'Enter LaTeX equation…';
          latexInput.addEventListener('input', updatePreview);
          body.appendChild(latexInput);

          previewEl = el('div', 'jstudio__popover-preview');
          body.appendChild(previewEl);
          updatePreview();
        },
        onSubmit() {
          const latex = (latexInput.value || '').trim();
          if (!latex) return false;
          if (!Array.isArray(page.embeds)) page.embeds = [];
          MM().insertMath(latex, {
            x: 0.12,
            y: 0.3,
            w: 0.48,
            h: 0.14,
            onInsert: (embed) => page.embeds.push(embed)
          });
          scheduleSave();
          paintPage();
          return true;
        }
      });
    }

    function openDiagramPopover() {
      const page = currentPage();
      if (!page || !MM()) return;
      setActiveTool('select');

      let typeSel, titleInput, specInput, previewEl;
      const defaultSpecText = {
        flowchart: 'Observe, Hypothesize, Verify',
        plot: 'Math.sin(x) * 2',
        schematic: 'Input, Process, Output'
      };

      const buildSpec = () => {
        const kind = typeSel.value;
        const title = (titleInput.value || '').trim() || (kind === 'plot' ? 'Function Plot' : kind === 'schematic' ? 'System Schematic' : 'Process Flow');
        const raw = (specInput.value || '').trim();
        if (kind === 'plot') {
          return { type: 'plot', title, fn: raw || 'Math.sin(x) * 2', xMin: -6, xMax: 6 };
        }
        const parts = (raw || defaultSpecText[kind]).split(',').map((s) => s.trim()).filter(Boolean);
        if (kind === 'schematic') {
          return {
            type: 'schematic',
            title,
            components: parts.map((label, i) => ({ label, x: 40 + i * 110, y: 80 }))
          };
        }
        const nodes = parts.map((label, i) => ({
          id: `n${i}`,
          label,
          x: 36 + (i % 3) * 125,
          y: 30 + Math.floor(i / 3) * 90
        }));
        const edges = nodes.slice(0, -1).map((n, i) => ({ from: n.id, to: nodes[i + 1].id }));
        return { type: 'flowchart', title, nodes, edges };
      };

      const updatePreview = () => {
        if (!previewEl) return;
        previewEl.innerHTML = MM().renderDiagramToSvg(buildSpec(), { width: 320, height: 150 });
      };

      openPopover({
        title: 'Insert Scientific Diagram',
        submitLabel: 'Insert Diagram',
        buildBody(body) {
          const row = el('div', 'jstudio__popover-row');
          const tLbl = el('label', null, 'Diagram Type');
          typeSel = el('select', 'jfield__input');
          for (const [val, lbl] of [['flowchart', 'Flowchart'], ['plot', 'Function Plot'], ['schematic', 'Schematic']]) {
            const opt = el('option', null, lbl);
            opt.value = val;
            typeSel.appendChild(opt);
          }
          tLbl.appendChild(typeSel);

          const nLbl = el('label', null, 'Title');
          titleInput = el('input', 'jfield__input');
          titleInput.type = 'text';
          titleInput.value = 'Process Flow';
          nLbl.appendChild(titleInput);
          row.append(tLbl, nLbl);
          body.appendChild(row);

          const sLbl = el('label', null, 'Steps / Expression');
          sLbl.style.fontSize = '11px';
          sLbl.style.fontWeight = '600';
          specInput = el('input', 'jfield__input');
          specInput.type = 'text';
          specInput.value = defaultSpecText.flowchart;
          sLbl.appendChild(specInput);
          body.appendChild(sLbl);

          typeSel.addEventListener('change', () => {
            specInput.value = defaultSpecText[typeSel.value] || '';
            if (typeSel.value === 'plot') titleInput.value = 'Function Plot';
            else if (typeSel.value === 'schematic') titleInput.value = 'System Schematic';
            else titleInput.value = 'Process Flow';
            updatePreview();
          });
          titleInput.addEventListener('input', updatePreview);
          specInput.addEventListener('input', updatePreview);

          previewEl = el('div', 'jstudio__popover-preview');
          body.appendChild(previewEl);
          updatePreview();
        },
        onSubmit() {
          const spec = buildSpec();
          if (!Array.isArray(page.embeds)) page.embeds = [];
          MM().insertDiagram(spec, {
            x: 0.12,
            y: 0.32,
            w: 0.56,
            h: 0.28,
            onInsert: (embed) => page.embeds.push(embed)
          });
          scheduleSave();
          paintPage();
          return true;
        }
      });
    }

    function openLinkPopover() {
      const page = currentPage();
      if (!page || !MM()) return;
      setActiveTool('select');

      let kindSel, targetInput, labelInput;
      openPopover({
        title: 'Insert Link or Page Reference',
        submitLabel: 'Insert Link',
        buildBody(body) {
          const kLbl = el('label', null, 'Link Type');
          kLbl.style.fontSize = '11px';
          kLbl.style.fontWeight = '600';
          kindSel = el('select', 'jfield__input');
          for (const [val, lbl] of [['page', 'Internal Page (#page=N)'], ['url', 'External URL (https://…)']]) {
            const opt = el('option', null, lbl);
            opt.value = val;
            kindSel.appendChild(opt);
          }
          kLbl.appendChild(kindSel);
          body.appendChild(kLbl);

          const tLbl = el('label', null, 'Target');
          tLbl.style.fontSize = '11px';
          tLbl.style.fontWeight = '600';
          targetInput = el('input', 'jfield__input');
          targetInput.type = 'text';
          targetInput.value = `#page=${Math.min(doc.pages.length, pageNumber + 1)}`;
          targetInput.placeholder = '#page=2 or https://example.com';
          tLbl.appendChild(targetInput);
          body.appendChild(tLbl);

          const lLbl = el('label', null, 'Label (optional)');
          lLbl.style.fontSize = '11px';
          lLbl.style.fontWeight = '600';
          labelInput = el('input', 'jfield__input');
          labelInput.type = 'text';
          labelInput.placeholder = 'e.g. See Appendix';
          lLbl.appendChild(labelInput);
          body.appendChild(lLbl);

          kindSel.addEventListener('change', () => {
            if (kindSel.value === 'url') {
              targetInput.value = 'https://';
              targetInput.placeholder = 'https://example.com';
            } else {
              targetInput.value = `#page=${Math.min(doc.pages.length, pageNumber + 1)}`;
              targetInput.placeholder = '#page=2';
            }
          });
        },
        onSubmit() {
          let raw = (targetInput.value || '').trim();
          if (!raw) return false;
          if (kindSel.value === 'page' && /^\d+$/.test(raw)) {
            raw = `#page=${raw}`;
          }
          const title = (labelInput.value || '').trim() || undefined;
          if (!Array.isArray(page.embeds)) page.embeds = [];
          MM().insertLink(raw, {
            title,
            x: 0.12,
            y: 0.25,
            onInsert: (embed) => page.embeds.push(embed)
          });
          scheduleSave();
          paintPage();
          return true;
        }
      });
    }

    function triggerFileInsert(accept = 'image/*,video/*,audio/*,.pdf,.txt,.md') {
      const page = currentPage();
      if (!page || !MM() || !doc) return;
      const input = document.createElement('input');
      input.type = 'file';
      input.accept = accept;
      input.addEventListener('change', async () => {
        const file = input.files && input.files[0];
        if (!file) return;
        try {
          if (!Array.isArray(page.embeds)) page.embeds = [];
          await MM().insertFile(file, {
            journalId: doc.id,
            onInsert: (embed) => page.embeds.push(embed)
          });
          scheduleSave();
          paintPage();
          toast(`Inserted ${file.name}`);
        } catch (err) {
          toast('Could not insert file: ' + (err && err.message ? err.message : String(err)), { kind: 'error' });
        }
      });
      input.click();
    }

    async function loadSnapshots() {
      if (!doc || !api() || !api().history) return;
      try {
        const res = await api().history.list(doc.id);
        snapshots = Array.isArray(res) ? res : (res && res.snapshots) || [];
      } catch (_) {
        snapshots = [];
      }
      renderHistoryDrawer();
    }

    function renderHistoryDrawer() {
      if (!historyDrawer) return;
      historyDrawer.hidden = !historyOpen;
      if (historyToggleBtn) historyToggleBtn.classList.toggle('is-active', historyOpen);
      if (!historyOpen) return;
      historyDrawer.replaceChildren();

      const head = el('div', 'jstudio__drawer-head');
      head.appendChild(el('strong', null, 'Version History'));
      head.appendChild(
        btn('×', 'jbtn jbtn--tiny', () => {
          historyOpen = false;
          renderHistoryDrawer();
        }, 'Close history drawer')
      );
      historyDrawer.appendChild(head);

      // Inline snapshot form (no window.prompt)
      const form = el('form', 'jstudio__history-form');
      const snapInput = el('input', 'jfield__input');
      snapInput.type = 'text';
      snapInput.placeholder = `Checkpoint ${new Date().toLocaleTimeString()}`;
      snapInput.setAttribute('aria-label', 'Snapshot label');
      const saveSnapBtn = el('button', 'jbtn jbtn--tiny jbtn--primary', 'Save');
      saveSnapBtn.type = 'submit';
      form.append(snapInput, saveSnapBtn);
      form.addEventListener('submit', async (e) => {
        e.preventDefault();
        if (!doc || !api().history) return;
        if (autoSaver && autoSaver.isDirty()) await autoSaver.flush();
        const label = (snapInput.value || '').trim() || `Checkpoint ${new Date().toLocaleTimeString()}`;
        await api().history.save(doc.id, label);
        snapInput.value = '';
        await loadSnapshots();
        toast('Snapshot saved');
      });
      historyDrawer.appendChild(form);

      const list = el('div', 'jstudio__history-list');
      if (!snapshots.length) {
        list.appendChild(el('p', 'jsidebar__empty', 'No saved snapshots yet.'));
      } else {
        for (const snap of snapshots) {
          const row = el('div', 'jstudio__history-item');
          const info = el('div', 'jstudio__history-info');
          info.appendChild(el('div', 'jstudio__history-label', snap.label || 'Snapshot'));
          info.appendChild(el('div', 'jstudio__history-meta', `${new Date(snap.createdAt).toLocaleString()} · ${snap.pageCount || 1}p`));
          row.appendChild(info);
          row.appendChild(
            btn('Restore', 'jbtn jbtn--tiny', async () => {
              const restored = await api().history.restore(doc.id, snap.id);
              if (restored && restored.pages) {
                doc = restored;
                pageNumber = Math.max(1, Math.min(doc.pages.length, pageNumber));
                undoSources = [];
                redoSources = [];
                const page = currentPage();
                if (editorSession) editorSession.setPage(page, { recordHistory: false });
                if (canvasCtrl) canvasCtrl.setPage(page);
                paintPage();
                if (sidebarCtrl) sidebarCtrl.render();
                updatePageIndicator();
                toast('Snapshot restored');
              }
            })
          );
          list.appendChild(row);
        }
      }
      historyDrawer.appendChild(list);
    }

    function applyToSelectedEditorItem(patch) {
      if (!editorSession) return;
      const sel = editorSession.getSelection();
      if (!sel) return;
      if (sel.kind === 'text') editorSession.updateBlock(sel.id, patch);
      else if (sel.kind === 'table') editorSession.updateTable(sel.id, patch);
    }

    function buildToolbar() {
      const bar = el('div', 'jstudio__toolbar');
      toolButtons = new Map();

      // Left: Navigation & Title
      const left = el('div', 'jstudio__toolbar-group');
      left.appendChild(
        btn('← Shelf', 'jbtn jbtn--small', async () => {
          if (autoSaver && autoSaver.isDirty()) await autoSaver.flush();
          if (typeof onClose === 'function') onClose();
        }, 'Back to journal shelf')
      );
      sidebarToggleBtn = btn('☰ Sidebar', `jbtn jbtn--small${sidebarOpen ? ' is-active' : ''}`, () => {
        sidebarOpen = !sidebarOpen;
        sidebarToggleBtn.classList.toggle('is-active', sidebarOpen);
        if (rootEl) rootEl.classList.toggle('has-sidebar', sidebarOpen);
      }, 'Toggle sidebar');
      left.appendChild(sidebarToggleBtn);
      left.appendChild(el('span', 'jstudio__doc-title', doc ? doc.title : 'Journal'));
      bar.appendChild(left);

      // Tools group (Drawing, Shapes, Sticky, Select)
      const toolsGroup = el('div', 'jstudio__toolbar-group');
      const toolDefs = [
        ['select', 'Select'],
        ['pen', 'Pen'],
        ['pencil', 'Pencil'],
        ['marker', 'Highlight'],
        ['brush', 'Brush'],
        ['eraser', 'Eraser'],
        ['arrow', 'Arrow'],
        ['circle', 'Circle'],
        ['rect', 'Rect'],
        ['sketch', 'Sketch'],
        ['stickyNote', 'Sticky']
      ];
      for (const [id, label] of toolDefs) {
        const tBtn = btn(label, `jbtn jbtn--tiny${activeTool === id ? ' is-active' : ''}`, () => setActiveTool(id));
        toolButtons.set(id, tBtn);
        toolsGroup.appendChild(tBtn);
      }

      const colorInput = el('input', 'jstudio__color');
      colorInput.type = 'color';
      colorInput.value = strokeColor;
      colorInput.title = 'Ink / text color';
      colorInput.setAttribute('aria-label', 'Ink and text color');
      colorInput.addEventListener('input', () => {
        strokeColor = colorInput.value;
        activeTextColor = colorInput.value;
        if (canvasCtrl) canvasCtrl.setOptions({ color: strokeColor });
        applyToSelectedEditorItem({ color: activeTextColor });
      });
      toolsGroup.appendChild(colorInput);

      const widthSelect = el('select', 'jfield__input jstudio__select');
      widthSelect.title = 'Stroke width';
      widthSelect.setAttribute('aria-label', 'Stroke width');
      for (const [val, lbl] of [['1.5', 'Thin'], ['2.5', 'Medium'], ['5', 'Thick'], ['10', 'Bold']]) {
        const opt = el('option', null, lbl);
        opt.value = val;
        widthSelect.appendChild(opt);
      }
      widthSelect.value = String(strokeWidth);
      widthSelect.addEventListener('change', () => {
        strokeWidth = Number(widthSelect.value) || 2.5;
        if (canvasCtrl) canvasCtrl.setOptions({ width: strokeWidth });
      });
      toolsGroup.appendChild(widthSelect);
      bar.appendChild(toolsGroup);

      // Writing & Insert group
      const insertGroup = el('div', 'jstudio__toolbar-group');
      insertGroup.appendChild(btn('+ Heading', 'jbtn jbtn--tiny', () => insertTextBlock('heading', false), 'Insert heading block'));
      insertGroup.appendChild(btn('+ Text', 'jbtn jbtn--tiny', () => insertTextBlock('body', false), 'Insert text block (type / for slash commands)'));
      insertGroup.appendChild(btn('+ Handwriting', 'jbtn jbtn--tiny', () => insertTextBlock('handwriting', true), 'Insert handwriting block'));
      insertGroup.appendChild(btn('+ Checklist', 'jbtn jbtn--tiny', () => insertTextBlock('list', false), 'Insert checklist block'));
      insertGroup.appendChild(btn('+ Callout', 'jbtn jbtn--tiny', () => insertTextBlock('callout', false), 'Insert callout block'));
      insertGroup.appendChild(btn('+ Table', 'jbtn jbtn--tiny', openTablePopover, 'Insert editable table'));
      insertGroup.appendChild(btn('+ Media', 'jbtn jbtn--tiny', () => triggerFileInsert(), 'Insert image, video, audio, or PDF'));
      insertGroup.appendChild(btn('+ Math', 'jbtn jbtn--tiny', openMathPopover, 'Insert LaTeX equation'));
      insertGroup.appendChild(btn('+ Diagram', 'jbtn jbtn--tiny', openDiagramPopover, 'Insert scientific diagram'));
      insertGroup.appendChild(btn('+ Link', 'jbtn jbtn--tiny', openLinkPopover, 'Insert link or page reference'));

      const fontSelect = el('select', 'jfield__input jstudio__select');
      fontSelect.title = 'Typography / Handwriting font';
      fontSelect.setAttribute('aria-label', 'Font family');
      for (const [val, lbl] of FONT_OPTIONS) {
        const opt = el('option', null, lbl);
        opt.value = val;
        fontSelect.appendChild(opt);
      }
      fontSelect.value = activeFont;
      fontSelect.addEventListener('change', () => {
        activeFont = fontSelect.value;
        applyToSelectedEditorItem({ fontFamily: activeFont });
      });
      insertGroup.appendChild(fontSelect);

      const sizeInput = el('input', 'jfield__input jstudio__size-input');
      sizeInput.type = 'number';
      sizeInput.min = '9';
      sizeInput.max = '64';
      sizeInput.value = String(activeFontSize);
      sizeInput.title = 'Font size (px)';
      sizeInput.setAttribute('aria-label', 'Font size');
      sizeInput.addEventListener('change', () => {
        activeFontSize = clamp(sizeInput.value, 9, 64, 15);
        sizeInput.value = String(activeFontSize);
        applyToSelectedEditorItem({ size: activeFontSize });
      });
      insertGroup.appendChild(sizeInput);

      const rotWrap = el('span', 'jstudio__rot-wrap');
      rotWrap.title = 'Block rotation (degrees)';
      const rotSlider = el('input', 'jstudio__rot-slider');
      rotSlider.type = 'range';
      rotSlider.min = '-45';
      rotSlider.max = '45';
      rotSlider.step = '1';
      rotSlider.value = String(activeRotation);
      rotSlider.setAttribute('aria-label', 'Block rotation angle');
      const rotVal = el('span', 'jstudio__rot-val', `${activeRotation}°`);
      const resetRotBtn = btn('0°', 'jbtn jbtn--tiny', () => {
        activeRotation = 0;
        rotSlider.value = '0';
        rotVal.textContent = '0°';
        if (editorSession) {
          const sel = editorSession.getSelection();
          if (sel) editorSession.rotateItem(sel.id, 0);
        }
      }, 'Reset rotation to 0°');
      rotSlider.addEventListener('input', () => {
        activeRotation = clamp(rotSlider.value, -180, 180, 0);
        rotVal.textContent = `${activeRotation}°`;
        if (editorSession) {
          const sel = editorSession.getSelection();
          if (sel) editorSession.rotateItem(sel.id, activeRotation);
        }
      });
      rotWrap.append(rotSlider, rotVal, resetRotBtn);
      insertGroup.appendChild(rotWrap);
      bar.appendChild(insertGroup);

      // Right group: Undo/Redo, Layering, Workspace, History, Theme, Fullscreen, Reader
      const right = el('div', 'jstudio__toolbar-group');

      undoBtn = btn('↶ Undo', 'jbtn jbtn--tiny', performUndo, 'Undo (Ctrl/Cmd+Z)');
      redoBtn = btn('↷ Redo', 'jbtn jbtn--tiny', performRedo, 'Redo (Ctrl/Cmd+Shift+Z)');
      undoBtn.disabled = true;
      redoBtn.disabled = true;
      right.append(undoBtn, redoBtn);

      const paperSel = el('select', 'jfield__input jstudio__select');
      paperSel.title = 'Paper style';
      paperSel.setAttribute('aria-label', 'Paper style');
      for (const [val, lbl] of PAPER_OPTIONS) {
        const opt = el('option', null, lbl);
        opt.value = val;
        paperSel.appendChild(opt);
      }
      paperSel.value = (doc && doc.paper && doc.paper.type) || 'ruled';
      paperSel.addEventListener('change', async () => {
        if (!doc || !api()) return;
        doc = await api().update(doc.id, { paper: { ...(doc.paper || {}), type: paperSel.value } });
        paintPage();
        if (sidebarCtrl) sidebarCtrl.render();
      });
      right.appendChild(paperSel);

      const formatSel = el('select', 'jfield__input jstudio__select');
      formatSel.title = 'Page format';
      formatSel.setAttribute('aria-label', 'Page format');
      for (const [val, lbl] of FORMAT_OPTIONS) {
        const opt = el('option', null, lbl);
        opt.value = val;
        formatSel.appendChild(opt);
      }
      formatSel.value = (doc && doc.format && doc.format.preset) || (typeof (doc && doc.format) === 'string' ? doc.format : 'a5');
      formatSel.addEventListener('change', async () => {
        if (!doc || !api()) return;
        doc = await api().update(doc.id, { format: { preset: formatSel.value } });
        paintPage();
        if (sidebarCtrl) sidebarCtrl.render();
      });
      right.appendChild(formatSel);

      right.appendChild(
        btn('Fwd', 'jbtn jbtn--tiny', () => {
          const sel = editorSession && editorSession.getSelection();
          if (sel) editorSession.bringForward(sel.id);
          else if (canvasCtrl) canvasCtrl.bringForward();
        }, 'Bring selected forward')
      );
      right.appendChild(
        btn('Back', 'jbtn jbtn--tiny', () => {
          const sel = editorSession && editorSession.getSelection();
          if (sel) editorSession.sendBackward(sel.id);
          else if (canvasCtrl) canvasCtrl.sendBackward();
        }, 'Send selected backward')
      );
      right.appendChild(
        btn('Del Obj', 'jbtn jbtn--tiny jbtn--danger', () => {
          const sel = editorSession && editorSession.getSelection();
          if (sel) {
            if (sel.kind === 'text') editorSession.deleteBlock(sel.id);
            else if (sel.kind === 'table') editorSession.deleteTable(sel.id);
          } else if (canvasCtrl) {
            canvasCtrl.deleteSelected();
          }
        }, 'Delete selected object')
      );

      historyToggleBtn = btn('History', `jbtn jbtn--tiny${historyOpen ? ' is-active' : ''}`, () => {
        historyOpen = !historyOpen;
        if (historyOpen) void loadSnapshots();
        else renderHistoryDrawer();
      }, 'Toggle version history');
      right.appendChild(historyToggleBtn);

      themeBtn = btn(`Theme: ${THEME_LABELS[themeMode] || 'Paper'}`, 'jbtn jbtn--tiny', async () => {
        const idx = THEME_CYCLE.indexOf(themeMode);
        themeMode = THEME_CYCLE[(idx + 1) % THEME_CYCLE.length];
        if (rootEl) rootEl.dataset.theme = themeMode;
        themeBtn.textContent = `Theme: ${THEME_LABELS[themeMode]}`;
        if (doc && api() && api().update) {
          try {
            doc = await api().update(doc.id, { theme: themeMode });
          } catch (_) {
            /* theme preference persistence is best-effort */
          }
        }
        toast(`Studio theme: ${THEME_LABELS[themeMode]}`);
      }, 'Cycle studio theme (Paper / Light / Dark)');
      right.appendChild(themeBtn);

      fullscreenBtn = btn('Full Screen', `jbtn jbtn--tiny${fullscreen ? ' is-active' : ''}`, () => {
        fullscreen = !fullscreen;
        fullscreenBtn.classList.toggle('is-active', fullscreen);
        if (rootEl) rootEl.classList.toggle('is-fullscreen', fullscreen);
      }, 'Toggle distraction-free fullscreen');
      right.appendChild(fullscreenBtn);

      right.appendChild(
        btn('Flipbook Reader', 'jbtn jbtn--small jbtn--primary', async () => {
          if (autoSaver && autoSaver.isDirty()) await autoSaver.flush();
          if (typeof onOpenReader === 'function' && doc) onOpenReader(doc.id, pageNumber);
        }, 'Open in 3D Page-Flip Reader')
      );

      statusBadge = el('span', 'jstudio__status', 'Saved');
      right.appendChild(statusBadge);
      bar.appendChild(right);

      return bar;
    }

    async function load() {
      if (!api() || !journalId) return;
      doc = await api().get(journalId);
      if (!doc) return;
      pageNumber = Math.max(1, Math.min(doc.pages.length || 1, initialPage || doc.lastPage || 1));
      if (THEME_CYCLE.includes(doc.theme)) themeMode = doc.theme;

      if (EB()) {
        autoSaver = EB().createAutoSaver(() => persistCurrentPage(), 450, {
          onStatusChange: (status) => updateStatusBadge(status)
        });
      }

      renderShell();
    }

    function onRootKeyDown(e) {
      if (e.key === 'Escape' && fullscreen && !activePopover) {
        fullscreen = false;
        if (fullscreenBtn) fullscreenBtn.classList.remove('is-active');
        if (rootEl) rootEl.classList.remove('is-fullscreen');
        return;
      }

      const target = e.target;
      const inInput = target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable);

      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'z') {
        const insideEditor = Boolean(blockOverlay && target && blockOverlay.contains(target));
        const topUndo = undoSources[undoSources.length - 1];
        if (!inInput || (insideEditor && topUndo === 'canvas')) {
          e.preventDefault();
          if (e.shiftKey) performRedo();
          else performUndo();
        }
        return;
      }

      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'y' && !inInput) {
        e.preventDefault();
        performRedo();
        return;
      }

      if (!inInput && !activePopover) {
        if (e.key === 'PageDown' || (e.altKey && e.key === 'ArrowRight')) {
          e.preventDefault();
          void goToPage(pageNumber + 1);
        } else if (e.key === 'PageUp' || (e.altKey && e.key === 'ArrowLeft')) {
          e.preventDefault();
          void goToPage(pageNumber - 1);
        }
      }
    }

    function renderShell() {
      if (!container || !doc) return;
      closePopover();
      container.replaceChildren();

      rootEl = el('div', `jstudio${sidebarOpen ? ' has-sidebar' : ''}${fullscreen ? ' is-fullscreen' : ''}`);
      rootEl.dataset.theme = themeMode;
      rootEl.addEventListener('keydown', onRootKeyDown);
      rootEl.appendChild(buildToolbar());

      const body = el('div', 'jstudio__body');

      // Sidebar
      const sideHost = el('aside', 'jstudio__sidebar');
      body.appendChild(sideHost);
      if (SB()) {
        sidebarCtrl = SB().create({
          container: sideHost,
          api,
          getDoc: () => doc,
          getJournals,
          getPageNumber: () => pageNumber,
          onSelectJournal: async (nextId) => {
            if (nextId === doc.id) return;
            if (autoSaver && autoSaver.isDirty()) await autoSaver.flush();
            doc = await api().get(nextId);
            pageNumber = Math.max(1, Math.min(doc.pages.length || 1, doc.lastPage || 1));
            undoSources = [];
            redoSources = [];
            renderShell();
          },
          onSelectPage: (p) => void goToPage(p),
          onInsertPage: async (afterPage) => {
            if (autoSaver && autoSaver.isDirty()) await autoSaver.flush();
            doc = await api().insertPage(doc.id, afterPage, {});
            await goToPage(afterPage + 1);
          },
          onDuplicatePage: async (p) => {
            if (autoSaver && autoSaver.isDirty()) await autoSaver.flush();
            doc = await api().duplicatePage(doc.id, p);
            await goToPage(p + 1);
          },
          onDeletePage: async (p) => {
            doc = await api().deletePage(doc.id, p);
            pageNumber = Math.max(1, Math.min(doc.pages.length || 1, pageNumber));
            undoSources = [];
            redoSources = [];
            const page = currentPage();
            if (editorSession) editorSession.setPage(page, { recordHistory: false });
            if (canvasCtrl) canvasCtrl.setPage(page);
            paintPage();
            sidebarCtrl.render();
            updatePageIndicator();
          },
          onReorderPages: async (fromIdx, toIdx) => {
            doc = await api().reorderPages(doc.id, fromIdx, toIdx);
            pageNumber = toIdx + 1;
            const page = currentPage();
            if (editorSession) editorSession.setPage(page, { recordHistory: false });
            if (canvasCtrl) canvasCtrl.setPage(page);
            paintPage();
            sidebarCtrl.render();
            updatePageIndicator();
          },
          onToggleBookmark: async (p) => {
            const res = await api().bookmark.toggle(doc.id, p);
            if (res && Array.isArray(res.bookmarks)) doc.bookmarks = res.bookmarks;
            else doc = await api().get(doc.id);
            sidebarCtrl.render();
          },
          onSetCollection: async (id, col) => {
            doc = await api().setCollection(id, col);
            sidebarCtrl.render();
            toast(`Moved to "${col}"`);
          },
          onNewJournal
        });
      }

      // Main desk & paper stage
      const desk = el('div', 'jstudio__desk');
      desk.addEventListener('dragover', (e) => {
        e.preventDefault();
        desk.classList.add('is-dragover');
      });
      desk.addEventListener('dragleave', () => desk.classList.remove('is-dragover'));
      desk.addEventListener('drop', async (e) => {
        e.preventDefault();
        desk.classList.remove('is-dragover');
        const page = currentPage();
        if (!page || !MM() || !doc) return;
        const rect = stageEl ? stageEl.getBoundingClientRect() : null;
        const nx = rect ? Math.max(0.05, Math.min(0.8, (e.clientX - rect.left) / rect.width)) : 0.15;
        const ny = rect ? Math.max(0.05, Math.min(0.8, (e.clientY - rect.top) / rect.height)) : 0.2;
        if (!Array.isArray(page.embeds)) page.embeds = [];
        await MM().handleDrop(e, {
          journalId: doc.id,
          pageElement: stageEl,
          x: nx,
          y: ny,
          onInsert: (embed) => page.embeds.push(embed)
        });
        scheduleSave();
        paintPage();
      });

      stageEl = el('div', 'jstudio__stage');
      stageEl.addEventListener('animationend', () => {
        stageEl.classList.remove('is-turning-next', 'is-turning-prev');
      });
      pageCanvas = el('canvas', 'jstudio__canvas');
      embedLayer = el('div', 'jstudio__embeds');
      blockOverlay = el('div', 'jstudio__blocks');
      stageEl.appendChild(pageCanvas);
      stageEl.appendChild(embedLayer);
      stageEl.appendChild(blockOverlay);
      desk.appendChild(stageEl);

      // Footer page turn bar & zoom controls
      const footer = el('div', 'jstudio__footer');
      footer.appendChild(btn('◀ Prev', 'jbtn jbtn--small', () => void goToPage(pageNumber - 1), 'Previous page'));
      pageIndicatorEl = el('span', 'jstudio__page-ind', `Page ${pageNumber} of ${doc.pages.length}`);
      footer.appendChild(pageIndicatorEl);
      footer.appendChild(btn('Next ▶', 'jbtn jbtn--small', () => void goToPage(pageNumber + 1), 'Next page'));
      footer.appendChild(btn('−', 'jbtn jbtn--tiny', () => { zoom = Math.max(0.6, Number((zoom - 0.1).toFixed(2))); paintPage(); }, 'Zoom out'));
      zoomLabelBtn = btn(`${Math.round(zoom * 100)}%`, 'jbtn jbtn--tiny jstudio__zoom-btn', () => { zoom = 1; paintPage(); }, 'Reset zoom to 100%');
      footer.appendChild(zoomLabelBtn);
      footer.appendChild(btn('+', 'jbtn jbtn--tiny', () => { zoom = Math.min(1.8, Number((zoom + 0.1).toFixed(2))); paintPage(); }, 'Zoom in'));
      desk.appendChild(footer);

      body.appendChild(desk);

      historyDrawer = el('aside', 'jstudio__history-drawer');
      historyDrawer.hidden = true;
      body.appendChild(historyDrawer);

      rootEl.appendChild(body);
      container.appendChild(rootEl);

      attachEditorSession();
      attachCanvasOverlay();
      paintPage();
    }

    void load();

    return {
      refresh: () => void load(),
      goToPage,
      undo: performUndo,
      redo: performRedo,
      destroy() {
        closePopover();
        if (autoSaver && autoSaver.isDirty()) void autoSaver.flush();
        if (editorSession) editorSession.destroy();
        if (canvasCtrl) canvasCtrl.destroy();
        if (sidebarCtrl) sidebarCtrl.destroy();
        if (container) container.replaceChildren();
      }
    };
  }

  if (typeof window !== 'undefined') window.JournalStudio = { create };
  if (typeof module !== 'undefined' && module.exports) module.exports = { create };
})();
