'use strict';

var contracts = {};
try {
  contracts = require('../contracts') || {};
} catch (_) {
  contracts = {};
}

var CAVEATS = Object.assign({}, contracts.CAVEATS || {});
if (!CAVEATS.recall) {
  CAVEATS.recall = 'These reminders are ranked from library activity as suggestions, not as a measure of what you should already know, and you can dismiss or snooze any item.';
}

var LIMITS = Object.assign(
  { recallItems: 5000, listItems: 200, recommendations: 40 },
  contracts.LIMITS || {}
);

var DEFAULTS = Object.assign(
  { recallLimit: 10, recallFrequency: 'weekly' },
  contracts.DEFAULTS || {}
);

var FREQUENCY_MS = {
  off: Infinity,
  'on-demand': Infinity,
  daily: 864e5,
  weekly: 6048e5,
  monthly: 26298e5
};

var RELEVANCE = 'Ranked from recorded library activity; a bounded 0-1 score, not a measure of what you should know.';

function pkId(k, s) {
  return 'pk:' + k + ':' + require('node:crypto').createHash('sha256').update(String(s)).digest('hex').slice(0, 12);
}

function ok(extra) {
  return Object.assign({ ok: true }, extra || {});
}

function fail(code, message) {
  return { ok: false, code: code || 'ERROR', message: message || String(code || 'error') };
}

function msg(e) {
  return e && e.message ? String(e.message) : String(e);
}

function clamp01(n) {
  var x = Number(n);
  if (!Number.isFinite(x)) return 0;
  if (x < 0) return 0;
  if (x > 1) return 1;
  return x;
}

function boundedList(v, max) {
  var limit = Number(max);
  if (!Number.isFinite(limit)) limit = LIMITS.recallItems;
  if (!Array.isArray(v)) return [];
  return v.slice(0, Math.max(0, Math.floor(limit)));
}

function safeCall(o, m) {
  var args = Array.prototype.slice.call(arguments, 2);
  if (!o || typeof o[m] !== 'function') return { ok: false, code: 'NO_METHOD', message: 'No method ' + String(m) };
  try {
    return { ok: true, value: o[m].apply(o, args) };
  } catch (e) {
    return { ok: false, code: 'CALL_FAILED', message: msg(e) };
  }
}

function val(r, def) {
  return r && r.ok && r.value !== undefined ? r.value : def;
}

function asParams(p) {
  if (!p || typeof p !== 'object' || Array.isArray(p)) return {};
  return p;
}

function boundedInt(v, def, lo, hi) {
  var n = Number(v);
  if (!Number.isFinite(n)) n = Number(def);
  if (!Number.isFinite(n)) n = lo != null ? lo : 0;
  n = Math.floor(n);
  if (lo != null && n < lo) n = lo;
  if (hi != null && n > hi) n = hi;
  return n;
}

function parseDuration(v, def) {
  if (typeof v === 'number' && Number.isFinite(v)) return v;
  if (typeof v === 'string') {
    var m = /^\s*(\d+(?:\.\d+)?)\s*(ms|s|m|h|d|w)\s*$/i.exec(v);
    if (m) {
      var n = Number(m[1]);
      var mult = { ms: 1, s: 1000, m: 60000, h: 3600000, d: 86400000, w: 604800000 }[m[2].toLowerCase()];
      return n * (mult || 0);
    }
    var plain = Number(v);
    if (Number.isFinite(plain)) return plain;
  }
  return Number.isFinite(Number(def)) ? Number(def) : 0;
}

function freqInterval(f) {
  var key = String(f == null ? DEFAULTS.recallFrequency : f).toLowerCase();
  if (Object.prototype.hasOwnProperty.call(FREQUENCY_MS, key)) return FREQUENCY_MS[key];
  var fb = String(DEFAULTS.recallFrequency).toLowerCase();
  return Object.prototype.hasOwnProperty.call(FREQUENCY_MS, fb) ? FREQUENCY_MS[fb] : FREQUENCY_MS.weekly;
}

function recallApi(ctx) {
  var store = ctx && ctx.store;
  var api = store && store.recall;
  return api && typeof api === 'object' ? api : {};
}

function svc(ctx, name) {
  var s = ctx && ctx.services;
  return s && typeof s === 'object' ? s[name] : null;
}

function isObj(x) {
  return !!x && typeof x === 'object' && !Array.isArray(x);
}

function readRows(ctx) {
  var r = safeCall(recallApi(ctx), 'list');
  if (!r.ok) return [];
  return boundedList(r.value, LIMITS.recallItems).filter(isObj);
}

function normRow(x) {
  if (!isObj(x)) return null;
  return {
    id: x.id != null ? String(x.id) : '',
    ref: x.ref != null ? String(x.ref) : (x.reference != null ? String(x.reference) : ''),
    ref_kind: x.ref_kind != null ? String(x.ref_kind) : (x.refKind != null ? String(x.refKind) : ''),
    state: x.state != null ? String(x.state) : '',
    shown_count: Number.isFinite(Number(x.shown_count)) ? Number(x.shown_count) : 0,
    snoozed_until: x.snoozed_until != null ? x.snoozed_until : (x.snoozedUntil != null ? x.snoozedUntil : null),
    updated_at: x.updated_at != null ? x.updated_at : (x.updatedAt != null ? x.updatedAt : null),
    raw: x
  };
}

var SETTING_KEYS = ['frequency', 'maxShown', 'snoozeDays', 'limit', 'enabled'];

function pickSettings(src) {
  var out = {};
  if (!isObj(src)) return out;
  SETTING_KEYS.forEach(function (k) {
    if (src[k] !== undefined) out[k] = src[k];
  });
  return out;
}

function readSettings(ctx) {
  var base = {
    frequency: DEFAULTS.recallFrequency,
    maxShown: 5,
    snoozeDays: 7,
    limit: DEFAULTS.recallLimit,
    enabled: true
  };
  if (ctx && isObj(ctx.settings)) Object.assign(base, pickSettings(ctx.settings));
  var r = safeCall(recallApi(ctx), 'settings');
  if (r.ok && isObj(r.value)) Object.assign(base, pickSettings(r.value));
  return base;
}

function slugOf(x) {
  if (x == null) return '';
  if (typeof x === 'string') return x.trim();
  if (isObj(x)) {
    var keys = ['slug', 'concept', 'subject', 'name', 'title', 'id', 'key', 'term'];
    for (var i = 0; i < keys.length; i++) {
      if (x[keys[i]] != null && String(x[keys[i]]).trim()) return String(x[keys[i]]).trim();
    }
  }
  return '';
}

function countOf(x) {
  if (x == null) return 0;
  if (typeof x === 'number') return Number.isFinite(x) ? x : 0;
  if (isObj(x)) {
    var keys = ['count', 'n', 'frequency', 'documents', 'docs', 'occurrences', 'weight', 'score'];
    for (var i = 0; i < keys.length; i++) {
      var n = Number(x[keys[i]]);
      if (Number.isFinite(n)) return n;
    }
  }
  return 0;
}

function titleOf(x, fallback) {
  if (isObj(x)) {
    var keys = ['title', 'label', 'name', 'concept', 'subject'];
    for (var i = 0; i < keys.length; i++) {
      if (x[keys[i]] != null && String(x[keys[i]]).trim()) return String(x[keys[i]]);
    }
  }
  return slugOf(x) || fallback || '';
}

function pushCandidate(out, spec) {
  var ref = spec.ref != null ? String(spec.ref) : '';
  if (!ref.trim()) return;
  var refKind = spec.refKind || 'concept';
  out.push({
    id: pkId('recall', ref + '|' + refKind),
    ref: ref,
    refKind: refKind,
    title: spec.title || ref,
    reason: spec.reason || '',
    score: clamp01(spec.score),
    relevanceExplanation: RELEVANCE,
    source: spec.source || 'unknown',
    caveat: CAVEATS.recall
  });
}

function readNotes(ctx) {
  var db = ctx && ctx.db;
  if (!isObj(db)) return [];
  var sql = 'SELECT id,book_id,page,substr(content,1,80) text,created_at FROM notes ORDER BY created_at DESC LIMIT 40';
  try {
    if (typeof db.prepare === 'function') {
      var stmt = db.prepare(sql);
      if (stmt && typeof stmt.all === 'function') {
        var a = stmt.all();
        if (Array.isArray(a)) return boundedList(a, 40);
      }
    }
  } catch (_) {}
  try {
    if (typeof db.query === 'function') {
      var q = db.query(sql);
      if (q && typeof q.all === 'function') {
        var b = q.all();
        if (Array.isArray(b)) return boundedList(b, 40);
      }
    }
  } catch (_) {}
  try {
    if (typeof db.all === 'function') {
      var c = db.all(sql);
      if (Array.isArray(c)) return boundedList(c, 40);
    }
  } catch (_) {}
  return [];
}

function collectCandidates(ctx, p) {
  var params = asParams(p);
  var out = [];

  var snap = val(safeCall(svc(ctx, 'intelligence'), 'snapshot'), null);
  if (isObj(snap)) {
    var interests = isObj(snap.interests) ? snap.interests : {};

    boundedList(interests.frequentConcepts, LIMITS.recommendations).forEach(function (item) {
      var slug = slugOf(item);
      if (!slug) return;
      var label = titleOf(item, slug);
      var n = countOf(item);
      pushCandidate(out, {
        ref: 'concept:' + slug,
        refKind: 'concept',
        title: label,
        reason: 'You encountered ' + label + ' across ' + n + ' documents in your library, but have not revisited it recently.',
        score: clamp01(0.25 + n / 20),
        source: 'intelligence.snapshot.interests'
      });
    });

    boundedList(interests.declining, LIMITS.recommendations).forEach(function (item) {
      var slug = slugOf(item);
      if (!slug) return;
      var label = titleOf(item, slug);
      var n = countOf(item);
      pushCandidate(out, {
        ref: 'subject:' + slug,
        refKind: 'subject',
        title: label,
        reason: 'You previously encountered ' + label + (n > 0 ? ' across ' + n + ' documents' : '') + ' in your library, but have not revisited it recently.',
        score: clamp01(0.2 + n / 25),
        source: 'intelligence.snapshot.interests'
      });
    });

    boundedList(snap.recommendations, LIMITS.recommendations).forEach(function (rec) {
      if (!isObj(rec)) return;
      var evidence = Array.isArray(rec.evidence) ? rec.evidence : [];
      var ev0 = isObj(evidence[0]) ? evidence[0] : {};
      var bookIds = Array.isArray(ev0.bookIds) ? ev0.bookIds : (Array.isArray(ev0.book_ids) ? ev0.book_ids : []);
      if (!bookIds.length) return;
      var id = bookIds[0];
      if (id == null || String(id) === '') return;
      pushCandidate(out, {
        ref: 'book:' + String(id),
        refKind: 'book',
        title: titleOf(rec, 'Recommended book'),
        reason: rec.why != null && String(rec.why).trim() ? String(rec.why) : 'A book drawn from your recorded library activity that you have not revisited recently.',
        score: clamp01(rec.score != null ? rec.score : (ev0.score != null ? ev0.score : 0.6)),
        source: 'intelligence.snapshot.recommendations'
      });
    });
  }

  var tl = val(safeCall(svc(ctx, 'knowledge'), 'timeline'), null);
  var series = [];
  if (Array.isArray(tl)) {
    series = tl;
  } else if (isObj(tl)) {
    if (Array.isArray(tl.series)) series = tl.series;
    else if (Array.isArray(tl.subjects)) series = tl.subjects;
    else if (isObj(tl.series)) {
      series = Object.keys(tl.series).map(function (k) {
        var v = tl.series[k];
        return isObj(v) ? Object.assign({ subject: k }, v) : { subject: k, count: v };
      });
    }
  }
  boundedList(series, LIMITS.recommendations).forEach(function (s) {
    var slug = slugOf(s);
    if (!slug) return;
    var label = titleOf(s, slug);
    var n = countOf(s);
    pushCandidate(out, {
      ref: 'subject:' + slug,
      refKind: 'subject',
      title: label,
      reason: label + ' appeared in your reading earlier and not since' + (n > 0 ? ' (' + n + ' recorded occurrences)' : '') + '.',
      score: clamp01(0.3 + n / 30),
      source: 'knowledge.timeline'
    });
  });

  readNotes(ctx).forEach(function (note) {
    if (!isObj(note)) return;
    var id = note.id;
    if (id == null || String(id) === '') return;
    var page = note.page != null ? String(note.page) : '?';
    var text = note.text != null ? String(note.text) : (note.content != null ? String(note.content) : 'a note');
    pushCandidate(out, {
      ref: 'note:' + String(id),
      refKind: 'note',
      title: text.slice(0, 80),
      reason: 'You wrote a note on page ' + page + ' and have not revisited it.',
      score: 0.5,
      source: 'db.notes'
    });
  });

  var context = params.context != null ? String(params.context) : '';
  if (context) {
    out.forEach(function (c) {
      if (c.ref === context) c.score = clamp01(c.score + 0.25);
    });
  }

  return boundedList(out, LIMITS.recallItems);
}

function isBlocked(row, cfg, now) {
  if (!row) return false;
  if (row.state === 'dismissed') return true;
  if (row.snoozed_until && Date.parse(row.snoozed_until) > now) return true;
  if (row.state === 'saved') return false;
  var cap = boundedInt(cfg.maxShown, 5, 0, 100000);
  return row.shown_count >= cap;
}

function toItem(c, row) {
  var item = {
    id: c.id,
    ref: c.ref,
    refKind: c.refKind,
    title: c.title,
    reason: c.reason,
    score: c.score,
    relevanceExplanation: c.relevanceExplanation,
    source: c.source,
    caveat: c.caveat
  };
  if (row && row.id) item.id = row.id;
  return item;
}

function emptySkipped() {
  return { dismissed: 0, snoozed: 0, cap: 0, frequency: 0, duplicate: 0 };
}

function emitSuggestion(ctx, items) {
  try {
    var payload = { type: 'recall:suggested', items: items };
    if (ctx && typeof ctx.emit === 'function') ctx.emit('pk:event', payload);
    else if (ctx && ctx.emit && typeof ctx.emit.emit === 'function') ctx.emit.emit('pk:event', payload);
  } catch (_) {}
}

function resolveId(ctx, p) {
  if (p.id != null && String(p.id).trim()) return String(p.id);
  var ref = p.ref != null ? String(p.ref) : '';
  if (!ref) return '';
  var rows = readRows(ctx).map(normRow).filter(Boolean);
  for (var i = 0; i < rows.length; i++) {
    if (rows[i].ref === ref && rows[i].id) return rows[i].id;
  }
  return '';
}

function listImpl(ctx, p) {
  var params = asParams(p);
  var cfg = readSettings(ctx);
  var rows = readRows(ctx).map(normRow).filter(Boolean);
  var byRef = new Map();
  rows.forEach(function (r) {
    if (r.ref) byRef.set(r.ref, r);
  });
  var now = Date.now();
  var seen = new Set();
  var items = [];

  collectCandidates(ctx, params).forEach(function (c) {
    if (seen.has(c.ref)) return;
    seen.add(c.ref);
    if (isBlocked(byRef.get(c.ref), cfg, now)) return;
    items.push(toItem(c, byRef.get(c.ref)));
  });

  rows.forEach(function (r) {
    if (r.state !== 'saved' || !r.ref || seen.has(r.ref)) return;
    seen.add(r.ref);
    items.push({
      id: r.id || pkId('recall', r.ref + '|' + (r.ref_kind || 'concept')),
      ref: r.ref,
      refKind: r.ref_kind || 'concept',
      title: r.raw && r.raw.title ? String(r.raw.title) : r.ref,
      reason: r.raw && r.raw.reason ? String(r.raw.reason) : 'Pinned by you',
      score: clamp01(r.raw && r.raw.score != null ? r.raw.score : 0.8),
      relevanceExplanation: RELEVANCE,
      source: 'store.recall',
      caveat: CAVEATS.recall
    });
  });

  items.sort(function (a, b) {
    return b.score - a.score || String(a.id).localeCompare(String(b.id));
  });
  var cap = boundedInt(params.limit || 10, 10, 1, LIMITS.listItems);
  var finalItems = boundedList(items, Math.min(cap, LIMITS.listItems));
  return ok({
    items: finalItems,
    count: finalItems.length,
    truncated: items.length > Math.min(cap, LIMITS.listItems),
    caveat: CAVEATS.recall
  });
}

function evaluateImpl(ctx, p) {
  var params = asParams(p);
  var cfg = readSettings(ctx);
  var skipped = emptySkipped();
  if (cfg.enabled === false) {
    return ok({ items: [], saved: 0, savedItems: [], skipped: skipped, caveat: CAVEATS.recall });
  }

  var rows = readRows(ctx).map(normRow).filter(Boolean);
  var byRef = new Map();
  rows.forEach(function (r) {
    if (r.ref) byRef.set(r.ref, r);
  });
  var now = Date.now();
  var seen = new Set();
  var items = [];
  var savedItems = [];
  var cap = boundedInt(cfg.maxShown, 5, 0, 100000);
  var interval = freqInterval(cfg.frequency);

  collectCandidates(ctx, params).forEach(function (c) {
    if (seen.has(c.ref)) {
      skipped.duplicate += 1;
      return;
    }
    seen.add(c.ref);
    var row = byRef.get(c.ref);
    if (row) {
      if (row.state === 'dismissed') {
        skipped.dismissed += 1;
        return;
      }
      if (row.snoozed_until && Date.parse(row.snoozed_until) > now) {
        skipped.snoozed += 1;
        return;
      }
      if (row.shown_count >= cap && row.state !== 'saved') {
        skipped.cap += 1;
        return;
      }
      if (interval !== Infinity && row.updated_at) {
        var t = Date.parse(row.updated_at);
        if (Number.isFinite(t) && now - t < interval) {
          skipped.frequency += 1;
          return;
        }
      }
    }

    var payload = {
      id: row && row.id ? row.id : c.id,
      ref: c.ref,
      ref_kind: c.refKind,
      reason: c.reason,
      score: c.score,
      state: 'suggested',
      shown_count: 1
    };
    var sr = safeCall(recallApi(ctx), 'save', payload);
    if (!sr.ok) return;
    items.push(toItem(c, row));
    savedItems.push(payload);
  });

  emitSuggestion(ctx, items);
  return ok({
    items: items,
    saved: savedItems.length,
    savedItems: savedItems,
    skipped: skipped,
    caveat: CAVEATS.recall
  });
}

function dismissImpl(ctx, p) {
  var params = asParams(p);
  var api = recallApi(ctx);
  var id = resolveId(ctx, params);
  var created = false;
  if (!id) {
    var ref = params.ref != null ? String(params.ref) : '';
    if (!ref) return fail('NO_TARGET', 'Provide an id or ref to dismiss.');
    var refKind = params.refKind || params.ref_kind || 'concept';
    id = pkId('recall', ref + '|' + refKind);
    var sr = safeCall(api, 'save', {
      id: id,
      ref: ref,
      ref_kind: refKind,
      reason: params.reason || 'Dismissed by you',
      score: clamp01(params.score || 0),
      state: 'dismissed',
      shown_count: 1
    });
    if (!sr.ok) return fail('SAVE_FAILED', sr.message);
    created = true;
  }
  var dr = safeCall(api, 'decide', id, 'dismissed');
  if (!dr.ok && !created) return fail('DECIDE_FAILED', dr.message);
  return ok({ id: id, state: 'dismissed', caveat: CAVEATS.recall });
}

function snoozeImpl(ctx, p) {
  var params = asParams(p);
  var api = recallApi(ctx);
  var id = resolveId(ctx, params);
  var snoozedUntil = params.snoozedUntil || params.snoozed_until ||
    new Date(Date.now() + parseDuration(params.duration || '7d', 6048e5)).toISOString();
  var created = false;
  if (!id) {
    var ref = params.ref != null ? String(params.ref) : '';
    if (!ref) return fail('NO_TARGET', 'Provide an id or ref to snooze.');
    var refKind = params.refKind || params.ref_kind || 'concept';
    id = pkId('recall', ref + '|' + refKind);
    var sr = safeCall(api, 'save', {
      id: id,
      ref: ref,
      ref_kind: refKind,
      reason: params.reason || 'Snoozed by you',
      score: clamp01(params.score || 0),
      state: 'snoozed',
      snoozed_until: snoozedUntil,
      shown_count: 1
    });
    if (!sr.ok) return fail('SAVE_FAILED', sr.message);
    created = true;
  }
  var dr = safeCall(api, 'decide', id, 'snoozed', { snoozedUntil: snoozedUntil });
  if (!dr.ok && !created) return fail('DECIDE_FAILED', dr.message);
  return ok({ id: id, snoozedUntil: snoozedUntil, caveat: CAVEATS.recall });
}

function saveImpl(ctx, p) {
  var params = asParams(p);
  var api = recallApi(ctx);
  var id = params.id != null && String(params.id).trim() ? String(params.id) : '';
  var rows = readRows(ctx).map(normRow).filter(Boolean);
  if (id && rows.some(function (r) { return r.id === id; })) {
    var dr = safeCall(api, 'decide', id, 'saved');
    if (!dr.ok) return fail('DECIDE_FAILED', dr.message);
    return ok({ id: id, state: 'saved', caveat: CAVEATS.recall });
  }
  var ref = params.ref != null ? String(params.ref) : '';
  var refKind = params.refKind || params.ref_kind || 'concept';
  if (!id) id = pkId('recall', ref + '|' + refKind);
  var payload = {
    id: id,
    ref: ref,
    ref_kind: refKind,
    reason: params.reason || 'Pinned by you',
    score: clamp01(params.score || 0.8),
    state: 'saved'
  };
  var sr = safeCall(api, 'save', payload);
  if (!sr.ok) return fail('SAVE_FAILED', sr.message);
  return ok({ id: id, state: 'saved', caveat: CAVEATS.recall });
}

function settingsImpl(ctx, p) {
  var params = asParams(p);
  var api = recallApi(ctx);
  var rawPatch = params.patch !== undefined ? params.patch : params;
  var patch = pickSettings(rawPatch);
  var hasPatch = params.patch !== undefined ? isObj(params.patch) : Object.keys(patch).length > 0;
  if (hasPatch) {
    var sr = safeCall(api, 'settings', patch);
    if (!sr.ok) return fail('SETTINGS_FAILED', sr.message);
  }
  var current = Object.assign(readSettings(ctx), patch);
  return ok({ settings: current, caveat: CAVEATS.recall });
}

function createRecallEngine(ctx) {
  var c = isObj(ctx) ? ctx : {};
  function guard(name, fn) {
    return function (p) {
      try {
        return fn(c, p);
      } catch (e) {
        return fail(name.toUpperCase() + '_FAILED', msg(e));
      }
    };
  }
  return {
    list: guard('list', listImpl),
    evaluate: guard('evaluate', evaluateImpl),
    dismiss: guard('dismiss', dismissImpl),
    snooze: guard('snooze', snoozeImpl),
    save: guard('save', saveImpl),
    settings: guard('settings', settingsImpl)
  };
}

module.exports = { createRecallEngine: createRecallEngine };
