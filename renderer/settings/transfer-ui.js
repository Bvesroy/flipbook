/* ============================================================================
   Flipbook Settings — Transfer & Backup UI.

   Provides:
   - Versioned JSON settings & profile export (with credential scrubbing)
   - Two-phase import with preview, conflict reporting and rollback protection
   - Deep-linking to full application backup (.flipbookbackup)
   ========================================================================== */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) {
    root.FlipbookSettings = root.FlipbookSettings || {};
    root.FlipbookSettings.transferUi = api;
  }
})(typeof window !== 'undefined' ? window : globalThis, function () {
  'use strict';

  function createTransferUi({ store, transfer, toast = () => {} } = {}) {
    function exportSettingsDoc(options = {}) {
      if (!transfer) return;
      const text = transfer.serialize(options);
      const blob = new Blob([text], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `flipbook-settings-${new Date().toISOString().slice(0, 10)}.json`;
      a.click();
      URL.revokeObjectURL(url);
      toast('Exported settings file successfully.');
    }

    function showImportPreviewDialog(jsonText, onApplied) {
      if (!transfer) return;
      const parsed = transfer.preview(jsonText);
      if (!parsed.ok) {
        alert(parsed.error || 'The selected file is not a valid Flipbook settings backup.');
        return;
      }

      const overlay = document.createElement('div');
      overlay.className = 'set-modal-scrim';

      const modal = document.createElement('div');
      modal.className = 'set-modal set-modal--import-preview';

      const count = Object.keys(parsed.values || {}).length;
      const conflicts = parsed.changed || [];
      const profilesCount = (parsed.document && parsed.document.profiles) ? parsed.document.profiles.length : 0;

      modal.innerHTML = `
        <div class="set-modal__header">
          <h3 class="set-modal__title">Import Settings Preview</h3>
          <button class="set-modal__close-btn" aria-label="Close">&times;</button>
        </div>
        <div class="set-modal__body">
          <div class="set-import-summary">
            <div>Backup Version: <strong>v${parsed.document.version || 1}</strong></div>
            <div>Exported: <strong>${parsed.document.exportedAt ? new Date(parsed.document.exportedAt).toLocaleString() : 'Unknown'}</strong></div>
            <div>Valid Settings to Apply: <strong>${count}</strong></div>
            <div>Profiles to Import: <strong>${profilesCount}</strong></div>
          </div>

          ${conflicts.length ? `
            <div class="set-conflict-warning">
              <strong>${conflicts.length} Settings Will Be Overwritten:</strong>
              <div class="set-conflict-list">
                ${conflicts.slice(0, 8).map(c => `
                  <div class="set-conflict-item">
                    <span>${c.title || c.id}</span>: <code>${String(c.current)}</code> → <code>${String(c.incoming)}</code>
                  </div>
                `).join('')}
                ${conflicts.length > 8 ? `<div>…and ${conflicts.length - 8} more.</div>` : ''}
              </div>
            </div>
          ` : `
            <div class="set-no-conflicts">All settings in this file are compatible and ready to import.</div>
          `}

          <div class="set-import-options">
            <label class="set-check-label">
              <input type="checkbox" id="chkImportSettings" checked> Import Preferences (${count} settings)
            </label>
            <label class="set-check-label">
              <input type="checkbox" id="chkImportProfiles" checked> Import Custom Profiles (${(parsed.plan.profiles || []).length})
            </label>
          </div>
        </div>
        <div class="set-modal__footer">
          <button class="btn btn--quiet act-cancel-import">Cancel</button>
          <button class="btn btn--primary act-confirm-import">Apply Import with Rollback Safety</button>
        </div>
      `;

      function close() {
        overlay.remove();
      }

      modal.querySelector('.set-modal__close-btn').addEventListener('click', close);
      modal.querySelector('.act-cancel-import').addEventListener('click', close);

      modal.querySelector('.act-confirm-import').addEventListener('click', () => {
        const importSettings = modal.querySelector('#chkImportSettings').checked;
        const importProfiles = modal.querySelector('#chkImportProfiles').checked;

        const res = transfer.apply(parsed, {
          sections: {
            settings: importSettings,
            profiles: importProfiles
          }
        });

        if (res.ok) {
          close();
          const appliedCount = (res.applied && res.applied.settings) || 0;
          toast(`Settings imported successfully! (${appliedCount} updated)`);
          if (onApplied) onApplied(res);
        } else {
          alert((res.errors && res.errors[0] && res.errors[0].error) || res.error || 'Import failed.');
        }
      });

      overlay.appendChild(modal);
      document.body.appendChild(overlay);
    }

    function openFilePickerAndImport(onApplied) {
      const input = document.createElement('input');
      input.type = 'file';
      input.accept = '.json,application/json';
      input.addEventListener('change', () => {
        const file = input.files && input.files[0];
        if (!file) return;
        const reader = new FileReader();
        reader.onload = (e) => {
          showImportPreviewDialog(e.target.result, onApplied);
        };
        reader.readAsText(file);
      });
      input.click();
    }

    return {
      exportSettingsDoc,
      showImportPreviewDialog,
      openFilePickerAndImport
    };
  }

  return {
    createTransferUi
  };
});
