/* ============================================================================
   Paper Texture Library: the contract.

   Every other module in `main/paper/` and the whole renderer surface read their
   nouns from this file, so a slider, a database column and an IPC parameter
   cannot disagree about what "grain" means or where its range ends.

   Two rules live here and nowhere else:

     1. **The style ranges.** `STYLE_FIELDS` is the only description of a paper
        customisation. The renderer receives it verbatim over IPC and renders
        the sliders from it, so adding a field is a one-file change.
     2. **The size and format limits.** A texture is user-supplied bytes and
        network-supplied bytes; both are bounded before anything is written or
        decoded.
   ========================================================================== */

/** The four built-in families. Order is the order the UI shows them in. */
const PAPER_CATEGORIES = [
  {
    id: 'vintage',
    label: 'Vintage',
    blurb: 'Paper that has already lived somewhere else: aged, foxed, sun-bleached.'
  },
  {
    id: 'academic',
    label: 'Academic',
    blurb: 'Working paper. Ruled, gridded, punched, ready for a margin note.'
  },
  {
    id: 'everyday',
    label: 'Everyday',
    blurb: 'The quiet stock: white, cream, dotted, blank, college-ruled.'
  },
  {
    id: 'creative',
    label: 'Creative',
    blurb: 'Tooth, deckle and fibre. Paper you can hear when you turn it.'
  }
];

/**
 * The customisation contract.
 *
 * `default` is what a paper gets when the reader has not touched it. `lo`/`hi`
 * are hard bounds: the normaliser clamps, it never throws, because a slider is
 * a continuous input and an out-of-range value is a UI accident, not an attack.
 */
const STYLE_FIELDS = [
  {
    id: 'color',
    kind: 'color',
    label: 'Paper colour',
    help: 'Tints the stock without replacing the texture.',
    default: null
  },
  {
    id: 'intensity',
    kind: 'range',
    label: 'Texture intensity',
    help: 'How strongly the fibre and mottle of the paper read.',
    default: 0.5, lo: 0, hi: 1, step: 0.05
  },
  {
    id: 'grain',
    kind: 'range',
    label: 'Grain visibility',
    help: 'Fine tooth, the part that catches light at an angle.',
    default: 0.35, lo: 0, hi: 1, step: 0.05
  },
  {
    id: 'brightness',
    kind: 'range',
    label: 'Brightness',
    help: 'Lifts or lowers the page under the ink.',
    default: 0, lo: -0.5, hi: 0.5, step: 0.02
  },
  {
    id: 'contrast',
    kind: 'range',
    label: 'Contrast',
    help: 'Separates the ink from the stock.',
    default: 0, lo: -0.5, hi: 0.5, step: 0.02
  },
  {
    id: 'opacity',
    kind: 'range',
    label: 'Opacity',
    help: 'Lets the texture sit back over the page content.',
    default: 1, lo: 0.1, hi: 1, step: 0.05
  },
  {
    id: 'edge',
    kind: 'select',
    label: 'Page edge',
    help: 'How a sheet ends.',
    default: 'soft',
    options: [
      { id: 'square', label: 'Square cut' },
      { id: 'soft', label: 'Soft' },
      { id: 'deckle', label: 'Deckle' },
      { id: 'torn', label: 'Torn' },
      { id: 'gilt', label: 'Gilt' }
    ]
  },
  {
    id: 'edgeStrength',
    kind: 'range',
    label: 'Edge strength',
    help: 'The depth of the cut, feather or gilding.',
    default: 0.35, lo: 0, hi: 1, step: 0.05
  },
  {
    id: 'thickness',
    kind: 'range',
    label: 'Paper thickness',
    help: 'The sliver of page edge under the sheet.',
    default: 0.4, lo: 0, hi: 1, step: 0.05
  },
  {
    id: 'shadow',
    kind: 'range',
    label: 'Background shadow',
    help: 'The weight of the sheet on the desk.',
    default: 0.45, lo: 0, hi: 1, step: 0.05
  }
];

/** Ids of every style field, for the opaque-passthrough guard in ipc. */
const STYLE_FIELD_IDS = STYLE_FIELDS.map((field) => field.id);

/** The neutral appearance: white stock, no texture, no tint. */
const NEUTRAL_STYLE = {
  color: null,
  intensity: 0,
  grain: 0,
  brightness: 0,
  contrast: 0,
  opacity: 1,
  edge: 'square',
  edgeStrength: 0,
  thickness: 0,
  shadow: 0.2
};

/** Texture bytes. A paper scan is a photograph; 32 MiB is generous and finite. */
const MAX_TEXTURE_BYTES = 32 * 1024 * 1024;
/** Longest edge accepted for an imported texture, in pixels. */
const MAX_TEXTURE_EDGE = 8192;

/** Formats a texture may arrive in, by magic bytes — never by extension. */
const ACCEPTED_TEXTURE_TYPES = [
  { mime: 'image/png', ext: '.png', signatures: [[0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]] },
  { mime: 'image/jpeg', ext: '.jpg', signatures: [[0xff, 0xd8, 0xff]] },
  { mime: 'image/webp', ext: '.webp', signatures: [[0x52, 0x49, 0x46, 0x46]], riff: 'WEBP' },
  { mime: 'image/gif', ext: '.gif', signatures: [[0x47, 0x49, 0x46, 0x38]] },
  { mime: 'image/bmp', ext: '.bmp', signatures: [[0x42, 0x4d]] },
  { mime: 'image/tiff', ext: '.tiff', signatures: [[0x49, 0x49, 0x2a, 0x00], [0x4d, 0x4d, 0x00, 0x2a]] },
  { mime: 'image/avif', ext: '.avif', signatures: [] }
];

/** A file dialog filter built from the same list, so the two cannot drift. */
const TEXTURE_DIALOG_FILTERS = [
  { name: 'Paper textures', extensions: ['png', 'jpg', 'jpeg', 'webp', 'gif', 'bmp', 'tif', 'tiff', 'avif'] }
];

/** Thumbnail geometry: one size, content-addressed, cached forever. */
const THUMB_EDGE = 320;
const THUMB_QUALITY = 78;

/** Online sources. `keyEnv` names the environment variable a key may come from. */
const SOURCES = [
  {
    id: 'openverse',
    label: 'Openverse',
    blurb: 'A CC-licensed image index across hundreds of museums, archives and photo sites.',
    homepage: 'https://openverse.org',
    licensePolicy: 'cc',
    requiresKey: false
  },
  {
    id: 'wikimedia',
    label: 'Wikimedia Commons',
    blurb: 'Scanned paper, manuscript leaves and facsimiles from the Commons image corpus.',
    homepage: 'https://commons.wikimedia.org',
    licensePolicy: 'cc',
    requiresKey: false
  },
  {
    id: 'ambientcg',
    label: 'ambientCG',
    blurb: 'CC0 material scans. Full PBR sets are reduced to their colour map on import.',
    homepage: 'https://ambientcg.com',
    licensePolicy: 'cc0',
    requiresKey: false
  },
  {
    id: 'polyhaven',
    label: 'Poly Haven',
    blurb: 'A small, high-quality CC0 library. Surfaces and paper-adjacent fabrics.',
    homepage: 'https://polyhaven.com',
    licensePolicy: 'cc0',
    requiresKey: false
  },
  {
    id: 'unsplash',
    label: 'Unsplash',
    blurb: 'Editorial photography under the Unsplash License. Needs a free access key.',
    homepage: 'https://unsplash.com',
    licensePolicy: 'unsplash',
    requiresKey: true,
    keyEnv: 'FLIPBOOK_UNSPLASH_KEY'
  }
];

const SOURCE_IDS = SOURCES.map((source) => source.id);

/** Search page size. Small enough that a preview grid stays light. */
const SEARCH_PAGE_SIZE = 24;
/** How long a search answer is reused before the source is asked again. */
const SEARCH_TTL_MS = 10 * 60 * 1000;
/** Network ceiling for one texture, in bytes. */
const MAX_DOWNLOAD_BYTES = MAX_TEXTURE_BYTES;
/** Politeness: concurrent requests per source. */
const SOURCE_CONCURRENCY = 3;

/** Appearance scopes. `global` is the default for every journal that has none. */
const SCOPES = ['global', 'journal', 'page'];

module.exports = {
  PAPER_CATEGORIES,
  STYLE_FIELDS,
  STYLE_FIELD_IDS,
  NEUTRAL_STYLE,
  MAX_TEXTURE_BYTES,
  MAX_TEXTURE_EDGE,
  ACCEPTED_TEXTURE_TYPES,
  TEXTURE_DIALOG_FILTERS,
  THUMB_EDGE,
  THUMB_QUALITY,
  SOURCES,
  SOURCE_IDS,
  SEARCH_PAGE_SIZE,
  SEARCH_TTL_MS,
  MAX_DOWNLOAD_BYTES,
  SOURCE_CONCURRENCY,
  SCOPES
};
