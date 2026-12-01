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
  const SB = () => (typeof window !== 'undefined' && window.JournalScrapbook ? window.JournalScrapbook : (typeof require === 'function' ? require('./scrapbook.js') : null));

  const SERIF = '"Iowan Old Style", "Palatino Linotype", Palatino, Georgia, "Times New Roman", serif';
  const DECORATIVE_KINDS = new Set(['postage', 'polaroid', 'photoborder', 'paperclip', 'bookmark', 'label', 'arrow', 'illustration', 'botanical', 'star', 'geometric', 'handwritten', 'custom']);
  const SANS = '-apple-system, "SF Pro Text", "Segoe UI", "Helvetica Neue", Arial, sans-serif';
  const MONO = '"SF Mono", "JetBrains Mono", "Fira Code", Menlo, Monaco, Consolas, monospace';

  const FONT_FAMILIES = Object.freeze({
    serif: SERIF,
    sans: SANS,
    mono: MONO,
    'handwriting-caveat': '"Caveat", "Bradley Hand", "Segoe Print", cursive',
    'handwriting-kalam': '"Kalam", "Marker Felt", "Comic Sans MS", cursive',
    'handwriting-patrick': '"Patrick Hand", "Chalkboard SE", "Segoe Print", cursive',
    'handwriting-architect': '"Architects Daughter", "Noteworthy", "Bradley Hand", cursive'
  });

  const PAPER_FALLBACKS = Object.freeze({
    parchment: { background: '#f5ebd6', ink: '#2c2218', accent: '#8c6239', rule: null, ruleTone: 0, grain: 0.58 },
    vintage: { background: '#efe3c8', ink: '#2b2117', accent: '#7c5836', rule: 'lines', ruleTone: 0.3, grain: 0.65 },
    blueprint: { background: '#0e2a47', ink: '#e6f2ff', accent: '#6ec1ff', rule: 'blueprint', ruleTone: 0.32, grain: 0.16 },
    scientific: { background: '#f8fafc', ink: '#1a2330', accent: '#3b6ea5', rule: 'scientific', ruleTone: 0.26, grain: 0.08 }
  });

  const CALLOUT_TONES = Object.freeze({
    note: { label: 'NOTE', border: '#3b82f6', bg: 'rgba(59, 130, 246, 0.09)', badge: '#2563eb' },
    tip: { label: 'TIP', border: '#10b981', bg: 'rgba(16, 185, 129, 0.09)', badge: '#059669' },
    warn: { label: 'WARN', border: '#f59e0b', bg: 'rgba(245, 158, 11, 0.11)', badge: '#d97706' },
    important: { label: 'IMPORTANT', border: '#a855f7', bg: 'rgba(168, 85, 247, 0.09)', badge: '#7e22ce' }
  });

  const STYLE_FALLBACKS = Object.freeze({
    h1: { scale: 1.9, weight: '700', family: 'serif', leading: 1.18, italic: false, tracking: -0.01 },
    h2: { scale: 1.48, weight: '600', family: 'serif', leading: 1.24, italic: false, tracking: -0.005 },
    h3: { scale: 1.22, weight: '600', family: 'serif', leading: 1.3, italic: false, tracking: 0 },
    callout: { scale: 0.96, weight: '400', family: 'sans', leading: 1.5, italic: false, tracking: 0 },
    code: { scale: 0.88, weight: '400', family: 'mono', leading: 1.45, italic: false, tracking: 0 },
    math: { scale: 1.04, weight: '400', family: 'serif', leading: 1.45, italic: true, tracking: 0.01 },
    chem: { scale: 0.98, weight: '500', family: 'sans', leading: 1.45, italic: false, tracking: 0.01 },
    diagram: { scale: 0.88, weight: '400', family: 'mono', leading: 1.4, italic: false, tracking: 0 },
    ai_note: { scale: 0.94, weight: '400', family: 'sans', leading: 1.48, italic: false, tracking: 0 },
    handwriting: { scale: 1.08, weight: '400', family: 'handwriting-caveat', leading: 1.5, italic: false, tracking: 0 }
  });

  // --------------------------------- helpers ---------------------------------

  const clampNum = (v, min, max, fallback) => {
    const n = Number(v);
    if (!Number.isFinite(n)) return fallback;
    return Math.min(max, Math.max(min, n));
  };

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

  function resolveStyleDef(style) {
    return (Model.TEXT_STYLES && Model.TEXT_STYLES[style]) || STYLE_FALLBACKS[style] || Model.TEXT_STYLES.body;
  }

  function resolveFontFamilyKey(raw) {
    if (!raw) return null;
    const key = String(raw).trim();
    if (FONT_FAMILIES[key]) return key;
    const low = key.toLowerCase();
    if (low.includes('caveat')) return 'handwriting-caveat';
    if (low.includes('kalam')) return 'handwriting-kalam';
    if (low.includes('patrick')) return 'handwriting-patrick';
    if (low.includes('architect')) return 'handwriting-architect';
    return null;
  }

  function fontFor(style, sizePx, fontFamily = null) {
    const def = resolveStyleDef(style);
    const resolved = resolveFontFamilyKey(fontFamily);
    const familyKey = resolved || def.family;
    const family = FONT_FAMILIES[familyKey] || (familyKey === 'serif' ? SERIF : SANS);
    const stylePart = def.italic ? 'italic ' : '';
    return `${stylePart}${def.weight} ${sizePx.toFixed(1)}px ${family}`;
  }

  function wrap(ctx, text, maxWidth) {
    const lines = [];
    for (const paragraph of String(text).split(/\n/)) {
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

  function roundRectPath(ctx, x, y, w, h, r) {
    const radius = Math.max(0, Math.min(r, w / 2, h / 2));
    ctx.beginPath();
    ctx.moveTo(x + radius, y);
    ctx.lineTo(x + w - radius, y);
    ctx.quadraticCurveTo(x + w, y, x + w, y + radius);
    ctx.lineTo(x + w, y + h - radius);
    ctx.quadraticCurveTo(x + w, y + h, x + w - radius, y + h);
    ctx.lineTo(x + radius, y + h);
    ctx.quadraticCurveTo(x, y + h, x, y + h - radius);
    ctx.lineTo(x, y + radius);
    ctx.quadraticCurveTo(x, y, x + radius, y);
    ctx.closePath();
  }

  function isDarkPaper(paper) {
    const bg = String((paper && paper.background) || '').replace('#', '');
    if (!/^[0-9a-f]{6}$/i.test(bg)) return false;
    const r = parseInt(bg.slice(0, 2), 16);
    const g = parseInt(bg.slice(2, 4), 16);
    const b = parseInt(bg.slice(4, 6), 16);
    return (0.299 * r + 0.587 * g + 0.114 * b) < 110;
  }

  /** Merge raw page fields with normalized model so new fields work even if
   *  older model snapshots are passed in. */
  function resolvePage(rawPage, index, journal, options = {}) {
    const raw = rawPage && typeof rawPage === 'object' ? rawPage : {};
    const page = Model.pageModel(raw, index, journal, { theme: options && options.theme });

    const requestedType = (raw.paper && raw.paper.type) || raw.background || page.background;
    if (PAPER_FALLBACKS[requestedType] && !(Model.PAPER_PRESETS && Model.PAPER_PRESETS[requestedType])) {
      const fb = PAPER_FALLBACKS[requestedType];
      page.background = requestedType;
      page.paper = {
        ...page.paper,
        type: requestedType,
        background: (raw.paper && raw.paper.background) || fb.background,
        ink: (raw.paper && raw.paper.ink) || fb.ink,
        accent: (raw.paper && raw.paper.accent) || fb.accent,
        rule: fb.rule,
        ruleTone: fb.ruleTone,
        ruleColor: fb.rule ? Model.hexToRgba((raw.paper && raw.paper.accent) || fb.accent, fb.ruleTone) : null,
        grain: (raw.paper && raw.paper.texture != null) ? clampNum(raw.paper.texture, 0, 1, fb.grain) : fb.grain
      };
    }

    const rawText = Array.isArray(raw.text) ? raw.text : [];
    const text = page.text.map((block, i) => {
      const src = rawText[i] || {};
      const style = resolveStyleDef(src.style || block.style) ? (src.style || block.style) : block.style;
      const fontFamily = resolveFontFamilyKey(block.fontFamily) || resolveFontFamilyKey(src.fontFamily) || resolveFontFamilyKey(block.font) || resolveFontFamilyKey(src.font) || null;
      const wVal = block.w != null ? block.w : (src.w != null ? src.w : block.width);
      const hVal = block.h != null ? block.h : (src.h != null ? src.h : null);
      return {
        ...block,
        style,
        fontFamily,
        w: wVal == null ? null : clampNum(wVal, 0.05, 1, 0.8),
        h: hVal == null ? null : clampNum(hVal, 0.02, 1, 0.1),
        width: wVal == null ? block.width : clampNum(wVal, 0.05, 1, 0.8),
        color: /^#[0-9a-f]{6}$/i.test(String(block.color || src.color || '')) ? (block.color || src.color) : null,
        rotation: clampNum(block.rotation != null ? block.rotation : src.rotation, -180, 180, 0),
        zIndex: clampNum(block.zIndex != null ? block.zIndex : src.zIndex, 0, 1000, 10),
        calloutTone: CALLOUT_TONES[block.calloutTone] ? block.calloutTone : (CALLOUT_TONES[src.calloutTone] ? src.calloutTone : 'note'),
        listKind: ['bullet', 'numbered', 'check'].includes(block.listKind)
          ? block.listKind
          : (['bullet', 'numbered', 'check'].includes(src.listKind) ? src.listKind : (style === 'list' ? 'bullet' : null)),
        checked: Boolean(block.checked != null ? block.checked : src.checked)
      };
    });

    const tables = (Array.isArray(page.tables) ? page.tables : (Array.isArray(raw.tables) ? raw.tables : []))
      .filter((t) => t && Array.isArray(t.rows) && t.rows.length > 0)
      .map((t, i) => ({
        id: String(t.id || `tbl_${i}`),
        x: clampNum(t.x, 0, 1, 0.1),
        y: clampNum(t.y, 0, 1, 0.18),
        w: clampNum(t.w, 0.08, 1, 0.8),
        h: clampNum(t.h, 0.04, 1, 0.24),
        rows: t.rows.map((r) => (Array.isArray(r) ? r.map((c) => (c == null ? '' : String(c))) : [])),
        headerRow: t.headerRow !== false,
        rotation: clampNum(t.rotation, -180, 180, 0),
        zIndex: clampNum(t.zIndex, 0, 1000, 10),
        style: String(t.style || 'default')
      }));

    const stickyNotes = (Array.isArray(page.stickyNotes) ? page.stickyNotes : (Array.isArray(raw.stickyNotes) ? raw.stickyNotes : []))
      .filter((n) => n && typeof n === 'object')
      .map((n, i) => ({
        id: String(n.id || `note_${i}`),
        text: n.text == null ? '' : String(n.text),
        color: /^#[0-9a-f]{6}$/i.test(String(n.color || '')) ? n.color : '#fff3a8',
        x: clampNum(n.x, 0, 1, 0.6),
        y: clampNum(n.y, 0, 1, 0.15),
        w: clampNum(n.w, 0.08, 0.9, 0.26),
        h: clampNum(n.h, 0.06, 0.9, 0.2),
        rotation: clampNum(n.rotation, -180, 180, -2),
        zIndex: clampNum(n.zIndex, 0, 1000, 20)
      }));

    const shapes = (Array.isArray(page.shapes) ? page.shapes : (Array.isArray(raw.shapes) ? raw.shapes : []))
      .filter((s) => s && typeof s === 'object')
      .map((s, i) => ({
        id: String(s.id || `shp_${i}`),
        kind: ['arrow', 'circle', 'rect', 'line', 'sketch'].includes(s.kind) ? s.kind : 'rect',
        x: clampNum(s.x, 0, 1, 0.2),
        y: clampNum(s.y, 0, 1, 0.2),
        w: clampNum(s.w, 0, 1, 0.2),
        h: clampNum(s.h, 0, 1, 0.15),
        x2: s.x2 == null ? null : clampNum(s.x2, 0, 1, 0.4),
        y2: s.y2 == null ? null : clampNum(s.y2, 0, 1, 0.35),
        points: Array.isArray(s.points)
          ? s.points.filter((p) => Array.isArray(p) && p.length >= 2).map((p) => [clampNum(p[0], 0, 1, 0), clampNum(p[1], 0, 1, 0)])
          : [],
        color: /^#[0-9a-f]{6}$/i.test(String(s.color || '')) ? s.color : page.paper.ink,
        fill: s.fill && s.fill !== 'none' && s.fill !== 'transparent' ? String(s.fill) : null,
        strokeWidth: clampNum(s.strokeWidth, 0.5, 24, 2),
        opacity: clampNum(s.opacity, 0.05, 1, 1),
        rotation: clampNum(s.rotation, -180, 180, 0),
        zIndex: clampNum(s.zIndex, 0, 1000, 12)
      }));

    const embeds = (Array.isArray(page.embeds) ? page.embeds : (Array.isArray(raw.embeds) ? raw.embeds : []))
      .filter((e) => e && typeof e === 'object')
      .map((e, i) => ({
        id: String(e.id || `emb_${i}`),
        kind: ['image', 'gif', 'video', 'audio', 'pdf', 'document', 'math', 'diagram', 'link'].includes(e.kind) ? e.kind : 'image',
        assetId: e.assetId ? String(e.assetId) : null,
        src: e.src ? String(e.src) : null,
        title: e.title ? String(e.title) : '',
        caption: e.caption ? String(e.caption) : '',
        latex: e.latex ? String(e.latex) : '',
        diagramSpec: e.diagramSpec ? String(e.diagramSpec) : '',
        url: e.url ? String(e.url) : '',
        targetPage: e.targetPage != null ? Number(e.targetPage) : null,
        x: clampNum(e.x, 0, 1, 0.15),
        y: clampNum(e.y, 0, 1, 0.25),
        w: clampNum(e.w, 0.08, 1, 0.5),
        h: clampNum(e.h, 0.06, 1, 0.28),
        rotation: clampNum(e.rotation, -180, 180, 0),
        zIndex: clampNum(e.zIndex, 0, 1000, 15),
        opacity: clampNum(e.opacity, 0.05, 1, 1)
      }));

    const highlights = (Array.isArray(page.highlights) ? page.highlights : (Array.isArray(raw.highlights) ? raw.highlights : []))
      .filter((hl) => hl && typeof hl === 'object')
      .map((hl, i) => ({
        id: String(hl.id || `hl_${i}`),
        x: clampNum(hl.x, 0, 1, 0.1),
        y: clampNum(hl.y, 0, 1, 0.1),
        w: clampNum(hl.w, 0.01, 1, 0.3),
        h: clampNum(hl.h, 0.01, 1, 0.04),
        color: /^#[0-9a-f]{6}$/i.test(String(hl.color || '')) ? hl.color : '#fde047',
        opacity: clampNum(hl.opacity, 0.05, 1, 0.38),
        rotation: clampNum(hl.rotation, -180, 180, 0),
        zIndex: clampNum(hl.zIndex, 0, 1000, 6),
        text: hl.text ? String(hl.text) : ''
      }));

    const annotations = (Array.isArray(page.annotations) ? page.annotations : (Array.isArray(raw.annotations) ? raw.annotations : []))
      .filter((ann) => ann && typeof ann === 'object')
      .map((ann, i) => ({
        id: String(ann.id || `ann_${i}`),
        kind: ['note', 'margin', 'comment', 'pin', 'text'].includes(ann.kind) ? ann.kind : 'note',
        text: ann.text == null ? '' : String(ann.text),
        color: /^#[0-9a-f]{6}$/i.test(String(ann.color || '')) ? ann.color : (page.paper.accent || '#8a6a3f'),
        bg: /^#[0-9a-f]{6}$/i.test(String(ann.bg || '')) ? ann.bg : null,
        x: clampNum(ann.x, 0, 1, 0.15),
        y: clampNum(ann.y, 0, 1, 0.15),
        w: clampNum(ann.w, 0.04, 1, 0.24),
        h: clampNum(ann.h, 0.03, 1, 0.1),
        rotation: clampNum(ann.rotation, -180, 180, 0),
        zIndex: clampNum(ann.zIndex, 0, 1000, 22)
      }));

    return { ...page, text, tables, stickyNotes, shapes, embeds, highlights, annotations };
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
    let numberedCount = 0;

    for (const block of page.text) {
      const def = resolveStyleDef(block.style);
      const sizePx = Math.max(6, block.size * scale * (def.scale || 1));
      ctx.font = fontFor(block.style, sizePx, block.fontFamily);

      const relW = block.w != null ? block.w : block.width;
      const blockWidth = Math.max(40, contentWidth * (relW == null ? 1 : relW));
      const x = block.x == null ? contentLeft : contentLeft + (contentWidth - blockWidth) * block.x;
      let y;
      if (block.y == null) {
        y = Math.max(flowY, top);
      } else {
        y = Math.min(bottom - sizePx, Math.max(top / 2, height * block.y));
      }

      const isBoxed = ['callout', 'code', 'math', 'chem', 'diagram', 'ai_note'].includes(block.style);
      const padX = isBoxed ? 10 * scale : 0;
      const padY = isBoxed ? 8 * scale : 0;
      const calloutHeaderH = ['callout', 'ai_note', 'math', 'chem', 'diagram'].includes(block.style)
        ? sizePx * 1.15
        : 0;
      const listIndent = block.listKind ? sizePx * 1.35 : (block.style === 'quote' ? 10 * scale : 0);

      if (block.listKind === 'numbered') numberedCount += 1;
      else numberedCount = 0;

      const textMaxW = Math.max(24, blockWidth - padX * 2 - listIndent);
      const lines = wrap(ctx, block.text, textMaxW);
      const leading = sizePx * (def.leading || 1.4);
      const blockHeight = lines.length * leading + padY * 2 + calloutHeaderH;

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
        padX,
        padY,
        calloutHeaderH,
        listIndent,
        listIndex: numberedCount,
        baseline: y + padY + calloutHeaderH + sizePx * 0.82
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

  function paintGrain(ctx, paper, width, height) {
    const grain = clampNum(paper && paper.grain, 0, 1, 0);
    if (grain <= 0.01) return;

    const rand = seeded(`grain:${paper.type || 'plain'}:${width}x${height}`);
    const dark = isDarkPaper(paper);
    const count = Math.min(1800, Math.max(40, Math.round(width * height * 0.0035 * grain)));
    const scale = width / 420;

    ctx.save();
    for (let i = 0; i < count; i += 1) {
      const x = rand() * width;
      const y = rand() * height;
      const r = (0.5 + rand() * 0.9) * Math.max(0.6, scale * 0.7);
      const isWarm = paper.type === 'parchment' || paper.type === 'vintage' || paper.type === 'aged' || paper.type === 'kraft';
      const alpha = (0.02 + rand() * 0.05) * grain;
      if (dark) {
        ctx.fillStyle = `rgba(210, 230, 255, ${alpha.toFixed(3)})`;
      } else if (isWarm) {
        ctx.fillStyle = rand() > 0.35
          ? `rgba(115, 78, 38, ${(alpha * 1.35).toFixed(3)})`
          : `rgba(255, 248, 232, ${(alpha * 1.4).toFixed(3)})`;
      } else {
        ctx.fillStyle = `rgba(40, 36, 30, ${alpha.toFixed(3)})`;
      }
      ctx.fillRect(x, y, r, r);

      // Occasional subtle paper fiber on textured stocks
      if (grain >= 0.35 && i % 14 === 0) {
        const len = (3 + rand() * 7) * Math.max(0.7, scale);
        const angle = rand() * Math.PI;
        ctx.strokeStyle = isWarm
          ? `rgba(120, 82, 42, ${(alpha * 0.9).toFixed(3)})`
          : `rgba(60, 56, 50, ${(alpha * 0.7).toFixed(3)})`;
        ctx.lineWidth = Math.max(0.4, 0.5 * scale);
        ctx.beginPath();
        ctx.moveTo(x, y);
        ctx.lineTo(x + Math.cos(angle) * len, y + Math.sin(angle) * len);
        ctx.stroke();
      }
    }
    ctx.restore();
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

      // Subtle stock-specific atmospheric wash / vignette
      if (paper.type === 'parchment' || paper.type === 'vintage' || paper.type === 'aged') {
        const vig = ctx.createRadialGradient(
          width * 0.5, height * 0.5, Math.min(width, height) * 0.25,
          width * 0.5, height * 0.5, Math.max(width, height) * 0.78
        );
        vig.addColorStop(0, 'rgba(255, 250, 236, 0.12)');
        vig.addColorStop(1, paper.type === 'vintage' ? 'rgba(130, 88, 42, 0.18)' : (paper.type === 'aged' ? 'rgba(122, 82, 36, 0.16)' : 'rgba(148, 106, 56, 0.13)'));
        ctx.fillStyle = vig;
        ctx.fillRect(0, 0, width, height);
      } else if (paper.type === 'kraft') {
        const kv = ctx.createRadialGradient(
          width * 0.5, height * 0.5, Math.min(width, height) * 0.2,
          width * 0.5, height * 0.5, Math.max(width, height) * 0.8
        );
        kv.addColorStop(0, 'rgba(255, 240, 214, 0.08)');
        kv.addColorStop(1, 'rgba(104, 68, 30, 0.16)');
        ctx.fillStyle = kv;
        ctx.fillRect(0, 0, width, height);
      } else if (paper.type === 'cream' && !isDarkPaper(paper)) {
        const cv = ctx.createRadialGradient(
          width * 0.5, height * 0.5, Math.min(width, height) * 0.3,
          width * 0.5, height * 0.5, Math.max(width, height) * 0.8
        );
        cv.addColorStop(0, 'rgba(255, 253, 248, 0.15)');
        cv.addColorStop(1, 'rgba(218, 194, 152, 0.12)');
        ctx.fillStyle = cv;
        ctx.fillRect(0, 0, width, height);
      } else if (paper.type === 'blueprint') {
        const bp = ctx.createLinearGradient(0, 0, width, height);
        bp.addColorStop(0, 'rgba(30, 95, 165, 0.14)');
        bp.addColorStop(1, 'rgba(5, 18, 36, 0.22)');
        ctx.fillStyle = bp;
        ctx.fillRect(0, 0, width, height);
      } else if (paper.type === 'black' || isDarkPaper(paper)) {
        const dv = ctx.createRadialGradient(
          width * 0.5, height * 0.45, Math.min(width, height) * 0.2,
          width * 0.5, height * 0.5, Math.max(width, height) * 0.82
        );
        dv.addColorStop(0, 'rgba(255, 255, 255, 0.025)');
        dv.addColorStop(1, 'rgba(0, 0, 0, 0.22)');
        ctx.fillStyle = dv;
        ctx.fillRect(0, 0, width, height);
      }

      ctx.restore();
      paintGrain(ctx, paper, width, height);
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

    if (paper.rule === 'blueprint' || paper.type === 'blueprint') {
      const step = Math.max(10, (paper.ruleSpacing || 24) * (width / 420) * 0.55);
      const bLeft = width * 0.055;
      const bRight = width * 0.945;
      const bTop = height * 0.055;
      const bBottom = height * 0.945;

      // Minor grid
      ctx.strokeStyle = 'rgba(155, 215, 255, 0.13)';
      ctx.lineWidth = Math.max(0.45, width / 1100);
      ctx.beginPath();
      for (let x = bLeft; x <= bRight + 0.5; x += step) { ctx.moveTo(x, bTop); ctx.lineTo(x, bBottom); }
      for (let y = bTop; y <= bBottom + 0.5; y += step) { ctx.moveTo(bLeft, y); ctx.lineTo(bRight, y); }
      ctx.stroke();

      // Major grid + crosshairs every 4 cells
      ctx.strokeStyle = 'rgba(175, 226, 255, 0.28)';
      ctx.lineWidth = Math.max(0.75, width / 750);
      ctx.beginPath();
      for (let xi = 0, x = bLeft; x <= bRight + 0.5; x += step, xi += 1) {
        if (xi % 4 === 0) { ctx.moveTo(x, bTop); ctx.lineTo(x, bBottom); }
      }
      for (let yi = 0, y = bTop; y <= bBottom + 0.5; y += step, yi += 1) {
        if (yi % 4 === 0) { ctx.moveTo(bLeft, y); ctx.lineTo(bRight, y); }
      }
      ctx.stroke();

      // Blueprint crosshairs at major intersections
      const tick = Math.max(2.5, step * 0.22);
      ctx.strokeStyle = 'rgba(210, 240, 255, 0.42)';
      ctx.beginPath();
      for (let xi = 0, x = bLeft; x <= bRight + 0.5; x += step, xi += 1) {
        if (xi % 4 !== 0) continue;
        for (let yi = 0, y = bTop; y <= bBottom + 0.5; y += step, yi += 1) {
          if (yi % 4 !== 0) continue;
          ctx.moveTo(x - tick, y); ctx.lineTo(x + tick, y);
          ctx.moveTo(x, y - tick); ctx.lineTo(x, y + tick);
        }
      }
      ctx.stroke();

      // Technical outer border
      ctx.strokeStyle = 'rgba(180, 228, 255, 0.48)';
      ctx.lineWidth = Math.max(1, width / 500);
      ctx.strokeRect(bLeft, bTop, bRight - bLeft, bBottom - bTop);
      ctx.restore();
      return;
    }

    if (paper.rule === 'scientific' || paper.type === 'scientific') {
      const dark = isDarkPaper(paper);
      const step = Math.max(10, (paper.ruleSpacing || 24) * (width / 420) * 0.65);
      const sLeft = width * 0.08;
      const sRight = width * 0.94;
      const sTop = height * 0.095;
      const sBottom = height * 0.935;
      const marginX = width * 0.145;

      // Subtle lab grid
      ctx.strokeStyle = dark ? 'rgba(120, 175, 235, 0.14)' : 'rgba(65, 115, 175, 0.13)';
      ctx.lineWidth = Math.max(0.45, width / 1000);
      ctx.beginPath();
      for (let x = sLeft; x <= sRight + 0.5; x += step) { ctx.moveTo(x, sTop); ctx.lineTo(x, sBottom); }
      for (let y = sTop; y <= sBottom + 0.5; y += step) { ctx.moveTo(sLeft, y); ctx.lineTo(sRight, y); }
      ctx.stroke();

      // Stronger horizontal ruled lines
      ctx.strokeStyle = dark ? 'rgba(130, 185, 245, 0.24)' : 'rgba(65, 115, 175, 0.24)';
      ctx.lineWidth = Math.max(0.6, width / 850);
      ctx.beginPath();
      for (let yi = 0, y = sTop; y <= sBottom + 0.5; y += step, yi += 1) {
        if (yi % 2 === 0) { ctx.moveTo(sLeft, y); ctx.lineTo(sRight, y); }
      }
      ctx.stroke();

      // Double header rule
      ctx.strokeStyle = dark ? 'rgba(145, 198, 255, 0.45)' : 'rgba(55, 105, 165, 0.48)';
      ctx.lineWidth = Math.max(0.9, width / 560);
      ctx.beginPath();
      ctx.moveTo(sLeft, sTop); ctx.lineTo(sRight, sTop);
      ctx.moveTo(sLeft, sTop - Math.max(2.5, height * 0.005)); ctx.lineTo(sRight, sTop - Math.max(2.5, height * 0.005));
      ctx.stroke();

      // Vertical scientific margin line
      ctx.strokeStyle = dark ? 'rgba(235, 110, 110, 0.34)' : 'rgba(185, 72, 72, 0.36)';
      ctx.lineWidth = Math.max(0.8, width / 640);
      ctx.beginPath();
      ctx.moveTo(marginX, sTop);
      ctx.lineTo(marginX, sBottom);
      ctx.stroke();

      ctx.restore();
      return;
    }

    const step = paper.ruleStep || Math.max(10, (paper.ruleSpacing || 28) * (width / 420));
    const dark = isDarkPaper(paper);

    if (paper.rule === 'lines') {
      const hasMargin = paper.marginLine || (page.decorations && page.decorations.margin !== false && ['ruled', 'lined', 'aged', 'vintage'].includes(paper.type));
      const marginX = hasMargin ? width * 0.145 : 0;
      ctx.beginPath();
      for (let y = top + step; y < bottom; y += step) {
        ctx.moveTo(left, y);
        ctx.lineTo(right, y);
      }
      ctx.stroke();
      if (marginX) {
        ctx.strokeStyle = dark ? 'rgba(220, 110, 110, 0.28)' : 'rgba(180, 80, 80, 0.3)';
        ctx.beginPath();
        ctx.moveTo(marginX, top * 0.75);
        ctx.lineTo(marginX, bottom);
        ctx.stroke();
      }
      ctx.restore();
      return;
    }

    if (paper.rule === 'grid') {
      const gridStep = Math.max(10, step * 0.78);
      ctx.beginPath();
      for (let x = left; x <= right; x += gridStep) { ctx.moveTo(x, top); ctx.lineTo(x, bottom); }
      for (let y = top; y <= bottom; y += gridStep) { ctx.moveTo(left, y); ctx.lineTo(right, y); }
      ctx.stroke();
      ctx.restore();
      return;
    }

    if (paper.rule === 'dots') {
      const dotStep = Math.max(10, step * 0.78);
      const r = Math.max(0.8, width / 680);
      for (let y = top + dotStep; y < bottom; y += dotStep) {
        for (let x = left; x <= right; x += dotStep) {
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

  function paintTextBlock(ctx, line, paper, width) {
    const block = line.block;
    const scale = width / 420;
    const dark = isDarkPaper(paper);
    const ink = block.color || paper.ink;

    ctx.save();
    if (block.rotation) {
      const cx = line.x + line.width / 2;
      const cy = line.y + line.height / 2;
      ctx.translate(cx, cy);
      ctx.rotate((block.rotation * Math.PI) / 180);
      ctx.translate(-cx, -cy);
    }

    if (block.style === 'callout') {
      const tone = CALLOUT_TONES[block.calloutTone] || CALLOUT_TONES.note;
      roundRectPath(ctx, line.x, line.y, line.width, line.height, 6 * scale);
      ctx.fillStyle = tone.bg;
      ctx.fill();
      ctx.strokeStyle = tone.border;
      ctx.lineWidth = Math.max(0.8, 1 * scale);
      ctx.stroke();

      // Left accent bar
      ctx.fillStyle = tone.border;
      ctx.fillRect(line.x, line.y + 3 * scale, Math.max(2.5, 3.2 * scale), Math.max(4, line.height - 6 * scale));

      // Tone badge
      const badgeSize = Math.max(6, line.sizePx * 0.68);
      ctx.font = `700 ${badgeSize.toFixed(1)}px ${SANS}`;
      ctx.fillStyle = tone.badge;
      ctx.textBaseline = 'alphabetic';
      ctx.fillText(tone.label, line.x + line.padX + 2 * scale, line.y + line.padY + badgeSize);
    } else if (block.style === 'ai_note') {
      const accent = '#8b5cf6';
      roundRectPath(ctx, line.x, line.y, line.width, line.height, 6 * scale);
      ctx.fillStyle = dark ? 'rgba(139, 92, 246, 0.14)' : 'rgba(139, 92, 246, 0.08)';
      ctx.fill();
      ctx.strokeStyle = dark ? 'rgba(167, 139, 250, 0.35)' : 'rgba(139, 92, 246, 0.28)';
      ctx.lineWidth = Math.max(0.8, 1 * scale);
      ctx.stroke();

      ctx.fillStyle = accent;
      ctx.fillRect(line.x, line.y + 3 * scale, Math.max(2.5, 3.2 * scale), Math.max(4, line.height - 6 * scale));

      const badgeSize = Math.max(6, line.sizePx * 0.68);
      ctx.font = `700 ${badgeSize.toFixed(1)}px ${SANS}`;
      ctx.fillStyle = dark ? '#c4b5fd' : '#6d28d9';
      ctx.textBaseline = 'alphabetic';
      ctx.fillText('AI NOTE', line.x + line.padX + 2 * scale, line.y + line.padY + badgeSize);
    } else if (block.style === 'math' || block.style === 'chem' || block.style === 'diagram') {
      const meta =
        block.style === 'math'
          ? {
              label: 'MATH',
              bg: dark ? 'rgba(99, 102, 241, 0.11)' : 'rgba(99, 102, 241, 0.05)',
              border: dark ? 'rgba(129, 140, 248, 0.28)' : 'rgba(79, 70, 229, 0.22)',
              badge: dark ? '#a5b4fc' : '#4338ca'
            }
          : block.style === 'chem'
            ? {
                label: 'CHEM',
                bg: dark ? 'rgba(16, 185, 129, 0.11)' : 'rgba(16, 185, 129, 0.06)',
                border: dark ? 'rgba(52, 211, 153, 0.28)' : 'rgba(5, 150, 105, 0.22)',
                badge: dark ? '#6ee7b7' : '#047857'
              }
            : {
                label: 'DIAGRAM',
                bg: dark ? 'rgba(14, 165, 233, 0.11)' : 'rgba(14, 165, 233, 0.05)',
                border: dark ? 'rgba(56, 189, 248, 0.28)' : 'rgba(2, 132, 199, 0.22)',
                badge: dark ? '#7dd3fc' : '#0369a1'
              };
      roundRectPath(ctx, line.x, line.y, line.width, line.height, 5 * scale);
      ctx.fillStyle = meta.bg;
      ctx.fill();
      ctx.strokeStyle = meta.border;
      ctx.lineWidth = Math.max(0.7, 0.9 * scale);
      ctx.stroke();

      const badgeSize = Math.max(6, line.sizePx * 0.65);
      ctx.font = `700 ${badgeSize.toFixed(1)}px ${SANS}`;
      ctx.fillStyle = meta.badge;
      ctx.textBaseline = 'alphabetic';
      ctx.fillText(meta.label, line.x + line.padX, line.y + line.padY + badgeSize);
    } else if (block.style === 'code') {
      roundRectPath(ctx, line.x, line.y, line.width, line.height, 5 * scale);
      ctx.fillStyle = dark ? 'rgba(255, 255, 255, 0.08)' : 'rgba(25, 30, 42, 0.06)';
      ctx.fill();
      ctx.strokeStyle = dark ? 'rgba(255, 255, 255, 0.16)' : 'rgba(25, 30, 42, 0.14)';
      ctx.lineWidth = Math.max(0.6, 0.8 * scale);
      ctx.stroke();
    } else if (block.style === 'quote') {
      ctx.fillStyle = paper.accent || '#8a6a3f';
      ctx.fillRect(line.x, line.y + 2 * scale, Math.max(2, 2.5 * scale), Math.max(4, line.height - 4 * scale));
    }

    // List marker on the first line
    if (block.listKind) {
      const markerX = line.x + line.padX;
      const firstCy = line.baseline - line.sizePx * 0.3;
      if (block.listKind === 'bullet') {
        ctx.fillStyle = ink;
        ctx.beginPath();
        ctx.arc(markerX + line.sizePx * 0.35, firstCy, Math.max(1.8, line.sizePx * 0.16), 0, Math.PI * 2);
        ctx.fill();
      } else if (block.listKind === 'numbered') {
        ctx.font = fontFor(block.style, line.sizePx, block.fontFamily);
        ctx.fillStyle = ink;
        ctx.textBaseline = 'alphabetic';
        ctx.fillText(`${line.listIndex || 1}.`, markerX, line.baseline);
      } else if (block.listKind === 'check') {
        const boxSize = Math.max(7, line.sizePx * 0.72);
        const bx = markerX + 1 * scale;
        const by = firstCy - boxSize / 2;
        roundRectPath(ctx, bx, by, boxSize, boxSize, 2 * scale);
        if (block.checked) {
          ctx.fillStyle = paper.accent || '#3b82f6';
          ctx.fill();
          ctx.strokeStyle = '#ffffff';
          ctx.lineWidth = Math.max(1.2, boxSize * 0.16);
          ctx.beginPath();
          ctx.moveTo(bx + boxSize * 0.22, by + boxSize * 0.52);
          ctx.lineTo(bx + boxSize * 0.44, by + boxSize * 0.74);
          ctx.lineTo(bx + boxSize * 0.78, by + boxSize * 0.28);
          ctx.stroke();
        } else {
          ctx.strokeStyle = ink;
          ctx.lineWidth = Math.max(0.9, boxSize * 0.12);
          ctx.stroke();
        }
      }
    }

    ctx.textBaseline = 'alphabetic';
    ctx.font = fontFor(block.style, line.sizePx, block.fontFamily);
    ctx.fillStyle = ink;
    const def = resolveStyleDef(block.style);
    if (def.tracking) ctx.letterSpacing = `${(line.sizePx * def.tracking).toFixed(2)}px`;

    const textOriginX = line.x + line.padX + line.listIndent;
    const textAvailW = Math.max(12, line.width - line.padX * 2 - line.listIndent);
    let baseline = line.baseline;
    for (const text of line.lines) {
      let x = textOriginX;
      if (line.align === 'center') {
        x = textOriginX + (textAvailW - ctx.measureText(text).width) / 2;
      } else if (line.align === 'right') {
        x = textOriginX + textAvailW - ctx.measureText(text).width;
      }
      ctx.fillText(text, x, baseline);
      baseline += line.leading;
    }
    ctx.letterSpacing = '0px';
    ctx.restore();
  }

  function paintText(ctx, page, layout, paper, width = 420) {
    for (const line of layout.blocks) {
      paintTextBlock(ctx, line, paper, width);
    }
  }

  function paintTable(ctx, table, paper, width, height) {
    const rows = table.rows;
    const rowCount = rows.length;
    const colCount = rows.reduce((m, r) => Math.max(m, r.length), 0);
    if (!rowCount || !colCount) return;

    const scale = width / 420;
    const bx = table.x * width;
    const by = table.y * height;
    const bw = table.w * width;
    const bh = table.h * height;
    const rowH = bh / rowCount;
    const colW = bw / colCount;
    const dark = isDarkPaper(paper);

    ctx.save();
    if (table.rotation) {
      const cx = bx + bw / 2;
      const cy = by + bh / 2;
      ctx.translate(cx, cy);
      ctx.rotate((table.rotation * Math.PI) / 180);
      ctx.translate(-cx, -cy);
    }

    const style = table.style || 'default';

    // Header row shading
    if (table.headerRow && style !== 'minimal' && style !== 'scientific') {
      ctx.fillStyle = dark ? 'rgba(255, 255, 255, 0.12)' : Model.hexToRgba(paper.accent || '#8a6a3f', 0.14);
      ctx.fillRect(bx, by, bw, rowH);
    }

    // Alternating subtle row tint
    if (style !== 'minimal') {
      for (let r = table.headerRow ? 1 : 0; r < rowCount; r += 2) {
        ctx.fillStyle = dark ? 'rgba(255, 255, 255, 0.035)' : 'rgba(0, 0, 0, 0.025)';
        ctx.fillRect(bx, by + r * rowH, bw, rowH);
      }
    }

    // Grid lines & outer border
    ctx.strokeStyle = dark ? 'rgba(230, 240, 255, 0.35)' : Model.hexToRgba(paper.ink || '#23201c', 0.28);
    ctx.lineWidth = Math.max(0.7, 0.9 * scale);
    if (style === 'scientific') {
      ctx.beginPath();
      ctx.moveTo(bx, by); ctx.lineTo(bx + bw, by);
      ctx.moveTo(bx, by + bh); ctx.lineTo(bx + bw, by + bh);
      ctx.stroke();
      if (table.headerRow && rowCount > 1) {
        ctx.lineWidth = Math.max(1.1, 1.35 * scale);
        ctx.beginPath();
        ctx.moveTo(bx, by + rowH); ctx.lineTo(bx + bw, by + rowH);
        ctx.stroke();
      }
    } else if (style === 'minimal' || style === 'striped') {
      ctx.beginPath();
      for (let r = 1; r < rowCount; r += 1) {
        const y = by + r * rowH;
        ctx.moveTo(bx, y); ctx.lineTo(bx + bw, y);
      }
      ctx.stroke();
    } else {
      ctx.strokeRect(bx, by, bw, bh);
      ctx.beginPath();
      for (let r = 1; r < rowCount; r += 1) {
        const y = by + r * rowH;
        ctx.moveTo(bx, y); ctx.lineTo(bx + bw, y);
      }
      for (let c = 1; c < colCount; c += 1) {
        const x = bx + c * colW;
        ctx.moveTo(x, by); ctx.lineTo(x, by + bh);
      }
      ctx.stroke();
      if (table.headerRow && rowCount > 1) {
        ctx.lineWidth = Math.max(1.1, 1.35 * scale);
        ctx.beginPath();
        ctx.moveTo(bx, by + rowH); ctx.lineTo(bx + bw, by + rowH);
        ctx.stroke();
      }
    }

    // Cell text
    const fontSize = Math.max(7, Math.min(13 * scale, rowH * 0.45));
    const pad = Math.max(3, 5 * scale);
    ctx.fillStyle = paper.ink || '#23201c';
    ctx.textBaseline = 'middle';
    ctx.textAlign = 'left';

    for (let r = 0; r < rowCount; r += 1) {
      const isHeader = r === 0 && table.headerRow;
      ctx.font = `${isHeader ? '600' : '400'} ${fontSize.toFixed(1)}px ${SANS}`;
      for (let c = 0; c < colCount; c += 1) {
        const cell = rows[r][c] == null ? '' : String(rows[r][c]);
        if (!cell) continue;
        const cx = bx + c * colW + pad;
        const cy = by + (r + 0.5) * rowH;
        const maxW = Math.max(8, colW - pad * 2);
        let display = cell;
        while (display.length > 1 && ctx.measureText(display).width > maxW) {
          display = `${display.slice(0, -2)}…`;
        }
        ctx.fillText(display, cx, cy);
      }
    }

    ctx.restore();
  }

  function paintStickyNote(ctx, note, width, height) {
    const scale = width / 420;
    const nx = note.x * width;
    const ny = note.y * height;
    const nw = note.w * width;
    const nh = note.h * height;
    const fold = Math.min(nw, nh) * 0.18;

    ctx.save();
    if (note.rotation) {
      const cx = nx + nw / 2;
      const cy = ny + nh / 2;
      ctx.translate(cx, cy);
      ctx.rotate((note.rotation * Math.PI) / 180);
      ctx.translate(-cx, -cy);
    }

    // Soft shadow
    ctx.fillStyle = 'rgba(0, 0, 0, 0.14)';
    ctx.beginPath();
    ctx.moveTo(nx + 2 * scale, ny + 3 * scale);
    ctx.lineTo(nx + nw + 2 * scale, ny + 3 * scale);
    ctx.lineTo(nx + nw + 2 * scale, ny + nh - fold + 3 * scale);
    ctx.lineTo(nx + nw - fold + 2 * scale, ny + nh + 3 * scale);
    ctx.lineTo(nx + 2 * scale, ny + nh + 3 * scale);
    ctx.closePath();
    ctx.fill();

    // Pastel body with dog-ear corner
    ctx.fillStyle = note.color || '#fff3a8';
    ctx.beginPath();
    ctx.moveTo(nx, ny);
    ctx.lineTo(nx + nw, ny);
    ctx.lineTo(nx + nw, ny + nh - fold);
    ctx.lineTo(nx + nw - fold, ny + nh);
    ctx.lineTo(nx, ny + nh);
    ctx.closePath();
    ctx.fill();

    ctx.strokeStyle = 'rgba(0, 0, 0, 0.1)';
    ctx.lineWidth = Math.max(0.6, 0.75 * scale);
    ctx.stroke();

    // Folded corner flap
    ctx.fillStyle = 'rgba(0, 0, 0, 0.12)';
    ctx.beginPath();
    ctx.moveTo(nx + nw - fold, ny + nh);
    ctx.lineTo(nx + nw - fold, ny + nh - fold);
    ctx.lineTo(nx + nw, ny + nh - fold);
    ctx.closePath();
    ctx.fill();

    // Note text
    if (note.text) {
      const pad = Math.max(6, 9 * scale);
      const fontSize = Math.max(7.5, 11 * scale);
      ctx.font = `400 ${fontSize.toFixed(1)}px ${FONT_FAMILIES['handwriting-kalam']}`;
      ctx.fillStyle = '#24201a';
      ctx.textBaseline = 'alphabetic';
      ctx.textAlign = 'left';
      const lines = wrap(ctx, note.text, Math.max(16, nw - pad * 2));
      const leading = fontSize * 1.32;
      let y = ny + pad + fontSize * 0.85;
      for (const ln of lines) {
        if (y > ny + nh - pad) break;
        ctx.fillText(ln, nx + pad, y);
        y += leading;
      }
    }

    ctx.restore();
  }

  function paintHighlight(ctx, hl, width, height) {
    const scale = width / 420;
    const hx = hl.x * width;
    const hy = hl.y * height;
    const hw = hl.w * width;
    const hh = hl.h * height;

    ctx.save();
    if (hl.rotation) {
      const cx = hx + hw / 2;
      const cy = hy + hh / 2;
      ctx.translate(cx, cy);
      ctx.rotate((hl.rotation * Math.PI) / 180);
      ctx.translate(-cx, -cy);
    }
    ctx.globalAlpha = hl.opacity != null ? hl.opacity : 0.38;
    ctx.fillStyle = hl.color || '#fde047';
    roundRectPath(ctx, hx, hy, hw, hh, Math.min(4 * scale, hh * 0.35));
    ctx.fill();
    ctx.restore();
  }

  function paintAnnotation(ctx, ann, paper, width, height) {
    const scale = width / 420;
    const ax = ann.x * width;
    const ay = ann.y * height;
    const aw = ann.w * width;
    const ah = ann.h * height;
    const dark = isDarkPaper(paper);
    const accent = ann.color || paper.accent || '#8a6a3f';

    ctx.save();
    if (ann.rotation) {
      const cx = ax + aw / 2;
      const cy = ay + ah / 2;
      ctx.translate(cx, cy);
      ctx.rotate((ann.rotation * Math.PI) / 180);
      ctx.translate(-cx, -cy);
    }

    roundRectPath(ctx, ax, ay, aw, ah, 5 * scale);
    ctx.fillStyle = ann.bg || (dark ? 'rgba(34, 38, 46, 0.88)' : 'rgba(255, 252, 240, 0.92)');
    ctx.fill();
    ctx.strokeStyle = accent;
    ctx.lineWidth = Math.max(0.8, 1 * scale);
    ctx.stroke();

    // Left accent strip
    ctx.fillStyle = accent;
    ctx.fillRect(ax, ay + 2 * scale, Math.max(2.5, 3 * scale), Math.max(4, ah - 4 * scale));

    if (ann.text) {
      const pad = Math.max(5, 7 * scale);
      const fontSize = Math.max(7, 9.5 * scale);
      ctx.font = `500 ${fontSize.toFixed(1)}px ${SANS}`;
      ctx.fillStyle = paper.ink || (dark ? '#ece8df' : '#23201c');
      ctx.textBaseline = 'alphabetic';
      ctx.textAlign = 'left';
      const lines = wrap(ctx, ann.text, Math.max(16, aw - pad * 2));
      const leading = fontSize * 1.32;
      let y = ay + pad + fontSize * 0.85;
      for (const ln of lines) {
        if (y > ay + ah - pad * 0.5) break;
        ctx.fillText(ln, ax + pad + 2 * scale, y);
        y += leading;
      }
    }

    ctx.restore();
  }

  function paintShape(ctx, shape, paper, width, height) {
    const scale = width / 420;
    const x1 = shape.x * width;
    const y1 = shape.y * height;
    const sw = shape.w * width;
    const sh = shape.h * height;
    const x2 = shape.x2 != null ? shape.x2 * width : x1 + sw;
    const y2 = shape.y2 != null ? shape.y2 * height : y1 + sh;

    ctx.save();
    ctx.globalAlpha = shape.opacity;
    ctx.strokeStyle = shape.color || paper.ink || '#23201c';
    ctx.lineWidth = Math.max(0.8, shape.strokeWidth * scale);
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';

    if (shape.rotation) {
      const cx = (shape.kind === 'line' || shape.kind === 'arrow') ? (x1 + x2) / 2 : x1 + sw / 2;
      const cy = (shape.kind === 'line' || shape.kind === 'arrow') ? (y1 + y2) / 2 : y1 + sh / 2;
      ctx.translate(cx, cy);
      ctx.rotate((shape.rotation * Math.PI) / 180);
      ctx.translate(-cx, -cy);
    }

    if (shape.kind === 'rect') {
      ctx.beginPath();
      ctx.rect(x1, y1, sw, sh);
      if (shape.fill) { ctx.fillStyle = shape.fill; ctx.fill(); }
      ctx.stroke();
    } else if (shape.kind === 'circle') {
      ctx.beginPath();
      ctx.ellipse(x1 + sw / 2, y1 + sh / 2, Math.max(1, Math.abs(sw) / 2), Math.max(1, Math.abs(sh) / 2), 0, 0, Math.PI * 2);
      if (shape.fill) { ctx.fillStyle = shape.fill; ctx.fill(); }
      ctx.stroke();
    } else if (shape.kind === 'line') {
      ctx.beginPath();
      ctx.moveTo(x1, y1);
      ctx.lineTo(x2, y2);
      ctx.stroke();
    } else if (shape.kind === 'arrow') {
      ctx.beginPath();
      ctx.moveTo(x1, y1);
      ctx.lineTo(x2, y2);
      ctx.stroke();

      const angle = Math.atan2(y2 - y1, x2 - x1);
      const headLen = Math.max(6 * scale, ctx.lineWidth * 4.2);
      ctx.beginPath();
      ctx.moveTo(x2, y2);
      ctx.lineTo(x2 - headLen * Math.cos(angle - Math.PI / 7), y2 - headLen * Math.sin(angle - Math.PI / 7));
      ctx.moveTo(x2, y2);
      ctx.lineTo(x2 - headLen * Math.cos(angle + Math.PI / 7), y2 - headLen * Math.sin(angle + Math.PI / 7));
      ctx.stroke();
    } else if (shape.kind === 'sketch' && shape.points.length >= 2) {
      strokePath(ctx, shape.points, width, height);
      ctx.stroke();
    }

    ctx.restore();
  }

  function embedInnerRect(embed, ex, ey, ew, eh) {
    const border = embed.border || 'none';
    if (border === 'none') return { x: ex, y: ey, w: ew, h: eh };
    const inset = Math.min(ew, eh) * (border === 'polaroid' ? 0.075 : 0.05);
    const bottom = border === 'polaroid' ? Math.min(ew, eh) * 0.16 : inset;
    return { x: ex + inset, y: ey + inset, w: Math.max(2, ew - inset * 2), h: Math.max(2, eh - inset - bottom) };
  }

  function paintEmbedChrome(ctx, embed, ex, ey, ew, eh, paper, scale = 1, inner = null) {
    const border = embed.border || 'none';
    const dark = isDarkPaper(paper);
    if (border === 'polaroid') {
      ctx.fillStyle = dark ? '#e8e3d8' : '#f8f4ea';
      roundRectPath(ctx, ex, ey, ew, eh, 2 * scale);
      ctx.fill();
      ctx.strokeStyle = 'rgba(0,0,0,0.16)';
      ctx.lineWidth = Math.max(0.7, 0.9 * scale);
      ctx.stroke();
    } else if (border === 'photo') {
      ctx.strokeStyle = dark ? 'rgba(255,255,255,0.5)' : 'rgba(34,32,28,0.72)';
      ctx.lineWidth = Math.max(1.2, 2.2 * scale);
      roundRectPath(ctx, ex, ey, ew, eh, 2 * scale);
      ctx.stroke();
    } else if (border === 'tape') {
      const tapeW = ew * 0.34;
      const tapeH = Math.max(6, eh * 0.075);
      for (const [cx, angle] of [[ex + ew * 0.18, -0.16], [ex + ew * 0.82, 0.14]]) {
        ctx.save();
        ctx.translate(cx, ey);
        ctx.rotate(angle);
        ctx.fillStyle = 'rgba(214,190,140,0.7)';
        ctx.fillRect(-tapeW / 2, -tapeH / 2, tapeW, tapeH);
        ctx.restore();
      }
    } else if (border === 'stamp') {
      ctx.strokeStyle = paper.accent || '#7d3b34';
      ctx.setLineDash([Math.max(2, 4 * scale), Math.max(2, 3 * scale)]);
      ctx.lineWidth = Math.max(1, 1.4 * scale);
      roundRectPath(ctx, ex - 2, ey - 2, ew + 4, eh + 4, 3 * scale);
      ctx.stroke();
      ctx.setLineDash([]);
    }

    const hotspots = Array.isArray(embed.hotspots) ? embed.hotspots : [];
    if (hotspots.length) {
      const accent = paper.accent || '#3b82f6';
      ctx.save();
      ctx.strokeStyle = accent;
      ctx.globalAlpha = 0.72;
      ctx.setLineDash([Math.max(2, 3 * scale), Math.max(2, 3 * scale)]);
      ctx.lineWidth = Math.max(0.8, 1.1 * scale);
      for (let i = 0; i < hotspots.length; i += 1) {
        const hot = hotspots[i];
        const hx = inner.x + hot.x * inner.w;
        const hy = inner.y + hot.y * inner.h;
        roundRectPath(ctx, hx, hy, Math.max(4, hot.w * inner.w), Math.max(4, hot.h * inner.h), 2 * scale);
        ctx.stroke();
        ctx.setLineDash([]);
        ctx.fillStyle = accent;
        ctx.beginPath();
        ctx.arc(hx + 6 * scale, hy + 6 * scale, Math.max(3.5, 5 * scale), 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = '#ffffff';
        ctx.font = '700 ' + Math.max(5, 6.5 * scale).toFixed(1) + 'px ' + SANS;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(String(i + 1), hx + 6 * scale, hy + 6 * scale);
        ctx.setLineDash([Math.max(2, 3 * scale), Math.max(2, 3 * scale)]);
      }
      ctx.restore();
    }

    if (embed.linkPage) {
      const label = '→ p.' + embed.linkPage;
      ctx.font = '600 ' + Math.max(6, 7.5 * scale).toFixed(1) + 'px ' + SANS;
      const tw = ctx.measureText(label).width + 10 * scale;
      ctx.fillStyle = paper.accent || '#3b82f6';
      ctx.globalAlpha = 0.9;
      roundRectPath(ctx, ex + ew - tw - 5 * scale, ey + eh - 18 * scale, tw, 13 * scale, 6 * scale);
      ctx.fill();
      ctx.globalAlpha = 1;
      ctx.fillStyle = '#ffffff';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(label, ex + ew - tw / 2 - 5 * scale, ey + eh - 11.5 * scale);
    }
  }

  function paintEmbed(ctx, embed, paper, width, height, options = {}) {
    const scale = width / 420;
    const ex = embed.x * width;
    const ey = embed.y * height;
    const ew = embed.w * width;
    const eh = embed.h * height;
    const dark = isDarkPaper(paper);

    ctx.save();
    ctx.globalAlpha = embed.opacity;
    if (embed.rotation) {
      const cx = ex + ew / 2;
      const cy = ey + eh / 2;
      ctx.translate(cx, cy);
      ctx.rotate((embed.rotation * Math.PI) / 180);
      ctx.translate(-cx, -cy);
    }

    // Optional synchronous image cache for live browser rendering
    const imageMap = options.assetImages || options.imageCache;
    const cachedImg = imageMap && ((embed.assetId && imageMap[embed.assetId]) || (embed.src && imageMap[embed.src]));
    if ((embed.kind === 'image' || embed.kind === 'gif') && cachedImg && cachedImg.width > 0) {
      const inner = embedInnerRect(embed, ex, ey, ew, eh);
      if (embed.border && embed.border !== 'none') {
        ctx.fillStyle = embed.border === 'polaroid' ? '#f8f4ea' : (dark ? 'rgba(255,255,255,0.08)' : 'rgba(255,255,255,0.9)');
        roundRectPath(ctx, ex, ey, ew, eh, 3 * scale);
        ctx.fill();
      }
      roundRectPath(ctx, inner.x, inner.y, inner.w, inner.h, embed.border === 'none' ? 6 * scale : 1.5);
      ctx.save();
      ctx.clip();
      const crop = embed.crop && typeof embed.crop === 'object' ? embed.crop : null;
      const sx = crop ? Math.max(0, cachedImg.width * crop.x) : 0;
      const sy = crop ? Math.max(0, cachedImg.height * crop.y) : 0;
      const sw = crop ? Math.max(1, cachedImg.width * crop.w) : cachedImg.width;
      const sh = crop ? Math.max(1, cachedImg.height * crop.h) : cachedImg.height;
      ctx.drawImage(cachedImg, sx, sy, sw, sh, inner.x, inner.y, inner.w, inner.h);
      ctx.restore();
      ctx.strokeStyle = dark ? 'rgba(255,255,255,0.22)' : 'rgba(0,0,0,0.14)';
      ctx.lineWidth = Math.max(0.7, 0.9 * scale);
      roundRectPath(ctx, inner.x, inner.y, inner.w, inner.h, 1.5);
      ctx.stroke();
      paintEmbedChrome(ctx, embed, ex, ey, ew, eh, paper, scale, inner);
      ctx.restore();
      return;
    }

    // Card frame
    roundRectPath(ctx, ex, ey, ew, eh, 6 * scale);
    if (embed.kind === 'video') {
      ctx.fillStyle = dark ? 'rgba(255,255,255,0.09)' : 'rgba(20, 24, 34, 0.88)';
    } else {
      ctx.fillStyle = dark ? 'rgba(255,255,255,0.07)' : 'rgba(255, 255, 255, 0.78)';
    }
    ctx.fill();
    ctx.strokeStyle = dark ? 'rgba(180,220,255,0.32)' : 'rgba(40, 44, 52, 0.22)';
    ctx.lineWidth = Math.max(0.75, 0.9 * scale);
    ctx.stroke();

    const cx = ex + ew / 2;
    const cy = ey + eh * 0.46;
    const iconSize = Math.max(10, Math.min(ew, eh) * 0.24);
    const fg = embed.kind === 'video' ? '#f8fafc' : (paper.ink || '#23201c');
    const accent = paper.accent || '#3b82f6';

    // Kind-specific preview artwork
    if (embed.kind === 'image' || embed.kind === 'gif') {
      ctx.strokeStyle = fg;
      ctx.lineWidth = Math.max(1, 1.2 * scale);
      ctx.strokeRect(cx - iconSize * 0.9, cy - iconSize * 0.65, iconSize * 1.8, iconSize * 1.3);
      ctx.beginPath();
      ctx.moveTo(cx - iconSize * 0.75, cy + iconSize * 0.5);
      ctx.lineTo(cx - iconSize * 0.2, cy - iconSize * 0.1);
      ctx.lineTo(cx + iconSize * 0.2, cy + iconSize * 0.25);
      ctx.lineTo(cx + iconSize * 0.5, cy - iconSize * 0.05);
      ctx.lineTo(cx + iconSize * 0.75, cy + iconSize * 0.5);
      ctx.stroke();
    } else if (embed.kind === 'video') {
      ctx.fillStyle = 'rgba(255,255,255,0.22)';
      ctx.beginPath();
      ctx.arc(cx, cy, iconSize * 0.75, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = '#ffffff';
      ctx.beginPath();
      ctx.moveTo(cx - iconSize * 0.22, cy - iconSize * 0.34);
      ctx.lineTo(cx + iconSize * 0.4, cy);
      ctx.lineTo(cx - iconSize * 0.22, cy + iconSize * 0.34);
      ctx.closePath();
      ctx.fill();
    } else if (embed.kind === 'audio') {
      ctx.fillStyle = accent;
      const bars = 9;
      const barW = Math.max(1.5, (ew * 0.45) / (bars * 1.8));
      const startX = cx - (bars * barW * 1.7) / 2;
      for (let i = 0; i < bars; i += 1) {
        const hFactor = 0.35 + 0.65 * Math.abs(Math.sin(i * 1.1 + 0.5));
        const bh = iconSize * 1.4 * hFactor;
        ctx.fillRect(startX + i * barW * 1.7, cy - bh / 2, barW, bh);
      }
    } else if (embed.kind === 'pdf' || embed.kind === 'document') {
      const dw = iconSize * 1.15;
      const dh = iconSize * 1.4;
      ctx.strokeStyle = fg;
      ctx.lineWidth = Math.max(1, 1.1 * scale);
      ctx.strokeRect(cx - dw / 2, cy - dh / 2, dw, dh);
      ctx.beginPath();
      ctx.moveTo(cx - dw * 0.3, cy - dh * 0.15); ctx.lineTo(cx + dw * 0.3, cy - dh * 0.15);
      ctx.moveTo(cx - dw * 0.3, cy + dh * 0.08); ctx.lineTo(cx + dw * 0.3, cy + dh * 0.08);
      ctx.moveTo(cx - dw * 0.3, cy + dh * 0.3); ctx.lineTo(cx + dw * 0.12, cy + dh * 0.3);
      ctx.stroke();
    } else if (embed.kind === 'math') {
      ctx.fillStyle = fg;
      ctx.font = `italic 600 ${Math.max(10, 14 * scale).toFixed(1)}px ${SERIF}`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      const formatted = formatLatexForCanvas(embed.latex || embed.title || 'f(x) = ∑ xₙ');
      ctx.fillText(formatted.slice(0, 36), cx, cy);
    } else if (embed.kind === 'diagram') {
      paintDiagramPreview(ctx, embed.diagramSpec, ex, ey, ew, eh, cx, cy, iconSize, accent, fg, scale);
    } else if (embed.kind === 'link') {
      ctx.strokeStyle = accent;
      ctx.lineWidth = Math.max(1.2, 1.4 * scale);
      ctx.beginPath();
      ctx.arc(cx - iconSize * 0.25, cy, iconSize * 0.35, Math.PI * 0.5, Math.PI * 1.5);
      ctx.arc(cx + iconSize * 0.25, cy, iconSize * 0.35, -Math.PI * 0.5, Math.PI * 0.5);
      ctx.stroke();
    }

    paintEmbedChrome(ctx, embed, ex, ey, ew, eh, paper, scale, embedInnerRect(embed, ex, ey, ew, eh));

    // Top-left kind badge
    const badgeFont = Math.max(6.5, 7.5 * scale);
    ctx.font = `700 ${badgeFont.toFixed(1)}px ${SANS}`;
    ctx.fillStyle = accent;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'top';
    ctx.fillText(embed.kind.toUpperCase(), ex + 7 * scale, ey + 6 * scale);

    // Title / caption footer
    const label = embed.title || embed.caption || embed.url || (embed.targetPage ? `Page ${embed.targetPage}` : '');
    if (label) {
      const labelFont = Math.max(7, 9 * scale);
      ctx.font = `500 ${labelFont.toFixed(1)}px ${SANS}`;
      ctx.fillStyle = fg;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'bottom';
      let display = label;
      const maxW = Math.max(16, ew - 14 * scale);
      while (display.length > 1 && ctx.measureText(display).width > maxW) {
        display = `${display.slice(0, -2)}…`;
      }
      ctx.fillText(display, cx, ey + eh - 6 * scale);
    }

    ctx.restore();
  }

  function formatLatexForCanvas(latex) {
    return String(latex || '')
      .replace(/\\frac\{([^}]+)\}\{([^}]+)\}/g, '($1)/($2)')
      .replace(/\\sqrt\{([^}]+)\}/g, '√($1)')
      .replace(/\\sum/g, '∑')
      .replace(/\\int/g, '∫')
      .replace(/\\prod/g, '∏')
      .replace(/\\alpha/g, 'α')
      .replace(/\\beta/g, 'β')
      .replace(/\\gamma/g, 'γ')
      .replace(/\\theta/g, 'θ')
      .replace(/\\pi/g, 'π')
      .replace(/\\sigma/g, 'σ')
      .replace(/\\omega/g, 'ω')
      .replace(/\\infty/g, '∞')
      .replace(/\\le/g, '≤')
      .replace(/\\ge/g, '≥')
      .replace(/\\neq/g, '≠')
      .replace(/\\pm/g, '±')
      .replace(/\\times/g, '×')
      .replace(/\\cdot/g, '·')
      .replace(/\\to/g, '→')
      .replace(/\^2\b/g, '²')
      .replace(/\^3\b/g, '³')
      .replace(/\s+/g, ' ')
      .trim();
  }

  function paintDiagramPreview(ctx, specText, ex, ey, ew, eh, cx, cy, iconSize, accent, fg, scale) {
    let parsed = null;
    if (specText && String(specText).trim().startsWith('{')) {
      try { parsed = JSON.parse(specText); } catch (_) { parsed = null; }
    }
    const nodes = parsed && Array.isArray(parsed.nodes) ? parsed.nodes.slice(0, 12) : null;
    if (!nodes || !nodes.length) {
      const bw = iconSize * 0.9;
      const bh = iconSize * 0.45;
      ctx.strokeStyle = accent;
      ctx.lineWidth = Math.max(1, 1.1 * scale);
      ctx.strokeRect(cx - bw * 1.2, cy - bh / 2, bw, bh);
      ctx.strokeRect(cx + bw * 0.2, cy - bh / 2, bw, bh);
      ctx.beginPath();
      ctx.moveTo(cx - bw * 0.2, cy);
      ctx.lineTo(cx + bw * 0.2, cy);
      ctx.stroke();
      return;
    }

    const xs = nodes.map((n) => Number(n.x) || 0);
    const ys = nodes.map((n) => Number(n.y) || 0);
    const minX = Math.min(...xs);
    const maxX = Math.max(...xs, minX + 1);
    const minY = Math.min(...ys);
    const maxY = Math.max(...ys, minY + 1);
    const padX = Math.max(14, ew * 0.14);
    const padY = Math.max(16, eh * 0.22);
    const innerW = Math.max(10, ew - padX * 2);
    const innerH = Math.max(10, eh - padY * 2);
    const pos = {};
    const nodeW = Math.max(16, Math.min(44 * scale, innerW * 0.28));
    const nodeH = Math.max(10, Math.min(20 * scale, innerH * 0.28));

    nodes.forEach((n, idx) => {
      const nx = ex + padX + ((Number(n.x) || 0) - minX) / Math.max(1, maxX - minX) * Math.max(1, innerW - nodeW) + nodeW / 2;
      const ny = ey + padY + ((Number(n.y) || 0) - minY) / Math.max(1, maxY - minY) * Math.max(1, innerH - nodeH) + nodeH / 2;
      pos[String(n.id || idx)] = { x: nx, y: ny, label: String(n.label || n.id || '') };
    });

    const edges = Array.isArray(parsed.edges) ? parsed.edges.slice(0, 24) : [];
    ctx.strokeStyle = accent;
    ctx.lineWidth = Math.max(0.8, 1 * scale);
    ctx.beginPath();
    for (const e of edges) {
      const a = pos[String(e.from)];
      const b = pos[String(e.to)];
      if (!a || !b) continue;
      ctx.moveTo(a.x, a.y);
      ctx.lineTo(b.x, b.y);
    }
    ctx.stroke();

    const lblFont = Math.max(5.5, 7 * scale);
    ctx.font = `500 ${lblFont.toFixed(1)}px ${SANS}`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    for (const id of Object.keys(pos)) {
      const p = pos[id];
      roundRectPath(ctx, p.x - nodeW / 2, p.y - nodeH / 2, nodeW, nodeH, 3 * scale);
      ctx.fillStyle = fg === '#f8fafc' ? 'rgba(20, 30, 44, 0.9)' : 'rgba(255, 255, 255, 0.92)';
      ctx.fill();
      ctx.strokeStyle = accent;
      ctx.stroke();
      if (p.label) {
        ctx.fillStyle = fg;
        ctx.fillText(p.label.slice(0, 10), p.x, p.y);
      }
    }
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
  function paintStrokes(ctx, page, width, height) {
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
      } else if (stroke.tool === 'highlighter' || stroke.tool === 'highlight') {
        ctx.globalAlpha = Math.min(0.45, stroke.opacity * 0.36);
        ctx.lineWidth = base * 5.2;
      } else if (Array.isArray(stroke.pressures) && stroke.pressures.length === stroke.points.length) {
        const mult = stroke.tool === 'brush' ? 1.8 : 1.0;
        ctx.globalAlpha = stroke.tool === 'brush' ? stroke.opacity * 0.85 : stroke.opacity;
        for (let i = 1; i < stroke.points.length; i += 1) {
          const p0 = stroke.points[i - 1];
          const p1 = stroke.points[i];
          const pr = (stroke.pressures[i - 1] + stroke.pressures[i]) * 0.5;
          ctx.lineWidth = Math.max(0.5, base * mult * (0.4 + pr * 0.9));
          ctx.beginPath();
          ctx.moveTo(p0[0] * width, p0[1] * height);
          ctx.lineTo(p1[0] * width, p1[1] * height);
          ctx.stroke();
        }
        continue;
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
    const library = SB();
    for (const sticker of page.stickers) {
      // New decorative assets paint through the library; legacy stickers keep
      // the original primitive painter so an old journal still looks the same.
      if (library && typeof library.paint === 'function' && (sticker.assetId || sticker.w != null || sticker.h != null || DECORATIVE_KINDS.has(sticker.kind))) {
        library.paint(ctx, sticker, { width, height });
        if (sticker.caption) {
          const cw = Math.max(20, (sticker.w || 0.16) * width);
          ctx.save();
          ctx.globalAlpha = 0.75;
          ctx.fillStyle = page.paper.ink;
          ctx.font = '500 ' + Math.max(6, width * 0.016).toFixed(1) + 'px ' + SANS;
          ctx.textAlign = 'center';
          ctx.textBaseline = 'top';
          const cx = clamp(sticker.x, 0, 1, 0.5) * width;
          const cy = clamp(sticker.y, 0, 1, 0.5) * height + ((sticker.h || 0.1) * width) / 2 + 2;
          let label = String(sticker.caption);
          while (label.length > 1 && ctx.measureText(label).width > cw) label = label.slice(0, -2) + '…';
          ctx.fillText(label, cx, cy);
          ctx.restore();
        }
        continue;
      }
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
   * @returns {{ page: object, layout: object }} the geometry that was drawn
   */
  function draw(ctx, options = {}) {
    const width = Math.max(1, Math.round(options.width || 420));
    const height = Math.max(1, Math.round(options.height || 595));
    const page = resolvePage(options.page || {}, options.index || 0, options.journal || null, options);

    paintPaper(ctx, page, width, height, options);
    paintRuling(ctx, page, width, height);

    // Independent paper sheets sit under the page's own content. They are
    // additive: an untouched page has none and paints exactly as before.
    const scrapbook = SB();
    if (scrapbook && typeof scrapbook.drawPaperLayers === 'function' && Array.isArray(page.layers) && page.layers.length) {
      scrapbook.drawPaperLayers(ctx, page, width, height, { darkened: isDarkPaper(page.paper) });
    }

    const layout = layoutText(ctx, page, width, height);

    // Collect layered objects and sort by zIndex (stable tie-break by order)
    const layers = [];
    let seq = 0;

    for (const hl of (page.highlights || [])) {
      layers.push({ z: hl.zIndex || 6, seq: seq += 1, paint: () => paintHighlight(ctx, hl, width, height) });
    }
    if (options.text !== false) {
      for (const line of layout.blocks) {
        layers.push({ z: line.block.zIndex || 10, seq: seq += 1, paint: () => paintTextBlock(ctx, line, page.paper, width) });
      }
    }
    for (const table of page.tables) {
      layers.push({ z: table.zIndex || 10, seq: seq += 1, paint: () => paintTable(ctx, table, page.paper, width, height) });
    }
    for (const shape of page.shapes) {
      layers.push({ z: shape.zIndex || 12, seq: seq += 1, paint: () => paintShape(ctx, shape, page.paper, width, height) });
    }
    for (const embed of page.embeds) {
      layers.push({ z: embed.zIndex || 15, seq: seq += 1, paint: () => paintEmbed(ctx, embed, page.paper, width, height, options) });
    }
    for (const note of page.stickyNotes) {
      layers.push({ z: note.zIndex || 20, seq: seq += 1, paint: () => paintStickyNote(ctx, note, width, height) });
    }
    for (const ann of (page.annotations || [])) {
      layers.push({ z: ann.zIndex || 22, seq: seq += 1, paint: () => paintAnnotation(ctx, ann, page.paper, width, height) });
    }

    layers.sort((a, b) => (a.z - b.z) || (a.seq - b.seq));
    for (const item of layers) item.paint();

    paintStickers(ctx, page, width, height);
    if (options.ink !== false) paintStrokes(ctx, page, width, height);
    if (options.furniture !== false) paintFurniture(ctx, page, width, height, options.index || 0);

    // A faint inner shadow on the bound edge reads as paper curving into the
    // gutter. The flip engine draws the moving shadow; this is the resting one.
    if (options.edge !== false) {
      const edge = ctx.createLinearGradient(0, 0, Math.max(10, width * 0.07), 0);
      edge.addColorStop(0, isDarkPaper(page.paper) ? 'rgba(0,0,0,0.28)' : 'rgba(0,0,0,0.1)');
      edge.addColorStop(1, 'rgba(0,0,0,0)');
      ctx.fillStyle = edge;
      ctx.fillRect(0, 0, Math.max(10, width * 0.07), height);
    }

    return { page, layout };
  }

  /** Page text as one searchable string, in the order it is drawn. */
  function pageText(page) {
    const model = resolvePage(page, 0, null);
    const parts = [model.decorations.header];
    for (const block of model.text) parts.push(block.text);
    for (const table of model.tables) {
      for (const row of table.rows) {
        for (const cell of row) parts.push(cell);
      }
    }
    for (const note of model.stickyNotes) parts.push(note.text);
    for (const ann of (model.annotations || [])) parts.push(ann.text);
    for (const hl of (model.highlights || [])) parts.push(hl.text);
    for (const embed of model.embeds) {
      if (embed.title) parts.push(embed.title);
      if (embed.caption) parts.push(embed.caption);
      if (embed.latex) parts.push(embed.latex);
      if (embed.url) parts.push(embed.url);
    }
    parts.push(model.decorations.footer);
    return parts.filter(Boolean).join(' ').replace(/\s+/g, ' ').trim();
  }

  const API = { draw, layoutText, paintText, pageText, seeded, fontFor, SERIF, SANS, MONO, FONT_FAMILIES, CALLOUT_TONES };
  if (typeof window !== 'undefined') window.JournalPageRenderer = API;
  if (typeof module !== 'undefined' && module.exports) module.exports = API;
})();
