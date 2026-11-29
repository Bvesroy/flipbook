/* Batch 4 — Book DNA profile explorer. Owns `id: 'dna'`. */
(function () {
  'use strict';
  var B = window.BookIntel;
  if (!B || B.panels().some(function (p) { return p.id === 'dna'; })) return;
  var el = B.el, esc = B.escapeHtml, pct = B.formatPct;
  var st = {
    root: null, ctx: null, books: [], selected: null, profile: null, error: '', loading: false, msg: '',
    geminiLoading: false, geminiError: null, geminiProfile: null, geminiCards: null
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
  function load(bookId) {
    var a = api(); if (!a) { st.error = 'Bridge unavailable.'; render(); return; }
    if (!bookId) { st.profile = null; st.geminiProfile = null; st.geminiCards = null; st.geminiError = null; render(); return; }
    st.loading = true; st.error = ''; st.geminiProfile = null; st.geminiCards = null; st.geminiError = null; render();
    Promise.resolve(a.dnaGet(bookId)).then(unwrap).then(function (p) { st.profile = p; st.loading = false; render(); }).catch(function (err) { st.profile = null; st.loading = false; st.error = err.message; render(); });
  }
  function chip(label, value) {
    if (value == null || value === '') return null;
    return el('span', { class: 'bi-pill', text: label + ': ' + (typeof value === 'object' ? JSON.stringify(value).slice(0, 60) : String(value)) });
  }

  function treeNode(node) {
    var name = node.name || node.label || node.title || 'Concept';
    var kids = node.children || [];
    var li = el('li', { role: 'treeitem', 'aria-expanded': kids.length ? 'false' : undefined, tabindex: '-1' }, [
      el('span', { class: 'bi-dna-node', text: name + (node.confidence != null ? '  (' + pct(node.confidence) + ')' : '') })
    ]);
    if (kids.length) {
      var ul = el('ul', { role: 'group', hidden: true });
      kids.forEach(function (k) { ul.appendChild(treeNode(k)); });
      li.appendChild(ul);
      li.querySelector('.bi-dna-node').addEventListener('click', function () {
        var open = li.getAttribute('aria-expanded') === 'true';
        li.setAttribute('aria-expanded', open ? 'false' : 'true');
        ul.hidden = open;
      });
    }
    return li;
  }

  function render() {
    if (!st.root) return;
    var host = st.root; host.innerHTML = '';
    host.appendChild(el('div', { class: 'bi-row', style: { 'justify-content': 'space-between' } }, [
      el('h2', { class: 'bi-section-title', text: 'Book DNA — Content Profile' }),
      el('div', { class: 'bi-row' }, [
        bookSelect(),
        el('button', { class: 'bi-btn', type: 'button', text: 'Rebuild profile', onclick: function () { rebuild(); } }),
        el('button', {
          class: 'bi-btn gemini', type: 'button',
          disabled: !st.selected || st.geminiLoading,
          text: st.geminiLoading ? 'Profiling…' : '✦ Profile with Gemini',
          onclick: function () { analyzeWithGemini(); }
        })
      ])
    ]));
    if (st.msg) host.appendChild(el('div', { class: 'bi-pill', role: 'status', text: st.msg }));
    if (st.error) host.appendChild(el('div', { class: 'bi-error', role: 'alert', text: st.error }));
    if (st.geminiLoading) {
      host.appendChild(el('div', { class: 'bi-gemini-inline', role: 'status', text: '✦ Analyzing book DNA & generating study flashcards with Gemini…' }));
    } else if (st.geminiError && B.gemini) {
      host.appendChild(B.gemini.renderError(st.geminiError, function () { analyzeWithGemini(); }));
    } else if (st.geminiProfile && B.gemini) {
      var gHost = el('div', {});
      B.gemini.renderProfileCard(gHost, st.geminiProfile, st.geminiCards);
      host.appendChild(gHost);
    }
    if (st.loading) { host.appendChild(el('div', { class: 'bi-empty', role: 'status', text: 'Loading profile…' })); return; }
    if (!st.profile) { host.appendChild(el('div', { class: 'bi-empty', text: 'Choose a book to explore its content fingerprint.' })); return; }
    var p = st.profile;
    var ex = p.extracted || {}, inr = p.interpreted || {};
    var top = el('div', { class: 'bi-card' }, [
      el('strong', { text: 'Confidence: ' + (typeof p.confidence === 'number' ? pct(p.confidence) : 'n/a') }),
      el('div', { class: 'bi-row' }, [
        chip('Difficulty', ex.difficulty), chip('Math complexity', ex.mathComplexity),
        chip('Depth', ex.conceptualDepth), chip('Disciplines', (ex.disciplines || []).map(function (d) { return d.name || d; }).join(', ')),
        chip('Prerequisites', (ex.prerequisites || []).length), chip('Applications', (ex.applications || []).length)
      ])
    ]);
    host.appendChild(top);

    var hierarchy = p.hierarchy || (inr.hierarchy || []);
    var treeCard = el('div', { class: 'bi-card' });
    treeCard.appendChild(el('h3', { class: 'bi-section-title', text: 'Concept hierarchy' }));
    if (hierarchy.length) {
      var ul = el('ul', { role: 'tree', 'aria-label': 'Book concept hierarchy' });
      hierarchy.forEach(function (n) { ul.appendChild(treeNode(n)); });
      treeCard.appendChild(el('div', { class: 'bi-scroll' }, [ul]));
    } else treeCard.appendChild(el('div', { class: 'bi-empty', text: 'No hierarchy available for this book.' }));
    host.appendChild(treeCard);

    var exCard = el('div', { class: 'bi-card' });
    exCard.appendChild(el('h3', { class: 'bi-section-title', text: 'Extracted facts (with evidence)' }));
    var sections = [
      ['Subjects', ex.subjects, 'term'], ['Concepts', ex.concepts, 'name'],
      ['Disciplines', ex.disciplines, 'name'], ['Scientists', ex.scientists, null],
      ['Theories', ex.theories, null], ['Equations', ex.equations, 'text']
    ];
    sections.forEach(function (s) {
      var arr = s[1]; if (!Array.isArray(arr) || !arr.length) return;
      exCard.appendChild(el('h4', { class: 'bi-small', text: s[0] }));
      exCard.appendChild(el('ul', { class: 'bi-list' }, arr.slice(0, 20).map(function (x) {
        var label = s[2] ? (x[s[2]] || String(x)) : (typeof x === 'string' ? x : JSON.stringify(x));
        return el('li', { class: 'bi-spread' }, [el('span', { text: String(label) }), el('span', { class: 'bi-small bi-muted', text: x.evidence || '' })]);
      })));
    });
    host.appendChild(exCard);

    var inCard = el('div', { class: 'bi-card' });
    inCard.appendChild(el('h3', { class: 'bi-section-title', text: 'AI interpretations (lower confidence)' }));
    if (inr.summary) inCard.appendChild(el('p', { class: 'bi-muted', text: String(inr.summary) }));
    else inCard.appendChild(el('div', { class: 'bi-empty', text: 'No interpretation recorded.' }));
    host.appendChild(inCard);

    var graph = p.graph || {};
    if ((graph.nodes || []).length) {
      var g = el('div', { class: 'bi-card' });
      g.appendChild(el('h3', { class: 'bi-section-title', text: 'Knowledge graph' }));
      var svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
      svg.setAttribute('viewBox', '0 0 600 300'); svg.setAttribute('role', 'img'); svg.setAttribute('aria-label', 'Concept graph');
      var nodes = graph.nodes.slice(0, 30);
      nodes.forEach(function (n, i) {
        var angle = (i / Math.max(1, nodes.length)) * Math.PI * 2;
        var cx = 300 + Math.cos(angle) * 220, cy = 150 + Math.sin(angle) * 120;
        var c = document.createElementNS('http://www.w3.org/2000/svg', 'circle');
        c.setAttribute('cx', cx); c.setAttribute('cy', cy); c.setAttribute('r', 16); c.setAttribute('fill', 'var(--bi-accent-soft)'); c.setAttribute('stroke', 'var(--bi-accent)');
        var t = document.createElementNS('http://www.w3.org/2000/svg', 'title'); t.textContent = n.label || n.id;
        c.appendChild(t); svg.appendChild(c);
      });
      (graph.edges || []).slice(0, 40).forEach(function (e) {
        var si = nodes.findIndex(function (n) { return n.id === e.source; });
        var ti = nodes.findIndex(function (n) { return n.id === e.target; });
        if (si < 0 || ti < 0) return;
        var a = [300 + Math.cos((si / nodes.length) * Math.PI * 2) * 220, 150 + Math.sin((si / nodes.length) * Math.PI * 2) * 120];
        var b = [300 + Math.cos((ti / nodes.length) * Math.PI * 2) * 220, 150 + Math.sin((ti / nodes.length) * Math.PI * 2) * 120];
        var l = document.createElementNS('http://www.w3.org/2000/svg', 'line');
        l.setAttribute('x1', a[0]); l.setAttribute('y1', a[1]); l.setAttribute('x2', b[0]); l.setAttribute('y2', b[1]); l.setAttribute('stroke', 'var(--bi-line)');
        svg.appendChild(l);
      });
      g.appendChild(svg); host.appendChild(g);
    }
  }

  function bookSelect() {
    var select = el('select', { class: 'bi-select', 'aria-label': 'Choose a book', style: { 'max-width': '280px' }, onchange: function (e) { st.selected = Number(e.target.value) || null; load(st.selected); } });
    select.appendChild(el('option', { value: '', text: 'Select a book…' }));
    booksArr().forEach(function (b) { if (b && b.id != null) select.appendChild(el('option', { value: String(b.id), text: b.title || b.name || ('Book ' + b.id), selected: st.selected === Number(b.id) })); });
    return select;
  }

  function rebuild() {
    var a = api(); if (!a || !st.selected) return;
    st.msg = 'Queued profile rebuild…'; render();
    Promise.resolve(a.dnaRebuild(st.selected)).then(unwrap).then(function () { setTimeout(function () { load(st.selected); }, 400); }).catch(function (err) { st.error = err.message; st.msg = ''; render(); });
  }

  function analyzeWithGemini() {
    var a = api();
    if (!a || !st.selected) return;
    if (typeof a.geminiProfile !== 'function') {
      st.geminiError = new Error('Gemini profiling bridge is unavailable.');
      render();
      return;
    }
    st.geminiLoading = true;
    st.geminiError = null;
    render();
    var pReq = Promise.resolve(a.geminiProfile(st.selected, {})).then(function (r) {
      return B.gemini ? B.gemini.unwrap(r) : unwrap(r);
    });
    var cReq = typeof a.geminiStudyCards === 'function'
      ? Promise.resolve(a.geminiStudyCards(st.selected, {})).then(function (r) {
        return B.gemini ? B.gemini.unwrap(r) : unwrap(r);
      }).catch(function () { return null; })
      : Promise.resolve(null);
    Promise.all([pReq, cReq]).then(function (res) {
      st.geminiProfile = res[0];
      st.geminiCards = res[1];
      st.geminiLoading = false;
      render();
    }).catch(function (err) {
      st.geminiLoading = false;
      st.geminiError = err;
      render();
    });
  }

  window.BookIntel.registerPanel({
    id: 'dna', title: 'Book DNA', order: 3, icon: 'D',
    render: function (container, ctx) { st.root = container; st.ctx = ctx || {}; render(); },
    activate: function () {}, deactivate: function () {}
  });
})();
