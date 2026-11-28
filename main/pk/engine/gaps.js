'use strict';

/*
 * gaps engine — library-gap / knowledge-gap discovery, refresh and recommendations.
 * CommonJS. Never throws. All public methods return {ok:true,...} or {ok:false,code,message}.
 */

var contracts = {};
try { contracts = require('../contracts') || {}; } catch (_) { contracts = {}; }

var DEFAULT_CAVEATS = {
  gap: 'A gap here means no matching document is in this library; it is not evidence that you lack the knowledge or that the field lacks literature.',
  recommendation: 'Recommendations are ranked by overlap with documents in this library, not by importance; each names its source, and absence here is not evidence of ignorance.'
};
var DEFAULT_GAP_KINDS = ['library-gap', 'knowledge-gap'];

var CAVEATS = Object.assign({}, DEFAULT_CAVEATS,
  (contracts && contracts.CAVEATS && typeof contracts.CAVEATS === 'object') ? contracts.CAVEATS : {});
var GAP_KINDS = (Array.isArray(contracts && contracts.GAP_KINDS) && contracts.GAP_KINDS.length)
  ? contracts.GAP_KINDS.slice() : DEFAULT_GAP_KINDS.slice();

var CAP = 40;
var MISSING_NOTE = 'This is not evidence you lack the knowledge';

function ok(data) {
  if (contracts && typeof contracts.ok === 'function') {
    try { return contracts.ok(data); } catch (_) { /* fall through */ }
  }
  var out = Object.assign({ ok: true }, data || {});
  return out;
}

function fail(code, message) {
  if (contracts && typeof contracts.fail === 'function') {
    try { return contracts.fail(code, message); } catch (_) { /* fall through */ }
  }
  return { ok: false, code: code || 'ERROR', message: message || 'error' };
}

function safeCall(o, m) {
  var args = Array.prototype.slice.call(arguments, 2);
  if (!o || (typeof o !== 'object' && typeof o !== 'function')) return null;
  if (typeof o[m] !== 'function') return null;
  try { return o[m].apply(o, args); } catch (_) { return null; }
}

function clip(s, n) {
  var max = Number(n) || 400;
  if (s === null || s === undefined) return '';
  var str = String(s);
  return str.length > max ? str.slice(0, max) : str;
}

function toArray(v) {
  if (Array.isArray(v)) return v.filter(function (x) { return x !== null && x !== undefined; });
  if (v && typeof v === 'object' && Array.isArray(v.items)) {
    return v.items.filter(function (x) { return x !== null && x !== undefined; });
  }
  if (typeof v === 'string' && v) return [v];
  return [];
}

function pick(raw, keys) {
  for (var i = 0; i < keys.length; i++) {
    if (raw && raw[keys[i]] !== undefined && raw[keys[i]] !== null && raw[keys[i]] !== '') return raw[keys[i]];
  }
  return '';
}

function label(x) {
  if (x === null || x === undefined) return '';
  if (typeof x === 'string') return clip(x, 200);
  if (typeof x === 'object') return clip(pick(x, ['title', 'name', 'subject', 'label', 'id', 'url', 'ref']), 200);
  return clip(x, 200);
}

function detectKind(raw) {
  var parts = [];
  [pick(raw, ['kind', 'type', 'status', 'state', 'reason', 'description', 'detail', 'message', 'evidence'])]
    .forEach(function (v) {
      if (v === null || v === undefined || v === '') return;
      if (typeof v === 'string') parts.push(v);
      else if (typeof v === 'object') { try { parts.push(JSON.stringify(v)); } catch (_) { /* skip */ } }
    });
  var text = parts.join(' ');
  if (/no[\s-]?document|missing[\s-]?in[\s-]?library|no matching document|not in (this )?library|absent from (this )?library|not covered by (this )?library|library[\s-]?gap/i.test(text)) {
    return GAP_KINDS.indexOf('library-gap') !== -1 ? 'library-gap' : GAP_KINDS[0];
  }
  var k = pick(raw, ['kind', 'type']);
  if (typeof k === 'string' && /librar/i.test(k)) return GAP_KINDS.indexOf('library-gap') !== -1 ? 'library-gap' : GAP_KINDS[0];
  return GAP_KINDS.indexOf('knowledge-gap') !== -1 ? 'knowledge-gap' : (GAP_KINDS[1] || 'knowledge-gap');
}

function norm(raw) {
  var src = (raw && typeof raw === 'object') ? raw : { subject: raw };
  var subject = clip(pick(src, ['subject', 'title', 'topic', 'name']), 200);
  var kind = detectKind(src);
  var reason = clip(pick(src, ['reason', 'description', 'detail', 'message']), 800);
  if (kind === 'library-gap' && reason.indexOf(MISSING_NOTE) === -1) {
    reason = (reason ? reason + ' ' : '') + MISSING_NOTE + '.';
  }
  var id = clip(pick(src, ['id']), 120) || (subject ? ('gap:' + subject) : 'gap:unknown');
  return {
    id: id,
    subject: subject,
    kind: kind,
    reason: reason,
    suggestedTopics: toArray(pick(src, ['suggestedTopics', 'topics', 'related'])).map(label).filter(Boolean),
    books: toArray(src.books).map(label).filter(Boolean),
    papers: toArray(src.papers).map(label).filter(Boolean),
    priority: Number(pick(src, ['priority', 'score'])) || 0,
    refs: toArray(pick(src, ['refs', 'references'])).map(label).filter(Boolean),
    caveat: CAVEATS.gap,
    source: clip(pick(src, ['source', 'origin']), 120)
  };
}

function normRec(raw) {
  var src = (raw && typeof raw === 'object') ? raw : { title: raw };
  return {
    id: clip(pick(src, ['id']), 120),
    title: clip(pick(src, ['title', 'name', 'subject']), 200),
    why: clip(pick(src, ['why', 'reason', 'description', 'rationale']), 800),
    source: clip(pick(src, ['source', 'origin']), 120),
    evidence: toArray(pick(src, ['evidence', 'refs', 'references', 'docs'])).map(label).filter(Boolean),
    score: Number(pick(src, ['score', 'rank', 'priority'])) || 0,
    caveat: CAVEATS.recommendation
  };
}

function collect(result, keys) {
  var out = [];
  if (result === null || result === undefined) return out;
  if (Array.isArray(result)) return result.slice();
  if (typeof result !== 'object') return out;
  var found = false;
  for (var i = 0; i < keys.length; i++) {
    if (Array.isArray(result[keys[i]])) { out = out.concat(result[keys[i]]); found = true; }
  }
  if (!found && Array.isArray(result.items)) out = out.concat(result.items);
  return out;
}

function dedupe(items) {
  var seen = Object.create(null);
  var out = [];
  items.forEach(function (item, i) {
    if (!item || !item.subject) return;
    var key = String(item.subject).toLowerCase() + '|' + item.kind;
    if (seen[key]) return;
    seen[key] = 1;
    if (!item.id || item.id === 'gap:unknown') item.id = 'gap:' + i;
    out.push(item);
  });
  return out;
}

function gather(ctx, params) {
  var raw = [];
  var svc = ctx.services || {};
  var knowledge = collect(
    safeCall(svc.knowledge, 'gaps', params),
    ['subjects', 'foundations', 'thinCoverage', 'adjacent']
  );
  var kintel = collect(
    safeCall(svc.kintel, 'detectGaps', params.target || '', params),
    ['unexplored', 'partial', 'advanced']
  );
  knowledge.forEach(function (x) { raw.push(norm(x)); });
  kintel.forEach(function (x) { raw.push(norm(x)); });
  var stored = collect(safeCall(ctx.store && ctx.store.gaps, 'list', { limit: 200 }), ['items']);
  stored.forEach(function (x) { raw.push(norm(x)); });
  return { raw: raw, storedCount: stored.length };
}

function paramsOf(p) {
  return (p && typeof p === 'object') ? p : {};
}

function parsePaths(result) {
  var paths = [];
  var steps = [];
  var list = collect(result, ['paths', 'steps', 'items']);
  list.forEach(function (entry, pi) {
    var stepList = (entry && Array.isArray(entry.steps)) ? entry.steps
      : ((entry && Array.isArray(entry.path)) ? entry.path : (entry ? [entry] : []));
    var outSteps = [];
    stepList.forEach(function (step, si) {
      var s = (step && typeof step === 'object') ? step : { name: step };
      var state = s.state === 'available' ? 'present' : 'missing-in-library';
      var normalized = Object.assign({}, s, {
        id: clip(pick(s, ['id', 'name', 'topic', 'title']) || ('step:' + pi + ':' + si), 120),
        name: clip(pick(s, ['name', 'topic', 'title', 'label']), 200),
        state: state
      });
      if (state === 'missing-in-library') normalized.note = MISSING_NOTE + '.';
      outSteps.push(normalized);
      steps.push(normalized);
    });
    paths.push(Object.assign({}, entry && typeof entry === 'object' ? entry : {}, {
      id: clip(pick(entry, ['id', 'name', 'topic']) || ('path:' + pi), 120),
      steps: outSteps
    }));
  });
  return { paths: paths, steps: steps };
}

function createGapsEngine(context) {
  var ctx = (context && typeof context === 'object') ? context : {};

  function list(p) {
    try {
      var gathered = gather(ctx, paramsOf(p));
      var items = dedupe(gathered.raw);
      var total = items.length;
      var truncated = total > CAP;
      return ok({
        items: items.slice(0, CAP),
        total: total,
        truncated: truncated,
        caveat: CAVEATS.gap
      });
    } catch (e) {
      return fail('GAPS_LIST_FAILED', (e && e.message) ? e.message : 'Failed to list gaps');
    }
  }

  function refresh(p) {
    try {
      var gathered = gather(ctx, paramsOf(p));
      var candidates = gathered.raw.length;
      var items = dedupe(gathered.raw);
      var truncated = items.length > CAP;
      var bounded = items.slice(0, CAP);
      var removed = gathered.storedCount;
      safeCall(ctx.store && ctx.store.gaps, 'clear', {});
      var saved = 0;
      bounded.forEach(function (item) {
        var r = safeCall(ctx.store && ctx.store.gaps, 'save', item);
        if (r && typeof r === 'object' && r.ok === false) return;
        saved++;
      });
      return ok({
        items: bounded,
        saved: saved,
        removed: removed,
        candidates: candidates,
        rejected: Math.max(0, candidates - saved),
        truncated: truncated,
        caveat: CAVEATS.gap
      });
    } catch (e) {
      return fail('GAPS_REFRESH_FAILED', (e && e.message) ? e.message : 'Failed to refresh gaps');
    }
  }

  function prerequisites(p) {
    try {
      var params = paramsOf(p);
      var topic = params.topic || params.subject || '';
      var svc = ctx.services || {};
      var parsed = parsePaths(safeCall(svc.kintel, 'alternativePaths', topic));
      if (!parsed.paths.length) {
        var alt = safeCall(svc.knowledge, 'pathway', params);
        if (alt && typeof alt.then === 'function') {
          try {
            alt.then(function (v) { return v; }).catch(function () { return null; });
          } catch (_) { /* non-awaited guard */ }
        } else {
          parsed = parsePaths(alt);
        }
      }
      return ok({ paths: parsed.paths, steps: parsed.steps, caveat: CAVEATS.gap });
    } catch (e) {
      return fail('GAPS_PREREQUISITES_FAILED', (e && e.message) ? e.message : 'Failed to load prerequisites');
    }
  }

  function recommendations(p) {
    try {
      var params = paramsOf(p);
      var svc = ctx.services || {};
      var fromIntel = toArray(safeCall(svc.intelligence, 'recommendations', params));
      var fromKintel = toArray(safeCall(svc.kintel, 'recommend', params.topic || params.subject || '', params));
      var items = fromIntel.concat(fromKintel).map(normRec);
      return ok({ items: items, count: items.length, caveat: CAVEATS.recommendation });
    } catch (e) {
      return fail('GAPS_RECOMMENDATIONS_FAILED', (e && e.message) ? e.message : 'Failed to load recommendations');
    }
  }

  return {
    list: list,
    refresh: refresh,
    prerequisites: prerequisites,
    recommendations: recommendations
  };
}

module.exports = { createGapsEngine: createGapsEngine };
