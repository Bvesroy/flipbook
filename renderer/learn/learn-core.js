/* ============================================================================
   Learn — shared client surface.

   One namespace (`window.Learn`) and one place where a Learn entity becomes
   DOM: covers, progress meters, modals and the book picker. The four view
   modules render through these helpers so a course cover and a folder cover
   cannot drift apart.

   Nothing here talks to SQLite. Every read and write goes through
   `window.flipbook.learn`, which means a Learn action and a Learn render agree
   with the main process after one round trip.
   ========================================================================== */
(() => {
  'use strict';

  const PRESETS = [
    'nebula', 'orbit', 'quantum', 'circuit', 'blueprint', 'atlas',
    'manuscript', 'graphite', 'solar', 'ember', 'tide', 'forest'
  ];

  const ICONS = ['atom', 'orbital', 'brain', 'math', 'cpu', 'rocket', 'flask', 'book', 'compass', 'layers', 'tree', 'sparkles'];

  function el(tag, cls, text) {
    const node = document.createElement(tag);
    if (cls) node.className = cls;
    if (text != null) node.textContent = String(text);
    return node;
  }

  function icon(name, size) {
    if (window.Icons && window.Icons.icon) return window.Icons.icon(name || 'book', { size: size || 14 });
    const span = el('span');
    span.dataset.icon = name || 'book';
    return span;
  }

  function button(label, { cls = 'btn btn--quiet', iconName = null } = {}) {
    const b = el('button', cls);
    b.type = 'button';
    if (iconName) b.appendChild(icon(iconName, 13));
    if (label) {
      const span = el('span', null, label);
      b.appendChild(span);
    }
    return b;
  }

  function api() {
    return (window.flipbook && window.flipbook.learn) || null;
  }

  function toast(message, options) {
    if (window.FB && window.FB.toast) window.FB.toast(message, options);
    else console.log(message);
  }

  function requireApi() {
    const value = api();
    if (!value) throw new Error('Learn is not available in this build');
    return value;
  }

  function fileUrl(p) {
    return window.FB && window.FB.fileUrl ? window.FB.fileUrl(p) : '';
  }

  function fmtPercent(value) {
    return `${Math.round((Number(value) || 0) * 100)}%`;
  }

  function fmtRelative(iso) {
    if (!iso) return 'Not opened yet';
    const then = new Date(iso).getTime();
    if (!Number.isFinite(then)) return 'Not opened yet';
    const diff = Date.now() - then;
    const day = 24 * 60 * 60 * 1000;
    if (diff < 60 * 1000) return 'Just now';
    if (diff < 60 * 60 * 1000) return `${Math.round(diff / 60000)} min ago`;
    if (diff < day) return `${Math.round(diff / 3600000)} h ago`;
    if (diff < 7 * day) return `${Math.round(diff / day)} d ago`;
    return new Date(then).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
  }

  function plural(n, one, many) {
    return `${n} ${n === 1 ? one : many || one + 's'}`;
  }

  /** Paint a preset/custom cover into a host element. */
  //
  // The paint lands on an inner canvas, never on the host itself: `.lcover` is
  // absolutely positioned, so a host that turned absolute would stop
  // contributing its height to the card around it. That is exactly how a card
  // ends up ~100px tall with its title hidden behind its own cover.
  function coverInto(host, entity = {}, { glyph = null, glyphSize = 20 } = {}) {
    const canvas = el('span', 'lcover');
    if (entity.coverPath) {
      canvas.classList.add('lcover--image');
      const img = el('img');
      img.alt = '';
      img.loading = 'lazy';
      img.src = fileUrl(entity.coverPath);
      canvas.appendChild(img);
    } else {
      const preset = PRESETS.includes(entity.coverPreset) ? entity.coverPreset : 'graphite';
      canvas.classList.add(`lcover--preset-${preset}`);
      const badge = el('span', 'lcover__glyph');
      badge.appendChild(icon(glyph || entity.icon || 'book', glyphSize));
      canvas.appendChild(badge);
    }
    host.appendChild(canvas);
    return canvas;
  }

  function meter(value, { success = false } = {}) {
    const bar = el('div', `lmeter${success ? ' lmeter--success' : ''}`);
    const fill = el('div', 'lmeter__fill');
    fill.style.setProperty('--value', `${Math.max(0, Math.min(100, Math.round((Number(value) || 0) * 100)))}%`);
    bar.appendChild(fill);
    return bar;
  }

  function progressLabel(done, total, percent) {
    const row = el('div', 'lprogress-label');
    row.appendChild(el('span', null, `${done}/${total} complete`));
    row.appendChild(el('span', null, fmtPercent(percent)));
    return row;
  }

  function bookCoverInto(host, book) {
    host.classList.add('lbook__cover');
    if (book && book.coverPath) {
      const img = el('img');
      img.alt = '';
      img.loading = 'lazy';
      img.src = fileUrl(book.coverPath);
      host.appendChild(img);
      return host;
    }
    const fallback = el('div', 'lbook__fallback');
    fallback.appendChild(el('strong', null, (book && book.title) || 'Untitled'));
    fallback.appendChild(el('span', null, (book && book.author) || 'Flipbook library'));
    host.appendChild(fallback);
    return host;
  }

  function openBook(book) {
    if (!book || book.id == null) return;
    if (window.Library && typeof window.Library.openBook === 'function') {
      window.Library.openBook({ id: book.id });
      return;
    }
    if (window.Reader && typeof window.Reader.openBook === 'function') {
      window.Reader.openBook(book.id);
    }
  }

  /* ------------------------------------------------------------------ modal */

  function modal({ title, body = null, actions = [], wide = false, onClose = null }) {
    const scrim = el('div', 'lmodal-scrim');
    const panel = el('div', `lmodal${wide ? ' lmodal--wide' : ''}`);
    panel.setAttribute('role', 'dialog');
    panel.setAttribute('aria-modal', 'true');
    panel.setAttribute('aria-label', title || 'Learn');

    const head = el('div', 'lmodal__head');
    head.appendChild(el('h2', 'lmodal__title', title || ''));
    const closeBtn = el('button', 'lrow__btn');
    closeBtn.type = 'button';
    closeBtn.setAttribute('aria-label', 'Close');
    closeBtn.appendChild(icon('xmark', 13));
    head.appendChild(closeBtn);
    panel.appendChild(head);

    const content = el('div', 'lmodal__body');
    if (body) content.appendChild(body);
    panel.appendChild(content);

    const foot = el('div', 'lmodal__foot');
    for (const action of actions) {
      if (action.spacer) {
        foot.appendChild(el('div')).style.flex = '1';
        continue;
      }
      const b = button(action.label, { cls: action.cls || 'btn btn--quiet' });
      b.addEventListener('click', () => action.run({ close }));
      foot.appendChild(b);
    }
    panel.appendChild(foot);
    scrim.appendChild(panel);

    function close() {
      scrim.remove();
      document.removeEventListener('keydown', onKey, true);
      if (onClose) onClose();
    }
    function onKey(event) {
      if (event.key === 'Escape') {
        event.stopPropagation();
        close();
      }
    }
    closeBtn.addEventListener('click', close);
    scrim.addEventListener('mousedown', (event) => {
      if (event.target === scrim) close();
    });
    document.addEventListener('keydown', onKey, true);
    document.body.appendChild(scrim);
    requestAnimationFrame(() => {
      const first = panel.querySelector('input, textarea, button');
      if (first) first.focus();
    });
    return { close, panel, body: content };
  }

  /* ------------------------------------------------------------ book picker */

  async function pickBooks({ title = 'Add books', exclude = [] } = {}) {
    const excluded = new Set(exclude.map(Number));
    let books = [];
    try {
      books = (await window.flipbook.libraryAll({ sort: 'title', order: 'asc' })) || [];
    } catch (err) {
      toast(`Could not read the library: ${err.message}`, { kind: 'error' });
      return null;
    }
    const chosen = new Set();
    const body = el('div');
    const search = el('div', 'lsearch');
    search.appendChild(icon('search', 13));
    const input = el('input');
    input.type = 'search';
    input.placeholder = 'Search the library';
    input.setAttribute('aria-label', 'Search books');
    search.appendChild(input);
    body.appendChild(search);

    const list = el('div', 'lpicker-list');
    body.appendChild(list);

    const importRow = el('div', 'lcover-actions');
    const importBtn = button('Import new PDFs…', { cls: 'btn btn--quiet', iconName: 'plus' });
    importRow.appendChild(importBtn);
    body.appendChild(importRow);

    function renderList(query = '') {
      list.replaceChildren();
      const needle = query.trim().toLowerCase();
      const visible = books
        .filter((book) => !excluded.has(Number(book.id)))
        .filter((book) => !needle || String(book.title || '').toLowerCase().includes(needle) || String(book.author || '').toLowerCase().includes(needle));
      if (!visible.length) {
        const empty = el('div', 'lcourse-list__empty', needle ? 'No book matches that search.' : 'Every book is already here.');
        list.appendChild(empty);
        return;
      }
      for (const book of visible) {
        const row = el('button', `lpicker-row${chosen.has(Number(book.id)) ? ' is-selected' : ''}`);
        row.type = 'button';
        const check = el('span', 'lpicker-check');
        check.appendChild(icon('check', 10));
        row.appendChild(check);
        const thumb = el('span', 'lpicker-row__thumb');
        if (book.coverPath) {
          const img = el('img');
          img.src = fileUrl(book.coverPath);
          img.alt = '';
          thumb.appendChild(img);
        }
        row.appendChild(thumb);
        row.appendChild(el('span', 'lpicker-row__title', book.title || 'Untitled'));
        row.appendChild(el('span', null, book.pageCount ? plural(book.pageCount, 'page') : ''));
        row.addEventListener('click', () => {
          const id = Number(book.id);
          if (chosen.has(id)) chosen.delete(id);
          else chosen.add(id);
          row.classList.toggle('is-selected', chosen.has(id));
        });
        list.appendChild(row);
      }
    }

    input.addEventListener('input', () => renderList(input.value));
    renderList();

    let dialog = null;
    const result = await new Promise((resolve) => {
      importBtn.addEventListener('click', async () => {
        try {
          const imported = await window.flipbook.importBooks();
          const list = Array.isArray(imported) ? imported : imported && imported.books ? imported.books : [];
          if (list.length) {
            books = (await window.flipbook.libraryAll({ sort: 'title', order: 'asc' })) || books;
            renderList(input.value);
            toast(`${plural(list.length, 'book')} imported — select to add`);
          }
        } catch (err) {
          toast(err.message || 'Import failed', { kind: 'error' });
        }
      });
      dialog = modal({
        title,
        body,
        wide: true,
        onClose: () => resolve(null),
        actions: [
          { label: 'Cancel', run: ({ close }) => close() },
          {
            label: 'Add selected',
            cls: 'btn btn--primary',
            run: ({ close }) => {
              const ids = [...chosen];
              if (!ids.length) {
                close();
                resolve(null);
                return;
              }
              close();
              resolve(ids);
            }
          }
        ]
      });
    });
    return result;
  }

  function presetPicker(current, onChoose) {
    const wrap = el('div', 'lpresets');
    for (const preset of PRESETS) {
      const b = el('button', `lpreset${current === preset ? ' is-selected' : ''}`);
      b.type = 'button';
      b.title = preset;
      b.setAttribute('aria-label', `Cover preset ${preset}`);
      const cover = el('span');
      cover.style.position = 'absolute';
      cover.style.inset = '0';
      coverInto(cover, { coverPreset: preset }, { glyph: 'sparkles', glyphSize: 12 });
      b.appendChild(cover);
      b.addEventListener('click', () => {
        for (const other of wrap.children) other.classList.remove('is-selected');
        b.classList.add('is-selected');
        onChoose(preset);
      });
      wrap.appendChild(b);
    }
    return wrap;
  }

  window.Learn = {
    PRESETS,
    ICONS,
    api,
    requireApi,
    el,
    icon,
    button,
    toast,
    fileUrl,
    fmtPercent,
    fmtRelative,
    plural,
    coverInto,
    bookCoverInto,
    meter,
    progressLabel,
    openBook,
    modal,
    pickBooks,
    presetPicker
  };
})();
