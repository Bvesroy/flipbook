/* ============================================================================
   Archive home — the film-archive design language, applied to a library.

   This is the front page of Flipbook: one curved shelf of your own books, an
   archival caption, and a twin-reel magnetic tape deck that scrubs the row.
   The visual language (paper, ink, one cobalt accent, letterspaced labels,
   hairline rules, film grain) is implemented in archive.css; this module owns
   the structure, the tape deck and the frame loop that keeps the reels in sync
   with the shelf.

   Contract (interface lock):
     window.Archive.hero(books, meta) -> Element
         Builds the archive surface and records the payload for mount(). The
         returned element is NOT yet live: the shelf needs layout to measure.
     window.Archive.mount(root)      -> boolean
         Mounts the shelf into `.archive__stage` and starts the tape loop.
         Call it after `root` is in the document.
     window.Archive.destroy()        -> void
     window.Archive.isActive()       -> boolean

   Boundaries
     * Reads window.Shelf.position() / setIndex() / stepBy() / openActive().
       Never transforms a book itself: the shelf owns the 3D geometry.
     * Bounded DOM: 23 tape bars, two reels, one playhead. Nothing grows with
       the library.
     * Frame loop is a single rAF and is retired on destroy; it writes styles
       only when a value actually changed.
   ========================================================================== */
(() => {
  'use strict';

  const BAR_COUNT = 23;
  const MIN_PACK = 0.44;
  const MAX_PACK = 0.88;
  const DEG_PER_INDEX = 72;

  const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
  const pad2 = (n) => String(n).padStart(2, '0');
  const reduced = () =>
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  const titleOf = (b) =>
    window.Library && window.Library.titleOf ? window.Library.titleOf(b) : (b && b.title) || 'Untitled';
  const authorOf = (b) =>
    window.Library && window.Library.authorOf ? window.Library.authorOf(b) : (b && b.author) || '';

  const STATE_LABEL = {
    local: 'ON THIS MAC',
    remote: 'IN THE CLOUD',
    offline: 'OFFLINE COPY',
    unavailable: 'FILE MISSING'
  };

  /* A book with no author still needs a line under the title: page count is
     the archive's own catalogue data and always exists. */
  function lineB(book) {
    const bits = [];
    if (book.page_count) {
      bits.push(book.page_count + (book.page_count === 1 ? ' PAGE' : ' PAGES'));
    }
    const state = window.Library && window.Library.stateOf ? window.Library.stateOf(book) : 'local';
    bits.push(STATE_LABEL[state] || STATE_LABEL.local);
    return bits.join(' · ');
  }

  /* ---- module state ------------------------------------------------------- */

  let refs = null;
  let books = [];
  let raf = 0;
  let running = false;
  let lastFill = -1;
  let lastAngle = null;
  let lastReadout = '';
  let hoverIdx = -1;
  let dragging = false;

  const pending = new WeakMap();

  function mk(tag, cls, text) {
    const el = document.createElement(tag);
    if (cls) el.className = cls;
    if (text != null) el.textContent = text;
    return el;
  }

  /* ---- tape deck ---------------------------------------------------------- */

  const REEL_SVG =
    '<svg viewBox="0 0 36 36" fill="none" aria-hidden="true">' +
    '<circle class="tape__housing" cx="18" cy="18" r="16.5" stroke="currentColor" stroke-width="1.1"/>' +
    '<circle class="tape__pack" cx="18" cy="18" r="12" stroke="currentColor" stroke-width="0.7"/>' +
    '<g class="tape__spokes">' +
    '<circle class="tape__hub" cx="18" cy="18" r="5.6" stroke="currentColor" stroke-width="1.1"/>' +
    '<line x1="18" y1="12.4" x2="18" y2="15.4" stroke="currentColor" stroke-width="1.3"/>' +
    '<line x1="22.8" y1="20.8" x2="20.2" y2="19.3" stroke="currentColor" stroke-width="1.3"/>' +
    '<line x1="13.2" y1="20.8" x2="15.8" y2="19.3" stroke="currentColor" stroke-width="1.3"/>' +
    '<circle class="tape__axle" cx="18" cy="18" r="1.5" fill="currentColor"/>' +
    '</g></svg>';

  function reel(label, step) {
    const btn = mk('button', 'tape__reel tape__reel--' + step);
    btn.type = 'button';
    btn.setAttribute('aria-label', label);
    btn.innerHTML = REEL_SVG;
    return btn;
  }

  function buildTape() {
    const deck = mk('div', 'tape');
    const readout = mk('div', 'tape__readout');
    const now = mk('div', 'tape__now');
    const nowIndex = mk('span', 'tape__index');
    const nowDot = mk('span', 'tape__dotdot', '·');
    nowDot.setAttribute('aria-hidden', 'true');
    const nowTitle = mk('span', 'tape__title');
    now.append(nowIndex, nowDot, nowTitle);
    const spec = mk('div', 'tape__spec');
    const specA = mk('span', 'tape__author');
    const specDot = mk('span', 'tape__dotdot', '·');
    specDot.setAttribute('aria-hidden', 'true');
    const specB = mk('span', 'tape__pages');
    spec.append(specA, specDot, specB);
    readout.append(now, spec);
    deck.appendChild(readout);

    const row = mk('div', 'tape__row');
    const prev = reel('Rewind to the previous book', 'prev');
    const next = reel('Advance to the next book', 'next');

    const track = mk('div', 'tape__track');
    track.setAttribute('role', 'slider');
    track.setAttribute('tabindex', '0');
    track.setAttribute('aria-label', 'Scrub the archive');

    const railT = mk('i', 'tape__rail tape__rail--t');
    const railB = mk('i', 'tape__rail tape__rail--b');
    const substrate = mk('i', 'tape__substrate');
    const fill = mk('i', 'tape__fill');
    for (const el of [railT, railB, substrate, fill]) el.setAttribute('aria-hidden', 'true');

    const bars = mk('div', 'tape__bars');
    bars.setAttribute('aria-hidden', 'true');
    for (let i = 0; i < BAR_COUNT; i++) {
      const bar = mk('span', 'tape__bar tape__bar--' + (i % 2 === 0 ? 'film' : 'head'));
      bars.appendChild(bar);
    }

    const head = mk('div', 'tape__head');
    head.setAttribute('aria-hidden', 'true');
    head.append(mk('span', 'tape__head-body'), mk('span', 'tape__head-pin'));

    track.append(railT, railB, substrate, fill, bars, head);
    row.append(prev, track, next);
    deck.appendChild(row);

    return { deck, prev, next, track, fill, head, nowIndex, nowTitle, specA, specB };
  }

  /* ---- hero --------------------------------------------------------------- */

  /**
   * Build the archive surface.
   *
   * `books` is the shelf payload in display order; `meta` carries the library
   * figures the header states in words (volumes, bytes, folders, collections).
   */
  function hero(list, meta = {}) {
    const items = Array.isArray(list) ? list.slice() : [];
    const root = mk('div', 'archive');
    const heroEl = mk('div', 'archive__hero');

    const grain = mk('div', 'archive__grain');
    grain.setAttribute('aria-hidden', 'true');

    const bar = mk('header', 'archive__bar');
    const ident = mk('div', 'archive__ident');
    ident.appendChild(mk('span', 'archive__mark', 'ARCHIVE'));
    const figures = [];
    figures.push(items.length + (items.length === 1 ? ' VOLUME' : ' VOLUMES'));
    if (meta.bytes) figures.push(String(meta.bytes).toUpperCase() + ' ON THIS MAC');
    else figures.push('ON THIS MAC');
    ident.appendChild(mk('span', 'archive__meta', figures.join(' · ')));

    const actions = mk('div', 'archive__actions');

    const details = mk('button', 'archive__link', 'DETAILS');
    details.type = 'button';
    details.title = 'Details for the selected book';

    const all = mk('button', 'archive__link', 'VIEW ALL');
    all.type = 'button';
    all.title = 'Open the whole library';

    const importBtn = mk('button', 'archive__box', 'IMPORT');
    importBtn.type = 'button';
    importBtn.title = 'Import books (⌘O)';

    actions.append(details, all, importBtn);
    bar.append(ident, actions);

    const stage = mk('div', 'archive__stage');

    const tape = buildTape();

    const foot = mk('footer', 'archive__foot');
    const hint = mk('span', 'archive__hint', 'DRAG SHELF OR SCRUB MAGNETIC TAPE');
    const footCount = mk(
      'span',
      'archive__count',
      items.length + ' RESTORED ' + (items.length === 1 ? 'VOLUME' : 'VOLUMES')
    );
    foot.append(hint, footCount);

    heroEl.append(grain, bar, stage, tape.deck, foot);
    root.appendChild(heroEl);

    all.addEventListener('click', () => window.Store.navigate('all'));
    importBtn.addEventListener('click', () => {
      if (window.Library && window.Library.importBooks) window.Library.importBooks();
    });
    details.addEventListener('click', () => {
      const pos = window.Shelf && window.Shelf.position ? window.Shelf.position() : null;
      if (!pos || pos.activeId == null) return;
      window.Store.select(pos.activeId, true);
      if (window.Inspector) window.Inspector.render(window.Store.selectedBook());
    });

    pending.set(root, { books: items, startId: meta.startId != null ? meta.startId : null });
    return root;
  }

  /* ---- loop --------------------------------------------------------------- */

  function paintReadout(n, idx) {
    const key = n + ':' + idx;
    if (key === lastReadout || !refs) return;
    lastReadout = key;
    const book = books[idx];
    refs.nowIndex.textContent = 'INDEX ' + pad2(idx + 1) + ' / ' + pad2(Math.max(1, n));
    refs.nowTitle.textContent = book ? String(titleOf(book)).toUpperCase() : 'NO VOLUME';
    refs.specA.textContent = book ? (authorOf(book) || 'UNFILED').toUpperCase() : '';
    refs.specB.textContent = book ? lineB(book) : '';
    if (refs.track) {
      refs.track.setAttribute('aria-valuenow', String(idx + 1));
      refs.track.setAttribute('aria-valuemax', String(Math.max(1, n)));
      refs.track.setAttribute('aria-valuetext', book ? titleOf(book) : 'Empty archive');
    }
  }

  function frame() {
    if (!running || !refs) return;
    raf = requestAnimationFrame(frame);

    const pos =
      window.Shelf && window.Shelf.position
        ? window.Shelf.position()
        : { index: 0, total: books.length, continuous: 0 };
    const n = pos.total || books.length;
    if (!n) return;

    const continuous =
      typeof pos.continuous === 'number' ? pos.continuous : pos.index;
    const maxI = Math.max(1, n - 1);
    const ratio = clamp(continuous / maxI, 0, 1);

    /* Reels: both hubs turn with the ribbon, the supply pack empties as the
       take-up pack fills. Same angle, opposite radii — that is what makes it
       read as one tape moving rather than two spinners. */
    const angle = reduced() ? 0 : continuous * DEG_PER_INDEX;
    if (angle !== lastAngle) {
      lastAngle = angle;
      const { leftSpokes, rightSpokes, leftPack, rightPack } = refs;
      if (leftSpokes) leftSpokes.setAttribute('transform', 'rotate(' + angle.toFixed(2) + ' 18 18)');
      if (rightSpokes) rightSpokes.setAttribute('transform', 'rotate(' + angle.toFixed(2) + ' 18 18)');
      const leftRatio = MAX_PACK - (MAX_PACK - MIN_PACK) * ratio;
      const rightRatio = MIN_PACK + (MAX_PACK - MIN_PACK) * ratio;
      if (leftPack) leftPack.setAttribute('r', (leftRatio * 15).toFixed(2));
      if (rightPack) rightPack.setAttribute('r', (rightRatio * 15).toFixed(2));
    }

    const pct = clamp(ratio, 0, 1) * 100;
    if (Math.abs(pct - lastFill) > 0.01) {
      lastFill = pct;
      if (refs.fill) refs.fill.style.width = pct.toFixed(2) + '%';
      if (refs.head) refs.head.style.left = pct.toFixed(2) + '%';
    }

    const headPos = ratio * (BAR_COUNT - 1);
    for (let i = 0; i < BAR_COUNT; i++) {
      const bar = refs.bars[i];
      if (!bar) continue;
      const dist = Math.abs(i - headPos);
      const amp = 0.24 + 0.76 * Math.exp(-dist * dist * 0.42);
      const isFilm = i % 2 === 0;
      bar.style.transform = 'scaleY(' + ((isFilm ? 0.55 + amp * 1.45 : 0.6 + amp * 0.9)).toFixed(3) + ')';
      bar.style.opacity = (isFilm ? 0.35 + amp * 0.65 : 0.16 + amp * 0.34).toFixed(2);
    }

    const shown = hoverIdx >= 0 ? hoverIdx : pos.index;
    paintReadout(n, clamp(shown, 0, n - 1));
  }

  /* ---- input -------------------------------------------------------------- */

  function seekFromEvent(e) {
    if (!refs || !refs.track) return 0;
    const rect = refs.track.getBoundingClientRect();
    const ratio = clamp((e.clientX - rect.left) / Math.max(1, rect.width), 0, 1);
    const n = books.length;
    if (n > 1 && window.Shelf) window.Shelf.setIndex(Math.round(ratio * (n - 1)));
    return ratio;
  }

  function wire() {
    const { track, prev, next } = refs;

    track.addEventListener('pointerdown', (e) => {
      if (e.button !== 0) return;
      e.preventDefault();
      dragging = true;
      try { track.setPointerCapture(e.pointerId); } catch (err) { /* not captured */ }
      seekFromEvent(e);
      track.focus();
    });

    track.addEventListener('pointermove', (e) => {
      if (!refs) return;
      if (dragging) {
        seekFromEvent(e);
        return;
      }
      const rect = track.getBoundingClientRect();
      const ratio = clamp((e.clientX - rect.left) / Math.max(1, rect.width), 0, 1);
      const n = books.length;
      hoverIdx = n ? clamp(Math.round(ratio * (n - 1)), 0, n - 1) : -1;
    });

    const endDrag = (e) => {
      if (!dragging) return;
      dragging = false;
      try { track.releasePointerCapture(e.pointerId); } catch (err) { /* released */ }
    };
    track.addEventListener('pointerup', endDrag);
    track.addEventListener('pointercancel', endDrag);
    track.addEventListener('pointerleave', () => {
      hoverIdx = -1;
      lastReadout = '';
    });

    track.addEventListener('keydown', (e) => {
      if (e.key === 'ArrowLeft') { window.Shelf.stepBy(-1); e.preventDefault(); e.stopPropagation(); }
      else if (e.key === 'ArrowRight') { window.Shelf.stepBy(1); e.preventDefault(); e.stopPropagation(); }
      else if (e.key === 'Home') { window.Shelf.setIndex(0); e.preventDefault(); e.stopPropagation(); }
      else if (e.key === 'End') { window.Shelf.setIndex(Math.max(0, books.length - 1)); e.preventDefault(); e.stopPropagation(); }
      else if (e.key === 'Enter' || e.key === ' ') { window.Shelf.openActive(); e.preventDefault(); e.stopPropagation(); }
    });

    if (prev) prev.addEventListener('click', () => window.Shelf.stepBy(-1));
    if (next) next.addEventListener('click', () => window.Shelf.stepBy(1));
  }

  /* ---- lifecycle ---------------------------------------------------------- */

  function destroy() {
    running = false;
    if (raf) cancelAnimationFrame(raf);
    raf = 0;
    refs = null;
    books = [];
    dragging = false;
    hoverIdx = -1;
    lastFill = -1;
    lastAngle = null;
    lastReadout = '';
  }

  function mount(root) {
    destroy();
    const payload = root && pending.get(root);
    if (!root || !payload || !window.Shelf) return false;

    const stage = root.querySelector('.archive__stage');
    const track = root.querySelector('.tape__track');
    if (!stage || !track) return false;

    books = payload.books.slice();

    refs = {
      root,
      stage,
      track,
      prev: root.querySelector('.tape__reel--prev'),
      next: root.querySelector('.tape__reel--next'),
      fill: root.querySelector('.tape__fill'),
      head: root.querySelector('.tape__head'),
      bars: Array.from(root.querySelectorAll('.tape__bar')),
      // The reels are the previous/next controls; they live inside the deck
      // that hero() built, so mount() resolves them by class.
      prev: root.querySelector('.tape__reel--prev'),
      next: root.querySelector('.tape__reel--next'),
      leftSpokes: root.querySelector('.tape__reel--prev .tape__spokes'),
      rightSpokes: root.querySelector('.tape__reel--next .tape__spokes'),
      leftPack: root.querySelector('.tape__reel--prev .tape__pack'),
      rightPack: root.querySelector('.tape__reel--next .tape__pack'),
      nowIndex: root.querySelector('.tape__index'),
      nowTitle: root.querySelector('.tape__title'),
      specA: root.querySelector('.tape__author'),
      specB: root.querySelector('.tape__pages')
    };

    wire();

    // The shelf measures the stage on render, so the stage must already have a
    // box: this is why mount() runs after the hero is in the document.
    window.Shelf.render(stage, books, payload.startId);

    running = true;
    raf = requestAnimationFrame(frame);
    return true;
  }

  window.Archive = {
    hero,
    mount,
    destroy,
    isActive: () => Boolean(refs)
  };
})();
