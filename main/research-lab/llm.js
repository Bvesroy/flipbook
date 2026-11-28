/* ============================================================================
   Research Lab: model layer.

   This is the Batch 2 counterpart of `main/research/agents/llm.js`, but it is a
   *new* module: Batch 1 files are never rewritten. It adds no provider, no key
   handling and no network stack; it resolves the active adapter from the
   existing `main/ai/providers` manager and adapts defensively to the adapter's
   `chat({ messages, signal, ... })` / `completion(...)` call shape.

   Three rules make the output safe to drive a research pipeline:

     1. JSON or nothing. One repair attempt, then a task failure — never prose
        masquerading as structured data.
     2. Strict shape enforcement against the small schema subset
        (`type`, `required`, `properties`, `items`, `enum`, plus the harmless
        bounds `maxItems` / `maxLength`). Unknown keys are dropped, required keys
        and enums are checked.
     3. A budget that is spent, not assumed: calls and tokens are metered, and a
        call that would exceed a cap is refused before it reaches a provider.

   When no provider is configured the module degrades to deterministic,
   schema-shaped output derived *only* from the supplied text. Offline output
   never invents an identifier, quote, DOI, author or finding: every string it
   emits is either a literal fragment of the prompt or a value named by the
   schema's own `enum`.
   ========================================================================== */

const { FAILURE, DEFAULTS, CEILINGS } = require('./contracts');

/* ------------------------------------------------------------------------- */
/* 1. Text accounting                                                        */
/* ------------------------------------------------------------------------- */

/** Conservative token estimate used only when a provider reports no usage. */
function estimateTokens(text) {
  return Math.ceil(String(text == null ? '' : text).length / 4);
}

function clampPositive(value, fallback, max) {
  const n = Number(value);
  if (!Number.isFinite(n) || n <= 0) return fallback;
  return Math.min(max, Math.round(n));
}

/* ------------------------------------------------------------------------- */
/* 2. JSON extraction (reused idea from research/agents/llm.js)               */
/* ------------------------------------------------------------------------- */

/**
 * Pull the first complete JSON object out of a model response. Models wrap JSON
 * in fences, prepend "Here is the JSON:" and occasionally add a trailing
 * sentence; brace counting that ignores strings and escapes survives all three
 * without a dependency. A top-level array is wrapped as `{ items: [...] }`.
 */
function extractJsonObject(text) {
  const raw = String(text == null ? '' : text).trim();
  if (!raw) return null;
  const candidates = [];
  const fence = /```(?:json|JSON)?\s*([\s\S]*?)```/g;
  let match;
  while ((match = fence.exec(raw))) candidates.push(match[1].trim());
  candidates.push(raw);

  for (const candidate of candidates) {
    try {
      const parsed = JSON.parse(candidate);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return parsed;
      if (Array.isArray(parsed)) return { items: parsed };
    } catch (_) {
      /* fall through to brace scanning */
    }
    const scanned = scanObject(candidate);
    if (scanned) return scanned;
  }
  return null;
}

function scanObject(text) {
  for (let start = 0; start < text.length; start += 1) {
    if (text[start] !== '{') continue;
    let depth = 0;
    let inString = false;
    let escaped = false;
    for (let i = start; i < text.length; i += 1) {
      const ch = text[i];
      if (inString) {
        if (escaped) escaped = false;
        else if (ch === '\\') escaped = true;
        else if (ch === '"') inString = false;
        continue;
      }
      if (ch === '"') { inString = true; continue; }
      if (ch === '{') depth += 1;
      else if (ch === '}') {
        depth -= 1;
        if (depth === 0) {
          try {
            const parsed = JSON.parse(text.slice(start, i + 1));
            if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return parsed;
          } catch (_) {
            break;
          }
        }
      }
    }
  }
  return null;
}

function describeSchema(schema) {
  return JSON.stringify(schema == null ? {} : schema, null, 2);
}

/* ------------------------------------------------------------------------- */
/* 3. Shape enforcement                                                       */
/* ------------------------------------------------------------------------- */

/**
 * Validate and normalize a value against the schema subset. Violations are
 * returned rather than thrown so the caller can spend its single repair
 * attempt on the specific problem. `enum` is enforced even when `type` is also
 * present (the sibling module only checks enum when no type matched).
 */
function validate(value, schema, path = '') {
  const errors = [];
  if (!schema || typeof schema !== 'object') return { value, errors };

  if (Array.isArray(schema.enum) && !schema.enum.includes(value)) {
    return {
      value: schema.enum[0],
      errors: [`${path.slice(0, -1) || 'root'} must be one of ${schema.enum.join(', ')}`]
    };
  }

  if (schema.type === 'object') {
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
      return { value: {}, errors: [`${path || 'root'} must be an object`] };
    }
    const out = {};
    const properties = schema.properties || {};
    for (const [key, prop] of Object.entries(properties)) {
      const raw = value[key];
      if (raw === undefined || raw === null) {
        if ((schema.required || []).includes(key) && prop && prop.nullable !== true) {
          errors.push(`${path}${key} is required`);
        }
        continue;
      }
      const result = validate(raw, prop, `${path}${key}.`);
      if (result.errors.length) errors.push(...result.errors);
      else out[key] = result.value;
    }
    // Unknown keys are dropped: downstream code never has to defend against a
    // field the schema did not promise.
    return { value: out, errors };
  }

  if (schema.type === 'array') {
    if (!Array.isArray(value)) {
      return { value: [], errors: [`${path.slice(0, -1) || 'root'} must be an array`] };
    }
    const limit = clampPositive(schema.maxItems, 200, 200);
    const items = [];
    for (const entry of value.slice(0, limit)) {
      if (schema.items) {
        const result = validate(entry, schema.items, `${path}[]`);
        if (result.errors.length) errors.push(...result.errors);
        else items.push(result.value);
      } else {
        items.push(entry);
      }
    }
    return { value: items, errors };
  }

  if (schema.type === 'string') {
    if (value !== null && typeof value === 'object') {
      return { value: '', errors: [`${path.slice(0, -1)} must be a string`] };
    }
    const text = typeof value === 'string' ? value : String(value);
    return { value: text.trim().slice(0, clampPositive(schema.maxLength, 4000, 20000)), errors };
  }

  if (schema.type === 'number' || schema.type === 'integer') {
    // null / '' would otherwise coerce to 0 and silently invent a value.
    if (value === null || value === undefined || value === '') {
      return { value: 0, errors: [`${path.slice(0, -1)} must be a number`] };
    }
    const num = Number(value);
    if (!Number.isFinite(num)) {
      return { value: 0, errors: [`${path.slice(0, -1)} must be a number`] };
    }
    return { value: schema.type === 'integer' ? Math.round(num) : num, errors };
  }

  if (schema.type === 'boolean') {
    if (typeof value === 'boolean') return { value, errors };
    if (value === null || value === undefined) {
      return { value: false, errors: [`${path.slice(0, -1)} must be a boolean`] };
    }
    const text = String(value).toLowerCase();
    if (['true', 'yes', '1'].includes(text)) return { value: true, errors };
    if (['false', 'no', '0'].includes(text)) return { value: false, errors };
    return { value: false, errors: [`${path.slice(0, -1)} must be a boolean`] };
  }

  return { value, errors };
}

/* ------------------------------------------------------------------------- */
/* 4. FIFO semaphore with cancellation                                        */
/* ------------------------------------------------------------------------- */

function abortFailure() {
  const err = new Error('Model call cancelled');
  err.code = FAILURE.CANCELLED;
  err.retryable = false;
  return err;
}

/** A FIFO semaphore so concurrent lab agents cannot stampede one provider. */
function createSemaphore(limit) {
  let active = 0;
  const waiters = [];
  const max = Math.max(1, Math.round(Number(limit)) || 1);

  function release() {
    active -= 1;
    const next = waiters.shift();
    if (next) next();
  }

  return {
    limit: max,
    get active() { return active; },
    get pending() { return waiters.length; },
    async run(fn, signal) {
      if (signal && signal.aborted) throw abortFailure();
      if (active >= max) {
        await new Promise((resolve, reject) => {
          const onAbort = () => {
            const index = waiters.indexOf(grant);
            if (index >= 0) waiters.splice(index, 1);
            reject(abortFailure());
          };
          const grant = () => {
            if (signal && typeof signal.removeEventListener === 'function') {
              signal.removeEventListener('abort', onAbort);
            }
            resolve();
          };
          waiters.push(grant);
          if (signal && typeof signal.addEventListener === 'function') {
            signal.addEventListener('abort', onAbort, { once: true });
          }
        });
      }
      active += 1;
      try {
        return await fn();
      } finally {
        release();
      }
    }
  };
}

/* ------------------------------------------------------------------------- */
/* 5. Deterministic offline results                                           */
/* ------------------------------------------------------------------------- */

/** Literal fragments of the prompt — never new text. */
function deriveFragments(prompt) {
  const raw = String(prompt == null ? '' : prompt);
  const pieces = [];
  for (const part of raw.split(/\r?\n/)) {
    const trimmed = part.trim();
    if (trimmed) pieces.push(trimmed);
  }
  for (const part of raw.replace(/\s+/g, ' ').split(/;\s+|(?<=[.!?])\s+(?=[A-Z0-9])/)) {
    const trimmed = part.trim();
    if (trimmed && !pieces.includes(trimmed)) pieces.push(trimmed);
  }
  return pieces.slice(0, 12);
}

/**
 * Ids that already appear verbatim in the prompt. Only two things qualify:
 * tokens listed under an explicit EVIDENCE IDS heading, and strings with an
 * unmistakable evidence-id shape. Section labels such as "executive-summary"
 * are NOT ids — treating them as citations would fabricate provenance.
 */
function deriveIds(prompt) {
  const text = String(prompt == null ? '' : prompt);
  const found = [];
  const add = (value) => {
    const token = String(value || '').trim();
    if (token && !found.includes(token)) found.push(token);
  };
  const lines = text.split(/\r?\n/);
  let inIdBlock = false;
  for (const line of lines) {
    if (/^\s*(?:#+\s*)?EVIDENCE\s+IDS\b/i.test(line)) { inIdBlock = true; continue; }
    if (inIdBlock && /^\s*(?:#+\s*)?[A-Z][A-Z\s]{3,}:?\s*$/.test(line)) { inIdBlock = false; continue; }
    if (inIdBlock && /^\s*\(none supplied\b/i.test(line)) { inIdBlock = false; continue; }
    if (inIdBlock) {
      for (const match of line.matchAll(/\b[A-Za-z0-9][A-Za-z0-9_-]{5,}\b/g)) add(match[0]);
    }
  }
  // Verbatim evidence ids in the supplied prompts are either ev_*/cite-* or
  // 24-hex ids minted by contracts.id. Prose words are never ids.
  for (const match of text.matchAll(/\b(?:ev|evidence|evid|cite)[_-][A-Za-z0-9_-]{4,}\b/gi)) add(match[0]);
  for (const match of text.matchAll(/\b[0-9a-f]{16,64}\b/gi)) add(match[0]);
  if (/^\s*\(none supplied\b/im.test(text) && !found.length) return [];
  return found.slice(0, 24);
}

/**
 * Build a value for one schema node. Strings are literal prompt fragments (or
 * ''), arrays of ids are literal ids from the prompt, and fields that could be
 * mistaken for fabricated provenance (quote/author/doi/page) are deliberately
 * left empty. Enum values come from the schema, never from invention.
 */
function makeValue(schema, ctx, key = '') {
  if (!schema || typeof schema !== 'object') return '';
  if (Array.isArray(schema.enum)) return schema.enum[0];

  const name = String(key).toLowerCase();
  const type = schema.type || 'string';

  if (type === 'object') {
    const out = {};
    for (const [childKey, childSchema] of Object.entries(schema.properties || {})) {
      out[childKey] = makeValue(childSchema, ctx, childKey);
    }
    return out;
  }

  if (type === 'array') {
    if (/(citation|evidenceid|sourceid|ids?|links?)/.test(name)) {
      return ctx.ids.slice(0, clampPositive(schema.maxItems, 12, 200));
    }
    // A fabricated quote/author/doi is worse than an honest empty array.
    if (/(quote|verbatim|excerpt|author|doi)/.test(name)) return [];
    const limit = clampPositive(schema.maxItems, 3, 200);
    const count = Math.min(limit, Math.max(0, ctx.fragments.length));
    const out = [];
    for (let i = 0; i < count; i += 1) {
      out.push(makeValue(schema.items || { type: 'string' }, { ...ctx, pick: i }, name));
    }
    return out;
  }

  if (type === 'string') {
    if (/(quote|verbatim|excerpt|author|doi|page|url)/.test(name)) return '';
    if (/(citation|evidenceid|sourceid)/.test(name)) return ctx.ids[0] || '';
    const fragment = ctx.fragments[ctx.pick || 0] || '';
    if (/(heading|title|label|name)/.test(name)) return fragment.slice(0, 80);
    return fragment;
  }

  if (type === 'number' || type === 'integer') return type === 'integer' ? Math.round(ctx.count || 0) : (ctx.count || 0);
  if (type === 'boolean') return false;
  return '';
}

/**
 * Remove ids the model invented. Only strings present in the supplied
 * evidence block are kept; fields that are not citation/id fields are left
 * untouched. This is the last line of defence against fabricated provenance.
 */
function sanitizeCitations(value, allowedIds, key = '') {
  const dropped = [];
  if (!value || typeof value !== 'object') return { value, dropped };
  if (Array.isArray(value)) {
    const next = [];
    for (const item of value) {
      if (typeof item === 'string' && /(citation|evidenceid|sourceid|ids?|links?)/i.test(key)) {
        if (allowedIds.has(item)) next.push(item); else dropped.push(item);
      } else {
        const result = sanitizeCitations(item, allowedIds, key);
        next.push(result.value);
        dropped.push(...result.dropped);
      }
    }
    return { value: next, dropped };
  }
  const out = {};
  for (const [childKey, childValue] of Object.entries(value)) {
    if (typeof childValue === 'string' && /(citation|evidenceid|sourceid|ids?|links?)/i.test(childKey)) {
      if (allowedIds.has(childValue)) out[childKey] = childValue; else dropped.push(childValue);
      continue;
    }
    const result = sanitizeCitations(childValue, allowedIds, childKey);
    out[childKey] = result.value;
    dropped.push(...result.dropped);
  }
  return { value: out, dropped };
}

/** Schema-shaped, prompt-derived value used when no model is available. */
function offlineValue(schema, prompt) {
  const ctx = { fragments: deriveFragments(prompt), ids: deriveIds(prompt), pick: 0, count: deriveFragments(prompt).length };
  const checked = validate(makeValue(schema || {}, ctx, 'root'), schema);
  if (!checked.errors.length) return checked.value;
  // Should not happen, but a shape-valid skeleton is always better than a
  // value that violates the contract the caller was promised.
  return validate(makeValue(schema || {}, { fragments: [], ids: [], pick: 0, count: 0 }, 'root'), schema).value;
}

/* ------------------------------------------------------------------------- */
/* 6. Provider adaptation                                                     */
/* ------------------------------------------------------------------------- */

/** The argument may be the manager, a getter returning it, or a holder object. */
function detectManager(providersValue) {
  let holder = null;
  try {
    holder = typeof providersValue === 'function' ? providersValue() : providersValue;
  } catch (_) {
    return null;
  }
  return managerFrom(holder);
}

function managerFrom(holder) {
  if (!holder || typeof holder === 'object' && typeof holder.then === 'function') return null;
  if (!holder || typeof holder !== 'object') return null;
  if (typeof holder.resolve === 'function') return holder;
  if (holder.providers && typeof holder.providers === 'object' && typeof holder.providers.resolve === 'function') return holder.providers;
  if (holder.aiService && holder.aiService.providers && typeof holder.aiService.providers.resolve === 'function') {
    return holder.aiService.providers;
  }
  return null;
}

function normalizeAnswer(answer) {
  if (typeof answer === 'string') return { text: answer, usage: null, model: null };
  if (!answer || typeof answer !== 'object') return { text: '', usage: null, model: null };
  let text = '';
  if (typeof answer.text === 'string') text = answer.text;
  else if (typeof answer.content === 'string') text = answer.content;
  else if (answer.message && typeof answer.message.content === 'string') text = answer.message.content;
  else if (typeof answer.completion === 'string') text = answer.completion;
  return { text, usage: answer.usage || (answer.meta && answer.meta.usage) || null, model: answer.model || null };
}

/** Provider usage dialects: OpenAI, Ollama and OpenCode all report differently. */
function usageTokens(usage) {
  if (!usage || typeof usage !== 'object') return null;
  const candidates = [
    usage.totalTokens, usage.total_tokens, usage.total,
    usage.promptTokens + usage.completionTokens,
    usage.prompt_tokens + usage.completion_tokens,
    usage.input_tokens + usage.output_tokens
  ];
  for (const value of candidates) {
    const n = Number(value);
    if (Number.isFinite(n) && n > 0) return n;
  }
  return null;
}

function errorWithCode(err, fallback) {
  const failure = new Error(err && err.message ? err.message : fallback);
  failure.code = (err && err.code) || fallback;
  failure.retryable = err && typeof err.retryable === 'boolean' ? err.retryable : false;
  return failure;
}

/* ------------------------------------------------------------------------- */
/* 7. Factory                                                                 */
/* ------------------------------------------------------------------------- */

/**
 * @param {object} options
 * @param {object|Function} options.providers - AI provider manager, a getter
 *        returning it, or a holder exposing it as `.providers`.
 * @param {Function} [options.log]
 * @param {object} [options.budget] - `{ tokens, calls, concurrency }` caps.
 * @param {string} [options.providerId] - optional explicit provider id.
 */
function createLabModel(options = {}) {
  const providersValue = options.providers === undefined ? null : options.providers;
  const log = typeof options.log === 'function' ? options.log : () => {};
  const budgetInput = options.budget && typeof options.budget === 'object'
    ? options.budget
    : (Number.isFinite(Number(options.budget)) ? { tokens: Number(options.budget) } : {});
  const caps = {
    tokens: clampPositive(budgetInput.tokens != null ? budgetInput.tokens : budgetInput.maxTokens, DEFAULTS.tokens, CEILINGS.tokens),
    calls: clampPositive(budgetInput.calls != null ? budgetInput.calls : (budgetInput.maxCalls != null ? budgetInput.maxCalls : budgetInput.llmCalls), DEFAULTS.llmCalls, CEILINGS.llmCalls)
  };
  const semaphore = createSemaphore(
    options.concurrency != null ? options.concurrency : (budgetInput.concurrency != null ? budgetInput.concurrency : DEFAULTS.concurrency)
  );
  const stats = { calls: 0, tokens: 0, failures: 0, repaired: 0, offline: 0 };
  let cached = null;
  let configured = Boolean(detectManager(providersValue));

  function safeLog(message) {
    try { log(String(message)); } catch (_) { /* logging must never break a call */ }
  }

  async function resolveManager() {
    let holder = providersValue;
    if (typeof holder === 'function') holder = await holder();
    if (holder && typeof holder.then === 'function') holder = await holder;
    return managerFrom(holder);
  }

  /** Resolve and cache the live adapter once; settings changes need a new model. */
  async function resolveProvider() {
    if (cached) return cached;
    const manager = await resolveManager();
    if (!manager) throw errorWithCode(null, FAILURE.NO_PROVIDER);
    try {
      const provider = options.providerId
        ? await manager.resolve(options.providerId)
        : await manager.resolve();
      if (!provider || typeof provider !== 'object') throw new Error('No active AI provider is configured.');
      const call = typeof provider.chat === 'function' ? provider.chat
        : (typeof provider.completion === 'function' ? provider.completion : provider.complete);
      if (typeof call !== 'function') throw new Error('The active provider has no chat/completion method.');
      cached = {
        provider,
        call,
        id: provider.id || null,
        model: provider.model || null
      };
      configured = true;
      return cached;
    } catch (err) {
      configured = false;
      throw errorWithCode(err, FAILURE.NO_PROVIDER);
    }
  }

  /** Adapt the real `chat({ messages, signal, ... })` shape and its siblings. */
  async function callProvider(live, messages, signal, maxTokens) {
    const opts = {
      messages,
      signal: signal || null,
      temperatureOverride: 0.1,
      maxTokensOverride: maxTokens
    };
    // A two-argument adapter takes `(messages, options)`; the shipped providers
    // all destructure a single options object (function arity 1).
    const answer = live.call.length >= 2
      ? await live.call.call(live.provider, messages, opts)
      : await live.call.call(live.provider, opts);
    return normalizeAnswer(answer);
  }

  function cancelled() {
    return {
      ok: false, reason: FAILURE.CANCELLED, offline: false,
      providerId: null, model: null, raw: '', data: null, text: ''
    };
  }

  function budgetFailure(kind) {
    return {
      ok: false, reason: FAILURE.BUDGET, offline: false,
      providerId: null, model: null, raw: '', data: null, text: '',
      message: `The research lab model budget is spent (${kind} cap reached).`
    };
  }

  /** Degrade gracefully: real, schema-shaped output derived from prompt text. */
  function offlineResult(params, isJson, reason) {
    const prompt = String(params.prompt == null ? (params.user == null ? '' : params.user) : params.prompt);
    stats.offline += 1;
    safeLog(`research-lab model offline (${reason}); using prompt-derived result`);
    if (isJson) {
      return {
        ok: true, data: offlineValue(params.schema, prompt), raw: '',
        providerId: null, model: null, offline: true, reason
      };
    }
    const fragments = deriveFragments(prompt);
    return {
      ok: true, text: fragments[0] || '', raw: '',
      providerId: null, model: null, offline: true, reason
    };
  }

  /** Shared engine for completeJson / completeText. */
  async function run(params, isJson) {
    const input = params && typeof params === 'object' ? params : {};
    const signal = input.signal || null;
    const system = String(input.system == null ? '' : input.system).trim();
    const prompt = String(input.prompt == null ? (input.user == null ? '' : input.user) : input.prompt);
    const label = String(input.label || (isJson ? 'json task' : 'text task'));
    const schema = isJson ? (input.schema || { type: 'object' }) : null;

    if (signal && signal.aborted) return cancelled();

    let live;
    try {
      live = await resolveProvider();
    } catch (err) {
      const reason = (err && err.code) || FAILURE.NO_PROVIDER;
      safeLog(`${label}: no provider (${reason})`);
      return offlineResult(input, isJson, reason);
    }
    if (signal && signal.aborted) return cancelled();

    const reserve = Math.min(4000, Math.max(128,
      estimateTokens(system) + estimateTokens(prompt) + estimateTokens(isJson ? describeSchema(schema) : '') + 256
    ));
    if (stats.calls + 1 > caps.calls) return budgetFailure('calls');
    if (stats.tokens + reserve > caps.tokens) return budgetFailure('tokens');

    const outputContract = isJson
      ? ['OUTPUT CONTRACT',
        'Return exactly one JSON object and nothing else. No prose before or after it, no markdown fences.',
        'The object must match this schema. Omit a field rather than invent a value.',
        describeSchema(schema)].join('\n')
      : 'OUTPUT CONTRACT\nReturn plain text only. No markdown fences and no prefacing sentence.';
    const baseSystem = [system, outputContract].filter(Boolean).join('\n\n');
    let messages = [
      { role: 'system', content: baseSystem },
      { role: 'user', content: prompt.slice(0, 24000) }
    ];

    const attempts = isJson ? 2 : 1; // one initial call + exactly one repair
    let lastError = null;
    let raw = '';

    for (let attempt = 1; attempt <= attempts; attempt += 1) {
      if (stats.calls + 1 > caps.calls) return budgetFailure('calls');
      let answer;
      try {
        answer = await semaphore.run(
          () => callProvider(live, messages, signal, reserve),
          signal
        );
      } catch (err) {
        stats.failures += 1;
        if ((signal && signal.aborted) || (err && err.code === FAILURE.CANCELLED)) return cancelled();
        const reason = (err && err.code) || FAILURE.NETWORK;
        safeLog(`${label}: provider failed (${reason})`);
        return {
          ok: false, reason, offline: false,
          providerId: live.id, model: live.model, raw: '', data: null, text: '',
          message: err && err.message ? err.message : 'The provider did not answer.'
        };
      }

      stats.calls += 1;
      raw = answer.text;
      const modelName = answer.model || live.model || null;
      const tokens = usageTokens(answer.usage) == null
        ? estimateTokens(baseSystem) + estimateTokens(prompt) + estimateTokens(raw)
        : usageTokens(answer.usage);
      stats.tokens += tokens;
      if (signal && signal.aborted) return cancelled();

      if (!isJson) {
        return {
          ok: true, text: raw.trim(), raw, providerId: live.id,
          model: modelName, offline: false
        };
      }

      const parsed = extractJsonObject(raw);
      if (!parsed) {
        lastError = `${label} did not return JSON.`;
        safeLog(`${lastError} (attempt ${attempt})`);
        if (attempt < attempts) {
          messages = [
            ...messages,
            { role: 'assistant', content: raw.slice(0, 4000) },
            { role: 'user', content: 'That response was not a single JSON object. Return only the JSON object matching the schema.' }
          ];
          stats.repaired += 1;
          continue;
        }
        break;
      }

      const checked = validate(parsed, schema);
      if (checked.errors.length) {
        lastError = `${label} returned JSON that did not match the schema: ${checked.errors.slice(0, 3).join('; ')}`;
        safeLog(`${lastError} (attempt ${attempt})`);
        if (attempt < attempts) {
          messages = [
            ...messages,
            { role: 'assistant', content: JSON.stringify(parsed).slice(0, 4000) },
            { role: 'user', content: `Fix these schema problems and return only the corrected JSON object: ${checked.errors.slice(0, 6).join('; ')}` }
          ];
          stats.repaired += 1;
          continue;
        }
        break;
      }

      // A model cannot invent a citation. Any id-shaped value it returns must
      // have been supplied in the prompt's evidence block; drop it otherwise.
      const allowedIds = new Set(deriveIds(prompt));
      const sanitized = sanitizeCitations(checked.value, allowedIds);
      return {
        ok: true, data: sanitized.value, raw, providerId: live.id,
        model: modelName, offline: false, repaired: attempt > 1,
        droppedCitations: sanitized.dropped.length ? sanitized.dropped : undefined
      };
    }

    return {
      ok: false, reason: FAILURE.INVALID_OUTPUT, offline: false,
      providerId: live.id, model: live.model, raw, data: null, text: '',
      message: lastError || `${label} did not return usable JSON.`
    };
  }

  return {
    /** Sync availability probe — safe to call from a renderer-facing status(). */
    available() { return configured; },
    completeJson(params) { return run(params, true); },
    completeText(params) { return run(params, false); },
    status() {
      return {
        configured,
        providerId: cached ? cached.id : null,
        model: cached ? cached.model : null,
        calls: stats.calls,
        tokens: stats.tokens
      };
    },
    stats: () => ({ ...stats, budget: { ...caps } }),
    setBudget(next) {
      if (!next || typeof next !== 'object') return;
      if (Number.isFinite(Number(next.tokens))) caps.tokens = clampPositive(next.tokens, 1, CEILINGS.tokens);
      if (Number.isFinite(Number(next.calls))) caps.calls = clampPositive(next.calls, 1, CEILINGS.llmCalls);
    },
    // Exposed for hermetic tests.
    _internals: { estimateTokens, extractJsonObject, scanObject, validate, createSemaphore, offlineValue, deriveFragments, deriveIds, sanitizeCitations }
  };
}

module.exports = {
  createLabModel,
  estimateTokens,
  extractJsonObject,
  scanObject,
  describeSchema,
  validate,
  createSemaphore,
  offlineValue,
  deriveFragments,
  deriveIds,
  sanitizeCitations
};
