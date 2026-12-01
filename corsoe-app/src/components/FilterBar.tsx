import React from 'react';
import {
  RotateCcw,
  SlidersHorizontal,
  X,
  ArrowUpDown,
  LayoutGrid,
  List,
  Check
} from 'lucide-react';
import { CategoryType, Difficulty } from '../types/index.ts';
import { CATEGORIES_TAXONOMY } from '../data/coursesData.ts';

interface FilterBarProps {
  activeCategory: CategoryType;
  onSelectCategory: (category: CategoryType) => void;
  selectedDifficulties: Difficulty[];
  onToggleDifficulty: (diff: Difficulty) => void;
  selectedInstitutions: string[];
  onToggleInstitution: (inst: string) => void;
  selectedSubtopic: string | null;
  onSelectSubtopic: (subtopic: string | null) => void;
  isDrawerOpen: boolean;
  onToggleDrawer: () => void;
  onCloseDrawer: () => void;
  onResetFilters: () => void;
  totalFilteredCount: number;
  totalCoursesCount: number;
  sortBy: string;
  onSortChange: (sort: string) => void;
  viewMode: 'grid' | 'list';
  onViewModeChange: (mode: 'grid' | 'list') => void;
  activeFilterCount: number;
}

const INSTITUTIONS = [
  'MIT',
  'Stanford University',
  'Harvard University',
  'Yale University',
  'Caltech',
  'Cambridge University',
  'Oxford University',
  'UC Berkeley',
  'Carnegie Mellon',
  'Cornell University',
  'Princeton University',
  'NYU',
  'UCLA',
  'Duke University',
  'Harvey Mudd College',
  'University of Michigan',
  'University of Waterloo',
  'TU Munich',
  'Georgia Tech',
  'University of Washington',
  'Ohio State University',
  'Rice University',
  'Google',
  'Udacity',
  'IBM',
  'Microsoft',
  'UC Davis',
  'UC Irvine',
  'UT Dallas',
  'IIT Madras',
  'IIT Kanpur',
  'IIT Bombay',
  'IIT Delhi',
  'IIT Kharagpur',
  'UNSW Sydney',
  'UWE Bristol',
  'Lund University',
  'Oregon State University',
  'La Trobe University',
  'University of Victoria',
  'Ethical Hacking Masterclass',
  'Learn Ethical Hacking From Scratch',
  'Zero to AI',
  'Coding Interview University',
  'AI Engineering from Scratch'
];

const DIFFICULTIES: Difficulty[] = ['Introductory', 'Intermediate', 'Advanced'];

export const FilterBar: React.FC<FilterBarProps> = ({
  activeCategory,
  onSelectCategory,
  selectedDifficulties,
  onToggleDifficulty,
  selectedInstitutions,
  onToggleInstitution,
  selectedSubtopic,
  onSelectSubtopic,
  isDrawerOpen,
  onToggleDrawer,
  onCloseDrawer,
  onResetFilters,
  totalFilteredCount,
  totalCoursesCount,
  sortBy,
  onSortChange,
  viewMode,
  onViewModeChange,
  activeFilterCount,
}) => {
  const currentCategoryData = CATEGORIES_TAXONOMY.find((c) => c.id === activeCategory);
  const subtopics = currentCategoryData?.subtopics || [];

  const hasActiveFilters =
    activeCategory !== 'all' ||
    selectedDifficulties.length > 0 ||
    selectedInstitutions.length > 0 ||
    selectedSubtopic !== null ||
    activeFilterCount > 0;

  return (
    <div className="space-y-4">
      {/* Row 1: Editorial Underline Discipline Tabs */}
      <div className="flex items-center gap-5 overflow-x-auto no-scrollbar border-b border-zinc-200/80 dark:border-zinc-800/80">
        {CATEGORIES_TAXONOMY.map((cat) => {
          const isActive = activeCategory === cat.id;
          return (
            <button
              key={cat.id}
              onClick={() => {
                onSelectCategory(cat.id as CategoryType);
                onSelectSubtopic(null);
              }}
              className={`relative pb-3 pt-1 text-[13px] whitespace-nowrap transition-colors flex items-center gap-1.5 shrink-0 ${
                isActive
                  ? 'text-zinc-950 dark:text-white font-semibold'
                  : 'text-zinc-500 dark:text-zinc-400 hover:text-zinc-900 dark:hover:text-zinc-200 font-medium'
              }`}
            >
              <span>{cat.name}</span>
              <span
                className={`text-[11px] font-mono tabular-nums ${
                  isActive
                    ? 'text-indigo-600 dark:text-indigo-400 font-semibold'
                    : 'text-zinc-400 dark:text-zinc-600'
                }`}
              >
                {cat.count}
              </span>
              {isActive && (
                <span className="absolute inset-x-0 bottom-0 h-[2px] bg-zinc-950 dark:bg-white rounded-full" />
              )}
            </button>
          );
        })}
      </div>

      {/* Row 2: Subtopics Selector (when active discipline has subtopics) */}
      {subtopics.length > 0 && (
        <div className="flex items-center gap-1.5 overflow-x-auto no-scrollbar pb-0.5">
          <span className="text-[11px] font-mono uppercase tracking-wider text-zinc-400 dark:text-zinc-500 mr-1.5 shrink-0">
            Subtopics
          </span>
          <button
            onClick={() => onSelectSubtopic(null)}
            className={`px-2.5 py-1 rounded-md text-xs font-medium whitespace-nowrap transition-colors ${
              selectedSubtopic === null
                ? 'bg-zinc-950 dark:bg-white text-white dark:text-zinc-950'
                : 'text-zinc-600 dark:text-zinc-400 hover:text-zinc-950 dark:hover:text-white hover:bg-zinc-100 dark:hover:bg-zinc-800/80'
            }`}
          >
            All
          </button>
          {subtopics.map((sub) => {
            const isSelected = selectedSubtopic === sub;
            return (
              <button
                key={sub}
                onClick={() => onSelectSubtopic(isSelected ? null : sub)}
                className={`px-2.5 py-1 rounded-md text-xs font-medium whitespace-nowrap transition-colors ${
                  isSelected
                    ? 'bg-indigo-600 text-white'
                    : 'text-zinc-600 dark:text-zinc-400 hover:text-zinc-950 dark:hover:text-white hover:bg-zinc-100 dark:hover:bg-zinc-800/80'
                }`}
              >
                {sub}
              </button>
            );
          })}
        </div>
      )}

      {/* Row 3: Unified Workspace Toolbar (Count, Level, Sort, Advanced Filters, View Mode) */}
      <div className="flex flex-wrap items-center justify-between gap-3 pt-0.5">
        {/* Left: Count & Reset */}
        <div className="flex items-center gap-2.5 text-xs text-zinc-500 dark:text-zinc-400">
          <span>
            <strong className="font-mono font-semibold text-zinc-950 dark:text-white tabular-nums">
              {totalFilteredCount}
            </strong>{' '}
            of{' '}
            <span className="font-mono tabular-nums">{totalCoursesCount}</span> courses
          </span>

          {hasActiveFilters && (
            <>
              <span className="text-zinc-300 dark:text-zinc-700">·</span>
              <button
                onClick={onResetFilters}
                className="inline-flex items-center gap-1 text-xs font-medium text-indigo-600 dark:text-indigo-400 hover:text-indigo-700 dark:hover:text-indigo-300 transition-colors whitespace-nowrap"
              >
                <RotateCcw className="w-3 h-3" />
                <span>Reset</span>
              </button>
            </>
          )}
        </div>

        {/* Right: Quick Level, Sort, Filters Drawer Toggle, View Mode */}
        <div className="flex flex-wrap items-center gap-2">
          {/* Quick Difficulty Toggles */}
          <div className="hidden md:flex items-center bg-zinc-100/80 dark:bg-zinc-900 p-0.5 rounded-lg border border-zinc-200/70 dark:border-zinc-800">
            {DIFFICULTIES.map((diff) => {
              const isSelected = selectedDifficulties.includes(diff);
              return (
                <button
                  key={diff}
                  onClick={() => onToggleDifficulty(diff)}
                  className={`px-2.5 py-1 rounded-md text-xs font-medium transition-all whitespace-nowrap ${
                    isSelected
                      ? 'bg-white dark:bg-zinc-800 text-zinc-950 dark:text-white shadow-2xs'
                      : 'text-zinc-500 dark:text-zinc-400 hover:text-zinc-900 dark:hover:text-zinc-200'
                  }`}
                >
                  {diff}
                </button>
              );
            })}
          </div>

          {/* Sort Select */}
          <div className="relative inline-flex items-center bg-white dark:bg-zinc-900 border border-zinc-200/85 dark:border-zinc-800 rounded-lg px-2.5 h-8">
            <ArrowUpDown className="w-3.5 h-3.5 text-zinc-400 dark:text-zinc-500 mr-1.5 shrink-0 pointer-events-none" />
            <select
              value={sortBy}
              onChange={(e) => onSortChange(e.target.value)}
              className="text-xs font-medium text-zinc-700 dark:text-zinc-200 bg-transparent pr-3 focus:outline-none cursor-pointer"
              title="Sort courses by"
              aria-label="Sort courses by"
            >
              <option value="repo" className="dark:bg-zinc-900">Repo Order (Default)</option>
              <option value="popular" className="dark:bg-zinc-900">Most Popular</option>
              <option value="rating" className="dark:bg-zinc-900">Highest Rated</option>
              <option value="duration-desc" className="dark:bg-zinc-900">Duration (Longest)</option>
              <option value="duration-asc" className="dark:bg-zinc-900">Duration (Shortest)</option>
              <option value="lectures" className="dark:bg-zinc-900">Most Lectures</option>
              <option value="code" className="dark:bg-zinc-900">Course Code</option>
              <option value="title" className="dark:bg-zinc-900">Alphabetical (A–Z)</option>
            </select>
          </div>

          {/* Advanced Filter Panel Trigger */}
          <button
            onClick={onToggleDrawer}
            className={`h-8 px-3 inline-flex items-center gap-1.5 text-xs font-medium rounded-lg border transition-colors whitespace-nowrap ${
              isDrawerOpen || selectedInstitutions.length > 0 || selectedDifficulties.length > 0
                ? 'bg-zinc-950 dark:bg-white text-white dark:text-zinc-950 border-zinc-950 dark:border-white'
                : 'bg-white dark:bg-zinc-900 text-zinc-700 dark:text-zinc-300 border-zinc-200/85 dark:border-zinc-800 hover:bg-zinc-50 dark:hover:bg-zinc-800'
            }`}
            title="Toggle advanced catalog filters"
          >
            <SlidersHorizontal className="w-3.5 h-3.5" />
            <span>Filters</span>
            {activeFilterCount > 0 && (
              <span className="font-mono text-[10px] opacity-80 tabular-nums">
                ({activeFilterCount})
              </span>
            )}
          </button>

          {/* Grid / List View Switcher */}
          <div className="inline-flex items-center bg-zinc-100/80 dark:bg-zinc-900 p-0.5 rounded-lg border border-zinc-200/70 dark:border-zinc-800 h-8">
            <button
              onClick={() => onViewModeChange('grid')}
              className={`h-7 w-7 inline-flex items-center justify-center rounded-md transition-all ${
                viewMode === 'grid'
                  ? 'bg-white dark:bg-zinc-800 text-zinc-950 dark:text-white shadow-2xs'
                  : 'text-zinc-500 dark:text-zinc-400 hover:text-zinc-900 dark:hover:text-white'
              }`}
              title="Grid view"
              aria-label="Grid view"
            >
              <LayoutGrid className="w-3.5 h-3.5" />
            </button>
            <button
              onClick={() => onViewModeChange('list')}
              className={`h-7 w-7 inline-flex items-center justify-center rounded-md transition-all ${
                viewMode === 'list'
                  ? 'bg-white dark:bg-zinc-800 text-zinc-950 dark:text-white shadow-2xs'
                  : 'text-zinc-500 dark:text-zinc-400 hover:text-zinc-900 dark:hover:text-white'
              }`}
              title="List view"
              aria-label="List view"
            >
              <List className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>
      </div>

      {/* Expandable Advanced Filter Panel */}
      {isDrawerOpen && (
        <div className="p-5 bg-white dark:bg-[#111114] border border-zinc-200/85 dark:border-zinc-800 rounded-2xl shadow-sm space-y-5 animate-slide-down">
          <div className="flex items-center justify-between pb-3 border-b border-zinc-200/70 dark:border-zinc-800/80">
            <div className="flex items-center gap-2">
              <SlidersHorizontal className="w-4 h-4 text-indigo-600 dark:text-indigo-400" />
              <h4 className="text-xs font-semibold uppercase tracking-[0.1em] font-mono text-zinc-900 dark:text-zinc-100">
                Catalog Filters
              </h4>
            </div>
            <button
              onClick={onCloseDrawer}
              className="p-1.5 rounded-lg text-zinc-400 hover:text-zinc-900 dark:hover:text-white hover:bg-zinc-100 dark:hover:bg-zinc-800 transition-colors"
              title="Close filter panel"
              aria-label="Close filter panel"
            >
              <X className="w-4 h-4" />
            </button>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
            {/* Institution Filter */}
            <div className="md:col-span-2">
              <span className="text-[11px] font-mono uppercase tracking-wider text-zinc-400 dark:text-zinc-500 block mb-3">
                University & Source
              </span>
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2">
                {INSTITUTIONS.map((inst) => {
                  const isChecked = selectedInstitutions.includes(inst);
                  return (
                    <button
                      key={inst}
                      type="button"
                      onClick={() => onToggleInstitution(inst)}
                      className={`flex items-center gap-2 px-3 py-2 rounded-lg border text-xs text-left transition-all ${
                        isChecked
                          ? 'bg-indigo-50/70 dark:bg-indigo-500/10 border-indigo-300 dark:border-indigo-500/40 text-indigo-950 dark:text-indigo-200 font-medium'
                          : 'bg-zinc-50/50 dark:bg-zinc-900/50 border-zinc-200/70 dark:border-zinc-800 text-zinc-600 dark:text-zinc-400 hover:text-zinc-950 dark:hover:text-zinc-200 hover:border-zinc-300 dark:hover:border-zinc-700'
                      }`}
                    >
                      <span
                        className={`w-4 h-4 rounded flex items-center justify-center shrink-0 border transition-colors ${
                          isChecked
                            ? 'bg-indigo-600 border-indigo-600 text-white'
                            : 'border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-950'
                        }`}
                      >
                        {isChecked && <Check className="w-3 h-3 stroke-[2.8]" />}
                      </span>
                      <span className="truncate">{inst}</span>
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Difficulty Filter */}
            <div>
              <span className="text-[11px] font-mono uppercase tracking-wider text-zinc-400 dark:text-zinc-500 block mb-3">
                Course Difficulty
              </span>
              <div className="space-y-2">
                {DIFFICULTIES.map((diff) => {
                  const isChecked = selectedDifficulties.includes(diff);
                  return (
                    <button
                      key={diff}
                      type="button"
                      onClick={() => onToggleDifficulty(diff)}
                      className={`w-full flex items-center gap-2 px-3 py-2 rounded-lg border text-xs text-left transition-all ${
                        isChecked
                          ? 'bg-indigo-50/70 dark:bg-indigo-500/10 border-indigo-300 dark:border-indigo-500/40 text-indigo-950 dark:text-indigo-200 font-medium'
                          : 'bg-zinc-50/50 dark:bg-zinc-900/50 border-zinc-200/70 dark:border-zinc-800 text-zinc-600 dark:text-zinc-400 hover:text-zinc-950 dark:hover:text-zinc-200 hover:border-zinc-300 dark:hover:border-zinc-700'
                      }`}
                    >
                      <span
                        className={`w-4 h-4 rounded flex items-center justify-center shrink-0 border transition-colors ${
                          isChecked
                            ? 'bg-indigo-600 border-indigo-600 text-white'
                            : 'border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-950'
                        }`}
                      >
                        {isChecked && <Check className="w-3 h-3 stroke-[2.8]" />}
                      </span>
                      <span>{diff} Level</span>
                    </button>
                  );
                })}
              </div>
            </div>
          </div>

          <div className="pt-3 flex items-center justify-end gap-2 border-t border-zinc-200/70 dark:border-zinc-800/80">
            <button
              onClick={onResetFilters}
              className="px-3.5 py-2 text-xs font-medium text-zinc-600 dark:text-zinc-400 hover:text-zinc-950 dark:hover:text-white transition-colors"
            >
              Clear All
            </button>
            <button
              onClick={onCloseDrawer}
              className="px-4 py-2 text-xs font-semibold text-white dark:text-zinc-950 bg-zinc-950 dark:bg-white hover:bg-zinc-800 dark:hover:bg-zinc-200 rounded-lg transition-colors"
            >
              Apply Filters
            </button>
          </div>
        </div>
      )}
    </div>
  );
};
