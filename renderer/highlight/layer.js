/**
 * renderer/highlight/layer.js
 *
 * Paints persisted highlights onto a page.
 *
 * Rects are stored normalised to the page box with an orientation angle, so a
 * repaint is a percentage layout — no re-measuring, no dependence on the zoom
 * level the highlight was created at. The layer is pointer-transparent; clicks
 * are resolved by the controller against the same geometry, which keeps text
 * selection working *through* an existing highlight.
 */
(() => {
  'use strict';

  function node(tag, cls) {
    const el = document.createElement(tag);
    if (cls) el.className = cls;
    return el;
  }

  function waveUrl(color) {
    const svg =
      `<svg xmlns="http://www.w3.org/2000/svg" width="8" height="4" viewBox="0 0 8 4">` +
      `<path d="M0 3 Q2 0 4 2 T8 3" fill="none" stroke="${color}" stroke-width="1.1" stroke-linecap="round"/></svg>`;
    return `url("data:image/svg+xml,${encodeURIComponent(svg)}")`;
  }

  function ensureLayer(entry) {
    if (!entry) return null;
    if (entry.hlLayer && entry.hlLayer.isConnected) return entry.hlLayer;
    const paper = entry.paper;
    if (!paper) return null;
    let layer = paper.querySelector(':scope > .wspage__marks');
    if (!layer) {
      layer = node('div', 'wspage__marks');
      paper.insertBefore(layer, paper.firstChild ? paper.firstChild.nextSibling : null);
    }
    entry.hlLayer = layer;
    return layer;
  }

  function styleFor(style) {
    if (style === 'underline' || style === 'strikethrough' || style === 'wavy') return 'line';
    return 'fill';
  }

  /** Build one mark element from a stored rect. */
  function markElement(h, rect, focused) {
    const el = node('div', `hl-mark hl-mark--${h.style}${focused ? ' is-focused' : ''}`);
    el.dataset.highlight = h.id;
    el.style.left = `${rect.cx * 100}%`;
    el.style.top = `${rect.cy * 100}%`;
    el.style.width = `${rect.w * 100}%`;
    el.style.height = `${rect.h * 100}%`;
    el.style.setProperty('--hl-color', h.color);
    el.style.setProperty('--hl-opacity', String(h.opacity));
    if (rect.angle) el.style.transform = `translate(-50%, -50%) rotate(${(rect.angle * 180) / Math.PI}deg)`;
    else el.style.transform = 'translate(-50%, -50%)';

    if (styleFor(h.style) === 'line') {
      const line = node('span', 'hl-mark__line');
      if (h.style === 'strikethrough') line.classList.add('hl-mark__line--strike');
      if (h.style === 'wavy') line.style.backgroundImage = waveUrl(h.color);
      el.appendChild(line);
    }
    if (h.note) el.classList.add('has-note');
    return el;
  }

  /**
   * Paint every highlight segment that belongs to this page.
   * @param {object} entry page entry ({paper, index, page number via index+1})
   * @param {Array} highlights normalised highlight records
   * @param {string|null} focusedId
   */
  function paint(entry, highlights, focusedId) {
    const layer = ensureLayer(entry);
    if (!layer) return 0;
    layer.replaceChildren();
    if (!highlights || !highlights.length) return 0;
    const page = (entry.index != null ? entry.index : 0) + 1;
    let count = 0;
    for (const h of highlights) {
      const segs = Array.isArray(h.segments) && h.segments.length
        ? h.segments
        : [{ page: h.page, rects: h.rects || [] }];
      for (const seg of segs) {
        if (Number(seg.page) !== page) continue;
        for (const rect of seg.rects || []) {
          const el = markElement(h, rect, focusedId === h.id);
          if (!h.note) {
            el.title = h.text ? h.text.slice(0, 160) : h.style;
          } else {
            el.title = `${h.text.slice(0, 120)}\n— ${h.note.slice(0, 200)}`;
          }
          layer.appendChild(el);
          count++;
        }
      }
    }
    return count;
  }

  function clear(entry) {
    if (entry && entry.hlLayer) entry.hlLayer.replaceChildren();
  }

  /** Screen point → normalised page point for an entry. */
  function normalizedPoint(entry, clientX, clientY) {
    const box = entry && entry.paper && entry.paper.getBoundingClientRect();
    if (!box || !box.width || !box.height) return null;
    return { x: (clientX - box.left) / box.width, y: (clientY - box.top) / box.height };
  }

  /** Index of the topmost highlight under a point, or null. */
  function hitTest(entry, list, nx, ny) {
    const page = (entry.index != null ? entry.index : 0) + 1;
    const Geo = window.HighlightGeometry;
    for (let i = list.length - 1; i >= 0; i--) {
      const h = list[i];
      const segs = Array.isArray(h.segments) && h.segments.length ? h.segments : [{ page: h.page, rects: h.rects || [] }];
      for (const seg of segs) {
        if (Number(seg.page) !== page) continue;
        for (const rect of seg.rects || []) {
          if (Geo && Geo.runContains(rect, nx, ny)) return h;
        }
      }
    }
    return null;
  }

  const api = { ensureLayer, paint, clear, normalizedPoint, hitTest, markElement, waveUrl };

  if (typeof module === 'object' && module.exports) module.exports = api;
  if (typeof window !== 'undefined') window.HighlightLayer = api;
})();
