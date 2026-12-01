import React, { useState, useEffect } from 'react';
import { X, PlusCircle } from 'lucide-react';
import { Course, CategoryType, Difficulty } from '../types/index.ts';
import { calculateTextReadingTime } from '../utils/readingTime.ts';

interface AddCourseModalProps {
  isOpen: boolean;
  onClose: () => void;
  onAddCourse: (newCourse: Course) => void;
  totalCoursesCount: number;
}

export const AddCourseModal: React.FC<AddCourseModalProps> = ({
  isOpen,
  onClose,
  onAddCourse,
  totalCoursesCount,
}) => {
  const [code, setCode] = useState('');
  const [title, setTitle] = useState('');
  const [instructor, setInstructor] = useState('');
  const [institution, setInstitution] = useState('MIT');
  const [category, setCategory] = useState<CategoryType>('cs');
  const [subtopic, setSubtopic] = useState('');
  const [sourceUrl, setSourceUrl] = useState('');
  const [difficulty, setDifficulty] = useState<Difficulty>('Intermediate');
  const [durationHours, setDurationHours] = useState('30');
  const [lectureCount, setLectureCount] = useState('20');
  const [description, setDescription] = useState('');

  useEffect(() => {
    if (!isOpen) return;
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', handleKey);
    return () => window.removeEventListener('keydown', handleKey);
  }, [isOpen, onClose]);

  if (!isOpen) return null;

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!title.trim() || !sourceUrl.trim()) return;

    const newCourse: Course = {
      id: `custom-${Date.now()}`,
      code: code.trim() || 'CUSTOM 101',
      title: title.trim(),
      description:
        description.trim() || `Course on ${subtopic || title} from ${institution}.`,
      category,
      subtopic: subtopic.trim() || 'General Studies',
      instructor: instructor.trim() || 'Distinguished Faculty',
      institution,
      platform: institution.includes('MIT')
        ? 'MIT OCW'
        : institution.includes('Stanford')
        ? 'Stanford Online'
        : 'YouTube',
      difficulty,
      durationHours: Number(durationHours) || 30,
      lectureCount: Number(lectureCount) || 20,
      sourceUrl: sourceUrl.trim(),
      thumbnailPattern:
        category === 'ai'
          ? 'ai-neural'
          : category === 'cybersecurity'
          ? 'cyber-security'
          : category === 'physics'
          ? 'quantum-wave'
          : category === 'calculus'
          ? 'calculus-curve'
          : category === 'math'
          ? 'linear-algebra'
          : 'algorithms-graph',
      prerequisites: ['Introductory university coursework'],
      learningOutcomes: [
        `Understand core principles and theoretical frameworks of ${subtopic || title}`,
        `Complete assignments and video lectures provided by ${institution}`,
        `Apply techniques to practical problem sets and systems`,
      ],
      modules: [
        {
          id: 1,
          title: `${title.trim()}: Introductory Lecture`,
          duration: '50m',
          topic: subtopic || 'Foundations',
        },
        {
          id: 2,
          title: 'Core Theoretical Framework & Analysis',
          duration: '55m',
          topic: subtopic || 'Analysis',
        },
        {
          id: 3,
          title: 'Problem Solving & Advanced Invariants',
          duration: '52m',
          topic: subtopic || 'Advanced',
        },
      ],
      year: new Date().getFullYear(),
      language: 'English',
      rating: 4.9,
      viewsEstimate: 'Custom Entry',
      format: 'Curated Video Lectures',
      repoOrder: totalCoursesCount + 1,
      repoSource: 'custom',
    };

    onAddCourse(newCourse);
    onClose();
  };

  const currentDescTime = calculateTextReadingTime(description);
  const inputClass =
    'w-full px-3 py-2 text-xs bg-zinc-50 dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800 rounded-xl text-zinc-950 dark:text-white placeholder:text-zinc-400 dark:placeholder:text-zinc-500 focus:outline-none focus:border-indigo-500 focus:ring-2 focus:ring-indigo-500/15 transition-all';

  return (
    <div className="fixed inset-0 z-50 overflow-y-auto">
      <div
        onClick={onClose}
        className="fixed inset-0 bg-zinc-950/55 backdrop-blur-xs animate-fade-in"
        aria-hidden="true"
      />

      <div className="min-h-full flex items-center justify-center p-4">
        <div className="relative w-full max-w-lg bg-white dark:bg-[#111114] rounded-2xl shadow-2xl border border-zinc-200/90 dark:border-zinc-800 overflow-hidden animate-scale-in">
          {/* Header */}
          <div className="px-6 py-4 border-b border-zinc-200/75 dark:border-zinc-800/80 flex items-center justify-between">
            <div className="flex items-center gap-3">
              <div className="w-8 h-8 rounded-lg bg-zinc-100 dark:bg-zinc-900 border border-zinc-200/80 dark:border-zinc-800 flex items-center justify-center text-indigo-600 dark:text-indigo-400">
                <PlusCircle className="w-4 h-4" />
              </div>
              <div>
                <h3 className="font-display text-base font-semibold text-zinc-950 dark:text-white leading-tight">
                  Add Course to Catalog
                </h3>
                <p className="text-[11px] text-zinc-500 dark:text-zinc-400 mt-0.5">
                  Index a university video lecture series or online courseware
                </p>
              </div>
            </div>
            <button
              onClick={onClose}
              className="p-1.5 text-zinc-400 hover:text-zinc-900 dark:hover:text-white hover:bg-zinc-100 dark:hover:bg-zinc-800 rounded-lg transition-colors"
              aria-label="Close modal"
            >
              <X className="w-4 h-4" />
            </button>
          </div>

          <form onSubmit={handleSubmit} className="p-6 space-y-4 text-xs">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="block font-semibold text-zinc-700 dark:text-zinc-300 mb-1.5">
                  Course Code *
                </label>
                <input
                  type="text"
                  required
                  value={code}
                  onChange={(e) => setCode(e.target.value)}
                  placeholder="e.g. MIT 6.042J"
                  className={`${inputClass} font-mono`}
                />
              </div>

              <div>
                <label className="block font-semibold text-zinc-700 dark:text-zinc-300 mb-1.5">
                  Institution *
                </label>
                <select
                  value={institution}
                  onChange={(e) => setInstitution(e.target.value)}
                  className={inputClass}
                >
                  <option value="MIT">MIT</option>
                  <option value="Stanford University">Stanford University</option>
                  <option value="Harvard University">Harvard University</option>
                  <option value="UC Berkeley">UC Berkeley</option>
                  <option value="Carnegie Mellon">Carnegie Mellon</option>
                  <option value="Caltech">Caltech</option>
                  <option value="University of Victoria">University of Victoria</option>
                  <option value="Independent / University">Independent University</option>
                </select>
              </div>
            </div>

            <div>
              <label className="block font-semibold text-zinc-700 dark:text-zinc-300 mb-1.5">
                Course Title *
              </label>
              <input
                type="text"
                required
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                placeholder="e.g. Mathematics for Computer Science"
                className={inputClass}
              />
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="block font-semibold text-zinc-700 dark:text-zinc-300 mb-1.5">
                  Category *
                </label>
                <select
                  value={category}
                  onChange={(e) => setCategory(e.target.value as CategoryType)}
                  className={inputClass}
                >
                  <option value="cs">Computer Science</option>
                  <option value="cybersecurity">Cybersecurity &amp; Ethical Hacking</option>
                  <option value="ai">Artificial Intelligence</option>
                  <option value="calculus">Calculus</option>
                  <option value="math">Mathematics</option>
                  <option value="physics">Physics & Astronomy</option>
                  <option value="chemistry">Chemistry & Biology</option>
                  <option value="robotics">Robotics</option>
                  <option value="engineering">Engineering</option>
                </select>
              </div>

              <div>
                <label className="block font-semibold text-zinc-700 dark:text-zinc-300 mb-1.5">
                  Subtopic
                </label>
                <input
                  type="text"
                  value={subtopic}
                  onChange={(e) => setSubtopic(e.target.value)}
                  placeholder="e.g. Discrete Math & Logic"
                  className={inputClass}
                />
              </div>
            </div>

            <div className="grid grid-cols-3 gap-3">
              <div>
                <label className="block font-semibold text-zinc-700 dark:text-zinc-300 mb-1.5">
                  Difficulty
                </label>
                <select
                  value={difficulty}
                  onChange={(e) => setDifficulty(e.target.value as Difficulty)}
                  className={inputClass}
                >
                  <option value="Introductory">Introductory</option>
                  <option value="Intermediate">Intermediate</option>
                  <option value="Advanced">Advanced</option>
                </select>
              </div>

              <div>
                <label className="block font-semibold text-zinc-700 dark:text-zinc-300 mb-1.5">
                  Hours
                </label>
                <input
                  type="number"
                  value={durationHours}
                  onChange={(e) => setDurationHours(e.target.value)}
                  className={`${inputClass} font-mono`}
                />
              </div>

              <div>
                <label className="block font-semibold text-zinc-700 dark:text-zinc-300 mb-1.5">
                  Lectures
                </label>
                <input
                  type="number"
                  value={lectureCount}
                  onChange={(e) => setLectureCount(e.target.value)}
                  className={`${inputClass} font-mono`}
                />
              </div>
            </div>

            <div>
              <label className="block font-semibold text-zinc-700 dark:text-zinc-300 mb-1.5">
                Instructor
              </label>
              <input
                type="text"
                value={instructor}
                onChange={(e) => setInstructor(e.target.value)}
                placeholder="e.g. Prof. Albert R. Meyer & Prof. Ronitt Rubinfeld"
                className={inputClass}
              />
            </div>

            <div>
              <label className="block font-semibold text-zinc-700 dark:text-zinc-300 mb-1.5">
                Course URL (Playlist, MIT OCW, or Course Portal) *
              </label>
              <input
                type="url"
                required
                value={sourceUrl}
                onChange={(e) => setSourceUrl(e.target.value)}
                placeholder="https://ocw.mit.edu/courses/..."
                className={`${inputClass} font-mono`}
              />
            </div>

            <div>
              <div className="flex items-center justify-between mb-1.5">
                <label className="block font-semibold text-zinc-700 dark:text-zinc-300">
                  Course Description
                </label>
                <span className="text-[11px] text-zinc-400 font-mono tabular-nums">
                  {currentDescTime.label} ({currentDescTime.wordCount} words)
                </span>
              </div>
              <textarea
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                placeholder="Detailed curriculum overview, core themes, and analytical focus..."
                rows={3}
                className={inputClass}
              />
            </div>

            <div className="flex items-center justify-end gap-2 pt-3 border-t border-zinc-200/75 dark:border-zinc-800/80">
              <button
                type="button"
                onClick={onClose}
                className="px-4 py-2 font-medium text-zinc-600 dark:text-zinc-400 hover:text-zinc-950 dark:hover:text-white transition-colors"
              >
                Cancel
              </button>
              <button
                type="submit"
                className="px-4 py-2 bg-indigo-600 hover:bg-indigo-700 text-white font-semibold rounded-xl transition-colors"
              >
                Index Course
              </button>
            </div>
          </form>
        </div>
      </div>
    </div>
  );
};
