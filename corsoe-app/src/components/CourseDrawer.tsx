import React, { useState, useEffect } from 'react';
import {
  X,
  ExternalLink,
  Bookmark,
  BookOpen,
  Star,
  CheckCircle2,
  FolderPlus,
  StickyNote,
  ArrowRight,
  GitBranch,
  Play,
  Maximize2,
  Circle,
  Check
} from 'lucide-react';
import { Course, UserCollection } from '../types/index.ts';
import { ArtworkThumbnail } from './ArtworkThumbnail.tsx';
import { COURSES_DATA } from '../data/coursesData.ts';
import { calculateEstimatedReadingTime, getCourseFullDepthReadingStats } from '../utils/readingTime.ts';

interface CourseDrawerProps {
  course: Course | null;
  onClose: () => void;
  isBookmarked: boolean;
  onToggleBookmark: (courseId: string) => void;
  collections: UserCollection[];
  onToggleCourseInCollection: (collectionId: string, courseId: string) => void;
  userNotes: Record<string, string>;
  onSaveNote: (courseId: string, note: string) => void;
  onSelectCourse: (course: Course) => void;
  onSearchPrerequisite: (prereq: string) => void;
  onPlayCourse?: (course: Course, initialLessonId?: number) => void;
  onRecordPlayback?: (courseId: string, lessonId: number) => void;
  completedLessons?: number[];
  onToggleLessonComplete?: (courseId: string, lessonId: number) => void;
}

export const CourseDrawer: React.FC<CourseDrawerProps> = ({
  course,
  onClose,
  isBookmarked,
  onToggleBookmark,
  collections,
  onToggleCourseInCollection,
  userNotes,
  onSaveNote,
  onSelectCourse,
  onSearchPrerequisite,
  onPlayCourse,
  onRecordPlayback,
  completedLessons = [],
  onToggleLessonComplete,
}) => {
  const [activeTab, setActiveTab] = useState<'syllabus' | 'outcomes' | 'notes'>('syllabus');
  const [currentNote, setCurrentNote] = useState('');
  const [isSavedToastVisible, setIsSavedToastVisible] = useState(false);
  const [showInlinePreview, setShowInlinePreview] = useState(false);
  const [useHtml5Inline, setUseHtml5Inline] = useState(false);

  useEffect(() => {
    if (course) {
      setCurrentNote(userNotes[course.id] || '');
      setShowInlinePreview(false);
      setUseHtml5Inline(false);
    }
  }, [course, userNotes]);

  useEffect(() => {
    if (!course) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        onClose();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [course, onClose]);

  if (!course) return null;

  const descReadingStats = calculateEstimatedReadingTime(course.description, 200);
  const fullStats = getCourseFullDepthReadingStats(course);
  const firstDriveFileId = course.modules.find((m) => Boolean(m.driveFileId))?.driveFileId;
  const isDriveCourse = course.platform === 'Google Drive' || Boolean(firstDriveFileId);
  const isPlayable = Boolean(
    course.playlistId ||
      course.platform === 'YouTube' ||
      isDriveCourse ||
      course.modules.some((m) => Boolean(m.youtubeId))
  );

  const handleSaveNote = () => {
    onSaveNote(course.id, currentNote);
    setIsSavedToastVisible(true);
    setTimeout(() => setIsSavedToastVisible(false), 2000);
  };

  const relatedCourses = COURSES_DATA.filter(
    (c) => c.category === course.category && c.id !== course.id
  ).slice(0, 3);

  const completedCount = course.modules.filter((m) => completedLessons.includes(m.id)).length;

  return (
    <div className="fixed inset-0 z-50 overflow-hidden">
      {/* Backdrop */}
      <div
        onClick={onClose}
        className="absolute inset-0 bg-zinc-950/50 backdrop-blur-xs animate-fade-in"
        aria-hidden="true"
      />

      {/* Slide-over Editorial Panel */}
      <aside aria-label="Course details" className="absolute inset-y-0 right-0 max-w-full flex sm:pl-10">
        <div className="w-screen max-w-xl bg-white dark:bg-[#111114] shadow-2xl flex flex-col h-full border-l border-zinc-200/80 dark:border-zinc-800/80 animate-slide-in-right">
          {/* Sticky Top Action Bar */}
          <div className="h-14 px-5 sm:px-6 border-b border-zinc-200/75 dark:border-zinc-800/80 flex items-center justify-between bg-white/95 dark:bg-[#111114]/95 backdrop-blur-md shrink-0">
            <div className="flex items-center gap-2 text-xs min-w-0">
              <span className="font-mono font-semibold text-indigo-600 dark:text-indigo-400 shrink-0">
                #{course.repoOrder} {course.code}
              </span>
              <span className="text-zinc-300 dark:text-zinc-700">·</span>
              <span className="font-medium text-zinc-600 dark:text-zinc-400 truncate">
                {course.institution}
              </span>
            </div>

            <div className="flex items-center gap-1 shrink-0">
              <button
                onClick={() => onToggleBookmark(course.id)}
                className={`p-2 rounded-lg transition-colors ${
                  isBookmarked
                    ? 'text-indigo-600 dark:text-indigo-400 bg-indigo-50 dark:bg-indigo-500/10'
                    : 'text-zinc-400 hover:text-zinc-900 dark:hover:text-white hover:bg-zinc-100 dark:hover:bg-zinc-800'
                }`}
                title={isBookmarked ? 'Remove bookmark' : 'Bookmark course'}
                aria-label="Bookmark course"
              >
                <Bookmark className={`w-4 h-4 ${isBookmarked ? 'fill-current' : ''}`} />
              </button>

              <button
                onClick={onClose}
                className="p-2 text-zinc-400 hover:text-zinc-900 dark:hover:text-white hover:bg-zinc-100 dark:hover:bg-zinc-800 rounded-lg transition-colors"
                title="Close drawer (Esc)"
                aria-label="Close drawer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
          </div>

          {/* Scrollable Content */}
          <div className="flex-1 overflow-y-auto">
            {/* Architectural Visual Header */}
            <ArtworkThumbnail course={course} className="h-48 w-full" />

            <div className="p-6 space-y-6">
              {/* Repo Origin + Display Title + Faculty */}
              <div className="space-y-2.5">
                <div className="inline-flex items-center gap-1.5 text-[11px] font-mono text-indigo-600 dark:text-indigo-400">
                  <GitBranch className="w-3 h-3 shrink-0" />
                  <span>
                    {course.repoSource === 'zero-to-ai'
                      ? `PavanMudigonda / zero-to-ai · Phase ${course.repoOrder < 10 ? '0' + course.repoOrder : course.repoOrder}`
                      : course.repoSource === 'coding-interview-university'
                      ? `John Washam / coding-interview-university · Topic #${course.repoOrder}`
                      : course.repoSource === 'ai-engineering-from-scratch'
                      ? `Rohit G / ai-engineering-from-scratch · Phase ${course.repoOrder}`
                      : course.repoSource === 'ethical-hacking-drive'
                      ? `Google Drive Masterclass · Module ${course.repoOrder < 10 ? '0' + course.repoOrder : course.repoOrder}`
                      : course.repoSource === 'ethical-hacking-scratch'
                      ? `Google Drive · Learn Ethical Hacking From Scratch · Part ${course.repoOrder < 10 ? '0' + course.repoOrder : course.repoOrder}`
                      : course.repoSource === 'open-culture-engineering'
                      ? `Open Culture · Engineering Course #${course.repoOrder < 10 ? '0' + course.repoOrder : course.repoOrder}`
                      : course.repoSource === 'open-culture-physics'
                      ? `Open Culture · Physics Course #${course.repoOrder < 10 ? '0' + course.repoOrder : course.repoOrder}`
                      : course.repoSource === 'open-culture-math'
                      ? `Open Culture · Mathematics Course #${course.repoOrder < 10 ? '0' + course.repoOrder : course.repoOrder}`
                      : course.repoSource === 'open-culture-astronomy'
                      ? `Open Culture · Astronomy Course #${course.repoOrder < 10 ? '0' + course.repoOrder : course.repoOrder}`
                      : course.repoSource === 'open-culture-cs'
                      ? `Open Culture · Computer Science Course #${course.repoOrder < 10 ? '0' + course.repoOrder : course.repoOrder}`
                      : course.repoSource === 'open-culture-biology'
                      ? `Open Culture · Biology Course #${course.repoOrder < 10 ? '0' + course.repoOrder : course.repoOrder}`
                      : course.repoSource === 'custom'
                      ? 'Custom Catalog Index'
                      : `Developer-Y / ${course.repoSource} · Entry #${course.repoOrder}`}
                  </span>
                </div>

                <h2 className="font-display text-2xl font-semibold text-zinc-950 dark:text-white tracking-tight leading-snug">
                  {course.title}
                </h2>

                <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-zinc-500 dark:text-zinc-400">
                  <span className="font-semibold text-zinc-800 dark:text-zinc-200">{course.instructor}</span>
                  <span className="text-zinc-300 dark:text-zinc-700">·</span>
                  <span>{course.institution}</span>
                  <span className="text-zinc-300 dark:text-zinc-700">·</span>
                  <span className="inline-flex items-center gap-1 font-mono text-zinc-800 dark:text-zinc-200 font-semibold tabular-nums">
                    <Star className="w-3.5 h-3.5 fill-amber-500 text-amber-500" />
                    {course.rating}
                  </span>
                  <span className="text-zinc-300 dark:text-zinc-700">·</span>
                  <span className="font-mono text-zinc-400 dark:text-zinc-500">{course.viewsEstimate}</span>
                </div>
              </div>

              {/* Primary Playback / External Source Action Panel */}
              {isPlayable ? (
                <div className="p-4 rounded-2xl bg-zinc-50 dark:bg-zinc-900/70 border border-zinc-200/80 dark:border-zinc-800 space-y-3.5">
                  <div className="flex items-center justify-between gap-2">
                    <div>
                      <div className="text-xs font-semibold text-zinc-950 dark:text-white flex items-center gap-1.5">
                        <Play className="w-3.5 h-3.5 text-indigo-600 dark:text-indigo-400 fill-current" />
                        <span>Web Video Courseware</span>
                      </div>
                      <p className="text-[11px] text-zinc-500 dark:text-zinc-400 mt-0.5">
                        Playable directly in Athenaeum · {course.lectureCount} lectures
                      </p>
                    </div>
                    <span className="text-[11px] font-mono font-medium text-emerald-700 dark:text-emerald-400">
                      In-App Ready
                    </span>
                  </div>

                  {showInlinePreview && (
                    <div className="space-y-2 animate-fade-in">
                      <div className="relative aspect-video w-full rounded-xl overflow-hidden bg-black border border-zinc-800 shadow-lg">
                        {firstDriveFileId && useHtml5Inline ? (
                          <video
                            key={`drawer-stream-${firstDriveFileId}`}
                            src={`/api/drive-stream/${encodeURIComponent(firstDriveFileId)}`}
                            controls
                            autoPlay
                            playsInline
                            preload="auto"
                            onError={() => setUseHtml5Inline(false)}
                            className="w-full h-full object-contain bg-black"
                          />
                        ) : (
                          <iframe
                            src={
                              firstDriveFileId
                                ? `https://drive.google.com/file/d/${firstDriveFileId}/preview`
                                : course.playlistId
                                ? `https://www.youtube-nocookie.com/embed/videoseries?list=${course.playlistId}&autoplay=1&enablejsapi=1&rel=0`
                                : course.sourceUrl.replace('watch?v=', 'embed/')
                            }
                            title={course.title}
                            className="w-full h-full border-0"
                            allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; fullscreen; web-share"
                            allowFullScreen
                          />
                        )}
                      </div>
                      <div className="flex items-center justify-between gap-2 text-[11px] font-mono text-zinc-500">
                        <span>
                          {isDriveCourse
                            ? useHtml5Inline
                              ? 'Streaming Lecture 1 via HTML5 stream'
                              : 'Streaming Lecture 1 via adaptive Drive CDN'
                            : 'Streaming official YouTube playlist'}
                        </span>
                        <div className="flex items-center gap-3">
                          {isDriveCourse && (
                            <button
                              onClick={() => setUseHtml5Inline((v) => !v)}
                              className="text-indigo-600 dark:text-indigo-400 hover:underline"
                            >
                              {useHtml5Inline ? 'Use Fast CDN' : 'HTML5 Stream'}
                            </button>
                          )}
                          <button
                            onClick={() => setShowInlinePreview(false)}
                            className="hover:text-zinc-900 dark:hover:text-zinc-200 underline"
                          >
                            Hide preview
                          </button>
                        </div>
                      </div>
                    </div>
                  )}

                  <div className="flex flex-col sm:flex-row gap-2">
                    {onPlayCourse && (
                      <button
                        onClick={() => onPlayCourse(course)}
                        className="flex-1 inline-flex items-center justify-center gap-2 py-2.5 px-4 bg-indigo-600 hover:bg-indigo-700 text-white font-semibold text-xs rounded-xl transition-colors"
                      >
                        <Play className="w-3.5 h-3.5 fill-current" />
                        <span>Watch in Web Player</span>
                        <Maximize2 className="w-3 h-3 opacity-80" />
                      </button>
                    )}

                    <button
                      onClick={() => {
                        const next = !showInlinePreview;
                        setShowInlinePreview(next);
                        if (next) {
                          onRecordPlayback?.(course.id, course.modules?.[0]?.id ?? 1);
                        }
                      }}
                      className="px-3.5 py-2.5 bg-white dark:bg-zinc-900 hover:bg-zinc-100 dark:hover:bg-zinc-800 border border-zinc-200/90 dark:border-zinc-700 text-zinc-700 dark:text-zinc-200 font-medium text-xs rounded-xl transition-colors whitespace-nowrap"
                    >
                      {showInlinePreview ? 'Hide Inline' : 'Preview Here'}
                    </button>

                    <a
                      href={course.sourceUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="p-2.5 text-zinc-500 hover:text-zinc-950 dark:hover:text-white bg-white dark:bg-zinc-900 border border-zinc-200/90 dark:border-zinc-700 rounded-xl transition-colors inline-flex items-center justify-center"
                      title={isDriveCourse ? 'Open course folder on Google Drive' : 'Open on YouTube external platform'}
                    >
                      <ExternalLink className="w-3.5 h-3.5" />
                    </a>
                  </div>
                </div>
              ) : (
                <div className="p-4 rounded-2xl bg-zinc-50 dark:bg-zinc-900/70 border border-zinc-200/80 dark:border-zinc-800 space-y-3">
                  <div className="flex items-center justify-between gap-2">
                    <div>
                      <span className="text-xs font-semibold text-zinc-950 dark:text-white block">
                        External Academic Source
                      </span>
                      <span className="text-[11px] text-zinc-500 dark:text-zinc-400">
                        Free, publicly accessible university lectures
                      </span>
                    </div>
                    <span className="text-[11px] font-mono text-indigo-600 dark:text-indigo-400 font-medium">
                      {course.platform}
                    </span>
                  </div>

                  <a
                    href={course.sourceUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="w-full inline-flex items-center justify-center gap-2 py-2.5 px-4 bg-zinc-950 hover:bg-zinc-800 dark:bg-white dark:hover:bg-zinc-200 text-white dark:text-zinc-950 font-semibold text-xs rounded-xl transition-colors"
                  >
                    <span>Open Course on {course.platform}</span>
                    <ExternalLink className="w-3.5 h-3.5" />
                  </a>
                </div>
              )}

              {/* Clean 4-Column Hairline Specs Grid */}
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-px bg-zinc-200/80 dark:bg-zinc-800/80 rounded-xl overflow-hidden border border-zinc-200/80 dark:border-zinc-800/80">
                <div className="bg-white dark:bg-[#111114] p-3">
                  <span className="text-[10px] font-mono uppercase tracking-wider text-zinc-400 dark:text-zinc-500 block">
                    Difficulty
                  </span>
                  <span className="text-xs font-semibold text-zinc-950 dark:text-zinc-100 mt-0.5 block">
                    {course.difficulty}
                  </span>
                </div>
                <div className="bg-white dark:bg-[#111114] p-3">
                  <span className="text-[10px] font-mono uppercase tracking-wider text-zinc-400 dark:text-zinc-500 block">
                    Duration
                  </span>
                  <span className="text-xs font-mono font-semibold text-zinc-950 dark:text-zinc-100 mt-0.5 block tabular-nums">
                    {course.durationHours} Hours
                  </span>
                </div>
                <div className="bg-white dark:bg-[#111114] p-3">
                  <span className="text-[10px] font-mono uppercase tracking-wider text-zinc-400 dark:text-zinc-500 block">
                    Lectures
                  </span>
                  <span className="text-xs font-mono font-semibold text-zinc-950 dark:text-zinc-100 mt-0.5 block tabular-nums">
                    {course.lectureCount}
                  </span>
                </div>
                <div
                  className="bg-white dark:bg-[#111114] p-3"
                  title={`Overview: ${descReadingStats.wordCount} words (~${descReadingStats.seconds}s) · Full syllabus: ${fullStats.wordCount} words`}
                >
                  <span className="text-[10px] font-mono uppercase tracking-wider text-zinc-400 dark:text-zinc-500 block">
                    Est. Read
                  </span>
                  <span className="text-xs font-mono font-semibold text-indigo-600 dark:text-indigo-400 mt-0.5 block tabular-nums">
                    {descReadingStats.formattedDuration}
                  </span>
                </div>
              </div>

              {/* Overview & Description (Clean, Single Consolidated Reading Footnote) */}
              <div className="space-y-2.5">
                <div className="flex items-center justify-between">
                  <h4 className="text-[11px] font-mono font-semibold uppercase tracking-[0.12em] text-zinc-400 dark:text-zinc-500">
                    Overview
                  </h4>
                  <span className="text-[11px] font-mono text-zinc-400 dark:text-zinc-500 inline-flex items-center gap-1 tabular-nums">
                    <BookOpen className="w-3 h-3" />
                    {descReadingStats.wordCount} words · {descReadingStats.formattedDuration}
                  </span>
                </div>
                <p className="text-[13.5px] text-zinc-600 dark:text-zinc-300 leading-relaxed">
                  {course.description}
                </p>
              </div>

              {/* Prerequisites */}
              {course.prerequisites.length > 0 && (
                <div className="space-y-2">
                  <h4 className="text-[11px] font-mono font-semibold uppercase tracking-[0.12em] text-zinc-400 dark:text-zinc-500">
                    Recommended Prerequisites
                  </h4>
                  <div className="flex flex-wrap gap-1.5">
                    {course.prerequisites.map((prereq, idx) => (
                      <button
                        key={idx}
                        onClick={() => onSearchPrerequisite(prereq)}
                        className="px-2.5 py-1 text-xs text-zinc-700 dark:text-zinc-300 bg-zinc-100/80 dark:bg-zinc-900 hover:bg-indigo-50 dark:hover:bg-indigo-500/15 hover:text-indigo-700 dark:hover:text-indigo-300 border border-zinc-200/70 dark:border-zinc-800 rounded-lg transition-colors text-left"
                        title="Click to search catalog for foundation courses"
                      >
                        {prereq}
                      </button>
                    ))}
                  </div>
                </div>
              )}

              {/* Tab Navigation */}
              <div className="border-b border-zinc-200/80 dark:border-zinc-800">
                <div className="flex gap-6 text-[13px] font-medium">
                  <button
                    onClick={() => setActiveTab('syllabus')}
                    className={`relative pb-3 transition-colors ${
                      activeTab === 'syllabus'
                        ? 'text-zinc-950 dark:text-white font-semibold'
                        : 'text-zinc-500 dark:text-zinc-400 hover:text-zinc-900 dark:hover:text-zinc-200'
                    }`}
                  >
                    <span>Syllabus ({course.modules.length})</span>
                    {completedCount > 0 && (
                      <span className="ml-1.5 font-mono text-[11px] text-emerald-600 dark:text-emerald-400 tabular-nums">
                        {completedCount}/{course.modules.length}
                      </span>
                    )}
                    {activeTab === 'syllabus' && (
                      <span className="absolute inset-x-0 bottom-0 h-[2px] bg-zinc-950 dark:bg-white rounded-full" />
                    )}
                  </button>

                  <button
                    onClick={() => setActiveTab('outcomes')}
                    className={`relative pb-3 transition-colors ${
                      activeTab === 'outcomes'
                        ? 'text-zinc-950 dark:text-white font-semibold'
                        : 'text-zinc-500 dark:text-zinc-400 hover:text-zinc-900 dark:hover:text-zinc-200'
                    }`}
                  >
                    <span>Outcomes</span>
                    {activeTab === 'outcomes' && (
                      <span className="absolute inset-x-0 bottom-0 h-[2px] bg-zinc-950 dark:bg-white rounded-full" />
                    )}
                  </button>

                  <button
                    onClick={() => setActiveTab('notes')}
                    className={`relative pb-3 transition-colors inline-flex items-center gap-1.5 ${
                      activeTab === 'notes'
                        ? 'text-zinc-950 dark:text-white font-semibold'
                        : 'text-zinc-500 dark:text-zinc-400 hover:text-zinc-900 dark:hover:text-zinc-200'
                    }`}
                  >
                    <StickyNote className="w-3.5 h-3.5" />
                    <span>My Notes</span>
                    {userNotes[course.id] && (
                      <span className="w-1.5 h-1.5 rounded-full bg-indigo-600 dark:bg-indigo-400" />
                    )}
                    {activeTab === 'notes' && (
                      <span className="absolute inset-x-0 bottom-0 h-[2px] bg-zinc-950 dark:bg-white rounded-full" />
                    )}
                  </button>
                </div>
              </div>

              {/* Tab 1: Syllabus */}
              {activeTab === 'syllabus' && (
                <div className="space-y-2">
                  <div className="divide-y divide-zinc-100 dark:divide-zinc-800/80 border border-zinc-200/80 dark:border-zinc-800/80 rounded-xl overflow-hidden">
                    {course.modules.map((mod) => {
                      const isCompleted = completedLessons.includes(mod.id);
                      return (
                        <div
                          key={mod.id}
                          onClick={() => onPlayCourse?.(course, mod.id)}
                          className="group px-3.5 py-3 bg-white dark:bg-[#111114] hover:bg-zinc-50 dark:hover:bg-zinc-900/80 flex items-center justify-between gap-3 text-xs transition-colors cursor-pointer"
                        >
                          <div className="flex items-center gap-3 min-w-0">
                            {onToggleLessonComplete ? (
                              <button
                                onClick={(e) => {
                                  e.stopPropagation();
                                  onToggleLessonComplete(course.id, mod.id);
                                }}
                                className="text-zinc-400 hover:text-emerald-600 dark:hover:text-emerald-400 transition-colors shrink-0"
                                title={isCompleted ? 'Mark incomplete' : 'Mark completed'}
                                aria-label={isCompleted ? 'Mark incomplete' : 'Mark completed'}
                              >
                                {isCompleted ? (
                                  <CheckCircle2 className="w-4 h-4 text-emerald-600 dark:text-emerald-400" />
                                ) : (
                                  <Circle className="w-4 h-4 text-zinc-300 dark:text-zinc-700 group-hover:text-zinc-500" />
                                )}
                              </button>
                            ) : (
                              <span className="font-mono text-[11px] text-zinc-400 w-5 text-center shrink-0 tabular-nums">
                                {mod.id}
                              </span>
                            )}
                            <div className="min-w-0">
                              <span
                                className={`font-medium block truncate transition-colors ${
                                  isCompleted
                                    ? 'text-zinc-400 dark:text-zinc-500 line-through'
                                    : 'text-zinc-900 dark:text-zinc-100 group-hover:text-indigo-600 dark:group-hover:text-indigo-400'
                                }`}
                              >
                                {mod.title}
                              </span>
                              {mod.topic && (
                                <span className="text-[11px] text-zinc-400 dark:text-zinc-500 block truncate">
                                  {mod.topic}
                                </span>
                              )}
                            </div>
                          </div>

                          <div className="flex items-center gap-2.5 shrink-0 font-mono text-[11px] text-zinc-400 dark:text-zinc-500 tabular-nums">
                            <span>{mod.duration}</span>
                            {onPlayCourse && (
                              <span className="w-6 h-6 rounded-full bg-zinc-100 dark:bg-zinc-800 group-hover:bg-indigo-600 text-zinc-600 dark:text-zinc-300 group-hover:text-white flex items-center justify-center transition-colors">
                                <Play className="w-2.5 h-2.5 ml-0.5 fill-current" />
                              </span>
                            )}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                  {course.lectureCount > course.modules.length && (
                    <p className="text-xs text-zinc-400 dark:text-zinc-500 text-center pt-1.5">
                      + {course.lectureCount - course.modules.length} additional lectures available on official platform
                    </p>
                  )}
                </div>
              )}

              {/* Tab 2: Learning Outcomes */}
              {activeTab === 'outcomes' && (
                <ul className="space-y-3 text-[13px] text-zinc-600 dark:text-zinc-300">
                  {course.learningOutcomes.map((outcome, idx) => (
                    <li key={idx} className="flex items-start gap-2.5">
                      <CheckCircle2 className="w-4 h-4 text-emerald-600 dark:text-emerald-400 shrink-0 mt-0.5" />
                      <span className="leading-relaxed">{outcome}</span>
                    </li>
                  ))}
                </ul>
              )}

              {/* Tab 3: Study Notes */}
              {activeTab === 'notes' && (
                <div className="space-y-3">
                  <p className="text-xs text-zinc-500 dark:text-zinc-400 leading-relaxed">
                    Save personal study plans, lecture takeaways, or problem set milestones. Notes are stored locally in your browser.
                  </p>
                  <textarea
                    value={currentNote}
                    onChange={(e) => setCurrentNote(e.target.value)}
                    placeholder="Write your study notes, key formulas, or milestones..."
                    rows={6}
                    className="w-full p-3.5 text-xs bg-zinc-50 dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800 rounded-xl text-zinc-950 dark:text-zinc-100 placeholder:text-zinc-400 focus:outline-none focus:border-indigo-500 focus:ring-2 focus:ring-indigo-500/15 font-mono leading-relaxed"
                  />
                  <div className="flex items-center justify-between">
                    <button
                      onClick={handleSaveNote}
                      className="px-4 py-2 bg-zinc-950 hover:bg-zinc-800 dark:bg-white dark:hover:bg-zinc-200 text-white dark:text-zinc-950 text-xs font-semibold rounded-lg transition-colors"
                    >
                      Save Notes
                    </button>
                    {isSavedToastVisible && (
                      <span className="text-xs text-emerald-600 dark:text-emerald-400 font-medium inline-flex items-center gap-1 animate-fade-in">
                        <Check className="w-3.5 h-3.5" />
                        Notes saved
                      </span>
                    )}
                  </div>
                </div>
              )}

              {/* Collection Management */}
              <div className="pt-2 border-t border-zinc-200/75 dark:border-zinc-800/80 space-y-3">
                <div className="flex items-center justify-between">
                  <h4 className="text-[11px] font-mono font-semibold uppercase tracking-[0.12em] text-zinc-400 dark:text-zinc-500">
                    Learning Collections
                  </h4>
                  <span className="text-[11px] font-mono text-zinc-400 dark:text-zinc-500 tabular-nums">
                    {collections.length} total
                  </span>
                </div>
                {collections.length === 0 ? (
                  <p className="text-xs text-zinc-400 dark:text-zinc-500">
                    Create a collection in the sidebar to organize courses into custom curricula.
                  </p>
                ) : (
                  <div className="space-y-1.5">
                    {collections.map((col) => {
                      const isInCol = col.courseIds.includes(course.id);
                      return (
                        <button
                          key={col.id}
                          onClick={() => onToggleCourseInCollection(col.id, course.id)}
                          className={`w-full flex items-center justify-between px-3 py-2.5 rounded-xl text-xs font-medium border transition-all ${
                            isInCol
                              ? 'bg-indigo-50/70 dark:bg-indigo-500/10 border-indigo-300 dark:border-indigo-500/40 text-indigo-950 dark:text-indigo-200'
                              : 'bg-white dark:bg-zinc-900/50 border-zinc-200/80 dark:border-zinc-800 text-zinc-600 dark:text-zinc-300 hover:bg-zinc-50 dark:hover:bg-zinc-800/80'
                          }`}
                        >
                          <div className="flex items-center gap-2 min-w-0">
                            <FolderPlus className={`w-3.5 h-3.5 shrink-0 ${isInCol ? 'text-indigo-600 dark:text-indigo-400' : 'text-zinc-400'}`} />
                            <span className="truncate">{col.name}</span>
                          </div>
                          <span className={`text-[11px] font-mono shrink-0 ${isInCol ? 'text-indigo-600 dark:text-indigo-400 font-semibold' : 'text-zinc-400'}`}>
                            {isInCol ? 'Included' : '+ Add'}
                          </span>
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>

              {/* Related Courses */}
              {relatedCourses.length > 0 && (
                <div className="pt-2 border-t border-zinc-200/75 dark:border-zinc-800/80 space-y-3">
                  <h4 className="text-[11px] font-mono font-semibold uppercase tracking-[0.12em] text-zinc-400 dark:text-zinc-500">
                    Related Courses
                  </h4>
                  <div className="space-y-2">
                    {relatedCourses.map((rel) => (
                      <div
                        key={rel.id}
                        onClick={() => onSelectCourse(rel)}
                        className="p-3 bg-white dark:bg-zinc-900/60 hover:bg-zinc-50 dark:hover:bg-zinc-800/80 border border-zinc-200/80 dark:border-zinc-800 rounded-xl flex items-center justify-between gap-3 cursor-pointer transition-colors group"
                      >
                        <div className="min-w-0">
                          <div className="text-[10px] font-mono text-indigo-600 dark:text-indigo-400 font-semibold mb-0.5">
                            #{rel.repoOrder} {rel.code} · {rel.institution}
                          </div>
                          <h5 className="text-xs font-semibold text-zinc-950 dark:text-white group-hover:text-indigo-600 dark:group-hover:text-indigo-400 transition-colors truncate">
                            {rel.title}
                          </h5>
                          <p className="text-[11px] text-zinc-500 dark:text-zinc-400 truncate">
                            {rel.instructor}
                          </p>
                        </div>
                        <ArrowRight className="w-3.5 h-3.5 text-zinc-400 group-hover:text-indigo-600 dark:group-hover:text-indigo-400 shrink-0 group-hover:translate-x-0.5 transition-transform" />
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>
          </div>
        </div>
      </aside>
    </div>
  );
};
