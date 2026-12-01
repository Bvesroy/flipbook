export type CategoryType =
  | 'all'
  | 'calculus'
  | 'cybersecurity'
  | 'ai'
  | 'cs'
  | 'math'
  | 'physics'
  | 'chemistry'
  | 'robotics'
  | 'engineering';

export type Difficulty = 'Introductory' | 'Intermediate' | 'Advanced';

export type Platform =
  | 'MIT OCW'
  | 'Stanford Online'
  | 'Harvard University'
  | 'UC Berkeley'
  | 'Carnegie Mellon'
  | 'Caltech'
  | 'YouTube'
  | 'Google Drive'
  | 'edX'
  | 'Zero to AI / GitHub'
  | 'Coding Interview University / GitHub'
  | 'AI Engineering from Scratch / Web'
  | 'Open Culture'
  | 'GitHub Repository';

export interface ModuleItem {
  id: number;
  title: string;
  duration: string;
  topic?: string;
  youtubeId?: string;
  driveFileId?: string;
}

export interface Course {
  id: string;
  code: string;
  title: string;
  description: string;
  category: CategoryType;
  subtopic: string;
  instructor: string;
  institution: string;
  platform: Platform;
  difficulty: Difficulty;
  durationHours: number;
  lectureCount: number;
  sourceUrl: string;
  playlistId?: string;
  defaultVideoId?: string;
  driveFolderId?: string;
  thumbnailPattern:
    | 'ai-neural'
    | 'algorithms-graph'
    | 'calculus-curve'
    | 'cyber-security'
    | 'quantum-wave'
    | 'chemistry-lattice'
    | 'distributed-nodes'
    | 'classical-mechanics'
    | 'robotics-kinetics'
    | 'os-kernel'
    | 'linear-algebra'
    | 'data-systems'
    | 'nlp-transformer'
    | 'discrete-math';
  prerequisites: string[];
  learningOutcomes: string[];
  modules: ModuleItem[];
  year: number;
  language: string;
  rating: number;
  viewsEstimate: string;
  format: 'Full Lecture Series' | 'Complete Courseware' | 'Curated Video Lectures' | 'Full Courseware';
  repoOrder: number;
  repoSource:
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
    | 'custom';
}

export interface UserCollection {
  id: string;
  name: string;
  description?: string;
  courseIds: string[];
  createdAt: string;
  color?: string;
}

export interface LearningPath {
  id: string;
  title: string;
  description: string;
  level: Difficulty;
  category: CategoryType;
  totalHours: number;
  courseIds: string[];
  highlights: string[];
}

export interface FilterState {
  search: string;
  category: CategoryType;
  subtopics: string[];
  difficulties: Difficulty[];
  platforms: string[];
  sort: 'repo' | 'popular' | 'rating' | 'duration-asc' | 'duration-desc' | 'lectures' | 'code' | 'title';
  viewMode: 'grid' | 'list';
  showOnlyBookmarked: boolean;
  activeCollectionId: string | null;
  activeLearningPathId: string | null;
}

export interface LessonCompletionEntry {
  courseId: string;
  lessonId: number;
  completedAt: string;
}

