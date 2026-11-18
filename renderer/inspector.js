/* ============================================================================
   Inspector: the contextual detail panel for the selected book.
   ========================================================================== */
(() => {
  const { $, formatBytes, formatPages, formatDate, fileUrl, toast } = window.FB;
  const inspector = $('inspector');

  function metaRow(key, value) {
    if (!value) return null;
    const row = document.createElement('div');
    row.className = 'metarow';
    const k = document.createElement('span');
    k.className = 'metarow__key';
    k.textContent = key;
    const v = document.createElement('span');
    v.className = 'metarow__val';
    v.textContent = value;
    row.appendChild(k);
    row.appendChild(v);
    return row;
  }

  function actionButton({ label, icon, primary = false, onClick }) {
    const btn = document.createElement('button');
    btn.className = 'btn' + (primary ? ' btn--primary' : '') + (primary ? '' : ' btn--quiet');
    btn.type = 'button';
    if (icon) btn.appendChild(window.Icons.icon(icon, { size: 13 }));
    const span = document.createElement('span');
    span.textContent = label;
    btn.appendChild(span);
    btn.addEventListener('click', onClick);
    return btn;
  }

  function render(book) {
    if (!book) {
      inspector.replaceChildren();
      return;
    }
    const scroll = document.createElement('div');
    scroll.className = 'inspector__scroll';

    // ---- head with close ----
    const head = document.createElement('div');
    head.className = 'inspector__head';
    const spacer = document.createElement('span');
    const close = document.createElement('button');
    close.className = 'iconbtn iconbtn--xs';
    close.type = 'button';
    close.setAttribute('aria-label', 'Close inspector');
    close.appendChild(window.Icons.icon('xmark', { size: 12 }));
    close.addEventListener('click', () => window.Store.closeInspector());
    head.appendChild(spacer);
    head.appendChild(close);
    scroll.appendChild(head);

    // ---- cover ----
    const coverWrap = document.createElement('div');
    coverWrap.className = 'inspector__coverwrap';
    const cover = document.createElement('div');
    cover.className = 'inspector__cover';
    if (window.Library && window.Library.mountThumbnail) {
      // The inspector wants the larger of the cached sizes: this cover is
      // where a document is actually looked at, not scanned for.
      window.Library.mountThumbnail(cover, book, 'large');
    } else if (book.cover_path) {
      const img = document.createElement('img');
      img.src = fileUrl(book.cover_path);
      img.alt = '';
      img.addEventListener('error', () => img.remove());
      cover.appendChild(img);
    }
    coverWrap.appendChild(cover);
    scroll.appendChild(coverWrap);

    // ---- identity ----
    const title = document.createElement('div');
    title.className = 'inspector__title';
    if (window.StatusIndicator) {
      window.StatusIndicator.attachToFilename(title, book, book.title || 'Untitled', { textClassName: 'inspector__title-text' });
    } else {
      title.textContent = book.title || 'Untitled';
    }
    scroll.appendChild(title);

    if (book.author && book.author.trim()) {
      const author = document.createElement('div');
      author.className = 'inspector__author';
      author.textContent = book.author;
      scroll.appendChild(author);
    }

    // ---- actions ----
    const actions = document.createElement('div');
    actions.className = 'inspector__actions';
    actions.appendChild(actionButton({ label: 'Read', icon: 'books', primary: true, onClick: () => window.Library.openBook(book) }));
    const favBtn = actionButton({
      label: book.is_favorite ? 'Favorited' : 'Favorite',
      icon: 'heart',
      onClick: () => window.Library.toggleFavorite(book)
    });
    if (book.is_favorite) {
      favBtn.style.color = 'var(--favorite)';
    }
    actions.appendChild(favBtn);
    scroll.appendChild(actions);

    // ---- description ----
    if (book.description) {
      const desc = document.createElement('p');
      desc.className = 'inspector__desc';
      desc.textContent = book.description;
      scroll.appendChild(desc);
    }

    // ---- offline availability ----
    if (window.Offline && window.Offline.isRemote(book)) {
      scroll.appendChild(offlineSection(book));
    }

    // ---- progress ----
    const progress = window.Library.progressOf(book);
    if (progress > 0) {
      const sec = document.createElement('div');
      sec.className = 'inspector__section';
      const label = document.createElement('div');
      label.className = 'inspector__label';
      label.textContent = 'Progress';
      const bar = document.createElement('div');
      bar.className = 'progress';
      const fill = document.createElement('div');
      fill.className = 'progress__fill';
      fill.style.transform = `scaleX(${progress})`;
      bar.appendChild(fill);
      const row = document.createElement('div');
      row.style.display = 'flex';
      row.style.alignItems = 'center';
      row.style.gap = 'var(--space-2)';
      row.appendChild(bar);
      const pct = document.createElement('span');
      pct.className = 'progress__pct';
      pct.textContent = `${Math.round(progress * 100)}%`;
      row.appendChild(pct);
      sec.appendChild(label);
      sec.appendChild(row);
      scroll.appendChild(sec);
    }

    // ---- details ----
    const details = document.createElement('div');
    details.className = 'inspector__section';
    const dlabel = document.createElement('div');
    dlabel.className = 'inspector__label';
    dlabel.textContent = 'Details';
    details.appendChild(dlabel);

    const rows = [
      metaRow('Author', book.author),
      metaRow('Genre', book.genre),
      metaRow('Publisher', book.publisher),
      metaRow('Published', book.published_at),
      metaRow('Pages', book.page_count ? book.page_count.toLocaleString() : ''),
      metaRow('Format', (book.format || 'pdf').toUpperCase()),
      metaRow('File Size', formatBytes(book.size_bytes)),
      book.source === 'remote' ? metaRow('Storage', 'Streamed, not saved') : null,
      book.source === 'remote' && book.offline_state === 'complete'
        ? metaRow('Offline Copy', formatBytes(book.offline_copy_bytes))
        : null,
      metaRow('Added', formatDate(book.created_at, { relative: false })),
      metaRow('Last Opened', formatDate(book.last_opened_at)),
      metaRow('Collection', (window.Store.state.collections.find((c) => c.id === book.folder_id) || {}).name)
    ].filter(Boolean);

    for (const r of rows) details.appendChild(r);
    scroll.appendChild(details);

    // ---- publication metadata ----
    // Resolved from open sources by the Quelle engine. The section paints
    // itself: it reads the stored record and fills in when the database
    // answers, so the rest of the inspector never waits on a lookup.
    if (window.Publications && window.Publications.inspectorSection) {
      const pubSection = window.Publications.inspectorSection(book);
      if (pubSection) scroll.appendChild(pubSection);
    }

    // ---- categories ----
    const catSec = document.createElement('div');
    catSec.className = 'inspector__section';
    const catLabel = document.createElement('div');
    catLabel.className = 'inspector__label';
    catLabel.textContent = 'Categories';
    catSec.appendChild(catLabel);
    const catWrap = document.createElement('div');
    catWrap.className = 'inspector__catwrap';
    catSec.appendChild(catWrap);
    scroll.appendChild(catSec);

    window.flipbook.categories.bookCategories(book.id).then((cats) => {
      catWrap.replaceChildren();
      if (!cats || !cats.length) {
        const noCat = document.createElement('span');
        noCat.className = 'inspector__hint-inline';
        noCat.textContent = 'None assigned';
        catWrap.appendChild(noCat);
      } else {
        for (const c of cats) {
          const pill = document.createElement('button');
          pill.className = 'badge badge--cat';
          pill.type = 'button';
          pill.textContent = c.name;
          pill.title = `View books in ${c.name}`;
          pill.addEventListener('click', () => window.Organization.openCategory(c.id));
          catWrap.appendChild(pill);
        }
      }
    });

    // ---- tags ----
    const tagSec = document.createElement('div');
    tagSec.className = 'inspector__section';
    const tagLabel = document.createElement('div');
    tagLabel.className = 'inspector__label';
    tagLabel.textContent = 'Tags';
    tagSec.appendChild(tagLabel);

    const tagWrap = document.createElement('div');
    tagWrap.className = 'inspector__tagwrap';
    tagSec.appendChild(tagWrap);

    const tagInputRow = document.createElement('div');
    tagInputRow.className = 'inspector__taginput-row';
    const tagInput = document.createElement('input');
    tagInput.type = 'text';
    tagInput.className = 'input input--sm inspector__taginput';
    tagInput.placeholder = 'Add tag…';
    const addTagBtn = document.createElement('button');
    addTagBtn.className = 'btn btn--sm';
    addTagBtn.type = 'button';
    addTagBtn.textContent = 'Add';

    tagInputRow.appendChild(tagInput);
    tagInputRow.appendChild(addTagBtn);
    tagSec.appendChild(tagInputRow);

    const refreshTags = async () => {
      const tags = await window.flipbook.tags.bookTags(book.id);
      tagWrap.replaceChildren();
      if (!tags || !tags.length) {
        const noTags = document.createElement('span');
        noTags.className = 'inspector__hint-inline';
        noTags.textContent = 'No tags';
        tagWrap.appendChild(noTags);
      } else {
        for (const t of tags) {
          const pill = document.createElement('span');
          pill.className = 'tag-pill';
          const nameSpan = document.createElement('span');
          nameSpan.className = 'tag-pill__name';
          nameSpan.textContent = `#${t}`;
          nameSpan.title = `Filter by #${t}`;
          nameSpan.addEventListener('click', () => window.Organization.openTag(t));

          const removeBtn = document.createElement('button');
          removeBtn.className = 'tag-pill__remove';
          removeBtn.type = 'button';
          removeBtn.setAttribute('aria-label', `Remove tag ${t}`);
          removeBtn.appendChild(window.Icons.icon('xmark', { size: 10 }));
          removeBtn.addEventListener('click', async (e) => {
            e.stopPropagation();
            await window.flipbook.tags.removeBookTag(book.id, t);
            toast(`Tag #${t} removed`);
            await refreshTags();
            await window.Organization.refreshCategories();
          });

          pill.appendChild(nameSpan);
          pill.appendChild(removeBtn);
          tagWrap.appendChild(pill);
        }
      }
    };

    const handleAddTag = async () => {
      const val = tagInput.value.trim().replace(/^#/, '');
      if (!val) return;
      try {
        await window.flipbook.tags.addBookTag(book.id, val);
        tagInput.value = '';
        toast(`Tag #${val} added`);
        await refreshTags();
        await window.Organization.refreshCategories();
      } catch (err) {
        toast('Could not add tag: ' + err.message, { kind: 'error' });
      }
    };

    addTagBtn.addEventListener('click', handleAddTag);
    tagInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        handleAddTag();
      }
    });

    refreshTags();
    scroll.appendChild(tagSec);

    // ---- organise ----
    const org = document.createElement('div');
    org.className = 'inspector__section';
    const olabel = document.createElement('div');
    olabel.className = 'inspector__label';
    olabel.textContent = 'Organize';
    org.appendChild(olabel);
    const orgActions = document.createElement('div');
    orgActions.style.display = 'flex';
    orgActions.style.gap = 'var(--space-2)';
    orgActions.appendChild(actionButton({ label: 'Collection…', icon: 'folder', onClick: () => window.Library.assignCollection(book) }));
    orgActions.appendChild(actionButton({
      label: 'Category…',
      icon: 'tree',
      onClick: async () => {
        const all = await window.flipbook.categories.list();
        if (!all.length) {
          toast('No categories created yet. Create a category in the Organization sidebar first.');
          return;
        }
        const options = all.map((c) => `${c.name} [ID: ${c.id}]`);
        const chosen = await window.FB.prompt(
          `Assign Category for "${book.title}":`,
          options[0],
          { confirm: 'Assign' }
        );
        if (!chosen) return;
        const match = /\[ID:\s*(\d+)\]/.exec(chosen);
        let catId = match ? Number(match[1]) : (all.find((c) => c.name.toLowerCase() === chosen.trim().toLowerCase()) || {}).id;
        if (catId) {
          await window.flipbook.categories.assign(book.id, [catId]);
          toast('Category assigned');
          await window.Organization.refreshCategories();
          render(book);
        }
      }
    }));
    orgActions.appendChild(actionButton({ label: 'Edit Pages…', icon: 'pencil', onClick: () => window.Library.editBook(book) }));
    org.appendChild(orgActions);
    scroll.appendChild(org);

    // ---- remove / delete ----
    // Only for a book with a file on this Mac. A cloud book's availability
    // block covers the only destructive thing it has: discarding its copy.
    const caps = window.Library.capsOf(book);
    if (caps.canRemove) {
      const sec = document.createElement('div');
      sec.className = 'inspector__section';
      const removeRow = document.createElement('div');
      removeRow.style.display = 'flex';
      removeRow.style.gap = 'var(--space-2)';
      removeRow.style.flexWrap = 'wrap';

      removeRow.appendChild(
        actionButton({
          label: 'Remove…',
          icon: 'trash',
          onClick: () => window.Library.removeBook(book)
        })
      );

      if (caps.canDelete) {
        const del = actionButton({
          label: 'Move to Trash…',
          icon: 'trash',
          onClick: () => window.Library.deleteBook(book)
        });
        del.classList.add('btn--danger');
        del.style.color = 'var(--danger)';
        removeRow.appendChild(del);
      }

      sec.appendChild(removeRow);

      const hint = document.createElement('div');
      hint.style.fontSize = 'var(--text-xs)';
      hint.style.color = 'var(--fg-tertiary)';
      hint.style.marginTop = 'var(--space-1)';
      hint.style.lineHeight = 'var(--leading-snug)';
      hint.textContent = caps.canDelete
        ? 'Removing leaves the file alone. Moving to Trash puts it in the macOS Trash.'
        : 'The file is no longer where the library expects it.';
      sec.appendChild(hint);
      scroll.appendChild(sec);
    }

    inspector.replaceChildren(scroll);
  }

  /**
   * The availability block for a cloud book: the state it is in, the one action
   * that state calls for, and a progress bar while a download runs.
   */
  function offlineSection(book) {
    const state = window.Offline.stateOf(book);
    const sec = document.createElement('div');
    sec.className = 'inspector__section';

    const label = document.createElement('div');
    label.className = 'inspector__label';
    label.textContent = 'Availability';
    sec.appendChild(label);

    const status = document.createElement('div');
    status.className = 'availstatus availstatus--' + state;
    const dot = document.createElement('span');
    dot.className = 'availstatus__dot';
    const text = document.createElement('span');
    text.textContent = window.Offline.labelFor(state);
    status.appendChild(dot);
    status.appendChild(text);
    sec.appendChild(status);

    if (state === 'downloading') {
      sec.appendChild(window.Offline.progressBar(book.id));
    }

    if (state === 'failed' && book.offline_error) {
      const err = document.createElement('div');
      err.className = 'availstatus__error';
      err.textContent = book.offline_error;
      sec.appendChild(err);
    }

    const row = document.createElement('div');
    row.style.display = 'flex';
    row.style.gap = 'var(--space-2)';
    if (state === 'downloading') {
      row.appendChild(actionButton({ label: 'Cancel Download', icon: 'xmark', onClick: () => window.Offline.cancel(book) }));
    } else if (state === 'offline') {
      row.appendChild(actionButton({ label: 'Remove Offline Copy', icon: 'trash', onClick: () => window.Offline.removeCopy(book) }));
    } else if (state === 'failed') {
      row.appendChild(actionButton({ label: 'Try Again', icon: 'cloud', primary: true, onClick: () => window.Offline.retry(book) }));
    } else {
      row.appendChild(actionButton({ label: 'Make Available Offline', icon: 'cloud', primary: true, onClick: () => window.Offline.makeAvailable(book) }));
    }
    sec.appendChild(row);
    return sec;
  }

  window.Inspector = { render };
})();
