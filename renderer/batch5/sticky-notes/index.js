/* Batch 5 / Feature 44 — advanced research notes (additive). */
(() => {
  'use strict';
  const N = 'sticky-notes';
  const PALETTE = ['#faf3e3', '#e1ecf7', '#e4ede1', '#f5e3e3', '#e8e3f4'];
  const ORIGINS = ['private', 'research', 'ai'];
  let root = null, items = [], gen = 0;
  const userEdited = new Set();
  const U = () => window.Batch5Util || null;
  const el = (t, a, k) => { const u = U(); return u ? u.el(t, a, k) : document.createElement(t); };
  const call = (op, p) => window.batch5 && window.batch5.call ? window.batch5.call('batch5:' + N + ':' + op, p || {}) : Promise.resolve(null);
  const safeColor = (v) => PALETTE.indexOf(v) >= 0 ? v : PALETTE[0];
  const safeOrigin = (v) => ORIGINS.indexOf(v) >= 0 ? v : 'private';
  const keyOf = (n, i) => (n && n.id != null ? 'id:' + n.id : 'idx:' + i);

  function render() {
    if (!root) return;
    root.textContent = '';
    root.appendChild(el('div', { class: 'b5-panel-title', text: 'Research notes (' + items.length + ')' }));
    const add = el('button', { class: 'b5-btn', type: 'button', text: '+ New note' });
    add.addEventListener('click', () => {
      const note = { kind: 'note', origin: 'private', title: 'New note', text: '', color: PALETTE[items.length % PALETTE.length] };
      items.push(note);
      call('upsert', note).catch(() => {});
      render();
    });
    root.appendChild(add);
    const list = el('div', { class: 'b5-note-list' });
    items.forEach((n, i) => {
      const origin = safeOrigin(n.origin);
      const box = el('div', { class: 'b5-note b5-note--' + origin });
      box.style.background = safeColor(n.color);
      if (origin === 'ai' || origin === 'research') {
        box.appendChild(el('span', {
          class: 'b5-note-origin',
          text: origin === 'ai' ? 'AI-generated — not a book quotation' : 'Research'
        }));
      }
      const input = el('textarea', {
        class: 'b5-note-text',
        'aria-label': (origin === 'ai' ? 'AI note' : origin === 'research' ? 'Research note' : 'Note') + ' text'
      });
      input.value = n.text || '';
      input.addEventListener('input', () => {
        const next = Object.assign({}, items[i], { text: input.value, origin: origin });
        items[i] = next;
        // A user edit pins this note's text: a later list refresh (which may
        // carry AI-generated content) must never replace it.
        userEdited.add(keyOf(next, i));
        call('upsert', next).catch(() => {});
      });
      box.appendChild(input);
      list.appendChild(box);
    });
    root.appendChild(list);
  }

  const api = {
    name: N,
    init(ctx) {
      if (root) return api;
      const myGen = ++gen;
      const host = (ctx && ctx.host) || document.body;
      root = el('div', { 'data-b5': N, class: 'b5-panel b5-sticky-notes' });
      host.appendChild(root);
      render();
      call('list').then((r) => {
        if (myGen !== gen || !root) return;
        const incoming = Array.isArray(r) ? r : (r && Array.isArray(r.items) ? r.items : null);
        if (!incoming) return;
        const previous = items;
        const prevByKey = new Map();
        previous.forEach((n, i) => prevByKey.set(keyOf(n, i), n));
        items = incoming.map((n, i) => {
          const prev = prevByKey.get(keyOf(n, i));
          if (!userEdited.has(keyOf(n, i)) || !prev || typeof prev.text !== 'string') return n;
          return Object.assign({}, n, { text: prev.text });
        });
        render();
      }).catch(() => {});
      return api;
    },
    destroy() {
      gen++;
      if (root && root.parentNode) root.parentNode.removeChild(root);
      root = null;
      items = [];
      userEdited.clear();
    }
  };
  window.Batch5 = window.Batch5 || {}; window.Batch5[N] = api;
})();
