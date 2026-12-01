import React, { useEffect } from 'react';
import {
  Compass,
  Sparkles,
  Terminal,
  Divide,
  Atom,
  FlaskConical,
  Cpu,
  Bookmark,
  Clock,
  FolderPlus,
  Folder,
  Layers,
  ChevronLeft,
  ChevronRight,
  BookOpen,
  GitBranch,
  ArrowDownUp,
  Download,
  FileJson,
  Sigma,
  Shield,
  Cog,
  X,
  BarChart3
} from 'lucide-react';
import { CategoryType, UserCollection } from '../types/index.ts';
import { CATEGORIES_TAXONOMY } from '../data/coursesData.ts';

interface SidebarProps {
  activeCategory: CategoryType;
  onSelectCategory: (category: CategoryType) => void;
  showOnlyBookmarked: boolean;
  onToggleBookmarked: (show: boolean) => void;
  bookmarkedCount: number;
  recentlyViewedCount: number;
  onSelectRecentlyViewed: () => void;
  isRecentlyViewedActive: boolean;
  onSelectAnalytics?: () => void;
  isAnalyticsActive?: boolean;
  totalCompletedCount?: number;
  onOpenLearningPaths: () => void;
  isLearningPathsActive: boolean;
  collections: UserCollection[];
  activeCollectionId: string | null;
  onSelectCollection: (id: string | null) => void;
  onOpenCreateCollection: () => void;
  onOpenImportExport: () => void;
  onExportSingleCollection?: (collection: UserCollection) => void;
  isCollapsed: boolean;
  onToggleCollapse: () => void;
  isMobileOpen?: boolean;
  onCloseMobile?: () => void;
  onFilterByRepo: (
    repo:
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
  ) => void;
  activeRepoFilter:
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
    | 'open-culture-biology';
}

export const Sidebar: React.FC<SidebarProps> = ({
  activeCategory,
  onSelectCategory,
  showOnlyBookmarked,
  onToggleBookmarked,
  bookmarkedCount,
  recentlyViewedCount,
  onSelectRecentlyViewed,
  isRecentlyViewedActive,
  onSelectAnalytics,
  isAnalyticsActive = false,
  totalCompletedCount = 0,
  onOpenLearningPaths,
  isLearningPathsActive,
  collections,
  activeCollectionId,
  onSelectCollection,
  onOpenCreateCollection,
  onOpenImportExport,
  onExportSingleCollection,
  isCollapsed,
  onToggleCollapse,
  isMobileOpen = false,
  onCloseMobile,
  onFilterByRepo,
  activeRepoFilter,
}) => {
  useEffect(() => {
    if (!isMobileOpen || !onCloseMobile) return;
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onCloseMobile();
    };
    window.addEventListener('keydown', handleKey);
    return () => window.removeEventListener('keydown', handleKey);
  }, [isMobileOpen, onCloseMobile]);

  const closeIfMobile = () => {
    if (onCloseMobile) onCloseMobile();
  };

  const getCategoryIcon = (id: string, isActive: boolean) => {
    const base = isActive
      ? 'w-4 h-4 text-indigo-600 dark:text-indigo-400'
      : 'w-4 h-4 text-zinc-400 dark:text-zinc-500 group-hover:text-zinc-700 dark:group-hover:text-zinc-300 transition-colors';
    switch (id) {
      case 'all':
        return <Compass className={base} />;
      case 'calculus':
        return <Sigma className={base} />;
      case 'cybersecurity':
        return <Shield className={base} />;
      case 'ai':
        return <Sparkles className={base} />;
      case 'cs':
        return <Terminal className={base} />;
      case 'math':
        return <Divide className={base} />;
      case 'physics':
        return <Atom className={base} />;
      case 'chemistry':
        return <FlaskConical className={base} />;
      case 'robotics':
        return <Cpu className={base} />;
      case 'engineering':
        return <Cog className={base} />;
      default:
        return <BookOpen className={base} />;
    }
  };

  const isExploreActive =
    activeCategory === 'all' &&
    !showOnlyBookmarked &&
    !isRecentlyViewedActive &&
    !isAnalyticsActive &&
    !isLearningPathsActive &&
    !activeCollectionId &&
    activeRepoFilter === 'all';

  const navItemClass = (active: boolean, collapsed: boolean) =>
    `group w-full flex items-center ${collapsed ? 'justify-center px-2' : 'justify-between px-2.5'} py-2 rounded-lg text-[13px] transition-all duration-150 ${
      active
        ? 'bg-zinc-900/[0.06] dark:bg-white/[0.08] text-zinc-950 dark:text-white font-semibold'
        : 'text-zinc-600 dark:text-zinc-400 hover:text-zinc-950 dark:hover:text-zinc-100 hover:bg-zinc-900/[0.035] dark:hover:bg-white/[0.04] font-medium'
    }`;

  const renderSidebarContent = (collapsed: boolean, mobile: boolean) => (
    <div className="flex flex-col h-full bg-white dark:bg-[#111114] border-r border-zinc-200/80 dark:border-zinc-800/80 select-none">
      {/* Brand Header */}
      <div className="h-15 flex items-center justify-between px-4 border-b border-zinc-200/70 dark:border-zinc-800/70 shrink-0">
        {!collapsed ? (
          <button
            onClick={() => {
              onToggleBookmarked(false);
              onSelectCollection(null);
              onSelectCategory('all');
              onFilterByRepo('all');
              closeIfMobile();
            }}
            className="flex items-center gap-2.5 text-left group"
          >
            <div className="w-8 h-8 rounded-lg bg-zinc-950 dark:bg-white flex items-center justify-center text-white dark:text-zinc-950 transition-transform duration-200 group-hover:scale-[1.03]">
              <BookOpen className="w-4 h-4 stroke-[2.2]" />
            </div>
            <div>
              <span className="font-display text-[15px] font-semibold tracking-tight text-zinc-950 dark:text-white block leading-tight">
                Athenaeum
              </span>
              <span className="text-[10px] font-mono uppercase tracking-[0.12em] text-zinc-400 dark:text-zinc-500 block leading-none mt-0.5">
                Course Library
              </span>
            </div>
          </button>
        ) : (
          <button
            onClick={onToggleCollapse}
            className="mx-auto w-9 h-9 rounded-lg bg-zinc-950 dark:bg-white flex items-center justify-center text-white dark:text-zinc-950 hover:opacity-90 transition-opacity"
            title="Expand Athenaeum sidebar"
            aria-label="Expand sidebar"
          >
            <BookOpen className="w-4 h-4 stroke-[2.2]" />
          </button>
        )}

        {mobile ? (
          <button
            onClick={onCloseMobile}
            className="p-1.5 rounded-lg text-zinc-400 hover:text-zinc-900 dark:hover:text-white hover:bg-zinc-100 dark:hover:bg-zinc-800 transition-colors"
            aria-label="Close navigation menu"
          >
            <X className="w-4 h-4" />
          </button>
        ) : (
          !collapsed && (
            <button
              onClick={onToggleCollapse}
              className="p-1.5 rounded-lg text-zinc-400 hover:text-zinc-900 dark:hover:text-white hover:bg-zinc-100 dark:hover:bg-zinc-800 transition-colors"
              title="Collapse sidebar"
              aria-label="Collapse sidebar"
            >
              <ChevronLeft className="w-4 h-4" />
            </button>
          )
        )}
      </div>

      {/* Scrollable Navigation Sections */}
      <div className="flex-1 overflow-y-auto px-3 py-5 space-y-6">
        {/* Section 1: Library */}
        <div>
          <div className={`px-2.5 mb-1.5 text-[10px] font-mono font-semibold uppercase tracking-[0.12em] text-zinc-400 dark:text-zinc-500 ${collapsed ? 'text-center px-0' : ''}`}>
            {collapsed ? '·' : 'Library'}
          </div>
          <div className="space-y-0.5">
            <button
              onClick={() => {
                onToggleBookmarked(false);
                onSelectCollection(null);
                onSelectCategory('all');
                onFilterByRepo('all');
                closeIfMobile();
              }}
              className={navItemClass(isExploreActive, collapsed)}
              title="Explore All Courses"
            >
              <div className="flex items-center gap-2.5 min-w-0">
                <Compass className={`w-4 h-4 shrink-0 ${isExploreActive ? 'text-indigo-600 dark:text-indigo-400' : 'text-zinc-400 dark:text-zinc-500 group-hover:text-zinc-700 dark:group-hover:text-zinc-300'}`} />
                {!collapsed && <span className="truncate">Explore Library</span>}
              </div>
            </button>

            <button
              onClick={() => {
                onOpenLearningPaths();
                closeIfMobile();
              }}
              className={navItemClass(isLearningPathsActive, collapsed)}
              title="Curated Learning Paths"
            >
              <div className="flex items-center gap-2.5 min-w-0">
                <Layers className={`w-4 h-4 shrink-0 ${isLearningPathsActive ? 'text-indigo-600 dark:text-indigo-400' : 'text-zinc-400 dark:text-zinc-500 group-hover:text-zinc-700 dark:group-hover:text-zinc-300'}`} />
                {!collapsed && <span className="truncate">Learning Paths</span>}
              </div>
            </button>

            <button
              onClick={() => {
                onToggleBookmarked(true);
                onSelectCollection(null);
                closeIfMobile();
              }}
              className={navItemClass(showOnlyBookmarked, collapsed)}
              title="Saved Bookmarks"
            >
              <div className="flex items-center gap-2.5 min-w-0">
                <Bookmark className={`w-4 h-4 shrink-0 ${showOnlyBookmarked ? 'text-indigo-600 dark:text-indigo-400 fill-indigo-600/15' : 'text-zinc-400 dark:text-zinc-500 group-hover:text-zinc-700 dark:group-hover:text-zinc-300'}`} />
                {!collapsed && <span className="truncate">Bookmarked</span>}
              </div>
              {!collapsed && bookmarkedCount > 0 && (
                <span className="text-[11px] font-mono text-zinc-400 dark:text-zinc-500 tabular-nums">
                  {bookmarkedCount}
                </span>
              )}
            </button>

            <button
              onClick={() => {
                onSelectRecentlyViewed();
                closeIfMobile();
              }}
              className={navItemClass(isRecentlyViewedActive, collapsed)}
              title="Recently Viewed"
            >
              <div className="flex items-center gap-2.5 min-w-0">
                <Clock className={`w-4 h-4 shrink-0 ${isRecentlyViewedActive ? 'text-indigo-600 dark:text-indigo-400' : 'text-zinc-400 dark:text-zinc-500 group-hover:text-zinc-700 dark:group-hover:text-zinc-300'}`} />
                {!collapsed && <span className="truncate">Recently Viewed</span>}
              </div>
              {!collapsed && recentlyViewedCount > 0 && (
                <span className="text-[11px] font-mono text-zinc-400 dark:text-zinc-500 tabular-nums">
                  {recentlyViewedCount}
                </span>
              )}
            </button>

            {onSelectAnalytics && (
              <button
                onClick={() => {
                  onSelectAnalytics();
                  closeIfMobile();
                }}
                className={navItemClass(isAnalyticsActive, collapsed)}
                title="Study Analytics"
              >
                <div className="flex items-center gap-2.5 min-w-0">
                  <BarChart3 className={`w-4 h-4 shrink-0 ${isAnalyticsActive ? 'text-indigo-600 dark:text-indigo-400' : 'text-zinc-400 dark:text-zinc-500 group-hover:text-zinc-700 dark:group-hover:text-zinc-300'}`} />
                  {!collapsed && <span className="truncate">Study Analytics</span>}
                </div>
                {!collapsed && totalCompletedCount > 0 && (
                  <span className="text-[11px] font-mono text-zinc-400 dark:text-zinc-500 tabular-nums">
                    {totalCompletedCount}
                  </span>
                )}
              </button>
            )}
          </div>
        </div>

        <div className="h-px bg-zinc-200/70 dark:bg-zinc-800/70 mx-2" />

        {/* Section 2: Source Repositories */}
        <div>
          <div className={`px-2.5 mb-1.5 text-[10px] font-mono font-semibold uppercase tracking-[0.12em] text-zinc-400 dark:text-zinc-500 flex items-center ${collapsed ? 'justify-center px-0' : ''}`}>
            {collapsed ? <GitBranch className="w-3.5 h-3.5" /> : 'Repositories'}
          </div>
          <div className="space-y-0.5">
            {[
              { id: 'cs-video-courses' as const, label: 'cs-video-courses', short: '01', title: 'Developer-Y / cs-video-courses', Icon: GitBranch },
              { id: 'math-science-video-lectures' as const, label: 'math-science-lectures', short: '02', title: 'Developer-Y / math-science-video-lectures', Icon: GitBranch },
              { id: 'zero-to-ai' as const, label: 'zero-to-ai', short: '03', title: 'PavanMudigonda / zero-to-ai (Free AI/ML Course & 950+ Notebooks)', Icon: Sparkles },
              { id: 'coding-interview-university' as const, label: 'coding-interview-univ', short: '04', title: 'John Washam / coding-interview-university (320k+ stars)', Icon: Terminal },
              { id: 'ai-engineering-from-scratch' as const, label: 'ai-engineering-scratch', short: '05', title: 'Rohit G / ai-engineering-from-scratch (542 lessons, 20 phases)', Icon: Cpu },
              { id: 'ethical-hacking-drive' as const, label: 'ethical-hacking-drive', short: '06', title: 'Complete Ethical Hacking Masterclass (Google Drive · 341 Streaming Videos)', Icon: Shield },
              { id: 'ethical-hacking-scratch' as const, label: 'learn-hacking-scratch', short: '07', title: 'Learn Ethical Hacking From Scratch — Zaid Sabih / zSecurity (Google Drive · 136 Streaming Videos)', Icon: Shield },
              { id: 'open-culture-engineering' as const, label: 'openculture-engineering', short: '08', title: 'Open Culture Free Engineering Courses (43 University Courses)', Icon: Cog },
              { id: 'open-culture-physics' as const, label: 'openculture-physics', short: '09', title: 'Open Culture Free Physics Courses (85 University Courses)', Icon: Atom },
              { id: 'open-culture-math' as const, label: 'openculture-math', short: '10', title: 'Open Culture Free Mathematics Courses (56 University Courses)', Icon: Divide },
              { id: 'open-culture-astronomy' as const, label: 'openculture-astronomy', short: '11', title: 'Open Culture Free Astronomy Courses (16 University Courses)', Icon: Sparkles },
              { id: 'open-culture-cs' as const, label: 'openculture-cs', short: '12', title: 'Open Culture Free Computer Science Courses (187 Courses)', Icon: Terminal },
              { id: 'open-culture-biology' as const, label: 'openculture-biology', short: '13', title: 'Open Culture Free Biology Courses (51 University Courses)', Icon: FlaskConical },
            ].map(({ id, label, short, title, Icon }) => {
              const active = activeRepoFilter === id;
              return (
                <button
                  key={id}
                  onClick={() => {
                    onFilterByRepo(id);
                    closeIfMobile();
                  }}
                  className={navItemClass(active, collapsed)}
                  title={title}
                >
                  <div className="flex items-center gap-2.5 min-w-0">
                    <Icon className={`w-3.5 h-3.5 shrink-0 ${active ? 'text-indigo-600 dark:text-indigo-400' : 'text-zinc-400 dark:text-zinc-500 group-hover:text-zinc-700 dark:group-hover:text-zinc-300'}`} />
                    {!collapsed && <span className="truncate font-mono text-[12px]">{label}</span>}
                  </div>
                  {!collapsed && (
                    <span className={`text-[10px] font-mono tabular-nums ${active ? 'text-indigo-600 dark:text-indigo-400 font-semibold' : 'text-zinc-400 dark:text-zinc-600'}`}>
                      {short}
                    </span>
                  )}
                </button>
              );
            })}
          </div>
        </div>

        <div className="h-px bg-zinc-200/70 dark:bg-zinc-800/70 mx-2" />

        {/* Section 3: Disciplines */}
        <div>
          <div className={`px-2.5 mb-1.5 text-[10px] font-mono font-semibold uppercase tracking-[0.12em] text-zinc-400 dark:text-zinc-500 ${collapsed ? 'text-center px-0' : ''}`}>
            {collapsed ? '·' : 'Disciplines'}
          </div>
          <div className="space-y-0.5">
            {CATEGORIES_TAXONOMY.filter((cat) => cat.id !== 'all').map((cat) => {
              const isSelected =
                activeCategory === cat.id &&
                !showOnlyBookmarked &&
                !isRecentlyViewedActive &&
                !isAnalyticsActive &&
                !isLearningPathsActive &&
                !activeCollectionId &&
                activeRepoFilter === 'all';
              return (
                <button
                  key={cat.id}
                  onClick={() => {
                    onToggleBookmarked(false);
                    onSelectCollection(null);
                    onSelectCategory(cat.id as CategoryType);
                    onFilterByRepo('all');
                    closeIfMobile();
                  }}
                  className={navItemClass(isSelected, collapsed)}
                  title={cat.name}
                >
                  <div className="flex items-center gap-2.5 min-w-0">
                    <span className="shrink-0">{getCategoryIcon(cat.id, isSelected)}</span>
                    {!collapsed && <span className="truncate">{cat.name}</span>}
                  </div>
                  {!collapsed && (
                    <span className={`text-[11px] font-mono tabular-nums ${isSelected ? 'text-zinc-900 dark:text-zinc-200' : 'text-zinc-400 dark:text-zinc-600'}`}>
                      {cat.count}
                    </span>
                  )}
                </button>
              );
            })}
          </div>
        </div>

        <div className="h-px bg-zinc-200/70 dark:bg-zinc-800/70 mx-2" />

        {/* Section 4: My Collections */}
        <div>
          <div className={`px-2.5 mb-2 flex items-center ${collapsed ? 'justify-center px-0' : 'justify-between'}`}>
            {!collapsed && (
              <span className="text-[10px] font-mono font-semibold uppercase tracking-[0.12em] text-zinc-400 dark:text-zinc-500">
                Collections
              </span>
            )}
            <div className="flex items-center gap-0.5">
              <button
                onClick={() => {
                  onOpenImportExport();
                  closeIfMobile();
                }}
                className="p-1 rounded-md text-zinc-400 hover:text-indigo-600 dark:hover:text-indigo-400 hover:bg-zinc-100 dark:hover:bg-zinc-800 transition-colors"
                title="Export or Import Collections (JSON)"
                aria-label="Export or Import Collections"
              >
                <ArrowDownUp className="w-3.5 h-3.5" />
              </button>
              <button
                onClick={() => {
                  onOpenCreateCollection();
                  closeIfMobile();
                }}
                className="p-1 rounded-md text-zinc-400 hover:text-indigo-600 dark:hover:text-indigo-400 hover:bg-zinc-100 dark:hover:bg-zinc-800 transition-colors"
                title="New Collection"
                aria-label="Create New Collection"
              >
                <FolderPlus className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>

          <div className="space-y-0.5">
            {collections.length === 0 && !collapsed && (
              <div className="px-3 py-3 text-center rounded-xl border border-dashed border-zinc-200 dark:border-zinc-800 my-1">
                <p className="text-xs text-zinc-500 dark:text-zinc-400 mb-2">
                  No collections yet
                </p>
                <button
                  onClick={() => {
                    onOpenImportExport();
                    closeIfMobile();
                  }}
                  className="inline-flex items-center gap-1.5 text-xs font-medium text-indigo-600 dark:text-indigo-400 hover:underline"
                >
                  <FileJson className="w-3.5 h-3.5" />
                  <span>Import JSON backup</span>
                </button>
              </div>
            )}

            {collections.map((col) => {
              const isSelected = activeCollectionId === col.id;
              return (
                <div key={col.id} className="group relative flex items-center">
                  <button
                    onClick={() => {
                      onSelectCollection(col.id);
                      closeIfMobile();
                    }}
                    className={navItemClass(isSelected, collapsed)}
                    title={col.name}
                  >
                    <div className="flex items-center gap-2.5 min-w-0 pr-5">
                      <Folder className={`w-4 h-4 shrink-0 ${isSelected ? 'text-indigo-600 dark:text-indigo-400' : 'text-zinc-400 dark:text-zinc-500 group-hover:text-zinc-700 dark:group-hover:text-zinc-300'}`} />
                      {!collapsed && <span className="truncate">{col.name}</span>}
                    </div>
                    {!collapsed && (
                      <span className="text-[11px] font-mono text-zinc-400 dark:text-zinc-500 tabular-nums group-hover:opacity-0 transition-opacity">
                        {col.courseIds.length}
                      </span>
                    )}
                  </button>

                  {!collapsed && onExportSingleCollection && (
                    <button
                      onClick={(e) => {
                        e.stopPropagation();
                        onExportSingleCollection(col);
                      }}
                      className="absolute right-2 opacity-0 group-hover:opacity-100 focus:opacity-100 p-1 text-zinc-400 hover:text-indigo-600 dark:hover:text-indigo-400 hover:bg-zinc-200/70 dark:hover:bg-zinc-700 rounded-md transition-all"
                      title={`Export "${col.name}" as JSON`}
                      aria-label={`Export ${col.name} as JSON`}
                    >
                      <Download className="w-3.5 h-3.5" />
                    </button>
                  )}
                </div>
              );
            })}

            {!collapsed && collections.length > 0 && (
              <div className="pt-2.5">
                <button
                  onClick={() => {
                    onOpenImportExport();
                    closeIfMobile();
                  }}
                  className="w-full flex items-center justify-center gap-1.5 py-2 px-2.5 text-xs font-medium text-zinc-600 dark:text-zinc-300 hover:text-zinc-950 dark:hover:text-white bg-zinc-50 hover:bg-zinc-100 dark:bg-zinc-900 dark:hover:bg-zinc-800 border border-zinc-200/80 dark:border-zinc-800 rounded-lg transition-colors"
                  title="Export all collections to JSON or restore from JSON backup"
                >
                  <ArrowDownUp className="w-3.5 h-3.5 text-indigo-600 dark:text-indigo-400" />
                  <span>Backup / Restore JSON</span>
                </button>
              </div>
            )}
          </div>
        </div>
      </div>

      {/* Desktop Collapsed Footer Expand Button */}
      {collapsed && !mobile && (
        <div className="p-3 border-t border-zinc-200/70 dark:border-zinc-800/70 flex justify-center shrink-0">
          <button
            onClick={onToggleCollapse}
            className="p-2 rounded-lg text-zinc-400 hover:text-zinc-900 dark:hover:text-white hover:bg-zinc-100 dark:hover:bg-zinc-800 transition-colors"
            title="Expand sidebar"
            aria-label="Expand sidebar"
          >
            <ChevronRight className="w-4 h-4" />
          </button>
        </div>
      )}
    </div>
  );

  return (
    <>
      {/* Desktop Persistent Sidebar */}
      <aside
        className={`hidden lg:flex fixed top-0 bottom-0 left-0 z-30 flex-col transition-all duration-200 ${
          isCollapsed ? 'w-[72px]' : 'w-64'
        }`}
      >
        {renderSidebarContent(isCollapsed, false)}
      </aside>

      {/* Mobile / Tablet Slide-over Navigation Drawer */}
      {isMobileOpen && (
        <div className="fixed inset-0 z-50 lg:hidden flex">
          <div
            onClick={onCloseMobile}
            className="fixed inset-0 bg-zinc-950/50 backdrop-blur-xs animate-fade-in"
            aria-hidden="true"
          />
          <aside className="relative w-72 max-w-[85vw] h-full shadow-2xl animate-slide-in-left">
            {renderSidebarContent(false, true)}
          </aside>
        </div>
      )}
    </>
  );
};
