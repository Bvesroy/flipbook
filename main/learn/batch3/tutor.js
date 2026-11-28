/* ============================================================================
   Batch 3 — Socratic AI Tutor.

   A deterministic, evidence-first tutor. Every reply is built from passages
   that grounding.search / grounding.conceptEvidence actually returned; no book,
   page, quote or fact is invented. An optional AI client may only rephrase the
   already-grounded bullets and its output is validated before use.

   Sessions live in learn3_settings under `tutor:session:<sessionId>`; messages
   live in learn3_events as `tutor:message`. No other table is written.
   ========================================================================== */
'use strict';

const STOP = new Set([
  'the', 'and', 'for', 'with', 'from', 'that', 'this', 'into', 'are', 'was', 'were',
  'how', 'what', 'why', 'when', 'your', 'you', 'about', 'level', 'learn', 'learning',
  'course', 'subject', 'does', 'did', 'have', 'has', 'had', 'its', 'their', 'them',
  'then', 'than', 'before', 'after', 'could', 'would', 'should', 'please', 'think',
  'means', 'mean', 'explain', 'describe', 'again', 'more', 'tell', 'give', 'show'
]);

function safeText(value, max = 8000) {
  return String(value == null ? '' : value).trim().slice(0, max);
}

function isoTimestamp(now) {
  try {
    const d = typeof now === 'function' ? now() : new Date();
    return d instanceof Date && !Number.isNaN(d.getTime()) ? d.toISOString() : new Date().toISOString();
  } catch (_) {
    return new Date().toISOString();
  }
}

/** First `n` chars of a verbatim quote, cut on a word boundary (always a prefix). */
function shortQuote(quote, n = 90) {
  const q = safeText(quote, 2000);
  if (q.length <= n) return q;
  const cut = q.lastIndexOf(' ', n);
  return `${q.slice(0, cut > n / 2 ? cut : n).trimEnd()}…`;
}

/** One or two descriptive words from a grounded passage, preserved verbatim. */
function passageTerm(quote) {
  const words = String(quote || '')
    .replace(/[^A-Za-z0-9\s-]/g, ' ')
    .split(/\s+/)
    .filter((w) => w.length > 3 && !STOP.has(w.toLowerCase()))
    .sort((a, b) => b.length - a.length);
  return words.slice(0, 2).join(' ') || 'this idea';
}

function bookLabel(source, passage) {
  const title = safeText((passage && passage.bookTitle) || (source && source.bookTitle) || '', 120);
  if (title) return title;
  const id = source && source.bookId;
  return id != null && id !== '' ? `book #${id}` : 'the indexed text';
}

function pageLabel(source) {
  return source && source.page != null ? ` p.${source.page}` : '';
}

function pagePoint(source) {
  const parts = [];
  if (source && source.bookId != null) parts.push(`book ${source.bookId}`);
  if (source && source.page != null) parts.push(`p.${source.page}`);
  if (source && source.passageId) parts.push(source.passageId);
  return parts.length ? ` (${parts.join(', ')})` : '';
}

function createTutorEngine({ db, contracts, grounding, store, now = () => new Date(), ai = null } = {}) {
  if (!contracts || !grounding || !store) {
    throw new Error('createTutorEngine requires { db, contracts, grounding, store }');
  }
  const MODES = Array.isArray(contracts.TUTOR_MODES)
    ? contracts.TUTOR_MODES
    : ['socratic', 'instructor', 'examiner'];
  const DEFAULT_MODE = MODES.includes('socratic') ? 'socratic' : MODES[0];

  function validateMode(value, fallback = DEFAULT_MODE) {
    if (value == null || value === '') return fallback;
    const mode = contracts.oneOf
      ? contracts.oneOf(value, MODES, 'mode', { fallback })
      : String(value);
    if (!MODES.includes(mode)) throw new Error(`mode must be one of ${MODES.join(', ')}`);
    return mode;
  }

  function caveatFor(key) {
    const table = contracts.CAVEATS || {};
    const value = (key && table[key]) || table.inferred || table.concept ||
      table.grounded || table.extracted || null;
    if (typeof contracts.caveat === 'function') {
      try { return contracts.caveat(value); } catch (_) { /* fall through */ }
    }
    return String(value || '');
  }

  const CAVEAT_GROUNDED = caveatFor('grounded') || caveatFor(null);
  const CAVEAT_INFERRED = caveatFor('inferred') || CAVEAT_GROUNDED;

  /* ---------------------------------------------------------------------- */
  /* Persistence (learn3_settings + learn3_events only)                      */
  /* ---------------------------------------------------------------------- */

  const sessionKey = (sessionId) => `tutor:session:${safeText(sessionId, 200)}`;

  function blankSession(sessionId, mode, courseId) {
    return {
      id: safeText(sessionId, 200),
      mode: validateMode(mode),
      createdAt: isoTimestamp(now),
      conceptKeys: [],
      turnCount: 0,
      courseId: courseId != null ? String(courseId) : null,
      lastQuestion: null,
      pendingQuestion: null
    };
  }

  function readSession(sessionId) {
    try {
      const raw = typeof store.setting === 'function'
        ? store.setting(sessionKey(sessionId), null)
        : null;
      if (!raw || typeof raw !== 'object') return null;
      return { ...raw };
    } catch (_) {
      return null;
    }
  }

  function writeSession(session) {
    const value = {
      id: session.id,
      mode: session.mode,
      createdAt: session.createdAt,
      conceptKeys: Array.isArray(session.conceptKeys) ? session.conceptKeys.slice() : [],
      turnCount: Number(session.turnCount) || 0,
      courseId: session.courseId != null ? session.courseId : null
    };
    // Tutor bookkeeping is persisted alongside the canonical record so a
    // follow-up answer can be evaluated against the exact passage it replied to.
    value.lastQuestion = session.lastQuestion || null;
    value.pendingQuestion = session.pendingQuestion || null;
    try {
      if (typeof store.setSetting === 'function') {
        store.setSetting(sessionKey(session.id), value);
        return;
      }
    } catch (_) { /* fall through to raw SQL */ }
    try {
      if (store.db && typeof store.db.prepare === 'function') {
        store.db.prepare(`INSERT OR REPLACE INTO learn3_settings (key, value_json, updated_at)
                          VALUES (?, ?, ?)`)
          .run(sessionKey(session.id), JSON.stringify(value), isoTimestamp(now));
      }
    } catch (_) { /* session persistence must not break a grounded reply */ }
  }

  function appendEvent(kind, payload) {
    const row = {
      id: typeof contracts.makeId === 'function' ? contracts.makeId('evt') : `evt:${isoTimestamp(now)}:${MODES.length}`,
      kind,
      payload_json: JSON.stringify(payload),
      actor: 'tutor',
      created_at: isoTimestamp(now)
    };
    try {
      if (typeof store.insert === 'function') {
        store.insert('learn3_events', row);
        return;
      }
    } catch (_) { /* try the store's event helper */ }
    try {
      if (typeof store.event === 'function') {
        store.event(kind, payload, 'tutor');
        return;
      }
    } catch (_) { /* last resort: raw SQL */ }
    try {
      if (store.db && typeof store.db.prepare === 'function') {
        store.db.prepare(`INSERT INTO learn3_events (id, kind, payload_json, actor, created_at)
                          VALUES (?, ?, ?, ?, ?)`)
          .run(row.id, row.kind, row.payload_json, row.actor, row.created_at);
      }
    } catch (_) { /* event logging must not break a grounded reply */ }
  }

  function readEvents(sessionId, limit) {
    let rows = [];
    try {
      rows = typeof store.list === 'function'
        ? store.list('learn3_events', {
            where: 'kind = ?',
            params: ['tutor:message'],
            order: 'id ASC',
            limit: Math.max(1, Math.min(1000, Number(limit) || 500))
          })
        : [];
    } catch (_) {
      try {
        rows = store.db.prepare(`SELECT id, payload_json, created_at FROM learn3_events
                                 WHERE kind = ? ORDER BY id ASC LIMIT ?`)
          .all('tutor:message', Math.max(1, Math.min(1000, Number(limit) || 500)));
      } catch (_) { rows = []; }
    }
    const messages = [];
    for (const row of rows || []) {
      let payload = null;
      if (row && row.payload && typeof row.payload === 'object') payload = row.payload;
      else {
        try { payload = JSON.parse(row && row.payload_json ? row.payload_json : '{}'); }
        catch (_) { continue; }
      }
      if (!payload || payload.sessionId !== String(sessionId)) continue;
      messages.push({
        role: payload.role === 'tutor' ? 'tutor' : 'user',
        text: safeText(payload.text),
        mode: payload.mode || DEFAULT_MODE,
        sources: Array.isArray(payload.sources) ? payload.sources : [],
        verification: payload.verification || 'unverifiable',
        caveat: payload.caveat || CAVEAT_GROUNDED,
        createdAt: row.created_at || null
      });
    }
    return messages;
  }

  /* ---------------------------------------------------------------------- */
  /* Grounding                                                               */
  /* ---------------------------------------------------------------------- */

  function toSource(raw) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
    const shaped = {
      bookId: raw.bookId != null && raw.bookId !== '' ? raw.bookId : null,
      chapter: raw.chapter != null ? raw.chapter : null,
      page: raw.page != null && raw.page !== '' ? raw.page : null,
      passageId: raw.passageId || null,
      quote: raw.quote != null ? raw.quote : '',
      kind: raw.kind || (raw.page != null ? 'page' : 'passage')
    };
    try {
      if (typeof contracts.sourceRef === 'function') return contracts.sourceRef(shaped);
    } catch (_) { return null; }
    return null;
  }

  function gather(message, opts) {
    const sources = [];
    const passages = [];
    const titles = new Map();
    const seen = new Set();

    function add(raw, passage) {
      const source = toSource(raw);
      if (!source) return;
      const key = `${source.bookId || ''}:${source.page == null ? '' : source.page}:${source.passageId || ''}:${String(source.quote || '').slice(0, 80)}`;
      if (seen.has(key)) return;
      seen.add(key);
      sources.push(source);
      if (passage) passages.push({ ...passage, source });
      if (passage && passage.bookTitle && source.bookId != null && !titles.has(source.bookId)) {
        titles.set(source.bookId, passage.bookTitle);
      }
    }

    let results = [];
    try {
      results = grounding.search({
        db,
        query: String(message == null ? '' : message),
        bookIds: Array.isArray(opts.bookIds) ? opts.bookIds : [],
        limit: 5
      }) || [];
    } catch (_) { results = []; }
    for (const passage of results) {
      if (passage && passage.source) add(passage.source, passage);
      else add(passage, passage);
    }

    for (const conceptKey of (Array.isArray(opts.conceptIds) ? opts.conceptIds : [])) {
      let evidence = null;
      try {
        evidence = grounding.conceptEvidence({ db, conceptKey: String(conceptKey), limit: 5 });
      } catch (_) { continue; }
      for (const source of (evidence && evidence.sources) || []) add(source, null);
    }

    for (const source of sources) {
      if (!source.bookTitle && titles.has(source.bookId)) source.bookTitle = titles.get(source.bookId);
    }
    return { sources, passages };
  }

  function normalTokens(value) {
    if (grounding && typeof grounding.tokens === 'function') {
      try { return grounding.tokens(value, 16); } catch (_) { /* local fallback */ }
    }
    return [...new Set(String(value || '').toLowerCase().replace(/[^a-z0-9\s]/g, ' ')
      .split(/\s+/).filter((t) => t.length > 2))];
  }

  function overlap(answer, expected) {
    const a = new Set(normalTokens(answer));
    const b = new Set(normalTokens(expected));
    if (!b.size) return 0;
    let hits = 0;
    for (const token of b) if (a.has(token)) hits += 1;
    const ratio = hits / b.size;
    return Number.isFinite(ratio) ? Math.max(0, Math.min(1, ratio)) : 0;
  }

  /* ---------------------------------------------------------------------- */
  /* Optional AI: rephrase only, never a source of new claims                */
  /* ---------------------------------------------------------------------- */

  function aiSafe(candidate, sources) {
    const textOut = safeText(candidate, 1600);
    if (!textOut) return false;
    const quotes = sources.map((s) => String(s.quote || ''));
    const numbers = new Set();
    for (const quote of quotes) {
      for (const match of quote.matchAll(/\d+/g)) numbers.add(match[0]);
    }
    for (const source of sources) {
      if (source.page != null) numbers.add(String(source.page));
    }
    for (const match of textOut.matchAll(/\b\d+\b/g)) {
      if (!numbers.has(match[0])) return false;
    }
    for (const match of textOut.matchAll(/["']([^"']{6,})["']/g)) {
      if (!quotes.some((quote) => quote.includes(match[1]))) return false;
    }
    return true;
  }

  function rephrase(bullets, deterministic, sources) {
    if (!ai) return deterministic;
    const prompt = [
      'Rephrase ONLY the grounded notes below as one short tutor reply.',
      'Use no facts, numbers, book titles, pages or quotes that are not in the notes.',
      'Do not invent anything. Keep it under three sentences.',
      'GROUNDED NOTES:',
      bullets.join('\n')
    ].join('\n');
    try {
      let result = null;
      if (typeof ai.complete === 'function') result = ai.complete({ prompt, maxTokens: 300 });
      else if (typeof ai.chat === 'function') {
        result = ai.chat({ messages: [{ role: 'user', content: prompt }], maxTokens: 300 });
      } else return deterministic;
      if (result && typeof result.then === 'function') {
        result.catch(() => {});
        return deterministic;
      }
      const candidate = typeof result === 'string'
        ? result
        : (result && typeof result === 'object') ? (result.text || result.content || result.response) : null;
      if (typeof candidate === 'string' && aiSafe(candidate, sources)) return candidate.trim();
    } catch (_) { /* AI failure never breaks a grounded reply */ }
    return deterministic;
  }

  /* ---------------------------------------------------------------------- */
  /* Reply construction                                                      */
  /* ---------------------------------------------------------------------- */

  function buildReply(session, textOut, sources, verification, extras) {
    const reply = {
      ok: true,
      sessionId: session.id,
      mode: session.mode,
      role: 'tutor',
      text: safeText(textOut),
      sources,
      verification,
      caveat: verification === 'verified' ? CAVEAT_GROUNDED : CAVEAT_INFERRED,
      turnCount: Number(session.turnCount) || 0,
      ...(extras || {})
    };
    if (verification === 'verified' && sources.length && typeof contracts.assertNoFabrication === 'function') {
      try {
        contracts.assertNoFabrication(reply);
      } catch (_) {
        reply.verification = 'unverifiable';
        reply.caveat = CAVEAT_INFERRED;
      }
    }
    return reply;
  }

  const NO_GROUNDING_TEXT = 'I could not find that in the indexed pages of your books. ' +
    'Add the book to your library and index it, or ask about a topic that is covered.';

  function socraticReply(session, userText, sources, passages) {
    const first = passages[0];
    const source = first.source;
    const term = passageTerm(first.quote);
    const quote = shortQuote(first.quote);
    const label = bookLabel(source, first);
    const wantsHint = /\bhint\b|i\s*(don'?t|do not)\s*know|no idea|not sure|unsure|give me a clue/i.test(userText);
    const last = session.lastQuestion;
    const answering = !wantsHint && last && !/\?\s*$/.test(userText.trim());

    let bullets;
    let question;
    let hint;
    if (wantsHint) {
      bullets = [`In ${label}${pageLabel(source)}, ${term} is described as '${quote}'.`];
      question = `With that phrase in mind, what does ${term} mean in your own words?`;
      hint = `Hint: focus on '${quote}' — notice what it says ${term} does or is.`;
    } else if (answering) {
      const score = overlap(userText, last.expected || last.quote || '');
      const aligned = normalTokens(userText).filter((t) => normalTokens(last.expected || '').includes(t)).slice(0, 3);
      bullets = [
        `In ${bookLabel(last.source || source)}${pageLabel(last.source || source)}, ${last.term || term} is described as '${shortQuote(last.quote || first.quote)}'.`,
        score >= 0.5 && aligned.length
          ? `Your words connect to the passage through: ${aligned.join(', ')}.`
          : `The passage uses different wording than your answer, so let's stay close to the text.`
      ];
      question = `Looking again at '${quote}', what part of ${term} would you change in your answer?`;
    } else {
      bullets = [`In ${label}${pageLabel(source)}, ${term} is described as '${quote}'.`];
      question = `Before we go further, what do you think ${term} means in your own words?`;
    }

    const deterministic = answering ? `${bullets[0]} ${bullets[1]} ${question}` : `${bullets[0]} ${question}`;
    const textOut = rephrase(bullets, deterministic, sources);
    session.lastQuestion = {
      question,
      term,
      quote: first.quote,
      expected: `${first.quote} ${term}`,
      source
    };
    return buildReply(session, textOut, sources, 'verified', { question, ...(hint ? { hint } : {}) });
  }

  function instructorReply(session, sources, passages) {
    const steps = [];
    const bullets = [];
    for (const passage of passages.slice(0, 3)) {
      const source = passage.source;
      const term = passageTerm(passage.quote);
      const quote = shortQuote(passage.quote, 100);
      const step = `Step ${steps.length + 1}: In ${bookLabel(source, passage)}${pageLabel(source)}, ${term} is described as '${quote}'. This grounds the idea of ${term}${pagePoint(source)}.`;
      steps.push(step);
      bullets.push(step);
    }
    const question = `Check: using ${passageTerm(passages[0].quote)}, what would you say ${passageTerm(passages[0].quote)} refers to in ${bookLabel(passages[0].source, passages[0])}?`;
    const deterministic = `${steps.join(' ')} ${question}`;
    const textOut = rephrase(bullets, deterministic, sources);
    session.lastQuestion = {
      question,
      term: passageTerm(passages[0].quote),
      quote: passages[0].quote,
      expected: `${passages[0].quote} ${passageTerm(passages[0].quote)}`,
      source: passages[0].source
    };
    return buildReply(session, textOut, sources, 'verified', { question });
  }

  function examinerReply(session, userText, sources, passages) {
    const pending = session.pendingQuestion;
    const isQuestion = /\?\s*$/.test(userText.trim());
    if (pending && !isQuestion && safeText(userText)) {
      const score = Number(overlap(userText, pending.expected || pending.quote).toFixed(2));
      const verified = score >= 0.5;
      const hits = normalTokens(userText).filter((t) => normalTokens(pending.expected || '').includes(t)).slice(0, 4);
      const feedback = verified
        ? `That matches the passage${pagePoint(pending.source)}: you picked up ${hits.join(', ') || 'the key terms'}.`
        : `That is only partially aligned with the passage${pagePoint(pending.source)}. The text says '${shortQuote(pending.quote)}', so I cannot treat your answer as confirmed.`;
      const bullets = [feedback, `Passage: '${shortQuote(pending.quote)}'${pagePoint(pending.source)}.`];
      const verification = verified ? 'verified' : 'unverifiable';
      const textOut = rephrase(bullets, `${feedback} ${bullets[1]}`, sources);
      session.pendingQuestion = null;
      return buildReply(session, textOut, sources, verification, {
        score,
        feedback,
        verified,
        question: null
      });
    }

    const first = passages[0];
    const source = first.source;
    const term = passageTerm(first.quote);
    const quote = shortQuote(first.quote);
    const question = `Using ${bookLabel(source, first)}${pageLabel(source)}, explain what ${term} refers to and how the phrase '${quote}' supports your answer.`;
    const bullets = [`In ${bookLabel(source, first)}${pageLabel(source)}, ${term} is described as '${quote}'.`];
    const textOut = rephrase(bullets, question, sources);
    session.pendingQuestion = {
      question,
      term,
      quote: first.quote,
      expected: `${first.quote} ${term}`,
      source
    };
    return buildReply(session, textOut, sources, 'verified', { question });
  }

  /* ---------------------------------------------------------------------- */
  /* Public API                                                              */
  /* ---------------------------------------------------------------------- */

  function message(sessionId, input, opts = {}) {
    const options = opts && typeof opts === 'object' ? opts : {};
    const session = readSession(sessionId) || blankSession(sessionId, options.mode, options.courseId);
    session.id = safeText(sessionId, 200);
    session.conceptKeys = [...new Set([
      ...(Array.isArray(session.conceptKeys) ? session.conceptKeys : []),
      ...(Array.isArray(options.conceptIds) ? options.conceptIds.map(String) : [])
    ])];
    session.turnCount = (Number(session.turnCount) || 0) + 1;

    const userText = safeText(input && typeof input === 'object' ? (input.text || input.message || '') : input);
    const { sources, passages } = gather(userText, options);

    appendEvent('tutor:message', {
      sessionId: session.id,
      role: 'user',
      text: userText,
      mode: session.mode,
      sources: [],
      verification: 'unverifiable',
      caveat: CAVEAT_INFERRED
    });

    let reply;
    if (!sources.length || !passages.length) {
      reply = buildReply(session, NO_GROUNDING_TEXT, [], 'unverifiable', { question: null });
    } else if (session.mode === 'instructor') {
      reply = instructorReply(session, sources, passages);
    } else if (session.mode === 'examiner') {
      reply = examinerReply(session, userText, sources, passages);
    } else {
      reply = socraticReply(session, userText, sources, passages);
    }

    appendEvent('tutor:message', {
      sessionId: session.id,
      role: 'tutor',
      text: reply.text,
      mode: reply.mode,
      sources: reply.sources,
      verification: reply.verification,
      caveat: reply.caveat
    });
    writeSession(session);
    return reply;
  }

  function mode(sessionId, nextMode) {
    const session = readSession(sessionId) || blankSession(sessionId, nextMode, null);
    session.id = safeText(sessionId, 200);
    session.mode = validateMode(nextMode, session.mode);
    writeSession(session);
    return {
      ok: true,
      sessionId: session.id,
      mode: session.mode,
      turnCount: Number(session.turnCount) || 0
    };
  }

  function reset(sessionId) {
    const session = readSession(sessionId) || blankSession(sessionId, DEFAULT_MODE, null);
    appendEvent('tutor:reset', {
      sessionId: safeText(sessionId, 200),
      role: 'tutor',
      text: 'Tutor session reset.',
      mode: session.mode,
      sources: [],
      verification: 'unverifiable',
      caveat: CAVEAT_INFERRED
    });
    const fresh = blankSession(sessionId, session.mode, session.courseId);
    writeSession(fresh);
    return {
      ok: true,
      sessionId: fresh.id,
      mode: fresh.mode,
      turnCount: 0,
      createdAt: fresh.createdAt
    };
  }

  function history(sessionId, opts = {}) {
    const options = opts && typeof opts === 'object' ? opts : {};
    const session = readSession(sessionId);
    return {
      ok: true,
      sessionId: safeText(sessionId, 200),
      mode: session ? session.mode : DEFAULT_MODE,
      turnCount: session ? (Number(session.turnCount) || 0) : 0,
      messages: readEvents(sessionId, options.limit)
    };
  }

  return { message, mode, reset, history, create: createTutorEngine };
}

module.exports = { createTutorEngine, create: createTutorEngine };
