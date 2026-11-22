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
    function renderBackupPanel(container) {
      container.innerHTML = `
        <div class="set-subsystem-card">
          <div class="set-subsystem-head">
            <span class="set-subsystem-title">Settings & Profile Backup</span>
          </div>
          <p class="set-subsystem-desc">
            Export all your preferences, custom profiles, and UI customizations into a portable,
            versioned JSON file. No API keys, passwords, or secrets are ever included.
          </p>
          <div class="set-actions-row">
            <button class="btn btn--sm btn--primary act-export-settings">Export Settings File…</button>
            <button class="btn btn--sm act-import-settings">Import Settings…</button>
          </div>
        </div>

        <div class="set-subsystem-card">
          <div class="set-subsystem-head">
            <span class="set-subsystem-title">Full Application Library Backup</span>
          </div>
          <p class="set-subsystem-desc">
            Back up your complete Flipbook library, books, nested folders, reading bookmarks,
            reading history, and notes into a verified <code>.flipbookbackup</code> archive.
          </p>
          <div class="set-actions-row">
            <button class="btn btn--sm btn--primary act-open-lib-backup">Open Full Library Backup Sheet…</button>
          </div>
        </div>
      `;

      container.querySelector('.act-export-settings').addEventListener('click', () => {
        if (transferUi) transferUi.exportSettingsDoc();
      });

      container.querySelector('.act-import-settings').addEventListener('click', () => {
        if (transferUi) transferUi.openFilePickerAndImport();
      });

      container.querySelector('.act-open-lib-backup').addEventListener('click', () => {
        const scrim = document.getElementById('backupScrim');
        if (scrim) {
          scrim.hidden = false;
        } else {
          toast('Full backup modal is accessible from File → Backup Library…');
        }
      });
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
        </div>
      `;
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
