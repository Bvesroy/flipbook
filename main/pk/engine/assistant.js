'use strict';

function asOkPromise(p) {
  try {
    Object.defineProperty(p, 'ok', { value: true, enumerable: false, configurable: true });
  } catch (e) {}
  return p;
}

function createAssistantEngine(ctx) {
  ctx = ctx || {};
  const services = ctx.services || {};
  const store = (ctx.store && ctx.store.assistant) || {};
  const log = ctx.log || {};
  const emit = ctx.emit;

  const ok = (d, e = {}) => ({ ok: true, ...(d || {}), ...(e || {}) });
  const fail = (m, c = 'internal') => ({ ok: false, code: c || 'internal', message: String(m) });

  const warn = (msg) => {
    try { if (typeof log.warn === 'function') log.warn(msg); } catch (e) {}
  };
  const safeEmit = (name, payload) => {
    try { if (typeof emit === 'function') emit(name, payload); } catch (e) {}
  };

  async function safeAwait(fn) {
    try {
      const value = (typeof fn === 'function') ? fn() : fn;
      return await value;
    } catch (e) {
      return null;
    }
  }

  let prompts = null;
  try { prompts = require('../prompts'); } catch (e) { prompts = null; }

  function followUpQuestions(p) {
    const raw = (p && Array.isArray(p.followUps)) ? p.followUps : [];
    const out = [];
    for (const q of raw.slice(0, 5)) {
      let s = '';
      if (q && typeof q === 'object') {
        s = String(q.question != null ? q.question : (q.text != null ? q.text : (q.title != null ? q.title : '')));
      } else {
        s = String(q != null ? q : '');
      }
      if (!s.trim()) continue;
      if (prompts && typeof prompts.followUpWording === 'function') {
        try { s = String(prompts.followUpWording(s)); } catch (e) {}
      } else if (prompts && typeof prompts.followUpWording === 'string') {
        s = String(prompts.followUpWording).replace(/\{q\}|\{question\}|%s/g, s);
      }
      out.push(s);
    }
    return out;
  }

  function buildSources(r) {
    const candidates = [];
    if (Array.isArray(r.passages)) for (const x of r.passages) candidates.push(x);
    if (Array.isArray(r.citations)) for (const x of r.citations) candidates.push(x);

    const sources = [];
    const seen = new Set();
    for (const item of candidates) {
      if (!item || typeof item !== 'object') continue;
      const documentId = item.documentId;
      if (typeof documentId !== 'string' || documentId.trim() === '') continue;

      const ref = 'book:' + documentId;
      const label = item.title != null ? String(item.title) : '';
      const page = item.page;
      const passage = item.quote != null ? String(item.quote)
        : (item.passage != null ? String(item.passage)
        : (item.text != null ? String(item.text) : ''));

      const key = ref + '\u0000' + String(page) + '\u0000' + passage;
      if (seen.has(key)) continue;
      seen.add(key);

      sources.push({ ref, label, page, type: 'book', passage });
      if (sources.length >= 20) break;
    }
    return sources;
  }

  function ask(p) {
    return asOkPromise((async () => {
    try {
      p = p || {};

      if (p.providerId && services.ai && services.ai.providers &&
          typeof services.ai.providers.needsConsent === 'function') {
        const need = await safeAwait(() => services.ai.providers.needsConsent(p.providerId));
        if (need) return fail('External AI needs explicit consent', 'consent-required');
      }

      const rl = services.researchLab;

      let conversationId = p.conversationId;
      if (!conversationId) {
        const created = (rl && typeof rl.chatNew === 'function')
          ? await safeAwait(() => rl.chatNew({}))
          : null;
        const d = (created && created.data) ? created.data : null;
        conversationId = d ? (d.id || d.conversationId) : null;
      }

      const res = (rl && typeof rl.chatAsk === 'function')
        ? await safeAwait(() => rl.chatAsk({ conversationId, question: String(p.question || '') }))
        : null;
      if (!res) return fail('Research service unavailable', 'research-unavailable');

      const r = (res.data && res.data.ok !== false) ? res.data : res;
      if (res.ok === false && !(res.data && res.data.ok !== false)) {
        return fail(res.message || 'Research request failed', res.code || 'research-failed');
      }

      let answer = (r && r.text != null) ? String(r.text)
        : (r && r.answer != null ? String(r.answer) : '');
      let sources = buildSources(r || {});

      if (!sources.length) {
        answer = 'That information is not available in your library — no grounded source was found for this question.';
        sources = [];
      }

      const followUps = followUpQuestions(p);

      try {
        if (typeof store.saveConversation === 'function') {
          store.saveConversation({ id: conversationId, title: String(p.question).slice(0, 80) });
        }
      } catch (e) { warn('assistant.saveConversation failed: ' + (e && e.message)); }

      try {
        if (typeof store.appendMessage === 'function') {
          store.appendMessage(conversationId, { role: 'user', content: String(p.question || '') });
          store.appendMessage(conversationId, { role: 'assistant', content: answer, sources });
        }
      } catch (e) { warn('assistant.appendMessage failed: ' + (e && e.message)); }

      const result = ok({
        answer,
        sources,
        insufficient: r ? r.insufficient : undefined,
        unverifiedQuotes: r ? r.unverifiedQuotes : undefined,
        warnings: (r && Array.isArray(r.warnings)) ? r.warnings : [],
        citations: (r && Array.isArray(r.citations)) ? r.citations : [],
        followUps,
        conversationId,
        provider: 'unknown',
        model: (r && r.model) ? String(r.model) : 'unknown',
        caveat: 'Answers are grounded only in passages found in your library; absence of a passage is not evidence that the answer is false.'
      });
      safeEmit('assistant.answer', result);
      return result;
    } catch (e) {
      return fail(e && e.message ? e.message : 'ask failed', 'internal');
    }
    })());
  }

  function history(p) {
    try {
      p = p || {};
      const messages = typeof store.messages === 'function'
        ? store.messages(p.conversationId || p.id, { limit: 100 })
        : [];
      return ok({ messages: messages || [] });
    } catch (e) {
      return fail(e && e.message ? e.message : 'history failed', 'internal');
    }
  }

  function conversations(p) {
    try {
      p = p || {};
      const list = typeof store.conversations === 'function'
        ? store.conversations({ limit: 100 })
        : [];
      return ok({ conversations: list || [] });
    } catch (e) {
      return fail(e && e.message ? e.message : 'conversations failed', 'internal');
    }
  }

  function clear(p) {
    try {
      p = p || {};
      if (typeof store.clearConversation === 'function') {
        store.clearConversation(p.conversationId || p.id);
      }
      return ok({ removed: true });
    } catch (e) {
      return fail(e && e.message ? e.message : 'clear failed', 'internal');
    }
  }

  return { ask, history, conversations, clear };
}

module.exports = { createAssistantEngine };
