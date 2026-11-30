/* ============================================================================
   Academy Video Player Modal (window.AcademyPlayer)
   Full-screen cinema split modal with youtube-nocookie.com/embed/videoseries
   iframe, offline fallback notice, transport bar (Prev, Mark Complete, Next),
   Theater mode toggle, Copy lesson link, 3 companion tabs (Overview, My Course
   Notes, Reference Sheet), searchable right-hand playlist sidebar, and
   keyboard shortcuts guarded against input/textarea focus.
   ========================================================================== */
(() => {
  'use strict';

  const STYLE_ID = 'acad-player-styles';
  let rootEl = null;
  let keyHandler = null;
  let onlineHandler = null;
  let offlineHandler = null;
  let noteSaveTimer = null;
  let state = null;

  function ensureStyles() {
    if (document.getElementById(STYLE_ID)) return;
    const style = document.createElement('style');
    style.id = STYLE_ID;
    style.textContent = `
      .acad-player-root {
        position: fixed;
        inset: 0;
        z-index: calc(var(--z-modal, 50) + 10);
        background: var(--paper-dark-bg, #171614);
        color: var(--paper-dark-fg, #e6e2dc);
        font-family: var(--font-ui);
        display: flex;
        flex-direction: column;
        overflow: hidden;
        animation: acadPlayerFadeIn var(--duration-base, 180ms) var(--ease-out, ease-out);
      }
      .acad-player__header {
        height: 54px;
        padding: 0 var(--space-5, 20px);
        background: rgba(255, 255, 255, 0.03);
        border-bottom: 1px solid rgba(255, 255, 255, 0.1);
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: var(--space-4, 16px);
        flex-shrink: 0;
      }
      .acad-player__brand {
        display: flex;
        align-items: center;
        gap: var(--space-3, 12px);
        min-width: 0;
      }
      .acad-player__code {
        font-family: var(--font-mono);
        font-size: var(--text-xs, 11px);
        font-weight: var(--weight-semibold, 600);
        color: var(--accent, #0a84ff);
        flex-shrink: 0;
      }
      .acad-player__course-title {
        margin: 0;
        font-size: var(--text-base, 13px);
        font-weight: var(--weight-semibold, 600);
        color: var(--paper-dark-fg, #e6e2dc);
        white-space: nowrap;
        overflow: hidden;
        text-overflow: ellipsis;
      }
      .acad-player__course-sub {
        margin: 0;
        font-size: var(--text-xs, 11px);
        color: rgba(230, 226, 220, 0.65);
        white-space: nowrap;
        overflow: hidden;
        text-overflow: ellipsis;
      }
      .acad-player__controls {
        display: flex;
        align-items: center;
        gap: var(--space-2, 8px);
        flex-shrink: 0;
      }
      .acad-player__progress {
        display: flex;
        align-items: center;
        gap: 8px;
        padding-right: 10px;
        border-right: 1px solid rgba(255, 255, 255, 0.12);
        font-family: var(--font-mono);
        font-size: var(--text-xs, 11px);
      }
      .acad-player__progress-track {
        width: 64px;
        height: 6px;
        border-radius: var(--radius-pill, 999px);
        background: rgba(255, 255, 255, 0.12);
        overflow: hidden;
      }
      .acad-player__progress-fill {
        height: 100%;
        background: var(--success, #1f8a4c);
        border-radius: var(--radius-pill, 999px);
        transition: width var(--duration-base, 180ms) var(--ease-out);
      }
      .acad-pbtn {
        height: 30px;
        padding: 0 10px;
        border-radius: var(--radius-md, 6px);
        border: 1px solid rgba(255, 255, 255, 0.14);
        background: rgba(255, 255, 255, 0.06);
        color: var(--paper-dark-fg, #e6e2dc);
        font-family: var(--font-ui);
        font-size: var(--text-sm, 12px);
        font-weight: var(--weight-medium, 500);
        display: inline-flex;
        align-items: center;
        gap: 6px;
        cursor: pointer;
        transition: background var(--duration-fast) var(--ease-out);
      }
      .acad-pbtn:hover:not(:disabled) {
        background: rgba(255, 255, 255, 0.14);
      }
      .acad-pbtn:disabled {
        opacity: 0.4;
        cursor: not-allowed;
      }
      .acad-pbtn--primary {
        background: var(--accent, #0a84ff);
        border-color: var(--accent, #0a84ff);
        color: var(--fg-on-accent, #ffffff);
        font-weight: var(--weight-semibold, 600);
      }
      .acad-pbtn--primary:hover:not(:disabled) {
        background: var(--accent-pressed, #0060df);
      }
      .acad-pbtn--success {
        background: var(--success, #1f8a4c);
        border-color: var(--success, #1f8a4c);
        color: var(--fg-on-accent, #ffffff);
        font-weight: var(--weight-semibold, 600);
      }
      .acad-player__workspace {
        flex: 1;
        display: flex;
        min-height: 0;
        overflow: hidden;
      }
      .acad-player__main {
        flex: 1;
        display: flex;
        flex-direction: column;
        overflow-y: auto;
        min-width: 0;
      }
      .acad-player__stage {
        width: 100%;
        background: #000000;
        display: flex;
        justify-content: center;
        position: relative;
      }
      .acad-player__aspect {
        width: 100%;
        aspect-ratio: 16 / 9;
        max-height: 68vh;
        position: relative;
      }
      .acad-player__aspect iframe {
        position: absolute;
        inset: 0;
        width: 100%;
        height: 100%;
        border: 0;
      }
      .acad-player__offline {
        position: absolute;
        inset: 0;
        display: flex;
        flex-direction: column;
        align-items: center;
        justify-content: center;
        gap: 10px;
        padding: var(--space-6, 24px);
        text-align: center;
        background: rgba(23, 22, 20, 0.94);
        color: var(--paper-dark-fg, #e6e2dc);
      }
      .acad-player__transport {
        padding: var(--space-4, 16px) var(--space-5, 20px);
        background: rgba(255, 255, 255, 0.03);
        border-bottom: 1px solid rgba(255, 255, 255, 0.1);
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        justify-content: space-between;
        gap: var(--space-3, 12px);
      }
      .acad-player__lesson-title {
        margin: 4px 0 0 0;
        font-family: var(--font-display);
        font-size: var(--text-lg, 17px);
        font-weight: var(--weight-semibold, 600);
        color: var(--paper-dark-fg, #e6e2dc);
      }
      .acad-player__tabs-area {
        flex: 1;
        padding: var(--space-5, 20px);
        display: flex;
        flex-direction: column;
        gap: var(--space-4, 16px);
      }
      .acad-player__tabs {
        display: flex;
        gap: var(--space-5, 20px);
        border-bottom: 1px solid rgba(255, 255, 255, 0.1);
      }
      .acad-player__tab {
        position: relative;
        padding: 0 0 10px 0;
        background: transparent;
        border: 0;
        color: rgba(230, 226, 220, 0.65);
        font-family: var(--font-ui);
        font-size: var(--text-base, 13px);
        font-weight: var(--weight-medium, 500);
        cursor: pointer;
      }
      .acad-player__tab.is-active {
        color: var(--paper-dark-fg, #e6e2dc);
        font-weight: var(--weight-semibold, 600);
      }
      .acad-player__tab.is-active::after {
        content: '';
        position: absolute;
        left: 0;
        right: 0;
        bottom: -1px;
        height: 2px;
        background: var(--accent, #0a84ff);
        border-radius: var(--radius-pill, 999px);
      }
      .acad-player__card {
        padding: var(--space-4, 16px);
        border-radius: var(--radius-lg, 10px);
        background: rgba(255, 255, 255, 0.04);
        border: 1px solid rgba(255, 255, 255, 0.1);
        max-width: 780px;
      }
      .acad-player__sidebar {
        width: 340px;
        background: rgba(255, 255, 255, 0.025);
        border-left: 1px solid rgba(255, 255, 255, 0.1);
        display: flex;
        flex-direction: column;
        flex-shrink: 0;
      }
      .acad-player__sidebar-head {
        padding: var(--space-4, 16px);
        border-bottom: 1px solid rgba(255, 255, 255, 0.1);
        display: flex;
        flex-direction: column;
        gap: 10px;
      }
      .acad-player__search {
        width: 100%;
        box-sizing: border-box;
        padding: 7px 10px;
        border-radius: var(--radius-md, 6px);
        border: 1px solid rgba(255, 255, 255, 0.14);
        background: rgba(0, 0, 0, 0.35);
        color: var(--paper-dark-fg, #e6e2dc);
        font-size: var(--text-sm, 12px);
      }
      .acad-player__search:focus {
        outline: none;
        border-color: var(--accent, #0a84ff);
      }
      .acad-player__playlist {
        flex: 1;
        overflow-y: auto;
        padding: var(--space-2, 8px);
        display: flex;
        flex-direction: column;
        gap: 4px;
      }
      .acad-playlist-item {
        padding: 10px;
        border-radius: var(--radius-md, 6px);
        border: 1px solid transparent;
        display: flex;
        align-items: flex-start;
        gap: 10px;
        cursor: pointer;
        transition: background var(--duration-fast) var(--ease-out);
      }
      .acad-playlist-item:hover {
        background: rgba(255, 255, 255, 0.06);
      }
      .acad-playlist-item.is-selected {
        background: rgba(10, 132, 255, 0.16);
        border-color: rgba(10, 132, 255, 0.45);
      }
      .acad-player__textarea {
        width: 100%;
        box-sizing: border-box;
        max-width: 780px;
        padding: var(--space-3, 12px);
        border-radius: var(--radius-lg, 10px);
        border: 1px solid rgba(255, 255, 255, 0.16);
        background: rgba(255, 255, 255, 0.04);
        color: var(--paper-dark-fg, #e6e2dc);
        font-family: var(--font-mono);
        font-size: var(--text-sm, 12px);
        line-height: 1.6;
        resize: vertical;
      }
      .acad-player__textarea:focus {
        outline: none;
        border-color: var(--accent, #0a84ff);
      }
      @media (max-width: 960px) {
        .acad-player__workspace {
          flex-direction: column;
        }
        .acad-player__sidebar {
          width: 100%;
          height: 280px;
          border-left: 0;
          border-top: 1px solid rgba(255, 255, 255, 0.1);
        }
      }
      @keyframes acadPlayerFadeIn {
        from { opacity: 0; }
        to { opacity: 1; }
      }
      @media (prefers-reduced-motion: reduce) {
        .acad-player-root { animation: none !important; }
      }
    `;
    document.head.appendChild(style);
  }

  function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined && text !== null) node.textContent = String(text);
    return node;
  }

  function isTextInputFocused() {
    const active = document.activeElement;
    if (!active) return false;
    const tag = active.tagName;
    return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || active.isContentEditable;
  }

  function getModules() {
    const mods = state?.course?.modules;
    if (Array.isArray(mods) && mods.length > 0) return mods;
    return [
      {
        id: 1,
        title: state?.course?.title || 'Lecture',
        duration: '25m',
        topic: 'Lecture'
      }
    ];
  }

  function getCurrentModuleAndIndex() {
    const modules = getModules();
    const idx = modules.findIndex((m) => m.id === state.activeLessonId);
    const safeIdx = idx >= 0 ? idx : 0;
    return { modules, currentIndex: safeIdx, currentModule: modules[safeIdx] };
  }

  function buildEmbedUrl(course, zeroBasedIndex, startSec = 0) {
    const sourceUrl = String(course.sourceUrl || '');
    const playlistParam =
      course.playlistId ||
      (sourceUrl.includes('list=') ? sourceUrl.split('list=')[1]?.split('&')[0] : '');
    const startParam = startSec > 5 ? `&start=${Math.floor(startSec)}` : '';

    if (playlistParam) {
      return `https://www.youtube-nocookie.com/embed/videoseries?list=${encodeURIComponent(playlistParam)}&index=${Math.max(0, zeroBasedIndex)}&autoplay=1&enablejsapi=1&rel=0${startParam}`;
    }
    if (sourceUrl.includes('youtu')) {
      const base = sourceUrl
        .replace('www.youtube.com', 'www.youtube-nocookie.com')
        .replace('youtube.com', 'www.youtube-nocookie.com')
        .replace('watch?v=', 'embed/');
      if (startSec > 5) {
        return `${base}${base.includes('?') ? '&' : '?'}start=${Math.floor(startSec)}`;
      }
      return base;
    }
    return sourceUrl;
  }

  function toggleLessonComplete(lessonId) {
    if (!state) return;
    const idx = state.completedLessons.indexOf(lessonId);
    if (idx >= 0) state.completedLessons.splice(idx, 1);
    else state.completedLessons.push(lessonId);

    if (typeof state.opts.onToggleLessonComplete === 'function') {
      state.opts.onToggleLessonComplete(state.course.id, lessonId);
    } else if (window.flipbook?.academy?.toggleLessonComplete) {
      window.flipbook.academy.toggleLessonComplete(state.course.id, lessonId);
    }
    render();
  }

  let studyTimer = null;

  function close() {
    if (studyTimer) {
      clearInterval(studyTimer);
      studyTimer = null;
    }
    if (noteSaveTimer) {
      clearTimeout(noteSaveTimer);
      noteSaveTimer = null;
    }
    if (keyHandler) {
      window.removeEventListener('keydown', keyHandler);
      keyHandler = null;
    }
    if (onlineHandler) {
      window.removeEventListener('online', onlineHandler);
      onlineHandler = null;
    }
    if (offlineHandler) {
      window.removeEventListener('offline', offlineHandler);
      offlineHandler = null;
    }
    if (rootEl && rootEl.parentNode) {
      rootEl.parentNode.removeChild(rootEl);
    }
    rootEl = null;
    const onClose = state?.opts?.onClose;
    state = null;
    if (typeof onClose === 'function') onClose();
  }

  function render() {
    if (!rootEl || !state) return;
    const { course, opts, searchQuery, isWidescreen, activeTab, noteText, copiedLink, isOnline } = state;
    const { modules, currentIndex, currentModule } = getCurrentModuleAndIndex();
    const hasPrev = currentIndex > 0;
    const hasNext = currentIndex < modules.length - 1;
    const isCurrentCompleted = state.completedLessons.includes(currentModule.id);
    const completedCount = state.completedLessons.filter((id) => modules.some((m) => m.id === id)).length;
    const progressPercent = modules.length > 0 ? Math.round((completedCount / modules.length) * 100) : 0;

    rootEl.innerHTML = '';

    // Studio Top Bar
    const header = el('header', 'acad-player__header');
    const brand = el('div', 'acad-player__brand');
    brand.appendChild(el('span', 'acad-player__code', course.code || 'COURSE'));
    const titles = el('div');
    titles.style.minWidth = '0';
    titles.appendChild(el('h1', 'acad-player__course-title', course.title));
    titles.appendChild(
      el('p', 'acad-player__course-sub', `${course.instructor || 'Faculty'} · ${course.institution || ''} · ${course.platform || ''}`)
    );
    brand.appendChild(titles);
    header.appendChild(brand);

    const controls = el('div', 'acad-player__controls');
    const prog = el('div', 'acad-player__progress');
    prog.appendChild(el('span', '', `${completedCount}/${modules.length}`));
    const track = el('div', 'acad-player__progress-track');
    const fill = el('div', 'acad-player__progress-fill');
    fill.style.width = `${progressPercent}%`;
    track.appendChild(fill);
    prog.appendChild(track);
    prog.appendChild(el('span', '', `${progressPercent}%`));
    controls.appendChild(prog);

    const copyBtn = el('button', 'acad-pbtn', copiedLink ? '✓ Copied' : 'Copy Link');
    copyBtn.type = 'button';
    copyBtn.title = 'Copy lesson link';
    copyBtn.addEventListener('click', () => {
      const origin = window.location?.origin && window.location.origin !== 'null' ? window.location.origin : 'flipbook://academy';
      const link = `${origin}/#course=${course.id}&lesson=${currentModule.id}`;
      navigator.clipboard?.writeText(link).then(() => {
        state.copiedLink = true;
        render();
        setTimeout(() => {
          if (state) {
            state.copiedLink = false;
            render();
          }
        }, 2000);
      }).catch(() => {});
    });
    controls.appendChild(copyBtn);

    const theaterBtn = el('button', 'acad-pbtn', isWidescreen ? 'Sidebar' : 'Theater');
    theaterBtn.type = 'button';
    theaterBtn.title = isWidescreen ? 'Show Playlist Sidebar' : 'Theater Mode';
    theaterBtn.addEventListener('click', () => {
      state.isWidescreen = !state.isWidescreen;
      render();
    });
    controls.appendChild(theaterBtn);

    if (typeof opts.onOpenAi === 'function' || window.AcademyAI?.open) {
      const aiBtn = el('button', 'acad-pbtn', '✦ AI Tutor');
      aiBtn.type = 'button';
      aiBtn.addEventListener('click', () => {
        if (typeof opts.onOpenAi === 'function') opts.onOpenAi(course, currentModule.id);
        else window.AcademyAI.open(course, { lessonId: currentModule.id });
      });
      controls.appendChild(aiBtn);
    }

    const ytBtn = el('button', 'acad-pbtn', 'YouTube ↗');
    ytBtn.type = 'button';
    ytBtn.title = 'Open playlist externally';
    ytBtn.addEventListener('click', () => {
      if (window.flipbook?.openExternal) window.flipbook.openExternal(course.sourceUrl);
      else window.open(course.sourceUrl, '_blank', 'noopener,noreferrer');
    });
    controls.appendChild(ytBtn);

    const closeBtn = el('button', 'acad-pbtn', '✕');
    closeBtn.type = 'button';
    closeBtn.title = 'Exit Player (Esc)';
    closeBtn.setAttribute('aria-label', 'Exit video player');
    closeBtn.addEventListener('click', close);
    controls.appendChild(closeBtn);

    header.appendChild(controls);
    rootEl.appendChild(header);

    // Main Cinema Split Workspace
    const workspace = el('div', 'acad-player__workspace');
    const main = el('main', 'acad-player__main');

    // Video Stage
    const stage = el('div', 'acad-player__stage');
    const aspect = el('div', 'acad-player__aspect');
    if (!isOnline) {
      const off = el('div', 'acad-player__offline');
      const offTitle = el('div', '', 'Offline Mode — Video Stream Unavailable');
      offTitle.style.fontWeight = '600';
      offTitle.style.fontSize = 'var(--text-md)';
      off.appendChild(offTitle);
      const offDesc = el('div', '', 'YouTube embeds require an active internet connection. You can still review the syllabus, take course notes, and mark lessons complete.');
      offDesc.style.fontSize = 'var(--text-sm)';
      offDesc.style.maxWidth = '440px';
      offDesc.style.color = 'rgba(230, 226, 220, 0.72)';
      off.appendChild(offDesc);
      const retryBtn = el('button', 'acad-pbtn acad-pbtn--primary', 'Retry Connection');
      retryBtn.type = 'button';
      retryBtn.addEventListener('click', () => {
        state.isOnline = navigator.onLine;
        render();
      });
      off.appendChild(retryBtn);
      aspect.appendChild(off);
    } else {
      const iframe = document.createElement('iframe');
      const savedPos = Number(
        state.videoPositions?.[`${course.id}:${currentModule.id}`] ||
          state.videoPositions?.[currentModule.id] ||
          0
      );
      iframe.src = buildEmbedUrl(course, currentIndex, savedPos);
      iframe.title = `${course.title} - ${currentModule.title}`;
      iframe.allow = 'accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; web-share';
      iframe.allowFullscreen = true;
      aspect.appendChild(iframe);
    }
    stage.appendChild(aspect);
    main.appendChild(stage);

    // Lecture Transport Bar
    const transport = el('div', 'acad-player__transport');
    const lessonMeta = el('div');
    lessonMeta.style.minWidth = '0';
    const metaTop = el(
      'div',
      '',
      `Lecture ${currentModule.id} of ${modules.length}${currentModule.topic ? ` · ${currentModule.topic}` : ''} · ${currentModule.duration || ''}`
    );
    metaTop.style.fontFamily = 'var(--font-mono)';
    metaTop.style.fontSize = 'var(--text-xs)';
    metaTop.style.color = 'rgba(230, 226, 220, 0.7)';
    lessonMeta.appendChild(metaTop);
    lessonMeta.appendChild(el('h2', 'acad-player__lesson-title', currentModule.title));
    transport.appendChild(lessonMeta);

    const tBtns = el('div');
    tBtns.style.display = 'flex';
    tBtns.style.gap = '8px';
    tBtns.style.flexWrap = 'wrap';

    const prevBtn = el('button', 'acad-pbtn', '⏮ Previous');
    prevBtn.type = 'button';
    prevBtn.disabled = !hasPrev;
    prevBtn.title = 'Previous Lesson (Left Arrow or P)';
    prevBtn.addEventListener('click', () => {
      if (hasPrev) {
        state.activeLessonId = modules[currentIndex - 1].id;
        render();
      }
    });
    tBtns.appendChild(prevBtn);

    const completeBtn = el(
      'button',
      `acad-pbtn ${isCurrentCompleted ? 'acad-pbtn--success' : ''}`,
      isCurrentCompleted ? '✓ Completed' : '○ Mark Complete'
    );
    completeBtn.type = 'button';
    completeBtn.title = 'Toggle Completed (M)';
    completeBtn.addEventListener('click', () => toggleLessonComplete(currentModule.id));
    tBtns.appendChild(completeBtn);

    const nextBtn = el('button', 'acad-pbtn acad-pbtn--primary', 'Next Lesson ⏭');
    nextBtn.type = 'button';
    nextBtn.disabled = !hasNext;
    nextBtn.title = 'Next Lesson (Right Arrow or N)';
    nextBtn.addEventListener('click', () => {
      if (hasNext) {
        state.activeLessonId = modules[currentIndex + 1].id;
        render();
      }
    });
    tBtns.appendChild(nextBtn);

    transport.appendChild(tBtns);
    main.appendChild(transport);

    // Companion Tabs
    const tabsArea = el('div', 'acad-player__tabs-area');
    const tabsBar = el('div', 'acad-player__tabs');
    [
      { id: 'overview', label: 'Lecture Overview' },
      { id: 'notes', label: `My Course Notes${noteText.trim() ? ' •' : ''}` },
      { id: 'cheatsheet', label: 'Reference Sheet' }
    ].forEach((t) => {
      const tb = el('button', `acad-player__tab ${activeTab === t.id ? 'is-active' : ''}`, t.label);
      tb.type = 'button';
      tb.addEventListener('click', () => {
        state.activeTab = t.id;
        render();
      });
      tabsBar.appendChild(tb);
    });
    tabsArea.appendChild(tabsBar);

    if (activeTab === 'overview') {
      const aboutCard = el('div', 'acad-player__card');
      const h = el('h3', '', 'ABOUT THIS COURSE SERIES');
      h.style.margin = '0 0 8px 0';
      h.style.fontFamily = 'var(--font-mono)';
      h.style.fontSize = 'var(--text-xs)';
      h.style.color = 'rgba(230, 226, 220, 0.55)';
      aboutCard.appendChild(h);
      const p = el('p', '', course.description || '');
      p.style.margin = '0';
      p.style.fontSize = 'var(--text-base)';
      p.style.lineHeight = '1.6';
      aboutCard.appendChild(p);
      tabsArea.appendChild(aboutCard);

      if (Array.isArray(course.learningOutcomes) && course.learningOutcomes.length > 0) {
        const outCard = el('div', 'acad-player__card');
        const oh = el('h3', '', 'KEY COMPETENCIES');
        oh.style.margin = '0 0 8px 0';
        oh.style.fontFamily = 'var(--font-mono)';
        oh.style.fontSize = 'var(--text-xs)';
        oh.style.color = 'rgba(230, 226, 220, 0.55)';
        outCard.appendChild(oh);
        const ul = el('ul');
        ul.style.margin = '0';
        ul.style.paddingLeft = '18px';
        ul.style.fontSize = 'var(--text-base)';
        ul.style.lineHeight = '1.6';
        course.learningOutcomes.forEach((o) => ul.appendChild(el('li', '', o)));
        outCard.appendChild(ul);
        tabsArea.appendChild(outCard);
      }
    } else if (activeTab === 'notes') {
      const hint = el('div', '', 'Capture course-wide or lesson-specific timestamps, theorems, or questions. Notes auto-save locally.');
      hint.style.fontSize = 'var(--text-xs)';
      hint.style.color = 'rgba(230, 226, 220, 0.65)';
      tabsArea.appendChild(hint);

      const lessonLbl = el('div', '', `Lesson ${currentModule.id}: ${currentModule.title} — Lesson Note`);
      lessonLbl.style.fontSize = 'var(--text-xs)';
      lessonLbl.style.fontWeight = '600';
      lessonLbl.style.color = 'rgba(230, 226, 220, 0.85)';
      lessonLbl.style.marginTop = '8px';
      tabsArea.appendChild(lessonLbl);

      const lessonTa = el('textarea', 'acad-player__textarea');
      lessonTa.rows = 4;
      lessonTa.placeholder = `Notes for Lesson ${currentModule.id}...`;
      lessonTa.value = (state.lessonNotes && state.lessonNotes[currentModule.id]) || '';

      const courseLbl = el('div', '', `Course Notes — ${course.title}`);
      courseLbl.style.fontSize = 'var(--text-xs)';
      courseLbl.style.fontWeight = '600';
      courseLbl.style.color = 'rgba(230, 226, 220, 0.85)';
      courseLbl.style.marginTop = '10px';
      tabsArea.appendChild(courseLbl);

      const ta = el('textarea', 'acad-player__textarea');
      ta.rows = 6;
      ta.placeholder = `Study notes for ${course.title}...`;
      ta.value = noteText;

      const row = el('div');
      row.style.display = 'flex';
      row.style.alignItems = 'center';
      row.style.gap = '12px';
      const saveBtn = el('button', 'acad-pbtn acad-pbtn--primary', 'Save Notes');
      saveBtn.type = 'button';
      const savedLbl = el('span', '', '');
      savedLbl.style.fontSize = 'var(--text-xs)';
      savedLbl.style.color = 'var(--success)';

      const persist = (val, lessonVal) => {
        state.noteText = val;
        if (!state.lessonNotes) state.lessonNotes = {};
        state.lessonNotes[currentModule.id] = lessonVal;
        if (typeof opts.onSaveNote === 'function') opts.onSaveNote(course.id, val);
        else if (window.flipbook?.academy?.saveNote) window.flipbook.academy.saveNote(course.id, val);
        if (window.flipbook?.academy?.saveLessonNote) {
          window.flipbook.academy.saveLessonNote(course.id, currentModule.id, lessonVal);
        }
        savedLbl.textContent = '✓ Saved';
        setTimeout(() => {
          if (savedLbl.isConnected) savedLbl.textContent = '';
        }, 2000);
      };

      const scheduleSave = () => {
        state.noteText = ta.value;
        if (!state.lessonNotes) state.lessonNotes = {};
        state.lessonNotes[currentModule.id] = lessonTa.value;
        savedLbl.textContent = 'Saving...';
        if (noteSaveTimer) clearTimeout(noteSaveTimer);
        noteSaveTimer = setTimeout(() => persist(ta.value, lessonTa.value), 700);
      };

      lessonTa.addEventListener('input', scheduleSave);
      ta.addEventListener('input', scheduleSave);
      saveBtn.addEventListener('click', () => {
        if (noteSaveTimer) clearTimeout(noteSaveTimer);
        persist(ta.value, lessonTa.value);
      });

      tabsArea.insertBefore(lessonTa, courseLbl);
      tabsArea.appendChild(ta);
      row.appendChild(saveBtn);
      row.appendChild(savedLbl);
      tabsArea.appendChild(row);
    } else {
      const refGrid = el('div');
      refGrid.style.display = 'grid';
      refGrid.style.gridTemplateColumns = 'repeat(auto-fit, minmax(280px, 1fr))';
      refGrid.style.gap = '16px';
      refGrid.style.maxWidth = '820px';

      const isMathOrCalc =
        course.category === 'calculus' ||
        course.category === 'math' ||
        /calculus|linear algebra|differential/i.test(String(course.title || ''));

      const card1 = el('div', 'acad-player__card');
      if (isMathOrCalc) {
        card1.appendChild(el('h4', '', 'DIFFERENTIAL CALCULUS FUNDAMENTALS'));
        [
          "d/dx [f·g] = f'g + fg' (Product)",
          "d/dx [f/g] = (f'g − fg') / g² (Quotient)",
          "d/dx [f(g(x))] = f'(g(x)) · g'(x) (Chain)",
          'd/dx [sin x] = cos x  |  d/dx [cos x] = −sin x',
          'd/dx [ln x] = 1/x  |  d/dx [eˣ] = eˣ'
        ].forEach((line) => {
          const d = el('div', '', line);
          d.style.fontFamily = 'var(--font-mono)';
          d.style.fontSize = 'var(--text-xs)';
          d.style.padding = '6px 0';
          d.style.borderBottom = '1px solid rgba(255, 255, 255, 0.08)';
          card1.appendChild(d);
        });
      } else {
        card1.appendChild(el('h4', '', 'COURSE QUICK REFERENCE'));
        [
          `Code: ${course.code || '—'} · ${course.institution || ''}`,
          `Instructor: ${course.instructor || 'Faculty'}`,
          `Difficulty: ${course.difficulty || 'Intermediate'} · ${course.durationHours || 0}h`,
          `Current: Lesson ${currentModule.id} of ${modules.length}`,
          `Topic: ${currentModule.topic || course.subtopic || course.category || ''}`
        ].forEach((line) => {
          const d = el('div', '', line);
          d.style.fontFamily = 'var(--font-mono)';
          d.style.fontSize = 'var(--text-xs)';
          d.style.padding = '6px 0';
          d.style.borderBottom = '1px solid rgba(255, 255, 255, 0.08)';
          card1.appendChild(d);
        });
      }

      const card2 = el('div', 'acad-player__card');
      if (isMathOrCalc) {
        card2.appendChild(el('h4', '', 'INTEGRAL & VECTOR THEOREMS'));
        [
          '∫ u dv = uv − ∫ v du (By Parts)',
          'FTC: d/dx ∫ₐˣ f(t) dt = f(x)',
          "Green's: ∮ (L dx + M dy) = ∬ (∂M/∂x − ∂L/∂y) dA",
          "Stokes': ∮_C F · dr = ∬_S (∇ × F) · dS",
          'Divergence: ∯_S F · dS = ∭_V (∇ · F) dV'
        ].forEach((line) => {
          const d = el('div', '', line);
          d.style.fontFamily = 'var(--font-mono)';
          d.style.fontSize = 'var(--text-xs)';
          d.style.padding = '6px 0';
          d.style.borderBottom = '1px solid rgba(255, 255, 255, 0.08)';
          card2.appendChild(d);
        });
      } else {
        card2.appendChild(el('h4', '', 'PLAYER KEYBOARD SHORTCUTS'));
        [
          '← / P : Previous lecture',
          '→ / N : Next lecture',
          'M : Toggle current lecture complete',
          'Esc : Exit player',
          'Notes auto-save per lesson & course'
        ].forEach((line) => {
          const d = el('div', '', line);
          d.style.fontFamily = 'var(--font-mono)';
          d.style.fontSize = 'var(--text-xs)';
          d.style.padding = '6px 0';
          d.style.borderBottom = '1px solid rgba(255, 255, 255, 0.08)';
          card2.appendChild(d);
        });
      }

      refGrid.appendChild(card1);
      refGrid.appendChild(card2);
      tabsArea.appendChild(refGrid);
    }

    main.appendChild(tabsArea);
    workspace.appendChild(main);

    // Searchable Right-Hand Playlist Sidebar (hidden in Theater mode)
    if (!isWidescreen) {
      const sidebar = el('aside', 'acad-player__sidebar');
      const sHead = el('div', 'acad-player__sidebar-head');
      const sTop = el('div');
      sTop.style.display = 'flex';
      sTop.style.justifyContent = 'space-between';
      sTop.style.fontFamily = 'var(--font-mono)';
      sTop.style.fontSize = 'var(--text-xs)';
      sTop.appendChild(el('span', '', 'COURSE PLAYLIST'));
      sTop.appendChild(el('span', '', `${completedCount}/${modules.length} done`));
      sHead.appendChild(sTop);

      const searchInput = el('input', 'acad-player__search');
      searchInput.type = 'text';
      searchInput.placeholder = 'Filter lessons or topics...';
      searchInput.value = searchQuery;
      searchInput.addEventListener('input', (e) => {
        state.searchQuery = e.target.value;
        renderPlaylistOnly(playlistBox);
      });
      sHead.appendChild(searchInput);
      sidebar.appendChild(sHead);

      const playlistBox = el('div', 'acad-player__playlist');
      renderPlaylistOnly(playlistBox);
      sidebar.appendChild(playlistBox);
      workspace.appendChild(sidebar);
    }

    rootEl.appendChild(workspace);
  }

  function renderPlaylistOnly(playlistBox) {
    if (!playlistBox || !state) return;
    const { modules, currentModule } = getCurrentModuleAndIndex();
    const q = (state.searchQuery || '').toLowerCase();
    const filtered = modules.filter(
      (m) =>
        (m.title && m.title.toLowerCase().includes(q)) ||
        (m.topic && m.topic.toLowerCase().includes(q))
    );

    playlistBox.innerHTML = '';
    if (filtered.length === 0) {
      const empty = el('div', '', `No lectures match "${state.searchQuery}"`);
      empty.style.padding = '24px';
      empty.style.textAlign = 'center';
      empty.style.fontSize = 'var(--text-xs)';
      empty.style.color = 'rgba(230, 226, 220, 0.55)';
      playlistBox.appendChild(empty);
      return;
    }

    filtered.forEach((mod) => {
      const isSelected = mod.id === currentModule.id;
      const isDone = state.completedLessons.includes(mod.id);
      const item = el('div', `acad-playlist-item ${isSelected ? 'is-selected' : ''}`);
      item.addEventListener('click', () => {
        state.activeLessonId = mod.id;
        render();
      });

      const chk = el('button', 'acad-pbtn', isDone ? '✓' : '○');
      chk.type = 'button';
      chk.style.height = '24px';
      chk.style.padding = '0 6px';
      chk.title = isDone ? 'Mark Incomplete' : 'Mark Complete';
      chk.addEventListener('click', (e) => {
        e.stopPropagation();
        toggleLessonComplete(mod.id);
      });
      item.appendChild(chk);

      const info = el('div');
      info.style.flex = '1';
      info.style.minWidth = '0';
      const top = el(
        'div',
        '',
        `#${mod.id}${isSelected ? ' · PLAYING' : ''}${mod.topic ? ` · ${mod.topic}` : ''}`
      );
      top.style.fontFamily = 'var(--font-mono)';
      top.style.fontSize = 'var(--text-2xs)';
      top.style.color = isSelected ? 'var(--accent)' : 'rgba(230, 226, 220, 0.55)';
      info.appendChild(top);

      const ttl = el('div', '', mod.title);
      ttl.style.fontSize = 'var(--text-sm)';
      ttl.style.fontWeight = isSelected ? '600' : '500';
      ttl.style.marginTop = '2px';
      info.appendChild(ttl);

      const dur = el('div', '', mod.duration || '');
      dur.style.fontFamily = 'var(--font-mono)';
      dur.style.fontSize = 'var(--text-2xs)';
      dur.style.color = 'rgba(230, 226, 220, 0.5)';
      dur.style.marginTop = '3px';
      info.appendChild(dur);

      item.appendChild(info);
      playlistBox.appendChild(item);
    });
  }

  function open(course, opts = {}) {
    if (!course) return;
    ensureStyles();
    if (rootEl) close();

    const userNote =
      typeof opts.userNote === 'string'
        ? opts.userNote
        : (opts.userNotes && typeof opts.userNotes[course.id] === 'string' ? opts.userNotes[course.id] : '');

    state = {
      course,
      opts,
      activeLessonId: opts.initialLessonId || 1,
      searchQuery: '',
      isWidescreen: false,
      activeTab: 'overview',
      noteText: userNote,
      lessonNotes: opts.lessonNotes && typeof opts.lessonNotes === 'object' ? { ...opts.lessonNotes } : {},
      videoPositions: opts.videoPositions && typeof opts.videoPositions === 'object' ? { ...opts.videoPositions } : {},
      copiedLink: false,
      completedLessons: Array.isArray(opts.completedLessons) ? [...opts.completedLessons] : [],
      isOnline: typeof navigator !== 'undefined' ? navigator.onLine : true
    };

    if (studyTimer) clearInterval(studyTimer);
    studyTimer = setInterval(() => {
      if (!state || document.visibilityState === 'hidden') return;
      if (window.flipbook?.academy?.recordStudyTime) {
        window.flipbook.academy.recordStudyTime(state.course.id, state.activeLessonId, 15).catch(() => {});
      }
    }, 15000);

    if (window.flipbook?.academy?.getLessonNotes) {
      window.flipbook.academy.getLessonNotes(course.id).then((res) => {
        const notesMap = (res && res.notes) ? res.notes : res;
        if (state && notesMap && typeof notesMap === 'object') {
          state.lessonNotes = { ...notesMap, ...state.lessonNotes };
        }
      }).catch(() => {});
    }

    rootEl = el('div', 'acad-player-root');
    rootEl.setAttribute('role', 'dialog');
    rootEl.setAttribute('aria-modal', 'true');
    rootEl.setAttribute('aria-label', `${course.title} Video Player`);
    document.body.appendChild(rootEl);

    keyHandler = (e) => {
      if (isTextInputFocused()) return;
      const { modules, currentIndex, currentModule } = getCurrentModuleAndIndex();
      if (e.key === 'Escape') {
        e.preventDefault();
        close();
      } else if ((e.key === 'ArrowRight' || e.key === 'n' || e.key === 'N') && currentIndex < modules.length - 1) {
        e.preventDefault();
        state.activeLessonId = modules[currentIndex + 1].id;
        render();
      } else if ((e.key === 'ArrowLeft' || e.key === 'p' || e.key === 'P') && currentIndex > 0) {
        e.preventDefault();
        state.activeLessonId = modules[currentIndex - 1].id;
        render();
      } else if (e.key === 'm' || e.key === 'M') {
        e.preventDefault();
        toggleLessonComplete(currentModule.id);
      }
    };
    window.addEventListener('keydown', keyHandler);

    onlineHandler = () => {
      if (state) {
        state.isOnline = true;
        render();
      }
    };
    offlineHandler = () => {
      if (state) {
        state.isOnline = false;
        render();
      }
    };
    window.addEventListener('online', onlineHandler);
    window.addEventListener('offline', offlineHandler);

    render();
  }

  window.AcademyPlayer = {
    open,
    close,
    isOpen: () => Boolean(rootEl)
  };
})();
