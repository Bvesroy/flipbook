/* ============================================================================
   Library Explorer — Graph view.

   The Explorer does not own a graph engine. If the dedicated one is present
   (`window.KnowledgeGraph`, from the knowledge-graph feature), this view mounts
   it with the scope that matches the current section and gets out of the way.

   When it is not present, a deliberately small canvas is drawn from
   `explorer:graph`, whose edges are facts already in the database: a shared
   author, a shared category, a shared tag. It is labelled as the simplified view
   rather than presented as the full one, because a user looking at a graph is
   entitled to know what a line means.
   ========================================================================== */
(() => {
  const Contract = window.ExplorerContract;

  const SCOPE_TO_ENGINE = { offline: 'library', cloud: 'cloud', all: 'all' };

  let host = null;
  let engine = null;
  let cleanup = null;

  function engineFor() {
    return window.KnowledgeGraph && typeof window.KnowledgeGraph.mount === 'function'
      ? window.KnowledgeGraph
      : null;
  }

  function mount(container, ctx) {
    host = container;

    if (engineFor()) {
      const options = {
        scope: SCOPE_TO_ENGINE[ctx.scope] || 'library',
        mode: 'graph',
        focusId: ctx.focusId || null,
        embedded: true
      };
      try {
        engine = engineFor().mount(host, options);
      } catch (err) {
        engine = null;
        renderFallback(host, ctx, err);
      }
      return;
    }

    renderFallback(host, ctx, null);
  }

  function renderFallback(container, ctx, mountError) {
    const frame = document.createElement('div');
    frame.className = 'explorer-graph';
    frame.dataset.explorerGraph = '1';
    container.appendChild(frame);

    const strip = document.createElement('div');
    strip.className = 'explorer-strip';
    const label = document.createElement('span');
    label.className = 'explorer-strip__label';
    label.textContent = 'Simplified graph';
    strip.appendChild(label);

    const legend = document.createElement('span');
    legend.className = 'explorer-strip__hint';
    legend.textContent = 'Edges: shared author, category or tag';
    strip.appendChild(legend);

    const actions = document.createElement('div');
    actions.className = 'explorer-strip__segments';
    const fitButton = document.createElement('button');
    fitButton.type = 'button';
    fitButton.className = 'explorer-strip__segment';
    fitButton.textContent = 'Fit';
    actions.appendChild(fitButton);
    strip.appendChild(actions);
    frame.appendChild(strip);

    const canvasHost = document.createElement('div');
    canvasHost.className = 'explorer-graph__canvas';
    frame.appendChild(canvasHost);

    const note = document.createElement('div');
    note.className = 'explorer-graph__note';
    note.textContent = mountError
      ? `The knowledge graph could not start (${mountError.message}). Showing the simplified view.`
      : 'This build does not include the full knowledge graph. Showing relationships already stored in your library.';
    frame.appendChild(note);

    const canvas = document.createElement('canvas');
    canvas.className = 'explorer-graph__surface';
    canvasHost.appendChild(canvas);
    const context = canvas.getContext('2d');

    let destroyed = false;
    let frameRequest = null;
    let graph = { nodes: [], edges: [] };
    let scale = 1;
    let offsetX = 0;
    let offsetY = 0;
    let hovered = null;

    function size() {
      const rect = canvasHost.getBoundingClientRect();
      const ratio = window.devicePixelRatio || 1;
      canvas.width = Math.max(1, Math.round(rect.width * ratio));
      canvas.height = Math.max(1, Math.round(rect.height * ratio));
      canvas.style.width = `${rect.width}px`;
      canvas.style.height = `${rect.height}px`;
      context.setTransform(ratio, 0, 0, ratio, 0, 0);
      return rect;
    }

    function seedPositions(rect) {
      const centreX = rect.width / 2;
      const centreY = rect.height / 2;
      const radius = Math.min(rect.width, rect.height) * 0.36;
      graph.nodes.forEach((node, index) => {
        const angle = (index / Math.max(1, graph.nodes.length)) * Math.PI * 2;
        node.x = centreX + Math.cos(angle) * radius * (0.6 + ((index % 5) / 10));
        node.y = centreY + Math.sin(angle) * radius * (0.6 + ((index % 3) / 10));
        node.vx = 0;
        node.vy = 0;
        node.radius = 4 + Math.min(16, Math.sqrt(node.weight || 1) * 3);
      });
    }

    function tick(rect) {
      const nodes = graph.nodes;
      const byId = new Map(nodes.map((node) => [node.id, node]));

      // Repulsion, computed over a bounded pair count. A few thousand pairs per
      // frame is imperceptible; the alternative — a full n² pass on a large
      // graph — is the reason force layouts freeze.
      for (let i = 0; i < nodes.length; i += 1) {
        const a = nodes[i];
        for (let j = i + 1; j < nodes.length; j += 1) {
          const b = nodes[j];
          let dx = b.x - a.x;
          let dy = b.y - a.y;
          let distance = Math.hypot(dx, dy) || 0.01;
          const minimum = a.radius + b.radius + 18;
          if (distance < minimum) {
            const push = (minimum - distance) / distance * 0.5;
            dx *= push;
            dy *= push;
            a.x -= dx;
            a.y -= dy;
            b.x += dx;
            b.y += dy;
          }
        }
      }

      // Springs pull related documents together.
      for (const edge of graph.edges) {
        const a = byId.get(edge.from);
        const b = byId.get(edge.to);
        if (!a || !b) continue;
        const dx = b.x - a.x;
        const dy = b.y - a.y;
        const distance = Math.hypot(dx, dy) || 0.01;
        const target = 96 + 12 / (edge.weight || 1);
        const force = (distance - target) / distance * 0.02;
        a.x += dx * force;
        a.y += dy * force;
        b.x -= dx * force;
        b.y -= dy * force;
      }

      // A weak pull to the centre keeps disconnected islands on screen.
      const centreX = rect.width / 2;
      const centreY = rect.height / 2;
      for (const node of nodes) {
        node.x += (centreX - node.x) * 0.004;
        node.y += (centreY - node.y) * 0.004;
        node.x = Math.max(28, Math.min(rect.width - 28, node.x));
        node.y = Math.max(28, Math.min(rect.height - 28, node.y));
      }
    }

    function draw() {
      const rect = size();
      context.clearRect(0, 0, rect.width, rect.height);
      context.save();
      context.translate(offsetX, offsetY);
      context.scale(scale, scale);

      context.lineWidth = 0.7;
      for (const edge of graph.edges) {
        const a = graph.nodes.find((node) => node.id === edge.from);
        const b = graph.nodes.find((node) => node.id === edge.to);
        if (!a || !b) continue;
        context.strokeStyle = edge.kind === 'author'
          ? 'rgba(120, 120, 128, 0.32)'
          : edge.kind === 'category'
            ? 'rgba(10, 132, 255, 0.30)'
            : 'rgba(52, 168, 120, 0.30)';
        context.beginPath();
        context.moveTo(a.x, a.y);
        context.lineTo(b.x, b.y);
        context.stroke();
      }

      for (const node of graph.nodes) {
        context.beginPath();
        context.arc(node.x, node.y, node.radius, 0, Math.PI * 2);
        context.fillStyle = node.scope === 'cloud' ? 'rgba(10, 132, 255, 0.72)' : 'rgba(60, 60, 67, 0.72)';
        context.fill();
        if (hovered === node) {
          context.lineWidth = 2;
          context.strokeStyle = 'rgba(10, 132, 255, 0.9)';
          context.stroke();
        }
        if (scale > 0.8) {
          context.fillStyle = 'rgba(60, 60, 67, 0.9)';
          context.font = '11px -apple-system, BlinkMacSystemFont, sans-serif';
          context.textAlign = 'center';
          const text = node.label.length > 34 ? `${node.label.slice(0, 32)}…` : node.label;
          context.fillText(text, node.x, node.y + node.radius + 12);
        }
      }
      context.restore();
    }

    function loop(remaining) {
      if (destroyed) return;
      const rect = size();
      tick(rect);
      draw();
      if (remaining > 0) frameRequest = requestAnimationFrame(() => loop(remaining - 1));
    }

    function screenToWorld(clientX, clientY) {
      const rect = canvas.getBoundingClientRect();
      return {
        x: (clientX - rect.left - offsetX) / scale,
        y: (clientY - rect.top - offsetY) / scale
      };
    }

    function nodeAt(clientX, clientY) {
      const point = screenToWorld(clientX, clientY);
      let best = null;
      let bestDistance = Infinity;
      for (const node of graph.nodes) {
        const distance = Math.hypot(node.x - point.x, node.y - point.y);
        if (distance <= node.radius + 4 && distance < bestDistance) {
          best = node;
          bestDistance = distance;
        }
      }
      return best;
    }

    function onMove(event) {
      const node = nodeAt(event.clientX, event.clientY);
      if (node !== hovered) {
        hovered = node;
        canvas.style.cursor = node ? 'pointer' : panning ? 'grabbing' : 'grab';
        draw();
      }
    }

    let panning = false;
    let panStart = null;

    function onDown(event) {
      const node = nodeAt(event.clientX, event.clientY);
      if (node) {
        canvas.dataset.pressedNode = node.id;
        return;
      }
      panning = true;
      panStart = { x: event.clientX - offsetX, y: event.clientY - offsetY };
      canvas.style.cursor = 'grabbing';
    }

    function onUp(event) {
      const pressed = canvas.dataset.pressedNode;
      delete canvas.dataset.pressedNode;
      if (pressed) {
        const node = graph.nodes.find((entry) => entry.id === pressed);
        const row = node && (ctx.rows || []).find((doc) => Number(doc.id) === Number(node.bookId));
        if (row) ctx.api.open(row);
        else if (node && node.bookId) ctx.api.open({ id: node.bookId, title: node.label });
        return;
      }
      if (panning) {
        panning = false;
        panStart = null;
        canvas.style.cursor = 'grab';
      }
    }

    function onDrag(event) {
      if (!panning || !panStart) return;
      offsetX = event.clientX - panStart.x;
      offsetY = event.clientY - panStart.y;
      draw();
    }

    function onWheel(event) {
      event.preventDefault();
      const rect = canvas.getBoundingClientRect();
      const pointerX = event.clientX - rect.left;
      const pointerY = event.clientY - rect.top;
      const next = Math.max(0.35, Math.min(3, scale * (event.deltaY > 0 ? 0.94 : 1.06)));
      // Zoom around the pointer rather than the origin, which is what makes a
      // wheel feel like a lens instead of a scrollbar.
      offsetX = pointerX - ((pointerX - offsetX) * next) / scale;
      offsetY = pointerY - ((pointerY - offsetY) * next) / scale;
      scale = next;
      draw();
    }

    function fit() {
      const rect = canvasHost.getBoundingClientRect();
      scale = 1;
      offsetX = 0;
      offsetY = 0;
      seedPositions(rect);
      loop(220);
    }

    fitButton.addEventListener('click', fit);
    canvas.addEventListener('mousemove', onMove);
    canvas.addEventListener('mousedown', onDown);
    window.addEventListener('mouseup', onUp);
    window.addEventListener('mousemove', onDrag);
    canvas.addEventListener('wheel', onWheel, { passive: false });

    const observer = typeof ResizeObserver === 'function'
      ? new ResizeObserver(() => {
        const rect = size();
        seedPositions(rect);
        draw();
      })
      : null;
    if (observer) observer.observe(canvasHost);

    (async () => {
      const api = window.flipbook && window.flipbook.explorer;
      if (!api) {
        note.textContent = 'The library bridge is not available in this window.';
        return;
      }
      try {
        const data = await api.graph({ scope: ctx.scope, filters: ctx.filters, limit: 300 });
        if (destroyed) return;
        graph = {
          nodes: (data.nodes || []).map((node) => ({ ...node, weight: Number(node.weight) || 1 })),
          edges: data.edges || []
        };
        if (!graph.nodes.length) {
          note.textContent = 'No connections to draw yet. Import a few documents that share an author, category or tag.';
          draw();
          return;
        }
        const rect = size();
        seedPositions(rect);
        loop(260);
      } catch (err) {
        note.textContent = `The graph could not be built: ${err.message}`;
      }
    })();

    cleanup = () => {
      destroyed = true;
      if (frameRequest) cancelAnimationFrame(frameRequest);
      if (observer) observer.disconnect();
      canvas.removeEventListener('mousemove', onMove);
      canvas.removeEventListener('mousedown', onDown);
      window.removeEventListener('mouseup', onUp);
      window.removeEventListener('mousemove', onDrag);
      canvas.removeEventListener('wheel', onWheel);
    };
  }

  function destroy() {
    if (engine && typeof engine.destroy === 'function') {
      try { engine.destroy(); } catch (_) {}
    }
    engine = null;
    if (cleanup) {
      try { cleanup(); } catch (_) {}
      cleanup = null;
    }
    host = null;
  }

  window.ExplorerViews = window.ExplorerViews || {};
  window.ExplorerViews.graph = { id: 'graph', mount, destroy };
})();
