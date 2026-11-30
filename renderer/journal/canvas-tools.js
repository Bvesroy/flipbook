/* ============================================================================
   Journal Canvas Tools.

   Stylus/freehand drawing, shape & sticky-note creation, and interactive
   object selection, drag, 8-handle resize, rotation, and z-index layering
   in normalized 0..1 page coordinates.

   Never blocks St.PageFlip when the active tool is 'read' or when 'select'
   clicks empty paper.
   ========================================================================== */
(() => {
  'use strict';

  const STICKY_COLORS = Object.freeze([
    '#fff3a8',
    '#ffd6e0',
    '#d4f0f0',
    '#e2f0cb',
    '#e8dff5'
  ]);

  const TOOLS = Object.freeze({
    read: { id: 'read', kind: 'mode', label: 'Read' },
    select: { id: 'select', kind: 'mode', label: 'Select' },
    pen: { id: 'pen', kind: 'stroke', label: 'Pen', defaultWidth: 2, defaultOpacity: 1 },
    pencil: { id: 'pencil', kind: 'stroke', label: 'Pencil', defaultWidth: 2.4, defaultOpacity: 0.65 },
    marker: { id: 'marker', kind: 'stroke', label: 'Marker', defaultWidth: 8, defaultOpacity: 0.4 },
    brush: { id: 'brush', kind: 'stroke', label: 'Brush', defaultWidth: 4, defaultOpacity: 0.9 },
    eraser: { id: 'eraser', kind: 'eraser', label: 'Eraser', defaultWidth: 12 },
    line: { id: 'line', kind: 'shape', label: 'Line' },
    arrow: { id: 'arrow', kind: 'shape', label: 'Arrow' },
    rect: { id: 'rect', kind: 'shape', label: 'Rectangle' },
    circle: { id: 'circle', kind: 'shape', label: 'Circle' },
    sketch: { id: 'sketch', kind: 'shape', label: 'Sketch' },
    stickyNote: { id: 'stickyNote', kind: 'sticky', label: 'Sticky Note' }
  });

  const STROKE_TOOL_IDS = new Set(['pen', 'pencil', 'marker', 'brush']);
  const SHAPE_TOOL_IDS = new Set(['line', 'arrow', 'rect', 'circle', 'sketch']);

  const OBJECT_COLLECTIONS = Object.freeze([
    { type: 'text', key: 'text' },
    { type: 'table', key: 'tables' },
    { type: 'stickyNote', key: 'stickyNotes' },
    { type: 'shape', key: 'shapes' },
    { type: 'embed', key: 'embeds' }
  ]);

  const TYPE_TO_KEY = Object.freeze({
    text: 'text',
    table: 'tables',
    stickyNote: 'stickyNotes',
    shape: 'shapes',
    embed: 'embeds',
    stroke: 'strokes'
  });

  const clamp = (v, min, max, fallback = min) => {
    const n = Number(v);
    if (!Number.isFinite(n)) return fallback;
    return Math.min(max, Math.max(min, n));
  };

  const clamp01 = (v, fallback = 0) => clamp(v, 0, 1, fallback);

  function uid(prefix) {
    return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
  }

  // ---------------------------- Geometry & HitTest ---------------------------

  function distToSegment(px, py, ax, ay, bx, by) {
    const dx = bx - ax;
    const dy = by - ay;
    const lenSq = dx * dx + dy * dy;
    if (lenSq <= 1e-12) return Math.hypot(px - ax, py - ay);
    const t = clamp(((px - ax) * dx + (py - ay) * dy) / lenSq, 0, 1, 0);
    return Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
  }

  function distToPolyline(px, py, points) {
    if (!Array.isArray(points) || points.length === 0) return Infinity;
    if (points.length === 1) return Math.hypot(px - points[0][0], py - points[0][1]);
    let minD = Infinity;
    for (let i = 0; i < points.length - 1; i += 1) {
      const d = distToSegment(px, py, points[i][0], points[i][1], points[i + 1][0], points[i + 1][1]);
      if (d < minD) minD = d;
    }
    return minD;
  }

  function getBounds(item, type) {
    if (!item || typeof item !== 'object') return { x: 0, y: 0, w: 0.1, h: 0.1, rotation: 0, zIndex: 10 };
    if (type === 'shape' && (item.kind === 'line' || item.kind === 'arrow')) {
      const x1 = clamp01(item.x, 0);
      const y1 = clamp01(item.y, 0);
      const x2 = clamp01(item.x2 != null ? item.x2 : x1 + (item.w || 0.1), x1);
      const y2 = clamp01(item.y2 != null ? item.y2 : y1 + (item.h || 0.1), y1);
      const minX = Math.min(x1, x2);
      const minY = Math.min(y1, y2);
      return {
        x: minX,
        y: minY,
        w: Math.max(0.02, Math.abs(x2 - x1)),
        h: Math.max(0.02, Math.abs(y2 - y1)),
        rotation: clamp(item.rotation, -180, 180, 0),
        zIndex: clamp(item.zIndex, 0, 1000, 10)
      };
    }
    const w = clamp(item.w != null ? item.w : item.width, 0.02, 1, type === 'text' ? 0.5 : 0.2);
    const h = clamp(item.h != null ? item.h : item.height, 0.02, 1, type === 'text' ? 0.08 : 0.16);
    const x = clamp01(item.x, 0.1);
    const y = clamp01(item.y, 0.1);
    return {
      x,
      y,
      w,
      h,
      rotation: clamp(item.rotation, -180, 180, 0),
      zIndex: clamp(item.zIndex, 0, 1000, 10)
    };
  }

  function rotatePointAround(px, py, cx, cy, angleDeg, aspect = 1) {
    if (!angleDeg) return [px, py];
    const rad = (angleDeg * Math.PI) / 180;
    const cos = Math.cos(rad);
    const sin = Math.sin(rad);
    const dx = (px - cx) * aspect;
    const dy = py - cy;
    return [
      cx + (dx * cos - dy * sin) / aspect,
      cy + (dx * sin + dy * cos)
    ];
  }

  function hitTestItem(item, type, nx, ny, tolerance = 0.02, aspect = 1) {
    if (!item || typeof item !== 'object') return false;
    if (type === 'stroke') {
      return distToPolyline(nx, ny, item.points) <= tolerance;
    }
    if (type === 'shape') {
      if (item.kind === 'line' || item.kind === 'arrow') {
        const x1 = clamp01(item.x, 0);
        const y1 = clamp01(item.y, 0);
        const x2 = clamp01(item.x2 != null ? item.x2 : x1 + (item.w || 0.1), x1);
        const y2 = clamp01(item.y2 != null ? item.y2 : y1 + (item.h || 0.1), y1);
        return distToSegment(nx, ny, x1, y1, x2, y2) <= tolerance;
      }
      if (item.kind === 'sketch' && Array.isArray(item.points) && item.points.length >= 2) {
        if (distToPolyline(nx, ny, item.points) <= tolerance) return true;
      }
    }

    const b = getBounds(item, type);
    const cx = b.x + b.w / 2;
    const cy = b.y + b.h / 2;
    const [lx, ly] = b.rotation ? rotatePointAround(nx, ny, cx, cy, -b.rotation, aspect) : [nx, ny];

    if (type === 'shape' && item.kind === 'circle') {
      const rx = Math.max(0.01, b.w / 2) + tolerance;
      const ry = Math.max(0.01, b.h / 2) + tolerance;
      const dx = (lx - cx) / rx;
      const dy = (ly - cy) / ry;
      return dx * dx + dy * dy <= 1;
    }

    return (
      lx >= b.x - tolerance &&
      lx <= b.x + b.w + tolerance &&
      ly >= b.y - tolerance &&
      ly <= b.y + b.h + tolerance
    );
  }

  /**
   * Hit-test normalized 0..1 coordinates against page objects (and optionally strokes).
   * Tests highest zIndex first, then later array order.
   */
  function hitTest(page, nx, ny, options = {}) {
    if (!page || typeof page !== 'object') return null;
    const x = clamp01(nx, -1);
    const y = clamp01(ny, -1);
    if (x < 0 || y < 0) return null;

    const tolerance = clamp(options.tolerance, 0.002, 0.2, 0.018);
    const aspect = clamp(options.aspect, 0.2, 5, 1);
    const includeStrokes = Boolean(options.includeStrokes);
    const allowedTypes = Array.isArray(options.types) ? new Set(options.types) : null;

    const candidates = [];
    for (const col of OBJECT_COLLECTIONS) {
      if (allowedTypes && !allowedTypes.has(col.type)) continue;
      const list = Array.isArray(page[col.key]) ? page[col.key] : [];
      for (let i = 0; i < list.length; i += 1) {
        const item = list[i];
        const z = clamp(item && item.zIndex, 0, 1000, 10);
        candidates.push({ type: col.type, key: col.key, item, index: i, z, order: candidates.length });
      }
    }

    if (includeStrokes || (allowedTypes && allowedTypes.has('stroke'))) {
      const strokes = Array.isArray(page.strokes) ? page.strokes : [];
      for (let i = 0; i < strokes.length; i += 1) {
        candidates.push({ type: 'stroke', key: 'strokes', item: strokes[i], index: i, z: 5, order: candidates.length });
      }
    }

    candidates.sort((a, b) => (b.z - a.z) || (b.order - a.order));

    for (const c of candidates) {
      if (hitTestItem(c.item, c.type, x, y, tolerance, aspect)) {
        return {
          type: c.type,
          id: c.item && c.item.id ? c.item.id : `${c.type}_${c.index}`,
          item: c.item,
          index: c.index,
          collection: c.key
        };
      }
    }
    return null;
  }

  // ------------------------- Smoothing & Stroke Math -------------------------

  /**
   * Catmull-Rom spline smoothing for normalized 2D points.
   * Produces a denser, smooth point array while preserving endpoints.
   */
  function smoothCatmullRom(points, tension = 0.5, segments = 4) {
    if (!Array.isArray(points) || points.length < 3) return points ? points.slice() : [];
    const out = [points[0]];
    const alpha = clamp(tension, 0, 1, 0.5);
    for (let i = 0; i < points.length - 1; i += 1) {
      const p0 = points[Math.max(0, i - 1)];
      const p1 = points[i];
      const p2 = points[i + 1];
      const p3 = points[Math.min(points.length - 1, i + 2)];
      for (let s = 1; s <= segments; s += 1) {
        const t = s / segments;
        const t2 = t * t;
        const t3 = t2 * t;
        const f1 = 2 * t3 - 3 * t2 + 1;
        const f2 = t3 - 2 * t2 + t;
        const f3 = -2 * t3 + 3 * t2;
        const f4 = t3 - t2;
        const m1x = alpha * (p2[0] - p0[0]);
        const m1y = alpha * (p2[1] - p0[1]);
        const m2x = alpha * (p3[0] - p1[0]);
        const m2y = alpha * (p3[1] - p1[1]);
        out.push([
          clamp01(f1 * p1[0] + f2 * m1x + f3 * p2[0] + f4 * m2x, p2[0]),
          clamp01(f1 * p1[1] + f2 * m1y + f3 * p2[1] + f4 * m2y, p2[1])
        ]);
      }
    }
    return out;
  }

  function decimatePoints(points, minDist = 0.0025) {
    if (!Array.isArray(points) || points.length <= 2) return points ? points.slice() : [];
    const out = [points[0]];
    let last = points[0];
    for (let i = 1; i < points.length - 1; i += 1) {
      const p = points[i];
      if (Math.hypot(p[0] - last[0], p[1] - last[1]) >= minDist) {
        out.push(p);
        last = p;
      }
    }
    out.push(points[points.length - 1]);
    return out;
  }

  function drawQuadraticPath(ctx, points, width, height) {
    if (!points || points.length < 2) return;
    ctx.beginPath();
    ctx.moveTo(points[0][0] * width, points[0][1] * height);
    if (points.length === 2) {
      ctx.lineTo(points[1][0] * width, points[1][1] * height);
      return;
    }
    for (let i = 1; i < points.length - 1; i += 1) {
      const cx = points[i][0] * width;
      const cy = points[i][1] * height;
      const nx = (points[i][0] + points[i + 1][0]) * 0.5 * width;
      const ny = (points[i][1] + points[i + 1][1]) * 0.5 * height;
      ctx.quadraticCurveTo(cx, cy, nx, ny);
    }
    const last = points[points.length - 1];
    ctx.lineTo(last[0] * width, last[1] * height);
  }

  function drawLiveStroke(ctx, stroke, pressures, width, height) {
    const pts = stroke.points;
    if (!pts || pts.length < 2) return;
    const base = Math.max(0.6, stroke.width * (width / 420) * 0.72);
    ctx.save();
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.strokeStyle = stroke.color;
    ctx.fillStyle = stroke.color;

    if (stroke.tool === 'pencil') {
      ctx.globalAlpha = stroke.opacity * 0.55;
      ctx.lineWidth = base * 1.35;
      drawQuadraticPath(ctx, pts, width, height);
      ctx.stroke();
    } else if (stroke.tool === 'marker') {
      ctx.globalAlpha = stroke.opacity * 0.4;
      ctx.lineWidth = base * 4.2;
      drawQuadraticPath(ctx, pts, width, height);
      ctx.stroke();
    } else if (stroke.tool === 'brush' || (pressures && pressures.length === pts.length)) {
      const mult = stroke.tool === 'brush' ? 1.8 : 1.0;
      ctx.globalAlpha = stroke.tool === 'brush' ? stroke.opacity * 0.85 : stroke.opacity;
      for (let i = 0; i < pts.length - 1; i += 1) {
        const p = pressures && pressures[i] != null ? pressures[i] : 0.5;
        ctx.lineWidth = Math.max(0.5, base * mult * (0.45 + 1.1 * p));
        ctx.beginPath();
        ctx.moveTo(pts[i][0] * width, pts[i][1] * height);
        ctx.lineTo(pts[i + 1][0] * width, pts[i + 1][1] * height);
        ctx.stroke();
      }
    } else {
      ctx.globalAlpha = stroke.opacity;
      ctx.lineWidth = base;
      drawQuadraticPath(ctx, pts, width, height);
      ctx.stroke();
    }
    ctx.restore();
  }

  function drawShapePreview(ctx, shape, width, height) {
    if (!shape) return;
    const base = Math.max(1, (shape.strokeWidth || 2) * (width / 420) * 0.72);
    ctx.save();
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.strokeStyle = shape.color || '#23201c';
    ctx.fillStyle = shape.fill && shape.fill !== 'transparent' ? shape.fill : 'transparent';
    ctx.globalAlpha = clamp(shape.opacity, 0.05, 1, 1);
    ctx.lineWidth = base;

    if (shape.kind === 'line' || shape.kind === 'arrow') {
      const x1 = shape.x * width;
      const y1 = shape.y * height;
      const x2 = shape.x2 * width;
      const y2 = shape.y2 * height;
      ctx.beginPath();
      ctx.moveTo(x1, y1);
      ctx.lineTo(x2, y2);
      ctx.stroke();
      if (shape.kind === 'arrow') {
        const angle = Math.atan2(y2 - y1, x2 - x1);
        const head = Math.max(8, base * 4.5);
        ctx.beginPath();
        ctx.moveTo(x2, y2);
        ctx.lineTo(x2 - head * Math.cos(angle - Math.PI / 6), y2 - head * Math.sin(angle - Math.PI / 6));
        ctx.moveTo(x2, y2);
        ctx.lineTo(x2 - head * Math.cos(angle + Math.PI / 6), y2 - head * Math.sin(angle + Math.PI / 6));
        ctx.stroke();
      }
    } else if (shape.kind === 'rect') {
      const x = shape.x * width;
      const y = shape.y * height;
      const w = shape.w * width;
      const h = shape.h * height;
      if (shape.fill && shape.fill !== 'transparent') ctx.fillRect(x, y, w, h);
      ctx.strokeRect(x, y, w, h);
    } else if (shape.kind === 'circle') {
      const cx = (shape.x + shape.w / 2) * width;
      const cy = (shape.y + shape.h / 2) * height;
      const rx = Math.max(1, (shape.w * width) / 2);
      const ry = Math.max(1, (shape.h * height) / 2);
      ctx.beginPath();
      ctx.ellipse(cx, cy, rx, ry, 0, 0, Math.PI * 2);
      if (shape.fill && shape.fill !== 'transparent') ctx.fill();
      ctx.stroke();
    } else if (shape.kind === 'sketch' && Array.isArray(shape.points) && shape.points.length >= 2) {
      drawQuadraticPath(ctx, shape.points, width, height);
      ctx.stroke();
    }
    ctx.restore();
  }

  // -------------------------- Layering Helpers -------------------------------

  function allLayerItems(page) {
    const items = [];
    for (const col of OBJECT_COLLECTIONS) {
      const arr = Array.isArray(page && page[col.key]) ? page[col.key] : [];
      for (const item of arr) {
        if (item && typeof item === 'object') items.push(item);
      }
    }
    return items;
  }

  function findObject(page, ref) {
    if (!page || !ref) return null;
    const key = TYPE_TO_KEY[ref.type];
    const arr = key && Array.isArray(page[key]) ? page[key] : null;
    if (!arr) return null;
    const idx = arr.findIndex((item) => item && item.id === ref.id);
    if (idx === -1) return null;
    return { arr, idx, item: arr[idx], key };
  }

  // ---------------------------- Overlay Controller ---------------------------

  function attachOverlay(container, options = {}) {
    if (!container) throw new Error('attachOverlay requires a container element');

    const doc = container.ownerDocument || document;
    const win = doc.defaultView || (typeof window !== 'undefined' ? window : null);

    let page = options.page || { text: [], tables: [], stickyNotes: [], shapes: [], embeds: [], strokes: [] };
    let activeTool = TOOLS[options.tool] ? options.tool : 'read';
    let color = options.color || '#23201c';
    let strokeWidth = clamp(options.width, 0.4, 24, 2);
    let opacity = clamp(options.opacity, 0.05, 1, 1);
    let smoothing = options.smoothing != null ? clamp(options.smoothing, 0, 1, 0.5) : 0.5;
    let stickyColor = STICKY_COLORS.includes(options.stickyColor) ? options.stickyColor : STICKY_COLORS[0];

    let selectedRef = null; // { type, id }
    let interaction = null; // active drawing, drag, resize, rotate, or erase state

    if (win && win.getComputedStyle) {
      const pos = win.getComputedStyle(container).position;
      if (pos === 'static') container.style.position = 'relative';
    }

    const overlay = doc.createElement('div');
    overlay.className = 'jct-overlay';
    overlay.style.cssText = 'position:absolute;inset:0;pointer-events:none;z-index:20;user-select:none;';

    const canvas = doc.createElement('canvas');
    canvas.className = 'jct-canvas';
    canvas.style.cssText = 'position:absolute;inset:0;width:100%;height:100%;pointer-events:none;display:block;';
    overlay.appendChild(canvas);

    const selBox = doc.createElement('div');
    selBox.className = 'jct-selection';
    selBox.style.cssText = [
      'position:absolute',
      'display:none',
      'border:1.5px solid #2563eb',
      'box-sizing:border-box',
      'pointer-events:none',
      'transform-origin:center center'
    ].join(';');

    const HANDLE_DEFS = [
      { id: 'nw', css: 'left:-5px;top:-5px;cursor:nwse-resize;' },
      { id: 'n', css: 'left:50%;top:-5px;transform:translateX(-50%);cursor:ns-resize;' },
      { id: 'ne', css: 'right:-5px;top:-5px;cursor:nesw-resize;' },
      { id: 'e', css: 'right:-5px;top:50%;transform:translateY(-50%);cursor:ew-resize;' },
      { id: 'se', css: 'right:-5px;bottom:-5px;cursor:nwse-resize;' },
      { id: 's', css: 'left:50%;bottom:-5px;transform:translateX(-50%);cursor:ns-resize;' },
      { id: 'sw', css: 'left:-5px;bottom:-5px;cursor:nesw-resize;' },
      { id: 'w', css: 'left:-5px;top:50%;transform:translateY(-50%);cursor:ew-resize;' }
    ];

    for (const h of HANDLE_DEFS) {
      const handle = doc.createElement('div');
      handle.className = `jct-handle jct-handle--${h.id}`;
      handle.dataset.handle = h.id;
      handle.style.cssText = `position:absolute;width:9px;height:9px;background:#fff;border:1.5px solid #2563eb;border-radius:2px;pointer-events:auto;${h.css}`;
      selBox.appendChild(handle);
    }

    const rotStem = doc.createElement('div');
    rotStem.style.cssText = 'position:absolute;left:50%;top:-22px;width:1.5px;height:17px;background:#2563eb;transform:translateX(-50%);pointer-events:none;';
    selBox.appendChild(rotStem);

    const rotHandle = doc.createElement('div');
    rotHandle.className = 'jct-handle jct-handle--rot';
    rotHandle.dataset.handle = 'rot';
    rotHandle.style.cssText = 'position:absolute;left:50%;top:-30px;width:11px;height:11px;background:#fff;border:1.5px solid #2563eb;border-radius:50%;transform:translateX(-50%);cursor:grab;pointer-events:auto;';
    selBox.appendChild(rotHandle);

    overlay.appendChild(selBox);
    container.appendChild(overlay);

    function currentPage() {
      if (typeof options.getPage === 'function') {
        const external = options.getPage();
        if (external) page = external;
      }
      return page;
    }

    function ensureArrays(p) {
      if (!Array.isArray(p.strokes)) p.strokes = [];
      if (!Array.isArray(p.shapes)) p.shapes = [];
      if (!Array.isArray(p.stickyNotes)) p.stickyNotes = [];
      if (!Array.isArray(p.text)) p.text = [];
      if (!Array.isArray(p.tables)) p.tables = [];
      if (!Array.isArray(p.embeds)) p.embeds = [];
    }

    function syncCanvasSize() {
      const rect = container.getBoundingClientRect();
      const dpr = (win && win.devicePixelRatio) || 1;
      const w = Math.max(1, Math.round(rect.width * dpr));
      const h = Math.max(1, Math.round(rect.height * dpr));
      if (canvas.width !== w || canvas.height !== h) {
        canvas.width = w;
        canvas.height = h;
      }
      return { rect, dpr, width: rect.width || 1, height: rect.height || 1 };
    }

    function toNormalized(e) {
      const rect = container.getBoundingClientRect();
      const w = Math.max(1, rect.width);
      const h = Math.max(1, rect.height);
      return {
        nx: clamp01((e.clientX - rect.left) / w, 0),
        ny: clamp01((e.clientY - rect.top) / h, 0),
        rect
      };
    }

    function redrawPreview() {
      const { dpr, width, height } = syncCanvasSize();
      const ctx = canvas.getContext('2d');
      if (!ctx) return;
      ctx.save();
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, width, height);
      if (interaction && interaction.mode === 'stroke') {
        drawLiveStroke(ctx, interaction.stroke, interaction.pressures, width, height);
      } else if (interaction && interaction.mode === 'shape') {
        drawShapePreview(ctx, interaction.shape, width, height);
      }
      ctx.restore();
    }

    function updateSelectionBox() {
      const p = currentPage();
      const found = selectedRef ? findObject(p, selectedRef) : null;
      if (!found || activeTool !== 'select') {
        selBox.style.display = 'none';
        return;
      }
      const b = getBounds(found.item, selectedRef.type);
      selBox.style.display = 'block';
      selBox.style.left = `${(b.x * 100).toFixed(3)}%`;
      selBox.style.top = `${(b.y * 100).toFixed(3)}%`;
      selBox.style.width = `${(b.w * 100).toFixed(3)}%`;
      selBox.style.height = `${(b.h * 100).toFixed(3)}%`;
      selBox.style.transform = b.rotation ? `rotate(${b.rotation}deg)` : 'none';
    }

    function syncOverlayInteractivity() {
      const isDrawOrShape =
        STROKE_TOOL_IDS.has(activeTool) ||
        SHAPE_TOOL_IDS.has(activeTool) ||
        activeTool === 'eraser' ||
        activeTool === 'stickyNote';
      overlay.style.pointerEvents = isDrawOrShape ? 'auto' : 'none';
      overlay.style.touchAction = isDrawOrShape ? 'none' : 'auto';
      overlay.style.cursor = isDrawOrShape ? 'crosshair' : '';
      updateSelectionBox();
    }

    function notifyChange(action, detail) {
      if (typeof options.onChange === 'function') {
        options.onChange(currentPage(), { action, ...detail });
      }
    }

    function setSelected(ref) {
      selectedRef = ref ? { type: ref.type, id: ref.id } : null;
      updateSelectionBox();
      if (typeof options.onSelect === 'function') {
        const found = selectedRef ? findObject(currentPage(), selectedRef) : null;
        options.onSelect(found ? { type: selectedRef.type, id: selectedRef.id, item: found.item } : null);
      }
    }

    function nextZIndex(p) {
      const items = allLayerItems(p);
      let maxZ = 10;
      for (const it of items) {
        if (Number.isFinite(Number(it.zIndex))) maxZ = Math.max(maxZ, Number(it.zIndex));
      }
      return Math.min(1000, maxZ + 1);
    }

    function pointerPressure(e) {
      if (e.pointerType === 'mouse') return 0.5;
      const p = Number(e.pressure);
      if (!Number.isFinite(p) || p <= 0) return 0.5;
      return clamp(p, 0.05, 1, 0.5);
    }

    function eraseAt(nx, ny) {
      const p = currentPage();
      ensureArrays(p);
      const tol = Math.max(0.015, strokeWidth / 420);
      const hit = hitTest(p, nx, ny, { includeStrokes: true, types: ['stroke', 'shape'], tolerance: tol });
      if (!hit) return;
      const arr = p[hit.collection];
      if (!Array.isArray(arr)) return;
      const [removed] = arr.splice(hit.index, 1);
      notifyChange('erase', { type: hit.type, removed });
    }

    function onPointerDown(e) {
      if (e.button != null && e.button !== 0 && e.pointerType === 'mouse') return;
      const p = currentPage();
      ensureArrays(p);
      const { nx, ny, rect } = toNormalized(e);
      const aspect = rect.width && rect.height ? rect.width / rect.height : 1;

      if (activeTool === 'read') return; // Never block St.PageFlip in read mode

      if (activeTool === 'select') {
        const handleEl = e.target && e.target.closest ? e.target.closest('.jct-handle') : null;
        if (handleEl && selectedRef) {
          const found = findObject(p, selectedRef);
          if (found) {
            e.stopPropagation();
            e.preventDefault();
            const handleId = handleEl.dataset.handle;
            const startBounds = getBounds(found.item, selectedRef.type);
            if (handleId === 'rot') {
              interaction = {
                mode: 'rotate',
                ref: selectedRef,
                item: found.item,
                cx: rect.left + (startBounds.x + startBounds.w / 2) * rect.width,
                cy: rect.top + (startBounds.y + startBounds.h / 2) * rect.height
              };
            } else {
              interaction = {
                mode: 'resize',
                handle: handleId,
                ref: selectedRef,
                item: found.item,
                startNx: nx,
                startNy: ny,
                startBounds,
                origLine: (selectedRef.type === 'shape' && (found.item.kind === 'line' || found.item.kind === 'arrow'))
                  ? { x: found.item.x, y: found.item.y, x2: found.item.x2, y2: found.item.y2 }
                  : null,
                origPoints: (selectedRef.type === 'shape' && found.item.kind === 'sketch' && Array.isArray(found.item.points))
                  ? found.item.points.map((pt) => [pt[0], pt[1]])
                  : null
              };
            }
            if (container.setPointerCapture && e.pointerId != null) {
              try { container.setPointerCapture(e.pointerId); } catch (_) { /* ignore */ }
            }
            return;
          }
        }

        const hit = hitTest(p, nx, ny, { includeStrokes: false, aspect });
        if (!hit) {
          setSelected(null);
          return; // Let St.PageFlip handle empty-space drag/click!
        }

        e.stopPropagation();
        setSelected({ type: hit.type, id: hit.id });
        const startBounds = getBounds(hit.item, hit.type);
        interaction = {
          mode: 'drag',
          ref: { type: hit.type, id: hit.id },
          item: hit.item,
          startNx: nx,
          startNy: ny,
          startX: startBounds.x,
          startY: startBounds.y,
          startX2: hit.item.x2,
          startY2: hit.item.y2,
          startPoints: Array.isArray(hit.item.points) ? hit.item.points.map((pt) => [pt[0], pt[1]]) : null
        };
        if (container.setPointerCapture && e.pointerId != null) {
          try { container.setPointerCapture(e.pointerId); } catch (_) { /* ignore */ }
        }
        return;
      }

      // Drawing / shape / eraser / stickyNote tools claim the gesture
      e.stopPropagation();
      e.preventDefault();
      if (overlay.setPointerCapture && e.pointerId != null) {
        try { overlay.setPointerCapture(e.pointerId); } catch (_) { /* ignore */ }
      }

      if (activeTool === 'eraser') {
        interaction = { mode: 'erase' };
        eraseAt(nx, ny);
        return;
      }

      if (STROKE_TOOL_IDS.has(activeTool)) {
        const pressure = pointerPressure(e);
        const def = TOOLS[activeTool];
        const stroke = {
          id: uid('str'),
          tool: activeTool,
          color,
          width: clamp(strokeWidth || def.defaultWidth, 0.4, 24, 2),
          opacity: clamp(opacity != null ? opacity : def.defaultOpacity, 0.05, 1, 1),
          points: [[nx, ny]]
        };
        interaction = { mode: 'stroke', stroke, pressures: [pressure] };
        redrawPreview();
        return;
      }

      if (SHAPE_TOOL_IDS.has(activeTool)) {
        const shape = {
          id: uid('shp'),
          kind: activeTool,
          x: nx,
          y: ny,
          w: 0,
          h: 0,
          x2: nx,
          y2: ny,
          points: activeTool === 'sketch' ? [[nx, ny]] : undefined,
          color,
          fill: 'transparent',
          strokeWidth: clamp(strokeWidth, 0.5, 24, 2),
          opacity,
          rotation: 0,
          zIndex: nextZIndex(p)
        };
        interaction = { mode: 'shape', shape, startNx: nx, startNy: ny };
        redrawPreview();
        return;
      }

      if (activeTool === 'stickyNote') {
        interaction = { mode: 'sticky', startNx: nx, startNy: ny, curNx: nx, curNy: ny };
      }
    }

    function onPointerMove(e) {
      if (!interaction) return;
      const { nx, ny } = toNormalized(e);

      if (interaction.mode === 'erase') {
        eraseAt(nx, ny);
        return;
      }

      if (interaction.mode === 'stroke') {
        const pts = interaction.stroke.points;
        const last = pts[pts.length - 1];
        if (!last || Math.hypot(nx - last[0], ny - last[1]) >= 0.0015) {
          pts.push([nx, ny]);
          interaction.pressures.push(pointerPressure(e));
          redrawPreview();
        }
        return;
      }

      if (interaction.mode === 'shape') {
        const s = interaction.shape;
        if (s.kind === 'line' || s.kind === 'arrow') {
          s.x2 = nx;
          s.y2 = ny;
          s.w = Math.abs(nx - s.x);
          s.h = Math.abs(ny - s.y);
        } else if (s.kind === 'sketch') {
          const last = s.points[s.points.length - 1];
          if (!last || Math.hypot(nx - last[0], ny - last[1]) >= 0.002) {
            s.points.push([nx, ny]);
          }
          let minX = 1, minY = 1, maxX = 0, maxY = 0;
          for (const pt of s.points) {
            if (pt[0] < minX) minX = pt[0];
            if (pt[1] < minY) minY = pt[1];
            if (pt[0] > maxX) maxX = pt[0];
            if (pt[1] > maxY) maxY = pt[1];
          }
          s.x = minX;
          s.y = minY;
          s.w = Math.max(0.01, maxX - minX);
          s.h = Math.max(0.01, maxY - minY);
        } else {
          s.x = Math.min(interaction.startNx, nx);
          s.y = Math.min(interaction.startNy, ny);
          s.w = Math.abs(nx - interaction.startNx);
          s.h = Math.abs(ny - interaction.startNy);
        }
        redrawPreview();
        return;
      }

      if (interaction.mode === 'sticky') {
        interaction.curNx = nx;
        interaction.curNy = ny;
        return;
      }

      if (interaction.mode === 'drag') {
        const dx = nx - interaction.startNx;
        const dy = ny - interaction.startNy;
        const item = interaction.item;
        const b = getBounds(item, interaction.ref.type);
        const clampedX = clamp(interaction.startX + dx, 0, Math.max(0, 1 - b.w), 0);
        const clampedY = clamp(interaction.startY + dy, 0, Math.max(0, 1 - b.h), 0);
        const adx = clampedX - interaction.startX;
        const ady = clampedY - interaction.startY;
        item.x = clampedX;
        item.y = clampedY;
        if (interaction.startX2 != null) item.x2 = clamp01(interaction.startX2 + adx, item.x2);
        if (interaction.startY2 != null) item.y2 = clamp01(interaction.startY2 + ady, item.y2);
        if (interaction.startPoints) {
          item.points = interaction.startPoints.map((pt) => [clamp01(pt[0] + adx, pt[0]), clamp01(pt[1] + ady, pt[1])]);
        }
        updateSelectionBox();
        notifyChange('move', { type: interaction.ref.type, item });
        return;
      }

      if (interaction.mode === 'resize') {
        const sb = interaction.startBounds;
        const h = interaction.handle;
        let x1 = sb.x;
        let y1 = sb.y;
        let x2 = sb.x + sb.w;
        let y2 = sb.y + sb.h;
        const minSize = 0.03;

        if (h.includes('w')) x1 = Math.min(x2 - minSize, clamp01(nx, x1));
        if (h.includes('e')) x2 = Math.max(x1 + minSize, clamp01(nx, x2));
        if (h.includes('n')) y1 = Math.min(y2 - minSize, clamp01(ny, y1));
        if (h.includes('s')) y2 = Math.max(y1 + minSize, clamp01(ny, y2));

        const item = interaction.item;
        item.x = x1;
        item.y = y1;
        item.w = x2 - x1;
        item.h = y2 - y1;
        if (interaction.ref.type === 'text' && item.width != null) item.width = item.w;

        if (interaction.origLine) {
          const sx = sb.w > 0 ? item.w / sb.w : 1;
          const sy = sb.h > 0 ? item.h / sb.h : 1;
          item.x = x1 + (interaction.origLine.x - sb.x) * sx;
          item.y = y1 + (interaction.origLine.y - sb.y) * sy;
          item.x2 = x1 + (interaction.origLine.x2 - sb.x) * sx;
          item.y2 = y1 + (interaction.origLine.y2 - sb.y) * sy;
        }
        if (interaction.origPoints) {
          const sx = sb.w > 0 ? item.w / sb.w : 1;
          const sy = sb.h > 0 ? item.h / sb.h : 1;
          item.points = interaction.origPoints.map((pt) => [
            clamp01(x1 + (pt[0] - sb.x) * sx, pt[0]),
            clamp01(y1 + (pt[1] - sb.y) * sy, pt[1])
          ]);
        }
        updateSelectionBox();
        notifyChange('resize', { type: interaction.ref.type, item });
        return;
      }

      if (interaction.mode === 'rotate') {
        let deg = (Math.atan2(e.clientY - interaction.cy, e.clientX - interaction.cx) * 180) / Math.PI + 90;
        while (deg > 180) deg -= 360;
        while (deg < -180) deg += 360;
        if (e.shiftKey) deg = Math.round(deg / 15) * 15;
        interaction.item.rotation = Math.round(deg);
        updateSelectionBox();
        notifyChange('rotate', { type: interaction.ref.type, item: interaction.item });
      }
    }

    function onPointerUp() {
      if (!interaction) return;
      const done = interaction;
      interaction = null;
      const p = currentPage();
      ensureArrays(p);

      if (done.mode === 'stroke') {
        let pts = decimatePoints(done.stroke.points);
        if (pts.length === 1) pts = [pts[0], [clamp01(pts[0][0] + 0.001, pts[0][0]), pts[0][1]]];
        if (smoothing > 0 && pts.length >= 3) {
          pts = smoothCatmullRom(pts, smoothing, 3);
        }
        done.stroke.points = pts;
        p.strokes.push(done.stroke);
        redrawPreview();
        if (typeof options.onStrokeEnd === 'function') options.onStrokeEnd(done.stroke);
        notifyChange('stroke', { item: done.stroke });
        return;
      }

      if (done.mode === 'shape') {
        const s = done.shape;
        if (s.kind === 'sketch') {
          if (!s.points || s.points.length < 2) {
            redrawPreview();
            return;
          }
          s.points = smoothing > 0 && s.points.length >= 3
            ? smoothCatmullRom(decimatePoints(s.points), smoothing, 2)
            : decimatePoints(s.points);
        } else if (s.kind === 'line' || s.kind === 'arrow') {
          if (Math.hypot(s.x2 - s.x, s.y2 - s.y) < 0.01) {
            redrawPreview();
            return;
          }
        } else if (s.w < 0.01 && s.h < 0.01) {
          s.w = 0.14;
          s.h = 0.1;
        }
        p.shapes.push(s);
        redrawPreview();
        if (typeof options.onShapeEnd === 'function') options.onShapeEnd(s);
        notifyChange('shape', { item: s });
        return;
      }

      if (done.mode === 'sticky') {
        const dw = Math.abs(done.curNx - done.startNx);
        const dh = Math.abs(done.curNy - done.startNy);
        const w = dw >= 0.04 ? Math.min(0.6, dw) : 0.24;
        const h = dh >= 0.04 ? Math.min(0.6, dh) : 0.18;
        const x = dw >= 0.04 ? Math.min(done.startNx, done.curNx) : clamp(done.startNx - w / 2, 0, 1 - w, 0.1);
        const y = dh >= 0.04 ? Math.min(done.startNy, done.curNy) : clamp(done.startNy - h / 2, 0, 1 - h, 0.1);
        const note = {
          id: uid('note'),
          text: '',
          color: stickyColor,
          x,
          y,
          w,
          h,
          rotation: 0,
          zIndex: nextZIndex(p)
        };
        p.stickyNotes.push(note);
        if (typeof options.onStickyCreate === 'function') options.onStickyCreate(note);
        notifyChange('stickyNote', { item: note });
      }
    }

    function stopFlipInDrawMode(e) {
      if (activeTool === 'read') return;
      if (activeTool === 'select') {
        if (e.target && e.target.closest && e.target.closest('.jct-handle')) {
          e.stopPropagation();
          return;
        }
        const { nx, ny, rect } = toNormalized(e);
        const aspect = rect.width && rect.height ? rect.width / rect.height : 1;
        if (hitTest(currentPage(), nx, ny, { includeStrokes: false, aspect })) {
          e.stopPropagation();
        }
        return;
      }
      e.stopPropagation();
    }

    container.addEventListener('pointerdown', onPointerDown);
    container.addEventListener('mousedown', stopFlipInDrawMode);
    overlay.addEventListener('pointermove', onPointerMove);
    overlay.addEventListener('pointerup', onPointerUp);
    overlay.addEventListener('pointercancel', onPointerUp);
    container.addEventListener('pointermove', onPointerMove);
    container.addEventListener('pointerup', onPointerUp);
    container.addEventListener('pointercancel', onPointerUp);

    let resizeObserver = null;
    if (win && typeof win.ResizeObserver === 'function') {
      resizeObserver = new win.ResizeObserver(() => {
        syncCanvasSize();
        updateSelectionBox();
      });
      resizeObserver.observe(container);
    }

    syncCanvasSize();
    syncOverlayInteractivity();

    // ------------------------ Layering & Public API ------------------------

    function bringForward() {
      const found = selectedRef ? findObject(currentPage(), selectedRef) : null;
      if (!found) return false;
      found.item.zIndex = Math.min(1000, clamp(found.item.zIndex, 0, 1000, 10) + 1);
      notifyChange('bringForward', { type: selectedRef.type, item: found.item });
      return true;
    }

    function sendBackward() {
      const found = selectedRef ? findObject(currentPage(), selectedRef) : null;
      if (!found) return false;
      found.item.zIndex = Math.max(0, clamp(found.item.zIndex, 0, 1000, 10) - 1);
      notifyChange('sendBackward', { type: selectedRef.type, item: found.item });
      return true;
    }

    function bringToFront() {
      const p = currentPage();
      const found = selectedRef ? findObject(p, selectedRef) : null;
      if (!found) return false;
      found.item.zIndex = nextZIndex(p);
      notifyChange('bringToFront', { type: selectedRef.type, item: found.item });
      return true;
    }

    function sendToBack() {
      const p = currentPage();
      const found = selectedRef ? findObject(p, selectedRef) : null;
      if (!found) return false;
      let minZ = 10;
      for (const it of allLayerItems(p)) {
        if (Number.isFinite(Number(it.zIndex))) minZ = Math.min(minZ, Number(it.zIndex));
      }
      found.item.zIndex = Math.max(0, minZ - 1);
      notifyChange('sendToBack', { type: selectedRef.type, item: found.item });
      return true;
    }

    function deleteSelected() {
      const p = currentPage();
      const found = selectedRef ? findObject(p, selectedRef) : null;
      if (!found) return false;
      const [removed] = found.arr.splice(found.idx, 1);
      const ref = selectedRef;
      setSelected(null);
      notifyChange('delete', { type: ref.type, removed });
      return true;
    }

    return {
      overlay,
      canvas,
      setTool(tool) {
        activeTool = TOOLS[tool] ? tool : 'read';
        if (activeTool !== 'select') setSelected(null);
        syncOverlayInteractivity();
      },
      getTool() {
        return activeTool;
      },
      setOptions(next = {}) {
        if (next.color) color = next.color;
        if (next.width != null) strokeWidth = clamp(next.width, 0.4, 24, strokeWidth);
        if (next.opacity != null) opacity = clamp(next.opacity, 0.05, 1, opacity);
        if (next.smoothing != null) smoothing = clamp(next.smoothing, 0, 1, smoothing);
        if (STICKY_COLORS.includes(next.stickyColor)) stickyColor = next.stickyColor;
      },
      setPage(nextPage) {
        page = nextPage || { text: [], tables: [], stickyNotes: [], shapes: [], embeds: [], strokes: [] };
        setSelected(null);
        redrawPreview();
      },
      select(ref) {
        setSelected(ref);
      },
      getSelected() {
        if (!selectedRef) return null;
        const found = findObject(currentPage(), selectedRef);
        return found ? { type: selectedRef.type, id: selectedRef.id, item: found.item } : null;
      },
      clearSelection() {
        setSelected(null);
      },
      bringForward,
      sendBackward,
      bringToFront,
      sendToBack,
      deleteSelected,
      redraw() {
        redrawPreview();
        updateSelectionBox();
      },
      destroy() {
        container.removeEventListener('pointerdown', onPointerDown);
        container.removeEventListener('mousedown', stopFlipInDrawMode);
        overlay.removeEventListener('pointermove', onPointerMove);
        overlay.removeEventListener('pointerup', onPointerUp);
        overlay.removeEventListener('pointercancel', onPointerUp);
        container.removeEventListener('pointermove', onPointerMove);
        container.removeEventListener('pointerup', onPointerUp);
        container.removeEventListener('pointercancel', onPointerUp);
        if (resizeObserver) resizeObserver.disconnect();
        if (overlay.parentNode) overlay.parentNode.removeChild(overlay);
      }
    };
  }

  const api = {
    attachOverlay,
    hitTest,
    TOOLS,
    STICKY_COLORS
  };

  if (typeof window !== 'undefined') window.JournalCanvasTools = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})();
