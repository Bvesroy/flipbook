/* Batch 4 — Editions & Series panel. Owns `id: 'relations'`. */
(function () {
  'use strict';
  var B = window.BookIntel;
  if (!B || B.panels().some(function (p) { return p.id === 'relations'; })) return;
  var el = B.el, esc = B.escapeHtml, pct = B.formatPct;
  var st = {
    root: null, ctx: null, books: [], rows: [], groups: [], chron: [], error: '', loading: false,
    geminiLoading: false, geminiError: null, geminiData: null
  };

  function api() { return (window.flipbook && window.flipbook.bookIntel) || null; }
  function unwrap(r) {
    if (r && typeof r === 'object' && r.ok === true) return r.data;
    if (r && typeof r === 'object' && r.ok === false) throw new Error((r.error && r.error.message) || 'Request failed');
    return r;
  }
  function listOf(v) { return Array.isArray(v) ? v : (v && Array.isArray(v.items) ? v.items : (v && Array.isArray(v.relations) ? v.relations : [])); }
  function bookMap() {
    var m = new Map();
    var books = (st.ctx && st.ctx.books) || st.books || [];
    if (typeof books === 'function') { try { books = books(); } catch (_) { books = []; } }
    (Array.isArray(books) ? books : []).forEach(function (b) { if (b && b.id != null) m.set(Number(b.id), b.title || b.name || ('Book ' + b.id)); });
    return m;
  }
  function titleOf(id, other) {
    if (other && other.title) return other.title;
    return bookMap().get(Number(id)) || ('Book ' + id);
  }

  function load(bookId) {
    var a = api();
    if (!a) { st.error = 'Book Intelligence bridge is unavailable.'; render(); return; }
    st.loading = true; st.error = ''; render();
    Promise.all([
      Promise.resolve(a.relationsList ? a.relationsList(bookId || 0) : []).then(unwrap).catch(function () { return []; }),
      Promise.resolve(a.relationsGroups ? a.relationsGroups() : []).then(unwrap).catch(function () { return []; })
    ]).then(function (res) {
      st.rows = listOf(res[0]); st.groups = listOf(res[1]);
      if (bookId) Promise.resolve(a.relationsChronology ? a.relationsChronology(bookId) : []).then(unwrap).then(function (r) { st.chron = listOf(r); st.loading = false; render(); }).catch(function () { st.chron = []; st.loading = false; render(); });
      else { st.loading = false; render(); }
    }).catch(function (err) { st.loading = false; st.error = err.message; render(); });
  }

  function setStatus(a, b, type, status) {
    var p = api(); if (!p) return;
    Promise.resolve(p.relationsSet(a, b, type, status)).then(unwrap).then(function () { load(st.selected); }).catch(function (err) { st.error = err.message; render(); });
  }

  function render() {
    if (!st.root) return;
    var host = st.root; host.innerHTML = '';
    host.appendChild(el('div', { class: 'bi-row', style: { 'justify-content': 'space-between' } }, [
      el('div', {}, [el('h2', { class: 'bi-section-title', text: 'Editions, Translations & Series' }), el('p', { class: 'bi-small bi-muted', text: 'Relationships require at least two independent signals. Similar titles alone never merge books.' })]),
      el('div', { class: 'bi-row' }, [
        bookSelect(),
        el('button', { class: 'bi-btn primary', type: 'button', text: 'Find relationships', onclick: function () { infer(); } }),
        el('button', {
          class: 'bi-btn gemini', type: 'button',
          disabled: st.geminiLoading,
          text: st.geminiLoading ? 'Synthesizing…' : '✦ Gemini Synthesis',
          onclick: function () { synthesizeWithGemini(); }
        })
      ])
    ]));
    if (st.error) host.appendChild(el('div', { class: 'bi-error', role: 'alert', text: st.error }));
    if (st.geminiLoading) {
      host.appendChild(el('div', { class: 'bi-gemini-inline', role: 'status', text: '✦ Synthesizing cross-book themes and connections with Gemini…' }));
    } else if (st.geminiError && B.gemini) {
      host.appendChild(B.gemini.renderError(st.geminiError, function () { synthesizeWithGemini(); }));
    } else if (st.geminiData) {
      host.appendChild(renderGeminiSynthesis(st.geminiData));
    }
    if (st.loading) { host.appendChild(el('div', { class: 'bi-empty', role: 'status', text: 'Loading…' })); return; }
    var jobs = el('div', { class: 'bi-card' });
    jobs.appendChild(el('h3', { class: 'bi-section-title', text: 'Detected relations' }));
    if (!st.rows.length) jobs.appendChild(el('div', { class: 'bi-empty', text: 'No relationships found yet. Choose a book and run “Find relationships”.' }));
    else {
      var ul = el('ul', { class: 'bi-list' });
      st.rows.forEach(function (r) {
        var a = r.documentA != null ? r.documentA : r.bookId;
        var b = r.documentB != null ? r.documentB : r.otherBookId;
        var other = r.other || {};
        ul.appendChild(el('li', {}, [
          el('div', { class: 'bi-spread' }, [
            el('div', {}, [
              el('strong', { text: titleOf(a) + '  ⇄  ' + titleOf(b, other) }),
              el('span', { class: 'bi-pill', text: String(r.relationType || r.type || 'related') }),
              el('span', { class: 'bi-small bi-muted', text: ' confidence ' + (typeof r.confidence === 'number' ? pct(r.confidence) : 'n/a') })
            ]),
            el('div', { class: 'bi-row' }, [
              el('button', { class: 'bi-btn', type: 'button', text: 'Confirm', onclick: function () { setStatus(a, b, r.relationType || r.type, 'confirmed'); } }),
              el('button', { class: 'bi-btn', type: 'button', text: 'Reject', onclick: function () { setStatus(a, b, r.relationType || r.type, 'rejected'); } })
            ])
          ]),
          el('div', { class: 'bi-small bi-muted', text: (r.evidence || []).map(function (e) { return e.detail || e.type || String(e); }).join(' · ') })
        ]));
      });
      jobs.appendChild(ul);
    }
    host.appendChild(jobs);
    if (st.groups.length) {
      var g = el('div', { class: 'bi-card' });
      g.appendChild(el('h3', { class: 'bi-section-title', text: 'Work groups' }));
      g.appendChild(el('div', { class: 'bi-grid' }, st.groups.map(function (grp) {
        return el('div', { class: 'bi-card', title: '' }, [
          el('strong', { text: (grp.representative && grp.representative.title) || ('Group (' + (grp.size || 0) + ')') }),
          el('p', { class: 'bi-small bi-muted', text: (grp.members || []).map(function (m) { return m.title || ('Book ' + m.bookId); }).join(' · ') })
        ]);
      })));
      host.appendChild(g);
    }
    if (st.chron.length) {
      var c = el('div', { class: 'bi-card' });
      c.appendChild(el('h3', { class: 'bi-section-title', text: 'Publication chronology' }));
      c.appendChild(el('ul', { class: 'bi-list' }, st.chron.map(function (x) {
        return el('li', { class: 'bi-spread' }, [
          el('span', { text: x.title || ('Book ' + x.bookId) }),
          el('span', { class: 'bi-small bi-muted', text: [x.year, x.editionLabel, x.volumeLabel].filter(Boolean).join(' · ') })
        ]);
      })));
      host.appendChild(c);
    }
  }

  function bookSelect() {
    var select = el('select', { class: 'bi-select', 'aria-label': 'Choose a book', style: { 'max-width': '280px' }, onchange: function (e) { st.selected = Number(e.target.value) || null; load(st.selected); } });
    select.appendChild(el('option', { value: '', text: 'All books' }));
    var books = (st.ctx && st.ctx.books) || st.books || [];
    if (typeof books === 'function') { try { books = books(); } catch (_) { books = []; } }
    (Array.isArray(books) ? books : []).forEach(function (b) {
      if (b && b.id != null) select.appendChild(el('option', { value: String(b.id), text: b.title || b.name || ('Book ' + b.id), selected: st.selected === Number(b.id) }));
    });
    return select;
  }

  function renderGeminiSynthesis(g) {
    var card = el('div', { class: 'bi-gemini-card' });
    card.appendChild(el('div', { class: 'bi-gemini-card-head' }, [
      el('span', { class: 'bi-gemini-tag', text: '✦ Gemini Synthesis' + (g.model ? ' · ' + g.model : '') })
    ]));
    if (g.synthesis) {
      var body = el('div', { class: 'bi-small', style: { 'line-height': '1.55' } });
      if (B.gemini) B.gemini.renderTextParagraphs(body, g.synthesis);
      else body.textContent = String(g.synthesis);
      card.appendChild(body);
    }
    [
      ['Common themes', g.commonThemes],
      ['Contrasts', g.contrasts],
      ['Connections', g.connections],
      ['Suggested reading order', g.readingOrder]
    ].forEach(function (pair) {
      if (!Array.isArray(pair[1]) || !pair[1].length) return;
      card.appendChild(el('div', { class: 'bi-small bi-muted', style: { 'margin-top': '10px' }, text: pair[0] }));
      card.appendChild(el('ul', { class: 'bi-list' }, pair[1].slice(0, 10).map(function (it) {
        return el('li', { class: 'bi-small', text: typeof it === 'string' ? it : JSON.stringify(it) });
      })));
    });
    return card;
  }

  function synthesizeWithGemini() {
    var a = api(); if (!a) return;
    if (typeof a.geminiSynthesize !== 'function') {
      st.geminiError = new Error('Gemini synthesis bridge is unavailable.');
      render();
      return;
    }
    var ids = st.selected ? [st.selected] : (bookMap().size ? Array.from(bookMap().keys()) : []);
    if (!ids.length) {
      st.geminiError = new Error('No books available to synthesize.');
      render();
      return;
    }
    st.geminiLoading = true; st.geminiError = null; render();
    Promise.resolve(a.geminiSynthesize({ bookIds: ids.slice(0, 10) })).then(function (r) {
      st.geminiData = B.gemini ? B.gemini.unwrap(r) : unwrap(r);
      st.geminiLoading = false;
      render();
    }).catch(function (err) {
      st.geminiLoading = false;
      st.geminiError = err;
      render();
    });
  }

  function infer() {
    var a = api(); if (!a) return;
    st.loading = true; st.error = ''; render();
    Promise.resolve(a.relationsInfer ? a.relationsInfer((bookMap().size ? Array.from(bookMap().keys()) : [])) : []).then(unwrap).then(function () { load(st.selected); }).catch(function (err) { st.loading = false; st.error = err.message; render(); });
  }

  window.BookIntel.registerPanel({
    id: 'relations', title: 'Editions & Series', order: 2, icon: 'E',
    render: function (container, ctx) { st.root = container; st.ctx = ctx || {}; var a = api(); if (a && a.status) Promise.resolve(a.status()).then(unwrap).then(function (s) { if (s && s.analyticsEnabled) return; }).catch(function () {}); load(st.selected); },
    activate: function () {}, deactivate: function () {}
  });
})();
