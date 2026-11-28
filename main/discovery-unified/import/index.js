'use strict';

/**
 * Barrel for the discovery import subsystem (INTERFACE.md §10).
 * Nothing here touches Electron or starts I/O; callers inject all dependencies.
 */

const { createImportService, makeResult, backoffDelay, RETRYABLE } = require('./service');
const {
  checkLegalAccess, licenseNoteFor, matchAuthorization, isDrmProtected,
  normalizeDoi, normalizeIsbn, safeHttpUrl, REASONS, RATIONALE
} = require('./legal');
const {
  STATUS, sha256, sha256File, validateMeasured, validateBuffer, validateFile,
  partPathFor, atomicRename
} = require('./verify');

module.exports = {
  createImportService,
  checkLegalAccess,
  licenseNoteFor,
  matchAuthorization,
  isDrmProtected,
  normalizeDoi,
  normalizeIsbn,
  safeHttpUrl,
  REASONS,
  RATIONALE,
  VERIFY_STATUS: STATUS,
  sha256,
  sha256File,
  validateMeasured,
  validateBuffer,
  validateFile,
  partPathFor,
  atomicRename,
  makeResult,
  backoffDelay,
  RETRYABLE
};
