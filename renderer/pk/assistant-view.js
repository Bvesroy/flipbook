(function () {
  'use strict';

  var PK = window.PK;
  if (!PK) return;
  PK.Views = PK.Views || {};

  var root = null;
  var els = {};
  var conversationId = null;
  var sourceMap = Object.create(null);
  var busy = false;

  function el(tag, cls, text) {
    var n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text !== undefined && text !== null) n.textContent = String(text);
    return n;
  }

  function live() {
    return !!root;
  }

  function api(name) {
    return PK.api && typeof PK.api[name] === 'function' ? PK.api[name] : null;
  }

  function asArray(v) {
    if (Array.isArray(v)) return v;
    if (v && typeof v === 'object') {
      if (Array.isArray(v.items)) return v.items;
      if (Array.isArray(v.list)) return v.list;
    }
    return [];
  }

  function payloadOf(res) {
    if (!res) return {};
    if (res.data && typeof res.data === 'object') return res.data;
    return res;
  }

  function field(res, name) {
    if (!res) return undefined;
    var p = payloadOf(res);
    if (p[name] !== undefined && p[name] !== null) return p[name];
    if (res[name] !== undefined && res[name] !== null) return res[name];
    return undefined;
  }

  function fmt(v) {
    if (v === undefined || v === null) return '';
    if (typeof v === 'string') return v;
    if (Array.isArray(v)) return v.map(fmt).join(', ');
    if (typeof v === 'object') {
      try { return JSON.stringify(v); } catch (e) { return String(v); }
    }
    return String(v);
  }

  function setConversationId(id) {
    if (id === undefined || id === null || id === '') return;
    conversationId = String(id);
    if (PK.state) PK.state.conversationId = conversationId;
    updateMeta();
  }

  function scrollBottom() {
    if (els.messages) els.messages.scrollTop = els.messages.scrollHeight;
  }

  function updateMeta() {
    if (!els.meta) return;
    els.meta.textContent = conversationId ? ('Conversation: ' + conversationId) : 'New conversation';
  }

  function setBusy(on) {
    busy = !!on;
    if (els.send) els.send.disabled = busy;
    if (els.input) els.input.disabled = busy;
  }

  function appendNotice(text) {
    var row = el('div', 'pk-assistant-row pk-assistant-row-notice');
    var bubble = el('div', 'pk-assistant-notice', text);
    row.appendChild(bubble);
    els.messages.appendChild(row);
    scrollBottom();
    return bubble;
  }

  function appendBubble(role, text) {
    var row = el('div', 'pk-assistant-row pk-assistant-row-' + role);
    var bubble = el('div', 'pk-assistant-bubble pk-assistant-bubble-' + role);
    var body = el('div', 'pk-assistant-bubble-text', text === undefined || text === null ? '' : text);
    bubble.appendChild(body);
    row.appendChild(bubble);
    els.messages.appendChild(row);
    scrollBottom();
    return bubble;
  }

  function registerSource(s) {
    if (!els.sources || !s) return;
    var ref = s.ref !== undefined && s.ref !== null ? String(s.ref) : '';
    var key = ref || (String(s.label || '') + '|' + String(s.passage || ''));
    if (sourceMap[key]) return;
    sourceMap[key] = true;

    var item = el('div', 'pk-assistant-panel-source');
    item.appendChild(el('div', 'pk-assistant-panel-source-title', s.label || ref || 'Source'));
    if (s.page !== undefined && s.page !== null && s.page !== '') {
      item.appendChild(el('div', 'pk-assistant-panel-source-meta', 'page ' + s.page));
    }
    item.appendChild(el('div', 'pk-assistant-panel-source-passage', s.passage !== undefined && s.passage !== null ? s.passage : ''));
    var open = el('button', 'pk-assistant-panel-source-open', 'Open source');
    open.type = 'button';
    open.addEventListener('click', function () {
      callOpenSource(ref, s.type);
    });
    item.appendChild(open);
    els.sources.appendChild(item);
  }

  function callOpenSource(ref, type) {
    if (!PK.openSource) return;
    var view = type === 'book' ? 'book' : 'concept';
    var id = String(ref || '').replace(/^book:/, '');
    try { PK.openSource({ view: view, id: id }); } catch (e) { /* host error */ }
  }

  function makeSourceChip(s) {
    var obj = (s && typeof s === 'object') ? s : { ref: String(s) };
    var ref = obj.ref !== undefined && obj.ref !== null ? String(obj.ref) : '';
    var label = obj.label || obj.title || ref || 'Source';
    var page = (obj.page !== undefined && obj.page !== null && obj.page !== '') ? (' p.' + obj.page) : '';

    var wrap = el('div', 'pk-assistant-source');
    var chip = el('button', 'pk-assistant-source-chip', label + page);
    chip.type = 'button';
    chip.title = ref;
    var detail = el('div', 'pk-assistant-source-detail');
    detail.hidden = true;
    detail.appendChild(el('div', 'pk-assistant-source-type', (obj.type === 'book' ? 'book' : 'concept') + (ref ? ': ' + ref : '')));
    detail.appendChild(el('div', 'pk-assistant-source-passage', obj.passage !== undefined && obj.passage !== null ? obj.passage : ''));

    var expanded = false;
    chip.addEventListener('click', function () {
      callOpenSource(ref, obj.type);
      expanded = !expanded;
      detail.hidden = !expanded;
    });

    wrap.appendChild(chip);
    wrap.appendChild(detail);
    registerSource(obj);
    return wrap;
  }

  function flagBox(title, value) {
    var box = el('div', 'pk-assistant-flag');
    box.appendChild(el('div', 'pk-assistant-flag-title', title));
    box.appendChild(el('div', 'pk-assistant-flag-value', fmt(value)));
    return box;
  }

  function appendAssistant(payload) {
    var data = payload || {};
    var row = el('div', 'pk-assistant-row pk-assistant-row-assistant');
    var bubble = el('div', 'pk-assistant-bubble pk-assistant-bubble-assistant');

    var answer = data.answer !== undefined && data.answer !== null
      ? data.answer
      : (data.text !== undefined && data.text !== null ? data.text : '');
    bubble.appendChild(el('div', 'pk-assistant-bubble-text', answer));

    if (data.caveat !== undefined && data.caveat !== null && data.caveat !== '') {
      bubble.appendChild(el('div', 'pk-assistant-caveat', data.caveat));
    }

    if (data.insufficient !== undefined && data.insufficient !== null && data.insufficient !== false) {
      bubble.appendChild(flagBox('Insufficient evidence', data.insufficient));
    }

    var unverified = asArray(data.unverifiedQuotes);
    if (unverified.length) {
      var uq = el('div', 'pk-assistant-flag');
      uq.appendChild(el('div', 'pk-assistant-flag-title', 'Unverified quotes'));
      unverified.forEach(function (q) {
        uq.appendChild(el('div', 'pk-assistant-flag-value', fmt(q)));
      });
      bubble.appendChild(uq);
    }

    var warnings = asArray(data.warnings);
    if (warnings.length) {
      var wb = el('div', 'pk-assistant-flag pk-assistant-warnings');
      wb.appendChild(el('div', 'pk-assistant-flag-title', 'Warnings'));
      warnings.forEach(function (w) {
        wb.appendChild(el('div', 'pk-assistant-flag-value', fmt(w)));
      });
      bubble.appendChild(wb);
    }

    var sourcesWrap = el('div', 'pk-assistant-source-list');
    var sources = asArray(data.sources);
    if (!sources.length) {
      sourcesWrap.appendChild(el('div', 'pk-assistant-no-source', 'No grounded source found'));
    } else {
      sources.forEach(function (s) {
        sourcesWrap.appendChild(makeSourceChip(s));
      });
    }
    bubble.appendChild(sourcesWrap);

    var followups = asArray(data.followUps || data.followups || data.suggestedQuestions || data.followUpQuestions);
    if (followups.length) {
      var fw = el('div', 'pk-assistant-followups');
      followups.forEach(function (f) {
        var q = (f && typeof f === 'object') ? (f.question || f.text || f.label) : f;
        if (!q) return;
        var text = String(q);
        var b = el('button', 'pk-assistant-followup', text);
        b.type = 'button';
        b.addEventListener('click', function () {
          els.input.value = text;
          send(text);
        });
        fw.appendChild(b);
      });
      bubble.appendChild(fw);
    }

    row.appendChild(bubble);
    els.messages.appendChild(row);
    scrollBottom();
  }

  function renderConversations(res) {
    if (!live()) return;
    var list = asArray(field(res, 'conversations') || field(res, 'items') || field(res, 'data'));
    els.conversationList.textContent = '';
    if (!list.length) {
      els.conversationList.appendChild(el('li', 'pk-assistant-empty', 'No conversations yet'));
      return;
    }
    list.forEach(function (c) {
      var obj = (c && typeof c === 'object') ? c : { id: c, title: String(c) };
      var id = obj.id !== undefined ? obj.id : (obj.conversationId !== undefined ? obj.conversationId : obj._id);
      var title = obj.title || obj.name || obj.label || (id === undefined ? 'Conversation' : String(id));
      var li = el('li', 'pk-assistant-conversation');
      var btn = el('button', 'pk-assistant-conversation-btn', title);
      btn.type = 'button';
      if (id !== undefined && String(id) === conversationId) btn.className = 'pk-assistant-conversation-btn is-active';
      btn.addEventListener('click', function () {
        setConversationId(id);
        loadHistory();
      });
      li.appendChild(btn);
      els.conversationList.appendChild(li);
    });
  }

  function loadConversations() {
    var fn = api('assistantConversations');
    if (!fn) return;
    try {
      Promise.resolve(fn({})).then(renderConversations).catch(function () {
        renderConversations({ conversations: [] });
      });
    } catch (e) {
      renderConversations({ conversations: [] });
    }
  }

  function resetPanels() {
    els.messages.textContent = '';
    els.sources.textContent = '';
    sourceMap = Object.create(null);
  }

  function newConversation() {
    conversationId = null;
    if (PK.state) PK.state.conversationId = null;
    resetPanels();
    els.input.value = '';
    updateMeta();
  }

  function send(question) {
    var q = question !== undefined ? question : els.input.value;
    q = String(q === undefined || q === null ? '' : q).trim();
    if (!q || busy) return;

    var idAtSend = conversationId || undefined;
    els.input.value = '';
    appendBubble('user', q);
    setBusy(true);

    var fn = api('assistantAsk');
    if (!fn) {
      appendNotice('Assistant API unavailable.');
      setBusy(false);
      return;
    }

    var out;
    try {
      out = fn({ question: q, conversationId: idAtSend });
    } catch (e) {
      appendNotice('Request failed: ' + (e && e.message ? e.message : 'unknown error'));
      setBusy(false);
      return;
    }

    Promise.resolve(out).then(function (res) {
      if (!live()) return;
      setBusy(false);
      if (!res || res.ok === false) {
        var code = res && res.code ? res.code : undefined;
        if (code === 'consent-required') {
          appendNotice('Assistant access requires consent. Open Settings to enable the assistant, then try again.');
        } else {
          appendNotice('Request failed' + (code ? ' (' + code + ')' : '') + '.' +
            (res && res.message ? ' ' + res.message : ''));
        }
        return;
      }
      setConversationId(field(res, 'conversationId') || field(res, 'id'));
      appendAssistant(payloadOf(res));
      loadConversations();
    }).catch(function (err) {
      if (!live()) return;
      setBusy(false);
      appendNotice('Request failed: ' + (err && err.message ? err.message : 'unknown error'));
    });
  }

  function normalizeHistoryMessage(m) {
    if (m.answer !== undefined || m.sources !== undefined || m.caveat !== undefined) return m;
    return {
      answer: m.text !== undefined ? m.text : (m.content !== undefined ? m.content : m.question),
      sources: m.sources || [],
      caveat: m.caveat,
      insufficient: m.insufficient,
      unverifiedQuotes: m.unverifiedQuotes,
      warnings: m.warnings,
      followUps: m.followUps || m.followups
    };
  }

  function loadHistory() {
    if (!conversationId) {
      appendNotice('No conversation selected.');
      return;
    }
    var fn = api('assistantHistory');
    if (!fn) return;
    try {
      Promise.resolve(fn({ conversationId: conversationId })).then(function (res) {
        if (!live()) return;
        var msgs = asArray(field(res, 'messages') || field(res, 'history'));
        resetPanels();
        if (!msgs.length) appendNotice('No prior messages in this conversation.');
        msgs.forEach(function (m) {
          if (!m || typeof m !== 'object') {
            appendBubble('user', m);
            return;
          }
          var role = String(m.role || m.speaker || m.author || 'assistant').toLowerCase();
          if (role === 'user' || role === 'human') {
            appendBubble('user', m.text !== undefined ? m.text : (m.content !== undefined ? m.content : m.question));
          } else {
            appendAssistant(normalizeHistoryMessage(m));
          }
        });
      }).catch(function (err) {
        if (!live()) return;
        appendNotice('History unavailable: ' + (err && err.message ? err.message : 'unknown error'));
      });
    } catch (e) {
      appendNotice('History unavailable: ' + (e && e.message ? e.message : 'unknown error'));
    }
  }

  function clearConversation() {
    if (!conversationId) {
      appendNotice('No conversation selected.');
      return;
    }
    var fn = api('assistantClear');
    if (!fn) return;
    try {
      Promise.resolve(fn({ conversationId: conversationId })).then(function () {
        if (!live()) return;
        resetPanels();
        appendNotice('Conversation cleared.');
      }).catch(function (err) {
        if (!live()) return;
        appendNotice('Clear failed: ' + (err && err.message ? err.message : 'unknown error'));
      });
    } catch (e) {
      appendNotice('Clear failed: ' + (e && e.message ? e.message : 'unknown error'));
    }
  }

  function build() {
    root = el('div', 'pk-assistant');

    var sidebar = el('aside', 'pk-assistant-sidebar');
    sidebar.appendChild(el('h2', 'pk-assistant-sidebar-title', 'Conversations'));
    var newBtn = el('button', 'pk-assistant-new', 'New conversation');
    newBtn.type = 'button';
    newBtn.addEventListener('click', newConversation);
    sidebar.appendChild(newBtn);
    els.conversationList = el('ul', 'pk-assistant-conversation-list');
    sidebar.appendChild(els.conversationList);

    var chat = el('section', 'pk-assistant-chat');
    var header = el('div', 'pk-assistant-header');
    header.appendChild(el('h1', 'pk-assistant-title', 'Assistant'));
    els.meta = el('span', 'pk-assistant-meta');
    header.appendChild(els.meta);
    var historyBtn = el('button', 'pk-assistant-history', 'History');
    historyBtn.type = 'button';
    historyBtn.addEventListener('click', loadHistory);
    header.appendChild(historyBtn);
    var clearBtn = el('button', 'pk-assistant-clear', 'Clear');
    clearBtn.type = 'button';
    clearBtn.addEventListener('click', clearConversation);
    header.appendChild(clearBtn);
    chat.appendChild(header);

    els.messages = el('div', 'pk-assistant-messages');
    chat.appendChild(els.messages);

    var composer = el('div', 'pk-assistant-composer');
    els.input = el('textarea', 'pk-assistant-input');
    els.input.setAttribute('placeholder', 'Ask a question grounded in your sources');
    els.input.setAttribute('rows', '3');
    composer.appendChild(els.input);
    els.send = el('button', 'pk-assistant-send', 'Send');
    els.send.type = 'button';
    els.send.addEventListener('click', function () { send(); });
    composer.appendChild(els.send);
    chat.appendChild(composer);

    var sources = el('aside', 'pk-assistant-sources');
    sources.appendChild(el('h2', 'pk-assistant-sources-title', 'Sources'));
    els.sources = el('div', 'pk-assistant-sources-list');
    sources.appendChild(els.sources);

    root.appendChild(sidebar);
    root.appendChild(chat);
    root.appendChild(sources);
    updateMeta();
  }

  function mount(host) {
    if (root) destroy();
    var container = host || document.getElementById('pk-assistant') ||
      document.getElementById('assistant-view') || document.body;
    build();
    container.appendChild(root);
    loadConversations();
    if (conversationId) loadHistory();
    return root;
  }

  function destroy() {
    if (!root) return;
    if (root.parentNode) root.parentNode.removeChild(root);
    root = null;
    els = {};
    sourceMap = Object.create(null);
    busy = false;
  }

  function refresh() {
    if (!live()) return;
    loadConversations();
    if (conversationId) loadHistory();
  }

  PK.Views.assistant = { mount: mount, destroy: destroy, refresh: refresh };
})();
