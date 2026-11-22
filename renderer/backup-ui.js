/* ============================================================================
   Backup & Restore UI controller.
   Manages export options, archive inspection, restoration, and progress.
   ========================================================================== */
(() => {
  const { $, formatBytes, toast } = window.FB;

  const scrim = $('backupScrim');
  const tabs = $('backupTabs');
  const exportPane = $('backupExportPane');
  const restorePane = $('backupRestorePane');
  const summaryCard = $('backupSummaryCard');
  const optionsList = $('backupOptionsList');
  const footerInfo = $('backupFooterInfo');

  const exportProgress = $('backupExportProgress');
  const exportProgressFill = $('backupExportProgressFill');
  const exportStatusText = $('backupExportStatusText');
  const exportPercentText = $('backupExportPercentText');
  const exportCancelBtn = $('backupExportCancelBtn');
  const startExportBtn = $('backupStartExportBtn');

  const chooseArchiveBtn = $('backupChooseArchiveBtn');
  const chosenPathText = $('backupChosenPathText');
  const inspectionCard = $('backupInspectionCard');
  const inspectionTitle = $('inspectionTitle');
  const inspectionVersionBadge = $('inspectionVersionBadge');
  const inspectionStats = $('inspectionStats');
  const inspectionWarnings = $('inspectionWarnings');

  const restoreOptions = $('backupRestoreOptions');
  const restorePreferencesCheckbox = $('restorePreferencesCheckbox');
  const restoreOfflineCheckbox = $('restoreOfflineCheckbox');
  const restoreProgress = $('backupRestoreProgress');
  const restoreProgressFill = $('backupRestoreProgressFill');
  const restoreStatusText = $('backupRestoreStatusText');
  const restorePercentText = $('backupRestorePercentText');
  const restoreCancelBtn = $('backupRestoreCancelBtn');
  const restoreFooter = $('backupRestoreFooter');
  const startRestoreBtn = $('backupStartRestoreBtn');

  let activeTab = 'export'; // 'export' | 'restore'
  let selectedArchivePath = null;
  let archiveInspection = null;
  let isBackingUp = false;
  let isRestoring = false;

  const EXPORT_OPTIONS = [
    { id: 'opt-all', key: 'includeAll', label: 'Entire Library (All Data)', desc: 'Complete backup of all books, organization, and settings', master: true },
    { id: 'opt-local-files', key: 'includeLocalFiles', label: 'Local PDF & Book Files', desc: 'Actual PDF and EPUB files stored on this Mac' },
    { id: 'opt-cloud-links', key: 'includeCloudLinks', label: 'Cloud Document Links', desc: 'Google Drive, OneDrive, and web streaming links' },
    { id: 'opt-cloud-folders', key: 'includeCloudFolders', label: 'Cloud Folder Links', desc: 'Cloud folder references and provider IDs' },
    { id: 'opt-offline-copies', key: 'includeOfflineCopies', label: 'Offline Downloaded Copies', desc: 'Locally cached copies of cloud documents' },
    { id: 'opt-categories', key: 'includeCategories', label: 'Categories & Subcategories', desc: 'Nested folder hierarchy and collection structure' },
    { id: 'opt-folder-links', key: 'includeFolderLinks', label: 'Local Folder Links', desc: 'References to directories browsed on this Mac' },
    { id: 'opt-tags', key: 'includeTags', label: 'Tags & Associations', desc: 'All user tags and book-tag associations' },
    { id: 'opt-bookmarks', key: 'includeBookmarks', label: 'Bookmarks & Page Positions', desc: 'Saved page markers, labels, and chapters' },
    { id: 'opt-progress', key: 'includeReadingProgress', label: 'Reading Progress & Status', desc: 'Current page, completion status, and read marks' },
    { id: 'opt-history', key: 'includeReadingHistory', label: 'Reading Logs & History', desc: 'Recently opened timestamps and session history' },
    { id: 'opt-preferences', key: 'includePreferences', label: 'Application Preferences', desc: 'Theme, paper colour, zoom, sound, and sensitivities' },
    { id: 'opt-metadata', key: 'includeMetadata', label: 'Document Metadata', desc: 'Authors, publishers, publication dates, and genres' },
    { id: 'opt-covers', key: 'includeCovers', label: 'Thumbnails & Covers', desc: 'Custom rendered first-page covers and artwork' },
    { id: 'opt-notes', key: 'includeNotes', label: 'Notes & Sidecar Data', desc: 'Personal notes and page comments' },
    { id: 'opt-annotations', key: 'includeAnnotations', label: 'Page Annotations', desc: 'Highlights, drawings, and visual annotations' },
    { id: 'opt-papers', key: 'includePapers', label: 'Paper Textures', desc: 'Imported and downloaded paper textures, their licences and credit lines' }
  ];

  function renderOptionsList() {
    optionsList.replaceChildren();

    for (const item of EXPORT_OPTIONS) {
      const label = document.createElement('label');
      label.className = 'backup-opt' + (item.master ? ' backup-opt--master' : '');

      const input = document.createElement('input');
      input.type = 'checkbox';
      input.id = item.id;
      input.dataset.key = item.key;
      input.checked = true; // Selected by default for a complete backup

      const textWrap = document.createElement('div');
      const titleSpan = document.createElement('span');
      titleSpan.className = 'backup-opt__title';
      titleSpan.textContent = item.label;

      const descSpan = document.createElement('span');
      descSpan.className = 'backup-opt__desc';
      descSpan.textContent = item.desc;

      textWrap.appendChild(titleSpan);
      textWrap.appendChild(descSpan);

      label.appendChild(input);
      label.appendChild(textWrap);

      if (item.master) {
        input.addEventListener('change', () => {
          const checked = input.checked;
          optionsList.querySelectorAll('input[type="checkbox"]').forEach((cb) => {
            cb.checked = checked;
          });
        });
      } else {
        input.addEventListener('change', () => {
          const allOthersChecked = Array.from(optionsList.querySelectorAll('input[type="checkbox"]:not(#opt-all)'))
            .every((cb) => cb.checked);
          const master = $('opt-all');
          if (master) master.checked = allOthersChecked;
        });
      }

      optionsList.appendChild(label);
    }
  }

  async function updateLibrarySummary() {
    try {
      const summary = await window.flipbook.backup.getSummary();
      summaryCard.replaceChildren();

      const items = [
        { val: summary.totalBooks, lbl: 'Books' },
        { val: summary.categoriesCount, lbl: 'Categories' },
        { val: summary.bookmarksCount, lbl: 'Bookmarks' },
        { val: formatBytes(summary.estimatedBackupBytes || summary.totalBytes), lbl: 'Est. Size' }
      ];

      for (const item of items) {
        const d = document.createElement('div');
        d.className = 'backup-summary-item';
        const v = document.createElement('div');
        v.className = 'backup-summary-val';
        v.textContent = String(item.val);
        const l = document.createElement('div');
        l.className = 'backup-summary-lbl';
        l.textContent = item.lbl;
        d.appendChild(v);
        d.appendChild(l);
        summaryCard.appendChild(d);
      }

      footerInfo.textContent = `${summary.totalBooks} books · ${summary.categoriesCount} categories · Ready to back up`;
    } catch (err) {
      footerInfo.textContent = 'Ready to back up';
    }
  }

  function gatherPreferences() {
    const prefs = {};
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i);
      if (key && key.startsWith('flipbook.')) {
        prefs[key] = localStorage.getItem(key);
      }
    }
    return prefs;
  }

  function applyRestoredPreferences(prefs) {
    if (!prefs || typeof prefs !== 'object') return;
    for (const [key, val] of Object.entries(prefs)) {
      if (key.startsWith('flipbook.')) {
        localStorage.setItem(key, String(val));
      }
    }
    if (prefs['flipbook.layout'] && window.Store && window.Store.setLayout) {
      window.Store.setLayout(prefs['flipbook.layout']);
    }
    if (prefs['flipbook.sort'] && window.Store && window.Store.setSort) {
      window.Store.setSort(prefs['flipbook.sort']);
    }
    if (prefs['flipbook.filter'] && window.Store && window.Store.setFilter) {
      window.Store.setFilter(prefs['flipbook.filter']);
    }
    if (prefs['flipbook.paper'] && window.Reader && window.Reader.setPaper) {
      window.Reader.setPaper(prefs['flipbook.paper']);
    }
    if (prefs['flipbook.readingZoom'] && window.Reader && window.Reader.setZoom) {
      window.Reader.setZoom(Number(prefs['flipbook.readingZoom']));
    }
    if (prefs['flipbook.pageSound'] && window.Reader && window.Reader.setSound) {
      window.Reader.setSound(prefs['flipbook.pageSound'] === 'true');
    }
  }

  async function startExport() {
    if (isBackingUp) return;

    const options = { preferences: gatherPreferences() };
    optionsList.querySelectorAll('input[type="checkbox"]').forEach((cb) => {
      const key = cb.dataset.key;
      if (key) options[key] = cb.checked;
    });

    isBackingUp = true;
    exportProgress.hidden = false;
    exportProgressFill.style.width = '5%';
    exportStatusText.textContent = 'Preparing backup…';
    exportPercentText.textContent = '5%';
    startExportBtn.disabled = true;

    try {
      const res = await window.flipbook.backup.create(options);
      if (res.canceled) {
        exportProgress.hidden = true;
        startExportBtn.disabled = false;
        isBackingUp = false;
        return;
      }
      if (res.ok) {
        toast('Backup created successfully!', { kind: 'success' });
        exportStatusText.textContent = 'Backup completed!';
        exportPercentText.textContent = '100%';
        exportProgressFill.style.width = '100%';
        setTimeout(() => {
          close();
        }, 800);
      } else {
        toast(`Backup failed: ${res.error || 'Unknown error'}`, { kind: 'error' });
      }
    } catch (err) {
      toast(`Backup failed: ${err.message}`, { kind: 'error' });
    } finally {
      isBackingUp = false;
      startExportBtn.disabled = false;
    }
  }

  async function chooseArchive() {
    try {
      const res = await window.flipbook.backup.selectArchive();
      if (res.canceled) return;

      if (res.error) {
        toast(`Invalid archive: ${res.error}`, { kind: 'error' });
        selectedArchivePath = null;
        archiveInspection = null;
        inspectionCard.hidden = true;
        restoreOptions.hidden = true;
        restoreFooter.hidden = true;
        chosenPathText.textContent = 'Invalid archive selected';
        return;
      }

      selectedArchivePath = res.archivePath;
      archiveInspection = res.inspection;
      chosenPathText.textContent = selectedArchivePath;

      renderInspection(archiveInspection);
      inspectionCard.hidden = false;
      restoreOptions.hidden = false;
      restoreFooter.hidden = false;
    } catch (err) {
      toast(`Could not inspect archive: ${err.message}`, { kind: 'error' });
    }
  }

  function renderInspection(insp) {
    if (!insp) return;
    inspectionTitle.textContent = `Backup Archive (${insp.counts.books || 0} books)`;
    inspectionVersionBadge.textContent = `Format v${insp.version || '1.0.0'}`;

    inspectionStats.replaceChildren();
    const statsList = [
      `Local files: ${insp.counts.localFiles || 0}`,
      `Cloud links: ${insp.counts.cloudLinks || 0}`,
      `Offline copies: ${insp.counts.offlineCopies || 0}`,
      `Categories: ${insp.counts.categories || 0}`,
      `Tags: ${insp.counts.tags || 0}`,
      `Bookmarks: ${insp.counts.bookmarks || 0}`,
      `Reading history: ${insp.counts.readingHistory || 0}`,
      `Created: ${insp.createdAt ? new Date(insp.createdAt).toLocaleDateString() : 'Unknown'}`,
      `Platform: ${insp.platform || 'macOS'}`
    ];

    for (const stat of statsList) {
      const d = document.createElement('div');
      d.textContent = stat;
      inspectionStats.appendChild(d);
    }

    if (insp.warnings && insp.warnings.length > 0) {
      inspectionWarnings.hidden = false;
      inspectionWarnings.replaceChildren();
      const wt = document.createElement('strong');
      wt.textContent = 'Note: ';
      inspectionWarnings.appendChild(wt);
      inspectionWarnings.appendChild(document.createTextNode(`${insp.warnings.length} file(s) were missing at backup time.`));
    } else {
      inspectionWarnings.hidden = true;
    }
  }

  async function startRestore() {
    if (!selectedArchivePath || isRestoring) return;

    const strategyEl = document.querySelector('input[name="restoreConflictStrategy"]:checked');
    const conflictStrategy = strategyEl ? strategyEl.value : 'replace';
    const restorePreferences = restorePreferencesCheckbox.checked;
    const restoreOfflineCopies = restoreOfflineCheckbox.checked;

    isRestoring = true;
    restoreProgress.hidden = false;
    restoreProgressFill.style.width = '5%';
    restoreStatusText.textContent = 'Verifying archive integrity…';
    restorePercentText.textContent = '5%';
    startRestoreBtn.disabled = true;
    chooseArchiveBtn.disabled = true;

    try {
      const res = await window.flipbook.backup.restore(selectedArchivePath, {
        conflictStrategy,
        restorePreferences,
        restoreOfflineCopies
      });

      if (res.ok) {
        if (res.preferences && restorePreferences) {
          applyRestoredPreferences(res.preferences);
        }
        toast('Library restored successfully!', { kind: 'success' });
        restoreStatusText.textContent = 'Restoration complete!';
        restorePercentText.textContent = '100%';
        restoreProgressFill.style.width = '100%';

        // Refresh library views immediately
        if (window.Library && window.Library.refresh) {
          await window.Library.refresh();
        }

        setTimeout(() => {
          close();
        }, 900);
      } else {
        toast(`Restore failed: ${res.error || 'Unknown error'}`, { kind: 'error' });
      }
    } catch (err) {
      toast(`Restore failed: ${err.message}`, { kind: 'error' });
    } finally {
      isRestoring = false;
      startRestoreBtn.disabled = false;
      chooseArchiveBtn.disabled = false;
    }
  }

  function setTab(tab) {
    activeTab = tab;
    tabs.querySelectorAll('.sheet__tab').forEach((t) => t.classList.toggle('is-active', t.dataset.btab === tab));
    if (tab === 'export') {
      exportPane.hidden = false;
      restorePane.hidden = true;
      updateLibrarySummary();
    } else {
      exportPane.hidden = true;
      restorePane.hidden = false;
    }
  }

  function open(tab = 'export') {
    scrim.hidden = false;
    renderOptionsList();
    setTab(tab);
    if (tab === 'export') {
      updateLibrarySummary();
    }
  }

  function close() {
    if (isBackingUp || isRestoring) {
      window.flipbook.backup.cancel();
    }
    scrim.hidden = true;
    isBackingUp = false;
    isRestoring = false;
    exportProgress.hidden = true;
    restoreProgress.hidden = true;
    startExportBtn.disabled = false;
    startRestoreBtn.disabled = false;
  }

  // Setup event listeners
  tabs.querySelectorAll('.sheet__tab').forEach((t) => {
    t.addEventListener('click', () => setTab(t.dataset.btab));
  });

  $('backupClose').addEventListener('click', close);
  scrim.addEventListener('mousedown', (e) => {
    if (e.target === scrim) close();
  });

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && !scrim.hidden) {
      e.stopPropagation();
      close();
    }
  });

  $('backupSelectAllBtn').addEventListener('click', () => {
    optionsList.querySelectorAll('input[type="checkbox"]').forEach((cb) => {
      cb.checked = true;
    });
  });

  $('backupDeselectAllBtn').addEventListener('click', () => {
    optionsList.querySelectorAll('input[type="checkbox"]').forEach((cb) => {
      cb.checked = false;
    });
  });

  startExportBtn.addEventListener('click', startExport);
  exportCancelBtn.addEventListener('click', () => {
    window.flipbook.backup.cancel();
    toast('Backup cancelled', { kind: 'info' });
    exportProgress.hidden = true;
    startExportBtn.disabled = false;
    isBackingUp = false;
  });

  chooseArchiveBtn.addEventListener('click', chooseArchive);
  startRestoreBtn.addEventListener('click', startRestore);
  restoreCancelBtn.addEventListener('click', () => {
    window.flipbook.backup.cancel();
    toast('Restoration cancelled', { kind: 'info' });
    restoreProgress.hidden = true;
    startRestoreBtn.disabled = false;
    chooseArchiveBtn.disabled = false;
    isRestoring = false;
  });

  // Progress bridges from IPC
  window.flipbook.backup.onProgress((payload) => {
    if (payload && payload.percent != null) {
      exportProgressFill.style.width = `${payload.percent}%`;
      exportPercentText.textContent = `${payload.percent}%`;
    }
    if (payload && payload.currentItem) {
      exportStatusText.textContent = payload.currentItem;
    }
  });

  window.flipbook.backup.onRestoreProgress((payload) => {
    if (payload && payload.percent != null) {
      restoreProgressFill.style.width = `${payload.percent}%`;
      restorePercentText.textContent = `${payload.percent}%`;
    }
    if (payload && payload.currentItem) {
      restoreStatusText.textContent = payload.currentItem;
    }
  });

  window.BackupUI = {
    open,
    close,
    openExport: () => open('export'),
    openRestore: () => open('restore')
  };
})();
