/* ============================================================================
   Multi-document assistant panel.

   The panel asks a question of every open document in the workspace and shows
   the answer with its evidence. Three rules shape the code:

     * the model is never trusted for a page number or a highlight — every
       citation comes from the retrieval layer with a document id, a page and
       normalised rects, and clicking one opens that document at that page and
       draws exactly those rects;
     * an answer is split into what the documents say and what the model
       inferred ("Interpretation:"), because a summary that blurs the two is
       worse than no summary;
     * the document set is visible at all times. An answer about "these papers"
       that does not say which ones is unauditable.
   ========================================================================== */
(() => {
  'use strict';

  const { $ } = window.FB || {};

  function node(tag, cls, text) {
    const el = document.createElement(tag);
    if (cls) el.className = cls;
    if (text != null) el.textContent = String(text);
    return el;
  }

  function icon(name, size) {
    if (window.Icons && window.Icons.icon) return window.Icons.icon(name, { size: size || 13 });
    const span = document.createElement('span');
    span.dataset.icon = name;
    return span;
  }

  function api() {
    return window.flipbook || {};
  }

  function fmtCitations(list) {
    return (list || [])
      .map((c) => `${c.documentTitle || 'Document'}${c.page ? `, p. ${c.page}` : ''}`)
      .join(' · ');
  }

  // One listener for the whole panel: the stream is per conversation, and only
  // one conversation is on screen at a time.
  const listeners = new Set();
  let subscribed = false;

  function subscribe() {
    if (subscribed || !api().multiAi || !api().multiAi.onEvent) return;
    subscribed = true;
    api().multiAi.onEvent((event) => {
      for (const fn of listeners) {
        try {
          fn(event);
        } catch (_) {}
      }
    });
  }

  /** Render an answer as paragraphs, with "Interpretation:" lines set apart. */
  function renderAnswer(host, text) {
    const lines = String(text || '').split(/\n+/).map((l) => l.trim()).filter(Boolean);
    let paragraph = null;
    const para = () => {
      if (!paragraph) {
        paragraph = node('p', 'sp-answer__para');
        host.append(paragraph);
      }
      return paragraph;
    };
    for (const line of lines) {
      const interp = /^interpretation\s*:\s*/i.exec(line);
      if (interp) {
        paragraph = null;
        const box = node('div', 'sp-answer__interp');
        box.append(node('span', 'sp-answer__tag', 'Interpretation'));
        box.append(node('span', 'sp-answer__text', line.slice(interp[0].length)));
        host.append(box);
        continue;
      }
      const bullet = /^[-•*]\s+/.exec(line);
      if (bullet) {
        paragraph = null;
        let list = host.lastElementChild;
        if (!list || list.tagName !== 'UL') {
          list = node('ul', 'sp-answer__list');
          host.append(list);
        }
        list.append(node('li', null, line.slice(bullet[0].length)));
        continue;
      }
      const target = para();
      if (target.textContent) target.append(document.createTextNode(' '));
      target.append(document.createTextNode(line));
    }
    if (!lines.length) host.append(node('p', 'sp-answer__para sp-muted', 'No answer text.'));
  }

  function citationButton(citation, ctx) {
    const btn = node('button', 'sp-cite');
    btn.type = 'button';
    const label = citation.documentTitle || 'Document';
    btn.append(icon('highlight', 11), node('span', 'sp-cite__doc', label));
    if (citation.page) btn.append(node('span', 'sp-cite__page', `p. ${citation.page}`));
    btn.title = `Open ${label}${citation.page ? ` at page ${citation.page}` : ''} and highlight the passage`;
    btn.addEventListener('click', async () => {
      await ctx.openBook(citation.bookId, { page: citation.page, force: true });
      const rects = Array.isArray(citation.rects) ? citation.rects : [];
      if (rects.length && window.AIHighlights) {
        window.AIHighlights.apply([{ id: citation.sourceId || 'cite', page: citation.page, rects }], {
          activeId: citation.sourceId || 'cite',
          follow: true
        });
      } else if (ctx.toast) {
        ctx.toast(`Opened ${label}${citation.page ? ` at page ${citation.page}` : ''}`);
      }
    });
    return btn;
  }

  function mount(host, ctx) {
    const state = {
      conversationId: null,
      documents: [],
      ready: false,
      running: false,
      turnId: null,
      excluded: new Set(),
      answer: null,
      destroySub: null,
      bookIndex: null
    };

    host.textContent = '';
    const scope = node('div', 'sp-assist__scope');
    const status = node('div', 'sp-assist__status');
    const thread = node('div', 'sp-assist__thread');
    const composer = node('div', 'sp-assist__composer');
    const notice = node('div', 'sp-assist__notice');
    notice.hidden = true;
    host.append(scope, status, notice, thread, composer);

    const input = node('textarea', 'sp-assist__input');
    input.rows = 3;
    input.placeholder = 'Ask across the open documents…  (⏎ to send, ⇧⏎ for a new line)';
    input.setAttribute('aria-label', 'Question for the documents');

    const row = node('div', 'sp-assist__row');
    const ask = node('button', 'btn btn--primary btn--sm', 'Ask');
    ask.type = 'button';
    const stop = node('button', 'btn btn--quiet btn--sm', 'Stop');
    stop.type = 'button';
    stop.hidden = true;
    const hint = node('span', 'sp-assist__hint');
    row.append(ask, stop, hint);
    composer.append(input, row);

    // ------------------------------------------------------------ scope --

    function scopeBookIds() {
      return (ctx.bookIds || []).filter((id) => !state.excluded.has(Number(id)));
    }

    async function renderScope() {
      const ids = ctx.bookIds || [];
      scope.textContent = '';
      if (!ids.length) {
        scope.append(node('div', 'sp-muted', 'Open documents to ask about them.'));
        return;
      }
      const titles = await titlesFor(ids);
      for (const id of ids) {
        const chip = node('button', 'sp-chip');
        chip.type = 'button';
        const included = !state.excluded.has(Number(id));
        chip.classList.toggle('is-off', !included);
        chip.title = included ? 'Click to leave this document out' : 'Click to include this document';
        chip.append(node('span', 'sp-chip__dot'));
        chip.append(node('span', 'sp-chip__label', titles.get(Number(id)) || `Document ${id}`));
        chip.addEventListener('click', () => {
          if (state.excluded.has(Number(id))) state.excluded.delete(Number(id));
          else state.excluded.add(Number(id));
          state.conversationId = null;
          renderScope();
          refreshStatus();
        });
        scope.append(chip);
      }
      const all = node('button', 'sp-chip sp-chip--action');
      all.type = 'button';
      all.append(icon('books', 11), node('span', null, 'All open'));
      all.title = 'Include every open document again';
      all.addEventListener('click', () => {
        state.excluded.clear();
        state.conversationId = null;
        renderScope();
        refreshStatus();
      });
      scope.append(all);
    }

    async function titlesFor(ids) {
      const map = new Map();
      const ws = ctx.workspace;
      if (ws) {
        for (const tab of ws.tabs) {
          if (tab.bookId != null && tab.title && tab.title !== 'Untitled') map.set(Number(tab.bookId), tab.title);
        }
      }
      // A tab is often open before the library row has been read, so the tab's
      // title can be empty. The library is the authority on a document's name.
      const missing = ids.filter((id) => !map.has(Number(id)));
      if (missing.length && api().listBooks) {
        try {
          if (!state.bookIndex) {
            const books = (await api().listBooks({ limit: 2000 })) || [];
            state.bookIndex = new Map(books.map((b) => [Number(b.id), b]));
          }
          for (const id of missing) {
            const book = state.bookIndex.get(Number(id));
            if (book && book.title) map.set(Number(id), book.title);
          }
        } catch (_) {}
      }
      return map;
    }

    // ----------------------------------------------------------- status --

    async function refreshStatus() {
      const ids = scopeBookIds();
      status.textContent = '';
      if (!ids.length) {
        status.append(node('span', 'sp-muted', 'No documents selected'));
        ask.disabled = true;
        return;
      }
      if (!api().multiAi) {
        status.append(node('span', 'sp-muted', 'Assistant unavailable'));
        ask.disabled = true;
        return;
      }
      let info = null;
      try {
        info = await api().multiAi.status(ids);
      } catch (err) {
        status.append(node('span', 'sp-muted', `Index status unavailable: ${err.message}`));
      }
      if (info) {
        const ready = info.ready || 0;
        const total = (info.documents || []).length || ids.length;
        const label = node('span', 'sp-assist__count', `${ready} of ${total} indexed`);
        status.append(label);
        const pending = (info.documents || []).filter((d) => !d.indexed);
        if (pending.length) {
          const build = node('button', 'btn btn--quiet btn--sm', pending.every((d) => d.building) ? 'Indexing…' : 'Index now');
          build.type = 'button';
          build.disabled = pending.every((d) => d.building);
          build.addEventListener('click', async () => {
            build.disabled = true;
            build.textContent = 'Indexing…';
            try {
              await api().multiAi.prepare(ids, { waitMs: 60000 });
              ctx.toast && ctx.toast('Documents indexed');
            } catch (err) {
              ctx.toast && ctx.toast(`Indexing failed: ${err.message}`, { kind: 'error' });
            }
            refreshStatus();
          });
          status.append(build);
        }
        state.ready = ready > 0;
        state.documents = info.documents || [];
        ask.disabled = !state.ready || state.running;
      }
    }

    // ----------------------------------------------------------- thread --

    function renderThread() {
      thread.textContent = '';
      if (!state.answer) {
        const empty = node('div', 'sp-assist__empty');
        empty.append(node('div', 'sp-assist__empty-title', 'Ask across your documents'));
        empty.append(node('div', 'sp-muted', 'Answers cite the document and page they came from. Click a citation to jump to the passage.'));
        thread.append(empty);
        return;
      }
      for (const turn of state.answer.turns) {
        if (turn.role === 'user') {
          thread.append(node('div', 'sp-assist__question', turn.text));
          continue;
        }
        const box = node('div', 'sp-assist__answer');
        if (turn.streaming) box.classList.add('is-streaming');
        const body = node('div', 'sp-answer');
        renderAnswer(body, turn.text);
        box.append(body);
        if (turn.segments && turn.segments.length) {
          // Segments carry the source ids per claim; they are the anchor the
          // citation chips below point back at.
          box.dataset.segments = String(turn.segments.length);
        }
        if (turn.citations && turn.citations.length) {
          const chips = node('div', 'sp-cites');
          for (const citation of turn.citations) chips.append(citationButton(citation, ctx));
          box.append(chips);
        }
        if (turn.insufficient) box.append(node('div', 'sp-assist__warn', 'The documents do not answer this question.'));
        if (turn.warnings && turn.warnings.length) {
          const warn = node('div', 'sp-assist__warn');
          warn.append(node('span', null, turn.warnings.slice(0, 3).join(' · ')));
          box.append(warn);
        }
        const meta = node('div', 'sp-assist__meta');
        meta.append(node('span', null, fmtCitations(turn.citations)));
        box.append(meta);
        thread.append(box);
      }
      thread.scrollTop = thread.scrollHeight;
    }

    function currentTurn() {
      if (!state.answer) return null;
      const turns = state.answer.turns;
      return turns.length ? turns[turns.length - 1] : null;
    }

    async function ensureConversation() {
      const ids = scopeBookIds();
      if (!ids.length) throw new Error('Select at least one document');
      if (state.conversationId) {
        const current = state.documents.map((d) => Number(d.bookId)).sort().join(',');
        const wanted = ids.slice().sort().join(',');
        if (current === wanted) return state.conversationId;
        state.conversationId = null;
      }
      const created = await api().multiAi.create({ bookIds: ids, workspaceId: ctx.spaceId });
      state.conversationId = created.id;
      state.answer = { turns: [] };
      return state.conversationId;
    }

    async function send() {
      const question = input.value.trim();
      if (!question || state.running) return;
      const ids = scopeBookIds();
      if (!ids.length) {
        ctx.toast('Select at least one document', { kind: 'error' });
        return;
      }
      state.running = true;
      ask.disabled = true;
      stop.hidden = false;
      hint.textContent = 'Retrieving passages…';
      if (!state.answer) state.answer = { turns: [] };
      state.answer.turns.push({ role: 'user', text: question });
      const reply = { role: 'assistant', text: '', citations: [], streaming: true };
      state.answer.turns.push(reply);
      renderThread();
      input.value = '';
      try {
        const conversationId = await ensureConversation();
        const result = await api().multiAi.ask({ conversationId, bookIds: ids, question, waitMs: 20000 });
        reply.streaming = false;
        reply.text = result.text || '';
        reply.citations = result.citations || [];
        reply.segments = result.segments || null;
        reply.insufficient = !!result.insufficient;
        reply.warnings = result.warnings || [];
        if (Array.isArray(result.unavailable) && result.unavailable.length) {
          reply.warnings = [...reply.warnings, ...result.unavailable.map((u) => `${u.title || 'Document'}: ${u.message || u.reason}`)];
        }
        state.conversationId = result.conversationId || state.conversationId;
        state.documents = result.documents || state.documents;
      } catch (err) {
        reply.streaming = false;
        reply.text = '';
        reply.warnings = [err && err.message ? err.message : 'The assistant failed'];
        try {
          const failed = await api().aiAssist?.providers();
          if (failed && Array.isArray(failed.providers) && !failed.providers.some((p) => p.configured)) {
            showNotice('No AI provider is configured yet.', true);
          }
        } catch (_) {}
      } finally {
        state.running = false;
        ask.disabled = false;
        stop.hidden = true;
        hint.textContent = '';
        renderThread();
        refreshStatus();
      }
    }

    function showNotice(text, withSettings) {
      notice.hidden = false;
      notice.textContent = '';
      notice.append(node('span', null, text));
      if (withSettings) {
        const open = node('button', 'btn btn--quiet btn--sm', 'Open settings');
        open.type = 'button';
        open.addEventListener('click', () => {
          if (window.Settings && window.Settings.open) window.Settings.open('ai');
          else if (window.Settings && window.Settings.show) window.Settings.show('ai');
          else ctx.toast && ctx.toast('Open Settings → AI to add a key');
        });
        notice.append(open);
      }
    }

    // ------------------------------------------------------------ stream --

    function onEvent(event) {
      if (!event || event.scope !== 'multi') return;
      if (event.conversationId && state.conversationId && event.conversationId !== state.conversationId) return;
      const reply = currentTurn();
      if (!reply || reply.role !== 'assistant') return;
      if (event.type === 'start') {
        state.turnId = event.turnId;
        hint.textContent = `Reading ${(event.documents || []).length} document${(event.documents || []).length === 1 ? '' : 's'}…`;
        return;
      }
      if (event.type === 'delta') {
        reply.text += event.text || '';
        const body = thread.querySelector('.sp-assist__answer.is-streaming .sp-answer');
        if (body) {
          body.textContent = '';
          renderAnswer(body, reply.text);
          thread.scrollTop = thread.scrollHeight;
        }
        return;
      }
      if (event.type === 'done') {
        reply.streaming = false;
        if (event.text) reply.text = event.text;
        reply.citations = event.citations || reply.citations;
        reply.segments = event.segments || null;
        reply.insufficient = !!event.insufficient;
        reply.warnings = event.warnings || [];
        renderThread();
      }
    }

    async function stopRun() {
      if (!state.conversationId) return;
      try {
        await api().multiAi.cancel(state.conversationId);
      } catch (_) {}
      const reply = currentTurn();
      if (reply) reply.streaming = false;
      state.running = false;
      ask.disabled = false;
      stop.hidden = true;
      hint.textContent = '';
      renderThread();
    }

    const panelApi = {
      refresh: () => {
        renderScope();
        refreshStatus();
      },
      destroy: () => {
        listeners.delete(onEvent);
        if (state.running && state.conversationId) api().multiAi.cancel(state.conversationId).catch(() => {});
        host.textContent = '';
      },
      ask: (question) => {
        input.value = question;
        send();
      }
    };

    subscribe();
    listeners.add(onEvent);
    ask.addEventListener('click', send);
    stop.addEventListener('click', stopRun);
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && !e.shiftKey) {
        e.preventDefault();
        send();
      }
    });

    renderThread();
    renderScope();
    refreshStatus();
    setTimeout(() => input.focus({ preventScroll: true }), 30);
    return panelApi;
  }

  // Exposed so the AI Research panel can embed the assistant in its own tab
  // without a second copy of the conversation logic. Registration below keeps
  // the standalone drawer panel working exactly as before.
  window.AssistantPanel = { mount };

  if (window.Spaces) {
    window.Spaces.registerPanel('assistant', {
      title: 'Assistant',
      icon: 'sparkles',
      order: 10,
      mount
    });
  }
})();
