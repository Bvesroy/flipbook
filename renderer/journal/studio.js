/* ============================================================================
   Journal Studio: Immersive Full-Screen Writing, Drawing & Multimedia Workspace.

   Integrates:
     - JournalSidebar (Notebooks, Collections, Pages, Contents, Search)
     - JournalPageRenderer (12 paper styles, grain, ruling, typography)
     - JournalEditorBlocks (Rich blocks, tables, handwriting fonts, undo/redo, auto-save)
     - JournalCanvasTools (Stylus/freehand drawing, shapes, sticky notes, drag/resize/rotate/z-layer)
     - JournalMultimedia (Drag-and-drop media, links, offline LaTeX math, SVG diagrams)
     - Version History drawer + Flipbook 3D Page-Flip Reader handoff
   ========================================================================== */
(() => {
  'use strict';

  const M = () => window.JournalModel;
  const R = () => window.JournalPageRenderer;
  const EB = () => window.JournalEditorBlocks;
  const CT = () => window.JournalCanvasTools;
  const MM = () => window.JournalMultimedia;
  const SB = () => window.JournalSidebar;
  const toast = (msg, tone) => (window.FB && window.FB.toast ? window.FB.toast(msg, tone) : null);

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

    let doc = null;
    let pageNumber = Math.max(1, Number(initialPage) || 1);
    let activeTool = 'select';
    let strokeColor = '#1e293b';
    let strokeWidth = 2.5;
    let strokeOpacity = 1;
    let activeFont = 'serif';
    let activeFontSize = 15;
    let activeTextColor = '#23201c';
    let sidebarOpen = true;
    let historyOpen = false;
    let fullscreen = false;
    let themeMode = 'auto'; // 'auto' | 'light' | 'dark'
    let zoom = 1;
    let saveStatus = 'saved';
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

    function currentPage() {
      if (!doc || !Array.isArray(doc.pages)) return null;
      const idx = Math.max(0, Math.min(doc.pages.length - 1, pageNumber - 1));
      return doc.pages[idx] || null;
    }

    function updateStatusBadge(next) {
      saveStatus = next;
      if (!statusBadge) return;
      const labels = { saved: 'Saved', saving: 'Saving…', dirty: 'Unsaved', error: 'Save error' };
      statusBadge.textContent = labels[next] || 'Saved';
      statusBadge.dataset.status = next;
    }

    async function persistCurrentPage() {
      if (!doc || !api()) return;
      const page = currentPage();
      if (!page) return;
      updateStatusBadge('saving');
      try {
        const updated = await api().updatePage(doc.id, pageNumber, page);
        if (updated && updated.pages) doc = updated;
        updateStatusBadge('saved');
        if (window.TabManager && window.TabManager.reloadDocument) {
          window.TabManager.reloadDocument(`journal:${doc.id}`);
        }
        if (typeof onDocUpdated === 'function') onDocUpdated(doc);
        if (sidebarCtrl) sidebarCtrl.render();
      } catch (err) {
        updateStatusBadge('error');
        toast('Auto-save failed: ' + err.message, { kind: 'error' });
      }
    }

    function scheduleSave() {
      updateStatusBadge('dirty');
      if (autoSaver) autoSaver.markDirty();
      else void persistCurrentPage();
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
        R().draw(ctx, {
          page: { ...page, paper: page.paper || doc.paper },
          index: pageNumber - 1,
          width: pageCanvas.width,
          height: pageCanvas.height
        });
      }

      if (canvasCtrl) {
        canvasCtrl.setPage(page);
      }
      renderEmbeds();
      renderInteractiveBlocks();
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
          onDelete: () => {
            page.embeds = (page.embeds || []).filter((e) => e.id !== embed.id);
            scheduleSave();
            paintPage();
          }
        });
        if (frame) embedLayer.appendChild(frame);
      }
    }

    function renderInteractiveBlocks() {
      if (!blockOverlay || !doc) return;
      blockOverlay.replaceChildren();
      const page = currentPage();
      if (!page) return;

      // Render clickable checkboxes for check-lists & editable table cells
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
          scheduleSave();
          paintPage();
        }
      });
    }

    function goToPage(nextPage) {
      if (!doc) return;
      const clamped = Math.max(1, Math.min(doc.pageCount || doc.pages.length || 1, Math.round(Number(nextPage) || 1)));
      if (clamped === pageNumber) return;
      const dir = clamped > pageNumber ? 'next' : 'prev';
      if (autoSaver && autoSaver.isDirty()) void autoSaver.flush();
      pageNumber = clamped;
      if (editorSession && typeof editorSession.setPage === 'function') {
        editorSession.setPage(currentPage());
      }
      paintPage(dir);
      if (sidebarCtrl) sidebarCtrl.render();
      updatePageIndicator();
    }

    let pageIndicatorEl = null;
    function updatePageIndicator() {
      if (!pageIndicatorEl || !doc) return;
      pageIndicatorEl.textContent = `Page ${pageNumber} of ${doc.pages.length}`;
    }

    function addTextBlockPrompt(style = 'body', isHandwriting = false) {
      const page = currentPage();
      if (!page) return;
      const text = window.prompt(isHandwriting ? 'Handwriting note text:' : `Enter ${style} text:`, '');
      if (text == null || !text.trim()) return;
      if (!Array.isArray(page.text)) page.text = [];
      const yOffset = Math.min(0.82, 0.12 + page.text.length * 0.075);
      page.text.push({
        id: `txt_${Date.now().toString(36)}`,
        style: isHandwriting ? 'handwriting' : style,
        text: text.trim(),
        x: 0.08,
        y: yOffset,
        w: 0.84,
        h: 0.08,
        size: activeFontSize,
        fontFamily: isHandwriting && activeFont === 'serif' ? 'handwriting-caveat' : activeFont,
        color: activeTextColor,
        rotation: 0,
        zIndex: 10 + page.text.length,
        listKind: style === 'list' ? 'check' : null,
        calloutTone: style === 'callout' ? 'note' : undefined
      });
      scheduleSave();
      paintPage();
    }

    function addTableBlock() {
      const page = currentPage();
      if (!page) return;
      const rawRows = window.prompt('Table rows x columns (e.g. 3x3):', '3x3');
      if (!rawRows) return;
      const [rStr, cStr] = rawRows.toLowerCase().split('x');
      const rows = Math.max(1, Math.min(12, parseInt(rStr, 10) || 3));
      const cols = Math.max(1, Math.min(8, parseInt(cStr, 10) || 3));
      const matrix = Array.from({ length: rows }, (_, r) =>
        Array.from({ length: cols }, (_, c) => (r === 0 ? `Col ${c + 1}` : `Cell ${r},${c + 1}`))
      );
      if (!Array.isArray(page.tables)) page.tables = [];
      page.tables.push({
        id: `tbl_${Date.now().toString(36)}`,
        x: 0.08,
        y: 0.25,
        w: 0.84,
        h: Math.min(0.45, 0.06 * rows + 0.04),
        rows: matrix,
        headerRow: true,
        rotation: 0,
        zIndex: 15
      });
      scheduleSave();
      paintPage();
    }

    function insertMathPrompt() {
      const page = currentPage();
      if (!page || !MM()) return;
      const latex = window.prompt('LaTeX equation (e.g. E = mc^2 or \\frac{-b \\pm \\sqrt{b^2-4ac}}{2a}):', 'E = mc^2');
      if (!latex || !latex.trim()) return;
      const embed = MM().insertMath(page, latex.trim(), { x: 0.12, y: 0.3, w: 0.48, h: 0.12 });
      if (embed) {
        scheduleSave();
        paintPage();
      }
    }

    function insertDiagramPrompt() {
      const page = currentPage();
      if (!page || !MM()) return;
      const kind = window.prompt('Diagram type: flowchart, plot, or schematic', 'flowchart');
      if (!kind) return;
      const spec =
        kind.trim() === 'plot'
          ? { type: 'plot', title: 'Function Plot', fn: 'Math.sin(x) * 2', xMin: -6, xMax: 6 }
          : kind.trim() === 'schematic'
          ? { type: 'schematic', title: 'System Schematic', components: [{ label: 'Input', x: 40, y: 80 }, { label: 'Process', x: 160, y: 80 }, { label: 'Output', x: 280, y: 80 }] }
          : {
              type: 'flowchart',
              title: 'Process Flow',
              nodes: [
                { id: 'a', label: 'Observe', x: 40, y: 30 },
                { id: 'b', label: 'Hypothesize', x: 180, y: 30 },
                { id: 'c', label: 'Verify', x: 110, y: 120 }
              ],
              edges: [
                { from: 'a', to: 'b' },
                { from: 'b', to: 'c' }
              ]
            };
      const embed = MM().insertDiagram(page, spec, { x: 0.12, y: 0.35, w: 0.56, h: 0.28 });
      if (embed) {
        scheduleSave();
        paintPage();
      }
    }

    function insertLinkPrompt() {
      const page = currentPage();
      if (!page || !MM()) return;
      const target = window.prompt('URL (https://...) or internal page (#page=2):', '#page=1');
      if (!target || !target.trim()) return;
      const title = window.prompt('Link label:', target.trim()) || target.trim();
      const isInternal = target.trim().startsWith('#page=') || target.trim().startsWith('journal:');
      const embed = MM().insertLink(page, {
        title: title.trim(),
        url: isInternal ? '' : target.trim(),
        targetPage: target.trim().startsWith('#page=') ? parseInt(target.trim().slice(6), 10) || 1 : null
      });
      if (embed) {
        scheduleSave();
        paintPage();
      }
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
          await MM().insertFile(page, file, { journalId: doc.id, api: api() });
          scheduleSave();
          paintPage();
          toast(`Inserted ${file.name}`);
        } catch (err) {
          toast('Could not insert file: ' + err.message, { kind: 'error' });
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
      if (!historyOpen) return;
      historyDrawer.replaceChildren();

      const head = el('div', 'jstudio__drawer-head');
      head.appendChild(el('strong', null, 'Version History'));
      head.appendChild(
        btn('Save Snapshot', 'jbtn jbtn--small jbtn--primary', async () => {
          if (!doc || !api().history) return;
          const label = window.prompt('Snapshot label:', `Checkpoint ${new Date().toLocaleTimeString()}`) || 'Manual snapshot';
          await api().history.save(doc.id, label);
          await loadSnapshots();
          toast('Snapshot saved');
        })
      );
      head.appendChild(
        btn('×', 'jbtn jbtn--tiny', () => {
          historyOpen = false;
          renderHistoryDrawer();
        })
      );
      historyDrawer.appendChild(head);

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
                paintPage();
                if (sidebarCtrl) sidebarCtrl.render();
                toast('Snapshot restored');
              }
            })
          );
          list.appendChild(row);
        }
      }
      historyDrawer.appendChild(list);
    }

    function buildToolbar() {
      const bar = el('div', 'jstudio__toolbar');

      // Row 1: Navigation, Tools, Font/Stroke, Actions
      const left = el('div', 'jstudio__toolbar-group');
      left.appendChild(
        btn('← Shelf', 'jbtn jbtn--small', () => {
          if (typeof onClose === 'function') onClose();
        }, 'Back to journal shelf')
      );
      left.appendChild(
        btn('☰ Sidebar', `jbtn jbtn--small${sidebarOpen ? ' is-active' : ''}`, () => {
          sidebarOpen = !sidebarOpen;
          if (rootEl) rootEl.classList.toggle('has-sidebar', sidebarOpen);
        }, 'Toggle sidebar')
      );
      const titleEl = el('span', 'jstudio__doc-title', doc ? doc.title : 'Journal');
      left.appendChild(titleEl);
      bar.appendChild(left);

      // Tools group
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
        const tBtn = btn(label, `jbtn jbtn--tiny${activeTool === id ? ' is-active' : ''}`, () => {
          activeTool = id;
          if (canvasCtrl) canvasCtrl.setTool(id);
          toolsGroup.querySelectorAll('.jbtn').forEach((b) => b.classList.remove('is-active'));
          tBtn.classList.add('is-active');
        });
        toolsGroup.appendChild(tBtn);
      }

      const colorInput = el('input', 'jstudio__color');
      colorInput.type = 'color';
      colorInput.value = strokeColor;
      colorInput.title = 'Ink / stroke color';
      colorInput.addEventListener('input', () => {
        strokeColor = colorInput.value;
        activeTextColor = colorInput.value;
        if (canvasCtrl) canvasCtrl.setOptions({ color: strokeColor });
      });
      toolsGroup.appendChild(colorInput);

      const widthSelect = el('select', 'jfield__input jstudio__select');
      widthSelect.title = 'Stroke width';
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
      insertGroup.appendChild(btn('+ Heading', 'jbtn jbtn--tiny', () => addTextBlockPrompt('heading', false)));
      insertGroup.appendChild(btn('+ Text', 'jbtn jbtn--tiny', () => addTextBlockPrompt('body', false)));
      insertGroup.appendChild(btn('+ Handwriting', 'jbtn jbtn--tiny', () => addTextBlockPrompt('handwriting', true)));
      insertGroup.appendChild(btn('+ Checklist', 'jbtn jbtn--tiny', () => addTextBlockPrompt('list', false)));
      insertGroup.appendChild(btn('+ Callout', 'jbtn jbtn--tiny', () => addTextBlockPrompt('callout', false)));
      insertGroup.appendChild(btn('+ Table', 'jbtn jbtn--tiny', addTableBlock));
      insertGroup.appendChild(btn('+ Media', 'jbtn jbtn--tiny', () => triggerFileInsert()));
      insertGroup.appendChild(btn('+ Math', 'jbtn jbtn--tiny', insertMathPrompt));
      insertGroup.appendChild(btn('+ Diagram', 'jbtn jbtn--tiny', insertDiagramPrompt));
      insertGroup.appendChild(btn('+ Link', 'jbtn jbtn--tiny', insertLinkPrompt));

      const fontSelect = el('select', 'jfield__input jstudio__select');
      fontSelect.title = 'Typography / Handwriting font';
      for (const [val, lbl] of [
        ['serif', 'Serif'],
        ['sans', 'Sans'],
        ['mono', 'Mono'],
        ['handwriting-caveat', 'Caveat'],
        ['handwriting-kalam', 'Kalam'],
        ['handwriting-patrick', 'Patrick Hand'],
        ['handwriting-architect', 'Architects']
      ]) {
        const opt = el('option', null, lbl);
        opt.value = val;
        fontSelect.appendChild(opt);
      }
      fontSelect.value = activeFont;
      fontSelect.addEventListener('change', () => {
        activeFont = fontSelect.value;
      });
      insertGroup.appendChild(fontSelect);
      bar.appendChild(insertGroup);

      // Right group: Paper, Theme, Layering, History, Fullscreen, Flipbook Reader
      const right = el('div', 'jstudio__toolbar-group');
      const paperSel = el('select', 'jfield__input jstudio__select');
      paperSel.title = 'Paper style';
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

      right.appendChild(
        btn('Fwd', 'jbtn jbtn--tiny', () => canvasCtrl && canvasCtrl.bringForward(), 'Bring selected forward')
      );
      right.appendChild(
        btn('Back', 'jbtn jbtn--tiny', () => canvasCtrl && canvasCtrl.sendBackward(), 'Send selected backward')
      );
      right.appendChild(
        btn('Del Obj', 'jbtn jbtn--tiny jbtn--danger', () => canvasCtrl && canvasCtrl.deleteSelected(), 'Delete selected object')
      );
      right.appendChild(
        btn('History', 'jbtn jbtn--tiny', () => {
          historyOpen = !historyOpen;
          if (historyOpen) void loadSnapshots();
          else renderHistoryDrawer();
        })
      );
      right.appendChild(
        btn('Theme', 'jbtn jbtn--tiny', () => {
          themeMode = themeMode === 'light' ? 'dark' : themeMode === 'dark' ? 'auto' : 'light';
          if (rootEl) rootEl.dataset.theme = themeMode;
          toast(`Studio theme: ${themeMode}`);
        })
      );
      right.appendChild(
        btn('Full Screen', 'jbtn jbtn--tiny', () => {
          fullscreen = !fullscreen;
          if (rootEl) rootEl.classList.toggle('is-fullscreen', fullscreen);
        })
      );
      right.appendChild(
        btn('Flipbook Reader', 'jbtn jbtn--small jbtn--primary', () => {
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

      if (EB()) {
        autoSaver = EB().createAutoSaver(() => persistCurrentPage(), 450);
      }

      renderShell();
    }

    function renderShell() {
      if (!container || !doc) return;
      container.replaceChildren();

      rootEl = el('div', `jstudio${sidebarOpen ? ' has-sidebar' : ''}${fullscreen ? ' is-fullscreen' : ''}`);
      rootEl.dataset.theme = themeMode;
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
            doc = await api().get(nextId);
            pageNumber = Math.max(1, Math.min(doc.pages.length || 1, doc.lastPage || 1));
            renderShell();
          },
          onSelectPage: (p) => goToPage(p),
          onInsertPage: async (afterPage) => {
            doc = await api().insertPage(doc.id, afterPage, {});
            goToPage(afterPage + 1);
          },
          onDuplicatePage: async (p) => {
            doc = await api().duplicatePage(doc.id, p);
            goToPage(p + 1);
          },
          onDeletePage: async (p) => {
            doc = await api().deletePage(doc.id, p);
            pageNumber = Math.max(1, Math.min(doc.pages.length || 1, pageNumber));
            paintPage();
            sidebarCtrl.render();
            updatePageIndicator();
          },
          onReorderPages: async (fromIdx, toIdx) => {
            doc = await api().reorderPages(doc.id, fromIdx, toIdx);
            pageNumber = toIdx + 1;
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
        await MM().handleDrop(e, page, { journalId: doc.id, api: api(), x: nx, y: ny });
        scheduleSave();
        paintPage();
      });

      stageEl = el('div', 'jstudio__stage');
      pageCanvas = el('canvas', 'jstudio__canvas');
      embedLayer = el('div', 'jstudio__embeds');
      blockOverlay = el('div', 'jstudio__blocks');
      stageEl.appendChild(pageCanvas);
      stageEl.appendChild(embedLayer);
      stageEl.appendChild(blockOverlay);
      desk.appendChild(stageEl);

      // Footer page turn bar
      const footer = el('div', 'jstudio__footer');
      footer.appendChild(btn('◀ Prev', 'jbtn jbtn--small', () => goToPage(pageNumber - 1)));
      pageIndicatorEl = el('span', 'jstudio__page-ind', `Page ${pageNumber} of ${doc.pages.length}`);
      footer.appendChild(pageIndicatorEl);
      footer.appendChild(btn('Next ▶', 'jbtn jbtn--small', () => goToPage(pageNumber + 1)));
      footer.appendChild(btn('−', 'jbtn jbtn--tiny', () => { zoom = Math.max(0.6, zoom - 0.1); paintPage(); }, 'Zoom out'));
      footer.appendChild(btn('+', 'jbtn jbtn--tiny', () => { zoom = Math.min(1.8, zoom + 0.1); paintPage(); }, 'Zoom in'));
      desk.appendChild(footer);

      body.appendChild(desk);

      historyDrawer = el('aside', 'jstudio__history-drawer');
      historyDrawer.hidden = true;
      body.appendChild(historyDrawer);

      rootEl.appendChild(body);
      container.appendChild(rootEl);

      attachCanvasOverlay();
      paintPage();
    }

    void load();

    return {
      refresh: () => void load(),
      goToPage,
      destroy() {
        if (autoSaver && autoSaver.isDirty()) void autoSaver.flush();
        if (canvasCtrl) canvasCtrl.destroy();
        if (sidebarCtrl) sidebarCtrl.destroy();
        if (container) container.replaceChildren();
      }
    };
  }

  window.JournalStudio = { create };
})();
