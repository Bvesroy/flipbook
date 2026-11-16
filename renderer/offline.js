/* ============================================================================
   Offline availability: the "Make Available Offline" surface.

   One module owns every offline interaction so the state the user sees has one
   source: the main process. Downloads report byte progress over IPC; this file
   turns that into a bar in the context menu and the inspector, and reconciles
   the library row when a download starts, finishes, fails or is cancelled.

   The four states a cloud book can be in, and the label used for each:
     online only      -> "Make Available Offline"
     downloading      -> a progress bar, plus "Cancel Download"
     available offline-> "Available offline", plus "Remove Offline Copy"
     download failed  -> "Download failed", plus "Try Again"
   ========================================================================== */
(() => {
  const { toast, formatBytes } = window.FB;

  // bookId -> { received, total, phase }. Live only; the persisted state is
  // always read back from the main process.
  const progress = new Map();

  const isRemote = (book) => book && ((book.origin || book.source) === 'remote');

  /** The availability of a book, from its persisted columns. */
  function stateOf(book) {
    if (!isRemote(book)) return 'local';
    const st = book.offline_state || 'none';
    if (st === 'complete') return 'offline';
    if (st === 'downloading') return 'downloading';
    if (book.offline_error) return 'failed';
    return 'online';
  }

  function labelFor(state) {
    switch (state) {
      case 'offline': return 'Available offline';
      case 'downloading': return 'Downloading';
      case 'failed': return 'Download failed';
      case 'online': return 'Online only';
      default: return '';
    }
  }

  /** Percentage 0..100, or null when the total is not yet known. */
  function percentOf(bookId, book) {
    const p = progress.get(bookId);
    if (p && p.total) return Math.max(0, Math.min(100, Math.round((p.received / p.total) * 100)));
    return null;
  }

  // ------------------------------ progress feed ------------------------------

  window.flipbook.onStorageProgress((payload) => {
    if (!payload || payload.bookId == null) return;
    const id = payload.bookId;
    if (payload.phase === 'commit' || payload.phase === 'cancelled') {
      progress.delete(id);
    } else {
      progress.set(id, payload);
    }
    paintProgress(id);
  });

  window.flipbook.onStorageChanged((payload) => {
    if (!payload || payload.bookId == null) return;
    const id = payload.bookId;
    if (payload.storage && payload.storage.offlineState !== 'downloading') progress.delete(id);

    // Patch the in-memory row in place so the grid, the inspector and the menu
    // all agree without a full reload.
    const allKnown = [
      ...(window.Store.state.books || []),
      ...((window.Store.state.home && window.Store.state.home.inProgress) || []),
      ...((window.Store.state.home && window.Store.state.home.recent) || []),
      ...((window.Store.state.home && window.Store.state.home.added) || []),
      ...((window.Store.state.home && window.Store.state.home.favorites) || [])
    ];
    for (const b of allKnown) {
      if (b && b.id === id && payload.storage) {
        applyStorageToBook(b, payload.storage);
      }
    }
    if (payload.storage && window.Store.setFileStates) {
      const isOff = payload.storage.availability === 'offline';
      window.Store.setFileStates({
        [id]: {
          state: isOff ? 'offline' : 'remote',
          cloud: true,
          canRead: true,
          canEdit: false,
          canRemove: false,
          canDelete: false,
          canRemoveOffline: isOff,
          canDownload: !isOff
        }
      });
    }
    window.Library?.render?.();
    const selected = window.Store.selectedBook();
    if (selected && selected.id === id) window.Inspector?.render?.(selected);
  });

  function applyStorageToBook(book, storage) {
    if (!storage) return;
    book.offline_state = storage.offlineState;
    if (storage.hasOfflineCopy) {
      book.offline_copy_path = storage.path || book.offline_copy_path;
    } else {
      book.offline_copy_path = null;
    }
    if (storage.offlineState !== 'complete') {
      book.offline_error = null;
      book.offline_copy_bytes = null;
    }
  }

  /** Repaint just the progress bar for one book, wherever it is on screen. */
  function paintProgress(id) {
    document.querySelectorAll(`.offlinebar[data-book-id="${id}"]`).forEach((el) => {
      const pct = percentOf(id);
      const fill = el.querySelector('.offlinebar__fill');
      const text = el.querySelector('.offlinebar__label');
      if (fill && pct != null) fill.style.transform = `scaleX(${pct / 100})`;
      if (text) {
        const p = progress.get(id);
        text.textContent = p && p.total
          ? `${pct}% · ${formatBytes(p.received)} of ${formatBytes(p.total)}`
          : 'Starting…';
      }
    });
  }

  // -------------------------------- actions ---------------------------------

  /** Download a cloud book to the offline directory. */
  async function makeAvailable(book) {
    const target = book || window.Store.selectedBook();
    if (!target) return;
    if (!isRemote(target)) {
      toast('That book is already stored on this Mac');
      return;
    }
    const state = stateOf(target);
    if (state === 'offline') {
      toast('Already available offline');
      return;
    }
    if (state === 'downloading') {
      toast('That download is already running');
      return;
    }

    // Optimistic: show the bar immediately rather than after the first byte.
    progress.set(target.id, { bookId: target.id, received: 0, total: null, phase: 'download' });
    target.offline_state = 'downloading';
    target.offline_error = null;
    window.Library.render();
    window.Inspector.render(window.Store.selectedBook());

    try {
      const row = await window.flipbook.offline.download(target.id);
      progress.delete(target.id);
      if (row) Object.assign(target, row);
      await window.Library?.refresh?.();
      window.Library.render();
      window.Inspector.render(window.Store.selectedBook());

      if (row && row.offline_state === 'complete') {
        toast(`“${row.title || target.title}” is available offline`);
      } else if (row && row.offline_error) {
        toast('Download failed: ' + row.offline_error, { kind: 'error' });
      }
    } catch (err) {
      progress.delete(target.id);
      target.offline_state = 'none';
      window.Library.render();
      toast('Download failed: ' + err.message, { kind: 'error' });
    }
  }

  /** Cancel a running download. The partial file is discarded. */
  async function cancel(book) {
    const target = book || window.Store.selectedBook();
    if (!target) return;
    try {
      const cancelled = await window.flipbook.offline.cancel(target.id);
      progress.delete(target.id);
      if (cancelled) toast('Download cancelled');
      // Re-read the row: the main process owns the terminal state.
      const status = await window.flipbook.offline.status(target.id);
      target.offline_state = status.state;
      target.offline_error = status.error;
      window.Library.render();
      window.Inspector.render(window.Store.selectedBook());
    } catch (err) {
      toast('Could not cancel that download: ' + err.message, { kind: 'error' });
    }
  }

  /** Delete the local copy. The cloud original and the entry both stay. */
  async function removeCopy(book) {
    const target = book || window.Store.selectedBook();
    if (!target) return;
    const ok = await window.FB.confirm(
      'Remove the offline copy?',
      `“${target.title}” stays in your library and on its cloud share. Only the copy on this Mac is deleted.`,
      { confirm: 'Remove Copy', danger: true }
    );
    if (!ok) return;
    try {
      const res = await window.flipbook.offline.remove(target.id);
      progress.delete(target.id);
      target.offline_state = 'none';
      target.offline_error = null;
      target.offline_copy_bytes = null;
      await window.Library?.refresh?.();
      window.Library.render();
      window.Inspector.render(window.Store.selectedBook());
      toast(res && res.freed ? `Offline copy removed · ${formatBytes(res.freed)} freed` : 'Offline copy removed');
    } catch (err) {
      toast('Could not remove the offline copy: ' + err.message, { kind: 'error' });
    }
  }

  /** Retry a failed download. Same path as the first attempt. */
  function retry(book) {
    return makeAvailable(book || window.Store.selectedBook());
  }

  // ------------------------------ presentation ------------------------------

  /**
   * Menu entries for a book's context menu, or an empty list when the book is
   * not a cloud book. Kept here so the wording, the state and the action stay
   * together.
   */
  function menuItemsFor(book) {
    if (!isRemote(book)) return [];
    const state = stateOf(book);
    if (state === 'downloading') {
      return [
        { label: 'Cancel Download', icon: 'xmark', run: () => cancel(book) },
        { label: 'Downloading…', disabled: true, submenuNote: progressNote(book.id) }
      ];
    }
    if (state === 'offline') {
      return [
        { label: 'Available offline', icon: 'check', disabled: true },
        { label: 'Remove Offline Copy', icon: 'trash', danger: false, run: () => removeCopy(book) }
      ];
    }
    if (state === 'failed') {
      return [
        { label: 'Download failed', disabled: true, note: book.offline_error || null },
        { label: 'Try Again', icon: 'cloud', run: () => retry(book) }
      ];
    }
    return [{ label: 'Make Available Offline', icon: 'cloud', run: () => makeAvailable(book) }];
  }

  function progressNote(bookId) {
    const pct = percentOf(bookId);
    if (pct == null) return 'Starting…';
    return `${pct}%`;
  }

  /** A small progress bar element, reused by the inspector. */
  function progressBar(bookId) {
    const wrap = document.createElement('div');
    wrap.className = 'offlinebar';
    wrap.dataset.bookId = String(bookId);

    const track = document.createElement('div');
    track.className = 'offlinebar__track';
    const fill = document.createElement('div');
    fill.className = 'offlinebar__fill';
    const pct = percentOf(bookId);
    fill.style.transform = `scaleX(${(pct || 0) / 100})`;
    track.appendChild(fill);

    const label = document.createElement('div');
    label.className = 'offlinebar__label';
    const p = progress.get(bookId);
    label.textContent = p && p.total
      ? `${pct}% · ${formatBytes(p.received)} of ${formatBytes(p.total)}`
      : 'Starting…';

    wrap.appendChild(track);
    wrap.appendChild(label);
    return wrap;
  }

  window.Offline = {
    isRemote,
    stateOf,
    labelFor,
    percentOf,
    menuItemsFor,
    progressBar,
    makeAvailable,
    cancel,
    removeCopy,
    retry
  };
})();
