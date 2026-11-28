/* Universal search bar: debounced input, suggestions, recent searches/history,
   filters, source selection, sorting, scope switch and advanced operators. */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) {
    root.FDE = root.FDE || {};
    root.FDE.components = root.FDE.components || {};
    root.FDE.components.createSearchBar = api.createSearchBar;
  }
})(typeof window !== 'undefined' ? window : (typeof globalThis !== 'undefined' ? globalThis : null), function () {
  'use strict';

  const SR_ONLY = 'position:absolute;width:1px;height:1px;padding:0;margin:-1px;overflow:hidden;clip:rect(0 0 0 0);clip-path:inset(50%);white-space:nowrap;border:0';
  let serial = 0;

  const SCOPES = [{ id: 'all', label: 'All' }, { id: 'external', label: 'External' }, { id: 'library', label: 'Library' }];
  const SORTS = [{ id: 'relevance', label: 'Relevance' }, { id: 'date', label: 'Newest' }, { id: 'citations', label: 'Most cited' }, { id: 'title', label: 'Title A–Z' }];
  const KINDS = ['', 'book', 'paper', 'article', 'dataset', 'code', 'webpage', 'document'];
  const AVAILABILITY = ['', 'open_access', 'preview', 'licensed', 'restricted'];

  function make(tag, className, text) {
    const el = document.createElement(tag);
    if (className) el.className = className;
    if (text !== undefined && text !== null) el.textContent = String(text);
    return el;
  }
  function clear(el) { while (el.firstChild) el.removeChild(el.firstChild); }
  function option(value, label) {
    const el = make('option', null, label);
    el.setAttribute('value', value);
    return el;
  }
  function asString(entry) { return typeof entry === 'string' ? entry : (entry && (entry.text || entry.query || entry.label)) || ''; }

  function createSearchBar(opts) {
    const options = opts || {};
    const state = options.state || null;
    const actions = options.actions || {};
    const ipc = options.ipc || (actions.ipc || null);
    const delay = Number.isFinite(options.debounceMs) ? Math.max(0, options.debounceMs) : 220;
    let view = (state && typeof state.get === 'function') ? state.get() : (options.initial || {});
    let focused = false;
    let suggestionsOpen = false;
    let filtersOpen = false;
    let advancedOpen = false;
    let timer = null;
    let requestId = 0;
    let destroyed = false;

    const uid = 'fde-search-' + (++serial);
    const suggestionsId = uid + '-suggestions';
    const filtersId = uid + '-filters';
    const advancedId = uid + '-advanced';

    const el = make('form', 'fde-search');
    el.setAttribute('role', 'search');
    el.setAttribute('aria-label', 'Search across sources and library');

    const live = make('div', 'fde-search__live');
    live.setAttribute('role', 'status');
    live.setAttribute('aria-live', 'polite');
    live.setAttribute('aria-atomic', 'true');
    live.setAttribute('style', SR_ONLY);
    el.appendChild(live);

    const row = make('div', 'fde-search__row');
    const input = make('input', 'fde-search__input');
    input.setAttribute('type', 'search');
    input.setAttribute('placeholder', 'Search books, papers, authors, topics…');
    input.setAttribute('aria-label', 'Discovery search');
    input.setAttribute('role', 'combobox');
    input.setAttribute('aria-autocomplete', 'list');
    input.setAttribute('aria-expanded', 'false');
    input.setAttribute('aria-controls', suggestionsId);
    input.setAttribute('autocomplete', 'off');
    input.setAttribute('spellcheck', 'false');
    row.appendChild(input);

    const scopes = make('div', 'fde-search__scopes');
    scopes.setAttribute('role', 'group');
    scopes.setAttribute('aria-label', 'Search scope');
    const scopeButtons = {};
    SCOPES.forEach((scope) => {
      const button = make('button', 'fde-search__scope', scope.label);
      button.setAttribute('type', 'button');
      button.setAttribute('data-fde-scope', scope.id);
      button.setAttribute('aria-pressed', 'false');
      scopeButtons[scope.id] = button;
      scopes.appendChild(button);
    });
    row.appendChild(scopes);

    const sourceSelect = make('select', 'fde-search__sources');
    sourceSelect.setAttribute('aria-label', 'Source');
    row.appendChild(sourceSelect);

    const sortSelect = make('select', 'fde-search__sort');
    sortSelect.setAttribute('aria-label', 'Sort results');
    SORTS.forEach((sort) => sortSelect.appendChild(option(sort.id, sort.label)));
    row.appendChild(sortSelect);

    const submitButton = make('button', 'fde-search__submit', 'Search');
    submitButton.setAttribute('type', 'submit');
    row.appendChild(submitButton);
    el.appendChild(row);

    const tools = make('div', 'fde-search__tools');
    const filterToggle = make('button', 'fde-search__toggle', 'Filters');
    filterToggle.setAttribute('type', 'button');
    filterToggle.setAttribute('aria-expanded', 'false');
    filterToggle.setAttribute('aria-controls', filtersId);
    const advancedToggle = make('button', 'fde-search__toggle', 'Advanced');
    advancedToggle.setAttribute('type', 'button');
    advancedToggle.setAttribute('aria-expanded', 'false');
    advancedToggle.setAttribute('aria-controls', advancedId);
    const clearButton = make('button', 'fde-search__toggle', 'Clear');
    clearButton.setAttribute('type', 'button');
    tools.appendChild(filterToggle);
    tools.appendChild(advancedToggle);
    tools.appendChild(clearButton);
    el.appendChild(tools);

    const filters = make('div', 'fde-search__panel');
    filters.setAttribute('id', filtersId);
    filters.setAttribute('data-fde-panel', 'filters');
    filters.setAttribute('hidden', 'hidden');
    const kindSelect = make('select', 'fde-search__field');
    kindSelect.setAttribute('aria-label', 'Document type');
    KINDS.forEach((kind) => kindSelect.appendChild(option(kind, kind ? kind.charAt(0).toUpperCase() + kind.slice(1) : 'Any type')));
    const yearFrom = make('input', 'fde-search__field');
    yearFrom.setAttribute('type', 'number');
    yearFrom.setAttribute('aria-label', 'Year from');
    yearFrom.setAttribute('placeholder', 'From year');
    const yearTo = make('input', 'fde-search__field');
    yearTo.setAttribute('type', 'number');
    yearTo.setAttribute('aria-label', 'Year to');
    yearTo.setAttribute('placeholder', 'To year');
    const oaLabel = make('label', 'fde-search__check');
    const oaCheck = make('input', null);
    oaCheck.setAttribute('type', 'checkbox');
    oaLabel.appendChild(oaCheck);
    oaLabel.appendChild(make('span', null, 'Open access only'));
    const availabilitySelect = make('select', 'fde-search__field');
    availabilitySelect.setAttribute('aria-label', 'Availability');
    AVAILABILITY.forEach((value) => availabilitySelect.appendChild(option(value, value ? value.replace(/_/g, ' ') : 'Any availability')));
    [kindSelect, yearFrom, yearTo, oaLabel, availabilitySelect].forEach((node) => filters.appendChild(node));
    el.appendChild(filters);

    const advanced = make('div', 'fde-search__panel');
    advanced.setAttribute('id', advancedId);
    advanced.setAttribute('data-fde-panel', 'advanced');
    advanced.setAttribute('hidden', 'hidden');
    const fields = {};
    [['exact', 'Exact phrase'], ['exclude', 'Exclude words'], ['site', 'Site'], ['author', 'Author']].forEach(([key, label]) => {
      const field = make('input', 'fde-search__field');
      field.setAttribute('type', 'text');
      field.setAttribute('aria-label', label);
      field.setAttribute('placeholder', label);
      fields[key] = field;
      advanced.appendChild(field);
    });
    advanced.appendChild(make('p', 'fde-search__hint', 'Operators: "exact phrase", -excluded, site:domain, author:name, year:2001…2024'));
    el.appendChild(advanced);

    const suggestions = make('ul', 'fde-search__suggestions');
    suggestions.setAttribute('id', suggestionsId);
    suggestions.setAttribute('role', 'listbox');
    suggestions.setAttribute('aria-label', 'Search suggestions');
    suggestions.setAttribute('hidden', 'hidden');
    el.appendChild(suggestions);

    function emit(name, payload) {
      if (actions && typeof actions.emit === 'function') actions.emit(name, payload);
    }
    function patchQuery(patch) {
      const query = (state && typeof state.select === 'function') ? (state.select((s) => s.query) || {}) : (view.query || {});
      const next = Object.assign({}, query, patch);
      if (state && typeof state.set === 'function') state.set({ query: next });
      else view.query = next;
      return next;
    }
    function currentQuery() {
      const query = (state && typeof state.select === 'function') ? (state.select((s) => s.query) || {}) : (view.query || {});
      const operators = Object.assign({}, query.operators || {});
      for (const key of Object.keys(fields)) {
        const value = fields[key].value.trim();
        if (value) operators[key] = key === 'exclude' ? value.split(/\s+/) : value;
      }
      return Object.assign({}, query, {
        text: input.value.trim(),
        operators,
        filters: Object.assign({}, query.filters || {}, {
          kind: kindSelect.value || undefined,
          yearFrom: yearFrom.value ? Number(yearFrom.value) : undefined,
          yearTo: yearTo.value ? Number(yearTo.value) : undefined,
          openAccess: oaCheck.checked ? true : undefined,
          availability: availabilitySelect.value || undefined
        }),
        sources: sourceSelect.value ? [sourceSelect.value] : [],
        sort: sortSelect.value || 'relevance'
      });
    }

    function submit() {
      const query = currentQuery();
      patchQuery({ text: query.text, operators: query.operators, filters: query.filters, sources: query.sources, sort: query.sort });
      closeSuggestions();
      live.textContent = 'Search submitted for ' + (query.text || 'all results') + '.';
      emit('search', query);
    }

    function renderSuggestions(items) {
      clear(suggestions);
      const list = (items || []).slice(0, 8).map(asString).filter(Boolean);
      if (!list.length) {
        closeSuggestions();
        live.textContent = 'No suggestions available.';
        return;
      }
      list.forEach((text, index) => {
        const item = make('li', 'fde-search__suggestion', text);
        item.setAttribute('id', suggestionsId + '-option-' + index);
        item.setAttribute('role', 'option');
        item.setAttribute('data-fde-suggestion', text);
        item.setAttribute('aria-selected', 'false');
        item.setAttribute('data-fde-index', String(index));
        suggestions.appendChild(item);
      });
      suggestions.removeAttribute('hidden');
      suggestionsOpen = true;
      input.setAttribute('aria-expanded', 'true');
      input.removeAttribute('aria-activedescendant');
      live.textContent = list.length + ' suggestion' + (list.length === 1 ? '' : 's') + ' available. Use the up and down arrow keys to browse, Enter to select, Escape to close.';
    }
    function closeSuggestions() {
      suggestions.setAttribute('hidden', 'hidden');
      suggestionsOpen = false;
      input.setAttribute('aria-expanded', 'false');
      input.removeAttribute('aria-activedescendant');
    }
    function suggestionItems() {
      const items = [];
      let node = suggestions.firstChild;
      while (node) { items.push(node); node = node.nextSibling; }
      return items;
    }
    function activeOption() {
      return suggestionItems().find((item) => item.getAttribute('aria-selected') === 'true') || null;
    }
    function setActiveOption(node) {
      suggestionItems().forEach((item) => {
        item.setAttribute('aria-selected', String(item === node));
        if (item === node) item.setAttribute('data-fde-active', 'true');
        else item.removeAttribute('data-fde-active');
      });
      if (node) {
        input.setAttribute('aria-activedescendant', node.id || '');
        if (typeof node.scrollIntoView === 'function') node.scrollIntoView({ block: 'nearest' });
      } else {
        input.removeAttribute('aria-activedescendant');
      }
    }
    function requestSuggestions() {
      requestId += 1;
      const id = requestId;
      const text = input.value.trim();
      const recent = ((view.recentSearches || []).concat(view.history || [])).map(asString).filter(Boolean);
      const local = text ? recent.filter((entry) => entry.toLowerCase().indexOf(text.toLowerCase()) !== -1) : recent;
      let provider = null;
      if (ipc && typeof ipc.suggestions === 'function') provider = () => ipc.suggestions(text);
      else if (typeof actions.suggest === 'function') provider = () => actions.suggest(text);
      if (!provider) { renderSuggestions(local); return; }
      Promise.resolve().then(provider).then((result) => {
        if (destroyed || id !== requestId) return;
        const remote = Array.isArray(result) ? result.map(asString) : ((result && Array.isArray(result.data)) ? result.data.map(asString) : []);
        const merged = [];
        remote.concat(local).forEach((entry) => { if (entry && merged.indexOf(entry) === -1) merged.push(entry); });
        renderSuggestions(merged);
      }, () => { if (!destroyed && id === requestId) renderSuggestions(local); });
    }

    function onInput() {
      patchQuery({ text: input.value });
      if (timer !== null && typeof clearTimeout === 'function') clearTimeout(timer);
      if (typeof setTimeout === 'function') timer = setTimeout(() => { timer = null; requestSuggestions(); }, delay);
      else requestSuggestions();
      emit('input', input.value);
    }
    function onKeyDown(event) {
      const key = event && event.key;
      if (key === 'Escape') {
        if (suggestionsOpen) {
          closeSuggestions();
          if (event && typeof event.preventDefault === 'function') event.preventDefault();
        }
        return;
      }
      if (key === 'Enter') {
        const selected = suggestionsOpen ? activeOption() : null;
        if (selected) { input.value = asSuggestion(selected); closeSuggestions(); }
        if (event && typeof event.preventDefault === 'function') event.preventDefault();
        submit();
        return;
      }
      if (key === 'ArrowDown' || key === 'ArrowUp') {
        const items = suggestionItems();
        if (!items.length) return;
        const current = items.findIndex((item) => item.getAttribute('aria-selected') === 'true');
        const next = key === 'ArrowDown'
          ? Math.min(items.length - 1, current + 1)
          : (current <= 0 ? items.length - 1 : current - 1);
        setActiveOption(items[next]);
        if (event && typeof event.preventDefault === 'function') event.preventDefault();
      }
    }
    function asSuggestion(node) {
      return node ? (node.getAttribute('data-fde-suggestion') || '') : '';
    }
    function onClick(event) {
      const target = event && event.target;
      if (!target || !target.getAttribute) return;
      const scope = target.getAttribute('data-fde-scope');
      if (scope) {
        patchQuery({ scope });
        emit('scope', scope);
        return;
      }
      const suggestion = target.getAttribute('data-fde-suggestion');
      if (suggestion) { input.value = suggestion; closeSuggestions(); submit(); }
    }
    function onSuggestionPointer(event) {
      if (targetHasSuggestion(event)) onClick(event);
    }
    function targetHasSuggestion(event) {
      return Boolean(event && event.target && event.target.getAttribute && event.target.getAttribute('data-fde-suggestion'));
    }
    function onFilterChange() {
      const query = currentQuery();
      patchQuery({ filters: query.filters, sort: query.sort, sources: query.sources });
      emit('filters', query.filters);
    }
    function onPanelToggle(which, button, panel) {
      const open = button.getAttribute('aria-expanded') !== 'true';
      button.setAttribute('aria-expanded', String(open));
      if (open) panel.removeAttribute('hidden'); else panel.setAttribute('hidden', 'hidden');
      if (which === 'advanced') advancedOpen = open; else filtersOpen = open;
    }
    function onFocus() {
      focused = true;
      if (!input.value.trim()) requestSuggestions();
    }
    function onBlur() { focused = false; }

    function update(next) {
      if (destroyed) return;
      view = Object.assign({}, view, next || {});
      const query = view.query || {};
      if (!focused && typeof input.value !== 'undefined') input.value = query.text || '';
      Object.keys(scopeButtons).forEach((id) => scopeButtons[id].setAttribute('aria-pressed', String((query.scope || 'all') === id)));
      sortSelect.value = query.sort || 'relevance';

      const sources = (view.sources || []).map((source) => (typeof source === 'string'
        ? { id: source, name: source } : { id: source.id, name: source.name || source.id }));
      clear(sourceSelect);
      sourceSelect.appendChild(option('', 'All sources'));
      sources.forEach((source) => sourceSelect.appendChild(option(source.id, source.name)));
      const selected = (query.sources || [])[0] || '';
      sourceSelect.value = selected;

      const f = query.filters || {};
      kindSelect.value = f.kind || '';
      yearFrom.value = f.yearFrom == null ? '' : String(f.yearFrom);
      yearTo.value = f.yearTo == null ? '' : String(f.yearTo);
      oaCheck.checked = Boolean(f.openAccess);
      availabilitySelect.value = f.availability || '';
      const operators = query.operators || {};
      Object.keys(fields).forEach((key) => {
        const value = operators[key];
        fields[key].value = Array.isArray(value) ? value.join(' ') : (value || '');
      });
      if (suggestionsOpen) requestSuggestions();
    }

    input.addEventListener('input', onInput);
    input.addEventListener('keydown', onKeyDown);
    input.addEventListener('focus', onFocus);
    input.addEventListener('blur', onBlur);
    el.addEventListener('submit', (event) => { if (event && typeof event.preventDefault === 'function') event.preventDefault(); submit(); });
    el.addEventListener('click', onClick);
    suggestions.addEventListener('click', onSuggestionPointer);
    sourceSelect.addEventListener('change', onFilterChange);
    sortSelect.addEventListener('change', onFilterChange);
    filters.addEventListener('change', onFilterChange);
    filterToggle.addEventListener('click', () => onPanelToggle('filters', filterToggle, filters));
    advancedToggle.addEventListener('click', () => onPanelToggle('advanced', advancedToggle, advanced));
    clearButton.addEventListener('click', () => {
      input.value = '';
      patchQuery({ text: '', operators: {} });
      closeSuggestions();
      live.textContent = 'Search cleared.';
      emit('clear', null);
    });

    update(view);

    return {
      el,
      update,
      getValue() { return input.value; },
      setValue(text) { input.value = String(text || ''); patchQuery({ text: input.value }); },
      focus() { if (typeof input.focus === 'function') input.focus(); },
      destroy() {
        destroyed = true;
        if (timer !== null && typeof clearTimeout === 'function') clearTimeout(timer);
        requestId += 1;
        clear(suggestions);
        clear(el);
      }
    };
  }

  return { createSearchBar, SCOPES, SORTS };
});
