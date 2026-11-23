/* ============================================================================
   Flipbook Settings — Profiles UI.

   UI for switching profiles (Study, Research, Reading, Journal + Custom),
   creating, editing, duplicating, deleting custom profiles, previewing diffs
   before applying, and importing/exporting profiles.
   ========================================================================== */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) {
    root.FlipbookSettings = root.FlipbookSettings || {};
    root.FlipbookSettings.profilesUi = api;
  }
})(typeof window !== 'undefined' ? window : globalThis, function () {
  'use strict';

  function createProfilesUi({ store, profiles, registry, toast = () => {} } = {}) {
    function getActiveProfile() {
      if (!profiles) return { id: 'reading', name: 'Reading', icon: 'bookopen' };
      return profiles.active ? profiles.active() : profiles.get('reading');
    }

    // ----------------------------------------------------------- Diff Confirmation
    function showProfileSwitchConfirmation(profileId, onConfirm) {
      const profile = profiles.get(profileId);
      if (!profile) return;
      const diffList = profiles.diff(profileId);

      // If no changes, apply immediately without prompting
      if (!diffList.length) {
        onConfirm();
        return;
      }

      const overlay = document.createElement('div');
      overlay.className = 'set-modal-scrim';

      const modal = document.createElement('div');
      modal.className = 'set-modal set-modal--profile-diff';
      modal.setAttribute('role', 'dialog');
      modal.setAttribute('aria-modal', 'true');

      modal.innerHTML = `
        <div class="set-modal__header">
          <div class="set-modal__title-group">
            <span class="set-modal__badge">Profile Switch</span>
            <h3 class="set-modal__title">Switch to “${profile.name}”?</h3>
          </div>
          <button class="set-modal__close-btn" aria-label="Close">&times;</button>
        </div>
        <div class="set-modal__body">
          <p class="set-modal__desc">${profile.description || ''}</p>
          <div class="set-diff-table-wrap">
            <table class="set-diff-table">
              <thead>
                <tr>
                  <th>Setting</th>
                  <th>Current Value</th>
                  <th>New Value</th>
                </tr>
              </thead>
              <tbody>
                ${diffList.map(item => `
                  <tr>
                    <td class="set-diff-title">
                      <strong>${item.title}</strong>
                      <div class="set-diff-cat">${item.categoryTitle}</div>
                    </td>
                    <td class="set-diff-old"><code>${formatVal(item.oldValue)}</code></td>
                    <td class="set-diff-new"><code>${formatVal(item.newValue)}</code></td>
                  </tr>
                `).join('')}
              </tbody>
            </table>
          </div>
          <p class="set-diff-note">Settings not listed above will remain unchanged.</p>
        </div>
        <div class="set-modal__footer">
          <button class="btn btn--quiet set-diff-cancel">Cancel</button>
          <button class="btn btn--primary set-diff-confirm">Apply ${profile.name}</button>
        </div>
      `;

      function close() {
        overlay.remove();
      }

      modal.querySelector('.set-modal__close-btn').addEventListener('click', close);
      modal.querySelector('.set-diff-cancel').addEventListener('click', close);
      overlay.addEventListener('click', (e) => { if (e.target === overlay) close(); });

      modal.querySelector('.set-diff-confirm').addEventListener('click', () => {
        close();
        onConfirm();
      });

      overlay.appendChild(modal);
      document.body.appendChild(overlay);
    }

    function formatVal(v) {
      if (typeof v === 'boolean') return v ? 'On' : 'Off';
      if (v == null) return '—';
      if (typeof v === 'object') return JSON.stringify(v);
      return String(v);
    }

    // ----------------------------------------------------------- Manage Dialog
    function showManageProfilesDialog(onChanged) {
      const overlay = document.createElement('div');
      overlay.className = 'set-modal-scrim';

      const modal = document.createElement('div');
      modal.className = 'set-modal set-modal--profiles-mgr';

      function renderContent() {
        const list = profiles.all();
        const active = getActiveProfile();

        modal.innerHTML = `
          <div class="set-modal__header">
            <h3 class="set-modal__title">Settings Profiles</h3>
            <button class="set-modal__close-btn" aria-label="Close">&times;</button>
          </div>
          <div class="set-modal__body">
            <div class="set-profiles-grid">
              ${list.map(p => `
                <div class="set-prof-card ${p.id === active.id ? 'is-active' : ''}" data-pid="${p.id}">
                  <div class="set-prof-card__top">
                    <span class="set-prof-card__icon" data-icon="${p.icon || 'bookopen'}"></span>
                    <div class="set-prof-card__info">
                      <div class="set-prof-card__name">
                        ${p.name}
                        ${p.builtin ? '<span class="set-tag-builtin">Built-in</span>' : '<span class="set-tag-custom">Custom</span>'}
                        ${p.id === active.id ? '<span class="set-tag-active">Active</span>' : ''}
                      </div>
                      <div class="set-prof-card__desc">${p.description || ''}</div>
                    </div>
                  </div>
                  <div class="set-prof-card__actions">
                    ${p.id !== active.id ? `<button class="btn btn--sm btn--primary act-apply" data-pid="${p.id}">Apply</button>` : ''}
                    <button class="btn btn--sm btn--quiet act-dup" data-pid="${p.id}">Duplicate</button>
                    ${!p.builtin ? `<button class="btn btn--sm btn--danger act-del" data-pid="${p.id}">Delete</button>` : ''}
                  </div>
                </div>
              `).join('')}
            </div>
            <div class="set-prof-footer-actions">
              <button class="btn btn--sm act-create-from-curr">Save Current Settings as New Profile…</button>
              <button class="btn btn--sm btn--quiet act-export-profs">Export Profiles</button>
            </div>
          </div>
        `;

        if (window.FB && window.FB.icons) {
          modal.querySelectorAll('[data-icon]').forEach(el => {
            const svg = window.FB.icons[el.dataset.icon];
            if (svg) el.innerHTML = svg;
          });
        }

        modal.querySelector('.set-modal__close-btn').addEventListener('click', () => overlay.remove());

        // Handlers
        modal.querySelectorAll('.act-apply').forEach(b => {
          b.addEventListener('click', () => {
            const pid = b.dataset.pid;
            overlay.remove();
            showProfileSwitchConfirmation(pid, () => {
              profiles.apply(pid);
              toast(`Switched to profile: ${profiles.get(pid).name}`);
              if (onChanged) onChanged();
            });
          });
        });

        modal.querySelectorAll('.act-dup').forEach(b => {
          b.addEventListener('click', () => {
            const pid = b.dataset.pid;
            const res = profiles.duplicate(pid);
            if (res.ok) {
              toast(`Created duplicate: ${res.profile.name}`);
              renderContent();
              if (onChanged) onChanged();
            }
          });
        });

        modal.querySelectorAll('.act-del').forEach(b => {
          b.addEventListener('click', () => {
            const pid = b.dataset.pid;
            if (confirm(`Delete custom profile "${profiles.get(pid).name}"?`)) {
              profiles.remove(pid);
              renderContent();
              if (onChanged) onChanged();
            }
          });
        });

        modal.querySelector('.act-create-from-curr').addEventListener('click', () => {
          const name = prompt('Name for new profile:');
          if (!name || !name.trim()) return;
          const res = profiles.create({
            name: name.trim(),
            description: `Saved from current settings on ${new Date().toLocaleDateString()}`,
            values: store.getAll()
          });
          if (res.ok) {
            toast(`Created profile: ${res.profile.name}`);
            renderContent();
            if (onChanged) onChanged();
          } else {
            alert(res.error || 'Failed to create profile.');
          }
        });

        modal.querySelector('.act-export-profs').addEventListener('click', () => {
          const doc = profiles.exportAll();
          const blob = new Blob([JSON.stringify(doc, null, 2)], { type: 'application/json' });
          const url = URL.createObjectURL(blob);
          const a = document.createElement('a');
          a.href = url;
          a.download = `flipbook-profiles-${new Date().toISOString().slice(0, 10)}.json`;
          a.click();
          URL.revokeObjectURL(url);
        });
      }

      renderContent();
      overlay.appendChild(modal);
      document.body.appendChild(overlay);
    }

    return {
      getActiveProfile,
      showProfileSwitchConfirmation,
      showManageProfilesDialog
    };
  }

  return {
    createProfilesUi
  };
});
