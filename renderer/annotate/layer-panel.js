/**
 * renderer/annotate/layer-panel.js
 *
 * The layer inspector for the CAP toolbar: show/hide, lock/unlock, reorder,
 * counts, move the selection between layers, and the arrange/group actions that
 * belong with the stack.
 *
 * The stack is drawn top-most first, the way design tools and Photoshop draw
 * it, while the registry stores it bottom-to-top. The translation is in one
 * place (`rows()`), not scattered through the DOM code.
 *
 * All mutations go through the engine's layer methods so they land in undo
 * history. When a method is missing (an engine older than this file) the panel
 * degrades to a direct registry write plus a repaint and says nothing about it.
 *
 * Browser-only (needs a DOM); the row model is exported for Node tests.
 */
(() => {
  'use strict';

  const L = (typeof window !== 'undefined' && window.CAPLayers) ||
    (typeof require === 'function' ? require('./layers.js') : null);

  /** Rows in display order: top of the stack first. */
  function rows(registry, annotations) {
    const counts = registry.counts(annotations || []);
    return registry
      .describe()
      .slice()
      .reverse()
      .map((layer) => ({
        ...layer,
        count: counts[layer.id] || 0
      }));
  }

  /** Where a selection can legally move, given its types. */
  function layerTargetsFor(selected, registry) {
    if (!selected || !selected.length) return [];
    let allowed = null;
    for (const a of selected) {
      const options = L.allowedLayersForType(a.type);
      allowed = allowed ? allowed.filter((id) => options.includes(id)) : options;
    }
    return (allowed || []).map((id) => registry.describe().find((l) => l.id === id)).filter(Boolean);
  }

  class LayerPanel {
    /**
     * @param {object} options
     * @param {object} options.engine
     * @param {HTMLElement} options.host
     * @param {() => object[]} [options.getSelection]
     * @param {(message: string) => void} [options.onToast]
     */
    constructor(options = {}) {
      this.engine = options.engine;
      this.host = options.host || null;
      this.getSelection = options.getSelection || (() => {
        const ids = this.engine && this.engine.selectedIds ? this.engine.selectedIds : new Set();
        return (this.engine && this.engine.annotations ? this.engine.annotations : []).filter((a) => ids.has(a.id));
      });
      this.onToast = options.onToast || null;
      this.el = null;
      this.isOpen = false;
      this.registry = L.bindEngine(this.engine);
    }

    // -----------------------------------------------------------------------
    // DOM
    // -----------------------------------------------------------------------

    mount() {
      if (this.el || typeof document === 'undefined' || !this.host) return this.el;

      const panel = document.createElement('div');
      panel.className = 'cap-layers';
      panel.id = 'capLayerPanel';
      panel.hidden = true;
      panel.setAttribute('role', 'dialog');
      panel.setAttribute('aria-label', 'Annotation layers');

      const head = document.createElement('header');
      head.className = 'cap-layers__head';
      const title = document.createElement('div');
      title.className = 'cap-layers__title';
      title.innerHTML = '<span class="cap-layers__eyebrow">Layers</span><span class="cap-layers__sub">PDF page is the base layer</span>';
      const close = document.createElement('button');
      close.type = 'button';
      close.className = 'cap-icon-btn';
      close.title = 'Close layers (Esc)';
      close.setAttribute('aria-label', 'Close layers');
      close.textContent = '✕';
      close.addEventListener('click', () => this.close());
      head.append(title, close);

      const list = document.createElement('div');
      list.className = 'cap-layers__list';
      list.setAttribute('role', 'list');

      const move = document.createElement('div');
      move.className = 'cap-layers__move';
      move.hidden = true;
      const moveLabel = document.createElement('label');
      moveLabel.className = 'cap-layers__move-label';
      moveLabel.textContent = 'Move selection';
      const select = document.createElement('select');
      select.className = 'cap-layers__select';
      select.setAttribute('aria-label', 'Move selection to layer');
      moveLabel.appendChild(select);
      move.appendChild(moveLabel);

      const arrange = document.createElement('div');
      arrange.className = 'cap-layers__arrange';
      const actions = [
        { id: 'front', glyph: '⤒', label: 'Bring to front' },
        { id: 'forward', glyph: '↑', label: 'Bring forward' },
        { id: 'backward', glyph: '↓', label: 'Send backward' },
        { id: 'back', glyph: '⤓', label: 'Send to back' },
        { id: 'separator', label: '' },
        { id: 'group', glyph: '⧉', label: 'Group selection' },
        { id: 'ungroup', glyph: '⧈', label: 'Ungroup selection' }
      ];
      for (const action of actions) {
        if (action.id === 'separator') {
          const sep = document.createElement('span');
          sep.className = 'cap-layers__sep';
          arrange.appendChild(sep);
          continue;
        }
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'cap-icon-btn';
        btn.dataset.arrange = action.id;
        btn.title = action.label;
        btn.setAttribute('aria-label', action.label);
        btn.textContent = action.glyph;
        arrange.appendChild(btn);
      }

      const foot = document.createElement('footer');
      foot.className = 'cap-layers__foot';
      const shortcuts = document.createElement('button');
      shortcuts.type = 'button';
      shortcuts.className = 'cap-btn cap-btn--quiet';
      shortcuts.textContent = 'Keyboard Shortcuts…';
      foot.appendChild(shortcuts);

      panel.append(head, list, move, arrange, foot);
      this.host.appendChild(panel);

      this.el = panel;
      this.listEl = list;
      this.moveEl = move;
      this.selectEl = select;
      this.arrangeEl = arrange;

      list.addEventListener('click', (e) => this._onListClick(e));
      list.addEventListener('keydown', (e) => this._onListKeyDown(e));
      list.addEventListener('pointerdown', (e) => this._onDragStart(e));
      select.addEventListener('change', () => {
        this.moveSelectionTo(select.value);
        select.value = '';
      });
      arrange.addEventListener('click', (e) => {
        const btn = e.target.closest('[data-arrange]');
        if (!btn) return;
        this.runArrange(btn.dataset.arrange);
      });
      shortcuts.addEventListener('click', () => {
        if (window.CAPShortcuts && window.CAPShortcuts.openEditor) {
          window.CAPShortcuts.openEditor({ keymap: this.engine.keymap });
        }
      });
      panel.addEventListener('keydown', (e) => {
        if (e.key === 'Escape') {
          e.preventDefault();
          e.stopPropagation();
          this.close();
        }
      });

      this.refresh();
      return panel;
    }

    // -----------------------------------------------------------------------
    // Rendering
    // -----------------------------------------------------------------------

    refresh() {
      if (!this.el) return;
      this.registry = L.bindEngine(this.engine) || this.registry;
      // The engine owns layerState; the registry is a view over it. Re-read it
      // before drawing so a toggle made by undo, a menu or the engine API is
      // reflected instead of being overwritten by a stale local copy.
      if (this.engine && this.engine.layerState) this.registry.restore(this.engine.layerState);
      const stack = rows(this.registry, (this.engine && this.engine.annotations) || []);
      const fragment = document.createDocumentFragment();

      for (const layer of stack) {
        const row = document.createElement('div');
        row.className = 'cap-layer' + (layer.visible ? '' : ' is-hidden') + (layer.locked ? ' is-locked' : '');
        row.dataset.layer = layer.id;
        row.setAttribute('role', 'listitem');
        row.tabIndex = 0;

        const drag = document.createElement('span');
        drag.className = 'cap-layer__drag';
        drag.dataset.drag = 'true';
        drag.title = 'Drag to reorder';
        drag.setAttribute('aria-hidden', 'true');
        drag.textContent = '⋮⋮';

        const eye = document.createElement('button');
        eye.type = 'button';
        eye.className = 'cap-layer__toggle';
        eye.dataset.action = 'visible';
        eye.setAttribute('aria-pressed', layer.visible ? 'true' : 'false');
        eye.title = layer.visible ? `Hide ${layer.label}` : `Show ${layer.label}`;
        eye.setAttribute('aria-label', eye.title);
        eye.textContent = layer.visible ? '👁' : '—';

        const lock = document.createElement('button');
        lock.type = 'button';
        lock.className = 'cap-layer__toggle';
        lock.dataset.action = 'locked';
        lock.setAttribute('aria-pressed', layer.locked ? 'true' : 'false');
        lock.title = layer.locked ? `Unlock ${layer.label}` : `Lock ${layer.label}`;
        lock.setAttribute('aria-label', lock.title);
        lock.textContent = layer.locked ? '🔒' : '🔓';

        const glyph = document.createElement('span');
        glyph.className = 'cap-layer__glyph';
        glyph.setAttribute('aria-hidden', 'true');
        glyph.textContent = layer.glyph;

        const name = document.createElement('span');
        name.className = 'cap-layer__name';
        name.textContent = layer.label;
        name.title = layer.hint || layer.label;

        const count = document.createElement('span');
        count.className = 'cap-layer__count';
        count.textContent = layer.count ? String(layer.count) : '';
        count.title = `${layer.count} object${layer.count === 1 ? '' : 's'}`;

        const up = document.createElement('button');
        up.type = 'button';
        up.className = 'cap-layer__step';
        up.dataset.action = 'up';
        up.textContent = '↑';
        up.title = `Move ${layer.label} up the stack`;
        up.setAttribute('aria-label', up.title);

        const down = document.createElement('button');
        down.type = 'button';
        down.className = 'cap-layer__step';
        down.dataset.action = 'down';
        down.textContent = '↓';
        down.title = `Move ${layer.label} down the stack`;
        down.setAttribute('aria-label', down.title);

        row.append(drag, eye, lock, glyph, name, count, up, down);
        fragment.appendChild(row);
      }

      this.listEl.replaceChildren(fragment);

      const selection = this.getSelection();
      const targets = layerTargetsFor(selection, this.registry);
      const canMove = selection.length > 0 && targets.length > 1;
      this.moveEl.hidden = !canMove;
      if (canMove) {
        this.selectEl.replaceChildren();
        const placeholder = document.createElement('option');
        placeholder.value = '';
        placeholder.textContent = 'Choose layer…';
        this.selectEl.appendChild(placeholder);
        for (const target of targets) {
          const option = document.createElement('option');
          option.value = target.id;
          option.textContent = target.label;
          this.selectEl.appendChild(option);
        }
      }

      const groupable = this.engine && this.engine.canGroup ? this.engine.canGroup() : selection.length > 1;
      for (const btn of this.arrangeEl.querySelectorAll('[data-arrange]')) {
        const id = btn.dataset.arrange;
        btn.disabled = selection.length === 0 || (id === 'group' && !groupable) || (id === 'ungroup' && !selection.some((a) => a.data && a.data.groupId));
      }
    }

    // -----------------------------------------------------------------------
    // Interaction
    // -----------------------------------------------------------------------

    _rowOf(target) {
      return target.closest ? target.closest('.cap-layer') : null;
    }

    _onListClick(event) {
      const row = this._rowOf(event.target);
      if (!row) return;
      const layerId = row.dataset.layer;
      const actionBtn = event.target.closest('[data-action]');
      if (!actionBtn) return;
      const action = actionBtn.dataset.action;
      if (action === 'visible') this.toggleVisible(layerId);
      else if (action === 'locked') this.toggleLocked(layerId);
      else if (action === 'up') this.moveLayer(layerId, 1);
      else if (action === 'down') this.moveLayer(layerId, -1);
    }

    _onListKeyDown(event) {
      const row = this._rowOf(event.target);
      if (!row) return;
      const layerId = row.dataset.layer;
      if (event.key === 'ArrowUp' && event.altKey) {
        event.preventDefault();
        this.moveLayer(layerId, 1);
      } else if (event.key === 'ArrowDown' && event.altKey) {
        event.preventDefault();
        this.moveLayer(layerId, -1);
      } else if (event.key === ' ') {
        event.preventDefault();
        this.toggleVisible(layerId);
      }
    }

    _onDragStart(event) {
      const handle = event.target.closest('[data-drag]');
      if (!handle) return;
      const row = this._rowOf(handle);
      if (!row) return;
      const layerId = row.dataset.layer;
      row.classList.add('is-dragging');
      let lastTarget = null;

      const move = (e) => {
        const over = document.elementFromPoint(e.clientX, e.clientY);
        const dropRow = over && over.closest ? over.closest('.cap-layer') : null;
        if (lastTarget && lastTarget !== dropRow) lastTarget.classList.remove('is-drop');
        if (dropRow && dropRow !== row) {
          dropRow.classList.add('is-drop');
          lastTarget = dropRow;
        }
      };
      const up = (e) => {
        row.classList.remove('is-dragging');
        if (lastTarget) lastTarget.classList.remove('is-drop');
        document.removeEventListener('pointermove', move);
        document.removeEventListener('pointerup', up);
        const over = document.elementFromPoint(e.clientX, e.clientY);
        const dropRow = over && over.closest ? over.closest('.cap-layer') : null;
        if (!dropRow || dropRow === row) return;
        // Display order is top-first; the registry's index is bottom-first.
        const targetIndex = this.registry.describe().find((l) => l.id === dropRow.dataset.layer).index;
        this.applyLayerOrder(layerId, targetIndex);
      };
      document.addEventListener('pointermove', move);
      document.addEventListener('pointerup', up);
      event.preventDefault();
    }

    // -----------------------------------------------------------------------
    // Mutations
    // -----------------------------------------------------------------------

    toggleVisible(layerId) {
      const state = this.engine && this.engine.layerState && this.engine.layerState[layerId];
      const visible = state ? state.visible !== false : this.registry.isVisible(layerId);
      this._setVisible(layerId, !visible);
    }

    toggleLocked(layerId) {
      const state = this.engine && this.engine.layerState && this.engine.layerState[layerId];
      const locked = state ? state.locked === true : this.registry.isLocked(layerId);
      this._setLocked(layerId, !locked);
    }

    _setVisible(layerId, visible) {
      const engine = this.engine;
      if (engine && typeof engine.setLayerVisible === 'function') engine.setLayerVisible(layerId, visible);
      else {
        this.registry.setVisible(layerId, visible);
        this._repaint();
      }
      if (engine && typeof engine.renderStickies === 'function') engine.renderStickies();
      this.refresh();
    }

    _setLocked(layerId, locked) {
      const engine = this.engine;
      if (engine && typeof engine.setLayerLocked === 'function') engine.setLayerLocked(layerId, locked);
      else {
        this.registry.setLocked(layerId, locked);
        this._repaint();
      }
      if (locked && engine && engine.selectedIds) {
        for (const a of engine.annotations || []) {
          if (this.registry.layerOf(a) === layerId) engine.selectedIds.delete(a.id);
        }
      }
      this.refresh();
    }

    /** +1 moves a layer up the visual stack (towards the top). */
    moveLayer(layerId, direction) {
      const current = this.registry.rank(layerId);
      const target = current + direction;
      if (target < 0 || target >= this.registry.order.length) return;
      this.applyLayerOrder(layerId, target);
    }

    applyLayerOrder(layerId, index) {
      const engine = this.engine;
      if (engine && typeof engine.setLayerReorder === 'function') engine.setLayerReorder(layerId, index);
      else {
        this.registry.reorder(layerId, index);
        this._repaint();
      }
      this.refresh();
    }

    moveSelectionTo(layerId) {
      if (!layerId) return;
      const engine = this.engine;
      const selection = this.getSelection();
      if (!engine || !selection.length) return;
      if (typeof engine.moveObjectsToLayer === 'function') {
        engine.moveObjectsToLayer(selection.map((a) => a.id), layerId);
      } else if (typeof engine.patchObject === 'function') {
        engine.history.transact(() => {
          for (const a of selection) engine.patchObject(a.id, { layerId });
        }, 'Move to layer');
      } else {
        for (const a of selection) a.layerId = layerId;
        this._repaint();
      }
      this.refresh();
    }

    runArrange(action) {
      const engine = this.engine;
      if (!engine) return;
      const map = {
        front: 'bringToFront',
        forward: 'bringForward',
        backward: 'sendBackward',
        back: 'sendToBack',
        group: 'groupSelection',
        ungroup: 'ungroupSelection'
      };
      const method = map[action];
      if (!method) return;
      if (typeof engine[method] !== 'function') {
        if (this.onToast) this.onToast('Arrange requires the drawing engine');
        return;
      }
      engine[method]();
      this.refresh();
    }

    _repaint() {
      const engine = this.engine;
      if (!engine) return;
      if (typeof engine.renderAll === 'function') engine.renderAll();
      if (typeof engine._markDirty === 'function') engine._markDirty();
    }

    // -----------------------------------------------------------------------
    // Lifecycle
    // -----------------------------------------------------------------------

    open() {
      this.mount();
      if (!this.el) return;
      this.isOpen = true;
      this.el.hidden = false;
      this.refresh();
      const first = this.el.querySelector('.cap-layer');
      if (first) first.focus({ preventScroll: true });
    }

    close() {
      this.isOpen = false;
      if (this.el) this.el.hidden = true;
    }

    toggle() {
      if (this.isOpen) this.close();
      else this.open();
    }

    destroy() {
      if (this.el && this.el.parentElement) this.el.parentElement.removeChild(this.el);
      this.el = null;
      this.isOpen = false;
    }
  }

  const api = {
    rows,
    layerTargetsFor,
    LayerPanel,
    create(options) {
      return new LayerPanel(options);
    }
  };

  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (typeof window !== 'undefined') window.CAPLayerPanel = api;
})();
