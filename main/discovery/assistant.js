/* ============================================================================
   The hub's assistant: a cloud model with the search page in front of it.

   This is deliberately *not* the reader's document assistant. That one answers
   questions about an indexed PDF and refuses to speak without quoted evidence.
   This one answers questions about a search: "what am I looking at", "which of
   these is worth reading first", "what should I search next", "compare these two
   abstracts". Its evidence is the result cards on screen, passed in by the
   renderer, so the answer is grounded in what the reader can see.

   Rules that keep it honest:

     - with no provider configured the module answers with a descriptor instead
       of throwing, because a hub that breaks into an error dialog the first time
       it is opened is worse than one that says "add a key in Settings";
     - the context is bounded (item count, characters per abstract) so a 200-row
       page cannot turn into a 300k-token request;
     - the model is told to cite results by their `[n]` marker and to say when the
       result list does not contain the answer;
     - streaming deltas are passed through, so the pane fills as it types.
   ========================================================================== */

const { AI_LIMITS, MODES } = require('./constants');

function clip(text, max) {
  const value = String(text == null ? '' : text).replace(/\s+/g, ' ').trim();
  return value.length > max ? `${value.slice(0, max - 1)}…` : value;
}

function digestItem(item, index) {
  const lines = [`[${index}] ${clip(item.title, 220) || 'Untitled'}`];
  if (item.authors && item.authors.length) lines.push(`Authors: ${clip(item.authors.slice(0, 6).join(', '), 200)}`);
  if (item.year) lines.push(`Year: ${item.year}`);
  if (item.source) lines.push(`Source: ${item.source === 'annas' ? "Anna's Archive" : 'arXiv'}`);
  if (item.extension) lines.push(`Format: ${item.extension}`);
  if (item.categories && item.categories.length) lines.push(`Categories: ${item.categories.slice(0, 4).join(', ')}`);
  if (item.abstract) lines.push(`Summary: ${clip(item.abstract, 700)}`);
  return lines.join('\n');
}

function buildContext(context = {}) {
  const items = Array.isArray(context.items) ? context.items.slice(0, AI_LIMITS.maxContextItems) : [];
  const parts = [];
  if (context.query) parts.push(`The reader searched for: "${clip(context.query, 200)}"`);
  if (context.pane) parts.push(`They are looking at the ${context.pane} pane.`);
  if (items.length) {
    parts.push(`Results on screen:\n\n${items.map((item, i) => digestItem(item, i + 1)).join('\n\n')}`);
  }
  if (context.page && context.page.text) {
    parts.push(`The page open in the browser is ${clip(context.page.title || context.page.url, 200)}:\n${clip(context.page.text, 4000)}`);
  } else if (context.page && context.page.url) {
    parts.push(`The page open in the browser is ${clip(context.page.url, 300)}.`);
  }
  let joined = parts.join('\n\n');
  if (joined.length > AI_LIMITS.maxContextChars) joined = `${joined.slice(0, AI_LIMITS.maxContextChars)}…`;
  return joined;
}

const PROFILES = {
  summarise: {
    label: 'Summarise these results',
    instruction: 'Say what this result set is about in two or three sentences, then name the three most substantial items by their [n] marker and one sentence each on why. If the results are thin or off-topic, say so plainly.'
  },
  queries: {
    label: 'Suggest better searches',
    instruction: 'Propose four search queries that would find what the reader is actually after, one line each, ordered from narrowest to broadest. Use arXiv and library vocabulary, not marketing language. Do not explain each one at length.'
  },
  explain: {
    label: 'Explain the selected item',
    instruction: 'Explain the selected item to someone who is new to the field: what problem it addresses, what it does, and what it assumes. Use the abstract only; if the abstract does not say something, say that it is not stated rather than guessing.'
  },
  compare: {
    label: 'Compare the selected items',
    instruction: 'Compare the selected items directly: what they share, where they disagree or cover different ground, and which to read first. Name items by their [n] marker. One short paragraph plus a three-line verdict.'
  }
};

const SYSTEM = [
  'You are the research assistant inside Flipbook, a reading app.',
  'You are given a search result list and sometimes the text of a web page the reader has open.',
  'Ground every claim in that material. Cite results as [n]. Never invent a title, author, year, DOI or finding that is not in the material.',
  'If the material does not answer the question, say so in one sentence and name what would be needed.',
  'Answer in prose or a short list. No preamble, no restating the question, no closing offer of further help.',
  'Keep it under 300 words unless the reader asked for depth.'
].join(' ');

function createAssistant({ providers = null, log = () => {}, broadcast = () => {}, fetchModels = true } = {}) {
  const inflight = new Map();

  async function status() {
    if (!providers || typeof providers.resolve !== 'function') {
      return { configured: false, provider: null, model: null, hint: 'The assistant is not available in this build.', modes: MODES.map((id) => ({ id, label: PROFILES[id].label })) };
    }
    try {
      const provider = await providers.resolve();
      return {
        configured: true,
        provider: provider.id || null,
        label: provider.label || null,
        model: provider.model || null,
        local: provider.local === true,
        privacyNote: provider.privacyNote || null,
        modes: MODES.map((id) => ({ id, label: PROFILES[id].label }))
      };
    } catch (err) {
      return {
        configured: false,
        provider: null,
        model: null,
        hint: (err && err.message) || 'No AI provider is configured. Add one in Settings → Flipbook AI.',
        code: err && err.code ? err.code : null,
        modes: MODES.map((id) => ({ id, label: PROFILES[id].label }))
      };
    }
  }

  async function ask({ question = '', mode = 'summarise', context = {}, conversation = [], onDelta = null, signal = null } = {}) {
    const text = String(question == null ? '' : question).trim().slice(0, AI_LIMITS.maxQuestionChars);
    const profile = PROFILES[mode] ? mode : 'summarise';
    if (!text && profile !== 'summarise' && profile !== 'queries') {
      return { ok: false, error: 'Ask a question first.' };
    }
    if (!providers || typeof providers.resolve !== 'function') {
      return { ok: false, error: 'The assistant is not available in this build.', code: 'not-configured' };
    }

    let provider;
    try {
      provider = await providers.resolve();
    } catch (err) {
      return {
        ok: false,
        code: (err && err.code) || 'not-configured',
        error: (err && err.message) || 'No AI provider is configured.'
      };
    }

    const contextText = buildContext(context);
    const user = [
      contextText || 'No result list was supplied.',
      '',
      `Task: ${PROFILES[profile].instruction}`,
      text ? `Reader's question: ${text}` : ''
    ].filter(Boolean).join('\n');

    const history = Array.isArray(conversation)
      ? conversation
          .filter((turn) => turn && typeof turn.content === 'string' && (turn.role === 'user' || turn.role === 'assistant'))
          .slice(-6)
          .map((turn) => ({ role: turn.role, content: clip(turn.content, 2000) }))
      : [];

    const messages = [
      { role: 'system', content: SYSTEM },
      ...history,
      { role: 'user', content: user }
    ];

    const id = `ask-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    const controller = new AbortController();
    inflight.set(id, controller);
    broadcast('discovery:assistant', { phase: 'start', id, mode: profile });

    let answer = '';
    try {
      const result = await provider.chat({
        messages,
        signal: signal || controller.signal,
        maxTokensOverride: AI_LIMITS.maxAnswerTokens,
        temperatureOverride: AI_LIMITS.temperature,
        onDelta: (piece) => {
          answer += piece;
          if (onDelta) onDelta(piece);
          broadcast('discovery:assistant', { phase: 'delta', id, piece });
        }
      });
      const final = (result && result.text) || answer;
      broadcast('discovery:assistant', { phase: 'done', id, chars: final.length });
      return {
        ok: true,
        id,
        answer: final,
        mode: profile,
        model: (result && result.model) || provider.model || null,
        provider: provider.id || null,
        usage: (result && result.usage) || null
      };
    } catch (err) {
      const message = (err && err.message) || 'The assistant could not answer.';
      log(`[discovery] assistant failed: ${message}`);
      broadcast('discovery:assistant', { phase: 'error', id, error: message });
      return { ok: false, error: message, code: (err && err.code) || 'provider-error' };
    } finally {
      inflight.delete(id);
    }
  }

  function cancel(id) {
    const controller = inflight.get(id);
    if (!controller) return false;
    controller.abort();
    return true;
  }

  return { status, ask, cancel, _internals: { buildContext, PROFILES, SYSTEM, clip } };
}

module.exports = { createAssistant, buildContext, PROFILES };
