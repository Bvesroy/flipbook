/**
 * renderer/highlight/index.js
 *
 * The highlighting controller: selection → menu → highlight → persistence, plus
 * editing, navigation, colour/opacity management and PDF export.
 *
 * It owns no PDF rendering, so it can be attached to any pane that provides page
 * entries with a built text layer. All geometry work is delegated to
 * `geometry.js`; all storage shape is delegated to `model.js`.
 */
(() => {
  'use strict';

  const M = (typeof window !== 'undefined' && window.HighlightModel) ||
    (typeof require === 'function' ? require('./model.js') : null);
  const Geo = (typeof window !== 'undefined' && window.HighlightGeometry) ||
    (typeof require === 'function' ? require('./geometry.js') : null);
  const TL = (typeof window !== 'undefined' && window.HighlightTextLayer) ||
    (typeof require === 'function' ? require('./textlayer.js') : null);
  const L = (typeof window !== 'undefined' && window.HighlightLayer) ||
    (typeof require === 'function' ? require('./layer.js') : null);

  const SAVE_DEBOUNCE_MS = 350;

  function node(tag, cls, text) {
    const el = document.createElement(tag);
    if (cls) el.className = cls;
    if (text != null) el.textContent = text;
    return el;
  }

  function clamp(n, lo, hi) {
    return Math.min(hi, Math.max(lo, n));
  }

  function copyText(text) {
    if (!text) return Promise.resolve(false);
    if (navigator.clipboard && navigator.clipboard.writeText) {
      return navigator.clipboard.writeText(text).then(() => true).catch(() => false);
    }
    return Promise.resolve(false);
  }

  function storage() {
    try {
      return window.localStorage || null;
    } catch (_) {
      return null;
    }
  }

  function reducedMotion() {
    return typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  }

  function create(opts) {
    const options = opts || {};
    const host = options.host;
    const bar = options.bar;
    const toast = options.toast || (() => {});
    const entries = options.entries || (() => []);
    const goToPage = options.goToPage || (() => {});
    const askAI = options.askAI || null;
    const onSelection = options.onSelection || (() => {});
    const extraActions = options.extraActions || [];
    const pageSelector = options.pageSelector || '.wspage, .page';
    const store = storage();
    const layers = new Map();

    let list = [];
    let bookId = null;
    let loadToken = 0;
    let active = null; // { text, segments, page, anchor, context }
    let focusedId = null;
    let mode = 'hidden'; // hidden | select | edit
    let pending = M.getDefaultSettings(store); // { style, color, colorId, opacity }
    let paletteOpen = false;
    let commentOpen = false;
    let saveTimer = 0;
    let previewToken = 0;

    const menu = node('div', 'hl-menu');
    menu.setAttribute('role', 'toolbar');
    menu.setAttribute('aria-label', 'Highlight actions');
    menu.hidden = true;
    bar.appendChild(menu);
    bar.classList.add('pane__selbar--highlight');

    // ------------------------------- lookups --------------------------------

    function entryFor(page) {
      const all = entries() || [];
      return all[page - 1] || null;
    }

    function layerFor(page) {
      const entry = entryFor(page);
      return entry && entry.hlLayer ? entry : null;
    }

    function indexFor(page) {
      const entry = entryFor(page);
      return entry && entry.hlIndex ? entry.hlIndex : null;
    }

    function rotationFor(page) {
      const idx = indexFor(page);
      return idx ? idx.rotation : 0;
    }

    // ------------------------------- painting -------------------------------

    function paintPage(entry) {
      if (!entry || !entry.hlLayer) return;
      L.paint(entry, list, focusedId);
      renderPreview(entry);
    }

    function paintAll() {
      for (const entry of entries() || []) {
        if (entry && entry.hlLayer) paintPage(entry);
      }
    }

    /**
     * Called by the pane once a page's text layer exists. Registers the page's
     * glyph index and paints its highlights, without re-parsing the PDF text.
     */
    function attachPage(entry, layerResult) {
      if (!entry) return;
      if (layerResult && layerResult.index) {
        entry.hlIndex = layerResult.index;
        entry.hlLayer = L.ensureLayer(entry);
        layers.set(entry.index + 1, { entry, index: layerResult.index });
      }
      paintPage(entry);
    }

    function detachPage(entry) {
      if (!entry) return;
      L.clear(entry);
      layers.delete(entry.index + 1);
    }

    // ------------------------------- storage --------------------------------

    function scheduleSave() {
      clearTimeout(saveTimer);
      saveTimer = setTimeout(save, SAVE_DEBOUNCE_MS);
    }

    async function save() {
      clearTimeout(saveTimer);
      saveTimer = 0;
      if (!bookId || !window.flipbook || !window.flipbook.highlights) return false;
      try {
        await window.flipbook.highlights.save(bookId, list);
        return true;
      } catch (_) {
        return false;
      }
    }

    async function load(id) {
      const token = ++loadToken;
      bookId = id == null ? null : String(id);
      list = [];
      focusedId = null;
      hideMenu();
      if (!bookId || !window.flipbook || !window.flipbook.highlights) {
        paintAll();
        return [];
      }
      try {
        const raw = await window.flipbook.highlights.load(bookId);
        // Opening a second book while the first load is still in flight must not
        // let the stale answer overwrite the current book's marks.
        if (token !== loadToken) return list;
        list = M.normalizeAll(raw, bookId);
      } catch (_) {
        if (token !== loadToken) return list;
        list = [];
      }
      paintAll();
      return list;
    }

    // ------------------------------- adding ---------------------------------

    function buildRecord(input) {
      const segs = (input.segments || []).map((s) => {
        const idx = indexFor(s.page);
        const rects = s.rects && s.rects.length ? s.rects : idx ? Geo.runsForRange(idx, s.start, s.end) : [];
        return { page: s.page, start: s.start, end: s.end, rects };
      }).filter((s) => s.rects.length);
      if (!segs.length) return null;
      const page = segs[0].page;
      const record = M.createHighlight(
        {
          documentId: bookId,
          page,
          pageRotation: rotationFor(page),
          segments: segs,
          start: segs[0].start,
          end: segs[segs.length - 1].end,
          text: input.text,
          color: input.color || pending.color,
          opacity: input.opacity == null ? pending.opacity : input.opacity,
          style: input.style || pending.style,
          note: input.note || '',
          ai: input.ai || null
        },
        Date.now()
      );
      return record;
    }

    function add(input) {
      if (!bookId) return null;
      const record = buildRecord(input || {});
      if (!record) return null;
      const duplicate = M.findDuplicate(list, record);
      let saved;
      if (duplicate) {
        // Repainting the same passage must not stack pigment or duplicate rows.
        const merged = M.absorb(duplicate, record, Date.now());
        merged.segments = merged.segments
          .map((seg) => {
            const idx = indexFor(seg.page);
            return idx ? { ...seg, rects: Geo.runsForRange(idx, seg.start, seg.end) } : seg;
          })
          .filter((seg) => seg.rects.length);
        if (merged.segments.length) {
          merged.page = merged.segments[0].page;
          merged.rects = merged.segments[0].rects;
          merged.offsets = { start: merged.segments[0].start, end: merged.segments[merged.segments.length - 1].end };
        }
        saved = M.normalizeHighlight(merged, bookId) || record;
        list = list.map((h) => (h.id === duplicate.id ? saved : h));
      } else {
        saved = record;
        list = list.concat([record]);
      }
      M.pushRecent(store, saved.color);
      scheduleSave();
      paintAll();
      return saved;
    }

    function remove(id) {
      const h = list.find((x) => x.id === id);
      if (!h) return false;
      list = list.filter((x) => x.id !== id);
      if (focusedId === id) focusedId = null;
      scheduleSave();
      paintAll();
      return true;
    }

    function update(id, patch, opts2) {
      const h = list.find((x) => x.id === id);
      if (!h) return null;
      const next = M.normalizeHighlight(
        {
          ...h,
          ...patch,
          segments: patch.segments || h.segments,
          offsets: patch.offsets || h.offsets,
          updatedAt: new Date().toISOString()
        },
        bookId
      );
      if (!next) return null;
      list = list.map((x) => (x.id === id ? next : x));
      if (!opts2 || !opts2.silent) scheduleSave();
      paintAll();
      return next;
    }

    /**
     * Extend or shorten a highlight by one word (or one character with
     * `grain: 'char'`). Geometry is recomputed from the live glyph index, so the
     * new mark lands on the same glyphs a fresh selection would.
     */
    function resize(id, direction, grain) {
      const h = list.find((x) => x.id === id);
      if (!h) return null;
      const seg = M.segmentsOf(h)[0];
      const idx = indexFor(seg.page);
      if (!idx) return null;
      let start = seg.start;
      let end = seg.end;
      if (direction > 0) {
        const at = Math.min(idx.text.length, end) - 1;
        if (grain === 'char') end = Math.min(idx.text.length, end + 1);
        else {
          const w = Geo.wordBoundsAt(idx, at + 1);
          const nextStart = end;
          const after = Geo.wordBoundsAt(idx, Math.min(idx.text.length, end + 1));
          end = after && after.end > end ? after.end : Math.min(idx.text.length, nextStart + 1);
          if (w && w.end > end) end = w.end;
        }
      } else {
        if (grain === 'char') start = Math.max(0, start - 1);
        else {
          const before = Geo.wordBoundsAt(idx, Math.max(0, start - 1));
          start = before ? before.start : Math.max(0, start - 1);
        }
      }
      if (end <= start) return h;
      const rects = Geo.runsForRange(idx, start, end);
      if (!rects.length) return h;
      return update(
        id,
        {
          segments: [{ page: seg.page, start, end, rects }],
          offsets: { start, end },
          text: idx.text.slice(start, end).replace(/\s+/g, ' ').trim() || h.text
        },
        { silent: true }
      );
    }

    function setColor(id, color, applyToPending) {
      if (applyToPending !== false) {
        pending = { ...pending, color: M.colorValue(color), colorId: M.colorId(color) };
      }
      M.pushRecent(store, color);
      if (id) return update(id, { color: M.colorValue(color) });
      return null;
    }

    function setOpacity(id, opacity) {
      const value = clamp(Number(opacity) || 0, M.LIMITS.minOpacity, M.LIMITS.maxOpacity);
      pending = { ...pending, opacity: value };
      if (id) return update(id, { opacity: value });
      return null;
    }

    function setStyle(id, style) {
      if (!M.isStyle(style)) return null;
      pending = { ...pending, style };
      if (id) return update(id, { style });
      return null;
    }

    function setDefaultColor(color) {
      pending = M.setDefaultSettings(store, { ...pending, color: M.colorValue(color) });
      return pending;
    }

    function toggleFavorite(color) {
      return M.toggleFavorite(store, color || pending.color);
    }

    // ------------------------------- selection ------------------------------

    function clearPreview(entry) {
      if (!entry || !entry.hlLayer) return;
      for (const el of Array.from(entry.hlLayer.querySelectorAll('.hl-mark--preview'))) el.remove();
    }

    function renderPreview(entry) {
      if (!entry) return;
      clearPreview(entry);
      if (!active) return;
      const token = previewToken;
      const page = entry.index + 1;
      const layer = entry.hlLayer;
      const color = pending.color;
      for (const seg of active.segments) {
        if (seg.page !== page) continue;
        for (const rect of seg.rects || []) {
          const el = L.markElement(
            { id: `preview-${token}`, style: pending.style, color, opacity: pending.opacity, note: '' },
            rect,
            false
          );
          el.classList.add('hl-mark--preview');
          layer.appendChild(el);
        }
      }
    }

    function selectionFromDOM() {
      const root = host;
      const map = new Map();
      for (const entry of entries() || []) {
        if (entry && entry.hlIndex) map.set(entry.index + 1, { index: entry.hlIndex, page: entry.index + 1, entry });
      }
      const described = TL.describe(root, map);
      if (!described) return null;
      // Keep the raw page index on each segment so previews can be drawn.
      return described;
    }

    function showSelectionMenu(sel) {
      if (!sel || !sel.segments.length) {
        hideMenu();
        return;
      }
      active = sel;
      focusedId = null;
      mode = 'select';
      paletteOpen = false;
      commentOpen = false;
      renderMenu();
      previewToken++;
      for (const entry of entries() || []) renderPreview(entry);
      onSelection(publicSelection());
    }

    function publicSelection() {
      if (!active) return null;
      return {
        text: active.text,
        page: active.page,
        segments: active.segments.map((s) => ({ page: s.page, start: s.start, end: s.end })),
        rects: active.rects,
        anchor: active.anchor,
        context: active.context
      };
    }

    /** Pane hook: the browser finished a selection (mouse or keyboard). */
    function selectionChanged() {
      const sel = selectionFromDOM();
      if (sel) showSelectionMenu(sel);
      else hideMenu();
    }

    function pageElementOf(target) {
      return target && target.closest ? target.closest(pageSelector) : null;
    }

    /** Pane hook: double-click (word) / triple-click (paragraph). */
    function unitSelect(event, unit) {
      const pageEl = pageElementOf(event.target);
      if (!pageEl) return null;
      const entry = entryFor(Number(pageEl.dataset.page));
      if (!entry || !entry.hlIndex) return null;
      const npt = L.normalizedPoint(entry, event.clientX, event.clientY);
      if (!npt) return null;
      const range = TL.unitRangeAtPoint(
        { index: entry.hlIndex, page: entry.index + 1 },
        npt.x,
        npt.y,
        unit
      );
      if (!range) return null;
      const box = entry.paper.getBoundingClientRect();
      const rect = range.rects[0];
      const anchor = rect
        ? {
          left: box.left + (rect.cx - rect.w / 2) * box.width,
          top: box.top + (rect.cy - rect.h / 2) * box.height,
          width: rect.w * box.width,
          height: rect.h * box.height
        }
        : { left: box.left, top: box.top, width: 1, height: 1 };
      showSelectionMenu({
        text: entry.hlIndex.text.slice(range.start, range.end).replace(/\s+/g, ' ').trim().slice(0, 8000),
        page: range.page,
        segments: [{ page: range.page, start: range.start, end: range.end, rects: range.rects }],
        rects: range.rects,
        anchor,
        context: TL.contextFor({ index: entry.hlIndex }, range.start, range.end)
      });
      return range;
    }

    /** Pane hook: a click on painted ink opens the edit menu for that highlight. */
    function clickAt(event) {
      if (event.detail > 1) return null;
      const sel = typeof window.getSelection === 'function' ? window.getSelection() : null;
      if (sel && !sel.isCollapsed && String(sel.toString()).trim()) return null;
      const pageEl = pageElementOf(event.target);
      if (!pageEl) return null;
      const entry = entryFor(Number(pageEl.dataset.page));
      if (!entry) return null;
      const npt = L.normalizedPoint(entry, event.clientX, event.clientY);
      if (!npt) return null;
      const hit = L.hitTest(entry, list, npt.x, npt.y);
      if (!hit) return null;
      const rect = M.rectsForPage(hit, entry.index + 1)[0];
      const box = entry.paper.getBoundingClientRect();
      active = null;
      focusedId = hit.id;
      mode = 'edit';
      paletteOpen = false;
      commentOpen = false;
      editAnchor = rect
        ? {
          left: box.left + (rect.cx - rect.w / 2) * box.width,
          top: box.top + (rect.cy - rect.h / 2) * box.height,
          width: rect.w * box.width,
          height: rect.h * box.height
        }
        : { left: event.clientX, top: event.clientY, width: 1, height: 1 };
      renderMenu();
      paintAll();
      return hit;
    }

    let editAnchor = null;

    // -------------------------------- menu ----------------------------------

    function button(label, act, title, extraClass) {
      const b = node('button', `hl-btn${extraClass ? ' ' + extraClass : ''}`, label);
      b.type = 'button';
      b.dataset.act = act;
      if (title) {
        b.title = title;
        b.setAttribute('aria-label', title);
      }
      b.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        act_(act);
      });
      return b;
    }

    function swatch(color, opts2) {
      const b = node('button', 'hl-swatch');
      b.type = 'button';
      b.style.setProperty('--sw', color);
      b.dataset.color = color;
      const meta = M.COLORS.find((c) => c.value.toLowerCase() === color.toLowerCase());
      b.title = meta ? meta.label : color;
      b.setAttribute('aria-label', b.title);
      if (opts2 && opts2.active) b.classList.add('is-active');
      if (opts2 && opts2.favorite) b.classList.add('is-favorite');
      b.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        act_('color', color);
      });
      return b;
    }

    function renderMenu() {
      menu.replaceChildren();
      const target = mode === 'edit' ? list.find((h) => h.id === focusedId) : null;
      const color = target ? target.color : pending.color;
      const opacity = target ? target.opacity : pending.opacity;
      const style = target ? target.style : pending.style;

      const actions = node('div', 'hl-menu__row hl-menu__row--actions');
      const dot = node('span', 'hl-btn__dot');
      dot.style.setProperty('--sw', color);
      const hl = button('', 'highlight', 'Highlight selection', 'hl-btn--primary');
      hl.appendChild(dot);
      hl.appendChild(node('span', 'hl-btn__text', target ? 'Colour' : 'Highlight'));
      actions.appendChild(hl);
      actions.appendChild(button('U', 'underline', 'Underline', 'hl-btn--glyph'));
      actions.appendChild(button('S', 'strikethrough', 'Strikethrough', 'hl-btn--glyph'));
      actions.appendChild(button('Copy', 'copy', 'Copy selected text'));
      if (mode === 'edit') {
        actions.appendChild(button('‹', 'shorten', 'Shorten selection by one word', 'hl-btn--glyph'));
        actions.appendChild(button('›', 'extend', 'Extend selection by one word', 'hl-btn--glyph'));
      }
      actions.appendChild(button('Note', 'comment', target && target.note ? 'Edit comment' : 'Add comment'));
      actions.appendChild(button('Sticky', 'sticky', 'Create sticky note'));
      if (askAI) actions.appendChild(button('Ask AI', 'ai', 'Ask AI about this passage'));
      for (const extra of extraActions) {
        const b = button(extra.label, 'extra', extra.title || extra.label);
        b.dataset.extra = extra.label;
        actions.appendChild(b);
      }
      const paletteBtn = button('', 'palette', 'Highlight colour', 'hl-btn--glyph');
      paletteBtn.appendChild(node('span', 'hl-btn__caret', '▾'));
      const swatchDot = node('span', 'hl-btn__dot');
      swatchDot.style.setProperty('--sw', color);
      paletteBtn.insertBefore(swatchDot, paletteBtn.firstChild);
      actions.appendChild(paletteBtn);
      if (mode === 'edit') actions.appendChild(button('Go', 'goto', 'Go to this highlight'));
      if (mode === 'edit') actions.appendChild(button('Remove', 'remove', 'Remove highlight', 'hl-btn--danger'));
      actions.appendChild(button('×', 'close', 'Close (Esc)', 'hl-btn--glyph'));
      actions.setAttribute('role', 'group');
      menu.appendChild(actions);

      if (paletteOpen) {
        const row = node('div', 'hl-menu__row hl-menu__row--palette');
        for (const c of M.COLORS) {
          row.appendChild(swatch(c.value, { active: c.value.toLowerCase() === color.toLowerCase(), favorite: M.getFavorites(store).includes(c.value) }));
        }
        const tools = node('div', 'hl-menu__row hl-menu__row--tools');
        tools.appendChild(button(style === 'marker' ? 'Marker' : 'Highlighter', 'style', 'Cycle highlight style'));
        tools.appendChild(button('Default', 'default', 'Make this colour the default'));
        tools.appendChild(button('★', 'favorite', 'Add or remove this colour from favourites', 'hl-btn--glyph'));
        const slider = node('input', 'hl-slider');
        slider.type = 'range';
        slider.min = String(Math.round(M.LIMITS.minOpacity * 100));
        slider.max = String(Math.round(M.LIMITS.maxOpacity * 100));
        slider.value = String(Math.round(opacity * 100));
        slider.setAttribute('aria-label', 'Highlight opacity');
        slider.addEventListener('input', () => act_('opacity', slider.value));
        slider.addEventListener('click', (e) => e.stopPropagation());
        tools.appendChild(slider);
        menu.appendChild(row);
        menu.appendChild(tools);
      }

      if (commentOpen) {
        const row = node('div', 'hl-menu__row hl-menu__row--comment');
        const input = node('input', 'hl-input');
        input.type = 'text';
        input.placeholder = 'Comment on this passage';
        input.value = target && target.note ? target.note : '';
        input.setAttribute('aria-label', 'Comment');
        input.addEventListener('keydown', (e) => {
          e.stopPropagation();
          if (e.key === 'Enter') {
            e.preventDefault();
            act_('save-comment', input.value);
          } else if (e.key === 'Escape') {
            e.preventDefault();
            act_('close');
          }
        });
        input.addEventListener('click', (e) => e.stopPropagation());
        row.appendChild(input);
        row.appendChild(button('Save', 'save-comment', 'Save comment'));
        menu.appendChild(row);
        // Defer focus so the row exists in the layout before the caret moves.
        setTimeout(() => input.focus(), 0);
      }

      menu.hidden = false;
      place();
      menu.classList.remove('is-in');
      if (!reducedMotion()) {
        void menu.offsetWidth;
        menu.classList.add('is-in');
      }
      const first = menu.querySelector('.hl-btn--primary') || menu.querySelector('.hl-btn');
      if (first && mode === 'select' && !commentOpen) {
        // Keep focus in the document for shift-extension; the menu is reachable
        // with Tab.
      }
      bar.hidden = false;
    }

    function anchorRect() {
      if (mode === 'edit') return editAnchor;
      return active ? active.anchor : null;
    }

    function place() {
      const anchor = anchorRect();
      if (!anchor) return;
      const hostBox = host.getBoundingClientRect();
      const bBox = bar.getBoundingClientRect();
      const width = bBox.width || 360;
      const height = bBox.height || 40;
      const gap = 10;
      let top = anchor.top - hostBox.top - height - gap;
      if (top < 6) top = anchor.top - hostBox.top + anchor.height + gap;
      // Never cover the plate the menu is talking about.
      if (top < 6) top = 6;
      const maxTop = Math.max(6, hostBox.height - height - 6);
      top = clamp(top, 6, maxTop);
      let left = anchor.left - hostBox.left + anchor.width / 2 - width / 2;
      left = clamp(left, 8, Math.max(8, hostBox.width - width - 8));
      bar.style.top = `${Math.round(top)}px`;
      bar.style.left = `${Math.round(left)}px`;
      bar.style.maxWidth = `${Math.max(240, hostBox.width - 16)}px`;
    }

    function hideMenu() {
      mode = 'hidden';
      active = null;
      focusedId = null;
      paletteOpen = false;
      commentOpen = false;
      menu.hidden = true;
      bar.hidden = true;
      previewToken++;
      for (const entry of entries() || []) clearPreview(entry);
      onSelection(null);
    }

    function act_(act, value) {
      const editing = mode === 'edit' ? list.find((h) => h.id === focusedId) : null;
      switch (act) {
        case 'highlight': {
          if (editing) {
            paletteOpen = true;
            renderMenu();
            return;
          }
          const saved = add({ text: active && active.text, segments: active && active.segments, style: pending.style });
          if (saved) {
            toast(saved.style === 'highlighter' ? 'Highlighted' : 'Marked');
            hideMenu();
          }
          return;
        }
        case 'underline':
        case 'strikethrough': {
          if (editing) {
            update(editing.id, { style: act });
            renderMenu();
            return;
          }
          const saved = add({ text: active && active.text, segments: active && active.segments, style: act });
          if (saved) hideMenu();
          return;
        }
        case 'color': {
          const color = M.colorValue(value);
          if (editing) {
            setColor(editing.id, color);
            focusedId = editing.id;
            renderMenu();
            return;
          }
          // In selection mode a colour click is a highlighter stroke.
          pending = { ...pending, color, colorId: M.colorId(color) };
          const saved = add({ text: active && active.text, segments: active && active.segments, color });
          if (saved) {
            toast('Highlighted');
            hideMenu();
          }
          return;
        }
        case 'opacity': {
          const v = Number(value) / 100;
          if (editing) {
            setOpacity(editing.id, v);
            paintAll();
          } else {
            pending = { ...pending, opacity: clamp(v, M.LIMITS.minOpacity, M.LIMITS.maxOpacity) };
            for (const entry of entries() || []) renderPreview(entry);
          }
          return;
        }
        case 'style': {
          const next = pending.style === 'marker' ? 'highlighter' : 'marker';
          if (editing) update(editing.id, { style: next });
          else pending = { ...pending, style: next };
          renderMenu();
          return;
        }
        case 'default': {
          pending = M.setDefaultSettings(store, { ...pending, color: editing ? editing.color : pending.color });
          toast('Default highlight colour saved');
          renderMenu();
          return;
        }
        case 'favorite': {
          toggleFavorite(editing ? editing.color : pending.color);
          renderMenu();
          return;
        }
        case 'copy': {
          const text = editing ? editing.text : active && active.text;
          copyText(text).then((ok) => toast(ok ? 'Copied' : 'Could not copy'));
          return;
        }
        case 'palette': {
          paletteOpen = !paletteOpen;
          renderMenu();
          return;
        }
        case 'comment': {
          commentOpen = !commentOpen;
          renderMenu();
          return;
        }
        case 'save-comment': {
          const note = String(value || '').slice(0, 4000);
          if (editing) {
            update(editing.id, { note });
            commentOpen = false;
            renderMenu();
            return;
          }
          if (!active) return;
          const saved = add({ text: active.text, segments: active.segments, note, style: pending.style });
          if (saved) {
            toast(note ? 'Comment saved with highlight' : 'Highlight saved');
            hideMenu();
          }
          return;
        }
        case 'sticky': {
          const text = editing ? editing.text : active && active.text;
          const page = editing ? editing.page : active && active.page;
          if (!text || !page) return;
          const noteText = window.prompt('Sticky note', text.slice(0, 400));
          if (noteText == null) return;
          if (editing) update(editing.id, { note: noteText });
          else add({ text: active.text, segments: active.segments, note: noteText });
          if (window.flipbook && window.flipbook.notes) {
            window.flipbook.notes.add(bookId, page, noteText).catch(() => {});
          }
          toast('Sticky note added');
          hideMenu();
          return;
        }
        case 'ai': {
          const text = editing ? editing.text : active && active.text;
          const page = editing ? editing.page : active && active.page;
          if (text && askAI) askAI({ text, page, highlight: editing || null });
          hideMenu();
          return;
        }
        case 'extend':
        case 'shorten': {
          if (!editing) return;
          const next = resize(editing.id, act === 'extend' ? 1 : -1, 'word');
          if (next) focusedId = next.id;
          renderMenu();
          paintAll();
          return;
        }
        case 'goto': {
          if (!editing) return;
          goToPage(editing.page);
          toast(`Page ${editing.page}`);
          hideMenu();
          return;
        }
        case 'remove': {
          if (!editing) return;
          remove(editing.id);
          toast('Highlight removed');
          hideMenu();
          return;
        }
        case 'extra': {
          const extra = extraActions.find((x) => x.label === value);
          if (extra && extra.run) extra.run(publicSelection());
          return;
        }
        case 'close':
        default:
          hideMenu();
      }
    }

    // ------------------------------- keyboard -------------------------------

    menu.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        hideMenu();
        return;
      }
      if (e.key === 'ArrowRight' || e.key === 'ArrowLeft' || e.key === 'Home' || e.key === 'End') {
        const buttons = Array.from(menu.querySelectorAll('.hl-btn'));
        if (!buttons.length) return;
        const at = buttons.indexOf(document.activeElement);
        e.preventDefault();
        let next;
        if (e.key === 'Home') next = 0;
        else if (e.key === 'End') next = buttons.length - 1;
        else if (at < 0) next = 0;
        else next = (at + (e.key === 'ArrowRight' ? 1 : -1) + buttons.length) % buttons.length;
        buttons[next].focus();
      }
    });

    // Shift-extension while a selection menu is open. Character grain by default,
    // word with Alt/Option, sentence with Cmd/Ctrl.
    function keyExtend(e) {
      if (mode !== 'select' || !active || !e.shiftKey) return false;
      if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return false;
      const seg = active.segments[0];
      const idx = indexFor(seg.page);
      if (!idx) return false;
      const grain = e.metaKey || e.ctrlKey ? 'sentence' : e.altKey ? 'word' : 'char';
      let { start, end } = seg;
      const dir = e.key === 'ArrowRight' ? 1 : -1;
      if (dir > 0) {
        if (grain === 'char') end = Math.min(idx.text.length, end + 1);
        else {
          const b = grain === 'sentence'
            ? Geo.sentenceBoundsAt(idx, Math.min(idx.text.length - 1, end))
            : Geo.wordBoundsAt(idx, Math.min(idx.text.length - 1, end));
          end = b && b.end > end ? b.end : Math.min(idx.text.length, end + 1);
        }
      } else {
        if (grain === 'char') start = Math.max(0, start - 1);
        else {
          const b = grain === 'sentence'
            ? Geo.sentenceBoundsAt(idx, Math.max(0, start - 1))
            : Geo.wordBoundsAt(idx, Math.max(0, start - 1));
          start = b && b.start < start ? b.start : Math.max(0, start - 1);
        }
      }
      if (end <= start) return true;
      const rects = Geo.runsForRange(idx, start, end);
      if (!rects.length) return true;
      active = {
        ...active,
        text: idx.text.slice(start, end).replace(/\s+/g, ' ').trim(),
        segments: [{ page: seg.page, start, end, rects }],
        rects
      };
      previewToken++;
      for (const entry of entries() || []) renderPreview(entry);
      renderMenu();
      onSelection(publicSelection());
      e.preventDefault();
      return true;
    }

    document.addEventListener('keydown', keyExtend, true);

    // Dismissal: a click anywhere outside the menu and the bar.
    function onOutside(e) {
      if (mode === 'hidden') return;
      if (bar.contains(e.target)) return;
      if (e.target.closest && e.target.closest(pageSelector)) return; // handled by selection flow
      hideMenu();
    }
    document.addEventListener('pointerdown', onOutside, true);

    function onScroll() {
      if (mode !== 'hidden') hideMenu();
    }
    host.addEventListener('scroll', onScroll, true);

    // ------------------------------- lifecycle ------------------------------

    function destroy() {
      document.removeEventListener('keydown', keyExtend, true);
      document.removeEventListener('pointerdown', onOutside, true);
      host.removeEventListener('scroll', onScroll, true);
      clearTimeout(saveTimer);
      if (bar.contains(menu)) menu.remove();
      for (const entry of entries() || []) {
        L.clear(entry);
        if (entry) entry.hlLayer = null;
      }
    }

    async function exportPdf() {
      if (!bookId || !window.flipbook || !window.flipbook.highlights) return { ok: false, error: 'no document' };
      const payload = M.toExport(list, bookId);
      try {
        return await window.flipbook.highlights.exportPdf(bookId, payload);
      } catch (err) {
        return { ok: false, error: err && err.message ? err.message : String(err) };
      }
    }

    function byPage(page) {
      return list.filter((h) => M.segmentsOf(h).some((s) => s.page === page));
    }

    const api = {
      // lifecycle
      load,
      save,
      destroy,
      // page wiring
      attachPage,
      detachPage,
      paintAll,
      paintPage,
      // selection
      selectionChanged,
      unitSelect,
      clickAt,
      showSelectionMenu,
      hideMenu,
      // data
      list: () => list.slice(),
      byPage,
      add,
      remove,
      update,
      resize,
      get: (id) => list.find((h) => h.id === id) || null,
      passage: (id) => M.passageForAI(list.find((h) => h.id === id)),
      // presentation
      setColor,
      setOpacity,
      setStyle,
      setDefaultColor,
      toggleFavorite,
      settings: () => ({ ...pending }),
      exportPdf,
      stats: () => M.stats(list)
    };

    return api;
  }

  const api = { create };
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (typeof window !== 'undefined') window.HighlightEngine = api;
})();
