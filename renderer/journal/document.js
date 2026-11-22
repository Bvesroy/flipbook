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
    for (const paragraph of String(text).split(/\n+/)) {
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
    page.text.forEach((block, blockIndex) => {
      const def = Model.TEXT_STYLES[block.style] || Model.TEXT_STYLES.body;
      const sizePx = Math.max(6, block.size * scale * (def.scale || 1));
      const font = `${def.weight} ${sizePx.toFixed(1)}px ${def.family === 'serif' ? 'Georgia, serif' : 'Arial, sans-serif'}`;
      const blockWidth = Math.max(40, contentWidth * (block.width == null ? 1 : block.width));
      const x = block.x == null ? margin : margin + (contentWidth - blockWidth) * block.x;
      const y = block.y == null ? Math.max(flowY, top) : Math.min(bottom - sizePx, Math.max(top / 2, height * block.y));
      const wrapped = wrapWith(measure, block.text, font, blockWidth);
      const leading = sizePx * (def.leading || 1.4);
      const blockHeight = wrapped.length * leading;

      let baseline = y + sizePx * 0.82;
      wrapped.forEach((text, lineIndex) => {
        const advance = measure(text, font);
        const align = block.align || 'left';
        let left = x;
        if (align === 'center') left = x + (blockWidth - advance) / 2;
        else if (align === 'right') left = x + blockWidth - advance;
        lines.push({
          str: lineIndex === wrapped.length - 1 ? text : `${text} `,
          text,
          left,
          baseline,
          right: left + advance,
          size: sizePx,
          style: block.style,
          blockIndex,
          font,
          hasEOL: lineIndex === wrapped.length - 1
        });
        baseline += leading;
      });
      flowY = y + blockHeight + leading * 0.45;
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
      return Model.pageModel(pages[index] || {}, index, doc);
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
        const fontName = `jf_${line.style}`;
        if (!styles[fontName]) {
          const def = Model.TEXT_STYLES[line.style] || Model.TEXT_STYLES.body;
          styles[fontName] = {
            fontFamily: def.family === 'serif' ? 'Georgia, serif' : 'Arial, sans-serif',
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
                height: viewport.height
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