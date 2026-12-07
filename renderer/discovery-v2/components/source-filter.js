/* Compact multi-source selector. Sources are supplied by the injected state;
   supports ordering by activity/category, count badges, active highlight,
   search filtering, and collapse toggle when many sources exist. */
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

  const COLLAPSE_THRESHOLD = 8;
  const CATEGORY_ORDER = {
    academic: 0,
    scientific: 0,
    wikipedia: 1,
    encyclopedia: 1,
    reference: 1,
    books: 2,
    library: 3,
    local: 3,
    general: 4,
    web: 4,
    news: 5
  };

  function make(tag, className, text) {
    const el = document.createElement(tag);
    if (className) el.className = className;
    if (text !== undefined && text !== null) el.textContent = String(text);
    return el;
  }
  function clear(el) { while (el.firstChild) el.removeChild(el.firstChild); }
  function normalize(source) {
    if (typeof source === 'string') return { id: source, name: source, category: 'general', enabled: true };
    const s = source || {};
    return {
      id: s.id || s.name,
      name: s.name || s.id || 'Unknown',
      category: s.category || 'general',
      count: s.count,
      enabled: s.enabled !== false,
      availabilityNote: s.availabilityNote || null
    };
  }
  function closestAttr(target, rootEl, attr) {
    let node = target;
    while (node && node !== rootEl) {
      if (node.getAttribute) {
        const val = node.getAttribute(attr);
        if (val !== null) return { el: node, value: val };
      }
      node = node.parentNode;
    }
    return null;
  }
  function removeAttr(node, attr) {
    if (node && typeof node.removeAttribute === 'function') node.removeAttribute(attr);
    else if (node && attr === 'hidden') node.hidden = false;
  }

  function createSourceFilter(opts) {
    const options = opts || {};
    const state = options.state || null;
    const actions = options.actions || {};
    let sources = (options.sources || []).map(normalize);
    let selected = (options.selected || []).slice();
    let filterText = '';
    let expanded = false;
    let destroyed = false;

    const el = make('div', 'fde-sources');
    const head = make('div', 'fde-sources__head');
    const titleWrap = make('div', 'fde-sources__title-wrap');
    const title = make('span', 'fde-sources__title', 'Sources');
    const all = make('button', 'fde-sources__all', 'All sources');
    all.setAttribute('type', 'button');
    all.setAttribute('data-fde-source-all', '');
    titleWrap.appendChild(title);
    titleWrap.appendChild(all);

    const controls = make('div', 'fde-sources__controls');
    const filterInput = make('input', 'fde-sources__filter-input');
    filterInput.setAttribute('type', 'search');
    filterInput.setAttribute('placeholder', 'Filter sources…');
    filterInput.setAttribute('aria-label', 'Filter source list');
    filterInput.setAttribute('hidden', 'hidden');

    const toggleBtn = make('button', 'fde-sources__toggle', 'Show all');
    toggleBtn.setAttribute('type', 'button');
    toggleBtn.setAttribute('data-fde-sources-toggle', 'true');
    toggleBtn.setAttribute('aria-expanded', 'false');
    toggleBtn.setAttribute('hidden', 'hidden');

    controls.appendChild(filterInput);
    controls.appendChild(toggleBtn);
    head.appendChild(titleWrap);
    head.appendChild(controls);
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
      if (actions && typeof actions.setSources === 'function') actions.setSources(selected);
      if (actions && typeof actions.emit === 'function') actions.emit('sourcesChanged', selected);
      render();
    }

    function orderedSources() {
      const needle = filterText.trim().toLowerCase();
      const filtered = needle
        ? sources.filter((s) => s.name.toLowerCase().includes(needle) || s.category.toLowerCase().includes(needle) || String(s.id).toLowerCase().includes(needle))
        : sources.slice();
      filtered.sort((a, b) => {
        const aSel = selected.indexOf(a.id) !== -1 ? 1 : 0;
        const bSel = selected.indexOf(b.id) !== -1 ? 1 : 0;
        if (aSel !== bSel) return bSel - aSel;
        const aHas = Number.isFinite(a.count) && a.count > 0 ? 1 : 0;
        const bHas = Number.isFinite(b.count) && b.count > 0 ? 1 : 0;
        if (aHas !== bHas) return bHas - aHas;
        if (aHas && bHas && a.count !== b.count) return b.count - a.count;
        if (a.enabled !== b.enabled) return a.enabled ? -1 : 1;
        const ca = CATEGORY_ORDER[String(a.category || '').toLowerCase()] ?? 9;
        const cb = CATEGORY_ORDER[String(b.category || '').toLowerCase()] ?? 9;
        if (ca !== cb) return ca - cb;
        return a.name.localeCompare(b.name);
      });
      return filtered;
    }

    function render() {
      clear(list);
      all.setAttribute('aria-pressed', String(selected.length === 0));
      all.className = 'fde-sources__all' + (selected.length === 0 ? ' is-active' : '');

      const many = sources.length > COLLAPSE_THRESHOLD;
      if (many) {
        removeAttr(filterInput, 'hidden');
        removeAttr(toggleBtn, 'hidden');
      } else {
        filterInput.setAttribute('hidden', 'hidden');
        toggleBtn.setAttribute('hidden', 'hidden');
      }

      if (!sources.length) {
        list.appendChild(make('p', 'fde-sources__empty', 'No sources reported yet.'));
        return;
      }

      const ordered = orderedSources();
      const visible = (!expanded && !filterText.trim() && ordered.length > COLLAPSE_THRESHOLD)
        ? ordered.slice(0, COLLAPSE_THRESHOLD)
        : ordered;

      if (many) {
        const hiddenCount = Math.max(0, ordered.length - COLLAPSE_THRESHOLD);
        toggleBtn.setAttribute('aria-expanded', String(expanded));
        toggleBtn.textContent = expanded ? 'Collapse' : ('+' + hiddenCount + ' more');
        if (filterText.trim() || hiddenCount === 0) toggleBtn.setAttribute('hidden', 'hidden');
      }

      if (!visible.length) {
        list.appendChild(make('p', 'fde-sources__empty', 'No matching sources.'));
        return;
      }

      visible.forEach((source) => {
        const isActive = selected.indexOf(source.id) !== -1;
        const button = make('button', 'fde-sources__item' + (isActive ? ' is-active' : '') + (!source.enabled ? ' is-disabled-source' : ''));
        button.setAttribute('type', 'button');
        button.setAttribute('data-fde-source', source.id);
        button.setAttribute('data-fde-category', String(source.category || 'general').toLowerCase());
        button.setAttribute('aria-pressed', String(isActive));
        const tip = source.availabilityNote ? (source.category + ' — ' + source.availabilityNote) : source.category;
        button.setAttribute('title', tip);
        button.setAttribute('aria-label', source.name + (Number.isFinite(source.count) ? ', ' + source.count + ' results' : '') + ', ' + source.category);
        button.appendChild(make('span', 'fde-sources__name', source.name));
        if (Number.isFinite(source.count)) button.appendChild(make('span', 'fde-sources__count', String(source.count)));
        list.appendChild(button);
      });
    }

    function onClick(event) {
      const target = event && event.target;
      if (!target) return;
      if (closestAttr(target, el, 'data-fde-source-all')) {
        selected = [];
        emitSelection();
        return;
      }
      if (closestAttr(target, el, 'data-fde-sources-toggle')) {
        expanded = !expanded;
        render();
        return;
      }
      const sourceHit = closestAttr(target, el, 'data-fde-source');
      if (!sourceHit || !sourceHit.value) return;
      const id = sourceHit.value;
      selected = selected.indexOf(id) === -1 ? selected.concat([id]) : selected.filter((entry) => entry !== id);
      emitSelection();
    }

    function onFilterInput() {
      filterText = filterInput.value || '';
      render();
    }

    el.addEventListener('click', onClick);
    filterInput.addEventListener('input', onFilterInput);
    render();

    return {
      el,
      update(nextSources, nextSelected) {
        if (destroyed) return;
        if (Array.isArray(nextSources)) sources = nextSources.map(normalize);
        if (Array.isArray(nextSelected)) selected = nextSelected.slice();
        render();
      },
      destroy() {
        destroyed = true;
        el.removeEventListener('click', onClick);
        filterInput.removeEventListener('input', onFilterInput);
        clear(list);
      }
    };
  }

  return { createSourceFilter };
});
