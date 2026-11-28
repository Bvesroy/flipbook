'use strict';

/**
 * Minimal DOM helpers. No module-level document access: safe to require in
 * plain Node (Electron renderer supplies `document` at factory call time).
 */

function getDocument(config) {
  if (config && config.document && typeof config.document.createElement === 'function') return config.document;
  if (config && config.settingsBridge && config.settingsBridge.document) return config.settingsBridge.document;
  return typeof document !== 'undefined' ? document : null;
}

function el(doc, tag, opts) {
  if (!doc || typeof doc.createElement !== 'function') return null;
  const options = opts || {};
  const node = doc.createElement(tag);
  if (options.className) node.className = options.className;
  if (options.text !== undefined && options.text !== null) node.textContent = String(options.text);
  if (options.attrs) {
    Object.keys(options.attrs).forEach(function (key) {
      try { node.setAttribute(key, String(options.attrs[key])); } catch (_) { /* stub */ }
    });
  }
  if (options.style) setStyle(node, options.style);
  if (options.children) options.children.forEach(function (child) { append(node, child); });
  return node;
}

function setStyle(node, styles) {
  if (!node || !node.style || !styles) return node;
  Object.keys(styles).forEach(function (key) {
    try { node.style[key] = styles[key]; } catch (_) { /* stub */ }
  });
  return node;
}

function append(parent, child) {
  if (parent && child && typeof parent.appendChild === 'function') {
    try { parent.appendChild(child); } catch (_) { /* stub */ }
  }
  return child;
}

function remove(node) {
  if (node && node.parentNode && typeof node.parentNode.removeChild === 'function') {
    try { node.parentNode.removeChild(node); } catch (_) { /* stub */ }
  }
  if (node && typeof node.remove === 'function') {
    try { node.remove(); } catch (_) { /* stub */ }
  }
}

function on(node, type, fn, opts) {
  if (!node || typeof node.addEventListener !== 'function') return function () {};
  try { node.addEventListener(type, fn, opts); } catch (_) { return function () {}; }
  return function off() {
    try { node.removeEventListener(type, fn, opts); } catch (_) { /* stub */ }
  };
}

function safeCall(fn) {
  if (typeof fn !== 'function') return undefined;
  const args = Array.prototype.slice.call(arguments, 1);
  try { return fn.apply(null, args); } catch (_) { return undefined; }
}

/** Read a persisted setting using whatever shape the injected bridge has. */
function readSetting(bridge, key, fallback) {
  if (!bridge) return fallback;
  let value;
  if (typeof bridge.get === 'function') value = safeCall(bridge.get, key);
  else if (typeof bridge.getSetting === 'function') value = safeCall(bridge.getSetting, key);
  else if (typeof bridge.getItem === 'function') value = safeCall(bridge.getItem, key);
  else if (bridge.settings && typeof bridge.settings === 'object') value = bridge.settings[key];
  if (value && typeof value.then === 'function') return fallback; // async bridges: caller can push updates later
  return value === undefined || value === null ? fallback : value;
}

/** Write a persisted setting via the injected bridge; never localStorage. */
function writeSetting(bridge, key, value) {
  if (!bridge) return false;
  if (typeof bridge.set === 'function') { safeCall(bridge.set, key, value); return true; }
  if (typeof bridge.setSetting === 'function') { safeCall(bridge.setSetting, key, value); return true; }
  if (typeof bridge.setItem === 'function') { safeCall(bridge.setItem, key, value); return true; }
  if (bridge.settings && typeof bridge.settings === 'object') { bridge.settings[key] = value; return true; }
  return false;
}

function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value));
}

function fmtYear(year) {
  const n = Number(year);
  return Number.isFinite(n) && n > 0 ? String(n) : '—';
}

module.exports = {
  getDocument: getDocument,
  el: el,
  setStyle: setStyle,
  append: append,
  remove: remove,
  on: on,
  safeCall: safeCall,
  readSetting: readSetting,
  writeSetting: writeSetting,
  clamp: clamp,
  fmtYear: fmtYear
};
