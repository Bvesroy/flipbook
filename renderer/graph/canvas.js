/* ============================================================================
   Knowledge Graph: the canvas.

   One canvas, one animation frame, one camera. Everything the reader does to the
   picture — pan, zoom, drag, hover, select, box-select, focus, flip to 3D — is
   handled here, and everything about what a node *means* comes from the model.

   Rendering decisions worth stating:

     * **Canvas 2D, not SVG.** The graph targets thousands of nodes. SVG creates
       a DOM node per element and re-layouts on every frame; canvas draws into one
       surface. Nodes are batched by shape and edges by style so a dense graph is
       a few hundred path operations, not one per edge.
     * **Level of detail is not decoration.** Below 0.32 scale the graph draws
       clusters, not nodes: a 4,000-node graph at that zoom is a few dozen bubbles
       and stays readable. Between 0.32 and 0.75 it draws small nodes and only
       the important labels. Above that it draws labels and detail.
     * **Layout is budgeted.** The simulation is stepped only while it is still
       moving, and the number of steps per frame shrinks as the node count grows.
       Interaction freezes it, so dragging never fights the physics.
     * **3D is a projection, not a second engine.** The same simulation carries a
       z coordinate; 3D mode is a perspective camera over the same data. Nothing
       is re-laid out when the mode changes, so the reader does not lose their
       place.
   ========================================================================== */
(function (root) {
  'use strict';
  const Model = root.GraphModel;
  const QUALITY = { low: 1, high: 2 };

  function clamp(value, min, max) {
    return Math.min(max, Math.max(min, value));
  }

  function createRenderer(options = {}) {
    const canvas = options.canvas;
    const ctx = canvas.getContext('2d', { alpha: true, desynchronized: true });
    const callbacks = options.callbacks || {};
    let layout = options.layout;
    let model = options.model || null;
    let running = false;
    let frameHandle = 0;
    let dirty = true;
    let dead = false;
    let dpr = clamp(window.devicePixelRatio || 1, 1, QUALITY.high);
    let width = 0;
    let height = 0;

    const camera = { x: 0, y: 0, scale: 0.75, yaw: -0.42, pitch: 0.28 };
    let projection = options.projection === '3d' ? '3d' : '2d';

    let hoverId = null;
    let selected = new Set();
    let highlights = new Set();
    let query = '';
    let dragging = null;
    let panning = null;
    let boxing = null;
    let lastPointer = { x: 0, y: 0 };
    let dragMoved = false;
    let grid = null;
    let gridDirty = true;
    let labelBudget = 420;
    let dark = Model.isDark();
    let visibilityCache = null;
    let externalHighlights = new Set();
    let clusterHits = [];

    const media = window.matchMedia ? window.matchMedia('(prefers-color-scheme: dark)') : null;
    const onTheme = () => {
      dark = Model.isDark();
      dirty = true;
    };

    // ------------------------------------------------------------------ size --

    function resize() {
      const rect = canvas.getBoundingClientRect();
      width = Math.max(1, Math.floor(rect.width));
      height = Math.max(1, Math.floor(rect.height));
      dpr = clamp(window.devicePixelRatio || 1, 1, QUALITY.high);
      canvas.width = Math.floor(width * dpr);
      canvas.height = Math.floor(height * dpr);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      dirty = true;
    }

    const observer = typeof ResizeObserver === 'function' ? new ResizeObserver(resize) : null;
    if (observer) observer.observe(canvas);

    // -------------------------------------------------------------- transform --

    function worldToScreen(x, y, z = 0) {
      if (projection === '2d') {
        return {
          x: (x - camera.x) * camera.scale + width / 2,
          y: (y - camera.y) * camera.scale + height / 2,
          depth: 0,
          factor: 1
        };
      }
      const cosY = Math.cos(camera.yaw);
      const sinY = Math.sin(camera.yaw);
      const cosX = Math.cos(camera.pitch);
      const sinX = Math.sin(camera.pitch);
      const rx = x * cosY - z * sinY;
      const rz = x * sinY + z * cosY;
      const ry = y * cosX - rz * sinX;
      const rz2 = y * sinX + rz * cosX;
      const focal = 900;
      const factor = focal / Math.max(120, focal + rz2);
      return {
        x: (rx * factor - camera.x) * camera.scale + width / 2,
        y: (ry * factor - camera.y) * camera.scale + height / 2,
        depth: rz2,
        factor
      };
    }

    function screenToWorld(screenX, screenY) {
      return {
        x: (screenX - width / 2) / camera.scale + camera.x,
        y: (screenY - height / 2) / camera.scale + camera.y
      };
    }

    // ------------------------------------------------------------ hit testing --

    function rebuildGrid() {
      if (!model) { grid = null; return; }
      const cell = 72;
      grid = new Map();
      for (const node of model.nodes) {
        const screen = worldToScreen(node.x, node.y, node.z);
        if (screen.x < -80 || screen.y < -80 || screen.x > width + 80 || screen.y > height + 80) continue;
        const key = `${Math.floor(screen.x / cell)},${Math.floor(screen.y / cell)}`;
        const bucket = grid.get(key);
        if (bucket) bucket.push(node);
        else grid.set(key, [node]);
      }
      gridDirty = false;
    }

    function hitTest(screenX, screenY) {
      if (!model) return null;
      if (projection === '3d' || !grid || gridDirty) {
        let best = null;
        let bestDistance = Infinity;
        for (const node of model.nodes) {
          const screen = worldToScreen(node.x, node.y, node.z);
          const radius = Math.max(6, node.radius * camera.scale * screen.factor) + 4;
          const distance = Math.hypot(screen.x - screenX, screen.y - screenY);
          if (distance <= radius && distance < bestDistance) {
            best = node;
            bestDistance = distance;
          }
        }
        return best;
      }
      const cell = 72;
      const cx = Math.floor(screenX / cell);
      const cy = Math.floor(screenY / cell);
      let best = null;
      let bestDistance = Infinity;
      for (let ox = -1; ox <= 1; ox += 1) {
        for (let oy = -1; oy <= 1; oy += 1) {
          const bucket = grid.get(`${cx + ox},${cy + oy}`);
          if (!bucket) continue;
          for (const node of bucket) {
            const screen = worldToScreen(node.x, node.y, 0);
            const radius = Math.max(6, node.radius * camera.scale) + 4;
            const distance = Math.hypot(screen.x - screenX, screen.y - screenY);
            if (distance <= radius && distance < bestDistance) {
              best = node;
              bestDistance = distance;
            }
          }
        }
      }
      return best;
    }

    // --------------------------------------------------------------- styling --

    function nodeColor(kind) {
      return Model.colorOf(kind, dark);
    }

    function dimFor(node) {
      if (!selected.size && !hoverId) return 1;
      if (selected.has(node.id) || node.id === hoverId) return 1;
      if (hoverId && model) {
        for (const { peer } of model.adjacency.get(hoverId) || []) {
          if (peer === node.id) return 0.85;
        }
      }
      if (selected.size) {
        for (const id of selected) {
          for (const { peer } of model.adjacency.get(id) || []) {
            if (peer === node.id) return 0.55;
          }
        }
        return 0.16;
      }
      return 0.35;
    }

    function drawNodeShape(x, y, radius, kind, alpha) {
      const shape = (Model.KINDS[kind] || Model.KINDS.concept).shape;
      ctx.globalAlpha = alpha;
      ctx.beginPath();
      if (shape === 'circle') {
        ctx.arc(x, y, radius, 0, Math.PI * 2);
      } else if (shape === 'diamond') {
        ctx.moveTo(x, y - radius * 1.25);
        ctx.lineTo(x + radius * 1.1, y);
        ctx.lineTo(x, y + radius * 1.25);
        ctx.lineTo(x - radius * 1.1, y);
        ctx.closePath();
      } else if (shape === 'square') {
        ctx.rect(x - radius * 0.95, y - radius * 0.95, radius * 1.9, radius * 1.9);
      } else if (shape === 'hex') {
        for (let i = 0; i < 6; i += 1) {
          const angle = (Math.PI / 3) * i - Math.PI / 6;
          const px = x + Math.cos(angle) * radius * 1.15;
          const py = y + Math.sin(angle) * radius * 1.15;
          if (i === 0) ctx.moveTo(px, py);
          else ctx.lineTo(px, py);
        }
        ctx.closePath();
      } else if (shape === 'ring') {
        ctx.arc(x, y, radius, 0, Math.PI * 2);
        ctx.moveTo(x + radius * 0.45, y);
        ctx.arc(x, y, radius * 0.45, 0, Math.PI * 2, true);
      } else if (shape === 'pill') {
        const w = radius * 1.9;
        const h = radius * 1.15;
        const r = h / 2;
        ctx.moveTo(x - w / 2 + r, y - h / 2);
        ctx.lineTo(x + w / 2 - r, y - h / 2);
        ctx.arc(x + w / 2 - r, y, r, -Math.PI / 2, Math.PI / 2);
        ctx.lineTo(x - w / 2 + r, y + h / 2);
        ctx.arc(x - w / 2 + r, y, r, Math.PI / 2, -Math.PI / 2);
        ctx.closePath();
      } else if (shape === 'bar') {
        const h = Math.max(2, radius * 0.55);
        ctx.rect(x - radius, y - h / 2, radius * 2, h);
      } else if (shape === 'stack') {
        ctx.rect(x - radius, y - radius * 0.7, radius * 2, radius * 1.5);
        ctx.rect(x - radius + 2.5, y - radius * 0.7 + 2.5, radius * 2, radius * 1.5);
      } else {
        ctx.arc(x, y, radius, 0, Math.PI * 2);
      }
    }

    function drawClusterBubbles(detail) {
      if (!model || detail !== 'far' || !model.clusters.length || selected.size || query) return false;
      const centers = new Map();
      for (const node of model.nodes) {
        const id = node.cluster || 'loose';
        const entry = centers.get(id) || { id, x: 0, y: 0, count: 0, label: null, members: [] };
        entry.x += node.x;
        entry.y += node.y;
        entry.count += 1;
        if (!entry.label) entry.label = node.label;
        if (entry.members.length < 4) entry.members.push(node);
        centers.set(id, entry);
      }
      const bubbles = [];
      clusterHits = [];
      for (const entry of centers.values()) {
        if (entry.count < 3) continue;
        entry.x /= entry.count;
        entry.y /= entry.count;
        const screen = worldToScreen(entry.x, entry.y);
        bubbles.push({ ...entry, screen });
        clusterHits.push({ id: entry.id, x: screen.x, y: screen.y, radius: 6 + Math.sqrt(entry.count) * 3.4 });
      }
      if (!bubbles.length) return false;
      ctx.save();
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      for (const bubble of bubbles) {
        const radius = clamp(6 + Math.sqrt(bubble.count) * 3.4, 7, 46);
        const color = nodeColor(bubble.members[0].kind);
        ctx.globalAlpha = 0.2;
        ctx.fillStyle = color;
        ctx.beginPath();
        ctx.arc(bubble.screen.x, bubble.screen.y, radius, 0, Math.PI * 2);
        ctx.fill();
        ctx.globalAlpha = 0.85;
        ctx.strokeStyle = color;
        ctx.lineWidth = 1.2;
        ctx.stroke();
        ctx.globalAlpha = 0.95;
        ctx.fillStyle = dark ? '#e6e6e6' : '#2a2a2a';
        ctx.font = '600 11px -apple-system, BlinkMacSystemFont, "SF Pro Text", sans-serif';
        ctx.fillText(`${bubble.count}`, bubble.screen.x, bubble.screen.y);
        if (radius > 16) {
          ctx.globalAlpha = 0.7;
          ctx.font = '11px -apple-system, BlinkMacSystemFont, "SF Pro Text", sans-serif';
          const label = String(bubble.label || '').slice(0, 26);
          ctx.fillText(label, bubble.screen.x, bubble.screen.y + radius + 9);
        }
      }
      ctx.restore();
      return true;
    }

    // ------------------------------------------------------------------ draw --

    function drawGrid(detail) {
      if (detail !== 'near') return;
      const step = 120;
      const left = screenToWorld(0, 0);
      const right = screenToWorld(width, height);
      const startX = Math.floor(left.x / step) * step;
      const startY = Math.floor(left.y / step) * step;
      ctx.save();
      ctx.globalAlpha = dark ? 0.055 : 0.045;
      ctx.strokeStyle = dark ? '#ffffff' : '#000000';
      ctx.lineWidth = 1;
      ctx.beginPath();
      for (let x = startX; x <= right.x; x += step) {
        const screen = worldToScreen(x, 0);
        ctx.moveTo(screen.x, 0);
        ctx.lineTo(screen.x, height);
      }
      for (let y = startY; y <= right.y; y += step) {
        const screen = worldToScreen(0, y);
        ctx.moveTo(0, screen.y);
        ctx.lineTo(width, screen.y);
      }
      ctx.stroke();
      ctx.restore();
    }

    function drawEdges(detail, visible) {
      if (detail === 'far') return;
      const selectedOrHover = selected.size || hoverId;
      const batches = new Map();
      for (const edge of visible.edges) {
        const style = edge.style || Model.EDGE_STYLE[edge.kind] || Model.EDGE_STYLE['same-subject'];
        const key = `${edge.kind}|${edge.origin === 'ai' ? 'ai' : 'n'}`;
        let batch = batches.get(key);
        if (!batch) {
          batch = { style, lines: [] };
          batches.set(key, batch);
        }
        batch.lines.push(edge);
      }
      const selectedEdges = [];
      for (const batch of batches.values()) {
        const style = batch.style;
        ctx.save();
        ctx.strokeStyle = dark ? style.dark : style.light;
        ctx.lineWidth = style.width * (detail === 'mid' ? 0.8 : 1);
        ctx.setLineDash(style.dash.map((value) => value));
        ctx.lineCap = 'round';
        ctx.globalAlpha = selectedOrHover ? 0.14 : 0.3;
        ctx.beginPath();
        for (const edge of batch.lines) {
          const a = model.byId.get(edge.from);
          const b = model.byId.get(edge.to);
          if (!a || !b) continue;
          const hot = selectedOrHover && (selected.has(edge.from) || selected.has(edge.to) || edge.from === hoverId || edge.to === hoverId);
          if (hot) { selectedEdges.push(edge); continue; }
          const sa = worldToScreen(a.x, a.y, a.z);
          const sb = worldToScreen(b.x, b.y, b.z);
          if ((sa.x < -40 && sb.x < -40) || (sa.x > width + 40 && sb.x > width + 40)) continue;
          if ((sa.y < -40 && sb.y < -40) || (sa.y > height + 40 && sb.y > height + 40)) continue;
          ctx.moveTo(sa.x, sa.y);
          ctx.lineTo(sb.x, sb.y);
        }
        ctx.stroke();
        ctx.restore();
      }
      // Incident edges of the selection/hover are drawn last, opaque, so the
      // answer to "what is this connected to" is visible without a legend.
      ctx.save();
      ctx.lineCap = 'round';
      for (const edge of selectedEdges) {
        const style = edge.style || Model.EDGE_STYLE[edge.kind] || Model.EDGE_STYLE['same-subject'];
        const a = model.byId.get(edge.from);
        const b = model.byId.get(edge.to);
        if (!a || !b) continue;
        const sa = worldToScreen(a.x, a.y, a.z);
        const sb = worldToScreen(b.x, b.y, b.z);
        ctx.strokeStyle = dark ? style.dark : style.light;
        ctx.lineWidth = Math.max(1.2, style.width * 1.35);
        ctx.setLineDash(style.dash);
        ctx.globalAlpha = 0.85;
        ctx.beginPath();
        ctx.moveTo(sa.x, sa.y);
        ctx.lineTo(sb.x, sb.y);
        ctx.stroke();
        if (style.arrow) drawArrow(sa, sb);
      }
      ctx.restore();
    }

    function drawArrow(from, to) {
      const angle = Math.atan2(to.y - from.y, to.x - from.x);
      const length = 6;
      const x = to.x - Math.cos(angle) * 7;
      const y = to.y - Math.sin(angle) * 7;
      ctx.beginPath();
      ctx.moveTo(x, y);
      ctx.lineTo(x - Math.cos(angle - 0.42) * length, y - Math.sin(angle - 0.42) * length);
      ctx.lineTo(x - Math.cos(angle + 0.42) * length, y - Math.sin(angle + 0.42) * length);
      ctx.closePath();
      ctx.fillStyle = ctx.strokeStyle;
      ctx.fill();
    }

    function drawNodes(detail, visible) {
      const labels = [];
      const occupied = [];
      const order = projection === '3d'
        ? [...visible.nodes].sort((a, b) => worldToScreen(b.x, b.y, b.z).depth - worldToScreen(a.x, a.y, a.z).depth)
        : visible.nodes;

      for (const node of order) {
        const screen = worldToScreen(node.x, node.y, node.z);
        const factor = screen.factor || 1;
        const importance = Number(node.importance) || 0;
        let radius = Math.max(1.6, node.radius * camera.scale * factor);
        if (detail === 'far') radius = clamp(radius, 1.2, 3.2);
        if (screen.x < -30 || screen.y < -30 || screen.x > width + 30 || screen.y > height + 30) continue;
        if (detail === 'mid' && importance < 0.18) {
          ctx.globalAlpha = 0.55 * dimFor(node);
          ctx.fillStyle = nodeColor(node.kind);
          ctx.beginPath();
          ctx.arc(screen.x, screen.y, Math.max(1.4, radius), 0, Math.PI * 2);
          ctx.fill();
          ctx.globalAlpha = 1;
          continue;
        }

        const alpha = dimFor(node) * (detail === 'far' ? 0.7 : 1);
        ctx.fillStyle = nodeColor(node.kind);
        ctx.strokeStyle = dark ? 'rgba(0,0,0,0.45)' : 'rgba(255,255,255,0.65)';
        ctx.lineWidth = detail === 'near' ? 1 : 0.6;
        drawNodeShape(screen.x, screen.y, radius, node.kind, alpha);
        ctx.globalAlpha = alpha;
        if ((node.kind === 'ring' || node.kind === 'concept' || node.kind === 'note') && radius > 3) {
          ctx.stroke();
        } else {
          ctx.fill();
          ctx.stroke();
        }
        ctx.globalAlpha = 1;

        if (node.pinned) {
          ctx.globalAlpha = Math.max(0.4, alpha);
          ctx.strokeStyle = dark ? '#ffffff' : '#111111';
          ctx.lineWidth = 1.4;
          ctx.beginPath();
          ctx.arc(screen.x, screen.y, radius + 3.5, 0, Math.PI * 2);
          ctx.stroke();
          ctx.globalAlpha = 1;
        }

        if (highlights.has(node.id)) {
          ctx.globalAlpha = 0.9;
          ctx.strokeStyle = dark ? '#ffd166' : '#b8860b';
          ctx.lineWidth = 1.8;
          ctx.beginPath();
          ctx.arc(screen.x, screen.y, radius + 5.5, 0, Math.PI * 2);
          ctx.stroke();
          ctx.globalAlpha = 1;
        }

        if (selected.has(node.id)) {
          ctx.globalAlpha = 0.95;
          ctx.strokeStyle = dark ? '#5b9bff' : '#1f6feb';
          ctx.lineWidth = 2;
          ctx.beginPath();
          ctx.arc(screen.x, screen.y, radius + 6.5, 0, Math.PI * 2);
          ctx.stroke();
          ctx.globalAlpha = 1;
        }

        const labelsEnabled = !options.state || options.state.labels !== false;
        const wanted = labelsEnabled && (node.id === hoverId
          || selected.has(node.id)
          || highlights.has(node.id)
          || (detail === 'near' && (radius > 3 || importance > 0.3))
          || (detail === 'mid' && importance > 0.52)
          || (detail === 'far' && importance > 0.8));
        if (wanted && labels.length < labelBudget) {
          labels.push({ node, screen, radius, importance, priority: node.id === hoverId ? 100 : selected.has(node.id) ? 90 : importance });
        }
      }

      if (detail === 'far') return;

      labels.sort((a, b) => b.priority - a.priority);
      ctx.save();
      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      ctx.font = '11px -apple-system, BlinkMacSystemFont, "SF Pro Text", sans-serif';
      for (const entry of labels) {
        const text = String(entry.node.label || '').slice(0, 46);
        if (!text) continue;
        const metrics = ctx.measureText(text);
        const box = {
          x: entry.screen.x + entry.radius + 6,
          y: entry.screen.y - 7,
          w: Math.min(320, metrics.width + 4),
          h: 14
        };
        let clash = false;
        for (const other of occupied) {
          if (box.x < other.x + other.w && box.x + box.w > other.x && box.y < other.y + other.h && box.y + box.h > other.y) {
            clash = true;
            break;
          }
        }
        if (clash) continue;
        occupied.push(box);
        ctx.globalAlpha = entry.node.id === hoverId || selected.has(entry.node.id) ? 1 : 0.82;
        ctx.fillStyle = dark ? 'rgba(20,20,20,0.78)' : 'rgba(255,255,255,0.82)';
        ctx.fillRect(box.x - 2, box.y, box.w, box.h);
        ctx.fillStyle = dark ? '#ededed' : '#202020';
        ctx.fillText(text, box.x, entry.screen.y);
        ctx.globalAlpha = 1;
      }
      ctx.restore();
    }

    function drawBox() {
      if (!boxing) return;
      const x = Math.min(boxing.startX, boxing.currentX);
      const y = Math.min(boxing.startY, boxing.currentY);
      const w = Math.abs(boxing.currentX - boxing.startX);
      const h = Math.abs(boxing.currentY - boxing.startY);
      ctx.save();
      ctx.fillStyle = dark ? 'rgba(91,155,255,0.14)' : 'rgba(31,111,235,0.10)';
      ctx.strokeStyle = dark ? '#5b9bff' : '#1f6feb';
      ctx.lineWidth = 1;
      ctx.fillRect(x, y, w, h);
      ctx.strokeRect(x, y, w, h);
      ctx.restore();
    }

    function draw() {
      if (!model) {
        ctx.clearRect(0, 0, width, height);
        return;
      }
      const detail = Model.detailLevel(camera.scale);
      if (!visibilityCache) {
        visibilityCache = Model.applyVisibility(model, {
          hiddenNodeKinds: options.state ? options.state.hiddenNodeKinds : [],
          hiddenEdgeKinds: options.state ? options.state.hiddenEdgeKinds : [],
          showAi: options.state ? options.state.showAi : false,
          query
        });
        highlights = new Set([...externalHighlights, ...visibilityCache.matches]);
      }
      const visible = visibilityCache;
      ctx.clearRect(0, 0, width, height);
      drawGrid(detail);
      const clustered = drawClusterBubbles(detail);
      if (!clustered) {
        drawEdges(detail, visible);
        drawNodes(detail, visible);
      }
      drawBox();
      if (callbacks.onFrame) callbacks.onFrame({ detail, visible: visible.nodes.length, scale: camera.scale });
      dirty = false;
    }

    // ------------------------------------------------------------------ loop --

    function stepBudget() {
      if (!model) return 0;
      const count = model.nodes.length;
      if (count > 4000) return 1;
      if (count > 1500) return 2;
      return 3;
    }

    function frame() {
      if (dead) return;
      if (layout && layout.alpha > 0.004 && !dragging && !panning) {
        layout.tick(stepBudget());
        dirty = true;
        gridDirty = true;
        if (layout.isSettled() && callbacks.onSettled) callbacks.onSettled(layout.positions());
      }
      if (dirty) draw();
      frameHandle = requestAnimationFrame(frame);
    }

    function start() {
      if (running) return;
      running = true;
      resize();
      frameHandle = requestAnimationFrame(frame);
    }

    function stop() {
      running = false;
      if (frameHandle) cancelAnimationFrame(frameHandle);
      frameHandle = 0;
    }

    // -------------------------------------------------------------- gestures --

    function zoomAt(factor, screenX, screenY) {
      const before = screenToWorld(screenX, screenY);
      camera.scale = clamp(camera.scale * factor, 0.035, 5);
      const after = screenToWorld(screenX, screenY);
      camera.x += before.x - after.x;
      camera.y += before.y - after.y;
      dirty = true;
      gridDirty = true;
      if (callbacks.onCamera) callbacks.onCamera(camera);
    }

    function fit(padding = 70) {
      if (!model || !model.nodes.length) return;
      let minX = Infinity;
      let minY = Infinity;
      let maxX = -Infinity;
      let maxY = -Infinity;
      for (const node of model.nodes) {
        if (node.x < minX) minX = node.x;
        if (node.y < minY) minY = node.y;
        if (node.x > maxX) maxX = node.x;
        if (node.y > maxY) maxY = node.y;
      }
      const spanX = Math.max(1, maxX - minX);
      const spanY = Math.max(1, maxY - minY);
      camera.scale = clamp(Math.min((width - padding * 2) / spanX, (height - padding * 2) / spanY), 0.035, 2.4);
      camera.x = (minX + maxX) / 2;
      camera.y = (minY + maxY) / 2;
      dirty = true;
      gridDirty = true;
      if (callbacks.onCamera) callbacks.onCamera(camera);
    }

    function focusOn(nodeId, targetScale = 1.15) {
      const node = model && model.byId.get(String(nodeId));
      if (!node) return false;
      camera.x = node.x;
      camera.y = node.y;
      camera.scale = clamp(targetScale, 0.2, 3);
      dirty = true;
      gridDirty = true;
      if (callbacks.onCamera) callbacks.onCamera(camera);
      return true;
    }

    function pointerPosition(event) {
      const rect = canvas.getBoundingClientRect();
      return { x: event.clientX - rect.left, y: event.clientY - rect.top };
    }

    function onPointerDown(event) {
      if (!model) return;
      canvas.focus({ preventScroll: true });
      const point = pointerPosition(event);
      lastPointer = point;
      dragMoved = false;
      if (Model.detailLevel(camera.scale) === 'far') {
        const bubble = clusterHits.find((entry) => Math.hypot(entry.x - point.x, entry.y - point.y) <= entry.radius + 4);
        if (bubble) {
          if (callbacks.onCluster) callbacks.onCluster(bubble.id);
          zoomAt(2.6, bubble.x, bubble.y);
          return;
        }
      }
      const node = hitTest(point.x, point.y);
      if (node) {
        if (event.shiftKey) {
          const next = new Set(selected);
          if (next.has(node.id)) next.delete(node.id);
          else next.add(node.id);
          selected = next;
          if (callbacks.onSelection) callbacks.onSelection([...selected]);
          dirty = true;
          return;
        }
        if (!selected.has(node.id)) {
          selected = new Set([node.id]);
          if (callbacks.onSelection) callbacks.onSelection([...selected]);
        }
        dragging = { id: node.id, offsetX: node.x - screenToWorld(point.x, point.y).x, offsetY: node.y - screenToWorld(point.x, point.y).y, node };
        canvas.setPointerCapture(event.pointerId);
        dirty = true;
        return;
      }
      if (event.shiftKey) {
        boxing = { startX: point.x, startY: point.y, currentX: point.x, currentY: point.y };
        canvas.setPointerCapture(event.pointerId);
        return;
      }
      panning = { x: camera.x, y: camera.y, startX: point.x, startY: point.y };
      canvas.setPointerCapture(event.pointerId);
      if (callbacks.onBackgroundClick) callbacks.onBackgroundClick(point);
    }

    function onPointerMove(event) {
      if (!model) return;
      const point = pointerPosition(event);
      if (dragging) {
        const world = screenToWorld(point.x, point.y);
        layout.dragTo(dragging.id, world.x + dragging.offsetX, world.y + dragging.offsetY);
        dragMoved = true;
        dirty = true;
        gridDirty = true;
        if (callbacks.onNodeDrag) callbacks.onNodeDrag(dragging.node);
        return;
      }
      if (panning) {
        const dx = point.x - panning.startX;
        const dy = point.y - panning.startY;
        if (Math.abs(dx) > 2 || Math.abs(dy) > 2) dragMoved = true;
        camera.x = panning.x - dx / camera.scale;
        camera.y = panning.y - dy / camera.scale;
        dirty = true;
        gridDirty = true;
        return;
      }
      if (boxing) {
        boxing.currentX = point.x;
        boxing.currentY = point.y;
        dragMoved = true;
        dirty = true;
        return;
      }
      const node = hitTest(point.x, point.y);
      const nextHover = node ? node.id : null;
      if (nextHover !== hoverId) {
        hoverId = nextHover;
        dirty = true;
        canvas.style.cursor = node ? 'pointer' : 'grab';
        if (callbacks.onHover) callbacks.onHover(node, point);
      } else if (node && callbacks.onHoverMove) {
        callbacks.onHoverMove(node, point);
      }
    }

    function onPointerUp(event) {
      if (dragging) {
        const node = dragging.node;
        dragging = null;
        dragMoved = false;
        if (dragMoved && callbacks.onPinChange) callbacks.onPinChange(node.id, true);
        if (layout) layout.reheat(0.35);
        dirty = true;
        return;
      }
      if (panning) {
        panning = null;
        dragMoved = false;
        return;
      }
      if (boxing) {
        const x1 = Math.min(boxing.startX, boxing.currentX);
        const x2 = Math.max(boxing.startX, boxing.currentX);
        const y1 = Math.min(boxing.startY, boxing.currentY);
        const y2 = Math.max(boxing.startY, boxing.currentY);
        boxing = null;
        const ids = [];
        for (const node of model.nodes) {
          const screen = worldToScreen(node.x, node.y, node.z);
          if (screen.x >= x1 && screen.x <= x2 && screen.y >= y1 && screen.y <= y2) ids.push(node.id);
        }
        selected = new Set(ids);
        if (callbacks.onSelection) callbacks.onSelection(ids);
        dirty = true;
        dragMoved = false;
        if (event && event.pointerId != null && canvas.hasPointerCapture(event.pointerId)) {
          canvas.releasePointerCapture(event.pointerId);
        }
      }
    }

    function onClick(event) {
      if (!model || dragMoved) return;
      const point = pointerPosition(event);
      const node = hitTest(point.x, point.y);
      if (node && callbacks.onClick) callbacks.onClick(node, event);
    }

    function onDoubleClick(event) {
      if (!model) return;
      const point = pointerPosition(event);
      const node = hitTest(point.x, point.y);
      if (node) {
        if (callbacks.onDoubleClick) callbacks.onDoubleClick(node, event);
        focusOn(node.id, Math.max(camera.scale, 0.9));
      }
    }

    function onWheel(event) {
      event.preventDefault();
      const point = pointerPosition(event);
      const factor = Math.exp(-event.deltaY * 0.0016);
      zoomAt(factor, point.x, point.y);
    }

    function onKeyDown(event) {
      if (!model) return;
      if (event.key === '+' || event.key === '=') { zoomAt(1.2, width / 2, height / 2); event.preventDefault(); }
      else if (event.key === '-' || event.key === '_') { zoomAt(1 / 1.2, width / 2, height / 2); event.preventDefault(); }
      else if (event.key === '0') { fit(); event.preventDefault(); }
      else if (event.key === 'Escape') { selected = new Set(); if (callbacks.onSelection) callbacks.onSelection([]); dirty = true; }
      else if (event.key === 'ArrowRight' || event.key === 'ArrowLeft') {
        camera.x += (event.key === 'ArrowRight' ? 1 : -1) * 120 / camera.scale;
        dirty = true;
        event.preventDefault();
      } else if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
        camera.y += (event.key === 'ArrowUp' ? 1 : -1) * 120 / camera.scale;
        dirty = true;
        event.preventDefault();
      }
    }

    canvas.addEventListener('pointerdown', onPointerDown);
    canvas.addEventListener('pointermove', onPointerMove);
    canvas.addEventListener('pointerup', onPointerUp);
    canvas.addEventListener('pointercancel', onPointerUp);
    canvas.addEventListener('click', onClick);
    canvas.addEventListener('dblclick', onDoubleClick);
    canvas.addEventListener('wheel', onWheel, { passive: false });
    canvas.addEventListener('keydown', onKeyDown);
    canvas.tabIndex = 0;
    canvas.setAttribute('role', 'application');
    canvas.setAttribute('aria-label', 'Knowledge graph. Use arrow keys to pan, plus and minus to zoom, and the search field to find a node.');
    if (media) {
      if (media.addEventListener) media.addEventListener('change', onTheme);
      else if (media.addListener) media.addListener(onTheme);
    }

    return {
      start,
      stop,
      resize,
      draw: () => { dirty = true; },
      setModel(nextModel) {
        model = nextModel;
        visibilityCache = null;
        selected = new Set([...selected].filter((id) => model.byId.has(id)));
        hoverId = null;
        gridDirty = true;
        dirty = true;
        start();
      },
      setLayout(nextLayout) {
        // A scope switch builds a new simulation; replacing the reference keeps
        // the frame loop from stepping the old positions into the new graph.
        layout = nextLayout;
        gridDirty = true;
        dirty = true;
      },
      setState(state) {
        options.state = state;
        visibilityCache = null;
        dirty = true;
      },
      setQuery(value) {
        query = String(value || '');
        visibilityCache = null;
        dirty = true;
      },
      setSelection(ids) {
        selected = new Set(ids || []);
        dirty = true;
      },
      setHighlights(ids) {
        externalHighlights = new Set(ids || []);
        visibilityCache = null;
        highlights = new Set(externalHighlights);
        dirty = true;
      },
      setProjection(mode) {
        projection = mode === '3d' ? '3d' : '2d';
        dirty = true;
        gridDirty = true;
      },
      getProjection: () => projection,
      fit,
      focusOn,
      zoomBy: (factor) => zoomAt(factor, width / 2, height / 2),
      resetCamera() {
        camera.x = 0;
        camera.y = 0;
        camera.scale = 0.65;
        dirty = true;
      },
      camera,
      worldToScreen,
      screenPosition(id) {
        const node = model && model.byId.get(String(id));
        if (!node) return null;
        const screen = worldToScreen(node.x, node.y, node.z);
        return { x: screen.x, y: screen.y, left: canvas.offsetLeft, top: canvas.offsetTop };
      },
      getSelection: () => [...selected],
      destroy() {
        dead = true;
        stop();
        canvas.removeEventListener('pointerdown', onPointerDown);
        canvas.removeEventListener('pointermove', onPointerMove);
        canvas.removeEventListener('pointerup', onPointerUp);
        canvas.removeEventListener('pointercancel', onPointerUp);
        canvas.removeEventListener('click', onClick);
        canvas.removeEventListener('dblclick', onDoubleClick);
        canvas.removeEventListener('wheel', onWheel);
        canvas.removeEventListener('keydown', onKeyDown);
        if (observer) observer.disconnect();
        if (media) {
          if (media.removeEventListener) media.removeEventListener('change', onTheme);
          else if (media.removeListener) media.removeListener(onTheme);
        }
        ctx.clearRect(0, 0, canvas.width, canvas.height);
      }
    };
  }

  root.GraphCanvas = { createRenderer };
})(typeof window !== 'undefined' ? window : null);
