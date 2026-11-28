'use strict';

/* ============================================================================
   Batch 6 — Feature: Privacy, export and deletion.

   This engine is the reader's control surface over everything Batch 6 knows.
   It is deliberately the only place in the batch that may delete data, and it
   is built around five hard rules:

     1. LOCAL-FIRST IS NOT A SETTING THE USER CAN TURN OFF. `localFirst` is
        reported as true and is never persisted as false.
     2. CONSENT IS NEVER FABRICATED. External AI is enabled here only when the
        application's own AI service records an explicit approval made through
        `ai.providers.approve`. No value arriving over IPC can grant consent.
        `ai.publicSettings()` is read synchronously because it is the exact
        persisted source that `approve()` writes; `ai.providers.needsConsent()`
        is asynchronous and can only be reported as available, not awaited
        inside an IPC handler.
     3. EXPORT IS A LOCAL READ. It touches pk_* tables, `graph.nodes()/edges()`
        and the existing store/knowledge exports. It never opens a socket.
     4. DELETION IS BOUNDED AND USER-CONTROLLED. It requires explicit
        confirmation, accepts only an internal whitelist of pk_* tables, and
        can never reach books, notes, annotations, documents, research papers
        or any Batches 1–5 table.
     5. THE AUDIT TRAIL SURVIVES A CLEAR. `pk_audit` is not clearable: a before
        row and an after row are appended around every deletion so the act
        itself cannot be erased by the act.

   Every public method returns `{ ok: true, ... }` or `{ ok: false, code,
   message }`; none throws across IPC (CONTRACT.md §0 rule 8). This engine
   writes only pk_state and pk_audit, both owned by Batch 6.
   ========================================================================== */

function optionalRequire(id) {
  try {
    return require(id);
  } catch (_) {
    return null;
  }
}

const validation = optionalRequire('../validation') || {};

/** All pk_* tables named in CONTRACT.md §2. Nothing outside this list is read
 *  for export or touched for deletion. */
const PK_TABLES = Object.freeze([
  'pk_state', 'pk_ideas', 'pk_idea_links', 'pk_profile', 'pk_signals',
  'pk_timeline_events', 'pk_projects', 'pk_project_refs', 'pk_claims',
  'pk_evidence', 'pk_recall', 'pk_gaps', 'pk_connections',
  'pk_assistant_conversations', 'pk_assistant_messages', 'pk_graph_history',
  'pk_graph_layouts', 'pk_jobs', 'pk_audit'
]);

/** Children before parents, so a linked record is never left dangling. */
const CLEAR_ORDER = Object.freeze([
  'pk_idea_links', 'pk_project_refs', 'pk_evidence',
  'pk_claims', 'pk_ideas', 'pk_projects',
  'pk_assistant_messages', 'pk_assistant_conversations',
  'pk_recall', 'pk_gaps', 'pk_connections',
  'pk_timeline_events', 'pk_signals', 'pk_profile',
  'pk_graph_history', 'pk_graph_layouts', 'pk_jobs',
  'pk_state'
]);

/** Tables this engine is forbidden to delete. Listed explicitly so the ban is
 *  visible in code rather than implied by the absence of a DELETE statement. */
const PROTECTED_TABLES = Object.freeze([
  'books', 'notes', 'annotations', 'bookmarks', 'reading_history',
  'folders', 'tags', 'book_tags', 'research_papers', 'documents'
]);

const SETTINGS_KEY = 'pk.privacy.settings';
const EXCLUSIONS_KEY = 'pk.privacy.exclusions';

/** Keys persisted to pk_state. Consent is intentionally absent: it belongs to
 *  the AI service and is read from there on every call. */
const SETTING_KEYS = Object.freeze([
  'allowExternalAI', 'analyticsEnabled', 'autoSync', 'excludedActivities',
  'allowInference', 'clearOnExit', 'retentionDays'
]);

const MAX_EXCLUSIONS = 200;
const EXPORT_GRAPH_NODES = 40000;
const EXPORT_GRAPH_EDGES = 120000;
const EXPORT_LIBRARY_ROWS = 20000;

/* --------------------------------------------------------------- fallbacks */

const FALLBACK_CAVEAT = 'Your data stays on this machine; reading activity is never used to infer sensitive personal attributes, and you can export or delete it.';

function fallbackOk(data, extra) {
  return Object.assign({}, data && typeof data === 'object' ? data : {}, extra && typeof extra === 'object' ? extra : {}, { ok: true });
}

function fallbackFail(message, code, extra) {
  return Object.assign({}, extra && typeof extra === 'object' ? extra : {}, {
    ok: false,
    code: typeof code === 'string' && code ? code : 'error',
    message: message instanceof Error ? message.message : String(message == null ? 'Request failed' : message)
  });
}

function cleanText(value, cap) {
  const limit = Number.isFinite(cap) && cap > 0 ? Math.floor(cap) : 2000;
  if (value === null || value === undefined) return '';
  return String(value)
    .replace(/[\u0000-\u001f\u007f-\u009f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, limit);
}

function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value) && !(value instanceof Date);
}

function plain(value) {
  if (value === undefined || typeof value === 'function' || typeof value === 'symbol') return null;
  if (value === null || typeof value === 'boolean' || typeof value === 'string') return value;
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? null : value.toISOString();
  if (Array.isArray(value)) return value.map((item) => plain(item));
  if (isRecord(value)) {
    const out = {};
    for (const [key, item] of Object.entries(value)) {
      if (key === '__proto__' || key === 'constructor' || key === 'prototype') continue;
      out[key] = plain(item);
    }
    return out;
  }
  return null;
}

/* ---------------------------------------------------------------- factory -- */

/**
 * @param {object} ctx - { store, contracts, services, library, settings, log, emit }
 * @returns {object} the privacy engine with settings/update/export/clear/audit/
 *          excludeActivity methods, all following the { ok } convention.
 */
function createPrivacyEngine(ctx = {}) {
  const C = ctx.contracts || optionalRequire('../contracts') || {};
  const ok = typeof C.ok === 'function' ? C.ok : fallbackOk;
  const fail = typeof C.fail === 'function' ? C.fail : fallbackFail;
  const sanitize = typeof C.sanitizeText === 'function'
    ? (value, cap) => C.sanitizeText(value, cap)
    : cleanText;
  const bounded = (value, cap) => (typeof C.boundedList === 'function' ? C.boundedList(value, cap) : (Array.isArray(value) ? value.slice(0, cap) : []));
  const privacyCaveat = (C.CAVEATS && C.CAVEATS.privacy) || FALLBACK_CAVEAT;
  const limits = C.LIMITS || {};

  const store = ctx.store || {};
  const library = ctx.library || {};
  const services = ctx.services || {};
  const settingsApi = ctx.settings || {};
  const log = typeof ctx.log === 'function' ? ctx.log : () => {};
  const emit = typeof ctx.emit === 'function' ? ctx.emit : () => {};
  const db = ctx.db || store.db || null;

  /* ------------------------------------------------------------- plumbing */

  function guard(fn) {
    return function guarded(params) {
      try {
        const result = fn(isRecord(params) ? params : {});
        if (result && typeof result === 'object' && typeof result.ok === 'boolean') return plain(result);
        return ok({ data: plain(result) });
      } catch (error) {
        log(`[pk] privacy engine error: ${error && error.message ? error.message : String(error)}`);
        return fail(error && error.message ? error.message : 'The privacy request failed.',
          error && error.code ? String(error.code) : 'privacy-error');
      }
    };
  }

  function attempt(fn) {
    try {
      return typeof fn === 'function' ? fn() : null;
    } catch (error) {
      log(`[pk] privacy dependency error: ${error && error.message ? error.message : String(error)}`);
      return null;
    }
  }

  function broadcast(type, payload) {
    attempt(() => emit(type, plain(payload)));
  }

  function now() {
    return new Date().toISOString();
  }

  function readStored() {
    let raw = null;
    if (store && typeof store.getState === 'function') raw = attempt(() => store.getState(SETTINGS_KEY, null));
    if (raw === null && settingsApi && typeof settingsApi.get === 'function') raw = attempt(() => settingsApi.get(SETTINGS_KEY, null));
    return isRecord(raw) ? raw : {};
  }

  function writeStored(value) {
    const payload = plain(value);
    if (store && typeof store.setState === 'function') {
      const result = attempt(() => store.setState(SETTINGS_KEY, payload));
      if (result && result.ok === false) return result;
      return { ok: true, settings: payload };
    }
    if (settingsApi && typeof settingsApi.set === 'function') {
      attempt(() => settingsApi.set(SETTINGS_KEY, payload));
      return { ok: true, settings: payload };
    }
    return fail('unavailable', 'No local settings store is available.');
  }

  function addAudit(action, detail, ref) {
    if (!store || !store.audit || typeof store.audit.add !== 'function') return null;
    const result = attempt(() => store.audit.add({
      ts: now(),
      actor: 'user',
      action: String(action),
      ref: ref === undefined || ref === null ? 'pk' : String(ref),
      detail: plain(detail || {})
    }));
    return result && result.ok !== false ? result : null;
  }

  function tableCount(table) {
    if (store && typeof store.count === 'function') {
      const value = attempt(() => store.count(table));
      if (Number.isFinite(value) && value >= 0) return Number(value);
    }
    if (db && typeof db.prepare === 'function') {
      try {
        return Number(db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get().n) || 0;
      } catch (_) { /* table not present in this build */ }
    }
    return 0;
  }

  function tableRows(table) {
    let rows = null;
    if (store && typeof store.all === 'function') rows = attempt(() => store.all(table));
    if (!Array.isArray(rows) && db && typeof db.prepare === 'function') {
      rows = attempt(() => db.prepare(`SELECT * FROM ${table} LIMIT ${EXPORT_LIBRARY_ROWS}`).all());
    }
    return Array.isArray(rows) ? rows : [];
  }

  function boundedLimit(requested, fallback) {
    const number = Number(requested);
    const ceiling = Number.isFinite(limits.auditRows) && limits.auditRows > 0 ? limits.auditRows : 20000;
    if (!Number.isFinite(number) || number <= 0) return fallback;
    return Math.max(1, Math.min(ceiling, Math.floor(number)));
  }

  /* --------------------------------------------------------- AI consent -- */

  function isLocalProvider(meta) {
    if (!isRecord(meta)) return false;
    if (meta.local === true) return true;
    if (String(meta.kind || '') === 'ollama' && !meta.baseUrl) return true;
    const url = String(meta.baseUrl || '');
    try {
      const host = new URL(url).hostname;
      return ['localhost', '127.0.0.1', '::1', '[::1]', '0.0.0.0', 'host.docker.internal'].includes(host) || host.endsWith('.local');
    } catch (_) {
      return false;
    }
  }

  /**
   * Read the effective consent state from the AI service. This is a local,
   * synchronous read of the same persisted settings that `approve()` writes.
   * No consent is inferred from reading activity, library contents or IPC.
   */
  function aiConsentState() {
    const ai = services.ai;
    const state = {
      available: false,
      source: 'unavailable',
      approved: false,
      approvedAt: null,
      approvedProviders: [],
      allowExternalKnowledge: false,
      activeProviderId: null,
      needsConsentAvailable: Boolean(ai && ai.providers && typeof ai.providers.needsConsent === 'function')
    };
    if (!ai || typeof ai.publicSettings !== 'function') return state;

    const publicSettings = attempt(() => ai.publicSettings());
    if (!isRecord(publicSettings)) return state;

    state.available = true;
    state.source = 'ai.publicSettings';
    state.allowExternalKnowledge = publicSettings.allowExternalKnowledge === true;
    state.activeProviderId = typeof publicSettings.activeProviderId === 'string' ? publicSettings.activeProviderId : null;

    const providers = isRecord(publicSettings.providers) ? publicSettings.providers : {};
    const consent = isRecord(publicSettings.consent) ? publicSettings.consent : {};
    const approved = [];
    for (const [id, entry] of Object.entries(consent)) {
      const granted = entry === true || (isRecord(entry) && entry.approved === true);
      if (!granted) continue;
      const meta = providers[id];
      // Local providers need no consent and are not "external AI". Approval of
      // a local endpoint must never be presented as permission to share data.
      if (isLocalProvider(meta)) continue;
      approved.push({ id: String(id), approvedAt: isRecord(entry) && typeof entry.approvedAt === 'string' ? entry.approvedAt : null });
    }

    state.approvedProviders = bounded(approved, 100);
    state.approved = state.approvedProviders.length > 0;
    state.approvedAt = state.approvedProviders.length ? state.approvedProviders[0].approvedAt : null;
    return state;
  }

  function effectiveSettings() {
    const stored = readStored();
    const consent = aiConsentState();
    const result = {
      localFirst: true,
      allowExternalAI: false,
      analyticsEnabled: false,
      autoSync: false,
      excludedActivities: [],
      allowInference: false,
      clearOnExit: false,
      retentionDays: null
    };

    for (const key of SETTING_KEYS) {
      if (!Object.prototype.hasOwnProperty.call(stored, key)) continue;
      if (key === 'allowExternalAI') continue; // derived below from real consent
      result[key] = stored[key];
    }

    result.localFirst = true; // invariant, never caller-controlled
    result.excludedActivities = bounded(Array.isArray(result.excludedActivities) ? result.excludedActivities : [], MAX_EXCLUSIONS);
    result.analyticsEnabled = result.analyticsEnabled === true;
    result.autoSync = result.autoSync === true;
    result.allowInference = result.allowInference === true;
    result.clearOnExit = result.clearOnExit === true;
    result.retentionDays = Number.isFinite(result.retentionDays) ? Math.max(0, Math.min(3650, Math.floor(result.retentionDays))) : null;

    // Default denied: consent is necessary, and an explicit stored "false" is
    // respected even when a provider has been approved.
    result.allowExternalAI = consent.approved === true && stored.allowExternalAI !== false;

    return { result, stored, consent };
  }

  /* ------------------------------------------------------------ settings -- */

  const settings = guard(() => {
    const { result, consent } = effectiveSettings();
    return ok({
      settings: result,
      localFirst: true,
      aiConsent: {
        approved: consent.approved,
        approvedAt: consent.approvedAt,
        approvedProviders: consent.approvedProviders,
        allowExternalKnowledge: consent.allowExternalKnowledge,
        activeProviderId: consent.activeProviderId,
        source: consent.source
      },
      caveat: privacyCaveat,
      caveats: { privacy: privacyCaveat }
    });
  });

  /* --------------------------------------------------------------- update -- */

  const update = guard((params) => {
    const validated = validation && typeof validation.validate === 'function'
      ? attempt(() => validation.validate(params, 'privacyUpdate'))
      : null;
    if (validated && validated.ok === false) return fail(validated.message, validated.code);
    const value = validated && validated.ok && isRecord(validated.value) ? validated.value : {};

    const consent = aiConsentState();
    const changed = [];
    const ignored = [];

    const wantsExternal = ['allowExternalAI', 'allowAI', 'allowExternalKnowledge', 'consent']
      .some((key) => Object.prototype.hasOwnProperty.call(params, key) && params[key] === true)
      || Object.prototype.hasOwnProperty.call(value, 'allowAI') && value.allowAI === true;

    if (wantsExternal && consent.approved !== true) {
      return fail('External AI is disabled until you explicitly approve a provider in the app’s AI settings.',
        'consent-required', { aiConsent: { approved: false, approvedProviders: [] }, caveat: privacyCaveat });
    }

    const stored = readStored();
    const next = { ...stored };

    // localFirst is a promise to the reader, not a toggle.
    if (Object.prototype.hasOwnProperty.call(params, 'localFirst') || Object.prototype.hasOwnProperty.call(value, 'localOnly')) {
      const requested = Object.prototype.hasOwnProperty.call(params, 'localFirst') ? params.localFirst : value.localOnly;
      if (requested === false) ignored.push('localFirst');
    }

    if (wantsExternal) {
      next.allowExternalAI = true;
      changed.push('allowExternalAI');
    } else if (Object.prototype.hasOwnProperty.call(params, 'allowExternalAI') && params.allowExternalAI === false
      || Object.prototype.hasOwnProperty.call(value, 'allowAI') && value.allowAI === false) {
      next.allowExternalAI = false;
      changed.push('allowExternalAI');
    }

    const boolKeys = {
      analyticsEnabled: ['analyticsEnabled', 'telemetry'],
      autoSync: ['autoSync'],
      allowInference: ['allowInference', 'allow_inference'],
      clearOnExit: ['clearOnExit', 'clear_on_exit']
    };
    for (const [target, aliases] of Object.entries(boolKeys)) {
      let raw;
      let found = false;
      for (const alias of aliases) {
        if (Object.prototype.hasOwnProperty.call(params, alias)) { raw = params[alias]; found = true; break; }
        if (Object.prototype.hasOwnProperty.call(value, alias)) { raw = value[alias]; found = true; break; }
      }
      if (!found) continue;
      const enabled = raw === true || raw === 1;
      if (next[target] !== enabled) changed.push(target);
      next[target] = enabled;
    }

    if (Object.prototype.hasOwnProperty.call(params, 'retentionDays') || Object.prototype.hasOwnProperty.call(value, 'retentionDays')) {
      const raw = Object.prototype.hasOwnProperty.call(params, 'retentionDays') ? params.retentionDays : value.retentionDays;
      const number = Number(raw);
      if (Number.isFinite(number) && number >= 0) {
        next.retentionDays = Math.min(3650, Math.floor(number));
        changed.push('retentionDays');
      } else {
        ignored.push('retentionDays');
      }
    }

    // Exclusions are coordinated through settings only. This engine never
    // edits pk_signals (the profile engine's table).
    const rawExclusions = Object.prototype.hasOwnProperty.call(params, 'excludedActivities')
      ? params.excludedActivities
      : (Object.prototype.hasOwnProperty.call(value, 'exclusions') ? value.exclusions : null);
    if (Array.isArray(rawExclusions)) {
      const cleaned = bounded(rawExclusions.map((entry) => {
        if (isRecord(entry)) {
          const kind = sanitize(entry.kind, 120);
          const subject = sanitize(entry.subject, 300);
          return { kind: kind || null, subject: subject || null, excludedAt: now() };
        }
        const text = sanitize(entry, 300);
        return text ? { kind: 'signal', subject: text, excludedAt: now() } : null;
      }).filter(Boolean), MAX_EXCLUSIONS);
      next.excludedActivities = cleaned;
      changed.push('excludedActivities');
    }

    const persisted = writeStored(next);
    if (persisted && persisted.ok === false) return persisted;

    addAudit('privacy.settings.updated', { changed, ignored });
    broadcast('pk:privacy:settings-changed', { changed, ignored });

    const effective = effectiveSettings();
    return ok({
      settings: effective.result,
      changed,
      ignored,
      aiConsent: {
        approved: consent.approved,
        approvedProviders: consent.approvedProviders,
        source: consent.source
      },
      caveat: privacyCaveat,
      caveats: { privacy: privacyCaveat }
    });
  });

  /* --------------------------------------------------------------- export -- */

  const exportData = guard((params) => {
    const graphService = services.graph || {};
    const graphNodes = bounded(attempt(() => graphService.nodes && graphService.nodes()) || [], EXPORT_GRAPH_NODES);
    const graphEdges = bounded(attempt(() => graphService.edges && graphService.edges()) || [], EXPORT_GRAPH_EDGES);

    const libraryExport = attempt(() => library.exportAllData && library.exportAllData());
    const libraryData = isRecord(libraryExport) ? libraryExport : {};
    const libraryOut = {};
    for (const [key, value] of Object.entries(libraryData)) {
      libraryOut[key] = Array.isArray(value) ? bounded(value, EXPORT_LIBRARY_ROWS) : plain(value);
    }

    const pk = {};
    const counts = {};
    let truncated = false;
    for (const table of PK_TABLES) {
      const rows = tableRows(table);
      counts[table] = tableCount(table);
      if (counts[table] > rows.length) truncated = true;
      pk[table] = rows;
    }

    const identity = services.knowledge && typeof services.knowledge.identity === 'function'
      ? attempt(() => services.knowledge.identity())
      : null;
    const knowledgeTimeline = services.knowledge && typeof services.knowledge.timeline === 'function'
      ? bounded(attempt(() => services.knowledge.timeline({ limit: 500 })) || [], 500)
      : [];

    const graph = {
      nodes: graphNodes,
      edges: graphEdges,
      source: 'graph.nodes()/graph.edges()',
      caveat: (C.CAVEATS && C.CAVEATS.graph) || null
    };
    const notes = bounded(libraryData.notes || [], EXPORT_LIBRARY_ROWS);

    return ok({
      graph,
      notes,
      ideas: { items: pk.pk_ideas, links: pk.pk_idea_links },
      projects: { items: pk.pk_projects, refs: pk.pk_project_refs },
      evidence: {
        claims: pk.pk_claims,
        passages: pk.pk_evidence,
        connections: pk.pk_connections,
        caveat: (C.CAVEATS && C.CAVEATS.evidence) || null
      },
      timeline: { events: pk.pk_timeline_events, knowledgeTimeline },
      profile: {
        entries: pk.pk_profile,
        signals: pk.pk_signals,
        identity,
        caveat: (C.CAVEATS && C.CAVEATS.profile) || null
      },

      // Everything else the reader created, in its original pk_* shape.
      pk,
      library: libraryOut,
      recall: pk.pk_recall,
      gaps: pk.pk_gaps,
      assistant: { conversations: pk.pk_assistant_conversations, messages: pk.pk_assistant_messages },
      settings: { privacy: readStored(), state: isRecord(store.statePrefix) ? attempt(() => store.statePrefix('pk.')) || {} : {} },
      audit: pk.pk_audit,

      format: 'json',
      generatedAt: now(),
      localOnly: true,
      counts,
      truncated,
      caveat: privacyCaveat,
      caveats: { privacy: privacyCaveat }
    });
  });

  /* ---------------------------------------------------------------- clear -- */

  function deleteRows(table) {
    if (db && typeof db.prepare === 'function') {
      try {
        return Number(db.prepare(`DELETE FROM ${table}`).run().changes) || 0;
      } catch (error) {
        log(`[pk] privacy clear could not delete ${table}: ${error && error.message ? error.message : String(error)}`);
        return 0;
      }
    }
    let removed = 0;
    for (const row of tableRows(table)) {
      const id = row.id !== undefined ? row.id : row.key;
      if (id === undefined) continue;
      const result = attempt(() => store.remove(table, id));
      if (result && result.ok !== false) removed += 1;
    }
    return removed;
  }

  function protectedCounts() {
    const report = {};
    for (const table of PROTECTED_TABLES) {
      if (!db || typeof db.prepare !== 'function') {
        report[table] = { checked: false };
        continue;
      }
      try {
        report[table] = { checked: true, count: Number(db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get().n) || 0 };
      } catch (_) {
        report[table] = { checked: false, reason: 'table-not-present' };
      }
    }
    return report;
  }

  const clear = guard((params) => {
    if (params.confirm !== true && params.confirmClear !== true && params.confirmed !== true) {
      return fail('Clearing personal knowledge requires explicit confirmation.',
        'confirmation-required', { cleared: false, caveat: privacyCaveat });
    }

    const requested = Array.isArray(params.tables) ? params.tables : null;
    const allowed = CLEAR_ORDER.filter((table) => table !== 'pk_audit');
    if (params.keepSettings === true) {
      const index = allowed.indexOf('pk_state');
      if (index >= 0) allowed.splice(index, 1);
    }

    let targets = allowed;
    const ignored = [];
    if (requested) {
      targets = [];
      for (const table of requested.slice(0, PK_TABLES.length)) {
        if (allowed.includes(table) && !targets.includes(table)) targets.push(table);
        else ignored.push(String(table));
      }
    }

    const before = {};
    for (const table of PK_TABLES) before[table] = tableCount(table);

    const beforeAudit = addAudit('privacy.clear.before', { tables: targets, counts: before });

    const removed = {};
    let removedTotal = 0;
    for (const table of CLEAR_ORDER) {
      if (!targets.includes(table)) continue;
      const count = deleteRows(table);
      removed[table] = count;
      removedTotal += count;
    }

    const after = {};
    for (const table of PK_TABLES) after[table] = tableCount(table);

    const afterAudit = addAudit('privacy.clear.after', { tables: targets, removed, removedTotal, counts: after });
    broadcast('pk:privacy:cleared', { tables: targets, removed, removedTotal });

    return ok({
      cleared: true,
      removed,
      removedTotal,
      tables: targets,
      ignored,
      retained: after,
      before,
      protected: protectedCounts(),
      audit: {
        before: beforeAudit ? (beforeAudit.audit || beforeAudit) : null,
        after: afterAudit ? (afterAudit.audit || afterAudit) : null
      },
      note: 'pk_audit is retained so the deletion itself stays auditable; books, notes, annotations, documents and research papers are never deleted by this method.',
      caveat: privacyCaveat,
      caveats: { privacy: privacyCaveat }
    });
  });

  /* ---------------------------------------------------------------- audit -- */

  const audit = guard((params) => {
    const limit = boundedLimit(params.limit, Number.isFinite(limits.listItems) ? limits.listItems : 200);
    if (!store || !store.audit || typeof store.audit.list !== 'function') {
      return ok({ actions: [], count: 0, truncated: false, caveat: privacyCaveat });
    }
    let rows = attempt(() => store.audit.list({ limit, order: 'ts DESC' }));
    if (!Array.isArray(rows)) rows = [];
    if (typeof params.action === 'string' && params.action) {
      const needle = params.action.toLowerCase();
      rows = rows.filter((row) => String(row.action || '').toLowerCase().includes(needle));
    }
    if (typeof params.actor === 'string' && params.actor) {
      const needle = params.actor.toLowerCase();
      rows = rows.filter((row) => String(row.actor || '').toLowerCase().includes(needle));
    }
    const total = rows.length;
    rows = bounded(rows, limit);
    return ok({
      actions: rows,
      count: rows.length,
      total,
      truncated: total > rows.length,
      caveat: privacyCaveat
    });
  });

  /* ------------------------------------------------------- excludeActivity -- */

  const excludeActivity = guard((params) => {
    const kind = sanitize(params.kind, 120);
    const subject = sanitize(params.subject, 300);
    if (!kind && !subject) {
      return fail('Provide a signal kind or subject to exclude from future profile and recall computation.', 'invalid-input');
    }

    const stored = readStored();
    const current = Array.isArray(stored.excludedActivities) ? stored.excludedActivities : [];
    const entry = { kind: kind || null, subject: subject || null, excludedAt: now() };
    const withoutDuplicate = current.filter((item) => {
      if (!isRecord(item)) return true;
      return !(String(item.kind || '') === String(entry.kind || '') && String(item.subject || '') === String(entry.subject || ''));
    }).map((item) => (isRecord(item) ? {
      kind: item.kind === undefined ? null : item.kind,
      subject: item.subject === undefined ? null : item.subject,
      excludedAt: item.excludedAt === undefined ? null : item.excludedAt
    } : { kind: null, subject: sanitize(item, 300), excludedAt: null }));

    const next = bounded([...withoutDuplicate, entry], MAX_EXCLUSIONS);
    stored.excludedActivities = next;

    const persisted = writeStored(stored);
    if (persisted && persisted.ok === false) return persisted;
    attempt(() => {
      if (store && typeof store.setState === 'function') store.setState(EXCLUSIONS_KEY, next);
    });

    addAudit('privacy.exclude', { entry });
    broadcast('pk:privacy:exclusions-changed', { excludedActivities: next });

    const effective = effectiveSettings();
    return ok({
      excludedActivities: effective.result.excludedActivities,
      entry,
      settings: effective.result,
      note: 'Recorded in local settings only; no profile, recall or signal table was edited.',
      caveat: privacyCaveat,
      caveats: { privacy: privacyCaveat }
    });
  });

  return {
    settings,
    update,
    export: exportData,
    clear,
    audit,
    excludeActivity
  };
}

module.exports = { createPrivacyEngine };
