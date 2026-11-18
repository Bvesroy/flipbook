/* ============================================================================
   Snapshots — named copies of the whole workspace set.

   A snapshot is the answer to "I am about to reorganise everything and I want
   the way back". It stores the same payload the session file stores, so a
   restore is a real restore and not a re-creation: tabs, groups, split panes,
   reading positions and panel choices all come back.

   The panel is deliberately read-first: the list is the surface, saving is one
   button, and restoring asks before it replaces what is open now.
   ========================================================================== */
(function () {
  'use strict';

  if (!window.Spaces) return;
  const { node, icon, toast, confirm, openOverlay, closeOverlay, fmtWhen } = window.Spaces;

  function api() {
    return window.flipbook || {};
  }

  function describe(snapshot) {
    const state = snapshot.state || {};
    const workspaces = Array.isArray(state.workspaces) ? state.workspaces.length : 1;
    return `${snapshot.tabCount} tab${snapshot.tabCount === 1 ? '' : 's'} · ${workspaces} workspace${workspaces === 1 ? '' : 's'}`;
  }

  async function list() {
    try {
      const rows = await api().workspace.snapshots();
      return Array.isArray(rows) ? rows : [];
    } catch (_) {
      return [];
    }
  }

  /** Save the current set under a name the reader can recognise later. */
  async function save({ name = null, silent = false } = {}) {
    const manager = window.TabManager;
    if (!manager || typeof manager.sessionPayload !== 'function') return null;
    const payload = manager.sessionPayload({ closedCleanly: true });
    const space = (manager.spaces() || []).find((s) => s.active);
    const label = name || `${space ? space.name : 'Workspace'} · ${new Date().toLocaleString(undefined, {
      month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit'
    })}`;
    try {
      const saved = await api().workspace.saveSnapshot({
        workspaceId: space ? space.id : null,
        workspaceName: space ? space.name : null,
        name: label,
        state: payload
      });
      if (!silent) toast(`Saved “${label}”`);
      return saved;
    } catch (err) {
      toast(err && err.message ? err.message : 'Could not save the snapshot');
      return null;
    }
  }

  async function restore(snapshot) {
    const ok = await confirm(`Replace every open workspace with “${snapshot.name}”?`, { confirmLabel: 'Restore' });
    if (!ok) return;
    const restored = await window.TabManager.restoreSpaces(snapshot.state);
    if (restored) {
      closeOverlay();
      toast(`Restored “${snapshot.name}”`);
    } else {
      toast('That snapshot could not be read');
    }
  }

  window.Spaces.registerOverlay('snapshots', {
    width: 760,
    title: 'Snapshots',
    subtitle: 'The way back to a workspace set',
    mount(host) {
      const wrap = node('div', 'sp-overlay__body');

      const head = node('div', 'sp-sheet__actions');
      const saveBtn = node('button', 'btn btn--primary btn--sm', 'Save current set');
      saveBtn.type = 'button';
      const refresh = node('button', 'btn btn--quiet btn--sm', 'Refresh');
      refresh.type = 'button';
      head.append(saveBtn, refresh, node('span', 'sp-grow'), node('span', 'sp-muted', 'Snapshots live in the library database, not in a file you have to find.'));
      wrap.append(head);

      const listBox = node('div', 'sp-history__body');
      wrap.append(listBox);
      host.append(wrap);

      async function paint() {
        listBox.replaceChildren();
        const rows = await list();
        if (!rows.length) {
          const empty = node('div', 'sp-empty');
          empty.append(icon('archive', 20), node('div', null, 'No snapshots yet.'));
          empty.append(node('div', 'sp-muted', 'Save the current set before you reorganise, and you can always come back.'));
          listBox.append(empty);
          return;
        }
        for (const snapshot of rows) {
          const card = node('div', 'sp-suggestion');
          const top = node('div', 'sp-suggestion__head');
          top.append(icon('archive', 13), node('span', 'sp-suggestion__title', snapshot.name));
          const when = node('span', 'sp-note__when', `${describe(snapshot)} · ${fmtWhen(snapshot.createdAt)}`);
          top.append(node('span', 'sp-grow'), when);
          card.append(top);

          const actions = node('div', 'sp-suggestion__actions');
          const restoreBtn = node('button', 'btn btn--primary btn--sm', 'Restore');
          restoreBtn.type = 'button';
          restoreBtn.addEventListener('click', () => restore(snapshot));
          const removeBtn = node('button', 'btn btn--quiet btn--sm', 'Delete');
          removeBtn.type = 'button';
          removeBtn.addEventListener('click', async () => {
            if (!(await confirm(`Delete the snapshot “${snapshot.name}”?`, { confirmLabel: 'Delete' }))) return;
            await api().workspace.deleteSnapshot(snapshot.id);
            paint();
          });
          actions.append(restoreBtn, removeBtn);
          if (snapshot.workspaceName) actions.append(node('span', 'sp-muted', `from ${snapshot.workspaceName}`));
          card.append(actions);
          listBox.append(card);
        }
      }

      saveBtn.addEventListener('click', async () => {
        saveBtn.disabled = true;
        await save();
        saveBtn.disabled = false;
        paint();
      });
      refresh.addEventListener('click', paint);
      paint();
    }
  });

  window.Spaces.snapshots = { save, list };
})();