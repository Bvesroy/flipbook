/* ============================================================================
   Backup & Restore UI controller — v2 (Managed Backups + Migration Edition)
   Manages export options, managed-backup list, archive inspection,
   conflict-mode restore, and progress for cross-device migration.
   ========================================================================== */
(() => {
  const { $, formatBytes, toast } = window.FB;

  /* ── Safe dynamic accessor for backup API (tolerates old preload mocks) ── */
  function rawBackupApi() {
    return (window.flipbook && window.flipbook.backup) ||
      (window.api && window.api.backup) ||
      {};
  }

  function callBackup(method, ...args) {
    const b = rawBackupApi();
    if (typeof b[method] !== 'function') {
      return Promise.resolve({ ok: false, unsupported: true, error: `${method} is not available in this version` });
    }
    return Promise.resolve(b[method](...args));
  }

  function hasBackupMethod(method) {
    const b = rawBackupApi();
    return typeof b[method] === 'function';
  }

  /* ── Panel mounting anchors (preserved from original) ── */
  const scrim                  = $('backupScrim');
  const tabs                   = $('backupTabs');
  const exportPane             = $('backupExportPane');
  const restorePane            = $('backupRestorePane');
  const summaryCard            = $('backupSummaryCard');
  const optionsList            = $('backupOptionsList');
  const footerInfo             = $('backupFooterInfo');

  const exportProgress         = $('backupExportProgress');
  const exportProgressFill     = $('backupExportProgressFill');
  const exportStatusText       = $('backupExportStatusText');
  const exportPercentText      = $('backupExportPercentText');
  const exportCancelBtn        = $('backupExportCancelBtn');
  const startExportBtn         = $('backupStartExportBtn');

  const chooseArchiveBtn       = $('backupChooseArchiveBtn');
  const chosenPathText         = $('backupChosenPathText');
  const inspectionCard         = $('backupInspectionCard');
  const inspectionTitle        = $('inspectionTitle');
  const inspectionVersionBadge = $('inspectionVersionBadge');
  const inspectionStats        = $('inspectionStats');
  const inspectionWarnings     = $('inspectionWarnings');

  const restoreOptions         = $('backupRestoreOptions');
  const restorePreferencesCheckbox = $('restorePreferencesCheckbox');
  const restoreOfflineCheckbox     = $('restoreOfflineCheckbox');
  const restoreProgress        = $('backupRestoreProgress');
  const restoreProgressFill    = $('backupRestoreProgressFill');
  const restoreStatusText      = $('backupRestoreStatusText');
  const restorePercentText     = $('backupRestorePercentText');
  const restoreCancelBtn       = $('backupRestoreCancelBtn');
  const restoreFooter          = $('backupRestoreFooter');
  const startRestoreBtn        = $('backupStartRestoreBtn');

  /* ── State ── */
  let activeTab           = 'export';
  let selectedArchivePath = null;
  let archiveInspection   = null;
  let isBackingUp         = false;
  let isRestoring         = false;

  /* ── Managed-backups list container (injected into exportPane) ── */
  let managedListEl = null;

  /* ─────────────────────────────────────────────────────────────────────────
     EXPORT OPTIONS
  ───────────────────────────────────────────────────────────────────────── */
  const EXPORT_OPTIONS = [
    { id: 'opt-all',            key: 'includeAll',             label: 'Entire Library (All Data)',      desc: 'Complete backup of all books, organisation, and settings', master: true },
    { id: 'opt-local-files',    key: 'includeLocalFiles',      label: 'Full PDFs & Book Files',         desc: 'Actual PDF and EPUB files stored on this Mac' },
    { id: 'opt-cloud-links',    key: 'includeCloudLinks',      label: 'Source Links & Citations',       desc: 'Google Drive, OneDrive, and web streaming links with metadata' },
    { id: 'opt-cloud-folders',  key: 'includeCloudFolders',    label: 'Cloud Folder References',        desc: 'Cloud folder links and provider IDs' },
    { id: 'opt-offline-copies', key: 'includeOfflineCopies',   label: 'Offline Downloaded Copies',      desc: 'Locally cached copies of cloud documents' },
    { id: 'opt-categories',     key: 'includeCategories',      label: 'Collections & Organisation',     desc: 'Nested collection hierarchy and reading lists' },
    { id: 'opt-folder-links',   key: 'includeFolderLinks',     label: 'Local Folder Links',             desc: 'References to directories browsed on this Mac' },
    { id: 'opt-tags',           key: 'includeTags',            label: 'Tags & Associations',            desc: 'All user tags and book–tag associations' },
    { id: 'opt-bookmarks',      key: 'includeBookmarks',       label: 'Bookmarks & Page Positions',     desc: 'Saved page markers, labels, and chapters' },
    { id: 'opt-progress',       key: 'includeReadingProgress', label: 'Reading Statuses & Home Layout', desc: 'Shelf statuses, reading progress, and home layout' },
    { id: 'opt-history',        key: 'includeReadingHistory',  label: 'Reading Logs & History',         desc: 'Recently opened timestamps and session history' },
    { id: 'opt-workspace',      key: 'includeWorkspace',       label: 'Workspace Tabs & Notes',         desc: 'Research collections, document links, notes, and snapshots' },
    { id: 'opt-preferences',    key: 'includePreferences',     label: 'Settings & Preferences',         desc: 'Theme, paper colour, zoom, sound, and app preferences' },
    { id: 'opt-metadata',       key: 'includeMetadata',        label: 'Document Metadata',              desc: 'Authors, publishers, publication dates, and genres' },
    { id: 'opt-covers',         key: 'includeCovers',          label: 'Thumbnails & Covers',            desc: 'Custom rendered first-page covers and artwork' },
    { id: 'opt-notes',          key: 'includeNotes',           label: 'Notes & Sidecar Data',           desc: 'Personal notes and page comments' },
    { id: 'opt-annotations',    key: 'includeAnnotations',     label: 'Page Annotations',               desc: 'Highlights, drawings, and visual annotations' },
    { id: 'opt-papers',         key: 'includePapers',          label: 'Paper Textures',                 desc: 'Imported paper textures, licences, and credit lines' }
  ];

  const PORTABLE_INCLUDES = [
    'Full PDFs & book files',
    'Source links & citations',
    'Collections & reading lists',
    'Reading statuses & home layout',
    'Workspace tabs & notes',
    'Settings & preferences',
  ];

  function renderOptionsList() {
    optionsList.replaceChildren();

    for (const item of EXPORT_OPTIONS) {
      const label = document.createElement('label');
      label.className = 'backup-opt' + (item.master ? ' backup-opt--master' : '');

      const input = document.createElement('input');
      input.type        = 'checkbox';
      input.id          = item.id;
      input.dataset.key = item.key;
      input.checked     = true;

      const textWrap  = document.createElement('div');
      const titleSpan = document.createElement('span');
      titleSpan.className   = 'backup-opt__title';
      titleSpan.textContent = item.label;

      const descSpan = document.createElement('span');
      descSpan.className   = 'backup-opt__desc';
      descSpan.textContent = item.desc;

      textWrap.appendChild(titleSpan);
      textWrap.appendChild(descSpan);
      label.appendChild(input);
      label.appendChild(textWrap);

      if (item.master) {
        input.addEventListener('change', () => {
          optionsList.querySelectorAll('input[type="checkbox"]').forEach((cb) => {
            cb.checked = input.checked;
          });
        });
      } else {
        input.addEventListener('change', () => {
          const allOthersChecked = Array.from(
            optionsList.querySelectorAll('input[type="checkbox"]:not(#opt-all)')
          ).every((cb) => cb.checked);
          const master = $('opt-all');
          if (master) master.checked = allOthersChecked;
        });
      }

      optionsList.appendChild(label);
    }
  }

  /* ── Export Callout (portable archive info + quick-backup) ── */
  function ensureExportCallout() {
    if ($('backupPortableCallout')) return;

    if (startExportBtn) {
      startExportBtn.textContent = 'Export Portable Archive…';
    }

    const callout = document.createElement('div');
    callout.id        = 'backupPortableCallout';
    callout.className = 'backup-portable-callout';

    const hdr = document.createElement('div');
    hdr.className = 'backup-portable-callout__hdr';

    const title = document.createElement('span');
    title.className   = 'backup-portable-callout__title';
    title.textContent = 'Export for New Device / Email';

    const badge = document.createElement('span');
    badge.className   = 'backup-portable-callout__badge';
    badge.textContent = 'Cross-Device Migration';

    hdr.appendChild(title);
    hdr.appendChild(badge);

    const desc = document.createElement('p');
    desc.className   = 'backup-portable-callout__desc';
    desc.textContent = 'Creates a self-contained .flipbookbackup archive you can email, AirDrop, or upload to cloud storage to restore on another Mac.';

    const incList = document.createElement('ul');
    incList.className = 'backup-portable-callout__list';
    for (const item of PORTABLE_INCLUDES) {
      const li = document.createElement('li');
      li.textContent = item;
      incList.appendChild(li);
    }

    const btnRow = document.createElement('div');
    btnRow.className = 'backup-portable-callout__btns';

    const exportNowBtn = document.createElement('button');
    exportNowBtn.type      = 'button';
    exportNowBtn.className = 'btn btn--primary btn--sm';
    exportNowBtn.id        = 'backupPortableExportBtn';
    exportNowBtn.textContent = 'Export Portable Archive…';
    exportNowBtn.addEventListener('click', startExport);

    const quickBtn = document.createElement('button');
    quickBtn.type      = 'button';
    quickBtn.className = 'btn btn--quiet btn--sm';
    quickBtn.id        = 'backupQuickBtn';
    quickBtn.textContent = 'Quick Backup Now';
    quickBtn.hidden    = !hasBackupMethod('createQuick');
    quickBtn.addEventListener('click', startQuickBackup);

    btnRow.appendChild(quickBtn);
    btnRow.appendChild(exportNowBtn);

    callout.appendChild(hdr);
    callout.appendChild(desc);
    callout.appendChild(incList);
    callout.appendChild(btnRow);

    exportPane.insertBefore(callout, summaryCard);
  }

  /* ─────────────────────────────────────────────────────────────────────────
     LIBRARY SUMMARY
  ───────────────────────────────────────────────────────────────────────── */
  async function updateLibrarySummary() {
    try {
      const summary = await callBackup('getSummary');
      if (!summary || summary.unsupported) {
        footerInfo.textContent = 'Ready to back up';
        return;
      }
      summaryCard.replaceChildren();

      const collectionsVal = summary.collectionsCount ?? summary.categoriesCount ?? 0;
      const items = [
        { val: summary.totalBooks ?? 0,                                                 lbl: 'Books' },
        { val: collectionsVal,                                                          lbl: 'Collections' },
        { val: summary.bookmarksCount ?? 0,                                             lbl: 'Bookmarks' },
        { val: formatBytes(summary.estimatedBackupBytes || summary.totalBytes || 0),    lbl: 'Est. Size' }
      ];

      for (const item of items) {
        const d = document.createElement('div');
        d.className = 'backup-summary-item';
        const v = document.createElement('div');
        v.className   = 'backup-summary-val';
        v.textContent = String(item.val);
        const l = document.createElement('div');
        l.className   = 'backup-summary-lbl';
        l.textContent = item.lbl;
        d.appendChild(v);
        d.appendChild(l);
        summaryCard.appendChild(d);
      }

      footerInfo.textContent = `${summary.totalBooks ?? 0} books · ${collectionsVal} collections · Ready to back up`;
    } catch (_err) {
      footerInfo.textContent = 'Ready to back up';
    }
  }

  /* ─────────────────────────────────────────────────────────────────────────
     MANAGED BACKUPS LIST
  ───────────────────────────────────────────────────────────────────────── */
  function ensureManagedListSection() {
    if (managedListEl) return;

    const section = document.createElement('div');
    section.id        = 'backupManagedSection';
    section.className = 'backup-managed-section';

    const hdr = document.createElement('div');
    hdr.className = 'backup-section-header';

    const hdrLabel = document.createElement('span');
    hdrLabel.textContent = 'Saved Backups';

    const refreshBtn = document.createElement('button');
    refreshBtn.type      = 'button';
    refreshBtn.className = 'btn btn--quiet btn--xs';
    refreshBtn.id        = 'backupRefreshListBtn';
    refreshBtn.textContent = 'Refresh';
    refreshBtn.addEventListener('click', loadManagedBackups);

    hdr.appendChild(hdrLabel);
    hdr.appendChild(refreshBtn);

    managedListEl = document.createElement('div');
    managedListEl.id        = 'backupManagedList';
    managedListEl.className = 'backup-managed-list';

    section.appendChild(hdr);
    section.appendChild(managedListEl);

    const exportFooter = $('backupExportFooter');
    exportPane.insertBefore(section, exportFooter);
  }

  async function loadManagedBackups() {
    if (!managedListEl) return;
    const section = $('backupManagedSection');
    if (!hasBackupMethod('list')) {
      if (section) section.hidden = true;
      return;
    }
    if (section) section.hidden = false;

    managedListEl.replaceChildren();

    const spinner = document.createElement('div');
    spinner.className   = 'backup-managed-loading';
    spinner.textContent = 'Loading saved backups…';
    managedListEl.appendChild(spinner);

    let backups;
    try {
      const res = await callBackup('list');
      backups = Array.isArray(res) ? res : (res && Array.isArray(res.backups) ? res.backups : null);
    } catch (_err) {
      backups = null;
    }

    managedListEl.replaceChildren();

    if (!backups) {
      const msg = document.createElement('div');
      msg.className   = 'backup-managed-empty';
      msg.textContent = 'Could not load saved backups.';
      managedListEl.appendChild(msg);
      return;
    }

    if (backups.length === 0) {
      const msg = document.createElement('div');
      msg.className   = 'backup-managed-empty';
      msg.textContent = 'No saved backups yet. Use Quick Backup Now or Export Portable Archive above.';
      managedListEl.appendChild(msg);
      return;
    }

    for (const bk of backups) {
      managedListEl.appendChild(renderBackupRow(bk));
    }
  }

  function renderBackupRow(bk) {
    const row = document.createElement('div');
    row.className    = 'backup-managed-row';
    row.dataset.bkid = bk.id || bk.path || '';

    const main = document.createElement('div');
    main.className = 'backup-managed-row__main';

    const info = document.createElement('div');
    info.className = 'backup-managed-row__info';

    const name = document.createElement('div');
    name.className   = 'backup-managed-row__name';
    name.textContent = bk.name || bk.filename || 'Backup';

    const meta = document.createElement('div');
    meta.className   = 'backup-managed-row__meta';

    const datePart = bk.createdAt
      ? new Date(bk.createdAt).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })
      : 'Unknown date';

    const sizePart = bk.sizeBytes != null ? formatBytes(bk.sizeBytes) : (bk.size || '');

    const c = bk.counts || bk;
    const counts = [];
    if (c.books       != null || c.bookCount       != null) counts.push(`${c.books ?? c.bookCount} books`);
    if (c.localFiles  != null || c.pdfCount        != null) counts.push(`${c.localFiles ?? c.pdfCount} PDFs`);
    if (c.collections != null || c.collectionsCount != null) counts.push(`${c.collections ?? c.collectionsCount} collections`);

    meta.textContent = [datePart, sizePart, ...counts].filter(Boolean).join(' · ');

    info.appendChild(name);
    info.appendChild(meta);

    const actions = document.createElement('div');
    actions.className = 'backup-managed-row__actions';

    if (hasBackupMethod('verify')) {
      actions.appendChild(makeRowBtn('Verify', 'backup-managed-row__btn--verify', () => verifyBackup(bk, row)));
    }
    if (hasBackupMethod('reveal')) {
      actions.appendChild(makeRowBtn('Show in Finder', 'backup-managed-row__btn--reveal', () => revealBackup(bk)));
    }
    if (hasBackupMethod('restore')) {
      actions.appendChild(makeRowBtn('Restore', 'backup-managed-row__btn--restore', () => restoreFromManaged(bk)));
    }
    if (hasBackupMethod('delete')) {
      actions.appendChild(makeRowBtn('Delete', 'backup-managed-row__btn--delete', () => deleteBackup(bk, row)));
    }

    main.appendChild(info);
    main.appendChild(actions);
    row.appendChild(main);

    return row;
  }

  function makeRowBtn(label, extraClass, handler) {
    const btn = document.createElement('button');
    btn.type        = 'button';
    btn.className   = `backup-managed-row__btn ${extraClass}`;
    btn.textContent = label;
    btn.addEventListener('click', handler);
    return btn;
  }

  async function verifyBackup(bk, rowEl) {
    const id = bk.path || bk.id;
    if (!id) return;

    const statusEl = getOrCreateRowStatus(rowEl);
    statusEl.textContent = 'Verifying archive integrity…';
    statusEl.className   = 'backup-managed-row__status backup-managed-row__status--info';

    try {
      const res = await callBackup('verify', id);
      if (res && (res.ok || res.valid)) {
        statusEl.textContent = 'Verified — archive is intact';
        statusEl.className   = 'backup-managed-row__status backup-managed-row__status--ok';
      } else {
        statusEl.textContent = `Verification failed: ${(res && res.error) || 'Unknown error'}`;
        statusEl.className   = 'backup-managed-row__status backup-managed-row__status--warn';
      }
    } catch (err) {
      statusEl.textContent = `Error: ${err.message}`;
      statusEl.className   = 'backup-managed-row__status backup-managed-row__status--warn';
    }
  }

  async function revealBackup(bk) {
    const id = bk.path || bk.id;
    if (!id) return;
    try {
      const res = await callBackup('reveal', id);
      if (res && res.ok === false && res.error) {
        toast(`Could not reveal backup: ${res.error}`, { kind: 'error' });
      }
    } catch (err) {
      toast(`Could not reveal backup: ${err.message}`, { kind: 'error' });
    }
  }

  function restoreFromManaged(bk) {
    setTab('restore');
    const archivePath = bk.path || bk.id;
    if (!archivePath) return;

    selectedArchivePath        = archivePath;
    chosenPathText.textContent = archivePath;

    const insp = bk.inspection || (bk.counts ? {
      version: bk.version,
      createdAt: bk.createdAt,
      platform: bk.platform,
      counts: bk.counts,
      warnings: bk.warnings || []
    } : null);

    if (insp) {
      archiveInspection = insp;
      renderInspection(archiveInspection);
      inspectionCard.hidden = false;
    } else {
      inspectionCard.hidden = true;
    }
    restoreOptions.hidden = false;
    restoreFooter.hidden  = false;
  }

  async function deleteBackup(bk, rowEl) {
    const id = bk.path || bk.id;
    if (!id) return;

    const confirmed = window.confirm(
      `Delete the backup "${bk.name || bk.filename || 'this backup'}"? This cannot be undone.`
    );
    if (!confirmed) return;

    rowEl.classList.add('backup-managed-row--deleting');
    try {
      const res = await callBackup('delete', id);
      if (res && res.ok) {
        rowEl.remove();
        toast('Backup deleted.', { kind: 'info' });
        if (managedListEl && managedListEl.children.length === 0) {
          await loadManagedBackups();
        }
      } else {
        rowEl.classList.remove('backup-managed-row--deleting');
        toast(`Could not delete backup: ${(res && res.error) || 'Unknown error'}`, { kind: 'error' });
      }
    } catch (err) {
      rowEl.classList.remove('backup-managed-row--deleting');
      toast(`Could not delete backup: ${err.message}`, { kind: 'error' });
    }
  }

  function getOrCreateRowStatus(rowEl) {
    let el = rowEl.querySelector('.backup-managed-row__status');
    if (!el) {
      el = document.createElement('div');
      rowEl.appendChild(el);
    }
    return el;
  }

  /* ─────────────────────────────────────────────────────────────────────────
     PREFERENCES helpers (preserved from original)
  ───────────────────────────────────────────────────────────────────────── */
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
      if (key.startsWith('flipbook.')) localStorage.setItem(key, String(val));
    }
    if (prefs['flipbook.layout']      && window.Store?.setLayout)  window.Store.setLayout(prefs['flipbook.layout']);
    if (prefs['flipbook.sort']        && window.Store?.setSort)    window.Store.setSort(prefs['flipbook.sort']);
    if (prefs['flipbook.filter']      && window.Store?.setFilter)  window.Store.setFilter(prefs['flipbook.filter']);
    if (prefs['flipbook.paper']       && window.Reader?.setPaper)  window.Reader.setPaper(prefs['flipbook.paper']);
    if (prefs['flipbook.readingZoom'] && window.Reader?.setZoom)   window.Reader.setZoom(Number(prefs['flipbook.readingZoom']));
    if (prefs['flipbook.pageSound']   && window.Reader?.setSound)  window.Reader.setSound(prefs['flipbook.pageSound'] === 'true');
  }

  /* ─────────────────────────────────────────────────────────────────────────
     EXPORT (create / createQuick)
  ───────────────────────────────────────────────────────────────────────── */
  function gatherOptions() {
    const options = { preferences: gatherPreferences() };
    optionsList.querySelectorAll('input[type="checkbox"]').forEach((cb) => {
      const key = cb.dataset.key;
      if (key) options[key] = cb.checked;
    });
    return options;
  }

  function beginExportUI() {
    isBackingUp = true;
    exportProgress.hidden          = false;
    exportProgressFill.style.width = '5%';
    exportStatusText.textContent   = 'Preparing backup…';
    exportPercentText.textContent  = '5%';
    startExportBtn.disabled        = true;
    const qb = $('backupQuickBtn');
    const pb = $('backupPortableExportBtn');
    if (qb) qb.disabled = true;
    if (pb) pb.disabled = true;
  }

  function endExportUI() {
    isBackingUp             = false;
    startExportBtn.disabled = false;
    const qb = $('backupQuickBtn');
    const pb = $('backupPortableExportBtn');
    if (qb) qb.disabled = false;
    if (pb) pb.disabled = false;
  }

  async function startExport() {
    if (isBackingUp) return;
    beginExportUI();

    try {
      const res = await callBackup('create', gatherOptions());
      if (res && res.canceled) {
        exportProgress.hidden = true;
        return;
      }
      if (res && res.ok) {
        exportStatusText.textContent   = 'Backup completed!';
        exportPercentText.textContent  = '100%';
        exportProgressFill.style.width = '100%';
        toast('Portable archive created successfully!', { kind: 'success' });
        await loadManagedBackups();
        setTimeout(close, 800);
      } else {
        toast(`Backup failed: ${(res && res.error) || 'Unknown error'}`, { kind: 'error' });
      }
    } catch (err) {
      toast(`Backup failed: ${err.message}`, { kind: 'error' });
    } finally {
      endExportUI();
    }
  }

  async function startQuickBackup() {
    if (isBackingUp) return;
    beginExportUI();
    exportStatusText.textContent = 'Quick backup in progress…';

    try {
      const res = await callBackup('createQuick', { preferences: gatherPreferences() });
      if (res && res.canceled) {
        exportProgress.hidden = true;
        return;
      }
      if (res && res.ok) {
        exportStatusText.textContent   = 'Quick backup completed!';
        exportPercentText.textContent  = '100%';
        exportProgressFill.style.width = '100%';
        toast('Quick backup created!', { kind: 'success' });
        await loadManagedBackups();
      } else {
        toast(`Quick backup failed: ${(res && res.error) || 'Unknown error'}`, { kind: 'error' });
      }
    } catch (err) {
      toast(`Quick backup failed: ${err.message}`, { kind: 'error' });
    } finally {
      endExportUI();
    }
  }

  /* ─────────────────────────────────────────────────────────────────────────
     RESTORE — choose archive & inspect
  ───────────────────────────────────────────────────────────────────────── */
  async function chooseArchive() {
    try {
      const res = await callBackup('selectArchive');
      if (!res || res.canceled) return;

      if (res.error) {
        toast(`Invalid archive: ${res.error}`, { kind: 'error' });
        selectedArchivePath = null;
        archiveInspection   = null;
        inspectionCard.hidden  = true;
        restoreOptions.hidden  = true;
        restoreFooter.hidden   = true;
        chosenPathText.textContent = 'Invalid archive selected';
        return;
      }

      selectedArchivePath        = res.archivePath;
      archiveInspection          = res.inspection;
      chosenPathText.textContent = selectedArchivePath;

      renderInspection(archiveInspection);
      inspectionCard.hidden = false;
      restoreOptions.hidden = false;
      restoreFooter.hidden  = false;
    } catch (err) {
      toast(`Could not inspect archive: ${err.message}`, { kind: 'error' });
    }
  }

  /* ── Full manifest preview in inspection card ── */
  function renderInspection(insp) {
    if (!insp) return;
    const c = insp.counts || {};

    inspectionTitle.textContent        = `Backup Archive (${c.books ?? 0} books)`;
    inspectionVersionBadge.textContent = `Format v${insp.version || '1.0.0'}`;

    inspectionStats.replaceChildren();

    const statDefs = [
      ['Books',            c.books           ?? 0],
      ['PDFs',             c.localFiles      ?? c.pdfs ?? 0],
      ['Collections',      c.collections     ?? c.categories ?? 0],
      ['Reading statuses', c.readingStatuses ?? c.readingProgress ?? 0],
      ['Source links',     c.sourceLinks     ?? c.cloudLinks ?? 0],
      ['Workspace tabs',   c.workspaceTabs   ?? c.workspaceSnapshots ?? 0],
      ['Bookmarks',        c.bookmarks       ?? 0],
      ['Reading history',  c.readingHistory  ?? 0],
      ['Offline copies',   c.offlineCopies   ?? 0],
      ['Created',          insp.createdAt ? new Date(insp.createdAt).toLocaleDateString() : 'Unknown'],
      ['Platform',         insp.platform || 'macOS'],
    ];

    for (const [label, value] of statDefs) {
      const item = document.createElement('div');
      item.className = 'inspection-stat-item';

      const lbl = document.createElement('span');
      lbl.className   = 'inspection-stat-item__lbl';
      lbl.textContent = label;

      const val = document.createElement('span');
      val.className   = 'inspection-stat-item__val';
      val.textContent = String(value);

      item.appendChild(lbl);
      item.appendChild(val);
      inspectionStats.appendChild(item);
    }

    if (insp.warnings && insp.warnings.length > 0) {
      inspectionWarnings.hidden = false;
      inspectionWarnings.replaceChildren();
      const wt = document.createElement('strong');
      wt.textContent = 'Note: ';
      inspectionWarnings.appendChild(wt);
      inspectionWarnings.appendChild(
        document.createTextNode(`${insp.warnings.length} file(s) were missing at backup time.`)
      );
    } else {
      inspectionWarnings.hidden = true;
    }
  }

  /* ── Ensure skip_duplicates radio exists in restoreOptions ── */
  function ensureSkipDuplicatesRadio() {
    if (document.querySelector('input[name="restoreConflictStrategy"][value="skip_duplicates"]')) return;
    const radiosEl = restoreOptions && restoreOptions.querySelector('.strategy-radios');
    if (!radiosEl) return;

    const label = document.createElement('label');
    label.className = 'radio-label';

    const input = document.createElement('input');
    input.type  = 'radio';
    input.name  = 'restoreConflictStrategy';
    input.value = 'skip_duplicates';

    const textDiv = document.createElement('div');
    textDiv.className = 'radio-text';

    const strong = document.createElement('strong');
    strong.textContent = 'Skip Duplicates';

    const span = document.createElement('span');
    span.textContent = 'Adds only items not already present. Leaves existing books and settings untouched.';

    textDiv.appendChild(strong);
    textDiv.appendChild(span);
    label.appendChild(input);
    label.appendChild(textDiv);
    radiosEl.appendChild(label);
  }

  /* ─────────────────────────────────────────────────────────────────────────
     RESTORE — perform
  ───────────────────────────────────────────────────────────────────────── */
  async function startRestore() {
    if (!selectedArchivePath || isRestoring) return;

    const strategyEl           = document.querySelector('input[name="restoreConflictStrategy"]:checked');
    const conflictStrategy     = strategyEl ? strategyEl.value : 'replace';
    const restorePreferences   = restorePreferencesCheckbox.checked;
    const restoreOfflineCopies = restoreOfflineCheckbox.checked;

    isRestoring = true;
    restoreProgress.hidden          = false;
    restoreProgressFill.style.width = '5%';
    restoreStatusText.textContent   = 'Verifying archive integrity…';
    restorePercentText.textContent  = '5%';
    startRestoreBtn.disabled        = true;
    chooseArchiveBtn.disabled       = true;

    try {
      const res = await callBackup('restore', selectedArchivePath, {
        conflictStrategy,
        restorePreferences,
        restoreOfflineCopies
      });

      if (res && res.ok) {
        if (res.preferences && restorePreferences) {
          applyRestoredPreferences(res.preferences);
        }
        restoreStatusText.textContent   = 'Restoration complete!';
        restorePercentText.textContent  = '100%';
        restoreProgressFill.style.width = '100%';
        toast('Library restored successfully!', { kind: 'success' });

        if (window.Library?.refresh) await window.Library.refresh();
        setTimeout(close, 900);
      } else {
        toast(`Restore failed: ${(res && res.error) || 'Unknown error'}`, { kind: 'error' });
      }
    } catch (err) {
      toast(`Restore failed: ${err.message}`, { kind: 'error' });
    } finally {
      isRestoring               = false;
      startRestoreBtn.disabled  = false;
      chooseArchiveBtn.disabled = false;
    }
  }

  /* ─────────────────────────────────────────────────────────────────────────
     TAB / OPEN / CLOSE
  ───────────────────────────────────────────────────────────────────────── */
  function setTab(tab) {
    activeTab = tab;
    tabs.querySelectorAll('.sheet__tab').forEach((t) => {
      t.classList.toggle('is-active', t.dataset.btab === tab);
    });
    if (tab === 'export') {
      exportPane.hidden  = false;
      restorePane.hidden = true;
      updateLibrarySummary();
      loadManagedBackups();
    } else {
      exportPane.hidden  = true;
      restorePane.hidden = false;
    }
  }

  function open(tab = 'export') {
    scrim.hidden = false;
    renderOptionsList();
    ensureExportCallout();
    ensureManagedListSection();
    ensureSkipDuplicatesRadio();
    setTab(tab);
  }

  function close() {
    if (isBackingUp || isRestoring) {
      callBackup('cancel');
    }
    scrim.hidden           = true;
    isBackingUp            = false;
    isRestoring            = false;
    exportProgress.hidden  = true;
    restoreProgress.hidden = true;
    endExportUI();
    startRestoreBtn.disabled  = false;
    chooseArchiveBtn.disabled = false;
  }

  /* ─────────────────────────────────────────────────────────────────────────
     EVENT WIRING
  ───────────────────────────────────────────────────────────────────────── */
  tabs.querySelectorAll('.sheet__tab').forEach((t) => {
    t.addEventListener('click', () => setTab(t.dataset.btab));
  });

  $('backupClose').addEventListener('click', close);
  scrim.addEventListener('mousedown', (e) => { if (e.target === scrim) close(); });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && !scrim.hidden) { e.stopPropagation(); close(); }
  });

  $('backupSelectAllBtn').addEventListener('click', () => {
    optionsList.querySelectorAll('input[type="checkbox"]').forEach((cb) => { cb.checked = true; });
  });
  $('backupDeselectAllBtn').addEventListener('click', () => {
    optionsList.querySelectorAll('input[type="checkbox"]').forEach((cb) => { cb.checked = false; });
  });

  startExportBtn.addEventListener('click', startExport);
  exportCancelBtn.addEventListener('click', () => {
    callBackup('cancel');
    toast('Backup cancelled', { kind: 'info' });
    exportProgress.hidden = true;
    endExportUI();
  });

  chooseArchiveBtn.addEventListener('click', chooseArchive);
  startRestoreBtn.addEventListener('click', startRestore);
  restoreCancelBtn.addEventListener('click', () => {
    callBackup('cancel');
    toast('Restoration cancelled', { kind: 'info' });
    restoreProgress.hidden    = true;
    startRestoreBtn.disabled  = false;
    chooseArchiveBtn.disabled = false;
    isRestoring               = false;
  });

  /* ── Progress bridges from IPC ── */
  function wireProgressListeners() {
    const b = rawBackupApi();
    if (typeof b.onProgress === 'function') {
      b.onProgress((payload) => {
        if (!payload) return;
        if (payload.percent != null) {
          exportProgressFill.style.width = `${payload.percent}%`;
          exportPercentText.textContent  = `${payload.percent}%`;
        }
        if (payload.currentItem) {
          exportStatusText.textContent = payload.currentItem;
        }
      });
    }
    if (typeof b.onRestoreProgress === 'function') {
      b.onRestoreProgress((payload) => {
        if (!payload) return;
        if (payload.percent != null) {
          restoreProgressFill.style.width = `${payload.percent}%`;
          restorePercentText.textContent  = `${payload.percent}%`;
        }
        if (payload.currentItem) {
          restoreStatusText.textContent = payload.currentItem;
        }
      });
    }
  }
  wireProgressListeners();

  /* ─────────────────────────────────────────────────────────────────────────
     PUBLIC API
  ───────────────────────────────────────────────────────────────────────── */
  window.BackupUI = {
    open,
    close,
    openExport:  () => open('export'),
    openRestore: () => open('restore'),
  };

  /* ─────────────────────────────────────────────────────────────────────────
     INLINE STYLES — new components (no separate .css edit permitted)
     Injected as a <style> tag so only backup-ui.js is modified.
  ───────────────────────────────────────────────────────────────────────── */
  const css = `
/* ── Portable Archive Callout ── */
.backup-portable-callout {
  background: color-mix(in srgb, var(--accent) 7%, var(--bg-secondary));
  border: 1px solid color-mix(in srgb, var(--accent) 25%, var(--border-subtle));
  border-radius: var(--radius-md);
  padding: var(--space-3);
  margin-bottom: var(--space-3);
}
.backup-portable-callout__hdr {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  margin-bottom: var(--space-1);
}
.backup-portable-callout__title {
  font-weight: 600;
  font-size: var(--text-sm);
  color: var(--fg-primary);
}
.backup-portable-callout__badge {
  font-size: var(--text-xs);
  font-weight: 500;
  background: color-mix(in srgb, var(--accent) 15%, transparent);
  color: var(--accent-fg, var(--accent));
  border: 1px solid color-mix(in srgb, var(--accent) 30%, transparent);
  padding: 1px 6px;
  border-radius: 100px;
}
.backup-portable-callout__desc {
  font-size: var(--text-xs);
  color: var(--fg-secondary);
  margin: 0 0 var(--space-2) 0;
  line-height: 1.4;
}
.backup-portable-callout__list {
  list-style: none;
  margin: 0 0 var(--space-2) 0;
  padding: 0;
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 2px var(--space-3);
}
.backup-portable-callout__list li {
  font-size: var(--text-xs);
  color: var(--fg-secondary);
  padding-left: 14px;
  position: relative;
}
.backup-portable-callout__list li::before {
  content: '✓';
  position: absolute;
  left: 0;
  color: var(--accent-fg, var(--accent));
  font-weight: 600;
}
.backup-portable-callout__btns {
  display: flex;
  gap: var(--space-2);
  justify-content: flex-end;
}

/* ── Managed Backups Section ── */
.backup-managed-section {
  margin-bottom: var(--space-3);
}
.backup-managed-list {
  display: flex;
  flex-direction: column;
  gap: var(--space-2);
}
.backup-managed-loading,
.backup-managed-empty {
  font-size: var(--text-xs);
  color: var(--fg-tertiary);
  padding: var(--space-2) var(--space-3);
  background: var(--bg-secondary);
  border: 1px solid var(--border-subtle);
  border-radius: var(--radius-sm);
}
.backup-managed-row {
  background: var(--bg-secondary);
  border: 1px solid var(--border-subtle);
  border-radius: var(--radius-md);
  padding: var(--space-2) var(--space-3);
  display: flex;
  flex-direction: column;
  gap: var(--space-1);
  transition: background var(--duration-fast) var(--ease-out),
              opacity var(--duration-fast) var(--ease-out);
}
.backup-managed-row:hover {
  background: var(--bg-tertiary);
}
.backup-managed-row--deleting {
  opacity: 0.45;
  pointer-events: none;
}
.backup-managed-row__main {
  display: flex;
  align-items: center;
  gap: var(--space-3);
}
.backup-managed-row__info {
  flex: 1;
  min-width: 0;
}
.backup-managed-row__name {
  font-size: var(--text-sm);
  font-weight: 500;
  color: var(--fg-primary);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.backup-managed-row__meta {
  font-size: var(--text-xs);
  color: var(--fg-tertiary);
  margin-top: 2px;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.backup-managed-row__actions {
  display: flex;
  gap: var(--space-1);
  flex-shrink: 0;
}
.backup-managed-row__btn {
  font-size: var(--text-xs);
  padding: 3px 8px;
  border-radius: var(--radius-sm);
  border: 1px solid var(--border-subtle);
  background: var(--bg-elevated);
  color: var(--fg-secondary);
  cursor: pointer;
  white-space: nowrap;
  transition: background var(--duration-fast) var(--ease-out),
              color var(--duration-fast) var(--ease-out);
}
.backup-managed-row__btn:hover {
  background: var(--bg-tertiary);
  color: var(--fg-primary);
}
.backup-managed-row__btn--restore {
  color: var(--accent-fg, var(--accent));
  border-color: color-mix(in srgb, var(--accent) 35%, var(--border-subtle));
}
.backup-managed-row__btn--restore:hover {
  background: color-mix(in srgb, var(--accent) 10%, var(--bg-elevated));
}
.backup-managed-row__btn--delete {
  color: var(--danger, #e53e3e);
  border-color: color-mix(in srgb, var(--danger, #e53e3e) 30%, var(--border-subtle));
}
.backup-managed-row__btn--delete:hover {
  background: color-mix(in srgb, var(--danger, #e53e3e) 10%, var(--bg-elevated));
}
.backup-managed-row__status {
  font-size: var(--text-xs);
  padding-top: 2px;
}
.backup-managed-row__status--ok   { color: var(--success, #38a169); }
.backup-managed-row__status--warn { color: var(--warning, #e6a700); }
.backup-managed-row__status--info { color: var(--fg-tertiary); }

/* ── Enhanced inspection stats grid ── */
.inspection-stat-item {
  display: flex;
  flex-direction: column;
  gap: 1px;
}
.inspection-stat-item__lbl {
  font-size: 10px;
  text-transform: uppercase;
  letter-spacing: 0.04em;
  color: var(--fg-tertiary);
  font-weight: 600;
}
.inspection-stat-item__val {
  font-size: var(--text-sm);
  font-weight: 500;
  color: var(--fg-primary);
}
`;

  const styleEl = document.createElement('style');
  styleEl.id          = 'backupUIv2Styles';
  styleEl.textContent = css;
  if (!document.getElementById('backupUIv2Styles')) {
    document.head.appendChild(styleEl);
  }
})();
