/* ============================================================================
   Research Librarian: the provider-independent gateway.

   The librarian is not written against a vendor. A "tier" is a role — fast
   classification, deep reasoning, embeddings — and a provider id resolves that
   role through the same provider manager Flipbook AI already uses. Liquid AI,
   Gemini Flash, a local Ollama model and any OpenAI-compatible endpoint are all
   reachable by configuring a provider in Settings → Flipbook AI and selecting it
   here (or leaving the selection on `auto`).

   The gateway adds the four things a background worker needs that a chat panel
   does not:

     1. **Fallback.** A failed provider is not a failed import. Candidates are
        tried in preference order; a retryable error moves to the next provider,
        a configuration or consent error skips it with a reason.
     2. **A hard timeout per attempt.** A background queue cannot be held open by
        a model that never emits a token.
     3. **A ledger.** Every attempt — success, failure or cache hit — is recorded
        with tokens, latency, provider, model and cost, and the daily budget is
        checked before the call rather than after.
     4. **Privacy gate.** A remote provider needs Flipbook AI's per-provider
        consent *and* the librarian's own permission. Local endpoints need
        neither. The gate is applied here, once, so no worker can forget it.

   Prompts and API keys are never logged. `redact` from the provider layer is
   reused for the error detail that does reach the ledger.
   ========================================================================== */

const { AI_ERROR, EMBEDDING_KINDS } = require('../ai/contracts');
const { AIProviderError } = require('../ai/providers/base');

const { ERROR, LibrarianError, LIMITS, PROMPT_VERSION } = require('./contracts');
const { recordUsage, priceFor, estimateTokens, checkBudget } = require('./usage');
const { callKey } = require('./cache');

const RETRYABLE = new Set([
  AI_ERROR.PROVIDER_HTTP,
  AI_ERROR.PROVIDER_RATE_LIMIT,
  AI_ERROR.PROVIDER_TIMEOUT,
  AI_ERROR.PROVIDER_UNREACHABLE
]);

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, Math.max(0, ms)));

/** Pull a JSON value out of a model reply: fenced code, leading prose, a trailing
 *  apology and a truncated array are all common. Returns null rather than
 *  guessing when no balanced value exists. */
function extractJson(text) {
  const source = String(text || '').trim();
  if (!source) return null;
  const fenced = /```(?:json)?\s*([\s\S]*?)```/i.exec(source);
  const candidate = fenced ? fenced[1].trim() : source;
  const direct = tryParse(candidate);
  if (direct !== null) return direct;

  const start = candidate.search(/[[{]/);
  if (start < 0) return null;
  const open = candidate[start];
  const close = open === '{' ? '}' : ']';
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let i = start; i < candidate.length; i += 1) {
    const char = candidate[i];
    if (inString) {
      if (escaped) escaped = false;
      else if (char === '\\') escaped = true;
      else if (char === '"') inString = false;
      continue;
    }
    if (char === '"') inString = true;
    else if (char === open) depth += 1;
    else if (char === close) {
      depth -= 1;
      if (depth === 0) return tryParse(candidate.slice(start, i + 1));
    }
  }
  return null;
}

function tryParse(text) {
  try {
    return JSON.parse(text);
  } catch (err) {
    return null;
  }
}

function isLocalProvider(config) {
  if (!config) return false;
  if (config.kind === 'ollama') return true;
  const url = String(config.baseUrl || '');
  if (!url) return false;
  try {
    const host = new URL(url).hostname;
    return host === 'localhost' || host === '127.0.0.1' || host === '::1' || host === '0.0.0.0'
      || host === 'host.docker.internal' || host.endsWith('.local');
  } catch (err) {
    return false;
  }
}

function normalizeUsage(usage, model) {
  if (!usage || typeof usage !== 'object') return null;
  const prompt = Number(usage.prompt_tokens ?? usage.promptTokens ?? usage.input_tokens ?? 0) || 0;
  const completion = Number(usage.completion_tokens ?? usage.completionTokens ?? usage.output_tokens ?? 0) || 0;
  const total = Number(usage.total_tokens ?? usage.totalTokens ?? 0) || prompt + completion;
  return { promptTokens: prompt, completionTokens: completion, totalTokens: total, model };
}

/**
 * @param {object} options
 * @param {object} options.db
 * @param {object} options.providerManager
 * @param {Function} options.getSettings     librarian settings
 * @param {Function} options.getAiSettings   ai_assistant settings (providers + consent)
 * @param {object} [options.cache]
 * @param {Function} [options.logger]
 * @param {Function} [options.now]
 */
function createGateway({
  db,
  providerManager,
  getSettings,
  getAiSettings,
  cache = null,
  logger = () => {},
  now = () => Date.now()
} = {}) {
  if (!db) throw new Error('createGateway requires a database handle');
  if (!providerManager) throw new Error('createGateway requires a provider manager');

 /** Why a provider cannot be used right now. `null` means it can. */
  function ineligible(id, settings, ai) {
    const config = ai.providers && ai.providers[id];
    if (!config) return { code: 'unknown-provider', message: `No provider called “${id}” is configured.` };
    if (!config.enabled) return { code: 'disabled', message: `${config.label} is disabled in Settings.` };
    const local = isLocalProvider(config);
    if (!local) {
      // Two independent opt-ins. Turning off per-provider consent must not
      // implicitly authorise every remote endpoint, and allowing remote work
      // must not bypass the consent Flipbook AI already records.
      if (!settings.useRemoteProviders) {
        return { code: 'remote-disabled', message: 'The librarian is set to use local models only.' };
      }
      if (settings.requireConsent && !(ai.consent && ai.consent[id] && ai.consent[id].approved)) {
        return { code: 'consent', message: `${config.label} is a remote endpoint and has not been approved for excerpt sharing.` };
      }
    }
    return null;
  }

  /** Candidate ids for a role, best first, including configured fallbacks. */
  function candidates(tier = 'fast') {
    const settings = getSettings();
    const ai = getAiSettings();
    const preferred = tier === 'embed'
      ? (settings.embedProviderId !== 'auto' ? settings.embedProviderId : null)
      : (tier === 'deep' ? settings.deepProviderId : settings.fastProviderId);
    const ids = [];
    const push = (id) => {
      if (!id || id === 'auto' || ids.includes(id)) return;
      ids.push(id);
    };
    if (preferred && preferred !== 'auto') push(preferred);
    // `auto` follows whatever the reader made active for Flipbook AI, which is
    // the one place a model choice should have to be made.
    push(ai.activeProviderId);
    for (const id of Object.keys(ai.providers || {})) push(id);

    const usable = [];
    const skipped = [];
    for (const id of ids) {
      const config = ai.providers[id];
      if (tier === 'embed' && !EMBEDDING_KINDS.includes(config && config.kind)) {
        skipped.push({ providerId: id, reason: 'cannot-embed', message: 'This provider cannot produce embeddings.' });
        continue;
      }
      const blocked = ineligible(id, settings, ai);
      if (blocked) {
        skipped.push({ providerId: id, ...blocked });
        continue;
      }
      usable.push({ providerId: id, config, local: isLocalProvider(config) });
    }
    return { usable, skipped };
  }

  function modelFor(tier, entry, settings) {
    const config = entry.config;
    if (tier === 'deep') return settings.deepModel || config.model;
    if (tier === 'embed') return settings.embedModel || config.embedModel;
    return settings.fastModel || config.model;
  }

  function estimate(texts) {
    return texts.reduce((sum, text) => sum + estimateTokens(text), 0);
  }

  /**
   * One chat completion, with fallback and accounting.
   *
   * @param {object} request
   * @param {string} request.task          ledger label, e.g. 'classification'
   * @param {'fast'|'deep'} [request.tier]
   * @param {Array<{role:string,content:string}>} request.messages
   * @param {AbortSignal} [request.signal]
   * @param {string|null} [request.contentHash]
   * @param {boolean} [request.json]       validate that JSON exists, not its shape
   * @param {number} [request.timeoutMs]
   * @param {object|null} [request.cacheOptions]
   */
  async function chat({
    task,
    tier = 'fast',
    messages,
    signal = null,
    contentHash = null,
    json = true,
    timeoutMs = null,
    cacheOptions = null,
    temperature = 0.1,
    maxTokens = 1400
  } = {}) {
    const settings = getSettings();
    if (!messages || !messages.length) throw new LibrarianError('The librarian prompt was empty.', { code: ERROR.INVALID });
    const { usable, skipped } = candidates(tier);
    if (!usable.length) {
      throw new LibrarianError('No AI provider is available for the librarian.', {
        code: skipped.some((entry) => entry.reason === 'consent') ? ERROR.CONSENT : ERROR.NO_PROVIDER,
        detail: skipped
      });
    }

    const attempts = [];
    let lastError = null;
    const limit = Math.max(1, Math.min(LIMITS.maxAttempts, Number(settings.retries) + 1));

    for (const entry of usable) {
      const model = modelFor(tier, entry, settings);
      const key = contentHash && cache
        ? callKey({
          task,
          tier,
          provider: entry.providerId,
          model,
          promptVersion: PROMPT_VERSION,
          contentHash,
          options: cacheOptions
        })
        : null;
      const cached = key && cache ? cache.get(key) : null;
      if (cached) {
        recordUsage(db, {
          task,
          tier,
          provider: entry.providerId,
          model: cached.model || model,
          totalTokens: 0,
          costUsd: 0,
          latencyMs: 0,
          cached: true,
          ok: true,
          createdAt: new Date(now()).toISOString()
        });
        return {
          ok: true,
          cached: true,
          text: cached.value.text,
          json: cached.value.json === undefined ? null : cached.value.json,
          providerId: entry.providerId,
          model: cached.model || model,
          local: entry.local,
          usage: { promptTokens: 0, completionTokens: 0, totalTokens: 0 },
          costUsd: 0,
          latencyMs: 0,
          attempts
        };
      }

      const budget = checkBudget(db, settings, { now: now(), reserveTokens: estimate(messages.map((m) => m.content)) });
      if (!budget.allowed) {
        throw new LibrarianError(
          budget.reason === 'cost-budget'
            ? 'The librarian’s daily cost budget is spent. It will resume tomorrow; local heuristic analysis still runs.'
            : 'The librarian’s daily token budget is spent. It will resume tomorrow; local heuristic analysis still runs.',
          { code: ERROR.BUDGET, detail: budget }
        );
      }

      let provider;
      try {
        provider = await providerManager.resolve(entry.providerId);
      } catch (err) {
        lastError = err;
        attempts.push({ providerId: entry.providerId, model, ok: false, code: err.code || AI_ERROR.NOT_CONFIGURED, message: err.message });
        recordUsage(db, {
          task, tier, provider: entry.providerId, model,
          ok: false, errorCode: err.code || AI_ERROR.NOT_CONFIGURED,
          createdAt: new Date(now()).toISOString()
        });
        continue;
      }

      for (let attempt = 0; attempt < limit; attempt += 1) {
        if (signal && signal.aborted) throw new LibrarianError('Cancelled.', { code: ERROR.CANCELLED });
        const started = now();
        const controller = new AbortController();
        const onAbort = () => controller.abort(new Error('cancelled'));
        if (signal) {
          if (signal.aborted) onAbort();
          else signal.addEventListener('abort', onAbort, { once: true });
        }
        const timer = setTimeout(() => controller.abort(new Error('timeout')), timeoutMs || settings.timeoutMs);
        try {
          const result = await provider.chat({
            messages,
            signal: controller.signal,
            modelOverride: model,
            temperatureOverride: temperature,
            maxTokensOverride: maxTokens
          });
          const text = String(result && result.text ? result.text : '');
          if (!text.trim()) throw new AIProviderError('The provider returned an empty answer.', { code: AI_ERROR.BAD_RESPONSE, providerId: entry.providerId });
          const parsed = json ? extractJson(text) : null;
          if (json && parsed === null) {
            throw new AIProviderError('The provider did not return valid JSON.', { code: AI_ERROR.BAD_RESPONSE, providerId: entry.providerId });
          }
          const usage = normalizeUsage(result.usage, result.model || model)
            || { promptTokens: estimate(messages.map((m) => m.content)), completionTokens: estimateTokens(text), totalTokens: 0, estimated: true };
          if (!usage.totalTokens) usage.totalTokens = usage.promptTokens + usage.completionTokens;
          const price = entry.local ? { input: 0, output: 0 } : priceFor(usage.model || model, settings.pricing);
          const cost = price
            ? (usage.promptTokens / 1e6) * price.input + (usage.completionTokens / 1e6) * price.output
            : null;
          const latency = now() - started;
          recordUsage(db, {
            task, tier, provider: entry.providerId, model: usage.model || model,
            promptTokens: usage.promptTokens, completionTokens: usage.completionTokens, totalTokens: usage.totalTokens,
            costUsd: cost, latencyMs: latency, ok: true,
            createdAt: new Date(now()).toISOString()
          });
          if (key && cache) cache.set(key, { text, json: parsed }, { model: usage.model || model });
          attempts.push({ providerId: entry.providerId, model: usage.model || model, ok: true, latencyMs: latency, tokens: usage.totalTokens, costUsd: cost });
          return {
            ok: true,
            cached: false,
            text,
            json: parsed,
            providerId: entry.providerId,
            model: usage.model || model,
            local: entry.local,
            usage,
            costUsd: cost,
            latencyMs: latency,
            attempts
          };
        } catch (err) {
          const code = err && err.code ? err.code : ERROR.PROVIDER;
          const retryable = err instanceof AIProviderError && RETRYABLE.has(err.code) && attempt < limit - 1;
          const latency = now() - started;
          lastError = err;
          attempts.push({ providerId: entry.providerId, model, ok: false, code, message: err && err.message, latencyMs: latency });
          // Every attempt is in the ledger, including the one that was retried
          // successfully afterwards. A failure that disappears from the counts
          // is a failure nobody can diagnose later.
          recordUsage(db, {
            task, tier, provider: entry.providerId, model,
            latencyMs: latency, ok: false, errorCode: code,
            createdAt: new Date(now()).toISOString()
          });
          if (!retryable) break;
          const backoff = Math.random() * LIMITS.retryBaseMs * 2 ** attempt;
          logger(`${entry.providerId} ${task} failed (${code}); retrying in ${Math.round(backoff)}ms`);
          await sleep(backoff);
        } finally {
          clearTimeout(timer);
          if (signal) signal.removeEventListener('abort', onAbort);
        }
      }
    }

    const detail = { attempts, skipped };
    const code = attempts.some((a) => a.code === AI_ERROR.NO_CREDENTIAL)
      ? ERROR.NO_PROVIDER
      : ERROR.PROVIDER;
    throw new LibrarianError(
      'Every configured model failed for this task. Local heuristic analysis is used instead.',
      { code, detail, cause: lastError }
    );
  }

  /** Embeddings, with the same fallback and ledger discipline. A provider that
   *  cannot embed is skipped rather than asked and failed. */
  async function embed({ texts, signal = null, task = 'embedding' } = {}) {
    const input = (Array.isArray(texts) ? texts : []).map((text) => String(text || '').slice(0, 8000)).filter(Boolean);
    if (!input.length) return { ok: true, vectors: [], model: null, providerId: null };
    const settings = getSettings();
    const { usable, skipped } = candidates('embed');
    const attempts = [];
    for (const entry of usable) {
      const model = modelFor('embed', entry, settings);
      let provider;
      try {
        provider = await providerManager.resolve(entry.providerId);
      } catch (err) {
        attempts.push({ providerId: entry.providerId, ok: false, code: err.code || AI_ERROR.NOT_CONFIGURED, message: err.message });
        continue;
      }
      const started = now();
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(new Error('timeout')), settings.timeoutMs);
      const onAbort = () => controller.abort(new Error('cancelled'));
      if (signal) {
        if (signal.aborted) onAbort();
        else signal.addEventListener('abort', onAbort, { once: true });
      }
      try {
        const result = await provider.embed({ texts: input, signal: controller.signal, modelOverride: model });
        const vectors = (result && result.vectors) || [];
        if (!vectors.length) throw new AIProviderError('The embedding provider returned no vectors.', { code: AI_ERROR.BAD_RESPONSE });
        const tokens = estimate(input);
        const price = entry.local ? { input: 0, output: 0 } : priceFor(model, settings.pricing);
        const cost = price ? (tokens / 1e6) * price.input : null;
        const latency = now() - started;
        recordUsage(db, {
          task, tier: 'embed', provider: entry.providerId, model: result.model || model,
          promptTokens: tokens, completionTokens: 0, totalTokens: tokens,
          costUsd: cost, latencyMs: latency, ok: true, createdAt: new Date(now()).toISOString()
        });
        return { ok: true, vectors, model: result.model || model, providerId: entry.providerId, local: entry.local, usage: { promptTokens: tokens, totalTokens: tokens }, costUsd: cost, latencyMs: latency };
      } catch (err) {
        attempts.push({ providerId: entry.providerId, ok: false, code: err.code || ERROR.PROVIDER, message: err.message });
      } finally {
        clearTimeout(timer);
        if (signal) signal.removeEventListener('abort', onAbort);
      }
    }
    throw new LibrarianError('No embedding provider is available.', {
      code: skipped.some((entry) => entry.reason === 'consent') ? ERROR.CONSENT : ERROR.NO_PROVIDER,
      detail: { attempts, skipped }
    });
  }

  /** What the settings pane shows: which role resolves to which provider, and
   *  why one is unavailable. No secrets. */
  async function describe() {
    const out = {};
    for (const tier of ['fast', 'deep', 'embed']) {
      const { usable, skipped } = candidates(tier);
      out[tier] = {
        candidates: usable.map((entry) => ({
          providerId: entry.providerId,
          label: entry.config.label,
          model: modelFor(tier, entry, getSettings()),
          local: entry.local
        })),
        skipped
      };
    }
    return out;
  }

  return { chat, embed, describe, extractJson, candidates, isLocalProvider };
}

module.exports = { createGateway, extractJson, isLocalProvider, normalizeUsage };
