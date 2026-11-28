'use strict';

var CONTRACTS = (function () {
  try {
    var c = require('../contracts');
    return c && typeof c === 'object' ? c : {};
  } catch (e) {
    return {};
  }
})();

var DEFAULT_CAVEAT = 'This profile describes reading activity on this machine, not your expertise or any personal attribute, and you can correct or clear any entry.';

var CAVEATS = (function () {
  var src = CONTRACTS.CAVEATS && typeof CONTRACTS.CAVEATS === 'object' ? CONTRACTS.CAVEATS : {};
  var out = {};
  Object.keys(src).forEach(function (k) { out[k] = src[k]; });
  out.profile = src.profile || DEFAULT_CAVEAT;
  return out;
})();

var EDITABLE = { mainInterests: 1, emergingInterests: 1, disciplines: 1, depth: 1, relatedDisciplines: 1, progress: 1, themes: 1 };
var SENSITIVE = /age|gender|religion|health|politic|sexual|ethnic|race|iq/i;

function ok(data) {
  var r;
  if (typeof CONTRACTS.ok === 'function') {
    try { r = CONTRACTS.ok(data); } catch (e) { r = undefined; }
  }
  if (!r || typeof r !== 'object' || r.ok !== true) {
    r = { ok: true };
    Object.keys(data || {}).forEach(function (k) { r[k] = data[k]; });
  }
  return r;
}

function fail(message, code) {
  var r;
  if (typeof CONTRACTS.fail === 'function') {
    try { r = CONTRACTS.fail(message, code); } catch (e) { r = undefined; }
  }
  if (!r || typeof r !== 'object' || r.ok !== false) {
    r = { ok: false, code: code || 'error', message: message || 'Error' };
  }
  if (r.code === undefined || r.code === null) r.code = code || 'error';
  if (r.message === undefined || r.message === null) r.message = message || 'Error';
  return r;
}

function safeCall(obj, m) {
  try {
    if (!obj || (typeof obj !== 'object' && typeof obj !== 'function')) return undefined;
    var fn = obj[m];
    if (typeof fn !== 'function') return undefined;
    var args = Array.prototype.slice.call(arguments, 2);
    return fn.apply(obj, args);
  } catch (e) {
    return undefined;
  }
}

function arr(v) {
  if (Array.isArray(v)) return v.filter(function (x) { return x !== null && x !== undefined; });
  if (v === null || v === undefined) return [];
  if (typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean') return [v];
  return [];
}

function slug(x) {
  return String(x === null || x === undefined ? '' : x)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

function uniq(v) {
  var out = [];
  var seen = Object.create(null);
  arr(v).forEach(function (x) {
    var s = String(x).trim();
    if (!s) return;
    var k = s.toLowerCase();
    if (seen[k]) return;
    seen[k] = true;
    out.push(s);
  });
  return out;
}

function names(v) {
  return arr(v).map(function (x) {
    if (typeof x === 'string' || typeof x === 'number') return String(x);
    if (x && typeof x === 'object') {
      var y = x.subject || x.name || x.label || x.topic || x.title || x.concept || x.value;
      if (typeof y === 'string' || typeof y === 'number') return String(y);
    }
    return null;
  }).filter(function (x) { return x !== null; });
}

function pick(source, keys) {
  var candidates = [];
  var v = source;
  for (var i = 0; i < 5 && v !== null && v !== undefined; i++) {
    candidates.push(v);
    if (typeof v !== 'object') break;
    if (v.value !== undefined && v.value !== null) v = v.value;
    else if (v.data !== undefined && v.data !== null) v = v.data;
    else if (v.ok === true && v.profile !== undefined && v.profile !== null) v = v.profile;
    else break;
  }
  for (var c = 0; c < candidates.length; c++) {
    var item = candidates[c];
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
    for (var j = 0; j < keys.length; j++) {
      var k = keys[j];
      if (item[k] !== undefined && item[k] !== null) return item[k];
    }
  }
  return undefined;
}

function unwrapValue(r) {
  var v = r;
  for (var i = 0; i < 5 && v && typeof v === 'object' && !Array.isArray(v); i++) {
    if (v.value !== undefined && v.value !== null) v = v.value;
    else if (v.data !== undefined && v.data !== null) v = v.data;
    else if (v.ok === true && v.events !== undefined) v = v.events;
    else break;
  }
  return v;
}

function dayKey(v) {
  if (v === null || v === undefined) return '';
  var s = String(v);
  var m = s.match(/^(\d{4}-\d{2}-\d{2})/);
  if (m) return m[1];
  var d = new Date(s);
  if (!isNaN(d.getTime())) return d.toISOString().slice(0, 10);
  return '';
}

function emptyProfile() {
  return {
    mainInterests: [],
    emergingInterests: [],
    disciplines: [],
    depth: {},
    relatedDisciplines: [],
    progress: {},
    unexplored: [],
    themes: [],
    explanations: {},
    lastUpdated: null
  };
}

function createProfileEngine(ctx) {
  var C = ctx && typeof ctx === 'object' ? ctx : {};

  function services() { return C.services && typeof C.services === 'object' ? C.services : {}; }
  function store() { return C.store && typeof C.store === 'object' ? C.store : {}; }
  function pstore() { var p = store().profile; return p && typeof p === 'object' ? p : {}; }
  function settings() { return C.settings && typeof C.settings === 'object' ? C.settings : {}; }
  function nowIso() { return new Date().toISOString(); }

  function log(level, message, meta) {
    try {
      var l = C.log;
      if (typeof l === 'function') l(level, message, meta);
      else if (l && typeof l[level] === 'function') l[level](message, meta);
    } catch (e) { /* logging is optional */ }
  }

  function excludedList() {
    var p = pstore();
    var v = safeCall(p, 'excluded') || p.excluded || settings().excludedTopics;
    return uniq(names(v));
  }

  function permitted(subject) {
    var s = String(subject === null || subject === undefined ? '' : subject).trim();
    if (!s || SENSITIVE.test(s)) return false;
    var ex = excludedList();
    for (var i = 0; i < ex.length; i++) {
      if (ex[i].toLowerCase() === s.toLowerCase()) return false;
    }
    return true;
  }

  function cleanNames(v) {
    return uniq(names(v)).filter(permitted);
  }

  function cleanMap(v) {
    var out = {};
    if (!v || typeof v !== 'object' || Array.isArray(v)) return out;
    Object.keys(v).forEach(function (k) {
      if (permitted(k)) out[k] = v[k];
    });
    return out;
  }

  function listEntries() {
    var r = safeCall(pstore(), 'list', { limit: 200 });
    if (Array.isArray(r)) return r;
    if (r && typeof r === 'object') {
      var found = pick(r, ['entries', 'items', 'list', 'values']);
      if (Array.isArray(found)) return found;
    }
    return [];
  }

  function mergeEdits(profile) {
    var entries;
    try { entries = listEntries(); } catch (e) { entries = []; }
    for (var i = 0; i < entries.length; i++) {
      var e = entries[i];
      if (!e || typeof e !== 'object') continue;
      var raw = String(e.key === null || e.key === undefined ? '' : e.key);
      var k = raw.indexOf('edit:') === 0 ? raw.slice(5) : raw;
      if (!EDITABLE[k]) continue;
      if (!e.explicitly_edited && e.origin !== 'user') continue;
      if (e.value === undefined) continue;
      var v = e.value;
      if (v && typeof v === 'object' && !Array.isArray(v) && Object.prototype.hasOwnProperty.call(v, 'value')) v = v.value;
      profile[k] = v;
    }
    if (profile.lastUpdated === null || profile.lastUpdated === undefined) profile.lastUpdated = nowIso();
    return profile;
  }

  function get() {
    try {
      var identRaw = safeCall(services().knowledge, 'identity');
      var topicRaw = safeCall(services().intelligence, 'topics');
      var profile = emptyProfile();

      profile.mainInterests = cleanNames(pick(identRaw, ['subjects', 'mainInterests', 'primary']));
      profile.emergingInterests = cleanNames(pick(identRaw, ['emerging', 'emergingInterests']));
      profile.disciplines = cleanNames(pick(identRaw, ['disciplines']));
      profile.relatedDisciplines = cleanNames(pick(identRaw, ['connectedConcepts', 'interdisciplinary', 'relatedDisciplines']));
      profile.depth = cleanMap(pick(identRaw, ['readingDepth', 'depth']));
      profile.progress = cleanMap(pick(identRaw, ['progress']));
      profile.unexplored = cleanNames(pick(identRaw, ['unexplored']));
      profile.themes = cleanNames(pick(identRaw, ['themes']));
      profile.explanations = cleanMap(pick(identRaw, ['explanations']));
      profile.lastUpdated = pick(identRaw, ['lastUpdated', 'updated_at', 'observed_at']) || null;

      var topicNames = cleanNames(pick(topicRaw, ['topics', 'subjects', 'primary', 'interests', 'items']));
      if (topicNames.length) profile.mainInterests = uniq(profile.mainInterests.concat(topicNames));
      var topicEmerging = cleanNames(pick(topicRaw, ['emerging', 'emergingInterests']));
      if (topicEmerging.length) profile.emergingInterests = uniq(profile.emergingInterests.concat(topicEmerging));
      var topicDisciplines = cleanNames(pick(topicRaw, ['disciplines']));
      if (topicDisciplines.length) profile.disciplines = uniq(profile.disciplines.concat(topicDisciplines));
      var topicThemes = cleanNames(pick(topicRaw, ['themes']));
      if (topicThemes.length) profile.themes = uniq(profile.themes.concat(topicThemes));

      profile.lastUpdated = pick(topicRaw, ['lastUpdated', 'updated_at']) || profile.lastUpdated || nowIso();
      mergeEdits(profile);
      return ok({ profile: profile, caveat: CAVEATS.profile, editable: true });
    } catch (e) {
      log('error', 'profile.get failed', e && e.message);
      return fail('Unable to build reading profile', 'profile-get-failed');
    }
  }

  function signalEntries(v, kind, weight, source, fallbackDay) {
    return arr(v).map(function (item) {
      var subject;
      var w = weight;
      var observed;
      if (typeof item === 'string' || typeof item === 'number') {
        subject = String(item);
        observed = fallbackDay || nowIso();
      } else if (item && typeof item === 'object') {
        var raw = item.subject || item.name || item.label || item.topic || item.title || item.concept || item.value;
        if (typeof raw !== 'string' && typeof raw !== 'number') return null;
        subject = String(raw);
        if (typeof item.weight === 'number') w = item.weight;
        observed = item.observed_at || item.date || item.day || item.timestamp || fallbackDay || nowIso();
      } else {
        return null;
      }
      return { kind: kind, subject: subject, weight: w, source: source, observed_at: observed };
    }).filter(function (s) { return s !== null && permitted(s.subject); });
  }

  function refresh() {
    try {
      var snapRaw = safeCall(services().intelligence, 'snapshot');
      var interests = pick(snapRaw, ['interests']) || {};
      if (!interests || typeof interests !== 'object' || Array.isArray(interests)) interests = {};
      var snapDay = pick(snapRaw, ['observed_at', 'date', 'day']) || nowIso();
      var signals = [];

      signals = signals.concat(signalEntries(pick(interests, ['primary', 'mainInterests', 'subjects']), 'interest', 1, 'intelligence.snapshot', snapDay));
      signals = signals.concat(signalEntries(pick(interests, ['disciplines']), 'discipline', 0.8, 'intelligence.snapshot', snapDay));
      signals = signals.concat(signalEntries(pick(interests, ['frequentConcepts', 'concepts']), 'concept', 0.6, 'intelligence.snapshot', snapDay));
      signals = signals.concat(signalEntries(pick(interests, ['emerging', 'emergingInterests']), 'emerging', 0.5, 'intelligence.snapshot', snapDay));
      signals = signals.concat(signalEntries(pick(interests, ['declining', 'decliningInterests']), 'declining', 0.4, 'intelligence.snapshot', snapDay));

      var timelineRaw = safeCall(services().knowledge, 'timeline');
      var tv = unwrapValue(timelineRaw);
      var entries = [];
      if (Array.isArray(tv)) entries = tv;
      else if (tv && typeof tv === 'object') entries = arr(pick(tv, ['events', 'entries', 'items', 'days', 'timeline'])).filter(function (e) { return e && typeof e === 'object'; });

      for (var i = 0; i < entries.length; i++) {
        var e = entries[i];
        var day = pick(e, ['day', 'date', 'observed_at', 'timestamp']) || snapDay;
        var subjects = pick(e, ['subjects', 'interests', 'concepts', 'topics', 'subject', 'title']);
        signals = signals.concat(signalEntries(subjects, 'activity', 0.3, 'knowledge.timeline', day));
      }

      for (var j = 0; j < signals.length; j++) {
        safeCall(pstore(), 'addSignal', signals[j]);
      }

      var bySubject = Object.create(null);
      var allDays = Object.create(null);
      var dayCount = 0;
      signals.forEach(function (s) {
        var key = s.subject;
        if (!bySubject[key]) bySubject[key] = { weight: 0, count: 0, days: Object.create(null), dayCount: 0 };
        var rec = bySubject[key];
        rec.weight += typeof s.weight === 'number' ? s.weight : 0;
        rec.count += 1;
        var dk = dayKey(s.observed_at);
        if (dk) {
          if (!rec.days[dk]) { rec.days[dk] = true; rec.dayCount += 1; }
          if (!allDays[dk]) { allDays[dk] = true; dayCount += 1; }
        }
      });

      var subjects = Object.keys(bySubject);
      var ranked = subjects.slice().sort(function (a, b) { return bySubject[b].weight - bySubject[a].weight; });
      var promote = subjects.length >= 3 && dayCount >= 2;
      var main = promote ? ranked.filter(permitted) : [];
      var emerging = promote
        ? uniq(signals.filter(function (s) { return s.kind === 'emerging'; }).map(function (s) { return s.subject; })).filter(function (s) { return main.indexOf(s) < 0; })
        : ranked.filter(permitted);

      var profile = emptyProfile();
      profile.mainInterests = main;
      profile.emergingInterests = emerging;
      profile.disciplines = uniq(signals.filter(function (s) { return s.kind === 'discipline'; }).map(function (s) { return s.subject; }));
      profile.relatedDisciplines = uniq(signals.filter(function (s) { return s.kind === 'concept'; }).map(function (s) { return s.subject; }));
      main.forEach(function (s) { profile.depth[s] = bySubject[s].weight; });
      profile.lastUpdated = nowIso();

      main.forEach(function (s) {
        var rec = bySubject[s];
        safeCall(pstore(), 'set', {
          key: 'main:' + slug(s),
          value: s,
          rationale: 'derived from ' + rec.count + ' signal(s) across ' + rec.dayCount + ' day(s)',
          origin: 'derived'
        });
      });

      mergeEdits(profile);
      return ok({ profile: profile, caveat: CAVEATS.profile, signalCount: signals.length });
    } catch (e) {
      log('error', 'profile.refresh failed', e && e.message);
      return fail('Unable to refresh reading profile', 'profile-refresh-failed');
    }
  }

  function edit(p) {
    try {
      if (!p || typeof p !== 'object' || Array.isArray(p)) return fail('Profile edit must be an object', 'invalid-input');
      var keys = Object.keys(p);
      for (var i = 0; i < keys.length; i++) {
        if (SENSITIVE.test(keys[i])) return fail('Sensitive attributes are not inferred or stored', 'sensitive-field');
      }
      var allowed = keys.filter(function (k) { return !!EDITABLE[k]; });
      if (!allowed.length) return fail('No editable profile fields supplied', 'no-editable-fields');
      for (var j = 0; j < allowed.length; j++) {
        var k = allowed[j];
        safeCall(pstore(), 'set', {
          key: 'edit:' + k,
          value: p[k],
          rationale: 'user edit',
          origin: 'user',
          explicitly_edited: 1
        });
      }
      var result = get();
      var profile = result && result.profile ? result.profile : emptyProfile();
      return ok({ updated: allowed, profile: profile, caveat: CAVEATS.profile, editable: true });
    } catch (e) {
      log('error', 'profile.edit failed', e && e.message);
      return fail('Unable to save profile edits', 'profile-edit-failed');
    }
  }

  function exclude(p) {
    try {
      var subject = p && typeof p === 'object' ? (p.subject || p.key) : p;
      if (subject === undefined || subject === null || String(subject).trim() === '') {
        return fail('A subject is required to exclude', 'invalid-input');
      }
      subject = String(subject);
      safeCall(pstore(), 'setExcluded', subject, true);
      return ok({ subject: subject, caveat: CAVEATS.profile });
    } catch (e) {
      log('error', 'profile.exclude failed', e && e.message);
      return fail('Unable to exclude subject', 'profile-exclude-failed');
    }
  }

  function signals() {
    try {
      var r = safeCall(pstore(), 'signals', { limit: 200 });
      var list = [];
      if (Array.isArray(r)) list = r;
      else if (r && typeof r === 'object') list = arr(pick(r, ['signals', 'entries', 'items', 'values', 'value']));
      return ok({ signals: list, excluded: excludedList(), caveat: CAVEATS.profile });
    } catch (e) {
      return ok({ signals: [], excluded: [], caveat: CAVEATS.profile });
    }
  }

  return { get: get, refresh: refresh, edit: edit, exclude: exclude, signals: signals };
}

module.exports = { createProfileEngine: createProfileEngine };
