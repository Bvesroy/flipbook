/* ============================================================================
   Archives: the folders AI organization created, presented category-wise.

   This view answers one question honestly — "what did the AI put my library
   into, and where is it?" Every row is a real category row in the database,
   stamped with the run that created it. Nothing here is inferred from a name,
   and a folder the reader made by hand never appears in this list.

   It is also the place automation reports itself: whether it is on, what it did
   last, and a button to run it now.
   ========================================================================== */
(() => {
  const { $, plural, toast } = window.FB;
  const content = $('content');

  let report = null;
  let autoStatus = null;
  let loading = false;
  let lastError = null;
  let unsubscribe = null;
  let running = false;

  // ------------------------------- helpers --------------------------------

  function fmtDate(value) {
    if (!value) return '';
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return String(value).slice(0, 10);
    const now = new Date();
    const sameYear = date.getFullYear() === now.getFullYear();
    const opts = sameYear
      ? { month: 'short', day: 'numeric' }
      : { year: 'numeric', month: 'short', day: 'numeric' };
    return date.toLocaleDateString(undefined, opts);
  }

  function agentLabel(folder) {
    if (folder.agent === 'builtin') return 'Built-in';
    if (!folder.agent) return 'AI';
    return folder.agent;
  }

  function button(label, { primary = false, quiet = false, onClick, icon = null } = {}) {
    const btn = document.createElement('button');
    btn.className = 'btn' + (primary ? ' btn--primary' : '') + (quiet ? ' btn--quiet' : '') + ' btn--sm';
    btn.type = 'button';
    if (icon && window.Icons) btn.appendChild(window.Icons.icon(icon, { size: 13 }));
    const span = document.createElement('span');
    span.textContent = label;
    btn.appendChild(span);
    if (onClick) btn.addEventListener('click', onClick);
    return btn;
  }

  // ------------------------------ data ------------------------------------

  async function load() {
    loading = true;
    lastError = null;
    try {
      const [nextReport, nextStatus] = await Promise.all([
        window.flipbook.archives.report({ runsLimit: 12 }),
        window.flipbook.autoOrganize.status().catch(() => null)
      ]);
      report = nextReport;
      autoStatus = nextStatus;
      const count = report && report.stats ? report.stats.folderCount : 0;
      if (window.Store && window.Store.state.archiveFolderCount !== count) {
        window.Store.set({ archiveFolderCount: count });
      }
    } catch (err) {
      lastError = err.message;
    } finally {
      loading = false;
    }
    return report;
  }

  async function refresh() {
    await load();
    if (window.Library) window.Library.render();
  }

  // ------------------------------ rendering --------------------------------

  function hero() {
    const wrap = document.createElement('div');
    wrap.className = 'archive-hero';

    const stats = report ? report.stats : { folderCount: 0, documentCount: 0, groupCount: 0, runCount: 0 };
    const bits = [
      plural(stats.folderCount, 'folder'),
      plural(stats.groupCount, 'category', 'categories'),
      plural(stats.runCount, 'run')
    ];

    const text = document.createElement('div');
    text.className = 'archive-hero__text';
    const line1 = document.createElement('div');
    line1.className = 'archive-hero__summary';
    line1.textContent = stats.folderCount
      ? bits.join(' · ')
      : 'No AI-created folders yet';
    text.appendChild(line1);

    const line2 = document.createElement('div');
    line2.className = 'archive-hero__sub';
    const settings = autoStatus ? autoStatus.settings : null;
    const queue = autoStatus ? autoStatus.uncategorized : 0;
    const autoOn = Boolean(settings && settings.enabled);
    const parts = [];
    parts.push(autoOn ? `Automation on · ${settings.agentId === 'builtin' ? 'Built-in Analyzer' : settings.agentId}` : 'Automation off');
    if (queue) parts.push(`${plural(queue, 'document')} unorganized`);
    if (autoStatus && autoStatus.running) parts.push('a run is in progress');
    line2.textContent = parts.join(' · ');
    text.appendChild(line2);
    wrap.appendChild(text);

    const actions = document.createElement('div');
    actions.className = 'archive-hero__actions';

    actions.appendChild(
      button('Run Now', {
        icon: 'sparkles',
        quiet: true,
        onClick: async () => {
          if (running) return;
          running = true;
          try {
            const res = await window.flipbook.autoOrganize.run({ reason: 'archives' });
            if (res.status === 'completed') {
              toast(`Organized ${plural(res.documentsAssigned, 'document')} into ${plural(res.categoriesCreated, 'folder')}.`);
            } else if (res.status === 'nothing-to-do' || res.status === 'empty') {
              toast('Every document already has a folder.');
            } else if (res.status === 'disabled') {
              toast('Automatic organization is off. Turn it on in Settings → Library.', { kind: 'error' });
            } else if (res.status === 'failed') {
              toast(res.error || 'The organization run failed.', { kind: 'error' });
            }
          } catch (err) {
            toast('Could not run organization: ' + err.message, { kind: 'error' });
          } finally {
            running = false;
            await refresh();
          }
        }
      })
    );

    actions.appendChild(
      button('AI Organize Library…', {
        primary: true,
        icon: 'tree',
        onClick: () => {
          if (window.AIOrganizeModal) window.AIOrganizeModal.open({ scope: 'unorganized' });
        }
      })
    );

    wrap.appendChild(actions);
    return wrap;
  }

  function folderRow(folder) {
    const row = document.createElement('button');
    row.className = 'archive-folder';
    row.type = 'button';
    row.style.setProperty('--depth', String(Math.min(folder.depth, 6)));

    const glyph = document.createElement('span');
    glyph.className = 'archive-folder__glyph';
    if (window.Icons) glyph.appendChild(window.Icons.icon(folder.depth === 0 ? 'tree' : 'folder', { size: 14 }));
    row.appendChild(glyph);

    const labels = document.createElement('span');
    labels.className = 'archive-folder__labels';

    const name = document.createElement('span');
    name.className = 'archive-folder__name';
    name.textContent = folder.name;
    labels.appendChild(name);

    const pathTrail = folder.path.length > 1 ? folder.path.slice(0, -1).join(' › ') : 'Top level';
    const trail = document.createElement('span');
    trail.className = 'archive-folder__path';
    trail.textContent = pathTrail;
    labels.appendChild(trail);
    row.appendChild(labels);

    const meta = document.createElement('span');
    meta.className = 'archive-folder__meta';

    const count = document.createElement('span');
    count.className = 'archive-folder__count';
    count.textContent = folder.documentCount ? plural(folder.documentCount, 'document') : 'empty';
    meta.appendChild(count);

    const agent = document.createElement('span');
    agent.className = 'archive-badge';
    agent.textContent = agentLabel(folder);
    agent.title = folder.runId ? `Created by AI run #${folder.runId}` : 'Created by an AI run';
    meta.appendChild(agent);

    if (folder.createdAt) {
      const when = document.createElement('span');
      when.className = 'archive-folder__when';
      when.textContent = fmtDate(folder.createdAt);
      meta.appendChild(when);
    }

    row.appendChild(meta);

    row.addEventListener('click', () => {
      if (window.Organization && window.Organization.openCategory) {
        window.Organization.openCategory(folder.id);
      }
    });

    return row;
  }

  function groupSection(group) {
    const section = document.createElement('section');
    section.className = 'archive-group';

    const head = document.createElement('div');
    head.className = 'archive-group__head';

    const title = document.createElement('button');
    title.className = 'archive-group__title';
    title.type = 'button';
    title.textContent = group.root;
    if (group.rootId != null) {
      title.addEventListener('click', () => {
        if (window.Organization && window.Organization.openCategory) {
          window.Organization.openCategory(group.rootId);
        }
      });
    }
    head.appendChild(title);

    const count = document.createElement('span');
    count.className = 'archive-group__count';
    count.textContent = plural(group.folders.length, 'folder') +
      (group.documentCount ? ` · ${plural(group.documentCount, 'document')}` : '');
    head.appendChild(count);

    section.appendChild(head);

    const list = document.createElement('div');
    list.className = 'archive-group__list';
    const sorted = [...group.folders].sort((a, b) => a.path.join(' › ').localeCompare(b.path.join(' › ')));
    for (const folder of sorted) list.appendChild(folderRow(folder));
    section.appendChild(list);

    return section;
  }

  function runsSection(runs) {
    if (!runs || runs.length === 0) return null;

    const wrap = document.createElement('section');
    wrap.className = 'archive-runs';

    const head = document.createElement('div');
    head.className = 'archive-runs__title';
    head.textContent = 'Run history';
    wrap.appendChild(head);

    for (const run of runs) {
      const row = document.createElement('div');
      row.className = 'archive-run' + (run.status === 'failed' ? ' is-failed' : '');

      const when = document.createElement('span');
      when.className = 'archive-run__when';
      when.textContent = fmtDate(run.finishedAt || run.startedAt);
      row.appendChild(when);

      const what = document.createElement('span');
      what.className = 'archive-run__what';
      const agent = run.agentName || (run.agentId === 'builtin' ? 'Built-in Analyzer' : run.agentId) || 'Agent';
      const mode = run.mode === 'auto' ? 'automatic' : 'manual';
      if (run.status === 'completed') {
        what.textContent = `${agent} · ${mode} · ${plural(run.documentsAssigned, 'document')}, ${plural(run.categoriesCreated, 'folder')}`;
      } else if (run.status === 'failed') {
        what.textContent = `${agent} · ${mode} · failed${run.error ? `: ${run.error}` : ''}`;
      } else if (run.status === 'discarded') {
        what.textContent = `${agent} · ${mode} · discarded without applying`;
      } else if (run.status === 'empty') {
        what.textContent = `${agent} · ${mode} · nothing to organize`;
      } else {
        what.textContent = `${agent} · ${mode} · ${run.status}`;
      }
      row.appendChild(what);

      if (run.fallbackUsed) {
        const badge = document.createElement('span');
        badge.className = 'archive-badge archive-badge--quiet';
        badge.textContent = 'built-in finish';
        badge.title = 'The external agent failed to return usable JSON, so the built-in analyzer completed the run.';
        row.appendChild(badge);
      }

      wrap.appendChild(row);
    }

    return wrap;
  }

  function emptyArchives() {
    const actions = [
      {
        label: 'Organize Library…',
        primary: true,
        onClick: () => {
          if (window.AIOrganizeModal) window.AIOrganizeModal.open({ scope: 'unorganized' });
        }
      }
    ];
    if (autoStatus && !autoStatus.settings.enabled) {
      actions.push({
        label: 'Turn Automation On',
        onClick: async () => {
          try {
            await window.flipbook.autoOrganize.set({ enabled: true });
            toast('Automatic organization is on. New documents will be filed as they are imported.');
            await refresh();
          } catch (err) {
            toast('Could not turn automation on: ' + err.message, { kind: 'error' });
          }
        }
      });
    }
    return window.Library.emptyState({
      icon: 'tree',
      title: 'No AI folders yet',
      body: 'When AI organization runs, every folder it creates is listed here by category, with the run that made it.',
      actions
    });
  }

  function errorState(message) {
    return window.Library.emptyState({
      icon: 'info',
      title: 'Archives could not be read',
      body: message,
      actions: [{ label: 'Try Again', onClick: () => void refresh() }]
    });
  }

  function paint() {
    if (!content) return;
    if (loading && !report) {
      content.replaceChildren(window.Library.skeletonGrid(6));
      return;
    }
    if (lastError) {
      content.replaceChildren(errorState(lastError));
      return;
    }
    if (!report) {
      content.replaceChildren(window.Library.skeletonGrid(6));
      return;
    }

    const wrap = document.createElement('div');
    wrap.className = 'view archive-view';
    wrap.appendChild(hero());

    if (report.groups.length === 0) {
      wrap.appendChild(emptyArchives());
    } else {
      const groups = document.createElement('div');
      groups.className = 'archive-groups';
      for (const group of report.groups) groups.appendChild(groupSection(group));
      wrap.appendChild(groups);
    }

    const runs = runsSection(report.runs);
    if (runs) wrap.appendChild(runs);

    content.replaceChildren(wrap);
  }

  function init() {
    // A run finishing in the main process is the one event this view cannot
    // see coming; when it arrives while Archives is open, repaint.
    try {
      unsubscribe = window.flipbook.archives.onChanged(() => {
        if (window.Store && window.Store.state.view === 'archives') refresh();
      });
    } catch (_) {}
  }

  window.ArchivesView = {
    init,
    load,
    refresh,
    paint
  };
})();