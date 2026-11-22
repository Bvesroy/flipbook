// main/intelligence/quiz.js
//
// Quizzes generated from the reader's own documents.
//
// Generation is extractive on purpose. A question is built from a sentence that
// exists in a page (or a highlight, or a captured abstract); the sentence is
// stored verbatim as `evidence_quote` and is served back with the answer. That
// makes every question traceable to `(books.id, page)` and makes a hallucinated
// question structurally impossible.
//
// Difficulty is about the passage and the term, not about trick wording:
//   easy    a short sentence and one of the document's most frequent terms
//   medium  a mid-length sentence and a mid-frequency term
//   hard    a long, multi-clause sentence and a less frequent term, with
//           distractors drawn from the same document and matched for length
//
// Adaptive mode changes the difficulty of the *next* question from the running
// result, rather than re-labelling a fixed set.
'use strict';

const {
  slug,
  contentTerms,
  termFrequency,
  splitSentences,
  seededRandom,
  shuffle,
  clamp,
  round,
  hashString,
  STOPWORDS,
  parseJson
} = require('./util');

const DIFFICULTIES = ['easy', 'medium', 'hard'];
const KIND_CYCLE = ['mcq', 'mcq', 'short', 'mcq', 'explain'];
const POOL_TTL_MS = 10 * 60 * 1000;
// One pool cache per connection. A global cache keyed only by book ids would
// hand one library's page text to another library that happens to reuse id 1.
const poolCaches = new WeakMap();

function cacheFor(db) {
  let cache = poolCaches.get(db);
  if (!cache) {
    cache = new Map();
    poolCaches.set(db, cache);
  }
  return cache;
}

function get(db, sql, params = []) {
  try {
    return db.prepare(sql).get(...params);
  } catch (_) {
    return null;
  }
}

function all(db, sql, params = []) {
  try {
    return db.prepare(sql).all(...params);
  } catch (_) {
    return [];
  }
}

function ensureSql(db, sql, params = []) {
  try {
    db.prepare(sql).run(...params);
    return true;
  } catch (_) {
    return false;
  }
}

function normalizeText(value) {
  return String(value == null ? '' : value)
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function escapeRegExp(text) {
  return String(text).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function difficultyIndex(value) {
  const index = DIFFICULTIES.indexOf(value);
  return index === -1 ? 1 : index;
}

/** Coarse length window per difficulty. */
const LENGTH_WINDOW = {
  easy: [60, 165],
  medium: [110, 250],
  hard: [170, 400]
};

/** Rubric coverage needed to count a free-text answer as correct. */
const SHORT_THRESHOLD = { easy: 0.3, medium: 0.45, hard: 0.55 };

function sentenceScore(text, concepts, difficulty) {
  const [min, max] = LENGTH_WINDOW[difficulty] || LENGTH_WINDOW.medium;
  let score = 0;
  const length = text.length;
  if (length >= min && length <= max) score += 3;
  else if (length >= min * 0.75 && length <= max * 1.25) score += 1;
  else score -= 1;
  if (/\b(is|are|refers to|defined as|means|describes|represents|propose|introduce|present|show that|find that|suggest that|because|therefore)\b/i.test(text)) score += 2;
  if (/\b(we|this paper|this work|our)\b/i.test(text)) score += 1;
  const terms = new Set(contentTerms(text));
  for (const concept of concepts) if (terms.has(slug(concept).replace(/-/g, '')) || terms.has(slug(concept))) score += 1;
  const digits = (text.match(/\d/g) || []).length;
  if (digits > length * 0.12) score -= 2;
  if (/\bet al\.|\[[0-9]+\]/.test(text)) score -= 2;
  return score;
}

/**
 * Build (and cache) the candidate sentence pool for a set of books.
 * Page text is sampled: even coverage of the document instead of only the first
 * pages, and a hard cap so a 900-page book cannot block the main process.
 */
function buildPool({ db, books, difficulty, highlightReader }) {
  const poolCache = cacheFor(db);
  const key = `${books.map((b) => b.id).sort((a, b) => a - b).join(',')}|${difficulty}`;
  const cached = poolCache.get(key);
  if (cached && Date.now() - cached.at < POOL_TTL_MS) return cached.values;
  const values = [];

  for (const book of books) {
    const concepts = Array.isArray(book.concepts) && book.concepts.length
      ? book.concepts
      : parseConceptList(db, book.id);
    const pageRows = all(db, 'SELECT page, text FROM book_page_texts WHERE book_id = ? ORDER BY page ASC LIMIT 600', [book.id]);
    const sampled = pageRows.length > 120 ? sampleEvenly(pageRows, 120) : pageRows;
    for (const row of sampled) {
      const text = String(row.text || '');
      if (text.length < 80) continue;
      for (const sentence of splitSentences(text)) {
        values.push({
          bookId: Number(book.id),
          bookTitle: book.title,
          page: Number(row.page) || 1,
          text: sentence,
          source: 'page',
          concepts
        });
      }
    }

    if (highlightReader) {
      const entry = highlightReader.get(book.id);
      for (const highlight of (entry && entry.highlights) || []) {
        const text = String(highlight.text || '').trim();
        if (text.length < 25) continue;
        values.push({
          bookId: Number(book.id),
          bookTitle: book.title,
          page: Number(highlight.page) || 1,
          text,
          source: 'highlight',
          concepts
        });
      }
    }

    if (!pageRows.length) {
      const meta = get(db, 'SELECT abstract FROM paper_meta WHERE book_id = ?', [book.id]);
      const pub = get(db, 'SELECT abstract FROM publication_meta WHERE book_id = ?', [book.id]);
      const abstract = String((meta && meta.abstract) || (pub && pub.abstract) || '');
      for (const sentence of splitSentences(abstract)) {
        values.push({
          bookId: Number(book.id),
          bookTitle: book.title,
          page: 1,
          text: sentence,
          source: 'abstract',
          concepts
        });
      }
    }
  }

  const scored = values
    .map((entry) => ({ ...entry, score: sentenceScore(entry.text, entry.concepts, difficulty) }))
    .filter((entry) => entry.score >= 1);
  scored.sort((a, b) => b.score - a.score);
  if (poolCache.size > 24) poolCache.clear();
  poolCache.set(key, { at: Date.now(), values: scored });
  return scored;
}

function sampleEvenly(list, count) {
  if (list.length <= count) return list;
  const step = list.length / count;
  const out = [];
  for (let i = 0; i < count; i++) out.push(list[Math.floor(i * step)]);
  return out;
}

function docTermRanks(db, bookId) {
  const rows = all(db, 'SELECT text FROM book_page_texts WHERE book_id = ? ORDER BY page ASC LIMIT 40', [bookId]);
  const text = rows.map((row) => row.text).join(' ');
  return new Map(termFrequency(text, { limit: 120 }).map((entry, index) => [entry.term, { rank: index, count: entry.count }]));
}

function termMatches(term, text) {
  return new RegExp(`\\b${escapeRegExp(term)}\\b`, 'i').test(text);
}

/**
 * Pick the term to ask about. Prefers a concept from the document's metadata
 * when that concept literally appears in the sentence (so the question is about
 * the subject, not a stray word).
 */
function chooseTarget(sentence, concepts, terms, difficulty) {
  const present = contentTerms(sentence).filter((term) => !STOPWORDS.has(term) && term.length >= 4 && term.length <= 26);
  if (!present.length) return null;
  const unique = [...new Set(present)];
  const pair = (term) => terms.get(term) || { rank: 99, count: 1 };
  const conceptHit = concepts.find((concept) => {
    const single = String(concept).trim();
    return single.length <= 40 && termMatches(single, sentence);
  });
  if (conceptHit) {
    const match = sentence.match(new RegExp(escapeRegExp(conceptHit), 'i'));
    return { term: conceptHit, display: match ? match[0] : conceptHit, concept: conceptHit };
  }
  if (difficulty === 'easy') {
    const sorted = unique.sort((a, b) => pair(b).count - pair(a).count);
    const pick = sorted[0];
    return pick ? { term: pick, display: matchCase(sentence, pick), concept: pick } : null;
  }
  if (difficulty === 'hard') {
    const sorted = unique
      .filter((term) => pair(term).count <= 12)
      .sort((a, b) => pair(b).rank - pair(a).rank);
    const pick = sorted[0] || unique[0];
    return pick ? { term: pick, display: matchCase(sentence, pick), concept: pick } : null;
  }
  const mid = unique.sort((a, b) => pair(a).rank - pair(b).rank);
  const pick = mid[Math.min(mid.length - 1, Math.floor(mid.length / 2))];
  return pick ? { term: pick, display: matchCase(sentence, pick), concept: pick } : null;
}

function matchCase(sentence, term) {
  const match = sentence.match(new RegExp(`\\b${escapeRegExp(term)}\\b`, 'i'));
  return match ? match[0] : term;
}

function distractorsFor({ sentence, target, terms, difficulty, rng }) {
  const inSentence = new Set(contentTerms(sentence));
  const pool = [...terms.entries()]
    .filter(([term]) => term !== target.term && !inSentence.has(term) && term.length >= 4 && term.length <= 26)
    .map(([term, info]) => ({ term, rank: info.rank, count: info.count }));
  const lengthLo = target.term.length * (difficulty === 'easy' ? 0.4 : 0.7);
  const lengthHi = target.term.length * (difficulty === 'easy' ? 2.4 : 1.45);
  const compatible = pool.filter((entry) => entry.term.length >= lengthLo && entry.term.length <= lengthHi);
  const source = compatible.length >= 3 ? compatible : pool;
  const shuffled = shuffle(source, rng);
  const picked = [];
  const seen = new Set([target.term.toLowerCase()]);
  for (const entry of shuffled) {
    if (seen.has(entry.term.toLowerCase())) continue;
    seen.add(entry.term.toLowerCase());
    picked.push(entry.term);
    if (picked.length === 3) break;
  }
  return picked;
}

function buildQuestion({ db, candidate, difficulty, rng, termCache }) {
  const terms = termCache.get(candidate.bookId) || docTermRanks(db, candidate.bookId);
  termCache.set(candidate.bookId, terms);
  const target = chooseTarget(candidate.text, candidate.concepts || [], terms, difficulty);
  if (!target) return null;
  const kind = candidate.forcedKind || null;
  const sourceLabel = `${candidate.bookTitle} · p.${candidate.page}`;

  if (kind === 'short' || kind === 'explain') {
    if (candidate.text.length < 50) return null;
    const rubric = [...new Set(contentTerms(candidate.text))]
      .filter((term) => !STOPWORDS.has(term) && term.length >= 4)
      .slice(0, 6);
    if (kind === 'short') {
      return {
        bookId: candidate.bookId,
        page: candidate.page,
        kind: 'short',
        difficulty,
        prompt: `In your own words, what does ${candidate.bookTitle} (p. ${candidate.page}) state about ${target.display}?`,
        answer: candidate.text,
        choices: null,
        rubric,
        evidenceQuote: candidate.text,
        concept: target.concept,
        source: candidate.source,
        sourceLabel
      };
    }
    return {
      bookId: candidate.bookId,
      page: candidate.page,
      kind: 'explain',
      difficulty,
      prompt: `Explain ${target.display} as it is used in ${candidate.bookTitle} (p. ${candidate.page}).`,
      answer: candidate.text,
      choices: null,
      rubric,
      evidenceQuote: candidate.text,
      concept: target.concept,
      source: candidate.source,
      sourceLabel
    };
  }

  const blanked = candidate.text.replace(new RegExp(escapeRegExp(target.display), 'i'), '________');
  if (blanked === candidate.text) return null;
  const distractors = distractorsFor({ sentence: candidate.text, target, terms, difficulty, rng });
  if (distractors.length < 3) return null;
  const choices = shuffle([target.display, ...distractors], rng);
  return {
    bookId: candidate.bookId,
    page: candidate.page,
    kind: 'mcq',
    difficulty,
    prompt: `Which term completes this passage?\n\n“${blanked}”`,
    answer: target.display,
    choices,
    rubric: null,
    evidenceQuote: candidate.text,
    concept: target.concept,
    source: candidate.source,
    sourceLabel
  };
}

function publicQuestion(row, total, answered) {
  return {
    id: Number(row.id),
    ordinal: Number(row.ordinal),
    bookId: row.book_id == null ? null : Number(row.book_id),
    page: row.page == null ? null : Number(row.page),
    kind: row.kind,
    difficulty: row.difficulty,
    prompt: row.prompt,
    choices: parseJson(row.choices_json, null),
    source: row.source,
    sourceLabel: row.source_label,
    total,
    answered,
    // The answer and the evidence sentence are withheld until the reader answers,
    // so the quiz cannot be read off the screen.
    revealed: false
  };
}

function resolveScope(db, models, { mode, bookIds, subject, folderId, highlightReader }) {
  const byId = new Map(models.map((model) => [model.id, model]));
  let selected = [];
  if (Array.isArray(bookIds) && bookIds.length) {
    selected = bookIds.map((id) => byId.get(Number(id))).filter(Boolean);
  }
  if (mode === 'collection' && folderId != null) {
    const rows = all(db, 'SELECT id FROM books WHERE folder_id = ?', [Number(folderId)]);
    const ids = new Set(rows.map((row) => Number(row.id)));
    selected = models.filter((model) => ids.has(model.id));
  }
  if (mode === 'subject' && subject) {
    const needle = slug(subject);
    selected = models.filter((model) =>
      [...model.disciplines, ...model.subtopics, ...model.concepts].some((tag) => slug(tag.label) === needle)
    );
  }
  if (!selected.length) selected = models.filter((model) => model.minutes > 0 || model.opened);
  if (!selected.length) selected = models.slice();

  if (mode === 'highlights') {
    selected = selected.filter((model) => (highlightReader && (highlightReader.get(model.id) || {}).highlights || []).length > 0);
  }
  if (mode === 'mixed') {
    // One or two documents per discipline, so a mixed quiz is actually mixed.
    const byDiscipline = new Map();
    for (const model of selected) {
      const key = model.disciplines[0] ? slug(model.disciplines[0].label) : 'general';
      if (!byDiscipline.has(key)) byDiscipline.set(key, []);
      byDiscipline.get(key).push(model);
    }
    const groups = [...byDiscipline.values()].sort((a, b) => b[0].minutes - a[0].minutes);
    const mixed = [];
    for (const group of groups.slice(0, 6)) {
      mixed.push(...group.slice(0, 2));
    }
    selected = mixed.length ? mixed : selected.slice(0, 6);
  }
  return selected.slice(0, 12);
}

function createSession(db, { mode, scope, difficulty, count, adaptive }) {
  const info = db.prepare(`
    INSERT INTO intelligence_quiz_sessions (mode, scope_json, difficulty, adaptive, question_count, state_json)
    VALUES (@mode, @scope, @difficulty, @adaptive, @count, '{}')
  `).run({
    mode: String(mode || 'mixed'),
    scope: JSON.stringify(scope),
    difficulty: DIFFICULTIES.includes(difficulty) ? difficulty : 'medium',
    adaptive: adaptive ? 1 : 0,
    count: clamp(Number(count) || 8, 1, 40)
  });
  const id = Number(info.lastInsertRowid);
  const session = db.prepare('SELECT * FROM intelligence_quiz_sessions WHERE id = ?').get(id);
  const bookIds = new Set(scope.bookIds || []);
  const books = modelsFor(db, [...bookIds]).map((row) => ({
    id: Number(row.id),
    title: row.title,
    concepts: parseConceptList(db, Number(row.id))
  }));
  return { session, books };
}

function parseConceptList(db, bookId) {
  const pub = get(db, 'SELECT topics FROM publication_meta WHERE book_id = ?', [bookId]);
  const meta = get(db, 'SELECT categories FROM paper_meta WHERE book_id = ?', [bookId]);
  const out = [];
  for (const value of [pub && pub.topics, meta && meta.categories]) {
    const list = parseJson(value, null);
    if (Array.isArray(list)) out.push(...list.filter((x) => typeof x === 'string'));
  }
  return [...new Set(out)].slice(0, 20);
}

function modelsFor(db, ids) {
  if (!ids.length) return [];
  const placeholders = ids.map(() => '?').join(',');
  return all(db, `SELECT id, title FROM books WHERE id IN (${placeholders})`, ids);
}

/**
 * Generate the next question for a session.
 * Returns null when the session has reached its question count.
 */
function nextQuestion({ db, sessionId, highlightReader, models = [] }) {
  const session = get(db, 'SELECT * FROM intelligence_quiz_sessions WHERE id = ?', [sessionId]);
  if (!session) throw new Error('Quiz session not found');
  const total = Number(session.question_count) || 0;
  const answered = Number(session.answered_count) || 0;
  if (answered >= total) return null;

  const scope = parseJson(session.scope_json, {}) || {};
  const state = parseJson(session.state_json, {}) || {};
  const used = new Set(state.usedHashes || []);
  const difficulty = session.adaptive ? session.difficulty : scope.difficulty || session.difficulty;
  const books = modelsFor(db, scope.bookIds || []);
  const withConcepts = books.map((row) => ({ id: Number(row.id), title: row.title, concepts: parseConceptList(db, Number(row.id)) }));
  const pool = buildPool({ db, books: withConcepts, difficulty, highlightReader });
  if (!pool.length) throw new Error('No readable page text is available for these documents yet. Open them once so Flipbook can index the text.');

  const rng = seededRandom(`${session.id}:${answered}:${difficulty}`);
  const available = pool.filter((candidate) => !used.has(hashString(`${candidate.bookId}:${candidate.page}:${candidate.text.slice(0, 60)}`)));
  const ordered = shuffle(available, rng).slice(0, 80).sort((a, b) => b.score - a.score);

  const kinds = Array.isArray(scope.kinds) && scope.kinds.length ? scope.kinds : KIND_CYCLE;
  const wantedKind = kinds[answered % kinds.length];
  const kindOrder = [...new Set([wantedKind, 'short', 'explain', 'mcq'].filter((kind) => kinds.includes(kind)))];
  const termCache = new Map();
  for (const candidate of ordered) {
    let attempt = null;
    for (const kind of kindOrder) {
      attempt = buildQuestion({
        db,
        candidate: { ...candidate, forcedKind: kind },
        difficulty,
        rng,
        termCache
      });
      if (attempt) break;
    }
    if (!attempt) continue;
    const hash = hashString(`${attempt.bookId}:${attempt.page}:${attempt.evidenceQuote.slice(0, 60)}`);
    if (used.has(hash)) continue;
    used.add(hash);
    const info = db.prepare(`
      INSERT INTO intelligence_quiz_questions
        (session_id, ordinal, book_id, page, kind, difficulty, prompt, answer, choices_json, rubric_json,
         evidence_quote, concept, source, source_label)
      VALUES (@session, @ordinal, @book, @page, @kind, @difficulty, @prompt, @answer, @choices, @rubric,
              @evidence, @concept, @source, @label)
    `).run({
      session: Number(sessionId),
      ordinal: answered,
      book: attempt.bookId,
      page: attempt.page,
      kind: attempt.kind,
      difficulty: attempt.difficulty,
      prompt: attempt.prompt,
      answer: attempt.answer,
      choices: attempt.choices ? JSON.stringify(attempt.choices) : null,
      rubric: attempt.rubric ? JSON.stringify(attempt.rubric) : null,
      evidence: attempt.evidenceQuote,
      concept: attempt.concept,
      source: attempt.source,
      label: attempt.sourceLabel
    });
    const questionId = Number(info.lastInsertRowid);
    state.usedHashes = [...used].slice(-400);
    db.prepare('UPDATE intelligence_quiz_sessions SET state_json = ? WHERE id = ?').run(JSON.stringify(state), Number(sessionId));
    const row = get(db, 'SELECT * FROM intelligence_quiz_questions WHERE id = ?', [questionId]);
    return {
      session: sessionView(session, { answered, total }),
      question: publicQuestion(row, total, answered)
    };
  }
  throw new Error('Could not generate a question from this material. Try a different document or difficulty.');
}

function sessionView(session, { answered = null, total = null } = {}) {
  return {
    id: Number(session.id),
    mode: session.mode,
    difficulty: DIFFICULTIES.includes(session.difficulty) ? session.difficulty : 'medium',
    adaptive: Boolean(session.adaptive),
    questionCount: total == null ? Number(session.question_count) : total,
    answeredCount: answered == null ? Number(session.answered_count) : answered,
    correctCount: Number(session.correct_count) || 0,
    score: session.score == null ? null : Number(session.score),
    createdAt: session.created_at,
    completedAt: session.completed_at
  };
}

function gradeFreeText(answer, response, rubric, difficulty) {
  const normalizedResponse = normalizeText(response);
  if (normalizedResponse.length < 8) return { correct: 0, coverage: 0 };
  const terms = Array.isArray(rubric) && rubric.length ? rubric : contentTerms(answer).slice(0, 5);
  if (!terms.length) return { correct: 0, coverage: 0 };
  let hit = 0;
  for (const term of terms) {
    const needle = normalizeText(term);
    if (needle && normalizedResponse.includes(needle)) hit += 1;
  }
  const coverage = hit / terms.length;
  return { correct: coverage >= (SHORT_THRESHOLD[difficulty] || 0.45) ? 1 : 0, coverage: round(coverage, 2) };
}

function answerQuestion({ db, sessionId, questionId, response, selfAssessed = null, latencyMs = null }) {
  const session = get(db, 'SELECT * FROM intelligence_quiz_sessions WHERE id = ?', [Number(sessionId)]);
  if (!session) throw new Error('Quiz session not found');
  const question = get(db, 'SELECT * FROM intelligence_quiz_questions WHERE id = ? AND session_id = ?', [Number(questionId), Number(sessionId)]);
  if (!question) throw new Error('Question not found in this session');

  let correct = 0;
  let coverage = null;
  if (question.kind === 'mcq') {
    correct = normalizeText(response) === normalizeText(question.answer) ? 1 : 0;
  } else if (question.kind === 'explain') {
    correct = selfAssessed === true ? 1 : 0;
  } else {
    const graded = gradeFreeText(question.answer, response, parseJson(question.rubric_json, []), question.difficulty);
    correct = graded.correct;
    coverage = graded.coverage;
  }

  const prior = get(db, 'SELECT * FROM intelligence_quiz_answers WHERE session_id = ? AND question_id = ?', [Number(sessionId), Number(questionId)]);
  if (!prior) {
    ensureSql(db, `
      INSERT INTO intelligence_quiz_answers (session_id, question_id, response, correct, self_assessed, latency_ms)
      VALUES (?, ?, ?, ?, ?, ?)
    `, [Number(sessionId), Number(questionId), String(response || '').slice(0, 4000), correct, selfAssessed == null ? null : selfAssessed ? 1 : 0, latencyMs == null ? null : Number(latencyMs)]);
  }

  const answeredRow = get(db, 'SELECT COUNT(*) AS n, COALESCE(SUM(correct), 0) AS c FROM intelligence_quiz_answers WHERE session_id = ?', [Number(sessionId)]);
  const answered = Number(answeredRow && answeredRow.n) || 0;
  const correctCount = Number(answeredRow && answeredRow.c) || 0;
  const total = Number(session.question_count) || 0;
  const finished = answered >= total;
  const score = answered ? round((correctCount / answered) * 100, 1) : null;

  let difficulty = session.difficulty;
  let state = parseJson(session.state_json, {}) || {};
  if (session.adaptive) {
    const streak = Number(state.streak) || 0;
    let index = difficultyIndex(difficulty);
    if (correct) {
      state.streak = streak + 1;
      if (state.streak >= 2) {
        index = Math.min(2, index + 1);
        state.streak = 0;
      }
    } else {
      state.streak = 0;
      index = Math.max(0, index - 1);
    }
    difficulty = DIFFICULTIES[index];
  }

  db.prepare(`
    UPDATE intelligence_quiz_sessions
    SET answered_count = ?, correct_count = ?, score = ?, difficulty = ?, state_json = ?,
        completed_at = CASE WHEN ? THEN datetime('now') ELSE completed_at END
    WHERE id = ?
  `).run(answered, correctCount, score, difficulty, JSON.stringify(state), finished ? 1 : 0, Number(sessionId));

  trackGap(db, question, correct, Number(sessionId));

  return {
    correct: Boolean(correct),
    correctAnswer: question.answer,
    coverage,
    evidence: {
      quote: question.evidence_quote,
      bookId: question.book_id == null ? null : Number(question.book_id),
      page: question.page == null ? null : Number(question.page),
      title: question.source_label,
      source: question.source
    },
    kind: question.kind,
    selfAssessed: question.kind === 'explain',
    session: sessionView({
      ...session,
      answered_count: answered,
      correct_count: correctCount,
      score,
      difficulty,
      completed_at: finished ? new Date().toISOString() : session.completed_at
    }, { answered, total }),
    finished
  };
}

function trackGap(db, question, correct, sessionId) {
  const label = String(question.concept || '').trim();
  if (!label) return;
  const key = slug(label);
  if (!key) return;
  const existing = get(db, 'SELECT * FROM intelligence_quiz_gaps WHERE concept = ?', [key]);
  const bookIds = new Set(existing ? parseJson(existing.book_ids, []) || [] : []);
  if (question.book_id != null) bookIds.add(Number(question.book_id));
  if (!existing) {
    ensureSql(db, `
      INSERT INTO intelligence_quiz_gaps (concept, concept_label, attempts, misses, last_missed_at, book_ids)
      VALUES (?, ?, 1, ?, ?, ?)
    `, [key, label, correct ? 0 : 1, correct ? null : new Date().toISOString(), JSON.stringify([...bookIds])]);
    return;
  }
  ensureSql(db, `
    UPDATE intelligence_quiz_gaps
    SET attempts = attempts + 1, misses = misses + ?, concept_label = ?,
        last_missed_at = CASE WHEN ? = 0 THEN ? ELSE last_missed_at END,
        book_ids = ?
    WHERE concept = ?
  `, [correct ? 0 : 1, label, correct ? 1 : 0, new Date().toISOString(), JSON.stringify([...bookIds]), key]);
  // A right answer does not erase the record that a concept was once missed;
  // gaps are a study aid, not a reputation.
  void sessionId;
}

function quizHistory(db, { limit = 20 } = {}) {
  const sessions = all(db, `
    SELECT * FROM intelligence_quiz_sessions
    ORDER BY created_at DESC, id DESC LIMIT ?
  `, [clamp(Number(limit) || 20, 1, 100)]);
  const gaps = all(db, `
    SELECT * FROM intelligence_quiz_gaps ORDER BY misses DESC, attempts DESC LIMIT 12
  `);
  return {
    sessions: sessions.map((row) => ({
      ...sessionView(row),
      mode: row.mode,
      scope: parseJson(row.scope_json, {}) || {}
    })),
    gaps: gaps.map((row) => ({
      concept: row.concept,
      label: row.concept_label,
      attempts: Number(row.attempts) || 0,
      misses: Number(row.misses) || 0,
      lastMissedAt: row.last_missed_at,
      bookIds: parseJson(row.book_ids, []) || []
    })),
    totals: {
      sessions: sessions.length,
      completed: sessions.filter((row) => row.completed_at).length,
      averageScore: average(sessions.filter((row) => row.score != null).map((row) => Number(row.score))),
      firstAt: sessions.length ? sessions[sessions.length - 1].created_at : null
    }
  };
}

function average(values) {
  if (!values.length) return null;
  return round(values.reduce((n, v) => n + v, 0) / values.length, 1);
}

function getSession(db, sessionId) {
  const session = get(db, 'SELECT * FROM intelligence_quiz_sessions WHERE id = ?', [Number(sessionId)]);
  if (!session) return null;
  const questions = all(db, 'SELECT * FROM intelligence_quiz_questions WHERE session_id = ? ORDER BY ordinal ASC', [Number(sessionId)]);
  const answers = all(db, 'SELECT * FROM intelligence_quiz_answers WHERE session_id = ?', [Number(sessionId)]);
  const answerByQuestion = new Map(answers.map((row) => [Number(row.question_id), row]));
  return {
    ...sessionView(session),
    scope: parseJson(session.scope_json, {}) || {},
    questions: questions.map((row) => {
      const answered = answerByQuestion.get(Number(row.id));
      if (!answered) return publicQuestion(row, session.question_count, session.answered_count);
      return {
        ...publicQuestion(row, session.question_count, session.answered_count),
        revealed: true,
        response: answered.response,
        correct: Boolean(answered.correct),
        correctAnswer: row.answer,
        evidence: {
          quote: row.evidence_quote,
          bookId: row.book_id == null ? null : Number(row.book_id),
          page: row.page == null ? null : Number(row.page),
          title: row.source_label
        }
      };
    })
  };
}

function clearPoolCache(db) {
  if (db) poolCaches.delete(db);
}

module.exports = {
  DIFFICULTIES,
  KIND_DEFAULT: KIND_CYCLE,
  resolveScope,
  createSession,
  nextQuestion,
  answerQuestion,
  getSession,
  quizHistory,
  clearPoolCache,
  normalizeText,
  gradeFreeText
};
