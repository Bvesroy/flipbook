/* ============================================================================
   The removal sheet.

   One dialog, two operations, and the difference between them stated in plain
   words rather than in wording that sounds careful but leaves the outcome
   ambiguous. The sheet always names the file, so a confirmation is never
   answered blind.

   "Remove" and "Move to Trash" are offered as two labelled choices rather than
   one destructive button whose meaning changes, because they do different
   things and a person should not have to remember which.
   ========================================================================== */
(() => {
  const { $ } = window.FB;

  let active = null;

  function scrimFor(name) {
    const scrim = document.createElement('div');
    scrim.className = 'scrim remove-scrim';
    scrim.dataset.scrim = name;
    return scrim;
  }

  /**
   * Ask which removal the user means.
   *
   * @param {object} book
   * @param {object} caps  { canRemove, canDelete, state, cloud }
   * @returns {Promise<'remove'|'delete'|null>}
   */
  function ask(book, caps) {
    return new Promise((resolve) => {
      const scrim = scrimFor('remove');
      const box = document.createElement('div');
      box.className = 'sheet-card removesheet';
      box.setAttribute('role', 'dialog');
      box.setAttribute('aria-modal', 'true');
      box.setAttribute('aria-labelledby', 'removeTitle');

      // ---- icon ----
      const glyph = document.createElement('div');
      glyph.className = 'removesheet__glyph' + (caps.canDelete ? ' removesheet__glyph--danger' : '');
      glyph.appendChild(window.Icons.icon('trash', { size: 20 }));

      // ---- identity: the file being acted on, named ----
      const title = document.createElement('h2');
      title.className = 'removesheet__title';
      title.id = 'removeTitle';
      title.textContent = caps.canDelete ? 'Remove this book?' : 'Remove from Flipbook?';

      const target = document.createElement('div');
      target.className = 'removesheet__target';
      const targetTitle = document.createElement('div');
      targetTitle.className = 'removesheet__target-title';
      targetTitle.textContent = book.title || 'Untitled';
      target.appendChild(targetTitle);
      const targetPath = document.createElement('div');
      targetPath.className = 'removesheet__target-path';
      targetPath.textContent = book.path || 'Streamed from a link';
      target.appendChild(targetPath);

      const body = document.createElement('p');
      body.className = 'removesheet__body';
      body.textContent = caps.canDelete
        ? 'Choose what happens to the file itself.'
        : 'The entry leaves Flipbook. Nothing on disk is moved or deleted.';

      box.appendChild(glyph);
      box.appendChild(title);
      box.appendChild(target);
      box.appendChild(body);

      // ---- choices ----
      const choices = document.createElement('div');
      choices.className = 'removesheet__choices';

      if (caps.canRemove) {
        choices.appendChild(
          choice({
            label: 'Remove from Flipbook',
            note: caps.canDelete
              ? 'The entry goes. The file stays where it is.'
              : 'The entry goes. Nothing else changes.',
            icon: 'books',
            onPick: () => finish('remove')
          })
        );
      }

      if (caps.canDelete) {
        choices.appendChild(
          choice({
            label: 'Move to Trash',
            note: 'The file goes to the macOS Trash, where you can put it back.',
            icon: 'trash',
            danger: true,
            onPick: () => finish('delete')
          })
        );
      }

      box.appendChild(choices);

      const note = document.createElement('div');
      note.className = 'removesheet__note';
      note.textContent = caps.canDelete
        ? 'Flipbook never deletes a file permanently.'
        : 'This cannot be undone, but the file is untouched.';
      box.appendChild(note);

      // ---- cancel ----
      const actions = document.createElement('div');
      actions.className = 'removesheet__actions';
      const cancel = document.createElement('button');
      cancel.className = 'btn btn--quiet';
      cancel.type = 'button';
      cancel.textContent = 'Cancel';
      cancel.addEventListener('click', () => finish(null));
      actions.appendChild(cancel);
      box.appendChild(actions);

      // ---- wiring ----
      const onKey = (e) => {
        if (e.key === 'Escape') {
          e.preventDefault();
          e.stopPropagation();
          finish(null);
        }
      };
      const onScrim = (e) => {
        if (e.target === scrim) finish(null);
      };

      function finish(value) {
        document.removeEventListener('keydown', onKey, true);
        scrim.remove();
        active = null;
        resolve(value);
      }

      document.addEventListener('keydown', onKey, true);
      scrim.addEventListener('mousedown', onScrim);
      scrim.appendChild(box);
      document.body.appendChild(scrim);
      active = scrim;

      // Focus the safest choice, so Return cancels rather than destroys.
      requestAnimationFrame(() => cancel.focus());
    });
  }

  function choice({ label, note, icon, danger = false, onPick }) {
    const btn = document.createElement('button');
    btn.className = 'removechoice' + (danger ? ' removechoice--danger' : '');
    btn.type = 'button';

    const mark = document.createElement('span');
    mark.className = 'removechoice__icon';
    mark.appendChild(window.Icons.icon(icon, { size: 14 }));

    const text = document.createElement('span');
    text.className = 'removechoice__text';
    const l = document.createElement('span');
    l.className = 'removechoice__label';
    l.textContent = label;
    const n = document.createElement('span');
    n.className = 'removechoice__note';
    n.textContent = note;
    text.appendChild(l);
    text.appendChild(n);

    btn.appendChild(mark);
    btn.appendChild(text);
    btn.addEventListener('click', onPick);
    return btn;
  }

  /**
   * The item leaves with the same motion the operation had: a short fade and
   * collapse, so the list closes the gap instead of snapping.
   *
   * Resolves when the animation is done, or immediately when the user asked for
   * reduced motion.
   */
  function animateOut(id) {
    const el = document.querySelector(`.book[data-id="${id}"], .bookrow[data-id="${id}"]`);
    if (!el) return Promise.resolve();

    const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (reduce) {
      el.remove();
      return Promise.resolve();
    }

    return new Promise((resolve) => {
      el.classList.add('is-removing');
      const done = () => {
        el.remove();
        resolve();
      };
      el.addEventListener('animationend', done, { once: true });
      // A safety net: the promise must settle even if the animation is skipped.
      setTimeout(done, 320);
    });
  }

  /** Report the outcome, with an undo hint where one is honest. */
  function report(result, { onUndo } = {}) {
    const { toast } = window.FB;
    if (!result) return;
    if (result.action === 'delete') {
      toast(`“${result.title}” moved to the Trash`, { action: 'Show', onAction: onUndo });
    } else if (result.warnings && result.warnings.length) {
      toast(`“${result.title}” removed — ${result.warnings[0]}`, { kind: 'error' });
    } else {
      toast(`“${result.title}” removed from Flipbook`);
    }
  }

  window.RemoveSheet = { ask, animateOut, report, isOpen: () => !!active };
})();
