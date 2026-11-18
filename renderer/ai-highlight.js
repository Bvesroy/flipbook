/* ============================================================================
   TemporaryHighlightManager.

   Draws the evidence for one answer onto the pages it came from, and nowhere
   else. Nothing here writes to the PDF, to an annotation sidecar, or to the
   store: the marks live in DOM nodes that are thrown away on the next answer, on
   "Clear highlights", when the panel closes, and when the document closes.

   Geometry comes from main/ai as normalized page-space rects (0..1, origin
   top-left, rotation applied). Positioning a mark is therefore pure CSS
   percentages — zoom, page size, rotation, device pixel ratio and scrolling are
   all already accounted for, and none of them require a re-measure when the
   reader zooms.

   One colour per source, and the same colour is used for that source's chip in
   the conversation, which is what "linked to the corresponding answer" means in
   practice.
   ========================================================================== */

(() => {
  const PALETTE = [
    { fill: 'rgba(255, 196, 0, 0.30)', edge: '#e8a800', label: '#7a5600' },
    { fill: 'rgba(64, 156, 255, 0.26)', edge: '#2b7fd4', label: '#0d4c85' },
    { fill: 'rgba(88, 214, 141, 0.28)', edge: '#2f9e5f', label: '#0d5c31' },
    { fill: 'rgba(214, 122, 255, 0.26)', edge: '#a552d6', label: '#5c1f80' },
    { fill: 'rgba(255, 122, 122, 0.26)', edge: '#d64545', label: '#7d1f1f' },
    { fill: 'rgba(0, 200, 200, 0.24)', edge: '#128f8f', label: '#0a5454' }
  ];

  const state = {
    sources: [],        // the current answer's evidence
    nodes: new Map(),   // sourceId -> { layer, marks: Map<page, El[]>, color }
    activeId: null,
    follow: true
  };

  const pageNode = (n) => (window.Reader && window.Reader.pageElement ? window.Reader.pageElement(n) : null);

  function clear() {
    for (const entry of state.nodes.values()) {
      for (const marks of entry.marks.values()) {
        for (const el of marks) {
          if (el.parentNode) el.parentNode.removeChild(el);
        }
      }
      if (entry.layer && entry.layer.parentNode) entry.layer.parentNode.removeChild(entry.layer);
    }
    state.nodes.clear();
    state.sources = [];
    state.activeId = null;
  }

  function layerFor(pageNumber) {
    const host = pageNode(pageNumber);
    if (!host) return null;
    let layer = host.querySelector(':scope > .ai-hl-layer');
    if (!layer) {
      layer = document.createElement('div');
      layer.className = 'ai-hl-layer';
      layer.dataset.page = String(pageNumber);
      host.appendChild(layer);
    }
    return layer;
  }

  /**
   * Replace the highlights with a new answer's evidence.
   *
   * @param {Array} sources [{id, page, rects, precise, quote}]
   * @param {Object} [opts] { activeId, follow }
   */
  function apply(sources, { activeId = null, follow = null } = {}) {
    clear();
    if (follow != null) state.follow = !!follow;
    const list = Array.isArray(sources) ? sources.filter((s) => s && Array.isArray(s.rects) && s.rects.length) : [];
    state.sources = list;

    list.forEach((source, index) => {
      const color = PALETTE[index % PALETTE.length];
      const layer = layerFor(source.page);
      const entry = { layer, color, marks: new Map(), source };
      state.nodes.set(source.id, entry);
      if (!layer) return;

      const marks = [];
      source.rects.forEach((rect, i) => {
        const el = document.createElement('button');
        el.type = 'button';
        el.className = 'ai-hl ai-hl--enter';
        el.dataset.source = source.id;
        el.style.left = `${rect.x * 100}%`;
        el.style.top = `${rect.y * 100}%`;
        el.style.width = `${rect.w * 100}%`;
        el.style.height = `${rect.h * 100}%`;
        el.style.background = color.fill;
        el.style.setProperty('--ai-hl-edge', color.edge);
        el.style.setProperty('--ai-hl-delay', `${Math.min(600, index * 60 + i * 22)}ms`);
        el.title = source.quote ? source.quote.slice(0, 400) : `Source ${source.id}`;
        el.setAttribute('aria-label', `Source ${source.id} on page ${source.page}`);
        el.addEventListener('click', (e) => {
          e.stopPropagation();
          focus(source.id);
        });
        // The entrance animation is one-shot; keeping the class would restart it
        // on every repaint of this node.
        el.addEventListener('animationend', () => el.classList.remove('ai-hl--enter'), { once: true });
        layer.appendChild(el);
        marks.push(el);
      });
      entry.marks.set(source.page, marks);

      if (source.rects.length) {
        const badge = document.createElement('span');
        badge.className = 'ai-hl-badge';
        badge.textContent = source.id.replace(/^S/, '');
        badge.style.background = color.edge;
        badge.style.left = `${source.rects[0].x * 100}%`;
        badge.style.top = `${source.rects[0].y * 100}%`;
        layer.appendChild(badge);
        marks.push(badge);
        entry.marks.set(source.page, marks);
      }
    });

    if (activeId) state.activeId = activeId;
  }

  /** Wait briefly for the flipbook to actually land on a page before scrolling. */
  function waitForPage(page, timeoutMs = 900) {
    return new Promise((resolve) => {
      const started = Date.now();
      const tick = () => {
        const now = window.Reader && window.Reader.page ? window.Reader.page() : page;
        if (now === page || Date.now() - started > timeoutMs) resolve();
        else setTimeout(tick, 60);
      };
      tick();
    });
  }

  function scrollTo(el) {
    const stage = document.getElementById('readerStage');
    if (!stage || !el) return;
    const scrollable = stage.scrollHeight > stage.clientHeight + 4 || stage.scrollWidth > stage.clientWidth + 4;
    if (!scrollable) return;
    const box = el.getBoundingClientRect();
    const host = stage.getBoundingClientRect();
    const targetY = stage.scrollTop + (box.top - host.top) - host.height / 2 + box.height / 2;
    const targetX = stage.scrollLeft + (box.left - host.left) - host.width / 2 + box.width / 2;
    stage.scrollTo({ top: Math.max(0, targetY), left: Math.max(0, targetX), behavior: 'smooth' });
  }

  /**
   * Navigate to a source and emphasize it: the citation-click path and the
   * automatic "scroll to the most relevant passage" after an answer both use this.
   */
  async function focus(sourceId, { navigate = true, pulse = true } = {}) {
    const entry = state.nodes.get(sourceId);
    if (!entry) return { focused: false };
    const source = entry.source;
    if (navigate && window.Reader && window.Reader.goToPageNumber) {
      window.Reader.goToPageNumber(source.page);
      await waitForPage(source.page);
    }
    state.activeId = sourceId;
    for (const [id, e] of state.nodes) {
      for (const marks of e.marks.values()) {
        for (const el of marks) el.classList.toggle('is-active', id === sourceId);
      }
    }
    const marks = entry.marks.get(source.page) || [];
    const target = marks.find((m) => m.classList.contains('ai-hl')) || marks[0];
    if (target) {
      scrollTo(target);
      if (pulse) {
        target.classList.remove('ai-hl--pulse');
        // Force a reflow so the animation restarts on a repeat click.
        void target.offsetWidth;
        target.classList.add('ai-hl--pulse');
        target.addEventListener('animationend', () => target.classList.remove('ai-hl--pulse'), { once: true });
      }
    }
    return { focused: true, page: source.page };
  }

  /** A layer can be missing because its page has not rasterised yet. Called by
   *  the panel after navigation so a mark appears on a page opened late. */
  function reattach() {
    for (const [id, entry] of state.nodes) {
      const source = entry.source;
      const layer = layerFor(source.page);
      if (!layer || layer === entry.layer) continue;
      entry.layer = layer;
      for (const marks of entry.marks.values()) {
        for (const el of marks) layer.appendChild(el);
      }
    }
  }

  function list() {
    return state.sources.map((s) => ({ id: s.id, page: s.page, precise: s.precise !== false }));
  }

  function colorFor(sourceId) {
    const ids = [...state.nodes.keys()];
    const index = ids.indexOf(sourceId);
    return PALETTE[(index < 0 ? 0 : index) % PALETTE.length];
  }

  window.AIHighlights = {
    apply,
    focus,
    clear,
    reattach,
    list,
    colorFor,
    get active() { return state.activeId; },
    get follow() { return state.follow; },
    set follow(v) { state.follow = !!v; },
    get count() { return state.nodes.size; },
    PALETTE
  };
})();
