/* ============================================================================
   Research Lab — shared renderer helpers.

   Classic IIFE publishing window.LabCore. No privileged access: every call
   goes through window.flipbook.lab, which the main process owns. Helpers are
   intentionally tiny and defensive so each panel can render in isolation.
   ========================================================================== */
(function (root, factory) {
  var api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) root.LabCore = api;
})(typeof window !== 'undefined' ? window : null, function () {
  'use strict';

  function el(tag, className, text) {
    var node = document.createElement(String(tag || 'div'));
    if (className) node.className = String(className);
    if (text != null && text !== '') node.textContent = String(text);
    return node;
  }

  function clear(host) {
    if (!host) return;
    while (host.firstChild) host.removeChild(host.firstChild);
  }

  function escapeHtml(value) {
    var text = value == null ? '' : String(value);
    var map = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
    return text.replace(/[&<>"']/g, function (ch) { return map[ch]; });
  }

  /** Normalise the main-process envelope into {ok,data} / {ok:false,error}. */
  function unwrap(result) {
    if (!result || typeof result !== 'object') {
      return { ok: false, error: 'No response from Research Lab.' };
    }
    if (typeof result.ok !== 'boolean') return { ok: true, data: result };
    if (result.ok) return { ok: true, data: result.data };
    return { ok: false, error: result.message || result.code || 'Research Lab request failed.' };
  }

  function call(bridge, method, args) {
    if (!bridge || typeof bridge[method] !== 'function') {
      return Promise.resolve({ ok: false, error: 'Research Lab is unavailable in this session.' });
    }
    return Promise.resolve()
      .then(function () { return bridge[method].apply(bridge, Array.isArray(args) ? args : []); })
      .then(unwrap)
      .catch(function (err) {
        return { ok: false, error: (err && err.message) || 'Research Lab request failed.' };
      });
  }

  function toast(message, kind) {
    try {
      if (typeof window.showToast === 'function') {
        window.showToast(String(message), kind || 'error');
        return;
      }
    } catch (_) { /* fall through to an inline notice */ }
    try {
      var stack = document.getElementById('toastStack');
      if (!stack) return;
      var node = el('div', 'toast rl-toast', String(message));
      stack.appendChild(node);
      setTimeout(function () { if (node.parentNode) node.parentNode.removeChild(node); }, 6000);
    } catch (_) { /* non-fatal */ }
  }

  function percent(value) {
    var n = Number(value);
    if (!Number.isFinite(n)) return null;
    return Math.max(0, Math.min(100, n <= 1 && n >= 0 ? n * 100 : n));
  }

  function progressBar(value) {
    var wrap = el('div', 'rl-progress');
    var fill = el('div', 'rl-progress__fill');
    var pct = percent(value);
    if (pct != null) {
      fill.style.width = pct.toFixed(1) + '%';
      wrap.setAttribute('role', 'progressbar');
      wrap.setAttribute('aria-valuenow', String(Math.round(pct)));
      wrap.setAttribute('aria-valuemin', '0');
      wrap.setAttribute('aria-valuemax', '100');
    }
    wrap.appendChild(fill);
    return wrap;
  }

  function emitter() {
    var handlers = new Map();
    return {
      on: function (name, fn) {
        if (typeof fn !== 'function') return function () {};
        var list = handlers.get(name) || [];
        list.push(fn);
        handlers.set(name, list);
        return function () {
          var current = handlers.get(name) || [];
          var next = current.filter(function (h) { return h !== fn; });
          if (next.length) handlers.set(name, next); else handlers.delete(name);
        };
      },
      emit: function (name, payload) {
        var list = (handlers.get(name) || []).slice();
        for (var i = 0; i < list.length; i++) {
          try { list[i](payload); } catch (err) { /* one listener cannot break the rest */ }
        }
      },
      clear: function () { handlers.clear(); }
    };
  }

  function badge(text, kind) {
    var node = el('span', 'rl-badge' + (kind ? ' rl-badge--' + kind : ''), text);
    return node;
  }

  function empty(title, detail) {
    var host = el('div', 'rl-empty');
    host.appendChild(el('div', 'rl-empty__title', title));
    if (detail) host.appendChild(el('div', 'rl-empty__detail', detail));
    return host;
  }

  function bus() {
    return (typeof window !== 'undefined' && window.flipbook && window.flipbook.lab) || null;
  }

  return {
    el: el,
    clear: clear,
    escapeHtml: escapeHtml,
    unwrap: unwrap,
    call: call,
    toast: toast,
    percent: percent,
    progressBar: progressBar,
    emitter: emitter,
    badge: badge,
    empty: empty,
    bridge: bus
  };
});
