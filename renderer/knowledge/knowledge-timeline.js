/* ============================================================================
   Knowledge Evolution: the timeline.

   The timeline is a reading instrument, not an animation. It answers three
   questions in order:

     what did the map look like in a given month?
     what appeared for the first time in that month?
     what changed between two recorded checkpoints?

   The middle question is the one that has to be handled carefully. "New" means
   new *in this library's record*, not new in the world: a subject is marked new
   when it is present in a month and absent from the previous month that had any
   evidence at all. A month with no evidence can never make the next month look
   like an emergence, because an empty month is a gap in the record, not a gap in
   the reader's work.

   Selecting a month does not re-draw the whole map here. It hands the instant to
   the map surface, which rebuilds the graph as of that instant through the same
   builder the live view uses. One renderer, one layout, two instants.
   ========================================================================== */

(() => {
  'use strict';

  const state = { series: [], index: 0, snapshots: [], delta: null, point: null, loading: false };

  function paint(main, ctx) {
    const { el, button, chip, emptyState, fmt } = ctx;

    const wrap = el('div', 'kb-surface kb-timeline');
    wrap.append(ctx.sectionHead(
      'The timeline',
      'Every point is reconstructed from dated rows on this machine. Move the slider to pick a month, then open it in the map.',
      [button('Refresh', { icon: 'refresh', onClick: () => load(true) })]
    ));

    const controls = el('div', 'kb-timeline__controls');
    const monthLabel = el('div', 'kb-timeline__month', '—');
    const slider = document.createElement('input');
    slider.type = 'range';
    slider.className = 'kb-range';
    slider.min = '0';
    slider.max = '0';
    slider.value = '0';
    slider.setAttribute('aria-label', 'Month to inspect');
    slider.addEventListener('input', () => selectMonth(Number(slider.value)));
    controls.append(monthLabel, slider);
    wrap.append(controls);

    const chart = el('div', 'kb-chart');
    chart.setAttribute('role', 'group');
    chart.setAttribute('aria-label', 'Documents and connections per month');
    wrap.append(chart);

    const summary = el('div', 'kb-timeline__summary');
    wrap.append(summary);

    const deltaBox = el('div', 'kb-delta');
    wrap.append(deltaBox);

    main.append(wrap);

    let bars = [];

    function renderChart() {
      chart.replaceChildren();
      bars = [];
      if (!state.series.length) {
        chart.append(el('p', 'kb-muted', 'No months to show yet.'));
        return;
      }
      const maxDocs = Math.max(1, ...state.series.map((point) => point.documents || 0));
      const maxEdges = Math.max(1, ...state.series.map((point) => point.edges || 0));
      for (const point of state.series) {
        const column = el('button', 'kb-chart__col');
        column.type = 'button';
        column.title = `${fmt.month(point.month)}: ${fmt.count(point.documents, 'document')}, ${fmt.count(point.edges, 'connection')} (${point.basis})`;
        const stack = el('span', 'kb-chart__stack');
        const docs = el('span', 'kb-chart__bar kb-chart__bar--docs');
        docs.style.height = `${Math.round(((point.documents || 0) / maxDocs) * 100)}%`;
        const edges = el('span', 'kb-chart__bar kb-chart__bar--edges');
        edges.style.height = `${Math.round(((point.edges || 0) / maxEdges) * 55)}%`;
        stack.append(docs, edges);
        const tick = el('span', 'kb-chart__tick', point.month.slice(2).replace('-', '/'));
        column.append(stack, tick);
        column.addEventListener('click', () => {
          slider.value = String(state.series.indexOf(point));
          selectMonth(state.series.indexOf(point));
        });
        bars.push(column);
        chart.append(column);
      }
    }

    async function selectMonth(index) {
      state.index = Math.max(0, Math.min(state.series.length - 1, index));
      const point = state.series[state.index];
      monthLabel.textContent = point ? fmt.month(point.month) : '—';
      for (const [at, bar] of bars.entries()) bar.classList.toggle('is-active', at === state.index);
      if (!point) return;
      renderSummary(point);
      await loadPoint(point);
    }

    function renderSummary(point) {
      summary.replaceChildren();
      const facts = el('div', 'kb-facts');
      const addFact = (label, value, hint) => {
        const cell = el('div', 'kb-fact');
        cell.append(el('div', 'kb-fact__value', value));
        cell.append(el('div', 'kb-fact__label', label));
        if (hint) cell.append(el('div', 'kb-fact__hint', hint));
        facts.append(cell);
      };
      addFact('Documents', fmt.number(point.documents), point.basis === 'empty' ? 'no dated evidence' : null);
      addFact('Connections', fmt.number(point.edges), 'edges in the graph');
      addFact('Nodes', fmt.number(point.nodes), 'all node kinds');
      addFact('Reading', point.readingMinutes ? fmt.minutes(point.readingMinutes) : '0 min', 'active time recorded');
      summary.append(facts);

      const newSubjects = (point.subjects || []).filter((subject) => subject.isNew);
      const box = el('div', 'kb-timeline__emerged');
      box.append(el('div', 'kb-kicker', 'First seen this month'));
      if (!newSubjects.length) {
        box.append(el('p', 'kb-muted', point.basis === 'empty'
          ? 'This month has no dated documents, so nothing is marked as new. An empty month is missing evidence, not a pause in your work.'
          : 'No subject appears here for the first time.'));
      } else {
        const row = el('div', 'kb-chips');
        for (const subject of newSubjects) row.append(chip(subject.label, { tone: 'new', title: `${fmt.count(subject.documents, 'document')} this month` }));
        box.append(row);
      }
      summary.append(box);

      const show = button('Open this month in the map', {
        icon: 'tree',
        onClick: async () => {
          ctx.state.asOf = point.asOf;
          ctx.state.pointBasis = 'reconstructed';
          ctx.open('map');
        }
      });
      if (!point.documents) show.disabled = true;
      const actions = el('div', 'kb-timeline__actions');
      actions.append(show);
      summary.append(actions);
    }

    async function loadPoint(point) {
      const result = await ctx.call('point', () => ctx.api().timelinePoint({ month: point.month }));
      state.point = result && result.ok ? result : null;
      renderSummary(point);
      if (!result || !result.ok) {
        summary.append(el('p', 'kb-muted', (result && result.message) || 'This instant has no stored history.'));
      }
    }

    async function loadDelta() {
      deltaBox.replaceChildren();
      deltaBox.append(el('div', 'kb-kicker', 'Changes between checkpoints'));
      const snapshots = state.snapshots;
      if (snapshots.length < 2) {
        deltaBox.append(el('p', 'kb-muted', 'A second checkpoint is written when the library changes or you press Refresh. Until then there is nothing to compare.'));
        return;
      }
      const fromSelect = document.createElement('select');
      const toSelect = document.createElement('select');
      for (const control of [fromSelect, toSelect]) {
        control.className = 'kb-select';
        for (const snapshot of snapshots) {
          const option = document.createElement('option');
          option.value = String(snapshot.id);
          option.textContent = `${fmt.date(snapshot.asOf)} · ${snapshot.reason}`;
          control.append(option);
        }
      }
      fromSelect.value = String(snapshots[snapshots.length - 2].id);
      toSelect.value = String(snapshots[snapshots.length - 1].id);
      const compare = button('Compare', { icon: 'split', onClick: runDelta });
      const picker = el('div', 'kb-delta__picker');
      picker.append(fromSelect, el('span', 'kb-muted', 'to'), toSelect, compare);
      deltaBox.append(picker);

      async function runDelta() {
        const result = await ctx.call('delta', () => ctx.api().timelineDelta({
          fromId: Number(fromSelect.value),
          toId: Number(toSelect.value)
        }));
        state.delta = result;
        renderDelta();
      }
      void runDelta();
    }

    function renderDelta() {
      const existing = deltaBox.querySelector('.kb-delta__result');
      if (existing) existing.remove();
      const result = state.delta;
      if (!result || !result.ok) {
        const note = el('p', 'kb-muted kb-delta__result', (result && result.message) || 'The comparison is unavailable.');
        deltaBox.append(note);
        return;
      }
      const box = el('div', 'kb-delta__result');
      const groups = [
        ['Subjects that appeared', (result.subjects && result.subjects.emerged) || [], (item) => item.label],
        ['Subjects that disappeared', (result.subjects && result.subjects.faded) || [], (item) => item.label],
        ['Documents added', result.documents ? result.documents.added : [], (item) => item.label || item.id],
        ['Documents removed', result.documents ? result.documents.removed : [], (item) => item.label || item.id]
      ];
      let any = false;
      for (const [title, items, label] of groups) {
        if (!items.length) continue;
        any = true;
        const group = el('div', 'kb-delta__group');
        group.append(el('div', 'kb-kicker', `${title} (${items.length})`));
        const list = el('ul', 'kb-list');
        for (const item of items.slice(0, 20)) list.append(el('li', null, label(item)));
        group.append(list);
        box.append(group);
      }
      if (!any) box.append(el('p', 'kb-muted', 'No node or subject changed between these two checkpoints.'));
      const counts = result.counts;
      if (counts) {
        box.append(el('p', 'kb-muted kb-delta__counts',
          `Nodes ${counts.nodes.from} → ${counts.nodes.to}. Connections ${counts.edges.from} → ${counts.edges.to}.`));
      }
      deltaBox.append(box);
    }

    async function load(force = false) {
      if (state.loading) return;
      state.loading = true;
      const result = await ctx.call('timeline', () => ctx.api().timeline({ months: force ? 36 : 18 }));
      state.loading = false;
      if (!result || !result.ok) {
        wrap.append(emptyState('The timeline is unavailable', (result && (result.message || result.error)) || 'The knowledge service did not answer.'));
        return;
      }
      state.series = result.series || [];
      state.snapshots = result.snapshots || [];
      slider.max = String(Math.max(0, state.series.length - 1));
      slider.value = String(Math.max(0, state.series.length - 1));
      renderChart();
      await selectMonth(Math.max(0, state.series.length - 1));
      await loadDelta();
      if (result.caveat) {
        wrap.append(el('p', 'kb-caveat', result.caveat));
      }
    }

    void load(false);
  }

  if (window.Knowledge) window.Knowledge.registerSurface('timeline', { paint });
})();
