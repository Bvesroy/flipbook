/* ============================================================================
   Flipbook Academy AI Panel / Modal (`window.AcademyAI`)

   Triggered from CourseDrawer and VideoPlayer. Lets the user run any of the 10
   Academy AI workflows with course + linked PDF + journal context, and save
   outputs directly to Course Notes or a new Journal Entry.
   ========================================================================== */

(() => {
  const WORKFLOWS = [
    {
      id: 'explainCourse',
      label: 'Explain Course / Q&A',
      description: 'Ask any question grounded in the syllabus, notes, and linked materials.',
      inputType: 'question',
      placeholder: 'e.g. How do eigenvalues connect to Markov chains in this course?'
    },
    {
      id: 'summarizeLecture',
      label: 'Summarize Lecture',
      description: 'Structured summary of the selected lecture and how it fits the course.',
      inputType: 'lesson'
    },
    {
      id: 'simplifyConcept',
      label: 'Simplify Concept',
      description: 'Plain-language intuition, analogies, and a concrete mental model.',
      inputType: 'concept',
      placeholder: 'e.g. Backpropagation through time, or Stokes’ theorem'
    },
    {
      id: 'generateQuestions',
      label: 'Practice Questions',
      description: 'Conceptual and applied practice questions with solutions.',
      inputType: 'lesson-count',
      defaultCount: 5,
      minCount: 1,
      maxCount: 20
    },
    {
      id: 'generateFlashcards',
      label: 'Generate Flashcards',
      description: 'Atomic spaced-repetition cards you can flip through or save.',
      inputType: 'lesson-count',
      defaultCount: 6,
      minCount: 1,
      maxCount: 25
    },
    {
      id: 'generateRevisionNotes',
      label: 'Revision Notes',
      description: 'Exam-ready definitions, core principles, pitfalls, and self-check.',
      inputType: 'lesson'
    },
    {
      id: 'recommendPrerequisites',
      label: 'Recommend Prerequisites',
      description: 'Identify foundational topics and matching Academy courses.',
      inputType: 'none'
    },
    {
      id: 'crossReferencePdfs',
      label: 'Cross-Reference PDFs',
      description: 'Connect this course/lecture to your linked Flipbook PDFs and annotations.',
      inputType: 'lesson'
    },
    {
      id: 'generateStudyPlan',
      label: 'Study Plan',
      description: 'Week-by-week schedule tailored to your weekly study hours.',
      inputType: 'hours',
      defaultHours: 5
    },
    {
      id: 'identifyLearningGaps',
      label: 'Identify Learning Gaps',
      description: 'Spot skipped foundations, incomplete modules, and next steps.',
      inputType: 'none'
    }
  ];

  const state = {
    open: false,
    loading: false,
    courseId: null,
    lessonId: null,
    course: null,
    links: [],
    workflowId: 'explainCourse',
    question: '',
    concept: '',
    count: 5,
    hoursPerWeek: 5,
    result: null,
    error: null,
    savingNotes: false,
    savingJournal: false,
    onNotesSaved: null,
    onJournalCreated: null,
    backdropEl: null,
    keyHandler: null
  };

  function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text != null) node.textContent = String(text);
    return node;
  }

  function toast(message, kind = 'info') {
    if (window.FB && typeof window.FB.toast === 'function') {
      window.FB.toast(message, { kind });
    }
  }

  function academyApi() {
    return (window.flipbook && window.flipbook.academy) || null;
  }

  function ensureStyles() {
    if (document.getElementById('academy-ai-styles')) return;
    const style = document.createElement('style');
    style.id = 'academy-ai-styles';
    style.textContent = `
      .acad-ai-backdrop {
        position: fixed;
        inset: 0;
        z-index: 220;
        background: var(--bg-scrim);
        backdrop-filter: blur(6px);
        display: flex;
        align-items: center;
        justify-content: center;
        padding: var(--space-4);
        font-family: var(--font-ui);
        color: var(--fg-primary);
      }
      .acad-ai-modal {
        width: min(980px, 96vw);
        height: min(720px, 90vh);
        background: var(--bg-elevated);
        border: 1px solid var(--border-strong);
        border-radius: var(--radius-xl);
        box-shadow: var(--shadow-modal);
        display: flex;
        flex-direction: column;
        overflow: hidden;
      }
      .acad-ai-header {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: var(--space-3);
        padding: var(--space-3) var(--space-4);
        border-bottom: 1px solid var(--border-hairline);
        background: var(--bg-raised);
      }
      .acad-ai-title-wrap {
        min-width: 0;
        display: flex;
        flex-direction: column;
        gap: 2px;
      }
      .acad-ai-title {
        font-size: var(--text-md);
        font-weight: var(--weight-semibold);
        letter-spacing: var(--tracking-snug);
        white-space: nowrap;
        overflow: hidden;
        text-overflow: ellipsis;
      }
      .acad-ai-subtitle {
        font-size: var(--text-xs);
        color: var(--fg-secondary);
        display: flex;
        flex-wrap: wrap;
        gap: var(--space-2);
        align-items: center;
      }
      .acad-ai-pill {
        display: inline-flex;
        align-items: center;
        gap: 4px;
        padding: 2px 8px;
        border-radius: var(--radius-pill);
        background: var(--bg-input);
        color: var(--fg-secondary);
        font-size: var(--text-2xs);
        font-weight: var(--weight-medium);
      }
      .acad-ai-pill.is-accent {
        background: var(--accent-subtle);
        color: var(--accent-fg);
      }
      .acad-ai-body {
        flex: 1;
        min-height: 0;
        display: grid;
        grid-template-columns: 248px 1fr;
      }
      .acad-ai-sidebar {
        border-right: 1px solid var(--border-hairline);
        background: var(--bg-content);
        padding: var(--space-2);
        overflow-y: auto;
        display: flex;
        flex-direction: column;
        gap: 3px;
      }
      .acad-ai-wf-btn {
        width: 100%;
        text-align: left;
        background: transparent;
        border: 1px solid transparent;
        border-radius: var(--radius-md);
        padding: 8px 10px;
        color: var(--fg-primary);
        cursor: pointer;
        display: flex;
        flex-direction: column;
        gap: 2px;
        transition: background var(--duration-fast) var(--ease-out);
      }
      .acad-ai-wf-btn:hover {
        background: var(--bg-hover);
      }
      .acad-ai-wf-btn.is-active {
        background: var(--accent-subtle);
        border-color: var(--accent);
      }
      .acad-ai-wf-name {
        font-size: var(--text-sm);
        font-weight: var(--weight-medium);
      }
      .acad-ai-wf-desc {
        font-size: var(--text-2xs);
        color: var(--fg-tertiary);
        line-height: 1.3;
      }
      .acad-ai-main {
        display: flex;
        flex-direction: column;
        min-width: 0;
        min-height: 0;
        background: var(--bg-elevated);
      }
      .acad-ai-controls {
        padding: var(--space-3) var(--space-4);
        border-bottom: 1px solid var(--border-hairline);
        display: flex;
        flex-direction: column;
        gap: var(--space-2);
        background: var(--bg-raised);
      }
      .acad-ai-row {
        display: flex;
        gap: var(--space-2);
        align-items: center;
        flex-wrap: wrap;
      }
      .acad-ai-input, .acad-ai-select {
        height: 32px;
        padding: 0 10px;
        border-radius: var(--radius-md);
        border: 1px solid var(--border-input);
        background: var(--bg-input);
        color: var(--fg-primary);
        font-family: var(--font-ui);
        font-size: var(--text-sm);
      }
      .acad-ai-input {
        flex: 1;
        min-width: 180px;
      }
      .acad-ai-input:focus, .acad-ai-select:focus {
        outline: none;
        background: var(--bg-input-focus);
        box-shadow: var(--focus-ring);
      }
      .acad-ai-btn {
        height: 32px;
        padding: 0 12px;
        border-radius: var(--radius-md);
        border: 1px solid var(--border-input);
        background: var(--bg-elevated);
        color: var(--fg-primary);
        font-family: var(--font-ui);
        font-size: var(--text-sm);
        font-weight: var(--weight-medium);
        cursor: pointer;
        display: inline-flex;
        align-items: center;
        gap: 6px;
      }
      .acad-ai-btn:hover:not(:disabled) {
        background: var(--bg-hover);
      }
      .acad-ai-btn:disabled {
        opacity: 0.55;
        cursor: default;
      }
      .acad-ai-btn.is-primary {
        background: var(--accent);
        border-color: var(--accent);
        color: var(--fg-on-accent);
      }
      .acad-ai-btn.is-primary:hover:not(:disabled) {
        background: var(--accent-pressed);
      }
      .acad-ai-output {
        flex: 1;
        min-height: 0;
        overflow-y: auto;
        padding: var(--space-4);
        font-size: var(--text-base);
        line-height: var(--leading-normal);
      }
      .acad-ai-empty {
        height: 100%;
        display: flex;
        flex-direction: column;
        align-items: center;
        justify-content: center;
        text-align: center;
        color: var(--fg-tertiary);
        gap: var(--space-2);
        padding: var(--space-6);
      }
      .acad-ai-banner {
        padding: var(--space-3);
        border-radius: var(--radius-md);
        border: 1px solid var(--border-strong);
        background: var(--bg-content);
        margin-bottom: var(--space-3);
        font-size: var(--text-sm);
      }
      .acad-ai-banner.is-offline {
        border-color: var(--danger);
        background: var(--danger-subtle);
      }
      .acad-ai-md h2, .acad-ai-md h3, .acad-ai-md h4 {
        margin: var(--space-3) 0 var(--space-1);
        font-weight: var(--weight-semibold);
        line-height: var(--leading-snug);
      }
      .acad-ai-md p {
        margin: 0 0 var(--space-2);
      }
      .acad-ai-md ul, .acad-ai-md ol {
        margin: 0 0 var(--space-2);
        padding-left: var(--space-5);
      }
      .acad-ai-md code {
        font-family: var(--font-mono);
        font-size: var(--text-xs);
        background: var(--bg-input);
        padding: 1px 5px;
        border-radius: var(--radius-sm);
      }
      .acad-ai-cards {
        display: grid;
        grid-template-columns: repeat(auto-fill, minmax(220px, 1fr));
        gap: var(--space-2);
        margin-bottom: var(--space-3);
      }
      .acad-ai-flashcard {
        border: 1px solid var(--border-strong);
        border-radius: var(--radius-md);
        padding: var(--space-3);
        background: var(--bg-raised);
        cursor: pointer;
        display: flex;
        flex-direction: column;
        gap: var(--space-1);
      }
      .acad-ai-flashcard-tag {
        font-size: var(--text-2xs);
        color: var(--accent-fg);
        text-transform: uppercase;
        letter-spacing: var(--tracking-label);
      }
      .acad-ai-footer {
        padding: var(--space-2) var(--space-4);
        border-top: 1px solid var(--border-hairline);
        background: var(--bg-raised);
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: var(--space-2);
        flex-wrap: wrap;
      }
      .acad-ai-meta {
        font-size: var(--text-xs);
        color: var(--fg-tertiary);
      }
      @media (max-width: 720px) {
        .acad-ai-body {
          grid-template-columns: 1fr;
          grid-template-rows: 160px 1fr;
        }
        .acad-ai-sidebar {
          border-right: none;
          border-bottom: 1px solid var(--border-hairline);
        }
      }
    `;
    document.head.appendChild(style);
  }

  async function loadCourseAndLinks(courseId) {
    const api = academyApi();
    if (!api) return;
    try {
      if (!state.course || String(state.course.id) !== String(courseId)) {
        if (typeof api.getCourse === 'function') {
          state.course = await api.getCourse(courseId);
        } else if (api.courses && typeof api.courses.get === 'function') {
          state.course = await api.courses.get(courseId);
        }
      }
    } catch (_) {
      /* ignore */
    }
    try {
      if (api.links && typeof api.links.forCourse === 'function') {
        state.links = (await api.links.forCourse(courseId)) || [];
      } else if (typeof api.getLinksForCourse === 'function') {
        state.links = (await api.getLinksForCourse(courseId)) || [];
      }
    } catch (_) {
      state.links = [];
    }
  }

  async function invokeWorkflow(workflowId) {
    const api = academyApi();
    if (!api) {
      return {
        ok: false,
        offline: true,
        text: 'Flipbook Academy bridge is not connected to the main process yet.'
      };
    }

    const courseId = state.courseId;
    const lessonId = state.lessonId != null && state.lessonId !== '' ? Number(state.lessonId) : null;
    const ai = api.ai || api;

    const callMethod = async (name, ...args) => {
      if (typeof ai[name] === 'function') return ai[name](...args);
      if (typeof ai.run === 'function') return ai.run(name, { courseId, lessonId, args });
      throw new Error(`Academy AI method "${name}" is unavailable.`);
    };

    switch (workflowId) {
      case 'explainCourse':
        return callMethod('explainCourse', courseId, state.question);
      case 'summarizeLecture':
        return callMethod('summarizeLecture', courseId, lessonId);
      case 'simplifyConcept':
        return callMethod('simplifyConcept', courseId, state.concept);
      case 'generateQuestions':
        return callMethod('generateQuestions', courseId, lessonId, state.count);
      case 'generateFlashcards':
        return callMethod('generateFlashcards', courseId, lessonId, state.count);
      case 'generateRevisionNotes':
        return callMethod('generateRevisionNotes', courseId, lessonId);
      case 'recommendPrerequisites':
        return callMethod('recommendPrerequisites', courseId);
      case 'crossReferencePdfs':
        return callMethod('crossReferencePdfs', courseId, lessonId);
      case 'generateStudyPlan':
        return callMethod('generateStudyPlan', courseId, state.hoursPerWeek);
      case 'identifyLearningGaps':
        return callMethod('identifyLearningGaps', courseId);
      default:
        return callMethod(workflowId, courseId, lessonId);
    }
  }

  function renderInlineFormatted(parent, text) {
    const tokens = String(text || '').split(/(\*\*[^*]+\*\*|`[^`]+`)/g);
    for (const token of tokens) {
      if (!token) continue;
      if (token.startsWith('**') && token.endsWith('**') && token.length > 4) {
        const b = document.createElement('strong');
        b.textContent = token.slice(2, -2);
        parent.appendChild(b);
      } else if (token.startsWith('`') && token.endsWith('`') && token.length > 2) {
        const c = document.createElement('code');
        c.textContent = token.slice(1, -1);
        parent.appendChild(c);
      } else {
        parent.appendChild(document.createTextNode(token));
      }
    }
  }

  function renderMarkdownSafe(container, markdown) {
    const wrap = el('div', 'acad-ai-md');
    const lines = String(markdown || '').split(/\r?\n/);
    let listEl = null;
    let listTag = null;

    const flushList = () => {
      if (listEl) {
        wrap.appendChild(listEl);
        listEl = null;
        listTag = null;
      }
    };

    for (const rawLine of lines) {
      const line = rawLine.trimEnd();
      if (!line.trim()) {
        flushList();
        continue;
      }
      const hMatch = line.match(/^(#{1,4})\s+(.+)$/);
      if (hMatch) {
        flushList();
        const level = Math.min(4, Math.max(2, hMatch[1].length));
        const h = document.createElement(`h${level}`);
        renderInlineFormatted(h, hMatch[2]);
        wrap.appendChild(h);
        continue;
      }
      const ulMatch = line.match(/^\s*[-*]\s+(.+)$/);
      if (ulMatch) {
        if (listTag !== 'ul') {
          flushList();
          listTag = 'ul';
          listEl = document.createElement('ul');
        }
        const li = document.createElement('li');
        renderInlineFormatted(li, ulMatch[1]);
        listEl.appendChild(li);
        continue;
      }
      const olMatch = line.match(/^\s*\d+[.)]\s+(.+)$/);
      if (olMatch) {
        if (listTag !== 'ol') {
          flushList();
          listTag = 'ol';
          listEl = document.createElement('ol');
        }
        const li = document.createElement('li');
        renderInlineFormatted(li, olMatch[1]);
        listEl.appendChild(li);
        continue;
      }
      flushList();
      const p = document.createElement('p');
      renderInlineFormatted(p, line);
      wrap.appendChild(p);
    }
    flushList();
    container.appendChild(wrap);
  }

  function renderInteractiveData(container, result) {
    const data = result && result.data;
    if (!data) return false;

    if (Array.isArray(data.flashcards) && data.flashcards.length) {
      const grid = el('div', 'acad-ai-cards');
      for (const card of data.flashcards) {
        let flipped = false;
        const box = el('div', 'acad-ai-flashcard');
        const tag = el('div', 'acad-ai-flashcard-tag', flipped ? 'Answer' : (card.topic || 'Question · Click to flip'));
        const body = el('div', '', card.front || '');
        box.appendChild(tag);
        box.appendChild(body);
        box.addEventListener('click', () => {
          flipped = !flipped;
          tag.textContent = flipped ? 'Answer (click to flip)' : (card.topic || 'Question · Click to flip');
          body.textContent = flipped ? (card.back || '') : (card.front || '');
        });
        grid.appendChild(box);
      }
      container.appendChild(grid);
      return true;
    }

    return false;
  }

  async function handleRun() {
    if (state.loading) return;
    state.loading = true;
    state.error = null;
    render();
    try {
      const res = await invokeWorkflow(state.workflowId);
      state.result = res;
    } catch (err) {
      state.result = {
        ok: false,
        offline: true,
        text: (err && err.message) || 'Failed to run Academy AI workflow.'
      };
    } finally {
      state.loading = false;
      render();
    }
  }

  async function handleSaveToNotes() {
    if (!state.result || !state.result.text || state.savingNotes) return;
    const api = academyApi();
    if (!api) return;

    state.savingNotes = true;
    render();
    try {
      const wf = WORKFLOWS.find((w) => w.id === state.workflowId);
      const stamp = new Date().toLocaleDateString();
      const existing = (state.course && (state.course.userNote || state.course.note)) || '';
      const header = `## AI: ${wf ? wf.label : state.workflowId} (${stamp})`;
      const nextNote = [existing.trim(), `${header}\n${state.result.text.trim()}`]
        .filter(Boolean)
        .join('\n\n---\n\n');

      if (typeof api.saveNote === 'function') {
        await api.saveNote(state.courseId, nextNote);
      } else if (api.course && typeof api.course.saveNote === 'function') {
        await api.course.saveNote(state.courseId, nextNote);
      } else {
        throw new Error('Course note saving is unavailable.');
      }

      if (state.course) state.course.userNote = nextNote;
      if (typeof state.onNotesSaved === 'function') state.onNotesSaved(nextNote, state.courseId);
      toast('Saved AI output to Course Notes', 'success');
    } catch (err) {
      toast((err && err.message) || 'Could not save to Course Notes', 'error');
    } finally {
      state.savingNotes = false;
      render();
    }
  }

  async function handleSaveToJournal() {
    if (!state.result || !state.result.text || state.savingJournal) return;
    const journalApi = window.flipbook && window.flipbook.journal;
    if (!journalApi || typeof journalApi.create !== 'function') {
      toast('Journal service is unavailable.', 'error');
      return;
    }

    state.savingJournal = true;
    render();
    try {
      const wf = WORKFLOWS.find((w) => w.id === state.workflowId);
      const courseTitle = (state.course && state.course.title) || state.courseId || 'Academy Course';
      const wfLabel = wf ? wf.label : state.workflowId;
      const created = await journalApi.create({
        title: `${courseTitle} — ${wfLabel}`,
        notebookType: 'research',
        tags: ['academy', (state.course && state.course.category) || 'study'].filter(Boolean),
        pages: [{
          number: 1,
          text: [
            { style: 'heading', text: `${wfLabel} · ${courseTitle}`, aiGenerated: true },
            { style: 'body', text: state.result.text.trim(), aiGenerated: true }
          ]
        }]
      });

      const api = academyApi();
      if (created && created.id && api && api.links && typeof api.links.create === 'function') {
        try {
          await api.links.create({
            courseId: state.courseId,
            lessonId: state.lessonId,
            targetType: 'journal',
            targetId: created.id,
            label: created.title || wfLabel,
            relation: 'ai-note'
          });
        } catch (_) {
          /* non-fatal if link creation fails */
        }
      }

      if (typeof state.onJournalCreated === 'function') state.onJournalCreated(created);
      toast('Created new Journal Entry from AI output', 'success');
    } catch (err) {
      toast((err && err.message) || 'Could not create Journal Entry', 'error');
    } finally {
      state.savingJournal = false;
      render();
    }
  }

  function render() {
    if (!state.open || !state.backdropEl) return;
    const backdrop = state.backdropEl;
    backdrop.innerHTML = '';

    const modal = el('div', 'acad-ai-modal');
    modal.setAttribute('role', 'dialog');
    modal.setAttribute('aria-modal', 'true');
    modal.setAttribute('aria-label', 'Flipbook Academy AI Tutor');
    modal.addEventListener('click', (e) => e.stopPropagation());

    // Header
    const header = el('div', 'acad-ai-header');
    const titleWrap = el('div', 'acad-ai-title-wrap');
    const courseTitle = (state.course && state.course.title) || state.courseId || 'Course AI Tutor';
    titleWrap.appendChild(el('div', 'acad-ai-title', `Academy AI · ${courseTitle}`));

    const subtitle = el('div', 'acad-ai-subtitle');
    const pdfCount = (state.links || []).filter((l) => ['book', 'paper', 'annotation'].includes(l.targetType)).length;
    const journalCount = (state.links || []).filter((l) => l.targetType === 'journal').length;
    const hasNotes = Boolean(state.course && (state.course.userNote || state.course.note));
    subtitle.appendChild(el('span', `acad-ai-pill ${pdfCount ? 'is-accent' : ''}`, `${pdfCount} Linked PDF${pdfCount === 1 ? '' : 's'}`));
    subtitle.appendChild(el('span', `acad-ai-pill ${journalCount ? 'is-accent' : ''}`, `${journalCount} Journal${journalCount === 1 ? '' : 's'}`));
    subtitle.appendChild(el('span', `acad-ai-pill ${hasNotes ? 'is-accent' : ''}`, hasNotes ? 'Course Notes attached' : 'No Course Notes'));
    titleWrap.appendChild(subtitle);
    header.appendChild(titleWrap);

    const closeBtn = el('button', 'acad-ai-btn', 'Close');
    closeBtn.type = 'button';
    closeBtn.addEventListener('click', close);
    header.appendChild(closeBtn);
    modal.appendChild(header);

    // Body
    const body = el('div', 'acad-ai-body');
    const sidebar = el('div', 'acad-ai-sidebar');
    for (const wf of WORKFLOWS) {
      const btn = el('button', `acad-ai-wf-btn ${state.workflowId === wf.id ? 'is-active' : ''}`);
      btn.type = 'button';
      btn.appendChild(el('div', 'acad-ai-wf-name', wf.label));
      btn.appendChild(el('div', 'acad-ai-wf-desc', wf.description));
      btn.addEventListener('click', () => {
        state.workflowId = wf.id;
        if (wf.defaultCount != null) state.count = wf.defaultCount;
        render();
      });
      sidebar.appendChild(btn);
    }
    body.appendChild(sidebar);

    const main = el('div', 'acad-ai-main');
    const activeWf = WORKFLOWS.find((w) => w.id === state.workflowId) || WORKFLOWS[0];

    // Controls
    const controls = el('div', 'acad-ai-controls');
    const row = el('div', 'acad-ai-row');

    const modules = (state.course && Array.isArray(state.course.modules)) ? state.course.modules : [];
    if (activeWf.inputType === 'lesson' || activeWf.inputType === 'lesson-count') {
      const sel = el('select', 'acad-ai-select');
      const anyOpt = document.createElement('option');
      anyOpt.value = '';
      anyOpt.textContent = 'Whole Course (or pick a lecture)';
      sel.appendChild(anyOpt);
      for (const m of modules) {
        const opt = document.createElement('option');
        opt.value = String(m.id);
        opt.textContent = `#${m.id}: ${m.title}`;
        if (state.lessonId != null && String(state.lessonId) === String(m.id)) opt.selected = true;
        sel.appendChild(opt);
      }
      sel.addEventListener('change', () => {
        state.lessonId = sel.value ? Number(sel.value) : null;
      });
      row.appendChild(sel);
    }

    if (activeWf.inputType === 'lesson-count') {
      const cnt = el('input', 'acad-ai-input');
      cnt.type = 'number';
      cnt.min = String(activeWf.minCount || 1);
      cnt.max = String(activeWf.maxCount || 20);
      cnt.value = String(state.count);
      cnt.style.maxWidth = '90px';
      cnt.title = 'Item count';
      cnt.addEventListener('input', () => { state.count = Number(cnt.value) || activeWf.defaultCount || 5; });
      row.appendChild(cnt);
    }

    if (activeWf.inputType === 'question') {
      const inp = el('input', 'acad-ai-input');
      inp.type = 'text';
      inp.placeholder = activeWf.placeholder || 'Ask a question about this course…';
      inp.value = state.question;
      inp.addEventListener('input', () => { state.question = inp.value; });
      inp.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' && !e.shiftKey) {
          e.preventDefault();
          handleRun();
        }
      });
      row.appendChild(inp);
    } else if (activeWf.inputType === 'concept') {
      const inp = el('input', 'acad-ai-input');
      inp.type = 'text';
      inp.placeholder = activeWf.placeholder || 'Enter a concept to simplify…';
      inp.value = state.concept;
      inp.addEventListener('input', () => { state.concept = inp.value; });
      inp.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' && !e.shiftKey) {
          e.preventDefault();
          handleRun();
        }
      });
      row.appendChild(inp);
    } else if (activeWf.inputType === 'hours') {
      const hrs = el('input', 'acad-ai-input');
      hrs.type = 'number';
      hrs.min = '1';
      hrs.max = '60';
      hrs.value = String(state.hoursPerWeek);
      hrs.style.maxWidth = '120px';
      hrs.addEventListener('input', () => { state.hoursPerWeek = Number(hrs.value) || 5; });
      row.appendChild(el('span', 'acad-ai-meta', 'Hours / week:'));
      row.appendChild(hrs);
    }

    const runBtn = el('button', 'acad-ai-btn is-primary', state.loading ? 'Running…' : `Run ${activeWf.label}`);
    runBtn.type = 'button';
    runBtn.disabled = state.loading;
    runBtn.addEventListener('click', handleRun);
    row.appendChild(runBtn);

    controls.appendChild(row);
    main.appendChild(controls);

    // Output
    const output = el('div', 'acad-ai-output');
    if (state.loading) {
      output.appendChild(el('div', 'acad-ai-empty', `Running ${activeWf.label} with Flipbook AI…`));
    } else if (!state.result) {
      const empty = el('div', 'acad-ai-empty');
      empty.appendChild(el('strong', '', activeWf.label));
      empty.appendChild(el('span', '', activeWf.description));
      output.appendChild(empty);
    } else {
      if (state.result.offline) {
        const banner = el('div', 'acad-ai-banner is-offline');
        renderMarkdownSafe(banner, state.result.text || state.result.message);
        output.appendChild(banner);
      } else {
        renderInteractiveData(output, state.result);
        renderMarkdownSafe(output, state.result.text || '');
      }
    }
    main.appendChild(output);

    // Footer
    const footer = el('div', 'acad-ai-footer');
    const metaText = state.result && state.result.ok
      ? `Provider: ${state.result.providerId || 'Flipbook AI'}${state.result.model ? ` (${state.result.model})` : ''}`
      : 'Uses Flipbook AI Settings provider';
    footer.appendChild(el('div', 'acad-ai-meta', metaText));

    const actions = el('div', 'acad-ai-row');
    const hasOutput = Boolean(state.result && state.result.ok && state.result.text);

    const copyBtn = el('button', 'acad-ai-btn', 'Copy');
    copyBtn.type = 'button';
    copyBtn.disabled = !hasOutput;
    copyBtn.addEventListener('click', async () => {
      if (!hasOutput) return;
      try {
        await navigator.clipboard.writeText(state.result.text);
        toast('Copied AI output', 'success');
      } catch (_) {
        toast('Could not copy to clipboard', 'error');
      }
    });
    actions.appendChild(copyBtn);

    const saveNotesBtn = el('button', 'acad-ai-btn', state.savingNotes ? 'Saving…' : 'Save to Course Notes');
    saveNotesBtn.type = 'button';
    saveNotesBtn.disabled = !hasOutput || state.savingNotes;
    saveNotesBtn.addEventListener('click', handleSaveToNotes);
    actions.appendChild(saveNotesBtn);

    const saveJournalBtn = el('button', 'acad-ai-btn is-primary', state.savingJournal ? 'Saving…' : 'New Journal Entry');
    saveJournalBtn.type = 'button';
    saveJournalBtn.disabled = !hasOutput || state.savingJournal;
    saveJournalBtn.addEventListener('click', handleSaveToJournal);
    actions.appendChild(saveJournalBtn);

    footer.appendChild(actions);
    main.appendChild(footer);

    body.appendChild(main);
    modal.appendChild(body);
    backdrop.appendChild(modal);
  }

  async function open(optsOrCourseId = {}, maybeLessonId = null) {
    ensureStyles();
    const opts = (typeof optsOrCourseId === 'string')
      ? { courseId: optsOrCourseId, lessonId: maybeLessonId }
      : (optsOrCourseId || {});

    state.courseId = opts.courseId || (opts.course && opts.course.id) || null;
    state.lessonId = opts.lessonId ?? (opts.lesson && opts.lesson.id) ?? null;
    state.course = opts.course || null;
    state.workflowId = opts.workflow && WORKFLOWS.some((w) => w.id === opts.workflow) ? opts.workflow : 'explainCourse';
    state.question = opts.question || '';
    state.concept = opts.concept || '';
    state.result = null;
    state.error = null;
    state.onNotesSaved = typeof opts.onNotesSaved === 'function' ? opts.onNotesSaved : null;
    state.onJournalCreated = typeof opts.onJournalCreated === 'function' ? opts.onJournalCreated : null;
    state.open = true;

    if (!state.backdropEl) {
      const backdrop = el('div', 'acad-ai-backdrop');
      backdrop.addEventListener('click', close);
      document.body.appendChild(backdrop);
      state.backdropEl = backdrop;
    }

    if (!state.keyHandler) {
      state.keyHandler = (e) => {
        if (e.key === 'Escape' && state.open) {
          e.stopPropagation();
          close();
        }
      };
      window.addEventListener('keydown', state.keyHandler, true);
    }

    render();
    if (state.courseId) {
      await loadCourseAndLinks(state.courseId);
      render();
    }
  }

  function close() {
    state.open = false;
    if (state.backdropEl) {
      state.backdropEl.remove();
      state.backdropEl = null;
    }
    if (state.keyHandler) {
      window.removeEventListener('keydown', state.keyHandler, true);
      state.keyHandler = null;
    }
  }

  window.AcademyAI = {
    WORKFLOWS,
    open,
    openForCourse: (courseId, opts = {}) => open({ ...opts, courseId }),
    openForLesson: (courseId, lessonId, opts = {}) => open({ ...opts, courseId, lessonId }),
    close,
    isOpen: () => state.open
  };
})();
