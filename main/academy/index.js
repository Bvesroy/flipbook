'use strict';

const { ensureAcademySchema, seedAcademyCatalog } = require('./schema');
const {
  COURSES_DATA,
  LEARNING_PATHS_DATA,
  CATEGORIES_TAXONOMY,
  buildCategoriesTaxonomy,
} = require('./catalog-data');
const {
  estimateReadingTime,
  calculateEstimatedReadingTime,
  calculateDescriptionReadingTime,
  calculateTextReadingTime,
  getCourseDescriptionReadingTime,
  getCourseDescriptionReadingStats,
  getCourseFullDepthReadingStats,
} = require('./reading-time');

module.exports = {
  ensureAcademySchema,
  seedAcademyCatalog,
  COURSES_DATA,
  LEARNING_PATHS_DATA,
  CATEGORIES_TAXONOMY,
  buildCategoriesTaxonomy,
  estimateReadingTime,
  calculateEstimatedReadingTime,
  calculateDescriptionReadingTime,
  calculateTextReadingTime,
  getCourseDescriptionReadingTime,
  getCourseDescriptionReadingStats,
  getCourseFullDepthReadingStats,
};
