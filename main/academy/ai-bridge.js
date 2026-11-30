/* ============================================================================
   Academy AI Bridge — connects Flipbook Academy (Corsoe courses) to
   Flipbook's existing AI service (`main/ai/*`).

   No second AI system, no duplicate credential store, no separate provider
   config: every LLM call routes through Flipbook's configured AI provider
   (Ollama, OpenAI-compatible, Google Gemini, OpenCode CLI, or custom) with
   graceful offline / unconfigured fallback messages explaining how to configure
   a provider in Flipbook AI Settings.
   ========================================================================== */

const { AI_ERROR } = require('../ai/contracts');
const { createCredentialStore } = require('../ai/credentials');
const { createProviderManager } = require('../ai/providers');
const { loadAnnotations } = require('../annotations');
const { loadHighlights } = require('../highlights');

const MAX_CONTEXT_CHARS = 12000;
const MAX_LINKED_PDFS = 5;
const MAX_LINKED_JOURNALS = 4;
const MAX_PAGES_PER_PDF = 8;

const WORKFLOW_DEFINITIONS = Object.freeze([
  { id: 'explainCourse', label: 'Explain Course / Q&A', needsQuestion: true },
  { id: 'summarizeLecture', label: 'Summarize Lecture', needsLesson: true },
  { id: 'simplifyConcept', label: 'Simplify Concept', needsConcept: true },
  { id: 'generateQuestions', label: 'Practice Questions', needsLesson: false, hasCount: true },
  { id: 'generateFlashcards', label: 'Generate Flashcards', needsLesson: false, hasCount: true },
  { id: 'generateRevisionNotes', label: 'Revision Notes', needsLesson: false },
  { id: 'recommendPrerequisites', label: 'Recommend Prerequisites', needsLesson: false },
  { id: 'crossReferencePdfs', label: 'Cross-Reference PDFs', needsLesson: false },
  { id: 'generateStudyPlan', label: 'Study Plan', hasHoursPerWeek: true },
  { id: 'identifyLearningGaps', label: 'Identify Learning Gaps', needsLesson: false }
]);

function truncate(text, maxChars) {
  const s = String(text || '').trim();
  if (!s) return '';
  if (s.length <= maxChars) return s;
  return `${s.slice(0, Math.max(0, maxChars - 1)).trimEnd()}…`;
}

function clampInt(value, min, max, fallback) {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, Math.round(n)));
}

function safeParseJsonBlock(text) {
  const raw = String(text || '').trim();
  if (!raw) return null;
  const fenced = raw.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = fenced ? fenced[1].trim() : raw;
  try {
    return JSON.parse(candidate);
  } catch (_) {
    const startObj = candidate.indexOf('{');
    const endObj = candidate.lastIndexOf('}');
    if (startObj >= 0 && endObj > startObj) {
      try {
        return JSON.parse(candidate.slice(startObj, endObj + 1));
      } catch (_) {
        /* ignore */
      }
    }
    const startArr = candidate.indexOf('[');
    const endArr = candidate.lastIndexOf(']');
    if (startArr >= 0 && endArr > startArr) {
      try {
        return JSON.parse(candidate.slice(startArr, endArr + 1));
      } catch (_) {
        /* ignore */
      }
    }
    return null;
  }
}

function buildOfflineFallbackMessage({ reason, detail, courseTitle, lessonTitle } = {}) {
  const subject = lessonTitle
    ? `${courseTitle || 'this course'} — "${lessonTitle}"`
    : (courseTitle || 'this course');

  if (reason === 'consent_required') {
    return [
      `External AI consent is required before sending ${subject} context to your configured cloud provider.`,
      '',
      'To enable AI workflows:',
      '1. Open **Settings → Flipbook AI**.',
      '2. Approve data sharing for your active cloud provider, or switch to **Ollama (local)** to keep everything on-device.'
    ].join('\n');
  }

  if (reason === AI_ERROR.NO_CREDENTIAL || reason === AI_ERROR.NOT_CONFIGURED || reason === 'no_service') {
    return [
      `No AI provider is configured for ${subject}.`,
      '',
      'To configure Flipbook AI:',
      '1. Open **Settings → Flipbook AI**.',
      '2. Choose a provider (**Ollama (local)**, **OpenAI-compatible**, **Google Gemini**, or **CLI agent**).',
      '3. For cloud providers, enter your API key and select a model; for Ollama, ensure `ollama serve` is running locally.',
      detail ? `\n_Details: ${detail}_` : ''
    ].filter(Boolean).join('\n');
  }

  return [
    `Flipbook AI is currently offline or unreachable for ${subject}.`,
    '',
    'How to resolve:',
    '1. Open **Settings → Flipbook AI** and test your active provider connection.',
    '2. If using **Ollama (local)**, start it with `ollama serve` and verify the selected model is pulled.',
    '3. If using a cloud provider (OpenAI / Gemini), check your internet connection and API key.',
    detail ? `\n_Details: ${detail}_` : ''
  ].filter(Boolean).join('\n');
}

function extractCompletedIds(course) {
  const set = new Set();
  if (!course || typeof course !== 'object') return set;
  const raw = course.completedLessonIds || course.completedModules || course.lessonProgress;
  if (Array.isArray(raw)) {
    for (const item of raw) {
      if (item && typeof item === 'object') {
        if (item.completed && item.lessonId != null) set.add(String(item.lessonId));
        else if (item.completed && item.id != null) set.add(String(item.id));
      } else if (item != null) {
        set.add(String(item));
      }
    }
  } else if (raw && typeof raw === 'object') {
    for (const [k, v] of Object.entries(raw)) {
      if (v === true || (v && typeof v === 'object' && v.completed)) set.add(String(k));
    }
  }
  return set;
}

function extractJournalText(journal, maxChars = 1500) {
  if (!journal || !Array.isArray(journal.pages)) return '';
  const parts = [];
  for (const page of journal.pages) {
    if (Array.isArray(page.text)) {
      for (const block of page.text) {
        if (block && typeof block.text === 'string' && block.text.trim()) {
          parts.push(block.text.trim());
        }
      }
    }
    if (Array.isArray(page.stickyNotes)) {
      for (const note of page.stickyNotes) {
        if (note && typeof note.text === 'string' && note.text.trim()) {
          parts.push(`[Note] ${note.text.trim()}`);
        }
      }
    }
    if (parts.join('\n').length >= maxChars) break;
  }
  return truncate(parts.join('\n'), maxChars);
}

/**
 * Create the Academy AI Bridge connecting Corsoe courses to Flipbook's AI service.
 *
 * @param {object} deps
 * @param {object} [deps.aiService]      Flipbook's `createAiService()` instance
 * @param {object} [deps.academyService] Academy course/progress service
 * @param {object} [deps.links]          Academy cross-app links service
 * @param {object} [deps.store]          Flipbook's main SQLite store
 * @param {object} [deps.journalService] Flipbook's journal service
 * @param {object} [deps.providers]      Optional explicit AIProviderManager
 * @param {string} [deps.booksDir]       Optional books dir for sidecar highlights/annotations
 * @param {Function} [deps.logger]
 */
function createAcademyAiBridge({
  aiService = null,
  academyService = null,
  links = null,
  store = null,
  journalService = null,
  providers = null,
  booksDir = null,
  logger = () => {}
} = {}) {
  const safeLog = (msg) => {
    try { logger(String(msg)); } catch (_) { /* ignore */ }
  };

  let fallbackProviderManager = null;

  function getLazyProviderManager() {
    if (providers && typeof providers.resolve === 'function') return providers;
    if (aiService && aiService.providers && typeof aiService.providers.resolve === 'function') {
      return aiService.providers;
    }
    if (aiService && typeof aiService.getSettings === 'function') {
      if (!fallbackProviderManager) {
        fallbackProviderManager = createProviderManager({
          getSettings: () => aiService.getSettings(),
          credentials: createCredentialStore({
            platform: process.platform,
            log: (m) => safeLog(`academy-ai credentials: ${m}`)
          }),
          logger: safeLog
        });
      }
      return fallbackProviderManager;
    }
    return null;
  }

  async function resolveProvider() {
    if (!aiService && !providers) {
      return {
        provider: null,
        errorCode: 'no_service',
        detail: 'Flipbook AI service is not initialized.'
      };
    }

    // Check consent via aiService.providers if available
    const svcProviders = aiService && aiService.providers;
    if (svcProviders && typeof svcProviders.needsConsent === 'function') {
      try {
        const needs = await svcProviders.needsConsent();
        if (needs) {
          return {
            provider: null,
            errorCode: 'consent_required',
            detail: 'Cloud provider consent has not been granted.'
          };
        }
      } catch (_) {
        /* continue to resolve */
      }
    }

    // Direct mock/test adapter on aiService
    if (aiService && typeof aiService.resolve === 'function') {
      try {
        const provider = await aiService.resolve();
        if (provider && typeof provider.chat === 'function') {
          return { provider, errorCode: null, detail: null };
        }
      } catch (err) {
        return {
          provider: null,
          errorCode: (err && err.code) || AI_ERROR.NOT_CONFIGURED,
          detail: err && err.message ? err.message : String(err)
        };
      }
    }

    if (aiService && typeof aiService.chat === 'function') {
      return {
        provider: {
          id: 'ai-service',
          model: null,
          chat: (opts) => aiService.chat(opts)
        },
        errorCode: null,
        detail: null
      };
    }

    const mgr = getLazyProviderManager();
    if (!mgr) {
      return {
        provider: null,
        errorCode: AI_ERROR.NOT_CONFIGURED,
        detail: 'No AI provider manager is available.'
      };
    }

    try {
      const provider = await mgr.resolve();
      if (!provider || typeof provider.chat !== 'function') {
        return {
          provider: null,
          errorCode: AI_ERROR.NOT_CONFIGURED,
          detail: 'Active AI provider has no chat capability.'
        };
      }
      return { provider, errorCode: null, detail: null };
    } catch (err) {
      return {
        provider: null,
        errorCode: (err && err.code) || AI_ERROR.NOT_CONFIGURED,
        detail: err && err.message ? err.message : String(err)
      };
    }
  }

  async function gatherContext(courseId, lessonId = null, { includeCatalogSummary = false } = {}) {
    if (!academyService || typeof academyService.getCourse !== 'function') {
      return { error: 'Academy service is unavailable.' };
    }
    const course = await Promise.resolve(academyService.getCourse(courseId));
    if (!course) {
      return { error: `Course "${courseId}" was not found.` };
    }

    const modules = Array.isArray(course.modules) ? course.modules : [];
    const lesson = lessonId != null
      ? modules.find((m) => String(m.id) === String(lessonId)) || null
      : null;

    const completedIds = extractCompletedIds(course);
    const completedModules = modules.filter((m) => completedIds.has(String(m.id)));
    const remainingModules = modules.filter((m) => !completedIds.has(String(m.id)));

    const userNote = typeof course.userNote === 'string'
      ? course.userNote
      : (typeof course.note === 'string' ? course.note : '');

    // Gather cross-app links (PDFs, annotations, journals)
    let rawLinks = [];
    if (links && typeof links.getLinksForCourse === 'function') {
      try {
        rawLinks = (await Promise.resolve(links.getLinksForCourse(courseId))) || [];
      } catch (err) {
        safeLog(`academy-ai links read failed: ${err && err.message}`);
      }
    }

    const pdfMap = new Map();
    const journalMap = new Map();
    const otherLinks = [];

    for (const link of rawLinks) {
      if (!link) continue;
      const t = String(link.targetType || '').toLowerCase();
      if (t === 'book' || t === 'paper' || t === 'annotation') {
        const key = String(link.targetId || '');
        if (!key) continue;
        if (!pdfMap.has(key)) {
          pdfMap.set(key, { targetId: link.targetId, links: [] });
        }
        pdfMap.get(key).links.push(link);
      } else if (t === 'journal') {
        const key = String(link.targetId || '');
        if (!key) continue;
        if (!journalMap.has(key)) {
          journalMap.set(key, { targetId: link.targetId, links: [] });
        }
        journalMap.get(key).links.push(link);
      } else {
        otherLinks.push(link);
      }
    }

    // Enrich linked PDFs from store (+ optional sidecar highlights/annotations)
    const linkedPdfs = [];
    for (const entry of [...pdfMap.values()].slice(0, MAX_LINKED_PDFS)) {
      const numericId = Number(entry.targetId);
      let book = null;
      let pageTexts = [];
      let highlights = [];
      let annotations = [];

      if (store && Number.isFinite(numericId)) {
        try {
          if (typeof store.getBook === 'function') book = store.getBook(numericId);
          if (typeof store.getBookPageTexts === 'function') {
            pageTexts = store.getBookPageTexts(numericId, { limit: MAX_PAGES_PER_PDF }) || [];
          }
        } catch (err) {
          safeLog(`academy-ai store read failed for book ${numericId}: ${err && err.message}`);
        }
      }

      if (booksDir && Number.isFinite(numericId)) {
        try { highlights = loadHighlights(numericId, booksDir) || []; } catch (_) { /* ignore */ }
        try {
          const loaded = loadAnnotations(numericId, booksDir);
          annotations = Array.isArray(loaded) ? loaded : (loaded && Array.isArray(loaded.annotations) ? loaded.annotations : []);
        } catch (_) { /* ignore */ }
      }

      linkedPdfs.push({
        bookId: entry.targetId,
        title: (book && book.title) || entry.links[0]?.label || `Book #${entry.targetId}`,
        author: book && book.author ? book.author : null,
        links: entry.links,
        pageTexts: pageTexts.map((p) => ({
          page: p.page,
          text: truncate(p.text, 700)
        })),
        highlightsCount: highlights.length,
        annotations: annotations
          .filter((a) => a && (a.text || a.note || a.contents))
          .slice(0, 8)
          .map((a) => ({
            page: a.page || null,
            text: truncate(a.text || a.note || a.contents, 300)
          }))
      });
    }

    // Enrich linked Journals from journalService
    const linkedJournals = [];
    for (const entry of [...journalMap.values()].slice(0, MAX_LINKED_JOURNALS)) {
      let journal = null;
      if (journalService && typeof journalService.get === 'function') {
        try {
          journal = await Promise.resolve(journalService.get(entry.targetId));
        } catch (err) {
          safeLog(`academy-ai journal read failed for ${entry.targetId}: ${err && err.message}`);
        }
      }
      linkedJournals.push({
        journalId: entry.targetId,
        title: (journal && journal.title) || entry.links[0]?.label || `Journal ${entry.targetId}`,
        excerpt: journal ? extractJournalText(journal, 1200) : '',
        links: entry.links
      });
    }

    let catalogCourses = [];
    if (includeCatalogSummary && typeof academyService.listCourses === 'function') {
      try {
        const listed = await Promise.resolve(academyService.listCourses({}));
        const arr = Array.isArray(listed) ? listed : (listed && Array.isArray(listed.courses) ? listed.courses : []);
        catalogCourses = arr
          .filter((c) => c && c.id !== course.id)
          .slice(0, 65)
          .map((c) => `${c.code || c.id}: ${c.title} (${c.category}, ${c.difficulty})`);
      } catch (_) {
        /* ignore */
      }
    }

    return {
      course,
      lesson,
      modules,
      completedModules,
      remainingModules,
      userNote: truncate(userNote, 2000),
      linkedPdfs,
      linkedJournals,
      otherLinks,
      catalogCourses
    };
  }

  function formatCourseContext(ctx) {
    const {
      course,
      lesson,
      modules,
      completedModules,
      remainingModules,
      userNote,
      linkedPdfs,
      linkedJournals,
      otherLinks
    } = ctx;

    const lines = [
      `Course: ${course.code ? `${course.code} — ` : ''}${course.title}`,
      `Institution: ${course.institution || 'Unknown'} | Category: ${course.category || 'General'}${course.subtopic ? ` (${course.subtopic})` : ''} | Difficulty: ${course.difficulty || 'N/A'}`,
      `Duration: ${course.durationHours || '?'}h | Lectures: ${course.lectureCount || modules.length}`,
      course.instructor ? `Instructor: ${course.instructor}` : null,
      course.description ? `Description: ${truncate(course.description, 1000)}` : null,
      Array.isArray(course.prerequisites) && course.prerequisites.length
        ? `Prerequisites: ${course.prerequisites.join(', ')}`
        : null,
      Array.isArray(course.learningOutcomes) && course.learningOutcomes.length
        ? `Learning Outcomes:\n${course.learningOutcomes.map((o) => `- ${o}`).join('\n')}`
        : null
    ].filter(Boolean);

    if (lesson) {
      lines.push(
        '',
        `Focused Lecture/Module #${lesson.id}: ${lesson.title}`,
        lesson.duration ? `Duration: ${lesson.duration}` : null,
        lesson.topic ? `Topic: ${lesson.topic}` : null
      );
    }

    if (modules.length) {
      lines.push(
        '',
        `Syllabus (${completedModules.length}/${modules.length} completed):`,
        ...modules.slice(0, 40).map((m) => {
          const done = remainingModules.every((r) => String(r.id) !== String(m.id));
          return `- [${done ? 'x' : ' '}] #${m.id}: ${m.title}${m.duration ? ` (${m.duration})` : ''}${m.topic ? ` — ${m.topic}` : ''}`;
        })
      );
    }

    if (userNote) {
      lines.push('', `Student's Course Notes:\n${userNote}`);
    }

    if (linkedPdfs.length) {
      lines.push('', 'Linked PDFs & Annotations:');
      for (const pdf of linkedPdfs) {
        lines.push(`* PDF: "${pdf.title}"${pdf.author ? ` by ${pdf.author}` : ''}`);
        for (const l of pdf.links) {
          if (l.quote) lines.push(`  - Linked quote (p.${l.page || '?'}): "${truncate(l.quote, 300)}"`);
          else if (l.label) lines.push(`  - Link (${l.relation || 'reference'}, p.${l.page || '?'}): ${l.label}`);
        }
        for (const a of pdf.annotations) {
          lines.push(`  - Annotation (p.${a.page || '?'}): ${a.text}`);
        }
        for (const pt of pdf.pageTexts.slice(0, 4)) {
          lines.push(`  - Page ${pt.page} excerpt: ${pt.text}`);
        }
      }
    }

    if (linkedJournals.length) {
      lines.push('', 'Linked Journal Entries:');
      for (const j of linkedJournals) {
        lines.push(`* Journal: "${j.title}"`);
        if (j.excerpt) lines.push(truncate(j.excerpt, 800));
      }
    }

    if (otherLinks.length) {
      lines.push(
        '',
        'Other Linked Items:',
        ...otherLinks.slice(0, 8).map((l) => `- [${l.targetType}] ${l.label || l.targetId}${l.quote ? `: "${truncate(l.quote, 200)}"` : ''}`)
      );
    }

    return truncate(lines.filter((x) => x != null).join('\n'), MAX_CONTEXT_CHARS);
  }

  async function runWorkflow({
    workflow,
    courseId,
    lessonId = null,
    systemPrompt,
    userPrompt,
    includeCatalogSummary = false,
    maxTokens = 1400,
    temperature = 0.25,
    parseData = null
  }) {
    const ctx = await gatherContext(courseId, lessonId, { includeCatalogSummary });
    if (ctx.error) {
      return {
        ok: false,
        offline: false,
        workflow,
        courseId: courseId || null,
        lessonId: lessonId ?? null,
        text: ctx.error,
        message: ctx.error,
        data: null,
        providerId: null,
        model: null,
        errorCode: 'course_not_found',
        contextUsed: null
      };
    }

    const contextUsed = {
      courseTitle: ctx.course.title,
      lessonTitle: ctx.lesson ? ctx.lesson.title : null,
      linkedPdfs: ctx.linkedPdfs.length,
      linkedJournals: ctx.linkedJournals.length,
      hasNotes: Boolean(ctx.userNote)
    };

    const resolved = await resolveProvider();
    if (!resolved.provider) {
      const fallbackText = buildOfflineFallbackMessage({
        reason: resolved.errorCode,
        detail: resolved.detail,
        courseTitle: ctx.course.title,
        lessonTitle: ctx.lesson ? ctx.lesson.title : null
      });
      return {
        ok: false,
        offline: true,
        workflow,
        courseId: ctx.course.id,
        lessonId: ctx.lesson ? ctx.lesson.id : (lessonId ?? null),
        text: fallbackText,
        message: fallbackText,
        data: null,
        providerId: null,
        model: null,
        errorCode: resolved.errorCode || AI_ERROR.NOT_CONFIGURED,
        contextUsed
      };
    }

    const contextBlock = formatCourseContext(ctx);
    const catalogBlock = includeCatalogSummary && ctx.catalogCourses.length
      ? `\n\nAvailable Academy Catalog Courses:\n${ctx.catalogCourses.join('\n')}`
      : '';

    const messages = [
      { role: 'system', content: systemPrompt },
      { role: 'user', content: `${contextBlock}${catalogBlock}\n\n---\n\n${userPrompt(ctx)}` }
    ];

    try {
      const response = await resolved.provider.chat({
        messages,
        maxTokensOverride: maxTokens,
        temperatureOverride: temperature
      });
      const rawText = typeof response === 'string'
        ? response
        : (response && typeof response.text === 'string' ? response.text : '');
      const text = rawText.trim();
      if (!text) {
        const emptyMsg = buildOfflineFallbackMessage({
          reason: AI_ERROR.BAD_RESPONSE,
          detail: 'The provider returned an empty response.',
          courseTitle: ctx.course.title,
          lessonTitle: ctx.lesson ? ctx.lesson.title : null
        });
        return {
          ok: false,
          offline: true,
          workflow,
          courseId: ctx.course.id,
          lessonId: ctx.lesson ? ctx.lesson.id : (lessonId ?? null),
          text: emptyMsg,
          message: emptyMsg,
          data: null,
          providerId: resolved.provider.id || null,
          model: (response && response.model) || resolved.provider.model || null,
          errorCode: AI_ERROR.BAD_RESPONSE,
          contextUsed
        };
      }

      const parsed = typeof parseData === 'function' ? parseData(text, ctx) : null;
      return {
        ok: true,
        offline: false,
        workflow,
        courseId: ctx.course.id,
        lessonId: ctx.lesson ? ctx.lesson.id : (lessonId ?? null),
        text: (parsed && parsed.displayText) || text,
        data: (parsed && parsed.data !== undefined) ? parsed.data : null,
        providerId: resolved.provider.id || null,
        model: (response && response.model) || resolved.provider.model || null,
        errorCode: null,
        contextUsed
      };
    } catch (err) {
      const code = (err && err.code) || AI_ERROR.PROVIDER_UNREACHABLE;
      const detail = err && err.message ? err.message : String(err);
      const fallbackText = buildOfflineFallbackMessage({
        reason: code,
        detail,
        courseTitle: ctx.course.title,
        lessonTitle: ctx.lesson ? ctx.lesson.title : null
      });
      return {
        ok: false,
        offline: true,
        workflow,
        courseId: ctx.course.id,
        lessonId: ctx.lesson ? ctx.lesson.id : (lessonId ?? null),
        text: fallbackText,
        message: fallbackText,
        data: null,
        providerId: resolved.provider.id || null,
        model: resolved.provider.model || null,
        errorCode: code,
        contextUsed
      };
    }
  }

  // ------------------------------------------------------------------ 10 Workflows --

  async function explainCourse(courseId, question) {
    const q = String(question || '').trim() || 'Give a clear overview of what this course covers, why it matters, and how its modules fit together.';
    return runWorkflow({
      workflow: 'explainCourse',
      courseId,
      systemPrompt: 'You are Flipbook Academy Tutor. Answer the student’s question clearly and accurately using the provided course syllabus, learning outcomes, notes, and any linked PDFs or journal entries. Use clean markdown.',
      userPrompt: () => `Student Question: ${q}`
    });
  }

  async function summarizeLecture(courseId, lessonId) {
    return runWorkflow({
      workflow: 'summarizeLecture',
      courseId,
      lessonId,
      systemPrompt: 'You are Flipbook Academy Tutor. Produce a structured, high-signal lecture summary with: 1) Core Thesis, 2) Key Concepts & Definitions, 3) How It Connects to Surrounding Modules, and 4) Takeaways to Remember.',
      userPrompt: (ctx) => ctx.lesson
        ? `Summarize Lecture #${ctx.lesson.id}: "${ctx.lesson.title}"${ctx.lesson.topic ? ` (Topic: ${ctx.lesson.topic})` : ''}.`
        : 'No specific lecture ID was selected; summarize the course’s main modules and arc.'
    });
  }

  async function simplifyConcept(courseId, concept) {
    const target = String(concept || '').trim() || 'the core foundational concept of this course';
    return runWorkflow({
      workflow: 'simplifyConcept',
      courseId,
      systemPrompt: 'You are Flipbook Academy Tutor. Explain complex academic concepts in plain, intuitive language using everyday analogies, a step-by-step mental model, and a concrete example.',
      userPrompt: (ctx) => `Simplify this concept in the context of "${ctx.course.title}" (${ctx.course.difficulty || 'Intermediate'}): ${target}`
    });
  }

  async function generateQuestions(courseId, lessonId = null, count = 5) {
    const n = clampInt(count, 1, 20, 5);
    return runWorkflow({
      workflow: 'generateQuestions',
      courseId,
      lessonId,
      systemPrompt: 'You are Flipbook Academy Tutor. Generate conceptual and applied practice questions with concise answers and explanations. Return valid JSON: {"questions":[{"question":"...","difficulty":"...","answer":"..."}]}.',
      userPrompt: (ctx) => {
        const scope = ctx.lesson ? `lecture "${ctx.lesson.title}"` : `course "${ctx.course.title}"`;
        return `Generate ${n} practice questions for ${scope}. Mix conceptual understanding and applied problem-solving.`;
      },
      parseData: (raw) => {
        const json = safeParseJsonBlock(raw);
        const list = json && Array.isArray(json.questions) ? json.questions : (Array.isArray(json) ? json : null);
        if (!list || !list.length) return null;
        const formatted = list.map((item, idx) => (
          `### Q${idx + 1}${item.difficulty ? ` (${item.difficulty})` : ''}\n${item.question || ''}\n\n**Answer:** ${item.answer || ''}`
        )).join('\n\n');
        return { data: { questions: list }, displayText: formatted };
      }
    });
  }

  async function generateFlashcards(courseId, lessonId = null, count = 6) {
    const n = clampInt(count, 1, 25, 6);
    return runWorkflow({
      workflow: 'generateFlashcards',
      courseId,
      lessonId,
      systemPrompt: 'You are Flipbook Academy Tutor. Create spaced-repetition flashcards with crisp, atomic prompts on the front and clear answers on the back. Return valid JSON: {"flashcards":[{"front":"...","back":"...","topic":"..."}]}.',
      userPrompt: (ctx) => {
        const scope = ctx.lesson ? `lecture "${ctx.lesson.title}"` : `course "${ctx.course.title}"`;
        return `Create ${n} high-yield flashcards for ${scope}.`;
      },
      parseData: (raw) => {
        const json = safeParseJsonBlock(raw);
        const list = json && Array.isArray(json.flashcards) ? json.flashcards : (Array.isArray(json) ? json : null);
        if (!list || !list.length) return null;
        const formatted = list.map((c, idx) => (
          `**Card ${idx + 1}${c.topic ? ` · ${c.topic}` : ''}**\n- **Q:** ${c.front || ''}\n- **A:** ${c.back || ''}`
        )).join('\n\n');
        return { data: { flashcards: list }, displayText: formatted };
      }
    });
  }

  async function generateRevisionNotes(courseId, lessonId = null) {
    return runWorkflow({
      workflow: 'generateRevisionNotes',
      courseId,
      lessonId,
      systemPrompt: 'You are Flipbook Academy Tutor. Write concise, exam-ready revision notes in markdown: Key Definitions, Core Principles / Formulas, Common Pitfalls, and a Quick Self-Check.',
      userPrompt: (ctx) => ctx.lesson
        ? `Create structured revision notes for Lecture #${ctx.lesson.id}: "${ctx.lesson.title}".`
        : `Create structured revision notes covering "${ctx.course.title}".`
    });
  }

  async function recommendPrerequisites(courseId) {
    return runWorkflow({
      workflow: 'recommendPrerequisites',
      courseId,
      includeCatalogSummary: true,
      systemPrompt: 'You are Flipbook Academy Advisor. Analyze the course’s prerequisites, difficulty, and syllabus, and recommend: 1) Essential prerequisite skills/topics, 2) Matching courses from the available Academy catalog (if applicable), and 3) A quick readiness self-check.',
      userPrompt: () => 'Recommend prerequisites and preparation steps before starting this course.'
    });
  }

  async function crossReferencePdfs(courseId, lessonId = null) {
    return runWorkflow({
      workflow: 'crossReferencePdfs',
      courseId,
      lessonId,
      systemPrompt: 'You are Flipbook Academy Research Assistant. Cross-reference the course/lecture syllabus against the student’s linked PDFs, highlights, annotations, and journal entries. Cite specific PDF titles, page numbers, and quotes where present. If no PDFs are linked yet, clearly state that and suggest which textbook/paper topics to link.',
      userPrompt: (ctx) => {
        const scope = ctx.lesson ? `Lecture #${ctx.lesson.id} ("${ctx.lesson.title}")` : `Course "${ctx.course.title}"`;
        if (!ctx.linkedPdfs.length) {
          return `Cross-reference ${scope} with linked PDFs. Note: no PDFs are currently linked in Flipbook for this course—explain what supplementary readings or PDFs would pair best with this material and how to link them from the Course Drawer.`;
        }
        return `Cross-reference ${scope} with the ${ctx.linkedPdfs.length} linked PDF(s) and their annotations/excerpts provided above. Highlight overlapping concepts, deeper proofs/details in the PDFs, and study connections.`;
      }
    });
  }

  async function generateStudyPlan(courseId, hoursPerWeek = 5) {
    const hrs = clampInt(hoursPerWeek, 1, 60, 5);
    return runWorkflow({
      workflow: 'generateStudyPlan',
      courseId,
      systemPrompt: 'You are Flipbook Academy Study Coach. Build a realistic, week-by-week study plan based on the student’s weekly hours, total course duration, and remaining uncompleted modules. Include milestones and review checkpoints.',
      userPrompt: (ctx) => `Create a week-by-week study plan for "${ctx.course.title}" at ${hrs} hours/week. Remaining modules: ${ctx.remainingModules.length} of ${ctx.modules.length}.`
    });
  }

  async function identifyLearningGaps(courseId) {
    return runWorkflow({
      workflow: 'identifyLearningGaps',
      courseId,
      systemPrompt: 'You are Flipbook Academy Learning Coach. Compare completed vs. remaining modules, prerequisites, learning outcomes, student notes, and linked materials to identify likely conceptual gaps, skipped foundations, and concrete next steps.',
      userPrompt: () => 'Identify learning gaps and recommend the highest-leverage next steps for this student.'
    });
  }

  async function getStatus() {
    const resolved = await resolveProvider();
    return {
      ready: Boolean(resolved.provider),
      providerId: resolved.provider ? resolved.provider.id || null : null,
      model: resolved.provider ? resolved.provider.model || null : null,
      errorCode: resolved.errorCode || null,
      message: resolved.provider
        ? `Connected to ${resolved.provider.id || 'AI provider'}`
        : buildOfflineFallbackMessage({ reason: resolved.errorCode, detail: resolved.detail })
    };
  }

  return {
    WORKFLOW_DEFINITIONS,
    getStatus,
    explainCourse,
    summarizeLecture,
    simplifyConcept,
    generateQuestions,
    generateFlashcards,
    generateRevisionNotes,
    recommendPrerequisites,
    crossReferencePdfs,
    generateStudyPlan,
    identifyLearningGaps
  };
}

module.exports = {
  createAcademyAiBridge,
  WORKFLOW_DEFINITIONS,
  buildOfflineFallbackMessage
};
