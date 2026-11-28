/* ============================================================================
   Batch 3 — Active Recall Generator (Feature 25).

   Grounding rule: every generated question is derived from a passage that the
   grounding adapter read out of an indexed book page, and its answer is a
   verbatim substring of that passage (compare_contrast concatenates two such
   substrings). NOTHING is inferred, paraphrased into a fact, or invented.
   `verified = 1` is set on generated rows ONLY for that reason: the answer is a
   verbatim source quote backed by a sourceRef, not because a model reviewed it.

   Distractors for multiple_choice come from OTHER grounded passages in the same
   book; true_false negates a term taken from the passage's own vocabulary.
   formula_recall / mathematical only run against already verified formula rows
   whose source quote contains the formula's LaTeX; otherwise they are skipped.

   No dependencies, no network, no eval / new Function. All SQL goes through
   the injected store helpers with bound parameters.
   ========================================================================== */

'use strict';

const DEFAULT_COUNT = 12;
const MAX_COUNT = 60;

const BASE_GENERATORS = Object.freeze([
  'flashcard',
  'definition_recall',
  'short_answer',
  'conceptual',
  'compare_contrast',
  'application',
  'multiple_choice',
  'true_false'
]);

const FORMULA_GENERATORS = Object.freeze(['formula_recall', 'mathematical']);

const QUESTION_COLUMNS = Object.freeze([
  'concept_key',
  'quiz_question_id',
  'module_id',
  'type',
  'difficulty',
  'prompt',
  'answer',
  'solution',
  'sources_json',
  'verified',
  'status'
]);

function createRecallEngine({ db, contracts, grounding, store, now = () => new Date(), ai = null } = {}) {
  if (!db) throw new Error('createRecallEngine needs a database');
  if (!contracts || !grounding || !store) {
    throw new Error('createRecallEngine needs contracts, grounding and store adapters');
  }
  // `ai` is accepted for interface parity only: this engine never calls a model.
  void ai;

  const iso = () => {
    const value = now() instanceof Date ? now() : new Date(now());
    return Number.isNaN(value.getTime()) ? new Date().toISOString() : value.toISOString();
  };

  // ---------------------------------------------------------------- helpers --

  function parseSources(value) {
    if (Array.isArray(value)) return value;
    if (typeof value !== 'string' || !value) return [];
    try {
      const parsed = JSON.parse(value);
      return Array.isArray(parsed) ? parsed : [];
    } catch (_) {
      return [];
    }
  }

  function mapQuestion(row) {
    if (!row) return null;
    const out = { ...row };
    out.id = row.id == null ? null : String(row.id);
    out.difficulty = Number(row.difficulty);
    out.verified = row.verified === 1 || row.verified === true ? 1 : 0;
    out.userCreated = row.user_created === 1 || row.user_created === true ? 1 : 0;
    out.sources = parseSources(row.sources_json);
    delete out.sources_json;
    delete out.user_created;
    return out;
  }

  function mapDeck(row) {
    if (!row) return null;
    const out = { ...row };
    out.id = row.id == null ? null : String(row.id);
    out.courseId = row.course_id == null ? null : String(row.course_id);
    out.config = parseSources(row.config_json);
    if (row.card_count != null) out.cardCount = Number(row.card_count);
    delete out.config_json;
    delete out.course_id;
    delete out.card_count;
    return out;
  }

  function validIds(value) {
    if (!Array.isArray(value)) return [];
    return [...new Set(value.map((v) => Number(v)).filter((n) => Number.isFinite(n) && n > 0))];
  }

  function validStrings(value) {
    if (!Array.isArray(value)) return [];
    return [...new Set(value.map((v) => String(v).trim()).filter(Boolean))];
  }

  function clamp01(value) {
    return contracts.clamp(Number(value), 0, 1);
  }

  function escapeRe(value) {
    return String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  }

  function sentences(text) {
    const parts = String(text || '').match(/[^.!?]+[.!?]?/g) || [];
    return parts.map((s) => s.trim()).filter((s) => s.length >= 24);
  }

  /** A verbatim excerpt: never rewrites, normalises whitespace or paraphrases. */
  function excerpt(passage, { min = 60, max = 1600 } = {}) {
    const quote = String(passage.quote || '').trim();
    for (const sentence of sentences(quote)) {
      if (sentence.length >= min) return sentence.slice(0, max);
    }
    return quote.slice(0, max);
  }

  function clauseCount(text) {
    const s = String(text || '');
    return (s.match(/[,;:\u2014]/g) || []).length + sentences(s).length;
  }

  function passageLabel(passage) {
    const len = String(passage.quote || '').length;
    if (len < 220 && clauseCount(passage.quote) <= 2) return 'easy';
    if (len < 640 && clauseCount(passage.quote) <= 4) return 'medium';
    return 'hard';
  }

  function scalarDifficulty(label, passage) {
    const base = label === 'easy' ? 0.22 : label === 'hard' ? 0.78 : 0.5;
    const length = String(passage && passage.quote ? passage.quote : '').length;
    const adjustment = contracts.clamp((length - 320) / 4000, -0.08, 0.12);
    return Math.round(clamp01(base + adjustment) * 1000) / 1000;
  }

  function frequency(passages) {
    const counts = new Map();
    for (const passage of passages) {
      for (const term of grounding.tokens(passage.quote, 12)) {
        counts.set(term, (counts.get(term) || 0) + 1);
      }
    }
    return counts;
  }

  function pickTerm(passage, label, counts, exclude = []) {
    const terms = grounding.tokens(passage.quote, 12)
      .filter((term) => term.length > 3 && !exclude.includes(term));
    if (!terms.length) return null;
    terms.sort((a, b) => {
      const fa = counts.get(a) || 1;
      const fb = counts.get(b) || 1;
      if (label === 'hard') return fa - fb || b.length - a.length;
      if (label === 'easy') return fb - fa || a.length - b.length;
      return Math.abs(fa - 3) - Math.abs(fb - 3) || a.length - b.length;
    });
    return terms[0];
  }

  function citation(passage) {
    const book = passage.bookTitle ? String(passage.bookTitle) : `book ${passage.bookId}`;
    return `${book}, page ${passage.page}`;
  }

  /** Source refs are revalidated by contracts; nothing here fabricates one. */
  function refs(...passages) {
    return passages.filter(Boolean).map((p) => p.source || contracts.sourceRef({
      bookId: p.bookId,
      chapter: p.chapter || null,
      page: p.page,
      quote: excerpt(p, { max: 2000 }),
      kind: 'page'
    }));
  }

  function question(shape, sourceRefs, label, passage) {
    const normalized = contracts.normalizeQuestion({
      id: contracts.makeId('question'),
      conceptId: shape.conceptKey || null,
      type: shape.type,
      prompt: shape.prompt,
      answer: shape.answer,
      explanation: shape.solution || null,
      difficulty: label,
      verification: 'verified',
      confidence: 1,
      tags: shape.conceptKey ? [shape.conceptKey] : [],
      options: shape.options || [],
      correctIndex: shape.correctIndex == null ? null : shape.correctIndex,
      sources: sourceRefs
    });
    // Guard before anything is persisted: absent or malformed sources throw.
    contracts.assertGrounded(normalized);
    return {
      id: normalized.id,
      conceptKey: shape.conceptKey || null,
      conceptId: normalized.conceptId,
      type: normalized.type,
      difficulty: scalarDifficulty(label, passage),
      prompt: normalized.prompt,
      answer: normalized.answer || shape.answer,
      solution: normalized.explanation || shape.solution || null,
      sources: normalized.sources,
      options: normalized.options,
      correctIndex: normalized.correctIndex,
      verified: true,
      userCreated: false,
      status: 'ready'
    };
  }

  // ------------------------------------------------------------- retrieval --

  function collectPassages(input) {
    const bookIds = validIds(input.bookIds);
    const keys = validStrings(input.conceptKeys);
    const found = [];

    if (keys.length) {
      for (const key of keys) {
        let query = key;
        try {
          const evidence = grounding.conceptEvidence({ db, conceptKey: key, limit: 5 });
          if (evidence && evidence.concept && evidence.concept.label) query = evidence.concept.label;
        } catch (_) {
          // Concept metadata is optional; the key itself is a usable query.
        }
        found.push(...grounding.search({ db, query, bookIds, limit: 40 }));
      }
    } else if (bookIds.length) {
      for (const bookId of bookIds) {
        found.push(...grounding.bookPassages({ db, bookId, limit: 60 }));
      }
    } else if (typeof grounding.libraryBooks === 'function') {
      for (const book of grounding.libraryBooks({ db, limit: 12 })) {
        found.push(...grounding.bookPassages({ db, bookId: book.id, limit: 40 }));
      }
    }

    const seen = new Set();
    const passages = [];
    for (const passage of found) {
      if (!passage || !passage.quote || !passage.passageId || seen.has(passage.passageId)) continue;
      seen.add(passage.passageId);
      passages.push({ ...passage, label: passageLabel(passage) });
    }
    return passages;
  }

  function conceptKeyFor(passage, input) {
    const keys = validStrings(input.conceptKeys);
    if (keys.length === 1) return keys[0];
    const terms = grounding.tokens(passage.quote, 6);
    return terms.length ? `${passage.bookId}:${terms[0]}` : `book:${passage.bookId}`;
  }

  function verifiedFormulaRows() {
    const rows = store.list('learn3_formulas', {
      where: 'verified = 1',
      params: [],
      order: 'id ASC',
      limit: 200
    });
    return rows.map((row) => ({ ...row, sources: parseSources(row.sources_json) }))
      .filter((row) => row.sources.length > 0 && row.latex);
  }

  function formulaPassage(row) {
    const source = row.sources.find((ref) => ref && ref.quote && String(ref.quote).includes(String(row.latex)));
    if (!source) return null;
    const quote = excerpt({ quote: source.quote }, { max: 1800 });
    if (!quote.includes(String(row.latex))) return null;
    return {
      bookId: source.bookId,
      bookTitle: null,
      chapter: source.chapter || null,
      page: source.page || 1,
      passageId: source.passageId || `formula:${row.id}`,
      quote,
      source,
      row,
      label: passageLabel({ quote })
    };
  }

  // ------------------------------------------------------------ generators --

  function generators(context) {
    const { input, passages, counts } = context;
    const termFor = (ctx) => (typeof ctx.termFor === 'function' ? ctx.termFor(ctx) : null);
    const sameBook = (passage) => passages.filter((p) => p.bookId === passage.bookId && p.passageId !== passage.passageId);
    const keyOf = (passage) => conceptKeyFor(passage, input);

    return {
      flashcard(ctx) {
        const term = termFor(ctx);
        return question({
          type: 'flashcard',
          conceptKey: keyOf(ctx.passage),
          prompt: `Recall what the text says about ${term || 'this topic'} in ${citation(ctx.passage)}.`,
          answer: excerpt(ctx.passage),
          solution: `Verbatim from ${citation(ctx.passage)}.`
        }, refs(ctx.passage), ctx.label, ctx.passage);
      },

      definition_recall(ctx) {
        const term = termFor(ctx);
        return question({
          type: 'definition_recall',
          conceptKey: keyOf(ctx.passage),
          prompt: `What definition does ${citation(ctx.passage)} give for ${term || 'this term'}?`,
          answer: excerpt(ctx.passage),
          solution: `Verbatim definition from ${citation(ctx.passage)}.`
        }, refs(ctx.passage), ctx.label, ctx.passage);
      },

      short_answer(ctx) {
        const term = termFor(ctx);
        return question({
          type: 'short_answer',
          conceptKey: keyOf(ctx.passage),
          prompt: `According to ${citation(ctx.passage)}, what is stated about ${term || 'the subject'}?`,
          answer: excerpt(ctx.passage),
          solution: `Answer quoted verbatim from ${citation(ctx.passage)}.`
        }, refs(ctx.passage), ctx.label, ctx.passage);
      },

      conceptual(ctx) {
        const term = termFor(ctx);
        return question({
          type: 'conceptual',
          conceptKey: keyOf(ctx.passage),
          prompt: `Explain the idea behind ${term || 'the concept'} using only the passage from ${citation(ctx.passage)}.`,
          answer: excerpt(ctx.passage),
          solution: `The passage itself is the answer: ${citation(ctx.passage)}.`
        }, refs(ctx.passage), ctx.label, ctx.passage);
      },

      compare_contrast(ctx) {
        const candidates = passages.filter((p) =>
          p.passageId !== ctx.passage.passageId &&
          (p.bookId !== ctx.passage.bookId || p.page !== ctx.passage.page));
        if (!candidates.length) return null;
        const other = candidates[ctx.index % candidates.length];
        const a = excerpt(ctx.passage, { max: 1400 });
        const b = excerpt(other, { max: 1400 });
        return question({
          type: 'compare_contrast',
          conceptKey: keyOf(ctx.passage),
          prompt: `Compare these two grounded passages — ${citation(ctx.passage)} and ${citation(other)}. What does each say?`,
          answer: `${a}\n---\n${b}`,
          solution: `Both halves are verbatim excerpts from ${citation(ctx.passage)} and ${citation(other)}.`
        }, refs(ctx.passage, other), ctx.label, ctx.passage);
      },

      application(ctx) {
        const term = termFor(ctx);
        return question({
          type: 'application',
          conceptKey: keyOf(ctx.passage),
          prompt: `Using the passage from ${citation(ctx.passage)}, state the rule or result involving ${term || 'this idea'}.`,
          answer: excerpt(ctx.passage),
          solution: `Verbatim from ${citation(ctx.passage)}; no external example was added.`
        }, refs(ctx.passage), ctx.label, ctx.passage);
      },

      multiple_choice(ctx) {
        const pool = sameBook(ctx.passage);
        if (!pool.length) return null;
        const correct = excerpt(ctx.passage, { max: 480 });
        const seed = Number(contracts.sha256(`${ctx.passage.passageId}:mc`).slice(0, 8)) || 0;
        const ordered = pool.slice().sort((a, b) =>
          Number(contracts.sha256(`${seed}:${a.passageId}`).slice(0, 8)) -
          Number(contracts.sha256(`${seed}:${b.passageId}`).slice(0, 8)));
        const distractors = [];
        for (const candidate of ordered) {
          const text = excerpt(candidate, { max: 480 });
          if (!text || text === correct || distractors.includes(text)) continue;
          distractors.push(text);
          if (distractors.length === 3) break;
        }
        if (!distractors.length) return null;
        const options = [correct, ...distractors];
        // Deterministic rotation: no shuffle randomness, no invented option text.
        const shift = seed % options.length;
        const rotated = options.slice(shift).concat(options.slice(0, shift));
        const correctIndex = rotated.indexOf(correct);
        const support = [ctx.passage, ...ordered.slice(0, distractors.length)];
        return question({
          type: 'multiple_choice',
          conceptKey: keyOf(ctx.passage),
          prompt: `Which statement is supported by ${citation(ctx.passage)}?`,
          answer: correct,
          solution: `Correct option is a verbatim quote; distractors are verbatim quotes from other pages of the same book.`,
          options: rotated,
          correctIndex
        }, refs(...support), ctx.label, ctx.passage);
      },

      true_false(ctx) {
        const statement = excerpt(ctx.passage, { max: 420 });
        const term = termFor(ctx);
        if (!term) return null;
        const pattern = new RegExp(`\\b${escapeRe(term)}\\b`, 'i');
        if (!pattern.test(statement)) return null;
        // Only passage vocabulary plus the logical operator "not" is introduced.
        const negated = statement.replace(pattern, `not ${term}`);
        return question({
          type: 'true_false',
          conceptKey: keyOf(ctx.passage),
          prompt: `True or false: ${negated}`,
          answer: statement,
          solution: `False. The verbatim passage states: ${statement}`
        }, refs(ctx.passage), ctx.label, ctx.passage);
      },

      formula_recall(ctx) {
        const row = ctx.formula;
        const passage = ctx.passage;
        if (!row || !passage) return null;
        return question({
          type: 'formula_recall',
          conceptKey: input.conceptKeys && input.conceptKeys.length ? input.conceptKeys[0] : `formula:${row.id}`,
          prompt: `State the formula recorded for ${row.name || row.title || 'this result'} in the cited source.`,
          answer: passage.quote,
          solution: `Formula ${row.latex} appears verbatim in the source quote.`
        }, refs(passage), ctx.label, passage);
      },

      mathematical(ctx) {
        const row = ctx.formula;
        const passage = ctx.passage;
        if (!row || !passage) return null;
        return question({
          type: 'mathematical',
          conceptKey: input.conceptKeys && input.conceptKeys.length ? input.conceptKeys[0] : `formula:${row.id}`,
          prompt: `Using only the cited source, reproduce the mathematical expression for ${row.name || row.title || 'this result'}.`,
          answer: passage.quote,
          solution: `The expression ${row.latex} is quoted verbatim from a verified formula source.`
        }, refs(passage), ctx.label, passage);
      }
    };
  }

  // --------------------------------------------------------------- generate --

  function generate(input = {}) {
    if (!input || typeof input !== 'object') throw new Error('generate expects an input object');
    const requested = Math.trunc(Number(input.count));
    const count = Number.isFinite(requested) ? contracts.clamp(requested, 1, MAX_COUNT) : DEFAULT_COUNT;
    const allowed = contracts.QUESTION_TYPES;
    const wanted = validStrings(input.types).filter((t) => allowed.includes(t));
    const formulaWanted = wanted.length
      ? wanted.filter((t) => FORMULA_GENERATORS.includes(t))
      : [];
    const types = wanted.length ? wanted.filter((t) => !FORMULA_GENERATORS.includes(t)) : BASE_GENERATORS.slice();
    const wantsFormulas = wanted.length ? formulaWanted.length > 0 : true;
    const passages = collectPassages(input);
    const counts = frequency(passages);
    const formulas = wantsFormulas ? verifiedFormulaRows().map(formulaPassage).filter(Boolean) : [];
    const gens = generators({ input, passages, counts, labelFor: passageLabel, termFor: () => null });

    const labelFor = (ctx) => {
      if (input.difficulty === 'easy' || input.difficulty === 'medium' || input.difficulty === 'hard') {
        return input.difficulty;
      }
      return ctx.passage ? ctx.passage.label : 'medium';
    };
    const termFor = (ctx) => pickTerm(ctx.passage, labelFor(ctx), counts);
    const produced = {};
    const seenPrompts = new Set();
    const out = [];

    const attempt = (type, ctx) => {
      if (out.length >= count || typeof gens[type] !== 'function') return;
      const built = gens[type]({ ...ctx, label: labelFor(ctx), termFor: () => termFor(ctx) });
      if (!built || !built.prompt) return;
      const hash = contracts.sha256(built.prompt);
      if (seenPrompts.has(hash)) return;
      contracts.assertGrounded(built);
      seenPrompts.add(hash);
      out.push(built);
      produced[type] = (produced[type] || 0) + 1;
    };

    // Round-robin over passages then types: a small request still spans types.
    for (let index = 0; index < passages.length && out.length < count; index += 1) {
      const passage = passages[index];
      for (const type of types) {
        attempt(type, { passage, index, formula: null });
        if (out.length >= count) break;
      }
    }

    for (let index = 0; index < formulas.length && out.length < count; index += 1) {
      const formula = formulas[index];
      const passage = formula.passage || formula;
      for (const type of (formulaWanted.length ? formulaWanted : FORMULA_GENERATORS)) {
        attempt(type, { passage, index, formula: formula.row || null });
        if (out.length >= count) break;
      }
    }

    const inserted = [];
    for (const q of out) {
      const at = iso();
      const result = store.insert('learn3_questions', {
        id: q.id,
        concept_key: q.conceptKey,
        quiz_question_id: null,
        module_id: input.moduleId == null ? null : String(input.moduleId),
        type: q.type,
        difficulty: q.difficulty,
        prompt: q.prompt,
        answer: q.answer,
        solution: q.solution,
        sources_json: JSON.stringify(q.sources),
        verified: 1,
        user_created: 0,
        status: 'ready',
        created_at: at,
        updated_at: at
      });
      inserted.push({ ...q, rowId: result.id });
    }

    const skipped = {};
    for (const type of [...types, ...(wantsFormulas ? FORMULA_GENERATORS : [])]) {
      if (!produced[type]) skipped[type] = 1;
    }

    return {
      generated: inserted,
      questions: inserted,
      generatedCount: inserted.length,
      count: inserted.length,
      requested: count,
      passagesUsed: passages.length,
      skipped,
      courseId: input.courseId == null ? null : String(input.courseId),
      moduleId: input.moduleId == null ? null : String(input.moduleId)
    };
  }

  // --------------------------------------------------------- CRUD on items --

  function list(opts = {}) {
    const where = [];
    const params = [];
    if (opts.deckId != null) {
      where.push('prompt IN (SELECT front FROM learn3_cards WHERE deck_id = ?)');
      params.push(String(opts.deckId));
    }
    if (opts.conceptId != null) where.push('concept_key = ?');
    if (opts.conceptKey != null && opts.conceptId == null) where.push('concept_key = ?');
    if (opts.type != null) where.push('type = ?');
    if (opts.verified != null) where.push('verified = ?');
    if (opts.conceptId != null) params.push(String(opts.conceptId));
    else if (opts.conceptKey != null) params.push(String(opts.conceptKey));
    if (opts.type != null) params.push(String(opts.type));
    if (opts.verified != null) params.push(opts.verified === true || opts.verified === 1 || opts.verified === '1' ? 1 : 0);

    const limit = contracts.clamp(Math.trunc(Number(opts.limit)) || 200, 1, 1000);
    const rows = store.list('learn3_questions', {
      where: where.join(' AND '),
      params,
      order: opts.order === 'prompt ASC' ? 'prompt ASC' : 'id ASC',
      limit
    });
    return rows.map(mapQuestion);
  }

  function create(input = {}) {
    if (!input || typeof input !== 'object') throw new Error('create expects an input object');
    if (!input.prompt || !String(input.prompt).trim()) throw new Error('create requires a non-empty prompt');
    const sources = contracts.sourceList(input.sources);
    contracts.assertGrounded({ sources });
    if (!sources.length) throw new Error('create requires non-empty grounded sources');

    const normalized = contracts.normalizeQuestion({
      id: input.id || contracts.makeId('question'),
      conceptId: input.conceptId || input.conceptKey || null,
      type: input.type || 'flashcard',
      prompt: input.prompt,
      answer: input.answer || null,
      explanation: input.solution || null,
      difficulty: contracts.DIFFICULTIES.includes(input.difficulty) ? input.difficulty : 'medium',
      verification: input.verification === 'verified' ? 'verified' : 'unverifiable',
      tags: input.tags || [],
      sources
    });
    const label = normalized.difficulty;
    const difficulty = input.difficulty != null && Number.isFinite(Number(input.difficulty)) &&
      Number(input.difficulty) >= 0 && Number(input.difficulty) <= 1
      ? clamp01(Number(input.difficulty))
      : scalarDifficulty(label, { quote: normalized.answer || normalized.prompt });
    const verified = input.verified != null
      ? (input.verified === true || input.verified === 1 || input.verified === '1' ? 1 : 0)
      : (normalized.verification === 'verified' ? 1 : 0);
    const at = iso();
    store.insert('learn3_questions', {
      id: normalized.id,
      concept_key: normalized.conceptId || null,
      quiz_question_id: input.quizQuestionId == null ? null : String(input.quizQuestionId),
      module_id: input.moduleId == null ? null : String(input.moduleId),
      type: normalized.type,
      difficulty,
      prompt: normalized.prompt,
      answer: normalized.answer || null,
      solution: normalized.explanation || null,
      sources_json: JSON.stringify(normalized.sources),
      verified,
      user_created: 1,
      status: input.status || 'ready',
      created_at: at,
      updated_at: at
    });
    return mapQuestion(store.get('learn3_questions', normalized.id));
  }

  function update(id, patch = {}) {
    const current = store.get('learn3_questions', String(id));
    if (!current) return null;
    const allowed = {};
    for (const key of QUESTION_COLUMNS) {
      if (Object.prototype.hasOwnProperty.call(patch, key)) allowed[key] = patch[key];
    }
    // A user-authored question keeps its authorship; it is never silently
    // converted into generated content (or vice versa).
    delete allowed.user_created;
    if (current.user_created === 1 || current.user_created === true) {
      delete allowed.verified;
    }
    if (allowed.sources_json != null) {
      const checked = contracts.sourceList(parseSources(allowed.sources_json));
      contracts.assertGrounded({ sources: checked });
      allowed.sources_json = JSON.stringify(checked);
    }
    if (allowed.difficulty != null) {
      allowed.difficulty = clamp01(Number(allowed.difficulty));
    }
    if (keysOf(allowed).length) store.update('learn3_questions', String(id), allowed);
    return mapQuestion(store.get('learn3_questions', String(id)));
  }

  function keysOf(obj) {
    return Object.keys(obj);
  }

  function removeQuestion(id) {
    const existing = store.get('learn3_questions', String(id));
    const result = store.remove('learn3_questions', String(id));
    return { id: String(id), deleted: !!existing, changes: Number(result.changes || 0) };
  }

  // ------------------------------------------------------------------ decks --

  function createCard(deckId, question, at) {
    const result = store.insert('learn3_cards', {
      id: contracts.makeId('card'),
      deck_id: String(deckId),
      concept_key: question.concept_key || question.conceptKey || null,
      front: question.prompt,
      back: question.answer || '',
      type: question.type,
      sources_json: question.sources_json || JSON.stringify(parseSources(question.sources)),
      difficulty: Number(question.difficulty) || 0,
      status: 'ready',
      created_at: at,
      updated_at: at
    });
    return result.id;
  }

  function deckCreate(input = {}) {
    if (!input || typeof input !== 'object') throw new Error('deckCreate expects an input object');
    const title = contracts.text(input.title, { max: 200, required: true, field: 'title' });
    const at = iso();
    const deckId = input.id || contracts.makeId('deck');
    const result = store.insert('learn3_decks', {
      id: deckId,
      course_id: input.courseId == null ? null : String(input.courseId),
      title,
      description: contracts.text(input.description, { max: 2000, field: 'description' }),
      status: input.status || 'ready',
      config_json: JSON.stringify(input.config || {}),
      created_at: at,
      updated_at: at
    });
    const targetId = String(deckId);
    const questionIds = Array.isArray(input.questionIds) ? input.questionIds : [];
    for (const questionId of questionIds) {
      const question = store.get('learn3_questions', String(questionId));
      if (question) createCard(targetId, question, at);
    }
    const row = store.get('learn3_decks', targetId);
    const cards = store.list('learn3_cards', {
      where: 'deck_id = ?',
      params: [targetId],
      order: 'id ASC',
      limit: 1000
    });
    return { ...mapDeck(row), cards: cards.map(mapQuestion) };
  }

  function deckList(opts = {}) {
    const where = [];
    const params = [];
    if (opts.courseId != null) { where.push('d.course_id = ?'); params.push(String(opts.courseId)); }
    if (opts.status != null) { where.push('d.status = ?'); params.push(String(opts.status)); }
    const clause = where.length ? `WHERE ${where.join(' AND ')}` : '';
    const limit = contracts.clamp(Math.trunc(Number(opts.limit)) || 200, 1, 1000);
    return store.many(
      `SELECT d.*, (SELECT COUNT(*) FROM learn3_cards c WHERE c.deck_id = d.id) AS card_count
         FROM learn3_decks d ${clause}
        ORDER BY d.id ASC LIMIT ?`,
      [...params, limit]
    ).map(mapDeck);
  }

  function deckExport(deckId, opts = {}) {
    const row = store.get('learn3_decks', String(deckId));
    if (!row) return null;
    const cards = store.list('learn3_cards', {
      where: 'deck_id = ?',
      params: [String(deckId)],
      order: 'id ASC',
      limit: 1000
    });
    const payload = {
      format: 'FLIPBOOK_LEARN3_DECK',
      version: '1.0.0',
      exportedAt: iso(),
      deck: mapDeck(row),
      cards: cards.map((card) => ({
        front: card.front,
        back: card.back,
        type: card.type,
        sources: parseSources(card.sources_json),
        difficulty: Number(card.difficulty) || 0
      })),
      ...(opts.format ? { requestedFormat: String(opts.format) } : {})
    };
    return { ...payload, checksum: contracts.sha256(contracts.canonicalJson(payload)) };
  }

  return {
    generate,
    list,
    update,
    delete: removeQuestion,
    create,
    deckCreate,
    deckList,
    deckExport
  };
}

module.exports = { createRecallEngine };
