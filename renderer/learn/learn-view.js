/* ============================================================================
   Learn — view controller.

   `LearnView.paint()` is called by `Library.render()` for `view === 'learn'`,
   the same way the folder, journal and explorer surfaces are mounted. It reads
   the current surface from the store, fetches exactly that surface from the
   main process, and renders it. Mutations re-fetch instead of patching the DOM,
   so an optimistic order can never disagree with `learn_course_books.position`.

   The surface ids live in the store, not here, which means history back/forward
   and a window reload both return the reader to the same course or folder.
   ========================================================================== */
(() => {
  'use strict';

  const {
    el,
    icon,
    button,
    toast,
    modal,
    pickBooks,
    presetPicker,
    coverInto,
    plural,
    fmtRelative
  } = window.Learn;

  const L = () => window.Learn.requireApi();

  let host = null;
  let sortables = [];
  let cleanups = [];
  let requestId = 0;

  function state() {
    return window.Store.state;
  }

  function cleanup() {
    for (const sorter of sortables) {
      if (sorter && sorter.destroy) sorter.destroy();
    }
    sortables = [];
    for (const fn of cleanups) {
      try {
        fn();
      } catch (_) {}
    }
    cleanups = [];
  }

  function skeleton() {
    const wrap = el('div', 'learn');
    const head = el('div', 'learn__head');
    const text = el('div');
    text.appendChild(el('div', 'learn__eyebrow', 'Learn'));
    text.appendChild(el('h1', 'learn__title', 'Loading your learning workspace'));
    head.appendChild(text);
    wrap.appendChild(head);
    const grid = el('div', 'learn-grid');
    for (let i = 0; i < 4; i += 1) {
      const card = el('div', 'lcard');
      const cover = el('div', 'lcard__cover');
      cover.style.background = 'var(--bg-hover)';
      card.appendChild(cover);
      grid.appendChild(card);
    }
    wrap.appendChild(grid);
    return wrap;
  }

  function errorPanel(err) {
    const wrap = el('div', 'learn');
    const box = el('div', 'lempty');
    const badge = el('div', 'lempty__icon');
    badge.appendChild(icon('warning', 18));
    box.appendChild(badge);
    box.appendChild(el('div', 'lempty__title', 'Learn could not load'));
    box.appendChild(el('div', 'lempty__body', err && err.message ? err.message : 'Unknown error'));
    const retry = button('Try again', { cls: 'btn btn--quiet', iconName: 'refresh' });
    retry.addEventListener('click', () => refresh());
    box.appendChild(retry);
    wrap.appendChild(box);
    return wrap;
  }

  /** Flat folder list -> nested tree, without mutating the rows. */
  function nestFolders(flat) {
    const byId = new Map();
    for (const folder of flat) byId.set(folder.id, { ...folder, children: [] });
    const roots = [];
    for (const folder of byId.values()) {
      if (folder.parentId != null && byId.has(folder.parentId)) byId.get(folder.parentId).children.push(folder);
      else roots.push(folder);
    }
    return roots;
  }

  async function fetchSurface(surface, s) {
    if (surface === 'folder') {
      const [folders, detail] = await Promise.all([
        L().folders.list(),
        s.learnFolderId == null ? Promise.resolve(null) : L().folders.get(s.learnFolderId)
      ]);
      return { surface, folders: nestFolders(folders), detail };
    }
    if (surface === 'course') {
      if (s.learnCourseId == null) return { surface, course: null };
      const course = await L().courses.get(s.learnCourseId);
      return { surface, course };
    }
    if (surface === 'category') {
      if (s.learnCategoryId == null) return { surface, category: null };
      const [categories, books, folders, courses] = await Promise.all([
        L().categories.list(),
        L().categories.books(s.learnCategoryId),
        L().folders.list(),
        L().courses.list()
      ]);
      const category = categories.find((c) => Number(c.id) === Number(s.learnCategoryId)) || null;
      return {
        surface,
        category,
        detail: category
          ? {
              books,
              folders: folders.filter((f) => Number(f.categoryId) === Number(category.id)),
              courses: courses.filter((c) => Number(c.categoryId) === Number(category.id))
            }
          : { books: [], folders: [], courses: [] }
      };
    }
    const snapshot = await L().dashboard();
    return { surface: 'home', snapshot };
  }

  async function paint(target) {
    host = target || document.getElementById('content');
    if (!host) return;
    cleanup();
    const s = state();
    const surface = s.learnSurface || 'home';
    host.classList.add('content--learn');
    if (surface === 'batch3') {
      if (window.Learn3 && typeof window.Learn3.mount === 'function') window.Learn3.mount(host);
      else host.replaceChildren(errorPanel(new Error('Advanced learning module is unavailable.')));
      return;
    }
    host.replaceChildren(skeleton());
    const token = ++requestId;
    try {
      const data = await fetchSurface(surface, s);
      if (token !== requestId) return;
      paintSurface(data);
    } catch (err) {
      if (token !== requestId) return;
      host.replaceChildren(errorPanel(err));
      toast(`Learn: ${err.message}`, { kind: 'error' });
    }
  }

  function paintSurface(data) {
    let node;
    if (data.surface === 'folder') {
      const detail = data.detail;
      node = window.LearnFolders.renderFolder(
        {
          folder: detail ? detail : null,
          path: detail ? detail.path || [] : [],
          books: detail ? detail.books || [] : [],
          children: detail ? detail.children || [] : [],
          progress: detail ? detail.progress || {} : {},
          tree: data.folders
        },
        { sortables, cleanups }
      );
    } else if (data.surface === 'course') {
      if (!data.course) {
        node = errorPanel(new Error('That course no longer exists.'));
      } else {
        node = window.LearnCourses.renderCourse(data.course, { sortables });
      }
    } else if (data.surface === 'category') {
      if (!data.category) node = errorPanel(new Error('That category no longer exists.'));
      else node = window.LearnDashboard.renderCategory(data.category, data.detail);
    } else {
      node = window.LearnDashboard.renderDashboard(data.snapshot);
      // Additive entry point: the existing dashboard is untouched apart from
      // one button that opens the Batch 3 learning university surface.
      if (node && typeof node.prepend === 'function') {
        const open3 = button('Advanced learning →', { cls: 'btn btn--quiet' });
        open3.addEventListener('click', () => open('batch3'));
        node.prepend(open3);
      }
    }
    host.replaceChildren(node);
    void host.offsetWidth;
    host.classList.add('is-entering');
  }

  async function refresh({ silent = false } = {}) {
    if (!host) host = document.getElementById('content');
    if (state().view !== 'learn' || !host) return;
    const surface = state().learnSurface || 'home';
    if (surface === 'batch3') {
      if (window.Learn3 && typeof window.Learn3.mount === 'function') window.Learn3.mount(host);
      return;
    }
    try {
      const data = await fetchSurface(surface, state());
      paintSurface(data);
    } catch (err) {
      if (!silent) toast(`Learn: ${err.message}`, { kind: 'error' });
    }
  }

  /* ------------------------------------------------------------ navigation */

  function open(surface, options = {}) {
    const patch = {
      learnSurface: surface || 'home',
      learnFolderId: surface === 'folder' ? options.folderId ?? null : null,
      learnCourseId: surface === 'course' ? options.courseId ?? null : null,
      learnCategoryId: surface === 'category' ? options.categoryId ?? null : null
    };
    if (state().view !== 'learn') {
      window.Store.navigate('learn', patch);
    } else {
      window.Store.set(patch);
    }
    if (window.Library && window.Library.refresh) return window.Library.refresh();
    return paint(host);
  }

  function goHome() {
    return open('home');
  }

  function openFolder(id) {
    if (id == null) return open('folder', { folderId: null });
    L().touch('folder', id).catch(() => {});
    return open('folder', { folderId: id });
  }

  function openCourse(id) {
    if (id == null) return open('course', { courseId: null });
    L().touch('course', id).catch(() => {});
    return open('course', { courseId: id });
  }

  function openCategory(id) {
    return open('category', { categoryId: id });
  }

  /* ---------------------------------------------------------------- menus */

  function menuAt(x, y, items) {
    const menu = el('div', 'popover popover--context');
    menu.style.position = 'fixed';
    menu.style.top = `${Math.min(y, window.innerHeight - 40 - items.length * 30)}px`;
    menu.style.left = `${Math.min(x, window.innerWidth - 220)}px`;
    menu.style.transformOrigin = 'top left';
    for (const item of items) {
      if (item.separator) {
        const sep = el('div');
        sep.style.height = '1px';
        sep.style.margin = '4px 6px';
        sep.style.background = 'var(--border-hairline)';
        menu.appendChild(sep);
        continue;
      }
      const btn = el('button', 'menuitem');
      btn.type = 'button';
      btn.textContent = item.label;
      if (item.danger) btn.style.color = 'var(--danger)';
      btn.addEventListener('click', () => {
        menu.remove();
        Promise.resolve(item.run()).catch((err) => toast(err.message, { kind: 'error' }));
      });
      menu.appendChild(btn);
    }
    document.body.appendChild(menu);
    const close = (event) => {
      if (!menu.contains(event.target)) {
        menu.remove();
        document.removeEventListener('mousedown', close, true);
      }
    };
    setTimeout(() => document.addEventListener('mousedown', close, true), 0);
    return menu;
  }

  function entityMenu(anchor, kind, entity) {
    const rect = anchor && anchor.getBoundingClientRect ? anchor.getBoundingClientRect() : { left: 100, bottom: 100 };
    const x = Math.round(rect.left);
    const y = Math.round(rect.bottom + 4);
    if (kind === 'course') {
      menuAt(x, y, [
        { label: 'Open', run: () => openCourse(entity.id) },
        { label: 'Edit details…', run: () => editCourse(entity) },
        {
          label: 'Add books…',
          run: async () => {
            const ids = await pickBooks({ title: `Add books to ${entity.title}` });
            if (ids && ids.length) {
              await L().courses.addBooks(entity.id, ids, {});
              toast(`${plural(ids.length, 'book')} added`);
              await refresh();
            }
          }
        },
        { label: 'Export this course…', run: () => exportBundle({ scope: 'course', id: entity.id }) },
        { label: 'Assign category…', run: () => assignCategory('course', entity) },
        { separator: true },
        { label: 'Delete course…', danger: true, run: () => deleteEntity('course', entity) }
      ]);
      return;
    }
    if (kind === 'folder') {
      menuAt(x, y, [
        { label: 'Open', run: () => openFolder(entity.id) },
        { label: 'Edit details…', run: () => editFolder(entity) },
        { label: 'New sub-folder…', run: () => newFolder({ parentId: entity.id }) },
        {
          label: 'Add books…',
          run: async () => {
            const ids = await pickBooks({ title: `Add books to ${entity.name}` });
            if (ids && ids.length) {
              await L().folders.addBooks(entity.id, ids);
              toast(`${plural(ids.length, 'book')} added`);
              await refresh();
            }
          }
        },
        { label: 'Export this folder…', run: () => exportBundle({ scope: 'folder', id: entity.id }) },
        { label: 'Assign category…', run: () => assignCategory('folder', entity) },
        { separator: true },
        { label: 'Delete folder…', danger: true, run: () => deleteEntity('folder', entity) }
      ]);
      return;
    }
    if (kind === 'category') {
      menuAt(x, y, [
        { label: 'Open', run: () => openCategory(entity.id) },
        { label: 'Edit…', run: () => editCategory(entity) },
        { label: 'Add books…', run: () => addBooksToCategory(entity.id) },
        { separator: true },
        { label: 'Delete…', danger: true, run: () => deleteEntity('category', entity) }
      ]);
      return;
    }
  }

  function bookMenu(anchor, book, context = {}) {
    const rect = anchor && anchor.getBoundingClientRect ? anchor.getBoundingClientRect() : { left: 100, bottom: 100 };
    const items = [
      { label: 'Read', run: () => window.Learn.openBook(book) },
      {
        label: 'Open in classroom…',
        run: () => {
          /* deliberately absent: the reader is the only reading surface */
        }
      }
    ];
    if (context.scope === 'folder' && context.scopeId != null) {
      items.push({
        label: 'Remove from this folder',
        run: async () => {
          await L().folders.removeBook(context.scopeId, book.id);
          toast('Removed from folder — the book is still in the library');
          await refresh();
        }
      });
    }
    items.push({
      label: 'Mark complete',
      run: async () => {
        if (context.scope && context.scopeId != null) {
          await L().progress.setBookCompleted(context.scope, context.scopeId, book.id, true);
          await refresh();
        }
      }
    });
    menuAt(rect.left, rect.bottom + 4, items);
  }

  /* ---------------------------------------------------------------- forms */

  function folderForm(folder, { parentId = null, onSave } = {}) {
    const isEdit = !!folder;
    const body = el('div');
    body.style.display = 'flex';
    body.style.flexDirection = 'column';
    body.style.gap = 'var(--space-3)';

    const nameField = el('div', 'lfield');
    nameField.appendChild(el('label', null, 'Name'));
    const nameInput = el('input', 'input');
    nameInput.type = 'text';
    nameInput.value = folder ? folder.name : '';
    nameInput.placeholder = 'e.g. Quantum Mechanics';
    nameField.appendChild(nameInput);
    body.appendChild(nameField);

    const descField = el('div', 'lfield');
    descField.appendChild(el('label', null, 'Description'));
    const descInput = el('textarea');
    descInput.value = folder && folder.description ? folder.description : '';
    descField.appendChild(descInput);
    body.appendChild(descField);

    const row = el('div', 'lfield-row');
    const iconField = el('div', 'lfield');
    iconField.appendChild(el('label', null, 'Icon'));
    const iconSelect = el('select', 'input');
    for (const name of window.Learn.ICONS) {
      const opt = el('option', null, name);
      opt.value = name;
      if (folder && folder.icon === name) opt.selected = true;
      iconSelect.appendChild(opt);
    }
    iconField.appendChild(iconSelect);
    row.appendChild(iconField);

    const colorField = el('div', 'lfield');
    colorField.appendChild(el('label', null, 'Accent'));
    const colorInput = el('input', 'input');
    colorInput.type = 'color';
    colorInput.value = folder && folder.color ? folder.color : '#4a7c59';
    colorInput.style.padding = '2px';
    colorInput.style.height = '34px';
    colorField.appendChild(colorInput);
    row.appendChild(colorField);
    body.appendChild(row);

    let coverPreset = folder && folder.coverPreset ? folder.coverPreset : 'atlas';
    let coverPath = folder && folder.coverPath ? folder.coverPath : null;
    const coverField = el('div', 'lfield');
    coverField.appendChild(el('label', null, 'Cover'));
    const coverRow = el('div', 'lcover-actions');
    const preview = el('div', 'lcover-preview');
    const paintPreview = () => {
      preview.replaceChildren();
      const inner = el('div');
      inner.style.position = 'absolute';
      inner.style.inset = '0';
      coverInto(inner, { coverPreset, coverPath, icon: iconSelect.value }, { glyph: iconSelect.value });
      preview.appendChild(inner);
    };
    paintPreview();
    coverRow.appendChild(preview);
    const upload = button('Upload image…', { cls: 'btn btn--quiet', iconName: 'image' });
    upload.addEventListener('click', async () => {
      try {
        const picked = await L().covers.pick();
        if (picked && !picked.canceled && picked.path) {
          coverPath = picked.path;
          paintPreview();
        }
      } catch (err) {
        toast(err.message, { kind: 'error' });
      }
    });
    const clear = button('Use preset', { cls: 'btn btn--quiet' });
    clear.addEventListener('click', () => {
      coverPath = null;
      paintPreview();
    });
    coverRow.append(upload, clear);
    coverField.appendChild(coverRow);
    coverField.appendChild(
      presetPicker(coverPreset, (preset) => {
        coverPreset = preset;
        coverPath = null;
        paintPreview();
      })
    );
    body.appendChild(coverField);

    iconSelect.addEventListener('change', paintPreview);

    modal({
      title: isEdit ? 'Edit folder' : 'New learning folder',
      body,
      actions: [
        { label: 'Cancel', run: ({ close }) => close() },
        {
          label: isEdit ? 'Save' : 'Create folder',
          cls: 'btn btn--primary',
          run: async ({ close }) => {
            const name = nameInput.value.trim();
            if (!name) {
              nameInput.focus();
              return;
            }
            close();
            try {
              await onSave({
                name,
                description: descInput.value.trim() || null,
                icon: iconSelect.value,
                color: colorInput.value,
                coverPreset,
                coverPath,
                parentId: folder ? folder.parentId : parentId
              });
            } catch (err) {
              toast(err.message, { kind: 'error' });
            }
          }
        }
      ]
    });
  }

  function newFolder(options = {}) {
    folderForm(null, {
      parentId: options.parentId ?? null,
      onSave: async (values) => {
        const created = await L().folders.create(values);
        toast('Folder created');
        await refresh();
        if (created && created.id != null && options.openAfter !== false) openFolder(created.id);
      }
    });
  }

  function editFolder(folder) {
    folderForm(folder, {
      onSave: async (values) => {
        await L().folders.update(folder.id, values);
        toast('Folder updated');
        await refresh();
      }
    });
  }

  function newCourse() {
    window.LearnCourses.courseForm(null, async (values) => {
      const created = await L().courses.create(values);
      toast('Course created — add the first book');
      await refresh();
      if (created && created.id != null) {
        openCourse(created.id);
        const ids = await pickBooks({ title: 'Add the first books to this course' });
        if (ids && ids.length) {
          await L().courses.addBooks(created.id, ids, {});
          await refresh();
        }
      }
    });
  }

  function editCourse(course) {
    window.LearnCourses.courseForm(course, async (values) => {
      await L().courses.update(course.id, values);
      toast('Course updated');
      await refresh();
    });
  }

  function categoryForm(category, onSave) {
    const body = el('div');
    body.style.display = 'flex';
    body.style.flexDirection = 'column';
    body.style.gap = 'var(--space-3)';
    const nameField = el('div', 'lfield');
    nameField.appendChild(el('label', null, 'Name'));
    const nameInput = el('input', 'input');
    nameInput.type = 'text';
    nameInput.value = category ? category.name : '';
    nameInput.placeholder = 'e.g. Particle Physics';
    nameField.appendChild(nameInput);
    body.appendChild(nameField);

    const descField = el('div', 'lfield');
    descField.appendChild(el('label', null, 'Description'));
    const descInput = el('textarea');
    descInput.value = category && category.description ? category.description : '';
    descField.appendChild(descInput);
    body.appendChild(descField);

    const row = el('div', 'lfield-row');
    const iconField = el('div', 'lfield');
    iconField.appendChild(el('label', null, 'Icon'));
    const iconSelect = el('select', 'input');
    for (const name of window.Learn.ICONS) {
      const opt = el('option', null, name);
      opt.value = name;
      if (category && category.icon === name) opt.selected = true;
      iconSelect.appendChild(opt);
    }
    iconField.appendChild(iconSelect);
    row.appendChild(iconField);

    const colorField = el('div', 'lfield');
    colorField.appendChild(el('label', null, 'Color'));
    const colorInput = el('input', 'input');
    colorInput.type = 'color';
    colorInput.value = category && category.color ? category.color : '#3b6ea5';
    colorInput.style.padding = '2px';
    colorInput.style.height = '34px';
    colorField.appendChild(colorInput);
    row.appendChild(colorField);
    body.appendChild(row);

    modal({
      title: category ? 'Edit category' : 'New category',
      body,
      actions: [
        { label: 'Cancel', run: ({ close }) => close() },
        {
          label: category ? 'Save' : 'Create',
          cls: 'btn btn--primary',
          run: async ({ close }) => {
            const name = nameInput.value.trim();
            if (!name) {
              nameInput.focus();
              return;
            }
            close();
            try {
              await onSave({ name, description: descInput.value.trim() || null, icon: iconSelect.value, color: colorInput.value });
            } catch (err) {
              toast(err.message, { kind: 'error' });
            }
          }
        }
      ]
    });
  }

  function newCategory() {
    categoryForm(null, async (values) => {
      await L().categories.create(values);
      toast('Category created');
      await refresh();
    });
  }

  function editCategory(category) {
    categoryForm(category, async (values) => {
      await L().categories.update(category.id, values);
      toast('Category updated');
      await refresh();
    });
  }

  function assignCategory(kind, entity) {
    L()
      .categories.list()
      .then((categories) => {
        const body = el('div', 'lfield');
        body.appendChild(el('label', null, 'Category'));
        const select = el('select', 'input');
        const none = el('option', null, 'No category');
        none.value = '';
        select.appendChild(none);
        for (const category of categories) {
          const opt = el('option', null, category.name);
          opt.value = String(category.id);
          if (Number(entity.categoryId) === Number(category.id)) opt.selected = true;
          select.appendChild(opt);
        }
        body.appendChild(select);
        modal({
          title: `Category for ${entity.title || entity.name}`,
          body,
          actions: [
            { label: 'Cancel', run: ({ close }) => close() },
            {
              label: 'Assign',
              cls: 'btn btn--primary',
              run: async ({ close }) => {
                close();
                const categoryId = select.value === '' ? null : Number(select.value);
                if (kind === 'course') await L().courses.update(entity.id, { categoryId });
                else await L().folders.update(entity.id, { categoryId });
                await refresh();
              }
            }
          ]
        });
      })
      .catch((err) => toast(err.message, { kind: 'error' }));
  }

  async function deleteEntity(kind, entity) {
    const label = entity.title || entity.name;
    const warning = el('div');
    warning.style.display = 'flex';
    warning.style.flexDirection = 'column';
    warning.style.gap = 'var(--space-2)';
    warning.appendChild(el('p', null, `Delete “${label}”?`));
    const note = el(
      'p',
      null,
      kind === 'category'
        ? 'Books stay in the library and in their courses and folders. Only the grouping is removed.'
        : kind === 'folder'
          ? 'Books stay in the library. Nested folders are removed from this view; no PDF is deleted.'
          : 'The course structure is removed. Books stay in the library and in every other course.'
    );
    note.style.color = 'var(--fg-secondary)';
    warning.appendChild(note);
    modal({
      title: 'Confirm delete',
      body: warning,
      actions: [
        { label: 'Keep it', run: ({ close }) => close() },
        {
          label: 'Delete',
          cls: 'btn btn--danger',
          run: async ({ close }) => {
            close();
            try {
              if (kind === 'course') await L().courses.remove(entity.id);
              else if (kind === 'folder') await L().folders.remove(entity.id);
              else await L().categories.remove(entity.id);
              toast('Deleted — no books were removed');
              if (state().learnSurface === kind && Number(entity.id) === Number(state()[`learn${kind[0].toUpperCase()}${kind.slice(1)}Id`])) {
                await open('home');
              } else {
                await refresh();
              }
            } catch (err) {
              toast(err.message, { kind: 'error' });
            }
          }
        }
      ]
    });
  }

  /* ------------------------------------------------------------- mutations */

  async function addBooksToCourse(courseId) {
    const course = await L().courses.get(courseId);
    if (!course) return;
    const existing = (course.books || []).map((entry) => entry.book.id);
    const ids = await pickBooks({ title: `Add books to ${course.title}`, exclude: existing });
    if (!ids || !ids.length) return;
    try {
      await L().courses.addBooks(courseId, ids, {});
      toast(`${plural(ids.length, 'book')} added to the course`);
      await refresh();
    } catch (err) {
      toast(err.message, { kind: 'error' });
    }
  }

  async function addBooksToFolder(folderId) {
    let existing = [];
    if (folderId != null) {
      const detail = await L().folders.get(folderId);
      existing = (detail && detail.books ? detail.books : []).map((entry) => entry.book.id);
    }
    const ids = await pickBooks({ title: 'Add books to the folder', exclude: existing });
    if (!ids || !ids.length) return;
    try {
      if (folderId == null) {
        const created = await L().folders.create({ name: 'New folder' });
        await L().folders.addBooks(created.id, ids);
        toast(`${plural(ids.length, 'book')} added to a new folder`);
        await refresh();
        openFolder(created.id);
        return;
      }
      await L().folders.addBooks(folderId, ids);
      toast(`${plural(ids.length, 'book')} added`);
      await refresh();
    } catch (err) {
      toast(err.message, { kind: 'error' });
    }
  }

  async function addBooksToCategory(categoryId) {
    const ids = await pickBooks({ title: 'Add books to the category' });
    if (!ids || !ids.length) return;
    try {
      await L().categories.addBooks(categoryId, ids);
      toast(`${plural(ids.length, 'book')} added`);
      await refresh();
    } catch (err) {
      toast(err.message, { kind: 'error' });
    }
  }

  async function removeBookFromCourse(courseId, entry) {
    try {
      await L().courses.removeBook(courseId, entry.book.id);
      toast('Removed from the course — the book is still in the library');
      await refresh();
    } catch (err) {
      toast(err.message, { kind: 'error' });
    }
  }

  async function removeBookFromFolder(folderId, book) {
    try {
      await L().folders.removeBook(folderId, book.id);
      toast('Removed from the folder — the book is still in the library');
      await refresh();
    } catch (err) {
      toast(err.message, { kind: 'error' });
    }
  }

  async function moveBookToFolder(bookId, toFolderId) {
    const s = state();
    const fromFolderId = s.learnSurface === 'folder' ? s.learnFolderId : null;
    try {
      if (fromFolderId != null) await L().folders.moveBook(bookId, fromFolderId, toFolderId);
      else await L().folders.addBooks(toFolderId, [bookId]);
      toast('Moved');
      await refresh();
    } catch (err) {
      toast(err.message, { kind: 'error' });
    }
  }

  function setSection(course, entry) {
    const body = el('div', 'lfield');
    body.appendChild(el('label', null, 'Section'));
    const input = el('input', 'input');
    input.type = 'text';
    input.placeholder = 'e.g. Foundations';
    input.value = entry.section || '';
    body.appendChild(input);
    modal({
      title: `Section for ${entry.book.title}`,
      body,
      actions: [
        { label: 'Clear', run: ({ close }) => { close(); L().courses.setSection(course.id, entry.book.id, null).then(() => refresh()); } },
        { label: 'Cancel', run: ({ close }) => close() },
        {
          label: 'Save',
          cls: 'btn btn--primary',
          run: async ({ close }) => {
            close();
            try {
              await L().courses.setSection(course.id, entry.book.id, input.value.trim() || null);
              await refresh();
            } catch (err) {
              toast(err.message, { kind: 'error' });
            }
          }
        }
      ]
    });
  }

  /* -------------------------------------------------------------- transfer */

  function transfer() {
    const body = el('div', 'ltransfer');

    function row(title, description, actions) {
      const wrap = el('div', 'ltransfer__row');
      const text = el('div', 'ltransfer__text');
      text.appendChild(el('strong', null, title));
      text.appendChild(el('span', null, description));
      wrap.appendChild(text);
      const buttons = el('div');
      buttons.style.display = 'flex';
      buttons.style.gap = 'var(--space-2)';
      for (const b of actions) buttons.appendChild(b);
      wrap.appendChild(buttons);
      return wrap;
    }

    const all = button('Export all', { cls: 'btn btn--quiet', iconName: 'download' });
    all.addEventListener('click', () => exportBundle({ scope: 'all' }));
    const learnOnly = button('Export Learn only', { cls: 'btn btn--quiet', iconName: 'download' });
    learnOnly.addEventListener('click', () => exportBundle({ scope: 'folders' }));
    body.appendChild(row('Export', 'Versioned JSON: categories, folders, courses, ordering and progress. Book references are remapped on import.', [all, learnOnly]));

    const importBtn = button('Import file…', { cls: 'btn btn--primary', iconName: 'upload' });
    importBtn.addEventListener('click', () => importFile());
    body.appendChild(row('Import', 'Validated before writing. Duplicate folders and courses are reused, never doubled. Nothing is overwritten silently.', [importBtn]));

    const full = button('Full backup…', { cls: 'btn btn--quiet', iconName: 'archive' });
    full.addEventListener('click', () => {
      if (window.BackupUI && window.BackupUI.open) window.BackupUI.open();
      else if (window.Library && window.Library.backup) window.Library.backup();
      else toast('Open Settings → Backup to run a full library backup');
    });
    body.appendChild(row('Full library backup', 'The archive includes data/learn.json and restores it in the same pass as books and progress.', [full]));

    const report = el('div', 'lreport');
    report.style.display = 'none';
    body.appendChild(report);

    modal({ title: 'Learn data', body, wide: true, actions: [{ label: 'Close', cls: 'btn btn--primary', run: ({ close }) => close() }] });
  }

  async function exportBundle({ scope = 'all', id = null } = {}) {
    try {
      const result = await L().exportFile({ scope, id });
      if (result && !result.canceled) toast(`Exported to ${result.path}`);
    } catch (err) {
      toast(`Export failed: ${err.message}`, { kind: 'error' });
    }
  }

  async function importFile() {
    try {
      const result = await L().importFile({ mode: 'merge' });
      if (!result || result.canceled) return;
      const report = result.report || {};
      const missing = Array.isArray(report.booksMissing) ? report.booksMissing.length : 0;
      const sum = (value) =>
        value && typeof value === 'object'
          ? (value.categories || 0) + (value.folders || 0) + (value.courses || 0)
          : Number(value) || 0;
      toast(
        `Imported: ${sum(report.created)} created, ${sum(report.reused)} reused, ${report.booksLinked || 0} books linked`
      );
      if (missing) toast(`${missing} referenced books are not in this library`, { kind: 'error' });
      await refresh();
    } catch (err) {
      toast(`Import failed: ${err.message}`, { kind: 'error' });
    }
  }

  window.Learn.actions = {
    goHome,
    openFolder,
    openCourse,
    openCategory,
    refresh,
    newCourse,
    editCourse,
    newFolder,
    editFolder,
    newCategory,
    editCategory,
    addBooksToCourse,
    addBooksToFolder,
    addBooksToCategory,
    removeBookFromCourse,
    removeBookFromFolder,
    moveBookToFolder,
    setSection,
    entityMenu,
    bookMenu,
    transfer,
    importFile,
    exportBundle,
    notifyChanged: () => {}
  };

  window.LearnView = {
    paint,
    refresh,
    open,
    goHome,
    openFolder,
    openCourse,
    openCategory,
    cleanup: () => {
      cleanup();
      if (host) host.classList.remove('content--learn');
      host = null;
    }
  };
})();
