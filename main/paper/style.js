/* ============================================================================
   The paper appearance engine.

   One place decides what a paper looks like, and it decides it as *numbers*.
   The renderer receives custom properties and paints them; it does not decide
   what brightness means. That split is what makes the nine customisation
   controls testable without opening a window, and it is why an imported scan and
   a built-in recipe go through exactly the same function.

   Two invariants:

     - `normalizeStyle` never throws. A slider produces numbers; a stale saved
       style produces strings and NaNs; both must land inside the range.
     - Ink is chosen for legibility, not for the recipe's taste. A paper that
       suggests `#8a7a5c` on `#efe2bd` gets a darker ink, because text is the
       reason the page exists.
   ========================================================================== */

const { STYLE_FIELDS, STYLE_FIELD_IDS, NEUTRAL_STYLE } = require('./constants');

const FIELDS = new Map(STYLE_FIELDS.map((field) => [field.id, field]));

function clamp(value, lo, hi) {
  if (!Number.isFinite(value)) return lo;
  return Math.min(hi, Math.max(lo, value));
}

/** Snap to the field's step so a saved style and a dragged slider agree. */
function quantize(value, step) {
  if (!Number.isFinite(step) || step <= 0) return value;
  const snapped = Math.round(value / step) * step;
  // Two decimals is enough for every step in the contract and avoids 0.30000004.
  return Math.round(snapped * 100) / 100;
}

function hexToRgb(hex) {
  const match = String(hex || '').trim().match(/^#?([0-9a-f]{6})$/i);
  if (!match) return null;
  const int = parseInt(match[1], 16);
  return { r: (int >> 16) & 255, g: (int >> 8) & 255, b: int & 255 };
}

function rgbToHex({ r, g, b }) {
  const part = (value) => clamp(Math.round(value), 0, 255).toString(16).padStart(2, '0');
  return `#${part(r)}${part(g)}${part(b)}`;
}

/** WCAG relative luminance. Used for ink choice, not for compliance claims. */
function luminance(hex) {
  const rgb = hexToRgb(hex);
  if (!rgb) return 0.5;
  const channel = (value) => {
    const v = value / 255;
    return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4);
  };
  return 0.2126 * channel(rgb.r) + 0.7152 * channel(rgb.g) + 0.0722 * channel(rgb.b);
}

/** WCAG contrast ratio between two colours. */
function contrast(a, b) {
  const la = luminance(a);
  const lb = luminance(b);
  const light = Math.max(la, lb);
  const dark = Math.min(la, lb);
  return (light + 0.05) / (dark + 0.05);
}

/** Mix `amount` (0..1) of `over` into `base`, in sRGB. */
function mix(base, over, amount) {
  const a = hexToRgb(base);
  const b = hexToRgb(over);
  if (!a || !b) return base;
  const t = clamp(Number(amount), 0, 1);
  return rgbToHex({
    r: a.r + (b.r - a.r) * t,
    g: a.g + (b.g - a.g) * t,
    b: a.b + (b.b - a.b) * t
  });
}

/** Scale a colour's lightness without changing its hue (keeps `#hex` shape). */
function shade(hex, factor) {
  const rgb = hexToRgb(hex);
  if (!rgb) return hex;
  return rgbToHex({ r: rgb.r * factor, g: rgb.g * factor, b: rgb.b * factor });
}

/**
 * The ink for a page.
 *
 * The recipe's suggestion wins only if it is readable on the *final* stock —
 * after the reader's colour override and brightness/contrast. Otherwise the ink
 * is walked toward black or white until it clears 4.5:1, which is the same floor
 * the app holds for body text.
 */
function deriveInk(base, preferred) {
  const stock = String(base || '#ffffff');
  const candidate = preferred && hexToRgb(preferred) ? preferred : (luminance(stock) > 0.4 ? '#242220' : '#e8e3d9');
  if (contrast(candidate, stock) >= 4.5) return candidate;
  const toward = luminance(stock) > 0.4 ? '#1a1815' : '#f3efe7';
  let ink = candidate;
  for (let step = 1; step <= 10; step += 1) {
    ink = mix(candidate, toward, step / 10);
    if (contrast(ink, stock) >= 4.5) return ink;
  }
  return toward;
}

/** The stock colour: recipe base, tinted by the reader's colour when set. */
function stockColor(paint, style) {
  const base = String((paint && paint.base) || '#ffffff');
  if (!style.color) return base;
  return mix(base, style.color, 0.65);
}

/** Apply the reader's brightness to the stock so texture and ink agree with it. */
function brightened(base, brightness) {
  const factor = 1 + clamp(Number(brightness) || 0, -0.5, 0.5);
  return shade(base, factor);
}

/**
 * Normalise an appearance.
 *
 * @param {object} input  a saved style, a slider patch, or nothing
 * @param {object} [fallback]  the base to fall back to per field
 * @returns {object} a complete style with only contract fields
 */
function normalizeStyle(input, fallback = NEUTRAL_STYLE) {
  const source = input && typeof input === 'object' ? input : {};
  const base = fallback && typeof fallback === 'object' ? fallback : NEUTRAL_STYLE;
  const out = {};
  for (const field of STYLE_FIELDS) {
    const raw = Object.prototype.hasOwnProperty.call(source, field.id) ? source[field.id] : base[field.id];
    if (field.kind === 'range') {
      const fallbackValue = Number.isFinite(base[field.id]) ? base[field.id] : field.default;
      const numeric = typeof raw === 'number' ? raw : Number(raw);
      const value = Number.isFinite(numeric) ? numeric : fallbackValue;
      out[field.id] = quantize(clamp(value, field.lo, field.hi), field.step);
      continue;
    }
    if (field.kind === 'color') {
      out.color = raw == null || raw === '' ? null : (hexToRgb(raw) ? rgbToHex(hexToRgb(raw)) : base.color || null);
      continue;
    }
    if (field.kind === 'select') {
      const allowed = field.options.map((option) => option.id);
      const value = allowed.includes(raw) ? raw : (allowed.includes(base[field.id]) ? base[field.id] : field.default);
      out[field.id] = value;
    }
  }
  // Only contract fields survive: an unknown key from an old build is dropped
  // rather than stored for ever.
  for (const key of Object.keys(out)) {
    if (!FIELDS.has(key)) delete out[key];
  }
  return out;
}

/** Merge a patch onto a base style, normalising the result. */
function mergeStyle(base, patch) {
  const start = normalizeStyle(base, NEUTRAL_STYLE);
  const next = { ...start };
  if (patch && typeof patch === 'object') {
    for (const key of STYLE_FIELD_IDS) {
      if (Object.prototype.hasOwnProperty.call(patch, key)) next[key] = patch[key];
    }
  }
  return normalizeStyle(next, start);
}

/** True when a style is visually the neutral one, so the UI can say "no paper". */
function isNeutral(style) {
  const normalized = normalizeStyle(style, NEUTRAL_STYLE);
  return (
    normalized.intensity === 0 &&
    normalized.grain === 0 &&
    normalized.brightness === 0 &&
    normalized.contrast === 0 &&
    !normalized.color &&
    normalized.thickness === 0
  );
}

const round = (value) => Math.round(clamp(value, 0, 1000) * 1000) / 1000;

/** Per-edge geometry, in pixels at a nominal 900px page width. */
function edgeGeometry(style) {
  const strength = style.edgeStrength;
  switch (style.edge) {
    case 'deckle':
      return { radius: round(1 + strength * 3), feather: round(1 + strength * 7), inset: round(strength * 5), kind: 'deckle' };
    case 'torn':
      return { radius: round(2 + strength * 5), feather: round(2 + strength * 12), inset: round(strength * 7), kind: 'torn' };
    case 'gilt':
      return { radius: round(strength * 1), feather: round(strength * 2), inset: round(strength * 3), kind: 'gilt' };
    case 'soft':
      return { radius: round(1 + strength * 2), feather: round(strength * 4), inset: round(strength * 2), kind: 'soft' };
    default:
      return { radius: 0, feather: 0, inset: 0, kind: 'square' };
  }
}

/**
 * The custom properties the renderer paints with.
 *
 * Every value is a string because that is what `style.setProperty` takes, and
 * every value is derived here so a test can assert the appearance without a
 * browser.
 */
function cssVariables({ paint = {}, style } = {}) {
  const normalized = normalizeStyle(style, NEUTRAL_STYLE);
  const rawBase = String(paint.base || '#ffffff');
  const tinted = stockColor(paint, normalized);
  const base = brightened(tinted, normalized.brightness);
  const ink = deriveInk(base, paint.ink);
  const intensity = normalized.intensity;
  const grain = normalized.grain;
  const edge = edgeGeometry(normalized);

  const opacityOf = (value) => round((value || 0) * intensity);
  const wash = Array.isArray(paint.wash) && paint.wash.length === 2
    ? { top: mix(paint.wash[0], tinted, normalized.color ? 0.5 : 0), bottom: mix(paint.wash[1], tinted, normalized.color ? 0.5 : 0) }
    : { top: base, bottom: base };

  const vars = {
    '--fb-paper-base': base,
    '--fb-paper-ink': ink,
    '--fb-paper-wash-top': wash.top,
    '--fb-paper-wash-bottom': wash.bottom,

    // Surface fields: what the sheet is made of.
    '--fb-fiber': opacityOf(paint.fiber),
    '--fb-fiber-angle': `${Number.isFinite(paint.fiberAngle) ? paint.fiberAngle : 0}deg`,
    '--fb-mottle': opacityOf(paint.mottle),
    '--fb-speck': opacityOf(paint.speck),
    '--fb-tooth': round((paint.tooth || 0) * grain),
    '--fb-vignette': round(((paint.vignette || 0) * (intensity * 0.6 + grain * 0.4))),
    '--fb-weave': opacityOf((paint.weave && paint.weave.pitch ? 0.6 : 0) * intensity),
    '--fb-weave-pitch': `${(paint.weave && paint.weave.pitch) || 6}px`,
    '--fb-dimple': opacityOf(paint.dimple ? 0.8 : 0),
    '--fb-dimple-pitch': `${(paint.dimple && paint.dimple.pitch) || 9}px`,
    '--fb-texture-opacity': round(normalized.opacity),

    // Ruling: present or absent, never faded out by the intensity slider — a
    // rule is structure, and structure is not decoration.
    '--fb-lines-color': (paint.lines && paint.lines.color) || 'transparent',
    '--fb-lines-pitch': `${(paint.lines && paint.lines.pitch) || 28}px`,
    '--fb-lines-weight': `${(paint.lines && paint.lines.weight) || 1}px`,
    '--fb-grid-color': (paint.grid && paint.grid.color) || 'transparent',
    '--fb-grid-pitch': `${(paint.grid && paint.grid.pitch) || 24}px`,
    '--fb-grid-weight': `${(paint.grid && paint.grid.weight) || 1}px`,
    '--fb-grid-major-color': (paint.grid && paint.grid.major && paint.grid.major.color) || 'transparent',
    '--fb-grid-major-pitch': `${(paint.grid && paint.grid.major && paint.grid.major.pitch) || ((paint.grid && paint.grid.pitch ? paint.grid.pitch * ((paint.grid.major && paint.grid.major.every) || 5) : 120))}px`,
    '--fb-grid-major-weight': `${(paint.grid && paint.grid.major && paint.grid.major.weight) || 1}px`,
    '--fb-dots-color': (paint.dots && paint.dots.color) || 'transparent',
    '--fb-dots-pitch': `${(paint.dots && paint.dots.pitch) || 24}px`,
    '--fb-dots-size': `${(paint.dots && paint.dots.size) || 1}px`,
    '--fb-margin-color': (paint.margin && paint.margin.color) || 'transparent',
    '--fb-margin-width': `${Math.round(((paint.margin && paint.margin.width) || 0) * 100)}%`,
    '--fb-margin-double': paint.margin && paint.margin.double ? '1' : '0',
    '--fb-header-color': (paint.header && paint.header.color) || 'transparent',
    '--fb-header-weight': `${(paint.header && paint.header.weight) || 1}px`,
    '--fb-holes-color': (paint.holes && paint.holes.color) || 'transparent',
    '--fb-holes-count': String((paint.holes && paint.holes.count) || 0),

    // Page physics.
    '--fb-canvas-brightness': round(1 + normalized.brightness * 0.6),
    '--fb-canvas-contrast': round(1 + normalized.contrast * 0.8),
    '--fb-edge-radius': `${edge.radius}px`,
    '--fb-edge-feather': `${edge.feather}px`,
    '--fb-edge-inset': `${edge.inset}px`,
    '--fb-thickness': `${round(normalized.thickness * 6)}px`,
    '--fb-shadow': round(normalized.shadow),
    '--fb-shadow-y': `${round(2 + normalized.shadow * 22)}px`,
    '--fb-shadow-blur': `${round(6 + normalized.shadow * 34)}px`,
    '--fb-shadow-alpha': round(0.06 + normalized.shadow * 0.3)
  };

  return { vars, style: normalized, ink, base, edge };
}

/** A sentence the inspector and the tests can read back. */
function describe(paper, style) {
  const normalized = normalizeStyle(style, NEUTRAL_STYLE);
  const name = (paper && paper.name) || 'Paper';
  const bits = [name];
  bits.push(normalized.intensity > 0.66 ? 'textured' : normalized.intensity > 0.2 ? 'lightly textured' : 'smooth');
  if (normalized.grain > 0.55) bits.push('toothy');
  if (normalized.color) bits.push(`tinted ${normalized.color}`);
  bits.push(`${normalized.edge} edge`);
  return bits.join(', ');
}

module.exports = {
  normalizeStyle,
  mergeStyle,
  isNeutral,
  cssVariables,
  deriveInk,
  stockColor,
  contrast,
  luminance,
  mix,
  shade,
  hexToRgb,
  rgbToHex,
  edgeGeometry,
  describe
};
