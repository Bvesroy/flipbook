/* ============================================================================
   Batch 5 — shared renderer helpers (coordinator-owned, do not edit).
   Attached as window.Batch5Util. Safe to load before or after any feature.
   ========================================================================== */
(() => {
  'use strict';

  function el(tag, attrs, children) {
    const node = document.createElement(tag);
    if (attrs) {
      for (const [key, value] of Object.entries(attrs)) {
        if (value == null || value === false) continue;
        if (key === 'class') node.className = String(value);
        else if (key === 'text') node.textContent = String(value);
        else if (key === 'html') node.innerHTML = String(value);
        else if (key === 'style' && typeof value === 'object') Object.assign(node.style, value);
        else if (key.startsWith('on') && typeof value === 'function') node.addEventListener(key.slice(2).toLowerCase(), value);
        else if (key.startsWith('data-') || key.startsWith('aria-')) node.setAttribute(key, String(value));
        else node.setAttribute(key, String(value));
      }
    }
    if (Array.isArray(children)) {
      for (const child of children) {
        if (child == null) continue;
        node.appendChild(typeof child === 'string' || typeof child === 'number'
          ? document.createTextNode(String(child))
          : child);
      }
    } else if (children != null) {
      node.appendChild(typeof children === 'string' || typeof children === 'number'
        ? document.createTextNode(String(children))
        : children);
    }
    return node;
  }

  function escapeHtml(value) {
    return String(value == null ? '' : value)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function on(target, type, handler, options) {
    if (!target || typeof target.addEventListener !== 'function') return () => {};
    target.addEventListener(type, handler, options);
    return () => target.removeEventListener(type, handler, options);
  }

  function off(target, type, handler, options) {
    if (target && typeof target.removeEventListener === 'function') target.removeEventListener(type, handler, options);
  }

  function debounce(fn, wait) {
    let timer = 0;
    const wrapped = function (...args) {
      clearTimeout(timer);
      timer = setTimeout(() => fn.apply(this, args), Math.max(0, Number(wait) || 0));
    };
    wrapped.cancel = () => clearTimeout(timer);
    return wrapped;
  }

  function throttle(fn, wait) {
    let last = 0;
    let timer = 0;
    let lastArgs = null;
    const ms = Math.max(0, Number(wait) || 0);
    return function (...args) {
      const now = Date.now();
      const remaining = ms - (now - last);
      lastArgs = args;
      if (remaining <= 0) {
        clearTimeout(timer);
        timer = 0;
        last = now;
        fn.apply(this, args);
      } else if (!timer) {
        timer = setTimeout(() => {
          last = Date.now();
          timer = 0;
          fn.apply(this, lastArgs || []);
        }, remaining);
      }
    };
  }

  function clamp(value, min, max, fallback) {
    const n = Number(value);
    if (!Number.isFinite(n)) return fallback;
    return Math.min(max, Math.max(min, n));
  }

  let seq = 0;
  function uid(prefix) {
    seq = (seq + 1) % 100000;
    return `${prefix || 'b5'}_${Date.now().toString(36)}${seq.toString(36)}${Math.random().toString(36).slice(2, 8)}`;
  }

  function deepClone(value) {
    if (value == null || typeof value !== 'object') return value;
    if (typeof structuredClone === 'function') {
      try {
        return structuredClone(value);
      } catch (_) {
        /* fall through */
      }
    }
    return JSON.parse(JSON.stringify(value));
  }

  /** Mount a feature root that never collides with existing IDs. */
  function featureRoot(feature, host) {
    const parent = host || document.body;
    let root = parent.querySelector(`[data-b5="${feature}"]`);
    if (!root) {
      root = el('div', { 'data-b5': feature, class: `b5-root b5-${feature}` });
      parent.appendChild(root);
    }
    return root;
  }

  const util = {
    el,
    esc: escapeHtml,
    escapeHtml,
    on,
    off,
    debounce,
    throttle,
    clamp,
    uid,
    deepClone,
    featureRoot
  };

  window.Batch5Util = util;
  window.Batch5 = window.Batch5 || {};
  window.Batch5.util = util;
})();
