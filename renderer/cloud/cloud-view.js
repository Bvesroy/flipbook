/* ============================================================================
   Cloud Explorer — the Cloud section.

   Renders only what the main process already decided: which accounts are
   connected, which provider folders exist, which documents are indexed, and
   whether each document has bytes on this Mac. It never constructs a provider
   URL, never sees a token, and never calls a provider directly. Opening is two
   steps on purpose — ask the main process for the bytes, then ask the reader to
   open the book — so a cloud document cannot half-open while its download is
   still in flight.

   The section is mounted by the Library Explorer shell (Feature 01) through
   `window.ExplorerShell.registerSection('cloud', …)`. If the shell is not
   present the module still exposes `window.CloudExplorer`, so it can be mounted
   by hand in a test or from a future host.

   Structure, and why it is split this way:

     accounts strip   one chip per authorised account + the connect path
     notices          sync errors, partial runs, conflicts, duplicates
     toolbar           search / group / sort / view / sync, the same controls
                      the Offline Explorer uses so switching sections keeps the
                      reader's mental model
     rail             subject / category / subtopic / author / type / folder
                      facets, computed in SQL by the main process
     content          grid, list, the provider's original folder tree, or the
                      shared knowledge graph (never a second graph engine)

   Every interactive element is a real <button>, every list is a list, progress
   and sync announce through an aria-live region, and no user-controlled string
   is ever interpolated into HTML.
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

  /** Tiny DOM builder. Text is always assigned as text, never parsed. */
  function h(tag, props, ...children) {
    const node = document.createElement(tag);
    if (props) {
      for (const [key, value] of Object.entries(props)) {
        if (value == null || value === false) continue;
        if (key === 'class') node.className = value;
        else if (key === 'dataset') Object.assign(node.dataset, value);
        else if (key === 'text') node.textContent = value;
        else if (key === 'html') node.innerHTML = value; // static icon markup only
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

  function iconEl(name, size = 14) {
    const wrap = h('span', { class: 'row__icon', 'aria-hidden': 'true' });
    wrap.appendChild(ICON(name, size));
    return wrap;
  }

  const SOURCE_GLYPH = {
    local: 'doc',
    'google-drive': 'cloud',
    dropbox: 'cloud',
    onedrive: 'cloud',
    icloud: 'cloud'
  };

  const PROVIDER_ORDER = ['google-drive', 'dropbox', 'onedrive', 'icloud'];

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
    ['folder', 'Provider folder'],
    ['status', 'Reading status'],
    ['recent', 'Recently active']
  ];

  const SORT_OPTIONS = [
    ['title', 'Title'],
    ['modified_at', 'Last modified'],
    ['last_opened_at', 'Last opened'],
    ['size_bytes', 'Size'],
    ['page_count', 'Pages']
  ];

  // ------------------------------ module state ------------------------------

  let hostEl = null;
  let ctx = null;
  let mounted = false;
  let unsubscribe = null;
  let loadToken = 0;
  let refreshTimer = null;
  let graphHandle = null;
  let sheet = null;

  const state = {
    status: null,
    rows: [],
    total: 0,
    facets: { subjects: [], categories: [], subtopics: [], authors: [], formats: [], folders: [], statuses: [] },
    tree: null,
    treeAccountId: null,
    viewMode: 'grid',
    groupBy: 'none',
    sort: 'title',
    order: 'asc',
    query: '',
    filters: {},
    accountFilter: null,
    selection: new Set(),
    expanded: new Set(),
    downloads: new Map(), // bookId -> { percent, phase }
    loading: false,
    error: null,
    expandedSources: new Set(),
    probable: [],
  };

  let offlineHintDismissed = false;

  // ------------------------------- helpers ---------------------------------

  function api() {
    return window.flipbookCloud || null;
  }

  function activeAccountId() {
    if (state.accountFilter != null) return state.accountFilter;
    return null;
  }

  function providerLabel(provider) {
    const found = (state.status && state.status.providers || []).find((entry) => entry.id === provider);
    if (found) return found.label;
    return provider || 'Cloud';
  }

  function sourceBadge(provider, label) {
    const id = provider || 'local';
    const badge = h('span', { class: 'badge', dataset: { source: id } },
      h('span', { class: 'badge__dot', 'aria-hidden': 'true' }),
      label || (id === 'local' ? 'On this Mac' : providerLabel(id))
    );
    return badge;
  }

  function availabilityBadge(row) {
    const cloud = row.cloud;
    const download = state.downloads.get(row.id);
    if (download && download.phase !== 'complete') {
      const percent = Number.isFinite(download.percent) ? ` ${download.percent}%` : '';
      return h('span', { class: 'badge badge--avail', dataset: { availability: 'downloading' } },
        `Downloading${percent}`);
    }
    if (row.offline_copy_path) {
      return h('span', { class: 'badge badge--avail', dataset: { availability: 'offline' } }, 'Available offline');
    }
    if (row.offline_error) {
      return h('span', { class: 'badge badge--avail', dataset: { availability: 'failed' }, title: row.offline_error }, 'Download failed');
    }
    if (cloud && cloud.availability === 'placeholder') {
      return h('span', { class: 'badge badge--avail', dataset: { availability: 'placeholder' }, title: 'In iCloud, not downloaded on this Mac' }, 'Not downloaded');
    }
    if (row.storage_status === 'missing') {
      return h('span', { class: 'badge badge--avail', dataset: { availability: 'missing' } }, 'Missing');
    }
    return h('span', { class: 'badge badge--avail', dataset: { availability: 'online' } }, 'Online only');
  }

  function relativeTime(value) {
    if (!value) return 'never';
    try {
      return formatDate(value, { relative: true }) || 'recently';
    } catch (_) {
      return String(value);
    }
  }

  function providerSetup(providerId) {
    const list = (state.status && state.status.configuration) || [];
    return list.find((entry) => entry.provider === providerId) || null;
  }

  function announce(message) {
    if (!hostEl) return;
    const region = hostEl.querySelector('[data-live]');
    if (region) region.textContent = message;
  }

  function setBusy(on) {
    state.loading = Boolean(on);
    const region = hostEl && hostEl.querySelector('.cloud__scroll');
    if (region) region.setAttribute('aria-busy', on ? 'true' : 'false');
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
    if (!quiet) setBusy(true);
    try {
      const [status, listing] = await Promise.all([
        bridge.status(),
        bridge.listCloud({
          accountId: activeAccountId(),
          filters: state.filters,
          query: state.query,
          sort: state.sort,
          order: state.order,
          limit: 5000
        })
      ]);
      if (token !== loadToken) return;
      state.status = status;
      state.rows = listing.books || [];
      state.total = listing.total || state.rows.length;
      state.facets = listing.facets || state.facets;
      state.error = null;
      if (!state.treeAccountId && status.accounts.length) {
        state.treeAccountId = status.accounts[0].id;
      }
    } catch (err) {
      if (token !== loadToken) return;
      state.error = err.message || 'The cloud section could not be loaded.';
    } finally {
      if (token === loadToken) {
        setBusy(false);
        render();
      }
    }
  }

  async function loadTree(accountId) {
    const bridge = api();
    if (!bridge || accountId == null) return;
    try {
      const result = await bridge.tree({ accountId });
      state.tree = result.tree || [];
      state.treeAccountId = accountId;
      render();
    } catch (err) {
      toast(err.message || 'The provider folder tree could not be loaded.');
    }
  }

  // --------------------------------- render --------------------------------

  function render() {
    if (!hostEl) return;
    const scrollTop = (hostEl.querySelector('.cloud__scroll') || {}).scrollTop || 0;
    const focused = document.activeElement;
    const focusKey = focused && focused.dataset ? focused.dataset.focusKey : null;

    hostEl.replaceChildren(
      renderAccounts(),
      renderNotices(),
      renderToolbar(),
      renderBody()
    );

    const scroll = hostEl.querySelector('.cloud__scroll');
    if (scroll) scroll.scrollTop = scrollTop;
    if (focusKey) {
      const again = hostEl.querySelector(`[data-focus-key="${cssEscape(focusKey)}"]`);
      if (again) again.focus({ preventScroll: true });
    }
  }

  function cssEscape(value) {
    if (window.CSS && typeof window.CSS.escape === 'function') return window.CSS.escape(value);
    return String(value).replace(/["\\]/g, '\\$&');
  }

  // ----------------------------- accounts strip -----------------------------

  function renderAccounts() {
    const status = state.status;
    const strip = h('div', { class: 'cloud__accounts', role: 'group', 'aria-label': 'Connected cloud accounts' });
    if (!status) {
      strip.appendChild(h('span', { class: 'facet__count' }, 'Loading accounts…'));
      return strip;
    }
    if (!status.accounts.length) {
      strip.appendChild(h('span', { class: 'provider-row__hint' }, 'No cloud accounts connected yet.'));
    }
    for (const account of status.accounts) {
      const chip = h('button', {
        class: `provider-chip${state.accountFilter === account.id ? ' is-current' : ''}`,
        dataset: { provider: account.provider, focusKey: `account-${account.id}` },
        type: 'button',
        'aria-pressed': state.accountFilter === account.id ? 'true' : 'false',
        title: `${account.providerLabel} — ${account.email || account.displayName || 'connected'}`,
        onclick: () => {
          state.accountFilter = state.accountFilter === account.id ? null : account.id;
          state.filters = {};
          state.selection.clear();
          load();
        },
        oncontextmenu: (event) => {
          event.preventDefault();
          openAccountMenu(event.currentTarget, account);
        }
      },
        h('span', { class: 'provider-chip__mark', 'aria-hidden': 'true' }, ICON('cloud', 12)),
        h('span', { class: 'provider-chip__dot', dataset: { status: account.status }, 'aria-hidden': 'true' }),
        h('span', { class: 'provider-chip__label' }, account.email || account.displayName || account.providerLabel)
      );
      strip.appendChild(chip);
      const menu = h('button', {
        class: 'btn btn--quiet btn--icon',
        type: 'button',
        'aria-label': `Actions for ${account.email || account.providerLabel}`,
        onclick: (event) => openAccountMenu(event.currentTarget, account)
      }, ICON('ellipsis', 14));
      strip.appendChild(menu);
    }

    const spacer = h('span', { class: 'cloud__strip-spacer' });
    strip.appendChild(spacer);

    const add = h('button', {
      class: 'btn',
      type: 'button',
      onclick: () => openConnectSheet()
    }, ICON('plus', 13), 'Add account');
    strip.appendChild(add);

    const allAccounts = (status.providers || []).length;
    if (status.accounts.length < allAccounts) {
      strip.appendChild(h('span', { class: 'provider-row__hint' }, `${allAccounts - status.accounts.length} provider${allAccounts - status.accounts.length === 1 ? '' : 's'} available`));
    }
    return strip;
  }

  // -------------------------------- notices --------------------------------

  function renderNotices() {
    const wrap = h('div', { class: 'cloud__notices', 'aria-live': 'polite', dataset: { live: 'true' } });
    const status = state.status;
    if (state.error) {
      wrap.appendChild(h('div', { class: 'notice notice--warn', role: 'alert' },
        h('span', { class: 'notice__icon', 'aria-hidden': 'true' }, ICON('info', 14)),
        h('span', { class: 'notice__body' }, state.error),
        h('span', { class: 'notice__actions' },
          h('button', { class: 'btn btn--quiet', type: 'button', onclick: () => load() }, 'Retry')
        )
      ));
      return wrap;
    }
    if (!status) return wrap;

    const expired = status.accounts.filter((account) => account.status === 'expired' || account.status === 'error');
    if (expired.length) {
      const first = expired[0];
      wrap.appendChild(h('div', { class: 'notice notice--warn', role: 'alert' },
        h('span', { class: 'notice__icon', 'aria-hidden': 'true' }, ICON('info', 14)),
        h('span', { class: 'notice__body' },
          `${first.providerLabel} needs to be reconnected before Flipbook can sync it. ${first.lastError || ''}`.trim()),
        h('span', { class: 'notice__actions' },
          h('button', {
            class: 'btn', type: 'button',
            onclick: async () => {
              try {
                await api().reauthorize({ accountId: first.id });
                toast(`${first.providerLabel} reconnected.`);
                load();
              } catch (err) {
                toast(err.message || 'Reconnecting failed.');
              }
            }
          }, 'Reconnect')
        )
      ));
    }

    const running = status.sync && status.sync.running;
    if (running) {
      const phases = (status.sync.accounts || []).map((entry) => {
        const account = status.accounts.find((candidate) => candidate.id === entry.accountId);
        return `${account ? account.providerLabel : 'Account'}: ${entry.phase || 'working'}`;
      }).join(' · ');
      wrap.appendChild(h('div', { class: 'notice' },
        h('span', { class: 'notice__icon', 'aria-hidden': 'true' }, ICON('refresh', 14)),
        h('span', { class: 'notice__body' }, phases || 'Syncing cloud accounts…')
      ));
    }

    const partial = status.accounts.find((account) => account.lastRun && account.lastRun.status === 'partial');
    if (partial) {
      wrap.appendChild(h('div', { class: 'notice' },
        h('span', { class: 'notice__icon', 'aria-hidden': 'true' }, ICON('clock', 14)),
        h('span', { class: 'notice__body' },
          `${partial.providerLabel}: the last sync reached its time limit. It continues next time and nothing was skipped.`),
        h('span', { class: 'notice__actions' },
          h('button', { class: 'btn btn--quiet', type: 'button', onclick: () => syncAccount(partial.id, true) }, 'Continue now')
        )
      ));
    }

    if (status.conflicts.length) {
      wrap.appendChild(h('div', { class: 'notice' },
        h('span', { class: 'notice__icon', 'aria-hidden': 'true' }, ICON('info', 14)),
        h('span', { class: 'notice__body' },
          `${status.conflicts.length} document${status.conflicts.length === 1 ? '' : 's'} changed in the cloud after being downloaded. Flipbook has not overwritten anything.`),
        h('span', { class: 'notice__actions' },
          h('button', { class: 'btn btn--quiet', type: 'button', onclick: () => openConflictSheet() }, 'Review')
        )
      ));
    }

    if (status.stats && status.stats.duplicates > 0) {
      wrap.appendChild(h('div', { class: 'notice' },
        h('span', { class: 'notice__icon', 'aria-hidden': 'true' }, ICON('copy', 14)),
        h('span', { class: 'notice__body' },
          `${status.stats.duplicates} pair${status.stats.duplicates === 1 ? '' : 's'} of identical documents found across sources.`),
        h('span', { class: 'notice__actions' },
          h('button', { class: 'btn btn--quiet', type: 'button', onclick: () => openDuplicateSheet() }, 'Review')
        )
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
        placeholder: 'Search cloud documents',
        'aria-label': 'Search cloud documents',
        dataset: { focusKey: 'search' },
        oninput: (event) => {
          const value = event.target.value;
          state.query = value;
          clearTimeout(refreshTimer);
          refreshTimer = setTimeout(() => load({ quiet: true }), 150);
        }
      })
    );

    const group = h('select', {
      class: 'cloud__select',
      'aria-label': 'Group cloud documents by',
      onchange: (event) => {
        state.groupBy = event.target.value;
        render();
      }
    }, ...GROUP_OPTIONS.map(([value, label]) => h('option', { value, selected: state.groupBy === value }, label)));

    const sort = h('select', {
      class: 'cloud__select',
      'aria-label': 'Sort cloud documents',
      onchange: (event) => {
        state.sort = event.target.value;
        load({ quiet: true });
      }
    }, ...SORT_OPTIONS.map(([value, label]) => h('option', { value, selected: state.sort === value }, label)));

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

    const syncing = state.status && state.status.sync && state.status.sync.running;
    const syncButton = h('button', {
      class: 'btn',
      type: 'button',
      disabled: Boolean(syncing),
      onclick: () => syncAll(),
      title: syncing ? 'A sync is already running' : 'Sync every connected account'
    }, ICON(syncing ? 'refresh' : 'download', 13), syncing ? 'Syncing…' : 'Sync all');

    const clear = Object.keys(state.filters).length || state.query
      ? h('button', {
        class: 'btn btn--quiet',
        type: 'button',
        onclick: () => {
          state.filters = {};
          state.query = '';
          state.accountFilter = null;
          render();
          load();
        }
      }, 'Clear filters')
      : null;

    return h('div', { class: 'cloud__strip explorer-strip', role: 'toolbar', 'aria-label': 'Cloud document controls' },
      search, group, sort, order, h('span', { class: 'cloud__strip-spacer' }), views, clear, syncButton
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
    if (mode === 'folders' && state.treeAccountId != null && !state.tree) {
      loadTree(state.treeAccountId);
    }
    render();
  }

  // ---------------------------------- body ----------------------------------

  function renderBody() {
    const hasAccounts = state.status && state.status.accounts.length > 0;
    if (!hasAccounts && !state.loading) {
      return h('div', { class: 'cloud__body', dataset: { rail: 'hidden' } },
        h('div', { class: 'cloud__scroll explorer-scroll', role: 'region', 'aria-label': 'Cloud documents' },
          renderEmptyState())
      );
    }
    const body = h('div', { class: 'cloud__body', dataset: { rail: 'visible' } },
      renderRail(),
      h('div', { class: 'cloud__scroll explorer-scroll', role: 'region', 'aria-label': 'Cloud documents' },
        renderContent())
    );
    return body;
  }

  function renderEmptyState() {
    const configuration = (state.status && state.status.configuration) || PROVIDER_ORDER.map((id) => ({
      provider: id,
      label: providerLabel(id),
      configured: false,
      redirectUri: '',
      envVar: '',
      helpUrl: null
    }));

    const providers = h('div', { class: 'providers' },
      ...configuration.map((entry) => {
        const local = entry.provider === 'icloud' || entry.local;
        const configured = Boolean(entry.configured);
        const hint = local
          ? 'Reads the iCloud Drive folder on this Mac. No token, no account chooser, nothing is uploaded.'
          : configured
            ? 'Opens your browser to authorize Flipbook. Only this account is read.'
            : `Needs a client id (${entry.envVar}) and the redirect URI ${entry.redirectUri || 'shown in Settings'}.`;
        return h('div', { class: 'provider-row' },
          h('span', { class: 'provider-row__mark', 'aria-hidden': 'true' }, ICON('cloud', 16)),
          h('span', { class: 'provider-row__body' },
            h('span', { class: 'provider-row__name' }, entry.label),
            h('span', { class: 'provider-row__hint' }, hint),
            !configured && !local ? h('span', { class: 'provider-row__hint' },
              h('code', { class: 'provider-row__code' }, entry.envVar || ''),
              entry.redirectUri ? document.createTextNode(` · ${entry.redirectUri}`) : null
            ) : null
          ),
          h('span', { class: 'provider-row__actions' },
            entry.helpUrl && !configured && !local
              ? h('a', { class: 'btn btn--quiet', href: entry.helpUrl, target: '_blank', rel: 'noreferrer', referrerpolicy: 'no-referrer' }, 'Register')
              : null,
            h('button', {
              class: configured || local ? 'btn btn--primary' : 'btn',
              type: 'button',
              onclick: () => (configured || local ? connect(entry.provider) : openSetupSheet(entry))
            }, configured || local ? 'Connect' : 'Set up')
          )
        );
      })
    );

    return h('div', { class: 'empty' },
      h('div', { class: 'empty__inner' },
        h('span', { class: 'empty__icon', 'aria-hidden': 'true' }, ICON('cloud', 34)),
        h('h2', { class: 'empty__title' }, 'Your cloud library, without a copy of everything'),
        h('p', { class: 'empty__body' },
          'Flipbook shows documents from the accounts you connect here, and nothing else. Only metadata is indexed during a sync; a document’s bytes are downloaded when you open it, or when you ask to keep it offline.'),
        providers
      )
    );
  }

  function renderRail() {
    const rail = h('aside', { class: 'cloud__rail', 'aria-label': 'Cloud filters' });
    if (!state.status) return rail;
    const facets = state.facets || {};
    const groups = [
      ['Subject', 'subject', facets.subjects],
      ['Category', 'category', facets.categories],
      ['Subtopic', 'subcategory', facets.subtopics],
      ['Author', 'author', facets.authors],
      ['File type', 'format', facets.formats]
    ];
    for (const [title, key, entries] of groups) {
      rail.appendChild(facetGroup(title, key, entries || []));
    }
    if (state.tree && state.tree.length) {
      rail.appendChild(facetGroup('Provider folder', 'folder', flattenFolders(state.tree, 0).slice(0, 80)));
    }
    rail.appendChild(h('div', { class: 'rail__group' },
      h('h3', { class: 'rail__title' }, 'About these groups'),
      h('p', { class: 'rail__empty' },
        'Categories are Flipbook’s own index. Grouping never renames, moves or restructures a file in Google Drive, Dropbox, OneDrive or iCloud.')
    ));
    return rail;
  }

  function flattenFolders(nodes, depth) {
    const out = [];
    for (const node of nodes) {
      if (node.isFolder) {
        out.push({ value: node.path, count: countFolders(node), label: `${'  '.repeat(depth)}${node.name}` });
        if (node.children) out.push(...flattenFolders(node.children, depth + 1));
      }
    }
    return out;
  }

  function countFolders(node) {
    let count = 0;
    for (const child of node.children || []) {
      if (child.isFolder) count += countFolders(child);
      else count += 1;
    }
    return count;
  }

  function facetGroup(title, key, entries) {
    const current = state.filters[key];
    const group = h('div', { class: 'rail__group' },
      h('h3', { class: 'rail__title' }, title)
    );
    if (!entries.length) {
      group.appendChild(h('p', { class: 'rail__empty' }, 'None yet'));
      return group;
    }
    for (const entry of entries.slice(0, 40)) {
      const value = typeof entry === 'string' ? entry : entry.value;
      const count = typeof entry === 'string' ? null : entry.count;
      const label = typeof entry === 'string' ? entry : (entry.label || entry.value);
      group.appendChild(h('button', {
        class: 'facet',
        type: 'button',
        'aria-pressed': current === value ? 'true' : 'false',
        title: value,
        onclick: () => {
          if (state.filters[key] === value) delete state.filters[key];
          else state.filters[key] = value;
          load({ quiet: true });
        }
      },
        h('span', { class: 'facet__name' }, String(label)),
        count != null ? h('span', { class: 'facet__count' }, String(count)) : null
      ));
    }
    return group;
  }

  function renderContent() {
    if (state.loading && !state.rows.length) {
      return h('div', { class: 'cloud-grid explorer-grid' },
        ...Array.from({ length: 8 }, () => h('div', { class: 'skeleton skeleton--card' }))
      );
    }
    if (state.viewMode === 'graph') return renderGraph();
    if (state.viewMode === 'folders') return renderFolders();

    const rows = state.rows;
    if (!rows.length) {
      return h('div', { class: 'empty explorer-empty' },
        h('div', { class: 'empty__inner' },
          h('span', { class: 'empty__icon', 'aria-hidden': 'true' }, ICON('search', 28)),
          h('h2', { class: 'empty__title' }, 'No cloud documents match'),
          h('p', { class: 'empty__body' },
            state.status && state.status.accounts.length
              ? 'Try a different filter, or sync the account again. A new file may not have been indexed yet.'
              : 'Connect an account to see its documents here.'),
          h('div', { class: 'empty__actions' },
            h('button', {
              class: 'btn', type: 'button', onclick: () => {
                state.filters = {};
                state.query = '';
                render();
                load();
              }
            }, 'Clear filters'),
            h('button', { class: 'btn btn--primary', type: 'button', onclick: () => syncAll() }, 'Sync now')
          )
        )
      );
    }

    if (state.groupBy && state.groupBy !== 'none') {
      return renderGrouped(rows);
    }
    return state.viewMode === 'grid' ? renderGrid(rows) : renderList(rows);
  }

  function groupKey(row) {
    switch (state.groupBy) {
      case 'subject': return row.subject || 'No subject';
      case 'category': return row.category || 'No category';
      case 'subcategory': return row.subcategory || 'No subtopic';
      case 'author': return row.author || 'Unknown author';
      case 'format': return (row.format || 'pdf').toUpperCase();
      case 'folder': return row.cloud ? (row.cloud.folder || '/') : 'Not in a provider folder';
      case 'status':
        if (row.offline_copy_path) return 'Available offline';
        if (!row.last_opened_at) return 'Unread';
        if (row.page_count && Number(row.last_page) >= Number(row.page_count)) return 'Finished';
        return 'In progress';
      case 'recent': {
        const when = Date.parse(row.last_opened_at || row.modified_at || row.created_at || 0);
        if (!Number.isFinite(when)) return 'Never opened';
        const days = Math.floor((Date.now() - when) / 86400000);
        if (days <= 0) return 'Today';
        if (days <= 7) return 'This week';
        if (days <= 30) return 'This month';
        return 'Older';
      }
      default: return 'Documents';
    }
  }

  function renderGrouped(rows) {
    const groups = new Map();
    for (const row of rows) {
      const key = groupKey(row);
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(row);
    }
    const wrap = h('div');
    for (const [key, groupRows] of groups) {
      wrap.appendChild(h('section', { 'aria-labelledby': `group-${cssEscape(key)}` },
        h('h2', {
          class: 'rail__title',
          id: `group-${cssEscape(key)}`,
          style: { padding: 'var(--space-3) 0 var(--space-1)', color: 'var(--fg-secondary)' }
        }, `${key} · ${groupRows.length}`),
        state.viewMode === 'grid' ? renderGrid(groupRows) : renderList(groupRows)
      ));
    }
    return wrap;
  }

  // ---------------------------------- grid ----------------------------------

  function renderGrid(rows) {
    const grid = h('div', { class: 'cloud-grid explorer-grid', role: 'list' });
    for (const row of rows) {
      const selected = state.selection.has(row.id);
      const card = h('button', {
        class: `card${selected ? ' is-selected' : ''}`,
        type: 'button',
        role: 'listitem',
        'aria-pressed': selected ? 'true' : 'false',
        'aria-label': `${row.title}. ${row.cloud ? row.cloud.providerLabel + ', ' + row.cloud.path : 'cloud document'}`,
        dataset: { bookId: String(row.id), focusKey: `book-${row.id}` },
        onclick: (event) => {
          if (event.metaKey || event.ctrlKey || event.shiftKey) {
            toggleSelection(row.id, true);
            return;
          }
          openRow(row);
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
          row.cloud ? h('span', { class: 'card__path', title: row.cloud.path }, row.cloud.path) : null,
          h('span', { class: 'card__footer' },
            sourceBadge(row.cloud ? row.cloud.provider : 'local', row.cloud ? row.cloud.providerLabel : 'On this Mac'),
            availabilityBadge(row),
            row.page_count ? h('span', { class: 'badge' }, `${row.page_count} pp`) : null
          )
        )
      );
      grid.appendChild(card);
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
          openRow(row);
        },
        oncontextmenu: (event) => {
          event.preventDefault();
          openRowMenu(event.currentTarget, row);
        }
      },
        iconEl('doc', 14),
        h('span', { class: 'row__main' },
          h('span', { class: 'row__title' }, row.title || 'Untitled'),
          h('span', { class: 'row__sub' },
            [row.author || 'Unknown author', row.cloud ? row.cloud.path : null].filter(Boolean).join(' · '))
        ),
        h('span', { class: 'row__cell' }, row.page_count ? `${row.page_count} pp` : ''),
        h('span', { class: 'row__cell' }, relativeTime(row.last_opened_at)),
        h('span', { class: 'cloud__strip', style: { border: 0, background: 'transparent', padding: 0, gap: '4px' } },
          sourceBadge(row.cloud ? row.cloud.provider : 'local', row.cloud ? row.cloud.providerLabel : 'On this Mac'),
          availabilityBadge(row)
        )
      ));
    }
    return list;
  }

  // --------------------------------- folders --------------------------------

  function renderFolders() {
    if (!state.status || !state.status.accounts.length) return renderEmptyState();
    const accounts = state.status.accounts;
    const accountId = state.treeAccountId != null ? state.treeAccountId : accounts[0].id;
    if (state.treeAccountId !== accountId && !state.tree) loadTree(accountId);
    const wrap = h('div', { class: 'tree', role: 'tree', 'aria-label': 'Provider folders' });
    if (!state.tree) {
      wrap.appendChild(h('p', { class: 'rail__empty' }, 'Loading the provider folder tree…'));
      return wrap;
    }
    for (const account of accounts) {
      wrap.appendChild(h('button', {
        class: 'tree__node',
        type: 'button',
        role: 'treeitem',
        'aria-expanded': state.treeAccountId === account.id ? 'true' : 'false',
        onclick: () => loadTree(account.id)
      },
        h('span', { class: 'tree__twisty', 'aria-hidden': 'true' }, ICON('folder', 12)),
        h('span', { class: 'tree__name' }, `${account.providerLabel}${account.email ? ` — ${account.email}` : ''}`),
        h('span', { class: 'tree__count' }, `${account.documents || 0}`)
      ));
      if (state.treeAccountId === account.id) {
        for (const node of state.tree) wrap.appendChild(renderTreeNode(node, 1));
      }
    }
    return wrap;
  }

  function renderTreeNode(node, depth) {
    const key = `${node.accountId}:${node.remoteId}`;
    const open = state.expanded.has(key);
    const pad = { paddingLeft: `${depth * 14 + 8}px` };
    if (node.isFolder) {
      const fragment = h('div');
      fragment.appendChild(h('button', {
        class: 'tree__node',
        type: 'button',
        role: 'treeitem',
        'aria-expanded': open ? 'true' : 'false',
        style: pad,
        onclick: () => {
          if (open) state.expanded.delete(key);
          else state.expanded.add(key);
          render();
        }
      },
        h('span', { class: 'tree__twisty', 'aria-hidden': 'true' }, open ? ICON('xmark', 10) : ICON('folder', 12)),
        h('span', { class: 'tree__name' }, node.name),
        h('span', { class: 'tree__count' }, String(countFolders(node)))
      ));
      if (open) {
        for (const child of node.children || []) fragment.appendChild(renderTreeNode(child, depth + 1));
      }
      return fragment;
    }
    const row = state.rows.find((candidate) => candidate.cloud && candidate.cloud.itemId === node.id);
    return h('button', {
      class: 'tree__node',
      type: 'button',
      role: 'treeitem',
      style: pad,
      dataset: { kind: 'doc' },
      onclick: () => row && openRow(row)
    },
      h('span', { class: 'tree__twisty', 'aria-hidden': 'true' }, ICON('doc', 12)),
      h('span', { class: 'tree__name' }, node.name),
      h('span', { class: 'tree__count' }, node.sizeBytes ? formatBytes(node.sizeBytes) : '')
    );
  }

  // --------------------------------- graph ----------------------------------

  function renderGraph() {
    const wrap = h('div', { class: 'cloud__graph', style: { height: '100%', minHeight: '420px' } });
    if (!window.KnowledgeGraph || typeof window.KnowledgeGraph.mount !== 'function') {
      wrap.appendChild(h('div', { class: 'empty' },
        h('div', { class: 'empty__inner' },
          h('span', { class: 'empty__icon', 'aria-hidden': 'true' }, ICON('compass', 30)),
          h('h2', { class: 'empty__title' }, 'The shared graph engine is not loaded'),
          h('p', { class: 'empty__body' },
            'The Cloud knowledge graph uses the same engine as the Offline graph. Flipbook could not find it in this build, so it is not drawing a second, different graph here.')
        )
      ));
      return wrap;
    }
    Promise.resolve().then(() => {
      if (!mounted || state.viewMode !== 'graph' || !wrap.isConnected) return;
      destroyGraph();
      try {
        graphHandle = window.KnowledgeGraph.mount(wrap, { scope: 'cloud', mode: 'graph', embedded: true });
      } catch (err) {
        toast(err.message || 'The knowledge graph could not be drawn.');
      }
    });
    const legend = h('div', { class: 'card__footer', style: { padding: 'var(--space-2) 0' } });
    for (const entry of [{ id: 'google-drive', label: 'Google Drive' }, { id: 'dropbox', label: 'Dropbox' }, { id: 'onedrive', label: 'OneDrive' }, { id: 'icloud', label: 'iCloud Drive' }]) {
      legend.appendChild(sourceBadge(entry.id, entry.label));
    }
    wrap.appendChild(legend);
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

  /**
   * Hand a prepared row to whichever opener the host provides. The Explorer
   * shell's API takes the row and routes it through the library's own open path
   * (so tabs, split view and the reader all behave as usual); the standalone
   * contract takes a book id. Both are supported so the section works inside
   * the shell and in a test harness without a second open implementation.
   */
  function openInHost(row, bookId = row.id) {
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

  async function openRow(row) {
    const bridge = api();
    if (!bridge) return;
    try {
      if (row.offline_copy_path) {
        if (!openInHost(row)) toast('The reader is not available in this window.');
        return;
      }
      announce(`Downloading ${row.title}…`);
      state.downloads.set(row.id, { phase: 'starting', percent: 0 });
      render();
      const result = await bridge.open({ bookId: row.id });
      state.downloads.delete(row.id);
      if (result && result.path) {
        if (!openInHost(row)) toast('The document is ready, but the reader is not available.');
      }
      load({ quiet: true });
    } catch (err) {
      state.downloads.delete(row.id);
      render();
      if (err.code === 'no-bytes') {
        openPlaceholderSheet(row, err);
      } else {
        toast(err.message || 'The document could not be downloaded.');
      }
    }
  }

  function openPlaceholderSheet(row, err) {
    openSheet({
      title: 'Not downloaded on this Mac',
      body: [
        h('p', { class: 'provider-row__hint' }, err.message),
        row.cloud ? h('p', { class: 'provider-row__hint' }, `iCloud path: ${row.cloud.path}`) : null
      ].filter(Boolean),
      actions: [
        { label: 'Close', run: closeSheet },
        {
          label: 'Try again',
          primary: true,
          run: () => {
            closeSheet();
            openRow(row);
          }
        }
      ]
    });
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

  async function syncAccount(accountId, full = false) {
    try {
      await api().sync({ accountId, full });
      toast('Sync finished.');
      load({ quiet: true });
    } catch (err) {
      toast(err.code === 'rate-limited' ? err.message : `Sync failed: ${err.message}`);
      load({ quiet: true });
    }
  }

  async function syncAll() {
    try {
      announce('Starting a sync for every connected account…');
      await api().syncAll({ full: false });
      announce('Sync finished.');
      load({ quiet: true });
    } catch (err) {
      toast(err.message || 'The sync could not start.');
      load({ quiet: true });
    }
  }

  function openRowMenu(anchor, row) {
    const items = [
      { label: 'Open', run: () => openRow(row) },
      row.offline_copy_path
        ? { label: 'Remove offline copy', run: () => removeOffline(row) }
        : { label: 'Download for offline', run: () => pin(row) },
      { label: 'Reveal in cloud folder', run: () => revealFolder(row) }
    ];
    openMenu(anchor, items);
  }

  async function pin(row) {
    try {
      state.downloads.set(row.id, { phase: 'starting', percent: 0 });
      render();
      await api().pin({ bookId: row.id });
      state.downloads.delete(row.id);
      toast(`${row.title} is available offline.`);
      load({ quiet: true });
    } catch (err) {
      state.downloads.delete(row.id);
      render();
      toast(err.message || 'The download failed.');
    }
  }

  async function removeOffline(row) {
    try {
      await api().unpin({ bookId: row.id });
      toast('The offline copy was removed. The cloud document is untouched.');
      load({ quiet: true });
    } catch (err) {
      toast(err.message || 'The offline copy could not be removed.');
    }
  }

  function revealFolder(row) {
    if (!row.cloud) return;
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(row.cloud.path).then(
        () => toast('Cloud path copied.'),
        () => toast(row.cloud.path)
      );
    } else {
      toast(row.cloud.path);
    }
  }

  function openAccountMenu(anchor, account) {
    openMenu(anchor, [
      { label: 'Sync now', run: () => syncAccount(account.id) },
      { label: 'Full re-scan', run: () => syncAccount(account.id, true) },
      { label: account.writeEnabled ? 'Switch to reading only' : 'Allow uploads', run: () => toggleWrite(account) },
      { label: 'Reconnect…', run: () => reconnect(account) },
      { separator: true },
      { label: 'Disconnect…', danger: true, run: () => confirmDisconnect(account) }
    ]);
  }

  async function toggleWrite(account) {
    try {
      await api().setWrite({ accountId: account.id, enabled: !account.writeEnabled });
      toast(account.writeEnabled ? 'This account is now reading only.' : 'Uploads are now allowed for this account.');
      load({ quiet: true });
    } catch (err) {
      toast(err.message || 'The permission change failed.');
    }
  }

  async function reconnect(account) {
    try {
      await api().reauthorize({ accountId: account.id });
      toast(`${account.providerLabel} reconnected.`);
      load({ quiet: true });
    } catch (err) {
      toast(err.message || 'Reconnecting failed.');
    }
  }

  function confirmDisconnect(account) {
    openSheet({
      title: `Disconnect ${account.providerLabel}?`,
      body: [
        h('p', { class: 'provider-row__hint' },
          'Flipbook will forget the access token and stop syncing this account. Documents already in your library stay, with their notes and reading positions. Nothing is deleted or moved in the cloud, and no local file is touched.'),
        h('p', { class: 'provider-row__hint' }, account.email || account.displayName || '')
      ],
      actions: [
        { label: 'Cancel', run: closeSheet },
        {
          label: 'Disconnect',
          danger: true,
          primary: true,
          run: async () => {
            closeSheet();
            try {
              await api().disconnect({ accountId: account.id });
              toast(`${account.providerLabel} disconnected.`);
              load();
            } catch (err) {
              toast(err.message || 'Disconnecting failed.');
            }
          }
        }
      ]
    });
  }

  // ------------------------------- connect flow -----------------------------

  async function connect(provider) {
    try {
      announce(`Waiting for the browser to authorize ${providerLabel(provider)}…`);
      await api().connect({ provider, write: false });
      toast(`${providerLabel(provider)} connected. The first index is running.`);
      announce('Account connected. Indexing.');
      load();
    } catch (err) {
      if (err.code === 'not-configured') {
        const setup = providerSetup(provider);
        if (setup) openSetupSheet(setup);
        else toast(err.message);
        return;
      }
      toast(err.message || 'The account could not be connected.');
      announce('Connection did not complete.');
    }
  }

  function openConnectSheet() {
    const configuration = (state.status && state.status.configuration) || [];
    openSheet({
      title: 'Add a cloud account',
      body: [
        h('p', { class: 'provider-row__hint' },
          'Flipbook only reads the account you choose here. Authorization happens in your browser; the token is stored in the macOS Keychain and never reaches this window.'),
        h('div', { class: 'providers' },
          ...configuration.map((entry) => h('div', { class: 'provider-row' },
            h('span', { class: 'provider-row__mark', 'aria-hidden': 'true' }, ICON('cloud', 16)),
            h('span', { class: 'provider-row__body' },
              h('span', { class: 'provider-row__name' }, entry.label),
              h('span', { class: 'provider-row__hint' },
                entry.local
                  ? 'Reads the iCloud Drive folder on this Mac. No token involved.'
                  : entry.configured
                    ? 'Ready to connect.'
                    : `Needs a client id (${entry.envVar}).`)
            ),
            h('span', { class: 'provider-row__actions' },
              h('button', {
                class: 'btn',
                type: 'button',
                onclick: () => {
                  closeSheet();
                  if (entry.local || entry.configured) connect(entry.provider);
                  else openSetupSheet(entry);
                }
              }, entry.local || entry.configured ? 'Connect' : 'Set up')
            )
          ))
        )
      ],
      actions: [{ label: 'Done', run: closeSheet }]
    });
  }

  function openSetupSheet(entry) {
    const input = h('input', {
      class: 'cloud__select',
      type: 'text',
      placeholder: entry.provider === 'onedrive' ? 'Application (client) ID' : 'Client ID / App key',
      'aria-label': `${entry.label} client id`,
      style: { width: '100%' }
    });
    openSheet({
      title: `Set up ${entry.label}`,
      body: [
        h('p', { class: 'provider-row__hint' },
          'Flipbook uses a public OAuth client with PKCE. There is no client secret to paste, and none is stored.'),
        h('p', { class: 'provider-row__hint' },
          'Register a desktop app with the provider, then paste its client id here. Use this exact redirect URI:'),
        h('code', { class: 'provider-row__code' }, entry.redirectUri || 'http://127.0.0.1:53682/oauth/callback'),
        input,
        entry.envVar ? h('p', { class: 'provider-row__hint' }, `Advanced: the same value can come from ${entry.envVar}.`) : null
      ].filter(Boolean),
      actions: [
        { label: 'Cancel', run: closeSheet },
        {
          label: 'Save client id',
          primary: true,
          run: async () => {
            try {
              await api().configure({ provider: entry.provider, clientId: input.value.trim() });
              closeSheet();
              toast('Client id saved. Choose Connect to authorize.');
              load({ quiet: true });
            } catch (err) {
              toast(err.message || 'That client id was not accepted.');
            }
          }
        }
      ]
    });
  }

  // -------------------------------- conflicts -------------------------------

  function openConflictSheet() {
    const conflicts = (state.status && state.status.conflicts) || [];
    const body = conflicts.length
      ? conflicts.map((conflict) => h('div', { class: 'conflict' },
        h('span', { class: 'conflict__title' }, conflict.itemName || `Document ${conflict.bookId || ''}`),
        h('dl', { class: 'conflict__facts' },
          h('dt', { class: 'conflict__key' }, 'Kind'),
          h('dd', null, conflict.kind),
          h('dt', { class: 'conflict__key' }, 'Cloud path'),
          h('dd', null, conflict.itemPath || 'unknown'),
          h('dt', { class: 'conflict__key' }, 'Detected'),
          h('dd', null, relativeTime(conflict.detectedAt)),
          h('dt', { class: 'conflict__key' }, 'Local copy'),
          h('dd', null, conflict.localValue && conflict.localValue.downloadedAt
            ? `downloaded ${relativeTime(conflict.localValue.downloadedAt)}`
            : 'no local copy recorded'),
          h('dt', { class: 'conflict__key' }, 'Cloud revision'),
          h('dd', null, conflict.remoteValue && conflict.remoteValue.modifiedAt
            ? `modified ${relativeTime(conflict.remoteValue.modifiedAt)}`
            : 'unknown')
        ),
        h('span', { class: 'conflict__actions' },
          h('button', {
            class: 'btn', type: 'button',
            onclick: () => resolveConflict(conflict, 'keep-local')
          }, 'Keep local copy'),
          h('button', {
            class: 'btn', type: 'button',
            onclick: () => resolveConflict(conflict, 'keep-remote')
          }, 'Use cloud version'),
          h('button', {
            class: 'btn', type: 'button',
            onclick: () => confirmKeepBoth(conflict)
          }, 'Keep both…')
        )
      ))
      : [h('p', { class: 'provider-row__hint' }, 'There are no open conflicts.')];

    openSheet({
      title: 'Cloud conflicts',
      body: [
        h('p', { class: 'provider-row__hint' },
          'Flipbook never overwrites a cloud file to resolve a disagreement. Choose what should happen to each document.'),
        ...body
      ],
      actions: [{ label: 'Close', run: closeSheet }]
    });
  }

  function confirmKeepBoth(conflict) {
    const name = `${(conflict.itemName || 'document').replace(/\.(pdf|epub)$/i, '')} (local copy).pdf`;
    openSheet({
      title: 'Upload the local copy?',
      body: [
        h('p', { class: 'provider-row__hint' },
          'This uploads your local copy to the same cloud folder under a new name. The existing cloud file is not replaced. This needs an account connected with upload permission.'),
        h('p', { class: 'provider-row__code' }, name)
      ],
      actions: [
        { label: 'Cancel', run: () => openConflictSheet() },
        {
          label: 'Upload',
          primary: true,
          run: async () => {
            try {
              await api().resolveConflict({ conflictId: conflict.id, resolution: 'keep-both', confirmUpload: true, name });
              closeSheet();
              toast('The local copy was uploaded.');
              load({ quiet: true });
            } catch (err) {
              toast(err.message || 'The upload failed.');
            }
          }
        }
      ]
    });
  }

  async function resolveConflict(conflict, resolution) {
    try {
      await api().resolveConflict({ conflictId: conflict.id, resolution });
      toast(resolution === 'keep-remote'
        ? 'The cloud version will be downloaded the next time you open it.'
        : 'The conflict was closed. Nothing was overwritten.');
      load({ quiet: true });
    } catch (err) {
      toast(err.message || 'The conflict could not be resolved.');
    }
  }

  function openDuplicateSheet() {
    const duplicates = (state.status && state.status.duplicates) || [];
    const body = duplicates.length
      ? duplicates.map((pair) => h('div', { class: 'dup' },
        h('span', { class: 'dup__title' }, pair.primary && pair.primary.title || 'Document'),
        h('span', { class: 'dup__paths' },
          h('span', null, `A: ${pair.primary && pair.primary.path}`),
          h('span', null, `B: ${pair.duplicate && pair.duplicate.path}`),
          h('span', null, `${pair.reason} · confidence ${Math.round((pair.confidence || 1) * 100)}%`)
        ),
        h('span', null,
          h('button', {
            class: 'btn btn--quiet',
            type: 'button',
            onclick: async () => {
              try {
                await api().dismissDuplicate({ id: pair.id });
                toast('The pair was dismissed. Both documents are still in the library.');
                load({ quiet: true });
                closeSheet();
              } catch (err) {
                toast(err.message || 'The pair could not be dismissed.');
              }
            }
          }, 'Dismiss')
        )
      ))
      : [h('p', { class: 'provider-row__hint' }, 'No duplicate pairs are recorded.')];

    openSheet({
      title: 'Duplicate documents',
      body: [
        h('p', { class: 'provider-row__hint' },
          'A pair is recorded only when the bytes are identical. Both documents remain in the library; the All Files view shows them as one entry with two sources.'),
        ...body
      ],
      actions: [{ label: 'Close', run: closeSheet }]
    });
  }

  // --------------------------------- sheets --------------------------------

  function openSheet({ title, body, actions }) {
    closeSheet();
    const titleId = `sheet-${Math.random().toString(36).slice(2, 8)}`;
    const sheetEl = h('div', { class: 'sheet', role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': titleId },
      h('div', { class: 'sheet__head' },
        h('h2', { class: 'sheet__title', id: titleId }, title),
        h('button', { class: 'btn btn--quiet btn--icon', type: 'button', 'aria-label': 'Close', onclick: closeSheet }, ICON('xmark', 14))
      ),
      h('div', { class: 'sheet__body' }, ...body),
      h('div', { class: 'sheet__foot' },
        ...(actions || []).map((action) => h('button', {
          class: `btn${action.primary ? ' btn--primary' : ''}${action.danger ? ' btn--danger' : ''}`,
          type: 'button',
          onclick: () => action.run()
        }, action.label))
      )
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
        position: 'fixed',
        zIndex: 'var(--z-popup)',
        minWidth: '180px',
        padding: '4px',
        border: '1px solid var(--border-hairline)',
        borderRadius: 'var(--radius-lg)',
        background: 'var(--bg-elevated)',
        boxShadow: 'var(--shadow-panel)'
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
        style: { color: item.danger ? 'var(--danger)' : '' },
        onclick: () => {
          menu.remove();
          item.run();
        }
      }, h('span', { class: 'facet__name' }, item.label)));
    }
    document.body.appendChild(menu);
    const rect = anchor.getBoundingClientRect();
    const width = menu.offsetWidth || 180;
    const left = Math.min(rect.left, window.innerWidth - width - 8);
    const top = Math.min(rect.bottom + 4, window.innerHeight - menu.offsetHeight - 8);
    menu.style.left = `${Math.max(8, left)}px`;
    menu.style.top = `${Math.max(8, top)}px`;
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
    const cards = Array.from(hostEl.querySelectorAll('[data-book-id]'));
    if (!cards.length) return;
    const index = cards.indexOf(target);
    if (event.key === 'ArrowDown' || event.key === 'ArrowRight') {
      event.preventDefault();
      const next = cards[Math.min(cards.length - 1, index + 1)] || cards[0];
      next.focus();
    } else if (event.key === 'ArrowUp' || event.key === 'ArrowLeft') {
      event.preventDefault();
      const prev = cards[Math.max(0, index - 1)] || cards[cards.length - 1];
      prev.focus();
    } else if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'a') {
      event.preventDefault();
      for (const card of cards) state.selection.add(Number(card.dataset.bookId));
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
      if (payload.phase === 'failed' && payload.error) {
        toast(payload.error.message || 'A download failed.');
      }
      scheduleRefresh();
      return;
    }
    if (type === 'cloud:sync' || type === 'cloud:sync-page' || type === 'cloud:sync-complete' || type === 'cloud:sync-error' || type === 'cloud:account' || type === 'cloud:conflict') {
      scheduleRefresh();
    }
  }

  function scheduleRefresh() {
    if (!mounted) return;
    clearTimeout(refreshTimer);
    refreshTimer = setTimeout(() => {
      if (!mounted) return;
      load({ quiet: true });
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
    state.viewMode = (initialMode && VIEW_MODES.some((mode) => mode.id === initialMode)) ? initialMode : 'grid';
    state.filters = ctx.filters && typeof ctx.filters === 'object' ? { ...ctx.filters } : state.filters;

    hostEl.classList.add('cloud');
    hostEl.setAttribute('data-explorer-section', 'cloud');
    hostEl.addEventListener('keydown', onKeyDown);

    const bridge = api();
    if (bridge && typeof bridge.onEvent === 'function') unsubscribe = bridge.onEvent(onCloudEvent);
    load();
    return { destroy, refresh: () => load(), openDocument: (id) => openRow({ id }) };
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

  function refresh() {
    return load({ quiet: true });
  }

  // ---------------------------------------------------------------------------
  // Open hook.
  //
  // A cloud document is a normal book row, so every surface in the app (library
  // grid, tabs, graph, search) reaches the reader through Reader.openBook. When
  // that row has no local copy yet, the reader's stream path would ask the share
  // link loader for a `cloud://` URL. This wrapper closes that gap once, for
  // every surface: ask the main process to prepare the document (which
  // downloads it through its authenticated adapter), then hand the book id to
  // the untouched original opener, which now finds an offline copy.
  //
  // It is installed here because this module is loaded with the feature and
  // owns the cloud open semantics; it does not alter any existing function's
  // behaviour for local books.
  // ---------------------------------------------------------------------------
  function installOpenHook() {
    const reader = window.Reader;
    if (!reader || typeof reader.openBook !== 'function' || reader.__cloudHooked) return false;
    const original = reader.openBook.bind(reader);
    const wrapped = async function openBookWithCloud(bookId, ...rest) {
      const bridge = window.flipbookCloud;
      if (bridge && typeof bridge.prepareOpen === 'function') {
        try {
          const prepared = await bridge.prepareOpen({ bookId });
          if (prepared && prepared.unavailable) {
            toast(prepared.reason || 'That document is no longer available.');
            return false;
          }
          if (prepared && prepared.cloud && !prepared.path) {
            toast('That document could not be downloaded.');
            return false;
          }
        } catch (err) {
          console.warn('Cloud prepareOpen error (falling back to direct open):', err);
        }
      }
      return original(bookId, ...rest);
    };
    wrapped.__cloudHooked = true;
    reader.openBook = wrapped;
    return true;
  }

  if (!installOpenHook()) {
    // viewer.js may load after this file; one deferred attempt is enough.
    setTimeout(installOpenHook, 0);
  }

  window.CloudExplorer = { mount, destroy, refresh, openDocument: (id) => openRow({ id }) };

  function register() {
    if (window.ExplorerShell && typeof window.ExplorerShell.registerSection === 'function') {
      window.ExplorerShell.registerSection('cloud', {
        mount: (host, context) => window.CloudExplorer.mount(host, context),
        destroy: () => window.CloudExplorer.destroy()
      });
      return true;
    }
    return false;
  }

  if (!register()) {
    // The shell may be loaded after this script; one retry is enough and does
    // not leave a timer running if the shell never appears.
    setTimeout(register, 0);
  }
})();
