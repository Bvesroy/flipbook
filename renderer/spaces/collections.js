/* ============================================================================
   Research collections.

   A collection is a named set of items that cut across documents: a chapter you
   are drafting, a literature review, a list of figures to reproduce. Items are
   references, never copies — the same document can sit in six collections and
   the library still holds one file.

   An item keeps a snapshot of what it pointed at (title, page, excerpt text) so
   that removing a document from the library does not silently change what a
   collection meant.
   ========================================================================== */
(() => {
  'use strict';

  const { $ } = window.FB || {};

  function node(tag, cls, text) {
    const el = document.createElement(tag);
    if (cls) el.className = cls;
    if (text != null) el.textContent = String(text);
    return el;
  }

  function icon(name, size) {
    if (window.Icons && window.Icons.icon) return window.Icons.icon(name, { size: size || 13 });
    const span = document.createElement('span');
    span.dataset.icon = name;
    return span;
  }

  function api() {
    return window.flipbook || {};
  }

  function mount(host, ctx, payload = {}) {
    const state = {
      collections: [],
      currentId: payload.collectionId || null,
      creating: Boolean(payload.create),
      query: ''
    };

    host.textContent = '';
    const layout = node('div', 'sp-collections');
    const rail = node('div', 'sp-collections__rail');
    const detail = node('div', 'sp-collections__detail');
    layout.append(rail, detail);
    host.append(layout);

    async function load() {
      try {
        state.collections = (await api().collections.list({ withItems: false })) || [];
      } catch (err) {
        detail.textContent = '';
        detail.append(node('div', 'sp-empty', `Could not read collections: ${err.message}`));
        return;
      }
      if (!state.currentId && state.collections.length && !state.creating) state.currentId = state.collections[0].id;
      renderRail();
      await renderDetail();
    }

    const PRESET_TOPICS = [
      'Robotics',
      'Artificial Intelligence',
      'Rocket Propulsion',
      'Aerospace Engineering',
      'Neural Networks',
      'Quantum Computing',
      'Materials Science'
    ];

    function renderRail() {
      rail.textContent = '';
      const head = node('div', 'sp-collections__railHead');
      head.append(node('span', null, 'Collections'));
      const add = node('button', 'iconbtn iconbtn--sm');
      add.type = 'button';
      add.title = 'New collection';
      add.append(icon('plus', 11));
      add.addEventListener('click', () => {
        state.creating = true;
        state.currentId = null;
        renderRail();
        renderDetail();
      });
      head.append(add);
      rail.append(head);

      for (const collection of state.collections) {
        const row = node('button', 'sp-collections__row');
        row.type = 'button';
        if (collection.id === state.currentId) row.classList.add('is-active');
        const dot = node('span', 'sp-menu__dot');
        dot.style.setProperty('--space-color', collection.color || 'blue');
        row.append(dot, node('span', 'sp-collections__name', collection.name), node('span', 'sp-muted', String(collection.itemCount)));
        row.title = collection.description || collection.name;
        row.addEventListener('click', () => {
          state.currentId = collection.id;
          state.creating = false;
          renderRail();
          renderDetail();
        });
        rail.append(row);
      }
      if (!state.collections.length && !state.creating) {
        rail.append(node('div', 'sp-empty sp-empty--tight', 'No collections yet'));
      }
    }

    function itemRow(item, collection) {
      const row = node('div', 'sp-collection__item');
      const label = node('button', 'sp-collection__itemTitle', item.title || (item.book && item.book.title) || item.kind);
      label.type = 'button';
      label.addEventListener('click', () => {
        if (item.bookId != null) {
          ctx.openBook(item.bookId, { page: item.page || 1 });
          ctx.closeOverlay();
        }
      });
      row.append(label);
      const meta = node('span', 'sp-collection__itemMeta');
      meta.textContent = [
        item.kind,
        item.page ? `p. ${item.page}` : '',
        item.note ? item.note.slice(0, 60) : ''
      ].filter(Boolean).join(' · ');
      row.append(meta);

      // Move document between collections
      const moveBtn = node('button', 'btn btn--quiet btn--sm', 'Move');
      moveBtn.type = 'button';
      moveBtn.title = 'Move to another collection';
      moveBtn.addEventListener('click', async () => {
        const otherCols = state.collections.filter((c) => c.id !== collection.id);
        if (!otherCols.length) {
          ctx.toast && ctx.toast('Create another collection first to move documents.');
          return;
        }
        const target = otherCols[0];
        try {
          if (api().collections.moveItem) {
            await api().collections.moveItem(item.id, target.id);
            await load();
            ctx.toast && ctx.toast(`Moved to ${target.name}`);
          }
        } catch (err) {
          ctx.toast && ctx.toast(err.message, { kind: 'error' });
        }
      });
      row.append(moveBtn);

      const remove = node('button', 'iconbtn iconbtn--sm');
      remove.type = 'button';
      remove.title = 'Remove from this collection (the document stays in the library)';
      remove.append(icon('xmark', 11));
      remove.addEventListener('click', async () => {
        try {
          await api().collections.removeItem(item.id);
          await load();
        } catch (err) {
          ctx.toast && ctx.toast(err.message, { kind: 'error' });
        }
      });
      row.append(remove);
      return row;
    }

    async function renderDetail() {
      detail.textContent = '';
      if (state.creating) return renderCreateForm();

      const collection = state.collections.find((c) => c.id === state.currentId);
      if (!collection) {
        detail.append(node('div', 'sp-empty', 'Pick a collection, or create one.'));
        return;
      }
      let items = [];
      try {
        items = await api().collections.items(collection.id);
      } catch (err) {
        detail.append(node('div', 'sp-empty', `Could not load items: ${err.message}`));
        return;
      }

      const head = node('div', 'sp-collections__head');
      const title = node('input', 'sp-collections__title');
      title.value = collection.name;
      title.setAttribute('aria-label', 'Collection name');
      const saveName = async () => {
        const value = title.value.trim();
        if (!value || value === collection.name) return;
        try {
          await api().collections.update(collection.id, { name: value });
          await load();
        } catch (err) {
          ctx.toast && ctx.toast(err.message, { kind: 'error' });
        }
      };
      title.addEventListener('blur', saveName);
      title.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') title.blur();
      });
      const exportBtn = node('button', 'btn btn--quiet btn--sm', 'Export');
      exportBtn.type = 'button';
      exportBtn.title = 'Export collection metadata (JSON, BibTeX, Markdown)';
      exportBtn.addEventListener('click', async () => {
        try {
          if (api().collections.exportMetadata) {
            const res = await api().collections.exportMetadata(collection.id, 'markdown');
            if (res && res.content) {
              if (navigator.clipboard && navigator.clipboard.writeText) {
                await navigator.clipboard.writeText(res.content);
                ctx.toast && ctx.toast('Exported metadata copied to clipboard (Markdown)');
              } else {
                ctx.toast && ctx.toast('Metadata exported');
              }
            }
          }
        } catch (err) {
          ctx.toast && ctx.toast(err.message, { kind: 'error' });
        }
      });

      const summarizeBtn = node('button', 'btn btn--quiet btn--sm', 'Summarize');
      summarizeBtn.type = 'button';
      summarizeBtn.title = 'Summarize this collection using AI research assistant';
      summarizeBtn.addEventListener('click', async () => {
        try {
          if (api().discovery && api().discovery.analyst && api().discovery.analyst.action) {
            ctx.toast && ctx.toast('Summarizing collection…');
            const res = await api().discovery.analyst.action('summarize-collection', { collectionId: collection.id });
            if (res && res.summary) {
              const summaryModal = node('div', 'sp-collection__summary-banner');
              summaryModal.style.padding = '12px';
              summaryModal.style.margin = '8px 0';
              summaryModal.style.background = 'var(--fb-surface-2, rgba(255,255,255,0.06))';
              summaryModal.style.borderRadius = '6px';
              summaryModal.append(node('strong', null, 'Collection Summary: '), node('span', null, res.summary));
              if (res.citations && res.citations.length) {
                const citeDiv = node('div', 'sp-muted');
                citeDiv.style.marginTop = '4px';
                citeDiv.textContent = `Sources: ${res.citations.map((c) => c.title || c.canonicalKey).join(', ')}`;
                summaryModal.append(citeDiv);
              }
              detail.insertBefore(summaryModal, addBar);
            }
          }
        } catch (err) {
          ctx.toast && ctx.toast(err.message, { kind: 'error' });
        }
      });

      const del = node('button', 'btn btn--quiet btn--sm sp-danger', 'Delete');
      del.type = 'button';
      del.addEventListener('click', async () => {
        if (!(await ctx.confirm(`Delete the collection “${collection.name}”? Documents stay in the library.`))) return;
        await api().collections.remove(collection.id);
        state.currentId = null;
        await load();
      });
      head.append(title, node('span', 'sp-grow'), summarizeBtn, exportBtn, del);
      detail.append(head);

      const description = node('textarea', 'sp-textarea sp-textarea--slim');
      description.rows = 2;
      description.placeholder = 'What is this collection for?';
      description.value = collection.description || '';
      description.addEventListener('blur', async () => {
        if (description.value === (collection.description || '')) return;
        try {
          await api().collections.update(collection.id, { description: description.value });
        } catch (_) {}
      });
      detail.append(description);

      const metaRow = node('div', 'sp-collections__meta');
      metaRow.style.display = 'flex';
      metaRow.style.gap = '12px';
      metaRow.style.margin = '6px 0 10px 0';
      metaRow.style.alignItems = 'center';

      const folderLabel = node('label', 'sp-muted sp-text--sm', 'Folder: ');
      const folderSelect = node('select', 'sp-select sp-select--sm');
      folderSelect.append(node('option', null, 'None (root)'));
      if (api().collections && api().collections.folders) {
        api().collections.folders().then((folders) => {
          if (Array.isArray(folders)) {
            for (const f of folders) {
              const opt = node('option', null, f.name);
              opt.value = f.id;
              if (collection.folderId === f.id) opt.selected = true;
              folderSelect.append(opt);
            }
          }
        }).catch(() => {});
      }
      folderSelect.addEventListener('change', async () => {
        const val = folderSelect.value && folderSelect.value !== 'None (root)' ? Number(folderSelect.value) : null;
        if (api().collections.setFolder) {
          await api().collections.setFolder(collection.id, val);
          collection.folderId = val;
          ctx.toast && ctx.toast('Folder updated');
        }
      });
      folderLabel.append(folderSelect);

      const coverLabel = node('label', 'sp-muted sp-text--sm', 'Cover: ');
      const coverInput = node('input', 'sp-input sp-input--sm');
      coverInput.type = 'text';
      coverInput.placeholder = 'Cover image path or URL';
      coverInput.value = collection.coverPath || '';
      coverInput.style.flex = '1';
      coverInput.addEventListener('blur', async () => {
        if (coverInput.value.trim() === (collection.coverPath || '')) return;
        const nextCover = coverInput.value.trim() || null;
        await api().collections.update(collection.id, { coverPath: nextCover });
        collection.coverPath = nextCover;
        ctx.toast && ctx.toast('Cover updated');
      });
      coverLabel.append(coverInput);

      metaRow.append(folderLabel, coverLabel);
      detail.append(metaRow);

      const addBar = node('div', 'sp-collections__add');
      const addCurrent = node('button', 'btn btn--primary btn--sm', 'Add current document');
      addCurrent.type = 'button';
      addCurrent.disabled = ctx.activeBookId == null;
      addCurrent.addEventListener('click', async () => {
        const anchor = currentAnchor();
        if (anchor.bookId == null) {
          ctx.toast && ctx.toast('Open a document first');
          return;
        }
        try {
          await api().collections.addItem(collection.id, {
            kind: 'book',
            bookId: anchor.bookId,
            title: anchor.title,
            page: anchor.page || null,
            note: anchor.selection ? anchor.selection.slice(0, 120) : ''
          });
          await load();
          ctx.toast && ctx.toast('Added to the collection');
        } catch (err) {
          ctx.toast && ctx.toast(err.message, { kind: 'error' });
        }
      });

      // Search within collection input
      const searchBox = node('input', 'sp-input sp-input--sm');
      searchBox.type = 'search';
      searchBox.placeholder = 'Search within collection...';
      searchBox.value = state.query || '';
      searchBox.addEventListener('input', () => {
        state.query = searchBox.value.trim().toLowerCase();
        renderFilteredList(items, collection);
      });

      addBar.append(addCurrent, node('span', 'sp-grow'), searchBox);
      detail.append(addBar);

      const listContainer = node('div', 'sp-collection__itemsContainer');
      detail.append(listContainer);

      function renderFilteredList(rawItems, col) {
        listContainer.textContent = '';
        const q = state.query || '';
        const filtered = q
          ? rawItems.filter((it) => (it.title || '').toLowerCase().includes(q) || (it.note || '').toLowerCase().includes(q))
          : rawItems;
        if (!filtered.length) {
          listContainer.append(node('div', 'sp-empty', q ? 'No matching documents in this collection.' : 'This collection is empty. Add the document you are reading, or open one and add it from here.'));
          return;
        }
        const list = node('div', 'sp-collection__items');
        for (const item of filtered) list.append(itemRow(item, col));
        listContainer.append(list);
      }

      renderFilteredList(items, collection);
    }

    function currentAnchor() {
      const tab = window.TabManager && window.TabManager.workspace
        ? window.TabManager.workspace.tabs.find((t) => t.id === window.TabManager.workspace.activeTabId)
        : null;
      let selection = '';
      try {
        const sel = window.getSelection && window.getSelection();
        if (sel && sel.rangeCount && !sel.isCollapsed) selection = String(sel.toString()).replace(/\s+/g, ' ').trim();
      } catch (_) {}
      return {
        bookId: tab && tab.bookId != null ? Number(tab.bookId) : null,
        title: tab ? tab.title : null,
        page: tab && tab.view ? tab.view.page : null,
        selection
      };
    }

    function renderCreateForm() {
      detail.textContent = '';
      const form = node('div', 'sp-collections__create');
      form.append(node('div', 'sp-sheet__subtitle', 'New collection'));

      // Quick topic templates
      const presetWrap = node('div', 'sp-collections__presets');
      presetWrap.style.cssText = 'display:flex;flex-wrap:wrap;gap:6px;margin-bottom:12px;';
      const presetLabel = node('div', 'sp-muted sp-muted--sm', 'Quick topics:');
      presetLabel.style.cssText = 'width:100%;font-size:11px;margin-bottom:4px;';
      presetWrap.append(presetLabel);
      for (const topic of PRESET_TOPICS) {
        const pill = node('button', 'btn btn--quiet btn--sm', topic);
        pill.type = 'button';
        pill.style.cssText = 'font-size:11px;padding:3px 8px;border-radius:12px;';
        pill.addEventListener('click', () => {
          name.value = topic;
          description.value = `Research collection on ${topic}.`;
        });
        presetWrap.append(pill);
      }
      form.append(presetWrap);

      const name = node('input', 'sp-input');
      name.type = 'text';
      name.placeholder = 'Name (e.g. Attention mechanisms — lit review)';
      const description = node('textarea', 'sp-textarea');
      description.rows = 3;
      description.placeholder = 'What belongs here? (optional)';
      const colorRow = node('div', 'sp-swatches');
      let color = 'blue';
      for (const swatchColor of window.SpaceModel.COLORS) {
        const swatch = node('button', 'sp-swatch');
        swatch.type = 'button';
        swatch.style.setProperty('--swatch', swatchColor.hex);
        swatch.setAttribute('aria-label', swatchColor.id);
        if (swatchColor.id === color) swatch.classList.add('is-selected');
        swatch.addEventListener('click', () => {
          color = swatchColor.id;
          colorRow.querySelectorAll('.sp-swatch').forEach((s) => s.classList.toggle('is-selected', s === swatch));
        });
        colorRow.append(swatch);
      }
      const actions = node('div', 'sp-sheet__actions');
      const cancel = node('button', 'btn btn--quiet btn--sm', 'Cancel');
      cancel.type = 'button';
      cancel.addEventListener('click', () => {
        state.creating = false;
        state.currentId = state.collections[0] ? state.collections[0].id : null;
        renderRail();
        renderDetail();
      });
      const create = node('button', 'btn btn--primary btn--sm', 'Create');
      create.type = 'button';
      create.addEventListener('click', async () => {
        const value = name.value.trim();
        if (!value) {
          name.focus();
          return;
        }
        try {
          const collection = await api().collections.create({ name: value, description: description.value, color });
          state.creating = false;
          state.currentId = collection.id;
          await load();
        } catch (err) {
          ctx.toast && ctx.toast(err.message, { kind: 'error' });
        }
      });
      actions.append(node('span', 'sp-grow'), cancel, create);
      form.append(name, description, colorRow, actions);
      detail.append(form);
      setTimeout(() => name.focus({ preventScroll: true }), 30);
    }

    void load();
    return {
      refresh: load,
      destroy: () => {
        host.textContent = '';
      }
    };
  }

  if (window.Spaces) {
    window.Spaces.registerOverlay('collections', {
      title: 'Research collections',
      icon: 'folder',
      width: 880,
      mount
    });
  }
})();
