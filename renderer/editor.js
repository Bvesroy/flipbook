(() => {
  const $ = (id) => document.getElementById(id);
  const ED = $('ed'), GRID = $('edGrid'), TITLE = $('edTitle');
  const ROTATE = $('edRotateBtn'), DELETE = $('edDeleteBtn'), EXTRACT = $('edExtractBtn'), MERGE = $('edMergeBtn');
  const ALL = $('edSelectAllBtn'), NONE = $('edSelectNoneBtn');
  const MODAL = $('edModal'), MODAL_LIST = $('edModalList');

  let currentId = null;
  let bookTitle = '';
  let pages = [];
  const selected = new Set();
  let dragSrc = null;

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

  function setBusy(busy) {
    ED.classList.toggle('busy', busy);
  }

  function syncBar() {
    const n = selected.size;
    ROTATE.disabled = n === 0 || pages.length === 0;
    DELETE.disabled = n === 0 || n >= pages.length || pages.length === 0;
    EXTRACT.disabled = n === 0 || pages.length === 0;
    MERGE.disabled = pages.length === 0;
    ALL.disabled = pages.length === 0 || n === pages.length;
    NONE.disabled = n === 0;
  }

  function thumb(p, i) {
    const el = document.createElement('div');
    el.className = 'ed-thumb';
    el.dataset.i = i;
    el.draggable = true;
    const img = document.createElement('img');
    img.src = p.dataUrl;
    img.draggable = false;
    img.alt = 'Page ' + (i + 1);
    el.appendChild(img);
    const pg = document.createElement('div');
    pg.className = 'pg';
    pg.textContent = i + 1;
    el.appendChild(pg);
    el.addEventListener('click', () => {
      if (el.classList.contains('sel')) {
        el.classList.remove('sel');
        selected.delete(i);
      } else {
        el.classList.add('sel');
        selected.add(i);
      }
      syncBar();
    });
    el.addEventListener('dragstart', (e) => {
      dragSrc = i;
      el.classList.add('drag');
      e.dataTransfer.effectAllowed = 'move';
      e.dataTransfer.setData('text/plain', String(i));
    });
    el.addEventListener('dragend', () => {
      el.classList.remove('drag');
      dragSrc = null;
    });
    el.addEventListener('dragover', (e) => e.preventDefault());
    el.addEventListener('drop', (e) => {
      e.preventDefault();
      if (dragSrc == null || dragSrc === i) return;
      const kids = [...GRID.children];
      const from = kids.findIndex((c) => Number(c.dataset.i) === dragSrc);
      const to = kids.findIndex((c) => Number(c.dataset.i) === i);
      if (from < 0 || to < 0 || from === to) return;
      const node = kids[from];
      GRID.insertBefore(node, to > from ? kids[to + 1] : kids[to]);
      applyReorder();
    });
    return el;
  }

  async function applyReorder() {
    const order = [...GRID.children].map((c) => Number(c.dataset.i));
    if (order.length < 2) return;
    setBusy(true);
    try {
      await window.flipbook.editor.reorder(currentId, order);
      toast('Saved');
      await refreshGrid();
    } catch (err) {
      toast('Reorder failed: ' + err.message);
      await refreshGrid();
    }
    setBusy(false);
  }

  async function refreshGrid() {
    const res = await window.flipbook.editor.listPages(currentId);
    pages = res.pages || [];
    selected.clear();
    GRID.innerHTML = '';
    if (pages.length === 0) {
      const empty = document.createElement('div');
      empty.className = 'ed-empty';
      empty.textContent = 'No pages left';
      GRID.appendChild(empty);
    } else {
      for (let i = 0; i < pages.length; i++) GRID.appendChild(thumb(pages[i], i));
    }
    TITLE.textContent = `${bookTitle} — ${pages.length} page${pages.length === 1 ? '' : 's'}`;
    syncBar();
  }

  async function runOp(label, fn) {
    setBusy(true);
    try {
      const res = await fn();
      if (res && res.created) {
        toast('Saved — created ' + (res.created.title || 'new book'));
      } else {
        toast('Saved');
      }
      await refreshGrid();
      if (res && res.refreshLib) {
        if (typeof window.refreshLibrary === 'function') window.refreshLibrary();
      }
    } catch (err) {
      toast(label + ' failed: ' + err.message);
    }
    setBusy(false);
  }

  ROTATE.addEventListener('click', () => {
    if (selected.size === 0) return;
    runOp('Rotate', () => window.flipbook.editor.rotate(currentId, [...selected], 90));
  });

  DELETE.addEventListener('click', () => {
    const n = selected.size;
    if (n === 0 || n >= pages.length) return;
    if (!confirm(`Delete ${n} page${n === 1 ? '' : 's'}? A backup is saved first.`)) return;
    runOp('Delete', () => window.flipbook.editor.delete(currentId, [...selected]));
  });

  EXTRACT.addEventListener('click', () => {
    if (selected.size === 0) return;
    runOp('Extract', async () => {
      const created = await window.flipbook.editor.extract(currentId, [...selected]);
      return { created, refreshLib: true };
    });
  });

  MERGE.addEventListener('click', openMerge);
  ALL.addEventListener('click', () => {
    for (const el of GRID.querySelectorAll('.ed-thumb')) {
      el.classList.add('sel');
      selected.add(Number(el.dataset.i));
    }
    syncBar();
  });
  NONE.addEventListener('click', () => {
    for (const el of GRID.querySelectorAll('.ed-thumb')) el.classList.remove('sel');
    selected.clear();
    syncBar();
  });

  async function openMerge() {
    MODAL_LIST.innerHTML = '';
    let books = [];
    try {
      books = await window.flipbook.listBooks({});
    } catch (err) {
      toast('Merge failed: ' + err.message);
      return;
    }
    for (const b of books) {
      if (Number(b.id) === currentId) continue;
      const el = document.createElement('div');
      el.className = 'ed-mbook';
      const name = document.createElement('span');
      name.textContent = b.title;
      const meta = document.createElement('span');
      meta.className = 'mp';
      meta.textContent = b.page_count ? b.page_count + ' pages' : 'PDF';
      el.appendChild(name);
      el.appendChild(meta);
      el.addEventListener('click', () => doMerge(b));
      MODAL_LIST.appendChild(el);
    }
    if (MODAL_LIST.children.length === 0) {
      const el = document.createElement('div');
      el.className = 'ed-mbook';
      el.textContent = 'No other books to merge';
      MODAL_LIST.appendChild(el);
    }
    MODAL.classList.remove('hide');
  }

  async function doMerge(other) {
    if (!confirm(`Merge "${other.title}" into "${bookTitle}"? The current book is replaced; the other book stays.`)) return;
    MODAL.classList.add('hide');
    runOp('Merge', async () => {
      await window.flipbook.editor.merge(currentId, other.id);
      return { refreshLib: true };
    });
  }

  $('edModalClose').addEventListener('click', () => MODAL.classList.add('hide'));
  MODAL.addEventListener('click', (e) => {
    if (e.target === MODAL) MODAL.classList.add('hide');
  });

  $('edBackBtn').addEventListener('click', () => {
    ED.style.display = 'none';
    const libEl = $('lib');
    if (libEl) libEl.style.display = 'flex';
    if (typeof window.refreshLibrary === 'function') window.refreshLibrary();
  });

  window.openEditor = async function openEditor(book) {
    currentId = Number(book.id);
    try {
      const info = await window.flipbook.editor.open(currentId);
      bookTitle = info.title || 'Book';
    } catch (err) {
      toast('Open failed: ' + err.message);
      return;
    }
    const libEl = $('lib');
    if (libEl) libEl.style.display = 'none';
    const vw = $('vw');
    if (vw) vw.style.display = 'none';
    ED.style.display = 'flex';
    await refreshGrid();
  };
})();
