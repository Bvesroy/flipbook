/* ============================================================================
   Home Recommendations & Intelligent Curation
   Renders the intelligent Home-only sections:
     1. Recently Read (engagement-weighted recency & progress)
     2. Recommended For You (Most Interested) — local multi-signal engine
        enhanced with Gemini AI when configured.
   ========================================================================== */
(() => {
  const { toast } = window.FB || {};

  let cachedResult = null;
  let cachedAt = 0;
  let activeModal = null;
  const CACHE_TTL_MS = 30 * 1000;

  function invalidate() {
    cachedResult = null;
    cachedAt = 0;
  }

  function closeModal() {
    if (activeModal) {
      activeModal.remove();
      activeModal = null;
    }
  }

  function openGeminiKeyModal({ onConfigured } = {}) {
    closeModal();
    const backdrop = document.createElement('div');
    backdrop.className = 'home-rec-modal__backdrop';

    const modal = document.createElement('div');
    modal.className = 'home-rec-modal';
    modal.setAttribute('role', 'dialog');
    modal.setAttribute('aria-modal', 'true');
    modal.setAttribute('aria-label', 'Configure Gemini API Key');

    const title = document.createElement('h3');
    title.className = 'home-rec-modal__title';
    title.textContent = 'Set Gemini API Key';

    const desc = document.createElement('p');
    desc.className = 'home-rec-modal__desc';
    desc.textContent = 'Enhance Home recommendations with Google Gemini AI semantic reranking and personalized reading reasons. Your key is stored locally.';

    const input = document.createElement('input');
    input.className = 'home-rec-modal__input';
    input.type = 'password';
    input.placeholder = 'AIza...';
    input.autocomplete = 'off';
    input.spellcheck = false;

    const status = document.createElement('div');
    status.className = 'home-rec-modal__status';

    const actions = document.createElement('div');
    actions.className = 'home-rec-modal__actions';

    const settingsLink = document.createElement('button');
    settingsLink.type = 'button';
    settingsLink.className = 'home-rec-modal__link';
    settingsLink.textContent = 'Open AI Settings…';
    settingsLink.addEventListener('click', () => {
      closeModal();
      if (window.SettingsShell && typeof window.SettingsShell.open === 'function') {
        window.SettingsShell.open('ai');
      } else if (window.Store && typeof window.Store.navigate === 'function') {
        window.Store.navigate('settings');
      }
    });

    const right = document.createElement('div');
    right.className = 'home-rec-modal__actions-right';

    const cancelBtn = document.createElement('button');
    cancelBtn.type = 'button';
    cancelBtn.className = 'home-rec-modal__btn';
    cancelBtn.textContent = 'Cancel';
    cancelBtn.addEventListener('click', closeModal);

    const saveBtn = document.createElement('button');
    saveBtn.type = 'button';
    saveBtn.className = 'home-rec-modal__btn home-rec-modal__btn--primary';
    saveBtn.textContent = 'Save & Enable';

    const submit = async () => {
      const apiKey = input.value.trim();
      if (!apiKey) {
        status.textContent = 'Please enter a Gemini API key.';
        status.className = 'home-rec-modal__status home-rec-modal__status--error';
        input.focus();
        return;
      }
      saveBtn.disabled = true;
      saveBtn.textContent = 'Saving…';
      status.textContent = 'Configuring Gemini provider…';
      status.className = 'home-rec-modal__status';
      try {
        const aiApi = window.flipbook && window.flipbook.ai;
        if (!aiApi || typeof aiApi.configure !== 'function') {
          throw new Error('AI configuration API is unavailable.');
        }
        const res = await aiApi.configure({ provider: 'gemini', apiKey });
        if (res && res.ok === false) {
          throw new Error(res.error || 'Failed to save Gemini API key.');
        }
        closeModal();
        invalidate();
        if (typeof toast === 'function') toast('Gemini AI enabled for Home recommendations');
        if (typeof onConfigured === 'function') await onConfigured();
      } catch (err) {
        status.textContent = err && err.message ? err.message : 'Failed to save API key.';
        status.className = 'home-rec-modal__status home-rec-modal__status--error';
        saveBtn.disabled = false;
        saveBtn.textContent = 'Save & Enable';
      }
    };

    saveBtn.addEventListener('click', submit);
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        void submit();
      } else if (e.key === 'Escape') {
        e.preventDefault();
        closeModal();
      }
    });

    backdrop.addEventListener('click', (e) => {
      if (e.target === backdrop) closeModal();
    });

    right.appendChild(cancelBtn);
    right.appendChild(saveBtn);
    actions.appendChild(settingsLink);
    actions.appendChild(right);

    modal.appendChild(title);
    modal.appendChild(desc);
    modal.appendChild(input);
    modal.appendChild(status);
    modal.appendChild(actions);
    backdrop.appendChild(modal);
    document.body.appendChild(backdrop);
    activeModal = backdrop;
    setTimeout(() => input.focus(), 20);
  }

  function progressRatio(book) {
    if (!book || !book.page_count || !book.last_page) return 0;
    return Math.max(0, Math.min(1, book.last_page / book.page_count));
  }

  function attachBookCover(coverEl, book, helpers) {
    if (helpers && typeof helpers.mountThumbnail === 'function') {
      helpers.mountThumbnail(coverEl, book, 'grid');
    } else if (window.Library && typeof window.Library.thumbInto === 'function') {
      window.Library.thumbInto(coverEl, book, 'grid');
    }
  }

  function openBookFrom(coverEl, book, helpers) {
    if (helpers && typeof helpers.openBook === 'function') {
      helpers.openBook(coverEl, book);
    } else if (window.Library && typeof window.Library.openBook === 'function') {
      if (window.OpenEffect && coverEl) window.OpenEffect.captureFrom(coverEl);
      window.Library.openBook(book);
    }
  }

  function attachTags(container, book, onTagsChanged) {
    if (!window.TagPicker || typeof window.TagPicker.renderBookTags !== 'function') return;
    const tagHost = document.createElement('div');
    tagHost.className = 'home-rec__tags';
    tagHost.addEventListener('click', (e) => e.stopPropagation());
    tagHost.addEventListener('dblclick', (e) => e.stopPropagation());
    container.appendChild(tagHost);
    window.TagPicker.renderBookTags(tagHost, book, {
      compact: true,
      onChange: () => {
        invalidate();
        if (typeof onTagsChanged === 'function') onTagsChanged();
      }
    });
  }

  function renderRecentlyReadCard(book, helpers, onTagsChanged) {
    const card = document.createElement('div');
    card.className = 'home-rec__recent-card';
    card.setAttribute('role', 'button');
    card.tabIndex = 0;
    card.dataset.id = String(book.id);

    const cover = document.createElement('div');
    cover.className = 'home-rec__cover';
    attachBookCover(cover, book, helpers);

    const body = document.createElement('div');
    body.className = 'home-rec__body';

    const title = document.createElement('div');
    title.className = 'home-rec__book-title';
    if (window.StatusIndicator) {
      window.StatusIndicator.attachToFilename(title, book, book.title || 'Untitled', {
        textClassName: 'home-rec__book-title-text'
      });
    } else {
      title.textContent = book.title || 'Untitled';
    }

    const meta = document.createElement('div');
    meta.className = 'home-rec__book-meta';
    const bits = [];
    if (book.author) bits.push(book.author);
    if (book.format && String(book.format).toLowerCase() !== 'pdf') {
      bits.push(String(book.format).toUpperCase());
    }
    if (book.page_count && book.last_page) {
      bits.push(`Page ${book.last_page} of ${book.page_count}`);
    } else if (book.page_count) {
      bits.push(`${book.page_count} pages`);
    }
    meta.textContent = bits.join(' · ') || 'Ready to read';

    const progRow = document.createElement('div');
    progRow.className = 'home-rec__progress-row';
    const bar = document.createElement('div');
    bar.className = 'progress';
    const fill = document.createElement('div');
    fill.className = 'progress__fill';
    const ratio = progressRatio(book);
    fill.style.transform = `scaleX(${ratio})`;
    bar.appendChild(fill);
    const pct = document.createElement('span');
    pct.className = 'progress__pct';
    pct.textContent = `${Math.round(ratio * 100)}%`;
    progRow.appendChild(bar);
    progRow.appendChild(pct);

    body.appendChild(title);
    body.appendChild(meta);
    body.appendChild(progRow);
    attachTags(body, book, onTagsChanged);

    card.appendChild(cover);
    card.appendChild(body);

    card.addEventListener('click', () => openBookFrom(cover, book, helpers));
    card.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        openBookFrom(cover, book, helpers);
      }
    });
    if (helpers && typeof helpers.showBookMenu === 'function') {
      card.addEventListener('contextmenu', (e) => helpers.showBookMenu(e, book));
    }

    return card;
  }

  function renderRecommendedCard(book, helpers, onTagsChanged) {
    const card = document.createElement('div');
    card.className = 'home-rec__rec-card';
    card.setAttribute('role', 'button');
    card.tabIndex = 0;
    card.dataset.id = String(book.id);

    const top = document.createElement('div');
    top.className = 'home-rec__rec-top';

    const cover = document.createElement('div');
    cover.className = 'home-rec__cover';
    attachBookCover(cover, book, helpers);

    const info = document.createElement('div');
    info.className = 'home-rec__rec-info';

    if (typeof book.score === 'number' && !Number.isNaN(book.score)) {
      const scoreBadge = document.createElement('span');
      scoreBadge.className = 'home-rec__score-badge';
      scoreBadge.textContent = `${Math.max(1, Math.min(100, Math.round(book.score)))}% match`;
      info.appendChild(scoreBadge);
    }

    const title = document.createElement('div');
    title.className = 'home-rec__book-title';
    if (window.StatusIndicator) {
      window.StatusIndicator.attachToFilename(title, book, book.title || 'Untitled', {
        textClassName: 'home-rec__book-title-text'
      });
    } else {
      title.textContent = book.title || 'Untitled';
    }
    info.appendChild(title);

    const meta = document.createElement('div');
    meta.className = 'home-rec__book-meta';
    const metaBits = [];
    if (book.author) metaBits.push(book.author);
    if (book.format && String(book.format).toLowerCase() !== 'pdf') {
      metaBits.push(String(book.format).toUpperCase());
    } else if (book.page_count) {
      metaBits.push(`${book.page_count} pages`);
    }
    meta.textContent = metaBits.join(' · ') || 'In your library';
    info.appendChild(meta);

    top.appendChild(cover);
    top.appendChild(info);
    card.appendChild(top);

    const reasons = Array.isArray(book.reasons) ? book.reasons.slice(0, 3) : [];
    if (reasons.length) {
      const reasonWrap = document.createElement('div');
      reasonWrap.className = 'home-rec__reasons';
      for (const r of reasons) {
        const pill = document.createElement('span');
        pill.className = 'home-rec__reason-pill';
        pill.textContent = String(r);
        pill.title = String(r);
        reasonWrap.appendChild(pill);
      }
      card.appendChild(reasonWrap);
    }

    attachTags(card, book, onTagsChanged);

    card.addEventListener('click', () => openBookFrom(cover, book, helpers));
    card.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        openBookFrom(cover, book, helpers);
      }
    });
    if (helpers && typeof helpers.showBookMenu === 'function') {
      card.addEventListener('contextmenu', (e) => helpers.showBookMenu(e, book));
    }

    return card;
  }

  function renderSections(root, data, home, helpers, state) {
    const recentlyRead = (data && Array.isArray(data.recentlyRead) && data.recentlyRead.length)
      ? data.recentlyRead
      : (home && Array.isArray(home.inProgress) ? home.inProgress.slice(0, 6) : []);

    const recommended = (data && Array.isArray(data.recommended)) ? data.recommended : [];
    const engine = (data && data.engine) || { mode: 'local-algorithm', geminiConfigured: false };
    const isGemini = engine.mode === 'gemini';

    const frag = document.createDocumentFragment();

    // ---- 1. Recently Read ----
    if (recentlyRead.length > 0) {
      const sec = document.createElement('section');
      sec.className = 'home-rec__section';

      const head = document.createElement('div');
      head.className = 'home-rec__head';

      const tg = document.createElement('div');
      tg.className = 'home-rec__title-group';
      const h3 = document.createElement('h3');
      h3.className = 'home-rec__title';
      h3.textContent = 'Recently Read';
      const sub = document.createElement('span');
      sub.className = 'home-rec__subtitle';
      sub.textContent = `${recentlyRead.length} active`;
      tg.appendChild(h3);
      tg.appendChild(sub);

      head.appendChild(tg);

      if (window.Store && typeof window.Store.navigate === 'function') {
        const allBtn = document.createElement('button');
        allBtn.type = 'button';
        allBtn.className = 'section__action';
        allBtn.textContent = 'All in progress';
        allBtn.addEventListener('click', () => window.Store.navigate('reading'));
        head.appendChild(allBtn);
      }

      const grid = document.createElement('div');
      grid.className = 'home-rec__recent-grid';
      for (const book of recentlyRead.slice(0, 6)) {
        grid.appendChild(renderRecentlyReadCard(book, helpers, () => state.refresh(false)));
      }

      sec.appendChild(head);
      sec.appendChild(grid);
      frag.appendChild(sec);
    }

    // ---- 2. Recommended For You (Most Interested) ----
    const recSec = document.createElement('section');
    recSec.className = 'home-rec__section';

    const recHead = document.createElement('div');
    recHead.className = 'home-rec__head';

    const recTg = document.createElement('div');
    recTg.className = 'home-rec__title-group';
    const recH3 = document.createElement('h3');
    recH3.className = 'home-rec__title';
    recH3.textContent = 'Recommended For You';
    const recSub = document.createElement('span');
    recSub.className = 'home-rec__subtitle';
    recSub.textContent = 'Most Interested';
    recTg.appendChild(recH3);
    recTg.appendChild(recSub);

    const controls = document.createElement('div');
    controls.className = 'home-rec__controls';

    const enginePill = document.createElement('span');
    enginePill.className = 'home-rec__engine-pill' + (isGemini ? ' home-rec__engine-pill--gemini' : '');
    const dot = document.createElement('span');
    dot.className = 'home-rec__engine-dot';
    const engineLabel = document.createElement('span');
    engineLabel.textContent = isGemini ? 'Gemini AI' : 'Smart Engine';
    enginePill.appendChild(dot);
    enginePill.appendChild(engineLabel);
    if (engine.model && isGemini) enginePill.title = `Powered by ${engine.model}`;

    const refreshBtn = document.createElement('button');
    refreshBtn.type = 'button';
    refreshBtn.className = 'home-rec__btn' + (state.loading ? ' is-spinning' : '');
    refreshBtn.disabled = !!state.loading;
    refreshBtn.textContent = state.loading ? 'Refreshing…' : 'Refresh';
    refreshBtn.addEventListener('click', () => state.refresh(true));

    const keyBtn = document.createElement('button');
    keyBtn.type = 'button';
    keyBtn.className = 'home-rec__btn' + (!engine.geminiConfigured ? ' home-rec__btn--accent' : '');
    keyBtn.textContent = engine.geminiConfigured ? 'Gemini Key' : 'Set Gemini API Key';
    keyBtn.addEventListener('click', () => {
      openGeminiKeyModal({
        onConfigured: () => state.refresh(true)
      });
    });

    controls.appendChild(enginePill);
    controls.appendChild(refreshBtn);
    controls.appendChild(keyBtn);

    recHead.appendChild(recTg);
    recHead.appendChild(controls);
    recSec.appendChild(recHead);

    if (recommended.length > 0) {
      const recGrid = document.createElement('div');
      recGrid.className = 'home-rec__rec-grid';
      for (const book of recommended.slice(0, 8)) {
        recGrid.appendChild(renderRecommendedCard(book, helpers, () => state.refresh(false)));
      }
      recSec.appendChild(recGrid);
    } else if (state.loading) {
      const recGrid = document.createElement('div');
      recGrid.className = 'home-rec__rec-grid';
      for (let i = 0; i < 4; i++) {
        const sk = document.createElement('div');
        sk.className = 'home-rec__skeleton';
        recGrid.appendChild(sk);
      }
      recSec.appendChild(recGrid);
    } else {
      const empty = document.createElement('div');
      empty.className = 'home-rec__empty';
      empty.textContent = 'Open, favorite, or tag a few books to build personalized recommendations.';
      recSec.appendChild(empty);
    }

    frag.appendChild(recSec);

    // ---- 3. Academy Learning Hub ----
    const academyHub = data && data.academyHub;
    if (academyHub && academyHub.available) {
      frag.appendChild(renderAcademyHubSection(academyHub));
    }

    root.replaceChildren(frag);
  }

  function openInAcademy(courseId, lessonId) {
    if (window.Store && typeof window.Store.navigate === 'function') {
      window.Store.navigate('academy', {
        academyCourseId: courseId || null,
        academyLessonId: lessonId || null
      });
    }
    if (courseId && window.AcademyView && typeof window.AcademyView.openCourse === 'function') {
      setTimeout(() => {
        try {
          if (window.AcademyView && typeof window.AcademyView.openCourse === 'function') {
            window.AcademyView.openCourse(courseId, lessonId || undefined);
          }
        } catch (_) {}
      }, 0);
    }
  }

  function createAcademySubhead(label, countText) {
    const subhead = document.createElement('div');
    subhead.className = 'home-rec__academy-subhead';
    const title = document.createElement('span');
    title.className = 'home-rec__academy-subtitle';
    title.textContent = label;
    subhead.appendChild(title);
    if (countText) {
      const count = document.createElement('span');
      count.className = 'home-rec__subtitle';
      count.textContent = countText;
      subhead.appendChild(count);
    }
    return subhead;
  }

  function renderAcademyHubSection(hub) {
    const sec = document.createElement('section');
    sec.className = 'home-rec__section home-rec__academy';

    const head = document.createElement('div');
    head.className = 'home-rec__head';

    const tg = document.createElement('div');
    tg.className = 'home-rec__title-group';
    const h3 = document.createElement('h3');
    h3.className = 'home-rec__title';
    h3.textContent = 'Academy Learning Hub';
    const wp = hub.weeklyProgress || { completedThisWeek: 0, weeklyGoal: 5, streakWeeks: 0 };
    const sub = document.createElement('span');
    sub.className = 'home-rec__subtitle';
    sub.textContent = `${wp.completedThisWeek}/${wp.weeklyGoal} weekly lessons`;
    tg.appendChild(h3);
    tg.appendChild(sub);

    const controls = document.createElement('div');
    controls.className = 'home-rec__controls';

    const streakPill = document.createElement('span');
    streakPill.className = 'home-rec__engine-pill' + (wp.completedThisWeek >= wp.weeklyGoal ? ' home-rec__engine-pill--gemini' : '');
    const dot = document.createElement('span');
    dot.className = 'home-rec__engine-dot';
    const streakLabel = document.createElement('span');
    streakLabel.textContent = wp.streakWeeks > 0
      ? `${wp.streakWeeks}w streak · ${wp.completedThisWeek}/${wp.weeklyGoal}`
      : `Goal ${wp.completedThisWeek}/${wp.weeklyGoal}`;
    streakPill.appendChild(dot);
    streakPill.appendChild(streakLabel);
    controls.appendChild(streakPill);

    const openAllBtn = document.createElement('button');
    openAllBtn.type = 'button';
    openAllBtn.className = 'section__action';
    openAllBtn.textContent = 'Open Academy';
    openAllBtn.addEventListener('click', () => openInAcademy(null, null));
    controls.appendChild(openAllBtn);

    head.appendChild(tg);
    head.appendChild(controls);
    sec.appendChild(head);

    // Continue Watching
    const continueWatching = Array.isArray(hub.continueWatching) ? hub.continueWatching : [];
    if (continueWatching.length > 0) {
      sec.appendChild(createAcademySubhead('Continue Watching', `${continueWatching.length} active`));
      const grid = document.createElement('div');
      grid.className = 'home-rec__academy-grid';
      for (const item of continueWatching.slice(0, 4)) {
        const card = document.createElement('button');
        card.type = 'button';
        card.className = 'home-rec__academy-card';
        card.addEventListener('click', () => openInAcademy(item.courseId, item.lessonId));

        const top = document.createElement('div');
        top.className = 'home-rec__academy-card-top';
        const code = document.createElement('span');
        code.className = 'home-rec__academy-code';
        code.textContent = item.code || 'COURSE';
        const pct = document.createElement('span');
        pct.className = 'home-rec__academy-pct';
        pct.textContent = `${item.pct || 0}%`;
        top.appendChild(code);
        top.appendChild(pct);

        const title = document.createElement('div');
        title.className = 'home-rec__academy-card-title';
        title.textContent = item.title;

        const lesson = document.createElement('div');
        lesson.className = 'home-rec__academy-card-meta';
        lesson.textContent = item.lessonTitle || `Lesson ${item.lessonId}`;

        const bar = document.createElement('div');
        bar.className = 'home-rec__progress-track';
        const fill = document.createElement('div');
        fill.className = 'home-rec__progress-fill';
        fill.style.width = `${Math.max(4, Math.min(100, item.pct || 0))}%`;
        bar.appendChild(fill);

        card.appendChild(top);
        card.appendChild(title);
        card.appendChild(lesson);
        card.appendChild(bar);
        grid.appendChild(card);
      }
      sec.appendChild(grid);
    }

    // Current Learning Paths
    const paths = Array.isArray(hub.currentLearningPaths) ? hub.currentLearningPaths : [];
    if (paths.length > 0) {
      sec.appendChild(createAcademySubhead('Learning Paths'));
      const pathGrid = document.createElement('div');
      pathGrid.className = 'home-rec__academy-grid';
      for (const path of paths.slice(0, 4)) {
        const card = document.createElement('button');
        card.type = 'button';
        card.className = 'home-rec__academy-card';
        card.addEventListener('click', () => openInAcademy(path.nextCourseId, path.nextLessonId));

        const top = document.createElement('div');
        top.className = 'home-rec__academy-card-top';
        const lvl = document.createElement('span');
        lvl.className = 'home-rec__academy-code';
        lvl.textContent = path.level || 'Path';
        const pct = document.createElement('span');
        pct.className = 'home-rec__academy-pct';
        pct.textContent = `${path.completedCourses}/${path.totalCourses} courses`;
        top.appendChild(lvl);
        top.appendChild(pct);

        const title = document.createElement('div');
        title.className = 'home-rec__academy-card-title';
        title.textContent = path.title;

        const bar = document.createElement('div');
        bar.className = 'home-rec__progress-track';
        const fill = document.createElement('div');
        fill.className = 'home-rec__progress-fill';
        fill.style.width = `${Math.max(0, Math.min(100, path.pct || 0))}%`;
        bar.appendChild(fill);

        card.appendChild(top);
        card.appendChild(title);
        card.appendChild(bar);
        pathGrid.appendChild(card);
      }
      sec.appendChild(pathGrid);
    }

    // Recommended Courses (matched against recent reading/research)
    const recCourses = Array.isArray(hub.recommendedCourses) ? hub.recommendedCourses : [];
    if (recCourses.length > 0) {
      sec.appendChild(createAcademySubhead('Recommended Courses For Your Reading'));
      const recGrid = document.createElement('div');
      recGrid.className = 'home-rec__academy-grid';
      for (const course of recCourses.slice(0, 4)) {
        const card = document.createElement('button');
        card.type = 'button';
        card.className = 'home-rec__academy-card';
        card.addEventListener('click', () => openInAcademy(course.id, null));

        const top = document.createElement('div');
        top.className = 'home-rec__academy-card-top';
        const code = document.createElement('span');
        code.className = 'home-rec__academy-code';
        code.textContent = course.code || course.category.toUpperCase();
        const inst = document.createElement('span');
        inst.className = 'home-rec__academy-pct';
        inst.textContent = course.institution || course.difficulty;
        top.appendChild(code);
        top.appendChild(inst);

        const title = document.createElement('div');
        title.className = 'home-rec__academy-card-title';
        title.textContent = course.title;

        const reason = document.createElement('div');
        reason.className = 'home-rec__academy-reason';
        reason.textContent = course.reason || `${course.lectureCount || 0} lectures`;

        card.appendChild(top);
        card.appendChild(title);
        card.appendChild(reason);
        recGrid.appendChild(card);
      }
      sec.appendChild(recGrid);
    }

    // Pending Lessons & Recently Opened Courses
    const pendingLessons = Array.isArray(hub.pendingLessons) ? hub.pendingLessons : [];
    const recentCourses = Array.isArray(hub.recentlyOpenedCourses) ? hub.recentlyOpenedCourses : [];
    if (pendingLessons.length > 0 || recentCourses.length > 0) {
      sec.appendChild(createAcademySubhead('Pending Lessons & Recently Opened'));
      const chips = document.createElement('div');
      chips.className = 'home-rec__academy-chips';
      for (const pl of pendingLessons.slice(0, 4)) {
        const chip = document.createElement('button');
        chip.type = 'button';
        chip.className = 'home-rec__academy-chip';
        chip.textContent = `${pl.courseCode}: ${pl.lessonTitle}`;
        chip.title = `${pl.courseTitle} — ${pl.lessonTitle}`;
        chip.addEventListener('click', () => openInAcademy(pl.courseId, pl.lessonId));
        chips.appendChild(chip);
      }
      for (const rc of recentCourses.slice(0, 4)) {
        const chip = document.createElement('button');
        chip.type = 'button';
        chip.className = 'home-rec__academy-chip home-rec__academy-chip--subtle';
        chip.textContent = `${rc.code} · ${rc.title} (${rc.pct}%)`;
        chip.addEventListener('click', () => openInAcademy(rc.id, rc.nextLessonId));
        chips.appendChild(chip);
      }
      sec.appendChild(chips);
    }

    // Recent Study Notes & Connected Research
    const studyNotes = Array.isArray(hub.recentStudyNotes) ? hub.recentStudyNotes : [];
    const connected = Array.isArray(hub.connectedResearch) ? hub.connectedResearch : [];
    if (studyNotes.length > 0 || connected.length > 0) {
      sec.appendChild(createAcademySubhead('Study Notes & Connected Research'));
      const notesGrid = document.createElement('div');
      notesGrid.className = 'home-rec__academy-grid';
      for (const n of studyNotes.slice(0, 2)) {
        const card = document.createElement('button');
        card.type = 'button';
        card.className = 'home-rec__academy-card';
        card.addEventListener('click', () => openInAcademy(n.courseId, null));
        const top = document.createElement('div');
        top.className = 'home-rec__academy-card-top';
        const tag = document.createElement('span');
        tag.className = 'home-rec__academy-code';
        tag.textContent = `${n.code} · Note`;
        top.appendChild(tag);
        const title = document.createElement('div');
        title.className = 'home-rec__academy-card-title';
        title.textContent = n.title;
        const body = document.createElement('div');
        body.className = 'home-rec__academy-card-meta';
        body.textContent = n.note;
        card.appendChild(top);
        card.appendChild(title);
        card.appendChild(body);
        notesGrid.appendChild(card);
      }
      for (const link of connected.slice(0, 2)) {
        const card = document.createElement('button');
        card.type = 'button';
        card.className = 'home-rec__academy-card';
        card.addEventListener('click', () => openInAcademy(link.courseId, link.lessonId));
        const top = document.createElement('div');
        top.className = 'home-rec__academy-card-top';
        const tag = document.createElement('span');
        tag.className = 'home-rec__academy-code';
        tag.textContent = `${link.courseCode} ↔ ${link.targetType}`;
        top.appendChild(tag);
        const title = document.createElement('div');
        title.className = 'home-rec__academy-card-title';
        title.textContent = link.label || link.courseTitle;
        const body = document.createElement('div');
        body.className = 'home-rec__academy-card-meta';
        body.textContent = link.quote || link.courseTitle;
        card.appendChild(top);
        card.appendChild(title);
        card.appendChild(body);
        notesGrid.appendChild(card);
      }
      sec.appendChild(notesGrid);
    }

    return sec;
  }

  async function fetchRecommendations(forceRefresh = false) {
    const fb = window.flipbook;
    if (!fb) return null;

    if (!forceRefresh && cachedResult && Date.now() - cachedAt < CACHE_TTL_MS) {
      return cachedResult;
    }

    let res = null;
    if (forceRefresh && typeof fb.refreshHomeRecommendations === 'function') {
      res = await fb.refreshHomeRecommendations();
    } else if (typeof fb.homeRecommendations === 'function') {
      res = await fb.homeRecommendations({ forceRefresh });
    }

    if (res && res.ok !== false) {
      cachedResult = res;
      cachedAt = Date.now();
      return res;
    }
    return null;
  }

  let academyListenerWired = false;
  function ensureAcademyListener() {
    if (academyListenerWired) return;
    const api = window.flipbook && window.flipbook.academy;
    if (api && typeof api.onChanged === 'function') {
      academyListenerWired = true;
      api.onChanged(() => invalidate());
    }
  }

  function mount(container, home, helpers = {}) {
    if (!container) return;
    ensureAcademyListener();
    container.classList.add('home-rec');

    const state = {
      loading: false,
      refresh: async (force = false) => {
        if (!container.isConnected && !force) return;
        state.loading = true;
        renderSections(container, cachedResult, home, helpers, state);
        try {
          const data = await fetchRecommendations(force);
          state.loading = false;
          if (container.isConnected) {
            renderSections(container, data || cachedResult, home, helpers, state);
          }
        } catch (err) {
          console.warn('[home-recommendations] failed to load:', err);
          state.loading = false;
          if (container.isConnected) {
            renderSections(container, cachedResult, home, helpers, state);
          }
        }
      }
    };

    // Paint immediately with cached data or loading state, then hydrate.
    if (cachedResult && Date.now() - cachedAt < CACHE_TTL_MS) {
      renderSections(container, cachedResult, home, helpers, state);
    } else {
      state.refresh(false);
    }
  }

  window.HomeRecommendations = {
    mount,
    invalidate,
    openGeminiKeyModal,
    fetch: fetchRecommendations
  };
})();
