/* Batch 4 — Book comparison workspace. Owns `id: 'compare'`. */
(function () {
  'use strict';
  var B = window.BookIntel;
  if (!B || B.panels().some(function (p) { return p.id === 'compare'; })) return;
  var el = B.el, esc = B.escapeHtml, pct = B.formatPct;
  var MODES = ['books', 'chapters', 'concepts', 'methods', 'equations', 'tables-figures', 'definitions'];
  var st = {
    root: null, ctx: null, books: [], a: null, b: null, mode: 'books', result: null, saved: [],
    error: '', loading: false, msg: '', geminiLoading: false, geminiError: null, geminiData: null
  };

  function api() { return (window.flipbook && window.flipbook.bookIntel) || null; }
  function unwrap(r) {
    if (r && typeof r === 'object' && r.ok === true) return r.data;
    if (r && typeof r === 'object' && r.ok === false) throw new Error((r.error && r.error.message) || 'Request failed');
    return r;
  }
  function booksArr() {
    var books = (st.ctx && st.ctx.books) || st.books || [];
    if (typeof books === 'function') { try { books = books(); } catch (_) { books = []; } }
    return Array.isArray(books) ? books : [];
  }
  function refText(item) {
    var src = item.source || item.sources || [];
    if (!Array.isArray(src)) src = [src];
    return src.map(function (s) {
      if (!s) return '';
      var nav = s.navigation || s;
      return (s.title || s.quote || 'Source') + (nav.page ? ' — page ' + nav.page : '');
    }).filter(Boolean).join(' · ');
  }
  function section(title, items, key) {
    var card = el('div', { class: 'bi-card' });
    card.appendChild(el('h3', { class: 'bi-section-title', text: title + ' (' + (items ? items.length : 0) + ')' }));
    if (!items || !items.length) { card.appendChild(el('div', { class: 'bi-small bi-muted', text: 'None found.' })); return card; }
    card.appendChild(el('ul', { class: 'bi-list' }, items.slice(0, 30).map(function (it) {
      var text = typeof it === 'string' ? it : (it.label || it.text || it.description || it.explanation || JSON.stringify(it).slice(0, 180));
      return el('li', {}, [el('span', { text: String(text) }), el('div', { class: 'bi-small bi-muted', text: refText(it) })]);
    })));
    return card;
  }

  function render() {
    if (!st.root) return;
    var host = st.root; host.innerHTML = '';
    host.appendChild(el('h2', { class: 'bi-section-title', text: 'Book Comparison Workspace' }));
    var controls = el('div', { class: 'bi-card' });
    controls.appendChild(el('div', { class: 'bi-grid' }, [
      picker('First book', st.a, function (v) { st.a = v; }),
      picker('Second book', st.b, function (v) { st.b = v; })
    ]));
    var modeSel = el('select', { class: 'bi-select', 'aria-label': 'Comparison mode' });
    MODES.forEach(function (m) { modeSel.appendChild(el('option', { value: m, text: m, selected: st.mode === m })); });
    modeSel.addEventListener('change', function (e) { st.mode = e.target.value; });
    controls.appendChild(el('div', { class: 'bi-row' }, [el('span', { class: 'bi-small bi-muted', text: 'Mode' }), modeSel,
      el('button', { class: 'bi-btn primary', type: 'button', text: 'Run comparison', onclick: function () { run(); } }),
      el('button', {
        class: 'bi-btn gemini', type: 'button',
        disabled: st.geminiLoading,
        text: st.geminiLoading ? 'Synthesizing…' : '✦ Gemini Deep Compare',
        onclick: function () { runGeminiCompare(); }
      }),
      el('button', { class: 'bi-btn', type: 'button', text: 'Saved comparisons', onclick: function () { listSaved(); } })
    ]));
    host.appendChild(controls);
    if (st.msg) host.appendChild(el('div', { class: 'bi-pill', role: 'status', text: st.msg }));
    if (st.error) host.appendChild(el('div', { class: 'bi-error', role: 'alert', text: st.error }));
    if (st.geminiLoading) {
      host.appendChild(el('div', { class: 'bi-gemini-inline', role: 'status', text: '✦ Running Gemini Deep Compare…' }));
    } else if (st.geminiError && B.gemini) {
      host.appendChild(B.gemini.renderError(st.geminiError, function () { runGeminiCompare(); }));
    } else if (st.geminiData) {
      host.appendChild(renderGeminiSynthesisCard(st.geminiData));
    }
    if (st.loading) { host.appendChild(el('div', { class: 'bi-empty', role: 'status', text: 'Comparing…' })); return; }
    var r = st.result;
    if (!r) { host.appendChild(el('div', { class: 'bi-empty', text: 'Select two books and run a comparison to see similarities, differences, contradictions and missing explanations.' })); return; }
    var data = r;
    host.appendChild(section('Similarities', data.similarities));
    host.appendChild(section('Differences', data.differences));
    host.appendChild(section('Unique information', data.unique || data.uniqueInformation));
    host.appendChild(section('Contradictions', data.contradictions));
    host.appendChild(section('Missing explanations', data.missing || data.missingExplanations));
    host.appendChild(section('Different assumptions', data.assumptions || data.differentAssumptions));
    host.appendChild(section('Different methodologies', data.methodologies || data.differentMethodologies));
    host.appendChild(section('Different conclusions', data.conclusions || data.differentConclusions));
    host.appendChild(el('button', { class: 'bi-btn', type: 'button', text: 'Save to Research Notebook', onclick: function () { save(); } }));
  }

  function picker(label, value, set) {
    var select = el('select', { class: 'bi-select', 'aria-label': label, onchange: function (e) { set(Number(e.target.value) || null); } });
    select.appendChild(el('option', { value: '', text: 'Select…' }));
    booksArr().forEach(function (b) { if (b && b.id != null) select.appendChild(el('option', { value: String(b.id), text: b.title || b.name || ('Book ' + b.id), selected: value === Number(b.id) })); });
    return el('div', {}, [el('label', { class: 'bi-small bi-muted', text: label }), select]);
  }

  function renderGeminiSynthesisCard(payload) {
    var g = (payload && payload.gemini) ? payload.gemini : payload;
    var card = el('div', { class: 'bi-gemini-card' });
    card.appendChild(el('div', { class: 'bi-gemini-card-head' }, [
      el('span', { class: 'bi-gemini-tag', text: '✦ Gemini Deep Compare' + (payload && payload.model ? ' · ' + payload.model : '') })
    ]));
    if (g && g.synthesis) {
      var body = el('div', { class: 'bi-small', style: { 'line-height': '1.55' } });
      if (B.gemini) B.gemini.renderTextParagraphs(body, g.synthesis);
      else body.textContent = String(g.synthesis);
      card.appendChild(body);
    }
    var lists = [
      ['Common themes', g && g.commonThemes],
      ['Key contrasts', g && g.contrasts],
      ['Conceptual connections', g && g.connections],
      ['Suggested reading order', g && g.readingOrder]
    ];
    lists.forEach(function (pair) {
      var arr = pair[1];
      if (!Array.isArray(arr) || !arr.length) return;
      card.appendChild(el('div', { class: 'bi-small bi-muted', style: { 'margin-top': '10px' }, text: pair[0] }));
      card.appendChild(el('ul', { class: 'bi-list' }, arr.slice(0, 10).map(function (item) {
        return el('li', { class: 'bi-small', text: typeof item === 'string' ? item : JSON.stringify(item) });
      })));
    });
    return card;
  }

  function runGeminiCompare() {
    var a = api(); if (!a) return;
    if (!st.a || !st.b || st.a === st.b) { st.geminiError = new Error('Select two different books.'); render(); return; }
    if (typeof a.geminiCompare !== 'function') {
      st.geminiError = new Error('Gemini compare bridge is unavailable.');
      render();
      return;
    }
    st.geminiLoading = true; st.geminiError = null; render();
    Promise.resolve(a.geminiCompare({ a: st.a, b: st.b, mode: st.mode })).then(function (r) {
      var data = B.gemini ? B.gemini.unwrap(r) : unwrap(r);
      st.geminiData = data;
      if (data && data.comparison && !st.result) st.result = data.comparison;
      st.geminiLoading = false;
      render();
    }).catch(function (err) {
      st.geminiLoading = false;
      st.geminiError = err;
      render();
    });
  }

  function run() {
    var a = api(); if (!a) return;
    if (!st.a || !st.b || st.a === st.b) { st.error = 'Select two different books.'; render(); return; }
    st.loading = true; st.error = ''; render();
    Promise.resolve(a.compareRun({ a: st.a, b: st.b, mode: st.mode })).then(unwrap).then(function (r) { st.result = r; st.loading = false; render(); }).catch(function (err) { st.loading = false; st.error = err.message; render(); });
  }
  function save() {
    var a = api(); if (!a || !st.result) return;
    Promise.resolve(a.compareSave(st.result)).then(unwrap).then(function () { st.msg = 'Comparison saved.'; render(); }).catch(function (err) { st.error = err.message; render(); });
  }
  function listSaved() {
    var a = api(); if (!a) return;
    Promise.resolve(a.compareList()).then(unwrap).then(function (r) {
      var items = Array.isArray(r) ? r : (r && r.items) || [];
      st.msg = items.length ? items.length + ' saved comparison(s).' : 'No saved comparisons yet.';
      render();
    }).catch(function (err) { st.error = err.message; render(); });
  }

  window.BookIntel.registerPanel({
    id: 'compare', title: 'Compare', order: 10, icon: '⇄',
    render: function (container, ctx) { st.root = container; st.ctx = ctx || {}; render(); },
    activate: function () {}, deactivate: function () {}
  });
})();
