'use strict';

/**
 * Calculate 'Estimated Reading Time' based on a 200 words/minute reading speed.
 *
 * @param {string} text
 * @param {number} [wordsPerMinute=200]
 * @returns {{
 *   wordCount: number,
 *   minutes: number,
 *   seconds: number,
 *   formattedDuration: string,
 *   exactTimeLabel: string,
 *   fullLabel: string,
 *   label: string,
 *   wordsPerMinute: number
 * }}
 */
function calculateEstimatedReadingTime(text, wordsPerMinute = 200) {
  if (!text || typeof text !== 'string' || !text.trim()) {
    return {
      wordCount: 0,
      minutes: 1,
      seconds: 0,
      formattedDuration: '1 min read',
      label: '1 min read',
      exactTimeLabel: '0s read',
      fullLabel: `1 min read (0 words @ ${wordsPerMinute} wpm)`,
      wordsPerMinute,
    };
  }

  const words = text.trim().split(/\s+/).filter(Boolean);
  const wordCount = words.length;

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
    wordsPerMinute,
  };
}

/**
 * Accepts either a plain text string or a Course object and returns reading time stats.
 *
 * @param {string|object} textOrCourse
 * @param {number} [wordsPerMinute=200]
 */
function estimateReadingTime(textOrCourse, wordsPerMinute = 200) {
  if (textOrCourse && typeof textOrCourse === 'object') {
    return calculateEstimatedReadingTime(textOrCourse.description || '', wordsPerMinute);
  }
  return calculateEstimatedReadingTime(textOrCourse || '', wordsPerMinute);
}

const calculateDescriptionReadingTime = calculateEstimatedReadingTime;
const calculateTextReadingTime = calculateEstimatedReadingTime;

function getCourseDescriptionReadingTime(course) {
  return calculateEstimatedReadingTime(course ? course.description : '', 200).formattedDuration;
}

function getCourseDescriptionReadingStats(course) {
  return calculateEstimatedReadingTime(course ? course.description : '', 200);
}

function getCourseFullDepthReadingStats(course) {
  if (!course) {
    return { label: '1 min read', wordCount: 0, seconds: 0 };
  }
  const outcomesText = Array.isArray(course.learningOutcomes) ? course.learningOutcomes.join(' ') : '';
  const modulesText = Array.isArray(course.modules) ? course.modules.map((m) => m.title).join(' ') : '';
  const prereqText = Array.isArray(course.prerequisites) ? course.prerequisites.join(' ') : '';

  const fullText = `${course.description || ''} ${outcomesText} ${modulesText} ${prereqText}`;
  const stats = calculateEstimatedReadingTime(fullText, 200);

  return {
    label: stats.formattedDuration,
    wordCount: stats.wordCount,
    seconds: stats.seconds,
  };
}

module.exports = {
  estimateReadingTime,
  calculateEstimatedReadingTime,
  calculateDescriptionReadingTime,
  calculateTextReadingTime,
  getCourseDescriptionReadingTime,
  getCourseDescriptionReadingStats,
  getCourseFullDepthReadingStats,
};
