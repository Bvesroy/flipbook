/**
 * renderer/annotate/layers.js
 *
 * Layer model, spatial indexing and stacking-order arithmetic for the CAP
 * annotation engine.
 *
 * Three things live here:
 *
 * 1. The layer registry. The PDF page is the base layer and never moves; on top
 *    of it sit six annotation layers in a fixed bottom-to-top stack. Visibility
 *    and lock state are per layer, are persisted per document, and are part of
 *    undo/redo.
 *
 * 2. A uniform-grid spatial index. Hit-testing a thousand strokes used to walk
 *    every stroke on the page for every pointer move. The grid answers "which
 *    objects are within this small rect" in O(bucket occupancy) instead.
 *
 * 3. Stacking arithmetic — bring forward, send backward, bring to front, send
 *    to back — as pure index arithmetic so the caller can apply it to its own
 *    array and record one history operation for it.
 *
 * Dual-environment: browser (window.CAPLayers) and Node (module.exports).
 */
(() => {
  'use strict';

  // ---------------------------------------------------------------------------
  // 1. Layer definitions
  // ---------------------------------------------------------------------------

  const LAYERS = Object.freeze({
    INK: 'ink',
    SHAPE: 'shape',
    CONNECTOR: 'connector',
    NOTE: 'note',
    TEXT: 'text',
    AI: 'ai'
  });

  /** Bottom to top. The PDF page is beneath all of them and is not a layer. */
  const DEFAULT_LAYER_ORDER = Object.freeze(['ink', 'shape', 'connector', 'note', 'text', 'ai']);

  const LAYER_DEFS = Object.freeze([
    {
      id: LAYERS.INK,
      label: 'Ink',
      hint: 'Freehand drawing, handwriting, highlights',
      glyph: '✎',
      types: ['freehand']
    },
    {
      id: LAYERS.SHAPE,
      label: 'Shapes',
      hint: 'Rectangles, ellipses, polygons, lines',
      glyph: '▭',
      types: ['shape']
    },
    {
      id: LAYERS.CONNECTOR,
      label: 'Arrows',
      hint: 'Arrows and shape-to-shape connectors',
      glyph: '↗',
      types: ['arrow', 'connector']
    },
    {
      id: LAYERS.NOTE,
      label: 'Notes',
      hint: 'Sticky notes',
      glyph: '🗒',
      types: ['sticky']
    },
    {
      id: LAYERS.TEXT,
      label: 'Text',
      hint: 'Typed text annotations',
      glyph: 'T',
      types: ['text']
    },
    {
      id: LAYERS.AI,
      label: 'AI',
      hint: 'Annotations produced by Flipbook AI (reserved)',
      glyph: '✧',
      types: ['ai']
    }
  ]);

  const LAYER_IDS = LAYER_DEFS.map((l) => l.id);

  /** The layer a newly created annotation belongs to. */
  function defaultLayerForType(type) {
    switch (type) {
      case 'freehand':
      case 'highlight':
      case 'underline':
        return LAYERS.INK;
      case 'shape':
        return LAYERS.SHAPE;
      case 'arrow':
      case 'connector':
        return LAYERS.CONNECTOR;
      case 'sticky':
        return LAYERS.NOTE;
      case 'text':
        return LAYERS.TEXT;
      case 'ai':
        return LAYERS.AI;
      default:
        return LAYERS.INK;
    }
  }

  /** Layers an object of `type` may live in. Highlights belong with ink. */
  function allowedLayersForType(type) {
    const main = defaultLayerForType(type);
    if (main === LAYERS.INK) return [LAYERS.INK];
    if (main === LAYERS.SHAPE) return [LAYERS.SHAPE, LAYERS.TEXT];
    if (main === LAYERS.CONNECTOR) return [LAYERS.CONNECTOR];
    if (main === LAYERS.NOTE) return [LAYERS.NOTE];
    if (main === LAYERS.TEXT) return [LAYERS.TEXT, LAYERS.SHAPE];
    return [main];
  }

  function clamp(n, lo, hi) {
    return Math.min(hi, Math.max(lo, n));
  }

  // ---------------------------------------------------------------------------
  // 2. Layer registry
  // ---------------------------------------------------------------------------

  class LayerRegistry {
    constructor(state) {
      this.order = DEFAULT_LAYER_ORDER.slice();
      this.state = {};
      for (const id of LAYER_IDS) this.state[id] = { visible: true, locked: false };
      if (state) this.restore(state);
    }

    /** Bottom-to-top list of layer descriptions, current order. */
    describe() {
      return this.order.map((id) => {
        const def = LAYER_DEFS.find((l) => l.id === id) || { id, label: id, hint: '', glyph: '•' };
        const entry = this.state[id] || { visible: true, locked: false };
        return {
          id,
          label: def.label,
          hint: def.hint,
          glyph: def.glyph,
          visible: entry.visible !== false,
          locked: entry.locked === true,
          index: this.order.indexOf(id)
        };
      });
    }

    has(layerId) {
      return this.order.includes(layerId);
    }

    rank(layerId) {
      const index = this.order.indexOf(layerId);
      return index < 0 ? 0 : index;
    }

    isVisible(layerId) {
      const entry = this.state[layerId];
      return !entry || entry.visible !== false;
    }

    isLocked(layerId) {
      const entry = this.state[layerId];
      return Boolean(entry && entry.locked);
    }

    setVisible(layerId, visible) {
      if (!this.has(layerId)) return false;
      const before = this.state[layerId].visible !== false;
      if (before === Boolean(visible)) return false;
      this.state[layerId].visible = Boolean(visible);
      return true;
    }

    setLocked(layerId, locked) {
      if (!this.has(layerId)) return false;
      const before = this.state[layerId].locked === true;
      if (before === Boolean(locked)) return false;
      this.state[layerId].locked = Boolean(locked);
      return true;
    }

    /** Move a layer to a new index in the stack. Returns the previous index. */
    reorder(layerId, index) {
      const from = this.order.indexOf(layerId);
      if (from < 0) return -1;
      const to = clamp(Math.round(index), 0, this.order.length - 1);
      if (from === to) return from;
      this.order.splice(from, 1);
      this.order.splice(to, 0, layerId);
      return from;
    }

    /** Every visible layer, bottom to top. */
    visibleLayers() {
      return this.order.filter((id) => this.isVisible(id));
    }

    /** Object count per layer, for the layer panel. */
    counts(annotations) {
      const out = {};
      for (const id of LAYER_IDS) out[id] = 0;
      for (const a of annotations || []) {
        const id = this.layerOf(a);
        if (out[id] != null) out[id] += 1;
      }
      return out;
    }

    /** The layer an object is actually in, tolerating legacy objects. */
    layerOf(annotation) {
      if (!annotation) return LAYERS.INK;
      const declared = annotation.layerId;
      if (declared && this.has(declared)) return declared;
      return defaultLayerForType(annotation.type);
    }

    /** True when an object can be drawn, selected and edited. */
    accepts(annotation) {
      if (!annotation || annotation.hidden === true) return false;
      const layerId = this.layerOf(annotation);
      return this.isVisible(layerId);
    }

    isObjectLocked(annotation) {
      if (!annotation) return true;
      return annotation.locked === true || this.isLocked(this.layerOf(annotation));
    }

    toJSON() {
      const layers = {};
      for (const id of LAYER_IDS) {
        layers[id] = {
          visible: this.state[id].visible !== false,
          locked: this.state[id].locked === true
        };
      }
      return { version: 1, order: this.order.slice(), layers };
    }

    /**
     * Accept both shapes this codebase has used:
     *   envelope  { version, order: [...], layers: { id: {visible,locked} } }
     *   flat      { id: { visible, locked, order } }   (engine.layerState)
     */
    restore(payload) {
      if (!payload || typeof payload !== 'object') return this;
      const envelope = Array.isArray(payload.order) && payload.layers ? payload : null;
      let order = [];
      let layers = {};

      if (envelope) {
        order = payload.order.filter((id) => LAYER_IDS.includes(id));
        layers = payload.layers || {};
      } else {
        const entries = Object.entries(payload).filter(([id]) => LAYER_IDS.includes(id));
        entries.sort((a, b) => {
          const ao = Number.isFinite(a[1] && a[1].order) ? a[1].order : LAYER_IDS.indexOf(a[0]);
          const bo = Number.isFinite(b[1] && b[1].order) ? b[1].order : LAYER_IDS.indexOf(b[0]);
          return ao - bo;
        });
        order = entries.map(([id]) => id);
        layers = payload;
      }

      // Keep any layer the payload forgot rather than dropping it silently.
      for (const id of LAYER_IDS) if (!order.includes(id)) order.push(id);
      this.order = order;
      for (const id of LAYER_IDS) {
        const src = layers[id] || {};
        this.state[id] = { visible: src.visible !== false, locked: src.locked === true };
      }
      return this;
    }
  }

  // ---------------------------------------------------------------------------
  // 3. Spatial index
  // ---------------------------------------------------------------------------

  const GRID = 12;

  /** Bounding box for any annotation kind, in normalized page space. */
  function boundsOf(a) {
    if (!a) return null;
    let minX = a.x || 0;
    let minY = a.y || 0;
    let maxX = (a.x || 0) + (a.width || 0);
    let maxY = (a.y || 0) + (a.height || 0);
    const d = a.data || {};

    const include = (x, y) => {
      if (!Number.isFinite(x) || !Number.isFinite(y)) return;
      if (x < minX) minX = x;
      if (y < minY) minY = y;
      if (x > maxX) maxX = x;
      if (y > maxY) maxY = y;
    };

    if (Array.isArray(d.points)) {
      for (const pt of d.points) include(pt[0], pt[1]);
    }
    if (d.arrowStart) include(d.arrowStart.x, d.arrowStart.y);
    if (d.arrowEnd) include(d.arrowEnd.x, d.arrowEnd.y);
    if (d.controlPoint) include(d.controlPoint.x, d.controlPoint.y);
    if (Array.isArray(d.rects)) {
      for (const r of d.rects) {
        include(r.x, r.y);
        include(r.x + r.w, r.y + r.h);
      }
    }
    if (Array.isArray(d.polygonPoints)) {
      for (const p of d.polygonPoints) include(p.x != null ? p.x : p[0], p.y != null ? p.y : p[1]);
    }

    return {
      x: minX,
      y: minY,
      w: Math.max(0, maxX - minX),
      h: Math.max(0, maxY - minY)
    };
  }

  function bucketRange(value, span) {
    const lo = clamp(Math.floor(value * GRID), 0, GRID - 1);
    const hi = clamp(Math.floor((value + span) * GRID), 0, GRID - 1);
    return [lo, hi];
  }

  class SpatialIndex {
    constructor(grid = GRID) {
      this.grid = grid;
      this.pages = new Map(); // page -> Map(bucketKey -> Set(id))
      this.boxes = new Map(); // id -> { page, x, y, w, h }
      this.objects = new Map(); // id -> object (weak-ish reference, cleared on rebuild)
      this.bucketsAllocated = 0;
    }

    _pageBuckets(page) {
      let buckets = this.pages.get(page);
      if (!buckets) {
        buckets = new Map();
        this.pages.set(page, buckets);
      }
      return buckets;
    }

    _keysFor(box) {
      const [x0, x1] = bucketRange(box.x, box.w);
      const [y0, y1] = bucketRange(box.y, box.h);
      const keys = [];
      for (let gx = x0; gx <= x1; gx++) {
        for (let gy = y0; gy <= y1; gy++) keys.push(gx * GRID + gy);
      }
      return keys;
    }

    add(annotation) {
      if (!annotation || !annotation.id) return;
      this.remove(annotation.id);
      const box = boundsOf(annotation);
      if (!box) return;
      // A pad keeps strokes whose width straddles a bucket edge findable.
      const pad = 0.01;
      box.x = clamp(box.x - pad, 0, 1);
      box.y = clamp(box.y - pad, 0, 1);
      box.w = Math.min(1 - box.x, box.w + pad * 2);
      box.h = Math.min(1 - box.y, box.h + pad * 2);
      this.boxes.set(annotation.id, { page: annotation.page, ...box });
      this.objects.set(annotation.id, annotation);
      const buckets = this._pageBuckets(annotation.page);
      for (const key of this._keysFor(box)) {
        let set = buckets.get(key);
        if (!set) {
          set = new Set();
          buckets.set(key, set);
          this.bucketsAllocated += 1;
        }
        set.add(annotation.id);
      }
    }

    update(annotation) {
      this.add(annotation);
    }

    remove(id) {
      const box = this.boxes.get(id);
      if (!box) return;
      const buckets = this.pages.get(box.page);
      if (buckets) {
        for (const key of this._keysFor(box)) {
          const set = buckets.get(key);
          if (!set) continue;
          set.delete(id);
          if (set.size === 0) {
            buckets.delete(key);
            this.bucketsAllocated -= 1;
          }
        }
        if (buckets.size === 0) this.pages.delete(box.page);
      }
      this.boxes.delete(id);
      this.objects.delete(id);
    }

    rebuild(annotations) {
      this.pages.clear();
      this.boxes.clear();
      this.objects.clear();
      this.bucketsAllocated = 0;
      for (const a of annotations || []) this.add(a);
      return this;
    }

    /** Object ids whose bounds contain the point, with a normalized tolerance. */
    queryPoint(page, x, y, tolerance = 0) {
      const keys = new Set();
      const [x0, x1] = bucketRange(x - tolerance, tolerance * 2);
      const [y0, y1] = bucketRange(y - tolerance, tolerance * 2);
      for (let gx = x0; gx <= x1; gx++) for (let gy = y0; gy <= y1; gy++) keys.add(gx * GRID + gy);

      const buckets = this.pages.get(page);
      if (!buckets) return [];
      const ids = [];
      const seen = new Set();
      for (const key of keys) {
        const set = buckets.get(key);
        if (!set) continue;
        for (const id of set) {
          if (seen.has(id)) continue;
          seen.add(id);
          const box = this.boxes.get(id);
          if (!box) continue;
          if (
            x >= box.x - tolerance &&
            x <= box.x + box.w + tolerance &&
            y >= box.y - tolerance &&
            y <= box.y + box.h + tolerance
          ) {
            ids.push(id);
          }
        }
      }
      return ids;
    }

    /** Object ids whose bounds intersect the rect. */
    queryRect(page, x, y, w, h) {
      const buckets = this.pages.get(page);
      if (!buckets) return [];
      const [x0, x1] = bucketRange(x, Math.max(0, w));
      const [y0, y1] = bucketRange(y, Math.max(0, h));
      const ids = [];
      const seen = new Set();
      for (let gx = x0; gx <= x1; gx++) {
        for (let gy = y0; gy <= y1; gy++) {
          const set = buckets.get(gx * GRID + gy);
          if (!set) continue;
          for (const id of set) {
            if (seen.has(id)) continue;
            seen.add(id);
            const box = this.boxes.get(id);
            if (!box) continue;
            if (box.x < x + w && box.x + box.w > x && box.y < y + h && box.y + box.h > y) ids.push(id);
          }
        }
      }
      return ids;
    }

    /** Ids on a page, in insertion-independent order. Used for full-page work. */
    pageIds(page) {
      const buckets = this.pages.get(page);
      if (!buckets) return [];
      const seen = new Set();
      for (const set of buckets.values()) for (const id of set) seen.add(id);
      return Array.from(seen);
    }

    object(id) {
      return this.objects.get(id) || null;
    }

    get size() {
      return this.boxes.size;
    }

    stats() {
      return {
        objects: this.boxes.size,
        pages: this.pages.size,
        buckets: this.bucketsAllocated,
        grid: this.grid
      };
    }
  }

  // ---------------------------------------------------------------------------
  // 4. Stacking order
  // ---------------------------------------------------------------------------

  /** Render order: layer rank first, then position in the underlying array. */
  function sortForRender(annotations, registry) {
    const ranked = annotations.map((a, index) => ({ a, index, rank: registry.rank(registry.layerOf(a)) }));
    ranked.sort((p, q) => p.rank - q.rank || p.index - q.index);
    return ranked.map((r) => r.a);
  }

  function sameLayerNeighbours(annotations, registry, id) {
    const target = annotations.find((a) => a.id === id);
    if (!target) return null;
    const layerId = registry.layerOf(target);
    const members = [];
    for (let i = 0; i < annotations.length; i++) {
      if (registry.layerOf(annotations[i]) === layerId) members.push(i);
    }
    const at = members.indexOf(annotations.indexOf(target));
    return { layerId, members, at };
  }

  /**
   * Compute the destination array index for a stacking command.
   * Returns null when the object is already at the edge of its layer.
   */
  function stackingTarget(annotations, registry, id, command) {
    const info = sameLayerNeighbours(annotations, registry, id);
    if (!info || info.at < 0) return null;
    const { members, at } = info;
    const from = members[at];

    if (command === 'forward') {
      if (at >= members.length - 1) return null;
      return { from, to: members[at + 1] };
    }
    if (command === 'backward') {
      if (at <= 0) return null;
      return { from, to: members[at - 1] };
    }
    if (command === 'front') {
      if (at >= members.length - 1) return null;
      return { from, to: members[members.length - 1] };
    }
    if (command === 'back') {
      if (at <= 0) return null;
      return { from, to: members[0] };
    }
    return null;
  }

  // ---------------------------------------------------------------------------
  // 5. Groups
  // ---------------------------------------------------------------------------

  function groupIdOf(annotation) {
    return annotation && annotation.data ? annotation.data.groupId || null : null;
  }

  function membersOf(annotations, groupId) {
    if (!groupId) return [];
    return (annotations || []).filter((a) => groupIdOf(a) === groupId);
  }

  /** Union of the members' bounds, for the group selection chrome. */
  function groupBounds(annotations, groupId) {
    const members = membersOf(annotations, groupId);
    if (!members.length) return null;
    let minX = 1, minY = 1, maxX = 0, maxY = 0;
    for (const a of members) {
      const box = boundsOf(a);
      if (!box) continue;
      minX = Math.min(minX, box.x);
      minY = Math.min(minY, box.y);
      maxX = Math.max(maxX, box.x + box.w);
      maxY = Math.max(maxY, box.y + box.h);
    }
    if (maxX < minX) return null;
    return { x: minX, y: minY, width: maxX - minX, height: maxY - minY };
  }

  /**
   * Selecting one member selects the whole group. Returns a new Set so callers
   * cannot accidentally mutate the engine's selection.
   */
  function expandSelection(annotations, selectedIds) {
    const out = new Set(selectedIds);
    const groupIds = new Set();
    for (const a of annotations) {
      if (out.has(a.id)) {
        const gid = groupIdOf(a);
        if (gid) groupIds.add(gid);
      }
    }
    if (!groupIds.size) return out;
    for (const a of annotations) {
      if (groupIds.has(groupIdOf(a))) out.add(a.id);
    }
    return out;
  }

  /** Ids that can be grouped: two or more, all in one page. */
  function groupable(annotations, ids) {
    const has = (id) => (ids && typeof ids.has === 'function' ? ids.has(id) : Array.isArray(ids) ? ids.includes(id) : false);
    const chosen = (annotations || []).filter((a) => has(a.id));
    if (chosen.length < 2) return null;
    const page = chosen[0].page;
    if (chosen.some((a) => a.page !== page)) return null;
    return chosen.map((a) => a.id);
  }

  // ---------------------------------------------------------------------------
  // 6. Engine binding
  // ---------------------------------------------------------------------------

  /**
   * Attach a LayerRegistry to an engine and keep `engine.layerState` in sync.
   *
   * The engine owns a plain `layerState` object (`id -> {visible, locked,
   * order}`), because it must be serialisable without importing this module.
   * The registry is the live object; `writeBack` mirrors it after every change
   * so persistence and any engine-side renderer see the same truth.
   */
  function bindEngine(engine) {
    if (!engine) return null;
    if (engine.layers instanceof LayerRegistry) return engine.layers;

    const registry = new LayerRegistry(engine.layerState || engine.layers || null);
    engine.layers = registry;
    const original = {
      setVisible: registry.setVisible.bind(registry),
      setLocked: registry.setLocked.bind(registry),
      reorder: registry.reorder.bind(registry)
    };

    const writeBack = () => {
      const payload = {};
      registry.describe().forEach((layer) => {
        payload[layer.id] = { visible: layer.visible, locked: layer.locked, order: layer.index };
      });
      engine.layerState = payload;
    };

    registry.setVisible = (layerId, visible) => {
      const changed = original.setVisible(layerId, visible);
      if (changed) writeBack();
      return changed;
    };
    registry.setLocked = (layerId, locked) => {
      const changed = original.setLocked(layerId, locked);
      if (changed) writeBack();
      return changed;
    };
    registry.reorder = (layerId, index) => {
      const from = original.reorder(layerId, index);
      if (from !== index) writeBack();
      return from;
    };

    writeBack();
    return registry;
  }

  // ---------------------------------------------------------------------------
  // 7. Exports
  // ---------------------------------------------------------------------------

  const api = {
    LAYERS,
    LAYER_IDS,
    LAYER_DEFS,
    DEFAULT_LAYER_ORDER,
    defaultLayerForType,
    allowedLayersForType,
    LayerRegistry,
    GRID,
    boundsOf,
    SpatialIndex,
    sortForRender,
    stackingTarget,
    groupIdOf,
    membersOf,
    groupBounds,
    expandSelection,
    groupable,
    bindEngine
  };

  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (typeof window !== 'undefined') window.CAPLayers = api;
})();
