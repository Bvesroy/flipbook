/**
 * renderer/highlight/textlayer.js
 *
 * Builds the selectable text layer for one PDF page and translates native DOM
 * selections into page character offsets.
 *
 * The layer is built here rather than through pdf.js's `renderTextLayer` for one
 * reason: exact offsets. Every span carries `data-o`, the index of its first
 * character inside the page text, and each span holds exactly one text node in
 * the same order pdf.js emits text items. A DOM (node, offset) therefore maps to
 * a page character offset in O(1), which is what makes a highlight cover the
 * selected characters and nothing else.
 */
(() => {
  'use strict';

  const Geo = (typeof window !== 'undefined' && window.HighlightGeometry) ||
    (typeof require === 'function' ? require('./geometry.js') : null);

  const DEFAULT_ASCENT = 0.78;

  function measureCanvas() {
    if (typeof document === 'undefined') return null;
    const canvas = document.createElement('canvas');
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;
    return (str, font) => {
      try {
        ctx.font = font;
        const m = ctx.measureText(str);
        return m && Number.isFinite(m.width) ? m.width : 0;
      } catch (_) {
        return 0;
      }
    };
  }

  let measure = null;
  function getMeasure() {
    if (measure === null) measure = measureCanvas();
    return measure;
  }

  /**
   * Build a page's text layer.
   * @param {object} opts.container  the .textLayer element (replaced)
   * @param {object} opts.textContent pdf.js getTextContent() result
   * @param {object} opts.viewport   viewport at the current CSS scale
   * @returns {{index:object, spans:Array, segments:Array, page:number}}
   */
  function build(opts) {
    const container = opts.container;
    const textContent = opts.textContent || { items: [], styles: {} };
    const viewport = opts.viewport;
    const styles = textContent.styles || {};
    const doc = typeof document !== 'undefined' ? document : null;
    const index = Geo.buildPageIndex(textContent, viewport, { measure: getMeasure() });
    if (Number.isFinite(opts.pageNumber)) index.pageNumber = Math.round(opts.pageNumber);

    container.replaceChildren();
    container.style.width = `${Math.round(viewport.width)}px`;
    container.style.height = `${Math.round(viewport.height)}px`;
    container.style.setProperty('--scale-factor', String(viewport.scale));

    const spans = [];
    const segments = [];
    const nodes = new Map();
    if (!doc) return { index, spans, segments, nodes, page: index.pageNumber };

    const items = textContent.items || [];
    for (let i = 0; i < items.length; i++) {
      const raw = items[i];
      if (!raw || raw.str === undefined) continue;
      const str = String(raw.str);
      if (!str.length) {
        if (raw.hasEOL) container.appendChild(doc.createElement('br'));
        continue;
      }
      const style = styles[raw.fontName] || {};
      const tx = Geo.transform(viewport.transform, raw.transform);
      let angle = Math.atan2(tx[1], tx[0]);
      if (style.vertical) angle += Math.PI / 2;
      const fontHeight = Math.hypot(tx[2], tx[3]);
      const ascent = Number.isFinite(style.ascent) && style.ascent > 0 ? style.ascent : DEFAULT_ASCENT;
      const fontAscent = fontHeight * ascent;
      let left;
      let top;
      if (angle === 0) {
        left = tx[4];
        top = tx[5] - fontAscent;
      } else {
        left = tx[4] + fontAscent * Math.sin(angle);
        top = tx[5] - fontAscent * Math.cos(angle);
      }

      const span = doc.createElement('span');
      span.textContent = str;
      span.dir = raw.dir || 'ltr';
      span.dataset.o = String(index.items[i] ? index.items[i].start : 0);
      span.style.left = `${left.toFixed(2)}px`;
      span.style.top = `${top.toFixed(2)}px`;
      span.style.fontSize = `${fontHeight.toFixed(2)}px`;
      span.style.fontFamily = style.fontFamily || 'sans-serif';

      // Match pdf.js's horizontal fitting: the span box is exactly the item's
      // advance width, so highlight edges and the text agree at any zoom.
      const widthPx = Math.abs(raw.width || 0) * viewport.scale;
      const m = getMeasure();
      let transform = '';
      if (m && str.length > 1 && widthPx > 0) {
        const measured = m(str, `${fontHeight.toFixed(2)}px ${style.fontFamily || 'sans-serif'}`);
        if (measured > 0) transform = `scaleX(${(widthPx / measured).toFixed(4)})`;
      }
      if (angle !== 0) transform = `rotate(${((angle * 180) / Math.PI).toFixed(3)}deg) ${transform}`;
      if (transform) span.style.transform = transform;

      container.appendChild(span);
      if (raw.hasEOL) container.appendChild(doc.createElement('br'));
      spans.push(span);
      if (span.firstChild) {
        const seg = { node: span.firstChild, start: index.items[i] ? index.items[i].start : 0, len: str.length };
        segments.push(seg);
        nodes.set(span.firstChild, seg);
      }
    }

    return { index, spans, segments, nodes, page: index.pageNumber };
  }

  function spanFor(node) {
    let n = node;
    while (n && n.nodeType !== 1) n = n.parentNode;
    while (n && !(n.dataset && n.dataset.o !== undefined)) n = n.parentNode;
    return n;
  }

  /** DOM (node, offset) → page character offset. */
  function offsetFromNode(layer, node, offset) {
    const span = spanFor(node);
    if (!span) return null;
    const base = Number(span.dataset.o);
    if (!Number.isFinite(base)) return null;
    if (node.nodeType === 3) {
      const parent = node.parentNode;
      if (parent === span) return base + Math.min(offset, (node.nodeValue || '').length);
      // A text node nested deeper (should not happen with our layer); count the
      // characters that precede it inside the span.
      let before = 0;
      const walker = document.createTreeWalker(span, NodeFilter.SHOW_TEXT);
      let n;
      while ((n = walker.nextNode())) {
        if (n === node) return base + before + Math.min(offset, n.nodeValue.length);
        before += n.nodeValue.length;
      }
      return base;
    }
    // Element boundary: offset is a child index inside the span.
    return offset === 0 ? base : base + (span.textContent || '').length;
  }

  function pageNumberFor(node) {
    let n = node;
    while (n && n.nodeType !== 1) n = n.parentNode;
    while (n) {
      // Both readers are supported: the workspace page (.wspage) and the flip
      // reader page (.page). Either carries data-page with the 1-based number.
      if (n.dataset && n.dataset.page !== undefined) {
        const hasPageClass = n.classList && (n.classList.contains('wspage') || n.classList.contains('page'));
        const p = Number(n.dataset.page);
        if (hasPageClass && Number.isFinite(p)) return p;
      }
      n = n.parentNode;
    }
    return null;
  }

  function rectsFor(layer, start, end) {
    return Geo.runsForRange(layer.index, start, end);
  }

  /**
   * Describe the current DOM selection in page terms.
   * @param {Element} root   the pane host
   * @param {Map<number, object>} layers  page → layer
   */
  function describe(root, layers) {
    if (typeof window === 'undefined' || !window.getSelection) return null;
    const sel = window.getSelection();
    if (!sel || sel.isCollapsed || !sel.rangeCount) return null;
    const range = sel.getRangeAt(0);
    if (root && !root.contains(range.commonAncestorContainer)) return null;

    const text = String(sel.toString() || '').replace(/\s+/g, ' ').trim();
    if (!text.length) return null;

    const startPage = pageNumberFor(range.startContainer);
    const endPage = pageNumberFor(range.endContainer) || startPage;
    const startLayer = layers.get(startPage);
    const endLayer = layers.get(endPage);
    if (!startLayer || !endLayer) return null;

    const startOffset = offsetFromNode(startLayer, range.startContainer, range.startOffset);
    const endOffset = offsetFromNode(endLayer, range.endContainer, range.endOffset);
    if (startOffset == null || endOffset == null) return null;

    const pages = Array.from(layers.keys()).sort((a, b) => a - b);
    const parts = [];
    if (startPage === endPage) {
      const a = Math.min(startOffset, endOffset);
      const b = Math.max(startOffset, endOffset);
      if (b <= a) return null;
      parts.push({ page: startPage, start: a, end: b });
    } else {
      const from = Math.min(startPage, endPage);
      const to = Math.max(startPage, endPage);
      for (const p of pages) {
        if (p < from || p > to) continue;
        const layer = layers.get(p);
        const len = layer.index.text.length;
        if (p === from) {
          const s = startPage === from ? startOffset : endOffset;
          parts.push({ page: p, start: Math.min(s, len), end: len });
        } else if (p === to) {
          const e = endPage === to ? endOffset : startOffset;
          parts.push({ page: p, start: 0, end: Math.max(0, Math.min(e, len)) });
        } else {
          parts.push({ page: p, start: 0, end: len });
        }
      }
    }

    const segments = [];
    for (const part of parts) {
      if (part.end <= part.start) continue;
      const layer = layers.get(part.page);
      const rects = rectsFor(layer, part.start, part.end);
      if (!rects.length) continue;
      segments.push({ page: part.page, start: part.start, end: part.end, rects });
    }
    if (!segments.length) return null;

    const anchorRange = range.getBoundingClientRect();
    return {
      text: text.slice(0, 8000),
      page: segments[0].page,
      segments,
      rects: segments[0].rects,
      anchor: {
        left: anchorRange.left,
        top: anchorRange.top,
        width: anchorRange.width,
        height: anchorRange.height
      },
      context: contextFor(startLayer, segments[0].start, segments[0].end)
    };
  }

  function contextFor(layer, start, end) {
    if (!layer) return { before: '', after: '' };
    const t = layer.index.text;
    return {
      before: t.slice(Math.max(0, start - 160), start),
      after: t.slice(end, Math.min(t.length, end + 160))
    };
  }

  function unitRangeAtPoint(layer, nx, ny, unit) {
    if (!layer) return null;
    const offset = Geo.offsetAtPoint(layer.index, nx, ny);
    const base = unit === 'word' ? Geo.wordBoundsAt(layer.index, offset)
      : unit === 'sentence' ? Geo.sentenceBoundsAt(layer.index, offset)
        : Geo.paragraphBoundsAt(layer.index, offset);
    if (!base) return null;
    return { page: layer.page, start: base.start, end: base.end, rects: rectsFor(layer, base.start, base.end) };
  }

  const api = { build, describe, offsetFromNode, pageNumberFor, rectsFor, contextFor, unitRangeAtPoint };

  if (typeof module === 'object' && module.exports) module.exports = api;
  if (typeof window !== 'undefined') window.HighlightTextLayer = api;
})();
