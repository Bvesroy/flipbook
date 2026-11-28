/* Batch 5 / Feature 48 — advanced bookmark manager (additive). */
(() => {
  'use strict';
  const N = 'bookmarks';
  const KINDS = ['page', 'chapter', 'equation', 'figure', 'reference'];
  let root = null, items = [], query = '';
  const U = () => window.Batch5Util || null;
  const el = (t, a, k) => { const u = U(); return u ? u.el(t, a, k) : document.createElement(t); };
  const call = (op, p) => window.batch5 && window.batch5.call ? window.batch5.call('batch5:' + N + ':' + op, p || {}) : Promise.resolve(null);
  function matches(x) {
    if (!query) return true;
    const tags = Array.isArray(x.tags) ? x.tags.map((t) => (t && t.label) || t).join(' ') : '';
    const hay = [x.name, x.title, x.kind, x.chapter, x.section, x.quote, x.note, tags]
      .filter((v) => v != null).join(' ').toLowerCase();
    return hay.includes(query.toLowerCase());
  }
  function renderList(list) {
    if (!root || !list) return;
    list.textContent = '';
    items.filter(matches).forEach((x) => {
      const li = el('li', { class: 'b5-bookmark' });
      const b = el('button', { class: 'b5-link', type: 'button', text: (x.name || x.title || x.kind || 'Bookmark') + ' · p.' + (x.page || 1) });
      b.addEventListener('click', () => call('navigate', x).catch(() => {}));
      li.appendChild(b);
      list.appendChild(li);
    });
  }
  function render() {
    if (!root) return;
    root.textContent = '';
    root.appendChild(el('div', { class: 'b5-panel-title', text: 'Bookmarks' }));
    const list = el('ul', { class: 'b5-bookmark-list' });
    const search = el('input', { class: 'b5-input', type: 'search', placeholder: 'Search bookmarks', 'aria-label': 'Search bookmarks' });
    search.value = query;
    search.addEventListener('input', () => { query = search.value; renderList(list); });
    root.appendChild(search);
    const kindRow = el('div', { class: 'b5-row' });
    KINDS.forEach((k) => {
      const b = el('button', { class: 'b5-btn', type: 'button', text: k });
      b.addEventListener('click', () => {
        const item = { name: 'New ' + k + ' bookmark', kind: k, createdAt: new Date().toISOString() };
        items.push(item);
        renderList(list);
        call('upsert', item).then((saved) => {
          if (saved && typeof saved === 'object' && saved.id != null) {
            Object.assign(item, saved);
            renderList(list);
          }
        }).catch(() => {});
      });
      kindRow.appendChild(b);
    });
    root.appendChild(kindRow);
    root.appendChild(list);
    renderList(list);
  }
  const api = {
    name: N,
    init(ctx) {
      if (root) return api;
      const host = (ctx && ctx.host) || document.body;
      root = el('div', { 'data-b5': N, class: 'b5-panel b5-bookmarks' });
      host.appendChild(root);
      call('list').then((r) => { if (Array.isArray(r)) items = r; else if (r && Array.isArray(r.items)) items = r.items; render(); }).catch(() => render());
      render(); return api;
    },
    destroy() { if (root && root.parentNode) root.parentNode.removeChild(root); root = null; items = []; }
  };
  window.Batch5 = window.Batch5 || {}; window.Batch5[N] = api;
})();
