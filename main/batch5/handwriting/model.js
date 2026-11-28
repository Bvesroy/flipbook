/* ============================================================================
   Batch 5 / Feature 49 — handwriting backend: pure data model.

   NO I/O AT REQUIRE TIME. NO FONT BINARIES ARE BUNDLED BY THIS MODULE.

   The font descriptors below are *data transcribed from the repository's own
   catalogue* (`renderer/assets/fonts/handwriting/catalog.json`, also compiled
   into `renderer/annotate/handwriting-fonts.js`). Every referenced family has a
   licence file on disk under `renderer/assets/fonts/handwriting/<slug>/`; the
   exact file and upstream source are recorded per font. Nothing is downloaded,
   embedded, or written here — the renderer loads the existing assets and the
   main process only stores the fontId.

   Licence provenance:
     - `spdx` is the value in the repository catalogue, cross-checked against
       the first substantive line of the on-disk licence file.
     - OFL-1.1 files state "This Font Software is licensed under the SIL Open
       Font License, Version 1.1."
     - Apache files state "Apache License, Version 2.0, January 2004".
     - For the three Apache families the repository licence files contain only
       the stock Apache text (no copyright holder line), so no author is
       claimed. `attribution` points at the Google Fonts directory instead.

   Every record is an OVERLAY. There is no code path in this feature that
   opens, edits, flattens, or writes a PDF. See `OVERLAY_ONLY` and
   `toOverlayDescriptor()`.
   ========================================================================== */
'use strict';

const { clamp, fail, asId, asString, parsePageRef } = require('../contract.js');

const FEATURE = 'handwriting';
const SAMPLE = 'The quick brown fox jumps over the lazy dog 0123456789';
const DISTRIBUTOR = 'Google Fonts (google/fonts, SIL OFL 1.1 / Apache 2.0)';
const CATALOG_PROVENANCE = 'renderer/assets/fonts/handwriting/catalog.json';

/** Frozen. The four supported annotation kinds. */
const KINDS = Object.freeze([
  'text-box',
  'margin-note',
  'callout',
  'diagram-label'
]);

/** Frozen. The two rendering variants; mapped to the existing renderer's mode. */
const VARIANTS = Object.freeze(['clear', 'messy']);

/** The invariant: this feature is an annotation-layer overlay, full stop. */
const OVERLAY_ONLY = Object.freeze({
  mode: 'overlay',
  modifiesPdf: false,
  renderTarget: 'annotation-layer',
  storage: 'b5_handwriting'
});

/** Keys that may never appear in a stored record or an overlay descriptor. */
const OVERLAY_FORBIDDEN_KEYS = Object.freeze([
  'srcPath', 'destPath', 'pdf', 'pdfBytes', 'pdfBuffer', 'flatten',
  'flattenPdf', 'embedFont', 'writePdf', 'savePdf', 'sourceBytes'
]);

const ALIGNMENTS = Object.freeze(['left', 'center', 'right']);

const LIMITS = Object.freeze({
  minSize: 6,
  maxSize: 120,
  defaultSize: 18,
  minBoxWidth: 0.02,
  defaultBoxWidth: 0.32,
  defaultBoxHeight: 0.12,
  maxTextChars: 20000,
  maxMetadataChars: 20000,
  defaultColor: '#1f2a44'
});

/**
 * Ten visually distinct open-licensed families, one or two per catalogue
 * category. `signature` is the tuple used by the distinctness test: category
 * plus the catalogue's own visual metrics (sampleScale, variable, weight).
 */
const FONT_CATALOG = Object.freeze([
  Object.freeze({
    fontId: 'caveat',
    family: 'Caveat',
    signature: 'natural|1|true|400',
    category: 'natural',
    bundled: false,
    verifiedFrom: CATALOG_PROVENANCE,
    preview: Object.freeze({
      cssFamily: 'FB Hand caveat',
      cssStack: '"FB Hand caveat", "Caveat", cursive',
      sample: SAMPLE,
      sampleScale: 1.0,
      categoryLabel: 'Natural handwriting',
      defaultWeight: 400,
      weights: Object.freeze([400, 700]),
      variable: true
    }),
    license: Object.freeze({
      spdx: 'OFL-1.1',
      attribution: 'Caveat — Copyright 2014 The Caveat Project Authors (https://github.com/googlefonts/caveat), SIL Open Font License 1.1.',
      licenseFile: 'assets/fonts/handwriting/caveat/OFL.txt',
      source: 'https://raw.githubusercontent.com/google/fonts/main/ofl/caveat/Caveat[wght].ttf',
      distributor: DISTRIBUTOR
    })
  }),
  Object.freeze({
    fontId: 'architects-daughter',
    family: 'Architects Daughter',
    signature: 'technical|0.98|false|400',
    category: 'technical',
    bundled: false,
    verifiedFrom: CATALOG_PROVENANCE,
    preview: Object.freeze({
      cssFamily: 'FB Hand architects-daughter',
      cssStack: '"FB Hand architects-daughter", "Architects Daughter", cursive',
      sample: SAMPLE,
      sampleScale: 0.98,
      categoryLabel: 'Technical handwritten notes',
      defaultWeight: 400,
      weights: Object.freeze([400]),
      variable: false
    }),
    license: Object.freeze({
      spdx: 'OFL-1.1',
      attribution: 'Architects Daughter — Copyright (c) 2010 Kimberly Geswein (kimberlygeswein.com), SIL Open Font License 1.1.',
      licenseFile: 'assets/fonts/handwriting/architects-daughter/OFL.txt',
      source: 'https://raw.githubusercontent.com/google/fonts/main/ofl/architectsdaughter/ArchitectsDaughter-Regular.ttf',
      distributor: DISTRIBUTOR
    })
  }),
  Object.freeze({
    fontId: 'dancing-script',
    family: 'Dancing Script',
    signature: 'cursive|0.95|true|500',
    category: 'cursive',
    bundled: false,
    verifiedFrom: CATALOG_PROVENANCE,
    preview: Object.freeze({
      cssFamily: 'FB Hand dancing-script',
      cssStack: '"FB Hand dancing-script", "Dancing Script", cursive',
      sample: SAMPLE,
      sampleScale: 0.95,
      categoryLabel: 'Cursive handwriting',
      defaultWeight: 500,
      weights: Object.freeze([400, 700]),
      variable: true
    }),
    license: Object.freeze({
      spdx: 'OFL-1.1',
      attribution: 'Dancing Script — Copyright 2016 The Dancing Script Project Authors (https://github.com/googlefonts/DancingScript), Reserved Font Name "Dancing Script", SIL Open Font License 1.1.',
      licenseFile: 'assets/fonts/handwriting/dancing-script/OFL.txt',
      source: 'https://raw.githubusercontent.com/google/fonts/main/ofl/dancingscript/DancingScript[wght].ttf',
      distributor: DISTRIBUTOR
    })
  }),
  Object.freeze({
    fontId: 'gloria-hallelujah',
    family: 'Gloria Hallelujah',
    signature: 'messy|0.92|false|400',
    category: 'messy',
    bundled: false,
    verifiedFrom: CATALOG_PROVENANCE,
    preview: Object.freeze({
      cssFamily: 'FB Hand gloria-hallelujah',
      cssStack: '"FB Hand gloria-hallelujah", "Gloria Hallelujah", cursive',
      sample: SAMPLE,
      sampleScale: 0.92,
      categoryLabel: 'Messy student notes',
      defaultWeight: 400,
      weights: Object.freeze([400]),
      variable: false
    }),
    license: Object.freeze({
      spdx: 'OFL-1.1',
      attribution: 'Gloria Hallelujah — Copyright (c) 2010 Kimberly Geswein (kimberlygeswein.com), SIL Open Font License 1.1.',
      licenseFile: 'assets/fonts/handwriting/gloria-hallelujah/OFL.txt',
      source: 'https://raw.githubusercontent.com/google/fonts/main/ofl/gloriahallelujah/GloriaHallelujah.ttf',
      distributor: DISTRIBUTOR
    })
  }),
  Object.freeze({
    fontId: 'kalam',
    family: 'Kalam',
    signature: 'notebook|0.96|false|400',
    category: 'notebook',
    bundled: false,
    verifiedFrom: CATALOG_PROVENANCE,
    preview: Object.freeze({
      cssFamily: 'FB Hand kalam',
      cssStack: '"FB Hand kalam", "Kalam", cursive',
      sample: SAMPLE,
      sampleScale: 0.96,
      categoryLabel: 'Clean notebook writing',
      defaultWeight: 400,
      weights: Object.freeze([400, 700]),
      variable: false
    }),
    license: Object.freeze({
      spdx: 'OFL-1.1',
      attribution: 'Kalam — Copyright (c) 2014 Indian Type Foundry (info@indiantypefoundry.com), SIL Open Font License 1.1.',
      licenseFile: 'assets/fonts/handwriting/kalam/OFL.txt',
      source: 'https://raw.githubusercontent.com/google/fonts/main/ofl/kalam/Kalam-Regular.ttf',
      distributor: DISTRIBUTOR
    })
  }),
  Object.freeze({
    fontId: 'just-another-hand',
    family: 'Just Another Hand',
    signature: 'quick|1.35|false|400',
    category: 'quick',
    bundled: false,
    verifiedFrom: CATALOG_PROVENANCE,
    preview: Object.freeze({
      cssFamily: 'FB Hand just-another-hand',
      cssStack: '"FB Hand just-another-hand", "Just Another Hand", cursive',
      sample: SAMPLE,
      sampleScale: 1.35,
      categoryLabel: 'Quick informal writing',
      defaultWeight: 400,
      weights: Object.freeze([400]),
      variable: false
    }),
    license: Object.freeze({
      spdx: 'Apache-2.0',
      attribution: 'Just Another Hand — Apache License 2.0, Google Fonts apache/justanotherhand. The repository licence file contains the stock Apache text and no author line; no author is claimed here.',
      licenseFile: 'assets/fonts/handwriting/just-another-hand/LICENSE.txt',
      source: 'https://raw.githubusercontent.com/google/fonts/main/apache/justanotherhand/JustAnotherHand-Regular.ttf',
      distributor: DISTRIBUTOR
    })
  }),
  Object.freeze({
    fontId: 'permanent-marker',
    family: 'Permanent Marker',
    signature: 'marker|0.86|false|400',
    category: 'marker',
    bundled: false,
    verifiedFrom: CATALOG_PROVENANCE,
    preview: Object.freeze({
      cssFamily: 'FB Hand permanent-marker',
      cssStack: '"FB Hand permanent-marker", "Permanent Marker", cursive',
      sample: SAMPLE,
      sampleScale: 0.86,
      categoryLabel: 'Bold marker handwriting',
      defaultWeight: 400,
      weights: Object.freeze([400]),
      variable: false
    }),
    license: Object.freeze({
      spdx: 'Apache-2.0',
      attribution: 'Permanent Marker — Apache License 2.0, Google Fonts apache/permanentmarker. The repository licence file contains the stock Apache text and no author line; no author is claimed here.',
      licenseFile: 'assets/fonts/handwriting/permanent-marker/LICENSE.txt',
      source: 'https://raw.githubusercontent.com/google/fonts/main/apache/permanentmarker/PermanentMarker-Regular.ttf',
      distributor: DISTRIBUTOR
    })
  }),
  Object.freeze({
    fontId: 'gochi-hand',
    family: 'Gochi Hand',
    signature: 'decorative|1|false|400',
    category: 'decorative',
    bundled: false,
    verifiedFrom: CATALOG_PROVENANCE,
    preview: Object.freeze({
      cssFamily: 'FB Hand gochi-hand',
      cssStack: '"FB Hand gochi-hand", "Gochi Hand", cursive',
      sample: SAMPLE,
      sampleScale: 1.0,
      categoryLabel: 'Decorative handwriting',
      defaultWeight: 400,
      weights: Object.freeze([400]),
      variable: false
    }),
    license: Object.freeze({
      spdx: 'OFL-1.1',
      attribution: 'Gochi Hand — Copyright (c) 2011 Juan Pablo del Peral (juandelperal@htfonts.com), SIL Open Font License 1.1.',
      licenseFile: 'assets/fonts/handwriting/gochi-hand/OFL.txt',
      source: 'https://raw.githubusercontent.com/google/fonts/main/ofl/gochihand/GochiHand-Regular.ttf',
      distributor: DISTRIBUTOR
    })
  }),
  Object.freeze({
    fontId: 'homemade-apple',
    family: 'Homemade Apple',
    signature: 'cursive|0.86|false|400',
    category: 'cursive',
    bundled: false,
    verifiedFrom: CATALOG_PROVENANCE,
    preview: Object.freeze({
      cssFamily: 'FB Hand homemade-apple',
      cssStack: '"FB Hand homemade-apple", "Homemade Apple", cursive',
      sample: SAMPLE,
      sampleScale: 0.86,
      categoryLabel: 'Cursive handwriting',
      defaultWeight: 400,
      weights: Object.freeze([400]),
      variable: false
    }),
    license: Object.freeze({
      spdx: 'Apache-2.0',
      attribution: 'Homemade Apple — Apache License 2.0, Google Fonts apache/homemadeapple. The repository licence file contains the stock Apache text and no author line; no author is claimed here.',
      licenseFile: 'assets/fonts/handwriting/homemade-apple/LICENSE.txt',
      source: 'https://raw.githubusercontent.com/google/fonts/main/apache/homemadeapple/HomemadeApple-Regular.ttf',
      distributor: DISTRIBUTOR
    })
  }),
  Object.freeze({
    fontId: 'caveat-brush',
    family: 'Caveat Brush',
    signature: 'marker|0.88|false|400',
    category: 'marker',
    bundled: false,
    verifiedFrom: CATALOG_PROVENANCE,
    preview: Object.freeze({
      cssFamily: 'FB Hand caveat-brush',
      cssStack: '"FB Hand caveat-brush", "Caveat Brush", cursive',
      sample: SAMPLE,
      sampleScale: 0.88,
      categoryLabel: 'Bold marker handwriting',
      defaultWeight: 400,
      weights: Object.freeze([400]),
      variable: false
    }),
    license: Object.freeze({
      spdx: 'OFL-1.1',
      attribution: 'Caveat Brush — Copyright 2015 Google Inc. All Rights Reserved., SIL Open Font License 1.1.',
      licenseFile: 'assets/fonts/handwriting/caveat-brush/OFL.txt',
      source: 'https://raw.githubusercontent.com/google/fonts/main/ofl/caveatbrush/CaveatBrush-Regular.ttf',
      distributor: DISTRIBUTOR
    })
  })
]);

const FONT_BY_ID = new Map(FONT_CATALOG.map((f) => [f.fontId, f]));
const DEFAULT_FONT_ID = 'caveat';

// ---------------------------------------------------------------------------
// Small pure helpers
// ---------------------------------------------------------------------------

function clone(value) {
  if (value == null) return value;
  return JSON.parse(JSON.stringify(value));
}

function isPlainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function hasOwn(obj, key) {
  return Object.prototype.hasOwnProperty.call(obj, key);
}

function fontById(fontId) {
  return FONT_BY_ID.get(String(fontId || '')) || null;
}

function fontDescriptors(filter) {
  const f = isPlainObject(filter) ? filter : {};
  const q = asString(f.query, 'query', 200);
  const needle = q ? q.toLowerCase() : null;
  const category = asString(f.category, 'category', 100);
  const list = FONT_CATALOG.filter((descriptor) => {
    if (category && descriptor.category !== category) return false;
    if (!needle) return true;
    return (
      descriptor.fontId.toLowerCase().includes(needle) ||
      descriptor.family.toLowerCase().includes(needle) ||
      descriptor.category.toLowerCase().includes(needle) ||
      descriptor.license.spdx.toLowerCase().includes(needle)
    );
  });
  return clone(list);
}

// ---------------------------------------------------------------------------
// Validation + normalization
// ---------------------------------------------------------------------------

function normalizeKind(value, fallback) {
  if (value === undefined || value === null) {
    if (fallback && KINDS.includes(fallback)) return fallback;
    return 'text-box';
  }
  const k = String(value);
  if (!KINDS.includes(k)) throw fail(`kind must be one of ${KINDS.join(', ')}`, 'EINVAL');
  return k;
}

function normalizeColor(value, fallback) {
  const raw = value === undefined || value === null ? (fallback || LIMITS.defaultColor) : String(value).trim();
  const m = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(raw);
  if (!m) throw fail('color must be a #rgb or #rrggbb hex string', 'EINVAL');
  const hex = m[1].length === 3
    ? m[1].split('').map((c) => c + c).join('')
    : m[1];
  return `#${hex.toLowerCase()}`;
}

function normalizeRotation(value, fallback) {
  if (value === undefined || value === null) {
    return Number.isFinite(fallback) ? normalizeRotation(fallback, 0) : 0;
  }
  const deg = clamp(value, -3600, 3600, 0);
  return ((deg % 360) + 360) % 360;
}

/**
 * Style fields required by the feature: fontId, size, color, rotation,
 * clear|messy variant, transparent background, box width. Extra fields
 * (weight, align, seed) are additive and keep parity with the existing
 * renderer's `mode`/`weight` vocabulary.
 */
function normalizeStyle(input, options) {
  const opts = isPlainObject(options) ? options : {};
  const src = isPlainObject(input) ? input : {};
  const base = isPlainObject(opts.base) ? opts.base : {};
  const pick = (key) => (hasOwn(src, key) ? src[key] : base[key]);

  const fontId = hasOwn(src, 'fontId') ? String(src.fontId) : (base.fontId || DEFAULT_FONT_ID);
  const font = fontById(fontId);
  if (!font) throw fail(`Unknown handwriting fontId: ${fontId}`, 'EINVAL');

  const variantRaw = pick('variant');
  const variant = variantRaw === undefined || variantRaw === null
    ? 'clear'
    : String(variantRaw);
  if (!VARIANTS.includes(variant)) throw fail("variant must be 'clear' or 'messy'", 'EINVAL');

  const transparentRaw = pick('transparent');
  const transparent = transparentRaw === undefined || transparentRaw === null ? true : Boolean(transparentRaw);

  const alignRaw = pick('align');
  const align = alignRaw === undefined || alignRaw === null ? 'left' : String(alignRaw);
  if (!ALIGNMENTS.includes(align)) throw fail('align must be left, center, or right', 'EINVAL');

  const weightRaw = pick('weight');
  const weight = weightRaw === undefined || weightRaw === null
    ? font.preview.defaultWeight
    : Math.trunc(clamp(weightRaw, 100, 900, font.preview.defaultWeight));

  const seedRaw = pick('seed');
  const seed = Math.trunc(clamp(seedRaw, 0, 2147483647, 0));

  return {
    fontId: font.fontId,
    size: Math.trunc(clamp(pick('size'), LIMITS.minSize, LIMITS.maxSize, LIMITS.defaultSize)),
    color: normalizeColor(pick('color'), LIMITS.defaultColor),
    rotation: normalizeRotation(pick('rotation'), base.rotation),
    variant,
    transparent,
    // Preserve the caller's background descriptor verbatim when supplied;
    // `transparent` is the normal Batch 5 value for overlay text.
    background: hasOwn(src, 'background') ? String(src.background) : (transparent ? 'transparent' : null),
    boxWidth: clamp(pick('boxWidth'), LIMITS.minBoxWidth, 1, LIMITS.defaultBoxWidth),
    // Additive compatibility with renderer/annotate/handwriting-layer.js.
    weight,
    align,
    seed,
    mode: variant === 'messy' ? 'natural' : 'exact'
  };
}

/**
 * Placement is ALWAYS normalized 0..1 on the original PDF page. `rect:
 * {x,y,w,h}` is accepted as an alias for x/y/width/height. Out-of-range
 * numbers clamp; non-finite values fall back deterministically; the box is
 * shrunk so it cannot run off the page.
 */
function normalizePlacement(input, options) {
  const opts = isPlainObject(options) ? options : {};
  if (!isPlainObject(input)) input = {};
  const base = isPlainObject(opts.base) ? opts.base : {};
  const rect = isPlainObject(input.rect) ? input.rect : {};
  const pick = (key) => {
    if (hasOwn(input, key)) return input[key];
    if (hasOwn(rect, key === 'width' ? 'w' : key === 'height' ? 'h' : key)) {
      return rect[key === 'width' ? 'w' : key === 'height' ? 'h' : key];
    }
    return base[key];
  };

  const x = clamp(pick('x'), 0, 1, 0);
  const y = clamp(pick('y'), 0, 1, 0);
  const width = clamp(pick('width'), LIMITS.minBoxWidth, 1, LIMITS.defaultBoxWidth);
  const height = clamp(pick('height'), LIMITS.minBoxWidth, 1, LIMITS.defaultBoxHeight);

  const pageRaw = pick('page');
  const page = Math.max(1, Math.round(clamp(pageRaw, 1, 1000000, 1)));

  return {
    x,
    y,
    width: Math.min(width, 1 - x),
    height: Math.min(height, 1 - y),
    page
  };
}

function normalizeText(value, fallback) {
  if (value === undefined || value === null) return typeof fallback === 'string' ? fallback : '';
  if (typeof value !== 'string') throw fail('text must be a string', 'EINVAL');
  return value.slice(0, LIMITS.maxTextChars);
}

function normalizeMetadata(value, fallback) {
  if (value === undefined || value === null) {
    return isPlainObject(fallback) ? clone(fallback) : {};
  }
  if (!isPlainObject(value)) throw fail('metadata must be a plain object', 'EINVAL');
  const encoded = JSON.stringify(value);
  if (encoded.length > LIMITS.maxMetadataChars) {
    throw fail(`metadata exceeds ${LIMITS.maxMetadataChars} characters`, 'EINVAL');
  }
  return clone(value);
}

function normalizeBookId(value, fallback) {
  if (value === undefined || value === null) {
    return fallback === undefined ? null : asId(fallback, 'bookId');
  }
  return asId(value, 'bookId');
}

function assertOverlaySafe(input) {
  if (!isPlainObject(input)) return;
  for (const key of OVERLAY_FORBIDDEN_KEYS) {
    if (hasOwn(input, key)) throw fail(`overlay records may not carry '${key}'`, 'EINVAL');
  }
}

/** Project a stored record into the exact shape the renderer may consume. */
function toOverlayDescriptor(record) {
  if (!isPlainObject(record)) throw fail('record must be an object', 'EINVAL');
  assertOverlaySafe(record);
  return {
    id: record.id == null ? null : asId(record.id, 'id'),
    overlay: clone(OVERLAY_ONLY),
    kind: record.kind,
    page: record.placement ? record.placement.page : record.page,
    placement: clone(record.placement || {}),
    style: clone(record.style || {}),
    text: typeof record.text === 'string' ? record.text : '',
    metadata: clone(record.metadata || {})
  };
}

// ---------------------------------------------------------------------------
// Search (pure; deterministic)
// ---------------------------------------------------------------------------

const SEARCH_WEIGHTS = Object.freeze({
  text: 5,
  metadata: 3,
  kind: 2,
  fontId: 2,
  family: 1
});

function haystacks(record) {
  const r = isPlainObject(record) ? record : {};
  const font = fontById(r.style && r.style.fontId);
  return {
    text: typeof r.text === 'string' ? r.text.toLowerCase() : '',
    metadata: JSON.stringify(r.metadata || {}).toLowerCase(),
    kind: String(r.kind || '').toLowerCase(),
    fontId: String((r.style && r.style.fontId) || '').toLowerCase(),
    family: font ? font.family.toLowerCase() : ''
  };
}

/**
 * AND-token search over text/metadata/kind/font. Returns
 * `{ record, score, matchedFields }` sorted by score desc then numeric id asc.
 * O(n * tokens * fields); the per-field index is a Map lookup and font
 * resolution is O(1).
 */
function searchRecords(records, query) {
  const q = asString(query, 'query', 500);
  if (!q) throw fail('query must be a non-empty string', 'EINVAL');
  const tokens = q.toLowerCase().split(/\s+/).filter(Boolean);
  const out = [];
  for (const record of (Array.isArray(records) ? records : [])) {
    if (!isPlainObject(record)) continue;
    const fields = haystacks(record);
    let score = 0;
    const matchedFields = [];
    let all = true;
    for (const token of tokens) {
      let tokenMatched = false;
      for (const key of Object.keys(SEARCH_WEIGHTS)) {
        const hay = fields[key];
        const at = hay.indexOf(token);
        if (at >= 0) {
          tokenMatched = true;
          score += SEARCH_WEIGHTS[key];
          if (!matchedFields.includes(key)) matchedFields.push(key);
        }
      }
      if (!tokenMatched) {
        all = false;
        break;
      }
    }
    if (all) out.push({ record, score, matchedFields: matchedFields.sort() });
  }
  out.sort((a, b) => (b.score - a.score) || ((a.record.id || 0) - (b.record.id || 0)));
  return out;
}

module.exports = Object.freeze({
  FEATURE,
  SAMPLE,
  DISTRIBUTOR,
  CATALOG_PROVENANCE,
  KINDS,
  VARIANTS,
  OVERLAY_ONLY,
  OVERLAY_FORBIDDEN_KEYS,
  ALIGNMENTS,
  LIMITS,
  FONT_CATALOG,
  DEFAULT_FONT_ID,
  SEARCH_WEIGHTS,
  fontById,
  fontDescriptors,
  isPlainObject,
  clone,
  assertOverlaySafe,
  toOverlayDescriptor,
  normalizeKind,
  normalizeColor,
  normalizeRotation,
  normalizeStyle,
  normalizePlacement,
  normalizeText,
  normalizeMetadata,
  normalizeBookId,
  searchRecords,
  parsePageRef
});
