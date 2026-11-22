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
    body: { scale: 1, weight: '400', family: 'serif', leading: 1.62, italic: false, tracking: 0 },
    list: { scale: 1, weight: '400', family: 'serif', leading: 1.62, italic: false, tracking: 0 },
    quote: { scale: 1.02, weight: '400', family: 'serif', leading: 1.55, italic: true, tracking: 0 },
    caption: { scale: 0.78, weight: '400', family: 'sans', leading: 1.46, italic: false, tracking: 0.01 },
    date: { scale: 0.84, weight: '400', family: 'sans', leading: 1.3, italic: false, tracking: 0.06 }
  });

  const TEXT_STYLE_NAMES = Object.freeze(Object.keys(TEXT_STYLES));

  /**
   * Paper appearance. `rule` is what the painter draws over the base colour:
   * 'lines', 'grid', 'dots' or null for none. Ink and accent are *not* here —
   * those come from the journal, because they are identity, not texture.
   */
  const PAPER_PRESETS = Object.freeze({
    plain: { background: '#ffffff', grain: 0.02, rule: null, ruleTone: 0 },
    ruled: { background: '#fdfcf7', grain: 0.12, rule: 'lines', ruleTone: 0.32 },
    dotted: { background: '#fdfcf7', grain: 0.1, rule: 'dots', ruleTone: 0.34 },
    grid: { background: '#ffffff', grain: 0.06, rule: 'grid', ruleTone: 0.3 },
    aged: { background: '#f2e7d0', grain: 0.62, rule: 'lines', ruleTone: 0.34 },
    cream: { background: '#fbf5e6', grain: 0.3, rule: null, ruleTone: 0.28 },
    kraft: { background: '#e6d5ba', grain: 0.56, rule: 'lines', ruleTone: 0.42 },
    black: { background: '#15171c', grain: 0.2, rule: null, ruleTone: 0.2 }
  });

  const PAPER_TYPES = Object.freeze(Object.keys(PAPER_PRESETS));
  const STROKE_TOOLS = Object.freeze(['pen', 'pencil', 'marker', 'brush']);
  const DECORATION_TYPES = Object.freeze(['header', 'footer', 'pageNumber', 'margin', 'stamp', 'sticker', 'washitape', 'divider']);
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
    const accent = overrides.accent || '#8a6a3f';
    return {
      type: kind,
      background: preset.background,
      ink: overrides.ink || (kind === 'black' ? '#ece8df' : '#23201c'),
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

  function paperOf(journal) {
    const paper = (journal && journal.paper) || {};
    const type = PAPER_TYPES.includes(paper.type) ? paper.type : 'ruled';
    const preset = PAPER_PRESETS[type];
    return {
      type,
      background: /^#[0-9a-f]{6}$/i.test(String(paper.background || '')) ? paper.background : preset.background,
      ink: /^#[0-9a-f]{6}$/i.test(String(paper.ink || '')) ? paper.ink : '#23201c',
      accent: /^#[0-9a-f]{6}$/i.test(String(paper.accent || '')) ? paper.accent : '#8a6a3f',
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
  function pageModel(page, index = 0, journal = null) {
    const source = page && typeof page === 'object' ? page : {};
    const docPaper = paperOf(journal);
    const rawPaper = source.paper && typeof source.paper === 'object' ? source.paper : {};
    // A page's own ruling may be stated only as a background (that is how the
    // welcome journal writes a kraft cover), so the background decides the type
    // when no explicit paper type is present.
    const type = PAPER_TYPES.includes(rawPaper.type)
      ? rawPaper.type
      : PAPER_TYPES.includes(source.background)
        ? source.background
        : docPaper.type;
    const preset = PAPER_PRESETS[type];
    const paper = {
      type,
      background: /^#[0-9a-f]{6}$/i.test(String(rawPaper.background || '')) ? rawPaper.background : preset.background,
      ink: /^#[0-9a-f]{6}$/i.test(String(rawPaper.ink || '')) ? rawPaper.ink : (type === 'black' ? '#ece8df' : docPaper.ink),
      accent: /^#[0-9a-f]{6}$/i.test(String(rawPaper.accent || '')) ? rawPaper.accent : docPaper.accent,
      ruleSpacing: clamp(rawPaper.ruleSpacing, 12, 64, docPaper.ruleSpacing),
      margin: clamp(rawPaper.margin, 0, 160, docPaper.margin),
      grain: clamp(rawPaper.texture, 0, 1, preset.grain),
      rule: preset.rule,
      ruleTone: preset.ruleTone,
      ruleColor: preset.rule ? hexToRgba(docPaper.accent, preset.ruleTone) : null
    };

    const background = PAPER_TYPES.includes(source.background) ? source.background : type;
    if (background !== type) {
      const override = PAPER_PRESETS[background];
      paper.background = override.background;
      paper.rule = override.rule;
      paper.ruleTone = override.ruleTone;
      paper.ruleColor = override.rule ? hexToRgba(paper.accent, override.ruleTone) : null;
      paper.grain = Math.max(paper.grain, override.grain);
      if (background === 'black' && !/^#[0-9a-f]{6}$/i.test(String(rawPaper.ink || ''))) paper.ink = '#ece8df';
    }

    const decorations = source.decorations && typeof source.decorations === 'object' ? source.decorations : {};
    const text = (Array.isArray(source.text) ? source.text : [])
      .filter((block) => block && String(block.text == null ? '' : block.text).length)
      .map((block, i) => ({
        id: str(block.id, 64) || `txt_${i}`,
        style: TEXT_STYLES[block.style] ? block.style : 'body',
        text: str(block.text),
        size: clamp(block.size, 6, 96, 14),
        x: block.x == null ? null : clamp01(block.x, 0),
        y: block.y == null ? null : clamp01(block.y, 0),
        width: block.width == null ? null : clamp(block.width, 0.05, 1, 0.8),
        align: ['left', 'center', 'right', 'justify'].includes(block.align) ? block.align : 'left',
        font: str(block.font, 80) || null
      }));

    const strokes = (Array.isArray(source.strokes) ? source.strokes : [])
      .filter((stroke) => stroke && Array.isArray(stroke.points) && stroke.points.length >= 2)
      .map((stroke, i) => ({
        id: str(stroke.id, 64) || `str_${i}`,
        tool: STROKE_TOOLS.includes(stroke.tool) ? stroke.tool : 'pen',
        color: /^#[0-9a-f]{6}$/i.test(String(stroke.color || '')) ? stroke.color : paper.ink,
        width: clamp(stroke.width, 0.4, 24, 2),
        opacity: clamp(stroke.opacity, 0.05, 1, 1),
        points: stroke.points
          .filter((p) => Array.isArray(p) && p.length >= 2)
          .map((p) => [clamp01(p[0], 0), clamp01(p[1], 0)])
      }))
      .filter((stroke) => stroke.points.length >= 2);

    const stickers = (Array.isArray(source.stickers) ? source.stickers : [])
      .filter((sticker) => sticker && typeof sticker === 'object')
      .map((sticker, i) => ({
        id: str(sticker.id, 64) || `dec_${i}`,
        kind: DECORATION_TYPES.includes(sticker.kind) ? sticker.kind : 'sticker',
        x: clamp01(sticker.x, 0.5),
        y: clamp01(sticker.y, 0.5),
        size: clamp(sticker.size, 0.02, 1, 0.12),
        rotation: clamp(sticker.rotation, -180, 180, 0),
        color: /^#[0-9a-f]{6}$/i.test(String(sticker.color || '')) ? sticker.color : null,
        text: str(sticker.text, 120)
      }));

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
      stickers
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
      const heading = blocks.find((block) => ['title', 'subtitle', 'heading', 'date'].includes(block.style));
      if (heading) {
        derived.push({
          page: index + 1,
          title: str(heading.text, 120),
          level: heading.style === 'title' ? 1 : 2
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
    return [model.decorations.header, ...model.text.map((b) => b.text), model.decorations.footer]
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
    STROKE_TOOLS,
    DECORATION_TYPES,
    DIRECTIONS,
    clamp,
    clamp01,
    hexToRgba,
    formatOf,
    directionOf,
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
