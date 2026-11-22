/* ============================================================================
   Library Explorer — Timeline view.

   Two honest timelines, not one guess: when the document was published, and
   when it arrived in the library. A paper from 1998 that you imported last
   week belongs in both, in different places, and collapsing them would hide
   the difference between an old field and a new interest.

   Reading activity is the third axis and comes from the same `last_opened_at`
   the rest of the app records.
   ========================================================================== */
(() => {
  const Contract = window.ExplorerContract;

  const AXES = [
    { id: 'published', label: 'Published' },
    { id: 'added', label: 'Added' },
    { id: 'opened', label: 'Read' }
  ];

  let host = null;

  function mount(container, ctx) {
    host = container;
    const timeline = ctx.timeline || { buckets: [], undated: 0, by: 'published' };

    const scroller = document.createElement('div');
    scroller.className = 'explorer-scroll';

    const bar = document.createElement('div');
    bar.className = 'explorer-strip';
    const label = document.createElement('span');
    label.className = 'explorer-strip__label';
    label.textContent = 'By';
    bar.appendChild(label);

    const axisGroup = document.createElement('div');
    axisGroup.className = 'explorer-strip__segments';
    for (const axis of AXES) {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'explorer-strip__segment' + (timeline.by === axis.id ? ' is-active' : '');
      button.textContent = axis.label;
      button.addEventListener('click', () => ctx.api.setTimelineBy(axis.id));
      axisGroup.appendChild(button);
    }
    bar.appendChild(axisGroup);
    scroller.appendChild(bar);

    const buckets = timeline.buckets || [];
    if (!buckets.length) {
      host.appendChild(scroller);
      scroller.appendChild(Contract.emptyState({
        icon: 'history',
        title: 'No dated documents',
        body: timeline.by === 'published'
          ? 'No document in this section carries a publication year yet.'
          : timeline.by === 'opened'
            ? 'Nothing has been opened yet, so there is no reading history to show.'
            : 'No document in this section has an import date to group by.'
      }));
      return;
    }

    const rail = document.createElement('div');
    rail.className = 'explorer-timeline';

    let lastYear = null;
    for (const bucket of buckets) {
      if (bucket.year !== lastYear) {
        const year = document.createElement('div');
        year.className = 'explorer-timeline__year';
        year.textContent = String(bucket.year);
        rail.appendChild(year);
        lastYear = bucket.year;
      }

      const group = document.createElement('section');
      group.className = 'explorer-timeline__bucket';
      group.dataset.bucket = bucket.key;

      const head = document.createElement('header');
      head.className = 'explorer-timeline__head';
      const month = document.createElement('span');
      month.className = 'explorer-timeline__label';
      month.textContent = bucket.label;
      head.appendChild(month);
      const count = document.createElement('span');
      count.className = 'explorer-timeline__count';
      count.textContent = `${bucket.count} ${bucket.count === 1 ? 'document' : 'documents'}`;
      head.appendChild(count);
      group.appendChild(head);

      const list = document.createElement('div');
      list.className = 'explorer-timeline__items';
      for (const doc of bucket.documents || []) {
        const item = document.createElement('button');
        item.type = 'button';
        item.className = 'explorer-timeline__item' + (ctx.selection.has(doc.id) ? ' is-selected' : '');
        item.dataset.id = String(doc.id);
        item.draggable = true;

        const title = document.createElement('span');
        title.className = 'explorer-timeline__title';
        title.textContent = doc.title || 'Untitled';
        item.appendChild(title);

        if (doc.author) {
          const author = document.createElement('span');
          author.className = 'explorer-timeline__author';
          author.textContent = doc.author;
          item.appendChild(author);
        }

        item.addEventListener('click', (event) => ctx.api.select(doc, event));
        item.addEventListener('dblclick', () => ctx.api.open(doc));
        item.addEventListener('contextmenu', (event) => {
          event.preventDefault();
          if (window.ExplorerInteractions) window.ExplorerInteractions.openMenu(doc, event, ctx);
        });

        list.appendChild(item);
      }

      if (bucket.count > (bucket.documents || []).length) {
        const more = document.createElement('button');
        more.type = 'button';
        more.className = 'explorer-timeline__more';
        more.textContent = `${bucket.count - bucket.documents.length} more in ${bucket.label}`;
        more.addEventListener('click', () => {
          ctx.api.setFilter({});
          if (window.ExplorerShell) window.ExplorerShell.setMode('list');
        });
        list.appendChild(more);
      }

      group.appendChild(list);
      rail.appendChild(group);
    }

    scroller.appendChild(rail);

    if (timeline.undated) {
      const undated = document.createElement('div');
      undated.className = 'explorer-timeline__undated';
      undated.textContent = `${timeline.undated} ${timeline.undated === 1 ? 'document has' : 'documents have'} no date on this axis.`;
      scroller.appendChild(undated);
    }

    host.appendChild(scroller);
  }

  function updateSelection(ids) {
    if (!host) return;
    const selected = new Set(ids || []);
    for (const item of host.querySelectorAll('[data-id]')) {
      item.classList.toggle(Contract.CLASSES.selected, selected.has(Number(item.dataset.id)));
    }
  }

  function destroy() {
    host = null;
  }

  window.ExplorerViews = window.ExplorerViews || {};
  window.ExplorerViews.timeline = { id: 'timeline', mount, updateSelection, destroy };
})();
