import React from 'react';
import {
  Bookmark,
  ExternalLink,
  ArrowRight,
  Star,
  Clock,
  Video,
  BookOpen,
  Play
} from 'lucide-react';
import { Course } from '../types/index.ts';
import { ArtworkThumbnail } from './ArtworkThumbnail.tsx';
import { calculateEstimatedReadingTime } from '../utils/readingTime.ts';

interface CourseCardProps {
  course: Course;
  isBookmarked: boolean;
  onToggleBookmark: (courseId: string, e: React.MouseEvent) => void;
  onSelectCourse: (course: Course) => void;
  onPlayCourse?: (course: Course) => void;
  viewMode: 'grid' | 'list';
}

export const CourseCard: React.FC<CourseCardProps> = ({
  course,
  isBookmarked,
  onToggleBookmark,
  onSelectCourse,
  onPlayCourse,
  viewMode,
}) => {
  const {
    code,
    title,
    description,
    instructor,
    institution,
    difficulty,
    durationHours,
    lectureCount,
    rating,
    sourceUrl,
    subtopic,
    repoOrder,
  } = course;

  const readingStats = calculateEstimatedReadingTime(description, 200);
  const readingTime = readingStats.formattedDuration;
  const isPlayable = Boolean(
    onPlayCourse &&
      (course.playlistId ||
        course.platform === 'YouTube' ||
        course.platform === 'Google Drive' ||
        course.modules?.some((m) => Boolean(m.driveFileId || m.youtubeId)))
  );

  if (viewMode === 'list') {
    return (
      <article
        onClick={() => onSelectCourse(course)}
        className="group relative flex items-center justify-between gap-4 px-4 py-3.5 bg-white dark:bg-[#111114] hover:bg-zinc-50/70 dark:hover:bg-zinc-900/70 border border-zinc-200/80 dark:border-zinc-800/85 hover:border-zinc-300 dark:hover:border-zinc-700 rounded-xl transition-all duration-150 cursor-pointer"
      >
        {/* Left: Compact Artwork & Identity */}
        <div className="flex items-center gap-4 min-w-0 flex-1">
          <div className="w-20 h-13 rounded-lg overflow-hidden shrink-0 border border-zinc-200/60 dark:border-zinc-800">
            <ArtworkThumbnail course={course} className="w-full h-full" showBadge={false} />
          </div>

          <div className="min-w-0 flex-1 space-y-0.5">
            <div className="flex items-center gap-2 text-[11px] text-zinc-500 dark:text-zinc-400">
              <span className="font-mono font-semibold text-indigo-600 dark:text-indigo-400">
                #{repoOrder} {code}
              </span>
              <span className="text-zinc-300 dark:text-zinc-700">·</span>
              <span className="truncate font-medium">{institution}</span>
            </div>

            <h3 className="text-[14px] font-semibold text-zinc-950 dark:text-zinc-100 group-hover:text-indigo-600 dark:group-hover:text-indigo-400 transition-colors truncate">
              {title}
            </h3>

            <p className="text-xs text-zinc-500 dark:text-zinc-400 truncate hidden sm:block">
              {instructor} <span className="text-zinc-300 dark:text-zinc-700 mx-1">·</span> {subtopic}
            </p>
          </div>
        </div>

        {/* Middle: Clean Unboxed Tabular Metrics */}
        <div className="hidden lg:flex items-center gap-3 text-xs text-zinc-500 dark:text-zinc-400 shrink-0 font-mono tabular-nums">
          <span className="font-sans font-medium text-zinc-700 dark:text-zinc-300">{difficulty}</span>
          <span className="text-zinc-300 dark:text-zinc-700">·</span>
          <span>{durationHours}h</span>
          <span className="text-zinc-300 dark:text-zinc-700">·</span>
          <span>{lectureCount} lect</span>
          <span className="text-zinc-300 dark:text-zinc-700">·</span>
          <span
            className="text-zinc-500 dark:text-zinc-400"
            title={`Estimated reading time: ${readingStats.wordCount} words @ 200 wpm`}
          >
            {readingTime}
          </span>
          <span className="text-zinc-300 dark:text-zinc-700">·</span>
          <span className="inline-flex items-center gap-1 text-zinc-700 dark:text-zinc-300 font-medium">
            <Star className="w-3 h-3 fill-amber-500 text-amber-500" />
            {rating}
          </span>
        </div>

        {/* Right: Actions */}
        <div className="flex items-center gap-1.5 shrink-0" onClick={(e) => e.stopPropagation()}>
          {isPlayable && onPlayCourse && (
            <button
              onClick={(e) => {
                e.stopPropagation();
                onPlayCourse(course);
              }}
              className="px-3 py-1.5 bg-indigo-600 hover:bg-indigo-700 text-white rounded-lg text-xs font-semibold transition-colors inline-flex items-center gap-1.5 whitespace-nowrap"
              title="Watch full course in web player"
            >
              <Play className="w-3 h-3 fill-current" />
              <span>Watch</span>
            </button>
          )}

          <button
            onClick={(e) => onToggleBookmark(course.id, e)}
            className={`p-2 rounded-lg transition-colors ${
              isBookmarked
                ? 'text-indigo-600 dark:text-indigo-400 bg-indigo-50 dark:bg-indigo-500/10'
                : 'text-zinc-400 hover:text-zinc-900 dark:hover:text-zinc-100 hover:bg-zinc-100 dark:hover:bg-zinc-800'
            }`}
            title={isBookmarked ? 'Remove from bookmarks' : 'Add to bookmarks'}
            aria-label="Bookmark course"
          >
            <Bookmark className={`w-4 h-4 ${isBookmarked ? 'fill-current' : ''}`} />
          </button>

          <a
            href={sourceUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="p-2 text-zinc-400 hover:text-zinc-900 dark:hover:text-zinc-100 hover:bg-zinc-100 dark:hover:bg-zinc-800 rounded-lg transition-colors"
            title="Open original course platform"
            aria-label="Open course"
          >
            <ExternalLink className="w-4 h-4" />
          </a>
        </div>
      </article>
    );
  }

  // Editorial Grid Card View
  return (
    <article
      onClick={() => onSelectCourse(course)}
      className="group relative flex flex-col bg-white dark:bg-[#111114] border border-zinc-200/80 dark:border-zinc-800/85 hover:border-zinc-300 dark:hover:border-zinc-700 hover:shadow-[0_12px_32px_-12px_rgba(0,0,0,0.08)] dark:hover:shadow-[0_12px_32px_-12px_rgba(0,0,0,0.45)] rounded-2xl overflow-hidden transition-all duration-200 cursor-pointer"
    >
      {/* Artwork Surface */}
      <ArtworkThumbnail course={course} className="h-42 w-full" />

      {/* Card Body */}
      <div className="p-5 flex-1 flex flex-col justify-between gap-4">
        <div className="space-y-2">
          {/* Unboxed Metadata Row */}
          <div className="flex items-center justify-between gap-2 text-[11px] text-zinc-500 dark:text-zinc-400">
            <div className="flex items-center gap-1.5 min-w-0">
              <span className="font-mono text-zinc-400 dark:text-zinc-500 tabular-nums shrink-0">
                #{repoOrder}
              </span>
              <span className="text-zinc-300 dark:text-zinc-700">·</span>
              <span className="font-medium text-zinc-700 dark:text-zinc-300 truncate">
                {subtopic}
              </span>
              <span className="text-zinc-300 dark:text-zinc-700">·</span>
              <span className="shrink-0">{difficulty}</span>
            </div>
            <div className="inline-flex items-center gap-1 font-mono text-zinc-700 dark:text-zinc-300 font-medium shrink-0 tabular-nums">
              <Star className="w-3 h-3 fill-amber-500 text-amber-500" />
              <span>{rating}</span>
            </div>
          </div>

          {/* Course Title */}
          <h3 className="text-[15px] font-semibold tracking-tight text-zinc-950 dark:text-zinc-50 group-hover:text-indigo-600 dark:group-hover:text-indigo-400 transition-colors line-clamp-2 leading-snug">
            {title}
          </h3>

          {/* Instructor */}
          <p className="text-xs font-medium text-zinc-500 dark:text-zinc-400 truncate">
            {instructor}
          </p>

          {/* Concise Excerpt */}
          <p className="text-[12.5px] text-zinc-500 dark:text-zinc-400 line-clamp-2 leading-relaxed pt-0.5">
            {description}
          </p>
        </div>

        {/* Hairline Footer: Consolidated Tabular Specs + Actions */}
        <div className="pt-3.5 border-t border-zinc-100 dark:border-zinc-800/80 flex items-center justify-between gap-2">
          <div className="flex items-center gap-2 text-[11px] font-mono text-zinc-500 dark:text-zinc-400 tabular-nums min-w-0">
            <span className="inline-flex items-center gap-1 shrink-0">
              <Clock className="w-3 h-3 text-zinc-400 dark:text-zinc-500" />
              {durationHours}h
            </span>
            <span className="text-zinc-300 dark:text-zinc-700">·</span>
            <span className="inline-flex items-center gap-1 shrink-0">
              <Video className="w-3 h-3 text-zinc-400 dark:text-zinc-500" />
              {lectureCount}
            </span>
            <span className="text-zinc-300 dark:text-zinc-700">·</span>
            <span
              className="inline-flex items-center gap-1 truncate"
              title={`Estimated overview reading time: ${readingStats.wordCount} words @ 200 words/min`}
            >
              <BookOpen className="w-3 h-3 text-zinc-400 dark:text-zinc-500 shrink-0" />
              <span className="truncate">{readingTime}</span>
            </span>
          </div>

          {/* Interactive Actions */}
          <div className="flex items-center gap-1 shrink-0" onClick={(e) => e.stopPropagation()}>
            {isPlayable && onPlayCourse && (
              <button
                onClick={(e) => {
                  e.stopPropagation();
                  onPlayCourse(course);
                }}
                className="px-2.5 py-1 bg-indigo-600 hover:bg-indigo-700 text-white rounded-md text-[11px] font-semibold transition-colors inline-flex items-center gap-1 whitespace-nowrap"
                title="Watch course in web player"
              >
                <Play className="w-2.5 h-2.5 fill-current" />
                <span>Watch</span>
              </button>
            )}

            <button
              onClick={(e) => onToggleBookmark(course.id, e)}
              className={`p-1.5 rounded-md transition-colors ${
                isBookmarked
                  ? 'text-indigo-600 dark:text-indigo-400 bg-indigo-50 dark:bg-indigo-500/10'
                  : 'text-zinc-400 hover:text-zinc-900 dark:hover:text-zinc-100 hover:bg-zinc-100 dark:hover:bg-zinc-800'
              }`}
              title={isBookmarked ? 'Remove bookmark' : 'Bookmark course'}
              aria-label="Bookmark course"
            >
              <Bookmark className={`w-3.5 h-3.5 ${isBookmarked ? 'fill-current' : ''}`} />
            </button>

            <span className="inline-flex items-center gap-0.5 text-[11px] font-semibold text-zinc-700 dark:text-zinc-300 group-hover:text-indigo-600 dark:group-hover:text-indigo-400 pl-1 transition-colors">
              <ArrowRight className="w-3.5 h-3.5 group-hover:translate-x-0.5 transition-transform" />
            </span>
          </div>
        </div>
      </div>
    </article>
  );
};
