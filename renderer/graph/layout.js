/* ============================================================================
   Knowledge Graph: layout.

   A deterministic force simulation with Barnes-Hut repulsion. It is written in
   plain JavaScript with no dependency because the app ships without a bundler
   and loads renderer scripts as files (see docs/knowledge-graph.md for the
   technology evaluation that led here).

   Three properties matter more than physical realism:

     * **warm start.** A stored position is kept, so reopening the graph does not
       re-run the simulation from a random cloud. Only new nodes are seeded, and
       they are seeded next to their neighbours rather than at the origin.
     * **bounded work.** `tick(n)` does at most `n` steps and stops when the
       energy stops falling. The canvas calls it with a small budget while the
       graph is settling and with zero afterwards, so a static graph costs
       nothing per frame.
     * **determinism.** The same nodes and edges with the same seed produce the
       same picture. That is what makes a screenshot a test and a layout bug
       reproducible.

   The simulation is undirected even where the edge is a citation. Direction is
   drawn (an arrowhead) rather than simulated: pulling a cited paper toward its
   citer would encode a hierarchy the layout has no space for and would make
   every citation chain a straight line.
   ========================================================================== */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) root.GraphLayout = api;
})(typeof window !== 'undefined' ? window : null, () => {
  'use strict';

  /** Kind-weighted spring settings. Fact edges pull harder than inferences. */
  const SPRING = Object.freeze({
    citation: { length: 110, strength: 0.9 },
    prerequisite: { length: 95, strength: 0.5 },
    'shared-concept': { length: 70, strength: 0.5 },
    'shared-keyword': { length: 80, strength: 0.25 },
    'similar-methodology': { length: 85, strength: 0.3 },
    'related-research': { length: 95, strength: 0.35 },
    'same-author': { length: 60, strength: 0.35 },
    'same-subject': { length: 120, strength: 0.25 },
    'user-link': { length: 90, strength: 1 },
    'ai-link': { length: 100, strength: 0.5 },
    'in-collection': { length: 60, strength: 0.4 },
    'notes-on': { length: 46, strength: 0.8 },
    annotates: { length: 46, strength: 0.8 }
  });

  const DEFAULTS = Object.freeze({
    width: 1600,
    height: 1100,
    theta: 0.9,
    gravity: 0.022,
    damping: 0.86,
    maxVelocity: 46,
    minEnergy: 0.02,
    seed: 1
  });

  /** mulberry32: small, fast, and identical on every platform. */
  function prng(seed) {
    let value = seed >>> 0;
    return () => {
      value = (value + 0x6d2b79f5) >>> 0;
      let t = value;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  function hashString(text) {
    let hash = 2166136261;
    const value = String(text || '');
    for (let i = 0; i < value.length; i += 1) {
      hash ^= value.charCodeAt(i);
      hash = Math.imul(hash, 16777619);
    }
    return hash >>> 0;
  }

  // ---------------------------------------------------------------- quadtree --

  function createCell(x, y, size) {
    return {
      x,
      y,
      size,
      mass: 0,
      cx: 0,
      cy: 0,
      body: null,
      children: null
    };
  }

  function quadrant(cell, node) {
    const half = cell.size / 2;
    const right = node.x >= cell.x + half;
    const bottom = node.y >= cell.y + half;
    return (bottom ? 2 : 0) + (right ? 1 : 0);
  }

  function subdivide(cell) {
    const half = cell.size / 2;
    cell.children = [
      createCell(cell.x, cell.y, half),
      createCell(cell.x + half, cell.y, half),
      createCell(cell.x, cell.y + half, half),
      createCell(cell.x + half, cell.y + half, half)
    ];
  }

  function insert(cell, node) {
    // Empty leaf: store the body directly. This is the only case that does not
    // need to accumulate a centre of mass.
    if (!cell.children && !cell.body) {
      cell.body = node;
      cell.mass = node.mass;
      cell.cx = node.x;
      cell.cy = node.y;
      return;
    }

    const totalMass = cell.mass + node.mass;
    cell.cx = (cell.cx * cell.mass + node.x * node.mass) / totalMass;
    cell.cy = (cell.cy * cell.mass + node.y * node.mass) / totalMass;
    cell.mass = totalMass;

    if (!cell.children) {
      // Two points can be exactly coincident (a pinned node and a duplicate id,
      // a seeded pair at the same coordinate). Subdividing cannot separate them,
      // so the cell stops subdividing and acts as an aggregate. Without this
      // guard the recursion never reaches a leaf.
      if (cell.size < 1) return;
      const existing = cell.body;
      cell.body = null;
      subdivide(cell);
      insert(cell.children[quadrant(cell, existing)], existing);
    }
    insert(cell.children[quadrant(cell, node)], node);
  }

  function buildTree(nodes, bounds) {
    const cell = createCell(bounds.x, bounds.y, bounds.size);
    for (const node of nodes) insert(cell, node);
    return cell;
  }

  /**
   * Repulsion from one node against the tree.
   * A distant cell is approximated by its centre of mass, which is the whole
   * point of Barnes-Hut: O(n log n) instead of O(n²).
   */
  function repel(node, cell, theta, k) {
    if (!cell || cell.mass === 0) return;
    if (cell.body === node) return;
    const dx = cell.cx - node.x;
    const dy = cell.cy - node.y;
    const distanceSq = dx * dx + dy * dy + 0.01;
    const distance = Math.sqrt(distanceSq);
    if (cell.body || (cell.size / distance) < theta) {
      const force = (k * cell.mass) / distanceSq;
      node.vx -= (dx / distance) * force;
      node.vy -= (dy / distance) * force;
      return;
    }
    if (!cell.children) return;
    for (const child of cell.children) repel(node, child, theta, k);
  }

  // ------------------------------------------------------------------ layout --

  /**
   * @param {object} options
   * @param {Array} options.nodes - model nodes (mutated: x, y, z, vx, vy)
   * @param {Array} options.edges - model edges
   * @param {'force'|'timeline'} [options.strategy]
   * @param {number} [options.seed]
   * @param {{width:number,height:number}} [options.size]
   */
  function createLayout(options = {}) {
    const settings = { ...DEFAULTS, ...(options.size || {}) };
    const nodes = Array.isArray(options.nodes) ? options.nodes : [];
    const edges = Array.isArray(options.edges) ? options.edges : [];
    const strategy = options.strategy === 'timeline' ? 'timeline' : 'force';
    const seed = Number.isFinite(Number(options.seed)) ? Number(options.seed) : DEFAULTS.seed;
    const random = prng((seed ^ hashString(nodes.map((node) => node.id).join('|'))) >>> 0);

    let width = settings.width;
    let height = settings.height;
    let alpha = 1;
    let fixed = new Set(nodes.filter((node) => node.pinned).map((node) => node.id));
    let energy = 1;

    nodes.forEach((node, index) => {
      node.index = index;
      node.mass = 1 + Math.min(6, (node.degree || 0) * 0.18);
      // The layout owns velocities. A caller may hand it nodes from a snapshot
      // that never had a vx, and `undefined - force` is NaN, not zero.
      if (!Number.isFinite(node.vx)) node.vx = 0;
      if (!Number.isFinite(node.vy)) node.vy = 0;
      if (!Number.isFinite(node.vz)) node.vz = 0;
      if (node.placed && Number.isFinite(node.x)) return;
      seedPosition(node, index);
    });

    const springs = edges.map((edge) => {
      const from = edge.fromIndex != null ? nodes[edge.fromIndex] : null;
      return {
        edge,
        a: from || null,
        b: null,
        config: SPRING[edge.kind] || SPRING['shared-concept']
      };
    });

    const byId = new Map(nodes.map((node) => [node.id, node]));
    for (const spring of springs) {
      spring.a = byId.get(spring.edge.from) || null;
      spring.b = byId.get(spring.edge.to) || null;
    }
    const liveSprings = springs.filter((spring) => spring.a && spring.b);

    // Deterministic seeding: cluster members start on a ring around a shared
    // centre, then spread. Random placement alone produces a hairball that the
    // simulation may never untangle on a large library.
    function seedPosition(node, index) {
      const cluster = node.cluster;
      if (cluster) {
        const slot = Number(String(cluster).replace(/^c/, '')) || 0;
        const angle = (slot * 2.399963) % (Math.PI * 2);
        const ring = 120 + 34 * Math.sqrt(index + 1);
        node.x = Math.cos(angle) * ring + (random() - 0.5) * 60;
        node.y = Math.sin(angle) * ring + (random() - 0.5) * 60;
      } else {
        const angle = index * 2.399963 + random() * 0.4;
        const radius = 28 * Math.sqrt(index + 1);
        node.x = Math.cos(angle) * radius;
        node.y = Math.sin(angle) * radius;
      }
      node.z = strategy === 'timeline' ? (random() - 0.5) * 120 : (random() - 0.5) * 60;
      node.placed = true;
    }

    // Warm start: a new node is placed near its already-placed neighbours.
    function placeUnplaced() {
      const pending = nodes.filter((node) => !node.seeded);
      if (!pending.length) return;
      for (const node of pending) {
        const placedNeighbours = [];
        for (const { edge, peer } of adjacencyOf(node.id)) {
          const other = byId.get(peer);
          if (other && other.seeded) placedNeighbours.push({ other, edge });
        }
        if (placedNeighbours.length) {
          let sumX = 0;
          let sumY = 0;
          for (const { other } of placedNeighbours) {
            sumX += other.x;
            sumY += other.y;
          }
          node.x = sumX / placedNeighbours.length + (random() - 0.5) * 40;
          node.y = sumY / placedNeighbours.length + (random() - 0.5) * 40;
        }
        node.seeded = true;
      }
    }

    function adjacencyOf(id) {
      const out = [];
      for (const spring of liveSprings) {
        if (spring.a.id === id) out.push({ edge: spring.edge, peer: spring.b.id });
        else if (spring.b.id === id) out.push({ edge: spring.edge, peer: spring.a.id });
      }
      return out;
    }

    // Nodes created by the model already carry positions when they came from the
    // persisted layout. Those are the warm start; everything else is seeded once.
    for (const node of nodes) node.seeded = node.placed && Number.isFinite(node.x);

    function bounds() {
      let minX = Infinity;
      let minY = Infinity;
      let maxX = -Infinity;
      let maxY = -Infinity;
      for (const node of nodes) {
        if (node.x < minX) minX = node.x;
        if (node.y < minY) minY = node.y;
        if (node.x > maxX) maxX = node.x;
        if (node.y > maxY) maxY = node.y;
      }
      if (!Number.isFinite(minX)) return { x: -width / 2, y: -height / 2, size: Math.max(width, height) };
      const pad = 20;
      const size = Math.max(maxX - minX, maxY - minY) + pad * 2;
      return { x: minX - pad, y: minY - pad, size: Math.max(32, size) };
    }

    let yearRange = null;
    if (strategy === 'timeline') {
      const years = nodes.map((node) => Number(node.meta && node.meta.year)).filter((year) => Number.isFinite(year) && year > 1500);
      if (years.length > 1) {
        const min = Math.min(...years);
        const max = Math.max(...years);
        yearRange = { min, max: max === min ? min + 1 : max, span: Math.max(width * 1.4, 900) };
      }
    }

    function timelineTarget(node) {
      if (!yearRange) return null;
      const year = Number(node.meta && node.meta.year);
      if (!Number.isFinite(year) || year <= 1500) return null;
      const t = (year - yearRange.min) / (yearRange.max - yearRange.min);
      return -yearRange.span / 2 + t * yearRange.span;
    }

    const k = 1500;

    function tick(steps = 1) {
      let lastEnergy = energy;
      for (let step = 0; step < Math.max(1, Math.min(64, steps)); step += 1) {
        placeUnplaced();
        if (alpha < 0.001) {
          energy = 0;
          break;
        }
        const tree = buildTree(nodes, bounds());
        for (const node of nodes) {
          if (fixed.has(node.id)) continue;
          repel(node, tree, settings.theta, k * alpha);
        }

        for (const spring of liveSprings) {
          const a = spring.a;
          const b = spring.b;
          if (!a || !b) continue;
          let dx = b.x - a.x;
          let dy = b.y - a.y;
          let distance = Math.sqrt(dx * dx + dy * dy) || 0.01;
          const desired = spring.config.length + (a.radius || 5) + (b.radius || 5);
          const force = ((distance - desired) / distance) * spring.config.strength * alpha * 0.08;
          dx *= force;
          dy *= force;
          if (!fixed.has(a.id)) {
            a.vx += dx;
            a.vy += dy;
          }
          if (!fixed.has(b.id)) {
            b.vx -= dx;
            b.vy -= dy;
          }
        }

        const centerX = 0;
        const centerY = 0;
        let total = 0;
        for (const node of nodes) {
          if (fixed.has(node.id)) continue;
          if (strategy !== 'timeline') {
            node.vx += (centerX - node.x) * settings.gravity * alpha;
            node.vy += (centerY - node.y) * settings.gravity * alpha;
          } else {
            const target = timelineTarget(node);
            if (target != null) node.vx += (target - node.x) * 0.06 * alpha;
            node.vy += (centerY - node.y) * settings.gravity * alpha;
          }

          node.vx *= settings.damping;
          node.vy *= settings.damping;
          const speed = Math.sqrt(node.vx * node.vx + node.vy * node.vy);
          if (speed > settings.maxVelocity) {
            node.vx = (node.vx / speed) * settings.maxVelocity;
            node.vy = (node.vy / speed) * settings.maxVelocity;
          }
          node.x += node.vx;
          node.y += node.vy;
          total += node.vx * node.vx + node.vy * node.vy;
        }
        energy = nodes.length ? total / nodes.length : 0;
        alpha *= 0.992;
        lastEnergy = energy;
      }
      return lastEnergy;
    }

    function reheat(value = 0.55) {
      alpha = Math.max(alpha, Math.min(1, value));
      energy = Math.max(energy, 0.2);
    }

    function settle(maxSteps = 600) {
      let steps = 0;
      while (steps < maxSteps && energy > settings.minEnergy) {
        tick(10);
        steps += 10;
      }
      return { steps, energy };
    }

    function setStrategy(next) {
      if (next === strategy) return;
      strategy = next;
      alpha = Math.max(alpha, 0.5);
      if (strategy === 'timeline') {
        const years = nodes.map((node) => Number(node.meta && node.meta.year)).filter((year) => Number.isFinite(year) && year > 1500);
        if (years.length > 1) {
          const min = Math.min(...years);
          const max = Math.max(...years);
          yearRange = { min, max: max === min ? min + 1 : max, span: Math.max(width * 1.4, 900) };
        }
      }
    }

    function fix(id, position) {
      const node = byId.get(id);
      if (!node) return false;
      if (position) {
        node.x = Number(position.x);
        node.y = Number(position.y);
      }
      fixed.add(id);
      node.pinned = true;
      node.vx = 0;
      node.vy = 0;
      return true;
    }

    function release(id) {
      const node = byId.get(id);
      if (node) node.pinned = false;
      fixed = new Set([...fixed].filter((value) => value !== id));
      return true;
    }

    function dragTo(id, x, y) {
      const node = byId.get(id);
      if (!node) return false;
      node.x = x;
      node.y = y;
      node.vx = 0;
      node.vy = 0;
      fixed.add(id);
      node.pinned = true;
      return true;
    }

    function setSize(next) {
      if (Number.isFinite(next.width)) width = next.width;
      if (Number.isFinite(next.height)) height = next.height;
    }

    function positions() {
      const out = new Map();
      for (const node of nodes) {
        out.set(node.id, { x: node.x, y: node.y, z: node.z, pinned: node.pinned });
      }
      return out;
    }

    /** Optional deterministic placement for tests and screenshots. */
    function simulate(steps = 300) {
      alpha = 1;
      tick(steps);
      return positions();
    }

    return {
      nodes,
      edges: liveSprings,
      tick,
      settle,
      simulate,
      reheat,
      setStrategy,
      setSize,
      fix,
      release,
      dragTo,
      positions,
      get energy() { return energy; },
      get alpha() { return alpha; },
      get strategy() { return strategy; },
      get yearRange() { return yearRange; },
      isSettled: () => energy <= settings.minEnergy
    };
  }

  return { createLayout, SPRING, prng };
});
