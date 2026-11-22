/* ============================================================================
   Research Librarian: the background pipeline.

   One pass over one document, plus the queue that decides when a pass runs.

   The ordering is a small dependency graph, not a straight line:

       extract ──┬── classify ──┬── quality ──┬── relationships ──┬── recommendations
                 └── metadata ──┘             └── duplicates ─────┘

   Classification and metadata are independent and run together; quality needs
   both; relationships need the classification and the library; recommendations
   need relationships and the interest profile. Nothing in the pass depends on a
   document being open, and nothing blocks opening it: the renderer reads the
   last persisted row and repaints when `librarian:book` arrives.

   Failure is per document and per stage. A failed relationship pass does not
   discard a good classification; a failed classification still leaves the
   deterministic analysis, which is a usable row. The only failure that marks a
   document `failed` is one that produced no analysis at all.
   ========================================================================== */

const { DOC_STATUS, ERROR, PROMPT_VERSION, LibrarianError } = require('./contracts');
const { analyzeLocally } = require('./heuristic');
const { findDuplicates } = require('./dedupe');

function embeddingText(doc) {
  const parts = [
    doc.metadata && doc.metadata.title,
    doc.primarySubject,
    doc.summary,
    doc.abstract,
    ...(doc.keywords || []),
    ...(doc.concepts || []).map((concept) => concept.term)
  ];
  return parts.filter(Boolean).join('\n').slice(0, 6000);
}

function withTimeout(promise, ms, message) {
  let timer = null;
  return Promise.race([
    promise,
    new Promise((resolve, reject) => {
      timer = setTimeout(() => reject(new LibrarianError(message, { code: ERROR.EXTRACT })), Math.max(1000, Number(ms) || 30000));
    })
  ]).finally(() => clearTimeout(timer));
}

function createPipeline({
  db,
  repo,
  getSettings,
  gateway,
  agents,
  extractor,
  emit = () => {},
  logger = () => {},
  now = () => Date.now(),
  apply = null
} = {}) {
  const queue = [];
  const queued = new Set();
  const inFlight = new Map();
  let stopped = false;
  let pumping = false;
  let lastInterestAt = 0;
  let lastInterestObservation = null;

  function settings() {
    return getSettings();
  }

  function enqueue(bookId, { reason = 'manual', priority = false } = {}) {
    const id = Number(bookId);
    if (!Number.isFinite(id)) return { queued: false, reason: 'invalid' };
    if (inFlight.has(id) || queued.has(id)) return { queued: false, reason: 'already-queued' };
    if (!settings().enabled) return { queued: false, reason: 'disabled' };
    if (priority) queue.unshift({ bookId: id, reason });
    else queue.push({ bookId: id, reason });
    queued.add(id);
    void pump();
    return { queued: true, reason, position: queue.length };
  }

  async function scan({ reason = 'scan', limit = null, manual = false } = {}) {
    const cfg = settings();
    if (!cfg.enabled) return { enqueued: 0, reason: 'disabled' };
    if (!manual && !cfg.autoProcess) return { enqueued: 0, reason: 'auto-process-disabled' };
    const rows = repo.booksNeedingWork({ limit: limit || cfg.batchSize });
    const runId = rows.length ? repo.startRun(`scan:${reason}`) : null;
    let enqueued = 0;
    try {
      for (const row of rows) {
        if (enqueue(row.id, { reason })) enqueued += 1;
      }
    } catch (err) {
      if (runId) repo.finishRun(runId, { status: 'failed', error: err && err.message ? err.message : String(err) });
      throw err;
    }
    if (runId) repo.finishRun(runId, { counts: { enqueued, total: rows.length } });
    if (enqueued) logger(`queued ${enqueued} document(s) for analysis (${reason})`);
    return { enqueued, total: rows.length };
  }

  async function pump() {
    if (pumping || stopped) return;
    pumping = true;
    try {
      while (!stopped && inFlight.size < settings().maxConcurrent && queue.length) {
        const next = queue.shift();
        queued.delete(next.bookId);
        if (inFlight.has(next.bookId)) continue;
        const controller = new AbortController();
        inFlight.set(next.bookId, controller);
        void processBook(next.bookId, { reason: next.reason, signal: controller.signal, queued: false })
          .catch((err) => logger(`pass failed for book ${next.bookId}: ${err && err.message}`))
          .finally(() => {
            inFlight.delete(next.bookId);
            void pump();
          });
      }
    } finally {
      pumping = false;
    }
    emit('librarian:queue', queueState());
  }

  function queueState() {
    return {
      queued: queue.map((entry) => entry.bookId),
      queuedCount: queue.length,
      running: [...inFlight.keys()],
      runningCount: inFlight.size,
      maxConcurrent: settings().maxConcurrent
    };
  }

  function cancel(bookId) {
    const controller = inFlight.get(Number(bookId));
    if (!controller) return { cancelled: false };
    controller.abort(new Error('cancelled'));
    return { cancelled: true };
  }

  function cancelAll() {
    let count = 0;
    for (const controller of inFlight.values()) {
      controller.abort(new Error('cancelled'));
      count += 1;
    }
    queue.length = 0;
    queued.clear();
    return { cancelled: count };
  }

  /** Persist the proposals produced by one agent run. */
  function writeDecision(bookId, kind, payload, meta = {}) {
    return repo.createDecision({
      bookId,
      kind,
      payload,
      confidence: meta.confidence === undefined ? null : meta.confidence,
      explanation: meta.explanation || null,
      evidence: meta.evidence || [],
      provider: meta.provider || null,
      model: meta.model || null,
      promptVersion: meta.promptVersion || PROMPT_VERSION
    });
  }

  function libraryCandidates(excludeBookId) {
    return repo.allDocuments({ limit: 5000 })
      .filter((doc) => String(doc.bookId) !== String(excludeBookId))
      .filter((doc) => doc.status === DOC_STATUS.ready || doc.status === DOC_STATUS.needsReview)
      .map((doc) => ({
        ...doc,
        key: `book:${doc.bookId}`,
        metadata: doc.metadata && doc.metadata.proposed ? doc.metadata.proposed : doc.metadata || {}
      }));
  }

  async function refreshInterests({ allowModel = false } = {}) {
    const cfg = settings();
    const documents = repo.allDocuments({ limit: 5000 });
    const result = await agents.interest.run({ db, documents, now: now(), allowModel });
    lastInterestAt = now();
    lastInterestObservation = result.observation || null;
    if (lastInterestObservation) {
      try {
        db.prepare('INSERT INTO library_state (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value')
          .run('librarian.interestObservation', JSON.stringify({ ...lastInterestObservation, computedAt: result.computedAt }));
      } catch (err) {
        logger(`interest observation not stored: ${err && err.message}`);
      }
    }
    emit('librarian:interests', { interests: result.interests, observation: lastInterestObservation });
    return result;
  }

  /** One document, start to finish. */
  async function processBook(bookId, { reason = 'manual', signal = null, force = false, queued = true } = {}) {
    const id = Number(bookId);
    const cfg = settings();
    if (!cfg.enabled) throw new LibrarianError('The librarian is turned off.', { code: ERROR.INVALID });
    if (signal && signal.aborted) throw new LibrarianError('Cancelled.', { code: ERROR.CANCELLED });

    const book = repo.getBook(id);
    if (!book) throw new LibrarianError('That book is not in the library.', { code: ERROR.NOT_FOUND });
    repo.ensureDocument(id);
    const started = now();

    if (queued) {
      if (inFlight.has(id)) return { bookId: id, status: DOC_STATUS.running, alreadyRunning: true };
      const controller = new AbortController();
      inFlight.set(id, controller);
      try {
        return await processBook(id, { reason, signal: controller.signal, force, queued: false });
      } finally {
        inFlight.delete(id);
        void pump();
      }
    }

    const report = {
      bookId: id,
      reason,
      status: DOC_STATUS.running,
      stage: 'extract',
      startedAt: new Date(started).toISOString(),
      decisions: [],
      edgeCount: 0,
      duplicateCount: 0,
      recommendationCount: 0
    };
    repo.updateDocument(id, {
      status: DOC_STATUS.running,
      stage: 'extract',
      lastError: null,
      ...(force ? { attempts: 0 } : {})
    });
    emit('librarian:progress', { bookId: id, stage: 'extract', status: DOC_STATUS.running });

    try {
      const doc = await withTimeout(
        extractor({ book, db, maxTextChars: cfg.maxTextChars }),
        cfg.timeoutMs,
        'Reading the document took too long.'
      );
      doc.bookId = id;
      doc.metadata = doc.metadata || {};

      if (!doc.available) {
        repo.updateDocument(id, {
          status: DOC_STATUS.skipped,
          stage: 'extract',
          lastError: doc.message || 'No readable text.',
          gaps: JSON.stringify([{ reason: doc.reason, message: doc.message }]),
          textChars: 0,
          pagesSampled: 0,
          processedAt: new Date(now()).toISOString()
        });
        repo.recordEvent({ bookId: id, kind: 'skipped', payload: { reason: doc.reason, message: doc.message } });
        emit('librarian:book', { bookId: id, status: DOC_STATUS.skipped, reason: doc.reason, message: doc.message });
        return { ...report, status: DOC_STATUS.skipped, reason: doc.reason, code: doc.reason, message: doc.message };
      }

      const existing = repo.documentRow(id);
      const contentChanged = !existing || existing.contentHash !== doc.hash;

      // ------------------------------------------------------- local analysis --
      const local = analyzeLocally(doc, book);
      doc.segments = doc.segments || [];
      emit('librarian:progress', { bookId: id, stage: 'classify', status: DOC_STATUS.running });

      // Classification and metadata are independent; one model call each, in
      // parallel, so a slow provider does not double the wall-clock time.
      emit('librarian:progress', { bookId: id, stage: 'metadata', status: DOC_STATUS.running });
      // An agent switch turns off that agent's model work and its proposals. It
      // does not stall the pipeline: local analysis still gives the document a
      // usable subject, so relationships and the library remain coherent.
      const classificationOn = cfg.enabledAgents.classification !== false;
      const metadataOn = cfg.enabledAgents.metadata !== false;
      const localClassification = {
        ...local.classification,
        provider: 'local',
        model: 'heuristic',
        promptVersion: PROMPT_VERSION
      };
      const localMetadata = {
        ...local.metadata,
        provider: 'local',
        model: 'heuristic',
        promptVersion: PROMPT_VERSION
      };
      const [classification, metadata] = await Promise.all([
        classificationOn ? agents.classification.run({ doc, local, signal }) : Promise.resolve(localClassification),
        metadataOn ? agents.metadata.run({ doc, local, signal }) : Promise.resolve(localMetadata)
      ]);

      // ------------------------------------------------------------ embedding --
      // Embed the final classification, not the heuristic draft: the vector is
      // what relationship search compares, so it should describe the subject,
      // summary and concepts the library actually stored.
      let embedding = contentChanged ? null : (existing && existing.embedding) || null;
      let embeddingModel = existing ? existing.embeddingModel : null;
      if (!embedding) {
        try {
          const text = embeddingText({
            ...classification,
            metadata: (metadata && metadata.proposed) || doc.metadata
          });
          const result = await gateway.embed({ texts: [text], signal });
          embedding = result.vectors && result.vectors[0] ? result.vectors[0] : null;
          embeddingModel = result.model || null;
        } catch (err) {
          if (err && err.code === ERROR.CANCELLED) throw err;
          logger(`embedding unavailable for book ${id}: ${err && err.message}`);
        }
      }
      doc.embedding = embedding;

      // -------------------------------------------------------------- quality --
      emit('librarian:progress', { bookId: id, stage: 'quality', status: DOC_STATUS.running });
      const quality = await agents.quality.run({ doc, classification, local, metadata, signal });

      const confidence = Number.isFinite(Number(quality.adjustedConfidence))
        ? Number(quality.adjustedConfidence)
        : Number(classification.confidence) || 0;
      let needsReview = quality.verdict !== 'consistent' || confidence < cfg.reviewThreshold;
      const subject = classification.primarySubject || null;

      // ----------------------------------------------------------- persistence --
      const metaProposal = metadata && metadata.proposed ? metadata.proposed : {};
      const year = metaProposal.year || doc.metadata.year || doc.extractedYear || null;
      repo.updateDocument(id, {
        contentHash: doc.hash,
        status: needsReview ? DOC_STATUS.needsReview : DOC_STATUS.ready,
        stage: 'classify',
        attempts: 0,
        lastError: null,
        extractedTitle: metaProposal.title || doc.extractedTitle || null,
        extractedAuthors: JSON.stringify(metaProposal.authors || doc.metadata.authors || []),
        year: year || null,
        abstract: doc.abstract,
        summary: classification.summary,
        docType: classification.docType,
        language: classification.language,
        primarySubject: subject,
        secondarySubjects: JSON.stringify(classification.secondarySubjects || []),
        concepts: JSON.stringify(classification.concepts || []),
        keywords: JSON.stringify(classification.keywords || []),
        methodology: classification.methodology,
        tags: JSON.stringify(classification.tags || []),
        metadata: JSON.stringify({
          proposed: metaProposal,
          changes: metadata.changes || {},
          missing: metadata.missing || [],
          confidence: metadata.confidence,
          provider: metadata.provider,
          model: metadata.model,
          reasoning: metadata.reasoning
        }),
        gaps: JSON.stringify(metadata.missing || []),
        embedding: embedding ? JSON.stringify(embedding) : null,
        embeddingModel,
        confidence,
        needsReview: needsReview ? 1 : 0,
        provider: classification.provider,
        model: classification.model,
        promptVersion: PROMPT_VERSION,
        textChars: doc.textChars || 0,
        pagesSampled: doc.pagesSampled || 0,
        durationMs: now() - started,
        processedAt: new Date(now()).toISOString()
      });

      // ------------------------------------------------------------- decisions --
      repo.supersedePending(id, ['classification', 'tag', 'concept', 'category', 'metadata', 'duplicate']);
      // A document is "needs review" when *any* proposal about it is below the
      // floor, not only when the model's overall subject score is. A confident
      // subject with a shaky metadata extraction still needs a person.
      const decisionConfidences = [confidence];
      const evidence = (classification.concepts || [])
        .filter((concept) => concept.evidenceVerified)
        .map((concept) => ({ kind: 'quote', quote: concept.evidenceQuote, page: concept.page, concept: concept.term }));
      if (classificationOn) {
        report.decisions.push(writeDecision(id, 'classification', {
          docType: classification.docType,
          language: classification.language,
          summary: classification.summary,
          primarySubject: subject,
          secondarySubjects: classification.secondarySubjects,
          methodology: classification.methodology,
          keywords: classification.keywords,
          concepts: classification.concepts,
          tags: classification.tags
        }, {
          confidence,
          explanation: quality.explanation || classification.reasoning,
          evidence,
          provider: classification.provider,
          model: classification.model
        }).id);
      }

      if (classificationOn && (classification.tags || []).length) {
        const tagConfidence = Math.min(...classification.tags.map((tag) => Number(tag.confidence) || 0.4));
        decisionConfidences.push(tagConfidence);
        report.decisions.push(writeDecision(id, 'tag', { tags: classification.tags }, {
          confidence: tagConfidence,
          explanation: 'Filing labels proposed from the document’s own terminology.',
          evidence: evidence.slice(0, 4),
          provider: classification.provider,
          model: classification.model
        }).id);
      }
      if (classificationOn && (classification.concepts || []).length) {
        const conceptConfidence = classification.evidenceTotal
          ? classification.evidenceVerified / classification.evidenceTotal
          : 0.3;
        decisionConfidences.push(conceptConfidence);
        report.decisions.push(writeDecision(id, 'concept', { concepts: classification.concepts }, {
          confidence: conceptConfidence,
          explanation: `${classification.evidenceVerified} of ${classification.evidenceTotal} concepts are backed by a verbatim passage.`,
          evidence,
          provider: classification.provider,
          model: classification.model
        }).id);
      }
      if (classificationOn && subject) {
        decisionConfidences.push(classification.primarySubjectConfidence || confidence);
        report.decisions.push(writeDecision(id, 'category', {
          recommended: subject,
          secondary: classification.secondarySubjects || [],
          methodology: classification.methodology
        }, {
          confidence: classification.primarySubjectConfidence || confidence,
          explanation: quality.explanation || classification.reasoning,
          evidence: evidence.slice(0, 3),
          provider: classification.provider,
          model: classification.model
        }).id);
      }
      if (metadataOn && metadata.changedFields && metadata.changedFields.length) {
        decisionConfidences.push(Number(metadata.confidence) || 0);
        report.decisions.push(writeDecision(id, 'metadata', {
          changes: metadata.changes,
          proposed: metaProposal,
          missing: metadata.missing || []
        }, {
          confidence: metadata.confidence,
          explanation: metadata.reasoning || 'Bibliographic fields differ from what the library currently holds.',
          evidence: metadata.evidence || [],
          provider: metadata.provider,
          model: metadata.model
        }).id);
      }

      const lowConfidenceDecision = decisionConfidences.some((value) => Number(value) < cfg.reviewThreshold);
      if (lowConfidenceDecision && !needsReview) {
        needsReview = true;
        repo.updateDocument(id, { needsReview: 1, status: DOC_STATUS.needsReview });
      }

      // ---------------------------------------------------------- relationships --
      emit('librarian:progress', { bookId: id, stage: 'relationships', status: DOC_STATUS.running });
      const currentDoc = {
        ...repo.documentRow(id),
        bookId: id,
        key: `book:${id}`,
        metadata: metaProposal,
        authors: metaProposal.authors || [],
        year,
        embedding,
        segments: doc.segments
      };
      const candidates = libraryCandidates(id);
      let edges = [];
      try {
        const relationship = await agents.relationship.run({ doc: currentDoc, candidates, signal });
        for (const edge of relationship.edges) {
          repo.upsertEdge(edge);
        }
        edges = relationship.edges;
        report.edgeCount = edges.length;
      } catch (err) {
        if (err && err.code === ERROR.CANCELLED) throw err;
        logger(`relationship pass failed for book ${id}: ${err && err.message}`);
      }

      // Duplicates and recommendations are independent of each other.
      const [duplicates, recommendation] = await Promise.all([
        Promise.resolve().then(() => {
          const others = repo.allDocuments({ limit: 5000 }).map((other) => ({
            bookId: other.bookId,
            title: other.title,
            authors: other.authors || [],
            year: other.year,
            doi: other.metadata && other.metadata.proposed ? other.metadata.proposed.doi : (other.metadata && other.metadata.doi),
            arxivId: other.metadata && other.metadata.proposed ? other.metadata.proposed.arxivId : (other.metadata && other.metadata.arxivId)
          }));
          return findDuplicates({
            bookId: id,
            title: currentDoc.title,
            authors: currentDoc.authors,
            year,
            doi: metaProposal.doi,
            arxivId: metaProposal.arxivId,
            metadata: metaProposal
          }, others, { threshold: cfg.duplicateThreshold });
        }),
        agents.recommendation.run({
          doc: currentDoc,
          library: candidates,
          interests: repo.listInterests(),
          signal
        }).catch((err) => {
          if (err && err.code === ERROR.CANCELLED) throw err;
          logger(`recommendation pass failed for book ${id}: ${err && err.message}`);
          return { recommendations: [], provider: 'local', model: 'rules', aiUsed: false };
        })
      ]);

      for (const duplicate of duplicates) {
        writeDecision(id, 'duplicate', {
          candidate: duplicate.candidate,
          title: duplicate.title,
          sameWork: duplicate.sameWork,
          evidence: duplicate.evidence
        }, {
          confidence: duplicate.confidence,
          explanation: duplicate.reason,
          evidence: [{ kind: 'record', ...duplicate.evidence }],
          provider: 'local',
          model: 'dedupe-rules'
        });
      }
      report.duplicateCount = duplicates.length;

      const recommendationMeta = {
        provider: recommendation.provider,
        model: recommendation.model,
        promptVersion: PROMPT_VERSION
      };
      const stored = repo.replaceRecommendations(id, recommendation.recommendations || [], recommendationMeta);
      report.recommendationCount = stored.length;

      // --------------------------------------------------------------- events --
      repo.recordEvent({
        bookId: id,
        kind: 'analyzed',
        payload: {
          confidence,
          needsReview,
          subject,
          edges: edges.length,
          duplicates: duplicates.length,
          recommendations: stored.length,
          provider: classification.provider,
          model: classification.model,
          reason
        }
      });

      if (apply && settings().autoApplyTags && confidence >= 0.8 && (classification.tags || []).length) {
        try {
          apply.tags(id, classification.tags.map((tag) => tag.name));
          repo.recordEvent({ bookId: id, kind: 'tags-auto-applied', payload: { tags: classification.tags.map((tag) => tag.name) } });
        } catch (err) {
          logger(`auto tags failed for book ${id}: ${err && err.message}`);
        }
      }
      if (apply && apply.category && settings().autoApplyCategories && confidence >= 0.8 && subject) {
        try {
          const appliedCategories = apply.category(id, subject);
          repo.recordEvent({ bookId: id, kind: 'category-auto-applied', payload: { categories: appliedCategories } });
        } catch (err) {
          logger(`auto category failed for book ${id}: ${err && err.message}`);
        }
      }

      const stale = now() - lastInterestAt > settings().interestRefreshHours * 60 * 60 * 1000;
      void refreshInterests({ allowModel: stale }).catch((err) => logger(`interest refresh failed: ${err && err.message}`));

      report.status = needsReview ? DOC_STATUS.needsReview : DOC_STATUS.ready;
      report.stage = 'done';
      report.confidence = confidence;
      report.needsReview = needsReview;
      report.finishedAt = new Date(now()).toISOString();
      emit('librarian:book', {
        bookId: id,
        status: report.status,
        confidence,
        needsReview,
        subject,
        edges: edges.length,
        duplicates: duplicates.length,
        recommendations: stored.length
      });
      return report;
    } catch (err) {
      const cancelled = err && err.code === ERROR.CANCELLED;
      const current = repo.documentRow(id);
      const attempts = Math.min(5, (current ? current.attempts : 0) + 1);
      repo.updateDocument(id, {
        status: cancelled ? DOC_STATUS.pending : DOC_STATUS.failed,
        stage: cancelled ? 'cancelled' : 'failed',
        attempts,
        lastError: cancelled ? null : (err && err.message ? err.message : String(err)),
        durationMs: now() - started
      });
      repo.recordEvent({ bookId: id, kind: cancelled ? 'cancelled' : 'failed', payload: { message: err && err.message } });
      emit('librarian:book', { bookId: id, status: cancelled ? DOC_STATUS.pending : DOC_STATUS.failed, message: err && err.message });
      throw err;
    }
  }

  function start() {
    stopped = false;
    // A previous process may have been killed mid-pass. Those rows are not
    // failures; they are work that never finished, and they go back in the queue.
    try {
      db.prepare("UPDATE librarian_documents SET status = 'pending', stage = NULL WHERE status = 'running'").run();
    } catch (err) {
      logger(`could not recover interrupted passes: ${err && err.message}`);
    }
    void scan({ reason: 'startup' });
    return queueState();
  }

  function stop() {
    stopped = true;
    return cancelAll();
  }

  function status() {
    return {
      ...queueState(),
      stopped,
      lastInterestAt: lastInterestAt ? new Date(lastInterestAt).toISOString() : null,
      observation: lastInterestObservation
    };
  }

  return {
    enqueue,
    scan,
    processBook,
    start,
    stop,
    status,
    queueState,
    cancel,
    cancelAll,
    refreshInterests,
    settings
  };
}

module.exports = { createPipeline, embeddingText };
