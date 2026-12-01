import React, { useMemo } from 'react';
import {
  Play,
  CheckCircle2,
  ArrowRight,
  X,
  ListVideo
} from 'lucide-react';
import { Course, ModuleItem } from '../types/index.ts';
import { ArtworkThumbnail } from './ArtworkThumbnail.tsx';

interface ContinueWatchingBannerProps {
  course: Course;
  completedLessonIds: number[];
  lastInteractedLessonId?: number;
  onResumeLesson: (course: Course, lessonId: number) => void;
  onOpenCourseDrawer: (course: Course) => void;
  onDismiss?: () => void;
}

export const ContinueWatchingBanner: React.FC<ContinueWatchingBannerProps> = ({
  course,
  completedLessonIds = [],
  lastInteractedLessonId,
  onResumeLesson,
  onOpenCourseDrawer,
  onDismiss,
}) => {
  const modules: ModuleItem[] = course.modules || [];

  const { targetLesson, isAllCompleted } = useMemo(() => {
    if (modules.length === 0) {
      return {
        targetLesson: { id: 1, title: 'Introduction & Overview', duration: '20m' },
        isAllCompleted: false,
      };
    }

    const completedSet = new Set(completedLessonIds);
    const allDone = modules.every((m) => completedSet.has(m.id));

    if (lastInteractedLessonId) {
      const specific = modules.find((m) => m.id === lastInteractedLessonId);
      if (specific) {
        return { targetLesson: specific, isAllCompleted: allDone };
      }
    }

    if (allDone) {
      return { targetLesson: modules[0], isAllCompleted: true };
    }

    const firstUnfinished = modules.find((m) => !completedSet.has(m.id)) || modules[0];
    return { targetLesson: firstUnfinished, isAllCompleted: false };
  }, [modules, completedLessonIds, lastInteractedLessonId]);

  const totalCount = modules.length || course.lectureCount || 1;
  const completedCount = completedLessonIds.length;
  const progressPercent = Math.min(100, Math.round((completedCount / Math.max(1, totalCount)) * 100));

  return (
    <section
      aria-label="Continue Watching"
      className="group relative rounded-2xl bg-white dark:bg-[#111114] border border-zinc-200/85 dark:border-zinc-800/90 shadow-2xs overflow-hidden transition-colors"
    >
      <div className="flex flex-col md:flex-row items-stretch">
        {/* Architectural Mini Artwork Strip on Desktop */}
        <div
          onClick={() => onResumeLesson(course, targetLesson?.id ?? 1)}
          className="hidden md:block w-52 lg:w-60 shrink-0 relative cursor-pointer overflow-hidden border-r border-zinc-200/70 dark:border-zinc-800/80"
        >
          <ArtworkThumbnail course={course} className="w-full h-full min-h-[152px]" showBadge={false} />
          <div className="absolute inset-0 flex items-center justify-center bg-zinc-950/20 group-hover:bg-zinc-950/35 transition-colors">
            <div className="w-11 h-11 rounded-full bg-white/95 text-zinc-950 flex items-center justify-center shadow-lg transition-transform duration-200 group-hover:scale-105">
              <Play className="w-4 h-4 fill-current ml-0.5" />
            </div>
          </div>
          <div className="absolute bottom-2.5 left-3 right-3 flex items-center justify-between text-[10px] font-mono text-white/85">
            <span className="truncate">{course.institution}</span>
            <span className="shrink-0">{course.code}</span>
          </div>
        </div>

        {/* Main Editorial Content */}
        <div className="flex-1 min-w-0 p-5 sm:p-6 flex flex-col lg:flex-row lg:items-center justify-between gap-5">
          <div className="min-w-0 flex-1 space-y-2.5">
            {/* Unboxed Editorial Kicker */}
            <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[11px] font-mono">
              <span className="uppercase tracking-[0.12em] font-semibold text-indigo-600 dark:text-indigo-400">
                Continue Watching
              </span>
              <span className="text-zinc-300 dark:text-zinc-700">·</span>
              <span className="text-zinc-600 dark:text-zinc-400 font-medium">{course.code}</span>
              <span className="text-zinc-300 dark:text-zinc-700">·</span>
              <span className="text-zinc-500 dark:text-zinc-400 truncate max-w-xs font-sans">
                {course.instructor}
              </span>
            </div>

            {/* Course Heading */}
            <h2
              onClick={() => onOpenCourseDrawer(course)}
              className="font-display text-lg sm:text-xl font-semibold tracking-tight text-zinc-950 dark:text-white hover:text-indigo-600 dark:hover:text-indigo-400 transition-colors cursor-pointer line-clamp-1"
            >
              {course.title}
            </h2>

            {/* Next Lesson Info */}
            <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-xs text-zinc-600 dark:text-zinc-400">
              <span className="font-semibold text-zinc-900 dark:text-zinc-100">
                {isAllCompleted ? 'All lessons completed' : `Lesson ${targetLesson?.id ?? 1}`}
              </span>
              <span className="text-zinc-300 dark:text-zinc-700">—</span>
              <span className="truncate max-w-md text-zinc-600 dark:text-zinc-300">
                {targetLesson?.title ?? 'Overview'}
              </span>
              {targetLesson?.duration && (
                <span className="font-mono text-[11px] text-zinc-400 dark:text-zinc-500 tabular-nums">
                  {targetLesson.duration}
                </span>
              )}
            </div>

            {/* Refined Progress Row */}
            <div className="flex items-center gap-3 pt-1 max-w-md">
              <div className="flex-1 h-1.5 bg-zinc-100 dark:bg-zinc-800 rounded-full overflow-hidden">
                <div
                  className="h-full bg-indigo-600 dark:bg-indigo-400 rounded-full transition-all duration-500"
                  style={{ width: `${Math.max(progressPercent > 0 ? 4 : 0, progressPercent)}%` }}
                />
              </div>
              <div className="flex items-center gap-1.5 text-[11px] font-mono text-zinc-500 dark:text-zinc-400 shrink-0 tabular-nums">
                {isAllCompleted && (
                  <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" />
                )}
                <span>
                  {completedCount}/{totalCount}
                </span>
                <span className="text-zinc-400 dark:text-zinc-600">({progressPercent}%)</span>
              </div>
            </div>
          </div>

          {/* Primary & Secondary Actions */}
          <div className="flex items-center gap-2 shrink-0">
            <button
              onClick={() => onResumeLesson(course, targetLesson?.id ?? 1)}
              className="inline-flex items-center gap-2 px-4 py-2.5 rounded-xl bg-indigo-600 hover:bg-indigo-700 active:bg-indigo-800 text-white text-xs sm:text-[13px] font-semibold shadow-xs transition-all whitespace-nowrap"
              title={`Play Lesson ${targetLesson?.id ?? 1} directly in web course player`}
            >
              <Play className="w-3.5 h-3.5 fill-current" />
              <span>
                {isAllCompleted
                  ? `Review Lesson ${targetLesson?.id ?? 1}`
                  : `Resume Lesson ${targetLesson?.id ?? 1}`}
              </span>
              <ArrowRight className="w-3.5 h-3.5 opacity-85" />
            </button>

            <button
              onClick={() => onOpenCourseDrawer(course)}
              className="inline-flex items-center gap-1.5 px-3.5 py-2.5 rounded-xl bg-white dark:bg-zinc-900 hover:bg-zinc-50 dark:hover:bg-zinc-800 text-zinc-700 dark:text-zinc-200 border border-zinc-200/90 dark:border-zinc-800 text-xs font-medium transition-colors whitespace-nowrap"
              title="Open syllabus and reading notes"
            >
              <ListVideo className="w-3.5 h-3.5 text-zinc-500 dark:text-zinc-400" />
              <span>Syllabus</span>
            </button>

            {onDismiss && (
              <button
                onClick={onDismiss}
                className="p-2 rounded-lg text-zinc-400 hover:text-zinc-700 dark:hover:text-zinc-200 hover:bg-zinc-100 dark:hover:bg-zinc-800 transition-colors"
                title="Hide banner"
                aria-label="Dismiss Continue Watching"
              >
                <X className="w-4 h-4" />
              </button>
            )}
          </div>
        </div>
      </div>
    </section>
  );
};
