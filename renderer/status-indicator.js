/* ============================================================================
   StatusIndicator: Universal visual status indicator for files.

   Identifies files requiring an internet connection with a small green
   circular indicator immediately at the end of their filename.

   Distinguishes the six canonical availability states:
     - 'local': Ordinary local file on this Mac (managed or linked)
     - 'online-only': Remote cloud file requiring an internet connection to stream/open
     - 'downloading': Active in-flight download of an offline copy
     - 'available-offline': Remote cloud file with a validated offline copy on disk
     - 'missing': File missing from disk or dead cloud link
     - 'failed-download': Download attempted and failed
   ========================================================================== */
(() => {
  const STATUS = Object.freeze({
    LOCAL: 'local',
    ONLINE_ONLY: 'online-only',
    DOWNLOADING: 'downloading',
    AVAILABLE_OFFLINE: 'available-offline',
    MISSING: 'missing',
    FAILED_DOWNLOAD: 'failed-download'
  });

  const TOOLTIP_TEXT = 'Online only — Internet connection required';

  /**
   * Determine the actual availability status of a book or folder file item.
   * Driven by actual file availability and the shared file-state model, not assumptions.
   *
   * @param {object} fileOrBook
   * @returns {'local'|'online-only'|'downloading'|'available-offline'|'missing'|'failed-download'}
   */
  function resolveStatus(fileOrBook) {
    if (!fileOrBook) return STATUS.MISSING;

    // 1. Folder view item
    if (fileOrBook.type === 'file') {
      const isCloudItem = !!(
        fileOrBook.provider ||
        fileOrBook.url ||
        (fileOrBook.path === null && fileOrBook.remoteId) ||
        (typeof window !== 'undefined' && window.Store?.state?.folderListing?.provider)
      );

      // Check if this item is already tracked in the library to get authoritative offline/downloading state
      if (typeof window !== 'undefined' && window.Store && Array.isArray(window.Store.state.books)) {
        const match = window.Store.state.books.find((b) =>
          (fileOrBook.remoteId && (b.remote_id === fileOrBook.remoteId || (b.path && b.path.includes(fileOrBook.remoteId)))) ||
          (fileOrBook.url && (b.remote_url === fileOrBook.url || b.path === fileOrBook.url)) ||
          (fileOrBook.path && b.path === fileOrBook.path)
        );
        if (match) {
          return resolveStatus(match);
        }
      }

      if (isCloudItem) {
        return STATUS.ONLINE_ONLY;
      }

      return STATUS.LOCAL;
    }

    // 2. Library book entry
    const book = fileOrBook;

    // Check known state from Store (Agent 1 projection)
    const fileState = (typeof window !== 'undefined' && window.Store?.fileStateOf)
      ? window.Store.fileStateOf(book)
      : null;

    const offlineModule = (typeof window !== 'undefined') ? window.Offline : null;
    const offlineModState = (offlineModule && typeof offlineModule.stateOf === 'function')
      ? offlineModule.stateOf(book)
      : null;

    // Determine if file is remote / cloud
    const origin = book.origin || (book.source === 'remote' ? 'remote' : (book.source === 'local' ? 'local' : null));
    const isCloud = origin === 'remote' || !!book.remote_provider || !!book.remote_url || book.source === 'remote';

    // 1. Missing / unavailable check
    if (
      book.storage_status === 'missing' ||
      book.availability === 'missing' ||
      (fileState && fileState.state === 'unavailable') ||
      (book.storage && book.storage.availability === 'missing')
    ) {
      return STATUS.MISSING;
    }

    // 2. Local files (not cloud)
    if (!isCloud) {
      return STATUS.LOCAL;
    }

    // 3. Cloud file: Downloading state (Agent 3 in-flight)
    if (
      book.offline_state === 'downloading' ||
      offlineModState === 'downloading' ||
      (book.storage && book.storage.offlineState === 'downloading') ||
      (offlineModule && typeof offlineModule.percentOf === 'function' && offlineModule.percentOf(book.id) != null)
    ) {
      return STATUS.DOWNLOADING;
    }

    // 4. Cloud file: Available offline (completed verified download)
    if (
      book.offline_state === 'complete' ||
      (book.offline_copy_path && !book.offline_error && book.offline_state !== 'none') ||
      offlineModState === 'offline' ||
      (fileState && (fileState.state === 'offline' || fileState.hasOfflineCopy)) ||
      (book.storage && (book.storage.availability === 'offline' || book.storage.hasOfflineCopy)) ||
      book.availability === 'offline'
    ) {
      return STATUS.AVAILABLE_OFFLINE;
    }

    // 5. Cloud file: Failed download
    if (
      book.offline_error ||
      offlineModState === 'failed' ||
      book.offline_state === 'failed'
    ) {
      return STATUS.FAILED_DOWNLOAD;
    }

    // 6. Online-only cloud file: requires internet connection
    return STATUS.ONLINE_ONLY;
  }

  /**
   * Whether the file is online-only and requires an internet connection.
   *
   * @param {object} fileOrBook
   * @returns {boolean}
   */
  function isOnlineOnly(fileOrBook) {
    return resolveStatus(fileOrBook) === STATUS.ONLINE_ONLY;
  }

  /**
   * Create a small green circular status indicator element.
   * Returns null if the file is not online-only.
   *
   * @param {object} fileOrBook
   * @param {object} [options]
   * @returns {HTMLElement|null}
   */
  function createIndicator(fileOrBook, options = {}) {
    if (!isOnlineOnly(fileOrBook) && !options.force) {
      return null;
    }

    const dot = document.createElement('span');
    dot.className = 'file-status-dot file-status-dot--online';
    dot.setAttribute('role', 'status');
    dot.setAttribute('aria-label', TOOLTIP_TEXT);
    dot.title = TOOLTIP_TEXT;
    dot.dataset.status = STATUS.ONLINE_ONLY;

    if (options.className) {
      dot.classList.add(options.className);
    }

    return dot;
  }

  /**
   * Universal helper: attach filename text and green dot indicator
   * to any filename container element.
   *
   * @param {HTMLElement} container - The DOM element holding the title/filename
   * @param {object} fileOrBook - The book or folder file object
   * @param {string} [filenameText] - Optional explicit filename text
   * @param {object} [options] - Options like textClassName
   */
  function attachToFilename(container, fileOrBook, filenameText, options = {}) {
    if (!container) return;

    const text = filenameText ?? container.textContent ?? '';
    container.textContent = '';

    const textSpan = document.createElement('span');
    textSpan.className = options.textClassName || 'filename-text';
    textSpan.textContent = text;
    container.appendChild(textSpan);

    if (isOnlineOnly(fileOrBook)) {
      const dot = createIndicator(fileOrBook, options);
      if (dot) container.appendChild(dot);
    }
  }

  /**
   * Update the status indicator on an existing container in place.
   *
   * @param {HTMLElement} container
   * @param {object} fileOrBook
   */
  function updateContainer(container, fileOrBook) {
    if (!container) return;
    const existingDot = container.querySelector('.file-status-dot');
    const isOnline = isOnlineOnly(fileOrBook);

    if (isOnline) {
      if (!existingDot) {
        const dot = createIndicator(fileOrBook);
        if (dot) container.appendChild(dot);
      } else {
        existingDot.classList.remove('is-hidden');
      }
    } else if (existingDot) {
      existingDot.remove();
    }
  }

  const api = {
    STATUS,
    TOOLTIP_TEXT,
    resolveStatus,
    isOnlineOnly,
    createIndicator,
    attachToFilename,
    updateContainer
  };

  if (typeof window !== 'undefined') {
    window.StatusIndicator = api;
  }
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  }
})();
