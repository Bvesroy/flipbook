/* ============================================================================
   Flipbook Settings — Keyboard Shortcuts Manager.

   Provides:
   - Searchable, categorized shortcut reference
   - Interactive accelerator recording
   - Real-time conflict detection
   - Reset to default shortcuts
   - Shortcut export
   ========================================================================== */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) {
    root.FlipbookSettings = root.FlipbookSettings || {};
    root.FlipbookSettings.shortcutsUi = api;
  }
})(typeof window !== 'undefined' ? window : globalThis, function () {
  'use strict';

  const DEFAULT_SHORTCUTS = [
    { id: 'open_book', name: 'Open Document', accelerator: '⌘O', category: 'File', description: 'Open a PDF file in reader' },
    { id: 'import_files', name: 'Import to Library', accelerator: '⌘I', category: 'File', description: 'Add books or documents to your library' },
    { id: 'close_tab', name: 'Close Tab', accelerator: '⌘W', category: 'Tabs', description: 'Close active document or workspace tab' },
    { id: 'settings', name: 'Settings', accelerator: '⌘,', category: 'Application', description: 'Open settings ecosystem' },
    { id: 'find', name: 'Search Settings / Library', accelerator: '⌘F', category: 'Navigation', description: 'Focus search bar' },
    { id: 'sidebar', name: 'Toggle Sidebar', accelerator: '⌘S', category: 'View', description: 'Show or hide the library navigation sidebar' },
    { id: 'flip_next', name: 'Next Page', accelerator: '→', category: 'Reader', description: 'Turn to the next page' },
    { id: 'flip_prev', name: 'Previous Page', accelerator: '←', category: 'Reader', description: 'Turn to the previous page' },
    { id: 'zoom_in', name: 'Zoom In', accelerator: '⌘+', category: 'Reader', description: 'Increase reading zoom' },
    { id: 'zoom_out', name: 'Zoom Out', accelerator: '⌘-', category: 'Reader', description: 'Decrease reading zoom' },
    { id: 'zoom_reset', name: 'Actual Size', accelerator: '⌘0', category: 'Reader', description: 'Reset reading zoom to 100%' },
    { id: 'fullscreen', name: 'Toggle Full Screen', accelerator: '⌃⌘F', category: 'View', description: 'Enter or exit macOS full screen' },
    { id: 'ai_assistant', name: 'AI Assistant', accelerator: '⇧⌘A', category: 'AI', description: 'Open AI reading sidecar panel' },
    { id: 'annotate', name: 'Annotation Tools', accelerator: '⇧⌘N', category: 'Tools', description: 'Show or hide reader annotation toolbar' },
    { id: 'research', name: 'Research Workspace', accelerator: '⇧⌘R', category: 'Research', description: 'Open research papers discovery panel' }
  ];

  function createShortcutsManager({ store, persistence, toast = () => {} } = {}) {
    const key = (persistence && persistence.keys) ? persistence.keys.shortcuts : 'flipbook.settings.shortcuts.v1';
    let customShortcuts = (persistence && persistence.read) ? (persistence.read(key, null) || {}) : {};

    function getShortcuts() {
      return DEFAULT_SHORTCUTS.map(sc => ({
        ...sc,
        accelerator: customShortcuts[sc.id] || sc.accelerator,
        isCustom: Boolean(customShortcuts[sc.id] && customShortcuts[sc.id] !== sc.accelerator)
      }));
    }

    function checkConflict(id, newAccel) {
      if (!newAccel) return null;
      const normalized = newAccel.trim().toLowerCase();
      const existing = getShortcuts().find(s => s.id !== id && s.accelerator.trim().toLowerCase() === normalized);
      return existing || null;
    }

    function setShortcut(id, newAccel) {
      const conflict = checkConflict(id, newAccel);
      if (conflict) {
        return { ok: false, conflict, error: `Already assigned to “${conflict.name}”` };
      }
      customShortcuts[id] = newAccel;
      if (persistence && persistence.write) {
        void persistence.write(key, customShortcuts);
      }
      return { ok: true };
    }

    function resetAll() {
      customShortcuts = {};
      if (persistence && persistence.remove) {
        persistence.remove(key);
      }
    }

    function render(container) {
      if (!container) return;

      let filterCategory = 'all';
      let searchQuery = '';

      function draw() {
        const list = getShortcuts();
        const categories = ['all', ...new Set(list.map(s => s.category))];

        const filtered = list.filter(sc => {
          if (filterCategory !== 'all' && sc.category !== filterCategory) return false;
          if (searchQuery) {
            const q = searchQuery.toLowerCase();
            return sc.name.toLowerCase().includes(q) || sc.description.toLowerCase().includes(q) || sc.accelerator.toLowerCase().includes(q);
          }
          return true;
        });

        container.innerHTML = `
          <div class="set-shortcuts-ui">
            <div class="set-shortcuts-toolbar">
              <input type="search" class="set-input set-shortcuts-search" placeholder="Search shortcuts (e.g. zoom, page, ⌘O)…" value="${searchQuery}">
              <div class="set-segmented set-shortcuts-filter">
                ${categories.map(c => `
                  <button class="set-seg-btn ${filterCategory === c ? 'is-active' : ''}" data-cat="${c}">
                    ${c.charAt(0).toUpperCase() + c.slice(1)}
                  </button>
                `).join('')}
              </div>
              <div class="set-shortcuts-actions">
                <button class="btn btn--sm btn--quiet act-reset-shortcuts">Reset Defaults</button>
                <button class="btn btn--sm btn--quiet act-export-shortcuts">Export</button>
              </div>
            </div>

            <div class="set-shortcuts-table-wrap">
              <table class="set-shortcuts-table">
                <thead>
                  <tr>
                    <th>Action</th>
                    <th>Category</th>
                    <th>Shortcut</th>
                    <th>Assign</th>
                  </tr>
                </thead>
                <tbody>
                  ${filtered.length ? filtered.map(sc => `
                    <tr data-scid="${sc.id}">
                      <td>
                        <div class="set-sc-name">${sc.name}</div>
                        <div class="set-sc-desc">${sc.description}</div>
                      </td>
                      <td><span class="set-sc-cat-badge">${sc.category}</span></td>
                      <td>
                        <kbd class="set-kbd ${sc.isCustom ? 'is-custom' : ''}">${sc.accelerator}</kbd>
                      </td>
                      <td>
                        <button class="btn btn--xs act-record-key" data-scid="${sc.id}">Record Key…</button>
                      </td>
                    </tr>
                  `).join('') : `
                    <tr><td colspan="4" class="set-empty-row">No shortcuts match your filter.</td></tr>
                  `}
                </tbody>
              </table>
            </div>
          </div>
        `;

        // Search input
        const searchInput = container.querySelector('.set-shortcuts-search');
        searchInput.addEventListener('input', (e) => {
          searchQuery = e.target.value;
          draw();
          const nextInput = container.querySelector('.set-shortcuts-search');
          if (nextInput) {
            nextInput.focus();
            nextInput.setSelectionRange(nextInput.value.length, nextInput.value.length);
          }
        });

        // Filter buttons
        container.querySelectorAll('.set-shortcuts-filter .set-seg-btn').forEach(btn => {
          btn.addEventListener('click', () => {
            filterCategory = btn.dataset.cat;
            draw();
          });
        });

        // Record key button
        container.querySelectorAll('.act-record-key').forEach(btn => {
          btn.addEventListener('click', () => {
            const scid = btn.dataset.scid;
            recordKeyFor(scid, btn);
          });
        });

        // Reset
        container.querySelector('.act-reset-shortcuts').addEventListener('click', () => {
          if (confirm('Reset all keyboard shortcuts to system defaults?')) {
            resetAll();
            toast('Shortcuts reset to defaults.');
            draw();
          }
        });

        // Export
        container.querySelector('.act-export-shortcuts').addEventListener('click', () => {
          const doc = { shortcuts: getShortcuts(), exportedAt: new Date().toISOString() };
          const blob = new Blob([JSON.stringify(doc, null, 2)], { type: 'application/json' });
          const url = URL.createObjectURL(blob);
          const a = document.createElement('a');
          a.href = url;
          a.download = `flipbook-shortcuts-${new Date().toISOString().slice(0, 10)}.json`;
          a.click();
          URL.revokeObjectURL(url);
        });
      }

      function recordKeyFor(id, btnEl) {
        const sc = getShortcuts().find(s => s.id === id);
        if (!sc) return;

        btnEl.textContent = 'Press shortcut…';
        btnEl.classList.add('btn--recording');

        function onKeyDown(e) {
          e.preventDefault();
          e.stopPropagation();

          if (e.key === 'Escape') {
            cleanup();
            draw();
            return;
          }

          // Build accelerator string (macOS symbols)
          const parts = [];
          if (e.ctrlKey) parts.push('⌃');
          if (e.altKey) parts.push('⌥');
          if (e.shiftKey) parts.push('⇧');
          if (e.metaKey) parts.push('⌘');

          let keyStr = e.key.toUpperCase();
          if (keyStr === 'ARROWRIGHT') keyStr = '→';
          else if (keyStr === 'ARROWLEFT') keyStr = '←';
          else if (keyStr === 'ARROWUP') keyStr = '↑';
          else if (keyStr === 'ARROWDOWN') keyStr = '↓';
          else if (keyStr === 'ENTER') keyStr = '↩';
          else if (keyStr === 'BACKSPACE') keyStr = '⌫';
          else if (keyStr === ' ') keyStr = 'Space';

          // Ignore lone modifiers
          if (['CONTROL', 'ALT', 'SHIFT', 'META'].includes(keyStr)) return;

          parts.push(keyStr);
          const newAccel = parts.join('');

          cleanup();
          const res = setShortcut(id, newAccel);
          if (!res.ok) {
            alert(`Shortcut conflict: “${newAccel}” is ${res.error}.`);
          } else {
            toast(`Updated shortcut for “${sc.name}” to ${newAccel}`);
          }
          draw();
        }

        function cleanup() {
          window.removeEventListener('keydown', onKeyDown, true);
        }

        window.addEventListener('keydown', onKeyDown, true);
      }

      draw();
    }

    return {
      getShortcuts,
      setShortcut,
      resetAll,
      render
    };
  }

  return {
    createShortcutsManager,
    DEFAULT_SHORTCUTS
  };
});
