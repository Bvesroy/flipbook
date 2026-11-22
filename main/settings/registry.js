/* ============================================================================
   Settings: the registry.

   One list of descriptors is the single source of truth for six implementation
   areas: what a setting is called, what it defaults to, how it is validated, the
   words a search should match, which agent owns it, and whether the control may
   exist at all (a descriptor whose feature is not in this build carries
   `unavailable` and is drawn disabled rather than pretending).

   Registration happens at boot from `descriptors/*.js`. Duplicate ids and
   malformed descriptors throw: a settings system that silently drops a
   descriptor is worse than one that refuses to start, because the missing
   setting shows up later as "my preference does not stick".
   ========================================================================== */

const { isValidId, isPlainObject, validateDescriptor } = require('./validate');

/** Sidebar order. A category not listed here still registers; it is appended. */
const CATEGORIES = [
  { id: 'general', name: 'General', icon: 'gearshape' },
  { id: 'appearance', name: 'Appearance', icon: 'paintbrush' },
  { id: 'reader', name: 'PDF Reader', icon: 'book' },
  { id: 'pageturn', name: 'Page Turn', icon: 'rectangle_on_rectangle_angled' },
  { id: 'journal', name: 'Journal', icon: 'pencil' },
  { id: 'handwriting', name: 'Handwriting & Fonts', icon: 'textformat' },
  { id: 'voice', name: 'Voice & Dictation', icon: 'mic' },
  { id: 'ai', name: 'Flipbook AI', icon: 'sparkles' },
  { id: 'discovery', name: 'Discovery', icon: 'magnifyingglass' },
  { id: 'library', name: 'Library & Files', icon: 'square_grid_2x2' },
  { id: 'offline', name: 'Offline & Storage', icon: 'internaldrive' },
  { id: 'cloud', name: 'Cloud & Sync', icon: 'cloud' },
  { id: 'backup', name: 'Import, Export & Backup', icon: 'archivebox' },
  { id: 'shortcuts', name: 'Keyboard Shortcuts', icon: 'keyboard' },
  { id: 'gestures', name: 'Trackpad & Gestures', icon: 'hand_point_up' },
  { id: 'notifications', name: 'Notifications', icon: 'bell' },
  { id: 'privacy', name: 'Privacy & Security', icon: 'lock' },
  { id: 'diagnostics', name: 'Performance', icon: 'waveform_path' },
  { id: 'accessibility', name: 'Accessibility', icon: 'accessibility' },
  { id: 'account', name: 'Account', icon: 'person_crop_circle' },
  { id: 'about', name: 'About', icon: 'info_circle' }
];

/** Category metadata used for a sidebar entry: name, glyph and description. */
const CATEGORY_BY_ID = new Map(CATEGORIES.map((entry, index) => [entry.id, { ...entry, order: index }]));

const CATEGORY_BLURB = {
  general: 'How Flipbook starts, saves and behaves day to day.',
  appearance: 'Theme, accent colour, density and motion across the whole app.',
  reader: 'How PDF pages are laid out, zoomed and annotated.',
  pageturn: 'The flip itself: speed, sound and how far a swipe must travel.',
  journal: 'Writing surface, autosave and the journal page turn.',
  handwriting: 'Pens, ink, stroke smoothing and the fonts the journal offers.',
  voice: 'Dictation language, punctuation and where transcripts go.',
  ai: 'Which models Flipbook AI may use, and what it may read.',
  discovery: 'Sources searched for books and papers, and their order.',
  library: 'Grid, sorting, thumbnails and file handling.',
  offline: 'What is kept on this Mac, and what may be removed.',
  cloud: 'Google Drive connection, sync direction and conflict rules.',
  backup: 'Export, import and full backups of your library and settings.',
  shortcuts: 'Every keyboard command, and the keys that run it.',
  gestures: 'Trackpad scrolling, pinching and page-turn swipes.',
  notifications: 'What Flipbook tells you, and how loudly.',
  privacy: 'History, credentials and what leaves this Mac.',
  diagnostics: 'Measured memory, CPU, storage and service health.',
  accessibility: 'Contrast, motion, focus and text size.',
  account: 'Your Flipbook plan and the devices using it.',
  about: 'Version, update channel, credits and licences.'
};

for (const [id, entry] of CATEGORY_BY_ID) {
  if (CATEGORY_BLURB[id]) CATEGORY_BY_ID.set(id, { ...entry, description: CATEGORY_BLURB[id] });
}

function lower(value) {
  return String(value == null ? '' : value)
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase();
}

function createRegistry({ categories = CATEGORIES } = {}) {
  const byId = new Map();
  const modules = new Map();
  // Precomputed lowercase haystacks: search runs on every keystroke in a sheet
  // of a few hundred rows, so the normalisation happens once, at registration.
  const index = [];
  const categoryOrder = categories.map((entry) => entry.id);
  const extraCategories = [];

  function categoryMeta(id) {
    const known = CATEGORY_BY_ID.get(id);
    if (known) return known;
    const extra = extraCategories.find((entry) => entry.id === id);
    if (extra) return extra;
    return { id, name: id.replace(/(^|[^a-z])([a-z])/g, (m, p, c) => `${p ? ' ' : ''}${c.toUpperCase()}`), order: 900 + extraCategories.length };
  }

  /** Register one domain's descriptors as a unit, so a failure names the module. */
  function registerModule({ id, owner, descriptors } = {}) {
    if (typeof id !== 'string' || !id) throw new Error('settings module needs an id');
    if (modules.has(id)) throw new Error(`settings module "${id}" is already registered`);
    if (!Array.isArray(descriptors) || descriptors.length === 0) {
      throw new Error(`settings module "${id}" has no descriptors`);
    }

    const prepared = [];
    for (const descriptor of descriptors) {
      validateDescriptor(descriptor);
      if (byId.has(descriptor.id)) {
        throw new Error(`settings id "${descriptor.id}" is already registered by "${byId.get(descriptor.id).module}"`);
      }
      if (!CATEGORY_BY_ID.has(descriptor.category) && !extraCategories.some((c) => c.id === descriptor.category)) {
        // An unknown category is not fatal: an agent may land a new one before
        // the sidebar knows about it, and the sheet can still draw it.
        extraCategories.push({ id: descriptor.category, name: descriptor.category, order: 900 + extraCategories.length });
      }
      const record = { ...descriptor, owner: descriptor.owner || owner || id, module: id };
      prepared.push(record);
    }

    for (const record of prepared) {
      byId.set(record.id, record);
      index.push({
        id: record.id,
        name: lower(record.name),
        description: lower(record.description),
        keywords: (record.keywords || []).map(lower),
        category: record.category,
        categoryName: lower(categoryMeta(record.category).name),
        group: record.group || ''
      });
    }

    modules.set(id, { id, owner: owner || id, ids: prepared.map((d) => d.id) });
    return modules.get(id);
  }

  function listDescriptors({ category = null, owner = null } = {}) {
    const all = [...byId.values()];
    return all
      .filter((d) => (category ? d.category === category : true))
      .filter((d) => (owner ? d.owner === owner : true))
      .sort((a, b) => {
        const orderA = categoryMeta(a.category).order;
        const orderB = categoryMeta(b.category).order;
        if (orderA !== orderB) return orderA - orderB;
        if ((a.group || '') !== (b.group || '')) return String(a.group || '').localeCompare(String(b.group || ''));
        return a.name.localeCompare(b.name);
      });
  }

  function getDescriptor(id) {
    return byId.get(id) || null;
  }

  function getDefaults({ category = null } = {}) {
    const out = {};
    for (const descriptor of listDescriptors({ category })) out[descriptor.id] = descriptor.default;
    return out;
  }

  /**
   * Ranked search. Exact name beats a name prefix, which beats a keyword, which
   * beats the description; every term must match something (AND), which is what
   * makes "turn speed" narrow to the page-turn speed instead of everything with
   * "turn" in it.
   */
  function search(query, { limit = 30 } = {}) {
    const terms = lower(query).split(/\s+/).filter(Boolean);
    if (!terms.length) return [];

    const hits = [];
    for (const entry of index) {
      let total = 0;
      let matchedAll = true;
      for (const term of terms) {
        let score = 0;
        if (entry.name === term) score = 100;
        else if (entry.name.startsWith(term)) score = 70;
        else if (entry.name.includes(term)) score = 50;
        else if (entry.keywords.some((k) => k === term)) score = 45;
        else if (entry.keywords.some((k) => k.includes(term))) score = 32;
        else if (entry.categoryName.includes(term)) score = 24;
        else if (entry.description.includes(term)) score = 14;
        if (!score) {
          matchedAll = false;
          break;
        }
        total += score;
      }
      if (matchedAll) hits.push({ entry, score: total });
    }

    hits.sort((a, b) => b.score - a.score || a.entry.name.localeCompare(b.entry.name));
    return hits.slice(0, Math.max(1, limit)).map(({ entry, score }) => {
      const descriptor = byId.get(entry.id);
      return {
        id: entry.id,
        name: descriptor.name,
        description: descriptor.description,
        category: entry.category,
        categoryName: categoryMeta(entry.category).name,
        group: entry.group,
        score
      };
    });
  }

  function categoriesWithCounts() {
    const counts = new Map();
    for (const descriptor of byId.values()) {
      counts.set(descriptor.category, (counts.get(descriptor.category) || 0) + 1);
    }
    const ids = new Set([...categoryOrder, ...extraCategories.map((c) => c.id), ...counts.keys()]);
    return [...ids]
      .map((id) => ({ ...categoryMeta(id), count: counts.get(id) || 0 }))
      .sort((a, b) => a.order - b.order);
  }

  /** Settings that cannot be changed in this build, by category: never hidden, named. */
  function unavailable() {
    return [...byId.values()]
      .filter((descriptor) => descriptor.unavailable)
      .map((descriptor) => ({ id: descriptor.id, category: descriptor.category, name: descriptor.name, reason: descriptor.unavailable.reason }));
  }

  function listModules() {
    return [...modules.values()].map((module) => ({ ...module, ids: module.ids.slice() }));
  }

  function size() {
    return byId.size;
  }

  return {
    registerModule,
    registerDescriptors: (id, descriptors, owner) => registerModule({ id, owner, descriptors }),
    listDescriptors,
    getDescriptor,
    getDefaults,
    search,
    categories: categoriesWithCounts,
    unavailable,
    modules: listModules,
    size
  };
}

module.exports = { createRegistry, CATEGORIES };
