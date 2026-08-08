(() => {
  const $ = (id) => document.getElementById(id);
  const LIB = $('lib'), GRID = $('grid'), RECENT = $('recent'), RECENT_WRAP = $('recentWrap');
  const FOLDERS = $('folders'), ALL_BOOKS = $('allBooks'), EMPTY = $('libEmpty');
  const SORT_SEL = $('sortSel'), IMPORT_BTN = $('importBtn'), IMPORT_FOLDER_BTN = $('importFolderBtn');
  const state = { sort: 'created_at', folderId: null };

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

  function card(book) {
    const el = document.createElement('div');
    el.className = 'book-card';
    el.dataset.id = book.id;
    const cov = document.createElement('div');
    cov.className = 'cover';
    const fb = document.createElement('span');
    fb.className = 'cover-fallback';
    fb.textContent = '📖';
    cov.appendChild(fb);
    if (book.cover_path) {
      const img = document.createElement('img');
      img.src = 'file://' + book.cover_path.split('/').map(encodeURIComponent).join('/');
      img.alt = '';
      img.onerror = () => img.remove();
      cov.appendChild(img);
    }
    const del = document.createElement('button');
    del.className = 'del-btn';
    del.textContent = '✕';
    del.title = 'Delete book';
    del.addEventListener('click', (e) => {
      e.stopPropagation();
      delBook(book);
    });
    cov.appendChild(del);
    const ed = document.createElement('button');
    ed.className = 'del-btn ed-btn';
    ed.textContent = '✏️';
    ed.title = 'Edit pages';
    ed.addEventListener('click', (e) => {
      e.stopPropagation();
      if (typeof window.openEditor === 'function') window.openEditor(book);
    });
    cov.appendChild(ed);
    const title = document.createElement('div');
    title.className = 'b-title';
    title.textContent = book.title;
    const meta = document.createElement('div');
    meta.className = 'b-meta';
    meta.textContent = book.page_count ? book.page_count + ' pages' : 'PDF';
    el.appendChild(cov);
    el.appendChild(title);
    el.appendChild(meta);
    el.addEventListener('click', () => openBook(book));
    return el;
  }

  async function openBook(book) {
    LIB.style.display = 'none';
    const ok = await window.openReader(book.id);
    if (!ok) LIB.style.display = 'flex';
  }

  function renderGrid(books) {
    GRID.innerHTML = '';
    if (books.length === 0) {
      GRID.style.display = 'none';
      EMPTY.classList.remove('hide');
      return;
    }
    EMPTY.classList.add('hide');
    GRID.style.display = 'grid';
    for (const b of books) GRID.appendChild(card(b));
  }

  function renderRecent(books) {
    RECENT.innerHTML = '';
    RECENT_WRAP.classList.toggle('hide', books.length === 0);
    for (const b of books) RECENT.appendChild(card(b));
  }

  function renderFolders() {
    FOLDERS.innerHTML = '';
    ALL_BOOKS.classList.toggle('act', state.folderId == null);
    for (const f of state.folders) {
      const it = document.createElement('div');
      it.className = 'f-item' + (Number(state.folderId) === f.id ? ' act' : '');
      it.dataset.folder = f.id;
      it.textContent = f.name;
      FOLDERS.appendChild(it);
    }
  }

  async function refresh() {
    const [books, folders, recent] = await Promise.all([
      window.flipbook.listBooks({ sort: state.sort, folderId: state.folderId }),
      window.flipbook.listFolders(),
      window.flipbook.recentBooks()
    ]);
    state.folders = folders;
    renderFolders();
    renderRecent(recent);
    renderGrid(books);
  }

  async function delBook(book) {
    if (!confirm(`Delete "${book.title}" from your library?`)) return;
    await window.flipbook.removeBook(book.id);
    toast('Deleted ' + book.title);
    refresh();
  }

  function reportImport(res) {
    const imported = Array.isArray(res) ? res.length : res.imported.length;
    const failed = Array.isArray(res) ? 0 : res.failed;
    if (imported === 0 && failed === 0) toast('Nothing new to import');
    else toast(`Imported ${imported} book${imported === 1 ? '' : 's'}` + (failed ? `, ${failed} failed` : ''));
  }

  async function runImport(fn, busyMsg) {
    toast(busyMsg);
    try {
      reportImport(await fn());
    } catch (err) {
      toast('Import failed: ' + err.message);
    }
    refresh();
  }

  IMPORT_BTN.addEventListener('click', () => runImport(() => window.flipbook.importBooks(), 'Importing…'));
  IMPORT_FOLDER_BTN.addEventListener('click', () => runImport(() => window.flipbook.importFolder(), 'Scanning folder…'));
  EMPTY.addEventListener('click', () => IMPORT_BTN.click());

  SORT_SEL.addEventListener('change', () => {
    state.sort = SORT_SEL.value;
    refresh();
  });

  $('side').addEventListener('click', (e) => {
    const it = e.target.closest('.f-item');
    if (!it) return;
    state.folderId = it.dataset.folder || null;
    refresh();
  });

  document.addEventListener('dragover', (e) => e.preventDefault());
  document.addEventListener('drop', (e) => {
    e.preventDefault();
    if (LIB.style.display === 'none') return;
    const files = [...e.dataTransfer.files].filter((f) => f.name.toLowerCase().endsWith('.pdf'));
    if (files.length === 0) return;
    toast(`Importing ${files.length} file${files.length === 1 ? '' : 's'}…`);
    (async () => {
      let imported = 0, failed = 0;
      for (const f of files) {
        try {
          const r = await window.flipbook.importPaths(f);
          imported += r.imported.length;
          failed += r.failed;
        } catch (err) {
          failed++;
        }
      }
      toast(`Imported ${imported} book${imported === 1 ? '' : 's'}` + (failed ? `, ${failed} failed` : ''));
      refresh();
    })();
  });

  refresh();
  window.refreshLibrary = refresh;
})();
