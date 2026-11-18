/* ============================================================================
   AIConversationManager.

   Owns conversations, and owns the rule that a conversation belongs to exactly
   one document. Every request carries a `docId`; a request whose docId does not
   match the conversation's is refused rather than merged. That single check is
   what stops one book's passages from being cited in another book's answer when a
   reader switches documents with a panel open.

   A turn runs in this order, and the order matters:

     1. retrieve evidence (real passages, real rects) — before any model is called,
        so a provider failure cannot be confused with "the document says nothing";
     2. build messages from that evidence;
     3. stream the answer, emitting deltas as they arrive;
     4. finalize citations, which can withhold the answer entirely;
     5. commit the turn to history only once it survived step 4.

   Cancellation is per-conversation and immediate: the AbortController is wired
   all the way down to the HTTP request or the child process.
   ========================================================================== */

const crypto = require('node:crypto');

const { AI_ERROR, LIMITS, INSUFFICIENT_EVIDENCE_SENTENCE } = require('./contracts');
const evidenceEngine = require('./evidence');
const { createSearchEngine } = require('./search');
const { finalizeAnswer } = require('./citations');
const { AIProviderError } = require('./providers/base');

function turnId() {
  return crypto.randomBytes(8).toString('hex');
}

function createConversationManager({
  providers,
  indexer,
  search = null,
  emit = () => {},
  logger = () => {},
  getSettings = () => ({})
} = {}) {
  const engine = search || createSearchEngine();
  const conversations = new Map();
  const running = new Map(); // conversationId -> {controller, turnId}

  function create(docId, title = '') {
    const conversation = {
      id: crypto.randomBytes(8).toString('hex'),
      docId,
      title,
      messages: [],
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString()
    };
    conversations.set(conversation.id, conversation);
    return { id: conversation.id, docId, title, messages: [] };
  }

  function get(conversationId) {
    return conversations.get(conversationId) || null;
  }

  /** Pages the previous answer cited, so "what does that mean in practice?" has
   *  somewhere to look before it runs retrieval again. */
  function followupPages(conversation) {
    for (let i = conversation.messages.length - 1; i >= 0; i--) {
      const m = conversation.messages[i];
      if (m.role === 'assistant' && Array.isArray(m.pages) && m.pages.length) return m.pages;
    }
    return [];
  }

  function historyFor(conversation) {
    return conversation.messages
      .slice(-LIMITS.maxTurnsRetained)
      .map((m) => ({ role: m.role, text: m.text }));
  }

  function cancel(conversationId) {
    const entry = running.get(conversationId);
    if (!entry) return { cancelled: false };
    entry.controller.abort(new Error('cancelled'));
    running.delete(conversationId);
    return { cancelled: true, turnId: entry.turnId };
  }

  function cancelAll() {
    for (const id of [...running.keys()]) cancel(id);
  }

  /**
   * Ask a question about `index`.
   *
   * The index is passed in rather than looked up so the caller controls its
   * lifetime, and a document closed mid-answer cannot have its index swapped
   * underneath the turn.
   */
  async function ask({
    conversationId,
    docId,
    index,
    question,
    context = {},
    mode = 'document',
    modelOverride = null
  } = {}) {
    const conversation = conversations.get(conversationId);
    if (!conversation) throw new AIProviderError('This conversation no longer exists. Start a new one.', { code: AI_ERROR.CONVERSATION_MISMATCH });
    if (conversation.docId !== docId) {
      throw new AIProviderError(
        'This conversation belongs to a different document. Start a new conversation for the book you are reading.',
        { code: AI_ERROR.CONVERSATION_MISMATCH }
      );
    }
    const trimmed = String(question || '').trim();
    if (!trimmed) throw new AIProviderError('Type a question first.', { code: AI_ERROR.EMPTY_QUESTION });
    if (!index || !index.chunks || !index.chunks.length) {
      throw new AIProviderError(
        'This document has no extracted text to answer from. If it is a scan, OCR may be unavailable.',
        { code: AI_ERROR.NOT_INDEXED }
      );
    }
    if (running.has(conversationId)) cancel(conversationId);

    const settings = getSettings() || {};
    const controller = new AbortController();
    const id = turnId();
    running.set(conversationId, { controller, turnId: id });

    try {
      const evidence = evidenceEngine.buildEvidence(index, engine, {
        question: trimmed,
        context: mode === 'followup' ? { ...context, pages: followupPages(conversation) } : context,
        mode,
        topK: settings.topK || LIMITS.defaultTopK
      });

      const { messages, usedChars } = evidenceEngine.buildMessages({
        question: trimmed,
        sources: evidence.sources,
        title: index.title,
        pageCount: index.pageCount,
        history: historyFor(conversation),
        maxContextChars: settings.maxContextChars || LIMITS.defaultContextChars,
        allowExternal: settings.allowExternalKnowledge === true
      });

      const provider = await providers.resolve();
      emit({
        conversationId,
        turnId: id,
        type: 'start',
        providerId: provider.id,
        model: provider.model || null,
        local: !!provider.local,
        sources: evidence.sources,
        context: evidenceEngine.describeContext(evidence.scope, evidence.intent),
        usedChars,
        searchMode: evidence.mode
      });

      let raw = '';
      const result = await provider.chat({
        messages,
        signal: controller.signal,
        modelOverride,
        onDelta: (piece) => {
          raw += piece;
          emit({ conversationId, turnId: id, type: 'delta', text: piece });
        }
      });

      const text = (result && result.text) || raw;
      const finalized = finalizeAnswer({
        text,
        sources: evidence.sources,
        allowExternal: settings.allowExternalKnowledge === true
      });

      const usage = result && result.usage ? result.usage : null;
      emit({
        conversationId,
        turnId: id,
        type: 'done',
        text: finalized.text,
        citations: finalized.citations,
        warnings: finalized.warnings,
        insufficient: finalized.insufficient,
        unverifiedQuotes: finalized.unverifiedQuotes,
        sources: evidence.sources,
        usage,
        model: (result && result.model) || provider.model || null,
        providerId: provider.id
      });

      conversation.messages.push({ role: 'user', text: trimmed, at: new Date().toISOString(), mode });
      conversation.messages.push({
        role: 'assistant',
        text: finalized.text,
        at: new Date().toISOString(),
        citations: finalized.citations.map((c) => ({ sourceId: c.sourceId, page: c.page, quote: c.quote, rects: c.rects, precise: c.precise })),
        pages: [...new Set(finalized.citations.map((c) => c.page))],
        insufficient: finalized.insufficient,
        warnings: finalized.warnings,
        model: (result && result.model) || provider.model || null
      });
      conversation.updatedAt = new Date().toISOString();
      if (conversation.messages.length > LIMITS.maxTurnsRetained) {
        conversation.messages = conversation.messages.slice(-LIMITS.maxTurnsRetained);
      }

      return {
        turnId: id,
        text: finalized.text,
        citations: finalized.citations,
        sources: evidence.sources,
        warnings: finalized.warnings,
        insufficient: finalized.insufficient,
        context: evidenceEngine.describeContext(evidence.scope, evidence.intent),
        searchMode: evidence.mode,
        model: (result && result.model) || provider.model || null
      };
    } catch (err) {
      const aborted = controller.signal.aborted || (err && err.code === AI_ERROR.ABORTED);
      const error = aborted
        ? { code: AI_ERROR.ABORTED, message: 'Generation stopped.' }
        : {
            code: (err && err.code) || AI_ERROR.PROVIDER_HTTP,
            message: (err && err.message) || 'The assistant could not answer.',
            detail: err && err.detail ? err.detail : null
          };
      emit({ conversationId, turnId: id, type: aborted ? 'cancelled' : 'error', ...error });
      if (aborted) {
        return { turnId: id, cancelled: true, text: '', citations: [], sources: [], insufficient: false };
      }
      throw err;
    } finally {
      // Only the turn that owns the slot may free it. A superseded turn settles
      // after the replacement has registered, and deleting unconditionally would
      // make Stop and isRunning address nothing.
      const entry = running.get(conversationId);
      if (entry && entry.turnId === id) running.delete(conversationId);
    }
  }

  /** Non-streaming callers (tests, and the retry path for a provider that
   *  mishandles SSE) use this: the deltas are still emitted, the final result is
   *  returned whole. */
  async function askOnce(args) {
    return ask(args);
  }

  function clear(conversationId) {
    const conversation = conversations.get(conversationId);
    if (!conversation) return { cleared: false };
    conversation.messages = [];
    return { cleared: true };
  }

  function remove(conversationId) {
    cancel(conversationId);
    return { removed: conversations.delete(conversationId) };
  }

  function clearAll() {
    cancelAll();
    conversations.clear();
    return { cleared: true };
  }

  function history(conversationId) {
    const conversation = conversations.get(conversationId);
    if (!conversation) return [];
    return conversation.messages.map((m) => ({
      role: m.role,
      text: m.text,
      at: m.at,
      citations: m.citations || [],
      warnings: m.warnings || [],
      pages: m.pages || [],
      insufficient: !!m.insufficient
    }));
  }

  function list() {
    return [...conversations.values()].map((c) => ({
      id: c.id, docId: c.docId, title: c.title, updatedAt: c.updatedAt, turns: c.messages.length
    }));
  }

  function isRunning(conversationId) {
    return running.has(conversationId);
  }

  function suggestQuestions(sections = []) {
    const base = [
      { label: 'Summarize this document', question: 'Summarize this document.', mode: 'document' },
      { label: 'Explain the current page', question: 'Explain the current page.', mode: 'page' },
      { label: 'Find the main conclusions', question: 'What are the main conclusions?', mode: 'document' },
      { label: 'Identify important definitions', question: 'What important terms does this document define?', mode: 'document' }
    ];
    const named = sections.slice(0, 2).map((s) => ({
      label: `Summarize “${s.title.slice(0, 42)}”`,
      question: `Summarize the section “${s.title}”.`,
      mode: 'section',
      section: s.title
    }));
    return [...base.slice(0, 3), ...named, base[3]];
  }

  return {
    create,
    get,
    ask,
    askOnce,
    cancel,
    cancelAll,
    clear,
    clearAll,
    remove,
    history,
    list,
    isRunning,
    suggestQuestions,
    INSUFFICIENT_EVIDENCE_SENTENCE
  };
}

module.exports = { createConversationManager };
