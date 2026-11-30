/* ============================================================================
   Journals: Daily Journal workspace.

   Provides a focused daily journaling workspace with:
     1. Interactive Month Calendar navigator (entry dots, task progress, habits)
     2. Daily Reflection & Timestamped Entry Editor
     3. Goals, Tasks (low/medium/high priority) & Habit Tracker (live streaks)
     4. Searchable Journal History across entries, tasks, and habits
   ========================================================================== */
(() => {
  'use strict';

  const toast = (msg, tone) => (window.FB && window.FB.toast ? window.FB.toast(msg, tone) : null);

  const REFLECTION_PROMPTS = [
    'What is the single most important thing to focus on today?',
    'What gave you energy today, and what drained it?',
    'What did you learn or notice today that is worth remembering?',
    'What are three small wins or moments of gratitude from today?',
    'What obstacle is in your way right now, and what is the smallest next step?',
    'If today had a headline, what would it be and why?',
    'What idea or question do you want to carry into tomorrow?'
  ];

  const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  const MONTHS = [
    'January', 'February', 'March', 'April', 'May', 'June',
    'July', 'August', 'September', 'October', 'November', 'December'
  ];

  function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text != null) node.textContent = text;
    return node;
  }

  function button(label, className, onClick) {
    const node = el('button', className || 'jbtn', label);
    node.type = 'button';
    node.addEventListener('click', onClick);
    return node;
  }

  function todayIso() {
    const now = new Date();
    const y = String(now.getFullYear());
    const m = String(now.getMonth() + 1).padStart(2, '0');
    const d = String(now.getDate()).padStart(2, '0');
    return `${y}-${m}-${d}`;
  }

  function toIsoDate(year, month, day) {
    return `${String(year)}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
  }

  function parseIsoDate(dateStr) {
    const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(dateStr || ''));
    if (!match) {
      const now = new Date();
      return { year: now.getFullYear(), month: now.getMonth() + 1, day: now.getDate() };
    }
    return {
      year: Number(match[1]),
      month: Number(match[2]),
      day: Number(match[3])
    };
  }

  function formatDisplayDate(dateStr) {
    const { year, month, day } = parseIsoDate(dateStr);
    const dt = new Date(year, month - 1, day);
    const weekday = dt.toLocaleDateString(undefined, { weekday: 'long' });
    const monthName = MONTHS[month - 1] || '';
    return `${weekday}, ${monthName} ${day}, ${year}`;
  }

  function promptForDate(dateStr) {
    const { year, month, day } = parseIsoDate(dateStr);
    const idx = Math.abs((year * 372 + month * 31 + day) % REFLECTION_PROMPTS.length);
    return REFLECTION_PROMPTS[idx];
  }

  function formatTime(isoOrDate) {
    if (!isoOrDate) return '';
    const d = new Date(isoOrDate);
    if (Number.isNaN(d.getTime())) return '';
    return d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  }

  function injectStyles() {
    if (document.getElementById('jdv-styles')) return;
    const style = document.createElement('style');
    style.id = 'jdv-styles';
    style.textContent = `
      .jdv {
        display: flex;
        flex-direction: column;
        gap: 18px;
        color: var(--fg-primary);
      }
      .jdv__topbar {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 12px;
        flex-wrap: wrap;
        padding-bottom: 12px;
        border-bottom: 1px solid var(--border-hairline);
      }
      .jdv__topbar-title {
        display: flex;
        align-items: baseline;
        gap: 10px;
      }
      .jdv__topbar-title h2 {
        margin: 0;
        font-size: 20px;
        font-weight: 600;
        letter-spacing: -0.01em;
      }
      .jdv__date-pill {
        font-size: 12px;
        padding: 3px 9px;
        border-radius: 999px;
        background: var(--bg-elevated);
        border: 1px solid var(--border-hairline);
        color: var(--fg-secondary);
      }
      .jdv__topbar-actions {
        display: flex;
        align-items: center;
        gap: 8px;
      }
      .jdv__grid {
        display: grid;
        grid-template-columns: 320px minmax(0, 1fr);
        gap: 20px;
        align-items: start;
      }
      @media (max-width: 920px) {
        .jdv__grid {
          grid-template-columns: 1fr;
        }
      }
      .jdv__sidebar,
      .jdv__main {
        display: flex;
        flex-direction: column;
        gap: 16px;
        min-width: 0;
      }
      .jdv-card {
        background: var(--bg-raised);
        border: 1px solid var(--border-hairline);
        border-radius: 14px;
        padding: 14px 16px;
        display: flex;
        flex-direction: column;
        gap: 12px;
      }
      .jdv-card__head {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 8px;
      }
      .jdv-card__title {
        margin: 0;
        font-size: 13px;
        font-weight: 600;
        letter-spacing: 0.02em;
        color: var(--fg-primary);
      }
      .jdv-card__sub {
        font-size: 11.5px;
        color: var(--fg-secondary);
      }
      /* Calendar */
      .jdv-cal__nav {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 6px;
      }
      .jdv-cal__month {
        font-size: 13.5px;
        font-weight: 600;
      }
      .jdv-cal__weekdays {
        display: grid;
        grid-template-columns: repeat(7, 1fr);
        gap: 4px;
        text-align: center;
        font-size: 10.5px;
        font-weight: 600;
        color: var(--fg-placeholder);
        text-transform: uppercase;
      }
      .jdv-cal__days {
        display: grid;
        grid-template-columns: repeat(7, 1fr);
        gap: 4px;
      }
      .jdv-cal__cell {
        position: relative;
        min-height: 44px;
        padding: 4px 3px;
        border-radius: 8px;
        border: 1px solid transparent;
        background: var(--bg-elevated);
        color: var(--fg-primary);
        display: flex;
        flex-direction: column;
        align-items: center;
        justify-content: space-between;
        cursor: pointer;
        font: inherit;
        transition: border-color 120ms ease, background 120ms ease;
      }
      .jdv-cal__cell:hover {
        border-color: var(--border-strong);
        background: var(--bg-hover);
      }
      .jdv-cal__cell.is-outside {
        opacity: 0.42;
      }
      .jdv-cal__cell.is-today {
        border-color: var(--accent);
      }
      .jdv-cal__cell.is-selected {
        background: var(--accent);
        color: var(--fg-on-accent);
        border-color: transparent;
      }
      .jdv-cal__num {
        font-size: 12px;
        font-weight: 600;
        line-height: 1.2;
      }
      .jdv-cal__indicators {
        display: flex;
        align-items: center;
        gap: 3px;
        min-height: 8px;
      }
      .jdv-cal__dot {
        width: 5px;
        height: 5px;
        border-radius: 50%;
        background: var(--accent);
      }
      .jdv-cal__cell.is-selected .jdv-cal__dot {
        background: var(--fg-on-accent);
      }
      .jdv-cal__badge {
        font-size: 9px;
        line-height: 1;
        padding: 1px 3px;
        border-radius: 4px;
        background: rgba(127, 127, 127, 0.18);
      }
      .jdv-cal__habit {
        width: 5px;
        height: 5px;
        border-radius: 2px;
        background: #e67e22;
      }
      /* Reflection & Timestamped Editor */
      .jdv-prompt {
        padding: 10px 12px;
        border-radius: 9px;
        background: var(--bg-elevated);
        border-left: 3px solid var(--accent);
        font-size: 12.5px;
        color: var(--fg-secondary);
        font-style: italic;
      }
      .jdv-textarea {
        width: 100%;
        min-height: 92px;
        padding: 10px 12px;
        border-radius: 9px;
        border: 1px solid var(--border-input);
        background: var(--bg-input);
        color: var(--fg-primary);
        font: inherit;
        font-size: 13px;
        line-height: 1.5;
        resize: vertical;
        box-sizing: border-box;
      }
      .jdv-textarea:focus {
        outline: none;
        border-color: var(--accent);
        background: var(--bg-input-focus);
      }
      .jdv-entries {
        display: flex;
        flex-direction: column;
        gap: 8px;
      }
      .jdv-entry {
        display: flex;
        align-items: flex-start;
        gap: 10px;
        padding: 8px 10px;
        border-radius: 8px;
        background: var(--bg-elevated);
        border: 1px solid var(--border-hairline);
      }
      .jdv-entry__time {
        flex-shrink: 0;
        font-size: 11px;
        font-weight: 600;
        font-variant-numeric: tabular-nums;
        color: var(--accent);
        padding: 2px 6px;
        border-radius: 5px;
        background: rgba(127, 127, 127, 0.1);
      }
      .jdv-entry__text {
        flex: 1;
        font-size: 13px;
        line-height: 1.45;
        white-space: pre-wrap;
        word-break: break-word;
      }
      .jdv-row {
        display: flex;
        align-items: center;
        gap: 8px;
      }
      .jdv-row--wrap {
        flex-wrap: wrap;
      }
      .jdv-grow {
        flex: 1;
        min-width: 0;
      }
      /* Trackers grid */
      .jdv-trackers {
        display: grid;
        grid-template-columns: repeat(auto-fit, minmax(260px, 1fr));
        gap: 14px;
      }
      .jdv-list {
        display: flex;
        flex-direction: column;
        gap: 6px;
      }
      .jdv-item {
        display: flex;
        align-items: center;
        gap: 8px;
        padding: 7px 10px;
        border-radius: 8px;
        background: var(--bg-elevated);
        border: 1px solid var(--border-hairline);
        font-size: 12.5px;
      }
      .jdv-item.is-done .jdv-item__label {
        text-decoration: line-through;
        opacity: 0.6;
      }
      .jdv-item__label {
        flex: 1;
        min-width: 0;
        word-break: break-word;
      }
      .jdv-priority {
        font-size: 10px;
        font-weight: 600;
        text-transform: uppercase;
        padding: 2px 6px;
        border-radius: 999px;
      }
      .jdv-priority--high {
        background: rgba(220, 53, 69, 0.16);
        color: #e05260;
      }
      .jdv-priority--medium {
        background: rgba(230, 145, 34, 0.16);
        color: #e09122;
      }
      .jdv-priority--low {
        background: rgba(100, 149, 237, 0.16);
        color: #6495ed;
      }
      .jdv-streak {
        font-size: 11.5px;
        font-weight: 600;
        white-space: nowrap;
        padding: 2px 7px;
        border-radius: 999px;
        background: rgba(230, 126, 34, 0.14);
        color: #e67e22;
      }
      .jdv-goal {
        display: flex;
        flex-direction: column;
        gap: 6px;
        padding: 8px 10px;
        border-radius: 8px;
        background: var(--bg-elevated);
        border: 1px solid var(--border-hairline);
      }
      .jdv-goal__top {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 8px;
        font-size: 12.5px;
      }
      .jdv-goal__bar {
        height: 6px;
        border-radius: 999px;
        background: var(--bg-input);
        overflow: hidden;
      }
      .jdv-goal__fill {
        height: 100%;
        border-radius: 999px;
        background: var(--accent);
        transition: width 160ms ease;
      }
      /* History */
      .jdv-pills {
        display: flex;
        gap: 6px;
        flex-wrap: wrap;
      }
      .jdv-pill {
        padding: 4px 10px;
        border-radius: 999px;
        border: 1px solid var(--border-input);
        background: transparent;
        color: var(--fg-secondary);
        font-size: 11.5px;
        cursor: pointer;
      }
      .jdv-pill.is-active {
        background: var(--accent);
        color: var(--fg-on-accent);
        border-color: transparent;
      }
      .jdv-history-list {
        display: flex;
        flex-direction: column;
        gap: 6px;
        max-height: 280px;
        overflow-y: auto;
      }
      .jdv-history-item {
        display: flex;
        flex-direction: column;
        gap: 3px;
        padding: 8px 10px;
        border-radius: 8px;
        background: var(--bg-elevated);
        border: 1px solid var(--border-hairline);
        text-align: left;
        cursor: pointer;
        color: inherit;
        font: inherit;
      }
      .jdv-history-item:hover {
        border-color: var(--border-strong);
      }
      .jdv-history-item__meta {
        display: flex;
        justify-content: space-between;
        font-size: 11px;
        color: var(--fg-secondary);
      }
      .jdv-history-item__text {
        font-size: 12.5px;
        line-height: 1.4;
        color: var(--fg-primary);
      }
      .jdv-empty {
        font-size: 12px;
        color: var(--fg-placeholder);
        padding: 6px 0;
      }
    `;
    document.head.appendChild(style);
  }

  function extractPageContent(page, dateStr) {
    const rawText = page && page.text;
    const blocks = Array.isArray(rawText)
      ? rawText
      : rawText && Array.isArray(rawText.blocks)
        ? rawText.blocks
        : [];
    let reflection = '';
    const entries = [];
    const defaultPrompt = promptForDate(dateStr);

    for (const block of blocks) {
      if (!block || typeof block !== 'object') continue;
      const text = String(block.text || '').trim();
      if (!text) continue;
      if (block.style === 'title' && (text.includes(dateStr) || text === formatDisplayDate(dateStr))) {
        continue;
      }
      if (block.style === 'quote' && (text === defaultPrompt || REFLECTION_PROMPTS.includes(text))) {
        continue;
      }
      if (block.style === 'callout' || text.startsWith('Reflection:')) {
        reflection = text.replace(/^Reflection:\s*/i, '');
        continue;
      }
      const tsMatch = /^\[(\d{1,2}:\d{2}(?:\s?[AP]M)?)\]\s*(.*)$/i.exec(text);
      entries.push({
        id: block.id || `ent_${entries.length + 1}`,
        text: tsMatch ? tsMatch[2] : text,
        timestamp: block.timestamp || (page && page.updatedAt) || new Date().toISOString(),
        displayTime: tsMatch ? tsMatch[1] : formatTime(block.timestamp)
      });
    }
    return { reflection, entries };
  }

  function create(opts = {}) {
    injectStyles();
    const container = opts.container;
    if (!container) throw new Error('JournalDailyView.create requires a container element');

    const getApi = typeof opts.api === 'function' ? opts.api : () => window.flipbook && window.flipbook.journal;
    const onOpenJournalPage = typeof opts.onOpenJournalPage === 'function' ? opts.onOpenJournalPage : () => {};

    const initial = parseIsoDate(todayIso());
    const state = {
      selectedDate: todayIso(),
      calYear: initial.year,
      calMonth: initial.month,
      calendarMap: new Map(),
      journal: null,
      page: null,
      reflection: '',
      entries: [],
      dirty: false,
      saving: false,
      historyQuery: '',
      historyFilter: 'all',
      historyResults: [],
      historyLoaded: false
    };

    let searchTimer = null;
    let destroyed = false;

    const root = el('div', 'jdv');
    container.innerHTML = '';
    container.appendChild(root);

    async function loadCalendar() {
      const api = getApi();
      if (!api || typeof api.getCalendar !== 'function') return;
      try {
        const res = await api.getCalendar({
          year: state.calYear,
          month: state.calMonth,
          journalId: state.journal ? state.journal.id : null
        });
        const map = new Map();
        for (const day of (res && res.days) || []) {
          if (day && day.date) map.set(day.date, day);
        }
        state.calendarMap = map;
      } catch (err) {
        toast('Could not load daily calendar: ' + err.message, { kind: 'error' });
      }
    }

    async function loadDate(dateStr) {
      const targetDate = dateStr || todayIso();
      const parsed = parseIsoDate(targetDate);
      state.selectedDate = targetDate;
      state.calYear = parsed.year;
      state.calMonth = parsed.month;

      const api = getApi();
      if (!api || typeof api.getDailyEntry !== 'function') {
        render();
        return;
      }
      try {
        const res = await api.getDailyEntry({
          date: targetDate,
          journalId: state.journal ? state.journal.id : null
        });
        if (destroyed) return;
        if (res && res.journal) state.journal = res.journal;
        if (res && res.page) state.page = res.page;
        const extracted = extractPageContent(state.page, targetDate);
        state.reflection = extracted.reflection;
        state.entries = extracted.entries;
        state.dirty = false;
        await loadCalendar();
        if (!state.historyLoaded) {
          await runHistorySearch();
        }
      } catch (err) {
        toast('Could not load daily entry: ' + err.message, { kind: 'error' });
      }
      if (!destroyed) render();
    }

    async function saveDailyPage() {
      const api = getApi();
      if (!api || !state.journal || !state.page || state.saving) return;
      state.saving = true;
      render();
      try {
        const blocks = [
          { style: 'title', text: formatDisplayDate(state.selectedDate) },
          { style: 'quote', text: promptForDate(state.selectedDate) }
        ];
        if (state.reflection.trim()) {
          blocks.push({ style: 'callout', text: state.reflection.trim() });
        }
        for (const entry of state.entries) {
          if (!entry.text.trim()) continue;
          const timeLabel = entry.displayTime || formatTime(entry.timestamp) || formatTime(new Date());
          blocks.push({
            style: 'body',
            text: `[${timeLabel}] ${entry.text.trim()}`,
            timestamp: entry.timestamp || new Date().toISOString()
          });
        }
        const updated = await api.updatePage(state.journal.id, state.page.number, { text: blocks });
        if (updated && updated.page) state.page = updated.page;
        state.dirty = false;
        await loadCalendar();
        toast('Daily page saved');
      } catch (err) {
        toast('Could not save daily page: ' + err.message, { kind: 'error' });
      } finally {
        state.saving = false;
        if (!destroyed) render();
      }
    }

    function addTimestampedEntry(text) {
      const trimmed = String(text || '').trim();
      if (!trimmed) return;
      const nowIso = new Date().toISOString();
      state.entries.push({
        id: `ent_${Date.now()}`,
        text: trimmed,
        timestamp: nowIso,
        displayTime: formatTime(nowIso)
      });
      state.dirty = true;
      render();
    }

    async function handleAddTask(text, priority) {
      const trimmed = String(text || '').trim();
      const api = getApi();
      if (!trimmed || !api || !state.journal || !state.page) return;
      try {
        const res = await api.addTask({
          journalId: state.journal.id,
          page: state.page.number,
          text: trimmed,
          priority: priority || 'medium'
        });
        if (res && res.page) state.page = res.page;
        else await loadDate(state.selectedDate);
        await loadCalendar();
        render();
      } catch (err) {
        toast('Could not add task: ' + err.message, { kind: 'error' });
      }
    }

    async function handleToggleTask(task) {
      const api = getApi();
      if (!api || !state.journal || !state.page || !task) return;
      try {
        const res = await api.toggleTask({
          journalId: state.journal.id,
          page: state.page.number,
          taskId: task.id,
          done: !task.done
        });
        if (res && res.page) state.page = res.page;
        else await loadDate(state.selectedDate);
        await loadCalendar();
        render();
      } catch (err) {
        toast('Could not update task: ' + err.message, { kind: 'error' });
      }
    }

    async function handleTrackHabit({ habitId = null, name = '', completed = true }) {
      const api = getApi();
      if (!api || !state.journal || !state.page) return;
      try {
        const res = await api.trackHabit({
          journalId: state.journal.id,
          page: state.page.number,
          habitId,
          name,
          date: state.selectedDate,
          completed
        });
        if (res && res.page) state.page = res.page;
        else await loadDate(state.selectedDate);
        await loadCalendar();
        render();
      } catch (err) {
        toast('Could not update habit: ' + err.message, { kind: 'error' });
      }
    }

    async function handleAddGoal(title, target, unit) {
      const trimmed = String(title || '').trim();
      const api = getApi();
      if (!trimmed || !api || !state.journal || !state.page) return;
      try {
        const res = await api.addGoal({
          journalId: state.journal.id,
          page: state.page.number,
          title: trimmed,
          target: Math.max(1, Number(target) || 1),
          unit: String(unit || '').trim()
        });
        if (res && res.page) state.page = res.page;
        else await loadDate(state.selectedDate);
        render();
      } catch (err) {
        toast('Could not add goal: ' + err.message, { kind: 'error' });
      }
    }

    async function handleUpdateGoal(goal, progress, done) {
      const api = getApi();
      if (!api || !state.journal || !state.page || !goal) return;
      try {
        const res = await api.updateGoal({
          journalId: state.journal.id,
          page: state.page.number,
          goalId: goal.id,
          progress,
          done
        });
        if (res && res.page) state.page = res.page;
        else await loadDate(state.selectedDate);
        render();
      } catch (err) {
        toast('Could not update goal: ' + err.message, { kind: 'error' });
      }
    }

    async function runHistorySearch() {
      const api = getApi();
      if (!api || typeof api.searchHistory !== 'function') return;
      try {
        const res = await api.searchHistory({
          query: state.historyQuery,
          onlyTasks: state.historyFilter === 'tasks',
          onlyHabits: state.historyFilter === 'habits'
        });
        state.historyResults = Array.isArray(res) ? res : (res && Array.isArray(res.results) ? res.results : []);
        state.historyLoaded = true;
      } catch (err) {
        toast('History search failed: ' + err.message, { kind: 'error' });
      }
      if (!destroyed) render();
    }

    function shiftMonth(delta) {
      let month = state.calMonth + delta;
      let year = state.calYear;
      if (month < 1) {
        month = 12;
        year -= 1;
      } else if (month > 12) {
        month = 1;
        year += 1;
      }
      state.calYear = year;
      state.calMonth = month;
      void loadCalendar().then(() => {
        if (!destroyed) render();
      });
    }

    function renderCalendar() {
      const card = el('section', 'jdv-card');
      const head = el('div', 'jdv-cal__nav');
      const prevBtn = button('‹', 'jbtn jbtn--small jbtn--icon', () => shiftMonth(-1));
      prevBtn.title = 'Previous month';
      const title = el('div', 'jdv-cal__month', `${MONTHS[state.calMonth - 1]} ${state.calYear}`);
      const nextBtn = button('›', 'jbtn jbtn--small jbtn--icon', () => shiftMonth(1));
      nextBtn.title = 'Next month';
      const todayBtn = button('Today', 'jbtn jbtn--small jbtn--quiet', () => {
        void loadDate(todayIso());
      });

      const leftNav = el('div', 'jdv-row');
      leftNav.append(prevBtn, title, nextBtn);
      head.append(leftNav, todayBtn);

      const weekdays = el('div', 'jdv-cal__weekdays');
      for (const wd of WEEKDAYS) {
        weekdays.appendChild(el('div', null, wd));
      }

      const daysGrid = el('div', 'jdv-cal__days');
      const firstDay = new Date(state.calYear, state.calMonth - 1, 1).getDay();
      const daysInMonth = new Date(state.calYear, state.calMonth, 0).getDate();
      const prevMonthDays = new Date(state.calYear, state.calMonth - 1, 0).getDate();
      const today = todayIso();

      const totalCells = Math.ceil((firstDay + daysInMonth) / 7) * 7;
      for (let i = 0; i < totalCells; i += 1) {
        let cellYear = state.calYear;
        let cellMonth = state.calMonth;
        let cellDay;
        let outside = false;

        if (i < firstDay) {
          outside = true;
          cellDay = prevMonthDays - firstDay + i + 1;
          cellMonth -= 1;
          if (cellMonth < 1) {
            cellMonth = 12;
            cellYear -= 1;
          }
        } else if (i >= firstDay + daysInMonth) {
          outside = true;
          cellDay = i - firstDay - daysInMonth + 1;
          cellMonth += 1;
          if (cellMonth > 12) {
            cellMonth = 1;
            cellYear += 1;
          }
        } else {
          cellDay = i - firstDay + 1;
        }

        const dateStr = toIsoDate(cellYear, cellMonth, cellDay);
        const info = state.calendarMap.get(dateStr) || null;
        const cell = el('button', 'jdv-cal__cell');
        cell.type = 'button';
        cell.dataset.date = dateStr;
        if (outside) cell.classList.add('is-outside');
        if (dateStr === today) cell.classList.add('is-today');
        if (dateStr === state.selectedDate) cell.classList.add('is-selected');

        cell.appendChild(el('span', 'jdv-cal__num', String(cellDay)));
        const indicators = el('div', 'jdv-cal__indicators');
        if (info && info.hasEntry) {
          const dot = el('span', 'jdv-cal__dot');
          dot.title = info.excerpt || 'Has journal entry';
          indicators.appendChild(dot);
        }
        if (info && info.taskCount > 0) {
          const badge = el('span', 'jdv-cal__badge', `${info.doneCount || 0}/${info.taskCount}`);
          badge.title = `${info.doneCount || 0} of ${info.taskCount} tasks done`;
          indicators.appendChild(badge);
        }
        if (info && info.habitCount > 0) {
          const habitDot = el('span', 'jdv-cal__habit');
          habitDot.title = `${info.habitCount} habit(s) tracked`;
          indicators.appendChild(habitDot);
        }
        cell.appendChild(indicators);
        cell.addEventListener('click', () => {
          void loadDate(dateStr);
        });
        daysGrid.appendChild(cell);
      }

      card.append(head, weekdays, daysGrid);
      return card;
    }

    function renderHistory() {
      const card = el('section', 'jdv-card');
      const head = el('div', 'jdv-card__head');
      head.append(el('h3', 'jdv-card__title', 'Journal History'), el('span', 'jdv-card__sub', `${state.historyResults.length} items`));

      const searchInput = el('input', 'jfield__input');
      searchInput.type = 'search';
      searchInput.placeholder = 'Search entries, tasks, habits...';
      searchInput.value = state.historyQuery;
      searchInput.addEventListener('input', () => {
        state.historyQuery = searchInput.value;
        clearTimeout(searchTimer);
        searchTimer = setTimeout(() => {
          void runHistorySearch();
        }, 220);
      });
      searchInput.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') {
          clearTimeout(searchTimer);
          void runHistorySearch();
        }
      });

      const pills = el('div', 'jdv-pills');
      for (const opt of [
        { id: 'all', label: 'All' },
        { id: 'tasks', label: 'Tasks' },
        { id: 'habits', label: 'Habits' }
      ]) {
        const pill = button(opt.label, `jdv-pill${state.historyFilter === opt.id ? ' is-active' : ''}`, () => {
          state.historyFilter = opt.id;
          void runHistorySearch();
        });
        pills.appendChild(pill);
      }

      const list = el('div', 'jdv-history-list');
      if (!state.historyResults.length) {
        list.appendChild(el('div', 'jdv-empty', 'No matching history found.'));
      } else {
        for (const item of state.historyResults.slice(0, 40)) {
          const row = el('button', 'jdv-history-item');
          row.type = 'button';
          const meta = el('div', 'jdv-history-item__meta');
          meta.append(
            el('span', null, item.date || 'Undated'),
            el('span', null, item.type || item.kind || 'entry')
          );
          const text = el('div', 'jdv-history-item__text', item.text || item.excerpt || item.title || item.name || '');
          row.append(meta, text);
          row.addEventListener('click', () => {
            if (item.date) {
              void loadDate(item.date);
            } else if (item.journalId && item.pageNumber) {
              onOpenJournalPage(item.journalId, item.pageNumber);
            }
          });
          list.appendChild(row);
        }
      }

      card.append(head, searchInput, pills, list);
      return card;
    }

    function renderReflectionEditor() {
      const card = el('section', 'jdv-card');
      const head = el('div', 'jdv-card__head');
      const titleWrap = el('div');
      titleWrap.append(
        el('h3', 'jdv-card__title', formatDisplayDate(state.selectedDate)),
        el('div', 'jdv-card__sub', state.page ? `Page ${state.page.number} · ${state.dirty ? 'Unsaved changes' : 'Synced'}` : 'Loading...')
      );
      const saveBtn = button(state.saving ? 'Saving...' : 'Save Daily Page', 'jbtn jbtn--primary jbtn--small', () => {
        void saveDailyPage();
      });
      saveBtn.disabled = state.saving || !state.page;
      head.append(titleWrap, saveBtn);

      const promptBox = el('div', 'jdv-prompt', promptForDate(state.selectedDate));

      const reflectionInput = el('textarea', 'jdv-textarea');
      reflectionInput.placeholder = 'Write your daily reflection...';
      reflectionInput.value = state.reflection;
      reflectionInput.addEventListener('input', () => {
        state.reflection = reflectionInput.value;
        state.dirty = true;
      });

      const entriesWrap = el('div', 'jdv-entries');
      if (state.entries.length) {
        for (let i = 0; i < state.entries.length; i += 1) {
          const entry = state.entries[i];
          const row = el('div', 'jdv-entry');
          row.appendChild(el('span', 'jdv-entry__time', entry.displayTime || formatTime(entry.timestamp) || '--:--'));
          row.appendChild(el('div', 'jdv-entry__text', entry.text));
          const delBtn = button('×', 'jbtn jbtn--small jbtn--quiet', () => {
            state.entries.splice(i, 1);
            state.dirty = true;
            render();
          });
          delBtn.title = 'Remove entry';
          row.appendChild(delBtn);
          entriesWrap.appendChild(row);
        }
      } else {
        entriesWrap.appendChild(el('div', 'jdv-empty', 'No timestamped entries yet for this day.'));
      }

      const addRow = el('div', 'jdv-row');
      const entryInput = el('input', 'jfield__input jdv-grow');
      entryInput.type = 'text';
      entryInput.placeholder = 'Log a timestamped note...';
      const submitEntry = () => {
        if (!entryInput.value.trim()) return;
        addTimestampedEntry(entryInput.value);
      };
      entryInput.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') submitEntry();
      });
      const addEntryBtn = button('+ Add Entry', 'jbtn jbtn--small', submitEntry);
      addRow.append(entryInput, addEntryBtn);

      card.append(head, promptBox, reflectionInput, entriesWrap, addRow);
      return card;
    }

    function renderTasksCard() {
      const card = el('section', 'jdv-card');
      const tasks = (state.page && Array.isArray(state.page.tasks)) ? state.page.tasks : [];
      const doneCount = tasks.filter((t) => t.done).length;

      const head = el('div', 'jdv-card__head');
      head.append(el('h3', 'jdv-card__title', 'Tasks'), el('span', 'jdv-card__sub', `${doneCount}/${tasks.length} done`));

      const addRow = el('div', 'jdv-row');
      const taskInput = el('input', 'jfield__input jdv-grow');
      taskInput.type = 'text';
      taskInput.placeholder = 'Add a task...';

      const prioSelect = el('select', 'jfield__input');
      for (const p of ['low', 'medium', 'high']) {
        const option = el('option', null, p[0].toUpperCase() + p.slice(1));
        option.value = p;
        if (p === 'medium') option.selected = true;
        prioSelect.appendChild(option);
      }

      const submitTask = () => {
        const val = taskInput.value.trim();
        if (!val) return;
        taskInput.value = '';
        void handleAddTask(val, prioSelect.value);
      };
      taskInput.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') submitTask();
      });
      const addBtn = button('Add', 'jbtn jbtn--small', submitTask);
      addRow.append(taskInput, prioSelect, addBtn);

      const list = el('div', 'jdv-list');
      if (!tasks.length) {
        list.appendChild(el('div', 'jdv-empty', 'No tasks for this day.'));
      } else {
        for (const task of tasks) {
          const item = el('div', `jdv-item${task.done ? ' is-done' : ''}`);
          const cb = document.createElement('input');
          cb.type = 'checkbox';
          cb.checked = Boolean(task.done);
          cb.addEventListener('change', () => {
            void handleToggleTask(task);
          });
          const label = el('span', 'jdv-item__label', task.text);
          const prio = task.priority || 'medium';
          const badge = el('span', `jdv-priority jdv-priority--${prio}`, prio);
          item.append(cb, label, badge);
          list.appendChild(item);
        }
      }

      card.append(head, addRow, list);
      return card;
    }

    function renderHabitsCard() {
      const card = el('section', 'jdv-card');
      const habits = (state.page && Array.isArray(state.page.habits)) ? state.page.habits : [];

      const head = el('div', 'jdv-card__head');
      head.append(el('h3', 'jdv-card__title', 'Habits'), el('span', 'jdv-card__sub', `${habits.length} tracked`));

      const addRow = el('div', 'jdv-row');
      const habitInput = el('input', 'jfield__input jdv-grow');
      habitInput.type = 'text';
      habitInput.placeholder = 'New daily habit...';
      const submitHabit = () => {
        const val = habitInput.value.trim();
        if (!val) return;
        habitInput.value = '';
        void handleTrackHabit({ name: val, completed: true });
      };
      habitInput.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') submitHabit();
      });
      addRow.append(habitInput, button('Add', 'jbtn jbtn--small', submitHabit));

      const list = el('div', 'jdv-list');
      if (!habits.length) {
        list.appendChild(el('div', 'jdv-empty', 'No habits yet. Add one above.'));
      } else {
        for (const habit of habits) {
          const completedDates = Array.isArray(habit.completedDates) ? habit.completedDates : [];
          const isCompleted = completedDates.includes(state.selectedDate);
          const streak = Number(habit.streak) || 0;

          const item = el('div', `jdv-item${isCompleted ? ' is-done' : ''}`);
          const cb = document.createElement('input');
          cb.type = 'checkbox';
          cb.checked = isCompleted;
          cb.addEventListener('change', () => {
            void handleTrackHabit({ habitId: habit.id, name: habit.name, completed: !isCompleted });
          });
          const label = el('span', 'jdv-item__label', habit.name);
          const streakBadge = el('span', 'jdv-streak', `🔥 ${streak} ${streak === 1 ? 'day' : 'days'}`);
          item.append(cb, label, streakBadge);
          list.appendChild(item);
        }
      }

      card.append(head, addRow, list);
      return card;
    }

    function renderGoalsCard() {
      const card = el('section', 'jdv-card');
      const goals = (state.page && Array.isArray(state.page.goals)) ? state.page.goals : [];

      const head = el('div', 'jdv-card__head');
      head.append(el('h3', 'jdv-card__title', 'Daily Goals'), el('span', 'jdv-card__sub', `${goals.filter((g) => g.done).length}/${goals.length} achieved`));

      const addRow = el('div', 'jdv-row jdv-row--wrap');
      const goalInput = el('input', 'jfield__input jdv-grow');
      goalInput.type = 'text';
      goalInput.placeholder = 'Add goal...';
      const targetInput = el('input', 'jfield__input');
      targetInput.type = 'number';
      targetInput.min = '1';
      targetInput.value = '1';
      targetInput.style.width = '64px';
      targetInput.title = 'Target';
      const unitInput = el('input', 'jfield__input');
      unitInput.type = 'text';
      unitInput.placeholder = 'unit';
      unitInput.style.width = '72px';

      const submitGoal = () => {
        const val = goalInput.value.trim();
        if (!val) return;
        const t = targetInput.value;
        const u = unitInput.value;
        goalInput.value = '';
        unitInput.value = '';
        void handleAddGoal(val, t, u);
      };
      goalInput.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') submitGoal();
      });
      addRow.append(goalInput, targetInput, unitInput, button('Add', 'jbtn jbtn--small', submitGoal));

      const list = el('div', 'jdv-list');
      if (!goals.length) {
        list.appendChild(el('div', 'jdv-empty', 'No daily goals set.'));
      } else {
        for (const goal of goals) {
          const target = Math.max(1, Number(goal.target) || 1);
          const progress = Math.max(0, Number(goal.progress) || 0);
          const pct = Math.min(100, Math.round((progress / target) * 100));

          const box = el('div', 'jdv-goal');
          const top = el('div', 'jdv-goal__top');
          const title = el('span', null, `${goal.done ? '✓ ' : ''}${goal.title}`);
          const controls = el('div', 'jdv-row');
          const stat = el('span', 'jdv-card__sub', `${progress}/${target}${goal.unit ? ' ' + goal.unit : ''}`);
          const decBtn = button('−', 'jbtn jbtn--small jbtn--quiet', () => {
            const next = Math.max(0, progress - 1);
            void handleUpdateGoal(goal, next, next >= target);
          });
          const incBtn = button('+', 'jbtn jbtn--small', () => {
            const next = Math.min(target, progress + 1);
            void handleUpdateGoal(goal, next, next >= target);
          });
          controls.append(stat, decBtn, incBtn);
          top.append(title, controls);

          const bar = el('div', 'jdv-goal__bar');
          const fill = el('div', 'jdv-goal__fill');
          fill.style.width = `${pct}%`;
          bar.appendChild(fill);

          box.append(top, bar);
          list.appendChild(box);
        }
      }

      card.append(head, addRow, list);
      return card;
    }

    function render() {
      root.innerHTML = '';

      const topbar = el('div', 'jdv__topbar');
      const titleBox = el('div', 'jdv__topbar-title');
      titleBox.append(el('h2', null, 'Daily Journal'), el('span', 'jdv__date-pill', state.selectedDate));

      const actions = el('div', 'jdv__topbar-actions');
      if (state.journal && state.page) {
        actions.appendChild(
          button('Open in Reader', 'jbtn jbtn--small', () => {
            onOpenJournalPage(state.journal.id, state.page.number);
          })
        );
      }
      actions.appendChild(
        button('Refresh', 'jbtn jbtn--small jbtn--quiet', () => {
          void loadDate(state.selectedDate);
        })
      );
      topbar.append(titleBox, actions);

      const grid = el('div', 'jdv__grid');
      const sidebar = el('aside', 'jdv__sidebar');
      sidebar.append(renderCalendar(), renderHistory());

      const main = el('div', 'jdv__main');
      main.append(renderReflectionEditor());
      const trackers = el('div', 'jdv-trackers');
      trackers.append(renderTasksCard(), renderHabitsCard(), renderGoalsCard());
      main.append(trackers);

      grid.append(sidebar, main);
      root.append(topbar, grid);
    }

    // Initial load
    void loadDate(state.selectedDate);

    return {
      refresh: () => loadDate(state.selectedDate),
      loadDate,
      getState: () => ({ ...state }),
      destroy: () => {
        destroyed = true;
        clearTimeout(searchTimer);
        container.innerHTML = '';
      }
    };
  }

  window.JournalDailyView = { create };
})();
