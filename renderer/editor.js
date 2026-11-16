/* ============================================================================
   Page editor: rotate, delete, reorder, extract and merge pages.
   Operations and main-process handlers are unchanged; the surface and the
   selection model follow the new design system.
   ========================================================================== */
(() => {
  const { $, toast, confirm: confirmDialog } = window.FB;
  const editor = $('editor');
  const grid = $('editorGrid');
  const titleEl = $('editorTitle');
  const subtitleEl = $('editorSubtitle');

  const rotateBtn = $('edRotateBtn');
  const deleteBtn = $('edDeleteBtn');
  const extractBtn = $('edExtractBtn');
  const mergeBtn = $('edMergeBtn');
  const allBtn = $('edSelectAllBtn');
  const noneBtn = $('edSelectNoneBtn');

  let currentId = null;
  let bookTitle = '';
  let pages = [];
  const selected = new Set();
  let dragSrc = null;
  let busy = false;

  function setBusy(state) {
    busy = state;
    editor.style.opacity = state ? '0.6' : '1';
    editor.style.pointerEvents = state ? 'none' : 'auto';
  }

  function syncBar() {
    const n = selected.size;
    rotateBtn.disabled = n === 0 || pages.length === 0 || busy;
    deleteBtn.disabled = n === 0 || n >= pages.length || pages.length === 0 || busy;
    extractBtn.disabled = n === 0 || pages.length === 0 || busy;
    mergeBtn.disabled = pages.length === 0 || busy;
    allBtn.disabled = pages.length === 0 || n === pages.length || busy;
    noneBtn.disabled = n === 0 || busy;
    subtitleEl.textContent = pages.length
      ? `${pages.length} pages${n ? ` · ${n} selected` : ''}`
      : '';
  }

  function thumb(page, index) {
    const el = document.createElement('div');
    el.className = 'pagethumb';
    el.dataset.i = String(index);
    el.tabIndex = 0;
    el.draggable = true;
    el.setAttribute('role', 'checkbox');
    el.setAttribute('aria-checked', 'false');
    el.setAttribute('aria-label', `Page ${index + 1}`);

    const img = document.createElement('img');
    img.src = page.dataUrl;
    img.draggable = false;
    img.alt = '';
    img.loading = 'lazy';
    el.appendChild(img);

    const num = document.createElement('div');
    num.className = 'pagethumb__num';
    num.textContent = String(index + 1);
    el.appendChild(num);

    const toggle = () => {
      if (el.classList.contains('is-selected')) {
        el.classList.remove('is-selected');
        el.setAttribute('aria-checked', 'false');
        selected.delete(index);
      } else {
        el.classList.add('is-selected');
        el.setAttribute('aria-checked', 'true');
        selected.add(index);
      }
      syncBar();
    };

    el.addEventListener('click', toggle);
    el.addEventListener('keydown', (e) => {
      if (e.key === ' ' || e.key === 'Enter') {
        e.preventDefault();
        toggle();
      }
    });

    el.addEventListener('dragstart', (e) => {
      dragSrc = index;
      el.classList.add('is-drag');
      e.dataTransfer.effectAllowed = 'move';
      e.dataTransfer.setData('text/plain', String(index));
    });
    el.addEventListener('dragend', () => {
      el.classList.remove('is-drag');
      dragSrc = null;
    });
    el.addEventListener('dragover', (e) => {
      e.preventDefault();
      e.dataTransfer.dropEffect = 'move';
    });
    el.addEventListener('drop', (e) => {
      e.preventDefault();
      const from = dragSrc;
      if (from == null || from === index) return;
      const order = pages.map((_, i) => i);
      const [moved] = order.splice(from, 1);
      order.splice(index, 0, moved);
      runOp('Reorder', () => window.flipbook.editor.reorder(currentId, order));
    });

    return el;
  }

  function renderGrid() {
    grid.replaceChildren();
    pages.forEach((p, i) => grid.appendChild(thumb(p, i)));
  }

  async function refreshGrid() {
    grid.replaceChildren();
    const loading = document.createElement('div');
    loading.className = 'panel-empty';
    loading.textContent = 'Rendering pages…';
    grid.appendChild(loading);
    let res;
    try {
      res = await window.flipbook.editor.listPages(currentId);
    } catch (err) {
      grid.replaceChildren();
      toast('Could not load pages: ' + err.message, { kind: 'error' });
      return;
    }
    pages = (res && res.pages) || [];
    selected.clear();
    renderGrid();
    syncBar();
  }

  async function runOp(label, fn) {
    if (busy) return;
    setBusy(true);
    try {
      const out = await fn();
      if (out && out.created) {
        toast(`${label}: “${out.created.title}” added to your library`);
      } else {
        toast(`${label} complete`);
      }
      await refreshGrid();
      if (window.Library && window.Library.refresh) window.Library.refresh();
    } catch (err) {
      toast(`${label} failed: ${err.message}`, { kind: 'error' });
    }
    setBusy(false);
  }

  rotateBtn.addEventListener('click', () => {
    if (selected.size === 0) return;
    runOp('Rotate', () => window.flipbook.editor.rotate(currentId, [...selected], 90));
  });

  deleteBtn.addEventListener('click', async () => {
    const n = selected.size;
    if (n === 0 || n >= pages.length) return;
    const ok = await confirmDialog(
      `Delete ${n} ${n === 1 ? 'page' : 'pages'}?`,
      'A backup of this book is saved before pages are removed.',
      { confirm: 'Delete Pages', danger: true }
    );
    if (!ok) return;
    runOp('Delete', () => window.flipbook.editor.delete(currentId, [...selected]));
  });

  extractBtn.addEventListener('click', () => {
    if (selected.size === 0) return;
    runOp('Extract', async () => {
      const created = await window.flipbook.editor.extract(currentId, [...selected]);
      return { created };
    });
  });

  mergeBtn.addEventListener('click', async () => {
    let books = [];
    try {
      books = await window.flipbook.listBooks({});
    } catch (err) {
      toast('Could not list books: ' + err.message, { kind: 'error' });
      return;
    }
    const others = books.filter((b) => Number(b.id) !== currentId);
    if (others.length === 0) {
      toast('There is no other book to merge with');
      return;
    }

    // A sheet with the candidate books.
    const sheet = await new Promise((resolve) => {
      const scrim = document.createElement('div');
      scrim.className = 'modal-scrim';
      const box = document.createElement('div');
      box.className = 'modal';
      box.style.width = '380px';

      const h = document.createElement('h2');
      h.className = 'modal__title';
      h.textContent = 'Merge With…';

      const help = document.createElement('p');
      help.className = 'modal__body';
      help.textContent = `Choose a book to append to “${bookTitle}”. The current book is replaced; a backup is saved first.`;

      const list = document.createElement('div');
      list.style.display = 'flex';
      list.style.flexDirection = 'column';
      list.style.gap = '2px';
      list.style.maxHeight = '260px';
      list.style.overflowY = 'auto';

      for (const b of others) {
        const item = document.createElement('button');
        item.className = 'menuitem';
        item.type = 'button';
        const name = document.createElement('span');
        name.textContent = b.title;
        const meta = document.createElement('span');
        meta.className = 'metarow__key';
        meta.textContent = b.page_count ? `${b.page_count} pages` : '';
        item.appendChild(name);
        item.appendChild(meta);
        item.addEventListener('click', () => {
          scrim.remove();
          resolve(b);
        });
        list.appendChild(item);
      }

      const actions = document.createElement('div');
      actions.className = 'modal__actions';
      const cancel = document.createElement('button');
      cancel.className = 'btn btn--quiet';
      cancel.type = 'button';
      cancel.textContent = 'Cancel';
      cancel.addEventListener('click', () => {
        scrim.remove();
        resolve(null);
      });
      actions.appendChild(cancel);

      box.appendChild(h);
      box.appendChild(help);
      box.appendChild(list);
      box.appendChild(actions);
      scrim.appendChild(box);
      document.body.appendChild(scrim);
      cancel.focus();
    });

    if (!sheet) return;
    runOp('Merge', () => window.flipbook.editor.merge(currentId, sheet.id));
  });

  allBtn.addEventListener('click', () => {
    pages.forEach((_, i) => selected.add(i));
    grid.querySelectorAll('.pagethumb').forEach((el) => {
      el.classList.add('is-selected');
      el.setAttribute('aria-checked', 'true');
    });
    syncBar();
  });

  noneBtn.addEventListener('click', () => {
    selected.clear();
    grid.querySelectorAll('.pagethumb').forEach((el) => {
      el.classList.remove('is-selected');
      el.setAttribute('aria-checked', 'false');
    });
    syncBar();
  });

  $('editorBack').addEventListener('click', () => {
    editor.hidden = true;
    if (window.Library && window.Library.refresh) window.Library.refresh();
  });

  document.addEventListener('keydown', (e) => {
    if (editor.hidden) return;
    if (e.key === 'Escape') {
      editor.hidden = true;
      if (window.Library && window.Library.refresh) window.Library.refresh();
    } else if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'a') {
      e.preventDefault();
      allBtn.click();
    }
  });

  window.Library = window.Library || {};
  window.Library.editBook = async function editBook(book) {
    currentId = Number(book.id);
    try {
      const info = await window.flipbook.editor.open(currentId);
      bookTitle = info.title || 'Book';
    } catch (err) {
      toast('Could not open the editor: ' + err.message, { kind: 'error' });
      return;
    }
    titleEl.textContent = bookTitle;
    editor.hidden = false;
    await refreshGrid();
  };
})();
