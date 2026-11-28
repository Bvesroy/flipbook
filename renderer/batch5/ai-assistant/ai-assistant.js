/* ============================================================================
   Batch 5 · Feature 47 — Source-grounded AI reading assistant (renderer).

   This module is a VIEW, not a reasoner. It never builds a prompt, never
   parses a PDF, and never invents a source. Every claim on screen comes from
   `batch5:ai-assistant:ask`; every quote on screen is a verbatim `quote`
   field of a returned citation.

   Grounding rules enforced here (see docs/batch5/CONTRACT.md §6):

     1. Generated answer text lives in a <div>, never a <blockquote>, and is
        labelled "Assistant answer — not a book quotation".
     2. A citation with source === 'inference' is labelled
        "Inference — not a book quotation" and is NEVER rendered in a
        blockquote.
     3. Only a book citation with confidence >= 0.7 and no needsReview flag
        is rendered in a <blockquote> as a verbatim passage. Low-confidence
        OCR passages are shown in a separate uncertain-passage panel with
        "Review needed — OCR uncertain".
     4. Every citation renders document title, page, chapter/section and the
        passage, and is keyboard-navigable to the book via
        `batch5:workspace-tabs:openAt`.
     5. A citation rail is ALWAYS present. An answer with no verifiable
        citations says so explicitly instead of silently looking verified.
   ========================================================================== */
(() => {
  'use strict';

  const NAME = 'ai-assistant';
  const OP_ASK = 'batch5:ai-assistant:ask';
  const OP_CANCEL = 'batch5:ai-assistant:cancel';
  const OP_OPEN_AT = 'batch5:workspace-tabs:openAt';
  const STREAM_PREFIX = 'batch5:ai-assistant:';

  const SCOPES = [
    { value: 'selection', label: 'Selection' },
    { value: 'page', label: 'Page' },
    { value: 'chapter', label: 'Chapter' },
    { value: 'book', label: 'Book' },
    { value: 'books', label: 'Books' },
    { value: 'library', label: 'Library' }
  ];

  /* Ten reading modes. `suggestion` seeds the suggested-prompt buttons. */
  const MODES = [
    { value: 'answer', label: 'Answer', suggestion: 'What is the main claim in this scope?' },
    { value: 'explain', label: 'Explain', suggestion: 'Explain this passage in plain language.' },
    { value: 'summarize', label: 'Summarize', suggestion: 'Summarize the key points of this scope.' },
    { value: 'evidence', label: 'Find evidence', suggestion: 'Which passages support this claim?' },
    { value: 'compare', label: 'Compare', suggestion: 'How do these passages differ from each other?' },
    { value: 'critique', label: 'Critique', suggestion: 'What assumptions does this argument rely on?' },
    { value: 'concepts', label: 'Key concepts', suggestion: 'List the key concepts and define each one.' },
    { value: 'related', label: 'Related passages', suggestion: 'Find related passages across my books.' },
    { value: 'study', label: 'Study prompts', suggestion: 'Turn this scope into study questions.' },
    { value: 'references', label: 'References', suggestion: 'Which works or references does this draw on?' }
  ];

  const NO_BRIDGE = 'The Batch 5 bridge is unavailable. Load renderer/batch5/bootstrap.js and preload batch5 before opening the assistant.';
  const NO_CITATIONS = 'No verifiable citations were returned for this answer. Treat it as unverified analysis, not as a book finding.';
  const REVIEW_NOTE = 'Review needed — OCR uncertain';
  const INFERENCE_BADGE = 'Inference — not a book quotation';

  let root = null;
  let ctxRef = null;
  let offEvent = null;
  let eventHandler = null;
  let active = null;            // in-flight request descriptor
  let requestSeq = 0;
  let lastQuestion = null;      // for Retry
  let statusTimer = 0;
  let destroyed = false;

  // ---------------------------------------------------------------- helpers --

  function el(tag, cls, text) {
    const node = document.createElement(tag);
    if (cls) node.className = cls;
    if (text != null) node.textContent = String(text);
    return node;
  }

  function q(role) {
    return root ? root.querySelector('[data-b5-role="' + role + '"]') : null;
  }

  function pick(...values) {
    for (const value of values) {
      if (value !== undefined && value !== null && value !== '') return value;
    }
    return null;
  }

  function finite(value, fallback) {
    const n = Number(value);
    return Number.isFinite(n) ? n : fallback;
  }

  function makeRoot(host) {
    const U = window.Batch5Util;
    if (U && typeof U.featureRoot === 'function') return U.featureRoot(NAME, host || document.body);
    const parent = host || document.body;
    let node = parent.querySelector('[data-b5="' + NAME + '"]');
    if (!node) {
      node = el('div', 'b5-root b5-ai-assistant');
      node.setAttribute('data-b5', NAME);
      parent.appendChild(node);
    }
    return node;
  }

  function call(op, payload) {
    const bridge = ctxRef && ctxRef.bridge;
    if (!bridge || typeof bridge.call !== 'function') return Promise.reject(new Error(NO_BRIDGE));
    try {
      const out = bridge.call(op, payload || {});
      return out && typeof out.then === 'function' ? out : Promise.resolve(out);
    } catch (err) {
      return Promise.reject(err);
    }
  }

  function subscribe(handler) {
    const bridge = ctxRef && ctxRef.bridge;
    if (!bridge || typeof bridge.onEvent !== 'function') return null;
    try {
      const off = bridge.onEvent(handler);
      if (typeof off === 'function') return off;
      if (off && typeof off.dispose === 'function') return () => off.dispose();
      // onEvent may not expose an unsubscribe in this bridge version. The
      // handler still guards on `destroyed`/`active`, so late events are inert.
      return null;
    } catch (_) {
      return null;
    }
  }

  function unwrap(res) {
    if (!res) throw new Error('The assistant did not respond.');
    if (res.ok === false) throw new Error(res.message || res.error || 'The assistant could not answer.');
    let value = Object.prototype.hasOwnProperty.call(res, 'data') ? (res.data || {}) : res;
    // Tolerate an extra envelope level from the service without trusting it.
    if (value && !pick(value.text, value.answer, value.citations) && value.result) value = value.result;
    return value && typeof value === 'object' ? value : {};
  }

  // ------------------------------------------------- pure grounding helpers --
  // Exposed on the public API so tests can assert these rules without DOM.

  /** Normalize one citation into the renderer's display shape. */
  function normalizeCitation(raw) {
    const c = raw && typeof raw === 'object' ? raw : {};
    const source = c.source === 'inference' ? 'inference' : 'book';
    const confidence = c.confidence == null ? null : finite(c.confidence, null);
    const uncertainByConfidence = source === 'book' && confidence != null && confidence < 0.7;
    const needsReview = !!(c.needsReview || uncertainByConfidence);
    return {
      documentId: pick(c.documentId, c.bookId, c.docId),
      title: pick(c.title, c.documentTitle, c.docTitle) || 'Untitled document',
      page: pick(c.page, c.pageNumber, c.location && c.location.page),
      chapter: pick(c.chapter, c.chapterTitle),
      section: pick(c.section, c.sectionTitle),
      quote: pick(c.quote, c.passage, c.text),
      confidence,
      source,
      needsReview,
      raw: c
    };
  }

  /** Which visual treatment a citation is allowed to use. */
  function citationKind(c) {
    if (c.source === 'inference') return 'inference';
    if (c.needsReview) return 'uncertain';
    return 'quote';
  }

  /** Should the answer show the OCR review banner? */
  function answerNeedsReview(data, citations) {
    if (data && (data.needsReview === true || data.needsOcrReview === true)) return true;
    return citations.some((c) => c.needsReview);
  }

  // ------------------------------------------------------------ read context --

  function detectContext() {
    const Reader = window.Reader;
    let isOpen = false;
    try {
      isOpen = !!(Reader && typeof Reader.isOpen === 'function' && Reader.isOpen());
    } catch (_) { /* feature-detected only */ }
    const bookId = isOpen ? pick(Reader.bookId, Reader.book && Reader.book.id) : null;
    let page = null;
    let chapter = null;
    try {
      if (isOpen && typeof Reader.page === 'function') page = Reader.page();
      if (isOpen && typeof Reader.chapter === 'function') chapter = Reader.chapter();
    } catch (_) { /* read-only best effort */ }

    let selection = ctxRef && ctxRef.selectionRef;
    if (typeof selection === 'function') {
      try { selection = selection(); } catch (_) { selection = null; }
    }
    if (typeof selection === 'string' && selection.trim()) selection = { text: selection, quote: selection };
    if (!selection || typeof selection !== 'object' || !pick(selection.text, selection.quote)) {
      try {
        const sel = typeof window.getSelection === 'function' ? window.getSelection() : null;
        const text = sel && sel.toString ? sel.toString().trim() : '';
        if (text) selection = { text, quote: text };
      } catch (_) { /* no selection API in this host */ }
    }
    return { isOpen, bookId, page, chapter, selection: selection || null };
  }

  function selectionRefFor(payload) {
    const sel = payload.selection;
    if (!sel) return null;
    return {
      text: pick(sel.text, sel.quote),
      quote: pick(sel.quote, sel.text),
      page: pick(sel.page, payload.page),
      chapter: pick(sel.chapter, payload.chapter),
      bookId: pick(sel.bookId, sel.documentId, payload.bookId),
      rect: sel.rect || null
    };
  }

  function currentPayload(question) {
    const scope = q('scope') ? q('scope').value : 'book';
    const mode = q('mode') ? q('mode').value : 'answer';
    const context = detectContext();
    const booksRaw = q('books') ? q('books').value : '';
    const bookIds = scope === 'books'
      ? booksRaw.split(',').map((s) => s.trim()).filter(Boolean)
      : [];
    const payload = {
      scope,
      question,
      mode,
      selectionRef: selectionRefFor(context),
      requestId: null,
      bookIds
    };
    if (scope === 'books') payload.bookId = null;
    else payload.bookId = context.bookId;
    payload.page = context.page;
    payload.chapter = context.chapter;
    return payload;
  }

  // --------------------------------------------------------------- rendering --

  function renderContext() {
    const bar = q('context');
    if (!bar) return;
    bar.replaceChildren();
    const c = detectContext();
    const scope = q('scope') ? q('scope').value : 'book';
    const bits = [];
    if (c.bookId != null) bits.push('Book ' + c.bookId);
    if (c.page != null && c.page !== '') bits.push('Page ' + c.page);
    if (c.chapter) bits.push(String(c.chapter));
    if (scope === 'selection') {
      const text = c.selection && pick(c.selection.text, c.selection.quote);
      bits.push(text ? 'Selection: ' + String(text).slice(0, 60) + (String(text).length > 60 ? '…' : '')
                     : 'No selection captured');
    }
    bar.appendChild(el('span', 'b5-ai-context__label', 'Reading context'));
    bar.appendChild(el('span', 'b5-ai-context__value', bits.length ? bits.join(' · ') : 'No document open'));
    if (scope === 'selection' && !(c.selection && pick(c.selection.text, c.selection.quote))) {
      bar.appendChild(el('span', 'b5-ai-context__hint', 'Select text in the reader, or switch scope.'));
    }
  }

  function setStatus(message, kind) {
    const node = q('status');
    if (!node) return;
    node.textContent = message || '';
    node.setAttribute('data-kind', kind || 'idle');
    if (statusTimer) clearTimeout(statusTimer);
    if (kind === 'idle' || kind === 'ready') {
      statusTimer = setTimeout(() => {
        if (node && node.textContent === message) node.textContent = '';
      }, 5000);
    }
  }

  function renderEmpty() {
    const feed = q('feed');
    if (!feed) return;
    feed.replaceChildren();
    const wrap = el('div', 'b5-ai-empty');
    wrap.appendChild(el('div', 'b5-ai-empty__title', 'Ask about what you are reading'));
    wrap.appendChild(el('div', 'b5-ai-empty__body',
      'Answers are grounded in the pages of your books. Every claim is paired with its source; you can open the exact passage from the citations rail.'));

    const suggestions = el('div', 'b5-ai-suggestions');
    suggestions.setAttribute('aria-label', 'Suggested questions');
    const modeValue = q('mode') ? q('mode').value : 'answer';
    const mode = MODES.find((m) => m.value === modeValue) || MODES[0];
    const button = el('button', 'b5-ai-suggestion', mode.suggestion);
    button.type = 'button';
    button.addEventListener('click', () => {
      const input = q('question');
      if (input) { input.value = mode.suggestion; input.focus(); }
    });
    suggestions.appendChild(button);
    wrap.appendChild(suggestions);
    feed.appendChild(wrap);
    feed.setAttribute('aria-live', 'off');
  }

  function questionNode(question, modeLabel, scopeLabel) {
    const node = el('article', 'b5-ai-turn b5-ai-turn--user');
    const meta = el('div', 'b5-ai-turn__meta');
    meta.appendChild(el('span', 'b5-ai-turn__who', 'You'));
    meta.appendChild(el('span', 'b5-ai-turn__tag', modeLabel + ' · ' + scopeLabel));
    node.appendChild(meta);
    node.appendChild(el('div', 'b5-ai-turn__question', question));
    return node;
  }

  function answerNode(modeLabel, scopeLabel) {
    const node = el('article', 'b5-ai-answer');
    node.setAttribute('data-state', 'streaming');
    const meta = el('div', 'b5-ai-turn__meta');
    meta.appendChild(el('span', 'b5-ai-turn__who', 'Assistant answer — not a book quotation'));
    meta.appendChild(el('span', 'b5-ai-turn__tag', modeLabel + ' · ' + scopeLabel));
    node.appendChild(meta);

    const body = el('div', 'b5-ai-answer__body');
    const text = el('div', 'b5-ai-answer__text b5-ai-text--shimmer');
    text.setAttribute('data-b5-role', 'liveAnswer');
    text.appendChild(el('span', 'b5-ai-answer__thinking', 'Reading the selected scope…'));
    body.appendChild(text);
    node.appendChild(body);

    const rail = el('section', 'b5-ai-rail');
    rail.setAttribute('aria-label', 'Citations');
    rail.appendChild(el('h4', 'b5-ai-rail__title', 'Citations'));
    rail.appendChild(el('div', 'b5-ai-rail__pending', 'Sources are gathered as the answer completes.'));
    node.appendChild(rail);
    return node;
  }

  function appendInline(host, text, citations) {
    const re = /\[\s*(?:S)?(\d+)\s*\]/g;
    let cursor = 0;
    let m = re.exec(text);
    while (m) {
      if (m.index > cursor) host.appendChild(document.createTextNode(text.slice(cursor, m.index)));
      const index = Number(m[1]) - 1;
      if (citations[index]) {
        const marker = el('button', 'b5-ai-inline-cite', '[' + (index + 1) + ']');
        marker.type = 'button';
        marker.setAttribute('aria-label', 'Go to citation ' + (index + 1));
        marker.addEventListener('click', () => {
          const target = host.closest('.b5-ai-answer');
          const card = target && target.querySelector('[data-b5-cite-index="' + index + '"]');
          if (card) { card.scrollIntoView({ block: 'nearest' }); card.focus(); }
        });
        host.appendChild(marker);
      } else {
        host.appendChild(document.createTextNode(m[0]));
      }
      cursor = m.index + m[0].length;
      m = re.exec(text);
    }
    if (cursor < text.length) host.appendChild(document.createTextNode(text.slice(cursor)));
  }

  /* Render answer prose as paragraphs and lists, using text nodes only.
     A model cannot inject markup, and no generated text ever becomes a
     blockquote or is given a book attribution. */
  function renderAnswerText(host, text, citations) {
    host.replaceChildren();
    const value = String(text == null ? '' : text);
    if (!value.trim()) {
      host.appendChild(el('div', 'b5-ai-answer__thinking', 'No answer text was returned.'));
      return;
    }
    let list = null;
    for (const raw of value.split('\n')) {
      const line = raw.replace(/\s+$/, '');
      if (!line.trim()) { list = null; continue; }
      const bullet = /^\s*(?:[-*\u2022]|\d+[.)])\s+/.exec(line);
      if (bullet) {
        if (!list) { list = el('ul', 'b5-ai-list'); host.appendChild(list); }
        const item = el('li');
        appendInline(item, line.slice(bullet[0].length), citations);
        list.appendChild(item);
        continue;
      }
      list = null;
      const p = el('p', 'b5-ai-para');
      appendInline(p, line, citations);
      host.appendChild(p);
    }
  }

  function locationLabel(c) {
    const bits = [];
    if (c.chapter) bits.push('Chapter: ' + String(c.chapter));
    if (c.section) bits.push('Section: ' + String(c.section));
    bits.push(c.page == null || c.page === '' ? 'Page: not reported' : 'Page ' + c.page);
    return bits.join(' · ');
  }

  function passageBlock(c, kind) {
    const text = c.quote == null || c.quote === '' ? 'No passage text was returned.' : String(c.quote);
    if (kind === 'inference') {
      const wrap = el('div', 'b5-ai-cite__passage b5-ai-cite__passage--inference');
      wrap.appendChild(el('span', 'b5-ai-cite__badge b5-ai-cite__badge--inference', INFERENCE_BADGE));
      wrap.appendChild(el('div', 'b5-ai-cite__inference-text', text));
      return wrap;
    }
    if (kind === 'uncertain') {
      const wrap = el('div', 'b5-ai-cite__passage b5-ai-cite__passage--uncertain');
      wrap.appendChild(el('span', 'b5-ai-cite__badge b5-ai-cite__badge--review', REVIEW_NOTE));
      wrap.appendChild(el('div', 'b5-ai-cite__uncertain-text', text));
      return wrap;
    }
    // The ONLY place a quotation mark appears: a verbatim book quote with
    // reported confidence >= 0.7 and no review flag.
    const quote = el('blockquote', 'b5-ai-cite__quote');
    quote.appendChild(el('span', 'b5-ai-cite__badge b5-ai-cite__badge--verbatim', 'Verbatim from the book'));
    quote.appendChild(el('div', 'b5-ai-cite__quote-text', text));
    return quote;
  }

  function citationCard(c, index) {
    const kind = citationKind(c);
    const card = el('div', 'b5-ai-cite b5-ai-cite--' + kind);
    card.setAttribute('role', 'button');
    card.tabIndex = 0;
    card.setAttribute('data-b5-cite-index', String(index));
    card.setAttribute('aria-label',
      'Open ' + c.title + (c.page != null ? ', page ' + c.page : '') + ' at this passage');

    const meta = el('div', 'b5-ai-cite__meta');
    meta.appendChild(el('span', 'b5-ai-cite__title', c.title));
    meta.appendChild(el('span', 'b5-ai-cite__loc', locationLabel(c)));
    card.appendChild(meta);

    if (c.confidence != null && kind === 'quote') {
      card.appendChild(el('span', 'b5-ai-cite__confidence',
        'Confidence ' + c.confidence.toFixed(2)));
    }
    card.appendChild(passageBlock(c, kind));
    card.appendChild(el('span', 'b5-ai-cite__open', 'Open at this passage →'));

    const navigate = () => {
      if (!c.documentId && c.page == null) return;
      const payload = {
        bookId: c.documentId,
        page: c.page,
        quote: c.quote,
        chapter: c.chapter,
        section: c.section,
        source: c.source
      };
      call(OP_OPEN_AT, payload).catch(() => {
        setStatus('Could not open that passage in the reader.', 'error');
      });
    };
    card.addEventListener('click', navigate);
    card.addEventListener('keydown', (event) => {
      if (event.key === 'Enter' || event.key === ' ' || event.key === 'Spacebar') {
        event.preventDefault();
        navigate();
      }
    });
    return card;
  }

  function renderRail(rail, citations) {
    rail.replaceChildren();
    const title = el('h4', 'b5-ai-rail__title', 'Citations');
    title.appendChild(el('span', 'b5-ai-rail__count', String(citations.length)));
    rail.appendChild(title);
    if (!citations.length) {
      rail.appendChild(el('p', 'b5-ai-rail__empty', NO_CITATIONS));
      rail.setAttribute('data-state', 'empty');
      return;
    }
    rail.setAttribute('data-state', 'filled');
    const list = el('ol', 'b5-ai-rail__list');
    citations.forEach((c, i) => {
      const item = el('li', 'b5-ai-rail__item');
      item.appendChild(citationCard(c, i));
      list.appendChild(item);
    });
    rail.appendChild(list);
  }

  function renderReviewBanner(node, needed) {
    let banner = node.querySelector('[data-b5-role="review"]');
    if (!needed) { if (banner) banner.remove(); return; }
    if (!banner) {
      banner = el('div', 'b5-ai-review');
      banner.setAttribute('data-b5-role', 'review');
      banner.setAttribute('role', 'status');
      node.insertBefore(banner, node.querySelector('.b5-ai-rail'));
    }
    banner.textContent = REVIEW_NOTE;
  }

  function renderError(node, message, retry) {
    node.setAttribute('data-state', 'error');
    node.replaceChildren();
    const box = el('div', 'b5-ai-error');
    box.setAttribute('role', 'alert');
    box.appendChild(el('div', 'b5-ai-error__title', 'The assistant could not answer'));
    box.appendChild(el('div', 'b5-ai-error__body', message || 'The request failed.'));
    if (retry) {
      const button = el('button', 'b5-ai-btn b5-ai-btn--quiet', 'Retry');
      button.type = 'button';
      button.addEventListener('click', () => { if (lastQuestion) send(lastQuestion); });
      box.appendChild(button);
    }
    node.appendChild(box);
    const rail = el('section', 'b5-ai-rail');
    rail.setAttribute('aria-label', 'Citations');
    rail.setAttribute('data-state', 'empty');
    rail.appendChild(el('p', 'b5-ai-rail__empty', 'Citations: none — the request failed.'));
    node.appendChild(rail);
  }

  // --------------------------------------------------------------- request --

  function setBusy(busy) {
    const sendBtn = q('send');
    const cancelBtn = q('cancel');
    const input = q('question');
    if (sendBtn) sendBtn.disabled = busy;
    if (cancelBtn) cancelBtn.hidden = !busy;
    if (input) input.disabled = false; // never disable the composer for a missing prerequisite
    const feed = q('feed');
    if (feed) feed.setAttribute('aria-busy', busy ? 'true' : 'false');
  }

  function finalize(data) {
    if (!active || active.settled || active.cancelled) return;
    active.settled = true;
    const node = active.node;
    const answer = data && typeof data === 'object' ? data : {};
    const text = pick(answer.text, answer.answer, answer.content, answer.markdown) || '';
    const rawCitations = Array.isArray(answer.citations) ? answer.citations : [];
    const citations = rawCitations.map(normalizeCitation);
    const needsReview = answerNeedsReview(answer, citations);

    node.setAttribute('data-state', 'complete');
    const body = node.querySelector('.b5-ai-answer__body');
    const rail = node.querySelector('.b5-ai-rail');
    if (body) {
      body.replaceChildren();
      const label = el('div', 'b5-ai-answer__disclaimer', 'Assistant answer — not a book quotation');
      body.appendChild(label);
      const textNode = el('div', 'b5-ai-answer__text');
      textNode.setAttribute('data-b5-role', 'answerText');
      renderAnswerText(textNode, text, citations);
      body.appendChild(textNode);
      if (!text.trim() && !citations.length) {
        body.appendChild(el('div', 'b5-ai-note', 'The assistant returned neither answer text nor citations.'));
      }
    }
    if (rail) renderRail(rail, citations);
    renderReviewBanner(node, needsReview);

    const feed = q('feed');
    if (feed) { feed.setAttribute('aria-live', 'polite'); feed.scrollTop = feed.scrollHeight; }
    setBusy(false);
    active = null;
    setStatus(citations.length
      ? 'Answer ready — ' + citations.length + ' citation' + (citations.length === 1 ? '' : 's') + '.'
      : 'Answer ready — no citations returned.', 'ready');
  }

  function handleError(message) {
    if (!active || active.settled || active.cancelled) return;
    active.settled = true;
    const node = active.node;
    renderError(node, message, true);
    const feed = q('feed');
    if (feed) feed.setAttribute('aria-live', 'polite');
    setBusy(false);
    active = null;
    setStatus('The request failed.', 'error');
  }

  function stopLocally(message) {
    if (!active || active.settled) return;
    active.cancelled = true;
    active.settled = true;
    const node = active.node;
    node.setAttribute('data-state', 'stopped');
    const text = node.querySelector('[data-b5-role="liveAnswer"]');
    if (text) {
      text.classList.remove('b5-ai-text--shimmer');
      const partial = active.liveText.trim();
      if (!partial) text.textContent = 'Stopped before any answer text arrived.';
    }
    const rail = node.querySelector('.b5-ai-rail');
    if (rail) {
      rail.replaceChildren();
      rail.appendChild(el('p', 'b5-ai-rail__empty', 'Stopped — no verified citations were delivered.'));
    }
    node.appendChild(el('div', 'b5-ai-note', message || 'Stopped. Any partial text above is not verified.'));
    setBusy(false);
    active = null;
    setStatus('Stopped. Partial text is not verified.', 'idle');
    const feed = q('feed');
    if (feed) feed.setAttribute('aria-live', 'polite');
  }

  function cancel() {
    if (!active || active.settled) return;
    const id = active.id;
    stopLocally();
    call(OP_CANCEL, { requestId: id }).catch(() => {
      // Best effort: the documented contract only names :ask. Local state
      // already ignores late events and a late :ask resolution.
    });
  }

  function onBridgeEvent(event) {
    if (destroyed || !event || !active || active.settled || active.cancelled) return;
    const op = event.op || event.channel || event.operation || '';
    if (op && String(op).indexOf(STREAM_PREFIX) !== 0) return;
    const id = pick(event.requestId, event.turnId, event.id, event.requestID);
    if (id != null && String(id) !== String(active.id)) return;
    const type = String(pick(event.type, event.phase, event.event, op ? String(op).slice(STREAM_PREFIX.length) : '') || '').toLowerCase();

    if (type === 'delta' || type === 'chunk' || type === 'token' || type === 'text') {
      const delta = pick(event.text, event.delta, event.content, event.chunk);
      if (delta == null) return;
      active.liveText += String(delta);
      const node = active.node.querySelector('[data-b5-role="liveAnswer"]');
      if (node) {
        const thinking = node.querySelector('.b5-ai-answer__thinking');
        if (thinking) thinking.remove();
        node.textContent = active.liveText;
        node.classList.add('b5-ai-text--shimmer');
      }
      const feed = q('feed');
      if (feed) feed.scrollTop = feed.scrollHeight;
      return;
    }
    if (type === 'done' || type === 'final' || type === 'complete' || type === 'result') {
      finalize(event.data || event);
      return;
    }
    if (type === 'cancelled' || type === 'cancel' || type === 'stopped') {
      stopLocally();
      return;
    }
    if (type === 'error' || type === 'failed') {
      handleError(pick(event.message, event.error) || 'The assistant reported an error.');
    }
  }

  function minimalPayload(payload) {
    return { scope: payload.scope, question: payload.question, mode: payload.mode, selectionRef: payload.selectionRef };
  }

  function send(question) {
    if (destroyed) return Promise.resolve();
    const text = String(question == null ? '' : question).trim();
    if (!text) return Promise.resolve();
    if (active && !active.settled) {
      setStatus('An answer is already in progress. Cancel it first.', 'idle');
      return Promise.resolve();
    }
    lastQuestion = text;
    const feed = q('feed');
    if (feed && feed.querySelector('.b5-ai-empty')) feed.replaceChildren();
    if (feed) feed.setAttribute('aria-live', 'off');

    const payload = currentPayload(text);
    const id = 'b5ai_' + Date.now().toString(36) + '_' + (++requestSeq);
    payload.requestId = id;
    const scopeLabel = (SCOPES.find((s) => s.value === payload.scope) || SCOPES[5]).label;
    const modeLabel = (MODES.find((m) => m.value === payload.mode) || MODES[0]).label;

    if (feed) feed.appendChild(questionNode(text, modeLabel, scopeLabel));
    const node = answerNode(modeLabel, scopeLabel);
    if (feed) feed.appendChild(node);
    active = { id, node, liveText: '', settled: false, cancelled: false };
    setBusy(true);
    setStatus('Reading the selected scope…', 'busy');
    const input = q('question');
    if (input) input.value = '';

    const execute = (body) => call(OP_ASK, body).then((res) => {
      if (!active || active.id !== id || active.cancelled) return;
      finalize(unwrap(res));
    });

    return execute(payload).catch((err) => {
      if (!active || active.id !== id || active.cancelled) return;
      const message = err && err.message ? err.message : String(err);
      // Some core validators reject unknown keys. Retry once with only the
      // four fields documented in CONTRACT §5; never retry other failures.
      if (/unknown|unexpected|unrecognized/i.test(message)) {
        return execute(minimalPayload(payload)).catch((err2) => {
          handleError(err2 && err2.message ? err2.message : String(err2));
        });
      }
      handleError(message);
    });
  }

  // ------------------------------------------------------------- mount API --

  function build() {
    root = makeRoot(ctxRef && ctxRef.host);
    root.replaceChildren();
    root.setAttribute('role', 'region');
    root.setAttribute('aria-label', 'Source-grounded reading assistant');

    const head = el('header', 'b5-ai-head');
    head.appendChild(el('h2', 'b5-ai-head__title', 'Reading assistant'));
    head.appendChild(el('p', 'b5-ai-head__sub', 'Grounded in your books — every claim carries its source.'));
    root.appendChild(head);

    const controls = el('div', 'b5-ai-controls');
    const scopeField = el('label', 'b5-ai-field');
    scopeField.appendChild(el('span', 'b5-ai-field__label', 'Scope'));
    const scope = el('select', 'b5-ai-select');
    scope.setAttribute('data-b5-role', 'scope');
    scope.setAttribute('aria-label', 'Answer scope');
    SCOPES.forEach((s) => {
      const option = el('option', '', s.label);
      option.value = s.value;
      if (s.value === 'book') option.selected = true;
      scope.appendChild(option);
    });
    scopeField.appendChild(scope);
    controls.appendChild(scopeField);

    const modeField = el('label', 'b5-ai-field');
    modeField.appendChild(el('span', 'b5-ai-field__label', 'Mode'));
    const mode = el('select', 'b5-ai-select');
    mode.setAttribute('data-b5-role', 'mode');
    mode.setAttribute('aria-label', 'Answer mode');
    MODES.forEach((m) => {
      const option = el('option', '', m.label);
      option.value = m.value;
      if (m.value === 'answer') option.selected = true;
      mode.appendChild(option);
    });
    modeField.appendChild(mode);
    controls.appendChild(modeField);

    const booksField = el('label', 'b5-ai-field');
    booksField.setAttribute('data-b5-role', 'booksField');
    booksField.hidden = true;
    booksField.appendChild(el('span', 'b5-ai-field__label', 'Book IDs'));
    const books = el('input', 'b5-ai-input');
    books.type = 'text';
    books.setAttribute('data-b5-role', 'books');
    books.setAttribute('aria-label', 'Book IDs, comma separated');
    books.placeholder = '1, 2, 3';
    booksField.appendChild(books);
    controls.appendChild(booksField);
    root.appendChild(controls);

    const context = el('div', 'b5-ai-context');
    context.setAttribute('data-b5-role', 'context');
    root.appendChild(context);

    const feed = el('div', 'b5-ai-feed');
    feed.setAttribute('data-b5-role', 'feed');
    feed.setAttribute('aria-live', 'off');
    feed.setAttribute('aria-busy', 'false');
    root.appendChild(feed);

    const composer = el('form', 'b5-ai-composer');
    composer.setAttribute('data-b5-role', 'composer');
    const input = el('textarea', 'b5-ai-input b5-ai-composer__input');
    input.setAttribute('data-b5-role', 'question');
    input.setAttribute('aria-label', 'Question');
    input.placeholder = 'Ask a question — Enter to send, Shift+Enter for a new line';
    input.rows = 2;
    composer.appendChild(input);

    const actions = el('div', 'b5-ai-actions');
    const sendBtn = el('button', 'b5-ai-btn b5-ai-btn--primary', 'Ask');
    sendBtn.type = 'submit';
    sendBtn.setAttribute('data-b5-role', 'send');
    const cancelBtn = el('button', 'b5-ai-btn b5-ai-btn--quiet', 'Cancel');
    cancelBtn.type = 'button';
    cancelBtn.setAttribute('data-b5-role', 'cancel');
    cancelBtn.hidden = true;
    actions.appendChild(sendBtn);
    actions.appendChild(cancelBtn);
    composer.appendChild(actions);
    root.appendChild(composer);

    const status = el('div', 'b5-ai-status');
    status.setAttribute('data-b5-role', 'status');
    status.setAttribute('role', 'status');
    status.setAttribute('aria-live', 'polite');
    status.setAttribute('data-kind', 'idle');
    root.appendChild(status);
  }

  function wire() {
    if (!root) return;
    root.addEventListener('submit', (event) => {
      if (event.target !== q('composer')) return;
      event.preventDefault();
      const input = q('question');
      const value = input ? input.value : '';
      void send(value);
    });
    root.addEventListener('click', (event) => {
      const cancelBtn = q('cancel');
      if (cancelBtn && (event.target === cancelBtn || cancelBtn.contains(event.target))) cancel();
    });
    root.addEventListener('keydown', (event) => {
      const input = q('question');
      if (event.target !== input || event.key !== 'Enter') return;
      if (event.shiftKey || event.isComposing || event.keyCode === 229) return;
      event.preventDefault();
      void send(input.value);
    });
    root.addEventListener('change', (event) => {
      if (event.target === q('scope')) {
        const field = q('booksField');
        if (field) field.hidden = q('scope').value !== 'books';
        renderContext();
        renderEmpty();
      } else if (event.target === q('mode')) {
        renderEmpty();
      }
    });
  }

  const api = {
    name: NAME,
    init(ctx) {
      if (destroyed || root) return api;
      ctxRef = ctx || {};
      destroyed = false;
      try {
        build();
        wire();
        renderContext();
        renderEmpty();
        eventHandler = onBridgeEvent;
        offEvent = subscribe(eventHandler);
      } catch (_) {
        // Never throw when the reader is closed or the bridge is absent.
        destroy();
      }
      return api;
    },
    destroy() {
      if (destroyed) return;
      destroyed = true;
      if (offEvent) { try { offEvent(); } catch (_) { /* ignore */ } }
      offEvent = null;
      eventHandler = null;
      if (active) { active.cancelled = true; active.settled = true; active = null; }
      if (statusTimer) { clearTimeout(statusTimer); statusTimer = 0; }
      if (root && root.parentNode) root.parentNode.removeChild(root);
      root = null;
      ctxRef = null;
      lastQuestion = null;
    },
    // Exposed for unit tests and for other Batch 5 features; read-only helpers.
    ask: send,
    cancel,
    normalizeCitation,
    citationKind,
    answerNeedsReview,
    scopes: SCOPES.map((s) => s.value),
    modes: MODES.map((m) => m.value)
  };

  window.Batch5 = window.Batch5 || {};
  window.Batch5[NAME] = api;
})();
