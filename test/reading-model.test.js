// test/reading-model.test.js
// Pure reading-intelligence rules: idle classification, progress, status,
// streaks, reading order and goal arithmetic. No database, no timers, no DOM,
// so a failing assertion points at the rule rather than at the harness.
const { test } = require('node:test');
const assert = require('node:assert');
const M = require('../main/reading/model.js');

const MIN = 60 * 1000;

test('idle classification credits only the threshold to an active gap', () => {
  const active = M.classifyGap({ gapMs: 3 * MIN, active: true, idleThresholdMs: 2 * MIN });
  assert.equal(active.activeMs, 2 * MIN);
  assert.equal(active.idleMs, 1 * MIN);
  assert.equal(active.gapMs, 3 * MIN);

  const away = M.classifyGap({ gapMs: 3 * MIN, active: false, idleThresholdMs: 2 * MIN });
  assert.equal(away.activeMs, 0);
  assert.equal(away.idleMs, 3 * MIN);

  const zero = M.classifyGap({ gapMs: 0, active: true });
  assert.deepEqual(zero, { activeMs: 0, idleMs: 0, gapMs: 0 });

  const negative = M.classifyGap({ gapMs: -5000, active: true });
  assert.equal(negative.activeMs, 0);
  assert.equal(negative.idleMs, 0);

  const sleep = M.classifyGap({ gapMs: 48 * 60 * MIN, active: true, idleThresholdMs: 2 * MIN });
  assert.equal(sleep.activeMs, 2 * MIN);
  assert.equal(sleep.idleMs, 6 * 60 * MIN - 2 * MIN, 'a resumed laptop cannot record a multi-day block');
});

test('progress math clamps to the document and never divides by zero', () => {
  assert.equal(M.progressPercent(50, 100), 0.5);
  assert.equal(M.progressPercent(500, 100), 1);
  assert.equal(M.progressPercent(0, 0), 0);
  assert.equal(M.progressPercent(4, 0), 0);
  assert.equal(M.progressPage(0.25, 200), 50);
  assert.equal(M.progressPage(0.25, 0), null);
  assert.equal(M.normalizePage(0, 10), 1);
  assert.equal(M.normalizePage(99, 10), 10);
});

test('status is derived from activity and a manual state is not overridden', () => {
  assert.equal(M.deriveStatus({ current: 'unread', page: 1, pageCount: 100, activeMs: 0 }), 'started');
  assert.equal(M.deriveStatus({ current: 'unread', page: 2, pageCount: 100, activeMs: 1000 }), 'in_progress');
  assert.equal(M.deriveStatus({ current: 'in_progress', page: 100, pageCount: 100, activeMs: 5000 }), 'completed');
  assert.equal(M.deriveStatus({ current: 'completed', page: 12, pageCount: 100, activeMs: 5000 }), 'completed');
  assert.equal(M.deriveStatus({ current: 'archived', page: 12, pageCount: 100, activeMs: 5000 }), 'archived');
  assert.equal(M.deriveStatus({ current: 'paused', page: 12, pageCount: 100, activeMs: 5000 }), 'in_progress');
  assert.equal(M.deriveStatus({ current: 'archived', page: 12, pageCount: 100, activeMs: 5000, manual: true }), 'archived');
});

test('streaks count qualifying days and survive a day that has not happened yet', () => {
  const days = [
    { day: '2026-03-01', activeMs: 2 * MIN },
    { day: '2026-03-02', activeMs: 2 * MIN },
    { day: '2026-03-03', activeMs: 2 * MIN },
    { day: '2026-03-05', activeMs: 2 * MIN },
    { day: '2026-03-06', activeMs: 30 * 1000 }
  ];
  const current = M.computeStreak({ days, today: '2026-03-03', minActiveMs: MIN });
  assert.equal(current.current, 3);
  assert.equal(current.longest, 3);
  assert.equal(current.qualifiedToday, true);

  const yesterday = M.computeStreak({ days, today: '2026-03-04', minActiveMs: MIN });
  assert.equal(yesterday.current, 3, 'not reading yet today does not break yesterday’s streak');

  const lapsed = M.computeStreak({ days, today: '2026-03-08', minActiveMs: MIN });
  assert.equal(lapsed.current, 0);
  assert.equal(lapsed.longest, 3);

  const goalMode = M.computeStreak({ days, today: '2026-03-03', minActiveMs: 5 * MIN });
  assert.equal(goalMode.current, 0);
  assert.equal(goalMode.longest, 0);
});

test('skipped pages are the holes between the lowest and highest page', () => {
  assert.deepEqual(M.skippedPages([3, 4, 7, 7, 9]), [5, 6, 8]);
  assert.deepEqual(M.skippedPages([2]), []);
  assert.deepEqual(M.skippedPages([5, 6, 7]), []);
  assert.deepEqual(M.skippedPages([1, 3]), [2]);
});

test('settings are clamped and streak mode is an enum', () => {
  const settings = M.normalizeSettings({
    idleThresholdMs: 1000,
    heartbeatMs: 5000000,
    dailyGoalMinutes: -5,
    eventRetentionDays: 1,
    streakMode: 'other'
  });
  assert.equal(settings.idleThresholdMs, 15 * 1000);
  assert.equal(settings.heartbeatMs, 60 * 1000);
  assert.equal(settings.dailyGoalMinutes, 0);
  assert.equal(settings.eventRetentionDays, 7);
  assert.equal(settings.streakMode, 'active');
  const custom = M.normalizeSettings({ streakMode: 'daily-goal' }, settings);
  assert.equal(custom.streakMode, 'daily-goal');
});

test('milestones fire once each and only for totals actually reached', () => {
  const totals = { totalHours: 10.5, longestStreak: 8, completedDocuments: 2, pagesRead: 600, sessions: 12 };
  const crossed = M.milestonesCrossed(totals, new Set());
  const keys = crossed.map((item) => item.key);
  assert.ok(keys.includes('hours:1'));
  assert.ok(keys.includes('hours:10'));
  assert.ok(!keys.includes('hours:25'));
  assert.ok(keys.includes('streak:7'));
  assert.ok(!keys.includes('streak:14'));
  assert.ok(keys.includes('completedDocuments:1'));
  assert.ok(!keys.includes('completedDocuments:5'));
  assert.ok(keys.includes('pages:500'));
  assert.ok(keys.includes('sessions:10'));
  const again = M.milestonesCrossed(totals, new Set(keys));
  assert.deepEqual(again, []);
});

test('goal progress uses active time and never exceeds 100%', () => {
  const goal = M.sanitizeGoal({ scope: 'global', metric: 'minutes', period: 'month', target: 30 });
  assert.equal(goal.startsOn, M.dayKey());
  const done = M.goalProgress(goal, { activeMs: 45 * MIN });
  assert.equal(done.value, 45);
  assert.equal(done.met, true);
  assert.equal(done.percent, 1);
  const partial = M.goalProgress(goal, { activeMs: 15 * MIN });
  assert.equal(partial.percent, 0.5);
  assert.equal(partial.met, false);
  assert.equal(M.goalValue('pages', { pagesRead: 12 }), 12);
});

test('reading speed uses active hours, not wall clock', () => {
  assert.equal(M.readingSpeed(60, 60 * MIN), 60);
  assert.equal(M.readingSpeed(0, 0), 0);
  assert.equal(M.readingSpeed(30, 0), 0);
});

test('local day keys, ISO weeks and day arithmetic are stable', () => {
  const day = M.dayKey(new Date(2026, 2, 9, 23, 30));
  assert.equal(day, '2026-03-09');
  assert.equal(M.addDays('2026-03-09', 1), '2026-03-10');
  assert.equal(M.addDays('2026-12-31', 1), '2027-01-01');
  assert.equal(M.daysBetween('2026-03-01', '2026-03-09'), 8);
  assert.equal(M.isoWeekKey(new Date(2026, 0, 1)), '2026-W01');
  assert.equal(M.isoWeekKey(new Date(2026, 2, 9)), '2026-W11');
  assert.equal(M.parseDayKey('not-a-day'), null);
});
