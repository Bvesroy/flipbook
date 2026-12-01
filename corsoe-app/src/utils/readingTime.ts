import { Course } from '../types/index.ts';

export interface ReadingTimeResult {
  wordCount: number;
  minutes: number;
  seconds: number;
  formattedDuration: string;  // e.g. "1 min read"
  exactTimeLabel: string;     // e.g. "45 sec read" or "1m 15s read"
  fullLabel: string;          // e.g. "1 min read (84 words @ 200 wpm)"
  label: string;              // alias for formattedDuration
  wordsPerMinute: number;     // 200
}

/**
 * Utility function to calculate 'Estimated Reading Time' based on a 200 words/minute
 * reading speed for course descriptions.
 * 
 * Formula:
 * - Word Count = count of whitespace-separated non-empty tokens
 * - Minutes = Math.max(1, Math.ceil(wordCount / wordsPerMinute))
 * - Seconds = Math.round((wordCount / wordsPerMinute) * 60)
 * 
 * @param text The course description text to evaluate
 * @param wordsPerMinute Reading speed (defaults to standard 200 words/min)
 */
export function calculateEstimatedReadingTime(
  text: string,
  wordsPerMinute: number = 200
): ReadingTimeResult {
  if (!text || !text.trim()) {
    return {
      wordCount: 0,
      minutes: 1,
      seconds: 0,
      formattedDuration: '1 min read',
      label: '1 min read',
      exactTimeLabel: '0s read',
      fullLabel: '1 min read (0 words @ 200 wpm)',
      wordsPerMinute
    };
  }

  // Count words by splitting on whitespace
  const words = text.trim().split(/\s+/).filter(Boolean);
  const wordCount = words.length;

  // Exact time calculation based on 200 words/minute
  const totalSeconds = Math.max(15, Math.round((wordCount / wordsPerMinute) * 60));
  const ceilMinutes = Math.max(1, Math.ceil(wordCount / wordsPerMinute));

  let exactTimeLabel = `${totalSeconds}s read`;
  if (totalSeconds >= 60) {
    const mins = Math.floor(totalSeconds / 60);
    const secs = totalSeconds % 60;
    exactTimeLabel = secs > 0 ? `${mins}m ${secs}s read` : `${mins} min read`;
  }

  const formattedDuration = `${ceilMinutes} min read`;
  const fullLabel = `${formattedDuration} (${wordCount} words @ ${wordsPerMinute} wpm)`;

  return {
    wordCount,
    minutes: ceilMinutes,
    seconds: totalSeconds,
    formattedDuration,
    label: formattedDuration,
    exactTimeLabel,
    fullLabel,
    wordsPerMinute
  };
}

// Convenient aliases for backward compatibility and semantic clarity
export const calculateDescriptionReadingTime = calculateEstimatedReadingTime;
export const calculateTextReadingTime = calculateEstimatedReadingTime;

/**
 * Returns the formatted reading time string for a given course description.
 */
export function getCourseDescriptionReadingTime(course: Course): string {
  return calculateEstimatedReadingTime(course.description, 200).formattedDuration;
}

/**
 * Returns full reading time stats for a given course description.
 */
export function getCourseDescriptionReadingStats(course: Course): ReadingTimeResult {
  return calculateEstimatedReadingTime(course.description, 200);
}

/**
 * Calculates reading stats across full curriculum overview (description, outcomes, syllabus).
 */
export function getCourseFullDepthReadingStats(course: Course): { label: string; wordCount: number; seconds: number } {
  const outcomesText = course.learningOutcomes?.join(' ') || '';
  const modulesText = course.modules?.map(m => m.title).join(' ') || '';
  const prereqText = course.prerequisites?.join(' ') || '';

  const fullText = `${course.description} ${outcomesText} ${modulesText} ${prereqText}`;
  const stats = calculateEstimatedReadingTime(fullText, 200);

  return {
    label: stats.formattedDuration,
    wordCount: stats.wordCount,
    seconds: stats.seconds
  };
}
