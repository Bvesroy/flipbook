/* ============================================================================
   Flipbook Academy — Course Cards & Continue Watching Banner
   ========================================================================== */
(() => {
  'use strict';

  const EXTRA_ICONS = {
    play: '<polygon points="5,3 13,8 5,13" fill="currentColor" stroke="none"/>',
    star: '<path d="M8 2.1 9.8 5.8l4 .6-2.9 2.8.7 4-3.6-1.9-3.6 1.9.7-4L2.2 6.4l4-.6L8 2.1Z"/>',
    'star-filled': '<path d="M8 2.1 9.8 5.8l4 .6-2.9 2.8.7 4-3.6-1.9-3.6 1.9.7-4L2.2 6.4l4-.6L8 2.1Z" fill="currentColor"/>',
    'external-link': '<path d="M9.5 2.5h4v4"/><path d="M13.5 2.5 7.5 8.5"/><path d="M12.5 9.2v3.3a1 1 0 0 1-1 1h-8a1 1 0 0 1-1-1v-8a1 1 0 0 1 1-1h3.3"/>',
    video: '<rect x="1.8" y="3.8" width="8.8" height="8.4" rx="1.4"/><path d="m10.6 6.8 3.6-2v6.4l-3.6-2Z"/>',
    'check-circle': '<circle cx="8" cy="8" r="5.8"/><path d="m5.4 8.2 1.8 1.8 3.6-3.8"/>',
    'list-video': '<path d="M2.5 4.2h7.5M2.5 8h5.5M2.5 11.8h5.5"/><polygon points="10.2,7.2 14,9.6 10.2,12" fill="currentColor" stroke="none"/>',
  };

  function makeIcon(name, size = 14, cls = '') {
    if (EXTRA_ICONS[name]) {
      const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
      svg.setAttribute('viewBox', '0 0 16 16');
      svg.setAttribute('width', String(size));
      svg.setAttribute('height', String(size));
      svg.setAttribute('fill', 'none');
      svg.setAttribute('stroke', 'currentColor');
      svg.setAttribute('stroke-width', '1.45');
      svg.setAttribute('stroke-linecap', 'round');
      svg.setAttribute('stroke-linejoin', 'round');
      svg.setAttribute('aria-hidden', 'true');
      if (cls) svg.setAttribute('class', cls);
      svg.innerHTML = EXTRA_ICONS[name];
      return svg;
    }
    if (window.Icons && window.Icons.icon) {
      return window.Icons.icon(name, { size, className: cls });
    }
    const span = document.createElement('span');
    span.dataset.icon = name;
    return span;
  }

  function el(tag, cls, text) {
    const node = document.createElement(tag);
    if (cls) node.className = cls;
    if (text != null) node.textContent = String(text);
    return node;
  }

  function calculateReadingTime(text, wordsPerMinute = 200) {
    if (!text || !String(text).trim()) {
      return {
        wordCount: 0,
        minutes: 1,
        seconds: 0,
        formattedDuration: '1 min read',
        fullLabel: `1 min read (0 words @ ${wordsPerMinute} wpm)`,
      };
    }
    const words = String(text).trim().split(/\s+/).filter(Boolean);
    const wordCount = words.length;
    const seconds = Math.max(15, Math.round((wordCount / wordsPerMinute) * 60));
    const minutes = Math.max(1, Math.ceil(wordCount / wordsPerMinute));
    const formattedDuration = `${minutes} min read`;
    return {
      wordCount,
      minutes,
      seconds,
      formattedDuration,
      fullLabel: `${formattedDuration} (${wordCount} words @ ${wordsPerMinute} wpm)`,
    };
  }

  function isCoursePlayable(course) {
    if (!course) return false;
    if (course.playlistId || course.defaultVideoId || course.platform === 'YouTube') return true;
    return Array.isArray(course.modules) && course.modules.some((m) => Boolean(m.youtubeId));
  }

  function makeBookmarkBtn(isBookmarked, onClick, compact = false) {
    const btn = el('button', `acad-icon-btn${isBookmarked ? ' is-active' : ''}`);
    btn.type = 'button';
    btn.title = isBookmarked ? 'Remove bookmark' : 'Bookmark course';
    btn.setAttribute('aria-label', btn.title);
    const svg = makeIcon('bookmark', compact ? 14 : 15);
    if (isBookmarked && svg.tagName === 'svg') {
      svg.setAttribute('fill', 'currentColor');
    }
    btn.appendChild(svg);
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      if (onClick) onClick(e);
    });
    return btn;
  }

  function attachCardInteractions(article, course, opts) {
    const { isSelected = false, onSelect, onToggleSelect, onContextMenu, getDragIds } = opts;
    article.tabIndex = 0;
    article.draggable = true;
    if (isSelected) article.classList.add('is-selected');

    article.addEventListener('click', (e) => {
      if ((e.metaKey || e.ctrlKey || e.shiftKey) && onToggleSelect) {
        e.preventDefault();
        onToggleSelect(course.id, { shiftKey: e.shiftKey });
        return;
      }
      if (onSelect) onSelect(course);
    });

    article.addEventListener('keydown', (e) => {
      if (e.target !== article) return;
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        if (onSelect) onSelect(course);
      }
    });

    article.addEventListener('contextmenu', (e) => {
      if (onContextMenu) {
        e.preventDefault();
        e.stopPropagation();
        onContextMenu(course, e);
      }
    });

    article.addEventListener('dragstart', (e) => {
      if (!e.dataTransfer) return;
      const ids = typeof getDragIds === 'function' ? getDragIds(course.id) : [course.id];
      e.dataTransfer.effectAllowed = 'copy';
      e.dataTransfer.setData('application/x-corsoe-courses', JSON.stringify(ids));
      e.dataTransfer.setData('text/plain', course.title || course.id);
      article.classList.add('is-dragging');
    });

    article.addEventListener('dragend', () => {
      article.classList.remove('is-dragging');
    });
  }

  function makeSelectCheckbox(course, isSelected, onToggleSelect) {
    const btn = el('button', `acad-card__select${isSelected ? ' is-selected' : ''}`);
    btn.type = 'button';
    btn.title = isSelected ? 'Deselect course' : 'Select course';
    btn.setAttribute('aria-label', btn.title);
    btn.setAttribute('aria-pressed', isSelected ? 'true' : 'false');
    if (isSelected) {
      btn.appendChild(makeIcon('check', 12));
    }
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      if (onToggleSelect) onToggleSelect(course.id, { shiftKey: e.shiftKey });
    });
    return btn;
  }

  function renderCourseCard(course, opts = {}) {
    const {
      viewMode = 'grid',
      isBookmarked = false,
      isSelected = false,
      completedLessonIds = [],
      onSelect,
      onPlay,
      onToggleBookmark,
      onToggleSelect,
    } = opts;

    const readingStats = calculateReadingTime(course.description, 200);
    const playable = Boolean(onPlay && isCoursePlayable(course));
    const modules = Array.isArray(course.modules) ? course.modules : [];
    const totalLessons = modules.length || course.lectureCount || 1;
    const doneCount = Array.isArray(completedLessonIds) ? completedLessonIds.length : 0;
    const pct = Math.min(100, Math.round((doneCount / Math.max(1, totalLessons)) * 100));

    if (viewMode === 'list') {
      const article = el('article', 'acad-list-card');
      attachCardInteractions(article, course, opts);

      const left = el('div', 'acad-list-card__left');
      if (onToggleSelect) {
        left.appendChild(makeSelectCheckbox(course, isSelected, onToggleSelect));
      }
      if (window.AcademyArtwork) {
        left.appendChild(window.AcademyArtwork.render(course, { variant: 'list', showBadge: false }));
      }

      const idBox = el('div', 'acad-list-card__identity');
      const kicker = el('div', 'acad-list-card__kicker');
      kicker.appendChild(el('span', 'acad-list-card__code', `#${course.repoOrder || 0} ${course.code || ''}`));
      kicker.appendChild(el('span', null, '·'));
      kicker.appendChild(el('span', null, course.institution || ''));
      idBox.appendChild(kicker);

      idBox.appendChild(el('h3', 'acad-list-card__title', course.title || 'Untitled Course'));
      idBox.appendChild(
        el('p', 'acad-list-card__sub', `${course.instructor || 'Faculty'} · ${course.subtopic || ''}`)
      );
      left.appendChild(idBox);
      article.appendChild(left);

      const metrics = el('div', 'acad-list-card__metrics');
      metrics.appendChild(el('span', null, course.difficulty || 'Introductory'));
      metrics.appendChild(el('span', null, '·'));
      metrics.appendChild(el('span', null, `${course.durationHours || 0}h`));
      metrics.appendChild(el('span', null, '·'));
      metrics.appendChild(el('span', null, `${course.lectureCount || 0} lect`));
      metrics.appendChild(el('span', null, '·'));
      const rt = el('span', null, readingStats.formattedDuration);
      rt.title = readingStats.fullLabel;
      metrics.appendChild(rt);
      metrics.appendChild(el('span', null, '·'));
      const ratingEl = el('span', 'acad-card__rating');
      ratingEl.appendChild(makeIcon('star-filled', 12, 'acad-star-icon'));
      ratingEl.appendChild(el('span', null, String(course.rating || '—')));
      metrics.appendChild(ratingEl);
      article.appendChild(metrics);

      const actions = el('div', 'acad-card__actions');
      actions.addEventListener('click', (e) => e.stopPropagation());

      if (playable) {
        const watchBtn = el('button', 'acad-watch-btn');
        watchBtn.type = 'button';
        watchBtn.title = 'Watch full course in player';
        watchBtn.appendChild(makeIcon('play', 11));
        watchBtn.appendChild(el('span', null, 'Watch'));
        watchBtn.addEventListener('click', (e) => {
          e.stopPropagation();
          onPlay(course);
        });
        actions.appendChild(watchBtn);
      }

      actions.appendChild(makeBookmarkBtn(isBookmarked, () => onToggleBookmark && onToggleBookmark(course.id)));

      if (course.sourceUrl) {
        const ext = el('a', 'acad-icon-btn');
        ext.href = course.sourceUrl;
        ext.target = '_blank';
        ext.rel = 'noopener noreferrer';
        ext.title = 'Open original course platform';
        ext.setAttribute('aria-label', 'Open course');
        ext.appendChild(makeIcon('external-link', 14));
        actions.appendChild(ext);
      }

      article.appendChild(actions);
      return article;
    }

    // Grid mode
    const article = el('article', 'acad-card');
    attachCardInteractions(article, course, opts);

    if (onToggleSelect) {
      article.appendChild(makeSelectCheckbox(course, isSelected, onToggleSelect));
    }

    if (window.AcademyArtwork) {
      article.appendChild(window.AcademyArtwork.render(course, { variant: 'card', showBadge: true }));
    }

    const body = el('div', 'acad-card__body');
    const top = el('div');

    const meta = el('div', 'acad-card__meta');
    const metaLeft = el('div', 'acad-card__meta-left');
    metaLeft.appendChild(el('span', 'acad-card__order', `#${course.repoOrder || 0}`));
    metaLeft.appendChild(el('span', null, '·'));
    metaLeft.appendChild(el('span', 'acad-card__subtopic', course.subtopic || course.category || ''));
    metaLeft.appendChild(el('span', null, '·'));
    metaLeft.appendChild(el('span', null, course.difficulty || ''));
    meta.appendChild(metaLeft);

    const ratingEl = el('div', 'acad-card__rating');
    ratingEl.appendChild(makeIcon('star-filled', 12, 'acad-star-icon'));
    ratingEl.appendChild(el('span', null, String(course.rating || '—')));
    meta.appendChild(ratingEl);
    top.appendChild(meta);

    top.appendChild(el('h3', 'acad-card__title', course.title || 'Untitled Course'));
    top.appendChild(el('p', 'acad-card__instructor', course.instructor || 'Faculty'));
    top.appendChild(el('p', 'acad-card__desc', course.description || ''));

    if (doneCount > 0) {
      const prog = el('div', 'acad-card__progress');
      const track = el('div', 'acad-progress-track');
      const fill = el('div', `acad-progress-fill${pct >= 100 ? ' acad-progress-fill--done' : ''}`);
      fill.style.width = `${Math.max(4, pct)}%`;
      track.appendChild(fill);
      prog.appendChild(track);
      prog.appendChild(el('span', 'acad-card__progress-text', `${doneCount}/${totalLessons}`));
      top.appendChild(prog);
    }

    body.appendChild(top);

    const foot = el('div', 'acad-card__foot');
    const specs = el('div', 'acad-card__specs');

    const durSpec = el('span', 'acad-card__spec');
    durSpec.appendChild(makeIcon('clock', 12));
    durSpec.appendChild(el('span', null, `${course.durationHours || 0}h`));
    specs.appendChild(durSpec);
    specs.appendChild(el('span', null, '·'));

    const lectSpec = el('span', 'acad-card__spec');
    lectSpec.appendChild(makeIcon('video', 12));
    lectSpec.appendChild(el('span', null, String(course.lectureCount || 0)));
    specs.appendChild(lectSpec);
    specs.appendChild(el('span', null, '·'));

    const readSpec = el('span', 'acad-card__spec');
    readSpec.title = readingStats.fullLabel;
    readSpec.appendChild(makeIcon('book', 12));
    readSpec.appendChild(el('span', null, readingStats.formattedDuration));
    specs.appendChild(readSpec);

    foot.appendChild(specs);

    const actions = el('div', 'acad-card__actions');
    actions.addEventListener('click', (e) => e.stopPropagation());

    if (playable) {
      const watchBtn = el('button', 'acad-watch-btn');
      watchBtn.type = 'button';
      watchBtn.title = 'Watch course in player';
      watchBtn.appendChild(makeIcon('play', 10));
      watchBtn.appendChild(el('span', null, 'Watch'));
      watchBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        onPlay(course);
      });
      actions.appendChild(watchBtn);
    }

    actions.appendChild(makeBookmarkBtn(isBookmarked, () => onToggleBookmark && onToggleBookmark(course.id), true));

    const arrow = el('span', 'acad-icon-btn acad-icon-btn--sm');
    arrow.appendChild(makeIcon('chevron-right', 13));
    actions.appendChild(arrow);

    foot.appendChild(actions);
    body.appendChild(foot);
    article.appendChild(body);
    return article;
  }

  function renderContinueWatchingBanner(opts = {}) {
    const {
      course,
      completedLessonIds = [],
      lastInteractedLessonId,
      onResumeLesson,
      onOpenCourseDrawer,
      onDismiss,
    } = opts;

    if (!course) return null;
    const modules = Array.isArray(course.modules) ? course.modules : [];
    const completedSet = new Set(completedLessonIds);

    let targetLesson = { id: 1, title: 'Introduction & Overview', duration: '20m' };
    let isAllCompleted = false;

    if (modules.length > 0) {
      isAllCompleted = modules.every((m) => completedSet.has(m.id));
      if (isAllCompleted) {
        targetLesson = modules[0];
      } else if (lastInteractedLessonId) {
        const found = modules.find((m) => m.id === lastInteractedLessonId);
        targetLesson = found && !completedSet.has(found.id)
          ? found
          : modules.find((m) => !completedSet.has(m.id)) || modules[0];
      } else {
        targetLesson = modules.find((m) => !completedSet.has(m.id)) || modules[0];
      }
    }

    const totalCount = modules.length || course.lectureCount || 1;
    const completedCount = completedLessonIds.length;
    const progressPercent = Math.min(100, Math.round((completedCount / Math.max(1, totalCount)) * 100));

    const section = el('section', 'acad-banner');
    section.setAttribute('aria-label', 'Continue Watching');

    // Left mini artwork strip
    const thumb = el('div', 'acad-banner__thumb');
    thumb.addEventListener('click', () => onResumeLesson && onResumeLesson(course, targetLesson.id));
    if (window.AcademyArtwork) {
      thumb.appendChild(window.AcademyArtwork.render(course, { variant: 'fill', showBadge: false }));
    }
    const overlay = el('div', 'acad-banner__thumb-overlay');
    const playCircle = el('div', 'acad-banner__play-circle');
    playCircle.appendChild(makeIcon('play', 16));
    overlay.appendChild(playCircle);
    thumb.appendChild(overlay);

    const thumbMeta = el('div', 'acad-banner__thumb-meta');
    thumbMeta.appendChild(el('span', null, course.institution || ''));
    thumbMeta.appendChild(el('span', null, course.code || ''));
    thumb.appendChild(thumbMeta);
    section.appendChild(thumb);

    // Body
    const body = el('div', 'acad-banner__body');
    const info = el('div', 'acad-banner__info');

    const kicker = el('div', 'acad-banner__kicker');
    kicker.appendChild(el('span', 'acad-banner__kicker-tag', 'Continue Watching'));
    kicker.appendChild(el('span', null, '·'));
    kicker.appendChild(el('span', null, course.code || ''));
    kicker.appendChild(el('span', null, '·'));
    kicker.appendChild(el('span', null, course.instructor || ''));
    info.appendChild(kicker);

    const title = el('h2', 'acad-banner__title', course.title || '');
    title.addEventListener('click', () => onOpenCourseDrawer && onOpenCourseDrawer(course));
    info.appendChild(title);

    const lessonRow = el('div', 'acad-banner__lesson');
    lessonRow.appendChild(
      el(
        'span',
        'acad-banner__lesson-num',
        isAllCompleted ? 'All lessons completed' : `Lesson ${targetLesson.id}`
      )
    );
    lessonRow.appendChild(el('span', null, '—'));
    lessonRow.appendChild(el('span', null, targetLesson.title || 'Overview'));
    if (targetLesson.duration) {
      lessonRow.appendChild(el('span', 'acad-card__order', targetLesson.duration));
    }
    info.appendChild(lessonRow);

    const progRow = el('div', 'acad-banner__progress');
    const track = el('div', 'acad-progress-track');
    const fill = el('div', `acad-progress-fill${isAllCompleted ? ' acad-progress-fill--done' : ''}`);
    fill.style.width = `${Math.max(progressPercent > 0 ? 4 : 0, progressPercent)}%`;
    track.appendChild(fill);
    progRow.appendChild(track);

    const progLabel = el('div', 'acad-banner__progress-label');
    if (isAllCompleted) {
      const chk = makeIcon('check-circle', 13);
      chk.style.color = 'var(--acad-success)';
      progLabel.appendChild(chk);
    }
    progLabel.appendChild(el('span', null, `${completedCount}/${totalCount} (${progressPercent}%)`));
    progRow.appendChild(progLabel);
    info.appendChild(progRow);
    body.appendChild(info);

    const actions = el('div', 'acad-banner__actions');
    const resumeBtn = el('button', 'acad-btn acad-btn--primary');
    resumeBtn.type = 'button';
    resumeBtn.appendChild(makeIcon('play', 12));
    resumeBtn.appendChild(
      el('span', null, isAllCompleted ? 'Review Lesson 1' : `Resume Lesson ${targetLesson.id}`)
    );
    resumeBtn.addEventListener('click', () => onResumeLesson && onResumeLesson(course, targetLesson.id));
    actions.appendChild(resumeBtn);

    const syllabusBtn = el('button', 'acad-btn');
    syllabusBtn.type = 'button';
    syllabusBtn.appendChild(makeIcon('list-video', 13));
    syllabusBtn.appendChild(el('span', null, 'Syllabus'));
    syllabusBtn.addEventListener('click', () => onOpenCourseDrawer && onOpenCourseDrawer(course));
    actions.appendChild(syllabusBtn);

    if (onDismiss) {
      const closeBtn = el('button', 'acad-icon-btn');
      closeBtn.type = 'button';
      closeBtn.title = 'Hide banner';
      closeBtn.setAttribute('aria-label', 'Dismiss Continue Watching');
      closeBtn.appendChild(makeIcon('xmark', 14));
      closeBtn.addEventListener('click', onDismiss);
      actions.appendChild(closeBtn);
    }

    body.appendChild(actions);
    section.appendChild(body);
    return section;
  }

  window.AcademyCards = {
    calculateReadingTime,
    isCoursePlayable,
    renderCourseCard,
    renderContinueWatchingBanner,
    makeIcon,
  };
})();
