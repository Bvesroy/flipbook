/* Research Lab — multi-document research chat.
   Answers are displayed with their citations; an answer without citations is
   labelled unverified analysis rather than treated as a finding. */
(function (root, factory) {
  var api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) root.LabChat = api;
})(typeof window !== 'undefined' ? window : null, function () {
  'use strict';

  var SCOPES = [
    ['document', 'One document'], ['documents', 'Multiple documents'],
    ['collection', 'Collection'], ['subject', 'Subject'],
    ['project', 'Research project'], ['library', 'Whole library']
  ];
  var state = { host: null, conversationId: null, conversation: null, scope: 'library', documents: '', busy: false };
  function core() { return window.LabCore || {}; }
  function el(tag, cls, text) {
    var C = core();
    if (typeof C.el === 'function') return C.el(tag, cls, text);
    var n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text != null) n.textContent = String(text);
    return n;
  }
  function bridge() { return (window.flipbook && window.flipbook.lab) || null; }

  function mount(host) {
    state.host = host;
    while (host.firstChild) host.removeChild(host.firstChild);
    var scopeRow = el('div', 'rl-chat__scope');
    var select = el('select', 'rl-select');
    select.setAttribute('aria-label', 'Chat scope');
    SCOPES.forEach(function (pair) {
      var opt = el('option', '', pair[1]);
      opt.value = pair[0];
      if (pair[0] === state.scope) opt.selected = true;
      select.appendChild(opt);
    });
    select.addEventListener('change', function () { state.scope = select.value; startConversation(); });
    scopeRow.appendChild(select);
    var docs = el('input', 'rl-input');
    docs.placeholder = 'Document IDs (comma separated, optional)';
    docs.setAttribute('aria-label', 'Document IDs');
    docs.value = state.documents;
    docs.addEventListener('change', function () { state.documents = docs.value; });
    scopeRow.appendChild(docs);
    host.appendChild(scopeRow);

    var feed = el('div', 'rl-chat__feed');
    feed.setAttribute('aria-live', 'polite');
    feed.dataset.rlSlot = 'chatFeed';
    host.appendChild(feed);

    var composer = el('div', 'rl-chat__composer');
    var input = el('textarea', 'rl-input rl-chat__input');
    input.rows = 2;
    input.placeholder = 'Ask across the selected documents…';
    input.setAttribute('aria-label', 'Research question');
    input.dataset.rlSlot = 'chatInput';
    input.addEventListener('keydown', function (event) {
      if (event.key === 'Enter' && !event.shiftKey) { event.preventDefault(); send(); }
    });
    composer.appendChild(input);
    var actions = el('div', 'rl-chat__actions');
    var sendBtn = el('button', 'rl-btn rl-btn--primary rl-btn--sm', 'Ask');
    sendBtn.type = 'button';
    sendBtn.addEventListener('click', send);
    actions.appendChild(sendBtn);
    var stop = el('button', 'rl-btn rl-btn--sm', 'Stop');
    stop.type = 'button';
    stop.addEventListener('click', cancel);
    actions.appendChild(stop);
    composer.appendChild(actions);
    host.appendChild(composer);
    renderFeed();
    listConversations();
  }

  function scopeParams() {
    var ids = state.documents.split(',').map(function (s) { return s.trim(); }).filter(Boolean);
    return {
      scope: state.scope,
      documentIds: ids,
      collectionIds: state.scope === 'collection' ? ids : [],
      projectIds: state.scope === 'project' ? ids : []
    };
  }

  function startConversation() {
    core().call(bridge(), 'chatNew', [scopeParams()]).then(function (res) {
      if (!res.ok) { core().toast(res.error); return; }
      state.conversationId = res.data && (res.data.id || res.data.conversationId);
      state.conversation = res.data;
      renderFeed();
    });
  }

  function send() {
    var input = state.host.querySelector('[data-rl-slot="chatInput"]');
    var question = input ? input.value.trim() : '';
    if (!question) return;
    if (state.busy) return;
    state.busy = true;
    var params = scopeParams();
    params.question = question;
    if (state.conversationId) params.conversationId = state.conversationId;
    core().call(bridge(), 'chatAsk', [params]).then(function (res) {
      state.busy = false;
      if (!res.ok) { core().toast(res.error); return; }
      var data = res.data || {};
      if (data.id || data.conversationId) state.conversationId = data.id || data.conversationId;
      if (input) input.value = '';
      state.conversation = data.conversation || data;
      renderFeed();
    });
  }

  function cancel() {
    if (!state.conversationId) return;
    core().call(bridge(), 'chatCancel', [state.conversationId]);
  }

  function listConversations() {
    core().call(bridge(), 'chatList', []).then(function (res) {
      if (!res.ok || !state.host) return;
      var list = Array.isArray(res.data) ? res.data : [];
      if (!state.conversationId && list.length) {
        state.conversationId = list[0].id || list[0].conversationId;
      }
    });
  }

  function citationChip(citation) {
    var chip = el('span', 'rl-cite');
    var doc = citation.documentTitle || citation.title || citation.documentId || 'Document';
    var loc = [citation.page ? 'p. ' + citation.page : '', citation.chapter || ''].filter(Boolean).join(', ');
    chip.textContent = doc + (loc ? ' · ' + loc : '');
    chip.title = [citation.quote || citation.text || '', citation.evidenceId || ''].filter(Boolean).join('\n');
    if (citation.documentId) {
      chip.tabIndex = 0;
      chip.setAttribute('role', 'button');
      chip.addEventListener('click', function () {
        core().call(bridge(), 'openDocument', [citation.documentId, citation.location || { page: citation.page }]);
      });
      chip.addEventListener('keydown', function (event) {
        if (event.key === 'Enter') chip.click();
      });
    }
    return chip;
  }

  function renderFeed() {
    var feed = state.host && state.host.querySelector('[data-rl-slot="chatFeed"]');
    if (!feed) return;
    while (feed.firstChild) feed.removeChild(feed.firstChild);
    var messages = (state.conversation && (state.conversation.messages || state.conversation.turns)) || [];
    if (!messages.length) {
      feed.appendChild(core().empty('No messages yet', 'Ask a question across the selected scope.'));
      return;
    }
    messages.forEach(function (message) {
      var wrap = el('div', 'rl-chat__message rl-chat__message--' + (message.role || 'assistant'));
      wrap.appendChild(el('div', 'rl-chat__role', message.role || 'assistant'));
      var body = el('div', 'rl-chat__body');
      var text = message.content != null ? message.content : (message.text || message.answer || '');
      body.appendChild(el('div', 'rl-chat__text', String(text || '')));
      var citations = message.citations || [];
      if (citations.length) {
        var list = el('div', 'rl-chat__citations');
        citations.forEach(function (c) { list.appendChild(citationChip(c)); });
        body.appendChild(list);
      } else if ((message.role || 'assistant') === 'assistant') {
        body.appendChild(el('div', 'rl-alert', 'Unverified analysis — no source citations were returned for this answer.'));
      }
      var unavailable = message.unavailable || message.errors || [];
      if (Array.isArray(unavailable) && unavailable.length) {
        var note = el('div', 'rl-alert', 'Documents not retrieved: ' + unavailable.map(function (u) {
          return typeof u === 'string' ? u : (u.documentId || u.title || 'unavailable');
        }).join(', '));
        body.appendChild(note);
      }
      wrap.appendChild(body);
      feed.appendChild(wrap);
    });
    feed.scrollTop = feed.scrollHeight;
  }

  return { mount: mount, render: renderFeed, state: state };
});
