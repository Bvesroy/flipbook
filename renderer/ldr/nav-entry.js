/* ============================================================================
   renderer/ldr/nav-entry.js
   Sidebar entry for Local Deep Research. Additive only: one .navitem button,
   no view-state mutation, no styling changes to reader or Leon Vasari code.
   ========================================================================== */
(() => {
  'use strict';

  const VIEW = 'ldr';
  const TITLE = 'Local Deep Research — search 12 sources, run research, chat';
  const LABEL = 'Local Deep Research';
  const ICON = 'flask';

  let insertionObserver = null;
  let domReadyBound = false;
  let pendingOpen = false;
  let waitTimer = null;
  let waitDeadline = 0;

  function ldrReady() {
    return !!(window.LDR && typeof window.LDR.open === 'function');
  }

  function stopWatching() {
    if (insertionObserver) {
      try { insertionObserver.disconnect(); } catch (_) { /* best effort */ }
      insertionObserver = null;
    }
  }

  function markInstalled(value) {
    if (window.LDR_NAV) window.LDR_NAV.installed = !!value;
  }

  function hydrate(button) {
    if (window.Icons && typeof window.Icons.hydrate === 'function') {
      try { window.Icons.hydrate(button); } catch (_) { /* icons are cosmetic */ }
    }
  }

  function clearActive() {
    const all = document.querySelectorAll('.navitem[data-view="' + VIEW + '"]');
    for (const el of all) el.classList.remove('is-active');
  }

  function openLdr() {
    if (ldrReady()) {
      pendingOpen = false;
      if (waitTimer) { clearTimeout(waitTimer); waitTimer = null; }
      try { window.LDR.open(); } catch (_) { /* host not mounted yet */ }
      return;
    }
    if (pendingOpen) return;
    pendingOpen = true;
    waitDeadline = Date.now() + 3000;
    const tick = () => {
      if (!pendingOpen) return;
      if (ldrReady()) { openLdr(); return; }
      if (Date.now() >= waitDeadline) { pendingOpen = false; waitTimer = null; return; }
      waitTimer = setTimeout(tick, 50);
    };
    waitTimer = setTimeout(tick, 50);
    if (document.readyState === 'loading' && !domReadyBound) {
      domReadyBound = true;
      document.addEventListener('DOMContentLoaded', () => { if (pendingOpen) openLdr(); }, { once: true });
    }
  }

  function onClick(event) {
    if (event) {
      if (typeof event.preventDefault === 'function') event.preventDefault();
      if (typeof event.stopPropagation === 'function') event.stopPropagation();
      if (typeof event.stopImmediatePropagation === 'function') event.stopImmediatePropagation();
    }
    if (window.UnifiedDiscovery && typeof window.UnifiedDiscovery.deactivate === 'function') {
      try { window.UnifiedDiscovery.deactivate(); } catch (_) { /* best effort */ }
    }
    const button = (event && event.currentTarget) ||
      document.querySelector('.navitem[data-view="' + VIEW + '"]');
    if (button) {
      const active = document.querySelectorAll('.navitem.is-active');
      for (const el of active) { if (el !== button) el.classList.remove('is-active'); }
      button.classList.add('is-active');
    }
    const engine = button && button.dataset ? button.dataset.ldrEngine : null;
    if (engine && window.LDR && typeof window.LDR.openEngine === 'function') {
      try { window.LDR.openEngine(engine); return; } catch (_) { /* fall through */ }
    }
    openLdr();
  }

  function makeButton() {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'navitem';
    button.dataset.view = VIEW;
    button.title = TITLE;

    const icon = document.createElement('span');
    icon.className = 'navitem__icon';
    icon.dataset.icon = ICON;

    const label = document.createElement('span');
    label.className = 'navitem__label';
    label.textContent = LABEL;

    button.append(icon, label);
    button.addEventListener('click', onClick);
    return button;
  }

  function insert(button, nav) {
    // Prefer an above-the-fold home. The discovery group sits near the bottom
    // of a scrolling sidebar (y~900 on a 1000px window), where the new entry
    // was effectively invisible. Putting it after Analytics (y~560) makes it
    // discoverable without scrolling.
    const insightAnchor = document.querySelector('.navitem[data-view="analytics"]');
    if (insightAnchor && insightAnchor.parentNode) {
      insightAnchor.parentNode.insertBefore(button, insightAnchor.nextSibling);
      return true;
    }
    const group = (nav && nav.querySelector('#discoveryGroup')) ||
      document.getElementById('discoveryGroup');
    if (group) {
      const entries = group.querySelectorAll('[data-view="discovery"]');
      const last = entries.length ? entries[entries.length - 1] : null;
      if (last && last.parentNode === group) group.insertBefore(button, last.nextSibling);
      else group.appendChild(button);
      return true;
    }
    const entries = document.querySelectorAll('[data-view="discovery"]');
    if (entries.length) {
      const last = entries[entries.length - 1];
      const host = last.closest('.navgroup') || last.parentNode;
      if (host) { host.insertBefore(button, last.nextSibling); return true; }
    }
    const target = nav ||
      document.getElementById('sidebarNav') ||
      document.querySelector('.sidebar__scroll') ||
      document.querySelector('nav.sidebar__scroll');
    if (!target) return false;
    target.appendChild(button);
    return true;
  }

  function bindDomReady() {
    if (domReadyBound) return;
    domReadyBound = true;
    document.addEventListener('DOMContentLoaded', () => {
      install();
      if (pendingOpen) openLdr();
    }, { once: true });
  }

  function watch() {
    if (typeof MutationObserver === 'undefined') { bindDomReady(); return; }
    if (insertionObserver) return;
    insertionObserver = new MutationObserver(() => {
      if (install()) stopWatching();
    });
    insertionObserver.observe(document.documentElement || document, {
      childList: true,
      subtree: true
    });
    bindDomReady();
  }

  function install() {
    if (document.querySelector('[data-view="' + VIEW + '"]')) {
      stopWatching();
      markInstalled(true);
      return true;
    }
    const nav = document.getElementById('sidebarNav') ||
      document.querySelector('.sidebar__scroll') ||
      document.querySelector('nav.sidebar__scroll');
    if (!nav || !document.body) { watch(); return false; }
    const button = makeButton();
    if (!insert(button, nav)) { watch(); return false; }
    hydrate(button);
    stopWatching();
    markInstalled(true);
    return true;
  }

  // Delegated handler: covers the static per-engine buttons in index.html as
  // well as the dynamically inserted Local Deep Research entry.
  document.addEventListener('click', (event) => {
    const target = event && event.target;
    if (!target || !target.closest) return;
    const engineItem = target.closest('.navitem[data-ldr-engine]');
    if (engineItem) {
      if (typeof event.preventDefault === 'function') event.preventDefault();
      if (typeof event.stopPropagation === 'function') event.stopPropagation();
      if (typeof event.stopImmediatePropagation === 'function') event.stopImmediatePropagation();
      const active = document.querySelectorAll('.navitem.is-active');
      for (const el of active) { if (el !== engineItem) el.classList.remove('is-active'); }
      engineItem.classList.add('is-active');
      const id = engineItem.dataset.ldrEngine;
      if (window.LDR && typeof window.LDR.openEngine === 'function') {
        try { window.LDR.openEngine(id); } catch (_) { /* ignore */ }
      }
      return;
    }
    const item = target.closest('.navitem');
    if (item && item.dataset.view !== VIEW) clearActive();
  }, true);
  document.addEventListener('keydown', (event) => {
    if (event && event.key === 'Escape') clearActive();
  });

  window.LDR_NAV = { install, installed: false };

  bindDomReady();
  install();
})();
