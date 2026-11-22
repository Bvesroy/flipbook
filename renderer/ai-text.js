/* ============================================================================
   Selectable text over the rendered page, and the selection → question bridge.

   Flipbook renders PDF pages as canvases, which is right for a reading app and
   wrong for everything that needs the words: you cannot select glyphs. This
   module builds pdf.js's text layer over a page that has already been rendered,
   at unit scale, and scales the whole layer with a transform to whatever size the
   page currently is. That choice matters — text layer coordinates then never
   depend on zoom, on device pixel ratio, or on when a page was rasterised.

   Pointer behaviour:
     - while the AI panel is closed the layer is `pointer-events: none`, so
       dragging across the book still flips pages exactly as before;
     - while the panel is open the layer accepts selection, so a reader can select
       a sentence and right-click it.

   The layer is also what makes "Ask AI about this selection" possible at all: the
   selection is read from the DOM text, and its page comes from the page node the
   selection is inside.
   ========================================================================== */

(() => {
  const layers = new Map();     // pageNumber -> {el, container, viewport, observer}
  let enabled = false;
  let menu = null;
  let lastSelection = null;

  const pageNode = (n) => (window.Reader && window.Reader.pageElement ? window.Reader.pageElement(n) : null);

  /** Fit the unit-scale layer to the page's current on-screen box. */
  function fit(entry) {
    const host = entry.el && entry.el.parentElement;
    if (!host || !entry.viewport) return;
    const rect = host.getBoundingClientRect();
    if (rect.width < 2 || rect.height < 2) return;
    const sx = rect.width / entry.viewport.width;
    const sy = rect.height / entry.viewport.height;
    entry.container.style.transform = `scale(${sx}, ${sy})`;
    entry.container.style.width = `${entry.viewport.width}px`;
    entry.container.style.height = `${entry.viewport.height}px`;
  }

  async function buildLayer(pageNumber) {
    const host = pageNode(pageNumber);
    if (!host || !host.classList.contains('is-rendered')) return null;
    // The highlight engine now keeps an always-on, offset-tagged text layer on
    // every rendered page. Reuse it: a second overlapping layer would make every
    // drag select the same words twice and defeat the geometry mapping.
    const shared = host.querySelector(':scope > .hl-textlayer');
    if (shared) {
      let sharedEntry = layers.get(pageNumber);
      if (!sharedEntry || sharedEntry.container !== shared) {
        sharedEntry = { el: host, container: shared, viewport: null, observer: null, textDivs: [], reused: true };
        layers.set(pageNumber, sharedEntry);
      }
      return sharedEntry;
    }
    if (layers.has(pageNumber)) return layers.get(pageNumber);
    const info = window.Reader.textInfo ? await window.Reader.textInfo(pageNumber) : null;
    if (!info || !info.page) return null;

    const container = document.createElement('div');
    container.className = 'textLayer ai-textlayer';
    container.setAttribute('aria-hidden', 'true');
    host.appendChild(container);

    const entry = { el: host, container, viewport: info.viewport, observer: null, textDivs: [] };
    layers.set(pageNumber, entry);
    fit(entry);

    try {
      const textContent = await info.page.getTextContent({ includeMarkedContent: false });
      if (window.pdfjsLib && typeof window.pdfjsLib.renderTextLayer === 'function') {
        const task = window.pdfjsLib.renderTextLayer({
          textContent,
          container,
          viewport: info.viewport,
          textDivs: entry.textDivs,
          enhanceTextSelection: true
        });
        if (task && task.promise) await task.promise;
      }
    } catch (err) {
      // A page whose text cannot be laid out simply has no selectable layer; the
      // canvas is untouched and the assistant still works from the index.
    }

    if (typeof ResizeObserver === 'function') {
      entry.observer = new ResizeObserver(() => fit(entry));
      entry.observer.observe(host);
    }
    fit(entry);
    return entry;
  }

  function removeLayer(pageNumber) {
    const entry = layers.get(pageNumber);
    if (!entry) return;
    if (entry.observer) entry.observer.disconnect();
    if (!entry.reused && entry.container.parentNode) entry.container.parentNode.removeChild(entry.container);
    layers.delete(pageNumber);
  }

  /** Called by the viewer when a page finishes rasterising. */
  async function pageRendered(pageNumber) {
    if (!enabled) return;
    await buildLayer(pageNumber);
  }

  function setEnabled(on) {
    enabled = !!on;
    document.body.classList.toggle('ai-text-on', enabled);
    if (on) {
      // Build for the pages already on screen so a freshly opened panel is
      // immediately able to select, without waiting for a page turn.
      const current = window.Reader && window.Reader.page ? window.Reader.page() : 1;
      for (const n of [current, current + 1, current - 1]) {
        if (n > 0) void buildLayer(n);
      }
    }
  }

  // ------------------------------------------------------------- selection --

  function selectionInfo() {
    const sel = window.getSelection ? window.getSelection() : null;
    if (!sel || sel.isCollapsed || !sel.rangeCount) return null;
    const text = String(sel.toString() || '').replace(/\s+/g, ' ').trim();
    if (text.length < 2) return null;
    const range = sel.getRangeAt(0);
    let node = range.startContainer;
    let host = null;
    while (node) {
      if (node.nodeType === 1 && node.classList &&
        (node.classList.contains('ai-textlayer') || node.classList.contains('hl-textlayer'))) {
        host = node;
        break;
      }
      node = node.parentNode;
    }
    if (!host) return null;
    const pageEl = host.closest('.page');
    const page = pageEl ? Number(pageEl.dataset.page) : null;
    return { text, page: Number.isFinite(page) ? page : null };
  }

  function hideMenu() {
    if (menu) menu.hidden = true;
  }

  function showMenu(x, y, info) {
    if (!menu) {
      menu = document.createElement('div');
      menu.className = 'ai-selmenu';
      menu.hidden = true;
      menu.setAttribute('role', 'menu');
      document.body.appendChild(menu);
    }
    menu.replaceChildren();
    const mk = (label, mode) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'ai-selmenu__item';
      b.textContent = label;
      b.addEventListener('click', () => {
        hideMenu();
        if (window.AIAssistant) window.AIAssistant.askSelection(info.text, info.page, mode);
      });
      return b;
    };
    menu.appendChild(mk('Ask Flipbook AI about this', 'selection'));
    menu.appendChild(mk('Explain this passage', 'explain'));
    menu.style.left = `${Math.min(window.innerWidth - 260, Math.max(8, x))}px`;
    menu.style.top = `${Math.min(window.innerHeight - 90, Math.max(8, y))}px`;
    menu.hidden = false;
  }

  document.addEventListener('contextmenu', (e) => {
    const info = selectionInfo();
    if (!info) { hideMenu(); return; }
    // Only claim the event when the selection is inside a text layer, so the
    // normal context menu still appears everywhere else.
    let node = e.target;
    let inside = false;
    while (node) {
      if (node.nodeType === 1 && node.classList &&
        (node.classList.contains('ai-textlayer') || node.classList.contains('hl-textlayer'))) {
        inside = true;
        break;
      }
      node = node.parentNode;
    }
    if (!inside) { hideMenu(); return; }
    e.preventDefault();
    lastSelection = info;
    showMenu(e.clientX, e.clientY, info);
  });

  document.addEventListener('pointerdown', (e) => {
    if (menu && !menu.hidden && !menu.contains(e.target)) hideMenu();
  }, true);

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') hideMenu();
  });

  function reset() {
    for (const n of [...layers.keys()]) removeLayer(n);
    hideMenu();
    lastSelection = null;
  }

  window.AIText = {
    buildLayer,
    pageRendered,
    setEnabled,
    selectionInfo,
    get enabled() { return enabled; },
    get lastSelection() { return lastSelection; },
    reset,
    layers
  };
})();
