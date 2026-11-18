/* ============================================================================
   Quelle integration settings.

   Stored in the library database (`library_state`), like every other Flipbook
   preference, so a backup carries them and a second window sees them without a
   restart. Nothing here is required: the defaults let the integration work off
   a discovered CLI with no configuration at all.
   ========================================================================== */

const path = require('node:path');

const SETTINGS_KEY = 'quelle.settings';

const DEFAULTS = Object.freeze({
  /** Absolute path to a `quelle` binary. Empty means "discover one". */
  executablePath: null,
  /** Absolute path to a Python that has `quelle` importable (`-m quelle`). */
  pythonPath: null,
  /**
   * Polite-pool contact address. Crossref and OpenAlex ask for one; Quelle puts
   * it in the User-Agent. Unset means Quelle warns and the keyed rate tiers are
   * unavailable, which is a fact the UI shows rather than hides.
   */
  contactEmail: null,
  /** Seconds Quelle may spend on one HTTP request. */
  httpTimeout: null,
  /** Optional relocations of Quelle's own config/data/cache directories. */
  configDir: null,
  dataDir: null,
  cacheDir: null,
  /** Resolution cache lifetime in Flipbook's own database. */
  cacheTtlMs: 2 * 24 * 60 * 60 * 1000,
  /** Download open-access PDFs into the library automatically on save. */
  autoDownloadPdf: false,
  /** Let AI organization see resolved bibliographic metadata. */
  feedAiOrganization: true
});

function cleanPath(value) {
  if (value == null || value === '') return null;
  const str = String(value).trim();
  if (!str) return null;
  return path.isAbsolute(str) ? str : null;
}

function cleanEmail(value) {
  if (value == null || value === '') return null;
  const str = String(value).trim();
  // Deliberately loose: the address goes into a User-Agent string and nothing
  // is sent to it. A wrong address is the reader's own choice; a broken one is
  // worse than none, so newlines and spaces are refused.
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(str)) return null;
  return str;
}

function cleanTimeout(value) {
  const n = Number(value);
  if (!Number.isFinite(n)) return null;
  return Math.min(120, Math.max(5, Math.round(n * 10) / 10));
}

function cleanTtl(value) {
  const n = Number(value);
  if (!Number.isFinite(n) || n <= 0) return DEFAULTS.cacheTtlMs;
  // A month at the top end: metadata does not change hourly, and a resolution
  // is not free for the sources being asked.
  return Math.min(30 * 24 * 60 * 60 * 1000, Math.max(60 * 1000, Math.round(n)));
}

function normalize(raw) {
  const value = raw && typeof raw === 'object' ? raw : {};
  return {
    executablePath: cleanPath(value.executablePath),
    pythonPath: cleanPath(value.pythonPath),
    contactEmail: cleanEmail(value.contactEmail),
    httpTimeout: cleanTimeout(value.httpTimeout),
    configDir: cleanPath(value.configDir),
    dataDir: cleanPath(value.dataDir),
    cacheDir: cleanPath(value.cacheDir),
    cacheTtlMs: cleanTtl(value.cacheTtlMs),
    autoDownloadPdf: value.autoDownloadPdf === true,
    feedAiOrganization: value.feedAiOrganization !== false
  };
}

function createSettings({ store, userData = null }) {
  function read() {
    let raw = null;
    try {
      raw = store.getState(SETTINGS_KEY);
    } catch (_) {
      raw = null;
    }
    if (!raw) return { ...DEFAULTS, downloadDir: defaultDownloadDir(), downloadDirIsDefault: true };
    let parsed = null;
    try {
      parsed = JSON.parse(raw);
    } catch (_) {
      parsed = null;
    }
    const normalized = normalize(parsed);
    return {
      ...normalized,
      downloadDir: cleanPath(parsed && parsed.downloadDir) || defaultDownloadDir(),
      downloadDirIsDefault: !(parsed && cleanPath(parsed.downloadDir))
    };
  }

  function defaultDownloadDir() {
    // User data, never the app bundle: a downloaded paper is the reader's, and
    // it has to survive an app update.
    return path.join(userData || process.cwd(), 'Research', 'Quelle');
  }

  function write(patch = {}) {
    const current = read();
    const merged = normalize({ ...current, ...patch });
    const downloadDir = patch.downloadDir === null
      ? defaultDownloadDir()
      : (patch.downloadDir !== undefined ? cleanPath(patch.downloadDir) || defaultDownloadDir() : current.downloadDir);
    const payload = { ...merged, downloadDir: downloadDir === defaultDownloadDir() ? null : downloadDir };
    store.setState(SETTINGS_KEY, JSON.stringify(payload));
    return read();
  }

  return { read, write, defaultDownloadDir, DEFAULTS };
}

module.exports = { createSettings, normalize, SETTINGS_KEY, DEFAULTS };
