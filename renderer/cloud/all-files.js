/* ============================================================================
   Cloud Explorer — the All Files section.

   The unified view exists to answer one question honestly: *where does this
   document actually live?* Offline, imported, cloud-streamed and
   available-offline are four different promises, and a single list that shows
   only the "best" copy would hide the one fact the reader needs before deciding
   whether they can work on a plane.

   So every row carries all of its sources. A paper that exists on disk and in
   Google Drive is one row with two badges; expanding it lists both paths and
   what each one can do right now. Collapsing is done by the main process from
   content hashes, never from a title match, and a metadata-only match is shown
   as "possible duplicate" for review rather than merged.

   The view is mounted by the Library Explorer shell through
   `window.ExplorerShell.registerSection('all', …)`. Graph mode mounts the same
   `window.KnowledgeGraph` engine as the other sections with `scope: 'all'`;
   source is expressed in the data and the legend, not by drawing a second graph.
   ========================================================================== */
(() => {
  'use strict';

  const FB = window.FB || {};
  const toast = FB.toast || ((message) => { if (window.console) window.console.warn(message); });
  const formatBytes = FB.formatBytes || ((n) => `${n || 0} B`);
  const formatDate = FB.formatDate || ((value) => String(value || ''));

  const ICON = (name, size = 14) => {
    if (window.Icons && typeof window.Icons.icon === 'function') return window.Icons.icon(name, { size });
    const span = document.createElement('span');
    span.textContent = '·';
    return span;
  };

  function h(tag, props, ...children) {
    const node = document.createElement(tag);
    if (props) {
      for (const [key, value] of Object.entries(props)) {
        if (value == null || value === false) continue;
        if (key === 'class') node.className = value;
        else if (key === 'dataset') Object.assign(node.dataset, value);
        else if (key === 'text') node.textContent = value;
        else if (key === 'html') node.innerHTML = value;
        else if (key.startsWith('on') && typeof value === 'function') node.addEventListener(key.slice(2).toLowerCase(), value);
        else if (key === 'style' && typeof value === 'object') Object.assign(node.style, value);
        else if (key in node && key !== 'list') node[key] = value;
        else node.setAttribute(key, value === true ? '' : String(value));
      }
    }
    for (const child of children.flat()) {
      if (child == null || child === false) continue;
      node.appendChild(child instanceof Node ? child : document.createTextNode(String(child)));
    }
    return node;
  }

  const SOURCE_LABEL = {
    local: 'On this Mac',
    'google-drive': 'Google Drive',
    dropbox: 'Dropbox',
    onedrive: 'OneDrive',
    icloud: 'iCloud Drive'
  };

  const VIEW_MODES = [
    { id: 'grid', label: 'Grid', icon: 'grid' },
    { id: 'list', label: 'List', icon: 'list' },
    { id: 'folders', label: 'Folders', icon: 'folder' },
    { id: 'graph', label: 'Graph', icon: 'compass' }
  ];

  const GROUP_OPTIONS = [
    ['none', 'No grouping'],
    ['subject', 'Subject'],
    ['category', 'Category'],
    ['subcategory', 'Subtopic'],
    ['author', 'Author'],
    ['format', 'File type'],
    ['source', 'Source'],
    ['status', 'Reading status']
  ];

  // ------------------------------ module state ------------------------------

  let hostEl = null;
  let ctx = null;
  let mounted = false;
  let unsubscribe = null;
  let refreshTimer = null;
  let graphHandle = null;
  let sheet = null;
  let loadToken = 0;

  const state = {
    status: null,
    rows: [],
    stats: { documents: 0, local: 0, cloud: 0, multiSource: 0 },
    viewMode: 'grid',
    groupBy: 'none',
    sort: 'title',
    order: 'asc',
    query: '',
    filters: {},
    sourceFilter: 'all',
    selection: new Set(),
    expanded: new Set(),
    downloads: new Map(),
    loading: false,
    error: null,
    probable: [],
    noteDismissed: false,
    scanning: false
  };

  // ------------------------------- utilities --------------------------------

  function api() {
    return window.flipbookCloud || null;
  }

  function sourceLabel(provider) {
    if (!provider) return 'Cloud';
    return SOURCE_LABEL[provider] || provider;
  }

  function badge(source) {
    const key = source.provider || source.kind || 'local';
    return h('span', { class: 'badge', dataset: { source: key === 'local' ? 'local' : key } },
      h('span', { class: 'badge__dot', 'aria-hidden': 'true' }),
      sourceLabel(key === 'local' ? null : key)
    );
  }

  function availability(source, row) {
    if (source.kind === 'local') return row.storage_status === 'missing'
      ? h('span', { class: 'badge badge--avail', dataset: { availability: 'missing' } }, 'Missing')
      : h('span', { class: 'badge badge--avail', dataset: { availability: 'offline' } }, 'On this Mac');
    const download = state.downloads.get(source.bookId);
    if (download) {
      return h('span', { class: 'badge badge--avail', dataset: { availability: 'downloading' } },
        `Downloading${Number.isFinite(download.percent) ? ` ${download.percent}%` : ''}`);
    }
    if (source.availability === 'offline') {
      return h('span', { class: 'badge badge--avail', dataset: { availability: 'offline' } }, 'Available offline');
    }
    if (source.availability === 'failed') {
      return h('span', { class: 'badge badge--avail', dataset: { availability: 'failed' } }, 'Download failed');
    }
    if (source.availability === 'placeholder') {
      return h('span', { class: 'badge badge--avail', dataset: { availability: 'placeholder' } }, 'Not downloaded');
    }
    return h('span', { class: 'badge badge--avail', dataset: { availability: 'online' } }, 'Online only');
  }

  function sourceGlyph(source) {
    const provider = source.provider || 'local';
    const wrap = h('span', { class: 'row__icon', 'aria-hidden': 'true' });
    wrap.appendChild(ICON(provider === 'local' ? 'doc' : 'cloud', 13));
    return wrap;
  }

  function relativeTime(value) {
    if (!value) return 'never';
    try {
      return formatDate(value, { relative: true }) || 'recently';
    } catch (_) {
      return String(value);
    }
  }

  function announce(message) {
    if (!hostEl) return;
    const region = hostEl.querySelector('[data-live]');
    if (region) region.textContent = message;
  }

  // -------------------------------- loading --------------------------------

  async function load({ quiet = false } = {}) {
    const bridge = api();
    if (!bridge) {
      state.error = 'The cloud bridge is not loaded. Restart Flipbook.';
      render();
      return;
    }
    const token = ++loadToken;
    if (!quiet) {
      state.loading = true;
      render();
    }
    try {
      const filters = { ...state.filters };
      if (state.sourceFilter !== 'all') filters.source = state.sourceFilter;
      const [status, listing] = await Promise.all([
        bridge.status(),
        bridge.listAll({
          filters,
          query: state.query,
          sort: state.sort,
          order: state.order,
          limit: 5000
        })
      ]);
      if (token !== loadToken) return;
      state.status = status;
      state.rows = listing.books || [];
      state.stats = listing.stats || state.stats;
      state.error = null;
    } catch (err) {
      if (token !== loadToken) return;
      state.error = err.message || 'The unified library could not be loaded.';
    } finally {
      if (token === loadToken) {
        state.loading = false;
        render();
      }
    }
  }

  // --------------------------------- render --------------------------------

  function render() {
    if (!hostEl) return;
    const scroll = hostEl.querySelector('.cloud__scroll');
    const scrollTop = scroll ? scroll.scrollTop : 0;
    const focusKey = document.activeElement && document.activeElement.dataset
      ? document.activeElement.dataset.focusKey
      : null;
    hostEl.replaceChildren(
      renderSources(),
      renderNote(),
      renderNotices(),
      renderToolbar(),
      renderContent()
    );
    const nextScroll = hostEl.querySelector('.cloud__scroll');
    if (nextScroll) nextScroll.scrollTop = scrollTop;
    if (focusKey) {
      const again = hostEl.querySelector(`[data-focus-key="${cssEscape(focusKey)}"]`);
      if (again) again.focus({ preventScroll: true });
    }
  }

  function cssEscape(value) {
    if (window.CSS && typeof window.CSS.escape === 'function') return window.CSS.escape(value);
    return String(value).replace(/["\\]/g, '\\$&');
  }

  // ------------------------------ source chips -----------------------------

  function renderSources() {
    const strip = h('div', { class: 'cloud__accounts', role: 'group', 'aria-label': 'Filter by source' });
    const accounts = (state.status && state.status.accounts) || [];
    const options = [
      { id: 'all', label: 'All sources', count: state.stats.documents },
      { id: 'local', label: 'On this Mac', count: state.stats.local },
      ...accounts.map((account) => ({
        id: account.provider,
        label: `${account.providerLabel}${account.email ? ` (${account.email})` : ''}`,
        count: (state.status.stats.perAccount || []).find((entry) => entry.accountId === account.id)?.documents || 0
      }))
    ];
    const seen = new Set();
    for (const option of options) {
      if (seen.has(option.id)) continue;
      seen.add(option.id);
      strip.appendChild(h('button', {
        class: `provider-chip${state.sourceFilter === option.id ? ' is-current' : ''}`,
        type: 'button',
        dataset: { provider: option.id === 'all' ? 'all' : option.id, focusKey: `source-${option.id}` },
        'aria-pressed': state.sourceFilter === option.id ? 'true' : 'false',
        onclick: () => {
          state.sourceFilter = option.id;
          load({ quiet: true });
        }
      },
        h('span', { class: 'provider-chip__mark', 'aria-hidden': 'true' }, ICON(option.id === 'local' ? 'doc' : 'cloud', 12)),
        h('span', { class: 'provider-chip__label' }, option.label),
        h('span', { class: 'facet__count' }, String(option.count || 0))
      ));
    }
    strip.appendChild(h('span', { class: 'cloud__strip-spacer' }));
    strip.appendChild(h('span', { class: 'provider-row__hint' },
      `${state.stats.documents} document${state.stats.documents === 1 ? '' : 's'} · ${state.stats.multiSource} with more than one source`));
    return strip;
  }

  function renderNote() {
    if (state.noteDismissed) return h('div', { class: 'allfiles__note', hidden: true });
    return h('div', { class: 'allfiles__note' },
      h('span', { 'aria-hidden': 'true' }, ICON('info', 14)),
      h('span', { style: { flex: '1 1 auto' } },
        'One entry per document. A local copy and a Drive copy of the same paper are merged by content hash and shown with both sources; metadata-only matches stay separate and are listed for review. Flipbook never deletes a cloud file.'),
      h('button', {
        class: 'btn btn--quiet btn--icon',
        type: 'button',
        'aria-label': 'Dismiss this note',
        onclick: () => {
          state.noteDismissed = true;
          render();
        }
      }, ICON('xmark', 12))
    );
  }

  function renderNotices() {
    const wrap = h('div', { class: 'cloud__notices', 'aria-live': 'polite', dataset: { live: 'true' } });
    if (state.error) {
      wrap.appendChild(h('div', { class: 'notice notice--warn', role: 'alert' },
        h('span', { class: 'notice__icon', 'aria-hidden': 'true' }, ICON('info', 14)),
        h('span', { class: 'notice__body' }, state.error),
        h('span', { class: 'notice__actions' },
          h('button', { class: 'btn btn--quiet', type: 'button', onclick: () => load() }, 'Retry'))
      ));
      return wrap;
    }
    const accounts = (state.status && state.status.accounts) || [];
    const expired = accounts.find((account) => account.status === 'expired');
    if (expired) {
      wrap.appendChild(h('div', { class: 'notice notice--warn', role: 'alert' },
        h('span', { class: 'notice__icon', 'aria-hidden': 'true' }, ICON('info', 14)),
        h('span', { class: 'notice__body' },
          `${expired.providerLabel} needs to be reconnected. Documents from it are still listed with their last known metadata.`),
        h('span', { class: 'notice__actions' },
          h('button', {
            class: 'btn', type: 'button',
            onclick: async () => {
              try {
                await api().reauthorize({ accountId: expired.id });
                toast(`${expired.providerLabel} reconnected.`);
                load({ quiet: true });
              } catch (err) {
                toast(err.message || 'Reconnecting failed.');
              }
            }
          }, 'Reconnect'))
      ));
    }
    if (state.status && state.status.sync && state.status.sync.running) {
      wrap.appendChild(h('div', { class: 'notice' },
        h('span', { class: 'notice__icon', 'aria-hidden': 'true' }, ICON('refresh', 14)),
        h('span', { class: 'notice__body' }, 'A cloud sync is running; the list will update as documents are indexed.')
      ));
    }
    return wrap;
  }

  // --------------------------------- toolbar --------------------------------

  function renderToolbar() {
    const search = h('div', { class: 'cloud__search' },
      h('span', { 'aria-hidden': 'true' }, ICON('search', 13)),
      h('input', {
        type: 'search',
        value: state.query,
        placeholder: 'Search every document',
        'aria-label': 'Search every document',
        dataset: { focusKey: 'search' },
        oninput: (event) => {
          state.query = event.target.value;
          clearTimeout(refreshTimer);
          refreshTimer = setTimeout(() => load({ quiet: true }), 150);
        }
      })
    );

    const group = h('select', {
      class: 'cloud__select',
      'aria-label': 'Group documents by',
      onchange: (event) => {
        state.groupBy = event.target.value;
        render();
      }
    }, ...GROUP_OPTIONS.map(([value, label]) => h('option', { value, selected: state.groupBy === value }, label)));

    const sort = h('select', {
      class: 'cloud__select',
      'aria-label': 'Sort documents',
      onchange: (event) => {
        state.sort = event.target.value;
        load({ quiet: true });
      }
    },
      h('option', { value: 'title', selected: state.sort === 'title' }, 'Title'),
      h('option', { value: 'last_opened_at', selected: state.sort === 'last_opened_at' }, 'Last opened'),
      h('option', { value: 'modified_at', selected: state.sort === 'modified_at' }, 'Last modified'),
      h('option', { value: 'size_bytes', selected: state.sort === 'size_bytes' }, 'Size')
    );

    const order = h('button', {
      class: 'btn btn--icon',
      type: 'button',
      'aria-label': state.order === 'asc' ? 'Ascending. Switch to descending' : 'Descending. Switch to ascending',
      onclick: () => {
        state.order = state.order === 'asc' ? 'desc' : 'asc';
        load({ quiet: true });
      }
    }, ICON('sort', 13));

    const views = h('div', { class: 'seg', role: 'group', 'aria-label': 'View' },
      ...VIEW_MODES.map((mode) => h('button', {
        class: 'seg__btn',
        type: 'button',
        'aria-pressed': state.viewMode === mode.id ? 'true' : 'false',
        dataset: { focusKey: `view-${mode.id}` },
        onclick: () => setViewMode(mode.id)
      }, ICON(mode.icon, 12), mode.label))
    );

    const scan = h('button', {
      class: 'btn',
      type: 'button',
      disabled: state.scanning,
      onclick: () => scanDuplicates(),
      title: 'Hash size-colliding files and record identical ones'
    }, ICON('copy', 13), state.scanning ? 'Scanning…' : 'Find duplicates');

    const clear = (Object.keys(state.filters).length || state.query || state.sourceFilter !== 'all')
      ? h('button', {
        class: 'btn btn--quiet',
        type: 'button',
        onclick: () => {
          state.filters = {};
          state.query = '';
          state.sourceFilter = 'all';
          load({ quiet: true });
        }
      }, 'Clear filters')
      : null;

    const probable = state.probable.length
      ? h('button', {
        class: 'btn btn--quiet',
        type: 'button',
        onclick: () => openProbableSheet()
      }, `${state.probable.length} possible duplicate${state.probable.length === 1 ? '' : 's'}`)
      : null;

    return h('div', { class: 'cloud__strip explorer-strip', role: 'toolbar', 'aria-label': 'All files controls' },
      search, group, sort, order, h('span', { class: 'cloud__strip-spacer' }), views, clear, probable, scan
    );
  }

  function setViewMode(mode) {
    state.viewMode = mode;
    destroyGraph();
    // The Explorer shell's own mode control (and its chrome) must agree with
    // this one; setMode is the shell's public way to do that.
    if (ctx) {
      if (typeof ctx.setViewMode === 'function') {
        try { ctx.setViewMode(mode); } catch (_) {}
      } else if (ctx.api && typeof ctx.api.setMode === 'function') {
        try { ctx.api.setMode(mode); } catch (_) {}
      }
    }
    render();
  }

  // -------------------------------- content --------------------------------

  function renderContent() {
    if (state.viewMode === 'graph') return renderGraph();
    const scroll = h('div', { class: 'cloud__scroll explorer-scroll', role: 'region', 'aria-label': 'All documents' });
    if (state.loading && !state.rows.length) {
      scroll.appendChild(h('div', { class: 'cloud-grid explorer-grid' },
        ...Array.from({ length: 8 }, () => h('div', { class: 'skeleton skeleton--card' }))));
      return scroll;
    }
    if (!state.rows.length) {
      scroll.appendChild(renderEmpty());
      return scroll;
    }
    if (state.viewMode === 'folders') {
      scroll.appendChild(renderFolders());
      return scroll;
    }
    if (state.groupBy !== 'none') {
      scroll.appendChild(renderGrouped());
      return scroll;
    }
    scroll.appendChild(state.viewMode === 'grid' ? renderGrid(state.rows) : renderList(state.rows));
    return scroll;
  }

  function renderEmpty() {
    const anyLocal = (state.status && state.status.stats && state.status.stats.documents > 0)
      || state.stats.local > 0;
    return h('div', { class: 'empty explorer-empty' },
      h('div', { class: 'empty__inner' },
        h('span', { class: 'empty__icon', 'aria-hidden': 'true' }, ICON('books', 30)),
        h('h2', { class: 'empty__title' }, anyLocal ? 'No documents match these filters' : 'Your library is empty'),
        h('p', { class: 'empty__body' },
          anyLocal
            ? 'Clear the filter or search text to see the whole library again.'
            : 'Import a PDF or EPUB, or connect a cloud account in the Cloud section. Both appear here, with the source shown on every row.'),
        h('div', { class: 'empty__actions' },
          anyLocal
            ? h('button', {
              class: 'btn btn--primary',
              type: 'button',
              onclick: () => {
                state.filters = {};
                state.query = '';
                state.sourceFilter = 'all';
                load({ quiet: true });
              }
            }, 'Clear filters')
            : h('button', {
              class: 'btn btn--primary',
              type: 'button',
              onclick: () => document.querySelector('[data-view="import"]')?.click()
            }, 'Import a document')
        )
      )
    );
  }

  // --------------------------------- grid ----------------------------------

  function renderGrid(rows) {
    const grid = h('div', { class: 'cloud-grid explorer-grid', role: 'list' });
    for (const row of rows) {
      const selected = state.selection.has(row.id);
      grid.appendChild(h('button', {
        class: `card${selected ? ' is-selected' : ''}`,
        type: 'button',
        role: 'listitem',
        'aria-pressed': selected ? 'true' : 'false',
        'aria-label': `${row.title}, ${row.sourceCount || 1} source${(row.sourceCount || 1) === 1 ? '' : 's'}`,
        dataset: { bookId: String(row.id), focusKey: `book-${row.id}` },
        onclick: (event) => {
          if (event.metaKey || event.ctrlKey || event.shiftKey) {
            toggleSelection(row.id, true);
            return;
          }
          openRow(row, primarySource(row));
        },
        oncontextmenu: (event) => {
          event.preventDefault();
          openRowMenu(event.currentTarget, row);
        }
      },
        h('span', { class: 'card__plate', 'aria-hidden': 'true' }, ICON('doc', 26)),
        h('span', { class: 'card__body' },
          h('span', { class: 'card__title' }, row.title || 'Untitled'),
          h('span', { class: 'card__meta' }, row.author || 'Unknown author'),
          h('span', { class: 'card__path' },
            row.sourceCount > 1 ? `${row.sourceCount} copies` : (row.sources[0].path || '')),
          h('span', { class: 'card__footer allfiles__sources' },
            ...(row.sources || []).slice(0, 3).map((source) => badge(source)),
            row.sourceCount > 3 ? h('span', { class: 'badge' }, `+${row.sourceCount - 3}`) : null
          )
        )
      ));
    }
    return grid;
  }

  // ---------------------------------- list ----------------------------------

  function renderList(rows) {
    const list = h('div', { class: 'cloud-list explorer-list', role: 'list' });
    for (const row of rows) {
      const selected = state.selection.has(row.id);
      list.appendChild(h('button', {
        class: `row${selected ? ' is-selected' : ''}`,
        type: 'button',
        role: 'listitem',
        'aria-pressed': selected ? 'true' : 'false',
        dataset: { bookId: String(row.id), focusKey: `book-${row.id}` },
        onclick: (event) => {
          if (event.metaKey || event.ctrlKey || event.shiftKey) {
            toggleSelection(row.id, true);
            return;
          }
          if (row.sourceCount > 1) openSourcesSheet(row);
          else openRow(row, row.sources[0]);
        },
        oncontextmenu: (event) => {
          event.preventDefault();
          openRowMenu(event.currentTarget, row);
        }
      },
        sourceGlyph(row.sources[0] || { kind: 'local' }),
        h('span', { class: 'row__main' },
          h('span', { class: 'row__title' }, row.title || 'Untitled'),
          h('span', { class: 'row__sub' },
            [row.author || 'Unknown author', row.sources.map((source) => sourceLabel(source.provider || 'local')).join(' · ')].filter(Boolean).join(' — '))
        ),
        h('span', { class: 'row__cell' }, relativeTime(row.last_opened_at)),
        h('span', { class: 'allfiles__sources' }, ...row.sources.map((source) => badge(source)))
      ));
    }
    return list;
  }

  // -------------------------------- grouping -------------------------------

  function groupKey(row) {
    switch (state.groupBy) {
      case 'subject': return row.subject || 'No subject';
      case 'category': return row.category || 'No category';
      case 'subcategory': return row.subcategory || 'No subtopic';
      case 'author': return row.author || 'Unknown author';
      case 'format': return (row.format || 'pdf').toUpperCase();
      case 'source': return row.sources.map((source) => sourceLabel(source.provider || 'local')).join(' + ');
      case 'status':
        if (!row.last_opened_at) return 'Unread';
        if (row.page_count && Number(row.last_page) >= Number(row.page_count)) return 'Finished';
        return 'In progress';
      default: return 'Documents';
    }
  }

  function renderGrouped() {
    const groups = new Map();
    for (const row of state.rows) {
      const key = groupKey(row);
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(row);
    }
    const wrap = h('div');
    for (const [key, rows] of groups) {
      wrap.appendChild(h('section', null,
        h('h2', { class: 'rail__title', style: { padding: 'var(--space-3) 0 var(--space-1)', color: 'var(--fg-secondary)' } },
          `${key} · ${rows.length}`),
        state.viewMode === 'grid' ? renderGrid(rows) : renderList(rows)
      ));
    }
    return wrap;
  }

  // --------------------------------- folders -------------------------------

  function renderFolders() {
    const localGroups = new Map();
    const cloudGroups = new Map();
    for (const row of state.rows) {
      for (const source of row.sources || []) {
        if (source.kind === 'local') {
          const folder = row.collection_name || row.folder_name || 'On this Mac';
          if (!localGroups.has(folder)) localGroups.set(folder, []);
          localGroups.get(folder).push(row);
        } else {
          const provider = source.provider || 'cloud';
          const folder = (source.path || '/').replace(/\/[^/]+$/, '') || '/';
          const key = `${provider}::${folder}`;
          if (!cloudGroups.has(key)) cloudGroups.set(key, { provider, folder, rows: [] });
          cloudGroups.get(key).rows.push(row);
        }
      }
    }
    const wrap = h('div', { class: 'tree' });
    if (localGroups.size) {
      wrap.appendChild(h('div', { class: 'rail__title' }, 'On this Mac'));
      for (const [folder, rows] of localGroups) {
        wrap.appendChild(folderNode(folder, rows, 'local'));
      }
    }
    if (cloudGroups.size) {
      wrap.appendChild(h('div', { class: 'rail__title', style: { marginTop: 'var(--space-4)' } }, 'Cloud folders'));
      for (const group of cloudGroups.values()) {
        wrap.appendChild(folderNode(`${sourceLabel(group.provider)} ${group.folder}`, group.rows, group.provider, `${group.provider}:${group.folder}`));
      }
    }
    return wrap;
  }

  function folderNode(label, rows, provider, key = label) {
    const open = state.expanded.has(key);
    const fragment = h('div');
    fragment.appendChild(h('button', {
      class: 'tree__node',
      type: 'button',
      'aria-expanded': open ? 'true' : 'false',
      onclick: () => {
        if (open) state.expanded.delete(key);
        else state.expanded.add(key);
        render();
      }
    },
      h('span', { class: 'tree__twisty', 'aria-hidden': 'true' }, ICON('folder', 12)),
      h('span', { class: 'tree__name' }, label),
      h('span', { class: 'tree__count' }, String(rows.length))
    ));
    if (open) {
      for (const row of rows) {
        fragment.appendChild(h('button', {
          class: 'tree__node',
          type: 'button',
          style: { paddingLeft: '22px' },
          dataset: { kind: 'doc' },
          onclick: () => openRow(row, primarySource(row))
        },
          h('span', { class: 'tree__twisty', 'aria-hidden': 'true' }, ICON('doc', 11)),
          h('span', { class: 'tree__name' }, row.title || 'Untitled'),
          h('span', { class: 'tree__count' }, row.sources.length > 1 ? `${row.sources.length}` : '')
        ));
      }
    }
    return fragment;
  }

  // ---------------------------------- graph --------------------------------

  function renderGraph() {
    const wrap = h('div', { class: 'cloud__scroll', style: { minHeight: '420px' } });
    if (!window.KnowledgeGraph || typeof window.KnowledgeGraph.mount !== 'function') {
      wrap.appendChild(h('div', { class: 'empty' },
        h('div', { class: 'empty__inner' },
          h('span', { class: 'empty__icon', 'aria-hidden': 'true' }, ICON('compass', 30)),
          h('h2', { class: 'empty__title' }, 'The shared graph engine is not loaded'),
          h('p', { class: 'empty__body' },
            'The unified graph uses the same engine as the Offline and Cloud graphs. Flipbook could not find it in this build, so it is not drawing a second, different graph.'))));
      return wrap;
    }
    const host = h('div', { style: { height: '100%', minHeight: '420px' } });
    wrap.appendChild(host);
    const legend = h('div', { class: 'card__footer', style: { padding: 'var(--space-2) 0' } });
    for (const entry of [{ id: 'local', label: 'Local' }, { id: 'google-drive', label: 'Google Drive' }, { id: 'dropbox', label: 'Dropbox' }, { id: 'onedrive', label: 'OneDrive' }, { id: 'icloud', label: 'iCloud Drive' }]) {
      legend.appendChild(h('span', { class: 'badge', dataset: { source: entry.id } },
        h('span', { class: 'badge__dot', 'aria-hidden': 'true' }), entry.label));
    }
    wrap.appendChild(legend);
    Promise.resolve().then(() => {
      if (!mounted || state.viewMode !== 'graph' || !host.isConnected) return;
      destroyGraph();
      try {
        graphHandle = window.KnowledgeGraph.mount(host, {
          scope: 'all',
          mode: 'graph',
          embedded: true,
          extraEdges: state.extraEdges || null
        });
      } catch (err) {
        toast(err.message || 'The knowledge graph could not be drawn.');
      }
    });
    return wrap;
  }

  function destroyGraph() {
    if (graphHandle && typeof graphHandle.destroy === 'function') {
      try {
        graphHandle.destroy();
      } catch (_) {}
    }
    graphHandle = null;
  }

  // -------------------------------- actions --------------------------------

  function primarySource(row) {
    if (!row.sources || !row.sources.length) return { kind: 'local', bookId: row.id };
    return row.sources.find((source) => source.kind === 'local') || row.sources[0];
  }

  function openInHost(row, bookId) {
    if (ctx && ctx.api && typeof ctx.api.open === 'function') {
      ctx.api.open(row);
      return true;
    }
    if (ctx && typeof ctx.openDocument === 'function') {
      ctx.openDocument(bookId);
      return true;
    }
    if (window.Reader && typeof window.Reader.openBook === 'function') {
      window.Reader.openBook(bookId);
      return true;
    }
    return false;
  }

  async function openSource(row, source) {
    const bridge = api();
    if (!bridge) return;
    if (source.kind === 'local') {
      if (!openInHost(row, source.bookId)) toast('The reader is not available in this window.');
      return;
    }
    try {
      state.downloads.set(source.bookId, { phase: 'starting', percent: 0 });
      render();
      await bridge.open({ bookId: source.bookId });
      state.downloads.delete(source.bookId);
      if (!openInHost(row, source.bookId)) toast('The document is ready, but the reader is not available.');
      load({ quiet: true });
    } catch (err) {
      state.downloads.delete(source.bookId);
      render();
      toast(err.message || 'The cloud copy could not be downloaded.');
    }
  }

  function openRow(row, source) {
    return openSource(row, source || primarySource(row));
  }

  function toggleSelection(bookId, additive) {
    if (!additive) state.selection.clear();
    if (state.selection.has(bookId)) state.selection.delete(bookId);
    else state.selection.add(bookId);
    render();
    if (ctx && typeof ctx.select === 'function') {
      try {
        ctx.select(Array.from(state.selection), { additive: Boolean(additive) });
      } catch (_) {}
    }
  }

  async function scanDuplicates() {
    if (state.scanning) return;
    state.scanning = true;
    render();
    try {
      const result = await api().scanDuplicates({});
      state.probable = Array.isArray(result.probable) ? result.probable : [];
      toast(`Hashed ${result.hashed} of ${result.candidates} size-colliding files; ${result.pairs} duplicate pair${result.pairs === 1 ? '' : 's'} recorded.`);
      announce('Duplicate scan finished.');
      load({ quiet: true });
    } catch (err) {
      toast(err.message || 'The duplicate scan failed.');
    } finally {
      state.scanning = false;
      render();
    }
  }

  function openSourcesSheet(row) {
    const sourceRows = (row.sources || []).map((source) => h('div', { class: 'source-row' },
      sourceGlyph(source),
      h('span', { class: 'dup__paths' },
        h('span', { class: 'dup__title' },
          `${sourceLabel(source.provider || 'local')}${source.bookId === row.id ? ' (this entry)' : ''}`),
        h('span', { class: 'source-row__path' }, source.path || ''),
        availability(source, row)
      ),
      h('span', { class: 'conflict__actions' },
        h('button', {
          class: 'btn',
          type: 'button',
          onclick: () => {
            closeSheet();
            openSource(row, source);
          }
        }, 'Open'),
        source.kind === 'cloud'
          ? h('button', {
            class: 'btn btn--quiet',
            type: 'button',
            onclick: async () => {
              try {
                await api().pin({ bookId: source.bookId });
                toast('That copy is now available offline.');
                load({ quiet: true });
              } catch (err) {
                toast(err.message || 'The download failed.');
              }
            }
          }, 'Keep offline')
          : null
      )
    ));
    openSheet({
      title: row.title || 'Document',
      body: [
        h('p', { class: 'provider-row__hint' },
          `This document has ${row.sources.length} copies. They share one library entry: notes, reading position and categories apply to all of them.`),
        ...sourceRows
      ],
      actions: [{ label: 'Close', run: closeSheet }]
    });
  }

  function openProbableSheet() {
    openSheet({
      title: 'Possible duplicates',
      body: [
        h('p', { class: 'provider-row__hint' },
          'These share a title, author and exact size but have not been hashed as identical. Flipbook has not merged them. Run “Find duplicates” to confirm.'),
        ...state.probable.map((entry) => h('div', { class: 'probable' },
          h('span', { class: 'probable__title' }, entry.title || 'Untitled'),
          h('span', { class: 'probable__hint' }, `${entry.bookIds.length} documents · ${formatBytes(entry.sizeBytes)} each`)))
      ],
      actions: [{ label: 'Close', run: closeSheet }]
    });
  }

  function openRowMenu(anchor, row) {
    openMenu(anchor, [
      { label: 'Open', run: () => openRow(row) },
      { label: `Sources (${row.sources.length})`, run: () => openSourcesSheet(row) },
      { separator: true },
      ...row.sources.filter((source) => source.kind === 'cloud').map((source) => ({
        label: `Download ${sourceLabel(source.provider)} copy`,
        run: async () => {
          try {
            await api().pin({ bookId: source.bookId });
            toast('Available offline.');
            load({ quiet: true });
          } catch (err) {
            toast(err.message || 'The download failed.');
          }
        }
      }))
    ]);
  }

  // --------------------------------- sheets --------------------------------

  function openSheet({ title, body, actions }) {
    closeSheet();
    const titleId = `sheet-${Math.random().toString(36).slice(2, 8)}`;
    const sheetEl = h('div', { class: 'sheet', role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': titleId },
      h('div', { class: 'sheet__head' },
        h('h2', { class: 'sheet__title', id: titleId }, title),
        h('button', { class: 'btn btn--quiet btn--icon', type: 'button', 'aria-label': 'Close', onclick: closeSheet }, ICON('xmark', 14))),
      h('div', { class: 'sheet__body' }, ...body),
      h('div', { class: 'sheet__foot' },
        ...(actions || []).map((action) => h('button', {
          class: `btn${action.primary ? ' btn--primary' : ''}`,
          type: 'button',
          onclick: () => action.run()
        }, action.label)))
    );
    const scrim = h('div', {
      class: 'sheet-scrim',
      onclick: (event) => {
        if (event.target === scrim) closeSheet();
      }
    }, sheetEl);
    const onKey = (event) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        closeSheet();
      }
    };
    document.addEventListener('keydown', onKey);
    sheet = { scrim, onKey, returnFocus: document.activeElement };
    document.body.appendChild(scrim);
    const focusable = sheetEl.querySelector('button, input, [tabindex]');
    if (focusable) focusable.focus();
  }

  function closeSheet() {
    if (!sheet) return;
    document.removeEventListener('keydown', sheet.onKey);
    sheet.scrim.remove();
    const returnFocus = sheet.returnFocus;
    sheet = null;
    if (returnFocus && returnFocus.isConnected && typeof returnFocus.focus === 'function') {
      returnFocus.focus({ preventScroll: true });
    }
  }

  function openMenu(anchor, items) {
    const existing = document.querySelector('.cloud-menu');
    if (existing) existing.remove();
    const menu = h('div', {
      class: 'cloud-menu',
      role: 'menu',
      style: {
        position: 'fixed', zIndex: 'var(--z-popup)', minWidth: '190px', padding: '4px',
        border: '1px solid var(--border-hairline)', borderRadius: 'var(--radius-lg)',
        background: 'var(--bg-elevated)', boxShadow: 'var(--shadow-panel)'
      }
    });
    for (const item of items) {
      if (item.separator) {
        menu.appendChild(h('div', { style: { height: '1px', margin: '4px 0', background: 'var(--border-soft)' } }));
        continue;
      }
      menu.appendChild(h('button', {
        class: 'facet',
        type: 'button',
        role: 'menuitem',
        onclick: () => {
          menu.remove();
          item.run();
        }
      }, h('span', { class: 'facet__name' }, item.label)));
    }
    document.body.appendChild(menu);
    const rect = anchor.getBoundingClientRect();
    menu.style.left = `${Math.max(8, Math.min(rect.left, window.innerWidth - (menu.offsetWidth || 190) - 8))}px`;
    menu.style.top = `${Math.max(8, Math.min(rect.bottom + 4, window.innerHeight - menu.offsetHeight - 8))}px`;
    const close = (event) => {
      if (menu.contains(event.target)) return;
      menu.remove();
      document.removeEventListener('mousedown', close);
      document.removeEventListener('keydown', onKey, true);
    };
    const onKey = (event) => {
      if (event.key === 'Escape') {
        menu.remove();
        document.removeEventListener('mousedown', close);
        document.removeEventListener('keydown', onKey, true);
        anchor.focus();
      }
    };
    setTimeout(() => {
      document.addEventListener('mousedown', close);
      document.addEventListener('keydown', onKey, true);
    }, 0);
  }

  // ------------------------------- keyboard --------------------------------

  function onKeyDown(event) {
    if (!hostEl || !hostEl.contains(document.activeElement)) return;
    const target = document.activeElement;
    const isField = target && (target.tagName === 'INPUT' || target.tagName === 'SELECT' || target.tagName === 'TEXTAREA');
    if (isField) return;
    const rows = Array.from(hostEl.querySelectorAll('[data-book-id]'));
    if (!rows.length) return;
    const index = rows.indexOf(target);
    if (event.key === 'ArrowDown' || event.key === 'ArrowRight') {
      event.preventDefault();
      (rows[Math.min(rows.length - 1, index + 1)] || rows[0]).focus();
    } else if (event.key === 'ArrowUp' || event.key === 'ArrowLeft') {
      event.preventDefault();
      (rows[Math.max(0, index - 1)] || rows[rows.length - 1]).focus();
    } else if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'a') {
      event.preventDefault();
      for (const row of rows) state.selection.add(Number(row.dataset.bookId));
      render();
    } else if (event.key === 'Escape') {
      state.selection.clear();
      render();
    }
  }

  // --------------------------------- events --------------------------------

  function onCloudEvent(message) {
    const type = message && message.type;
    const payload = (message && message.payload) || {};
    if (type === 'cloud:download') {
      if (!payload.bookId) return;
      if (payload.phase === 'complete' || payload.phase === 'failed' || payload.phase === 'cancelled') {
        state.downloads.delete(payload.bookId);
      } else {
        state.downloads.set(payload.bookId, { phase: payload.phase, percent: payload.percent || 0 });
      }
      scheduleRefresh();
      return;
    }
    if (['cloud:sync', 'cloud:sync-page', 'cloud:sync-complete', 'cloud:sync-error', 'cloud:account', 'cloud:conflict', 'cloud:duplicates'].includes(type)) {
      scheduleRefresh();
    }
  }

  function scheduleRefresh() {
    if (!mounted) return;
    clearTimeout(refreshTimer);
    refreshTimer = setTimeout(() => {
      if (mounted) load({ quiet: true });
    }, 120);
  }

  // --------------------------------- mount ----------------------------------

  function mount(host, context) {
    if (!host) return null;
    if (mounted) destroy();
    hostEl = host;
    ctx = context || {};
    mounted = true;
    const initialMode = ctx.mode || ctx.viewMode;
    state.viewMode = initialMode && VIEW_MODES.some((mode) => mode.id === initialMode) ? initialMode : 'grid';
    state.filters = ctx.filters && typeof ctx.filters === 'object' ? { ...ctx.filters } : state.filters;
    hostEl.classList.add('cloud');
    hostEl.setAttribute('data-explorer-section', 'all');
    hostEl.addEventListener('keydown', onKeyDown);
    const bridge = api();
    if (bridge && typeof bridge.onEvent === 'function') unsubscribe = bridge.onEvent(onCloudEvent);
    load();
    return { destroy, refresh: () => load(), openDocument: (id) => openSource({ id, sources: [{ kind: 'local', bookId: id }] }, { kind: 'local', bookId: id }) };
  }

  function destroy() {
    mounted = false;
    loadToken += 1;
    clearTimeout(refreshTimer);
    destroyGraph();
    closeSheet();
    if (unsubscribe) {
      try {
        unsubscribe();
      } catch (_) {}
      unsubscribe = null;
    }
    if (hostEl) hostEl.removeEventListener('keydown', onKeyDown);
    if (hostEl) {
      hostEl.classList.remove('cloud');
      hostEl.replaceChildren();
    }
    hostEl = null;
    ctx = null;
  }

  window.AllFilesView = { mount, destroy, refresh: () => load({ quiet: true }), openDocument: (id) => openRow({ id, sources: [{ kind: 'local', bookId: id }] }) };

  function register() {
    if (window.ExplorerShell && typeof window.ExplorerShell.registerSection === 'function') {
      window.ExplorerShell.registerSection('all', {
        mount: (host, context) => window.AllFilesView.mount(host, context),
        destroy: () => window.AllFilesView.destroy()
      });
      return true;
    }
    return false;
  }

  if (!register()) setTimeout(register, 0);
})();
