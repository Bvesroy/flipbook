/* ============================================================================
   Flipbook AI: the contracts every other module in main/ai/ agrees on.

   Nothing here touches the network, the disk, Electron or a renderer. It is the
   single place where the shape of a provider, a page, a chunk, a piece of
   evidence and a citation is written down, so the extractor, the indexer, the
   retrieval engine, the conversation manager and the IPC layer cannot drift
   apart into four private dialects.

   The important invariant of the whole feature lives in this file:

     an evidence item is the *only* thing allowed to become a highlight, and it
     always carries (page, normalized rects) taken from the PDF's own text
     geometry. A model can cite S-numbers. It cannot invent geometry, because it
     never sees geometry — it only ever sees S-numbers we created.
   ========================================================================== */

/** Bumped whenever the on-disk index layout changes; a mismatch rebuilds.
 *  4: the term stemmer gained derivational rules (approximation ->
 *  approximate), so indexes built with version 3 hold terms the current query
 *  side can no longer produce and must be rebuilt rather than half-match. */
const INDEX_VERSION = 4;

/** Extraction, chunking and retrieval limits. Deliberately explicit. */
const LIMITS = Object.freeze({
  // Chunking. ~900 characters is roughly a long paragraph: large enough to hold
  // a full argument, small enough that four of them fit comfortably in a prompt.
  chunkTargetChars: 900,
  chunkMaxChars: 1400,
  chunkMinChars: 140,
  chunkOverlapChars: 120,
  // Retrieval.
  defaultTopK: 6,
  maxTopK: 12,
  maxChunksPerPage: 2,
  // Prompt budget. 4 characters per token is the safe direction to be wrong in:
  // we under-fill the context window rather than overflow it.
  charsPerToken: 4,
  defaultContextChars: 12000,
  maxContextChars: 32000,
  maxQuoteChars: 700,
  // Generation.
  maxAnswerTokens: 1400,
  // Indexing.
  extractBatchPages: 24,
  embedBatchSize: 16,
  // Conversation.
  maxTurnsRetained: 24,
  historyTurnsInPrompt: 6
});

/** Provider kinds. `openai` is the OpenAI-compatible family, which includes
 *  LM Studio, vLLM, llama.cpp's server, OpenRouter, Groq and anything else that
 *  speaks the same chat-completions dialect. */
const PROVIDER_KINDS = Object.freeze(['openai', 'ollama', 'opencode']);

/** Which provider kinds can produce embeddings. OpenCode is an agent CLI with
 *  no embedding endpoint; asking it for vectors would be inventing an API. */
const EMBEDDING_KINDS = Object.freeze(['openai', 'ollama']);

/**
 * Error codes the renderer is allowed to branch on.
 *
 * `insufficient_evidence` is not a failure: it is the honest answer to a
 * question the document does not answer.
 */
const AI_ERROR = Object.freeze({
  NOT_CONFIGURED: 'not_configured',
  NO_CREDENTIAL: 'no_credential',
  PROVIDER_UNREACHABLE: 'provider_unreachable',
  PROVIDER_TIMEOUT: 'provider_timeout',
  PROVIDER_HTTP: 'provider_http',
  PROVIDER_RATE_LIMIT: 'provider_rate_limit',
  BAD_RESPONSE: 'bad_response',
  ABORTED: 'aborted',
  NOT_INDEXED: 'not_indexed',
  INDEX_FAILED: 'index_failed',
  DOCUMENT_UNAVAILABLE: 'document_unavailable',
  CONVERSATION_MISMATCH: 'conversation_mismatch',
  EMPTY_QUESTION: 'empty_question',
  INSUFFICIENT_EVIDENCE: 'insufficient_evidence'
});

/** The sentence the UI shows when the document cannot answer, verbatim, as
 *  specified. Used both as a prompt instruction and as a server-side fallback. */
const INSUFFICIENT_EVIDENCE_SENTENCE =
  "I couldn't find sufficient evidence for this answer in the current document.";

/** Reading contexts the assistant understands. */
const CONTEXT_MODES = Object.freeze(['document', 'page', 'selection', 'section', 'followup']);

/**
 * A provider descriptor, as returned by GET-style settings IPC. Never contains
 * an API key: `configured` and `hint` are the only things a caller learns about
 * a stored credential.
 *
 * @typedef {Object} ProviderDescriptor
 * @property {string} id             stable id ('ollama', 'openai', 'opencode', 'custom')
 * @property {string} kind           one of PROVIDER_KINDS
 * @property {string} label
 * @property {string} baseUrl
 * @property {string} model
 * @property {string} embedModel
 * @property {boolean} local         true when the endpoint is on this machine
 * @property {boolean} needsKey
 * @property {boolean} enabled
 * @property {boolean} configured    a credential is stored (or none is needed)
 * @property {string|null} hint      masked hint, never the key
 * @property {boolean} canEmbed
 * @property {boolean} canStream
 * @property {string} transport      'http' | 'cli'
 * @property {Object} consent        { approved: boolean, approvedAt: string|null }
 */

/**
 * A page, as the extractor produces it and the renderer consumes it.
 *
 * `text` is the page's reading-order text. `items` and `lines` are compact
 * tuples rather than objects because a 900-page book has tens of thousands of
 * them and the index is JSON on disk:
 *
 *   item  = [start, end, x, y, w, h, dir]
 *   line  = [start, end, x, y, w, h, column, dir, fontSize]
 *
 * Every rect is normalized to the page's *displayed* box (0..1, origin top-left,
 * rotation already applied), which is what makes zoom, page size and rotation
 * drop out of the highlight maths entirely.
 *
 * @typedef {Object} PageGeometry
 * @property {number} n       1-based page number
 * @property {number} w       displayed width in PDF units
 * @property {number} h       displayed height in PDF units
 * @property {number} rot     page rotation in degrees
 * @property {string} text
 * @property {Array<Array<number|string>>} items
 * @property {Array<Array<number|string>>} lines
 * @property {boolean} ocr    true when the text came from OCR, not the PDF
 */

/**
 * @typedef {Object} Chunk
 * @property {string} id
 * @property {number} pageStart
 * @property {number} pageEnd
 * @property {number} offsetStart  character offset into pageStart's text
 * @property {number} offsetEnd
 * @property {string} text
 * @property {string} section      nearest detected heading above this chunk
 * @property {number} index        ordinal in the document
 * @property {number[]} [vec]      embedding, if one was produced
 */

/**
 * An evidence item. `quote` is sliced from the page text, never retyped by a
 * model. `rects` came from the PDF's text items, so a highlight drawn from it
 * lands on the glyphs that produced the quote.
 *
 * @typedef {Object} EvidenceSource
 * @property {string} id        'S1' … 'S9'
 * @property {number} page
 * @property {string} quote
 * @property {number} chunkId
 * @property {number} score
 * @property {Array<{x:number,y:number,w:number,h:number}>} rects
 * @property {boolean} precise  false when geometry could not be established
 */

/**
 * @typedef {Object} Citation
 * @property {string} sourceId
 * @property {number} page
 * @property {string} quote
 * @property {Array<{x:number,y:number,w:number,h:number}>} rects
 * @property {boolean} precise
 */

module.exports = {
  INDEX_VERSION,
  LIMITS,
  PROVIDER_KINDS,
  EMBEDDING_KINDS,
  AI_ERROR,
  INSUFFICIENT_EVIDENCE_SENTENCE,
  CONTEXT_MODES
};
