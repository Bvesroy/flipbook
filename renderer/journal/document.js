/* ============================================================================
   Journal document adapter.

   A journal is not a PDF, but the reader does not need to know that. This file
   presents a journal through the exact slice of the pdf.js document interface
   the reader uses —

     document.numPages
     document.getPage(n) -> { getViewport, render, getTextContent, cleanup }

   — so DocumentRegistry parses it, DocumentPane draws it with page-flip, the
   text layer makes it selectable, and the highlight engine annotates it,
   without one conditional in those files about what kind of document it is.

   Geometry is expressed in journal page units (the format width/height) with the
   same bottom-left origin pdf.js uses, and `getViewport` maps that to CSS pixels
   exactly as pdf.js does. That is what keeps text-layer alignment and highlight
   geometry correct for journals and PDFs alike.
   ========================================================================== */
(() => {
  'use strict';

  const Model = typeof window !== 'undefined' && window.JournalModel ? window.JournalModel : require('./model.js');
  const Renderer =
    typeof window !== 'undefined' && window.JournalPageRenderer ? window.JournalPageRenderer : require('./page-renderer.js');

  const STYLE_FALLBACKS = {
    callout: { scale: 0.96, weight: '400', family: 'sans', leading: 1.5 },
    code: { scale: 0.88, weight: '400', family: 'mono', leading: 1.45 },
    math: { scale: 1.04, weight: '400', family: 'serif', leading: 1.45 },
    handwriting: { scale: 1.08, weight: '400', family: 'handwriting-caveat', leading: 1.5 }
  };

  function resolveStyle(style) {
    return (Model.TEXT_STYLES && Model.TEXT_STYLES[style]) || STYLE_FALLBACKS[style] || Model.TEXT_STYLES.body;
  }

  function cssFontFamily(familyKey) {
    if (Renderer.FONT_FAMILIES && Renderer.FONT_FAMILIES[familyKey]) return Renderer.FONT_FAMILIES[familyKey];
    if (familyKey === 'serif') return 'Georgia, serif';
    if (familyKey === 'mono') return 'Menlo, Monaco, Consolas, monospace';
    return 'Arial, sans-serif';
  }

  /** A measuring context. The browser has one; tests can pass their own. */
  function defaultMeasure() {
    if (typeof document === 'undefined') {
      // An approximation is only used outside a browser. It keeps layout
      // deterministic (so tests can assert positions) without pretending to be
      // typographically exact. The second argument is a font string, exactly as
      // it is for a canvas context, so the pixel size is read back out of it.
      return (str, font) => {
        const match = String(font || '').match(/([0-9.]+)px/);
        const px = match ? Number(match[1]) : 14;
        return String(str).length * px * 0.52;
      };
    }
    let ctx = null;
    return (str, font) => {
      if (!ctx) ctx = document.createElement('canvas').getContext('2d');
      ctx.font = font;
      const m = ctx.measureText(String(str));
      return m && Number.isFinite(m.width) ? m.width : String(str).length * 10;
    };
  }

  function wrapWith(measure, text, font, maxWidth) {
    const lines = [];
    for (const paragraph of String(text).split(/\n/)) {
      if (!paragraph) {
        lines.push('');
        continue;
      }
      let line = '';
      for (const word of paragraph.split(/\s+/)) {
        const candidate = line ? `${line} ${word}` : word;
        if (!line || measure(candidate, font) <= maxWidth) line = candidate;
        else {
          lines.push(line);
          line = word;
        }
      }
      if (line) lines.push(line);
    }
    return lines;
  }

  /**
   * Lay a page out in page units. The page renderer scales everything linearly
   * with width, so one canonical layout at the page's own width is valid at
   * every zoom and for every thumbnail.
   */
  function layoutPage(page, format, measure) {
    const width = format.width;
    const height = format.height;
    const paper = page.paper;
    const scale = width / 420;
    const margin = Math.min(width * 0.42, Math.max(12, paper.margin * scale));
    const contentWidth = Math.max(24, width - margin * 2);
    const top = Math.max(16, height * 0.075);
    const bottom = height - Math.max(16, height * 0.075);

    const lines = [];
    let flowY = top;
    (page.text || []).forEach((block, blockIndex) => {
      const def = resolveStyle(block.style);
      const sizePx = Math.max(6, (block.size || 14) * scale * (def.scale || 1));
      const familyKey = block.fontFamily || def.family;
      const font = `${def.weight} ${sizePx.toFixed(1)}px ${cssFontFamily(familyKey)}`;
      const relW = block.w != null ? block.w : block.width;
      const blockWidth = Math.max(40, contentWidth * (relW == null ? 1 : relW));
      const x = block.x == null ? margin : margin + (contentWidth - blockWidth) * block.x;
      const y = block.y == null ? Math.max(flowY, top) : Math.min(bottom - sizePx, Math.max(top / 2, height * block.y));

      const isBoxed = block.style === 'callout' || block.style === 'code';
      const padX = isBoxed ? 10 * scale : 0;
      const padY = isBoxed ? 8 * scale : 0;
      const calloutHeaderH = block.style === 'callout' ? sizePx * 1.15 : 0;
      const listIndent = block.listKind ? sizePx * 1.35 : (block.style === 'quote' ? 10 * scale : 0);

      const textOriginX = x + padX + listIndent;
      const textAvailW = Math.max(24, blockWidth - padX * 2 - listIndent);
      const wrapped = wrapWith(measure, block.text, font, textAvailW);
      const leading = sizePx * (def.leading || 1.4);
      const blockHeight = wrapped.length * leading + padY * 2 + calloutHeaderH;

      let baseline = y + padY + calloutHeaderH + sizePx * 0.82;
      wrapped.forEach((text, lineIndex) => {
        const advance = measure(text, font);
        const align = block.align || 'left';
        let left = textOriginX;
        if (align === 'center') left = textOriginX + (textAvailW - advance) / 2;
        else if (align === 'right') left = textOriginX + textAvailW - advance;
        lines.push({
          str: lineIndex === wrapped.length - 1 ? text : `${text} `,
          text,
          left,
          baseline,
          right: left + advance,
          size: sizePx,
          style: block.style,
          fontFamily: familyKey,
          blockIndex,
          font,
          hasEOL: lineIndex === wrapped.length - 1
        });
        baseline += leading;
      });
      flowY = y + blockHeight + leading * 0.45;
    });

    // Include table cell text in layout for text selection and in-page search
    (page.tables || []).forEach((table, tableIndex) => {
      const rows = Array.isArray(table.rows) ? table.rows : [];
      const rowCount = rows.length;
      const colCount = rows.reduce((m, r) => Math.max(m, Array.isArray(r) ? r.length : 0), 0);
      if (!rowCount || !colCount) return;
      const bx = (table.x != null ? table.x : 0.1) * width;
      const by = (table.y != null ? table.y : 0.18) * height;
      const bw = (table.w != null ? table.w : 0.8) * width;
      const bh = (table.h != null ? table.h : 0.24) * height;
      const rowH = bh / rowCount;
      const colW = bw / colCount;
      const fontSize = Math.max(7, Math.min(13 * scale, rowH * 0.45));
      const pad = Math.max(3, 5 * scale);
      const font = `400 ${fontSize.toFixed(1)}px Arial, sans-serif`;

      rows.forEach((row, r) => {
        if (!Array.isArray(row)) return;
        row.forEach((cell, c) => {
          const text = cell == null ? '' : String(cell).trim();
          if (!text) return;
          const left = bx + c * colW + pad;
          const baseline = by + (r + 0.5) * rowH + fontSize * 0.35;
          const advance = measure(text, font);
          lines.push({
            str: c === colCount - 1 ? text : `${text} `,
            text,
            left,
            baseline,
            right: left + advance,
            size: fontSize,
            style: 'body',
            fontFamily: 'sans',
            blockIndex: `tbl_${tableIndex}_${r}_${c}`,
            font,
            hasEOL: c === colCount - 1
          });
        });
      });
    });

    // Include sticky note text
    (page.stickyNotes || []).forEach((note, noteIndex) => {
      if (!note || !note.text) return;
      const nx = (note.x != null ? note.x : 0.6) * width;
      const ny = (note.y != null ? note.y : 0.15) * height;
      const nw = (note.w != null ? note.w : 0.26) * width;
      const pad = Math.max(6, 9 * scale);
      const fontSize = Math.max(7.5, 11 * scale);
      const font = `400 ${fontSize.toFixed(1)}px Arial, sans-serif`;
      const wrapped = wrapWith(measure, note.text, font, Math.max(16, nw - pad * 2));
      const leading = fontSize * 1.32;
      let baseline = ny + pad + fontSize * 0.85;
      wrapped.forEach((text, lineIndex) => {
        const advance = measure(text, font);
        lines.push({
          str: lineIndex === wrapped.length - 1 ? text : `${text} `,
          text,
          left: nx + pad,
          baseline,
          right: nx + pad + advance,
          size: fontSize,
          style: 'handwriting',
          fontFamily: 'handwriting-kalam',
          blockIndex: `note_${noteIndex}`,
          font,
          hasEOL: lineIndex === wrapped.length - 1
        });
        baseline += leading;
      });
    });

    // Include embed metadata text (title, caption, latex, url)
    (page.embeds || []).forEach((embed, embedIndex) => {
      if (!embed) return;
      const parts = [embed.title, embed.caption, embed.latex, embed.url].filter(Boolean);
      if (!parts.length) return;
      const ex = (embed.x != null ? embed.x : 0.15) * width;
      const ey = (embed.y != null ? embed.y : 0.25) * height;
      const eh = (embed.h != null ? embed.h : 0.28) * height;
      const fontSize = Math.max(7, 9 * scale);
      const font = `500 ${fontSize.toFixed(1)}px Arial, sans-serif`;
      const text = parts.join(' ');
      const advance = measure(text, font);
      lines.push({
        str: text,
        text,
        left: ex + 7 * scale,
        baseline: ey + eh - 6 * scale,
        right: ex + 7 * scale + advance,
        size: fontSize,
        style: 'caption',
        fontFamily: 'sans',
        blockIndex: `emb_${embedIndex}`,
        font,
        hasEOL: true
      });
    });

    return { width, height, margin, top, bottom, lines };
  }

  function createJournalDocument(journal, options = {}) {
    const doc = journal && typeof journal === 'object' ? journal : {};
    const pages = Array.isArray(doc.pages) && doc.pages.length ? doc.pages : [{}];
    const format = Model.formatOf(doc.format);
    const measure = options.measure || defaultMeasure();
    const layouts = new Map();

    function pageModelAt(index) {
      const raw = pages[index] || {};
      const model = Model.pageModel(raw, index, doc);
      return {
        ...model,
        tables: Array.isArray(model.tables) ? model.tables : (Array.isArray(raw.tables) ? raw.tables : []),
        stickyNotes: Array.isArray(model.stickyNotes) ? model.stickyNotes : (Array.isArray(raw.stickyNotes) ? raw.stickyNotes : []),
        shapes: Array.isArray(model.shapes) ? model.shapes : (Array.isArray(raw.shapes) ? raw.shapes : []),
        embeds: Array.isArray(model.embeds) ? model.embeds : (Array.isArray(raw.embeds) ? raw.embeds : [])
      };
    }

    function layoutAt(index) {
      if (!layouts.has(index)) layouts.set(index, layoutPage(pageModelAt(index), format, measure));
      return layouts.get(index);
    }

    function getViewport(scale = 1, pageIndex = 0) {
      const s = Math.max(0.05, Number(scale) || 1);
      const width = format.width;
      const height = format.height;
      return {
        width: width * s,
        height: height * s,
        scale: s,
        rotation: 0,
        pageNumber: pageIndex + 1,
        offsetX: 0,
        offsetY: 0,
        // pdf.js's standard un-rotated viewport: page space has a bottom-left
        // origin, CSS space a top-left one.
        transform: [s, 0, 0, -s, 0, height * s],
        clone(overrides = {}) {
          return { ...this, ...overrides };
        },
        convertToViewportPoint(x, y) {
          return [x * s, (height - y) * s];
        },
        convertToPdfPoint(x, y) {
          return [x / s, height - y / s];
        }
      };
    }

    function textContentFor(index, viewport) {
      const layout = layoutAt(index);
      const styles = {};
      const items = [];
      for (const line of layout.lines) {
        const fontName = `jf_${line.style}_${line.fontFamily || 'default'}`;
        if (!styles[fontName]) {
          const def = resolveStyle(line.style);
          styles[fontName] = {
            fontFamily: cssFontFamily(line.fontFamily || def.family),
            ascent: 0.8,
            descent: -0.2,
            vertical: false
          };
        }
        items.push({
          str: line.str,
          // PDF user space: origin bottom-left, y is the baseline.
          transform: [line.size, 0, 0, line.size, line.left, format.height - line.baseline],
          width: Math.max(0, line.right - line.left - (line.hasEOL ? 0 : line.size * 0.25)),
          height: line.size,
          fontName,
          dir: 'ltr',
          hasEOL: line.hasEOL
        });
      }
      return {
        items,
        styles,
        pageNumber: index + 1,
        viewport: viewport || getViewport(1, index)
      };
    }

    function pageProxy(index) {
      let cleaned = false;
      return {
        pageNumber: index + 1,
        rotate: 0,
        view: [0, 0, format.width, format.height],
        ref: { num: index + 1, gen: 0 },
        getViewport(params = {}) {
          return getViewport(params.scale || 1, index);
        },
        getTextContent() {
          return Promise.resolve(textContentFor(index));
        },
        render(params = {}) {
          const ctx = params.canvasContext;
          const viewport = params.viewport || getViewport(1, index);
          return {
            promise: (async () => {
              if (!ctx) return;
              if (cleaned) return;
              ctx.save();
              Renderer.draw(ctx, {
                page: pages[index] || {},
                index,
                width: viewport.width,
                height: viewport.height,
                journal: doc
              });
              ctx.restore();
            })()
          };
        },
        cleanup() {
          cleaned = true;
        }
      };
    }

    const api = {
      // --- pdf.js document surface -------------------------------------------
      numPages: pages.length,
      getPage(number) {
        const index = Math.max(0, Math.min(pages.length - 1, Math.round(Number(number)) - 1));
        return Promise.resolve(pageProxy(index));
      },
      destroy() {
        layouts.clear();
        return Promise.resolve();
      },
      // --- journal surface ---------------------------------------------------
      kind: 'journal',
      journal: doc,
      pages,
      format,
      pageModelAt,
      layoutAt,
      textContent: textContentFor,
      pageText(index) {
        return Renderer.pageText(pages[index] || {});
      },
      pageLabel(index) {
        return Model.pageLabel(doc, index + 1);
      },
      toc() {
        return Model.tocOf(doc);
      },
      search(query, options = {}) {
        const needle = String(query || '').trim().toLowerCase();
        if (!needle) return [];
        const limit = Number(options.limit) || 200;
        const hits = [];
        for (let i = 0; i < pages.length && hits.length < limit; i += 1) {
          const text = api.pageText(i);
          const haystack = text.toLowerCase();
          let from = 0;
          while (hits.length < limit) {
            const at = haystack.indexOf(needle, from);
            if (at === -1) break;
            const start = Math.max(0, at - 40);
            hits.push({
              page: i + 1,
              index: at,
              excerpt: text.slice(start, at + needle.length + 40),
              at: at - start
            });
            from = at + Math.max(1, needle.length);
          }
        }
        return hits;
      },
      /** Pages whose laid-out text sits inside a rectangle in page units.
       *  Used by the reader to place a search hit without a second layout. */
      searchInPage(index, query) {
        const needle = String(query || '').toLowerCase();
        if (!needle) return [];
        const layout = layoutAt(index);
        return layout.lines
          .filter((line) => line.text.toLowerCase().includes(needle))
          .map((line) => ({ top: format.height - line.baseline, height: line.size, left: line.left, width: line.right - line.left }));
      }
    };

    return api;
  }

  const API = { create: createJournalDocument, layoutPage, defaultMeasure, wrapWith };
  if (typeof window !== 'undefined') window.JournalDocument = API;
  if (typeof module !== 'undefined' && module.exports) module.exports = API;
})();
