/* Batch 5 / Feature 42 — split-screen reading controls (additive). */
(() => {
  'use strict';
  const N = 'split-view';
  let root = null, off = [], state = { panes: 2, orientation: 'vertical', sync: 'independent' };
  const U = () => window.Batch5Util || null;
  function el(tag, attrs, kids) { const u = U(); return u ? u.el(tag, attrs, kids) : document.createElement(tag); }
  const call = (op, p) => window.batch5 && window.batch5.call ? window.batch5.call('batch5:' + N + ':' + op, p || {}) : Promise.resolve(null);
  function render() {
    if (!root) return;
    root.textContent = '';
    const title = el('div', { class: 'b5-panel-title', text: 'Split reading' });
    const row = el('div', { class: 'b5-row' });
    [2, 3, 4].forEach((n) => {
      const b = el('button', { class: 'b5-btn' + (state.panes === n ? ' is-active' : ''), text: n + ' panes', type: 'button' });
      b.addEventListener('click', () => { state.panes = n; call('setLayout', state).catch(() => {}); render(); });
      row.appendChild(b);
    });
    const orient = el('button', { class: 'b5-btn', text: 'Layout: ' + state.orientation, type: 'button' });
    orient.addEventListener('click', () => {
      state.orientation = state.orientation === 'vertical' ? 'horizontal' : 'vertical';
      call('setLayout', state).catch(() => {}); render();
    });
    const sync = el('button', { class: 'b5-btn', text: 'Scroll: ' + state.sync, type: 'button' });
    sync.addEventListener('click', () => {
      const modes = ['independent', 'synchronized', 'proportional', 'manual'];
      state.sync = modes[(modes.indexOf(state.sync) + 1) % modes.length];
      call('sync', state).catch(() => {}); render();
    });
    row.appendChild(orient); row.appendChild(sync);
    root.appendChild(title); root.appendChild(row);
  }
  const api = {
    name: N,
    init(ctx) {
      if (root) return api;
      const host = (ctx && ctx.host) || document.body;
      root = el('div', { 'data-b5': N, class: 'b5-panel b5-split-view' });
      host.appendChild(root);
      call('state').then((s) => { if (s && typeof s === 'object') state = Object.assign(state, s); render(); }).catch(() => render());
      render();
      return api;
    },
    destroy() { if (root && root.parentNode) root.parentNode.removeChild(root); root = null; off.forEach((f) => f()); off = []; }
  };
  window.Batch5 = window.Batch5 || {}; window.Batch5[N] = api;
})();
