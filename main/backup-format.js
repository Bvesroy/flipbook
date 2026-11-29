const crypto = require('node:crypto');
const fs = require('node:fs');

const BACKUP_FORMAT_IDENTIFIER = 'FLIPBOOK_BACKUP';
const BACKUP_FORMAT_VERSION = '1.2.0';
const SUPPORTED_BACKUP_VERSIONS = Object.freeze(['1.0.0', '1.1.0', '1.2.0']);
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

  // Major/minor version check: accept 1.0.x, 1.1.x, 1.2.x; reject unsupported/newer versions
  const parts = manifest.version.split('.');
  const major = parseInt(parts[0], 10);
  const minor = parseInt(parts[1] || '0', 10);
  const currentParts = BACKUP_FORMAT_VERSION.split('.');
  const currentMajor = parseInt(currentParts[0], 10);
  const currentMinor = parseInt(currentParts[1] || '0', 10);

  if (!Number.isFinite(major) || !Number.isFinite(minor) || major < 1) {
    return { valid: false, error: `Invalid backup version "${manifest.version}" in manifest` };
  }
  if (major > currentMajor || (major === currentMajor && minor > currentMinor)) {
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

/**
 * Compute deterministic SHA-256 digest of a checksums map (used to detect
 * tampering of checksums.json itself in v1.2.0+ archives).
 * @param {object} checksums
 * @returns {string}
 */
function computeChecksumsDigest(checksums) {
  const sorted = {};
  if (checksums && typeof checksums === 'object') {
    for (const key of Object.keys(checksums).sort()) {
      sorted[key] = checksums[key];
    }
  }
  return computeBufferSha256(Buffer.from(JSON.stringify(sorted), 'utf8'));
}

module.exports = {
  BACKUP_FORMAT_IDENTIFIER,
  BACKUP_FORMAT_VERSION,
  SUPPORTED_BACKUP_VERSIONS,
  BACKUP_FILE_EXTENSION,
  computeBufferSha256,
  computeFileSha256,
  computeChecksumsDigest,
  generateStableId,
  validateManifest
};
