/* ============================================================================
   Settings: the shell.

   A three-column surface — navigation, panel, optional preview — over the
   settings service. This file owns layout and interaction, never values: every
   read goes through `SettingsCore.get`, every write through `SettingsCore.set`,
   so the same write path validates, records history and broadcasts to the other
   windows.

   Notable decisions:

     - Search is a palette over the whole registry rather than a filter on the
       current panel. A settings search that can only find what is already open
       is a scrollbar.
     - A result navigates to the exact row and focuses it. "Found it" and "here
       it is" are the same gesture.
     - Pinning, ordering and hiding live in the service's customisation record,
       not in this file, so they survive a reinstall of the window.
     - The preview column exists only for categories that have something real to
       preview, and collapses at narrow widths before the panel does.
     - Nothing says "Saved" until the service has answered.
   ========================================================================== */

(() => {
  const { h, controlFor, formatNumber } = window.SettingsControls;

  const COLLAPSIBLE_GROUPS = new Set([
    'Credentials', 'Other providers', 'Schedule', 'Presets', 'Rendering', 'Eviction',
    'Integrity', 'Streaming', 'Caches', 'Logs', 'Security', 'Devices', 'Contact',
    'Diagnostics', 'Saving', 'Advanced'
  ]);

  const PREVIEWS = {
    appearance: 'theme',
    accessibility: 'theme',
    reader: 'page',
    pageturn: 'flip',
    journal: 'ink',
    handwriting: 'ink'
  };

  const state = {
    core: null,
    descriptors: new Map(),
    categories: [],
    customisation: { pinned: [], sidebarOrder: [], hiddenCategories: [], recent: [] },
    active: 'general',
    query: '',
    results: [],
    resultIndex: 0,
    recentSearches: [],
    save: { state: 'idle', message: '', at: null },
    collapsed: new Set(),
    dragId: null,
    previewCategory: null,
    open: false
  };

  let root = null;
  let els = {};
  let pendingSaves = 0;
  let saveTimer = null;
  let searchTimer = null;
  let previewCleanup = null;

  // ------------------------------------------------------------------ helpers

  const lower = (value) => String(value == null ? '' : value).toLowerCase();

  function descriptorOf(id) {
    return state.descriptors.get(id) || null;
  }

  function categoryOf(id) {
    return state.categories.find((entry) => entry.id === id) || { id, name: id, description: '' };
  }

  function valueOf(id) {
    const core = state.core;
    if (!core) return descriptorOf(id) ? descriptorOf(id).default : undefined;
    const value = core.get(id);
    const descriptor = descriptorOf(id);
    return value === undefined && descriptor ? descriptor.default : value;
  }

  function isDefault(id) {
    const descriptor = descriptorOf(id);
    if (!descriptor) return true;
    const value = valueOf(id);
    if (value === undefined) return true;
    if (value && typeof value === 'object') return JSON.stringify(value) === JSON.stringify(descriptor.default);
    return value === descriptor.default;
  }

  /** Values in the app's own formatting, for history and status lines. */
  function displayValue(descriptor, value) {
    if (!descriptor) return String(value);
    if (descriptor.type === 'enum') {
      const option = (descriptor.options || []).find((entry) => entry.value === value);
      return option ? (option.label || String(option.value)) : String(value);
    }
    if (descriptor.type === 'boolean') return value ? 'On' : 'Off';
    if (descriptor.type === 'number') return formatNumber(value, descriptor);
    if (descriptor.type === 'array') return (value || []).join(', ') || 'None';
    if (descriptor.type === 'object') return `${Object.keys(value || {}).length} entries`;
    const text = value == null ? '' : String(value);
    return text.length > 42 ? `${text.slice(0, 42)}…` : (text || 'Empty');
  }

  function setSave(status, message) {
    state.save = { state: status, message: message || '', at: Date.now() };
    if (!els.saveStatus) return;
    els.saveStatus.dataset.state = status;
    els.saveDot.dataset.state = status;
    els.saveStatus.textContent = status === 'saving'
      ? 'Saving…'
      : status === 'saved'
        ? 'Saved'
        : status === 'error'
          ? (message || 'Not saved')
          : 'All changes saved';
  }

  /**
   * Persist one value. The control has already changed visually; if the service
   * refuses, the row is re-read from the service (which still holds the old
   * value) and the reason is shown. There is no path where the UI claims a value
   * the store does not have.
   */
  async function commit(id, value, { silent = false } = {}) {
    const core = state.core;
    if (!core) return { ok: false, message: 'Settings are unavailable in this window.' };
    pendingSaves += 1;
    setSave('saving');
    let result;
    try {
      result = await core.set(id, value);
    } catch (err) {
      result = { ok: false, message: err.message };
    }
    pendingSaves = Math.max(0, pendingSaves - 1);
    if (result && result.ok === false) {
      setSave('error', result.message || 'The value was refused.');
      refreshRow(id);
      if (!silent && window.FB && window.FB.toast) window.FB.toast(result.message || 'That setting could not be saved.', { kind: 'error' });
      return result;
    }
    clearTimeout(saveTimer);
    saveTimer = setTimeout(() => {
      if (pendingSaves === 0) setSave('saved');
    }, 420);
    if (result && result.changed === false) setSave('saved');
    refreshRow(id);
    applyRuntimeEffect(id, value);
    return result || { ok: true };
  }

  // ------------------------------------------------------- runtime consumers

  /**
   * Push a change into the running app. The consumers module owns the mapping;
   * this exists so a value changed in settings is visible immediately in the
   * window behind it, not only after a relaunch.
   */
  function applyRuntimeEffect(id, value) {
    const consumers = window.SettingsConsumers;
    if (!consumers) return;
    try {
      consumers.apply(id, value);
    } catch (err) {
      console.error('[settings] consumer failed for', id, err);
    }
  }

  function applyAllConsumers() {
    const consumers = window.SettingsConsumers;
    if (!consumers) return;
    try {
      consumers.applyAll();
    } catch (err) {
      console.error('[settings] consumers failed to start', err);
    }
  }

  // ------------------------------------------------------------------- layout

  function buildSkeleton() {
    root = document.getElementById('settingsWindow');
    if (!root) return false;
    root.innerHTML = '';
    root.classList.add('settings-window');
    root.setAttribute('role', 'dialog');
    root.setAttribute('aria-modal', 'true');
    root.setAttribute('aria-label', 'Settings');

    els.side = h('aside', { class: 'sw-side' });
    els.sideTop = h('div', { class: 'sw-side__top' });
    els.searchBtn = h('button', { class: 'sw-searchbtn', type: 'button', 'aria-label': 'Search settings' }, [
      h('span', { html: glyph('search') }),
      h('span', { text: 'Search settings' }),
      h('kbd', { text: '⌘F' })
    ]);
    els.searchBtn.addEventListener('click', () => openSearch());
    els.sideTop.append(els.searchBtn);
    els.side.append(els.sideTop);

    els.profileBox = h('div', { class: 'sw-profile' });
    els.side.append(els.profileBox);

    els.nav = h('nav', { class: 'sw-side__nav', 'aria-label': 'Settings categories' });
    els.side.append(els.nav);

    els.main = h('section', { class: 'sw-main' });
    els.head = h('header', { class: 'sw-head' });
    els.headRow = h('div', { class: 'sw-head__row' });
    els.headText = h('div', { class: 'sw-head__text' });
    els.headTitle = h('h1', { class: 'sw-head__title', text: 'General', tabindex: '-1' });
    els.headBlurb = h('p', { class: 'sw-head__blurb', text: '' });
    els.headText.append(els.headTitle, els.headBlurb);
    els.headActions = h('div', { class: 'sw-head__actions' });
    els.headRow.append(els.headText, els.headActions);
    els.head.append(els.headRow);
    els.body = h('div', { class: 'sw-body', role: 'region', 'aria-label': 'Settings' });
    els.bodyInner = h('div', { class: 'sw-body__inner' });
    els.body.append(els.bodyInner);
    els.main.append(els.head, els.body);

    els.preview = h('aside', { class: 'sw-preview', 'aria-label': 'Preview', hidden: true });
    els.previewHead = h('div', { class: 'sw-preview__head' }, [h('span', { text: 'Preview' })]);
    els.previewBody = h('div', { class: 'sw-preview__body' });
    els.preview.append(els.previewHead, els.previewBody);

    els.foot = h('footer', { class: 'sw-foot' });
    els.saveDot = h('span', { class: 'sw-dot', dataset: { state: 'idle' } });
    els.saveStatus = h('span', { class: 'sw-foot__status', dataset: { state: 'idle' }, text: 'All changes saved' });
    els.saveWrap = h('div', { class: 'sw-foot__save' }, [els.saveDot, els.saveStatus]);
    els.undoBtn = h('button', { class: 'sw-btn sw-btn--quiet', type: 'button', text: 'Undo last change' });
    els.undoBtn.addEventListener('click', () => void undoLast());
    els.historyBtn = h('button', { class: 'sw-btn sw-btn--quiet', type: 'button', text: 'History' });
    els.historyBtn.addEventListener('click', () => openPanel('history'));
    els.foot.append(els.saveWrap, h('span', { class: 'sw-foot__spacer' }), els.undoBtn, els.historyBtn);

    els.shell = h('div', { class: 'sw' }, [els.side, els.main, els.preview, els.foot]);
    root.append(els.shell);

    els.search = buildSearchOverlay();
    root.append(els.search.el);

    // Keyboard: the palette, escape, and the pane-level navigation.
    root.addEventListener('keydown', onKeydown);
    return true;
  }

  function glyph(name) {
    // Icons.icon() returns an SVG *element*; every call site here sets markup,
    // so the element has to be serialised rather than coerced to a string.
    if (!window.Icons || !window.Icons.icon) return '';
    const el = window.Icons.icon(name);
    return el && el.outerHTML ? el.outerHTML : '';
  }

  // ------------------------------------------------------------------ sidebar

  function renderSidebar() {
    if (!els.nav) return;
    els.nav.innerHTML = '';

    const pinned = (state.customisation.pinned || []).map(descriptorOf).filter(Boolean).slice(0, 8);
    if (pinned.length) {
      els.nav.append(h('div', { class: 'sw-side__group-title', text: 'Pinned' }));
      for (const descriptor of pinned) {
        const button = navButton({
          id: descriptor.id,
          label: descriptor.name,
          icon: 'star',
          active: state.active === descriptor.category && state.focusId === descriptor.id,
          onClick: () => navigate(descriptor.category, { focus: descriptor.id })
        });
        els.nav.append(button);
      }
    }

    const hidden = new Set(state.customisation.hiddenCategories || []);
    const order = state.customisation.sidebarOrder || [];
    const byId = new Map(state.categories.map((entry) => [entry.id, entry]));
    const ordered = [];
    for (const id of order) {
      const entry = byId.get(id);
      if (entry) { ordered.push(entry); byId.delete(id); }
    }
    for (const entry of byId.values()) ordered.push(entry);

    els.nav.append(h('div', { class: 'sw-side__group-title', text: 'Categories' }));
    for (const category of ordered) {
      if (hidden.has(category.id)) continue;
      const button = navButton({
        id: category.id,
        label: category.name,
        icon: category.icon || 'circle',
        count: category.count,
        active: state.active === category.id,
        draggable: true,
        onClick: () => navigate(category.id)
      });
      button.addEventListener('contextmenu', (event) => {
        event.preventDefault();
        openCategoryMenu(event, category);
      });
      button.addEventListener('dragstart', (event) => {
        state.dragId = category.id;
        button.classList.add('is-dragging');
        event.dataTransfer.effectAllowed = 'move';
        try { event.dataTransfer.setData('text/plain', category.id); } catch (_) { /* not fatal */ }
      });
      button.addEventListener('dragend', () => {
        state.dragId = null;
        button.classList.remove('is-dragging');
        for (const entry of els.nav.querySelectorAll('.is-dropbefore, .is-dropafter')) {
          entry.classList.remove('is-dropbefore', 'is-dropafter');
        }
      });
      button.addEventListener('dragover', (event) => {
        if (!state.dragId || state.dragId === category.id) return;
        event.preventDefault();
        const rect = button.getBoundingClientRect();
        const after = event.clientY > rect.top + rect.height / 2;
        button.classList.toggle('is-dropafter', after);
        button.classList.toggle('is-dropbefore', !after);
      });
      button.addEventListener('dragleave', () => button.classList.remove('is-dropbefore', 'is-dropafter'));
      button.addEventListener('drop', (event) => {
        event.preventDefault();
        const after = button.classList.contains('is-dropafter');
        button.classList.remove('is-dropbefore', 'is-dropafter');
        if (state.dragId) void moveCategory(state.dragId, category.id, after);
      });
      els.nav.append(button);
    }

    if (hidden.size) {
      const restore = h('button', { class: 'sw-navitem', type: 'button' }, [
        h('span', { class: 'sw-navitem__label', text: `Show ${hidden.size} hidden categor${hidden.size === 1 ? 'y' : 'ies'}` })
      ]);
      restore.addEventListener('click', () => void patchCustomisation({ hiddenCategories: [] }));
      els.nav.append(restore);
    }

    els.nav.append(h('div', { class: 'sw-side__group-title', text: 'Tools' }));
    const tools = [
      { id: 'profiles', label: 'Profiles', icon: 'person_2' },
      { id: 'history', label: 'Change history', icon: 'clock_arrow_circlepath' },
      // "Backup & restore" is a category in its own right; the tool row that
      // used to sit here duplicated it and made the sidebar list the same
      // destination twice. The category carries the file actions instead.
      { id: 'legacy', label: 'Older panels', icon: 'ellipsis_circle' }
    ];
    for (const tool of tools) {
      els.nav.append(navButton({
        id: tool.id,
        label: tool.label,
        icon: tool.icon,
        active: state.active === `tool:${tool.id}`,
        onClick: () => openPanel(tool.id)
      }));
    }

    renderProfileBox();
  }

  function navButton({ id, label, icon, count, active, draggable, onClick }) {
    const button = h('button', {
      class: `sw-navitem${active ? ' is-active' : ''}`,
      type: 'button',
      draggable: draggable ? 'true' : null,
      dataset: { id },
      'aria-current': active ? 'page' : null
    }, [
      h('span', { class: 'sw-navitem__icon', html: glyph(icon) }),
      h('span', { class: 'sw-navitem__label', text: label }),
      count ? h('span', { class: 'sw-navitem__count', text: String(count) }) : null
    ]);
    button.addEventListener('click', onClick);
    return button;
  }

  function renderProfileBox() {
    if (!els.profileBox) return;
    els.profileBox.innerHTML = '';
    const label = h('div', { class: 'sw-profile__name', text: 'Profile' });
    const hint = h('div', { class: 'sw-profile__hint', text: 'Loading…' });
    const text = h('div', { style: 'flex:1;min-width:0' }, [label, hint]);
    const select = h('select', { 'aria-label': 'Active profile' });
    select.addEventListener('change', () => void activateProfile(select.value, select));
    els.profileBox.append(text, select);

    const core = state.core;
    if (!core) {
      hint.textContent = 'Unavailable';
      return;
    }
    core.profiles().then((response) => {
      const profiles = (response && response.profiles) || [];
      const active = (response && response.activeId) || (core.activeProfile || 'reading');
      select.innerHTML = '';
      for (const profile of profiles) {
        select.append(h('option', { value: profile.id, text: profile.name }));
      }
      select.value = active;
      const chosen = profiles.find((profile) => profile.id === active);
      hint.textContent = chosen && chosen.description ? chosen.description.slice(0, 46) : 'No profile applied';
    }).catch(() => { hint.textContent = 'Unavailable'; });
  }

  function openCategoryMenu(event, category) {
    closeMenus();
    const menu = h('div', { class: 'sw-menu', role: 'menu' });
    const item = (label, fn) => {
      const button = h('button', { class: 'sw-menu__item', type: 'button', role: 'menuitem', text: label });
      button.addEventListener('click', () => { closeMenus(); fn(); });
      return button;
    };
    menu.append(item(`Hide ${category.name}`, () => void patchCustomisation({
      hiddenCategories: [...(state.customisation.hiddenCategories || []), category.id]
    })));
    menu.append(item('Move up', () => void moveCategory(category.id, null, false)));
    menu.append(item('Move down', () => void moveCategory(category.id, null, true)));
    menu.append(item('Reset this category', () => void resetCategory(category.id)));
    menu.style.left = `${event.clientX}px`;
    menu.style.top = `${event.clientY}px`;
    document.body.append(menu);
    els.openMenu = menu;
    setTimeout(() => {
      document.addEventListener('mousedown', onDocMouseDown, { once: true });
    }, 0);
  }

  function onDocMouseDown(event) {
    if (els.openMenu && !els.openMenu.contains(event.target)) closeMenus();
  }

  function closeMenus() {
    if (els.openMenu) {
      els.openMenu.remove();
      els.openMenu = null;
    }
  }

  async function moveCategory(id, targetId, after) {
    const hidden = new Set(state.customisation.hiddenCategories || []);
    const current = (state.customisation.sidebarOrder || []).length
      ? state.customisation.sidebarOrder.slice()
      : state.categories.map((entry) => entry.id);
    for (const category of state.categories) if (!current.includes(category.id)) current.push(category.id);

    const from = current.indexOf(id);
    if (from === -1) return;
    current.splice(from, 1);

    if (targetId) {
      const at = current.indexOf(targetId);
      current.splice(at === -1 ? current.length : (after ? at + 1 : at), 0, id);
    } else if (after) {
      const swapped = current.indexOf(id);
      if (swapped === -1) return;
      const next = swapped + 1 < current.length ? swapped + 1 : swapped;
      current.splice(swapped, 1);
      current.splice(next, 0, id);
    } else {
      const swapped = current.indexOf(id);
      if (swapped === -1) return;
      const next = swapped > 0 ? swapped - 1 : 0;
      current.splice(swapped, 1);
      current.splice(next, 0, id);
    }

    void hidden;
    await patchCustomisation({ sidebarOrder: current });
    renderSidebar();
  }

  async function patchCustomisation(patch) {
    const core = state.core;
    if (!core) return;
    const response = await core.patchCustomisation(patch);
    if (response && response.customisation) {
      state.customisation = response.customisation;
      renderSidebar();
    }
  }

  // --------------------------------------------------------------------- main

  function renderCategory(categoryId, { focusId = null } = {}) {
    const category = categoryOf(categoryId);
    state.active = categoryId;
    state.focusId = focusId || null;

    els.headTitle.textContent = category.name;
    els.headBlurb.textContent = category.description || '';
    els.headActions.innerHTML = '';
    els.headActions.append(
      h('button', {
        class: 'sw-btn',
        type: 'button',
        title: 'Add a pin for this category’s settings',
        text: 'Pin group',
        onclick: () => void pinCategory(categoryId)
      }),
      h('button', {
        class: 'sw-btn',
        type: 'button',
        text: 'Reset category',
        onclick: () => void resetCategory(categoryId)
      })
    );

    const descriptors = [...state.descriptors.values()].filter((descriptor) => descriptor.category === categoryId);
    els.bodyInner.innerHTML = '';
    els.rowIndex = new Map();
    if (!descriptors.length) {
      els.bodyInner.append(emptyState('Nothing to set here yet', 'This category has no settings registered in this build.'));
    } else {
      const groups = new Map();
      for (const descriptor of descriptors) {
        const key = descriptor.group || 'General';
        if (!groups.has(key)) groups.set(key, []);
        groups.get(key).push(descriptor);
      }
      for (const [groupName, entries] of groups) {
        els.bodyInner.append(renderGroup(groupName, entries));
      }
    }

    // Some categories carry more than rows: the diagnostics dashboard, the
    // shortcut reference, the About card, backup actions and the cloud
    // connection state. They are panels in their own right, mounted below the
    // settings so the rows stay the source of truth for values.
    if (window.SettingsPanels && window.SettingsPanels.categoryExtra) {
      try {
        window.SettingsPanels.categoryExtra(categoryId, els.bodyInner, ctx());
      } catch (err) {
        console.error('[settings] category panel failed', categoryId, err);
      }
    }

    renderSidebar();
    renderPreview(categoryId);
    if (focusId) focusRow(focusId);

    if (state.core && state.core.visited) void state.core.visited(categoryId);
  }

  function ctx() {
    return {
      core: state.core,
      descriptors: state.descriptors,
      categories: state.categories,
      customisation: state.customisation,
      navigate,
      commit,
      displayValue,
      descriptorOf,
      valueOf,
      setSave,
      applyAllConsumers,
      onCustomisation: (customisation) => { state.customisation = customisation; renderSidebar(); },
      refreshSidebar: renderSidebar
    };
  }

  function renderGroup(name, entries) {
    const section = h('section', { class: 'sw-group' });
    const collapsible = COLLAPSIBLE_GROUPS.has(name);
    const open = collapsible ? state.collapsed.has(`${state.active}:${name}`) === false && state.collapsed.has(`${state.active}:${name}`) : true;

    const rows = entries.map((descriptor) => renderRow(descriptor));
    els.rowIndex = els.rowIndex || new Map();
    for (const entry of rows) els.rowIndex.set(entry.id, entry);

    // Settings this build cannot offer are kept, but folded away: a reader who
    // wants to know why a switch is missing gets the reason, and a reader who is
    // setting up the app is not made to scroll past forty dead rows.
    const available = rows.filter((entry) => !entry.descriptor.unavailable);
    const withheld = rows.filter((entry) => entry.descriptor.unavailable);
    let withheldBox = null;
    if (withheld.length) {
      const key = `${state.active}:${name}:withheld`;
      const isOpen = state.collapsed.has(key) ? state.collapsed.get(key) : false;
      const head = h('button', { class: 'sw-collapse__head', type: 'button', 'aria-expanded': String(isOpen) }, [
        h('span', { class: 'sw-collapse__chevron', html: glyph('chevron_right') }),
        h('span', { text: 'Not available in this build' }),
        h('span', { class: 'sw-collapse__hint', text: `${withheld.length} setting${withheld.length === 1 ? '' : 's'}` })
      ]);
      const body = h('div', { class: 'sw-collapse__body' }, withheld.map((entry) => entry.el));
      withheldBox = h('div', { class: 'sw-collapse', dataset: { open: String(isOpen) } }, [head, body]);
      head.addEventListener('click', () => {
        const next = withheldBox.dataset.open !== 'true';
        withheldBox.dataset.open = String(next);
        head.setAttribute('aria-expanded', String(next));
        if (next) state.collapsed.delete(key);
        else state.collapsed.add(key);
      });
    }

    if (!collapsible) {
      const card = h('div', { class: 'sw-card' }, available.map((entry) => entry.el));
      section.append(h('div', { class: 'sw-group__title', text: name }));
      if (available.length) section.append(card);
      if (withheldBox) section.append(withheldBox);
      return section;
    }

    const key = `${state.active}:${name}`;
    const isOpen = state.collapsed.has(key) ? state.collapsed.get(key) : (name === 'Advanced' ? false : false);
    const box = h('div', { class: 'sw-collapse', dataset: { open: String(!!isOpen) } });
    const head = h('button', { class: 'sw-collapse__head', type: 'button', 'aria-expanded': String(!!isOpen) }, [
      h('span', { class: 'sw-collapse__chevron', html: glyph('chevron_right') }),
      h('span', { text: name }),
      h('span', { class: 'sw-collapse__hint', text: `${entries.length} setting${entries.length === 1 ? '' : 's'}` })
    ]);
    const body = h('div', { class: 'sw-collapse__body' }, available.map((entry) => entry.el));
    head.addEventListener('click', () => {
      const next = box.dataset.open !== 'true';
      box.dataset.open = String(next);
      head.setAttribute('aria-expanded', String(next));
      if (next) state.collapsed.delete(key);
      else state.collapsed.add(key);
    });
    box.append(head, body);
    section.append(box);
    if (withheldBox) section.append(withheldBox);
    return section;
  }

  /** One row: label, explanation, control, default hint, reset, pin. */
  function renderRow(descriptor) {
    const id = descriptor.id;
    const value = valueOf(id);
    const unavailable = !!descriptor.unavailable;

    const label = h('div', { class: 'sw-row__label', tabindex: '-1', text: descriptor.name });
    const help = h('div', { class: 'sw-row__help', text: descriptor.description });
    const text = h('div', { class: 'sw-row__text' }, [label, help]);
    if (unavailable) {
      text.append(h('div', { class: 'sw-row__why', text: descriptor.unavailable.reason }));
    } else if (!isDefault(id)) {
      text.append(h('div', { class: 'sw-row__default', text: `Default: ${displayValue(descriptor, descriptor.default)}` }));
    }

    const control = controlFor(descriptor, value, {
      disabled: unavailable,
      onCommit: (next) => void commit(id, next),
      onPreview: (next) => previewValue(descriptor, next)
    });

    const pin = h('button', {
      class: 'sw-reset',
      type: 'button',
      title: (state.customisation.pinned || []).includes(id) ? 'Unpin' : 'Pin this setting',
      'aria-label': (state.customisation.pinned || []).includes(id) ? 'Unpin this setting' : 'Pin this setting',
      html: glyph('star')
    });
    pin.addEventListener('click', () => void togglePin(id));

    const reset = h('button', {
      class: 'sw-reset',
      type: 'button',
      title: `Reset to default (${displayValue(descriptor, descriptor.default)})`,
      'aria-label': `Reset ${descriptor.name} to its default`,
      html: glyph('arrow_counterclockwise')
    });
    reset.addEventListener('click', () => void resetOne(descriptor));

    const row = h('div', {
      class: `sw-row${unavailable ? ' is-unavailable' : ''}`,
      dataset: { setting: id }
    }, [text, h('div', { class: 'sw-row__control' }, [control.el, pin, reset])]);

    const entry = {
      id,
      descriptor,
      el: row,
      control,
      refresh() {
        const next = valueOf(id);
        control.set(next);
        const defaults = row.querySelector('.sw-row__default');
        if (isDefault(id)) {
          if (defaults) defaults.remove();
        } else if (!defaults) {
          text.append(h('div', { class: 'sw-row__default', text: `Default: ${displayValue(descriptor, descriptor.default)}` }));
        } else {
          defaults.textContent = `Default: ${displayValue(descriptor, descriptor.default)}`;
        }
        const pinned = (state.customisation.pinned || []).includes(id);
        pin.title = pinned ? 'Unpin' : 'Pin this setting';
        pin.setAttribute('aria-label', pin.title);
      },
      focus() {
        row.classList.add('is-focus');
        label.focus({ preventScroll: false });
        setTimeout(() => row.classList.remove('is-focus'), 1600);
      }
    };
    return entry;
  }

  function refreshRow(id) {
    const entry = els.rowIndex && els.rowIndex.get(id);
    if (entry) entry.refresh();
  }

  function focusRow(id) {
    const entry = els.rowIndex && els.rowIndex.get(id);
    if (!entry) return;
    // The group may be collapsed; open the one that holds the row.
    const collapse = entry.el.closest('.sw-collapse');
    if (collapse && collapse.dataset.open !== 'true') {
      collapse.dataset.open = 'true';
      const head = collapse.querySelector('.sw-collapse__head');
      if (head) head.setAttribute('aria-expanded', 'true');
    }
    requestAnimationFrame(() => {
      entry.el.scrollIntoView({ block: 'center', behavior: 'smooth' });
      entry.focus();
    });
  }

  async function togglePin(id) {
    const pinned = (state.customisation.pinned || []).slice();
    const at = pinned.indexOf(id);
    if (at === -1) pinned.unshift(id);
    else pinned.splice(at, 1);
    await patchCustomisation({ pinned });
    refreshRow(id);
    renderSidebar();
  }

  async function pinCategory(categoryId) {
    const ids = [...state.descriptors.values()]
      .filter((descriptor) => descriptor.category === categoryId && !descriptor.unavailable)
      .slice(0, 4)
      .map((descriptor) => descriptor.id);
    if (!ids.length) return;
    const pinned = [...new Set([...ids, ...(state.customisation.pinned || [])])].slice(0, 8);
    await patchCustomisation({ pinned });
    renderSidebar();
  }

  async function resetOne(descriptor) {
    const result = await state.core.reset(descriptor.id);
    if (result && result.ok === false) {
      setSave('error', result.message);
      return;
    }
    refreshRow(descriptor.id);
    applyRuntimeEffect(descriptor.id, valueOf(descriptor.id));
    setSave('saved');
  }

  async function resetCategory(categoryId) {
    const category = categoryOf(categoryId);
    const confirmed = await window.SettingsPanels.confirm({
      title: `Reset ${category.name}?`,
      body: 'Every setting in this category goes back to its default. You can undo this.',
      confirm: 'Reset category'
    });
    if (!confirmed) return;
    const result = await state.core.resetCategory(categoryId);
    if (result && result.ok === false) {
      setSave('error', 'That category could not be reset.');
      return;
    }
    renderCategory(categoryId);
    applyAllConsumers();
    setSave('saved');
    if (window.FB && window.FB.toast) window.FB.toast(`${category.name} reset to defaults.`);
  }

  async function undoLast() {
    const result = await state.core.undo(1);
    if (!result || result.ok === false) {
      setSave('error', (result && result.message) || 'Nothing to undo.');
      return;
    }
    renderCategory(state.active === 'tool:history' ? 'general' : state.active);
    applyAllConsumers();
    setSave('saved');
  }

  // ------------------------------------------------------------------ preview

  function renderPreview(categoryId) {
    const kind = PREVIEWS[categoryId] || null;
    if (previewCleanup) { previewCleanup(); previewCleanup = null; }
    els.previewBody.innerHTML = '';
    if (!kind) {
      els.preview.hidden = true;
      els.shell.classList.remove('has-preview');
      state.previewCategory = null;
      return;
    }
    els.preview.hidden = false;
    els.shell.classList.add('has-preview');
    state.previewCategory = categoryId;
    const built = window.SettingsPanels.preview(kind, els.previewBody);
    if (built && typeof built.destroy === 'function') previewCleanup = built.destroy;
  }

  function previewValue(descriptor, value) {
    if (!state.previewCategory) return;
    const panels = window.SettingsPanels;
    if (panels && panels.previewValue) panels.previewValue(descriptor, value);
  }

  // ------------------------------------------------------------------- search

  function buildSearchOverlay() {
    const el = h('div', { class: 'sw-search', role: 'dialog', 'aria-modal': 'true', 'aria-label': 'Search settings', hidden: true });
    const panel = h('div', { class: 'sw-search__panel' });
    const field = h('div', { class: 'sw-search__field' });
    const input = h('input', {
      type: 'search',
      placeholder: 'Search every setting',
      'aria-label': 'Search settings',
      autocomplete: 'off',
      spellcheck: 'false'
    });
    const scope = h('span', { class: 'sw-search__scope', text: '' });
    field.append(h('span', { html: glyph('search') }), input, scope);
    const recent = h('div', { class: 'sw-search__recent', hidden: true });
    const results = h('div', { class: 'sw-search__results', role: 'listbox', 'aria-label': 'Search results' });
    panel.append(field, recent, results);
    el.append(panel);

    input.addEventListener('input', () => {
      clearTimeout(searchTimer);
      searchTimer = setTimeout(() => void runSearch(input.value), 90);
    });
    input.addEventListener('keydown', (event) => {
      if (event.key === 'ArrowDown') { event.preventDefault(); moveResult(1); }
      else if (event.key === 'ArrowUp') { event.preventDefault(); moveResult(-1); }
      else if (event.key === 'Enter') { event.preventDefault(); void chooseResult(); }
      else if (event.key === 'Escape') { event.preventDefault(); closeSearch(); }
    });
    el.addEventListener('mousedown', (event) => {
      if (event.target === el) closeSearch();
    });

    return { el, input, results, recent, scope };
  }

  function openSearch(initialQuery) {
    if (!els.search) return;
    state.query = initialQuery || '';
    els.search.el.hidden = false;
    els.search.input.value = state.query;
    renderRecentSearches();
    if (state.query) void runSearch(state.query);
    else {
      els.search.results.innerHTML = '';
      els.search.scope.textContent = `${state.descriptors.size} settings`;
    }
    requestAnimationFrame(() => els.search.input.focus());
  }

  function closeSearch() {
    if (!els.search) return;
    els.search.el.hidden = true;
    state.results = [];
    state.resultIndex = 0;
    if (els.search.input.value.trim()) rememberSearch(els.search.input.value.trim());
    els.headTitle.focus();
  }

  function renderRecentSearches() {
    const box = els.search.recent;
    box.innerHTML = '';
    const recentItems = state.recentSearches.slice(0, 6);
    if (!recentItems.length) { box.hidden = true; return; }
    box.hidden = false;
    box.append(h('span', { text: 'Recent' }));
    for (const entry of recentItems) {
      const chip = h('button', { class: 'sw-chip', type: 'button', text: entry });
      chip.addEventListener('click', () => {
        els.search.input.value = entry;
        els.search.input.focus();
        void runSearch(entry);
      });
      box.append(chip);
    }
    const clear = h('button', { class: 'sw-chip', type: 'button', text: 'Clear' });
    clear.addEventListener('click', () => {
      state.recentSearches = [];
      renderRecentSearches();
    });
    box.append(clear);
  }

  function rememberSearch(query) {
    state.recentSearches = [query, ...state.recentSearches.filter((entry) => entry !== query)].slice(0, 8);
    renderRecentSearches();
  }

  let searchToken = 0;

  async function runSearch(raw) {
    const query = String(raw || '').trim();
    state.query = query;
    if (!query) {
      els.search.results.innerHTML = '';
      els.search.scope.textContent = `${state.descriptors.size} settings`;
      return;
    }
    const token = ++searchToken;
    const response = await state.core.search(query, { limit: 40 });
    if (token !== searchToken) return;
    state.results = (response && response.results) || [];
    state.resultIndex = 0;
    els.search.scope.textContent = `${state.results.length} match${state.results.length === 1 ? '' : 'es'}`;
    renderResults(query);
  }

  function mark(text, query) {
    const terms = lower(query).split(/\s+/).filter(Boolean);
    if (!terms.length) return document.createTextNode(text);
    const fragment = document.createDocumentFragment();
    const haystack = lower(text);
    let cursor = 0;
    const ranges = [];
    for (const term of terms) {
      let at = haystack.indexOf(term, cursor);
      if (at === -1) at = haystack.indexOf(term);
      if (at === -1) continue;
      ranges.push([at, at + term.length]);
      cursor = at + term.length;
    }
    if (!ranges.length) return document.createTextNode(text);
    ranges.sort((a, b) => a[0] - b[0]);
    let position = 0;
    for (const [start, end] of ranges) {
      if (start < position) continue;
      if (start > position) fragment.append(document.createTextNode(text.slice(position, start)));
      const strong = document.createElement('mark');
      strong.textContent = text.slice(start, end);
      fragment.append(strong);
      position = end;
    }
    if (position < text.length) fragment.append(document.createTextNode(text.slice(position)));
    return fragment;
  }

  function renderResults(query) {
    const list = els.search.results;
    list.innerHTML = '';
    if (!state.results.length) {
      const suggestions = ['page turn', 'theme', 'shortcut', 'privacy', 'storage'];
      const box = h('div', { class: 'sw-search__empty' }, [
        h('div', { text: `No setting matches “${query}”.` }),
        h('div', { text: 'Try a shorter phrase, or one of these:' })
      ]);
      const chips = h('div', { class: 'sw-search__sugg' });
      for (const suggestion of suggestions) {
        const chip = h('button', { class: 'sw-chip', type: 'button', text: suggestion });
        chip.addEventListener('click', () => {
          els.search.input.value = suggestion;
          void runSearch(suggestion);
        });
        chips.append(chip);
      }
      box.append(chips);
      list.append(box);
      return;
    }
    state.results.forEach((result, index) => {
      const descriptor = descriptorOf(result.id);
      const row = h('button', {
        class: `sw-result${index === state.resultIndex ? ' is-active' : ''}`,
        type: 'button',
        role: 'option',
        'aria-selected': String(index === state.resultIndex),
        dataset: { index: String(index) }
      }, [
        h('span', { class: 'sw-result__icon', html: glyph(categoryOf(result.category).icon || 'circle') }),
        h('span', { class: 'sw-result__name' }, [mark(result.name, query)]),
        h('span', { class: 'sw-result__path', text: `${result.categoryName || categoryOf(result.category).name} › ${result.group || 'General'}` }),
        h('span', { class: 'sw-result__help', text: result.description || '' }),
        descriptor && descriptor.unavailable ? h('span', { class: 'sw-badge sw-badge--warn sw-result__badge', text: 'Not available' }) : null
      ]);
      row.addEventListener('click', () => void chooseResult(index));
      row.addEventListener('mouseenter', () => setResultIndex(index));
      list.append(row);
    });
  }

  function setResultIndex(index) {
    if (!state.results.length) return;
    state.resultIndex = Math.max(0, Math.min(state.results.length - 1, index));
    const rows = els.search.results.querySelectorAll('.sw-result');
    rows.forEach((row, position) => {
      const active = position === state.resultIndex;
      row.classList.toggle('is-active', active);
      row.setAttribute('aria-selected', String(active));
      if (active && row.scrollIntoView) row.scrollIntoView({ block: 'nearest' });
    });
  }

  function moveResult(delta) {
    setResultIndex(state.resultIndex + delta);
  }

  async function chooseResult(index = state.resultIndex) {
    const result = state.results[index];
    if (!result) return;
    rememberSearch(state.query);
    closeSearch();
    navigate(result.category, { focus: result.id });
  }

  // ------------------------------------------------------------------- panels

  function openPanel(name) {
    if (name === 'legacy') {
      // The Finder, Z-Library, storage and backup panels predate this surface
      // and keep their own behaviour; the settings window hands over rather than
      // reimplementing them.
      window.SettingsPanels.openLegacy();
      return;
    }
    state.active = `tool:${name}`;
    renderSidebar();
    window.SettingsPanels.render(name, {
      host: els.bodyInner,
      headTitle: els.headTitle,
      headBlurb: els.headBlurb,
      headActions: els.headActions,
      core: state.core,
      descriptors: state.descriptors,
      categories: state.categories,
      navigate,
      descriptorOf,
      valueOf,
      displayValue,
      setSave,
      commit,
      applyAllConsumers,
      refresh: () => renderCategory(state.lastCategory || 'general'),
      onCustomisation: (customisation) => {
        state.customisation = customisation;
        renderSidebar();
      }
    });
    els.preview.hidden = true;
    els.shell.classList.remove('has-preview');
  }

  // ------------------------------------------------------------------ actions

  async function activateProfile(id, select) {
    const core = state.core;
    if (!core) return;
    const profiles = await core.profiles();
    const next = ((profiles && profiles.profiles) || []).find((profile) => profile.id === id);
    if (!next) return;
    const currentId = (profiles && profiles.activeId) || core.activeProfile;
    const current = ((profiles && profiles.profiles) || []).find((profile) => profile.id === currentId);
    const changed = [];
    const currentOverrides = (current && current.overrides) || {};
    const nextOverrides = next.overrides || {};
    for (const key of new Set([...Object.keys(currentOverrides), ...Object.keys(nextOverrides)])) {
      const descriptor = descriptorOf(key);
      if (!descriptor) continue;
      const now = valueOf(key);
      const target = nextOverrides[key] !== undefined ? nextOverrides[key] : descriptor.default;
      if (now !== target) changed.push({ id: key, descriptor, from: now, to: target });
    }
    if (changed.length) {
      const list = h('div', { class: 'sw-list' }, changed.slice(0, 12).map((entry) => h('div', { class: 'sw-list__item' }, [
        h('div', { class: 'sw-list__text' }, [
          h('div', { class: 'sw-list__title', text: entry.descriptor.name }),
          h('div', { class: 'sw-list__meta', text: `${displayValue(entry.descriptor, entry.from)} → ${displayValue(entry.descriptor, entry.to)}` })
        ])
      ])));
      const confirmed = await window.SettingsPanels.confirm({
        title: `Switch to ${next.name}?`,
        body: `These settings will change. Anything the profile does not mention stays as it is.`,
        content: list,
        confirm: `Apply ${next.name}`
      });
      if (!confirmed) {
        if (select) select.value = currentId;
        return;
      }
    }
    const result = await core.activateProfile(id);
    if (result && result.ok === false) {
      setSave('error', result.message || 'The profile could not be applied.');
      if (select) select.value = currentId;
      return;
    }
    setSave('saved');
    renderProfileBox();
    applyAllConsumers();
    if (state.active.startsWith('tool:')) openPanel(state.active.slice(5));
    else renderCategory(state.active);
    if (window.FB && window.FB.toast) window.FB.toast(`${next.name} applied.`);
  }

  function onKeydown(event) {
    const meta = event.metaKey || event.ctrlKey;
    if (meta && (event.key === 'f' || event.key === 'F')) {
      event.preventDefault();
      openSearch();
      return;
    }
    if (event.key === 'Escape') {
      if (els.search && !els.search.el.hidden) {
        event.preventDefault();
        closeSearch();
        return;
      }
      if (els.openMenu) {
        closeMenus();
        return;
      }
      event.preventDefault();
      close();
      return;
    }
    if (event.key === '/' && event.target === document.body) {
      event.preventDefault();
      openSearch();
    }
  }

  function emptyState(title, body) {
    return h('div', { class: 'sw-empty' }, [
      h('div', { class: 'sw-empty__title', text: title }),
      h('div', { text: body })
    ]);
  }

  // ------------------------------------------------------------------ lifecycle

  async function mount() {
    state.core = window.SettingsCore || null;
    if (!buildSkeleton()) return false;
    renderSidebar();
    renderCategory('general');
    setSave('idle');
    if (!state.core) {
      setSave('error', 'Settings are unavailable in this window.');
      return true;
    }
    try {
      await state.core.ready();
      const registry = state.core.descriptors();
      state.descriptors = new Map(registry.map((descriptor) => [descriptor.id, descriptor]));
      state.categories = state.core.categories();
      const custom = await state.core.customisation();
      if (custom && custom.customisation) state.customisation = custom.customisation;
      applyAllConsumers();
      renderSidebar();
      renderCategory(state.active === 'general' ? (state.lastCategory || 'general') : state.active);
      setSave('idle');
    } catch (err) {
      setSave('error', err.message || 'The settings service did not answer.');
    }
    return true;
  }

  function open(category, options = {}) {
    if (!root) {
      if (!mount()) return;
    }
    root.hidden = false;
    state.open = true;
    state.lastCategory = category || state.lastCategory || 'general';
    document.documentElement.dataset.settingsOpen = 'on';
    if (root.getAttribute('hidden') != null) root.removeAttribute('hidden');
    const target = category && state.categories.some((entry) => entry.id === category) ? category : state.lastCategory;
    if (state.descriptors.size) renderCategory(target, { focusId: options.focus || null });
    if (options.search) openSearch(options.search);
    if (options.focus) focusRow(options.focus);
    window.dispatchEvent(new CustomEvent('settings:opened'));
  }

  function close() {
    if (!root) return;
    closeSearch();
    closeMenus();
    // A category panel can hold something that must go back where it came from
    // (the Discovery category borrows the older sheet's body). Closing the window
    // is a category change as far as cleanup is concerned.
    if (window.SettingsPanels && window.SettingsPanels.teardown) {
      try { window.SettingsPanels.teardown(); } catch (err) { console.error('[settings] teardown failed', err); }
    }
    root.hidden = true;
    state.open = false;
    delete document.documentElement.dataset.settingsOpen;
    window.dispatchEvent(new CustomEvent('settings:closed'));
    if (window.FB && window.FB.focusContent) window.FB.focusContent();
  }

  function navigate(category, options = {}) {
    state.lastCategory = category;
    if (state.descriptors.size) renderCategory(category, { focusId: options.focus || null });
    if (options.focus) focusRow(options.focus);
  }

  window.SettingsShell = {
    mount,
    open,
    close,
    navigate,
    openSearch,
    closeSearch,
    isOpen: () => !!state.open,
    category: () => state.lastCategory || 'general',
    state,
    _internals: { commit, renderCategory, displayValue, valueOf }
  };
})();
