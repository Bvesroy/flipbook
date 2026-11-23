/* ============================================================================
   Flipbook AI — the assistant panel.

   The panel is a view over main/ai's state and nothing more: it never builds a
   prompt, never parses a PDF, never decides what the evidence is. It sends a
   question with a reading context, renders the streamed answer, renders the
   citations the server validated, and drives the temporary highlighter.

   Three rules are enforced here rather than trusted from the model:

     1. every citation chip came from the server, so its page number is real;
     2. the highlight set is replaced, never accumulated, when an answer arrives;
     3. closing the panel, closing the book, or "Clear highlights" removes every
        mark — none of them ever touch the PDF.

   Context modes are explicit in the composer: the reader can see whether the
   question is about the whole document, the page in front of them, or a
   selection, and can switch without retyping.
   ========================================================================== */

(() => {
  const api = () => window.flipbook && window.flipbook.aiAssist;
  const $ = (id) => document.getElementById(id);

  const state = {
    open: false,
    bookId: null,
    book: null,
    conversationId: null,
    messages: [],
    streaming: false,
    turnId: null,
    liveText: '',
    liveMessage: null,
    settings: null,
    providers: [],
    doc: null,
    indexEvent: null,
    suggestions: [],
    mode: 'document',
    selection: null,
    consentNeeded: false,
    modelLabel: '',
    lastSources: []
  };

  /* What the panel says when there is nothing to answer from.
   *
   * The composer used to be disabled in this state, which meant a reader who
   * opened Flipbook, saw "Book AI", typed a question and pressed Enter got no
   * reaction at all — the field swallowed the keystrokes and the button did
   * nothing. A dead control is indistinguishable from a broken one, so the box
   * stays live and the panel answers with what is actually missing. */
  const NO_DOCUMENT_MESSAGE = 'There is no document open yet. Flipbook AI answers from the pages of the book you are reading, so open one from your library and ask again — it will be indexed first, and every claim will carry the page it came from.';

  const panel = () => $('aiPanel');
  const feed = () => $('aiFeed');

  // ------------------------------------------------------------------ utils --

  function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text != null) node.textContent = String(text);
    return node;
  }

  function toast(message, kind) {
    if (window.FB && window.FB.toast) window.FB.toast(message, kind ? { kind } : undefined);
  }

  function providerById(id) {
    return (state.providers || []).find((p) => p.id === id) || null;
  }

  function activeProvider() {
    if (!state.settings) return null;
    return providerById(state.settings.activeProviderId);
  }

  function modelLabel() {
    const p = activeProvider();
    if (!p) return 'No provider';
    const model = p.model || (p.kind === 'opencode' ? `${p.label} default` : 'no model');
    return `${model} · ${p.label}`;
  }

  function privacyLabel() {
    const p = activeProvider();
    if (!p) return '';
    return p.local ? 'On this Mac' : 'Cloud';
  }

  // --------------------------------------------------------------- rendering --

  function renderStatus(note) {
    const bar = $('aiStatus');
    if (!bar) return;
    bar.replaceChildren();
    const p = activeProvider();
    const chip = el('span', `ai__chip ${p && p.local ? 'is-local' : 'is-cloud'}`);
    chip.textContent = p ? `${privacyLabel()} · ${modelLabel()}` : 'Provider not configured';
    bar.appendChild(chip);

    if (state.doc) {
      const docChip = el('span', 'ai__chip ai__chip--doc');
      if (state.doc.building) {
        const ev = state.indexEvent;
        const pct = ev && Number.isFinite(ev.percent) ? Math.round(ev.percent * 100) : 0;
        docChip.textContent = `Indexing ${state.doc.pageCount || ''} pages… ${pct}%`;
        docChip.classList.add('is-busy');
      } else if (state.doc.indexed) {
        docChip.textContent = `Indexed · ${state.doc.chunkCount} passages${state.doc.embedding ? ' · semantic' : ' · keyword'}`;
      } else if (state.doc.partial) {
        docChip.textContent = 'Index partial — reopening continues where it stopped';
      } else {
        docChip.textContent = 'Not indexed yet';
      }
      bar.appendChild(docChip);
    }

    if (note) {
      const msg = el('span', 'ai__status-note', note);
      bar.appendChild(msg);
    }
  }

  function renderContextChip() {
    const bar = $('aiContext');
    if (!bar) return;
    bar.replaceChildren();
    const mk = (mode, label, disabled) => {
      const b = el('button', `ai__ctx${state.mode === mode ? ' is-active' : ''}`, label);
      b.type = 'button';
      b.disabled = !!disabled;
      b.addEventListener('click', () => {
        state.mode = mode;
        renderContextChip();
      });
      return b;
    };
    const page = window.Reader && window.Reader.page ? window.Reader.page() : 1;
    bar.appendChild(mk('document', 'Whole document'));
    bar.appendChild(mk('page', `Page ${page}`));
    const hasSelection = !!state.selection && state.selection.text;
    bar.appendChild(mk('selection', hasSelection ? 'Selection' : 'Selection (none)', !hasSelection));
    if (state.mode === 'selection' && hasSelection) {
      const preview = el('div', 'ai__ctx-preview', state.selection.text.slice(0, 180));
      bar.appendChild(preview);
    }
  }

  function citationChips(citations) {
    const wrap = el('div', 'ai__cites');
    for (const c of citations || []) {
      const color = window.AIHighlights ? window.AIHighlights.colorFor(c.sourceId) : null;
      const chip = el('button', 'ai__cite');
      chip.type = 'button';
      const num = el('span', 'ai__cite-num', String(c.sourceId).replace(/^S/, ''));
      if (color) {
        chip.style.setProperty('--ai-cite-edge', color.edge);
        num.style.background = color.edge;
      }
      chip.appendChild(num);
      chip.appendChild(el('span', 'ai__cite-page', `p. ${c.page}`));
      chip.title = c.precise === false
        ? 'Exact text coordinates are unavailable for this passage'
        : (c.quote || '').slice(0, 300);
      chip.addEventListener('click', async () => {
        if (!window.AIHighlights) return;
        const res = await window.AIHighlights.focus(c.sourceId);
        if (!res.focused) toast('That passage is on a page that is not rendered yet.');
      });
      wrap.appendChild(chip);
    }
    return wrap;
  }

  /** Split finalized text into prose and citation markers, rendering a chip for
   *  each marker. Text is inserted as text nodes: a model's output is never HTML. */
  /* Inline emphasis the models actually emit.
   *
   * Everything here is built with textContent, so a model that writes markup
   * into an answer can never inject it: the asterisks become a <strong> or
   * nothing at all, and the words stay words. */
  const INLINE_MARKUP = /(\*\*[^*]+\*\*|__[^_]+__|`[^`]+`|\*[^*\s][^*]*\*|_[^_\s][^_]*_)/g;

  function appendMarkdown(host, text) {
    let cursor = 0;
    let m = INLINE_MARKUP.exec(text);
    while (m) {
      if (m.index > cursor) host.appendChild(document.createTextNode(text.slice(cursor, m.index)));
      const token = m[0];
      const inner = token.slice(token.startsWith('**') || token.startsWith('__') ? 2 : 1, token.endsWith('**') || token.endsWith('__') ? -2 : -1);
      const tag = token.startsWith('`') ? 'code' : (token.startsWith('**') || token.startsWith('__')) ? 'strong' : 'em';
      const node = document.createElement(tag);
      node.textContent = inner;
      host.appendChild(node);
      cursor = m.index + token.length;
      m = INLINE_MARKUP.exec(text);
    }
    if (cursor < text.length) host.appendChild(document.createTextNode(text.slice(cursor)));
  }

  /** A line of the answer: [S3] markers become chips, the rest is text. */
  function appendInline(host, text, byId) {
    const re = /\[\s*(S\d+(?:\s*,\s*S\d+)*)\s*\]/g;
    let cursor = 0;
    let m = re.exec(text);
    while (m) {
      if (m.index > cursor) appendMarkdown(host, text.slice(cursor, m.index));
      const ids = m[1].split(',').map((s) => s.trim()).filter((id) => byId.has(id));
      for (const id of ids) host.appendChild(citationChips([byId.get(id)]).firstChild);
      cursor = m.index + m[0].length;
      m = re.exec(text);
    }
    if (cursor < text.length) appendMarkdown(host, text.slice(cursor));
  }

  /**
   * The answer body: paragraphs, bullets and inline emphasis.
   *
   * It used to be one text node, so a model that answered with `**ARSA**` or a
   * bulleted list showed the markup verbatim — which reads as a broken panel
   * even when the answer behind it is right.
   */
  function renderAnswerBody(text, citations) {
    const body = el('div', 'ai-msg__text');
    const byId = new Map((citations || []).map((c) => [c.sourceId, c]));
    const lines = String(text || '').split('\n');
    let list = null;
    for (const raw of lines) {
      const line = raw.replace(/\s+$/, '');
      if (!line.trim()) { list = null; continue; }
      const bullet = /^\s*(?:[-*\u2022]|\d+[.)])\s+/.exec(line);
      if (bullet) {
        if (!list) { list = el('ul', 'ai-list'); body.appendChild(list); }
        const item = el('li');
        appendInline(item, line.slice(bullet[0].length), byId);
        list.appendChild(item);
        continue;
      }
      list = null;
      const heading = /^\s*#{1,4}\s+/.exec(line);
      if (heading) {
        const h = el('div', 'ai-para ai-para--head');
        appendInline(h, line.slice(heading[0].length), byId);
        body.appendChild(h);
        continue;
      }
      const p = el('div', 'ai-para');
      appendInline(p, line, byId);
      body.appendChild(p);
    }
    return body;
  }

  function messageNode(message) {
    const node = el('article', `ai-msg ai-msg--${message.role}`);
    if (message.role === 'user') {
      node.appendChild(el('div', 'ai-msg__bubble', message.text));
      return node;
    }
    const head = el('div', 'ai-msg__head');
    head.appendChild(el('span', 'ai-msg__who', 'Flipbook AI'));
    if (message.model) head.appendChild(el('span', 'ai-msg__model', message.model));
    node.appendChild(head);

    if (message.insufficient) {
      const warn = el('div', 'ai-msg__insufficient', message.text);
      node.appendChild(warn);
    } else if (message.streaming) {
      node.appendChild(el('div', 'ai-msg__text', message.text || ''));
      if (!message.text) node.appendChild(el('div', 'ai-msg__thinking', 'Reading the document…'));
    } else {
      node.appendChild(renderAnswerBody(message.text, message.citations));
    }

    if (message.citations && message.citations.length) {
      node.appendChild(citationChips(message.citations));
    }
    if (message.warnings && message.warnings.length) {
      const warn = el('div', 'ai-msg__warn');
      for (const w of message.warnings) warn.appendChild(el('div', null, w));
      node.appendChild(warn);
    }
    if (message.error) {
      const box = el('div', 'ai-msg__error');
      box.appendChild(el('div', 'ai-msg__error-text', message.error.message));
      if (message.error.code === 'no_credential' || message.error.code === 'not_configured') {
        const b = el('button', 'btn btn--quiet btn--sm', 'Open Settings');
        b.addEventListener('click', () => { if (window.Settings && window.Settings.open) window.Settings.open(); });
        box.appendChild(b);
      }
      if (message.error.code === 'document_unavailable') {
        const b = el('button', 'btn btn--quiet btn--sm', 'Make available offline');
        b.addEventListener('click', () => {
          if (!state.bookId) return;
          window.flipbook.downloadOffline(state.bookId)
            .then(() => toast('Downloaded. Ask again once it finishes.'))
            .catch((err) => toast(err.message, 'error'));
        });
        box.appendChild(b);
      }
      node.appendChild(box);
    }
    return node;
  }

  function renderFeed() {
    const box = feed();
    if (!box) return;
    box.replaceChildren();

    if (!state.bookId && !state.messages.length) {
      box.appendChild(el('div', 'ai-empty', 'Open a book to ask about it.'));
      return;
    }

    if (!state.messages.length && !state.streaming) {
      const intro = el('div', 'ai-intro');
      intro.appendChild(el('div', 'ai-intro__title', 'Ask about this book'));
      intro.appendChild(el('div', 'ai-intro__sub', 'Answers are built from the document’s own passages. Every claim is cited to a page, and the passage behind it is highlighted — temporarily — while you read the answer.'));
      const list = el('div', 'ai-suggestions');
      for (const s of state.suggestions) {
        const b = el('button', 'ai-suggestion', s.label);
        b.type = 'button';
        b.addEventListener('click', () => send(s.question, { mode: s.mode || 'document', section: s.section }));
        list.appendChild(b);
      }
      intro.appendChild(list);
      box.appendChild(intro);
    }

    for (const message of state.messages) box.appendChild(messageNode(message));

    if (state.consentNeeded) {
      const box2 = el('div', 'ai-consent');
      const p = activeProvider();
      box2.appendChild(el('div', 'ai-consent__text', `${p ? p.label : 'This provider'} sends the passages it needs to an endpoint on the internet. Nothing else leaves this Mac, and the PDF itself is never uploaded.`));
      const ok = el('button', 'btn btn--primary btn--sm', 'Allow for this provider');
      ok.addEventListener('click', async () => {
        const res = await api().approve(state.settings.activeProviderId);
        if (res.ok) {
          state.consentNeeded = false;
          renderFeed();
          renderStatus();
        }
      });
      const no = el('button', 'btn btn--quiet btn--sm', 'Use a local model instead');
      no.addEventListener('click', () => { if (window.Settings && window.Settings.open) window.Settings.open(); });
      box2.appendChild(ok);
      box2.appendChild(no);
      box.appendChild(box2);
    }

    if (state.error) box.appendChild(el('div', 'ai-msg__error', state.error));
    box.scrollTop = box.scrollHeight;
  }

  function updateLiveText() {
    // Streaming appends go through the live message node directly: rebuilding the
    // whole feed per token would re-create every highlight chip on every chunk.
    const box = feed();
    if (!box || !state.liveMessage) return;
    const node = box.querySelector('.ai-msg:last-child');
    if (!node) return;
    let text = node.querySelector('.ai-msg__text');
    if (!text) {
      text = el('div', 'ai-msg__text');
      node.appendChild(text);
    }
    const thinking = node.querySelector('.ai-msg__thinking');
    if (thinking) thinking.remove();
    text.textContent = state.liveText;
    text.classList.add('ai-text--shimmer');
    box.scrollTop = box.scrollHeight;
  }

  function finalizeLiveText() {
    const box = feed();
    if (!box) return;
    const text = box.querySelector('.ai-msg:last-child .ai-msg__text');
    if (text) text.classList.remove('ai-text--shimmer');
  }

  // ------------------------------------------------------------------ state --

  async function loadSettings() {
    const res = await api().settings();
    state.settings = res || null;
    const pres = await api().providers();
    state.providers = pres && pres.ok ? pres.data : [];
    renderStatus();
    renderComposer();
  }

  async function loadDoc() {
    if (!state.bookId) return;
    const res = await api().doc(state.bookId);
    if (res && res.ok) {
      state.doc = res.data;
      renderStatus();
      if (!state.doc.indexed && !state.doc.building) {
        await api().index(state.bookId);
      }
    } else if (res && !res.ok) {
      state.doc = null;
      renderStatus(res.message);
    }
  }

  function renderComposer() {
    const input = $('aiInput');
    const sendBtn = $('aiSend');
    const stopBtn = $('aiStop');
    if (!input || !sendBtn || !stopBtn) return;
    // Only a turn in flight blocks sending. Never the absence of a book: a
    // disabled composer is how "chat box does not work" is born.
    sendBtn.disabled = state.streaming;
    stopBtn.hidden = !state.streaming;
    input.disabled = false;
    input.placeholder = state.bookId
      ? 'Ask about this document — Enter to send, Shift+Enter for a new line'
      : 'Open a book, then ask about it';
    renderContextChip();
  }

  // ------------------------------------------------------------------- open --

  async function open() {
    if (state.open) return;
    state.open = true;
    panel().hidden = false;
    document.body.classList.add('ai-open');
    const readerEl = $('reader');
    if (readerEl) readerEl.classList.add('has-drawer-open');
    if (window.AIText) window.AIText.setEnabled(true);
    state.bookId = window.Reader && window.Reader.isOpen() ? window.Reader.bookId : null;
    state.book = window.Reader && window.Reader.isOpen() ? window.Reader.book : null;
    await loadSettings();
    renderFeed();
    renderComposer();
    if (state.bookId) await attachDocument(state.bookId);
    const input = $('aiInput');
    if (input) input.focus();
  }

  async function close() {
    state.open = false;
    panel().hidden = true;
    document.body.classList.remove('ai-open');
    const readerEl = $('reader');
    if (readerEl) readerEl.classList.remove('has-drawer-open');
    if (window.AIText) window.AIText.setEnabled(false);
    if (state.streaming) await stop();
    clearHighlights();
    if (window.AIText) window.AIText.reset();
  }

  function clearHighlights() {
    if (window.AIHighlights) window.AIHighlights.clear();
  }

  /** Bind the panel to a document: new conversation, fresh document state. */
  async function attachDocument(bookId) {
    clearHighlights();
    state.bookId = bookId;
    state.messages = [];
    state.error = null;
    state.selection = null;
    state.mode = 'document';
    const conv = await api().newConversation(bookId);
    if (conv && conv.ok) {
      state.conversationId = conv.data.id;
      state.suggestions = conv.data.suggestions || [];
      $('aiDocName').textContent = conv.data.title || '';
    } else {
      state.conversationId = null;
      state.suggestions = [];
      state.error = conv && conv.message ? conv.message : null;
    }
    renderFeed();
    renderComposer();
    await loadDoc();
  }

  // ------------------------------------------------------------------- send --

  async function stop() {
    if (!state.conversationId) return;
    await api().cancel(state.conversationId).catch(() => {});
  }

  async function ensureConsent() {
    if (!state.settings) return true;
    const res = await api().needsConsent(state.settings.activeProviderId);
    if (res && res.ok && res.data === true) {
      state.consentNeeded = true;
      renderFeed();
      return false;
    }
    state.consentNeeded = false;
    return true;
  }

  async function send(question, { mode = null, section = null } = {}) {
    if (state.streaming) return;
    const text = String(question || '').trim();
    if (!text) return;

    if (!state.bookId) {
      state.messages.push({ role: 'user', text });
      state.messages.push({ role: 'assistant', text: NO_DOCUMENT_MESSAGE });
      renderFeed();
      renderComposer();
      return;
    }
    if (!(await ensureConsent())) return;

    const useMode = mode || state.mode;
    const page = window.Reader && window.Reader.page ? window.Reader.page() : 1;
    const context = { page, selection: state.selection ? state.selection.text : null, section };
    if (useMode === 'selection' && !context.selection) {
      toast('Select some text in the document first.');
      return;
    }

    state.messages.push({ role: 'user', text });
    state.streaming = true;
    state.liveText = '';
    state.error = null;
    state.liveMessage = { role: 'assistant', text: '', streaming: true };
    state.messages.push(state.liveMessage);
    renderFeed();
    renderComposer();
    clearHighlights();

    const res = await api().ask({
      bookId: state.bookId,
      conversationId: state.conversationId,
      question: text,
      mode: useMode === 'followup' ? 'followup' : useMode,
      context
    });

    if (!res || !res.ok) {
      state.streaming = false;
      state.liveMessage = null;
      state.messages.pop();
      state.error = null;
      state.messages.push({
        role: 'assistant',
        text: '',
        error: { code: res ? res.code : 'ai_error', message: res ? res.message : 'The assistant did not respond.' }
      });
      renderFeed();
      renderComposer();
      return;
    }

    state.lastSources = res.data.sources || [];
    // The authoritative answer arrives in the return value; the stream events
    // already painted it, so reconcile rather than duplicate.
    const message = state.liveMessage;
    state.streaming = false;
    if (message) {
      message.streaming = false;
      message.text = res.data.text;
      message.citations = res.data.citations || [];
      message.warnings = res.data.warnings || [];
      message.insufficient = !!res.data.insufficient;
      message.model = res.data.model || null;
    }
    state.liveMessage = null;
    state.lastSources = res.data.sources || [];
    applyEvidenceFor(res.data.citations, res.data.sources);
    renderFeed();
    renderComposer();
    renderStatus();
  }

  /** Highlight exactly the passages the answer cites. */
  function applyEvidenceFor(citations, sources) {
    if (!window.AIHighlights) return;
    const list = (sources || []).filter((s) => (citations || []).some((c) => c.sourceId === s.id));
    if (!list.length) {
      window.AIHighlights.clear();
      return;
    }
    window.AIHighlights.apply(list, { follow: state.settings ? state.settings.followSources !== false : true });
    if (state.settings && state.settings.followSources !== false) {
      const first = list[0];
      if (first) void window.AIHighlights.focus(first.id);
    }
  }

  /** Entry point for the selection context menu. */
  async function askSelection(text, page, mode = 'selection') {
    if (!state.open) await open();
    if (!state.bookId) return;
    if (!(await ensureConsent())) return;
    state.selection = { text, page };
    state.mode = 'selection';
    renderContextChip();
    const question = mode === 'explain'
      ? 'Explain this passage in simple language.'
      : 'What does this passage mean?';
    await send(question, { mode: 'selection' });
  }

  // -------------------------------------------------------------- stream bus --

  function onStream(event) {
    if (!event || !state.open) return;
    if (event.conversationId && state.conversationId && event.conversationId !== state.conversationId) return;
    if (event.type === 'start') {
      state.turnId = event.turnId;
      if (state.liveMessage) {
        state.liveMessage.model = event.model;
      }
      if (Array.isArray(event.sources) && event.sources.length) {
        // Show the evidence as soon as it is known, so the reader can see where
        // the answer is coming from while it is still being written.
        window.AIHighlights && window.AIHighlights.apply(event.sources, { follow: false });
      }
      if (event.context && event.context.note) renderStatus(event.context.note);
      return;
    }
    if (event.type === 'delta') {
      state.liveText += event.text || '';
      if (state.liveMessage) state.liveMessage.text = state.liveText;
      updateLiveText();
      return;
    }
    if (event.type === 'done') {
      finalizeLiveText();
      if (state.liveMessage) {
        state.liveMessage.streaming = false;
        state.liveMessage.text = event.text || state.liveText;
        state.liveMessage.citations = event.citations || [];
        state.liveMessage.warnings = event.warnings || [];
        state.liveMessage.insufficient = !!event.insufficient;
        state.liveMessage.model = event.model || state.liveMessage.model;
      }
      state.lastSources = event.sources || [];
      applyEvidenceFor(event.citations, event.sources);
      renderFeed();
      return;
    }
    if (event.type === 'cancelled') {
      state.streaming = false;
      if (state.liveMessage) {
        state.liveMessage.streaming = false;
        state.liveMessage.text = state.liveText || 'Stopped.';
      }
      state.liveMessage = null;
      renderFeed();
      renderComposer();
      return;
    }
    if (event.type === 'error') {
      state.streaming = false;
      state.liveMessage = null;
      if (state.messages.length && state.messages[state.messages.length - 1].role === 'assistant'
        && !state.messages[state.messages.length - 1].text) {
        state.messages.pop();
      }
      state.messages.push({ role: 'assistant', text: '', error: { code: event.code, message: event.message } });
      renderFeed();
      renderComposer();
    }
  }

  function onIndex(event) {
    if (!event) return;
    state.indexEvent = event;
    if (!state.doc) return;
    if (event.phase === 'done') {
      state.doc = { ...state.doc, indexed: true, building: false, pageCount: event.pages || state.doc.pageCount };
      renderStatus();
    } else if (event.phase === 'failed' || event.phase === 'cancelled') {
      state.doc = { ...state.doc, building: false };
      renderStatus(event.message || (event.phase === 'cancelled' ? 'Indexing stopped.' : 'Indexing failed.'));
    } else if (event.phase === 'start') {
      state.doc = { ...state.doc, building: true };
      renderStatus();
    } else {
      renderStatus();
    }
  }

  // -------------------------------------------------------------- shortcuts --

  function matchesShortcut(e, shortcut) {
    const parts = String(shortcut || 'CmdOrCtrl+Shift+A').split('+').map((p) => p.trim().toLowerCase());
    const wantCmd = parts.includes('cmdorctrl') || parts.includes('cmd');
    const wantShift = parts.includes('shift');
    const wantAlt = parts.includes('alt') || parts.includes('option');
    const keyPart = parts.find((p) => !['cmdorctrl', 'cmd', 'ctrl', 'shift', 'alt', 'option'].includes(p));
    if (!keyPart) return false;
    const mod = e.metaKey || e.ctrlKey;
    if (wantCmd !== mod) return false;
    if (wantShift !== e.shiftKey) return false;
    if (wantAlt !== e.altKey) return false;
    return String(e.key || '').toLowerCase() === keyPart;
  }

  document.addEventListener('keydown', (e) => {
    const shortcut = state.settings ? state.settings.shortcut : 'CmdOrCtrl+Shift+A';
    if (matchesShortcut(e, shortcut)) {
      e.preventDefault();
      if (state.open) close(); else open();
      return;
    }
    if (e.key === 'Escape' && state.open) {
      const active = document.activeElement;
      if (active && active.id === 'aiInput' && active.value) return;
      close();
    }
  });

  // ------------------------------------------------------------------- boot --

  function wire() {
    const panelEl = panel();
    if (!panelEl) return;

    $('aiCloseBtn').addEventListener('click', close);
    $('aiClearHlBtn').addEventListener('click', () => {
      clearHighlights();
      toast('Highlights cleared');
    });
    $('aiNewBtn').addEventListener('click', async () => {
      if (!state.bookId) return;
      clearHighlights();
      await attachDocument(state.bookId);
      toast('Started a new conversation');
    });

    const input = $('aiInput');
    $('aiSend').addEventListener('click', () => {
      const value = input.value;
      if (!value.trim()) return;
      input.value = '';
      void send(value);
    });
    $('aiStop').addEventListener('click', () => stop());
    input.addEventListener('keydown', (e) => {
      if (e.key !== 'Enter') return;
      // A chat box sends on Enter. Requiring Cmd+Enter meant a reader typed a
      // question, pressed Enter and watched nothing happen. Shift+Enter keeps
      // the newline, which is what a multi-line question needs.
      if (e.shiftKey) return;
      if (e.isComposing || e.keyCode === 229) return; // IME candidate selection
      e.preventDefault();
      const value = input.value;
      if (!value.trim()) return;
      input.value = '';
      input.style.height = 'auto';
      void send(value);
    });
    input.addEventListener('input', () => {
      input.style.height = 'auto';
      input.style.height = `${Math.min(180, input.scrollHeight)}px`;
    });

    // A selection made in the document follows into the composer.
    document.addEventListener('selectionchange', () => {
      if (!state.open) return;
      const info = window.AIText ? window.AIText.selectionInfo() : null;
      if (!info) return;
      const changed = !state.selection || state.selection.text !== info.text;
      if (changed) {
        state.selection = info;
        state.mode = 'selection';
        renderContextChip();
      }
    });

    if (api()) {
      api().onStream(onStream);
      api().onIndex(onIndex);
      api().onSettings(() => { void loadSettings(); });
    }

    const toolbarBtn = $('readerAiBtn');
    if (toolbarBtn) toolbarBtn.addEventListener('click', () => (state.open ? close() : open()));

    // Doc events from the viewer.
    window.addEventListener('flipbook:docopen', () => {});
  }

  window.AIAssistant = {
    open,
    close,
    send,
    askSelection,
    onDocumentOpen(book) {
      if (!book) return;
      state.book = book;
      const nameEl = $('aiDocName');
      if (nameEl) nameEl.textContent = book.title || '';
      if (!state.open) return;
      void attachDocument(book.id);
    },
    onDocumentClose() {
      clearHighlights();
      state.bookId = null;
      state.book = null;
      state.conversationId = null;
      state.messages = [];
      state.liveMessage = null;
      state.streaming = false;
      state.doc = null;
      state.selection = null;
      if (window.AIText) window.AIText.reset();
      if (state.open) {
        renderFeed();
        renderComposer();
        renderStatus();
      }
    },
    get isOpen() { return state.open; },
    reloadSettings() { if (state.open) void loadSettings(); },
    get state() { return state; },
    toggle() { return state.open ? close() : open(); }
  };

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', wire);
  else wire();
})();
