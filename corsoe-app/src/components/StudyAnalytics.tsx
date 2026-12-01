import React, { useMemo, useState } from 'react';
import {
  ResponsiveContainer,
  BarChart,
  Bar,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  ReferenceLine,
  Cell,
} from 'recharts';
import {
  BarChart3,
  Flame,
  CheckCircle2,
  Target,
  BookOpen,
  Play,
  ArrowRight,
  ChevronDown,
  ChevronUp,
  Minus,
  Plus,
  Clock,
} from 'lucide-react';
import { Course, LessonCompletionEntry } from '../types/index.ts';

interface StudyAnalyticsProps {
  courses: Course[];
  completedLessons: Record<string, number[]>;
  completionLog: LessonCompletionEntry[];
  weeklyGoal: number;
  onWeeklyGoalChange: (goal: number) => void;
  isDarkMode: boolean;
  mode: 'compact' | 'full';
  onOpenFullView?: () => void;
  onPlayCourse: (course: Course, lessonId?: number) => void;
  onSelectCourse: (course: Course) => void;
}

interface WeeklyBucket {
  weekKey: string;
  shortLabel: string;
  rangeLabel: string;
  completed: number;
  isCurrentWeek: boolean;
  metGoal: boolean;
}

/** Returns local Monday 00:00:00 for any given date. */
function getStartOfWeek(date: Date): Date {
  const d = new Date(date.getFullYear(), date.getMonth(), date.getDate());
  const day = d.getDay(); // 0 = Sun, 1 = Mon ...
  const diff = day === 0 ? -6 : 1 - day;
  d.setDate(d.getDate() + diff);
  d.setHours(0, 0, 0, 0);
  return d;
}

function toDateKey(date: Date): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function toWeekKey(monday: Date): string {
  return toDateKey(monday);
}

function formatShortDate(date: Date): string {
  return date.toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
}

function formatRelativeDate(iso: string): string {
  const then = new Date(iso).getTime();
  if (Number.isNaN(then)) return 'Recently';
  const diffMs = Date.now() - then;
  const diffMins = Math.floor(diffMs / 60000);
  if (diffMins < 1) return 'Just now';
  if (diffMins < 60) return `${diffMins}m ago`;
  const diffHours = Math.floor(diffMins / 60);
  if (diffHours < 24) return `${diffHours}h ago`;
  const diffDays = Math.floor(diffHours / 24);
  if (diffDays < 7) return `${diffDays}d ago`;
  return new Date(iso).toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
}

interface CustomTooltipProps {
  active?: boolean;
  payload?: Array<{ payload: WeeklyBucket }>;
  weeklyGoal: number;
}

const WeeklyTooltip: React.FC<CustomTooltipProps> = ({ active, payload, weeklyGoal }) => {
  if (!active || !payload || payload.length === 0) return null;
  const item = payload[0].payload;
  const goalPct = weeklyGoal > 0 ? Math.round((item.completed / weeklyGoal) * 100) : 0;

  return (
    <div className="bg-zinc-950 dark:bg-zinc-900 text-zinc-100 border border-zinc-800 rounded-xl px-3.5 py-2.5 shadow-xl text-xs space-y-1">
      <div className="font-mono text-[10px] uppercase tracking-wider text-zinc-400">
        {item.isCurrentWeek ? `This Week · ${item.rangeLabel}` : item.rangeLabel}
      </div>
      <div className="flex items-baseline gap-1.5">
        <span className="font-mono text-base font-semibold text-white tabular-nums">
          {item.completed}
        </span>
        <span className="text-zinc-400">
          {item.completed === 1 ? 'lesson completed' : 'lessons completed'}
        </span>
      </div>
      <div className="text-[11px] font-mono text-indigo-300 tabular-nums">
        {goalPct}% of {weeklyGoal}-lesson weekly target
      </div>
    </div>
  );
};

export const StudyAnalytics: React.FC<StudyAnalyticsProps> = ({
  courses,
  completedLessons,
  completionLog,
  weeklyGoal,
  onWeeklyGoalChange,
  isDarkMode,
  mode,
  onOpenFullView,
  onPlayCourse,
  onSelectCourse,
}) => {
  const [weeksWindow, setWeeksWindow] = useState<4 | 8 | 12>(8);
  const [isExpanded, setIsExpanded] = useState(true);

  // Build effective entries reconciling timestamped log with completedLessons map
  const effectiveEntries = useMemo(() => {
    const map = new Map<string, LessonCompletionEntry>();
    for (const entry of completionLog) {
      map.set(`${entry.courseId}::${entry.lessonId}`, entry);
    }

    const nowIso = new Date().toISOString();
    for (const [courseId, lessonIds] of Object.entries(completedLessons)) {
      for (const lessonId of lessonIds) {
        const key = `${courseId}::${lessonId}`;
        if (!map.has(key)) {
          map.set(key, { courseId, lessonId, completedAt: nowIso });
        }
      }
    }

    // Remove any log entries that were subsequently unchecked
    const activeEntries: LessonCompletionEntry[] = [];
    for (const entry of map.values()) {
      const completedForCourse = completedLessons[entry.courseId] || [];
      if (completedForCourse.includes(entry.lessonId)) {
        activeEntries.push(entry);
      }
    }

    return activeEntries.sort(
      (a, b) => new Date(b.completedAt).getTime() - new Date(a.completedAt).getTime()
    );
  }, [completedLessons, completionLog]);

  // Aggregate into weekly buckets for Recharts and calculate daily Study Streak
  const {
    weeklyData,
    thisWeekCount,
    weeklyAverage,
    studyStreakDays,
    bestStreakDays,
    completedToday,
    recentSevenDays,
    totalCompleted,
  } = useMemo(() => {
    const countsByWeek = new Map<string, number>();
    const activeDayKeys = new Set<string>();

    for (const entry of effectiveEntries) {
      const dt = new Date(entry.completedAt);
      if (Number.isNaN(dt.getTime())) continue;
      activeDayKeys.add(toDateKey(dt));
      const monday = getStartOfWeek(dt);
      const key = toWeekKey(monday);
      countsByWeek.set(key, (countsByWeek.get(key) || 0) + 1);
    }

    const currentMonday = getStartOfWeek(new Date());
    const buckets: WeeklyBucket[] = [];

    for (let i = weeksWindow - 1; i >= 0; i--) {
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
        metGoal: count >= weeklyGoal && count > 0,
      });
    }

    const totalInWindow = buckets.reduce((acc, b) => acc + b.completed, 0);
    const avg = Math.round((totalInWindow / weeksWindow) * 10) / 10;

    // Calculate current Study Streak (consecutive calendar days with >= 1 lesson completion)
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    const todayKey = toDateKey(today);
    const yesterday = new Date(today);
    yesterday.setDate(today.getDate() - 1);
    const yesterdayKey = toDateKey(yesterday);

    const hasToday = activeDayKeys.has(todayKey);
    const hasYesterday = activeDayKeys.has(yesterdayKey);

    let currentStreak = 0;
    if (hasToday || hasYesterday) {
      const cursor = new Date(hasToday ? today : yesterday);
      while (activeDayKeys.has(toDateKey(cursor))) {
        currentStreak++;
        cursor.setDate(cursor.getDate() - 1);
      }
    }

    // Calculate longest historical consecutive-day Study Streak
    let bestStreak = currentStreak;
    if (activeDayKeys.size > 0) {
      const sortedDays = Array.from(activeDayKeys).sort();
      let run = 1;
      for (let i = 1; i < sortedDays.length; i++) {
        const [py, pm, pd] = sortedDays[i - 1].split('-').map(Number);
        const [cy, cm, cd] = sortedDays[i].split('-').map(Number);
        const prevDate = new Date(py, pm - 1, pd);
        prevDate.setDate(prevDate.getDate() + 1);
        if (
          prevDate.getFullYear() === cy &&
          prevDate.getMonth() === cm - 1 &&
          prevDate.getDate() === cd
        ) {
          run++;
        } else {
          run = 1;
        }
        if (run > bestStreak) bestStreak = run;
      }
    }

    // Last 7 local calendar days activity indicator
    const last7: { key: string; label: string; active: boolean; isToday: boolean }[] = [];
    for (let d = 6; d >= 0; d--) {
      const dateObj = new Date(today);
      dateObj.setDate(today.getDate() - d);
      const key = toDateKey(dateObj);
      last7.push({
        key,
        label: dateObj.toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' }),
        active: activeDayKeys.has(key),
        isToday: d === 0,
      });
    }

    const currentWeekKey = toWeekKey(currentMonday);

    return {
      weeklyData: buckets,
      thisWeekCount: countsByWeek.get(currentWeekKey) || 0,
      weeklyAverage: avg,
      studyStreakDays: currentStreak,
      bestStreakDays: bestStreak,
      completedToday: hasToday,
      recentSevenDays: last7,
      totalCompleted: effectiveEntries.length,
    };
  }, [effectiveEntries, weeksWindow, weeklyGoal]);

  // Active courses breakdown for full dashboard view
  const courseProgressList = useMemo(() => {
    return courses
      .map((course) => {
        const doneIds = completedLessons[course.id] || [];
        const total = course.modules.length || course.lectureCount || 1;
        const doneCount = doneIds.length;
        const pct = Math.min(100, Math.round((doneCount / Math.max(1, total)) * 100));
        const nextLesson =
          course.modules.find((m) => !doneIds.includes(m.id)) || course.modules[0];
        return { course, doneCount, total, pct, nextLesson };
      })
      .filter((item) => item.doneCount > 0)
      .sort((a, b) => b.doneCount - a.doneCount);
  }, [courses, completedLessons]);

  const activeCoursesCount = courseProgressList.length;

  // Quick-start playable courses when no lessons have been completed yet
  const suggestedPlayableCourses = useMemo(() => {
    return courses
      .filter((c) => Boolean(c.playlistId || c.platform === 'YouTube'))
      .slice(0, 3);
  }, [courses]);

  // Y-axis domain top so reference line is always gracefully visible
  const maxBar = Math.max(...weeklyData.map((d) => d.completed), 0);
  const yMax = Math.max(weeklyGoal + 1, maxBar + 1, 5);

  const gridColor = isDarkMode ? '#27272a' : '#e4e4e7';
  const tickColor = isDarkMode ? '#a1a1aa' : '#71717a';
  const refLineColor = isDarkMode ? '#818cf8' : '#4f46e5';

  const getBarFill = (entry: WeeklyBucket) => {
    if (entry.isCurrentWeek) {
      return isDarkMode ? '#818cf8' : '#4f46e5';
    }
    if (entry.metGoal) {
      return isDarkMode ? '#34d399' : '#059669';
    }
    if (entry.completed > 0) {
      return isDarkMode ? '#52525b' : '#a1a1aa';
    }
    return isDarkMode ? '#27272a' : '#e4e4e7';
  };

  return (
    <section
      aria-label="Study Analytics"
      className="rounded-2xl bg-white dark:bg-[#111114] border border-zinc-200/85 dark:border-zinc-800/90 shadow-2xs overflow-hidden transition-colors"
    >
      {/* Header Bar */}
      <div className="px-5 sm:px-6 py-4 border-b border-zinc-200/70 dark:border-zinc-800/80 flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3 min-w-0">
          <div className="w-8 h-8 rounded-lg bg-zinc-100 dark:bg-zinc-900 border border-zinc-200/80 dark:border-zinc-800 flex items-center justify-center text-indigo-600 dark:text-indigo-400 shrink-0">
            <BarChart3 className="w-4 h-4" />
          </div>
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <h2 className="font-display text-base sm:text-lg font-semibold tracking-tight text-zinc-950 dark:text-white leading-tight">
                Study Analytics
              </h2>
              <span className="text-[11px] font-mono text-zinc-400 dark:text-zinc-500 hidden sm:inline tabular-nums">
                · {thisWeekCount}/{weeklyGoal} this week
                {studyStreakDays > 0 && ` · ${studyStreakDays}d streak`}
              </span>
            </div>
            <p className="text-xs text-zinc-500 dark:text-zinc-400">
              Lessons completed per week across your library
            </p>
          </div>
        </div>

        {/* Right Controls: Window Switcher, Weekly Target, Expand/Full Link */}
        <div className="flex items-center gap-2 flex-wrap">
          {/* Timeframe Selector */}
          <div className="inline-flex items-center bg-zinc-100/80 dark:bg-zinc-900 p-0.5 rounded-lg border border-zinc-200/70 dark:border-zinc-800">
            {([4, 8, 12] as const).map((w) => (
              <button
                key={w}
                onClick={() => setWeeksWindow(w)}
                className={`px-2.5 py-1 rounded-md text-[11px] font-mono font-medium transition-all ${
                  weeksWindow === w
                    ? 'bg-white dark:bg-zinc-800 text-zinc-950 dark:text-white shadow-2xs'
                    : 'text-zinc-500 dark:text-zinc-400 hover:text-zinc-900 dark:hover:text-zinc-200'
                }`}
              >
                {w}W
              </button>
            ))}
          </div>

          {/* Weekly Target Stepper */}
          <div
            className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-zinc-50 dark:bg-zinc-900 border border-zinc-200/80 dark:border-zinc-800 text-[11px] font-mono text-zinc-600 dark:text-zinc-300"
            title="Weekly lesson target (shown as dashed line on chart)"
          >
            <Target className="w-3 h-3 text-indigo-600 dark:text-indigo-400 shrink-0" />
            <span className="hidden sm:inline text-zinc-400 dark:text-zinc-500">Goal</span>
            <button
              onClick={() => onWeeklyGoalChange(Math.max(1, weeklyGoal - 1))}
              className="p-0.5 rounded hover:bg-zinc-200/80 dark:hover:bg-zinc-800 text-zinc-500 hover:text-zinc-950 dark:hover:text-white transition-colors"
              aria-label="Decrease weekly goal"
            >
              <Minus className="w-3 h-3" />
            </button>
            <span className="font-semibold text-zinc-950 dark:text-white tabular-nums min-w-[1.25rem] text-center">
              {weeklyGoal}
            </span>
            <button
              onClick={() => onWeeklyGoalChange(Math.min(30, weeklyGoal + 1))}
              className="p-0.5 rounded hover:bg-zinc-200/80 dark:hover:bg-zinc-800 text-zinc-500 hover:text-zinc-950 dark:hover:text-white transition-colors"
              aria-label="Increase weekly goal"
            >
              <Plus className="w-3 h-3" />
            </button>
          </div>

          {mode === 'compact' && onOpenFullView && (
            <button
              onClick={onOpenFullView}
              className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-xs font-medium text-indigo-600 dark:text-indigo-400 hover:bg-indigo-50 dark:hover:bg-indigo-500/10 transition-colors whitespace-nowrap"
            >
              <span>Full View</span>
              <ArrowRight className="w-3.5 h-3.5" />
            </button>
          )}

          {mode === 'compact' && (
            <button
              onClick={() => setIsExpanded(!isExpanded)}
              className="p-1.5 rounded-lg text-zinc-400 hover:text-zinc-900 dark:hover:text-white hover:bg-zinc-100 dark:hover:bg-zinc-800 transition-colors"
              aria-label={isExpanded ? 'Collapse Study Analytics' : 'Expand Study Analytics'}
              title={isExpanded ? 'Collapse chart' : 'Expand chart'}
            >
              {isExpanded ? <ChevronUp className="w-4 h-4" /> : <ChevronDown className="w-4 h-4" />}
            </button>
          )}
        </div>
      </div>

      {/* Collapsible Body (always open in full mode) */}
      {(mode === 'full' || isExpanded) && (
        <div className="p-5 sm:p-6 space-y-6">
          {/* Hairline 4-Metric KPI Strip */}
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-px bg-zinc-200/80 dark:bg-zinc-800/80 rounded-xl overflow-hidden border border-zinc-200/80 dark:border-zinc-800/80">
            <div className="bg-white dark:bg-[#111114] px-4 py-3.5">
              <div className="text-[10px] font-mono uppercase tracking-[0.12em] text-zinc-400 dark:text-zinc-500">
                This Week
              </div>
              <div className="mt-1 flex items-baseline gap-1.5">
                <span className="font-mono text-xl font-semibold text-zinc-950 dark:text-white tabular-nums">
                  {thisWeekCount}
                </span>
                <span className="text-[11px] font-mono text-zinc-400 dark:text-zinc-500 tabular-nums">
                  / {weeklyGoal} target
                </span>
              </div>
            </div>

            <div className="bg-white dark:bg-[#111114] px-4 py-3.5">
              <div className="text-[10px] font-mono uppercase tracking-[0.12em] text-zinc-400 dark:text-zinc-500">
                Weekly Avg ({weeksWindow}W)
              </div>
              <div className="mt-1 flex items-baseline gap-1.5">
                <span className="font-mono text-xl font-semibold text-zinc-950 dark:text-white tabular-nums">
                  {weeklyAverage}
                </span>
                <span className="text-[11px] text-zinc-400 dark:text-zinc-500">lessons / wk</span>
              </div>
            </div>

            <div className="bg-white dark:bg-[#111114] px-4 py-3.5">
              <div className="text-[10px] font-mono uppercase tracking-[0.12em] text-zinc-400 dark:text-zinc-500">
                Total Completed
              </div>
              <div className="mt-1 flex items-baseline gap-1.5">
                <span className="font-mono text-xl font-semibold text-zinc-950 dark:text-white tabular-nums">
                  {totalCompleted}
                </span>
                <span className="text-[11px] text-zinc-400 dark:text-zinc-500">
                  across {activeCoursesCount} {activeCoursesCount === 1 ? 'course' : 'courses'}
                </span>
              </div>
            </div>

            <div
              className="bg-white dark:bg-[#111114] px-4 py-3.5"
              title={
                bestStreakDays > 0
                  ? `Current consecutive-day Study Streak: ${studyStreakDays} ${studyStreakDays === 1 ? 'day' : 'days'} (Best: ${bestStreakDays} ${bestStreakDays === 1 ? 'day' : 'days'})`
                  : 'Complete a lesson today to start your daily Study Streak'
              }
            >
              <div className="flex items-center justify-between gap-2">
                <span className="text-[10px] font-mono uppercase tracking-[0.12em] text-zinc-400 dark:text-zinc-500">
                  Study Streak
                </span>
                <div className="flex items-center gap-1" aria-label="Last 7 days study activity">
                  {recentSevenDays.map((day) => (
                    <span
                      key={day.key}
                      title={`${day.label}: ${day.active ? 'Completed lesson(s)' : 'No completions'}`}
                      className={`w-1.5 h-1.5 rounded-[2px] transition-colors ${
                        day.active
                          ? 'bg-amber-500 dark:bg-amber-400'
                          : day.isToday
                          ? 'bg-zinc-300 dark:bg-zinc-600'
                          : 'bg-zinc-200 dark:bg-zinc-800'
                      }`}
                    />
                  ))}
                </div>
              </div>
              <div className="mt-1 flex items-baseline gap-1.5">
                <Flame
                  className={`w-4 h-4 self-center shrink-0 ${
                    studyStreakDays > 0
                      ? 'text-amber-500'
                      : 'text-zinc-300 dark:text-zinc-700'
                  }`}
                />
                <span className="font-mono text-xl font-semibold text-zinc-950 dark:text-white tabular-nums">
                  {studyStreakDays}
                </span>
                <span className="text-[11px] text-zinc-400 dark:text-zinc-500">
                  {studyStreakDays === 1 ? 'day' : 'days'}
                </span>
                {studyStreakDays > 0 && (
                  <span className="text-[10px] font-mono text-zinc-400 dark:text-zinc-500 ml-auto truncate">
                    {completedToday
                      ? bestStreakDays > studyStreakDays
                        ? `Best ${bestStreakDays}d`
                        : 'Today'
                      : 'Extend today'}
                  </span>
                )}
              </div>
            </div>
          </div>

          {/* Recharts Bar Chart Canvas */}
          <div className="space-y-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-zinc-500 dark:text-zinc-400">
              <span className="font-mono uppercase tracking-[0.1em] text-[10px] text-zinc-400 dark:text-zinc-500">
                Weekly Completion Volume
              </span>
              <div className="flex items-center gap-4 text-[11px]">
                <span className="inline-flex items-center gap-1.5">
                  <span className="w-2.5 h-2.5 rounded-xs bg-indigo-600 dark:bg-indigo-400" />
                  <span>Current Week</span>
                </span>
                <span className="inline-flex items-center gap-1.5">
                  <span className="w-2.5 h-2.5 rounded-xs bg-emerald-600 dark:bg-emerald-400" />
                  <span>Target Met</span>
                </span>
                <span className="inline-flex items-center gap-1.5">
                  <span className="w-4 border-t border-dashed border-indigo-600 dark:border-indigo-400" />
                  <span className="font-mono tabular-nums">Goal ({weeklyGoal})</span>
                </span>
              </div>
            </div>

            <div className="w-full" style={{ height: mode === 'full' ? 290 : 210 }}>
              <ResponsiveContainer width="100%" height="100%">
                <BarChart
                  data={weeklyData}
                  margin={{ top: 14, right: 12, left: -18, bottom: 2 }}
                  barCategoryGap="24%"
                >
                  <CartesianGrid
                    vertical={false}
                    strokeDasharray="3 3"
                    stroke={gridColor}
                    strokeOpacity={0.8}
                  />
                  <XAxis
                    dataKey="shortLabel"
                    axisLine={false}
                    tickLine={false}
                    dy={6}
                    tick={{
                      fill: tickColor,
                      fontSize: 11,
                      fontFamily: 'JetBrains Mono, ui-monospace, monospace',
                    }}
                  />
                  <YAxis
                    allowDecimals={false}
                    domain={[0, yMax]}
                    axisLine={false}
                    tickLine={false}
                    tick={{
                      fill: tickColor,
                      fontSize: 11,
                      fontFamily: 'JetBrains Mono, ui-monospace, monospace',
                    }}
                  />
                  <Tooltip
                    cursor={{ fill: isDarkMode ? 'rgba(255,255,255,0.04)' : 'rgba(9,9,11,0.04)' }}
                    content={<WeeklyTooltip weeklyGoal={weeklyGoal} />}
                  />
                  <ReferenceLine
                    y={weeklyGoal}
                    stroke={refLineColor}
                    strokeDasharray="4 4"
                    strokeOpacity={0.65}
                  />
                  <Bar
                    dataKey="completed"
                    radius={[6, 6, 0, 0]}
                    maxBarSize={42}
                    animationDuration={450}
                  >
                    {weeklyData.map((entry) => (
                      <Cell key={entry.weekKey} fill={getBarFill(entry)} />
                    ))}
                  </Bar>
                </BarChart>
              </ResponsiveContainer>
            </div>

            {totalCompleted === 0 && (
              <p className="text-xs text-zinc-500 dark:text-zinc-400 pt-1">
                Mark any lesson complete inside a course syllabus or video player to record weekly study progress live.
              </p>
            )}
          </div>

          {/* Full Dashboard Mode: Course Breakdown & Recent Activity */}
          {mode === 'full' && (
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 pt-2 border-t border-zinc-200/75 dark:border-zinc-800/80">
              {/* Left: Course Progress Breakdown */}
              <div className="lg:col-span-7 space-y-3">
                <div className="flex items-center justify-between">
                  <h3 className="text-[11px] font-mono font-semibold uppercase tracking-[0.12em] text-zinc-400 dark:text-zinc-500">
                    {courseProgressList.length > 0
                      ? 'Active Course Progress'
                      : 'Start Tracking a Course'}
                  </h3>
                  {courseProgressList.length > 0 && (
                    <span className="text-[11px] font-mono text-zinc-400 tabular-nums">
                      {courseProgressList.length} in progress
                    </span>
                  )}
                </div>

                {courseProgressList.length > 0 ? (
                  <div className="divide-y divide-zinc-100 dark:divide-zinc-800/80 border border-zinc-200/80 dark:border-zinc-800 rounded-xl overflow-hidden">
                    {courseProgressList.map(({ course, doneCount, total, pct, nextLesson }) => (
                      <div
                        key={course.id}
                        className="p-4 bg-white dark:bg-[#111114] hover:bg-zinc-50/70 dark:hover:bg-zinc-900/60 transition-colors flex flex-col sm:flex-row sm:items-center justify-between gap-3"
                      >
                        <div className="min-w-0 flex-1 space-y-1.5">
                          <div className="flex items-center gap-2 text-[11px] font-mono text-zinc-500 dark:text-zinc-400">
                            <span className="text-indigo-600 dark:text-indigo-400 font-semibold">
                              {course.code}
                            </span>
                            <span className="text-zinc-300 dark:text-zinc-700">·</span>
                            <span className="truncate font-sans">{course.institution}</span>
                          </div>
                          <button
                            onClick={() => onSelectCourse(course)}
                            className="text-sm font-semibold text-zinc-950 dark:text-white hover:text-indigo-600 dark:hover:text-indigo-400 transition-colors text-left truncate block max-w-full"
                          >
                            {course.title}
                          </button>
                          <div className="flex items-center gap-2.5 max-w-sm">
                            <div className="flex-1 h-1.5 bg-zinc-100 dark:bg-zinc-800 rounded-full overflow-hidden">
                              <div
                                className="h-full bg-indigo-600 dark:bg-indigo-400 rounded-full transition-all duration-300"
                                style={{ width: `${Math.max(4, pct)}%` }}
                              />
                            </div>
                            <span className="text-[11px] font-mono text-zinc-500 dark:text-zinc-400 tabular-nums shrink-0">
                              {doneCount}/{total} ({pct}%)
                            </span>
                          </div>
                        </div>

                        <div className="flex items-center gap-2 shrink-0">
                          <button
                            onClick={() => onPlayCourse(course, nextLesson?.id ?? 1)}
                            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-semibold transition-colors whitespace-nowrap"
                          >
                            <Play className="w-3 h-3 fill-current" />
                            <span>Resume</span>
                          </button>
                          <button
                            onClick={() => onSelectCourse(course)}
                            className="px-3 py-1.5 rounded-lg bg-white dark:bg-zinc-900 hover:bg-zinc-50 dark:hover:bg-zinc-800 text-zinc-700 dark:text-zinc-300 border border-zinc-200 dark:border-zinc-800 text-xs font-medium transition-colors"
                          >
                            Syllabus
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>
                ) : (
                  <div className="divide-y divide-zinc-100 dark:divide-zinc-800/80 border border-zinc-200/80 dark:border-zinc-800 rounded-xl overflow-hidden">
                    {suggestedPlayableCourses.map((course) => (
                      <div
                        key={course.id}
                        className="p-4 bg-white dark:bg-[#111114] hover:bg-zinc-50/70 dark:hover:bg-zinc-900/60 transition-colors flex items-center justify-between gap-3"
                      >
                        <div className="min-w-0">
                          <div className="text-[11px] font-mono text-indigo-600 dark:text-indigo-400 font-semibold">
                            {course.code} · {course.institution}
                          </div>
                          <div className="text-sm font-semibold text-zinc-950 dark:text-white truncate mt-0.5">
                            {course.title}
                          </div>
                          <div className="text-xs text-zinc-500 dark:text-zinc-400 truncate">
                            {course.instructor} · {course.lectureCount} lectures
                          </div>
                        </div>
                        <button
                          onClick={() => onPlayCourse(course, 1)}
                          className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-zinc-950 dark:bg-white hover:bg-indigo-600 dark:hover:bg-indigo-500 text-white dark:text-zinc-950 dark:hover:text-white text-xs font-semibold transition-colors shrink-0 whitespace-nowrap"
                        >
                          <Play className="w-3 h-3 fill-current" />
                          <span>Start</span>
                        </button>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              {/* Right: Recent Completions Feed */}
              <div className="lg:col-span-5 space-y-3">
                <div className="flex items-center justify-between">
                  <h3 className="text-[11px] font-mono font-semibold uppercase tracking-[0.12em] text-zinc-400 dark:text-zinc-500">
                    Recent Completions
                  </h3>
                  <span className="text-[11px] font-mono text-zinc-400 tabular-nums">
                    Last {Math.min(8, effectiveEntries.length)}
                  </span>
                </div>

                {effectiveEntries.length > 0 ? (
                  <div className="divide-y divide-zinc-100 dark:divide-zinc-800/80 border border-zinc-200/80 dark:border-zinc-800 rounded-xl overflow-hidden">
                    {effectiveEntries.slice(0, 8).map((entry) => {
                      const course = courses.find((c) => c.id === entry.courseId);
                      const lesson = course?.modules.find((m) => m.id === entry.lessonId);
                      return (
                        <div
                          key={`${entry.courseId}-${entry.lessonId}`}
                          onClick={() => course && onPlayCourse(course, entry.lessonId)}
                          className="px-4 py-3 bg-white dark:bg-[#111114] hover:bg-zinc-50 dark:hover:bg-zinc-900/70 transition-colors flex items-start justify-between gap-3 cursor-pointer"
                        >
                          <div className="flex items-start gap-2.5 min-w-0">
                            <CheckCircle2 className="w-4 h-4 text-emerald-600 dark:text-emerald-400 shrink-0 mt-0.5" />
                            <div className="min-w-0">
                              <div className="text-xs font-semibold text-zinc-950 dark:text-zinc-100 truncate">
                                {lesson ? lesson.title : `Lesson #${entry.lessonId}`}
                              </div>
                              <div className="text-[11px] text-zinc-500 dark:text-zinc-400 truncate mt-0.5">
                                <span className="font-mono text-indigo-600 dark:text-indigo-400">
                                  {course?.code || entry.courseId}
                                </span>{' '}
                                · {course?.title || 'Course'}
                              </div>
                            </div>
                          </div>
                          <span className="inline-flex items-center gap-1 text-[10px] font-mono text-zinc-400 dark:text-zinc-500 shrink-0 tabular-nums mt-0.5">
                            <Clock className="w-2.5 h-2.5" />
                            {formatRelativeDate(entry.completedAt)}
                          </span>
                        </div>
                      );
                    })}
                  </div>
                ) : (
                  <div className="p-6 rounded-xl border border-dashed border-zinc-200 dark:border-zinc-800 text-center space-y-2">
                    <BookOpen className="w-5 h-5 text-zinc-400 mx-auto" />
                    <p className="text-xs font-medium text-zinc-700 dark:text-zinc-300">
                      No completed lessons recorded yet
                    </p>
                    <p className="text-[11px] text-zinc-500 dark:text-zinc-400 leading-relaxed">
                      Check off lessons in any course syllabus or press <kbd className="font-mono px-1 py-0.5 bg-zinc-100 dark:bg-zinc-800 rounded">M</kbd> inside the video player to log completions.
                    </p>
                  </div>
                )}
              </div>
            </div>
          )}
        </div>
      )}
    </section>
  );
};
