/* ============================================================================
   Settings. Only options that do something are shown.

   Note on appearance: Flipbook has no appearance switch. The HIG (dark-mode.md)
   says an app-specific appearance setting makes people adjust two settings and
   can look broken. The app follows the system, and this sheet says so.
   ========================================================================== */
(() => {
  const { $, formatBytes, toast } = window.FB;
  const scrim = $('settingsScrim');
  const body = $('settingsBody');
  let activeTab = 'general';

  const PREF_KEYS = {
    pageSound: 'flipbook.pageSound',
    zoomSensitivity: 'flipbook.zoomSensitivity',
    scrollSensitivity: 'flipbook.scrollSensitivity',
    paper: 'flipbook.paper',
    readingZoom: 'flipbook.readingZoom',
    defaultLayout: 'flipbook.layout',
    confirmDelete: 'flipbook.confirmDelete',
    scrapeEpub: 'flipbook.scrapeEpub'
  };

  const pref = {
    get(key, fallback) {
      const v = localStorage.getItem(key);
      return v === null ? fallback : v;
    },
    set(key, value) {
      localStorage.setItem(key, String(value));
    },
    getBool(key, fallback) {
      const v = localStorage.getItem(key);
      return v === null ? fallback : v === 'true';
    }
  };

  function row(label, help, control) {
    const r = document.createElement('div');
    r.className = 'setrow';
    const text = document.createElement('div');
    text.className = 'setrow__text';
    const l = document.createElement('div');
    l.className = 'setrow__label';
    l.textContent = label;
    text.appendChild(l);
    if (help) {
      const h = document.createElement('div');
      h.className = 'setrow__help';
      h.textContent = help;
      text.appendChild(h);
    }
    r.appendChild(text);
    if (control) r.appendChild(control);
    return r;
  }

  function group(title) {
    const g = document.createElement('div');
    g.className = 'setgroup';
    if (title) {
      const t = document.createElement('div');
      t.className = 'setgroup__title';
      t.textContent = title;
      g.appendChild(t);
    }
    return g;
  }

  function toggle(key, fallback, onChange) {
    const btn = document.createElement('button');
    btn.className = 'switch';
    btn.type = 'button';
    btn.setAttribute('role', 'switch');
    let on = pref.getBool(key, fallback);
    const sync = () => {
      btn.classList.toggle('is-on', on);
      btn.setAttribute('aria-checked', String(on));
    };
    sync();
    btn.addEventListener('click', () => {
      on = !on;
      pref.set(key, on);
      sync();
      if (onChange) onChange(on);
    });
    return btn;
  }

  function segmented(options, current, onChange) {
    const wrap = document.createElement('div');
    wrap.className = 'segmented';
    for (const opt of options) {
      const btn = document.createElement('button');
      btn.className = 'segmented__btn' + (opt.value === current ? ' is-active' : '');
      btn.type = 'button';
      btn.textContent = opt.label;
      btn.addEventListener('click', () => {
        wrap.querySelectorAll('.segmented__btn').forEach((b) => b.classList.remove('is-active'));
        btn.classList.add('is-active');
        onChange(opt.value);
      });
      wrap.appendChild(btn);
    }
    return wrap;
  }

  const SHORTCUTS = [
    ['Search Library', '⌘F'],
    ['Import Books', '⌘O'],
    ['Import Folder', '⌘⇧O'],
    ['New Collection', '⌘N'],
    ['Home', '⌘1'],
    ['All Books', '⌘2'],
    ['Currently Reading', '⌘3'],
    ['Favorites', '⌘4'],
    ['Toggle Sidebar', '⌘⌃S'],
    ['Toggle Inspector', '⌘⇧I'],
    ['Open Book', '⌘↩'],
    ['Toggle Favorite', '⌘D'],
    ['Next Page', '→'],
    ['Previous Page', '←'],
    ['First / Last Page', 'Home / End'],
    ['Add Bookmark', '⌘⇧B'],
    ['Find in Book', '⌘F'],
    ['Full Screen Reading', '⌃⌘F'],
    ['Back to Library', 'Esc']
  ];

  async function renderGeneral() {
    const frag = document.createDocumentFragment();

    const appearance = group('Appearance');
    appearance.appendChild(
      row(
        'Follows the system',
        'Flipbook uses your Mac’s Light or Dark appearance, and switches automatically when your Mac does. Change it in System Settings › Appearance.',
        null
      )
    );
    frag.appendChild(appearance);

    const lib = group('Library');
    const counts = window.Store.state.home ? window.Store.state.home.totals : { books: 0, bytes: 0 };
    lib.appendChild(row('Books in library', `${counts.books.toLocaleString()} · ${formatBytes(counts.bytes)}`, null));
    lib.appendChild(
      row(
        'Default layout',
        'How books are shown when you open a list.',
        segmented(
          [
            { label: 'Grid', value: 'grid' },
            { label: 'Compact', value: 'compact' },
            { label: 'List', value: 'list' }
          ],
          pref.get(PREF_KEYS.defaultLayout, window.Store.state.layout),
          (v) => {
            pref.set(PREF_KEYS.defaultLayout, v);
            window.Store.setLayout(v);
          }
        )
      )
    );
    lib.appendChild(
      row(
        'Confirm before removing',
        'Ask before a book is removed from the library.',
        toggle(PREF_KEYS.confirmDelete, true)
      )
    );
    frag.appendChild(lib);

    body.replaceChildren(frag);
  }

  function renderReading() {
    const frag = document.createDocumentFragment();

    const paper = group('Paper');
    paper.appendChild(
      row(
        'Reading theme',
        'The page colour inside the reader.',
        segmented(
          [
            { label: 'Light', value: 'light' },
            { label: 'Sepia', value: 'sepia' },
            { label: 'Dark', value: 'dark' }
          ],
          pref.get(PREF_KEYS.paper, 'light'),
          (v) => {
            pref.set(PREF_KEYS.paper, v);
            if (window.Reader && window.Reader.setPaper) window.Reader.setPaper(v);
          }
        )
      )
    );

    const zoomRow = document.createElement('div');
    zoomRow.className = 'setrow';
    const zoomText = document.createElement('div');
    zoomText.className = 'setrow__text';
    const zl = document.createElement('div');
    zl.className = 'setrow__label';
    zl.textContent = 'Text size';
    const zh = document.createElement('div');
    zh.className = 'setrow__help';
    zh.textContent = 'Scale of the page inside the reader.';
    zoomText.appendChild(zl);
    zoomText.appendChild(zh);
    const zoom = document.createElement('input');
    zoom.type = 'range';
    zoom.className = 'slider';
    zoom.min = '60';
    zoom.max = '200';
    zoom.step = '5';
    zoom.value = pref.get(PREF_KEYS.readingZoom, '100');
    zoom.style.width = '140px';
    zoom.addEventListener('input', () => {
      pref.set(PREF_KEYS.readingZoom, zoom.value);
      if (window.Reader && window.Reader.setZoom) window.Reader.setZoom(Number(zoom.value));
    });
    zoomRow.appendChild(zoomText);
    zoomRow.appendChild(zoom);
    paper.appendChild(zoomRow);
    frag.appendChild(paper);

    const motion = group('Motion and Sound');
    motion.appendChild(
      row('Page turn sound', 'A soft rustle as a page turns.', toggle(PREF_KEYS.pageSound, true, (on) => {
        if (window.Reader && window.Reader.setSound) window.Reader.setSound(on);
      }))
    );
    motion.appendChild(
      row(
        'Zoom sensitivity',
        'How quickly a two-finger pinch changes the page size.',
        segmented(
          [
            { label: 'Slow', value: 'slow' },
            { label: 'Normal', value: 'normal' },
            { label: 'Fast', value: 'fast' }
          ],
          pref.get(PREF_KEYS.zoomSensitivity, 'normal'),
          (value) => {
            pref.set(PREF_KEYS.zoomSensitivity, value);
            if (window.Reader && window.Reader.setZoomSensitivity) window.Reader.setZoomSensitivity(value);
          }
        )
      )
    );
    motion.appendChild(
      row(
        'Scroll sensitivity',
        'How fast two fingers pan a zoomed-in page.',
        segmented(
          [
            { label: 'Slow', value: 'slow' },
            { label: 'Normal', value: 'normal' },
            { label: 'Fast', value: 'fast' }
          ],
          pref.get(PREF_KEYS.scrollSensitivity, 'normal'),
          (value) => {
            pref.set(PREF_KEYS.scrollSensitivity, value);
            if (window.Reader && window.Reader.setScrollSensitivity) {
              window.Reader.setScrollSensitivity(value);
            }
          }
        )
      )
    );
    frag.appendChild(motion);

    body.replaceChildren(frag);
  }

  function renderLibrary() {
    const frag = document.createDocumentFragment();
    const importGroup = group('Import');
    importGroup.appendChild(row('Import PDF books', 'Books are copied into Flipbook’s own folder so the originals stay untouched.', null));
    importGroup.appendChild(row('Import a folder', 'Adds every PDF inside a folder, including subfolders.', null));
    const btns = document.createElement('div');
    btns.style.display = 'flex';
    btns.style.gap = 'var(--space-2)';
    const b1 = document.createElement('button');
    b1.className = 'btn';
    b1.textContent = 'Import Books…';
    b1.addEventListener('click', () => window.Library.importBooks());
    const b2 = document.createElement('button');
    b2.className = 'btn';
    b2.textContent = 'Import Folder…';
    b2.addEventListener('click', () => window.Library.importFolder());
    btns.appendChild(b1);
    btns.appendChild(b2);
    importGroup.appendChild(btns);
    frag.appendChild(importGroup);

    const coll = group('Collections');
    coll.appendChild(row('Collections organize books without moving files', 'A book can belong to one collection. Removing a collection never deletes a book.', null));
    const newBtn = document.createElement('button');
    newBtn.className = 'btn';
    newBtn.textContent = 'New Collection…';
    newBtn.addEventListener('click', () => window.Library.newCollection());
    coll.appendChild(newBtn);
    frag.appendChild(coll);

    body.replaceChildren(frag);
  }

  function renderShortcuts() {
    const frag = document.createDocumentFragment();
    const g = group();
    for (const [label, keys] of SHORTCUTS) {
      const r = document.createElement('div');
      r.className = 'shortcut';
      const l = document.createElement('span');
      l.textContent = label;
      const k = document.createElement('kbd');
      k.textContent = keys;
      r.appendChild(l);
      r.appendChild(k);
      g.appendChild(r);
    }
    frag.appendChild(g);
    body.replaceChildren(frag);
  }

  async function renderStorage() {
    const frag = document.createDocumentFragment();
    const g = group('This Mac');
    const totals = window.Store.state.home ? window.Store.state.home.totals : { books: 0, bytes: 0, pages: 0 };
    g.appendChild(row('Library size', formatBytes(totals.bytes), null));
    g.appendChild(row('Books', String(totals.books), null));
    g.appendChild(row('Total pages', (totals.pages || 0).toLocaleString(), null));
    frag.appendChild(g);

    const loc = group('Location');
    let appPath = '';
    try {
      appPath = await window.flipbook.getAppPath();
    } catch (err) {
      appPath = '';
    }
    g2();
    function g2() {
      const r = row('Library folder', 'Books and covers are stored here.', null);
      frag.appendChild(loc);
      if (appPath) {
        const p = document.createElement('div');
        p.style.fontFamily = 'var(--font-mono)';
        p.style.fontSize = 'var(--text-xs)';
        p.style.color = 'var(--fg-tertiary)';
        p.style.wordBreak = 'break-all';
        p.style.userSelect = 'text';
        p.textContent = appPath;
        loc.appendChild(p);
      }
    }

    const about = group('About');
    about.appendChild(row('Flipbook', 'A personal library for reading, made for macOS.', null));
    frag.appendChild(about);

    body.replaceChildren(frag);
  }

  function setTab(tab) {
    activeTab = tab;
    document.querySelectorAll('.sheet__tab').forEach((t) => t.classList.toggle('is-active', t.dataset.stab === tab));
    if (tab === 'general') renderGeneral();
    else if (tab === 'reading') renderReading();
    else if (tab === 'library') renderLibrary();
    else if (tab === 'shortcuts') renderShortcuts();
    else if (tab === 'storage') renderStorage();
  }

  function open(tab) {
    scrim.hidden = false;
    setTab(tab || activeTab);
  }

  function close() {
    scrim.hidden = true;
  }

  document.querySelectorAll('.sheet__tab').forEach((t) => {
    t.addEventListener('click', () => setTab(t.dataset.stab));
  });
  $('settingsClose').addEventListener('click', close);
  scrim.addEventListener('mousedown', (e) => {
    if (e.target === scrim) close();
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && !scrim.hidden) {
      e.stopPropagation();
      close();
    }
  });

  window.Settings = { open, close, PREF_KEYS, pref };
})();
