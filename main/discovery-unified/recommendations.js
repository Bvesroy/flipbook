'use strict';

const base = require('./recommendations/index.js');

const STOPWORDS = new Set([
  'a', 'an', 'and', 'are', 'as', 'at', 'be', 'by', 'for', 'from', 'has',
  'in', 'is', 'it', 'its', 'of', 'on', 'or', 'that', 'the', 'to', 'was',
  'were', 'will', 'with', 'via', 'using', 'based', 'study', 'paper', 'article',
  'review', 'survey', 'analysis', 'approach', 'method', 'methods', 'introduction'
]);

function safeJsonParse(raw, fallback) {
  if (typeof raw !== 'string' || !raw.trim()) return fallback;
  try {
    return JSON.parse(raw);
  } catch (_) {
    return fallback;
  }
}

function tokenizeAcademyQuery(input) {
  const raw = String(input || '').toLowerCase();
  if (!raw) return [];
  const parts = raw.split(/[^a-z0-9]+/g);
  const out = [];
  const seen = new Set();
  for (const part of parts) {
    if (!part || part.length < 2) continue;
    if (STOPWORDS.has(part)) continue;
    if (!seen.has(part)) {
      seen.add(part);
      out.push(part);
    }
  }
  return out;
}

function hasAcademyTable(db) {
  if (!db || typeof db.prepare !== 'function') return false;
  try {
    const row = db
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'academy_courses'")
      .get();
    return Boolean(row);
  } catch (_) {
    return false;
  }
}

function collectQueryTokens({ query, keywords, subject, paper } = {}) {
  const pieces = [];
  if (typeof query === 'string') pieces.push(query);
  if (typeof subject === 'string') pieces.push(subject);
  if (Array.isArray(keywords)) {
    for (const k of keywords) {
      if (typeof k === 'string') pieces.push(k);
    }
  } else if (typeof keywords === 'string') {
    pieces.push(keywords);
  }
  if (paper && typeof paper === 'object') {
    if (paper.title) pieces.push(paper.title);
    if (paper.abstract) pieces.push(paper.abstract);
    if (Array.isArray(paper.keywords)) pieces.push(paper.keywords.join(' '));
    if (Array.isArray(paper.domains)) pieces.push(paper.domains.join(' '));
    if (Array.isArray(paper.concepts)) pieces.push(paper.concepts.join(' '));
  }
  return tokenizeAcademyQuery(pieces.join(' '));
}

function resolvePrerequisiteCourse(prereqLabel, allCourses) {
  const norm = String(prereqLabel || '').toLowerCase().trim();
  if (!norm) return null;
  const tokens = tokenizeAcademyQuery(norm);
  let best = null;
  let bestScore = 0;
  for (const c of allCourses) {
    const codeNorm = String(c.code || '').toLowerCase();
    const titleNorm = String(c.title || '').toLowerCase();
    if (codeNorm && (norm === codeNorm || norm.includes(codeNorm) || codeNorm.includes(norm))) {
      return { label: prereqLabel, courseId: c.id, code: c.code, title: c.title };
    }
    if (titleNorm && (norm.includes(titleNorm) || titleNorm.includes(norm))) {
      return { label: prereqLabel, courseId: c.id, code: c.code, title: c.title };
    }
    let hits = 0;
    for (const t of tokens) {
      if (titleNorm.includes(t) || String(c.subtopic || '').toLowerCase().includes(t)) {
        hits += 1;
      }
    }
    if (tokens.length > 0 && hits >= Math.min(2, tokens.length) && hits > bestScore) {
      bestScore = hits;
      best = { label: prereqLabel, courseId: c.id, code: c.code, title: c.title };
    }
  }
  return best || { label: prereqLabel, courseId: null, code: null, title: null };
}

/**
 * Matches active Discovery / Wikipedia / arXiv query or paper/topic keywords
 * against Academy courses and resolves their prerequisites.
 */
function matchAcademyCourses({ db, query = '', keywords = [], subject = '', paper = null, limit = 6 } = {}) {
  if (!hasAcademyTable(db)) {
    return { available: false, tokens: [], courses: [], prerequisites: [] };
  }

  const tokens = collectQueryTokens({ query, keywords, subject, paper });
  if (tokens.length === 0) {
    return { available: true, tokens: [], courses: [], prerequisites: [] };
  }

  const rows = db.prepare(`
    SELECT id, code, title, description, category, subtopic, instructor, institution,
           difficulty, duration_hours, lecture_count, prerequisites_json,
           learning_outcomes_json, rating
    FROM academy_courses
  `).all();

  const allCourses = rows.map((r) => ({
    id: r.id,
    code: r.code,
    title: r.title,
    description: r.description || '',
    category: r.category || 'cs',
    subtopic: r.subtopic || '',
    instructor: r.instructor || '',
    institution: r.institution || '',
    difficulty: r.difficulty || 'Introductory',
    durationHours: Number(r.duration_hours || 0),
    lectureCount: Number(r.lecture_count || 0),
    prerequisites: safeJsonParse(r.prerequisites_json, []),
    learningOutcomes: safeJsonParse(r.learning_outcomes_json, []),
    rating: Number(r.rating || 4.8)
  }));

  const maxResults = Math.max(1, Math.min(20, Number(limit) || 6));
  const scored = [];

  for (const c of allCourses) {
    const titleLower = c.title.toLowerCase();
    const subtopicLower = c.subtopic.toLowerCase();
    const categoryLower = c.category.toLowerCase();
    const codeLower = c.code.toLowerCase();
    const descLower = c.description.toLowerCase();
    const outcomesLower = c.learningOutcomes.join(' ').toLowerCase();

    let score = 0;
    const matchedTokens = [];
    for (const tok of tokens) {
      let tokScore = 0;
      if (codeLower.includes(tok)) tokScore += 6;
      if (titleLower.includes(tok)) tokScore += 5;
      if (subtopicLower.includes(tok)) tokScore += 4;
      if (categoryLower === tok || categoryLower.includes(tok)) tokScore += 3;
      if (outcomesLower.includes(tok)) tokScore += 2;
      if (descLower.includes(tok)) tokScore += 1.5;
      if (tokScore > 0) {
        score += tokScore;
        matchedTokens.push(tok);
      }
    }

    if (score > 0) {
      const resolvedPrerequisites = c.prerequisites.map((p) => resolvePrerequisiteCourse(p, allCourses));
      scored.push({
        id: c.id,
        code: c.code,
        title: c.title,
        institution: c.institution,
        instructor: c.instructor,
        category: c.category,
        subtopic: c.subtopic,
        difficulty: c.difficulty,
        durationHours: c.durationHours,
        lectureCount: c.lectureCount,
        rating: c.rating,
        score: Math.round(score * 10) / 10,
        matchedTokens,
        prerequisites: c.prerequisites,
        resolvedPrerequisites
      });
    }
  }

  scored.sort((a, b) => b.score - a.score || b.rating - a.rating);
  const courses = scored.slice(0, maxResults);

  const prereqMap = new Map();
  for (const c of courses) {
    for (const rp of c.resolvedPrerequisites) {
      const key = rp.courseId ? `course:${rp.courseId}` : `label:${rp.label.toLowerCase()}`;
      if (!prereqMap.has(key)) {
        prereqMap.set(key, {
          ...rp,
          forCourseIds: [c.id],
          forCourseCodes: [c.code]
        });
      } else {
        const entry = prereqMap.get(key);
        if (!entry.forCourseIds.includes(c.id)) {
          entry.forCourseIds.push(c.id);
          entry.forCourseCodes.push(c.code);
        }
      }
    }
  }

  return {
    available: true,
    tokens,
    courses,
    prerequisites: Array.from(prereqMap.values())
  };
}

module.exports = Object.assign({}, base, {
  matchAcademyCourses,
  tokenizeAcademyQuery
});
