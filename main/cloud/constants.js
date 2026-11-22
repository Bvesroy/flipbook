/* ============================================================================
   Cloud Explorer: the closed vocabularies.

   Every string that can cross a module boundary - a provider id, a sync phase,
   a conflict kind, an error code - is defined here once. A second spelling of
   "google-drive" somewhere else is a bug that only shows up at runtime, after a
   sync has already written rows, so the names are frozen and validated.

   The document-type list is deliberately narrower than "everything Drive can
   hold". Flipbook can read PDF and EPUB; a provider adapter still *sees* every
   file, but only these extensions are materialised as books. Keeping the list
   here means the indexer, the renderer and the tests agree on what "a document"
   means.
   ========================================================================== */

/** Provider ids. These are the values stored in `books.remote_provider`. */
const PROVIDERS = Object.freeze({
  GOOGLE_DRIVE: 'google-drive',
  DROPBOX: 'dropbox',
  ONEDRIVE: 'onedrive',
  ICLOUD: 'icloud'
});

const PROVIDER_LIST = Object.freeze(Object.values(PROVIDERS));

/** How a provider authenticates. `local` providers need no token at all. */
const AUTH_KINDS = Object.freeze({ OAUTH: 'oauth', LOCAL: 'local' });

/**
 * Provider capabilities.
 *
 * `delta` means the provider exposes an incremental cursor that reports
 * deletions as well as changes. A provider without it is still usable; the
 * sync engine falls back to a full reconciliation and says so in the run row.
 * `write` is separate from `upload` because deleting and overwriting are
 * distinct promises and the UI gates them separately.
 */
const CAPABILITIES = Object.freeze({
  LIST: 'list',
  DOWNLOAD: 'download',
  UPLOAD: 'upload',
  DELETE: 'delete',
  RENAME: 'rename',
  DELTA: 'delta',
  SHARED: 'shared',
  FOLDERS: 'folders',
  CONTENT_HASH: 'content-hash'
});

/** Document extensions Flipbook can actually open. */
const DOCUMENT_EXTENSIONS = Object.freeze(['pdf', 'epub']);

/** MIME types accepted as documents. */
const DOCUMENT_MIME_TYPES = Object.freeze([
  'application/pdf',
  'application/epub+zip',
  'application/x-mobipocket-ebook'
]);

/** Media kinds kept in `cloud_items` even when they are not documents. */
const FOLDER_MIME = 'application/vnd.flipbook.folder';

/** Sync phases, in the order a run goes through them. */
const SYNC_PHASE = Object.freeze({
  IDLE: 'idle',
  AUTHENTICATING: 'authenticating',
  LISTING: 'listing',
  APPLYING: 'applying',
  INDEXING: 'indexing',
  DEDUPING: 'deduping',
  DONE: 'done',
  FAILED: 'failed',
  CANCELLED: 'cancelled'
});

/** Sync run statuses persisted in `cloud_sync_runs.status`. */
const SYNC_STATUS = Object.freeze({
  RUNNING: 'running',
  OK: 'ok',
  PARTIAL: 'partial',
  FAILED: 'failed',
  CANCELLED: 'cancelled'
});

/** Why a sync stopped early. Mirrors the research service's honesty rule. */
const STOP_REASONS = Object.freeze({
  COMPLETE: 'complete',
  PAGE_LIMIT: 'page-limit',
  TIME_LIMIT: 'time-limit',
  USER: 'user',
  AUTH: 'auth',
  NETWORK: 'network',
  PROVIDER: 'provider'
});

/** Account lifecycle. `error` keeps the account but stops automatic sync. */
const ACCOUNT_STATUS = Object.freeze({
  CONNECTED: 'connected',
  EXPIRED: 'expired',
  REVOKED: 'revoked',
  ERROR: 'error'
});

/** Availability of one cloud item, from the user's point of view. */
const AVAILABILITY = Object.freeze({
  ONLINE: 'online',
  DOWNLOADING: 'downloading',
  OFFLINE: 'offline',
  FAILED: 'failed',
  PLACEHOLDER: 'placeholder' // iCloud item whose bytes are not on this Mac
});

/**
 * Conflict kinds.
 *
 * The distinction matters because only one of them is ever resolved
 * automatically, and that one is `remote-deleted`: a deletion at the provider is
 * a fact, not a choice, so the local row is marked unavailable and kept. Every
 * other kind waits for a human: Flipbook never overwrites a cloud file on the
 * strength of a timestamp.
 */
const CONFLICT_KINDS = Object.freeze({
  REMOTE_MODIFIED: 'remote-modified',   // remote etag changed; local offline copy exists
  BOTH_MODIFIED: 'both-modified',       // remote changed and the offline copy changed
  REMOTE_DELETED: 'remote-deleted',     // gone upstream, still linked locally
  LOCAL_MISSING: 'local-missing',       // linked local file disappeared
  UPLOAD_REJECTED: 'upload-rejected',   // 409/412 on an authorised upload
  IDENTITY_CHANGED: 'identity-changed'  // a row's provider identity was rewritten locally
});

/** How a conflict was settled. Only `keep-both` and explicit user picks exist. */
const CONFLICT_RESOLUTIONS = Object.freeze({
  KEEP_LOCAL: 'keep-local',
  KEEP_REMOTE: 'keep-remote',
  KEEP_BOTH: 'keep-both',
  DISMISS: 'dismiss'
});

/** Duplicate-identity reasons, strongest first. */
const DUPLICATE_REASONS = Object.freeze({
  CONTENT_HASH: 'content-hash',
  PROVIDER_ID: 'provider-id',
  OFFLINE_COPY: 'offline-copy',
  METADATA: 'metadata' // probable only; never auto-collapsed
});

/** Error codes. Every user-facing failure carries one of these. */
const ERROR_CODES = Object.freeze({
  NOT_CONFIGURED: 'not-configured',
  AUTH_REQUIRED: 'auth-required',
  AUTH_DENIED: 'auth-denied',
  AUTH_STATE_MISMATCH: 'auth-state-mismatch',
  TOKEN_REFRESH_FAILED: 'token-refresh-failed',
  PROVIDER_UNSUPPORTED: 'provider-unsupported',
  RATE_LIMITED: 'rate-limited',
  NOT_FOUND: 'not-found',
  PERMISSION_DENIED: 'permission-denied',
  NETWORK: 'network',
  QUOTA: 'quota',
  CONFLICT: 'conflict',
  UNSUPPORTED_FILE: 'unsupported-file',
  NO_BYTES: 'no-bytes',
  CANCELLED: 'cancelled',
  INTERNAL: 'internal'
});

/** HTTP status -> error code, for the transport and every adapter. */
const HTTP_ERROR_CODES = Object.freeze({
  400: ERROR_CODES.PROVIDER_UNSUPPORTED,
  401: ERROR_CODES.AUTH_REQUIRED,
  403: ERROR_CODES.PERMISSION_DENIED,
  404: ERROR_CODES.NOT_FOUND,
  409: ERROR_CODES.CONFLICT,
  412: ERROR_CODES.CONFLICT,
  413: ERROR_CODES.QUOTA,
  429: ERROR_CODES.RATE_LIMITED,
  507: ERROR_CODES.QUOTA
});

/** Retry policy. Shared so no adapter invents its own ceiling. */
const RETRY = Object.freeze({
  ATTEMPTS: 4,
  BASE_MS: 400,
  MAX_MS: 30000,
  JITTER: 0.5,             // full jitter factor around the exponential delay
  RESPECT_RETRY_AFTER: true,
  MAX_RETRY_AFTER_MS: 120000
});

/** Sync ceilings that keep one account from starving the rest of the app. */
const SYNC_LIMITS = Object.freeze({
  MAX_PAGES_PER_RUN: 200,
  PAGE_SIZE: 1000,
  MAX_ITEMS_PER_RUN: 50000,
  RUN_TIME_BUDGET_MS: 5 * 60 * 1000,
  IDLE_STOP_MS: 3000       // a run that yields nothing for this long stops early
});

/** Download ceilings. Mirrors main/offline.js: a copy bigger than this is refused. */
const DOWNLOAD_LIMITS = Object.freeze({
  MAX_BYTES: 2 * 1024 * 1024 * 1024,
  PROGRESS_INTERVAL_MS: 250,
  CONCURRENT_PER_ACCOUNT: 2,
  CONCURRENT_TOTAL: 4
});

/** OAuth application registration. Public clients only; no client secrets. */
const OAUTH_CLIENTS = Object.freeze({
  [PROVIDERS.GOOGLE_DRIVE]: {
    env: 'FLIPBOOK_GOOGLE_CLIENT_ID',
    label: 'Google Drive',
    // Google desktop clients require PKCE and no secret.
    redirect: 'loopback',
    clientIdPattern: /\.apps\.googleusercontent\.com$/,
    scopes: {
      read: ['https://www.googleapis.com/auth/drive.readonly'],
      write: ['https://www.googleapis.com/auth/drive']
    },
    helpUrl: 'https://console.cloud.google.com/apis/credentials'
  },
  [PROVIDERS.DROPBOX]: {
    env: 'FLIPBOOK_DROPBOX_APP_KEY',
    label: 'Dropbox',
    redirect: 'loopback',
    // Dropbox PKCE apps have an app key and no app secret.
    clientIdPattern: /^[a-z0-9]{8,32}$/i,
    scopes: {
      read: ['files.metadata.read', 'files.content.read', 'sharing.read'],
      write: ['files.metadata.read', 'files.content.read', 'files.content.write', 'sharing.read']
    },
    helpUrl: 'https://www.dropbox.com/developers/apps'
  },
  [PROVIDERS.ONEDRIVE]: {
    env: 'FLIPBOOK_ONEDRIVE_CLIENT_ID',
    label: 'OneDrive',
    redirect: 'loopback',
    // Microsoft treats a desktop app as a public client when no secret is sent.
    clientIdPattern: /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i,
    scopes: {
      read: ['offline_access', 'Files.Read'],
      write: ['offline_access', 'Files.ReadWrite']
    },
    helpUrl: 'https://entra.microsoft.com/'
  }
});

/**
 * iCloud Drive is not an OAuth provider and cannot be made into one.
 *
 * macOS exposes iCloud Drive as a directory in the user's home; there is no
 * public web API and no token. Pretending otherwise would mean shipping a
 * provider that cannot work, so the adapter is a *local folder source* that
 * reads the same tree Finder shows, and says so in the UI.
 */
const ICLOUD = Object.freeze({
  id: PROVIDERS.ICLOUD,
  label: 'iCloud Drive',
  authKind: AUTH_KINDS.LOCAL,
  /** Candidate roots, in the order Finder itself resolves them. */
  roots: [
    'Library/Mobile Documents/com~apple~CloudDocs'
  ],
  /** Placeholder suffix macOS uses before a file is downloaded locally. */
  placeholderSuffix: '.icloud',
  /** Temp/conflict artefacts that are never documents. */
  ignoreNames: ['.DS_Store', 'Icon\r'],
  ignorePrefixes: ['.Trash', '.tmp', 'Icon'],
  capabilities: [
    CAPABILITIES.LIST,
    CAPABILITIES.DOWNLOAD,
    CAPABILITIES.FOLDERS,
    CAPABILITIES.CONTENT_HASH,
    CAPABILITIES.UPLOAD
  ]
});

/** Public URL used by the renderer to identify a source without provider logic. */
function sourceLabel(provider) {
  switch (provider) {
    case PROVIDERS.GOOGLE_DRIVE: return 'Google Drive';
    case PROVIDERS.DROPBOX: return 'Dropbox';
    case PROVIDERS.ONEDRIVE: return 'OneDrive';
    case PROVIDERS.ICLOUD: return 'iCloud Drive';
    default: return provider || 'Cloud';
  }
}

/** True when `provider` is one Flipbook knows how to authenticate. */
function isKnownProvider(provider) {
  return PROVIDER_LIST.includes(provider);
}

/** Lowercase extension without the dot, or '' when there is none. */
function extensionOf(name) {
  const base = String(name || '');
  const dot = base.lastIndexOf('.');
  if (dot <= 0 || dot === base.length - 1) return '';
  return base.slice(dot + 1).toLowerCase();
}

/** True when a provider file is a document Flipbook can open. */
function isDocument({ name, mimeType } = {}) {
  if (mimeType && DOCUMENT_MIME_TYPES.includes(mimeType)) return true;
  return DOCUMENT_EXTENSIONS.includes(extensionOf(name));
}

/** Format for the books table from a filename / MIME type. */
function formatOf({ name, mimeType } = {}) {
  if (mimeType === 'application/epub+zip') return 'epub';
  const ext = extensionOf(name);
  return ext === 'epub' ? 'epub' : 'pdf';
}

module.exports = {
  PROVIDERS,
  PROVIDER_LIST,
  AUTH_KINDS,
  CAPABILITIES,
  DOCUMENT_EXTENSIONS,
  DOCUMENT_MIME_TYPES,
  FOLDER_MIME,
  SYNC_PHASE,
  SYNC_STATUS,
  STOP_REASONS,
  ACCOUNT_STATUS,
  AVAILABILITY,
  CONFLICT_KINDS,
  CONFLICT_RESOLUTIONS,
  DUPLICATE_REASONS,
  ERROR_CODES,
  HTTP_ERROR_CODES,
  RETRY,
  SYNC_LIMITS,
  DOWNLOAD_LIMITS,
  OAUTH_CLIENTS,
  ICLOUD,
  sourceLabel,
  isKnownProvider,
  extensionOf,
  isDocument,
  formatOf
};
