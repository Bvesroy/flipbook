/* ============================================================================
   Quiz surface.

   A sheet, not a view: a quiz is a short task that should not make the reader
   lose their place in the dashboard. Setup → question → feedback → summary.

   The main process owns generation, grading and storage. This file owns the
   interaction only, and it never sees the correct answer before submitting.
   ========================================================================== */
(() => {
  const { toast } = window.FB;
  const api = () => window.flipbook.intelligence;

  let sheet = null;
  let options = null;
  let collections = [];
  let quiz = null;

  const state = {
    step: 'setup',
    loading: false,
    error: null,
    session: null,
    question: null,
    selectedChoice: null,
    response: '',
    feedback: null,
    answers: [],
    questionStartedAt: 0,
    config: {
      mode: 'single',
      bookId: null,
      subject: '',
      folderId: null,
      difficulty: 'medium',
      count: 8,
      adaptive: false,
      kinds: ['mcq', 'short', 'explain']
    }
  };

  function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text != null) node.textContent = String(text);
    return node;
  }

  function button(label, { primary = false, quiet = false, onClick = null, icon = null, disabled = false } = {}) {
    const node = el('button', `btn${primary ? ' btn--primary' : quiet ? ' btn--quiet' : ''}`);
    node.type = 'button';
    node.disabled = Boolean(disabled);
    if (icon && window.Icons) node.appendChild(window.Icons.icon(icon, { size: 13 }));
    if (label) node.appendChild(el('span', null, label));
    if (onClick) node.addEventListener('click', onClick);
    return node;
  }

  function close() {
    if (!sheet) return;
    sheet.remove();
    sheet = null;
    quiz = null;
    options = null;
    state.step = 'setup';
    state.session = null;
    state.question = null;
    state.feedback = null;
    state.answers = [];
    state.error = null;
  }

  function frame() {
    if (!sheet) {
      sheet = el('div', 'intel-sheet-scrim intel-quiz-scrim');
      sheet.addEventListener('mousedown', (event) => {
        if (event.target === sheet) close();
      });
      document.addEventListener('keydown', onKey);
    }
    sheet.replaceChildren();
    const panel = el('div', 'intel-sheet intel-quiz');
    panel.setAttribute('role', 'dialog');
    panel.setAttribute('aria-modal', 'true');
    panel.setAttribute('aria-label', 'Knowledge quiz');
    sheet.appendChild(panel);
    if (!document.body.contains(sheet)) document.body.appendChild(sheet);
    return panel;
  }

  function head(panel, title, subtitle) {
    const node = el('div', 'intel-sheet__head');
    const titles = el('div', 'intel-sheet__titles');
    titles.appendChild(el('h2', 'intel-sheet__title', title));
    if (subtitle) titles.appendChild(el('p', 'intel-sheet__sub', subtitle));
    node.appendChild(titles);
    const closeBtn = button('', { quiet: true, icon: 'xmark', onClick: close });
    closeBtn.classList.add('iconbtn', 'iconbtn--sm');
    closeBtn.setAttribute('aria-label', 'Close quiz');
    node.appendChild(closeBtn);
    panel.appendChild(node);
    return node;
  }

  function render() {
    const panel = frame();
    if (state.step === 'setup') renderSetup(panel);
    else if (state.step === 'run') renderRun(panel);
    else renderSummary(panel);
  }

  // -------------------------------- setup ---------------------------------

  function renderSetup(panel) {
    head(panel, 'New quiz', 'Questions are extracted from your documents and keep their page references.');
    const body = el('div', 'intel-sheet__body intel-quiz__body');

    if (state.loading && !options) {
      body.appendChild(el('p', 'intel-muted', 'Loading your documents…'));
      panel.appendChild(body);
      return;
    }
    if (state.error) {
      body.appendChild(el('p', 'intel-quiz__error', state.error));
      body.appendChild(button('Retry', { primary: true, onClick: loadOptions }));
      panel.appendChild(body);
      return;
    }
    if (!options) {
      panel.appendChild(body);
      loadOptions();
      return;
    }

    if (!options.documents.length) {
      body.appendChild(el('p', 'intel-muted', 'No documents are available to quiz you on yet.'));
      panel.appendChild(body);
      return;
    }

    // Mode
    body.appendChild(sectionTitle('Source'));
    const modes = [
      { id: 'single', label: 'One document', hint: 'Questions from a single paper or book' },
      { id: 'collection', label: 'A collection', hint: 'Everything in one collection' },
      { id: 'subject', label: 'A subject', hint: 'Documents sharing a subject' },
      { id: 'highlights', label: 'Highlights', hint: 'Only passages you marked' },
      { id: 'mixed', label: 'Mixed topics', hint: 'A sample across your library' }
    ];
    const modeGrid = el('div', 'intel-quiz__modes');
    for (const mode of modes) {
      const card = el('button', `intel-quiz__mode${state.config.mode === mode.id ? ' is-active' : ''}`);
      card.type = 'button';
      card.appendChild(el('span', 'intel-quiz__mode-label', mode.label));
      card.appendChild(el('span', 'intel-quiz__mode-hint', mode.hint));
      card.addEventListener('click', () => {
        state.config.mode = mode.id;
        state.config.bookId = null;
        state.config.folderId = null;
        render();
      });
      modeGrid.appendChild(card);
    }
    body.appendChild(modeGrid);

    // Source picker
    if (state.config.mode === 'single' || state.config.mode === 'highlights') {
      const documents = state.config.mode === 'highlights'
        ? options.documents.filter((doc) => doc.highlights > 0)
        : options.documents;
      if (!documents.length) {
        body.appendChild(el('p', 'intel-muted', 'No highlights have been made yet. Highlight a passage in the reader first.'));
      } else {
        const field = selectField('Document', documents.map((doc) => ({
          value: String(doc.bookId),
          label: `${doc.title}${doc.minutes ? ` · ${Math.round(doc.minutes)} min` : ''}${doc.highlights ? ` · ${doc.highlights} highlights` : ''}`
        })), state.config.bookId == null ? String(documents[0].bookId) : String(state.config.bookId), (value) => {
          state.config.bookId = Number(value);
        });
        if (state.config.bookId == null) state.config.bookId = documents[0].bookId;
        body.appendChild(field);
      }
    }
    if (state.config.mode === 'collection') {
      if (!collections.length) {
        body.appendChild(el('p', 'intel-muted', 'You have no collections yet. Create one from the sidebar first.'));
      } else {
        const field = selectField('Collection', collections.map((collection) => ({
          value: String(collection.id),
          label: `${collection.name} · ${collection.count || 0}`
        })), state.config.folderId == null ? String(collections[0].id) : String(state.config.folderId), (value) => {
          state.config.folderId = Number(value);
        });
        if (state.config.folderId == null) state.config.folderId = collections[0].id;
        body.appendChild(field);
      }
    }
    if (state.config.mode === 'subject') {
      if (!options.subjects.length) {
        body.appendChild(el('p', 'intel-muted', 'No subjects have been identified yet.'));
      } else {
        const field = selectField('Subject', options.subjects.map((subject) => ({
          value: subject.label,
          label: `${subject.label} · ${subject.documentCount}`
        })), state.config.subject || options.subjects[0].label, (value) => {
          state.config.subject = value;
        });
        if (!state.config.subject) state.config.subject = options.subjects[0].label;
        body.appendChild(field);
      }
    }

    // Difficulty + count
    body.appendChild(sectionTitle('Difficulty'));
    const difficultyRow = el('div', 'intel-quiz__row');
    const difficultyGroup = el('div', 'segmented');
    for (const level of ['easy', 'medium', 'hard']) {
      const btn = el('button', `segmented__btn${state.config.difficulty === level ? ' is-active' : ''}`, level[0].toUpperCase() + level.slice(1));
      btn.type = 'button';
      btn.addEventListener('click', () => {
        state.config.difficulty = level;
        render();
      });
      difficultyGroup.appendChild(btn);
    }
    difficultyRow.appendChild(difficultyGroup);

    const adaptive = el('label', 'intel-toggle');
    const adaptiveInput = document.createElement('input');
    adaptiveInput.type = 'checkbox';
    adaptiveInput.checked = state.config.adaptive;
    adaptiveInput.addEventListener('change', () => {
      state.config.adaptive = adaptiveInput.checked;
    });
    adaptive.appendChild(adaptiveInput);
    adaptive.appendChild(el('span', null, 'Adapt to my answers'));
    difficultyRow.appendChild(adaptive);
    body.appendChild(difficultyRow);

    // Question count
    body.appendChild(sectionTitle('Questions'));
    const countRow = el('div', 'intel-quiz__row');
    const range = document.createElement('input');
    range.type = 'range';
    range.min = '3';
    range.max = '20';
    range.step = '1';
    range.value = String(state.config.count);
    range.className = 'intel-quiz__range';
    range.setAttribute('aria-label', 'Number of questions');
    const countLabel = el('span', 'intel-quiz__count', `${state.config.count} questions`);
    range.addEventListener('input', () => {
      state.config.count = Number(range.value);
      countLabel.textContent = `${state.config.count} questions`;
    });
    countRow.append(range, countLabel);
    body.appendChild(countRow);

    // Question kinds
    body.appendChild(sectionTitle('Question types'));
    const kinds = el('div', 'intel-quiz__kinds');
    for (const kind of options.kinds) {
      const label = el('label', 'intel-toggle intel-toggle--chip');
      const input = document.createElement('input');
      input.type = 'checkbox';
      input.checked = state.config.kinds.includes(kind.id);
      input.addEventListener('change', () => {
        const set = new Set(state.config.kinds);
        if (input.checked) set.add(kind.id);
        else set.delete(kind.id);
        state.config.kinds = [...set];
      });
      label.appendChild(input);
      label.appendChild(el('span', null, kind.label));
      kinds.appendChild(label);
    }
    body.appendChild(kinds);

    const note = el('p', 'intel-footnote');
    note.textContent = 'Multiple choice is graded exactly. Short answers are graded on key concepts, with the threshold stated in the feedback. Concept explanations are self-assessed, because a machine cannot judge an explanation.';
    body.appendChild(note);

    panel.appendChild(body);
    const foot = el('div', 'intel-sheet__foot');
    foot.appendChild(button('Cancel', { quiet: true, onClick: close }));
    const disabled = state.loading || (state.config.mode === 'highlights' && !options.documents.some((doc) => doc.highlights > 0)) || state.config.kinds.length === 0;
    const start = button('Start quiz', { primary: true, disabled, onClick: startQuiz });
    foot.appendChild(start);
    panel.appendChild(foot);
  }

  function sectionTitle(text) {
    return el('h3', 'intel-quiz__section', text);
  }

  function selectField(label, entries, value, onChange) {
    const wrap = el('label', 'intel-field');
    wrap.appendChild(el('span', 'intel-field__label', label));
    const select = document.createElement('select');
    select.className = 'intel-select__input intel-select__input--wide';
    for (const entry of entries) {
      const option = document.createElement('option');
      option.value = entry.value;
      option.textContent = entry.label;
      if (entry.value === value) option.selected = true;
      select.appendChild(option);
    }
    select.addEventListener('change', () => onChange(select.value));
    wrap.appendChild(select);
    return wrap;
  }

  async function loadOptions() {
    state.loading = true;
    state.error = null;
    render();
    try {
      const [nextOptions, nextCollections] = await Promise.all([
        api().quizOptions(),
        window.flipbook.listFolders().catch(() => [])
      ]);
      options = nextOptions;
      collections = Array.isArray(nextCollections) ? nextCollections : [];
      if (!state.config.bookId && options.documents.length) state.config.bookId = options.documents[0].bookId;
      if (!state.config.subject && options.subjects.length) state.config.subject = options.subjects[0].label;
    } catch (err) {
      state.error = err.message || 'The quiz could not be prepared.';
    } finally {
      state.loading = false;
      render();
    }
  }

  // --------------------------------- run ----------------------------------

  async function startQuiz() {
    if (state.loading) return;
    state.loading = true;
    state.error = null;
    render();
    try {
      const payload = {
        mode: state.config.mode,
        bookIds: state.config.bookId != null ? [state.config.bookId] : undefined,
        subject: state.config.mode === 'subject' ? state.config.subject : undefined,
        folderId: state.config.mode === 'collection' ? state.config.folderId : undefined,
        difficulty: state.config.difficulty,
        count: state.config.count,
        adaptive: state.config.adaptive,
        kinds: state.config.kinds
      };
      const result = await api().quizCreate(payload);
      quiz = result;
      state.session = result.session;
      state.question = result.question;
      state.feedback = null;
      state.selectedChoice = null;
      state.response = '';
      state.answers = [];
      state.questionStartedAt = Date.now();
      state.step = result.question ? 'run' : 'summary';
      if (!result.question) await loadFullSession();
    } catch (err) {
      state.error = err.message || 'The quiz could not be started.';
    } finally {
      state.loading = false;
      render();
    }
  }

  function renderRun(panel) {
    if (!state.question) {
      state.step = 'summary';
      render();
      return;
    }
    const q = state.question;
    head(panel, `Question ${q.answered + 1} of ${q.total}`, `${q.kind === 'mcq' ? 'Multiple choice' : q.kind === 'short' ? 'Short answer' : 'Concept explanation'} · ${q.difficulty}${state.session && state.session.adaptive ? ' · adaptive' : ''}`);
    const body = el('div', 'intel-sheet__body intel-quiz__body');

    const progress = el('div', 'intel-quiz__progress');
    const bar = el('div', 'intel-quiz__progress-fill');
    bar.style.width = `${Math.round((q.answered / Math.max(1, q.total)) * 100)}%`;
    progress.appendChild(bar);
    body.appendChild(progress);

    body.appendChild(el('p', 'intel-quiz__prompt', q.prompt));
    body.appendChild(el('p', 'intel-quiz__source', `Source: ${q.sourceLabel} · ${q.source === 'highlight' ? 'your highlight' : q.source === 'abstract' ? 'abstract' : 'page text'}`));

    if (!state.feedback) {
      if (q.kind === 'mcq') {
        const list = el('div', 'intel-quiz__choices');
        (q.choices || []).forEach((choice, index) => {
          const node = el('button', `intel-quiz__choice${state.selectedChoice === choice ? ' is-selected' : ''}`);
          node.type = 'button';
          node.appendChild(el('span', 'intel-quiz__choice-key', String.fromCharCode(65 + index)));
          node.appendChild(el('span', 'intel-quiz__choice-text', choice));
          node.addEventListener('click', () => {
            state.selectedChoice = choice;
            state.response = choice;
            render();
          });
          list.appendChild(node);
        });
        body.appendChild(list);
      } else if (q.kind === 'short') {
        const area = document.createElement('textarea');
        area.className = 'intel-quiz__textarea';
        area.rows = 5;
        area.placeholder = 'Answer in one or two sentences, in your own words.';
        area.value = state.response;
        area.setAttribute('aria-label', 'Your answer');
        area.addEventListener('input', () => {
          state.response = area.value;
          submitBtn.disabled = state.response.trim().length < 4;
        });
        body.appendChild(area);
        setTimeout(() => area.focus(), 30);
      } else {
        const area = document.createElement('textarea');
        area.className = 'intel-quiz__textarea';
        area.rows = 5;
        area.placeholder = 'Explain it as you would to a colleague.';
        area.value = state.response;
        area.setAttribute('aria-label', 'Your explanation');
        area.addEventListener('input', () => {
          state.response = area.value;
        });
        body.appendChild(area);
        const selfRow = el('div', 'intel-quiz__row');
        selfRow.appendChild(el('span', 'intel-muted', 'Then judge your own explanation:'));
        const knew = button('I could explain this', {
          quiet: true,
          onClick: () => q.kind === 'explain' && submit('', true)
        });
        const review = button('I need to review it', {
          quiet: true,
          onClick: () => q.kind === 'explain' && submit('review', false)
        });
        selfRow.append(knew, review);
        body.appendChild(selfRow);
        setTimeout(() => area.focus(), 30);
      }
    } else {
      renderFeedback(body, q);
    }

    panel.appendChild(body);

    if (!state.feedback) {
      const foot = el('div', 'intel-sheet__foot');
      const hint = el('span', 'intel-muted intel-quiz__hint', q.kind === 'mcq' ? 'Choose one answer.' : 'Write freely; the key concepts are checked.');
      foot.appendChild(hint);
      var submitBtn = button('Submit', {
        primary: true,
        disabled: q.kind === 'mcq' ? !state.selectedChoice : state.response.trim().length < 4,
        onClick: () => submit(state.response, null)
      });
      foot.appendChild(submitBtn);
      panel.appendChild(foot);
    } else {
      const foot = el('div', 'intel-sheet__foot');
      foot.appendChild(button('End quiz', { quiet: true, onClick: finishEarly }));
      const isLast = state.feedback.finished;
      foot.appendChild(button(isLast ? 'See summary' : 'Next question', {
        primary: true,
        onClick: isLast ? showSummary : nextQuestion
      }));
      panel.appendChild(foot);
    }
  }

  function renderFeedback(body, question) {
    const fb = state.feedback;
    const box = el('div', `intel-quiz__feedback ${fb.correct ? 'is-correct' : 'is-wrong'}`);
    box.appendChild(el('span', 'intel-quiz__feedback-verdict', fb.correct ? 'Correct' : 'Not quite'));
    if (question.kind === 'explain') {
      box.appendChild(el('p', 'intel-quiz__feedback-text', fb.correct ? 'Logged as understood. The passage below is the reference.' : 'Logged for review. The passage below is what the document says.'));
    } else if (question.kind === 'short') {
      box.appendChild(el('p', 'intel-quiz__feedback-text',
        `Concept coverage: ${Math.round((fb.coverage || 0) * 100)}%. ${fb.correct ? 'That clears the threshold for this difficulty.' : `A short answer at this difficulty needs at least ${Math.round((question.difficulty === 'easy' ? 30 : question.difficulty === 'medium' ? 45 : 55))}% concept coverage.`}`));
    } else {
      box.appendChild(el('p', 'intel-quiz__feedback-text', fb.correct ? 'That is the term the passage uses.' : 'The passage uses a different term.'));
    }
    if (!fb.correct) {
      const answer = el('p', 'intel-quiz__answer');
      answer.appendChild(el('span', 'intel-quiz__answer-label', question.kind === 'mcq' ? 'Correct term: ' : 'Reference answer: '));
      answer.appendChild(el('span', null, fb.correctAnswer));
      box.appendChild(answer);
    }
    body.appendChild(box);

    const evidence = el('figure', 'intel-quiz__evidence');
    evidence.appendChild(el('blockquote', 'intel-quiz__quote', `“${fb.evidence.quote}”`));
    const caption = el('figcaption', 'intel-quiz__caption');
    caption.appendChild(el('span', null, fb.evidence.title || `Page ${fb.evidence.page}`));
    const open = button('Open page', {
      quiet: true,
      onClick: () => openPage(fb.evidence.bookId, fb.evidence.page)
    });
    caption.appendChild(open);
    evidence.appendChild(caption);
    body.appendChild(evidence);
  }

  async function submit(response, selfAssessed) {
    if (!state.question || state.loading) return;
    state.loading = true;
    try {
      const result = await api().quizAnswer({
        sessionId: state.session.id,
        questionId: state.question.id,
        response,
        selfAssessed,
        latencyMs: Date.now() - state.questionStartedAt
      });
      state.feedback = {
        ...result,
        finished: result.finished
      };
      state.session = result.session;
      state.answers.push({
        question: state.question,
        correct: result.correct,
        correctAnswer: result.correctAnswer,
        evidence: result.evidence
      });
    } catch (err) {
      toast(err.message || 'The answer could not be recorded.', { kind: 'error' });
    } finally {
      state.loading = false;
      render();
    }
  }

  async function nextQuestion() {
    if (state.loading) return;
    state.loading = true;
    try {
      const result = await api().quizNext(state.session.id);
      state.feedback = null;
      state.selectedChoice = null;
      state.response = '';
      if (!result.question) {
        state.session = result.session || state.session;
        await loadFullSession();
        state.step = 'summary';
      } else {
        state.question = result.question;
        state.session = result.session || state.session;
        state.questionStartedAt = Date.now();
      }
    } catch (err) {
      toast(err.message || 'The next question could not be generated.', { kind: 'error' });
    } finally {
      state.loading = false;
      render();
    }
  }

  async function finishEarly() {
    await loadFullSession();
    state.step = 'summary';
    render();
  }

  async function showSummary() {
    await loadFullSession();
    state.step = 'summary';
    render();
  }

  async function loadFullSession() {
    try {
      quiz = await api().quizSession(state.session.id);
      state.session = quiz;
    } catch (_) {
      /* the summary can render from the answers already held */
    }
  }

  // ------------------------------- summary --------------------------------

  function renderSummary(panel) {
    const session = state.session || {};
    const questions = (quiz && quiz.questions) || state.answers.map((entry) => ({
      ...entry.question,
      revealed: true,
      correct: entry.correct,
      correctAnswer: entry.correctAnswer,
      evidence: entry.evidence
    }));
    const answered = questions.filter((q) => q.revealed);
    const correct = answered.filter((q) => q.correct).length;
    const score = answered.length ? Math.round((correct / answered.length) * 100) : 0;

    head(panel, 'Quiz summary', session.completedAt ? 'Complete' : 'Ended early');
    const body = el('div', 'intel-sheet__body intel-quiz__body');

    const hero = el('div', 'intel-quiz__score');
    hero.appendChild(window.IntelCharts.donut(score, { label: 'Score', sublabel: 'score' }));
    const heroText = el('div', 'intel-quiz__score-text');
    heroText.appendChild(el('h3', 'intel-quiz__score-title', answered.length ? `${correct} of ${answered.length} correct` : 'No answers recorded'));
    heroText.appendChild(el('p', 'intel-muted', session.difficulty ? `Difficulty: ${session.difficulty}${session.adaptive ? ' (adaptive)' : ''}` : ''));
    hero.appendChild(heroText);
    body.appendChild(hero);

    if (answered.length) {
      const list = el('div', 'intel-quiz__review');
      answered.forEach((question, index) => {
        const row = el('details', `intel-quiz__review-row ${question.correct ? 'is-correct' : 'is-wrong'}`);
        const summary = el('summary', 'intel-quiz__review-head');
        summary.appendChild(el('span', `intel-quiz__review-mark`, question.correct ? '✓' : '✕'));
        summary.appendChild(el('span', 'intel-quiz__review-prompt', question.prompt.split('\n')[0]));
        summary.appendChild(el('span', 'intel-quiz__review-page', `p.${question.page || '—'}`));
        row.appendChild(summary);
        const detail = el('div', 'intel-quiz__review-detail');
        if (!question.correct) {
          detail.appendChild(el('p', null, `Reference answer: ${question.correctAnswer}`));
        }
        if (question.evidence) {
          detail.appendChild(el('blockquote', 'intel-quiz__quote', `“${question.evidence.quote}”`));
          detail.appendChild(button('Open page', { quiet: true, onClick: () => openPage(question.evidence.bookId, question.evidence.page) }));
        }
        row.appendChild(detail);
        list.appendChild(row);
      });
      body.appendChild(list);
    } else {
      body.appendChild(el('p', 'intel-muted', 'This quiz was closed before any answer was submitted. Nothing was scored.'));
    }

    body.appendChild(el('p', 'intel-footnote',
      'Scores describe recall of the specific passages asked about, in this app. They are not a measurement of knowledge, expertise or understanding.'));

    panel.appendChild(body);
    const foot = el('div', 'intel-sheet__foot');
    foot.appendChild(button('Close', { quiet: true, onClick: close }));
    foot.appendChild(button('Another quiz', {
      primary: true,
      onClick: () => {
        state.step = 'setup';
        state.session = null;
        state.question = null;
        state.feedback = null;
        state.answers = [];
        quiz = null;
        render();
      }
    }));
    panel.appendChild(foot);
  }

  // ------------------------------- plumbing -------------------------------

  function openPage(bookId, page) {
    if (bookId == null) return;
    close();
    if (!window.Reader || !window.Reader.openBook) return;
    Promise.resolve(window.Reader.openBook(bookId)).then(() => {
      if (page && window.Reader.goToPageNumber) setTimeout(() => window.Reader.goToPageNumber(page), 180);
    }).catch(() => {});
  }

  function onKey(event) {
    if (!sheet) return;
    if (event.key === 'Escape') {
      event.preventDefault();
      close();
      return;
    }
    if (state.step !== 'run' || !state.question || state.feedback) return;
    if (state.question.kind === 'mcq') {
      const index = '1234'.indexOf(event.key);
      if (index >= 0 && state.question.choices && state.question.choices[index]) {
        state.selectedChoice = state.question.choices[index];
        state.response = state.selectedChoice;
        render();
      }
      if (event.key === 'Enter' && state.selectedChoice) submit(state.response, null);
    }
  }

  window.IntelligenceQuiz = {
    open(preset = {}) {
      if (preset.subject) state.config.subject = preset.subject;
      if (!options) {
        state.loading = true;
      }
      state.step = 'setup';
      state.error = null;
      render();
      if (!options) loadOptions();
    },
    close
  };
})();
