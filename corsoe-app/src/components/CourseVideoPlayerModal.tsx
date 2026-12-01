import React, { useState, useEffect, useRef } from 'react';
import {
  X,
  Play,
  SkipBack,
  SkipForward,
  CheckCircle2,
  Circle,
  ExternalLink,
  BookOpen,
  StickyNote,
  Clock,
  Search,
  Check,
  Sparkles,
  Maximize2,
  Minimize2,
  Copy,
  ListVideo,
  Loader2,
  Shield,
  Gauge,
  RefreshCw
} from 'lucide-react';
import { Course } from '../types/index.ts';

interface CourseVideoPlayerModalProps {
  course: Course | null;
  initialLessonId?: number;
  isOpen: boolean;
  onClose: () => void;
  completedLessons: number[];
  onToggleLessonComplete: (courseId: string, lessonId: number) => void;
  userNotes: Record<string, string>;
  onSaveNote: (courseId: string, note: string) => void;
  onLessonChange?: (courseId: string, lessonId: number) => void;
}

export const CourseVideoPlayerModal: React.FC<CourseVideoPlayerModalProps> = ({
  course,
  initialLessonId = 1,
  isOpen,
  onClose,
  completedLessons = [],
  onToggleLessonComplete,
  userNotes,
  onSaveNote,
  onLessonChange,
}) => {
  const [activeLessonId, setActiveLessonId] = useState<number>(initialLessonId);
  const [searchQuery, setSearchQuery] = useState('');
  const [isWidescreen, setIsWidescreen] = useState(false);
  const [activeTab, setActiveTab] = useState<'overview' | 'notes' | 'cheatsheet'>('overview');
  const [noteContent, setNoteContent] = useState('');
  const [copiedLink, setCopiedLink] = useState(false);
  const [noteSavedFeedback, setNoteSavedFeedback] = useState(false);
  const [isStreamLoading, setIsStreamLoading] = useState(true);
  const [isBuffering, setIsBuffering] = useState(false);
  const [drivePlayerMode, setDrivePlayerMode] = useState<'embed' | 'stream'>('embed');
  const [streamFallbackNotice, setStreamFallbackNotice] = useState(false);
  const [playbackRate, setPlaybackRate] = useState<number>(() => {
    try {
      const saved = localStorage.getItem('athenaeum_playback_rate');
      const parsed = saved ? parseFloat(saved) : 1;
      return [0.75, 1, 1.25, 1.5, 1.75, 2].includes(parsed) ? parsed : 1;
    } catch {
      return 1;
    }
  });
  const [autoAdvance, setAutoAdvance] = useState<boolean>(true);
  const playlistContainerRef = useRef<HTMLDivElement>(null);
  const videoRef = useRef<HTMLVideoElement>(null);

  useEffect(() => {
    if (isOpen) {
      setActiveLessonId(initialLessonId);
      setSearchQuery('');
      setIsStreamLoading(true);
      setIsBuffering(false);
      setDrivePlayerMode('embed');
      setStreamFallbackNotice(false);
    }
  }, [isOpen, initialLessonId]);

  useEffect(() => {
    setIsStreamLoading(true);
    setIsBuffering(false);
    setStreamFallbackNotice(false);
  }, [course?.id, activeLessonId, drivePlayerMode]);

  useEffect(() => {
    if (!isStreamLoading) return;
    const timer = window.setTimeout(() => setIsStreamLoading(false), 3500);
    return () => window.clearTimeout(timer);
  }, [isStreamLoading, course?.id, activeLessonId, drivePlayerMode]);

  useEffect(() => {
    try {
      localStorage.setItem('athenaeum_playback_rate', playbackRate.toString());
    } catch {}
    if (videoRef.current) {
      videoRef.current.playbackRate = playbackRate;
    }
  }, [playbackRate]);

  useEffect(() => {
    if (course) {
      setNoteContent(userNotes[course.id] || '');
    }
  }, [course, userNotes]);

  const modules = course?.modules || [];
  const currentModule =
    modules.find((m) => m.id === activeLessonId) ||
    modules[0] || {
      id: 1,
      title: course?.title || 'Lecture',
      duration: '25m',
      topic: 'Lecture',
    };
  const currentIndex = modules.findIndex((m) => m.id === currentModule.id);
  const hasPrev = currentIndex > 0;
  const hasNext = currentIndex < modules.length - 1;

  const selectLesson = (lessonId: number) => {
    setActiveLessonId(lessonId);
    if (course && onLessonChange) {
      onLessonChange(course.id, lessonId);
    }
  };

  useEffect(() => {
    if (!isOpen || !course) return;

    const handleKeyDown = (e: KeyboardEvent) => {
      if (
        document.activeElement?.tagName === 'TEXTAREA' ||
        document.activeElement?.tagName === 'INPUT'
      ) {
        return;
      }

      if (e.key === 'Escape') {
        onClose();
      } else if (e.key === ' ' && videoRef.current && drivePlayerMode === 'stream') {
        e.preventDefault();
        if (videoRef.current.paused) {
          videoRef.current.play().catch(() => {});
        } else {
          videoRef.current.pause();
        }
      } else if ((e.key === 'ArrowRight' || e.key === 'n' || e.key === 'N') && hasNext) {
        const nextId = modules[currentIndex + 1].id;
        setActiveLessonId(nextId);
        onLessonChange?.(course.id, nextId);
      } else if ((e.key === 'ArrowLeft' || e.key === 'p' || e.key === 'P') && hasPrev) {
        const prevId = modules[currentIndex - 1].id;
        setActiveLessonId(prevId);
        onLessonChange?.(course.id, prevId);
      } else if (e.key === 'm' || e.key === 'M') {
        onToggleLessonComplete(course.id, currentModule.id);
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isOpen, course, currentIndex, hasNext, hasPrev, modules, currentModule.id, drivePlayerMode, onClose, onToggleLessonComplete, onLessonChange]);

  if (!isOpen || !course) return null;

  const handlePrevLesson = () => {
    if (hasPrev) {
      selectLesson(modules[currentIndex - 1].id);
    }
  };

  const handleNextLesson = () => {
    if (hasNext) {
      selectLesson(modules[currentIndex + 1].id);
    }
  };

  const isCurrentCompleted = completedLessons.includes(currentModule.id);
  const completedCount = completedLessons.filter((id) =>
    modules.some((m) => m.id === id)
  ).length;
  const progressPercent =
    modules.length > 0 ? Math.round((completedCount / modules.length) * 100) : 0;

  const filteredModules = modules.filter(
    (m) =>
      m.title.toLowerCase().includes(searchQuery.toLowerCase()) ||
      (m.topic && m.topic.toLowerCase().includes(searchQuery.toLowerCase()))
  );

  const isDriveStream = Boolean(currentModule.driveFileId);
  const directStreamUrl = currentModule.driveFileId
    ? `/api/drive-stream/${encodeURIComponent(currentModule.driveFileId)}`
    : null;
  const playlistParam =
    course.playlistId ||
    (course.sourceUrl.includes('list=')
      ? course.sourceUrl.split('list=')[1]?.split('&')[0]
      : '');
  const zeroBasedIndex = Math.max(0, currentIndex);

  const embedUrl = currentModule.driveFileId
    ? `https://drive.google.com/file/d/${currentModule.driveFileId}/preview`
    : currentModule.youtubeId
    ? `https://www.youtube-nocookie.com/embed/${currentModule.youtubeId}?autoplay=1&enablejsapi=1&rel=0`
    : playlistParam
    ? `https://www.youtube-nocookie.com/embed/videoseries?list=${playlistParam}&index=${zeroBasedIndex}&autoplay=1&enablejsapi=1&rel=0`
    : course.sourceUrl.includes('youtu')
    ? course.sourceUrl.replace('watch?v=', 'embed/')
    : course.sourceUrl;

  const externalWatchUrl = currentModule.driveFileId
    ? `https://drive.google.com/file/d/${currentModule.driveFileId}/view`
    : course.sourceUrl;

  const handleVideoEnded = () => {
    if (!isCurrentCompleted) {
      onToggleLessonComplete(course.id, currentModule.id);
    }
    if (autoAdvance && hasNext) {
      selectLesson(modules[currentIndex + 1].id);
    }
  };

  const handleCycleSpeed = () => {
    const speeds = [0.75, 1, 1.25, 1.5, 1.75, 2];
    const nextIdx = (speeds.indexOf(playbackRate) + 1) % speeds.length;
    setPlaybackRate(speeds[nextIdx]);
  };

  const handleSaveNotes = () => {
    onSaveNote(course.id, noteContent);
    setNoteSavedFeedback(true);
    setTimeout(() => setNoteSavedFeedback(false), 2000);
  };

  const handleCopyLink = () => {
    const link = `${window.location.origin}/#course=${course.id}&lesson=${currentModule.id}`;
    navigator.clipboard?.writeText(link).then(() => {
      setCopiedLink(true);
      setTimeout(() => setCopiedLink(false), 2000);
    }).catch(() => {});
  };

  return (
    <div className="fixed inset-0 z-50 overflow-hidden bg-zinc-950 flex flex-col animate-fade-in">
      {/* Studio Top Bar */}
      <header className="h-14 px-4 sm:px-6 bg-[#111114] border-b border-zinc-800/90 flex items-center justify-between gap-4 shrink-0 text-zinc-100">
        <div className="flex items-center gap-3 min-w-0">
          <span className="text-[11px] font-mono font-semibold text-indigo-400 shrink-0">
            {course.code}
          </span>
          <span className="text-zinc-700 hidden sm:inline">/</span>
          <div className="min-w-0">
            <h1 className="text-[13.5px] font-semibold text-white truncate max-w-xs sm:max-w-lg">
              {course.title}
            </h1>
            <p className="text-[11px] text-zinc-400 truncate hidden md:block">
              {course.instructor} · {course.institution} · {course.platform}
            </p>
          </div>
        </div>

        {/* Right Controls */}
        <div className="flex items-center gap-2 shrink-0">
          {/* Clean Tabular Progress Indicator */}
          <div className="hidden md:flex items-center gap-2.5 pr-3 border-r border-zinc-800 text-xs font-mono tabular-nums">
            <span className="text-zinc-400">
              <strong className="text-emerald-400 font-semibold">{completedCount}</strong>/{modules.length}
            </span>
            <div className="w-16 h-1.5 bg-zinc-800 rounded-full overflow-hidden">
              <div
                className="h-full bg-emerald-500 rounded-full transition-all duration-300"
                style={{ width: `${progressPercent}%` }}
              />
            </div>
            <span className="text-[11px] text-zinc-500">{progressPercent}%</span>
          </div>

          {/* Copy Direct Lesson Link */}
          <button
            onClick={handleCopyLink}
            className="h-8 px-2.5 text-zinc-400 hover:text-white hover:bg-zinc-800/80 rounded-lg transition-colors hidden sm:inline-flex items-center gap-1.5 text-xs whitespace-nowrap"
            title="Copy lesson link"
          >
            {copiedLink ? (
              <>
                <Check className="w-3.5 h-3.5 text-emerald-400" />
                <span className="text-emerald-400">Copied</span>
              </>
            ) : (
              <>
                <Copy className="w-3.5 h-3.5" />
                <span className="hidden xl:inline">Share</span>
              </>
            )}
          </button>

          {/* Theater / Sidebar Toggle */}
          <button
            onClick={() => setIsWidescreen(!isWidescreen)}
            className="h-8 px-2.5 text-zinc-400 hover:text-white hover:bg-zinc-800/80 rounded-lg transition-colors hidden lg:inline-flex items-center gap-1.5 text-xs whitespace-nowrap"
            title={isWidescreen ? 'Show Playlist Sidebar' : 'Theater Mode'}
          >
            {isWidescreen ? <Minimize2 className="w-3.5 h-3.5" /> : <Maximize2 className="w-3.5 h-3.5" />}
            <span>{isWidescreen ? 'Sidebar' : 'Theater'}</span>
          </button>

          {/* Native Stream Speed + Player Mode Toggle for Drive Videos */}
          {isDriveStream && (
            <>
              {drivePlayerMode === 'stream' && (
                <button
                  onClick={handleCycleSpeed}
                  className="h-8 px-2.5 text-zinc-300 hover:text-white bg-zinc-900 hover:bg-zinc-800 border border-zinc-800 rounded-lg transition-colors inline-flex items-center gap-1.5 text-xs font-mono tabular-nums whitespace-nowrap"
                  title="Cycle playback speed"
                >
                  <Gauge className="w-3.5 h-3.5 text-indigo-400" />
                  <span>{playbackRate}x</span>
                </button>
              )}

              <button
                onClick={() => {
                  const next = drivePlayerMode === 'embed' ? 'stream' : 'embed';
                  setDrivePlayerMode(next);
                  setStreamFallbackNotice(false);
                  setIsStreamLoading(true);
                  setIsBuffering(false);
                }}
                className="h-8 px-2.5 text-zinc-400 hover:text-white hover:bg-zinc-800/80 rounded-lg transition-colors hidden sm:inline-flex items-center gap-1.5 text-xs whitespace-nowrap"
                title={
                  drivePlayerMode === 'embed'
                    ? 'Switch to Chunked HTML5 Video Stream (auto-advance & custom speed)'
                    : 'Switch to Fast Adaptive CDN Player (instant start & quality selector)'
                }
              >
                <RefreshCw className="w-3.5 h-3.5" />
                <span className="hidden xl:inline">
                  {drivePlayerMode === 'embed' ? 'HTML5 Stream' : 'Fast CDN Player'}
                </span>
              </button>
            </>
          )}

          {/* External Source Link */}
          <a
            href={externalWatchUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="h-8 px-2.5 text-zinc-400 hover:text-white hover:bg-zinc-800/80 rounded-lg transition-colors hidden sm:inline-flex items-center gap-1.5 text-xs whitespace-nowrap"
            title={isDriveStream ? 'Open video in Google Drive' : 'Open playlist on YouTube'}
          >
            <ExternalLink className="w-3.5 h-3.5" />
            <span className="hidden xl:inline">{isDriveStream ? 'Drive' : 'YouTube'}</span>
          </a>

          {/* Close Button */}
          <button
            onClick={onClose}
            className="p-2 text-zinc-400 hover:text-white hover:bg-zinc-800 rounded-lg transition-colors"
            title="Exit Player (Esc)"
            aria-label="Exit video player"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      </header>

      {/* Main Cinema Split Workspace */}
      <div className="flex-1 flex flex-col lg:flex-row overflow-hidden">
        {/* Video Stage + Companion Tabs */}
        <main className="flex-1 flex flex-col overflow-y-auto">
          {/* Video Canvas */}
          <div className="w-full bg-black relative flex items-center justify-center">
            <div className="w-full aspect-video max-h-[70vh] relative bg-zinc-950">
              {isStreamLoading && (
                <div className="absolute inset-0 z-10 flex flex-col items-center justify-center gap-2.5 bg-zinc-950/75 pointer-events-none">
                  <Loader2 className="w-6 h-6 text-indigo-400 animate-spin" />
                  <span className="text-[11px] font-mono text-zinc-300">
                    {isDriveStream && drivePlayerMode === 'embed'
                      ? 'Connecting to adaptive video stream…'
                      : 'Buffering HD lecture stream…'}
                  </span>
                </div>
              )}

              {!isStreamLoading && isBuffering && drivePlayerMode === 'stream' && (
                <div className="absolute top-3 right-3 z-10 px-2.5 py-1 rounded-md bg-zinc-950/80 border border-zinc-800 text-[11px] font-mono text-zinc-300 inline-flex items-center gap-1.5 pointer-events-none">
                  <Loader2 className="w-3 h-3 text-indigo-400 animate-spin" />
                  <span>Buffering…</span>
                </div>
              )}

              {isDriveStream && directStreamUrl && drivePlayerMode === 'stream' ? (
                <video
                  ref={videoRef}
                  key={`stream-${course.id}-${currentModule.id}`}
                  src={directStreamUrl}
                  controls
                  autoPlay
                  playsInline
                  preload="auto"
                  onLoadedMetadata={(e) => {
                    e.currentTarget.playbackRate = playbackRate;
                    setIsStreamLoading(false);
                  }}
                  onLoadedData={() => {
                    setIsStreamLoading(false);
                    setIsBuffering(false);
                  }}
                  onCanPlay={() => {
                    setIsStreamLoading(false);
                    setIsBuffering(false);
                  }}
                  onPlaying={() => {
                    setIsStreamLoading(false);
                    setIsBuffering(false);
                  }}
                  onPause={() => setIsBuffering(false)}
                  onWaiting={() => setIsBuffering(true)}
                  onEnded={handleVideoEnded}
                  onError={() => {
                    setStreamFallbackNotice(true);
                    setIsBuffering(false);
                    setDrivePlayerMode('embed');
                    setIsStreamLoading(true);
                  }}
                  className="w-full h-full object-contain bg-black absolute inset-0 focus:outline-none"
                />
              ) : (
                <iframe
                  key={`embed-${course.id}-${currentModule.id}-${drivePlayerMode}`}
                  src={embedUrl}
                  title={`${course.title} - ${currentModule.title}`}
                  onLoad={() => setIsStreamLoading(false)}
                  className="w-full h-full border-0 absolute inset-0"
                  allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; fullscreen; web-share"
                  allowFullScreen
                />
              )}
            </div>
          </div>

          {streamFallbackNotice && isDriveStream && drivePlayerMode === 'embed' && (
            <div className="px-5 py-2 bg-zinc-900 border-b border-zinc-800 flex items-center justify-between gap-3 text-[11px] text-zinc-400">
              <span>Switched to Fast Adaptive CDN player for smoother playback.</span>
              <button
                onClick={() => {
                  setStreamFallbackNotice(false);
                  setDrivePlayerMode('stream');
                  setIsStreamLoading(true);
                }}
                className="text-indigo-400 hover:text-indigo-300 font-medium whitespace-nowrap"
              >
                Retry HTML5 Stream
              </button>
            </div>
          )}

          {/* Lecture Transport Bar */}
          <div className="px-5 sm:px-6 py-4 bg-[#111114] border-b border-zinc-800/90 shrink-0">
            <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
              <div className="min-w-0 space-y-1">
                <div className="flex flex-wrap items-center gap-2 text-[11px] font-mono text-zinc-400 tabular-nums">
                  <span className="text-indigo-400 font-semibold">
                    Lecture {currentModule.id} of {modules.length}
                  </span>
                  {currentModule.topic && (
                    <>
                      <span className="text-zinc-700">·</span>
                      <span>{currentModule.topic}</span>
                    </>
                  )}
                  <span className="text-zinc-700">·</span>
                  <span className="inline-flex items-center gap-1 text-zinc-500">
                    <Clock className="w-3 h-3" />
                    {currentModule.duration}
                  </span>
                  {isDriveStream && (
                    <>
                      <span className="text-zinc-700">·</span>
                      <span className="text-emerald-400 font-medium">
                        {drivePlayerMode === 'embed' ? 'Adaptive CDN Stream' : 'HTML5 Direct Stream'}
                      </span>
                      {drivePlayerMode === 'stream' && (
                        <>
                          <span className="text-zinc-700">·</span>
                          <button
                            type="button"
                            onClick={() => setAutoAdvance((v) => !v)}
                            className={`transition-colors ${
                              autoAdvance ? 'text-indigo-400 hover:text-indigo-300' : 'text-zinc-500 hover:text-zinc-300'
                            }`}
                            title="Automatically mark complete and play the next lecture when video ends"
                          >
                            Auto-next: {autoAdvance ? 'On' : 'Off'}
                          </button>
                        </>
                      )}
                    </>
                  )}
                </div>
                <h2 className="font-display text-lg sm:text-xl font-semibold text-white tracking-tight leading-snug">
                  {currentModule.title}
                </h2>
              </div>

              {/* Transport Controls */}
              <div className="flex items-center gap-2 shrink-0 flex-wrap">
                <button
                  onClick={handlePrevLesson}
                  disabled={!hasPrev}
                  className="px-3 py-2 rounded-lg bg-zinc-900 hover:bg-zinc-800 disabled:opacity-35 text-xs font-medium text-zinc-200 border border-zinc-800 transition-colors inline-flex items-center gap-1.5 whitespace-nowrap"
                  title="Previous Lesson (Left Arrow or P)"
                >
                  <SkipBack className="w-3.5 h-3.5" />
                  <span>Previous</span>
                </button>

                <button
                  onClick={() => onToggleLessonComplete(course.id, currentModule.id)}
                  className={`px-3.5 py-2 rounded-lg text-xs font-semibold transition-all inline-flex items-center gap-1.5 whitespace-nowrap ${
                    isCurrentCompleted
                      ? 'bg-emerald-600 hover:bg-emerald-500 text-white'
                      : 'bg-zinc-900 hover:bg-zinc-800 text-zinc-200 border border-zinc-700/80'
                  }`}
                  title="Toggle Completed (M)"
                >
                  {isCurrentCompleted ? (
                    <>
                      <CheckCircle2 className="w-3.5 h-3.5" />
                      <span>Completed</span>
                    </>
                  ) : (
                    <>
                      <Circle className="w-3.5 h-3.5 text-zinc-400" />
                      <span>Mark Complete</span>
                    </>
                  )}
                </button>

                <button
                  onClick={handleNextLesson}
                  disabled={!hasNext}
                  className="px-3.5 py-2 rounded-lg bg-indigo-600 hover:bg-indigo-500 disabled:opacity-35 text-xs font-semibold text-white transition-colors inline-flex items-center gap-1.5 whitespace-nowrap"
                  title="Next Lesson (Right Arrow or N)"
                >
                  <span>Next Lesson</span>
                  <SkipForward className="w-3.5 h-3.5" />
                </button>
              </div>
            </div>
          </div>

          {/* Companion Tabs (Overview, Notes, Formula Reference) */}
          <div className="flex-1 px-5 sm:px-6 py-5 bg-zinc-950 space-y-5">
            <div className="flex items-center gap-6 border-b border-zinc-800/90 text-[13px] font-medium">
              <button
                onClick={() => setActiveTab('overview')}
                className={`relative pb-3 transition-colors inline-flex items-center gap-1.5 ${
                  activeTab === 'overview'
                    ? 'text-white font-semibold'
                    : 'text-zinc-400 hover:text-zinc-200'
                }`}
              >
                <BookOpen className="w-3.5 h-3.5" />
                <span>Lecture Overview</span>
                {activeTab === 'overview' && (
                  <span className="absolute inset-x-0 bottom-0 h-[2px] bg-indigo-500 rounded-full" />
                )}
              </button>

              <button
                onClick={() => setActiveTab('notes')}
                className={`relative pb-3 transition-colors inline-flex items-center gap-1.5 ${
                  activeTab === 'notes'
                    ? 'text-white font-semibold'
                    : 'text-zinc-400 hover:text-zinc-200'
                }`}
              >
                <StickyNote className="w-3.5 h-3.5" />
                <span>My Course Notes</span>
                {noteContent.trim() && (
                  <span className="w-1.5 h-1.5 rounded-full bg-indigo-400" />
                )}
                {activeTab === 'notes' && (
                  <span className="absolute inset-x-0 bottom-0 h-[2px] bg-indigo-500 rounded-full" />
                )}
              </button>

              <button
                onClick={() => setActiveTab('cheatsheet')}
                className={`relative pb-3 transition-colors inline-flex items-center gap-1.5 ${
                  activeTab === 'cheatsheet'
                    ? 'text-white font-semibold'
                    : 'text-zinc-400 hover:text-zinc-200'
                }`}
              >
                {course.category === 'cybersecurity' ? (
                  <>
                    <Shield className="w-3.5 h-3.5" />
                    <span>Security Command Reference</span>
                  </>
                ) : (
                  <>
                    <Sparkles className="w-3.5 h-3.5" />
                    <span>Calculus Reference Sheet</span>
                  </>
                )}
                {activeTab === 'cheatsheet' && (
                  <span className="absolute inset-x-0 bottom-0 h-[2px] bg-indigo-500 rounded-full" />
                )}
              </button>
            </div>

            {activeTab === 'overview' && (
              <div className="space-y-4 max-w-3xl">
                <div className="p-5 rounded-2xl bg-[#111114] border border-zinc-800/80 space-y-2.5">
                  <h3 className="text-[11px] font-mono font-semibold uppercase tracking-[0.12em] text-zinc-500">
                    About This Course Series
                  </h3>
                  <p className="text-[13px] text-zinc-300 leading-relaxed">
                    {course.description}
                  </p>
                </div>

                {course.learningOutcomes && course.learningOutcomes.length > 0 && (
                  <div className="p-5 rounded-2xl bg-[#111114] border border-zinc-800/80 space-y-3">
                    <h3 className="text-[11px] font-mono font-semibold uppercase tracking-[0.12em] text-zinc-500">
                      Key Competencies
                    </h3>
                    <ul className="space-y-2 text-[13px] text-zinc-300">
                      {course.learningOutcomes.map((outcome, idx) => (
                        <li key={idx} className="flex items-start gap-2.5">
                          <Check className="w-4 h-4 text-emerald-400 shrink-0 mt-0.5" />
                          <span>{outcome}</span>
                        </li>
                      ))}
                    </ul>
                  </div>
                )}

                <div className="px-5 py-3.5 rounded-xl bg-[#111114]/70 border border-zinc-800/80 flex flex-wrap items-center justify-between gap-2 text-xs text-zinc-400">
                  <span>
                    Prerequisites:{' '}
                    <strong className="text-zinc-200 font-medium">
                      {course.prerequisites.join(', ')}
                    </strong>
                  </span>
                  <span className="font-mono text-zinc-500 tabular-nums">
                    {course.lectureCount} lectures · {course.durationHours} hours
                  </span>
                </div>
              </div>
            )}

            {activeTab === 'notes' && (
              <div className="space-y-3 max-w-3xl">
                <div className="flex items-center justify-between gap-2">
                  <p className="text-xs text-zinc-400">
                    Capture timestamps, theorems, or questions. Notes persist locally in your browser.
                  </p>
                  {noteSavedFeedback && (
                    <span className="text-xs font-medium text-emerald-400 inline-flex items-center gap-1 animate-fade-in shrink-0">
                      <Check className="w-3.5 h-3.5" />
                      Saved
                    </span>
                  )}
                </div>

                <textarea
                  value={noteContent}
                  onChange={(e) => setNoteContent(e.target.value)}
                  placeholder={`Study notes for ${course.title}...\n\nExample:\n- [04:12] Limit definition proof technique\n- Key identity: sin(x)/x → 1 as x → 0`}
                  rows={8}
                  className="w-full p-4 text-xs bg-[#111114] border border-zinc-800 rounded-xl text-zinc-100 placeholder:text-zinc-600 focus:outline-none focus:border-indigo-500 focus:ring-2 focus:ring-indigo-500/20 font-mono leading-relaxed"
                />

                <div className="flex items-center justify-end">
                  <button
                    onClick={handleSaveNotes}
                    className="px-4 py-2 bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-semibold rounded-lg transition-colors"
                  >
                    Save Notes
                  </button>
                </div>
              </div>
            )}

            {activeTab === 'cheatsheet' && (
              course.category === 'cybersecurity' ? (
                <div className="grid grid-cols-1 md:grid-cols-2 gap-4 max-w-4xl text-xs font-mono">
                  <div className="p-5 rounded-2xl bg-[#111114] border border-zinc-800/80 space-y-2.5">
                    <h4 className="font-semibold text-emerald-400 uppercase tracking-[0.12em] text-[10px]">
                      Reconnaissance & Network Lab Commands
                    </h4>
                    <div className="divide-y divide-zinc-800/80 text-zinc-300 text-[11.5px]">
                      <div className="py-2">nmap -sV -sC &lt;target&gt; <span className="text-zinc-500">(Service &amp; script scan)</span></div>
                      <div className="py-2">nmap -sn 192.168.1.0/24 <span className="text-zinc-500">(Host discovery)</span></div>
                      <div className="py-2">nc -lvnp 4444 <span className="text-zinc-500">(Netcat TCP listener)</span></div>
                      <div className="py-2">tcp.port == 443 &amp;&amp; http <span className="text-zinc-500">(Wireshark display filter)</span></div>
                      <div className="py-2">dig axfr @ns.lab.local domain.local <span className="text-zinc-500">(DNS zone test)</span></div>
                    </div>
                  </div>

                  <div className="p-5 rounded-2xl bg-[#111114] border border-zinc-800/80 space-y-2.5">
                    <h4 className="font-semibold text-indigo-400 uppercase tracking-[0.12em] text-[10px]">
                      Kali, Forensics &amp; Metasploit Reference
                    </h4>
                    <div className="divide-y divide-zinc-800/80 text-zinc-300 text-[11.5px]">
                      <div className="py-2">msfconsole -q <span className="text-zinc-500">(Launch Metasploit quiet)</span></div>
                      <div className="py-2">search type:auxiliary scanner <span className="text-zinc-500">(Find modules)</span></div>
                      <div className="py-2">john --wordlist=rockyou.txt hashes.txt <span className="text-zinc-500">(Audit hashes)</span></div>
                      <div className="py-2">dc3dd if=/dev/sdb hash=sha256 of=img.dd <span className="text-zinc-500">(Forensic image)</span></div>
                      <div className="py-2">macchanger -s eth0 <span className="text-zinc-500">(Inspect MAC address)</span></div>
                    </div>
                  </div>
                </div>
              ) : (
                <div className="grid grid-cols-1 md:grid-cols-2 gap-4 max-w-4xl text-xs font-mono">
                  <div className="p-5 rounded-2xl bg-[#111114] border border-zinc-800/80 space-y-2.5">
                    <h4 className="font-semibold text-indigo-400 uppercase tracking-[0.12em] text-[10px]">
                      Differential Calculus Fundamentals
                    </h4>
                    <div className="divide-y divide-zinc-800/80 text-zinc-300 text-[11.5px]">
                      <div className="py-2">d/dx [f·g] = f'g + fg' <span className="text-zinc-500">(Product)</span></div>
                      <div className="py-2">d/dx [f/g] = (f'g − fg') / g² <span className="text-zinc-500">(Quotient)</span></div>
                      <div className="py-2">d/dx [f(g(x))] = f'(g(x)) · g'(x) <span className="text-zinc-500">(Chain)</span></div>
                      <div className="py-2">d/dx [sin x] = cos x &nbsp;|&nbsp; d/dx [cos x] = −sin x</div>
                      <div className="py-2">d/dx [ln x] = 1/x &nbsp;|&nbsp; d/dx [eˣ] = eˣ</div>
                    </div>
                  </div>

                  <div className="p-5 rounded-2xl bg-[#111114] border border-zinc-800/80 space-y-2.5">
                    <h4 className="font-semibold text-emerald-400 uppercase tracking-[0.12em] text-[10px]">
                      Integral & Vector Theorems
                    </h4>
                    <div className="divide-y divide-zinc-800/80 text-zinc-300 text-[11.5px]">
                      <div className="py-2">∫ u dv = uv − ∫ v du <span className="text-zinc-500">(By Parts)</span></div>
                      <div className="py-2">FTC: d/dx ∫ₐˣ f(t) dt = f(x)</div>
                      <div className="py-2">Green's: ∮ (L dx + M dy) = ∬ (∂M/∂x − ∂L/∂y) dA</div>
                      <div className="py-2">Stokes': ∮_C F · dr = ∬_S (∇ × F) · dS</div>
                      <div className="py-2">Divergence: ∯_S F · dS = ∭_V (∇ · F) dV</div>
                    </div>
                  </div>
                </div>
              )
            )}
          </div>
        </main>

        {/* Right Sidebar: Searchable Course Playlist */}
        {!isWidescreen && (
          <aside
            ref={playlistContainerRef}
            className="w-full lg:w-92 bg-[#111114] border-t lg:border-t-0 lg:border-l border-zinc-800/90 flex flex-col shrink-0 h-80 lg:h-auto"
          >
            <div className="p-4 border-b border-zinc-800/90 space-y-3">
              <div className="flex items-center justify-between">
                <span className="text-[11px] font-mono font-semibold text-zinc-200 uppercase tracking-[0.12em] inline-flex items-center gap-1.5">
                  <ListVideo className="w-3.5 h-3.5 text-indigo-400" />
                  Course Playlist
                </span>
                <span className="text-[11px] font-mono text-zinc-400 tabular-nums">
                  {completedCount}/{modules.length} done
                </span>
              </div>

              <div className="relative">
                <Search className="w-3.5 h-3.5 text-zinc-500 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                <input
                  type="text"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder="Filter lessons or topics..."
                  className="w-full pl-8 pr-3 py-1.5 text-xs bg-zinc-950 border border-zinc-800 rounded-lg text-zinc-200 placeholder:text-zinc-500 focus:outline-none focus:border-indigo-500"
                />
              </div>
            </div>

            <div className="flex-1 overflow-y-auto p-2 space-y-1">
              {filteredModules.map((mod) => {
                const isSelected = mod.id === currentModule.id;
                const isCompleted = completedLessons.includes(mod.id);

                return (
                  <div
                    key={mod.id}
                    onClick={() => selectLesson(mod.id)}
                    className={`group p-2.5 rounded-xl cursor-pointer transition-all flex items-start gap-2.5 select-none ${
                      isSelected
                        ? 'bg-indigo-500/15 border border-indigo-500/40 text-white'
                        : 'hover:bg-zinc-900 border border-transparent text-zinc-300'
                    }`}
                  >
                    <button
                      onClick={(e) => {
                        e.stopPropagation();
                        onToggleLessonComplete(course.id, mod.id);
                      }}
                      className="mt-0.5 text-zinc-500 hover:text-emerald-400 transition-colors shrink-0"
                      title={isCompleted ? 'Mark Incomplete' : 'Mark Complete'}
                      aria-label={isCompleted ? 'Mark incomplete' : 'Mark complete'}
                    >
                      {isCompleted ? (
                        <CheckCircle2 className="w-4 h-4 text-emerald-400" />
                      ) : (
                        <Circle className="w-4 h-4 text-zinc-600 group-hover:text-zinc-400" />
                      )}
                    </button>

                    <div className="flex-1 min-w-0">
                      <div className="flex items-center gap-1.5 text-[10px] font-mono mb-0.5 tabular-nums">
                        <span className={isSelected ? 'text-indigo-400 font-semibold' : 'text-zinc-500'}>
                          #{mod.id}
                        </span>
                        {isSelected && (
                          <span className="text-indigo-300 uppercase tracking-wider font-semibold">
                            · Playing
                          </span>
                        )}
                        {mod.topic && (
                          <span className="text-zinc-500 truncate">
                            · {mod.topic}
                          </span>
                        )}
                      </div>

                      <h4
                        className={`text-xs leading-snug line-clamp-2 ${
                          isSelected
                            ? 'text-white font-semibold'
                            : isCompleted
                            ? 'text-zinc-500 font-medium'
                            : 'text-zinc-300 group-hover:text-white font-medium'
                        }`}
                      >
                        {mod.title}
                      </h4>

                      <div className="flex items-center gap-1.5 mt-1 text-[10px] font-mono text-zinc-500 tabular-nums">
                        <Clock className="w-2.5 h-2.5" />
                        <span>{mod.duration}</span>
                      </div>
                    </div>

                    <div className="shrink-0 mt-1">
                      <div
                        className={`w-6 h-6 rounded-full flex items-center justify-center transition-colors ${
                          isSelected
                            ? 'bg-indigo-600 text-white'
                            : 'bg-zinc-800/80 text-zinc-400 group-hover:bg-zinc-700 group-hover:text-white'
                        }`}
                      >
                        <Play className="w-2.5 h-2.5 fill-current ml-0.5" />
                      </div>
                    </div>
                  </div>
                );
              })}

              {filteredModules.length === 0 && (
                <div className="p-8 text-center text-xs text-zinc-500">
                  No lectures match "{searchQuery}"
                </div>
              )}
            </div>
          </aside>
        )}
      </div>
    </div>
  );
};
