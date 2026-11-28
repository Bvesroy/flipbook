/* ============================================================================
   Research Lab: persistence.

   A thin, synchronous CRUD layer over the additive `lab_*` tables. It owns no
   network access, no model calls and no retrieval logic; callers hand it plain
   objects and get plain objects back. JSON columns are serialised here so a
   renderer can never smuggle an object into SQLite.

   Every method degrades safely when a row is missing: `get*` returns null and
   `update*` returns the existing row unchanged rather than throwing. This is
   what lets a long-running session survive an application restart.
   ========================================================================== */

const { ensureSchema } = require('./schema');
const { nowIso, safeJson, toJson, id: makeId } = require('./contracts');

function createLabStore({ db, now = Date.now, log = () => {} } = {}) {
  if (!db) throw new TypeError('Research Lab store needs a database handle');
  ensureSchema(db);

  const stamp = () => nowIso(now);

  /* ------------------------------- sessions ------------------------------ */

  function createSession(input = {}) {
    const row = {
      id: String(input.id || makeId('session')),
      question: String(input.question || '').trim(),
      mode: String(input.mode || 'detailed'),
      status: String(input.status || 'queued'),
      stage: String(input.stage || 'objective'),
      progress: Number(input.progress) || 0,
      project_id: input.projectId || input.project_id || null,
      payload_json: toJson(input.payload || {}),
      error_json: null,
      created_at: stamp(),
      updated_at: stamp()
    };
    db.prepare(`INSERT INTO lab_sessions
      (id, question, mode, status, stage, progress, project_id, payload_json, created_at, updated_at)
      VALUES (@id, @question, @mode, @status, @stage, @progress, @project_id, @payload_json, @created_at, @updated_at)`)
      .run(row);
    return getSession(row.id);
  }

  function hydrateSession(row) {
    if (!row) return null;
    return {
      id: row.id,
      question: row.question,
      mode: row.mode,
      status: row.status,
      stage: row.stage,
      progress: row.progress,
      projectId: row.project_id || null,
      payload: safeJson(row.payload_json, {}),
      error: safeJson(row.error_json, null),
      createdAt: row.created_at,
      updatedAt: row.updated_at
    };
  }

  function getSession(sessionId) {
    return hydrateSession(db.prepare('SELECT * FROM lab_sessions WHERE id = ?').get(String(sessionId)));
  }

  function listSessions(options = {}) {
    const limit = Math.max(1, Math.min(500, Number(options.limit) || 50));
    const projectId = options.projectId || options.project_id;
    const rows = projectId
      ? db.prepare('SELECT * FROM lab_sessions WHERE project_id = ? ORDER BY updated_at DESC LIMIT ?').all(String(projectId), limit)
      : db.prepare('SELECT * FROM lab_sessions ORDER BY updated_at DESC LIMIT ?').all(limit);
    return rows.map(hydrateSession);
  }

  function updateSession(sessionId, patch = {}) {
    const current = db.prepare('SELECT * FROM lab_sessions WHERE id = ?').get(String(sessionId));
    if (!current) return null;
    const next = {
      id: current.id,
      question: patch.question == null ? current.question : String(patch.question),
      mode: patch.mode == null ? current.mode : String(patch.mode),
      status: patch.status == null ? current.status : String(patch.status),
      stage: patch.stage == null ? current.stage : String(patch.stage),
      progress: patch.progress == null ? current.progress : Number(patch.progress) || 0,
      project_id: patch.projectId === undefined ? current.project_id : (patch.projectId || null),
      payload_json: patch.payload === undefined ? current.payload_json : toJson(patch.payload),
      error_json: patch.error === undefined ? current.error_json : toJson(patch.error),
      updated_at: stamp()
    };
    db.prepare(`UPDATE lab_sessions SET question=@question, mode=@mode, status=@status,
      stage=@stage, progress=@progress, project_id=@project_id, payload_json=@payload_json,
      error_json=@error_json, updated_at=@updated_at WHERE id=@id`).run(next);
    return getSession(current.id);
  }

  function deleteSession(sessionId) {
    const result = db.prepare('DELETE FROM lab_sessions WHERE id = ?').run(String(sessionId));
    return { deleted: result.changes > 0 };
  }

  /* -------------------------------- agents ------------------------------- */

  function hydrateAgent(row) {
    if (!row) return null;
    return {
      id: row.id,
      sessionId: row.session_id,
      role: row.role,
      label: row.label,
      status: row.status,
      task: safeJson(row.task_json, {}),
      findings: safeJson(row.findings_json, {}),
      evidence: safeJson(row.evidence_json, []),
      progress: row.progress,
      error: safeJson(row.error_json, null),
      createdAt: row.created_at,
      updatedAt: row.updated_at
    };
  }

  function upsertAgent(input = {}) {
    const row = {
      id: String(input.id || makeId('agent')),
      session_id: String(input.sessionId || ''),
      role: String(input.role || 'general'),
      label: String(input.label || input.role || 'Agent'),
      status: String(input.status || 'queued'),
      task_json: toJson(input.task || {}),
      findings_json: toJson(input.findings || {}),
      evidence_json: toJson(input.evidence || []),
      progress: Number(input.progress) || 0,
      error_json: input.error == null ? null : toJson(input.error),
      created_at: stamp(),
      updated_at: stamp()
    };
    db.prepare(`INSERT INTO lab_agents
      (id, session_id, role, label, status, task_json, findings_json, evidence_json, progress, error_json, created_at, updated_at)
      VALUES (@id, @session_id, @role, @label, @status, @task_json, @findings_json, @evidence_json, @progress, @error_json, @created_at, @updated_at)
      ON CONFLICT(id) DO UPDATE SET
        status=excluded.status, task_json=excluded.task_json, findings_json=excluded.findings_json,
        evidence_json=excluded.evidence_json, progress=excluded.progress,
        error_json=excluded.error_json, updated_at=excluded.updated_at`).run(row);
    return hydrateAgent(db.prepare('SELECT * FROM lab_agents WHERE id = ?').get(row.id));
  }

  function getAgent(agentId) {
    return hydrateAgent(db.prepare('SELECT * FROM lab_agents WHERE id = ?').get(String(agentId)));
  }

  function listAgents(sessionId) {
    return db.prepare('SELECT * FROM lab_agents WHERE session_id = ? ORDER BY created_at ASC')
      .all(String(sessionId)).map(hydrateAgent);
  }

  /* -------------------------------- evidence ----------------------------- */

  function hydrateEvidence(row) {
    if (!row) return null;
    return {
      id: row.id,
      key: row.key,
      sessionId: row.session_id || null,
      agentId: row.agent_id || null,
      kind: row.kind,
      sourceType: row.source_type,
      sourceId: row.source_id || null,
      documentId: row.document_id || null,
      title: row.title || '',
      authors: row.authors || '',
      year: row.year || null,
      url: row.url || null,
      doi: row.doi || null,
      identifier: row.identifier || null,
      location: safeJson(row.location_json, null),
      quote: row.quote || null,
      abstract: row.abstract || null,
      analysis: row.analysis || null,
      metadata: safeJson(row.metadata_json, {}),
      score: row.score,
      confidence: row.confidence,
      createdAt: row.created_at
    };
  }

  function addEvidence(input = {}) {
    const row = {
      id: String(input.id || makeId('evidence')),
      key: String(input.key || makeId('e', input.sourceId || input.quote || input.title || '')),
      session_id: input.sessionId || null,
      agent_id: input.agentId || null,
      kind: String(input.kind || 'passage'),
      source_type: String(input.sourceType || 'library'),
      source_id: input.sourceId || null,
      document_id: input.documentId || null,
      title: String(input.title || ''),
      authors: String(input.authors || ''),
      year: input.year == null ? null : String(input.year),
      url: input.url || null,
      doi: input.doi || null,
      identifier: input.identifier || null,
      location_json: toJson(input.location || null),
      quote: input.quote || null,
      abstract: input.abstract || null,
      analysis: input.analysis || null,
      metadata_json: toJson(input.metadata || {}),
      score: Number(input.score) || 0,
      confidence: Number(input.confidence) || 0,
      created_at: stamp()
    };
    try {
      db.prepare(`INSERT INTO lab_evidence
        (id, key, session_id, agent_id, kind, source_type, source_id, document_id, title, authors,
         year, url, doi, identifier, location_json, quote, abstract, analysis, metadata_json,
         score, confidence, created_at)
        VALUES (@id, @key, @session_id, @agent_id, @kind, @source_type, @source_id, @document_id,
         @title, @authors, @year, @url, @doi, @identifier, @location_json, @quote, @abstract,
         @analysis, @metadata_json, @score, @confidence, @created_at)`).run(row);
      return hydrateEvidence(db.prepare('SELECT * FROM lab_evidence WHERE id = ?').get(row.id));
    } catch (err) {
      // A duplicate (session_id, key) is the normal case when two agents find
      // the same passage. Return the surviving row instead of failing the agent.
      if (row.session_id && /UNIQUE/.test(String(err && err.message))) {
        const existing = db.prepare('SELECT * FROM lab_evidence WHERE session_id = ? AND key = ?')
          .get(row.session_id, row.key);
        if (existing) return hydrateEvidence(existing);
      }
      throw err;
    }
  }

  function listEvidence(sessionId, options = {}) {
    const limit = Math.max(1, Math.min(1000, Number(options.limit) || 400));
    const agentId = options.agentId || options.agent_id;
    if (agentId) {
      return db.prepare('SELECT * FROM lab_evidence WHERE agent_id = ? ORDER BY score DESC LIMIT ?')
        .all(String(agentId), limit).map(hydrateEvidence);
    }
    if (sessionId) {
      return db.prepare('SELECT * FROM lab_evidence WHERE session_id = ? ORDER BY score DESC LIMIT ?')
        .all(String(sessionId), limit).map(hydrateEvidence);
    }
    return db.prepare('SELECT * FROM lab_evidence ORDER BY score DESC LIMIT ?').all(limit).map(hydrateEvidence);
  }

  function deleteEvidence(sessionId) {
    const result = sessionId
      ? db.prepare('DELETE FROM lab_evidence WHERE session_id = ?').run(String(sessionId))
      : db.prepare('DELETE FROM lab_evidence').run();
    return { deleted: result.changes };
  }

  /* ------------------------------ projects -------------------------------- */

  function hydrateProject(row) {
    if (!row) return null;
    return {
      id: row.id, title: row.title, description: row.description,
      tags: safeJson(row.tags_json, []), createdAt: row.created_at, updatedAt: row.updated_at
    };
  }

  function createProject(input = {}) {
    const row = {
      id: String(input.id || makeId('project')),
      title: String(input.title || 'Untitled project'),
      description: String(input.description || ''),
      tags_json: toJson(input.tags || []),
      created_at: stamp(), updated_at: stamp()
    };
    db.prepare(`INSERT INTO lab_projects (id, title, description, tags_json, created_at, updated_at)
      VALUES (@id, @title, @description, @tags_json, @created_at, @updated_at)`).run(row);
    return hydrateProject(row);
  }

  function listProjects() {
    return db.prepare('SELECT * FROM lab_projects ORDER BY updated_at DESC').all().map(hydrateProject);
  }

  function getProject(projectId) {
    return hydrateProject(db.prepare('SELECT * FROM lab_projects WHERE id = ?').get(String(projectId)));
  }

  function deleteProject(projectId) {
    const result = db.prepare('DELETE FROM lab_projects WHERE id = ?').run(String(projectId));
    return { deleted: result.changes > 0 };
  }

  /* --------------------------------- notes -------------------------------- */

  function hydrateNote(row) {
    if (!row) return null;
    return {
      id: row.id, projectId: row.project_id || null, type: row.type,
      title: row.title, content: row.content, format: row.format,
      tags: safeJson(row.tags_json, []), links: safeJson(row.links_json, []),
      version: row.version, createdAt: row.created_at, updatedAt: row.updated_at
    };
  }

  function saveVersion(entityType, entityId, version, content, payload) {
    try {
      db.prepare(`INSERT INTO lab_versions (entity_type, entity_id, version, content, payload_json, created_at)
        VALUES (?, ?, ?, ?, ?, ?)`).run(String(entityType), String(entityId), Number(version) || 1,
        String(content || ''), toJson(payload || null), stamp());
    } catch (err) {
      log(`version write failed: ${err && err.message}`);
    }
  }

  function createNote(input = {}) {
    const row = {
      id: String(input.id || makeId('note')),
      project_id: input.projectId || null,
      type: String(input.type || 'note'),
      title: String(input.title || ''),
      content: String(input.content || ''),
      format: String(input.format || 'markdown'),
      tags_json: toJson(input.tags || []),
      links_json: toJson(input.links || []),
      version: 1, created_at: stamp(), updated_at: stamp()
    };
    db.prepare(`INSERT INTO lab_notes
      (id, project_id, type, title, content, format, tags_json, links_json, version, created_at, updated_at)
      VALUES (@id, @project_id, @type, @title, @content, @format, @tags_json, @links_json, @version, @created_at, @updated_at)`)
      .run(row);
    saveVersion('note', row.id, 1, row.content, { title: row.title });
    return hydrateNote(row);
  }

  function updateNote(noteId, patch = {}) {
    const current = db.prepare('SELECT * FROM lab_notes WHERE id = ?').get(String(noteId));
    if (!current) return null;
    const next = {
      id: current.id,
      project_id: patch.projectId === undefined ? current.project_id : (patch.projectId || null),
      type: patch.type == null ? current.type : String(patch.type),
      title: patch.title == null ? current.title : String(patch.title),
      content: patch.content == null ? current.content : String(patch.content),
      format: patch.format == null ? current.format : String(patch.format),
      tags_json: patch.tags === undefined ? current.tags_json : toJson(patch.tags),
      links_json: patch.links === undefined ? current.links_json : toJson(patch.links),
      version: current.version + 1,
      updated_at: stamp()
    };
    db.prepare(`UPDATE lab_notes SET project_id=@project_id, type=@type, title=@title, content=@content,
      format=@format, tags_json=@tags_json, links_json=@links_json, version=@version,
      updated_at=@updated_at WHERE id=@id`).run(next);
    saveVersion('note', next.id, next.version, next.content, { title: next.title });
    return hydrateNote(db.prepare('SELECT * FROM lab_notes WHERE id = ?').get(next.id));
  }

  function listNotes(options = {}) {
    const limit = Math.max(1, Math.min(1000, Number(options.limit) || 300));
    const projectId = options.projectId || options.project_id;
    const rows = projectId
      ? db.prepare('SELECT * FROM lab_notes WHERE project_id = ? ORDER BY updated_at DESC LIMIT ?').all(String(projectId), limit)
      : db.prepare('SELECT * FROM lab_notes ORDER BY updated_at DESC LIMIT ?').all(limit);
    return rows.map(hydrateNote);
  }

  function getNote(noteId) {
    return hydrateNote(db.prepare('SELECT * FROM lab_notes WHERE id = ?').get(String(noteId)));
  }

  function deleteNote(noteId) {
    const result = db.prepare('DELETE FROM lab_notes WHERE id = ?').run(String(noteId));
    return { deleted: result.changes > 0 };
  }

  /* -------------------------------- reports ------------------------------- */

  function hydrateReport(row) {
    if (!row) return null;
    return {
      id: row.id, projectId: row.project_id || null, sessionId: row.session_id || null,
      title: row.title, format: row.format, content: row.content,
      payload: safeJson(row.payload_json, {}), createdAt: row.created_at, updatedAt: row.updated_at
    };
  }

  function createReport(input = {}) {
    const row = {
      id: String(input.id || makeId('report')),
      project_id: input.projectId || null,
      session_id: input.sessionId || null,
      title: String(input.title || 'Untitled report'),
      format: String(input.format || 'markdown'),
      content: String(input.content || ''),
      payload_json: toJson(input.payload || {}),
      created_at: stamp(), updated_at: stamp()
    };
    db.prepare(`INSERT INTO lab_reports
      (id, project_id, session_id, title, format, content, payload_json, created_at, updated_at)
      VALUES (@id, @project_id, @session_id, @title, @format, @content, @payload_json, @created_at, @updated_at)`)
      .run(row);
    saveVersion('report', row.id, 1, row.content, row.payload_json && safeJson(row.payload_json, {}));
    return hydrateReport(db.prepare('SELECT * FROM lab_reports WHERE id = ?').get(row.id));
  }

  function updateReport(reportId, patch = {}) {
    const current = db.prepare('SELECT * FROM lab_reports WHERE id = ?').get(String(reportId));
    if (!current) return null;
    const next = {
      id: current.id,
      project_id: patch.projectId === undefined ? current.project_id : (patch.projectId || null),
      session_id: patch.sessionId === undefined ? current.session_id : (patch.sessionId || null),
      title: patch.title == null ? current.title : String(patch.title),
      format: patch.format == null ? current.format : String(patch.format),
      content: patch.content == null ? current.content : String(patch.content),
      payload_json: patch.payload === undefined ? current.payload_json : toJson(patch.payload),
      updated_at: stamp()
    };
    db.prepare(`UPDATE lab_reports SET project_id=@project_id, session_id=@session_id, title=@title,
      format=@format, content=@content, payload_json=@payload_json, updated_at=@updated_at WHERE id=@id`)
      .run(next);
    const versionRow = db.prepare('SELECT COALESCE(MAX(version), 0) AS v FROM lab_versions WHERE entity_type = ? AND entity_id = ?')
      .get('report', next.id);
    saveVersion('report', next.id, (versionRow && versionRow.v ? versionRow.v : 0) + 1, next.content, safeJson(next.payload_json, {}));
    return hydrateReport(db.prepare('SELECT * FROM lab_reports WHERE id = ?').get(next.id));
  }

  function listReports(options = {}) {
    const limit = Math.max(1, Math.min(500, Number(options.limit) || 100));
    const projectId = options.projectId || options.project_id;
    const rows = projectId
      ? db.prepare('SELECT * FROM lab_reports WHERE project_id = ? ORDER BY updated_at DESC LIMIT ?').all(String(projectId), limit)
      : db.prepare('SELECT * FROM lab_reports ORDER BY updated_at DESC LIMIT ?').all(limit);
    return rows.map(hydrateReport);
  }

  function getReport(reportId) {
    return hydrateReport(db.prepare('SELECT * FROM lab_reports WHERE id = ?').get(String(reportId)));
  }

  function deleteReport(reportId) {
    const result = db.prepare('DELETE FROM lab_reports WHERE id = ?').run(String(reportId));
    return { deleted: result.changes > 0 };
  }

  function listVersions(entityType, entityId) {
    return db.prepare(`SELECT * FROM lab_versions WHERE entity_type = ? AND entity_id = ? ORDER BY version DESC`)
      .all(String(entityType), String(entityId))
      .map((row) => ({
        id: row.id, version: row.version, content: row.content,
        payload: safeJson(row.payload_json, null), createdAt: row.created_at
      }));
  }

  /* --------------------------- citation cache ----------------------------- */

  function getCitation(sourceKey, identifier) {
    const row = db.prepare('SELECT * FROM lab_citations WHERE source_key = ? AND identifier = ?')
      .get(String(sourceKey), String(identifier));
    return row ? { ...safeJson(row.payload_json, {}), fetchedAt: row.fetched_at } : null;
  }

  function setCitation(sourceKey, identifier, payload) {
    db.prepare(`INSERT INTO lab_citations (id, source_key, identifier, payload_json, fetched_at)
      VALUES (?, ?, ?, ?, ?)
      ON CONFLICT(source_key, identifier) DO UPDATE SET payload_json = excluded.payload_json, fetched_at = excluded.fetched_at`)
      .run(makeId('cite'), String(sourceKey), String(identifier), toJson(payload), stamp());
    return getCitation(sourceKey, identifier);
  }

  /* -------------------------------- events -------------------------------- */

  function appendEvent(sessionId, type, payload = {}) {
    const result = db.prepare(`INSERT INTO lab_events (session_id, type, payload_json, created_at)
      VALUES (?, ?, ?, ?)`).run(sessionId || null, String(type), toJson(payload), stamp());
    return { id: Number(result.lastInsertRowid), sessionId, type, payload, createdAt: stamp() };
  }

  function listEvents(sessionId, options = {}) {
    const limit = Math.max(1, Math.min(2000, Number(options.limit) || 500));
    return db.prepare(`SELECT * FROM lab_events WHERE session_id = ? ORDER BY id DESC LIMIT ?`)
      .all(String(sessionId), limit).map((row) => ({
        id: row.id, sessionId: row.session_id, type: row.type,
        payload: safeJson(row.payload_json, {}), createdAt: row.created_at
      }));
  }

  function stats() {
    const count = (table) => {
      try { return db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get().n; } catch (_) { return 0; }
    };
    return {
      sessions: count('lab_sessions'), agents: count('lab_agents'),
      evidence: count('lab_evidence'), notes: count('lab_notes'),
      projects: count('lab_projects'), reports: count('lab_reports'),
      citations: count('lab_citations'), events: count('lab_events')
    };
  }

  return {
    db, ensureSchema: () => ensureSchema(db),
    createSession, getSession, listSessions, updateSession, deleteSession,
    upsertAgent, getAgent, listAgents,
    addEvidence, listEvidence, deleteEvidence,
    createProject, listProjects, getProject, deleteProject,
    createNote, updateNote, listNotes, getNote, deleteNote,
    createReport, updateReport, listReports, getReport, deleteReport,
    listVersions, getCitation, setCitation, appendEvent, listEvents, stats
  };
}

module.exports = { createLabStore };
