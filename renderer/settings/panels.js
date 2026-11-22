/* ============================================================================
   Settings: the panels that are more than a list of rows.

   Five of the twenty-one categories need something a switch cannot express:
   profiles (a set of diffs), history (a log with undo), backup (files and a dry
   run), diagnostics (measurements) and About (version and changelog). All five
   are here rather than in the shell because they own a shape, not a layout.

   The previews live here too. Each one draws with the *live* tokens, so switching
   the theme or the accent in the panel beside it updates the preview without any
   of them knowing what a theme is.
   ========================================================================== */

(() => {
  const { h, formatNumber } = window.SettingsControls;
  let timers = [];
  let pullHandles = [];
  let shortcutState = { query: '', capture: null };
  let historyState = { query: '' };
  let profileState = { editing: null, creating: false };

  function clearWork() {
    for (const timer of timers) clearInterval(timer);
    timers = [];
    for (const handle of pullHandles) {
      try { handle(); } catch (_) { /* already gone */ }
    }
    pullHandles = [];
  }

  const glyph = (name) => ((window.Icons && window.Icons.icon) ? window.Icons.icon(name) : '');
  const get = (id, fallback) => {
    const core = window.SettingsCore;
    if (!core) return fallback;
    const value = core.get(id);
    return value === undefined ? fallback : value;
  };
  const bytesLabel = (n) => {
    if (!Number.isFinite(n)) return '—';
    if (n < 1024) return `${n} B`;
    const units = ['KB', 'MB', 'GB', 'TB'];
    let value = n / 1024;
    let index = 0;
    while (value >= 1024 && index < units.length - 1) { value /= 1024; index += 1; }
    return `${value.toFixed(value >= 100 ? 0 : 1)} ${units[index]}`;
  };
  const durationLabel = (seconds) => {
    const total = Math.max(0, Math.round(Number(seconds) || 0));
    if (total < 60) return `${total}s`;
    const minutes = Math.floor(total / 60);
    if (minutes < 60) return `${minutes}m ${total % 60}s`;
    return `${Math.floor(minutes / 60)}h ${minutes % 60}m`;
  };

  // ------------------------------------------------------------------- modal

  function modal({ title, body, content, confirm, cancel, danger }) {
    return new Promise((resolve) => {
      const host = document.getElementById('settingsWindow') || document.body;
      const scrim = h('div', { class: 'sw-modal', role: 'dialog', 'aria-modal': 'true', 'aria-label': title });
      const panel = h('div', { class: 'sw-modal__panel' });
      const head = h('div', { class: 'sw-modal__head' }, [h('h2', { class: 'sw-modal__title', text: title })]);
      const bodyEl = h('div', { class: 'sw-modal__body' });
      if (body) bodyEl.append(h('p', { class: 'sw-modal__text', text: body }));
      if (content) bodyEl.append(content);
      const actions = h('div', { class: 'sw-modal__actions' });
      const cancelBtn = h('button', { class: 'sw-btn', type: 'button', text: cancel || 'Cancel' });
      const confirmBtn = h('button', { class: `sw-btn ${danger ? 'sw-btn--danger' : 'sw-btn--primary'}`, type: 'button', text: confirm || 'OK' });
      const finish = (value) => {
        scrim.remove();
        document.removeEventListener('keydown', onKey, true);
        resolve(value);
      };
      const onKey = (event) => {
        if (event.key === 'Escape') { event.preventDefault(); finish(false); }
        else if (event.key === 'Enter' && document.activeElement !== cancelBtn) { event.preventDefault(); finish(true); }
      };
      cancelBtn.addEventListener('click', () => finish(false));
      confirmBtn.addEventListener('click', () => finish(true));
      scrim.addEventListener('mousedown', (event) => { if (event.target === scrim) finish(false); });
      actions.append(cancelBtn, confirmBtn);
      panel.append(head, bodyEl, actions);
      scrim.append(panel);
      host.append(scrim);
      document.addEventListener('keydown', onKey, true);
      requestAnimationFrame(() => confirmBtn.focus());
    });
  }

  // ----------------------------------------------------------------- previews

  function preview(kind, host) {
    if (kind === 'theme') return themePreview(host);
    if (kind === 'page') return pagePreview(host);
    if (kind === 'flip') return flipPreview(host);
    if (kind === 'ink') return inkPreview(host);
    return null;
  }

  function themePreview(host) {
    const mock = h('div', { class: 'sw-mock' }, [
      h('div', { class: 'sw-mock__bar' }, [
        h('span', { class: 'sw-mock__dot' }), h('span', { class: 'sw-mock__dot' }), h('span', { class: 'sw-mock__dot' })
      ]),
      h('div', { class: 'sw-mock__body' }, [
        h('div', { class: 'sw-mock__side' }, [
          h('div', { class: 'sw-mock__line is-active', style: 'width:70%' }),
          h('div', { class: 'sw-mock__line', style: 'width:84%' }),
          h('div', { class: 'sw-mock__line', style: 'width:58%' }),
          h('div', { class: 'sw-mock__line', style: 'width:76%' })
        ]),
        h('div', { class: 'sw-mock__page' }, [
          h('div', { class: 'sw-mock__paper' }, [
            h('div', { class: 'sw-mock__ink' }), h('div', { class: 'sw-mock__ink' }),
            h('div', { class: 'sw-mock__ink short' }), h('div', { class: 'sw-mock__ink' }),
            h('div', { class: 'sw-mock__ink short' })
          ])
        ])
      ])
    ]);

    const specimen = h('div', { class: 'sw-type' }, [
      h('div', { class: 'sw-type__line', style: 'font-family:var(--font-reader);font-size:15px', text: 'The page turns from the first soft leaf, not from a hard cover.' }),
      h('div', { class: 'sw-type__line', style: 'font-size:12px;margin-top:8px', text: 'Interface text at the current size.' }),
      h('div', { class: 'sw-type__meta', text: 'Live tokens: theme, accent, density, radius and scale in this window.' })
    ]);

    host.append(
      h('div', { class: 'sw-preview__note', text: 'A miniature of the app drawn with the tokens in force right now.' }),
      mock,
      h('div', { class: 'sw-preview__note', text: 'Type, at the size you have chosen:' }),
      specimen
    );
    return { destroy() {} };
  }

  function pagePreview(host) {
    const paperKey = get('reader.paper.default', 'light');
    // The three papers the reader actually draws, so the preview cannot offer a
    // tone that no page will ever use.
    const papers = {
      light: { bg: 'var(--paper-light-bg)', fg: 'var(--paper-light-fg)' },
      sepia: { bg: 'var(--paper-sepia-bg)', fg: 'var(--paper-sepia-fg)' },
      dark: { bg: 'var(--paper-dark-bg)', fg: 'var(--paper-dark-fg)' }
    };
    const paper = papers[paperKey] || papers.light;
    const page = h('div', {
      style: `background:${paper.bg};color:${paper.fg};border-radius:4px;padding:16px;box-shadow:var(--shadow-cover);display:flex;flex-direction:column;gap:7px;min-height:190px`
    }, [
      h('div', { style: 'height:6px;border-radius:3px;background:currentColor;opacity:0.75;width:70%' }),
      h('div', { style: 'height:4px;border-radius:2px;background:currentColor;opacity:0.4' }),
      h('div', { style: 'height:4px;border-radius:2px;background:currentColor;opacity:0.4' }),
      h('div', { style: 'height:4px;border-radius:2px;background:currentColor;opacity:0.4;width:80%' }),
      h('div', { style: `height:14px;border-radius:3px;background:${get('reader.highlight.colour', '#ffd76e')};opacity:0.55;margin-top:6px` }),
      h('div', { style: 'height:4px;border-radius:2px;background:currentColor;opacity:0.4' }),
      h('div', { style: 'height:4px;border-radius:2px;background:currentColor;opacity:0.4;width:64%' })
    ]);
    host.append(
      h('div', { class: 'sw-preview__note', text: 'How a page is drawn with the current paper, highlight colour and shadow.' }),
      page
    );
    return {
      destroy() {},
      setPaper(next) {
        const chosen = papers[next] || papers.light;
        page.style.background = chosen.bg;
        page.style.color = chosen.fg;
      }
    };
  }

  function flipPreview(host) {
    const speed = get('reader.pageTurn.speed', 'normal');
    const times = { slow: 900, normal: 500, quick: 360, instant: 160 };
    const ms = times[speed] || 500;
    const box = h('div', { class: 'sw-flip' });
    const book = h('div', { class: 'sw-flip__book' });
    const back = h('div', { class: 'sw-flip__back' });
    const leaf = h('div', { class: 'sw-flip__leaf' });
    leaf.style.setProperty('--sw-flip-duration', `${Math.max(0.16, ms / 1000)}s`);
    leaf.append(h('div', { class: 'sw-flip__lines' }, [
      h('i'), h('i'), h('i', { style: 'width:60%' })
    ]));
    book.append(back, leaf);
    const caption = h('div', { class: 'sw-flip__caption', text: `${speed} · ${ms} ms per turn` });
    box.append(book, caption);
    host.append(
      h('div', { class: 'sw-preview__note', text: 'The speed you choose, applied to a sample leaf. The real engine is untouched: it reads this value when it is rebuilt.' }),
      box
    );
    return {
      destroy() {},
      setSpeed(next) {
        const value = times[next] || 500;
        leaf.style.setProperty('--sw-flip-duration', `${Math.max(0.16, value / 1000)}s`);
        caption.textContent = `${next} · ${value} ms per turn`;
      }
    };
  }

  function inkPreview(host) {
    const tones = {
      white: { paper: '#fdfcfa', ink: '#1c1a18' },
      cream: { paper: '#f6f0e2', ink: '#2f2a22' },
      sepia: { paper: 'var(--paper-sepia-bg)', ink: 'var(--paper-sepia-fg)' },
      charcoal: { paper: 'var(--paper-dark-bg)', ink: 'var(--paper-dark-fg)' }
    };
    const tone = tones[get('journal.paper.tone', 'cream')] || tones.cream;
    const pad = h('div', { class: 'sw-inkpad' });
    pad.style.setProperty('--sw-paper', tone.paper);
    pad.style.setProperty('--sw-ink', get('handwriting.ink.colour', '#1c1a18'));
    const stroke = h('div', { class: 'sw-inkpad__stroke' });
    const svgNS = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(svgNS, 'svg');
    svg.setAttribute('viewBox', '0 0 220 42');
    svg.setAttribute('width', '100%');
    svg.setAttribute('preserveAspectRatio', 'none');
    const path = document.createElementNS(svgNS, 'path');
    path.setAttribute('d', 'M4 30 C 20 6, 34 38, 50 22 S 78 4, 96 26 S 126 40, 146 18 S 186 4, 214 26');
    path.setAttribute('stroke-width', String(get('handwriting.ink.width', 2.5)));
    svg.append(path);
    stroke.append(svg);
    pad.append(h('div', { class: 'sw-inkpad__rules' }), stroke);
    host.append(
      h('div', { class: 'sw-preview__note', text: 'Journal paper, ruling and ink at the settings in force.' }),
      pad
    );
    return {
      destroy() {},
      setTone(next) {
        const chosen = tones[next] || tones.cream;
        pad.style.setProperty('--sw-paper', chosen.paper);
        pad.style.setProperty('--sw-ink', chosen.ink);
      },
      setWidth(next) { path.setAttribute('stroke-width', String(next)); }
    };
  }

  let activePreview = null;

  function previewValue(descriptor) {
    if (!activePreview || !activePreview.api) return;
    const api = activePreview.api;
    if (descriptor.id === 'reader.paper.default' && api.setPaper) api.setPaper(get('reader.paper.default'));
    if (descriptor.id === 'reader.pageTurn.speed' && api.setSpeed) api.setSpeed(get('reader.pageTurn.speed'));
    if (descriptor.id === 'journal.paper.tone' && api.setTone) api.setTone(get('journal.paper.tone'));
    if (descriptor.id === 'handwriting.ink.width' && api.setWidth) api.setWidth(get('handwriting.ink.width'));
  }

  // ------------------------------------------------------------- diagnostics

  function categoryExtra(categoryId, host, ctx) {
    clearWork();
    activePreview = null;
    if (categoryId === 'discovery') return discoveryPanel(host, ctx);
    if (categoryId === 'diagnostics') return diagnosticsPanel(host, ctx);
    if (categoryId === 'shortcuts') return shortcutsPanel(host, ctx);
    if (categoryId === 'about') return aboutPanel(host, ctx);
    if (categoryId === 'backup') return backupPanel(host, ctx);
    if (categoryId === 'cloud') return cloudPanel(host, ctx);
    if (categoryId === 'account') return accountPanel(host, ctx);
    return null;
  }

  function meter({ label, value, max, text, note, level }) {
    const percent = max > 0 ? Math.min(100, Math.max(0, (value / max) * 100)) : 0;
    const fill = h('div', { class: 'sw-meter__fill' });
    fill.style.width = `${percent}%`;
    if (level) fill.dataset.level = level;
    return h('div', { class: 'sw-meter' }, [
      h('div', { class: 'sw-meter__head' }, [
        h('b', { text: label }),
        h('span', { text: text })
      ]),
      h('div', { class: 'sw-meter__track', role: 'progressbar', 'aria-valuenow': String(Math.round(percent)), 'aria-valuemin': '0', 'aria-valuemax': '100', 'aria-label': label }, [fill]),
      note ? h('div', { class: 'sw-meter__note', text: note }) : null
    ]);
  }

  function diagnosticsPanel(host, ctx) {
    const section = h('section', { class: 'sw-group' });
    section.append(h('div', { class: 'sw-group__title', text: 'Live measurements' }));
    const card = h('div', { class: 'sw-card', style: 'padding:var(--space-4)' });
    const meters = h('div', { class: 'sw-meters' });
    const status = h('div', { class: 'sw-preview__note', text: 'Measuring…' });
    const actions = h('div', { style: 'display:flex;gap:var(--space-2);margin-top:var(--space-3);flex-wrap:wrap' });
    const refreshBtn = h('button', { class: 'sw-btn', type: 'button', text: 'Refresh now' });
    const deepBtn = h('button', { class: 'sw-btn', type: 'button', text: 'Measure cache size' });
    const exportBtn = h('button', { class: 'sw-btn sw-btn--primary', type: 'button', text: 'Export report' });
    actions.append(refreshBtn, deepBtn, exportBtn);
    card.append(meters, status, actions);
    section.append(card);

    const subsystemsCard = h('div', { class: 'sw-card' });
    section.append(h('div', { class: 'sw-group__title', text: 'Subsystems', style: 'margin-top:var(--space-4)' }), subsystemsCard);

    const logCard = h('div', { class: 'sw-card' });
    section.append(h('div', { class: 'sw-group__title', text: 'Recent errors', style: 'margin-top:var(--space-4)' }), logCard);
    host.append(section);

    let lastSample = null;

    async function refresh({ deepScan = false } = {}) {
      const api = window.flipbook && window.flipbook.diagnostics;
      if (!api) {
        status.textContent = 'Diagnostics are unavailable in this window.';
        return;
      }
      refreshBtn.disabled = true;
      status.textContent = deepScan ? 'Measuring, including the cache walk…' : 'Measuring…';
      const response = await api.sample({
        deepScan,
        cpuWindowMs: Number(get('diagnostics.sampling.cpuWindowSec', 5)) * 200
      });
      refreshBtn.disabled = false;
      if (!response || response.ok === false) {
        status.textContent = (response && response.message) || 'The sample failed.';
        return;
      }
      lastSample = response.sample;
      renderSample(response.sample);
    }

    function renderSample(sample) {
      meters.innerHTML = '';
      const mem = sample.process.memory;
      const limit = sample.process.heapLimit || sample.system.totalMemory;
      meters.append(meter({
        label: 'Memory',
        value: mem.rss,
        max: limit || mem.rss,
        text: bytesLabel(mem.rss),
        note: `Heap ${bytesLabel(mem.heapUsed)} of ${bytesLabel(mem.heapTotal)} · external ${bytesLabel(mem.external)}`
      }));
      if (sample.cpu) {
        meters.append(meter({
          label: 'CPU',
          value: sample.cpu.percent,
          max: 100,
          text: `${sample.cpu.percent.toFixed(1)}%`,
          level: sample.cpu.percent > 80 ? 'danger' : sample.cpu.percent > 55 ? 'warn' : null,
          note: `Mean over ${sample.cpu.windowMs} ms on ${sample.cpu.cores} cores · load ${sample.cpu.loadAverage.join(', ')}`
        }));
      } else {
        meters.append(h('div', { class: 'sw-meter__note', text: 'CPU could not be sampled in this window.' }));
      }
      const storage = sample.storage;
      if (storage && storage.available && storage.diskBytes) {
        meters.append(meter({
          label: 'Disk',
          value: storage.diskBytes - storage.freeBytes,
          max: storage.diskBytes,
          text: `${bytesLabel(storage.freeBytes)} free`,
          note: `${bytesLabel(storage.totalBytes)} of Flipbook data${storage.deepScan ? ' (cache walked)' : ' (cache from the last walk)'}`
        }));
      }
      const rows = [];
      for (const entry of (storage && storage.sections) || []) {
        rows.push(h('div', { class: 'sw-list__item' }, [
          h('div', { class: 'sw-list__text' }, [
            h('div', { class: 'sw-list__title', text: entry.label }),
            h('div', { class: 'sw-list__meta', text: entry.path })
          ]),
          h('div', { class: 'sw-list__value', text: `${bytesLabel(entry.bytes)}${entry.files > 1 ? ` · ${entry.files} files` : ''}` })
        ]));
      }
      const storageCard = h('div', { class: 'sw-card', style: 'margin-top:var(--space-3)' }, rows);
      meters.append(storageCard);

      subsystemsCard.innerHTML = '';
      const sections = (sample.subsystems && sample.subsystems.sections) || [];
      if (!sections.length) {
        subsystemsCard.append(h('div', { class: 'sw-empty' }, [
          h('div', { class: 'sw-empty__title', text: 'No subsystem reported a state' }),
          h('div', { text: 'This build registers no health probe for its background services.' })
        ]));
      }
      for (const entry of sections) {
        if (entry.available === false) {
          subsystemsCard.append(h('div', { class: 'sw-list__item' }, [
            h('div', { class: 'sw-list__text' }, [
              h('div', { class: 'sw-list__title', text: entry.label }),
              h('div', { class: 'sw-list__meta', text: entry.reason || 'Not available in this build.' })
            ]),
            h('span', { class: 'sw-badge sw-badge--warn', text: 'No probe' })
          ]));
          continue;
        }
        const detail = Object.entries(entry)
          .filter(([key]) => !['key', 'label', 'available', 'reason'].includes(key))
          .map(([key, value]) => `${key}: ${typeof value === 'object' ? JSON.stringify(value) : value}`)
          .join(' · ');
        subsystemsCard.append(h('div', { class: 'sw-list__item' }, [
          h('div', { class: 'sw-list__text' }, [
            h('div', { class: 'sw-list__title', text: entry.label }),
            h('div', { class: 'sw-list__meta', text: detail || 'Reporting no detail.' })
          ]),
          h('span', { class: 'sw-badge sw-badge--ok', text: 'Measured' })
        ]));
      }

      const log = sample.log || {};
      logCard.innerHTML = '';
      if (!log.available) {
        logCard.append(h('div', { class: 'sw-empty' }, [
          h('div', { class: 'sw-empty__title', text: 'No log file' }),
          h('div', { text: log.reason || 'This build does not write one.' })
        ]));
      } else if (!log.errors || !log.errors.length) {
        logCard.append(h('div', { class: 'sw-list__item' }, [
          h('div', { class: 'sw-list__text' }, [
            h('div', { class: 'sw-list__title', text: 'No errors in the log tail' }),
            h('div', { class: 'sw-list__meta', text: `${log.lines} lines read · ${bytesLabel(log.bytes)}` })
          ]),
          h('span', { class: 'sw-badge sw-badge--ok', text: 'Clean' })
        ]));
      } else {
        for (const line of log.errors.slice(-6)) {
          logCard.append(h('div', { class: 'sw-list__item' }, [
            h('div', { class: 'sw-list__text' }, [h('div', { class: 'sw-list__meta', text: line.slice(0, 220) })])
          ]));
        }
      }

      const at = new Date(sample.measuredAt);
      status.textContent = `Sampled at ${at.toLocaleTimeString()} · took ${sample.durationMs} ms · process up ${durationLabel(sample.process.uptimeSec)}`;
    }

    refreshBtn.addEventListener('click', () => void refresh());
    deepBtn.addEventListener('click', () => void refresh({ deepScan: true }));
    exportBtn.addEventListener('click', async () => {
      const api = window.flipbook && window.flipbook.diagnostics;
      if (!api) return;
      if (!lastSample) await refresh();
      const result = await api.export({ sample: lastSample, redacted: get('privacy.redact.reports', true) });
      if (result && result.ok) {
        if (window.FB && window.FB.toast) window.FB.toast(`Report saved to ${result.path}`);
      } else if (result && !result.cancelled) {
        if (window.FB && window.FB.toast) window.FB.toast(result.message || 'The report could not be written.', { kind: 'error' });
      }
    });

    // The "measure cache size" preference decides whether the first sample walks
    // the cache directory or reuses the last walk.
    void refresh({ deepScan: get('diagnostics.storage.deepScan', false) === true });
    // Sampling stops when the panel is replaced: the timer is cleared by
    // clearWork() on the next category render, and the interval is the one the
    // person chose.
    const seconds = Math.max(1, Number(get('diagnostics.sampling.intervalSec', 5)) || 5);
    timers.push(setInterval(() => {
      if (!document.body.contains(section)) { clearWork(); return; }
      if (document.hidden) return;
      void refresh();
    }, seconds * 1000));
  }

  // --------------------------------------------------------------- shortcuts

  function shortcutsPanel(host, ctx) {
    const consumers = window.SettingsConsumers;
    if (!consumers) return;
    const section = h('section', { class: 'sw-group' });
    const head = h('div', { style: 'display:flex;gap:var(--space-2);align-items:center;margin-bottom:var(--space-2)' });
    const search = h('input', { class: 'sw-text', type: 'search', placeholder: 'Filter shortcuts', 'aria-label': 'Filter shortcuts' });
    search.value = shortcutState.query;
    const resetBtn = h('button', { class: 'sw-btn', type: 'button', text: 'Reset all' });
    const exportBtn = h('button', { class: 'sw-btn', type: 'button', text: 'Export' });
    head.append(h('span', { text: 'Reference' }), h('span', { style: 'flex:1' }), search, resetBtn, exportBtn);
    const card = h('div', { class: 'sw-card' });
    section.append(h('div', { class: 'sw-group__title', text: 'Keyboard shortcuts' }), head, card);
    host.append(section);

    function paint() {
      card.innerHTML = '';
      const rows = consumers.shortcuts().filter((row) => {
        if (!shortcutState.query) return true;
        const needle = shortcutState.query.toLowerCase();
        return row.label.toLowerCase().includes(needle) || row.keys.toLowerCase().includes(needle) || row.group.toLowerCase().includes(needle);
      });
      if (!rows.length) {
        card.append(h('div', { class: 'sw-empty' }, [h('div', { class: 'sw-empty__title', text: 'No shortcut matches' })]));
        return;
      }
      let group = null;
      for (const row of rows) {
        if (row.group !== group) {
          group = row.group;
          card.append(h('div', { class: 'sw-group__title', style: 'padding:8px 12px 4px;margin:0', text: group }));
        }
        const keys = h('span', { class: 'sw-shortcut', dataset: { conflict: String(row.conflicts.length > 0) } }, [
          ...row.keys.split('+').map((part) => h('kbd', { class: 'sw-kbd', text: part.replace('CmdOrCtrl', '⌘').replace('Cmd', '⌘').replace('Ctrl', '⌃') }))
        ]);
        const change = h('button', { class: 'sw-btn sw-btn--quiet', type: 'button', text: 'Change' });
        change.addEventListener('click', () => {
          change.textContent = 'Press keys…';
          const capture = (event) => {
            event.preventDefault();
            event.stopPropagation();
            if (event.key === 'Escape') {
              document.removeEventListener('keydown', capture, true);
              change.textContent = 'Change';
              return;
            }
            const parts = [];
            if (event.metaKey || event.ctrlKey) parts.push('CmdOrCtrl');
            if (event.altKey) parts.push('Alt');
            if (event.shiftKey) parts.push('Shift');
            const key = event.key.length === 1 ? event.key.toUpperCase() : event.key;
            if (!['Meta', 'Control', 'Alt', 'Shift'].includes(event.key)) parts.push(key);
            const combo = parts.join('+');
            document.removeEventListener('keydown', capture, true);
            change.textContent = 'Change';
            const result = consumers.rebind(row.id, combo);
            Promise.resolve(result).then((outcome) => {
              if (!outcome || outcome.ok === false) {
                if (window.FB && window.FB.toast) window.FB.toast((outcome && outcome.message) || 'That binding was refused.', { kind: 'error' });
                return;
              }
              paint();
            });
          };
          document.addEventListener('keydown', capture, true);
        });
        card.append(h('div', { class: 'sw-list__item' }, [
          h('div', { class: 'sw-list__text' }, [
            h('div', { class: 'sw-list__title', text: row.label }),
            row.conflicts.length
              ? h('div', { class: 'sw-list__meta', text: `Also bound to another command (${row.conflicts.length}). A binding is refused rather than silently overwritten.` })
              : null
          ]),
          keys,
          change
        ]));
      }
    }

    search.addEventListener('input', () => { shortcutState.query = search.value; paint(); });
    resetBtn.addEventListener('click', async () => {
      const confirmed = await modal({
        title: 'Reset every shortcut?',
        body: 'Each command goes back to the key combination it shipped with.',
        confirm: 'Reset shortcuts'
      });
      if (!confirmed) return;
      await consumers.resetShortcuts();
      paint();
      ctx.setSave('saved');
    });
    exportBtn.addEventListener('click', () => {
      const document_ = {
        format: 'flipbook-shortcuts',
        schemaVersion: 1,
        exportedAt: new Date().toISOString(),
        shortcuts: consumers.shortcuts().map((row) => ({ id: row.id, label: row.label, keys: row.keys }))
      };
      download(`flipbook-shortcuts-${new Date().toISOString().slice(0, 10)}.json`, JSON.stringify(document_, null, 2));
    });

    paint();
  }

  function download(name, text, type = 'application/json') {
    const blob = new Blob([text], { type });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = name;
    document.body.append(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 4000);
  }

  // ----------------------------------------------------------------- about

  function aboutPanel(host, ctx) {
    const section = h('section', { class: 'sw-group' });
    const card = h('div', { class: 'sw-card', style: 'padding:var(--space-4)' });
    const about = h('div', { class: 'sw-about' }, [
      h('div', { class: 'sw-about__mark', text: 'F' }),
      h('div', {}, [
        h('div', { class: 'sw-about__name', text: 'Flipbook' }),
        h('div', { class: 'sw-about__ver', text: 'Version and build…' }),
        h('div', { class: 'sw-about__meta', text: '' })
      ])
    ]);
    card.append(about);
    section.append(card);
    host.append(section);

    const links = h('div', { class: 'sw-card', style: 'padding:var(--space-3);display:flex;gap:var(--space-2);flex-wrap:wrap' });
    const repo = h('button', { class: 'sw-btn', type: 'button', text: 'Repository' });
    repo.addEventListener('click', () => window.open('https://github.com/Bvesroy/flipbook', '_blank'));
    const issues = h('button', { class: 'sw-btn', type: 'button', text: 'Report an issue' });
    issues.addEventListener('click', () => window.open('https://github.com/Bvesroy/flipbook/issues', '_blank'));
    const licences = h('button', { class: 'sw-btn', type: 'button', text: 'Open-source licences' });
    licences.addEventListener('click', () => void licencesDialog());
    const credits = h('button', { class: 'sw-btn', type: 'button', text: 'Credits' });
    credits.addEventListener('click', () => void creditsDialog());
    links.append(repo, issues, licences, credits);
    host.append(h('div', { class: 'sw-group__title', text: 'Links' }), links);

    const changelogCard = h('div', { class: 'sw-card', style: 'padding:var(--space-3)' });
    host.append(h('div', { class: 'sw-group__title', text: 'What changed', style: 'margin-top:var(--space-4)' }), changelogCard);

    const api = window.flipbook || {};
    if (api.appInfo) {
      api.appInfo().then((response) => {
        if (!response || !response.ok) return;
        const info = response.info;
        about.children[1].children[1].textContent = `Version ${info.version}${info.packaged ? '' : ' (development build)'}`;
        about.children[1].children[2].textContent = `Electron ${info.electron} · Chromium ${info.chrome} · ${info.platform} ${info.arch}`;
      }).catch(() => {});
    } else {
      about.children[1].children[1].textContent = 'Version unavailable in this window';
    }

    if (api.changelog) {
      api.changelog().then((response) => {
        changelogCard.innerHTML = '';
        if (!response || !response.ok) {
          changelogCard.append(h('div', { class: 'sw-empty' }, [
            h('div', { class: 'sw-empty__title', text: 'No changelog in this build' }),
            h('div', { text: (response && response.message) || '' })
          ]));
          return;
        }
        const detail = get('about.changelog.window', 'summary');
        const text = response.text || '';
        const parts = detail === 'full' ? text : text.split(/\n(?=## )/).slice(0, 3).join('\n');
        const pre = h('div', { style: 'font-size:var(--text-xs);color:var(--fg-secondary);white-space:pre-wrap;line-height:var(--leading-normal);max-height:280px;overflow:auto' });
        pre.textContent = parts.slice(0, detail === 'full' ? 12000 : 3000);
        changelogCard.append(pre);
      }).catch(() => {});
    }
  }

  async function licencesDialog() {
    const body = h('div', { class: 'sw-modal__text' });
    body.textContent = 'Flipbook bundles Electron, pdf.js, pdf-lib, page-flip, better-sqlite3, canvas and adm-zip. Each is distributed under its own licence, and NOTICE in the repository lists them with their copyright lines.';
    await modal({ title: 'Open-source licences', content: body, confirm: 'Close', cancel: 'Dismiss' });
  }

  async function creditsDialog() {
    const body = h('div', { class: 'sw-modal__text' });
    body.textContent = 'The page-turn engine is page-flip by Emmanuel Fernandez. Document rendering is Mozilla’s pdf.js. PDF editing is pdf-lib. Research sources are arXiv, OpenAlex, Crossref, Semantic Scholar and the Internet Archive, each under its own terms.';
    await modal({ title: 'Credits', content: body, confirm: 'Close' });
  }

  // ------------------------------------------------------------------ backup

  function backupPanel(host, ctx) {
    const section = h('section', { class: 'sw-group' });
    const card = h('div', { class: 'sw-card', style: 'padding:var(--space-4)' });
    const actions = h('div', { style: 'display:flex;gap:var(--space-2);flex-wrap:wrap' });
    const exportSettingsBtn = h('button', { class: 'sw-btn sw-btn--primary', type: 'button', text: 'Export settings' });
    const importSettingsBtn = h('button', { class: 'sw-btn', type: 'button', text: 'Import settings' });
    const exportProfilesBtn = h('button', { class: 'sw-btn', type: 'button', text: 'Export profiles' });
    const importProfilesBtn = h('button', { class: 'sw-btn', type: 'button', text: 'Import profiles' });
    const libraryBtn = h('button', { class: 'sw-btn', type: 'button', text: 'Back up the library' });
    actions.append(exportSettingsBtn, importSettingsBtn, exportProfilesBtn, importProfilesBtn, libraryBtn);
    const report = h('div', { style: 'margin-top:var(--space-3)' });
    card.append(
      h('div', { class: 'sw-preview__note', text: 'A settings export is a JSON document with a schema version. API keys, OAuth tokens and session cookies are never included — the export names them as omitted instead.' }),
      actions,
      report
    );
    section.append(h('div', { class: 'sw-group__title', text: 'Files' }), card);
    host.append(section);

    const fileInput = h('input', { type: 'file', accept: 'application/json,.json', style: 'display:none' });
    host.append(fileInput);

    exportSettingsBtn.addEventListener('click', async () => {
      const response = await ctx.core.exportSettings();
      if (!response || !response.ok) {
        report.textContent = (response && response.message) || 'The export failed.';
        return;
      }
      const doc = response.document;
      download(`flipbook-settings-v${doc.schemaVersion}-${new Date().toISOString().slice(0, 10)}.json`, JSON.stringify(doc, null, 2));
      report.textContent = `Exported ${Object.keys(doc.values || {}).length} settings. Omitted: ${(doc.omitted || []).length} secret or unavailable value(s).`;
    });

    importSettingsBtn.addEventListener('click', () => {
      fileInput.value = '';
      fileInput.onchange = () => {
        const file = fileInput.files && fileInput.files[0];
        if (!file) return;
        const reader = new FileReader();
        reader.onload = () => void stageImport(String(reader.result || ''));
        reader.readAsText(file);
      };
      fileInput.click();
    });

    async function stageImport(text) {
      let document_;
      try {
        document_ = JSON.parse(text);
      } catch (err) {
        report.textContent = 'That file is not valid JSON. Nothing was changed.';
        return;
      }
      const dry = await ctx.core.importSettings(document_, { dryRun: true });
      if (!dry || dry.ok === false && (!dry.report)) {
        report.textContent = (dry && (dry.errors || []).map((entry) => entry.message).join(' ')) || 'That is not a Flipbook settings export.';
        return;
      }
      const preview = h('div', { class: 'sw-list' });
      preview.append(h('div', { class: 'sw-list__item' }, [
        h('div', { class: 'sw-list__text' }, [
          h('div', { class: 'sw-list__title', text: `Schema ${document_.schemaVersion} · exported ${document_.exportedAt || 'unknown'}` }),
          h('div', { class: 'sw-list__meta', text: `${(dry.report && dry.report.settings) || 0} settings, ${(dry.report && dry.report.profiles) || 0} profiles` })
        ])
      ]));
      for (const error of (dry.errors || []).slice(0, 8)) {
        preview.append(h('div', { class: 'sw-list__item' }, [
          h('div', { class: 'sw-list__text' }, [
            h('div', { class: 'sw-list__title', text: error.id || 'This file' }),
            h('div', { class: 'sw-list__meta', text: error.message })
          ]),
          h('span', { class: 'sw-badge sw-badge--warn', text: 'Skipped' })
        ]));
      }
      const confirmed = await modal({
        title: 'Import these settings?',
        body: 'Replaced values can be undone from the history panel. Settings this file does not mention keep their current values.',
        content: preview,
        confirm: 'Import'
      });
      if (!confirmed) {
        report.textContent = 'Nothing was imported.';
        return;
      }
      const result = await ctx.core.importSettings(document_, {});
      if (result && result.ok) {
        report.textContent = `Imported ${(result.report && result.report.settings) || 0} settings and ${(result.report && result.report.profiles) || 0} profiles.`;
        ctx.applyAllConsumers();
        ctx.navigate('general');
      } else {
        report.textContent = `The import did not complete: ${(result && (result.message || (result.errors || []).map((entry) => entry.message).join(' '))) || 'unknown reason'}. Use Undo to put the previous values back.`;
      }
    }

    exportProfilesBtn.addEventListener('click', async () => {
      const response = await ctx.core.profiles();
      const profiles = ((response && response.profiles) || []).filter((profile) => !profile.builtin);
      if (!profiles.length) {
        report.textContent = 'There are no custom profiles to export yet.';
        return;
      }
      const doc = { format: 'flipbook-profiles', schemaVersion: 1, exportedAt: new Date().toISOString(), profiles };
      download(`flipbook-profiles-${new Date().toISOString().slice(0, 10)}.json`, JSON.stringify(doc, null, 2));
      report.textContent = `Exported ${profiles.length} custom profile(s).`;
    });

    importProfilesBtn.addEventListener('click', () => {
      fileInput.value = '';
      fileInput.onchange = () => {
        const file = fileInput.files && fileInput.files[0];
        if (!file) return;
        const reader = new FileReader();
        reader.onload = async () => {
          let doc;
          try { doc = JSON.parse(String(reader.result || '')); } catch (_) { report.textContent = 'That file is not valid JSON.'; return; }
          if (!doc || doc.format !== 'flipbook-profiles' || !Array.isArray(doc.profiles)) {
            report.textContent = 'That is not a Flipbook profile export.';
            return;
          }
          let imported = 0;
          const problems = [];
          for (const profile of doc.profiles) {
            const response = await ctx.core.importProfile({ format: 'flipbook-profile', schemaVersion: 1, profile });
            if (response && response.ok) imported += 1;
            else problems.push((response && response.message) || profile.name);
          }
          report.textContent = `Imported ${imported} profile(s).${problems.length ? ` Skipped: ${problems.join(', ')}.` : ''}`;
        };
        reader.readAsText(file);
      };
      fileInput.click();
    });

    libraryBtn.addEventListener('click', () => {
      if (window.BackupUI) window.BackupUI.open();
      else report.textContent = 'The library backup sheet is unavailable in this window.';
    });
  }

  // ------------------------------------------------------------------- cloud

  // ------------------------------------------------------------- discovery

  /**
   * arXiv, OpenAlex, Crossref, Semantic Scholar and Anna's Archive.
   *
   * These controls are not re-implemented here. Source switches, rate limits, the
   * mirror list, the account and the download folder already exist in the older
   * settings sheet, and the discovery hub reads exactly those values. So this
   * panel borrows the live panel: `attach` moves that sheet's body into this
   * window and renders the requested tab here, and leaving the category puts it
   * back. One set of controls, reachable from the place a reader looks for it.
   */
  function discoveryPanel(host, ctx) {
    const legacy = window.SettingsLegacy;
    const section = h('section', { class: 'sw-group' });
    const card = h('div', { class: 'sw-card', style: 'padding:var(--space-4)' });
    const hostBox = h('div', { class: 'sw-legacyhost' });
    const bar = h('div', { class: 'sw-tabs', role: 'tablist', 'aria-label': 'Discovery sources' });
    let active = 'discovery';
    let restore = null;

    const TABS = [
      { id: 'discovery', label: 'Research sources', hint: 'arXiv, OpenAlex, Crossref, Semantic Scholar' },
      { id: 'zlib', label: 'Anna’s Archive', hint: 'Mirror, account and download target' }
    ];

    const missing = () => {
      hostBox.replaceChildren(
        h('div', { class: 'sw-list__item' }, [
          h('div', { class: 'sw-list__text' }, [
            h('div', { class: 'sw-list__title', text: 'The source panels are not available in this window' }),
            h('div', { class: 'sw-list__meta', text: 'The older settings sheet did not load, so its controls cannot be shown here.' })
          ])
        ])
      );
    };

    const mount = (id) => {
      active = id;
      for (const button of bar.children) {
        const on = button.dataset.tab === id;
        button.classList.toggle('is-active', on);
        button.setAttribute('aria-selected', String(on));
      }
      if (!legacy || typeof legacy.attach !== 'function') return missing();
      if (restore) restore();
      restore = legacy.attach(id, hostBox);
      return undefined;
    };

    for (const tab of TABS) {
      const button = h('button', { class: 'sw-tabs__tab', type: 'button', role: 'tab', dataset: { tab: tab.id } }, [
        h('span', { text: tab.label }),
        h('span', { class: 'sw-tabs__hint', text: tab.hint })
      ]);
      button.addEventListener('click', () => mount(tab.id));
      bar.append(button);
    }

    card.append(bar, hostBox);
    section.append(
      h('div', { class: 'sw-group__title', text: 'Sources and catalogues' }),
      card,
      h('div', { class: 'sw-note', text: 'These are the same controls the Discovery section uses. A source that is switched off is never contacted.' })
    );
    host.append(section);

    pullHandles.push(() => {
      if (restore) restore();
      restore = null;
      hostBox.replaceChildren();
    });

    mount(active);
  }

  function cloudPanel(host, ctx) {
    const section = h('section', { class: 'sw-group' });
    const card = h('div', { class: 'sw-card', style: 'padding:var(--space-4)' });
    const state = h('div', { class: 'sw-list' });
    const actions = h('div', { style: 'display:flex;gap:var(--space-2);margin-top:var(--space-3);flex-wrap:wrap' });
    const connect = h('button', { class: 'sw-btn sw-btn--primary', type: 'button', text: 'Connect Google Drive' });
    const sync = h('button', { class: 'sw-btn', type: 'button', text: 'Sync now' });
    actions.append(connect, sync);
    card.append(state, actions);
    section.append(h('div', { class: 'sw-group__title', text: 'Connection' }), card);
    host.append(section);

    const api = window.flipbookCloud;
    if (!api) {
      state.append(h('div', { class: 'sw-list__item' }, [
        h('div', { class: 'sw-list__text' }, [
          h('div', { class: 'sw-list__title', text: 'Cloud services are not available in this window' }),
          h('div', { class: 'sw-list__meta', text: 'The preload bridge did not expose the cloud API.' })
        ])
      ]));
      return;
    }

    api.providers().then((providers) => {
      state.innerHTML = '';
      for (const provider of providers || []) {
        const ready = provider.configured !== false && provider.state !== 'not-configured';
        state.append(h('div', { class: 'sw-list__item' }, [
          h('div', { class: 'sw-list__text' }, [
            h('div', { class: 'sw-list__title', text: provider.name || provider.id }),
            h('div', { class: 'sw-list__meta', text: ready ? (provider.connected ? 'Connected' : 'Ready to connect') : (provider.reason || 'No client id configured for this build.') })
          ]),
          h('span', { class: `sw-badge ${provider.connected ? 'sw-badge--ok' : 'sw-badge--warn'}`, text: provider.connected ? 'Connected' : ready ? 'Available' : 'Not configured' })
        ]));
      }
    }).catch((err) => {
      state.append(h('div', { class: 'sw-list__item' }, [
        h('div', { class: 'sw-list__text' }, [
          h('div', { class: 'sw-list__title', text: 'Could not read the provider list' }),
          h('div', { class: 'sw-list__meta', text: err.message })
        ])
      ]));
    });

    connect.addEventListener('click', async () => {
      try {
        await api.connect({ provider: 'google-drive' });
        if (window.FB && window.FB.toast) window.FB.toast('Google Drive connected.');
        ctx.setSave('saved');
      } catch (err) {
        if (window.FB && window.FB.toast) window.FB.toast(err.message || 'Google Drive could not be connected.', { kind: 'error' });
      }
    });

    sync.addEventListener('click', async () => {
      try {
        await api.syncAll({});
        if (window.FB && window.FB.toast) window.FB.toast('Sync started.');
      } catch (err) {
        if (window.FB && window.FB.toast) window.FB.toast(err.message || 'Sync could not start.', { kind: 'error' });
      }
    });
  }

  function accountPanel(host) {
    const section = h('section', { class: 'sw-group' });
    const card = h('div', { class: 'sw-card', style: 'padding:var(--space-4)' });
    card.append(
      h('div', { class: 'sw-list__item', style: 'padding:0' }, [
        h('div', { class: 'sw-list__text' }, [
          h('div', { class: 'sw-list__title', text: 'This library is local' }),
          h('div', { class: 'sw-list__meta', text: 'Flipbook keeps your books, notes and settings on this Mac. There is no account server, so there is nothing to sign in to and no plan to manage. Share the library folder if you want it on another Mac.' })
        ]),
        h('span', { class: 'sw-badge sw-badge--ok', text: 'Local' })
      ])
    );
    section.append(h('div', { class: 'sw-group__title', text: 'Account' }), card);
    host.append(section);
  }

  // ---------------------------------------------------------------- profiles

  function renderPanel(name, ctx) {
    clearWork();
    if (name === 'profiles') return renderProfiles(ctx);
    if (name === 'history') return renderHistory(ctx);
    return null;
  }

  function renderProfiles(ctx) {
    const host = ctx.host;
    ctx.headTitle.textContent = 'Profiles';
    ctx.headBlurb.textContent = 'A profile is a set of changes, not a copy of everything. Switching applies only what it mentions.';
    ctx.headActions.innerHTML = '';
    host.innerHTML = '';

    const createBtn = h('button', { class: 'sw-btn sw-btn--primary', type: 'button', text: 'New profile' });
    ctx.headActions.append(createBtn);

    const card = h('div', { class: 'sw-card' });
    host.append(card);

    async function paint() {
      const response = await ctx.core.profiles();
      const profiles = (response && response.profiles) || [];
      const activeId = (response && response.activeId) || ctx.core.activeProfile;
      card.innerHTML = '';
      for (const profile of profiles) {
        const overrides = Object.keys(profile.overrides || {});
        const row = h('div', { class: 'sw-list__item' });
        row.append(h('div', { class: 'sw-list__text' }, [
          h('div', { class: 'sw-list__title', text: profile.name + (profile.id === activeId ? ' · active' : '') }),
          h('div', { class: 'sw-list__meta', text: `${profile.builtin ? 'Built-in' : 'Custom'} · ${overrides.length} setting${overrides.length === 1 ? '' : 's'} changed${profile.description ? ` · ${profile.description}` : ''}` })
        ]));
        if (profile.id !== activeId) {
          const use = h('button', { class: 'sw-btn', type: 'button', text: 'Apply' });
          use.addEventListener('click', () => void applyProfile(profile.id));
          row.append(use);
        }
        const copy = h('button', { class: 'sw-btn sw-btn--quiet', type: 'button', text: 'Duplicate' });
        copy.addEventListener('click', async () => {
          const result = await ctx.core.duplicateProfile(profile.id, `${profile.name} copy`);
          if (result && result.ok) await paint();
        });
        row.append(copy);
        if (!profile.builtin) {
          const remove = h('button', { class: 'sw-btn sw-btn--quiet sw-btn--danger', type: 'button', text: 'Delete' });
          remove.addEventListener('click', async () => {
            const confirmed = await modal({ title: `Delete ${profile.name}?`, body: 'The profile is removed. Settings it applied stay as they are.', confirm: 'Delete profile', danger: true });
            if (!confirmed) return;
            await ctx.core.removeProfile(profile.id);
            await paint();
          });
          row.append(remove);
        }
        card.append(row);
      }
      if (!profiles.length) card.append(h('div', { class: 'sw-empty' }, [h('div', { class: 'sw-empty__title', text: 'No profiles' })]));
    }

    async function applyProfile(id) {
      // Reuse the shell's confirmation flow by asking the shell to open the
      // category the profile affects most, then activating.
      const result = await ctx.core.activateProfile(id);
      if (result && result.ok === false) {
        if (window.FB && window.FB.toast) window.FB.toast(result.message || 'The profile could not be applied.', { kind: 'error' });
        return;
      }
      ctx.applyAllConsumers();
      if (window.FB && window.FB.toast) window.FB.toast('Profile applied.');
      await paint();
    }

    createBtn.addEventListener('click', async () => {
      const nameInput = h('input', { class: 'sw-text', type: 'text', placeholder: 'Profile name', 'aria-label': 'Profile name' });
      const copySelect = h('select', { class: 'sw-select', 'aria-label': 'Copy settings from' });
      copySelect.append(h('option', { value: '', text: 'Start empty' }));
      const profiles = ((await ctx.core.profiles()) || {}).profiles || [];
      for (const profile of profiles) copySelect.append(h('option', { value: profile.id, text: `Copy ${profile.name}` }));
      const confirmed = await modal({
        title: 'New profile',
        body: 'The profile records the settings you change while it is active. Settings it does not mention are never touched.',
        content: h('div', { style: 'display:grid;gap:var(--space-2)' }, [nameInput, copySelect]),
        confirm: 'Create'
      });
      if (!confirmed || !nameInput.value.trim()) return;
      const result = await ctx.core.createProfile({ name: nameInput.value.trim(), from: copySelect.value || null });
      if (result && result.ok) await paint();
      else if (window.FB && window.FB.toast) window.FB.toast((result && result.message) || 'The profile could not be created.', { kind: 'error' });
    });

    void paint();
  }

  function renderHistory(ctx) {
    const host = ctx.host;
    ctx.headTitle.textContent = 'Change history';
    ctx.headBlurb.textContent = 'Every accepted change, newest first. Undo writes through the same path, so an undo can itself be undone.';
    ctx.headActions.innerHTML = '';
    host.innerHTML = '';

    const search = h('input', { class: 'sw-text', type: 'search', placeholder: 'Filter by setting or category', 'aria-label': 'Filter history' });
    search.value = historyState.query;
    const card = h('div', { class: 'sw-card' });
    host.append(h('div', { style: 'display:flex;gap:var(--space-2);margin-bottom:var(--space-2)' }, [search]), card);

    async function paint() {
      const response = await ctx.core.history({ limit: 120 });
      const entries = (response && response.entries) || [];
      const query = historyState.query.toLowerCase();
      card.innerHTML = '';
      const filtered = entries.filter((entry) => {
        if (!query) return true;
        const descriptor = ctx.descriptorOf(entry.id);
        const name = descriptor ? descriptor.name.toLowerCase() : entry.id.toLowerCase();
        const category = descriptor ? descriptor.category.toLowerCase() : '';
        return name.includes(query) || category.includes(query) || entry.id.includes(query);
      });
      if (!filtered.length) {
        card.append(h('div', { class: 'sw-empty' }, [
          h('div', { class: 'sw-empty__title', text: entries.length ? 'No change matches that filter' : 'No changes recorded yet' }),
          h('div', { text: entries.length ? 'Clear the filter to see everything.' : 'Change a setting and it appears here.' })
        ]));
        return;
      }
      for (const entry of filtered) {
        const descriptor = ctx.descriptorOf(entry.id);
        const row = h('div', { class: 'sw-list__item' });
        const when = new Date(entry.at);
        row.append(h('div', { class: 'sw-list__text' }, [
          h('div', { class: 'sw-list__title', text: descriptor ? descriptor.name : entry.id }),
          h('div', { class: 'sw-list__meta', text: `${ctx.displayValue(descriptor, entry.previous)} → ${ctx.displayValue(descriptor, entry.value)} · ${entry.origin} · ${when.toLocaleString()}` })
        ]));
        const undo = h('button', { class: 'sw-btn sw-btn--quiet', type: 'button', text: 'Restore' });
        undo.addEventListener('click', async () => {
          const result = entry.batchId && ctx.core.undoBatch ? await ctx.core.undoBatch(entry.batchId) : await ctx.core.undo(1);
          if (result && result.ok === false) {
            if (window.FB && window.FB.toast) window.FB.toast(result.message || 'That change could not be restored.', { kind: 'error' });
            return;
          }
          ctx.applyAllConsumers();
          await paint();
          ctx.setSave('saved');
        });
        row.append(h('span', { class: 'sw-badge', text: entry.origin }), undo);
        card.append(row);
      }
    }

    search.addEventListener('input', () => { historyState.query = search.value; void paint(); });
    void paint();
  }

  function openLegacy() {
    if (window.SettingsLegacy && typeof window.SettingsLegacy.open === 'function') {
      window.SettingsShell.close();
      window.SettingsLegacy.open();
      return true;
    }
    return false;
  }

  // Register the preview factory with the shell, which asks for one by kind.
  function previewFactory(kind, host) {
    const built = preview(kind, host);
    if (built) activePreview = { api: built };
    return built;
  }

  window.SettingsPanels = {
    teardown: clearWork,
    confirm: modal,
    preview: previewFactory,
    previewValue,
    categoryExtra,
    render: renderPanel,
    openLegacy,
    download
  };
})();
