/* ============================================================================
   Settings registry.

   Collects the definition modules, validates them once, and exposes the only
   read API the rest of Settings uses. If two modules ever define the same id,
   the registry fails loudly at boot instead of letting one silently win.
   ========================================================================== */
(function (root) {
  'use strict';

  const NS = (root.FlipbookSettings = root.FlipbookSettings || {});

  const modules = NS.definitionModules || [];
  if (!modules.length) {
    throw new Error('Flipbook settings: no definition modules were loaded before registry.js');
  }

  const categories = [];
  const settings = [];
  const shortcuts = [];
  const external = [];
  const categoryById = new Map();
  const settingById = new Map();

  function assert(condition, message) {
    if (!condition) throw new Error('Flipbook settings: ' + message);
  }

  for (const mod of modules) {
    for (const category of mod.categories || []) {
      assert(category && category.id, 'a category is missing an id');
      assert(!categoryById.has(category.id), `duplicate category “${category.id}”`);
      const normalized = {
        id: category.id,
        title: category.title || category.id,
        icon: category.icon || 'gear',
        description: category.description || '',
        keywords: Array.isArray(category.keywords) ? category.keywords.slice() : [],
        panels: Array.isArray(category.panels) ? category.panels.slice() : [],
        order: categories.length
      };
      categories.push(normalized);
      categoryById.set(normalized.id, normalized);
    }

    for (const setting of mod.settings || []) {
      assert(setting && setting.id, 'a setting is missing an id');
      assert(setting.category, `setting “${setting.id}” has no category`);
      assert(!settingById.has(setting.id), `duplicate setting “${setting.id}”`);
      const normalized = {
        ...setting,
        title: setting.title || setting.id,
        description: setting.description || '',
        keywords: Array.isArray(setting.keywords) ? setting.keywords.slice() : [],
        alsoIn: Array.isArray(setting.alsoIn) ? setting.alsoIn.slice() : [],
        group: setting.group || 'Settings',
        order: Number.isFinite(setting.order) ? setting.order : 0,
        advanced: Boolean(setting.advanced),
        readOnly: Boolean(setting.readOnly),
        requiresRestart: Boolean(setting.requiresRestart),
        requiresReload: Boolean(setting.requiresReload)
      };
      settings.push(normalized);
      settingById.set(normalized.id, normalized);
    }

    for (const shortcut of mod.shortcuts || []) {
      assert(shortcut && shortcut.id, 'a shortcut is missing an id');
      assert(!shortcuts.some((s) => s.id === shortcut.id), `duplicate shortcut “${shortcut.id}”`);
      shortcuts.push({
        ...shortcut,
        group: shortcut.group || 'Application',
        scope: shortcut.scope || 'app',
        default: shortcut.default || ''
      });
    }

    for (const panel of mod.external || []) {
      assert(panel && panel.id, 'an external panel is missing an id');
      assert(!external.some((p) => p.id === panel.id), `duplicate panel “${panel.id}”`);
      external.push({
        ...panel,
        order: Number.isFinite(panel.order) ? panel.order : 0,
        keywords: Array.isArray(panel.keywords) ? panel.keywords.slice() : []
      });
    }
  }

  // Every setting must point at a category that exists, and every category
  // named in `alsoIn` must exist too. A typo here is a boot error, not a page
  // that quietly renders nothing.
  for (const setting of settings) {
    assert(categoryById.has(setting.category), `setting “${setting.id}” names unknown category “${setting.category}”`);
    for (const extra of setting.alsoIn) {
      assert(categoryById.has(extra), `setting “${setting.id}” names unknown mirror category “${extra}”`);
    }
    if (setting.type === 'enum' && !setting.optionsSource) {
      assert(Array.isArray(setting.options) && setting.options.length, `enum “${setting.id}” has no options`);
    }
    if (setting.type === 'number') {
      assert(Number.isFinite(setting.min), `number “${setting.id}” has no minimum`);
      assert(Number.isFinite(setting.max), `number “${setting.id}” has no maximum`);
      assert(setting.min <= setting.max, `number “${setting.id}” has min > max`);
    }
  }

  categories.sort((a, b) => a.order - b.order);
  settings.sort((a, b) => {
    const ac = categoryById.get(a.category);
    const bc = categoryById.get(b.category);
    return ac.order - bc.order || a.order - b.order || a.title.localeCompare(b.title);
  });

  // ------------------------------------------------------------- validation --

  const HEX = /^#[0-9a-f]{6}$/i;

  function coerce(def, value) {
    switch (def.type) {
      case 'boolean':
        return { value: typeof value === 'string' ? value === 'true' : Boolean(value) };
      case 'number': {
        const n = typeof value === 'number' ? value : Number(value);
        if (!Number.isFinite(n)) return { error: 'Enter a number.' };
        const clamped = Math.min(def.max, Math.max(def.min, n));
        const step = Number.isFinite(def.step) && def.step > 0 ? def.step : null;
        const rounded = step ? Math.round(clamped / step) * step : clamped;
        // Kill floating-point dust from 0.05 and 0.1 steps.
        return { value: Number(rounded.toFixed(4)) };
      }
      case 'enum': {
        if (def.optionsSource) return { value: String(value == null ? '' : value) };
        const allowed = def.options.map((o) => o.value);
        if (!allowed.includes(value)) {
          return { error: `Choose one of: ${def.options.map((o) => o.label).join(', ')}.` };
        }
        return { value };
      }
      case 'color': {
        const text = String(value == null ? '' : value).trim();
        if (!HEX.test(text)) return { error: 'Enter a colour as #RRGGBB.' };
        return { value: text.toLowerCase() };
      }
      case 'string': {
        const text = String(value == null ? '' : value);
        if (def.maxLength && text.length > def.maxLength) {
          return { error: `Keep this under ${def.maxLength} characters.` };
        }
        return { value: text };
      }
      case 'object': {
        if (value == null) return { value: {} };
        if (typeof value !== 'object' || Array.isArray(value)) return { error: 'Expected an object.' };
        return { value: JSON.parse(JSON.stringify(value)) };
      }
      default:
        return { value };
    }
  }

  /** Validate and normalise one value. Never throws for user input. */
  function validate(id, value) {
    const def = settingById.get(id);
    if (!def) return { ok: false, error: `Unknown setting “${id}”.` };
    if (def.readOnly) {
      return { ok: true, value: def.default, unchanged: true };
    }
    const result = coerce(def, value);
    if (result.error) return { ok: false, error: result.error, value: def.default };
    return { ok: true, value: result.value };
  }

  function defaults() {
    const out = {};
    for (const setting of settings) out[setting.id] = clone(setting.default);
    return out;
  }

  function clone(value) {
    if (value == null || typeof value !== 'object') return value;
    return JSON.parse(JSON.stringify(value));
  }

  // ------------------------------------------------------------------ lookup --

  function settingsFor(categoryId) {
    return settings.filter((s) => s.category === categoryId || s.alsoIn.includes(categoryId));
  }

  function groupsFor(categoryId) {
    const list = settingsFor(categoryId);
    const groups = [];
    const byName = new Map();
    for (const setting of list) {
      if (!byName.has(setting.group)) {
        const group = { name: setting.group, settings: [] };
        byName.set(setting.group, group);
        groups.push(group);
      }
      byName.get(setting.group).settings.push(setting);
    }
    return groups;
  }

  function panelsFor(categoryId) {
    const category = categoryById.get(categoryId);
    const wanted = category ? category.panels : [];
    return external
      .filter((panel) => panel.category === categoryId && wanted.includes(panel.mount) && !panel.focusText)
      .sort((a, b) => a.order - b.order);
  }

  function anchorsFor(categoryId) {
    return external.filter((panel) => panel.category === categoryId && panel.focusText);
  }

  function searchableExternal() {
    return external.filter((panel) => panel.title);
  }

  function categoryPath(id) {
    const category = categoryById.get(id);
    return category ? [category.title] : [];
  }

  const api = {
    categories,
    settings,
    shortcuts,
    external,
    categoryById,
    settingById,
    validate,
    defaults,
    clone,
    settingsFor,
    groupsFor,
    panelsFor,
    anchorsFor,
    searchableExternal,
    categoryPath
  };

  NS.registry = api;
  if (typeof module === 'object' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
