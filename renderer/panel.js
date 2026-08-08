(() => {
  const $ = (id) => document.getElementById(id);
  const PANEL = $('panel'), BMLIST = $('bmList'), NOTES_LIST = $('notesList');
  const NOTE_TEXT = $('noteText');
  let bookId = null;

  let toastTimer = null;
  function toast(msg) {
    let t = $('toast');
    if (!t) {
      t = document.createElement('div');
      t.id = 'toast';
      document.body.appendChild(t);
    }
    t.textContent = msg;
    requestAnimationFrame(() => t.classList.add('on'));
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => t.classList.remove('on'), 3500);
  }

  function empty(el, msg) {
    const d = document.createElement('div');
    d.className = 'panel-empty';
    d.textContent = msg;
    el.appendChild(d);
  }

  async function refreshBookmarks() {
    if (bookId == null) return;
    BMLIST.innerHTML = '';
    let list = [];
    try {
      list = await window.flipbook.listBookmarks(bookId);
    } catch (err) {
      toast('Failed to load bookmarks');
      return;
    }
    if (list.length === 0) {
      empty(BMLIST, 'No bookmarks yet');
      return;
    }
    for (const bm of list) {
      const it = document.createElement('div');
      it.className = 'bm-item';
      const lbl = document.createElement('span');
      lbl.textContent = bm.label || 'Page ' + bm.page;
      const pg = document.createElement('span');
      pg.className = 'bm-page';
      pg.textContent = 'p. ' + bm.page;
      const del = document.createElement('button');
      del.className = 'del-btn';
      del.textContent = '✕';
      del.title = 'Remove bookmark';
      del.addEventListener('click', (e) => {
        e.stopPropagation();
        removeBm(bm);
      });
      it.appendChild(lbl);
      it.appendChild(pg);
      it.appendChild(del);
      it.addEventListener('click', () => {
        if (typeof window.readerGoTo === 'function') window.readerGoTo(bm.page);
      });
      BMLIST.appendChild(it);
    }
  }

  async function removeBm(bm) {
    await window.flipbook.removeBookmark(bm.id);
    toast('Bookmark removed');
    refreshBookmarks();
  }

  async function refreshNotes() {
    if (bookId == null) return;
    NOTES_LIST.innerHTML = '';
    let notes = [];
    try {
      notes = await window.flipbook.listNotes(bookId);
    } catch (err) {
      toast('Failed to load notes');
      return;
    }
    if (notes.length === 0) {
      empty(NOTES_LIST, 'No notes yet');
      return;
    }
    for (const n of notes) {
      const it = document.createElement('div');
      it.className = 'note-item';
      const pg = document.createElement('div');
      pg.className = 'note-page';
      pg.textContent = 'Page ' + (n.page || '?');
      const body = document.createElement('div');
      body.className = 'note-body';
      body.textContent = n.content;
      it.appendChild(pg);
      it.appendChild(body);
      NOTES_LIST.appendChild(it);
    }
  }

  $('panelBtn').addEventListener('click', () => PANEL.classList.toggle('open'));

  PANEL.querySelectorAll('.tab').forEach((tab) => {
    tab.addEventListener('click', () => {
      PANEL.querySelectorAll('.tab').forEach((t) => t.classList.remove('act'));
      tab.classList.add('act');
      $('bmTab').classList.toggle('hide', tab.dataset.tab !== 'bookmarks');
      $('ntTab').classList.toggle('hide', tab.dataset.tab !== 'notes');
    });
  });

  $('addBmBtn').addEventListener('click', async () => {
    if (bookId == null) return;
    const page = window.readerPage();
    try {
      await window.flipbook.addBookmark(bookId, page, 'Page ' + page);
      toast('Bookmark added');
      refreshBookmarks();
    } catch (err) {
      toast('Failed to add bookmark');
    }
  });

  $('noteSaveBtn').addEventListener('click', async () => {
    if (bookId == null) return;
    const text = NOTE_TEXT.value.trim();
    if (!text) {
      toast('Write a note first');
      return;
    }
    const page = window.readerPage();
    try {
      await window.flipbook.addNote(bookId, page, text);
      NOTE_TEXT.value = '';
      toast('Note saved');
      refreshNotes();
    } catch (err) {
      toast('Failed to save note');
    }
  });

  window.ReaderPanel = {
    open(id) {
      bookId = id;
      refreshBookmarks();
      refreshNotes();
    },
    close() {
      bookId = null;
      PANEL.classList.remove('open');
    }
  };
})();
