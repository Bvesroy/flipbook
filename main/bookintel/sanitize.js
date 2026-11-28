'use strict';

// Shared hardening helpers for Batch 4. Every function degrades safely and
// never throws on hostile renderer or document input.
const MAX_TEXT = 200000;
const MAX_JSON_BYTES = 2 * 1024 * 1024;
const BAD_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

function limit(value, n = MAX_TEXT) {
  const s = String(value == null ? '' : value);
  const cap = Math.max(0, Math.min(MAX_TEXT, Number(n) || MAX_TEXT));
  return s.length > cap ? s.slice(0, cap) : s;
}

function sanitizeText(value) {
  let s = limit(value);
  // eslint-disable-next-line no-control-regex
  s = s.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '');
  return s.replace(/\r\n?/g, '\n').trim();
}

function stripDangerous(value) {
  return sanitizeText(value)
    .replace(/(href|src)\s*=\s*["']?\s*(javascript|vbscript|data)\s*:/gi, '$1="#"')
    .replace(/\bon[a-z]+\s*=\s*(["'][^"']*["']|[^\s>]+)/gi, '');
}

function redactPaths(value) {
  return sanitizeText(value)
    .replace(/(?:\/Users\/|\/home\/)[^\s"'<>]+/g, '[path]')
    .replace(/\b[A-Z]:\\\\[^\s"'<>]+/g, '[path]')
    .replace(/[\w.+-]+@[\w.-]+\.\w+/g, '[email]');
}

function safeJson(value, fallback = null) {
  if (value == null || value === '') return fallback;
  if (typeof value === 'object') return cleanKeys(value);
  const s = String(value);
  if (Buffer.byteLength(s, 'utf8') > MAX_JSON_BYTES) return fallback;
  try { return cleanKeys(JSON.parse(s)); } catch (_) { return fallback; }
}

function cleanKeys(value, depth = 0) {
  if (depth > 12 || value == null) return null;
  if (Array.isArray(value)) return value.slice(0, 5000).map((v) => cleanKeys(v, depth + 1));
  if (typeof value !== 'object') return value;
  const out = {};
  for (const [k, v] of Object.entries(value)) {
    if (BAD_KEYS.has(k)) continue;
    out[k] = cleanKeys(v, depth + 1);
  }
  return out;
}

module.exports = { sanitizeText, safeJson, stripDangerous, redactPaths, limit, cleanKeys };
