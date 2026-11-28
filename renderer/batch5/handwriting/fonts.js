/**
 * renderer/batch5/handwriting/fonts.js — optional font-style resolver.
 *
 * Feature 49 (Handwriting, typography & visual annotation) — renderer UI.
 *
 * This module owns NO font binary. It curates ten visibly different writing
 * styles and resolves each one against the reader's EXISTING catalogue at
 * `renderer/annotate/handwriting-fonts.js` (feature-detected as
 * `window.HandwritingFonts`). When that catalogue is unavailable, a plain
 * operating-system font stack is used. Nothing is fetched or bundled here.
 *
 * Safe in a browser IIFE context and in bare Node (`node --check`, or
 * `require()` for a headless probe): no DOM access at module load.
 */
(() => {
  'use strict';

  /** Sample sentence used by both the gallery cards and the large preview. */
  const SAMPLE = 'The quick brown fox jumps over the lazy dog 0123456789';

  /**
   * Ten curated styles. `slug` is the key into the existing catalogue, so a
   * licensed OFL/Apache font is used whenever the catalogue has been loaded.
   * `stack` is a system-font fallback — those fonts ship with the OS and are
   * never redistributed by this feature. `tone` drives the clear/messy split.
   */
  const STYLES = Object.freeze([
    {
      id: 'clear-natural', slug: 'caveat', name: 'Caveat', tone: 'clear',
      category: 'Natural handwriting', stack: '"Bradley Hand", "Segoe Print", cursive', sampleScale: 1.0
    },
    {
      id: 'messy-indie', slug: 'indie-flower', name: 'Indie Flower', tone: 'messy',
      category: 'Loose student notes', stack: '"Chalkboard SE", "Comic Sans MS", cursive', sampleScale: 1.0
    },
    {
      id: 'clear-notebook', slug: 'patrick-hand', name: 'Patrick Hand', tone: 'clear',
      category: 'Clean notebook', stack: '"Marker Felt", "Segoe Print", cursive', sampleScale: 1.0
    },
    {
      id: 'messy-gloria', slug: 'gloria-hallelujah', name: 'Gloria Hallelujah', tone: 'messy',
      category: 'Messy margin scrawl', stack: '"Chalkboard SE", "Comic Sans MS", cursive', sampleScale: 0.92
    },
    {
      id: 'marker-bold', slug: 'permanent-marker', name: 'Permanent Marker', tone: 'messy',
      category: 'Bold marker', stack: '"Marker Felt", "Arial Rounded MT Bold", sans-serif', sampleScale: 0.86
    },
    {
      id: 'flowing-cursive', slug: 'dancing-script', name: 'Dancing Script', tone: 'clear',
      category: 'Flowing cursive', stack: '"Snell Roundhand", "Apple Chancery", "Segoe Script", cursive', sampleScale: 0.95
    },
    {
      id: 'technical', slug: 'architects-daughter', name: "Architect's Daughter", tone: 'clear',
      category: 'Technical notes', stack: '"Bradley Hand", "Comic Sans MS", cursive', sampleScale: 0.98
    },
    {
      id: 'quick-scribble', slug: 'reenie-beanie', name: 'Reenie Beanie', tone: 'messy',
      category: 'Quick scribble', stack: '"Marker Felt", "Chalkboard SE", cursive', sampleScale: 1.0
    },
    {
      id: 'brush', slug: 'caveat-brush', name: 'Caveat Brush', tone: 'messy',
      category: 'Soft brush lettering', stack: '"Brush Script MT", "Segoe Script", cursive', sampleScale: 0.88
    },
    {
      id: 'fine-natural', slug: 'shadows-into-light', name: 'Shadows Into Light', tone: 'clear',
      category: 'Fine natural pen', stack: '"Bradley Hand", "Segoe Print", cursive', sampleScale: 1.0
    }
  ]);

  /** The reader's catalogue is read-only from this feature's point of view. */
  function catalog() {
    if (typeof window === 'undefined') return null;
    const candidate = window.HandwritingFonts;
    return candidate && typeof candidate.bySlug === 'function' ? candidate : null;
  }

  /**
   * Return resolved copies of `styles` (defaults to the curated ten).
   * Every returned entry carries `cssFamily`, `license`, `source`,
   * `licenseFile` and `available` so the UI can show honest attribution.
   */
  function decorate(styles) {
    const source = Array.isArray(styles) ? styles : STYLES;
    const cat = catalog();
    return source.map((entry) => {
      const font = cat ? cat.bySlug(entry.slug) : null;
      const family = font && typeof cat.cssFamily === 'function'
        ? cat.cssFamily(entry.slug)
        : null;
      return Object.assign({}, entry, {
        family: family || entry.stack,
        cssFamily: family ? '"' + family + '", ' + entry.stack : entry.stack,
        license: font ? font.license : 'System font — supplied by the OS, not bundled',
        source: font && cat.CATALOG && cat.CATALOG.distributor
          ? cat.CATALOG.distributor
          : 'Operating-system font stack',
        licenseFile: font ? font.licenseFile : null,
        sampleScale: font && font.sampleScale ? font.sampleScale : entry.sampleScale,
        available: Boolean(font)
      });
    });
  }

  /**
   * Ask the existing catalogue to load a family. Rejections are swallowed:
   * the system stack remains a usable preview in every failure mode.
   */
  function ensureLoaded(style) {
    const cat = catalog();
    if (cat && typeof cat.loadFamily === 'function' && style && style.slug) {
      try {
        return Promise.resolve(cat.loadFamily(style.slug)).catch(() => []);
      } catch (_) {
        return Promise.resolve([]);
      }
    }
    return Promise.resolve([]);
  }

  function byId(styles, id) {
    const list = Array.isArray(styles) ? styles : STYLES;
    return list.find((s) => s.id === id) || list[0] || null;
  }

  const api = Object.freeze({
    SAMPLE,
    STYLES,
    catalog,
    decorate,
    ensureLoaded,
    byId
  });

  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (typeof window !== 'undefined') window.Batch5HandwritingFonts = api;
})();
