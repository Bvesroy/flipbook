/* ============================================================================
   Knowledge Evolution: clusters, foundations, pathways, profile and discovery.

   Five surfaces that share one rule: a suggestion is a suggestion. Every card
   names the evidence it came from, the number behind it, and the caveat the
   engine attached. Nothing is applied automatically — a cluster is renamed only
   after the reader types a name, a profile correction is an explicit row, and a
   recommendation is opened, never imported in the background.

   The panels are deliberately plain DOM. Charts belong to the Analytics section;
   these are reading surfaces where a count, a label and a reason are the content.
   ========================================================================== */

(() => {
  'use strict';

  // --------------------------------------------------------------- clusters --

  const clustersState = {
    items: [],
    activeId: null,
    selection: new Set(),
    mergeSelection: new Set(),
    cluster: null,
    busy: false
  };

  function paintClusters(main, ctx) {
    const { el, button, chip, emptyState, fmt } = ctx;

    const wrap = el('div', 'kb-surface kb-clusters');
    wrap.append(ctx.sectionHead(
      'Clusters',
      'Groups the engine found in this library. A cluster is a starting point for looking, not a classification of a field.',
      [
        button('Recompute', { icon: 'refresh', onClick: () => load(true) }),
        button('Merge selected', {
          icon: 'plus',
          onClick: () => mergeSelected()
        })
      ]
    ));

    const layout = el('div', 'kb-split');
    const list = el('div', 'kb-cluster-list');
    const detail = el('div', 'kb-cluster-detail');
    layout.append(list, detail);
    wrap.append(layout);
    main.append(wrap);

    async function load(refresh = false) {
      const result = await ctx.call('clusters', () => ctx.api().clusters({ refresh }));
      if (!result || !result.ok) {
        list.replaceChildren(emptyState('No clusters yet', (result && (result.message || result.error)) || 'Add documents and recompute.'));
        return;
      }
      clustersState.items = result.items || [];
      renderList();
      const active = clustersState.activeId && clustersState.items.find((item) => item.id === clustersState.activeId);
      if (active) await inspect(active.id);
      else if (clustersState.items[0]) await inspect(clustersState.items[0].id);
      else detail.replaceChildren(emptyState('Nothing to cluster', 'The map has no documents or subjects yet.'));
      if (result.caveat) wrap.append(el('p', 'kb-caveat', result.caveat));
    }

    function renderList() {
      list.replaceChildren();
      if (!clustersState.items.length) return;
      const head = el('div', 'kb-list-head');
      head.append(el('span', 'kb-kicker', `${clustersState.items.length} clusters`));
      list.append(head);
      for (const cluster of clustersState.items) {
        const row = el('div', 'kb-cluster-row');
        row.classList.toggle('is-active', cluster.id === clustersState.activeId);
        const check = document.createElement('input');
        check.type = 'checkbox';
        check.className = 'kb-check';
        check.checked = clustersState.mergeSelection.has(cluster.id);
        check.setAttribute('aria-label', `Select ${cluster.label} for merging`);
        check.addEventListener('change', () => {
          if (check.checked) clustersState.mergeSelection.add(cluster.id);
          else clustersState.mergeSelection.delete(cluster.id);
        });
        const swatch = el('span', 'kb-swatch');
        swatch.style.background = cluster.color || 'var(--fg-tertiary)';
        const text = el('span', 'kb-cluster-row__text');
        text.append(el('span', 'kb-cluster-row__label', cluster.label));
        text.append(el('span', 'kb-cluster-row__meta', [
          fmt.count(cluster.size, 'node'),
          cluster.discipline ? cluster.discipline.label : null,
          cluster.cohesion == null ? null : `${Math.round(cluster.cohesion * 100)}% tight`
        ].filter(Boolean).join(' · ')));
        const main = el('button', 'kb-cluster-row__main');
        main.type = 'button';
        main.append(swatch, text);
        main.addEventListener('click', () => inspect(cluster.id));
        row.append(check, main);
        list.append(row);
      }
    }

    async function inspect(clusterId) {
      clustersState.activeId = clusterId;
      renderList();
      const result = await ctx.call('inspect', () => ctx.api().clusterInspect({ clusterId }));
      if (!result || !result.ok) {
        detail.replaceChildren(emptyState('That cluster is gone', (result && (result.message || result.error)) || 'Recompute to see the current groups.'));
        return;
      }
      clustersState.cluster = result;
      clustersState.selection.clear();
      renderDetail(result);
      if (result.cluster.members && result.cluster.members[0]) ctx.select(result.cluster.members[0].node);
    }

    function renderDetail(result) {
      detail.replaceChildren();
      const cluster = result.cluster;
      const head = el('div', 'kb-cluster-detail__head');
      const swatch = el('span', 'kb-swatch kb-swatch--lg');
      swatch.style.background = cluster.color || 'var(--fg-tertiary)';
      head.append(swatch);
      const titles = el('div', 'kb-cluster-detail__titles');
      titles.append(el('h3', 'kb-cluster-detail__title', cluster.label));
      titles.append(el('div', 'kb-muted', `${fmt.count(cluster.members.length, 'node')} in this library · ${cluster.origin === 'user' ? 'edited by you' : 'computed automatically'}`));
      head.append(titles);
      detail.append(head);

      const renameRow = el('div', 'kb-inline-form');
      const input = document.createElement('input');
      input.className = 'kb-input';
      input.value = cluster.label;
      input.setAttribute('aria-label', 'Cluster name');
      const rename = button('Rename', {
        onClick: async () => {
          const label = input.value.trim();
          if (!label || label === cluster.label) return;
          await edit({ op: 'rename', clusterId: cluster.id, label });
        }
      });
      renameRow.append(input, rename);
      detail.append(renameRow);

      const docs = (cluster.members || []).filter((member) => member.node.kind === 'book' || member.node.kind === 'paper');
      const concepts = (cluster.members || []).filter((member) => member.node.kind === 'subject' || member.node.kind === 'concept');
      const satellites = (cluster.members || []).filter((member) => member.node.kind === 'note' || member.node.kind === 'highlight' || member.node.kind === 'author' || member.node.kind === 'collection');

      detail.append(memberGroup('Documents', docs, true));
      detail.append(memberGroup('Subjects and concepts', concepts, true));
      if (satellites.length) detail.append(memberGroup('Notes, highlights and authors', satellites, false));

      const actions = el('div', 'kb-cluster-actions');
      actions.append(button('Move selected to a new cluster', {
        icon: 'split',
        onClick: async () => {
          const nodeIds = [...clustersState.selection];
          if (!nodeIds.length) {
            ctx.notify('Select one or more members first.');
            return;
          }
          await edit({ op: 'split', clusterId: cluster.id, nodeIds, label: `${cluster.label} (split)` });
        }
      }));
      detail.append(actions);

      if (result.events && result.events.length) {
        const log = el('details', 'kb-events');
        log.append(el('summary', null, `Edit history (${result.events.length})`));
        const list = el('ul', 'kb-list');
        for (const event of result.events) {
          list.append(el('li', null, `${event.op} · ${fmt.date(event.createdAt)}`));
        }
        log.append(list);
        detail.append(log);
      }
    }

    function memberGroup(title, members, selectable) {
      const group = el('div', 'kb-member-group');
      group.append(el('div', 'kb-kicker', `${title} (${members.length})`));
      if (!members.length) {
        group.append(el('p', 'kb-muted', 'None in this cluster.'));
        return group;
      }
      const list = el('ul', 'kb-members');
      for (const member of members.slice(0, 200)) {
        const item = el('li', 'kb-member');
        if (selectable) {
          const check = document.createElement('input');
          check.type = 'checkbox';
          check.className = 'kb-check';
          check.setAttribute('aria-label', `Select ${member.node.label}`);
          check.addEventListener('change', () => {
            if (check.checked) clustersState.selection.add(member.node.id);
            else clustersState.selection.delete(member.node.id);
          });
          item.append(check);
        }
        const open = el('button', 'kb-member__main');
        open.type = 'button';
        open.append(el('span', 'kb-member__label', member.node.label));
        open.append(el('span', 'kb-member__meta', [
          fmt.kind(member.node.kind),
          member.role,
          member.node.payload && member.node.payload.year ? String(member.node.payload.year) : null
        ].filter(Boolean).join(' · ')));
        open.addEventListener('click', () => {
          ctx.select(member.node);
          if (member.node.kind === 'book' && window.TabManager) {
            window.Knowledge.close();
            void window.TabManager.openBook(member.node.refId);
          }
        });
        item.append(open);
        const remove = button('Remove', {
          tone: 'quiet',
          onClick: async () => {
            await edit({ op: 'remove', clusterId: clustersState.activeId, nodeId: member.node.id });
          }
        });
        remove.classList.add('kb-member__remove');
        item.append(remove);
        list.append(item);
      }
      group.append(list);
      return group;
    }

    async function edit(payload) {
      if (clustersState.busy) return;
      clustersState.busy = true;
      const result = await ctx.call('edit', () => ctx.api().clusterEdit(payload));
      clustersState.busy = false;
      if (!result || !result.ok) {
        ctx.notify((result && (result.message || result.error)) || 'The cluster edit failed.');
        return;
      }
      ctx.notify('Cluster updated. Your edit is recorded in its history.');
      clustersState.items = (result.list || []).map((cluster) => ({ ...cluster, memberNodes: cluster.members || [] }));
      renderList();
      await inspect(clustersState.activeId || (result.cluster && result.cluster.id));
    }

    async function mergeSelected() {
      const ids = [...clustersState.mergeSelection];
      if (ids.length < 2) {
        ctx.notify('Tick at least two clusters to merge.');
        return;
      }
      const first = clustersState.items.find((item) => item.id === ids[0]);
      await edit({ op: 'merge', clusterIds: ids, label: first ? first.label : 'Merged cluster' });
      clustersState.mergeSelection.clear();
    }

    void load(false);
  }

  // ------------------------------------------------------------ foundations --

  function paintGaps(main, ctx) {
    const { el, button, chip, emptyState, fmt } = ctx;
    const wrap = el('div', 'kb-surface kb-gaps');
    wrap.append(ctx.sectionHead(
      'Foundations',
      'What this collection is thin on, derived from the curated prerequisite map. An absence here describes the library, not your knowledge.',
      [button('Refresh', { icon: 'refresh', onClick: () => load() })]
    ));

    const focusRow = el('div', 'kb-inline-form');
    const focusInput = document.createElement('input');
    focusInput.className = 'kb-input';
    focusInput.placeholder = 'Focus on a subject, e.g. autonomous robotics';
    focusInput.setAttribute('aria-label', 'Focus subject');
    const focusBtn = button('Focus', { onClick: () => load(focusInput.value.trim()) });
    const clear = button('Clear', { tone: 'quiet', onClick: () => { focusInput.value = ''; load(); } });
    focusRow.append(focusInput, focusBtn, clear);
    wrap.append(focusRow);

    const body = el('div', 'kb-gap-body');
    wrap.append(body);
    main.append(wrap);

    async function load(focus = '') {
      body.replaceChildren(el('p', 'kb-muted', 'Reading the collection…'));
      const result = await ctx.call('gaps', () => ctx.api().gaps({ focus: focus || null }));
      if (!result || !result.ok) {
        body.replaceChildren(emptyState('The analysis is unavailable', (result && (result.message || result.error)) || 'The knowledge service did not answer.'));
        return;
      }
      body.replaceChildren();
      if (result.explanation) {
        body.append(el('p', 'kb-muted', result.explanation));
      }

      const basis = result.basis || {};
      const facts = el('div', 'kb-facts');
      for (const [label, value, hint] of [
        ['Documents', fmt.number(basis.documents), 'in this library'],
        ['Subjects', fmt.number(basis.subjects), 'matched to the map'],
        ['Confidence', result.confidence || 'low', 'based on how much dated evidence exists']
      ]) {
        const cell = el('div', 'kb-fact');
        cell.append(el('div', 'kb-fact__value', String(value)));
        cell.append(el('div', 'kb-fact__label', label));
        cell.append(el('div', 'kb-fact__hint', hint));
        facts.append(cell);
      }
      body.append(facts);

      if (result.focus) {
        body.append(el('p', 'kb-focus', `Focused on ${result.focus.label}.`));
      }

      body.append(findingGroup('Missing foundations', result.foundations, (entry) => {
        const card = el('li', 'kb-finding');
        const head = el('div', 'kb-finding__head');
        head.append(el('span', 'kb-finding__title', entry.label));
        head.append(chip(entry.state === 'missing' ? 'no documents' : 'one document', { tone: entry.state === 'missing' ? 'warn' : 'soft' }));
        card.append(head);
        card.append(el('p', 'kb-finding__why', entry.why));
        if (entry.prerequisitesOf && entry.prerequisitesOf.length) {
          const row = el('div', 'kb-chips');
          for (const subject of entry.prerequisitesOf) row.append(chip(`needed by ${subject.label}`));
          card.append(row);
        }
        if (entry.evidence && entry.evidence.length) card.append(evidenceRow(entry.evidence, ctx));
        return card;
      }, 'Every prerequisite this collection already covers. Nothing is missing for the subjects you have.'));

      body.append(findingGroup('Started, but thin', result.thinCoverage, (entry) => {
        const card = el('li', 'kb-finding');
        const head = el('div', 'kb-finding__head');
        head.append(el('span', 'kb-finding__title', entry.label));
        head.append(chip(fmt.count(entry.documents, 'document'), { tone: 'soft' }));
        card.append(head);
        card.append(el('p', 'kb-finding__why', entry.why));
        if (entry.exampleDocument) card.append(evidenceRow([entry.exampleDocument], ctx));
        return card;
      }, 'No subject rests on a single document.'));

      body.append(findingGroup('Related disciplines not yet represented', result.adjacent, (entry) => {
        const card = el('li', 'kb-finding');
        const head = el('div', 'kb-finding__head');
        head.append(el('span', 'kb-finding__title', entry.label));
        if (entry.discipline) head.append(chip(entry.discipline));
        card.append(head);
        card.append(el('p', 'kb-finding__why', entry.why));
        if (entry.sharedPrerequisites && entry.sharedPrerequisites.length) {
          const row = el('div', 'kb-chips');
          for (const subject of entry.sharedPrerequisites) row.append(chip(subject.label));
          card.append(row);
        }
        return card;
      }, 'No adjacent discipline shares enough of your foundations to suggest.'));

      if (result.coverage && result.coverage.disciplines && result.coverage.disciplines.length) {
        const coverage = el('div', 'kb-coverage');
        coverage.append(el('div', 'kb-kicker', 'Coverage by discipline'));
        const row = el('div', 'kb-chips');
        for (const discipline of result.coverage.disciplines) {
          row.append(chip(`${discipline.label} · ${discipline.documents}`, { title: `${discipline.subjects} subjects` }));
        }
        coverage.append(row);
        body.append(coverage);
      }

      body.append(el('p', 'kb-caveat', result.caveat));
    }

    function findingGroup(title, items, render, emptyText) {
      const group = el('section', 'kb-finding-group');
      const head = el('div', 'kb-finding-group__head');
      head.append(el('h3', 'kb-finding-group__title', title));
      head.append(el('span', 'kb-count', String((items || []).length)));
      group.append(head);
      if (!items || !items.length) {
        group.append(el('p', 'kb-muted', emptyText));
        return group;
      }
      const list = el('ul', 'kb-findings');
      for (const item of items) list.append(render(item));
      group.append(list);
      return group;
    }

    function evidenceRow(evidence, ctx) {
      const row = el('div', 'kb-evidence');
      for (const item of evidence.slice(0, 6)) {
        if (!item) continue;
        if (item.documentId && String(item.documentId).startsWith('book:')) {
          const bookId = Number(String(item.documentId).slice(5));
          const link = button(item.title || `Document ${bookId}`, {
            tone: 'link',
            onClick: () => {
              if (!window.TabManager) return;
              window.Knowledge.close();
              void window.TabManager.openBook(bookId);
            }
          });
          row.append(link);
        } else if (item.title || item.note) {
          row.append(el('span', 'kb-evidence__item', item.title || item.note));
        }
      }
      return row;
    }

    void load('');
  }

  // -------------------------------------------------------------- pathways --

  function paintPathway(main, ctx) {
    const { el, button, chip, emptyState, fmt } = ctx;
    const wrap = el('div', 'kb-surface kb-pathway');
    wrap.append(ctx.sectionHead(
      'Research pathways',
      'An ordered route to a subject, built from the curated prerequisite map and the documents already in this library.',
      [button('Previous paths', { icon: 'clock', onClick: () => showSaved() })]
    ));

    const form = el('div', 'kb-inline-form');
    const input = document.createElement('input');
    input.className = 'kb-input';
    input.placeholder = 'Target subject, e.g. autonomous robotics';
    input.setAttribute('aria-label', 'Target subject');
    input.addEventListener('keydown', (event) => {
      if (event.key === 'Enter') void generate();
    });
    const includeRecs = document.createElement('label');
    includeRecs.className = 'kb-checkline';
    const recBox = document.createElement('input');
    recBox.type = 'checkbox';
    recBox.className = 'kb-check';
    includeRecs.append(recBox, el('span', null, 'Include paper suggestions for missing steps'));
    form.append(input, button('Build pathway', { icon: 'route', onClick: () => generate() }), includeRecs);
    wrap.append(form);

    const body = el('div', 'kb-pathway-body');
    wrap.append(body);
    main.append(wrap);

    let current = null;

    async function generate() {
      const topic = input.value.trim();
      if (!topic) {
        ctx.notify('Name the subject you want to reach.');
        return;
      }
      body.replaceChildren(el('p', 'kb-muted', 'Building the route from the prerequisite map…'));
      const result = await ctx.call('pathway', () => ctx.api().pathway({
        topic,
        includeOptional: false,
        withRecommendations: recBox.checked
      }));
      current = result;
      render(result);
    }

    async function showSaved() {
      const result = await ctx.call('saved', () => ctx.api().pathwayList({ limit: 20 }));
      body.replaceChildren();
      if (!result || !result.ok || !(result.items || []).length) {
        body.append(emptyState('No saved paths', 'Build one and it is stored here with the documents it pointed at.'));
        return;
      }
      const list = el('ul', 'kb-findings');
      for (const pathway of result.items) {
        const card = el('li', 'kb-finding');
        const head = el('div', 'kb-finding__head');
        head.append(el('span', 'kb-finding__title', pathway.topic));
        head.append(chip(fmt.date(pathway.updatedAt || pathway.createdAt)));
        card.append(head);
        card.append(el('p', 'kb-finding__why', `${pathway.steps.length} steps · ${pathway.confidence || 'low'} confidence`));
        const open = button('Open', { tone: 'link', onClick: () => render({ ok: true, ...pathway, steps: pathway.steps }) });
        card.append(open);
        list.append(card);
      }
      body.append(list);
    }

    function render(result) {
      body.replaceChildren();
      if (!result || !result.ok) {
        body.append(emptyState('No path for that subject', (result && (result.message || result.error)) || 'Try another name.'));
        if (result && result.suggestions && result.suggestions.length) {
          const row = el('div', 'kb-chips');
          for (const suggestion of result.suggestions) {
            row.append(chip(suggestion, { onClick: () => { input.value = suggestion; void generate(); } }));
          }
          body.append(row);
        }
        return;
      }

      const head = el('div', 'kb-pathway-head');
      head.append(el('h3', 'kb-pathway-title', result.subject ? result.subject.label : result.topic));
      head.append(chip(`${result.coverage.covered}/${result.coverage.total} covered`, { tone: result.coverage.missing ? 'warn' : 'ok' }));
      head.append(chip(`${result.confidence} confidence`));
      if (result.truncated) head.append(chip('shortened to the step limit', { tone: 'soft' }));
      body.append(head);

      const steps = el('ol', 'kb-steps');
      for (const step of result.steps || []) {
        const item = el('li', `kb-step kb-step--${step.state}`);
        const marker = el('span', 'kb-step__marker');
        marker.textContent = String(step.ordinal);
        const content = el('div', 'kb-step__content');
        const head = el('div', 'kb-step__head');
        head.append(el('span', 'kb-step__title', step.label));
        head.append(chip(step.state, { tone: step.state === 'covered' ? 'ok' : step.state === 'partial' ? 'soft' : 'warn' }));
        content.append(head);
        content.append(el('p', 'kb-step__why', step.rationale));
        if (step.documents && step.documents.length) {
          const list = el('ul', 'kb-list');
          for (const document of step.documents) {
            const row = el('li', null);
            if (String(document.id).startsWith('book:')) {
              const link = button(document.title, {
                tone: 'link',
                onClick: () => {
                  if (!window.TabManager) return;
                  window.Knowledge.close();
                  void window.TabManager.openBook(Number(String(document.id).slice(5)));
                }
              });
              row.append(link);
            } else {
              row.append(el('span', null, document.title));
            }
            if (document.year) row.append(el('span', 'kb-muted', ` · ${document.year}`));
            list.append(row);
          }
          content.append(list);
        } else {
          content.append(el('p', 'kb-muted', 'No document in this library mentions this subject yet.'));
        }
        if (step.recommendations && step.recommendations.ok && step.recommendations.items && step.recommendations.items.length) {
          const recs = el('div', 'kb-rec-mini');
          recs.append(el('div', 'kb-kicker', 'Suggested reading'));
          for (const item of step.recommendations.items.slice(0, 3)) {
            const row = el('div', 'kb-rec-mini__row');
            row.append(el('span', null, item.title));
            row.append(chip(item.source || 'source'));
            recs.append(row);
          }
          content.append(recs);
        }
        item.append(marker, content);
        steps.append(item);
      }
      body.append(steps);

      if (result.missingPapers && result.missingPapers.length) {
        const group = el('section', 'kb-finding-group');
        group.append(el('h3', 'kb-finding-group__title', 'Missing papers'));
        const list = el('ul', 'kb-findings');
        for (const missing of result.missingPapers) {
          const card = el('li', 'kb-finding');
          card.append(el('span', 'kb-finding__title', missing.label));
          card.append(el('p', 'kb-finding__why', missing.why));
          list.append(card);
        }
        group.append(list);
        body.append(group);
      }

      if (result.missingConcepts && result.missingConcepts.length) {
        const group = el('section', 'kb-finding-group');
        group.append(el('h3', 'kb-finding-group__title', 'Missing concepts'));
        const list = el('ul', 'kb-findings');
        for (const missing of result.missingConcepts) {
          const card = el('li', 'kb-finding');
          card.append(el('span', 'kb-finding__title', missing.label));
          card.append(el('p', 'kb-finding__why', missing.why));
          list.append(card);
        }
        group.append(list);
        body.append(group);
      }

      if (result.caveat) body.append(el('p', 'kb-caveat', result.caveat));
    }

    void (async () => {
      await ctx.ensureStatus();
      const identity = await ctx.call('identity', () => ctx.api().identity());
      if (identity && identity.ok && identity.subjects && identity.subjects.length) {
        const row = el('div', 'kb-chips kb-pathway__suggest');
        row.append(el('span', 'kb-muted', 'From your library:'));
        for (const subject of identity.subjects.slice(0, 6)) {
          row.append(chip(subject.label, { onClick: () => { input.value = subject.label; void generate(); } }));
        }
        wrap.insertBefore(row, body);
      }
    })();
  }

  // --------------------------------------------------------------- identity --

  function paintIdentity(main, ctx) {
    const { el, button, chip, emptyState, fmt } = ctx;
    const wrap = el('div', 'kb-surface kb-identity');
    wrap.append(ctx.sectionHead(
      'Research profile',
      'What the activity on this machine shows. It describes your reading, not your expertise, and every part of it can be corrected.',
      [button('Reset corrections', { icon: 'refresh', onClick: () => reset() })]
    ));

    const body = el('div', 'kb-identity-body');
    wrap.append(body);
    main.append(wrap);
    let current = null;

    async function load() {
      const result = await ctx.call('identity', () => ctx.api().identity());
      current = result;
      render();
    }

    function render() {
      body.replaceChildren();
      if (!current || !current.ok) {
        body.append(emptyState('No profile yet', (current && (current.message || current.error)) || 'Read or collect something and the profile fills itself from what is stored.'));
        return;
      }
      if (current.empty) {
        body.append(emptyState('No profile yet', 'The library has no documents, so there is no activity to describe. Nothing is being inferred from an empty set.'));
        body.append(el('p', 'kb-caveat', current.caveat || ''));
        return;
      }

      const depth = current.readingDepth || {};
      const facts = el('div', 'kb-facts');
      for (const [label, value, hint] of [
        ['Documents', fmt.number(depth.documents), 'in the library'],
        ['Read', fmt.number(depth.read), 'opened and progressed'],
        ['Active time', fmt.minutes(depth.minutes), 'recorded reading'],
        ['Diversity', `${Math.round((current.diversity && current.diversity.entropy) || 0)}/100`, (current.diversity && current.diversity.label) || 'spread of subjects']
      ]) {
        const cell = el('div', 'kb-fact');
        cell.append(el('div', 'kb-fact__value', String(value)));
        cell.append(el('div', 'kb-fact__label', label));
        cell.append(el('div', 'kb-fact__hint', hint));
        facts.append(cell);
      }
      body.append(facts);

      const subjects = el('section', 'kb-finding-group');
      subjects.append(el('h3', 'kb-finding-group__title', 'Subjects, ordered by sustained engagement'));
      if (!(current.subjects || []).length) {
        subjects.append(el('p', 'kb-muted', 'No subject in the library matches the curated map yet.'));
      } else {
        const table = el('div', 'kb-subjects');
        for (const subject of current.subjects.slice(0, 18)) {
          const row = el('div', 'kb-subject');
          const name = el('div', 'kb-subject__name');
          name.append(el('span', 'kb-subject__label', subject.label));
          name.append(el('span', 'kb-subject__meta', [
            fmt.count(subject.documents, 'document'),
            subject.minutes ? fmt.minutes(subject.minutes) : 'no timed reading',
            subject.notes ? fmt.count(subject.notes, 'note') : null
          ].filter(Boolean).join(' · ')));
          const bar = el('div', 'kb-subject__bar');
          const fill = el('span');
          fill.style.width = `${Math.max(2, Math.round((subject.share || 0) * 100))}%`;
          bar.append(fill);
          const trend = chip(subject.trend, {
            tone: subject.trend === 'emerging' ? 'new' : subject.trend === 'declining' ? 'soft' : '',
            title: subject.trendReason || null
          });
          const actions = el('div', 'kb-subject__actions');
          actions.append(button('Pin', {
            tone: 'quiet',
            title: 'Keep this subject in the profile even if activity declines',
            onClick: () => correct({ subjectSlug: subject.slug, action: 'pin' })
          }));
          actions.append(button('Hide', {
            tone: 'quiet',
            title: 'Exclude this subject from the inferred profile',
            onClick: () => correct({ subjectSlug: subject.slug, action: 'hide' })
          }));
          row.append(name, bar, trend, actions);
          table.append(row);
        }
        subjects.append(table);
      }
      body.append(subjects);

      if ((current.emerging || []).length) {
        const emerging = el('section', 'kb-finding-group');
        emerging.append(el('h3', 'kb-finding-group__title', 'Emerging interests'));
        const row = el('div', 'kb-chips');
        for (const subject of current.emerging) row.append(chip(subject.label, { tone: 'new', title: subject.trendReason || null }));
        emerging.append(row);
        body.append(emerging);
      }

      if ((current.connectedConcepts || []).length) {
        const concepts = el('section', 'kb-finding-group');
        concepts.append(el('h3', 'kb-finding-group__title', 'Most connected concepts'));
        const row = el('div', 'kb-chips');
        for (const concept of current.connectedConcepts.slice(0, 16)) {
          row.append(chip(`${concept.label} · ${concept.degree}`, { title: `${concept.documents} documents` }));
        }
        concepts.append(row);
        body.append(concepts);
      }

      if ((current.interdisciplinary || []).length) {
        const inter = el('section', 'kb-finding-group');
        inter.append(el('h3', 'kb-finding-group__title', 'Where two fields meet'));
        const list = el('ul', 'kb-findings');
        for (const pair of current.interdisciplinary.slice(0, 8)) {
          const card = el('li', 'kb-finding');
          card.append(el('span', 'kb-finding__title', `${pair.a.label} · ${pair.b.label}`));
          card.append(el('p', 'kb-finding__why', `${fmt.count(pair.documents, 'document')} in this library mention both.`));
          list.append(card);
        }
        inter.append(list);
        body.append(inter);
      }

      if ((current.overrides && (current.overrides.pinned.length || current.overrides.hidden.length)) || current.resetAt) {
        const corrections = el('section', 'kb-finding-group');
        corrections.append(el('h3', 'kb-finding-group__title', 'Your corrections'));
        const row = el('div', 'kb-chips');
        for (const item of (current.overrides && current.overrides.pinned) || []) {
          row.append(chip(`pinned · ${item.subjectSlug}`, { onClick: () => clear(item.subjectSlug) }));
        }
        for (const item of (current.overrides && current.overrides.hidden) || []) {
          row.append(chip(`hidden · ${item.subjectSlug}`, { onClick: () => clear(item.subjectSlug) }));
        }
        if (current.resetAt) row.append(chip(`last reset ${fmt.date(current.resetAt)}`, { tone: 'soft' }));
        corrections.append(row);
        body.append(corrections);
      }

      if ((current.timeline || []).length) {
        const spark = el('div', 'kb-spark');
        spark.setAttribute('role', 'img');
        spark.setAttribute('aria-label', 'Subject activity by month');
        const max = Math.max(1, ...current.timeline.map((point) => point.total || 0));
        for (const point of current.timeline.slice(-24)) {
          const bar = el('span', 'kb-spark__bar');
          bar.style.height = `${Math.max(3, Math.round(((point.total || 0) / max) * 100))}%`;
          bar.title = `${fmt.month(point.month)} · ${fmt.count(point.subjects.length, 'subject')}`;
          spark.append(bar);
        }
        body.append(spark);
      }

      body.append(el('p', 'kb-caveat', current.caveat));
    }

    async function correct(payload) {
      const result = await ctx.call('identity-edit', () => ctx.api().identityEdit(payload));
      if (!result || !result.ok) {
        ctx.notify((result && (result.message || result.error)) || 'That correction was not saved.');
        return;
      }
      current = result.identity;
      render();
      ctx.notify('Profile corrected.');
    }

    async function clear(subjectSlug) {
      const result = await ctx.call('identity-clear', () => ctx.api().identityClear({ subjectSlug }));
      if (result && result.ok) {
        current = result.identity;
        render();
      }
    }

    async function reset() {
      const confirmed = window.confirm('Clear every correction to the inferred profile? The inferred values stay; only your pins, hides and renames are removed.');
      if (!confirmed) return;
      const result = await ctx.call('identity-reset', () => ctx.api().identityReset());
      if (result && result.ok) {
        current = result.identity;
        render();
        ctx.notify('Corrections cleared.');
      }
    }

    void load();
  }

  // -------------------------------------------------------------- discovery --

  function paintDiscover(main, ctx) {
    const { el, button, chip, emptyState, fmt } = ctx;
    const wrap = el('div', 'kb-surface kb-discover');
    wrap.append(ctx.sectionHead(
      'Discover',
      'Papers from open scholarly sources, ranked by overlap with the subject you name and with this library. Every entry names its source and what was verified.',
      []
    ));

    const form = el('div', 'kb-inline-form');
    const input = document.createElement('input');
    input.className = 'kb-input';
    input.placeholder = 'Subject to look for';
    input.setAttribute('aria-label', 'Subject to look for');
    input.addEventListener('keydown', (event) => {
      if (event.key === 'Enter') void run();
    });
    form.append(input, button('Search', { icon: 'search', onClick: () => run() }));
    wrap.append(form);

    const body = el('div', 'kb-discover-body');
    wrap.append(body);
    main.append(wrap);

    async function run() {
      const topic = input.value.trim();
      if (!topic) {
        ctx.notify('Name a subject first.');
        return;
      }
      body.replaceChildren(el('p', 'kb-muted', 'Asking the research sources…'));
      const result = await ctx.call('discover', () => ctx.api().discover({ topic, limit: 12 }));
      body.replaceChildren();
      if (!result || !result.ok) {
        const box = emptyState('Nothing could be recommended', (result && (result.message || result.error)) || 'The research sources did not answer.');
        body.append(box);
        if (result && result.caveat) body.append(el('p', 'kb-caveat', result.caveat));
        return;
      }

      if (result.notice) body.append(el('p', 'kb-notice', result.notice));
      const items = result.items || [];
      if (!items.length) {
        body.append(emptyState('No new papers found', 'That can mean the sources had nothing new, or that every result is already in this library. The source list below says which sources answered.'));
      } else {
        const list = el('ul', 'kb-recs');
        for (const item of items) {
          list.append(renderItem(item));
        }
        body.append(list);
      }

      if (result.sources && result.sources.length) {
        const sources = el('div', 'kb-sources');
        sources.append(el('div', 'kb-kicker', 'Sources'));
        const row = el('div', 'kb-chips');
        for (const source of result.sources) {
          row.append(chip(
            `${source.id}${source.ok ? '' : ' · unavailable'}`,
            { tone: source.ok ? (source.contributed ? 'ok' : 'soft') : 'warn', title: source.error || null }
          ));
        }
        sources.append(row);
        body.append(sources);
      }

      if (result.caveat) body.append(el('p', 'kb-caveat', result.caveat));
    }

    function renderItem(item) {
      const row = el('li', 'kb-rec');
      const head = el('div', 'kb-rec__head');
      head.append(el('span', 'kb-rec__title', item.title));
      if (item.inLibrary) head.append(chip('already in this library', { tone: 'ok' }));
      row.append(head);

      const meta = el('div', 'kb-rec__meta');
      meta.append(el('span', null, [
        (item.authors || []).slice(0, 3).join(', '),
        item.year,
        item.venue
      ].filter(Boolean).join(' · ')));
      row.append(meta);

      if (item.why) row.append(el('p', 'kb-rec__why', item.why));

      const chips = el('div', 'kb-chips');
      for (const subject of (item.matched && item.matched.subjects) || []) chips.append(chip(subject, { tone: 'soft' }));
      for (const concept of (item.matched && item.matched.concepts) || []) chips.append(chip(concept));
      if (item.source) chips.append(chip(item.source, { tone: 'source' }));
      if (item.verified && item.verified.fields) {
        chips.append(chip(`verified: ${item.verified.fields.join(', ')}`, { title: 'Metadata fields confirmed by the source response' }));
      }
      if (item.relevance != null) chips.append(chip(`${Math.round(item.relevance * 100)}% overlap`, { title: 'Lexical overlap with the subject and the library, not a scientific measure' }));
      row.append(chips);

      if (item.linkToDocuments && item.linkToDocuments.length) {
        const links = el('div', 'kb-evidence');
        links.append(el('span', 'kb-muted', 'Similar documents in your library:'));
        for (const document of item.linkToDocuments.slice(0, 4)) {
          if (!String(document.id).startsWith('book:')) {
            links.append(el('span', 'kb-evidence__item', document.title));
            continue;
          }
          const bookId = Number(String(document.id).slice(5));
          links.append(button(document.title, {
            tone: 'link',
            onClick: () => {
              if (!window.TabManager) return;
              window.Knowledge.close();
              void window.TabManager.openBook(bookId);
            }
          }));
        }
        row.append(links);
      }

      const actions = el('div', 'kb-rec__actions');
      const url = item.url || (item.links && (item.links.landing || item.links.pdf));
      if (url) {
        actions.append(button('Open source', {
          icon: 'link',
          onClick: async () => {
            const result = await ctx.call('open', () => ctx.api().openExternal(url));
            if (!result || !result.ok) ctx.notify((result && (result.message || result.error)) || 'The link could not be opened.');
          }
        }));
      }
      if (item.inLibrary && item.libraryDocumentId) {
        const bookId = Number(String(item.libraryDocumentId).replace('book:', ''));
        actions.append(button('Open in library', {
          icon: 'book',
          onClick: () => {
            if (!window.TabManager) return;
            window.Knowledge.close();
            void window.TabManager.openBook(bookId);
          }
        }));
      }
      row.append(actions);
      return row;
    }

    void (async () => {
      await ctx.ensureStatus();
      const gaps = await ctx.call('gaps-suggest', () => ctx.api().gaps({ limit: 6 }));
      if (gaps && gaps.ok && gaps.subjects && gaps.subjects.length) {
        const row = el('div', 'kb-chips');
        row.append(el('span', 'kb-muted', 'Subjects in your library:'));
        for (const subject of gaps.subjects.slice(0, 6)) {
          row.append(chip(subject.label, { onClick: () => { input.value = subject.label; void run(); } }));
        }
        wrap.insertBefore(row, body);
      }
    })();
  }

  if (window.Knowledge) {
    window.Knowledge.registerSurface('clusters', { paint: paintClusters });
    window.Knowledge.registerSurface('gaps', { paint: paintGaps });
    window.Knowledge.registerSurface('pathway', { paint: paintPathway });
    window.Knowledge.registerSurface('identity', { paint: paintIdentity });
    window.Knowledge.registerSurface('discover', { paint: paintDiscover });
  }
})();
