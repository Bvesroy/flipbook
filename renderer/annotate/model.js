/**
 * renderer/annotate/model.js
 *
 * Core domain data model, coordinate system normalization, geometric calculations,
 * anchor resolution, hit-testing, and undo/redo history for the Flipbook CAP
 * annotation engine.
 *
 * Designed to be dual-environment: works in browser scripts (attaching to window.AnnotationModel)
 * and in Node.js test runners (via module.exports).
 */
(() => {
  'use strict';

  // ---------------------------------------------------------------------------
  // 1. Constants & Presets
  // ---------------------------------------------------------------------------

  const SCHEMA_VERSION = 2;

  /**
   * Annotation layers, bottom to top. The PDF page is the base layer and is
   * never part of this stack: annotations are always drawn above it and the
   * original document is never modified.
   */
  const LAYERS = {
    INK: 'ink',
    SHAPE: 'shape',
    CONNECTOR: 'connector',
    NOTE: 'note',
    TEXT: 'text',
    AI: 'ai'
  };

  const LAYER_ORDER = ['ink', 'shape', 'connector', 'note', 'text', 'ai'];

  const TYPE_TO_LAYER = {
    freehand: LAYERS.INK,
    highlight: LAYERS.INK,
    underline: LAYERS.INK,
    shape: LAYERS.SHAPE,
    arrow: LAYERS.CONNECTOR,
    connector: LAYERS.CONNECTOR,
    sticky: LAYERS.NOTE,
    text: LAYERS.TEXT,
    handwriting: LAYERS.TEXT
  };

  function layerForType(type) {
    return TYPE_TO_LAYER[type] || LAYERS.INK;
  }

  const PALETTE = [
    { id: 'ink', label: 'Ink Black', value: '#1c1c1e' },
    { id: 'graphite', label: 'Graphite', value: '#636366' },
    { id: 'blue', label: 'Royal Blue', value: '#007aff' },
    { id: 'red', label: 'Crimson', value: '#ff3b30' },
    { id: 'green', label: 'Emerald', value: '#34c759' },
    { id: 'gold', label: 'Amber Gold', value: '#ffd60a' },
    { id: 'violet', label: 'Violet', value: '#af52de' },
    { id: 'coral', label: 'Coral Orange', value: '#ff9500' }
  ];

  /**
   * Phase 2 sticky-note palette. Deliberately desaturated: every one of these
   * is a paper tone, not a marker tone, so eight notes on one page still read
   * as stationery rather than as a warning system.
   */
  const NOTE_COLORS = [
    { id: 'cream', label: 'Warm Cream', value: '#faf3e3', ink: '#4a4034' },
    { id: 'beige', label: 'Soft Beige', value: '#f1e7d9', ink: '#4a4034' },
    { id: 'lavender', label: 'Muted Lavender', value: '#e8e3f4', ink: '#403a55' },
    { id: 'blue', label: 'Pale Blue', value: '#e1ecf7', ink: '#31445a' },
    { id: 'sage', label: 'Sage Green', value: '#e4ede1', ink: '#3a493c' },
    { id: 'rose', label: 'Dusty Rose', value: '#f5e3e3', ink: '#573d3f' },
    { id: 'peach', label: 'Light Peach', value: '#fae7da', ink: '#563f32' },
    { id: 'grey', label: 'Soft Grey', value: '#ebebed', ink: '#3e3e43' }
  ];

  const NOTE_DEFAULTS = Object.freeze({
    width: 0.26,
    height: 0.2,
    minWidth: 0.1,
    minHeight: 0.07,
    maxWidth: 0.9,
    maxHeight: 0.9,
    color: '#faf3e3'
  });

  // ---------------------------------------------------------------------------
  // 1b. Handwriting text contract (Feature 1)
  // ---------------------------------------------------------------------------

  /**
   * A handwriting object stores its typography in *page-relative* units so that
   * one document renders identically at every zoom level, window size and in
   * either split-view pane. `fontSize` is expressed against a notional page of
   * HW_REFERENCE_PAGE_HEIGHT pixels; the projection multiplies by the live page
   * height (or the export canvas height) to get real pixels.
   */
  const HW_REFERENCE_PAGE_HEIGHT = 1000;

  const HW_DEFAULTS = Object.freeze({
    width: 0.34,
    height: 0.09,
    minWidth: 0.04,
    minHeight: 0.02,
    fontSize: 20,
    weight: 400,
    lineSpacing: 1.32,
    letterSpacing: 0,
    align: 'left',
    mode: 'natural', // 'exact' | 'natural'
    variation: 1,
    color: '#1f2a44',
    opacity: 1,
    inkTexture: false,
    fontSlug: 'caveat'
  });

  const HW_ALIGNMENTS = Object.freeze(['left', 'center', 'right']);
  const HW_MODES = Object.freeze(['exact', 'natural']);

  /** Page scale factor: page-relative font units -> CSS/canvas pixels. */
  function hwScaleForPixels(pageHeightPx) {
    const h = Number(pageHeightPx);
    if (!Number.isFinite(h) || h <= 0) return 1;
    return h / HW_REFERENCE_PAGE_HEIGHT;
  }

  /** Font size in device pixels for a given page height. */
  function hwFontPixels(fontSize, pageHeightPx) {
    return Math.max(1, (Number(fontSize) || HW_DEFAULTS.fontSize) * hwScaleForPixels(pageHeightPx));
  }

  /**
   * Deterministic 32-bit hash. The same (seed, key) always yields the same
   * number on every platform, so "natural" mode is stable across reloads,
   * panes, window resizes and exports.
   */
  function hwHash(seed, key) {
    let h = (Number(seed) || 0) >>> 0;
    h = (h ^ Math.imul(key | 0, 0x9e3779b1)) >>> 0;
    h ^= h >>> 16;
    h = Math.imul(h, 0x85ebca6b) >>> 0;
    h ^= h >>> 13;
    h = Math.imul(h, 0xc2b2ae35) >>> 0;
    h ^= h >>> 16;
    return h >>> 0;
  }

  /** Deterministic float in [-1, 1] for (seed, key). */
  function hwUnit(seed, key) {
    return (hwHash(seed, key) / 0xffffffff) * 2 - 1;
  }

  /**
   * Per-character hand-drawn jitter. Deliberately small: the goal is "a person
   * wrote this", not "a typewriter broke". Values are fractions of the font
   * size, except rotateDeg which is degrees.
   */
  function hwVariation(seed, charIndex, lineIndex, intensity) {
    const v = clamp(intensity == null ? 1 : Number(intensity), 0, 1);
    if (v <= 0) {
      return { dx: 0, dy: 0, rotateDeg: 0, scale: 1 };
    }
    const key = (lineIndex * 100003 + charIndex) | 0;
    return {
      dx: hwUnit(seed, key * 3 + 1) * 0.014 * v,
      dy: hwUnit(seed, key * 3 + 2) * 0.03 * v,
      rotateDeg: hwUnit(seed, key * 3 + 3) * 1.9 * v,
      scale: 1 + hwUnit(seed, key * 3 + 4) * 0.012 * v
    };
  }

  /** Per-line baseline drift — the line that does not sit perfectly level. */
  function hwLineVariation(seed, lineIndex, intensity) {
    const v = clamp(intensity == null ? 1 : Number(intensity), 0, 1);
    if (v <= 0) return { dy: 0, rotateDeg: 0 };
    return {
      dy: hwUnit(seed, lineIndex * 7919 + 11) * 0.018 * v,
      rotateDeg: hwUnit(seed, lineIndex * 7919 + 12) * 0.22 * v
    };
  }

  function hwSeed() {
    return Math.floor(Math.random() * 0x7fffffff);
  }

  function hwAlign(value) {
    const a = String(value || '').toLowerCase();
    return HW_ALIGNMENTS.includes(a) ? a : HW_DEFAULTS.align;
  }

  function hwMode(value) {
    const m = String(value || '').toLowerCase();
    return HW_MODES.includes(m) ? m : HW_DEFAULTS.mode;
  }

  /** Geometry guard for a handwriting box: inside the page, above a floor. */
  function clampHwGeometry(x, y, width, height) {
    const w = clamp(Number(width) || HW_DEFAULTS.width, HW_DEFAULTS.minWidth, 1);
    const h = clamp(Number(height) || HW_DEFAULTS.height, HW_DEFAULTS.minHeight, 1);
    return {
      x: roundCoord(clamp(Number(x) || 0, 0, Math.max(0, 1 - w))),
      y: roundCoord(clamp(Number(y) || 0, 0, Math.max(0, 1 - h))),
      width: roundCoord(w),
      height: roundCoord(h)
    };
  }

  /**
   * Create a handwriting text object. Everything except `page` has a sensible
   * default, so `createHandwriting({page: 2, x, y})` is a valid call.
   */
  function createHandwriting(params) {
    const p = params || {};
    const d = p.data || {};
    const box = clampHwGeometry(
      p.x != null ? p.x : 0.12,
      p.y != null ? p.y : 0.12,
      p.width != null ? p.width : HW_DEFAULTS.width,
      p.height != null ? p.height : HW_DEFAULTS.height
    );

    const rawText = p.text != null ? p.text : d.text;
    const text = typeof rawText === 'string' ? rawText : '';

    return createAnnotation({
      id: p.id || genId('hw_'),
      documentId: p.documentId != null ? p.documentId : null,
      page: Math.max(1, parseInt(p.page, 10) || 1),
      type: 'handwriting',
      x: box.x,
      y: box.y,
      width: box.width,
      height: box.height,
      rotation: roundCoord(p.rotation || 0, 2),
      color: p.color || d.color || HW_DEFAULTS.color,
      opacity: p.opacity != null
        ? clamp(Number(p.opacity), 0, 1)
        : (d.opacity != null ? clamp(Number(d.opacity), 0, 1) : HW_DEFAULTS.opacity),
      strokeWidth: 0,
      toolType: 'handwriting',
      locked: Boolean(p.locked),
      collapsed: false,
      hidden: Boolean(p.hidden),
      zIndex: p.zIndex || 0,
      layerId: p.layerId || LAYERS.TEXT,
      createdAt: p.createdAt || undefined,
      updatedAt: p.updatedAt || undefined,
      data: {
        text,
        fontSlug: d.fontSlug || p.fontSlug || HW_DEFAULTS.fontSlug,
        fontFamily: d.fontFamily || p.fontFamily || null,
        fontFile: d.fontFile || p.fontFile || null,
        fontSize: Number(d.fontSize != null ? d.fontSize : p.fontSize) || HW_DEFAULTS.fontSize,
        weight: Number(d.weight != null ? d.weight : p.weight) || HW_DEFAULTS.weight,
        lineSpacing: Number(d.lineSpacing != null ? d.lineSpacing : p.lineSpacing) || HW_DEFAULTS.lineSpacing,
        letterSpacing: Number(d.letterSpacing != null ? d.letterSpacing : p.letterSpacing) || 0,
        align: hwAlign(d.align != null ? d.align : p.align),
        mode: hwMode(d.mode != null ? d.mode : p.mode),
        variation: d.variation != null || p.variation != null
          ? clamp(Number(d.variation != null ? d.variation : p.variation), 0, 1)
          : HW_DEFAULTS.variation,
        inkTexture: Boolean(d.inkTexture != null ? d.inkTexture : p.inkTexture),
        seed: Number.isFinite(Number(d.seed))
          ? Math.abs(Math.floor(Number(d.seed)))
          : (Number.isFinite(Number(p.seed)) ? Math.abs(Math.floor(Number(p.seed))) : hwSeed())
      }
    });
  }

  /**
   * Normalise a stored/external handwriting record into the canonical shape.
   * Never throws and never yields a record with a missing seed, font or size,
   * so a sidecar written by a future or older build still opens.
   */
  function normalizeHandwriting(raw, bookId) {
    if (!raw) return null;
    const d = raw.data || {};
    return createHandwriting({
      id: raw.id,
      documentId: raw.documentId != null ? raw.documentId : (bookId != null ? bookId : null),
      page: raw.page,
      x: raw.x,
      y: raw.y,
      width: raw.width,
      height: raw.height,
      rotation: raw.rotation,
      color: raw.color,
      opacity: raw.opacity,
      locked: raw.locked,
      hidden: raw.hidden,
      zIndex: raw.zIndex,
      layerId: raw.layerId,
      createdAt: raw.createdAt,
      updatedAt: raw.updatedAt,
      data: {
        text: d.text,
        fontSlug: d.fontSlug,
        fontFamily: d.fontFamily,
        fontFile: d.fontFile,
        fontSize: d.fontSize,
        weight: d.weight,
        lineSpacing: d.lineSpacing,
        letterSpacing: d.letterSpacing,
        align: d.align,
        mode: d.mode,
        variation: d.variation,
        inkTexture: d.inkTexture,
        seed: d.seed
      }
    });
  }

  /** A duplicate is a new id and seed at a small offset; the source is untouched. */
  function duplicateHandwriting(hw) {
    if (!hw) return null;
    const copy = JSON.parse(JSON.stringify(hw));
    copy.id = genId('hw_');
    const box = clampHwGeometry(copy.x + 0.02, copy.y + 0.025, copy.width, copy.height);
    copy.x = box.x;
    copy.y = box.y;
    copy.width = box.width;
    copy.height = box.height;
    copy.locked = false;
    copy.hidden = false;
    copy.data.seed = hwSeed();
    copy.createdAt = Date.now();
    copy.updatedAt = Date.now();
    return copy;
  }

  /** True when the object carries no visible ink. */
  function hwIsEmpty(hw) {
    return !hw || !hw.data || !String(hw.data.text || '').trim();
  }

  /**
   * Line-wrap a handwriting object's text to its own box width.
   * Shared by the DOM projection and the canvas/export renderer, so what is
   * printed is what was on screen.
   *
   * `measure(text)` returns the advance width of `text` in the same units as
   * `maxWidth`. Words longer than the box are broken by character.
   */
  function hwWrapText(text, maxWidth, measure) {
    const source = String(text == null ? '' : text);
    const lines = [];
    if (!source) return lines;

    for (const paragraph of source.split('\n')) {
      if (!paragraph) {
        lines.push('');
        continue;
      }
      if (!(maxWidth > 0)) {
        lines.push(paragraph);
        continue;
      }
      const tokens = paragraph.split(/(\s+)/); // keep the separators
      let line = '';
      const flush = () => {
        if (line !== '') lines.push(line.replace(/\s+$/, ''));
        line = '';
      };
      for (const token of tokens) {
        if (token === '') continue;
        const candidate = line + token;
        if (measure(candidate) <= maxWidth) {
          line = candidate;
          continue;
        }
        if (line.trim() === '') {
          // Single token wider than the box: break it by character.
          let chunk = '';
          for (const ch of token) {
            if (measure(chunk + ch) > maxWidth && chunk !== '') {
              lines.push(chunk);
              chunk = ch;
            } else {
              chunk += ch;
            }
          }
          line = chunk;
          continue;
        }
        flush();
        line = token.trimStart();
      }
      flush();
    }
    return lines;
  }

  /**
   * Approximate advance width without a canvas. Used only where a font is not
   * yet loaded (headless tests, first paint before the face resolves).
   */
  function hwApproxMeasure(fontSizePx, letterSpacingPx) {
    const em = Number(fontSizePx) || 16;
    const track = Number(letterSpacingPx) || 0;
    return (text) => {
      const s = String(text || '');
      let w = 0;
      for (const ch of s) {
        if (ch === ' ') w += em * 0.32;
        else if (/[.,;:'!|]/.test(ch)) w += em * 0.26;
        else if (/[A-Z]/.test(ch)) w += em * 0.62;
        else w += em * 0.5;
        w += track;
      }
      return w;
    };
  }

  const TOOL_KINDS = {
    // Freehand
    PEN: 'pen',
    PENCIL: 'pencil',
    FINELINER: 'fineliner',
    MARKER: 'marker',
    HIGHLIGHTER: 'highlighter',
    // Arrows
    ARROW_STRAIGHT: 'arrow_straight',
    ARROW_CURVED: 'arrow_curved',
    ARROW_DOUBLE: 'arrow_double',
    ARROW_ELBOW: 'arrow_elbow',
    ARROW_DASHED: 'arrow_dashed',
    // Shapes
    CIRCLE: 'circle',
    ELLIPSE: 'ellipse',
    RECTANGLE: 'rectangle',
    SQUARE: 'square',
    ROUNDED_RECT: 'rounded_rect',
    POLYGON: 'polygon',
    LINE: 'line',
    // Diagram & Utility
    CONNECTOR: 'connector',
    STICKY: 'sticky',
    TEXT: 'text',
    HANDWRITING: 'handwriting',
    ERASER: 'eraser',
    SELECT: 'select'
  };

  const DEFAULT_TOOL_SETTINGS = {
    pen: { strokeWidth: 2.5, opacity: 1.0, color: '#1c1c1e', fillColor: 'transparent' },
    pencil: { strokeWidth: 1.5, opacity: 0.75, color: '#636366', fillColor: 'transparent' },
    fineliner: { strokeWidth: 1.2, opacity: 1.0, color: '#1c1c1e', fillColor: 'transparent' },
    marker: { strokeWidth: 6.0, opacity: 0.7, color: '#007aff', fillColor: 'transparent' },
    highlighter: { strokeWidth: 20.0, opacity: 0.35, color: '#ffd60a', fillColor: 'transparent' },
    shape: { strokeWidth: 2.0, opacity: 1.0, color: '#007aff', fillColor: 'transparent' },
    arrow: { strokeWidth: 2.5, opacity: 1.0, color: '#007aff', fillColor: 'transparent' },
    connector: { strokeWidth: 2.0, opacity: 1.0, color: '#007aff', fillColor: 'transparent' },
    text: { fontSize: 16, color: '#1c1c1e', opacity: 1.0 },
    handwriting: {
      fontSize: HW_DEFAULTS.fontSize,
      color: HW_DEFAULTS.color,
      opacity: HW_DEFAULTS.opacity,
      fontSlug: HW_DEFAULTS.fontSlug,
      mode: HW_DEFAULTS.mode
    }
  };

  // ---------------------------------------------------------------------------
  // 2. Math & Coordinates
  // ---------------------------------------------------------------------------

  function clamp(n, lo, hi) {
    return Math.min(hi, Math.max(lo, n));
  }

  function roundCoord(n, decimals = 6) {
    if (typeof n !== 'number' || !Number.isFinite(n)) return 0;
    const factor = 10 ** decimals;
    return Math.round(n * factor) / factor;
  }

  function genId(prefix = 'an_') {
    return prefix + Date.now().toString(36) + '_' + Math.random().toString(36).substring(2, 8);
  }

  /**
   * Screen client coordinates -> Normalized Page coordinates [0.0, 1.0].
   */
  function toPagePos(clientX, clientY, rect) {
    if (!rect || rect.width <= 0 || rect.height <= 0) return { x: 0, y: 0 };
    return {
      x: roundCoord(clamp((clientX - rect.left) / rect.width, 0, 1)),
      y: roundCoord(clamp((clientY - rect.top) / rect.height, 0, 1))
    };
  }

  /**
   * Normalized Page coordinates [0.0, 1.0] -> Screen client coordinates.
   */
  function toScreenPos(normX, normY, rect) {
    if (!rect) return { x: 0, y: 0 };
    return {
      x: rect.left + normX * rect.width,
      y: rect.top + normY * rect.height
    };
  }

  /**
   * Distance between two points.
   */
  function pointDist(x1, y1, x2, y2) {
    const dx = x2 - x1;
    const dy = y2 - y1;
    return Math.sqrt(dx * dx + dy * dy);
  }

  /**
   * Shortest distance from point (px, py) to line segment (x1, y1)-(x2, y2).
   */
  function pointToSegmentDist(px, py, x1, y1, x2, y2) {
    const dx = x2 - x1;
    const dy = y2 - y1;
    const lenSq = dx * dx + dy * dy;
    if (lenSq === 0) return pointDist(px, py, x1, y1);
    let t = ((px - x1) * dx + (py - y1) * dy) / lenSq;
    t = clamp(t, 0, 1);
    const projX = x1 + t * dx;
    const projY = y1 + t * dy;
    return pointDist(px, py, projX, projY);
  }

  /** Clamps a rectangle into the page and forces a non-negative extent. */
  function normalizeBBox(x, y, w, h) {
    const bx = clamp(Number.isFinite(x) ? x : 0, 0, 1);
    const by = clamp(Number.isFinite(y) ? y : 0, 0, 1);
    let bw = Math.abs(Number.isFinite(w) ? w : 0);
    let bh = Math.abs(Number.isFinite(h) ? h : 0);
    if (bx + bw > 1) bw = 1 - bx;
    if (by + bh > 1) bh = 1 - by;
    return {
      x: roundCoord(bx),
      y: roundCoord(by),
      width: roundCoord(Math.max(0, bw)),
      height: roundCoord(Math.max(0, bh))
    };
  }

  /**
   * Exact bounds of a normalized point list ([x, y, pressure, time] tuples).
   * The result always has a usable extent so a single tap stays selectable.
   */
  function computeBoundsFromPoints(points) {
    if (!Array.isArray(points) || points.length === 0) return { x: 0, y: 0, width: 0, height: 0 };
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (const pt of points) {
      if (!pt) continue;
      const px = Number(pt[0]);
      const py = Number(pt[1]);
      if (!Number.isFinite(px) || !Number.isFinite(py)) continue;
      if (px < minX) minX = px;
      if (py < minY) minY = py;
      if (px > maxX) maxX = px;
      if (py > maxY) maxY = py;
    }
    if (!Number.isFinite(minX)) return { x: 0, y: 0, width: 0, height: 0 };

    const x = clamp(minX, 0, 1);
    const y = clamp(minY, 0, 1);
    let width = Math.min(clamp(maxX, 0, 1) - x, 1 - x);
    let height = Math.min(clamp(maxY, 0, 1) - y, 1 - y);
    if (width < 0.002) width = Math.min(0.002, 1 - x);
    if (height < 0.002) height = Math.min(0.002, 1 - y);
    return { x, y, width: Math.max(0, width), height: Math.max(0, height) };
  }

  /** Union of the bounding boxes of several objects. */
  function groupBounds(items) {
    const list = Array.isArray(items) ? items : [];
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (const a of list) {
      if (!a) continue;
      if (a.x < minX) minX = a.x;
      if (a.y < minY) minY = a.y;
      if (a.x + a.width > maxX) maxX = a.x + a.width;
      if (a.y + a.height > maxY) maxY = a.y + a.height;
    }
    if (!Number.isFinite(minX)) return null;
    return { x: minX, y: minY, width: Math.max(0, maxX - minX), height: Math.max(0, maxY - minY) };
  }

  function mapPointBetweenBoxes(px, py, from, to) {
    const fx = from.width > 1e-9 ? (px - from.x) / from.width : 0;
    const fy = from.height > 1e-9 ? (py - from.y) / from.height : 0;
    return { x: to.x + fx * to.width, y: to.y + fy * to.height };
  }

  /**
   * Rewrites the type-specific coordinates (points, arrow ends, line ends) so
   * the drawn geometry follows a change to the object's bounding box. Shapes
   * need nothing here: for them the box *is* the geometry. Attached connectors
   * keep following their shape anchors instead of their stored endpoints.
   */
  function scaleObjectGeometry(a, from, to) {
    if (!a || !from || !to) return a;
    const d = a.data || (a.data = {});

    if (a.type === 'freehand' && Array.isArray(d.points)) {
      for (const pt of d.points) {
        if (!pt) continue;
        const mapped = mapPointBetweenBoxes(Number(pt[0]) || 0, Number(pt[1]) || 0, from, to);
        pt[0] = clamp(mapped.x, 0, 1);
        pt[1] = clamp(mapped.y, 0, 1);
      }
    } else if (a.type === 'arrow') {
      for (const key of ['arrowStart', 'arrowEnd', 'controlPoint']) {
        const p = d[key];
        if (p && Number.isFinite(p.x) && Number.isFinite(p.y)) {
          Object.assign(p, mapPointBetweenBoxes(p.x, p.y, from, to));
        }
      }
    } else if (a.type === 'connector') {
      if (!d.fromShapeId && d.arrowStart) {
        Object.assign(d.arrowStart, mapPointBetweenBoxes(d.arrowStart.x, d.arrowStart.y, from, to));
      }
      if (!d.toShapeId && d.arrowEnd) {
        Object.assign(d.arrowEnd, mapPointBetweenBoxes(d.arrowEnd.x, d.arrowEnd.y, from, to));
      }
    } else if (a.type === 'shape' && d.shapeKind === 'line') {
      for (const key of ['lineStart', 'lineEnd']) {
        const p = d[key];
        if (p) Object.assign(p, mapPointBetweenBoxes(p.x, p.y, from, to));
      }
    }
    return a;
  }

  /** Moves every coordinate of an object by a normalized delta. */
  function translateObjectGeometry(a, dx, dy) {
    if (!a) return a;
    const d = a.data || (a.data = {});
    a.x = roundCoord(clamp(a.x + dx, 0, 1));
    a.y = roundCoord(clamp(a.y + dy, 0, 1));

    if (Array.isArray(d.points)) {
      for (const pt of d.points) {
        if (!pt) continue;
        pt[0] = roundCoord(clamp((Number(pt[0]) || 0) + dx, 0, 1));
        pt[1] = roundCoord(clamp((Number(pt[1]) || 0) + dy, 0, 1));
      }
    }
    for (const key of ['arrowStart', 'arrowEnd', 'controlPoint', 'lineStart', 'lineEnd']) {
      const p = d[key];
      if (p && Number.isFinite(p.x) && Number.isFinite(p.y)) {
        p.x = roundCoord(clamp(p.x + dx, 0, 1));
        p.y = roundCoord(clamp(p.y + dy, 0, 1));
      }
    }
    return a;
  }

  /**
   * Painter order: layer band first, then zIndex, then insertion order. Also
   * drops objects hidden by the master switch, by their own flag, or by a
   * hidden layer.
   */
  function sortForRender(list, layerState) {
    const rank = (a) => {
      const layer = layerState && layerState[a.layerId];
      if (layer && Number.isFinite(layer.order)) return layer.order;
      const idx = LAYER_ORDER.indexOf(a.layerId);
      return idx < 0 ? LAYER_ORDER.length : idx;
    };
    return (Array.isArray(list) ? list : [])
      .map((a, i) => ({ a, i }))
      .filter(({ a }) => {
        if (!a || a.visible === false || a.hidden === true) return false;
        const layer = layerState && layerState[a.layerId];
        return !(layer && layer.visible === false);
      })
      .sort((p, q) => rank(p.a) - rank(q.a) || (p.a.zIndex || 0) - (q.a.zIndex || 0) || p.i - q.i)
      .map(({ a }) => a);
  }

  /** Next free stacking index on a page, so "bring forward" has somewhere to go. */
  function nextZIndex(list, pageNumber) {
    let max = 0;
    for (const a of list || []) {
      if (pageNumber != null && a.page !== pageNumber) continue;
      const z = a.zIndex || 0;
      if (z > max) max = z;
    }
    return max + 1;
  }

  /**
   * Shortest distance from point (px, py) to quadratic Bezier curve (p0, p1, p2).
   * Approximates by sampling along the curve.
   */
  function pointToQuadraticBezierDist(px, py, x0, y0, cx, cy, x1, y1, samples = 20) {
    let minDist = Infinity;
    let prevX = x0;
    let prevY = y0;
    for (let i = 1; i <= samples; i++) {
      const t = i / samples;
      const invT = 1 - t;
      const curX = invT * invT * x0 + 2 * invT * t * cx + t * t * x1;
      const curY = invT * invT * y0 + 2 * invT * t * cy + t * t * y1;
      const d = pointToSegmentDist(px, py, prevX, prevY, curX, curY);
      if (d < minDist) minDist = d;
      prevX = curX;
      prevY = curY;
    }
    return minDist;
  }

  /**
   * Point in rotated rectangle.
   */
  function pointInRotatedRect(px, py, rx, ry, rw, rh, rotationDeg = 0) {
    if (!rotationDeg) {
      return px >= rx && px <= rx + rw && py >= ry && py <= ry + rh;
    }
    const cx = rx + rw / 2;
    const cy = ry + rh / 2;
    const rad = (-rotationDeg * Math.PI) / 180;
    const cos = Math.cos(rad);
    const sin = Math.sin(rad);
    const dx = px - cx;
    const dy = py - cy;
    const localX = cos * dx - sin * dy;
    const localY = sin * dx + cos * dy;
    return Math.abs(localX) <= rw / 2 && Math.abs(localY) <= rh / 2;
  }

  /**
   * Point in ellipse.
   */
  function pointInEllipse(px, py, rx, ry, rw, rh) {
    const cx = rx + rw / 2;
    const cy = ry + rh / 2;
    const a = rw / 2;
    const b = rh / 2;
    if (a <= 0 || b <= 0) return false;
    const dx = px - cx;
    const dy = py - cy;
    return (dx * dx) / (a * a) + (dy * dy) / (b * b) <= 1;
  }

  /**
   * Point in polygon (ray-casting algorithm).
   */
  function pointInPolygon(px, py, points) {
    if (!points || points.length < 3) return false;
    let inside = false;
    for (let i = 0, j = points.length - 1; i < points.length; j = i++) {
      const xi = points[i].x || points[i][0];
      const yi = points[i].y || points[i][1];
      const xj = points[j].x || points[j][0];
      const yj = points[j].y || points[j][1];
      const intersect = yi > py !== yj > py && px < ((xj - xi) * (py - yi)) / (yj - yi) + xi;
      if (intersect) inside = !inside;
    }
    return inside;
  }

  // ---------------------------------------------------------------------------
  // 3. Freehand Spline & Stroke Smoothing
  // ---------------------------------------------------------------------------

  /**
   * Catmull-Rom or Quadratic Midpoint Smoothing for raw sampled points.
   * Input: array of points [[x, y, pressure?, time?], ...]
   * Returns: list of bezier segment descriptors { p0, mid, p1 }
   */
  function smoothFreehandPoints(rawPoints) {
    if (!rawPoints || rawPoints.length < 2) return [];
    const segments = [];
    let p0 = rawPoints[0];

    for (let i = 1; i < rawPoints.length; i++) {
      const p1 = rawPoints[i];
      const mid = [
        (p0[0] + p1[0]) / 2,
        (p0[1] + p1[1]) / 2,
        ((p0[2] || 0.5) + (p1[2] || 0.5)) / 2
      ];
      segments.push({
        start: [p0[0], p0[1]],
        control: [p0[0], p0[1]],
        end: [mid[0], mid[1]],
        pressure: p0[2] || 0.5
      });
      p0 = p1;
    }
    // Tail segment to last point
    const last = rawPoints[rawPoints.length - 1];
    segments.push({
      start: segments.length ? segments[segments.length - 1].end : [rawPoints[0][0], rawPoints[0][1]],
      control: [last[0], last[1]],
      end: [last[0], last[1]],
      pressure: last[2] || 0.5
    });

    return segments;
  }

  /**
   * Calculates dynamic stroke width at a point based on pressure & tool.
   */
  function calcStrokeWidth(baseWidth, pressure, toolType = 'pen') {
    const press = pressure != null ? clamp(pressure, 0.1, 1.0) : 0.5;
    switch (toolType) {
      case 'pen':
        return baseWidth * (0.5 + press * 0.9);
      case 'pencil':
        return Math.max(1, baseWidth * (0.7 + press * 0.5));
      case 'fineliner':
        return baseWidth; // strictly constant
      case 'marker':
        return baseWidth * (0.85 + press * 0.3);
      case 'highlighter':
        return baseWidth;
      default:
        return baseWidth * (0.6 + press * 0.8);
    }
  }

  // ---------------------------------------------------------------------------
  // 4. Data Model Factory & Adapters
  // ---------------------------------------------------------------------------

  /**
   * Creates a modern annotation object with standard fields.
   */
  function createAnnotation(params) {
    const now = Date.now();
    const type = params.type || 'freehand';
    const x = params.x != null ? params.x : 0;
    const y = params.y != null ? params.y : 0;
    const width = params.width != null ? params.width : 0;
    const height = params.height != null ? params.height : 0;

    return {
      id: params.id || genId('an_'),
      schemaVersion: SCHEMA_VERSION,
      documentId: params.documentId != null ? params.documentId : (params.bookId != null ? params.bookId : null),
      page: Math.max(1, parseInt(params.page, 10) || 1),
      type, // 'freehand' | 'shape' | 'arrow' | 'connector' | 'text' | 'sticky' | 'highlight' | 'underline'
      x: roundCoord(clamp(x, 0, 1)),
      y: roundCoord(clamp(y, 0, 1)),
      width: roundCoord(clamp(width, 0, 1)),
      height: roundCoord(clamp(height, 0, 1)),
      rotation: roundCoord(params.rotation || 0, 2),
      color: params.color || '#007aff',
      fillColor: params.fillColor || 'transparent',
      opacity: params.opacity != null ? clamp(params.opacity, 0, 1) : 1.0,
      strokeWidth: params.strokeWidth != null ? params.strokeWidth : 2.5,
      strokeCap: params.strokeCap || 'round',
      strokeJoin: params.strokeJoin || 'round',
      dashArray: params.dashArray || [],
      toolType: params.toolType || type,
      locked: Boolean(params.locked),
      collapsed: Boolean(params.collapsed),
      hidden: Boolean(params.hidden),
      zIndex: params.zIndex || 0,
      layerId: params.layerId || layerForType(type),
      groupId: params.groupId || null,
      visible: params.visible === false ? false : true,
      createdAt: params.createdAt || now,
      updatedAt: params.updatedAt || now,
      data: params.data || {}
    };
  }

  /**
   * Normalizes any raw/legacy annotation into our modern schema.
   * Guarantees backwards compatibility for existing Flipbook sidecars.
   */
  function normalizeAnnotation(raw, bookId) {
    if (!raw) return null;
    const type = raw.type || 'freehand';
    const d = raw.data || {};

    // Handwriting objects have their own normaliser: typography, seed and font
    // resource reference must survive every load/save cycle untouched.
    if (type === 'handwriting') return normalizeHandwriting(raw, bookId);

    let x = raw.x;
    let y = raw.y;
    let width = raw.width;
    let height = raw.height;

    // Legacy highlight or underline: extract bounding box from rects
    if ((type === 'highlight' || type === 'underline') && d.rects && d.rects.length > 0) {
      let minX = 1, minY = 1, maxX = 0, maxY = 0;
      for (const r of d.rects) {
        if (r.x < minX) minX = r.x;
        if (r.y < minY) minY = r.y;
        if (r.x + r.w > maxX) maxX = r.x + r.w;
        if (r.y + r.h > maxY) maxY = r.y + r.h;
      }
      x = x != null ? x : minX;
      y = y != null ? y : minY;
      width = width != null ? width : Math.max(0.01, maxX - minX);
      height = height != null ? height : Math.max(0.01, maxY - minY);
    }

    // Legacy freehand: compute bounds from points
    if (type === 'freehand' && d.points && d.points.length > 0) {
      let minX = 1, minY = 1, maxX = 0, maxY = 0;
      for (const pt of d.points) {
        const px = pt[0];
        const py = pt[1];
        if (px < minX) minX = px;
        if (py < minY) minY = py;
        if (px > maxX) maxX = px;
        if (py > maxY) maxY = py;
      }
      x = x != null ? x : minX;
      y = y != null ? y : minY;
      width = width != null ? width : Math.max(0.002, maxX - minX);
      height = height != null ? height : Math.max(0.002, maxY - minY);
    }

    // Fallbacks
    x = x != null ? x : 0;
    y = y != null ? y : 0;
    width = width != null ? width : (type === 'sticky' ? NOTE_DEFAULTS.width : 0.05);
    height = height != null ? height : (type === 'sticky' ? NOTE_DEFAULTS.height : 0.05);

    // Sticky notes: keep the palette, the text and the two Phase 2 view flags
    // on every load/save cycle, including notes written before Phase 2. A
    // Phase 1 note was a 0.05×0.04 pin; it is lifted to a readable card size
    // here, on load, so the migration is one-way and idempotent.
    const sticky = type === 'sticky';
    let stickyData = d;
    if (sticky) {
      const palette = noteColor(raw.color || d.color);
      const box = clampNoteGeometry(x, y, width, height);
      x = box.x;
      y = box.y;
      width = box.width;
      height = box.height;
      stickyData = Object.assign({}, d);
      delete stickyData.collapsed;
      delete stickyData.hidden;
      stickyData.text = typeof d.text === 'string' ? d.text : '';
      stickyData.fontSize = d.fontSize || 12.5;
      stickyData.paletteId = d.paletteId || palette.id;
    }

    return createAnnotation({
      id: raw.id || genId('an_'),
      documentId: raw.documentId != null ? raw.documentId : (bookId != null ? bookId : null),
      page: raw.page || 1,
      type,
      x,
      y,
      width,
      height,
      rotation: raw.rotation || 0,
      color: sticky ? noteColor(raw.color || d.color).value : (raw.color || d.color || '#ffd60a'),
      fillColor: raw.fillColor || d.fillColor || 'transparent',
      opacity: raw.opacity != null ? raw.opacity : 1.0,
      strokeWidth: raw.strokeWidth != null ? raw.strokeWidth : (d.strokeWidth || 2.5),
      strokeCap: raw.strokeCap || 'round',
      strokeJoin: raw.strokeJoin || 'round',
      dashArray: raw.dashArray || d.dashArray || [],
      toolType: raw.toolType || d.toolType || type,
      locked: Boolean(raw.locked),
      collapsed: Boolean(raw.collapsed != null ? raw.collapsed : d.collapsed),
      hidden: Boolean(raw.hidden != null ? raw.hidden : d.hidden),
      zIndex: raw.zIndex || 0,
      layerId: raw.layerId || layerForType(type),
      groupId: raw.groupId || null,
      visible: raw.visible === false ? false : true,
      createdAt: raw.createdAt || Date.now(),
      updatedAt: raw.updatedAt || Date.now(),
      data: sticky ? stickyData : d
    });
  }

  // ---------------------------------------------------------------------------
  // 4b. Sticky Notes (Phase 2)
  // ---------------------------------------------------------------------------

  /** Resolve a palette entry from a hex value or a palette id. */
  function noteColor(value) {
    if (!value) return NOTE_COLORS[0];
    const byValue = NOTE_COLORS.find((c) => c.value.toLowerCase() === String(value).toLowerCase());
    if (byValue) return byValue;
    const byId = NOTE_COLORS.find((c) => c.id === String(value).toLowerCase());
    return byId || NOTE_COLORS[0];
  }

  function noteInk(note) {
    return noteColor(note && note.color).ink;
  }

  /**
   * Constrains a note to the page and to the minimum readable size.
   * All values normalized [0..1]; the result is safe to store as-is.
   */
  function clampNoteGeometry(x, y, width, height) {
    const w = clamp(Number(width) || NOTE_DEFAULTS.width, NOTE_DEFAULTS.minWidth, NOTE_DEFAULTS.maxWidth);
    const h = clamp(Number(height) || NOTE_DEFAULTS.height, NOTE_DEFAULTS.minHeight, NOTE_DEFAULTS.maxHeight);
    return {
      x: roundCoord(clamp(Number(x) || 0, 0, Math.max(0, 1 - w))),
      y: roundCoord(clamp(Number(y) || 0, 0, Math.max(0, 1 - h))),
      width: roundCoord(w),
      height: roundCoord(h)
    };
  }

  /**
   * Create a sticky note. Geometry is the only required input; everything else
   * has a stationery default so `createStickyNote({page, x, y})` is valid.
   */
  function createStickyNote(params) {
    const p = params || {};
    const color = noteColor(p.color);
    const box = clampNoteGeometry(
      p.x != null ? p.x : 0.1,
      p.y != null ? p.y : 0.1,
      p.width != null ? p.width : NOTE_DEFAULTS.width,
      p.height != null ? p.height : NOTE_DEFAULTS.height
    );
    return createAnnotation({
      id: p.id || genId('sn_'),
      documentId: p.documentId != null ? p.documentId : null,
      page: p.page || 1,
      type: 'sticky',
      x: box.x,
      y: box.y,
      width: box.width,
      height: box.height,
      color: color.value,
      opacity: 1,
      strokeWidth: 0,
      toolType: 'sticky',
      locked: Boolean(p.locked),
      collapsed: Boolean(p.collapsed),
      hidden: Boolean(p.hidden),
      zIndex: p.zIndex || 0,
      layerId: p.layerId || 'note',
      createdAt: p.createdAt || undefined,
      updatedAt: p.updatedAt || undefined,
      data: {
        text: typeof p.text === 'string' ? p.text : '',
        fontSize: p.fontSize || 12.5,
        paletteId: color.id
      }
    });
  }

  /** Collapse/expand never touches geometry, text or colour — only the flag. */
  function setNoteCollapsed(note, collapsed) {
    if (!note) return note;
    note.collapsed = Boolean(collapsed);
    note.updatedAt = Date.now();
    return note;
  }

  function setNoteHidden(note, hidden) {
    if (!note) return note;
    note.hidden = Boolean(hidden);
    note.updatedAt = Date.now();
    return note;
  }

  function setNoteText(note, text) {
    if (!note) return note;
    note.data = note.data || {};
    note.data.text = typeof text === 'string' ? text : '';
    note.updatedAt = Date.now();
    return note;
  }

  /** A duplicate is a new note id at a small offset; the original is untouched. */
  function duplicateNote(note) {
    if (!note) return null;
    const copy = JSON.parse(JSON.stringify(note));
    copy.id = genId('sn_');
    const box = clampNoteGeometry(copy.x + 0.02, copy.y + 0.03, copy.width, copy.height);
    copy.x = box.x;
    copy.y = box.y;
    copy.width = box.width;
    copy.height = box.height;
    copy.locked = false;
    copy.collapsed = false;
    copy.hidden = false;
    copy.createdAt = Date.now();
    copy.updatedAt = Date.now();
    return copy;
  }

  /** Effective visibility: master toggle, the notes toggle, then the note. */
  function isNoteVisible(note, flags) {
    const f = flags || {};
    if (!note || note.hidden) return false;
    if (f.masterVisible === false) return false;
    if (f.allNotesVisible === false) return false;
    return true;
  }

  /** Single-line preview for lists and dots' tooltips. */
  function notePreview(text, max = 84) {
    const flat = String(text || '')
      .replace(/\s+/g, ' ')
      .trim();
    if (!flat) return '';
    return flat.length > max ? `${flat.slice(0, max - 1).trimEnd()}…` : flat;
  }

  /**
   * Overview-panel query: free-text search over note text, optional colour
   * filter, sorted by page (then vertical position) or by last modification.
   */
  function filterStickyNotes(list, options) {
    const o = options || {};
    const query = String(o.query || '').trim().toLowerCase();
    const color = o.color && o.color !== 'all' ? noteColor(o.color).value : null;
    const notes = (Array.isArray(list) ? list : []).filter((n) => n && n.type === 'sticky');
    const filtered = notes.filter((n) => {
      if (color && noteColor(n.color).value !== color) return false;
      if (!query) return true;
      const haystack = `${(n.data && n.data.text) || ''} ${n.page}`.toLowerCase();
      return haystack.includes(query);
    });

    const sort = o.sort === 'modified' ? 'modified' : 'page';
    filtered.sort((a, b) => {
      if (sort === 'modified') return (b.updatedAt || 0) - (a.updatedAt || 0);
      if (a.page !== b.page) return a.page - b.page;
      if (a.y !== b.y) return a.y - b.y;
      return a.x - b.x;
    });
    return filtered;
  }

  // ---------------------------------------------------------------------------
  // 5. Intelligent Connectors & Shape Anchors
  // ---------------------------------------------------------------------------

  /**
   * Computes the 5 standard anchor points for any geometric shape.
   */
  function getShapeAnchors(shape) {
    if (!shape) return null;
    const x = shape.x;
    const y = shape.y;
    const w = shape.width;
    const h = shape.height;
    return {
      top: { x: roundCoord(x + w / 2), y: roundCoord(y) },
      bottom: { x: roundCoord(x + w / 2), y: roundCoord(y + h) },
      left: { x: roundCoord(x), y: roundCoord(y + h / 2) },
      right: { x: roundCoord(x + w), y: roundCoord(y + h / 2) },
      center: { x: roundCoord(x + w / 2), y: roundCoord(y + h / 2) }
    };
  }

  /**
   * Finds the closest anchor point on a shape to given coordinates.
   */
  function findClosestAnchor(shape, px, py, threshold = 0.06) {
    const anchors = getShapeAnchors(shape);
    if (!anchors) return null;
    let closest = null;
    let minD = Infinity;

    for (const [name, pt] of Object.entries(anchors)) {
      const d = pointDist(px, py, pt.x, pt.y);
      if (d < minD && d <= threshold) {
        minD = d;
        closest = { name, point: pt, distance: d };
      }
    }
    return closest;
  }

  /**
   * Resolves dynamic start & end points of a connector attached to shapes.
   */
  function resolveConnectorEndpoints(connector, shapesById) {
    if (!connector || connector.type !== 'connector') return null;
    const d = connector.data || {};
    let start = d.arrowStart || { x: connector.x, y: connector.y };
    let end = d.arrowEnd || { x: connector.x + connector.width, y: connector.y + connector.height };

    if (d.fromShapeId && shapesById && shapesById.has(d.fromShapeId)) {
      const shapeA = shapesById.get(d.fromShapeId);
      const anchorsA = getShapeAnchors(shapeA);
      if (anchorsA && anchorsA[d.fromAnchor || 'center']) {
        start = anchorsA[d.fromAnchor || 'center'];
      }
    }

    if (d.toShapeId && shapesById && shapesById.has(d.toShapeId)) {
      const shapeB = shapesById.get(d.toShapeId);
      const anchorsB = getShapeAnchors(shapeB);
      if (anchorsB && anchorsB[d.toAnchor || 'center']) {
        end = anchorsB[d.toAnchor || 'center'];
      }
    }

    return { start, end };
  }

  // ---------------------------------------------------------------------------
  // 6. Hit-Testing Engine
  // ---------------------------------------------------------------------------

  /**
   * Hit tests whether point (px, py) intersects an annotation.
   *
   * Tolerances are in normalized page units. `opts.shapesById` lets a
   * connector be tested against its *resolved* endpoints, so a line still
   * grabs correctly after the shapes it links have been dragged.
   */
  function hitTestAnnotation(a, px, py, tolerance = 0.018, opts = {}) {
    if (!a) return false;
    if (a.visible === false || a.hidden === true) return false;

    let target = a;
    if (a.type === 'connector' && opts.shapesById && (a.data?.fromShapeId || a.data?.toShapeId)) {
      const resolved = resolveConnectorEndpoints(a, opts.shapesById);
      if (resolved) {
        target = Object.assign({}, a, {
          data: Object.assign({}, a.data, { arrowStart: resolved.start, arrowEnd: resolved.end })
        });
      }
    }

    // Only shapes are painted rotated, so only shapes are tested rotated.
    if (target.type === 'shape' && target.rotation) {
      const cx = target.x + target.width / 2;
      const cy = target.y + target.height / 2;
      const rad = (-target.rotation * Math.PI) / 180;
      const cos = Math.cos(rad);
      const sin = Math.sin(rad);
      const dx = px - cx;
      const dy = py - cy;
      px = cx + cos * dx - sin * dy;
      py = cy + sin * dx + cos * dy;
    }

    a = target;
    const d = a.data || {};

    switch (a.type) {
      case 'freehand': {
        const pts = d.points || [];
        if (pts.length < 2) return false;
        // Bounding box pre-check
        if (
          px < a.x - tolerance ||
          px > a.x + a.width + tolerance ||
          py < a.y - tolerance ||
          py > a.y + a.height + tolerance
        ) {
          return false;
        }
        for (let i = 1; i < pts.length; i++) {
          const dist = pointToSegmentDist(px, py, pts[i - 1][0], pts[i - 1][1], pts[i][0], pts[i][1]);
          if (dist <= tolerance) return true;
        }
        return false;
      }

      case 'arrow': {
        const start = d.arrowStart || { x: a.x, y: a.y };
        const end = d.arrowEnd || { x: a.x + a.width, y: a.y + a.height };
        const kind = d.arrowKind || 'straight';

        if (kind === 'curved' && d.controlPoint) {
          const cd = pointToQuadraticBezierDist(
            px, py,
            start.x, start.y,
            d.controlPoint.x, d.controlPoint.y,
            end.x, end.y
          );
          return cd <= tolerance;
        }

        if (kind === 'elbow') {
          const midX = (start.x + end.x) / 2;
          const d1 = pointToSegmentDist(px, py, start.x, start.y, midX, start.y);
          const d2 = pointToSegmentDist(px, py, midX, start.y, midX, end.y);
          const d3 = pointToSegmentDist(px, py, midX, end.y, end.x, end.y);
          return Math.min(d1, d2, d3) <= tolerance;
        }

        return pointToSegmentDist(px, py, start.x, start.y, end.x, end.y) <= tolerance;
      }

      case 'connector': {
        const start = d.arrowStart || { x: a.x, y: a.y };
        const end = d.arrowEnd || { x: a.x + a.width, y: a.y + a.height };
        return pointToSegmentDist(px, py, start.x, start.y, end.x, end.y) <= tolerance;
      }

      case 'shape': {
        const kind = d.shapeKind || 'rectangle';
        const hasFill = a.fillColor && a.fillColor !== 'transparent';

        if (kind === 'circle' || kind === 'ellipse') {
          if (hasFill && pointInEllipse(px, py, a.x, a.y, a.width, a.height)) return true;
          // Border hit test
          const cx = a.x + a.width / 2;
          const cy = a.y + a.height / 2;
          const angle = Math.atan2(py - cy, px - cx);
          const borderX = cx + (a.width / 2) * Math.cos(angle);
          const borderY = cy + (a.height / 2) * Math.sin(angle);
          return pointDist(px, py, borderX, borderY) <= tolerance;
        }

        if (kind === 'line') {
          return pointToSegmentDist(px, py, a.x, a.y, a.x + a.width, a.y + a.height) <= tolerance;
        }

        if (kind === 'polygon' && d.polygonPoints) {
          if (hasFill && pointInPolygon(px, py, d.polygonPoints)) return true;
          for (let i = 0, j = d.polygonPoints.length - 1; i < d.polygonPoints.length; j = i++) {
            const p1 = d.polygonPoints[i];
            const p2 = d.polygonPoints[j];
            if (pointToSegmentDist(px, py, p1.x || p1[0], p1.y || p1[1], p2.x || p2[0], p2.y || p2[1]) <= tolerance) {
              return true;
            }
          }
          return false;
        }

        // Rectangles and Squares
        // The point was already taken into the shape's own frame above, so this
        // test is unrotated by construction; rotating it again would double it.
        if (hasFill && pointInRotatedRect(px, py, a.x, a.y, a.width, a.height, 0)) return true;
        // Border test
        const x1 = a.x, y1 = a.y, x2 = a.x + a.width, y2 = a.y + a.height;
        const dTop = pointToSegmentDist(px, py, x1, y1, x2, y1);
        const dBottom = pointToSegmentDist(px, py, x1, y2, x2, y2);
        const dLeft = pointToSegmentDist(px, py, x1, y1, x1, y2);
        const dRight = pointToSegmentDist(px, py, x2, y1, x2, y2);
        return Math.min(dTop, dBottom, dLeft, dRight) <= tolerance;
      }

      case 'text':
      case 'handwriting':
      case 'sticky':
      case 'highlight':
      case 'underline': {
        return pointInRotatedRect(
          px, py,
          a.x - tolerance, a.y - tolerance,
          a.width + tolerance * 2, a.height + tolerance * 2,
          a.rotation || 0
        );
      }

      default:
        return false;
    }
  }

  // ---------------------------------------------------------------------------
  // 7. Undo/Redo Command Manager
  // ---------------------------------------------------------------------------

  class HistoryManager {
    constructor(limit = 60, onChange = null) {
      this.limit = limit;
      this.undoStack = [];
      this.redoStack = [];
      this.onChange = onChange;
    }

    _changed() {
      if (!this.onChange) return;
      this.onChange({ canUndo: this.canUndo, canRedo: this.canRedo, depth: this.undoStack.length });
    }

    push(command) {
      if (!command || !command.undo || !command.redo) return;
      this.undoStack.push(command);
      if (this.undoStack.length > this.limit) this.undoStack.shift();
      this.redoStack = []; // clear redo on new action
      this._changed();
    }

    undo() {
      if (!this.canUndo) return false;
      const cmd = this.undoStack.pop();
      cmd.undo();
      this.redoStack.push(cmd);
      this._changed();
      return true;
    }

    redo() {
      if (!this.canRedo) return false;
      const cmd = this.redoStack.pop();
      cmd.redo();
      this.undoStack.push(cmd);
      this._changed();
      return true;
    }

    get canUndo() {
      return this.undoStack.length > 0;
    }

    get canRedo() {
      return this.redoStack.length > 0;
    }

    clear() {
      this.undoStack = [];
      this.redoStack = [];
    }
  }

  // ---------------------------------------------------------------------------
  // 8. Exports (Dual Environment)
  // ---------------------------------------------------------------------------

  const api = {
    SCHEMA_VERSION,
    LAYERS,
    LAYER_ORDER,
    layerForType,
    PALETTE,
    NOTE_COLORS,
    NOTE_DEFAULTS,
    HW_REFERENCE_PAGE_HEIGHT,
    HW_DEFAULTS,
    HW_ALIGNMENTS,
    HW_MODES,
    hwScaleForPixels,
    hwFontPixels,
    hwHash,
    hwUnit,
    hwVariation,
    hwLineVariation,
    TYPE_TO_LAYER,
    layerForType,
    hwSeed,
    hwAlign,
    hwMode,
    clampHwGeometry,
    createHandwriting,
    normalizeHandwriting,
    duplicateHandwriting,
    hwIsEmpty,
    hwWrapText,
    hwApproxMeasure,
    TOOL_KINDS,
    DEFAULT_TOOL_SETTINGS,
    clamp,
    roundCoord,
    genId,
    toPagePos,
    toScreenPos,
    pointDist,
    pointToSegmentDist,
    normalizeBBox,
    computeBoundsFromPoints,
    groupBounds,
    mapPointBetweenBoxes,
    scaleObjectGeometry,
    translateObjectGeometry,
    sortForRender,
    nextZIndex,
    pointToQuadraticBezierDist,
    pointInRotatedRect,
    pointInEllipse,
    pointInPolygon,
    smoothFreehandPoints,
    calcStrokeWidth,
    createAnnotation,
    normalizeAnnotation,
    noteColor,
    noteInk,
    clampNoteGeometry,
    createStickyNote,
    setNoteCollapsed,
    setNoteHidden,
    setNoteText,
    duplicateNote,
    isNoteVisible,
    notePreview,
    filterStickyNotes,
    getShapeAnchors,
    findClosestAnchor,
    resolveConnectorEndpoints,
    hitTestAnnotation,
    HistoryManager
  };

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  }
  if (typeof window !== 'undefined') {
    window.AnnotationModel = api;
  }
})();
