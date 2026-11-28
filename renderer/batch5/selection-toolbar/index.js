/* Batch 5 / Feature 45 — contextual selection toolbar (additive).
   Never intercepts the page-turn: listeners are attached only to this root. */
(() => {
  'use strict';
  const N = 'selection-toolbar';
  const ACTIONS = [
    ['highlight', 'Highlight'], ['underline', 'Underline'], ['strikethrough', 'Strikethrough'],
    ['note', 'Add note'], ['copy', 'Copy'], ['searchLibrary', 'Search library'],
    ['relatedConcepts', 'Related concepts'], ['similarExplanations', 'Similar explanations'],
    ['explain', 'Explain'], ['questions', 'Generate questions'], ['notebook', 'Research notebook'],
    ['course', 'Add to course'], ['flashcard', 'Flashcard'], ['references', 'References']
  ];
  let root = null, bar = null, current = '';
  const U = () => window.Batch5Util || null;
  const el = (t, a, k) => { const u = U(); return u ? u.el(t, a, k) : document.createElement(t); };
  const call = (op, p) => window.batch5 && window.batch5.call ? window.batch5.call('batch5:' + N + ':' + op, p || {}) : Promise.resolve(null);
  function act(name) {
    if (name === 'copy' && navigator.clipboard) navigator.clipboard.writeText(current).catch(() => {});
    const bridge = window.batch5;
    if (bridge && bridge.call && name !== 'copy') {
      bridge.call('batch5:' + N + ':apply', { action: name, quote: current }).catch(() => {});
    }
    if (name === 'explain' && bridge && bridge.call) {
      bridge.call('batch5:ai-assistant:ask', { scope: 'selection', mode: 'explain-simply', selectionRef: { quote: current } }).catch(() => {});
    }
  }
  function show(text, rect) {
    current = String(text || '').trim();
    if (!bar || !current) return;
    bar.textContent = '';
    bar.appendChild(el('span', { class: 'b5-sel-quote', text: current.slice(0, 160) }));
    ACTIONS.forEach(([id, label]) => {
      const b = el('button', { class: 'b5-btn', type: 'button', text: label });
      b.addEventListener('click', () => act(id));
      bar.appendChild(b);
    });
    bar.hidden = false;
    if (rect && typeof rect.top === 'number') {
      bar.style.top = Math.max(0, rect.top - 44) + 'px';
      bar.style.left = Math.max(0, rect.left || 0) + 'px';
    }
  }
  const api = {
    name: N,
    show,
    init(ctx) {
      if (root) return api;
      const host = (ctx && ctx.host) || document.body;
      root = el('div', { 'data-b5': N, class: 'b5-selection-toolbar' });
      bar = el('div', { class: 'b5-sel-bar', role: 'toolbar', hidden: 'hidden' });
      root.appendChild(bar);
      host.appendChild(root);
      const onUp = (e) => {
        const sel = window.getSelection ? window.getSelection() : null;
        const text = sel ? String(sel) : '';
        if (text) show(text, sel.rangeCount ? sel.getRangeAt(0).getBoundingClientRect() : null);
      };
      const onKey = (e) => { if (e.key === 'Escape' && bar) bar.hidden = true; };
      document.addEventListener('mouseup', onUp, true);
      document.addEventListener('keyup', onUp, true);
      document.addEventListener('keydown', onKey, true);
      root._off = [() => document.removeEventListener('mouseup', onUp, true), () => document.removeEventListener('keyup', onUp, true), () => document.removeEventListener('keydown', onKey, true)];
      return api;
    },
    destroy() { if (root && root._off) root._off.forEach((f) => f()); if (root && root.parentNode) root.parentNode.removeChild(root); root = null; bar = null; }
  };
  window.Batch5 = window.Batch5 || {}; window.Batch5[N] = api;
})();
