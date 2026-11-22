/* ============================================================================
   Paper: client-side primitives.

   Everything here is pure. It takes the appearance the main process computed
   and turns it into DOM state, so the preview card, the reader page and the
   journal canvas are painted from one set of numbers rather than three
   approximations of the same idea.

   The server decides the values (clamping, contrast, ink). This file only
   applies them and never invents a value of its own.
   ========================================================================== */
(() => {
  'use strict';

  const VAR_ATTR = 'data-paper-vars';

  /** The properties a skinned element carries, in the order they are written. */
  const ORDER = [
    '--fb-paper-base',
    '--fb-paper-ink',
    '--fb-paper-wash-top',
    '--fb-paper-wash-bottom',
    '--fb-fiber',
    '--fb-fiber-angle',
    '--fb-mottle',
    '--fb-speck',
    '--fb-tooth',
    '--fb-vignette',
    '--fb-weave',
    '--fb-weave-pitch',
    '--fb-dimple',
    '--fb-dimple-pitch',
    '--fb-texture-opacity',
    '--fb-texture-image',
    '--fb-texture-blend',
    '--fb-lines-color',
    '--fb-lines-pitch',
    '--fb-lines-weight',
    '--fb-grid-color',
    '--fb-grid-pitch',
    '--fb-grid-weight',
    '--fb-grid-major-color',
    '--fb-grid-major-pitch',
    '--fb-grid-major-weight',
    '--fb-dots-color',
    '--fb-dots-pitch',
    '--fb-dots-size',
    '--fb-margin-color',
    '--fb-margin-width',
    '--fb-margin-double',
    '--fb-header-color',
    '--fb-header-weight',
    '--fb-holes-color',
    '--fb-holes-count',
    '--fb-canvas-brightness',
    '--fb-canvas-contrast',
    '--fb-edge-radius',
    '--fb-edge-feather',
    '--fb-edge-inset',
    '--fb-thickness',
    '--fb-shadow',
    '--fb-shadow-y',
    '--fb-shadow-blur',
    '--fb-shadow-alpha'
  ];

  function isPlainVars(vars) {
    return Boolean(vars) && typeof vars === 'object' && !Array.isArray(vars);
  }

  /** A CSS string for a `style` attribute, or '' when there is nothing to say. */
  function varText(vars) {
    if (!isPlainVars(vars)) return '';
    const parts = [];
    for (const name of ORDER) {
      if (vars[name] == null) continue;
      const value = String(vars[name]);
      if (!value || value === 'undefined' || value === 'null') continue;
      // A semicolon in a value would end the declaration and let the rest of the
      // string inject a second property. There is no legitimate value for these
      // variables that contains one.
      if (value.includes(';')) continue;
      parts.push(`${name}:${value}`);
    }
    return parts.join(';');
  }

  function rememberKeys(el, vars) {
    const keys = Object.keys(vars || {}).filter((key) => key.startsWith('--fb-'));
    el.setAttribute(VAR_ATTR, keys.join(' '));
    return keys;
  }

  /** Apply a variable set to an element, replacing whatever it had before. */
  function applyVars(el, vars) {
    if (!el) return [];
    const previous = (el.getAttribute(VAR_ATTR) || '').split(' ').filter(Boolean);
    for (const name of previous) el.style.removeProperty(name);
    if (!isPlainVars(vars)) {
      el.removeAttribute(VAR_ATTR);
      return [];
    }
    for (const [name, value] of Object.entries(vars)) {
      if (!name.startsWith('--fb-')) continue;
      if (value == null || value === '') continue;
      el.style.setProperty(name, String(value));
    }
    return rememberKeys(el, vars);
  }

  function clearVars(el) {
    return applyVars(el, null);
  }

  /** The colour a swatch should sit on, independent of the texture image. */
  function baseOf(appearance) {
    if (!appearance) return '#f7f3ea';
    return appearance.base || (appearance.css && appearance.css['--fb-paper-base']) || '#f7f3ea';
  }

  function inkOf(appearance) {
    if (!appearance) return '#2a2318';
    return appearance.ink || (appearance.css && appearance.css['--fb-paper-ink']) || '#2a2318';
  }

  /**
   * A short, honest label for a style: "aged, heavy grain, soft edges". Used in
   * the panel and in the reader's paper badge, never as a claim about the file.
   */
  function summarize(style) {
    if (!style || typeof style !== 'object') return '';
    const bits = [];
    if (style.grain >= 0.7) bits.push('heavy grain');
    else if (style.grain >= 0.4) bits.push('grain');
    if (style.intensity >= 0.75) bits.push('strong texture');
    else if (style.intensity <= 0.2) bits.push('barely there');
    if (style.edge === 'deckle') bits.push('deckle edge');
    else if (style.edge === 'worn') bits.push('worn edges');
    else if (style.edge === 'gilded') bits.push('gilt edge');
    if (style.thickness >= 0.75) bits.push('thick page');
    else if (style.thickness <= 0.2) bits.push('thin page');
    if (style.shadow >= 0.6) bits.push('deep shadow');
    return bits.join(', ');
  }

  function percent(value) {
    const n = Number(value);
    if (!Number.isFinite(n)) return '0%';
    return `${Math.round(n * 100)}%`;
  }

  /** Format a style value for a slider label without lying about precision. */
  function readout(field, value) {
    if (!field) return String(value);
    const kind = field.kind || field.type;
    if (kind === 'color') return String(value || '').toUpperCase();
    if (kind === 'select' || kind === 'enum') {
      const option = (field.options || []).find((entry) => entry.id === value);
      return option ? option.label : String(value);
    }
    const n = Number(value);
    if (!Number.isFinite(n)) return '—';
    const lo = Number(field.lo != null ? field.lo : field.min);
    const hi = Number(field.hi != null ? field.hi : field.max);
    if (Number.isFinite(hi) && hi <= 1 && lo < 1) return `${Math.round(n * 100)}%`;
    return n.toFixed(field.step && field.step < 1 ? 2 : 0);
  }

  const API = {
    ORDER,
    VAR_ATTR,
    isPlainVars,
    varText,
    applyVars,
    clearVars,
    baseOf,
    inkOf,
    summarize,
    percent,
    readout
  };

  if (typeof window !== 'undefined') window.PaperCore = API;
  if (typeof module !== 'undefined' && module.exports) module.exports = API;
})();
