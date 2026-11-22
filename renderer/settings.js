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
    ['Archives', '⌘6'],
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

    frag.appendChild(organizationGroup());

    body.replaceChildren(frag);
  }

  /**
   * AI organization lives in Settings because it is a standing policy, not a
   * one-off action: whether it runs on its own, which agent runs it, and how
   * big the queue has to get before it fires. The manual entry points stay in
   * the sidebar and in Archives.
   */
  function organizationGroup() {
    const g = group('AI Organization');

    // The switch mirrors persisted automation state, which lives in the main
    // process (not in local preferences), so its position is set from
    // autoOrganize.status() a moment after this row is built.
    const automationToggle = toggle('aiAutoOrganizeMirror', false, async (on) => {
      try {
        await window.flipbook.autoOrganize.set({ enabled: on });
        toast(on ? 'Automatic organization is on.' : 'Automatic organization is off.');
      } catch (err) {
        toast('Could not change automation: ' + err.message, { kind: 'error' });
      } finally {
        refreshOrganizationStatus(statusEl, runBtn, automationToggle);
        if (window.Library && window.Library.refresh) window.Library.refresh();
      }
    });
    g.appendChild(
      row(
        'Organize automatically',
        'After documents are imported, Flipbook files them into categories without being asked. Runs are recorded, and every folder it creates is listed in Archives.',
        automationToggle
      )
    );

    // Agent choice: the built-in analyzer needs nothing installed, so it is
    // listed first and is the default for automatic runs.
    const agentRow = document.createElement('div');
    agentRow.className = 'setrow';
    const agentText = document.createElement('div');
    agentText.className = 'setrow__text';
    const agentLabel = document.createElement('div');
    agentLabel.className = 'setrow__label';
    agentLabel.textContent = 'Agent';
    const agentHelp = document.createElement('div');
    agentHelp.className = 'setrow__help';
    agentHelp.textContent = 'Who decides the categories. The built-in analyzer works offline; an installed agent CLI may propose a richer taxonomy.';
    agentText.appendChild(agentLabel);
    agentText.appendChild(agentHelp);

    const agentSelect = document.createElement('select');
    agentSelect.className = 'input select';
    agentSelect.style.maxWidth = '240px';
    agentSelect.appendChild(new Option('Built-in Analyzer (offline)', 'builtin'));
    agentSelect.value = 'builtin';
    agentRow.appendChild(agentText);
    agentRow.appendChild(agentSelect);
    g.appendChild(agentRow);

    const statusEl = document.createElement('div');
    statusEl.className = 'setrow__help ai-org-status';
    statusEl.style.padding = '0 var(--space-4)';
    statusEl.textContent = 'Reading organization status…';
    g.appendChild(statusEl);

    const btnRow = document.createElement('div');
    btnRow.style.display = 'flex';
    btnRow.style.gap = 'var(--space-2)';
    btnRow.style.padding = '0 var(--space-4) var(--space-4)';

    const runBtn = document.createElement('button');
    runBtn.className = 'btn';
    runBtn.textContent = 'Run Now';
    runBtn.addEventListener('click', async () => {
      runBtn.disabled = true;
      const before = runBtn.textContent;
      runBtn.textContent = 'Organizing…';
      try {
        const res = await window.flipbook.autoOrganize.run({ reason: 'settings' });
        if (res.status === 'completed') {
          toast(`Organized ${res.documentsAssigned} into ${res.categoriesCreated} new folders.`);
        } else if (res.status === 'nothing-to-do' || res.status === 'empty') {
          toast('Every document already has a folder.');
        } else if (res.status === 'disabled') {
          toast('Turn automatic organization on first, then run it.', { kind: 'error' });
        } else if (res.status === 'failed') {
          toast(res.error || 'The organization run failed.', { kind: 'error' });
        }
      } catch (err) {
        toast('Could not run organization: ' + err.message, { kind: 'error' });
      } finally {
        runBtn.disabled = false;
        runBtn.textContent = before;
        refreshOrganizationStatus(statusEl, runBtn, automationToggle);
        if (window.Library && window.Library.refresh) window.Library.refresh();
      }
    });

    const reviewBtn = document.createElement('button');
    reviewBtn.className = 'btn';
    reviewBtn.textContent = 'Review Before Applying…';
    reviewBtn.addEventListener('click', () => {
      close();
      if (window.AIOrganizeModal) window.AIOrganizeModal.open({ scope: 'unorganized' });
    });

    const openArchives = document.createElement('button');
    openArchives.className = 'btn';
    openArchives.textContent = 'Open Archives';
    openArchives.addEventListener('click', () => {
      close();
      window.Store.navigate('archives');
      window.Library.refresh();
    });

    btnRow.appendChild(runBtn);
    btnRow.appendChild(reviewBtn);
    btnRow.appendChild(openArchives);
    g.appendChild(btnRow);

    void refreshOrganizationStatus(statusEl, runBtn, automationToggle, agentSelect);
    return g;
  }

  /** Read the live automation state into the settings rows. */
  async function refreshOrganizationStatus(statusEl, runBtn, automationToggle, agentSelect) {
    if (!statusEl) return;
    let status = null;
    try {
      status = await window.flipbook.autoOrganize.status();
    } catch (err) {
      statusEl.textContent = 'Automation status unavailable: ' + err.message;
      return;
    }
    const settings = status.settings || {};
    if (automationToggle) {
      const on = Boolean(settings.enabled);
      automationToggle.classList.toggle('is-on', on);
      automationToggle.setAttribute('aria-checked', String(on));
    }

    if (agentSelect) {
      const agents = await window.flipbook.ai.detectAgents().catch(() => []);
      const current = settings.agentId || 'builtin';
      agentSelect.replaceChildren(new Option('Built-in Analyzer (offline)', 'builtin'));
      for (const a of agents) {
        if (a.id === 'builtin') continue;
        const label = a.isAvailable ? a.name : `${a.name} — not installed`;
        const opt = new Option(label, a.id);
        opt.disabled = !a.isAvailable;
        agentSelect.appendChild(opt);
      }
      agentSelect.value = current;
      if (agentSelect.value !== current) agentSelect.value = 'builtin';
      // Committed on change, so reflect it immediately.
      agentSelect.onchange = async () => {
        try {
          await window.flipbook.autoOrganize.set({ agentId: agentSelect.value });
          toast('Organization agent set to ' + agentSelect.selectedOptions[0].textContent + '.');
        } catch (err) {
          toast('Could not change the agent: ' + err.message, { kind: 'error' });
        }
      };
    }

    const last = status.lastRun;
    const parts = [];
    if (status.running) {
      parts.push('A run is in progress.');
    } else if (!settings.enabled) {
      parts.push('Automation is off.');
    } else {
      parts.push(`Automation is on; it runs after imports when ${settings.minBooks} or more documents need a folder.`);
    }
    if (status.uncategorized > 0) {
      parts.push(`${status.uncategorized} ${status.uncategorized === 1 ? 'document has' : 'documents have'} no folder yet.`);
    } else {
      parts.push('Every document has a folder.');
    }
    if (last && last.status === 'completed') {
      const when = last.finishedAt ? new Date(last.finishedAt).toLocaleString() : '';
      parts.push(`Last run ${when}: ${last.documentsAssigned} filed into ${last.categoriesCreated} folders.`);
    } else if (last && last.status === 'failed') {
      parts.push(`Last run failed${last.error ? ': ' + last.error : '.'}`);
    }
    statusEl.textContent = parts.join(' ');
    if (runBtn) runBtn.disabled = Boolean(status.running);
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
    const aboutCard = document.createElement('div');
    aboutCard.className = 'settings-about-card';
    aboutCard.innerHTML = `
      <img src="logo.svg" alt="Flipbook Logo" class="settings-about-logo" width="44" height="44" draggable="false">
      <div class="settings-about-info">
        <div class="settings-about-name">Flipbook</div>
        <div class="settings-about-desc">A personal library for reading, made for macOS.</div>
        <div class="settings-about-version">Version 0.1.0</div>
      </div>
    `;
    about.appendChild(aboutCard);
    frag.appendChild(about);

    body.replaceChildren(frag);
  }

  async function renderBackup() {
    const frag = document.createDocumentFragment();

    const g = group('Library Backup & Migration');
    g.appendChild(
      row(
        'Export and restore library',
        'Back up your entire Flipbook library, books, nested categories, tags, bookmarks, reading history, and settings into a single portable .flipbookbackup file.',
        null
      )
    );

    const btnRow = document.createElement('div');
    btnRow.style.display = 'flex';
    btnRow.style.gap = 'var(--space-2)';
    btnRow.style.marginTop = 'var(--space-2)';

    const exportBtn = document.createElement('button');
    exportBtn.className = 'btn btn--primary';
    exportBtn.textContent = 'Export Library Backup…';
    exportBtn.addEventListener('click', () => {
      close();
      if (window.BackupUI) window.BackupUI.openExport();
    });

    const restoreBtn = document.createElement('button');
    restoreBtn.className = 'btn';
    restoreBtn.textContent = 'Restore from Backup…';
    restoreBtn.addEventListener('click', () => {
      close();
      if (window.BackupUI) window.BackupUI.openRestore();
    });

    btnRow.appendChild(exportBtn);
    btnRow.appendChild(restoreBtn);
    g.appendChild(btnRow);
    frag.appendChild(g);

    const gDetails = group('Cross-Mac Portability');
    gDetails.appendChild(
      row(
        'Self-contained archive',
        'Includes actual PDF and EPUB files, covers, metadata, and reading logs with SHA-256 verification. Portable relative paths adapt automatically to different Macs.',
        null
      )
    );
    gDetails.appendChild(
      row(
        'Cloud links and offline copies',
        'Cloud document links and folder structures are preserved without exposing passwords or tokens. Downloaded offline copies can be included or re-downloaded.',
        null
      )
    );
    frag.appendChild(gDetails);

    body.replaceChildren(frag);
  }


  // ------------------------------- PDF Finder ------------------------------

  // The finder's settings live in the library database, not in localStorage:
  // they are read by the main process, which never sees localStorage. Every
  // control here writes through `finder.settings(patch)` and takes the clamped
  // value the main process sends back, so the pane can never show "60 seconds"
  // while the finder is using "120".
  let finderState = null;

  function finderNumber(label, help, key, min, max, suffix = '') {
    const input = document.createElement('input');
    input.className = 'input';
    input.type = 'number';
    input.min = String(min);
    input.max = String(max);
    input.style.width = '84px';
    input.value = String(finderState.settings[key]);
    const commit = async () => {
      const value = Number(input.value);
      if (!Number.isFinite(value)) return;
      const result = await window.flipbook.finder.settings({ [key]: value });
      if (result && result.ok) {
        finderState = result;
        input.value = String(result.settings[key]);
      }
    };
    input.addEventListener('change', commit);
    input.addEventListener('blur', commit);
    const wrap = document.createElement('div');
    wrap.style.display = 'flex';
    wrap.style.alignItems = 'center';
    wrap.style.gap = '6px';
    wrap.appendChild(input);
    if (suffix) {
      const span = document.createElement('span');
      span.className = 'setrow__help';
      span.textContent = suffix;
      wrap.appendChild(span);
    }
    return row(label, help, wrap);
  }

  function finderToggle(label, help, key) {
    const btn = document.createElement('button');
    btn.className = 'switch';
    btn.type = 'button';
    btn.setAttribute('role', 'switch');
    const sync = () => {
      const on = Boolean(finderState.settings[key]);
      btn.classList.toggle('is-on', on);
      btn.setAttribute('aria-checked', String(on));
    };
    sync();
    btn.addEventListener('click', async () => {
      const result = await window.flipbook.finder.settings({ [key]: !finderState.settings[key] });
      if (result && result.ok) {
        finderState = result;
        sync();
      }
    });
    return btn;
  }

  function finderSecret(label, help, account, { validate = null, placeholder = '' } = {}) {
    const wrap = document.createElement('div');
    wrap.className = 'finder-settings__secret';

    const input = document.createElement('input');
    input.className = 'input';
    input.type = 'password';
    input.placeholder = finderState.credentials[account] && finderState.credentials[account].has ? 'Saved in your Keychain' : placeholder;
    input.autocomplete = 'off';
    input.spellcheck = false;

    const save = document.createElement('button');
    save.className = 'btn btn--sm';
    save.type = 'button';
    save.textContent = 'Save';
    save.addEventListener('click', async () => {
      const value = input.value.trim();
      if (!value) return;
      const result = await window.flipbook.finder.credential(account, value);
      if (result && result.ok) {
        finderState = result;
        input.value = '';
        input.placeholder = 'Saved in your Keychain';
        toast(`${label} saved`);
        renderFinder();
      } else {
        toast((result && result.error) || 'That value could not be saved', { kind: 'error' });
      }
    });

    const clear = document.createElement('button');
    clear.className = 'btn btn--sm btn--ghost';
    clear.type = 'button';
    clear.textContent = 'Remove';
    clear.disabled = !(finderState.credentials[account] && finderState.credentials[account].has);
    clear.addEventListener('click', async () => {
      const result = await window.flipbook.finder.clearCredential(account);
      if (result && result.ok) {
        finderState = result;
        toast(`${label} removed`);
        renderFinder();
      }
    });

    wrap.appendChild(input);
    wrap.appendChild(save);
    wrap.appendChild(clear);
    return row(label, help, wrap);
  }

  async function renderFinder() {
    const frag = document.createDocumentFragment();
    if (!window.flipbook || !window.flipbook.finder) {
      frag.appendChild(row('PDF Finder is unavailable', 'This build does not expose the finder service.', null));
      body.replaceChildren(frag);
      return;
    }
    if (!finderState) {
      body.replaceChildren(row('Loading…', null, null));
      try {
        finderState = await window.flipbook.finder.describeSettings();
      } catch (err) {
        body.replaceChildren(row('The finder settings could not be read', err.message, null));
        return;
      }
      if (!finderState || finderState.ok === false) {
        body.replaceChildren(row('The finder settings could not be read', (finderState && finderState.error) || '', null));
        return;
      }
    }

    const settings = finderState.settings;

    // ---- destination ----
    const dest = group('Where found PDFs are saved');
    const destWrap = document.createElement('div');
    destWrap.style.display = 'flex';
    destWrap.style.gap = '8px';
    destWrap.style.alignItems = 'center';
    destWrap.style.minWidth = '0';
    const destPath = document.createElement('code');
    destPath.className = 'setrow__help';
    destPath.textContent = settings.downloadDir;
    destPath.style.overflow = 'hidden';
    destPath.style.textOverflow = 'ellipsis';
    destPath.style.whiteSpace = 'nowrap';
    destPath.style.maxWidth = '320px';
    const choose = document.createElement('button');
    choose.className = 'btn btn--sm';
    choose.type = 'button';
    choose.textContent = 'Choose…';
    choose.addEventListener('click', async () => {
      const result = await window.flipbook.finder.chooseDownloadDir();
      if (result && result.ok && !result.canceled) {
        finderState = result;
        renderFinder();
      }
    });
    destWrap.appendChild(destPath);
    destWrap.appendChild(choose);
    dest.appendChild(row('Destination', 'A folder you own. Nothing is ever written outside it, and a new file never overwrites an unrelated one.', destWrap));
    frag.appendChild(dest);

    // ---- speed ----
    const speed = group('Speed and politeness');
    speed.appendChild(finderToggle('Start in Fast mode', 'Open-access sources first with moderate concurrency. This is the default for a new batch.', 'fastMode'));
    speed.appendChild(finderToggle('Start in Ultra Fast mode', 'Skips the Crossref title lookup and raises concurrency. It finds fewer paywalled PDFs, because it asks fewer questions.', 'ultraFast'));
    speed.appendChild(finderNumber('Books at once', 'How many books are resolved and downloaded in parallel. Higher is faster and more likely to be rate limited.', 'concurrency', finderState.limits.concurrency.min, finderState.limits.concurrency.max, 'books'));
    speed.appendChild(finderNumber('Gap between requests to one site', 'A minimum pause between two requests to the same publisher, in milliseconds.', 'domainGapMs', finderState.limits.domainGapMs.min, finderState.limits.domainGapMs.max, 'ms'));
    speed.appendChild(finderNumber('Pause before each request', 'An extra delay before every outward request, across all sites.', 'requestDelayMs', finderState.limits.requestDelayMs.min, finderState.limits.requestDelayMs.max, 'ms'));
    speed.appendChild(finderNumber('Request timeout', 'Abandon a single request after this many milliseconds.', 'requestTimeoutMs', finderState.limits.requestTimeoutMs.min, finderState.limits.requestTimeoutMs.max, 'ms'));
    speed.appendChild(finderNumber('Largest PDF', 'Refuse a file larger than this. The transfer is stopped at the limit rather than after it.', 'maxDownloadBytes', finderState.limits.maxDownloadBytes.min, finderState.limits.maxDownloadBytes.max, 'bytes'));
    speed.appendChild(finderNumber('Automatic retries', 'How many times a network timeout or a rate limit is retried before it is reported.', 'retries', finderState.limits.retries.min, finderState.limits.retries.max, 'retries'));
    frag.appendChild(speed);

    // ---- sources ----
    const sourcesGroup = group('Sources and order');
    sourcesGroup.appendChild(
      row(
        'Which sources are asked, and in what order',
        'Higher numbers are asked first. A source that is switched off is never contacted. Unpaywall, OpenAlex and Semantic Scholar need no account; CORE and Semantic Scholar accept a free key for higher limits.',
        null
      )
    );
    const list = document.createElement('div');
    for (const id of finderState.providers) {
      const line = document.createElement('label');
      line.className = 'finder-settings__src';

      const box = document.createElement('input');
      box.type = 'checkbox';
      box.checked = settings.enabledSources.includes(id);
      box.addEventListener('change', async () => {
        const enabled = new Set(settings.enabledSources);
        if (box.checked) enabled.add(id);
        else enabled.delete(id);
        const result = await window.flipbook.finder.settings({ enabledSources: [...enabled] });
        if (result && result.ok) {
          finderState = result;
          renderFinder();
        }
      });

      const name = document.createElement('span');
      name.textContent = id;

      const priority = document.createElement('input');
      priority.className = 'input finder-settings__srcnum';
      priority.type = 'number';
      priority.min = '1';
      priority.max = '200';
      priority.value = String(settings.priorities[id] != null ? settings.priorities[id] : 80);
      priority.addEventListener('change', async () => {
        const result = await window.flipbook.finder.settings({ priorities: { [id]: Number(priority.value) } });
        if (result && result.ok) {
          finderState = result;
          priority.value = String(result.settings.priorities[id]);
        }
      });

      line.appendChild(box);
      line.appendChild(name);
      line.appendChild(priority);
      list.appendChild(line);
    }
    sourcesGroup.appendChild(list);
    frag.appendChild(sourcesGroup);

    // ---- credentials ----
    const creds = group('Credentials (stored in your macOS Keychain)');
    creds.appendChild(
      row(
        finderState.keychain && finderState.keychain.available ? 'Keychain available' : 'Keychain unavailable',
        finderState.keychain && finderState.keychain.available
          ? 'Secrets are stored with the system Keychain, under “Flipbook PDF Finder”. They are never written to the database, a settings file, or a log.'
          : (finderState.keychain && finderState.keychain.warning) || 'Without Keychain access, secrets are kept in memory for this session only.',
        null
      )
    );
    if (!settings.institutionalProxyEnabled) {
      creds.appendChild(finderToggle('Use my institution’s proxy', 'Send paywalled requests through your library proxy, as you would in a browser. Flipbook never types credentials into a publisher page.', 'institutionalProxyEnabled'));
    } else {
      creds.appendChild(finderToggle('Use my institution’s proxy', 'Send paywalled requests through your library proxy, as you would in a browser.', 'institutionalProxyEnabled'));
    }
    creds.appendChild(finderSecret('Unpaywall email', 'Unpaywall asks for a contact address as a courtesy. It is the single highest-value field here: it unlocks legal open-access locations for most DOIs.', 'unpaywallEmail', { placeholder: 'you@example.com' }));
    creds.appendChild(finderSecret('CORE API key', 'A free key from core.ac.uk raises the rate limit on a very large open-access aggregator.', 'coreApiKey'));
    creds.appendChild(finderSecret('OpenAlex API key', 'Optional. An email-derived polite pool is used when this is empty.', 'openalexApiKey'));
    creds.appendChild(finderSecret('Semantic Scholar API key', 'Optional. Without a key, the public API is heavily rate limited.', 'semanticscholarApiKey'));
    creds.appendChild(finderSecret('Institutional proxy URL', 'For example https://ezproxy.your-university.edu/login?url={url}. Requests that need a subscription are routed through it.', 'institutionalProxyUrl', { placeholder: 'https://…/login?url=' }));
    frag.appendChild(creds);

    body.replaceChildren(frag);
  }

  // --------------------------------------------------------- Flipbook AI ----

  let aiCache = null;

  function aiInput(value, { placeholder, type = 'text', mono = false, width } = {}) {
    const input = document.createElement('input');
    input.className = 'input';
    input.type = type;
    input.value = value == null ? '' : String(value);
    if (placeholder) input.placeholder = placeholder;
    if (mono) input.style.fontFamily = 'var(--font-mono)';
    input.style.minWidth = '0';
    input.style.width = width || '260px';
    return input;
  }

  function aiButton(label, onClick, { kind = '' } = {}) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = `btn btn--sm${kind ? ` ${kind}` : ''}`;
    b.textContent = label;
    b.addEventListener('click', onClick);
    return b;
  }

  async function aiPatch(patch) {
    const res = await window.flipbook.aiAssist.updateSettings(patch);
    if (!res || !res.ok) {
      toast((res && res.message) || 'That change could not be saved', 'error');
      return false;
    }
    aiCache = null;
    if (window.AIAssistant) window.AIAssistant.reloadSettings && window.AIAssistant.reloadSettings();
    return true;
  }

  async function renderAi() {
    const frag = document.createDocumentFragment();
    if (!window.flipbook || !window.flipbook.aiAssist) {
      frag.appendChild(row('Flipbook AI is unavailable', 'This build does not expose the assistant service.', null));
      body.replaceChildren(frag);
      return;
    }
    if (!aiCache) {
      body.replaceChildren(row('Loading…', null, null));
      try {
        const settings = await window.flipbook.aiAssist.settings();
        const pres = await window.flipbook.aiAssist.providers();
        aiCache = { settings, providers: pres && pres.ok ? pres.data : [] };
      } catch (err) {
        body.replaceChildren(row('The assistant settings could not be read', err.message, null));
        return;
      }
    }

    const { settings, providers } = aiCache;
    const activeId = settings.activeProviderId;
    const active = providers.find((p) => p.id === activeId) || null;

    // ---- provider choice ----
    const pick = group('Model provider');
    const picker = segmented(
      providers.map((p) => ({ value: p.id, label: p.label })),
      activeId,
      async (value) => {
        if (await aiPatch({ activeProviderId: value })) {
          aiCache = null;
          renderAi();
        }
      }
    );
    pick.appendChild(picker);
    if (active) {
      pick.appendChild(row(
        'Where it runs',
        active.local
          ? 'This provider runs on this Mac. Excerpts never leave the machine.'
          : 'This provider is reached over the network. Passages are sent only after you allow it below, and only the passages an answer needs.',
        (() => {
          const tag = document.createElement('span');
          tag.className = 'ai__chip ' + (active.local ? 'is-local' : 'is-cloud');
          tag.textContent = active.local ? 'On this Mac' : 'Cloud';
          return tag;
        })()
      ));
      if (active.hint) pick.appendChild(row('Status', active.hint, null));
    }
    frag.appendChild(pick);

    if (active) {
      // ---- model + endpoint ----
      const g = group('Model and endpoint');

      const modelInput = aiInput(active.model, {
        placeholder: active.kind === 'opencode' ? 'Default model (leave empty to use the CLI’s own)' : 'Model id',
        mono: true
      });
      const modelRow = row('Model', 'The model id this provider should be asked for.', modelInput);
      g.appendChild(modelRow);

      if (active.kind !== 'opencode' || active.transport === 'http') {
        const urlInput = aiInput(active.baseUrl, { placeholder: 'https://…/v1', mono: true, width: '300px' });
        g.appendChild(row('Base URL', 'An OpenAI-compatible root, or an Ollama/Ollama-style host. Must be http or https.', urlInput));
        const saveUrl = aiButton('Save', async () => {
          const ok = await aiPatch({ providers: { [activeId]: { baseUrl: urlInput.value.trim() } } });
          if (ok) toast('Endpoint saved');
        });
        urlInput.addEventListener('keydown', (e) => { if (e.key === 'Enter') saveUrl.click(); });
        modelRow.appendChild(saveUrl);
      }

      modelInput.addEventListener('keydown', async (e) => {
        if (e.key !== 'Enter') return;
        if (await aiPatch({ providers: { [activeId]: { model: modelInput.value.trim() } } })) toast('Model saved');
      });
      modelRow.appendChild(aiButton('Save', async () => {
        if (await aiPatch({ providers: { [activeId]: { model: modelInput.value.trim() } } })) toast('Model saved');
      }));

      if (active.kind === 'opencode') {
        // Which CLI actually answers is a real setting, not an assumption: the
        // installed agent may be OpenCode, Kilo or Antigravity, and they do not
        // share a command line.
        const binInput = aiInput(active.binPath || '', {
          placeholder: 'Leave empty to detect opencode, kilo or agy',
          mono: true,
          width: '300px'
        });
        const saveBin = aiButton('Save', async () => {
          if (await aiPatch({ providers: { [activeId]: { binPath: binInput.value.trim() } } })) {
            aiCache = null;
            toast('CLI path saved');
            renderAi();
          }
        });
        binInput.addEventListener('keydown', (e) => { if (e.key === 'Enter') saveBin.click(); });
        const binRow = row('CLI binary', 'The agent Flipbook runs a question through. Empty means it looks for opencode, then kilo, then agy.', binInput);
        binRow.appendChild(saveBin);
        g.appendChild(binRow);
      }

      const detect = aiButton('Detect', async () => {
        detect.disabled = true;
        detect.textContent = 'Checking…';
        const res = await window.flipbook.aiAssist.models(activeId);
        detect.disabled = false;
        detect.textContent = 'Detect';
        if (!res || !res.ok) {
          toast((res && res.message) || 'No models could be listed', 'error');
          return;
        }
        const names = res.data && res.data.models ? res.data.models : [];
        if (!names.length) {
          toast('The provider returned no models');
          return;
        }
        const list = document.createElement('select');
        list.className = 'input';
        list.style.minWidth = '220px';
        for (const name of names) {
          const opt = document.createElement('option');
          opt.value = name;
          opt.textContent = name;
          list.appendChild(opt);
        }
        list.value = active.model || names[0];
        modelRow.insertBefore(list, modelRow.lastChild);
        list.addEventListener('change', () => { modelInput.value = list.value; });
        modelInput.value = list.value;
        toast(`${names.length} models available`);
      });
      const test = aiButton('Test connection', async () => {
        test.disabled = true;
        test.textContent = 'Testing…';
        const res = await window.flipbook.aiAssist.testProvider(activeId);
        test.disabled = false;
        test.textContent = 'Test connection';
        if (!res || !res.ok) { toast((res && res.message) || 'The provider did not answer', 'error'); return; }
        toast(res.data && res.data.ok ? 'The provider answered' : (res.data && res.data.message) || 'No answer', res.data && res.data.ok ? undefined : 'error');
      });
      const actions = document.createElement('div');
      actions.style.display = 'flex';
      actions.style.gap = '6px';
      actions.appendChild(detect);
      actions.appendChild(test);
      g.appendChild(row('Connection', 'Detection lists the models the endpoint serves; Test asks it for a one-line reply.', actions));
      frag.appendChild(g);

      // ---- credentials ----
      if (active.needsKey) {
        const c = group('Credentials');
        const keyInput = aiInput('', { placeholder: active.configured ? 'A key is stored in the Keychain' : 'Paste the API key', type: 'password', mono: true, width: '260px' });
        const saveKey = aiButton('Save key', async () => {
          const value = keyInput.value.trim();
          if (!value) { toast('Paste a key first', 'error'); return; }
          const res = await window.flipbook.aiAssist.setKey(activeId, value);
          if (!res || !res.ok) { toast((res && res.message) || 'The key could not be saved', 'error'); return; }
          keyInput.value = '';
          aiCache = null;
          toast('Key saved in the macOS Keychain');
          renderAi();
        });
        const clearKey = aiButton('Remove', async () => {
          const res = await window.flipbook.aiAssist.clearKey(activeId);
          if (!res || !res.ok) { toast((res && res.message) || 'The key could not be removed', 'error'); return; }
          aiCache = null;
          toast('Key removed');
          renderAi();
        }, { kind: 'btn--quiet' });
        const wrap = document.createElement('div');
        wrap.style.display = 'flex';
        wrap.style.gap = '6px';
        wrap.appendChild(keyInput);
        wrap.appendChild(saveKey);
        wrap.appendChild(clearKey);
        c.appendChild(row('API key', 'Stored in the login Keychain under com.flipbook.ai, never in settings, logs, or the page.', wrap));
        frag.appendChild(c);
      }

      // ---- consent ----
      if (!active.local) {
        const cg = group('Sending excerpts');
        const approved = !!(active.consent && active.consent.approved);
        const sw = document.createElement('button');
        sw.type = 'button';
        sw.className = 'switch' + (approved ? ' is-on' : '');
        sw.setAttribute('role', 'switch');
        sw.setAttribute('aria-checked', String(approved));
        sw.addEventListener('click', async () => {
          const res = approved
            ? await window.flipbook.aiAssist.revoke(activeId)
            : await window.flipbook.aiAssist.approve(activeId);
          if (!res || !res.ok) { toast((res && res.message) || 'That change could not be saved', 'error'); return; }
          aiCache = null;
          renderAi();
        });
        cg.appendChild(row('Allow cloud answers for this provider', 'Without this, the assistant will not send a single character to this endpoint. The PDF file itself is never uploaded.', sw));
        frag.appendChild(cg);
      }
    }

    // ---- behaviour ----
    const b = group('Behaviour');
    const shortcut = aiInput(settings.shortcut, { placeholder: 'CmdOrCtrl+Shift+A', mono: true, width: '200px' });
    const saveShortcut = aiButton('Save', async () => {
      if (await aiPatch({ shortcut: shortcut.value.trim() })) toast('Shortcut saved');
    });
    const shortcutWrap = document.createElement('div');
    shortcutWrap.style.display = 'flex';
    shortcutWrap.style.gap = '6px';
    shortcutWrap.appendChild(shortcut);
    shortcutWrap.appendChild(saveShortcut);
    b.appendChild(row('Shortcut', 'Opens and closes the assistant panel. Written like CmdOrCtrl+Shift+A.', shortcutWrap));

    const follow = document.createElement('button');
    follow.type = 'button';
    follow.className = 'switch' + (settings.followSources !== false ? ' is-on' : '');
    follow.setAttribute('role', 'switch');
    follow.setAttribute('aria-checked', String(settings.followSources !== false));
    follow.addEventListener('click', async () => {
      const next = !(settings.followSources !== false);
      if (await aiPatch({ followSources: next })) { aiCache = null; renderAi(); }
    });
    b.appendChild(row('Jump to the first passage', 'After an answer, scroll to the passage it is based on and highlight it.', follow));

    const outside = document.createElement('button');
    outside.type = 'button';
    outside.className = 'switch' + (settings.allowExternalKnowledge ? ' is-on' : '');
    outside.setAttribute('role', 'switch');
    outside.setAttribute('aria-checked', String(!!settings.allowExternalKnowledge));
    outside.addEventListener('click', async () => {
      if (await aiPatch({ allowExternalKnowledge: !settings.allowExternalKnowledge })) { aiCache = null; renderAi(); }
    });
    b.appendChild(row('Allow knowledge from outside the book', 'Off by default. When off, an answer with no supporting passage in the document is refused rather than answered from the model’s training data.', outside));
    frag.appendChild(b);

    // ---- privacy ----
    const p = group('Privacy');
    p.appendChild(row(
      'What leaves this Mac',
      'Only the passages retrieved for a question, as labelled excerpts, and only for a cloud provider you have allowed. The PDF, its file name, your notes and your library never leave this Mac. The index is cached under Application Support and can be deleted at any time.',
      null
    ));
    const clearAll = aiButton('Delete all AI indexes', async () => {
      clearAll.disabled = true;
      const res = await window.flipbook.aiAssist.indexClearAll();
      clearAll.disabled = false;
      if (res && res.ok) toast('Indexes deleted');
      else toast((res && res.message) || 'The indexes could not be deleted', 'error');
    }, { kind: 'btn--quiet' });
    p.appendChild(row('Cached document index', 'Rebuilding takes a few seconds per hundred pages and needs no network for keyword search.', clearAll));
    frag.appendChild(p);

    body.replaceChildren(frag);
  }


  // -------------------------------- Z-Library --------------------------------

  // One pane writes two stores, and this is why: the catalogue's own settings
  // (mirror, downloads folder, whether downloads are allowed at all) live in the
  // library database behind `zlib:*`, while the opt-in that puts its results into
  // Research Discovery lives in the discovery settings, because that is the
  // switch the discovery engine reads. Keeping them in one pane means the reader
  // never has to guess which of two screens controls what.

  let zlibState = null;
  let zlibMode = 'password';

  function zlibSwitch(on, onToggle) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'switch';
    btn.setAttribute('role', 'switch');
    btn.classList.toggle('is-on', Boolean(on));
    btn.setAttribute('aria-checked', String(Boolean(on)));
    btn.addEventListener('click', async () => {
      btn.disabled = true;
      await onToggle(!on);
      btn.disabled = false;
    });
    return btn;
  }

  function zlibField(label, value, { type = 'text', placeholder = '', autocomplete = 'off' } = {}) {
    const wrap = document.createElement('div');
    wrap.style.display = 'flex';
    wrap.style.flexDirection = 'column';
    wrap.style.gap = '3px';
    const name = document.createElement('span');
    name.className = 'setrow__help';
    name.textContent = label;
    const input = document.createElement('input');
    input.className = 'input';
    input.type = type;
    input.value = value || '';
    input.placeholder = placeholder;
    input.autocomplete = autocomplete;
    input.spellcheck = false;
    input.style.width = '210px';
    wrap.appendChild(name);
    wrap.appendChild(input);
    return { wrap, input };
  }

  async function loadZlib() {
    const [status, credentials, discovery] = await Promise.all([
      window.flipbook.zlib.status(),
      window.flipbook.zlib.credentials.status(),
      window.flipbook.discovery ? window.flipbook.discovery.status() : Promise.resolve(null)
    ]);
    return {
      status: status && status.ok !== false ? status : null,
      credentials: credentials && credentials.ok !== false ? credentials : null,
      enableZlib: Boolean(discovery && discovery.settings && discovery.settings.enableZlib)
    };
  }

  function zlibAccountRow() {
    const line = document.createElement('div');
    line.className = 'setrow';
    const text = document.createElement('div');
    text.className = 'setrow__text';
    const label = document.createElement('div');
    label.className = 'setrow__label';
    const help = document.createElement('div');
    help.className = 'setrow__help';
    const status = zlibState && zlibState.status;
    const credentials = zlibState && zlibState.credentials;
    if (credentials && credentials.configured) {
      label.textContent = `Signed in as ${credentials.hint || 'your account'}`;
      const bits = [];
      if (credentials.mode) bits.push(credentials.mode === 'token' ? 'session key' : 'email and password');
      bits.push(credentials.backend === 'keychain' ? 'stored in the macOS Keychain' : 'held for this session only');
      if (credentials.quota && credentials.quota.downloadLimit) {
        bits.push(`${credentials.quota.downloadsToday || 0} of ${credentials.quota.downloadLimit} downloads used today`);
      } else if (status && status.quota && status.quota.downloadLimit) {
        bits.push(`${status.quota.downloadsToday || 0} of ${status.quota.downloadLimit} downloads used today`);
      }
      help.textContent = bits.join(' · ');
    } else {
      label.textContent = 'No Z-Library account stored';
      help.textContent = 'Searching the catalogue needs no account. Downloading a book does.';
    }
    text.appendChild(label);
    text.appendChild(help);
    line.appendChild(text);

    if (credentials && credentials.configured) {
      const verify = document.createElement('button');
      verify.type = 'button';
      verify.className = 'btn btn--quiet btn--sm';
      verify.textContent = 'Test';
      verify.addEventListener('click', async () => {
        verify.disabled = true;
        const res = await window.flipbook.zlib.verify();
        verify.disabled = false;
        if (res && res.ok) toast(`Signed in as ${res.account || 'your account'}`);
        else toast((res && res.message) || 'Z-Library refused that account', { kind: 'error' });
        zlibState = await loadZlib();
        renderZlib();
      });
      const remove = document.createElement('button');
      remove.type = 'button';
      remove.className = 'btn btn--quiet btn--sm';
      remove.textContent = 'Remove';
      remove.addEventListener('click', async () => {
        remove.disabled = true;
        await window.flipbook.zlib.credentials.remove();
        toast('Z-Library account removed');
        zlibState = await loadZlib();
        renderZlib();
      });
      line.appendChild(verify);
      line.appendChild(remove);
    }
    return line;
  }

  function zlibCredentialForm() {
    const frag = document.createDocumentFragment();
    const status = zlibState && zlibState.status;

    const modes = segmented(
      [
        { value: 'password', label: 'Email & password' },
        { value: 'token', label: 'Session key' }
      ],
      zlibMode,
      (value) => { zlibMode = value; renderZlib(); }
    );
    frag.appendChild(row('How to sign in', 'Z-Library controls its login endpoint separately from the rest of the API, so a password sign-in can be refused while a session key still works.', modes));

    if (zlibMode === 'password') {
      const email = zlibField('Email', '', { type: 'email', placeholder: 'you@example.com' });
      const password = zlibField('Password', '', { type: 'password', placeholder: 'Your Z-Library password' });
      frag.appendChild(row('Account', 'Used once to obtain a session, then kept in the macOS Keychain.', email.wrap));
      frag.appendChild(row('Password', null, password.wrap));
      const save = document.createElement('button');
      save.type = 'button';
      save.className = 'btn btn--sm';
      save.textContent = 'Sign in and save';
      save.addEventListener('click', async () => {
        save.disabled = true;
        const res = await window.flipbook.zlib.credentials.set({
          mode: 'password', email: email.input.value.trim(), password: password.input.value, verify: true
        });
        save.disabled = false;
        if (!res || res.ok === false) {
          toast((res && res.message) || (res && res.error) || 'That account could not be saved', { kind: 'error' });
          return;
        }
        if (res.verified && res.verified.ok) toast(`Signed in as ${res.verified.account}`);
        else toast((res.verified && res.verified.message) || 'Saved, but the sign-in was refused', { kind: 'error' });
        zlibState = await loadZlib();
        renderZlib();
      });
      frag.appendChild(row('Save', null, save));
    } else {
      const userId = zlibField('Account id', '', { placeholder: 'the number in remix_userid' });
      const userKey = zlibField('Session key', '', { type: 'password', placeholder: 'the value of remix_userkey' });
      frag.appendChild(row('Cookie pair', 'Open z-library in your browser, sign in, and copy the remix_userid and remix_userkey cookie values. Nothing else is stored.', userId.wrap));
      frag.appendChild(row('Session key', null, userKey.wrap));
      const save = document.createElement('button');
      save.type = 'button';
      save.className = 'btn btn--sm';
      save.textContent = 'Save and verify';
      save.addEventListener('click', async () => {
        save.disabled = true;
        const res = await window.flipbook.zlib.credentials.set({
          mode: 'token', userId: userId.input.value.trim(), userKey: userKey.input.value.trim(), verify: true
        });
        save.disabled = false;
        if (!res || res.ok === false) {
          toast((res && res.message) || (res && res.error) || 'That session could not be saved', { kind: 'error' });
          return;
        }
        if (res.verified && res.verified.ok) toast(`Signed in as ${res.verified.account}`);
        else toast((res.verified && res.verified.message) || 'Saved, but the session was refused', { kind: 'error' });
        zlibState = await loadZlib();
        renderZlib();
      });
      frag.appendChild(row('Save', null, save));
    }

    if (status && status.warning) {
      frag.appendChild(row('Keychain unavailable', status.warning, null));
    }
    return frag;
  }

  async function renderZlib() {
    const frag = document.createDocumentFragment();
    if (!window.flipbook || !window.flipbook.zlib) {
      frag.appendChild(row('Z-Library is unavailable', 'This build does not expose a Z-Library service.', null));
      body.replaceChildren(frag);
      return;
    }

    if (!zlibState) {
      body.replaceChildren(row('Loading…', null, null));
      try {
        zlibState = await loadZlib();
      } catch (err) {
        body.replaceChildren(row('Z-Library settings could not be read', err && err.message, null));
        return;
      }
    }

    const status = zlibState.status || {};

    const notes = group('Catalogue');
    notes.appendChild(row(
      'Books, PDFs, articles and papers',
      'Z-Library results appear in Research Discovery and in search results once this is on. Searching needs no account; a download does.',
      zlibSwitch(zlibState.enableZlib, async (next) => {
        if (!window.flipbook.discovery) return;
        const res = await window.flipbook.discovery.settings.update({ enableZlib: next });
        if (!res || res.ok === false) {
          toast((res && res.error) || 'That change could not be saved', { kind: 'error' });
          return;
        }
        zlibState = await loadZlib();
        renderZlib();
      })
    ));
    frag.appendChild(notes);

    const account = group('Account');
    account.appendChild(zlibAccountRow());
    frag.appendChild(account);

    const creds = group('Credentials');
    creds.appendChild(zlibCredentialForm());
    frag.appendChild(creds);

    const mirror = group('Mirror');
    const hosts = (status.mirrors || []).map((entry) => ({ value: entry.host, label: entry.label }));
    const select = document.createElement('select');
    select.className = 'disc-select';
    for (const option of hosts) {
      const el = document.createElement('option');
      el.value = option.value;
      el.textContent = option.label;
      if (option.value === status.domain) el.selected = true;
      select.appendChild(el);
    }
    // A personal domain is not in the list, and the list must not silently claim
    // to be the current value when it is not.
    if (status.domainIsCustom) {
      const el = document.createElement('option');
      el.value = status.domain;
      el.textContent = `${status.domain} (your domain)`;
      el.selected = true;
      select.appendChild(el);
    }
    select.addEventListener('change', async () => {
      const res = await window.flipbook.zlib.settings({ domain: select.value });
      if (!res || res.ok === false) {
        toast((res && res.error) || 'That mirror could not be saved', { kind: 'error' });
        return;
      }
      zlibState = await loadZlib();
      renderZlib();
    });
    mirror.appendChild(row('Mirror', 'Downloads usually need your own personal Z-Library domain, which the service tells you on your account page.', select));

    const custom = zlibField('Personal domain', status.domainIsCustom ? status.domain : '', { placeholder: 'your-domain.example' });
    const applyCustom = document.createElement('button');
    applyCustom.type = 'button';
    applyCustom.className = 'btn btn--sm';
    applyCustom.textContent = 'Use this domain';
    applyCustom.addEventListener('click', async () => {
      const value = custom.input.value.trim();
      if (!value) return;
      applyCustom.disabled = true;
      const res = await window.flipbook.zlib.settings({ domain: value });
      applyCustom.disabled = false;
      if (!res || res.ok === false) {
        toast((res && res.error) || 'That domain cannot be used', { kind: 'error' });
        return;
      }
      toast('Mirror updated');
      zlibState = await loadZlib();
      renderZlib();
    });
    mirror.appendChild(row('Personal domain', 'An https address, no path. Your account credential is only ever sent to the mirror you choose here.', custom.wrap));
    mirror.appendChild(row('Apply', null, applyCustom));
    frag.appendChild(mirror);

    const downloads = group('Downloads');
    downloads.appendChild(row(
      'Allow downloads',
      'Off means Flipbook will not write a Z-Library file even when a card asks.',
      zlibSwitch(status.downloadsEnabled !== false, async (next) => {
        const res = await window.flipbook.zlib.settings({ downloadsEnabled: next });
        if (!res || res.ok === false) {
          toast((res && res.error) || 'That change could not be saved', { kind: 'error' });
          return;
        }
        zlibState = await loadZlib();
        renderZlib();
      })
    ));
    const reveal = document.createElement('button');
    reveal.type = 'button';
    reveal.className = 'btn btn--quiet btn--sm';
    reveal.textContent = 'Show folder';
    reveal.addEventListener('click', () => { void window.flipbook.zlib.revealLibrary(); });
    const dirRow = row('Library folder', status.libraryDir || '', reveal);
    downloads.appendChild(dirRow);
    downloads.appendChild(row(
      'Formats kept',
      'Only formats the reader can open are shelved. Anything else is downloaded and left out of the library.',
      null
    ));
    frag.appendChild(downloads);

    const about = group('What this does not do');
    about.appendChild(row(
      'No challenge solving',
      'A Z-Library browser check or CAPTCHA is reported, never worked around: finish it in your browser, then try again.',
      null
    ));
    about.appendChild(row(
      'No credential in the app',
      'The account lives in the macOS Keychain. It is never written to the database, a settings file or a log line, and the renderer can only see a masked hint.',
      null
    ));
    frag.appendChild(about);

    body.replaceChildren(frag);
  }

  // ---------------------------- Research Discovery -------------------------

  // Discovery settings live in the library database, so every control writes
  // through `discovery.settings.update` and re-reads the clamped result. The
  // pane never invents a value the engine will not use.

  let discoveryState = null;

  function discoveryPatch(patch) {
    return window.flipbook.discovery.settings.update(patch).then((res) => {
      if (!res || res.ok === false) {
        toast((res && res.error) || 'That change could not be saved', { kind: 'error' });
        return null;
      }
      discoveryState = null;
      if (window.Discovery && window.Discovery.syncBadges) void window.Discovery.syncBadges();
      return res;
    });
  }

  function discoverySwitch(label, help, get, patchFor) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'switch';
    btn.setAttribute('role', 'switch');
    const sync = () => {
      const on = Boolean(get());
      btn.classList.toggle('is-on', on);
      btn.setAttribute('aria-checked', String(on));
    };
    sync();
    btn.addEventListener('click', async () => {
      const result = await discoveryPatch(patchFor(!get()));
      if (result) renderDiscovery();
    });
    return row(label, help, btn);
  }

  function discoveryNumber(label, help, value, min, max, step, patchFor, suffix) {
    const wrap = document.createElement('div');
    wrap.style.display = 'flex';
    wrap.style.alignItems = 'center';
    wrap.style.gap = '6px';
    const input = document.createElement('input');
    input.className = 'input';
    input.type = 'number';
    input.min = String(min);
    input.max = String(max);
    if (step) input.step = String(step);
    input.style.width = '104px';
    input.style.textAlign = 'right';
    input.value = value === null || value === undefined ? '' : String(value);
    const commit = async () => {
      const raw = input.value.trim();
      const result = await discoveryPatch(patchFor(raw === '' ? null : Number(raw)));
      if (result) renderDiscovery();
    };
    input.addEventListener('change', commit);
    wrap.appendChild(input);
    if (suffix) {
      const span = document.createElement('span');
      span.className = 'setrow__help';
      span.textContent = suffix;
      wrap.appendChild(span);
    }
    return row(label, help, wrap);
  }

  function discoveryChoice(label, help, value, options, patchFor) {
    const select = document.createElement('select');
    select.className = 'disc-select';
    for (const option of options) {
      const el = document.createElement('option');
      el.value = option.value;
      el.textContent = option.label;
      if (String(value) === String(option.value)) el.selected = true;
      select.appendChild(el);
    }
    select.addEventListener('change', async () => {
      const result = await discoveryPatch(patchFor(select.value));
      if (result) renderDiscovery();
    });
    return row(label, help, select);
  }

  function discoveryText(label, help, value, patchFor, placeholder) {
    const input = document.createElement('input');
    input.className = 'sheet__input';
    input.type = 'text';
    input.placeholder = placeholder || '';
    input.value = Array.isArray(value) ? value.join(', ') : (value || '');
    input.addEventListener('change', async () => {
      const items = input.value.split(',').map((s) => s.trim()).filter(Boolean);
      const result = await discoveryPatch(patchFor(items));
      if (result) renderDiscovery();
    });
    return row(label, help, input);
  }

  function discoverySourceLine(source, rateLimits = {}) {
    const line = document.createElement('div');
    line.className = 'finder-settings__src';
    line.style.cursor = 'default';
    line.style.flexDirection = 'column';
    line.style.alignItems = 'stretch';
    line.style.gap = 'var(--space-2)';
    line.style.padding = 'var(--space-3) 0';
    line.style.borderBottom = '1px solid var(--color-border-subtle, rgba(255, 255, 255, 0.08))';

    // Top row: Title + switch toggle
    const topRow = document.createElement('div');
    topRow.style.display = 'flex';
    topRow.style.alignItems = 'center';
    topRow.style.justifyContent = 'space-between';
    topRow.style.gap = 'var(--space-2)';

    const titleWrap = document.createElement('div');
    titleWrap.style.display = 'flex';
    titleWrap.style.alignItems = 'center';
    titleWrap.style.gap = 'var(--space-2)';

    const title = document.createElement('span');
    title.style.fontWeight = 'var(--weight-medium)';
    title.textContent = source.label;
    titleWrap.appendChild(title);

    if (source.tier) {
      const tierBadge = document.createElement('span');
      tierBadge.style.fontSize = '11px';
      tierBadge.style.padding = '2px 6px';
      tierBadge.style.borderRadius = '4px';
      tierBadge.style.background = 'var(--color-surface-hover, rgba(255, 255, 255, 0.08))';
      tierBadge.style.color = 'var(--color-text-muted, #888)';
      tierBadge.textContent = source.tier;
      titleWrap.appendChild(tierBadge);
    }
    topRow.appendChild(titleWrap);

    // Switch toggle for enable / disable
    const toggleBtn = document.createElement('button');
    toggleBtn.type = 'button';
    toggleBtn.className = 'switch' + (source.enabled ? ' is-on' : '');
    toggleBtn.setAttribute('role', 'switch');
    toggleBtn.setAttribute('aria-checked', String(Boolean(source.enabled)));
    toggleBtn.title = source.enabled ? 'Click to disable source' : 'Click to enable source';
    toggleBtn.addEventListener('click', async () => {
      const targetState = !source.enabled;
      const res = await window.flipbook.discovery.setSourceEnabled(source.id, targetState);
      if (res && res.ok !== false) {
        toast(`${source.label} ${targetState ? 'enabled' : 'disabled'}`);
        discoveryState = null;
        renderDiscovery();
      } else {
        toast((res && res.error) || 'Could not update source state', { kind: 'error' });
      }
    });
    topRow.appendChild(toggleBtn);
    line.appendChild(topRow);

    // Capabilities row
    const caps = source.capabilities || {};
    const capLabels = [];
    if (caps.search) capLabels.push('Search');
    if (caps.byIdentifier) capLabels.push('Lookup');
    if (caps.citations) capLabels.push('Citations');
    if (caps.references) capLabels.push('References');
    if (caps.openAccess) capLabels.push('Open Access');
    if (caps.downloadUrl) capLabels.push('PDF');
    if (caps.fullText) capLabels.push('Full Text');

    if (capLabels.length > 0) {
      const capsRow = document.createElement('div');
      capsRow.style.display = 'flex';
      capsRow.style.flexWrap = 'wrap';
      capsRow.style.gap = '4px';
      for (const cap of capLabels) {
        const badge = document.createElement('span');
        badge.style.fontSize = '10px';
        badge.style.padding = '1px 5px';
        badge.style.borderRadius = '3px';
        badge.style.border = '1px solid var(--color-border-subtle, rgba(255, 255, 255, 0.1))';
        badge.style.color = 'var(--color-text-dim, #999)';
        badge.textContent = cap;
        capsRow.appendChild(badge);
      }
      line.appendChild(capsRow);
    }

    // Status & Last Sync info
    const statusLine = document.createElement('div');
    statusLine.className = 'setrow__help';
    statusLine.style.fontSize = '12px';
    const statusBits = [];
    if (!source.enabled) {
      statusBits.push(source.needs && source.needs.includes('key') && !source.configured ? 'needs a free API key' : 'switched off');
    } else {
      statusBits.push('in use');
    }
    if (source.lastSuccess) {
      try {
        const d = new Date(source.lastSuccess);
        statusBits.push(`last sync ${d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`);
      } catch (_) {}
    }
    // Rate limit info
    const domainMap = {
      arxiv: 'export.arxiv.org',
      semanticscholar: 'api.semanticscholar.org',
      openalex: 'api.openalex.org',
      crossref: 'api.crossref.org',
      core: 'api.core.ac.uk',
      zenodo: 'api.zenodo.org',
      pmc: 'eutils.ncbi.nlm.nih.gov',
      biorxiv: 'api.biorxiv.org',
      medrxiv: 'api.biorxiv.org',
      openreview: 'api2.openreview.net',
      base: 'api.base-search.net',
      archive: 'archive.org',
      openlibrary: 'openlibrary.org'
    };
    const domain = domainMap[source.id];
    if (domain && rateLimits[domain]) {
      const snap = rateLimits[domain];
      if (snap.isBackedOff) {
        statusBits.push('rate-limited (backing off)');
      } else if (snap.queued > 0) {
        statusBits.push(`rate limit: ${snap.queued} queued`);
      }
    }
    if (source.note) statusBits.push(source.note);
    statusLine.textContent = statusBits.join(' · ');
    line.appendChild(statusLine);

    // Live test result line
    const testFeedback = document.createElement('div');
    testFeedback.style.fontSize = '12px';
    testFeedback.style.display = 'none';
    line.appendChild(testFeedback);

    // Actions row: API key field, Test Connection, Reset
    const actionsRow = document.createElement('div');
    actionsRow.style.display = 'flex';
    actionsRow.style.alignItems = 'center';
    actionsRow.style.flexWrap = 'wrap';
    actionsRow.style.gap = 'var(--space-2)';
    actionsRow.style.marginTop = 'var(--space-1)';

    if (source.needs && source.needs.includes('key')) {
      const input = document.createElement('input');
      input.className = 'input';
      input.type = 'password';
      input.autocomplete = 'off';
      input.spellcheck = false;
      input.placeholder = source.configured ? 'Saved in your Keychain' : 'Paste a key';
      input.style.flex = '0 1 180px';
      input.style.width = '180px';
      const save = document.createElement('button');
      save.type = 'button';
      save.className = 'btn btn--sm';
      save.textContent = 'Save';
      save.addEventListener('click', async () => {
        const key = input.value.trim();
        if (!key) return;
        const res = await window.flipbook.discovery.setSourceKey(source.id, key);
        if (res && res.ok) {
          toast(`${source.label} key saved`);
          discoveryState = null;
          renderDiscovery();
        } else {
          toast((res && res.error) || 'The key could not be saved', { kind: 'error' });
        }
      });
      actionsRow.appendChild(input);
      actionsRow.appendChild(save);
    }

    // Test Connection button
    const testBtn = document.createElement('button');
    testBtn.type = 'button';
    testBtn.className = 'btn btn--sm';
    testBtn.textContent = 'Test connection';
    testBtn.addEventListener('click', async () => {
      testBtn.disabled = true;
      testBtn.textContent = 'Testing…';
      testFeedback.style.display = 'block';
      testFeedback.style.color = 'var(--color-text-dim, #888)';
      testFeedback.textContent = 'Contacting source…';
      try {
        const res = await window.flipbook.discovery.testSourceConnection(source.id);
        if (res && res.ok) {
          testFeedback.style.color = 'var(--color-success, #34c759)';
          testFeedback.textContent = `✓ Connected (${res.latencyMs || 0}ms)`;
        } else {
          testFeedback.style.color = 'var(--color-error, #ff3b30)';
          testFeedback.textContent = `✗ Failed: ${(res && res.error) || 'Connection failed'}`;
        }
      } catch (err) {
        testFeedback.style.color = 'var(--color-error, #ff3b30)';
        testFeedback.textContent = `✗ Error: ${err.message}`;
      } finally {
        testBtn.disabled = false;
        testBtn.textContent = 'Test connection';
      }
    });
    actionsRow.appendChild(testBtn);

    // Reset button
    const resetBtn = document.createElement('button');
    resetBtn.type = 'button';
    resetBtn.className = 'btn btn--sm btn--quiet';
    resetBtn.textContent = 'Reset';
    resetBtn.title = 'Reset this source configuration to default';
    resetBtn.addEventListener('click', async () => {
      const res = await window.flipbook.discovery.resetSource(source.id);
      if (res && res.ok) {
        toast(`${source.label} reset to default`);
        discoveryState = null;
        renderDiscovery();
      } else {
        toast((res && res.error) || 'Reset failed', { kind: 'error' });
      }
    });
    actionsRow.appendChild(resetBtn);

    line.appendChild(actionsRow);
    return line;
  }

  async function renderDiscovery() {
    const frag = document.createDocumentFragment();
    if (!window.flipbook || !window.flipbook.discovery) {
      frag.appendChild(row('Research Discovery is unavailable', 'This build does not expose the discovery service.', null));
      body.replaceChildren(frag);
      return;
    }

    if (!discoveryState) {
      body.replaceChildren(row('Loading…', null, null));
      try {
        const [status, sources, rateLimits] = await Promise.all([
          window.flipbook.discovery.status(),
          window.flipbook.discovery.sources(),
          window.flipbook.discovery.sourceRateLimits ? window.flipbook.discovery.sourceRateLimits().catch(() => ({})) : Promise.resolve({})
        ]);
        if (!status || status.ok === false) throw new Error((status && status.error) || 'unavailable');
        // `sources()` answers with a bare array of capability records; `status()`
        // carries the same list. Either is usable, and neither is required.
        const list = Array.isArray(sources)
          ? sources
          : (sources && sources.ok !== false ? (sources.sources || sources.items || []) : []);
        discoveryState = {
          settings: status.settings,
          sources: list.length ? list : (status.sources || []),
          rateLimits: rateLimits || {}
        };
      } catch (err) {
        body.replaceChildren(row('The discovery settings could not be read', err && err.message, null));
        return;
      }
    }

    const settings = discoveryState.settings;

    // ---- how it behaves ----
    const behaviour = group('When discovery runs');
    behaviour.appendChild(discoveryChoice(
      'Look for related work',
      'On open runs in the background after a document is opened; reading is never blocked on it. Manual only runs when you press Refresh.',
      settings.discoveryFrequency,
      [
        { value: 'on-open', label: 'When I open a document' },
        { value: 'daily', label: 'Once a day' },
        { value: 'weekly', label: 'Once a week' },
        { value: 'manual', label: 'Only when I ask' }
      ],
      (value) => ({ discoveryFrequency: value })
    ));
    behaviour.appendChild(discoveryNumber(
      'Papers per surface',
      'How many candidates one run keeps after ranking. More is slower to read, not more accurate.',
      settings.resultLimit, 5, 200, 5, (value) => ({ resultLimit: value }), 'papers'
    ));
    behaviour.appendChild(discoveryNumber(
      'Relevance floor',
      'Lowest estimated relevance kept, 0 to 1. Raising it makes a shorter, stricter list.',
      settings.minRelevance, 0, 1, 0.01, (value) => ({ minRelevance: value })
    ));
    behaviour.appendChild(discoveryNumber(
      'Cache lifetime',
      'How long a finished set of results is reused before it is refreshed in the background.',
      settings.cacheExpiryHours, 1, 720, 1, (value) => ({ cacheExpiryHours: value }), 'hours'
    ));
    behaviour.appendChild(discoverySwitch(
      'Personalized recommendations',
      'Tune recommendations using your reading history and saved documents. When switched off, recommendations are computed only from topic and citation relationships.',
      () => settings.personalized !== false,
      (on) => ({ personalized: on })
    ));
    frag.appendChild(behaviour);

    // ---- filters ----
    const filters = group('What counts as relevant');
    filters.appendChild(discoveryText(
      'Preferred research topics',
      'Topics given priority in candidate retrieval and ranking. Separate multiple with commas.',
      settings.preferredTopics || [],
      (topics) => ({ preferredTopics: topics }),
      'Robotics, AI, Rocket Propulsion...'
    ));
    filters.appendChild(discoveryText(
      'Excluded topics',
      'Topics to down-rank or omit from discovery results. Separate multiple with commas.',
      settings.excludedTopics || [],
      (topics) => ({ excludedTopics: topics }),
      'Crypto, Web3...'
    ));
    filters.appendChild(discoveryNumber('From year', 'Inclusive. Empty means no lower bound.', settings.yearFrom, 1800, 2200, 1, (value) => ({ yearFrom: value })));
    filters.appendChild(discoveryNumber('To year', 'Inclusive. Empty means no upper bound.', settings.yearTo, 1800, 2200, 1, (value) => ({ yearTo: value })));
    filters.appendChild(discoveryChoice(
      'Open access',
      '“Prefer” ranks open work higher but still shows paywalled papers. “Only” hides anything without a legal free copy.',
      settings.openAccessPreference,
      [
        { value: 'prefer', label: 'Prefer open access' },
        { value: 'only', label: 'Open access only' },
        { value: 'ignore', label: 'No preference' }
      ],
      (value) => ({ openAccessPreference: value })
    ));
    filters.appendChild(discoverySwitch(
      'Follow citations',
      'Asks OpenCitations and Crossref which papers cite this one and which it cites. A citation is a fact, so it is shown separately from a similarity.',
      () => settings.includeCitations !== false,
      (on) => ({ includeCitations: on })
    ));
    filters.appendChild(discoverySwitch(
      'Second pass for gaps in coverage',
      'A slower second round over the sources that are usually thin. It finds more, and takes longer.',
      () => !!(settings.sources && settings.sources.extraPass),
      (on) => ({ sources: { extraPass: on } })
    ));
    frag.appendChild(filters);

    // ---- notifications ----
    const notes = group('Notifications');
    notes.appendChild(discoverySwitch(
      'Tell me about new work',
      'Off by default. Nothing is announced until you switch this on.',
      () => settings.notifications && settings.notifications.enabled === true,
      (on) => ({ notifications: { enabled: on } })
    ));
    notes.appendChild(discoverySwitch(
      'Newer work on what I read',
      'When a run turns up a paper published after the one you have open, mention it in Recent Discoveries.',
      () => !!(settings.notifications && settings.notifications.newerWork),
      (on) => ({ notifications: { newerWork: on } })
    ));
    notes.appendChild(discoverySwitch(
      'Possible gaps in coverage',
      'Very cautious: a gap is only reported when the collected papers themselves state the limitation.',
      () => !!(settings.notifications && settings.notifications.gaps),
      (on) => ({ notifications: { gaps: on } })
    ));
    notes.appendChild(row(
      'Nothing leaves the app',
      'Discovery notifications appear inside Flipbook only. There are no desktop banners, emails or system notifications, and no research activity is sent anywhere.',
      null
    ));
    frag.appendChild(notes);

    // ---- analyst ----
    const analyst = group('Research analyst');
    analyst.appendChild(discoverySwitch(
      'Allow the analyst to read discovered papers',
      'Uses the AI provider you configured under Flipbook AI. Answers separate what the papers say from what the model is guessing, and name the papers each claim came from.',
      () => !!(settings.analyst && settings.analyst.enabled),
      (on) => ({ analyst: { enabled: on } })
    ));
    frag.appendChild(analyst);

    // ---- sources ----
    const sourceGroup = group('Sources');
    sourceGroup.appendChild(row(
      'Which sources are asked',
      'Every source below is open or free to query. A key is stored in your Keychain and never written to the database. A source that is switched off is never contacted, and a source that fails is reported on the results rather than hidden.',
      null
    ));
    const listWrap = document.createElement('div');
    for (const source of discoveryState.sources) {
      listWrap.appendChild(discoverySourceLine(source, discoveryState.rateLimits));
    }
    if (!discoveryState.sources.length) {
      listWrap.appendChild(row('No sources reported', 'The registry did not report any sources.', null));
    }
    sourceGroup.appendChild(listWrap);
    frag.appendChild(sourceGroup);

    // ---- meaning ----
    const meaning = group('What the numbers mean');
    meaning.appendChild(row(
      'Relevance is an estimate',
      "Flipbook's estimated relevance scores, not scientific measurements. Each score is a weighted combination of signals that are shown under the card, and a paper's score can change when you change the sort.",
      null
    ));
    meaning.appendChild(row(
      'A citation is not a similarity',
      '“Cites this paper” means an index reported the link. Papers marked as similar are Flipbook’s inference from shared text, and the words they share are what the reason line names.',
      null
    ));
    frag.appendChild(meaning);

    // ---- maintenance ----
    const maintenance = group('Maintenance');
    const recompute = aiButton('Rebuild topic profile', async () => {
      const res = await window.flipbook.discovery.profile.recompute();
      if (res && res.ok !== false) toast('Topic profile rebuilt');
      else toast((res && res.error) || 'The profile could not be rebuilt', { kind: 'error' });
    }, { kind: 'btn--quiet' });
    maintenance.appendChild(row('Topic profile', 'Built from your library and reading queue. Rebuilding is local and takes a second.', recompute));

    const clearNotes = aiButton('Clear notifications', async () => {
      const res = await window.flipbook.discovery.notifications.clear();
      if (res && res.ok !== false) toast('Notifications cleared');
      if (window.Discovery && window.Discovery.syncBadges) void window.Discovery.syncBadges();
    }, { kind: 'btn--quiet' });
    maintenance.appendChild(row('In-app notifications', 'Removes every announcement from Recent Discoveries.', clearNotes));

    const clearActivity = aiButton('Clear research activity', async () => {
      if (window.flipbook && window.flipbook.discovery && window.flipbook.discovery.activity && window.flipbook.discovery.activity.clear) {
        const res = await window.flipbook.discovery.activity.clear();
        if (res && res.ok !== false) toast('Research activity cleared');
        else toast((res && res.error) || 'Could not clear activity', { kind: 'error' });
      }
    }, { kind: 'btn--quiet' });
    maintenance.appendChild(row('Research activity', 'Clears logged reading events and queries recorded for recommendations.', clearActivity));
    frag.appendChild(maintenance);

    body.replaceChildren(frag);
  }

  function setTab(tab) {
    activeTab = tab;
    document.querySelectorAll('.sheet__tab').forEach((t) => {
      const active = t.dataset.stab === tab;
      t.classList.toggle('is-active', active);
      // The tab row scrolls when it cannot fit; the selected tab must be the one
      // that is reachable without hunting for it.
      if (active) t.scrollIntoView({ inline: 'nearest', block: 'nearest' });
    });
    if (tab === 'general') renderGeneral();
    else if (tab === 'reading') renderReading();
    else if (tab === 'library') renderLibrary();
    else if (tab === 'shortcuts') renderShortcuts();
    else if (tab === 'storage') renderStorage();
    else if (tab === 'backup') renderBackup();
    else if (tab === 'finder') { finderState = null; renderFinder(); }
    else if (tab === 'ai') { renderAi(); }
    else if (tab === 'discovery') { discoveryState = null; renderDiscovery(); }
    else if (tab === 'zlib') { zlibState = null; renderZlib(); }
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

  // The Discovery and Z-Library panels are the only places the source switches,
  // mirrors and keys are implemented. Rather than reimplement them, the new
  // settings window borrows the live panel: `attach` moves this sheet's body into
  // another host and renders the requested tab there, and the returned function
  // puts it back. One instance of the controls, two places to reach them.
  const bodyHome = { parent: body.parentElement, next: body.nextSibling };

  function detachBody() {
    if (body.parentElement !== bodyHome.parent) bodyHome.parent.insertBefore(body, bodyHome.next);
  }

  function attach(tab, host) {
    if (!host) return () => {};
    detachBody();
    host.replaceChildren(body);
    setTab(tab);
    return detachBody;
  }

  window.Settings = { open, close, PREF_KEYS, pref, attach, detach: detachBody };
})();
