/* Batch 4 — Formula explorer. Owns `id: 'equations'`. */
(function () {
  'use strict';
  var B = window.BookIntel;
  if (!B || B.panels().some(function (p) { return p.id === 'equations'; })) return;
  var el = B.el, esc = B.escapeHtml, pct = B.formatPct;
  var st = { root: null, ctx: null, items: [], selected: null, query: '', field: 'all', error: '', loading: false };

  function api() { return (window.flipbook && window.flipbook.bookIntel) || null; }
  function unwrap(r) {
    if (r && typeof r === 'object' && r.ok === true) return r.data;
    if (r && typeof r === 'object' && r.ok === false) throw new Error((r.error && r.error.message) || 'Request failed');
    return r;
  }
  function listOf(v) { return Array.isArray(v) ? v : (v && Array.isArray(v.items) ? v.items : (v && Array.isArray(v.equations) ? v.equations : (v && Array.isArray(v.results) ? v.results : []))); }
  function load() {
    var a = api(); if (!a) { st.error = 'Bridge unavailable.'; render(); return; }
    st.loading = true; st.error = ''; render();
    var q = st.query.trim();
    var p = q ? Promise.resolve(a.equationsSearch ? a.equationsSearch(q) : []) : Promise.resolve(a.equationsList ? a.equationsList({}) : []);
    p.then(unwrap).then(function (r) { st.items = listOf(r); st.loading = false; render(); }).catch(function (err) { st.loading = false; st.error = err.message; render(); });
  }
  function openPage(item) {
    var nav = item.navigation || {};
    if (st.ctx && typeof st.ctx.navigate === 'function') st.ctx.navigate(nav.bookId || item.bookId, nav.page || item.page);
    else if (window.flipbook && typeof window.flipbook.openBookAtPage === 'function') window.flipbook.openBookAtPage(nav.bookId || item.bookId, nav.page || item.page);
  }

  function render() {
    if (!st.root) return;
    var host = st.root; host.innerHTML = '';
    host.appendChild(el('div', {}, [
      el('h2', { class: 'bi-section-title', text: 'Mathematical Formula Explorer' }),
      el('p', { class: 'bi-small bi-muted', text: 'Search by name, variable, subject or structure. Original glyphs are always shown alongside any conversion.' })
    ]));
    var bar = el('div', { class: 'bi-row' });
    var input = el('input', { class: 'bi-input', type: 'search', placeholder: 'Search equations…', 'aria-label': 'Search equations', value: st.query, oninput: function (e) { st.query = e.target.value; } });
    bar.appendChild(input);
    ['all', 'name', 'variable', 'structure'].forEach(function (f) {
      bar.appendChild(el('button', { class: 'bi-btn', type: 'button', text: f, 'aria-pressed': st.field === f ? 'true' : 'false', onclick: function () { st.field = f; load(); } }));
    });
    bar.appendChild(el('button', { class: 'bi-btn primary', type: 'button', text: 'Search', onclick: function () { load(); } }));
    host.appendChild(bar);
    if (st.error) host.appendChild(el('div', { class: 'bi-error', role: 'alert', text: st.error }));
    if (st.loading) { host.appendChild(el('div', { class: 'bi-empty', role: 'status', text: 'Loading…' })); return; }
    if (!st.items.length) { host.appendChild(el('div', { class: 'bi-empty', text: st.query ? 'No formulas matched. Try a variable or a broader term.' : 'No formulas indexed yet. Formulas are extracted when books are scanned.' })); return; }
    var grid = el('div', { class: 'bi-grid' });
    st.items.forEach(function (eq) {
      var plain = eq.plain || eq.raw || eq.equation || '';
      var latex = eq.latex || '';
      var card = el('div', { class: 'bi-card' }, [
        el('div', { class: 'bi-spread' }, [
          el('strong', { text: eq.name || plain.slice(0, 50) || 'Untitled formula' }),
          el('span', { class: 'bi-small bi-muted', text: typeof eq.confidence === 'number' ? pct(eq.confidence) : '' })
        ]),
        el('pre', { class: 'bi-mono bi-small', style: { 'white-space': 'pre-wrap', 'overflow-x': 'auto' }, text: plain }),
        latex ? el('pre', { class: 'bi-mono bi-small bi-muted', style: { 'white-space': 'pre-wrap' }, text: 'LaTeX: ' + latex }) : null
      ]);
      if (eq.mathml) card.appendChild(el('details', {}, [el('summary', { text: 'MathML source' }), el('pre', { class: 'bi-mono bi-small', text: eq.mathml })]));
      var vars = eq.variables || [];
      if (Array.isArray(vars) && vars.length) card.appendChild(el('p', { class: 'bi-small bi-muted', text: 'Variables: ' + vars.map(function (v) { return v.symbol || v; }).join(', ') }));
      if (eq.ambiguous || eq.uncertain) card.appendChild(el('p', { class: 'bi-small', text: 'Conversion uncertain — compare with the original glyphs.' }));
      var explainHost = el('div', {});
      var explainBtn = el('button', { class: 'bi-btn gemini', type: 'button', text: '✦ Explain with Gemini' });
      function runExplainEq() {
        var a = api();
        if (!a || typeof a.geminiExplain !== 'function' || !B.gemini) {
          if (B.gemini) B.gemini.renderExplainBox(explainHost, { error: new Error('Gemini explain bridge is unavailable.') });
          return;
        }
        explainBtn.disabled = true;
        B.gemini.renderExplainBox(explainHost, { loading: true });
        Promise.resolve(a.geminiExplain({
          type: 'equation',
          item: eq,
          text: latex || plain,
          bookId: eq.bookId || (eq.navigation && eq.navigation.bookId)
        })).then(function (r) {
          explainBtn.disabled = false;
          B.gemini.renderExplainBox(explainHost, { data: B.gemini.unwrap(r) }, function () { explainHost.innerHTML = ''; });
        }).catch(function (err) {
          explainBtn.disabled = false;
          B.gemini.renderExplainBox(explainHost, { error: err, retry: runExplainEq });
        });
      }
      explainBtn.addEventListener('click', runExplainEq);
      card.appendChild(el('div', { class: 'bi-row' }, [
        explainBtn,
        el('button', { class: 'bi-btn', type: 'button', text: 'Related', onclick: function () { related(eq); } }),
        el('button', { class: 'bi-btn', type: 'button', text: 'Open page', onclick: function () { openPage(eq); } })
      ]));
      card.appendChild(explainHost);
      grid.appendChild(card);
    });
    host.appendChild(grid);
  }

  function related(eq) {
    var a = api(); if (!a || !eq || eq.id == null) return;
    Promise.resolve(a.equationsRelated(eq.id)).then(unwrap).then(function (r) {
      var items = listOf(r);
      window.alert(items.length ? 'Related formulas:\n' + items.map(function (x) { return (x.name || x.plain || 'Formula') + ' — book ' + (x.bookId || (x.navigation || {}).bookId) + ', page ' + (x.page || (x.navigation || {}).page); }).join('\n') : 'No related formulas found.');
    }).catch(function (err) { st.error = err.message; render(); });
  }

  window.BookIntel.registerPanel({
    id: 'equations', title: 'Formulas', order: 7, icon: '∫',
    render: function (container, ctx) { st.root = container; st.ctx = ctx || {}; load(); },
    activate: function () {}, deactivate: function () {}
  });
})();
