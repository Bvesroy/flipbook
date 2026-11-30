/* ============================================================================
   Flipbook Academy — Main View Controller (window.AcademyView)
   Mounts the native Academy shell: Sidebar, Header, FilterBar, Continue
   Watching Banner, Catalog (Grid & List), and Native SVG StudyAnalytics.
   ========================================================================== */
(() => {
  'use strict';

  const EXTRA_ICONS = {
    sliders: '<path d="M2.5 4.5h11M2.5 8h11M2.5 11.5h11"/><circle cx="5.5" cy="4.5" r="1.3" fill="var(--bg-elevated)"/><circle cx="10.5" cy="8" r="1.3" fill="var(--bg-elevated)"/><circle cx="6.5" cy="11.5" r="1.3" fill="var(--bg-elevated)"/>',
    'rotate-ccw': '<path d="M3 7.5A5 5 0 1 1 4.5 11"/><path d="M3 3.5v4h4"/>',
    flame: '<path d="M8.4 2.2c.6 2.2 3.1 3.3 3.1 6.1a3.5 3.5 0 1 1-7 0c0-1.6.9-3 2-3.9 0 1.2.8 1.9 1.6 1.9.7 0 1.2-.6 1.2-1.4 0-.9-.5-1.8-.9-2.7Z"/>',
    target: '<circle cx="8" cy="8" r="5.8"/><circle cx="8" cy="8" r="3.2"/><circle cx="8" cy="8" r="1" fill="currentColor" stroke="none"/>',
    minus: '<path d="M3.5 8h9"/>',
    transfer: '<path d="M4.5 3v10M2.5 5l2-2 2 2M11.5 13V3M9.5 11l2 2 2-2"/>',
    'bar-chart': '<path d="M3 13V8.5M8 13V3.5M13 13V6"/>',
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
    if (window.AcademyCards && window.AcademyCards.makeIcon) {
      return window.AcademyCards.makeIcon(name, size, cls);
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

  function toast(msg, opts) {
    if (window.FB && window.FB.toast) window.FB.toast(msg, opts);
  }

  function api() {
    return (window.flipbook && window.flipbook.academy) || null;
  }

  const INSTITUTIONS = [
    'MIT',
    'Stanford University',
    'Harvard University',
    'UC Berkeley',
    'Carnegie Mellon',
    'Caltech',
    'University of Victoria',
    'Zero to AI',
    'Coding Interview University',
    'AI Engineering from Scratch',
  ];

  const DIFFICULTIES = ['Introductory', 'Intermediate', 'Advanced'];

  const CATEGORY_META = {
    all: { name: 'All Subjects', subtopics: [] },
    calculus: {
      name: 'Calculus',
      subtopics: [
        'Calculus I: Single Variable',
        'Calculus II: Series & Parametric',
        'Calculus III: Multivariable',
        'Calculus IV: Vector Calculus',
      ],
    },
    ai: {
      name: 'Artificial Intelligence',
      subtopics: ['Machine Learning', 'Computer Vision', 'Natural Language Processing'],
    },
    cs: {
      name: 'Computer Science',
      subtopics: [
        'Algorithms & Data Structures',
        'Database Systems',
        'Distributed Systems',
        'Foundations of Computing',
        'Operating Systems',
        'Programming Languages & Paradigm',
      ],
    },
    math: {
      name: 'Mathematics',
      subtopics: ['Calculus', 'Calculus & Analysis', 'Linear Algebra', 'Abstract Algebra'],
    },
    physics: {
      name: 'Physics & Astronomy',
      subtopics: [
        'Classical Mechanics',
        'Electromagnetism',
        'Quantum Physics',
        'Astrophysics & Cosmology',
      ],
    },
    chemistry: {
      name: 'Chemistry & Biology',
      subtopics: ['General & Physical Chemistry', 'Molecular Biology & Genetics'],
    },
    robotics: { name: 'Robotics', subtopics: ['Robotics & Control'] },
    engineering: { name: 'Engineering', subtopics: ['Aerospace Engineering'] },
  };

  let hostEl = null;
  let keyHandler = null;
  let searchInputEl = null;
  let tooltipEl = null;

  const state = {
    courses: [],
    collections: [],
    learningPaths: [],
    bookmarkedIds: [],
    recentlyViewedIds: [],
    completedLessons: {},
    completionLog: [],
    userNotes: {},
    videoPositions: {},
    preferences: {
      viewMode: 'grid',
      weeklyGoal: 5,
      themeOverride: 'inherit',
      autoplayNext: true,
      rememberVideoPosition: true,
      showReferenceSheet: true,
      defaultSort: 'repo',
      pageSize: 24,
      autoSyncRepos: false,
    },
    weeklyGoal: 5,
    lastSyncTime: null,
    lastInteractedCourseId: null,
    lastInteractedLessonId: 1,

    // UI state
    sidebarCollapsed: false,
    isHomeActive: false,
    isSettingsActive: false,
    isLoading: false,
    syncReport: null,
    activeCategory: 'all',
    activeRepoFilter: 'all',
    selectedSubtopic: null,
    searchQuery: '',
    selectedDifficulties: [],
    selectedInstitutions: [],
    sortBy: 'repo',
    viewMode: 'grid',
    pageSize: 24,
    currentPage: 1,
    selectedCourseIds: [],
    showOnlyBookmarked: false,
    isRecentlyViewedActive: false,
    isAnalyticsActive: false,
    activeCollectionId: null,
    activeLearningPath: null,
    isFilterDrawerOpen: false,
    isSyncing: false,
    bannerDismissed: false,
    analyticsWeeks: 8,
    analyticsExpanded: true,
  };

  function getApiSnapshotFn() {
    const a = api();
    if (!a) return null;
    return a.getStateSnapshot || a.snapshot || a.getSnapshot || null;
  }

  async function loadSnapshot() {
    const a = api();
    if (!a) return;
    const snapFn = getApiSnapshotFn();
    if (snapFn) {
      const res = await snapFn.call(a);
      const data = res && res.data ? res.data : res;
      if (data && typeof data === 'object') {
        if (Array.isArray(data.courses)) state.courses = data.courses;
        if (Array.isArray(data.collections)) state.collections = data.collections;
        if (Array.isArray(data.learningPaths)) state.learningPaths = data.learningPaths;
        if (Array.isArray(data.bookmarkedIds)) state.bookmarkedIds = data.bookmarkedIds;
        if (Array.isArray(data.recentlyViewedIds)) state.recentlyViewedIds = data.recentlyViewedIds;
        if (data.completedLessons && typeof data.completedLessons === 'object') {
          state.completedLessons = data.completedLessons;
        }
        if (Array.isArray(data.completionLog)) state.completionLog = data.completionLog;
        if (data.userNotes && typeof data.userNotes === 'object') state.userNotes = data.userNotes;
        if (data.videoPositions && typeof data.videoPositions === 'object') {
          state.videoPositions = data.videoPositions;
        }
        if (data.preferences && typeof data.preferences === 'object') {
          state.preferences = { ...state.preferences, ...data.preferences };
          if (data.preferences.viewMode === 'grid' || data.preferences.viewMode === 'list') {
            state.viewMode = data.preferences.viewMode;
          }
          if (typeof data.preferences.pageSize === 'number') {
            state.pageSize = data.preferences.pageSize;
          }
        }
        if (typeof data.weeklyGoal === 'number') state.weeklyGoal = data.weeklyGoal;
        if (data.lastSyncTime) state.lastSyncTime = data.lastSyncTime;
        if (data.lastInteractedCourseId) state.lastInteractedCourseId = data.lastInteractedCourseId;
        if (typeof data.lastInteractedLessonId === 'number') {
          state.lastInteractedLessonId = data.lastInteractedLessonId;
        }
        if (data.viewMode === 'list' || data.viewMode === 'grid') state.viewMode = data.viewMode;
        return;
      }
    }

    // Fallback: individual list calls
    if (a.listCourses) {
      const c = await a.listCourses();
      state.courses = Array.isArray(c) ? c : (c && c.courses) || [];
    }
    if (a.listCollections) {
      const cols = await a.listCollections();
      state.collections = Array.isArray(cols) ? cols : (cols && cols.collections) || [];
    }
    if (a.listLearningPaths) {
      const paths = await a.listLearningPaths();
      state.learningPaths = Array.isArray(paths) ? paths : (paths && paths.paths) || [];
    }
    if (a.getAnalytics) {
      const an = await a.getAnalytics(state.analyticsWeeks);
      if (an && typeof an === 'object') {
        if (typeof an.weeklyGoal === 'number') state.weeklyGoal = an.weeklyGoal;
        if (Array.isArray(an.completionLog)) state.completionLog = an.completionLog;
      }
    }
  }

  function buildCategories() {
    const counts = {};
    for (const c of state.courses) {
      counts[c.category] = (counts[c.category] || 0) + 1;
    }
    return Object.keys(CATEGORY_META).map((id) => ({
      id,
      name: CATEGORY_META[id].name,
      subtopics: CATEGORY_META[id].subtopics,
      count: id === 'all' ? state.courses.length : (counts[id] || 0),
    }));
  }

  function parseViewsEstimate(v) {
    if (!v) return 0;
    const s = String(v).toUpperCase();
    const num = parseFloat(s.replace(/[^0-9.]/g, '')) || 0;
    if (s.includes('M')) return num * 1_000_000;
    if (s.includes('K')) return num * 1_000;
    return num;
  }

  function getFilteredCourses() {
    const q = state.searchQuery.trim().toLowerCase();
    let list = state.courses.filter((c) => {
      if (state.showOnlyBookmarked && !state.bookmarkedIds.includes(c.id)) return false;
      if (state.isRecentlyViewedActive && !state.recentlyViewedIds.includes(c.id)) return false;
      if (state.activeCollectionId) {
        const col = state.collections.find((x) => x.id === state.activeCollectionId);
        if (!col || !Array.isArray(col.courseIds) || !col.courseIds.includes(c.id)) return false;
      }
      if (state.activeLearningPath) {
        if (!state.activeLearningPath.courseIds.includes(c.id)) return false;
      }
      if (state.activeRepoFilter !== 'all' && c.repoSource !== state.activeRepoFilter) return false;
      if (state.activeCategory !== 'all' && c.category !== state.activeCategory) return false;
      if (state.selectedSubtopic && c.subtopic !== state.selectedSubtopic) return false;
      if (state.selectedDifficulties.length > 0 && !state.selectedDifficulties.includes(c.difficulty)) {
        return false;
      }
      if (
        state.selectedInstitutions.length > 0 &&
        !state.selectedInstitutions.some((inst) => (c.institution || '').includes(inst))
      ) {
        return false;
      }
      if (q) {
        const prereqText = Array.isArray(c.prerequisites) ? c.prerequisites.join(' ') : '';
        const modText = Array.isArray(c.modules)
          ? c.modules.map((m) => `${m.title || ''} ${m.topic || ''}`).join(' ')
          : '';
        const hay = `${c.code || ''} ${c.title || ''} ${c.description || ''} ${c.instructor || ''} ${c.institution || ''} ${c.subtopic || ''} ${c.platform || ''} ${prereqText} ${modText}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });

    if (state.isRecentlyViewedActive) {
      const order = new Map(state.recentlyViewedIds.map((id, i) => [id, i]));
      list = list.slice().sort((a, b) => (order.get(a.id) ?? 999) - (order.get(b.id) ?? 999));
      return list;
    }

    if (state.activeLearningPath && state.sortBy === 'repo') {
      const pathOrder = new Map((state.activeLearningPath.courseIds || []).map((id, i) => [id, i]));
      list = list.slice().sort((a, b) => (pathOrder.get(a.id) ?? 999) - (pathOrder.get(b.id) ?? 999));
      return list;
    }

    list = list.slice();
    switch (state.sortBy) {
      case 'popular':
        list.sort((a, b) => parseViewsEstimate(b.viewsEstimate) - parseViewsEstimate(a.viewsEstimate));
        break;
      case 'rating':
        list.sort((a, b) => (b.rating || 0) - (a.rating || 0));
        break;
      case 'duration-desc':
        list.sort((a, b) => (b.durationHours || 0) - (a.durationHours || 0));
        break;
      case 'duration-asc':
        list.sort((a, b) => (a.durationHours || 0) - (b.durationHours || 0));
        break;
      case 'lectures':
        list.sort((a, b) => (b.lectureCount || 0) - (a.lectureCount || 0));
        break;
      case 'code':
        list.sort((a, b) => String(a.code || '').localeCompare(String(b.code || '')));
        break;
      case 'title':
        list.sort((a, b) => String(a.title || '').localeCompare(String(b.title || '')));
        break;
      case 'repo':
      default:
        list.sort((a, b) => (a.repoOrder || 999) - (b.repoOrder || 999));
        break;
    }
    return list;
  }

  function resetAllFilters() {
    state.isHomeActive = false;
    state.isSettingsActive = false;
    state.activeCategory = 'all';
    state.activeRepoFilter = 'all';
    state.selectedSubtopic = null;
    state.searchQuery = '';
    state.selectedDifficulties = [];
    state.selectedInstitutions = [];
    state.showOnlyBookmarked = false;
    state.isRecentlyViewedActive = false;
    state.isAnalyticsActive = false;
    state.activeCollectionId = null;
    state.activeLearningPath = null;
    state.currentPage = 1;
  }

  // ---- Analytics helpers (Monday-start weeks) ----

  function getStartOfWeek(date) {
    const d = new Date(date.getFullYear(), date.getMonth(), date.getDate());
    const day = d.getDay();
    const diff = day === 0 ? -6 : 1 - day;
    d.setDate(d.getDate() + diff);
    d.setHours(0, 0, 0, 0);
    return d;
  }

  function toWeekKey(monday) {
    const y = monday.getFullYear();
    const m = String(monday.getMonth() + 1).padStart(2, '0');
    const d = String(monday.getDate()).padStart(2, '0');
    return `${y}-${m}-${d}`;
  }

  function formatShortDate(date) {
    return date.toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
  }

  function formatRelativeDate(iso) {
    const then = new Date(iso).getTime();
    if (Number.isNaN(then)) return 'Recently';
    const diffMins = Math.floor((Date.now() - then) / 60000);
    if (diffMins < 1) return 'Just now';
    if (diffMins < 60) return `${diffMins}m ago`;
    const diffHours = Math.floor(diffMins / 60);
    if (diffHours < 24) return `${diffHours}h ago`;
    const diffDays = Math.floor(diffHours / 24);
    if (diffDays < 7) return `${diffDays}d ago`;
    return new Date(iso).toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
  }

  function computeAnalyticsData() {
    const map = new Map();
    for (const entry of state.completionLog) {
      map.set(`${entry.courseId}::${entry.lessonId}`, entry);
    }
    const nowIso = new Date().toISOString();
    for (const [courseId, lessonIds] of Object.entries(state.completedLessons)) {
      for (const lessonId of lessonIds || []) {
        const key = `${courseId}::${lessonId}`;
        if (!map.has(key)) map.set(key, { courseId, lessonId, completedAt: nowIso });
      }
    }

    const activeEntries = [];
    for (const entry of map.values()) {
      const done = state.completedLessons[entry.courseId] || [];
      if (done.includes(entry.lessonId)) activeEntries.push(entry);
    }
    activeEntries.sort((a, b) => new Date(b.completedAt).getTime() - new Date(a.completedAt).getTime());

    const countsByWeek = new Map();
    for (const entry of activeEntries) {
      const dt = new Date(entry.completedAt);
      if (Number.isNaN(dt.getTime())) continue;
      const key = toWeekKey(getStartOfWeek(dt));
      countsByWeek.set(key, (countsByWeek.get(key) || 0) + 1);
    }

    const currentMonday = getStartOfWeek(new Date());
    const buckets = [];
    for (let i = state.analyticsWeeks - 1; i >= 0; i--) {
      const start = new Date(currentMonday);
      start.setDate(currentMonday.getDate() - i * 7);
      const end = new Date(start);
      end.setDate(start.getDate() + 6);
      const key = toWeekKey(start);
      const count = countsByWeek.get(key) || 0;
      const isCurrentWeek = i === 0;
      buckets.push({
        weekKey: key,
        shortLabel: isCurrentWeek ? 'This Wk' : formatShortDate(start),
        rangeLabel: `${formatShortDate(start)} – ${formatShortDate(end)}`,
        completed: count,
        isCurrentWeek,
        metGoal: count >= state.weeklyGoal && count > 0,
      });
    }

    const totalInWindow = buckets.reduce((acc, b) => acc + b.completed, 0);
    const weeklyAverage = Math.round((totalInWindow / state.analyticsWeeks) * 10) / 10;

    let activeStreakWeeks = 0;
    const currentWeekKey = toWeekKey(currentMonday);
    const startOffset = (countsByWeek.get(currentWeekKey) || 0) > 0 ? 0 : 1;
    for (let w = startOffset; w < 52; w++) {
      const monday = new Date(currentMonday);
      monday.setDate(currentMonday.getDate() - w * 7);
      if ((countsByWeek.get(toWeekKey(monday)) || 0) > 0) {
        activeStreakWeeks += 1;
      } else {
        break;
      }
    }

    const courseProgressList = state.courses
      .map((course) => {
        const doneIds = state.completedLessons[course.id] || [];
        const total = (course.modules && course.modules.length) || course.lectureCount || 1;
        const doneCount = doneIds.length;
        const pct = Math.min(100, Math.round((doneCount / Math.max(1, total)) * 100));
        const nextLesson =
          (course.modules && course.modules.find((m) => !doneIds.includes(m.id))) ||
          (course.modules && course.modules[0]) ||
          { id: 1 };
        return { course, doneCount, total, pct, nextLesson };
      })
      .filter((item) => item.doneCount > 0)
      .sort((a, b) => b.doneCount - a.doneCount);

    return {
      activeEntries,
      weeklyData: buckets,
      thisWeekCount: countsByWeek.get(currentWeekKey) || 0,
      weeklyAverage,
      activeStreakWeeks,
      totalCompleted: activeEntries.length,
      courseProgressList,
    };
  }

  function showChartTooltip(bucket, evt) {
    if (!tooltipEl) {
      tooltipEl = el('div', 'acad-chart-tooltip');
      document.body.appendChild(tooltipEl);
    }
    const goalPct = state.weeklyGoal > 0 ? Math.round((bucket.completed / state.weeklyGoal) * 100) : 0;
    tooltipEl.innerHTML = '';
    const hdr = el('div', null, bucket.isCurrentWeek ? `This Week · ${bucket.rangeLabel}` : bucket.rangeLabel);
    hdr.style.opacity = '0.72';
    hdr.style.fontFamily = 'var(--font-mono)';
    hdr.style.fontSize = '10px';
    tooltipEl.appendChild(hdr);

    const val = el('div', null, `${bucket.completed} ${bucket.completed === 1 ? 'lesson' : 'lessons'} completed`);
    val.style.fontWeight = '600';
    val.style.marginTop = '3px';
    tooltipEl.appendChild(val);

    const pct = el('div', null, `${goalPct}% of ${state.weeklyGoal}-lesson weekly goal`);
    pct.style.opacity = '0.82';
    pct.style.fontFamily = 'var(--font-mono)';
    pct.style.marginTop = '2px';
    tooltipEl.appendChild(pct);

    tooltipEl.style.display = 'block';
    const x = Math.min(window.innerWidth - 190, evt.clientX + 12);
    const y = Math.max(10, evt.clientY - 64);
    tooltipEl.style.left = `${x}px`;
    tooltipEl.style.top = `${y}px`;
  }

  function hideChartTooltip() {
    if (tooltipEl) tooltipEl.style.display = 'none';
  }

  function renderStudyAnalytics(mode) {
    const data = computeAnalyticsData();
    const sec = el('section', 'acad-analytics');
    sec.setAttribute('aria-label', 'Study Analytics');

    // Header
    const head = el('div', 'acad-analytics__head');
    const headLeft = el('div', 'acad-analytics__head-left');
    const icBox = el('div', 'acad-analytics__icon');
    icBox.appendChild(makeIcon('bar-chart', 16));
    headLeft.appendChild(icBox);

    const titleWrap = el('div');
    const title = el('h2', 'acad-analytics__title', 'Study Analytics');
    const wkBadge = el('span', 'acad-card__order', `· ${data.thisWeekCount}/${state.weeklyGoal} this week`);
    wkBadge.style.fontSize = 'var(--text-xs)';
    title.appendChild(wkBadge);
    titleWrap.appendChild(title);
    titleWrap.appendChild(el('p', 'acad-analytics__sub', 'Lessons completed per week across your library'));
    headLeft.appendChild(titleWrap);
    head.appendChild(headLeft);

    const controls = el('div', 'acad-analytics__controls');

    // 4W / 8W / 12W
    const winSeg = el('div', 'acad-seg');
    for (const w of [4, 8, 12]) {
      const btn = el('button', `acad-seg__btn${state.analyticsWeeks === w ? ' is-active' : ''}`, `${w}W`);
      btn.type = 'button';
      btn.style.fontFamily = 'var(--font-mono)';
      btn.addEventListener('click', () => {
        state.analyticsWeeks = w;
        render();
      });
      winSeg.appendChild(btn);
    }
    controls.appendChild(winSeg);

    // Weekly Goal Stepper
    const stepper = el('div', 'acad-stepper');
    stepper.title = 'Weekly lesson target';
    stepper.appendChild(makeIcon('target', 12));
    stepper.appendChild(el('span', null, 'Goal'));

    const minusBtn = el('button', 'acad-icon-btn acad-icon-btn--sm');
    minusBtn.type = 'button';
    minusBtn.setAttribute('aria-label', 'Decrease weekly goal');
    minusBtn.appendChild(makeIcon('minus', 11));
    minusBtn.addEventListener('click', () => handleGoalChange(Math.max(1, state.weeklyGoal - 1)));
    stepper.appendChild(minusBtn);

    stepper.appendChild(el('span', 'acad-stepper__val', String(state.weeklyGoal)));

    const plusBtn = el('button', 'acad-icon-btn acad-icon-btn--sm');
    plusBtn.type = 'button';
    plusBtn.setAttribute('aria-label', 'Increase weekly goal');
    plusBtn.appendChild(makeIcon('plus', 11));
    plusBtn.addEventListener('click', () => handleGoalChange(Math.min(30, state.weeklyGoal + 1)));
    stepper.appendChild(plusBtn);
    controls.appendChild(stepper);

    if (mode === 'compact') {
      const fullBtn = el('button', 'acad-btn acad-btn--ghost');
      fullBtn.type = 'button';
      fullBtn.appendChild(el('span', null, 'Full View'));
      fullBtn.appendChild(makeIcon('chevron-right', 12));
      fullBtn.addEventListener('click', () => {
        resetAllFilters();
        state.isAnalyticsActive = true;
        render();
      });
      controls.appendChild(fullBtn);

      const expBtn = el('button', 'acad-icon-btn acad-icon-btn--sm');
      expBtn.type = 'button';
      expBtn.title = state.analyticsExpanded ? 'Collapse chart' : 'Expand chart';
      expBtn.appendChild(makeIcon(state.analyticsExpanded ? 'chevron-up' : 'chevron-down', 14));
      expBtn.addEventListener('click', () => {
        state.analyticsExpanded = !state.analyticsExpanded;
        render();
      });
      controls.appendChild(expBtn);
    }

    head.appendChild(controls);
    sec.appendChild(head);

    if (mode === 'full' || state.analyticsExpanded) {
      const body = el('div', 'acad-analytics__body');

      // KPI strip
      const kpis = el('div', 'acad-kpi-strip');
      const kpiItems = [
        { label: 'This Week', num: String(data.thisWeekCount), unit: `/ ${state.weeklyGoal} target` },
        { label: `Weekly Avg (${state.analyticsWeeks}W)`, num: String(data.weeklyAverage), unit: 'lessons / wk' },
        {
          label: 'Total Completed',
          num: String(data.totalCompleted),
          unit: `across ${data.courseProgressList.length} ${data.courseProgressList.length === 1 ? 'course' : 'courses'}`,
        },
        {
          label: 'Weekly Streak',
          num: String(data.activeStreakWeeks),
          unit: data.activeStreakWeeks === 1 ? 'week' : 'weeks',
          icon: 'flame',
          activeIcon: data.activeStreakWeeks > 0,
        },
      ];

      for (const item of kpiItems) {
        const kpi = el('div', 'acad-kpi');
        kpi.appendChild(el('div', 'acad-kpi__label', item.label));
        const valRow = el('div', 'acad-kpi__value');
        if (item.icon) {
          const ic = makeIcon(item.icon, 15);
          ic.style.color = item.activeIcon ? 'var(--acad-favorite)' : 'var(--fg-quaternary)';
          valRow.appendChild(ic);
        }
        valRow.appendChild(el('span', 'acad-kpi__num', item.num));
        valRow.appendChild(el('span', 'acad-kpi__unit', item.unit));
        kpi.appendChild(valRow);
        kpis.appendChild(kpi);
      }
      body.appendChild(kpis);

      // Native SVG Bar Chart
      const chartSection = el('div');
      const chartHead = el('div', 'acad-chart-head');
      chartHead.appendChild(el('span', 'acad-chart-label', 'Weekly Completion Volume'));
      const legend = el('div', 'acad-chart-legend');

      const leg1 = el('span', 'acad-legend-item');
      leg1.appendChild(el('span', 'acad-legend-swatch acad-legend-swatch--current'));
      leg1.appendChild(el('span', null, 'Current Week'));
      legend.appendChild(leg1);

      const leg2 = el('span', 'acad-legend-item');
      leg2.appendChild(el('span', 'acad-legend-swatch acad-legend-swatch--met'));
      leg2.appendChild(el('span', null, 'Target Met'));
      legend.appendChild(leg2);

      const leg3 = el('span', 'acad-legend-item');
      leg3.appendChild(el('span', 'acad-legend-line'));
      leg3.appendChild(el('span', null, `Goal (${state.weeklyGoal})`));
      legend.appendChild(leg3);

      chartHead.appendChild(legend);
      chartSection.appendChild(chartHead);

      const chartWrap = el('div', 'acad-chart-wrap');
      const chartH = mode === 'full' ? 240 : 180;
      const chartW = 760;
      const padL = 34;
      const padR = 12;
      const padT = 14;
      const padB = 26;
      const innerW = chartW - padL - padR;
      const innerH = chartH - padT - padB;

      const maxBar = Math.max(...data.weeklyData.map((d) => d.completed), 0);
      const yMax = Math.max(state.weeklyGoal + 1, maxBar + 1, 5);

      const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
      svg.setAttribute('viewBox', `0 0 ${chartW} ${chartH}`);
      svg.setAttribute('class', 'acad-chart-svg');
      svg.style.height = `${chartH}px`;

      // Horizontal grid lines + Y ticks
      const tickSteps = 4;
      for (let t = 0; t <= tickSteps; t++) {
        const val = Math.round((yMax / tickSteps) * t);
        const y = padT + innerH - (val / yMax) * innerH;
        const line = document.createElementNS('http://www.w3.org/2000/svg', 'line');
        line.setAttribute('x1', String(padL));
        line.setAttribute('x2', String(chartW - padR));
        line.setAttribute('y1', String(y));
        line.setAttribute('y2', String(y));
        line.setAttribute('stroke', 'var(--border-hairline)');
        line.setAttribute('stroke-dasharray', '3 3');
        svg.appendChild(line);

        const label = document.createElementNS('http://www.w3.org/2000/svg', 'text');
        label.setAttribute('x', String(padL - 8));
        label.setAttribute('y', String(y + 3));
        label.setAttribute('text-anchor', 'end');
        label.setAttribute('fill', 'var(--fg-tertiary)');
        label.setAttribute('font-size', '10');
        label.setAttribute('font-family', 'var(--font-mono)');
        label.textContent = String(val);
        svg.appendChild(label);
      }

      // Goal dashed line
      const goalY = padT + innerH - (state.weeklyGoal / yMax) * innerH;
      const goalLine = document.createElementNS('http://www.w3.org/2000/svg', 'line');
      goalLine.setAttribute('x1', String(padL));
      goalLine.setAttribute('x2', String(chartW - padR));
      goalLine.setAttribute('y1', String(goalY));
      goalLine.setAttribute('y2', String(goalY));
      goalLine.setAttribute('stroke', 'var(--acad-accent)');
      goalLine.setAttribute('stroke-dasharray', '4 4');
      goalLine.setAttribute('stroke-opacity', '0.7');
      svg.appendChild(goalLine);

      // Bars
      const n = data.weeklyData.length;
      const slotW = innerW / Math.max(1, n);
      const barW = Math.min(42, Math.max(12, slotW * 0.62));

      data.weeklyData.forEach((bucket, idx) => {
        const cx = padL + slotW * idx + slotW / 2;
        const barH = Math.max(bucket.completed > 0 ? 4 : 2, (bucket.completed / yMax) * innerH);
        const bx = cx - barW / 2;
        const by = padT + innerH - barH;

        let fill = 'var(--border-strong)';
        if (bucket.isCurrentWeek) fill = 'var(--acad-accent)';
        else if (bucket.metGoal) fill = 'var(--acad-success)';
        else if (bucket.completed > 0) fill = 'var(--fg-tertiary)';

        const rect = document.createElementNS('http://www.w3.org/2000/svg', 'rect');
        rect.setAttribute('x', String(bx));
        rect.setAttribute('y', String(by));
        rect.setAttribute('width', String(barW));
        rect.setAttribute('height', String(barH));
        rect.setAttribute('rx', '4');
        rect.setAttribute('fill', fill);
        rect.style.cursor = 'default';
        rect.addEventListener('mouseenter', (e) => showChartTooltip(bucket, e));
        rect.addEventListener('mousemove', (e) => showChartTooltip(bucket, e));
        rect.addEventListener('mouseleave', hideChartTooltip);
        svg.appendChild(rect);

        const xLbl = document.createElementNS('http://www.w3.org/2000/svg', 'text');
        xLbl.setAttribute('x', String(cx));
        xLbl.setAttribute('y', String(chartH - 6));
        xLbl.setAttribute('text-anchor', 'middle');
        xLbl.setAttribute('fill', bucket.isCurrentWeek ? 'var(--fg-primary)' : 'var(--fg-tertiary)');
        xLbl.setAttribute('font-size', '10');
        xLbl.setAttribute('font-family', 'var(--font-mono)');
        xLbl.textContent = bucket.shortLabel;
        svg.appendChild(xLbl);
      });

      chartWrap.appendChild(svg);
      chartSection.appendChild(chartWrap);

      if (data.totalCompleted === 0) {
        const hint = el(
          'p',
          'acad-analytics__sub',
          'Mark any lesson complete inside a course syllabus or video player to record weekly study progress live.'
        );
        hint.style.marginTop = '8px';
        chartSection.appendChild(hint);
      }

      body.appendChild(chartSection);

      // Full mode: Active courses + Recent completions
      if (mode === 'full') {
        const split = el('div', 'acad-analytics__split');

        // Left: Active courses
        const leftCol = el('div');
        const leftHead = el('div', 'acad-analytics__col-head');
        leftHead.appendChild(
          el(
            'h3',
            'acad-analytics__col-title',
            data.courseProgressList.length > 0 ? 'Active Course Progress' : 'Start Tracking a Course'
          )
        );
        if (data.courseProgressList.length > 0) {
          leftHead.appendChild(
            el('span', 'acad-card__order', `${data.courseProgressList.length} in progress`)
          );
        }
        leftCol.appendChild(leftHead);

        const activeList = el('div', 'acad-panel-list');
        const itemsToShow =
          data.courseProgressList.length > 0
            ? data.courseProgressList
            : state.courses
                .filter((c) => window.AcademyCards && window.AcademyCards.isCoursePlayable(c))
                .slice(0, 3)
                .map((course) => ({ course, doneCount: 0, total: course.lectureCount || 1, pct: 0, nextLesson: { id: 1 } }));

        for (const item of itemsToShow) {
          const row = el('div', 'acad-panel-row');
          const info = el('div');
          info.style.minWidth = '0';
          info.style.flex = '1';

          const codeLine = el('div', 'acad-list-card__kicker');
          codeLine.appendChild(el('span', 'acad-list-card__code', item.course.code));
          codeLine.appendChild(el('span', null, '·'));
          codeLine.appendChild(el('span', null, item.course.institution));
          info.appendChild(codeLine);

          const titleBtn = el('button', 'acad-breadcrumbs__btn', item.course.title);
          titleBtn.style.padding = '0';
          titleBtn.style.maxWidth = '100%';
          titleBtn.style.color = 'var(--fg-primary)';
          titleBtn.style.fontWeight = '600';
          titleBtn.addEventListener('click', () => openDrawerForCourse(item.course));
          info.appendChild(titleBtn);

          if (item.doneCount > 0) {
            const prog = el('div', 'acad-card__progress');
            const track = el('div', 'acad-progress-track');
            const fill = el('div', 'acad-progress-fill');
            fill.style.width = `${Math.max(4, item.pct)}%`;
            track.appendChild(fill);
            prog.appendChild(track);
            prog.appendChild(el('span', 'acad-card__progress-text', `${item.doneCount}/${item.total} (${item.pct}%)`));
            info.appendChild(prog);
          }

          row.appendChild(info);

          const acts = el('div', 'acad-card__actions');
          const playBtn = el('button', 'acad-watch-btn');
          playBtn.type = 'button';
          playBtn.appendChild(makeIcon('play', 10));
          playBtn.appendChild(el('span', null, item.doneCount > 0 ? 'Resume' : 'Start'));
          playBtn.addEventListener('click', () => openPlayerForCourse(item.course, item.nextLesson.id));
          acts.appendChild(playBtn);

          const sylBtn = el('button', 'acad-btn');
          sylBtn.type = 'button';
          sylBtn.textContent = 'Syllabus';
          sylBtn.addEventListener('click', () => openDrawerForCourse(item.course));
          acts.appendChild(sylBtn);
          row.appendChild(acts);
          activeList.appendChild(row);
        }
        leftCol.appendChild(activeList);
        split.appendChild(leftCol);

        // Right: Recent Completions
        const rightCol = el('div');
        const rightHead = el('div', 'acad-analytics__col-head');
        rightHead.appendChild(el('h3', 'acad-analytics__col-title', 'Recent Completions'));
        rightHead.appendChild(
          el('span', 'acad-card__order', `Last ${Math.min(8, data.activeEntries.length)}`)
        );
        rightCol.appendChild(rightHead);

        if (data.activeEntries.length > 0) {
          const recList = el('div', 'acad-panel-list');
          for (const entry of data.activeEntries.slice(0, 8)) {
            const course = state.courses.find((c) => c.id === entry.courseId);
            const lesson = course && course.modules && course.modules.find((m) => m.id === entry.lessonId);
            const row = el('div', 'acad-panel-row');
            row.style.cursor = 'default';
            row.addEventListener('click', () => course && openPlayerForCourse(course, entry.lessonId));

            const left = el('div', 'acad-list-card__left');
            const chk = makeIcon('check-circle', 15);
            chk.style.color = 'var(--acad-success)';
            chk.style.flexShrink = '0';
            left.appendChild(chk);

            const txt = el('div');
            txt.style.minWidth = '0';
            txt.appendChild(
              el('div', 'acad-list-card__title', lesson ? lesson.title : `Lesson #${entry.lessonId}`)
            );
            txt.appendChild(
              el(
                'div',
                'acad-list-card__sub',
                `${(course && course.code) || entry.courseId} · ${(course && course.title) || 'Course'}`
              )
            );
            left.appendChild(txt);
            row.appendChild(left);

            row.appendChild(el('span', 'acad-card__order', formatRelativeDate(entry.completedAt)));
            recList.appendChild(row);
          }
          rightCol.appendChild(recList);
        } else {
          const empty = el('div', 'acad-empty');
          empty.style.padding = 'var(--space-6)';
          empty.appendChild(el('p', 'acad-empty__title', 'No completed lessons recorded yet'));
          empty.appendChild(
            el(
              'p',
              'acad-empty__body',
              'Check off lessons in any course syllabus or press M inside the video player to log completions.'
            )
          );
          rightCol.appendChild(empty);
        }

        split.appendChild(rightCol);
        body.appendChild(split);
      }

      sec.appendChild(body);
    }

    return sec;
  }

  // ---- Actions & Delegates ----

  async function handleToggleBookmark(courseId) {
    const idx = state.bookmarkedIds.indexOf(courseId);
    if (idx >= 0) state.bookmarkedIds.splice(idx, 1);
    else state.bookmarkedIds.push(courseId);
    render();
    try {
      const a = api();
      if (a && a.toggleBookmark) await a.toggleBookmark(courseId);
    } catch (err) {
      toast(err.message || 'Could not update bookmark');
    }
  }

  async function handleGoalChange(goal) {
    const clamped = Math.max(1, Math.min(30, goal));
    state.weeklyGoal = clamped;
    render();
    try {
      const a = api();
      if (a && a.setWeeklyGoal) await a.setWeeklyGoal(clamped);
    } catch {}
  }

  async function handleSync() {
    if (state.isSyncing) return;
    state.isSyncing = true;
    state.syncReport = null;
    render();
    try {
      const a = api();
      if (a && a.syncRepositories) {
        const res = await a.syncRepositories();
        state.syncReport = res || null;
        await loadSnapshot();
        state.lastSyncTime = (res && res.timestamp) || new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
        const count = res && typeof res.newCoursesAdded === 'number' ? res.newCoursesAdded : (res && typeof res.added === 'number' ? res.added : 0);
        if (res && res.success === false) {
          toast(res.message || 'Repository sync completed with errors');
        } else {
          toast(count > 0 ? `Synced ${count} new course(s) from repositories` : 'All 5 repositories are up to date');
        }
      }
    } catch (err) {
      state.syncReport = { success: false, message: err.message || 'Repository sync failed', errors: [err.message || 'Unknown error'] };
      toast(err.message || 'Repository sync failed');
    } finally {
      state.isSyncing = false;
      render();
    }
  }

  async function handleDeleteCollection(col) {
    state.collections = state.collections.filter((c) => c.id !== col.id);
    if (state.activeCollectionId === col.id) state.activeCollectionId = null;
    render();
    try {
      const a = api();
      if (a && a.deleteCollection) await a.deleteCollection(col.id);
      toast(`Deleted "${col.name}"`);
    } catch (err) {
      toast(err.message || 'Failed to delete collection');
    }
  }

  async function handleExportCollection(col) {
    if (window.AcademyModals && window.AcademyModals.openExportImport) {
      window.AcademyModals.openExportImport({
        collections: state.collections,
        initialCollectionId: col.id,
        onImport: async () => {
          await loadSnapshot();
          render();
        },
      });
    }
  }

  function recordCourseInteraction(courseId, lessonId) {
    state.lastInteractedCourseId = courseId;
    if (lessonId) state.lastInteractedLessonId = lessonId;
    state.recentlyViewedIds = [courseId, ...state.recentlyViewedIds.filter((id) => id !== courseId)].slice(0, 20);
    const a = api();
    if (a && a.recordView) a.recordView(courseId).catch(() => {});
  }

  function openDrawerForCourse(course) {
    if (!course) return;
    recordCourseInteraction(course.id);
    if (window.AcademyDrawer && window.AcademyDrawer.open) {
      window.AcademyDrawer.open(course, {
        allCourses: state.courses,
        collections: state.collections,
        completedLessons: state.completedLessons[course.id] || [],
        isBookmarked: state.bookmarkedIds.includes(course.id),
        userNote: state.userNotes[course.id] || '',
        onToggleBookmark: (id) => handleToggleBookmark(id),
        onPlayLesson: (c, lessonId) => openPlayerForCourse(c, lessonId),
        onSelectCourse: (c) => openDrawerForCourse(c),
        onSearchPrerequisite: (prereq) => {
          resetAllFilters();
          state.searchQuery = prereq;
          if (window.AcademyDrawer.close) window.AcademyDrawer.close();
          render();
        },
        onStateChange: async () => {
          await loadSnapshot();
          render();
        },
      });
    }
  }

  function openPlayerForCourse(course, lessonId = 1) {
    if (!course) return;
    recordCourseInteraction(course.id, lessonId);
    if (window.AcademyPlayer && window.AcademyPlayer.open) {
      window.AcademyPlayer.open(course, {
        initialLessonId: lessonId,
        completedLessons: state.completedLessons[course.id] || [],
        userNote: state.userNotes[course.id] || '',
        videoPositions: state.videoPositions || {},
        onStateChange: async () => {
          await loadSnapshot();
          render();
        },
      });
    }
  }

  // ---- Render ----

  function renderHeader(categories) {
    const header = el('header', 'acad-header');

    // Breadcrumbs
    const left = el('div', 'acad-header__left');
    const nav = el('nav', 'acad-breadcrumbs');
    nav.setAttribute('aria-label', 'Breadcrumb');

    const rootBtn = el('button', 'acad-breadcrumbs__btn', 'Corsoe');
    rootBtn.type = 'button';
    rootBtn.addEventListener('click', () => {
      resetAllFilters();
      state.isHomeActive = true;
      render();
    });
    nav.appendChild(rootBtn);

    let currentLabel = 'All Courses';
    if (state.isHomeActive) currentLabel = 'Home';
    else if (state.isSettingsActive) currentLabel = 'Settings & Preferences';
    else if (state.isAnalyticsActive) currentLabel = 'Study Analytics';
    else if (state.showOnlyBookmarked) currentLabel = 'Bookmarks';
    else if (state.isRecentlyViewedActive) currentLabel = 'Recently Viewed';
    else if (state.activeCollectionId) {
      const col = state.collections.find((c) => c.id === state.activeCollectionId);
      currentLabel = col ? col.name : 'Collection';
    } else if (state.activeLearningPath) {
      currentLabel = state.activeLearningPath.title;
    } else if (state.activeRepoFilter !== 'all') {
      currentLabel = state.activeRepoFilter;
    } else if (state.activeCategory !== 'all') {
      const cat = categories.find((c) => c.id === state.activeCategory);
      currentLabel = cat ? cat.name : state.activeCategory;
    }

    nav.appendChild(el('span', 'acad-breadcrumbs__sep', '/'));
    nav.appendChild(el('span', 'acad-breadcrumbs__current', currentLabel));
    left.appendChild(nav);
    header.appendChild(left);

    // Search
    const searchWrap = el('div', 'acad-search');
    const sIcon = el('span', 'acad-search__icon');
    sIcon.appendChild(makeIcon('search', 14));
    searchWrap.appendChild(sIcon);

    const input = el('input', 'acad-search__input');
    input.type = 'text';
    input.value = state.searchQuery;
    input.placeholder = 'Search courses, faculty, topics, or code...';
    input.addEventListener('input', (e) => {
      state.searchQuery = e.target.value;
      renderCatalogSection();
    });
    searchInputEl = input;
    searchWrap.appendChild(input);

    if (state.searchQuery) {
      const clr = el('button', 'acad-icon-btn acad-icon-btn--sm acad-search__clear');
      clr.type = 'button';
      clr.title = 'Clear search';
      clr.appendChild(makeIcon('xmark', 13));
      clr.addEventListener('click', () => {
        state.searchQuery = '';
        render();
      });
      searchWrap.appendChild(clr);
    } else {
      searchWrap.appendChild(el('kbd', 'acad-search__kbd', '⌘K'));
    }
    header.appendChild(searchWrap);

    // Actions
    const acts = el('div', 'acad-header__actions');

    const syncBtn = el('button', 'acad-btn');
    syncBtn.type = 'button';
    syncBtn.disabled = state.isSyncing;
    syncBtn.title = state.lastSyncTime
      ? `Sync with GitHub repos (Last synced: ${state.lastSyncTime})`
      : 'Sync with repositories';
    syncBtn.appendChild(makeIcon('refresh', 13, state.isSyncing ? 'acad-spin' : ''));
    syncBtn.appendChild(el('span', null, state.isSyncing ? 'Syncing…' : 'Sync'));
    syncBtn.addEventListener('click', handleSync);
    acts.appendChild(syncBtn);

    const ioBtn = el('button', 'acad-btn');
    ioBtn.type = 'button';
    ioBtn.title = 'Export or Import Collections (JSON)';
    ioBtn.appendChild(makeIcon('transfer', 13));
    ioBtn.appendChild(el('span', null, 'JSON'));
    ioBtn.addEventListener('click', () => {
      if (window.AcademyModals && window.AcademyModals.openExportImport) {
        window.AcademyModals.openExportImport({
          collections: state.collections,
          onImport: async () => {
            await loadSnapshot();
            render();
          },
        });
      }
    });
    acts.appendChild(ioBtn);

    const addBtn = el('button', 'acad-btn acad-btn--ink');
    addBtn.type = 'button';
    addBtn.title = 'Add a custom course';
    addBtn.appendChild(makeIcon('plus', 13));
    addBtn.appendChild(el('span', null, 'Add Course'));
    addBtn.addEventListener('click', () => {
      if (window.AcademyModals && window.AcademyModals.openAddCourse) {
        window.AcademyModals.openAddCourse({
          onCreate: async () => {
            await loadSnapshot();
            render();
          },
        });
      }
    });
    acts.appendChild(addBtn);

    const bmBtn = el('button', `acad-icon-btn${state.showOnlyBookmarked ? ' is-active' : ''}`);
    bmBtn.type = 'button';
    bmBtn.title = `View Bookmarked Courses (${state.bookmarkedIds.length})`;
    bmBtn.appendChild(makeIcon('bookmark', 15));
    if (state.bookmarkedIds.length > 0) {
      bmBtn.appendChild(el('span', 'acad-badge-dot'));
    }
    bmBtn.addEventListener('click', () => {
      resetAllFilters();
      state.showOnlyBookmarked = true;
      render();
    });
    acts.appendChild(bmBtn);

    header.appendChild(acts);
    return header;
  }

  function renderFilterBar(categories, filteredCount) {
    const bar = el('div', 'acad-filterbar');

    // Row 1: Discipline underline tabs
    const tabs = el('div', 'acad-tabs');
    for (const cat of categories) {
      const active = state.activeCategory === cat.id;
      const tab = el('button', `acad-tab${active ? ' is-active' : ''}`);
      tab.type = 'button';
      tab.appendChild(el('span', null, cat.name));
      tab.appendChild(el('span', 'acad-tab__count', String(cat.count)));
      tab.addEventListener('click', () => {
        state.activeCategory = cat.id;
        state.selectedSubtopic = null;
        render();
      });
      tabs.appendChild(tab);
    }
    bar.appendChild(tabs);

    // Row 2: Subtopic chips
    const activeCat = categories.find((c) => c.id === state.activeCategory);
    if (activeCat && Array.isArray(activeCat.subtopics) && activeCat.subtopics.length > 0) {
      const subRow = el('div', 'acad-subtopics');
      subRow.appendChild(el('span', 'acad-subtopics__label', 'Subtopics'));

      const allChip = el('button', `acad-chip${state.selectedSubtopic === null ? ' is-active' : ''}`, 'All');
      allChip.type = 'button';
      allChip.addEventListener('click', () => {
        state.selectedSubtopic = null;
        render();
      });
      subRow.appendChild(allChip);

      for (const sub of activeCat.subtopics) {
        const isSel = state.selectedSubtopic === sub;
        const chip = el('button', `acad-chip${isSel ? ' is-accent' : ''}`, sub);
        chip.type = 'button';
        chip.addEventListener('click', () => {
          state.selectedSubtopic = isSel ? null : sub;
          render();
        });
        subRow.appendChild(chip);
      }
      bar.appendChild(subRow);
    }

    // Row 3: Workspace Toolbar
    const toolbar = el('div', 'acad-toolbar');
    const left = el('div', 'acad-toolbar__left');
    const countSpan = el('span');
    countSpan.appendChild(el('strong', 'acad-toolbar__count', String(filteredCount)));
    countSpan.appendChild(document.createTextNode(` of ${state.courses.length} courses`));
    left.appendChild(countSpan);

    const activeFilterCount = state.selectedDifficulties.length + state.selectedInstitutions.length;
    const hasAnyFilter =
      state.activeCategory !== 'all' ||
      state.selectedSubtopic !== null ||
      activeFilterCount > 0 ||
      state.searchQuery.trim() !== '' ||
      state.activeRepoFilter !== 'all' ||
      state.showOnlyBookmarked ||
      state.isRecentlyViewedActive ||
      state.activeCollectionId !== null ||
      state.activeLearningPath !== null;

    if (hasAnyFilter) {
      left.appendChild(el('span', null, '·'));
      const resetBtn = el('button', 'acad-btn acad-btn--ghost');
      resetBtn.type = 'button';
      resetBtn.style.color = 'var(--acad-accent-fg)';
      resetBtn.appendChild(makeIcon('rotate-ccw', 12));
      resetBtn.appendChild(el('span', null, 'Reset'));
      resetBtn.addEventListener('click', () => {
        resetAllFilters();
        render();
      });
      left.appendChild(resetBtn);
    }
    toolbar.appendChild(left);

    const right = el('div', 'acad-toolbar__right');

    // Quick difficulty toggles
    const diffSeg = el('div', 'acad-seg');
    for (const diff of DIFFICULTIES) {
      const isSel = state.selectedDifficulties.includes(diff);
      const btn = el('button', `acad-seg__btn${isSel ? ' is-active' : ''}`, diff);
      btn.type = 'button';
      btn.addEventListener('click', () => {
        if (isSel) state.selectedDifficulties = state.selectedDifficulties.filter((d) => d !== diff);
        else state.selectedDifficulties.push(diff);
        render();
      });
      diffSeg.appendChild(btn);
    }
    right.appendChild(diffSeg);

    // 8-option Sort
    const sortWrap = el('div', 'acad-select-wrap');
    sortWrap.appendChild(makeIcon('sort', 13));
    const sel = el('select', 'acad-select');
    sel.setAttribute('aria-label', 'Sort courses by');
    const sortOpts = [
      ['repo', 'Repo Order (Default)'],
      ['popular', 'Most Popular'],
      ['rating', 'Highest Rated'],
      ['duration-desc', 'Duration (Longest)'],
      ['duration-asc', 'Duration (Shortest)'],
      ['lectures', 'Most Lectures'],
      ['code', 'Course Code'],
      ['title', 'Alphabetical (A–Z)'],
    ];
    for (const [val, label] of sortOpts) {
      const opt = el('option', null, label);
      opt.value = val;
      if (state.sortBy === val) opt.selected = true;
      sel.appendChild(opt);
    }
    sel.addEventListener('change', (e) => {
      state.sortBy = e.target.value;
      render();
    });
    sortWrap.appendChild(sel);
    right.appendChild(sortWrap);

    // Advanced Filter button
    const advBtn = el(
      'button',
      `acad-btn${state.isFilterDrawerOpen || activeFilterCount > 0 ? ' acad-btn--ink' : ''}`
    );
    advBtn.type = 'button';
    advBtn.appendChild(makeIcon('sliders', 13));
    advBtn.appendChild(el('span', null, 'Filters'));
    if (activeFilterCount > 0) {
      advBtn.appendChild(el('span', 'acad-card__order', `(${activeFilterCount})`));
    }
    advBtn.addEventListener('click', () => {
      state.isFilterDrawerOpen = !state.isFilterDrawerOpen;
      render();
    });
    right.appendChild(advBtn);

    // Grid / List toggle
    const viewSeg = el('div', 'acad-seg');
    const gridBtn = el('button', `acad-seg__btn acad-seg__btn--icon${state.viewMode === 'grid' ? ' is-active' : ''}`);
    gridBtn.type = 'button';
    gridBtn.title = 'Grid view';
    gridBtn.setAttribute('aria-label', 'Grid view');
    gridBtn.appendChild(makeIcon('grid', 13));
    gridBtn.addEventListener('click', () => {
      state.viewMode = 'grid';
      const a = api();
      if (a && a.setPreferences) a.setPreferences({ viewMode: 'grid' }).catch(() => {});
      render();
    });
    viewSeg.appendChild(gridBtn);

    const listBtn = el('button', `acad-seg__btn acad-seg__btn--icon${state.viewMode === 'list' ? ' is-active' : ''}`);
    listBtn.type = 'button';
    listBtn.title = 'List view';
    listBtn.setAttribute('aria-label', 'List view');
    listBtn.appendChild(makeIcon('list', 13));
    listBtn.addEventListener('click', () => {
      state.viewMode = 'list';
      const a = api();
      if (a && a.setPreferences) a.setPreferences({ viewMode: 'list' }).catch(() => {});
      render();
    });
    viewSeg.appendChild(listBtn);
    right.appendChild(viewSeg);

    toolbar.appendChild(right);
    bar.appendChild(toolbar);

    // Expandable Advanced Filter Panel
    if (state.isFilterDrawerOpen) {
      const panel = el('div', 'acad-adv-filters');
      const pHead = el('div', 'acad-adv-filters__head');
      const pTitle = el('h4', 'acad-adv-filters__title');
      pTitle.appendChild(makeIcon('sliders', 13));
      pTitle.appendChild(el('span', null, 'Catalog Filters'));
      pHead.appendChild(pTitle);

      const closeBtn = el('button', 'acad-icon-btn acad-icon-btn--sm');
      closeBtn.type = 'button';
      closeBtn.setAttribute('aria-label', 'Close filter panel');
      closeBtn.appendChild(makeIcon('xmark', 14));
      closeBtn.addEventListener('click', () => {
        state.isFilterDrawerOpen = false;
        render();
      });
      pHead.appendChild(closeBtn);
      panel.appendChild(pHead);

      const grid = el('div', 'acad-adv-filters__grid');

      // Institutions
      const instCol = el('div');
      instCol.appendChild(el('span', 'acad-adv-filters__section-label', 'University & Source'));
      const instGrid = el('div', 'acad-check-grid');
      for (const inst of INSTITUTIONS) {
        const checked = state.selectedInstitutions.includes(inst);
        const item = el('button', `acad-check-item${checked ? ' is-checked' : ''}`);
        item.type = 'button';
        const box = el('span', 'acad-check-box');
        if (checked) box.appendChild(makeIcon('check', 11));
        item.appendChild(box);
        item.appendChild(el('span', null, inst));
        item.addEventListener('click', () => {
          if (checked) state.selectedInstitutions = state.selectedInstitutions.filter((x) => x !== inst);
          else state.selectedInstitutions.push(inst);
          render();
        });
        instGrid.appendChild(item);
      }
      instCol.appendChild(instGrid);
      grid.appendChild(instCol);

      // Difficulties
      const diffCol = el('div');
      diffCol.appendChild(el('span', 'acad-adv-filters__section-label', 'Course Difficulty'));
      const diffList = el('div', 'acad-check-list');
      for (const diff of DIFFICULTIES) {
        const checked = state.selectedDifficulties.includes(diff);
        const item = el('button', `acad-check-item${checked ? ' is-checked' : ''}`);
        item.type = 'button';
        const box = el('span', 'acad-check-box');
        if (checked) box.appendChild(makeIcon('check', 11));
        item.appendChild(box);
        item.appendChild(el('span', null, `${diff} Level`));
        item.addEventListener('click', () => {
          if (checked) state.selectedDifficulties = state.selectedDifficulties.filter((x) => x !== diff);
          else state.selectedDifficulties.push(diff);
          render();
        });
        diffList.appendChild(item);
      }
      diffCol.appendChild(diffList);
      grid.appendChild(diffCol);
      panel.appendChild(grid);

      const foot = el('div', 'acad-adv-filters__foot');
      const clrAll = el('button', 'acad-btn acad-btn--ghost', 'Clear All');
      clrAll.type = 'button';
      clrAll.addEventListener('click', () => {
        state.selectedInstitutions = [];
        state.selectedDifficulties = [];
        render();
      });
      foot.appendChild(clrAll);

      const applyBtn = el('button', 'acad-btn acad-btn--ink', 'Apply Filters');
      applyBtn.type = 'button';
      applyBtn.addEventListener('click', () => {
        state.isFilterDrawerOpen = false;
        render();
      });
      foot.appendChild(applyBtn);
      panel.appendChild(foot);

      bar.appendChild(panel);
    }

    return bar;
  }

  let catalogContainerEl = null;

  function renderCatalogSection() {
    if (!catalogContainerEl) return;
    catalogContainerEl.innerHTML = '';

    const filtered = getFilteredCourses();
    if (filtered.length === 0) {
      const empty = el('div', 'acad-empty');
      const ic = el('div', 'acad-empty__icon');
      ic.appendChild(makeIcon('search', 20));
      empty.appendChild(ic);
      empty.appendChild(el('h3', 'acad-empty__title', 'No matching courses found'));
      empty.appendChild(
        el('p', 'acad-empty__body', 'Try clearing your search query or adjusting the active discipline and difficulty filters.')
      );
      const resetBtn = el('button', 'acad-btn acad-btn--primary', 'Reset Filters');
      resetBtn.type = 'button';
      resetBtn.addEventListener('click', () => {
        resetAllFilters();
        render();
      });
      empty.appendChild(resetBtn);
      catalogContainerEl.appendChild(empty);
      return;
    }

    let contextMenuEl = null;
    function closeContextMenu() {
      if (contextMenuEl && contextMenuEl.parentNode) {
        contextMenuEl.parentNode.removeChild(contextMenuEl);
      }
      contextMenuEl = null;
    }

    function toggleCourseSelection(courseId) {
      if (state.selectedCourseIds.includes(courseId)) {
        state.selectedCourseIds = state.selectedCourseIds.filter((id) => id !== courseId);
      } else {
        state.selectedCourseIds = [...state.selectedCourseIds, courseId];
      }
      renderCatalogSection();
    }

    function showCardContextMenu(course, event) {
      closeContextMenu();
      const menu = el('div', 'acad-context-menu');
      menu.setAttribute('role', 'menu');
      menu.style.left = `${Math.min(window.innerWidth - 220, event.clientX)}px`;
      menu.style.top = `${Math.min(window.innerHeight - 280, event.clientY)}px`;

      const addItem = (label, onClick, danger = false) => {
        const btn = el('button', `acad-context-menu__item${danger ? ' is-danger' : ''}`, label);
        btn.type = 'button';
        btn.setAttribute('role', 'menuitem');
        btn.addEventListener('click', () => {
          closeContextMenu();
          onClick();
        });
        menu.appendChild(btn);
      };

      addItem('Open Course Details', () => openDrawerForCourse(course));
      if (window.AcademyCards?.isCoursePlayable?.(course)) {
        addItem('Watch in Video Player', () => openPlayerForCourse(course, 1));
      }
      const isBm = state.bookmarkedIds.includes(course.id);
      addItem(isBm ? 'Remove Bookmark' : 'Bookmark Course', () => handleToggleBookmark(course.id));
      addItem(
        state.selectedCourseIds.includes(course.id) ? 'Deselect Course' : 'Select Course',
        () => toggleCourseSelection(course.id)
      );

      if (state.collections.length > 0) {
        menu.appendChild(el('div', 'acad-context-menu__sep'));
        for (const col of state.collections.slice(0, 5)) {
          const inCol = Array.isArray(col.courseIds) && col.courseIds.includes(course.id);
          addItem(`${inCol ? '✓ ' : '+ '}Add to ${col.name}`, async () => {
            const a = api();
            if (!inCol && a && a.addCourseToCollection) {
              await a.addCourseToCollection(col.id, course.id);
              await loadSnapshot();
              toast(`Added to "${col.name}"`);
              render();
            }
          });
        }
      }

      menu.appendChild(el('div', 'acad-context-menu__sep'));
      addItem('Copy Course Link', () => {
        const url = `${window.location.origin}${window.location.pathname}#course=${encodeURIComponent(course.id)}`;
        if (navigator.clipboard?.writeText) navigator.clipboard.writeText(url).catch(() => {});
        toast('Copied course link');
      });

      if (course.isCustom) {
        addItem('Delete Custom Course', async () => {
          const a = api();
          if (a && a.deleteCustomCourse) {
            await a.deleteCustomCourse(course.id);
            await loadSnapshot();
            toast(`Deleted "${course.title}"`);
            render();
          }
        }, true);
      }

      document.body.appendChild(menu);
      contextMenuEl = menu;
      const dismiss = (ev) => {
        if (contextMenuEl && !contextMenuEl.contains(ev.target)) {
          closeContextMenu();
          window.removeEventListener('mousedown', dismiss, true);
        }
      };
      setTimeout(() => window.addEventListener('mousedown', dismiss, true), 0);
    }

    const wrap = el('div', state.viewMode === 'list' ? 'acad-list' : 'acad-grid');
    const pageSize = state.pageSize > 0 ? state.pageSize : filtered.length;
    const totalPages = Math.max(1, Math.ceil(filtered.length / pageSize));
    if (state.currentPage > totalPages) state.currentPage = totalPages;
    const startIdx = (state.currentPage - 1) * pageSize;
    const pageItems = filtered.slice(startIdx, startIdx + pageSize);

    if (state.selectedCourseIds.length > 0) {
      const bulk = el('div', 'acad-bulk-bar');
      bulk.appendChild(el('span', 'acad-bulk-bar__count', `${state.selectedCourseIds.length} selected`));
      const bulkActs = el('div', 'acad-bulk-bar__actions');

      const bmAllBtn = el('button', 'acad-btn', 'Bookmark Selected');
      bmAllBtn.type = 'button';
      bmAllBtn.addEventListener('click', async () => {
        const a = api();
        for (const id of state.selectedCourseIds) {
          if (!state.bookmarkedIds.includes(id) && a?.toggleBookmark) {
            await a.toggleBookmark(id);
          }
        }
        state.selectedCourseIds = [];
        await loadSnapshot();
        toast('Bookmarked selected courses');
        render();
      });
      bulkActs.appendChild(bmAllBtn);

      if (state.collections.length > 0) {
        const colSel = el('select', 'acad-select');
        const defOpt = el('option', null, 'Add to Collection…');
        defOpt.value = '';
        colSel.appendChild(defOpt);
        state.collections.forEach((col) => {
          const opt = el('option', null, col.name);
          opt.value = col.id;
          colSel.appendChild(opt);
        });
        colSel.addEventListener('change', async () => {
          const colId = colSel.value;
          if (!colId) return;
          const a = api();
          for (const id of state.selectedCourseIds) {
            if (a?.addCourseToCollection) await a.addCourseToCollection(colId, id);
          }
          state.selectedCourseIds = [];
          await loadSnapshot();
          toast('Added selected courses to collection');
          render();
        });
        bulkActs.appendChild(colSel);
      }

      const clrBtn = el('button', 'acad-btn', 'Clear');
      clrBtn.type = 'button';
      clrBtn.addEventListener('click', () => {
        state.selectedCourseIds = [];
        renderCatalogSection();
      });
      bulkActs.appendChild(clrBtn);
      bulk.appendChild(bulkActs);
      catalogContainerEl.appendChild(bulk);
    }

    for (const course of pageItems) {
      if (window.AcademyCards && window.AcademyCards.renderCourseCard) {
        wrap.appendChild(
          window.AcademyCards.renderCourseCard(course, {
            viewMode: state.viewMode,
            isBookmarked: state.bookmarkedIds.includes(course.id),
            isSelected: state.selectedCourseIds.includes(course.id),
            completedLessonIds: state.completedLessons[course.id] || [],
            onSelect: openDrawerForCourse,
            onPlay: (c) => openPlayerForCourse(c, 1),
            onToggleBookmark: handleToggleBookmark,
            onToggleSelect: (id) => toggleCourseSelection(id),
            onContextMenu: (c, ev) => showCardContextMenu(c, ev),
            getDragIds: (id) =>
              state.selectedCourseIds.includes(id) && state.selectedCourseIds.length > 1
                ? state.selectedCourseIds
                : [id],
          })
        );
      }
    }
    catalogContainerEl.appendChild(wrap);

    if (totalPages > 1) {
      const pag = el('div', 'acad-pagination');
      pag.appendChild(
        el(
          'span',
          'acad-pagination__info',
          `Showing ${startIdx + 1}–${Math.min(filtered.length, startIdx + pageSize)} of ${filtered.length} courses`
        )
      );
      const pagBtns = el('div', 'acad-pagination__btns');
      const prevBtn = el('button', 'acad-btn', '← Previous');
      prevBtn.type = 'button';
      prevBtn.disabled = state.currentPage <= 1;
      prevBtn.addEventListener('click', () => {
        state.currentPage = Math.max(1, state.currentPage - 1);
        renderCatalogSection();
      });
      const nextBtn = el('button', 'acad-btn', 'Next →');
      nextBtn.type = 'button';
      nextBtn.disabled = state.currentPage >= totalPages;
      nextBtn.addEventListener('click', () => {
        state.currentPage = Math.min(totalPages, state.currentPage + 1);
        renderCatalogSection();
      });
      pagBtns.appendChild(prevBtn);
      pagBtns.appendChild(el('span', 'acad-pagination__page', `Page ${state.currentPage} of ${totalPages}`));
      pagBtns.appendChild(nextBtn);
      pag.appendChild(pagBtns);
      catalogContainerEl.appendChild(pag);
    }
  }

  function renderHomeDashboard() {
    const wrap = el('div', 'acad-home');

    const hero = el('section', 'acad-home-hero');
    const heroLeft = el('div');
    heroLeft.appendChild(el('div', 'acad-home-hero__eyebrow', 'CORSOE · ATHENAEUM COURSE LIBRARY'));
    heroLeft.appendChild(el('h1', 'acad-home-hero__title', 'Welcome back to your university curriculum'));
    heroLeft.appendChild(
      el(
        'p',
        'acad-home-hero__sub',
        `${state.courses.length} curated courses · ${state.learningPaths.length} structured learning paths · ${state.bookmarkedIds.length} bookmarked`
      )
    );
    const heroActs = el('div', 'acad-home-hero__actions');
    const browseBtn = el('button', 'acad-btn acad-btn--primary', 'Explore Catalogue');
    browseBtn.type = 'button';
    browseBtn.addEventListener('click', () => {
      resetAllFilters();
      render();
    });
    const pathsBtn = el('button', 'acad-btn', 'Learning Paths');
    pathsBtn.type = 'button';
    pathsBtn.addEventListener('click', () => {
      if (window.AcademyModals?.openLearningPaths) {
        window.AcademyModals.openLearningPaths({
          paths: state.learningPaths,
          courses: state.courses,
          completedLessonsMap: state.completedLessons,
          onApplyPath: (path) => {
            resetAllFilters();
            state.activeLearningPath = path;
            render();
          },
        });
      }
    });
    const syncBtn = el('button', 'acad-btn', state.isSyncing ? 'Syncing…' : 'Sync Repositories');
    syncBtn.type = 'button';
    syncBtn.disabled = state.isSyncing;
    syncBtn.addEventListener('click', handleSync);
    heroActs.appendChild(browseBtn);
    heroActs.appendChild(pathsBtn);
    heroActs.appendChild(syncBtn);
    heroLeft.appendChild(heroActs);
    hero.appendChild(heroLeft);
    wrap.appendChild(hero);

    // Continue Watching Banner
    const bannerCourse =
      state.courses.find((c) => c.id === state.lastInteractedCourseId) ||
      state.courses.find((c) => (state.completedLessons[c.id] || []).length > 0) ||
      state.courses[0];
    if (bannerCourse && window.AcademyCards?.renderContinueWatchingBanner) {
      const banner = window.AcademyCards.renderContinueWatchingBanner({
        course: bannerCourse,
        completedLessonIds: state.completedLessons[bannerCourse.id] || [],
        lastInteractedLessonId: state.lastInteractedLessonId,
        onResumeLesson: (c, lid) => openPlayerForCourse(c, lid),
        onOpenCourseDrawer: openDrawerForCourse,
      });
      if (banner) wrap.appendChild(banner);
    }

    // Compact Analytics
    wrap.appendChild(renderStudyAnalytics('compact'));

    // Featured Learning Paths
    if (state.learningPaths.length > 0) {
      const pathSec = el('section', 'acad-home-section');
      const head = el('div', 'acad-home-section__head');
      head.appendChild(el('h2', 'acad-home-section__title', 'Structured Learning Paths'));
      pathSec.appendChild(head);
      const grid = el('div', 'acad-home-paths');
      for (const path of state.learningPaths.slice(0, 4)) {
        const card = el('div', 'acad-home-path-card');
        card.appendChild(el('div', 'acad-home-path-card__meta', `${path.level || 'Intermediate'} · ${path.totalHours || 0}h · ${(path.courseIds || []).length} courses`));
        card.appendChild(el('h3', 'acad-home-path-card__title', path.title));
        card.appendChild(el('p', 'acad-home-path-card__desc', path.description || ''));
        const openBtn = el('button', 'acad-btn', 'Open Track →');
        openBtn.type = 'button';
        openBtn.addEventListener('click', () => {
          resetAllFilters();
          state.activeLearningPath = path;
          render();
        });
        card.appendChild(openBtn);
        grid.appendChild(card);
      }
      pathSec.appendChild(grid);
      wrap.appendChild(pathSec);
    }

    // Bookmarked or Recommended Courses
    const recCourses = state.bookmarkedIds.length > 0
      ? state.courses.filter((c) => state.bookmarkedIds.includes(c.id)).slice(0, 6)
      : state.courses.slice(0, 6);
    if (recCourses.length > 0) {
      const recSec = el('section', 'acad-home-section');
      const head = el('div', 'acad-home-section__head');
      head.appendChild(
        el(
          'h2',
          'acad-home-section__title',
          state.bookmarkedIds.length > 0 ? 'Bookmarked Courses' : 'Recommended Starting Courses'
        )
      );
      recSec.appendChild(head);
      const grid = el('div', 'acad-grid');
      for (const course of recCourses) {
        if (window.AcademyCards?.renderCourseCard) {
          grid.appendChild(
            window.AcademyCards.renderCourseCard(course, {
              viewMode: 'grid',
              isBookmarked: state.bookmarkedIds.includes(course.id),
              completedLessonIds: state.completedLessons[course.id] || [],
              onSelect: openDrawerForCourse,
              onPlay: (c) => openPlayerForCourse(c, 1),
              onToggleBookmark: handleToggleBookmark,
            })
          );
        }
      }
      recSec.appendChild(grid);
      wrap.appendChild(recSec);
    }

    return wrap;
  }

  function renderSettingsView() {
    const wrap = el('div', 'acad-settings');
    wrap.appendChild(el('h2', 'acad-settings__title', 'Corsoe Settings & Data Management'));
    wrap.appendChild(
      el('p', 'acad-settings__sub', 'Configure your learning environment, playback behavior, and full versioned backups.')
    );

    const savePref = async (patch) => {
      state.preferences = { ...state.preferences, ...patch };
      if (patch.viewMode) state.viewMode = patch.viewMode;
      if (typeof patch.pageSize === 'number') {
        state.pageSize = patch.pageSize;
        state.currentPage = 1;
      }
      if (typeof patch.weeklyGoal === 'number') state.weeklyGoal = patch.weeklyGoal;
      const a = api();
      if (a?.setPreferences) await a.setPreferences(patch);
      toast('Preferences saved');
    };

    const card1 = el('section', 'acad-settings-card');
    card1.appendChild(el('h3', 'acad-settings-card__title', 'Display & Catalogue'));

    const rowView = el('div', 'acad-settings-row');
    rowView.appendChild(el('span', null, 'Default Catalogue Layout'));
    const viewSel = el('select', 'acad-select');
    [['grid', 'Grid Cards'], ['list', 'Compact List']].forEach(([v, lbl]) => {
      const o = el('option', null, lbl);
      o.value = v;
      viewSel.appendChild(o);
    });
    viewSel.value = state.viewMode;
    viewSel.addEventListener('change', () => savePref({ viewMode: viewSel.value }));
    rowView.appendChild(viewSel);
    card1.appendChild(rowView);

    const rowPage = el('div', 'acad-settings-row');
    rowPage.appendChild(el('span', null, 'Courses per Page'));
    const pageSel = el('select', 'acad-select');
    [[24, '24 per page'], [48, '48 per page'], [0, 'Show All']].forEach(([v, lbl]) => {
      const o = el('option', null, lbl);
      o.value = String(v);
      pageSel.appendChild(o);
    });
    pageSel.value = String(state.pageSize);
    pageSel.addEventListener('change', () => savePref({ pageSize: Number(pageSel.value) }));
    rowPage.appendChild(pageSel);
    card1.appendChild(rowPage);

    const rowGoal = el('div', 'acad-settings-row');
    rowGoal.appendChild(el('span', null, 'Weekly Lesson Goal (1–30)'));
    const goalInp = el('input', 'acad-select');
    goalInp.type = 'number';
    goalInp.min = '1';
    goalInp.max = '30';
    goalInp.value = String(state.weeklyGoal);
    goalInp.style.width = '88px';
    goalInp.addEventListener('change', () => {
      const v = Math.max(1, Math.min(30, Number(goalInp.value) || 5));
      goalInp.value = String(v);
      savePref({ weeklyGoal: v });
    });
    rowGoal.appendChild(goalInp);
    card1.appendChild(rowGoal);
    wrap.appendChild(card1);

    const card2 = el('section', 'acad-settings-card');
    card2.appendChild(el('h3', 'acad-settings-card__title', 'Full Corsoe Backup & Migration'));
    card2.appendChild(
      el(
        'p',
        'acad-settings-card__desc',
        'Export or restore all courses (including custom courses), collections, bookmarks, learning paths, lesson progress, notes, links, and preferences as a versioned corsoe-backup-v1.json file.'
      )
    );
    const btnRow = el('div', 'acad-settings-actions');
    const expBtn = el('button', 'acad-btn acad-btn--primary', 'Export Full Backup (.json)');
    expBtn.type = 'button';
    expBtn.addEventListener('click', async () => {
      try {
        const a = api();
        if (!a?.exportFullBackup) return;
        const payload = await a.exportFullBackup();
        const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
        const url = URL.createObjectURL(blob);
        const link = document.createElement('a');
        link.href = url;
        link.download = `corsoe-backup-${new Date().toISOString().slice(0, 10)}.json`;
        link.click();
        URL.revokeObjectURL(url);
        toast('Exported full Corsoe backup');
      } catch (err) {
        toast(err.message || 'Backup export failed');
      }
    });
    btnRow.appendChild(expBtn);

    const fileInput = document.createElement('input');
    fileInput.type = 'file';
    fileInput.accept = '.json,application/json';
    fileInput.style.display = 'none';
    fileInput.addEventListener('change', async () => {
      const file = fileInput.files && fileInput.files[0];
      if (!file) return;
      try {
        const text = await file.text();
        const a = api();
        if (a?.importFullBackup) {
          const res = await a.importFullBackup(text, 'merge');
          await loadSnapshot();
          toast(`Restored backup (${res?.counts?.courses || 0} courses, ${res?.counts?.collections || 0} collections)`);
          render();
        }
      } catch (err) {
        toast(err.message || 'Backup restore failed');
      }
      fileInput.value = '';
    });
    const impBtn = el('button', 'acad-btn', 'Import Backup (Merge)');
    impBtn.type = 'button';
    impBtn.addEventListener('click', () => fileInput.click());
    btnRow.appendChild(impBtn);
    btnRow.appendChild(fileInput);

    const migBtn = el('button', 'acad-btn', 'Migrate Legacy Athenaeum Data');
    migBtn.type = 'button';
    migBtn.addEventListener('click', async () => {
      try {
        const legacy = {};
        for (let i = 0; i < localStorage.length; i++) {
          const k = localStorage.key(i);
          if (k && k.startsWith('athenaeum_')) legacy[k] = localStorage.getItem(k);
        }
        const a = api();
        if (a?.importLegacyLocalStorage) {
          const res = await a.importLegacyLocalStorage(legacy);
          await loadSnapshot();
          toast(`Migrated ${res?.migratedKeys?.length || 0} legacy key(s)`);
          render();
        }
      } catch (err) {
        toast(err.message || 'Legacy migration failed');
      }
    });
    btnRow.appendChild(migBtn);
    card2.appendChild(btnRow);
    wrap.appendChild(card2);

    return wrap;
  }

  function render() {
    if (!hostEl) return;
    hideChartTooltip();

    const activeFocus = document.activeElement === searchInputEl;
    const selStart = activeFocus ? searchInputEl.selectionStart : null;

    hostEl.innerHTML = '';
    const root = el('div', 'acad-root');
    const categories = buildCategories();
    const totalCompletedCount = Object.values(state.completedLessons).reduce(
      (sum, arr) => sum + (Array.isArray(arr) ? arr.length : 0),
      0
    );

    // 1. Sidebar
    if (window.AcademySidebar && window.AcademySidebar.render) {
      const sidebar = window.AcademySidebar.render(
        {
          collapsed: state.sidebarCollapsed,
          isHomeActive: state.isHomeActive,
          isSettingsActive: state.isSettingsActive,
          activeCategory: state.activeCategory,
          showOnlyBookmarked: state.showOnlyBookmarked,
          isRecentlyViewedActive: state.isRecentlyViewedActive,
          isAnalyticsActive: state.isAnalyticsActive,
          isLearningPathsActive: Boolean(state.activeLearningPath),
          activeCollectionId: state.activeCollectionId,
          activeRepoFilter: state.activeRepoFilter,
          bookmarkedCount: state.bookmarkedIds.length,
          recentlyViewedCount: state.recentlyViewedIds.length,
          totalCompletedCount,
          categories,
          collections: state.collections,
        },
        {
          onToggleCollapse: () => {
            state.sidebarCollapsed = !state.sidebarCollapsed;
            render();
          },
          onSelectHome: () => {
            resetAllFilters();
            state.isHomeActive = true;
            render();
          },
          onSelectSettings: () => {
            resetAllFilters();
            state.isSettingsActive = true;
            render();
          },
          onDropCourseToBookmarks: async (ids) => {
            const a = api();
            let added = 0;
            for (const id of ids) {
              if (!state.bookmarkedIds.includes(id) && a?.toggleBookmark) {
                await a.toggleBookmark(id);
                added++;
              }
            }
            if (added > 0) {
              await loadSnapshot();
              toast(`Bookmarked ${added} course(s)`);
              render();
            }
          },
          onDropCourseToCollection: async (colId, ids) => {
            const a = api();
            if (!a?.addCourseToCollection) return;
            for (const id of ids) {
              await a.addCourseToCollection(colId, id);
            }
            await loadSnapshot();
            toast(`Added ${ids.length} course(s) to collection`);
            render();
          },
          onExploreAll: () => {
            resetAllFilters();
            render();
          },
          onOpenLearningPaths: () => {
            if (window.AcademyModals && window.AcademyModals.openLearningPaths) {
              window.AcademyModals.openLearningPaths({
                paths: state.learningPaths,
                courses: state.courses,
                completedLessonsMap: state.completedLessons,
                onApplyPath: (path) => {
                  resetAllFilters();
                  state.activeLearningPath = path;
                  render();
                },
              });
            }
          },
          onSelectBookmarks: () => {
            resetAllFilters();
            state.showOnlyBookmarked = true;
            render();
          },
          onSelectRecentlyViewed: () => {
            resetAllFilters();
            state.isRecentlyViewedActive = true;
            render();
          },
          onSelectAnalytics: () => {
            resetAllFilters();
            state.isAnalyticsActive = true;
            render();
          },
          onSelectRepo: (repoId) => {
            resetAllFilters();
            state.activeRepoFilter = repoId;
            render();
          },
          onSelectCategory: (catId) => {
            resetAllFilters();
            state.activeCategory = catId;
            render();
          },
          onSelectCollection: (colId) => {
            resetAllFilters();
            state.activeCollectionId = colId;
            render();
          },
          onOpenCreateCollection: () => {
            if (window.AcademyModals && window.AcademyModals.openNewCollection) {
              window.AcademyModals.openNewCollection({
                onCreate: async () => {
                  await loadSnapshot();
                  render();
                },
                onOpenImportExport: () => {
                  if (window.AcademyModals.openExportImport) {
                    window.AcademyModals.openExportImport({
                      collections: state.collections,
                      onImport: async () => {
                        await loadSnapshot();
                        render();
                      },
                    });
                  }
                },
              });
            }
          },
          onOpenImportExport: () => {
            if (window.AcademyModals && window.AcademyModals.openExportImport) {
              window.AcademyModals.openExportImport({
                collections: state.collections,
                onImport: async () => {
                  await loadSnapshot();
                  render();
                },
              });
            }
          },
          onExportCollection: handleExportCollection,
          onDeleteCollection: handleDeleteCollection,
        }
      );
      root.appendChild(sidebar);
    }

    // 2. Main area
    const main = el('div', 'acad-main');
    main.appendChild(renderHeader(categories));

    const scroll = el('div', 'acad-scroll');
    const container = el('div', 'acad-container');

    if (state.isLoading) {
      const skel = el('div', 'acad-grid');
      for (let i = 0; i < 6; i++) {
        const card = el('div', 'acad-skeleton-card');
        skel.appendChild(card);
      }
      container.appendChild(skel);
    } else if (state.isHomeActive) {
      container.appendChild(renderHomeDashboard());
    } else if (state.isSettingsActive) {
      container.appendChild(renderSettingsView());
    } else if (state.isAnalyticsActive) {
      container.appendChild(renderStudyAnalytics('full'));
    } else {
      if (state.syncReport && state.syncReport.success === false) {
        const errBar = el('div', 'acad-sync-error');
        errBar.appendChild(el('span', null, state.syncReport.message || 'Repository sync encountered errors.'));
        const retryBtn = el('button', 'acad-btn', 'Retry Sync');
        retryBtn.type = 'button';
        retryBtn.addEventListener('click', handleSync);
        errBar.appendChild(retryBtn);
        container.appendChild(errBar);
      }
      // Active collection / learning path context banner
      if (state.activeLearningPath) {
        const ctx = el('div', 'acad-context-bar');
        const left = el('div');
        left.appendChild(el('h2', 'acad-context-bar__title', state.activeLearningPath.title));
        left.appendChild(el('p', 'acad-context-bar__sub', state.activeLearningPath.description || ''));
        ctx.appendChild(left);
        const clr = el('button', 'acad-btn', 'Exit Path');
        clr.type = 'button';
        clr.addEventListener('click', () => {
          state.activeLearningPath = null;
          render();
        });
        ctx.appendChild(clr);
        container.appendChild(ctx);
      } else if (state.activeCollectionId) {
        const col = state.collections.find((c) => c.id === state.activeCollectionId);
        if (col) {
          const ctx = el('div', 'acad-context-bar');
          const left = el('div');
          left.appendChild(el('h2', 'acad-context-bar__title', col.name));
          if (col.description) left.appendChild(el('p', 'acad-context-bar__sub', col.description));
          ctx.appendChild(left);
          const acts = el('div', 'acad-card__actions');
          const exp = el('button', 'acad-btn', 'Export JSON');
          exp.type = 'button';
          exp.addEventListener('click', () => handleExportCollection(col));
          acts.appendChild(exp);
          const del = el('button', 'acad-btn', 'Delete');
          del.type = 'button';
          del.style.color = 'var(--acad-danger)';
          del.addEventListener('click', () => handleDeleteCollection(col));
          acts.appendChild(del);
          ctx.appendChild(acts);
          container.appendChild(ctx);
        }
      }

      // Continue Watching Banner
      if (!state.bannerDismissed) {
        const bannerCourse =
          state.courses.find((c) => c.id === state.lastInteractedCourseId) ||
          state.courses.find((c) => (state.completedLessons[c.id] || []).length > 0);
        if (bannerCourse && window.AcademyCards && window.AcademyCards.renderContinueWatchingBanner) {
          const banner = window.AcademyCards.renderContinueWatchingBanner({
            course: bannerCourse,
            completedLessonIds: state.completedLessons[bannerCourse.id] || [],
            lastInteractedLessonId: state.lastInteractedLessonId,
            onResumeLesson: (c, lid) => openPlayerForCourse(c, lid),
            onOpenCourseDrawer: openDrawerForCourse,
            onDismiss: () => {
              state.bannerDismissed = true;
              render();
            },
          });
          if (banner) container.appendChild(banner);
        }
      }

      // Compact analytics strip when user has completions
      if (totalCompletedCount > 0 && state.activeCategory === 'all' && !state.showOnlyBookmarked && !state.isRecentlyViewedActive) {
        container.appendChild(renderStudyAnalytics('compact'));
      }

      const filtered = getFilteredCourses();
      container.appendChild(renderFilterBar(categories, filtered.length));

      catalogContainerEl = el('div');
      container.appendChild(catalogContainerEl);
      renderCatalogSection();
    }

    scroll.appendChild(container);
    main.appendChild(scroll);
    root.appendChild(main);
    hostEl.appendChild(root);

    if (activeFocus && searchInputEl) {
      searchInputEl.focus();
      if (typeof selStart === 'number') {
        searchInputEl.setSelectionRange(selStart, selStart);
      }
    }
  }

  function attachShortcuts() {
    if (keyHandler) window.removeEventListener('keydown', keyHandler);
    keyHandler = (e) => {
      if (!hostEl || !hostEl.isConnected) return;
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        if (searchInputEl) searchInputEl.focus();
        return;
      }
      if (e.key === '/' && searchInputEl && document.activeElement !== searchInputEl) {
        const active = document.activeElement;
        const tag = active && active.tagName;
        if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || (active && active.isContentEditable)) {
          return;
        }
        e.preventDefault();
        searchInputEl.focus();
      }
    };
    window.addEventListener('keydown', keyHandler);
  }

  async function mount(container, opts = {}) {
    hostEl = container;
    attachShortcuts();
    state.isLoading = true;
    render();
    try {
      await loadSnapshot();
    } catch (err) {
      toast(err.message || 'Failed to load Corsoe catalog');
    } finally {
      state.isLoading = false;
    }
    render();
    if (opts && opts.courseId) {
      await openCourse(opts.courseId, opts.lessonId);
    }
  }

  function unmount() {
    if (keyHandler) {
      window.removeEventListener('keydown', keyHandler);
      keyHandler = null;
    }
    hideChartTooltip();
    if (tooltipEl && tooltipEl.parentNode) {
      tooltipEl.parentNode.removeChild(tooltipEl);
      tooltipEl = null;
    }
    if (hostEl) {
      hostEl.innerHTML = '';
      hostEl = null;
    }
    searchInputEl = null;
    catalogContainerEl = null;
  }

  async function openCourse(courseId, lessonId) {
    if (!courseId) return;
    if (state.courses.length === 0) {
      await loadSnapshot();
    }
    const course = state.courses.find((c) => c.id === courseId);
    if (!course) return;
    if (lessonId) openPlayerForCourse(course, lessonId);
    else openDrawerForCourse(course);
  }

  async function refresh() {
    await loadSnapshot();
    render();
  }

  window.AcademyView = {
    mount,
    unmount,
    openCourse,
    refresh,
  };
})();
