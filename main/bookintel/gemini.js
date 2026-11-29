'use strict';

const { AI_ERROR } = require('../ai/contracts');
const { DEFAULT_SETTINGS, SETTINGS_KEY, loadSettings } = require('../ai/config');
const { createCredentialStore } = require('../ai/credentials');
const {
  createGeminiProvider,
  redact,
  DEFAULT_BASE,
  DEFAULT_MODEL
} = require('../ai/providers/gemini');

const MAX_SAMPLE_CHARS = 24000;
const MAX_PASSAGES = 12;
const MAX_PASSAGE_CHARS = 2500;

function trimText(value, maxChars = MAX_SAMPLE_CHARS) {
  const text = String(value == null ? '' : value).trim();
  if (!text) return '';
  return text.length > maxChars ? `${text.slice(0, maxChars)}\n...[truncated]` : text;
}

function formatBookSummary(book) {
  if (typeof book === 'string') return { title: book };
  if (!book || typeof book !== 'object') return { title: 'Untitled Book' };
  const authors = Array.isArray(book.authors)
    ? book.authors.filter(Boolean).join(', ')
    : (book.author || book.authors || '');
  return {
    id: book.id ?? book.bookId ?? null,
    title: book.title || book.name || 'Untitled Book',
    author: authors || undefined,
    year: book.year || book.publishedYear || undefined,
    subject: book.subject || book.category || undefined,
    docType: book.docType || book.doc_type || undefined,
    pageCount: book.pageCount || book.page_count || book.pages || undefined,
    summary: book.summary || undefined,
    themes: Array.isArray(book.themes) ? book.themes : undefined
  };
}

/** Extract a JSON object or array from raw LLM text, handling markdown fences
 *  and minor surrounding prose. */
function extractJson(text) {
  const raw = String(text == null ? '' : text).trim();
  if (!raw) return null;

  const tryParse = (candidate) => {
    if (!candidate) return null;
    try {
      return JSON.parse(candidate);
    } catch (_) {
      // Recover from trailing commas before } or ].
      try {
        const cleaned = candidate.replace(/,\s*([}\]])/g, '$1');
        return JSON.parse(cleaned);
      } catch (_2) {
        return null;
      }
    }
  };

  const direct = tryParse(raw);
  if (direct !== null) return direct;

  const fencedMatch = raw.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fencedMatch) {
    const parsed = tryParse(fencedMatch[1].trim());
    if (parsed !== null) return parsed;
  }

  // Find the earliest balanced {...} or [...] block.
  const objIdx = raw.indexOf('{');
  const arrIdx = raw.indexOf('[');
  let start = -1;
  let openCh = '';
  let closeCh = '';
  if (objIdx >= 0 && (arrIdx < 0 || objIdx < arrIdx)) {
    start = objIdx;
    openCh = '{';
    closeCh = '}';
  } else if (arrIdx >= 0) {
    start = arrIdx;
    openCh = '[';
    closeCh = ']';
  }

  if (start >= 0) {
    let depth = 0;
    let inString = false;
    let escaped = false;
    for (let i = start; i < raw.length; i++) {
      const ch = raw[i];
      if (inString) {
        if (escaped) escaped = false;
        else if (ch === '\\') escaped = true;
        else if (ch === '"') inString = false;
        continue;
      }
      if (ch === '"') {
        inString = true;
      } else if (ch === openCh) {
        depth++;
      } else if (ch === closeCh) {
        depth--;
        if (depth === 0) {
          const parsed = tryParse(raw.slice(start, i + 1));
          if (parsed !== null) return parsed;
          break;
        }
      }
    }
  }

  return null;
}

function readAiSettings({ aiService = null, store = null, db = null } = {}) {
  try {
    if (aiService && typeof aiService.getSettings === 'function') {
      return aiService.getSettings();
    }
    if (store && typeof store.getState === 'function') {
      return loadSettings(store);
    }
    const sqlite = db || (store && store.db) || null;
    if (sqlite && typeof sqlite.prepare === 'function') {
      const row = sqlite.prepare('SELECT value FROM library_state WHERE key = ?').get(SETTINGS_KEY);
      if (row && row.value) {
        return loadSettings({ getState: () => row.value });
      }
    }
  } catch (_) {
    // Fall back to defaults if settings table is not initialized yet.
  }
  return DEFAULT_SETTINGS;
}

function createBookIntelGemini({
  db = null,
  store = null,
  aiService = null,
  credentials = null,
  fetchImpl = globalThis.fetch,
  logger = () => {},
  env = process.env
} = {}) {
  let state = { db, store, aiService, credentials, fetchImpl, logger, env };

  function configure(next = {}) {
    state = { ...state, ...next };
  }

  function getCredentialStore() {
    if (state.credentials) return state.credentials;
    state.credentials = createCredentialStore({
      log: (msg) => state.logger(`bookintel gemini credentials: ${msg}`)
    });
    return state.credentials;
  }

  async function resolveConfig() {
    const settings = readAiSettings({
      aiService: state.aiService,
      store: state.store,
      db: state.db
    });
    const geminiCfg = (settings && settings.providers && settings.providers.gemini)
      || DEFAULT_SETTINGS.providers.gemini;

    const model = String(
      (geminiCfg && geminiCfg.model)
      || (state.env && state.env.GEMINI_MODEL)
      || DEFAULT_MODEL
    ).trim() || DEFAULT_MODEL;

    const baseUrl = String((geminiCfg && geminiCfg.baseUrl) || DEFAULT_BASE).trim() || DEFAULT_BASE;
    const enabled = geminiCfg ? geminiCfg.enabled !== false : true;

    let apiKey = null;
    let source = 'none';

    try {
      const credStore = getCredentialStore();
      const storedKey = await credStore.get('gemini');
      if (storedKey) {
        apiKey = storedKey;
        try {
          const info = await credStore.describe('gemini');
          source = info && info.backend === 'memory' ? 'memory' : 'keychain';
        } catch (_) {
          source = 'keychain';
        }
      }
    } catch (_) {
      // Ignore keychain lookup errors and try env fallback.
    }

    if (!apiKey && state.env) {
      const envKey = String(state.env.GEMINI_API_KEY || state.env.GOOGLE_API_KEY || '').trim();
      if (envKey) {
        apiKey = envKey;
        source = 'env';
      }
    }

    return {
      configured: Boolean(apiKey),
      apiKey,
      model,
      baseUrl,
      source,
      enabled
    };
  }

  async function getGeminiStatus() {
    const cfg = await resolveConfig();
    return {
      configured: cfg.configured,
      model: cfg.model,
      source: cfg.source,
      enabled: cfg.enabled,
      baseUrl: cfg.baseUrl
    };
  }

  async function generateText({
    prompt,
    system = '',
    temperature = 0.2,
    maxTokens = 1400,
    model = null,
    signal = null,
    timeoutMs = 120000
  } = {}) {
    const userPrompt = String(prompt == null ? '' : prompt).trim();
    if (!userPrompt) {
      return {
        ok: false,
        error: 'Prompt is empty.',
        needsKey: false,
        code: 'INVALID_INPUT'
      };
    }

    const cfg = await resolveConfig();
    if (!cfg.apiKey) {
      return {
        ok: false,
        error: 'Gemini API key is not configured. Add your key in Settings → Flipbook AI or set GEMINI_API_KEY.',
        needsKey: true,
        code: AI_ERROR.NO_CREDENTIAL
      };
    }

    const targetModel = String(model || cfg.model || DEFAULT_MODEL).trim() || DEFAULT_MODEL;
    const provider = createGeminiProvider({
      id: 'gemini',
      label: 'Google Gemini',
      baseUrl: cfg.baseUrl,
      model: targetModel,
      apiKey: cfg.apiKey,
      fetchImpl: state.fetchImpl,
      timeoutMs,
      temperature,
      maxTokens
    });

    const messages = [];
    if (system && String(system).trim()) {
      messages.push({ role: 'system', content: String(system).trim() });
    }
    messages.push({ role: 'user', content: userPrompt });

    try {
      const res = await provider.chat({
        messages,
        signal,
        modelOverride: targetModel,
        temperatureOverride: temperature,
        maxTokensOverride: maxTokens
      });
      return {
        ok: true,
        text: res.text || '',
        model: res.model || targetModel,
        usage: res.usage || null
      };
    } catch (err) {
      const message = redact(err && err.message ? err.message : 'Gemini request failed.', [cfg.apiKey]);
      const code = (err && err.code) || AI_ERROR.PROVIDER_HTTP;
      const needsKey = code === AI_ERROR.NO_CREDENTIAL || (err && (err.status === 401 || err.status === 403));
      return {
        ok: false,
        error: message,
        needsKey,
        code
      };
    }
  }

  async function generateJSON({
    prompt,
    system = '',
    schemaHint = '',
    temperature = 0.15,
    maxTokens = 1800,
    model = null,
    signal = null,
    timeoutMs = 120000
  } = {}) {
    const jsonRules = [
      'Return ONLY valid JSON with no markdown prose before or after.',
      schemaHint ? `Expected JSON shape:\n${String(schemaHint).trim()}` : ''
    ].filter(Boolean).join('\n\n');

    const fullSystem = [String(system || '').trim(), jsonRules].filter(Boolean).join('\n\n');
    const res = await generateText({
      prompt,
      system: fullSystem,
      temperature,
      maxTokens,
      model,
      signal,
      timeoutMs
    });
    if (!res.ok) return res;

    const data = extractJson(res.text);
    if (data === null) {
      return {
        ok: false,
        error: 'Gemini returned a response that could not be parsed as JSON.',
        needsKey: false,
        code: AI_ERROR.BAD_RESPONSE,
        rawText: res.text
      };
    }

    return {
      ok: true,
      data,
      text: res.text,
      model: res.model,
      usage: res.usage
    };
  }

  async function profileBook(book, textSample = '') {
    const meta = formatBookSummary(book);
    const sample = trimText(textSample, MAX_SAMPLE_CHARS);
    const prompt = [
      `Book metadata:\n${JSON.stringify(meta, null, 2)}`,
      sample ? `Text sample:\n${sample}` : 'No text sample provided; infer carefully from metadata only and note uncertainty.'
    ].join('\n\n');

    const res = await generateJSON({
      system: 'You are FlipBook Book Intelligence. Analyze the book and produce a concise, accurate structured profile.',
      schemaHint: `{
  "summary": "2-4 sentence executive summary",
  "themes": ["theme 1", "theme 2"],
  "difficulty": "beginner | intermediate | advanced | reference",
  "targetAudience": "who benefits most from this book",
  "takeaways": ["key takeaway 1", "key takeaway 2"],
  "keyConcepts": ["concept 1", "concept 2"],
  "docType": "textbook | paper | monograph | fiction | manual | essay | reference"
}`,
      prompt,
      temperature: 0.2,
      maxTokens: 1600
    });

    if (!res.ok) return res;
    return {
      ok: true,
      profile: res.data,
      model: res.model,
      usage: res.usage
    };
  }

  async function askBook(book, question, passages = []) {
    const q = String(question == null ? '' : question).trim();
    if (!q) {
      return { ok: false, error: 'Question is required.', needsKey: false, code: 'INVALID_INPUT' };
    }
    const meta = formatBookSummary(book);
    const list = (Array.isArray(passages) ? passages : []).slice(0, MAX_PASSAGES).map((p, idx) => {
      if (typeof p === 'string') return `[P${idx + 1}] ${trimText(p, MAX_PASSAGE_CHARS)}`;
      const loc = [
        p.page != null ? `p.${p.page}` : '',
        p.section || p.chapter || ''
      ].filter(Boolean).join(', ');
      const header = loc ? `[P${idx + 1} | ${loc}]` : `[P${idx + 1}]`;
      return `${header} ${trimText(p.text || p.excerpt || p.content || '', MAX_PASSAGE_CHARS)}`;
    });

    const prompt = [
      `Book: ${meta.title}${meta.author ? ` by ${meta.author}` : ''}`,
      list.length ? `Relevant passages:\n${list.join('\n\n')}` : 'No passages were provided; answer carefully and state if book text is needed.',
      `Question: ${q}`
    ].join('\n\n');

    const res = await generateJSON({
      system: 'You are FlipBook Book Intelligence. Answer the reader\'s question grounded in the provided passages. Cite passage tags like [P1] when referencing them.',
      schemaHint: `{
  "answer": "clear, well-structured answer",
  "citations": [{"ref": "P1", "page": 12, "note": "what this passage supports"}],
  "followUpQuestions": ["suggested follow-up 1", "suggested follow-up 2"]
}`,
      prompt,
      temperature: 0.2,
      maxTokens: 1800
    });

    if (!res.ok) return res;
    return {
      ok: true,
      answer: res.data.answer || '',
      citations: Array.isArray(res.data.citations) ? res.data.citations : [],
      followUpQuestions: Array.isArray(res.data.followUpQuestions) ? res.data.followUpQuestions : [],
      model: res.model,
      usage: res.usage
    };
  }

  async function explainPassage(passage, bookTitle = '', mode = 'clear') {
    const text = typeof passage === 'string'
      ? trimText(passage, 8000)
      : trimText(passage && (passage.text || passage.excerpt || passage.content || ''), 8000);
    if (!text) {
      return { ok: false, error: 'Passage text is required.', needsKey: false, code: 'INVALID_INPUT' };
    }
    const modeName = String(mode || 'clear').trim() || 'clear';
    const prompt = [
      bookTitle ? `Book: ${bookTitle}` : '',
      `Explanation mode: ${modeName}`,
      `Passage:\n${text}`
    ].filter(Boolean).join('\n\n');

    const res = await generateJSON({
      system: `You are FlipBook Book Intelligence. Explain the given passage in "${modeName}" mode (e.g., simple = accessible plain language, deep = rigorous analysis, technical = formal/domain precision, summary = concise distillation, critique = assumptions & limitations).`,
      schemaHint: `{
  "explanation": "explanation tailored to the requested mode",
  "keyTerms": [{"term": "term", "meaning": "concise definition"}],
  "takeaways": ["main point 1", "main point 2"]
}`,
      prompt,
      temperature: 0.25,
      maxTokens: 1500
    });

    if (!res.ok) return res;
    return {
      ok: true,
      explanation: res.data.explanation || '',
      keyTerms: Array.isArray(res.data.keyTerms) ? res.data.keyTerms : [],
      takeaways: Array.isArray(res.data.takeaways) ? res.data.takeaways : [],
      mode: modeName,
      model: res.model,
      usage: res.usage
    };
  }

  async function synthesizeBooks(books = [], topic = '') {
    const list = (Array.isArray(books) ? books : []).slice(0, 12).map(formatBookSummary);
    if (!list.length) {
      return { ok: false, error: 'At least one book is required for synthesis.', needsKey: false, code: 'INVALID_INPUT' };
    }
    const prompt = [
      topic ? `Focus topic: ${String(topic).trim()}` : 'Focus topic: Overall synthesis, shared themes, and intellectual connections.',
      `Books:\n${JSON.stringify(list, null, 2)}`
    ].join('\n\n');

    const res = await generateJSON({
      system: 'You are FlipBook Book Intelligence. Synthesize insights across multiple books, identifying shared themes, tensions/contrasts, conceptual bridges, and a recommended reading order.',
      schemaHint: `{
  "synthesis": "cohesive cross-book synthesis",
  "commonThemes": ["theme 1", "theme 2"],
  "contrasts": ["where the books diverge or complement each other"],
  "connections": [{"from": "Book A", "to": "Book B", "relationship": "how they connect"}],
  "readingOrder": [{"title": "Book title", "reason": "why read at this position"}]
}`,
      prompt,
      temperature: 0.25,
      maxTokens: 2000
    });

    if (!res.ok) return res;
    return {
      ok: true,
      synthesis: res.data.synthesis || '',
      commonThemes: Array.isArray(res.data.commonThemes) ? res.data.commonThemes : [],
      contrasts: Array.isArray(res.data.contrasts) ? res.data.contrasts : [],
      connections: Array.isArray(res.data.connections) ? res.data.connections : [],
      readingOrder: Array.isArray(res.data.readingOrder) ? res.data.readingOrder : [],
      model: res.model,
      usage: res.usage
    };
  }

  async function generateStudyCards(book, textSample = '') {
    const meta = formatBookSummary(book);
    const sample = trimText(textSample, MAX_SAMPLE_CHARS);
    const prompt = [
      `Book metadata:\n${JSON.stringify(meta, null, 2)}`,
      sample ? `Text sample:\n${sample}` : 'No text sample provided; generate foundational conceptual cards from the book metadata.'
    ].join('\n\n');

    const res = await generateJSON({
      system: 'You are FlipBook Book Intelligence. Create high-yield active-recall study flashcards from the book.',
      schemaHint: `{
  "cards": [
    {
      "front": "clear question or prompt",
      "back": "concise, accurate answer",
      "topic": "concept or chapter topic",
      "difficulty": "easy | medium | hard"
    }
  ]
}`,
      prompt,
      temperature: 0.25,
      maxTokens: 2000
    });

    if (!res.ok) return res;
    return {
      ok: true,
      cards: Array.isArray(res.data.cards) ? res.data.cards : (Array.isArray(res.data) ? res.data : []),
      model: res.model,
      usage: res.usage
    };
  }

  async function explainEquationOrFigure(item, bookTitle = '') {
    const payload = typeof item === 'string'
      ? { content: item }
      : (item && typeof item === 'object' ? item : {});
    const itemType = payload.type || (payload.latex ? 'equation' : 'figure');
    const prompt = [
      bookTitle ? `Book: ${bookTitle}` : '',
      `Item type: ${itemType}`,
      `Item details:\n${JSON.stringify(payload, null, 2)}`
    ].filter(Boolean).join('\n\n');

    const res = await generateJSON({
      system: 'You are FlipBook Book Intelligence. Explain the equation or figure clearly: what it means intuitively, what each symbol or visual element represents, and why it matters in context.',
      schemaHint: `{
  "explanation": "clear explanation of the equation or figure",
  "intuition": "intuitive takeaway in plain language",
  "elements": [{"symbolOrPart": "name/symbol", "meaning": "what it represents"}],
  "significance": "why this matters in the book/domain"
}`,
      prompt,
      temperature: 0.2,
      maxTokens: 1500
    });

    if (!res.ok) return res;
    return {
      ok: true,
      explanation: res.data.explanation || '',
      intuition: res.data.intuition || '',
      elements: Array.isArray(res.data.elements) ? res.data.elements : [],
      significance: res.data.significance || '',
      model: res.model,
      usage: res.usage
    };
  }

  return {
    configure,
    getGeminiStatus,
    generateText,
    generateJSON,
    profileBook,
    askBook,
    explainPassage,
    synthesizeBooks,
    generateStudyCards,
    explainEquationOrFigure
  };
}

const defaultInstance = createBookIntelGemini();

module.exports = {
  createBookIntelGemini,
  extractJson,
  configure: (opts) => defaultInstance.configure(opts),
  getGeminiStatus: () => defaultInstance.getGeminiStatus(),
  generateText: (opts) => defaultInstance.generateText(opts),
  generateJSON: (opts) => defaultInstance.generateJSON(opts),
  profileBook: (book, textSample) => defaultInstance.profileBook(book, textSample),
  askBook: (book, question, passages) => defaultInstance.askBook(book, question, passages),
  explainPassage: (passage, bookTitle, mode) => defaultInstance.explainPassage(passage, bookTitle, mode),
  synthesizeBooks: (books, topic) => defaultInstance.synthesizeBooks(books, topic),
  generateStudyCards: (book, textSample) => defaultInstance.generateStudyCards(book, textSample),
  explainEquationOrFigure: (item, bookTitle) => defaultInstance.explainEquationOrFigure(item, bookTitle)
};
