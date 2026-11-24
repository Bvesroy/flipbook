/* ============================================================================
   Navigation motion — behaviour.

   Three jobs, no dependencies and no animation library:

   1. Move one rail element to the active row instead of animating ten rows.
      The rail is a compositor layer, so the movement is a translate and a
      height, never a layout.
   2. Give a hovered row a small perspective tilt and a pointer-tracked
      highlight. Both are CSS custom properties written inside a rAF, so a
      fast pointer cannot queue work.
   3. Tell the content pane which way navigation went, so the existing
      `.is-entering` animation gains a direction.

   Nothing here captures pointer events, intercepts clicks or touches the PDF
   pane. A row still does exactly what `app.js` wired it to do.
   ========================================================================== */
(() => {
  'use strict';

  const reduceMotion = () => typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  const finePointer = () => typeof window.matchMedia === 'function' && window.matchMedia('(hover: hover) and (pointer: fine)').matches;

  let rail = null;
  let railY = 0;
  let railScale = 1;
  let lastIndex = -1;
  let scheduled = 0;
  let activeRow = null;
  let syncing = false;

  // The plate is a fixed 16px tall in CSS and is resized with scaleY, so a
  // navigation never triggers layout inside the sidebar.
  const RAIL_PLATE = 16;

  function navRoot() {
    return document.getElementById('sidebarNav');
  }

  function rows() {
    const root = navRoot();
    if (!root) return [];
    return [...root.querySelectorAll('.navitem[data-view], .navitem[data-collection], .navitem[data-learn-folder]')];
  }

  function ensureRail(root) {
    if (rail && rail.isConnected) return rail;
    rail = document.createElement('div');
    rail.className = 'nav-rail';
    rail.setAttribute('aria-hidden', 'true');
    root.appendChild(rail);
    return rail;
  }

  function moveRail(target, { immediate = false } = {}) {
    const root = navRoot();
    if (!root || !target) {
      if (rail) rail.classList.remove('is-live');
      return;
    }
    const element = ensureRail(root);
    const rootRect = root.getBoundingClientRect();
    const rect = target.getBoundingClientRect();
    // A pill slightly shorter than its row, centred on it.
    const height = Math.max(10, Math.min(16, rect.height - 10));
    const centre = rect.top - rootRect.top + root.scrollTop + rect.height / 2;
    const scale = height / RAIL_PLATE;
    const y = centre - RAIL_PLATE / 2;

    // Position against content, not against the scroll viewport: the rail keeps
    // sitting beside its row while the sidebar scrolls.
    const fromY = railY;
    const fromScale = railScale;
    const frame = (ty, sc) => `translate3d(0, ${ty}px, 0) scaleY(${sc})`;
    element.classList.add('is-live');

    const applies = !immediate && !reduceMotion() && Math.abs(y - fromY) > 0.5;
    if (applies) {
      element
        .animate([{ transform: frame(fromY, fromScale) }, { transform: frame(y, scale) }], {
          duration: 360,
          easing: 'cubic-bezier(0.22, 1.18, 0.36, 1)'
        })
        .finished.catch(() => {})
        .then(() => {
          element.style.transform = frame(railY, railScale);
        });
    }
    element.style.transform = frame(y, scale);
    railY = y;
    railScale = scale;
  }

  function sync({ immediate = false, direction = true } = {}) {
    // This function writes a class onto the rail, and the rail lives inside the
    // observed subtree. Re-entry would make every write schedule another pass.
    if (syncing) return;
    syncing = true;
    try {
      syncInner({ immediate, direction });
    } finally {
      syncing = false;
    }
  }

  function syncInner({ immediate = false, direction = true } = {}) {
    const list = rows();
    const current = list.find((row) => row.classList.contains('is-active') && row.dataset.view !== 'folder');
    activeRow = current || null;
    if (!current) {
      if (rail) rail.classList.remove('is-live');
    } else {
      moveRail(current, { immediate });
      current.setAttribute('aria-current', 'page');
      for (const row of list) if (row !== current) row.removeAttribute('aria-current');
    }

    if (!direction) {
      lastIndex = list.indexOf(current);
      return;
    }
    const index = list.indexOf(current);
    const content = document.getElementById('content');
    if (content && index >= 0 && lastIndex >= 0 && index !== lastIndex) {
      content.dataset.navDir = index > lastIndex ? 'down' : 'up';
      // One frame of ownership: the next paint keeps the direction only for the
      // entrance animation, then the attribute is dropped so a later repaint
      // (an import, a theme change) does not replay a directional slide.
      window.setTimeout(() => {
        if (content.dataset.navDir) delete content.dataset.navDir;
      }, 420);
    }
    if (index >= 0) lastIndex = index;
  }

  /* ------------------------------------------------------------- tilt + glow */

  function writePointer(event, row) {
    const rect = row.getBoundingClientRect();
    const px = Math.max(0, Math.min(rect.width, event.clientX - rect.left));
    const py = Math.max(0, Math.min(rect.height, event.clientY - rect.top));
    row.style.setProperty('--pointer-x', `${px}px`);
    row.style.setProperty('--pointer-y', `${py}px`);
    const nx = (px / rect.width - 0.5) * 2;
    const ny = (py / rect.height - 0.5) * 2;
    row.style.setProperty('--tilt-y', `${(nx * 3).toFixed(2)}deg`);
    row.style.setProperty('--tilt-x', `${(-ny * 2.4).toFixed(2)}deg`);
    row.classList.add('is-pointer');
  }

  function onPointerMove(event) {
    if (reduceMotion() || !finePointer()) return;
    const row = event.target.closest && event.target.closest('.navitem');
    if (!row) return;
    if (scheduled) return;
    scheduled = window.requestAnimationFrame(() => {
      scheduled = 0;
      if (!row.isConnected) return;
      writePointer(event, row);
    });
  }

  function onPointerOut(event) {
    const row = event.target.closest && event.target.closest('.navitem');
    if (!row) return;
    if (row.contains(event.relatedTarget)) return;
    row.classList.remove('is-pointer');
    row.style.setProperty('--tilt-x', '0deg');
    row.style.setProperty('--tilt-y', '0deg');
  }

  /* ------------------------------------------------------------------ wiring */

  function attach() {
    const root = navRoot();
    if (!root) return;
    ensureRail(root);
    sync({ immediate: true, direction: false });

    root.addEventListener('pointermove', onPointerMove, { passive: true });
    root.addEventListener('pointerout', onPointerOut, { passive: true });
    root.addEventListener('scroll', () => moveRail(activeRow, { immediate: true }), { passive: true });

    // The active row is re-derived by `app.js` in `renderSidebar()`, which runs
    // after every navigation, history move and restore. That call is the update
    // signal, so this module never observes the nav tree: an observer here
    // would see the rail's own class write and schedule itself again, which
    // pins the renderer. A click is handled because the active class changes
    // after the click's own handler runs.
    root.addEventListener('click', () => window.setTimeout(() => sync(), 0), { passive: true });

    window.addEventListener('resize', () => moveRail(activeRow, { immediate: true }));

    // Sidebar collapse: flag it for one transition so labels can fade with the
    // width instead of snapping out after it.
    const sidebar = document.getElementById('sidebar');
    const app = document.getElementById('app');
    if (sidebar) {
      let collapsing = false;
      let timer = 0;
      // Flag the shrink for one transition so labels can fade with the width
      // rather than after it. `collapsing` is the guard that matters: this
      // function writes a class onto the sidebar, and an observer of the
      // sidebar's own classes would see that write and call it again, pinning
      // the renderer at 100% CPU. Observe the app shell instead, never the
      // element this function mutates.
      const flag = () => {
        if (collapsing) return;
        collapsing = true;
        sidebar.classList.add('is-collapsing');
        window.clearTimeout(timer);
        timer = window.setTimeout(() => {
          collapsing = false;
          sidebar.classList.remove('is-collapsing');
        }, 300);
      };
      for (const id of ['toggleSidebar', 'sidebarToggle', 'brandToggle']) {
        const toggle = document.getElementById(id);
        if (toggle) toggle.addEventListener('click', () => window.requestAnimationFrame(flag));
      }
      if (app) {
        new MutationObserver(() => {
          if (sidebar.classList.contains('sidebar-hidden')) flag();
        }).observe(app, { attributes: true, attributeFilter: ['class'] });
      }
    }
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', attach, { once: true });
  } else {
    attach();
  }

  window.NavMotion = {
    sync: () => sync({ immediate: false }),
    resync: () => sync({ immediate: true, direction: false })
  };
})();
