/* ============================================================================
   Appearance engine.

   One writer for everything visual that lives on the document element:
   `data-theme`, `data-density`, `data-contrast`, `data-motion`,
   `data-transparency`, the accent variables, the radius variables and the two
   scale multipliers.

   Why one writer: a theme is not a class on a panel — it is eight token groups
   that every surface reads. When two modules set the theme, one of them always
   wins silently, and the loser is the window that looks wrong. Every consumer
   here reads *settings* and nothing else, and the settings service is the only
   thing that decides what a value is.

   Ordering: this file runs at the top of the body, before the first paint. It
   resolves `system` synchronously from `matchMedia`, so a dark-theme Mac never
   sees a white flash while IPC answers. When the stored preference arrives it
   corrects — usually before the first frame is composited.
   ========================================================================== */

(() => {
  const root = document.documentElement;

  /** Named accents. `system` resolves from the macOS accent handed over by main. */
  const ACCENTS = {
    blue: { base: '#0a84ff', pressed: '#0060df', fg: '#0071e3', subtle: 'rgba(10, 132, 255, 0.13)', darkSubtle: 'rgba(10, 132, 255, 0.22)' },
    graphite: { base: '#8e8e93', pressed: '#6c6c70', fg: '#6c6c70', subtle: 'rgba(142, 142, 147, 0.16)', darkSubtle: 'rgba(174, 174, 178, 0.22)' },
    green: { base: '#28cd41', pressed: '#1aa330', fg: '#1a7f37', subtle: 'rgba(40, 205, 65, 0.15)', darkSubtle: 'rgba(48, 209, 88, 0.24)' },
    orange: { base: '#ff9f0a', pressed: '#d97f00', fg: '#a36100', subtle: 'rgba(255, 159, 10, 0.18)', darkSubtle: 'rgba(255, 159, 10, 0.26)' },
    pink: { base: '#ff375f', pressed: '#d6203f', fg: '#c21f3c', subtle: 'rgba(255, 55, 95, 0.14)', darkSubtle: 'rgba(255, 55, 95, 0.24)' },
    purple: { base: '#bf5af2', pressed: '#9b3fd0', fg: '#8e34bd', subtle: 'rgba(191, 90, 242, 0.15)', darkSubtle: 'rgba(191, 90, 242, 0.26)' },
    red: { base: '#ff453a', pressed: '#d1332a', fg: '#c0291f', subtle: 'rgba(255, 69, 58, 0.14)', darkSubtle: 'rgba(255, 69, 58, 0.24)' },
    yellow: { base: '#ffd60a', pressed: '#d9b400', fg: '#8a7200', subtle: 'rgba(255, 214, 10, 0.2)', darkSubtle: 'rgba(255, 214, 10, 0.26)' }
  };

  const PRESETS = {
    flipbook: { accent: 'system', density: 'standard', radius: 'soft', transparency: true },
    graphite: { accent: 'graphite', density: 'standard', radius: 'soft', transparency: true },
    studio: { accent: 'system', density: 'comfortable', radius: 'round', transparency: true },
    compact: { accent: 'system', density: 'compact', radius: 'square', transparency: false }
  };

  const RADIUS = {
    square: { sm: '2px', md: '3px', lg: '4px', xl: '6px' },
    soft: { sm: '4px', md: '6px', lg: '10px', xl: '14px' },
    round: { sm: '8px', md: '12px', lg: '18px', xl: '24px' }
  };

  const DENSITY = {
    comfortable: { control: '32px', controlSm: '26px', nav: '32px', rowPad: '14px' },
    standard: { control: '28px', controlSm: '22px', nav: '28px', rowPad: '10px' },
    compact: { control: '24px', controlSm: '20px', nav: '24px', rowPad: '7px' }
  };

  const MOTION = {
    full: { instant: '80ms', fast: '130ms', base: '180ms', slow: '240ms', panel: '340ms' },
    subtle: { instant: '60ms', fast: '100ms', base: '140ms', slow: '180ms', panel: '240ms' },
    reduced: { instant: '0ms', fast: '0ms', base: '60ms', slow: '90ms', panel: '120ms' },
    none: { instant: '0ms', fast: '0ms', base: '0ms', slow: '0ms', panel: '0ms' }
  };

  const darkQuery = window.matchMedia ? window.matchMedia('(prefers-color-scheme: dark)') : null;
  const contrastQuery = window.matchMedia ? window.matchMedia('(prefers-contrast: more)') : null;
  const transparencyQuery = window.matchMedia ? window.matchMedia('(prefers-reduced-transparency: reduce)') : null;
  const motionQuery = window.matchMedia ? window.matchMedia('(prefers-reduced-motion: reduce)') : null;

  /** Values as the engine currently understands them. */
  const current = {
    theme: 'system',
    accent: 'system',
    accentCustom: '#5b7cfa',
    density: 'standard',
    radius: 'soft',
    motion: 'full',
    contrast: 'normal',
    transparency: true,
    scale: 1,
    textScale: 1,
    sidebarWidth: 232,
    focusRing: false,
    flash: false,
    caretWidth: false
  };

  let systemAccent = null; // { accent, key } handed over by the main process

  function systemPrefersDark() {
    return !!(darkQuery && darkQuery.matches);
  }

  /** The theme actually drawn, which is what `data-theme` receives. */
  function resolveTheme(theme) {
    const wanted = theme || current.theme;
    if (wanted === 'light' || wanted === 'dark') return wanted;
    return systemPrefersDark() ? 'dark' : 'light';
  }

  function hexToRgb(hex) {
    const match = /^#?([0-9a-f]{6})$/i.exec(String(hex || '').trim());
    if (!match) return null;
    const int = parseInt(match[1], 16);
    return { r: (int >> 16) & 255, g: (int >> 8) & 255, b: int & 255 };
  }

  function accentPalette(name, custom, theme) {
    const key = name === 'system' ? systemAccentKey() : name;
    if (key === 'custom') {
      const rgb = hexToRgb(custom) || hexToRgb('#5b7cfa');
      const hex = `#${((1 << 24) | (rgb.r << 16) | (rgb.g << 8) | rgb.b).toString(16).slice(1)}`;
      const shade = (factor) => `#${[(rgb.r * factor), (rgb.g * factor), (rgb.b * factor)]
        .map((value) => Math.max(0, Math.min(255, Math.round(value))).toString(16).padStart(2, '0')).join('')}`;
      return {
        base: hex,
        pressed: shade(0.86),
        fg: theme === 'dark' ? shade(1.25) : shade(0.82),
        subtle: `rgba(${rgb.r}, ${rgb.g}, ${rgb.b}, ${theme === 'dark' ? 0.24 : 0.13})`
      };
    }
    const palette = ACCENTS[key] || ACCENTS.blue;
    return {
      base: palette.base,
      pressed: palette.pressed,
      fg: theme === 'dark' ? palette.base : palette.fg,
      subtle: theme === 'dark' ? palette.darkSubtle : palette.subtle
    };
  }

  /** The macOS accent colour main handed over, mapped onto our named palette. */
  function systemAccentKey() {
    if (!systemAccent) return 'blue';
    const named = String(systemAccent.accent || '').toLowerCase();
    return ACCENTS[named] ? named : 'blue';
  }

  /** Read the whole appearance state out of the settings client if it is up. */
  function readSettings() {
    const core = window.SettingsCore;
    if (!core || !core.isReady) return null;
    const get = (id, fallback) => {
      const value = core.get(id);
      return value === undefined ? fallback : value;
    };
    return {
      theme: get('appearance.theme', 'system'),
      accent: get('appearance.accent', 'system'),
      accentCustom: get('appearance.accent.custom', '#5b7cfa'),
      preset: get('appearance.preset', 'flipbook'),
      density: get('appearance.density', 'standard'),
      radius: get('appearance.radius', 'soft'),
      motion: get('appearance.motion', 'full'),
      contrast: get('appearance.contrast', 'normal'),
      transparency: get('appearance.transparency', true),
      scale: Number(get('appearance.scale', 1)) || 1,
      textScale: Number(get('accessibility.textScale', 1)) || 1,
      sidebarWidth: Number(get('appearance.sidebar.width', 232)) || 232,
      sidebarIcons: get('appearance.sidebar.icons', true),
      focusRing: get('accessibility.focusRing', false),
      flash: get('accessibility.flash', false),
      caretWidth: get('accessibility.caretWidth', false),
      reduceTransparency: get('accessibility.transparency', false),
      a11yMotion: get('accessibility.motion', false),
      a11yContrast: get('accessibility.contrast', 'normal')
    };
  }

  /**
   * Apply a resolved appearance state. Exported so tests and the settings
   * preview can apply a candidate state without saving it.
   */
  function apply(state) {
    const next = { ...current, ...(state || {}) };
    Object.assign(current, next);

    const theme = resolveTheme(next.theme);
    root.dataset.theme = theme;

    // Motion: the strictest of the app setting and the accessibility switch
    // wins, and the system preference always wins over both.
    let motion = next.motion;
    if (next.a11yMotion && (motion === 'full' || motion === 'subtle')) motion = 'reduced';
    if (motionQuery && motionQuery.matches) motion = 'none';
    root.dataset.motion = motion;
    const motionTokens = MOTION[motion] || MOTION.full;
    root.style.setProperty('--duration-instant', motionTokens.instant);
    root.style.setProperty('--duration-fast', motionTokens.fast);
    root.style.setProperty('--duration-base', motionTokens.base);
    root.style.setProperty('--duration-slow', motionTokens.slow);
    root.style.setProperty('--duration-panel', motionTokens.panel);
    root.style.setProperty('--ease-spring', motion === 'full' ? 'cubic-bezier(0.34, 1.3, 0.64, 1)' : 'cubic-bezier(0.23, 1, 0.32, 1)');

    // Contrast: app setting and the accessibility switch and the system, highest wins.
    const contrast = (next.contrast === 'high' || next.a11yContrast === 'high' || (contrastQuery && contrastQuery.matches)) ? 'high' : 'normal';
    root.dataset.contrast = contrast;

    // Transparency: off when the app says so, when accessibility says so, or
    // when macOS says so. The solid sidebar is a token change, not a class.
    const transparency = next.transparency && !next.reduceTransparency && !(transparencyQuery && transparencyQuery.matches);
    root.dataset.transparency = transparency ? 'on' : 'off';
    if (!transparency) {
      root.style.setProperty('--bg-sidebar', 'var(--bg-window)');
    } else {
      root.style.removeProperty('--bg-sidebar');
    }

    // Accent: one colour, and everything that reads it derives from these four.
    const palette = accentPalette(next.accent, next.accentCustom, theme);
    root.style.setProperty('--accent', palette.base);
    root.style.setProperty('--accent-pressed', palette.pressed);
    root.style.setProperty('--accent-fg', palette.fg);
    root.style.setProperty('--accent-subtle', palette.subtle);
    root.style.setProperty('--focus-ring', `0 0 0 3px ${palette.subtle.replace(/[\d.]+\)$/, theme === 'dark' ? '0.6)' : '0.4)')}`);

    // Density: control heights and row rhythm, app-wide.
    const density = DENSITY[next.density] || DENSITY.standard;
    root.dataset.density = next.density;
    root.style.setProperty('--control-md', density.control);
    root.style.setProperty('--control-sm', density.controlSm);
    root.style.setProperty('--sw-nav-height', density.nav);
    root.style.setProperty('--sw-row-pad', density.rowPad);

    // Radius: four tokens, nothing invented per component.
    const radius = RADIUS[next.radius] || RADIUS.soft;
    root.style.setProperty('--radius-sm', radius.sm);
    root.style.setProperty('--radius-md', radius.md);
    root.style.setProperty('--radius-lg', radius.lg);
    root.style.setProperty('--radius-xl', radius.xl);

    // Scale: two multipliers that compose. Chrome scales the controls, text
    // scales the type, and neither touches the geometry of a rendered page.
    const scale = Math.min(1.3, Math.max(0.85, Number(next.scale) || 1));
    const textScale = Math.min(1.6, Math.max(1, Number(next.textScale) || 1));
    const sizes = ['2xs:10', 'xs:11', 'sm:12', 'base:13', 'md:15', 'lg:17', 'xl:20', '2xl:26', '3xl:34', 'display:44'];
    for (const entry of sizes) {
      const [name, px] = entry.split(':');
      root.style.setProperty(`--text-${name}`, `${Math.round(Number(px) * scale * textScale * 100) / 100}px`);
    }
    root.style.setProperty('--ui-scale', String(scale));
    root.style.setProperty('--sidebar-width', `${Math.round(232 * scale)}px`);

    // Sidebar width is separate: a person drags it, and dragging is not scaling.
    root.style.setProperty('--settings-sidebar', `${Math.round(Number(next.sidebarWidth) || 232)}px`);
    root.dataset.sidebarIcons = next.sidebarIcons === false ? 'off' : 'on';

    // Accessibility attributes the stylesheet reads directly.
    root.dataset.focusRing = next.focusRing ? 'always' : 'auto';
    root.dataset.flash = next.flash ? 'off' : 'on';
    root.dataset.caret = next.caretWidth ? 'thick' : 'normal';

    return theme;
  }

  /** Apply the preset in one write: the values a preset stands for. */
  function presetPatch(name) {
    const preset = PRESETS[name] || PRESETS.flipbook;
    return {
      'appearance.accent': preset.accent,
      'appearance.density': preset.density,
      'appearance.radius': preset.radius,
      'appearance.transparency': preset.transparency
    };
  }

  /** Main hands over the macOS accent colour once, at boot. */
  function setSystemAccent(value) {
    systemAccent = value && value.key ? value : { accent: value && value.accent, key: value && value.key };
    apply({});
  }

  // ---------------------------------------------------------------- lifecycle

  let started = false;

  function start() {
    if (started) return;
    started = true;

    // First paint: system truth, before IPC has answered.
    apply({ theme: 'system', motion: 'full' });

    const core = window.SettingsCore;
    if (core && typeof core.ready === 'function') {
      core.ready()
        .then(() => {
          const state = readSettings();
          if (state) apply(state);
          if (typeof core.on === 'function') {
            core.on('appearance.', () => {
              const next = readSettings();
              if (next) apply(next);
            });
            core.on('accessibility.', () => {
              const next = readSettings();
              if (next) apply(next);
            });
          }
        })
        .catch(() => {
          /* no settings service in this window: the system appearance stands */
        });
    }

    // Follow the system while the app is set to follow it.
    const onSystemChange = () => {
      if (current.theme === 'system' || (motionQuery && motionQuery.matches) || (contrastQuery && contrastQuery.matches)) apply({});
    };
    for (const query of [darkQuery, contrastQuery, transparencyQuery, motionQuery]) {
      if (!query) continue;
      if (query.addEventListener) query.addEventListener('change', onSystemChange);
      else if (query.addListener) query.addListener(onSystemChange);
    }
  }

  window.Appearance = {
    start,
    apply,
    resolveTheme,
    presetPatch,
    setSystemAccent,
    current: () => ({ ...current, resolvedTheme: resolveTheme(current.theme) }),
    accents: Object.keys(ACCENTS),
    presets: PRESETS
  };

  start();
})();
