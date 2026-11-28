/* Discovery v2 barrel. Loading this file never mounts anything; call mount(). */
(function (root, factory) {
  const api = factory(root);
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) root.FDE = api;
})(typeof window !== 'undefined' ? window : (typeof globalThis !== 'undefined' ? globalThis : null), function (root) {
  'use strict';

  function load(path, globalGetter) {
    if (typeof require === 'function') {
      try { return require(path); } catch (err) {
        if (!err || err.code !== 'MODULE_NOT_FOUND') throw err;
      }
    }
    return globalGetter ? globalGetter() : {};
  }

  const state = load('./core/state.js', () => root && root.FDE && root.FDE.state);
  const bootstrap = load('./core/bootstrap.js', () => root && root.FDE && root.FDE.bootstrap);
  const standard = load('./views/standard-view.js', () => root && root.FDE && root.FDE.views);
  const resultCard = load('./components/result-card.js', () => root && root.FDE && root.FDE.components);
  const searchBar = load('./components/search-bar.js', () => root && root.FDE && root.FDE.components);
  const sourceFilter = load('./components/source-filter.js', () => root && root.FDE && root.FDE.components);
  const graphPanel = load('./components/graph-panel.js', () => root && root.FDE && root.FDE.components);

  const api = {
    version: '2.0.0',
    mount: bootstrap.mount,
    createBus: bootstrap.createBus,
    createState: state.createState,
    DEFAULT_DISCOVERY_STATE: state.DEFAULT_DISCOVERY_STATE,
    createStandardView: standard.createStandardView,
    createResultCard: resultCard.createResultCard,
    createSearchBar: searchBar.createSearchBar,
    createSourceFilter: sourceFilter.createSourceFilter,
    createGraphPanel: graphPanel.createGraphPanel
  };

  /* Sibling session owns graph/hybrid/view-switcher/visualizations. Resolve
     them lazily so this barrel loads before those files land. */
  function optional(path, name) {
    Object.defineProperty(api, name, {
      enumerable: true,
      configurable: true,
      get() {
        const moduleValue = load(path, null);
        const value = moduleValue[name] || (moduleValue.default && moduleValue.default[name]);
        if (!value) throw new Error('FDE.' + name + ' is not available yet');
        Object.defineProperty(api, name, { value, enumerable: true, configurable: true, writable: true });
        return value;
      }
    });
  }
  optional('./views/graph-view.js', 'createGraphView');
  optional('./views/hybrid-view.js', 'createHybridView');
  optional('./views/view-switcher.js', 'createViewSwitcher');
  optional('./visualizations/index.js', 'createVisualization');

  return api;
});
