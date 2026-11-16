/* ============================================================================
   Reader side panel: bookmarks and notes for the open book.
   ========================================================================== */
(() => {
  const { $, toast } = window.FB;
  const body = $('readerPanelBody');
  let tab = 'bookmarks';

  function emptyPanel(message) {
    const d = document.createElement('div');
    d.className = 'panel-empty';
    d.textContent = message;
    return d;
  }

  async function renderBookmarks(bookId) {
    let list = [];
    try {
      list = await window.flipbook.listBookmarks(bookId);
    } catch (err) {
      body.replaceChildren(emptyPanel('Bookmarks could not be loaded.'));
      return;
    }

    const frag = document.createDocumentFragment();
    if (list.length === 0) {
      frag.appendChild(emptyPanel('No bookmarks yet. Use ⌘⇧B to mark your place.'));
    } else {
      for (const bm of list) {
        const item = document.createElement('div');
        item.className = 'bm-item';

        const page = document.createElement('span');
        page.className = 'bm-item__page';
        page.textContent = `p. ${bm.page}`;

        const label = document.createElement('span');
        label.className = 'bm-item__label';
        label.textContent = bm.label || `Page ${bm.page}`;

        const del = document.createElement('button');
        del.className = 'iconbtn iconbtn--xs';
        del.type = 'button';
        del.setAttribute('aria-label', 'Remove bookmark');
        del.appendChild(window.Icons.icon('xmark', { size: 11 }));
        del.addEventListener('click', async (e) => {
          e.stopPropagation();
          try {
            await window.flipbook.removeBookmark(bm.id);
            toast('Bookmark removed');
            refresh();
          } catch (err) {
            toast('Could not remove that bookmark', { kind: 'error' });
          }
        });

        item.appendChild(page);
        item.appendChild(label);
        item.appendChild(del);
        item.addEventListener('click', () => {
          if (window.Reader) window.Reader.goToPageNumber(bm.page);
        });
        frag.appendChild(item);
      }
    }

    const add = document.createElement('button');
    add.className = 'btn btn--sm';
    add.type = 'button';
    add.appendChild(window.Icons.icon('plus', { size: 12 }));
    const addLabel = document.createElement('span');
    addLabel.textContent = 'Bookmark This Page';
    add.appendChild(addLabel);
    add.addEventListener('click', () => addBookmark());

    body.replaceChildren(frag, add);
  }

  async function renderNotes(bookId) {
    let notes = [];
    try {
      notes = await window.flipbook.listNotes(bookId);
    } catch (err) {
      body.replaceChildren(emptyPanel('Notes could not be loaded.'));
      return;
    }

    const frag = document.createDocumentFragment();

    const field = document.createElement('textarea');
    field.className = 'panel-field';
    field.placeholder = 'Write a note for this page…';
    field.setAttribute('aria-label', 'New note');

    const actions = document.createElement('div');
    actions.className = 'panel-actions';
    const save = document.createElement('button');
    save.className = 'btn btn--primary btn--sm';
    save.type = 'button';
    save.textContent = 'Save Note';
    save.addEventListener('click', async () => {
      const text = field.value.trim();
      if (!text) {
        toast('Write something first');
        return;
      }
      try {
        await window.flipbook.addNote(bookId, window.Reader ? window.Reader.page() : null, text);
        field.value = '';
        toast('Note saved');
        refresh();
      } catch (err) {
        toast('Could not save that note', { kind: 'error' });
      }
    });
    actions.appendChild(save);

    frag.appendChild(field);
    frag.appendChild(actions);

    if (notes.length === 0) {
      frag.appendChild(emptyPanel('No notes yet.'));
    } else {
      for (const n of notes) {
        const item = document.createElement('div');
        item.className = 'note-item';
        const pg = document.createElement('div');
        pg.className = 'note-item__page';
        pg.textContent = n.page ? `Page ${n.page}` : 'Note';
        const txt = document.createElement('div');
        txt.className = 'note-item__body';
        txt.textContent = n.content;
        item.appendChild(pg);
        item.appendChild(txt);
        if (n.page) {
          item.addEventListener('click', () => window.Reader && window.Reader.goToPageNumber(n.page));
        }
        frag.appendChild(item);
      }
    }

    body.replaceChildren(frag);
  }

  async function addBookmark() {
    const bookId = window.Reader ? window.Reader.bookId : null;
    if (bookId == null) return;
    const page = window.Reader.page();
    try {
      await window.flipbook.addBookmark(bookId, page, `Page ${page}`);
      toast(`Bookmarked page ${page}`);
      refresh();
    } catch (err) {
      toast('Could not add that bookmark', { kind: 'error' });
    }
  }

  function refresh() {
    const bookId = window.Reader ? window.Reader.bookId : null;
    if (bookId == null) {
      body.replaceChildren();
      return;
    }
    if (tab === 'bookmarks') renderBookmarks(bookId);
    else renderNotes(bookId);
  }

  document.querySelectorAll('[data-rtab]').forEach((btn) => {
    btn.addEventListener('click', () => {
      tab = btn.dataset.rtab;
      document.querySelectorAll('[data-rtab]').forEach((b) => b.classList.toggle('is-active', b === btn));
      refresh();
    });
  });

  window.ReaderPanel = { refresh, addBookmark };
  window.Reader = window.Reader || {};
  window.Reader.refreshPanel = refresh;
  window.Reader.addBookmark = addBookmark;
  window.Reader.resetPanel = () => {
    tab = 'bookmarks';
    document.querySelectorAll('[data-rtab]').forEach((b) => b.classList.toggle('is-active', b.dataset.rtab === 'bookmarks'));
    body.replaceChildren();
  };
})();
