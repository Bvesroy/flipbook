/* ============================================================================
   Personal Knowledge Intelligence dashboard.

   Reads one snapshot from the main process and paints it. The snapshot is the
   only source: no widget computes its own totals from `Store.state.books`,
   because the library slice on screen is not the whole library.

   Layout is the reader's: widgets can be reordered and widened, and the layout
   is stored in localStorage. Everything else is fixed on purpose.
   ========================================================================== */
(() => {
  const { $, toast, openModal } = window.FB;
  const Charts = () => window.IntelCharts;
  const api = () => window.flipbook.intelligence;

  const RANGE_OPTIONS = [
    { id: '7d', label: '7 days' },
    { id: '30d', label: '30 days' },
    { id: '90d', label: '90 days' },
    { id: '6m', label: '6 months' },
    { id: '1y', label: '12 months' },
    { id: 'all', label: 'All time' }
  ];

  const DEFAULT_LAYOUT = [
    { id: 'activity', span: 8 },
    { id: 'heatmap', span: 12 },
    { id: 'topics', span: 7 },
    { id: 'interests', span: 5 },
    { id: 'engagement', span: 6 },
    { id: 'timeline', span: 6 },
    { id: 'subjects', span: 12 },
    { id: 'insights', span: 6 },
    { id: 'recommendations', span: 6 },
    { id: 'quiz', span: 6 }
  ];

  const SPANS = [4, 5, 6, 7, 8, 12];

  const state = {
    loading: false,
    error: null,
    snapshot: null,
    range: localStorage.getItem('flipbook.analytics.range') || '90d',
    subject: localStorage.getItem('flipbook.analytics.subject') || '',
    compare: localStorage.getItem('flipbook.analytics.compare') !== 'off',
    topicView: localStorage.getItem('flipbook.analytics.topicView') || 'treemap',
    layout: loadLayout(),
    drill: null,
    requestId: 0,
    lastLoadedAt: 0
  };

  function loadLayout() {
    try {
      const raw = localStorage.getItem('flipbook.analytics.layout');
      if (!raw) return DEFAULT_LAYOUT.slice();
      const parsed = JSON.parse(raw);
      if (!Array.isArray(parsed)) return DEFAULT_LAYOUT.slice();
      const known = new Map(DEFAULT_LAYOUT.map((entry) => [entry.id, entry]));
      const out = [];
      for (const entry of parsed) {
        if (!entry || !known.has(entry.id)) continue;
        const span = SPANS.includes(Number(entry.span)) ? Number(entry.span) : known.get(entry.id).span;
        out.push({ id: entry.id, span });
      }
      for (const entry of DEFAULT_LAYOUT) {
        if (!out.some((candidate) => candidate.id === entry.id)) out.push({ id: entry.id, span: entry.span });
      }
      return out;
    } catch (_) {
      return DEFAULT_LAYOUT.slice();
    }
  }

  function saveLayout() {
    try {
      localStorage.setItem('flipbook.analytics.layout', JSON.stringify(state.layout));
    } catch (_) {
      /* a full storage quota must not break the dashboard */
    }
  }

  // -------------------------------- data ----------------------------------

  async function load({ force = false } = {}) {
    if (state.loading) return state.snapshot;
    const requestId = ++state.requestId;
    state.loading = true;
    state.error = null;
    if (!state.snapshot) paint();
    try {
      const snapshot = await api().snapshot({
        range: state.range,
        subject: state.subject || null,
        refresh: Boolean(force)
      });
      if (requestId !== state.requestId) return state.snapshot;
      state.snapshot = snapshot;
      state.lastLoadedAt = Date.now();
      return snapshot;
    } catch (err) {
      if (requestId === state.requestId) state.error = err && err.message ? err.message : 'Analytics could not be loaded.';
      return null;
    } finally {
      if (requestId === state.requestId) {
        state.loading = false;
        paint();
      }
    }
  }

  function refresh(options = {}) {
    return load({ force: true, ...options });
  }

  // ------------------------------- helpers --------------------------------

  function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text != null) node.textContent = String(text);
    return node;
  }

  function button(label, { icon = null, onClick = null, quiet = false, primary = false, title = null } = {}) {
    const node = el('button', `btn btn--sm${primary ? ' btn--primary' : quiet ? ' btn--quiet' : ''}`);
    node.type = 'button';
    if (title) node.title = title;
    if (icon && window.Icons) node.appendChild(window.Icons.icon(icon, { size: 13 }));
    if (label) node.appendChild(el('span', null, label));
    if (onClick) node.addEventListener('click', onClick);
    return node;
  }

  function fmtHours(hours) {
    const value = Number(hours) || 0;
    if (value <= 0) return '0 h';
    if (value < 1) return `${Math.round(value * 60)} min`;
    if (value < 100) return `${value.toFixed(1)} h`;
    return `${Math.round(value)} h`;
  }

  function fmtMinutes(value) {
    return Charts().formatMinutes(value);
  }

  function fmtDate(value) {
    if (!value) return '';
    const date = new Date(String(value).length <= 10 ? `${value}T12:00:00` : value);
    if (Number.isNaN(date.getTime())) return String(value);
    return date.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: date.getFullYear() === new Date().getFullYear() ? undefined : 'numeric' });
  }

  function fmtPercent(value) {
    return `${Number(value || 0).toFixed(Number(value) % 1 === 0 ? 0 : 1)}%`;
  }

  function plural(n, one, many = null) {
    return `${n} ${n === 1 ? one : many || `${one}s`}`;
  }

  function trendBadge(trend) {
    const node = el('span', `intel-trend intel-trend--${trend}`);
    node.textContent = trend === 'emerging' ? 'Rising'
      : trend === 'declining' ? 'Falling'
        : trend === 'new' ? 'New'
          : 'Steady';
    return node;
  }

  function badge(text, tone = 'neutral') {
    return el('span', `intel-badge intel-badge--${tone}`, text);
  }

  /** Downsample a daily series for the line chart without losing the total shape. */
  function sampleSeries(daily, max = 120) {
    if (!daily.length) return [];
    if (daily.length <= max) {
      return daily.map((day) => ({
        label: day.day.slice(5),
        value: day.minutes,
        pages: day.pages,
        day: day.day,
        onPoint: () => openDay(day.day)
      }));
    }
    const bucketSize = Math.ceil(daily.length / max);
    const out = [];
    for (let i = 0; i < daily.length; i += bucketSize) {
      const slice = daily.slice(i, i + bucketSize);
      const minutes = slice.reduce((n, day) => n + day.minutes, 0);
      const pages = slice.reduce((n, day) => n + day.pages, 0);
      const documents = Math.max(...slice.map((day) => day.documents || 0));
      out.push({
        label: slice[0].day.slice(5),
        value: Math.round(minutes * 10) / 10,
        pages,
        documents,
        day: slice[0].day,
        onPoint: () => openDay(slice[0].day)
      });
    }
    return out;
  }

  function sampleCompare(compare, length) {
    if (!Array.isArray(compare) || !compare.length) return [];
    if (compare.length <= length) {
      const out = compare.map((entry) => entry.minutes);
      while (out.length < length) out.push(0);
      return out;
    }
    const bucketSize = Math.ceil(compare.length / length);
    const out = [];
    for (let i = 0; i < compare.length; i += bucketSize) {
      out.push(Math.round(compare.slice(i, i + bucketSize).reduce((n, entry) => n + entry.minutes, 0) * 10) / 10);
    }
    return out;
  }

  function modelById(snap) {
    return new Map((snap.interests.bookWeights || []).map((entry) => [entry.bookId, entry]));
  }

  function findTopic(snap, id) {
    for (const discipline of snap.topics.disciplines) {
      if (discipline.id === id) return { topic: discipline, parent: null };
      for (const subtopic of discipline.subtopics || []) {
        if (subtopic.id === id) return { topic: subtopic, parent: discipline };
      }
    }
    return null;
  }

  function documentsForTopic(snap, topic) {
    const models = modelById(snap);
    return (topic.bookIds || [])
      .map((id) => models.get(id) || { bookId: id, title: 'Untitled', minutes: 0 })
      .sort((a, b) => (b.minutes || 0) - (a.minutes || 0));
  }

  // ------------------------------- actions --------------------------------

  function openBook(bookId) {
    if (bookId == null) return;
    closeDrill();
    if (window.Reader && window.Reader.openBook) window.Reader.openBook(bookId);
  }

  function librarySearch(query) {
    closeDrill();
    window.Store.navigate('all');
    const input = $('searchInput');
    if (input) {
      input.value = query;
      input.dispatchEvent(new Event('input'));
    }
  }

  function libraryFilter(filter) {
    closeDrill();
    const target = filter === 'inprogress' ? document.querySelector('[data-view="reading"]') : document.querySelector('[data-view="all"]');
    if (target) target.click();
  }

  function runAction(action) {
    if (!action || !action.type) return;
    if (action.type === 'book') return openBook(action.payload && action.payload.bookId);
    if (action.type === 'library') {
      const payload = action.payload || {};
      if (payload.query) return librarySearch(payload.query);
      if (payload.filter) return libraryFilter(payload.filter);
      return libraryFilter('all');
    }
    if (action.type === 'topic') return openTopic(action.payload && action.payload.topicId);
    if (action.type === 'external') {
      const url = action.payload && action.payload.url;
      if (url) window.open(url, '_blank', 'noopener');
    }
  }

  // ------------------------------ drilldown -------------------------------

  function openTopic(topicId) {
    if (!topicId || !state.snapshot) return;
    const found = findTopic(state.snapshot, topicId);
    if (!found) return;
    state.drill = { type: 'topic', topic: found.topic, parent: found.parent };
    paint();
  }

  async function openDay(day) {
    if (!day) return;
    state.drill = { type: 'day', day, loading: true, detail: null };
    paint();
    try {
      const detail = await api().day(day);
      if (state.drill && state.drill.type === 'day' && state.drill.day === day) {
        state.drill = { type: 'day', day, loading: false, detail };
        paint();
      }
    } catch (err) {
      if (state.drill && state.drill.type === 'day') {
        state.drill = { type: 'day', day, loading: false, detail: null, error: err.message };
        paint();
      }
    }
  }

  function closeDrill() {
    if (!state.drill) return;
    state.drill = null;
    paint();
  }

  // -------------------------------- layout --------------------------------

  function moveWidget(id, delta) {
    const index = state.layout.findIndex((entry) => entry.id === id);
    if (index < 0) return;
    const target = index + delta;
    if (target < 0 || target >= state.layout.length) return;
    const copy = state.layout.slice();
    const [entry] = copy.splice(index, 1);
    copy.splice(target, 0, entry);
    state.layout = copy;
    saveLayout();
    paint();
  }

  function resizeWidget(id) {
    const entry = state.layout.find((candidate) => candidate.id === id);
    if (!entry) return;
    const current = SPANS.indexOf(entry.span);
    entry.span = SPANS[(current + 1) % SPANS.length];
    saveLayout();
    paint();
  }

  let dragId = null;

  function onDragStart(event, id) {
    dragId = id;
    event.dataTransfer.effectAllowed = 'move';
    try {
      event.dataTransfer.setData('text/plain', id);
    } catch (_) {}
    const card = document.querySelector(`.intel-card[data-widget="${id}"]`);
    if (card) card.classList.add('is-dragging');
  }

  function onDragEnd() {
    dragId = null;
    document.querySelectorAll('.intel-card.is-dragging').forEach((node) => node.classList.remove('is-dragging'));
    document.querySelectorAll('.intel-card.is-drop-target').forEach((node) => node.classList.remove('is-drop-target'));
  }

  function onDragOver(event, id) {
    if (!dragId || dragId === id) return;
    event.preventDefault();
    const card = event.currentTarget;
    document.querySelectorAll('.intel-card.is-drop-target').forEach((node) => {
      if (node !== card) node.classList.remove('is-drop-target');
    });
    card.classList.add('is-drop-target');
  }

  function onDrop(event, id) {
    event.preventDefault();
    if (!dragId || dragId === id) return;
    const from = state.layout.findIndex((entry) => entry.id === dragId);
    const to = state.layout.findIndex((entry) => entry.id === id);
    if (from < 0 || to < 0) return;
    const copy = state.layout.slice();
    const [entry] = copy.splice(from, 1);
    copy.splice(to, 0, entry);
    state.layout = copy;
    saveLayout();
    onDragEnd();
    paint();
  }

  // -------------------------------- header --------------------------------

  function renderHeader(snap) {
    const header = el('header', 'intel-header');

    const heading = el('div', 'intel-header__heading');
    heading.appendChild(el('p', 'intel-eyebrow', 'Knowledge intelligence'));
    heading.appendChild(el('p', 'intel-lede', 'Every number is traceable to a document, a session or a mark.'));
    header.appendChild(heading);

    const controls = el('div', 'intel-controls');

    const rangeGroup = el('div', 'segmented intel-range');
    rangeGroup.setAttribute('role', 'group');
    rangeGroup.setAttribute('aria-label', 'Time range');
    for (const option of RANGE_OPTIONS) {
      const btn = el('button', `segmented__btn${state.range === option.id ? ' is-active' : ''}`, option.label);
      btn.type = 'button';
      btn.setAttribute('aria-pressed', String(state.range === option.id));
      btn.addEventListener('click', () => {
        if (state.range === option.id) return;
        state.range = option.id;
        localStorage.setItem('flipbook.analytics.range', option.id);
        state.snapshot = null;
        load();
      });
      rangeGroup.appendChild(btn);
    }
    controls.appendChild(rangeGroup);

    const subjectWrap = el('label', 'intel-select');
    subjectWrap.appendChild(el('span', 'intel-select__label', 'Subject'));
    const select = document.createElement('select');
    select.className = 'intel-select__input';
    const all = document.createElement('option');
    all.value = '';
    all.textContent = `All subjects (${snap.sources.documentsAnalyzed})`;
    select.appendChild(all);
    for (const subject of snap.subjectOptions.slice(0, 80)) {
      const option = document.createElement('option');
      option.value = subject.label;
      option.textContent = `${subject.label} · ${subject.documentCount}`;
      if (state.subject === subject.label) option.selected = true;
      select.appendChild(option);
    }
    select.addEventListener('change', () => {
      state.subject = select.value;
      localStorage.setItem('flipbook.analytics.subject', state.subject);
      state.snapshot = null;
      load();
    });
    subjectWrap.appendChild(select);
    controls.appendChild(subjectWrap);

    if (snap.range.hasComparison) {
      const compare = el('label', 'intel-toggle');
      const input = document.createElement('input');
      input.type = 'checkbox';
      input.checked = state.compare;
      input.addEventListener('change', () => {
        state.compare = input.checked;
        localStorage.setItem('flipbook.analytics.compare', state.compare ? 'on' : 'off');
        paint();
      });
      compare.appendChild(input);
      compare.appendChild(el('span', null, 'Compare'));
      controls.appendChild(compare);
    }

    const refreshBtn = button('', {
      icon: 'refresh',
      quiet: true,
      title: 'Refresh analytics',
      onClick: () => refresh()
    });
    refreshBtn.classList.add('iconbtn', 'iconbtn--sm');
    refreshBtn.disabled = state.loading;
    refreshBtn.setAttribute('aria-label', 'Refresh analytics');
    controls.appendChild(refreshBtn);

    const exportBtn = button('Export', {
      icon: 'download',
      quiet: true,
      onClick: (event) => showExportMenu(event.currentTarget)
    });
    controls.appendChild(exportBtn);

    const methodBtn = button('', {
      icon: 'info',
      quiet: true,
      title: 'How these numbers are produced',
      onClick: showMethodology
    });
    methodBtn.classList.add('iconbtn', 'iconbtn--sm');
    methodBtn.setAttribute('aria-label', 'How these numbers are produced');
    controls.appendChild(methodBtn);

    header.appendChild(controls);
    return header;
  }

  function showExportMenu(anchor) {
    document.querySelectorAll('.intel-menu').forEach((node) => node.remove());
    const rect = anchor.getBoundingClientRect();
    const menu = el('div', 'intel-menu');
    menu.style.position = 'fixed';
    menu.style.top = `${Math.round(rect.bottom + 6)}px`;
    menu.style.left = `${Math.max(12, Math.round(rect.right - 210))}px`;
    const options = [
      { format: 'markdown', label: 'Markdown report', hint: 'Overview, insights, evidence' },
      { format: 'csv', label: 'Reading CSV', hint: 'One row per day' },
      { format: 'json', label: 'Full JSON', hint: 'Everything the dashboard used' }
    ];
    for (const option of options) {
      const item = el('button', 'intel-menu__item');
      item.type = 'button';
      item.appendChild(el('span', 'intel-menu__label', option.label));
      item.appendChild(el('span', 'intel-menu__hint', option.hint));
      item.addEventListener('click', async () => {
        menu.remove();
        try {
          const result = await api().export({
            format: option.format,
            range: state.range,
            subject: state.subject || null
          });
          if (result && result.ok) toast(`Saved to ${result.path}`, { kind: 'success' });
        } catch (err) {
          toast(err.message || 'The export could not be written.', { kind: 'error' });
        }
      });
      menu.appendChild(item);
    }
    document.body.appendChild(menu);
    const close = (event) => {
      if (!menu.contains(event.target)) {
        menu.remove();
        document.removeEventListener('mousedown', close, true);
      }
    };
    setTimeout(() => document.addEventListener('mousedown', close, true), 0);
  }

  function showMethodology() {
    const snap = state.snapshot;
    if (!snap) return;
    const body = [
      `Reading time: ${snap.methods.readingNote}.`,
      '',
      `Interest weighting: ${Object.entries(snap.methods.interestSignals).map(([key, label]) => `${label} (${Math.round((snap.methods.interestWeights[key] || 0) * 100)}%)`).join(', ')}.`,
      '',
      `Insights: ${snap.methods.insightRules}`,
      '',
      `Engagement: ${snap.engagement.disclaimer}`,
      '',
      `Quiz: ${snap.methods.quizGrounding}`,
      '',
      `Scope: ${snap.sources.documentsAnalyzed} documents analysed, ${snap.sources.pagesIndexed} pages indexed for quiz generation.`
    ].join('\n');
    const sheet = el('div', 'intel-sheet-scrim');
    const panel = el('div', 'intel-sheet');
    panel.setAttribute('role', 'dialog');
    panel.setAttribute('aria-modal', 'true');
    panel.setAttribute('aria-label', 'Methodology');
    const head = el('div', 'intel-sheet__head');
    head.appendChild(el('h2', 'intel-sheet__title', 'How these numbers are produced'));
    const close = button('', { icon: 'xmark', quiet: true, onClick: () => sheet.remove() });
    close.classList.add('iconbtn', 'iconbtn--sm');
    close.setAttribute('aria-label', 'Close');
    head.appendChild(close);
    const content = el('div', 'intel-sheet__body');
    content.appendChild(el('pre', 'intel-method', body));
    panel.append(head, content);
    sheet.appendChild(panel);
    sheet.addEventListener('click', (event) => {
      if (event.target === sheet) sheet.remove();
    });
    document.body.appendChild(sheet);
    requestAnimationFrame(() => close.focus());
  }

  // -------------------------------- stats ---------------------------------

  function renderStats(snap) {
    const grid = el('div', 'intel-stats');
    const overview = snap.overview;
    const daily = snap.timeline.daily;
    const compareSeries = sampleCompare(snap.timeline.comparison.previous, Math.min(28, daily.length));
    const spark = daily.slice(-28).map((day) => day.minutes);

    const cards = [
      {
        id: 'documents',
        label: 'Documents',
        value: String(overview.documents),
        note: overview.papers ? `${overview.papers} ${overview.papers === 1 ? 'paper' : 'papers'} in the library` : 'In your library'
      },
      {
        id: 'papers',
        label: 'Papers read',
        value: String(overview.papersRead),
        note: overview.papers ? `of ${overview.papers} papers` : 'No papers detected'
      },
      {
        id: 'progress',
        label: 'In progress',
        value: String(overview.inProgress),
        note: `${overview.completed} completed`
      },
      {
        id: 'hours',
        label: 'Active reading',
        value: fmtHours(overview.readingHours),
        note: snap.totals.prior.deltaMinutes
          ? `${snap.totals.prior.deltaMinutes > 0 ? '+' : ''}${fmtMinutes(snap.totals.prior.deltaMinutes)} vs previous`
          : snap.totals.readingSource.measured ? 'Measured sessions' : 'Estimated from page saves',
        spark: true,
        tone: snap.totals.readingSource.measured ? 'measured' : 'estimated'
      },
      {
        id: 'pages',
        label: 'Pages read',
        value: String(overview.pagesRead),
        note: 'Distinct pages in this period'
      },
      {
        id: 'consistency',
        label: 'Consistency',
        value: fmtPercent(overview.consistency),
        note: `${overview.sessions} ${overview.sessions === 1 ? 'session' : 'sessions'}`
      },
      {
        id: 'streak',
        label: 'Current streak',
        value: `${overview.currentStreak} ${overview.currentStreak === 1 ? 'day' : 'days'}`,
        note: `Best ${overview.longestStreak} ${overview.longestStreak === 1 ? 'day' : 'days'}`
      },
      {
        id: 'top',
        label: 'Most active subject',
        value: overview.mostActiveSubjects.length ? overview.mostActiveSubjects[0].label : '—',
        valueClass: 'is-text',
        note: overview.mostActiveSubjects.length ? fmtMinutes(overview.mostActiveSubjects[0].minutes) : 'No reading time yet',
        action: overview.mostActiveSubjects.length
          ? () => openTopic(overview.mostActiveSubjects[0].id)
          : null
      }
    ];

    for (const card of cards) {
      const node = el(card.action ? 'button' : 'div', 'intel-stat');
      if (card.action) {
        node.type = 'button';
        node.addEventListener('click', card.action);
      }
      const top = el('div', 'intel-stat__top');
      top.appendChild(el('span', 'intel-stat__label', card.label));
      if (card.tone) top.appendChild(badge(card.tone === 'measured' ? 'measured' : 'estimated', card.tone === 'measured' ? 'good' : 'muted'));
      node.appendChild(top);
      node.appendChild(el('span', `intel-stat__value${card.valueClass ? ` ${card.valueClass}` : ''}`, card.value));
      node.appendChild(el('span', 'intel-stat__note', card.note));
      if (card.spark) {
        const sparkWrap = el('div', 'intel-stat__spark');
        sparkWrap.appendChild(Charts().sparkline(spark, { compare: compareSeries }));
        node.appendChild(sparkWrap);
      }
      grid.appendChild(node);
    }
    return grid;
  }

  // ------------------------------- widgets --------------------------------

  const WIDGETS = {
    activity: {
      title: 'Reading activity',
      hint: 'Active minutes per day; compare draws the preceding period over the same axis.',
      render(snap) {
        const wrap = el('div', 'intel-widget');
        const daily = snap.timeline.daily;
        const points = sampleSeries(daily, 120);
        const compare = state.compare && snap.range.hasComparison
          ? sampleCompare(snap.timeline.comparison.previous, points.length)
          : null;
        wrap.appendChild(Charts().activityChart({
          points,
          compare,
          compareLabel: 'Previous period'
        }));
        const footnote = el('p', 'intel-footnote');
        footnote.appendChild(el('span', null, snap.methods.readingNote));
        wrap.appendChild(footnote);
        return wrap;
      }
    },

    heatmap: {
      title: 'Contribution heatmap',
      hint: 'Twelve months of activity. Click a day to see what you read.',
      render(snap) {
        const wrap = el('div', 'intel-widget');
        wrap.appendChild(Charts().heatmap(snap.timeline.heatmap, { onSelectDay: (day) => openDay(day.day) }));
        const summary = el('div', 'intel-heat-summary');
        const active = snap.timeline.heatmap.days.filter((day) => day.minutes > 0).length;
        summary.appendChild(el('span', null, `${active} active days in the last 12 months`));
        summary.appendChild(el('span', null, `Peak ${fmtMinutes(snap.timeline.heatmap.maxMinutes)}`));
        wrap.appendChild(summary);
        return wrap;
      }
    },

    topics: {
      title: 'Topic distribution',
      hint: 'Area is weighted interest, not document count.',
      actions() {
        const group = el('div', 'segmented intel-mini');
        for (const [id, label] of [['treemap', 'Treemap'], ['sunburst', 'Sunburst']]) {
          const btn = el('button', `segmented__btn${state.topicView === id ? ' is-active' : ''}`, label);
          btn.type = 'button';
          btn.addEventListener('click', () => {
            state.topicView = id;
            localStorage.setItem('flipbook.analytics.topicView', id);
            paint();
          });
          group.appendChild(btn);
        }
        return group;
      },
      render(snap) {
        const wrap = el('div', 'intel-widget');
        const nodes = snap.topics.disciplines.map((discipline, index) => ({
          ...discipline,
          value: discipline.score,
          display: fmtMinutes(discipline.minutes),
          colorIndex: index
        }));
        if (state.topicView === 'sunburst') {
          wrap.appendChild(Charts().sunburst(nodes, { onSelect: (node) => openTopic(node.id) }));
        } else {
          wrap.appendChild(Charts().treemap(nodes, {
            height: 264,
            onSelect: (node) => openTopic(node.id)
          }));
        }
        const hint = el('p', 'intel-footnote', 'Click a subject to see its documents and how it was weighted.');
        wrap.appendChild(hint);
        return wrap;
      }
    },

    interests: {
      title: 'Interests',
      hint: 'Sustained reading, revisits and annotations outrank a single open.',
      render(snap) {
        const wrap = el('div', 'intel-widget');
        const interests = snap.interests;
        if (!interests.disciplines.length) {
          wrap.appendChild(Charts().emptyState('No subjects identified yet. Add metadata or read a document.'));
          return wrap;
        }
        const primary = el('div', 'intel-block');
        primary.appendChild(el('h3', 'intel-block__title', 'Primary'));
        primary.appendChild(Charts().barList(
          interests.primary.map((discipline, index) => ({
            label: discipline.label,
            value: discipline.minutes,
            display: fmtMinutes(discipline.minutes),
            colorIndex: index,
            topicId: discipline.id,
            tipRows: [
              { label: 'Documents', value: String(discipline.documentCount) },
              { label: 'Sessions', value: String(discipline.sessions) },
              { label: 'Confidence', value: `${Math.round(discipline.confidence * 100)}%` }
            ],
            note: discipline.trend === 'new'
              ? plural(discipline.documentCount, 'document')
              : `${plural(discipline.documentCount, 'document')} · ${discipline.trend === 'emerging' ? 'rising' : discipline.trend === 'declining' ? 'falling' : 'steady'}`
          })),
          { onSelect: (item) => openTopic(item.topicId) }
        ));
        wrap.appendChild(primary);

        if (interests.secondary.length) {
          const secondary = el('div', 'intel-block');
          secondary.appendChild(el('h3', 'intel-block__title', 'Secondary'));
          const chips = el('div', 'intel-chips');
          for (const discipline of interests.secondary) {
            const chip = el('button', 'intel-chip');
            chip.type = 'button';
            chip.appendChild(el('span', null, discipline.label));
            chip.appendChild(el('span', 'intel-chip__value', fmtMinutes(discipline.minutes)));
            chip.addEventListener('click', () => openTopic(discipline.id));
            chips.appendChild(chip);
          }
          secondary.appendChild(chips);
          wrap.appendChild(secondary);
        }

        // Trend needs a preceding window. With none, every subject would be
        // "new", which is noise rather than information; say it once instead.
        const hasBaseline = interests.disciplines.some((discipline) => discipline.trend !== 'new');
        if (!hasBaseline) {
          const note = el('p', 'intel-block__note');
          note.textContent = 'This is the first window with reading activity, so there is no earlier period to compare. Trends appear once a second window exists.';
          wrap.appendChild(note);
          return wrap;
        }
        const trendBlock = el('div', 'intel-block intel-split');
        const emerging = el('div', 'intel-trendlist');
        emerging.appendChild(el('h3', 'intel-block__title', 'Emerging'));
        if (interests.emerging.length) {
          for (const discipline of interests.emerging.slice(0, 4)) {
            const row = el('button', 'intel-trendrow');
            row.type = 'button';
            row.appendChild(el('span', 'intel-trendrow__label', discipline.label));
            row.appendChild(trendBadge('emerging'));
            row.appendChild(el('span', 'intel-trendrow__value', fmtMinutes(discipline.minutesRecent)));
            row.addEventListener('click', () => openTopic(discipline.id));
            emerging.appendChild(row);
          }
        } else {
          emerging.appendChild(el('p', 'intel-muted', 'No subject is rising sharply in this window.'));
        }
        const declining = el('div', 'intel-trendlist');
        declining.appendChild(el('h3', 'intel-block__title', 'Falling'));
        if (interests.declining.length) {
          for (const discipline of interests.declining.slice(0, 4)) {
            const row = el('button', 'intel-trendrow');
            row.type = 'button';
            row.appendChild(el('span', 'intel-trendrow__label', discipline.label));
            row.appendChild(trendBadge('declining'));
            row.appendChild(el('span', 'intel-trendrow__value', fmtMinutes(discipline.minutesPrior)));
            row.addEventListener('click', () => openTopic(discipline.id));
            declining.appendChild(row);
          }
        } else {
          declining.appendChild(el('p', 'intel-muted', 'No subject fell sharply in this window.'));
        }
        trendBlock.append(emerging, declining);
        wrap.appendChild(trendBlock);
        return wrap;
      }
    },

    engagement: {
      title: 'Reading quality and engagement',
      hint: 'Behavioural proxies, each with its numerator and denominator.',
      render(snap) {
        const wrap = el('div', 'intel-widget');
        const metrics = snap.engagement.metrics;
        const list = el('div', 'intel-metrics');
        for (const metric of metrics) {
          const row = el('div', 'intel-metric');
          const head = el('div', 'intel-metric__head');
          head.appendChild(el('span', 'intel-metric__label', metric.label));
          head.appendChild(el('span', 'intel-metric__value', `${metric.value}${metric.unit}`));
          row.appendChild(head);
          const track = el('div', 'intel-metric__track');
          const fill = el('div', 'intel-metric__fill');
          const ratio = metric.unit === '%'
            ? metric.value / 100
            : Math.min(1, (metric.value || 0) / 5);
          fill.style.width = `${Math.max(1.5, ratio * 100)}%`;
          track.appendChild(fill);
          row.appendChild(track);
          row.appendChild(el('span', 'intel-metric__definition', metric.definition));
          Charts().attachTip(row, metric.label, [
            { label: 'Definition', value: metric.definition },
            { label: 'Numerator', value: String(metric.numerator) },
            { label: 'Denominator', value: String(metric.denominator) }
          ]);
          list.appendChild(row);
        }
        wrap.appendChild(list);
        wrap.appendChild(el('p', 'intel-footnote', snap.engagement.disclaimer));
        return wrap;
      }
    },

    timeline: {
      title: 'Learning timeline',
      hint: 'Monthly reading, subjects that arrived, and dated milestones.',
      render(snap) {
        const wrap = el('div', 'intel-widget');
        wrap.appendChild(Charts().columnChart(snap.timeline.month.slice(-18)));
        const columns = el('div', 'intel-columns');
        const newTopics = el('div', 'intel-miniblock');
        newTopics.appendChild(el('h3', 'intel-block__title', 'New subjects'));
        if (snap.timeline.newTopics.length) {
          for (const topic of snap.timeline.newTopics.slice(0, 6)) {
            const row = el('button', 'intel-minirow');
            row.type = 'button';
            row.appendChild(el('span', 'intel-minirow__label', topic.label));
            row.appendChild(el('span', 'intel-minirow__meta', fmtDate(topic.date)));
            row.addEventListener('click', () => openTopic(topic.id));
            newTopics.appendChild(row);
          }
        } else {
          newTopics.appendChild(el('p', 'intel-muted', 'No new subjects entered the library in this window.'));
        }
        const milestones = el('div', 'intel-miniblock');
        milestones.appendChild(el('h3', 'intel-block__title', 'Milestones'));
        if (snap.timeline.milestones.length) {
          for (const milestone of snap.timeline.milestones.slice(0, 6)) {
            const row = el('div', 'intel-milestone');
            row.appendChild(el('span', 'intel-milestone__dot'));
            const body = el('div', 'intel-milestone__body');
            body.appendChild(el('span', 'intel-milestone__label', milestone.label));
            body.appendChild(el('span', 'intel-milestone__meta', `${fmtDate(milestone.date)}${milestone.evidence ? ` · ${milestone.evidence}` : ''}`));
            row.appendChild(body);
            milestones.appendChild(row);
          }
        } else {
          milestones.appendChild(el('p', 'intel-muted', 'Milestones appear as you read and finish documents.'));
        }
        columns.append(newTopics, milestones);
        wrap.appendChild(columns);
        return wrap;
      }
    },

    subjects: {
      title: 'Subjects over time',
      hint: 'Minutes per period for your leading subjects.',
      render(snap) {
        const wrap = el('div', 'intel-widget');
        wrap.appendChild(Charts().stackedChart(snap.timeline.subjects));
        return wrap;
      }
    },

    insights: {
      title: 'Insights',
      hint: 'Observed means counted. Hypothesis means inferred, with its basis stated.',
      render(snap) {
        const wrap = el('div', 'intel-widget');
        if (!snap.insights.length) {
          wrap.appendChild(Charts().emptyState('Not enough activity yet for an evidenced insight. Read a document for a few sessions and come back.'));
          return wrap;
        }
        const list = el('div', 'intel-insights');
        for (const insight of snap.insights) {
          const card = el('article', `intel-insight intel-insight--${insight.kind}`);
          const head = el('div', 'intel-insight__head');
          head.appendChild(badge(insight.kind === 'observation' ? 'Observed' : 'Hypothesis', insight.kind === 'observation' ? 'good' : 'speculative'));
          head.appendChild(el('span', 'intel-insight__confidence', `${Math.round(insight.confidence * 100)}% confidence`));
          card.appendChild(head);
          card.appendChild(el('h3', 'intel-insight__title', insight.title));
          card.appendChild(el('p', 'intel-insight__body', insight.body));
          if (insight.basis) card.appendChild(el('p', 'intel-insight__basis', `Basis: ${insight.basis}`));
          const details = el('details', 'intel-evidence');
          const summary = el('summary', 'intel-evidence__summary');
          summary.textContent = `Evidence (${insight.evidence.length})`;
          details.appendChild(summary);
          for (const item of insight.evidence) {
            const row = el('div', 'intel-evidence__row');
            row.appendChild(el('span', 'intel-evidence__label', item.label));
            row.appendChild(el('span', 'intel-evidence__detail', item.detail));
            if (item.bookIds && item.bookIds.length) {
              const open = button('Open', { quiet: true, onClick: () => openBook(item.bookIds[0]) });
              open.classList.add('intel-evidence__action');
              row.appendChild(open);
            }
            details.appendChild(row);
          }
          card.appendChild(details);
          if (insight.actions && insight.actions.length) {
            const actions = el('div', 'intel-insight__actions');
            for (const action of insight.actions) {
              actions.appendChild(button(action.label, { quiet: true, onClick: () => runAction(action) }));
            }
            card.appendChild(actions);
          }
          list.appendChild(card);
        }
        wrap.appendChild(list);
        return wrap;
      }
    },

    recommendations: {
      title: 'Research recommendations',
      hint: 'Every recommendation names the source of its claim.',
      render(snap) {
        const wrap = el('div', 'intel-widget');
        if (!snap.recommendations.length) {
          wrap.appendChild(Charts().emptyState('No recommendation can be evidenced from your library yet. Metadata topics and captured references are what make one possible.'));
          return wrap;
        }
        const list = el('div', 'intel-recs');
        for (const rec of snap.recommendations) {
          const card = el('article', 'intel-rec');
          const head = el('div', 'intel-rec__head');
          head.appendChild(el('span', 'intel-rec__kind', rec.kind.replace(/-/g, ' ')));
          head.appendChild(el('span', 'intel-rec__source', rec.source.replace(/-/g, ' ')));
          card.appendChild(head);
          card.appendChild(el('h3', 'intel-rec__title', rec.title));
          card.appendChild(el('p', 'intel-rec__why', rec.why));
          const foot = el('div', 'intel-rec__foot');
          foot.appendChild(button(rec.action.label, { quiet: false, onClick: () => runAction(rec.action) }));
          if (rec.evidence && rec.evidence.length) {
            const details = el('details', 'intel-evidence');
            details.appendChild(el('summary', 'intel-evidence__summary', `Why this (${rec.evidence.length})`));
            for (const item of rec.evidence) {
              const row = el('div', 'intel-evidence__row');
              row.appendChild(el('span', 'intel-evidence__label', item.label));
              row.appendChild(el('span', 'intel-evidence__detail', item.detail));
              details.appendChild(row);
            }
            foot.appendChild(details);
          }
          card.appendChild(foot);
          list.appendChild(card);
        }
        wrap.appendChild(list);
        return wrap;
      }
    },

    quiz: {
      title: 'Check your knowledge',
      hint: 'Questions come from your documents; each one carries its page.',
      render(snap) {
        const wrap = el('div', 'intel-widget');
        const history = snap.quiz;
        const hero = el('div', 'intel-quiz-hero');
        const copy = el('div', 'intel-quiz-hero__copy');
        const estimated = Math.round(
          snap.overview.sessions > 0 ? 6 : 0
        );
        copy.appendChild(el('p', 'intel-quiz-hero__text',
          snap.sources.pagesIndexed > 0
            ? `${plural(snap.sources.pagesIndexed, 'indexed page')} available for question generation.`
            : 'No page text indexed yet. Open a document once so Flipbook can extract its text.'));
        hero.appendChild(copy);
        hero.appendChild(button('Start a quiz', {
          primary: true,
          onClick: () => {
            if (window.IntelligenceQuiz) window.IntelligenceQuiz.open({ range: state.range, subject: state.subject });
            else toast('The quiz surface did not load.', { kind: 'error' });
          }
        }));
        wrap.appendChild(hero);
        void estimated;

        const summary = el('div', 'intel-quiz-summary');
        if (history.totals.sessions > 0) {
          const latest = history.sessions[0];
          const stat = el('div', 'intel-quiz-stat');
          stat.appendChild(el('span', 'intel-quiz-stat__value', latest.score != null ? `${latest.score}%` : '—'));
          stat.appendChild(el('span', 'intel-quiz-stat__label', 'Latest score'));
          summary.appendChild(stat);
          const avg = el('div', 'intel-quiz-stat');
          avg.appendChild(el('span', 'intel-quiz-stat__value', history.totals.averageScore != null ? `${history.totals.averageScore}%` : '—'));
          avg.appendChild(el('span', 'intel-quiz-stat__label', 'Average'));
          summary.appendChild(avg);
          const count = el('div', 'intel-quiz-stat');
          count.appendChild(el('span', 'intel-quiz-stat__value', String(history.totals.sessions)));
          count.appendChild(el('span', 'intel-quiz-stat__label', 'Quizzes taken'));
          summary.appendChild(count);
        } else {
          summary.appendChild(el('p', 'intel-muted', 'No quiz attempts recorded yet. Scores describe recalled material in this app, not expertise.'));
        }
        wrap.appendChild(summary);

        if (history.gaps.length) {
          const gaps = el('div', 'intel-block');
          gaps.appendChild(el('h3', 'intel-block__title', 'Concepts to review'));
          const chips = el('div', 'intel-chips');
          for (const gap of history.gaps.slice(0, 8)) {
            const chip = el('button', 'intel-chip intel-chip--gap');
            chip.type = 'button';
            chip.appendChild(el('span', null, gap.label));
            chip.appendChild(el('span', 'intel-chip__value', `${gap.misses}/${gap.attempts}`));
            chip.title = `${gap.misses} missed of ${gap.attempts} attempts`;
            chip.addEventListener('click', () => {
              if (gap.bookIds && gap.bookIds.length) openBook(gap.bookIds[0]);
              else librarySearch(gap.label);
            });
            chips.appendChild(chip);
          }
          gaps.appendChild(chips);
          wrap.appendChild(gaps);
        }
        wrap.appendChild(el('p', 'intel-footnote', 'A quiz score measures recall of specific passages in this app. It is not a knowledge assessment.'));
        return wrap;
      }
    }
  };

  // -------------------------------- widgets dom ---------------------------

  function renderWidgetCard(entry, snap) {
    const definition = WIDGETS[entry.id];
    if (!definition) return null;
    const card = el('section', 'intel-card');
    card.dataset.widget = entry.id;
    card.style.gridColumn = `span ${entry.span}`;
    card.draggable = false;

    const head = el('div', 'intel-card__head');
    const handle = el('button', 'intel-card__handle');
    handle.type = 'button';
    handle.title = 'Drag to reorder';
    handle.setAttribute('aria-label', `Reorder ${definition.title}`);
    handle.draggable = true;
    handle.appendChild(el('span', 'intel-grip'));
    handle.addEventListener('dragstart', (event) => onDragStart(event, entry.id));
    handle.addEventListener('dragend', onDragEnd);
    head.appendChild(handle);

    const titles = el('div', 'intel-card__titles');
    const title = el('h2', 'intel-card__title', definition.title);
    title.title = definition.hint || '';
    titles.appendChild(title);
    if (definition.hint) titles.appendChild(el('p', 'intel-card__hint', definition.hint));
    head.appendChild(titles);

    const actions = el('div', 'intel-card__actions');
    if (definition.actions) actions.appendChild(definition.actions());
    const menuBtn = button('', {
      icon: 'ellipsis',
      quiet: true,
      title: 'Widget options',
      onClick: (event) => showWidgetMenu(event.currentTarget, entry)
    });
    menuBtn.classList.add('iconbtn', 'iconbtn--xs');
    menuBtn.setAttribute('aria-label', `Options for ${definition.title}`);
    actions.appendChild(menuBtn);
    head.appendChild(actions);
    card.appendChild(head);

    const body = el('div', 'intel-card__body');
    try {
      body.appendChild(definition.render(snap));
    } catch (err) {
      body.appendChild(Charts().emptyState(`This widget could not render: ${err.message}`));
    }
    card.appendChild(body);

    card.addEventListener('dragover', (event) => onDragOver(event, entry.id));
    card.addEventListener('dragleave', () => card.classList.remove('is-drop-target'));
    card.addEventListener('drop', (event) => onDrop(event, entry.id));
    return card;
  }

  function showWidgetMenu(anchor, entry) {
    document.querySelectorAll('.intel-menu').forEach((node) => node.remove());
    const rect = anchor.getBoundingClientRect();
    const menu = el('div', 'intel-menu');
    menu.style.position = 'fixed';
    menu.style.top = `${Math.round(rect.bottom + 6)}px`;
    menu.style.left = `${Math.max(12, Math.round(rect.right - 220))}px`;
    const items = [
      { label: 'Move up', run: () => moveWidget(entry.id, -1) },
      { label: 'Move down', run: () => moveWidget(entry.id, 1) },
      { label: 'Change width', run: () => resizeWidget(entry.id) },
      { label: 'Reset layout', run: resetLayout }
    ];
    for (const item of items) {
      const node = el('button', 'intel-menu__item');
      node.type = 'button';
      node.appendChild(el('span', 'intel-menu__label', item.label));
      node.addEventListener('click', () => {
        menu.remove();
        item.run();
      });
      menu.appendChild(node);
    }
    document.body.appendChild(menu);
    const close = (event) => {
      if (!menu.contains(event.target)) {
        menu.remove();
        document.removeEventListener('mousedown', close, true);
      }
    };
    setTimeout(() => document.addEventListener('mousedown', close, true), 0);
  }

  function resetLayout() {
    state.layout = DEFAULT_LAYOUT.slice();
    saveLayout();
    paint();
  }

  // -------------------------------- drill ---------------------------------

  function renderDrill(snap) {
    if (!state.drill) return null;
    const scrim = el('div', 'intel-drill-scrim');
    scrim.addEventListener('click', (event) => {
      if (event.target === scrim) closeDrill();
    });
    const panel = el('aside', 'intel-drill');
    panel.setAttribute('role', 'dialog');
    panel.setAttribute('aria-label', 'Detail');

    const head = el('div', 'intel-drill__head');
    const titles = el('div', 'intel-drill__titles');
    const close = button('', { icon: 'xmark', quiet: true, onClick: closeDrill });
    close.classList.add('iconbtn', 'iconbtn--sm');
    close.setAttribute('aria-label', 'Close detail');

    if (state.drill.type === 'day') {
      titles.appendChild(el('h2', 'intel-drill__title', fmtDate(state.drill.day)));
      titles.appendChild(el('p', 'intel-drill__sub', 'Reading on this day'));
      head.append(titles, close);
      panel.appendChild(head);
      const body = el('div', 'intel-drill__body');
      if (state.drill.loading) {
        body.appendChild(el('p', 'intel-muted', 'Loading the day…'));
      } else if (state.drill.error) {
        body.appendChild(el('p', 'intel-muted', state.drill.error));
      } else if (!state.drill.detail || !state.drill.detail.documents.length) {
        body.appendChild(Charts().emptyState('No reading was recorded on this day.'));
      } else {
        body.appendChild(el('p', 'intel-drill__total',
          `${fmtMinutes(state.drill.detail.totalMinutes)} across ${plural(state.drill.detail.documents.length, 'document')}${state.drill.detail.measured ? '' : ' (estimated)'}`));
        for (const doc of state.drill.detail.documents) {
          body.appendChild(documentRow(snap, {
            bookId: doc.bookId,
            title: doc.title,
            minutes: doc.minutes,
            note: `${doc.pages} ${doc.pages === 1 ? 'page' : 'pages'}${doc.sessions ? ` · ${doc.sessions} ${doc.sessions === 1 ? 'session' : 'sessions'}` : ''}`
          }));
        }
      }
      panel.appendChild(body);
    } else {
      const topic = state.drill.topic;
      titles.appendChild(el('h2', 'intel-drill__title', topic.label));
      const meta = [`${fmtMinutes(topic.minutes)}`, plural(topic.documentCount, 'document')];
      if (topic.confidence != null) meta.push(`${Math.round(topic.confidence * 100)}% confidence`);
      titles.appendChild(el('p', 'intel-drill__sub', meta.join(' · ')));
      head.append(titles, close);
      panel.appendChild(head);

      const body = el('div', 'intel-drill__body');
      const summary = el('div', 'intel-drill__summary');
      if (topic.trend) summary.appendChild(trendBadge(topic.trend));
      if (state.drill.parent) summary.appendChild(el('span', 'intel-muted', `in ${state.drill.parent.label}`));
      summary.appendChild(el('span', 'intel-muted', `${topic.sessions || 0} sessions · ${topic.revisits || 0} revisits`));
      body.appendChild(summary);
      if (topic.bookIds && topic.bookIds.length) {
        const graphBtn = button('View in knowledge graph', {
          quiet: true,
          onClick: () => {
            if (window.KnowledgeGraph && window.KnowledgeGraph.focusTopic) {
              closeDrill();
              window.KnowledgeGraph.focusTopic({ topicId: topic.id, bookIds: topic.bookIds });
            } else if (window.Discovery) {
              closeDrill();
              window.Store.openDiscovery('topics');
              window.Discovery.activate('topics');
            } else {
              toast('The knowledge graph is not available in this build.', { kind: 'error' });
            }
          }
        });
        body.appendChild(graphBtn);
      }
      body.appendChild(el('h3', 'intel-block__title', 'Documents'));
      const docs = documentsForTopic(snap, topic);
      if (!docs.length) body.appendChild(Charts().emptyState('No documents are attributed to this subject yet.'));
      for (const doc of docs) {
        body.appendChild(documentRow(snap, {
          bookId: doc.bookId,
          title: doc.title,
          minutes: doc.minutes,
          note: doc.disciplines ? doc.disciplines.join(' · ') : '',
          completed: doc.completed
        }));
      }
      if (topic.subtopics && topic.subtopics.length) {
        body.appendChild(el('h3', 'intel-block__title', 'Subtopics'));
        const chips = el('div', 'intel-chips');
        for (const child of topic.subtopics.slice(0, 12)) {
          const chip = el('button', 'intel-chip');
          chip.type = 'button';
          chip.appendChild(el('span', null, child.label));
          chip.appendChild(el('span', 'intel-chip__value', fmtMinutes(child.minutes)));
          chip.addEventListener('click', () => openTopic(child.id));
          chips.appendChild(chip);
        }
        body.appendChild(chips);
      }
      if (topic.concepts && topic.concepts.length) {
        body.appendChild(el('h3', 'intel-block__title', 'Concepts'));
        const chips = el('div', 'intel-chips');
        for (const concept of topic.concepts.slice(0, 14)) {
          const chip = el('span', 'intel-chip intel-chip--static');
          chip.appendChild(el('span', null, concept.label));
          chip.appendChild(el('span', 'intel-chip__value', String(concept.documentCount)));
          chips.appendChild(chip);
        }
        body.appendChild(chips);
      }
      panel.appendChild(body);
    }
    scrim.appendChild(panel);
    return scrim;
  }

  function documentRow(snap, doc) {
    const row = el('div', 'intel-doc');
    const text = el('div', 'intel-doc__text');
    text.appendChild(el('span', 'intel-doc__title', doc.title || 'Untitled'));
    const meta = [fmtMinutes(doc.minutes)];
    if (doc.note) meta.push(doc.note);
    if (doc.completed) meta.push('completed');
    text.appendChild(el('span', 'intel-doc__meta', meta.join(' · ')));
    row.appendChild(text);
    const open = button('Open', { quiet: true, onClick: () => openBook(doc.bookId) });
    row.appendChild(open);
    return row;
  }

  // -------------------------------- paint ---------------------------------

  function paintSkeleton() {
    const wrap = el('div', 'intel');
    const header = el('div', 'intel-header');
    header.appendChild(el('div', 'intel-header__heading'));
    wrap.appendChild(header);
    const stats = el('div', 'intel-stats');
    for (let i = 0; i < 8; i++) {
      const card = el('div', 'intel-stat intel-skeleton');
      card.appendChild(el('div', 'intel-skeleton__line intel-skeleton__line--short'));
      card.appendChild(el('div', 'intel-skeleton__line intel-skeleton__line--value'));
      stats.appendChild(card);
    }
    wrap.appendChild(stats);
    const grid = el('div', 'intel-grid');
    for (let i = 0; i < 4; i++) {
      const card = el('div', 'intel-card intel-skeleton');
      card.style.gridColumn = `span ${i % 2 === 0 ? 8 : 4}`;
      card.appendChild(el('div', 'intel-skeleton__line intel-skeleton__line--short'));
      card.appendChild(el('div', 'intel-skeleton__block'));
      grid.appendChild(card);
    }
    wrap.appendChild(grid);
    return wrap;
  }

  function paint() {
    const content = $('content');
    if (!content) return;
    const scrollTop = content.scrollTop;
    content.classList.remove('is-entering');
    if (!state.snapshot) {
      content.replaceChildren(state.error ? errorState() : paintSkeleton());
      return;
    }
    const snap = state.snapshot;
    const wrap = el('div', 'intel');
    wrap.appendChild(renderHeader(snap));

    if (snap.overview.documents === 0) {
      wrap.appendChild(emptyHero());
      content.replaceChildren(wrap);
      return;
    }

    wrap.appendChild(renderStats(snap));

    if (state.loading) {
      const bar = el('div', 'intel-loading');
      bar.appendChild(el('span', 'intel-spinner'));
      bar.appendChild(el('span', null, 'Updating analytics…'));
      wrap.appendChild(bar);
    }

    const grid = el('div', 'intel-grid');
    for (const entry of state.layout) {
      const card = renderWidgetCard(entry, snap);
      if (card) grid.appendChild(card);
    }
    wrap.appendChild(grid);

    const footer = el('footer', 'intel-footer');
    footer.appendChild(el('span', null, `Built in ${snap.generatedMs == null ? '—' : `${snap.generatedMs} ms`} from ${plural(snap.sources.documentsAnalyzed, 'document')}${snap.cached ? ' · cached' : ''}`));
    footer.appendChild(el('span', null, snap.methods.readingNote));
    wrap.appendChild(footer);

    content.replaceChildren(wrap);
    const drill = renderDrill(snap);
    if (drill) content.appendChild(drill);
    content.scrollTop = scrollTop;
    void content.offsetWidth;
    content.classList.add('is-entering');
  }

  function errorState() {
    const wrap = el('div', 'intel');
    const box = el('div', 'intel-error');
    box.appendChild(el('h2', 'intel-error__title', 'Analytics could not load'));
    box.appendChild(el('p', 'intel-error__text', state.error || 'Unknown error'));
    box.appendChild(button('Try again', { primary: true, onClick: () => load({ force: true }) }));
    wrap.appendChild(box);
    return wrap;
  }

  function emptyHero() {
    const box = el('div', 'intel-emptyhero');
    box.appendChild(el('h2', 'intel-emptyhero__title', 'Your analytics start with the first read'));
    box.appendChild(el('p', 'intel-emptyhero__text',
      'Flipbook counts documents, reading sessions, pages, highlights and notes that actually exist. Import a book or open one you already have, and this dashboard fills in from your own activity.'));
    const actions = el('div', 'intel-emptyhero__actions');
    actions.appendChild(button('Import books', {
      primary: true,
      onClick: () => {
        const importBtn = $('importBtn');
        if (importBtn) importBtn.click();
      }
    }));
    actions.appendChild(button('Browse library', { onClick: () => document.querySelector('[data-view="all"]').click() }));
    box.appendChild(actions);
    return box;
  }

  // -------------------------------- react ---------------------------------

  function activate() {
    if (!state.snapshot || Date.now() - state.lastLoadedAt > 60 * 1000) load();
    else paint();
  }

  // Keyboard: Escape closes the detail panel or the export menu.
  document.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape') return;
    if (state.drill) {
      event.preventDefault();
      closeDrill();
      return;
    }
    document.querySelectorAll('.intel-menu').forEach((node) => node.remove());
  });

  window.Intelligence = {
    activate,
    load,
    refresh,
    paint,
    state,
    openTopic,
    openDay,
    resetLayout,
    invalidate() {
      state.snapshot = null;
      if (api()) api().invalidate().catch(() => {});
    }
  };
})();
