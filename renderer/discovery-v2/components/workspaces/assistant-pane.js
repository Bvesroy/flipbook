/* ============================================================================
   Discovery v2 — AI Assistant workspace pane.

   Uses bridges.discoveryHub.assistantStatus(), ask(), cancelAsk(), and
   onAssistant() to answer questions grounded in the current Unified Discovery
   query, results, selected document, and captured browser page context.
   ========================================================================== */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) {
    root.FDE = root.FDE || {};
    root.FDE.workspaces = root.FDE.workspaces || {};
    root.FDE.workspaces.createAssistantPane = api.createAssistantPane;
  }
})(typeof window !== 'undefined' ? window : (typeof globalThis !== 'undefined' ? globalThis : null), function () {
  'use strict';

  const DEFAULT_MODES = [
    { id: 'summarize', label: 'Summarize results' },
    { id: 'explain', label: 'Explain selection' },
    { id: 'compare', label: 'Compare sources' },
    { id: 'suggest', label: 'Suggest next queries' }
  ];

  function make(doc, tag, className, text) {
    const node = doc.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined && text !== null) node.textContent = String(text);
    return node;
  }

  function clear(node) {
    while (node && node.firstChild) node.removeChild(node.firstChild);
  }

  function btn(doc, label, className, onClick, attrs) {
    const b = make(doc, 'button', className || 'fde-ws__btn', label);
    b.setAttribute('type', 'button');
    if (attrs) {
      Object.keys(attrs).forEach((k) => {
        if (attrs[k] != null) b.setAttribute(k, String(attrs[k]));
      });
    }
    if (typeof onClick === 'function') b.addEventListener('click', onClick);
    return b;
  }

  function resultsOf(view) {
    if (!view) return [];
    if (Array.isArray(view.results)) return view.results;
    return [];
  }

  function selectedDocOf(view) {
    const results = resultsOf(view);
    const id = view && view.selection && view.selection.resultId;
    if (!id) return null;
    return results.find((doc) => (doc.id || doc.fingerprint || doc.title) === id) || null;
  }

  function createAssistantPane(opts) {
    const options = opts || {};
    const doc = options.document || (typeof document !== 'undefined' ? document : null);
    const actions = options.actions || {};
    const bridges = options.bridges || (actions && actions.bridges) || {};
    let view = (options.state && typeof options.state.get === 'function') ? options.state.get() : {};

    let destroyed = false;
    let status = null;
    let conversation = [];
    let streaming = false;
    let streamText = '';
    let activeAskId = null;
    let activeMode = 'summarize';
    let questionDraft = '';
    let error = null;
    const unsubs = [];

    const el = make(doc, 'section', 'fde-ws fde-assistant');
    el.setAttribute('aria-label', 'AI Assistant');

    const header = make(doc, 'header', 'fde-ws__head');
    const headText = make(doc, 'div', 'fde-ws__head-text');
    headText.appendChild(make(doc, 'h2', 'fde-ws__title', 'Assistant'));
    headText.appendChild(make(doc, 'p', 'fde-ws__sub', 'Ask questions grounded in your Unified Discovery results, selected document, and captured web page.'));
    header.appendChild(headText);

    const headMeta = make(doc, 'div', 'fde-assistant__status-wrap');
    const statusBadge = make(doc, 'span', 'fde-assistant__status', 'Checking provider…');
    const refreshBtn = btn(doc, 'Refresh', 'fde-ws__btn fde-ws__btn--sm', () => void refreshStatus());
    const clearBtn = btn(doc, 'Clear chat', 'fde-ws__btn fde-ws__btn--sm', () => {
      conversation = [];
      streamText = '';
      error = null;
      renderLog();
    });
    headMeta.appendChild(statusBadge);
    headMeta.appendChild(refreshBtn);
    headMeta.appendChild(clearBtn);
    header.appendChild(headMeta);
    el.appendChild(header);

    const contextBar = make(doc, 'div', 'fde-assistant__context');
    el.appendChild(contextBar);

    const modesBar = make(doc, 'div', 'fde-assistant__modes');
    el.appendChild(modesBar);

    const log = make(doc, 'div', 'fde-assistant__log');
    log.setAttribute('aria-live', 'polite');
    el.appendChild(log);

    const form = make(doc, 'form', 'fde-ws__bar fde-assistant__form');
    const input = make(doc, 'input', 'fde-ws__input');
    input.type = 'text';
    input.placeholder = 'Ask about these results, the selected paper, or the open web page…';
    input.setAttribute('aria-label', 'Ask assistant');
    input.addEventListener('input', () => { questionDraft = input.value; });

    const askBtn = make(doc, 'button', 'fde-ws__btn fde-ws__btn--primary', 'Ask');
    askBtn.type = 'submit';

    const cancelBtn = btn(doc, 'Cancel', 'fde-ws__btn fde-ws__btn--danger', () => void cancelCurrentAsk());
    cancelBtn.hidden = true;

    form.appendChild(input);
    form.appendChild(askBtn);
    form.appendChild(cancelBtn);
    form.addEventListener('submit', (e) => {
      e.preventDefault();
      void runAsk(activeMode, input.value.trim());
    });
    el.appendChild(form);

    function hubApi() {
      return bridges.discoveryHub || null;
    }

    function renderStatus() {
      if (!status) {
        statusBadge.textContent = 'Assistant status unavailable';
        statusBadge.className = 'fde-assistant__status';
        return;
      }
      if (status.configured) {
        const provider = status.label || status.provider || 'Configured';
        statusBadge.textContent = status.model ? provider + ' · ' + status.model : provider;
        statusBadge.className = 'fde-assistant__status is-ready';
      } else {
        statusBadge.textContent = 'No provider configured';
        statusBadge.className = 'fde-assistant__status is-unconfigured';
      }
    }

    function renderContextChips() {
      clear(contextBar);
      const q = (view.query && view.query.text) || '';
      const results = resultsOf(view);
      const selected = selectedDocOf(view);
      const page = view.browserContext || null;

      if (q) contextBar.appendChild(make(doc, 'span', 'fde-assistant__chip', 'Query: ' + q));
      if (results.length) contextBar.appendChild(make(doc, 'span', 'fde-assistant__chip', results.length + ' result' + (results.length === 1 ? '' : 's')));
      if (selected) contextBar.appendChild(make(doc, 'span', 'fde-assistant__chip is-highlight', 'Selected: ' + (selected.title || selected.id || 'Document')));
      if (page && (page.title || page.url)) contextBar.appendChild(make(doc, 'span', 'fde-assistant__chip is-highlight', 'Page: ' + (page.title || page.url)));
      if (!contextBar.firstChild) {
        contextBar.appendChild(make(doc, 'span', 'fde-assistant__chip', 'No search or page in context yet'));
      }
    }

    function renderModes() {
      clear(modesBar);
      const modes = (status && Array.isArray(status.modes) && status.modes.length) ? status.modes : DEFAULT_MODES;
      modes.forEach((mode) => {
        const isCurrent = activeMode === mode.id;
        const mBtn = btn(doc, mode.label || mode.id, 'fde-ws__chip' + (isCurrent ? ' is-active' : ''), () => {
          activeMode = mode.id;
          renderModes();
          void runAsk(mode.id, input.value.trim());
        });
        modesBar.appendChild(mBtn);
      });
    }

    function updateStreamBubble() {
      const bubble = log.querySelector ? log.querySelector('[data-assistant-streaming="true"] .fde-assistant__text') : null;
      if (bubble) {
        bubble.textContent = streamText || 'Thinking…';
        return true;
      }
      return false;
    }

    function renderLog() {
      clear(log);
      conversation.forEach((turn) => {
        const bubble = make(doc, 'div', 'fde-assistant__turn fde-assistant__turn--' + turn.role);
        bubble.appendChild(make(doc, 'div', 'fde-assistant__role', turn.role === 'assistant' ? 'Assistant' : 'You'));
        bubble.appendChild(make(doc, 'div', 'fde-assistant__text', turn.content));
        log.appendChild(bubble);
      });

      if (streaming) {
        const bubble = make(doc, 'div', 'fde-assistant__turn fde-assistant__turn--assistant');
        bubble.setAttribute('data-assistant-streaming', 'true');
        bubble.appendChild(make(doc, 'div', 'fde-assistant__role', 'Assistant'));
        bubble.appendChild(make(doc, 'div', 'fde-assistant__text', streamText || 'Thinking…'));
        log.appendChild(bubble);
      }

      if (error) {
        log.appendChild(make(doc, 'p', 'fde-ws__error', error));
      }

      if (!conversation.length && !streaming && !error) {
        const hint = status && status.configured === false
          ? (status.hint || 'Add an AI provider in Settings to ask questions.')
          : 'Pick a quick mode above or ask a question about your results below.';
        log.appendChild(make(doc, 'p', 'fde-ws__empty', hint));
      }

      askBtn.disabled = streaming;
      askBtn.textContent = streaming ? 'Answering…' : 'Ask';
      cancelBtn.hidden = !streaming;
    }

    async function refreshStatus() {
      const hub = hubApi();
      if (!hub || typeof hub.assistantStatus !== 'function') {
        status = { configured: false, hint: 'Assistant bridge is unavailable.' };
        renderStatus();
        renderModes();
        renderLog();
        return;
      }
      try {
        const res = await hub.assistantStatus();
        if (destroyed) return;
        if (res && res.ok === false) {
          status = { configured: false, hint: res.error || 'Assistant is unavailable.' };
        } else {
          status = (res && (res.value || res.data)) || res;
        }
      } catch (err) {
        if (!destroyed) status = { configured: false, hint: (err && err.message) || 'Assistant is unavailable.' };
      }
      if (!destroyed) {
        renderStatus();
        renderModes();
        if (!conversation.length && !streaming) renderLog();
      }
    }

    async function cancelCurrentAsk() {
      const hub = hubApi();
      const id = activeAskId;
      streaming = false;
      activeAskId = null;
      if (streamText) {
        conversation.push({ role: 'assistant', content: streamText + ' [cancelled]' });
        streamText = '';
      }
      renderLog();
      if (hub && typeof hub.cancelAsk === 'function' && id) {
        try { await hub.cancelAsk(id); } catch (_) { /* ignore */ }
      }
    }

    async function runAsk(mode, question) {
      if (streaming) return;
      const hub = hubApi();
      if (!hub || typeof hub.ask !== 'function') {
        error = 'Assistant bridge is unavailable.';
        renderLog();
        return;
      }

      const results = resultsOf(view);
      const selected = selectedDocOf(view);
      const contextItems = (selected ? [selected] : results.slice(0, 10)).map((item) => ({
        title: item.title,
        authors: Array.isArray(item.authors) ? item.authors.map((a) => (a && a.name) || a).filter(Boolean) : item.authors,
        year: item.year,
        source: item.sourceName || item.source,
        abstract: item.abstract || item.description,
        extension: Array.isArray(item.fileFormats) ? item.fileFormats[0] : item.extension,
        categories: item.keywords || item.subjects
      }));

      const payload = {
        question: question || '',
        mode: mode || activeMode || 'summarize',
        context: {
          query: (view.query && view.query.text) || '',
          pane: view.workspace || 'feed',
          items: contextItems,
          page: view.browserContext || null
        },
        conversation: conversation.slice(-4)
      };

      if (question) {
        conversation.push({ role: 'user', content: question });
        input.value = '';
        questionDraft = '';
      }

      streaming = true;
      streamText = '';
      error = null;
      activeMode = payload.mode;
      renderModes();
      renderLog();

      try {
        const res = await hub.ask(payload);
        if (destroyed) return;
        streaming = false;
        activeAskId = null;
        if (!res || res.ok === false) {
          error = (res && res.error) || 'The assistant could not answer.';
        } else {
          const val = res.value || res.data || res;
          const answer = (val && val.answer) || streamText || 'No answer returned.';
          conversation.push({ role: 'assistant', content: answer });
        }
        streamText = '';
        renderLog();
      } catch (err) {
        if (destroyed) return;
        streaming = false;
        activeAskId = null;
        streamText = '';
        error = (err && err.message) || 'The assistant could not answer.';
        renderLog();
      }
    }

    const hub = hubApi();
    if (hub && typeof hub.onAssistant === 'function') {
      unsubs.push(hub.onAssistant((payload) => {
        if (destroyed || !payload) return;
        if (payload.phase === 'start' && payload.id) {
          activeAskId = payload.id;
        } else if (payload.phase === 'delta') {
          if (payload.id) activeAskId = payload.id;
          streamText += payload.piece || '';
          if (!updateStreamBubble()) renderLog();
        } else if (payload.phase === 'error' && payload.error && streaming) {
          error = String(payload.error);
        }
      }));
    }

    renderStatus();
    renderContextChips();
    renderModes();
    renderLog();
    void refreshStatus();

    return {
      el,
      update(nextView) {
        if (destroyed || !nextView) return;
        view = nextView;
        renderContextChips();
      },
      destroy() {
        destroyed = true;
        while (unsubs.length) {
          const off = unsubs.pop();
          if (typeof off === 'function') try { off(); } catch (_) { /* ignore */ }
        }
        clear(el);
      }
    };
  }

  return { createAssistantPane };
});
