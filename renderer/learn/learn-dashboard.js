/* ============================================================================
   Learn — dashboard and category page.

   Cards read from one dashboard snapshot; nothing is computed here that the
   main process did not already compute. Actions are handed back to
   `LearnView` through `Learn.actions`, so a "New course" button on the
   dashboard and inside a folder open the same builder.
   ========================================================================== */
(() => {
  'use strict';

  const { el, icon, button, coverInto, bookCoverInto, meter, progressLabel, fmtPercent, fmtRelative, plural } = window.Learn;

  function actions() {
    return (window.Learn && window.Learn.actions) || {};
  }

  function sectionHead(title, { hint = null, actions: buttons = [] } = {}) {
    const head = el('div', 'learn-section__head');
    const left = el('div');
    left.style.display = 'flex';
    left.style.alignItems = 'baseline';
    left.style.gap = 'var(--space-3)';
    left.appendChild(el('h2', 'learn-section__title', title));
    if (hint) left.appendChild(el('span', 'learn-section__hint', hint));
    head.appendChild(left);
    if (buttons.length) {
      const right = el('div', 'learn-section__actions');
      for (const b of buttons) right.appendChild(b);
      head.appendChild(right);
    }
    return head;
  }

  function linkButton(label, run) {
    const b = el('button', 'learn-linkbtn', label);
    b.type = 'button';
    b.addEventListener('click', run);
    return b;
  }

  function entityCard(kind, entity, { onOpen, onMenu }) {
    const card = el('button', 'lcard');
    card.type = 'button';
    card.dataset.learnKind = kind;
    card.dataset.learnId = String(entity.id);
    if (entity.color) card.style.setProperty('--card-accent', entity.color);

    const coverWrap = el('div', 'lcard__cover');
    coverInto(coverWrap, entity, { glyph: entity.icon || 'book' });
    card.appendChild(coverWrap);

    if (onMenu) {
      const menu = el('button', 'lcard__menu');
      menu.type = 'button';
      menu.setAttribute('aria-label', `Options for ${entity.title || entity.name}`);
      menu.appendChild(icon('ellipsis', 13));
      menu.addEventListener('click', (event) => {
        event.stopPropagation();
        onMenu(event.currentTarget, entity);
      });
      card.appendChild(menu);
    }

    const body = el('div', 'lcard__body');
    body.appendChild(el('div', 'lcard__title', entity.title || entity.name));
    if (entity.description) body.appendChild(el('div', 'lcard__desc', entity.description));

    const meta = el('div', 'lcard__meta');
    const count = entity.bookCount != null ? entity.bookCount : 0;
    meta.appendChild(el('span', null, plural(count, 'book')));
    if (entity.progress) {
      meta.appendChild(el('span', 'lcard__meta-dot'));
      meta.appendChild(el('span', null, fmtPercent(entity.progress.percent)));
    }
    if (entity.lastOpenedAt) {
      meta.appendChild(el('span', 'lcard__meta-dot'));
      meta.appendChild(el('span', null, fmtRelative(entity.lastOpenedAt)));
    } else if (entity.createdAt) {
      meta.appendChild(el('span', 'lcard__meta-dot'));
      meta.appendChild(el('span', null, `Added ${fmtRelative(entity.createdAt)}`));
    }
    body.appendChild(meta);

    if (entity.progress && entity.progress.total > 0) {
      const foot = el('div', 'lcard__foot');
      const wrap = el('div');
      wrap.style.flex = '1';
      wrap.appendChild(meter(entity.progress.percent, { success: entity.progress.completed === entity.progress.total }));
      wrap.appendChild(el('div', 'lprogress-label', `${entity.progress.completed}/${entity.progress.total} complete`));
      foot.appendChild(wrap);
      body.appendChild(foot);
    }
    card.appendChild(body);
    card.addEventListener('click', () => onOpen && onOpen(entity));
    return card;
  }

  function bookTile(entry, onOpen) {
    const book = entry.book || entry;
    const tile = el('button', 'lbook');
    tile.type = 'button';
    tile.dataset.bookId = String(book.id);
    if (entry.completed) tile.classList.add('lbook--done');
    const cover = el('div');
    bookCoverInto(cover, book);
    tile.appendChild(cover);
    tile.appendChild(el('div', 'lbook__title', book.title || 'Untitled'));
    tile.appendChild(el('div', 'lbook__meta', book.author || 'Unknown author'));
    if (entry.percent) {
      const bar = meter(entry.percent);
      bar.classList.add('lbook__progress');
      tile.appendChild(bar);
    }
    tile.addEventListener('click', () => onOpen && onOpen(book));
    return tile;
  }

  function emptyState(title, body, { iconName = 'sparkles', action = null } = {}) {
    const wrap = el('div', 'lempty');
    const badge = el('div', 'lempty__icon');
    badge.appendChild(icon(iconName, 18));
    wrap.appendChild(badge);
    wrap.appendChild(el('div', 'lempty__title', title));
    wrap.appendChild(el('div', 'lempty__body', body));
    if (action) wrap.appendChild(action);
    return wrap;
  }

  function statsRow(snapshot) {
    const stats = snapshot.stats || {};
    const row = el('div', 'learn-stats');
    const items = [
      ['Courses', stats.courses || 0, `${stats.courseBooks || 0} books sequenced`],
      ['Learning folders', stats.folders || 0, `${stats.categories || 0} categories`],
      [
        'Books finished',
        stats.courseBooksCompleted || 0,
        `in courses · ${fmtPercent(stats.overallPercent || 0)} of the path`
      ],
      ['Library', stats.books || 0, `${stats.booksStarted || 0} opened at least once`]
    ];
    for (const [label, value, hint] of items) {
      const tile = el('div', 'lstat');
      tile.appendChild(el('span', 'lstat__label', label));
      tile.appendChild(el('span', 'lstat__value', String(value)));
      tile.appendChild(el('span', 'lstat__hint', hint));
      row.appendChild(tile);
    }
    return row;
  }

  function renderDashboard(snapshot) {
    const root = el('div', 'learn');
    const act = actions();

    // ---------------------------------------------------------------- head --
    const head = el('div', 'learn__head');
    const headText = el('div');
    const eyebrow = el('div', 'learn__eyebrow');
    eyebrow.appendChild(icon('graduation', 13));
    eyebrow.appendChild(el('span', null, 'Learn'));
    headText.appendChild(eyebrow);
    headText.appendChild(el('h1', 'learn__title', 'Your learning workspace'));
    headText.appendChild(
      el(
        'p',
        'learn__lede',
        'Courses sequence the books you already own. Folders keep them. Nothing here is a copy — every card opens the original in the reader.'
      )
    );
    head.appendChild(headText);

    const headActions = el('div', 'learn__actions');
    const newCourse = button('New course', { cls: 'btn btn--primary', iconName: 'plus' });
    newCourse.addEventListener('click', () => act.newCourse && act.newCourse());
    const newFolder = button('New folder', { cls: 'btn btn--quiet', iconName: 'folder' });
    newFolder.addEventListener('click', () => act.newFolder && act.newFolder());
    const addBooks = button('Add books', { cls: 'btn btn--quiet', iconName: 'books' });
    addBooks.addEventListener('click', () => act.addBooksToFolder && act.addBooksToFolder());
    const transfer = button('Backup', { cls: 'btn btn--quiet', iconName: 'archive' });
    transfer.addEventListener('click', () => act.transfer && act.transfer());
    headActions.append(newCourse, newFolder, addBooks, transfer);
    head.appendChild(headActions);
    root.appendChild(head);

    root.appendChild(statsRow(snapshot));

    // ------------------------------------------------------------ continue --
    const continueSection = el('section', 'learn-section');
    continueSection.dataset.learnSection = 'continue';
    continueSection.appendChild(
      sectionHead('Continue learning', {
        hint: snapshot.continueLearning.length ? 'Pick up where the last page left off' : null
      })
    );
    if (!snapshot.continueLearning.length) {
      continueSection.appendChild(
        emptyState(
          'Nothing in progress yet',
          'Open a course book, or mark one complete — the course progress below follows the reader automatically.',
          {
            iconName: 'bookmark',
            action: (() => {
              const b = button('Create a course', { cls: 'btn btn--quiet', iconName: 'plus' });
              b.addEventListener('click', () => act.newCourse && act.newCourse());
              return b;
            })()
          }
        )
      );
    } else {
      const grid = el('div', 'lcontinue');
      for (const item of snapshot.continueLearning) {
        const card = el('button', 'lcontinue__card');
        card.type = 'button';
        card.dataset.learnKind = item.type;
        card.dataset.learnId = String(item.id);
        const cover = el('div', 'lcontinue__cover');
        coverInto(cover, item, { glyph: item.icon || 'book' });
        card.appendChild(cover);
        const body = el('div');
        body.appendChild(el('div', 'lcontinue__title', item.title));
        const progress = item.progress || {};
        body.appendChild(
          el('div', 'lcontinue__meta', `${progress.completed || 0}/${progress.total || 0} complete · ${fmtPercent(progress.percent || 0)}`)
        );
        const bar = meter(progress.percent || 0);
        bar.style.marginTop = 'var(--space-2)';
        body.appendChild(bar);
        body.appendChild(el('div', 'lprogress-label', fmtRelative(item.lastOpenedAt)));
        card.appendChild(body);
        card.addEventListener('click', () => {
          if (item.type === 'course') act.openCourse && act.openCourse(item.id);
          else act.openFolder && act.openFolder(item.id);
        });
        grid.appendChild(card);
      }
      continueSection.appendChild(grid);
    }
    root.appendChild(continueSection);

    // ------------------------------------------------------------- courses --
    const courseSection = el('section', 'learn-section');
    courseSection.dataset.learnSection = 'courses';
    courseSection.appendChild(
      sectionHead('My courses', {
        hint: `${snapshot.courses.length} ${snapshot.courses.length === 1 ? 'course' : 'courses'}`,
        actions: [
          linkButton('New course', () => act.newCourse && act.newCourse())
        ]
      })
    );
    if (!snapshot.courses.length) {
      courseSection.appendChild(
        emptyState('No courses yet', 'A course is an ordered reading path through books you already have.', {
          iconName: 'orbit',
          action: (() => {
            const b = button('Create your first course', { cls: 'btn btn--quiet', iconName: 'plus' });
            b.addEventListener('click', () => act.newCourse && act.newCourse());
            return b;
          })()
        })
      );
    } else {
      const grid = el('div', 'learn-grid');
      for (const course of snapshot.courses) {
        grid.appendChild(
          entityCard('course', { ...course, title: course.title, bookCount: course.bookCount }, {
            onOpen: (entity) => act.openCourse && act.openCourse(entity.id),
            onMenu: (anchor, entity) => act.entityMenu && act.entityMenu(anchor, 'course', entity)
          })
        );
      }
      courseSection.appendChild(grid);
    }
    root.appendChild(courseSection);

    // ------------------------------------------------------------- folders --
    const folderSection = el('section', 'learn-section');
    folderSection.dataset.learnSection = 'folders';
    folderSection.appendChild(
      sectionHead('My learning folders', {
        hint: `${snapshot.folders.length} ${snapshot.folders.length === 1 ? 'folder' : 'folders'}`,
        actions: [linkButton('New folder', () => act.newFolder && act.newFolder())]
      })
    );
    if (!snapshot.folders.length) {
      folderSection.appendChild(
        emptyState('No learning folders yet', 'Folders can nest. A sub-folder is a shelf inside a shelf.', {
          iconName: 'folder',
          action: (() => {
            const b = button('Create a folder', { cls: 'btn btn--quiet', iconName: 'plus' });
            b.addEventListener('click', () => act.newFolder && act.newFolder());
            return b;
          })()
        })
      );
    } else {
      const top = snapshot.folders.filter((f) => f.parentId == null);
      const grid = el('div', 'learn-grid');
      for (const folder of top) {
        const card = entityCard('folder', { ...folder, title: folder.name }, {
          onOpen: (entity) => act.openFolder && act.openFolder(entity.id),
          onMenu: (anchor, entity) => act.entityMenu && act.entityMenu(anchor, 'folder', entity)
        });
        if (folder.totalBooks > folder.directBookCount) {
          card.querySelector('.lcard__meta').appendChild(el('span', 'lcard__meta-dot'));
          card.querySelector('.lcard__meta').appendChild(
            el('span', null, `${folder.totalBooks} with sub-folders`)
          );
        }
        grid.appendChild(card);
      }
      folderSection.appendChild(grid);
    }
    root.appendChild(folderSection);

    // ---------------------------------------------------------- categories --
    const categorySection = el('section', 'learn-section');
    categorySection.dataset.learnSection = 'categories';
    categorySection.appendChild(
      sectionHead('Categories', {
        hint: 'Group courses, folders and books',
        actions: [linkButton('New category', () => act.newCategory && act.newCategory())]
      })
    );
    const chips = el('div', 'lchips');
    for (const category of snapshot.categories) {
      const chip = el('button', 'lchip');
      chip.type = 'button';
      chip.dataset.learnCategory = String(category.id);
      if (category.color) chip.style.setProperty('--chip-color', category.color);
      const dot = el('span', 'lchip__dot');
      chips.appendChild(chip);
      chip.append(dot);
      if (category.icon) chip.appendChild(icon(category.icon, 12));
      chip.appendChild(el('span', null, category.name));
      const total = (category.bookCount || 0) + (category.folderCount || 0) + (category.courses || 0);
      chip.appendChild(el('span', 'lchip__count', String(total)));
      chip.addEventListener('click', () => act.openCategory && act.openCategory(category.id));
      chip.addEventListener('contextmenu', (event) => {
        event.preventDefault();
        if (act.entityMenu) act.entityMenu(chip, 'category', category);
      });
    }
    if (!snapshot.categories.length) {
      chips.appendChild(el('span', 'learn-section__hint', 'No categories yet — Science & Physics, AI, Rocket Science…'));
    }
    categorySection.appendChild(chips);
    root.appendChild(categorySection);

    // --------------------------------------------------------- recent books --
    const added = el('section', 'learn-section');
    added.dataset.learnSection = 'recently-added';
    added.appendChild(sectionHead('Recently added books', { hint: 'From the library, newest first' }));
    if (!snapshot.recentlyAdded.length) {
      added.appendChild(emptyState('The library is empty', 'Import a PDF to start a course.', { iconName: 'books' }));
    } else {
      const grid = el('div', 'learn-grid learn-grid--books');
      for (const book of snapshot.recentlyAdded) grid.appendChild(bookTile({ book }, (b) => window.Learn.openBook(b)));
      added.appendChild(grid);
    }
    root.appendChild(added);

    // ---------------------------------------------------------- recently read --
    const read = el('section', 'learn-section');
    read.dataset.learnSection = 'recently-read';
    read.appendChild(sectionHead('Recently read', { hint: 'Where the reader last left a page open' }));
    if (!snapshot.recentlyRead.length) {
      read.appendChild(emptyState('No reading yet', 'Books you open appear here with their resume position.', { iconName: 'bookmark' }));
    } else {
      const grid = el('div', 'learn-grid learn-grid--books');
      for (const book of snapshot.recentlyRead) {
        const tile = bookTile({ book }, (b) => window.Learn.openBook(b));
        if (book.pageCount && book.lastPage) {
          const bar = meter(Math.min(1, book.lastPage / book.pageCount));
          bar.classList.add('lbook__progress');
          tile.appendChild(bar);
        }
        grid.appendChild(tile);
      }
      read.appendChild(grid);
    }
    root.appendChild(read);

    // -------------------------------------------------------------- progress --
    const progress = el('section', 'learn-section');
    progress.dataset.learnSection = 'progress';
    progress.appendChild(sectionHead('Learning progress', { hint: 'Course completion, measured from the reader' }));
    const rows = snapshot.courses
      .slice()
      .sort((a, b) => (b.progress.percent || 0) - (a.progress.percent || 0))
      .slice(0, 5);
    if (!rows.length) {
      progress.appendChild(emptyState('Progress appears once a course has books', 'Add books to a course and read them.', { iconName: 'chart' }));
    } else {
      const list = el('div', 'lcourse-list');
      for (const course of rows) {
        const row = el('div', 'lrow');
        row.style.gridTemplateColumns = '1fr auto';
        const main = el('div', 'lrow__main');
        main.appendChild(el('div', 'lrow__title', course.title));
        const bar = meter(course.progress.percent || 0, {
          success: course.progress.completed === course.progress.total && course.progress.total > 0
        });
        bar.style.marginTop = 'var(--space-1)';
        main.appendChild(bar);
        row.appendChild(main);
        row.appendChild(el('div', 'lrow__sub', `${course.progress.completed}/${course.progress.total} · ${fmtPercent(course.progress.percent || 0)}`));
        row.addEventListener('click', () => act.openCourse && act.openCourse(course.id));
        row.style.cursor = 'default';
        list.appendChild(row);
      }
      progress.appendChild(list);
    }
    root.appendChild(progress);

    root.classList.add('learn--entering');
    return root;
  }

  function renderCategory(category, detail) {
    const root = el('div', 'learn');
    const act = actions();
    const page = el('div', 'ldetail');

    const crumbs = el('div', 'ldetail__crumbs');
    crumbs.appendChild(linkButton('Learn', () => act.goHome && act.goHome()));
    crumbs.appendChild(icon('chevron-right', 11));
    crumbs.appendChild(el('span', null, category.name));
    page.appendChild(crumbs);

    const head = el('div', 'ldetail__head');
    const cover = el('div', 'ldetail__cover');
    coverInto(cover, { coverPreset: null, icon: category.icon || 'layers', color: category.color }, { glyph: category.icon || 'layers' });
    head.appendChild(cover);
    const text = el('div');
    text.appendChild(el('h1', 'ldetail__title', category.name));
    if (category.description) text.appendChild(el('p', 'ldetail__desc', category.description));
    const meta = el('div', 'ldetail__meta');
    meta.appendChild(el('span', null, plural(detail.books.length, 'book')));
    meta.appendChild(el('span', null, plural(detail.folders.length, 'folder')));
    meta.appendChild(el('span', null, plural(detail.courses.length, 'course')));
    text.appendChild(meta);
    head.appendChild(text);

    const headActions = el('div', 'ldetail__actions');
    const edit = button('Edit', { cls: 'btn btn--quiet', iconName: 'pencil' });
    edit.addEventListener('click', () => act.editCategory && act.editCategory(category));
    const add = button('Add books', { cls: 'btn btn--primary', iconName: 'plus' });
    add.addEventListener('click', () => act.addBooksToCategory && act.addBooksToCategory(category.id));
    headActions.append(edit, add);
    head.appendChild(headActions);
    page.appendChild(head);

    if (detail.folders.length) {
      const section = el('section', 'learn-section');
      section.appendChild(sectionHead('Folders'));
      const grid = el('div', 'learn-grid');
      for (const folder of detail.folders) {
        grid.appendChild(
          entityCard('folder', { ...folder, title: folder.name }, {
            onOpen: (entity) => act.openFolder && act.openFolder(entity.id),
            onMenu: (anchor, entity) => act.entityMenu && act.entityMenu(anchor, 'folder', entity)
          })
        );
      }
      section.appendChild(grid);
      page.appendChild(section);
    }

    if (detail.courses.length) {
      const section = el('section', 'learn-section');
      section.appendChild(sectionHead('Courses'));
      const grid = el('div', 'learn-grid');
      for (const course of detail.courses) {
        grid.appendChild(
          entityCard('course', { ...course, title: course.title }, {
            onOpen: (entity) => act.openCourse && act.openCourse(entity.id),
            onMenu: (anchor, entity) => act.entityMenu && act.entityMenu(anchor, 'course', entity)
          })
        );
      }
      section.appendChild(grid);
      page.appendChild(section);
    }

    const booksSection = el('section', 'learn-section');
    booksSection.appendChild(sectionHead('Books', { hint: 'Held by this category directly' }));
    if (!detail.books.length) {
      booksSection.appendChild(
        emptyState('No books in this category yet', 'Add existing library books here; the files are never copied.', {
          iconName: 'books'
        })
      );
    } else {
      const grid = el('div', 'learn-grid learn-grid--books');
      for (const entry of detail.books) {
        const tile = bookTile(entry, (book) => window.Learn.openBook(book));
        tile.addEventListener('contextmenu', (event) => {
          event.preventDefault();
          act.bookMenu && act.bookMenu(tile, book, { scope: 'category', scopeId: category.id });
        });
        grid.appendChild(tile);
      }
      booksSection.appendChild(grid);
    }
    page.appendChild(booksSection);

    root.appendChild(page);
    root.classList.add('learn--entering');
    return root;
  }

  window.LearnDashboard = { renderDashboard, renderCategory, entityCard, bookTile, emptyState, sectionHead, linkButton };
})();
