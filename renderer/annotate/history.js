/**
 * renderer/annotate/history.js
 *
 * Document-scoped, operation-based undo/redo for the CAP annotation engine.
 *
 * Why this exists instead of snapshot stacks: a transform of forty strokes that
 * captured `JSON.parse(JSON.stringify(obj))` per stroke holds the full point
 * arrays twice per gesture. A thousand-stroke document turns a sixty-deep stack
 * into tens of megabytes, and the copies are thrown away anyway. The operations
 * below store the smallest thing that can be inverted:
 *
 *   add     the object, once
 *   remove  the object and its index, once
 *   set     field paths with the before/after scalar for each path
 *   order   one integer pair
 *   layer   the layer-state delta
 *
 * The history is scoped to a document id. Attaching a different document
 * clears it, and an operation whose target has disappeared (a page reloaded, a
 * document reopened) is skipped instead of throwing: a half-applied undo is
 * corruption, a skipped one is not.
 *
 * Dual-environment: browser (window.CAPHistory) and Node (module.exports).
 */
(() => {
  'use strict';

  // ---------------------------------------------------------------------------
  // 1. Field paths
  // ---------------------------------------------------------------------------

  /**
   * Read `obj.a.b.c` from a dotted path. A path of '' returns the object.
   */
  function getPath(obj, path) {
    if (!obj || !path) return obj;
    const parts = path.split('.');
    let cur = obj;
    for (const part of parts) {
      if (cur == null) return undefined;
      cur = cur[part];
    }
    return cur;
  }

  /**
   * Write `obj.a.b.c` from a dotted path, creating plain objects as needed.
   * `undefined` deletes the leaf so an undo of "field did not exist" restores
   * that absence rather than writing `undefined`, which JSON would drop.
   */
  function setPath(obj, path, value) {
    if (!obj || !path) return;
    const parts = path.split('.');
    let cur = obj;
    for (let i = 0; i < parts.length - 1; i++) {
      const part = parts[i];
      if (cur[part] == null || typeof cur[part] !== 'object') cur[part] = {};
      cur = cur[part];
    }
    const leaf = parts[parts.length - 1];
    if (value === undefined) delete cur[leaf];
    else cur[leaf] = value;
  }

  function cloneValue(value) {
    if (value == null || typeof value !== 'object') return value;
    if (typeof structuredClone === 'function') {
      try {
        return structuredClone(value);
      } catch (_) {
        /* fall through to JSON, which is enough for the data we store */
      }
    }
    return JSON.parse(JSON.stringify(value));
  }

  // ---------------------------------------------------------------------------
  // 2. Operation factories
  // ---------------------------------------------------------------------------

  const op = {
    /** The object has just been inserted into the store. */
    add(object, index) {
      return { kind: 'add', id: object.id, object, index, pages: [object.page] };
    },

    /** The object has just been removed from the store. */
    remove(object, index) {
      return { kind: 'remove', id: object.id, object, index, pages: [object.page] };
    },

    /**
     * `changes` is `[{ id, path, before, after }]`. Values are cloned once at
     * creation so a later in-place mutation of the live object cannot rewrite
     * history.
     */
    set(changes, coalesceKey = null) {
      const pages = [];
      return {
        kind: 'set',
        changes: changes.map((c) => ({
          id: c.id,
          path: c.path,
          before: cloneValue(c.before),
          after: cloneValue(c.after),
          page: c.page
        })),
        pages,
        coalesceKey
      };
    },

    /** The object changed position inside the store's array (z-order). */
    order(id, before, after, page) {
      return { kind: 'order', id, before, after, pages: [page] };
    },

    /** A layer's visibility, lock or stacking index changed. */
    layer(layerId, before, after) {
      return { kind: 'layer', layerId, before, after, pages: [] };
    },

    /** Group membership changed for a set of objects. */
    group(ids, before, after, page) {
      return { kind: 'group', ids: ids.slice(), before, after, pages: page ? [page] : [] };
    }
  };

  // ---------------------------------------------------------------------------
  // 3. Application
  // ---------------------------------------------------------------------------

  /**
   * Apply one operation in the given direction.
   *
   * `store` must provide: find(id), insert(index, object), remove(id),
   * indexOf(id), list(), getLayerState(), setLayerState(state).
   * Returns the list of page numbers that need repainting.
   */
  function applyOperation(store, operation, direction) {
    if (!store || !operation) return [];
    const forward = direction > 0;
    const pages = new Set(operation.pages || []);

    switch (operation.kind) {
      case 'add': {
        if (forward) {
          if (!store.find(operation.id)) {
            store.insert(operation.index, cloneValue(operation.object));
          }
        } else {
          store.remove(operation.id);
        }
        break;
      }

      case 'remove': {
        if (forward) {
          store.remove(operation.id);
        } else if (!store.find(operation.id)) {
          store.insert(operation.index, cloneValue(operation.object));
        }
        break;
      }

      case 'set': {
        for (const change of operation.changes) {
          const target = store.find(change.id);
          if (!target) continue;
          setPath(target, change.path, cloneValue(forward ? change.after : change.before));
          if (change.page) pages.add(change.page);
        }
        break;
      }

      case 'order': {
        const from = forward ? operation.before : operation.after;
        const to = forward ? operation.after : operation.before;
        store.move(operation.id, from, to);
        break;
      }

      case 'layer': {
        const state = store.getLayerState();
        if (!state) break;
        const patch = forward ? operation.after : operation.before;
        if (patch) store.setLayerState(Object.assign({}, state, { [operation.layerId]: Object.assign({}, state[operation.layerId], patch) }));
        break;
      }

      case 'group': {
        for (const id of operation.ids) {
          const target = store.find(id);
          if (!target) continue;
          target.data = target.data || {};
          const next = forward ? operation.after : operation.before;
          if (next == null) delete target.data.groupId;
          else target.data.groupId = next;
        }
        break;
      }

      default:
        break;
    }

    return Array.from(pages);
  }

  // ---------------------------------------------------------------------------
  // 4. DocumentHistory
  // ---------------------------------------------------------------------------

  const DEFAULT_LIMIT = 250;
  const COALESCE_WINDOW_MS = 450;

  class DocumentHistory {
    /**
     * @param {object} options
     * @param {() => object} options.store  store facade (see applyOperation)
     * @param {string} [options.documentId]
     * @param {number} [options.limit]
     * @param {(info: {reason: string, pages: number[]}) => void} [options.onApply]
     * @param {(state: {canUndo: boolean, canRedo: boolean, depth: number}) => void} [options.onChange]
     */
    constructor(options = {}) {
      this.store = options.store || null;
      this.documentId = options.documentId != null ? String(options.documentId) : null;
      this.limit = options.limit || DEFAULT_LIMIT;
      this.onApply = options.onApply || null;
      this.onChange = options.onChange || null;

      this.undoStack = [];
      this.redoStack = [];
      this.lastCoalesce = null;
      // A transaction groups the operations performed inside one gesture into
      // a single undo step without copying anything.
      this.tx = null;
      this.version = 1;
    }

    get canUndo() {
      return this.undoStack.length > 0;
    }

    get canRedo() {
      return this.redoStack.length > 0;
    }

    get depth() {
      return this.undoStack.length;
    }

    /** Bind to a document. A different document (or a reload) starts clean. */
    scopeTo(documentId) {
      const next = documentId != null ? String(documentId) : null;
      if (this.documentId !== next) {
        this.documentId = next;
        this.clear();
      }
    }

    /** Record an operation that has already been applied to the store. */
    push(operation) {
      if (!operation) return;
      if (this.tx) {
        this.tx.push(operation);
        return;
      }
      this._record(operation);
    }

    _record(operation) {
      const now = Date.now();
      const last = this.undoStack[this.undoStack.length - 1];

      // Typing in a note or dragging a slider should be one undo step, not one
      // per keystroke or per pointer move.
      if (
        operation.coalesceKey &&
        last &&
        last.coalesceKey === operation.coalesceKey &&
        now - (last.at || 0) <= COALESCE_WINDOW_MS
      ) {
        if (operation.kind === 'set' && last.kind === 'set') {
          for (const change of operation.changes) {
            const existing = last.changes.find((c) => c.id === change.id && c.path === change.path);
            if (existing) existing.after = cloneValue(change.after);
            else last.changes.push(change);
          }
          last.at = now;
          this._notify();
          return;
        }
      }

      operation.at = now;
      this.undoStack.push(operation);
      if (this.undoStack.length > this.limit) this.undoStack.shift();
      this.redoStack.length = 0;
      this.lastCoalesce = operation.coalesceKey || null;
      this._notify();
    }

    /** Group every operation recorded inside `fn` into one undo step. */
    transact(fn, label) {
      if (this.tx) return fn();
      this.tx = [];
      let result;
      try {
        result = fn();
      } finally {
        const operations = this.tx;
        this.tx = null;
        if (operations.length === 1) {
          this._record(operations[0]);
        } else if (operations.length > 1) {
          this._record({
            kind: 'batch',
            label: label || 'Edit',
            operations,
            pages: Array.from(new Set(operations.flatMap((o) => o.pages || []))),
            at: Date.now()
          });
        }
      }
      return result;
    }

    undo() {
      const operation = this.undoStack.pop();
      if (!operation) return false;
      try {
        this._apply(operation, -1, 'undo');
      } catch (err) {
        // A corrupt op must not take the stack with it: drop it and keep going.
        if (typeof console !== 'undefined') console.warn('Annotation undo failed:', err);
      }
      this.redoStack.push(operation);
      this._notify();
      return true;
    }

    redo() {
      const operation = this.redoStack.pop();
      if (!operation) return false;
      try {
        this._apply(operation, 1, 'redo');
      } catch (err) {
        if (typeof console !== 'undefined') console.warn('Annotation redo failed:', err);
      }
      this.undoStack.push(operation);
      this._notify();
      return true;
    }

    _apply(operation, direction, reason) {
      if (!this.store) return;
      let pages = [];
      if (operation.kind === 'batch') {
        const ordered = direction > 0 ? operation.operations : operation.operations.slice().reverse();
        for (const child of ordered) {
          pages = pages.concat(applyOperation(this.store, child, direction));
        }
      } else {
        pages = applyOperation(this.store, operation, direction);
      }
      if (this.onApply) this.onApply({ reason, pages: Array.from(new Set(pages)) });
    }

    clear() {
      this.undoStack.length = 0;
      this.redoStack.length = 0;
      this.tx = null;
      this._notify();
    }

    /** Serialisable summary for diagnostics and the delivery report. */
    stats() {
      const countKinds = (stack) => {
        const out = {};
        for (const o of stack) {
          const k = o.kind;
          out[k] = (out[k] || 0) + 1;
        }
        return out;
      };
      return {
        documentId: this.documentId,
        version: this.version,
        undoDepth: this.undoStack.length,
        redoDepth: this.redoStack.length,
        undoKinds: countKinds(this.undoStack),
        redoKinds: countKinds(this.redoStack)
      };
    }

    _notify() {
      if (this.onChange) {
        this.onChange({ canUndo: this.canUndo, canRedo: this.canRedo, depth: this.depth });
      }
    }
  }

  // ---------------------------------------------------------------------------
  // 5. Exports
  // ---------------------------------------------------------------------------

  const api = {
    DEFAULT_LIMIT,
    COALESCE_WINDOW_MS,
    getPath,
    setPath,
    cloneValue,
    op,
    applyOperation,
    DocumentHistory
  };

  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (typeof window !== 'undefined') window.CAPHistory = api;
})();
