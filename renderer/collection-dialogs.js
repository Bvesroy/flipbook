(() => {
  'use strict';

  const ICONS = ['book', 'bookmark', 'sparkles', 'heart', 'tag', 'flask'];
  const COLORS = ['blue', 'violet', 'teal', 'amber', 'rose', 'moss', 'slate'];
  let dialogSequence = 0;

  function element(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text != null) node.textContent = text;
    return node;
  }

  function button(label, className, action) {
    const control = element('button', className, label);
    control.type = 'button';
    control.addEventListener('click', action);
    return control;
  }

  function showDialog({ title, description, className, content, primaryLabel, onConfirm, initialFocus, cancelValue = null }) {
    const returnFocus = document.activeElement;
    const scrim = element('div', 'modal-scrim collection-dialog-scrim');
    const dialog = element('section', `modal collection-dialog ${className || ''}`.trim());
    const titleId = `collection-dialog-title-${++dialogSequence}`;
    const descriptionId = `${titleId}-description`;
    dialog.setAttribute('role', 'dialog');
    dialog.setAttribute('aria-modal', 'true');
    dialog.setAttribute('aria-labelledby', titleId);
    if (description) dialog.setAttribute('aria-describedby', descriptionId);

    const header = element('header', 'collection-dialog__header');
    const heading = element('h2', 'modal__title collection-dialog__title', title);
    heading.id = titleId;
    header.appendChild(heading);
    const close = button('', 'collection-dialog__close', () => finish(cancelValue));
    close.setAttribute('aria-label', 'Close dialog');
    close.setAttribute('title', 'Close');
    close.appendChild(window.Icons.icon('xmark', { size: 13 }));
    header.appendChild(close);

    let resolveDialog;
    let settled = false;
    const promise = new Promise((resolve) => { resolveDialog = resolve; });
    const finish = (value) => {
      if (settled) return;
      settled = true;
      scrim.remove();
      document.removeEventListener('keydown', onKeyDown, true);
      if (returnFocus && typeof returnFocus.focus === 'function') returnFocus.focus();
      resolveDialog(value);
    };

    const body = element('div', 'collection-dialog__body');
    if (description) {
      const help = element('p', 'collection-dialog__description', description);
      help.id = descriptionId;
      body.appendChild(help);
    }
    body.appendChild(content);

    const actions = element('footer', 'collection-dialog__actions');
    actions.appendChild(button('Cancel', 'btn btn--quiet', () => finish(cancelValue)));
    const confirm = button(primaryLabel, 'btn btn--primary', async () => {
      confirm.disabled = true;
      try {
        const value = await onConfirm();
        if (value !== undefined) finish(value);
        else confirm.disabled = false;
      } catch (error) {
        confirm.disabled = false;
        throw error;
      }
    });
    confirm.dataset.dialogConfirm = 'true';
    actions.appendChild(confirm);

    dialog.append(header, body, actions);
    scrim.appendChild(dialog);
    scrim.addEventListener('mousedown', (event) => {
      if (event.target === scrim) finish(cancelValue);
    });
    const onKeyDown = (event) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        finish(cancelValue);
        return;
      }
      if (event.key !== 'Tab') return;
      const focusable = [...dialog.querySelectorAll('button:not(:disabled), input:not(:disabled), select:not(:disabled), textarea:not(:disabled)')]
        .filter((node) => !node.closest('[hidden]'));
      if (!focusable.length) return;
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    };
    document.addEventListener('keydown', onKeyDown, true);
    document.body.appendChild(scrim);
    window.Icons.hydrate(dialog);
    (initialFocus || dialog.querySelector('input, button, select'))?.focus();
    return { promise, dialog, finish };
  }

  function pathBasename(filePath) {
    const normalized = String(filePath || '').replace(/[\\/]+$/, '');
    if (!normalized) return '';
    const parts = normalized.split(/[\\/]/);
    return parts[parts.length - 1] || normalized;
  }

  function isValidHttpUrl(value) {
    if (!/^https?:\/\//i.test(value)) return false;
    try {
      const parsed = new URL(value);
      return parsed.protocol === 'http:' || parsed.protocol === 'https:';
    } catch {
      return false;
    }
  }

  function parseDriveLinks(rawValue) {
    const tokens = String(rawValue || '')
      .split(/\s+/)
      .map((item) => item.trim())
      .filter(Boolean);
    const seen = new Set();
    const links = [];
    for (const token of tokens) {
      if (!isValidHttpUrl(token)) {
        return { links: [], invalidToken: token };
      }
      if (!seen.has(token)) {
        seen.add(token);
        links.push(token);
      }
    }
    return { links, invalidToken: null };
  }

  function importFieldset() {
    const fieldset = element('fieldset', 'collection-dialog__fieldset collection-import-fieldset');
    fieldset.appendChild(element('legend', 'collection-dialog__legend', 'Import (optional)'));

    const stagedFilePaths = [];
    const stagedFolderPaths = [];

    const actions = element('div', 'collection-import-actions');
    const addBooksBtn = button('Add Books…', 'btn collection-import-btn', async () => {
      if (!window.flipbook || typeof window.flipbook.pickPaths !== 'function') return;
      const result = await window.flipbook.pickPaths({ mode: 'files' });
      if (result && !result.canceled && Array.isArray(result.filePaths)) {
        stagePaths('books', result.filePaths);
      }
    });
    addBooksBtn.dataset.importAction = 'books';
    addBooksBtn.prepend(window.Icons.icon('book', { size: 13 }));

    const addFoldersBtn = button('Add Folders…', 'btn collection-import-btn', async () => {
      if (!window.flipbook || typeof window.flipbook.pickPaths !== 'function') return;
      const result = await window.flipbook.pickPaths({ mode: 'folders' });
      if (result && !result.canceled && Array.isArray(result.filePaths)) {
        stagePaths('folders', result.filePaths);
      }
    });
    addFoldersBtn.dataset.importAction = 'folders';
    addFoldersBtn.prepend(window.Icons.icon('folder', { size: 13 }));

    actions.append(addBooksBtn, addFoldersBtn);

    const stagedList = element('div', 'collection-import-staged');
    stagedList.setAttribute('role', 'list');
    stagedList.setAttribute('aria-label', 'Staged books and folders');
    stagedList.hidden = true;

    const renderStaged = () => {
      stagedList.innerHTML = '';
      const entries = [
        ...stagedFilePaths.map((p) => ({ kind: 'book', path: p, target: stagedFilePaths })),
        ...stagedFolderPaths.map((p) => ({ kind: 'folder', path: p, target: stagedFolderPaths }))
      ];
      stagedList.hidden = entries.length === 0;
      for (const entry of entries) {
        const chip = element('span', 'collection-import-chip');
        chip.setAttribute('role', 'listitem');
        chip.dataset.stagedKind = entry.kind;
        chip.dataset.stagedPath = entry.path;

        const icon = element('span', 'collection-import-chip__icon');
        icon.setAttribute('aria-hidden', 'true');
        icon.appendChild(window.Icons.icon(entry.kind === 'folder' ? 'folder' : 'book', { size: 12 }));

        const label = pathBasename(entry.path);
        const nameSpan = element('span', 'collection-import-chip__name', label);
        nameSpan.title = entry.path;

        const removeBtn = button('×', 'collection-import-chip__remove', () => {
          const idx = entry.target.indexOf(entry.path);
          if (idx !== -1) entry.target.splice(idx, 1);
          renderStaged();
        });
        removeBtn.setAttribute('aria-label', `Remove ${label}`);
        removeBtn.title = 'Remove';

        chip.append(icon, nameSpan, removeBtn);
        stagedList.appendChild(chip);
      }
    };

    const stagePaths = (kind, paths) => {
      const target = (kind === 'folders' || kind === 'folder') ? stagedFolderPaths : stagedFilePaths;
      for (const raw of paths || []) {
        const p = String(raw || '').trim();
        if (p && !target.includes(p)) target.push(p);
      }
      renderStaged();
    };

    const driveGroup = element('div', 'collection-import-drive');
    const driveLabel = element('label', 'collection-dialog__label', 'Google Drive links');
    driveLabel.htmlFor = 'collection-source-url';
    const driveInput = element('textarea', 'input collection-dialog__textarea');
    driveInput.id = 'collection-source-url';
    driveInput.name = 'collection-source-url';
    driveInput.rows = 3;
    driveInput.placeholder = 'https://drive.google.com/… (one per line)';

    const error = element('p', 'collection-dialog__error');
    error.id = 'collection-source-error';
    error.hidden = true;
    error.setAttribute('role', 'alert');
    driveInput.setAttribute('aria-describedby', error.id);

    driveInput.addEventListener('input', () => {
      driveInput.removeAttribute('aria-invalid');
      error.hidden = true;
      error.textContent = '';
    });

    driveGroup.append(driveLabel, driveInput);
    fieldset.append(actions, stagedList, driveGroup, error);

    fieldset.addEventListener('collection-stage-paths', (event) => {
      const detail = event.detail || {};
      if (Array.isArray(detail.books)) stagePaths('books', detail.books);
      if (Array.isArray(detail.folders)) stagePaths('folders', detail.folders);
    });

    fieldset.stagePaths = stagePaths;
    fieldset.readImport = () => {
      const { links, invalidToken } = parseDriveLinks(driveInput.value);
      return {
        books: [...stagedFilePaths],
        folders: [...stagedFolderPaths],
        driveLinks: links,
        invalidDriveLink: invalidToken
      };
    };
    fieldset.showError = (message) => {
      error.textContent = message;
      error.hidden = !message;
      if (message) driveInput.setAttribute('aria-invalid', 'true');
      else driveInput.removeAttribute('aria-invalid');
    };
    return fieldset;
  }

  function tagFieldset() {
    const fieldset = element('fieldset', 'collection-dialog__fieldset');
    fieldset.appendChild(element('legend', 'collection-dialog__legend', 'Tag'));

    const iconChoices = element('div', 'collection-tag-icons');
    iconChoices.setAttribute('role', 'radiogroup');
    iconChoices.setAttribute('aria-label', 'Collection icon');
    ICONS.forEach((name, index) => {
      const label = element('label', 'collection-tag-icon');
      const radio = element('input');
      radio.type = 'radio';
      radio.name = 'collection-icon';
      radio.value = name;
      radio.checked = index === 0;
      radio.setAttribute('aria-label', `${name} collection icon`);
      const glyph = element('span', 'collection-tag-icon__glyph');
      glyph.dataset.icon = name;
      glyph.setAttribute('aria-hidden', 'true');
      label.append(radio, glyph);
      label.title = `${name[0].toUpperCase()}${name.slice(1)} icon`;
      iconChoices.appendChild(label);
    });
    fieldset.appendChild(iconChoices);

    const colorChoices = element('div', 'collection-tag-colors');
    colorChoices.setAttribute('role', 'radiogroup');
    colorChoices.setAttribute('aria-label', 'Collection color');
    COLORS.forEach((name, index) => {
      const label = element('label', `collection-tag-color collection-tag-color--${name}`);
      const radio = element('input');
      radio.type = 'radio';
      radio.name = 'collection-color';
      radio.value = name;
      radio.checked = index === 0;
      radio.setAttribute('aria-label', `${name} collection color`);
      const swatch = element('span', 'collection-tag-color__swatch');
      swatch.setAttribute('aria-hidden', 'true');
      label.append(radio, swatch);
      label.title = `${name[0].toUpperCase()}${name.slice(1)} tag`;
      colorChoices.appendChild(label);
    });
    fieldset.appendChild(colorChoices);
    return fieldset;
  }

  function create() {
    const form = element('form', 'collection-create-form');
    form.addEventListener('submit', (event) => event.preventDefault());

    const nameLabel = element('label', 'collection-dialog__label', 'Collection name');
    nameLabel.htmlFor = 'collection-name';
    const name = element('input', 'input collection-dialog__input');
    name.type = 'text';
    name.id = 'collection-name';
    name.name = 'collection-name';
    name.maxLength = 80;
    name.required = true;
    name.autocomplete = 'off';
    const nameError = element('p', 'collection-dialog__error', 'Enter a name for this collection.');
    nameError.id = 'collection-name-error';
    nameError.hidden = true;
    nameError.setAttribute('role', 'alert');
    name.setAttribute('aria-describedby', nameError.id);
    form.append(nameLabel, name, nameError, tagFieldset());
    const importSection = importFieldset();
    form.appendChild(importSection);

    const modal = showDialog({
      title: 'New collection',
      description: 'Give your books a home you can find again.',
      className: 'collection-dialog--create',
      content: form,
      primaryLabel: 'Create collection',
      initialFocus: name,
      onConfirm: () => {
        const collectionName = name.value.trim();
        if (!collectionName) {
          name.focus();
          name.setAttribute('aria-invalid', 'true');
          nameError.hidden = false;
          return undefined;
        }
        nameError.hidden = true;
        name.removeAttribute('aria-invalid');
        const imported = importSection.readImport();
        if (imported.invalidDriveLink) {
          importSection.showError('Enter valid https:// links (one per line).');
          document.getElementById('collection-source-url').focus();
          return undefined;
        }
        importSection.showError('');
        return {
          name: collectionName,
          icon: form.querySelector('input[name="collection-icon"]:checked').value,
          color: form.querySelector('input[name="collection-color"]:checked').value,
          books: imported.books,
          folders: imported.folders,
          driveLinks: imported.driveLinks,
          sourceType: imported.driveLinks.length ? 'google-drive' : 'local',
          sourceUrl: imported.driveLinks[0] || null,
          sourceMode: imported.folders.length ? 'folder' : 'files'
        };
      }
    });
    name.addEventListener('input', () => {
      name.removeAttribute('aria-invalid');
      nameError.hidden = true;
    });
    return modal.promise;
  }

  function destinations({ workspaces = [], collections = [], courses = [], selectedCollectionId = null, summary = '' } = {}) {
    const form = element('form', 'collection-destinations');
    form.addEventListener('submit', (event) => event.preventDefault());
    const groups = [
      { type: 'workspace', title: 'Workplace (Workspaces)', emptyLabel: 'No workplaces yet.', values: workspaces, label: (item) => item.name, icon: 'square-stack' },
      { type: 'collection', title: 'Collections', emptyLabel: 'No collections yet.', values: collections, label: (item) => item.name, icon: 'folder', allowCreate: true },
      { type: 'course', title: 'Courses', emptyLabel: 'No courses yet.', values: courses, label: (item) => item.title || item.name, icon: 'graduation' }
    ];
    let addPendingCollection = null;
    let newCollectionInput = null;

    const createChoiceRow = ({ type, id, name, meta, iconName, checked = false, newName = null }) => {
      const label = element('label', 'destination-choice');
      const checkbox = element('input', 'destination-choice__check');
      checkbox.type = 'checkbox';
      checkbox.dataset.destinationType = type;
      if (id != null) {
        checkbox.dataset.destinationId = String(id);
        checkbox.value = String(id);
      }
      if (newName != null) {
        checkbox.dataset.destinationName = newName;
        checkbox.value = newName;
      }
      checkbox.checked = checked;
      const copy = element('span', 'destination-choice__name', name);
      const icon = element('span', 'destination-choice__icon');
      icon.dataset.icon = iconName;
      icon.setAttribute('aria-hidden', 'true');
      const details = element('span', 'destination-choice__meta', meta);
      label.append(checkbox, icon, copy, details);
      return label;
    };

    for (const group of groups) {
      const fieldset = element('fieldset', 'destination-group');
      fieldset.appendChild(element('legend', 'collection-dialog__legend', group.title));
      const emptyMsg = element('p', 'destination-group__empty', group.emptyLabel);
      emptyMsg.hidden = group.values.length > 0;
      fieldset.appendChild(emptyMsg);

      const list = element('div', 'destination-group__list');
      list.hidden = group.values.length === 0;
      for (const value of group.values) {
        const id = String(value.id);
        const name = group.label(value);
        const meta = group.type === 'collection'
          ? `${Number(value.itemCount) || 0} ${Number(value.itemCount) === 1 ? 'book' : 'books'}`
          : group.type === 'workspace'
            ? `${Number(value.tabCount) || 0} ${Number(value.tabCount) === 1 ? 'book' : 'books'}`
            : `${Number(value.bookCount) || 0} ${Number(value.bookCount) === 1 ? 'book' : 'books'}`;
        list.appendChild(createChoiceRow({
          type: group.type,
          id,
          name,
          meta,
          iconName: value.icon || group.icon,
          checked: group.type === 'collection' && id === String(selectedCollectionId)
        }));
      }
      fieldset.appendChild(list);

      if (group.allowCreate) {
        const createRow = element('div', 'destination-new-collection');
        const input = element('input', 'input destination-new-collection__input');
        input.type = 'text';
        input.placeholder = 'New collection name…';
        input.maxLength = 80;
        input.autocomplete = 'off';
        input.setAttribute('aria-label', 'New collection name');
        const addBtn = button('Add', 'btn btn--quiet destination-new-collection__btn', () => addPendingCollection());
        newCollectionInput = input;
        addPendingCollection = () => {
          const trimmed = input.value.trim();
          if (!trimmed) {
            input.focus();
            return;
          }
          const lower = trimmed.toLowerCase();
          const existing = [...list.querySelectorAll('.destination-choice')].find((row) => {
            const nameEl = row.querySelector('.destination-choice__name');
            return nameEl && nameEl.textContent.trim().toLowerCase() === lower;
          });
          if (existing) {
            const cb = existing.querySelector('input[type="checkbox"]');
            if (cb) cb.checked = true;
          } else {
            const row = createChoiceRow({
              type: 'newCollection',
              name: trimmed,
              meta: 'New',
              iconName: 'folder',
              checked: true,
              newName: trimmed
            });
            list.appendChild(row);
            window.Icons.hydrate(row);
            list.hidden = false;
            emptyMsg.hidden = true;
          }
          input.value = '';
          error.hidden = true;
          error.textContent = '';
        };
        input.addEventListener('keydown', (event) => {
          if (event.key === 'Enter') {
            event.preventDefault();
            event.stopPropagation();
            addPendingCollection();
          }
        });
        createRow.append(input, addBtn);
        fieldset.appendChild(createRow);
      }

      form.appendChild(fieldset);
    }

    const error = element('p', 'collection-dialog__error');
    error.hidden = true;
    error.setAttribute('role', 'alert');
    form.appendChild(error);
    form.addEventListener('change', () => {
      error.hidden = true;
      error.textContent = '';
    });
    const modal = showDialog({
      title: 'Add books to…',
      description: summary || 'Choose any combination across collections, workplaces, and courses. The books stay in your library.',
      className: 'collection-dialog--destinations',
      content: form,
      primaryLabel: 'Add books',
      onConfirm: () => {
        if (newCollectionInput && newCollectionInput.value.trim() && addPendingCollection) {
          addPendingCollection();
        }
        const selected = { workspaces: [], collections: [], newCollections: [], courses: [] };
        form.querySelectorAll('input[data-destination-type]:checked').forEach((input) => {
          const type = input.dataset.destinationType;
          if (type === 'newCollection') {
            selected.newCollections.push(input.dataset.destinationName);
          } else {
            const key = `${type}s`;
            selected[key].push(input.dataset.destinationId);
          }
        });
        if (!selected.workspaces.length && !selected.collections.length && !selected.newCollections.length && !selected.courses.length) {
          error.textContent = 'Choose at least one place for these books.';
          error.hidden = false;
          return undefined;
        }
        return selected;
      },
      initialFocus: form.querySelector('input[data-destination-type]') || newCollectionInput || undefined
    });
    return modal.promise;
  }

  function collectDescendantIds(rootId, allCollections) {
    const blocked = new Set([String(rootId)]);
    const childrenByParent = new Map();
    for (const item of allCollections || []) {
      if (!item || item.parentId == null || item.parentId === '') continue;
      const parentKey = String(item.parentId);
      if (!childrenByParent.has(parentKey)) childrenByParent.set(parentKey, []);
      childrenByParent.get(parentKey).push(String(item.id));
    }
    const queue = [String(rootId)];
    while (queue.length > 0) {
      const current = queue.shift();
      for (const childId of childrenByParent.get(current) || []) {
        if (!blocked.has(childId)) {
          blocked.add(childId);
          queue.push(childId);
        }
      }
    }
    return blocked;
  }

  function orderCollectionsTree(allCollections) {
    const items = Array.isArray(allCollections) ? allCollections : [];
    const byId = new Map(items.map((item) => [String(item.id), item]));
    const childrenByParent = new Map();
    const roots = [];
    for (const item of items) {
      const id = String(item.id);
      const parentId = item.parentId != null && item.parentId !== '' ? String(item.parentId) : null;
      if (parentId && parentId !== id && byId.has(parentId)) {
        if (!childrenByParent.has(parentId)) childrenByParent.set(parentId, []);
        childrenByParent.get(parentId).push(item);
      } else {
        roots.push(item);
      }
    }
    const ordered = [];
    const visited = new Set();
    const visit = (item, depth) => {
      const id = String(item.id);
      if (visited.has(id)) return;
      visited.add(id);
      ordered.push({ collection: item, depth });
      for (const child of childrenByParent.get(id) || []) {
        visit(child, depth + 1);
      }
    };
    for (const root of roots) visit(root, 0);
    for (const item of items) {
      if (!visited.has(String(item.id))) visit(item, 0);
    }
    return ordered;
  }

  function linkCollection(collection, allCollections = []) {
    const targetId = String(collection.id);
    const currentParentId = collection.parentId != null && collection.parentId !== '' ? String(collection.parentId) : '';
    const blockedIds = collectDescendantIds(targetId, allCollections);
    const ordered = orderCollectionsTree(allCollections);

    const form = element('form', 'collection-link-form');
    form.addEventListener('submit', (event) => event.preventDefault());

    const list = element('div', 'collection-link-list');
    list.setAttribute('role', 'radiogroup');
    list.setAttribute('aria-label', 'Parent collection');

    const createOption = ({ value, name, iconName, color, meta, checked, disabled, depth = 0 }) => {
      const label = element('label', `collection-link-choice${disabled ? ' is-disabled' : ''}`);
      if (depth > 0) {
        label.style.paddingLeft = `calc(var(--space-2) + ${depth * 16}px)`;
      }
      const radio = element('input', 'collection-link-choice__radio');
      radio.type = 'radio';
      radio.name = 'collection-parent';
      radio.value = value;
      radio.checked = Boolean(checked);
      radio.disabled = Boolean(disabled);

      const icon = element('span', 'collection-link-choice__icon collection-nav__icon');
      icon.dataset.icon = iconName || 'folder';
      if (color) icon.dataset.color = color;
      icon.setAttribute('aria-hidden', 'true');

      const title = element('span', 'collection-link-choice__name', name);
      const details = element('span', 'collection-link-choice__meta', meta || '');
      label.append(radio, icon, title, details);
      return label;
    };

    list.appendChild(createOption({
      value: '',
      name: 'Top-level (no parent)',
      iconName: 'folder',
      meta: !currentParentId ? 'Current' : '',
      checked: !currentParentId,
      disabled: false,
      depth: 0
    }));

    for (const { collection: candidate, depth } of ordered) {
      const candidateId = String(candidate.id);
      const isSelf = candidateId === targetId;
      const isBlocked = blockedIds.has(candidateId);
      const count = Number(candidate.itemCount ?? candidate.count) || 0;
      const meta = isSelf
        ? 'This collection'
        : isBlocked
          ? 'Child (cycle)'
          : `${count} ${count === 1 ? 'book' : 'books'}`;
      list.appendChild(createOption({
        value: candidateId,
        name: candidate.name,
        iconName: candidate.icon || 'folder',
        color: candidate.color || 'slate',
        meta,
        checked: !isBlocked && candidateId === currentParentId,
        disabled: isBlocked,
        depth
      }));
    }

    form.appendChild(list);

    const modal = showDialog({
      title: `Link “${collection.name}”`,
      description: 'Choose a parent collection in your sidebar, or keep it at the top level.',
      className: 'collection-dialog--link',
      content: form,
      primaryLabel: 'Save link',
      cancelValue: undefined,
      initialFocus: form.querySelector('input[name="collection-parent"]:checked') || form.querySelector('input[name="collection-parent"]:not(:disabled)') || undefined,
      onConfirm: () => {
        const selected = form.querySelector('input[name="collection-parent"]:checked');
        if (!selected || selected.value === '') return null;
        return selected.value;
      }
    });
    return modal.promise;
  }

  window.CollectionDialogs = { create, destinations, linkCollection };
})();