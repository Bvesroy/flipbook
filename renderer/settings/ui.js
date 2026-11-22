/* ============================================================================
   Flipbook Settings — Native macOS Interface System.

   Apple System Settings visual language + Linear information architecture.
   - Three main areas: Navigation Sidebar, Main Content Panel, Contextual Preview.
   - Controls: switches, sliders with live units, segmented controls, selects,
     color pickers, text/secret fields, advanced disclosures, tooltips.
   - Instant search across all 21 categories with text highlighting and deep link.
   - Profile quick switcher, history drawer, and automatic debounced persistence.
   ========================================================================== */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) {
    root.FlipbookSettings = root.FlipbookSettings || {};
    root.FlipbookSettings.ui = api;
  }
})(typeof window !== 'undefined' ? window : globalThis, function () {
  'use strict';

  function createSettingsUi({
    container,
    store,
    registry,
    profiles,
    history,
    transfer,
    appearance,
    searchIndex,
    previewManager,
    profilesUi,
    historyUi,
    transferUi,
    diagnostics,
    shortcutsManager,
    panelHost,
    toast = () => {}
  } = {}) {
    let activeCategoryId = 'general';
    let searchQuery = '';
    let saveStatusTimer = null;

    // Root layout elements
    let shellEl = null;
    let sidebarEl = null;
    let mainEl = null;
    let previewEl = null;
    let saveStatusEl = null;

    function render(targetContainer) {
      const rootEl = targetContainer || container;
      if (!rootEl) return;

      rootEl.innerHTML = '';
      shellEl = document.createElement('div');
      shellEl.className = 'set-shell';

      // 1. Navigation Sidebar
      sidebarEl = document.createElement('aside');
      sidebarEl.className = 'set-sidebar';
      shellEl.appendChild(sidebarEl);

      // 2. Main Settings Panel
      mainEl = document.createElement('main');
      mainEl.className = 'set-main-panel';
      shellEl.appendChild(mainEl);

      // 3. Contextual Preview Area
      previewEl = document.createElement('section');
      previewEl.className = 'set-preview-container';
      shellEl.appendChild(previewEl);

      // 4. Save Status Floating Pill
      saveStatusEl = document.createElement('div');
      saveStatusEl.className = 'set-save-status';
      saveStatusEl.innerHTML = '<span class="set-save-dot"></span> <span class="set-save-text">All changes saved</span>';
      shellEl.appendChild(saveStatusEl);

      rootEl.appendChild(shellEl);

      // Draw initial state
      drawSidebar();
      selectCategory(activeCategoryId);

      // Listen for persistence status
      if (store && typeof store.onStatus === 'function') {
        store.onStatus(handleStatusChange);
      }
    }

    function handleStatusChange(status) {
      if (!saveStatusEl) return;
      if (status.state === 'saving' || status.state === 'pending') {
        saveStatusEl.className = 'set-save-status is-saving';
        saveStatusEl.querySelector('.set-save-text').textContent = 'Saving changes…';
        saveStatusEl.classList.add('is-visible');
      } else if (status.state === 'saved') {
        saveStatusEl.className = 'set-save-status is-saved';
        saveStatusEl.querySelector('.set-save-text').textContent = 'All changes saved';
        saveStatusEl.classList.add('is-visible');
        clearTimeout(saveStatusTimer);
        saveStatusTimer = setTimeout(() => {
          saveStatusEl.classList.remove('is-visible');
        }, 2200);
      } else if (status.state === 'error') {
        saveStatusEl.className = 'set-save-status is-error';
        saveStatusEl.querySelector('.set-save-text').textContent = status.error || 'Failed to save';
        saveStatusEl.classList.add('is-visible');
      }
    }

    // =========================================================================
    // SIDEBAR
    // =========================================================================
    function drawSidebar() {
      if (!sidebarEl) return;
      const categories = registry ? registry.categories : [];
      const activeProf = (profilesUi && profilesUi.getActiveProfile) ? profilesUi.getActiveProfile() : { name: 'Reading', icon: 'bookopen' };
      const pinned = (store && store.pinnedSettings) ? store.pinnedSettings() : [];

      sidebarEl.innerHTML = `
        <div class="set-sidebar__header">
          <!-- Search Input -->
          <div class="set-search-wrap">
            <span class="set-search-icon" data-icon="compass"></span>
            <input type="search" class="set-search-input" placeholder="Search Settings…" value="${searchQuery}" aria-label="Search Settings">
            <kbd class="set-search-badge">⌘F</kbd>
          </div>

          <!-- Active Profile Selector -->
          <div class="set-profile-bar">
            <button class="set-profile-btn" aria-haspopup="true" title="Switch or manage settings profile">
              <span class="set-prof-dot" data-icon="${activeProf.icon || 'bookopen'}"></span>
              <span class="set-prof-label">${activeProf.name} Mode</span>
              <span class="set-prof-chevron">▾</span>
            </button>
          </div>
        </div>

        <div class="set-sidebar__scroll">
          <!-- Pinned Settings (if any) -->
          ${pinned.length ? `
            <div class="set-side-section">
              <div class="set-side-section__title">Pinned Settings</div>
              <div class="set-pinned-list">
                ${pinned.map(s => `
                  <button class="set-pinned-item" data-sid="${s.id}" data-cid="${s.category}">
                    <span class="set-pinned-title">${s.title}</span>
                    <span class="set-pinned-cat">${(registry.categoryById.get(s.category) || {}).title}</span>
                  </button>
                `).join('')}
              </div>
            </div>
          ` : ''}

          <!-- Categories List -->
          <div class="set-side-section">
            <div class="set-side-section__title">Categories</div>
            <nav class="set-cat-nav" role="tablist">
              ${categories.map(c => `
                <button class="set-cat-btn ${c.id === activeCategoryId ? 'is-active' : ''}" data-cid="${c.id}" role="tab" aria-selected="${c.id === activeCategoryId}">
                  <span class="set-cat-icon" data-icon="${c.icon || 'gear'}"></span>
                  <span class="set-cat-label">${c.title}</span>
                </button>
              `).join('')}
            </nav>
          </div>
        </div>

        <div class="set-sidebar__footer">
          <button class="set-side-action-btn act-open-history" title="View settings history and snapshots">
            <span class="set-side-action-icon" data-icon="refresh"></span> History & Snapshots
          </button>
        </div>
      `;

      injectSvgIcons(sidebarEl);

      // Search events
      const searchInput = sidebarEl.querySelector('.set-search-input');
      searchInput.addEventListener('input', (e) => {
        searchQuery = e.target.value;
        if (searchQuery.trim()) {
          drawSearchResults(searchQuery);
        } else {
          selectCategory(activeCategoryId);
        }
      });

      // Profile button
      sidebarEl.querySelector('.set-profile-btn').addEventListener('click', () => {
        if (profilesUi) {
          profilesUi.showManageProfilesDialog(() => {
            drawSidebar();
            selectCategory(activeCategoryId);
          });
        }
      });

      // Category buttons
      sidebarEl.querySelectorAll('.set-cat-btn').forEach(btn => {
        btn.addEventListener('click', () => {
          searchQuery = '';
          searchInput.value = '';
          selectCategory(btn.dataset.cid);
        });
      });

      // Pinned items
      sidebarEl.querySelectorAll('.set-pinned-item').forEach(btn => {
        btn.addEventListener('click', () => {
          searchQuery = '';
          searchInput.value = '';
          selectCategory(btn.dataset.cid, btn.dataset.sid);
        });
      });

      // History button
      const histBtn = sidebarEl.querySelector('.act-open-history');
      if (histBtn) {
        histBtn.addEventListener('click', () => {
          if (historyUi) historyUi.showHistoryDialog(() => selectCategory(activeCategoryId));
        });
      }
    }

    // =========================================================================
    // SEARCH RESULTS VIEW
    // =========================================================================
    function drawSearchResults(query) {
      if (!mainEl || !searchIndex) return;

      const results = searchIndex.search(query);

      mainEl.innerHTML = `
        <div class="set-search-results">
          <div class="set-search-results__head">
            <h2 class="set-panel-title">Search Results</h2>
            <div class="set-search-results__count">${results.length} result${results.length === 1 ? '' : 's'} for “${query}”</div>
          </div>
          ${results.length ? `
            <div class="set-search-results__list">
              ${results.map(r => `
                <div class="set-search-item" data-cid="${r.categoryId}" data-sid="${r.settingId || ''}">
                  <div class="set-search-item__crumb">${r.breadcrumb.join(' › ')}</div>
                  <div class="set-search-item__title">${r.highlightedTitle || r.title}</div>
                  <div class="set-search-item__desc">${r.highlightedDescription || r.description}</div>
                </div>
              `).join('')}
            </div>
          ` : `
            <div class="set-empty-notice">No settings match “${query}”. Try searching for “theme”, “font”, “zoom”, or “keys”.</div>
          `}
        </div>
      `;

      mainEl.querySelectorAll('.set-search-item').forEach(item => {
        item.addEventListener('click', () => {
          const cid = item.dataset.cid;
          const sid = item.dataset.sid;
          searchQuery = '';
          const sInput = sidebarEl ? sidebarEl.querySelector('.set-search-input') : null;
          if (sInput) sInput.value = '';
          if (searchIndex.recordRecent) searchIndex.recordRecent(query);
          selectCategory(cid, sid);
        });
      });

      if (previewEl) previewEl.hidden = true;
    }

    // =========================================================================
    // CATEGORY SELECTION & PANEL RENDERING
    // =========================================================================
    let previousCategoryIndex = -1;

    function selectCategory(categoryId, focusSettingId = null) {
      const catList = registry && registry.allCategories ? registry.allCategories : [];
      const currentIdx = catList.findIndex(c => c.id === categoryId);
      const slideDir = (previousCategoryIndex !== -1 && currentIdx !== -1)
        ? (currentIdx > previousCategoryIndex ? 'slide-left' : 'slide-right')
        : '';
      previousCategoryIndex = currentIdx;

      activeCategoryId = categoryId;
      if (store && store.pushRecent) store.pushRecent(categoryId);

      // Update sidebar active class
      if (sidebarEl) {
        sidebarEl.querySelectorAll('.set-cat-btn').forEach(btn => {
          const active = btn.dataset.cid === categoryId;
          btn.classList.toggle('is-active', active);
          btn.setAttribute('aria-selected', String(active));
        });
      }

      drawCategoryPanel(categoryId, focusSettingId, slideDir);

      // Render contextual preview if useful
      if (previewManager && previewEl) {
        previewManager.render(previewEl, categoryId);
      }
    }

    function drawCategoryPanel(categoryId, focusSettingId, slideDir = '') {
      if (!mainEl || !registry) return;
      const cat = registry.categoryById.get(categoryId) || { title: categoryId, description: '', icon: 'gear' };
      const groups = registry.groupsFor(categoryId);

      mainEl.innerHTML = `
        <div class="set-category-view ${slideDir}">
          <!-- Category Header -->
          <header class="set-panel-header">
            <div class="set-panel-header__left">
              <div class="set-breadcrumbs">Settings › ${cat.title}</div>
              <div class="set-title-row">
                <span class="set-cat-big-icon" data-icon="${cat.icon || 'gear'}"></span>
                <h1 class="set-panel-title">${cat.title}</h1>
              </div>
              <p class="set-panel-desc">${cat.description || ''}</p>
            </div>
            <div class="set-panel-header__right">
              <button class="btn btn--xs btn--quiet act-reset-cat" title="Reset this category to defaults">Reset Category</button>
            </div>
          </header>

          <!-- Setting Groups -->
          <div class="set-groups-container" id="setGroupsHost"></div>

          <!-- Deep Embedded Subsystem Panels (AI, Discovery, Storage, etc.) -->
          <div class="set-subsystem-container" id="setSubsystemHost"></div>
        </div>
      `;

      injectSvgIcons(mainEl);

      // Reset category button
      mainEl.querySelector('.act-reset-cat').addEventListener('click', () => {
        if (confirm(`Reset all settings in “${cat.title}” to defaults?`)) {
          if (store && store.resetCategory) {
            store.resetCategory(categoryId);
            toast(`Reset ${cat.title} to defaults.`);
            selectCategory(categoryId);
          }
        }
      });

      const groupsHost = mainEl.querySelector('#setGroupsHost');
      const subsystemHost = mainEl.querySelector('#setSubsystemHost');

      // 1. Render all defined standard groups
      for (const group of groups) {
        renderGroup(groupsHost, group);
      }

      // 2. Render specialized subsystem panels where required
      renderSubsystemIfApplicable(categoryId, subsystemHost);

      // 3. Scroll to focused setting if provided
      if (focusSettingId) {
        const row = mainEl.querySelector(`[data-setting-id="${focusSettingId}"]`);
        if (row) {
          setTimeout(() => {
            row.scrollIntoView({ behavior: 'smooth', block: 'center' });
            row.classList.add('is-highlighted-pulse');
            setTimeout(() => row.classList.remove('is-highlighted-pulse'), 2500);
          }, 60);
        }
      }
    }

    function renderGroup(host, group) {
      const card = document.createElement('div');
      card.className = 'set-group-card';

      const title = document.createElement('h3');
      title.className = 'set-group-title';
      title.textContent = group.name;
      card.appendChild(title);

      const standardList = group.settings.filter(s => !s.advanced);
      const advancedList = group.settings.filter(s => s.advanced);

      const rowsWrap = document.createElement('div');
      rowsWrap.className = 'set-rows-wrap';

      for (const setting of standardList) {
        rowsWrap.appendChild(createSettingRow(setting));
      }

      if (advancedList.length) {
        const disc = document.createElement('details');
        disc.className = 'set-disclosure';
        const summ = document.createElement('summary');
        summ.className = 'set-disclosure__summary';
        summ.innerHTML = `<span>Advanced options (${advancedList.length})</span>`;
        disc.appendChild(summ);

        const advRows = document.createElement('div');
        advRows.className = 'set-disclosure__body';
        for (const setting of advancedList) {
          advRows.appendChild(createSettingRow(setting));
        }
        disc.appendChild(advRows);
        rowsWrap.appendChild(disc);
      }

      card.appendChild(rowsWrap);
      host.appendChild(card);
    }

    function createSettingRow(setting) {
      const row = document.createElement('div');
      row.className = 'set-row';
      row.dataset.settingId = setting.id;

      const textWrap = document.createElement('div');
      textWrap.className = 'set-row__text';

      const labelRow = document.createElement('div');
      labelRow.className = 'set-row__label-row';

      const label = document.createElement('label');
      label.className = 'set-row__label';
      label.textContent = setting.title;
      labelRow.appendChild(label);

      // Pin button
      const pinBtn = document.createElement('button');
      pinBtn.className = 'set-row__pin-btn';
      pinBtn.title = 'Pin setting to sidebar';
      pinBtn.innerHTML = '📌';
      pinBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        if (store && store.togglePinned) {
          store.togglePinned(setting.id);
          drawSidebar();
        }
      });
      labelRow.appendChild(pinBtn);

      textWrap.appendChild(labelRow);

      if (setting.description) {
        const desc = document.createElement('div');
        desc.className = 'set-row__desc';
        desc.textContent = setting.description;
        textWrap.appendChild(desc);
      }

      const ctrlWrap = document.createElement('div');
      ctrlWrap.className = 'set-row__control';

      const ctrl = buildControl(setting);
      ctrlWrap.appendChild(ctrl);

      row.appendChild(textWrap);
      row.appendChild(ctrlWrap);
      return row;
    }

    // =========================================================================
    // CONTROLS FACTORY
    // =========================================================================
    function buildControl(setting) {
      const currentVal = store ? store.get(setting.id) : setting.default;
      const type = setting.control || (setting.type === 'boolean' ? 'switch' : 'text');

      // 1. SWITCH
      if (type === 'switch') {
        const btn = document.createElement('button');
        btn.className = `set-switch ${currentVal ? 'is-on' : ''}`;
        btn.setAttribute('role', 'switch');
        btn.setAttribute('aria-checked', String(Boolean(currentVal)));
        btn.innerHTML = '<span class="set-switch__thumb"></span>';

        btn.addEventListener('click', () => {
          const next = !btn.classList.contains('is-on');
          btn.classList.toggle('is-on', next);
          btn.setAttribute('aria-checked', String(next));
          if (store) store.set(setting.id, next);
        });
        return btn;
      }

      // 2. SLIDER
      if (type === 'slider') {
        const wrap = document.createElement('div');
        wrap.className = 'set-slider-wrap';

        const slider = document.createElement('input');
        slider.type = 'range';
        slider.className = 'set-slider';
        slider.min = setting.min != null ? setting.min : 0;
        slider.max = setting.max != null ? setting.max : 100;
        slider.step = setting.step != null ? setting.step : 1;
        slider.value = currentVal != null ? currentVal : setting.default;

        const valLabel = document.createElement('span');
        valLabel.className = 'set-slider-val';
        valLabel.textContent = formatSliderVal(slider.value, setting);

        slider.addEventListener('input', () => {
          valLabel.textContent = formatSliderVal(slider.value, setting);
          if (store) store.set(setting.id, Number(slider.value));
        });

        wrap.appendChild(slider);
        wrap.appendChild(valLabel);
        return wrap;
      }

      // 3. SELECT
      if (type === 'select' && Array.isArray(setting.options)) {
        const sel = document.createElement('select');
        sel.className = 'set-select';
        for (const opt of setting.options) {
          const optEl = document.createElement('option');
          optEl.value = opt.value;
          optEl.textContent = opt.label || opt.value;
          if (String(opt.value) === String(currentVal)) optEl.selected = true;
          sel.appendChild(optEl);
        }
        sel.addEventListener('change', () => {
          if (store) store.set(setting.id, sel.value);
        });
        return sel;
      }

      // 4. SEGMENTED
      if (type === 'segmented' && Array.isArray(setting.options)) {
        const seg = document.createElement('div');
        seg.className = 'set-segmented';
        for (const opt of setting.options) {
          const btn = document.createElement('button');
          btn.className = `set-seg-btn ${String(opt.value) === String(currentVal) ? 'is-active' : ''}`;
          btn.textContent = opt.label || opt.value;
          btn.addEventListener('click', () => {
            seg.querySelectorAll('.set-seg-btn').forEach(b => b.classList.remove('is-active'));
            btn.classList.add('is-active');
            if (store) store.set(setting.id, opt.value);
          });
          seg.appendChild(btn);
        }
        return seg;
      }

      // 5. COLOR PICKER
      if (type === 'color' || setting.id === 'appearance.accentColor') {
        const wrap = document.createElement('div');
        wrap.className = 'set-color-picker-wrap';

        const presets = (appearance && appearance.ACCENT_PRESETS) ? appearance.ACCENT_PRESETS : [
          { color: '#0a84ff', name: 'Blue' },
          { color: '#af52de', name: 'Purple' },
          { color: '#ff2d55', name: 'Pink' },
          { color: '#ff3b30', name: 'Red' },
          { color: '#ff9500', name: 'Orange' },
          { color: '#34c759', name: 'Green' },
          { color: '#8e8e93', name: 'Graphite' }
        ];

        for (const p of presets) {
          const swatch = document.createElement('button');
          swatch.className = `set-color-swatch ${String(currentVal).toLowerCase() === p.color.toLowerCase() ? 'is-active' : ''}`;
          swatch.style.backgroundColor = p.color;
          swatch.title = p.name || p.color;
          swatch.addEventListener('click', () => {
            wrap.querySelectorAll('.set-color-swatch').forEach(s => s.classList.remove('is-active'));
            swatch.classList.add('is-active');
            if (store) store.set(setting.id, p.color);
          });
          wrap.appendChild(swatch);
        }

        const customInput = document.createElement('input');
        customInput.type = 'color';
        customInput.className = 'set-color-input';
        customInput.value = currentVal || '#0a84ff';
        customInput.title = 'Custom Accent Color';
        customInput.addEventListener('change', () => {
          wrap.querySelectorAll('.set-color-swatch').forEach(s => s.classList.remove('is-active'));
          if (store) store.set(setting.id, customInput.value);
        });
        wrap.appendChild(customInput);
        return wrap;
      }

      // 6. TEXT / NUMBER INPUT
      const input = document.createElement('input');
      input.type = setting.type === 'number' ? 'number' : 'text';
      input.className = 'set-input';
      input.value = currentVal != null ? currentVal : '';
      if (setting.min != null) input.min = setting.min;
      if (setting.max != null) input.max = setting.max;
      input.addEventListener('change', () => {
        const val = setting.type === 'number' ? Number(input.value) : input.value;
        if (store) store.set(setting.id, val);
      });
      return input;
    }

    function formatSliderVal(val, setting) {
      const num = Number(val);
      if (setting.format === 'percent') {
        return `${Math.round(num * 100)}%`;
      }
      return `${num} ${setting.unit || ''}`.trim();
    }

    // =========================================================================
    // EMBEDDED SUBSYSTEM PANELS
    // =========================================================================
    function renderSubsystemIfApplicable(categoryId, container) {
      if (!container || !panelHost) return;

      if (categoryId === 'ai') {
        panelHost.renderAiPanel(container);
      } else if (categoryId === 'discovery') {
        panelHost.renderDiscoveryPanel(container);
      } else if (categoryId === 'storage') {
        panelHost.renderStoragePanel(container);
      } else if (categoryId === 'cloud') {
        panelHost.renderCloudPanel(container);
      } else if (categoryId === 'transfer') {
        panelHost.renderBackupPanel(container);
      } else if (categoryId === 'shortcuts') {
        if (shortcutsManager) shortcutsManager.render(container);
      } else if (categoryId === 'privacy') {
        panelHost.renderPrivacyPanel(container);
      } else if (categoryId === 'performance') {
        if (diagnostics) diagnostics.render(container);
      } else if (categoryId === 'account') {
        panelHost.renderAccountPanel(container);
      } else if (categoryId === 'about') {
        panelHost.renderAboutPanel(container);
      }
    }

    function injectSvgIcons(parent) {
      if (typeof window === 'undefined' || !window.FB || !window.FB.icons) return;
      parent.querySelectorAll('[data-icon]').forEach(el => {
        const name = el.dataset.icon;
        const svg = window.FB.icons[name];
        if (svg) {
          el.innerHTML = `<svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round">${svg}</svg>`;
        }
      });
    }

    return {
      render,
      selectCategory,
      drawSidebar
    };
  }

  return {
    createSettingsUi
  };
});
