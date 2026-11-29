/* Batch 4 — Visual reading analytics. Owns `id: 'analytics'`. */
(function () {
  'use strict';
  var B = window.BookIntel;
  if (!B || B.panels().some(function (p) { return p.id === 'analytics'; })) return;
  var el = B.el, esc = B.escapeHtml, pct = B.formatPct;
  var st = {
    root: null, ctx: null, overview: null, heat: null, journey: null, enabled: true, error: '', loading: false,
    geminiLoading: false, geminiError: null, geminiData: null
  };

  function api() { return (window.flipbook && window.flipbook.bookIntel) || null; }
  function unwrap(r) {
    if (r && typeof r === 'object' && r.ok === true) return r.data;
    if (r && typeof r === 'object' && r.ok === false) throw new Error((r.error && r.error.message) || 'Request failed');
    return r;
  }
  function navigate(target) {
    if (!target) return;
    if (st.ctx && typeof st.ctx.navigate === 'function') st.ctx.navigate(target.bookId, target.page);
    else if (st.ctx && typeof st.ctx.openBook === 'function') st.ctx.openBook(target.bookId);
  }

  function load() {
    var a = api(); if (!a) { st.error = 'Bridge unavailable.'; render(); return; }
    st.loading = true; st.error = ''; render();
    Promise.all([
      Promise.resolve(a.status()).then(unwrap).catch(function () { return null; }),
      Promise.resolve(a.analyticsOverview ? a.analyticsOverview({}) : {}).then(unwrap).catch(function () { return null; }),
      Promise.resolve(a.analyticsHeatmap ? a.analyticsHeatmap({}) : {}).then(unwrap).catch(function () { return null; }),
      Promise.resolve(a.analyticsJourney ? a.analyticsJourney(0) : {}).then(unwrap).catch(function () { return null; })
    ]).then(function (r) {
      st.enabled = r[0] ? r[0].analyticsEnabled !== false : true;
      st.overview = r[1]; st.heat = r[2]; st.journey = r[3]; st.loading = false; render();
    }).catch(function (err) { st.loading = false; st.error = err.message; render(); });
  }

  function heatGrid(days) {
    var grid = el('div', { class: 'bi-analytics-heat' });
    (days || []).forEach(function (d) {
      var v = Number(d.intensity || d.count || 0);
      var alpha = Math.max(0.08, Math.min(1, v));
      grid.appendChild(el('span', {
        class: 'bi-analytics-cell', title: (d.date || '') + ': ' + (d.count || 0) + ' events',
        style: { 'background-color': 'color-mix(in srgb, var(--bi-accent) ' + Math.round(alpha * 100) + '%, transparent)' }
      }));
    });
    return grid;
  }

  function render() {
    if (!st.root) return;
    var host = st.root; host.innerHTML = '';
    host.appendChild(el('div', { class: 'bi-row', style: { 'justify-content': 'space-between', 'flex-wrap': 'wrap' } }, [
      el('h2', { class: 'bi-section-title', text: 'Reading Analytics' }),
      el('div', { class: 'bi-row' }, [
        el('button', {
          class: 'bi-btn gemini', type: 'button',
          disabled: st.geminiLoading,
          text: st.geminiLoading ? 'Analyzing…' : '✦ Gemini Reading Insights',
          onclick: function () { runGeminiInsights(); }
        }),
        el('label', { class: 'bi-row bi-small' }, [
          el('input', { type: 'checkbox', checked: st.enabled, onchange: function (e) { configure(e.target.checked); } }),
          el('span', { text: 'Local analytics enabled' })
        ])
      ])
    ]));
    host.appendChild(el('p', { class: 'bi-small bi-muted', text: 'Local-first: reading history never leaves this device. Time spent is recorded, not mastery.' }));
    if (st.geminiLoading) {
      host.appendChild(el('div', { class: 'bi-gemini-inline', role: 'status', text: '✦ Generating reading insights with Gemini…' }));
    } else if (st.geminiError && B.gemini) {
      host.appendChild(B.gemini.renderError(st.geminiError, function () { runGeminiInsights(); }));
    } else if (st.geminiData) {
      var gc = el('div', { class: 'bi-gemini-card' });
      gc.appendChild(el('div', { class: 'bi-gemini-card-head' }, [
        el('span', { class: 'bi-gemini-tag', text: '✦ Gemini Reading Insights' + (st.geminiData.model ? ' · ' + st.geminiData.model : '') })
      ]));
      var gBody = el('div', { class: 'bi-small', style: { 'line-height': '1.55' } });
      if (B.gemini) B.gemini.renderTextParagraphs(gBody, st.geminiData.answer || st.geminiData.synthesis || '');
      gc.appendChild(gBody);
      host.appendChild(gc);
    }
    if (st.error) host.appendChild(el('div', { class: 'bi-error', role: 'alert', text: st.error }));
    if (st.loading) { host.appendChild(el('div', { class: 'bi-empty', role: 'status', text: 'Loading analytics…' })); return; }
    if (!st.enabled) { host.appendChild(el('div', { class: 'bi-empty', text: 'Analytics are disabled. Enable them to see reading patterns.' })); return; }
    var h = st.heat || {}, o = st.overview || {}, j = st.journey || {};
    var card = el('div', { class: 'bi-card' });
    card.appendChild(el('h3', { class: 'bi-section-title', text: 'Calendar heatmap' }));
    if ((h.days || []).length) card.appendChild(heatGrid(h.days));
    else card.appendChild(el('div', { class: 'bi-empty', text: 'No activity recorded yet.' }));
    host.appendChild(card);
    var subjects = h.subjects || [];
    if (subjects.length) {
      var sc = el('div', { class: 'bi-card' });
      sc.appendChild(el('h3', { class: 'bi-section-title', text: 'Subject heatmap' }));
      sc.appendChild(el('div', { class: 'bi-grid' }, subjects.slice(0, 24).map(function (s) {
        return el('button', { class: 'bi-pill', type: 'button', text: s.name + ' (' + (s.count || 0) + ')', onclick: function () { if (s.navigation) navigate(s.navigation); } });
      })));
      host.appendChild(sc);
    }
    var books = o.books || o.unfinished || [];
    if (books.length) {
      var bc = el('div', { class: 'bi-card' });
      bc.appendChild(el('h3', { class: 'bi-section-title', text: 'Book progress' }));
      bc.appendChild(el('ul', { class: 'bi-list' }, books.slice(0, 30).map(function (b) {
        var pctv = typeof b.progress === 'number' ? (b.progress <= 1 ? pct(b.progress) : Math.round(b.progress) + '%') : '';
        return el('li', { class: 'bi-spread' }, [
          el('button', { class: 'bi-btn', type: 'button', text: b.title || ('Book ' + b.bookId), onclick: function () { navigate({ bookId: b.bookId }); } }),
          el('span', { class: 'bi-small bi-muted', text: pctv })
        ]);
      })));
      host.appendChild(bc);
    }
    var steps = j.steps || [];
    if (steps.length) {
      var jc = el('div', { class: 'bi-card' });
      jc.appendChild(el('h3', { class: 'bi-section-title', text: 'Reading journey' }));
      jc.appendChild(el('ol', { class: 'bi-list' }, steps.slice(0, 40).map(function (s) {
        return el('li', { class: 'bi-spread' }, [el('span', { text: [s.bookTitle || s.title, s.chapter, s.concept].filter(Boolean).join(' · ') }), el('span', { class: 'bi-small bi-muted', text: s.at || '' })]);
      })));
      host.appendChild(jc);
    }
    if (!subjects.length && !books.length && !steps.length && !(h.days || []).length) {
      host.appendChild(el('div', { class: 'bi-empty', text: 'No reading events recorded yet. Activity appears as you read and explore books.' }));
    }
  }

  function configure(enabled) {
    var a = api(); if (!a) return;
    Promise.resolve(a.analyticsConfigure({ enabled: enabled })).then(unwrap).then(function () { load(); }).catch(function (err) { st.error = err.message; render(); });
  }

  function runGeminiInsights() {
    var a = api(); if (!a) return;
    if (typeof a.geminiAsk !== 'function') {
      st.geminiError = new Error('Gemini insights bridge is unavailable.');
      render();
      return;
    }
    var o = st.overview || {};
    var books = (o.books || o.unfinished || []).slice(0, 8).map(function (b) { return b.title || ('Book ' + b.bookId); });
    var prompt = 'Based on these library books' + (books.length ? ' (' + books.join(', ') + ')' : '') + ', suggest a coherent study plan and key connections to focus on next.';
    st.geminiLoading = true; st.geminiError = null; render();
    Promise.resolve(a.geminiAsk({ question: prompt })).then(function (r) {
      st.geminiData = B.gemini ? B.gemini.unwrap(r) : unwrap(r);
      st.geminiLoading = false;
      render();
    }).catch(function (err) {
      st.geminiLoading = false;
      st.geminiError = err;
      render();
    });
  }

  window.BookIntel.registerPanel({
    id: 'analytics', title: 'Reading Analytics', order: 9, icon: 'A',
    render: function (container, ctx) { st.root = container; st.ctx = ctx || {}; load(); },
    activate: function () {}, deactivate: function () {}
  });
})();
