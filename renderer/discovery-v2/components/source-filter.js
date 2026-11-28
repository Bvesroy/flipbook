/* Compact multi-source selector. Sources are supplied by the injected state;
   selection is emitted, never mutated in place. */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) {
    root.FDE = root.FDE || {};
    root.FDE.components = root.FDE.components || {};
    root.FDE.components.createSourceFilter = api.createSourceFilter;
  }
})(typeof window !== 'undefined' ? window : (typeof globalThis !== 'undefined' ? globalThis : null), function () {
  'use strict';

  function make(tag, className, text) {
    const el = document.createElement(tag);
    if (className) el.className = className;
    if (text !== undefined && text !== null) el.textContent = String(text);
    return el;
  }
  function clear(el) { while (el.firstChild) el.removeChild(el.firstChild); }
  function normalize(source) {
    return typeof source === 'string'
      ? { id: source, name: source, category: 'general' }
      : { id: source && (source.id || source.name), name: (source && (source.name || source.id)) || 'Unknown', category: (source && source.category) || 'general', count: source && source.count };
  }

  function createSourceFilter(opts) {
    const options = opts || {};
    const state = options.state || null;
    const actions = options.actions || {};
    let sources = (options.sources || []).map(normalize);
    let selected = (options.selected || []).slice();
    let destroyed = false;
    const el = make('div', 'fde-sources');
    const head = make('div', 'fde-sources__head');
    const title = make('span', 'fde-sources__title', 'Sources');
    const all = make('button', 'fde-sources__all', 'All sources');
    all.setAttribute('type', 'button');
    all.setAttribute('data-fde-source-all', '');
    head.appendChild(title);
    head.appendChild(all);
    el.appendChild(head);
    const list = make('div', 'fde-sources__list');
    list.setAttribute('role', 'group');
    list.setAttribute('aria-label', 'Filter by source');
    el.appendChild(list);

    function emitSelection() {
      selected = selected.slice();
      if (state && typeof state.set === 'function') {
        const query = (typeof state.select === 'function' ? state.select((s) => s.query) : null) || {};
        state.set({ query: Object.assign({}, query, { sources: selected }) });
      }
      if (actions && typeof actions.emit === 'function') actions.emit('sourcesChanged', selected);
      render();
    }
    function render() {
      clear(list);
      all.setAttribute('aria-pressed', String(selected.length === 0));
      if (!sources.length) {
        list.appendChild(make('p', 'fde-sources__empty', 'No sources reported yet.'));
        return;
      }
      sources.forEach((source) => {
        const button = make('button', 'fde-sources__item', source.name);
        button.setAttribute('type', 'button');
        button.setAttribute('data-fde-source', source.id);
        button.setAttribute('aria-pressed', String(selected.indexOf(source.id) !== -1));
        button.setAttribute('title', source.category);
        button.setAttribute('aria-label', source.name + (Number.isFinite(source.count) ? ', ' + source.count + ' results' : '') + ', ' + source.category);
        if (Number.isFinite(source.count)) button.appendChild(make('span', 'fde-sources__count', String(source.count)));
        list.appendChild(button);
      });
    }
    function onClick(event) {
      const target = event && event.target;
      if (!target || !target.getAttribute) return;
      const allAttr = target.getAttribute('data-fde-source-all');
      if (allAttr !== null) { selected = []; emitSelection(); return; }
      const id = target.getAttribute('data-fde-source');
      if (!id) return;
      selected = selected.indexOf(id) === -1 ? selected.concat([id]) : selected.filter((entry) => entry !== id);
      emitSelection();
    }
    el.addEventListener('click', onClick);
    render();

    return {
      el,
      update(nextSources, nextSelected) {
        if (destroyed) return;
        if (Array.isArray(nextSources)) sources = nextSources.map(normalize);
        if (Array.isArray(nextSelected)) selected = nextSelected.slice();
        render();
      },
      destroy() { destroyed = true; el.removeEventListener('click', onClick); clear(list); }
    };
  }

  return { createSourceFilter };
});
