/* ============================================================================
   Journal page renderer.

   Draws one journal page onto a 2D canvas at whatever pixel size the reader
   asks for. This is the piece that makes a journal look like paper rather than
   a screenshot of a form: background, grain, ruling, margin, header, footer,
   page number, ink strokes, decorations and text are painted in the same order
   a printed page would be made.

   It is a *painter*, not a reader. It has no window, no state and no timers, so
   the same call produces the reader's page, its thumbnail and a grid overview
   cell. Zoom does not redraw a bitmap — strokes are stored as points and laid
   out again at the new size, so a magnified page stays sharp.
   ========================================================================== */
(() => {
  'use strict';

  const Model = typeof window !== 'undefined' && window.JournalModel ? window.JournalModel : require('./model.js');

  const SERIF = '"Iowan Old Style", "Palatino Linotype", Palatino, Georgia, "Times New Roman", serif';
  const SANS = '-apple-system, "SF Pro Text", "Segoe UI", "Helvetica Neue", Arial, sans-serif';

  // --------------------------------- helpers ---------------------------------

  /** Deterministic noise. A page's texture must be identical every time it is
   *  drawn, or the same page would shimmer while it is being flipped. */
  function seeded(seedText) {
    let h = 2166136261;
    for (let i = 0; i < seedText.length; i += 1) {
      h ^= seedText.charCodeAt(i);
      h = Math.imul(h, 16777619);
    }
    let state = h >>> 0;
    return () => {
      state ^= state << 13;
      state ^= state >>> 17;
      state ^= state << 5;
      state >>>= 0;
      return state / 4294967296;
    };
  }

  function fontFor(style, sizePx) {
    const def = Model.TEXT_STYLES[style] || Model.TEXT_STYLES.body;
    const family = def.family === 'serif' ? SERIF : SANS;
    const stylePart = def.italic ? 'italic ' : '';
    return `${stylePart}${def.weight} ${sizePx.toFixed(1)}px ${family}`;
  }

  function wrap(ctx, text, maxWidth) {
    const lines = [];
    for (const paragraph of String(text).split(/\n+/)) {
      if (!paragraph) {
        lines.push('');
        continue;
      }
      const words = paragraph.split(/\s+/);
      let line = '';
      for (const word of words) {
        const candidate = line ? `${line} ${word}` : word;
        if (ctx.measureText(candidate).width <= maxWidth || !line) {
          line = candidate;
        } else {
          lines.push(line);
          line = word;
        }
      }
      if (line) lines.push(line);
    }
    return lines;
  }

  // --------------------------------- layout ----------------------------------

  /**
   * Lay a page's text blocks out in page pixels. Absolute blocks sit where they
   * were placed; flowing blocks fill the content box from the top, in order.
   * Returning the geometry (rather than only drawing it) is what lets the text
   * layer and the search highlighter agree with the pixels.
   */
  function layoutText(ctx, page, width, height) {
    const paper = page.paper;
    const scale = width / 420;
    const margin = Math.min(width * 0.42, Math.max(12, paper.margin * scale));
    const contentLeft = margin;
    const contentWidth = Math.max(24, width - margin * 2);
    const top = Math.max(16, height * 0.075);
    const bottom = height - Math.max(16, height * 0.075);

    const out = [];
    let flowY = top;

    for (const block of page.text) {
      const def = Model.TEXT_STYLES[block.style] || Model.TEXT_STYLES.body;
      const sizePx = Math.max(6, block.size * scale * (def.scale || 1));
      ctx.font = fontFor(block.style, sizePx);
      const blockWidth = Math.max(40, contentWidth * (block.width == null ? 1 : block.width));
      const x = block.x == null ? contentLeft : contentLeft + (contentWidth - blockWidth) * block.x;
      let y;
      if (block.y == null) {
        y = Math.max(flowY, top);
      } else {
        y = Math.min(bottom - sizePx, Math.max(top / 2, height * block.y));
      }
      const lines = wrap(ctx, block.text, blockWidth);
      const leading = sizePx * (def.leading || 1.4);
      const blockHeight = lines.length * leading;
      out.push({
        block,
        x,
        y,
        width: blockWidth,
        sizePx,
        leading,
        lines,
        align: block.align || 'left',
        height: blockHeight,
        baseline: y + sizePx * 0.82
      });
      flowY = y + blockHeight + leading * 0.45;
    }
    return { blocks: out, margin: contentLeft, contentTop: top, contentBottom: bottom, contentWidth };
  }

  // --------------------------------- painting --------------------------------

  function resolveTextureKey(page, options) {
    const p = page && page.paper;
    const candidates = [
      page && page.paperTexture,
      p && p.textureKey,
      p && p.paperTexture,
      options && options.textureKey,
      options && options.journal && options.journal.paperTexture,
      options && options.paperTexture
    ];
    for (const c of candidates) {
      if (!c) continue;
      if (typeof c === 'string') return c;
      if (typeof c === 'object') return c.pageTexture || c.key || c.id || c.name || null;
    }
    return null;
  }

  function paintPaper(ctx, page, width, height, options = {}) {
    const paper = page.paper || {};
    const textureKey = resolveTextureKey(page, options);
    let customPainted = false;
    if (textureKey && typeof window !== 'undefined' && window.PaperTextures && typeof window.PaperTextures.paint === 'function') {
      const strength = page.textureStrength != null ? page.textureStrength : (page.paper && page.paper.textureStrength != null ? page.paper.textureStrength : 100);
      const grain = page.grain != null ? page.grain : (page.paper && page.paper.grain != null ? page.paper.grain : true);
      try {
        if (window.PaperTextures.paint.length >= 5) {
          window.PaperTextures.paint(ctx, width, height, textureKey, strength, grain);
        } else {
          const cfg = (typeof window.PaperTextures.resolve === 'function') ? window.PaperTextures.resolve(textureKey) : null;
          if (cfg) window.PaperTextures.paint(ctx, width, height, cfg);
          else window.PaperTextures.paint(ctx, width, height, textureKey, strength, grain);
        }
        customPainted = true;
      } catch (_) { customPainted = false; }
      if (customPainted && page.tint) {
        ctx.save();
        ctx.globalAlpha = 0.18;
        ctx.fillStyle = page.tint;
        ctx.fillRect(0, 0, width, height);
        ctx.restore();
      }
    }
    if (!customPainted) {
      ctx.save();
      ctx.fillStyle = paper.background || '#ffffff';
      ctx.fillRect(0, 0, width, height);
      ctx.restore();
      if (typeof paintGrain === 'function') paintGrain(ctx, paper, width, height);
    }
  }

  function paintRuling(ctx, page, width, height) {
    const paper = page.paper;
    if (!paper.rule) return;
    // If an explicit textureId was painted, let the texture own the surface pattern.
    if (page && page.textureId) return;

    const left = width * 0.1;
    const right = width * 0.94;
    const top = height * 0.075;
    const bottom = height * 0.95;

    ctx.save();
    ctx.strokeStyle = paper.ruleColor || 'rgba(90,110,150,0.25)';
    ctx.fillStyle = paper.ruleColor || 'rgba(90,110,150,0.25)';
    ctx.lineWidth = Math.max(0.6, width / 900);

    if (paper.rule === 'lines') {
      const step = paper.ruleStep || height / 22;
      const marginX = paper.marginLine ? width * 0.16 : 0;
      for (let y = top + step; y < bottom; y += step) {
        ctx.beginPath();
        ctx.moveTo(left, y);
        ctx.lineTo(right, y);
        ctx.stroke();
      }
      if (marginX) {
        ctx.strokeStyle = 'rgba(180,80,80,0.35)';
        ctx.beginPath();
        ctx.moveTo(marginX, top * 0.6);
        ctx.lineTo(marginX, bottom);
        ctx.stroke();
      }
      ctx.restore();
      return;
    }

    if (paper.rule === 'grid') {
      const step = paper.ruleStep || height / 22;
      ctx.beginPath();
      for (let x = left; x <= right; x += step) { ctx.moveTo(x, top); ctx.lineTo(x, bottom); }
      for (let y = top; y <= bottom; y += step) { ctx.moveTo(left, y); ctx.lineTo(right, y); }
      ctx.stroke();
      ctx.restore();
      return;
    }

    if (paper.rule === 'dots') {
      const step = paper.ruleStep || height / 22;
      const r = Math.max(0.8, width / 700);
      for (let y = top + step; y < bottom; y += step) {
        for (let x = left; x <= right; x += step) {
          ctx.beginPath();
          ctx.arc(x, y, r, 0, Math.PI * 2);
          ctx.fill();
        }
      }
      ctx.restore();
      return;
    }

    if (paper.rule === 'columns') {
      const mid = (left + right) / 2;
      const step = paper.ruleStep || height / 22;
      for (let y = top + step; y < bottom; y += step) {
        ctx.beginPath();
        ctx.moveTo(left, y); ctx.lineTo(mid - width * 0.02, y);
        ctx.moveTo(mid + width * 0.02, y); ctx.lineTo(right, y);
        ctx.stroke();
      }
      ctx.beginPath();
      ctx.moveTo(mid, top);
      ctx.lineTo(mid, bottom);
      ctx.stroke();
      ctx.restore();
      return;
    }

    ctx.restore();
  }

  function paintText(ctx, page, layout, paper) {
    ctx.save();
    ctx.textBaseline = 'alphabetic';
    for (const line of layout.blocks) {
      ctx.font = fontFor(line.block.style, line.sizePx);
      ctx.fillStyle = paper.ink;
      const def = Model.TEXT_STYLES[line.block.style] || Model.TEXT_STYLES.body;
      if (def.tracking) ctx.letterSpacing = `${(line.sizePx * def.tracking).toFixed(2)}px`;
      let baseline = line.baseline;
      for (const text of line.lines) {
        let x = line.x;
        if (line.align === 'center') {
          x = line.x + (line.width - ctx.measureText(text).width) / 2;
        } else if (line.align === 'right') {
          x = line.x + line.width - ctx.measureText(text).width;
        }
        ctx.fillText(text, x, baseline);
        baseline += line.leading;
      }
      ctx.letterSpacing = '0px';
    }
    ctx.restore();
  }

  function strokePath(ctx, points, width, height) {
    const x = points[0][0] * width;
    const y = points[0][1] * height;
    ctx.beginPath();
    ctx.moveTo(x, y);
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

  /**
   * Ink. A pen is a thin hard line, a pencil is translucent and slightly wide, a
   * marker is wide and flat, a brush tapers with pressure expressed as point
   * spacing. All four are drawn from the same normalised point list.
   */
  function paintStrokes(ctx, page, width, height, scale = 1) {
    if (!page.strokes.length) return;
    ctx.save();
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    for (const stroke of page.strokes) {
      const base = Math.max(0.6, stroke.width * (width / 420) * 0.72);
      ctx.globalAlpha = stroke.opacity;
      ctx.strokeStyle = stroke.color;
      ctx.fillStyle = stroke.color;
      if (stroke.tool === 'pencil') {
        ctx.globalAlpha = stroke.opacity * 0.55;
        ctx.lineWidth = base * 1.35;
      } else if (stroke.tool === 'marker') {
        ctx.globalAlpha = stroke.opacity * 0.4;
        ctx.lineWidth = base * 4.2;
      } else if (stroke.tool === 'brush') {
        // A brush is a stack of decreasing widths: the cheapest taper that
        // still reads as pressure without a per-point simulation.
        for (let pass = 0; pass < 3; pass += 1) {
          ctx.globalAlpha = stroke.opacity * (0.5 - pass * 0.12);
          ctx.lineWidth = base * (2.6 - pass * 0.75);
          strokePath(ctx, stroke.points, width, height);
          ctx.stroke();
        }
        continue;
      } else {
        ctx.lineWidth = base;
      }
      strokePath(ctx, stroke.points, width, height);
      ctx.stroke();
    }
    ctx.restore();
  }

  function paintStickers(ctx, page, width, height) {
    for (const sticker of page.stickers) {
      const size = Math.max(8, sticker.size * width);
      const cx = sticker.x * width;
      const cy = sticker.y * height;
      ctx.save();
      ctx.translate(cx, cy);
      ctx.rotate((sticker.rotation * Math.PI) / 180);
      const ink = sticker.color || page.paper.ink;
      ctx.globalAlpha = 0.9;

      if (sticker.kind === 'stamp') {
        ctx.strokeStyle = ink;
        ctx.lineWidth = Math.max(1, width / 320);
        ctx.beginPath();
        ctx.arc(0, 0, size * 0.5, 0, Math.PI * 2);
        ctx.stroke();
        ctx.font = `700 ${(size * 0.24).toFixed(1)}px ${SANS}`;
        ctx.fillStyle = ink;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(String(sticker.text || 'NOTE').toUpperCase().slice(0, 12), 0, 0);
      } else if (sticker.kind === 'washitape') {
        ctx.fillStyle = sticker.color || 'rgba(214,190,140,0.72)';
        ctx.fillRect(-size * 0.9, -size * 0.16, size * 1.8, size * 0.32);
      } else if (sticker.kind === 'divider') {
        ctx.strokeStyle = ink;
        ctx.lineWidth = Math.max(0.8, width / 700);
        ctx.beginPath();
        ctx.moveTo(-size, 0);
        ctx.lineTo(size, 0);
        ctx.stroke();
      } else if (sticker.kind === 'sticker') {
        ctx.fillStyle = sticker.color || 'rgba(232,196,120,0.85)';
        ctx.beginPath();
        ctx.ellipse(0, 0, size * 0.42, size * 0.3, 0, 0, Math.PI * 2);
        ctx.fill();
        if (sticker.text) {
          ctx.fillStyle = page.paper.ink;
          ctx.font = `600 ${(size * 0.2).toFixed(1)}px ${SANS}`;
          ctx.textAlign = 'center';
          ctx.textBaseline = 'middle';
          ctx.fillText(sticker.text.slice(0, 10), 0, 0);
        }
      }
      ctx.restore();
    }
  }

  function paintFurniture(ctx, page, width, height, index) {
    const paper = page.paper;
    const scale = width / 420;
    const margin = Math.min(width * 0.42, Math.max(12, paper.margin * scale));
    ctx.save();
    ctx.fillStyle = paper.ink;
    ctx.globalAlpha = 0.62;
    ctx.font = `500 ${(8 * scale).toFixed(1)}px ${SANS}`;
    ctx.textBaseline = 'middle';

    if (page.decorations.header) {
      ctx.textAlign = 'left';
      ctx.letterSpacing = `${(1.1 * scale).toFixed(2)}px`;
      ctx.fillText(page.decorations.header.slice(0, 60), margin, height * 0.045);
    }
    if (page.decorations.footer) {
      ctx.textAlign = 'right';
      ctx.letterSpacing = '0px';
      ctx.fillText(page.decorations.footer.slice(0, 60), width - margin, height * 0.962);
    }
    if (page.decorations.pageNumbers) {
      ctx.textAlign = 'center';
      ctx.letterSpacing = '0px';
      ctx.fillText(String(index + 1), width / 2, height * 0.962);
    }
    if (page.decorations.corner) {
      ctx.textAlign = 'right';
      ctx.font = `700 ${(9 * scale).toFixed(1)}px ${SANS}`;
      ctx.globalAlpha = 0.4;
      ctx.fillText(page.decorations.corner, width - margin * 0.5, margin * 0.6);
    }
    ctx.restore();
  }

  /**
   * Paint a whole page.
   *
   * @param {CanvasRenderingContext2D} ctx
   * @param {object} options  { page, index, width, height, ink=true, text=true,
   *                            furniture=true, edge=true }
   * @returns {{ layout: object }} the geometry that was drawn
   */
  function draw(ctx, options = {}) {
    const width = Math.max(1, Math.round(options.width || 420));
    const height = Math.max(1, Math.round(options.height || 595));
    const page = Model.pageModel(options.page || {}, options.index || 0);

    paintPaper(ctx, page, width, height, options);
    paintRuling(ctx, page, width, height);

    const layout = layoutText(ctx, page, width, height);
    if (options.text !== false) paintText(ctx, page, layout, page.paper);
    paintStickers(ctx, page, width, height);
    if (options.ink !== false) paintStrokes(ctx, page, width, height);
    if (options.furniture !== false) paintFurniture(ctx, page, width, height, options.index || 0);

    // A faint inner shadow on the bound edge reads as paper curving into the
    // gutter. The flip engine draws the moving shadow; this is the resting one.
    if (options.edge !== false) {
      const edge = ctx.createLinearGradient(0, 0, Math.max(10, width * 0.07), 0);
      edge.addColorStop(0, 'rgba(0,0,0,0.1)');
      edge.addColorStop(1, 'rgba(0,0,0,0)');
      ctx.fillStyle = edge;
      ctx.fillRect(0, 0, Math.max(10, width * 0.07), height);
    }

    return { page, layout };
  }

  /** Page text as one searchable string, in the order it is drawn. */
  function pageText(page) {
    const model = Model.pageModel(page);
    const parts = [model.decorations.header, model.decorations.footer];
    for (const block of model.text) parts.push(block.text);
    return parts.filter(Boolean).join(' ').replace(/\s+/g, ' ').trim();
  }

  const API = { draw, layoutText, pageText, seeded, fontFor, SERIF, SANS };
  if (typeof window !== 'undefined') window.JournalPageRenderer = API;
  if (typeof module !== 'undefined' && module.exports) module.exports = API;
})();