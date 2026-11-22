/* ============================================================================
   Knowledge Evolution: the map.

   A canvas, not a physics toy. Positions are computed deterministically from the
   clusters the engine already found: a cluster gets a centre on a ring ordered by
   size, and its members are placed with a golden-angle spiral inside it. The
   consequences are the ones that matter for reading a map:

     - the same library draws the same picture twice, so a change in the map is a
       change in the data rather than a different random seed;
     - clusters are visible as regions instead of being implied by a colour, and
       two clusters that share concepts sit next to each other on the ring;
     - nothing jitters, so hovering and clicking are reliable.

   Edges are drawn by kind. A citation or a curated prerequisite is solid; a
   co-occurrence or an accepted suggestion is dashed and lighter. That is the same
   distinction the engine makes, rendered where it cannot be missed.

   Scale: a library of 20,000 nodes is not drawn at once. The map draws the
   strongest nodes up to a budget, says so in the toolbar, and the search box is
   the way to reach the rest. A canvas that tries to draw everything is a canvas
   nobody can read.
   ========================================================================== */

(() => {
  'use strict';

  const MAX_NODES = 1400;

  const KIND_COLORS = {
    book: '#3f6f9c',
    paper: '#7a5ea8',
    subject: '#b06a2c',
    concept: '#8a8f5a',
    author: '#6b6b6b',
    collection: '#a08a6a',
    institution: '#2e8b57',
    note: '#c0574a',
    highlight: '#c98a3a'
  };

  const FACT_EDGES = new Set(['cites', 'cited-by', 'authored-by', 'member-of', 'annotated-with', 'prerequisite', 'affiliated-with']);

  const state = {
    nodes: [],
    edges: [],
    byId: new Map(),
    view: { k: 1, x: 0, y: 0 },
    hover: null,
    selectedId: null,
    showLabels: true,
    kinds: new Set(['book', 'paper', 'subject', 'concept', 'author', 'collection', 'institution', 'note', 'highlight']),
    query: '',
    canvas: null,
    frame: 0,
    width: 0,
    height: 0,
    truncated: false
  };

  function hash(value) {
    let h = 2166136261;
    const text = String(value);
    for (let i = 0; i < text.length; i += 1) {
      h ^= text.charCodeAt(i);
      h = Math.imul(h, 16777619);
    }
    return (h >>> 0) / 4294967296;
  }

  /** Deterministic layout: cluster centres on a ring, members on a spiral. */
  function layout(nodes, clusters) {
    const groups = new Map();
    const unclustered = [];
    const clusterById = new Map((clusters || []).map((cluster) => [cluster.id, cluster]));
    for (const node of nodes) {
      const id = node.cluster ? node.cluster.id : null;
      if (id && clusterById.has(id)) {
        if (!groups.has(id)) groups.set(id, []);
        groups.get(id).push(node);
      } else {
        unclustered.push(node);
      }
    }
    const ordered = [...groups.entries()]
      .map(([id, members]) => ({ id, members, cluster: clusterById.get(id) }))
      .sort((a, b) => b.members.length - a.members.length || a.id.localeCompare(b.id));

    const total = Math.max(1, nodes.length);
    const ringRadius = 150 + Math.sqrt(total) * 26;
    const placed = new Map();

    ordered.forEach((group, index) => {
      // Golden angle keeps adjacent clusters from lining up on a spoke.
      const angle = index * 2.399963229728653;
      const ring = ringRadius * (index === 0 ? 0.42 : 0.72 + 0.28 * hash(group.id));
      const cx = Math.cos(angle) * ring;
      const cy = Math.sin(angle) * ring;
      const members = [...group.members].sort((a, b) => b.weight - a.weight || a.id.localeCompare(b.id));
      const step = 16 + Math.sqrt(group.members.length) * 7;
      members.forEach((node, memberIndex) => {
        const radius = memberIndex === 0 ? 0 : step * Math.sqrt(memberIndex);
        const memberAngle = memberIndex * 2.399963229728653;
        placed.set(node.id, {
          x: cx + Math.cos(memberAngle) * radius,
          y: cy + Math.sin(memberAngle) * radius,
          cluster: group.cluster
        });
      });
    });

    // Unclustered nodes orbit the outside, where they read as "not grouped yet".
    unclustered.forEach((node, index) => {
      const angle = (index / Math.max(1, unclustered.length)) * Math.PI * 2;
      const radius = ringRadius * 1.28;
      placed.set(node.id, {
        x: Math.cos(angle) * radius,
        y: Math.sin(angle) * radius,
        cluster: null
      });
    });

    return placed;
  }

  function radiusFor(node, maxWeight) {
    const base = 3 + 10 * Math.sqrt(Math.max(0.01, node.weight || 0.01) / Math.max(0.01, maxWeight));
    return node.kind === 'book' || node.kind === 'paper' ? base + 1.5 : base;
  }

  function confidenceAlpha(edge) {
    return 0.12 + 0.55 * Math.max(0, Math.min(1, edge.confidence == null ? 0.5 : edge.confidence));
  }

  function setGraph(graphPayload, clusters) {
    const all = (graphPayload && graphPayload.nodes) || [];
    const visible = all
      .filter((node) => state.kinds.has(node.kind))
      .slice()
      .sort((a, b) => (b.weight || 0) - (a.weight || 0) || a.id.localeCompare(b.id))
      .slice(0, MAX_NODES);
    state.truncated = all.length > visible.length;
    state.nodes = visible;
    state.byId = new Map(visible.map((node) => [node.id, node]));
    const positions = layout(visible, clusters || []);
    for (const node of state.nodes) {
      const position = positions.get(node.id);
      node.x = position ? position.x : 0;
      node.y = position ? position.y : 0;
      if (position && position.cluster) node.cluster = node.cluster || position.cluster;
    }
    const visibleIds = new Set(state.nodes.map((node) => node.id));
    state.edges = ((graphPayload && graphPayload.edges) || [])
      .filter((edge) => visibleIds.has(edge.from) && visibleIds.has(edge.to));
    fit();
  }

  function fit() {
    if (!state.canvas || !state.nodes.length) return;
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (const node of state.nodes) {
      minX = Math.min(minX, node.x);
      minY = Math.min(minY, node.y);
      maxX = Math.max(maxX, node.x);
      maxY = Math.max(maxY, node.y);
    }
    const pad = 60;
    const width = Math.max(1, state.width - pad * 2);
    const height = Math.max(1, state.height - pad * 2);
    const spanX = Math.max(1, maxX - minX);
    const spanY = Math.max(1, maxY - minY);
    const k = Math.min(width / spanX, height / spanY, 2.2);
    state.view.k = k;
    state.view.x = pad + width / 2 - ((minX + maxX) / 2) * k;
    state.view.y = pad + height / 2 - ((minY + maxY) / 2) * k;
    draw();
  }

  function screenOf(node) {
    return {
      x: node.x * state.view.k + state.view.x,
      y: node.y * state.view.k + state.view.y
    };
  }

  function draw() {
    const canvas = state.canvas;
    if (!canvas) return;
    const context = canvas.getContext('2d');
    const dpr = window.devicePixelRatio || 1;
    const w = state.width;
    const h = state.height;
    if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
      canvas.width = Math.round(w * dpr);
      canvas.height = Math.round(h * dpr);
    }
    context.setTransform(dpr, 0, 0, dpr, 0, 0);
    context.clearRect(0, 0, w, h);

    const styles = getComputedStyle(document.documentElement);
    const textPrimary = styles.getPropertyValue('--fg-primary').trim() || '#1c1a18';
    const textMuted = styles.getPropertyValue('--fg-tertiary').trim() || '#86807a';
    const hairline = styles.getPropertyValue('--border-hairline').trim() || 'rgba(0,0,0,0.08)';

    if (!state.nodes.length) {
      context.fillStyle = textMuted;
      context.font = '13px -apple-system, system-ui, sans-serif';
      context.textAlign = 'center';
      context.fillText('No nodes yet. Add a document or run a discovery search.', w / 2, h / 2);
      return;
    }

    const maxWeight = state.nodes.reduce((max, node) => Math.max(max, node.weight || 0), 0.01);

    // Edges first so nodes sit on top. Two passes keep the inference layer under
    // the factual layer instead of over it.
    for (const pass of ['derived', 'fact']) {
      for (const edge of state.edges) {
        const isFact = FACT_EDGES.has(edge.kind) || edge.origin === 'citation' || edge.origin === 'user' || edge.origin === 'taxonomy';
        if ((pass === 'fact') !== isFact) continue;
        const a = state.byId.get(edge.from);
        const b = state.byId.get(edge.to);
        if (!a || !b) continue;
        const pa = screenOf(a);
        const pb = screenOf(b);
        const highlighted = state.selectedId && (edge.from === state.selectedId || edge.to === state.selectedId);
        context.beginPath();
        context.strokeStyle = highlighted ? textPrimary : (isFact ? hairline : textMuted);
        context.globalAlpha = isFact ? (highlighted ? 0.85 : confidenceAlpha(edge) * 0.7) : (highlighted ? 0.6 : confidenceAlpha(edge) * 0.4);
        context.lineWidth = isFact ? (highlighted ? 1.4 : 0.8) : 0.7;
        if (!isFact) context.setLineDash([3, 4]);
        else context.setLineDash([]);
        context.moveTo(pa.x, pa.y);
        context.lineTo(pb.x, pb.y);
        context.stroke();
      }
    }
    context.globalAlpha = 1;
    context.setLineDash([]);

    // Nodes.
    for (const node of state.nodes) {
      const point = screenOf(node);
      const radius = radiusFor(node, maxWeight) * Math.min(2, Math.sqrt(state.view.k));
      const selected = node.id === state.selectedId;
      const hovered = state.hover && node.id === state.hover.id;
      const color = (node.cluster && node.cluster.color) || KIND_COLORS[node.kind] || textMuted;
      context.beginPath();
      context.fillStyle = color;
      context.globalAlpha = hovered || selected ? 1 : 0.86;
      context.arc(point.x, point.y, radius, 0, Math.PI * 2);
      context.fill();
      if (selected) {
        context.strokeStyle = textPrimary;
        context.lineWidth = 1.6;
        context.stroke();
      } else if (node.kind === 'subject') {
        // A ring, not a filled disc: a curated label and a document are
        // different kinds of thing and should not look interchangeable.
        context.strokeStyle = getComputedStyle(document.documentElement).getPropertyValue('--bg-elevated').trim() || '#fff';
        context.lineWidth = 1.4;
        context.stroke();
      }
    }
    context.globalAlpha = 1;

    // Labels, capped and only where there is room.
    if (state.showLabels && state.view.k > 0.55) {
      const labelled = state.nodes
        .filter((node) => (node.weight || 0) > maxWeight * 0.22 || node.id === state.selectedId || (state.hover && state.hover.id === node.id))
        .slice(0, 60);
      context.font = '11px -apple-system, system-ui, sans-serif';
      context.textAlign = 'left';
      context.textBaseline = 'middle';
      for (const node of labelled) {
        const point = screenOf(node);
        const radius = radiusFor(node, maxWeight) * Math.min(2, Math.sqrt(state.view.k));
        const label = String(node.label || '').slice(0, 34);
        if (!label) continue;
        const metrics = context.measureText(label);
        context.fillStyle = 'rgba(247,246,244,0.82)';
        context.fillRect(point.x + radius + 3, point.y - 7, metrics.width + 4, 14);
        context.fillStyle = textPrimary;
        context.fillText(label, point.x + radius + 5, point.y);
      }
    }
  }

  function hitTest(clientX, clientY) {
    const rect = state.canvas.getBoundingClientRect();
    const x = clientX - rect.left;
    const y = clientY - rect.top;
    let best = null;
    let bestDelta = 14;
    const maxWeight = state.nodes.reduce((max, node) => Math.max(max, node.weight || 0), 0.01);
    for (const node of state.nodes) {
      const point = screenOf(node);
      const radius = radiusFor(node, maxWeight) * Math.min(2, Math.sqrt(state.view.k));
      const delta = Math.hypot(point.x - x, point.y - y);
      if (delta <= Math.max(8, radius + 4) && delta < bestDelta + radius) {
        best = node;
        bestDelta = delta;
      }
    }
    return best;
  }

  // ---------------------------------------------------------------- surface --

  function paint(main, ctx) {
    const { el, button, chip, emptyState, fmt } = ctx;

    const wrap = el('div', 'kb-surface kb-map');
    const head = ctx.sectionHead(
      'The map',
      'Documents, the subjects they mention, and the connections the engine can support. Edges are solid only when the claim is factual.',
      [
        button('Fit', { icon: 'compass', onClick: () => fit() }),
        button('Refresh', { icon: 'refresh', onClick: () => ctx.refresh() })
      ]
    );
    wrap.append(head);

    const toolbar = el('div', 'kb-toolbar');
    const search = el('input', 'kb-input');
    search.type = 'search';
    search.placeholder = 'Find a document, subject or author';
    search.value = state.query || '';
    search.setAttribute('aria-label', 'Search the map');
    search.addEventListener('input', () => {
      state.query = search.value.trim().toLowerCase();
      renderList();
    });
    toolbar.append(search);

    const kindLabels = {
      book: 'Documents',
      paper: 'Catalogue',
      subject: 'Subjects',
      concept: 'Concepts',
      author: 'Authors',
      collection: 'Collections',
      institution: 'Institutions',
      note: 'Notes',
      highlight: 'Highlights'
    };
    for (const kind of ['book', 'paper', 'subject', 'concept', 'author', 'collection', 'institution', 'note', 'highlight']) {
      const toggle = chip(kindLabels[kind], {
        tone: state.kinds.has(kind) ? 'on' : '',
        onClick: () => {
          if (state.kinds.has(kind)) state.kinds.delete(kind);
          else state.kinds.add(kind);
          toggle.classList.toggle('kb-chip--on', state.kinds.has(kind));
          rebuild();
        }
      });
      toolbar.append(toggle);
    }
    wrap.append(toolbar);

    const stage = el('div', 'kb-stage');
    const canvas = document.createElement('canvas');
    canvas.className = 'kb-canvas';
    canvas.setAttribute('aria-label', 'Knowledge map. Use the list beside it for a linear view.');
    canvas.setAttribute('role', 'img');
    canvas.tabIndex = 0;
    stage.append(canvas);

    const side = el('div', 'kb-side');
    const sideTitle = el('div', 'kb-side__title', 'List view');
    const sideList = el('div', 'kb-side__list');
    side.append(sideTitle, sideList);
    stage.append(side);
    wrap.append(stage);

    const footer = el('div', 'kb-legend');
    footer.append(el('span', 'kb-legend__item kb-legend__item--solid', 'fact or citation'));
    footer.append(el('span', 'kb-legend__item kb-legend__item--dashed', 'inference (co-occurrence)'));
    const truncated = el('span', 'kb-legend__note');
    footer.append(truncated);
    wrap.append(footer);

    main.append(wrap);

    state.canvas = canvas;
    canvas.addEventListener('mousedown', onPointerDown);
    canvas.addEventListener('mousemove', onPointerMove);
    canvas.addEventListener('mouseleave', () => { state.hover = null; canvas.style.cursor = 'default'; draw(); });
    canvas.addEventListener('wheel', onWheel, { passive: false });
    canvas.addEventListener('click', (event) => {
      const node = hitTest(event.clientX, event.clientY);
      if (!node) return;
      state.selectedId = node.id;
      ctx.select(node);
      draw();
      highlightList(node.id);
    });
    canvas.addEventListener('dblclick', (event) => {
      const node = hitTest(event.clientX, event.clientY);
      if (!node) return;
      openNode(node);
    });
    canvas.addEventListener('keydown', (event) => {
      if (event.key === 'ArrowRight' || event.key === 'ArrowDown') {
        event.preventDefault();
        stepSelection(1);
      } else if (event.key === 'ArrowLeft' || event.key === 'ArrowUp') {
        event.preventDefault();
        stepSelection(-1);
      } else if (event.key === 'Enter' && state.selectedId) {
        const node = state.byId.get(state.selectedId);
        if (node) openNode(node);
      }
    });

    const resize = new ResizeObserver(() => {
      state.width = Math.max(240, stage.clientWidth);
      state.height = Math.max(280, stage.clientHeight);
      draw();
    });
    resize.observe(stage);
    state.width = Math.max(240, stage.clientWidth || 800);
    state.height = Math.max(280, stage.clientHeight || 480);

    let listItems = [];

    function renderList() {
      const query = state.query;
      const items = state.nodes
        .filter((node) => !query || String(node.label || '').toLowerCase().includes(query))
        .slice(0, 80);
      sideList.replaceChildren();
      listItems = [];
      if (!items.length) {
        sideList.append(el('p', 'kb-muted', state.nodes.length ? 'No node matches that search.' : 'The map is empty.'));
        return;
      }
      for (const node of items) {
        const row = el('button', 'kb-side__row');
        row.type = 'button';
        const dot = el('span', 'kb-swatch');
        dot.style.background = (node.cluster && node.cluster.color) || KIND_COLORS[node.kind] || 'var(--fg-tertiary)';
        row.append(dot);
        const text = el('span', 'kb-side__text');
        text.append(el('span', 'kb-side__label', node.label));
        text.append(el('span', 'kb-side__meta', `${fmt.kind(node.kind)} · ${fmt.number(node.degree || 0)} connections`));
        row.append(text);
        row.addEventListener('click', () => {
          state.selectedId = node.id;
          ctx.select(node);
          draw();
          highlightList(node.id);
        });
        row.addEventListener('dblclick', () => openNode(node));
        row.dataset.nodeId = node.id;
        listItems.push(row);
        sideList.append(row);
      }
    }

    function highlightList(id) {
      for (const row of listItems) row.classList.toggle('is-active', row.dataset.nodeId === id);
      const active = listItems.find((row) => row.dataset.nodeId === id);
      if (active) active.scrollIntoView({ block: 'nearest' });
    }

    function stepSelection(delta) {
      const index = state.nodes.findIndex((node) => node.id === state.selectedId);
      const next = state.nodes[Math.max(0, Math.min(state.nodes.length - 1, index + delta))];
      if (!next) return;
      state.selectedId = next.id;
      ctx.select(next);
      draw();
      highlightList(next.id);
    }

    async function rebuild() {
      const asOf = ctx.state.asOf;
      const result = await ctx.call('map', () => ctx.api().map(asOf ? { asOf } : {}));
      if (result && result.ok) {
        setGraph(result.graph, (ctx.state.clusters && ctx.state.clusters.items) || []);
        truncated.textContent = state.truncated
          ? `Drawing the ${state.nodes.length} strongest of ${result.graph.nodes.length} nodes; use search for the rest.`
          : '';
        renderHistorical(result, asOf);
        renderList();
      } else if (result) {
        state.nodes = [];
        state.edges = [];
        renderList();
        draw();
        main.append(emptyState('Nothing to map yet', result.message || 'Add a document, or run a discovery search, and the map will fill itself from what is stored.'));
      }
    }

    /** A reconstructed instant is labelled as such, with a way back to live. */
    function renderHistorical(result, asOf) {
      const existing = wrap.querySelector('.kb-historical');
      if (existing) existing.remove();
      if (!asOf) return;
      const banner = el('div', 'kb-historical');
      banner.append(el('span', 'kb-kicker', 'Historical view'));
      banner.append(el('span', null, `Reconstructed as of ${ctx.fmt.date(result.asOf || asOf)} from dated rows. Undated documents are not shown.`));
      banner.append(button('Back to live', {
        icon: 'refresh',
        onClick: () => {
          ctx.state.asOf = null;
          ctx.state.pointBasis = null;
          rebuild();
        }
      }));
      wrap.insertBefore(banner, stage);
    }

    async function bootstrap() {
      await ctx.ensureStatus();
      // Clusters are needed for the regions and colours; load them in the same
      // pass so the first paint is not a random cloud that redraws a moment later.
      const clusters = await ctx.call('clusters', () => ctx.api().clusters({}));
      if (clusters && clusters.ok) ctx.state.clusters = clusters;
      await rebuild();
    }

    async function openNode(node) {
      if (node.kind === 'book' || node.kind === 'paper') {
        const bookId = node.kind === 'book' ? node.refId : node.payload && node.payload.bookId;
        if (node.kind === 'paper') {
          ctx.notify('This paper is in the catalogue, not the library. Open it from Discover to read the source.');
          return;
        }
        if (window.TabManager && typeof window.TabManager.openBook === 'function' && bookId) {
          window.Knowledge.close();
          await window.TabManager.openBook(bookId);
          return;
        }
      }
      if (node.payload && node.payload.url && ctx.api().openExternal) {
        const result = await ctx.call('open', () => ctx.api().openExternal(node.payload.url));
        if (result && result.ok) ctx.notify('Opened in your browser.');
        return;
      }
      state.selectedId = node.id;
      ctx.select(node);
      highlightList(node.id);
      draw();
    }

    renderList();
    void bootstrap();
  }

  // -------------------------------------------------------------- gestures --

  let drag = null;

  function onPointerDown(event) {
    if (event.button !== 0) return;
    drag = { x: event.clientX, y: event.clientY, vx: state.view.x, vy: state.view.y, moved: false };
    state.canvas.setPointerCapture(event.pointerId);
  }

  function onPointerMove(event) {
    if (drag) {
      const dx = event.clientX - drag.x;
      const dy = event.clientY - drag.y;
      if (Math.abs(dx) + Math.abs(dy) > 2) drag.moved = true;
      state.view.x = drag.vx + dx;
      state.view.y = drag.vy + dy;
      draw();
      return;
    }
    const node = hitTest(event.clientX, event.clientY);
    state.canvas.style.cursor = node ? 'pointer' : 'grab';
    if ((node && state.hover && node.id !== state.hover.id) || (!node && state.hover) || (node && !state.hover)) {
      state.hover = node;
      draw();
    }
  }

  function onWheel(event) {
    event.preventDefault();
    const rect = state.canvas.getBoundingClientRect();
    const x = event.clientX - rect.left;
    const y = event.clientY - rect.top;
    const factor = Math.exp(-event.deltaY * 0.0015);
    const next = Math.max(0.2, Math.min(6, state.view.k * factor));
    state.view.x = x - ((x - state.view.x) * next) / state.view.k;
    state.view.y = y - ((y - state.view.y) * next) / state.view.k;
    state.view.k = next;
    draw();
  }

  if (window.Knowledge) {
    window.Knowledge.registerSurface('map', { paint });
  }

  // Namespaced deliberately: `window.KnowledgeGraph` is the shared graph engine
  // owned by the Knowledge Graph section (renderer/graph/view.js), and this
  // canvas is a different renderer for a different question. Reusing that name
  // would replace the shared engine for every other feature at load time.
  window.KnowledgeEvolutionGraph = { setGraph, layout, draw, state, FACT_EDGES };
})();
