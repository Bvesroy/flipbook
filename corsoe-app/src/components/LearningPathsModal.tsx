import React, { useEffect } from 'react';
import { X, Layers, Clock, ArrowRight, CheckCircle2 } from 'lucide-react';
import { LearningPath, Course } from '../types/index.ts';
import { LEARNING_PATHS_DATA } from '../data/learningPathsData.ts';
import { COURSES_DATA } from '../data/coursesData.ts';

interface LearningPathsModalProps {
  isOpen: boolean;
  onClose: () => void;
  onSelectPath: (path: LearningPath) => void;
}

export const LearningPathsModal: React.FC<LearningPathsModalProps> = ({
  isOpen,
  onClose,
  onSelectPath,
}) => {
  useEffect(() => {
    if (!isOpen) return;
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', handleKey);
    return () => window.removeEventListener('keydown', handleKey);
  }, [isOpen, onClose]);

  if (!isOpen) return null;

  return (
    <div className="fixed inset-0 z-50 overflow-y-auto">
      <div
        onClick={onClose}
        className="fixed inset-0 bg-zinc-950/55 backdrop-blur-xs animate-fade-in"
        aria-hidden="true"
      />

      <div className="min-h-full flex items-center justify-center p-4">
        <div className="relative w-full max-w-3xl bg-white dark:bg-[#111114] rounded-2xl shadow-2xl border border-zinc-200/90 dark:border-zinc-800 overflow-hidden animate-scale-in">
          {/* Header */}
          <div className="px-6 py-5 border-b border-zinc-200/75 dark:border-zinc-800/80 flex items-center justify-between gap-4">
            <div className="flex items-center gap-3">
              <div className="w-9 h-9 rounded-xl bg-zinc-100 dark:bg-zinc-900 border border-zinc-200/80 dark:border-zinc-800 flex items-center justify-center text-indigo-600 dark:text-indigo-400 shrink-0">
                <Layers className="w-4 h-4" />
              </div>
              <div>
                <h3 className="font-display text-lg font-semibold text-zinc-950 dark:text-white leading-tight">
                  Curated Academic Learning Paths
                </h3>
                <p className="text-xs text-zinc-500 dark:text-zinc-400 mt-0.5">
                  Sequential university lecture tracks designed for foundational mastery
                </p>
              </div>
            </div>
            <button
              onClick={onClose}
              className="p-2 text-zinc-400 hover:text-zinc-900 dark:hover:text-white hover:bg-zinc-100 dark:hover:bg-zinc-800 rounded-lg transition-colors"
              aria-label="Close modal"
            >
              <X className="w-4 h-4" />
            </button>
          </div>

          {/* Tracks List */}
          <div className="p-6 space-y-4 max-h-[75vh] overflow-y-auto">
            {LEARNING_PATHS_DATA.map((path) => {
              const matchedCourses = path.courseIds
                .map((id) => COURSES_DATA.find((c) => c.id === id))
                .filter(Boolean) as Course[];

              return (
                <div
                  key={path.id}
                  className="p-5 border border-zinc-200/85 dark:border-zinc-800 rounded-2xl hover:border-zinc-300 dark:hover:border-zinc-700 transition-all bg-zinc-50/40 dark:bg-zinc-900/40 group space-y-4"
                >
                  <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-3">
                    <div className="space-y-1">
                      <div className="flex flex-wrap items-center gap-2 text-[11px] font-mono text-zinc-500 dark:text-zinc-400 tabular-nums">
                        <span className="uppercase tracking-wider font-semibold text-indigo-600 dark:text-indigo-400">
                          {path.level}
                        </span>
                        <span className="text-zinc-300 dark:text-zinc-700">·</span>
                        <span className="inline-flex items-center gap-1">
                          <Clock className="w-3 h-3" />
                          {path.totalHours} Hours
                        </span>
                        <span className="text-zinc-300 dark:text-zinc-700">·</span>
                        <span>{matchedCourses.length} Courses</span>
                      </div>
                      <h4 className="font-display text-base font-semibold text-zinc-950 dark:text-white group-hover:text-indigo-600 dark:group-hover:text-indigo-400 transition-colors">
                        {path.title}
                      </h4>
                    </div>

                    <button
                      onClick={() => {
                        onSelectPath(path);
                        onClose();
                      }}
                      className="inline-flex items-center justify-center gap-1.5 px-3.5 py-2 bg-zinc-950 dark:bg-white hover:bg-indigo-600 dark:hover:bg-indigo-500 text-white dark:text-zinc-950 dark:hover:text-white text-xs font-semibold rounded-xl transition-colors shrink-0 whitespace-nowrap"
                    >
                      <span>Explore Track</span>
                      <ArrowRight className="w-3.5 h-3.5" />
                    </button>
                  </div>

                  <p className="text-[13px] text-zinc-600 dark:text-zinc-300 leading-relaxed">
                    {path.description}
                  </p>

                  {/* Sequence Strip */}
                  <div className="space-y-2">
                    <span className="text-[10px] font-mono uppercase tracking-[0.12em] text-zinc-400 dark:text-zinc-500 block">
                      Sequence
                    </span>
                    <div className="flex flex-wrap items-center gap-2">
                      {matchedCourses.map((c, idx) => (
                        <div
                          key={c.id}
                          className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-white dark:bg-[#111114] border border-zinc-200/80 dark:border-zinc-800 text-xs"
                        >
                          <span className="text-[10px] font-mono text-indigo-600 dark:text-indigo-400 font-semibold tabular-nums">
                            0{idx + 1}
                          </span>
                          <span className="font-mono text-[11px] text-zinc-950 dark:text-zinc-100 font-semibold">
                            {c.code}
                          </span>
                          <span className="text-zinc-500 dark:text-zinc-400 hidden md:inline truncate max-w-40">
                            {c.title}
                          </span>
                        </div>
                      ))}
                    </div>
                  </div>

                  {/* Highlights */}
                  <div className="border-t border-zinc-200/70 dark:border-zinc-800/80 pt-3">
                    <ul className="space-y-1.5 text-xs text-zinc-600 dark:text-zinc-400">
                      {path.highlights.map((h, i) => (
                        <li key={i} className="flex items-start gap-2">
                          <CheckCircle2 className="w-3.5 h-3.5 text-indigo-600 dark:text-indigo-400 shrink-0 mt-0.5" />
                          <span>{h}</span>
                        </li>
                      ))}
                    </ul>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      </div>
    </div>
  );
};
