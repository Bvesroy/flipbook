/* ============================================================================
   Windowed rendering for the library grid and list.

   The library used to build one element tree for every book it knew about. At
   five thousand books that is ~89,000 nodes, a multi-second first paint, and a
   scroll that never hit a frame budget. Covers are also the expensive part: each
   one decodes a PNG.

   This renders a window of whole rows around the viewport and keeps the scroll
   geometry honest with padding, so the scrollbar still reflects the full
   library:

       grid padding-top    = rows above the window  x measured row pitch
       grid padding-bottom = rows below the window  x measured row pitch
       mounted rows        = visible rows + overscan on both sides

   The row pitch is *measured* from the DOM after every mount rather than
   assumed, because a two-line title or a portrait cover makes rows differ. It is
   then smoothed, so a single tall row cannot make the scrollbar jump.

   Moving the window is incremental: crossing one row boundary appends or
   prepends one row and drops one at the far end. Only a jump outside the mounted
   range rebuilds, so ordinary scrolling never re-creates the visible cards.

   Safety: if anything about the measurement fails (a hidden container, a layout
   the browser has not computed yet, an unexpected CSS change), `render` returns
   null and the caller renders the plain list exactly as before. Virtualisation
   must never be the reason a library does not appear.
   ========================================================================== */
(() => {
  const MIN_PITCH = 8;
  const DEFAULT_OVERSCAN = 3; // rows above and below the viewport
  const MOUNT_PITCH_SMOOTHING = 0.6; // weight kept on the previous pitch

  function columnsOf(grid, layout) {
    if (layout === 'list' || layout === 'detail') return 1;
    try {
      const cols = getComputedStyle(grid).gridTemplateColumns;
      if (!cols || cols === 'none') return 1;
      const n = cols.trim().split(/\s+/).length;
      return Number.isFinite(n) && n > 0 ? n : 1;
    } catch (_) {
      return 1;
    }
  }

  /**
   * @param {HTMLElement} container  the scroll container (`#content`)
   * @param {object} opts
   * @param {Array} opts.items
   * @param {'grid'|'compact'|'list'|'detail'} opts.layout
   * @param {(item:any, index:number)=>HTMLElement} opts.createItem
   * @param {number} [opts.overscan]
   * @param {number} [opts.maxMounted] hard ceiling on mounted elements
   * @param {(el:HTMLElement)=>void} [opts.disposeItem] called for every element
   *   that leaves the DOM, so a row can release what it holds (observers,
   *   decoded images) instead of waiting for a garbage collection that Blink
   *   will never run for a still-observed target.
   * @param {()=>void} [opts.onWindow] called after each change (tests, timing)
   */
  function render(container, opts) {
    if (!container || !opts || !Array.isArray(opts.items)) return null;
    const items = opts.items;
    const layout = opts.layout || 'grid';
    const overscan = Number.isInteger(opts.overscan) ? opts.overscan : DEFAULT_OVERSCAN;
    const maxMounted = Number.isInteger(opts.maxMounted) ? opts.maxMounted : 600;
    const createItem = opts.createItem;
    const disposeItem = typeof opts.disposeItem === 'function' ? opts.disposeItem : null;
    if (typeof createItem !== 'function') return null;

    /** Release one element before it is dropped. */
    function dispose(el) {
      if (!disposeItem || !el) return;
      try {
        disposeItem(el);
      } catch (_) {}
    }

    const wrap = document.createElement('div');
    wrap.className = 'view';
    const host = document.createElement('div');
    host.className = (layout === 'list' || layout === 'detail')
      ? 'booklist' + (layout === 'detail' ? ' booklist--detail' : '')
      : 'bookgrid' + (layout === 'compact' ? ' bookgrid--compact' : '');
    wrap.appendChild(host);

    let cols = 1;
    let pitch = 0;
    let rowStart = 0;
    let rowEnd = 0;
    let mounted = [];
    let frame = null;
    let resizeFrame = null;
    let destroyed = false;
    let resizeObserver = null;

    const rowsTotal = () => Math.ceil(items.length / cols);

    function applyPadding() {
      const top = rowStart * pitch;
      const bottom = Math.max(0, rowsTotal() - rowEnd) * pitch;
      host.style.paddingTop = top > 0.5 ? `${Math.round(top)}px` : '';
      host.style.paddingBottom = bottom > 0.5 ? `${Math.round(bottom)}px` : '';
    }

    function buildRows(fromRow, toRow) {
      const from = Math.max(0, fromRow) * cols;
      const to = Math.min(items.length, Math.max(0, toRow) * cols);
      const els = [];
      for (let i = from; i < to; i += 1) {
        const el = createItem(items[i], i);
        if (el) els.push(el);
      }
      return els;
    }

    /** Full rebuild of a row range. Used on first paint and after big jumps. */
    function mount(firstRow, lastRow) {
      for (const el of mounted) dispose(el);
      const els = buildRows(firstRow, lastRow);
      host.replaceChildren(...els);
      mounted = els;
      rowStart = Math.max(0, firstRow);
      rowEnd = Math.min(rowsTotal(), Math.max(0, lastRow));
      applyPadding();
      measure();
    }

    /** Append rows to the bottom of the window. */
    function appendRows(toRow) {
      const els = buildRows(rowEnd, toRow);
      if (els.length === 0) {
        rowEnd = Math.min(rowsTotal(), toRow);
        applyPadding();
        return false;
      }
      host.append(...els);
      mounted = mounted.concat(els);
      rowEnd = Math.min(rowsTotal(), toRow);
      applyPadding();
      return true;
    }

    /** Prepend rows to the top of the window. */
    function prependRows(fromRow) {
      const els = buildRows(fromRow, rowStart);
      if (els.length === 0) {
        rowStart = Math.max(0, fromRow);
        applyPadding();
        return false;
      }
      host.prepend(...els);
      mounted = els.concat(mounted);
      rowStart = Math.max(0, fromRow);
      applyPadding();
      return true;
    }

    /** Drop whole rows from the top or bottom of the window. */
    function dropRows(side, count) {
      if (count <= 0) return;
      const perRow = cols;
      const n = Math.min(mounted.length, count * perRow);
      if (n <= 0) return;
      if (side === 'top') {
        for (let i = 0; i < n; i += 1) {
          const el = mounted[i];
          dispose(el);
          if (el && el.parentNode) el.parentNode.removeChild(el);
        }
        mounted = mounted.slice(n);
        rowStart += count;
      } else {
        for (let i = mounted.length - n; i < mounted.length; i += 1) {
          const el = mounted[i];
          dispose(el);
          if (el && el.parentNode) el.parentNode.removeChild(el);
        }
        mounted = mounted.slice(0, mounted.length - n);
        rowEnd -= count;
      }
      rowStart = Math.max(0, rowStart);
      rowEnd = Math.max(rowStart, rowEnd);
      applyPadding();
    }

    /**
     * Measure the real row pitch of what is on screen.
     * Uses the top of the first and last *row* of the mounted window, so the
     * figure is the average across rows rather than one card's height.
     */
    function measure() {
      if (destroyed || mounted.length === 0) return;
      const rowsMounted = Math.ceil(mounted.length / cols);
      if (rowsMounted < 2) {
        const h = mounted[0].getBoundingClientRect().height;
        if (h >= MIN_PITCH && pitch === 0) pitch = h + rowGap();
        return;
      }
      const firstTop = mounted[0].getBoundingClientRect().top;
      const lastEl = mounted[Math.min((rowsMounted - 1) * cols, mounted.length - 1)];
      if (!lastEl) return;
      const measured = (lastEl.getBoundingClientRect().top - firstTop) / (rowsMounted - 1);
      if (!(measured >= MIN_PITCH)) return;
      pitch = pitch === 0
        ? measured
        : pitch * MOUNT_PITCH_SMOOTHING + measured * (1 - MOUNT_PITCH_SMOOTHING);
    }

    function rowGap() {
      try {
        const g = getComputedStyle(host).rowGap || getComputedStyle(host).gap;
        const n = parseFloat(g);
        return Number.isFinite(n) ? n : 0;
      } catch (_) {
        return 0;
      }
    }

    /** Offset of the host's top edge inside the scroll container's content. */
    function hostScrollTop() {
      const hr = host.getBoundingClientRect();
      const cr = container.getBoundingClientRect();
      return hr.top - cr.top + container.scrollTop;
    }

    function maxRows() {
      return Math.max(1, Math.ceil(maxMounted / cols));
    }

    function visibleRows() {
      const viewport = container.clientHeight || 800;
      return Math.max(1, Math.ceil(viewport / Math.max(MIN_PITCH, pitch)) + overscan * 2);
    }

    /**
     * Bring the mounted window in line with the scroll position, moving it by
     * whole rows where possible. Rebuilds only when the viewport has left the
     * mounted range entirely.
     */
    function refresh({ force = false } = {}) {
      if (destroyed) return;
      if (pitch <= 0) return;
      const rel = container.scrollTop - hostScrollTop();
      const firstVisible = Math.max(0, Math.floor(rel / pitch));
      const span = Math.min(maxRows(), visibleRows());
      const neededStart = Math.max(0, firstVisible - overscan);
      const neededEnd = Math.min(rowsTotal(), neededStart + span);

      if (!force && rowEnd > rowStart && neededStart <= rowEnd && neededEnd >= rowStart) {
        // Overlapping: adjust by whole rows only, so scrolling by a few pixels
        // never rebuilds anything.
        if (neededStart < rowStart) prependRows(neededStart);
        if (neededEnd > rowEnd) appendRows(neededEnd);
        const overTop = rowStart < neededStart ? neededStart - rowStart : 0;
        const overBottom = rowEnd > neededEnd ? rowEnd - neededEnd : 0;
        if (overTop > 0) dropRows('top', overTop);
        if (overBottom > 0) dropRows('bottom', overBottom);
        // Last resort: if we are still above the ceiling, trim the far side.
        const rowsMounted = Math.ceil(mounted.length / cols);
        if (rowsMounted > maxRows()) dropRows('bottom', rowsMounted - maxRows());
        return;
      }

      mount(neededStart, Math.min(rowsTotal(), neededStart + span));
    }

    function onScroll() {
      if (frame) return;
      frame = requestAnimationFrame(() => {
        frame = null;
        try {
          refresh();
        } catch (_) {
          /* never let a virtualisation bug break scrolling */
        }
      });
    }

    function relayout() {
      if (destroyed) return;
      const nextCols = columnsOf(host, layout);
      if (nextCols !== cols) {
        cols = nextCols;
        pitch = 0;
        mount(0, Math.min(rowsTotal(), maxRows()));
        refresh({ force: true });
      } else {
        refresh();
      }
    }

    try {
      container.replaceChildren(wrap);
      cols = columnsOf(host, layout);
      // First paint: a screenful plus overscan, so the browser can measure rows
      // and so the user never sees an empty library while we compute.
      const initialRows = Math.max(2, Math.ceil((container.clientHeight || 800) / 160) + overscan * 2);
      mount(0, Math.min(rowsTotal(), initialRows));
      if (pitch <= 0) throw new Error('virtualisation could not measure a row pitch');
      refresh({ force: true });

      container.addEventListener('scroll', onScroll, { passive: true });
      if (typeof ResizeObserver === 'function') {
        // Only the scroller is observed, and the reaction is deferred to the
        // next frame. Observing the grid itself would make every mount a resize,
        // which would mount again — the "ResizeObserver loop" the console warns
        // about, and an infinite layout cycle in slow motion.
        let lastWidth = container.clientWidth;
        resizeObserver = new ResizeObserver(() => {
          if (resizeFrame) return;
          resizeFrame = requestAnimationFrame(() => {
            resizeFrame = null;
            if (destroyed) return;
            if (container.clientWidth === lastWidth) return;
            lastWidth = container.clientWidth;
            try {
              relayout();
            } catch (_) {}
          });
        });
        resizeObserver.observe(container);
      }
    } catch (err) {
      try {
        destroy();
      } catch (_) {}
      return null;
    }

    function destroy() {
      if (destroyed) return;
      destroyed = true;
      for (const el of mounted) dispose(el);
      mounted = [];
      container.removeEventListener('scroll', onScroll);
      if (frame) cancelAnimationFrame(frame);
      frame = null;
      if (resizeFrame) cancelAnimationFrame(resizeFrame);
      resizeFrame = null;
      if (resizeObserver) {
        try {
          resizeObserver.disconnect();
        } catch (_) {}
        resizeObserver = null;
      }
    }

    if (opts.onWindow) {
      try {
        opts.onWindow({ rows: rowsTotal(), mounted: mounted.length });
      } catch (_) {}
    }

    return {
      destroy,
      refresh: () => refresh({ force: true }),
      get state() {
        return {
          cols,
          pitch: Math.round(pitch * 100) / 100,
          rowStart,
          rowEnd,
          rowsTotal: rowsTotal(),
          mounted: mounted.length,
          items: items.length
        };
      }
    };
  }

  window.Virtual = { render, columnsOf };
})();