/* ============================================================================
   Journal Intelligent Organization Workspace.

   Five complementary views over the user's notebooks:
     1. Semantic AI Search across all journals
     2. Auto-Tagging & Smart Collections
     3. AI Mind Map & Concept Tree (interactive SVG)
     4. Chronological Knowledge Timeline
     5. Duplicate & Related Notes Detector (Compare & Link)

   Exported as `window.JournalOrganizeView = { create(opts) }`.
   ========================================================================== */
(() => {
  'use strict';

  const TABS = [
    { id: 'search', label: 'Semantic Search' },
    { id: 'collections', label: 'Smart Collections' },
    { id: 'mindmap', label: 'Mind Map' },
    { id: 'timeline', label: 'Timeline' },
    { id: 'duplicates', label: 'Duplicates & Related' }
  ];

  const STYLE_ID = 'jorg-workspace-styles';

  function injectStyles() {
    if (typeof document === 'undefined' || document.getElementById(STYLE_ID)) return;
    const style = document.createElement('style');
    style.id = STYLE_ID;
    style.textContent = `
      .jorg {
        display: flex;
        flex-direction: column;
        gap: 16px;
        color: var(--fg-primary);
        min-height: 0;
      }
      .jorg__header {
        display: flex;
        align-items: flex-end;
        justify-content: space-between;
        gap: 16px;
        flex-wrap: wrap;
      }
      .jorg__title {
        margin: 0;
        font-size: 20px;
        font-weight: 600;
        letter-spacing: -0.01em;
        color: var(--fg-primary);
      }
      .jorg__subtitle {
        margin: 4px 0 0;
        font-size: 12.5px;
        color: var(--fg-secondary);
      }
      .jorg__tabs {
        display: flex;
        align-items: center;
        gap: 6px;
        flex-wrap: wrap;
        border-bottom: 1px solid var(--border-hairline);
        padding-bottom: 10px;
      }
      .jorg__tab {
        height: var(--control-sm, 30px);
        padding: 0 12px;
        border-radius: 8px;
        border: 1px solid transparent;
        background: transparent;
        color: var(--fg-secondary);
        font: inherit;
        font-size: 12.5px;
        font-weight: 500;
        cursor: pointer;
        transition: background var(--duration-fast, 120ms) var(--ease-out, ease),
                    color var(--duration-fast, 120ms) var(--ease-out, ease),
                    border-color var(--duration-fast, 120ms) var(--ease-out, ease);
      }
      .jorg__tab:hover {
        background: var(--bg-hover);
        color: var(--fg-primary);
      }
      .jorg__tab.is-active {
        background: var(--bg-elevated);
        border-color: var(--border-strong);
        color: var(--fg-primary);
        font-weight: 600;
      }
      .jorg__status {
        font-size: 12px;
        color: var(--fg-secondary);
        padding: 8px 12px;
        border-radius: 8px;
        background: var(--bg-raised);
        border: 1px solid var(--border-hairline);
      }
      .jorg__status[hidden] { display: none; }
      .jorg__status--error {
        color: var(--danger);
        border-color: var(--danger-subtle);
      }
      .jorg__toolbar {
        display: flex;
        align-items: center;
        gap: 10px;
        flex-wrap: wrap;
      }
      .jorg__grow {
        flex: 1 1 220px;
        min-width: 180px;
      }
      .jorg__select {
        min-width: 160px;
        max-width: 240px;
        cursor: pointer;
      }
      .jorg__list {
        display: flex;
        flex-direction: column;
        gap: 10px;
      }
      .jorg__grid {
        display: grid;
        grid-template-columns: repeat(auto-fill, minmax(260px, 1fr));
        gap: 14px;
      }
      .jorg__card {
        display: flex;
        flex-direction: column;
        gap: 8px;
        padding: 14px 16px;
        border-radius: 12px;
        background: var(--bg-raised);
        border: 1px solid var(--border-hairline);
        transition: border-color var(--duration-fast, 120ms) var(--ease-out, ease),
                    background var(--duration-fast, 120ms) var(--ease-out, ease);
      }
      .jorg__card--clickable {
        cursor: pointer;
      }
      .jorg__card--clickable:hover {
        border-color: var(--border-strong);
        background: var(--bg-elevated);
      }
      .jorg__card-head {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 10px;
      }
      .jorg__card-title {
        margin: 0;
        font-size: 14px;
        font-weight: 600;
        color: var(--fg-primary);
      }
      .jorg__card-meta {
        font-size: 11.5px;
        color: var(--fg-secondary);
      }
      .jorg__excerpt {
        margin: 0;
        font-size: 12.5px;
        line-height: 1.5;
        color: var(--fg-secondary);
      }
      .jorg__badge {
        display: inline-flex;
        align-items: center;
        padding: 2px 8px;
        border-radius: 999px;
        font-size: 11px;
        font-weight: 600;
        background: var(--accent-soft, rgba(99, 102, 241, 0.14));
        color: var(--accent);
        white-space: nowrap;
      }
      .jorg__tags {
        display: flex;
        flex-wrap: wrap;
        gap: 6px;
      }
      .jorg__tag {
        display: inline-flex;
        align-items: center;
        padding: 2px 8px;
        border-radius: 6px;
        font-size: 11px;
        background: var(--bg-elevated);
        border: 1px solid var(--border-hairline);
        color: var(--fg-secondary);
      }
      .jorg__empty {
        padding: 36px 24px;
        border-radius: 12px;
        border: 1px dashed var(--border-soft);
        text-align: center;
        color: var(--fg-secondary);
        font-size: 13px;
      }
      .jorg__collection-items {
        display: flex;
        flex-direction: column;
        gap: 4px;
        margin-top: 4px;
      }
      .jorg__collection-item {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 8px;
        padding: 6px 8px;
        border-radius: 8px;
        border: 1px solid transparent;
        background: transparent;
        color: var(--fg-primary);
        font: inherit;
        font-size: 12px;
        text-align: left;
        cursor: pointer;
      }
      .jorg__collection-item:hover {
        background: var(--bg-hover);
        border-color: var(--border-hairline);
      }
      .jorg__mindmap-wrap {
        border: 1px solid var(--border-hairline);
        border-radius: 12px;
        background: var(--bg-raised);
        overflow: auto;
        min-height: 320px;
        max-height: 480px;
      }
      .jorg__mindmap-svg {
        display: block;
        width: 100%;
        min-width: 640px;
        height: 380px;
      }
      .jorg__mm-edge {
        fill: none;
        stroke: var(--border-strong);
        stroke-width: 1.5;
        opacity: 0.75;
      }
      .jorg__mm-node {
        cursor: pointer;
      }
      .jorg__mm-node rect {
        fill: var(--bg-elevated);
        stroke: var(--border-strong);
        stroke-width: 1.25;
        transition: stroke 120ms ease, fill 120ms ease;
      }
      .jorg__mm-node--root rect {
        fill: var(--accent);
        stroke: transparent;
      }
      .jorg__mm-node.is-selected rect {
        stroke: var(--accent);
        stroke-width: 2;
      }
      .jorg__mm-node text {
        fill: var(--fg-primary);
        font-size: 12px;
        font-family: inherit;
        font-weight: 500;
        pointer-events: none;
      }
      .jorg__mm-node--root text {
        fill: var(--fg-on-accent, #fff);
        font-weight: 600;
      }
      .jorg__mm-detail {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 12px;
        flex-wrap: wrap;
        padding: 12px 14px;
        border-radius: 10px;
        background: var(--bg-raised);
        border: 1px solid var(--border-hairline);
      }
      .jorg__timeline {
        position: relative;
        display: flex;
        flex-direction: column;
        gap: 14px;
        padding-left: 22px;
      }
      .jorg__timeline::before {
        content: '';
        position: absolute;
        left: 7px;
        top: 8px;
        bottom: 8px;
        width: 2px;
        background: var(--border-hairline);
      }
      .jorg__tl-item {
        position: relative;
      }
      .jorg__tl-dot {
        position: absolute;
        left: -19px;
        top: 16px;
        width: 10px;
        height: 10px;
        border-radius: 50%;
        background: var(--accent);
        border: 2px solid var(--bg-raised);
      }
      .jorg__compare {
        display: grid;
        grid-template-columns: repeat(auto-fit, minmax(220px, 1fr));
        gap: 12px;
        margin-top: 6px;
        padding-top: 10px;
        border-top: 1px solid var(--border-hairline);
      }
      .jorg__compare-pane {
        display: flex;
        flex-direction: column;
        gap: 6px;
        padding: 10px;
        border-radius: 8px;
        background: var(--bg-elevated);
        border: 1px solid var(--border-hairline);
      }
    `;
    document.head.appendChild(style);
  }

  function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text != null) node.textContent = text;
    return node;
  }

  function btn(label, className, onClick) {
    const node = el('button', className || 'jbtn', label);
    node.type = 'button';
    if (onClick) node.addEventListener('click', onClick);
    return node;
  }

  function formatScore(score) {
    const num = Number(score);
    if (!Number.isFinite(num)) return '';
    const pct = num <= 1 ? Math.round(num * 100) : Math.round(num);
    return `${Math.max(0, Math.min(100, pct))}%`;
  }

  function formatDate(iso) {
    if (!iso) return 'Undated';
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return String(iso);
    return d.toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' });
  }

  function notifyToast(msg, kind) {
    if (typeof window !== 'undefined' && window.FB && typeof window.FB.toast === 'function') {
      window.FB.toast(msg, kind ? { kind } : undefined);
    }
  }

  function buildTagList(tags) {
    if (!Array.isArray(tags) || !tags.length) return null;
    const wrap = el('div', 'jorg__tags');
    for (const tag of tags.slice(0, 8)) {
      const label = typeof tag === 'string' ? tag : tag && (tag.label || tag.name);
      if (label) wrap.appendChild(el('span', 'jorg__tag', `#${String(label).replace(/^#/, '')}`));
    }
    return wrap.childNodes.length ? wrap : null;
  }

  function normalizeMindMapData(raw) {
    if (!raw || typeof raw !== 'object') return null;
    if (Array.isArray(raw.nodes) && raw.nodes.length) {
      return {
        root: raw.root || raw.nodes[0].id,
        nodes: raw.nodes,
        edges: Array.isArray(raw.edges) ? raw.edges : []
      };
    }
    const tree = raw.tree || (raw.label ? raw : null);
    if (!tree) return null;
    const nodes = [];
    const edges = [];
    let counter = 0;
    const walk = (node, parentId) => {
      const id = node.id || `mm-${++counter}`;
      nodes.push({
        id,
        label: node.label || node.name || node.title || id,
        type: node.type || (parentId ? 'concept' : 'root'),
        journalId: node.journalId || null,
        page: node.page || null,
        tags: node.tags || []
      });
      if (parentId) edges.push({ from: parentId, to: id });
      const children = Array.isArray(node.children) ? node.children : [];
      for (const child of children) walk(child, id);
    };
    walk(tree, null);
    return { root: nodes[0]?.id, nodes, edges };
  }

  function layoutMindMap(data) {
    const nodesById = new Map();
    for (const n of data.nodes) nodesById.set(n.id, { ...n, children: [] });
    const hasParent = new Set();
    for (const e of data.edges) {
      const fromId = e.from ?? e.source;
      const toId = e.to ?? e.target;
      const parent = nodesById.get(fromId);
      const child = nodesById.get(toId);
      if (parent && child && fromId !== toId && !hasParent.has(toId)) {
        parent.children.push(child);
        hasParent.add(toId);
      }
    }
    const root = nodesById.get(data.root) || Array.from(nodesById.values()).find((n) => !hasParent.has(n.id)) || Array.from(nodesById.values())[0];
    if (!root) return { positioned: [], edges: [], width: 640, height: 360 };

    const visited = new Set();
    let leafRow = 0;
    const colWidth = 190;
    const rowHeight = 52;
    const padX = 36;
    const padY = 34;
    let maxDepth = 0;

    function assign(node, depth) {
      if (visited.has(node.id)) return node.y ?? padY;
      visited.add(node.id);
      node.depth = depth;
      maxDepth = Math.max(maxDepth, depth);
      node.x = padX + depth * colWidth;
      const validChildren = node.children.filter((c) => !visited.has(c.id));
      if (!validChildren.length) {
        node.y = padY + leafRow * rowHeight;
        leafRow += 1;
        return node.y;
      }
      const ys = validChildren.map((c) => assign(c, depth + 1));
      node.y = (Math.min(...ys) + Math.max(...ys)) / 2;
      return node.y;
    }

    assign(root, 0);
    for (const node of nodesById.values()) {
      if (!visited.has(node.id)) {
        node.depth = 1;
        maxDepth = Math.max(maxDepth, 1);
        node.x = padX + colWidth;
        node.y = padY + leafRow * rowHeight;
        leafRow += 1;
      }
    }

    const positioned = Array.from(nodesById.values());
    const edges = [];
    for (const e of data.edges) {
      const from = nodesById.get(e.from ?? e.source);
      const to = nodesById.get(e.to ?? e.target);
      if (from && to) edges.push({ from, to });
    }

    const width = Math.max(640, padX * 2 + (maxDepth + 1) * colWidth);
    const height = Math.max(340, padY * 2 + Math.max(1, leafRow) * rowHeight);
    return { positioned, edges, rootId: root.id, width, height };
  }

  function create(opts = {}) {
    if (!opts || !opts.container) {
      throw new Error('JournalOrganizeView.create requires { container }');
    }
    injectStyles();

    const container = opts.container;
    const getApi = typeof opts.api === 'function' ? opts.api : () => (typeof window !== 'undefined' ? window.flipbook?.journal : null);
    const onOpenJournalPage = typeof opts.onOpenJournalPage === 'function' ? opts.onOpenJournalPage : () => {};

    const state = {
      tab: TABS.some((t) => t.id === opts.initialTab) ? opts.initialTab : 'search',
      journals: [],
      selectedJournalId: opts.journalId || '',
      searchQuery: '',
      searchResults: null,
      collections: null,
      mindMapData: null,
      selectedNode: null,
      timelineEvents: null,
      timelineFilter: 'all',
      duplicates: null,
      dupThreshold: 0.45,
      expandedCompare: new Set(),
      linkedPairs: new Set(),
      loading: false,
      statusMessage: '',
      statusError: false
    };

    const root = el('section', 'jorg');
    const header = el('div', 'jorg__header');
    const titleWrap = el('div');
    titleWrap.append(
      el('h2', 'jorg__title', 'Intelligent Organization'),
      el('p', 'jorg__subtitle', 'Search semantically, organize with smart collections, explore concept trees, and link related notes.')
    );
    header.appendChild(titleWrap);

    const tabBar = el('div', 'jorg__tabs');
    tabBar.setAttribute('role', 'tablist');
    const tabButtons = new Map();
    for (const tab of TABS) {
      const tabBtn = btn(tab.label, 'jorg__tab', () => setTab(tab.id));
      tabBtn.dataset.tab = tab.id;
      tabBtn.setAttribute('role', 'tab');
      tabBar.appendChild(tabBtn);
      tabButtons.set(tab.id, tabBtn);
    }

    const statusBar = el('div', 'jorg__status');
    statusBar.hidden = true;
    const body = el('div', 'jorg__body');

    root.append(header, tabBar, statusBar, body);
    container.replaceChildren(root);

    function setStatus(message, isError = false) {
      state.statusMessage = message || '';
      state.statusError = Boolean(isError);
      if (!state.statusMessage) {
        statusBar.hidden = true;
        statusBar.textContent = '';
        statusBar.classList.remove('jorg__status--error');
      } else {
        statusBar.hidden = false;
        statusBar.textContent = state.statusMessage;
        statusBar.classList.toggle('jorg__status--error', state.statusError);
      }
    }

    async function loadJournalsList() {
      const api = getApi();
      if (!api || typeof api.list !== 'function') return [];
      try {
        const list = await api.list({ sort: 'updatedAt', order: 'desc' });
        state.journals = Array.isArray(list) ? list : (list?.journals || []);
        if (!state.selectedJournalId && state.journals.length) {
          state.selectedJournalId = state.journals[0].id;
        }
      } catch (_) {
        state.journals = [];
      }
      return state.journals;
    }

    function createJournalSelect(includeAllLabel, selectedValue, onChange) {
      const select = el('select', 'jfield__input jorg__select');
      if (includeAllLabel) {
        const allOpt = el('option', null, includeAllLabel);
        allOpt.value = '';
        select.appendChild(allOpt);
      }
      for (const j of state.journals) {
        const opt = el('option', null, j.title || 'Untitled Journal');
        opt.value = j.id;
        select.appendChild(opt);
      }
      select.value = selectedValue || '';
      select.addEventListener('change', () => onChange(select.value));
      return select;
    }

    // --------------------------------------------------------- 1. Semantic Search
    async function runSemanticSearch(queryOverride) {
      const q = (queryOverride != null ? queryOverride : state.searchQuery).trim();
      state.searchQuery = q;
      if (!q) {
        state.searchResults = [];
        renderBody();
        return;
      }
      const api = getApi();
      if (!api || typeof api.semanticSearch !== 'function') {
        setStatus('Semantic search is unavailable.', true);
        return;
      }
      setStatus('Searching across journals...');
      try {
        const res = await api.semanticSearch({
          query: q,
          limit: 20,
          journalId: state.selectedJournalId || null
        });
        state.searchResults = Array.isArray(res) ? res : (res?.results || []);
        setStatus('');
      } catch (err) {
        setStatus(`Search failed: ${err.message}`, true);
        state.searchResults = [];
      }
      renderBody();
    }

    function renderSearchSection() {
      const wrap = el('div', 'jorg__list');
      const toolbar = el('div', 'jorg__toolbar');

      const input = el('input', 'jfield__input jorg__grow');
      input.type = 'search';
      input.placeholder = 'Search concepts, questions, or ideas across all journals...';
      input.value = state.searchQuery;
      input.addEventListener('input', () => { state.searchQuery = input.value; });
      input.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') runSemanticSearch(input.value);
      });

      const scopeSelect = createJournalSelect('All Journals', '', (val) => {
        state.selectedJournalId = val;
      });
      scopeSelect.value = state.selectedJournalId && state.tab === 'search' ? state.selectedJournalId : '';

      const searchBtn = btn('Search', 'jbtn jbtn--primary', () => runSemanticSearch(input.value));
      toolbar.append(input, scopeSelect, searchBtn);
      wrap.appendChild(toolbar);

      if (state.searchResults === null) {
        wrap.appendChild(el('div', 'jorg__empty', 'Enter a query to run semantic AI search across your journals.'));
        return wrap;
      }

      if (!state.searchResults.length) {
        wrap.appendChild(el('div', 'jorg__empty', `No matching passages found for "${state.searchQuery}".`));
        return wrap;
      }

      const list = el('div', 'jorg__list');
      for (const item of state.searchResults) {
        const card = el('div', 'jorg__card jorg__card--clickable');
        const pageNum = Number(item.page) || 1;
        card.addEventListener('click', () => onOpenJournalPage(item.journalId, pageNum));

        const head = el('div', 'jorg__card-head');
        const title = el('h3', 'jorg__card-title', `${item.journalTitle || item.title || 'Journal'} — Page ${pageNum}`);
        head.appendChild(title);
        const scoreLabel = formatScore(item.score ?? item.similarity);
        if (scoreLabel) head.appendChild(el('span', 'jorg__badge', `${scoreLabel} match`));
        card.appendChild(head);

        const excerptText = item.excerpt || item.snippet || item.text || '';
        if (excerptText) card.appendChild(el('p', 'jorg__excerpt', excerptText));

        const tagList = buildTagList(item.tags);
        if (tagList) card.appendChild(tagList);

        list.appendChild(card);
      }
      wrap.appendChild(list);
      return wrap;
    }

    // --------------------------------------------------------- 2. Smart Collections & Auto-Tag
    async function loadSmartCollections() {
      const api = getApi();
      if (!api || typeof api.getSmartCollections !== 'function') {
        state.collections = [];
        return;
      }
      setStatus('Loading smart collections...');
      try {
        const res = await api.getSmartCollections();
        state.collections = Array.isArray(res) ? res : (res?.collections || []);
        setStatus('');
      } catch (err) {
        setStatus(`Could not load smart collections: ${err.message}`, true);
        state.collections = [];
      }
      renderBody();
    }

    async function runAutoTag(targetAll) {
      const api = getApi();
      if (!api || typeof api.autoTag !== 'function') {
        setStatus('Auto-tagging is unavailable.', true);
        return;
      }
      const targets = targetAll
        ? state.journals.map((j) => j.id)
        : (state.selectedJournalId ? [state.selectedJournalId] : state.journals.slice(0, 1).map((j) => j.id));

      if (!targets.length) {
        setStatus('No journals available to auto-tag.');
        return;
      }

      setStatus(`Auto-tagging ${targets.length} journal${targets.length === 1 ? '' : 's'}...`);
      try {
        let taggedCount = 0;
        for (const journalId of targets) {
          const res = await api.autoTag({ journalId, apply: true });
          if (res && Array.isArray(res.tags)) taggedCount += res.tags.length;
        }
        const msg = `Auto-tagged ${targets.length} journal${targets.length === 1 ? '' : 's'}${taggedCount ? ` (${taggedCount} tags)` : ''}.`;
        notifyToast(msg, 'success');
        setStatus(msg);
        await loadSmartCollections();
      } catch (err) {
        setStatus(`Auto-tag failed: ${err.message}`, true);
      }
    }

    function renderCollectionsSection() {
      const wrap = el('div', 'jorg__list');
      const toolbar = el('div', 'jorg__toolbar');

      const select = createJournalSelect(null, state.selectedJournalId, (val) => {
        state.selectedJournalId = val;
      });
      const autoCurrentBtn = btn('Auto-Tag Current', 'jbtn jbtn--primary', () => runAutoTag(false));
      const autoAllBtn = btn('Auto-Tag All', 'jbtn', () => runAutoTag(true));
      const refreshBtn = btn('Refresh', 'jbtn jbtn--quiet', () => loadSmartCollections());

      toolbar.append(select, autoCurrentBtn, autoAllBtn, refreshBtn);
      wrap.appendChild(toolbar);

      if (state.collections === null) {
        wrap.appendChild(el('div', 'jorg__empty', 'Loading smart collections...'));
        return wrap;
      }

      if (!state.collections.length) {
        wrap.appendChild(el('div', 'jorg__empty', 'No smart collections yet. Add content or click Auto-Tag All to organize your journals.'));
        return wrap;
      }

      const grid = el('div', 'jorg__grid');
      for (const col of state.collections) {
        const card = el('div', 'jorg__card');
        const head = el('div', 'jorg__card-head');
        const items = Array.isArray(col.items) ? col.items : (Array.isArray(col.entries) ? col.entries : (Array.isArray(col.journals) ? col.journals : []));
        const count = col.count ?? items.length;
        head.append(
          el('h3', 'jorg__card-title', col.name || col.title || col.label || 'Collection'),
          el('span', 'jorg__badge', `${count} ${count === 1 ? 'item' : 'items'}`)
        );
        card.appendChild(head);

        if (col.description) card.appendChild(el('p', 'jorg__excerpt', col.description));
        const tagList = buildTagList(col.tags);
        if (tagList) card.appendChild(tagList);

        if (items.length) {
          const itemList = el('div', 'jorg__collection-items');
          for (const entry of items.slice(0, 6)) {
            const jId = entry.journalId || entry.id;
            const pageNum = Number(entry.page) || 1;
            const row = el('button', 'jorg__collection-item');
            row.type = 'button';
            row.append(
              el('span', null, entry.title || entry.journalTitle || 'Untitled'),
              el('span', 'jorg__card-meta', entry.page ? `p.${pageNum}` : '')
            );
            row.addEventListener('click', () => onOpenJournalPage(jId, pageNum));
            itemList.appendChild(row);
          }
          card.appendChild(itemList);
        }
        grid.appendChild(card);
      }
      wrap.appendChild(grid);
      return wrap;
    }

    // --------------------------------------------------------- 3. Mind Map & Concept Tree
    async function loadMindMap() {
      const api = getApi();
      if (!api || typeof api.generateMindMap !== 'function') {
        setStatus('Mind map generation is unavailable.', true);
        return;
      }
      if (!state.selectedJournalId && state.journals.length) {
        state.selectedJournalId = state.journals[0].id;
      }
      if (!state.selectedJournalId) {
        state.mindMapData = null;
        renderBody();
        return;
      }
      setStatus('Generating concept mind map...');
      try {
        const res = await api.generateMindMap({ journalId: state.selectedJournalId });
        state.mindMapData = normalizeMindMapData(res);
        state.selectedNode = null;
        setStatus('');
      } catch (err) {
        setStatus(`Mind map failed: ${err.message}`, true);
        state.mindMapData = null;
      }
      renderBody();
    }

    function renderMindMapSection() {
      const wrap = el('div', 'jorg__list');
      const toolbar = el('div', 'jorg__toolbar');

      const select = createJournalSelect(null, state.selectedJournalId, (val) => {
        state.selectedJournalId = val;
        loadMindMap();
      });
      const genBtn = btn('Generate Mind Map', 'jbtn jbtn--primary', () => loadMindMap());
      toolbar.append(select, genBtn);
      wrap.appendChild(toolbar);

      if (!state.mindMapData || !state.mindMapData.nodes.length) {
        wrap.appendChild(el('div', 'jorg__empty', 'Select a journal and click Generate Mind Map to visualize its concept tree.'));
        return wrap;
      }

      const layout = layoutMindMap(state.mindMapData);
      const svgWrap = el('div', 'jorg__mindmap-wrap');
      const svgNS = 'http://www.w3.org/2000/svg';
      const svg = document.createElementNS(svgNS, 'svg');
      svg.setAttribute('class', 'jorg__mindmap-svg');
      svg.setAttribute('viewBox', `0 0 ${layout.width} ${layout.height}`);

      const nodeW = 148;
      const nodeH = 34;

      for (const edge of layout.edges) {
        const x1 = edge.from.x + nodeW;
        const y1 = edge.from.y;
        const x2 = edge.to.x;
        const y2 = edge.to.y;
        const cx = (x1 + x2) / 2;
        const path = document.createElementNS(svgNS, 'path');
        path.setAttribute('class', 'jorg__mm-edge');
        path.setAttribute('d', `M ${x1} ${y1} C ${cx} ${y1}, ${cx} ${y2}, ${x2} ${y2}`);
        svg.appendChild(path);
      }

      for (const node of layout.positioned) {
        const g = document.createElementNS(svgNS, 'g');
        const isRoot = node.id === layout.rootId;
        const isSel = state.selectedNode && state.selectedNode.id === node.id;
        g.setAttribute('class', `jorg__mm-node${isRoot ? ' jorg__mm-node--root' : ''}${isSel ? ' is-selected' : ''}`);
        g.setAttribute('transform', `translate(${node.x}, ${node.y - nodeH / 2})`);

        const rect = document.createElementNS(svgNS, 'rect');
        rect.setAttribute('width', String(nodeW));
        rect.setAttribute('height', String(nodeH));
        rect.setAttribute('rx', '8');

        const text = document.createElementNS(svgNS, 'text');
        text.setAttribute('x', '10');
        text.setAttribute('y', '21');
        const label = String(node.label || node.id);
        text.textContent = label.length > 19 ? `${label.slice(0, 18)}…` : label;

        g.append(rect, text);
        g.addEventListener('click', () => {
          state.selectedNode = node;
          renderBody();
        });
        svg.appendChild(g);
      }

      svgWrap.appendChild(svg);
      wrap.appendChild(svgWrap);

      if (state.selectedNode) {
        const detail = el('div', 'jorg__mm-detail');
        const info = el('div');
        info.append(
          el('strong', null, state.selectedNode.label || state.selectedNode.id),
          el('div', 'jorg__card-meta', `Type: ${state.selectedNode.type || 'concept'}${state.selectedNode.page ? ` • Page ${state.selectedNode.page}` : ''}`)
        );
        const actions = el('div', 'jorg__toolbar');
        if (state.selectedNode.journalId) {
          actions.appendChild(btn('Open Page', 'jbtn jbtn--primary jbtn--small', () => {
            onOpenJournalPage(state.selectedNode.journalId, Number(state.selectedNode.page) || 1);
          }));
        }
        actions.appendChild(btn('Search Concept', 'jbtn jbtn--small', () => {
          state.searchQuery = state.selectedNode.label || '';
          setTab('search');
          runSemanticSearch(state.searchQuery);
        }));
        detail.append(info, actions);
        wrap.appendChild(detail);
      }

      return wrap;
    }

    // --------------------------------------------------------- 4. Knowledge Timeline
    async function loadTimeline() {
      const api = getApi();
      if (!api || typeof api.getTimeline !== 'function') {
        setStatus('Timeline is unavailable.', true);
        return;
      }
      setStatus('Loading knowledge timeline...');
      try {
        const res = await api.getTimeline({ journalId: null });
        state.timelineEvents = Array.isArray(res) ? res : (res?.events || res?.timeline || []);
        setStatus('');
      } catch (err) {
        setStatus(`Could not load timeline: ${err.message}`, true);
        state.timelineEvents = [];
      }
      renderBody();
    }

    function renderTimelineSection() {
      const wrap = el('div', 'jorg__list');
      const toolbar = el('div', 'jorg__toolbar');

      const filterSelect = el('select', 'jfield__input jorg__select');
      for (const [val, label] of [
        ['all', 'All Events'],
        ['journal', 'Journal Creations'],
        ['daily', 'Daily Entries'],
        ['milestone', 'Research Milestones'],
        ['page', 'Page Updates']
      ]) {
        const opt = el('option', null, label);
        opt.value = val;
        filterSelect.appendChild(opt);
      }
      filterSelect.value = state.timelineFilter;
      filterSelect.addEventListener('change', () => {
        state.timelineFilter = filterSelect.value;
        renderBody();
      });

      toolbar.append(filterSelect, btn('Refresh', 'jbtn jbtn--quiet', () => loadTimeline()));
      wrap.appendChild(toolbar);

      if (state.timelineEvents === null) {
        wrap.appendChild(el('div', 'jorg__empty', 'Loading chronological timeline...'));
        return wrap;
      }

      const filtered = state.timelineFilter === 'all'
        ? state.timelineEvents
        : state.timelineEvents.filter((ev) => String(ev.type || '').toLowerCase().includes(state.timelineFilter));

      if (!filtered.length) {
        wrap.appendChild(el('div', 'jorg__empty', 'No timeline events match the current filter.'));
        return wrap;
      }

      const tl = el('div', 'jorg__timeline');
      for (const ev of filtered) {
        const item = el('div', 'jorg__tl-item');
        item.appendChild(el('span', 'jorg__tl-dot'));
        const card = el('div', `jorg__card${ev.journalId ? ' jorg__card--clickable' : ''}`);
        if (ev.journalId) {
          card.addEventListener('click', () => onOpenJournalPage(ev.journalId, Number(ev.page) || 1));
        }

        const head = el('div', 'jorg__card-head');
        head.append(
          el('h3', 'jorg__card-title', ev.title || ev.journalTitle || 'Entry'),
          el('span', 'jorg__badge', formatDate(ev.date || ev.timestamp || ev.createdAt))
        );
        card.appendChild(head);

        const metaParts = [];
        if (ev.type) metaParts.push(ev.type);
        if (ev.journalTitle && ev.journalTitle !== ev.title) metaParts.push(ev.journalTitle);
        if (ev.page) metaParts.push(`Page ${ev.page}`);
        if (metaParts.length) card.appendChild(el('div', 'jorg__card-meta', metaParts.join(' • ')));

        if (ev.excerpt || ev.description) {
          card.appendChild(el('p', 'jorg__excerpt', ev.excerpt || ev.description));
        }
        const tagList = buildTagList(ev.tags);
        if (tagList) card.appendChild(tagList);

        item.appendChild(card);
        tl.appendChild(item);
      }
      wrap.appendChild(tl);
      return wrap;
    }

    // --------------------------------------------------------- 5. Duplicates & Related Notes
    async function loadDuplicates() {
      const api = getApi();
      if (!api || typeof api.detectDuplicates !== 'function') {
        setStatus('Duplicate detector is unavailable.', true);
        return;
      }
      setStatus('Scanning for duplicate and related notes...');
      try {
        const res = await api.detectDuplicates({ threshold: state.dupThreshold });
        state.duplicates = Array.isArray(res) ? res : (res?.pairs || res?.duplicates || []);
        setStatus('');
      } catch (err) {
        setStatus(`Duplicate scan failed: ${err.message}`, true);
        state.duplicates = [];
      }
      renderBody();
    }

    async function linkPair(pair, pairKey) {
      const api = getApi();
      const linkFn = api && (api.linkSource || api.linkNotes);
      if (typeof linkFn !== 'function') {
        setStatus('Linking notes is unavailable.', true);
        return;
      }
      const a = pair.source || pair.a || pair.first || {};
      const b = pair.target || pair.b || pair.second || {};
      try {
        await linkFn({
          journalId: a.journalId,
          page: Number(a.page) || 1,
          targetType: 'journal',
          targetId: b.journalId,
          targetPage: Number(b.page) || 1,
          relation: 'related_to',
          label: b.journalTitle || b.title || 'Related note'
        });
        state.linkedPairs.add(pairKey);
        notifyToast('Notes linked.', 'success');
        renderBody();
      } catch (err) {
        setStatus(`Could not link notes: ${err.message}`, true);
      }
    }

    function renderDuplicatesSection() {
      const wrap = el('div', 'jorg__list');
      const toolbar = el('div', 'jorg__toolbar');

      const threshSelect = el('select', 'jfield__input jorg__select');
      for (const [val, label] of [
        ['0.3', '30%+ Similarity'],
        ['0.45', '45%+ Similarity'],
        ['0.6', '60%+ Similarity'],
        ['0.75', '75%+ Similarity']
      ]) {
        const opt = el('option', null, label);
        opt.value = val;
        threshSelect.appendChild(opt);
      }
      threshSelect.value = String(state.dupThreshold);
      threshSelect.addEventListener('change', () => {
        state.dupThreshold = Number(threshSelect.value) || 0.45;
        loadDuplicates();
      });

      toolbar.append(threshSelect, btn('Scan Notes', 'jbtn jbtn--primary', () => loadDuplicates()));
      wrap.appendChild(toolbar);

      if (state.duplicates === null) {
        wrap.appendChild(el('div', 'jorg__empty', 'Scanning notes for similarities...'));
        return wrap;
      }

      if (!state.duplicates.length) {
        wrap.appendChild(el('div', 'jorg__empty', 'No duplicate or strongly related note pairs detected at this threshold.'));
        return wrap;
      }

      const list = el('div', 'jorg__list');
      state.duplicates.forEach((pair, idx) => {
        const a = pair.source || pair.a || pair.first || {};
        const b = pair.target || pair.b || pair.second || {};
        const pairKey = pair.id || `${a.journalId}:${a.page}-${b.journalId}:${b.page}-${idx}`;
        const isExpanded = state.expandedCompare.has(pairKey);
        const isLinked = state.linkedPairs.has(pairKey);

        const card = el('div', 'jorg__card');
        const head = el('div', 'jorg__card-head');
        const titleA = `${a.journalTitle || a.title || 'Note A'} (p.${a.page || 1})`;
        const titleB = `${b.journalTitle || b.title || 'Note B'} (p.${b.page || 1})`;
        head.append(
          el('h3', 'jorg__card-title', `${titleA} ↔ ${titleB}`),
          el('span', 'jorg__badge', `${formatScore(pair.similarity ?? pair.score)} similar`)
        );
        card.appendChild(head);

        const actions = el('div', 'jorg__toolbar');
        actions.appendChild(btn(isExpanded ? 'Hide Compare' : 'Compare', 'jbtn jbtn--small', () => {
          if (isExpanded) state.expandedCompare.delete(pairKey);
          else state.expandedCompare.add(pairKey);
          renderBody();
        }));
        const linkBtn = btn(isLinked ? 'Linked ✓' : 'Link Notes', `jbtn jbtn--small${isLinked ? '' : ' jbtn--primary'}`, () => {
          if (!isLinked) linkPair(pair, pairKey);
        });
        if (isLinked) linkBtn.disabled = true;
        actions.appendChild(linkBtn);
        card.appendChild(actions);

        if (isExpanded) {
          const compare = el('div', 'jorg__compare');
          for (const side of [a, b]) {
            const pane = el('div', 'jorg__compare-pane');
            pane.append(
              el('strong', null, `${side.journalTitle || side.title || 'Journal'} — Page ${side.page || 1}`),
              el('p', 'jorg__excerpt', side.excerpt || side.text || 'No excerpt available.'),
              btn('Open Page', 'jbtn jbtn--small jbtn--quiet', () => onOpenJournalPage(side.journalId, Number(side.page) || 1))
            );
            compare.appendChild(pane);
          }
          card.appendChild(compare);
        }

        list.appendChild(card);
      });
      wrap.appendChild(list);
      return wrap;
    }

    // --------------------------------------------------------- Lifecycle
    function renderBody() {
      for (const [id, tabBtn] of tabButtons) {
        const active = id === state.tab;
        tabBtn.classList.toggle('is-active', active);
        tabBtn.setAttribute('aria-selected', active ? 'true' : 'false');
      }

      body.replaceChildren();
      if (state.tab === 'search') body.appendChild(renderSearchSection());
      else if (state.tab === 'collections') body.appendChild(renderCollectionsSection());
      else if (state.tab === 'mindmap') body.appendChild(renderMindMapSection());
      else if (state.tab === 'timeline') body.appendChild(renderTimelineSection());
      else if (state.tab === 'duplicates') body.appendChild(renderDuplicatesSection());
    }

    async function setTab(tabId) {
      if (!TABS.some((t) => t.id === tabId)) return;
      state.tab = tabId;
      setStatus('');
      renderBody();
      if (tabId === 'collections' && state.collections === null) await loadSmartCollections();
      else if (tabId === 'mindmap' && state.mindMapData === null) await loadMindMap();
      else if (tabId === 'timeline' && state.timelineEvents === null) await loadTimeline();
      else if (tabId === 'duplicates' && state.duplicates === null) await loadDuplicates();
    }

    async function refresh() {
      await loadJournalsList();
      if (state.tab === 'collections') await loadSmartCollections();
      else if (state.tab === 'mindmap') await loadMindMap();
      else if (state.tab === 'timeline') await loadTimeline();
      else if (state.tab === 'duplicates') await loadDuplicates();
      else renderBody();
    }

    function destroy() {
      root.remove();
    }

    renderBody();
    void loadJournalsList().then(() => {
      if (state.tab !== 'search') return refresh();
      renderBody();
      return null;
    });

    return {
      el: root,
      setTab,
      getTab: () => state.tab,
      refresh,
      destroy
    };
  }

  const API = { create };
  if (typeof window !== 'undefined') window.JournalOrganizeView = API;
  if (typeof module !== 'undefined' && module.exports) module.exports = API;
})();
