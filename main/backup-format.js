const crypto = require('node:crypto');
const fs = require('node:fs');

const BACKUP_FORMAT_IDENTIFIER = 'FLIPBOOK_BACKUP';
const BACKUP_FORMAT_VERSION = '1.1.0';
const SUPPORTED_BACKUP_VERSIONS = Object.freeze(['1.0.0', '1.1.0']);
const BACKUP_FILE_EXTENSION = '.flipbookbackup';

/**
 * Compute SHA-256 hex digest of a Buffer.
 * @param {Buffer|Uint8Array|string} data
 * @returns {string}
 */
function computeBufferSha256(data) {
  return crypto.createHash('sha256').update(data).digest('hex');
}

/**
 * Compute SHA-256 hex digest of a file on disk.
 * @param {string} filePath
 * @returns {string}
 */
function computeFileSha256(filePath) {
  const hash = crypto.createHash('sha256');
  const buffer = fs.readFileSync(filePath);
  hash.update(buffer);
  return hash.digest('hex');
}

/**
 * Generate a random stable identifier.
 * @param {string} prefix
 * @returns {string}
 */
function generateStableId(prefix = 'item') {
  return `${prefix}_${crypto.randomUUID()}`;
}

/**
 * Validate manifest schema and format compatibility.
 * @param {object} manifest
 * @returns {{ valid: boolean, error?: string }}
 */
function validateManifest(manifest) {
  if (!manifest || typeof manifest !== 'object') {
    return { valid: false, error: 'Manifest is empty or not an object' };
  }
  if (manifest.format !== BACKUP_FORMAT_IDENTIFIER) {
    return {
      valid: false,
      error: `Invalid backup format identifier: expected "${BACKUP_FORMAT_IDENTIFIER}", got "${manifest.format}"`
    };
  }
  if (!manifest.version || typeof manifest.version !== 'string') {
    return { valid: false, error: 'Missing or invalid backup version in manifest' };
  }

  // Major version check for forward/backward compatibility
  const major = parseInt(manifest.version.split('.')[0], 10);
  const currentMajor = parseInt(BACKUP_FORMAT_VERSION.split('.')[0], 10);
  if (major > currentMajor) {
    return {
      valid: false,
      error: `Backup version ${manifest.version} is newer than supported version ${BACKUP_FORMAT_VERSION}. Please update Flipbook.`
    };
  }

  if (!manifest.createdAt) {
    return { valid: false, error: 'Manifest missing createdAt timestamp' };
  }

  return { valid: true };
}

module.exports = {
  BACKUP_FORMAT_IDENTIFIER,
  BACKUP_FORMAT_VERSION,
  BACKUP_FILE_EXTENSION,
  computeBufferSha256,
  computeFileSha256,
  generateStableId,
  validateManifest
};
