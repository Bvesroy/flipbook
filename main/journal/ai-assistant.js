/* ============================================================================
   Journal AI Assistant.

   Provides non-destructive AI writing transforms, chapter summarization,
   structured extraction, grounded Q&A with exact citations, hybrid semantic
   search, auto-tagging, duplicate note detection, and mind-map generation.

   Reuses Flipbook's existing AI infrastructure (`aiService`, `providers.resolve`,
   `providers.embedder`, `createSearchEngine`) whenever configured & available,
   and falls back cleanly to a deterministic offline engine when no LLM provider
   or API key is configured (or when `aiService` is null in unit tests).
   ========================================================================== */

'use strict';

const crypto = require('node:crypto');
const { createSearchEngine, tokenize, cosine } = require('../ai/search');
const { fold } = require('../text/search');
const { STOPWORDS } = require('../text/geometry');

const TRANSFORM_ACTIONS = Object.freeze([
  'rewrite',
  'expand',
  'summarize',
  'explain',
  'correct',
  'convert',
  'outline',
  'literature_review'
]);

const ASK_SCOPES = Object.freeze(['page', 'notebook', 'all']);

const FALLBACK_MODEL = 'offline-deterministic';

const CATEGORY_RULES = [
  { category: 'research', terms: ['study', 'experiment', 'hypothesis', 'paper', 'literature', 'methodology', 'findings', 'citation', 'doi'] },
  { category: 'engineering', terms: ['code', 'algorithm', 'function', 'api', 'architecture', 'database', 'system', 'bug', 'test', 'deploy'] },
  { category: 'mathematics', terms: ['theorem', 'proof', 'equation', 'matrix', 'integral', 'derivative', 'probability', 'vector', 'lemma'] },
  { category: 'planning', terms: ['todo', 'goal', 'milestone', 'deadline', 'roadmap', 'schedule', 'sprint', 'task', 'action'] },
  { category: 'meeting', terms: ['meeting', 'agenda', 'attendees', 'notes', 'minutes', 'followup', 'follow-up', 'discussion'] },
  { category: 'personal', terms: ['habit', 'reflection', 'gratitude', 'mood', 'daily', 'journal', 'morning', 'evening'] }
];

// ---------------------------------------------------------------------------
// Text & Extraction Helpers
// ---------------------------------------------------------------------------

function normalizeSpace(text) {
  return String(text == null ? '' : text).replace(/\s+/g, ' ').trim();
}

function makeExcerpt(text, query = '', maxLen = 220) {
  const clean = normalizeSpace(text);
  if (!clean) return '';
  if (clean.length <= maxLen) return clean;
  const needle = normalizeSpace(query).toLowerCase();
  if (needle && needle.length >= 2) {
    const idx = clean.toLowerCase().indexOf(needle);
    if (idx !== -1) {
      const start = Math.max(0, idx - Math.floor(maxLen / 3));
      const end = Math.min(clean.length, start + maxLen);
      const prefix = start > 0 ? '...' : '';
      const suffix = end < clean.length ? '...' : '';
      return `${prefix}${clean.slice(start, end).trim()}${suffix}`;
    }
  }
  return `${clean.slice(0, maxLen - 3).trim()}...`;
}

function splitSentences(text) {
  const raw = String(text == null ? '' : text)
    .replace(/\r\n/g, '\n')
    .split(/(?<=[.!?])\s+|\n+/)
    .map((s) => s.trim())
    .filter(Boolean);
  return raw;
}

function normalizeTag(raw) {
  return String(raw == null ? '' : raw)
    .trim()
    .replace(/^#+/, '')
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 64);
}

function mergeTags(existing = [], additions = [], limit = 50) {
  const seen = new Set();
  const out = [];
  for (const raw of [...(Array.isArray(existing) ? existing : []), ...(Array.isArray(additions) ? additions : [])]) {
    const tag = normalizeTag(raw);
    if (!tag || seen.has(tag)) continue;
    seen.add(tag);
    out.push(tag);
    if (out.length >= limit) break;
  }
  return out;
}

function contentHash(text) {
  return crypto.createHash('sha1').update(String(text || '')).digest('hex').slice(0, 16);
}

function extractPageContent(journal, pageNum) {
  const idx = Math.max(0, Math.min((journal.pages || []).length - 1, Math.round(Number(pageNum) || 1) - 1));
  const pageObj = (journal.pages || [])[idx];
  if (!pageObj) {
    return { page: idx + 1, header: '', blocks: [], fullText: '', pageObj: null };
  }
  const blocks = [];
  const parts = [];
  const header = normalizeSpace(pageObj.decorations && pageObj.decorations.header);
  if (header) parts.push(header);

  for (const blk of Array.isArray(pageObj.text) ? pageObj.text : []) {
    if (!blk || !blk.text) continue;
    const t = String(blk.text).trim();
    if (!t) continue;
    blocks.push({ blockId: blk.id || null, style: blk.style || 'body', text: t });
    parts.push(t);
  }
  for (const note of Array.isArray(pageObj.stickyNotes) ? pageObj.stickyNotes : []) {
    if (note && note.text && String(note.text).trim()) parts.push(String(note.text).trim());
  }
  for (const tbl of Array.isArray(pageObj.tables) ? pageObj.tables : []) {
    if (tbl && Array.isArray(tbl.rows)) {
      for (const row of tbl.rows) {
        if (Array.isArray(row)) {
          const line = row.map((c) => normalizeSpace(c)).filter(Boolean).join(' | ');
          if (line) parts.push(line);
        }
      }
    }
  }
  for (const emb of Array.isArray(pageObj.embeds) ? pageObj.embeds : []) {
    if (!emb) continue;
    const embText = [emb.title, emb.caption, emb.latex].map(normalizeSpace).filter(Boolean).join(' — ');
    if (embText) parts.push(embText);
  }
  for (const task of Array.isArray(pageObj.tasks) ? pageObj.tasks : []) {
    if (task && task.text && String(task.text).trim()) parts.push(String(task.text).trim());
  }
  for (const goal of Array.isArray(pageObj.goals) ? pageObj.goals : []) {
    if (goal && goal.title && String(goal.title).trim()) parts.push(String(goal.title).trim());
  }

  return {
    page: idx + 1,
    header,
    blocks,
    fullText: parts.join('\n'),
    pageObj
  };
}

function extractKeyphrases(text, maxCount = 12) {
  const counts = new Map();
  const display = new Map();
  const rawWords = String(text == null ? '' : text)
    .replace(/\[\[([^\]]+)\]\]/g, (_, inner) => ` ${inner} `)
    .split(/[^a-zA-Z0-9\u00c0-\u024f_-]+/)
    .filter(Boolean);

  for (const raw of rawWords) {
    const low = fold(raw);
    if (low.length < 3 || STOPWORDS.has(low) || /^\d+$/.test(low)) continue;
    counts.set(low, (counts.get(low) || 0) + 1);
    if (!display.has(low)) display.set(low, raw);
  }

  // Also capture [[wikilinks]] with high weight
  const wikiRe = /\[\[([^\]]+)\]\]/g;
  let m;
  while ((m = wikiRe.exec(String(text || ''))) !== null) {
    const phrase = normalizeSpace(m[1]);
    if (!phrase) continue;
    const key = fold(phrase);
    counts.set(key, (counts.get(key) || 0) + 4);
    display.set(key, phrase);
  }

  return [...counts.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, maxCount)
    .map(([key]) => display.get(key));
}

function rankSentences(sentences, maxSentences = 5) {
  if (!sentences.length) return [];
  const tf = new Map();
  const tokenized = sentences.map((s) => tokenize(s));
  for (const terms of tokenized) {
    for (const t of terms) tf.set(t, (tf.get(t) || 0) + 1);
  }
  const scored = sentences.map((sentence, idx) => {
    const terms = tokenized[idx];
    if (!terms.length) return { sentence, idx, score: 0 };
    const sum = terms.reduce((acc, t) => acc + (tf.get(t) || 0), 0);
    const posBoost = idx === 0 ? 1.25 : 1;
    const lenNorm = Math.sqrt(terms.length);
    return { sentence, idx, score: (sum / lenNorm) * posBoost };
  });
  return scored
    .sort((a, b) => b.score - a.score)
    .slice(0, maxSentences)
    .sort((a, b) => a.idx - b.idx)
    .map((item) => item.sentence);
}

function textToBlocks(text) {
  const lines = String(text == null ? '' : text).split(/\r?\n/);
  const blocks = [];
  for (const raw of lines) {
    const line = raw.trim();
    if (!line) continue;
    if (/^#{1,3}\s+/.test(line)) {
      blocks.push({ style: 'heading', text: line.replace(/^#{1,3}\s+/, ''), aiGenerated: true });
    } else if (/^[-*•]\s+/.test(line) || /^\d+\.\s+/.test(line)) {
      blocks.push({ style: 'list', text: line.replace(/^([-*•]|\d+\.)\s+/, ''), aiGenerated: true });
    } else if (/^>\s+/.test(line)) {
      blocks.push({ style: 'quote', text: line.replace(/^>\s+/, ''), aiGenerated: true });
    } else {
      blocks.push({ style: 'ai_note', text: line, aiGenerated: true });
    }
  }
  return blocks;
}

function tryParseJson(raw) {
  if (!raw || typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = fenced ? fenced[1].trim() : trimmed;
  try {
    return JSON.parse(candidate);
  } catch (_) {
    const start = candidate.indexOf('{');
    const end = candidate.lastIndexOf('}');
    if (start !== -1 && end > start) {
      try {
        return JSON.parse(candidate.slice(start, end + 1));
      } catch (__) {
        return null;
      }
    }
    return null;
  }
}

// ---------------------------------------------------------------------------
// Deterministic Offline Fallbacks
// ---------------------------------------------------------------------------

function offlineTransform(action, inputText, instruction, journal) {
  const clean = normalizeSpace(inputText);
  const sentences = splitSentences(inputText);
  const concepts = extractKeyphrases(inputText, 6);

  switch (action) {
    case 'rewrite': {
      const rewritten = sentences
        .map((s) => {
          const t = normalizeSpace(s);
          const cap = t.charAt(0).toUpperCase() + t.slice(1);
          return /[.!?]$/.test(cap) ? cap : `${cap}.`;
        })
        .join(' ');
      if (instruction && /concise|short|brief/i.test(instruction)) {
        return rankSentences(sentences, Math.max(1, Math.ceil(sentences.length / 2))).join(' ');
      }
      return rewritten || clean;
    }
    case 'correct': {
      return sentences
        .map((s) => {
          let fixed = normalizeSpace(s)
            .replace(/\b(\w+)\s+\1\b/gi, '$1')
            .replace(/\s+([,.;:!?])/g, '$1')
            .replace(/([,.;:!?])([^\s\d"'])/g, '$1 $2');
          fixed = fixed.charAt(0).toUpperCase() + fixed.slice(1);
          return /[.!?]$/.test(fixed) ? fixed : `${fixed}.`;
        })
        .join(' ');
    }
    case 'summarize': {
      const top = rankSentences(sentences, Math.min(4, Math.max(1, Math.ceil(sentences.length / 2))));
      const bullets = top.map((s) => `- ${s}`).join('\n');
      return `Summary:\n${top.join(' ')}\n\nKey Points:\n${bullets}`;
    }
    case 'expand': {
      const base = clean || 'No source text provided.';
      const topicLine = concepts.length ? `Key themes: ${concepts.join(', ')}.` : '';
      const points = sentences.length
        ? sentences.map((s) => `- ${s} (Consider supporting evidence, examples, and implications.)`).join('\n')
        : `- ${base}`;
      return `${base}\n\n${topicLine ? `${topicLine}\n\n` : ''}Expanded Notes:\n${points}`;
    }
    case 'explain': {
      const core = rankSentences(sentences, 2).join(' ') || clean;
      const conceptList = concepts.length ? concepts.map((c) => `- ${c}`).join('\n') : '- Core concept from passage';
      return `Explanation:\n${core}\n\nKey Concepts:\n${conceptList}`;
    }
    case 'convert': {
      const wantTable = instruction && /table/i.test(instruction);
      if (wantTable) {
        const rows = sentences.map((s, i) => `| ${i + 1} | ${normalizeSpace(s)} |`).join('\n');
        return `| # | Item |\n|---|---|\n${rows}`;
      }
      const bullets = (sentences.length ? sentences : [clean]).filter(Boolean).map((s) => `- ${s}`).join('\n');
      return bullets;
    }
    case 'outline': {
      const items = (sentences.length ? sentences : [clean]).filter(Boolean);
      const lines = ['## Outline'];
      items.forEach((s, idx) => {
        lines.push(`${idx + 1}. ${s}`);
      });
      if (concepts.length) {
        lines.push('', '### Key Terms');
        concepts.forEach((c) => lines.push(`- ${c}`));
      }
      return lines.join('\n');
    }
    case 'literature_review': {
      const refs = journal && Array.isArray(journal.references) ? journal.references : [];
      const refLines = refs.length
        ? refs.map((r) => `- ${r.title || 'Untitled'}${r.year ? ` (${r.year})` : ''}${r.authors && r.authors.length ? ` — ${r.authors.join(', ')}` : ''}`)
        : ['- No explicit references attached to this journal yet.'];
      const findings = rankSentences(sentences, 4).map((s) => `- ${s}`).join('\n') || `- ${clean}`;
      return [
        '## Literature Review Synthesis',
        '',
        '### Key Themes & Findings',
        findings,
        '',
        '### Concepts',
        concepts.length ? concepts.map((c) => `- ${c}`).join('\n') : '- None extracted',
        '',
        '### Referenced Sources',
        ...refLines
      ].join('\n');
    }
    default:
      return clean;
  }
}

function offlineExtract(entries) {
  const combined = entries.map((e) => e.text).join('\n');
  const concepts = extractKeyphrases(combined, 12);
  const definitions = [];
  const questions = [];
  const actionItems = [];
  const tagSet = new Set();

  // Hashtags & wikilinks
  const hashRe = /(?:^|\s)#([a-zA-Z][a-zA-Z0-9_-]{1,48})/g;
  let m;
  while ((m = hashRe.exec(combined)) !== null) {
    const t = normalizeTag(m[1]);
    if (t) tagSet.add(t);
  }
  for (const c of concepts.slice(0, 8)) {
    const t = normalizeTag(c);
    if (t) tagSet.add(t);
  }

  for (const entry of entries) {
    const lines = String(entry.text || '').split(/\r?\n/);
    for (const rawLine of lines) {
      const line = rawLine.trim();
      if (!line) continue;

      // Action items
      const todoMatch = line.match(/^(?:[-*]\s*\[\s\]\s*|TODO:\s*|FIXME:\s*|Action:\s*)(.+)$/i);
      if (todoMatch) {
        actionItems.push({ text: todoMatch[1].trim(), done: false, page: entry.page, journalId: entry.journalId });
      }
    }

    for (const sentence of splitSentences(entry.text)) {
      if (sentence.endsWith('?') || /^(?:why|how|what|when|where|who|which|should|could|would)\b/i.test(sentence) && sentence.includes('?')) {
        questions.push({ text: sentence, page: entry.page, journalId: entry.journalId });
      }

      const defMatch = sentence.match(/^([A-Z][A-Za-z0-9\s-]{1,50}?)\s+(?:is defined as|refers to|means|is a|is an|is the)\s+(.+)$/);
      if (defMatch) {
        definitions.push({
          term: defMatch[1].trim(),
          definition: defMatch[2].trim(),
          page: entry.page,
          journalId: entry.journalId
        });
      }
    }
  }

  return {
    concepts,
    definitions: definitions.slice(0, 20),
    questions: questions.slice(0, 20),
    actionItems: actionItems.slice(0, 30),
    tags: [...tagSet].slice(0, 20)
  };
}

function classifyCategories(text, journal) {
  const folded = fold(text);
  const categories = [];
  if (journal && journal.notebookType && journal.notebookType !== 'standard') {
    categories.push(journal.notebookType);
  }
  for (const rule of CATEGORY_RULES) {
    if (rule.terms.some((term) => folded.includes(term))) {
      if (!categories.includes(rule.category)) categories.push(rule.category);
    }
  }
  return categories.length ? categories.slice(0, 6) : ['general'];
}

// ---------------------------------------------------------------------------
// Main Factory
// ---------------------------------------------------------------------------

function createJournalAiAssistant({ store, aiService = null, providers = null, logger = () => {} } = {}) {
  if (!store) throw new Error('createJournalAiAssistant needs store');

  const searchEngine = createSearchEngine();
  const embeddingCache = new Map(); // `${journalId}:${page}:${hash}` -> number[]

  async function resolveProvider() {
    try {
      const providerMgr = providers || (aiService && aiService.providers) || null;
      if (providerMgr && typeof providerMgr.needsConsent === 'function') {
        const needs = await providerMgr.needsConsent();
        if (needs) return null;
      }
      if (providerMgr && typeof providerMgr.resolve === 'function') {
        const provider = await providerMgr.resolve();
        if (provider && typeof provider.chat === 'function') return provider;
      }
      if (aiService && typeof aiService.resolve === 'function') {
        const provider = await aiService.resolve();
        if (provider && typeof provider.chat === 'function') return provider;
      }
    } catch (err) {
      logger(`journal ai provider unavailable, using offline fallback: ${err && err.message ? err.message : String(err)}`);
    }
    return null;
  }

  async function resolveEmbedder() {
    try {
      const providerMgr = providers || (aiService && aiService.providers) || null;
      if (providerMgr && typeof providerMgr.embedder === 'function') {
        const emb = await providerMgr.embedder();
        if (emb && emb.provider && typeof emb.provider.embed === 'function') return emb;
      }
      if (aiService && typeof aiService.embedder === 'function') {
        const emb = await aiService.embedder();
        if (emb && emb.provider && typeof emb.provider.embed === 'function') return emb;
      }
    } catch (err) {
      logger(`journal ai embedder unavailable, using lexical search: ${err && err.message ? err.message : String(err)}`);
    }
    return null;
  }

  async function callLlm(messages, { maxTokens = 1200, temperature = 0.2 } = {}) {
    const provider = await resolveProvider();
    if (!provider) return null;
    try {
      const res = await provider.chat({
        messages,
        maxTokensOverride: maxTokens,
        temperatureOverride: temperature
      });
      const text = typeof res === 'string' ? res : (res && typeof res.text === 'string' ? res.text : '');
      if (!text.trim()) return null;
      return {
        text: text.trim(),
        model: (res && res.model) || provider.model || provider.id || 'llm'
      };
    } catch (err) {
      logger(`journal ai llm call failed, falling back: ${err && err.message ? err.message : String(err)}`);
      return null;
    }
  }

  function requireJournal(journalId) {
    const journal = store.get(journalId);
    if (!journal) throw new Error(`Journal not found: ${journalId}`);
    return journal;
  }

  function collectJournalChunks(journalIdFilter = null) {
    const summaries = journalIdFilter ? [{ id: journalIdFilter }] : store.list();
    const chunks = [];
    for (const summary of summaries) {
      const journal = store.get(summary.id);
      if (!journal) continue;
      for (let i = 1; i <= journal.pages.length; i++) {
        const content = extractPageContent(journal, i);
        if (!content.fullText) continue;
        chunks.push({
          id: `${journal.id}:${i}`,
          journalId: journal.id,
          title: journal.title,
          pageStart: i,
          pageEnd: i,
          section: content.header || '',
          text: content.fullText,
          hash: contentHash(content.fullText)
        });
      }
    }
    return chunks;
  }

  // -------------------------------------------------------------------------
  // 1. transform (non-destructive)
  // -------------------------------------------------------------------------

  async function transform({
    journalId = null,
    page = null,
    blockId = null,
    text = null,
    action = 'rewrite',
    instruction = '',
    selection = ''
  } = {}) {
    const normalizedAction = String(action || 'rewrite').trim().toLowerCase();
    if (!TRANSFORM_ACTIONS.includes(normalizedAction)) {
      throw new Error(`Unsupported transform action: ${action}`);
    }

    const journal = journalId ? store.get(journalId) : null;
    const pageNum = page != null ? Math.max(1, Math.round(Number(page) || 1)) : null;
    let sourceText = normalizeSpace(selection) ? String(selection) : (text != null ? String(text) : '');
    let resolvedBlockId = blockId || null;

    if (!sourceText && journal) {
      const content = extractPageContent(journal, pageNum || journal.lastPage || 1);
      if (resolvedBlockId) {
        const found = content.blocks.find((b) => b.blockId === resolvedBlockId);
        if (found) sourceText = found.text;
      }
      if (!sourceText) sourceText = content.fullText;
    }

    const sources = [];
    if (journal) {
      const srcPage = pageNum || journal.lastPage || 1;
      sources.push({
        journalId: journal.id,
        page: srcPage,
        blockId: resolvedBlockId,
        title: journal.title,
        excerpt: makeExcerpt(sourceText)
      });
    } else if (sourceText) {
      sources.push({
        journalId: null,
        page: pageNum,
        blockId: resolvedBlockId,
        title: 'Selection',
        excerpt: makeExcerpt(sourceText)
      });
    }

    const llmRes = sourceText
      ? await callLlm([
          {
            role: 'system',
            content: `You are Flipbook's journal writing assistant. Perform the "${normalizedAction}" transformation on the user's note text. ${instruction ? `Instruction: ${instruction}. ` : ''}Return only the transformed text.`
          },
          { role: 'user', content: sourceText }
        ])
      : null;

    const isFallback = !llmRes;
    const resultText = llmRes
      ? llmRes.text
      : offlineTransform(normalizedAction, sourceText, instruction, journal);

    return {
      ok: true,
      action: normalizedAction,
      resultText,
      blocks: textToBlocks(resultText),
      sources,
      model: llmRes ? llmRes.model : FALLBACK_MODEL,
      isFallback,
      createdAt: new Date().toISOString()
    };
  }

  // -------------------------------------------------------------------------
  // 2. summarizeChapter
  // -------------------------------------------------------------------------

  async function summarizeChapter({ journalId, startPage = 1, endPage = null, title = null } = {}) {
    const journal = requireJournal(journalId);
    const from = Math.max(1, Math.min(journal.pageCount, Math.round(Number(startPage) || 1)));
    const to = Math.max(from, Math.min(journal.pageCount, Math.round(Number(endPage != null ? endPage : journal.pageCount))));

    const pageEntries = [];
    const sources = [];
    for (let p = from; p <= to; p++) {
      const content = extractPageContent(journal, p);
      if (!content.fullText) continue;
      pageEntries.push({ page: p, text: content.fullText });
      sources.push({
        journalId: journal.id,
        page: p,
        title: journal.title,
        excerpt: makeExcerpt(content.fullText)
      });
    }

    const combined = pageEntries.map((e) => `[Page ${e.page}]\n${e.text}`).join('\n\n');
    const llmRes = combined
      ? await callLlm([
          {
            role: 'system',
            content: 'Summarize this journal chapter. Respond in JSON with keys: summary (string), keyTakeaways (string[]), concepts (string[]).'
          },
          { role: 'user', content: combined.slice(0, 24000) }
        ])
      : null;

    const parsed = llmRes ? tryParseJson(llmRes.text) : null;
    if (parsed && typeof parsed.summary === 'string') {
      return {
        ok: true,
        journalId: journal.id,
        title: title || journal.title,
        startPage: from,
        endPage: to,
        summary: parsed.summary,
        keyTakeaways: Array.isArray(parsed.keyTakeaways) ? parsed.keyTakeaways.map(String) : [],
        concepts: Array.isArray(parsed.concepts) ? parsed.concepts.map(String) : [],
        sources,
        model: llmRes.model,
        isFallback: false,
        createdAt: new Date().toISOString()
      };
    }

    const allSentences = pageEntries.flatMap((e) => splitSentences(e.text).map((s) => ({ page: e.page, text: s })));
    const topSentences = rankSentences(allSentences.map((s) => s.text), 5);
    const takeaways = pageEntries.slice(0, 6).map((e) => {
      const best = rankSentences(splitSentences(e.text), 1)[0] || makeExcerpt(e.text, '', 140);
      return `${best} (p. ${e.page})`;
    });
    const concepts = extractKeyphrases(pageEntries.map((e) => e.text).join('\n'), 10);

    return {
      ok: true,
      journalId: journal.id,
      title: title || journal.title,
      startPage: from,
      endPage: to,
      summary: topSentences.join(' ') || 'No text content found in the selected page range.',
      keyTakeaways: takeaways,
      concepts,
      sources,
      model: FALLBACK_MODEL,
      isFallback: true,
      createdAt: new Date().toISOString()
    };
  }

  // -------------------------------------------------------------------------
  // 3. extract
  // -------------------------------------------------------------------------

  async function extract({ journalId = null, page = null, text = null } = {}) {
    const journal = journalId ? requireJournal(journalId) : null;
    const entries = [];
    const sources = [];

    if (text && String(text).trim()) {
      entries.push({ journalId: journal ? journal.id : null, page: page != null ? Number(page) : null, text: String(text) });
      sources.push({
        journalId: journal ? journal.id : null,
        page: page != null ? Number(page) : null,
        title: journal ? journal.title : 'Selection',
        excerpt: makeExcerpt(text)
      });
    } else if (journal) {
      const pagesToRead = page != null
        ? [Math.max(1, Math.min(journal.pageCount, Math.round(Number(page) || 1)))]
        : journal.pages.map((_, idx) => idx + 1);
      for (const p of pagesToRead) {
        const content = extractPageContent(journal, p);
        if (!content.fullText) continue;
        entries.push({ journalId: journal.id, page: p, text: content.fullText });
        sources.push({
          journalId: journal.id,
          page: p,
          title: journal.title,
          excerpt: makeExcerpt(content.fullText)
        });
      }
    }

    const combined = entries.map((e) => e.text).join('\n\n');
    const llmRes = combined
      ? await callLlm([
          {
            role: 'system',
            content: 'Extract structured knowledge from the text. Respond in JSON with keys: concepts (string[]), definitions ({term, definition}[]), questions (string[]), actionItems (string[]), tags (string[]).'
          },
          { role: 'user', content: combined.slice(0, 24000) }
        ])
      : null;

    const offline = offlineExtract(entries);
    const parsed = llmRes ? tryParseJson(llmRes.text) : null;

    if (parsed && typeof parsed === 'object') {
      return {
        ok: true,
        journalId: journal ? journal.id : null,
        page: page != null ? Number(page) : null,
        concepts: Array.isArray(parsed.concepts) ? parsed.concepts.map(String) : offline.concepts,
        definitions: Array.isArray(parsed.definitions) ? parsed.definitions : offline.definitions,
        questions: Array.isArray(parsed.questions) ? parsed.questions : offline.questions,
        actionItems: Array.isArray(parsed.actionItems) ? parsed.actionItems : offline.actionItems,
        tags: mergeTags([], Array.isArray(parsed.tags) ? parsed.tags : offline.tags, 20),
        sources,
        model: llmRes.model,
        isFallback: false,
        createdAt: new Date().toISOString()
      };
    }

    return {
      ok: true,
      journalId: journal ? journal.id : null,
      page: page != null ? Number(page) : null,
      ...offline,
      sources,
      model: FALLBACK_MODEL,
      isFallback: true,
      createdAt: new Date().toISOString()
    };
  }

  // -------------------------------------------------------------------------
  // 4. semanticSearch (hybrid embedding + BM25/TF-IDF)
  // -------------------------------------------------------------------------

  async function semanticSearch({ query, limit = 20, journalId = null } = {}) {
    const q = normalizeSpace(query);
    if (!q) return { ok: true, query: '', mode: 'none', results: [], total: 0 };

    const chunks = collectJournalChunks(journalId);
    if (!chunks.length) return { ok: true, query: q, mode: 'none', results: [], total: 0 };

    let queryVector = null;
    const embedder = await resolveEmbedder();
    if (embedder) {
      try {
        const missing = [];
        for (const chunk of chunks) {
          const cacheKey = `${chunk.journalId}:${chunk.pageStart}:${chunk.hash}`;
          if (embeddingCache.has(cacheKey)) {
            chunk.vec = embeddingCache.get(cacheKey);
          } else {
            missing.push({ chunk, cacheKey });
          }
        }
        if (missing.length) {
          const res = await embedder.provider.embed({ texts: missing.map((m) => m.chunk.text.slice(0, 8000)) });
          const vectors = (res && Array.isArray(res.vectors)) ? res.vectors : [];
          missing.forEach((m, idx) => {
            if (Array.isArray(vectors[idx])) {
              m.chunk.vec = vectors[idx];
              embeddingCache.set(m.cacheKey, vectors[idx]);
            }
          });
        }
        const qRes = await embedder.provider.embed({ texts: [q] });
        if (qRes && Array.isArray(qRes.vectors) && Array.isArray(qRes.vectors[0])) {
          queryVector = qRes.vectors[0];
        }
      } catch (err) {
        logger(`journal embedding search failed, using keyword fallback: ${err && err.message ? err.message : String(err)}`);
        queryVector = null;
      }
    }

    const index = { chunks };
    const searchRes = searchEngine.search(index, q, {
      topK: Math.max(1, Math.min(200, Number(limit) || 20)),
      queryVector
    });

    const results = searchRes.hits.map((hit) => ({
      journalId: hit.chunk.journalId,
      title: hit.chunk.title,
      page: hit.chunk.pageStart,
      score: Number(hit.score.toFixed(4)),
      excerpt: makeExcerpt(hit.chunk.text, q, 220),
      parts: hit.parts
    }));

    return {
      ok: true,
      query: q,
      mode: searchRes.mode,
      results,
      total: results.length
    };
  }

  // -------------------------------------------------------------------------
  // 5. ask (grounded Q&A with exact citations)
  // -------------------------------------------------------------------------

  async function ask({ journalId = null, page = null, scope = 'notebook', question } = {}) {
    const q = normalizeSpace(question);
    if (!q) throw new Error('Question must not be empty');
    const normalizedScope = ASK_SCOPES.includes(scope) ? scope : 'notebook';

    let hits = [];
    if (normalizedScope === 'page') {
      const journal = requireJournal(journalId);
      const targetPage = Math.max(1, Math.min(journal.pageCount, Math.round(Number(page || journal.lastPage || 1))));
      const content = extractPageContent(journal, targetPage);
      if (content.fullText) {
        const searchRes = searchEngine.search(
          {
            chunks: [{
              id: `${journal.id}:${targetPage}`,
              journalId: journal.id,
              title: journal.title,
              pageStart: targetPage,
              pageEnd: targetPage,
              section: content.header,
              text: content.fullText
            }]
          },
          q,
          { topK: 1 }
        );
        if (searchRes.hits.length) {
          hits = searchRes.hits.map((h) => ({
            journalId: journal.id,
            title: journal.title,
            page: targetPage,
            score: h.score,
            excerpt: makeExcerpt(content.fullText, q, 240),
            fullText: content.fullText
          }));
        }
      }
    } else {
      const filterId = normalizedScope === 'notebook' ? requireJournal(journalId).id : null;
      const searchRes = await semanticSearch({ query: q, limit: 6, journalId: filterId });
      hits = searchRes.results.map((r) => {
        const j = store.get(r.journalId);
        const content = j ? extractPageContent(j, r.page) : { fullText: r.excerpt };
        return { ...r, fullText: content.fullText };
      });
    }

    if (!hits.length) {
      return {
        ok: true,
        question: q,
        scope: normalizedScope,
        answer: "I couldn't find sufficient evidence for this question in the selected notes.",
        citations: [],
        mode: 'none',
        model: FALLBACK_MODEL,
        isFallback: true,
        createdAt: new Date().toISOString()
      };
    }

    const numberedContext = hits
      .map((h, idx) => `[S${idx + 1}] (${h.title}, p. ${h.page}):\n${h.fullText.slice(0, 1600)}`)
      .join('\n\n');

    const llmRes = await callLlm([
      {
        role: 'system',
        content: 'Answer the question strictly using the provided numbered sources [S1], [S2], etc. Cite sources inline as [S1]. Never invent facts or sources not present in the context.'
      },
      { role: 'user', content: `Sources:\n${numberedContext}\n\nQuestion: ${q}` }
    ]);

    const citations = hits.map((h) => ({
      journalId: h.journalId,
      title: h.title,
      page: h.page,
      excerpt: h.excerpt
    }));

    if (llmRes) {
      // Only keep citations actually referenced if the model used [S#] markers, otherwise keep retrieved ones
      const usedIdx = [...llmRes.text.matchAll(/\[S(\d+)\]/g)]
        .map((m) => Number(m[1]) - 1)
        .filter((idx) => idx >= 0 && idx < citations.length);
      const uniqueCited = usedIdx.length
        ? [...new Set(usedIdx)].map((idx) => citations[idx])
        : citations;

      return {
        ok: true,
        question: q,
        scope: normalizedScope,
        answer: llmRes.text,
        citations: uniqueCited,
        mode: 'grounded',
        model: llmRes.model,
        isFallback: false,
        createdAt: new Date().toISOString()
      };
    }

    // Deterministic grounded offline answer
    const qTerms = new Set(tokenize(q));
    const scoredSentences = [];
    hits.forEach((h, idx) => {
      for (const s of splitSentences(h.fullText)) {
        const sTerms = tokenize(s);
        const overlap = sTerms.filter((t) => qTerms.has(t)).length;
        scoredSentences.push({ sentence: s, overlap, sourceIdx: idx, hitScore: h.score || 1 });
      }
    });
    scoredSentences.sort((a, b) => b.overlap - a.overlap || b.hitScore - a.hitScore);
    const best = scoredSentences.slice(0, 3);
    const answer = best.length
      ? best.map((item) => `${item.sentence} [S${item.sourceIdx + 1}]`).join(' ')
      : `${hits[0].excerpt} [S1]`;

    return {
      ok: true,
      question: q,
      scope: normalizedScope,
      answer,
      citations,
      mode: 'grounded',
      model: FALLBACK_MODEL,
      isFallback: true,
      createdAt: new Date().toISOString()
    };
  }

  // -------------------------------------------------------------------------
  // 6. autoTag
  // -------------------------------------------------------------------------

  async function autoTag({ journalId, page = null, apply = false } = {}) {
    const journal = requireJournal(journalId);
    const extracted = await extract({ journalId: journal.id, page });
    const pageContent = page != null
      ? extractPageContent(journal, page).fullText
      : journal.pages.map((_, idx) => extractPageContent(journal, idx + 1).fullText).join('\n');

    let tags = mergeTags([], extracted.tags, 15);
    let categories = classifyCategories(pageContent, journal);

    const llmRes = pageContent
      ? await callLlm([
          {
            role: 'system',
            content: 'Generate concise lowercase tags and high-level categories for this note. Respond in JSON with keys: tags (string[]), categories (string[]).'
          },
          { role: 'user', content: pageContent.slice(0, 12000) }
        ])
      : null;

    const parsed = llmRes ? tryParseJson(llmRes.text) : null;
    if (parsed && Array.isArray(parsed.tags)) {
      tags = mergeTags(parsed.tags, tags, 15);
      if (Array.isArray(parsed.categories) && parsed.categories.length) {
        categories = parsed.categories.map((c) => normalizeTag(c)).filter(Boolean).slice(0, 6);
      }
    }

    if (apply) {
      if (page != null) {
        const pNum = Math.max(1, Math.min(journal.pageCount, Math.round(Number(page) || 1)));
        const existingPage = journal.pages[pNum - 1] || {};
        const merged = mergeTags(existingPage.tags, tags, 32);
        store.updatePage(journal.id, pNum, { tags: merged });
      } else {
        const merged = mergeTags(journal.tags, tags, 50);
        store.update(journal.id, { tags: merged });
      }
    }

    return {
      ok: true,
      journalId: journal.id,
      page: page != null ? Number(page) : null,
      tags,
      categories,
      applied: Boolean(apply),
      sources: extracted.sources,
      model: parsed ? llmRes.model : FALLBACK_MODEL,
      isFallback: !parsed,
      createdAt: new Date().toISOString()
    };
  }

  // -------------------------------------------------------------------------
  // 7. detectDuplicates
  // -------------------------------------------------------------------------

  async function detectDuplicates({ journalId = null, threshold = 0.45 } = {}) {
    const minThreshold = Math.max(0, Math.min(1, Number(threshold) || 0.45));
    const allChunks = collectJournalChunks(null);
    if (allChunks.length < 2) {
      return { ok: true, threshold: minThreshold, pairs: [], total: 0 };
    }

    // Build TF-IDF vectors for each page
    const df = new Map();
    const docTerms = allChunks.map((chunk) => {
      const tf = new Map();
      for (const t of tokenize(chunk.text)) {
        tf.set(t, (tf.get(t) || 0) + 1);
      }
      for (const t of tf.keys()) df.set(t, (df.get(t) || 0) + 1);
      return tf;
    });

    const N = allChunks.length;
    const vectors = docTerms.map((tf) => {
      const vec = new Map();
      let normSq = 0;
      for (const [term, count] of tf.entries()) {
        const idf = Math.log(1 + N / (1 + (df.get(term) || 0)));
        const weight = count * idf;
        vec.set(term, weight);
        normSq += weight * weight;
      }
      return { vec, norm: Math.sqrt(normSq) };
    });

    const pairs = [];
    for (let i = 0; i < allChunks.length; i++) {
      if (docTerms[i].size < 3) continue;
      for (let j = i + 1; j < allChunks.length; j++) {
        if (docTerms[j].size < 3) continue;
        if (journalId && allChunks[i].journalId !== journalId && allChunks[j].journalId !== journalId) {
          continue;
        }
        const a = vectors[i];
        const b = vectors[j];
        if (!a.norm || !b.norm) continue;

        let dot = 0;
        const sharedTerms = [];
        for (const [term, wA] of a.vec.entries()) {
          const wB = b.vec.get(term);
          if (wB) {
            dot += wA * wB;
            sharedTerms.push(term);
          }
        }
        const similarity = dot / (a.norm * b.norm);
        if (similarity >= minThreshold) {
          pairs.push({
            a: {
              journalId: allChunks[i].journalId,
              title: allChunks[i].title,
              page: allChunks[i].pageStart,
              excerpt: makeExcerpt(allChunks[i].text, '', 160)
            },
            b: {
              journalId: allChunks[j].journalId,
              title: allChunks[j].title,
              page: allChunks[j].pageStart,
              excerpt: makeExcerpt(allChunks[j].text, '', 160)
            },
            similarity: Number(similarity.toFixed(4)),
            sharedTerms: sharedTerms.slice(0, 10)
          });
        }
      }
    }

    pairs.sort((p1, p2) => p2.similarity - p1.similarity);

    return {
      ok: true,
      threshold: minThreshold,
      pairs,
      total: pairs.length
    };
  }

  // -------------------------------------------------------------------------
  // 8. generateMindMap
  // -------------------------------------------------------------------------

  async function generateMindMap({ journalId, page = null } = {}) {
    const journal = requireJournal(journalId);
    const targetPages = page != null
      ? [Math.max(1, Math.min(journal.pageCount, Math.round(Number(page) || 1)))]
      : journal.pages.map((_, idx) => idx + 1);

    const root = {
      id: 'root',
      label: page != null ? `${journal.title} (p. ${targetPages[0]})` : journal.title,
      type: 'root',
      journalId: journal.id,
      page: page != null ? targetPages[0] : null
    };

    const nodes = [root];
    const edges = [];
    const nodeIds = new Set(['root']);

    const addNode = (id, label, type, pNum, weight = 1) => {
      if (nodeIds.has(id)) return;
      nodeIds.add(id);
      nodes.push({ id, label, type, page: pNum, journalId: journal.id, weight });
    };
    const addEdge = (source, target, relation = 'contains') => {
      edges.push({ id: `edge_${edges.length + 1}`, source, target, relation });
    };

    const combinedText = [];
    for (const pNum of targetPages) {
      const content = extractPageContent(journal, pNum);
      if (!content.fullText) continue;
      combinedText.push(`[Page ${pNum}] ${content.fullText}`);
    }

    const llmRes = combinedText.length
      ? await callLlm([
          {
            role: 'system',
            content: 'Generate a hierarchical mind map from these notes. Respond in JSON with keys: topics ([{ label: string, concepts: string[] }]).'
          },
          { role: 'user', content: combinedText.join('\n\n').slice(0, 18000) }
        ])
      : null;

    const parsed = llmRes ? tryParseJson(llmRes.text) : null;
    if (parsed && Array.isArray(parsed.topics) && parsed.topics.length) {
      parsed.topics.slice(0, 10).forEach((topic, tIdx) => {
        const topicLabel = normalizeSpace(topic && topic.label);
        if (!topicLabel) return;
        const topicId = `topic_${tIdx + 1}`;
        addNode(topicId, topicLabel, 'topic', page != null ? targetPages[0] : null, 2);
        addEdge('root', topicId, 'contains');
        const concepts = Array.isArray(topic.concepts) ? topic.concepts : [];
        concepts.slice(0, 8).forEach((c, cIdx) => {
          const cLabel = normalizeSpace(c);
          if (!cLabel) return;
          const cId = `concept_${tIdx + 1}_${cIdx + 1}`;
          addNode(cId, cLabel, 'concept', page != null ? targetPages[0] : null, 1);
          addEdge(topicId, cId, 'mentions');
        });
      });

      return {
        ok: true,
        journalId: journal.id,
        page: page != null ? targetPages[0] : null,
        root,
        nodes,
        edges,
        model: llmRes.model,
        isFallback: false,
        createdAt: new Date().toISOString()
      };
    }

    // Deterministic offline mind map
    for (const pNum of targetPages) {
      const content = extractPageContent(journal, pNum);
      if (!content.fullText) continue;
      const headingBlock = content.blocks.find((b) => ['title', 'heading', 'subtitle'].includes(b.style));
      const topicLabel = headingBlock ? makeExcerpt(headingBlock.text, '', 60) : `Page ${pNum}`;
      const topicId = `page_${pNum}`;
      addNode(topicId, topicLabel, 'topic', pNum, 2);
      addEdge('root', topicId, 'contains');

      const concepts = extractKeyphrases(content.fullText, 5);
      concepts.forEach((concept, idx) => {
        const slug = normalizeTag(concept) || `c_${idx}`;
        const cId = `concept_${slug}`;
        const existed = nodeIds.has(cId);
        addNode(cId, concept, 'concept', pNum, 1);
        addEdge(topicId, cId, existed ? 'related_to' : 'mentions');
      });
    }

    return {
      ok: true,
      journalId: journal.id,
      page: page != null ? targetPages[0] : null,
      root,
      nodes,
      edges,
      model: FALLBACK_MODEL,
      isFallback: true,
      createdAt: new Date().toISOString()
    };
  }

  return {
    TRANSFORM_ACTIONS,
    ASK_SCOPES,
    transform,
    summarizeChapter,
    extract,
    ask,
    semanticSearch,
    autoTag,
    detectDuplicates,
    generateMindMap
  };
}

module.exports = {
  createJournalAiAssistant,
  TRANSFORM_ACTIONS,
  ASK_SCOPES,
  FALLBACK_MODEL
};
