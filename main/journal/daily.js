/* ============================================================================
   Daily Journal & Habit/Task/Goal Engine.

   Manages daily-journal entries, calendar summaries, tasks, goals, habit
   streaks, and searchable history on top of `journalStore`.
   ========================================================================== */

'use strict';

const schema = require('./schema');

const PRIORITIES = new Set(['low', 'medium', 'high']);

function todayIsoDate() {
  return new Date().toISOString().slice(0, 10);
}

function normalizeDate(input, fallbackToday = true) {
  if (input == null || input === '') {
    return fallbackToday ? todayIsoDate() : null;
  }
  const s = String(input).trim().slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) {
    throw new Error(`Invalid date format (expected YYYY-MM-DD): ${input}`);
  }
  return s;
}

function prevIsoDate(dateStr) {
  const [y, m, d] = dateStr.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d - 1)).toISOString().slice(0, 10);
}

function computeStreak(completedDates) {
  if (!Array.isArray(completedDates) || !completedDates.length) return 0;
  const set = new Set(completedDates);
  const sorted = Array.from(set).sort();
  let cursor = sorted[sorted.length - 1];
  let streak = 0;
  while (set.has(cursor)) {
    streak += 1;
    cursor = prevIsoDate(cursor);
  }
  return streak;
}

function buildDailyPage(date, nowIso) {
  const timeLabel = nowIso.slice(11, 16);
  return {
    date,
    createdAt: nowIso,
    updatedAt: nowIso,
    decorations: { header: date, showDate: true },
    text: [
      {
        id: schema.newId('txt'),
        style: 'heading',
        text: `Daily Entry — ${date}`,
        timestamp: nowIso
      },
      {
        id: schema.newId('txt'),
        style: 'callout',
        calloutTone: 'note',
        text: 'Reflection: What mattered most today? What did I learn, and what is my focus tomorrow?',
        timestamp: nowIso
      },
      {
        id: schema.newId('txt'),
        style: 'body',
        text: `[${timeLabel}] `,
        timestamp: nowIso
      }
    ],
    tasks: [],
    habits: [],
    goals: []
  };
}

function extractExcerpt(page) {
  const blocks = Array.isArray(page.text) ? page.text : [];
  const preferred = blocks.find(
    (b) => b.style === 'body' && b.text && b.text.trim()
  ) || blocks.find(
    (b) => b.style !== 'heading' && b.text && b.text.trim()
  ) || blocks[0];
  if (!preferred || !preferred.text) return '';
  return preferred.text.replace(/\s+/g, ' ').trim().slice(0, 140);
}

function createJournalDaily({ journalStore, logger = () => {} } = {}) {
  if (!journalStore) throw new Error('createJournalDaily needs a journalStore');

  function getJournalOrThrow(journalId) {
    const journal = journalStore.get(journalId);
    if (!journal) throw new Error('journal not found');
    return journal;
  }

  function resolvePage(journal, page) {
    const raw = typeof page === 'object' && page !== null ? page.number : page;
    const pageNumber = Math.round(Number(raw));
    if (!Number.isFinite(pageNumber) || pageNumber < 1 || pageNumber > journal.pages.length) {
      throw new Error('page out of range');
    }
    return { pageNumber, pageIndex: pageNumber - 1, currentPage: journal.pages[pageNumber - 1] };
  }

  function findDailyJournal() {
    const summaries = journalStore.list();
    for (const summary of summaries) {
      if (summary.notebookType === 'daily') {
        const doc = journalStore.get(summary.id);
        if (doc) return doc;
      }
    }
    // Fallback if index summary does not yet carry notebookType.
    for (const summary of summaries) {
      const doc = journalStore.get(summary.id);
      if (doc && doc.notebookType === 'daily') return doc;
    }
    return null;
  }

  // ---------------------------- 1. Daily Entry ------------------------------

  function getDailyEntry({ date = null, journalId = null } = {}) {
    const targetDate = normalizeDate(date, true);
    const nowIso = new Date().toISOString();

    let journal = journalId ? getJournalOrThrow(journalId) : findDailyJournal();
    if (!journal) {
      journal = journalStore.create({
        title: 'Daily Journal',
        subtitle: 'Daily reflections, tasks, goals & habits',
        notebookType: 'daily',
        paper: { type: 'ruled' },
        pages: [buildDailyPage(targetDate, nowIso)]
      });
      logger('daily:created-journal', { journalId: journal.id, date: targetDate });
      return { ok: true, journal, page: journal.pages[0], date: targetDate };
    }

    const existing = journal.pages.find((p) => p.date === targetDate);
    if (existing) {
      return { ok: true, journal, page: existing, date: targetDate };
    }

    const nextPages = journal.pages.concat([buildDailyPage(targetDate, nowIso)]);
    const updated = journalStore.update(journal.id, { pages: nextPages });
    const createdPage = updated.pages.find((p) => p.date === targetDate) || updated.pages[updated.pages.length - 1];
    logger('daily:appended-page', { journalId: updated.id, page: createdPage.number, date: targetDate });
    return { ok: true, journal: updated, page: createdPage, date: targetDate };
  }

  // ---------------------------- 2. Calendar ---------------------------------

  function getCalendar({ year = null, month = null, journalId = null } = {}) {
    const now = new Date();
    const resolvedYear = year == null ? now.getUTCFullYear() : Math.round(Number(year));
    const resolvedMonth = month == null ? now.getUTCMonth() + 1 : Math.round(Number(month));
    if (!Number.isFinite(resolvedYear) || resolvedYear < 1900 || resolvedYear > 2200) {
      throw new Error(`Invalid year: ${year}`);
    }
    if (!Number.isFinite(resolvedMonth) || resolvedMonth < 1 || resolvedMonth > 12) {
      throw new Error(`Invalid month (1-12): ${month}`);
    }

    const monthPrefix = `${String(resolvedYear).padStart(4, '0')}-${String(resolvedMonth).padStart(2, '0')}-`;
    const journals = journalId
      ? [getJournalOrThrow(journalId)]
      : journalStore.list().map((s) => journalStore.get(s.id)).filter(Boolean);

    const days = [];
    for (const journal of journals) {
      for (const page of journal.pages) {
        if (!page.date || !page.date.startsWith(monthPrefix)) continue;
        const tasks = Array.isArray(page.tasks) ? page.tasks : [];
        const habits = Array.isArray(page.habits) ? page.habits : [];
        const goals = Array.isArray(page.goals) ? page.goals : [];
        const textBlocks = Array.isArray(page.text) ? page.text : [];
        const strokes = Array.isArray(page.strokes) ? page.strokes : [];
        const stickyNotes = Array.isArray(page.stickyNotes) ? page.stickyNotes : [];

        const hasEntry = Boolean(textBlocks.length || strokes.length || goals.length || stickyNotes.length);
        const taskCount = tasks.length;
        const doneCount = tasks.filter((t) => Boolean(t.done)).length;
        const habitCount = habits.length;

        if (!hasEntry && taskCount === 0 && habitCount === 0) continue;

        days.push({
          date: page.date,
          hasEntry,
          journalId: journal.id,
          pageNumber: page.number,
          taskCount,
          doneCount,
          habitCount,
          excerpt: extractExcerpt(page)
        });
      }
    }

    days.sort((a, b) => a.date.localeCompare(b.date) || a.journalId.localeCompare(b.journalId));
    return { ok: true, year: resolvedYear, month: resolvedMonth, days };
  }

  // ---------------------------- 3. Tasks & Goals ----------------------------

  function addTask({ journalId, page, text, priority = 'medium', dueDate = null, habitId = null } = {}) {
    const cleanText = String(text || '').trim();
    if (!cleanText) throw new Error('task text is required');

    const journal = getJournalOrThrow(journalId);
    const { pageNumber, currentPage } = resolvePage(journal, page);
    const nowIso = new Date().toISOString();

    const task = {
      id: schema.newId('tsk'),
      text: cleanText,
      done: false,
      priority: PRIORITIES.has(priority) ? priority : 'medium',
      dueDate: dueDate ? normalizeDate(dueDate, false) : null,
      habitId: habitId ? String(habitId) : null,
      createdAt: nowIso,
      completedAt: null
    };

    const nextTasks = [...(Array.isArray(currentPage.tasks) ? currentPage.tasks : []), task];
    const updatedPage = journalStore.updatePage(journal.id, pageNumber, {
      tasks: nextTasks,
      updatedAt: nowIso
    });
    const persistedTask = (updatedPage.tasks || []).find((t) => t.id === task.id) || task;
    return { ok: true, task: persistedTask, page: updatedPage };
  }

  function toggleTask({ journalId, page, taskId, done } = {}) {
    if (!taskId) throw new Error('taskId is required');
    const journal = getJournalOrThrow(journalId);
    const { pageNumber, currentPage } = resolvePage(journal, page);
    const tasks = Array.isArray(currentPage.tasks) ? currentPage.tasks : [];
    const idx = tasks.findIndex((t) => t.id === taskId);
    if (idx === -1) throw new Error('task not found');

    const nowIso = new Date().toISOString();
    const existing = tasks[idx];
    const nextDone = done === undefined ? !existing.done : Boolean(done);
    const nextTask = {
      ...existing,
      done: nextDone,
      completedAt: nextDone ? nowIso : null
    };
    const nextTasks = tasks.slice();
    nextTasks[idx] = nextTask;

    const updatedPage = journalStore.updatePage(journal.id, pageNumber, {
      tasks: nextTasks,
      updatedAt: nowIso
    });
    const persistedTask = (updatedPage.tasks || []).find((t) => t.id === taskId) || nextTask;
    return { ok: true, task: persistedTask, page: updatedPage };
  }

  function addGoal({ journalId, page, title, target = 1, unit = '' } = {}) {
    const cleanTitle = String(title || '').trim();
    if (!cleanTitle) throw new Error('goal title is required');

    const journal = getJournalOrThrow(journalId);
    const { pageNumber, currentPage } = resolvePage(journal, page);
    const nowIso = new Date().toISOString();
    const numTarget = Number(target);
    const resolvedTarget = Number.isFinite(numTarget) && numTarget > 0 ? numTarget : 1;

    const goal = {
      id: schema.newId('gol'),
      title: cleanTitle,
      progress: 0,
      target: resolvedTarget,
      unit: unit ? String(unit).trim() : '',
      done: false,
      createdAt: nowIso
    };

    const nextGoals = [...(Array.isArray(currentPage.goals) ? currentPage.goals : []), goal];
    const updatedPage = journalStore.updatePage(journal.id, pageNumber, {
      goals: nextGoals,
      updatedAt: nowIso
    });
    const persistedGoal = (updatedPage.goals || []).find((g) => g.id === goal.id) || goal;
    return { ok: true, goal: persistedGoal, page: updatedPage };
  }

  function updateGoal({ journalId, page, goalId, progress, done } = {}) {
    if (!goalId) throw new Error('goalId is required');
    const journal = getJournalOrThrow(journalId);
    const { pageNumber, currentPage } = resolvePage(journal, page);
    const goals = Array.isArray(currentPage.goals) ? currentPage.goals : [];
    const idx = goals.findIndex((g) => g.id === goalId);
    if (idx === -1) throw new Error('goal not found');

    const nowIso = new Date().toISOString();
    const existing = goals[idx];
    let nextProgress = existing.progress;
    if (progress !== undefined) {
      const n = Number(progress);
      if (Number.isFinite(n)) nextProgress = Math.max(0, n);
    }
    const nextDone = done !== undefined
      ? Boolean(done)
      : (progress !== undefined ? nextProgress >= existing.target : Boolean(existing.done));

    const nextGoal = {
      ...existing,
      progress: nextProgress,
      done: nextDone
    };
    const nextGoals = goals.slice();
    nextGoals[idx] = nextGoal;

    const updatedPage = journalStore.updatePage(journal.id, pageNumber, {
      goals: nextGoals,
      updatedAt: nowIso
    });
    const persistedGoal = (updatedPage.goals || []).find((g) => g.id === goalId) || nextGoal;
    return { ok: true, goal: persistedGoal, page: updatedPage };
  }

  // ---------------------------- 4. Habits & Streaks -------------------------

  function trackHabit({ journalId, page, habitId = null, name = '', date = null, completed = true } = {}) {
    const journal = getJournalOrThrow(journalId);
    const { pageNumber, currentPage } = resolvePage(journal, page);
    const targetDate = normalizeDate(date || currentPage.date, true);
    const nowIso = new Date().toISOString();
    const habits = Array.isArray(currentPage.habits) ? currentPage.habits.slice() : [];

    const cleanName = String(name || '').trim();
    let idx = -1;
    if (habitId) {
      idx = habits.findIndex((h) => h.id === habitId);
    } else if (cleanName) {
      idx = habits.findIndex((h) => h.name.toLowerCase() === cleanName.toLowerCase());
    }

    let habit;
    if (idx === -1) {
      if (!cleanName && !habitId) throw new Error('habit name or habitId is required');
      habit = {
        id: habitId ? String(habitId) : schema.newId('hab'),
        name: cleanName || 'Habit',
        target: 1,
        unit: '',
        completedDates: [],
        streak: 0,
        createdAt: nowIso
      };
      idx = habits.length;
      habits.push(habit);
    } else {
      habit = { ...habits[idx] };
    }

    const dateSet = new Set(Array.isArray(habit.completedDates) ? habit.completedDates : []);
    if (completed) dateSet.add(targetDate);
    else dateSet.delete(targetDate);

    const completedDates = Array.from(dateSet).sort();
    const streak = computeStreak(completedDates);
    const nextHabit = {
      ...habit,
      name: cleanName || habit.name,
      completedDates,
      streak
    };
    habits[idx] = nextHabit;

    const updatedPage = journalStore.updatePage(journal.id, pageNumber, {
      habits,
      updatedAt: nowIso
    });
    const persistedHabit = (updatedPage.habits || []).find((h) => h.id === nextHabit.id) || nextHabit;
    return { ok: true, habit: persistedHabit, page: updatedPage };
  }

  // ---------------------------- 5. Search History ---------------------------

  function searchHistory({ query = '', from = null, to = null, onlyTasks = false, onlyHabits = false } = {}) {
    const needle = String(query || '').trim().toLowerCase();
    const fromDate = from ? normalizeDate(from, false) : null;
    const toDate = to ? normalizeDate(to, false) : null;

    const includeEntries = !onlyTasks && !onlyHabits;
    const includeGoals = !onlyTasks && !onlyHabits;
    const includeTasks = onlyTasks || !onlyHabits;
    const includeHabits = onlyHabits || !onlyTasks;

    const results = [];
    const journals = journalStore.list().map((s) => journalStore.get(s.id)).filter(Boolean);

    for (const journal of journals) {
      for (const page of journal.pages) {
        const pageDate = page.date || (page.createdAt ? String(page.createdAt).slice(0, 10) : null);
        if (fromDate && (!pageDate || pageDate < fromDate)) continue;
        if (toDate && (!pageDate || pageDate > toDate)) continue;

        const fallbackTs = page.updatedAt || page.createdAt || journal.updatedAt;

        if (includeEntries) {
          for (const block of Array.isArray(page.text) ? page.text : []) {
            if (!block.text) continue;
            if (needle && !block.text.toLowerCase().includes(needle)) continue;
            results.push({
              type: 'entry',
              journalId: journal.id,
              journalTitle: journal.title,
              pageNumber: page.number,
              date: pageDate,
              id: block.id,
              style: block.style,
              text: block.text,
              timestamp: block.timestamp || fallbackTs
            });
          }
        }

        if (includeTasks) {
          for (const task of Array.isArray(page.tasks) ? page.tasks : []) {
            if (needle && !String(task.text || '').toLowerCase().includes(needle)) continue;
            results.push({
              type: 'task',
              journalId: journal.id,
              journalTitle: journal.title,
              pageNumber: page.number,
              date: pageDate,
              id: task.id,
              text: task.text,
              done: Boolean(task.done),
              priority: task.priority,
              dueDate: task.dueDate || null,
              habitId: task.habitId || null,
              timestamp: task.completedAt || task.createdAt || fallbackTs
            });
          }
        }

        if (includeGoals) {
          for (const goal of Array.isArray(page.goals) ? page.goals : []) {
            const hay = `${goal.title || ''} ${goal.unit || ''}`.toLowerCase();
            if (needle && !hay.includes(needle)) continue;
            results.push({
              type: 'goal',
              journalId: journal.id,
              journalTitle: journal.title,
              pageNumber: page.number,
              date: pageDate,
              id: goal.id,
              title: goal.title,
              progress: goal.progress,
              target: goal.target,
              unit: goal.unit || '',
              done: Boolean(goal.done),
              timestamp: goal.createdAt || fallbackTs
            });
          }
        }

        if (includeHabits) {
          for (const habit of Array.isArray(page.habits) ? page.habits : []) {
            const hay = `${habit.name || ''} ${habit.unit || ''}`.toLowerCase();
            if (needle && !hay.includes(needle)) continue;
            results.push({
              type: 'habit',
              journalId: journal.id,
              journalTitle: journal.title,
              pageNumber: page.number,
              date: pageDate,
              id: habit.id,
              name: habit.name,
              streak: habit.streak || 0,
              completedDates: Array.isArray(habit.completedDates) ? habit.completedDates : [],
              timestamp: habit.createdAt || fallbackTs
            });
          }
        }
      }
    }

    results.sort((a, b) => String(b.timestamp || '').localeCompare(String(a.timestamp || ''))
      || String(b.date || '').localeCompare(String(a.date || '')));

    return {
      ok: true,
      query: String(query || '').trim(),
      from: fromDate,
      to: toDate,
      results
    };
  }

  return {
    getDailyEntry,
    getCalendar,
    addTask,
    toggleTask,
    addGoal,
    updateGoal,
    trackHabit,
    searchHistory
  };
}

module.exports = { createJournalDaily };
