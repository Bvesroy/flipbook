/**
 * renderer/highlight/model.js
 *
 * Data model for the text-highlight layer: palette, style presets, record
 * creation/normalisation, overlap resolution and the AI passage payload.
 *
 * Dual-environment: browser (`window.HighlightModel`) and Node
 * (`require('./model.js')`), so the exact same validation runs in the test
 * runner and in the renderer.
 */
(() => {
  'use strict';

  const SCHEMA_VERSION = 1;

  /**
   * Premium, restrained highlighter palette. Every value is a paper-ink tone;
   * none of them exceeds ~0.55 alpha at full strength, so 13px body text under
   * a highlight keeps a contrast ratio above 7:1.
   */
  const COLORS = [
    { id: 'yellow', label: 'Soft Yellow', value: '#f6e58d' },
    { id: 'cream', label: 'Warm Cream', value: '#f3e6c9' },
    { id: 'green', label: 'Muted Green', value: '#cfe3bd' },
    { id: 'blue', label: 'Pastel Blue', value: '#c5dcf0' },
    { id: 'pink', label: 'Dusty Pink', value: '#f2cdd2' },
    { id: 'lavender', label: 'Soft Lavender', value: '#ddd2ee' },
    { id: 'peach', label: 'Peach', value: '#f8dcc4' },
    { id: 'orange', label: 'Light Orange', value: '#f5d3a1' }
  ];

  const STYLES = [
    { id: 'highlighter', label: 'Highlighter', marks: 'fill' },
    { id: 'marker', label: 'Soft marker', marks: 'fill' },
    { id: 'underline', label: 'Underline', marks: 'line' },
    { id: 'strikethrough', label: 'Strikethrough', marks: 'line' },
    { id: 'wavy', label: 'Wavy underline', marks: 'line' }
  ];

  const DEFAULTS = Object.freeze({
    style: 'highlighter',
    color: '#f6e58d',
    colorId: 'yellow',
    opacity: 0.42
  });

  const LIMITS = Object.freeze({
    minOpacity: 0.12,
    maxOpacity: 0.9,
    maxText: 8000,
    maxRects: 240
  });

  const FAVORITES_KEY = 'flipbook.highlight.favorites.v1';
  const RECENT_KEY = 'flipbook.highlight.recent.v1';
  const DEFAULT_KEY = 'flipbook.highlight.default.v1';

  let counter = 0;
  function newId() {
    counter = (counter + 1) % 0xffff;
    return `hl-${Date.now().toString(36)}-${counter.toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
  }

  function clamp(n, lo, hi) {
    return Math.min(hi, Math.max(lo, n));
  }

  function num(v, fallback) {
    const n = Number(v);
    return Number.isFinite(n) ? n : fallback;
  }

  function colorValue(idOrValue) {
    if (!idOrValue) return DEFAULTS.color;
    const byId = COLORS.find((c) => c.id === idOrValue);
    if (byId) return byId.value;
    const byValue = COLORS.find((c) => c.value.toLowerCase() === String(idOrValue).toLowerCase());
    return byValue ? byValue.value : DEFAULTS.color;
  }

  function colorId(value) {
    const hit = COLORS.find((c) => c.value.toLowerCase() === String(value || '').toLowerCase());
    return hit ? hit.id : null;
  }

  function styleOf(id) {
    return STYLES.find((s) => s.id === id) || STYLES[0];
  }

  function isStyle(id) {
    return STYLES.some((s) => s.id === id);
  }

  /** Clamp and de-duplicate painter rectangles; geometry is trusted only after this. */
  function normalizeRects(rects) {
    const out = [];
    if (!Array.isArray(rects)) return out;
    for (const r of rects) {
      if (!r) continue;
      const w = num(r.w, 0);
      const h = num(r.h, 0);
      if (!(w > 0) || !(h > 0)) continue;
      out.push({
        cx: clamp(num(r.cx, 0), -0.5, 1.5),
        cy: clamp(num(r.cy, 0), -0.5, 1.5),
        w: clamp(w, 0, 2),
        h: clamp(h, 0, 2),
        angle: num(r.angle, 0)
      });
      if (out.length >= LIMITS.maxRects) break;
    }
    return out;
  }

  /** Segment = one page's slice of a selection; a selection may cross pages. */
  function normalizeSegment(seg) {
    if (!seg) return null;
    const page = Math.round(num(seg.page, 0));
    if (!(page >= 1)) return null;
    return {
      page,
      start: Math.max(0, Math.round(num(seg.start, 0))),
      end: Math.max(0, Math.round(num(seg.end, 0))),
      rects: normalizeRects(seg.rects)
    };
  }

  /**
   * Create a persisted highlight. Every field required by the feature contract
   * is written here and nowhere else:
   *   id · documentId · page · text · start/end offsets · rects · color ·
   *   opacity · style · createdAt · annotationId · ai payload.
   */
  function createHighlight(input, now) {
    const src = input || {};
    const segments = (Array.isArray(src.segments) ? src.segments : [])
      .map(normalizeSegment)
      .filter((s) => s && s.rects.length);
    const page = Math.round(num(src.page, segments.length ? segments[0].page : 0));
    if (!(page >= 1)) throw new Error('highlight needs a page');
    if (!segments.length) throw new Error('highlight needs geometry');

    const style = isStyle(src.style) ? src.style : DEFAULTS.style;
    const color = colorValue(src.color);
    const id = typeof src.id === 'string' && src.id ? src.id : newId();
    const createdAt = src.createdAt || new Date(now || Date.now()).toISOString();
    const text = String(src.text || '').replace(/\s+/g, ' ').trim().slice(0, LIMITS.maxText);

    return {
      schemaVersion: SCHEMA_VERSION,
      id,
      kind: 'text-highlight',
      documentId: src.documentId == null ? null : String(src.documentId),
      page,
      text,
      offsets: {
        start: Math.max(0, Math.round(num(src.start, segments[0].start))),
        end: Math.max(0, Math.round(num(src.end, segments[0].end)))
      },
      segments,
      rects: segments[0].rects,
      color,
      opacity: clamp(num(src.opacity, DEFAULTS.opacity), LIMITS.minOpacity, LIMITS.maxOpacity),
      style,
      pageRotation: Math.round(num(src.pageRotation, 0)) || 0,
      note: typeof src.note === 'string' ? src.note.slice(0, 4000) : '',
      annotationId: typeof src.annotationId === 'string' && src.annotationId ? src.annotationId : id,
      // AI compatibility: the passage is self-describing without touching the PDF.
      ai: {
        documentId: src.documentId == null ? null : String(src.documentId),
        page,
        start: Math.max(0, Math.round(num(src.start, segments[0].start))),
        end: Math.max(0, Math.round(num(src.end, segments[0].end))),
        quote: text,
        contextBefore: String((src.ai && src.ai.contextBefore) || src.contextBefore || '').slice(0, 400),
        contextAfter: String((src.ai && src.ai.contextAfter) || src.contextAfter || '').slice(0, 400)
      },
      createdAt,
      updatedAt: src.updatedAt || createdAt
    };
  }

  /** Accept records from disk, older payloads and partial edits. */
  function normalizeHighlight(raw, documentId) {
    if (!raw || typeof raw !== 'object') return null;
    try {
      const segments = (Array.isArray(raw.segments) && raw.segments.length
        ? raw.segments
        : [{ page: raw.page, start: raw.offsets && raw.offsets.start, end: raw.offsets && raw.offsets.end, rects: raw.rects }]
      ).map(normalizeSegment).filter((s) => s && s.rects.length);
      if (!segments.length) return null;
      return createHighlight(
        {
          ...raw,
          documentId: raw.documentId != null ? raw.documentId : documentId,
          segments,
          page: raw.page || segments[0].page
        },
        Date.parse(raw.updatedAt || raw.createdAt || '') || Date.now()
      );
    } catch (_) {
      return null;
    }
  }

  function normalizeAll(list, documentId) {
    if (!Array.isArray(list)) return [];
    const out = [];
    const seen = new Set();
    for (const raw of list) {
      const h = normalizeHighlight(raw, documentId);
      if (!h || seen.has(h.id)) continue;
      seen.add(h.id);
      out.push(h);
    }
    return out;
  }

  function segmentsOf(h) {
    if (!h) return [];
    if (Array.isArray(h.segments) && h.segments.length) return h.segments;
    return [{ page: h.page, start: h.offsets ? h.offsets.start : 0, end: h.offsets ? h.offsets.end : 0, rects: h.rects || [] }];
  }

  function overlapRatio(aStart, aEnd, bStart, bEnd) {
    const lo = Math.max(aStart, bStart);
    const hi = Math.min(aEnd, bEnd);
    if (hi <= lo) return 0;
    return (hi - lo) / Math.max(1, Math.min(aEnd - aStart, bEnd - bStart));
  }

  /**
   * Avoid duplicating highlights: a new selection that overlaps an existing
   * highlight of the same style on the same page by >= 60% is treated as a
   * repaint, not a second mark. Selection identity is (page, char range), which
   * is stable across zoom, scroll and reopening.
   */
  function findDuplicate(list, candidate, threshold) {
    const t = typeof threshold === 'number' ? threshold : 0.6;
    for (const h of list) {
      if (h.style !== candidate.style) continue;
      for (const a of segmentsOf(h)) {
        for (const b of segmentsOf(candidate)) {
          if (a.page !== b.page) continue;
          if (overlapRatio(a.start, a.end, b.start, b.end) >= t) return h;
        }
      }
    }
    return null;
  }

  /** Merge a coloured mark into an existing one instead of stacking pigment. */
  function absorb(existing, candidate, now) {
    const merged = segmentsOf(existing).slice();
    for (const seg of segmentsOf(candidate)) {
      const at = merged.find((s) => s.page === seg.page);
      if (!at) {
        merged.push(seg);
        continue;
      }
      // Union of the two ranges on this page; geometry is recomputed by caller.
      at.start = Math.min(at.start, seg.start);
      at.end = Math.max(at.end, seg.end);
    }
    merged.sort((a, b) => a.page - b.page || a.start - b.start);
    return createHighlight(
      {
        ...existing,
        segments: merged,
        page: merged[0].page,
        start: merged[0].start,
        end: merged[0].end,
        text: candidate.text || existing.text,
        updatedAt: new Date(now || Date.now()).toISOString()
      },
      now
    );
  }

  function sortForRender(list) {
    return list.slice().sort((a, b) => a.page - b.page || a.offsets.start - b.offsets.start);
  }

  function byPage(list, page) {
    return list.filter((h) => segmentsOf(h).some((s) => s.page === page));
  }

  function rectsForPage(h, page) {
    const seg = segmentsOf(h).find((s) => s.page === page);
    return seg ? seg.rects : [];
  }

  /** The compact payload an AI assistant needs to talk about one highlight. */
  function passageForAI(h) {
    if (!h) return null;
    return {
      annotationId: h.annotationId || h.id,
      documentId: h.documentId,
      page: h.page,
      text: h.text,
      start: h.offsets.start,
      end: h.offsets.end,
      segments: segmentsOf(h).map((s) => ({ page: s.page, start: s.start, end: s.end })),
      quote: h.ai && h.ai.quote ? h.ai.quote : h.text,
      contextBefore: (h.ai && h.ai.contextBefore) || '',
      contextAfter: (h.ai && h.ai.contextAfter) || ''
    };
  }

  /** Export payload used by main/highlights.js to stamp a copy of the PDF. */
  function toExport(list, documentId) {
    return normalizeAll(list, documentId).map((h) => ({
      id: h.id,
      page: h.page,
      text: h.text,
      color: h.color,
      opacity: h.opacity,
      style: h.style,
      rects: h.rects,
      segments: h.segments.map((s) => ({ page: s.page, start: s.start, end: s.end, rects: s.rects }))
    }));
  }

  function stats(list) {
    const byStyle = {};
    const byColor = {};
    for (const h of list) {
      byStyle[h.style] = (byStyle[h.style] || 0) + 1;
      byColor[h.color] = (byColor[h.color] || 0) + 1;
    }
    return { total: list.length, byStyle, byColor };
  }

  // -------------------------- user preferences ------------------------------

  function readJson(storage, key, fallback) {
    try {
      const raw = storage && storage.getItem(key);
      if (!raw) return fallback;
      return JSON.parse(raw);
    } catch (_) {
      return fallback;
    }
  }

  function writeJson(storage, key, value) {
    try {
      if (storage) storage.setItem(key, JSON.stringify(value));
    } catch (_) {
      /* a full quota must not break highlighting */
    }
  }

  function getDefaultSettings(storage) {
    const saved = readJson(storage, DEFAULT_KEY, null);
    if (!saved || !saved.color) return { ...DEFAULTS };
    return {
      style: isStyle(saved.style) ? saved.style : DEFAULTS.style,
      color: colorValue(saved.color),
      colorId: colorId(colorValue(saved.color)) || DEFAULTS.colorId,
      opacity: clamp(num(saved.opacity, DEFAULTS.opacity), LIMITS.minOpacity, LIMITS.maxOpacity)
    };
  }

  function setDefaultSettings(storage, settings) {
    const next = {
      style: isStyle(settings && settings.style) ? settings.style : DEFAULTS.style,
      color: colorValue(settings && settings.color),
      opacity: clamp(num(settings && settings.opacity, DEFAULTS.opacity), LIMITS.minOpacity, LIMITS.maxOpacity)
    };
    writeJson(storage, DEFAULT_KEY, next);
    return { ...next, colorId: colorId(next.color) || DEFAULTS.colorId };
  }

  function pushRecent(storage, color, limit) {
    const value = colorValue(color);
    const list = readJson(storage, RECENT_KEY, []);
    const next = [value].concat((Array.isArray(list) ? list : []).filter((c) => c !== value));
    writeJson(storage, RECENT_KEY, next.slice(0, limit || 6));
    return next.slice(0, limit || 6);
  }

  function getRecent(storage) {
    const list = readJson(storage, RECENT_KEY, []);
    return (Array.isArray(list) ? list : []).map(colorValue);
  }

  function getFavorites(storage) {
    const list = readJson(storage, FAVORITES_KEY, []);
    return (Array.isArray(list) ? list : []).map(colorValue);
  }

  function toggleFavorite(storage, color) {
    const value = colorValue(color);
    const list = getFavorites(storage);
    const next = list.includes(value) ? list.filter((c) => c !== value) : [value].concat(list).slice(0, 8);
    writeJson(storage, FAVORITES_KEY, next);
    return next;
  }

  const api = {
    SCHEMA_VERSION,
    COLORS,
    STYLES,
    DEFAULTS,
    LIMITS,
    newId,
    colorValue,
    colorId,
    styleOf,
    isStyle,
    normalizeRects,
    createHighlight,
    normalizeHighlight,
    normalizeAll,
    segmentsOf,
    findDuplicate,
    absorb,
    sortForRender,
    byPage,
    rectsForPage,
    passageForAI,
    toExport,
    stats,
    getDefaultSettings,
    setDefaultSettings,
    pushRecent,
    getRecent,
    getFavorites,
    toggleFavorite
  };

  if (typeof module === 'object' && module.exports) module.exports = api;
  if (typeof window !== 'undefined') window.HighlightModel = api;
})();
