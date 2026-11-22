/* ============================================================================
   Paper library: customisation, and the sync folder.

   Customisation is two things at once and they must not be confused:

     * while a slider is moving, the page is painted from a preview that is never
       written anywhere. Releasing the slider is what persists. That keeps a drag
       from writing sixty rows and from making Undo useless;
     * a saved customisation belongs to a scope — this page, this book, or every
       book — exactly like the paper reference does. Changing the tint of one page
       must not repaint the rest of the journal.

   The sync tab owns the folder model rather than the cloud providers: a folder
   that Dropbox, iCloud Drive or OneDrive already syncs is the same feature for
   the reader with none of the account plumbing, and it is the one shape that
   works offline. The Unsplash key lives here too, because it is the one source
   that needs a credential.
   ========================================================================== */
(() => {
  'use strict';

  const UI = window.PaperUI;
  const Core = window.PaperCore;

  const GROUPS = [
    { id: 'surface', label: 'Surface', help: 'What the sheet is made of.', fields: ['color', 'intensity', 'grain', 'opacity'] },
    { id: 'tone', label: 'Tone', help: 'How the page sits under the ink.', fields: ['brightness', 'contrast'] },
    { id: 'page', label: 'Page', help: 'The edge, the thickness and the shadow on the desk.', fields: ['edge', 'edgeStrength', 'thickness', 'shadow'] }
  ];

  const state = {
    fields: null,
    draft: null,
    busy: false,
    saveTimer: null,
    previewToken: 0,
    sync: null,
    keyStatus: null
  };

  function fields() {
    if (!state.fields) {
      state.fields = (UI.state.overview && UI.state.overview.styleFields) || [];
    }
    return state.fields;
  }

  function fieldById(id) {
    return fields().find((field) => field.id === id) || null;
  }

  function defaultsOf(selection) {
    if (!selection) return {};
    const paper = selection.paper || null;
    if (paper && paper.style) return { ...paper.style };
    // A texture has no recipe of its own: the neutral style is its baseline.
    const out = {};
    for (const field of fields()) out[field.id] = field.default;
    return out;
  }

  function currentStyle() {
    const selection = UI.state.selection;
    if (!selection) return null;
    if (state.draft) return state.draft;
    const skin = window.PaperSkin ? window.PaperSkin.current() : null;
    if (skin && skin.ref === selection.ref && skin.style) return skin.style;
    return selection.style || defaultsOf(selection);
  }

  // -------------------------------------------------------------- previewing

  function previewPatch(patch) {
    const selection = UI.state.selection;
    if (!selection) return;
    state.draft = { ...(state.draft || currentStyle() || {}), ...patch };
    const token = ++state.previewToken;
    const request = { ref: selection.ref, style: state.draft };
    UI.call('preview', request)
      .then((payload) => {
        if (token !== state.previewToken || !payload) return;
        if (window.PaperSkin) window.PaperSkin.preview(payload);
        paintPreviewStage(payload);
      })
      .catch(() => {
        /* a preview that fails leaves the last paint in place */
      });
  }

  function commitPatch(patch) {
    clearTimeout(state.saveTimer);
    state.saveTimer = setTimeout(async () => {
      const appearance = await UI.customize(patch);
      if (appearance) {
        state.draft = null;
        if (window.PaperSkin) window.PaperSkin.endPreview();
        paintPreviewStage(appearance);
        paintReadouts();
      }
    }, 220);
  }

  // ------------------------------------------------------------------- views

  function renderCustomise(container) {
    const selection = UI.state.selection;
    if (!selection) {
      container.appendChild(UI.emptyState(
        'Pick a paper to customise',
        'Every paper can be tinted, grained and edged differently on every page, in every book, or everywhere.'
      ));
      const actions = UI.el('div', 'paper-empty__actions');
      actions.appendChild(UI.button('Browse built-in papers', { className: 'btn btn--primary btn--sm', onClick: () => UI.switchTab('library') }));
      actions.appendChild(UI.button('Browse your textures', { className: 'btn btn--ghost btn--sm', onClick: () => UI.switchTab('mine') }));
      container.lastChild.appendChild(actions);
      return;
    }

    const style = currentStyle() || {};
    const layout = UI.el('div', 'paper-customize');

    // The stage: a real painting of the selected paper, large enough to judge.
    const stageWrap = UI.el('div', 'paper-customize__stage');
    const stage = UI.el('div', 'paper-swatch paper-customize__swatch');
    stage.dataset.paperSkin = 'on';
    stage.dataset.stage = 'customise';
    const stageInk = UI.el('span', 'paper-swatch__ink paper-customize__ink', 'The quick brown fox jumps over the lazy dog.');
    stage.appendChild(stageInk);
    stageWrap.appendChild(stage);

    const stageMeta = UI.el('div', 'paper-customize__meta');
    stageMeta.appendChild(UI.el('strong', null, selection.name));
    stageMeta.appendChild(UI.el('span', 'paper-customize__scope', `Applying to ${UI.state.scope === 'page' ? `page ${UI.state.target.page}` : UI.state.scope === 'global' ? 'all books' : 'this book'}`));
    stageWrap.appendChild(stageMeta);
    layout.appendChild(stageWrap);

    // The controls.
    const controls = UI.el('div', 'paper-customize__controls');
    for (const group of GROUPS) {
      const section = UI.el('section', 'paper-group');
      const head = UI.el('header', 'paper-group__head');
      head.appendChild(UI.el('h4', null, group.label));
      head.appendChild(UI.el('p', null, group.help));
      section.appendChild(head);
      const list = UI.el('div', 'paper-group__fields');
      for (const id of group.fields) {
        const field = fieldById(id);
        if (!field) continue;
        list.appendChild(control(field, style));
      }
      section.appendChild(list);
      controls.appendChild(section);
    }

    const actions = UI.el('div', 'paper-customize__actions');
    actions.appendChild(UI.button('Reset to this paper', {
      className: 'btn btn--ghost btn--sm',
      iconName: 'arrow-counterclockwise',
      onClick: () => resetStyle()
    }));
    actions.appendChild(UI.button('Remove override', {
      className: 'btn btn--ghost btn--sm paper-danger',
      onClick: () => UI.clearCurrent()
    }));
    actions.appendChild(UI.button(`Apply ${selection.name}`, {
      className: 'btn btn--primary btn--sm',
      iconName: 'check',
      onClick: () => UI.applySelected(state.draft)
    }));
    controls.appendChild(actions);
    layout.appendChild(controls);
    container.appendChild(layout);

    paintPreviewStage(null);
  }

  function control(field, style) {
    const wrap = UI.el('div', `paper-control paper-control--${field.kind}`);
    const head = UI.el('div', 'paper-control__head');
    const label = UI.el('label', 'paper-control__label', field.label);
    const value = UI.el('span', 'paper-control__value');
    const id = `paper-field-${field.id}`;
    label.setAttribute('for', id);
    head.appendChild(label);
    head.appendChild(value);
    wrap.appendChild(head);

    const current = style[field.id] != null ? style[field.id] : field.default;

    if (field.kind === 'color') {
      const row = UI.el('div', 'paper-control__row');
      const color = UI.el('input', 'paper-control__color');
      color.type = 'color';
      color.id = id;
      color.value = current || '#f4efe2';
      color.addEventListener('input', () => {
        value.textContent = Core.readout(field, color.value);
        previewPatch({ color: color.value });
        commitPatch({ color: color.value });
      });
      row.appendChild(color);
      const reset = UI.button('Use the paper’s own colour', {
        className: 'btn btn--quiet btn--xs',
        onClick: () => {
          color.value = '#f4efe2';
          value.textContent = 'as printed';
          previewPatch({ color: null });
          commitPatch({ color: null });
        }
      });
      row.appendChild(reset);
      wrap.appendChild(row);
      value.textContent = current ? String(current).toUpperCase() : 'as printed';
      return wrap;
    }

    if (field.kind === 'select') {
      const select = UI.el('select', 'paper-control__select');
      select.id = id;
      for (const option of field.options || []) {
        const node = UI.el('option', null, option.label);
        node.value = option.id;
        select.appendChild(node);
      }
      select.value = current;
      select.addEventListener('change', () => {
        value.textContent = Core.readout(field, select.value);
        previewPatch({ [field.id]: select.value });
        commitPatch({ [field.id]: select.value });
      });
      wrap.appendChild(select);
      value.textContent = Core.readout(field, select.value);
      return wrap;
    }

    const range = UI.el('input', 'slider paper-control__range');
    range.type = 'range';
    range.id = id;
    range.min = String(field.lo);
    range.max = String(field.hi);
    range.step = String(field.step);
    range.value = String(current);
    range.addEventListener('input', () => {
      const next = Number(range.value);
      value.textContent = Core.readout(field, next);
      previewPatch({ [field.id]: next });
    });
    range.addEventListener('change', () => {
      const next = Number(range.value);
      commitPatch({ [field.id]: next });
    });
    wrap.appendChild(range);
    value.textContent = Core.readout(field, current);
    if (field.help) {
      wrap.appendChild(UI.el('p', 'paper-control__help', field.help));
    }
    return wrap;
  }

  function paintReadouts() {
    const style = currentStyle();
    if (!style) return;
    const root = document.querySelector('[data-paper-overlay]');
    if (!root) return;
    for (const field of fields()) {
      const value = root.querySelector(`#paper-field-${field.id}`);
      if (!value) continue;
      const readout = value.closest('.paper-control');
      const slot = readout && readout.querySelector('.paper-control__value');
      if (slot) slot.textContent = Core.readout(field, style[field.id]);
    }
  }

  function paintPreviewStage(appearance) {
    const node = document.querySelector('[data-stage="customise"]');
    if (!node) return;
    const payload = appearance || null;
    if (payload && payload.css) {
      Core.applyVars(node, payload.css);
      if (payload.base) node.style.setProperty('--fb-paper-base', payload.base);
      if (payload.ink) node.style.setProperty('--fb-paper-ink', payload.ink);
      const paper = payload.paper;
      if (paper && paper.textureUrl) {
        node.style.setProperty('--fb-texture-image', `url("${String(paper.textureUrl).replace(/"/g, '%22')}")`);
        node.dataset.paperTexture = 'on';
      } else {
        node.style.removeProperty('--fb-texture-image');
      }
      return;
    }
    const selection = UI.state.selection;
    if (!selection) return;
    if (selection.css) Core.applyVars(node, selection.css);
    if (selection.base) node.style.setProperty('--fb-paper-base', selection.base);
    if (selection.ink) node.style.setProperty('--fb-paper-ink', selection.ink);
    const url = selection.textureUrl || (selection.paper && selection.paper.textureUrl);
    if (url) {
      node.style.setProperty('--fb-texture-image', `url("${String(url).replace(/"/g, '%22')}")`);
      node.dataset.paperTexture = 'on';
    } else {
      node.style.removeProperty('--fb-texture-image');
      delete node.dataset.paperTexture;
    }
  }

  async function resetStyle() {
    const selection = UI.state.selection;
    if (!selection) return;
    const patch = defaultsOf(selection);
    state.draft = { ...patch };
    previewPatch(patch);
    const appearance = await UI.customize(patch);
    if (appearance) {
      state.draft = null;
      if (window.PaperSkin) window.PaperSkin.endPreview();
      UI.renderTab();
      UI.setStatus('Reset to the paper’s own settings.');
    }
  }

  // -------------------------------------------------------------------- sync

  async function loadSync() {
    try {
      state.sync = await UI.call('syncStatus');
    } catch (err) {
      state.sync = { error: err.message };
    }
    try {
      state.keyStatus = await UI.call('keyStatus');
    } catch (_) {
      state.keyStatus = null;
    }
    return state.sync;
  }

  function renderSync(container) {
    if (!state.sync) {
      container.appendChild(UI.el('div', 'paper-loading', 'Reading sync state…'));
      void loadSync().then(() => {
        if (UI.state.tab === 'sync') UI.renderTab();
      });
      return;
    }

    const sync = state.sync;
    const card = UI.el('section', 'paper-sync');
    card.appendChild(UI.el('h3', null, 'Sync across your machines'));
    card.appendChild(UI.el('p', 'paper-sync__lead',
      'Pick a folder that your cloud drive already syncs — iCloud Drive, Dropbox, OneDrive, a network share. Flipbook keeps the textures there, so every machine that mounts the folder has them, and it works with no account and no connection.'));

    const facts = UI.el('dl', 'paper-sync__facts');
    const fact = (term, value) => {
      facts.appendChild(UI.el('dt', null, term));
      facts.appendChild(UI.el('dd', null, value || '—'));
    };
    fact('Folder', sync.folder || 'not chosen');
    fact('Last run', sync.lastRun ? formatWhen(sync.lastRun) : 'never');
    fact('Last direction', sync.lastDirection || '—');
    fact('Library', `${(sync.textures == null ? 0 : sync.textures)} texture${sync.textures === 1 ? '' : 's'}${sync.bytes ? ` · ${UI.formatBytes(sync.bytes)}` : ''}`);
    card.appendChild(facts);

    const actions = UI.el('div', 'paper-sync__actions');
    actions.appendChild(UI.button(sync.folder ? 'Change folder…' : 'Choose folder…', {
      className: 'btn btn--primary btn--sm',
      iconName: 'folder',
      onClick: () => chooseFolder()
    }));
    if (sync.folder) {
      actions.appendChild(UI.button('Sync now', { className: 'btn btn--ghost btn--sm', iconName: 'arrow-repeat', onClick: () => runSync('both') }));
      actions.appendChild(UI.button('Push only', { className: 'btn btn--ghost btn--sm', onClick: () => runSync('push') }));
      actions.appendChild(UI.button('Pull only', { className: 'btn btn--ghost btn--sm', onClick: () => runSync('pull') }));
      actions.appendChild(UI.button('Stop syncing', {
        className: 'btn btn--ghost btn--sm paper-danger',
        onClick: async () => {
          const ok = await UI.confirmAction('Stop syncing? The textures already copied to the folder stay there.', 'Stop syncing');
          if (!ok) return;
          try {
            state.sync = await UI.call('clearSyncFolder');
            UI.renderTab();
          } catch (err) {
            UI.notify(err.message, 'error');
          }
        }
      }));
    }
    card.appendChild(actions);

    if (sync.error) {
      const err = UI.el('div', 'paper-notice paper-notice--error');
      err.appendChild(UI.icon('alert', 13));
      err.appendChild(UI.el('span', null, sync.error));
      card.appendChild(err);
    }

    const result = sync.lastResult;
    if (result) {
      const summary = UI.el('div', 'paper-sync__result');
      const bits = [];
      if (result.pushed) bits.push(`${result.pushed} sent`);
      if (result.pulled) bits.push(`${result.pulled} received`);
      if (result.removed) bits.push(`${result.removed} removed`);
      if (result.skipped) bits.push(`${result.skipped} unchanged`);
      summary.appendChild(UI.el('strong', null, bits.length ? bits.join(' · ') : 'Nothing to move'));
      card.appendChild(summary);
      if (Array.isArray(result.failures) && result.failures.length) {
        const list = UI.el('ul', 'paper-sync__failures');
        for (const failure of result.failures.slice(0, 8)) {
          list.appendChild(UI.el('li', null, `${failure.name || failure.ref || 'texture'}: ${failure.error || failure.reason || 'failed'}`));
        }
        card.appendChild(list);
      }
    }

    container.appendChild(card);

    // Unsplash key.
    const key = UI.el('section', 'paper-sync paper-key');
    key.appendChild(UI.el('h3', null, 'Unsplash access key'));
    key.appendChild(UI.el('p', 'paper-sync__lead',
      'Unsplash is the one source that needs a key. It is stored in the macOS Keychain when that is available, otherwise in a file only this app reads, and it is never shown again after saving.'));
    const status = UI.el('div', 'paper-key__status');
    const configured = state.keyStatus && state.keyStatus.configured;
    status.appendChild(UI.el('span', `paper-badge ${configured ? 'is-ok' : ''}`, configured ? 'Configured' : 'Not configured'));
    if (state.keyStatus && state.keyStatus.backend) status.appendChild(UI.el('span', 'paper-key__backend', state.keyStatus.backend));
    key.appendChild(status);

    if (state.keyStatus && state.keyStatus.warning) {
      key.appendChild(UI.el('p', 'paper-key__warning', state.keyStatus.warning));
    }

    const keyRow = UI.el('div', 'paper-key__row');
    const input = UI.el('input', 'paper-key__input');
    input.type = 'password';
    input.autocomplete = 'off';
    input.spellcheck = false;
    input.placeholder = configured ? 'Paste a new key to replace the saved one' : 'Paste your Unsplash access key';
    input.setAttribute('aria-label', 'Unsplash access key');
    keyRow.appendChild(input);
    keyRow.appendChild(UI.button('Save key', {
      className: 'btn btn--primary btn--sm',
      onClick: async () => {
        const value = input.value.trim();
        if (!value) return;
        try {
          const result = await UI.call('setKey', value);
          state.keyStatus = result.status;
          input.value = '';
          UI.notify('Key saved.');
          UI.renderTab();
        } catch (err) {
          UI.notify(err.message, 'error');
        }
      }
    }));
    if (configured) {
      keyRow.appendChild(UI.button('Remove', {
        className: 'btn btn--ghost btn--sm paper-danger',
        onClick: async () => {
          try {
            const result = await UI.call('removeKey');
            state.keyStatus = result.status;
            UI.notify('Key removed.');
            UI.renderTab();
          } catch (err) {
            UI.notify(err.message, 'error');
          }
        }
      }));
    }
    key.appendChild(keyRow);
    container.appendChild(key);

    // Backups.
    const backup = UI.el('section', 'paper-sync paper-backup-note');
    backup.appendChild(UI.el('h3', null, 'Backups include your papers'));
    backup.appendChild(UI.el('p', 'paper-sync__lead',
      'A Flipbook backup carries every texture, its licence and its credit line, and the papers your books wear — so a restore on a new machine looks exactly like the old one.'));
    container.appendChild(backup);
  }

  function formatWhen(value) {
    const time = typeof value === 'number' ? value : Date.parse(value);
    if (!Number.isFinite(time)) return String(value);
    const delta = Date.now() - time;
    if (delta < 60000) return 'just now';
    if (delta < 3600000) return `${Math.round(delta / 60000)} min ago`;
    if (delta < 86400000) return `${Math.round(delta / 3600000)} h ago`;
    return new Date(time).toLocaleDateString();
  }

  async function chooseFolder() {
    try {
      const result = await UI.call('chooseSyncFolder');
      if (!result || result.canceled) return;
      state.sync = result.status;
      UI.notify('Sync folder set.');
      UI.renderTab();
    } catch (err) {
      UI.notify(err.message, 'error');
    }
  }

  async function runSync(direction) {
    UI.setStatus('Syncing papers…');
    try {
      const result = await UI.call('runSync', direction);
      state.sync = await loadSync();
      const moved = (result && (result.pushed || 0) + (result.pulled || 0) + (result.removed || 0)) || 0;
      UI.setStatus(moved ? `${moved} texture${moved === 1 ? '' : 's'} moved.` : 'Everything was already in sync.');
      if (result && result.failures && result.failures.length) UI.notify(`${result.failures.length} texture(s) could not be synced.`, 'warn');
      await UI.refreshOverview();
      UI.renderTab();
    } catch (err) {
      UI.notify(err.message, 'error');
      UI.setStatus(err.message, 'error');
    }
  }

  UI.registerTab('customise', renderCustomise);
  UI.registerTab('sync', renderSync);

  window.PaperCustomize = { renderCustomise, renderSync, state };
})();