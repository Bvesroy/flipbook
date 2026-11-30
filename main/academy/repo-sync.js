/* ============================================================================
   Academy Repository Sync.

   Ports Corsoe's repoSync.ts to Node `fetch` with a 6.5s AbortController
   timeout across the 5 indexed GitHub raw READMEs, parsing & deduplicating
   newly discovered courses into `academy_courses`.
   ========================================================================== */

'use strict';

const CS_REPO_URL =
  'https://raw.githubusercontent.com/Developer-Y/cs-video-courses/master/README.md';
const MATH_REPO_URL =
  'https://raw.githubusercontent.com/Developer-Y/math-science-video-lectures/master/README.md';
const ZERO_TO_AI_REPO_URL =
  'https://raw.githubusercontent.com/PavanMudigonda/zero-to-ai/master/README.md';
const CIU_REPO_URL =
  'https://raw.githubusercontent.com/jwasham/coding-interview-university/main/README.md';
const AIFS_REPO_URL =
  'https://raw.githubusercontent.com/rohitg00/ai-engineering-from-scratch/main/README.md';

const SYNC_TIMEOUT_MS = 6500;
const MAX_COURSES_PER_REPO = 50;

const REPO_DEFINITIONS = [
  { id: 'cs-video-courses', name: 'CS Video Courses', url: CS_REPO_URL, parser: 'markdown' },
  {
    id: 'math-science-video-lectures',
    name: 'Math & Science Video Lectures',
    url: MATH_REPO_URL,
    parser: 'markdown',
  },
  { id: 'zero-to-ai', name: 'Zero to AI', url: ZERO_TO_AI_REPO_URL, parser: 'zero-to-ai' },
  {
    id: 'coding-interview-university',
    name: 'Coding Interview University',
    url: CIU_REPO_URL,
    parser: 'markdown',
  },
  {
    id: 'ai-engineering-from-scratch',
    name: 'AI Engineering from Scratch',
    url: AIFS_REPO_URL,
    parser: 'markdown',
  },
];

function normalizeTitle(title) {
  return String(title || '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

function normalizeUrl(url) {
  return String(url || '').trim().replace(/\/+$/, '').toLowerCase();
}

/**
 * Parses markdown lines from curated course repositories to extract course entries.
 */
function parseRepoMarkdown(markdown, repoSource, startOrder, existingCourses = []) {
  const discovered = [];
  const lines = String(markdown || '').split('\n');
  let currentSubtopic =
    repoSource === 'coding-interview-university'
      ? 'Algorithms & Interview Prep'
      : repoSource === 'ai-engineering-from-scratch'
        ? 'AI Engineering'
        : 'General Computing';
  let orderCounter = startOrder;

  const existingUrls = new Set(existingCourses.map((c) => normalizeUrl(c.sourceUrl)).filter(Boolean));
  const existingTitles = new Set(existingCourses.map((c) => normalizeTitle(c.title)).filter(Boolean));
  const existingIds = new Set(existingCourses.map((c) => c.id).filter(Boolean));

  for (const line of lines) {
    const trimmed = line.trim();

    if (trimmed.startsWith('## ') || trimmed.startsWith('### ')) {
      currentSubtopic =
        trimmed.replace(/^#+\s*/, '').replace(/\[.*?\]/g, '').trim() || currentSubtopic;
      continue;
    }

    if (trimmed.startsWith('[![') || trimmed.startsWith('![')) continue;

    const linkMatch = trimmed.match(/\[(.*?)\]\((https?:\/\/.*?)\)(.*)/);
    if (!linkMatch) continue;

    const rawTitle = linkMatch[1].trim();
    const sourceUrl = linkMatch[2].trim();
    const extraNotes = (linkMatch[3] || '').replace(/^[\s\-:]+/, '').trim();

    const lowerTitle = rawTitle.toLowerCase();
    if (
      rawTitle.startsWith('!') ||
      lowerTitle.includes('table of contents') ||
      lowerTitle.includes('license') ||
      lowerTitle.includes('contributing') ||
      lowerTitle.includes('donate') ||
      lowerTitle.includes('sponsor') ||
      lowerTitle.includes('translations') ||
      rawTitle.length < 4
    ) {
      continue;
    }

    const normUrl = normalizeUrl(sourceUrl);
    const normTitle = normalizeTitle(rawTitle);
    if ((normUrl && existingUrls.has(normUrl)) || (normTitle && existingTitles.has(normTitle))) {
      continue;
    }

    let institution = 'University / OpenCourseWare';
    if (rawTitle.includes('MIT') || extraNotes.includes('MIT')) institution = 'MIT';
    else if (rawTitle.includes('Stanford') || extraNotes.includes('Stanford'))
      institution = 'Stanford University';
    else if (rawTitle.includes('Harvard') || extraNotes.includes('Harvard'))
      institution = 'Harvard University';
    else if (rawTitle.includes('Berkeley') || extraNotes.includes('Berkeley'))
      institution = 'UC Berkeley';
    else if (rawTitle.includes('CMU') || extraNotes.includes('Carnegie Mellon'))
      institution = 'Carnegie Mellon';
    else if (rawTitle.includes('Caltech') || extraNotes.includes('Caltech'))
      institution = 'Caltech';
    else if (repoSource === 'coding-interview-university') institution = 'Coding Interview University';
    else if (repoSource === 'ai-engineering-from-scratch') institution = 'AI Engineering from Scratch';

    let category =
      repoSource === 'ai-engineering-from-scratch'
        ? 'ai'
        : repoSource === 'cs-video-courses' || repoSource === 'coding-interview-university'
          ? 'cs'
          : 'math';
    const lowerSub = currentSubtopic.toLowerCase();
    if (
      lowerSub.includes('ai') ||
      lowerSub.includes('machine learning') ||
      lowerSub.includes('neural') ||
      lowerSub.includes('vision') ||
      lowerSub.includes('nlp') ||
      lowerSub.includes('llm') ||
      lowerSub.includes('transformer')
    ) {
      category = 'ai';
    } else if (
      lowerSub.includes('physics') ||
      lowerSub.includes('mechanics') ||
      lowerSub.includes('quantum') ||
      lowerSub.includes('relativity') ||
      lowerSub.includes('cosmology')
    ) {
      category = 'physics';
    } else if (lowerSub.includes('chemistry') || lowerSub.includes('biology')) {
      category = 'chemistry';
    } else if (lowerSub.includes('robotics') || lowerSub.includes('control')) {
      category = 'robotics';
    } else if (lowerSub.includes('engineering') || lowerSub.includes('aerospace')) {
      category = 'engineering';
    } else if (
      lowerSub.includes('math') ||
      lowerSub.includes('calculus') ||
      lowerSub.includes('algebra')
    ) {
      category = 'math';
    }

    const codeMatch = rawTitle.match(/([A-Z0-9.\-]+\s+[0-9A-Z.\-]+|[0-9]+\.[0-9A-Z]+)/);
    const code = codeMatch ? codeMatch[0] : `${institution.slice(0, 3).toUpperCase()} ${orderCounter}`;

    orderCounter++;
    let id = `repo-${repoSource}-${orderCounter}`;
    while (existingIds.has(id)) {
      orderCounter++;
      id = `repo-${repoSource}-${orderCounter}`;
    }

    if (normUrl) existingUrls.add(normUrl);
    if (normTitle) existingTitles.add(normTitle);
    existingIds.add(id);

    const repoLabel =
      repoSource === 'cs-video-courses' || repoSource === 'math-science-video-lectures'
        ? `Developer-Y ${repoSource}`
        : repoSource;

    discovered.push({
      id,
      code,
      title: rawTitle,
      description: extraNotes
        ? `Curated resource indexed from the ${repoLabel} repository. Focuses on ${currentSubtopic}: ${extraNotes}.`
        : `Curated academic resource indexed from ${institution} for ${currentSubtopic}.`,
      category,
      subtopic: currentSubtopic,
      instructor: (extraNotes.split(/[,·-]/)[0] || '').trim() || `${institution} Faculty`,
      institution,
      platform:
        institution === 'MIT'
          ? 'MIT OCW'
          : institution.includes('Stanford')
            ? 'Stanford Online'
            : repoSource === 'coding-interview-university' || repoSource === 'ai-engineering-from-scratch'
              ? 'GitHub'
              : 'YouTube',
      difficulty: lowerSub.includes('intro')
        ? 'Introductory'
        : lowerSub.includes('advanced')
          ? 'Advanced'
          : 'Intermediate',
      durationHours: 30,
      lectureCount: 20,
      sourceUrl,
      thumbnailPattern:
        category === 'ai'
          ? 'ai-neural'
          : category === 'physics'
            ? 'quantum-wave'
            : category === 'math'
              ? 'linear-algebra'
              : 'algorithms-graph',
      prerequisites: ['Foundational university coursework'],
      learningOutcomes: [
        `Master core theoretical and applied concepts of ${currentSubtopic}`,
        `Work through canonical lecture series provided by ${institution}`,
        `Analyze assignments and problem sets from the original course syllabus`,
      ],
      modules: [
        { id: 1, title: `${rawTitle}: Lecture Series Orientation`, duration: '50m', topic: currentSubtopic },
        { id: 2, title: 'Core Principles & Mathematical Framework', duration: '55m', topic: currentSubtopic },
        { id: 3, title: 'Practical Applications & Problem Sets', duration: '52m', topic: currentSubtopic },
      ],
      year: 2024,
      language: 'English',
      rating: 4.9,
      viewsEstimate: 'Indexed from GitHub',
      format: 'Curated Video Lectures',
      repoOrder: orderCounter,
      repoSource,
    });
  }

  return discovered;
}

/**
 * Parses markdown lines from PavanMudigonda/zero-to-ai repository to discover newly added phases.
 */
function parseZeroToAiMarkdown(markdown, startOrder, existingCourses = []) {
  const discovered = [];
  const lines = String(markdown || '').split('\n');
  let orderCounter = startOrder;

  const existingUrls = new Set(existingCourses.map((c) => normalizeUrl(c.sourceUrl)).filter(Boolean));
  const existingTitles = new Set(existingCourses.map((c) => normalizeTitle(c.title)).filter(Boolean));
  const existingIds = new Set(existingCourses.map((c) => c.id).filter(Boolean));

  for (const line of lines) {
    const trimmed = line.trim();
    const match = trimmed.match(/\[([0-9]{2}-[^\]]+)\]\((https:\/\/zero-to-ai\.dev\/[^\)]+)\)/);
    if (!match) continue;

    const phaseSlug = match[1];
    const sourceUrl = match[2];
    const phaseNum = parseInt(phaseSlug.slice(0, 2), 10) || orderCounter;
    const id = `zero-to-ai-${phaseSlug}`;

    const cleanTitle = phaseSlug
      .replace(/^[0-9]{2}-/, '')
      .split('-')
      .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
      .join(' ');
    const fullTitle = `Zero to AI — Phase ${phaseSlug.slice(0, 2)}: ${cleanTitle}`;

    const normUrl = normalizeUrl(sourceUrl);
    const normTitle = normalizeTitle(fullTitle);
    if (
      (normUrl && existingUrls.has(normUrl)) ||
      (normTitle && existingTitles.has(normTitle)) ||
      existingIds.has(id) ||
      existingCourses.some((c) => String(c.id || '').includes(phaseSlug))
    ) {
      continue;
    }

    orderCounter++;
    if (normUrl) existingUrls.add(normUrl);
    if (normTitle) existingTitles.add(normTitle);
    existingIds.add(id);

    discovered.push({
      id,
      code: `ZTAI-${phaseSlug.slice(0, 2)}`,
      title: fullTitle,
      description: `Automated live index from PavanMudigonda/zero-to-ai. Hands-on Jupyter curriculum and interactive notebooks covering ${cleanTitle}.`,
      category: phaseSlug.includes('math')
        ? 'math'
        : phaseSlug.includes('python') || phaseSlug.includes('data')
          ? 'cs'
          : 'ai',
      subtopic: phaseSlug.includes('math') ? 'Linear Algebra' : 'Machine Learning',
      instructor: 'Pavan Mudigonda & Contributors',
      institution: 'Zero to AI',
      platform: 'Zero to AI / GitHub',
      difficulty: 'Intermediate',
      durationHours: 25,
      lectureCount: 18,
      sourceUrl,
      thumbnailPattern: 'ai-neural',
      prerequisites: ['Prior foundational Zero to AI phases'],
      learningOutcomes: [
        `Master theory and practical implementation of ${cleanTitle}`,
        `Execute interactive notebooks directly in browser without local setup`,
      ],
      modules: [
        { id: 1, title: `${cleanTitle}: Phase Overview & Objectives`, duration: '45m' },
        { id: 2, title: `${cleanTitle}: Core Notebook Experiments`, duration: '50m' },
      ],
      year: 2024,
      language: 'English',
      rating: 4.95,
      viewsEstimate: 'GitHub Stars: 5.4k+',
      format: 'Complete Courseware',
      repoOrder: phaseNum,
      repoSource: 'zero-to-ai',
    });
  }

  return discovered;
}

function createRepoSync({ db, fetchImpl = null, emit = null, log = console } = {}) {
  if (!db) throw new Error('createRepoSync requires a SQLite db instance');

  const doFetch = fetchImpl || globalThis.fetch;

  async function syncRepositories() {
    const timestamp = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    const newlyDiscovered = [];

    if (typeof doFetch !== 'function') {
      const msg = 'Fetch API is not available';
      return {
        success: false,
        timestamp,
        newCoursesAdded: 0,
        errors: [msg],
        repos: REPO_DEFINITIONS.map((r) => ({
          id: r.id,
          name: r.name,
          status: 'error',
          added: 0,
          totalParsed: 0,
          error: msg,
        })),
        message: `Repository sync failed: ${msg}.`,
        syncedCourses: [],
      };
    }

    try {
      const existingRows = db
        .prepare('SELECT id, title, source_url FROM academy_courses')
        .all();
      const existingCourses = existingRows.map((r) => ({
        id: r.id,
        title: r.title,
        sourceUrl: r.source_url,
      }));

      const controller = new AbortController();
      const timeoutId = setTimeout(() => controller.abort(), SYNC_TIMEOUT_MS);

      const settled = await Promise.allSettled(
        REPO_DEFINITIONS.map((repo) => doFetch(repo.url, { signal: controller.signal }))
      );

      clearTimeout(timeoutId);

      const repoResults = [];
      for (let i = 0; i < REPO_DEFINITIONS.length; i++) {
        const repo = REPO_DEFINITIONS[i];
        const res = settled[i];

        if (res.status === 'rejected') {
          const errMsg = res.reason ? res.reason.message || String(res.reason) : 'Fetch failed';
          repoResults.push({
            id: repo.id,
            name: repo.name,
            status: 'error',
            added: 0,
            totalParsed: 0,
            error: errMsg,
          });
          continue;
        }

        if (!res.value || !res.value.ok) {
          const statusCode = res.value ? res.value.status : 'unknown';
          repoResults.push({
            id: repo.id,
            name: repo.name,
            status: 'error',
            added: 0,
            totalParsed: 0,
            error: `HTTP ${statusCode}`,
          });
          continue;
        }

        try {
          const md = await res.value.text();
          const parsed =
            repo.parser === 'zero-to-ai'
              ? parseZeroToAiMarkdown(md, 35, existingCourses)
              : parseRepoMarkdown(md, repo.id, existingCourses.length + 1, existingCourses);
          const toAdd = parsed.slice(0, MAX_COURSES_PER_REPO);
          newlyDiscovered.push(...toAdd);
          existingCourses.push(...toAdd);
          repoResults.push({
            id: repo.id,
            name: repo.name,
            status: 'ok',
            added: toAdd.length,
            totalParsed: parsed.length,
            error: null,
          });
        } catch (parseErr) {
          repoResults.push({
            id: repo.id,
            name: repo.name,
            status: 'error',
            added: 0,
            totalParsed: 0,
            error: parseErr.message || String(parseErr),
          });
        }
      }

      const nowIso = new Date().toISOString();
      let insertedCount = 0;
      const insertedCourses = [];
      if (newlyDiscovered.length > 0) {
        const insertStmt = db.prepare(
          `INSERT OR IGNORE INTO academy_courses (
            id, code, title, description, category, subtopic, instructor, institution,
            platform, difficulty, duration_hours, lecture_count, source_url,
            thumbnail_pattern, prerequisites_json, learning_outcomes_json, modules_json,
            year, language, rating, views_estimate, format,
            repo_order, repo_source, is_custom, is_synced, created_at, updated_at
          ) VALUES (
            ?, ?, ?, ?, ?, ?, ?, ?,
            ?, ?, ?, ?, ?,
            ?, ?, ?, ?,
            ?, ?, ?, ?, ?,
            ?, ?, 0, 1, ?, ?
          )`
        );

        const tx = db.transaction((courses) => {
          for (const c of courses) {
            const info = insertStmt.run(
              c.id,
              c.code,
              c.title,
              c.description,
              c.category,
              c.subtopic,
              c.instructor,
              c.institution,
              c.platform,
              c.difficulty,
              c.durationHours,
              c.lectureCount,
              c.sourceUrl,
              c.thumbnailPattern,
              JSON.stringify(c.prerequisites || []),
              JSON.stringify(c.learningOutcomes || []),
              JSON.stringify(c.modules || []),
              c.year,
              c.language,
              c.rating,
              c.viewsEstimate,
              c.format,
              c.repoOrder,
              c.repoSource,
              nowIso,
              nowIso
            );
            if (info.changes > 0) {
              insertedCount++;
              insertedCourses.push(c);
            }
          }
        });
        tx(newlyDiscovered);
      }

      if (repoResults.some((r) => r.status === 'ok')) {
        db.prepare(
          "INSERT INTO academy_meta (key, value) VALUES ('last_sync', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value"
        ).run(timestamp);
      }

      if (typeof emit === 'function' && insertedCount > 0) {
        try {
          emit('academy:changed', {
            reason: 'repo-synced',
            newCoursesAdded: insertedCount,
            timestamp,
          });
        } catch (_) {
          /* ignore emit failure */
        }
      }

      const errors = repoResults
        .filter((r) => r.status === 'error')
        .map((r) => `${r.name}: ${r.error}`);
      const success = errors.length === 0;

      let message;
      if (success) {
        message =
          insertedCount > 0
            ? `Synced with GitHub: Added ${insertedCount} new course${insertedCount > 1 ? 's' : ''}`
            : 'All 5 repositories verified: Developer-Y, Zero-to-AI, Coding Interview Univ & AI Engineering from Scratch';
      } else if (insertedCount > 0) {
        message = `Synced with partial errors: Added ${insertedCount} new course${insertedCount > 1 ? 's' : ''} (${errors.length} repo${errors.length > 1 ? 's' : ''} failed).`;
      } else {
        message = `Repository sync failed for ${errors.length} of ${REPO_DEFINITIONS.length} repositories.`;
      }

      return {
        success,
        timestamp,
        newCoursesAdded: insertedCount,
        errors,
        repos: repoResults,
        message,
        syncedCourses: insertedCourses,
      };
    } catch (err) {
      if (log && typeof log.warn === 'function') {
        log.warn('[academy:repo-sync] sync error:', err.message);
      }
      const errMsg = err.message || String(err);
      return {
        success: false,
        timestamp,
        newCoursesAdded: 0,
        errors: [errMsg],
        repos: REPO_DEFINITIONS.map((r) => ({
          id: r.id,
          name: r.name,
          status: 'error',
          added: 0,
          totalParsed: 0,
          error: errMsg,
        })),
        message: `Repository sync failed: ${errMsg}`,
        syncedCourses: [],
      };
    }
  }

  return {
    syncRepositories,
    parseRepoMarkdown,
    parseZeroToAiMarkdown,
  };
}

module.exports = {
  createRepoSync,
  parseRepoMarkdown,
  parseZeroToAiMarkdown,
  REPO_URLS: {
    CS_REPO_URL,
    MATH_REPO_URL,
    ZERO_TO_AI_REPO_URL,
    CIU_REPO_URL,
    AIFS_REPO_URL,
  },
  REPO_DEFINITIONS,
  MAX_COURSES_PER_REPO,
  SYNC_TIMEOUT_MS,
};
