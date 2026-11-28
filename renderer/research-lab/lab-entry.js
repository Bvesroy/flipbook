/* ============================================================================
   Research Lab — additive navigation and boot entry.

   Registers a NavRouter section and a sidebar item without modifying any
   pre-existing navigation file. Painting is self-sufficient: app.js and
   library.js also route the `research-lab` view here, and all three paths
   converge on the same mounted host.
   ========================================================================== */
(function (root, factory) {
  var api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) root.ResearchLab = api;
})(typeof window !== 'undefined' ? window : null, function () {
  'use strict';

  var state = { initialized: false, host: null, unsubEvent: null, unsubOpen: null, injected: false, lastActiveId: null };

  function bridge() { return (window.flipbook && window.flipbook.lab) || null; }

  function registerSection() {
    var section = {
      id: 'research-lab',
      label: 'Research Lab',
      icon: 'flask',
      view: 'research-lab',
      group: 'switcher',
      pinnable: true,
      activate: function () { if (window.ResearchLab) window.ResearchLab.activate(); }
    };
    try {
      if (window.Nav && typeof window.Nav.register === 'function') window.Nav.register(section);
      else if (window.NavRouter && typeof window.NavRouter.register === 'function') window.NavRouter.register(section);
    } catch (_) { /* navigation is optional in a bare DOM harness */ }
  }

  function injectSidebarItem() {
    if (state.injected || !document || !document.getElementById) return;
    var nav = document.getElementById('sidebarNav');
    if (!nav || nav.querySelector('[data-view="research-lab"]')) { state.injected = true; return; }
    var group = document.createElement('div');
    group.className = 'navgroup';
    group.id = 'researchLabGroup';
    var header = document.createElement('div');
    header.className = 'navgroup__header';
    header.appendChild(document.createTextNode('Research Lab'));
    group.appendChild(header);
    var button = document.createElement('button');
    button.className = 'navitem';
    button.type = 'button';
    button.dataset.view = 'research-lab';
    button.title = 'Autonomous research and intelligence laboratory';
    var icon = document.createElement('span');
    icon.className = 'navitem__icon';
    icon.setAttribute('data-icon', 'flask');
    button.appendChild(icon);
    var label = document.createElement('span');
    label.className = 'navitem__label';
    label.textContent = 'Research Lab';
    button.appendChild(label);
    group.appendChild(button);
    if (nav.appendChild) {
      var knowledge = document.getElementById('knowledgeGroup');
      if (knowledge && knowledge.nextSibling && nav.insertBefore) nav.insertBefore(group, knowledge.nextSibling);
      else nav.appendChild(group);
      state.injected = true;
    }
  }

  function watchSidebar() {
    injectSidebarItem();
    if (typeof MutationObserver !== 'function') return;
    var observer = new MutationObserver(function () { injectSidebarItem(); });
    var target = document.getElementById('sidebarNav') || document.body;
    if (target) observer.observe(target, { childList: true, subtree: true });
  }

  function unavailable(host) {
    while (host.firstChild) host.removeChild(host.firstChild);
    var box = document.createElement('div');
    box.className = 'rl-root rl-unavailable';
    var title = document.createElement('h2');
    title.textContent = 'Research Lab unavailable';
    var detail = document.createElement('p');
    detail.textContent = 'Its research services did not start in this session. The rest of Flipbook is unaffected.';
    box.appendChild(title);
    box.appendChild(detail);
    host.appendChild(box);
  }

  function paint() {
    var content = document.getElementById('content');
    if (!content) return;
    if (!bridge()) { unavailable(content); return; }
    if (!state.host || state.host.parentElement !== content) {
      while (content.firstChild) content.removeChild(content.firstChild);
      var host = document.createElement('div');
      host.className = 'rl-lab';
      content.appendChild(host);
      state.host = host;
      if (window.LabView && typeof window.LabView.mount === 'function') window.LabView.mount(host);
      else unavailable(host);
    } else if (window.LabView && typeof window.LabView.render === 'function') {
      window.LabView.render();
    }
    var title = document.getElementById('viewTitle');
    if (title) title.textContent = 'Research Lab';
    var subtitle = document.getElementById('viewSubtitle');
    if (subtitle) subtitle.textContent = 'Autonomous research and intelligence';
  }

  function activate() {
    if (window.Store && typeof window.Store.navigate === 'function') window.Store.navigate('research-lab');
    paint();
    if (window.Library && typeof window.Library.render === 'function' && window.Store && window.Store.state && window.Store.state.view === 'research-lab') {
      // Library.render routes research-lab back here; do not call it recursively
      // from activate — the refresh pipeline already does.
    }
  }

  function openProject(projectId) {
    if (!projectId) return;
    if (window.LabView && window.LabView.state) {
      window.LabView.state.host && (window.LabView.state.host.dataset.rlNotebook = 'notes');
      if (typeof window.LabView.setTab === 'function') window.LabView.setTab('notebook');
    }
    activate();
  }

  function subscribe() {
    var lab = bridge();
    if (!lab) return;
    if (!state.unsubEvent && typeof lab.onEvent === 'function') {
      state.unsubEvent = lab.onEvent(function (event) {
        var payload = event && event.payload ? event.payload : event;
        if (!payload) return;
        if (payload.sessionId && payload.sessionId !== state.lastActiveId) state.lastActiveId = payload.sessionId;
      });
    }
    if (!state.unsubOpen && typeof lab.onOpenDocument === 'function') {
      state.unsubOpen = lab.onOpenDocument(function (payload) {
        var documentId = payload && payload.documentId;
        if (documentId == null) return;
        if (typeof window.flipbook.openBook === 'function') {
          window.flipbook.openBook(documentId).catch(function () { /* reader will report its own error */ });
        }
      });
    }
  }

  function init() {
    if (state.initialized) return;
    state.initialized = true;
    registerSection();
    if (document.readyState === 'loading') {
      document.addEventListener('DOMContentLoaded', function () { watchSidebar(); subscribe(); paintIfActive(); }, { once: true });
    } else {
      watchSidebar();
      subscribe();
      paintIfActive();
    }
  }

  function paintIfActive() {
    if (window.Store && window.Store.state && window.Store.state.view === 'research-lab') paint();
  }

  function dispose() {
    if (state.unsubEvent) { try { state.unsubEvent(); } catch (_) {} state.unsubEvent = null; }
    if (state.unsubOpen) { try { state.unsubOpen(); } catch (_) {} state.unsubOpen = null; }
    if (window.LabView && typeof window.LabView.dispose === 'function') window.LabView.dispose();
    if (window.LabAgents && typeof window.LabAgents.dispose === 'function') window.LabAgents.dispose();
  }

  init();

  return {
    init: init,
    activate: activate,
    paint: paint,
    openProject: openProject,
    dispose: dispose,
    state: state
  };
});
