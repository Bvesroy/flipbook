import React, { useState, useEffect, useMemo } from 'react';
import {
  Layers,
  FilterX,
  X,
  CheckCircle2,
  Download,
  Trash2,
  ArrowDownUp,
  AlertTriangle
} from 'lucide-react';
import {
  Course,
  CategoryType,
  Difficulty,
  UserCollection,
  LearningPath,
  LessonCompletionEntry
} from './types/index.ts';
import { COURSES_DATA, CATEGORIES_TAXONOMY } from './data/coursesData.ts';
import { ETHICAL_HACKING_COURSES } from './data/ethicalHackingData.ts';
import { ETHICAL_HACKING_SCRATCH_COURSES } from './data/ethicalHackingScratchData.ts';
import { OPEN_CULTURE_ENGINEERING_COURSES } from './data/openCultureEngineeringData.ts';
import { OPEN_CULTURE_PHYSICS_COURSES } from './data/openCulturePhysicsData.ts';
import { OPEN_CULTURE_MATH_COURSES } from './data/openCultureMathData.ts';
import { OPEN_CULTURE_ASTRONOMY_COURSES } from './data/openCultureAstronomyData.ts';
import { OPEN_CULTURE_CS_COURSES } from './data/openCultureCSData.ts';
import { OPEN_CULTURE_BIOLOGY_COURSES } from './data/openCultureBiologyData.ts';
import { Sidebar } from './components/Sidebar.tsx';
import { Header } from './components/Header.tsx';
import { FilterBar } from './components/FilterBar.tsx';
import { CourseCard } from './components/CourseCard.tsx';
import { CourseDrawer } from './components/CourseDrawer.tsx';
import { LearningPathsModal } from './components/LearningPathsModal.tsx';
import { NewCollectionModal } from './components/NewCollectionModal.tsx';
import { AddCourseModal } from './components/AddCourseModal.tsx';
import { CollectionExportImportModal } from './components/CollectionExportImportModal.tsx';
import { CourseVideoPlayerModal } from './components/CourseVideoPlayerModal.tsx';
import { ContinueWatchingBanner } from './components/ContinueWatchingBanner.tsx';
import { StudyAnalytics } from './components/StudyAnalytics.tsx';
import {
  exportSingleCollectionToJSON,
  mergeCollections,
} from './utils/collectionExportImport.ts';
import { syncRepositories } from './services/repoSync.ts';

const DEFAULT_COLLECTIONS: UserCollection[] = [
  {
    id: 'open-culture-biology-collection',
    name: 'Biology Courses (51 Courses)',
    description:
      'All 51 free university Biology & Life Sciences courses curated from Open Culture — MIT, Stanford, Yale, UC Berkeley, UCLA, NYU, Oxford, Duke, Caltech, Princeton, CMU, and Oregon State.',
    courseIds: OPEN_CULTURE_BIOLOGY_COURSES.map((c) => c.id),
    createdAt: new Date().toISOString(),
    color: '#16a34a',
  },
  {
    id: 'open-culture-cs-collection',
    name: 'Computer Science (187 Courses)',
    description:
      'All 187 free Computer Science courses curated from Open Culture — MIT, Stanford, Harvard, Georgia Tech, UC Berkeley, Princeton, CMU, Oxford, UNSW, IIT, Google, Udacity, and IBM.',
    courseIds: OPEN_CULTURE_CS_COURSES.map((c) => c.id),
    createdAt: new Date().toISOString(),
    color: '#0f766e',
  },
  {
    id: 'open-culture-astronomy-collection',
    name: 'Astronomy Courses (16 Courses)',
    description:
      'All 16 free Astronomy & Astrophysics courses curated from Open Culture — Stanford, MIT, Harvard, Yale, UC Berkeley, UC Irvine, Ohio State, Johns Hopkins, and Carl Sagan.',
    courseIds: OPEN_CULTURE_ASTRONOMY_COURSES.map((c) => c.id),
    createdAt: new Date().toISOString(),
    color: '#9333ea',
  },
  {
    id: 'open-culture-math-collection',
    name: 'Mathematics Courses (56 Courses)',
    description:
      'All 56 free university Mathematics courses curated from Open Culture — MIT, Stanford, Harvard, UNSW, UCLA, NYU, UC Irvine, UC Berkeley, Princeton, Duke, Harvey Mudd, CMU, IIT, and TU Munich.',
    courseIds: OPEN_CULTURE_MATH_COURSES.map((c) => c.id),
    createdAt: new Date().toISOString(),
    color: '#2563eb',
  },
  {
    id: 'open-culture-physics-collection',
    name: 'Physics Courses (85 Courses)',
    description:
      'All 85 free university Physics courses curated from Open Culture — featuring MIT, Stanford, Yale, Harvard, Caltech, Cambridge, Oxford, Princeton, Cornell, UC Berkeley, IIT, and World Science U.',
    courseIds: OPEN_CULTURE_PHYSICS_COURSES.map((c) => c.id),
    createdAt: new Date().toISOString(),
    color: '#7c3aed',
  },
  {
    id: 'open-culture-engineering-collection',
    name: 'Engineering Courses (43 Courses)',
    description:
      'All 43 free university Engineering courses curated from Open Culture — featuring MIT, Stanford, Cornell, IIT, UC Davis, UC Irvine, UC Berkeley, Princeton, UT Dallas, UNSW, and Lund University.',
    courseIds: OPEN_CULTURE_ENGINEERING_COURSES.map((c) => c.id),
    createdAt: new Date().toISOString(),
    color: '#0284c7',
  },
  {
    id: 'ethical-hacking-scratch-collection',
    name: 'Hacking From Scratch (136 Videos)',
    description:
      'Learn Ethical Hacking From Scratch by Zaid Sabih (zSecurity) — all 136 Google Drive video lectures across 24 chapters (6 progressive parts), streaming directly in-app.',
    courseIds: ETHICAL_HACKING_SCRATCH_COURSES.map((c) => c.id),
    createdAt: new Date().toISOString(),
    color: '#059669',
  },
  {
    id: 'ethical-hacking-masterclass',
    name: 'Ethical Hacking (341 Videos)',
    description:
      'Complete Ethical Hacking Masterclass: Go from Zero to Hero — all 341 Google Drive video lectures organized across 17 modules, streaming directly in-app.',
    courseIds: ETHICAL_HACKING_COURSES.map((c) => c.id),
    createdAt: new Date().toISOString(),
    color: '#10b981',
  },
  {
    id: 'calculus-master-sequence',
    name: 'Calculus (Full Series)',
    description:
      'Dr. Trefor Bazett complete college calculus sequence (Calculus I, II, III & IV) with in-app playable video lectures.',
    courseIds: [
      'bazett-calculus-1-limits-derivatives-integrals',
      'bazett-calculus-2-integrals-series-vectors',
      'bazett-calculus-3-multivariable-calculus',
      'bazett-calculus-4-vector-calculus',
      'mit-18-01-calculus',
      'mit-18-02-multivariable',
    ],
    createdAt: new Date().toISOString(),
    color: '#8b5cf6',
  },
  {
    id: 'core-ml-foundations',
    name: 'Machine Learning Core',
    description:
      'Foundations of mathematical optimization, linear algebra, and deep learning architectures.',
    courseIds: ['stanford-cs229-ml', 'mit-18-06-linear-algebra', 'stanford-cs231n-vision'],
    createdAt: new Date().toISOString(),
    color: '#6366f1',
  },
];

export default function App() {
  // Theme state: dark mode
  const [isDarkMode, setIsDarkMode] = useState<boolean>(() => {
    try {
      const saved = localStorage.getItem('athenaeum_theme');
      if (saved) return saved === 'dark';
      return window.matchMedia('(prefers-color-scheme: dark)').matches;
    } catch {
      return false;
    }
  });

  useEffect(() => {
    try {
      localStorage.setItem('athenaeum_theme', isDarkMode ? 'dark' : 'light');
      if (isDarkMode) {
        document.documentElement.classList.add('dark');
        document.documentElement.setAttribute('data-theme', 'dark');
      } else {
        document.documentElement.classList.remove('dark');
        document.documentElement.setAttribute('data-theme', 'light');
      }
    } catch {}
  }, [isDarkMode]);

  // Persistent user state
  const [bookmarkedIds, setBookmarkedIds] = useState<string[]>(() => {
    try {
      const saved = localStorage.getItem('athenaeum_bookmarks');
      return saved
        ? JSON.parse(saved)
        : ['harvard-cs50-intro', 'mit-6-006-algorithms', 'stanford-cs229-ml', 'mit-18-06-linear-algebra'];
    } catch {
      return ['harvard-cs50-intro', 'mit-6-006-algorithms'];
    }
  });

  const [recentlyViewedIds, setRecentlyViewedIds] = useState<string[]>(() => {
    try {
      const saved = localStorage.getItem('athenaeum_recently_viewed');
      return saved ? JSON.parse(saved) : ['harvard-cs50-intro', 'mit-18-06-linear-algebra'];
    } catch {
      return ['harvard-cs50-intro'];
    }
  });

  const [collections, setCollections] = useState<UserCollection[]>(() => {
    try {
      const saved = localStorage.getItem('athenaeum_collections');
      if (saved) {
        let parsed: UserCollection[] = JSON.parse(saved);
        const hasCalculus = parsed.some(
          (c) => c.id === 'calculus-master-sequence' || c.name.toLowerCase().includes('calculus')
        );
        if (!hasCalculus) {
          const calcCol = DEFAULT_COLLECTIONS.find((d) => d.id === 'calculus-master-sequence');
          if (calcCol) {
            parsed = [calcCol, ...parsed];
          }
        }
        const hasEthicalHacking = parsed.some(
          (c) =>
            c.id === 'ethical-hacking-masterclass' ||
            c.name.toLowerCase().includes('ethical hacking')
        );
        if (!hasEthicalHacking) {
          const ehCol = DEFAULT_COLLECTIONS.find((d) => d.id === 'ethical-hacking-masterclass');
          if (ehCol) {
            parsed = [ehCol, ...parsed];
          }
        }
        const hasEthicalHackingScratch = parsed.some(
          (c) =>
            c.id === 'ethical-hacking-scratch-collection' ||
            c.name.toLowerCase().includes('hacking from scratch')
        );
        if (!hasEthicalHackingScratch) {
          const ehsCol = DEFAULT_COLLECTIONS.find(
            (d) => d.id === 'ethical-hacking-scratch-collection'
          );
          if (ehsCol) {
            parsed = [ehsCol, ...parsed];
          }
        }
        const hasOpenCultureEngineering = parsed.some(
          (c) =>
            c.id === 'open-culture-engineering-collection' ||
            c.name.toLowerCase().includes('engineering courses')
        );
        if (!hasOpenCultureEngineering) {
          const engCol = DEFAULT_COLLECTIONS.find(
            (d) => d.id === 'open-culture-engineering-collection'
          );
          if (engCol) {
            parsed = [engCol, ...parsed];
          }
        }
        const hasOpenCulturePhysics = parsed.some(
          (c) =>
            c.id === 'open-culture-physics-collection' ||
            c.name.toLowerCase().includes('physics courses')
        );
        if (!hasOpenCulturePhysics) {
          const phyCol = DEFAULT_COLLECTIONS.find(
            (d) => d.id === 'open-culture-physics-collection'
          );
          if (phyCol) {
            parsed = [phyCol, ...parsed];
          }
        }
        const hasOpenCultureMath = parsed.some(
          (c) =>
            c.id === 'open-culture-math-collection' ||
            c.name.toLowerCase().includes('mathematics courses')
        );
        if (!hasOpenCultureMath) {
          const mathCol = DEFAULT_COLLECTIONS.find(
            (d) => d.id === 'open-culture-math-collection'
          );
          if (mathCol) {
            parsed = [mathCol, ...parsed];
          }
        }
        const hasOpenCultureAstro = parsed.some(
          (c) =>
            c.id === 'open-culture-astronomy-collection' ||
            c.name.toLowerCase().includes('astronomy courses')
        );
        if (!hasOpenCultureAstro) {
          const astroCol = DEFAULT_COLLECTIONS.find(
            (d) => d.id === 'open-culture-astronomy-collection'
          );
          if (astroCol) {
            parsed = [astroCol, ...parsed];
          }
        }
        const hasOpenCultureCs = parsed.some(
          (c) =>
            c.id === 'open-culture-cs-collection' ||
            c.name.toLowerCase().includes('computer science (187')
        );
        if (!hasOpenCultureCs) {
          const csCol = DEFAULT_COLLECTIONS.find(
            (d) => d.id === 'open-culture-cs-collection'
          );
          if (csCol) {
            parsed = [csCol, ...parsed];
          }
        }
        const hasOpenCultureBio = parsed.some(
          (c) =>
            c.id === 'open-culture-biology-collection' ||
            c.name.toLowerCase().includes('biology courses')
        );
        if (!hasOpenCultureBio) {
          const bioCol = DEFAULT_COLLECTIONS.find(
            (d) => d.id === 'open-culture-biology-collection'
          );
          if (bioCol) {
            parsed = [bioCol, ...parsed];
          }
        }
        return parsed;
      }
      return DEFAULT_COLLECTIONS;
    } catch {
      return DEFAULT_COLLECTIONS;
    }
  });

  const [customCourses, setCustomCourses] = useState<Course[]>(() => {
    try {
      const saved = localStorage.getItem('athenaeum_custom_courses');
      return saved ? JSON.parse(saved) : [];
    } catch {
      return [];
    }
  });

  const [syncedCourses, setSyncedCourses] = useState<Course[]>(() => {
    try {
      const saved = localStorage.getItem('athenaeum_synced_courses');
      return saved ? JSON.parse(saved) : [];
    } catch {
      return [];
    }
  });

  const [userNotes, setUserNotes] = useState<Record<string, string>>(() => {
    try {
      const saved = localStorage.getItem('athenaeum_notes');
      return saved
        ? JSON.parse(saved)
        : {
            'mit-6-006-algorithms':
              'Review peak finding recurrence and balanced AVL rotation invariants before exam.',
          };
    } catch {
      return {};
    }
  });

  const [viewMode, setViewMode] = useState<'grid' | 'list'>(() => {
    try {
      const saved = localStorage.getItem('athenaeum_view_mode');
      return saved === 'list' ? 'list' : 'grid';
    } catch {
      return 'grid';
    }
  });

  // Navigation & filter states
  const [activeCategory, setActiveCategory] = useState<CategoryType>('all');
  const [activeRepoFilter, setActiveRepoFilter] = useState<
    | 'all'
    | 'cs-video-courses'
    | 'math-science-video-lectures'
    | 'zero-to-ai'
    | 'coding-interview-university'
    | 'ai-engineering-from-scratch'
    | 'ethical-hacking-drive'
    | 'ethical-hacking-scratch'
    | 'open-culture-engineering'
    | 'open-culture-physics'
    | 'open-culture-math'
    | 'open-culture-astronomy'
    | 'open-culture-cs'
    | 'open-culture-biology'
  >('all');
  const [selectedSubtopic, setSelectedSubtopic] = useState<string | null>(null);
  const [searchQuery, setSearchQuery] = useState('');
  const [selectedDifficulties, setSelectedDifficulties] = useState<Difficulty[]>([]);
  const [selectedInstitutions, setSelectedInstitutions] = useState<string[]>([]);
  const [sortBy, setSortBy] = useState<string>('repo');
  const [showOnlyBookmarked, setShowOnlyBookmarked] = useState(false);
  const [isRecentlyViewedActive, setIsRecentlyViewedActive] = useState(false);
  const [activeCollectionId, setActiveCollectionId] = useState<string | null>(null);
  const [activeLearningPath, setActiveLearningPath] = useState<LearningPath | null>(null);

  // Sync state
  const [isSyncing, setIsSyncing] = useState(false);
  const [lastSyncTime, setLastSyncTime] = useState<string | null>(() => {
    try {
      return localStorage.getItem('athenaeum_last_sync') || 'Just now';
    } catch {
      return 'Just now';
    }
  });
  const [syncToastMessage, setSyncToastMessage] = useState<string | null>(null);

  // UI state
  const [selectedCourse, setSelectedCourse] = useState<Course | null>(null);
  const [activePlayingCourse, setActivePlayingCourse] = useState<Course | null>(null);
  const [activePlayingLessonId, setActivePlayingLessonId] = useState<number>(1);
  const [playbackHistory, setPlaybackHistory] = useState<
    Record<string, { lessonId: number; playedAt: number }>
  >(() => {
    try {
      const saved = localStorage.getItem('athenaeum_playback_history');
      if (!saved) return {};
      const parsed = JSON.parse(saved);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        return parsed;
      }
      return {};
    } catch {
      return {};
    }
  });
  const [completedLessons, setCompletedLessons] = useState<Record<string, number[]>>(() => {
    try {
      const saved = localStorage.getItem('athenaeum_completed_lessons');
      return saved ? JSON.parse(saved) : {};
    } catch {
      return {};
    }
  });
  const [lessonCompletionLog, setLessonCompletionLog] = useState<LessonCompletionEntry[]>(() => {
    try {
      const saved = localStorage.getItem('athenaeum_lesson_completion_log');
      return saved ? JSON.parse(saved) : [];
    } catch {
      return [];
    }
  });
  const [weeklyGoal, setWeeklyGoal] = useState<number>(() => {
    try {
      const saved = localStorage.getItem('athenaeum_weekly_goal');
      const parsed = saved ? parseInt(saved, 10) : 5;
      return Number.isFinite(parsed) && parsed >= 1 ? parsed : 5;
    } catch {
      return 5;
    }
  });
  const [isAnalyticsActive, setIsAnalyticsActive] = useState(false);

  const [isFilterDrawerOpen, setIsFilterDrawerOpen] = useState(false);
  const [isLearningPathsModalOpen, setIsLearningPathsModalOpen] = useState(false);
  const [isNewCollectionModalOpen, setIsNewCollectionModalOpen] = useState(false);
  const [isImportExportModalOpen, setIsImportExportModalOpen] = useState(false);
  const [isAddCourseModalOpen, setIsAddCourseModalOpen] = useState(false);
  const [isSidebarCollapsed, setIsSidebarCollapsed] = useState(false);
  const [isMobileSidebarOpen, setIsMobileSidebarOpen] = useState(false);
  const [pendingDeleteCollectionId, setPendingDeleteCollectionId] = useState<string | null>(null);

  // Persist to localStorage
  useEffect(() => {
    try {
      localStorage.setItem('athenaeum_playback_history', JSON.stringify(playbackHistory));
    } catch {}
  }, [playbackHistory]);

  useEffect(() => {
    try {
      localStorage.setItem('athenaeum_completed_lessons', JSON.stringify(completedLessons));
    } catch {}
  }, [completedLessons]);

  useEffect(() => {
    try {
      localStorage.setItem('athenaeum_lesson_completion_log', JSON.stringify(lessonCompletionLog));
    } catch {}
  }, [lessonCompletionLog]);

  useEffect(() => {
    try {
      localStorage.setItem('athenaeum_weekly_goal', weeklyGoal.toString());
    } catch {}
  }, [weeklyGoal]);

  useEffect(() => {
    try {
      localStorage.setItem('athenaeum_bookmarks', JSON.stringify(bookmarkedIds));
    } catch {}
  }, [bookmarkedIds]);

  useEffect(() => {
    try {
      localStorage.setItem('athenaeum_recently_viewed', JSON.stringify(recentlyViewedIds));
    } catch {}
  }, [recentlyViewedIds]);

  useEffect(() => {
    try {
      localStorage.setItem('athenaeum_collections', JSON.stringify(collections));
    } catch {}
  }, [collections]);

  useEffect(() => {
    try {
      localStorage.setItem('athenaeum_custom_courses', JSON.stringify(customCourses));
    } catch {}
  }, [customCourses]);

  useEffect(() => {
    try {
      localStorage.setItem('athenaeum_notes', JSON.stringify(userNotes));
    } catch {}
  }, [userNotes]);

  useEffect(() => {
    try {
      localStorage.setItem('athenaeum_view_mode', viewMode);
    } catch {}
  }, [viewMode]);

  // Clear pending delete prompt when switching active collection
  useEffect(() => {
    setPendingDeleteCollectionId(null);
  }, [activeCollectionId]);

  // Auto-dismiss toast helper
  const showToast = (message: string, duration = 3500) => {
    setSyncToastMessage(message);
    window.setTimeout(() => {
      setSyncToastMessage((prev) => (prev === message ? null : prev));
    }, duration);
  };

  // Automatic repository sync on startup
  useEffect(() => {
    const runAutoSync = async () => {
      try {
        const result = await syncRepositories();
        if (result.syncedCourses.length > 0) {
          setSyncedCourses(result.syncedCourses);
        }
        setLastSyncTime(result.timestamp);
      } catch (e) {
        console.warn('Auto sync check notice:', e);
      }
    };
    runAutoSync();
  }, []);

  const handleManualSync = async () => {
    setIsSyncing(true);
    try {
      const result = await syncRepositories();
      setLastSyncTime(result.timestamp);
      if (result.syncedCourses.length > 0) {
        setSyncedCourses(result.syncedCourses);
      }
      showToast(result.message);
    } catch {
      showToast('Repository catalog verified with latest snapshot.');
    } finally {
      setIsSyncing(false);
    }
  };

  const handleAddCourse = (newCourse: Course) => {
    setCustomCourses((prev) => [newCourse, ...prev]);
    showToast(`Course "${newCourse.title}" successfully indexed.`);
    handleSelectCourse(newCourse);
  };

  const allAvailableCourses = useMemo(() => {
    const map = new Map<string, Course>();
    for (const c of COURSES_DATA) map.set(c.id, c);
    for (const c of syncedCourses) map.set(c.id, c);
    for (const c of customCourses) map.set(c.id, c);
    return Array.from(map.values());
  }, [syncedCourses, customCourses]);

  const handleSelectCourse = (course: Course) => {
    setSelectedCourse(course);
    setRecentlyViewedIds((prev) => {
      const filtered = prev.filter((id) => id !== course.id);
      return [course.id, ...filtered].slice(0, 20);
    });
  };

  const handleToggleBookmark = (courseId: string, e?: React.MouseEvent) => {
    if (e) e.stopPropagation();
    setBookmarkedIds((prev) =>
      prev.includes(courseId) ? prev.filter((id) => id !== courseId) : [...prev, courseId]
    );
  };

  const handleSaveNote = (courseId: string, note: string) => {
    setUserNotes((prev) => ({
      ...prev,
      [courseId]: note,
    }));
  };

  const handleToggleCourseInCollection = (collectionId: string, courseId: string) => {
    setCollections((prev) =>
      prev.map((col) => {
        if (col.id !== collectionId) return col;
        const exists = col.courseIds.includes(courseId);
        return {
          ...col,
          courseIds: exists
            ? col.courseIds.filter((id) => id !== courseId)
            : [...col.courseIds, courseId],
        };
      })
    );
  };

  const handleCreateCollection = (name: string, description: string) => {
    const newCol: UserCollection = {
      id: `col-${Date.now()}`,
      name,
      description,
      courseIds: selectedCourse ? [selectedCourse.id] : [],
      createdAt: new Date().toISOString(),
    };
    setCollections((prev) => [...prev, newCol]);
    setActiveCollectionId(newCol.id);
    setShowOnlyBookmarked(false);
    setIsRecentlyViewedActive(false);
    setActiveLearningPath(null);
  };

  const handleImportCollections = (
    imported: UserCollection[],
    mode: 'merge' | 'replace'
  ) => {
    setCollections((prev) => {
      const merged = mergeCollections(prev, imported, mode);
      try {
        localStorage.setItem('athenaeum_collections', JSON.stringify(merged));
      } catch {}
      return merged;
    });

    const count = imported.length;
    showToast(
      `Successfully ${mode === 'replace' ? 'restored' : 'imported'} ${count} collection${
        count === 1 ? '' : 's'
      } from JSON file.`
    );
  };

  const handleExportSingleCollection = (collection: UserCollection) => {
    exportSingleCollectionToJSON(collection);
    showToast(`Exported collection "${collection.name}" to JSON file.`);
  };

  const handleConfirmDeleteCollection = (collectionId: string) => {
    const target = collections.find((c) => c.id === collectionId);
    if (!target) return;
    setCollections((prev) => prev.filter((c) => c.id !== collectionId));
    if (activeCollectionId === collectionId) {
      setActiveCollectionId(null);
    }
    setPendingDeleteCollectionId(null);
    showToast(`Collection "${target.name}" has been deleted.`);
  };

  const recordCoursePlayback = (courseId: string, lessonId: number) => {
    setPlaybackHistory((prev) => ({
      ...prev,
      [courseId]: {
        lessonId,
        playedAt: Date.now(),
      },
    }));
  };

  const handlePlayCourse = (course: Course, initialLessonId?: number) => {
    const resolvedLessonId =
      initialLessonId ?? playbackHistory[course.id]?.lessonId ?? course.modules?.[0]?.id ?? 1;
    setActivePlayingCourse(course);
    setActivePlayingLessonId(resolvedLessonId);
    recordCoursePlayback(course.id, resolvedLessonId);
    setRecentlyViewedIds((prev) => {
      const filtered = prev.filter((id) => id !== course.id);
      return [course.id, ...filtered].slice(0, 20);
    });
  };

  const handlePlayerLessonChange = (courseId: string, lessonId: number) => {
    setActivePlayingLessonId(lessonId);
    recordCoursePlayback(courseId, lessonId);
  };

  const handleToggleLessonComplete = (courseId: string, lessonId: number) => {
    const wasCompleted = (completedLessons[courseId] || []).includes(lessonId);

    setCompletedLessons((prev) => {
      const existing = prev[courseId] || [];
      const updated = existing.includes(lessonId)
        ? existing.filter((id) => id !== lessonId)
        : [...existing, lessonId];
      return {
        ...prev,
        [courseId]: updated,
      };
    });

    setLessonCompletionLog((prev) => {
      const filtered = prev.filter(
        (entry) => !(entry.courseId === courseId && entry.lessonId === lessonId)
      );
      if (wasCompleted) {
        return filtered;
      }
      return [
        ...filtered,
        { courseId, lessonId, completedAt: new Date().toISOString() },
      ];
    });
  };

  const handleToggleDifficulty = (diff: Difficulty) => {
    setSelectedDifficulties((prev) =>
      prev.includes(diff) ? prev.filter((d) => d !== diff) : [...prev, diff]
    );
  };

  const handleToggleInstitution = (inst: string) => {
    setSelectedInstitutions((prev) =>
      prev.includes(inst) ? prev.filter((i) => i !== inst) : [...prev, inst]
    );
  };

  const handleResetFilters = () => {
    setActiveCategory('all');
    setActiveRepoFilter('all');
    setSelectedSubtopic(null);
    setSelectedDifficulties([]);
    setSelectedInstitutions([]);
    setSearchQuery('');
    setShowOnlyBookmarked(false);
    setIsRecentlyViewedActive(false);
    setIsAnalyticsActive(false);
    setActiveCollectionId(null);
    setActiveLearningPath(null);
  };

  const handleSearchPrerequisite = (prereq: string) => {
    const cleanWord = prereq.replace(/\(.*?\)/g, '').trim().split(' ')[0];
    setSearchQuery(cleanWord);
    setSelectedCourse(null);
  };

  // Courses belonging to the currently opened section / repository / discipline / collection / path
  const scopedCourses = useMemo(() => {
    return allAvailableCourses.filter((course) => {
      if (activeRepoFilter !== 'all' && course.repoSource !== activeRepoFilter) {
        return false;
      }
      if (showOnlyBookmarked && !bookmarkedIds.includes(course.id)) {
        return false;
      }
      if (isRecentlyViewedActive && !recentlyViewedIds.includes(course.id)) {
        return false;
      }
      if (activeCollectionId) {
        const col = collections.find((c) => c.id === activeCollectionId);
        if (col && !col.courseIds.includes(course.id)) {
          return false;
        }
      }
      if (activeLearningPath && !activeLearningPath.courseIds.includes(course.id)) {
        return false;
      }

      if (activeCategory !== 'all') {
        if (activeCategory === 'calculus') {
          const isCalculus =
            course.category === 'calculus' ||
            course.subtopic.toLowerCase().includes('calculus') ||
            course.title.toLowerCase().includes('calculus') ||
            course.id.toLowerCase().includes('calculus');
          if (!isCalculus) return false;
        } else if (activeCategory === 'math') {
          const isMath =
            course.category === 'math' ||
            course.category === 'calculus' ||
            course.subtopic.toLowerCase().includes('calculus') ||
            course.subtopic.toLowerCase().includes('algebra') ||
            course.subtopic.toLowerCase().includes('linear');
          if (!isMath) return false;
        } else if (course.category !== activeCategory) {
          return false;
        }
      }

      if (selectedSubtopic) {
        const subLower = selectedSubtopic.toLowerCase();
        const matchesSubtopic =
          course.subtopic === selectedSubtopic ||
          course.subtopic.toLowerCase().includes(subLower) ||
          course.title.toLowerCase().includes(subLower) ||
          course.description.toLowerCase().includes(subLower) ||
          (subLower.includes('calculus') &&
            (course.category === 'calculus' ||
              course.subtopic.toLowerCase().includes('calculus') ||
              course.title.toLowerCase().includes('calculus'))) ||
          course.modules?.some(
            (m) =>
              m.title.toLowerCase().includes(subLower) ||
              (m.topic && m.topic.toLowerCase().includes(subLower))
          );
        if (!matchesSubtopic) return false;
      }

      return true;
    });
  }, [
    allAvailableCourses,
    activeRepoFilter,
    showOnlyBookmarked,
    bookmarkedIds,
    isRecentlyViewedActive,
    recentlyViewedIds,
    activeCollectionId,
    collections,
    activeLearningPath,
    activeCategory,
    selectedSubtopic,
  ]);

  // Resolve most recently played course within the currently opened course/section (null if new/unplayed)
  const continueWatchingEntry = useMemo(() => {
    let latestCourse: Course | null = null;
    let latestLessonId = 1;
    let latestTimestamp = -1;

    for (const course of scopedCourses) {
      const record = playbackHistory[course.id];
      if (record && record.playedAt > latestTimestamp) {
        latestTimestamp = record.playedAt;
        latestCourse = course;
        latestLessonId = record.lessonId;
      }
    }

    if (!latestCourse) return null;
    return { course: latestCourse, lessonId: latestLessonId };
  }, [scopedCourses, playbackHistory]);

  // Filtered and sorted courses
  const filteredCourses = useMemo(() => {
    return scopedCourses
      .filter((course) => {

        if (
          selectedDifficulties.length > 0 &&
          !selectedDifficulties.includes(course.difficulty)
        ) {
          return false;
        }

        if (
          selectedInstitutions.length > 0 &&
          !selectedInstitutions.includes(course.institution)
        ) {
          return false;
        }

        if (searchQuery.trim()) {
          const q = searchQuery.toLowerCase().trim();
          const matchesTitle = course.title.toLowerCase().includes(q);
          const matchesCode = course.code.toLowerCase().includes(q);
          const matchesInstructor = course.instructor.toLowerCase().includes(q);
          const matchesDesc = course.description.toLowerCase().includes(q);
          const matchesInst = course.institution.toLowerCase().includes(q);
          const matchesCategory = course.category.toLowerCase().includes(q);
          const matchesPlatform = course.platform.toLowerCase().includes(q);
          const matchesSubtopic =
            course.subtopic.toLowerCase().includes(q) ||
            (q.includes('calculus') &&
              (course.title.toLowerCase().includes('calculus') ||
                course.category === 'calculus'));
          const matchesPrereq = course.prerequisites.some((p) =>
            p.toLowerCase().includes(q)
          );
          const matchesModules = course.modules?.some(
            (m) =>
              m.title.toLowerCase().includes(q) ||
              (m.topic && m.topic.toLowerCase().includes(q))
          );

          if (
            !matchesTitle &&
            !matchesCode &&
            !matchesInstructor &&
            !matchesDesc &&
            !matchesInst &&
            !matchesCategory &&
            !matchesPlatform &&
            !matchesSubtopic &&
            !matchesPrereq &&
            !matchesModules
          ) {
            return false;
          }
        }

        return true;
      })
      .sort((a, b) => {
        if (isRecentlyViewedActive) {
          return recentlyViewedIds.indexOf(a.id) - recentlyViewedIds.indexOf(b.id);
        }
        if (activeLearningPath) {
          return activeLearningPath.courseIds.indexOf(a.id) - activeLearningPath.courseIds.indexOf(b.id);
        }

        switch (sortBy) {
          case 'repo':
            return (a.repoOrder || 999) - (b.repoOrder || 999);
          case 'rating':
            return b.rating - a.rating;
          case 'duration-desc':
            return b.durationHours - a.durationHours;
          case 'duration-asc':
            return a.durationHours - b.durationHours;
          case 'lectures':
            return b.lectureCount - a.lectureCount;
          case 'code':
            return a.code.localeCompare(b.code);
          case 'title':
            return a.title.localeCompare(b.title);
          case 'popular':
          default:
            return (a.repoOrder || 999) - (b.repoOrder || 999);
        }
      });
  }, [
    scopedCourses,
    isRecentlyViewedActive,
    recentlyViewedIds,
    activeLearningPath,
    selectedDifficulties,
    selectedInstitutions,
    searchQuery,
    sortBy,
  ]);

  const activeFilterCount =
    (activeCategory !== 'all' ? 1 : 0) +
    (activeRepoFilter !== 'all' ? 1 : 0) +
    (selectedSubtopic ? 1 : 0) +
    selectedDifficulties.length +
    selectedInstitutions.length +
    (showOnlyBookmarked ? 1 : 0) +
    (activeCollectionId ? 1 : 0) +
    (activeLearningPath ? 1 : 0);

  const breadcrumbs = useMemo(() => {
    const list: { label: string; onClick?: () => void }[] = [
      {
        label: 'Library',
        onClick: handleResetFilters,
      },
    ];

    if (isAnalyticsActive) {
      list.push({ label: 'Study Analytics' });
    } else if (activeRepoFilter !== 'all') {
      list.push({
        label:
          activeRepoFilter === 'zero-to-ai'
            ? 'PavanMudigonda / zero-to-ai'
            : activeRepoFilter === 'coding-interview-university'
            ? 'John Washam / coding-interview-university'
            : activeRepoFilter === 'ai-engineering-from-scratch'
            ? 'Rohit G / ai-engineering-from-scratch'
            : activeRepoFilter === 'ethical-hacking-drive'
            ? 'Google Drive / Ethical Hacking Masterclass'
            : activeRepoFilter === 'ethical-hacking-scratch'
            ? 'Google Drive / Learn Ethical Hacking From Scratch'
            : activeRepoFilter === 'open-culture-engineering'
            ? 'Open Culture / Free Engineering Courses'
            : activeRepoFilter === 'open-culture-physics'
            ? 'Open Culture / Free Physics Courses'
            : activeRepoFilter === 'open-culture-math'
            ? 'Open Culture / Free Mathematics Courses'
            : activeRepoFilter === 'open-culture-astronomy'
            ? 'Open Culture / Free Astronomy Courses'
            : activeRepoFilter === 'open-culture-cs'
            ? 'Open Culture / Free Computer Science Courses'
            : activeRepoFilter === 'open-culture-biology'
            ? 'Open Culture / Free Biology Courses'
            : `Developer-Y / ${activeRepoFilter}`,
      });
    } else if (showOnlyBookmarked) {
      list.push({ label: 'Bookmarked Courses' });
    } else if (isRecentlyViewedActive) {
      list.push({ label: 'Recently Viewed' });
    } else if (activeLearningPath) {
      list.push({
        label: 'Learning Paths',
        onClick: () => setIsLearningPathsModalOpen(true),
      });
      list.push({ label: activeLearningPath.title });
    } else if (activeCollectionId) {
      const col = collections.find((c) => c.id === activeCollectionId);
      list.push({ label: 'Collections' });
      list.push({ label: col ? col.name : 'Custom Collection' });
    } else {
      const cat = CATEGORIES_TAXONOMY.find((c) => c.id === activeCategory);
      if (cat && cat.id !== 'all') {
        list.push({
          label: cat.name,
          onClick: () => setSelectedSubtopic(null),
        });
      }
      if (selectedSubtopic) {
        list.push({ label: selectedSubtopic });
      }
    }

    return list;
  }, [
    isAnalyticsActive,
    activeRepoFilter,
    showOnlyBookmarked,
    isRecentlyViewedActive,
    activeLearningPath,
    activeCollectionId,
    collections,
    activeCategory,
    selectedSubtopic,
  ]);

  const activeCollection = collections.find((c) => c.id === activeCollectionId);
  const totalCompletedLessonsCount = useMemo(
    () => Object.values(completedLessons).reduce((sum, ids) => sum + ids.length, 0),
    [completedLessons]
  );

  const pageTitle = isAnalyticsActive
    ? 'Study Analytics'
    : activeRepoFilter === 'zero-to-ai'
      ? 'Pavan Mudigonda / zero-to-ai'
      : activeRepoFilter === 'coding-interview-university'
      ? 'John Washam / coding-interview-university'
      : activeRepoFilter === 'ai-engineering-from-scratch'
      ? 'Rohit G / ai-engineering-from-scratch'
      : activeRepoFilter === 'ethical-hacking-drive'
      ? 'Complete Ethical Hacking Masterclass: Zero to Hero'
      : activeRepoFilter === 'ethical-hacking-scratch'
      ? 'Learn Ethical Hacking From Scratch (zSecurity)'
      : activeRepoFilter === 'open-culture-engineering'
      ? 'Open Culture: Free Engineering Courses'
      : activeRepoFilter === 'open-culture-physics'
      ? 'Open Culture: Free Physics Courses'
      : activeRepoFilter === 'open-culture-math'
      ? 'Open Culture: Free Mathematics Courses'
      : activeRepoFilter === 'open-culture-astronomy'
      ? 'Open Culture: Free Astronomy Courses'
      : activeRepoFilter === 'open-culture-cs'
      ? 'Open Culture: Free Computer Science Courses'
      : activeRepoFilter === 'open-culture-biology'
      ? 'Open Culture: Free Biology Courses'
      : activeRepoFilter !== 'all'
      ? `Developer-Y / ${activeRepoFilter}`
      : activeLearningPath
      ? activeLearningPath.title
      : activeCollection
      ? activeCollection.name
      : showOnlyBookmarked
      ? 'Bookmarked Courses'
      : isRecentlyViewedActive
      ? 'Recently Viewed Lectures'
      : activeCategory === 'cs'
      ? 'Computer Science'
      : activeCategory === 'physics'
      ? 'Physics & Astronomy'
      : activeCategory === 'engineering'
      ? 'Engineering Courses'
      : activeCategory === 'chemistry'
      ? 'Chemistry & Biology'
      : activeCategory === 'cybersecurity'
      ? 'Cybersecurity & Ethical Hacking'
      : activeCategory === 'calculus'
      ? 'Calculus & Mathematical Analysis'
      : activeCategory === 'math'
      ? 'Mathematics & Computation'
      : 'Explore the Library';

  const pageSubtitle = isAnalyticsActive
    ? 'Track your weekly lesson completion cadence, study streaks, and active course progress over time.'
    : activeRepoFilter === 'zero-to-ai'
      ? 'Open-source AI curriculum across 950+ notebooks in canonical phase order covering Python, LLMs, RAG, Agents & Fine-Tuning.'
      : activeRepoFilter === 'coding-interview-university'
      ? 'Canonical multi-month computer science study plan for software engineering mastery (320k+ GitHub stars).'
      : activeRepoFilter === 'ai-engineering-from-scratch'
      ? '542 lessons across 20 phases implementing AI model internals, tools, MCP, and agent runtimes from first principles.'
      : activeRepoFilter === 'ethical-hacking-drive'
      ? 'All 341 video files available in the Complete Ethical Hacking Masterclass Google Drive folder (original lecture numbers #1–#558), organized into 17 progressive modules and streamable directly in-app.'
      : activeRepoFilter === 'ethical-hacking-scratch'
      ? 'All 136 video lectures from Zaid Sabih (zSecurity) Learn Ethical Hacking From Scratch across 24 chapters, organized into 6 progressive parts and streamable directly in-app.'
      : activeRepoFilter === 'open-culture-engineering'
      ? 'All 43 free university Engineering courses from Open Culture — MIT, Stanford, Cornell, IIT, UC Davis, UC Irvine, UC Berkeley, Princeton, UT Dallas, UNSW & Lund University (36 playable directly in-app).'
      : activeRepoFilter === 'open-culture-physics'
      ? 'All 85 free university Physics courses from Open Culture — MIT, Stanford, Yale, Harvard, Caltech, Cambridge, Oxford, Princeton, Cornell, UC Berkeley, IIT & World Science U (41 playlists playable directly in-app).'
      : activeRepoFilter === 'open-culture-math'
      ? 'All 56 free university Mathematics courses from Open Culture — MIT, Stanford, Harvard, UNSW, UCLA, NYU, UC Irvine, UC Berkeley, Princeton, Duke, Harvey Mudd, CMU, IIT & TU Munich (38 playlists playable directly in-app).'
      : activeRepoFilter === 'open-culture-astronomy'
      ? 'All 16 free Astronomy & Astrophysics courses from Open Culture — Stanford, MIT, Harvard, Yale, UC Berkeley, UC Irvine, Ohio State, Johns Hopkins & Carl Sagan (6 playlists playable directly in-app).'
      : activeRepoFilter === 'open-culture-cs'
      ? 'All 187 free Computer Science courses from Open Culture — MIT, Stanford, Harvard, Georgia Tech, UC Berkeley, Princeton, CMU, Oxford, UNSW, IIT, Google, Udacity & IBM (46 playlists playable directly in-app).'
      : activeRepoFilter === 'open-culture-biology'
      ? 'All 51 free university Biology & Life Sciences courses from Open Culture — MIT, Stanford, Yale, UC Berkeley, UCLA, NYU, Oxford, Duke, Caltech, Princeton, CMU & Oregon State (23 playlists playable directly in-app).'
      : activeRepoFilter !== 'all'
      ? `Browsing courses in the canonical order indexed in GitHub: ${activeRepoFilter}.`
      : activeLearningPath
      ? activeLearningPath.description
      : activeCollection
      ? activeCollection.description || 'Custom learning collection curated by you.'
      : showOnlyBookmarked
      ? 'Your saved lecture series and courseware from premier institutions.'
      : isRecentlyViewedActive
      ? 'Courses and syllabi you explored recently in this session.'
      : activeCategory === 'cs'
      ? '215 computer science courses spanning algorithms, AI & machine learning, systems & OS, programming, web & mobile engineering, cybersecurity, networking, graphics, and computation theory.'
      : activeCategory === 'physics'
      ? '105 university physics & astronomy courses spanning planetary science, astrobiology, cosmology, classical mechanics, electromagnetism, quantum physics, QFT, general relativity, black holes, and string theory.'
      : activeCategory === 'engineering'
      ? '44 university-level engineering courses across electrical, signal processing, control & convex optimization, mechanical & fluid dynamics, materials, energy, aerospace, and systems engineering.'
      : activeCategory === 'chemistry'
      ? '53 university chemistry & biology courses spanning molecular genetics, biochemistry, neuroscience, human anatomy, evolution, computational biology, biomedical engineering, and physical chemistry.'
      : activeCategory === 'cybersecurity'
      ? '477 in-app streaming video lectures across 23 modules — combining Complete Ethical Hacking Masterclass (341 videos) and Zaid Sabih (zSecurity) Learn Ethical Hacking From Scratch (136 videos).'
      : activeCategory === 'calculus'
      ? 'Complete university single-variable, multivariable, and vector calculus series by Dr. Trefor Bazett & MIT OCW — playable directly in the web video player.'
      : activeCategory === 'math'
      ? '66 university mathematics courses spanning calculus, linear algebra, real analysis, differential equations, probability & statistics, discrete math, logic, geometry, topology, and financial mathematics.'
      : 'University-grade computer science, AI, mathematics, and science lectures — curated for deep, focused study.';

  const orderLabel =
    activeRepoFilter === 'zero-to-ai'
      ? 'Phase Order'
      : activeRepoFilter === 'coding-interview-university'
      ? 'Study Plan Order'
      : activeRepoFilter === 'ai-engineering-from-scratch'
      ? 'Curriculum Order'
      : activeRepoFilter === 'ethical-hacking-drive'
      ? 'Masterclass Module Order · 341 Streaming Videos'
      : activeRepoFilter === 'ethical-hacking-scratch'
      ? 'Chapter Sequence · 136 Streaming Videos'
      : activeRepoFilter === 'open-culture-engineering'
      ? 'Open Culture Alphabetical Index · 43 Courses'
      : activeRepoFilter === 'open-culture-physics'
      ? 'Open Culture Alphabetical Index · 85 Courses'
      : activeRepoFilter === 'open-culture-math'
      ? 'Open Culture Alphabetical Index · 56 Courses'
      : activeRepoFilter === 'open-culture-astronomy'
      ? 'Open Culture Alphabetical Index · 16 Courses'
      : activeRepoFilter === 'open-culture-cs'
      ? 'Open Culture Alphabetical Index · 187 Courses'
      : activeRepoFilter === 'open-culture-biology'
      ? 'Open Culture Alphabetical Index · 51 Courses'
      : 'Canonical Repo Order';

  return (
    <div className="min-h-screen bg-[#FAFAFB] dark:bg-zinc-950 text-zinc-950 dark:text-zinc-100 flex transition-colors duration-150">
      {/* Persistent Desktop Sidebar + Mobile Slide-over Drawer */}
      <Sidebar
        activeCategory={activeCategory}
        onSelectCategory={(cat) => {
          setActiveCategory(cat);
          setActiveRepoFilter('all');
          setSelectedSubtopic(null);
          setShowOnlyBookmarked(false);
          setIsRecentlyViewedActive(false);
          setIsAnalyticsActive(false);
          setActiveCollectionId(null);
          setActiveLearningPath(null);
        }}
        showOnlyBookmarked={showOnlyBookmarked}
        onToggleBookmarked={(show) => {
          setShowOnlyBookmarked(show);
          if (show) {
            setActiveRepoFilter('all');
            setActiveCategory('all');
            setSelectedSubtopic(null);
          }
          setIsRecentlyViewedActive(false);
          setIsAnalyticsActive(false);
          setActiveCollectionId(null);
          setActiveLearningPath(null);
        }}
        bookmarkedCount={bookmarkedIds.length}
        recentlyViewedCount={recentlyViewedIds.length}
        onSelectRecentlyViewed={() => {
          setIsRecentlyViewedActive(true);
          setActiveRepoFilter('all');
          setActiveCategory('all');
          setSelectedSubtopic(null);
          setShowOnlyBookmarked(false);
          setIsAnalyticsActive(false);
          setActiveCollectionId(null);
          setActiveLearningPath(null);
        }}
        isRecentlyViewedActive={isRecentlyViewedActive}
        onSelectAnalytics={() => {
          setIsAnalyticsActive(true);
          setShowOnlyBookmarked(false);
          setIsRecentlyViewedActive(false);
          setActiveCollectionId(null);
          setActiveLearningPath(null);
          setActiveRepoFilter('all');
        }}
        isAnalyticsActive={isAnalyticsActive}
        totalCompletedCount={totalCompletedLessonsCount}
        onOpenLearningPaths={() => setIsLearningPathsModalOpen(true)}
        isLearningPathsActive={activeLearningPath !== null}
        collections={collections}
        activeCollectionId={activeCollectionId}
        onSelectCollection={(id) => {
          setActiveCollectionId(id);
          if (id !== null) {
            setActiveRepoFilter('all');
            setActiveCategory('all');
            setSelectedSubtopic(null);
          }
          setShowOnlyBookmarked(false);
          setIsRecentlyViewedActive(false);
          setIsAnalyticsActive(false);
          setActiveLearningPath(null);
        }}
        onOpenCreateCollection={() => setIsNewCollectionModalOpen(true)}
        onOpenImportExport={() => setIsImportExportModalOpen(true)}
        onExportSingleCollection={handleExportSingleCollection}
        isCollapsed={isSidebarCollapsed}
        onToggleCollapse={() => setIsSidebarCollapsed(!isSidebarCollapsed)}
        isMobileOpen={isMobileSidebarOpen}
        onCloseMobile={() => setIsMobileSidebarOpen(false)}
        onFilterByRepo={(repo) => {
          setActiveRepoFilter(repo);
          setActiveCategory('all');
          setSelectedSubtopic(null);
          setShowOnlyBookmarked(false);
          setIsRecentlyViewedActive(false);
          setIsAnalyticsActive(false);
          setActiveCollectionId(null);
          setActiveLearningPath(null);
          setSortBy('repo');
        }}
        activeRepoFilter={activeRepoFilter}
      />

      {/* Main Content Workspace */}
      <div
        className={`flex-1 flex flex-col min-w-0 transition-all duration-200 ${
          isSidebarCollapsed ? 'lg:ml-[72px]' : 'lg:ml-64'
        }`}
      >
        {/* Serene Sticky Header */}
        <Header
          breadcrumbs={breadcrumbs}
          searchQuery={searchQuery}
          onSearchChange={(q) => {
            setSearchQuery(q);
            if (q.trim()) setIsAnalyticsActive(false);
          }}
          bookmarkedCount={bookmarkedIds.length}
          onOpenBookmarked={() => {
            setShowOnlyBookmarked(true);
            setActiveRepoFilter('all');
            setActiveCategory('all');
            setSelectedSubtopic(null);
            setIsRecentlyViewedActive(false);
            setIsAnalyticsActive(false);
            setActiveCollectionId(null);
            setActiveLearningPath(null);
          }}
          isDarkMode={isDarkMode}
          onToggleDarkMode={() => setIsDarkMode(!isDarkMode)}
          isSyncing={isSyncing}
          onSyncRepositories={handleManualSync}
          lastSyncTime={lastSyncTime}
          onOpenAddCourse={() => setIsAddCourseModalOpen(true)}
          onOpenImportExport={() => setIsImportExportModalOpen(true)}
          onOpenMobileMenu={() => setIsMobileSidebarOpen(true)}
        />

        {/* Floating Toast Feedback */}
        {syncToastMessage && (
          <div className="fixed bottom-5 right-5 z-40 max-w-sm bg-zinc-950 dark:bg-zinc-100 text-white dark:text-zinc-950 px-4 py-3 rounded-xl shadow-xl border border-zinc-800 dark:border-zinc-300 text-xs flex items-center justify-between gap-3 animate-scale-in">
            <div className="flex items-center gap-2.5 min-w-0">
              <CheckCircle2 className="w-4 h-4 text-emerald-400 dark:text-emerald-600 shrink-0" />
              <span className="font-medium leading-snug">{syncToastMessage}</span>
            </div>
            <button
              onClick={() => setSyncToastMessage(null)}
              className="text-zinc-400 hover:text-white dark:text-zinc-500 dark:hover:text-zinc-950 p-0.5 shrink-0 transition-colors"
              aria-label="Dismiss notification"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        )}

        {/* Editorial Content Container */}
        <main className="flex-1 px-4 sm:px-6 lg:px-8 py-7 max-w-7xl w-full mx-auto space-y-7">
          {/* Editorial Page Header */}
          <div className="flex flex-col md:flex-row md:items-end justify-between gap-4 pb-5 border-b border-zinc-200/80 dark:border-zinc-800/80">
            <div className="space-y-1.5 max-w-2xl">
              {sortBy === 'repo' && !isAnalyticsActive && (
                <div className="text-[11px] font-mono uppercase tracking-[0.12em] text-indigo-600 dark:text-indigo-400 font-semibold">
                  {orderLabel}
                </div>
              )}
              <h1 className="font-display text-2xl sm:text-3xl font-semibold tracking-tight text-zinc-950 dark:text-white text-balance leading-tight">
                {pageTitle}
              </h1>
              <p className="text-[13.5px] text-zinc-500 dark:text-zinc-400 leading-relaxed">
                {pageSubtitle}
              </p>
            </div>

            {/* Context Actions */}
            <div className="flex items-center gap-2 shrink-0 flex-wrap">
              {activeCollection && (
                <>
                  <button
                    onClick={() => handleExportSingleCollection(activeCollection)}
                    className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl text-xs font-medium text-zinc-700 dark:text-zinc-200 bg-white dark:bg-zinc-900 hover:bg-zinc-50 dark:hover:bg-zinc-800 border border-zinc-200/90 dark:border-zinc-800 transition-colors whitespace-nowrap"
                    title="Export this collection to JSON file"
                  >
                    <Download className="w-3.5 h-3.5 text-indigo-600 dark:text-indigo-400" />
                    <span>Export JSON</span>
                  </button>
                  <button
                    onClick={() => setPendingDeleteCollectionId(activeCollection.id)}
                    className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl text-xs font-medium text-rose-600 dark:text-rose-400 bg-white dark:bg-zinc-900 hover:bg-rose-50 dark:hover:bg-rose-500/10 border border-rose-200/80 dark:border-rose-500/30 transition-colors whitespace-nowrap"
                    title="Delete this collection"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                    <span className="hidden sm:inline">Delete</span>
                  </button>
                </>
              )}

              <button
                onClick={() => setIsImportExportModalOpen(true)}
                className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl text-xs font-medium text-zinc-700 dark:text-zinc-200 bg-white dark:bg-zinc-900 hover:bg-zinc-50 dark:hover:bg-zinc-800 border border-zinc-200/90 dark:border-zinc-800 transition-colors whitespace-nowrap"
                title="Backup or restore collections using JSON"
              >
                <ArrowDownUp className="w-3.5 h-3.5 text-zinc-500 dark:text-zinc-400" />
                <span>Collections JSON</span>
              </button>

              <button
                onClick={() => setIsLearningPathsModalOpen(true)}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-xs font-semibold text-indigo-700 dark:text-indigo-300 bg-indigo-50/80 dark:bg-indigo-500/15 hover:bg-indigo-100 dark:hover:bg-indigo-500/25 border border-indigo-200/70 dark:border-indigo-500/30 transition-colors whitespace-nowrap"
              >
                <Layers className="w-3.5 h-3.5" />
                <span>Learning Paths</span>
              </button>
            </div>
          </div>

          {/* Inline Iframe-Safe Collection Delete Confirmation */}
          {activeCollection && pendingDeleteCollectionId === activeCollection.id && (
            <div className="p-4 rounded-xl bg-rose-50/80 dark:bg-rose-500/10 border border-rose-200/80 dark:border-rose-500/30 flex flex-col sm:flex-row sm:items-center justify-between gap-3 animate-slide-down">
              <div className="flex items-start gap-2.5 text-xs text-rose-900 dark:text-rose-200">
                <AlertTriangle className="w-4 h-4 text-rose-600 dark:text-rose-400 shrink-0 mt-0.5" />
                <span>
                  Delete collection <strong>"{activeCollection.name}"</strong>? This action cannot be undone.
                </span>
              </div>
              <div className="flex items-center gap-2 shrink-0">
                <button
                  onClick={() => setPendingDeleteCollectionId(null)}
                  className="px-3 py-1.5 rounded-lg text-xs font-medium text-zinc-700 dark:text-zinc-300 bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-700 hover:bg-zinc-50 dark:hover:bg-zinc-800 transition-colors"
                >
                  Cancel
                </button>
                <button
                  onClick={() => handleConfirmDeleteCollection(activeCollection.id)}
                  className="px-3 py-1.5 rounded-lg text-xs font-semibold text-white bg-rose-600 hover:bg-rose-700 transition-colors"
                >
                  Delete Collection
                </button>
              </div>
            </div>
          )}

          {isAnalyticsActive ? (
            <StudyAnalytics
              courses={allAvailableCourses}
              completedLessons={completedLessons}
              completionLog={lessonCompletionLog}
              weeklyGoal={weeklyGoal}
              onWeeklyGoalChange={setWeeklyGoal}
              isDarkMode={isDarkMode}
              mode="full"
              onPlayCourse={handlePlayCourse}
              onSelectCourse={handleSelectCourse}
            />
          ) : (
            <>
              {/* Continue Watching Spotlight (scoped to current course/section; hidden when new) */}
              {continueWatchingEntry && (
                <ContinueWatchingBanner
                  course={continueWatchingEntry.course}
                  completedLessonIds={completedLessons[continueWatchingEntry.course.id] || []}
                  lastInteractedLessonId={continueWatchingEntry.lessonId}
                  onResumeLesson={(course, lessonId) => handlePlayCourse(course, lessonId)}
                  onOpenCourseDrawer={(course) => handleSelectCourse(course)}
                />
              )}

              {/* Study Analytics Dashboard Section (Weekly Bar Chart) */}
              {!activeCollection &&
                !activeLearningPath &&
                !showOnlyBookmarked &&
                !isRecentlyViewedActive &&
                activeRepoFilter === 'all' &&
                activeCategory === 'all' &&
                !searchQuery.trim() && (
                  <StudyAnalytics
                    courses={allAvailableCourses}
                    completedLessons={completedLessons}
                    completionLog={lessonCompletionLog}
                    weeklyGoal={weeklyGoal}
                    onWeeklyGoalChange={setWeeklyGoal}
                    isDarkMode={isDarkMode}
                    mode="compact"
                    onOpenFullView={() => setIsAnalyticsActive(true)}
                    onPlayCourse={handlePlayCourse}
                    onSelectCourse={handleSelectCourse}
                  />
                )}

              {/* Unified Filter & Workspace Toolbar */}
              <FilterBar
                activeCategory={activeCategory}
                onSelectCategory={(cat) => {
                  setActiveCategory(cat);
                  setActiveRepoFilter('all');
                  setSelectedSubtopic(null);
                  setShowOnlyBookmarked(false);
                  setIsRecentlyViewedActive(false);
                  setIsAnalyticsActive(false);
                  setActiveCollectionId(null);
                  setActiveLearningPath(null);
                }}
                selectedDifficulties={selectedDifficulties}
                onToggleDifficulty={handleToggleDifficulty}
                selectedInstitutions={selectedInstitutions}
                onToggleInstitution={handleToggleInstitution}
                selectedSubtopic={selectedSubtopic}
                onSelectSubtopic={setSelectedSubtopic}
                isDrawerOpen={isFilterDrawerOpen}
                onToggleDrawer={() => setIsFilterDrawerOpen(!isFilterDrawerOpen)}
                onCloseDrawer={() => setIsFilterDrawerOpen(false)}
                onResetFilters={handleResetFilters}
                totalFilteredCount={filteredCourses.length}
                totalCoursesCount={allAvailableCourses.length}
                sortBy={sortBy}
                onSortChange={setSortBy}
                viewMode={viewMode}
                onViewModeChange={setViewMode}
                activeFilterCount={activeFilterCount}
              />

              {/* Course Catalog Grid / List */}
              {filteredCourses.length > 0 ? (
                <div
                  className={
                    viewMode === 'grid'
                      ? 'grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-3 gap-6'
                      : 'space-y-2.5'
                  }
                >
                  {filteredCourses.map((course) => (
                    <CourseCard
                      key={course.id}
                      course={course}
                      isBookmarked={bookmarkedIds.includes(course.id)}
                      onToggleBookmark={handleToggleBookmark}
                      onSelectCourse={handleSelectCourse}
                      onPlayCourse={handlePlayCourse}
                      viewMode={viewMode}
                    />
                  ))}
                </div>
              ) : (
                <div className="py-20 text-center space-y-4 max-w-md mx-auto">
                  <div className="w-12 h-12 rounded-2xl bg-white dark:bg-[#111114] border border-zinc-200/80 dark:border-zinc-800 flex items-center justify-center mx-auto text-zinc-400">
                    <FilterX className="w-5 h-5" />
                  </div>
                  <div className="space-y-1">
                    <h3 className="font-display text-lg font-semibold text-zinc-950 dark:text-white">
                      No courses match your filters
                    </h3>
                    <p className="text-xs text-zinc-500 dark:text-zinc-400 leading-relaxed">
                      Try broadening your search terms, switching disciplines, or clearing active level and institution filters.
                    </p>
                  </div>
                  <button
                    onClick={handleResetFilters}
                    className="px-4 py-2.5 bg-zinc-950 dark:bg-white hover:bg-zinc-800 dark:hover:bg-zinc-200 text-white dark:text-zinc-950 text-xs font-semibold rounded-xl transition-colors"
                  >
                    Reset All Filters
                  </button>
                </div>
              )}
            </>
          )}
        </main>
      </div>

      {/* Course Detail Slide-over Drawer */}
      <CourseDrawer
        course={selectedCourse}
        onClose={() => setSelectedCourse(null)}
        isBookmarked={selectedCourse ? bookmarkedIds.includes(selectedCourse.id) : false}
        onToggleBookmark={(id) => handleToggleBookmark(id)}
        collections={collections}
        onToggleCourseInCollection={handleToggleCourseInCollection}
        userNotes={userNotes}
        onSaveNote={handleSaveNote}
        onSelectCourse={handleSelectCourse}
        onSearchPrerequisite={handleSearchPrerequisite}
        onPlayCourse={handlePlayCourse}
        onRecordPlayback={recordCoursePlayback}
        completedLessons={selectedCourse ? completedLessons[selectedCourse.id] || [] : []}
        onToggleLessonComplete={handleToggleLessonComplete}
      />

      {/* Learning Paths Modal */}
      <LearningPathsModal
        isOpen={isLearningPathsModalOpen}
        onClose={() => setIsLearningPathsModalOpen(false)}
        onSelectPath={(path) => {
          setActiveLearningPath(path);
          setActiveRepoFilter('all');
          setActiveCategory('all');
          setSelectedSubtopic(null);
          setShowOnlyBookmarked(false);
          setIsRecentlyViewedActive(false);
          setIsAnalyticsActive(false);
          setActiveCollectionId(null);
        }}
      />

      {/* New Collection Modal */}
      <NewCollectionModal
        isOpen={isNewCollectionModalOpen}
        onClose={() => setIsNewCollectionModalOpen(false)}
        onCreateCollection={handleCreateCollection}
        onOpenImportExport={() => setIsImportExportModalOpen(true)}
      />

      {/* Backup & Restore Collections Modal */}
      <CollectionExportImportModal
        isOpen={isImportExportModalOpen}
        onClose={() => setIsImportExportModalOpen(false)}
        collections={collections}
        onImportCollections={handleImportCollections}
        onSelectCollection={(id) => {
          setActiveCollectionId(id);
          setActiveRepoFilter('all');
          setActiveCategory('all');
          setSelectedSubtopic(null);
          setShowOnlyBookmarked(false);
          setIsRecentlyViewedActive(false);
          setIsAnalyticsActive(false);
          setActiveLearningPath(null);
        }}
      />

      {/* Add Custom Course Modal */}
      <AddCourseModal
        isOpen={isAddCourseModalOpen}
        onClose={() => setIsAddCourseModalOpen(false)}
        onAddCourse={handleAddCourse}
        totalCoursesCount={allAvailableCourses.length}
      />

      {/* Interactive Web Video Course Player */}
      <CourseVideoPlayerModal
        course={activePlayingCourse}
        initialLessonId={activePlayingLessonId}
        isOpen={!!activePlayingCourse}
        onClose={() => setActivePlayingCourse(null)}
        completedLessons={
          activePlayingCourse ? completedLessons[activePlayingCourse.id] || [] : []
        }
        onToggleLessonComplete={handleToggleLessonComplete}
        userNotes={userNotes}
        onSaveNote={handleSaveNote}
        onLessonChange={handlePlayerLessonChange}
      />
    </div>
  );
}
