/* ============================================================================
   main/discovery-unified/prompts/index.js

   Prompt library facade: getPrompt(name, vars) and listPrompts().

   Fills {{var}} placeholders deterministically and validates required vars.
   Optional vars default to an empty string. Substituted values are escaped so
   DATA cannot forge a new {{placeholder}} or claim to be another DATA block.
   No Date, no randomness, no I/O: identical inputs produce identical strings.

   This module is OPTIONAL. The required discovery path does not import it.
   ========================================================================== */
'use strict';

const {
  PROMPT_LIBRARY_VERSION,
  TEMPLATES
} = require('./templates');

const PLACEHOLDER_RE = /\{\{([A-Za-z0-9_.-]+)\}\}/g;
const RESIDUAL_RE = /\{\{[A-Za-z0-9_.-]+\}\}/;

/** Coerce any input to bounded text without ever throwing. */
function asText(raw) {
  if (raw === null || raw === undefined) return '';
  if (Array.isArray(raw)) return raw.map(asText).filter(Boolean).join('\n');
  if (typeof raw === 'object') {
    try { return JSON.stringify(raw); } catch (_) { return ''; }
  }
  try { return String(raw); } catch (_) { return ''; }
}

/** Neutralise placeholder syntax inside a substituted value (idempotent). */
function escapeValue(raw) {
  return asText(raw)
    .replace(/\{\{/g, '\uFF5B\uFF5B')
    .replace(/\}\}/g, '\uFF5D\uFF5D');
}

/** null/undefined/blank string/empty array are absent; 0 and false are real. */
function isMissing(value) {
  if (value === null || value === undefined) return true;
  if (typeof value === 'string') return value.trim() === '';
  if (Array.isArray(value)) return value.length === 0;
  return false;
}

/**
 * getPrompt(name, vars) -> filled prompt string.
 * @param {string} name one of the names from listPrompts()
 * @param {object} vars values for the template's required/optional vars
 * @throws {Error} on unknown template, missing required var, or template drift
 */
function getPrompt(name, vars) {
  const key = typeof name === 'string' ? name : '';
  const template = Object.prototype.hasOwnProperty.call(TEMPLATES, key) ? TEMPLATES[key] : null;
  if (!template) {
    const known = Object.keys(TEMPLATES).join(', ');
    throw new Error('Unknown prompt template "' + key + '". Known templates: ' + known);
  }

  const given = (vars && typeof vars === 'object' && !Array.isArray(vars)) ? vars : {};
  const allowed = template.requiredVars.concat(template.optionalVars);

  const missing = template.requiredVars.filter(function check(k) {
    return !Object.prototype.hasOwnProperty.call(given, k) || isMissing(given[k]);
  });
  if (missing.length) {
    throw new Error('Missing required var(s) for prompt "' + key + '": ' + missing.join(', '));
  }

  const filled = template.text.replace(PLACEHOLDER_RE, function substitute(match, varName) {
    if (allowed.indexOf(varName) === -1) {
      throw new Error('Template "' + key + '" has unregistered placeholder {{' + varName + '}}');
    }
    return escapeValue(given[varName]);
  });

  if (RESIDUAL_RE.test(filled)) {
    throw new Error('Template "' + key + '" has an unfilled placeholder after substitution');
  }
  return filled;
}

/**
 * listPrompts() -> frozen metadata records in stable definition order.
 * Returns fresh immutable objects; callers cannot mutate the library.
 */
function listPrompts() {
  return Object.keys(TEMPLATES).map(function describe(name) {
    const t = TEMPLATES[name];
    return Object.freeze({
      name: t.name,
      version: t.version,
      description: t.description,
      requiredVars: Object.freeze(t.requiredVars.slice()),
      optionalVars: Object.freeze(t.optionalVars.slice()),
      schema: t.schema
    });
  });
}

module.exports = {
  getPrompt,
  listPrompts,
  PROMPT_LIBRARY_VERSION
};
