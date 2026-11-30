/* ============================================================================
   Knowledge Graph: the surface.

   The chrome around the canvas: mode switcher, search, filters, the inspector,
   manual connections, and the state that survives a restart.

   Two design rules shaped this file:

     * **The graph is the answer, not the illustration.** Every node comes from
       the library, the catalogue or the reader's annotations, and every edge can
       be expanded to the claim behind it. If there is nothing to draw, the
       surface says so instead of showing a decorative sample.
     * **Nothing about the view is recomputed on open.** Positions, filters, the
       chosen mode and the scope are read back from the graph store; a second
       open paints the picture the reader left and revalidates it in the
       background.

   It also has to behave as an embeddable engine: Library Explorer and the Cloud
   Explorer mount the same function with a different `scope` and `embedded: true`,
   and never touch the graph's internals.
   ========================================================================== */
(() => {
  'use strict';

  const Model = window.GraphModel;
  const Canvas = window.GraphCanvas;

  let session = null;

  const DEFAULT_STATE = {
    mode: 'global',
    scope: 'library',
    projection: '2d',
    hiddenNodeKinds: [],
    hiddenEdgeKinds: [],
    showAi: false,
    labels: true,
    selected: null,
    filters: {}
  };

  function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text != null) node.textContent = String(text);
    return node;
  }

  function button(label, className, onClick, title) {
    const node = el('button', `kg-btn${className ? ' ' + className : ''}`, label);
    node.type = 'button';
    if (title) node.title = title;
    node.addEventListener('click', onClick);
    return node;
  }

  function iconButton(name, label, onClick, title) {
    const node = el('button', 'kg-iconbtn');
    node.type = 'button';
    node.setAttribute('aria-label', label);
    node.title = title || label;
    if (window.Icons && window.Icons.icon) node.appendChild(window.Icons.icon(name, { size: 15 }));
    else node.textContent = label.slice(0, 2);
    node.addEventListener('click', onClick);
    return node;
  }

  function api() {
    return (window.flipbook && window.flipbook.graph) || null;
  }

  function toast(message, options) {
    if (window.FB && window.FB.toast) return window.FB.toast(message, options);
    if (window.Toast && window.Toast.show) return window.Toast.show(message);
    console.log(message);
  }

  function debounce(fn, ms) {
    let timer = 0;
    return (...args) => {
      clearTimeout(timer);
      timer = setTimeout(() => fn(...args), ms);
    };
  }

  function fmtNumber(value) {
    const number = Number(value) || 0;
    if (number >= 10000) return `${(number / 1000).toFixed(1)}k`;
    return String(number);
  }

  function fmtPercent(value) {
    if (!Number.isFinite(Number(value))) return null;
    return `${Math.round(Number(value) * 100)}%`;
  }

  function kindLabel(kind) {
    return (Model.KINDS[kind] && Model.KINDS[kind].label) || kind;
  }

  function edgeLabel(kind) {
    return (Model.EDGE_STYLE[kind] && Model.EDGE_STYLE[kind].label) || kind;
  }

  /** A stable seed so the same graph lays out the same way every time. */
  function seedOf(nodes) {
    let hash = 2166136261;
    for (const node of nodes) {
      const value = node.id;
      for (let i = 0; i < value.length; i += 1) {
        hash ^= value.charCodeAt(i);
        hash = Math.imul(hash, 16777619);
      }
    }
    return hash >>> 0;
  }

  function createSession(host, options) {
    const state = {
      ...DEFAULT_STATE,
      scope: options.scope || 'library',
      mode: options.mode === 'graph' ? 'global' : (options.mode || 'global')
    };
    const embedded = Boolean(options.embedded);
    const listeners = [];
    const timers = new Set();
    let destroyed = false;
    let model = null;
    let layout = null;
    let renderer = null;
    let positions = new Map();
    let loadedOnce = false;
    let selectedIds = [];
    let inspectedId = null;
    let query = '';
    let variants = null;
    let schema = null;
    let filterPopover = null;
    let lastSnapshot = null;
    let isolating = null;
    let refreshInFlight = false;

    // ------------------------------------------------------------- structure --

    host.replaceChildren();
    const root = el('div', `kg${embedded ? ' kg--embedded' : ''}`);
    root.tabIndex = -1;
    host.appendChild(root);

    const bar = el('header', 'kg-bar');
    root.appendChild(bar);
    const titleWrap = el('div', 'kg-title');
    titleWrap.appendChild(el('span', 'kg-title__name', 'Knowledge graph'));
    const countLabel = el('span', 'kg-title__count');
    titleWrap.appendChild(countLabel);
    bar.appendChild(titleWrap);

    const modes = el('div', 'kg-modes');
    modes.setAttribute('role', 'tablist');
    modes.setAttribute('aria-label', 'Graph mode');
    bar.appendChild(modes);

    const searchWrap = el('div', 'kg-search');
    const searchIcon = el('span', 'kg-search__icon');
    if (window.Icons && window.Icons.icon) searchIcon.appendChild(window.Icons.icon('search', { size: 13 }));
    searchWrap.appendChild(searchIcon);
    const searchInput = el('input', 'kg-search__input');
    searchInput.type = 'search';
    searchInput.placeholder = 'Find a paper, concept, author…';
    searchInput.setAttribute('aria-label', 'Search the knowledge graph');
    searchWrap.appendChild(searchInput);
    const matchLabel = el('span', 'kg-search__count');
    searchWrap.appendChild(matchLabel);
    bar.appendChild(searchWrap);

    const actions = el('div', 'kg-actions');
    bar.appendChild(actions);

    const body = el('div', 'kg-body');
    root.appendChild(body);
    const stage = el('div', 'kg-stage');
    body.appendChild(stage);
    const canvas = el('canvas', 'kg-canvas');
    stage.appendChild(canvas);

    const legend = el('div', 'kg-legend');
    stage.appendChild(legend);

    const hint = el('div', 'kg-hint');
    hint.textContent = 'Scroll to zoom · drag to pan · drag a node to pin it · double-click to focus';
    stage.appendChild(hint);

    const tip = el('div', 'kg-tip');
    tip.hidden = true;
    stage.appendChild(tip);

    const banner = el('div', 'kg-banner');
    banner.hidden = true;
    stage.appendChild(banner);

    const status = el('footer', 'kg-status');
    root.appendChild(status);

    const panel = el('aside', 'kg-panel');
    panel.hidden = true;
    panel.setAttribute('aria-label', 'Node details');
    body.appendChild(panel);

    // -------------------------------------------------------------- functions --

    function remember(disposer) {
      if (typeof disposer === 'function') listeners.push(disposer);
    }

    function later(fn, ms) {
      const id = setTimeout(() => { timers.delete(id); fn(); }, ms);
      timers.add(id);
      return id;
    }

    function clearLater() {
      for (const id of timers) clearTimeout(id);
      timers.clear();
    }

    const saveState = debounce(() => {
      if (destroyed) return;
      const target = api();
      if (!target) return;
      void target.saveState({
        mode: state.mode,
        scope: state.scope,
        hiddenNodeKinds: state.hiddenNodeKinds,
        hiddenEdgeKinds: state.hiddenEdgeKinds,
        showAi: state.showAi,
        labels: state.labels,
        projection: state.projection,
        selected: inspectedId,
        filters: state.filters
      });
    }, 320);

    const saveLayout = debounce(() => {
      if (destroyed || !layout) return;
      const target = api();
      if (!target) return;
      const entries = [];
      // Only nodes that moved from their stored position need writing. The store
      // caps the batch, so a large first layout is written in one pass and then
      // only touched rows afterwards.
      for (const [id, value] of layout.positions()) {
        entries.push({ id, x: Math.round(value.x * 100) / 100, y: Math.round(value.y * 100) / 100, z: Math.round(value.z * 100) / 100, pinned: value.pinned });
        if (entries.length >= 20000) break;
      }
      void target.saveLayout(entries);
    }, 1100);

    function setBanner(message, kind = 'info', actionLabel, action) {
      banner.hidden = !message;
      banner.className = `kg-banner${kind === 'error' ? ' kg-banner--error' : ''}`;
      banner.replaceChildren();
      if (!message) return;
      banner.appendChild(el('span', 'kg-banner__text', message));
      if (actionLabel && action) banner.appendChild(button(actionLabel, 'kg-btn--ghost', action));
    }

    function statusLine() {
      const stats = (model && model.stats) || {};
      const parts = [];
      parts.push(`${fmtNumber(model ? model.nodes.length : 0)} nodes`);
      parts.push(`${fmtNumber(model ? model.edges.length : 0)} connections`);
      const docs = stats.documents != null ? stats.documents : (model ? model.nodes.filter((n) => n.kind === 'book' || n.kind === 'paper').length : 0);
      parts.push(`${fmtNumber(docs)} documents`);
      if (model && model.clusters.length) parts.push(`${model.clusters.length} clusters`);
      if (lastSnapshot && lastSnapshot.build && !lastSnapshot.build.reused && lastSnapshot.build.ms != null) parts.push(`built in ${lastSnapshot.build.ms} ms`);
      if (query) parts.push(`${matchLabel.textContent || '0'} matches`);
      status.textContent = parts.join('  ·  ');
      if (lastSnapshot && lastSnapshot.truncated) {
        setBanner(`Showing the ${lastSnapshot.limit} most connected nodes of ${lastSnapshot.stats.totalNodes}. Zoom into a node or isolate its neighbourhood to see the rest.`, 'info', 'Rebuild', () => void rebuild());
      } else if (!banner.dataset.sticky) {
        setBanner('');
      }
    }

    function paintLegend() {
      legend.replaceChildren();
      if (!model) return;
      const kinds = [...new Set(model.nodes.map((node) => node.kind))];
      const head = el('div', 'kg-legend__head');
      head.appendChild(el('span', 'kg-legend__title', 'Nodes'));
      const toggle = button('Hide', 'kg-btn--ghost kg-btn--tiny', () => {
        const collapsed = legend.classList.toggle('is-collapsed');
        toggle.textContent = collapsed ? 'Show' : 'Hide';
      });
      head.appendChild(toggle);
      legend.appendChild(head);
      const grid = el('div', 'kg-legend__grid');
      for (const kind of kinds) {
        const item = el('div', 'kg-legend__item');
        const swatch = el('span', `kg-swatch kg-swatch--${Model.KINDS[kind].shape}`);
        swatch.style.color = Model.colorOf(kind);
        item.appendChild(swatch);
        item.appendChild(el('span', 'kg-legend__label', kindLabel(kind)));
        item.title = Model.KINDS[kind].hint;
        grid.appendChild(item);
      }
      legend.appendChild(grid);
      const edgeKinds = [...new Set(model.edges.map((edge) => edge.kind))].slice(0, 8);
      if (edgeKinds.length) {
        const edgeHead = el('div', 'kg-legend__head kg-legend__head--edges');
        edgeHead.appendChild(el('span', 'kg-legend__title', 'Connections'));
        legend.appendChild(edgeHead);
        for (const kind of edgeKinds) {
          const row = el('div', 'kg-legend__edge');
          const line = el('span', 'kg-legend__line');
          const style = Model.EDGE_STYLE[kind];
          line.style.borderTopColor = style ? (Model.isDark() ? style.dark : style.light) : '#888';
          line.style.borderTopStyle = style && style.dash.length ? 'dashed' : 'solid';
          row.appendChild(line);
          row.appendChild(el('span', 'kg-legend__label', edgeLabel(kind)));
          const count = model.edges.filter((edge) => edge.kind === kind).length;
          row.appendChild(el('span', 'kg-legend__count', String(count)));
          legend.appendChild(row);
        }
      }
    }

    function paintModes() {
      modes.replaceChildren();
      const labels = state.mode === 'timeline' ? 'Timeline' : ((variants && variants.modes.find((m) => m.id === state.mode) || {}).label || state.mode);
      const entries = [
        ['global', 'Global'],
        ['subject', 'Subject'],
        ['papers', 'Papers'],
        ['concepts', 'Concepts'],
        ['reading', 'Reading'],
        ['authors', 'Authors'],
        ['timeline', 'Timeline']
      ];
      for (const [id, label] of entries) {
        const btn = el('button', `kg-mode${state.mode === id ? ' is-active' : ''}`, label);
        btn.type = 'button';
        btn.setAttribute('role', 'tab');
        btn.dataset.mode = id;
        btn.title = (variants && variants.modes.find((m) => m.id === id) || {}).hint || label;
        btn.addEventListener('click', () => setMode(id));
        modes.appendChild(btn);
      }
      modes.title = labels;
    }

    function paintActions() {
      actions.replaceChildren();
      if (!embedded) {
        const scopeSelect = el('select', 'kg-scope');
        scopeSelect.setAttribute('aria-label', 'Graph scope');
        for (const [value, label] of [['library', 'Offline'], ['cloud', 'Cloud'], ['all', 'All files']]) {
          const option = el('option', null, label);
          option.value = value;
          if (state.scope === value) option.selected = true;
          scopeSelect.appendChild(option);
        }
        scopeSelect.addEventListener('change', () => setScope(scopeSelect.value));
        actions.appendChild(scopeSelect);
      }
      const filterBtn = iconButton('list-detail', 'Filters', () => toggleFilters(), 'Filter node and connection types');
      filterBtn.id = 'kgFilterBtn';
      actions.appendChild(filterBtn);
      const projectionBtn = button(state.projection === '3d' ? '3D' : '2D', 'kg-btn--seg', () => setProjection(state.projection === '3d' ? '2d' : '3d'), 'Toggle 2D / 3D projection');
      actions.appendChild(projectionBtn);
      actions.appendChild(button('−', 'kg-btn--icon', () => renderer && renderer.zoomBy(1 / 1.25), 'Zoom out'));
      actions.appendChild(button('+', 'kg-btn--icon', () => renderer && renderer.zoomBy(1.25), 'Zoom in'));
      actions.appendChild(iconButton('expand', 'Fit graph', () => renderer && renderer.fit(), 'Fit the graph to the window (F)'));
      actions.appendChild(button('⛶', 'kg-btn--icon', toggleImmersive, 'Immersive mode (G)'));
      actions.appendChild(iconButton('refresh', 'Rebuild graph', () => void rebuild(), 'Rebuild from the library'));
    }

    function paintFilterPopover() {
      closeFilters();
      const pop = el('div', 'kg-pop');
      pop.setAttribute('role', 'dialog');
      pop.setAttribute('aria-label', 'Graph filters');
      const nodeSection = el('div', 'kg-pop__section');
      nodeSection.appendChild(el('div', 'kg-pop__title', 'Node types'));
      for (const kind of Object.keys(Model.KINDS)) {
        const present = model && model.nodes.some((node) => node.kind === kind);
        if (!present && !state.hiddenNodeKinds.includes(kind)) continue;
        const row = el('label', 'kg-check');
        const input = el('input');
        input.type = 'checkbox';
        input.checked = !state.hiddenNodeKinds.includes(kind);
        input.addEventListener('change', () => {
          const hidden = new Set(state.hiddenNodeKinds);
          if (input.checked) hidden.delete(kind);
          else hidden.add(kind);
          state.hiddenNodeKinds = [...hidden];
          applyFilters();
        });
        row.appendChild(input);
        row.appendChild(el('span', 'kg-check__label', kindLabel(kind)));
        nodeSection.appendChild(row);
      }
      pop.appendChild(nodeSection);

      const edgeSection = el('div', 'kg-pop__section');
      edgeSection.appendChild(el('div', 'kg-pop__title', 'Connection types'));
      const edgeKinds = [...new Set((model ? model.edges : []).map((edge) => edge.kind))];
      for (const kind of edgeKinds) {
        const row = el('label', 'kg-check');
        const input = el('input');
        input.type = 'checkbox';
        input.checked = !state.hiddenEdgeKinds.includes(kind);
        input.addEventListener('change', () => {
          const hidden = new Set(state.hiddenEdgeKinds);
          if (input.checked) hidden.delete(kind);
          else hidden.add(kind);
          state.hiddenEdgeKinds = [...hidden];
          applyFilters();
        });
        row.appendChild(input);
        row.appendChild(el('span', 'kg-check__label', edgeLabel(kind)));
        edgeSection.appendChild(row);
      }
      if (!edgeKinds.length) edgeSection.appendChild(el('div', 'kg-pop__empty', 'No connections in this view.'));
      pop.appendChild(edgeSection);

      const extras = el('div', 'kg-pop__section');
      const labelRow = el('label', 'kg-check');
      const labelInput = el('input');
      labelInput.type = 'checkbox';
      labelInput.checked = state.labels !== false;
      labelInput.addEventListener('change', () => {
        state.labels = labelInput.checked;
        applyFilters();
      });
      labelRow.appendChild(labelInput);
      labelRow.appendChild(el('span', 'kg-check__label', 'Show labels'));
      extras.appendChild(labelRow);
      const aiRow = el('label', 'kg-check');
      const aiInput = el('input');
      aiInput.type = 'checkbox';
      aiInput.checked = Boolean(state.showAi);
      aiInput.addEventListener('change', () => {
        state.showAi = aiInput.checked;
        applyFilters();
      });
      aiRow.appendChild(aiInput);
      aiRow.appendChild(el('span', 'kg-check__label', 'Show unconfirmed AI suggestions'));
      extras.appendChild(aiRow);
      const reset = button('Reset filters', 'kg-btn--ghost', () => {
        state.hiddenNodeKinds = [];
        state.hiddenEdgeKinds = [];
        applyFilters();
        closeFilters();
      });
      extras.appendChild(reset);
      pop.appendChild(extras);

      stage.appendChild(pop);
      filterPopover = pop;
      const closeOnOutside = (event) => {
        if (!pop.contains(event.target) && event.target !== filterBtn) closeFilters();
      };
      later(() => document.addEventListener('pointerdown', closeOnOutside, { once: true }), 0);
      remember(() => document.removeEventListener('pointerdown', closeOnOutside));
    }

    function toggleFilters() {
      if (filterPopover) return closeFilters();
      paintFilterPopover();
    }

    function closeFilters() {
      if (filterPopover) {
        filterPopover.remove();
        filterPopover = null;
      }
    }

    function applyFilters() {
      if (!renderer) return;
      renderer.setState(state);
      saveState();
      paintLegend();
      statusLine();
    }

    function setProjection(mode) {
      state.projection = mode;
      if (renderer) renderer.setProjection(mode);
      paintActions();
      saveState();
      if (mode === '3d') toast('3D is the same graph in perspective. Drag to rotate is not enabled; pan and zoom still work.');
    }

    function setMode(mode) {
      if (state.mode === mode) return;
      state.mode = mode;
      isolating = null;
      saveState();
      paintModes();
      void load({ keepCamera: true, modeSwitch: true });
    }

    function setScope(scope) {
      if (!['library', 'cloud', 'all'].includes(scope)) return;
      state.scope = scope;
      saveState();
      void load({ keepCamera: false });
    }

    function toggleImmersive() {
      const active = root.classList.toggle('kg--immersive');
      document.body.classList.toggle('kg-immersive-open', active);
      if (window.flipbook && window.flipbook.windowControl) {
        void window.flipbook.windowControl('fullscreen').catch(() => {});
      }
      if (active && renderer) later(() => renderer.fit(), 120);
    }

    function showTip(node, point) {
      if (!node) {
        tip.hidden = true;
        return;
      }
      const parts = [];
      parts.push(kindLabel(node.kind));
      if (node.sublabel) parts.push(node.sublabel);
      tip.textContent = `${node.label} — ${parts.join(' · ')}`;
      tip.hidden = false;
      const left = Math.min(point.x + 16, stage.clientWidth - 320);
      const top = Math.min(point.y + 16, stage.clientHeight - 40);
      tip.style.left = `${left}px`;
      tip.style.top = `${top}px`;
    }

    // -------------------------------------------------------------- inspector --

    function clearPanel() {
      panel.hidden = true;
      panel.replaceChildren();
    }

    function selectionBar(ids) {
      panel.hidden = false;
      panel.replaceChildren();
      const head = el('div', 'kg-panel__head');
      head.appendChild(el('h2', 'kg-panel__title', `${ids.length} nodes selected`));
      head.appendChild(iconButton('xmark', 'Clear selection', () => {
        selectedIds = [];
        inspectedId = null;
        renderer.setSelection([]);
        clearPanel();
        statusLine();
      }));
      panel.appendChild(head);
      const bodyEl = el('div', 'kg-panel__body');

      const list = el('div', 'kg-panel__list');
      for (const id of ids.slice(0, 12)) {
        const node = model && model.byId.get(id);
        if (!node) continue;
        const row = el('button', 'kg-peer');
        row.type = 'button';
        row.appendChild(el('span', 'kg-peer__dot')).style.background = Model.colorOf(node.kind);
        row.appendChild(el('span', 'kg-peer__label', node.label));
        row.appendChild(el('span', 'kg-peer__kind', kindLabel(node.kind)));
        row.addEventListener('click', () => selectNode(node, { focus: true }));
        list.appendChild(row);
      }
      bodyEl.appendChild(list);

      if (ids.length === 2) {
        const form = el('div', 'kg-connect');
        form.appendChild(el('div', 'kg-panel__label', 'Connect these two nodes'));
        const select = el('select', 'kg-input');
        for (const kind of Object.keys(Model.EDGE_STYLE)) {
          const option = el('option', null, edgeLabel(kind));
          option.value = kind;
          select.appendChild(option);
        }
        select.value = 'user-link';
        form.appendChild(select);
        const reason = el('input', 'kg-input');
        reason.type = 'text';
        reason.placeholder = 'Why are they connected? (shown in the inspector)';
        form.appendChild(reason);
        const submit = button('Create connection', 'kg-btn--primary', async () => {
          const target = api();
          if (!target) return;
          const evidence = reason.value.trim() || 'Created by you in the knowledge graph.';
          const result = await target.link({ from: ids[0], to: ids[1], kind: select.value, evidence });
          if (!result || result.ok === false) {
            toast((result && result.error) || 'The connection was not saved.', { kind: 'error' });
            return;
          }
          toast('Connection created');
          await load({ keepCamera: true, preserveSelection: true });
        });
        form.appendChild(submit);
        bodyEl.appendChild(form);
        panel.appendChild(bodyEl);
        return;
      }

      bodyEl.appendChild(el('p', 'kg-panel__hint', 'Select exactly two nodes to create a connection.'));
      panel.appendChild(bodyEl);
    }

    function progressBlock(node) {
      const meta = node.meta || {};
      if (!meta.pages) return null;
      const percent = Number.isFinite(Number(meta.progress)) ? Number(meta.progress) : 0;
      const wrap = el('div', 'kg-progress');
      wrap.appendChild(el('div', 'kg-panel__label', percent > 0 ? `Read ${Math.round(percent * 100)}%` : 'Not started'));
      const bar = el('div', 'kg-progress__bar');
      const fill = el('div', 'kg-progress__fill');
      fill.style.width = `${Math.round(percent * 100)}%`;
      bar.appendChild(fill);
      wrap.appendChild(bar);
      if (meta.lastPage) wrap.appendChild(el('div', 'kg-progress__note', `Page ${meta.lastPage} of ${meta.pages}`));
      return wrap;
    }

    function connectionRow(edge) {
      const row = el('div', 'kg-edge');
      const spec = Model.EDGE_STYLE[edge.kind] || {};
      const top = el('div', 'kg-edge__top');
      const line = el('span', 'kg-edge__line');
      line.style.borderTopColor = spec.light || '#888';
      line.style.borderTopStyle = spec.dash && spec.dash.length ? 'dashed' : 'solid';
      top.appendChild(line);
      top.appendChild(el('span', 'kg-edge__kind', edge.kindLabel || edgeLabel(edge.kind)));
      const confidence = Number.isFinite(Number(edge.confidence)) ? Number(edge.confidence) : 1;
      if (edge.inferred || confidence < 1) {
        const badge = el('span', 'kg-edge__conf', fmtPercent(confidence));
        badge.title = 'Confidence recorded with this connection';
        top.appendChild(badge);
      }
      if (edge.origin === 'user') top.appendChild(el('span', 'kg-edge__origin', 'yours'));
      if (edge.origin === 'ai') top.appendChild(el('span', 'kg-edge__origin kg-edge__origin--ai', 'AI'));
      row.appendChild(top);
      if (edge.peer) {
        const peer = el('button', 'kg-edge__peer');
        peer.type = 'button';
        peer.appendChild(el('span', 'kg-edge__dot')).style.background = Model.colorOf(edge.peer.kind);
        peer.appendChild(el('span', null, edge.peer.label));
        peer.appendChild(el('span', 'kg-edge__peer-kind', kindLabel(edge.peer.kind)));
        peer.addEventListener('click', () => {
          const node = model && model.byId.get(edge.peer.id);
          if (node) selectNode(node, { focus: true });
        });
        row.appendChild(peer);
      }
      if (edge.evidence) row.appendChild(el('div', 'kg-edge__evidence', edge.evidence));
      if (edge.origin === 'ai') {
        const actionsRow = el('div', 'kg-edge__actions');
        actionsRow.appendChild(button('Confirm', 'kg-btn--tiny kg-btn--primary', async () => {
          const target = api();
          const result = target && await target.confirm(edge.id);
          if (result && result.ok === false) toast(result.error || 'Could not confirm the suggestion.', { kind: 'error' });
          else {
            toast('Connected');
            await refreshNode(edge.peerId);
          }
        }));
        actionsRow.appendChild(button('Discard', 'kg-btn--tiny', async () => {
          const target = api();
          await target.unlink(edge.id);
          await refreshNode(edge.peerId);
        }));
        row.appendChild(actionsRow);
      } else if (edge.origin === 'user') {
        const actionsRow = el('div', 'kg-edge__actions');
        actionsRow.appendChild(button('Remove', 'kg-btn--tiny kg-btn--danger', async () => {
          const target = api();
          const result = target && await target.unlink(edge.id);
          if (result && result.ok === false) toast(result.error || 'The connection could not be removed.', { kind: 'error' });
          else await refreshNode(edge.peerId);
        }));
        row.appendChild(actionsRow);
      }
      return row;
    }

    async function openNode(node) {
      const meta = node.meta || {};
      if (node.kind === 'book' && meta.bookId != null) {
        const pageOpt = meta.page != null ? { page: Number(meta.page) } : undefined;
        if (window.TabManager && window.TabManager.openBook) {
          const ok = await window.TabManager.openBook(meta.bookId, pageOpt);
          if (ok === false) toast('That document could not be opened.', { kind: 'error' });
          else if (pageOpt && window.Reader && window.Reader.goToPageNumber) {
            setTimeout(() => window.Reader.goToPageNumber(pageOpt.page), 180);
          }
          return;
        }
        if (window.Library && window.Library.openBook) {
          window.Library.openBook({ id: meta.bookId, title: node.label, page: pageOpt && pageOpt.page });
          return;
        }
      }
      if (node.kind === 'course') {
        const courseId = meta.courseId || node.ref || String(node.id || '').replace(/^course:/, '');
        if (courseId) {
          if (window.Store && window.Store.navigate) {
            window.Store.navigate('academy', { courseId });
          }
          if (window.AcademyView && window.AcademyView.openCourse) {
            await window.AcademyView.openCourse(courseId);
          }
          return;
        }
      }
      if (node.kind === 'lecture') {
        let courseId = meta.courseId;
        let lessonId = meta.lessonId;
        if (!courseId && String(node.id || '').startsWith('lecture:')) {
          const parts = String(node.id).split(':');
          courseId = parts[1];
          lessonId = parts[2] != null ? Number(parts[2]) : undefined;
        }
        if (courseId) {
          if (window.Store && window.Store.navigate) {
            window.Store.navigate('academy', { courseId, lessonId });
          }
          if (window.AcademyView && window.AcademyView.openCourse) {
            await window.AcademyView.openCourse(courseId, lessonId);
          }
          return;
        }
      }
      if (node.kind === 'journal' || node.kind === 'journal_page') {
        const journalId = meta.journalId || (node.ref ? String(node.ref).split(':')[0] : String(node.id || '').replace(/^journal(?:_page)?:/, '').split(':')[0]);
        const page = meta.page != null ? Number(meta.page) : 1;
        if (journalId) {
          if (window.Reader && window.Reader.openJournal) {
            await window.Reader.openJournal(journalId, { page });
            return;
          }
          if (window.TabManager && window.TabManager.openJournal) {
            await window.TabManager.openJournal(journalId, { page });
            return;
          }
          if (window.Store && window.Store.navigate) {
            window.Store.navigate('journal', { journalId, page });
            return;
          }
        }
      }
      if (node.kind === 'paper' && meta.canonicalKey) {
        const target = api();
        if (target && window.flipbook.discovery && window.flipbook.discovery.paper) {
          const response = await window.flipbook.discovery.paper(meta.canonicalKey);
          if (response && response.ok && response.paper) {
            if (window.Research && window.Research.openPaper) {
              window.Research.openPaper(response.paper);
              return;
            }
          }
        }
        if (meta.doi) {
          void window.flipbook.discovery.openExternal(`https://doi.org/${meta.doi}`);
          return;
        }
      }
      if (node.kind === 'note' || node.kind === 'highlight') {
        if (meta.bookId != null && window.TabManager && window.TabManager.openBook) {
          await window.TabManager.openBook(meta.bookId);
          return;
        }
      }
      if (node.kind === 'collection' && meta.folderId != null && window.Store) {
        window.Store.navigate('collection', { collectionId: meta.folderId });
        if (window.Library && window.Library.loadView) {
          window.Library.loadView().then(() => window.Library.render()).catch(() => {});
        }
        return;
      }
      // A concept, author or subject is not a file. Navigating to it means
      // making it the centre of the graph, which is what `focus` does.
      selectNode(node, { focus: true, isolate: true });
    }

    async function refreshNode(nodeId) {
      const target = api();
      if (!target) return;
      const result = await target.inspect(nodeId);
      if (result && result.ok) paintInspector(result);
    }

    function paintInspector(result) {
      const node = result.node;
      inspectedId = node.id;
      panel.hidden = false;
      panel.replaceChildren();
      const head = el('div', 'kg-panel__head');
      const kindSpec = Model.KINDS[node.kind] || Model.KINDS.concept;
      const swatch = el('span', `kg-swatch kg-swatch--${kindSpec.shape}`);
      swatch.style.color = Model.colorOf(node.kind);
      head.appendChild(swatch);
      const titles = el('div', 'kg-panel__titles');
      titles.appendChild(el('h2', 'kg-panel__title', node.label));
      const descriptor = Model.describeNode(node);
      if (descriptor.subtitle) titles.appendChild(el('div', 'kg-panel__sub', descriptor.subtitle));
      head.appendChild(titles);
      head.appendChild(iconButton('xmark', 'Close details', () => {
        inspectedId = null;
        renderer.setSelection([]);
        clearPanel();
      }));
      panel.appendChild(head);

      const bodyEl = el('div', 'kg-panel__body');
      const meta = node.meta || {};
      const primary = el('div', 'kg-panel__actions');
      const canOpen = (node.kind === 'book' && meta.bookId != null)
        || node.kind === 'paper'
        || node.kind === 'course'
        || node.kind === 'lecture'
        || node.kind === 'journal'
        || node.kind === 'journal_page'
        || node.kind === 'collection'
        || ((node.kind === 'note' || node.kind === 'highlight') && meta.bookId != null);
      if (canOpen) {
        const openLabel = node.kind === 'book'
          ? 'Open document'
          : node.kind === 'paper'
            ? 'Open paper'
            : node.kind === 'course'
              ? 'Open course'
              : node.kind === 'lecture'
                ? 'Play lecture'
                : (node.kind === 'journal' || node.kind === 'journal_page')
                  ? 'Open journal'
                  : 'Open';
        primary.appendChild(button(openLabel, 'kg-btn--primary', () => { void openNode(node); }));
      }
      primary.appendChild(button(isolating === node.id ? 'Exit focus' : 'Focus', null, () => toggleIsolate(node)));
      const pinned = Boolean(model && model.byId.get(node.id) && model.byId.get(node.id).pinned);
      primary.appendChild(button(pinned ? 'Unpin' : 'Pin', null, async () => {
        const target = api();
        if (target) await target.pin({ nodeId: node.id, pinned: !pinned });
        if (layout) {
          if (pinned) layout.release(node.id);
          else layout.fix(node.id);
        }
        if (model && model.byId.get(node.id)) model.byId.get(node.id).pinned = !pinned;
        renderer.draw();
        await refreshNode(node.id);
      }));
      bodyEl.appendChild(primary);

      const progress = progressBlock(node);
      if (progress) bodyEl.appendChild(progress);

      if (meta.abstract) {
        const abstract = el('div', 'kg-panel__section');
        abstract.appendChild(el('div', 'kg-panel__label', 'Abstract'));
        const text = el('p', 'kg-panel__abstract', meta.abstract);
        abstract.appendChild(text);
        bodyEl.appendChild(abstract);
      }

      if (node.kind === 'note' || node.kind === 'highlight') {
        const section = el('div', 'kg-panel__section');
        section.appendChild(el('div', 'kg-panel__label', node.kind === 'note' ? 'Note' : 'Highlight'));
        section.appendChild(el('p', 'kg-panel__abstract', meta.excerpt || node.label));
        if (meta.page) section.appendChild(el('div', 'kg-progress__note', `Page ${meta.page}`));
        bodyEl.appendChild(section);
      }

      const facts = [];
      if (meta.doi) facts.push(['DOI', meta.doi]);
      if (meta.arxivId) facts.push(['arXiv', meta.arxivId]);
      if (meta.venue) facts.push(['Venue', meta.venue]);
      if (meta.publisher) facts.push(['Publisher', meta.publisher]);
      if (meta.year) facts.push(['Year', String(meta.year)]);
      if (meta.citationCount != null) facts.push(['Citations', String(meta.citationCount)]);
      if (meta.format) facts.push(['Format', String(meta.format).toUpperCase()]);
      if (meta.origin) facts.push(['Source', meta.origin === 'cloud' ? `Cloud${meta.provider ? ` · ${meta.provider}` : ''}` : 'Local']);
      if (Array.isArray(meta.tags) && meta.tags.length) facts.push(['Tags', meta.tags.join(', ')]);
      if (facts.length) {
        const section = el('div', 'kg-panel__section');
        section.appendChild(el('div', 'kg-panel__label', 'Details'));
        const list = el('dl', 'kg-facts');
        for (const [key, value] of facts) {
          list.appendChild(el('dt', null, key));
          list.appendChild(el('dd', null, value));
        }
        section.appendChild(list);
        bodyEl.appendChild(section);
      }

      const summary = el('div', 'kg-panel__summary');
      summary.appendChild(el('span', null, `${result.counts.total} connections`));
      if (result.inferences) summary.appendChild(el('span', 'kg-panel__inferred', `${result.inferences} inferred`));
      if (result.citations) summary.appendChild(el('span', null, `${result.citations} citations`));
      if (result.userLinks) summary.appendChild(el('span', null, `${result.userLinks} yours`));
      if (result.suggestions) summary.appendChild(el('span', 'kg-panel__suggested', `${result.suggestions} suggestions`));
      bodyEl.appendChild(summary);

      const groups = new Map();
      for (const edge of result.edges) {
        const key = edge.kind;
        const group = groups.get(key) || [];
        group.push(edge);
        groups.set(key, group);
      }
      if (!groups.size) {
        bodyEl.appendChild(el('p', 'kg-panel__hint', 'Nothing is connected to this node in the current projection. An empty neighbourhood is a real answer, not a missing one.'));
      }
      const ordered = [...groups.entries()].sort((a, b) => b[1].length - a[1].length);
      for (const [kind, edges] of ordered) {
        const section = el('details', 'kg-group');
        section.open = ordered.length <= 3;
        const summaryEl = el('summary', 'kg-group__head');
        summaryEl.appendChild(el('span', 'kg-group__title', edgeLabel(kind)));
        summaryEl.appendChild(el('span', 'kg-group__count', String(edges.length)));
        section.appendChild(summaryEl);
        for (const edge of edges.slice(0, 60)) section.appendChild(connectionRow(edge));
        if (edges.length > 60) section.appendChild(el('div', 'kg-panel__hint', `…and ${edges.length - 60} more`));
        bodyEl.appendChild(section);
      }

      panel.appendChild(bodyEl);
      statusLine();
    }

    function selectNode(node, opts = {}) {
      selectedIds = [node.id];
      renderer.setSelection([node.id]);
      inspectedId = node.id;
      if (opts.focus) renderer.focusOn(node.id, Math.max(renderer.camera.scale, 0.85));
      const target = api();
      if (target) {
        void target.inspect(node.id).then((result) => {
          if (result && result.ok) paintInspector(result);
          else clearPanel();
        });
      }
      if (opts.isolate) {
        isolating = node.id;
        void load({ keepCamera: true, isolate: node.id, preserveSelection: true });
      }
    }

    function toggleIsolate(node) {
      if (isolating === node.id) {
        isolating = null;
        void load({ keepCamera: true });
        return;
      }
      isolating = node.id;
      void load({ keepCamera: true, isolate: node.id, preserveSelection: true });
    }

    // ------------------------------------------------------------------ load --

    function strategyFor(mode) {
      return mode === 'timeline' ? 'timeline' : 'force';
    }

    async function load(opts = {}) {
      if (destroyed) return;
      const target = api();
      if (!target) {
        setBanner('The knowledge graph is unavailable in this build. The graph IPC surface did not load.', 'error', 'Retry', () => void load(opts));
        status.textContent = 'unavailable';
        return;
      }
      if (refreshInFlight) return;
      refreshInFlight = true;
      try {
        if (!variants) {
          const vocabulary = await target.vocabulary();
          if (vocabulary && vocabulary.ok) variants = vocabulary;
        }
        if (!schema) {
          const response = await target.stats();
          if (response && response.ok) schema = response;
        }
        const loadStarted = Date.now();
        const extraEdges = typeof options.extraEdges === 'function' ? options.extraEdges() : options.extraEdges;
        const snapshot = await target.snapshot({
          scope: state.scope,
          mode: state.mode,
          focus: opts.isolate || null,
          depth: 1,
          showAi: state.showAi,
          // Another surface (Cloud Explorer) may contribute edges it owns. They
          // are validated and returned in `rejectedEdges`; they are never
          // persisted, so a caller cannot write into this graph through a mount.
          extraEdges: Array.isArray(extraEdges) ? extraEdges : null
        });
        if (destroyed) return;
        if (!snapshot || snapshot.ok === false) {
          setBanner((snapshot && snapshot.error) || 'The graph could not be read.', 'error', 'Retry', () => void load(opts));
          return;
        }
        lastSnapshot = snapshot;
        clearLater();

        if (!positions.size || opts.resetPositions) {
          const stored = await target.layout();
          if (stored && stored.ok) {
            positions = new Map(Object.entries(stored.positions || {}).map(([id, value]) => [id, value]));
          }
        }

        const nextModel = Model.create(snapshot, { positions });
        const newIds = nextModel.nodes.filter((node) => !node.placed).length;
        model = nextModel;
        layout = window.GraphLayout.createLayout({
          nodes: model.nodes,
          edges: model.edges,
          seed: seedOf(model.nodes),
          strategy: strategyFor(state.mode),
          size: { width: Math.max(900, stage.clientWidth), height: Math.max(600, stage.clientHeight) }
        });
        if (newIds > 0 && positions.size > 0) layout.reheat(0.5);
        else if (!positions.size) layout.reheat(0.9);
        else layout.reheat(0.25);

        if (!renderer) {
          renderer = Canvas.createRenderer({
            canvas,
            model,
            layout,
            state,
            projection: state.projection,
            callbacks: {
              onSelection: (ids) => {
                selectedIds = ids;
                if (!ids.length) {
                  inspectedId = null;
                  clearPanel();
                } else if (ids.length === 1) {
                  const node = model.byId.get(ids[0]);
                  if (node) void selectNode(node);
                } else {
                  selectionBar(ids);
                }
                statusLine();
              },
              onHover: (node, point) => showTip(node, point),
              onHoverMove: (node, point) => showTip(node, point),
              onDoubleClick: (node) => {
                void (async () => {
                  if (node.kind === 'book' || node.kind === 'paper' || node.kind === 'course' || node.kind === 'lecture') await openNode(node);
                  else selectNode(node, { focus: true, isolate: true });
                })();
              },
              onCluster: (id) => {
                const cluster = model.clusters.find((entry) => entry.id === id);
                if (cluster && cluster.sample && cluster.sample.length) renderer.focusOn(cluster.sample[0].id, 0.6);
              },
              onPinChange: () => saveLayout(),
              onSettled: (nextPositions) => {
                positions = nextPositions;
                saveLayout();
              },
              onCamera: () => {
                if (model && model.nodes.length && !loadedOnce) loadedOnce = true;
              },
              onFrame: ({ detail }) => {
                root.dataset.detail = detail;
              }
            }
          });
          renderer.start();
          const resize = () => {
            if (layout) layout.setSize({ width: Math.max(600, stage.clientWidth), height: Math.max(400, stage.clientHeight) });
            renderer.resize();
          };
          const resizeObserver = new ResizeObserver(resize);
          resizeObserver.observe(stage);
          remember(() => resizeObserver.disconnect());
        } else {
          renderer.setLayout(layout);
          renderer.setModel(model);
          renderer.setState(state);
        }
        renderer.setProjection(state.projection);
        if (!opts.keepCamera || !loadedOnce) {
          renderer.fit();
          loadedOnce = true;
        }

        if (opts.preserveSelection && selectedIds.length) {
          const kept = selectedIds.filter((id) => model.byId.has(id));
          selectedIds = kept;
          renderer.setSelection(kept);
          if (kept.length === 1) await refreshNode(kept[0]);
          else if (kept.length > 1) selectionBar(kept);
        } else if (selectedIds.length) {
          const kept = selectedIds.filter((id) => model.byId.has(id));
          selectedIds = kept;
          renderer.setSelection(kept);
          if (!kept.length) clearPanel();
        }

        paintModes();
        paintActions();
        paintLegend();
        statusLine();
        setBanner('');
        if (!model.nodes.length) {
          setBanner(state.scope === 'cloud'
            ? 'No cloud documents are in the graph yet. Connect a provider in Cloud Explorer and they will appear here.'
            : 'There is nothing to map yet. Import a document or run a discovery search, then reopen the graph.', 'info');
        }
        if (snapshot.truncated) {
          setBanner(`This view is showing the ${snapshot.limit} most connected nodes of ${snapshot.stats.totalNodes}. Zoom in or focus a node to see the rest.`, 'info');
        }
        if (window.GraphStats && typeof window.GraphStats.record === 'function') {
          window.GraphStats.record({ ms: Date.now() - loadStarted, nodes: model.nodes.length, edges: model.edges.length, reused: Boolean(snapshot.build && snapshot.build.reused) });
        }
      } catch (err) {
        setBanner(`The graph could not be loaded: ${err && err.message ? err.message : err}`, 'error', 'Retry', () => void load(opts));
      } finally {
        refreshInFlight = false;
      }
    }

    async function rebuild() {
      const target = api();
      if (!target) return;
      status.textContent = 'Rebuilding from the library…';
      try {
        const result = await target.rebuild({ mode: 'incremental' });
        if (result && result.ok === false) {
          setBanner(result.error || 'The rebuild failed.', 'error');
          return;
        }
        await load({ keepCamera: true, preserveSelection: true, resetPositions: false });
        toast('Graph rebuilt');
      } catch (err) {
        setBanner(`The rebuild failed: ${err.message}`, 'error');
      }
    }

    // ------------------------------------------------------------ search / keys --

    function runSearch(value) {
      query = value;
      renderer.setQuery(query);
      const needle = query.trim().toLowerCase();
      const matches = needle && model
        ? model.nodes.filter((node) => node.label.toLowerCase().includes(needle) || (node.sublabel && node.sublabel.toLowerCase().includes(needle)))
        : [];
      matchLabel.textContent = needle ? `${matches.length}` : '';
      if (matches.length) {
        renderer.setHighlights(matches.map((node) => node.id));
        if (matches.length === 1) renderer.focusOn(matches[0].id, 0.8);
      } else {
        renderer.setHighlights([]);
      }
      statusLine();
      return matches;
    }

    let searchCursor = -1;
    function cycleMatch() {
      const needle = searchInput.value.trim().toLowerCase();
      if (!needle || !model) return;
      const matches = model.nodes.filter((node) => node.label.toLowerCase().includes(needle));
      if (!matches.length) return;
      searchCursor = (searchCursor + 1) % matches.length;
      const node = matches[searchCursor];
      renderer.focusOn(node.id, 0.9);
      renderer.setSelection([node.id]);
      void selectNode(node);
    }

    function onKey(event) {
      if (event.defaultPrevented) return;
      const tag = (event.target && event.target.tagName) || '';
      const typing = tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT';
      if (event.key === '/' && !typing) {
        event.preventDefault();
        searchInput.focus();
        searchInput.select();
        return;
      }
      if (event.key === 'Escape') {
        if (root.classList.contains('kg--immersive')) {
          toggleImmersive();
          return;
        }
        if (typing) {
          searchInput.blur();
          return;
        }
        if (isolating) {
          isolating = null;
          void load({ keepCamera: true });
          return;
        }
        selectedIds = [];
        inspectedId = null;
        renderer.setSelection([]);
        clearPanel();
        return;
      }
      if (typing) return;
      if (event.key === 'f') { renderer.fit(); event.preventDefault(); }
      else if (event.key === 'g') { toggleImmersive(); event.preventDefault(); }
      else if (event.key === '2') { setProjection('2d'); }
      else if (event.key === '3') { setProjection('3d'); }
      else if (event.key === 'i' && inspectedId) {
        const node = model.byId.get(inspectedId);
        if (node) toggleIsolate(node);
      } else if (event.key === 'p' && inspectedId) {
        const node = model.byId.get(inspectedId);
        if (node) {
          const target = api();
          if (target) void target.pin({ nodeId: node.id, pinned: true });
          if (layout) layout.fix(node.id);
          node.pinned = true;
          renderer.draw();
        }
      } else if (event.key === 'Enter' && inspectedId) {
        const node = model.byId.get(inspectedId);
        if (node) { void openNode(node); event.preventDefault(); }
      }
    }

    // ----------------------------------------------------------------- wiring --

    searchInput.addEventListener('input', () => {
      searchCursor = -1;
      runSearch(searchInput.value);
    });
    searchInput.addEventListener('keydown', (event) => {
      if (event.key === 'Enter') {
        event.preventDefault();
        cycleMatch();
      }
      if (event.key === 'Escape') {
        searchInput.value = '';
        searchInput.blur();
        runSearch('');
      }
    });
    document.addEventListener('keydown', onKey);
    remember(() => document.removeEventListener('keydown', onKey));

    const onExternalChange = debounce(() => {
      if (destroyed) return;
      void load({ keepCamera: true, preserveSelection: true });
    }, 600);
    if (api() && api().onChange) remember(api().onChange(() => onExternalChange()));
    if (window.flipbook && window.flipbook.onLibraryChanged) {
      remember(window.flipbook.onLibraryChanged(() => onExternalChange()));
    }

    // ---------------------------------------------------------------- startup --

    const restore = async () => {
      const target = api();
      if (target) {
        const saved = await target.state();
        if (saved && saved.ok && saved.state) {
          const stored = saved.state;
          // The mount options win over the stored view: an embedded graph in the
          // Cloud Explorer must not open on the offline scope because that is
          // what the standalone surface last used.
          state.mode = options.mode ? (options.mode === 'graph' ? 'global' : options.mode) : (stored.mode || state.mode);
          state.scope = options.scope || stored.scope || state.scope;
          state.hiddenNodeKinds = Array.isArray(stored.hiddenNodeKinds) ? stored.hiddenNodeKinds : [];
          state.hiddenEdgeKinds = Array.isArray(stored.hiddenEdgeKinds) ? stored.hiddenEdgeKinds : [];
          state.showAi = Boolean(stored.showAi);
          state.labels = stored.labels !== false;
          state.projection = stored.projection === '3d' ? '3d' : '2d';
          if (stored.selected) inspectedId = stored.selected;
        }
      }
      await load({});
      if (inspectedId && model && model.byId.has(inspectedId)) {
        await refreshNode(inspectedId);
        renderer.setSelection([inspectedId]);
      }
      if (options.focusId && model && model.byId.has(options.focusId)) {
        selectNode(model.byId.get(options.focusId), { focus: true });
      }
    };

    paintModes();
    paintActions();
    void restore();

    // Keep the surface honest while the first snapshot is in flight.
    status.textContent = 'Reading the graph…';

    return {
      destroy() {
        if (destroyed) return;
        destroyed = true;
        clearLater();
        saveState();
        saveLayout();
        for (const disposer of listeners.splice(0)) {
          try { disposer(); } catch (_) { /* a listener that already went away */ }
        }
        if (renderer) renderer.destroy();
        document.body.classList.remove('kg-immersive-open');
        host.replaceChildren();
      },
      refresh: () => load({ keepCamera: true, preserveSelection: true }),
      setScope,
      setMode,
      focus: (nodeId) => {
        if (model && model.byId.has(nodeId)) selectNode(model.byId.get(nodeId), { focus: true });
      },
      getState: () => ({ ...state, selected: inspectedId, query }),
      getModel: () => model,
      setExtraEdges: (next) => {
        options.extraEdges = next;
        return load({ keepCamera: true, preserveSelection: true });
      }
    };
  }

  function mount(host, options = {}) {
    if (!host) return null;
    if (session) session.destroy();
    const created = createSession(host, options);
    session = created;
    return created;
  }

  function destroy() {
    if (session) session.destroy();
    session = null;
  }

  const engine = {
    mount,
    destroy,
    version: 1,
    get session() { return session; },
    getModel: () => (session ? session.getModel() : null),
    getState: () => (session ? session.getState() : null)
  };
  window.KnowledgeGraph = engine;
  // A second, unambiguous name other features can bind to. The Knowledge
  // Evolution surface previously assigned `window.KnowledgeGraph` from a later
  // script tag, which silently took the engine away from every caller. The alias
  // makes the dependency explicit and collision-proof.
  window.FlipbookGraph = engine;
})();
