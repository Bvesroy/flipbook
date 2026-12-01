/* ============================================================================
   Journal model (renderer half).

   The counterpart of `main/journal/schema.js` and nothing else. The schema
   decides what a journal *is*; `page-renderer.js` decides how it looks. This
   file is the one place that turns a stored page into the values both of them
   use — paper, ruling, ink, text blocks, strokes, stickers, furniture — so a
   page written in the main process and a page edited in the reader are the same
   object to the painter.

   Two rules keep it honest:

     * every value is defaulted and clamped here, so a page that lost a field in
       a crash, an import or an old release still paints instead of throwing;
     * paper presets live here only as *presentation* (background, grain, ruling
       kind and colour). What a journal chooses — type, ink, accent, spacing,
       margin — comes from the schema and is never overwritten.
   ========================================================================== */
(() => {
  'use strict';

  const SCHEMA_VERSION = 1;

  const PAGE_FORMATS = Object.freeze({
    a4: { width: 595, height: 842 },
    a5: { width: 420, height: 595 },
    letter: { width: 612, height: 792 },
    square: { width: 700, height: 700 },
    wide: { width: 900, height: 600 }
  });

  /**
   * Text styles, keyed exactly as the schema spells them.
   *
   * `scale` multiplies the block's own point size, so one style list serves the
   * A5 welcome journal and an A4 notebook without a second table. `family`
   * selects serif or sans in the painter; `leading` is a multiple of the
   * resolved size; `tracking` is extra letter-spacing in ems.
   */
  const TEXT_STYLES = Object.freeze({
    title: { scale: 2.15, weight: '600', family: 'serif', leading: 1.16, italic: false, tracking: -0.01 },
    subtitle: { scale: 1.28, weight: '400', family: 'serif', leading: 1.34, italic: true, tracking: 0 },
    heading: { scale: 1.48, weight: '600', family: 'serif', leading: 1.24, italic: false, tracking: -0.005 },
    h1: { scale: 1.9, weight: '700', family: 'serif', leading: 1.18, italic: false, tracking: -0.01 },
    h2: { scale: 1.48, weight: '600', family: 'serif', leading: 1.24, italic: false, tracking: -0.005 },
    h3: { scale: 1.22, weight: '600', family: 'serif', leading: 1.3, italic: false, tracking: 0 },
    body: { scale: 1, weight: '400', family: 'serif', leading: 1.62, italic: false, tracking: 0 },
    list: { scale: 1, weight: '400', family: 'serif', leading: 1.62, italic: false, tracking: 0 },
    quote: { scale: 1.02, weight: '400', family: 'serif', leading: 1.55, italic: true, tracking: 0 },
    caption: { scale: 0.78, weight: '400', family: 'sans', leading: 1.46, italic: false, tracking: 0.01 },
    date: { scale: 0.84, weight: '400', family: 'sans', leading: 1.3, italic: false, tracking: 0.06 },
    callout: { scale: 0.96, weight: '500', family: 'sans', leading: 1.48, italic: false, tracking: 0 },
    code: { scale: 0.88, weight: '400', family: 'mono', leading: 1.45, italic: false, tracking: 0 },
    math: { scale: 1.05, weight: '400', family: 'serif', leading: 1.4, italic: true, tracking: 0.01 },
    chem: { scale: 1, weight: '400', family: 'mono', leading: 1.5, italic: false, tracking: 0 },
    diagram: { scale: 0.92, weight: '400', family: 'mono', leading: 1.4, italic: false, tracking: 0 },
    ai_note: { scale: 0.95, weight: '400', family: 'sans', leading: 1.54, italic: true, tracking: 0 },
    handwriting: { scale: 1.12, weight: '400', family: 'handwriting-caveat', leading: 1.5, italic: false, tracking: 0.01 }
  });

  const TEXT_STYLE_NAMES = Object.freeze(Object.keys(TEXT_STYLES));
  const FONT_FAMILIES = Object.freeze([
    'serif',
    'sans',
    'mono',
    'handwriting-caveat',
    'handwriting-kalam',
    'handwriting-patrick',
    'handwriting-architect'
  ]);
  const CALLOUT_TONES = Object.freeze(['note', 'tip', 'warn', 'important']);
  const LIST_KINDS = Object.freeze(['bullet', 'numbered', 'check']);
  const TABLE_STYLES = Object.freeze(['default', 'minimal', 'striped', 'bordered', 'scientific']);
  const SHAPE_KINDS = Object.freeze(['arrow', 'circle', 'rect', 'line', 'sketch']);
  const EMBED_KINDS = Object.freeze(['image', 'gif', 'video', 'audio', 'pdf', 'document', 'math', 'diagram', 'link']);
  const THEMES = Object.freeze(['auto', 'light', 'dark', 'scientific']);

  /**
   * Paper appearance. `rule` is what the painter draws over the base colour:
   * 'lines', 'grid', 'dots', 'blueprint', 'scientific' or null for none. Ink
   * and accent fall back to the journal's choices, with per-preset defaults
   * when a paper (like blueprint or black) needs its own contrast.
   */
  const PAPER_PRESETS = Object.freeze({
    plain: { background: '#ffffff', grain: 0.02, rule: null, ruleTone: 0, accent: '#8a6a3f' },
    ruled: { background: '#fdfcf7', grain: 0.12, rule: 'lines', ruleTone: 0.32, accent: '#8a6a3f' },
    lined: { background: '#fdfcf7', grain: 0.12, rule: 'lines', ruleTone: 0.32, accent: '#8a6a3f' },
    dotted: { background: '#fdfcf7', grain: 0.1, rule: 'dots', ruleTone: 0.34, accent: '#8a6a3f' },
    grid: { background: '#ffffff', grain: 0.06, rule: 'grid', ruleTone: 0.3, accent: '#8a6a3f' },
    aged: { background: '#f2e7d0', grain: 0.62, rule: 'lines', ruleTone: 0.34, accent: '#8a6a3f' },
    cream: { background: '#fbf5e6', grain: 0.3, rule: null, ruleTone: 0.28, accent: '#8a6a3f' },
    kraft: { background: '#e6d5ba', grain: 0.56, rule: 'lines', ruleTone: 0.42, accent: '#7a5a36' },
    black: { background: '#15171c', grain: 0.2, rule: null, ruleTone: 0.2, accent: '#8a6a3f', ink: '#ece8df' },
    parchment: { background: '#efe2c6', grain: 0.52, rule: null, ruleTone: 0.26, accent: '#7a5c36' },
    vintage: { background: '#f4ead5', grain: 0.48, rule: 'lines', ruleTone: 0.3, accent: '#8b5e3c' },
    blueprint: { background: '#16365c', grain: 0.14, rule: 'blueprint', ruleTone: 0.34, accent: '#7fb3e6', ink: '#e8f1ff' },
    scientific: { background: '#f9fbfd', grain: 0.05, rule: 'scientific', ruleTone: 0.28, accent: '#3b6e8c' }
  });

  const DARK_THEME_ADAPTABLE_PAPERS = new Set(['plain', 'ruled', 'lined', 'dotted', 'grid', 'cream', 'scientific']);

  const PAPER_TYPES = Object.freeze(Object.keys(PAPER_PRESETS));
  const STROKE_TOOLS = Object.freeze(['pen', 'pencil', 'marker', 'brush', 'highlighter']);
  const DECORATION_TYPES = Object.freeze([
    'header', 'footer', 'pageNumber', 'margin', 'stamp', 'postage', 'sticker',
    'washitape', 'divider', 'polaroid', 'photoborder', 'paperclip', 'bookmark',
    'label', 'arrow', 'illustration', 'botanical', 'star', 'geometric',
    'handwritten', 'custom'
  ]);
  const EMBED_BORDERS = Object.freeze(['none', 'polaroid', 'photo', 'tape', 'stamp']);
  const DIRECTIONS = Object.freeze(['ltr', 'rtl']);

  /** How a page can be presented. A closed vocabulary: an unknown value falls
   *  back to the book, because a reader who asked for a mode we do not have
   *  should get the page-turner rather than an empty surface. */
  const VIEW_MODES = Object.freeze(['book', 'single', 'double', 'scroll', 'grid']);

  /** Flip duration by name, in milliseconds. An unknown name is 'normal' and a
   *  number is clamped, so a stored 0 cannot produce an invisible turn. */
  const FLIP_TIME = Object.freeze({ slow: 900, normal: 500, quick: 360, instant: 160 });
  const FLIP_TIME_MIN = 80;
  const FLIP_TIME_MAX = 2000;

  function flipTime(speed) {
    if (typeof speed === 'number' && Number.isFinite(speed)) {
      return Math.min(FLIP_TIME_MAX, Math.max(FLIP_TIME_MIN, Math.round(speed)));
    }
    const named = FLIP_TIME[String(speed || '')];
    return named == null ? FLIP_TIME.normal : named;
  }

  const clamp = (value, min, max, fallback) => {
    const n = Number(value);
    if (!Number.isFinite(n)) return fallback;
    return Math.min(max, Math.max(min, n));
  };

  const clamp01 = (value, fallback = 0) => clamp(value, 0, 1, fallback);
  const str = (value, max = 20000) => (value == null ? '' : String(value).slice(0, max));

  function hexToRgba(hex, alpha) {
    const raw = String(hex || '').replace('#', '');
    if (!/^[0-9a-f]{6}$/i.test(raw)) return `rgba(70,80,100,${alpha})`;
    const r = parseInt(raw.slice(0, 2), 16);
    const g = parseInt(raw.slice(2, 4), 16);
    const b = parseInt(raw.slice(4, 6), 16);
    return `rgba(${r},${g},${b},${alpha})`;
  }

  // ------------------------------- document --------------------------------

  function formatOf(format) {
    const source = format && typeof format === 'object' ? format : {};
    const preset = PAGE_FORMATS[source.preset] || null;
    return {
      preset: preset ? source.preset : null,
      width: clamp(source.width, 200, 4000, preset ? preset.width : PAGE_FORMATS.a5.width),
      height: clamp(source.height, 200, 4000, preset ? preset.height : PAGE_FORMATS.a5.height)
    };
  }

  /** A paper type's appearance without a journal: what a swatch shows. */
  function paperFor(type, overrides = {}) {
    const kind = PAPER_TYPES.includes(type) ? type : 'ruled';
    const preset = PAPER_PRESETS[kind];
    const theme = THEMES.includes(overrides.theme) ? overrides.theme : 'auto';
    const adaptDark = theme === 'dark' && DARK_THEME_ADAPTABLE_PAPERS.has(kind);
    const defaultBg = adaptDark ? (kind === 'scientific' ? '#141c26' : '#1c1a17') : preset.background;
    const defaultInk = adaptDark ? (kind === 'scientific' ? '#e5edf7' : '#ece6db') : (preset.ink || '#23201c');
    const defaultAccent = adaptDark ? (kind === 'scientific' ? '#6ea8dc' : '#c49a64') : (preset.accent || '#8a6a3f');
    const accent = overrides.accent || defaultAccent;
    return {
      type: kind,
      theme,
      background: overrides.background || defaultBg,
      ink: overrides.ink || defaultInk,
      accent,
      rule: preset.rule,
      ruleTone: preset.ruleTone,
      ruleColor: preset.rule ? hexToRgba(accent, preset.ruleTone) : null,
      grain: preset.grain
    };
  }

  function directionOf(journal) {
    return journal && journal.direction === 'rtl' ? 'rtl' : 'ltr';
  }

  function themeOf(journal) {
    return journal && THEMES.includes(journal.theme) ? journal.theme : 'auto';
  }

  function paperOf(journal) {
    const paper = (journal && journal.paper) || {};
    const type = PAPER_TYPES.includes(paper.type) ? paper.type : 'ruled';
    const preset = PAPER_PRESETS[type];
    return {
      type,
      background: /^#[0-9a-f]{6}$/i.test(String(paper.background || '')) ? paper.background : preset.background,
      ink: /^#[0-9a-f]{6}$/i.test(String(paper.ink || '')) ? paper.ink : (preset.ink || '#23201c'),
      accent: /^#[0-9a-f]{6}$/i.test(String(paper.accent || '')) ? paper.accent : (preset.accent || '#8a6a3f'),
      ruleSpacing: clamp(paper.ruleSpacing, 12, 64, 28),
      margin: clamp(paper.margin, 0, 160, 56),
      texture: clamp(paper.texture, 0, 1, preset.grain),
      grain: preset.grain,
      rule: preset.rule,
      ruleTone: preset.ruleTone
    };
  }

  /**
   * The page as the painter wants it.
   *
   * A stored page carries its own paper copy so a page can differ from the
   * document (a kraft cover, a photograph page). Missing fields fall back to the
   * document's paper rather than to a hard-coded default, which is what makes a
   * hand-built page look like it belongs to its journal.
   */
  function pageModel(page, index = 0, journal = null, options = {}) {
    const source = page && typeof page === 'object' ? page : {};
    const docPaper = paperOf(journal);
    const rawPaper = source.paper && typeof source.paper === 'object' ? source.paper : {};
    const theme = (options && THEMES.includes(options.theme)) ? options.theme : themeOf(journal);
    const scientific = theme === 'scientific';
    // A page's own ruling may be stated only as a background (that is how the
    // welcome journal writes a kraft cover), so the background decides the type
    // when no explicit paper type is present.
    const type = PAPER_TYPES.includes(rawPaper.type)
      ? rawPaper.type
      : PAPER_TYPES.includes(source.background)
        ? source.background
        : docPaper.type;
    const preset = PAPER_PRESETS[type];
    const hexColor = (value, fallback = null) => (/^#[0-9a-f]{6}$/i.test(String(value || '').trim()) ? String(value).trim().toLowerCase() : fallback);

    const hasExplicitBg = /^#[0-9a-f]{6}$/i.test(String(rawPaper.background || ''));
    const hasExplicitInk = /^#[0-9a-f]{6}$/i.test(String(rawPaper.ink || ''));
    const hasExplicitAccent = /^#[0-9a-f]{6}$/i.test(String(rawPaper.accent || ''));

    const paper = {
      type,
      theme,
      background: hasExplicitBg ? rawPaper.background : preset.background,
      ink: hasExplicitInk ? rawPaper.ink : (preset.ink || docPaper.ink),
      accent: hasExplicitAccent ? rawPaper.accent : (preset.accent || docPaper.accent),
      ruleSpacing: clamp(rawPaper.ruleSpacing, 12, 64, docPaper.ruleSpacing),
      margin: clamp(rawPaper.margin, 0, 160, docPaper.margin),
      grain: clamp(rawPaper.texture, 0, 1, preset.grain),
      rule: preset.rule,
      ruleTone: preset.ruleTone,
      ruleColor: null
    };
    paper.ruleColor = preset.rule ? hexToRgba(paper.accent, preset.ruleTone) : null;

    const background = PAPER_TYPES.includes(source.background) ? source.background : type;
    if (background !== type) {
      const override = PAPER_PRESETS[background];
      if (!hasExplicitBg) paper.background = override.background;
      paper.rule = override.rule;
      paper.ruleTone = override.ruleTone;
      if (!hasExplicitAccent && override.accent) {
        paper.accent = override.accent;
      }
      paper.ruleColor = override.rule ? hexToRgba(paper.accent, override.ruleTone) : null;
      paper.grain = Math.max(paper.grain, override.grain);
      if (override.ink && !hasExplicitInk) paper.ink = override.ink;
    }

    if ((theme === 'dark' || scientific) && DARK_THEME_ADAPTABLE_PAPERS.has(background)) {
      if (!hasExplicitBg) paper.background = background === 'scientific' ? '#12171c' : '#1c1a17';
      if (!hasExplicitInk) paper.ink = background === 'scientific' ? '#dfe7ef' : '#ece6db';
      if (!hasExplicitAccent) paper.accent = background === 'scientific' ? '#7f9bb5' : '#c49a64';
      if (paper.rule) paper.ruleColor = hexToRgba(paper.accent, Math.max(0.28, paper.ruleTone));
    }
    // The scientific workspace is a dark research surface, never a neon
    // dashboard: graphite paper, hairline rules, one muted slate accent.
    if (scientific && !hasExplicitAccent) paper.accent = '#7f9bb5';

    const decorations = source.decorations && typeof source.decorations === 'object' ? source.decorations : {};
    const text = (Array.isArray(source.text) ? source.text : [])
      .filter((block) => block && String(block.text == null ? '' : block.text).length)
      .map((block, i) => {
        const rawW = block.w != null ? block.w : block.width;
        const w = rawW == null ? null : clamp(rawW, 0.05, 1, 0.8);
        const rawStyle = String(block.style || '').trim();
        const mappedStyle = rawStyle === 'paragraph' || rawStyle === 'p'
          ? 'body'
          : rawStyle === 'checklist'
            ? 'list'
            : rawStyle;
        const style = TEXT_STYLES[mappedStyle] ? mappedStyle : 'body';
        const listKind = LIST_KINDS.includes(block.listKind)
          ? block.listKind
          : (rawStyle === 'checklist' ? 'check' : (style === 'list' ? 'bullet' : null));
        return {
          id: str(block.id, 64) || `txt_${i}`,
          style,
          text: str(block.text),
          size: clamp(block.size, 6, 96, 14),
          x: block.x == null ? null : clamp01(block.x, 0),
          y: block.y == null ? null : clamp01(block.y, 0),
          width: w,
          w,
          h: block.h == null ? null : clamp(block.h, 0.02, 1, 0.2),
          align: ['left', 'center', 'right', 'justify'].includes(block.align) ? block.align : 'left',
          font: str(block.font, 80) || null,
          fontFamily: FONT_FAMILIES.includes(block.fontFamily) ? block.fontFamily : null,
          color: hexColor(block.color, null),
          rotation: clamp(block.rotation, -180, 180, 0),
          zIndex: Math.round(clamp(block.zIndex, 0, 1000, 10)),
          groupId: str(block.groupId, 64) || null,
          locked: Boolean(block.locked),
          opacity: clamp(block.opacity, 0.05, 1, 1),
          calloutTone: CALLOUT_TONES.includes(block.calloutTone) ? block.calloutTone : 'note',
          listKind,
          checked: Boolean(block.checked),
          sourceRef: block.sourceRef && typeof block.sourceRef === 'object' ? block.sourceRef : null,
          timestamp: block.timestamp ? str(block.timestamp, 40) || null : null,
          aiGenerated: Boolean(block.aiGenerated)
        };
      });

    const strokes = (Array.isArray(source.strokes) ? source.strokes : [])
      .filter((stroke) => stroke && Array.isArray(stroke.points) && stroke.points.length >= 2)
      .map((stroke, i) => {
        const rawTool = stroke.tool === 'highlight' ? 'highlighter' : stroke.tool;
        const points = stroke.points
          .filter((p) => Array.isArray(p) && p.length >= 2)
          .map((p) => [clamp01(p[0], 0), clamp01(p[1], 0)]);
        const pressures = Array.isArray(stroke.pressures) && stroke.pressures.length === stroke.points.length
          ? stroke.pressures.slice(0, points.length).map((pr) => clamp(pr, 0.05, 2, 1))
          : null;
        return {
          id: str(stroke.id, 64) || `str_${i}`,
          tool: STROKE_TOOLS.includes(rawTool) ? rawTool : 'pen',
          color: /^#[0-9a-f]{6}$/i.test(String(stroke.color || '')) ? stroke.color : paper.ink,
          width: clamp(stroke.width, 0.4, 24, 2),
          opacity: clamp(stroke.opacity, 0.05, 1, 1),
          zIndex: Math.round(clamp(stroke.zIndex, 0, 1000, 5)),
          pressures,
          points
        };
      })
      .filter((stroke) => stroke.points.length >= 2);

    const stickers = (Array.isArray(source.stickers) ? source.stickers : [])
      .filter((sticker) => sticker && typeof sticker === 'object')
      .map((sticker, i) => ({
        id: str(sticker.id, 64) || `dec_${i}`,
        kind: DECORATION_TYPES.includes(sticker.kind) ? sticker.kind : 'sticker',
        x: clamp01(sticker.x, 0.5),
        y: clamp01(sticker.y, 0.5),
        size: clamp(sticker.size, 0.02, 1, 0.12),
        w: sticker.w == null ? null : clamp(sticker.w, 0.01, 1, 0.2),
        h: sticker.h == null ? null : clamp(sticker.h, 0.01, 1, 0.14),
        rotation: clamp(sticker.rotation, -180, 180, 0),
        color: /^#[0-9a-f]{6}$/i.test(String(sticker.color || '')) ? sticker.color : null,
        text: str(sticker.text, 120),
        variant: str(sticker.variant, 40) || null,
        assetId: str(sticker.assetId, 128) || null,
        opacity: clamp(sticker.opacity, 0.05, 1, 0.95),
        zIndex: Math.round(clamp(sticker.zIndex, 0, 1000, 30)),
        groupId: str(sticker.groupId, 64) || null,
        locked: Boolean(sticker.locked),
        targetPage: sticker.targetPage == null ? null : Math.round(clamp(sticker.targetPage, 1, 100000, 1)),
        href: str(sticker.href, 2048) || null,
        caption: str(sticker.caption, 300)
      }));

    const tables = (Array.isArray(source.tables) ? source.tables : [])
      .filter((table) => table && typeof table === 'object' && Array.isArray(table.rows))
      .map((table, i) => {
        const rows = table.rows
          .filter((row) => Array.isArray(row))
          .slice(0, 100)
          .map((row) => row.slice(0, 30).map((cell) => str(cell, 1000)));
        if (!rows.length) return null;
        return {
          id: str(table.id, 64) || `tbl_${i}`,
          x: clamp01(table.x, 0.1),
          y: clamp01(table.y, 0.1),
          w: clamp(table.w, 0.05, 1, 0.8),
          h: clamp(table.h, 0.04, 1, 0.25),
          rows,
          headerRow: Boolean(table.headerRow),
          rotation: clamp(table.rotation, -180, 180, 0),
          zIndex: Math.round(clamp(table.zIndex, 0, 1000, 10)),
          groupId: str(table.groupId, 64) || null,
          locked: Boolean(table.locked),
          opacity: clamp(table.opacity, 0.05, 1, 1),
          style: TABLE_STYLES.includes(table.style) ? table.style : 'default'
        };
      })
      .filter(Boolean)
      .slice(0, 50);

    const stickyNotes = (Array.isArray(source.stickyNotes) ? source.stickyNotes : [])
      .filter((note) => note && typeof note === 'object')
      .slice(0, 100)
      .map((note, i) => ({
        id: str(note.id, 64) || `note_${i}`,
        text: str(note.text, 4000),
        color: hexColor(note.color, '#fff3a8'),
        x: clamp01(note.x, 0.15),
        y: clamp01(note.y, 0.15),
        w: clamp(note.w, 0.05, 1, 0.28),
        h: clamp(note.h, 0.05, 1, 0.24),
        rotation: clamp(note.rotation, -180, 180, 0),
        zIndex: Math.round(clamp(note.zIndex, 0, 1000, 20)),
        groupId: str(note.groupId, 64) || null,
        locked: Boolean(note.locked),
        opacity: clamp(note.opacity, 0.05, 1, 1)
      }));

    const shapes = (Array.isArray(source.shapes) ? source.shapes : [])
      .filter((shape) => shape && typeof shape === 'object')
      .slice(0, 500)
      .map((shape, i) => ({
        id: str(shape.id, 64) || `shp_${i}`,
        kind: SHAPE_KINDS.includes(shape.kind) ? shape.kind : 'rect',
        x: clamp01(shape.x, 0.2),
        y: clamp01(shape.y, 0.2),
        w: clamp(shape.w, 0.01, 1, 0.25),
        h: clamp(shape.h, 0.01, 1, 0.2),
        x2: shape.x2 == null ? null : clamp01(shape.x2, 0.5),
        y2: shape.y2 == null ? null : clamp01(shape.y2, 0.5),
        points: Array.isArray(shape.points)
          ? shape.points
              .filter((p) => Array.isArray(p) && p.length >= 2)
              .slice(0, 4000)
              .map((p) => [clamp01(p[0], 0), clamp01(p[1], 0)])
          : [],
        color: hexColor(shape.color, paper.ink),
        fill: hexColor(shape.fill, null),
        strokeWidth: clamp(shape.strokeWidth, 0.5, 24, 2),
        opacity: clamp(shape.opacity, 0.05, 1, 1),
        rotation: clamp(shape.rotation, -180, 180, 0),
        zIndex: Math.round(clamp(shape.zIndex, 0, 1000, 10)),
        groupId: str(shape.groupId, 64) || null,
        locked: Boolean(shape.locked)
      }));

    const embeds = (Array.isArray(source.embeds) ? source.embeds : [])
      .filter((embed) => embed && typeof embed === 'object')
      .slice(0, 100)
      .map((embed, i) => ({
        id: str(embed.id, 64) || `emb_${i}`,
        kind: EMBED_KINDS.includes(embed.kind) ? embed.kind : 'image',
        assetId: str(embed.assetId, 128) || null,
        src: str(embed.src, 4096) || null,
        title: str(embed.title, 200),
        caption: str(embed.caption, 500),
        latex: str(embed.latex, 4000),
        diagramSpec: str(embed.diagramSpec, 10000),
        url: str(embed.url, 2048) || null,
        targetPage: embed.targetPage == null ? null : Math.round(clamp(embed.targetPage, 1, 2000, 1)),
        x: clamp01(embed.x, 0.15),
        y: clamp01(embed.y, 0.15),
        w: clamp(embed.w, 0.04, 1, 0.5),
        h: clamp(embed.h, 0.04, 1, 0.35),
        rotation: clamp(embed.rotation, -180, 180, 0),
        zIndex: Math.round(clamp(embed.zIndex, 0, 1000, 10)),
        opacity: clamp(embed.opacity, 0.05, 1, 1),
        groupId: str(embed.groupId, 64) || null,
        locked: Boolean(embed.locked),
        border: EMBED_BORDERS.includes(embed.border) ? embed.border : 'none',
        crop: embed.crop && typeof embed.crop === 'object'
          ? {
              x: clamp01(embed.crop.x, 0),
              y: clamp01(embed.crop.y, 0),
              w: clamp(embed.crop.w, 0.02, 1, 1),
              h: clamp(embed.crop.h, 0.02, 1, 1)
            }
          : null,
        hotspots: (Array.isArray(embed.hotspots) ? embed.hotspots : [])
          .slice(0, 32)
          .map((h, hi) => (h && typeof h === 'object' ? {
            id: str(h.id, 64) || `hot_${hi}`,
            x: clamp01(h.x, 0.1),
            y: clamp01(h.y, 0.1),
            w: clamp(h.w, 0.01, 1, 0.3),
            h: clamp(h.h, 0.01, 1, 0.2),
            label: str(h.label, 120),
            targetPage: h.targetPage == null ? null : Math.round(clamp(h.targetPage, 1, 100000, 1)),
            url: str(h.url, 2048) || null
          } : null))
          .filter(Boolean),
        linkPage: embed.linkPage == null ? null : Math.round(clamp(embed.linkPage, 1, 100000, 1))
      }));

    const highlights = (Array.isArray(source.highlights) ? source.highlights : [])
      .filter((hl) => hl && typeof hl === 'object')
      .slice(0, 200)
      .map((hl, i) => ({
        id: str(hl.id, 64) || `hl_${i}`,
        x: clamp01(hl.x, 0.1),
        y: clamp01(hl.y, 0.1),
        w: clamp(hl.w, 0.01, 1, 0.3),
        h: clamp(hl.h, 0.01, 1, 0.04),
        color: hexColor(hl.color, '#fde047'),
        opacity: clamp(hl.opacity, 0.05, 1, 0.38),
        rotation: clamp(hl.rotation, -180, 180, 0),
        zIndex: Math.round(clamp(hl.zIndex, 0, 1000, 6)),
        text: str(hl.text, 1000)
      }));

    const annotations = (Array.isArray(source.annotations) ? source.annotations : [])
      .filter((ann) => ann && typeof ann === 'object')
      .slice(0, 200)
      .map((ann, i) => ({
        id: str(ann.id, 64) || `ann_${i}`,
        kind: ['note', 'margin', 'comment', 'pin', 'text'].includes(ann.kind) ? ann.kind : 'note',
        text: str(ann.text, 2000),
        color: hexColor(ann.color, paper.accent || '#8a6a3f'),
        bg: hexColor(ann.bg, null),
        x: clamp01(ann.x, 0.15),
        y: clamp01(ann.y, 0.15),
        w: clamp(ann.w, 0.04, 1, 0.24),
        h: clamp(ann.h, 0.03, 1, 0.1),
        rotation: clamp(ann.rotation, -180, 180, 0),
        zIndex: Math.round(clamp(ann.zIndex, 0, 1000, 22))
      }));

    const layers = (Array.isArray(source.layers) ? source.layers : [])
      .slice(0, 24)
      .filter((layer) => layer && typeof layer === 'object')
      .map((layer, i) => ({
        id: str(layer.id, 64) || `layer_${i}`,
        paper: PAPER_TYPES.includes(layer.paper) ? layer.paper : 'cream',
        x: clamp01(layer.x, 0.04),
        y: clamp01(layer.y, 0.04),
        w: clamp(layer.w, 0.1, 1, 0.92),
        h: clamp(layer.h, 0.1, 1, 0.9),
        rotation: clamp(layer.rotation, -180, 180, 0),
        zIndex: Math.round(clamp(layer.zIndex, 0, 1000, 1)),
        opacity: clamp(layer.opacity, 0.05, 1, 1),
        torn: Boolean(layer.torn),
        tornSeed: Math.round(clamp(layer.tornSeed, 0, 100000, 0)),
        shadow: layer.shadow !== false,
        locked: Boolean(layer.locked)
      }));

    const snap = {
      enabled: !(source.snap && typeof source.snap === 'object' && source.snap.enabled === false),
      size: clamp(source.snap && source.snap.size, 0.002, 0.25, 0.02),
      guides: !(source.snap && typeof source.snap === 'object' && source.snap.guides === false)
    };

    const _ptSrc = (page && typeof page === 'object') ? page : {};
    const _pt = _ptSrc.paperTexture || _ptSrc.textureKey || _ptSrc.pageTexture || (journal && journal.paperTexture) || null;
    let _paperTexture = null;
    if (typeof _pt === 'string' && _pt.trim()) _paperTexture = _pt.trim().slice(0, 120);
    else if (_pt && typeof _pt === 'object') { const _ptKey = String(_pt.pageTexture || _pt.key || _pt.id || _pt.name || '').trim().slice(0, 120); if (_ptKey) _paperTexture = { pageTexture: _ptKey }; }

    return {
      id: str(source.id, 64) || `pg_${index + 1}`,
      number: index + 1,
      background,
      paper,
      paperTexture: _paperTexture,
      textureId: str(source.textureId, 120),
      textureStrength: clamp(source.textureStrength, 0, 100, 100),
      tint: hexColor(source.tint, '') || '',
      grain: source.grain !== false,
      origin: ['hand', 'type', 'mixed', 'import'].includes(source.origin) ? source.origin : 'mixed',
      decorations: {
        header: str(decorations.header, 120),
        footer: str(decorations.footer, 120),
        pageNumbers: decorations.pageNumbers !== false,
        margin: decorations.margin !== false,
        corner: str(decorations.corner, 8),
        showDate: Boolean(decorations.showDate)
      },
      text,
      strokes,
      stickers,
      layers,
      snap,
      tables,
      stickyNotes,
      shapes,
      embeds,
      highlights,
      annotations
    };
  }

  function pagesOf(journal) {
    const pages = journal && Array.isArray(journal.pages) ? journal.pages : [];
    return pages.length ? pages : [{}];
  }

  function pageCount(journal) {
    return pagesOf(journal).length;
  }

  /**
   * The logical page a spread slot shows.
   *
   * A left-to-right book opens cover-first: the odd page sits on the right. A
   * right-to-left book mirrors the pairing while keeping every logical page
   * number exactly as stored, so bookmarks, ink and last-page progress survive a
   * direction change.
   */
  function physicalOrder(journal, leftPage) {
    const count = pageCount(journal);
    const left = clamp(leftPage, 1, count, 1);
    const next = left + 1 <= count ? left + 1 : null;
    if (directionOf(journal) === 'ltr') return [left, next];
    return [next, left];
  }

  /**
   * The page label the chrome shows. A page the contents names is called by its
   * name — a reader looking for "Second Thought" should not have to translate a
   * number — and everything else is "Page n".
   */
  function pageLabel(journal, pageNumber) {
    const n = Math.round(Number(pageNumber));
    if (!Number.isFinite(n) || n < 1) return '';
    const entry = tocOf(journal).find((item) => item && item.page === n && item.title);
    return entry ? entry.title : `Page ${n}`;
  }

  /**
   * Which page indices a spread shows, given the page currently in hand.
   * `book` and `double` pair pages and open cover-first; `single` presents one.
   */
  function spreadOf(pageIndex, mode = 'double', options = {}) {
    const index = Math.max(0, Math.round(Number(pageIndex) || 0));
    if (mode === 'single' || mode === 'book') {
      return { left: index, right: null, spread: [index] };
    }
    const left = index % 2 === 0 ? index : index - 1;
    const pair = options.direction === 'rtl' ? [left + 1, left] : [left, left + 1];
    return { left: pair[0], right: pair[1], spread: pair };
  }

  /** Contents: authored first, then the headings as written on the pages. */
  function tocOf(journal) {
    const authored = (journal && Array.isArray(journal.toc) ? journal.toc : [])
      .filter((entry) => entry && entry.title)
      .map((entry) => ({ page: clamp(entry.page, 1, Math.max(1, pageCount(journal)), 1), title: str(entry.title, 200), level: clamp(entry.level, 1, 4, 1) }));
    if (authored.length) return authored;
    const derived = [];
    pagesOf(journal).forEach((page, index) => {
      const blocks = Array.isArray(page.text) ? page.text : [];
      const heading = blocks.find((block) => ['title', 'subtitle', 'heading', 'h1', 'h2', 'h3', 'date'].includes(block.style));
      if (heading) {
        derived.push({
          page: index + 1,
          title: str(heading.text, 120),
          level: (heading.style === 'title' || heading.style === 'h1') ? 1 : (heading.style === 'h3' ? 3 : 2)
        });
      }
    });
    return derived;
  }

  /** A blank page that belongs to `journal`: its paper, its format, no content. */
  function blankPage(journal, index = pageCount(journal)) {
    const paper = paperOf(journal);
    return {
      id: `pg_${index + 1}_${Math.random().toString(36).slice(2, 7)}`,
      number: index + 1,
      background: paper.type,
      paper: {
        type: paper.type,
        background: paper.background,
        ink: paper.ink,
        accent: paper.accent,
        ruleSpacing: paper.ruleSpacing,
        margin: paper.margin,
        texture: paper.texture
      },
      decorations: { header: '', footer: '', pageNumbers: true, margin: true, corner: '', showDate: false },
      stickers: [],
      text: [],
      strokes: [],
      tables: [],
      stickyNotes: [],
      shapes: [],
      embeds: [],
      highlights: [],
      annotations: [],
      origin: 'type',
      textureId: '',
      textureStrength: 100,
      tint: '',
      binding: 'none',
      grain: true
    };
  }

  /** Every glyph run on a page as one searchable string, in drawing order. */
  function pageText(journal, pageNumber) {
    const pages = pagesOf(journal);
    const index = Math.round(Number(pageNumber)) - 1;
    if (!Number.isFinite(index) || index < 0 || index >= pages.length) return '';
    const model = pageModel(pages[index], index, journal);
    const parts = [
      model.decorations.header,
      ...model.text.map((b) => b.text),
      ...model.tables.flatMap((t) => t.rows.flat()),
      ...model.stickyNotes.map((n) => n.text),
      ...model.annotations.map((a) => a.text),
      ...model.highlights.map((h) => h.text),
      ...model.embeds.flatMap((e) => [e.title, e.caption, e.latex, e.url]),
      model.decorations.footer
    ];
    return parts
      .filter(Boolean)
      .join(' ')
      .replace(/\s+/g, ' ')
      .trim();
  }

  const api = {
    SCHEMA_VERSION,
    PAGE_FORMATS,
    PAPER_TYPES,
    PAPER_PRESETS,
    VIEW_MODES,
    FLIP_TIME,
    flipTime,
    paperFor,
    spreadOf,
    TEXT_STYLES,
    TEXT_STYLE_NAMES,
    FONT_FAMILIES,
    CALLOUT_TONES,
    LIST_KINDS,
    TABLE_STYLES,
    SHAPE_KINDS,
    EMBED_KINDS,
    EMBED_BORDERS,
    THEMES,
    STROKE_TOOLS,
    DECORATION_TYPES,
    DIRECTIONS,
    clamp,
    clamp01,
    hexToRgba,
    formatOf,
    directionOf,
    themeOf,
    paperOf,
    pageModel,
    pagesOf,
    pageCount,
    physicalOrder,
    pageLabel,
    tocOf,
    blankPage,
    pageText
  };

  if (typeof window !== 'undefined') window.JournalModel = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})();
