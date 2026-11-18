/* ============================================================================
   Unified research notes panel.

   A note belongs to the workspace, optionally to a document and a page, and
   carries references — each one a document, a page and an optional snippet.
   References are rows, not prose, which is why a note survives a Markdown
   export with its citations intact and why the same note can be found from any
   of the documents it mentions.

   Notes are written through the main process (`researchNotes:*`), which owns
   the SQLite table and the full-text index. This panel keeps only the draft it
   is editing.
   ========================================================================== */
(() => {
  'use strict';

  const { $ } = window.FB || {};

  function node(tag, cls, text) {
    const el = document.createElement(tag);
    if (cls) el.className = cls;
    if (text != null) el.textContent = String(text);
    return el;
  }

  function icon(name, size) {
    if (window.Icons && window.Icons.icon) return window.Icons.icon(name, { size: size || 13 });
    const span = document.createElement('span');
    span.dataset.icon = name;
    return span;
  }

  function api() {
    return window.flipbook || {};
  }

  function debounce(fn, ms) {
    let t = 0;
    return (...args) => {
      clearTimeout(t);
      t = setTimeout(() => fn(...args), ms);
    };
  }

  /** The page the reader is on, and the text they have selected on it. */
  function currentAnchor() {
    const tab = window.TabManager && window.TabManager.workspace
      ? window.TabManager.workspace.tabs.find((t) => t.id === window.TabManager.workspace.activeTabId)
      : null;
    const page = tab && tab.view ? tab.view.page : null;
    let selection = '';
    let selectedPage = null;
    try {
      const sel = window.getSelection && window.getSelection();
      if (sel && sel.rangeCount && !sel.isCollapsed) {
        selection = String(sel.toString()).replace(/\s+/g, ' ').trim().slice(0, 400);
        const anchor = sel.anchorNode;
        const holder = anchor && (anchor.nodeType === 1 ? anchor : anchor.parentElement);
        const pageEl = holder && holder.closest ? holder.closest('[data-page]') : null;
        if (pageEl) selectedPage = Number(pageEl.dataset.page);
      }
    } catch (_) {}
    return {
      bookId: tab && tab.bookId != null ? Number(tab.bookId) : null,
      title: tab ? tab.title : null,
      page: selectedPage || page || null,
      selection
    };
  }

  function mount(host, ctx) {
    const state = {
      notes: [],
      query: '',
      editingId: null,
      draft: null,
      refs: [],
      busy: false
    };

    host.textContent = '';
    const topbar = node('div', 'sp-notes__top');
    const search = node('input', 'sp-input sp-input--search');
    search.type = 'search';
    search.placeholder = 'Search notes…';
    search.setAttribute('aria-label', 'Search research notes');
    const newBtn = node('button', 'btn btn--primary btn--sm', 'New note');
    newBtn.type = 'button';
    topbar.append(search, newBtn);

    const list = node('div', 'sp-notes__list');
    const editor = node('div', 'sp-notes__editor');
    editor.hidden = true;
    host.append(topbar, list, editor);

    function anchorLabel(anchor) {
      if (!anchor || anchor.bookId == null) return 'No document';
      return `${anchor.title || `Document ${anchor.bookId}`}${anchor.page ? `, p. ${anchor.page}` : ''}`;
    }

    function openEditor(note, { anchor = null } = {}) {
      state.editingId = note ? note.id : null;
      state.draft = note
        ? { ...note, refs: note.refs || [] }
        : {
            workspaceId: ctx.spaceId,
            bookId: anchor && anchor.bookId,
            page: anchor && anchor.page,
            title: '',
            body: anchor && anchor.selection ? `“${anchor.selection}”\n\n` : '',
            refs: []
          };
      state.refs = (state.draft.refs || []).slice();
      renderEditor();
    }

    function closeEditor() {
      state.editingId = null;
      state.draft = null;
      state.refs = [];
      editor.hidden = true;
      editor.textContent = '';
    }

    function refRow(ref, index) {
      const row = node('div', 'sp-ref');
      row.append(icon('highlight', 11));
      const label = node('span', 'sp-ref__label');
      label.textContent = `${ref.title || `Document ${ref.bookId}`}${ref.page ? `, p. ${ref.page}` : ''}${ref.snippet ? ` — “${ref.snippet.slice(0, 60)}”` : ''}`;
      row.append(label);
      const jump = node('button', 'iconbtn iconbtn--sm');
      jump.type = 'button';
      jump.title = 'Open this reference';
      jump.append(icon('link', 11));
      jump.addEventListener('click', () => ctx.openBook(ref.bookId, { page: ref.page || 1 }));
      const remove = node('button', 'iconbtn iconbtn--sm');
      remove.type = 'button';
      remove.title = 'Remove reference';
      remove.append(icon('xmark', 11));
      remove.addEventListener('click', () => {
        state.refs.splice(index, 1);
        renderEditor();
      });
      row.append(jump, remove);
      return row;
    }

    function renderEditor() {
      const draft = state.draft;
      if (!draft) return;
      editor.hidden = false;
      editor.textContent = '';

      const head = node('div', 'sp-notes__editorHead');
      head.append(node('span', 'sp-notes__editorTitle', state.editingId ? 'Edit note' : 'New note'));
      const target = node('span', 'sp-notes__anchor', anchorLabel({ bookId: draft.bookId, page: draft.page, title: (ctx.workspace && ctx.workspace.tabs || []).find((t) => Number(t.bookId) === Number(draft.bookId))?.title }));
      head.append(target);
      editor.append(head);

      const titleInput = node('input', 'sp-input');
      titleInput.type = 'text';
      titleInput.placeholder = 'Title';
      titleInput.value = draft.title || '';
      titleInput.addEventListener('input', () => { draft.title = titleInput.value; });

      const body = node('textarea', 'sp-textarea');
      body.rows = 8;
      body.placeholder = 'What did you notice? Markdown is preserved.';
      body.value = draft.body || '';
      body.addEventListener('input', () => { draft.body = body.value; });

      const attachRow = node('div', 'sp-notes__attach');
      const attachBox = node('label', 'sp-check');
      const attach = node('input');
      attach.type = 'checkbox';
      attach.checked = draft.bookId != null;
      attachBox.append(attach, node('span', null, 'Attach to this page'));
      const pageInput = node('input', 'sp-input sp-input--tiny');
      pageInput.type = 'number';
      pageInput.min = '1';
      pageInput.value = draft.page || 1;
      pageInput.title = 'Page number';
      pageInput.disabled = !attach.checked;
      attach.addEventListener('change', () => { pageInput.disabled = !attach.checked; });
      attachRow.append(attachBox, pageInput);

      const insertSel = node('button', 'btn btn--quiet btn--sm', 'Quote selection');
      insertSel.type = 'button';
      insertSel.addEventListener('click', () => {
        const anchor = currentAnchor();
        if (!anchor.selection) {
          ctx.toast && ctx.toast('Select some text in the document first');
          return;
        }
        body.value = `${body.value ? `${body.value}\n\n` : ''}“${anchor.selection}”`;
        draft.body = body.value;
        if (!draft.bookId) draft.bookId = anchor.bookId;
        if (!draft.page) draft.page = anchor.page;
        if (attach.checked) pageInput.value = draft.page || 1;
      });
      attachRow.append(insertSel);

      const refsHead = node('div', 'sp-notes__sub');
      refsHead.append(node('span', null, 'References'));
      const addRef = node('button', 'btn btn--quiet btn--sm', 'Add reference');
      addRef.type = 'button';
      addRef.addEventListener('click', () => {
        const anchor = currentAnchor();
        if (anchor.bookId == null) {
          ctx.toast && ctx.toast('Open a document to reference it');
          return;
        }
        const exists = state.refs.some((r) => Number(r.bookId) === Number(anchor.bookId) && Number(r.page) === Number(anchor.page) && r.kind === 'selection');
        state.refs.push({
          bookId: anchor.bookId,
          page: anchor.page,
          snippet: anchor.selection || '',
          kind: anchor.selection ? 'selection' : 'reference',
          title: anchor.title
        });
        if (exists) state.refs.pop();
        renderEditor();
      });
      refsHead.append(addRef);
      editor.append(titleInput, body, attachRow, refsHead);
      for (let i = 0; i < state.refs.length; i += 1) editor.append(refRow(state.refs[i], i));

      const actions = node('div', 'sp-sheet__actions');
      const cancel = node('button', 'btn btn--quiet btn--sm', 'Cancel');
      cancel.type = 'button';
      cancel.addEventListener('click', closeEditor);
      const del = node('button', 'btn btn--quiet btn--sm sp-danger', 'Delete');
      del.type = 'button';
      del.hidden = !state.editingId;
      del.addEventListener('click', async () => {
        if (!state.editingId) return;
        if (!(await ctx.confirm('Delete this note?'))) return;
        await api().researchNotes.remove(state.editingId);
        closeEditor();
        await load();
      });
      const save = node('button', 'btn btn--primary btn--sm', 'Save note');
      save.type = 'button';
      save.addEventListener('click', async () => {
        if (state.busy) return;
        state.busy = true;
        save.disabled = true;
        try {
          const payload = {
            workspaceId: ctx.spaceId,
            bookId: attach.checked && draft.bookId != null ? Number(draft.bookId) : null,
            page: attach.checked ? Number(pageInput.value) || null : null,
            title: titleInput.value.trim(),
            body: body.value,
            refs: state.refs.map((r) => ({ bookId: r.bookId, page: r.page, snippet: r.snippet, kind: r.kind }))
          };
          if (state.editingId) await api().researchNotes.update(state.editingId, payload);
          else await api().researchNotes.create(payload);
          closeEditor();
          await load();
          ctx.toast && ctx.toast('Note saved');
        } catch (err) {
          ctx.toast && ctx.toast(`Could not save the note: ${err.message}`, { kind: 'error' });
        } finally {
          state.busy = false;
          save.disabled = false;
        }
      });
      actions.append(del, node('span', 'sp-grow'), cancel, save);
      editor.append(actions);
      setTimeout(() => titleInput.focus({ preventScroll: true }), 20);
    }

    function noteCard(note) {
      const card = node('article', 'sp-note');
      card.dataset.note = note.id;
      const head = node('div', 'sp-note__head');
      const title = node('button', 'sp-note__title', note.title || (note.book ? note.book.title : 'Untitled note'));
      title.type = 'button';
      title.addEventListener('click', () => openEditor(note));
      head.append(title);
      head.append(node('span', 'sp-grow'));
      head.append(node('span', 'sp-note__when', ctx.fmtWhen(note.updatedAt)));
      card.append(head);

      if (note.book) {
        const where = node('button', 'sp-note__where');
        where.type = 'button';
        where.append(icon('books', 11), node('span', null, `${note.book.title}${note.page ? `, p. ${note.page}` : ''}`));
        where.addEventListener('click', () => ctx.openBook(note.book.id, { page: note.page || 1 }));
        card.append(where);
      }
      if (note.body) {
        const body = node('div', 'sp-note__body');
        body.textContent = note.body.length > 320 ? `${note.body.slice(0, 320)}…` : note.body;
        card.append(body);
      }
      if (note.refs && note.refs.length) {
        const refs = node('div', 'sp-note__refs');
        for (const ref of note.refs) {
          const chip = node('button', 'sp-chip sp-chip--sm');
          chip.type = 'button';
          chip.append(icon('highlight', 10), node('span', null, `${ref.title || 'Document'}${ref.page ? `, p. ${ref.page}` : ''}`));
          chip.addEventListener('click', () => ctx.openBook(ref.bookId, { page: ref.page || 1 }));
          refs.append(chip);
        }
        card.append(refs);
      }
      const actions = node('div', 'sp-note__actions');
      const edit = node('button', 'sp-linkbtn', 'Edit');
      edit.type = 'button';
      edit.addEventListener('click', () => openEditor(note));
      const copy = node('button', 'sp-linkbtn', 'Copy');
      copy.type = 'button';
      copy.addEventListener('click', async () => {
        const text = `${note.title ? `${note.title}\n\n` : ''}${note.body}${note.book ? `\n\n— ${note.book.title}${note.page ? `, p. ${note.page}` : ''}` : ''}`;
        try {
          await navigator.clipboard.writeText(text);
          ctx.toast && ctx.toast('Copied');
        } catch (_) {}
      });
      actions.append(edit, copy);
      card.append(actions);
      return card;
    }

    async function load() {
      if (!api().researchNotes) {
        list.textContent = '';
        list.append(node('div', 'sp-empty', 'Notes are unavailable'));
        return;
      }
      try {
        state.notes = state.query
          ? await api().researchNotes.search(state.query, 60)
          : await api().researchNotes.list({ workspaceId: ctx.spaceId, limit: 200 });
      } catch (err) {
        list.textContent = '';
        list.append(node('div', 'sp-empty', `Could not read notes: ${err.message}`));
        return;
      }
      renderList();
    }

    function renderList() {
      list.textContent = '';
      if (!state.notes.length) {
        const empty = node('div', 'sp-empty');
        empty.append(node('div', null, state.query ? 'No notes match that search' : 'No notes in this workspace yet'));
        const add = node('button', 'btn btn--quiet btn--sm', 'Write the first one');
        add.type = 'button';
        add.addEventListener('click', () => openEditor(null, { anchor: currentAnchor() }));
        empty.append(add);
        list.append(empty);
        return;
      }
      for (const note of state.notes) list.append(noteCard(note));
    }

    const doSearch = debounce(async () => {
      state.query = search.value.trim();
      await load();
    }, 180);
    search.addEventListener('input', doSearch);
    newBtn.addEventListener('click', () => openEditor(null, { anchor: currentAnchor() }));

    /** Export uses the main process so the file dialog and the markdown come
        from the same source the panel is showing. */
    async function exportNotes() {
      try {
        const result = await api().researchNotes.saveMarkdown({ workspaceId: ctx.spaceId, fileName: 'flipbook-notes' });
        if (result && result.ok) ctx.toast && ctx.toast(`Exported ${result.count} note${result.count === 1 ? '' : 's'}`);
        else if (result && result.reason === 'no-notes') ctx.toast && ctx.toast('There are no notes to export');
      } catch (err) {
        ctx.toast && ctx.toast(`Export failed: ${err.message}`, { kind: 'error' });
      }
    }

    void load();
    return {
      refresh: load,
      destroy: () => {
        host.textContent = '';
      },
      exportNotes,
      newNote: () => openEditor(null, { anchor: currentAnchor() })
    };
  }

  if (window.Spaces) {
    window.Spaces.registerPanel('notes', {
      title: 'Notes',
      icon: 'note',
      order: 20,
      mount
    });
  }
})();
