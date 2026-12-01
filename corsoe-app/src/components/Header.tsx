import React, { useRef, useEffect } from 'react';
import {
  Search,
  Bookmark,
  X,
  Sun,
  Moon,
  RefreshCw,
  Plus,
  ArrowDownUp,
  Menu
} from 'lucide-react';

interface HeaderProps {
  breadcrumbs: { label: string; onClick?: () => void }[];
  searchQuery: string;
  onSearchChange: (query: string) => void;
  bookmarkedCount: number;
  onOpenBookmarked: () => void;
  isDarkMode: boolean;
  onToggleDarkMode: () => void;
  isSyncing: boolean;
  onSyncRepositories: () => void;
  lastSyncTime: string | null;
  onOpenAddCourse: () => void;
  onOpenImportExport?: () => void;
  onOpenMobileMenu?: () => void;
}

export const Header: React.FC<HeaderProps> = ({
  breadcrumbs,
  searchQuery,
  onSearchChange,
  bookmarkedCount,
  onOpenBookmarked,
  isDarkMode,
  onToggleDarkMode,
  isSyncing,
  onSyncRepositories,
  lastSyncTime,
  onOpenAddCourse,
  onOpenImportExport,
  onOpenMobileMenu,
}) => {
  const searchInputRef = useRef<HTMLInputElement>(null);

  // Keyboard shortcut for Cmd/Ctrl+K or '/'
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        searchInputRef.current?.focus();
      } else if (
        e.key === '/' &&
        document.activeElement !== searchInputRef.current &&
        document.activeElement?.tagName !== 'INPUT' &&
        document.activeElement?.tagName !== 'TEXTAREA'
      ) {
        e.preventDefault();
        searchInputRef.current?.focus();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, []);

  return (
    <header className="sticky top-0 z-20 h-15 bg-[#FAFAFB]/85 dark:bg-zinc-950/85 backdrop-blur-xl border-b border-zinc-200/75 dark:border-zinc-800/80 px-4 sm:px-6 lg:px-8 flex items-center justify-between gap-3">
      {/* Zone 1: Mobile Menu Trigger + Breadcrumb */}
      <div className="flex items-center gap-2.5 min-w-0 shrink-0">
        {onOpenMobileMenu && (
          <button
            onClick={onOpenMobileMenu}
            className="lg:hidden p-2 -ml-1.5 rounded-lg text-zinc-600 dark:text-zinc-300 hover:text-zinc-950 dark:hover:text-white hover:bg-zinc-200/60 dark:hover:bg-zinc-800 transition-colors"
            aria-label="Open navigation menu"
          >
            <Menu className="w-4 h-4" />
          </button>
        )}

        <nav
          aria-label="Breadcrumb"
          className="hidden sm:flex items-center gap-1.5 text-[13px] text-zinc-500 dark:text-zinc-400 min-w-0"
        >
          {breadcrumbs.map((crumb, idx) => (
            <React.Fragment key={idx}>
              {idx > 0 && <span className="text-zinc-300 dark:text-zinc-700 select-none">/</span>}
              {crumb.onClick ? (
                <button
                  onClick={crumb.onClick}
                  className="hover:text-zinc-950 dark:hover:text-white transition-colors truncate max-w-36 font-medium whitespace-nowrap"
                >
                  {crumb.label}
                </button>
              ) : (
                <span className="text-zinc-950 dark:text-zinc-100 font-semibold truncate max-w-44 whitespace-nowrap">
                  {crumb.label}
                </span>
              )}
            </React.Fragment>
          ))}
        </nav>
      </div>

      {/* Zone 2: Centered Command Search */}
      <div className="flex-1 max-w-md mx-auto">
        <div className="relative flex items-center">
          <Search className="w-4 h-4 text-zinc-400 dark:text-zinc-500 absolute left-3 pointer-events-none" />
          <input
            ref={searchInputRef}
            type="text"
            value={searchQuery}
            onChange={(e) => onSearchChange(e.target.value)}
            placeholder="Search courses, faculty, topics, or code..."
            className="w-full h-9 pl-9 pr-12 text-[13px] bg-white dark:bg-zinc-900 border border-zinc-200/90 dark:border-zinc-800 rounded-lg text-zinc-950 dark:text-zinc-100 placeholder:text-zinc-400 dark:placeholder:text-zinc-500 focus:outline-none focus:border-indigo-500 dark:focus:border-indigo-400 focus:ring-2 focus:ring-indigo-500/15 transition-all"
          />
          {searchQuery ? (
            <button
              onClick={() => onSearchChange('')}
              className="absolute right-2.5 p-1 text-zinc-400 hover:text-zinc-700 dark:hover:text-zinc-200 rounded transition-colors"
              title="Clear search"
              aria-label="Clear search"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          ) : (
            <kbd className="hidden sm:inline-flex items-center absolute right-2.5 px-1.5 py-0.5 text-[10px] font-mono text-zinc-400 dark:text-zinc-500 bg-zinc-50 dark:bg-zinc-800/80 border border-zinc-200/80 dark:border-zinc-700/80 rounded pointer-events-none">
              ⌘K
            </kbd>
          )}
        </div>
      </div>

      {/* Zone 3: Streamlined Utility Actions */}
      <div className="flex items-center gap-1.5 shrink-0">
        {/* Sync Repositories */}
        <button
          onClick={onSyncRepositories}
          disabled={isSyncing}
          className="h-9 px-2.5 inline-flex items-center gap-1.5 text-xs font-medium rounded-lg border border-zinc-200/80 dark:border-zinc-800 bg-white dark:bg-zinc-900 text-zinc-700 dark:text-zinc-300 hover:text-zinc-950 dark:hover:text-white hover:bg-zinc-50 dark:hover:bg-zinc-800 disabled:opacity-50 transition-colors whitespace-nowrap"
          title={lastSyncTime ? `Sync with GitHub repos (Last synced: ${lastSyncTime})` : 'Sync with repositories'}
        >
          <RefreshCw className={`w-3.5 h-3.5 text-zinc-500 dark:text-zinc-400 ${isSyncing ? 'animate-spin text-indigo-600 dark:text-indigo-400' : ''}`} />
          <span className="hidden xl:inline">{isSyncing ? 'Syncing…' : 'Sync'}</span>
        </button>

        {/* Export / Import Collections */}
        {onOpenImportExport && (
          <button
            onClick={onOpenImportExport}
            className="h-9 px-2.5 inline-flex items-center gap-1.5 text-xs font-medium rounded-lg border border-zinc-200/80 dark:border-zinc-800 bg-white dark:bg-zinc-900 text-zinc-700 dark:text-zinc-300 hover:text-zinc-950 dark:hover:text-white hover:bg-zinc-50 dark:hover:bg-zinc-800 transition-colors whitespace-nowrap"
            title="Export or Import Collections (JSON)"
          >
            <ArrowDownUp className="w-3.5 h-3.5 text-zinc-500 dark:text-zinc-400" />
            <span className="hidden xl:inline">JSON</span>
          </button>
        )}

        {/* Add Course CTA */}
        <button
          onClick={onOpenAddCourse}
          className="h-9 px-3 inline-flex items-center gap-1.5 text-xs font-semibold rounded-lg bg-zinc-950 hover:bg-zinc-800 dark:bg-white dark:hover:bg-zinc-200 text-white dark:text-zinc-950 transition-colors whitespace-nowrap"
          title="Add a custom course or lecture series"
        >
          <Plus className="w-3.5 h-3.5 stroke-[2.4]" />
          <span className="hidden md:inline">Add Course</span>
        </button>

        <div className="w-px h-5 bg-zinc-200 dark:bg-zinc-800 mx-1 hidden sm:block" />

        {/* Bookmarks Quick Jump */}
        <button
          onClick={onOpenBookmarked}
          className="relative h-9 w-9 inline-flex items-center justify-center rounded-lg text-zinc-600 dark:text-zinc-300 hover:text-zinc-950 dark:hover:text-white hover:bg-zinc-200/60 dark:hover:bg-zinc-800 transition-colors"
          title={`View Bookmarked Courses (${bookmarkedCount})`}
          aria-label="View Bookmarked Courses"
        >
          <Bookmark className="w-4 h-4" />
          {bookmarkedCount > 0 && (
            <span className="absolute top-2 right-2 w-1.5 h-1.5 rounded-full bg-indigo-600 dark:bg-indigo-400" />
          )}
        </button>

        {/* Light / Dark Mode Toggle */}
        <button
          onClick={onToggleDarkMode}
          className="h-9 w-9 inline-flex items-center justify-center rounded-lg text-zinc-600 dark:text-zinc-300 hover:text-zinc-950 dark:hover:text-white hover:bg-zinc-200/60 dark:hover:bg-zinc-800 transition-colors"
          title={isDarkMode ? 'Switch to light mode' : 'Switch to dark mode'}
          aria-label={isDarkMode ? 'Switch to light mode' : 'Switch to dark mode'}
        >
          {isDarkMode ? (
            <Sun className="w-4 h-4 text-amber-400" />
          ) : (
            <Moon className="w-4 h-4" />
          )}
        </button>
      </div>
    </header>
  );
};
