/* ============================================================================
   Feature 27 — Intelligent Examination Engine.

   Grounding-first examination generation, grading and reporting for Batch 3.
   Every question inserted here is either an already-grounded learn3_questions
   row or an extractive question whose answer is a verbatim term from a cited
   passage. No answer is invented; free-text answers are never given a
   confident automated score. All SQL goes through the injected store helpers.
   ========================================================================== */
'use strict';

const EXTRACTIVE_TYPES = ['short_answer', 'definition_recall', 'conceptual'];
const EXACT_TYPES = new Set(['multiple_choice', 'true_false', 'match']);
const NUMERIC_TYPES = new Set(['numerical', 'mathematical']);
const FORMULA_TYPES = new Set(['formula_recall']);
const FREE_REASON = 'Automated evaluation cannot reliably verify this free-text answer';
const DIFFICULTY_TARGET = Object.freeze({ easy: 0.25, medium: 0.5, hard: 0.75 });
const STOP_WORDS = new Set([
  'the', 'and', 'for', 'with', 'from', 'that', 'this', 'into', 'are', 'was', 'were', 'how',
  'what', 'why', 'when', 'your', 'about', 'level', 'learn', 'learning', 'course', 'subject',
  'citation', 'passage', 'missing', 'term', 'source', 'states', 'state', 'complete', 'extract'
]);

function asId(value, field) {
  if (typeof value === "string" && value.trim() && !/^\d+$/.test(value.trim())) return value.trim();
  return c.id(value, field);
}

function createExamEngine({ db, contracts, grounding, store, now = () => new Date(), ai = null } = {}) {
  if (!db || typeof db.prepare !== 'function') throw new Error('createExamEngine needs a database');
  if (!contracts || !grounding || !store) throw new Error('createExamEngine needs contracts, grounding and store');

  const c = contracts;
  void ai; // Generation is strictly extractive; no model call is permitted here.

  const KEYS = c.SCHEMA_KEYS || {};
  const examsTable = KEYS.exams || 'learn3_exams';
  const examQuestionsTable = KEYS.exam_questions || 'learn3_exam_questions';
  const questionsTable = KEYS.questions || 'learn3_questions';
  const coursesTable = KEYS.courses || 'learn3_courses';
  const modulesTable = KEYS.modules || 'learn3_modules';

  /* ---------------------------------------------------------------- helpers */

  function toIso(value, fallback = null) {
    try {
      if (value == null || value === '') return fallback;
      const source = typeof value === 'function' ? value() : value;
      return c.nowIso(source);
    } catch (_) {
      return fallback;
    }
  }

  function norm(value) {
    if (typeof grounding.normalise === 'function') return grounding.normalise(value);
    return String(value == null ? '' : value)
      .toLowerCase().normalize('NFKD').replace(/[\u0300-\u036f]/g, '')
      .replace(/[^a-z0-9\s]/g, ' ').replace(/\s+/g, ' ').trim();
  }

  function wordTokens(value, limit = 32) {
    if (typeof grounding.tokens === 'function') return grounding.tokens(value, limit);
    return [...new Set(norm(value).split(' ').filter((t) => t.length > 2))].slice(0, limit);
  }

  function toResponseString(value) {
    if (value == null) return '';
    if (typeof value === 'string') return value;
    if (typeof value === 'number' || typeof value === 'boolean') return String(value);
    try {
      return JSON.stringify(value);
    } catch (_) {
      return String(value);
    }
  }

  function round2(value) {
    return Math.round(Number(value) * 100) / 100;
  }

  function resolveCourse(value) {
    if (value == null || value === '') return null;
    const n = Number(value);
    if (!Number.isFinite(n) || n <= 0) return null;
    const rows = store.list(coursesTable, {
      where: 'course_id = ? OR id = ?', params: [n, n], order: 'id ASC', limit: 2
    });
    return rows.length ? rows[0] : null;
  }

  function parseConfig(row) {
    const raw = row && row.config_json;
    return raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : normaliseConfig({});
  }

  function penaltyFrom(config) {
    if (!config || !(config.negativeMarking === true || config.negativeMarking === 1)) return 0;
    const raw = config.penalty != null ? config.penalty
      : config.negativeMark != null ? config.negativeMark : config.negativeMarkingPenalty;
    const n = Number(raw);
    return Number.isFinite(n) && n > 0 ? n : 0.25;
  }

  /* ------------------------------------------------------------ config input */

  function normaliseWeights(input) {
    const out = {};
    if (!input || typeof input !== 'object' || Array.isArray(input)) return out;
    for (const [key, value] of Object.entries(input)) {
      const w = Number(value);
      const name = String(key).trim();
      if (name && Number.isFinite(w) && w > 0) out[name] = w;
    }
    return out;
  }

  function normaliseConfig(input = {}) {
    const raw = input && typeof input === 'object' && !Array.isArray(input) ? input : {};
    const asList = (value, max) => {
      const list = Array.isArray(value) ? value : (typeof value === 'string' ? value.split(',') : []);
      const out = [];
      for (const item of list) {
        const s = String(item == null ? '' : item).trim();
        if (s && !out.includes(s)) out.push(s);
        if (out.length >= max) break;
      }
      return out;
    };
    const bookIds = asList(raw.bookIds, 32).map(Number)
      .filter((n) => Number.isFinite(n) && n > 0).map((n) => Math.trunc(n));
    const countRaw = raw.count == null ? 12 : Number(raw.count);
    const durationRaw = raw.duration == null ? 0 : Number(raw.duration);
    const courseNumber = Number(raw.courseId);
    return {
      courseId: Number.isFinite(courseNumber) && courseNumber > 0 ? Math.trunc(courseNumber) : null,
      bookIds: [...new Set(bookIds)],
      topics: asList(raw.topics, 32),
      count: Math.trunc(c.clamp(countRaw, 0, 80)),
      duration: Math.trunc(c.clamp(durationRaw, 0, 10080)),
      difficulty: c.oneOf(raw.difficulty, c.DIFFICULTIES, 'difficulty', { fallback: 'medium' }),
      negativeMarking: c.bool(raw.negativeMarking),
      penalty: penaltyFrom({ negativeMarking: raw.negativeMarking, penalty: raw.penalty,
        negativeMark: raw.negativeMark, negativeMarkingPenalty: raw.negativeMarkingPenalty }),
      randomize: c.bool(raw.randomize),
      topicWeighting: normaliseWeights(raw.topicWeighting),
      formats: asList(raw.formats, 32).filter((t) => c.QUESTION_TYPES.includes(t))
    };
  }

  /* ----------------------------------------------------------- selection side */

  function groundedQuestion(question) {
    const refs = Array.isArray(question.sources_json) ? question.sources_json : [];
    if (!refs.length) return false;
    try {
      c.assertGrounded({ sources: refs });
      return true;
    } catch (_) {
      return false;
    }
  }

  function answerTraceable(question) {
    const answer = toResponseString(question.answer).trim();
    if (!answer) return false;
    const refs = Array.isArray(question.sources_json) ? question.sources_json : [];
    const haystack = norm(refs.map((ref) => ref && ref.quote ? ref.quote : '').join(' '));
    if (!haystack) return false;
    const answerTokens = wordTokens(answer, 12).filter((t) => t.length > 2);
    if (!answerTokens.length) return haystack.includes(norm(answer));
    const hits = answerTokens.filter((token) => haystack.includes(token)).length;
    return hits >= Math.max(1, Math.ceil(answerTokens.length / 3));
  }

  function matchesTopic(question, topics) {
    if (!topics.length) return true;
    const refs = Array.isArray(question.sources_json) ? question.sources_json : [];
    const haystack = norm([
      question.concept_key || '', question.prompt || '', question.answer || '',
      refs.map((ref) => ref && ref.quote ? ref.quote : '').join(' ')
    ].join(' '));
    return topics.some((topic) => {
      const key = norm(topic);
      return key.length > 0 && haystack.includes(key);
    });
  }

  function existingQuestions(config) {
    const params = [];
    const courseRow = config.courseId ? resolveCourse(config.courseId) : null;
    let sql = `SELECT q.* FROM ${questionsTable} q
               LEFT JOIN ${modulesTable} m ON m.id = q.module_id
               WHERE q.status = 'ready' AND q.verified = 1`;
    if (courseRow) {
      sql += ' AND m.course_id = ?';
      params.push(courseRow.id);
    }
    sql += ' ORDER BY q.id ASC LIMIT 1000';
    return store.many(sql, params).filter((question) => {
      if (config.formats.length && !config.formats.includes(String(question.type))) return false;
      if (!groundedQuestion(question) || !answerTraceable(question)) return false;
      return matchesTopic(question, config.topics);
    });
  }

  function byDifficulty(pool, config) {
    const target = DIFFICULTY_TARGET[config.difficulty];
    return pool.slice().sort((a, b) => {
      const da = Math.abs((Number(a.difficulty) || 0) - target);
      const db = Math.abs((Number(b.difficulty) || 0) - target);
      return da - db || (Number(a.id) - Number(b.id));
    });
  }

  function allocateWeighted(pool, config, count) {
    const weights = config.topicWeighting;
    const keys = Object.keys(weights);
    if (!keys.length || !count) return null;
    const buckets = new Map(keys.map((key) => [key, []]));
    const leftovers = [];
    for (const question of pool) {
      const key = keys.find((topic) => matchesTopic(question, [topic]));
      if (key) buckets.get(key).push(question);
      else leftovers.push(question);
    }
    const active = keys.filter((key) => buckets.get(key).length > 0);
    const total = active.reduce((sum, key) => sum + weights[key], 0);
    if (!total) return null;

    const quotas = active.map((key) => ({
      key,
      exact: (weights[key] / total) * count,
      floor: Math.floor((weights[key] / total) * count)
    }));
    let assigned = quotas.reduce((sum, entry) => sum + entry.floor, 0);
    const ranked = quotas.slice().sort((a, b) =>
      (b.exact - b.floor) - (a.exact - a.floor) || a.key.localeCompare(b.key));
    for (let i = 0; i < ranked.length && assigned < count; i += 1, assigned += 1) {
      ranked[i].floor += 1;
    }

    const selected = [];
    const taken = new Set();
    for (const entry of quotas) {
      for (const question of buckets.get(entry.key)) {
        if (selected.length >= entry.floor) break;
        if (taken.has(question.id)) continue;
        taken.add(question.id);
        selected.push(question);
      }
    }
    for (const question of leftovers.concat(pool)) {
      if (selected.length >= count) break;
      if (taken.has(question.id)) continue;
      taken.add(question.id);
      selected.push(question);
    }
    return selected.slice(0, count);
  }

  /* ------------------------------------------------------- extraction side */

  let conceptIndex = null;
  function conceptKeyFor(text, config) {
    if (!conceptIndex) {
      try {
        conceptIndex = grounding.bookConcepts({ db, bookIds: config.bookIds, limit: 200 }) || [];
      } catch (_) {
        conceptIndex = [];
      }
    }
    const haystack = norm(text);
    for (const concept of conceptIndex) {
      const key = norm(concept.key || '');
      const label = norm(concept.label || '');
      if (key && haystack.includes(key)) return concept.key;
      if (label && label.length > 3 && haystack.includes(label)) return concept.key;
    }
    return null;
  }

  function passagePool(config, needed) {
    const passages = [];
    const seen = new Set();
    const push = (passage) => {
      if (!passage || !passage.quote || seen.has(passage.passageId)) return;
      seen.add(passage.passageId);
      passages.push(passage);
    };
    const queries = config.topics.length ? config.topics : ['concepts facts definitions'];
    for (const query of queries) {
      try {
        for (const passage of grounding.search({
          db, query, bookIds: config.bookIds, limit: 50
        })) {
          push(passage);
        }
      } catch (_) {
        // An unavailable FTS index degrades to the book-passage path below.
      }
      if (passages.length >= needed * 3) break;
    }
    if (!passages.length) {
      let bookIds = config.bookIds.slice();
      if (!bookIds.length) {
        try {
          bookIds = grounding.libraryBooks({ db, limit: 20 }).map((book) => book.id);
        } catch (_) {
          bookIds = [];
        }
      }
      for (const bookId of bookIds) {
        try {
          for (const passage of grounding.bookPassages({ db, bookId, limit: 60 })) push(passage);
        } catch (_) {
          // Skip books whose text index is missing rather than invent content.
        }
        if (passages.length >= needed * 3) break;
      }
    }
    return passages;
  }

  function buildExtractive(passage, config, seen) {
    const quote = String(passage.quote || '').trim();
    if (quote.length < 60) return null;
    const sentences = quote.split(/(?<=[.!?])\s+|[\r\n]+/)
      .map((sentence) => sentence.trim())
      .filter((sentence) => sentence.length >= 60 && sentence.length <= 600);
    const sentence = (sentences[0] || quote.slice(0, 500)).trim();
    const candidates = sentence.match(/[A-Za-z][A-Za-z0-9-]{3,}/g) || [];
    const term = candidates
      .filter((word) => !STOP_WORDS.has(word.toLowerCase()))
      .sort((a, b) => b.length - a.length || a.localeCompare(b))[0];
    if (!term) return null;
    const escaped = term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const pattern = new RegExp(`\\b${escaped}\\b`, 'i');
    if (!pattern.test(sentence)) return null;

    const type = config.formats.find((format) => EXTRACTIVE_TYPES.includes(format)) || 'short_answer';
    if (config.formats.length && !EXTRACTIVE_TYPES.includes(type)) return null;
    const bookTitle = passage.bookTitle ? `"${passage.bookTitle}"` : 'the cited source';
    const blanked = sentence.replace(pattern, '______');
    const prompt = `From ${bookTitle} (p. ${passage.page}), complete the extract: "${blanked}"`;
    const answer = term;
    const solution = `The cited passage reads: "${sentence}" The missing term is "${term}".`;
    let source;
    try {
      source = c.sourceRef({ ...(passage.source || {}), quote: sentence.slice(0, 2000), kind: 'page' });
      c.assertGrounded({ sources: [source] });
    } catch (_) {
      return null;
    }
    const key = c.stableKey(prompt);
    if (seen.has(key)) return null;
    seen.add(key);
    return {
      concept_key: conceptKeyFor(`${term} ${sentence}`, config),
      type,
      difficulty: DIFFICULTY_TARGET[config.difficulty],
      prompt,
      answer,
      solution,
      sources_json: [source],
      verified: 1,
      status: 'ready'
    };
  }

  function generateMore(config, needed, seen) {
    const created = [];
    if (!needed) return created;
    for (const passage of passagePool(config, needed)) {
      if (created.length >= needed) break;
      const draft = buildExtractive(passage, config, seen);
      if (!draft) continue;
      const inserted = store.insert(questionsTable, draft);
      if (!inserted || inserted.id == null) continue;
      created.push({ ...draft, id: inserted.id });
    }
    return created;
  }

  /* --------------------------------------------------------------- grading */

  function canonicalAnswer(value, type) {
    let s = String(value == null ? '' : value)
      .trim().toLowerCase().replace(/\s+/g, ' ')
      .replace(/^["'“”‘’]+|["'“”‘’]+$/g, '').trim();
    if (type === 'true_false') {
      if (['yes', 't', '1'].includes(s)) s = 'true';
      else if (['no', 'f', '0'].includes(s)) s = 'false';
    } else if (type === 'match') {
      s = s.split(/[,;|]/).map((part) => part.trim()).filter(Boolean).sort().join('|');
    }
    return s;
  }

  function floatsIn(value) {
    const matches = String(value || '').match(/[-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?/g) || [];
    return matches.map(Number).filter((n) => Number.isFinite(n));
  }

  function numericEqual(actual, expected) {
    if (!expected.length || actual.length !== expected.length) return false;
    return expected.every((value, index) => {
      const tolerance = 1e-6 * Math.max(Math.abs(value), Math.abs(actual[index]), 1e-12);
      return Math.abs(actual[index] - value) <= tolerance;
    });
  }

  function formulaKey(value) {
    const symbols = String(value == null ? '' : value)
      .toLowerCase().match(/[a-z_][a-z0-9_]*|\d+(?:\.\d+)?|[+\-*/^=<>(),]/g) || [];
    return c.stableKey(c.canonicalJson(symbols.sort()));
  }

  function formulaEqual(actual, expected) {
    const expectedSymbols = String(expected || '')
      .match(/[a-z_][a-z0-9_]*|\d+(?:\.\d+)?|[+\-*/^=<>(),]/g) || [];
    if (!expectedSymbols.length || !String(actual || '').trim()) return false;
    return formulaKey(actual) === formulaKey(expected);
  }

  function gradeAnswer(question, response, config, penalty) {
    const answerText = toResponseString(response);
    const expected = question ? toResponseString(question.answer) : '';
    const type = question ? String(question.type || 'short_answer') : 'short_answer';
    const grade = {
      questionId: question ? question.id : null,
      response: response == null || response === '' ? null : answerText,
      marks: 0,
      verified: 0,
      verification: 'unverifiable',
      reason: null,
      keywordOverlap: null
    };
    if (!question) {
      grade.verification = 'failed';
      grade.reason = 'question not found';
      return grade;
    }

    const isExact = EXACT_TYPES.has(type);
    const isNumeric = NUMERIC_TYPES.has(type);
    const isFormula = FORMULA_TYPES.has(type);
    if (!isExact && !isNumeric && !isFormula) {
      const solution = toResponseString(question.solution || '');
      const solutionTokens = wordTokens(`${solution} ${expected}`, 32);
      const responseTokens = wordTokens(answerText, 32);
      const hits = solutionTokens.filter((token) => responseTokens.includes(token)).length;
      grade.keywordOverlap = solutionTokens.length
        ? round2(hits / solutionTokens.length) : 0;
      grade.verification = 'unverifiable';
      grade.reason = FREE_REASON;
      return grade;
    }

    let correct = false;
    if (isExact) {
      const actualCanonical = canonicalAnswer(answerText, type);
      correct = actualCanonical.length > 0 && actualCanonical === canonicalAnswer(expected, type);
    } else if (isNumeric) {
      correct = numericEqual(floatsIn(answerText), floatsIn(expected));
    } else if (isFormula) {
      correct = formulaEqual(answerText, expected);
    }
    grade.verified = correct ? 1 : 0;
    grade.marks = correct ? 1 : (config && config.negativeMarking ? -Math.abs(penalty) : 0);
    grade.verification = correct ? 'verified' : 'failed';
    if (!correct) grade.reason = 'response does not match the grounded answer';
    return grade;
  }

  function answerMap(answers) {
    const map = new Map();
    const put = (key, value) => {
      if (key == null || key === '') return;
      map.set(String(key), toResponseString(value));
    };
    if (Array.isArray(answers)) {
      for (const entry of answers) {
        if (!entry || typeof entry !== 'object') continue;
        put(entry.id != null ? entry.id : entry.questionId != null ? entry.questionId
          : entry.question_id != null ? entry.question_id : entry.qid,
        entry.response != null ? entry.response : entry.answer != null ? entry.answer
          : entry.value != null ? entry.value : entry.text);
      }
    } else if (answers && typeof answers === 'object') {
      for (const [key, value] of Object.entries(answers)) {
        if (value && typeof value === 'object' && !Array.isArray(value)) {
          if ('response' in value || 'answer' in value || 'value' in value) {
            put(key, value.response != null ? value.response
              : value.answer != null ? value.answer : value.value);
          } else if ('id' in value || 'questionId' in value) {
            put(value.id != null ? value.id : value.questionId,
              value.response != null ? value.response : value.answer);
          }
        } else {
          put(key, value);
        }
      }
    }
    return map;
  }

  /* ---------------------------------------------------------- shared views */

  function examQuestions(examId) {
    return store.list(examQuestionsTable, {
      where: 'exam_id = ?', params: [examId], order: 'order_index ASC, id ASC', limit: 1000
    });
  }

  function viewExam(row) {
    if (!row) return null;
    return {
      id: row.id,
      courseId: row.course_id == null ? null : Number(row.course_id),
      status: row.status,
      config: parseConfig(row),
      duration: Number(row.duration) || 0,
      score: Number(row.score) || 0,
      maxScore: Number(row.max_score) || 0,
      startedAt: row.started_at || null,
      completedAt: row.updated_at || null,
      createdAt: row.created_at || null
    };
  }

  function summary(row) {
    if (!row) return null;
    const score = Number(row.score) || 0;
    const maxScore = Number(row.max_score) || 0;
    return {
      id: row.id,
      courseId: row.course_id == null ? null : Number(row.course_id),
      status: row.status,
      score,
      maxScore,
      percentage: maxScore > 0 ? round2((score / maxScore) * 100) : 0,
      duration: Number(row.duration) || 0,
      startedAt: row.started_at || null,
      completedAt: row.updated_at || null,
      createdAt: row.created_at || null
    };
  }

  function publicQuestion(question, order, config) {
    return {
      id: question.id,
      order,
      type: question.type || 'short_answer',
      difficulty: Number(question.difficulty) || 0,
      prompt: question.prompt,
      formats: config.formats.length ? config.formats.slice() : [question.type || 'short_answer'],
      choices: []
    };
  }

  function difficultyBand(difficulty) {
    const value = Number(difficulty);
    if (!Number.isFinite(value)) return 'medium';
    return value < 0.34 ? 'easy' : value < 0.67 ? 'medium' : 'hard';
  }

  /* ----------------------------------------------------------- public API */

  function generate(input = {}) {
    const config = normaliseConfig(input);
    return store.transaction(() => {
      const courseRow = config.courseId ? resolveCourse(config.courseId) : null;
      const insertedExam = store.insert(examsTable, {
        course_id: courseRow ? courseRow.id : null,
        config_json: config,
        started_at: toIso(now(), toIso(new Date())),
        duration: config.duration,
        status: 'draft',
        score: 0,
        max_score: 0
      });
      const examId = insertedExam.id;

      const pool = byDifficulty(existingQuestions(config), config);
      const seen = new Set(pool.map((question) => c.stableKey(String(question.prompt || ''))));
      let selected = (allocateWeighted(pool, config, config.count) || pool).slice(0, config.count);
      const reused = selected.length;
      if (selected.length < config.count) {
        selected = selected.concat(generateMore(config, config.count - selected.length, seen));
      }
      if (config.randomize) {
        selected = selected.slice().sort((a, b) => {
          const keyA = c.stableKey(`${examId}:${a.id}`);
          const keyB = c.stableKey(`${examId}:${b.id}`);
          return keyA.localeCompare(keyB) || (Number(a.id) - Number(b.id));
        });
      }
      selected.forEach((question, index) => {
        store.insert(examQuestionsTable, {
          exam_id: examId,
          question_id: question.id == null ? null : String(question.id),
          order_index: index,
          response: null,
          marks: 0,
          verified: 0
        });
      });

      store.event('exam:generated', {
        examId,
        courseId: courseRow ? courseRow.id : null,
        questionCount: selected.length,
        reused,
        generated: selected.length - reused,
        shortfall: Math.max(0, config.count - selected.length)
      }, 'system');
      const updated = store.get(examsTable, examId);
      return {
        id: examId,
        exam: viewExam(updated),
        questions: selected.map((question, index) => publicQuestion(question, index, config)),
        reused,
        generated: selected.length - reused,
        shortfall: Math.max(0, config.count - selected.length)
      };
    });
  }

  function start(examId, opts = {}) {
    const eid = asId(examId, 'examId');
    const exam = store.get(examsTable, eid);
    if (!exam) throw new Error(`exam ${eid} not found`);
    if (exam.status === 'completed') throw new Error(`exam ${eid} is already completed`);
    const options = opts && typeof opts === 'object' ? opts : {};
    const startedAt = toIso(options.now == null ? now() : options.now, exam.started_at);
    store.update(examsTable, eid, { status: 'in_progress', started_at: startedAt });
    const updated = store.get(examsTable, eid);
    const config = parseConfig(updated);
    const questions = examQuestions(eid).map((link) => {
      const question = store.get(questionsTable, link.question_id);
      if (!question) return null;
      return publicQuestion(question, link.order_index, config);
    }).filter(Boolean);
    store.event('exam:started', { examId: eid, questionCount: questions.length }, 'system');
    return { id: eid, exam: viewExam(updated), questions };
  }

  function submit(attemptId, answers) {
    const eid = asId(attemptId, 'attemptId');
    const exam = store.get(examsTable, eid);
    if (!exam) throw new Error(`exam ${eid} not found`);
    if (exam.status !== 'in_progress' && exam.status !== 'draft') {
      throw new Error(`exam ${eid} cannot be submitted while status is ${exam.status}`);
    }
    const config = parseConfig(exam);
    const penalty = penaltyFrom(config);
    const responses = answerMap(answers);

    let score = 0;
    let verifiable = 0;
    for (const link of examQuestions(eid)) {
      const question = store.get(questionsTable, link.question_id);
      const response = responses.has(String(link.question_id))
        ? responses.get(String(link.question_id)) : '';
      const grade = gradeAnswer(question, response, config, penalty);
      store.update(examQuestionsTable, link.id, {
        response: grade.response,
        marks: grade.marks,
        verified: grade.verified
      });
      score += grade.marks;
      if (grade.verification !== 'unverifiable') verifiable += 1;
    }
    const maxScore = examQuestions(eid).length;
    const finishedAt = toIso(now(), exam.updated_at);
    store.update(examsTable, eid, {
      status: 'completed',
      score: round2(score),
      max_score: maxScore,
      started_at: exam.status === 'draft' ? finishedAt : exam.started_at
    });
    store.event('exam:submitted', {
      examId: eid,
      courseId: exam.course_id == null ? null : Number(exam.course_id),
      score: round2(score),
      maxScore,
      questionCount: maxScore,
      verifiableCount: verifiable,
      completedAt: finishedAt
    }, 'system');
    return result(eid);
  }

  function result(attemptId) {
    const eid = asId(attemptId, 'attemptId');
    const exam = store.get(examsTable, eid);
    if (!exam) throw new Error(`exam ${eid} not found`);
    const config = parseConfig(exam);
    const penalty = penaltyFrom(config);
    const byType = {};
    const byDifficulty = {};
    let verifiableCount = 0;
    let unverifiableCount = 0;

    const questions = examQuestions(eid).map((link) => {
      const question = store.get(questionsTable, link.question_id);
      const grade = gradeAnswer(question, link.response, config, penalty);
      const marks = Number(link.marks) || 0;
      if (grade.verification === 'unverifiable') unverifiableCount += 1;
      else verifiableCount += 1;
      const type = question ? String(question.type || 'short_answer') : 'unknown';
      const band = difficultyBand(question ? question.difficulty : null);
      if (!byType[type]) byType[type] = { count: 0, marks: 0, maxMarks: 0, verified: 0, unverifiable: 0 };
      if (!byDifficulty[band]) byDifficulty[band] = { count: 0, marks: 0, maxMarks: 0, verified: 0, unverifiable: 0 };
      for (const bucket of [byType[type], byDifficulty[band]]) {
        bucket.count += 1;
        bucket.marks += marks;
        bucket.maxMarks += 1;
        bucket.verified += grade.verification === 'verified' ? 1 : 0;
        bucket.unverifiable += grade.verification === 'unverifiable' ? 1 : 0;
      }
      return {
        id: link.question_id,
        examQuestionId: link.id,
        order: link.order_index,
        type,
        difficulty: question ? Number(question.difficulty) || 0 : 0,
        conceptKey: question ? question.concept_key || null : null,
        prompt: question ? question.prompt : null,
        response: link.response == null ? null : link.response,
        expected: question ? question.answer : null,
        solution: question ? question.solution : null,
        marks,
        verified: link.verified === 1 || link.verified === true ? 1 : 0,
        verification: grade.verification,
        reason: grade.reason,
        keywordOverlap: grade.keywordOverlap,
        sources: question && Array.isArray(question.sources_json) ? question.sources_json : []
      };
    });

    const conceptTotals = new Map();
    for (const question of questions) {
      if (!question.conceptKey) continue;
      const entry = conceptTotals.get(question.conceptKey) || { conceptKey: question.conceptKey, score: 0, maxScore: 0 };
      entry.score += question.marks;
      entry.maxScore += 1;
      conceptTotals.set(question.conceptKey, entry);
    }
    const weakConcepts = [...conceptTotals.values()]
      .map((entry) => ({ ...entry, ratio: entry.maxScore ? round2(entry.score / entry.maxScore) : 0 }))
      .filter((entry) => entry.ratio < 0.5)
      .sort((a, b) => a.ratio - b.ratio || a.conceptKey.localeCompare(b.conceptKey));

    const score = Number(exam.score) || 0;
    const maxScore = Number(exam.max_score) || questions.length;
    return {
      id: eid,
      status: exam.status,
      score,
      maxScore,
      percentage: maxScore > 0 ? round2((score / maxScore) * 100) : 0,
      duration: Number(exam.duration) || 0,
      startedAt: exam.started_at || null,
      completedAt: exam.updated_at || null,
      questions,
      analytics: { byType, byDifficulty, verifiableCount, unverifiableCount, weakConcepts }
    };
  }

  function history(opts = {}) {
    const options = opts && typeof opts === 'object' ? opts : {};
    const where = [];
    const params = [];
    if (options.examId != null) {
      where.push('id = ?');
      params.push(asId(options.examId, 'examId'));
    }
    if (options.courseId != null) {
      const row = resolveCourse(options.courseId);
      const n = Number(options.courseId);
      where.push('course_id = ?');
      params.push(row ? row.id : (Number.isFinite(n) ? n : -1));
    }
    if (options.status != null && options.status !== '') {
      where.push('status = ?');
      params.push(String(options.status));
    }
    const limit = Math.trunc(c.clamp(
      options.limit == null ? 50 : Number(options.limit), 1, 200
    ));
    return store.list(examsTable, {
      where: where.join(' AND '), params, order: 'id DESC', limit
    }).map(summary);
  }

  return { generate, start, submit, result, history };
}

module.exports = { createExamEngine };
