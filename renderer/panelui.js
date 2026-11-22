/* ============================================================================
   PanelUI Component Runtime Adapter (from npx create-panelui-app)
   Physics-driven animations, tactile press handling, and spring transitions.
   ========================================================================== */
(function (root, factory) {
  'use strict';
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) {
    root.PanelUI = api;
    if (typeof document !== 'undefined') {
      // Auto-initialize when DOM is ready in browser / renderer
      if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', () => api.init());
      } else {
        api.init();
      }
    }
  }
})(typeof window !== 'undefined' ? window : globalThis, function () {
  'use strict';

  // PanelUI Spring Constants (matching Reanimated 4 & Uniwind in PanelUI)
  const SPRING_CONFIG = Object.freeze({
    stiffness: 300,
    damping: 20,
    mass: 0.4,
    pressScale: 0.97,
    pressScaleIcon: 0.94,
    pressScaleCard: 0.985,
    pressDuration: 80,
    switchDuration: 220
  });

  let initialized = false;

  /**
   * Initializes interactive tactile press states and spring handlers
   * across buttons, tabs, switches, and cards.
   */
  function init() {
    if (initialized) return;
    initialized = true;

    // Attach delegated press handlers for rapid 60fps micro-interactions
    document.addEventListener('pointerdown', handlePointerDown, { passive: true });
    document.addEventListener('pointerup', handlePointerUp, { passive: true });
    document.addEventListener('pointercancel', handlePointerUp, { passive: true });

    // Patch or enhance global toast if present
    enhanceToastSystem();

    // Auto-update sliding pills on segmented controls
    initSegmentedPillTracking();
  }

  function initSegmentedPillTracking() {
    function updatePills() {
      document.querySelectorAll('.segmented, .set-segmented').forEach((group) => {
        let pill = group.querySelector(':scope > .segmented__pill, :scope > .set-segmented__pill');
        if (!pill) {
          pill = document.createElement('div');
          pill.className = group.classList.contains('set-segmented') ? 'set-segmented__pill' : 'segmented__pill';
          pill.setAttribute('aria-hidden', 'true');
          group.prepend(pill);
        }

        const activeBtn = group.querySelector('.segmented__btn.is-active, .set-seg-btn.is-active');
        if (activeBtn) {
          const groupRect = group.getBoundingClientRect();
          const btnRect = activeBtn.getBoundingClientRect();
          if (btnRect.width > 0) {
            const left = btnRect.left - groupRect.left;
            pill.style.transform = `translate3d(${left}px, 0, 0)`;
            pill.style.width = `${btnRect.width}px`;
            pill.style.opacity = '1';
          }
        } else {
          pill.style.opacity = '0';
        }
      });
    }

    updatePills();
    const observer = new MutationObserver(updatePills);
    observer.observe(document.body, { attributes: true, subtree: true, attributeFilter: ['class'] });
    window.addEventListener('resize', updatePills, { passive: true });
    window.addEventListener('pointerup', () => requestAnimationFrame(updatePills), { passive: true });
  }

  function handlePointerDown(e) {
    const target = e.target.closest?.(
      '.btn, .iconbtn, .tb-btn, .set-btn, .set-seg-btn, .modal__btn, .panelui-pressable'
    );
    if (!target || target.disabled || target.getAttribute('aria-disabled') === 'true') return;

    target.dataset.paneluiPressed = 'true';
  }

  function handlePointerUp() {
    const pressedElements = document.querySelectorAll('[data-panelui-pressed="true"]');
    pressedElements.forEach((el) => {
      delete el.dataset.paneluiPressed;
    });
  }

  /**
   * Enhanced PanelUI Toast with fluid entrance and auto-dismiss
   */
  function toast(message, options = {}) {
    if (typeof document === 'undefined') return;

    let stack = document.getElementById('toastStack') || document.querySelector('.toast-stack');
    if (!stack) {
      stack = document.createElement('div');
      stack.id = 'toastStack';
      stack.className = 'toast-stack';
      document.body.appendChild(stack);
    }

    const t = document.createElement('div');
    t.className = `toast ${options.kind === 'error' ? 'toast--error' : ''}`;
    t.setAttribute('role', 'status');
    t.setAttribute('aria-live', 'polite');

    const span = document.createElement('span');
    span.textContent = String(message || '');
    t.appendChild(span);

    stack.appendChild(t);

    // Trigger spring entrance
    requestAnimationFrame(() => {
      t.classList.add('is-on');
    });

    const timeout = options.duration || 3200;
    setTimeout(() => {
      t.classList.remove('is-on');
      t.addEventListener('transitionend', () => t.remove(), { once: true });
      setTimeout(() => t.remove(), 400); // fallback if transitionend doesn't fire
    }, timeout);

    return t;
  }

  function enhanceToastSystem() {
    if (typeof window !== 'undefined') {
      const origToast = window.showToast;
      window.showToast = function (msg) {
        toast(msg);
        if (typeof origToast === 'function') {
          try { origToast(msg); } catch (_) {}
        }
      };

      if (window.FB && typeof window.FB.toast === 'function') {
        const fbToast = window.FB.toast;
        window.FB.toast = function (msg, opts) {
          toast(msg, opts);
          try { fbToast(msg, opts); } catch (_) {}
        };
      }
    }
  }

  return {
    init,
    toast,
    springConfig: SPRING_CONFIG
  };
});
