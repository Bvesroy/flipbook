/**
 * renderer/annotate/toolbar.js
 *
 * CAP floating toolbar: eleven primary tools, a per-tool sub-bar, shared
 * appearance properties, object actions and a live selection readout.
 *
 * Positioning notes. The panel is stored host-relative as a centre X plus a top
 * edge, not as a left edge: app.css centres it with `transform: translateX(-50%)`
 * and the pop-in keyframes keep that transform with fill-forwards, which beats
 * any inline transform. Writing a left edge here would draw the panel half a
 * width too far left once the intro animation has finished.
 */
(() => {
  'use strict';

  const M = (typeof window !== 'undefined' && window.AnnotationModel) ||
    (typeof require === 'function' ? require('./model.js') : null);

  const STORAGE_KEY_POS = 'flipbook.capToolbarPos';
  const STORAGE_KEY_SETTINGS = 'flipbook.capSettings';

  const FREEHAND_TOOLS = ['pen', 'pencil', 'fineliner', 'marker', 'highlighter'];
  const ARROW_TOOLS = ['arrow_straight', 'arrow_curved', 'arrow_double', 'arrow_elbow', 'arrow_dashed'];

  const PRIMARY_TOOLS = [
    { id: 'pen', label: 'Draw', name: 'Freehand drawing', glyph: '✎', shortcut: 'P' },
    { id: 'arrow_straight', label: 'Arrow', name: 'Arrow', glyph: '↗', shortcut: 'A' },
    { id: 'circle', label: 'Circle', name: 'Circle', glyph: '○', shortcut: 'O' },
    { id: 'ellipse', label: 'Ellipse', name: 'Ellipse', glyph: '⬭' },
    { id: 'rectangle', label: 'Rect', name: 'Rectangle', glyph: '▭', shortcut: 'R' },
    { id: 'square', label: 'Square', name: 'Square', glyph: '□' },
    { id: 'connector', label: 'Connect', name: 'Connector', glyph: '⇢' },
    { id: 'sticky', label: 'Note', name: 'Sticky note', glyph: '▤', shortcut: 'N', soon: true },
    { id: 'text', label: 'Text', name: 'Text', glyph: 'T', shortcut: 'T' },
    { id: 'handwriting', label: 'Write', name: 'Handwriting text', glyph: '✍', shortcut: 'H' },
    { id: 'eraser', label: 'Eraser', name: 'Eraser', glyph: '⌫', shortcut: 'E' },
    { id: 'select', label: 'Select', name: 'Selection', glyph: '↖', shortcut: 'V' }
  ];

  const SECONDARY_TOOLS = [
    'pencil', 'fineliner', 'marker', 'highlighter',
    'arrow_curved', 'arrow_double', 'arrow_elbow', 'arrow_dashed',
    'rounded_rect', 'polygon', 'line'
  ];

  const KNOWN_TOOLS = PRIMARY_TOOLS.map((tool) => tool.id).concat(SECONDARY_TOOLS);

  const CHIP_LABELS = {
    pen: 'Pen',
    pencil: 'Pencil',
    fineliner: 'Fine liner',
    marker: 'Marker',
    highlighter: 'Highlighter',
    arrow_straight: 'Straight',
    arrow_curved: 'Curved',
    arrow_double: 'Double',
    arrow_elbow: 'Elbow',
    arrow_dashed: 'Dashed'
  };

  const STROKE_WIDTHS = [1.5, 2.5, 4.5, 8, 16];
  const STROKE_WIDTH_LABELS = {
    1.5: 'Fine 1.5',
    2.5: 'Regular 2.5',
    4.5: 'Medium 4.5',
    8: 'Bold 8',
    16: 'Heavy 16'
  };

  const FILL_MODES = ['none', 'tint', 'solid'];
  const FILL_CHIPS = [
    { mode: 'none', label: 'No fill', title: 'No fill' },
    { mode: 'tint', label: '20%', title: 'Fill with a 20% tint of the current colour' },
    { mode: 'solid', label: 'Solid', title: 'Fill solid with the current colour' }
  ];

  // The middle step matches AnnotationEngine's own headSize default, so the
  // panel opens showing the value the engine is actually drawing with.
  const ARROW_HEAD_STEPS = [
    { value: 8, label: 'S', title: 'Small arrowhead' },
    { value: 12, label: 'M', title: 'Medium arrowhead' },
    { value: 20, label: 'L', title: 'Large arrowhead' }
  ];

  const DASH_PATTERN = [6, 4];

  const SHORTCUT_TOOLS = {
    p: 'pen',
    a: 'arrow_straight',
    r: 'rectangle',
    o: 'circle',
    t: 'text',
    h: 'handwriting',
    n: 'sticky',
    e: 'eraser',
    v: 'select'
  };

  const TYPE_NAMES = {
    freehand: 'Drawing',
    shape: 'Shape',
    arrow: 'Arrow',
    connector: 'Connector',
    text: 'Text',
    handwriting: 'Handwriting',
    sticky: 'Note'
  };

  const DEFAULT_SETTINGS = {
    tool: 'pen',
    subTool: 'pen',
    color: '#007aff',
    strokeWidth: 2.5,
    fillMode: 'none',
    arrowHeadSize: 12,
    dashed: false
  };

  const GUTTER = 12;
  const DEFAULT_TOP = 68;
  const CLOSE_FALLBACK_MS = 260;

  // Drawn to the icons.js grid so the lock sits at the same weight as the
  // hydrated undo/redo/duplicate/delete glyphs around it.
  const LOCK_GLYPH =
    '<svg class="icon cap-action-glyph" viewBox="0 0 16 16" width="12" height="12" fill="none"' +
    ' stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"' +
    ' aria-hidden="true" focusable="false">' +
    '<rect x="3.4" y="7.1" width="9.2" height="6.4" rx="1.4"/>' +
    '<path d="M5.7 7.1V5.3a2.3 2.3 0 0 1 4.6 0v1.8"/></svg>';

  const clamp = (n, lo, hi) => (hi < lo ? lo : Math.min(hi, Math.max(lo, n)));
  const includes = (list, value) => list.indexOf(value) !== -1;

  function isHexColor(value) {
    return typeof value === 'string' && /^#[0-9a-f]{6}$/i.test(value.trim());
  }

  function tintColor(hex, alpha) {
    const n = parseInt(hex.slice(1), 16);
    return `rgba(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255}, ${alpha})`;
  }

  function fillValueFor(mode, color) {
    if (mode === 'solid') return color;
    if (mode === 'tint') return tintColor(color, 0.2);
    return 'transparent';
  }

  function modeForFill(fillColor, color) {
    if (typeof fillColor !== 'string') return 'none';
    const value = fillColor.trim().toLowerCase();
    if (value === '' || value === 'none' || value === 'transparent') return 'none';
    return value === String(color).toLowerCase() ? 'solid' : 'tint';
  }

  function isTypingTarget(node) {
    if (!node || node.nodeType !== 1) return false;
    const tag = node.tagName.toLowerCase();
    if (tag === 'input' || tag === 'textarea' || tag === 'select') return true;
    return node.isContentEditable === true;
  }

  function setPressed(el, on) {
    if (!el) return;
    el.classList.toggle('is-active', on);
    el.setAttribute('aria-pressed', on ? 'true' : 'false');
  }

  function describeSelection(list) {
    if (list.length === 0) return 'Nothing selected';
    if (list.length > 1) return `${list.length} selected`;
    const type = list[0] && list[0].type;
    return `${TYPE_NAMES[type] || 'Object'} selected`;
  }

  function coversCentrePoint(cx, top, width, height, hostRect) {
    const pointX = hostRect.width / 2;
    const pointY = hostRect.height / 2;
    const left = cx - width / 2;
    return pointX >= left && pointX <= left + width && pointY >= top && pointY <= top + height;
  }

  function containingBlockOrigin(el) {
    const box = el.offsetParent || document.body;
    const rect = box.getBoundingClientRect();
    return { x: rect.left + (box.clientLeft || 0), y: rect.top + (box.clientTop || 0) };
  }

  function loadSettings() {
    const merged = Object.assign({}, DEFAULT_SETTINGS);
    let raw = null;
    try {
      raw = JSON.parse(localStorage.getItem(STORAGE_KEY_SETTINGS) || 'null');
    } catch (_) {
      raw = null;
    }
    if (raw && typeof raw === 'object') {
      if (includes(KNOWN_TOOLS, raw.tool)) merged.tool = raw.tool;
      if (isHexColor(raw.color)) merged.color = raw.color.trim().toLowerCase();
      if (Number.isFinite(Number(raw.strokeWidth)) && Number(raw.strokeWidth) > 0) {
        merged.strokeWidth = clamp(Number(raw.strokeWidth), 1, 32);
      }
      if (includes(FILL_MODES, raw.fillMode)) merged.fillMode = raw.fillMode;
      if (ARROW_HEAD_STEPS.some((step) => step.value === Number(raw.arrowHeadSize))) {
        merged.arrowHeadSize = Number(raw.arrowHeadSize);
      }
      merged.dashed = raw.dashed === true;
    }
    if (includes(FREEHAND_TOOLS, merged.tool)) merged.subTool = merged.tool;
    return merged;
  }

  function saveSettings(settings) {
    try {
      localStorage.setItem(STORAGE_KEY_SETTINGS, JSON.stringify(settings));
    } catch (_) {
      // Storage can be full or disabled; the toolbar still works for the session.
    }
  }

  function readStoredPosition() {
    let raw = null;
    try {
      raw = JSON.parse(localStorage.getItem(STORAGE_KEY_POS) || 'null');
    } catch (_) {
      return null;
    }
    if (!raw || typeof raw !== 'object') return null;
    const cx = Number(raw.cx);
    const top = Number(raw.top);
    if (!Number.isFinite(cx) || !Number.isFinite(top)) return null;
    return { cx, top };
  }

  function savePosition(pos) {
    try {
      localStorage.setItem(STORAGE_KEY_POS, JSON.stringify({ cx: Math.round(pos.cx), top: Math.round(pos.top) }));
    } catch (_) {
      // Same as settings: persistence is best-effort.
    }
  }

  function buildMarkup(settings) {
    const swatches = M.PALETTE.map((entry) => {
      const active = entry.value.toLowerCase() === settings.color.toLowerCase();
      return `<button type="button" class="cap-swatch${active ? ' is-active' : ''}" data-color="${entry.value}"` +
        ` style="background-color: ${entry.value}" title="${entry.label}" aria-label="${entry.label}"` +
        ` aria-pressed="${active ? 'true' : 'false'}"></button>`;
    }).join('');

    const strokeWidths = STROKE_WIDTHS.map((width) => {
      const label = STROKE_WIDTH_LABELS[width];
      return `<button type="button" class="cap-stroke-btn" data-width="${width}" title="${label}"` +
        ` aria-label="${label}" aria-pressed="false"><span style="height: ${Math.min(width, 14)}px"></span></button>`;
    }).join('');

    const fillChips = FILL_CHIPS.map((chip) =>
      `<button type="button" class="cap-chip" data-fill="${chip.mode}" title="${chip.title}" aria-pressed="false">${chip.label}</button>`
    ).join('');

    const headChips = ARROW_HEAD_STEPS.map((step) =>
      `<button type="button" class="cap-chip" data-head="${step.value}" title="${step.title}" aria-label="${step.title}" aria-pressed="false">${step.label}</button>`
    ).join('');

    const chipFor = (id) =>
      `<button type="button" class="cap-chip" data-subtool="${id}" aria-pressed="false">${CHIP_LABELS[id]}</button>`;

    const freehandChips = FREEHAND_TOOLS.map(chipFor).join('');
    const arrowChips = ARROW_TOOLS.map(chipFor).join('');

    const toolButtons = PRIMARY_TOOLS.map((tool) => {
      const title = tool.soon
        ? `${tool.name} — Phase 2 (soon)`
        : tool.shortcut ? `${tool.name} (${tool.shortcut})` : tool.name;
      const aria = tool.soon ? `${tool.name}, Phase 2, coming soon` : tool.name;
      const soonChip = tool.soon ? '<span class="cap-tool-btn__soon" aria-hidden="true">soon</span>' : '';
      return `<button type="button" class="cap-tool-btn" data-tool="${tool.id}" title="${title}"` +
        ` aria-label="${aria}" aria-pressed="false" tabindex="-1">` +
        `<span class="cap-tool-icon" aria-hidden="true">${tool.glyph}</span>` +
        `<span class="cap-tool-name">${tool.label}</span>${soonChip}</button>`;
    }).join('');

    return `
      <div class="cap-toolbar__header" data-drag title="Drag to reposition">
        <div class="cap-toolbar__title">
          <span class="cap-toolbar__badge">CAP</span>
          <span class="cap-toolbar__label">Drawing &amp; Diagram Studio</span>
          <span class="cap-toolbar__readout" id="capReadout" role="status" aria-live="polite">Nothing selected</span>
        </div>
        <div class="cap-toolbar__header-actions">
          <button type="button" class="iconbtn iconbtn--xs cap-btn-close" id="capCloseBtn" title="Close the CAP toolbar" aria-label="Close the CAP toolbar">
            <span data-icon="xmark" data-icon-size="11"></span>
          </button>
        </div>
      </div>
      <div class="cap-toolbar__body">
        <div class="cap-toolbar__tools">${toolButtons}</div>
        <div class="cap-toolbar__subbar">
          <div class="cap-subgroup" id="capFreehandGroup" hidden>
            <span class="cap-subgroup__label">Style</span>${freehandChips}
          </div>
          <div class="cap-subgroup" id="capArrowGroup" hidden>
            <span class="cap-subgroup__label">Arrow</span>${arrowChips}
          </div>
          <div class="cap-subgroup cap-hw-group" id="capHandwritingGroup" hidden>
            <span class="cap-subgroup__label">Hand</span>
            <button type="button" class="cap-chip cap-chip--accent" data-hw="fonts" title="Open the handwriting font picker (⌘⇧F)">Fonts…</button>
            <span class="cap-hw-preview" data-hw="preview" aria-hidden="true">Aa</span>
            <button type="button" class="cap-chip" data-hw="mode" title="Toggle exact typography and natural handwriting" aria-pressed="false">Natural</button>
            <button type="button" class="cap-chip" data-hw="edit" title="Open the font picker for the selected text">Edit selection</button>
          </div>
          <div class="cap-properties">
            <div class="cap-palette" role="group" aria-label="Colour">${swatches}
              <label class="cap-swatch-custom" title="Custom colour">
                <input type="color" id="capCustomColor" value="${settings.color}" aria-label="Custom colour">
              </label>
            </div>
            <div class="cap-divider"></div>
            <div class="cap-stroke-widths" role="group" aria-label="Stroke width">${strokeWidths}</div>
            <div class="cap-divider"></div>
            <div class="cap-fill-selector" role="group" aria-label="Fill">${fillChips}</div>
            <div class="cap-divider"></div>
            <div class="cap-subgroup cap-head-sizes" role="group" aria-label="Arrowhead size">${headChips}</div>
            <div class="cap-divider"></div>
            <button type="button" class="cap-chip cap-dash-toggle" data-dash="1" title="Dashed outline" aria-pressed="false">Dash</button>
            <div class="cap-divider"></div>
            <div class="cap-actions" role="group" aria-label="Object actions">
              <button type="button" class="iconbtn iconbtn--xs" data-action="undo" title="Undo" aria-label="Undo"><span class="cap-action-glyph" data-icon="history" data-icon-size="12"></span></button>
              <button type="button" class="iconbtn iconbtn--xs" data-action="redo" title="Redo" aria-label="Redo"><span class="cap-action-glyph" data-icon="refresh" data-icon-size="12"></span></button>
              <button type="button" class="iconbtn iconbtn--xs" data-action="duplicate" title="Duplicate selection" aria-label="Duplicate selection" disabled><span class="cap-action-glyph" data-icon="copy" data-icon-size="12"></span></button>
              <button type="button" class="iconbtn iconbtn--xs" data-action="lock" title="Lock selection" aria-label="Lock selection" disabled>${LOCK_GLYPH}</button>
              <button type="button" class="iconbtn iconbtn--xs cap-btn-danger" data-action="delete" title="Delete selection" aria-label="Delete selection" disabled><span class="cap-action-glyph" data-icon="trash" data-icon-size="12"></span></button>
            </div>
          </div>
        </div>
      </div>`;
  }

  class CapToolbar {
    constructor(engine, hostContainer = document.body) {
      this.engine = engine;
      this.host = hostContainer || document.body;
      this.el = null;
      this.isOpen = false;
      this.settings = loadSettings();
      this.activeTool = this.settings.tool;

      this._pos = null;
      this._drag = null;
      this._closeTimer = 0;
      this._refreshHandle = 0;

      this._toolButtons = [];
      this._subChips = [];
      this._widthButtons = [];
      this._swatches = [];
      this._fillChips = [];
      this._headChips = [];
      this._dashChip = null;
      this._customColor = null;
      this._readout = null;
      this._freehandGroup = null;
      this._arrowGroup = null;
      this._hwGroup = null;
      this._hwPreview = null;
      this._hwModeChip = null;
      this._closeBtn = null;
      this._undoBtn = null;
      this._redoBtn = null;
      this._duplicateBtn = null;
      this._lockBtn = null;
      this._deleteBtn = null;

      this._onWindowKeyDown = (e) => this._handleShortcut(e);
      this._onDocumentPointerUp = () => this._queueSelectionRefresh();
      this._onCloseTransitionEnd = (e) => {
        if (e.target === this.el && !this.isOpen) this._finalizeClose();
      };

      this._initDOM();
      this._cacheRefs();
      this._bindEvents();

      this._syncToolUI();
      this._syncAppearanceUI();
      this._syncSelection();

      // The engine owns Escape and any other tool change it makes on its own, so
      // it is the source of truth after it fires. Reacting here (and returning
      // early when the tool already matches) keeps the panel free of a loop.
      if (this.engine) {
        this.engine.onToolChange = (tool) => { this._handleEngineToolChange(tool); };
      }
    }

    // -------------------------------------------------------------------------
    // Construction
    // -------------------------------------------------------------------------

    _initDOM() {
      const el = document.createElement('div');
      el.className = 'cap-toolbar';
      el.id = 'capToolbar';
      el.hidden = true;
      el.setAttribute('role', 'toolbar');
      el.setAttribute('aria-label', 'Drawing and diagram tools');
      el.setAttribute('aria-orientation', 'horizontal');
      el.innerHTML = buildMarkup(this.settings);

      this.host.appendChild(el);
      this.el = el;

      if (window.Icons && typeof window.Icons.hydrate === 'function') {
        window.Icons.hydrate(el);
      }
    }

    _cacheRefs() {
      const one = (selector) => this.el.querySelector(selector);
      const all = (selector) => Array.from(this.el.querySelectorAll(selector));

      this._toolButtons = all('.cap-tool-btn');
      this._subChips = all('[data-subtool]');
      this._widthButtons = all('.cap-stroke-btn');
      this._swatches = all('.cap-swatch');
      this._fillChips = all('[data-fill]');
      this._headChips = all('[data-head]');

      this._dashChip = one('[data-dash]');
      this._customColor = one('#capCustomColor');
      this._readout = one('#capReadout');
      this._freehandGroup = one('#capFreehandGroup');
      this._arrowGroup = one('#capArrowGroup');
      this._hwGroup = one('#capHandwritingGroup');
      this._hwPreview = one('[data-hw="preview"]');
      this._hwModeChip = one('[data-hw="mode"]');
      this._closeBtn = one('#capCloseBtn');
      this._undoBtn = one('[data-action="undo"]');
      this._redoBtn = one('[data-action="redo"]');
      this._duplicateBtn = one('[data-action="duplicate"]');
      this._lockBtn = one('[data-action="lock"]');
      this._deleteBtn = one('[data-action="delete"]');
    }

    _bindEvents() {
      if (this._closeBtn) this._closeBtn.addEventListener('click', () => this.close());

      for (const btn of this._toolButtons) {
        btn.addEventListener('click', () => this._handleToolButtonClick(btn.dataset.tool));
      }

      for (const chip of this._subChips) {
        chip.addEventListener('click', () => {
          const id = chip.dataset.subtool;
          if (includes(FREEHAND_TOOLS, id)) this.setSubTool(id);
          else this.setTool(id);
        });
      }

      for (const swatch of this._swatches) {
        swatch.addEventListener('click', () => this.setColor(swatch.dataset.color));
      }

      if (this._customColor) {
        const apply = () => this.setColor(this._customColor.value);
        this._customColor.addEventListener('input', apply);
        this._customColor.addEventListener('change', apply);
      }

      for (const btn of this._widthButtons) {
        btn.addEventListener('click', () => this.setStrokeWidth(Number(btn.dataset.width)));
      }

      for (const chip of this._fillChips) {
        chip.addEventListener('click', () => {
          const mode = chip.dataset.fill;
          this.setFillColor(fillValueFor(mode, this.settings.color), mode);
        });
      }

      for (const chip of this._headChips) {
        chip.addEventListener('click', () => this._setArrowHeadSize(Number(chip.dataset.head)));
      }

      if (this._dashChip) {
        this._dashChip.addEventListener('click', () => this._setDashed(!this.settings.dashed));
      }

      for (const btn of Array.from(this.el.querySelectorAll('[data-hw]'))) {
        if (btn.dataset.hw === 'preview') continue;
        btn.addEventListener('click', () => this._handleHandwritingAction(btn.dataset.hw));
      }

      this._bindAction(this._undoBtn, () => this._engineCall('undo'));
      this._bindAction(this._redoBtn, () => this._engineCall('redo'));
      this._bindAction(this._duplicateBtn, () => this._engineCall('duplicateSelected'));
      this._bindAction(this._lockBtn, () => this._engineCall('toggleLockSelected'));
      this._bindAction(this._deleteBtn, () => this._engineCall('deleteSelected'));

      this._setupDrag();
      this._setupToolKeyNav();

      window.addEventListener('keydown', this._onWindowKeyDown);
      document.addEventListener('pointerup', this._onDocumentPointerUp, { passive: true });
      this.el.addEventListener('transitionend', this._onCloseTransitionEnd);
    }

    _bindAction(btn, run) {
      if (!btn) return;
      btn.addEventListener('click', () => {
        run();
        this._queueSelectionRefresh();
      });
    }

    // -------------------------------------------------------------------------
    // Public API
    // -------------------------------------------------------------------------

    open() {
      if (this.isOpen) return;
      this.isOpen = true;
      if (this._closeTimer) {
        clearTimeout(this._closeTimer);
        this._closeTimer = 0;
      }

      this.el.hidden = false;
      // Flush the hidden -> visible layout so anything the stylesheet hangs off
      // `.is-open` transitions from the closed state instead of snapping.
      void this.el.offsetWidth;
      this.el.classList.add('is-open');

      // Sizes are only measurable now that the panel is out of `hidden`.
      this._applyInitialPosition();
      this._applySettingsToEngine();
      this._syncAppearanceUI();
      this._queueSelectionRefresh();

      const reader = document.getElementById('reader');
      if (reader) reader.classList.add('annotate');
    }

    close() {
      if (!this.isOpen) return;
      this.isOpen = false;
      this.el.classList.remove('is-open');
      if (this.engine && this.engine.closeFontPicker) this.engine.closeFontPicker();

      this._engineCall('setActive', false);
      this._engineCall('setTool', 'select');
      // settings.tool keeps the last chosen tool so the next open restores it.
      this.activeTool = 'select';
      this._syncToolUI();

      const reader = document.getElementById('reader');
      if (reader) reader.classList.remove('annotate');

      if (this._closeTimer) clearTimeout(this._closeTimer);
      this._closeTimer = setTimeout(() => {
        this._closeTimer = 0;
        this._finalizeClose();
      }, CLOSE_FALLBACK_MS);
    }

    toggle() {
      if (this.isOpen) this.close();
      else this.open();
    }

    setTool(tool) {
      if (!includes(KNOWN_TOOLS, tool)) return;
      this._activateTool(tool);
    }

    setSubTool(subTool) {
      if (!includes(FREEHAND_TOOLS, subTool)) return;
      this._activateTool(subTool);
    }

    setColor(color) {
      if (!isHexColor(color)) return;
      this.settings.color = color.trim().toLowerCase();
      this._engineCall('setColor', this.settings.color);
      if (this.settings.fillMode !== 'none') {
        this._engineCall('setFillColor', this._fillValue());
      }
      this._syncAppearanceUI();
      this._saveSettings();
    }

    setFillColor(fillColor, modeName) {
      const mode = includes(FILL_MODES, modeName)
        ? modeName
        : modeForFill(fillColor, this.settings.color);
      this.settings.fillMode = mode;
      const value = typeof fillColor === 'string' && fillColor.trim() !== ''
        ? fillColor.trim()
        : this._fillValue();
      this._engineCall('setFillColor', value);
      this._syncAppearanceUI();
      this._saveSettings();
    }

    setStrokeWidth(width) {
      const value = Number(width);
      if (!Number.isFinite(value)) return;
      this.settings.strokeWidth = clamp(value, 1, 32);
      this._engineCall('setStrokeWidth', this.settings.strokeWidth);
      this._syncAppearanceUI();
      this._saveSettings();
    }

    // -------------------------------------------------------------------------
    // State application
    // -------------------------------------------------------------------------

    /**
     * engine.js currently implements a subset of the locked CAP API — as of this
     * writing setArrowHeadSize, setDashPattern, setActive and the onToolChange
     * callback are absent — so engine calls go through a guard. A missing method
     * then costs one affordance instead of throwing inside a pointer handler.
     */
    _engineCall(name, ...args) {
      const fn = this.engine ? this.engine[name] : null;
      return typeof fn === 'function' ? fn.apply(this.engine, args) : undefined;
    }

    _activateTool(tool) {
      this.activeTool = tool;
      this.settings.tool = tool;
      if (includes(FREEHAND_TOOLS, tool)) this.settings.subTool = tool;
      this._engineCall('setTool', tool);
      this._syncToolUI();
      this._saveSettings();
      this._queueSelectionRefresh();
    }

    _handleToolButtonClick(tool) {
      if (!includes(KNOWN_TOOLS, tool)) return;
      // Clicking the tool that is already live puts the panel back into select
      // mode; external setTool() calls must never toggle.
      const next = tool === this.activeTool && tool !== 'select' ? 'select' : tool;
      this._activateTool(next);
    }

    _handleEngineToolChange(tool) {
      if (!includes(KNOWN_TOOLS, tool) || tool === this.activeTool) return;
      this._activateTool(tool);
    }

    _setArrowHeadSize(value) {
      if (!ARROW_HEAD_STEPS.some((step) => step.value === value)) return;
      this.settings.arrowHeadSize = value;
      this._engineCall('setArrowHeadSize', value);
      this._syncAppearanceUI();
      this._saveSettings();
    }

    _setDashed(on) {
      this.settings.dashed = Boolean(on);
      this._engineCall('setDashPattern', this.settings.dashed ? DASH_PATTERN.slice() : []);
      this._syncAppearanceUI();
      this._saveSettings();
    }

    _fillValue() {
      return fillValueFor(this.settings.fillMode, this.settings.color);
    }

    _applySettingsToEngine() {
      // Arm first: the engine only accepts pointer input and keystrokes while
      // active, and setTool() re-derives the cursor class from the active flag.
      this._engineCall('setActive', true);
      this._engineCall('setColor', this.settings.color);
      this._engineCall('setStrokeWidth', this.settings.strokeWidth);
      this._engineCall('setArrowHeadSize', this.settings.arrowHeadSize);
      this._engineCall('setDashPattern', this.settings.dashed ? DASH_PATTERN.slice() : []);
      this._engineCall('setFillColor', this._fillValue());
      this._activateTool(this.settings.tool);
    }

    _saveSettings() {
      saveSettings(this.settings);
    }

    // -------------------------------------------------------------------------
    // UI synchronisation
    // -------------------------------------------------------------------------

    _syncToolUI() {
      const active = this.activeTool;
      const freehand = includes(FREEHAND_TOOLS, active);
      const arrow = includes(ARROW_TOOLS, active);
      let tabStop = -1;

      this._toolButtons.forEach((btn, index) => {
        const id = btn.dataset.tool;
        const on = id === active || (freehand && id === 'pen') || (arrow && id === 'arrow_straight');
        if (on && tabStop < 0) tabStop = index;
        setPressed(btn, on);
      });

      // A tool with no primary button of its own still leaves one tab stop.
      this._setRovingTabStop(tabStop < 0 ? 0 : tabStop);

      if (this._freehandGroup) this._freehandGroup.hidden = !freehand;
      if (this._arrowGroup) this._arrowGroup.hidden = !arrow;
      const handwriting = active === 'handwriting';
      if (this._hwGroup) this._hwGroup.hidden = !handwriting;
      if (handwriting) this._syncHandwritingUI();

      for (const chip of this._subChips) {
        setPressed(chip, chip.dataset.subtool === active);
      }
    }

    _setRovingTabStop(index) {
      this._toolButtons.forEach((btn, i) => {
        btn.tabIndex = i === index ? 0 : -1;
      });
    }

    // -------------------------------------------------------------------------
    // Handwriting (Feature 1)
    // -------------------------------------------------------------------------

    /** The sub-bar shows the live hand and ink so you see it before you click. */
    _syncHandwritingUI() {
      const HF = window.HandwritingFonts;
      if (!HF) return;
      const settings = HF.settings();
      const font = HF.bySlug(settings.fontSlug) || HF.defaultFont();
      if (this._hwPreview) {
        this._hwPreview.style.fontFamily = `"${HF.cssFamily(font.slug)}", cursive`;
        this._hwPreview.style.fontSize = `${Math.max(13, Math.min(22, Number(settings.fontSize) * 0.85))}px`;
        this._hwPreview.style.color = settings.color;
        this._hwPreview.title = `${font.family} · ${Math.round(settings.fontSize)} · ${settings.mode}`;
        const preview = this._hwPreview;
        void HF.loadFamily(font.slug).then(() => {
          preview.style.fontFamily = `"${HF.cssFamily(font.slug)}", cursive`;
        });
      }
      if (this._hwModeChip) {
        this._hwModeChip.textContent = settings.mode === 'natural' ? 'Natural' : 'Exact';
        setPressed(this._hwModeChip, settings.mode === 'natural');
      }
    }

    _handleHandwritingAction(what) {
      const HF = window.HandwritingFonts;
      const selected = (this._engineCall('getSelectedObjects') || [])
        .filter((a) => a && a.type === 'handwriting');

      if (what === 'fonts' || what === 'edit') {
        const target = selected.length === 1 ? selected[0].id : null;
        this._engineCall('openFontPicker', target);
        this._syncHandwritingUI();
        return;
      }

      if (what === 'mode') {
        const current = HF ? HF.settings().mode : 'natural';
        const next = current === 'natural' ? 'exact' : 'natural';
        if (HF) HF.saveSettings({ mode: next });
        for (const obj of selected) {
          this._engineCall('updateHandwriting', obj.id, { mode: next });
        }
        this._syncHandwritingUI();
        this._queueSelectionRefresh();
      }
    }

    _syncAppearanceUI() {
      const color = this.settings.color.toLowerCase();

      for (const swatch of this._swatches) {
        setPressed(swatch, String(swatch.dataset.color).toLowerCase() === color);
      }
      if (this._customColor) this._customColor.value = this.settings.color;

      for (const btn of this._widthButtons) {
        setPressed(btn, Number(btn.dataset.width) === this.settings.strokeWidth);
      }
      for (const chip of this._fillChips) {
        setPressed(chip, chip.dataset.fill === this.settings.fillMode);
      }
      for (const chip of this._headChips) {
        setPressed(chip, Number(chip.dataset.head) === this.settings.arrowHeadSize);
      }
      if (this._dashChip) setPressed(this._dashChip, this.settings.dashed);
    }

    _syncSelection() {
      const selected = this._engineCall('getSelectedObjects');
      const list = Array.isArray(selected) ? selected.filter(Boolean) : [];
      const hasSelection = list.length > 0;

      if (this._readout) this._readout.textContent = describeSelection(list);

      if (this._duplicateBtn) this._duplicateBtn.disabled = !hasSelection;
      if (this._deleteBtn) this._deleteBtn.disabled = !hasSelection;
      if (this._lockBtn) {
        const allLocked = hasSelection && list.every((item) => item.locked);
        const label = allLocked ? 'Unlock selection' : 'Lock selection';
        this._lockBtn.disabled = !hasSelection;
        this._lockBtn.setAttribute('aria-label', label);
        this._lockBtn.setAttribute('title', label);
      }
    }

    /** One refresh per frame, driven by the document pointerup contract. */
    _queueSelectionRefresh() {
      if (this._refreshHandle) return;
      this._refreshHandle = requestAnimationFrame(() => {
        this._refreshHandle = 0;
        if (this.isOpen) this._syncSelection();
      });
    }

    // -------------------------------------------------------------------------
    // Keyboard
    // -------------------------------------------------------------------------

    _handleShortcut(e) {
      if (!this.isOpen || e.defaultPrevented || e.repeat) return;
      // Never shadow the app's chords: this only claims bare letters.
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      if (isTypingTarget(e.target)) return;
      const key = typeof e.key === 'string' ? e.key.toLowerCase() : '';
      const tool = SHORTCUT_TOOLS[key];
      if (!tool) return;
      e.preventDefault();
      this.setTool(tool);
    }

    _setupToolKeyNav() {
      const tools = this.el.querySelector('.cap-toolbar__tools');
      if (!tools || this._toolButtons.length === 0) return;

      tools.addEventListener('keydown', (e) => {
        const buttons = this._toolButtons;
        const last = buttons.length - 1;
        const current = buttons.indexOf(document.activeElement);
        let next = -1;

        if (e.key === 'ArrowRight') next = current < 0 ? 0 : (current + 1) % buttons.length;
        else if (e.key === 'ArrowLeft') next = current < 0 ? last : (current + last) % buttons.length;
        else if (e.key === 'Home') next = 0;
        else if (e.key === 'End') next = last;
        if (next < 0) return;

        e.preventDefault();
        e.stopPropagation();
        this._setRovingTabStop(next);
        buttons[next].focus();
      });
    }

    // -------------------------------------------------------------------------
    // Dragging and placement
    // -------------------------------------------------------------------------

    _setupDrag() {
      const handle = this.el.querySelector('.cap-toolbar__header');
      if (!handle) return;
      // Without this a pen or finger drag scrolls the reader instead of the panel.
      handle.style.touchAction = 'none';

      this._onDragMove = (e) => this._moveDrag(e);
      this._onDragEnd = (e) => this._endDrag(e);
      handle.addEventListener('pointerdown', (e) => this._beginDrag(e, handle));
    }

    _beginDrag(e, handle) {
      if (e.button !== 0 || !this._pos) return;
      if (e.target && e.target.closest && e.target.closest('button, input, label, select')) return;

      e.preventDefault();
      this._drag = {
        pointerId: e.pointerId,
        clientX: e.clientX,
        clientY: e.clientY,
        cx: this._pos.cx,
        top: this._pos.top
      };
      this.el.classList.add('is-dragging');

      if (handle.setPointerCapture) {
        try {
          handle.setPointerCapture(e.pointerId);
        } catch (_) {
          // A stale pointer id loses capture; window listeners still track it.
        }
      }

      window.addEventListener('pointermove', this._onDragMove);
      window.addEventListener('pointerup', this._onDragEnd);
      window.addEventListener('pointercancel', this._onDragEnd);
    }

    _moveDrag(e) {
      if (!this._drag || e.pointerId !== this._drag.pointerId) return;
      this._setPosition(
        this._drag.cx + (e.clientX - this._drag.clientX),
        this._drag.top + (e.clientY - this._drag.clientY)
      );
    }

    _endDrag(e) {
      if (!this._drag || (e && e.pointerId !== this._drag.pointerId)) return;
      this._drag = null;
      this.el.classList.remove('is-dragging');
      window.removeEventListener('pointermove', this._onDragMove);
      window.removeEventListener('pointerup', this._onDragEnd);
      window.removeEventListener('pointercancel', this._onDragEnd);
      if (this._pos) savePosition(this._pos);
    }

    _finalizeClose() {
      if (this._closeTimer) {
        clearTimeout(this._closeTimer);
        this._closeTimer = 0;
      }
      if (!this.isOpen) this.el.hidden = true;
    }

    _applyInitialPosition() {
      const hostRect = this.host.getBoundingClientRect();
      const width = this.el.offsetWidth;
      const height = this.el.offsetHeight;
      const saved = readStoredPosition();

      let cx = saved ? saved.cx : hostRect.width / 2;
      let top = saved ? saved.top : DEFAULT_TOP;

      if (saved && coversCentrePoint(cx, top, width, height, hostRect)) {
        cx = hostRect.width - width / 2 - GUTTER;
        top = GUTTER;
      }

      this._setPosition(cx, top);
    }

    _setPosition(cx, top) {
      const hostRect = this.host.getBoundingClientRect();
      const width = this.el.offsetWidth;
      const height = this.el.offsetHeight;

      const safeCx = clamp(cx, GUTTER + width / 2, Math.max(GUTTER + width / 2, hostRect.width - GUTTER - width / 2));
      const safeTop = clamp(top, GUTTER, Math.max(GUTTER, hostRect.height - GUTTER - height));

      this._pos = { cx: safeCx, top: safeTop };

      const origin = containingBlockOrigin(this.el);
      this.el.style.left = `${Math.round(hostRect.left + safeCx - width / 2 - origin.x)}px`;
      this.el.style.top = `${Math.round(hostRect.top + safeTop - origin.y)}px`;
    }
  }

  const api = { CapToolbar };

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  }
  if (typeof window !== 'undefined') {
    window.CapToolbar = api;
  }
})();
