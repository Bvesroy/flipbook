/* ============================================================================
   Academy Course Drawer (window.AcademyDrawer)
   Slide-over course detail drawer with inline YouTube nocookie preview,
   4-col specs, clickable prerequisites, 3 tabs (Syllabus, Outcomes, My Notes
   with auto-save), Learning Collections toggles, Cross-App Links (PDFs,
   Journal Entries, Research), AI Tutor button, and Related Courses.
   ========================================================================== */
(() => {
  'use strict';

  const STYLE_ID = 'acad-drawer-styles';
  let overlayEl = null;
  let keyHandler = null;
  let noteSaveTimer = null;
  let currentState = null;

  function ensureStyles() {
    if (document.getElementById(STYLE_ID)) return;
    const style = document.createElement('style');
    style.id = STYLE_ID;
    style.textContent = `
      .acad-drawer-backdrop {
        position: fixed;
        inset: 0;
        z-index: var(--z-modal, 50);
        background: var(--bg-scrim, rgba(30, 28, 26, 0.35));
        backdrop-filter: blur(4px);
        display: flex;
        justify-content: flex-end;
        animation: acadFadeIn var(--duration-base, 180ms) var(--ease-out, ease-out);
      }
      .acad-drawer-panel {
        width: 100%;
        max-width: 576px;
        height: 100%;
        background: var(--bg-elevated, #ffffff);
        border-left: 1px solid var(--border-hairline, rgba(0, 0, 0, 0.085));
        box-shadow: var(--shadow-panel, 0 12px 40px rgba(28, 26, 24, 0.16));
        display: flex;
        flex-direction: column;
        color: var(--fg-primary, #1c1a18);
        font-family: var(--font-ui);
        animation: acadSlideInRight var(--duration-slow, 240ms) var(--ease-drawer, cubic-bezier(0.32, 0.72, 0, 1));
      }
      .acad-drawer__topbar {
        height: 52px;
        padding: 0 var(--space-5, 20px);
        border-bottom: 1px solid var(--border-hairline);
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: var(--space-3, 12px);
        background: var(--bg-elevated);
        flex-shrink: 0;
      }
      .acad-drawer__meta-line {
        display: flex;
        align-items: center;
        gap: var(--space-2, 8px);
        font-size: var(--text-sm, 12px);
        min-width: 0;
      }
      .acad-drawer__code {
        font-family: var(--font-mono);
        font-weight: var(--weight-semibold, 600);
        color: var(--accent-fg, #0071e3);
        flex-shrink: 0;
      }
      .acad-drawer__inst {
        color: var(--fg-secondary);
        font-weight: var(--weight-medium, 500);
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
      }
      .acad-drawer__actions {
        display: flex;
        align-items: center;
        gap: var(--space-1, 4px);
        flex-shrink: 0;
      }
      .acad-icon-btn {
        width: 32px;
        height: 32px;
        border-radius: var(--radius-md, 6px);
        border: 1px solid transparent;
        background: transparent;
        color: var(--fg-tertiary);
        display: inline-flex;
        align-items: center;
        justify-content: center;
        cursor: pointer;
        transition: background var(--duration-fast, 130ms) var(--ease-out), color var(--duration-fast, 130ms) var(--ease-out);
      }
      .acad-icon-btn:hover {
        background: var(--bg-hover);
        color: var(--fg-primary);
      }
      .acad-icon-btn.is-active {
        background: var(--accent-subtle);
        color: var(--accent-fg);
      }
      .acad-drawer__scroll {
        flex: 1;
        overflow-y: auto;
      }
      .acad-drawer__artwork-wrap {
        height: 180px;
        width: 100%;
        background: var(--bg-cover-plate);
        overflow: hidden;
        position: relative;
      }
      .acad-drawer__artwork-fallback {
        width: 100%;
        height: 100%;
        display: flex;
        flex-direction: column;
        justify-content: flex-end;
        padding: var(--space-5, 20px);
        background: linear-gradient(135deg, var(--bg-raised), var(--bg-cover-plate));
        border-bottom: 1px solid var(--border-hairline);
      }
      .acad-drawer__body {
        padding: var(--space-6, 24px);
        display: flex;
        flex-direction: column;
        gap: var(--space-5, 20px);
      }
      .acad-drawer__origin {
        display: inline-flex;
        align-items: center;
        gap: 6px;
        font-family: var(--font-mono);
        font-size: var(--text-xs, 11px);
        color: var(--accent-fg);
      }
      .acad-drawer__title {
        font-family: var(--font-display);
        font-size: var(--text-xl, 20px);
        font-weight: var(--weight-semibold, 600);
        line-height: var(--leading-snug, 1.35);
        letter-spacing: var(--tracking-tight, -0.022em);
        margin: 0;
        color: var(--fg-primary);
      }
      .acad-drawer__faculty {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: 6px;
        font-size: var(--text-sm, 12px);
        color: var(--fg-secondary);
      }
      .acad-drawer__card {
        padding: var(--space-4, 16px);
        border-radius: var(--radius-lg, 10px);
        background: var(--bg-raised);
        border: 1px solid var(--border-hairline);
        display: flex;
        flex-direction: column;
        gap: var(--space-3, 12px);
      }
      .acad-drawer__preview-frame {
        position: relative;
        width: 100%;
        aspect-ratio: 16 / 9;
        border-radius: var(--radius-md, 6px);
        overflow: hidden;
        background: var(--paper-dark-bg, #171614);
        border: 1px solid var(--border-strong);
      }
      .acad-drawer__preview-frame iframe {
        width: 100%;
        height: 100%;
        border: 0;
      }
      .acad-drawer__btn-row {
        display: flex;
        flex-wrap: wrap;
        gap: var(--space-2, 8px);
      }
      .acad-btn {
        height: var(--control-lg, 32px);
        padding: 0 var(--space-3, 12px);
        border-radius: var(--radius-md, 6px);
        font-family: var(--font-ui);
        font-size: var(--text-sm, 12px);
        font-weight: var(--weight-semibold, 600);
        display: inline-flex;
        align-items: center;
        justify-content: center;
        gap: 6px;
        cursor: pointer;
        border: 1px solid var(--border-strong);
        background: var(--bg-elevated);
        color: var(--fg-primary);
        transition: background var(--duration-fast) var(--ease-out), transform var(--duration-press) var(--ease-out);
      }
      .acad-btn:hover {
        background: var(--bg-hover);
      }
      .acad-btn:active {
        transform: scale(var(--press-scale-btn, 0.97));
      }
      .acad-btn--primary {
        background: var(--accent);
        border-color: var(--accent);
        color: var(--fg-on-accent, #ffffff);
      }
      .acad-btn--primary:hover {
        background: var(--accent-pressed);
        border-color: var(--accent-pressed);
      }
      .acad-btn--flex {
        flex: 1;
      }
      .acad-btn--sm {
        height: var(--control-md, 28px);
        padding: 0 var(--space-2, 8px);
        font-size: var(--text-xs, 11px);
      }
      .acad-specs-grid {
        display: grid;
        grid-template-columns: repeat(4, minmax(0, 1fr));
        gap: 1px;
        background: var(--border-hairline);
        border: 1px solid var(--border-hairline);
        border-radius: var(--radius-lg, 10px);
        overflow: hidden;
      }
      .acad-spec-cell {
        background: var(--bg-elevated);
        padding: var(--space-3, 12px);
      }
      .acad-spec-label {
        font-family: var(--font-mono);
        font-size: var(--text-2xs, 10px);
        text-transform: uppercase;
        letter-spacing: var(--tracking-label, 0.06em);
        color: var(--fg-tertiary);
        display: block;
      }
      .acad-spec-val {
        font-size: var(--text-sm, 12px);
        font-weight: var(--weight-semibold, 600);
        color: var(--fg-primary);
        margin-top: 2px;
        display: block;
      }
      .acad-section-label {
        font-family: var(--font-mono);
        font-size: var(--text-xs, 11px);
        font-weight: var(--weight-semibold, 600);
        text-transform: uppercase;
        letter-spacing: var(--tracking-label, 0.06em);
        color: var(--fg-tertiary);
        margin: 0;
      }
      .acad-chip-list {
        display: flex;
        flex-wrap: wrap;
        gap: 6px;
      }
      .acad-prereq-chip {
        padding: 4px 10px;
        border-radius: var(--radius-md, 6px);
        background: var(--bg-raised);
        border: 1px solid var(--border-hairline);
        color: var(--fg-secondary);
        font-size: var(--text-sm, 12px);
        cursor: pointer;
        transition: all var(--duration-fast) var(--ease-out);
      }
      .acad-prereq-chip:hover {
        background: var(--accent-subtle);
        color: var(--accent-fg);
        border-color: var(--accent);
      }
      .acad-tabs {
        display: flex;
        gap: var(--space-5, 20px);
        border-bottom: 1px solid var(--border-hairline);
      }
      .acad-tab-btn {
        position: relative;
        padding: 0 0 var(--space-3, 12px) 0;
        background: transparent;
        border: 0;
        font-family: var(--font-ui);
        font-size: var(--text-base, 13px);
        font-weight: var(--weight-medium, 500);
        color: var(--fg-tertiary);
        cursor: pointer;
        display: inline-flex;
        align-items: center;
        gap: 6px;
      }
      .acad-tab-btn:hover {
        color: var(--fg-primary);
      }
      .acad-tab-btn.is-active {
        color: var(--fg-primary);
        font-weight: var(--weight-semibold, 600);
      }
      .acad-tab-btn.is-active::after {
        content: '';
        position: absolute;
        left: 0;
        right: 0;
        bottom: -1px;
        height: 2px;
        background: var(--fg-primary);
        border-radius: var(--radius-pill);
      }
      .acad-syllabus-list {
        border: 1px solid var(--border-hairline);
        border-radius: var(--radius-lg, 10px);
        overflow: hidden;
      }
      .acad-syllabus-row {
        padding: 10px 14px;
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: var(--space-3, 12px);
        border-bottom: 1px solid var(--border-soft);
        background: var(--bg-elevated);
        cursor: pointer;
        transition: background var(--duration-fast) var(--ease-out);
      }
      .acad-syllabus-row:last-child {
        border-bottom: 0;
      }
      .acad-syllabus-row:hover {
        background: var(--bg-hover);
      }
      .acad-syllabus-row.is-completed .acad-syllabus-title {
        text-decoration: line-through;
        color: var(--fg-tertiary);
      }
      .acad-syllabus-check {
        width: 18px;
        height: 18px;
        border-radius: 50%;
        border: 1.5px solid var(--border-strong);
        background: transparent;
        display: inline-flex;
        align-items: center;
        justify-content: center;
        cursor: pointer;
        flex-shrink: 0;
        color: transparent;
        padding: 0;
      }
      .acad-syllabus-check.is-done {
        background: var(--success, #1f8a4c);
        border-color: var(--success, #1f8a4c);
        color: var(--fg-on-accent, #ffffff);
      }
      .acad-textarea {
        width: 100%;
        box-sizing: border-box;
        padding: var(--space-3, 12px);
        border-radius: var(--radius-lg, 10px);
        border: 1px solid var(--border-input);
        background: var(--bg-input);
        color: var(--fg-primary);
        font-family: var(--font-mono);
        font-size: var(--text-sm, 12px);
        line-height: var(--leading-normal, 1.5);
        resize: vertical;
      }
      .acad-textarea:focus {
        outline: none;
        background: var(--bg-input-focus);
        border-color: var(--accent);
        box-shadow: var(--focus-ring);
      }
      .acad-col-toggle {
        width: 100%;
        padding: 10px 12px;
        border-radius: var(--radius-lg, 10px);
        border: 1px solid var(--border-hairline);
        background: var(--bg-elevated);
        color: var(--fg-primary);
        display: flex;
        align-items: center;
        justify-content: space-between;
        font-size: var(--text-sm, 12px);
        font-weight: var(--weight-medium, 500);
        cursor: pointer;
        transition: all var(--duration-fast) var(--ease-out);
      }
      .acad-col-toggle:hover {
        background: var(--bg-hover);
      }
      .acad-col-toggle.is-member {
        background: var(--accent-subtle);
        border-color: var(--accent);
        color: var(--accent-fg);
      }
      .acad-link-row {
        padding: 10px 12px;
        border-radius: var(--radius-md, 6px);
        border: 1px solid var(--border-hairline);
        background: var(--bg-elevated);
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: var(--space-2, 8px);
        font-size: var(--text-sm, 12px);
      }
      .acad-related-card {
        padding: 12px;
        border-radius: var(--radius-lg, 10px);
        border: 1px solid var(--border-hairline);
        background: var(--bg-elevated);
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: var(--space-3, 12px);
        cursor: pointer;
        transition: background var(--duration-fast) var(--ease-out);
      }
      .acad-related-card:hover {
        background: var(--bg-hover);
      }
      @keyframes acadFadeIn {
        from { opacity: 0; }
        to { opacity: 1; }
      }
      @keyframes acadSlideInRight {
        from { transform: translateX(100%); }
        to { transform: translateX(0); }
      }
      @media (prefers-reduced-motion: reduce) {
        .acad-drawer-backdrop, .acad-drawer-panel {
          animation: none !important;
        }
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

  function notify(msg) {
    if (typeof window.toast === 'function') {
      window.toast(msg);
    } else if (typeof window.showToast === 'function') {
      window.showToast(msg);
    }
  }

  function calcReadingStats(text, wpm = 200) {
    const clean = (text || '').trim();
    if (!clean) {
      return { wordCount: 0, minutes: 1, seconds: 0, formattedDuration: '1 min read' };
    }
    const wordCount = clean.split(/\s+/).filter(Boolean).length;
    const seconds = Math.max(15, Math.round((wordCount / wpm) * 60));
    const minutes = Math.max(1, Math.ceil(wordCount / wpm));
    return { wordCount, minutes, seconds, formattedDuration: `${minutes} min read` };
  }

  function formatRepoOrigin(course) {
    const order = course.repoOrder || 1;
    if (course.repoSource === 'zero-to-ai') {
      return `PavanMudigonda / zero-to-ai · Phase ${order < 10 ? '0' + order : order}`;
    }
    if (course.repoSource === 'coding-interview-university') {
      return `John Washam / coding-interview-university · Topic #${order}`;
    }
    if (course.repoSource === 'ai-engineering-from-scratch') {
      return `Rohit G / ai-engineering-from-scratch · Phase ${order}`;
    }
    if (course.repoSource === 'custom') {
      return 'Custom Catalog Index';
    }
    return `Developer-Y / ${course.repoSource || 'courses'} · Entry #${order}`;
  }

  function buildEmbedUrl(course) {
    if (course.playlistId) {
      return `https://www.youtube-nocookie.com/embed/videoseries?list=${encodeURIComponent(course.playlistId)}&autoplay=1&enablejsapi=1&rel=0`;
    }
    const url = String(course.sourceUrl || '');
    if (url.includes('watch?v=')) {
      return url.replace('www.youtube.com', 'www.youtube-nocookie.com').replace('youtube.com', 'www.youtube-nocookie.com').replace('watch?v=', 'embed/');
    }
    return url;
  }

  function openExternalUrl(url) {
    if (!url) return;
    if (window.flipbook?.openExternal) {
      window.flipbook.openExternal(url);
    } else {
      window.open(url, '_blank', 'noopener,noreferrer');
    }
  }

  function close() {
    if (noteSaveTimer) {
      clearTimeout(noteSaveTimer);
      noteSaveTimer = null;
    }
    if (keyHandler) {
      window.removeEventListener('keydown', keyHandler);
      keyHandler = null;
    }
    if (overlayEl && overlayEl.parentNode) {
      overlayEl.parentNode.removeChild(overlayEl);
    }
    overlayEl = null;
    const prevOnClose = currentState?.opts?.onClose;
    currentState = null;
    if (typeof prevOnClose === 'function') prevOnClose();
  }

  async function loadCourseLinks(courseId) {
    if (!window.flipbook?.academy?.getLinks) return [];
    try {
      const res = await window.flipbook.academy.getLinks(courseId);
      return Array.isArray(res) ? res : (res?.links || []);
    } catch {
      return [];
    }
  }

  function openBookInReader(bookId, page) {
    if (!bookId) return;
    if (window.TabManager?.openBook) {
      window.TabManager.openBook(bookId, page ? { page } : undefined);
      close();
      return;
    }
    if (page && window.flipbook?.openBookAtPage) {
      window.flipbook.openBookAtPage(bookId, page);
      close();
      return;
    }
    if (window.flipbook?.openBook) {
      window.flipbook.openBook(bookId);
      close();
    }
  }

  function openJournalEntry(journalId) {
    if (!journalId) return;
    if (window.JournalView?.open) {
      window.JournalView.open(journalId);
      close();
      return;
    }
    if (window.Store?.navigate) {
      window.Store.navigate('journal', { journalId });
      close();
      return;
    }
    if (window.flipbook?.journal?.open) {
      window.flipbook.journal.open(journalId);
      close();
    }
  }

  async function createJournalForCourse(course) {
    try {
      const title = `${course.code || 'Course'}: ${course.title}`;
      let created = null;
      if (window.flipbook?.journal?.create) {
        created = await window.flipbook.journal.create({
          title,
          subtitle: `${course.instructor || ''} · ${course.institution || ''}`.trim(),
          notebookType: 'research',
          tags: ['academy', course.category || 'course'].filter(Boolean)
        });
      }
      const journalId = created?.id || created?.journal?.id;
      if (journalId && window.flipbook?.academy?.addLink) {
        await window.flipbook.academy.addLink({
          courseId: course.id,
          targetType: 'journal',
          targetId: journalId,
          label: title,
          relation: 'study-notes'
        });
      }
      notify(`Created journal entry for ${course.code || course.title}`);
      if (currentState && currentState.course.id === course.id) {
        currentState.links = await loadCourseLinks(course.id);
        render();
      }
    } catch (err) {
      notify(`Could not create journal entry: ${err?.message || 'Unknown error'}`);
    }
  }

  function render() {
    if (!overlayEl || !currentState) return;
    const { course, opts, activeTab, showInlinePreview, completedLessons, isBookmarked, collections, noteText, links } = currentState;
    const modules = Array.isArray(course.modules) ? course.modules : [];
    const isPlayable = Boolean(
      course.playlistId ||
        course.defaultVideoId ||
        course.platform === 'YouTube' ||
        modules.some((m) => Boolean(m.youtubeId))
    );
    const readingStats = calcReadingStats(course.description, 200);
    const completedCount = modules.filter((m) => completedLessons.includes(m.id)).length;

    const panel = overlayEl.querySelector('.acad-drawer-panel');
    panel.innerHTML = '';

    // Sticky Top Action Bar
    const topbar = el('div', 'acad-drawer__topbar');
    const metaLine = el('div', 'acad-drawer__meta-line');
    metaLine.appendChild(el('span', 'acad-drawer__code', `#${course.repoOrder || 1} ${course.code || ''}`));
    metaLine.appendChild(el('span', '', '·'));
    metaLine.appendChild(el('span', 'acad-drawer__inst', course.institution || ''));
    topbar.appendChild(metaLine);

    const actions = el('div', 'acad-drawer__actions');
    const bmBtn = el('button', `acad-icon-btn ${isBookmarked ? 'is-active' : ''}`);
    bmBtn.type = 'button';
    bmBtn.title = isBookmarked ? 'Remove bookmark' : 'Bookmark course';
    bmBtn.setAttribute('aria-label', 'Bookmark course');
    bmBtn.textContent = isBookmarked ? '★' : '☆';
    bmBtn.addEventListener('click', () => {
      currentState.isBookmarked = !currentState.isBookmarked;
      if (typeof opts.onToggleBookmark === 'function') {
        opts.onToggleBookmark(course.id);
      } else if (window.flipbook?.academy?.toggleBookmark) {
        window.flipbook.academy.toggleBookmark(course.id);
      }
      render();
    });
    actions.appendChild(bmBtn);

    if (course.isCustom) {
      const delBtn = el('button', 'acad-icon-btn');
      delBtn.type = 'button';
      delBtn.title = 'Delete custom course';
      delBtn.setAttribute('aria-label', 'Delete custom course');
      delBtn.textContent = '🗑';
      delBtn.addEventListener('click', async () => {
        if (!currentState.confirmDelete) {
          currentState.confirmDelete = true;
          delBtn.textContent = 'Confirm?';
          delBtn.style.color = 'var(--danger, #e11d48)';
          delBtn.style.width = 'auto';
          delBtn.style.padding = '0 8px';
          setTimeout(() => {
            if (currentState) currentState.confirmDelete = false;
          }, 3500);
          return;
        }
        try {
          if (typeof opts.onDeleteCustomCourse === 'function') {
            await opts.onDeleteCustomCourse(course.id);
          } else if (window.flipbook?.academy?.deleteCustomCourse) {
            await window.flipbook.academy.deleteCustomCourse(course.id);
          }
          notify(`Deleted "${course.title}"`);
          close();
        } catch (err) {
          notify(`Delete failed: ${err?.message || 'Unknown error'}`);
        }
      });
      actions.appendChild(delBtn);
    }

    const closeBtn = el('button', 'acad-icon-btn');
    closeBtn.type = 'button';
    closeBtn.title = 'Close drawer (Esc)';
    closeBtn.setAttribute('aria-label', 'Close drawer');
    closeBtn.textContent = '✕';
    closeBtn.addEventListener('click', close);
    actions.appendChild(closeBtn);
    topbar.appendChild(actions);
    panel.appendChild(topbar);

    // Scrollable Body
    const scroll = el('div', 'acad-drawer__scroll');

    // Artwork Header
    const artWrap = el('div', 'acad-drawer__artwork-wrap');
    if (window.AcademyArtwork?.render) {
      const artNode = window.AcademyArtwork.render(course, { className: 'acad-drawer__artwork' });
      if (artNode) artWrap.appendChild(artNode);
    }
    if (!artWrap.firstChild) {
      const fb = el('div', 'acad-drawer__artwork-fallback');
      fb.appendChild(el('span', 'acad-drawer__code', `${course.code || ''} · ${(course.category || '').toUpperCase()}`));
      fb.appendChild(el('div', 'acad-drawer__title', course.title));
      artWrap.appendChild(fb);
    }
    scroll.appendChild(artWrap);

    const body = el('div', 'acad-drawer__body');

    // Title & Origin
    const headerBlock = el('div');
    headerBlock.style.display = 'flex';
    headerBlock.style.flexDirection = 'column';
    headerBlock.style.gap = '6px';
    headerBlock.appendChild(el('div', 'acad-drawer__origin', formatRepoOrigin(course)));
    headerBlock.appendChild(el('h2', 'acad-drawer__title', course.title));
    const faculty = el('div', 'acad-drawer__faculty');
    faculty.appendChild(el('strong', '', course.instructor || 'Faculty'));
    faculty.appendChild(el('span', '', '·'));
    faculty.appendChild(el('span', '', course.institution || ''));
    faculty.appendChild(el('span', '', '·'));
    faculty.appendChild(el('span', '', `★ ${course.rating ?? '4.9'}`));
    if (course.viewsEstimate) {
      faculty.appendChild(el('span', '', '·'));
      faculty.appendChild(el('span', '', course.viewsEstimate));
    }
    headerBlock.appendChild(faculty);
    body.appendChild(headerBlock);

    // Playback / External Source Panel
    const playCard = el('div', 'acad-drawer__card');
    if (isPlayable) {
      const headRow = el('div');
      headRow.style.display = 'flex';
      headRow.style.justifyContent = 'space-between';
      headRow.style.alignItems = 'center';
      const leftInfo = el('div');
      const lbl = el('div', '', 'Web Video Courseware');
      lbl.style.fontWeight = '600';
      lbl.style.fontSize = 'var(--text-sm)';
      leftInfo.appendChild(lbl);
      const sub = el('div', '', `Playable directly in Flipbook · ${course.lectureCount || modules.length} lectures`);
      sub.style.fontSize = 'var(--text-xs)';
      sub.style.color = 'var(--fg-tertiary)';
      leftInfo.appendChild(sub);
      headRow.appendChild(leftInfo);
      const badge = el('span', '', 'In-App Ready');
      badge.style.fontFamily = 'var(--font-mono)';
      badge.style.fontSize = 'var(--text-xs)';
      badge.style.color = 'var(--success)';
      headRow.appendChild(badge);
      playCard.appendChild(headRow);

      if (showInlinePreview) {
        if (!navigator.onLine) {
          const off = el('div', '', 'You appear to be offline. Connect to the internet to stream the YouTube preview.');
          off.style.fontSize = 'var(--text-xs)';
          off.style.color = 'var(--fg-secondary)';
          off.style.padding = 'var(--space-3)';
          off.style.borderRadius = 'var(--radius-md)';
          off.style.background = 'var(--bg-elevated)';
          playCard.appendChild(off);
        } else {
          const frameBox = el('div', 'acad-drawer__preview-frame');
          const iframe = document.createElement('iframe');
          iframe.src = buildEmbedUrl(course);
          iframe.title = course.title;
          iframe.allow = 'accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; web-share';
          iframe.allowFullscreen = true;
          frameBox.appendChild(iframe);
          playCard.appendChild(frameBox);
        }
      }

      const btnRow = el('div', 'acad-drawer__btn-row');
      const watchBtn = el('button', 'acad-btn acad-btn--primary acad-btn--flex', '▶ Watch in Web Player');
      watchBtn.type = 'button';
      watchBtn.addEventListener('click', () => {
        if (typeof opts.onPlayCourse === 'function') {
          opts.onPlayCourse(course, 1);
        } else if (window.AcademyPlayer?.open) {
          window.AcademyPlayer.open(course, { initialLessonId: 1, completedLessons, userNote: noteText });
        }
      });
      btnRow.appendChild(watchBtn);

      const previewBtn = el('button', 'acad-btn', showInlinePreview ? 'Hide Inline' : 'Preview Here');
      previewBtn.type = 'button';
      previewBtn.addEventListener('click', () => {
        currentState.showInlinePreview = !currentState.showInlinePreview;
        render();
      });
      btnRow.appendChild(previewBtn);

      const extBtn = el('button', 'acad-btn', '↗');
      extBtn.type = 'button';
      extBtn.title = 'Open on YouTube';
      extBtn.setAttribute('aria-label', 'Open on YouTube');
      extBtn.addEventListener('click', () => openExternalUrl(course.sourceUrl));
      btnRow.appendChild(extBtn);
      playCard.appendChild(btnRow);
    } else {
      const extHead = el('div', '', `External Academic Source · ${course.platform || 'Web'}`);
      extHead.style.fontWeight = '600';
      extHead.style.fontSize = 'var(--text-sm)';
      playCard.appendChild(extHead);
      const extAction = el('button', 'acad-btn acad-btn--primary', `Open Course on ${course.platform || 'Source'} ↗`);
      extAction.type = 'button';
      extAction.addEventListener('click', () => openExternalUrl(course.sourceUrl));
      playCard.appendChild(extAction);
    }
    body.appendChild(playCard);

    // 4-Column Specs Grid
    const specs = el('div', 'acad-specs-grid');
    [
      ['Difficulty', course.difficulty || 'Intermediate'],
      ['Duration', `${course.durationHours || 0} Hours`],
      ['Lectures', String(course.lectureCount || modules.length)],
      ['Est. Read', readingStats.formattedDuration]
    ].forEach(([label, val]) => {
      const cell = el('div', 'acad-spec-cell');
      cell.appendChild(el('span', 'acad-spec-label', label));
      cell.appendChild(el('span', 'acad-spec-val', val));
      specs.appendChild(cell);
    });
    body.appendChild(specs);

    // Overview
    const overviewSec = el('div');
    overviewSec.style.display = 'flex';
    overviewSec.style.flexDirection = 'column';
    overviewSec.style.gap = '6px';
    const ovHead = el('div');
    ovHead.style.display = 'flex';
    ovHead.style.justifyContent = 'space-between';
    ovHead.appendChild(el('h4', 'acad-section-label', 'Overview'));
    const wcSpan = el('span', '', `${readingStats.wordCount} words · ${readingStats.formattedDuration}`);
    wcSpan.style.fontFamily = 'var(--font-mono)';
    wcSpan.style.fontSize = 'var(--text-xs)';
    wcSpan.style.color = 'var(--fg-tertiary)';
    ovHead.appendChild(wcSpan);
    overviewSec.appendChild(ovHead);
    const descP = el('p', '', course.description || '');
    descP.style.margin = '0';
    descP.style.fontSize = 'var(--text-base)';
    descP.style.lineHeight = 'var(--leading-relaxed, 1.7)';
    descP.style.color = 'var(--fg-secondary)';
    overviewSec.appendChild(descP);
    body.appendChild(overviewSec);

    // Clickable Prerequisites
    if (Array.isArray(course.prerequisites) && course.prerequisites.length > 0) {
      const prereqSec = el('div');
      prereqSec.style.display = 'flex';
      prereqSec.style.flexDirection = 'column';
      prereqSec.style.gap = '8px';
      prereqSec.appendChild(el('h4', 'acad-section-label', 'Recommended Prerequisites'));
      const chips = el('div', 'acad-chip-list');
      course.prerequisites.forEach((prereq) => {
        const chip = el('button', 'acad-prereq-chip', prereq);
        chip.type = 'button';
        chip.title = 'Click to filter catalog by prerequisite';
        chip.addEventListener('click', () => {
          if (typeof opts.onSearchPrerequisite === 'function') {
            opts.onSearchPrerequisite(prereq);
          }
          close();
        });
        chips.appendChild(chip);
      });
      prereqSec.appendChild(chips);
      body.appendChild(prereqSec);
    }

    // 3 Tabs: Syllabus, Outcomes, My Notes
    const tabsBar = el('div', 'acad-tabs');
    const tabDefs = [
      { id: 'syllabus', label: `Syllabus (${modules.length})${completedCount > 0 ? ` · ${completedCount}/${modules.length}` : ''}` },
      { id: 'outcomes', label: 'Outcomes' },
      { id: 'notes', label: `My Notes${noteText.trim() ? ' •' : ''}` }
    ];
    tabDefs.forEach((t) => {
      const tb = el('button', `acad-tab-btn ${activeTab === t.id ? 'is-active' : ''}`, t.label);
      tb.type = 'button';
      tb.addEventListener('click', () => {
        currentState.activeTab = t.id;
        render();
      });
      tabsBar.appendChild(tb);
    });
    body.appendChild(tabsBar);

    // Tab Body
    const tabContent = el('div');
    if (activeTab === 'syllabus') {
      const list = el('div', 'acad-syllabus-list');
      modules.forEach((mod) => {
        const isDone = completedLessons.includes(mod.id);
        const row = el('div', `acad-syllabus-row ${isDone ? 'is-completed' : ''}`);
        row.addEventListener('click', () => {
          if (typeof opts.onPlayCourse === 'function') {
            opts.onPlayCourse(course, mod.id);
          } else if (window.AcademyPlayer?.open) {
            window.AcademyPlayer.open(course, { initialLessonId: mod.id, completedLessons, userNote: noteText });
          }
        });

        const left = el('div');
        left.style.display = 'flex';
        left.style.alignItems = 'center';
        left.style.gap = '10px';
        left.style.minWidth = '0';

        const chk = el('button', `acad-syllabus-check ${isDone ? 'is-done' : ''}`, isDone ? '✓' : '');
        chk.type = 'button';
        chk.title = isDone ? 'Mark incomplete' : 'Mark completed';
        chk.setAttribute('aria-label', isDone ? 'Mark incomplete' : 'Mark completed');
        chk.addEventListener('click', (e) => {
          e.stopPropagation();
          const idx = currentState.completedLessons.indexOf(mod.id);
          if (idx >= 0) currentState.completedLessons.splice(idx, 1);
          else currentState.completedLessons.push(mod.id);
          if (typeof opts.onToggleLessonComplete === 'function') {
            opts.onToggleLessonComplete(course.id, mod.id);
          } else if (window.flipbook?.academy?.toggleLessonComplete) {
            window.flipbook.academy.toggleLessonComplete(course.id, mod.id);
          }
          render();
        });
        left.appendChild(chk);

        const titleWrap = el('div');
        titleWrap.style.minWidth = '0';
        const titleEl = el('div', 'acad-syllabus-title', mod.title);
        titleEl.style.fontSize = 'var(--text-sm)';
        titleEl.style.fontWeight = '500';
        titleWrap.appendChild(titleEl);
        if (mod.topic) {
          const topicEl = el('div', '', mod.topic);
          topicEl.style.fontSize = 'var(--text-xs)';
          topicEl.style.color = 'var(--fg-tertiary)';
          titleWrap.appendChild(topicEl);
        }
        left.appendChild(titleWrap);
        row.appendChild(left);

        const right = el('div');
        right.style.display = 'flex';
        right.style.alignItems = 'center';
        right.style.gap = '8px';
        right.style.flexShrink = '0';
        const dur = el('span', '', mod.duration || '');
        dur.style.fontFamily = 'var(--font-mono)';
        dur.style.fontSize = 'var(--text-xs)';
        dur.style.color = 'var(--fg-tertiary)';
        right.appendChild(dur);
        const playMini = el('span', 'acad-btn acad-btn--sm', '▶');
        playMini.title = 'Play lesson';
        right.appendChild(playMini);
        row.appendChild(right);

        list.appendChild(row);
      });
      tabContent.appendChild(list);
    } else if (activeTab === 'outcomes') {
      const ul = el('ul');
      ul.style.margin = '0';
      ul.style.padding = '0';
      ul.style.listStyle = 'none';
      ul.style.display = 'flex';
      ul.style.flexDirection = 'column';
      ul.style.gap = '10px';
      (course.learningOutcomes || []).forEach((o) => {
        const li = el('li');
        li.style.display = 'flex';
        li.style.gap = '8px';
        li.style.fontSize = 'var(--text-base)';
        li.style.color = 'var(--fg-secondary)';
        const mark = el('span', '', '✓');
        mark.style.color = 'var(--success)';
        mark.style.fontWeight = '700';
        li.appendChild(mark);
        li.appendChild(el('span', '', o));
        ul.appendChild(li);
      });
      tabContent.appendChild(ul);
    } else {
      const notesWrap = el('div');
      notesWrap.style.display = 'flex';
      notesWrap.style.flexDirection = 'column';
      notesWrap.style.gap = '10px';
      const hint = el('div', '', 'Study notes auto-save locally to Flipbook.');
      hint.style.fontSize = 'var(--text-xs)';
      hint.style.color = 'var(--fg-tertiary)';
      notesWrap.appendChild(hint);

      const ta = el('textarea', 'acad-textarea');
      ta.rows = 6;
      ta.placeholder = 'Write your study notes, key formulas, or milestones...';
      ta.value = noteText;

      const statusLine = el('div');
      statusLine.style.display = 'flex';
      statusLine.style.justifyContent = 'space-between';
      statusLine.style.alignItems = 'center';

      const saveBtn = el('button', 'acad-btn acad-btn--primary', 'Save Notes');
      saveBtn.type = 'button';
      const savedMsg = el('span', '', '');
      savedMsg.style.fontSize = 'var(--text-xs)';
      savedMsg.style.color = 'var(--success)';

      const persistNote = (val) => {
        currentState.noteText = val;
        if (typeof opts.onSaveNote === 'function') {
          opts.onSaveNote(course.id, val);
        } else if (window.flipbook?.academy?.saveNote) {
          window.flipbook.academy.saveNote(course.id, val);
        }
        savedMsg.textContent = '✓ Notes saved';
        setTimeout(() => {
          if (savedMsg.isConnected) savedMsg.textContent = '';
        }, 2000);
      };

      ta.addEventListener('input', () => {
        currentState.noteText = ta.value;
        savedMsg.textContent = 'Saving...';
        if (noteSaveTimer) clearTimeout(noteSaveTimer);
        noteSaveTimer = setTimeout(() => persistNote(ta.value), 700);
      });
      saveBtn.addEventListener('click', () => {
        if (noteSaveTimer) clearTimeout(noteSaveTimer);
        persistNote(ta.value);
      });

      statusLine.appendChild(saveBtn);
      statusLine.appendChild(savedMsg);
      notesWrap.appendChild(ta);
      notesWrap.appendChild(statusLine);
      tabContent.appendChild(notesWrap);
    }
    body.appendChild(tabContent);

    // Learning Collections
    const colSec = el('div');
    colSec.style.display = 'flex';
    colSec.style.flexDirection = 'column';
    colSec.style.gap = '8px';
    colSec.style.paddingTop = '12px';
    colSec.style.borderTop = '1px solid var(--border-hairline)';
    const colHead = el('div');
    colHead.style.display = 'flex';
    colHead.style.justifyContent = 'space-between';
    colHead.appendChild(el('h4', 'acad-section-label', 'Learning Collections'));
    colHead.appendChild(el('span', 'acad-spec-label', `${collections.length} total`));
    colSec.appendChild(colHead);

    if (collections.length === 0) {
      const emptyCol = el('div', '', 'Create a collection in the sidebar to organize courses.');
      emptyCol.style.fontSize = 'var(--text-xs)';
      emptyCol.style.color = 'var(--fg-tertiary)';
      colSec.appendChild(emptyCol);
    } else {
      collections.forEach((col) => {
        const isIn = Array.isArray(col.courseIds) && col.courseIds.includes(course.id);
        const btn = el('button', `acad-col-toggle ${isIn ? 'is-member' : ''}`);
        btn.type = 'button';
        btn.appendChild(el('span', '', col.name));
        btn.appendChild(el('span', '', isIn ? 'Included' : '+ Add'));
        btn.addEventListener('click', () => {
          if (!Array.isArray(col.courseIds)) col.courseIds = [];
          if (isIn) col.courseIds = col.courseIds.filter((id) => id !== course.id);
          else col.courseIds.push(course.id);
          if (typeof opts.onToggleCourseInCollection === 'function') {
            opts.onToggleCourseInCollection(col.id, course.id);
          } else if (window.flipbook?.academy?.toggleCourseInCollection) {
            window.flipbook.academy.toggleCourseInCollection(col.id, course.id);
          }
          render();
        });
        colSec.appendChild(btn);
      });
    }
    body.appendChild(colSec);

    // Cross-App Links Section (PDFs, Journal Entries, Research)
    const linksSec = el('div');
    linksSec.style.display = 'flex';
    linksSec.style.flexDirection = 'column';
    linksSec.style.gap = '10px';
    linksSec.style.paddingTop = '12px';
    linksSec.style.borderTop = '1px solid var(--border-hairline)';

    const linksHead = el('div');
    linksHead.style.display = 'flex';
    linksHead.style.justifyContent = 'space-between';
    linksHead.style.alignItems = 'center';
    linksHead.appendChild(el('h4', 'acad-section-label', 'Cross-App Links'));
    const createJournalBtn = el('button', 'acad-btn acad-btn--sm', '+ Create Journal Entry');
    createJournalBtn.type = 'button';
    createJournalBtn.addEventListener('click', () => createJournalForCourse(course));
    linksHead.appendChild(createJournalBtn);
    linksSec.appendChild(linksHead);

    const pdfLinks = links.filter((l) => l.targetType === 'book');
    const journalLinks = links.filter((l) => l.targetType === 'journal');
    const researchLinks = links.filter((l) => l.targetType === 'paper' || l.targetType === 'concept' || l.targetType === 'annotation');

    const renderLinkGroup = (groupTitle, items, actionLabel, onAction) => {
      const grp = el('div');
      grp.style.display = 'flex';
      grp.style.flexDirection = 'column';
      grp.style.gap = '6px';
      const gl = el('div', 'acad-spec-label', groupTitle);
      grp.appendChild(gl);
      if (items.length === 0) {
        const none = el('div', '', `No ${groupTitle.toLowerCase()} linked yet.`);
        none.style.fontSize = 'var(--text-xs)';
        none.style.color = 'var(--fg-tertiary)';
        grp.appendChild(none);
      } else {
        items.forEach((lnk) => {
          const row = el('div', 'acad-link-row');
          const lbl = el('span', '', lnk.label || lnk.targetId);
          lbl.style.overflow = 'hidden';
          lbl.style.textOverflow = 'ellipsis';
          lbl.style.whiteSpace = 'nowrap';
          row.appendChild(lbl);
          if (actionLabel && onAction) {
            const act = el('button', 'acad-btn acad-btn--sm', actionLabel);
            act.type = 'button';
            act.addEventListener('click', () => onAction(lnk));
            row.appendChild(act);
          }
          grp.appendChild(row);
        });
      }
      linksSec.appendChild(grp);
    };

    renderLinkGroup('Linked PDFs', pdfLinks, 'Open in Reader', (lnk) => openBookInReader(lnk.targetId, lnk.page));
    renderLinkGroup('Linked Journal Entries', journalLinks, 'Open Journal', (lnk) => openJournalEntry(lnk.targetId));
    renderLinkGroup('Linked Research', researchLinks, 'Open', (lnk) => {
      if (lnk.targetType === 'paper' && window.Research?.openPaper) {
        window.Research.openPaper(lnk.targetId);
        close();
      } else if (window.Store?.navigate) {
        window.Store.navigate('graph');
        close();
      }
    });
    body.appendChild(linksSec);

    // AI Tutor / Study Actions Button
    const aiSec = el('div');
    aiSec.style.paddingTop = '12px';
    aiSec.style.borderTop = '1px solid var(--border-hairline)';
    const aiBtn = el('button', 'acad-btn acad-btn--primary', '✦ AI Tutor & Study Actions');
    aiBtn.type = 'button';
    aiBtn.style.width = '100%';
    aiBtn.addEventListener('click', () => {
      if (typeof opts.onOpenAi === 'function') {
        opts.onOpenAi(course);
      } else if (window.AcademyAI?.open) {
        window.AcademyAI.open(course);
      } else {
        notify('AI Tutor panel is not loaded yet.');
      }
    });
    aiSec.appendChild(aiBtn);
    body.appendChild(aiSec);

    // Related Courses
    const allCourses = Array.isArray(opts.allCourses) ? opts.allCourses : [];
    const related = allCourses.filter((c) => c.category === course.category && c.id !== course.id).slice(0, 3);
    if (related.length > 0) {
      const relSec = el('div');
      relSec.style.display = 'flex';
      relSec.style.flexDirection = 'column';
      relSec.style.gap = '8px';
      relSec.style.paddingTop = '12px';
      relSec.style.borderTop = '1px solid var(--border-hairline)';
      relSec.appendChild(el('h4', 'acad-section-label', 'Related Courses'));
      related.forEach((rel) => {
        const card = el('div', 'acad-related-card');
        card.addEventListener('click', () => {
          if (typeof opts.onSelectCourse === 'function') {
            opts.onSelectCourse(rel);
          } else {
            open(rel, opts);
          }
        });
        const info = el('div');
        info.style.minWidth = '0';
        info.appendChild(el('div', 'acad-drawer__code', `#${rel.repoOrder || 1} ${rel.code || ''} · ${rel.institution || ''}`));
        const rt = el('div', '', rel.title);
        rt.style.fontWeight = '600';
        rt.style.fontSize = 'var(--text-sm)';
        info.appendChild(rt);
        const ri = el('div', '', rel.instructor || '');
        ri.style.fontSize = 'var(--text-xs)';
        ri.style.color = 'var(--fg-tertiary)';
        info.appendChild(ri);
        card.appendChild(info);
        card.appendChild(el('span', '', '→'));
        relSec.appendChild(card);
      });
      body.appendChild(relSec);
    }

    scroll.appendChild(body);
    panel.appendChild(scroll);
  }

  async function open(course, opts = {}) {
    if (!course) return;
    ensureStyles();
    if (overlayEl) close();

    const userNote =
      typeof opts.userNote === 'string'
        ? opts.userNote
        : (opts.userNotes && typeof opts.userNotes[course.id] === 'string' ? opts.userNotes[course.id] : '');

    currentState = {
      course,
      opts,
      activeTab: opts.initialTab || 'syllabus',
      showInlinePreview: false,
      completedLessons: Array.isArray(opts.completedLessons) ? [...opts.completedLessons] : [],
      isBookmarked: Boolean(opts.isBookmarked),
      collections: Array.isArray(opts.collections) ? opts.collections : [],
      noteText: userNote,
      links: Array.isArray(opts.links) ? opts.links : []
    };

    overlayEl = el('div', 'acad-drawer-backdrop');
    overlayEl.setAttribute('role', 'dialog');
    overlayEl.setAttribute('aria-modal', 'true');
    overlayEl.setAttribute('aria-label', 'Course details');
    overlayEl.addEventListener('click', (e) => {
      if (e.target === overlayEl) close();
    });

    const panel = el('aside', 'acad-drawer-panel');
    overlayEl.appendChild(panel);
    document.body.appendChild(overlayEl);

    keyHandler = (e) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        close();
      }
    };
    window.addEventListener('keydown', keyHandler);

    render();

    if (!Array.isArray(opts.links) && window.flipbook?.academy?.getLinks) {
      const fetched = await loadCourseLinks(course.id);
      if (currentState && currentState.course.id === course.id) {
        currentState.links = fetched;
        render();
      }
    }
  }

  window.AcademyDrawer = {
    open,
    close,
    isOpen: () => Boolean(overlayEl),
    refresh: (course, opts) => {
      if (course) open(course, opts || currentState?.opts || {});
    }
  };
})();
