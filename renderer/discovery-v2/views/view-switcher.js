'use strict';

/**
 * Standard / graph / hybrid view switcher. Choice persists through the injected
 * settings bridge only — no localStorage, no Electron APIs, no auto-mounting.
 */

var dom = require('../visualizations/core/dom');

var MODES = [
  { id: 'standard', label: 'Standard', hint: 'Result list' },
  { id: 'graph', label: 'Graph', hint: 'Interactive knowledge graph' },
  { id: 'hybrid', label: 'Hybrid', hint: 'Synchronized results and graph' }
];

function createViewSwitcher(options) {
  var opts = options || {};
  var doc = dom.getDocument(opts.config || opts);
  var bridge = opts.settingsBridge || (opts.config && opts.config.settingsBridge) || null;
  var key = opts.settingsKey || 'discovery.view';
  var stored = dom.readSetting(bridge, key, null);
  var active = MODES.some(function (m) { return m.id === stored; }) ? stored : (opts.active || 'standard');
  if (MODES.every(function (m) { return m.id !== active; })) active = 'standard';
  var destroyed = false;
  var buttons = Object.create(null);
  var panels = Object.create(null);
  var disposers = [];

  var root = dom.el(doc, 'div', { attrs: { role: 'tablist', 'aria-label': 'Discovery view' } });
  dom.setStyle(root, { display: 'inline-flex', gap: '4px', padding: '3px', borderRadius: '8px', background: 'var(--fde-panel-bg, #ffffff)', border: '1px solid var(--fde-line, rgba(128,128,128,0.22))', fontFamily: 'var(--font-ui, system-ui, sans-serif)' });

  function setActive(mode, notify) {
    if (destroyed || !MODES.some(function (m) { return m.id === mode; })) return api;
    active = mode;
    Object.keys(buttons).forEach(function (id) {
      var on = id === mode;
      var btn = buttons[id];
      if (btn) {
        btn.setAttribute && btn.setAttribute('aria-pressed', on ? 'true' : 'false');
        btn.setAttribute && btn.setAttribute('aria-selected', on ? 'true' : 'false');
        dom.setStyle(btn, {
          background: on ? 'var(--fde-accent-soft, rgba(99,102,241,0.14))' : 'transparent',
          color: on ? 'var(--fde-ink, #0f172a)' : 'var(--fde-ink-2, #475569)',
          border: on ? '1px solid var(--fde-accent, #6366f1)' : '1px solid transparent'
        });
      }
      var panel = panels[id];
      if (panel && panel.style) panel.style.display = on ? '' : 'none';
    });
    dom.writeSetting(bridge, key, mode);
    if (notify !== false) {
      if (typeof opts.onChange === 'function') dom.safeCall(opts.onChange, mode);
      if (typeof opts.actions === 'object' && opts.actions) {
        var a = opts.actions;
        if (typeof a.onViewChange === 'function') dom.safeCall(a.onViewChange, mode);
        else if (typeof a.emit === 'function') dom.safeCall(a.emit, 'view:change', { mode: mode });
      }
    }
    return api;
  }

  MODES.forEach(function (mode) {
    var btn = dom.el(doc, 'button', {
      text: mode.label,
      attrs: { type: 'button', role: 'tab', title: mode.hint, 'aria-label': mode.hint, 'aria-pressed': 'false' }
    });
    dom.setStyle(btn, { padding: '5px 12px', borderRadius: '6px', fontSize: '12px', cursor: 'pointer', color: 'var(--fde-ink-2, #475569)', background: 'transparent', border: '1px solid transparent' });
    disposers.push(dom.on(btn, 'click', function () { setActive(mode.id); }));
    buttons[mode.id] = btn;
    dom.append(root, btn);

    var candidate = opts.views && opts.views[mode.id];
    var panel = null;
    if (candidate && typeof candidate === 'function') panel = dom.safeCall(candidate);
    else if (candidate && candidate.el) panel = candidate.el;
    else if (candidate && typeof candidate.nodeType === 'number') panel = candidate;
    if (panel) {
      panels[mode.id] = panel;
      dom.setStyle(panel, { display: mode.id === active ? '' : 'none' });
    }
  });

  function destroy() {
    if (destroyed) return;
    destroyed = true;
    disposers.forEach(function (fn) { dom.safeCall(fn); });
    disposers = [];
    dom.remove(root);
  }

  var api = {
    el: root,
    setActive: setActive,
    getActive: function () { return active; },
    getModes: function () { return MODES.map(function (m) { return Object.assign({}, m); }); },
    destroy: destroy
  };
  setActive(active, false);
  return api;
}

module.exports = { createViewSwitcher: createViewSwitcher, VIEW_MODES: MODES };
