/* Batch 4 Book Intelligence shell. Loaded before app.js. Panels register
   themselves with BookIntel.registerPanel({...}); the orchestrator agent wires
   this view into Flipbook's navigation without touching any existing screen. */
(function () {
  'use strict';

  const panels = new Map();
  let root = null;
  let tabbar = null;
  let stage = null;
  let activeId = null;
  let ctx = null;
  let geminiState = { checked: false, configured: false, model: '', source: '' };
  let headerBadge = null;
  let headerConfigBtn = null;

  function escapeHtml(value) {
    return String(value == null ? '' : value)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }

  function el(tag, attrs, children) {
    const node = document.createElement(tag);
    attrs = attrs || {};
    for (const [k, v] of Object.entries(attrs)) {
      if (v == null || v === false) continue;
      if (k === 'class') node.className = String(v);
      else if (k === 'text') node.textContent = String(v);
      else if (k === 'html') node.innerHTML = String(v);
      else if (k.startsWith('on') && typeof v === 'function') node.addEventListener(k.slice(2), v);
      else if (k === 'style' && typeof v === 'object') Object.assign(node.style, v);
      else node.setAttribute(k, String(v));
    }
    for (const child of (Array.isArray(children) ? children : children != null ? [children] : [])) {
      if (child == null) continue;
      node.appendChild(typeof child === 'string' || typeof child === 'number' ? document.createTextNode(String(child)) : child);
    }
    return node;
  }

  function formatPct(n) {
    const v = Math.max(0, Math.min(1, Number(n) || 0));
    return `${Math.round(v * 100)}%`;
  }

  function registerPanel(panel) {
    if (!panel || !panel.id) throw new Error('BookIntel panel needs an id');
    panels.set(String(panel.id), panel);
    if (tabbar && stage) { renderTabs(); if (panel.id === activeId) show(panel.id); }
    return panel;
  }

  function panelsSorted() {
    return [...panels.values()].sort((a, b) => (Number(a.order) || 0) - (Number(b.order) || 0) || String(a.title).localeCompare(String(b.title)));
  }

  function renderTabs() {
    if (!tabbar) return;
    tabbar.innerHTML = '';
    for (const panel of panelsSorted()) {
      const btn = el('button', {
        class: `bi-tab${panel.id === activeId ? ' is-active' : ''}`,
        type: 'button', role: 'tab',
        'aria-selected': panel.id === activeId ? 'true' : 'false',
        'data-panel': panel.id,
        onclick: () => show(panel.id)
      }, [panel.icon ? el('span', { class: 'bi-tab-icon', 'aria-hidden': 'true', text: panel.icon }) : null, el('span', { text: panel.title })]);
      tabbar.appendChild(btn);
    }
  }

  function show(id) {
    if (!stage) return;
    const panel = panels.get(String(id));
    if (!panel) return;
    if (activeId && activeId !== id && panels.has(activeId)) {
      try { const old = panels.get(activeId); if (typeof old.deactivate === 'function') old.deactivate(); } catch (_) {}
    }
    activeId = String(id);
    renderTabs();
    stage.innerHTML = '';
    const wrap = el('section', { class: 'bi-panel', 'data-panel': activeId, role: 'tabpanel' });
    stage.appendChild(wrap);
    try {
      const result = typeof panel.render === 'function' ? panel.render(wrap, ctx || {}) : null;
      if (result && typeof result.then === 'function') result.catch((err) => {
        wrap.appendChild(el('div', { class: 'bi-error', role: 'alert', text: `Unable to load this panel: ${err && err.message ? err.message : err}` }));
      });
    } catch (err) {
      wrap.appendChild(el('div', { class: 'bi-error', role: 'alert', text: `Unable to load this panel: ${err && err.message ? err.message : err}` }));
    }
  }

  function getApi() {
    return (ctx && ctx.api) || (window.flipbook && window.flipbook.bookIntel) || null;
  }

  function openAiSettings() {
    if (window.Settings && typeof window.Settings.open === 'function') {
      window.Settings.open('ai');
      return true;
    }
    const btn = document.getElementById('settingsBtn');
    if (btn && typeof btn.click === 'function') { btn.click(); return true; }
    return false;
  }

  function geminiUnwrap(res) {
    let payload = res;
    if (res && typeof res === 'object') {
      if (res.ok === false) {
        const msg = (res.error && res.error.message) || res.error || 'Book Intelligence request failed';
        const err = new Error(String(msg));
        err.needsKey = !!(res.needsKey || (res.error && res.error.needsKey));
        err.code = res.code || (res.error && res.error.code);
        throw err;
      }
      if (res.ok === true && res.data !== undefined) payload = res.data;
    }
    if (payload && typeof payload === 'object' && payload.ok === false) {
      const msg = (payload.error && payload.error.message) || payload.error || 'Gemini request failed';
      const err = new Error(String(msg));
      err.needsKey = !!payload.needsKey;
      err.code = payload.code;
      throw err;
    }
    return payload;
  }

  function updateHeaderBadge() {
    if (!headerBadge) return;
    const ready = !!(geminiState && geminiState.configured);
    headerBadge.className = `bi-gemini-badge${ready ? ' is-ready' : ''}`;
    headerBadge.innerHTML = '';
    headerBadge.appendChild(el('span', { class: 'bi-gemini-dot', 'aria-hidden': 'true' }));
    headerBadge.appendChild(el('span', {
      text: ready
        ? `✦ Gemini · ${geminiState.model || 'gemini-2.5-flash'}`
        : 'Gemini not configured'
    }));
    if (headerConfigBtn) {
      headerConfigBtn.hidden = ready;
      headerConfigBtn.style.display = ready ? 'none' : '';
    }
  }

  async function refreshGeminiStatus(force) {
    const a = getApi();
    if (!a || typeof a.geminiStatus !== 'function') {
      geminiState = { checked: true, configured: false, model: '', source: '' };
      updateHeaderBadge();
      return geminiState;
    }
    if (geminiState.checked && !force) {
      updateHeaderBadge();
      return geminiState;
    }
    try {
      const data = geminiUnwrap(await a.geminiStatus());
      geminiState = {
        checked: true,
        configured: !!(data && data.configured),
        model: (data && data.model) || '',
        source: (data && data.source) || ''
      };
    } catch (_) {
      geminiState = { checked: true, configured: false, model: '', source: '' };
    }
    updateHeaderBadge();
    return geminiState;
  }

  function renderGeminiError(err, retryFn) {
    const msg = (err && err.message) ? err.message : String(err || 'Gemini request failed');
    const needsKey = !!(err && err.needsKey) || /api key|not configured|missing.*key/i.test(msg);
    const box = el('div', { class: 'bi-error', role: 'alert' }, [
      el('div', { text: msg }),
      el('div', { class: 'bi-row', style: { 'margin-top': '8px', 'flex-wrap': 'wrap' } }, [
        needsKey ? el('button', {
          type: 'button', class: 'bi-btn gemini', text: 'Configure in Settings → AI',
          onclick: () => openAiSettings()
        }) : null,
        typeof retryFn === 'function' ? el('button', {
          type: 'button', class: 'bi-btn', text: 'Retry', onclick: retryFn
        }) : null
      ])
    ]);
    return box;
  }

  function renderTextParagraphs(container, text) {
    const parts = String(text || '').split(/\n{2,}/).map((s) => s.trim()).filter(Boolean);
    if (!parts.length) return;
    parts.forEach((p) => container.appendChild(el('p', { text: p })));
  }

  function renderExplainBox(host, stateObj, onClose) {
    host.innerHTML = '';
    if (!stateObj) return;
    if (stateObj.loading) {
      host.appendChild(el('div', { class: 'bi-gemini-inline', role: 'status', text: '✦ Asking Gemini…' }));
      return;
    }
    if (stateObj.error) {
      host.appendChild(renderGeminiError(stateObj.error, stateObj.retry));
      return;
    }
    const d = stateObj.data;
    if (!d) return;
    const box = el('div', { class: 'bi-gemini-inline' });
    box.appendChild(el('div', { class: 'bi-gemini-card-head' }, [
      el('span', { class: 'bi-gemini-tag', text: `✦ Gemini${d.model ? ' · ' + d.model : ''}` }),
      typeof onClose === 'function' ? el('button', {
        type: 'button', class: 'bi-btn', style: { padding: '2px 8px', 'font-size': '11.5px' },
        text: 'Hide', onclick: onClose
      }) : null
    ]));
    if (d.explanation) renderTextParagraphs(box, d.explanation);
    if (d.intuition) {
      box.appendChild(el('p', {}, [el('strong', { text: 'Intuition: ' }), String(d.intuition)]));
    }
    if (d.significance) {
      box.appendChild(el('p', {}, [el('strong', { text: 'Significance: ' }), String(d.significance)]));
    }
    if (Array.isArray(d.elements) && d.elements.length) {
      box.appendChild(el('div', { class: 'bi-small bi-muted', text: 'Elements:' }));
      box.appendChild(el('ul', { class: 'bi-list' }, d.elements.slice(0, 8).map((item) => el('li', {
        text: typeof item === 'string' ? item : `${item.symbol || item.name || ''}${item.meaning || item.description ? ' — ' + (item.meaning || item.description) : ''}`
      }))));
    }
    if (Array.isArray(d.keyTerms) && d.keyTerms.length) {
      box.appendChild(el('div', { class: 'bi-gemini-chips' }, d.keyTerms.slice(0, 10).map((t) => el('span', {
        class: 'bi-pill', text: typeof t === 'string' ? t : (t.term || t.name || String(t))
      }))));
    }
    if (Array.isArray(d.takeaways) && d.takeaways.length) {
      box.appendChild(el('div', { class: 'bi-small bi-muted', style: { 'margin-top': '8px' }, text: 'Key takeaways:' }));
      box.appendChild(el('ul', { class: 'bi-list' }, d.takeaways.slice(0, 6).map((t) => el('li', { text: String(t) }))));
    }
    host.appendChild(box);
  }

  function renderProfileCard(host, data, cardsData) {
    if (!host) return;
    host.innerHTML = '';
    if (!data) return;
    const p = data.profile || data;
    const card = el('div', { class: 'bi-gemini-card' });
    card.appendChild(el('div', { class: 'bi-gemini-card-head' }, [
      el('span', { class: 'bi-gemini-tag', text: `✦ Gemini Book Profile${data.model ? ' · ' + data.model : ''}${data.cached ? ' (cached)' : ''}` }),
      p.docType || p.difficulty ? el('div', { class: 'bi-row' }, [
        p.docType ? el('span', { class: 'bi-pill', text: String(p.docType) }) : null,
        p.difficulty ? el('span', { class: 'bi-pill', text: `Difficulty: ${p.difficulty}` }) : null
      ]) : null
    ]));
    if (p.summary) {
      const sum = el('div', { class: 'bi-small', style: { 'line-height': '1.55', 'margin-bottom': '10px' } });
      renderTextParagraphs(sum, p.summary);
      card.appendChild(sum);
    }
    if (p.targetAudience) {
      card.appendChild(el('p', { class: 'bi-small bi-muted', text: `Target audience: ${p.targetAudience}` }));
    }
    if (Array.isArray(p.themes) && p.themes.length) {
      card.appendChild(el('div', { class: 'bi-small bi-muted', style: { 'margin-top': '8px' }, text: 'Key themes' }));
      card.appendChild(el('div', { class: 'bi-gemini-chips' }, p.themes.slice(0, 12).map((t) => el('span', { class: 'bi-pill', text: String(t) }))));
    }
    if (Array.isArray(p.keyConcepts) && p.keyConcepts.length) {
      card.appendChild(el('div', { class: 'bi-small bi-muted', style: { 'margin-top': '10px' }, text: 'Key concepts' }));
      card.appendChild(el('div', { class: 'bi-gemini-chips' }, p.keyConcepts.slice(0, 14).map((c) => el('span', { class: 'bi-pill', text: String(c) }))));
    }
    if (Array.isArray(p.takeaways) && p.takeaways.length) {
      card.appendChild(el('div', { class: 'bi-small bi-muted', style: { 'margin-top': '10px' }, text: 'Reading takeaways' }));
      card.appendChild(el('ul', { class: 'bi-list' }, p.takeaways.slice(0, 8).map((t) => el('li', { class: 'bi-small', text: String(t) }))));
    }

    const cards = (cardsData && cardsData.cards) || (Array.isArray(cardsData) ? cardsData : null);
    if (Array.isArray(cards) && cards.length) {
      card.appendChild(el('div', { class: 'bi-small bi-muted', style: { 'margin-top': '12px' }, text: 'Study flashcards (click to reveal answer)' }));
      const grid = el('div', { class: 'bi-gemini-flashcards' });
      cards.slice(0, 12).forEach((fc) => {
        let flipped = false;
        const qNode = el('strong', { class: 'bi-small', text: fc.front || fc.question || 'Question' });
        const aNode = el('span', { class: 'bi-small bi-muted', text: 'Click to reveal answer' });
        const btn = el('button', { type: 'button', class: 'bi-gemini-flashcard' }, [
          fc.topic ? el('span', { class: 'bi-pill', text: String(fc.topic) }) : null,
          qNode, aNode
        ]);
        btn.addEventListener('click', () => {
          flipped = !flipped;
          aNode.textContent = flipped ? (fc.back || fc.answer || 'No answer provided') : 'Click to reveal answer';
          aNode.className = flipped ? 'bi-small' : 'bi-small bi-muted';
        });
        grid.appendChild(btn);
      });
      card.appendChild(grid);
    }
    host.appendChild(card);
  }

  function mount(container, options = {}) {
    ctx = options.context || options.ctx || ctx || {};
    root = el('div', { class: 'bookintel', id: 'bookintel-root' });
    headerBadge = el('span', { class: 'bi-gemini-badge', role: 'status', 'aria-live': 'polite' });
    headerConfigBtn = el('button', {
      type: 'button', class: 'bi-btn', text: 'Configure in Settings → AI',
      onclick: () => openAiSettings()
    });
    const askBtn = el('button', {
      type: 'button', class: 'bi-btn gemini', text: '✦ Ask Gemini',
      onclick: () => show('ask')
    });
    const header = el('header', { class: 'bi-header' }, [
      el('div', { class: 'bi-header-row' }, [
        el('div', { class: 'bi-heading' }, [
          el('h1', { class: 'bi-title', text: 'Book Intelligence' }),
          el('p', { class: 'bi-subtitle', text: 'Understand, navigate and compare everything you read.' })
        ]),
        el('div', { class: 'bi-header-actions' }, [headerBadge, headerConfigBtn, askBtn])
      ])
    ]);
    tabbar = el('nav', { class: 'bi-tabs', role: 'tablist', 'aria-label': 'Book Intelligence sections' });
    stage = el('div', { class: 'bi-stage' });
    root.append(header, tabbar, stage);
    container.innerHTML = '';
    container.appendChild(root);
    updateHeaderBadge();
    void refreshGeminiStatus(true);
    renderTabs();
    const first = options.active && panels.has(options.active) ? options.active : (panelsSorted()[0] || {}).id;
    if (first) show(first);
    return root;
  }

  function destroy() {
    if (activeId && panels.has(activeId)) {
      try { const p = panels.get(activeId); if (typeof p.deactivate === 'function') p.deactivate(); } catch (_) {}
    }
    if (root && root.parentNode) root.parentNode.removeChild(root);
    root = tabbar = stage = headerBadge = headerConfigBtn = null;
    activeId = null;
  }

  function setContext(next) { ctx = next || {}; }

  const geminiHelpers = {
    get status() { return geminiState; },
    refreshStatus: refreshGeminiStatus,
    openSettings: openAiSettings,
    unwrap: geminiUnwrap,
    renderError: renderGeminiError,
    renderExplainBox,
    renderProfileCard,
    renderTextParagraphs
  };

  window.BookIntel = {
    registerPanel, panels: panelsSorted, show, mount, destroy, setContext,
    escapeHtml, el, formatPct, gemini: geminiHelpers,
    get active() { return activeId; },
    get api() { return (window.flipbook && window.flipbook.bookIntel) || null; }
  };

  // Register interactive "Ask Book Intelligence (Gemini)" Q&A panel.
  const askState = { bookId: '', question: '', loading: false, error: null, answer: null };
  registerPanel({
    id: 'ask',
    title: 'Ask Gemini',
    order: 1,
    icon: '✦',
    render(container, panelCtx) {
      const books = (panelCtx && Array.isArray(panelCtx.books) ? panelCtx.books : (ctx && Array.isArray(ctx.books) ? ctx.books : []));
      const wrap = el('div', { class: 'bi-ask-panel' });
      const card = el('div', { class: 'bi-card' });
      card.appendChild(el('h2', { class: 'bi-section-title', text: 'Ask Book Intelligence (Gemini)' }));
      card.appendChild(el('p', {
        class: 'bi-small bi-muted',
        text: 'Ask questions about a specific book or across your entire library using indexed passages and Gemini.'
      }));

      const select = el('select', { class: 'bi-select', 'aria-label': 'Scope book' });
      select.appendChild(el('option', { value: '', text: 'All library books' }));
      books.forEach((b) => {
        if (b && b.id != null) {
          select.appendChild(el('option', {
            value: String(b.id),
            text: b.title || b.name || `Book ${b.id}`,
            selected: String(askState.bookId) === String(b.id)
          }));
        }
      });
      select.addEventListener('change', (e) => { askState.bookId = e.target.value; });

      const input = el('input', {
        class: 'bi-input', type: 'search',
        placeholder: 'Ask a question about concepts, arguments, methods, or connections…',
        'aria-label': 'Question for Gemini',
        value: askState.question
      });
      input.addEventListener('input', (e) => { askState.question = e.target.value; });

      const submitBtn = el('button', { type: 'submit', class: 'bi-btn gemini', text: '✦ Ask Gemini' });
      const form = el('form', { class: 'bi-gemini-ask-form' }, [select, input, submitBtn]);

      const starters = [
        'What are the core arguments and key takeaways?',
        'Explain the prerequisite concepts needed to understand this.',
        'What methodologies or frameworks are compared?',
        'Generate 3 deep study questions with answers.'
      ];
      const chips = el('div', { class: 'bi-gemini-chips' }, starters.map((q) => el('button', {
        type: 'button', class: 'bi-gemini-chip-btn', text: q,
        onclick: () => { askState.question = q; input.value = q; void runAsk(); }
      })));

      const output = el('div', { style: { 'margin-top': '14px' } });

      function paintOutput() {
        output.innerHTML = '';
        submitBtn.disabled = askState.loading;
        if (askState.loading) {
          output.appendChild(el('div', { class: 'bi-empty', role: 'status', text: '✦ Thinking with Gemini…' }));
          return;
        }
        if (askState.error) {
          output.appendChild(renderGeminiError(askState.error, () => { void runAsk(); }));
          return;
        }
        if (!askState.answer) return;
        const res = askState.answer;
        const ansCard = el('div', { class: 'bi-gemini-card' });
        ansCard.appendChild(el('div', { class: 'bi-gemini-card-head' }, [
          el('span', { class: 'bi-gemini-tag', text: `✦ Gemini Answer${res.model ? ' · ' + res.model : ''}` })
        ]));
        const body = el('div', { style: { 'line-height': '1.6', 'font-size': '13.5px' } });
        renderTextParagraphs(body, res.answer || res.text || '');
        ansCard.appendChild(body);

        if (Array.isArray(res.citations) && res.citations.length) {
          ansCard.appendChild(el('div', { class: 'bi-small bi-muted', style: { 'margin-top': '12px' }, text: 'Referenced sources' }));
          const ul = el('ul', { class: 'bi-list' });
          res.citations.slice(0, 8).forEach((c) => {
            const label = typeof c === 'string'
              ? c
              : [c.bookTitle || c.title, c.chapter, c.page ? `p. ${c.page}` : '', c.quote || c.excerpt || ''].filter(Boolean).join(' · ');
            const li = el('li', { class: 'bi-spread bi-small' }, [
              el('span', { text: label || 'Source reference' }),
              c && c.bookId && (panelCtx && typeof panelCtx.navigate === 'function')
                ? el('button', {
                    type: 'button', class: 'bi-btn', text: 'Open page',
                    onclick: () => panelCtx.navigate(c.bookId, c.page || 1)
                  })
                : null
            ]);
            ul.appendChild(li);
          });
          ansCard.appendChild(ul);
        }

        if (Array.isArray(res.followUpQuestions) && res.followUpQuestions.length) {
          ansCard.appendChild(el('div', { class: 'bi-small bi-muted', style: { 'margin-top': '12px' }, text: 'Follow-up questions' }));
          ansCard.appendChild(el('div', { class: 'bi-gemini-chips' }, res.followUpQuestions.slice(0, 5).map((fq) => el('button', {
            type: 'button', class: 'bi-gemini-chip-btn', text: String(fq),
            onclick: () => { askState.question = String(fq); input.value = String(fq); void runAsk(); }
          }))));
        }
        output.appendChild(ansCard);
      }

      async function runAsk() {
        const q = (askState.question || '').trim();
        if (!q) return;
        const a = getApi();
        if (!a || typeof a.geminiAsk !== 'function') {
          askState.error = new Error('Gemini Q&A bridge is unavailable.');
          paintOutput();
          return;
        }
        askState.loading = true;
        askState.error = null;
        paintOutput();
        try {
          const payload = { question: q };
          if (askState.bookId) payload.bookId = Number(askState.bookId) || askState.bookId;
          askState.answer = geminiUnwrap(await a.geminiAsk(payload));
          askState.loading = false;
        } catch (err) {
          askState.loading = false;
          askState.error = err;
        }
        paintOutput();
      }

      form.addEventListener('submit', (e) => { e.preventDefault(); void runAsk(); });
      card.append(form, chips);
      wrap.append(card, output);
      container.appendChild(wrap);
      paintOutput();
    }
  });

  // Custom event lets the orchestrator agent discover when all panels are in.
  document.addEventListener('DOMContentLoaded', () => {
    try { document.dispatchEvent(new CustomEvent('bookintel:ready')); } catch (_) {}
  });
})();
