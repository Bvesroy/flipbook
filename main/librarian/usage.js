/* ============================================================================
   Research Librarian: usage and cost ledger.

   A background feature that calls a model on every import must be able to
   answer three questions at any moment: how much has it used today, on which
   provider, and at what cost. The ledger is append-only and local.

   Cost is deliberately allowed to be *unknown* (`null`) rather than zero. An
   unpriced hosted model that reports as free is a lie that only shows up on the
   invoice. Local providers are the only things reported as a real 0.
   ========================================================================== */

const { LIMITS } = require('./contracts');

/** Default prices in USD per million tokens. Conservative, and only used when the
 *  caller did not supply a price in settings. An entry matches a model id that
 *  contains the key, so `gpt-4o-mini-2024-07-18` is covered by `gpt-4o-mini`. */
const DEFAULT_PRICING = Object.freeze({
  'gpt-4o-mini': { input: 0.15, output: 0.6 },
  'gpt-4.1-mini': { input: 0.4, output: 1.6 },
  'gpt-4.1-nano': { input: 0.1, output: 0.4 },
  'gemini-1.5-flash': { input: 0.075, output: 0.3 },
  'gemini-2.0-flash': { input: 0.1, output: 0.4 },
  'gemini-2.5-flash': { input: 0.3, output: 2.5 },
  'claude-3-5-haiku': { input: 0.8, output: 4 },
  'claude-haiku': { input: 1, output: 5 }
});

const DAY_MS = 24 * 60 * 60 * 1000;

function dayStart(now = Date.now()) {
  const date = new Date(now);
  return new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate())).toISOString();
}

/** Rough token estimate when a provider returns no usage object. Four characters
 *  per token is the usual English approximation and is labelled as an estimate
 *  by the caller through `estimated`. */
function estimateTokens(text) {
  return Math.max(1, Math.ceil(String(text || '').length / 4));
}

function priceFor(model, pricing = {}) {
  const table = { ...DEFAULT_PRICING, ...(pricing || {}) };
  const name = String(model || '').toLowerCase();
  if (!name) return null;
  let match = null;
  for (const [key, value] of Object.entries(table)) {
    if (!name.includes(String(key).toLowerCase())) continue;
    if (!match || String(key).length > match.key.length) match = { key: String(key), value };
  }
  return match ? match.value : null;
}

/**
 * @param {object} db
 * @param {object} entry
 * @param {string} entry.task
 * @param {'fast'|'deep'|'embed'} [entry.tier]
 */
function recordUsage(db, entry = {}) {
  const promptTokens = Math.max(0, Math.round(Number(entry.promptTokens) || 0));
  const completionTokens = Math.max(0, Math.round(Number(entry.completionTokens) || 0));
  const total = Math.max(0, Math.round(Number(entry.totalTokens) || promptTokens + completionTokens));
  const cost = entry.costUsd === undefined ? null : entry.costUsd;
  const info = db.prepare(`
    INSERT INTO librarian_usage
      (task, tier, provider, model, prompt_tokens, completion_tokens, total_tokens,
       cost_usd, latency_ms, ok, error_code, cached, created_at)
    VALUES
      (@task, @tier, @provider, @model, @promptTokens, @completionTokens, @totalTokens,
       @costUsd, @latencyMs, @ok, @errorCode, @cached, @createdAt)
  `).run({
    task: String(entry.task || 'unknown').slice(0, 80),
    tier: entry.tier ? String(entry.tier).slice(0, 16) : null,
    provider: entry.provider ? String(entry.provider).slice(0, 80) : null,
    model: entry.model ? String(entry.model).slice(0, 160) : null,
    promptTokens,
    completionTokens,
    totalTokens: total,
    costUsd: cost === null || cost === undefined ? null : Number(cost),
    latencyMs: Math.max(0, Math.round(Number(entry.latencyMs) || 0)),
    ok: entry.ok === false ? 0 : 1,
    errorCode: entry.errorCode ? String(entry.errorCode).slice(0, 80) : null,
    cached: entry.cached ? 1 : 0,
    createdAt: entry.createdAt || new Date().toISOString()
  });
  return { promptTokens, completionTokens, totalTokens: total, costUsd: cost };
}

function sumRows(rows) {
  let promptTokens = 0;
  let completionTokens = 0;
  let totalTokens = 0;
  let costUsd = 0;
  let calls = 0;
  let errors = 0;
  let cached = 0;
  for (const row of rows) {
    calls += 1;
    promptTokens += Number(row.prompt_tokens) || 0;
    completionTokens += Number(row.completion_tokens) || 0;
    totalTokens += Number(row.total_tokens) || 0;
    if (row.cost_usd !== null && row.cost_usd !== undefined) costUsd += Number(row.cost_usd);
    if (!row.ok) errors += 1;
    if (row.cached) cached += 1;
  }
  return { calls, errors, cached, promptTokens, completionTokens, totalTokens, costUsd };
}

/**
 * Aggregate the ledger.
 *
 * @param {object} db
 * @param {{days?:number, now?:number}} [options]
 */
function usageSummary(db, { days = 7, now = Date.now() } = {}) {
  const windowDays = Math.max(1, Math.min(365, Math.round(Number(days) || 7)));
  const since = new Date(now - windowDays * DAY_MS).toISOString();
  const todaySince = dayStart(now);
  const rows = db.prepare('SELECT * FROM librarian_usage WHERE created_at >= ? ORDER BY created_at DESC').all(since);
  const todayRows = rows.filter((row) => row.created_at >= todaySince);
  const monthRows = rows.filter((row) => row.created_at >= new Date(now - 30 * DAY_MS).toISOString());

  const group = (keyOf) => {
    const buckets = new Map();
    for (const row of rows) {
      const key = keyOf(row) || 'unknown';
      if (!buckets.has(key)) buckets.set(key, []);
      buckets.get(key).push(row);
    }
    return [...buckets.entries()]
      .map(([key, groupRows]) => ({
        key,
        provider: groupRows[0].provider,
        model: groupRows[0].model,
        task: groupRows[0].task,
        ...sumRows(groupRows)
      }))
      .sort((a, b) => b.totalTokens - a.totalTokens);
  };

  return {
    windowDays,
    since,
    calls: rows.length,
    ...sumRows(rows),
    today: { since: todaySince, ...sumRows(todayRows) },
    month: sumRows(monthRows),
    providers: group((row) => row.provider),
    models: group((row) => `${row.provider || 'none'}|${row.model || ''}`),
    tasks: group((row) => row.task),
    recent: rows.slice(0, 50).map((row) => ({
      id: row.id,
      task: row.task,
      tier: row.tier,
      provider: row.provider,
      model: row.model,
      totalTokens: row.total_tokens,
      costUsd: row.cost_usd,
      latencyMs: row.latency_ms,
      ok: Boolean(row.ok),
      errorCode: row.error_code,
      cached: Boolean(row.cached),
      createdAt: row.created_at
    }))
  };
}

function checkBudget(db, settings, { now = Date.now(), reserveTokens = 0 } = {}) {
  const since = dayStart(now);
  const row = db.prepare(`
    SELECT COALESCE(SUM(total_tokens), 0) AS tokens,
           COALESCE(SUM(CASE WHEN cost_usd IS NOT NULL THEN cost_usd ELSE 0 END), 0) AS cost
    FROM librarian_usage
    WHERE created_at >= ?
  `).get(since);
  const tokens = Number(row && row.tokens) || 0;
  const cost = Number(row && row.cost) || 0;
  const tokenLimit = Number(settings.dailyTokenBudget) || 0;
  const costLimit = Number(settings.dailyCostBudgetUsd) || 0;
  const tokenBlocked = tokenLimit > 0 && tokens + reserveTokens > tokenLimit;
  const costBlocked = costLimit > 0 && cost >= costLimit;
  return {
    allowed: !tokenBlocked && !costBlocked,
    tokens,
    cost,
    tokenLimit,
    costLimit,
    reason: tokenBlocked ? 'token-budget' : costBlocked ? 'cost-budget' : null,
    resetAt: new Date(Date.parse(since) + DAY_MS).toISOString()
  };
}

module.exports = {
  DEFAULT_PRICING,
  dayStart,
  estimateTokens,
  priceFor,
  recordUsage,
  usageSummary,
  checkBudget,
  LIMITS
};
