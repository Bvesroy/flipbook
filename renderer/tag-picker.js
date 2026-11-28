/* ============================================================================
   TagPicker — Color-coded symbol tags & interactive tag popover for FlipBook
   Exports window.TagPicker
   ========================================================================== */
(() => {
  'use strict';

  const COLORS = [
    {
      id: 'crimson',
      label: 'Crimson',
      bg: 'var(--tag-crimson-bg)',
      fg: 'var(--tag-crimson-fg)',
      border: 'var(--tag-crimson-border)',
      swatch: 'var(--tag-crimson-swatch)'
    },
    {
      id: 'amber',
      label: 'Amber',
      bg: 'var(--tag-amber-bg)',
      fg: 'var(--tag-amber-fg)',
      border: 'var(--tag-amber-border)',
      swatch: 'var(--tag-amber-swatch)'
    },
    {
      id: 'emerald',
      label: 'Emerald',
      bg: 'var(--tag-emerald-bg)',
      fg: 'var(--tag-emerald-fg)',
      border: 'var(--tag-emerald-border)',
      swatch: 'var(--tag-emerald-swatch)'
    },
    {
      id: 'cobalt',
      label: 'Cobalt',
      bg: 'var(--tag-cobalt-bg)',
      fg: 'var(--tag-cobalt-fg)',
      border: 'var(--tag-cobalt-border)',
      swatch: 'var(--tag-cobalt-swatch)'
    },
    {
      id: 'plum',
      label: 'Plum',
      bg: 'var(--tag-plum-bg)',
      fg: 'var(--tag-plum-fg)',
      border: 'var(--tag-plum-border)',
      swatch: 'var(--tag-plum-swatch)'
    },
    {
      id: 'teal',
      label: 'Teal',
      bg: 'var(--tag-teal-bg)',
      fg: 'var(--tag-teal-fg)',
      border: 'var(--tag-teal-border)',
      swatch: 'var(--tag-teal-swatch)'
    },
    {
      id: 'ochre',
      label: 'Ochre',
      bg: 'var(--tag-ochre-bg)',
      fg: 'var(--tag-ochre-fg)',
      border: 'var(--tag-ochre-border)',
      swatch: 'var(--tag-ochre-swatch)'
    },
    {
      id: 'slate',
      label: 'Slate',
      bg: 'var(--tag-slate-bg)',
      fg: 'var(--tag-slate-fg)',
      border: 'var(--tag-slate-border)',
      swatch: 'var(--tag-slate-swatch)'
    }
  ];

  const COLOR_IDS = new Set(COLORS.map((c) => c.id));

  const SYMBOLS = [
    'star',
    'bookmark',
    'bolt',
    'flame',
    'flask',
    'compass',
    'book',
    'tag',
    'heart',
    'layers',
    'sparkles',
    'flag'
  ];

  const SYMBOL_SET = new Set(SYMBOLS);

  const FALLBACK_PATHS = {
    star: '<path d="m8 2.1 1.8 3.7 4.1.6-3 2.9.7 4.1L8 11.4l-3.6 2 .7-4.1-3-2.9 4.1-.6L8 2.1Z"/>',
    bookmark: '<path d="M4.2 2.6h7.6v11.1L8 10.4l-3.8 3.3V2.6Z"/>',
    bolt: '<path d="M9.1 2.2 4 8.8h4l-1.1 5 5.1-6.6H8l1.1-5Z"/>',
    flame: '<path d="M8.5 2.2c0 2.1-1.9 3-1.9 4.9 0 1 .7 1.8 1.6 1.9-.2-.8.2-1.6.9-2 1.4 1 2.5 2.4 2.5 4a3.6 3.6 0 0 1-7.2 0c0-2.5 1.8-4.7 4.1-8.8Z"/>',
    flask: '<path d="M6.2 2.4h3.6"/><path d="M6.9 2.4v3.4L3.4 12a1.2 1.2 0 0 0 1 1.8h7.2a1.2 1.2 0 0 0 1-1.8L9.1 5.8V2.4"/><path d="M4.9 9.6h6.2"/>',
    compass: '<circle cx="8" cy="8" r="5.6"/><path d="m10.3 5.7-1.4 3.4-3.4 1.4 1.4-3.4 3.4-1.4Z"/>',
    book: '<path d="M8 4.3S6.5 3.2 3.1 3.2v8.1c3.4 0 4.9 1.1 4.9 1.1s1.5-1.1 4.9-1.1V3.2C9.5 3.2 8 4.3 8 4.3Z"/><path d="M8 4.3v8.1"/>',
    tag: '<path d="M2.5 8.5V3.5h5l6 6-5 5-6-6Z"/><circle cx="5.5" cy="5.5" r="1" fill="currentColor"/>',
    heart: '<path d="M8 13.4S2.6 10.2 2.6 6.6a2.9 2.9 0 0 1 5.4-1.4 2.9 2.9 0 0 1 5.4 1.4c0 3.6-5.4 6.8-5.4 6.8Z"/>',
    layers: '<path d="m8 2.2 6 3-6 3-6-3 6-3Z"/><path d="m2 8 6 3 6-3"/><path d="m2 11.2 6 3 6-3"/>',
    sparkles: '<path d="m8 1.8 1.4 3.8 3.8 1.4-3.8 1.4L8 12.2 6.6 8.4 2.8 7l3.8-1.4L8 1.8ZM12.8 10.8l.7 1.7 1.7.7-1.7.7-.7 1.7-.7-1.7-1.7-.7 1.7-.7.7-1.7Z"/>',
    flag: '<path d="M3.6 2.6v10.8"/><path d="M3.6 3.2h8.2l-1.4 2.6 1.4 2.6H3.6"/>',
    xmark: '<path d="m4.2 4.2 7.6 7.6M11.8 4.2l-7.6 7.6"/>',
    check: '<path d="m3.4 8.4 3 3 6.2-6.6"/>',
    plus: '<path d="M8 3.4v9.2M3.4 8h9.2"/>'
  };

  const SVG_NS = 'http://www.w3.org/2000/svg';

  function normalizeColor(color) {
    const c = String(color || '').toLowerCase();
    return COLOR_IDS.has(c) ? c : 'slate';
  }

  function normalizeSymbol(symbol) {
    const s = String(symbol || '').toLowerCase();
    return SYMBOL_SET.has(s) ? s : 'tag';
  }

  function renderSymbolIcon(symbol, size = 12, className = 'tag-pill__icon') {
    const hasGlobalIcon =
      window.Icons &&
      typeof window.Icons.icon === 'function' &&
      (!Array.isArray(window.Icons.names) || window.Icons.names.includes(symbol));

    if (hasGlobalIcon) {
      return window.Icons.icon(symbol, { size, className });
    }

    const svg = document.createElementNS(SVG_NS, 'svg');
    svg.setAttribute('viewBox', '0 0 16 16');
    svg.setAttribute('width', String(size));
    svg.setAttribute('height', String(size));
    svg.setAttribute('fill', 'none');
    svg.setAttribute('stroke', 'currentColor');
    svg.setAttribute('stroke-width', '1.5');
    svg.setAttribute('stroke-linecap', 'round');
    svg.setAttribute('stroke-linejoin', 'round');
    svg.setAttribute('aria-hidden', 'true');
    svg.setAttribute('focusable', 'false');
    svg.classList.add('icon');
    if (className) svg.classList.add(...className.split(' ').filter(Boolean));
    svg.innerHTML = FALLBACK_PATHS[symbol] || FALLBACK_PATHS.tag;
    return svg;
  }

  function stopParentEvents(el) {
    for (const evt of ['click', 'dblclick', 'mousedown', 'pointerdown']) {
      el.addEventListener(evt, (e) => {
        e.stopPropagation();
      });
    }
  }

  /**
   * Render a color-coded symbol pill for a tag.
   */
  function renderBadge(tag, { compact = false, removable = false, onRemove = null } = {}) {
    const color = normalizeColor(tag?.color);
    const symbol = normalizeSymbol(tag?.icon);
    const name = String(tag?.name || 'Tag').trim() || 'Tag';

    const pill = document.createElement('span');
    pill.className = `tag-pill tag-pill--${color}${compact ? ' tag-pill--compact' : ''}`;
    pill.dataset.tagId = tag?.id != null ? String(tag.id) : '';
    pill.title = name;

    pill.appendChild(renderSymbolIcon(symbol, compact ? 11 : 12, 'tag-pill__icon'));

    const label = document.createElement('span');
    label.className = 'tag-pill__label';
    label.textContent = name;
    pill.appendChild(label);

    if (removable && typeof onRemove === 'function') {
      const removeBtn = document.createElement('button');
      removeBtn.type = 'button';
      removeBtn.className = 'tag-pill__remove';
      removeBtn.setAttribute('aria-label', `Remove tag ${name}`);
      removeBtn.appendChild(renderSymbolIcon('xmark', 10, ''));
      removeBtn.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        onRemove(tag);
      });
      removeBtn.addEventListener('dblclick', (e) => e.stopPropagation());
      pill.appendChild(removeBtn);
    }

    return pill;
  }

  function paintTagStrip(strip, book, tags, { compact = true, onChange = null, container = null } = {}) {
    strip.innerHTML = '';
    const list = Array.isArray(tags) ? tags : [];
    const maxVisible = compact ? 3 : list.length;
    const visible = list.slice(0, maxVisible);

    for (const tag of visible) {
      strip.appendChild(renderBadge(tag, { compact }));
    }

    if (list.length > maxVisible) {
      const overflow = document.createElement('span');
      overflow.className = 'tag-strip__overflow';
      overflow.textContent = `+${list.length - maxVisible}`;
      overflow.title = list.slice(maxVisible).map((t) => t.name).join(', ');
      strip.appendChild(overflow);
    }

    const addBtn = document.createElement('button');
    addBtn.type = 'button';
    addBtn.className = 'tag-strip__add';
    const bookTitle = book?.title || 'book';
    addBtn.title = list.length ? 'Edit tags' : 'Add tag';
    addBtn.setAttribute('aria-label', `Edit tags for ${bookTitle}`);
    addBtn.appendChild(renderSymbolIcon(list.length ? 'plus' : 'tag', 10, ''));
    if (!compact && list.length === 0) {
      const txt = document.createElement('span');
      txt.textContent = 'Tag';
      addBtn.appendChild(txt);
    }

    stopParentEvents(addBtn);
    addBtn.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      openPicker(book, addBtn, {
        onUpdated: (updatedTags) => {
          if (book) book.tags = updatedTags;
          paintTagStrip(strip, book, updatedTags, { compact, onChange, container });
          if (typeof onChange === 'function') onChange(updatedTags, book);
        }
      });
    });

    strip.appendChild(addBtn);
  }

  /**
   * Render existing tags on a book + a '+' / tag icon button to open the tag picker.
   */
  function renderBookTags(container, book, { compact = true, onChange = null } = {}) {
    if (!container || !book) return null;
    container.innerHTML = '';

    const strip = document.createElement('div');
    strip.className = `tag-strip${compact ? ' tag-strip--compact' : ''}`;
    container.appendChild(strip);

    if (Array.isArray(book.tags)) {
      paintTagStrip(strip, book, book.tags, { compact, onChange, container });
      return strip;
    }

    paintTagStrip(strip, book, [], { compact, onChange, container });

    const api = window.flipbook?.tags;
    if (api && typeof api.forBook === 'function' && book.id != null) {
      api.forBook(book.id)
        .then((tags) => {
          if (!strip.isConnected) return;
          const resolved = Array.isArray(tags) ? tags : [];
          book.tags = resolved;
          paintTagStrip(strip, book, resolved, { compact, onChange, container });
        })
        .catch(() => {});
    }

    return strip;
  }

  // ---- Singleton Popover State ----
  let activeCleanup = null;

  function closeActivePicker() {
    if (typeof activeCleanup === 'function') {
      const fn = activeCleanup;
      activeCleanup = null;
      fn();
    }
  }

  function positionPopover(popover, anchorEl) {
    const margin = 12;
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const popRect = popover.getBoundingClientRect();

    if (!anchorEl || typeof anchorEl.getBoundingClientRect !== 'function' || !anchorEl.isConnected) {
      popover.style.left = `${Math.max(margin, Math.round((vw - popRect.width) / 2))}px`;
      popover.style.top = `${Math.max(margin, Math.round((vh - popRect.height) / 3))}px`;
      return;
    }

    const rect = anchorEl.getBoundingClientRect();
    let left = rect.left;
    if (left + popRect.width > vw - margin) {
      left = Math.max(margin, vw - popRect.width - margin);
    }
    if (left < margin) left = margin;

    let top = rect.bottom + 6;
    if (top + popRect.height > vh - margin) {
      const above = rect.top - popRect.height - 6;
      top = above >= margin ? above : Math.max(margin, vh - popRect.height - margin);
    }

    popover.style.left = `${Math.round(left)}px`;
    popover.style.top = `${Math.round(top)}px`;
  }

  /**
   * Open an interactive tag picker popover for toggling existing tags or creating a new one.
   */
  async function openPicker(book, anchorEl, { onUpdated = null } = {}) {
    closeActivePicker();
    if (!book || book.id == null) return null;

    const tagsApi = window.flipbook?.tags;
    const popover = document.createElement('div');
    popover.className = 'tag-popover';
    popover.setAttribute('role', 'dialog');
    popover.setAttribute('aria-label', `Tags for ${book.title || 'book'}`);
    stopParentEvents(popover);

    // Header
    const header = document.createElement('div');
    header.className = 'tag-popover__header';

    const titleWrap = document.createElement('div');
    titleWrap.className = 'tag-popover__title-wrap';
    const titleEl = document.createElement('div');
    titleEl.className = 'tag-popover__title';
    titleEl.textContent = 'Tags';
    const subtitleEl = document.createElement('div');
    subtitleEl.className = 'tag-popover__subtitle';
    subtitleEl.textContent = book.title || 'Untitled Book';
    titleWrap.append(titleEl, subtitleEl);

    const closeBtn = document.createElement('button');
    closeBtn.type = 'button';
    closeBtn.className = 'tag-popover__close';
    closeBtn.setAttribute('aria-label', 'Close tag picker');
    closeBtn.appendChild(renderSymbolIcon('xmark', 14, ''));
    closeBtn.addEventListener('click', closeActivePicker);

    header.append(titleWrap, closeBtn);
    popover.appendChild(header);

    // Body
    const body = document.createElement('div');
    body.className = 'tag-popover__body';

    const listEl = document.createElement('div');
    listEl.className = 'tag-popover__list';
    body.appendChild(listEl);

    // Creator section
    const creator = document.createElement('div');
    creator.className = 'tag-popover__creator';

    const creatorLabel = document.createElement('div');
    creatorLabel.className = 'tag-popover__section-label';
    const labelText = document.createElement('span');
    labelText.textContent = 'New tag';
    const previewWrap = document.createElement('span');
    creatorLabel.append(labelText, previewWrap);

    const inputRow = document.createElement('div');
    inputRow.className = 'tag-popover__input-row';
    const nameInput = document.createElement('input');
    nameInput.type = 'text';
    nameInput.className = 'tag-popover__input';
    nameInput.placeholder = 'Tag name…';
    nameInput.maxLength = 40;
    nameInput.setAttribute('aria-label', 'New tag name');

    const createBtn = document.createElement('button');
    createBtn.type = 'button';
    createBtn.className = 'tag-popover__create-btn';
    createBtn.textContent = 'Create';
    createBtn.disabled = true;

    inputRow.append(nameInput, createBtn);

    const swatchGrid = document.createElement('div');
    swatchGrid.className = 'tag-swatch-grid';
    swatchGrid.setAttribute('role', 'radiogroup');
    swatchGrid.setAttribute('aria-label', 'Tag color');

    const symbolGrid = document.createElement('div');
    symbolGrid.className = 'tag-symbol-grid';
    symbolGrid.setAttribute('role', 'radiogroup');
    symbolGrid.setAttribute('aria-label', 'Tag symbol');

    const errorEl = document.createElement('div');
    errorEl.className = 'tag-popover__error';
    errorEl.hidden = true;

    creator.append(creatorLabel, inputRow, swatchGrid, symbolGrid, errorEl);
    body.appendChild(creator);
    popover.appendChild(body);
    document.body.appendChild(popover);

    let allTags = [];
    let selectedIds = new Set(
      Array.isArray(book.tags) ? book.tags.map((t) => t.id) : []
    );
    let draftColor = 'cobalt';
    let draftSymbol = 'star';

    function updatePreview() {
      previewWrap.innerHTML = '';
      const draftName = nameInput.value.trim() || 'Preview';
      previewWrap.appendChild(
        renderBadge({ name: draftName, color: draftColor, icon: draftSymbol }, { compact: true })
      );
      createBtn.disabled = nameInput.value.trim().length === 0;
    }

    function renderSwatches() {
      swatchGrid.innerHTML = '';
      for (const c of COLORS) {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = `tag-swatch-btn${draftColor === c.id ? ' is-selected' : ''}`;
        btn.title = c.label;
        btn.setAttribute('aria-label', c.label);
        btn.setAttribute('aria-checked', String(draftColor === c.id));
        btn.setAttribute('role', 'radio');

        const dot = document.createElement('span');
        dot.className = 'tag-swatch-btn__dot';
        dot.style.background = c.swatch;
        btn.appendChild(dot);

        btn.addEventListener('click', () => {
          draftColor = c.id;
          renderSwatches();
          updatePreview();
        });
        swatchGrid.appendChild(btn);
      }
    }

    function renderSymbols() {
      symbolGrid.innerHTML = '';
      for (const sym of SYMBOLS) {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = `tag-symbol-btn${draftSymbol === sym ? ' is-selected' : ''}`;
        btn.title = sym;
        btn.setAttribute('aria-label', sym);
        btn.setAttribute('aria-checked', String(draftSymbol === sym));
        btn.setAttribute('role', 'radio');
        btn.appendChild(renderSymbolIcon(sym, 14, ''));

        btn.addEventListener('click', () => {
          draftSymbol = sym;
          renderSymbols();
          updatePreview();
        });
        symbolGrid.appendChild(btn);
      }
    }

    function getAssignedTags() {
      return allTags.filter((t) => selectedIds.has(t.id));
    }

    async function persistSelection() {
      const nextIds = Array.from(selectedIds);
      if (tagsApi && typeof tagsApi.setForBook === 'function') {
        const res = await tagsApi.setForBook(book.id, nextIds);
        const updated = Array.isArray(res) ? res : getAssignedTags();
        book.tags = updated;
        if (typeof onUpdated === 'function') onUpdated(updated);
      } else {
        const updated = getAssignedTags();
        book.tags = updated;
        if (typeof onUpdated === 'function') onUpdated(updated);
      }
    }

    function renderTagList() {
      listEl.innerHTML = '';
      if (!allTags.length) {
        const empty = document.createElement('div');
        empty.className = 'tag-popover__empty';
        empty.textContent = 'No tags yet. Create your first color-coded tag below.';
        listEl.appendChild(empty);
        return;
      }

      for (const tag of allTags) {
        const isActive = selectedIds.has(tag.id);
        const row = document.createElement('button');
        row.type = 'button';
        row.className = `tag-popover__row${isActive ? ' is-active' : ''}`;
        row.setAttribute('aria-pressed', String(isActive));

        const left = document.createElement('div');
        left.className = 'tag-popover__row-left';

        const check = document.createElement('span');
        check.className = 'tag-popover__check';
        check.appendChild(renderSymbolIcon('check', 11, ''));

        left.append(check, renderBadge(tag, { compact: false }));
        row.appendChild(left);

        if (typeof tag.bookCount === 'number') {
          const count = document.createElement('span');
          count.className = 'tag-popover__count';
          count.textContent = String(tag.bookCount);
          row.appendChild(count);
        }

        row.addEventListener('click', async () => {
          errorEl.hidden = true;
          const prev = new Set(selectedIds);
          if (selectedIds.has(tag.id)) selectedIds.delete(tag.id);
          else selectedIds.add(tag.id);
          renderTagList();
          try {
            await persistSelection();
          } catch (err) {
            selectedIds = prev;
            renderTagList();
            errorEl.textContent = err?.message || 'Could not update tags.';
            errorEl.hidden = false;
          }
        });

        listEl.appendChild(row);
      }
    }

    async function handleCreate() {
      const name = nameInput.value.trim();
      if (!name) return;
      errorEl.hidden = true;
      createBtn.disabled = true;

      try {
        if (!tagsApi || typeof tagsApi.create !== 'function') {
          throw new Error('Tags API is unavailable.');
        }
        const created = await tagsApi.create({
          name,
          color: draftColor,
          icon: draftSymbol
        });
        if (!created || created.id == null) {
          throw new Error('Tag creation failed.');
        }

        const existingIdx = allTags.findIndex((t) => t.id === created.id);
        if (existingIdx >= 0) allTags[existingIdx] = created;
        else allTags.push(created);

        selectedIds.add(created.id);
        nameInput.value = '';
        updatePreview();
        renderTagList();
        await persistSelection();
      } catch (err) {
        errorEl.textContent = err?.message || 'Could not create tag.';
        errorEl.hidden = false;
        createBtn.disabled = nameInput.value.trim().length === 0;
      }
    }

    nameInput.addEventListener('input', updatePreview);
    nameInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        handleCreate();
      }
    });
    createBtn.addEventListener('click', handleCreate);

    renderSwatches();
    renderSymbols();
    updatePreview();
    renderTagList();
    positionPopover(popover, anchorEl);

    // Outside click & Escape handling
    const onDocPointerDown = (e) => {
      if (popover.contains(e.target)) return;
      if (anchorEl && anchorEl.contains && anchorEl.contains(e.target)) return;
      closeActivePicker();
    };
    const onDocKeyDown = (e) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        closeActivePicker();
      }
    };
    const onResize = () => positionPopover(popover, anchorEl);

    setTimeout(() => {
      if (!popover.isConnected) return;
      document.addEventListener('pointerdown', onDocPointerDown, true);
      document.addEventListener('keydown', onDocKeyDown, true);
      window.addEventListener('resize', onResize);
    }, 0);

    activeCleanup = () => {
      document.removeEventListener('pointerdown', onDocPointerDown, true);
      document.removeEventListener('keydown', onDocKeyDown, true);
      window.removeEventListener('resize', onResize);
      popover.remove();
    };

    // Load tags from backend
    if (tagsApi) {
      try {
        const [listed, bookTags] = await Promise.all([
          typeof tagsApi.list === 'function' ? tagsApi.list() : Promise.resolve([]),
          typeof tagsApi.forBook === 'function' ? tagsApi.forBook(book.id) : Promise.resolve(book.tags || [])
        ]);
        if (!popover.isConnected) return popover;
        allTags = Array.isArray(listed) ? listed : [];
        const assigned = Array.isArray(bookTags) ? bookTags : [];
        selectedIds = new Set(assigned.map((t) => t.id));
        renderTagList();
        positionPopover(popover, anchorEl);
      } catch (err) {
        if (popover.isConnected) {
          errorEl.textContent = err?.message || 'Failed to load tags.';
          errorEl.hidden = false;
        }
      }
    }

    return popover;
  }

  window.TagPicker = {
    COLORS,
    SYMBOLS,
    renderBadge,
    renderBookTags,
    openPicker,
    closePicker: closeActivePicker
  };
})();
