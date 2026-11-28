/* Contextual node inspection panel. Accepts a graph node (contract section 6)
   or a UnifiedDocument; every section is data-driven and empty states are
   explicit instead of fabricated. */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) {
    root.FDE = root.FDE || {};
    root.FDE.components = root.FDE.components || {};
    root.FDE.components.createGraphPanel = api.createGraphPanel;
  }
})(typeof window !== 'undefined' ? window : (typeof globalThis !== 'undefined' ? globalThis : null), function () {
  'use strict';

  const SR_ONLY = 'position:absolute;width:1px;height:1px;padding:0;margin:-1px;overflow:hidden;clip:rect(0 0 0 0);clip-path:inset(50%);white-space:nowrap;border:0';
  let serial = 0;

  const SECTIONS = [
    ['topics', 'Related topics'],
    ['books', 'Related books'],
    ['papers', 'Related papers'],
    ['authors', 'Authors'],
    ['references', 'References'],
    ['externalSources', 'External sources'],
    ['collections', 'Collections']
  ];

  function make(tag, className, text) {
    const el = document.createElement(tag);
    if (className) el.className = className;
    if (text !== undefined && text !== null) el.textContent = String(text);
    return el;
  }
  function clear(el) { while (el.firstChild) el.removeChild(el.firstChild); }
  function textOf(item) {
    if (typeof item === 'string') return item;
    if (!item) return '';
    return item.name || item.label || item.title || item.id || '';
  }
  function normalize(input) {
    if (!input || typeof input !== 'object') return null;
    const props = input.props || {};
    const isDoc = typeof input.sourceName === 'string' || Array.isArray(input.authors);
    const related = Object.assign({}, props.related || {}, input.related || {});
    if (isDoc) {
      (input.entities || []).forEach((entity) => {
        const key = entity && entity.type === 'author' ? 'authors' : 'topics';
        related[key] = (related[key] || []).concat([entity]);
      });
      related.topics = (related.topics || []).concat(input.keywords || input.subjects || []);
      related.authors = (related.authors || []).concat(input.authors || []);
      related.references = (related.references || []).concat(input.references || []);
      if (input.sourceUrl || input.url) related.externalSources = (related.externalSources || []).concat([input.sourceUrl || input.url]);
    }
    return {
      id: input.id || null,
      kind: input.kind || (isDoc ? 'document' : 'topic'),
      label: input.label || input.title || 'Untitled node',
      source: input.sourceName || input.source || null,
      description: input.description || input.abstract || input.evidence || null,
      related,
      concepts: related.concepts || input.concepts || []
    };
  }

  function createGraphPanel(opts) {
    const options = opts || {};
    const actions = options.actions || {};
    let node = null;
    let expanded = false;
    let destroyed = false;
    const el = make('aside', 'fde-panel');
    el.setAttribute('aria-label', 'Context inspector');
    const live = make('div', 'fde-panel__live');
    live.setAttribute('role', 'status');
    live.setAttribute('aria-live', 'polite');
    live.setAttribute('aria-atomic', 'true');
    live.setAttribute('style', SR_ONLY);
    el.appendChild(live);
    const body = make('div', 'fde-panel__body');
    el.appendChild(body);

    function emit(name, payload) {
      if (actions && typeof actions.emit === 'function') actions.emit(name, payload);
    }
    function heading(text) { return make('h3', 'fde-panel__section-title', text); }
    function renderRow(parent, item, key) {
      const label = textOf(item);
      if (!label) return;
      const row = make('button', 'fde-panel__row', label);
      row.setAttribute('type', 'button');
      row.setAttribute('data-fde-target', label);
      row.setAttribute('data-fde-target-key', key);
      if (item && item.source) row.setAttribute('title', String(item.source));
      parent.appendChild(row);
    }
    function render() {
      clear(body);
      if (!node) {
        body.appendChild(make('p', 'fde-panel__empty', 'Select a result or graph node to inspect its context.'));
        return;
      }
      live.textContent = 'Inspecting ' + node.label + '.';
      const head = make('div', 'fde-panel__head');
      head.appendChild(make('span', 'fde-panel__kind', node.kind));
      head.appendChild(make('h2', 'fde-panel__title', node.label));
      if (node.source) head.appendChild(make('p', 'fde-panel__source', 'Source: ' + node.source));
      body.appendChild(head);
      if (node.description) body.appendChild(make('p', 'fde-panel__description', node.description));

      SECTIONS.forEach(([key, label]) => {
        const items = node.related[key] || [];
        if (!Array.isArray(items) || !items.length) return;
        const section = make('section', 'fde-panel__section');
        section.appendChild(heading(label));
        items.slice(0, 12).forEach((item) => renderRow(section, item, key));
        if (items.length > 12) section.appendChild(make('p', 'fde-panel__more-count', '+' + (items.length - 12) + ' more'));
        body.appendChild(section);
      });

      const concepts = Array.isArray(node.concepts) ? node.concepts.map(textOf).filter(Boolean) : [];
      if (concepts.length || (node.related && Array.isArray(node.related.concepts))) {
        const conceptSection = make('section', 'fde-panel__section');
        const conceptsId = 'fde-panel-concepts-' + (++serial);
        const toggle = make('button', 'fde-panel__expand', expanded ? 'Hide related concepts' : 'Expand related concepts');
        toggle.setAttribute('type', 'button');
        toggle.setAttribute('data-fde-panel-action', 'expandConcept');
        toggle.setAttribute('aria-expanded', String(expanded));
        toggle.setAttribute('aria-controls', conceptsId);
        conceptSection.appendChild(toggle);
        if (expanded) {
          const list = make('div', 'fde-panel__concepts');
          list.setAttribute('id', conceptsId);
          (concepts.length ? concepts : node.related.concepts.map(textOf).filter(Boolean)).forEach((text) => {
            const chip = make('button', 'fde-panel__chip', text);
            chip.setAttribute('type', 'button');
            chip.setAttribute('data-fde-target', text);
            chip.setAttribute('data-fde-target-key', 'concepts');
            list.appendChild(chip);
          });
          conceptSection.appendChild(list);
        }
        body.appendChild(conceptSection);
      }

      const actionsBar = make('div', 'fde-panel__actions');
      actionsBar.setAttribute('role', 'group');
      actionsBar.setAttribute('aria-label', 'Node actions');
      [['exploreConnections', 'Explore connections'], ['findSimilar', 'Find similar'], ['readOnline', 'Open source'], ['expandConcept', 'Expand related concepts']]
        .forEach(([id, label]) => {
          const button = make('button', 'fde-panel__action', label);
          button.setAttribute('type', 'button');
          button.setAttribute('data-fde-panel-action', id);
          if (id === 'readOnline' && !(node.related.externalSources || []).length && !node.source) {
            button.setAttribute('disabled', 'disabled');
            button.setAttribute('title', 'No source link reported.');
            button.setAttribute('aria-label', 'Open source. Unavailable: no source link reported.');
          }
          actionsBar.appendChild(button);
        });
      body.appendChild(actionsBar);
    }

    function onClick(event) {
      const target = event && event.target;
      if (!target || !target.getAttribute) return;
      if (target.disabled === true || target.getAttribute('disabled') !== null) return;
      const panelAction = target.getAttribute('data-fde-panel-action');
      if (panelAction) {
        if (panelAction === 'expandConcept') {
          expanded = !expanded;
          emit('expandConcept', node);
          render();
        } else {
          emit(panelAction, node);
        }
        return;
      }
      const label = target.getAttribute('data-fde-target');
      if (label) emit('selectNode', { label, key: target.getAttribute('data-fde-target-key'), from: node });
    }
    el.addEventListener('click', onClick);
    render();

    return {
      el,
      update(next) {
        if (destroyed) return;
        node = normalize(next && (next.node || next.document || next.doc || next));
        render();
      },
      destroy() { destroyed = true; el.removeEventListener('click', onClick); clear(body); }
    };
  }

  return { createGraphPanel, normalize };
});
