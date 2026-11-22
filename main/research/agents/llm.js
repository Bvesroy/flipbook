/* ============================================================================
   Deep Research: the model layer.

   Agents need a model for three things and no more: turning a research profile
   into search queries, reading a paper's text into structured fields, and
   writing a synthesis of an already-verified collection. Everything that can be
   decided from data is decided from data; the model is never the source of a
   paper, a DOI, an author or a citation count.

   Provider-agnostic by construction. The adapter comes from the *existing*
   provider manager (`main/ai/providers`), which already resolves OpenCode's CLI
   and HTTP transports, OpenAI-compatible endpoints and local Ollama. This file
   adds no provider, no key handling and no network stack of its own, so
   "DeepSeek V4.1 Flash through OpenCode" is configured where every other model
   in Flipbook is configured.

   Three rules make model output trustworthy enough to drive a task queue:

     1. **JSON or nothing.** A response that does not parse as one JSON object
        after one repair attempt is a task failure, not a partial success.
     2. **Shape enforcement.** Unknown keys are dropped and required keys are
        checked, so an agent's downstream code cannot be surprised by prose
        where an array was promised.
     3. **A budget that is spent, not assumed.** Every call is metered by the
        provider's reported usage when present and by a conservative character
        estimate when it is not, and a call that would exceed the session budget
        is refused before it is made.
   ========================================================================== */

const { FAILURE } = require('./contracts');

/** Rough token estimate used only when the provider reports no usage. */
function estimateTokens(text) {
  return Math.ceil(String(text || '').length / 4);
}

/**
 * Pull the first complete JSON object out of a model response.
 *
 * Models wrap JSON in fences, prepend "Here is the JSON:", and occasionally emit
 * a trailing sentence. Brace counting that ignores strings and escapes is the
 * only method that survives all three without a dependency.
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
      if (parsed && Array.isArray(parsed)) return { items: parsed };
    } catch (err) {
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
          const slice = text.slice(start, i + 1);
          try {
            const parsed = JSON.parse(slice);
            if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return parsed;
          } catch (err) {
            break;
          }
        }
      }
    }
  }
  return null;
}

/** Describe a schema compactly for the prompt. */
function describeSchema(schema) {
  return JSON.stringify(schema, null, 2);
}

function typeOk(value, type) {
  if (type === 'array') return Array.isArray(value);
  if (type === 'object') return value && typeof value === 'object' && !Array.isArray(value);
  if (type === 'integer') return Number.isInteger(value);
  if (type === 'number') return typeof value === 'number' && Number.isFinite(value);
  if (type === 'boolean') return typeof value === 'boolean';
  return typeof value === 'string';
}

/**
 * Validate and normalize model output against a small JSON-schema subset.
 *
 * The subset is deliberate: `type`, `required`, `properties`, `items`, `enum`,
 * `maxItems`, `maxLength`. It is enough to make an agent's contract enforceable
 * and small enough to review. Violations are returned, never thrown, so the
 * caller can spend its one repair attempt on the specific problem.
 */
function validate(value, schema, path = '') {
  const errors = [];
  if (!schema || typeof schema !== 'object') return { value, errors };

  if (schema.type === 'object') {
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
      return { value: {}, errors: [`${path || 'root'} must be an object`] };
    }
    const out = {};
    const properties = schema.properties || {};
    for (const [key, prop] of Object.entries(properties)) {
      const raw = value[key];
      if (raw === undefined || raw === null) {
        if ((schema.required || []).includes(key)) errors.push(`${path}${key} is required`);
        continue;
      }
      const result = validate(raw, prop, `${path}${key}.`);
      if (result.errors.length) errors.push(...result.errors);
      else out[key] = result.value;
    }
    // Unknown keys are dropped: an agent's parser should never have to defend
    // against a field the schema did not promise.
    return { value: out, errors };
  }

  if (schema.type === 'array') {
    if (!Array.isArray(value)) return { value: [], errors: [`${path.slice(0, -1) || 'root'} must be an array`] };
    const limit = Number(schema.maxItems) || 200;
    const items = [];
    for (const entry of value.slice(0, limit)) {
      if (schema.items) {
        const result = validate(entry, schema.items, `${path}[]`);
        if (result.errors.length) continue;
        items.push(result.value);
      } else {
        items.push(entry);
      }
    }
    return { value: items, errors };
  }

  if (schema.type === 'string') {
    const text = typeof value === 'string' ? value : String(value);
    if (!text.trim() && schema.required !== false && schema.nullable !== true) {
      return { value: '', errors: [`${path.slice(0, -1)} must be a non-empty string`] };
    }
    return { value: text.trim().slice(0, Number(schema.maxLength) || 4000), errors };
  }

  if (schema.type === 'number' || schema.type === 'integer') {
    const num = Number(value);
    if (!Number.isFinite(num)) return { value: null, errors: [`${path.slice(0, -1)} must be a number`] };
    return { value: schema.type === 'integer' ? Math.round(num) : num, errors };
  }

  if (schema.type === 'boolean') {
    if (typeof value === 'boolean') return { value, errors };
    const text = String(value).toLowerCase();
    if (['true', 'yes', '1'].includes(text)) return { value: true, errors };
    if (['false', 'no', '0'].includes(text)) return { value: false, errors };
    return { value: false, errors: [`${path.slice(0, -1)} must be a boolean`] };
  }

  if (Array.isArray(schema.enum) && !schema.enum.includes(value)) {
    return { value: schema.enum[0], errors: [`${path.slice(0, -1)} must be one of ${schema.enum.join(', ')}`] };
  }

  return { value, errors };
}

/** A FIFO semaphore, so model calls do not stampede a single provider. */
function createSemaphore(limit) {
  let active = 0;
  const waiters = [];
  const max = Math.max(1, Number(limit) || 1);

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
            if (signal) signal.removeEventListener('abort', onAbort);
            resolve();
          };
          waiters.push(grant);
          if (signal) signal.addEventListener('abort', onAbort, { once: true });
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

function abortFailure() {
  const err = new Error('Model call cancelled');
  err.code = FAILURE.CANCELLED;
  err.retryable = false;
  return err;
}

/**
 * @param {object} options
 * @param {object} options.providers - the AI provider manager (`ai.providers`)
 * @param {number} [options.concurrency]
 * @param {Function} [options.log]
 * @param {object} [options.budget] - `{ tokens, calls }` mutable session budget
 */
function createModelRouter(options = {}) {
  const providers = options.providers || null;
  const log = typeof options.log === 'function' ? options.log : () => {};
  const semaphore = createSemaphore(Number(options.concurrency) || 2);
  const budget = options.budget && typeof options.budget === 'object'
    ? options.budget
    : { tokens: 120000, calls: 400 };
  const stats = { calls: 0, failures: 0, tokens: 0, repaired: 0 };
  let cached = null;

  /** Can a model be called at all? Resolves the adapter once and reuses it. */
  async function resolve() {
    if (!providers) {
      const err = new Error('Flipbook AI is not available, so agents will run without model assistance.');
      err.code = FAILURE.NO_PROVIDER;
      err.retryable = false;
      throw err;
    }
    if (cached) return cached;
    try {
      const provider = await providers.resolve();
      cached = {
        provider,
        providerId: provider.id,
        model: provider.model || null,
        label: provider.label || provider.id
      };
      return cached;
    } catch (err) {
      const failure = new Error(err && err.message ? err.message : 'No AI provider is configured.');
      failure.code = FAILURE.NO_PROVIDER;
      failure.retryable = false;
      throw failure;
    }
  }

  /** Non-throwing availability probe for the UI and the planner. */
  async function status() {
    try {
      const live = await resolve();
      return {
        ok: true,
        providerId: live.providerId,
        model: live.model,
        label: live.label,
        calls: stats.calls,
        tokens: stats.tokens,
        budgetLeft: Math.max(0, Number(budget.tokens) || 0)
      };
    } catch (err) {
      return { ok: false, reason: err.code || 'no-provider', message: err.message };
    }
  }

  /**
   * Ask for one JSON object.
   *
   * @param {object} params
   * @param {string} params.system
   * @param {string} params.user
   * @param {object} params.schema
   * @param {AbortSignal} [params.signal]
   * @param {number} [params.maxTokens]
   * @param {number} [params.temperature]
   * @param {string} [params.label] - for logs and error messages
   * @returns {Promise<{ ok: true, data: object, model: string|null, providerId: string, tokens: number } |
   *                   { ok: false, reason: string, message: string }>}
   */
  async function complete(params = {}) {
    const label = params.label || 'model task';
    let live;
    try {
      live = await resolve();
    } catch (err) {
      return { ok: false, reason: err.code || FAILURE.NO_PROVIDER, message: err.message };
    }
    if (params.signal && params.signal.aborted) {
      return { ok: false, reason: FAILURE.CANCELLED, message: 'cancelled' };
    }
    const reserved = Math.min(Number(params.maxTokens) || 900, 4000);
    if (Number(budget.tokens) - stats.tokens - reserved < 0) {
      return { ok: false, reason: FAILURE.BUDGET, message: `The session's model budget is spent (${stats.tokens} tokens used).` };
    }

    const schemaText = describeSchema(params.schema);
    const baseSystem = [
      String(params.system || '').trim(),
      'OUTPUT CONTRACT',
      'Return exactly one JSON object and nothing else. No prose before or after it. No markdown fences.',
      'The object must match this schema. Omit a field rather than invent a value for it.',
      schemaText
    ].filter(Boolean).join('\n\n');

    let messages = [
      { role: 'system', content: baseSystem },
      { role: 'user', content: String(params.user || '').slice(0, 24000) }
    ];

    const attempts = 2;
    let lastError = null;
    for (let attempt = 1; attempt <= attempts; attempt += 1) {
      const result = await semaphore.run(async () => {
        try {
          const answer = await live.provider.chat({
            messages,
            signal: params.signal || null,
            temperatureOverride: params.temperature !== undefined ? params.temperature : 0.1,
            maxTokensOverride: reserved
          });
          return { ok: true, answer };
        } catch (err) {
          return {
            ok: false,
            code: err && err.code ? err.code : FAILURE.PROVIDER,
            message: err && err.message ? err.message : 'The provider did not answer.',
            retryable: err && typeof err.retryable === 'boolean' ? err.retryable : true
          };
        }
      }, params.signal);

      if (!result.ok) {
        stats.failures += 1;
        if (params.signal && params.signal.aborted) {
          return { ok: false, reason: FAILURE.CANCELLED, message: 'cancelled' };
        }
        return { ok: false, reason: result.code, message: result.message, retryable: result.retryable };
      }

      const usage = (result.answer && result.answer.usage) || null;
      const text = (result.answer && result.answer.text) || '';
      const tokens = usage && Number.isFinite(Number(usage.totalTokens || usage.total_tokens))
        ? Number(usage.totalTokens || usage.total_tokens)
        : estimateTokens(baseSystem) + estimateTokens(params.user) + estimateTokens(text);
      stats.calls += 1;
      stats.tokens += tokens;
      budget.calls = (Number(budget.calls) || 0) + 1;

      const parsed = extractJsonObject(text);
      if (!parsed) {
        lastError = `${label} did not return JSON.`;
        log(`${lastError} (attempt ${attempt})`);
        if (attempt < attempts) {
          messages = [
            ...messages,
            { role: 'assistant', content: text.slice(0, 4000) },
            { role: 'user', content: 'That response was not a single JSON object. Return only the JSON object matching the schema.' }
          ];
          stats.repaired += 1;
        }
        continue;
      }

      const checked = validate(parsed, params.schema);
      if (checked.errors.length) {
        lastError = `${label} returned JSON that did not match the schema: ${checked.errors.slice(0, 3).join('; ')}`;
        log(`${lastError} (attempt ${attempt})`);
        if (attempt < attempts) {
          messages = [
            ...messages,
            { role: 'assistant', content: JSON.stringify(parsed).slice(0, 4000) },
            { role: 'user', content: `Fix these schema problems and return only the corrected JSON object: ${checked.errors.slice(0, 6).join('; ')}` }
          ];
          stats.repaired += 1;
        }
        continue;
      }

      return {
        ok: true,
        data: checked.value,
        raw: text,
        providerId: live.providerId,
        model: (result.answer && result.answer.model) || live.model || null,
        tokens,
        repaired: attempt > 1
      };
    }

    return {
      ok: false,
      reason: FAILURE.INVALID_OUTPUT,
      message: lastError || `${label} did not return usable JSON.`,
      retryable: true
    };
  }

  return {
    complete,
    status,
    resolve,
    stats: () => ({ ...stats, budget: { ...budget } }),
    setBudget: (next) => {
      if (next && Number.isFinite(Number(next.tokens))) budget.tokens = Number(next.tokens);
      if (next && Number.isFinite(Number(next.calls))) budget.calls = Number(next.calls);
    },
    // Exposed for hermetic tests.
    _internals: { extractJsonObject, validate, estimateTokens, semaphore }
  };
}

module.exports = {
  createModelRouter,
  extractJsonObject,
  validate,
  estimateTokens,
  createSemaphore,
  describeSchema
};
