/**
 * renderer/batch5/handwriting/index.js
 *
 * Feature 49 — Handwriting, typography & visual annotation tools.
 * Batch 5 renderer module; additive DOM overlay only. No PDF canvas access.
 *
 * Contract: docs/batch5/CONTRACT.md §3 (window.Batch5['handwriting']).
 * Scope: [data-b5="handwriting"], all classes prefixed `b5-`.
 *
 * Fonts come exclusively from the reader's existing catalogue
 * (window.HandwritingFonts, read-only) or from OS-provided system stacks.
 * This module never downloads, embeds, or bundles a font binary.
 */
(() => {
  'use strict';

  const FEATURE = 'handwriting';
  const OP_LIST = 'batch5:handwriting:list';
  const OP_UPSERT = 'batch5:handwriting:upsert';
  // Forward-compatible only: CONTRACT §5 does not list a remove op. A rejection
  // is swallowed; local + fallback-state removal always succeeds.
  const OP_REMOVE = 'batch5:handwriting:remove';
  const STORAGE_KEY = 'flipbook.batch5.handwriting.v1';
  const REF_WIDTH = 900;
  const MIN_W = 0.05;
  const MIN_H = 0.035;
  const SWATCHES = [
    '#1f2a44', '#1c1a18', '#b3261e', '#c2410c', '#8a5a00',
    '#1e6e4b', '#0a58b4', '#6d28d9'
  ];
  const KINDS = Object.freeze({
    text: { label: 'Text box', x: 0.34, y: 0.42, w: 0.30, h: 0.12 },
    margin: { label: 'Margin note', x: 0.015, y: 0.30, w: 0.18, h: 0.16 },
    callout: { label: 'Callout label', x: 0.60, y: 0.24, w: 0.26, h: 0.11 },
    label: { label: 'Diagram label', x: 0.46, y: 0.58, w: 0.17, h: 0.07 }
  });
  const DEFAULT_STYLE = Object.freeze({
    fontId: 'clear-natural', size: 22, color: '#1f2a44', opacity: 1,
    rotation: 0, weight: 400, align: 'left'
  });

  // ---------------------------------------------------------------- helpers

  function util() {
    return (typeof window !== 'undefined' && window.Batch5Util) || null;
  }

  function makeEl(tag, attrs, children) {
    const u = util();
    if (u && typeof u.el === 'function') return u.el(tag, attrs, children);
    const node = document.createElement(tag);
    if (attrs) {
      for (const key of Object.keys(attrs)) {
        const value = attrs[key];
        if (value == null || value === false) continue;
        if (key === 'class') node.className = String(value);
        else if (key === 'text') node.textContent = String(value);
        else if (key === 'style' && typeof value === 'object') Object.assign(node.style, value);
        else if (key.slice(0, 2) === 'on' && typeof value === 'function') {
          node.addEventListener(key.slice(2).toLowerCase(), value);
        } else node.setAttribute(key, String(value));
      }
    }
    if (Array.isArray(children)) {
      for (const child of children) {
        if (child == null) continue;
        node.appendChild(child && child.nodeType
          ? child
          : document.createTextNode(String(child)));
      }
    } else if (children != null) {
      node.appendChild(children && children.nodeType
        ? children
        : document.createTextNode(String(children)));
    }
    return node;
  }

  function esc(value) {
    const u = util();
    if (u && typeof u.escapeHtml === 'function') return u.escapeHtml(value);
    return String(value == null ? '' : value)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }

  function clamp(value, min, max, fallback) {
    const u = util();
    if (u && typeof u.clamp === 'function') return u.clamp(value, min, max, fallback);
    const n = Number(value);
    if (!Number.isFinite(n)) return fallback;
    return Math.min(max, Math.max(min, n));
  }

  function uid(prefix) {
    const u = util();
    if (u && typeof u.uid === 'function') return u.uid(prefix);
    return (prefix || 'b5') + '_' + Date.now().toString(36) +
      Math.random().toString(36).slice(2, 9);
  }

  function listen(target, type, handler, options) {
    if (!target || typeof target.addEventListener !== 'function') return () => {};
    target.addEventListener(type, handler, options);
    return () => {
      try { target.removeEventListener(type, handler, options); } catch (_) {}
    };
  }

  function debounce(fn, wait) {
    const u = util();
    if (u && typeof u.debounce === 'function') return u.debounce(fn, wait);
    let timer = 0;
    return function (...args) {
      clearTimeout(timer);
      timer = setTimeout(() => fn.apply(this, args), Math.max(0, Number(wait) || 0));
    };
  }

  function fontApi() {
    return (typeof window !== 'undefined' && window.Batch5HandwritingFonts) || null;
  }

  /** Minimal resolver used when fonts.js was not loaded by the host. */
  function localStyles() {
    const pairs = [
      ['clear-natural', 'caveat', 'Caveat', 'clear', '"Bradley Hand", "Segoe Print", cursive'],
      ['messy-indie', 'indie-flower', 'Indie Flower', 'messy', '"Chalkboard SE", "Comic Sans MS", cursive'],
      ['clear-notebook', 'patrick-hand', 'Patrick Hand', 'clear', '"Marker Felt", "Segoe Print", cursive'],
      ['messy-gloria', 'gloria-hallelujah', 'Gloria Hallelujah', 'messy', '"Chalkboard SE", "Comic Sans MS", cursive'],
      ['marker-bold', 'permanent-marker', 'Permanent Marker', 'messy', '"Marker Felt", sans-serif'],
      ['flowing-cursive', 'dancing-script', 'Dancing Script', 'clear', '"Snell Roundhand", "Apple Chancery", cursive'],
      ['technical', 'architects-daughter', "Architect's Daughter", 'clear', '"Bradley Hand", cursive'],
      ['quick-scribble', 'reenie-beanie', 'Reenie Beanie', 'messy', '"Marker Felt", "Chalkboard SE", cursive'],
      ['brush', 'caveat-brush', 'Caveat Brush', 'messy', '"Brush Script MT", cursive'],
      ['fine-natural', 'shadows-into-light', 'Shadows Into Light', 'clear', '"Bradley Hand", "Segoe Print", cursive']
    ];
    const cat = (typeof window !== 'undefined' && window.HandwritingFonts) || null;
    return pairs.map(([id, slug, name, tone, stack]) => {
      const font = cat && typeof cat.bySlug === 'function' ? cat.bySlug(slug) : null;
      const family = font && typeof cat.cssFamily === 'function' ? cat.cssFamily(slug) : null;
      return {
        id, slug, name, tone,
        category: font ? font.category : 'Handwriting',
        stack,
        cssFamily: family ? '"' + family + '", ' + stack : stack,
        license: font && font.license ? font.license : 'System font — supplied by the OS, not bundled',
        source: cat && cat.CATALOG && cat.CATALOG.distributor
          ? cat.CATALOG.distributor
          : 'Operating-system font stack',
        licenseFile: font ? font.licenseFile : null,
        sampleScale: font ? font.sampleScale || 1 : 1,
        available: Boolean(font)
      };
    });
  }

  function resolveStyles() {
    const api = fontApi();
    if (api && typeof api.decorate === 'function') return api.decorate();
    return localStyles();
  }

  function findStyle(id) {
    return styles.find((s) => s.id === id) || styles[0] || {
      id: 'clear-natural', cssFamily: 'cursive', license: 'System font', source: 'System'
    };
  }

  function ensureLoaded(style) {
    const api = fontApi();
    if (api && typeof api.ensureLoaded === 'function') {
      api.ensureLoaded(style);
      return;
    }
    const cat = (typeof window !== 'undefined' && window.HandwritingFonts) || null;
    if (cat && typeof cat.loadFamily === 'function' && style && style.slug) {
      try { Promise.resolve(cat.loadFamily(style.slug)).catch(() => []); } catch (_) {}
    }
  }

  // --------------------------------------------------------------- module state

  let ctx = null;
  let root = null;
  let layer = null;
  let panel = null;
  let panelBody = null;
  let panelToggle = null;
  let gallery = null;
  let previewNode = null;
  let previewInput = null;
  let liveNode = null;
  let styles = [];
  // Active tool style — mutable copy of DEFAULT_STYLE. Declared at module scope:
  // every control handler, gesture and init() reads/writes it.
  let style = Object.assign({}, DEFAULT_STYLE);
  let items = [];
  let selectedId = null;
  let editingId = null;
  let gestureCleanup = null;
  let resizeObserver = null;
  let disposers = [];
  let initialized = false;
  let collapsed = false;

  const persistSoon = debounce(() => {
    if (selectedId) {
      const item = byId(selectedId);
      if (item) persist(item);
    }
  }, 220);

  // ---------------------------------------------------------- location ref

  function locationInfo() {
    let bookId = null;
    let page = null;
    try {
      const tabs = window.TabManager;
      if (tabs && typeof tabs.activeTabId !== 'undefined' && typeof tabs.tabInfo === 'function') {
        const info = tabs.tabInfo(tabs.activeTabId);
        if (info && info.bookId != null) bookId = String(info.bookId);
      }
      const reader = window.Reader;
      if (reader && typeof reader.activePaneInfo === 'function') {
        const pane = reader.activePaneInfo();
        if (pane && Number.isFinite(Number(pane.page))) page = Number(pane.page);
      }
    } catch (_) {
      /* read-only introspection must never break the overlay */
    }
    return { bookId, page };
  }

  // ---------------------------------------------------------- item helpers

  function byId(id) {
    return items.find((item) => item.id === id) || null;
  }

  function normalizeRecord(raw) {
    if (!raw || typeof raw !== 'object') return null;
    const source = raw.item && typeof raw.item === 'object' ? raw.item : raw;
    const geometry = source.rect && typeof source.rect === 'object' ? source.rect : {};
    const x = clamp(source.x != null ? source.x : geometry.x, 0, 1, 0.35);
    const y = clamp(source.y != null ? source.y : geometry.y, 0, 1, 0.42);
    const w = clamp(source.w != null ? source.w : geometry.w, MIN_W, 1 - x, 0.3);
    const h = clamp(source.h != null ? source.h : geometry.h, MIN_H, 1 - y, 0.12);
    return {
      id: String(source.id || uid('hw')),
      kind: KINDS[source.kind] ? source.kind : 'text',
      text: typeof source.text === 'string' ? source.text : (typeof source.note === 'string' ? source.note : ''),
      x, y, w, h,
      rotation: clamp(source.rotation, -180, 180, 0),
      fontId: String(source.fontId || source.fontSlug || DEFAULT_STYLE.fontId),
      size: clamp(source.size, 10, 96, DEFAULT_STYLE.size),
      color: /^#[0-9a-fA-F]{6}$/.test(source.color) ? source.color : DEFAULT_STYLE.color,
      opacity: clamp(source.opacity, 0.1, 1, 1),
      weight: Number(source.weight) === 700 ? 700 : 400,
      align: ['left', 'center', 'right'].indexOf(source.align) !== -1 ? source.align : 'left',
      createdAt: typeof source.createdAt === 'string' ? source.createdAt : null,
      updatedAt: typeof source.updatedAt === 'string' ? source.updatedAt : null
    };
  }

  function extractList(response) {
    if (Array.isArray(response)) return response;
    if (!response || typeof response !== 'object') return null;
    const wrapped = response.ok && response.data ? response.data : response;
    for (const key of ['items', 'rows', 'records', 'data', 'list']) {
      if (Array.isArray(wrapped[key])) return wrapped[key];
    }
    return null;
  }

  function toRecord(item) {
    const where = locationInfo();
    return {
      id: item.id,
      bookId: where.bookId,
      page: where.page,
      chapter: null,
      section: null,
      quote: null,
      rect: { x: item.x, y: item.y, w: item.w, h: item.h },
      note: item.text,
      kind: item.kind,
      text: item.text,
      x: item.x, y: item.y, w: item.w, h: item.h,
      rotation: item.rotation,
      fontId: item.fontId,
      fontSlug: findStyle(item.fontId).slug,
      size: item.size,
      color: item.color,
      opacity: item.opacity,
      weight: item.weight,
      align: item.align,
      createdAt: item.createdAt,
      updatedAt: item.updatedAt
    };
  }

  function bridgeCall(op, payload) {
    const bridge = ctx && ctx.bridge;
    if (!bridge || typeof bridge.call !== 'function') return Promise.reject(new Error('no bridge'));
    try {
      return Promise.resolve(bridge.call(op, payload || {}));
    } catch (err) {
      return Promise.reject(err);
    }
  }

  function saveFallback() {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(items));
    } catch (_) {
      /* private mode / quota: the in-memory array remains authoritative */
    }
  }

  function readFallback() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      const parsed = raw ? JSON.parse(raw) : null;
      return Array.isArray(parsed) ? parsed.map(normalizeRecord).filter(Boolean) : [];
    } catch (_) {
      return [];
    }
  }

  function persist(item) {
    item.updatedAt = new Date().toISOString();
    saveFallback();
    bridgeCall(OP_UPSERT, toRecord(item)).catch(() => {});
  }

  function loadItems() {
    bridgeCall(OP_LIST, {}).then((response) => {
      const list = extractList(response);
      if (list) {
        items = list.map(normalizeRecord).filter(Boolean);
      } else {
        items = readFallback();
      }
      renderItems();
    }).catch(() => {
      items = readFallback();
      renderItems();
    });
  }

  function remove(item) {
    items = items.filter((candidate) => candidate.id !== item.id);
    if (selectedId === item.id) selectedId = null;
    if (editingId === item.id) editingId = null;
    saveFallback();
    bridgeCall(OP_REMOVE, { id: item.id }).catch(() => {});
    renderItems();
    announce('Removed ' + (KINDS[item.kind] || { label: 'handwriting item' }).label.toLowerCase());
  }

  function announce(message) {
    if (liveNode) liveNode.textContent = String(message);
  }

  // --------------------------------------------------------------- DOM build

  function field(labelText, inputNode, outputNode) {
    return makeEl('label', { class: 'b5-hw-field' }, [
      makeEl('span', { text: labelText }),
      inputNode,
      outputNode
    ]);
  }

  function insertButton(kind) {
    return makeEl('button', {
      type: 'button', class: 'b5-hw-insert', 'data-insert': kind,
      title: 'Insert a ' + KINDS[kind].label.toLowerCase(),
      text: KINDS[kind].label
    });
  }

  function buildPanel() {
    panel = makeEl('section', {
      class: 'b5-hw-panel', 'aria-label': 'Handwriting and typography tools'
    });

    panelToggle = makeEl('button', {
      type: 'button', class: 'b5-hw-panel__toggle',
      'aria-expanded': 'true', 'aria-controls': null,
      title: 'Collapse or expand handwriting tools', text: '–'
    });

    const head = makeEl('div', { class: 'b5-hw-panel__head' }, [
      makeEl('h2', { class: 'b5-hw-panel__title', text: 'Handwriting' }),
      panelToggle
    ]);

    const insertRow = makeEl('div', { class: 'b5-hw-inserts', role: 'group', 'aria-label': 'Insert item' },
      Object.keys(KINDS).map(insertButton));

    gallery = makeEl('div', { class: 'b5-hw-gallery', role: 'group', 'aria-label': 'Font styles' });
    const gallerySection = makeEl('div', { class: 'b5-hw-section' }, [
      makeEl('h3', { class: 'b5-hw-section__title', text: 'Font styles' }),
      gallery
    ]);

    previewInput = makeEl('input', {
      type: 'text', class: 'b5-hw-preview__input',
      'aria-label': 'Sample text for font preview',
      value: (fontApi() && fontApi().SAMPLE) ||
        'The quick brown fox jumps over the lazy dog 0123456789',
      maxlength: '160', spellcheck: 'false'
    });
    previewNode = makeEl('div', { class: 'b5-hw-preview__text', 'aria-hidden': 'true' });
    const previewSection = makeEl('div', { class: 'b5-hw-section' }, [
      makeEl('h3', { class: 'b5-hw-section__title', text: 'Preview' }),
      makeEl('div', { class: 'b5-hw-preview' }, [
        makeEl('label', { class: 'b5-hw-preview__label', text: 'Sample text' }),
        previewInput,
        previewNode
      ])
    ]);

    const sizeOutput = makeEl('output', { class: 'b5-hw-output', 'for': null, text: String(DEFAULT_STYLE.size) });
    const size = makeEl('input', {
      type: 'range', class: 'b5-hw-range', 'data-control': 'size',
      min: '12', max: '72', step: '1', value: String(DEFAULT_STYLE.size),
      'aria-label': 'Font size'
    });

    const opacityOutput = makeEl('output', { class: 'b5-hw-output', text: '100%' });
    const opacity = makeEl('input', {
      type: 'range', class: 'b5-hw-range', 'data-control': 'opacity',
      min: '10', max: '100', step: '5', value: '100',
      'aria-label': 'Ink opacity'
    });

    const rotationOutput = makeEl('output', { class: 'b5-hw-output', text: '0°' });
    const rotation = makeEl('input', {
      type: 'range', class: 'b5-hw-range', 'data-control': 'rotation',
      min: '-180', max: '180', step: '1', value: '0',
      'aria-label': 'Rotation'
    });

    const weight = makeEl('select', { class: 'b5-hw-select', 'data-control': 'weight', 'aria-label': 'Stroke weight' }, [
      makeEl('option', { value: '400', text: 'Regular' }),
      makeEl('option', { value: '700', text: 'Bold' })
    ]);

    const swatches = makeEl('div', { class: 'b5-hw-swatches', role: 'group', 'aria-label': 'Ink colours' },
      SWATCHES.map((color) => makeEl('button', {
        type: 'button', class: 'b5-hw-swatch', 'data-color': color,
        style: { '--b5-hw-swatch': color },
        title: 'Ink colour ' + color, 'aria-label': 'Ink colour ' + color,
        'aria-pressed': String(color === DEFAULT_STYLE.color)
      })));

    const customColor = makeEl('input', {
      type: 'color', class: 'b5-hw-color', 'data-control': 'color',
      value: DEFAULT_STYLE.color, 'aria-label': 'Custom ink colour'
    });

    const controls = makeEl('div', { class: 'b5-hw-section' }, [
      makeEl('h3', { class: 'b5-hw-section__title', text: 'Ink & placement' }),
      field('Size', size, sizeOutput),
      field('Opacity', opacity, opacityOutput),
      field('Rotation', rotation, rotationOutput),
      field('Weight', weight, makeEl('span', { class: 'b5-hw-output' })),
      makeEl('div', { class: 'b5-hw-field b5-hw-field--colors' }, [
        makeEl('span', { text: 'Colour' }),
        makeEl('div', { class: 'b5-hw-field__colors' }, [swatches, customColor]),
        makeEl('span', { class: 'b5-hw-output' })
      ])
    ]);

    const footer = makeEl('footer', { class: 'b5-hw-panel__foot' }, [
      makeEl('p', {
        class: 'b5-hw-credit',
        text: 'Fonts render from the reader catalogue (SIL OFL 1.1 / Apache 2.0) ' +
          'or local system stacks. No font file is downloaded or bundled here.'
      })
    ]);

    panelBody = makeEl('div', { class: 'b5-hw-panel__body' }, [
      makeEl('div', { class: 'b5-hw-section' }, [
        makeEl('h3', { class: 'b5-hw-section__title', text: 'Add writing' }),
        insertRow
      ]),
      gallerySection,
      previewSection,
      controls,
      footer
    ]);

    panel.appendChild(head);
    panel.appendChild(panelBody);
    return panel;
  }

  function renderGallery() {
    if (!gallery) return;
    gallery.textContent = '';
    const sample = previewInput ? previewInput.value : (fontApi() && fontApi().SAMPLE) || '';
    for (const entry of styles) {
      const card = makeEl('button', {
        type: 'button', class: 'b5-hw-font', 'data-font-id': entry.id,
        'aria-pressed': String(entry.id === style.fontId),
        title: entry.name + ' — ' + entry.license
      });
      const sampleNode = makeEl('span', {
        class: 'b5-hw-font__sample', text: sample || entry.name
      });
      sampleNode.style.fontFamily = entry.cssFamily;
      sampleNode.style.fontSize = (19 * entry.sampleScale).toFixed(1) + 'px';
      sampleNode.style.fontWeight = String(entry.tone === 'messy' && entry.id === 'marker-bold' ? 400 : 400);

      const meta = makeEl('span', { class: 'b5-hw-font__meta' }, [
        makeEl('span', { class: 'b5-hw-font__name', text: entry.name }),
        makeEl('span', {
          class: 'b5-hw-font__tone b5-hw-font__tone--' + entry.tone,
          text: entry.tone
        })
      ]);
      const license = makeEl('span', {
        class: 'b5-hw-font__license',
        text: entry.license + ' · ' + entry.source
      });
      card.appendChild(sampleNode);
      card.appendChild(meta);
      card.appendChild(license);
      gallery.appendChild(card);
    }
    updateGallerySelection();
    updatePreview();
  }

  function updateGallerySelection() {
    if (!gallery) return;
    for (const card of gallery.querySelectorAll('.b5-hw-font')) {
      card.setAttribute('aria-pressed', String(card.getAttribute('data-font-id') === style.fontId));
      card.classList.toggle('is-active', card.getAttribute('data-font-id') === style.fontId);
    }
  }

  function updatePreview() {
    if (!previewNode) return;
    const chosen = findStyle(style.fontId);
    const sample = previewInput ? previewInput.value : '';
    previewNode.textContent = sample || chosen.name;
    previewNode.style.fontFamily = chosen.cssFamily;
    previewNode.style.fontSize = style.size + 'px';
    previewNode.style.color = style.color;
    previewNode.style.opacity = String(style.opacity);
    previewNode.style.fontWeight = String(style.weight);
    previewNode.style.transform = 'rotate(' + style.rotation + 'deg)';
  }

  function syncControls() {
    if (!panelBody) return;
    const map = {
      size: String(style.size),
      opacity: String(Math.round(style.opacity * 100)),
      rotation: String(style.rotation),
      color: style.color,
      weight: String(style.weight)
    };
    for (const node of panelBody.querySelectorAll('[data-control]')) {
      const key = node.getAttribute('data-control');
      if (map[key] != null) node.value = map[key];
    }
    const outputs = panelBody.querySelectorAll('.b5-hw-output');
    if (outputs[0]) outputs[0].textContent = String(style.size);
    if (outputs[1]) outputs[1].textContent = Math.round(style.opacity * 100) + '%';
    if (outputs[2]) outputs[2].textContent = style.rotation + '°';
    for (const swatch of panelBody.querySelectorAll('.b5-hw-swatch')) {
      const on = swatch.getAttribute('data-color') === style.color;
      swatch.setAttribute('aria-pressed', String(on));
      swatch.classList.toggle('is-active', on);
    }
    updateGallerySelection();
    updatePreview();
  }

  // ---------------------------------------------------------- item rendering

  function applyItemStyle(node, item) {
    node.style.left = (item.x * 100).toFixed(4) + '%';
    node.style.top = (item.y * 100).toFixed(4) + '%';
    node.style.width = (item.w * 100).toFixed(4) + '%';
    node.style.height = (item.h * 100).toFixed(4) + '%';
    node.style.transform = 'rotate(' + item.rotation + 'deg)';
    node.style.setProperty('--b5-hw-font', findStyle(item.fontId).cssFamily);
    node.style.setProperty('--b5-hw-size', String(item.size));
    node.style.setProperty('--b5-hw-color', item.color);
    node.style.setProperty('--b5-hw-opacity', String(item.opacity));
    node.style.setProperty('--b5-hw-weight', String(item.weight));

    const text = node.querySelector('.b5-hw-item__text');
    const editor = node.querySelector('.b5-hw-item__editor');
    if (text) text.textContent = item.text;
    if (editor && editor.value !== item.text && document.activeElement !== editor) editor.value = item.text;
    node.classList.toggle('is-empty', item.text.length === 0);
    node.classList.toggle('is-selected', item.id === selectedId);
    node.classList.toggle('is-editing', item.id === editingId);
    node.setAttribute('data-kind', item.kind);
    node.setAttribute('aria-label',
      (KINDS[item.kind] || { label: 'Writing' }).label + ': ' +
      (item.text || 'empty') + '. Press Enter to edit, arrow keys to move.');
  }

  function createItemNode(item) {
    const text = makeEl('div', { class: 'b5-hw-item__text' });
    const editor = makeEl('textarea', {
      class: 'b5-hw-item__editor', spellcheck: 'false',
      'aria-label': 'Edit handwriting text'
    });

    const handles = ['nw', 'n', 'ne', 'e', 'se', 's', 'sw', 'w'].map((position) =>
      makeEl('span', {
        class: 'b5-hw-handle', 'data-handle': position,
        'aria-hidden': 'true'
      }));
    const rotate = makeEl('span', {
      class: 'b5-hw-handle b5-hw-handle--rotate', 'data-handle': 'rotate',
      title: 'Drag to rotate', 'aria-hidden': 'true'
    });
    const frame = makeEl('div', { class: 'b5-hw-item__frame', 'aria-hidden': 'true' },
      handles.concat([rotate]));

    const node = makeEl('div', {
      class: 'b5-hw-item', 'data-id': item.id,
      tabindex: '0', role: 'group'
    }, [text, editor, frame]);
    applyItemStyle(node, item);
    return node;
  }

  function renderItems() {
    if (!layer) return;
    layer.textContent = '';
    for (const item of items) layer.appendChild(createItemNode(item));
    if (selectedId && !byId(selectedId)) selectedId = null;
  }

  function refreshNode(item) {
    if (!layer) return;
    const node = layer.querySelector('.b5-hw-item[data-id="' + cssEscape(item.id) + '"]');
    if (node) applyItemStyle(node, item);
  }

  /** ids are generated locally, but CSS.escape may be unavailable in stubs. */
  function cssEscape(value) {
    if (typeof CSS !== 'undefined' && typeof CSS.escape === 'function') return CSS.escape(value);
    return String(value).replace(/["\\]/g, '\\$&');
  }

  function select(id) {
    if (selectedId === id) return;
    const previous = byId(selectedId);
    selectedId = id;
    if (previous) refreshNode(previous);
    const current = byId(id);
    if (current) {
      refreshNode(current);
      applyStyleFromItem(current);
    }
  }

  function applyStyleFromItem(item) {
    style.fontId = item.fontId;
    style.size = item.size;
    style.color = item.color;
    style.opacity = item.opacity;
    style.rotation = item.rotation;
    style.weight = item.weight;
    style.align = item.align;
    syncControls();
    ensureLoaded(findStyle(item.fontId));
  }

  function applyStyleToSelected() {
    const item = byId(selectedId);
    if (!item) return;
    item.fontId = style.fontId;
    item.size = style.size;
    item.color = style.color;
    item.opacity = style.opacity;
    item.rotation = style.rotation;
    item.weight = style.weight;
    item.align = style.align;
    refreshNode(item);
    persistSoon();
  }

  // ------------------------------------------------------------- gestures

  function layerRect() {
    if (!layer) return { left: 0, top: 0, width: 1, height: 1 };
    const rect = layer.getBoundingClientRect();
    return {
      left: rect.left || 0,
      top: rect.top || 0,
      width: rect.width > 0 ? rect.width : 1,
      height: rect.height > 0 ? rect.height : 1
    };
  }

  function beginGesture(event, item, mode, handle, node) {
    if (gestureCleanup) gestureCleanup();
    const rect = layerRect();
    const start = {
      px: event.clientX, py: event.clientY,
      x: item.x, y: item.y, w: item.w, h: item.h,
      rotation: item.rotation
    };
    let moved = false;

    const move = (ev) => {
      const dx = ev.clientX - start.px;
      const dy = ev.clientY - start.py;
      if (Math.abs(dx) + Math.abs(dy) > 1) moved = true;

      if (mode === 'drag') {
        item.x = clamp(start.x + dx / rect.width, 0, 1 - start.w, start.x);
        item.y = clamp(start.y + dy / rect.height, 0, 1 - start.h, start.y);
      } else if (mode === 'resize') {
        const rad = start.rotation * Math.PI / 180;
        const cos = Math.cos(rad);
        const sin = Math.sin(rad);
        const localX = dx * cos + dy * sin;
        const localY = -dx * sin + dy * cos;
        const dw = localX / rect.width;
        const dh = localY / rect.height;
        let { x, y, w, h } = start;
        if (handle.indexOf('e') !== -1) w = clamp(w + dw, MIN_W, 1 - x, w);
        if (handle.indexOf('s') !== -1) h = clamp(h + dh, MIN_H, 1 - y, h);
        if (handle.indexOf('w') !== -1) {
          const next = clamp(w - dw, MIN_W, x + w, w);
          x = start.x + (w - next);
          w = next;
        }
        if (handle.indexOf('n') !== -1) {
          const next = clamp(h - dh, MIN_H, y + h, h);
          y = start.y + (h - next);
          h = next;
        }
        item.x = x; item.y = y; item.w = w; item.h = h;
      } else if (mode === 'rotate') {
        const cx = rect.left + (start.x + start.w / 2) * rect.width;
        const cy = rect.top + (start.y + start.h / 2) * rect.height;
        const before = Math.atan2(start.py - cy, start.px - cx);
        const after = Math.atan2(ev.clientY - cy, ev.clientX - cx);
        const degrees = start.rotation + (after - before) * 180 / Math.PI;
        item.rotation = Math.round(((degrees + 180) % 360 + 360) % 360 - 180);
        style.rotation = item.rotation;
        syncControls();
      }
      if (moved) applyItemStyle(node, item);
    };

    const finish = () => {
      if (gestureCleanup) gestureCleanup();
      gestureCleanup = null;
      node.classList.remove('is-dragging', 'is-resizing', 'is-rotating');
      if (moved) {
        persist(item);
        announce((KINDS[item.kind] || { label: 'Writing' }).label + ' updated');
      }
    };

    const offMove = listen(node, 'pointermove', move);
    const offUp = listen(node, 'pointerup', finish);
    const offCancel = listen(node, 'pointercancel', finish);
    try { node.setPointerCapture(event.pointerId); } catch (_) {}
    node.classList.add(mode === 'drag' ? 'is-dragging' :
      mode === 'rotate' ? 'is-rotating' : 'is-resizing');
    gestureCleanup = () => {
      offMove(); offUp(); offCancel();
      try { node.releasePointerCapture(event.pointerId); } catch (_) {}
    };
  }

  function startEdit(item) {
    if (!layer) return;
    editingId = item.id;
    refreshNode(item);
    const node = layer.querySelector('.b5-hw-item[data-id="' + cssEscape(item.id) + '"]');
    const editor = node && node.querySelector('.b5-hw-item__editor');
    if (editor) {
      editor.value = item.text;
      editor.focus();
      const end = editor.value.length;
      try { editor.setSelectionRange(end, end); } catch (_) {}
    }
    announce('Editing ' + (KINDS[item.kind] || { label: 'writing' }).label.toLowerCase());
  }

  function commitEdit(cancel) {
    const item = byId(editingId);
    editingId = null;
    if (item) {
      if (!cancel) item.text = (function () {
        if (!layer) return item.text;
        const node = layer.querySelector('.b5-hw-item[data-id="' + cssEscape(item.id) + '"]');
        const editor = node && node.querySelector('.b5-hw-item__editor');
        return editor ? editor.value : item.text;
      })();
      refreshNode(item);
      persist(item);
    }
  }

  function nudge(item, event) {
    const step = event.shiftKey ? 0.05 : 0.01;
    let changed = true;
    switch (event.key) {
      case 'ArrowLeft': item.x = clamp(item.x - step, 0, 1 - item.w, item.x); break;
      case 'ArrowRight': item.x = clamp(item.x + step, 0, 1 - item.w, item.x); break;
      case 'ArrowUp': item.y = clamp(item.y - step, 0, 1 - item.h, item.y); break;
      case 'ArrowDown': item.y = clamp(item.y + step, 0, 1 - item.h, item.y); break;
      case '[': item.rotation = ((item.rotation - 5 + 180 + 360) % 360) - 180; break;
      case ']': item.rotation = ((item.rotation + 5 + 180) % 360) - 180; break;
      case '+': case '=': item.size = clamp(item.size + 2, 10, 96, item.size); break;
      case '-': case '_': item.size = clamp(item.size - 2, 10, 96, item.size); break;
      default: changed = false;
    }
    if (!changed) return false;
    style.rotation = item.rotation;
    style.size = item.size;
    syncControls();
    refreshNode(item);
    persistSoon();
    return true;
  }

  function insert(kind) {
    const preset = KINDS[kind] || KINDS.text;
    const offset = (items.length % 4) * 0.015;
    const item = normalizeRecord({
      id: uid('hw'),
      kind,
      text: kind === 'label' ? 'Label' : kind === 'callout' ? 'Note' : '',
      x: clamp(preset.x + offset, 0, 1 - preset.w, preset.x),
      y: clamp(preset.y + offset, 0, 1 - preset.h, preset.y),
      w: preset.w, h: preset.h,
      fontId: style.fontId,
      size: style.size,
      color: style.color,
      opacity: style.opacity,
      rotation: style.rotation,
      weight: style.weight,
      align: style.align,
      createdAt: new Date().toISOString()
    });
    items.push(item);
    selectedId = item.id;
    ensureLoaded(findStyle(item.fontId));
    renderItems();
    saveFallback();
    bridgeCall(OP_UPSERT, toRecord(item)).catch(() => {});
    announce('Inserted ' + preset.label.toLowerCase() + '. Press Enter to edit it.');
    const node = layer && layer.querySelector('.b5-hw-item[data-id="' + cssEscape(item.id) + '"]');
    if (node) node.focus();
  }

  // -------------------------------------------------------------- listeners

  function bindRoot() {
    const disposersLocal = disposers;

    disposersLocal.push(listen(panelToggle, 'click', () => {
      collapsed = !collapsed;
      panel.classList.toggle('is-collapsed', collapsed);
      panelToggle.setAttribute('aria-expanded', String(!collapsed));
      panelToggle.textContent = collapsed ? '+' : '–';
      announce(collapsed ? 'Handwriting tools collapsed' : 'Handwriting tools expanded');
    }));

    disposersLocal.push(listen(panelBody, 'click', (event) => {
      const target = event.target && event.target.closest ? event.target : null;
      if (!target) return;
      const insertButtonNode = target.closest('[data-insert]');
      if (insertButtonNode) {
        insert(insertButtonNode.getAttribute('data-insert'));
        return;
      }
      const fontCard = target.closest('[data-font-id]');
      if (fontCard) {
        const id = fontCard.getAttribute('data-font-id');
        style.fontId = id;
        const chosen = findStyle(id);
        ensureLoaded(chosen);
        updateGallerySelection();
        updatePreview();
        applyStyleToSelected();
        announce(chosen.name + ' selected — ' + chosen.license);
        return;
      }
      const swatch = target.closest('[data-color]');
      if (swatch) {
        style.color = swatch.getAttribute('data-color');
        syncControls();
        applyStyleToSelected();
        announce('Ink colour ' + style.color);
      }
    }));

    disposersLocal.push(listen(panelBody, 'keydown', (event) => {
      const target = event.target && event.target.closest ? event.target : null;
      if (!target || !target.classList.contains('b5-hw-font')) return;
      const keys = ['ArrowRight', 'ArrowDown', 'ArrowLeft', 'ArrowUp', 'Home', 'End'];
      if (keys.indexOf(event.key) === -1) return;
      const cards = Array.prototype.slice.call(gallery.querySelectorAll('.b5-hw-font'));
      const index = cards.indexOf(target);
      if (index === -1) return;
      let next = index;
      if (event.key === 'ArrowRight' || event.key === 'ArrowDown') next = index + 1;
      if (event.key === 'ArrowLeft' || event.key === 'ArrowUp') next = index - 1;
      if (event.key === 'Home') next = 0;
      if (event.key === 'End') next = cards.length - 1;
      event.preventDefault();
      if (cards[next]) cards[next].focus();
    }));

    const onControl = (event) => {
      const target = event.target;
      if (!target || typeof target.getAttribute !== 'function') return;
      const key = target.getAttribute('data-control');
      if (!key) return;
      if (key === 'size') style.size = clamp(target.value, 12, 72, style.size);
      if (key === 'opacity') style.opacity = clamp(Number(target.value) / 100, 0.1, 1, style.opacity);
      if (key === 'rotation') style.rotation = clamp(target.value, -180, 180, style.rotation);
      if (key === 'color' && /^#[0-9a-fA-F]{6}$/.test(target.value)) style.color = target.value;
      if (key === 'weight') style.weight = Number(target.value) === 700 ? 700 : 400;
      syncControls();
      applyStyleToSelected();
    };
    disposersLocal.push(listen(panelBody, 'input', onControl));
    disposersLocal.push(listen(panelBody, 'change', onControl));

    disposersLocal.push(listen(previewInput, 'input', () => {
      updatePreview();
      renderGallery();
    }));

    disposersLocal.push(listen(layer, 'pointerdown', (event) => {
      if (event.button !== 0 && event.pointerType === 'mouse') return;
      const target = event.target && event.target.closest ? event.target : null;
      if (!target || target.classList.contains('b5-hw-item__editor')) return;
      const itemNode = target.closest('.b5-hw-item');
      if (!itemNode || !layer.contains(itemNode)) return;
      const item = byId(itemNode.getAttribute('data-id'));
      if (!item) return;
      select(item.id);
      if (editingId) commitEdit(false);
      const handleNode = target.closest('[data-handle]');
      const handle = handleNode ? handleNode.getAttribute('data-handle') : null;
      const mode = handle === 'rotate' ? 'rotate' : handle ? 'resize' : 'drag';
      event.preventDefault();
      beginGesture(event, item, mode, handle, itemNode);
    }));

    disposersLocal.push(listen(layer, 'dblclick', (event) => {
      const target = event.target && event.target.closest ? event.target : null;
      const itemNode = target && target.closest('.b5-hw-item');
      if (!itemNode) return;
      const item = byId(itemNode.getAttribute('data-id'));
      if (item) startEdit(item);
    }));

    disposersLocal.push(listen(layer, 'click', (event) => {
      if (event.target !== layer) return;
      if (editingId) commitEdit(false);
      select(null);
    }));

    disposersLocal.push(listen(layer, 'keydown', (event) => {
      const target = event.target && event.target.closest ? event.target : null;
      const itemNode = target && target.closest('.b5-hw-item');
      if (!itemNode) {
        if (target && target.classList.contains('b5-hw-item__editor')) return;
        return;
      }
      const item = byId(itemNode.getAttribute('data-id'));
      if (!item) return;
      select(item.id);
      if (event.key === 'Enter' || event.key === 'F2') {
        event.preventDefault();
        startEdit(item);
        return;
      }
      if (event.key === 'Delete' || event.key === 'Backspace') {
        event.preventDefault();
        remove(item);
        return;
      }
      if (event.key === 'Escape') {
        event.preventDefault();
        select(null);
        return;
      }
      if (nudge(item, event)) event.preventDefault();
    }));

    disposersLocal.push(listen(layer, 'focusin', (event) => {
      const target = event.target && event.target.closest ? event.target : null;
      const itemNode = target && target.closest('.b5-hw-item');
      if (itemNode) select(itemNode.getAttribute('data-id'));
    }));

    disposersLocal.push(listen(layer, 'focusout', (event) => {
      const target = event.target;
      if (!target || !target.classList || !target.classList.contains('b5-hw-item__editor')) return;
      if (editingId) commitEdit(false);
    }));

    disposersLocal.push(listen(layer, 'keydown', (event) => {
      const target = event.target;
      if (!target || !target.classList || !target.classList.contains('b5-hw-item__editor')) return;
      if (event.key === 'Escape') {
        event.preventDefault();
        commitEdit(true);
      } else if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
        event.preventDefault();
        commitEdit(false);
      }
    }));

    if (typeof ResizeObserver === 'function' && layer) {
      try {
        resizeObserver = new ResizeObserver((entries) => {
          const width = entries && entries[0] && entries[0].contentRect
            ? entries[0].contentRect.width : 0;
          if (width > 0) {
            const scale = clamp(width / REF_WIDTH, 0.5, 2.5, 1);
            layer.style.setProperty('--b5-hw-scale', String(scale));
          }
        });
        resizeObserver.observe(layer);
      } catch (_) {
        resizeObserver = null;
      }
    }

    const bridge = ctx && ctx.bridge;
    if (bridge && typeof bridge.onEvent === 'function') {
      try {
        const unsubscribe = bridge.onEvent((event) => {
          const op = event && (event.op || event.type);
          if (op && String(op).indexOf('batch5:handwriting:') === 0) {
            debouncedReload();
          }
        });
        if (typeof unsubscribe === 'function') disposersLocal.push(unsubscribe);
      } catch (_) {}
    }
  }

  const debouncedReload = debounce(() => loadItems(), 180);

  // ------------------------------------------------------------------ API

  const api = {
    name: FEATURE,

    init(nextCtx) {
      if (initialized) return api;
      if (typeof document === 'undefined') return api;
      ctx = nextCtx || {};

      const host = ctx.host && typeof ctx.host.appendChild === 'function'
        ? ctx.host : document.body;
      root = host.querySelector('[data-b5="' + FEATURE + '"]') ||
        makeEl('div', { 'data-b5': FEATURE, class: 'b5-root b5-' + FEATURE });
      if (!root.parentNode) host.appendChild(root);
      root.textContent = '';
      disposers = [];

      layer = makeEl('div', {
        class: 'b5-hw-layer', role: 'group',
        'aria-label': 'Handwriting overlay'
      });
      liveNode = makeEl('div', { class: 'b5-hw-live', role: 'status', 'aria-live': 'polite' });
      styles = resolveStyles();
      style = Object.assign({}, DEFAULT_STYLE, { fontId: styles[0] ? styles[0].id : DEFAULT_STYLE.fontId });

      root.appendChild(layer);
      root.appendChild(buildPanel());
      root.appendChild(liveNode);

      collapsed = false;
      renderGallery();
      syncControls();
      bindRoot();
      loadItems();
      if (styles[0]) ensureLoaded(styles[0]);
      initialized = true;
      return api;
    },

    destroy() {
      if (!initialized) return;
      if (gestureCleanup) {
        try { gestureCleanup(); } catch (_) {}
        gestureCleanup = null;
      }
      for (const dispose of disposers) {
        try { dispose(); } catch (_) {}
      }
      disposers = [];
      if (resizeObserver) {
        try { resizeObserver.disconnect(); } catch (_) {}
        resizeObserver = null;
      }
      items = [];
      styles = [];
      selectedId = null;
      editingId = null;
      if (liveNode) liveNode.textContent = '';
      if (root && root.parentNode) {
        try { root.parentNode.removeChild(root); } catch (_) {}
      }
      root = null;
      layer = null;
      panel = null;
      panelBody = null;
      panelToggle = null;
      gallery = null;
      previewNode = null;
      previewInput = null;
      liveNode = null;
      ctx = null;
      initialized = false;
    }
  };

  window.Batch5 = window.Batch5 || {};
  window.Batch5[FEATURE] = api;
})();
