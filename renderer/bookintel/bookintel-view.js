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

  function mount(container, options = {}) {
    ctx = options.context || options.ctx || ctx || {};
    root = el('div', { class: 'bookintel', id: 'bookintel-root' });
    const header = el('header', { class: 'bi-header' }, [
      el('div', { class: 'bi-heading' }, [
        el('h1', { class: 'bi-title', text: 'Book Intelligence' }),
        el('p', { class: 'bi-subtitle', text: 'Understand, navigate and compare everything you read.' })
      ])
    ]);
    tabbar = el('nav', { class: 'bi-tabs', role: 'tablist', 'aria-label': 'Book Intelligence sections' });
    stage = el('div', { class: 'bi-stage' });
    root.append(header, tabbar, stage);
    container.innerHTML = '';
    container.appendChild(root);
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
    root = tabbar = stage = null;
    activeId = null;
  }

  function setContext(next) { ctx = next || {}; }

  window.BookIntel = {
    registerPanel, panels: panelsSorted, show, mount, destroy, setContext,
    escapeHtml, el, formatPct,
    get active() { return activeId; },
    get api() { return (window.flipbook && window.flipbook.bookIntel) || null; }
  };

  // Custom event lets the orchestrator agent discover when all panels are in.
  document.addEventListener('DOMContentLoaded', () => {
    try { document.dispatchEvent(new CustomEvent('bookintel:ready')); } catch (_) {}
  });
})();
