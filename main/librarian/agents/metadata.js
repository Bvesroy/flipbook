/* ============================================================================
   Research Librarian: the metadata agent.

   Extracts bibliographic fields from the text the library already has and
   compares them with what the row already says. The output is a *diff*, not a
   replacement: only fields that would actually change become a proposal, and
   nothing is written to `books` until a person accepts it.

   A DOI or an arXiv id is validated with the library's own normalisers before it
   is allowed to leave this module. A hallucinated identifier is worse than a
   missing one: it silently joins two unrelated papers in every dedupe and
   citation path downstream.
   ========================================================================== */

const { metadataMessages } = require('../prompts');
const { normalizeMetadata } = require('../validate');
const { ERROR, PROMPT_VERSION } = require('../contracts');

function currentFields(doc) {
  const meta = doc.metadata || {};
  return {
    title: meta.title,
    author: meta.author,
    authors: meta.authors || [],
    year: meta.year,
    venue: meta.venue,
    doi: meta.doi,
    arxivId: meta.arxivId,
    publisher: meta.publisher,
    abstract: meta.abstract
  };
}

function createMetadataAgent({ gateway, getSettings, logger = () => {} } = {}) {
  async function run({ doc, local, signal = null, tier = 'fast' } = {}) {
    const current = currentFields(doc);
    const fallback = local && local.metadata
      ? {
        ...local.metadata,
        provider: 'local',
        model: 'heuristic',
        promptVersion: PROMPT_VERSION,
        fallbackReason: null
      }
      : null;

    let result;
    try {
      result = await gateway.chat({
        task: 'metadata',
        tier,
        messages: metadataMessages(doc),
        signal,
        contentHash: doc.hash,
        json: true,
        maxTokens: 1400,
        cacheOptions: { schema: 'metadata-v1' }
      });
    } catch (err) {
      if (err && err.code === ERROR.CANCELLED) throw err;
      logger(`metadata fell back to local extraction: ${err && err.message}`);
      if (!fallback) throw err;
      return { ...fallback, fallbackReason: err && err.message ? err.message : String(err) };
    }

    const normalized = normalizeMetadata(result.json, doc, current);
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

module.exports = { createMetadataAgent, currentFields };
