/* ============================================================================
   Reading dashboard.

   The visible half of reading intelligence: what was read, for how long, how
   far, what was highlighted and whether the habit is holding. It is a thin view
   over `reading:*`; every number comes from the main process, which counts
   active time rather than page loads.

   The overlay registers itself into the Spaces host, so no other renderer file
   has to know this module exists. Opening a timeline entry or a highlight uses
   the same `ctx.openBook` path as the library and then asks the reader for the
   recorded page, so the document opens in whatever tab or split pane is current.
   ========================================================================== */
(() => {
  'use strict';

  const MINUTE = 60 * 1000;
  const HOUR = 60 * MINUTE;
  const DAY = 24 * HOUR;

  function node(tag, cls, text) {
    const el = document.createElement(tag);
    if (cls) el.className = cls;
    if (text != null) el.textContent = String(text);
    return el;
  }

  function icon(name, size) {
    if (window.Icons && window.Icons.icon) return window.Icons.icon(name, { size: size || 13 });
    const span = node('span');
    span.dataset.icon = name || 'dot';
    return span;
  }

  function spaces() {
    return window.Spaces || {};
  }

  function api() {
    return (window.flipbook && window.flipbook.reading) || null;
  }

  function toast(message, options) {
    const host = spaces();
    if (host.toast) return host.toast(message, options);
    if (window.FB && window.FB.toast) return window.FB.toast(message, options);
    console.log(message);
  }

  function fmtDuration(ms) {
    const value = Math.max(0, Number(ms) || 0);
    if (value < MINUTE) return `${Math.round(value / 1000)} sec`;
    if (value < HOUR) return `${Math.round(value / MINUTE)} min`;
    const h = Math.floor(value / HOUR);
    const m = Math.round((value - h * HOUR) / MINUTE);
    return m ? `${h} h ${String(m).padStart(2, '0')} m` : `${h} h`;
  }

  function fmtHours(ms) {
    const value = (Number(ms) || 0) / HOUR;
    if (value === 0) return '0 h';
    if (value < 0.1) return `${Math.round(value * 60)} min`;
    return `${Math.round(value * 10) / 10} h`;
  }

  function fmtPercent(value) {
    return `${Math.round((Number(value) || 0) * 100)}%`;
  }

  function fmtNumber(value) {
    return Number(value || 0).toLocaleString();
  }

  function dayLabel(day) {
    if (!day) return '';
    const at = new Date(`${day}T00:00:00`);
    if (Number.isNaN(at.getTime())) return day;
    const today = new Date();
    const midnight = new Date(today.getFullYear(), today.getMonth(), today.getDate());
    const diff = Math.round((midnight - at) / DAY);
    if (diff === 0) return 'Today';
    if (diff === 1) return 'Yesterday';
    if (diff > 1 && diff < 7) return at.toLocaleDateString(undefined, { weekday: 'long' });
    return at.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: at.getFullYear() === today.getFullYear() ? undefined : 'numeric' });
  }

  function fmtWhen(iso) {
    if (!iso) return 'never';
    const at = new Date(iso);
    if (Number.isNaN(at.getTime())) return 'never';
    const diff = Date.now() - at.getTime();
    if (diff < MINUTE) return 'just now';
    if (diff < HOUR) return `${Math.round(diff / MINUTE)} min ago`;
    if (diff < DAY) return `${Math.round(diff / HOUR)} h ago`;
    if (diff < 7 * DAY) return `${Math.round(diff / DAY)} d ago`;
    return at.toLocaleDateString();
  }

  function addDays(dayKey, count) {
    const at = new Date(`${dayKey}T00:00:00`);
    return new Date(at.getTime() + count * DAY).toISOString().slice(0, 10);
  }

  function statusLabel(status) {
    const labels = {
      unread: 'Unread',
      started: 'Started',
      in_progress: 'In progress',
      completed: 'Completed',
      paused: 'Paused',
      archived: 'Archived'
    };
    return labels[status] || 'Unread';
  }

  function statusClass(status) {
    return `rd-pill rd-pill--${String(status || 'unread').replace(/_/g, '-')}`;
  }

  function section(title, subtitle = null) {
    const box = node('section', 'rd-section');
    const head = node('div', 'rd-section__head');
    head.append(node('h3', 'rd-section__title', title));
    if (subtitle) head.append(node('p', 'rd-section__sub', subtitle));
    box.append(head);
    return box;
  }

  function statCard(label, value, detail) {
    const card = node('div', 'rd-card');
    card.append(node('div', 'rd-card__label', label), node('div', 'rd-card__value', value));
    if (detail) card.append(node('div', 'rd-card__detail', detail));
    return card;
  }

  function progressBar(percent, label = null) {
    const track = node('div', 'rd-progress');
    const fill = node('div', 'rd-progress__fill');
    fill.style.width = `${Math.max(0, Math.min(1, Number(percent) || 0)) * 100}%`;
    track.append(fill);
    if (label) track.append(node('span', 'rd-progress__label', label));
    return track;
  }

  // ----------------------------------------------------------------- mount --

  function mount(host, ctx) {
    const state = {
      tab: 'overview',
      period: 'month',
      timelineDays: 30,
      stats: null,
      documents: [],
      timeline: [],
      highlights: { items: [], total: 0, sources: { highlights: 0, notes: 0 } },
      settings: null,
      goals: [],
      milestones: [],
      query: '',
      highlightKind: null,
      error: null,
      loading: true
    };

    const root = node('div', 'rd');
    host.textContent = '';
    host.append(root);

    const tabs = node('div', 'rd-tabs');
    const tabButtons = new Map();
    for (const [id, label] of [['overview', 'Overview'], ['timeline', 'Timeline'], ['documents', 'Documents'], ['highlights', 'Highlights'], ['goals', 'Goals & settings']]) {
      const btn = node('button', 'rd-tab', label);
      btn.type = 'button';
      btn.dataset.tab = id;
      btn.setAttribute('role', 'tab');
      btn.addEventListener('click', () => {
        state.tab = id;
        syncTabs();
        render();
      });
      tabButtons.set(id, btn);
      tabs.append(btn);
    }
    tabs.setAttribute('role', 'tablist');
    const body = node('div', 'rd-body');
    root.append(tabs, body);

    function syncTabs() {
      for (const [id, btn] of tabButtons) {
        btn.classList.toggle('is-active', state.tab === id);
        btn.setAttribute('aria-selected', state.tab === id ? 'true' : 'false');
      }
    }

    async function load() {
      const reading = api();
      if (!reading) {
        state.error = 'Reading tracking is not available in this window.';
        render();
        return;
      }
      state.loading = true;
      render();
      try {
        const [stats, documents, timeline, highlights, goals, milestones] = await Promise.all([
          reading.stats({ period: state.period }),
          reading.documents({ limit: 300 }),
          reading.timeline({ limit: 1000 }),
          reading.highlights({ limit: 300, query: state.query, kind: state.highlightKind }),
          reading.goals.list(),
          reading.milestones({ limit: 60 })
        ]);
        state.stats = stats;
        state.documents = documents || [];
        state.timeline = timeline || [];
        state.highlights = highlights || { items: [], total: 0, sources: { highlights: 0, notes: 0 } };
        state.goals = goals || [];
        state.milestones = milestones || [];
        state.settings = stats.settings || (await reading.settings.get());
        state.error = null;
      } catch (err) {
        state.error = err && err.message ? err.message : 'Could not load reading activity.';
      } finally {
        state.loading = false;
        render();
      }
    }

    async function reloadStats() {
      const reading = api();
      if (!reading) return;
      try {
        state.stats = await reading.stats({ period: state.period });
        state.documents = await reading.documents({ limit: 300 });
        state.timeline = await reading.timeline({ limit: 1000 });
        state.goals = await reading.goals.list();
        state.milestones = await reading.milestones({ limit: 60 });
      } catch (_) {
        /* the current view stays usable */
      }
      render();
    }

    async function openBook(bookId, page) {
      if (!ctx || typeof ctx.openBook !== 'function') return;
      const target = Math.max(1, Number(page) || 1);
      try {
        await ctx.openBook(Number(bookId));
      } catch (_) {
        return;
      }
      // The reader owns paging. `Reader.goToPageNumber` is the public, 1-based
      // path; the host's `page` option historically was not wired through, so a
      // document opened from the dashboard asks the reader directly.
      const reader = window.Reader;
      if (reader && reader.isOpen && reader.isOpen()) {
        for (let attempt = 0; attempt < 40; attempt += 1) {
          const captured = reader.capturePaneState ? reader.capturePaneState(0) : null;
          if (captured && Number(captured.page) === target) break;
          if (reader.goToPageNumber) reader.goToPageNumber(target);
          await new Promise((resolve) => setTimeout(resolve, 100));
        }
      }
      if (ctx.closeOverlay) ctx.closeOverlay();
    }

    // ------------------------------------------------------------- overview --

    function renderOverview() {
      const stats = state.stats;
      if (!stats) return;
      const totals = stats.totals || {};
      const lifetime = stats.lifetime || {};
      const streak = stats.streak || {};

      const dailyGoal = Number((state.settings && state.settings.dailyGoalMinutes) || 0);
      const goalDetail = dailyGoal > 0
        ? `${Math.min(100, Math.round((stats.today.activeMs / (dailyGoal * MINUTE)) * 100))}% of ${dailyGoal} min goal`
        : (stats.today.pagesRead ? `${fmtNumber(stats.today.pagesRead)} pages` : 'no pages yet');
      const cards = node('div', 'rd-cards');
      cards.append(
        statCard('Active reading', fmtHours(totals.activeMs), `${stats.range.period === 'all' ? 'lifetime' : `last ${stats.range.days} day${stats.range.days === 1 ? '' : 's'}`}`),
        statCard('Current streak', `${streak.current || 0} day${streak.current === 1 ? '' : 's'}`, `longest ${streak.longest || 0}`),
        statCard('Today', fmtDuration(stats.today.activeMs), goalDetail),
        statCard('Documents finished', fmtNumber(lifetime.completedDocuments), `${fmtNumber(lifetime.inProgressDocuments)} in progress`)
      );

      const grid = node('div', 'rd-grid');
      grid.append(renderChart(stats), renderHabit(stats, streak));
      body.append(cards, grid);

      const lower = node('div', 'rd-grid rd-grid--two');
      lower.append(renderMostRead(stats), renderSubjects(stats));
      body.append(lower);

      const revisited = renderRevisited(stats);
      if (revisited) body.append(revisited);

      if (stats.milestones && stats.milestones.length) body.append(renderMilestones(stats.milestones));
      if (stats.goals && stats.goals.length) body.append(renderGoalsSummary(stats.goals));
    }

    function renderChart(stats) {
      const box = section('Daily activity', `${fmtDuration(stats.totals.activeMs)} active across ${stats.totals.activeDays} day${stats.totals.activeDays === 1 ? '' : 's'}`);
      const chart = node('div', 'rd-chart');
      const daily = (stats.daily || []).slice(-30);
      const max = Math.max(...daily.map((row) => row.activeMs), 1);
      const goalMs = (state.settings && state.settings.dailyGoalMinutes ? state.settings.dailyGoalMinutes : 0) * MINUTE;
      daily.forEach((row) => {
        const bar = node('div', 'rd-chart__bar');
        bar.style.height = `${Math.max(row.activeMs > 0 ? 4 : 0, (row.activeMs / max) * 100)}%`;
        bar.classList.toggle('is-goal', goalMs > 0 && row.activeMs >= goalMs);
        bar.classList.toggle('is-empty', row.activeMs === 0);
        bar.title = `${dayLabel(row.day)} — ${fmtDuration(row.activeMs)}`;
        bar.setAttribute('role', 'img');
        bar.setAttribute('aria-label', `${dayLabel(row.day)}: ${fmtDuration(row.activeMs)} active`);
        chart.append(bar);
      });
      if (!daily.some((row) => row.activeMs > 0)) {
        chart.append(node('div', 'rd-chart__empty', 'No reading recorded in this range yet.'));
      }
      box.append(chart);
      const axis = node('div', 'rd-chart__axis');
      if (daily.length) {
        axis.append(node('span', null, dayLabel(daily[0].day)));
        axis.append(node('span', null, dayLabel(daily[daily.length - 1].day)));
      }
      box.append(axis);
      return box;
    }

    function renderHabit(stats, streak) {
      const box = section('Consistency', 'A day counts when active reading reaches the threshold you set.');
      const rows = node('div', 'rd-rows');
      const push = (label, value) => {
        const row = node('div', 'rd-row');
        row.append(node('span', 'rd-row__label', label), node('span', 'rd-row__value', value));
        rows.append(row);
      };
      push('Streak definition', streak.definition === 'daily-goal' ? 'daily goal met' : `at least ${fmtDuration(streak.minActiveMs)} active`);
      push('Frequency', `${Math.round((stats.averages.frequency || 0) * 100)}% of days`);
      push('Average session', fmtDuration(stats.averages.sessionMs));
      push('Pages per session', stats.averages.pagesPerSession);
      push('Reading speed', `${stats.averages.pagesPerHour} pages / hour`);
      push('Longest streak', `${streak.longest || 0} days`);
      push('Pages visited', fmtNumber(stats.totals.pagesRead));
      box.append(rows);

      const settings = state.settings || {};
      const cap = Number(settings.dailySoftCapMinutes) || 0;
      if (cap > 0 && stats.today.activeMs > cap * MINUTE) {
        box.append(node('p', 'rd-note', `That is ${fmtDuration(stats.today.activeMs)} today, past the ${cap} minute mark you set. Rest is part of the habit; nothing here rewards reading longer.`));
      }
      return box;
    }

    function renderMostRead(stats) {
      const box = section('Most read', 'Where the active time actually went.');
      if (!stats.mostRead || !stats.mostRead.length) {
        box.append(node('div', 'rd-empty', 'Nothing read in this range.'));
        return box;
      }
      const list = node('div', 'rd-list');
      for (const item of stats.mostRead) {
        const row = node('button', 'rd-list__item');
        row.type = 'button';
        const main = node('div', 'rd-list__main');
        main.append(node('div', 'rd-list__title', item.title || 'Document'));
        const meta = `${fmtDuration(item.activeMs)} · ${item.sessions} session${item.sessions === 1 ? '' : 's'}${item.progressPage ? ` · p. ${item.progressPage}` : ''}`;
        main.append(node('div', 'rd-list__meta', meta));
        row.append(main);
        row.append(progressBar(item.progressPercent, item.pageCount ? `${fmtPercent(item.progressPercent)} of ${item.pageCount}` : null));
        row.addEventListener('click', () => openBook(item.bookId, item.progressPage || 1));
        list.append(row);
      }
      box.append(list);
      return box;
    }

    function renderRevisited(stats) {
      const rows = stats.mostRevisited || [];
      if (!rows.length) return null;
      const box = section('Pages you return to', 'A revisit is a second entry into the same page, in any session.');
      const list = node('div', 'rd-list');
      for (const item of rows) {
        const row = node('button', 'rd-list__item');
        row.type = 'button';
        const main = node('div', 'rd-list__main');
        main.append(node('div', 'rd-list__title', `${item.title || 'Document'} · page ${item.page}`));
        main.append(node('div', 'rd-list__meta', `${item.visits} visits · ${fmtDuration(item.activeMs)} active${item.annotationMs ? ` · ${fmtDuration(item.annotationMs)} on annotations` : ''}`));
        row.append(node('span', 'rd-timeline__time', `p. ${item.page}`), main);
        row.addEventListener('click', () => openBook(item.bookId, item.page));
        list.append(row);
      }
      box.append(list);
      return box;
    }

    function renderSubjects(stats) {
      const box = section('By subject', 'Subjects come from the library record, not from an inference.');
      if (!stats.bySubject || !stats.bySubject.length) {
        box.append(node('div', 'rd-empty', 'No subject metadata to group by yet.'));
        return box;
      }
      const max = Math.max(...stats.bySubject.map((row) => row.activeMs), 1);
      const list = node('div', 'rd-bars');
      for (const row of stats.bySubject.slice(0, 8)) {
        const item = node('div', 'rd-bar');
        const head = node('div', 'rd-bar__head');
        head.append(node('span', null, row.subject), node('span', 'rd-muted', fmtDuration(row.activeMs)));
        const track = node('div', 'rd-bar__track');
        const fill = node('div', 'rd-bar__fill');
        fill.style.width = `${(row.activeMs / max) * 100}%`;
        track.append(fill);
        item.append(head, track, node('div', 'rd-bar__meta', `${row.documents} document${row.documents === 1 ? '' : 's'}`));
        list.append(item);
      }
      box.append(list);
      return box;
    }

    function renderMilestones(milestones) {
      const box = section('Milestones', 'Recorded when a real threshold was crossed, never awarded for time spent in the app.');
      const chips = node('div', 'rd-chips');
      for (const item of milestones) {
        const chip = node('span', 'rd-chip', milestoneLabel(item));
        chip.title = item.achievedAt ? new Date(item.achievedAt).toLocaleString() : '';
        chips.append(chip);
      }
      box.append(chips);
      return box;
    }

    function milestoneLabel(item) {
      const kind = item.kind;
      const value = fmtNumber(item.threshold);
      if (kind === 'hours') return `${value} h read`;
      if (kind === 'streak') return `${value}-day streak`;
      if (kind === 'completedDocuments') return `${value} finished`;
      if (kind === 'pages') return `${value} pages`;
      if (kind === 'sessions') return `${value} sessions`;
      return `${kind} ${value}`;
    }

    function renderGoalsSummary(goals) {
      const box = section('Goals', 'Progress is measured against active reading only.');
      const list = node('div', 'rd-rows');
      for (const goal of goals) {
        const row = node('div', 'rd-row rd-row--goal');
        const label = goal.scope === 'subject' ? goal.subject : goal.scope === 'book' ? 'This document' : 'All reading';
        const head = node('div', 'rd-row__label', `${label} · ${fmtNumber(goal.value)} / ${fmtNumber(goal.target)} ${goal.metric}`);
        const right = node('div', 'rd-row__value', fmtPercent(goal.percent));
        row.append(head, right, progressBar(goal.percent));
        list.append(row);
      }
      box.append(list);
      return box;
    }

    // ------------------------------------------------------------- timeline --

    function renderTimeline() {
      const controls = node('div', 'rd-controls');
      for (const [days, label] of [[7, '7 days'], [30, '30 days'], [90, '90 days'], [0, 'All']]) {
        const btn = node('button', 'rd-chipbtn', label);
        btn.type = 'button';
        btn.classList.toggle('is-active', state.timelineDays === days);
        btn.addEventListener('click', () => {
          state.timelineDays = days;
          render();
        });
        controls.append(btn);
      }
      body.append(controls);

      const cutoff = state.timelineDays > 0 ? addDays(new Date().toISOString().slice(0, 10), -(state.timelineDays - 1)) : null;
      const days = state.timeline.filter((row) => !cutoff || row.day >= cutoff);
      if (!days.length) {
        body.append(node('div', 'rd-empty', 'No reading in this range. Open a document and the timeline fills itself.'));
        return;
      }
      for (const day of days) {
        const box = section(dayLabel(day.day), `${fmtDuration(day.activeMs)} active · ${day.sessions} session${day.sessions === 1 ? '' : 's'}`);
        const list = node('div', 'rd-list');
        for (const entry of day.entries) {
          const row = node('button', 'rd-list__item rd-list__item--timeline');
          row.type = 'button';
          const time = node('span', 'rd-timeline__time', fmtDuration(entry.activeMs));
          const main = node('div', 'rd-list__main');
          main.append(node('div', 'rd-list__title', entry.title || 'Document'));
          main.append(node('div', 'rd-list__meta', `${statusLabel(entry.status)}${entry.pageCount ? ` · p. ${entry.page || 1} / ${entry.pageCount}` : ''}${entry.author ? ` · ${entry.author}` : ''}`));
          row.append(time, main);
          row.addEventListener('click', () => openBook(entry.bookId, entry.page || 1));
          list.append(row);
        }
        box.append(list);
        body.append(box);
      }
    }

    // ------------------------------------------------------------ documents --

    function renderDocuments() {
      const groups = [
        ['in_progress', 'In progress'],
        ['started', 'Started'],
        ['paused', 'Paused'],
        ['completed', 'Completed'],
        ['archived', 'Archived'],
        ['unread', 'Unread']
      ];
      const docs = state.documents || [];
      if (!docs.length) {
        body.append(node('div', 'rd-empty', 'No reading state recorded yet. Opening a document creates one.'));
        return;
      }
      const summary = node('div', 'rd-controls');
      for (const [status, label] of groups) {
        const count = docs.filter((doc) => doc.status === status).length;
        if (!count) continue;
        const chip = node('span', 'rd-chipbtn rd-chipbtn--static', `${label} ${count}`);
        summary.append(chip);
      }
      body.append(summary);

      const list = node('div', 'rd-doclist');
      for (const doc of docs) {
        const card = node('div', 'rd-doc');
        const head = node('div', 'rd-doc__head');
        const titleBox = node('button', 'rd-doc__title');
        titleBox.type = 'button';
        titleBox.append(node('span', null, doc.title || 'Document'));
        titleBox.addEventListener('click', () => openBook(doc.bookId, doc.progressPage || 1));
        head.append(titleBox, node('span', statusClass(doc.status), statusLabel(doc.status)));
        const meta = node('div', 'rd-doc__meta');
        meta.append(
          node('span', null, doc.pageCount ? `${doc.progressPage || 1} / ${doc.pageCount}` : doc.progressPage ? `page ${doc.progressPage}` : 'not started'),
          node('span', null, `· ${fmtDuration(doc.totalActiveMs)} active`),
          node('span', null, `· ${doc.sessionCount} session${doc.sessionCount === 1 ? '' : 's'}`),
          node('span', null, `· ${fmtWhen(doc.lastReadAt)}`)
        );
        card.append(head, meta, progressBar(doc.progressPercent));

        const actions = node('div', 'rd-doc__actions');
        const pageInput = node('input', 'rd-input rd-input--page');
        pageInput.type = 'number';
        pageInput.min = '1';
        pageInput.max = doc.pageCount ? String(doc.pageCount) : undefined;
        pageInput.value = String(doc.progressPage || 1);
        pageInput.setAttribute('aria-label', `Page for ${doc.title || 'document'}`);
        const set = node('button', 'rd-btn rd-btn--quiet', 'Set page');
        set.type = 'button';
        set.addEventListener('click', async () => {
          const reading = api();
          if (!reading) return;
          await reading.setProgress({ bookId: doc.bookId, page: Number(pageInput.value) || 1 });
          toast('Progress updated');
          reloadStats();
        });
        const complete = node('button', 'rd-btn rd-btn--quiet', 'Mark completed');
        complete.type = 'button';
        complete.addEventListener('click', async () => {
          const reading = api();
          if (!reading) return;
          await reading.setProgress({ bookId: doc.bookId, page: doc.pageCount || doc.progressPage || 1, status: 'completed' });
          toast('Marked completed');
          reloadStats();
        });
        const pause = node('button', 'rd-btn rd-btn--quiet', doc.status === 'paused' ? 'Resume' : 'Pause');
        pause.type = 'button';
        pause.addEventListener('click', async () => {
          const reading = api();
          if (!reading) return;
          await reading.setProgress({ bookId: doc.bookId, status: doc.status === 'paused' ? 'in_progress' : 'paused' });
          reloadStats();
        });
        const archive = node('button', 'rd-btn rd-btn--quiet', doc.status === 'archived' ? 'Unarchive' : 'Archive');
        archive.type = 'button';
        archive.addEventListener('click', async () => {
          const reading = api();
          if (!reading) return;
          await reading.setProgress({ bookId: doc.bookId, status: doc.status === 'archived' ? 'in_progress' : 'archived' });
          reloadStats();
        });
        actions.append(pageInput, set, complete, pause, archive);
        card.append(actions);
        list.append(card);
      }
      body.append(list);
    }

    // ----------------------------------------------------------- highlights --

    function renderHighlights() {
      const box = section('Your highlights', 'Every highlight and note across the library, read from the sidecars that already hold them.');
      const search = node('div', 'rd-search');
      const input = node('input', 'rd-input');
      input.type = 'search';
      input.placeholder = 'Search quotes and notes';
      input.value = state.query;
      input.setAttribute('aria-label', 'Search highlights and notes');
      let timer = 0;
      input.addEventListener('blur', () => {
        state.searchFocused = false;
      });
      input.addEventListener('input', () => {
        state.query = input.value;
        state.searchFocused = true;
        clearTimeout(timer);
        timer = setTimeout(async () => {
          await loadHighlights();
        }, 250);
      });
      search.append(input);
      for (const [kind, label] of [[null, 'All'], ['highlight', 'Highlights'], ['note', 'Notes']]) {
        const btn = node('button', 'rd-chipbtn', label);
        btn.type = 'button';
        btn.classList.toggle('is-active', state.highlightKind === kind);
        btn.addEventListener('click', async () => {
          state.highlightKind = kind;
          await loadHighlights();
        });
        search.append(btn);
      }
      box.append(search);

      const items = (state.highlights && state.highlights.items) || [];
      if (!items.length) {
        box.append(node('div', 'rd-empty', state.query ? 'Nothing matches that search.' : 'No highlights yet. Select text in the reader to make one.'));
        body.append(box);
        return;
      }
      const byBook = new Map();
      for (const item of items) {
        if (!byBook.has(item.bookId)) byBook.set(item.bookId, { title: item.title, items: [] });
        byBook.get(item.bookId).items.push(item);
      }
      for (const [bookId, group] of byBook) {
        const groupBox = node('div', 'rd-hlgroup');
        groupBox.append(node('div', 'rd-hlgroup__title', group.title || 'Document'));
        for (const item of group.items) {
          const row = node('button', 'rd-hl');
          row.type = 'button';
          const top = node('div', 'rd-hl__top');
          top.append(node('span', 'rd-hl__page', `p. ${item.page}`), node('span', 'rd-hl__kind', item.kind === 'highlight' ? item.style || 'highlight' : item.kind));
          const text = node('div', 'rd-hl__text', item.text || '(empty note)');
          row.append(top, text);
          row.addEventListener('click', () => openBook(bookId, item.page));
          groupBox.append(row);
        }
        box.append(groupBox);
      }
      body.append(box);
      if (state.searchFocused) {
        input.focus();
        const end = input.value.length;
        try {
          input.setSelectionRange(end, end);
        } catch (_) {
          /* not a text input in this runtime */
        }
      }
    }

    async function loadHighlights() {
      const reading = api();
      if (!reading) return;
      try {
        state.highlights = await reading.highlights({ limit: 300, query: state.query, kind: state.highlightKind });
      } catch (_) {
        state.highlights = { items: [], total: 0, sources: { highlights: 0, notes: 0 } };
      }
      if (state.tab === 'highlights') render();
    }

    // -------------------------------------------------------- goals/settings --

    function renderGoals() {
      const settings = state.settings || {};
      const settingsBox = section('Tracking settings', 'Idle detection decides when a session stops counting. Nothing is recorded while you are away.');
      const form = node('div', 'rd-form');
      const addField = (label, key, value, { min, max, step = 1, suffix = null, help = null } = {}) => {
        const field = node('label', 'rd-field');
        field.append(node('span', 'rd-field__label', label));
        const input = node('input', 'rd-input');
        input.type = 'number';
        input.value = String(value);
        input.dataset.setting = key;
        if (min != null) input.min = String(min);
        if (max != null) input.max = String(max);
        input.step = String(step);
        const line = node('div', 'rd-field__line');
        line.append(input);
        if (suffix) line.append(node('span', 'rd-field__suffix', suffix));
        field.append(line);
        if (help) field.append(node('span', 'rd-field__help', help));
        form.append(field);
        return input;
      };
      addField('Idle threshold', 'idleThresholdMs', Math.round((settings.idleThresholdMs || 120000) / MINUTE), { min: 0.25, max: 15, step: 0.25, suffix: 'min', help: 'Silence longer than this is idle time, not reading.' });
      addField('Heartbeat', 'heartbeatMs', Math.round((settings.heartbeatMs || 10000) / 1000), { min: 5, max: 60, suffix: 'sec' });
      addField('Daily goal', 'dailyGoalMinutes', settings.dailyGoalMinutes || 0, { min: 0, max: 600, suffix: 'min' });
      addField('Streak minimum', 'minActiveMsPerDay', Math.round((settings.minActiveMsPerDay || 60000) / MINUTE), { min: 0, max: 120, suffix: 'min/day' });
      addField('Abandoned after', 'abandonedAfterDays', settings.abandonedAfterDays || 30, { min: 7, max: 365, suffix: 'days' });
      addField('Event retention', 'eventRetentionDays', settings.eventRetentionDays || 180, { min: 7, max: 3650, suffix: 'days', help: 'Only the raw event log expires; totals and sessions stay.' });
      addField('Daily soft cap', 'dailySoftCapMinutes', settings.dailySoftCapMinutes || 0, { min: 0, max: 1440, suffix: 'min', help: '0 turns the gentle note off.' });

      const modeField = node('label', 'rd-field');
      modeField.append(node('span', 'rd-field__label', 'Streak definition'));
      const mode = node('select', 'rd-input');
      for (const [value, label] of [['active', 'Any active reading day'], ['daily-goal', 'Daily goal reached']]) {
        const option = node('option', null, label);
        option.value = value;
        option.selected = (settings.streakMode || 'active') === value;
        mode.append(option);
      }
      mode.dataset.setting = 'streakMode';
      modeField.append(mode);
      form.append(modeField);

      const save = node('button', 'rd-btn rd-btn--primary', 'Save settings');
      save.type = 'button';
      save.addEventListener('click', async () => {
        const reading = api();
        if (!reading) return;
        const patch = {};
        form.querySelectorAll('[data-setting]').forEach((input) => {
          const key = input.dataset.setting;
          if (key === 'streakMode') return;
          const value = Number(input.value);
          if (key === 'idleThresholdMs') patch[key] = value * MINUTE;
          else if (key === 'heartbeatMs') patch[key] = value * 1000;
          else if (key === 'minActiveMsPerDay') patch[key] = value * MINUTE;
          else patch[key] = value;
        });
        patch.streakMode = mode.value;
        try {
          state.settings = await reading.settings.update(patch);
          if (window.ReadingTracker && window.ReadingTracker.applySettings) window.ReadingTracker.applySettings(state.settings);
          toast('Reading settings saved');
          await reloadStats();
        } catch (err) {
          toast(err.message || 'Could not save settings', { kind: 'error' });
        }
      });
      form.append(save);
      settingsBox.append(form);
      body.append(settingsBox);

      // Goals
      const goalsBox = section('Reading goals', 'A goal is a target for active reading, not a target for time in the app.');
      const goals = state.goals || [];
      if (goals.length) {
        const list = node('div', 'rd-rows');
        for (const goal of goals) {
          const row = node('div', 'rd-row rd-row--goal');
          const label = goal.scope === 'subject' ? goal.subject : goal.scope === 'book' ? 'This document' : 'All reading';
          row.append(node('div', 'rd-row__label', `${label} · ${goal.period} · ${fmtNumber(goal.value)} / ${fmtNumber(goal.target)} ${goal.metric}`));
          row.append(node('div', 'rd-row__value', fmtPercent(goal.percent)));
          row.append(progressBar(goal.percent));
          const del = node('button', 'rd-linkbtn', 'Remove');
          del.type = 'button';
          del.addEventListener('click', async () => {
            const reading = api();
            if (!reading) return;
            await reading.goals.remove(goal.id);
            toast('Goal removed');
            state.goals = await reading.goals.list();
            render();
          });
          row.append(del);
          list.append(row);
        }
        goalsBox.append(list);
      } else {
        goalsBox.append(node('div', 'rd-empty', 'No goals set. A daily page count is enough to start.'));
      }

      const goalForm = node('div', 'rd-form rd-form--inline');
      const scope = node('select', 'rd-input');
      for (const [value, label] of [['global', 'All reading'], ['subject', 'A subject']]) {
        const option = node('option', null, label);
        option.value = value;
        scope.append(option);
      }
      const subject = node('input', 'rd-input');
      subject.type = 'text';
      subject.placeholder = 'Subject (for a subject goal)';
      subject.setAttribute('aria-label', 'Subject name');
      const metric = node('select', 'rd-input');
      for (const [value, label] of [['minutes', 'Minutes'], ['pages', 'Pages'], ['sessions', 'Sessions'], ['days', 'Days']]) {
        const option = node('option', null, label);
        option.value = value;
        metric.append(option);
      }
      const period = node('select', 'rd-input');
      for (const [value, label] of [['day', 'Per day'], ['week', 'Per week'], ['month', 'Per month'], ['year', 'Per year']]) {
        const option = node('option', null, label);
        option.value = value;
        if (value === 'month') option.selected = true;
        period.append(option);
      }
      const target = node('input', 'rd-input rd-input--page');
      target.type = 'number';
      target.min = '1';
      target.value = '30';
      target.setAttribute('aria-label', 'Goal target');
      const add = node('button', 'rd-btn rd-btn--primary', 'Add goal');
      add.type = 'button';
      add.addEventListener('click', async () => {
        const reading = api();
        if (!reading) return;
        const payload = { scope: scope.value, metric: metric.value, period: period.value, target: Number(target.value) || 0 };
        if (scope.value === 'subject') {
          if (!subject.value.trim()) {
            toast('Name the subject first', { kind: 'error' });
            return;
          }
          payload.subject = subject.value.trim();
        }
        await reading.goals.save(payload);
        toast('Goal added');
        state.goals = await reading.goals.list();
        render();
      });
      goalForm.append(scope, subject, metric, period, target, add);
      goalsBox.append(goalForm);
      body.append(goalsBox);

      if (state.milestones.length) body.append(renderMilestones(state.milestones));

      const privacy = section('What is stored', 'A local log of reading activity, nothing else.');
      const points = node('ul', 'rd-points');
      for (const point of [
        'Sessions, active time, pages visited, reading order and progress.',
        'Highlight and note identifiers with their page, never a copy of their text.',
        'No keystrokes, no clipboard, no other application activity, no network.',
        `Raw events expire after ${state.settings.eventRetentionDays || 180} days; sessions and totals are kept.`
      ]) {
        points.append(node('li', null, point));
      }
      privacy.append(points);
      body.append(privacy);
    }

    // --------------------------------------------------------------- render --

    function render() {
      body.textContent = '';
      syncTabs();
      if (state.loading && !state.stats) {
        body.append(node('div', 'rd-loading', 'Reading your activity…'));
        return;
      }
      if (state.error) {
        const box = node('div', 'rd-empty');
        box.append(node('div', null, state.error));
        const retry = node('button', 'rd-btn', 'Try again');
        retry.type = 'button';
        retry.addEventListener('click', load);
        box.append(retry);
        body.append(box);
        return;
      }
      if (state.tab === 'overview') renderOverview();
      else if (state.tab === 'timeline') renderTimeline();
      else if (state.tab === 'documents') renderDocuments();
      else if (state.tab === 'highlights') renderHighlights();
      else renderGoals();
    }

    load();
    return {
      refresh: load,
      state,
      destroy() {
        root.textContent = '';
      }
    };
  }

  // ----------------------------------------------------------- registration --

  function installNav() {
    const nav = document.getElementById('sidebarNav');
    if (!nav || document.getElementById('readingNavGroup')) return;
    const Spaces = spaces();
    const group = node('div', 'navgroup reading-nav');
    group.id = 'readingNavGroup';
    const head = node('div', 'navgroup__header');
    head.append(node('span', 'navgroup__title', 'Insight'));
    const list = node('div', 'space-nav__list');
    const button = node('button', 'space-nav__item');
    button.type = 'button';
    button.id = 'readingNavButton';
    button.title = 'Reading activity and progress (⌘⌥R)';
    button.append(icon('clock', 13), node('span', null, 'Reading'));
    button.addEventListener('click', () => {
      if (Spaces.overlay) Spaces.overlay('reading');
      else if (Spaces.run) Spaces.run('reading.open');
    });
    list.append(button);
    group.append(head, list);
    nav.insertBefore(group, nav.firstChild);
  }

  function install() {
    const Spaces = window.Spaces;
    if (!Spaces || !Spaces.registerOverlay) return;
    Spaces.registerOverlay('reading', {
      title: 'Reading intelligence',
      icon: 'clock',
      width: 980,
      mount
    });
    if (Spaces.commands) {
      Spaces.commands['reading.open'] = () => Spaces.overlay('reading');
    }
    installNav();
    document.addEventListener(
      'keydown',
      (event) => {
        const key = String(event.key || '').toLowerCase();
        if ((event.metaKey || event.ctrlKey) && event.altKey && key === 'r') {
          event.preventDefault();
          event.stopPropagation();
          Spaces.overlay('reading');
        }
      },
      true
    );
    window.ReadingDashboard = {
      open: () => Spaces.overlay('reading'),
      mount
    };
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', () => {
      // The Spaces host boots on the same event and inserts its own sidebar
      // group; a microtask lets that group exist before ours is inserted.
      queueMicrotask(install);
    });
  } else {
    install();
  }
})();
