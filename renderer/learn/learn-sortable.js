/* ============================================================================
   Learn — ordering.

   A pointer-driven reorderer with FLIP animation and a keyboard path. No
   dependency: the interaction is one drag surface, one container and one
   "tell me the new order" callback. Rebuilding the list after a drop is
   deliberately avoided — the DOM is the source of truth at drop time, so what
   the user let go of is exactly what gets saved.

   Keyboard: with a row focused, Alt+ArrowUp / Alt+ArrowDown moves it and saves,
   which is the same write the pointer path performs.
   ========================================================================== */
(() => {
  'use strict';

  const reduceMotion = () =>
    typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  /**
   * @param {HTMLElement} container
   * @param {Object} options
   * @param {string} options.itemSelector
   * @param {string} options.handleSelector
   * @param {(order: number[]) => void} options.onReorder
   * @param {(item: HTMLElement) => number} options.idOf
   * @param {string} [options.activeClass]
   */
  function makeSortable(container, { itemSelector, handleSelector, onReorder, idOf, activeClass = 'is-dragging' }) {
    if (!container) return { destroy() {} };
    let drag = null;

    function items() {
      return [...container.querySelectorAll(itemSelector)];
    }

    function rows() {
      return items();
    }

    function flatten(list) {
      return list.map((item) => idOf(item)).filter((id) => Number.isFinite(id));
    }

    function pointerDown(event) {
      if (event.button != null && event.button > 0) return;
      const handle = event.target.closest(handleSelector);
      if (!handle || !container.contains(handle)) return;
      const item = handle.closest(itemSelector);
      if (!item) return;
      event.preventDefault();
      const rect = item.getBoundingClientRect();
      drag = {
        item,
        pointerId: event.pointerId,
        startY: event.clientY,
        offset: event.clientY - rect.top,
        height: rect.height,
        target: null,
        place: null,
        moved: false
      };
      if (handle.setPointerCapture) {
        try {
          handle.setPointerCapture(event.pointerId);
        } catch (_) {}
      }
      item.classList.add(activeClass);
      document.body.classList.add('learn-dragging');
      window.addEventListener('pointermove', pointerMove);
      window.addEventListener('pointerup', pointerUp);
      window.addEventListener('pointercancel', pointerUp);
    }

    function pointerMove(event) {
      if (!drag) return;
      const dy = event.clientY - drag.startY;
      if (Math.abs(dy) > 3) drag.moved = true;
      drag.item.style.transform = `translate3d(0, ${dy}px, 0)`;

      // Which row would the dragged one sit next to?
      const candidates = rows().filter((row) => row !== drag.item);
      let best = null;
      let bestDistance = Infinity;
      for (const row of candidates) {
        const rect = row.getBoundingClientRect();
        const middle = rect.top + rect.height / 2;
        const distance = Math.abs(event.clientY - middle);
        if (distance < bestDistance) {
          bestDistance = distance;
          best = { row, after: event.clientY > middle };
        }
      }
      if (!best) return;
      if (drag.target && drag.target !== best.row) {
        drag.target.classList.remove('is-drop-before', 'is-drop-after');
      }
      drag.target = best.row;
      best.row.classList.toggle('is-drop-before', !best.after);
      best.row.classList.toggle('is-drop-after', best.after);
      drag.place = best.after ? 'after' : 'before';
    }

    function finish() {
      if (!drag) return;
      const { item, target, place, moved } = drag;
      window.removeEventListener('pointermove', pointerMove);
      window.removeEventListener('pointerup', pointerUp);
      window.removeEventListener('pointercancel', pointerUp);
      document.body.classList.remove('learn-dragging');
      item.classList.remove(activeClass);
      item.style.transform = '';
      if (target) target.classList.remove('is-drop-before', 'is-drop-after');
      drag = null;

      if (!moved || !target || target === item) return;
      // FLIP: remember where every row is, move the dragged one, then animate
      // the difference so nothing teleports.
      const before = new Map(items().map((row) => [row, row.getBoundingClientRect().top]));
      if (place === 'after') target.after(item);
      else target.before(item);
      if (!reduceMotion()) {
        for (const row of items()) {
          const from = before.get(row);
          if (from == null) continue;
          const delta = from - row.getBoundingClientRect().top;
          if (!delta) continue;
          row.animate(
            [{ transform: `translateY(${delta}px)` }, { transform: 'translateY(0)' }],
            { duration: 180, easing: 'cubic-bezier(0.23, 1, 0.32, 1)' }
          );
        }
      }
      onReorder(flatten(items()));
    }

    function pointerUp() {
      finish();
    }

    function keyDown(event) {
      if (!event.altKey || (event.key !== 'ArrowUp' && event.key !== 'ArrowDown')) return;
      const item = event.target.closest(itemSelector);
      if (!item || !container.contains(item)) return;
      // Only act when the event starts in the row itself, not in a text input.
      if (event.target.closest('input, textarea')) return;
      event.preventDefault();
      const list = items();
      const index = list.indexOf(item);
      const next = event.key === 'ArrowUp' ? index - 1 : index + 1;
      if (next < 0 || next >= list.length) return;
      const other = list[next];
      const before = new Map(list.map((row) => [row, row.getBoundingClientRect().top]));
      if (event.key === 'ArrowUp') other.before(item);
      else other.after(item);
      if (!reduceMotion()) {
        for (const row of items()) {
          const from = before.get(row);
          if (from == null) continue;
          const delta = from - row.getBoundingClientRect().top;
          if (!delta) continue;
          row.animate(
            [{ transform: `translateY(${delta}px)` }, { transform: 'translateY(0)' }],
            { duration: 160, easing: 'cubic-bezier(0.23, 1, 0.32, 1)' }
          );
        }
      }
      item.focus({ preventScroll: true });
      onReorder(flatten(items()));
    }

    container.addEventListener('pointerdown', pointerDown);
    container.addEventListener('keydown', keyDown);

    return {
      destroy() {
        container.removeEventListener('pointerdown', pointerDown);
        container.removeEventListener('keydown', keyDown);
        window.removeEventListener('pointermove', pointerMove);
        window.removeEventListener('pointerup', pointerUp);
        window.removeEventListener('pointercancel', pointerUp);
        drag = null;
        document.body.classList.remove('learn-dragging');
      }
    };
  }

  /**
   * Drag a book tile onto a folder row (folder tree). HTML5 drag and drop is
   * used here rather than the pointer sortable because the payload crosses two
   * independent containers; every drop calls `learn.folders.moveBook`, which
   * keeps the source row and the target row consistent in one transaction.
   */
  function makeFolderDropTargets(root, { onDrop }) {
    if (!root) return () => {};
    const handlers = [];
    const rows = root.querySelectorAll('[data-learn-folder]');
    for (const row of rows) {
      const over = (event) => {
        if (!event.dataTransfer || !event.dataTransfer.types.includes('application/x-flipbook-book')) return;
        event.preventDefault();
        event.dataTransfer.dropEffect = 'move';
        row.classList.add('is-drop-target');
      };
      const leave = () => row.classList.remove('is-drop-target');
      const drop = (event) => {
        row.classList.remove('is-drop-target');
        const raw = event.dataTransfer.getData('application/x-flipbook-book');
        if (!raw) return;
        event.preventDefault();
        try {
          onDrop(Number(raw), Number(row.dataset.learnFolder));
        } catch (_) {}
      };
      row.addEventListener('dragover', over);
      row.addEventListener('dragleave', leave);
      row.addEventListener('drop', drop);
      handlers.push({ row, over, leave, drop });
    }
    return () => {
      for (const { row, over, leave, drop } of handlers) {
        row.removeEventListener('dragover', over);
        row.removeEventListener('dragleave', leave);
        row.removeEventListener('drop', drop);
      }
    };
  }

  window.LearnSortable = { makeSortable, makeFolderDropTargets };
})();
