/* ============================================================================
   Batch 3 — Advanced Learning UI.

   Mounted inside the existing Learn section as the `batch3` surface. It never
   touches SQLite directly and never replaces the reader: every action goes
   through `window.flipbook.learn3`, and opening a source calls the existing
   `window.Library.openBook` path. If the bridge is missing, the module renders
   a neutral notice instead of throwing at load time.
   ========================================================================== */
(() => {
  'use strict';

  const TABS = Object.freeze([
    ['home', 'Dashboard'], ['courses', 'Courses'], ['concepts', 'Concepts'],
    ['review', 'Revision'], ['tutor', 'Tutor'], ['exams', 'Exams'],
    ['roadmap', 'Roadmap'], ['formulas', 'Formulas'], ['visualize', 'Visualizer']
  ]);

  let host = null;
  let surface = 'home';
  let courseId = null;
  let conceptKey = null;
  let tutorSession = 'learn3-tutor';
  let tutorMode = 'socratic';
  let requestId = 0;

  const api = () => (window.flipbook && window.flipbook.learn3) || null;

  function el(tag, cls, text) {
    const node = document.createElement(tag);
    if (cls) node.className = cls;
    if (text != null) node.textContent = String(text);
    return node;
  }
  function h(tag, cls, text) { return el(tag, `l3-${cls}`, text); }
  function button(label, onClick, cls = 'quiet') {
    const b = el('button', `l3-btn l3-btn--${cls}`, label);
    b.type = 'button';
    if (onClick) b.addEventListener('click', onClick);
    return b;
  }
  function field(label, input) {
    const wrap = h('div', 'field');
    wrap.appendChild(h('label', 'field__label', label));
    wrap.appendChild(input);
    return wrap;
  }
  function textInput(value, placeholder) {
    const i = el('input', 'l3-input');
    i.type = 'text';
    i.value = value || '';
    if (placeholder) i.placeholder = placeholder;
    return i;
  }
  function numberInput(value, min, max) {
    const i = el('input', 'l3-input');
    i.type = 'number';
    i.value = value;
    if (min != null) i.min = min;
    if (max != null) i.max = max;
    return i;
  }
  function select(options, value) {
    const s = el('select', 'l3-input');
    for (const [key, label] of options) {
      const o = el('option', null, label);
      o.value = key;
      if (key === value) o.selected = true;
      s.appendChild(o);
    }
    return s;
  }
  function title(text, sub) {
    const head = h('div', 'head');
    const box = h('div', 'head__text');
    box.appendChild(h('div', 'eyebrow', 'Advanced learning'));
    box.appendChild(h('h2', 'head__title', text));
    if (sub) box.appendChild(h('p', 'head__sub', sub));
    head.appendChild(box);
    return head;
  }
  function empty(text, sub) {
    const box = h('div', 'empty');
    box.appendChild(h('div', 'empty__icon', '◇'));
    box.appendChild(h('div', 'empty__title', text));
    if (sub) box.appendChild(h('p', 'empty__sub', sub));
    return box;
  }
  function meter(value, label) {
    const wrap = h('div', 'meter');
    const track = h('div', 'meter__track');
    const fill = h('div', 'meter__fill');
    fill.style.width = `${Math.max(0, Math.min(100, Math.round((Number(value) || 0) * 100)))}%`;
    track.appendChild(fill);
    wrap.appendChild(track);
    wrap.appendChild(h('span', 'meter__label', label || `${Math.round((Number(value) || 0) * 100)}%`));
    return wrap;
  }
  function sourceList(sources) {
    const box = h('div', 'sources');
    if (!Array.isArray(sources) || !sources.length) {
      box.appendChild(h('span', 'sources__none', 'No indexed source linked'));
      return box;
    }
    for (const src of sources.slice(0, 5)) {
      const b = button(`${src.bookTitle || `Book ${src.bookId}`} · p.${src.page || '?'}`, () => {
        if (src.bookId && window.Library && window.Library.openBook) window.Library.openBook(src.bookId);
      }, 'link');
      b.title = String(src.quote || '').slice(0, 300);
      box.appendChild(b);
    }
    return box;
  }
  function errorBox(err) {
    const box = h('div', 'error');
    box.appendChild(h('strong', 'error__code', (err && err.code) || 'ERROR'));
    box.appendChild(h('span', 'error__msg', (err && err.message) || String(err)));
    return box;
  }
  function kv(key, value) {
    const row = h('div', 'kv');
    row.appendChild(h('span', 'kv__k', key));
    row.appendChild(h('span', 'kv__v', value == null ? '—' : String(value)));
    return row;
  }
  async function call(fn, ...args) {
    try { return await fn(...args); } catch (err) { return { __error: err }; }
  }

  /* ------------------------------------------------------------------ views */

  async function renderHome(root) {
    const a = api();
    const data = await call(() => a.dashboard());
    root.appendChild(title('Your learning university', 'Everything below comes from your own indexed books and notes.'));
    if (data.__error) { root.appendChild(errorBox(data.__error)); return; }
    const stats = h('div', 'stats');
    for (const [label, value] of Object.entries({
      Courses: data.stats.courses, Concepts: data.stats.concepts,
      Questions: data.stats.questions, 'Due reviews': data.stats.dueReviews,
      'Active exams': data.stats.activeExams
    })) {
      const card = h('div', 'stat');
      card.appendChild(h('div', 'stat__value', value));
      card.appendChild(h('div', 'stat__label', label));
      stats.appendChild(card);
    }
    root.appendChild(stats);
    root.appendChild(h('h3', 'section__title', 'Continue learning'));
    if (!data.courses.length) root.appendChild(empty('No advanced course yet', 'Open Courses and generate one from an existing Learn course.'));
    for (const c of data.courses) {
      const card = h('div', 'card');
      card.appendChild(h('div', 'card__title', c.title));
      card.appendChild(h('div', 'card__sub', `${c.level} · ${c.status}${c.userEdited ? ' · edited' : ''}`));
      card.appendChild(button('Open course', () => openCourse(c.id), 'primary'));
      root.appendChild(card);
    }
    root.appendChild(h('h3', 'section__title', 'Daily revision queue'));
    if (!data.reviewQueue.length) root.appendChild(empty('Nothing due today', 'Cards you create from recall questions will appear here.'));
    for (const item of data.reviewQueue.slice(0, 8)) {
      const row = h('div', 'review-row');
      row.appendChild(h('div', 'review-row__front', item.front));
      row.appendChild(button('Review', () => go('review'), 'quiet'));
      root.appendChild(row);
    }
    root.appendChild(h('h3', 'section__title', 'Recent activity'));
    for (const ev of data.recentActivity.slice(0, 6)) {
      root.appendChild(h('div', 'activity', `${ev.kind} · ${ev.createdAt}`));
    }
    for (const caveat of data.caveats || []) root.appendChild(h('p', 'caveat', caveat));
  }

  async function renderCourses(root) {
    const a = api();
    root.appendChild(title('AI course builder', 'A course is grounded in an existing Learn course and the books it contains.'));
    const existing = await call(() => a.courses.list());
    const form = h('div', 'form');
    form.appendChild(field('Base Learn course', (() => {
      const s = select((existing.__error ? [] : existing).map((c) => [String(c.id), c.title]), '');
      s.dataset.role = 'course';
      return s;
    })()));
    form.appendChild(field('Learning objective', textInput('', 'e.g. orbital mechanics from fundamentals to research')));
    form.appendChild(field('Level', select([['beginner', 'Beginner'], ['intermediate', 'Intermediate'], ['advanced', 'Advanced'], ['professional', 'Professional'], ['research', 'Research-level'], ['custom', 'Custom']], 'beginner')));
    form.appendChild(field('Modules (max)', numberInput(5, 1, 20)));
    form.appendChild(button('Generate grounded course', async () => {
      const courseSelect = form.querySelector('[data-role="course"]');
      const objective = form.querySelector('input[type="text"]').value;
      const level = form.querySelectorAll('select')[1].value;
      const maxModules = Number(form.querySelector('input[type="number"]').value) || 5;
      if (!courseSelect.value) { form.appendChild(errorBox({ code: 'COURSE_REQUIRED', message: 'Create a Learn course first, then generate from it.' })); return; }
      const result = await call(() => a.courses.generate({ courseId: Number(courseSelect.value), objective, level, maxModules }));
      refresh();
    }, 'primary'));
    root.appendChild(form);
    if (existing.__error) { root.appendChild(errorBox(existing.__error)); return; }
    if (!existing.length) { root.appendChild(empty('No courses yet', 'Create a course in the Learn dashboard first.')); return; }
    for (const c of existing) {
      const card = h('div', 'card');
      card.appendChild(h('div', 'card__title', c.title));
      card.appendChild(h('div', 'card__sub', `${c.level} · v${c.version} · ${c.status}`));
      card.appendChild(button('Open', () => openCourse(c.id), 'primary'));
      root.appendChild(card);
    }
  }

  async function openCourse(id) {
    courseId = id;
    go('course');
  }

  async function renderCourse(root) {
    const a = api();
    const course = await call(() => a.courses.get(courseId));
    if (course.__error) { root.appendChild(errorBox(course.__error)); return; }
    if (!course) { root.appendChild(empty('Course not found')); return; }
    root.appendChild(title(course.title || 'Course', course.objective || ''));
    root.appendChild(button('Back to courses', () => go('courses'), 'quiet'));
    root.appendChild(h('h3', 'section__title', 'Modules'));
    const modules = course.modules || [];
    if (!modules.length) root.appendChild(empty('No modules generated', 'Generation needs indexed passages in the selected books.'));
    for (const m of modules) {
      const box = h('div', 'card');
      box.appendChild(h('div', 'card__title', `${m.position != null ? m.position + 1 : ''} ${m.title || ''}`.trim()));
      if (m.description) box.appendChild(h('div', 'card__sub', m.description));
      for (const ch of (m.chapters || [])) {
        const chRow = h('div', 'chapter');
        chRow.appendChild(h('span', null, ch.title));
        chRow.appendChild(sourceList(ch.sources));
        box.appendChild(chRow);
      }
      root.appendChild(box);
    }
    root.appendChild(h('h3', 'section__title', 'Learning path'));
    root.appendChild(button('Open roadmap', () => { go('roadmap'); }, 'quiet'));
    root.appendChild(h('h3', 'section__title', 'Generate recall questions'));
    const count = numberInput(10, 1, 60);
    root.appendChild(count);
    root.appendChild(button('Generate questions from this course', async () => {
      const r = await call(() => a.recall.generate({ courseId, count: Number(count.value) || 10 }));
      refresh();
    }, 'primary'));
    root.appendChild(h('h3', 'section__title', 'Start an exam'));
    root.appendChild(button('Generate exam', async () => {
      const r = await call(() => a.exam.generate({ courseId, count: 10, duration: 30 }));
      refresh();
    }, 'primary'));
  }

  async function renderConcepts(root) {
    const a = api();
    const list = await call(() => a.concepts.list({ limit: 100 }));
    root.appendChild(title('Concept mastery', 'Reading a page is not mastery. States advance through verified answers.'));
    if (list.__error) { root.appendChild(errorBox(list.__error)); return; }
    if (!list.length) { root.appendChild(empty('No concepts yet', 'Generate a course to build a grounded concept map.')); return; }
    for (const c of list) {
      const card = h('div', 'card');
      card.appendChild(h('div', 'card__title', c.label || c.conceptKey));
      card.appendChild(h('div', 'card__sub', `${c.learningState} · confidence ${Math.round((c.confidence || 0) * 100)}%`));
      card.appendChild(meter(c.confidence || 0));
      card.appendChild(h('div', 'card__meta', c.masteryState));
      card.appendChild(sourceList(c.sources));
      card.appendChild(button('Open workspace', () => { conceptKey = c.conceptKey; go('concept'); }, 'quiet'));
      root.appendChild(card);
    }
  }

  async function renderConcept(root) {
    const a = api();
    const concept = await call(() => a.concepts.get(conceptKey));
    root.appendChild(title(concept && concept.label ? concept.label : conceptKey));
    root.appendChild(button('Back to concepts', () => go('concepts'), 'quiet'));
    if (concept && !concept.__error) {
      root.appendChild(kv('Learning state', concept.learningState));
      root.appendChild(kv('Mastery', concept.masteryState));
      root.appendChild(kv('Confidence', Math.round((concept.confidence || 0) * 100) + '%'));
      root.appendChild(kv('Review state', concept.reviewState));
      root.appendChild(meter(concept.confidence || 0));
      root.appendChild(h('h3', 'section__title', 'Prerequisites'));
      for (const p of (concept.prerequisites || [])) root.appendChild(h('div', 'activity', typeof p === 'string' ? p : p.label || p.conceptKey));
      root.appendChild(h('h3', 'section__title', 'Supporting sources'));
      root.appendChild(sourceList(concept.sources));
      const next = await call(() => a.courses.list());
      root.appendChild(h('h3', 'section__title', 'Formula explorer'));
      const formulas = await call(() => a.formula.list({ limit: 100 }));
      for (const f of (formulas.__error ? [] : formulas)) {
        const row = h('div', 'review-row');
        row.appendChild(h('code', 'formula-latex', f.latex));
        row.appendChild(button('Evaluate', () => go('formulas'), 'quiet'));
        root.appendChild(row);
      }
      root.appendChild(h('h3', 'section__title', 'Manual mastery adjustment'));
      const states = ['not_started', 'exploring', 'learning', 'practicing', 'needs_revision', 'proficient', 'mastered'];
      const stateSelect = select(states.map((s) => [s, s]), concept.learningState);
      root.appendChild(stateSelect);
      root.appendChild(button('Save adjustment', async () => {
        await call(() => a.concepts.setMastery(conceptKey, {
          state: stateSelect.value, verified: false, source: 'user',
          note: 'Manual adjustment from the concept workspace'
        }));
        refresh();
      }, 'primary'));
    } else if (concept && concept.__error) root.appendChild(errorBox(concept.__error));
  }

  async function renderReview(root) {
    const a = api();
    const [queue, stats] = await Promise.all([call(() => a.review.queue()), call(() => a.review.stats())]);
    root.appendChild(title('Spaced revision', 'Intervals come from per-card FSRS state, not a fixed global schedule.'));
    if (queue.__error) { root.appendChild(errorBox(queue.__error)); return; }
    if (!stats.__error) {
      root.appendChild(kv('Cards', stats.totalCards));
      root.appendChild(kv('Due', stats.dueCount));
      root.appendChild(kv('Overdue', stats.overdueCount));
      root.appendChild(kv('Estimated retention', `${Math.round((stats.estimatedRetention || 0) * 100)}% (estimate)`));
      const retention = numberInput(stats.desiredRetention || 0.9, 0.7, 0.99);
      retention.step = '0.01';
      root.appendChild(field('Desired retention', retention));
      root.appendChild(button('Save schedule', async () => {
        await call(() => a.review.configure({ desiredRetention: Number(retention.value) }));
        refresh();
      }, 'quiet'));
    }
    if (!queue.length) { root.appendChild(empty('Nothing due', 'Create a deck from recall questions to start revising.')); return; }
    for (const item of queue.slice(0, 20)) {
      const card = h('div', 'card');
      card.appendChild(h('div', 'card__title', item.front));
      card.appendChild(h('div', 'card__sub', item.back || ''));
      card.appendChild(sourceList(item.sources));
      const outcomes = select([['again', 'Again'], ['hard', 'Hard'], ['good', 'Good'], ['easy', 'Easy']], 'good');
      card.appendChild(outcomes);
      card.appendChild(button('Submit review', async () => {
        const r = await call(() => a.review.submit({ cardId: item.cardId, outcome: outcomes.value }));
        refresh();
      }, 'primary'));
      root.appendChild(card);
    }
  }

  async function renderTutor(root) {
    const a = api();
    root.appendChild(title('Socratic tutor', 'Guided questions, grounded in your indexed books. No invented citations.'));
    const modes = select([['socratic', 'Socratic'], ['instructor', 'Instructor'], ['examiner', 'Examiner']], tutorMode);
    modes.addEventListener('change', async () => {
      tutorMode = modes.value;
      await call(() => a.tutor.mode(tutorSession, tutorMode));
    });
    root.appendChild(field('Teaching mode', modes));
    const log = h('div', 'chat');
    const history = await call(() => a.tutor.history(tutorSession));
    for (const msg of (history.__error ? [] : history.messages || [])) {
      const bubble = h('div', `chat__msg chat__msg--${msg.role}`);
      bubble.appendChild(h('div', 'chat__role', msg.role));
      bubble.appendChild(h('div', 'chat__text', msg.text));
      if (msg.sources && msg.sources.length) bubble.appendChild(sourceList(msg.sources));
      log.appendChild(bubble);
    }
    root.appendChild(log);
    const input = textInput('', 'Ask about a topic in your books');
    root.appendChild(input);
    root.appendChild(button('Ask tutor', async () => {
      const question = input.value.trim();
      if (!question) return;
      const reply = await call(() => a.tutor.message(tutorSession, question, { conceptKeys: conceptKey ? [conceptKey] : [] }));
      refresh();
    }, 'primary'));
  }

  async function renderExams(root) {
    const a = api();
    const history = await call(() => a.exam.history());
    root.appendChild(title('Examinations', 'Answers that cannot be reliably graded are labelled, never scored confidently.'));
    if (history.__error) { root.appendChild(errorBox(history.__error)); return; }
    if (!history.length) { root.appendChild(empty('No exams yet', 'Generate one from a course or set of books.')); return; }
    for (const x of history) {
      const card = h('div', 'card');
      card.appendChild(h('div', 'card__title', `Exam ${String(x.id).slice(0, 18)}`));
      card.appendChild(h('div', 'card__sub', `${x.status} · ${x.score || 0}/${x.maxScore || 0}`));
      card.appendChild(button(x.status === 'completed' ? 'View result' : 'Start exam', async () => {
        if (x.status === 'completed') {
          const result = await call(() => a.exam.result(x.id));
          showExamResult(result);
        } else {
          const started = await call(() => a.exam.start(x.id));
          showExamQuestions(started);
        }
      }, 'primary'));
      root.appendChild(card);
    }
  }

  function showExamQuestions(started) {
    if (started.__error) { host.appendChild(errorBox(started.__error)); return; }
    const panel = h('div', 'panel');
    panel.appendChild(h('h3', 'section__title', 'Answer the questions'));
    const answers = {};
    for (const q of (started.questions || [])) {
      const box = h('div', 'card');
      box.appendChild(h('div', 'card__title', q.prompt));
      const input = textInput('', 'Your answer');
      answers[q.id] = input;
      box.appendChild(input);
      panel.appendChild(box);
    }
    panel.appendChild(button('Submit exam', async () => {
      const payload = {};
      for (const [id, input] of Object.entries(answers)) payload[id] = input.value;
      const result = await call(() => api().exam.submit(started.id, payload));
      panel.replaceWith(showExamResultNode(result));
    }, 'primary'));
    host.appendChild(panel);
  }

  function showExamResult(result) {
    host.appendChild(showExamResultNode(result));
  }
  function showExamResultNode(result) {
    const panel = h('div', 'panel');
    if (result.__error) { panel.appendChild(errorBox(result.__error)); return panel; }
    panel.appendChild(h('h3', 'section__title', `Result ${result.score || 0}/${result.maxScore || 0}`));
    for (const q of (result.questions || [])) {
      const box = h('div', 'card');
      box.appendChild(h('div', 'card__title', q.prompt));
      box.appendChild(kv('Your answer', q.response));
      box.appendChild(kv('Expected', q.expected));
      box.appendChild(kv('Marks', q.marks));
      box.appendChild(kv('Verification', q.verification || (q.verified ? 'verified' : 'unverifiable')));
      if (q.solution) box.appendChild(h('div', 'card__sub', q.solution));
      box.appendChild(sourceList(q.sources));
      panel.appendChild(box);
    }
    return panel;
  }

  async function renderRoadmap(root) {
    const a = api();
    if (!courseId) {
      const courses = await call(() => a.courses.list());
      root.appendChild(title('Learning roadmap'));
      for (const c of (courses.__error ? [] : courses)) root.appendChild(button(c.title, () => openCourse(c.id), 'quiet'));
      return;
    }
    const data = await call(() => a.roadmap.get(courseId));
    root.appendChild(title('Learning roadmap', 'Prerequisites, parallel branches and milestones.'));
    if (data.__error) { root.appendChild(errorBox(data.__error)); return; }
    root.appendChild(kv('Progress', `${data.progress.percent}% · ${data.progress.completed}/${data.progress.total}`));
    root.appendChild(h('div', 'l3-caveat', data.caveat || ''));
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('viewBox', '0 0 1000 600');
    svg.setAttribute('class', 'l3-roadmap');
    const positions = new Map();
    for (const n of (data.nodes || [])) {
      let x = 60, y = 60;
      try { const meta = n.metadata || {}; x = Number(meta.x) || x; y = Number(meta.y) || y; } catch (_) {}
      positions.set(String(n.id), { x, y });
      const rect = document.createElementNS('http://www.w3.org/2000/svg', 'rect');
      rect.setAttribute('x', x); rect.setAttribute('y', y);
      rect.setAttribute('width', 200); rect.setAttribute('height', 64);
      rect.setAttribute('rx', 8); rect.setAttribute('class', `l3-node l3-node--${n.nodeType} l3-node--${n.status}`);
      svg.appendChild(rect);
      const label = document.createElementNS('http://www.w3.org/2000/svg', 'text');
      label.setAttribute('x', x + 10); label.setAttribute('y', y + 26);
      label.setAttribute('class', 'l3-node__label');
      label.textContent = String(n.label || n.nodeType).slice(0, 32);
      svg.appendChild(label);
      const status = document.createElementNS('http://www.w3.org/2000/svg', 'text');
      status.setAttribute('x', x + 10); status.setAttribute('y', y + 46);
      status.setAttribute('class', 'l3-node__status');
      status.textContent = n.status;
      svg.appendChild(status);
    }
    for (const e of (data.edges || [])) {
      const a1 = positions.get(String(e.from)); const b1 = positions.get(String(e.to));
      if (!a1 || !b1) continue;
      const line = document.createElementNS('http://www.w3.org/2000/svg', 'line');
      line.setAttribute('x1', a1.x + 200); line.setAttribute('y1', a1.y + 32);
      line.setAttribute('x2', b1.x); line.setAttribute('y2', b1.y + 32);
      line.setAttribute('class', `l3-edge l3-edge--${e.kind}`);
      svg.appendChild(line);
    }
    root.appendChild(svg);
    root.appendChild(h('h3', 'section__title', 'Remaining work'));
    for (const r of (data.progress.remaining || [])) root.appendChild(h('div', 'activity', r.label));
  }

  async function renderFormulas(root) {
    const a = api();
    root.appendChild(title('Formula explorer', 'LaTeX, variables, units, assumptions and a safe numeric evaluator.'));
    const query = textInput('', 'Search formulas by name, symbol or LaTeX');
    const results = h('div', 'results');
    async function search() {
      const r = await call(() => a.formula.search(query.value, { limit: 40 }));
      results.replaceChildren();
      if (r.__error) { results.appendChild(errorBox(r.__error)); return; }
      if (!r.length) { results.appendChild(empty('No formulas found', 'Search your indexed books or add a personal formula.')); return; }
      for (const f of r) {
        const card = h('div', 'card');
        card.appendChild(h('code', 'formula-latex', f.latex));
        card.appendChild(h('div', 'card__sub', f.name || 'Unnamed formula'));
        card.appendChild(sourceList(f.sources));
        const bindings = textInput('', 'e.g. m=2,v=3');
        card.appendChild(bindings);
        card.appendChild(button('Evaluate', async () => {
          const vars = {};
          for (const part of bindings.value.split(',')) {
            const [k, v] = part.split('=').map((s) => s && s.trim());
            if (k && v != null && v !== '') vars[k] = Number(v);
          }
          const out = await call(() => a.formula.evaluate(f.id, vars));
          const node = showEvaluation(out);
          card.appendChild(node);
        }, 'primary'));
        results.appendChild(card);
      }
    }
    query.addEventListener('input', () => { clearTimeout(search._t); search._t = setTimeout(search, 200); });
    root.appendChild(query);
    root.appendChild(results);
    await search();
  }

  function showEvaluation(out) {
    const box = h('div', 'eval');
    if (out.__error) { box.appendChild(errorBox(out.__error)); return box; }
    if (!out.ok) { box.appendChild(errorBox({ code: out.code, message: out.message })); return box; }
    box.appendChild(kv('Value', out.value));
    box.appendChild(kv('Unit', out.unit));
    box.appendChild(kv('Dimensional check', out.dimensionalCheck && out.dimensionalCheck.ok ? 'pass' : 'unverified'));
    box.appendChild(kv('Symbolic check', out.symbolicCheck || 'limited'));
    for (const step of (out.steps || [])) box.appendChild(h('div', 'activity', step));
    return box;
  }

  async function renderVisualize(root) {
    const a = api();
    root.appendChild(title('Interactive concept visualizer', 'Parameter-driven diagrams computed from real equations.'));
    const kinds = [
      ['orbital', 'Orbital mechanics'], ['projectile', 'Projectile motion'], ['wave', 'Wave propagation'],
      ['function', 'Functions & derivatives'], ['integral', 'Integrals'], ['dipole', 'Electromagnetism'],
      ['pv', 'Thermodynamic cycle'], ['molecule', 'Molecular structure'], ['control', 'Control systems']
    ];
    const selectKind = select(kinds, 'orbital');
    root.appendChild(field('Simulation', selectKind));
    const output = h('div', 'viz');
    root.appendChild(output);
    async function draw() {
      const list = await call(() => a.visualize.list({ limit: 1 }));
      let viz = list.__error ? null : (list.visualizations || list.items || [])[0];
      if (!viz) {
        const made = await call(() => a.visualize.create({ kind: selectKind.value, label: kinds.find((k) => k[0] === selectKind.value)[1] }));
        viz = made.__error ? null : made;
      } else {
        viz = await call(() => a.visualize.update(viz.id, { params: { kind: selectKind.value } }));
      }
      output.replaceChildren();
      if (!viz || viz.__error) { output.appendChild(errorBox(viz && viz.__error)); return; }
      const rendered = await call(() => a.visualize.render(viz.id, { format: 'html' }));
      if (rendered.__error) { output.appendChild(errorBox(rendered.__error)); return; }
      const fig = el('div');
      fig.innerHTML = rendered.markup || rendered.svg || '';
      output.appendChild(fig);
      if (rendered.sources) output.appendChild(sourceList(rendered.sources));
    }
    selectKind.addEventListener('change', draw);
    await draw();
  }

  /* ------------------------------------------------------------- controller */

  const RENDERERS = {
    home: renderHome, courses: renderCourses, course: renderCourse, concepts: renderConcepts,
    concept: renderConcept, review: renderReview, tutor: renderTutor, exams: renderExams,
    roadmap: renderRoadmap, formulas: renderFormulas, visualize: renderVisualize
  };

  function tabFor(s) {
    return ({ course: 'courses', concept: 'concepts' })[s] || s;
  }

  async function refresh() {
    if (!host) return;
    const id = ++requestId;
    const content = h('div', 'view');
    const nav = h('div', 'tabs');
    for (const [key, label] of TABS) {
      const b = button(label, () => go(key), tabFor(surface) === key ? 'tab active' : 'tab');
      b.className = `l3-tab${tabFor(surface) === key ? ' l3-tab--active' : ''}`;
      b.setAttribute('aria-current', tabFor(surface) === key ? 'page' : 'false');
      nav.appendChild(b);
    }
    content.appendChild(nav);
    const a = api();
    if (!a) {
      content.appendChild(empty('Advanced learning is unavailable', 'This build has no Batch 3 bridge. The existing Learn section is unchanged.'));
      host.replaceChildren(content);
      return;
    }
    const body = h('div', 'body');
    content.appendChild(body);
    host.replaceChildren(content);
    try { await RENDERERS[surface](body); } catch (err) { body.appendChild(errorBox(err)); }
    if (id !== requestId) return;
  }

  function go(next) {
    surface = next;
    refresh();
  }

  function mount(target) {
    host = target || document.getElementById('content');
    if (!host) return;
    surface = 'home';
    refresh();
  }

  window.Learn3 = { mount, go, refresh, isAvailable: () => !!api() };
})();
