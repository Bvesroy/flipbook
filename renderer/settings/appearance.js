/* ============================================================================
   Flipbook Settings — Appearance Engine.

   Manages themes (system, light, dark), custom accent colours, UI scaling,
   interface density, transparency/blur, animation intensity and motion.
   Updates the entire application consistently by setting tokens on :root.
   ========================================================================== */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) {
    root.FlipbookSettings = root.FlipbookSettings || {};
    root.FlipbookSettings.appearance = api;
  }
})(typeof window !== 'undefined' ? window : globalThis, function () {
  'use strict';

  const ACCENT_PRESETS = [
    { id: 'blue', name: 'macOS Blue', color: '#0a84ff', pressed: '#0060df', subtle: 'rgba(10, 132, 255, 0.15)', fg: '#0071e3', darkFg: '#5aa9ff' },
    { id: 'purple', name: 'Purple', color: '#af52de', pressed: '#8e3abf', subtle: 'rgba(175, 82, 222, 0.15)', fg: '#9836c7', darkFg: '#c77cee' },
    { id: 'pink', name: 'Pink', color: '#ff2d55', pressed: '#d91a3f', subtle: 'rgba(255, 45, 85, 0.15)', fg: '#d91a3f', darkFg: '#ff6482' },
    { id: 'red', name: 'Red', color: '#ff3b30', pressed: '#d7261c', subtle: 'rgba(255, 59, 48, 0.15)', fg: '#d7261c', darkFg: '#ff6961' },
    { id: 'orange', name: 'Orange', color: '#ff9500', pressed: '#d47b00', subtle: 'rgba(255, 149, 0, 0.15)', fg: '#c96f00', darkFg: '#ffaa33' },
    { id: 'yellow', name: 'Yellow', color: '#ffcc00', pressed: '#d4a800', subtle: 'rgba(255, 204, 0, 0.18)', fg: '#997300', darkFg: '#ffd633' },
    { id: 'green', name: 'Green', color: '#34c759', pressed: '#248a3d', subtle: 'rgba(52, 199, 89, 0.15)', fg: '#248a3d', darkFg: '#4cd964' },
    { id: 'graphite', name: 'Graphite', color: '#8e8e93', pressed: '#636366', subtle: 'rgba(142, 142, 147, 0.18)', fg: '#48484a', darkFg: '#aeaeb2' }
  ];

  function hexToRgba(hex, alpha) {
    const clean = String(hex || '#0a84ff').replace('#', '');
    const num = parseInt(clean.length === 3 ? clean.split('').map(c => c + c).join('') : clean, 16);
    if (isNaN(num)) return `rgba(10, 132, 255, ${alpha})`;
    const r = (num >> 16) & 255;
    const g = (num >> 8) & 255;
    const b = num & 255;
    return `rgba(${r}, ${g}, ${b}, ${alpha})`;
  }

  function createAppearanceEngine({ store } = {}) {
    let mqlDark = null;
    let mqlMotion = null;

    if (typeof window !== 'undefined' && window.matchMedia) {
      mqlDark = window.matchMedia('(prefers-color-scheme: dark)');
      mqlMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
    }

    function getSetting(id, fallback) {
      if (store && typeof store.get === 'function') {
        const val = store.get(id);
        return val != null ? val : fallback;
      }
      return fallback;
    }

    function resolveTheme() {
      const mode = getSetting('appearance.theme', 'system');
      if (mode === 'dark') return 'dark';
      if (mode === 'light') return 'light';
      return mqlDark && mqlDark.matches ? 'dark' : 'light';
    }

    function resolveMotion() {
      const motion = getSetting('appearance.motion', 'system');
      if (motion === 'reduced') return 'reduced';
      if (motion === 'full') return 'full';
      return mqlMotion && mqlMotion.matches ? 'reduced' : 'full';
    }

    function apply() {
      if (typeof document === 'undefined' || !document.documentElement) return;
      const rootEl = document.documentElement;
      const theme = resolveTheme();
      const motion = resolveMotion();
      const density = getSetting('appearance.density', 'comfortable');
      const scale = Number(getSetting('appearance.scale', 100));
      const transparency = Boolean(getSetting('appearance.transparency', true));
      const accent = String(getSetting('appearance.accentColor', '#0a84ff'));
      const contrast = getSetting('appearance.contrast', 'normal');
      const uiFont = getSetting('handwriting.uiFont', 'system');

      // 1. Theme
      rootEl.dataset.theme = theme;

      // 2. Motion
      rootEl.dataset.motion = motion;
      rootEl.dataset.reducedMotion = String(motion === 'reduced');

      // 3. Density
      rootEl.dataset.density = density;

      // 4. Contrast
      rootEl.dataset.contrast = contrast;

      // 5. UI Scale (base is 13px)
      const baseFontSize = (13 * (scale / 100)).toFixed(2);
      rootEl.style.setProperty('--ui-scale', String(scale / 100));
      rootEl.style.setProperty('--font-size-base', `${baseFontSize}px`);

      // 6. Accent color tokens
      const preset = ACCENT_PRESETS.find(p => p.color.toLowerCase() === accent.toLowerCase());
      if (preset) {
        rootEl.style.setProperty('--accent', preset.color);
        rootEl.style.setProperty('--accent-pressed', preset.pressed);
        rootEl.style.setProperty('--accent-subtle', preset.subtle);
        rootEl.style.setProperty('--accent-fg', theme === 'dark' ? preset.darkFg : preset.fg);
      } else {
        rootEl.style.setProperty('--accent', accent);
        rootEl.style.setProperty('--accent-pressed', hexToRgba(accent, 0.85));
        rootEl.style.setProperty('--accent-subtle', hexToRgba(accent, theme === 'dark' ? 0.22 : 0.14));
        rootEl.style.setProperty('--accent-fg', accent);
      }

      // 7. Transparency & blur materials
      if (transparency) {
        rootEl.style.setProperty('--surface-translucent', theme === 'dark' ? 'rgba(32, 32, 34, 0.78)' : 'rgba(255, 255, 255, 0.78)');
        rootEl.style.setProperty('--surface-sidebar', theme === 'dark' ? 'rgba(26, 26, 28, 0.75)' : 'rgba(246, 246, 246, 0.75)');
        rootEl.style.setProperty('--sidebar-blur', 'blur(25px) saturate(190%)');
        rootEl.classList.remove('no-transparency');
      } else {
        rootEl.style.setProperty('--surface-translucent', theme === 'dark' ? '#202022' : '#ffffff');
        rootEl.style.setProperty('--surface-sidebar', theme === 'dark' ? '#1c1c1e' : '#f2f2f7');
        rootEl.style.setProperty('--sidebar-blur', 'none');
        rootEl.classList.add('no-transparency');
      }

      // 8. Typography font family
      if (uiFont === 'serif') {
        rootEl.style.setProperty('--font-ui', 'ui-serif, Georgia, "New York", serif');
      } else if (uiFont === 'mono') {
        rootEl.style.setProperty('--font-ui', 'ui-monospace, "SF Mono", Menlo, monospace');
      } else if (uiFont === 'rounded') {
        rootEl.style.setProperty('--font-ui', '"SF Pro Rounded", system-ui, sans-serif');
      } else {
        rootEl.style.setProperty('--font-ui', '-apple-system, BlinkMacSystemFont, "SF Pro Text", "Helvetica Neue", system-ui, sans-serif');
      }
    }

    // Connect reactive listeners
    if (mqlDark) {
      mqlDark.addEventListener('change', () => {
        if (getSetting('appearance.theme', 'system') === 'system') apply();
      });
    }
    if (mqlMotion) {
      mqlMotion.addEventListener('change', () => {
        if (getSetting('appearance.motion', 'system') === 'system') apply();
      });
    }

    if (store && typeof store.onChange === 'function') {
      store.onChange((change) => {
        if (change.id.startsWith('appearance.') || change.id.startsWith('handwriting.uiFont') || change.id.startsWith('accessibility.')) {
          apply();
        }
      });
    }

    return {
      apply,
      resolveTheme,
      resolveMotion,
      ACCENT_PRESETS,
      hexToRgba
    };
  }

  return {
    createAppearanceEngine,
    ACCENT_PRESETS,
    hexToRgba
  };
});
