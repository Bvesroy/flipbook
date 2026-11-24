/* ============================================================================
   Learn — course detail and builder.

   A course is an ordered list. The number in the badge is the position that
   gets persisted, so what the user sees is what the database holds: dropping a
   row calls `courses.reorderBooks` with the resulting id order, and the store
   renumbers densely from zero in one statement set.

   Completion is dual-source on purpose. The check button is a manual override
   (it survives a later page turn), and the reader writes progress through
   `books:saveProgress`, which the Learn store folds in with MAX semantics.
   ========================================================================== */
(() => {
  'use strict';

  const { el, icon, button, coverInto, meter, fmtPercent, fmtRelative, plural, openBook, modal, pickBooks, presetPicker, toast } = window.Learn;
  const { emptyState, sectionHead, linkButton } = window.LearnDashboard;

  function actions() {
    return (window.Learn && window.Learn.actions) || {};
  }

  function renderCourse(course, options = {}) {
    const act = actions();
    const root = el('div', 'learn');
    const page = el('div', 'ldetail');

    const crumbs = el('div', 'ldetail__crumbs');
    crumbs.appendChild(linkButton('Learn', () => act.goHome && act.goHome()));
    crumbs.appendChild(icon('chevron-right', 11));
    crumbs.appendChild(el('span', null, course.title));
    page.appendChild(crumbs);

    const head = el('div', 'ldetail__head');
    const cover = el('div', 'ldetail__cover');
    coverInto(cover, course, { glyph: course.icon || 'orbit' });
    head.appendChild(cover);

    const text = el('div');
    text.appendChild(el('h1', 'ldetail__title', course.title));
    if (course.description) text.appendChild(el('p', 'ldetail__desc', course.description));
    const meta = el('div', 'ldetail__meta');
    const progress = course.progress || {};
    meta.appendChild(el('span', null, plural(progress.total || course.books.length, 'book')));
    if (progress.completed) meta.appendChild(el('span', null, `${progress.completed} complete`));
    if (progress.remaining) meta.appendChild(el('span', null, `${progress.remaining} remaining`));
    if (progress.lastOpenedAt) meta.appendChild(el('span', null, `Last read ${fmtRelative(progress.lastOpenedAt)}`));
    text.appendChild(meta);

    const progressWrap = el('div', 'ldetail__progress');
    progressWrap.appendChild(meter(progress.percent || 0, { success: progress.total > 0 && progress.completed === progress.total }));
    progressWrap.appendChild(
      el('div', 'lprogress-label', `${progress.completed || 0}/${progress.total || 0} complete · ${fmtPercent(progress.percent || 0)}`)
    );
    text.appendChild(progressWrap);
    head.appendChild(text);

    const headActions = el('div', 'ldetail__actions');
    const addBooks = button('Add books', { cls: 'btn btn--primary', iconName: 'plus' });
    addBooks.addEventListener('click', () => act.addBooksToCourse && act.addBooksToCourse(course.id));
    const edit = button('Edit', { cls: 'btn btn--quiet', iconName: 'pencil' });
    edit.addEventListener('click', () => act.editCourse && act.editCourse(course));
    const more = button(null, { cls: 'btn btn--quiet', iconName: 'ellipsis' });
    more.setAttribute('aria-label', 'Course options');
    more.addEventListener('click', (event) => act.entityMenu && act.entityMenu(event.currentTarget, 'course', course));
    headActions.append(addBooks, edit, more);
    head.appendChild(headActions);
    page.appendChild(head);

    // -------------------------------------------------------------- resume --
    if (course.books.length) {
      const resumeSection = el('section', 'learn-section');
      resumeSection.appendChild(sectionHead('Reading path', { hint: 'Alt + arrow keys reorder a focused row' }));
      const list = el('div', 'lcourse-list');

      for (const entry of course.books) {
        const row = el('div', `lrow${entry.completed ? ' is-completed' : ''}`);
        row.dataset.bookId = String(entry.book.id);

        const handle = el('button', 'lrow__handle');
        handle.type = 'button';
        handle.setAttribute('aria-label', `Reorder ${entry.book.title}. Drag, or press Alt with the arrow keys.`);
        handle.appendChild(icon('grip', 13));
        row.appendChild(handle);

        row.appendChild(el('span', 'lrow__index', `${entry.position + 1}`));

        const main = el('div', 'lrow__main');
        const title = el('button', 'lrow__title');
        title.type = 'button';
        title.textContent = entry.book.title || 'Untitled';
        title.addEventListener('click', () => openBook(entry.book));
        main.appendChild(title);
        const sub = el('div', 'lrow__sub');
        sub.appendChild(el('span', null, entry.book.author || 'Unknown author'));
        if (entry.book.pageCount) {
          sub.appendChild(el('span', null, '·'));
          sub.appendChild(el('span', null, plural(entry.book.pageCount, 'page')));
        }
        if (entry.section) {
          sub.appendChild(el('span', 'lrow__section', entry.section));
        }
        main.appendChild(sub);
        row.appendChild(main);

        const progressWrap = el('div', 'lrow__progress');
        progressWrap.appendChild(meter(entry.percent || (entry.completed ? 1 : 0), { success: !!entry.completed }));
        row.appendChild(progressWrap);

        const rowActions = el('div', 'lrow__actions');
        const done = el('button', `lrow__btn${entry.completed ? ' is-on' : ''}`);
        done.type = 'button';
        done.title = entry.completed ? 'Mark as not read' : 'Mark complete';
        done.setAttribute('aria-label', `${entry.completed ? 'Unmark' : 'Mark'} ${entry.book.title} as complete`);
        done.appendChild(icon('check', 12));
        done.addEventListener('click', async () => {
          try {
            await window.Learn.requireApi().progress.setBookCompleted('course', course.id, entry.book.id, !entry.completed);
            if (act.refresh) act.refresh();
          } catch (err) {
            toast(err.message, { kind: 'error' });
          }
        });
        rowActions.appendChild(done);

        const sectionBtn = el('button', 'lrow__btn');
        sectionBtn.type = 'button';
        sectionBtn.title = 'Set section';
        sectionBtn.setAttribute('aria-label', `Set section for ${entry.book.title}`);
        sectionBtn.appendChild(icon('layers', 12));
        sectionBtn.addEventListener('click', () => act.setSection && act.setSection(course, entry));
        rowActions.appendChild(sectionBtn);

        const remove = el('button', 'lrow__btn lrow__btn--danger');
        remove.type = 'button';
        remove.title = 'Remove from course';
        remove.setAttribute('aria-label', `Remove ${entry.book.title} from this course`);
        remove.appendChild(icon('xmark', 12));
        remove.addEventListener('click', () => act.removeBookFromCourse && act.removeBookFromCourse(course.id, entry));
        rowActions.appendChild(remove);

        row.appendChild(rowActions);
        list.appendChild(row);
      }

      resumeSection.appendChild(list);

      if (window.LearnSortable) {
        const sorter = window.LearnSortable.makeSortable(list, {
          itemSelector: '[data-book-id]',
          handleSelector: '.lrow__handle',
          idOf: (item) => Number(item.dataset.bookId),
          onReorder: (order) => {
            window.Learn.requireApi()
              .courses.reorderBooks(course.id, order)
              .then(async () => {
                if (act.refresh) await act.refresh({ silent: true });
                if (act.notifyChanged) act.notifyChanged();
                toast('Course order saved');
              })
              .catch((err) => toast(`Could not save the order: ${err.message}`, { kind: 'error' }));
          }
        });
        options.sortables && options.sortables.push(sorter);
      }

      // The reading path section already contains the list; avoid duplicate node.
      page.appendChild(resumeSection);
    } else {
      const empty = emptyState('This course has no books yet', 'Add books you already own. The originals stay in the library.', {
        iconName: 'orbit',
        action: (() => {
          const b = button('Add books', { cls: 'btn btn--quiet', iconName: 'plus' });
          b.addEventListener('click', () => act.addBooksToCourse && act.addBooksToCourse(course.id));
          return b;
        })()
      });
      page.appendChild(empty);
    }

    root.appendChild(page);
    root.classList.add('learn--entering');
    return root;
  }

  /* ------------------------------------------------------------- builder ---- */

  function courseForm(course, onSave) {
    const isEdit = !!course;
    const body = el('div');
    body.style.display = 'flex';
    body.style.flexDirection = 'column';
    body.style.gap = 'var(--space-3)';

    const titleField = el('div', 'lfield');
    titleField.appendChild(el('label', null, 'Title'));
    const titleInput = el('input', 'input');
    titleInput.type = 'text';
    titleInput.value = course ? course.title : '';
    titleInput.placeholder = 'e.g. Quantum Foundations';
    titleInput.maxLength = 120;
    titleField.appendChild(titleInput);
    body.appendChild(titleField);

    const descField = el('div', 'lfield');
    descField.appendChild(el('label', null, 'Description'));
    const descInput = el('textarea');
    descInput.value = course && course.description ? course.description : '';
    descInput.placeholder = 'What does this course take the reader through?';
    descField.appendChild(descInput);
    body.appendChild(descField);

    const row = el('div', 'lfield-row');
    const iconField = el('div', 'lfield');
    iconField.appendChild(el('label', null, 'Icon'));
    const iconSelect = el('select', 'input');
    for (const name of window.Learn.ICONS) {
      const opt = el('option', null, name);
      opt.value = name;
      if (course && course.icon === name) opt.selected = true;
      iconSelect.appendChild(opt);
    }
    iconField.appendChild(iconSelect);
    row.appendChild(iconField);

    const colorField = el('div', 'lfield');
    colorField.appendChild(el('label', null, 'Accent'));
    const colorInput = el('input', 'input');
    colorInput.type = 'color';
    colorInput.value = course && course.color ? course.color : '#3b6ea5';
    colorInput.style.padding = '2px';
    colorInput.style.height = '34px';
    colorField.appendChild(colorInput);
    row.appendChild(colorField);
    body.appendChild(row);

    let coverPreset = course && course.coverPreset ? course.coverPreset : 'orbit';
    let coverPath = course && course.coverPath ? course.coverPath : null;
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
        const picked = await window.Learn.requireApi().covers.pick();
        if (picked) {
          coverPath = picked;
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

    const dialog = modal({
      title: isEdit ? 'Edit course' : 'New course',
      body,
      actions: [
        { label: 'Cancel', run: ({ close }) => close() },
        {
          label: isEdit ? 'Save' : 'Create course',
          cls: 'btn btn--primary',
          run: async ({ close }) => {
            const title = titleInput.value.trim();
            if (!title) {
              titleInput.focus();
              toast('A course needs a title');
              return;
            }
            close();
            try {
              await onSave({
                title,
                description: descInput.value.trim() || null,
                icon: iconSelect.value,
                color: colorInput.value,
                coverPreset,
                coverPath
              });
            } catch (err) {
              toast(err.message, { kind: 'error' });
            }
          }
        }
      ]
    });
    return dialog;
  }

  window.LearnCourses = { renderCourse, courseForm };
})();
