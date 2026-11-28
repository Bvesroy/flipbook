'use strict';

const C = (() => {
  try { return require('../contracts'); } catch (e) { return {}; }
})();

const CAVEATS = Object.assign(
  {
    graph: 'Graph data may be incomplete; inferred edges are suggestions, not verified facts.'
  },
  C.CAVEATS || {}
);

const LIMITS = Object.assign(
  { graphNeighbourhood: 500, historyRows: 20000, listItems: 200, maxDepth: 8 },
  C.LIMITS || {}
);

const ok = (data, extra = {}) => ({ ok: true, ...(data || {}), ...extra });
const fail = (m, c = 'internal') => ({ ok: false, code: c, message: String(m) });
const boundedList = (v, n) => Array.isArray(v) ? v.slice(0, n) : [];
const originIsInferred = o => ['ai', 'derived', 'extracted'].includes(o);

function createGraphEngine(ctx) {
  ctx = ctx || {};

  function _graph() {
    return (ctx.services && ctx.services.graph) || {};
  }

  function _emit(type, payload) {
    if (typeof ctx.emit === 'function') return ctx.emit(type, payload);
    return undefined;
  }

  function _historyAdd(rec) {
    const h = ctx.store && ctx.store.graphHistory;
    if (!h || typeof h.add !== 'function') throw new Error('graphHistory.add unavailable');
    return h.add(rec);
  }

  function _decorate(r) {
    const out = Object.assign({}, r || {});
    if (Array.isArray(out.edges)) {
      out.edges = out.edges.map(e => ({
        ...(e || {}),
        verdict: originIsInferred(e && e.origin) ? 'inferred' : 'asserted'
      }));
    }
    out.caveat = CAVEATS.graph;
    out.caveats = Object.assign({}, out.caveats || {}, { graph: CAVEATS.graph });
    if (out.ok !== false) out.ok = true;
    return ok(out);
  }

  function snapshot(p = {}) {
    try {
      const g = _graph();
      const r = (typeof g.snapshot === 'function') ? g.snapshot(p || {}) : {};
      return ok({
        ...(r || {}),
        ok: true,
        view: 'personal',
        caveat: CAVEATS.graph,
        caveats: { graph: CAVEATS.graph },
        provenanceLegend: {
          asserted: 'recorded from library or a user/taxonomy link',
          inferred: 'AI or derived suggestion — not a verified fact'
        }
      });
    } catch (e) {
      return fail(e && e.message ? e.message : e);
    }
  }

  function expand(p = {}) {
    try {
      const g = _graph();
      const r = (typeof g.expand === 'function') ? g.expand(p || {}) : {};
      return _decorate(r);
    } catch (e) {
      return fail(e && e.message ? e.message : e);
    }
  }

  function search(p = {}) {
    try {
      const g = _graph();
      const r = (typeof g.search === 'function') ? g.search(p || {}) : {};
      return _decorate(r);
    } catch (e) {
      return fail(e && e.message ? e.message : e);
    }
  }

  function inspect(p = {}) {
    try {
      const id = (typeof p === 'string') ? p : ((p && (p.id || p.nodeId)) || '');
      const g = _graph();
      const r = (typeof g.inspect === 'function') ? g.inspect(id) : {};
      return _decorate(r);
    } catch (e) {
      return fail(e && e.message ? e.message : e);
    }
  }

  function _linkLike(method, p) {
    try {
      p = p || {};
      const g = _graph();
      const fn = g[method];
      const payload = {
        from: p.from,
        to: p.to,
        kind: p.kind,
        confidence: p.confidence,
        evidence: p.evidence
      };
      const r = (typeof fn === 'function')
        ? fn.call(g, payload)
        : fail(method + ' unavailable', 'unavailable');
      if (!r || r.ok === false) return r || fail(method + ' failed');

      let historyError;
      try {
        _historyAdd({
          action: p.action || method,
          node_id: p.from || p.to,
          edge_id: r.id || (r.data && r.data.id),
          detail: { from: p.from, to: p.to, kind: p.kind },
          origin: method === 'suggest' ? 'ai' : 'user',
          actor: p.actor || 'user',
          ts: new Date().toISOString()
        });
      } catch (e) {
        historyError = String(e && e.message ? e.message : e);
      }
      try {
        _emit('pk:event', { type: 'graph:changed' });
      } catch (e) {
        /* emit is best-effort */
      }
      return ok(Object.assign({}, r, historyError ? { historyError } : {}));
    } catch (e) {
      return fail(e && e.message ? e.message : e);
    }
  }

  function link(p = {}) {
    return _linkLike('link', p);
  }

  function suggest(p = {}) {
    return _linkLike('suggest', p);
  }

  function _idLike(method, p) {
    try {
      const id = (p && p.edgeId) || (p && p.id) || (typeof p === 'string' ? p : '');
      const g = _graph();
      const fn = g[method];
      const r = (typeof fn === 'function')
        ? fn.call(g, id)
        : fail(method + ' unavailable', 'unavailable');
      if (!r || r.ok === false) return r || fail(method + ' failed');

      let historyError;
      try {
        _historyAdd({
          action: method,
          node_id: id,
          edge_id: r.id || (r.data && r.data.id) || id,
          detail: { edgeId: id },
          origin: 'user',
          actor: (p && p.actor) || 'user',
          ts: new Date().toISOString()
        });
      } catch (e) {
        historyError = String(e && e.message ? e.message : e);
      }
      try {
        _emit('pk:event', { type: 'graph:changed' });
      } catch (e) {
        /* emit is best-effort */
      }
      return ok(Object.assign({}, r, historyError ? { historyError } : {}));
    } catch (e) {
      return fail(e && e.message ? e.message : e);
    }
  }

  function confirm(p = {}) {
    return _idLike('confirm', p);
  }

  function unlink(p = {}) {
    return _idLike('unlink', p);
  }

  function history(p = {}) {
    try {
      p = p || {};
      const h = ctx.store && ctx.store.graphHistory;
      const limit = Math.min(Number(p.limit) || 100, LIMITS.historyRows);
      const rows = (h && typeof h.list === 'function')
        ? h.list({ order: 'ts DESC', limit })
        : [];
      const list = boundedList(rows, LIMITS.historyRows);
      return ok({ rows: list, count: list.length });
    } catch (e) {
      return fail(e && e.message ? e.message : e);
    }
  }

  function clusters(p = {}) {
    try {
      const g = _graph();
      const r = (typeof g.clusters === 'function') ? g.clusters(p || {}) : {};
      return ok(Object.assign({}, r || {}, {
        ok: true,
        caveat: CAVEATS.graph,
        caveats: Object.assign({}, (r && r.caveats) || {}, { graph: CAVEATS.graph })
      }));
    } catch (e) {
      return fail(e && e.message ? e.message : e);
    }
  }

  function layouts(p = {}) {
    try {
      const l = ctx.store && ctx.store.layouts;
      const list = (l && typeof l.list === 'function') ? l.list({ limit: 100 }) : [];
      return ok({ layouts: boundedList(list, LIMITS.listItems) });
    } catch (e) {
      return fail(e && e.message ? e.message : e);
    }
  }

  function saveLayout(p = {}) {
    try {
      p = p || {};
      if (typeof p.name !== 'string' || !p.name.trim()) {
        return fail('name is required', 'invalid');
      }
      if (!p.positions || typeof p.positions !== 'object' || Array.isArray(p.positions)) {
        return fail('positions must be an object', 'invalid');
      }
      const l = ctx.store && ctx.store.layouts;
      if (!l || typeof l.save !== 'function') {
        return fail('layouts.save unavailable', 'unavailable');
      }
      const r = l.save({ name: p.name, positions: p.positions });
      try {
        _emit('pk:event', { type: 'graph:changed' });
      } catch (e) {
        /* emit is best-effort */
      }
      return ok(Object.assign({}, (r && typeof r === 'object') ? r : {}, { saved: true }));
    } catch (e) {
      return fail(e && e.message ? e.message : e);
    }
  }

  return {
    snapshot,
    expand,
    search,
    inspect,
    link,
    suggest,
    confirm,
    unlink,
    history,
    clusters,
    layouts,
    saveLayout
  };
}

module.exports = { createGraphEngine };
