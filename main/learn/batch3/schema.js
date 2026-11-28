/* ============================================================================
   Batch 3 Learn schema — additive learning layer.

   Contract (mirrors `main/learn/schema.js` house style):
     * Every statement is CREATE TABLE IF NOT EXISTS or CREATE INDEX IF NOT
       EXISTS. Nothing here ALTERs or DROPs an existing table, so a database
       written by an older build keeps working, and a database written by a
       newer build is ignored by an older one.
     * The version marker lives in its own meta table (`learn3_meta`, key
       `learn3.schema`). It is isolated from `learn.schema`'s `learn_meta`, from
       the Batch 1/2 markers in `library_state`, and from `PRAGMA user_version`,
       which `main/store.js` owns for its own migrations. No module bumps a
       counter it does not own.
     * Canonical records are referenced, never copied. A concept's identity is
       `ki_concepts.slug` (shared with `knowledge_concepts.slug`) and is stored
       here as `concept_key` — there is no second learn3 concept id and no
       copied label/kind/book metadata. Reader mastery state lives in
       `ki_mastery`; learn3_mastery holds only derived learning statistics.
       `learn3_courses.pathway_id` points at `knowledge_pathways.id` (steps stay
       in `knowledge_pathway_steps`); `learn3_questions.quiz_question_id` points
       at `intelligence_quiz_questions.id`.
     * No new table owns a PDF path, a book title, or a page image. Book
       references are ids only: `book_id INTEGER REFERENCES books(id)
       ON DELETE CASCADE`. Grounding passages are JSON text in `sources_json`
       (an array of {bookId, chapter, page, passageId, quote, kind}), never a
       duplicate of library metadata or `book_page_texts` rows.
     * Timestamps are TEXT NOT NULL DEFAULT (datetime('now')); flexible fields
       are JSON text; query-critical columns stay typed and indexed.
   ========================================================================== */

'use strict';

const SCHEMA_VERSION = 1;
const VERSION_KEY = 'learn3.schema';

const STATEMENTS = [
  `CREATE TABLE IF NOT EXISTS learn3_meta (
     key TEXT PRIMARY KEY,
     value TEXT NOT NULL
   )`,

  `CREATE TABLE IF NOT EXISTS learn3_courses (
     id TEXT PRIMARY KEY,
     course_id INTEGER NOT NULL REFERENCES learn_courses(id) ON DELETE CASCADE,
     pathway_id TEXT REFERENCES knowledge_pathways(id) ON DELETE SET NULL,
     title TEXT NOT NULL,
     objective TEXT,
     level TEXT NOT NULL DEFAULT 'beginner',
     status TEXT NOT NULL DEFAULT 'draft',
     version INTEGER NOT NULL DEFAULT 1,
     user_edited INTEGER NOT NULL DEFAULT 0 CHECK (user_edited IN (0, 1)),
     settings_json TEXT NOT NULL DEFAULT '{}',
     created_at TEXT NOT NULL DEFAULT (datetime('now')),
     updated_at TEXT NOT NULL DEFAULT (datetime('now')),
     UNIQUE (course_id)
   )`,
  `CREATE INDEX IF NOT EXISTS idx_learn3_courses_status ON learn3_courses(status, id)`,
  `CREATE INDEX IF NOT EXISTS idx_learn3_courses_level ON learn3_courses(level, id)`,
  `CREATE INDEX IF NOT EXISTS idx_learn3_courses_pathway ON learn3_courses(pathway_id)`,

  `CREATE TABLE IF NOT EXISTS learn3_modules (
     id TEXT PRIMARY KEY,
     course_id TEXT NOT NULL REFERENCES learn3_courses(id) ON DELETE CASCADE,
     title TEXT NOT NULL,
     objective TEXT,
     description TEXT,
     position INTEGER NOT NULL DEFAULT 0,
     status TEXT NOT NULL DEFAULT 'draft',
     version INTEGER NOT NULL DEFAULT 1,
     user_edited INTEGER NOT NULL DEFAULT 0 CHECK (user_edited IN (0, 1)),
     settings_json TEXT NOT NULL DEFAULT '{}',
     created_at TEXT NOT NULL DEFAULT (datetime('now')),
     updated_at TEXT NOT NULL DEFAULT (datetime('now'))
   )`,
  `CREATE INDEX IF NOT EXISTS idx_learn3_modules_course ON learn3_modules(course_id, position)`,
  `CREATE INDEX IF NOT EXISTS idx_learn3_modules_status ON learn3_modules(status, id)`,

  `CREATE TABLE IF NOT EXISTS learn3_chapters (
     id TEXT PRIMARY KEY,
     module_id TEXT NOT NULL REFERENCES learn3_modules(id) ON DELETE CASCADE,
     course_id TEXT REFERENCES learn3_courses(id) ON DELETE CASCADE,
     title TEXT NOT NULL,
     description TEXT,
     chapter_label TEXT,
     position INTEGER NOT NULL DEFAULT 0,
     status TEXT NOT NULL DEFAULT 'draft',
     sources_json TEXT NOT NULL DEFAULT '[]',
     created_at TEXT NOT NULL DEFAULT (datetime('now')),
     updated_at TEXT NOT NULL DEFAULT (datetime('now'))
   )`,
  `CREATE INDEX IF NOT EXISTS idx_learn3_chapters_module ON learn3_chapters(module_id, position)`,
  `CREATE INDEX IF NOT EXISTS idx_learn3_chapters_course ON learn3_chapters(course_id)`,

  `CREATE TABLE IF NOT EXISTS learn3_concepts (
     concept_key TEXT PRIMARY KEY REFERENCES ki_concepts(slug) ON DELETE CASCADE,
     module_id TEXT REFERENCES learn3_modules(id) ON DELETE CASCADE,
     chapter_id TEXT REFERENCES learn3_chapters(id) ON DELETE CASCADE,
     course_id TEXT REFERENCES learn3_courses(id) ON DELETE CASCADE,
     status TEXT NOT NULL DEFAULT 'draft',
     confidence REAL NOT NULL DEFAULT 0 CHECK (confidence >= 0 AND confidence <= 1),
     difficulty REAL NOT NULL DEFAULT 0 CHECK (difficulty >= 0 AND difficulty <= 1),
     prerequisites_json TEXT NOT NULL DEFAULT '[]',
     related_json TEXT NOT NULL DEFAULT '[]',
     sources_json TEXT NOT NULL DEFAULT '[]',
     created_at TEXT NOT NULL DEFAULT (datetime('now')),
     updated_at TEXT NOT NULL DEFAULT (datetime('now'))
   )`,
  `CREATE INDEX IF NOT EXISTS idx_learn3_concepts_key ON learn3_concepts(concept_key)`,
  `CREATE INDEX IF NOT EXISTS idx_learn3_concepts_module ON learn3_concepts(module_id, status)`,
  `CREATE INDEX IF NOT EXISTS idx_learn3_concepts_chapter ON learn3_concepts(chapter_id)`,
  `CREATE INDEX IF NOT EXISTS idx_learn3_concepts_course ON learn3_concepts(course_id)`,
  `CREATE INDEX IF NOT EXISTS idx_learn3_concepts_status_difficulty ON learn3_concepts(status, difficulty)`,

  `CREATE TABLE IF NOT EXISTS learn3_concept_prereqs (
     concept_key TEXT NOT NULL REFERENCES learn3_concepts(concept_key) ON DELETE CASCADE,
     prereq_key TEXT NOT NULL REFERENCES learn3_concepts(concept_key) ON DELETE CASCADE,
     strength REAL NOT NULL DEFAULT 1 CHECK (strength >= 0 AND strength <= 1),
     kind TEXT NOT NULL DEFAULT 'required',
     created_at TEXT NOT NULL DEFAULT (datetime('now')),
     PRIMARY KEY (concept_key, prereq_key),
     CHECK (concept_key <> prereq_key)
   )`,
  `CREATE INDEX IF NOT EXISTS idx_learn3_concept_prereqs_prereq ON learn3_concept_prereqs(prereq_key)`,

  `CREATE TABLE IF NOT EXISTS learn3_concept_sources (
     id TEXT PRIMARY KEY,
     concept_key TEXT NOT NULL REFERENCES learn3_concepts(concept_key) ON DELETE CASCADE,
     book_id INTEGER REFERENCES books(id) ON DELETE CASCADE,
     chapter TEXT,
     page INTEGER,
     passage_id TEXT,
     quote TEXT,
     kind TEXT NOT NULL DEFAULT 'concept',
     created_at TEXT NOT NULL DEFAULT (datetime('now'))
   )`,
  `CREATE INDEX IF NOT EXISTS idx_learn3_concept_sources_concept ON learn3_concept_sources(concept_key)`,
  `CREATE INDEX IF NOT EXISTS idx_learn3_concept_sources_book ON learn3_concept_sources(book_id)`,
  `CREATE INDEX IF NOT EXISTS idx_learn3_concept_sources_passage ON learn3_concept_sources(passage_id)`,

  `CREATE TABLE IF NOT EXISTS learn3_questions (
     id TEXT PRIMARY KEY,
     concept_key TEXT REFERENCES learn3_concepts(concept_key) ON DELETE CASCADE,
     quiz_question_id INTEGER REFERENCES intelligence_quiz_questions(id) ON DELETE SET NULL,
     module_id TEXT REFERENCES learn3_modules(id) ON DELETE CASCADE,
     type TEXT NOT NULL DEFAULT 'short_answer',
     difficulty REAL NOT NULL DEFAULT 0 CHECK (difficulty >= 0 AND difficulty <= 1),
     prompt TEXT NOT NULL,
     answer TEXT,
     solution TEXT,
     sources_json TEXT NOT NULL DEFAULT '[]',
     verified INTEGER NOT NULL DEFAULT 0 CHECK (verified IN (0, 1)),
     user_created INTEGER NOT NULL DEFAULT 0 CHECK (user_created IN (0, 1)),
     status TEXT NOT NULL DEFAULT 'draft',
     created_at TEXT NOT NULL DEFAULT (datetime('now')),
     updated_at TEXT NOT NULL DEFAULT (datetime('now'))
   )`,
  `CREATE INDEX IF NOT EXISTS idx_learn3_questions_concept ON learn3_questions(concept_key, status)`,
  `CREATE INDEX IF NOT EXISTS idx_learn3_questions_quiz_question ON learn3_questions(quiz_question_id)`,
  `CREATE INDEX IF NOT EXISTS idx_learn3_questions_type ON learn3_questions(type, difficulty)`,
  `CREATE INDEX IF NOT EXISTS idx_learn3_questions_verified ON learn3_questions(verified)`,

  `CREATE TABLE IF NOT EXISTS learn3_assessments (
     id TEXT PRIMARY KEY,
     course_id TEXT REFERENCES learn3_courses(id) ON DELETE CASCADE,
     concept_key TEXT REFERENCES learn3_concepts(concept_key) ON DELETE CASCADE,
     kind TEXT NOT NULL DEFAULT 'concept',
     status TEXT NOT NULL DEFAULT 'draft',
     config_json TEXT NOT NULL DEFAULT '{}',
     score REAL NOT NULL DEFAULT 0,
     max_score REAL NOT NULL DEFAULT 0,
     question_count INTEGER NOT NULL DEFAULT 0,
     created_at TEXT NOT NULL DEFAULT (datetime('now')),
     updated_at TEXT NOT NULL DEFAULT (datetime('now'))
   )`,
  `CREATE INDEX IF NOT EXISTS idx_learn3_assessments_course ON learn3_assessments(course_id, status)`,
  `CREATE INDEX IF NOT EXISTS idx_learn3_assessments_concept ON learn3_assessments(concept_key)`,

  `CREATE TABLE IF NOT EXISTS learn3_attempts (
     id TEXT PRIMARY KEY,
     assessment_id TEXT REFERENCES learn3_assessments(id) ON DELETE CASCADE,
     question_id TEXT REFERENCES learn3_questions(id) ON DELETE CASCADE,
     concept_key TEXT REFERENCES learn3_concepts(concept_key) ON DELETE CASCADE,
     answer TEXT,
     correctness REAL NOT NULL DEFAULT 0 CHECK (correctness >= 0 AND correctness <= 1),
     verified INTEGER NOT NULL DEFAULT 0 CHECK (verified IN (0, 1)),
     confidence_before REAL NOT NULL DEFAULT 0 CHECK (confidence_before >= 0 AND confidence_before <= 1),
     confidence_after REAL NOT NULL DEFAULT 0 CHECK (confidence_after >= 0 AND confidence_after <= 1),
     time_spent INTEGER NOT NULL DEFAULT 0,
     question_difficulty REAL NOT NULL DEFAULT 0 CHECK (question_difficulty >= 0 AND question_difficulty <= 1),
     created_at TEXT NOT NULL DEFAULT (datetime('now'))
   )`,
  `CREATE INDEX IF NOT EXISTS idx_learn3_attempts_assessment ON learn3_attempts(assessment_id)`,
  `CREATE INDEX IF NOT EXISTS idx_learn3_attempts_question ON learn3_attempts(question_id)`,
  `CREATE INDEX IF NOT EXISTS idx_learn3_attempts_concept ON learn3_attempts(concept_key)`,

  `CREATE TABLE IF NOT EXISTS learn3_mastery (
     id TEXT PRIMARY KEY,
     concept_key TEXT NOT NULL UNIQUE REFERENCES learn3_concepts(concept_key) ON DELETE CASCADE,
     state TEXT NOT NULL DEFAULT 'unseen',
     confidence REAL NOT NULL DEFAULT 0 CHECK (confidence >= 0 AND confidence <= 1),
     attempts_count INTEGER NOT NULL DEFAULT 0,
     correct_count INTEGER NOT NULL DEFAULT 0,
     incorrect_count INTEGER NOT NULL DEFAULT 0,
     review_count INTEGER NOT NULL DEFAULT 0,
     streak INTEGER NOT NULL DEFAULT 0,
     ease REAL NOT NULL DEFAULT 2.5,
     last_reviewed_at TEXT NOT NULL DEFAULT (datetime('now')),
     history_json TEXT NOT NULL DEFAULT '[]',
     created_at TEXT NOT NULL DEFAULT (datetime('now')),
     updated_at TEXT NOT NULL DEFAULT (datetime('now'))
   )`,
  `CREATE INDEX IF NOT EXISTS idx_learn3_mastery_state ON learn3_mastery(state, confidence)`,
  `CREATE INDEX IF NOT EXISTS idx_learn3_mastery_reviewed ON learn3_mastery(last_reviewed_at)`,

  `CREATE TABLE IF NOT EXISTS learn3_decks (
     id TEXT PRIMARY KEY,
     course_id TEXT REFERENCES learn3_courses(id) ON DELETE CASCADE,
     title TEXT NOT NULL,
     description TEXT,
     status TEXT NOT NULL DEFAULT 'active',
     config_json TEXT NOT NULL DEFAULT '{}',
     created_at TEXT NOT NULL DEFAULT (datetime('now')),
     updated_at TEXT NOT NULL DEFAULT (datetime('now'))
   )`,
  `CREATE INDEX IF NOT EXISTS idx_learn3_decks_course ON learn3_decks(course_id)`,
  `CREATE INDEX IF NOT EXISTS idx_learn3_decks_status ON learn3_decks(status, id)`,

  `CREATE TABLE IF NOT EXISTS learn3_cards (
     id TEXT PRIMARY KEY,
     deck_id TEXT NOT NULL REFERENCES learn3_decks(id) ON DELETE CASCADE,
     concept_key TEXT REFERENCES learn3_concepts(concept_key) ON DELETE CASCADE,
     front TEXT NOT NULL,
     back TEXT NOT NULL,
     type TEXT NOT NULL DEFAULT 'basic',
     sources_json TEXT NOT NULL DEFAULT '[]',
     difficulty REAL NOT NULL DEFAULT 0 CHECK (difficulty >= 0 AND difficulty <= 1),
     status TEXT NOT NULL DEFAULT 'active',
     created_at TEXT NOT NULL DEFAULT (datetime('now')),
     updated_at TEXT NOT NULL DEFAULT (datetime('now'))
   )`,
  `CREATE INDEX IF NOT EXISTS idx_learn3_cards_deck ON learn3_cards(deck_id, status)`,
  `CREATE INDEX IF NOT EXISTS idx_learn3_cards_concept ON learn3_cards(concept_key)`,
  `CREATE INDEX IF NOT EXISTS idx_learn3_cards_type ON learn3_cards(type)`,

  `CREATE TABLE IF NOT EXISTS learn3_reviews (
     id TEXT PRIMARY KEY,
     card_id TEXT NOT NULL REFERENCES learn3_cards(id) ON DELETE CASCADE,
     outcome TEXT NOT NULL,
     stability REAL NOT NULL DEFAULT 0,
     difficulty REAL NOT NULL DEFAULT 0 CHECK (difficulty >= 0 AND difficulty <= 1),
     elapsed INTEGER NOT NULL DEFAULT 0,
     scheduled_at TEXT NOT NULL DEFAULT (datetime('now')),
     fsrs_state_json TEXT NOT NULL DEFAULT '{}',
     created_at TEXT NOT NULL DEFAULT (datetime('now'))
   )`,
  `CREATE INDEX IF NOT EXISTS idx_learn3_reviews_card ON learn3_reviews(card_id, scheduled_at)`,
  `CREATE INDEX IF NOT EXISTS idx_learn3_reviews_scheduled ON learn3_reviews(scheduled_at)`,
  `CREATE INDEX IF NOT EXISTS idx_learn3_reviews_outcome ON learn3_reviews(outcome)`,

  `CREATE TABLE IF NOT EXISTS learn3_exams (
     id TEXT PRIMARY KEY,
     course_id TEXT REFERENCES learn3_courses(id) ON DELETE CASCADE,
     config_json TEXT NOT NULL DEFAULT '{}',
     started_at TEXT NOT NULL DEFAULT (datetime('now')),
     duration INTEGER NOT NULL DEFAULT 0,
     status TEXT NOT NULL DEFAULT 'draft',
     score REAL NOT NULL DEFAULT 0,
     max_score REAL NOT NULL DEFAULT 0,
     created_at TEXT NOT NULL DEFAULT (datetime('now')),
     updated_at TEXT NOT NULL DEFAULT (datetime('now'))
   )`,
  `CREATE INDEX IF NOT EXISTS idx_learn3_exams_course ON learn3_exams(course_id, status)`,
  `CREATE INDEX IF NOT EXISTS idx_learn3_exams_started ON learn3_exams(started_at)`,

  `CREATE TABLE IF NOT EXISTS learn3_exam_questions (
     id TEXT PRIMARY KEY,
     exam_id TEXT NOT NULL REFERENCES learn3_exams(id) ON DELETE CASCADE,
     question_id TEXT NOT NULL REFERENCES learn3_questions(id) ON DELETE CASCADE,
     order_index INTEGER NOT NULL DEFAULT 0,
     response TEXT,
     marks REAL NOT NULL DEFAULT 0,
     verified INTEGER NOT NULL DEFAULT 0 CHECK (verified IN (0, 1)),
     created_at TEXT NOT NULL DEFAULT (datetime('now')),
     UNIQUE (exam_id, question_id)
   )`,
  `CREATE INDEX IF NOT EXISTS idx_learn3_exam_questions_order ON learn3_exam_questions(exam_id, order_index)`,
  `CREATE INDEX IF NOT EXISTS idx_learn3_exam_questions_question ON learn3_exam_questions(question_id)`,

  `CREATE TABLE IF NOT EXISTS learn3_formulas (
     id TEXT PRIMARY KEY,
     concept_key TEXT REFERENCES learn3_concepts(concept_key) ON DELETE CASCADE,
     latex TEXT NOT NULL,
     name TEXT,
     variables_json TEXT NOT NULL DEFAULT '[]',
     units_json TEXT NOT NULL DEFAULT '[]',
     assumptions_json TEXT NOT NULL DEFAULT '[]',
     derivation_json TEXT NOT NULL DEFAULT '[]',
     sources_json TEXT NOT NULL DEFAULT '[]',
     verified INTEGER NOT NULL DEFAULT 0 CHECK (verified IN (0, 1)),
     created_at TEXT NOT NULL DEFAULT (datetime('now')),
     updated_at TEXT NOT NULL DEFAULT (datetime('now'))
   )`,
  `CREATE INDEX IF NOT EXISTS idx_learn3_formulas_concept ON learn3_formulas(concept_key)`,
  `CREATE INDEX IF NOT EXISTS idx_learn3_formulas_name ON learn3_formulas(name)`,
  `CREATE INDEX IF NOT EXISTS idx_learn3_formulas_verified ON learn3_formulas(verified)`,

  `CREATE TABLE IF NOT EXISTS learn3_visualizations (
     id TEXT PRIMARY KEY,
     concept_key TEXT REFERENCES learn3_concepts(concept_key) ON DELETE CASCADE,
     kind TEXT NOT NULL DEFAULT 'diagram',
     label TEXT,
     config_json TEXT NOT NULL DEFAULT '{}',
     sources_json TEXT NOT NULL DEFAULT '[]',
     created_at TEXT NOT NULL DEFAULT (datetime('now')),
     updated_at TEXT NOT NULL DEFAULT (datetime('now'))
   )`,
  `CREATE INDEX IF NOT EXISTS idx_learn3_visualizations_concept ON learn3_visualizations(concept_key, kind)`,
  `CREATE INDEX IF NOT EXISTS idx_learn3_visualizations_kind ON learn3_visualizations(kind)`,

  `CREATE TABLE IF NOT EXISTS learn3_roadmap_nodes (
     id TEXT PRIMARY KEY,
     course_id TEXT NOT NULL REFERENCES learn3_courses(id) ON DELETE CASCADE,
     node_type TEXT NOT NULL DEFAULT 'concept',
     parent_id TEXT REFERENCES learn3_roadmap_nodes(id) ON DELETE CASCADE,
     concept_key TEXT REFERENCES learn3_concepts(concept_key) ON DELETE CASCADE,
     position INTEGER NOT NULL DEFAULT 0,
     status TEXT NOT NULL DEFAULT 'planned',
     metadata_json TEXT NOT NULL DEFAULT '{}',
     created_at TEXT NOT NULL DEFAULT (datetime('now')),
     updated_at TEXT NOT NULL DEFAULT (datetime('now'))
   )`,
  `CREATE INDEX IF NOT EXISTS idx_learn3_roadmap_nodes_course ON learn3_roadmap_nodes(course_id, position)`,
  `CREATE INDEX IF NOT EXISTS idx_learn3_roadmap_nodes_parent ON learn3_roadmap_nodes(parent_id)`,
  `CREATE INDEX IF NOT EXISTS idx_learn3_roadmap_nodes_concept ON learn3_roadmap_nodes(concept_key)`,

  `CREATE TABLE IF NOT EXISTS learn3_roadmap_edges (
     id TEXT PRIMARY KEY,
     from_id TEXT NOT NULL REFERENCES learn3_roadmap_nodes(id) ON DELETE CASCADE,
     to_id TEXT NOT NULL REFERENCES learn3_roadmap_nodes(id) ON DELETE CASCADE,
     kind TEXT NOT NULL CHECK (kind IN ('required', 'optional')),
     created_at TEXT NOT NULL DEFAULT (datetime('now')),
     UNIQUE (from_id, to_id),
     CHECK (from_id <> to_id)
   )`,
  `CREATE INDEX IF NOT EXISTS idx_learn3_roadmap_edges_to ON learn3_roadmap_edges(to_id)`,
  `CREATE INDEX IF NOT EXISTS idx_learn3_roadmap_edges_kind ON learn3_roadmap_edges(kind, from_id)`,

  `CREATE TABLE IF NOT EXISTS learn3_events (
     id TEXT PRIMARY KEY,
     kind TEXT NOT NULL,
     payload_json TEXT NOT NULL DEFAULT '{}',
     actor TEXT NOT NULL DEFAULT 'system',
     created_at TEXT NOT NULL DEFAULT (datetime('now'))
   )`,
  `CREATE INDEX IF NOT EXISTS idx_learn3_events_kind ON learn3_events(kind, id)`,
  `CREATE INDEX IF NOT EXISTS idx_learn3_events_created ON learn3_events(created_at)`,
  `CREATE INDEX IF NOT EXISTS idx_learn3_events_actor ON learn3_events(actor)`,

  `CREATE TABLE IF NOT EXISTS learn3_settings (
     key TEXT PRIMARY KEY,
     value_json TEXT NOT NULL DEFAULT '{}',
     updated_at TEXT NOT NULL DEFAULT (datetime('now'))
   )`
];

const TABLES = [
  'learn3_meta',
  'learn3_courses',
  'learn3_modules',
  'learn3_chapters',
  'learn3_concepts',
  'learn3_concept_prereqs',
  'learn3_concept_sources',
  'learn3_questions',
  'learn3_assessments',
  'learn3_attempts',
  'learn3_mastery',
  'learn3_decks',
  'learn3_cards',
  'learn3_reviews',
  'learn3_exams',
  'learn3_exam_questions',
  'learn3_formulas',
  'learn3_visualizations',
  'learn3_roadmap_nodes',
  'learn3_roadmap_edges',
  'learn3_events',
  'learn3_settings'
];

/**
 * Run the Batch 3 Learn schema on a database. Idempotent: every statement is
 * `CREATE ... IF NOT EXISTS`, so this can run on every app start. The version
 * row is backfilled once and left alone afterwards.
 *
 * @param {import('better-sqlite3').Database} db
 * @returns {{ version: number, applied: number }}
 */
function ensureBatch3Schema(db) {
  if (!db) throw new Error('ensureBatch3Schema needs a database');
  for (const sql of STATEMENTS) db.exec(sql);
  const row = db.prepare('SELECT value FROM learn3_meta WHERE key = ?').get(VERSION_KEY);
  if (!row) {
    db.prepare('INSERT INTO learn3_meta (key, value) VALUES (?, ?)').run(VERSION_KEY, String(SCHEMA_VERSION));
  }
  return { version: SCHEMA_VERSION, applied: STATEMENTS.length };
}

module.exports = { SCHEMA_VERSION, VERSION_KEY, STATEMENTS, ensureBatch3Schema, TABLES };
