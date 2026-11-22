/* ============================================================================
   Library Explorer — interaction layer.

   Context menus, drag and drop, and keyboard movement. These are the gestures
   that make the Explorer feel like a Mac file manager rather than a web page
   with a grid on it, and they are kept out of the views so every view gets them
   without re-implementing them.

   Drop targets are explicit:
     * a folder tile               → move the file on disk (local only)
     * a collection in the sidebar → assign to that collection
     * the window, from Finder     → import the dropped files
   Anything else is a no-op, which is how a drag that misses stops being a
   surprise move.
   ========================================================================== */
(() => {
  let root = null;
  let getContext = () => null;
  let menu = null;
  let dragIds = null;

  function closeMenu() {
    if (!menu) return;
    menu.remove();
    menu = null;
  }

  function item({ label, icon = null, danger = false, disabled = false, shortcut = null, run }) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'explorer-menu__item' + (danger ? ' is-danger' : '');
    button.disabled = Boolean(disabled);
    button.setAttribute('role', 'menuitem');
    if (icon && window.Icons) button.appendChild(window.Icons.icon(icon, { size: 13 }));
    const text = document.createElement('span');
    text.className = 'explorer-menu__label';
    text.textContent = label;
    button.appendChild(text);
    if (shortcut) {
      const key = document.createElement('span');
      key.className = 'explorer-menu__shortcut';
      key.textContent = shortcut;
      button.appendChild(key);
    }
    if (run && !disabled) {
      button.addEventListener('click', () => {
        closeMenu();
        run();
      });
    }
    return button;
  }

  function separator() {
    const line = document.createElement('div');
    line.className = 'explorer-menu__sep';
    return line;
  }

  function selectionFor(doc, ctx) {
    const ids = (ctx.selection && ctx.selection.size) ? [...ctx.selection] : [doc.id];
    return ids.includes(Number(doc.id)) ? ids : [doc.id];
  }

  /**
   * The menu.
   *
   * Every item is derived from what the document actually is: a cloud document
   * gets no "Reveal in Finder" and no "Move to Trash", and a local one gets
   * both. A menu that offers an action the main process will refuse is a menu
   * that teaches the user not to trust it.
   */
  function openMenu(doc, event, ctx) {
    if (!doc) return;
    closeMenu();
    const ids = selectionFor(doc, ctx);
    const many = ids.length > 1;
    const cloud = doc.scope === 'cloud';
    const readable = doc.syncState !== 'error';

    const el = document.createElement('div');
    el.className = 'explorer-menu';
    el.setAttribute('role', 'menu');
    el.dataset.explorerMenu = '1';

    el.appendChild(item({
      label: many ? `Open ${ids.length} documents` : 'Open',
      icon: 'books',
      disabled: !readable,
      run: () => ctx.api.open(doc)
    }));

    el.appendChild(item({
      label: 'Reveal in Finder',
      icon: 'folder',
      disabled: cloud || !doc.path,
      run: () => ctx.api.reveal(doc)
    }));

    el.appendChild(separator());

    el.appendChild(item({
      label: 'Rename…',
      icon: 'pencil',
      disabled: many,
      shortcut: '↵',
      run: () => ctx.api.rename(doc)
    }));

    el.appendChild(item({
      label: 'Rename File…',
      icon: 'note',
      disabled: many || cloud,
      run: () => ctx.api.renameFile(doc)
    }));

    el.appendChild(item({
      label: doc.favorite ? 'Remove from Favorites' : 'Add to Favorites',
      icon: 'heart',
      run: () => ctx.api.batch(doc.favorite ? 'unfavorite' : 'favorite', ids, null)
    }));

    el.appendChild(separator());

    el.appendChild(item({
      label: 'Add Tag…',
      icon: 'tag',
      run: async () => {
        const tag = await window.FB.prompt(`Tag ${ids.length === 1 ? `“${doc.title}”` : `${ids.length} documents`}`, '', { confirm: 'Apply' });
        if (tag) ctx.api.batch('addTag', ids, tag);
      }
    }));

    el.appendChild(item({
      label: 'Categorize…',
      icon: 'tree',
      run: () => ctx.api.setMode('categories')
    }));

    el.appendChild(separator());

    el.appendChild(item({
      label: doc.readingState === 'completed' ? 'Mark Unread' : 'Mark Read',
      icon: 'check',
      run: () => ctx.api.batch(doc.readingState === 'completed' ? 'markUnread' : 'markRead', ids, null)
    }));

    el.appendChild(item({
      label: doc.readingState === 'archived' ? 'Unarchive' : 'Archive',
      icon: 'archive',
      run: () => ctx.api.batch(doc.readingState === 'archived' ? 'restoreReading' : 'archive', ids, null)
    }));

    el.appendChild(separator());

    el.appendChild(item({
      label: many ? `Move ${ids.length} to Trash` : 'Move to Trash',
      icon: 'trash',
      danger: true,
      disabled: cloud,
      shortcut: '⌘⌫',
      run: () => ctx.api.trash(ids)
    }));

    document.body.appendChild(el);

    const width = 232;
    const height = el.offsetHeight || 320;
    const left = Math.max(8, Math.min(event.clientX, window.innerWidth - width - 8));
    const top = Math.max(8, Math.min(event.clientY, window.innerHeight - height - 8));
    el.style.left = `${Math.round(left)}px`;
    el.style.top = `${Math.round(top)}px`;

    menu = el;

    const dismiss = (dismissEvent) => {
      if (!menu) return;
      if (menu.contains(dismissEvent.target)) return;
      closeMenu();
      document.removeEventListener('mousedown', dismiss);
      document.removeEventListener('keydown', onEscape, true);
    };
    const onEscape = (keyEvent) => {
      if (keyEvent.key !== 'Escape') return;
      closeMenu();
      document.removeEventListener('mousedown', dismiss);
      document.removeEventListener('keydown', onEscape, true);
    };
    setTimeout(() => {
      document.addEventListener('mousedown', dismiss);
      document.addEventListener('keydown', onEscape, true);
    }, 0);
  }

  // ------------------------------- drag and drop ------------------------------

  function idsForDrag(ctx) {
    const selection = ctx && ctx.selection ? [...ctx.selection] : [];
    return selection.length ? selection : [];
  }

  function onDragStart(event) {
    const target = event.target.closest('[data-id]');
    if (!target) return;
    const ctx = getContext();
    if (!ctx) return;

    let ids = idsForDrag(ctx);
    if (!ids.includes(Number(target.dataset.id))) {
      ids = [Number(target.dataset.id)];
      ctx.api.select({ id: Number(target.dataset.id), title: target.dataset.title || '' }, {});
    }
    dragIds = ids;

    event.dataTransfer.effectAllowed = 'copyMove';
    event.dataTransfer.setData('application/x-flipbook-documents', JSON.stringify(ids));
    // A plain-text fallback so dropping into another app produces the ids rather
    // than nothing at all.
    event.dataTransfer.setData('text/plain', ids.join(','));
    target.classList.add('is-dragging');
  }

  function onDragEnd(event) {
    const target = event.target.closest && event.target.closest('[data-id]');
    if (target) target.classList.remove('is-dragging');
    dragIds = null;
    for (const el of document.querySelectorAll('.is-drop-target')) el.classList.remove('is-drop-target');
  }

  function droppedIds(event) {
    const raw = event.dataTransfer.getData('application/x-flipbook-documents');
    if (raw) {
      try {
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed) && parsed.length) return parsed.map(Number).filter(Number.isFinite);
      } catch (_) {
        /* fall through to the text form */
      }
    }
    const text = event.dataTransfer.getData('text/plain');
    if (text && /^\d+(,\d+)*$/.test(text)) return text.split(',').map(Number);
    return dragIds || [];
  }

  function onDragOver(event) {
    const ctx = getContext();
    if (!ctx) return;

    const folderTile = event.target.closest('.explorer-folder');
    const collection = event.target.closest('[data-collection]');

    if (folderTile || collection) {
      event.preventDefault();
      event.dataTransfer.dropEffect = 'move';
      for (const el of document.querySelectorAll('.is-drop-target')) {
        if (el !== folderTile && el !== collection) el.classList.remove('is-drop-target');
      }
      (folderTile || collection).classList.add('is-drop-target');
      return;
    }

    if (event.dataTransfer.types.includes('Files')) {
      event.preventDefault();
      event.dataTransfer.dropEffect = 'copy';
      if (root) root.classList.add('is-drop-target');
    }
  }

  function onDragLeave(event) {
    if (root && event.target === root) root.classList.remove('is-drop-target');
  }

  async function onDrop(event) {
    const ctx = getContext();
    if (!ctx) return;
    if (root) root.classList.remove('is-drop-target');

    // Files from Finder: hand them to the importer the rest of the app uses, so
    // a dropped PDF behaves exactly like one chosen from the Import button.
    if (event.dataTransfer.files && event.dataTransfer.files.length) {
      event.preventDefault();
      if (window.flipbook.importPaths) {
        try {
          const report = await window.flipbook.importPaths(event.dataTransfer.files);
          const imported = report && report.imported ? report.imported.length : 0;
          ctx.api.toast(imported ? `Imported ${imported}.` : 'Nothing was imported.');
        } catch (err) {
          ctx.api.toast(err.message, { kind: 'error' });
        }
        window.ExplorerShell && window.ExplorerShell.reload();
      } else {
        ctx.api.toast('Dropped files cannot be imported in this build.', { kind: 'error' });
      }
      return;
    }

    const ids = droppedIds(event);
    if (!ids.length) return;

    const folderTile = event.target.closest('.explorer-folder');
    if (folderTile && folderTile.dataset.folderPath) {
      event.preventDefault();
      const report = await ctx.api.moveToDirectory(ids, folderTile.dataset.folderPath);
      if (report && report.moved && report.moved.length) {
        ctx.api.toast(`Moved ${report.moved.length} file${report.moved.length === 1 ? '' : 's'}.`);
      }
      return;
    }

    const collection = event.target.closest('[data-collection]');
    if (collection) {
      event.preventDefault();
      await ctx.api.move(ids, Number(collection.dataset.collection));
    }
  }

  // --------------------------------- keyboard --------------------------------

  function onKeyDown(event) {
    if (!root || !root.isConnected) return;
    const ctx = getContext();
    if (!ctx) return;
    const target = event.target;
    if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable)) return;

    const rows = ctx.rows || [];
    if (!rows.length) return;

    const selection = [...(ctx.selection || [])];
    const currentIndex = selection.length ? rows.findIndex((row) => Number(row.id) === Number(selection[selection.length - 1])) : -1;

    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      const step = event.key === 'ArrowDown' ? 1 : -1;
      const nextIndex = currentIndex === -1 ? 0 : Math.max(0, Math.min(rows.length - 1, currentIndex + step));
      const next = rows[nextIndex];
      if (!next) return;
      ctx.api.select(next, {
        metaKey: event.metaKey || event.ctrlKey,
        shiftKey: event.shiftKey
      });
      const el = root.querySelector(`[data-id="${next.id}"]`);
      if (el && typeof el.scrollIntoView === 'function') {
        el.scrollIntoView({ block: 'nearest' });
      }
      return;
    }

    if (event.key === 'Backspace' || event.key === 'Delete') {
      if (!selection.length) return;
      event.preventDefault();
      ctx.api.trash(selection);
      return;
    }

    if (event.key === 'F2') {
      if (selection.length !== 1) return;
      const doc = rows.find((row) => Number(row.id) === Number(selection[0]));
      if (doc) {
        event.preventDefault();
        ctx.api.rename(doc);
      }
    }
  }

  function mount(host, contextFactory) {
    root = host;
    getContext = contextFactory;
    host.addEventListener('dragstart', onDragStart);
    host.addEventListener('dragend', onDragEnd);
    host.addEventListener('dragover', onDragOver);
    host.addEventListener('dragleave', onDragLeave);
    host.addEventListener('drop', onDrop);
    host.addEventListener('keydown', onKeyDown);
  }

  function destroy() {
    if (!root) return;
    root.removeEventListener('dragstart', onDragStart);
    root.removeEventListener('dragend', onDragEnd);
    root.removeEventListener('dragover', onDragOver);
    root.removeEventListener('dragleave', onDragLeave);
    root.removeEventListener('drop', onDrop);
    root.removeEventListener('keydown', onKeyDown);
    closeMenu();
    root = null;
  }

  window.ExplorerInteractions = { mount, destroy, openMenu, closeMenu };
})();
