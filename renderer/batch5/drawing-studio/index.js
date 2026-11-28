/* ============================================================================
   Batch 5 / Feature 43 — Professional Drawing & Annotation Studio (renderer).

   Additive SVG overlay only: every annotation is a vector node in a per-page
   <svg viewBox="0 0 1 1" preserveAspectRatio="none"> that is appended to the
   page container. Nothing inside the PDF (canvas/img/text layer) is touched.
   All stored geometry is normalized 0..1 relative to the original page.

   Public contract: window.Batch5['drawing-studio'] = { name, init, destroy }.
   Node-safe at require time: no DOM access until init().
   ========================================================================== */
(() => {
  'use strict';

  const W = typeof window !== 'undefined' ? window : null;
  const D = W && W.document ? W.document : null;
  const C = (W && W.Batch5DrawingCore) ||
    (typeof require === 'function' ? require('./core.js') : null);
  const U = (W && W.Batch5Util) || null;
  const NS = 'http://www.w3.org/2000/svg';

  const DEFAULT_COLOR = '#2b5cff';
  const SWATCHES = ['#2b5cff', '#e03636', '#f2a516', '#20a46a', '#8b5cf6', '#111827', '#ffffff'];
  const TONE_COLORS = {
    butter: '#fff3bf', mint: '#d3f9d8', sky: '#d0ebff',
    lilac: '#e5dbff', peach: '#ffe3c2', rose: '#ffd6e0'
  };
  const GLYPHS = {
    select: '↖', pen: '✎', pencil: '✏', highlighter: '▨', eraser: '⌫',
    arrow: '↗', line: '╱', circle: '○', ellipse: '⬭', rectangle: '▭',
    freehand: '〰', polygon: '⬡', text: 'T', sticky: '▤', measure: '⇔'
  };
  const TOOL_LABELS = {
    select: 'Select and transform', pen: 'Pen', pencil: 'Pencil',
    highlighter: 'Highlighter', eraser: 'Eraser', arrow: 'Arrow', line: 'Line',
    circle: 'Circle', ellipse: 'Ellipse', rectangle: 'Rectangle',
    freehand: 'Freehand', polygon: 'Polygon', text: 'Text',
    sticky: 'Sticky note', measure: 'Measure'
  };
  const SHORTCUTS = {
    v: 'select', p: 'pen', b: 'pencil', h: 'highlighter', e: 'eraser',
    a: 'arrow', l: 'line', c: 'circle', o: 'ellipse', r: 'rectangle',
    f: 'freehand', g: 'polygon', t: 'text', n: 'sticky', m: 'measure'
  };
  const PAGE_SELECTORS = [
    '[data-b5-page-host]', '.an-page', '.pdf-page', '.document-page',
    '[data-page-number]', '[data-page]', '.page', '.flipbook-page'
  ];

  // ---------------------------------------------------------------------------
  // Local DOM helpers (Batch5Util when present, private fallbacks otherwise).
  // ---------------------------------------------------------------------------

  function el(tag, attrs, children) {
    if (U && typeof U.el === 'function') return U.el(tag, attrs, children);
    const node = D.createElement(tag);
    if (attrs) {
      for (const key of Object.keys(attrs)) {
        const value = attrs[key];
        if (value == null || value === false) continue;
        if (key === 'class') node.className = String(value);
        else if (key === 'text') node.textContent = String(value);
        else node.setAttribute(key, String(value));
      }
    }
    if (Array.isArray(children)) {
      children.forEach((child) => {
        if (child == null) return;
        node.appendChild(typeof child === 'string' || typeof child === 'number'
          ? D.createTextNode(String(child)) : child);
      });
    } else if (children != null) {
      node.appendChild(typeof children === 'string' || typeof children === 'number'
        ? D.createTextNode(String(children)) : children);
    }
    return node;
  }
  function svgEl(tag, attrs) {
    const node = D.createElementNS(NS, tag);
    if (attrs) for (const key of Object.keys(attrs)) {
      if (attrs[key] != null) node.setAttribute(key, String(attrs[key]));
    }
    return node;
  }
  function listen(target, type, handler, options) {
    if (!target || typeof target.addEventListener !== 'function') return () => {};
    target.addEventListener(type, handler, options);
    return () => {
      try { target.removeEventListener(type, handler, options); } catch (_) { /* detached */ }
    };
  }
  function debounce(fn, wait) {
    if (U && typeof U.debounce === 'function') return U.debounce(fn, wait);
    let timer = 0;
    return function (...args) {
      clearTimeout(timer);
      timer = setTimeout(() => fn.apply(this, args), Math.max(0, wait || 0));
    };
  }
  function isTypingTarget(node) {
    if (!node || node.nodeType !== 1) return false;
    const tag = String(node.tagName || '').toLowerCase();
    return tag === 'input' || tag === 'textarea' || tag === 'select' || node.isContentEditable === true;
  }
  function rectOf(page) {
    return page && typeof page.getBoundingClientRect === 'function'
      ? page.getBoundingClientRect() : { left: 0, top: 0, width: 1, height: 1 };
  }
  function aspectOf(page) {
    const r = rectOf(page);
    return r.width > 0 && r.height > 0 ? r.height / r.width : 1.4;
  }
  function pathFromPoints(points) {
    const pts = points || [];
    if (!pts.length) return '';
    let d = 'M ' + pts[0][0] + ' ' + pts[0][1];
    if (pts.length === 1) return d + ' L ' + pts[0][0] + ' ' + pts[0][1];
    for (let i = 1; i < pts.length - 1; i++) {
      const mx = (pts[i][0] + pts[i + 1][0]) / 2;
      const my = (pts[i][1] + pts[i + 1][1]) / 2;
      d += ' Q ' + pts[i][0] + ' ' + pts[i][1] + ' ' + mx + ' ' + my;
    }
    const last = pts[pts.length - 1];
    return d + ' L ' + last[0] + ' ' + last[1];
  }

  // ---------------------------------------------------------------------------
  // State
  // ---------------------------------------------------------------------------

  const S = {
    ctx: null, root: null, toolButtons: null, statusEl: null, layersEl: null,
    bindings: [], history: null, tool: 'pen', color: DEFAULT_COLOR,
    strokeWidth: 2.5, opacity: 1, fillMode: 'none',
    items: [], layers: {}, selection: new Set(), bookId: null,
    active: false, gesture: null, editing: null, clipboard: [],
    observer: null, off: [], offBridge: null, hydrated: false, localEdits: 0,
    sawPenAt: 0, groupSeq: 0, destroyed: false, resizeScheduled: false
  };
  if (C) S.layers = C.defaultLayers();

  function snapshot() {
    return { items: C.clone(S.items), layers: C.clone(S.layers) };
  }
  function currentPageNum() {
    if (S.gesture && S.gesture.pageNum) return S.gesture.pageNum;
    const first = S.bindings.find((b) => b && b.visible);
    return first ? first.pageNum : 1;
  }
  function bindingForPage(pageNum) {
    return S.bindings.find((b) => b.pageNum === pageNum) || null;
  }
  function pageItems(pageNum) {
    return S.items.filter((a) => a && a.page === pageNum);
  }
  function isEditable(a) {
    if (!a || a.locked) return false;
    const layer = S.layers[a.layerId];
    return Boolean(!layer || (!layer.locked && layer.visible !== false));
  }
  function visible(a) {
    if (!a || a.hidden) return false;
    const layer = S.layers[a.layerId];
    return Boolean(!layer || layer.visible !== false);
  }
  function selectedItems() {
    return S.items.filter((a) => S.selection.has(a.id));
  }
  function expandGroups(ids) {
    const out = new Set(ids || []);
    const groups = new Set();
    for (const id of out) {
      const a = S.items.find((x) => x.id === id);
      if (a && a.groupId) groups.add(a.groupId);
    }
    if (groups.size) {
      S.items.forEach((a) => { if (a && a.groupId && groups.has(a.groupId)) out.add(a.id); });
    }
    return out;
  }

  // ---------------------------------------------------------------------------
  // Persistence: always in-memory authoritative; bridge is best-effort.
  // ---------------------------------------------------------------------------

  function callBridge(op, payload) {
    const bridge = S.ctx && S.ctx.bridge;
    if (!bridge || typeof bridge.call !== 'function') return Promise.resolve(null);
    try {
      return Promise.resolve(bridge.call(op, payload || {}));
    } catch (_) {
      return Promise.resolve(null);
    }
  }
  function persist(upserts, removals) {
    if (!S.bookId) return;
    const up = Array.isArray(upserts) ? upserts : [];
    const rm = Array.isArray(removals) ? removals : [];
    for (const a of up) {
      callBridge('batch5:drawing-studio:upsert', {
        bookId: S.bookId, annotation: C.clone(a), source: 'renderer'
      }).catch(() => {});
    }
    for (const id of rm) {
      callBridge('batch5:drawing-studio:remove', {
        bookId: S.bookId, id: String(id), source: 'renderer'
      }).catch(() => {});
    }
  }
  function persistDiff(before, after) {
    const prev = new Map((before || []).map((a) => [a.id, a]));
    const next = new Map((after || []).map((a) => [a.id, a]));
    const up = [];
    const rm = [];
    prev.forEach((a, id) => { if (!next.has(id)) rm.push(id); });
    next.forEach((a, id) => { if (!prev.has(id) || !C.same(prev.get(id), a)) up.push(a); });
    persist(up, rm);
  }
  function unwrapList(value) {
    if (Array.isArray(value)) return value;
    if (value && typeof value === 'object') {
      if (Array.isArray(value.items)) return value.items;
      if (Array.isArray(value.annotations)) return value.annotations;
      if (value.data) return unwrapList(value.data);
    }
    return [];
  }
  function hydrate() {
    if (!S.bookId || S.hydrated) return;
    S.hydrated = true;
    callBridge('batch5:drawing-studio:list', { bookId: S.bookId }).then((res) => {
      if (S.destroyed || S.localEdits > 0) return;
      const list = C.normalizeAll(unwrapList(res), S.bookId);
      if (!list.length && res == null) return; // bridge absent: keep in-memory state
      S.items = list;
      S.selection.clear();
      if (S.history) S.history.clear();
      renderAll();
      refreshToolbar();
    }).catch(() => {});
  }
  function resolveBookId(ctx) {
    const tries = [
      ctx && ctx.bookId, ctx && ctx.documentId, ctx && ctx.document && ctx.document.id,
      W && W.Reader && W.Reader.currentBook && W.Reader.currentBook.id,
      W && W.Reader && W.Reader.bookId,
      W && W.TabManager && W.TabManager.active && W.TabManager.active.bookId
    ];
    for (const value of tries) {
      if (value != null && String(value) !== '') return String(value);
    }
    return null;
  }

  // ---------------------------------------------------------------------------
  // Mutation helpers
  // ---------------------------------------------------------------------------

  function commit(before, changedIds, removedIds) {
    const after = snapshot();
    if (S.history) S.history.push(before, after);
    S.localEdits += 1;
    const changed = (changedIds || []).map((id) => S.items.find((a) => a.id === id)).filter(Boolean);
    persist(changed, removedIds || []);
    refreshToolbar();
  }
  function applyState(next, previousItems) {
    const before = previousItems || C.clone(S.items);
    S.items = C.clone((next && next.items) || []);
    S.layers = C.clone((next && next.layers) || C.defaultLayers());
    const ids = new Set(S.items.map((a) => a.id));
    for (const id of Array.from(S.selection)) if (!ids.has(id)) S.selection.delete(id);
    renderAll();
    persistDiff(before, S.items);
    refreshToolbar();
  }
  function undo() {
    if (!S.history || !S.history.canUndo()) return false;
    const before = C.clone(S.items);
    const state = S.history.undo();
    if (!state) return false;
    applyState(state, before);
    return true;
  }
  function redo() {
    if (!S.history || !S.history.canRedo()) return false;
    const before = C.clone(S.items);
    const state = S.history.redo();
    if (!state) return false;
    applyState(state, before);
    return true;
  }
  function addItem(raw, before) {
    const record = C.normalizeAnnotation(raw, S.bookId);
    if (!record) return null;
    record.zIndex = C.nextZIndex(S.items, record.page);
    S.items.push(record);
    expandGroups(S.selection).add(record.id);
    S.selection = new Set([record.id]);
    commit(before || snapshot(), [record.id], []);
    renderAll();
    return record;
  }
  function removeIds(ids, before, options) {
    const list = new Set(expandGroups(ids || []));
    const removed = [];
    S.items = S.items.filter((a) => {
      if (!list.has(a.id) || !isEditable(a)) return true;
      removed.push(a.id);
      return false;
    });
    removed.forEach((id) => S.selection.delete(id));
    if (!(options && options.deferCommit)) commit(before || snapshot(), [], removed);
    renderAll();
    return removed;
  }
  function setSelection(ids, additive) {
    const next = additive ? new Set(S.selection) : new Set();
    expandGroups(ids || []).forEach((id) => next.add(id));
    S.selection = next;
    refreshToolbar();
    renderAll();
  }
  function toggleLocked(ids, locked) {
    const before = snapshot();
    const changed = [];
    expandGroups(ids || []).forEach((id) => {
      const a = S.items.find((x) => x.id === id);
      if (!a) return;
      a.locked = locked == null ? !a.locked : Boolean(locked);
      changed.push(a.id);
    });
    if (changed.length) commit(before, changed, []);
    refreshToolbar();
    return changed;
  }

  // ---------------------------------------------------------------------------
  // SVG rendering
  // ---------------------------------------------------------------------------

  function renderPage(binding) {
    if (!binding || !binding.svg || !binding.html) return;
    const svg = binding.svg;
    const html = binding.html;
    // An open text editor owns its own subtree; do not evict its caret.
    if (S.editing && S.editing.pageNum === binding.pageNum) return;
    while (svg.firstChild) svg.removeChild(svg.firstChild);
    while (html.firstChild) html.removeChild(html.firstChild);

    const pageNum = binding.pageNum;
    const rect = rectOf(binding.page);
    const aspect = rect.width > 0 && rect.height > 0 ? rect.height / rect.width : 1.4;
    const list = C.sortForRender(pageItems(pageNum), S.layers).filter(visible);

    for (const a of list) {
      if (a.type === 'text' || a.type === 'sticky') renderHtmlItem(a, html, pageNum);
      else svg.appendChild(renderVector(a, binding, aspect, false));
    }
    if (S.gesture && S.gesture.pageNum === pageNum) {
      const g = S.gesture;
      if (g.preview) svg.appendChild(renderVector(g.preview, binding, aspect, true));
      if (g.kind === 'marquee' && g.start && g.current) {
        const x = Math.min(g.start.x, g.current.x);
        const y = Math.min(g.start.y, g.current.y);
        svg.appendChild(svgEl('rect', {
          x, y, width: Math.abs(g.current.x - g.start.x), height: Math.abs(g.current.y - g.start.y),
          class: 'b5-ds-marquee', 'vector-effect': 'non-scaling-stroke'
        }));
      }
    }
    if (S.selection.size) {
      const sel = selectedItems().filter((a) => a.page === pageNum && visible(a));
      if (sel.length) svg.appendChild(renderSelectionChrome(sel, binding));
    }
  }
  function renderAll() {
    if (!C) return;
    S.bindings.forEach(renderPage);
  }

  function fillAttrs(a) {
    const d = a.data || {};
    if (S.fillMode === 'solid') return { fill: a.color, 'fill-opacity': 1 };
    if (S.fillMode === 'tint') return { fill: a.color, 'fill-opacity': 0.18 };
    if (d.fillColor && d.fillColor !== 'transparent') {
      return { fill: d.fillColor, 'fill-opacity': 1 };
    }
    return { fill: 'none' };
  }

  function vectorBase(a, preview) {
    const d = a.data || {};
    const dashed = d.dashed === true || a.type === 'measure' || (Array.isArray(d.dashArray) && d.dashArray.length);
    return {
      'data-b5-id': a.id,
      stroke: a.color || DEFAULT_COLOR,
      'stroke-width': C.strokeWidthFor(a.type || d.toolType, a.strokeWidth),
      'stroke-opacity': preview ? Math.min(0.7, C.opacityFor(a.type, a.opacity) + 0.15) : C.opacityFor(a.type, a.opacity),
      'stroke-linecap': 'round',
      'stroke-linejoin': 'round',
      'stroke-dasharray': dashed ? '8 5' : null,
      'vector-effect': 'non-scaling-stroke',
      class: 'b5-ds-vector' + (a.type === 'highlighter' || d.toolType === 'highlighter' ? ' b5-ds-highlighter' : '') +
        (preview ? ' b5-ds-preview' : '')
    };
  }

  function arrowHeadPoints(a, aspect, rect, reverse) {
    const d = a.data || {};
    const p0 = reverse ? d.b : d.a;
    const p1 = reverse ? d.a : d.b;
    if (!p0 || !p1) return '';
    const angle = Math.atan2((p1.y - p0.y) * aspect, p1.x - p0.x);
    const size = C.clamp(d.headSize || 12, 4, 40);
    const sx = size / Math.max(1, rect.width);
    const sy = size / Math.max(1, rect.height);
    const spread = Math.PI / 7;
    const p = (len, ang) => [
      C.clamp01(p1.x - Math.cos(ang) * len * sx),
      C.clamp01(p1.y - Math.sin(ang) * len * sy)
    ];
    const q1 = p(size, angle - spread);
    const q2 = p(size * 0.72, angle);
    const q3 = p(size, angle + spread);
    return [p1.x, p1.y, q1[0], q1[1], q2[0], q2[1], q3[0], q3[1]]
      .map((n) => C.round(n, 6)).join(' ');
  }

  function renderVector(a, binding, aspect, preview) {
    const d = a.data || {};
    const box = C.boundsOf(a);
    const rect = rectOf(binding.page);
    const group = svgEl('g', {
      class: 'b5-ds-item' + (S.selection.has(a.id) ? ' is-selected' : ''),
      transform: a.rotation ? 'rotate(' + a.rotation + ' ' + (box.x + box.width / 2) + ' ' +
        (box.y + box.height / 2) + ')' : null
    });
    const base = vectorBase(a, preview);
    const tool = a.type === 'freehand' ? (d.toolType || 'pen') : a.type;

    if (a.type === 'freehand' || (a.type === 'shape' && d.shapeKind === 'polygon')) {
      const pts = d.points || [];
      if (pts.length < 1) return group;
      if (d.pressureUsed && !preview && pts.length > 2 && pts.length < 1600 &&
        (tool === 'pen' || tool === 'pencil' || tool === 'freehand')) {
        for (let i = 1; i < pts.length; i++) {
          const seg = Object.assign({}, base, {
            d: 'M ' + pts[i - 1][0] + ' ' + pts[i - 1][1] + ' L ' + pts[i][0] + ' ' + pts[i][1],
            'stroke-width': Math.max(0.6, C.strokeWidthFor(tool, a.strokeWidth) *
              (0.55 + C.clamp(pts[i][2], 0, 1, 0.5) * 0.9))
          });
          group.appendChild(svgEl('path', seg));
        }
      } else {
        group.appendChild(svgEl('path', Object.assign({}, base, { d: pathFromPoints(pts) })));
      }
      return group;
    }

    if (a.type === 'shape') {
      const fill = fillAttrs(a);
      if (d.shapeKind === 'circle' || d.shapeKind === 'ellipse') {
        group.appendChild(svgEl('ellipse', Object.assign({}, base, fill, {
          cx: box.x + box.width / 2, cy: box.y + box.height / 2,
          rx: box.width / 2, ry: box.height / 2
        })));
      } else if (d.shapeKind === 'polygon') {
        group.appendChild(svgEl('polygon', Object.assign({}, base, fill, {
          points: (d.points || []).map((p) => p[0] + ',' + p[1]).join(' ')
        })));
      } else {
        group.appendChild(svgEl('rect', Object.assign({}, base, fill, {
          x: box.x, y: box.y, width: box.width, height: box.height, rx: 0.002
        })));
      }
      return group;
    }

    if (a.type === 'line' || a.type === 'arrow' || a.type === 'measure') {
      const p0 = d.a || { x: box.x, y: box.y };
      const p1 = d.b || { x: box.x + box.width, y: box.y + box.height };
      group.appendChild(svgEl('line', Object.assign({}, base, {
        x1: p0.x, y1: p0.y, x2: p1.x, y2: p1.y
      })));
      if (a.type === 'arrow') {
        group.appendChild(svgEl('polygon', Object.assign({}, base, {
          fill: a.color, 'fill-opacity': 1, stroke: 'none',
          points: arrowHeadPoints(a, aspect, rect, false)
        })));
        if (d.doubleHeaded) {
          group.appendChild(svgEl('polygon', Object.assign({}, base, {
            fill: a.color, 'fill-opacity': 1, stroke: 'none',
            points: arrowHeadPoints(a, aspect, rect, true)
          })));
        }
      }
      if (a.type === 'measure') {
        const t = 5 / Math.max(1, rect.width);
        group.appendChild(svgEl('line', Object.assign({}, base, {
          x1: p0.x - t, y1: p0.y, x2: p0.x + t, y2: p0.y
        })));
        group.appendChild(svgEl('line', Object.assign({}, base, {
          x1: p1.x - t, y1: p1.y, x2: p1.x + t, y2: p1.y
        })));
      }
      return group;
    }
    return group;
  }

  function renderHtmlItem(a, html, pageNum) {
    const node = el('div', {
      class: 'b5-ds-htmlitem b5-ds-' + a.type + (S.selection.has(a.id) ? ' is-selected' : ''),
      'data-b5-id': a.id,
      style: {
        left: (a.x * 100) + '%', top: (a.y * 100) + '%',
        width: (a.width * 100) + '%',
        transform: a.rotation ? 'rotate(' + a.rotation + 'deg)' : '',
        opacity: String(a.opacity)
      }
    });
    if (a.type === 'sticky') {
      node.classList.add('b5-ds-tone-' + (a.data && a.data.tone || 'butter'));
      node.style.minHeight = Math.max(34, a.height * 600) + 'px';
    }
    if (a.data && a.data.fontSize) node.style.fontSize = a.data.fontSize + 'px';
    node.textContent = (a.data && a.data.text) || (a.type === 'sticky' ? 'Note' : 'Text');
    node.addEventListener('dblclick', (e) => {
      e.preventDefault();
      e.stopPropagation();
      openEditor(a, pageNum, node);
    });
    html.appendChild(node);

    if (a.type === 'measure') {
      const m = C.formatMeasurement(a, {
        aspect: aspectOf(currentPage()),
        pageWidthPt: S.measureOpts && S.measureOpts.pageWidthPt,
        pageHeightPt: S.measureOpts && S.measureOpts.pageHeightPt
      });
      const label = el('span', {
        class: 'b5-ds-measure-label',
        style: {
          left: ((a.data.a.x + a.data.b.x) / 2 * 100) + '%',
          top: ((a.data.a.y + a.data.b.y) / 2 * 100) + '%'
        },
        title: m.detail,
        text: m.label
      });
      html.appendChild(label);
    }
  }

  function currentPage() {
    const binding = bindingForPage(currentPageNum());
    return binding ? binding.page : null;
  }

  function openEditor(a, pageNum, node) {
    if (S.editing) closeEditor(true);
    const before = snapshot();
    const ta = el('textarea', { class: 'b5-ds-editor', 'aria-label': a.type === 'sticky' ? 'Sticky note text' : 'Annotation text' });
    ta.value = (a.data && a.data.text) || '';
    ta.rows = 3;
    node.textContent = '';
    node.appendChild(ta);
    S.editing = { itemId: a.id, pageNum, node, textarea: ta, before, original: ta.value };
    const commitEdit = (e) => {
      if (e && e.type === 'keydown' && e.key !== 'Enter') return;
      if (e && e.type === 'keydown' && (e.shiftKey || e.metaKey || e.ctrlKey)) return;
      closeEditor(false);
    };
    ta.addEventListener('blur', closeEditor.bind(null, false));
    ta.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); closeEditor(true); }
      else if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); e.stopPropagation(); closeEditor(false); }
    });
    ta.addEventListener('pointerdown', (e) => e.stopPropagation());
    ta.addEventListener('click', (e) => e.stopPropagation());
    try { ta.focus(); ta.select(); } catch (_) { /* focus unavailable in stub DOM */ }
    void commitEdit;
  }
  function closeEditor(cancel) {
    const ed = S.editing;
    if (!ed) return;
    S.editing = null;
    const item = S.items.find((x) => x.id === ed.itemId);
    const value = ed.textarea ? ed.textarea.value : '';
    if (item && !cancel) {
      item.data = item.data || {};
      item.data.text = value;
      item.updatedAt = new Date().toISOString();
      commit(ed.before, [item.id], []);
    }
    renderAll();
  }

  function renderSelectionChrome(sel, binding) {
    const box = C.groupBounds(sel);
    const rect = rectOf(binding.page);
    const hx = 9 / Math.max(1, rect.width);
    const hy = 9 / Math.max(1, rect.height);
    const group = svgEl('g', { class: 'b5-ds-chrome' });
    group.appendChild(svgEl('rect', {
      x: box.x, y: box.y, width: box.width, height: box.height,
      class: 'b5-ds-selbox', 'vector-effect': 'non-scaling-stroke'
    }));
    const handles = [
      ['nw', box.x, box.y], ['n', box.x + box.width / 2, box.y],
      ['ne', box.x + box.width, box.y], ['e', box.x + box.width, box.y + box.height / 2],
      ['se', box.x + box.width, box.y + box.height], ['s', box.x + box.width / 2, box.y + box.height],
      ['sw', box.x, box.y + box.height], ['w', box.x, box.y + box.height / 2]
    ];
    for (const [id, hx0, hy0] of handles) {
      group.appendChild(svgEl('rect', {
        x: hx0 - hx, y: hy0 - hy, width: hx * 2, height: hy * 2,
        class: 'b5-ds-handle', 'data-b5-handle': id,
        'vector-effect': 'non-scaling-stroke'
      }));
    }
    const cx = box.x + box.width / 2;
    const top = box.y - 26 / Math.max(1, rect.height);
    group.appendChild(svgEl('line', {
      x1: cx, y1: box.y, x2: cx, y2: top,
      class: 'b5-ds-rotate-stem', 'vector-effect': 'non-scaling-stroke'
    }));
    group.appendChild(svgEl('circle', {
      cx, cy: top, r: 6 / Math.max(1, rect.width),
      class: 'b5-ds-handle b5-ds-rotate', 'data-b5-handle': 'rotate',
      'vector-effect': 'non-scaling-stroke'
    }));
    return group;
  }

  // ---------------------------------------------------------------------------
  // Pointer gestures (pointer events only — mouse / trackpad / pen / touch)
  // ---------------------------------------------------------------------------

  function capture(svg, pointerId) {
    try { if (svg.setPointerCapture) svg.setPointerCapture(pointerId); } catch (_) { /* synthetic event */ }
  }
  function release(svg, pointerId) {
    try { if (svg.releasePointerCapture) svg.releasePointerCapture(pointerId); } catch (_) { /* gone */ }
  }
  function coalesced(e) {
    if (typeof e.getCoalescedEvents === 'function') {
      try {
        const list = e.getCoalescedEvents();
        if (list && list.length) return list;
      } catch (_) { /* fall through */ }
    }
    return [e];
  }
  function pressureOf(e) {
    return e.pointerType === 'pen' && C.num(e.pressure, 0) > 0 ? C.clamp(e.pressure, 0, 1) : 0.5;
  }

  function onPointerDown(e, binding) {
    if (!S.active || !C) return;
    if (e.button != null && e.button !== 0 && e.pointerType === 'mouse') return;
    if (e.pointerType === 'pen') S.sawPenAt = Date.now();
    if (e.pointerType === 'touch' && Date.now() - S.sawPenAt < 2500) return; // palm rejection
    if (S.editing) closeEditor(false);
    e.preventDefault();
    e.stopPropagation();
    capture(binding.svg, e.pointerId);
    const pos = C.toPagePos(e.clientX, e.clientY, rectOf(binding.page));
    const before = snapshot();
    const tool = S.tool;
    const priorGesture = S.gesture;
    const g = {
      kind: null, pointerId: e.pointerId, pageNum: binding.pageNum, binding,
      start: pos, current: pos, currentPrev: pos, before, pressure: pressureOf(e),
      originals: [], idMap: null, changed: [], removed: []
    };
    S.gesture = g;

    if (tool === 'eraser') {
      g.kind = 'erasing';
      eraseAt(pos.x, pos.y, binding, g);
      renderPage(binding);
      return;
    }
    if (tool === 'select') {
      const handle = e.target && e.target.getAttribute && e.target.getAttribute('data-b5-handle');
      const sel = selectedItems().filter((a) => a.page === binding.pageNum);
      if (handle && sel.length) {
        g.kind = handle === 'rotate' ? 'rotating' : 'resizing';
        g.handle = handle;
        g.box = C.groupBounds(sel);
        g.originals = C.clone(sel);
        g.rotationBase = sel.length === 1 ? C.num(sel[0].rotation, 0) : 0;
        return;
      }
      const aspect = aspectOf(binding.page);
      const tol = 10 / Math.max(1, rectOf(binding.page).width);
      let hit = null;
      const list = C.sortForRender(pageItems(binding.pageNum), S.layers).filter(visible);
      for (let i = list.length - 1; i >= 0; i--) {
        if (C.hitTest(list[i], pos.x, pos.y, { tolerance: tol, aspect })) { hit = list[i]; break; }
      }
      if (hit) {
        const additive = Boolean(e.shiftKey || e.metaKey || e.ctrlKey);
        if (!S.selection.has(hit.id) || additive) setSelection([hit.id], additive);
        const ids = expandGroups(S.selection);
        g.kind = 'moving';
        g.originals = C.clone(S.items.filter((a) => ids.has(a.id)));
        g.idMap = new Map(g.originals.map((a) => [a.id, S.items.find((x) => x.id === a.id)]));
        return;
      }
      if (!e.shiftKey) S.selection.clear();
      g.kind = 'marquee';
      g.additive = Boolean(e.shiftKey);
      renderPage(binding);
      return;
    }
    if (tool === 'text' || tool === 'sticky') {
      release(binding.svg, e.pointerId);
      S.gesture = null;
      const isSticky = tool === 'sticky';
      const w = 110 / Math.max(1, rectOf(binding.page).width);
      const h = (isSticky ? 96 : 34) / Math.max(1, rectOf(binding.page).height);
      const record = C.makeRecord({
        type: tool, page: binding.pageNum, bookId: S.bookId,
        x: C.clamp01(pos.x), y: C.clamp01(pos.y),
        width: C.clamp(w, 0.02, 0.5), height: h,
        data: { text: '', fontSize: isSticky ? 13 : 18, tone: 'butter' }
      });
      addItem(record, before);
      const item = S.items.find((a) => a.id === record.id);
      renderAll();
      const htmlNode = binding.html.querySelector('[data-b5-id="' + item.id + '"]');
      if (item && htmlNode) openEditor(item, binding.pageNum, htmlNode);
      return;
    }
    if (tool === 'polygon') {
      release(binding.svg, e.pointerId);
      g.kind = 'polygon';
      if (!g.polygon || g.polygon.pageNum !== binding.pageNum) {
        // A polygon spans several clicks: carry its vertices over from the
        // previous (already released) gesture instead of starting a new one.
        const prior = priorGesture && priorGesture.kind === 'polygon' && priorGesture.polygon &&
          priorGesture.polygon.pageNum === binding.pageNum ? priorGesture.polygon : null;
        g.polygon = prior || { pageNum: binding.pageNum, points: [] };
      }
      const point = [C.round(pos.x), C.round(pos.y)];
      const last = g.polygon.points[g.polygon.points.length - 1];
      if (!last || last[0] !== point[0] || last[1] !== point[1]) g.polygon.points.push(point);
      g.preview = C.makeRecord({
        type: 'shape', page: binding.pageNum, bookId: S.bookId,
        data: { shapeKind: 'polygon', points: g.polygon.points.slice() }
      });
      if (e.detail >= 2 && g.polygon.points.length >= 3) finishPolygon(g);
      else renderPage(binding);
      return;
    }
    if (C.FREEHAND_TOOLS.indexOf(tool) >= 0) {
      g.kind = 'drawing';
      g.preview = C.makeRecord({
        type: 'freehand', page: binding.pageNum, bookId: S.bookId,
        color: S.color, strokeWidth: S.strokeWidth, opacity: S.opacity,
        data: { points: [[C.round(pos.x), C.round(pos.y), g.pressure, Date.now()]], toolType: tool }
      });
      renderPage(binding);
      return;
    }
    if (C.SHAPE_TOOLS.indexOf(tool) >= 0 || C.SEGMENT_TOOLS.indexOf(tool) >= 0) {
      g.kind = 'creating';
      g.preview = previewFor(tool, binding.pageNum, pos, pos);
      renderPage(binding);
      return;
    }
    release(binding.svg, e.pointerId);
    S.gesture = null;
  }

  function previewFor(tool, pageNum, start, current, shift) {
    const rect = rectOf(currentPage() || document.body);
    let x0 = start.x, y0 = start.y, x1 = current.x, y1 = current.y;
    if (shift) {
      const dxPx = (x1 - x0) * Math.max(1, rect.width);
      const dyPx = (y1 - y0) * Math.max(1, rect.height);
      const side = Math.max(Math.abs(dxPx), Math.abs(dyPx));
      x1 = x0 + (dxPx >= 0 ? side : -side) / Math.max(1, rect.width);
      y1 = y0 + (dyPx >= 0 ? side : -side) / Math.max(1, rect.height);
    }
    const common = {
      page: pageNum, bookId: S.bookId, color: S.color,
      strokeWidth: S.strokeWidth, opacity: S.opacity
    };
    if (C.SEGMENT_TOOLS.indexOf(tool) >= 0) {
      return C.makeRecord(Object.assign({}, common, {
        type: tool,
        data: { a: { x: C.round(x0), y: C.round(y0) }, b: { x: C.round(x1), y: C.round(y1) },
          headSize: 12, dashed: tool === 'measure' }
      }));
    }
    if (tool === 'polygon') {
      return C.makeRecord(Object.assign({}, common, {
        type: 'shape', data: { shapeKind: 'polygon', points: [[x0, y0], [x1, y1]] }
      }));
    }
    return C.makeRecord(Object.assign({}, common, {
      type: 'shape',
      x: Math.min(x0, x1), y: Math.min(y0, y1),
      width: Math.abs(x1 - x0), height: Math.abs(y1 - y0),
      data: { shapeKind: C.SHAPE_KIND_BY_TOOL[tool] || 'rectangle' }
    }));
  }

  function onPointerMove(e, binding) {
    const g = S.gesture;
    if (!g || g.pointerId !== e.pointerId || g.pageNum !== binding.pageNum || !g.kind) return;
    const rect = rectOf(binding.page);
    const events = coalesced(e);
    for (const ev of events) {
      const pos = C.toPagePos(ev.clientX, ev.clientY, rect);
      const p = pressureOf(ev);
      if (g.kind === 'drawing' && g.preview) {
        const pts = g.preview.data.points;
        const tail = pts[pts.length - 1];
        if (!tail || Math.abs(tail[0] - pos.x) > 1e-5 || Math.abs(tail[1] - pos.y) > 1e-5) {
          pts.push([C.round(pos.x), C.round(pos.y), p, Date.now()]);
        }
      } else {
        g.current = pos;
      }
      if (g.kind === 'erasing') eraseAt(pos.x, pos.y, binding, g);
      else if (g.kind === 'moving') {
        const dx = pos.x - g.currentPrev.x;
        const dy = pos.y - g.currentPrev.y;
        for (const orig of g.originals) {
          const live = g.idMap.get(orig.id);
          if (!live) continue;
          const from = C.boundsOf(orig);
          const to = C.normalizeBBox(from.x + dx, from.y + dy, from.width, from.height);
          const mx = to.x - from.x, my = to.y - from.y;
          C.translateAnnotation(live, mx, my);
        }
      }
      g.currentPrev = pos;
    }
    if (g.kind === 'creating') {
      g.preview = previewFor(S.tool, g.pageNum, g.start, g.current, Boolean(e.shiftKey));
    } else if (g.kind === 'polygon') {
      g.preview = C.makeRecord({
        type: 'shape', page: g.pageNum, bookId: S.bookId, color: S.color,
        strokeWidth: S.strokeWidth, opacity: S.opacity,
        data: { shapeKind: 'polygon', points: g.polygon.points.concat([[g.current.x, g.current.y]]) }
      });
    } else if (g.kind === 'resizing') {
      applyResize(g, Boolean(e.shiftKey));
    } else if (g.kind === 'rotating') {
      applyRotate(g, Boolean(e.shiftKey), binding);
    }
    renderPage(binding);
  }

  function applyResize(g, shift) {
    const from = g.box;
    const dx = g.current.x - g.start.x;
    const dy = g.current.y - g.start.y;
    let x = from.x, y = from.y, w = from.width, h = from.height;
    const hnd = g.handle;
    if (hnd.indexOf('w') >= 0) { x = from.x + dx; w = from.width - dx; }
    if (hnd.indexOf('e') >= 0) { w = from.width + dx; }
    if (hnd.indexOf('n') >= 0) { y = from.y + dy; h = from.height - dy; }
    if (hnd.indexOf('s') >= 0) { h = from.height + dy; }
    if (shift && hnd.length === 2 && from.width > 0 && from.height > 0) {
      const ratio = from.width / from.height;
      if (Math.abs(w) / Math.max(0.0001, Math.abs(h)) > ratio) h = w / ratio;
      else w = h * ratio;
      if (hnd.indexOf('n') >= 0) y = from.y + from.height - h;
      if (hnd.indexOf('w') >= 0) x = from.x + from.width - w;
    }
    const to = C.normalizeBBox(x, y, w, h);
    g.originals.forEach((orig) => {
      const live = S.items.find((a) => a.id === orig.id);
      if (!live) return;
      C.scaleAnnotation(live, from, to);
    });
  }

  function applyRotate(g, shift, binding) {
    if (!g.originals.length) return;
    const center = { x: g.box.x + g.box.width / 2, y: g.box.y + g.box.height / 2 };
    const a0 = Math.atan2((g.start.y - center.y) * aspectOf(binding.page), g.start.x - center.x);
    const a1 = Math.atan2((g.current.y - center.y) * aspectOf(binding.page), g.current.x - center.x);
    let delta = (a1 - a0) * 180 / Math.PI;
    if (shift) delta = Math.round(delta / 15) * 15;
    g.originals.forEach((orig) => {
      const live = S.items.find((a) => a.id === orig.id);
      if (!live) return;
      live.rotation = (g.rotationBase + delta) % 360;
      live.updatedAt = new Date().toISOString();
    });
  }

  function eraseAt(x, y, binding, g) {
    const tol = 10 / Math.max(1, rectOf(binding.page).width);
    const aspect = aspectOf(binding.page);
    const hits = pageItems(binding.pageNum).filter((a) =>
      isEditable(a) && C.hitTest(a, x, y, { tolerance: tol, aspect }));
    if (!hits.length) return;
    const ids = new Set();
    hits.forEach((a) => {
      if (a.groupId) S.items.forEach((b) => { if (b.groupId === a.groupId) ids.add(b.id); });
      else ids.add(a.id);
    });
    S.items = S.items.filter((a) => !ids.has(a.id));
    ids.forEach((id) => {
      S.selection.delete(id);
      if (g) g.removed.push(id);
    });
  }

  function finishPolygon(g) {
    const pts = g.polygon.points.slice(0, 400);
    g.kind = null;
    S.gesture = null;
    if (pts.length < 3) { renderAll(); return; }
    const record = C.makeRecord({
      type: 'shape', page: g.pageNum, bookId: S.bookId,
      color: S.color, strokeWidth: S.strokeWidth, opacity: S.opacity,
      data: { shapeKind: 'polygon', points: pts }
    });
    addItem(record, g.before);
    renderAll();
  }

  function onPointerUp(e, binding) {
    const g = S.gesture;
    release(binding.svg, e.pointerId);
    if (!g || g.pointerId !== e.pointerId) return;
    // Polygons accumulate vertices across clicks; only finishPolygon()/cancel
    // paths clear them. Every other gesture ends with this pointer.
    if (g.kind !== 'polygon') S.gesture = null;
    if (g.kind === 'drawing' && g.preview) {
      const pts = g.preview.data.points.slice();
      if (pts.length === 1) {
        const p = pts[0];
        pts.push([C.clamp01(p[0] + 0.001), C.clamp01(p[1] + 0.001), p[2], p[3]]);
      }
      const record = C.makeRecord({
        type: 'freehand', page: g.pageNum, bookId: S.bookId,
        color: S.color, strokeWidth: S.strokeWidth, opacity: S.opacity,
        data: { points: pts, toolType: S.tool,
          pressureUsed: pts.some((p) => Math.abs(p[2] - 0.5) > 0.01) }
      });
      addItem(record, g.before);
    } else if (g.kind === 'creating' && g.preview) {
      const b = C.boundsOf(g.preview);
      const long = Math.max(b.width, b.height) >= 0.004;
      if (long) addItem(g.preview, g.before);
    } else if (g.kind === 'erasing') {
      commit(g.before, [], g.removed);
    } else if (g.kind === 'moving' || g.kind === 'resizing' || g.kind === 'rotating') {
      const ids = g.originals.map((a) => a.id);
      commit(g.before, ids, []);
    } else if (g.kind === 'marquee') {
      const r = {
        x: Math.min(g.start.x, g.current.x), y: Math.min(g.start.y, g.current.y),
        width: Math.abs(g.current.x - g.start.x), height: Math.abs(g.current.y - g.start.y)
      };
      const hits = C.marqueeHits(pageItems(g.pageNum).filter(isEditable), r).map((a) => a.id);
      setSelection(hits, g.additive);
    }
    renderAll();
    refreshToolbar();
  }

  function onPointerCancel(e, binding) {
    const g = S.gesture;
    release(binding.svg, e.pointerId);
    if (!g || g.pointerId !== e.pointerId) return;
    if (g.kind !== 'polygon') S.gesture = null;
    // Cancel keeps in-memory mutations but records no history entry; the
    // operator can still undo prior work and nothing is written half-finished.
    renderAll();
    refreshToolbar();
  }

  function onDoubleClick(e, binding) {
    if (!S.active || !C) return;
    if (S.tool === 'polygon' && S.gesture && S.gesture.kind === 'polygon' &&
      S.gesture.polygon && S.gesture.polygon.points.length >= 3) {
      finishPolygon(S.gesture);
      return;
    }
    const pos = C.toPagePos(e.clientX, e.clientY, rectOf(binding.page));
    const tol = 8 / Math.max(1, rectOf(binding.page).width);
    let hit = null;
    const list = C.sortForRender(pageItems(binding.pageNum), S.layers).filter(visible);
    for (let i = list.length - 1; i >= 0; i--) {
      if (C.hitTest(list[i], pos.x, pos.y, { tolerance: tol, aspect: aspectOf(binding.page) })) { hit = list[i]; break; }
    }
    if (hit && (hit.type === 'text' || hit.type === 'sticky')) {
      const node = binding.html.querySelector('[data-b5-id="' + hit.id + '"]');
      if (node) openEditor(hit, binding.pageNum, node);
    }
  }

  // ---------------------------------------------------------------------------
  // Page binding (all DOM created here is additive and removed by destroy()).
  // ---------------------------------------------------------------------------

  function discoverPages() {
    if (!D || !S.ctx) return [];
    const scope = S.ctx.host && S.ctx.host.querySelectorAll ? S.ctx.host : D;
    const found = [];
    for (const selector of PAGE_SELECTORS) {
      let nodes = [];
      try { nodes = Array.from(scope.querySelectorAll(selector)); } catch (_) { continue; }
      for (const node of nodes) {
        if (!node || found.indexOf(node) >= 0) continue;
        if (S.root && (node === S.root || S.root.contains(node))) continue;
        if (typeof node.getAttribute === 'function' && node.getAttribute('data-b5')) continue;
        found.push(node);
      }
    }
    return found;
  }
  function attachPages(pages) {
    if (!D || !C) return;
    const list = (Array.isArray(pages) ? pages : []).filter((p) => p && p.appendChild);
    for (const page of list) {
      if (S.bindings.some((b) => b.page === page)) continue;
      const declared = page.dataset ? C.num(page.dataset.page, NaN) : NaN;
      const pageNum = isFinite(declared) && declared > 0 ? Math.round(declared) : S.bindings.length + 1;
      const svg = svgEl('svg', {
        class: 'b5-ds-svg', 'data-b5': 'drawing-studio-overlay',
        viewBox: '0 0 1 1', preserveAspectRatio: 'none', 'aria-hidden': 'true'
      });
      const html = el('div', { class: 'b5-ds-html', 'data-b5': 'drawing-studio-html' });
      page.appendChild(svg);
      page.appendChild(html);
      const binding = { page, svg, html, pageNum, off: [] };
      binding.off.push(listen(svg, 'pointerdown', (e) => onPointerDown(e, binding)));
      binding.off.push(listen(svg, 'pointermove', (e) => onPointerMove(e, binding)));
      binding.off.push(listen(svg, 'pointerup', (e) => onPointerUp(e, binding)));
      binding.off.push(listen(svg, 'pointercancel', (e) => onPointerCancel(e, binding)));
      binding.off.push(listen(svg, 'lostpointercapture', (e) => {
        if (S.gesture && S.gesture.pointerId === e.pointerId && S.gesture.kind === 'polygon') return;
      }));
      binding.off.push(listen(svg, 'dblclick', (e) => onDoubleClick(e, binding)));
      binding.off.push(listen(svg, 'contextmenu', (e) => { if (S.active) { e.preventDefault(); e.stopPropagation(); } }));
      binding.off.push(listen(svg, 'click', (e) => { if (S.active) e.stopPropagation(); }));
      S.bindings.push(binding);
    }
    renderAll();
  }
  function detachPages() {
    for (const binding of S.bindings) {
      binding.off.forEach((off) => off());
      if (binding.svg && binding.svg.parentNode) binding.svg.parentNode.removeChild(binding.svg);
      if (binding.html && binding.html.parentNode) binding.html.parentNode.removeChild(binding.html);
    }
    S.bindings = [];
  }

  function observePages() {
    if (!D || !D.MutationObserver || !S.ctx) return;
    const target = S.ctx.host && S.ctx.host.appendChild ? S.ctx.host : D.body;
    const schedule = debounce(() => {
      if (S.destroyed) return;
      const before = S.bindings.length;
      attachPages(discoverPages());
      if (S.bindings.length !== before) renderAll();
    }, 120);
    S.observer = new D.MutationObserver(schedule);
    try { S.observer.observe(target, { childList: true, subtree: true }); } catch (_) { S.observer = null; }
  }

  // ---------------------------------------------------------------------------
  // Toolbar / layer panel DOM
  // ---------------------------------------------------------------------------

  function button(attrs, label) {
    const b = el('button', Object.assign({ type: 'button', class: 'b5-ds-btn' }, attrs));
    if (label != null) b.textContent = String(label);
    return b;
  }

  function buildToolbar(root) {
    const head = el('header', { class: 'b5-ds-head' }, [
      el('span', { class: 'b5-ds-title', text: 'Drawing Studio' }),
      el('span', { class: 'b5-ds-hint', text: 'Vector annotations · normalized coordinates' }),
      button({ 'data-b5-action': 'arm', 'aria-label': 'Arm drawing studio', title: 'Arm / disarm (Ctrl+Shift+D)', 'aria-pressed': 'false' }, 'Draw'),
      button({ 'data-b5-action': 'hide', 'aria-label': 'Hide drawing studio toolbar', title: 'Hide toolbar' }, '×')
    ]);
    root.appendChild(head);

    const bar = el('div', { class: 'b5-ds-bar', role: 'toolbar', 'aria-label': 'Drawing tools' });
    S.toolButtons = Object.create(null);
    for (const tool of C.TOOLS) {
      const b = button({
        'data-b5-tool': tool, 'aria-label': TOOL_LABELS[tool], title: TOOL_LABELS[tool],
        'aria-pressed': 'false', class: 'b5-ds-btn b5-ds-tool'
      }, GLYPHS[tool]);
      S.toolButtons[tool] = b;
      bar.appendChild(b);
    }
    root.appendChild(bar);

    const props = el('div', { class: 'b5-ds-props', role: 'group', 'aria-label': 'Appearance' });
    const swatches = el('div', { class: 'b5-ds-swatches', role: 'group', 'aria-label': 'Stroke colour' });
    for (const color of SWATCHES) {
      const sw = button({
        'data-b5-color': color, class: 'b5-ds-swatch',
        'aria-label': 'Colour ' + color, title: color,
        style: { background: color }
      });
      swatches.appendChild(sw);
    }
    props.appendChild(swatches);
    const custom = el('input', { type: 'color', value: S.color, 'aria-label': 'Custom stroke colour', class: 'b5-ds-color' });
    props.appendChild(custom);
    const width = el('input', { type: 'range', min: '1', max: '24', step: '0.5', value: String(S.strokeWidth), 'aria-label': 'Stroke width', class: 'b5-ds-width' });
    props.appendChild(width);
    const opacity = el('input', { type: 'range', min: '5', max: '100', step: '5', value: String(Math.round(S.opacity * 100)), 'aria-label': 'Opacity', class: 'b5-ds-opacity' });
    props.appendChild(opacity);
    const fill = el('select', { class: 'b5-ds-fill', 'aria-label': 'Shape fill' }, [
      el('option', { value: 'none', text: 'No fill' }),
      el('option', { value: 'tint', text: 'Tint' }),
      el('option', { value: 'solid', text: 'Solid' })
    ]);
    props.appendChild(fill);
    root.appendChild(props);

    const actions = el('div', { class: 'b5-ds-actions', role: 'group', 'aria-label': 'Object actions' });
    const actionDefs = [
      ['undo', 'Undo', '↶'], ['redo', 'Redo', '↷'], ['sep', '', ''],
      ['copy', 'Copy', '⧉'], ['paste', 'Paste', '📋'], ['sep', '', ''],
      ['group', 'Group', '⊞'], ['ungroup', 'Ungroup', '⊟'],
      ['lock', 'Lock / unlock', '🔒'], ['delete', 'Delete', '🗑'],
      ['sep', '', ''], ['layers', 'Layers', '☰'], ['clear', 'Clear page', '⌧']
    ];
    for (const [id, label, glyph] of actionDefs) {
      if (id === 'sep') { actions.appendChild(el('span', { class: 'b5-ds-sep' })); continue; }
      actions.appendChild(button({
        'data-b5-action': id, 'aria-label': label, title: label,
        'aria-pressed': id === 'lock' || id === 'layers' ? 'false' : null
      }, glyph));
    }
    root.appendChild(actions);

    S.statusEl = el('div', { class: 'b5-ds-status', role: 'status', 'aria-live': 'polite', text: 'Pen · nothing selected' });
    root.appendChild(S.statusEl);

    S.layersEl = el('aside', { class: 'b5-ds-layers', hidden: true, 'aria-label': 'Layers' });
    root.appendChild(S.layersEl);
  }

  function renderLayers() {
    if (!S.layersEl || !C) return;
    while (S.layersEl.firstChild) S.layersEl.removeChild(S.layersEl.firstChild);
    const title = el('div', { class: 'b5-ds-layers-title' }, [
      el('strong', { text: 'Layers' }),
      el('span', { text: 'PDF page is the base layer' })
    ]);
    S.layersEl.appendChild(title);
    const list = el('div', { class: 'b5-ds-layer-list', role: 'list' });
    for (const id of C.LAYER_IDS) {
      const layer = S.layers[id];
      if (!layer) continue;
      const count = pageItems(currentPageNum()).filter((a) => C.layerForType(a.type) === id).length;
      const row = el('div', { class: 'b5-ds-layer-row', role: 'listitem' }, [
        el('span', { class: 'b5-ds-layer-name', text: id }),
        el('span', { class: 'b5-ds-layer-count', text: String(count) }),
        button({ 'data-layer-id': id, 'data-layer-action': 'visible', 'aria-label': (layer.visible ? 'Hide' : 'Show') + ' ' + id + ' layer', 'aria-pressed': String(layer.visible !== false), title: 'Toggle visibility' }, layer.visible ? '◉' : '◎'),
        button({ 'data-layer-id': id, 'data-layer-action': 'lock', 'aria-label': (layer.locked ? 'Unlock' : 'Lock') + ' ' + id + ' layer', 'aria-pressed': String(layer.locked === true), title: 'Toggle lock' }, layer.locked ? '🔒' : '🔓')
      ]);
      list.appendChild(row);
    }
    S.layersEl.appendChild(list);

    const objects = el('div', { class: 'b5-ds-object-list', role: 'list' });
    const items = C.sortForRender(pageItems(currentPageNum()), S.layers).slice().reverse();
    if (!items.length) objects.appendChild(el('div', { class: 'b5-ds-empty', text: 'No annotations on this page.' }));
    for (const a of items) {
      objects.appendChild(el('div', {
        class: 'b5-ds-object-row' + (S.selection.has(a.id) ? ' is-selected' : ''),
        role: 'listitem', 'data-object-id': a.id
      }, [
        el('span', { class: 'b5-ds-object-type', text: a.type }),
        button({ 'data-object-action': 'select', 'aria-label': 'Select ' + a.type }, '↖'),
        button({ 'data-object-action': 'visible', 'aria-label': (a.hidden ? 'Show' : 'Hide') + ' ' + a.type }, a.hidden ? '◎' : '◉'),
        button({ 'data-object-action': 'lock', 'aria-label': (a.locked ? 'Unlock' : 'Lock') + ' ' + a.type }, a.locked ? '🔒' : '🔓')
      ]));
    }
    S.layersEl.appendChild(objects);
  }

  function refreshToolbar() {
    if (!S.root || !C) return;
    for (const tool of C.TOOLS) {
      const b = S.toolButtons && S.toolButtons[tool];
      if (!b) continue;
      const on = tool === S.tool;
      b.classList.toggle('is-active', on);
      b.setAttribute('aria-pressed', on ? 'true' : 'false');
    }
    const arm = S.root.querySelector('[data-b5-action="arm"]');
    if (arm) {
      arm.setAttribute('aria-pressed', S.active ? 'true' : 'false');
      arm.textContent = S.active ? 'Done' : 'Draw';
    }
    const undoBtn = S.root.querySelector('[data-b5-action="undo"]');
    const redoBtn = S.root.querySelector('[data-b5-action="redo"]');
    if (undoBtn) undoBtn.disabled = !S.history || !S.history.canUndo();
    if (redoBtn) redoBtn.disabled = !S.history || !S.history.canRedo();
    const lockBtn = S.root.querySelector('[data-b5-action="lock"]');
    const sel = selectedItems();
    if (lockBtn) lockBtn.setAttribute('aria-pressed', String(sel.length > 0 && sel.every((a) => a.locked)));
    const layersBtn = S.root.querySelector('[data-b5-action="layers"]');
    if (layersBtn) layersBtn.setAttribute('aria-pressed', String(Boolean(S.layersEl && !S.layersEl.hidden)));
    const colorInput = S.root.querySelector('.b5-ds-color');
    if (colorInput && colorInput.value !== S.color) colorInput.value = S.color;
    const width = S.root.querySelector('.b5-ds-width');
    if (width && String(width.value) !== String(S.strokeWidth)) width.value = String(S.strokeWidth);
    const opacity = S.root.querySelector('.b5-ds-opacity');
    if (opacity && String(opacity.value) !== String(Math.round(S.opacity * 100))) opacity.value = String(Math.round(S.opacity * 100));
    const fill = S.root.querySelector('.b5-ds-fill');
    if (fill) fill.value = S.fillMode;
    const count = sel.length;
    let text = TOOL_LABELS[S.tool] + ' · ';
    text += count === 0 ? 'nothing selected' : (count === 1 ? '1 selected' : count + ' selected');
    if (!S.active) text += ' · reading mode';
    if (S.statusEl && S.statusEl.textContent !== text) S.statusEl.textContent = text;
    renderLayers();
  }

  function onRootClick(e) {
    const target = e.target && e.target.closest ? e.target.closest('[data-b5-tool],[data-b5-color],[data-b5-action],[data-layer-id],[data-object-action]') : null;
    if (!target || !S.root.contains(target)) return;
    if (target.hasAttribute('data-b5-tool')) { setTool(target.getAttribute('data-b5-tool')); return; }
    if (target.hasAttribute('data-b5-color')) { setColor(target.getAttribute('data-b5-color')); return; }
    if (target.hasAttribute('data-layer-id')) {
      const id = target.getAttribute('data-layer-id');
      const kind = target.getAttribute('data-layer-action');
      if (kind === 'visible') setLayerVisible(id, S.layers[id] ? S.layers[id].visible === false : true);
      else setLayerLocked(id, S.layers[id] ? !S.layers[id].locked : false);
      return;
    }
    if (target.hasAttribute('data-object-action')) {
      const row = target.closest('[data-object-id]');
      const id = row && row.getAttribute('data-object-id');
      if (!id) return;
      const a = S.items.find((x) => x.id === id);
      if (!a) return;
      const kind = target.getAttribute('data-object-action');
      if (kind === 'select') setSelection([id], Boolean(e.shiftKey));
      else if (kind === 'visible') {
        const before = snapshot();
        a.hidden = !a.hidden;
        commit(before, [id], []);
        renderAll();
      } else if (kind === 'lock') toggleLocked([id]);
      return;
    }
    const action = target.getAttribute('data-b5-action');
    switch (action) {
      case 'arm': setActive(!S.active); break;
      case 'hide': if (S.root) S.root.classList.toggle('is-collapsed'); break;
      case 'undo': undo(); break;
      case 'redo': redo(); break;
      case 'copy': copy(); break;
      case 'paste': paste(); break;
      case 'group': group(); break;
      case 'ungroup': ungroup(); break;
      case 'lock': toggleLocked(Array.from(S.selection)); break;
      case 'delete': deleteSelected(); break;
      case 'layers': if (S.layersEl) { S.layersEl.hidden = !S.layersEl.hidden; refreshToolbar(); } break;
      case 'clear': clearPage(); break;
      default: break;
    }
  }

  function onRootInput(e) {
    const t = e.target;
    if (!t) return;
    if (t.classList.contains('b5-ds-color')) setColor(t.value);
    else if (t.classList.contains('b5-ds-width')) setStrokeWidth(t.value);
    else if (t.classList.contains('b5-ds-opacity')) setOpacity(Number(t.value) / 100);
    else if (t.classList.contains('b5-ds-fill')) { S.fillMode = t.value; refreshToolbar(); }
  }

  // ---------------------------------------------------------------------------
  // Actions
  // ---------------------------------------------------------------------------

  function setTool(tool) {
    if (!C || C.TOOLS.indexOf(tool) < 0) return S.tool;
    S.tool = tool;
    S.gesture = null;
    refreshToolbar();
    return S.tool;
  }
  function setColor(color) {
    if (typeof color !== 'string' || !/^#[0-9a-f]{6}$/i.test(color)) return S.color;
    S.color = color.toLowerCase();
    refreshToolbar();
    return S.color;
  }
  function setStrokeWidth(width) {
    S.strokeWidth = C.clamp(C.num(width, 2.5), 0.5, 48, 2.5);
    refreshToolbar();
    return S.strokeWidth;
  }
  function setOpacity(value) {
    S.opacity = C.clamp(C.num(value, 1), 0.05, 1, 1);
    refreshToolbar();
    return S.opacity;
  }
  function setActive(active) {
    const next = Boolean(active);
    if (next === S.active) return S.active;
    S.active = next;
    if (S.root) {
      S.root.classList.toggle('is-armed', next);
      S.root.setAttribute('data-armed', next ? 'true' : 'false');
      S.bindings.forEach((b) => b.svg.classList.toggle('is-armed', next));
    }
    if (!next) {
      S.selection.clear();
      S.gesture = null;
      if (S.editing) closeEditor(false);
    }
    renderAll();
    refreshToolbar();
    return S.active;
  }
  function setLayerVisible(id, visible) {
    const layer = S.layers[id];
    if (!layer || layer.visible === Boolean(visible)) return false;
    const before = snapshot();
    layer.visible = Boolean(visible);
    if (!layer.visible) {
      for (const a of S.items) if (a.layerId === id) S.selection.delete(a.id);
    }
    commit(before, [], []);
    renderAll();
    return true;
  }
  function setLayerLocked(id, locked) {
    const layer = S.layers[id];
    if (!layer || layer.locked === Boolean(locked)) return false;
    const before = snapshot();
    layer.locked = Boolean(locked);
    if (layer.locked) {
      for (const a of S.items) if (a.layerId === id) S.selection.delete(a.id);
    }
    commit(before, [], []);
    renderAll();
    return true;
  }
  function deleteSelected() {
    if (!S.selection.size) return [];
    const before = snapshot();
    return removeIds(Array.from(S.selection), before);
  }
  function group() {
    const sel = selectedItems().filter(isEditable);
    if (sel.length < 2) return null;
    const before = snapshot();
    S.groupSeq += 1;
    const gid = C.uid('b5ds_grp');
    sel.forEach((a) => { a.groupId = gid; a.updatedAt = new Date().toISOString(); });
    commit(before, sel.map((a) => a.id), []);
    return gid;
  }
  function ungroup() {
    const sel = selectedItems().filter((a) => a.groupId);
    if (!sel.length) return false;
    const before = snapshot();
    sel.forEach((a) => { a.groupId = null; a.updatedAt = new Date().toISOString(); });
    commit(before, sel.map((a) => a.id), []);
    return true;
  }
  function copy() {
    const sel = selectedItems();
    if (!sel.length) return 0;
    S.clipboard = C.clone(sel);
    return S.clipboard.length;
  }
  function paste() {
    if (!S.clipboard.length) return [];
    const before = snapshot();
    const page = currentPageNum();
    const groupMap = Object.create(null);
    const created = [];
    for (const src of S.clipboard) {
      const raw = C.clone(src);
      raw.id = C.uid();
      raw.page = page;
      if (raw.groupId) {
        if (!groupMap[raw.groupId]) groupMap[raw.groupId] = C.uid('b5ds_grp');
        raw.groupId = groupMap[raw.groupId];
      }
      const moved = C.translateAnnotation(C.normalizeAnnotation(raw, S.bookId), 0.02, 0.02);
      created.push(C.normalizeAnnotation(moved, S.bookId));
    }
    created.forEach((a) => {
      a.zIndex = C.nextZIndex(S.items.concat(created), a.page);
      S.items.push(a);
    });
    setSelection(created.map((a) => a.id));
    commit(before, created.map((a) => a.id), []);
    renderAll();
    return created;
  }
  function clearPage() {
    const page = currentPageNum();
    const before = snapshot();
    return removeIds(pageItems(page).filter(isEditable).map((a) => a.id), before);
  }

  // ---------------------------------------------------------------------------
  // Keyboard shortcuts (document listener, removed in destroy())
  // ---------------------------------------------------------------------------

  function onKeyDown(e) {
    if (!C || S.destroyed) return;
    const key = String(e.key || '').toLowerCase();
    const meta = Boolean(e.metaKey || e.ctrlKey);
    if (meta && e.shiftKey && key === 'd') { e.preventDefault(); setActive(!S.active); return; }
    if (!S.active) return;
    if (S.editing) return; // the textarea owns the keyboard
    if (isTypingTarget(e.target)) return;

    if (meta && key === 'z') { e.preventDefault(); if (e.shiftKey) redo(); else undo(); return; }
    if (meta && key === 'y') { e.preventDefault(); redo(); return; }
    if (meta && key === 'c') { e.preventDefault(); copy(); return; }
    if (meta && key === 'v') { e.preventDefault(); paste(); return; }
    if (meta && key === 'g') { e.preventDefault(); if (e.shiftKey) ungroup(); else group(); return; }
    if (meta && key === 'l') { e.preventDefault(); toggleLocked(Array.from(S.selection)); return; }
    if (meta && key === 'a') { e.preventDefault(); setSelection(pageItems(currentPageNum()).filter(isEditable).map((a) => a.id)); return; }
    if (key === 'delete' || key === 'backspace') { e.preventDefault(); deleteSelected(); return; }
    if (key === 'escape') {
      if (S.gesture && S.gesture.kind === 'polygon' && S.gesture.polygon) {
        S.gesture = null; renderAll();
      } else if (S.selection.size) { S.selection.clear(); refreshToolbar(); renderAll(); }
      else setActive(false);
      return;
    }
    if (key === 'enter' && S.gesture && S.gesture.kind === 'polygon' && S.gesture.polygon) {
      e.preventDefault(); finishPolygon(S.gesture); return;
    }
    if (key === '[' || key === ']') {
      e.preventDefault();
      setStrokeWidth(S.strokeWidth + (key === ']' ? 0.5 : -0.5));
      return;
    }
    if (!meta && !e.altKey && SHORTCUTS[key]) {
      e.preventDefault();
      setTool(SHORTCUTS[key]);
    }
  }

  // ---------------------------------------------------------------------------
  // Public API
  // ---------------------------------------------------------------------------

  const api = {
    name: 'drawing-studio',
    version: 1,
    core: C,
    init(ctx) {
      if (S.destroyed) S.destroyed = false;
      S.ctx = ctx || {};
      if (!C || !D) {
        // Honest degradation: no DOM means no studio; never throw.
        return api;
      }
      if (!S.history) {
        S.history = C.createHistory(120);
        S.history.onChange(refreshToolbar);
      }
      if (!S.root) {
        const parent = S.ctx.host && S.ctx.host.appendChild ? S.ctx.host : D.body;
        S.root = el('div', {
          'data-b5': 'drawing-studio',
          class: 'b5-ds-root',
          role: 'region',
          'aria-label': 'Professional drawing and annotation studio'
        });
        buildToolbar(S.root);
        parent.appendChild(S.root);
        S.off.push(listen(S.root, 'click', onRootClick));
        S.off.push(listen(S.root, 'input', onRootInput));
        S.off.push(listen(S.root, 'change', onRootInput));
        S.off.push(listen(D, 'keydown', onKeyDown));
      }
      const nextBook = resolveBookId(S.ctx);
      if (nextBook && nextBook !== S.bookId) {
        S.bookId = nextBook;
        S.items = [];
        S.hydrated = false;
        S.localEdits = 0;
      }
      attachPages(discoverPages());
      observePages();
      if (S.ctx.bridge && typeof S.ctx.bridge.onEvent === 'function' && !S.offBridge) {
        try {
          const off = S.ctx.bridge.onEvent((event) => {
            if (!event || S.destroyed) return;
            const op = String(event.op || event.channel || '');
            if (op.indexOf('batch5:drawing-studio:') !== 0 || event.source === 'renderer') return;
            const a = event.annotation ? C.normalizeAnnotation(event.annotation, S.bookId) : null;
            if (a && (!S.bookId || a.bookId === S.bookId)) {
              const idx = S.items.findIndex((x) => x.id === a.id);
              if (idx >= 0) S.items[idx] = a; else S.items.push(a);
            } else if (event.id) {
              S.items = S.items.filter((x) => x.id !== event.id);
              S.selection.delete(event.id);
            }
            renderAll();
          });
          if (typeof off === 'function') S.offBridge = off;
        } catch (_) { S.offBridge = null; }
      }
      hydrate();
      refreshToolbar();
      return api;
    },
    destroy() {
      if (S.destroyed) return;
      S.destroyed = true;
      if (S.observer) { try { S.observer.disconnect(); } catch (_) {} S.observer = null; }
      S.off.forEach((off) => { try { off(); } catch (_) {} });
      S.off = [];
      if (S.offBridge) { try { S.offBridge(); } catch (_) {} S.offBridge = null; }
      detachPages();
      if (S.root && S.root.parentNode) S.root.parentNode.removeChild(S.root);
      S.root = null;
      S.toolButtons = null;
      S.statusEl = null;
      S.layersEl = null;
      S.selection.clear();
      S.items = [];
      S.clipboard = [];
      S.gesture = null;
      S.editing = null;
      S.active = false;
      if (S.history) S.history.clear();
      return api;
    },

    // Document binding (used by the integration seam; safe to omit).
    attach(options) {
      const opts = options || {};
      if (opts.host) S.ctx = Object.assign({}, S.ctx || {}, { host: opts.host });
      if (opts.bookId) { S.bookId = String(opts.bookId); S.hydrated = true; }
      if (Array.isArray(opts.annotations)) {
        S.items = C.normalizeAll(opts.annotations, S.bookId);
        if (S.history) S.history.clear();
      }
      if (Array.isArray(opts.pages)) attachPages(opts.pages);
      else attachPages(discoverPages());
      renderAll();
      refreshToolbar();
      return api;
    },
    detach: detachPages,
    setDocument(options) { return api.attach(options); },

    // Tools & appearance
    setTool, getTool() { return S.tool; },
    setColor, setStrokeWidth, setOpacity,
    setActive, isActive() { return S.active; },
    setMeasurePageSize(widthPt, heightPt) {
      S.measureOpts = { pageWidthPt: C.num(widthPt, 0), pageHeightPt: C.num(heightPt, 0) };
      renderAll();
      return S.measureOpts;
    },

    // History
    undo, redo,
    canUndo() { return Boolean(S.history && S.history.canUndo()); },
    canRedo() { return Boolean(S.history && S.history.canRedo()); },

    // Selection & actions
    select(ids) { return setSelection(ids || []); },
    getSelection() { return selectedItems().map((a) => C.clone(a)); },
    group, ungroup, copy, paste, deleteSelected, clearPage,
    lockSelected(locked) { return toggleLocked(Array.from(S.selection), locked); },
    setLayerVisible, setLayerLocked,
    getLayers() { return C.clone(S.layers); },

    // Data (always normalized 0..1)
    getAnnotations() { return C.clone(S.items); },
    loadAnnotations(list) {
      const before = snapshot();
      S.items = C.normalizeAll(list, S.bookId);
      S.selection.clear();
      if (S.history) S.history.clear();
      commit(before, S.items.map((a) => a.id), []);
      renderAll();
      return api.getAnnotations();
    },
    exportAnnotations() { return C.clone(S.items); },
    getBookId() { return S.bookId; }
  };

  if (W) {
    W.Batch5 = W.Batch5 || {};
    W.Batch5['drawing-studio'] = api;
    W.Batch5DrawingCore = W.Batch5DrawingCore || C;
  }
  if (typeof module === 'object' && module && module.exports) {
    module.exports = { name: api.name, core: C, api: api };
  }
})();
