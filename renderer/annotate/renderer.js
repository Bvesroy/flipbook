/**
 * renderer/annotate/renderer.js
 *
 * Canvas 2D rendering pipeline for the Flipbook CAP Drawing & Diagram Engine.
 *
 * Renders anti-aliased, hardware-accelerated freehand curves, geometric shapes,
 * arrows, intelligent connectors, text annotations, and interactive selection chrome.
 *
 * All coordinates are normalized [0.0, 1.0] relative to page dimensions.
 */
(() => {
  'use strict';

  const M = (typeof window !== 'undefined' && window.AnnotationModel) ||
    (typeof require === 'function' ? require('./model.js') : null);

  const DPR = Math.max(1, Math.min(3, (typeof window !== 'undefined' && window.devicePixelRatio) || 1));
  const ACCENT_COLOR = '#007aff';
  const HANDLE_RADIUS = 4.5;
  // Handle offsets are screen pixels, so they scale with the display density
  // and never with the page: the rotation stem is 26 CSS px up at any zoom.
  const ROTATE_HANDLE_OFFSET = 26 * DPR;

  // ---------------------------------------------------------------------------
  // 1. Arrow Head Helper
  // ---------------------------------------------------------------------------

  function drawArrowHead(ctx, tipX, tipY, angle, size = 12, fillCol = '#007aff') {
    const arrowAngle = Math.PI / 6; // 30 degrees
    const x1 = tipX - size * Math.cos(angle - arrowAngle);
    const y1 = tipY - size * Math.sin(angle - arrowAngle);
    const x2 = tipX - size * Math.cos(angle + arrowAngle);
    const y2 = tipY - size * Math.sin(angle + arrowAngle);

    ctx.save();
    ctx.fillStyle = fillCol;
    ctx.strokeStyle = fillCol;
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(tipX, tipY);
    ctx.lineTo(x1, y1);
    // Slight dent back
    ctx.lineTo(tipX - size * 0.7 * Math.cos(angle), tipY - size * 0.7 * Math.sin(angle));
    ctx.lineTo(x2, y2);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();
    ctx.restore();
  }

  // ---------------------------------------------------------------------------
  // 2. Annotation Renderers
  // ---------------------------------------------------------------------------

  function renderFreehand(ctx, a, W, H) {
    const d = a.data || {};
    const pts = d.points || [];
    if (pts.length < 2) return;

    const baseWidth = (a.strokeWidth || 2.5) * (W / 800);
    const tool = a.toolType || 'pen';
    const col = a.color || '#1c1c1e';

    ctx.save();
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';

    if (tool === 'highlighter') {
      ctx.globalCompositeOperation = 'multiply';
      ctx.globalAlpha = a.opacity || 0.35;
      ctx.strokeStyle = col;
      ctx.lineWidth = Math.max(10, baseWidth * 2.5);
    } else if (tool === 'pencil') {
      ctx.globalAlpha = (a.opacity || 0.75) * 0.85;
      ctx.strokeStyle = col;
      ctx.lineWidth = Math.max(1, baseWidth * 0.75);
    } else if (tool === 'marker') {
      ctx.globalAlpha = a.opacity || 0.7;
      ctx.strokeStyle = col;
      ctx.lineWidth = Math.max(4, baseWidth * 1.8);
    } else {
      // Pen / Fineliner
      ctx.globalAlpha = a.opacity != null ? a.opacity : 1.0;
      ctx.strokeStyle = col;
      ctx.lineWidth = Math.max(1, baseWidth);
    }

    if (a.dashArray && a.dashArray.length) ctx.setLineDash(a.dashArray.map((n) => n * (W / 800)));

    // Pressure-sensitive tools get one pass per segment so the width follows
    // the pen. Uniform tools keep the cheaper single path.
    const variableWidth = tool !== 'highlighter' && tool !== 'fineliner' && pts.some((p) => p && p[2] != null);
    if (variableWidth) {
      const base = ctx.lineWidth;
      for (let i = 1; i < pts.length; i++) {
        const p0 = pts[i - 1];
        const p1 = pts[i];
        const pressure = p1[2] != null ? p1[2] : 0.5;
        const factor = tool === 'pencil' ? 0.75 + pressure * 0.5 : 0.55 + pressure * 0.95;
        ctx.lineWidth = Math.max(0.6, base * factor);
        ctx.beginPath();
        ctx.moveTo(p0[0] * W, p0[1] * H);
        ctx.lineTo(p1[0] * W, p1[1] * H);
        ctx.stroke();
      }
      ctx.restore();
      return;
    }

    // Midpoint quadratic smoothing: each sample becomes a control point, so the
    // curve passes smoothly through the midpoints with no corner artefacts.
    ctx.beginPath();
    ctx.moveTo(pts[0][0] * W, pts[0][1] * H);

    for (let i = 1; i < pts.length - 1; i++) {
      const xc = ((pts[i][0] + pts[i + 1][0]) / 2) * W;
      const yc = ((pts[i][1] + pts[i + 1][1]) / 2) * H;
      ctx.quadraticCurveTo(pts[i][0] * W, pts[i][1] * H, xc, yc);
    }

    if (pts.length > 1) {
      const last = pts[pts.length - 1];
      ctx.lineTo(last[0] * W, last[1] * H);
    }

    ctx.stroke();
    ctx.restore();
  }

  function renderArrow(ctx, a, W, H) {
    const d = a.data || {};
    const start = d.arrowStart || { x: a.x, y: a.y };
    const end = d.arrowEnd || { x: a.x + a.width, y: a.y + a.height };
    const kind = d.arrowKind || 'straight';
    const col = a.color || '#007aff';
    const strokeW = Math.max(1.5, (a.strokeWidth || 2.5) * (W / 800));
    const headSize = Math.max(6, d.headSize ? d.headSize * (W / 800) : strokeW * 4);

    ctx.save();
    ctx.strokeStyle = col;
    ctx.lineWidth = strokeW;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.globalAlpha = a.opacity != null ? a.opacity : 1.0;

    if (kind === 'dashed' || a.dashArray?.length) {
      ctx.setLineDash(a.dashArray?.length ? a.dashArray : [6, 4]);
    }

    const x0 = start.x * W, y0 = start.y * H;
    const x1 = end.x * W, y1 = end.y * H;

    if (kind === 'curved' && d.controlPoint) {
      const cx = d.controlPoint.x * W;
      const cy = d.controlPoint.y * H;
      ctx.beginPath();
      ctx.moveTo(x0, y0);
      ctx.quadraticCurveTo(cx, cy, x1, y1);
      ctx.stroke();

      // Tangent angle at end (t = 1)
      const endAngle = Math.atan2(y1 - cy, x1 - cx);
      drawArrowHead(ctx, x1, y1, endAngle, headSize, col);

      if (d.doubleHeaded) {
        const startAngle = Math.atan2(y0 - cy, x0 - cx);
        drawArrowHead(ctx, x0, y0, startAngle, headSize, col);
      }
    } else if (kind === 'elbow') {
      const midX = (x0 + x1) / 2;
      ctx.beginPath();
      ctx.moveTo(x0, y0);
      ctx.lineTo(midX, y0);
      ctx.lineTo(midX, y1);
      ctx.lineTo(x1, y1);
      ctx.stroke();

      const endAngle = Math.atan2(0, x1 - midX);
      drawArrowHead(ctx, x1, y1, endAngle, headSize, col);

      if (d.doubleHeaded) {
        const startAngle = Math.atan2(0, x0 - midX);
        drawArrowHead(ctx, x0, y0, startAngle, headSize, col);
      }
    } else {
      // Straight / Dashed / Double
      ctx.beginPath();
      ctx.moveTo(x0, y0);
      ctx.lineTo(x1, y1);
      ctx.stroke();

      const angle = Math.atan2(y1 - y0, x1 - x0);
      drawArrowHead(ctx, x1, y1, angle, headSize, col);

      if (kind === 'double' || d.doubleHeaded) {
        drawArrowHead(ctx, x0, y0, angle + Math.PI, headSize, col);
      }
    }

    ctx.restore();
  }

  function renderConnector(ctx, a, W, H, shapesById) {
    const resolved = M.resolveConnectorEndpoints(a, shapesById);
    if (!resolved) return;
    const { start, end } = resolved;
    const col = a.color || '#007aff';
    const strokeW = Math.max(1.5, (a.strokeWidth || 2.0) * (W / 800));
    const headSize = Math.max(6, a.data?.headSize ? a.data.headSize * (W / 800) : strokeW * 3.5);

    ctx.save();
    ctx.strokeStyle = col;
    ctx.lineWidth = strokeW;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.globalAlpha = a.opacity != null ? a.opacity : 1.0;

    const x0 = start.x * W, y0 = start.y * H;
    const x1 = end.x * W, y1 = end.y * H;

    ctx.beginPath();
    ctx.moveTo(x0, y0);
    ctx.lineTo(x1, y1);
    ctx.stroke();

    const angle = Math.atan2(y1 - y0, x1 - x0);
    drawArrowHead(ctx, x1, y1, angle, headSize, col);
    ctx.restore();
  }

  function renderShape(ctx, a, W, H) {
    const d = a.data || {};
    const kind = d.shapeKind || 'rectangle';
    const col = a.color || '#007aff';
    const fillCol = a.fillColor || 'transparent';
    const strokeW = Math.max(1, (a.strokeWidth || 2.0) * (W / 800));

    const x = a.x * W;
    const y = a.y * H;
    const w = a.width * W;
    const h = a.height * H;

    ctx.save();
    ctx.globalAlpha = a.opacity != null ? a.opacity : 1.0;
    ctx.strokeStyle = col;
    ctx.fillStyle = fillCol;
    ctx.lineWidth = strokeW;
    ctx.lineCap = a.strokeCap || 'round';
    ctx.lineJoin = a.strokeJoin || 'round';

    if (a.dashArray?.length) ctx.setLineDash(a.dashArray);

    // Apply rotation around shape center
    if (a.rotation) {
      const cx = x + w / 2;
      const cy = y + h / 2;
      ctx.translate(cx, cy);
      ctx.rotate((a.rotation * Math.PI) / 180);
      ctx.translate(-cx, -cy);
    }

    const hasFill = fillCol && fillCol !== 'transparent';

    switch (kind) {
      case 'circle': {
        const radius = Math.min(w, h) / 2;
        const cx = x + radius;
        const cy = y + radius;
        ctx.beginPath();
        ctx.arc(cx, cy, Math.max(1, radius), 0, Math.PI * 2);
        if (hasFill) ctx.fill();
        ctx.stroke();
        break;
      }

      case 'ellipse': {
        const rx = w / 2;
        const ry = h / 2;
        const cx = x + rx;
        const cy = y + ry;
        ctx.beginPath();
        ctx.ellipse(cx, cy, Math.max(1, rx), Math.max(1, ry), 0, 0, Math.PI * 2);
        if (hasFill) ctx.fill();
        ctx.stroke();
        break;
      }

      case 'rounded_rect': {
        const radius = Math.min(16 * (W / 800), Math.min(w, h) / 4);
        ctx.beginPath();
        if (typeof ctx.roundRect === 'function') {
          ctx.roundRect(x, y, w, h, radius);
        } else {
          ctx.rect(x, y, w, h);
        }
        if (hasFill) ctx.fill();
        ctx.stroke();
        break;
      }

      case 'line': {
        const s = d.lineStart || { x: a.x, y: a.y };
        const e = d.lineEnd || { x: a.x + a.width, y: a.y + a.height };
        ctx.beginPath();
        ctx.moveTo(s.x * W, s.y * H);
        ctx.lineTo(e.x * W, e.y * H);
        ctx.stroke();
        break;
      }

      case 'polygon': {
        const sides = d.polygonSides || 3; // triangle by default
        const cx = x + w / 2;
        const cy = y + h / 2;
        const rx = w / 2;
        const ry = h / 2;
        ctx.beginPath();
        for (let i = 0; i < sides; i++) {
          const theta = -Math.PI / 2 + (i * 2 * Math.PI) / sides;
          const px = cx + rx * Math.cos(theta);
          const py = cy + ry * Math.sin(theta);
          if (i === 0) ctx.moveTo(px, py);
          else ctx.lineTo(px, py);
        }
        ctx.closePath();
        if (hasFill) ctx.fill();
        ctx.stroke();
        break;
      }

      case 'square':
      case 'rectangle':
      default: {
        if (hasFill) ctx.fillRect(x, y, w, h);
        ctx.strokeRect(x, y, w, h);
        break;
      }
    }

    ctx.restore();
  }

  // ---------------------------------------------------------------------------
  // 6b. Handwriting text (Feature 1)
  // ---------------------------------------------------------------------------

  /**
   * CSS font stack for a handwriting object. The catalogue's registered family
   * (`FB Hand <slug>`) is the one the FontFace API actually loaded; the human
   * family name is kept as a second choice, and `cursive` is the floor so a
   * missing font can never fall back to a UI sans-serif.
   */
  function hwFontStack(d) {
    const data = d || {};
    const HF = (typeof window !== 'undefined' && window.HandwritingFonts) || null;
    const stack = [];
    if (data.fontSlug) stack.push(`"${HF ? HF.cssFamily(data.fontSlug) : 'FB Hand ' + data.fontSlug}"`);
    if (data.fontFamily) stack.push(`"${data.fontFamily}"`);
    stack.push('cursive');
    return stack.join(', ');
  }

  /**
   * Lay a handwriting object out for a WxH surface.
   * Returns pure geometry, so the DOM projection and the canvas/export
   * renderer agree line for line and cannot drift apart.
   */
  function hwLayout(ctx, a, W, H, options = {}) {
    const d = a.data || {};
    const scale = M.hwScaleForPixels(H);
    const fontSizePx = Math.max(1, M.hwFontPixels(d.fontSize, H));
    const letterSpacingPx = (Number(d.letterSpacing) || 0) * scale;
    const lineHeight = fontSizePx * (Number(d.lineSpacing) || 1.32);
    const boxW = Math.max(1, a.width * W);
    const boxH = Math.max(1, a.height * H);
    const boxX = a.x * W;
    const boxY = a.y * H;

    const weight = Number(d.weight) || 400;
    const fontSpec = `${weight} ${fontSizePx}px ${hwFontStack(d)}`;

    let measure;
    const canMeasure = ctx && typeof ctx.measureText === 'function';
    if (canMeasure) {
      ctx.save();
      ctx.font = fontSpec;
      if ('letterSpacing' in ctx) ctx.letterSpacing = `${letterSpacingPx}px`;
      measure = (t) => ctx.measureText(t).width;
    } else {
      measure = M.hwApproxMeasure(fontSizePx, letterSpacingPx);
    }

    const lines = M.hwWrapText(d.text, boxW, measure);

    if (canMeasure) ctx.restore();

    return {
      fontSpec,
      fontFamilyStack: hwFontStack(d),
      fontSizePx,
      letterSpacingPx,
      lineHeight,
      lines,
      boxX,
      boxY,
      boxW,
      boxH,
      scale,
      weight,
      // Baseline of line 0, matching the DOM projection's line boxes.
      firstBaseline: boxY + lineHeight * 0.5 + fontSizePx * 0.34,
      align: d.align || 'left',
      mode: d.mode === 'exact' ? 'exact' : 'natural',
      variation: d.variation == null ? 1 : d.variation,
      seed: Number(d.seed) || 0,
      inkTexture: Boolean(d.inkTexture),
      lineMeasure: measure
    };
  }

  /** Left offset of a laid-out line for the object's alignment. */
  function hwLineOffset(layout, lineText) {
    if (layout.align === 'center' || layout.align === 'right') {
      const width = layout.lineMeasure(lineText);
      const slack = Math.max(0, layout.boxW - width);
      return layout.align === 'center' ? slack / 2 : slack;
    }
    return 0;
  }

  /**
   * Draw a handwriting object onto a canvas.
   *
   * `exact` mode is plain typesetting. `natural` mode adds per-character and
   * per-line jitter computed from the object's stored seed, so the same object
   * paints identically on every render, at every zoom, and in the export.
   */
  function renderHandwriting(ctx, a, W, H) {
    const d = a.data || {};
    if (!String(d.text || '').trim()) return;

    const layout = hwLayout(ctx, a, W, H);
    if (!layout.lines.length) return;

    const opacity = a.opacity == null ? 1 : a.opacity;
    const cx = (a.x + a.width / 2) * W;
    const cy = (a.y + a.height / 2) * H;

    ctx.save();
    ctx.globalAlpha = opacity;
    ctx.fillStyle = a.color || '#1f2a44';
    // The text box is a frame: overflow is clipped, in the canvas and in the
    // DOM projection alike, so resizing behaves the same in both.
    ctx.beginPath();
    ctx.rect(layout.boxX, layout.boxY, layout.boxW, layout.boxH);
    ctx.clip();

    ctx.translate(cx, cy);
    ctx.rotate(((a.rotation || 0) * Math.PI) / 180);
    ctx.translate(-cx, -cy);

    ctx.font = layout.fontSpec;
    ctx.textBaseline = 'alphabetic';
    // Exact mode lets the canvas apply tracking. Natural mode positions every
    // glyph itself and therefore must not have the canvas apply it twice.
    if ('letterSpacing' in ctx) {
      ctx.letterSpacing = layout.mode === 'exact' ? `${layout.letterSpacingPx}px` : '0px';
    }

    for (let li = 0; li < layout.lines.length; li++) {
      const line = layout.lines[li];
      if (!line) continue;
      const lineVar = M.hwLineVariation(layout.seed, li, layout.variation);
      const baseY = layout.firstBaseline + li * layout.lineHeight + lineVar.dy * layout.fontSizePx;
      const startX = layout.boxX + hwLineOffset(layout, line);

      if (layout.mode === 'exact') {
        if (!lineVar.rotateDeg) {
          ctx.fillText(line, startX, baseY);
        } else {
          ctx.save();
          ctx.translate(startX, baseY);
          ctx.rotate((lineVar.rotateDeg * Math.PI) / 180);
          ctx.fillText(line, 0, 0);
          ctx.restore();
        }
        continue;
      }

      // Natural mode: one transform per glyph, seeded from the object.
      let penX = startX;
      for (let ci = 0; ci < line.length; ci++) {
        const ch = line[ci];
        const v = M.hwVariation(layout.seed, ci, li, layout.variation);
        const gx = penX + v.dx * layout.fontSizePx;
        const gy = baseY + v.dy * layout.fontSizePx;

        ctx.save();
        if (layout.inkTexture) {
          // Ink is never perfectly even: deterministic 78–100% coverage.
          const ink = M.hwUnit(layout.seed, (li * 100003 + ci) * 5 + 17);
          ctx.globalAlpha = opacity * (0.78 + Math.abs(ink) * 0.22);
        }
        ctx.translate(gx, gy);
        if (v.rotateDeg) ctx.rotate((v.rotateDeg * Math.PI) / 180);
        if (v.scale !== 1) ctx.scale(v.scale, v.scale);
        ctx.fillText(ch, 0, 0);
        ctx.restore();

        penX += layout.lineMeasure(ch);
      }
    }

    ctx.restore();
  }

  function renderText(ctx, a, W, H) {
    const d = a.data || {};
    const text = d.text || '';
    if (!text) return;

    const fontSizePx = Math.max(11, (d.fontSize || 16) * (W / 800));
    const col = a.color || '#1c1c1e';
    const x = a.x * W;
    const y = a.y * H;

    ctx.save();
    ctx.globalAlpha = a.opacity != null ? a.opacity : 1.0;
    ctx.font = `${d.fontWeight || 'normal'} ${fontSizePx}px -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif`;
    ctx.fillStyle = col;
    ctx.textBaseline = 'top';

    const lines = text.split('\n');
    const lineHeight = fontSizePx * 1.35;
    for (let i = 0; i < lines.length; i++) {
      ctx.fillText(lines[i], x, y + i * lineHeight);
    }
    ctx.restore();
  }

  function renderLegacyHighlight(ctx, a, W, H) {
    const d = a.data || {};
    const col = a.color || d.color || '#ffd60a';
    ctx.save();
    for (const r of d.rects || []) {
      ctx.fillStyle = col;
      ctx.globalAlpha = 0.35;
      ctx.fillRect(r.x * W, r.y * H, r.w * W, r.h * H);
    }
    ctx.restore();
  }

  function renderLegacyUnderline(ctx, a, W, H) {
    const d = a.data || {};
    const col = a.color || d.color || '#ffd60a';
    const strokeW = Math.max(2, W * 0.005);
    ctx.save();
    ctx.strokeStyle = col;
    ctx.lineWidth = strokeW;
    ctx.lineCap = 'round';
    for (const r of d.rects || []) {
      ctx.beginPath();
      const y = (r.y + r.h) * H;
      ctx.moveTo(r.x * W, y);
      ctx.lineTo((r.x + r.w) * W, y);
      ctx.stroke();
    }
    ctx.restore();
  }

  // ---------------------------------------------------------------------------
  // 3. Selection Bounding Box & Transform Handles
  // ---------------------------------------------------------------------------

  function renderSelectionChrome(ctx, selectedAnnotations, W, H, groupBox) {
    if (!selectedAnnotations || selectedAnnotations.length === 0) return;

    ctx.save();

    for (const a of selectedAnnotations) {
      const x = a.x * W;
      const y = a.y * H;
      const w = a.width * W;
      const h = a.height * H;

      ctx.save();
      if (a.rotation) {
        const cx = x + w / 2;
        const cy = y + h / 2;
        ctx.translate(cx, cy);
        ctx.rotate((a.rotation * Math.PI) / 180);
        ctx.translate(-cx, -cy);
      }

      // Bounding box outline
      ctx.strokeStyle = ACCENT_COLOR;
      ctx.lineWidth = 1.5;
      ctx.setLineDash([4, 3]);
      ctx.strokeRect(x - 2, y - 2, w + 4, h + 4);
      ctx.setLineDash([]);

      // Curved arrow control point handle
      if (a.type === 'arrow' && a.data?.arrowKind === 'curved' && a.data.controlPoint) {
        const cpx = a.data.controlPoint.x * W;
        const cpy = a.data.controlPoint.y * H;
        ctx.strokeStyle = '#ff9500';
        ctx.fillStyle = '#ffffff';
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.arc(cpx, cpy, HANDLE_RADIUS + 1, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();
      }

      // Lock badge
      if (a.locked) {
        ctx.fillStyle = '#ff3b30';
        ctx.font = 'bold 11px -apple-system, sans-serif';
        ctx.fillText('Locked', x, y - 8);
      }

      ctx.restore();
    }

    // One box for the whole selection: dragging a handle scales everything
    // inside it, so the selection is framed once, not once per object.
    if (groupBox && selectedAnnotations.length > 1) {
      const gx = groupBox.x * W;
      const gy = groupBox.y * H;
      const gw = groupBox.width * W;
      const gh = groupBox.height * H;
      ctx.strokeStyle = ACCENT_COLOR;
      ctx.lineWidth = 1.5;
      ctx.setLineDash([6, 4]);
      ctx.strokeRect(gx, gy, gw, gh);
      ctx.setLineDash([]);
      drawHandles(ctx, gx, gy, gw, gh, true);
    } else if (selectedAnnotations.length === 1 && !selectedAnnotations[0].locked) {
      const a = selectedAnnotations[0];
      const x = a.x * W;
      const y = a.y * H;
      const w = a.width * W;
      const h = a.height * H;
      ctx.save();
      if (a.rotation) {
        const cx = x + w / 2;
        const cy = y + h / 2;
        ctx.translate(cx, cy);
        ctx.rotate((a.rotation * Math.PI) / 180);
        ctx.translate(-cx, -cy);
      }
      drawHandles(ctx, x, y, w, h, true);
      ctx.restore();

      // Arrow and connector ends get their own grab points, drawn outside the
      // rotation frame because their geometry is not painted rotated.
      if (a.type === 'arrow' || a.type === 'connector') {
        for (const [key, tone] of [['arrowStart', '#34c759'], ['arrowEnd', '#007aff']]) {
          const p = a.data && a.data[key];
          if (!p) continue;
          ctx.beginPath();
          ctx.fillStyle = '#ffffff';
          ctx.strokeStyle = tone;
          ctx.lineWidth = 2;
          ctx.arc(p.x * W, p.y * H, HANDLE_RADIUS + 1, 0, Math.PI * 2);
          ctx.fill();
          ctx.stroke();
        }
      }
    }

    ctx.restore();
  }

  /** Eight resize dots plus the rotation stem, in canvas pixels. */
  function drawHandles(ctx, x, y, w, h, withRotation) {
    const handles = [
      { x: x - 2, y: y - 2 },
      { x: x + w / 2, y: y - 2 },
      { x: x + w + 2, y: y - 2 },
      { x: x + w + 2, y: y + h / 2 },
      { x: x + w + 2, y: y + h + 2 },
      { x: x + w / 2, y: y + h + 2 },
      { x: x - 2, y: y + h + 2 },
      { x: x - 2, y: y + h / 2 }
    ];

    for (const hnd of handles) {
      ctx.fillStyle = '#ffffff';
      ctx.strokeStyle = ACCENT_COLOR;
      ctx.lineWidth = 1.8;
      ctx.beginPath();
      ctx.arc(hnd.x, hnd.y, HANDLE_RADIUS, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
    }

    if (!withRotation) return;
    const rotX = x + w / 2;
    const rotY = y - ROTATE_HANDLE_OFFSET;
    ctx.strokeStyle = ACCENT_COLOR;
    ctx.lineWidth = 1.2;
    ctx.beginPath();
    ctx.moveTo(rotX, y - 2);
    ctx.lineTo(rotX, rotY);
    ctx.stroke();

    ctx.fillStyle = ACCENT_COLOR;
    ctx.beginPath();
    ctx.arc(rotX, rotY, HANDLE_RADIUS - 0.5, 0, Math.PI * 2);
    ctx.fill();
  }

  // ---------------------------------------------------------------------------
  // 4. Anchor Highlights (During Connector Drag)
  // ---------------------------------------------------------------------------

  function renderShapeAnchors(ctx, shapes, activePoint, W, H) {
    if (!shapes || shapes.length === 0) return;
    ctx.save();

    for (const s of shapes) {
      const anchors = M.getShapeAnchors(s);
      if (!anchors) continue;

      for (const [, pt] of Object.entries(anchors)) {
        const px = pt.x * W;
        const py = pt.y * H;
        const isNear = activePoint && M.pointDist(activePoint.x, activePoint.y, pt.x, pt.y) <= 0.04;

        ctx.fillStyle = isNear ? '#34c759' : '#007aff';
        ctx.strokeStyle = '#ffffff';
        ctx.lineWidth = 1.5;
        ctx.beginPath();
        ctx.arc(px, py, isNear ? 6 : 4, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();
      }
    }
    ctx.restore();
  }

  // ---------------------------------------------------------------------------
  // 5. Marquee Selection Box
  // ---------------------------------------------------------------------------

  function renderMarquee(ctx, x0, y0, x1, y1, W, H) {
    const rx = Math.min(x0, x1) * W;
    const ry = Math.min(y0, y1) * H;
    const rw = Math.abs(x1 - x0) * W;
    const rh = Math.abs(y1 - y0) * H;

    ctx.save();
    ctx.fillStyle = 'rgba(0, 122, 255, 0.08)';
    ctx.fillRect(rx, ry, rw, rh);
    ctx.strokeStyle = ACCENT_COLOR;
    ctx.lineWidth = 1;
    ctx.setLineDash([4, 3]);
    ctx.strokeRect(rx, ry, rw, rh);
    ctx.restore();
  }

  // ---------------------------------------------------------------------------
  // 6. Main Page Renderer
  // ---------------------------------------------------------------------------

  /**
   * Draws all committed annotations on canvas overlay.
   */
  function renderPageAnnotations(canvas, annotations, options = {}) {
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    const W = canvas.width;
    const H = canvas.height;

    ctx.clearRect(0, 0, W, H);

    const shapesById = new Map();
    for (const a of annotations) {
      if (a.type === 'shape') shapesById.set(a.id, a);
    }

    // The engine already sorted the list into paint order; re-sorting here
    // would undo its layer banding.
    const sorted = annotations;

    for (const a of sorted) {
      if (!a || a.visible === false || a.hidden === true) continue;
      switch (a.type) {
        case 'freehand':
          renderFreehand(ctx, a, W, H);
          break;
        case 'arrow':
          renderArrow(ctx, a, W, H);
          break;
        case 'connector':
          renderConnector(ctx, a, W, H, shapesById);
          break;
        case 'shape':
          renderShape(ctx, a, W, H);
          break;
        case 'text':
          renderText(ctx, a, W, H);
          break;
        case 'highlight':
          renderLegacyHighlight(ctx, a, W, H);
          break;
        case 'underline':
          renderLegacyUnderline(ctx, a, W, H);
          break;
        case 'sticky':
          // Rendered as DOM elements
          break;
        case 'handwriting':
          renderHandwriting(ctx, a, W, H);
          break;
      }
    }

    // Selected items chrome
    if (options.selected && options.selected.length > 0) {
      renderSelectionChrome(ctx, options.selected, W, H, options.groupBox || null);
    }

    // Marquee box
    if (options.marquee) {
      renderMarquee(ctx, options.marquee.x0, options.marquee.y0, options.marquee.x1, options.marquee.y1, W, H);
    }

    // Connector anchor hints
    if (options.showAnchors && options.allShapes) {
      renderShapeAnchors(ctx, options.allShapes, options.activePoint, W, H);
    }
  }

  // ---------------------------------------------------------------------------
  // 7. Exports
  // ---------------------------------------------------------------------------

  const api = {
    DPR,
    renderPageAnnotations,
    renderHandwriting,
    hwLayout,
    hwFontStack,
    hwLineOffset,
    renderFreehand,
    renderArrow,
    renderConnector,
    renderShape,
    renderText,
    renderSelectionChrome,
    renderMarquee,
    renderShapeAnchors
  };

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  }
  if (typeof window !== 'undefined') {
    window.AnnotationRenderer = api;
  }
})();
