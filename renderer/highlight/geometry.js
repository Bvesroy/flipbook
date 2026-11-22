/**
 * renderer/highlight/geometry.js
 *
 * Glyph-accurate text geometry for the highlighting engine.
 *
 * pdf.js gives one rectangle per *text item* (a run of characters set with one
 * font matrix). Highlighting a phrase inside a long item needs finer grain than
 * that, so this module reconstructs per-character geometry from the item's text
 * matrix and per-character advance widths, then maps everything into a
 * normalised page box (0..1, origin top-left of the displayed page). Normalised
 * geometry is what makes highlights survive zoom, scroll, resize, split view and
 * reopening a document.
 *
 * Nothing here touches the DOM: `measure` is injected, so the same code runs in
 * the renderer (canvas metrics) and in the Node test runner (a synthetic
 * metric table). Rotated text is handled by transforming each character's local
 * baseline/em box through the composed matrix rather than by drawing an
 * axis-aligned rectangle over a line.
 */
(() => {
  'use strict';

  const DEFAULT_ASCENT = 0.78;
  const DEFAULT_DESCENT = 0.22;
  const EPS = 1e-6;
  const MAX_RECTS = 240;

  // 2D affine transform composition, matching pdf.js Util.transform.
  function transform(m1, m2) {
    return [
      m1[0] * m2[0] + m1[2] * m2[1],
      m1[1] * m2[0] + m1[3] * m2[1],
      m1[0] * m2[2] + m1[2] * m2[3],
      m1[1] * m2[2] + m1[3] * m2[3],
      m1[0] * m2[4] + m1[2] * m2[5] + m1[4],
      m1[1] * m2[4] + m1[3] * m2[5] + m1[5]
    ];
  }

  function hyp(a, b) {
    return Math.sqrt(a * a + b * b);
  }

  function clamp(n, lo, hi) {
    return Math.min(hi, Math.max(lo, n));
  }

  /** Character-width ratios used only when no canvas metric is available. */
  const WIDE = /[MWmw@%&]/;
  const NARROW = /[iIjlrtf.,;:'’!|()[\]{}]/;
  const SPACE = /\s/;
  const CJK = /[\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff\uac00-\ud7af]/;
  const WORDCHAR = /[\p{L}\p{N}_'’\-]/u;
  const TERMINAL = /[.!?。！？…]/;

  function estimateRatio(ch) {
    if (SPACE.test(ch)) return 0.3;
    if (CJK.test(ch)) return 0.98;
    if (WIDE.test(ch)) return 0.85;
    if (NARROW.test(ch)) return 0.3;
    if (/[A-Z]/.test(ch)) return 0.62;
    if (/[0-9]/.test(ch)) return 0.55;
    return 0.5;
  }

  /**
   * Per-character advance widths in CSS pixels.
   * `measure(str, font)` returns the rendered width of `str` at `font`; when it
   * is absent (tests, headless) a ratio estimate is used. Either way the array
   * is normalised to `target` so the characters exactly fill the item box pdf.js
   * itself uses, which is what keeps highlight edges on the glyphs.
   */
  function advancesFor(str, em, fontFamily, measure, target) {
    const n = str.length;
    const raw = new Array(n);
    let sum = 0;
    for (let i = 0; i < n; i++) {
      let w = 0;
      if (measure && em > 0) {
        try {
          w = Math.abs(measure(str[i], `${em.toFixed(2)}px ${fontFamily}`) || 0);
        } catch (_) {
          w = 0;
        }
      }
      if (!(w > 0)) w = estimateRatio(str[i]) * em;
      raw[i] = w;
      sum += w;
    }
    if (!(sum > 0)) {
      const even = (target > 0 ? target : n * 0.5 * em) / Math.max(1, n);
      return raw.map(() => even);
    }
    const k = target > 0 ? target / sum : 1;
    return raw.map((w) => w * k);
  }

  /**
   * Matrix + font metrics for one text item.
   *
   * Horizontal text advances along the matrix's x column and ascends along its
   * y column; vertical text (styles[fontName].vertical) is the transpose, which
   * is exactly how pdf.js positions its own text layer.
   */
  function itemMetrics(item, viewport, style) {
    const st = style || {};
    const tx = transform(viewport.transform, item.transform || [1, 0, 0, 1, 0, 0]);
    const vertical = !!st.vertical;
    const along = vertical ? [tx[2], tx[3]] : [tx[0], tx[1]];
    const up = vertical ? [tx[0], tx[1]] : [tx[2], tx[3]];
    const uLen = hyp(along[0], along[1]) || 1;
    const vLen = hyp(up[0], up[1]) || 1;
    const ascent = Number.isFinite(st.ascent) && st.ascent > 0 ? st.ascent : DEFAULT_ASCENT;
    const descent = Number.isFinite(st.descent) ? Math.abs(st.descent) : DEFAULT_DESCENT;
    return {
      tx,
      vertical,
      fontFamily: st.fontFamily || 'sans-serif',
      em: vLen,
      ascent,
      descent,
      ux: along[0] / uLen,
      uy: along[1] / uLen,
      vx: up[0] / vLen,
      vy: up[1] / vLen,
      origin: [tx[4], tx[5]],
      angle: Math.atan2(along[1], along[0]),
      advanceUnits: vertical ? Math.abs(item.height || 0) : Math.abs(item.width || 0)
    };
  }

  /**
   * Build the page glyph index.
   *
   * Returns:
   *   text      concatenation of item strings (identical to the DOM text layer,
   *             so a DOM character offset is a page character offset)
   *   chars     one record per character: baseline point, advance, direction,
   *             em size, ascent/descent
   *   items     one record per text item: string range, metrics, hasEOL
   *   width/height  page box in CSS pixels
   */
  function buildPageIndex(textContent, viewport, opts) {
    const options = opts || {};
    const measure = options.measure || null;
    const scale = Number(viewport && viewport.scale) || 1;
    const width = Number(viewport && viewport.width) || 1;
    const height = Number(viewport && viewport.height) || 1;
    const styles = (textContent && textContent.styles) || {};
    const list = (textContent && textContent.items) || [];

    const chars = [];
    const items = [];
    let text = '';

    for (let i = 0; i < list.length; i++) {
      const raw = list[i];
      if (!raw || raw.str === undefined) continue; // marked-content markers
      const str = String(raw.str);
      const style = styles[raw.fontName] || {};
      const m = itemMetrics(raw, viewport, style);
      const start = text.length;
      text += str;
      const record = {
        index: items.length,
        start,
        end: text.length,
        str,
        hasEOL: !!raw.hasEOL,
        fontName: raw.fontName || '',
        metrics: m
      };
      items.push(record);
      if (!str.length) continue;

      const target = Math.abs(m.advanceUnits) * scale;
      const widths = advancesFor(str, m.em, m.fontFamily, measure, target);
      let cum = 0;
      for (let k = 0; k < str.length; k++) {
        const adv = widths[k];
        chars.push({
          o: start + k,
          itemIndex: record.index,
          ch: str[k],
          adv,
          px: m.origin[0] + cum * m.ux,
          py: m.origin[1] + cum * m.uy,
          ux: m.ux,
          uy: m.uy,
          vx: m.vx,
          vy: m.vy,
          em: m.em,
          asc: m.ascent,
          desc: m.descent,
          angle: m.angle
        });
        cum += adv;
      }
    }

    return {
      pageNumber: Number(viewport && viewport.pageNumber) || 1,
      width,
      height,
      scale,
      rotation: Number(viewport && viewport.rotation) || 0,
      text,
      items,
      chars,
      _logical: null
    };
  }

  // --------------------------- logical text ---------------------------------

  /**
   * A virtual text view with separators derived from geometry.
   *
   * PDFs frequently carry no space character between items ("the" + "cat"), so
   * word and sentence detection cannot rely on the raw string. This view inserts
   * a synthetic space/newline between items when the ink gap says so, while
   * remembering the source offset of every real character, so results convert
   * back to exact page offsets.
   */
  function logicalText(index) {
    if (index._logical) return index._logical;
    const chars = index.chars;
    let out = '';
    const src = [];
    let prev = null;
    for (let i = 0; i < chars.length; i++) {
      const c = chars[i];
      if (prev) {
        const crossItem = c.itemIndex !== prev.itemIndex || c.o !== prev.o + 1;
        if (crossItem) {
          const prevEndX = prev.px + prev.adv * prev.ux;
          const prevEndY = prev.py + prev.adv * prev.uy;
          // Signed distance between successive baselines, measured along the
          // previous character's ascent direction (screen space).
          const lineDelta = (c.px - prevEndX) * prev.vx + (c.py - prevEndY) * prev.vy;
          const gapAlong = (c.px - prevEndX) * prev.ux + (c.py - prevEndY) * prev.uy;
          const em = Math.max(1, prev.em);
          if (lineDelta > 0.5 * em) {
            const breaks = lineDelta > 1.45 * em ? '\n\n' : '\n';
            out += breaks;
            for (let k = 0; k < breaks.length; k++) src.push(-1);
          } else if (gapAlong > 0.28 * em) {
            out += ' ';
            src.push(-1);
          }
        }
      }
      out += c.ch;
      src.push(c.o);
      prev = c;
    }
    index._logical = { text: out, src };
    return index._logical;
  }

  function logicalIndexForSource(logical, offset) {
    let lo = 0;
    let hi = logical.src.length - 1;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (logical.src[mid] < offset) lo = mid + 1;
      else hi = mid;
    }
    return lo;
  }

  function sourceForLogical(logical, i) {
    for (let k = i; k < logical.src.length; k++) if (logical.src[k] >= 0) return logical.src[k];
    for (let k = i; k >= 0; k--) if (logical.src[k] >= 0) return logical.src[k];
    return 0;
  }

  function charAt(index, offset) {
    const chars = index.chars;
    let lo = 0;
    let hi = chars.length - 1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      const o = chars[mid].o;
      if (o === offset) return chars[mid];
      if (o < offset) lo = mid + 1;
      else hi = mid - 1;
    }
    return null;
  }

  function charNear(index, offset) {
    const c = charAt(index, offset);
    if (c) return c;
    const chars = index.chars;
    if (!chars.length) return null;
    return chars[clamp(offset, 0, chars.length - 1)];
  }

  // --------------------------- bounds ---------------------------------------

  function isJoinable(index, left, right) {
    if (!left || !right) return false;
    if (left.itemIndex === right.itemIndex && right.o === left.o + 1) return true;
    const em = Math.max(1, left.em);
    const prevEndX = left.px + left.adv * left.ux;
    const prevEndY = left.py + left.adv * left.uy;
    const lineDelta = (right.px - prevEndX) * left.vx + (right.py - prevEndY) * left.vy;
    const gap = (right.px - prevEndX) * left.ux + (right.py - prevEndY) * left.uy;
    return Math.abs(lineDelta) < 0.5 * em && gap < 0.22 * em;
  }

  /** Word boundaries at an offset (single-word selection, double-click). */
  function wordBoundsAt(index, offset) {
    const chars = index.chars;
    if (!chars.length) return null;
    let start = clamp(offset, 0, chars.length - 1);
    // Snap into the word: a click between characters belongs to either side.
    let c = charNear(index, start);
    if (!c) return null;
    if (!WORDCHAR.test(c.ch) && start > 0) {
      const before = charNear(index, start - 1);
      if (before && WORDCHAR.test(before.ch)) {
        start -= 1;
        c = before;
      }
    }
    if (!WORDCHAR.test(c.ch)) return { start: c.o, end: c.o + 1 };

    // CJK has no inter-word spaces: one glyph is one word.
    if (CJK.test(c.ch)) return { start: c.o, end: c.o + 1 };

    let lo = start;
    let hi = start;
    while (lo > 0) {
      const prev = chars[lo - 1];
      const cur = chars[lo];
      if (!WORDCHAR.test(prev.ch) || !isJoinable(index, prev, cur)) break;
      lo--;
    }
    while (hi < chars.length - 1) {
      const cur = chars[hi];
      const next = chars[hi + 1];
      if (!WORDCHAR.test(next.ch) || !isJoinable(index, cur, next)) break;
      hi++;
    }
    return { start: chars[lo].o, end: chars[hi].o + 1 };
  }

  const ABBREV = new Set(['mr', 'mrs', 'ms', 'dr', 'prof', 'sr', 'jr', 'st', 'vs', 'etc', 'eg', 'ie', 'fig', 'al', 'no', 'pp', 'cf', 'ed']);

  function sentenceStartOk(logical, i) {
    let k = i - 1;
    while (k >= 0 && logical.src[k] < 0) k--; // skip separators
    if (k < 0) return true;
    // Previous word, lowercased, to reject "Dr." / "e.g." style terminals.
    let word = '';
    for (let p = k; p >= 0; p--) {
      const ch = logical.text[p];
      if (/\s/.test(ch)) break;
      word = ch + word;
      if (word.length > 6) break;
    }
    const clean = word.replace(/[^A-Za-z.]/g, '').toLowerCase();
    if (ABBREV.has(clean.replace(/\.$/, ''))) return false;
    if (/^[a-z]$/.test(clean)) return false;
    return true;
  }

  function sentenceBoundsAt(index, offset) {
    const logical = logicalText(index);
    if (!logical.src.length) return null;
    const at = clamp(logicalIndexForSource(logical, offset), 0, logical.text.length - 1);
    let start = 0;
    for (let i = at; i > 0; i--) {
      const ch = logical.text[i - 1];
      if (TERMINAL.test(ch)) {
        let j = i;
        while (j < logical.text.length && /["'”’)]/.test(logical.text[j])) j++;
        const next = logical.text[j];
        if (next === undefined || next === '\n' || /\s/.test(next)) {
          if (sentenceStartOk(logical, j)) {
            start = j;
            break;
          }
        }
      }
      if (logical.text[i - 1] === '\n' && logical.text[i - 2] === '\n') {
        start = i;
        break;
      }
    }
    let end = logical.text.length;
    for (let i = at; i < logical.text.length; i++) {
      if (!TERMINAL.test(logical.text[i])) continue;
      let j = i + 1;
      while (j < logical.text.length && /["'”’)]/.test(logical.text[j])) j++;
      const next = logical.text[j];
      if (next === undefined || next === '\n' || /\s/.test(next)) {
        if (sentenceStartOk(logical, j)) {
          end = j;
          break;
        }
      }
    }
    // Trim separators at the edges.
    while (start < end && logical.src[start] < 0) start++;
    while (end > start && logical.src[end - 1] < 0) end--;
    return { start: sourceForLogical(logical, start), end: sourceForLogical(logical, end - 1) + 1 };
  }

  /** Group characters into visual lines using their baseline and direction. */
  function lineGroups(index) {
    if (index._lines) return index._lines;
    const lines = [];
    let current = null;
    for (const c of index.chars) {
      const midX = c.px + (c.adv * c.ux) / 2;
      const midY = c.py + (c.adv * c.uy) / 2;
      // Reading order from pdf.js is reliable within a block; a new line starts
      // when the perpendicular offset jumps by more than half an em.
      if (current && c.itemIndex === current.itemIndex && Math.abs(c.angle - current.angle) < 0.02) {
        const delta = (c.px - current.px) * current.vx + (c.py - current.py) * current.vy;
        if (Math.abs(delta) < 0.5 * Math.max(1, current.em)) {
          current.chars.push(c);
          current.minX = Math.min(current.minX, midX);
          current.maxX = Math.max(current.maxX, midX);
          continue;
        }
      }
      if (current) lines.push(current);
      current = {
        chars: [c],
        itemIndex: c.itemIndex,
        angle: c.angle,
        px: c.px,
        py: c.py,
        vx: c.vx,
        vy: c.vy,
        ux: c.ux,
        uy: c.uy,
        em: c.em,
        minX: midX,
        maxX: midX
      };
    }
    if (current) lines.push(current);
    index._lines = lines;
    return lines;
  }

  function lineOfChar(index, c) {
    const lines = lineGroups(index);
    for (const line of lines) {
      if (line.chars.indexOf(c) >= 0) return line;
    }
    return null;
  }

  /**
   * Paragraph bounds: expand across lines while the vertical gap stays under
   * 1.5 line heights and the column overlaps. This is what triple-click needs in
   * a PDF, where no paragraph markup exists at all.
   */
  function paragraphBoundsAt(index, offset) {
    const c = charNear(index, offset);
    if (!c) return null;
    const lines = lineGroups(index);
    const line = lineOfChar(index, c);
    if (!line) return null;
    const at = lines.indexOf(line);
    const em = Math.max(1, line.em);

    const overlaps = (a, b) => Math.min(a.maxX, b.maxX) - Math.max(a.minX, b.minX) > -0.5 * em;
    const gapTo = (a, b) => {
      const dx = b.px - a.px;
      const dy = b.py - a.py;
      return Math.abs(dx * a.vx + dy * a.vy);
    };

    let lo = at;
    let hi = at;
    while (lo > 0) {
      const prev = lines[lo - 1];
      if (Math.abs(prev.angle - line.angle) > 0.02) break;
      if (!overlaps(prev, line)) break;
      if (gapTo(prev, line) > 1.55 * em) break;
      lo--;
    }
    while (hi < lines.length - 1) {
      const next = lines[hi + 1];
      if (Math.abs(next.angle - line.angle) > 0.02) break;
      if (!overlaps(next, line)) break;
      if (gapTo(next, line) > 1.55 * em) break;
      hi++;
    }

    // Sentence punctuation inside a paragraph must not leak into neighbours
    // that share a baseline (two columns at the same height).
    let start = Infinity;
    let end = -Infinity;
    for (let i = lo; i <= hi; i++) {
      for (const ch of lines[i].chars) {
        start = Math.min(start, ch.o);
        end = Math.max(end, ch.o + 1);
      }
    }
    if (!Number.isFinite(start) || end <= start) return null;
    return { start, end };
  }

  /** Extend a selection to word/sentence/paragraph grain. */
  function expandRange(index, start, end, unit) {
    if (unit === 'word') {
      const a = wordBoundsAt(index, start);
      const b = wordBoundsAt(index, Math.max(start, end - 1));
      if (!a || !b) return { start, end };
      return { start: a.start, end: b.end };
    }
    if (unit === 'sentence') {
      const a = sentenceBoundsAt(index, start);
      const b = sentenceBoundsAt(index, Math.max(start, end - 1));
      if (!a || !b) return { start, end };
      return { start: a.start, end: b.end };
    }
    if (unit === 'paragraph') {
      const a = paragraphBoundsAt(index, start);
      const b = paragraphBoundsAt(index, Math.max(start, end - 1));
      if (!a || !b) return { start, end };
      return { start: a.start, end: b.end };
    }
    return { start, end };
  }

  // --------------------------- runs / rects ---------------------------------

  function quadCenter(c) {
    const midAlong = c.adv / 2;
    const midPerp = ((c.asc - c.desc) / 2) * c.em;
    return {
      x: c.px + midAlong * c.ux + midPerp * c.vx,
      y: c.py + midAlong * c.uy + midPerp * c.vy
    };
  }

  function runFromChars(chars, pageWidth, pageHeight) {
    let adv = 0;
    for (const c of chars) adv += c.adv;
    const first = chars[0];
    const midAlong = adv / 2;
    const midPerp = ((first.asc - first.desc) / 2) * first.em;
    const cx = first.px + midAlong * first.ux + midPerp * first.vx;
    const cy = first.py + midAlong * first.uy + midPerp * first.vy;
    return {
      cx: cx / pageWidth,
      cy: cy / pageHeight,
      w: adv / pageWidth,
      h: ((first.asc + first.desc) * first.em) / pageHeight,
      angle: first.angle,
      // Raw pixel box, used for hit testing and diagnostics only.
      px: first.px,
      py: first.py,
      pw: adv,
      ph: (first.asc + first.desc) * first.em
    };
  }

  /**
   * Convert a character range into as few oriented rectangles as possible.
   * Contiguous characters on one baseline become one run; adjacent runs from
   * different text items on the same line are merged, which is what stops a
   * highlight from turning into one box per word.
   */
  function runsForRange(index, start, end) {
    const chars = index.chars;
    const selected = [];
    for (const c of chars) {
      if (c.o >= start && c.o < end) selected.push(c);
    }
    if (!selected.length) return [];

    // Trim whitespace at the edges so a highlight never extends past the words.
    let lo = 0;
    let hi = selected.length - 1;
    while (lo <= hi && SPACE.test(selected[lo].ch)) lo++;
    while (hi >= lo && SPACE.test(selected[hi].ch)) hi--;
    if (hi < lo) return [];

    const groups = [];
    let cur = [selected[lo]];
    for (let i = lo + 1; i <= hi; i++) {
      const prev = selected[i - 1];
      const c = selected[i];
      const sameRun =
        c.itemIndex === prev.itemIndex &&
        Math.abs(c.angle - prev.angle) < 0.01 &&
        isJoinable(index, prev, c);
      if (sameRun) cur.push(c);
      else {
        groups.push(cur);
        cur = [c];
      }
    }
    groups.push(cur);

    let runs = groups.map((g) => runFromChars(g, index.width, index.height));

    // Merge runs that sit on the same visual line with a small gap.
    const merged = [];
    for (const run of runs) {
      const last = merged[merged.length - 1];
      if (last) {
        const sameAngle = Math.abs(last.angle - run.angle) < 0.01;
        const em = (last.h + run.h) / 2 || 1;
        const dx = run.cx - last.cx;
        const dy = run.cy - last.cy;
        const along = dx * Math.cos(last.angle) + dy * Math.sin(last.angle);
        const perp = -dx * Math.sin(last.angle) + dy * Math.cos(last.angle);
        const contiguous = Math.abs(along) - (last.w + run.w) / 2 < 0.35 * em;
        if (sameAngle && Math.abs(perp) < 0.2 * em && contiguous) {
          const totalW = last.w + run.w;
          last.cx = (last.cx * last.w + run.cx * run.w) / totalW;
          last.cy = (last.cy * last.w + run.cy * run.w) / totalW;
          last.w = totalW;
          last.h = Math.max(last.h, run.h);
          last.pw += run.pw;
          continue;
        }
      }
      merged.push({ ...run });
      if (merged.length >= MAX_RECTS) break;
    }
    return merged.map((r) => ({ cx: r.cx, cy: r.cy, w: r.w, h: r.h, angle: r.angle }));
  }

  /** Nearest character offset to a normalised point (free drag / click). */
  function offsetAtPoint(index, nx, ny) {
    const px = nx * index.width;
    const py = ny * index.height;
    let best = null;
    let bestDist = Infinity;
    for (const c of index.chars) {
      const midAlong = c.adv / 2;
      const midPerp = ((c.asc - c.desc) / 2) * c.em;
      const cx = c.px + midAlong * c.ux + midPerp * c.vx;
      const cy = c.py + midAlong * c.uy + midPerp * c.vy;
      const boxW = Math.max(c.adv, 1);
      const boxH = Math.max((c.asc + c.desc) * c.em, 1);
      const dx = px - cx;
      const dy = py - cy;
      const along = Math.abs(dx * c.ux + dy * c.uy) - boxW / 2;
      const perp = Math.abs(dx * c.vx + dy * c.vy) - boxH / 2;
      // Distance in em units so a click in a narrow column does not prefer a
      // distant large glyph.
      const dist = Math.max(0, along) + Math.max(0, perp) + 0.001 * (Math.abs(along) + Math.abs(perp));
      if (dist < bestDist) {
        bestDist = dist;
        best = c;
      }
    }
    return best ? best.o : 0;
  }

  /** Point-in-run test for clicking an existing highlight. */
  function runContains(rect, nx, ny) {
    if (!rect) return false;
    const dx = (nx - rect.cx);
    const dy = (ny - rect.cy);
    const c = Math.cos(-(rect.angle || 0));
    const s = Math.sin(-(rect.angle || 0));
    const lx = dx * c - dy * s;
    const ly = dx * s + dy * c;
    return Math.abs(lx) <= rect.w / 2 + 1e-4 && Math.abs(ly) <= rect.h / 2 + 1e-4;
  }

  /**
   * Change of frame for page display rotation: rects are stored in the page box
   * as displayed when they were created. A display rotation by `deg` moves them
   * around the page centre, so highlights stay glued when the view is rotated.
   */
  function rotateRects(rects, deg) {
    const d = ((Math.round(deg / 90) * 90) % 360 + 360) % 360;
    if (!d) return rects.slice();
    return (rects || []).map((r) => {
      const { cx, cy, w, h, angle = 0 } = r;
      let nx;
      let ny;
      let nw = w;
      let nh = h;
      if (d === 90) {
        nx = 1 - cy;
        ny = cx;
        nw = h;
        nh = w;
      } else if (d === 180) {
        nx = 1 - cx;
        ny = 1 - cy;
      } else {
        nx = cy;
        ny = 1 - cx;
        nw = h;
        nh = w;
      }
      return { cx: nx, cy: ny, w: nw, h: nh, angle: angle + (d * Math.PI) / 180 };
    });
  }

  function pageMaps(index) {
    return { x: (v) => v / index.width, y: (v) => v / index.height };
  }

  const api = {
    transform,
    itemMetrics,
    advancesFor,
    buildPageIndex,
    logicalText,
    wordBoundsAt,
    sentenceBoundsAt,
    paragraphBoundsAt,
    expandRange,
    runsForRange,
    offsetAtPoint,
    runContains,
    rotateRects,
    pageMaps,
    isJoinable,
    estimateRatio
  };

  if (typeof module === 'object' && module.exports) module.exports = api;
  if (typeof window !== 'undefined') window.HighlightGeometry = api;
})();
