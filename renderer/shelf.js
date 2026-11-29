/* ============================================================================
   Shelf — the library as a curved row of books, in three dimensions.

   Contract (interface lock):
     window.Shelf.render(container, books) -> Element   idempotent; replaces
                                                        the previous shelf
     window.Shelf.destroy()                -> void
     window.Shelf.isActive()               -> boolean
     window.Shelf.position()               -> {index, total, activeId}
     window.Shelf.openActive()             -> void

   The effect, and why the geometry is what it is
     Every book is a 3D slab: a spine plane facing the reader at rest, and a
     cover plane standing perpendicular to it. The pivot turns by -90deg at the
     centre of the row and by up to 26deg at the edges, so the book you are on
     swings its cover out to face you while its neighbours present their spines.
     Nothing fades: the turn is the reveal.

       H   cover height,  d cover width,  ws book thickness (spine)
       arcB(r)   the half-slot offset that keeps the centre book a full cover
                 wide and its neighbours a spine wide
       scl(u)    1 / (1 + (|u|/U)^1.6)
       z = P(1 - 1/scl)      so the projection scale is exactly scl
       x = xsc(u) / scl      screen x, far books packed tighter
       y = yo / scl          yo sinks with distance: the bowl

     Because P/(P - z) == scl, a point projects to (origin + xsc, origin + yo)
     exactly, which is what makes hit-testing analytic instead of a DOM query.

   Guarantees
     * Bounded DOM: at most POOL books exist whatever the library size; slots
       are rebound by index, never re-appended.
     * Position survives a repaint: the centred book is restored by id.
     * Keyboard: Left/Right/Home/End move, Enter/Space opens.
     * prefers-reduced-motion: no spring, no tilt, no caption slide.
   ========================================================================== */
(() => {
  'use strict';

  const P = 1400;
  const POOL = 25;
  const SPRING = 5.2;
  const SPRING_DRAG = 18;
  const RULER_MAX_TICKS = 48;
  const CAPTION_ROOM = 96;

  const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
  const smoothstep = (x) => {
    const t = clamp(x, 0, 1);
    return t * t * (3 - 2 * t);
  };
  const reduced = () =>
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  const titleOf = (b) =>
    window.Library && window.Library.titleOf ? window.Library.titleOf(b) : b.title;
  const authorOf = (b) =>
    window.Library && window.Library.authorOf ? window.Library.authorOf(b) : b.author;

  const STATE_LABEL = {
    local: 'On this Mac',
    remote: 'Streams from the cloud',
    offline: 'Available offline',
    unavailable: 'File missing'
  };

  /* ---- module state ------------------------------------------------------- */

  let refs = null;
  let books = [];
  let N = 0;
  let s = 0;
  let T = 0;
  let last = 0;
  let raf = 0;
  let running = false;

  let H = 0;
  let d = 0;
  let ws = 0;
  let gap = 0;
  let U = 0;
  let cy = 0;
  let W = 0;
  let HH = 0;
  let XS = [0];

  let pool = [];
  let winStart = -2;
  let lifts = [];
  let proj = [];
  let hovered = -1;
  let tiltX = 0;
  let tiltY = 0;
  let mx = 0;
  let my = 0;

  let dragging = false;
  let dragX0 = 0;
  let dragT0 = 0;
  let moved = false;
  let suppressClick = false;

  let activeIdx = -1;
  let lastActiveId = null;
  let capDir = 1;
  let dotPos = 0;
  let wheelTimer = 0;
  let caption = null;

  /* ---- geometry ----------------------------------------------------------- */

  /** Half-slot offset: the centre book occupies a full cover width, its
   *  neighbours a spine, and the transition is smooth rather than stepped. */
  function arcB(r) {
    const a = Math.abs(r);
    if (a < 1) return (r + Math.sin(Math.PI * r) / Math.PI) / 2;
    return r < 0 ? -0.5 : 0.5;
  }

  function arcF(r) {
    return r * (ws + gap) + (d - ws + 1.4 * gap) * arcB(r);
  }

  function scl(u) {
    return 1 / (1 + Math.pow(Math.abs(u) / U, 1.6));
  }

  function buildXS() {
    XS = [0];
    let acc = 0;
    for (let u = 2; u <= 3 * U; u += 2) {
      acc += 2 / (1 + Math.pow(u / U, 1.6));
      XS.push(acc);
    }
  }

  function xsc(u) {
    const a = Math.abs(u) / 2;
    const i = Math.floor(a);
    if (i >= XS.length - 1) return Math.sign(u) * XS[XS.length - 1];
    const f = a - i;
    return Math.sign(u) * (XS[i] + (XS[i + 1] - XS[i]) * f);
  }

  function measure() {
    const rect = refs.root.getBoundingClientRect();
    W = Math.max(320, rect.width);
    HH = Math.max(240, rect.height);

    const rulerArea = parseFloat(
      getComputedStyle(refs.root).getPropertyValue('--ruler-area')
    ) || 88;

    cy = Math.round(HH * 0.41);

    // The cover is sized like the archive's: half the pane tall, a third of it
    // wide, and never so tall that it eats the caption or the ruler.
    const roomBelow = 2 * (HH - rulerArea - CAPTION_ROOM - 12 - cy);
    H = Math.round(clamp(Math.min(HH * 0.5, W * 0.36, roomBelow), 130, 520));
    d = Math.round(H * (2 / 3));
    ws = Math.max(10, Math.round(H * 0.072));
    gap = Math.round(H * 0.035);
    U = H * (W < 760 ? 1.05 : 1.3);

    refs.root.style.setProperty('--shelf-h', H + 'px');
    refs.root.style.setProperty('--shelf-d', d + 'px');
    refs.root.style.setProperty('--shelf-ws', ws + 'px');
    // Exact projection requires the vanishing point to sit on the row's centre.
    refs.root.style.perspectiveOrigin = '50% ' + cy + 'px';
    refs.ring.style.left = (W / 2 - d / 2 - 6) + 'px';
    refs.ring.style.top = (cy + H * 0.36) + 'px';
    refs.floor.style.top = (cy + H * 0.5 - 56) + 'px';
    refs.caption.style.top = (cy + H * 0.5 + HH * 0.045) + 'px';

    buildXS();
  }

  /* ---- pool --------------------------------------------------------------- */

  function clothFor(book) {
    const key = String(book.id != null ? book.id : book.title || '');
    let h = 2166136261;
    for (let i = 0; i < key.length; i++) {
      h ^= key.charCodeAt(i);
      h = Math.imul(h, 16777619);
    }
    return 'var(--cloth-' + ((Math.abs(h) % 7) + 1) + ')';
  }

  function makeItem() {
    const el = document.createElement('div');
    el.className = 'shelfview__book';
    el.setAttribute('role', 'option');
    el.setAttribute('aria-selected', 'false');

    const spine = document.createElement('div');
    spine.className = 'shelfview__spine';
    const spineTitle = document.createElement('span');
    spineTitle.className = 'shelfview__spine-title';
    spine.appendChild(spineTitle);

    const cover = document.createElement('div');
    cover.className = 'shelfview__cover';

    el.appendChild(spine);
    el.appendChild(cover);
    return { el, spine, spineTitle, cover, handle: null, index: -1 };
  }

  function releaseItem(item) {
    if (item.handle) {
      try { item.handle.destroy(); } catch (err) { /* loader already reset */ }
      item.handle = null;
    }
  }

  function bind(item, idx) {
    if (item.index === idx) return;
    item.index = idx;
    releaseItem(item);
    item.cover.replaceChildren();

    const book = idx >= 0 && idx < N ? books[idx] : null;
    if (!book) {
      item.el.hidden = true;
      item.el.classList.remove('is-favorite');
      item.el.removeAttribute('id');
      return;
    }

    const isFav = Boolean(book.is_favorite);
    item.el.hidden = false;
    item.el.classList.toggle('is-favorite', isFav);
    item.el.id = 'shelf-book-' + idx;
    item.el.dataset.bookId = String(book.id);
    item.el.setAttribute('aria-label', titleOf(book));

    item.spine.style.setProperty('--cloth', clothFor(book));
    item.spineTitle.textContent = (titleOf(book) || '').toUpperCase();

    // The plate holds the shape and the identity while the cover is fetched,
    // and stays if the document cannot produce artwork at all.
    const plate = document.createElement('div');
    plate.className = 'shelfview__plate';
    const title = document.createElement('div');
    title.className = 'shelfview__plate-title';
    title.textContent = titleOf(book) || 'Untitled';
    const rule = document.createElement('div');
    rule.className = 'shelfview__plate-rule';
    plate.append(title, rule);
    item.cover.appendChild(plate);

    if (window.Library && window.Library.thumbInto) {
      item.handle = window.Library.thumbInto(item.cover, book, 'grid');
    }

    if (isFav) {
      const badge = document.createElement('span');
      badge.className = 'shelfview__fav';
      badge.setAttribute('aria-hidden', 'true');
      if (window.Icons && typeof window.Icons.icon === 'function') {
        badge.appendChild(window.Icons.icon('heart', { size: 11 }));
      } else {
        badge.innerHTML =
          '<svg viewBox="0 0 24 24" width="11" height="11" fill="currentColor" aria-hidden="true">' +
          '<path d="M12 21.35l-1.45-1.32C5.4 15.36 2 12.28 2 8.5 2 5.42 4.42 3 7.5 3c1.74 0 3.41.81 4.5 2.09C13.09 3.81 14.76 3 16.5 3 19.58 3 22 5.42 22 8.5c0 3.78-3.4 6.86-8.55 11.54L12 21.35z"/></svg>';
      }
      item.cover.appendChild(badge);
    }
  }

  function rebind(start) {
    for (let i = 0; i < pool.length; i++) {
      bind(pool[i], start + i < N ? start + i : -1);
    }
  }

  /* ---- painting ----------------------------------------------------------- */

  function paint() {
    const start = clamp(Math.round(s) - (POOL >> 1), 0, Math.max(0, N - POOL));
    if (start !== winStart) {
      winStart = start;
      rebind(start);
    }

    for (let i = 0; i < pool.length; i++) {
      const item = pool[i];
      const v = start + i;
      if (!item || item.index !== v || v >= N) continue;

      const r = v - s;
      const o = smoothstep(Math.max(0, 1 - Math.abs(r)));
      const u = arcF(r);

      if (Math.abs(u) > U * 1.95) {
        if (!item.el.hidden) item.el.style.visibility = 'hidden';
        proj[i] = null;
        continue;
      }
      if (item.el.style.visibility === 'hidden') item.el.style.visibility = '';

      const sc = scl(u);
      const k = 1 / sc;
      const lift = lifts[i] || 0;

      const z = P * (1 - k) + o * H * 0.1;
      const x = xsc(u) * k;
      const yo = H * 0.5 * (1 - sc) * 0.42 + o * H * 0.012 - lift * H * 0.05;
      const y = yo * k;
      const sg = u < 0 ? -1 : 1;
      const ry = sg * Math.min(1, Math.abs(u) / U) * 26 * (1 - o) - 90 * o + tiltY * o;
      const rx = tiltX * o;

      item.el.style.transform =
        'translate3d(' + x.toFixed(2) + 'px,' + (cy + y).toFixed(2) + 'px,' + z.toFixed(2) +
        'px) rotateX(' + rx.toFixed(3) + 'deg) rotateY(' + ry.toFixed(3) + 'deg)';
      item.el.style.zIndex = String(Math.round(3000 + z));

      item.spine.style.setProperty(
        '--shade', Math.min(0.6, o * 0.55 + (1 - sc) * 0.32).toFixed(3)
      );
      item.cover.style.setProperty('--shade', ((1 - o) * 0.82).toFixed(3));

      // Exact projected box, used for hit-testing (P/(P - z) === sc).
      proj[i] = {
        idx: v,
        x: W / 2 + xsc(u),
        y: cy + yo,
        hw: (ws * sc * (1 - o) + d * sc * o) / 2,
        hh: (H * sc) / 2,
        z,
        o
      };
    }
  }

  function pick(localX, localY) {
    // Boxes overlap at the edges of the row, so the nearest box centre wins
    // rather than the nearest plane: a click on a spine belongs to that spine
    // even when the book beside it is a few pixels closer to the eye.
    let best = null;
    let bestD = 0;
    for (const p of proj) {
      if (!p) continue;
      if (
        localX < p.x - p.hw || localX > p.x + p.hw ||
        localY < p.y - p.hh || localY > p.y + p.hh
      ) continue;
      const dx = localX - p.x;
      const dy = localY - p.y;
      const d = dx * dx + dy * dy;
      if (!best || d < bestD) {
        best = p;
        bestD = d;
      }
    }
    return best;
  }

  /* ---- caption ------------------------------------------------------------ */

  function slideLine(el, text, dir, instant) {
    if (!el) return el;
    if (el.textContent === text) return el;
    if (instant || reduced()) {
      el.textContent = text;
      return el;
    }
    const mask = el.parentNode;
    const next = document.createElement('span');
    next.className = el.className;
    next.textContent = text;
    next.style.cssText = 'position:absolute;left:0;right:0;top:0';
    mask.appendChild(next);

    const opts = { duration: 620, easing: 'cubic-bezier(.2,.8,.2,1)', fill: 'both' };
    const out = el.animate(
      [{ transform: 'translateY(0%)' }, { transform: 'translateY(' + (-dir * 108) + '%)' }],
      opts
    );
    const inn = next.animate(
      [{ transform: 'translateY(' + (dir * 108) + '%)' }, { transform: 'translateY(0%)' }],
      opts
    );
    inn.finished
      .then(() => {
        el.remove();
        next.style.cssText = '';
        out.cancel();
        inn.cancel();
      })
      .catch(() => {});
    return next;
  }

  function setCaption(idx, dir, instant) {
    const book = books[idx];
    if (!book || !caption) return;
    const state = window.Library.stateOf(book);
    const meta = book.page_count
      ? book.page_count + (book.page_count === 1 ? ' page' : ' pages') + ' — ' + (STATE_LABEL[state] || '')
      : STATE_LABEL[state] || '';
    caption.title = slideLine(caption.title, titleOf(book) || 'Untitled', dir, instant);
    caption.sub = slideLine(caption.sub, (authorOf(book) || 'Unfiled').toUpperCase(), dir, instant);
    caption.meta = slideLine(caption.meta, meta, dir, instant);
  }

  /* ---- loop --------------------------------------------------------------- */

  function step(now) {
    if (!running) return;
    raf = requestAnimationFrame(step);
    if (!refs) return;

    let dt = (now - last) / 1000;
    last = now;
    if (!(dt > 0)) dt = 0;
    if (dt > 0.05) dt = 0.05;

    const k = dragging ? SPRING_DRAG : SPRING;
    if (reduced()) {
      s = T;
    } else {
      s += (T - s) * (1 - Math.exp(-k * dt));
    }
    s = clamp(s, 0, Math.max(0, N - 1));
    T = clamp(T, 0, Math.max(0, N - 1));

    // Tilt belongs to the book you are on: it answers the pointer only when it
    // is settled at the centre and the pointer is over its cover.
    const settled = Math.abs(T - s) < 0.3;
    const overCover =
      settled && Math.abs(mx - W / 2) < d * 0.55 && Math.abs(my - cy) < H * 0.55;
    let tgY;
    let tgX;
    if (overCover && !dragging) {
      tgY = ((mx - W / 2) / (d * 0.55)) * 7;
      tgX = (-(my - cy) / (H * 0.55)) * 4;
    } else {
      tgY = ((mx - W / 2) / Math.max(1, W)) * 3;
      tgX = 0;
    }
    const e7 = reduced() ? 1 : 1 - Math.exp(-7 * dt);
    tiltY += (tgY - tiltY) * e7;
    tiltX += (tgX - tiltX) * e7;

    for (let i = 0; i < pool.length; i++) {
      const v = winStart + i;
      const target = v === hovered ? 1 : 0;
      lifts[i] += (target - lifts[i]) * (reduced() ? 1 : 1 - Math.exp(-12 * dt));
      if (lifts[i] < 0.0005) lifts[i] = 0;
    }

    paint();

    const idx = clamp(Math.round(s), 0, Math.max(0, N - 1));
    if (idx !== activeIdx) {
      let dir = T - s;
      if (Math.abs(dir) < 1e-4) dir = capDir;
      capDir = dir < 0 ? -1 : 1;
      activeIdx = idx;
      if (books[idx]) lastActiveId = books[idx].id;
      setCaption(idx, capDir);
      refs.root.setAttribute('aria-activedescendant', 'shelf-book-' + idx);
      for (const item of pool) {
        if (item.index >= 0) {
          item.el.setAttribute('aria-selected', item.index === idx ? 'true' : 'false');
        }
      }
      if (refs.count) refs.count.textContent = (idx + 1) + ' / ' + N;
    }

    const frac = N > 1 ? s / (N - 1) : 0;
    dotPos += (frac - dotPos) * (reduced() ? 1 : 1 - Math.exp(-14 * dt));
    refs.dot.style.left = (clamp(dotPos, 0, 1) * 100).toFixed(3) + '%';

    const rs = smoothstep(Math.max(0, 1 - Math.abs(T - s) * 3));
    refs.ring.style.transform = 'scale(' + rs.toFixed(3) + ')';
  }

  /* ---- actions ------------------------------------------------------------ */

  function openActive() {
    if (!N) return;
    const idx = clamp(Math.round(s), 0, N - 1);
    const item = pool.find((p) => p.index === idx);
    if (item && window.OpenEffect) window.OpenEffect.captureFrom(item.cover);
    const book = books[idx];
    if (book && window.Library && window.Library.openBook) {
      window.Library.openBook(book);
    }
  }

  function stepBy(delta) {
    if (!N) return;
    T = clamp(Math.round(s) + delta, 0, N - 1);
  }

  function settleSoon() {
    clearTimeout(wheelTimer);
    wheelTimer = setTimeout(() => {
      T = clamp(Math.round(T), 0, Math.max(0, N - 1));
    }, 160);
  }

  /* ---- input -------------------------------------------------------------- */

  function wire() {
    // The gesture belongs to the surface, not to the stage: a face turned in
    // three dimensions is not hit-tested by the browser (a click on the centre
    // cover resolves to the root), so nothing that lives on the faces can own
    // the pointer. Every position is resolved analytically through pick().
    const stage = refs.root;

    stage.addEventListener('pointerdown', (e) => {
      if (e.button !== 0) return;
      if (e.target.closest('button')) return;
      dragging = true;
      moved = false;
      suppressClick = false;
      dragX0 = e.clientX;
      dragT0 = T;
      try { stage.setPointerCapture(e.pointerId); } catch (err) { /* not captured */ }
    });

    stage.addEventListener('pointermove', (e) => {
      const rect = refs.root.getBoundingClientRect();
      mx = e.clientX - rect.left;
      my = e.clientY - rect.top;

      if (!dragging) {
        const hit = pick(mx, my);
        hovered = hit ? hit.idx : -1;
        return;
      }
      const dx = e.clientX - dragX0;
      if (Math.abs(dx) > 5) moved = true;
      if (moved) T = clamp(dragT0 - dx / (ws + gap), 0, Math.max(0, N - 1));
    });

    const endDrag = (e) => {
      if (!dragging) return;
      dragging = false;
      if (!moved) {
        const rect = refs.root.getBoundingClientRect();
        const hit = pick(e.clientX - rect.left, e.clientY - rect.top);
        if (hit) {
          if (Math.abs(hit.idx - s) < 0.5) openActive();
          else T = hit.idx;
        }
        suppressClick = true;
      } else {
        T = clamp(Math.round(T), 0, Math.max(0, N - 1));
      }
      try { stage.releasePointerCapture(e.pointerId); } catch (err) { /* released */ }
    };
    stage.addEventListener('pointerup', endDrag);
    stage.addEventListener('pointercancel', () => {
      dragging = false;
      moved = false;
    });
    stage.addEventListener('pointerleave', () => {
      hovered = -1;
    });

    stage.addEventListener('wheel', (e) => {
      const delta = Math.abs(e.deltaY) > Math.abs(e.deltaX) ? e.deltaY : e.deltaX;
      if (!delta) return;
      e.preventDefault();
      T = clamp(T + (delta / (ws + gap)) * 0.5, 0, Math.max(0, N - 1));
      settleSoon();
    }, { passive: false });

    refs.root.addEventListener('keydown', (e) => {
      if (e.key === 'ArrowLeft') { stepBy(-1); e.preventDefault(); e.stopPropagation(); }
      else if (e.key === 'ArrowRight') { stepBy(1); e.preventDefault(); e.stopPropagation(); }
      else if (e.key === 'Home') { T = 0; e.preventDefault(); e.stopPropagation(); }
      else if (e.key === 'End') { T = Math.max(0, N - 1); e.preventDefault(); e.stopPropagation(); }
      else if (e.key === 'Enter' || e.key === ' ') {
        openActive();
        e.preventDefault();
        e.stopPropagation();
      }
    });

    refs.hit.addEventListener('pointerdown', (e) => {
      const rect = refs.hit.getBoundingClientRect();
      if (!rect.width) return;
      const f = clamp((e.clientX - rect.left) / rect.width, 0, 1);
      T = f * Math.max(0, N - 1);
      settleSoon();
    });

    refs.prev.addEventListener('click', () => stepBy(-1));
    refs.next.addEventListener('click', () => stepBy(1));

    // The ring is the archive's play control: it rides the active cover and
    // only accepts the pointer once it has settled out (scale > 0), which the
    // archive theme enables with pointer-events. Keyboard users have Enter on
    // the shelf root, so this stays a pointing-device shortcut.
    refs.ring.addEventListener('click', (e) => {
      e.stopPropagation();
      openActive();
    });

    window.addEventListener('resize', onResize);
  }

  function onResize() {
    if (!refs) return;
    measure();
    paint();
  }

  /* ---- build -------------------------------------------------------------- */

  function teardown(clearPosition) {
    running = false;
    if (raf) cancelAnimationFrame(raf);
    raf = 0;
    clearTimeout(wheelTimer);
    for (const item of pool) releaseItem(item);
    pool = [];
    proj = [];
    winStart = -2;
    activeIdx = -1;
    dotPos = 0;
    hovered = -1;
    if (refs) {
      window.removeEventListener('resize', onResize);
      if (refs.root.parentNode) refs.root.parentNode.removeChild(refs.root);
    }
    refs = null;
    caption = null;
    books = [];
    N = 0;
    s = 0;
    T = 0;
    // A refreshed shelf keeps its place (you just closed a book); a shelf you
    // left and came back to forgets it, so the next visit can choose its own
    // opening book instead of restoring an old one.
    if (clearPosition) lastActiveId = null;
  }

  function build(container) {
    const root = document.createElement('div');
    root.className = 'shelfview';
    root.tabIndex = 0;
    root.setAttribute('role', 'listbox');
    root.setAttribute('aria-label', 'Book shelf');
    root.setAttribute('aria-orientation', 'horizontal');

    const floor = document.createElement('div');
    floor.className = 'shelfview__floor';
    root.appendChild(floor);

    const stage = document.createElement('div');
    stage.className = 'shelfview__stage';
    root.appendChild(stage);

    const ring = document.createElement('div');
    ring.className = 'shelfview__ring';
    ring.setAttribute('aria-hidden', 'true');
    ring.innerHTML =
      '<svg viewBox="0 0 16 16" fill="currentColor" aria-hidden="true">' +
      '<path d="M4 2.6 13 8l-9 5.4Z"/></svg>';
    root.appendChild(ring);

    const cap = document.createElement('div');
    cap.className = 'shelfview__caption';
    cap.setAttribute('aria-live', 'polite');
    const mk = (cls) => {
      const mask = document.createElement('div');
      mask.className = 'shelfview__mask';
      const span = document.createElement('span');
      span.className = 'shelfview__' + cls;
      mask.appendChild(span);
      cap.appendChild(mask);
      return span;
    };
    const title = mk('title');
    const sub = mk('sub');
    const ruleRow = document.createElement('div');
    ruleRow.className = 'shelfview__mask';
    const rule = document.createElement('i');
    rule.className = 'shelfview__rule';
    ruleRow.appendChild(rule);
    cap.appendChild(ruleRow);
    const meta = mk('meta');
    root.appendChild(cap);

    const arrow = (cls, path, label) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'shelfview__arrow ' + cls;
      btn.setAttribute('aria-label', label);
      btn.innerHTML =
        '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" ' +
        'stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' + path + '</svg>';
      root.appendChild(btn);
      return btn;
    };
    const prev = arrow('shelfview__arrow--l', '<path d="M14.5 5 7.5 12l7 7"/>', 'Previous book');
    const next = arrow('shelfview__arrow--r', '<path d="M9.5 5l7 7-7 7"/>', 'Next book');

    const ruler = document.createElement('div');
    ruler.className = 'shelfview__ruler';
    const line = document.createElement('div');
    line.className = 'shelfview__line';
    const ticks = document.createElement('div');
    const dot = document.createElement('div');
    dot.className = 'shelfview__dot';
    const hit = document.createElement('div');
    hit.className = 'shelfview__hit';
    const count = document.createElement('span');
    count.className = 'shelfview__count';
    ruler.append(line, ticks, dot, hit, count);
    root.appendChild(ruler);

    container.replaceChildren(root);

    refs = { root, stage, floor, ring, prev, next, dot, hit, count, ticks, caption: cap };
    caption = { title, sub, meta };

    return refs;
  }

  function buildRuler() {
    const { ticks } = refs;
    ticks.replaceChildren();
    const n = Math.min(RULER_MAX_TICKS, Math.max(2, N));
    for (let i = 0; i < n; i++) {
      const t = document.createElement('i');
      const major = i === 0 || i === n - 1 || i % Math.round(n / 8) === 0;
      t.className = 'shelfview__tick shelfview__tick--' + (major ? 'maj' : 'min');
      t.style.left = (n === 1 ? 0 : (i / (n - 1)) * 100) + '%';
      ticks.appendChild(t);
    }
  }

  /**
   * Place favourite books in the centre of the 3D shelf, radiating outward
   * (0, +1, -1, +2, -2, ...), while non-favourites fill the remaining slots
   * in their original relative order.
   */
  function orderWithFavouritesCentered(list) {
    if (!Array.isArray(list) || list.length <= 1) {
      return Array.isArray(list) ? list.slice() : [];
    }
    const favs = [];
    const others = [];
    for (const b of list) {
      if (b && b.is_favorite) favs.push(b);
      else others.push(b);
    }
    if (!favs.length) return list.slice();

    const len = list.length;
    const out = new Array(len);
    const center = Math.floor(len / 2);
    let favIdx = 0;
    for (let step = 0; step <= len && favIdx < favs.length; step++) {
      const offset = step === 0 ? 0 : (step % 2 === 1 ? Math.ceil(step / 2) : -Math.ceil(step / 2));
      const slot = center + offset;
      if (slot >= 0 && slot < len && out[slot] === undefined) {
        out[slot] = favs[favIdx++];
      }
    }
    let otherIdx = 0;
    for (let i = 0; i < len; i++) {
      if (out[i] === undefined) out[i] = others[otherIdx++];
    }
    return out;
  }

  function render(container, list, startId) {
    teardown(false);
    books = orderWithFavouritesCentered(list);
    N = books.length;

    build(container);

    if (N === 0) {
      // Never a blank surface: an empty shelf says what it is and what to do.
      const box = document.createElement('div');
      box.className = 'shelfview__none';
      if (window.Library && window.Library.emptyState) {
        box.appendChild(window.Library.emptyState({
          icon: 'books',
          title: 'Nothing on the shelf yet',
          body: 'Import a book and it will take its place here.'
        }));
      }
      refs.root.appendChild(box);
      refs.count.textContent = '0 / 0';
      return refs.root;
    }

    measure();

    // Restore the book that was centred before this repaint; a first paint may
    // be told where to open, which is how the front page lands on the book you
    // are already reading instead of on the far left of the row.
    let idx = lastActiveId != null
      ? books.findIndex((b) => String(b.id) === String(lastActiveId))
      : -1;
    // The remembered book may not be in this row (a different view, a run of
    // search): fall back to the caller's hint, then to the centre favourite or first book.
    if (idx < 0 && startId != null) {
      idx = books.findIndex((b) => String(b.id) === String(startId));
    }
    if (idx < 0) {
      const center = Math.floor(N / 2);
      if (books[center] && books[center].is_favorite) {
        idx = center;
      } else {
        const firstFav = books.findIndex((b) => b && b.is_favorite);
        idx = firstFav >= 0 ? firstFav : 0;
      }
    }
    s = T = idx;
    activeIdx = -1;
    dotPos = N > 1 ? idx / (N - 1) : 0;

    for (let i = 0; i < Math.min(POOL, N); i++) pool.push(makeItem());
    for (const item of pool) refs.stage.appendChild(item.el);
    lifts = new Array(pool.length).fill(0);
    proj = new Array(pool.length).fill(null);

    buildRuler();

    const rect = refs.root.getBoundingClientRect();
    mx = rect.width / 2;
    my = rect.height / 2;

    wire();
    paint();
    // Seed the caption without a slide: the first paint is not a change.
    setCaption(clamp(idx, 0, N - 1), 1, true);

    running = true;
    last = performance.now();
    raf = requestAnimationFrame(step);

    return refs.root;
  }

  window.Shelf = {
    render,
    destroy: () => teardown(true),
    isActive: () => Boolean(refs),
    position: () => ({
      index: clamp(Math.round(s), 0, Math.max(0, N - 1)),
      total: N,
      activeId: N ? books[clamp(Math.round(s), 0, N - 1)].id : null,
      // Continuous position: the archive tape deck needs the fractional value
      // to rotate its reels while the spring is still settling.
      continuous: N ? s : 0
    }),
    openActive,
    stepBy,
    setIndex: (i) => {
      if (!N) return;
      T = clamp(i, 0, N - 1);
    }
  };
})();
