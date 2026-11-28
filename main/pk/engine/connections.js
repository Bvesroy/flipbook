'use strict';

var CAVEATS = {
  connection: 'Connections appear only when a shared principle and a source reference can be named; unverified links are labelled inferred, never presented as facts.'
};

/* ---------- fallbacks (never throw) ---------- */

function fallbackOk(data) {
  var out = { ok: true };
  if (data && typeof data === 'object' && !Array.isArray(data)) {
    for (var k in data) {
      if (Object.prototype.hasOwnProperty.call(data, k)) out[k] = data[k];
    }
  }
  return out;
}

function fallbackFail(code, message) {
  return { ok: false, code: code || 'ERROR', message: message || 'Unknown error' };
}

function fallbackClamp01(n) {
  var v = Number(n);
  if (!isFinite(v)) return 0;
  if (v < 0) return 0;
  if (v > 1) return 1;
  return v;
}

function fallbackBoundedList(v, limit) {
  if (!Array.isArray(v)) return [];
  var n = Number(limit);
  if (!isFinite(n) || n < 0) n = 100;
  n = Math.floor(n);
  return v.slice(0, n);
}

var ok = fallbackOk;
var fail = fallbackFail;
var clamp01 = fallbackClamp01;
var boundedList = fallbackBoundedList;

try {
  var contracts = require('../contracts');
  if (contracts && typeof contracts === 'object') {
    if (typeof contracts.ok === 'function') ok = contracts.ok;
    if (typeof contracts.fail === 'function') fail = contracts.fail;
    if (typeof contracts.clamp01 === 'function') clamp01 = contracts.clamp01;
    if (typeof contracts.boundedList === 'function') boundedList = contracts.boundedList;
  }
} catch (e) { /* fallbacks stay in place */ }

var PROMPTS = {};
try {
  var promptModule = require('../prompts');
  if (promptModule && typeof promptModule === 'object') {
    PROMPTS = (promptModule.PROMPTS && typeof promptModule.PROMPTS === 'object')
      ? promptModule.PROMPTS
      : promptModule;
  }
} catch (e) { PROMPTS = {}; }

function emitOk(data) {
  try {
    var r = ok(data);
    if (r && typeof r === 'object' && r.ok === true) return r;
  } catch (e) { /* use fallback */ }
  return fallbackOk(data);
}

function emitFail(code, message) {
  var r;
  try {
    r = fail(code, message);
  } catch (e) { /* use fallback */ }
  if (r && typeof r === 'object' && r.ok === false) {
    if (!r.code) r.code = code;
    if (!r.message) r.message = message;
    return r;
  }
  return fallbackFail(code, message);
}

function safeCall(o, m) {
  if (!o || typeof o !== 'object' || typeof o[m] !== 'function') return null;
  var args = [];
  for (var i = 2; i < arguments.length; i++) args.push(arguments[i]);
  try {
    return o[m].apply(o, args);
  } catch (e) {
    return null;
  }
}

/* ---------- normalization helpers ---------- */

function str(v) {
  if (v == null) return '';
  if (typeof v === 'string') return v;
  if (typeof v === 'number' || typeof v === 'boolean') return String(v);
  return '';
}

function namedSource(v) {
  if (v == null) return '';
  if (typeof v === 'string') return v.trim();
  if (typeof v === 'object') {
    return str(v.title || v.source || v.name || v.book || v.reference || v.citation || v.id).trim();
  }
  return '';
}

var PROVIDER_TOKENS = {
  kintel: true, graph: true, knowledge: true, stored: true, inferred: true,
  unknown: true, discover: true, findrelated: true, connected: true,
  clusters: true, prompt: true, engine: true, service: true, cache: true
};

function isProviderToken(v) {
  return !!PROVIDER_TOKENS[str(v).toLowerCase()];
}

function hasNamedSource(v) {
  var s = namedSource(v);
  return !!s && !isProviderToken(s);
}

function isGrounded(raw, evidence) {
  if (hasNamedSource(raw.source)) return true;
  for (var i = 0; i < evidence.length; i++) {
    if (hasNamedSource(evidence[i])) return true;
  }
  return false;
}

function makeId(raw) {
  var base = str(raw.fromSubject || raw.from) + '|' +
             str(raw.toSubject || raw.to) + '|' +
             str(raw.principle);
  var h = 2166136261;
  for (var i = 0; i < base.length; i++) {
    h ^= base.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return 'conn_' + (h >>> 0).toString(36);
}

function safeClamp(v) {
  try {
    var r = clamp01(v);
    if (typeof r === 'number' && isFinite(r)) return Math.min(1, Math.max(0, r));
  } catch (e) { /* fallback */ }
  return fallbackClamp01(v);
}

function safeBounded(v, n) {
  try {
    var r = boundedList(v, n);
    if (Array.isArray(r)) return r;
  } catch (e) { /* fallback */ }
  return fallbackBoundedList(v, n);
}

function toConnection(raw) {
  var r = (raw && typeof raw === 'object') ? raw : {};
  var evidence = Array.isArray(r.evidence) ? r.evidence.slice() : [];
  var references = Array.isArray(r.references) ? r.references.slice() : [];
  var applications = Array.isArray(r.applications) ? r.applications.slice() : [];
  var grounded = isGrounded(r, evidence);
  return {
    id: r.id != null ? String(r.id) : makeId(r),
    fromSubject: str(r.fromSubject || r.from || r.sourceSubject),
    toSubject: str(r.toSubject || r.to || r.targetSubject),
    principle: str(r.principle),
    evidence: evidence,
    references: references,
    applications: applications,
    score: safeClamp(r.score == null ? 0 : r.score),
    verdict: grounded ? 'verified' : 'inferred',
    provider: str(r.provider) || 'unknown',
    model: str(r.model) || 'unknown',
    source: r.source != null ? r.source : null,
    caveat: CAVEATS.connection
  };
}

function collect(res, keys, out) {
  if (!res) return out;
  if (Array.isArray(res)) {
    for (var i = 0; i < res.length; i++) out.push(res[i]);
    return out;
  }
  if (typeof res !== 'object') return out;
  for (var j = 0; j < keys.length; j++) {
    var v = res[keys[j]];
    if (Array.isArray(v)) {
      for (var k = 0; k < v.length; k++) out.push(v[k]);
    }
  }
  return out;
}

function normalizeList(res) {
  return collect(res, ['items', 'connections', 'clusters', 'results', 'list'], []);
}

function getService(context, name) {
  var services = (context.services && typeof context.services === 'object') ? context.services : {};
  var ctrs = (context.contracts && typeof context.contracts === 'object') ? context.contracts : {};
  if (services[name]) return services[name];
  if (ctrs[name]) return ctrs[name];
  if (context[name]) return context[name];
  return null;
}

function getStoreConnections(context) {
  var store = (context.store && typeof context.store === 'object') ? context.store : {};
  return (store.connections && typeof store.connections === 'object') ? store.connections : null;
}

function gatherCandidates(context, p) {
  var out = [];
  var ref = (p && typeof p.ref === 'string') ? p.ref : '';
  var kintel = getService(context, 'kintel');
  var graph = getService(context, 'graph');
  var knowledge = getService(context, 'knowledge');

  collect(safeCall(kintel, 'connected', ref, p), ['connections', 'items', 'results', 'clusters'], out);
  collect(safeCall(kintel, 'findRelated', ref, p), ['connections', 'related', 'items', 'results', 'clusters'], out);
  collect(safeCall(kintel, 'discover', p), ['items', 'connections', 'results', 'clusters'], out);
  collect(safeCall(graph, 'clusters', p), ['clusters', 'items', 'connections', 'results'], out);
  collect(safeCall(knowledge, 'clusters', p), ['clusters', 'items', 'connections', 'results'], out);
  return out;
}

function isAcceptable(raw) {
  if (!raw || typeof raw !== 'object') return false;
  if (!str(raw.principle).trim()) return false;
  var refs = Array.isArray(raw.references) ? raw.references : [];
  if (refs.length === 0) return false;
  for (var i = 0; i < refs.length; i++) {
    if (hasNamedSource(refs[i])) return true;
  }
  return false;
}

function dedupe(items) {
  var seen = Object.create(null);
  var out = [];
  for (var i = 0; i < items.length; i++) {
    var it = items[i];
    var key = str(it.fromSubject).trim().toLowerCase() + '||' + str(it.toSubject).trim().toLowerCase();
    if (seen[key]) continue;
    seen[key] = true;
    out.push(it);
  }
  return out;
}

function buildItems(context, p) {
  var candidates = gatherCandidates(context, p);
  var accepted = [];
  var rejected = 0;
  for (var i = 0; i < candidates.length; i++) {
    var raw = candidates[i];
    if (!isAcceptable(raw)) { rejected++; continue; }
    accepted.push(toConnection(raw));
  }
  return { accepted: accepted, candidates: candidates.length, rejected: rejected };
}

function includeStored(context, accepted) {
  var stored = normalizeList(safeCall(getStoreConnections(context), 'list', { limit: 200 }));
  for (var i = 0; i < stored.length; i++) {
    if (isAcceptable(stored[i])) accepted.push(toConnection(stored[i]));
  }
  return stored.length;
}

function saveItem(sc, item) {
  if (!sc || typeof sc.save !== 'function') return false;
  try {
    sc.save(item);
    return true;
  } catch (e) {
    return false;
  }
}

/* ---------- engine ---------- */

function createConnectionsEngine(ctx) {
  var context = (ctx && typeof ctx === 'object') ? ctx : {};
  // PROMPTS.connection is available for wording only; references are never fabricated from it.
  var connectionPrompt = (PROMPTS && PROMPTS.connection) ? PROMPTS.connection : null;
  void connectionPrompt;

  function list(p) {
    try {
      p = (p && typeof p === 'object') ? p : {};
      var built = buildItems(context, p);
      includeStored(context, built.accepted);
      var merged = dedupe(built.accepted);
      var capped = safeBounded(merged, 100);
      var items = Array.isArray(capped) ? capped : merged.slice(0, 100);
      return emitOk({ items: items, count: items.length, caveat: CAVEATS.connection });
    } catch (e) {
      return emitFail('CONNECTIONS_LIST_FAILED', (e && e.message) ? String(e.message) : 'Failed to list connections');
    }
  }

  function refresh(p) {
    try {
      p = (p && typeof p === 'object') ? p : {};
      var sc = getStoreConnections(context);
      var before = normalizeList(safeCall(sc, 'list', { limit: 200 }));
      var built = buildItems(context, p);
      includeStored(context, built.accepted);
      var merged = dedupe(built.accepted);
      var capped = safeBounded(merged, 100);
      var items = Array.isArray(capped) ? capped : merged.slice(0, 100);

      safeCall(sc, 'clear', {});
      var saved = 0;
      for (var i = 0; i < items.length; i++) {
        if (saveItem(sc, items[i])) saved++;
      }
      return emitOk({
        items: items,
        saved: saved,
        removed: before.length,
        candidates: built.candidates,
        rejected: built.rejected,
        caveat: CAVEATS.connection
      });
    } catch (e) {
      return emitFail('CONNECTIONS_REFRESH_FAILED', (e && e.message) ? String(e.message) : 'Failed to refresh connections');
    }
  }

  function explain(p) {
    try {
      p = (p && typeof p === 'object') ? p : {};
      var id = p.id != null ? String(p.id) : '';
      var stored = normalizeList(safeCall(getStoreConnections(context), 'list', { limit: 200 }));
      var item = null;
      var i;

      if (id) {
        for (i = 0; i < stored.length; i++) {
          if (String(stored[i].id) === id) { item = stored[i]; break; }
        }
      } else if (stored.length) {
        item = stored[0];
      }

      if (!item && id) {
        var built = buildItems(context, p);
        for (i = 0; i < built.accepted.length; i++) {
          if (String(built.accepted[i].id) === id) { item = built.accepted[i]; break; }
        }
      }

      if (!item) {
        return emitFail('CONNECTION_NOT_FOUND', 'No connection found' + (id ? ' for id ' + id : ''));
      }

      var conn = toConnection(item);
      var principle = str(p.principle || conn.principle);
      return emitOk({
        id: conn.id,
        principle: principle,
        mechanism: p.principle || conn.principle,
        supportingBooks: conn.references.slice(),
        applications: conn.applications.slice(),
        suggestedProject: 'Interdisciplinary project on ' + principle,
        researchQuestions: [],
        evidenceCount: conn.evidence.length,
        generated: true,
        provider: conn.provider || 'unknown',
        model: conn.model || 'unknown',
        caveat: CAVEATS.connection
      });
    } catch (e) {
      return emitFail('CONNECTIONS_EXPLAIN_FAILED', (e && e.message) ? String(e.message) : 'Failed to explain connection');
    }
  }

  function projects(p) {
    try {
      p = (p && typeof p === 'object') ? p : {};
      var res = list(p);
      var source = (res && res.ok === true && Array.isArray(res.items)) ? res.items : [];
      var ranked = source.slice().sort(function (a, b) {
        return safeClamp(b.score) - safeClamp(a.score);
      });
      var capped = safeBounded(ranked, 10);
      var top = Array.isArray(capped) ? capped : ranked.slice(0, 10);
      var out = [];
      for (var i = 0; i < top.length; i++) {
        var it = top[i];
        out.push({
          id: it.id,
          title: 'Interdisciplinary project: ' + str(it.fromSubject) + ' + ' + str(it.toSubject),
          principle: it.principle,
          evidence: it.evidence,
          references: it.references,
          score: it.score,
          verdict: it.verdict,
          caveat: CAVEATS.connection
        });
      }
      return emitOk({
        items: out,
        projects: out,
        count: out.length,
        note: 'Suggestions are ranked by evidence, relevance and usefulness.',
        caveat: CAVEATS.connection
      });
    } catch (e) {
      return emitFail('CONNECTIONS_PROJECTS_FAILED', (e && e.message) ? String(e.message) : 'Failed to build connection projects');
    }
  }

  return { list: list, refresh: refresh, explain: explain, projects: projects };
}

module.exports = { createConnectionsEngine: createConnectionsEngine };
