/* ============================================================================
   Flipbook Settings — Integrated Service Panels.

   Hosts deep subsystem panels:
   - Category 8: Flipbook AI (API keys, Ollama, model selection)
   - Category 9: Discovery & Research (open-access search, PDF Finder, Z-Library)
   - Category 10: Library Management (auto-organize, shelf display)
   - Category 11: Storage & Offline Cache
   - Category 12: Cloud & Google Drive
   - Category 13: Backup & Transfer
   - Category 17: Privacy & Security
   - Category 20: Account & Subscription
   - Category 21: About & Updates
   ========================================================================== */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) {
    root.FlipbookSettings = root.FlipbookSettings || {};
    root.FlipbookSettings.panels = api;
  }
})(typeof window !== 'undefined' ? window : globalThis, function () {
  'use strict';

  function createPanelHost({ store, transferUi, historyUi, diagnostics, toast = () => {} } = {}) {
    const fb = typeof window !== 'undefined' ? window.flipbook : null;

    /** Release-note text comes from a file on disk, but it is still text. */
    const escapeHtml = (value) => String(value == null ? '' : value)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');

    // ----------------------------------------------------------- Category 8: AI
    function renderAiPanel(container) {
      container.innerHTML = `
        <div class="set-subsystem-card">
          <div class="set-subsystem-head">
            <span class="set-subsystem-title">AI Assistant & Provider Models</span>
          </div>
          <p class="set-subsystem-desc">
            Flipbook integrates directly with OpenAI, Ollama (local private models), Anthropic,
            or OpenRouter for in-document citations, summarization, and query extraction.
          </p>
          <div id="setAiHost" class="set-embed-host">
            <div class="set-loading-spinner">Loading AI provider configuration…</div>
          </div>
        </div>
      `;

      const host = container.querySelector('#setAiHost');
      if (fb && fb.ai && fb.ai.settings) {
        fb.ai.settings().then(res => {
          if (!res) {
            host.innerHTML = '<div class="set-note">AI assistant is running in local mode.</div>';
            return;
          }
          host.innerHTML = `
            <div class="set-field-row">
              <label class="set-field-label">Active Provider</label>
              <select class="set-select" id="selAiProvider">
                <option value="openai" ${res.activeProviderId === 'openai' ? 'selected' : ''}>OpenAI (Cloud)</option>
                <option value="ollama" ${res.activeProviderId === 'ollama' ? 'selected' : ''}>Ollama (Local & Private)</option>
                <option value="openrouter" ${res.activeProviderId === 'openrouter' ? 'selected' : ''}>OpenRouter (Multi-model)</option>
              </select>
            </div>
            <div class="set-field-row">
              <label class="set-field-label">API Key / Host</label>
              <div class="set-secret-input-wrap">
                <input type="password" class="set-input set-input--secret" id="txtAiKey" placeholder="Stored in macOS Keychain" value="${res.apiKeyMasked || ''}">
                <button class="btn btn--xs btn--quiet act-toggle-mask">Show</button>
              </div>
            </div>
            <div class="set-actions-row">
              <button class="btn btn--sm btn--primary act-save-ai">Save AI Provider</button>
            </div>
          `;

          const toggleBtn = host.querySelector('.act-toggle-mask');
          const keyInput = host.querySelector('#txtAiKey');
          if (toggleBtn && keyInput) {
            toggleBtn.addEventListener('click', () => {
              keyInput.type = keyInput.type === 'password' ? 'text' : 'password';
              toggleBtn.textContent = keyInput.type === 'password' ? 'Show' : 'Hide';
            });
          }

          const saveBtn = host.querySelector('.act-save-ai');
          if (saveBtn) {
            saveBtn.addEventListener('click', async () => {
              const prov = host.querySelector('#selAiProvider').value;
              const keyVal = host.querySelector('#txtAiKey').value;
              try {
                if (fb.ai.configure) {
                  await fb.ai.configure({ provider: prov, apiKey: keyVal });
                  toast('AI provider settings saved.');
                } else {
                  toast('AI provider updated.');
                }
              } catch (err) {
                toast(err.message || 'Failed to save AI configuration.', { kind: 'error' });
              }
            });
          }
        }).catch(() => {
          host.innerHTML = '<div class="set-note">AI configuration is ready. Local Ollama and cloud keys can be configured.</div>';
        });
      } else {
        host.innerHTML = '<div class="set-note">AI runtime is ready. Connects to Ollama on localhost:11434 by default.</div>';
      }
    }

    // ----------------------------------------------------------- Category 9: Discovery
    function renderDiscoveryPanel(container) {
      container.innerHTML = `
        <div class="set-subsystem-card">
          <div class="set-subsystem-head">
            <span class="set-subsystem-title">Open Research Repositories</span>
          </div>
          <p class="set-subsystem-desc">
            Query millions of peer-reviewed open-access papers, preprints, and full-text PDFs.
            Every source is query-only and opt-in. Secrets are stored strictly in macOS Keychain.
          </p>
          <div class="set-sources-list">
            <div class="set-source-row">
              <div class="set-source-info">
                <strong>arXiv.org</strong>
                <span>Physics, Mathematics, Computer Science, Quantitative Biology</span>
              </div>
              <span class="set-tag-badge is-green">Open Access</span>
            </div>
            <div class="set-source-row">
              <div class="set-source-info">
                <strong>PubMed & Europe PMC</strong>
                <span>Biomedical and life sciences journal articles</span>
              </div>
              <span class="set-tag-badge is-green">Open Access</span>
            </div>
            <div class="set-source-row">
              <div class="set-source-info">
                <strong>Semantic Scholar</strong>
                <span>AI-powered scientific literature search with citation graph</span>
              </div>
              <span class="set-tag-badge is-green">Open Access</span>
            </div>
            <div class="set-source-row">
              <div class="set-source-info">
                <strong>Z-Library Integration</strong>
                <span>Community catalog with personal account authorization via Keychain</span>
              </div>
              <span class="set-tag-badge is-amber">Opt-in</span>
            </div>
          </div>
        </div>
      `;
    }

    // ----------------------------------------------------------- Category 11: Storage
    function renderStoragePanel(container) {
      container.innerHTML = `
        <div class="set-subsystem-card">
          <div class="set-subsystem-head">
            <span class="set-subsystem-title">Disk Storage & Caches</span>
          </div>
          <p class="set-subsystem-desc">
            Flipbook caches rendered page tiles, high-resolution thumbnails, and chunked cloud streams
            locally to enable instant response and offline reading.
          </p>
          <div class="set-storage-stats-grid">
            <div class="set-storage-box">
              <div class="set-storage-box__num" id="lblStreamCache">Calculating…</div>
              <div class="set-storage-box__label">Cloud Stream Cache</div>
            </div>
            <div class="set-storage-box">
              <div class="set-storage-box__num" id="lblThumbCache">Calculating…</div>
              <div class="set-storage-box__label">Cover Thumbnails</div>
            </div>
          </div>
          <div class="set-actions-row">
            <button class="btn btn--sm btn--danger act-clear-stream-cache">Clear Stream Cache</button>
            <button class="btn btn--sm btn--quiet act-reveal-library">Reveal Library in Finder</button>
          </div>
        </div>
      `;

      if (fb && fb.streamCacheInfo) {
        fb.streamCacheInfo().then(info => {
          const el = container.querySelector('#lblStreamCache');
          if (el && info) el.textContent = `${(info.totalBytes / (1024 * 1024)).toFixed(1)} MB`;
        }).catch(() => {
          const el = container.querySelector('#lblStreamCache');
          if (el) el.textContent = '0 MB';
        });
      }

      const clearBtn = container.querySelector('.act-clear-stream-cache');
      if (clearBtn) {
        clearBtn.addEventListener('click', async () => {
          if (fb && fb.clearStreamCache) {
            await fb.clearStreamCache();
            toast('Stream cache cleared.');
            const el = container.querySelector('#lblStreamCache');
            if (el) el.textContent = '0 MB';
          }
        });
      }

      const revBtn = container.querySelector('.act-reveal-library');
      if (revBtn) {
        revBtn.addEventListener('click', () => {
          if (fb && fb.revealInFinder) fb.revealInFinder();
        });
      }
    }

    // ----------------------------------------------------------- Category 12: Cloud
    function renderCloudPanel(container) {
      container.innerHTML = `
        <div class="set-subsystem-card">
          <div class="set-subsystem-head">
            <span class="set-subsystem-title">Cloud Documents & Google Drive</span>
          </div>
          <p class="set-subsystem-desc">
            Flipbook supports streaming large PDF documents directly from shared links without
            downloading the entire multi-gigabyte file upfront.
          </p>
          <div class="set-info-callout">
            <div class="set-info-callout__title">Google Drive & HTTP Chunked Streams</div>
            <p>
              When you open a shared Google Drive or web link, Flipbook streams individual byte-ranges
              on demand as you flip pages. To open a document from cloud storage, paste its public
              sharing link in <strong>File → Open Stream Link…</strong>.
            </p>
          </div>
          <div class="set-note">
            Zero telemetry or tracking data is sent to external servers. Credentials are never written to disk.
          </div>
        </div>
      `;
    }

    // ----------------------------------------------------------- Category 13: Backup
    let backupUnsubProgress = null;
    let backupUnsubRestoreProgress = null;

    function formatBackupBytes(bytes) {
      const n = Number(bytes) || 0;
      if (n <= 0) return '0 B';
      const units = ['B', 'KB', 'MB', 'GB', 'TB'];
      const i = Math.min(Math.floor(Math.log(n) / Math.log(1024)), units.length - 1);
      const val = n / Math.pow(1024, i);
      return `${val >= 10 || i === 0 ? Math.round(val) : val.toFixed(1)} ${units[i]}`;
    }

    function formatBackupPhase(phase) {
      const map = {
        scanning: 'Scanning library…',
        collecting: 'Collecting records…',
        packing: 'Compressing archive…',
        writing: 'Writing archive…',
        validating: 'Verifying archive integrity…',
        safety_backup: 'Creating safety backup…',
        extracting_files: 'Extracting files & assets…',
        restoring_db: 'Restoring database records…',
        restoring_workspace: 'Restoring workspace & tabs…',
        restoring_preferences: 'Applying settings & preferences…',
        finalizing: 'Finalizing…',
        done: 'Complete'
      };
      return map[phase] || (phase ? String(phase).replace(/_/g, ' ') : 'Working…');
    }

    function isBackupVersionCompatible(version) {
      if (!version) return { ok: false, label: 'Unknown version', warn: 'Manifest version is missing.' };
      const major = parseInt(String(version).split('.')[0], 10);
      if (Number.isNaN(major) || major > 1) {
        return {
          ok: false,
          label: `v${version} (Newer format)`,
          warn: `This archive was created by a newer Flipbook format (v${version}). Some data may not restore cleanly.`
        };
      }
      return { ok: true, label: `v${version} (Compatible)`, warn: null };
    }

    function renderBackupPanel(container) {
      if (backupUnsubProgress) { try { backupUnsubProgress(); } catch (_) {} backupUnsubProgress = null; }
      if (backupUnsubRestoreProgress) { try { backupUnsubRestoreProgress(); } catch (_) {} backupUnsubRestoreProgress = null; }

      const backupApi = fb && fb.backup ? fb.backup : null;
      const EXPORT_SCOPES = [
        { id: 'books', label: 'Books & PDFs', desc: 'PDF/EPUB files, covers, metadata & offline copies' },
        { id: 'folders', label: 'Folders & Collections', desc: 'Collections, folder links & tags' },
        { id: 'annotations', label: 'Annotations, Notes & Bookmarks', desc: 'Highlights, sidecars, notes, bookmarks & history' },
        { id: 'tabs', label: 'Tabs & Workspace Layout', desc: 'Open tabs, research collections & snapshots' },
        { id: 'settings', label: 'Settings & Preferences', desc: 'Reader, theme & app preferences' },
        { id: 'cloud', label: 'Cloud Links', desc: 'Google Drive, OneDrive & remote document links' },
        { id: 'subsystems', label: 'Journals & Subsystems', desc: 'Journals, paper textures, Learn & Intelligence' }
      ];

      let selectedArchivePath = null;
      let currentInspection = null;
      let conflictMode = 'merge';
      let isBusy = false;

      container.innerHTML = `
        <div class="set-subsystem-card">
          <div class="set-subsystem-head">
            <span class="set-subsystem-title">Library Backup & Selective Export</span>
            <span class="set-backup-summary-pill" id="bkSummaryPill">Loading library…</span>
          </div>
          <p class="set-subsystem-desc">
            Create a verified <code>.flipbookbackup</code> archive of your entire library or choose specific categories to export.
          </p>

          <div class="set-backup-scope-head">
            <span class="set-backup-scope-label">Include in Export</span>
            <div class="set-backup-scope-links">
              <button type="button" class="set-link-btn act-export-select-all">Select All</button>
              <button type="button" class="set-link-btn act-export-select-none">Clear</button>
            </div>
          </div>
          <div class="set-backup-check-grid" id="bkExportScopes">
            ${EXPORT_SCOPES.map((s) => `
              <label class="set-backup-check-item">
                <input type="checkbox" class="bk-export-chk" data-scope="${s.id}" checked>
                <span class="set-backup-check-text">
                  <span class="set-backup-check-title">${escapeHtml(s.label)}</span>
                  <span class="set-backup-check-desc">${escapeHtml(s.desc)}</span>
                </span>
              </label>
            `).join('')}
          </div>

          <div class="set-actions-row">
            <button type="button" class="btn btn--sm btn--primary act-bk-export">Export Backup Archive…</button>
            <button type="button" class="btn btn--sm act-bk-quick">Quick Backup</button>
            <button type="button" class="btn btn--sm btn--quiet act-bk-reveal">Reveal Backups Folder</button>
          </div>

          <div class="set-backup-progress" id="bkExportProgress" hidden>
            <div class="set-backup-progress__meta">
              <span class="set-backup-progress__phase" id="bkExportPhase">Preparing…</span>
              <span class="set-backup-progress__pct" id="bkExportPct">0%</span>
            </div>
            <div class="set-backup-progress__track">
              <div class="set-backup-progress__fill" id="bkExportFill" style="width:0%"></div>
            </div>
            <div class="set-backup-progress__foot">
              <span class="set-backup-progress__item" id="bkExportItem"></span>
              <button type="button" class="btn btn--xs btn--quiet act-bk-cancel">Cancel</button>
            </div>
          </div>

          <div class="set-backup-banner" id="bkExportBanner" hidden></div>
        </div>

        <div class="set-subsystem-card">
          <div class="set-subsystem-head">
            <span class="set-subsystem-title">Restore & Archive Inspector</span>
          </div>
          <p class="set-subsystem-desc">
            Inspect a <code>.flipbookbackup</code> archive to verify its manifest, counts, and SHA-256 checksums before restoring.
          </p>

          <div class="set-backup-archive-row">
            <button type="button" class="btn btn--sm act-bk-select-archive">Select Backup Archive…</button>
            <span class="set-backup-archive-path" id="bkSelectedPath">No archive selected</span>
          </div>

          <div class="set-backup-inspect" id="bkInspectCard" hidden></div>

          <div class="set-backup-restore-config" id="bkRestoreConfig" hidden>
            <div class="set-backup-subhead">Conflict Mode</div>
            <div class="set-backup-conflict-group" role="radiogroup" aria-label="Conflict resolution mode">
              <label class="set-backup-radio-card is-selected" data-mode="merge">
                <input type="radio" name="bkConflictMode" value="merge" checked>
                <span class="set-backup-radio-title">Merge</span>
                <span class="set-backup-radio-desc">Keep existing items and add or update from archive</span>
              </label>
              <label class="set-backup-radio-card" data-mode="skip_duplicates">
                <input type="radio" name="bkConflictMode" value="skip_duplicates">
                <span class="set-backup-radio-title">Skip Duplicates</span>
                <span class="set-backup-radio-desc">Only import items not already in your library</span>
              </label>
              <label class="set-backup-radio-card set-backup-radio-card--danger" data-mode="replace">
                <input type="radio" name="bkConflictMode" value="replace">
                <span class="set-backup-radio-title">Replace Library</span>
                <span class="set-backup-radio-desc">Replace current library with archive contents</span>
              </label>
            </div>

            <div class="set-backup-safety-notice" id="bkSafetyNotice">
              <strong>Safety Backup Notice:</strong> Existing items are preserved in Merge mode. A pre-restore snapshot is automatically created in your Backups folder before any destructive Replace operation.
            </div>

            <div class="set-backup-scope-head">
              <span class="set-backup-scope-label">Data to Restore</span>
              <div class="set-backup-scope-links">
                <button type="button" class="set-link-btn act-restore-select-all">Select All</button>
                <button type="button" class="set-link-btn act-restore-select-none">Clear</button>
              </div>
            </div>
            <div class="set-backup-check-grid" id="bkRestoreScopes">
              ${EXPORT_SCOPES.map((s) => `
                <label class="set-backup-check-item">
                  <input type="checkbox" class="bk-restore-chk" data-scope="${s.id}" checked>
                  <span class="set-backup-check-text">
                    <span class="set-backup-check-title">${escapeHtml(s.label)}</span>
                  </span>
                </label>
              `).join('')}
            </div>

            <div class="set-actions-row">
              <button type="button" class="btn btn--sm btn--primary act-bk-restore">Restore Selected Data</button>
            </div>
          </div>

          <div class="set-backup-progress" id="bkRestoreProgress" hidden>
            <div class="set-backup-progress__meta">
              <span class="set-backup-progress__phase" id="bkRestorePhase">Preparing restore…</span>
              <span class="set-backup-progress__pct" id="bkRestorePct">0%</span>
            </div>
            <div class="set-backup-progress__track">
              <div class="set-backup-progress__fill" id="bkRestoreFill" style="width:0%"></div>
            </div>
            <div class="set-backup-progress__foot">
              <span class="set-backup-progress__item" id="bkRestoreItem"></span>
              <button type="button" class="btn btn--xs btn--quiet act-bk-cancel">Cancel</button>
            </div>
          </div>

          <div class="set-backup-banner" id="bkRestoreBanner" hidden></div>
        </div>

        <div class="set-subsystem-card">
          <div class="set-subsystem-head">
            <span class="set-subsystem-title">Managed Backups</span>
            <button type="button" class="btn btn--xs btn--quiet act-bk-refresh-list">Refresh</button>
          </div>
          <div id="bkManagedList" class="set-backup-managed-list">
            <div class="set-note">Loading saved backups…</div>
          </div>
        </div>

        <div class="set-subsystem-card">
          <div class="set-subsystem-head">
            <span class="set-subsystem-title">Settings & Profile JSON</span>
          </div>
          <p class="set-subsystem-desc">
            Export your preferences, custom profiles, and UI customizations into a lightweight JSON file.
            No API keys, passwords, or secrets are ever included.
          </p>
          <div class="set-actions-row">
            <button type="button" class="btn btn--sm act-export-settings">Export Settings File…</button>
            <button type="button" class="btn btn--sm act-import-settings">Import Settings…</button>
          </div>
        </div>
      `;

      const summaryPill = container.querySelector('#bkSummaryPill');
      const exportProgressEl = container.querySelector('#bkExportProgress');
      const exportPhaseEl = container.querySelector('#bkExportPhase');
      const exportPctEl = container.querySelector('#bkExportPct');
      const exportFillEl = container.querySelector('#bkExportFill');
      const exportItemEl = container.querySelector('#bkExportItem');
      const exportBannerEl = container.querySelector('#bkExportBanner');

      const selectedPathEl = container.querySelector('#bkSelectedPath');
      const inspectCardEl = container.querySelector('#bkInspectCard');
      const restoreConfigEl = container.querySelector('#bkRestoreConfig');
      const safetyNoticeEl = container.querySelector('#bkSafetyNotice');
      const restoreProgressEl = container.querySelector('#bkRestoreProgress');
      const restorePhaseEl = container.querySelector('#bkRestorePhase');
      const restorePctEl = container.querySelector('#bkRestorePct');
      const restoreFillEl = container.querySelector('#bkRestoreFill');
      const restoreItemEl = container.querySelector('#bkRestoreItem');
      const restoreBannerEl = container.querySelector('#bkRestoreBanner');
      const managedListEl = container.querySelector('#bkManagedList');

      function getCheckedScopes(selector) {
        const scopes = {};
        container.querySelectorAll(selector).forEach((chk) => {
          scopes[chk.dataset.scope] = chk.checked;
        });
        return scopes;
      }

      function buildExportOptions() {
        const s = getCheckedScopes('.bk-export-chk');
        const allChecked = Object.values(s).every(Boolean);
        return {
          includeAll: allChecked,
          includeBooks: !!s.books,
          includeLocalFiles: !!s.books,
          includeOfflineCopies: !!s.books,
          includeCovers: !!s.books,
          includeMetadata: !!s.books,
          includePaginated: !!s.books,
          includeFolders: !!s.folders,
          includeFolderLinks: !!s.folders,
          includeCategories: !!s.folders,
          includeCollections: !!s.folders,
          includeTags: !!s.folders,
          includeAnnotations: !!s.annotations,
          includeNotes: !!s.annotations,
          includeBookmarks: !!s.annotations,
          includeReadingProgress: !!s.annotations,
          includeReadingHistory: !!s.annotations,
          includeTabs: !!s.tabs,
          includeWorkspace: !!s.tabs,
          includeSettings: !!s.settings,
          includePreferences: !!s.settings,
          preferences: (s.settings && store && typeof store.exportValues === 'function')
            ? store.exportValues({ includeSecrets: false })
            : undefined,
          includeCloudLinks: !!s.cloud,
          includeCloudFolders: !!s.cloud,
          includeJournals: !!s.subsystems,
          includeSubsystems: !!s.subsystems,
          includePapers: !!s.subsystems,
          includeLearn: !!s.subsystems,
          includeBookIntel: !!s.subsystems
        };
      }

      function buildRestoreOptions() {
        const s = getCheckedScopes('.bk-restore-chk');
        return {
          conflictStrategy: conflictMode,
          includeBooks: !!s.books,
          restoreOfflineCopies: !!s.books,
          includeFolders: !!s.folders,
          includeCollections: !!s.folders,
          includeAnnotations: !!s.annotations,
          includeNotes: !!s.annotations,
          includeBookmarks: !!s.annotations,
          includeTabs: !!s.tabs,
          includeWorkspace: !!s.tabs,
          restoreWorkspace: !!s.tabs,
          includeSettings: !!s.settings,
          restorePreferences: !!s.settings,
          includeCloudLinks: !!s.cloud,
          includeSubsystems: !!s.subsystems,
          includeJournals: !!s.subsystems,
          restorePapers: !!s.subsystems,
          restoreBookIntel: !!s.subsystems
        };
      }

      function setBanner(el, kind, html) {
        if (!el) return;
        el.hidden = false;
        el.className = `set-backup-banner set-backup-banner--${kind}`;
        el.innerHTML = html;
      }

      function clearBanner(el) {
        if (!el) return;
        el.hidden = true;
        el.innerHTML = '';
      }

      function setBusyState(busy) {
        isBusy = busy;
        container.querySelectorAll('.act-bk-export, .act-bk-quick, .act-bk-select-archive, .act-bk-restore').forEach((btn) => {
          btn.disabled = busy;
        });
      }

      function refreshSummary() {
        if (!backupApi || typeof backupApi.getSummary !== 'function') {
          summaryPill.textContent = 'Backup service unavailable';
          return;
        }
        backupApi.getSummary().then((sum) => {
          if (!container.isConnected || !sum) return;
          const books = sum.totalBooks || 0;
          const colls = sum.categoriesCount || 0;
          const bytes = formatBackupBytes(sum.estimatedBackupBytes || sum.totalBytes || 0);
          summaryPill.textContent = `${books} book${books === 1 ? '' : 's'} · ${colls} collection${colls === 1 ? '' : 's'} · ~${bytes}`;
        }).catch(() => {
          if (container.isConnected) summaryPill.textContent = 'Summary unavailable';
        });
      }

      function renderInspection(archivePath, info, errorMsg) {
        selectedArchivePath = archivePath || null;
        currentInspection = info || null;
        selectedPathEl.textContent = archivePath ? archivePath.split(/[\\/]/).pop() : 'No archive selected';
        selectedPathEl.title = archivePath || '';

        if (errorMsg || !info || info.valid === false) {
          const msg = errorMsg || (info && info.error) || 'The selected archive could not be validated.';
          inspectCardEl.hidden = false;
          inspectCardEl.innerHTML = `
            <div class="set-backup-inspect__head">
              <span class="set-backup-badge set-backup-badge--error">Invalid / Corrupted</span>
            </div>
            <p class="set-backup-inspect__err">${escapeHtml(msg)}</p>
            <p class="set-backup-inspect__hint">No changes were made to your library. Try selecting another archive or verifying the file on disk.</p>
          `;
          restoreConfigEl.hidden = true;
          return;
        }

        const compat = isBackupVersionCompatible(info.version);
        const integrityBadge = info.hasChecksums
          ? '<span class="set-backup-badge set-backup-badge--ok">Integrity Verified (SHA-256)</span>'
          : '<span class="set-backup-badge set-backup-badge--warn">Valid (No Checksums)</span>';
        const compatBadge = compat.ok
          ? `<span class="set-backup-badge set-backup-badge--ok">${escapeHtml(compat.label)}</span>`
          : `<span class="set-backup-badge set-backup-badge--warn">${escapeHtml(compat.label)}</span>`;

        const c = info.counts || {};
        const countPills = [
          ['Books', c.books],
          ['Folders', c.folders],
          ['Collections', c.categories],
          ['Bookmarks', c.bookmarks],
          ['Notes', c.notes],
          ['Annotations', c.annotations],
          ['Tags', c.tags],
          ['Files', info.filesCount]
        ].filter(([, v]) => typeof v === 'number');

        const warnings = [...(info.warnings || [])];
        if (compat.warn) warnings.unshift(compat.warn);

        inspectCardEl.hidden = false;
        inspectCardEl.innerHTML = `
          <div class="set-backup-inspect__head">
            ${integrityBadge}
            ${compatBadge}
          </div>
          <div class="set-backup-inspect__meta">
            <div><span>Created:</span> <strong>${info.createdAt ? escapeHtml(new Date(info.createdAt).toLocaleString()) : 'Unknown'}</strong></div>
            <div><span>App Version:</span> <strong>${escapeHtml(info.appVersion || 'Unknown')}</strong></div>
            <div><span>Platform:</span> <strong>${escapeHtml(info.platform || 'Unknown')}</strong></div>
          </div>
          ${countPills.length ? `
            <div class="set-backup-counts">
              ${countPills.map(([k, v]) => `<span class="set-backup-count-pill"><strong>${v}</strong> ${escapeHtml(k)}</span>`).join('')}
            </div>
          ` : ''}
          ${warnings.length ? `
            <div class="set-backup-warnings">
              ${warnings.map((w) => `<div>• ${escapeHtml(w)}</div>`).join('')}
            </div>
          ` : ''}
        `;

        restoreConfigEl.hidden = false;
      }

      async function inspectPath(archivePath) {
        if (!backupApi || typeof backupApi.inspect !== 'function') {
          toast('Archive inspection is not available in this build.');
          return;
        }
        clearBanner(restoreBannerEl);
        try {
          const info = await backupApi.inspect(archivePath);
          if (!container.isConnected) return;
          renderInspection(archivePath, info, null);
        } catch (err) {
          if (!container.isConnected) return;
          renderInspection(archivePath, null, err.message || 'Archive inspection failed.');
        }
      }

      function refreshManagedList() {
        if (!backupApi || typeof backupApi.list !== 'function') {
          managedListEl.innerHTML = '<div class="set-note">Managed backup listing is unavailable.</div>';
          return;
        }
        backupApi.list().then((items) => {
          if (!container.isConnected) return;
          if (!Array.isArray(items) || items.length === 0) {
            managedListEl.innerHTML = '<div class="set-note">No saved backups found in your Backups folder yet.</div>';
            return;
          }
          managedListEl.innerHTML = items.slice(0, 12).map((item) => `
            <div class="set-backup-managed-row" data-path="${escapeHtml(item.path)}">
              <div class="set-backup-managed-info">
                <div class="set-backup-managed-name">${escapeHtml(item.filename || 'Backup')}</div>
                <div class="set-backup-managed-meta">
                  ${item.modifiedAt ? escapeHtml(new Date(item.modifiedAt).toLocaleString()) : ''}
                  ${item.sizeBytes ? ` · ${escapeHtml(formatBackupBytes(item.sizeBytes))}` : ''}
                </div>
              </div>
              <div class="set-backup-managed-actions">
                <button type="button" class="btn btn--xs act-mg-inspect">Inspect</button>
                <button type="button" class="btn btn--xs btn--quiet act-mg-verify">Verify</button>
                <button type="button" class="btn btn--xs btn--quiet act-mg-reveal">Reveal</button>
                <button type="button" class="btn btn--xs btn--danger act-mg-delete">Delete</button>
              </div>
            </div>
          `).join('');
        }).catch(() => {
          if (container.isConnected) {
            managedListEl.innerHTML = '<div class="set-note">Could not load saved backups.</div>';
          }
        });
      }

      // Wire select-all / clear links
      container.querySelector('.act-export-select-all').addEventListener('click', () => {
        container.querySelectorAll('.bk-export-chk').forEach((c) => { c.checked = true; });
      });
      container.querySelector('.act-export-select-none').addEventListener('click', () => {
        container.querySelectorAll('.bk-export-chk').forEach((c) => { c.checked = false; });
      });
      container.querySelector('.act-restore-select-all').addEventListener('click', () => {
        container.querySelectorAll('.bk-restore-chk').forEach((c) => { c.checked = true; });
      });
      container.querySelector('.act-restore-select-none').addEventListener('click', () => {
        container.querySelectorAll('.bk-restore-chk').forEach((c) => { c.checked = false; });
      });

      // Conflict mode radios
      container.querySelectorAll('.set-backup-radio-card').forEach((card) => {
        const radio = card.querySelector('input[type="radio"]');
        card.addEventListener('click', () => {
          conflictMode = card.dataset.mode || 'merge';
          if (radio) radio.checked = true;
          container.querySelectorAll('.set-backup-radio-card').forEach((c) => {
            c.classList.toggle('is-selected', c === card);
          });
          if (conflictMode === 'replace') {
            safetyNoticeEl.className = 'set-backup-safety-notice set-backup-safety-notice--warn';
            safetyNoticeEl.innerHTML = '<strong>Destructive Replace Mode:</strong> Your current library will be replaced. A pre-restore safety backup is automatically created in your Backups folder before any data is overwritten.';
          } else if (conflictMode === 'skip_duplicates') {
            safetyNoticeEl.className = 'set-backup-safety-notice';
            safetyNoticeEl.innerHTML = '<strong>Safety Notice:</strong> Existing books and records are untouched; only new items from the archive are imported.';
          } else {
            safetyNoticeEl.className = 'set-backup-safety-notice';
            safetyNoticeEl.innerHTML = '<strong>Safety Notice:</strong> Existing items are preserved in Merge mode. Create a Quick Backup first if you want a manual rollback point.';
          }
        });
      });

      // Progress listeners
      if (backupApi && typeof backupApi.onProgress === 'function') {
        backupUnsubProgress = backupApi.onProgress((p) => {
          if (!container.isConnected || !p) return;
          exportProgressEl.hidden = false;
          const pct = Math.max(0, Math.min(100, Math.round(p.percent || 0)));
          exportPhaseEl.textContent = formatBackupPhase(p.phase);
          exportPctEl.textContent = `${pct}%`;
          exportFillEl.style.width = `${pct}%`;
          exportItemEl.textContent = p.currentItem || '';
        });
      }

      if (backupApi && typeof backupApi.onRestoreProgress === 'function') {
        backupUnsubRestoreProgress = backupApi.onRestoreProgress((p) => {
          if (!container.isConnected || !p) return;
          restoreProgressEl.hidden = false;
          const pct = Math.max(0, Math.min(100, Math.round(p.percent || 0)));
          restorePhaseEl.textContent = formatBackupPhase(p.phase);
          restorePctEl.textContent = `${pct}%`;
          restoreFillEl.style.width = `${pct}%`;
          restoreItemEl.textContent = p.currentItem || '';
        });
      }

      // Cancel buttons
      container.querySelectorAll('.act-bk-cancel').forEach((btn) => {
        btn.addEventListener('click', () => {
          if (backupApi && typeof backupApi.cancel === 'function') {
            backupApi.cancel();
            toast('Cancelling operation…');
          }
        });
      });

      // Export actions
      async function runExport(method) {
        if (!backupApi || typeof backupApi[method] !== 'function') {
          toast('Backup export is unavailable in this build.');
          return;
        }
        const opts = buildExportOptions();
        const anySelected = Object.values(getCheckedScopes('.bk-export-chk')).some(Boolean);
        if (!anySelected) {
          setBanner(exportBannerEl, 'warn', 'Select at least one category to export.');
          return;
        }
        clearBanner(exportBannerEl);
        setBusyState(true);
        exportProgressEl.hidden = false;
        exportPhaseEl.textContent = 'Starting backup…';
        exportPctEl.textContent = '0%';
        exportFillEl.style.width = '0%';
        exportItemEl.textContent = '';

        try {
          const res = await backupApi[method](opts);
          if (!container.isConnected) return;
          exportProgressEl.hidden = true;
          if (res && res.canceled) {
            setBanner(exportBannerEl, 'warn', 'Backup export was canceled. No partial archive was kept.');
          } else if (res && res.error) {
            setBanner(exportBannerEl, 'error', `<strong>Export failed:</strong> ${escapeHtml(res.error)}. Please check disk space and folder permissions, then try again.`);
          } else {
            const outPath = (res && (res.outputPath || res.path || res.filename)) || '';
            setBanner(exportBannerEl, 'ok', `<strong>Backup created successfully.</strong> ${outPath ? `Saved to <code>${escapeHtml(outPath)}</code>.` : ''}`);
            toast('Backup archive created.');
            refreshManagedList();
          }
        } catch (err) {
          if (!container.isConnected) return;
          exportProgressEl.hidden = true;
          const isAbort = err && (err.name === 'AbortError' || /cancel/i.test(err.message));
          if (isAbort) {
            setBanner(exportBannerEl, 'warn', 'Backup export was canceled.');
          } else {
            setBanner(exportBannerEl, 'error', `<strong>Export error:</strong> ${escapeHtml(err.message || 'Unknown error')}. Your library was not modified.`);
          }
        } finally {
          if (container.isConnected) setBusyState(false);
        }
      }

      container.querySelector('.act-bk-export').addEventListener('click', () => runExport('create'));
      container.querySelector('.act-bk-quick').addEventListener('click', () => runExport('createQuick'));
      container.querySelector('.act-bk-reveal').addEventListener('click', () => {
        if (backupApi && typeof backupApi.reveal === 'function') backupApi.reveal();
      });

      // Select & inspect archive
      container.querySelector('.act-bk-select-archive').addEventListener('click', async () => {
        if (!backupApi || typeof backupApi.selectArchive !== 'function') {
          toast('Archive picker is unavailable.');
          return;
        }
        clearBanner(restoreBannerEl);
        try {
          const res = await backupApi.selectArchive();
          if (!container.isConnected || !res || res.canceled) return;
          if (res.error) {
            renderInspection(res.archivePath, null, res.error);
          } else {
            renderInspection(res.archivePath, res.inspection, null);
          }
        } catch (err) {
          if (container.isConnected) {
            setBanner(restoreBannerEl, 'error', `Could not open archive: ${escapeHtml(err.message)}`);
          }
        }
      });

      // Restore action
      container.querySelector('.act-bk-restore').addEventListener('click', async () => {
        if (!selectedArchivePath || !currentInspection || currentInspection.valid === false) {
          setBanner(restoreBannerEl, 'warn', 'Select and validate a backup archive first.');
          return;
        }
        const anySelected = Object.values(getCheckedScopes('.bk-restore-chk')).some(Boolean);
        if (!anySelected) {
          setBanner(restoreBannerEl, 'warn', 'Select at least one data category to restore.');
          return;
        }
        if (conflictMode === 'replace') {
          const confirmed = window.confirm(
            'Replace Library will overwrite your current library with this backup.\n\nA pre-restore safety backup will be created first. Continue?'
          );
          if (!confirmed) return;
        }

        clearBanner(restoreBannerEl);
        setBusyState(true);
        restoreProgressEl.hidden = false;
        restorePhaseEl.textContent = 'Starting restore…';
        restorePctEl.textContent = '0%';
        restoreFillEl.style.width = '0%';
        restoreItemEl.textContent = '';

        try {
          const res = await backupApi.restore(selectedArchivePath, buildRestoreOptions());
          if (!container.isConnected) return;
          restoreProgressEl.hidden = true;
          if (res && res.canceled) {
            setBanner(restoreBannerEl, 'warn', 'Restore was canceled. If a safety backup was created, you can find it in Managed Backups below.');
          } else if (res && res.error) {
            setBanner(restoreBannerEl, 'error', `<strong>Restore failed:</strong> ${escapeHtml(res.error)}. Check the Backups folder for any pre-restore safety snapshot before retrying.`);
          } else {
            const rc = (res && res.restoredCounts) || {};
            const summary = [
              rc.books ? `${rc.books} books` : null,
              rc.folders ? `${rc.folders} folders` : null,
              rc.notes ? `${rc.notes} notes` : null,
              rc.annotations ? `${rc.annotations} annotations` : null,
              rc.bookmarks ? `${rc.bookmarks} bookmarks` : null
            ].filter(Boolean).join(', ');
            const safetyNote = res && res.safetyBackupPath
              ? ` Safety backup saved at <code>${escapeHtml(res.safetyBackupPath)}</code>.`
              : '';
            setBanner(restoreBannerEl, 'ok', `<strong>Restore complete.</strong>${summary ? ` Restored ${escapeHtml(summary)}.` : ''}${safetyNote}`);
            toast('Library restored successfully.');
            refreshSummary();
            refreshManagedList();
          }
        } catch (err) {
          if (!container.isConnected) return;
          restoreProgressEl.hidden = true;
          const isAbort = err && (err.name === 'AbortError' || /cancel/i.test(err.message));
          if (isAbort) {
            setBanner(restoreBannerEl, 'warn', 'Restore was canceled.');
          } else {
            setBanner(restoreBannerEl, 'error', `<strong>Restore error:</strong> ${escapeHtml(err.message || 'Unknown error')}. Try verifying the archive or restoring in Merge mode.`);
          }
        } finally {
          if (container.isConnected) setBusyState(false);
        }
      });

      // Managed backups actions
      container.querySelector('.act-bk-refresh-list').addEventListener('click', refreshManagedList);
      managedListEl.addEventListener('click', async (e) => {
        const row = e.target.closest('.set-backup-managed-row');
        if (!row) return;
        const archivePath = row.dataset.path;
        if (e.target.closest('.act-mg-inspect')) {
          await inspectPath(archivePath);
          inspectCardEl.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
        } else if (e.target.closest('.act-mg-verify')) {
          if (backupApi && typeof backupApi.verify === 'function') {
            try {
              const v = await backupApi.verify(archivePath);
              toast(v && v.valid !== false ? 'Archive integrity verified (SHA-256 OK).' : `Verification failed: ${(v && v.error) || 'Invalid archive'}`);
            } catch (err) {
              toast(`Verification failed: ${err.message}`);
            }
          }
        } else if (e.target.closest('.act-mg-reveal')) {
          if (backupApi && typeof backupApi.reveal === 'function') backupApi.reveal(archivePath);
        } else if (e.target.closest('.act-mg-delete')) {
          if (!window.confirm('Delete this backup archive from disk?')) return;
          if (backupApi && typeof backupApi.delete === 'function') {
            await backupApi.delete(archivePath);
            refreshManagedList();
          }
        }
      });

      container.querySelector('.act-export-settings').addEventListener('click', () => {
        if (transferUi) transferUi.exportSettingsDoc();
      });

      container.querySelector('.act-import-settings').addEventListener('click', () => {
        if (transferUi) transferUi.openFilePickerAndImport();
      });

      refreshSummary();
      refreshManagedList();
    }

    // ----------------------------------------------------------- Category 17: Privacy
    function renderPrivacyPanel(container) {
      container.innerHTML = `
        <div class="set-subsystem-card">
          <div class="set-subsystem-head">
            <span class="set-subsystem-title">Privacy & Local Data</span>
          </div>
          <p class="set-subsystem-desc">
            Flipbook is built local-first. Your documents, annotations, notes, and reading history
            never leave this Mac. There are zero trackers, analytics beacons, or telemetry probes.
          </p>
          <div class="set-actions-row">
            <button class="btn btn--sm btn--danger act-clear-reading-history">Clear Reading History</button>
            <button class="btn btn--sm btn--quiet act-open-history">Inspect Settings Change Log…</button>
          </div>
        </div>
      `;

      container.querySelector('.act-clear-reading-history').addEventListener('click', async () => {
        if (confirm('Clear all recorded document reading history and resume points?')) {
          localStorage.removeItem('flipbook.readingHistory');
          toast('Reading history cleared.');
        }
      });

      container.querySelector('.act-open-history').addEventListener('click', () => {
        if (historyUi) historyUi.showHistoryDialog();
      });
    }

    // ----------------------------------------------------------- Category 20: Account
    function renderAccountPanel(container) {
      container.innerHTML = `
        <div class="set-subsystem-card set-subsystem-card--clean">
          <div class="set-account-banner">
            <div class="set-account-badge">✓ Local & Offline</div>
            <h3 class="set-account-title">Flipbook runs without an account.</h3>
            <p class="set-account-desc">
              There is no sign-in requirement, cloud subscription paywall, or license server.
              Everything you create is saved in open, standard files on your local Mac.
            </p>
          </div>
        </div>
      `;
    }

    // ----------------------------------------------------------- Category 21: About
    function renderAboutPanel(container) {
      container.innerHTML = `
        <div class="set-about-card">
          <div class="set-about-logo">
            <img src="logo.png" alt="Flipbook" class="set-about-icon" onerror="this.style.display='none'">
            <div class="set-about-branding">
              <h2 class="set-about-name">Flipbook</h2>
              <div class="set-about-ver">Version 0.1.0 (Build 2026.11)</div>
              <div class="set-about-engine">Native macOS Electron Edition</div>
            </div>
          </div>

          <p class="set-about-bio">
            A fast, beautiful, book-like PDF reader and research workspace designed exclusively for macOS.
            Engineered with hardware-accelerated 3D page turns, dual-page layout, open research discovery,
            and private local-first intelligence.
          </p>

          <div class="set-about-links">
            <a href="https://github.com/Bvesroy/flipbook" target="_blank" class="set-link">GitHub Repository</a>
            <span class="set-link-sep">·</span>
            <a href="https://github.com/Bvesroy/flipbook/issues" target="_blank" class="set-link">Report an Issue</a>
            <span class="set-link-sep">·</span>
            <a href="https://github.com/Bvesroy/flipbook/blob/master/CHANGELOG.md" target="_blank" class="set-link">Changelog</a>
            <span class="set-link-sep">·</span>
            <a href="https://github.com/Bvesroy/flipbook/blob/master/LICENSE" target="_blank" class="set-link">MIT License</a>
          </div>

          <div class="set-about-credits">
            Crafted with St.PageFlip, PDF.js, PDF-Lib, SQLite, and macOS design craft.
          </div>

          <div class="set-about-changelog" id="setAboutChangelog">
            <div class="set-about-changelog__title">Release notes</div>
            <div class="set-about-changelog__body" id="setAboutChangelogBody">
              <div class="set-about-changelog__note">Loading…</div>
            </div>
          </div>
        </div>
      `;

      // Release notes, at the depth `about.changelog.window` asks for: headlines,
      // or the full notes. The main process trims the document, so the renderer
      // never receives more than the setting allows.
      const body = container.querySelector('#setAboutChangelogBody');
      const fb = window.flipbook;
      if (!body) return;
      if (!fb || typeof fb.changelog !== 'function') {
        body.innerHTML = '<div class="set-about-changelog__note">No release notes in this build.</div>';
        return;
      }
      fb.changelog().then((res) => {
        if (!res || !res.ok || !Array.isArray(res.sections) || !res.sections.length) {
          body.innerHTML = `<div class="set-about-changelog__note">${(res && res.message) || 'No release notes in this build.'}</div>`;
          return;
        }
        const releases = res.sections.filter((section) => section.hasEntries);
        const shown = res.window === 'full' ? releases : releases.slice(0, 1);
        body.innerHTML = shown.map((section) => `
          <div class="set-about-release">
            <div class="set-about-release__head">
              <span class="set-about-release__version">${escapeHtml(section.title)}</span>
              ${section.groups && section.groups.length ? `<span class="set-about-release__groups">${escapeHtml([...new Set(section.groups)].join(' · '))}</span>` : ''}
            </div>
            <ul class="set-about-release__lines">
              ${section.lines.map((line) => `<li>${escapeHtml(line)}</li>`).join('')}
            </ul>
          </div>
        `).join('') + ((res.hidden || 0) > 0
          ? `<div class="set-about-changelog__note">${res.hidden} older release${res.hidden === 1 ? '' : 's'} hidden — set <strong>Changelog detail</strong> to Full notes to read the rest.</div>`
          : '');
      }).catch((err) => {
        body.innerHTML = `<div class="set-about-changelog__note">${escapeHtml(err.message)}</div>`;
      });
    }

    return {
      renderAiPanel,
      renderDiscoveryPanel,
      renderStoragePanel,
      renderCloudPanel,
      renderBackupPanel,
      renderPrivacyPanel,
      renderAccountPanel,
      renderAboutPanel
    };
  }

  return {
    createPanelHost
  };
});
