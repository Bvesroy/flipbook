/* ============================================================================
   Library Explorer — entry point.

   The Explorer is reached from the top-right of the main toolbar, which is where
   a mode that replaces the library view belongs: visible from anywhere in the
   library, without becoming a fourth thing in the sidebar next to Home, All
   Books and Reading.

   The button is created here rather than added to `index.html` so the Explorer
   stays one self-contained feature: its chrome, its styles and its entry point
   ship together and can be removed together.
   ========================================================================== */
(() => {
  const SHORTCUT_LABEL = '⌘⇧L';
  let button = null;

  function open() {
    if (!window.Store || !window.Store.navigate) return;
    window.Store.navigate('explorer');
    if (window.Library && typeof window.Library.refresh === 'function') {
      window.Library.refresh();
    } else if (window.Library && typeof window.Library.render === 'function') {
      window.Library.render();
    }
  }

  function build() {
    if (button && button.isConnected) return button;
    const trailing = document.querySelector('.toolbar__trailing');
    if (!trailing) return null;

    button = document.createElement('button');
    button.type = 'button';
    button.id = 'libraryExplorerBtn';
    button.className = 'btn btn--quiet explorer-entry';
    button.title = `Library Explorer (${SHORTCUT_LABEL})`;
    button.setAttribute('aria-label', 'Open Library Explorer');
    if (window.Icons) button.appendChild(window.Icons.icon('tree', { size: 14 }));
    const label = document.createElement('span');
    label.textContent = 'Explorer';
    button.appendChild(label);
    button.addEventListener('click', open);

    // Before Import: the entry point sits in the trailing cluster, and Import
    // stays the primary action at the far right where it already was.
    const importButton = trailing.querySelector('#importBtn');
    if (importButton) trailing.insertBefore(button, importButton);
    else trailing.appendChild(button);

    return button;
  }

  function onKeyDown(event) {
    if (!(event.metaKey || event.ctrlKey) || !event.shiftKey) return;
    if (event.key.toLowerCase() !== 'l') return;
    // ⌘⇧L is not otherwise bound; the guard keeps it from stealing a shortcut
    // from the reader if one is ever added for it.
    event.preventDefault();
    open();
  }

  function syncActive() {
    if (!button) return;
    const active = window.Store && window.Store.state && window.Store.state.view === 'explorer';
    button.classList.toggle('is-active', Boolean(active));
    button.setAttribute('aria-pressed', String(Boolean(active)));
  }

  function start() {
    build();
    document.addEventListener('keydown', onKeyDown);
    if (window.Store && typeof window.Store.subscribe === 'function') {
      window.Store.subscribe(syncActive);
    }
    syncActive();
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', start, { once: true });
  } else {
    start();
  }

  window.ExplorerEntry = { open, button: () => button };
})();
