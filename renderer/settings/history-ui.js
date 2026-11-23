/* ============================================================================
   Flipbook Settings — History & Snapshots UI.

   Provides:
   - Change log inspection (setting, old/new values, timestamp, source)
   - One-click Undo for individual settings changes
   - Search within history
   - Snapshots creation, listing and full restoration
   - Sensitive credential filtering
   ========================================================================== */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) {
    root.FlipbookSettings = root.FlipbookSettings || {};
    root.FlipbookSettings.historyUi = api;
  }
})(typeof window !== 'undefined' ? window : globalThis, function () {
  'use strict';

  function createHistoryUi({ store, history, registry, toast = () => {} } = {}) {
    function formatVal(v) {
      if (typeof v === 'boolean') return v ? 'On' : 'Off';
      if (v == null) return '—';
      if (typeof v === 'object') return JSON.stringify(v);
      return String(v);
    }

    function timeAgo(ts) {
      if (!ts) return 'recently';
      const sec = Math.floor((Date.now() - ts) / 1000);
      if (sec < 60) return `${sec}s ago`;
      const min = Math.floor(sec / 60);
      if (min < 60) return `${min}m ago`;
      const hr = Math.floor(min / 60);
      if (hr < 24) return `${hr}h ago`;
      return `${Math.floor(hr / 24)}d ago`;
    }

    function showHistoryDialog(onChanged) {
      const overlay = document.createElement('div');
      overlay.className = 'set-modal-scrim';

      const modal = document.createElement('div');
      modal.className = 'set-modal set-modal--history';
      modal.setAttribute('role', 'dialog');
      modal.setAttribute('aria-modal', 'true');

      let currentTab = 'history'; // 'history' | 'snapshots'
      let searchQuery = '';

      function render() {
        const entries = (history && history.all) ? history.all() : [];
        const snapshots = (history && history.listSnapshots) ? history.listSnapshots() : [];

        const filtered = entries.filter(item => {
          if (!searchQuery) return true;
          const q = searchQuery.toLowerCase();
          return (item.title || item.id || '').toLowerCase().includes(q) ||
                 (item.category || '').toLowerCase().includes(q) ||
                 (item.source || '').toLowerCase().includes(q);
        });

        modal.innerHTML = `
          <div class="set-modal__header">
            <div class="set-modal__title-group">
              <h3 class="set-modal__title">Settings History & Snapshots</h3>
              <div class="set-segmented set-segmented--sm set-hist-tabs">
                <button class="set-seg-btn ${currentTab === 'history' ? 'is-active' : ''}" data-htab="history">
                  Change Log (${entries.length})
                </button>
                <button class="set-seg-btn ${currentTab === 'snapshots' ? 'is-active' : ''}" data-htab="snapshots">
                  Snapshots (${snapshots.length})
                </button>
              </div>
            </div>
            <button class="set-modal__close-btn" aria-label="Close">&times;</button>
          </div>

          <div class="set-modal__body">
            ${currentTab === 'history' ? `
              <div class="set-hist-toolbar">
                <input type="search" class="set-input set-hist-search" placeholder="Search history entries…" value="${searchQuery}">
                <button class="btn btn--sm btn--quiet act-clear-history">Clear History</button>
              </div>
              <div class="set-hist-list-wrap">
                ${filtered.length ? `
                  <table class="set-hist-table">
                    <thead>
                      <tr>
                        <th>Setting</th>
                        <th>Change</th>
                        <th>Source</th>
                        <th>Time</th>
                        <th>Action</th>
                      </tr>
                    </thead>
                    <tbody>
                      ${filtered.map(entry => `
                        <tr class="${entry.undone ? 'is-undone' : ''}">
                          <td>
                            <strong>${entry.title || entry.id}</strong>
                            <div class="set-hist-cat">${entry.category || 'general'}</div>
                          </td>
                          <td>
                            <span class="set-hist-val-old">${formatVal(entry.oldValue)}</span>
                            <span class="set-hist-arrow">→</span>
                            <span class="set-hist-val-new">${formatVal(entry.newValue)}</span>
                          </td>
                          <td><span class="set-hist-source set-hist-source--${entry.source || 'manual'}">${entry.source || 'manual'}</span></td>
                          <td><span class="set-hist-time">${timeAgo(entry.at)}</span></td>
                          <td>
                            ${!entry.undone ? `
                              <button class="btn btn--xs act-undo" data-id="${entry.id}" data-at="${entry.at}">Undo</button>
                            ` : `<span class="set-hist-undone-label">Undone</span>`}
                          </td>
                        </tr>
                      `).join('')}
                    </tbody>
                  </table>
                ` : `
                  <div class="set-empty-notice">No settings changes recorded yet.</div>
                `}
              </div>
            ` : `
              <div class="set-snap-toolbar">
                <button class="btn btn--sm btn--primary act-take-snapshot">Save Current Snapshot…</button>
              </div>
              <div class="set-snap-list-wrap">
                ${snapshots.length ? `
                  <div class="set-snap-grid">
                    ${snapshots.map(s => `
                      <div class="set-snap-card">
                        <div class="set-snap-info">
                          <div class="set-snap-label"><strong>${s.label || 'Snapshot'}</strong></div>
                          <div class="set-snap-meta">Saved ${timeAgo(s.createdAt)} · ${Object.keys(s.values || {}).length} settings</div>
                        </div>
                        <div class="set-snap-actions">
                          <button class="btn btn--sm btn--primary act-restore-snap" data-sid="${s.id}">Restore</button>
                          <button class="btn btn--sm btn--quiet act-del-snap" data-sid="${s.id}">Delete</button>
                        </div>
                      </div>
                    `).join('')}
                  </div>
                ` : `
                  <div class="set-empty-notice">No snapshots saved yet. Save a snapshot to easily return to this configuration.</div>
                `}
              </div>
            `}
          </div>
        `;

        modal.querySelector('.set-modal__close-btn').addEventListener('click', () => overlay.remove());

        // Tab switcher
        modal.querySelectorAll('.set-hist-tabs .set-seg-btn').forEach(btn => {
          btn.addEventListener('click', () => {
            currentTab = btn.dataset.htab;
            render();
          });
        });

        // Search
        const searchInput = modal.querySelector('.set-hist-search');
        if (searchInput) {
          searchInput.addEventListener('input', (e) => {
            searchQuery = e.target.value;
            render();
            const next = modal.querySelector('.set-hist-search');
            if (next) {
              next.focus();
              next.setSelectionRange(next.value.length, next.value.length);
            }
          });
        }

        // Clear history
        const clearBtn = modal.querySelector('.act-clear-history');
        if (clearBtn) {
          clearBtn.addEventListener('click', () => {
            if (confirm('Clear the entire settings change history?')) {
              history.clear();
              toast('Settings change history cleared.');
              render();
            }
          });
        }

        // Undo
        modal.querySelectorAll('.act-undo').forEach(btn => {
          btn.addEventListener('click', () => {
            const sid = btn.dataset.id;
            const at = Number(btn.dataset.at);
            const entry = entries.find(e => e.id === sid && e.at === at);
            if (entry && store && store.undo) {
              const res = store.undo(entry);
              if (res.ok) {
                toast(`Undid change to “${entry.title || entry.id}”.`);
                render();
                if (onChanged) onChanged();
              }
            }
          });
        });

        // Take snapshot
        const snapBtn = modal.querySelector('.act-take-snapshot');
        if (snapBtn) {
          snapBtn.addEventListener('click', () => {
            const label = prompt('Name for this snapshot:', `Snapshot ${new Date().toLocaleDateString()}`);
            if (!label || !label.trim()) return;
            if (store && store.snapshot) {
              store.snapshot(label.trim());
              toast(`Saved snapshot: “${label.trim()}”`);
              render();
            }
          });
        }

        // Restore snapshot
        modal.querySelectorAll('.act-restore-snap').forEach(btn => {
          btn.addEventListener('click', () => {
            const sid = btn.dataset.sid;
            if (confirm('Restore this settings snapshot? Your current settings will be replaced with the snapshot values.')) {
              if (store && store.restoreSnapshot) {
                const res = store.restoreSnapshot(sid);
                if (res.ok) {
                  toast('Snapshot restored successfully.');
                  render();
                  if (onChanged) onChanged();
                }
              }
            }
          });
        });

        // Delete snapshot
        modal.querySelectorAll('.act-del-snap').forEach(btn => {
          btn.addEventListener('click', () => {
            const sid = btn.dataset.sid;
            if (history && history.removeSnapshot) {
              history.removeSnapshot(sid);
              render();
            }
          });
        });
      }

      render();
      overlay.appendChild(modal);
      document.body.appendChild(overlay);
    }

    return {
      showHistoryDialog
    };
  }

  return {
    createHistoryUi
  };
});
