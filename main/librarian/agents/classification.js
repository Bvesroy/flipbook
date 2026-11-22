/* ============================================================================
   Research Librarian: the classification agent.

   One job: turn a document sample into a subject, subtopics, concepts, tags and
   a summary. It asks the fast tier first because classification is a bounded,
   high-volume task; the deep tier is reserved for the quality agent's audit of a
   weak answer.

   The agent always has an answer. If no provider is usable — no key, no consent,
   no budget, provider down — the deterministic analysis is returned with a
   reason attached. That reason is shown to the reader; a silent downgrade would
   make heuristic output look like a model's considered judgement.
   ========================================================================== */

const { classificationMessages } = require('../prompts');
const { normalizeClassification } = require('../validate');
const { ERROR, PROMPT_VERSION } = require('../contracts');

function createClassificationAgent({ gateway, getSettings, logger = () => {} } = {}) {
  async function run({ doc, local, signal = null, tier = 'fast' } = {}) {
    const settings = getSettings();
    const fallback = local && local.classification ? {
      ...local.classification,
      provider: 'local',
      model: 'heuristic',
      promptVersion: PROMPT_VERSION,
      fallbackReason: null
    } : null;

    let result;
    try {
      result = await gateway.chat({
        task: 'classification',
        tier,
        messages: classificationMessages(doc),
        signal,
        contentHash: doc.hash,
        json: true,
        maxTokens: 1600,
        cacheOptions: { schema: 'classification-v1', maxTextChars: settings.maxTextChars }
      });
    } catch (err) {
      if (err && err.code === ERROR.CANCELLED) throw err;
      logger(`classification fell back to local analysis: ${err && err.message}`);
      if (!fallback) throw err;
      return { ...fallback, fallbackReason: err && err.message ? err.message : String(err) };
    }

    const normalized = normalizeClassification(result.json, doc);
    return {
      ...normalized,
      provider: result.providerId,
      model: result.model,
      promptVersion: PROMPT_VERSION,
      cached: result.cached,
      latencyMs: result.latencyMs,
      costUsd: result.costUsd,
      fallbackReason: null
    };
  }

  return { run };
}

module.exports = { createClassificationAgent };
