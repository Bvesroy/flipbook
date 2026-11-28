/* ============================================================================
   Settings profiles.

   A profile is a named patch, never a replacement. Applying one changes the
   settings it names and leaves every other preference exactly where it was.
   The four built-ins are ordinary data; custom profiles use the same shape.
   ========================================================================== */
(function (root) {
  'use strict';

  const NS = (root.FlipbookSettings = root.FlipbookSettings || {});
  const VERSION = 1;

  const BUILTINS = [
    {
      id: 'study',
      name: 'Study',
      icon: 'bookopen',
      description: 'Quiet, compact and fast. Less motion, more focus, a smaller shelf.',
      values: {
        'appearance.density': 'compact',
        'appearance.transparency': false,
        'appearance.motion': 'reduced',
        'appearance.contrast': 'normal',
        'appearance.sidebarWidth': 'narrow',
        'library.coverSize': 'small',
        'library.hoverPreview': false,
        'reader.paper': 'light',
        'reader.defaultZoom': 100,
        'reader.autoHideChrome': true,
        'reader.renderQuality': 'standard',
        'pageTurn.duration': 300,
        'pageTurn.shadow': true,
        'pageTurn.shadowOpacity': 0.55,
        'notifications.duration': 2.5,
        'notifications.sound': false,
        'journal.defaultTool': 'highlight',
        'accessibility.alwaysShowFocus': true,
        'voice.rate': 1.05
      }
    },
    {
      id: 'research',
      name: 'Research',
      icon: 'compass',
      description: 'Dense lists, single-page papers and quick turns for close reading.',
      values: {
        'appearance.density': 'compact',
        'appearance.sidebarWidth': 'wide',
        'appearance.uiScale': 95,
        'appearance.motion': 'full',
        'general.defaultLayout': 'list',
        'general.defaultSort': 'last_opened_at',
        'library.coverSize': 'small',
        'library.defaultLayout': 'list',
        'reader.paper': 'light',
        'reader.fitMode': 'single',
        'reader.defaultZoom': 110,
        'reader.renderQuality': 'high',
        'reader.autoHideChrome': true,
        'pageTurn.duration': 250,
        'pageTurn.shadow': false,
        'pageTurn.swipeDistance': 30,
        'journal.defaultTool': 'underline',
        'notifications.discoveryBadges': true,
        'privacy.saveSearchHistory': true
      }
    },
    {
      id: 'reading',
      name: 'Reading',
      icon: 'bookopen',
      description: 'The original Flipbook feel: a two-page spread, a 400 ms turn and a soft shadow.',
      values: {
        'appearance.theme': 'system',
        'appearance.accent': 'system',
        'appearance.density': 'comfortable',
        'appearance.transparency': true,
        'appearance.motion': 'full',
        'appearance.contrast': 'normal',
        'library.coverSize': 'large',
        'library.hoverPreview': true,
        'library.showTitles': true,
        'reader.paper': 'light',
        'reader.defaultZoom': 100,
        'reader.pageSound': true,
        'reader.fitMode': 'spread',
        'reader.autoHideChrome': true,
        'pageTurn.duration': 400,
        'pageTurn.shadow': true,
        'pageTurn.shadowOpacity': 0.7,
        'pageTurn.swipeDistance': 20,
        'pageTurn.swipeEnabled': true,
        'pageTurn.clickToTurn': true,
        'voice.enabled': true,
        'voice.rate': 0.95,
        'notifications.position': 'bottom'
      }
    },
    {
      id: 'journal',
      name: 'Journal',
      icon: 'pen',
      description: 'Warm paper, roomy type and ink that is ready when the page opens.',
      values: {
        'appearance.uiFont': 'serif',
        'appearance.density': 'spacious',
        'appearance.motion': 'reduced',
        'appearance.transparency': true,
        'reader.paper': 'sepia',
        'reader.annotationsVisible': true,
        'reader.autoHideChrome': false,
        'journal.defaultTool': 'freehand',
        'journal.showStickyPins': true,
        'journal.noteFontSize': 15,
        'journal.noteLineHeight': 1.7,
        'handwriting.inkColor': '#1c1a18',
        'handwriting.inkWidth': 2.5,
        'handwriting.smoothing': 45,
        'handwriting.highlighterOpacity': 0.3,
        'notifications.duration': 4,
        'voice.rate': 0.9
      }
    }
  ];

  function clone(value) {
    if (value == null || typeof value !== 'object') return value;
    return JSON.parse(JSON.stringify(value));
  }

  function slug(name) {
    return String(name || 'profile')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 32) || 'profile';
  }

  function createProfiles({ store, persistence, registry, now = Date.now } = {}) {
    const key = persistence.keys ? persistence.keys.profiles : 'flipbook.settings.profiles.v1';
    const doc = persistence.read(key, null);
    let custom = doc && Array.isArray(doc.profiles) ? doc.profiles : [];
    const listeners = new Set();

    function emit() {
      for (const fn of listeners) {
        try {
          fn();
        } catch (_) {
          /* observers */
        }
      }
    }

    function save() {
      void persistence.write(key, { version: VERSION, profiles: custom });
      emit();
    }

    function sanitizeValues(input) {
      const out = {};
      for (const [id, value] of Object.entries(input || {})) {
        const def = registry.settingById.get(id);
        if (!def || def.readOnly) continue;
        const result = registry.validate(id, value);
        if (result.ok) out[id] = result.value;
      }
      return out;
    }

    function builtinProfile(def) {
      return {
        id: def.id,
        name: def.name,
        icon: def.icon,
        description: def.description,
        builtin: true,
        values: clone(def.values),
        createdAt: 0,
        updatedAt: 0
      };
    }

    function all() {
      return [...BUILTINS.map(builtinProfile), ...custom.map((profile) => ({ ...profile, builtin: false }))];
    }

    function get(id) {
      const builtin = BUILTINS.find((profile) => profile.id === id);
      if (builtin) return builtinProfile(builtin);
      const profile = custom.find((item) => item.id === id);
      return profile ? { ...profile, builtin: false } : null;
    }

    function active() {
      // The settings bootstrap reads this during DOMContentLoaded. If the
      // store failed to construct (a partial namespace migration), `store`
      // is null — fall back to the built-in Reading profile instead of
      // throwing and aborting the whole renderer boot chain.
      const profileId = store && store.ui ? store.ui.profileId : null;
      return get(profileId) || get('reading');
    }

    function uniqueId(name) {
      const base = slug(name);
      const taken = new Set(all().map((profile) => profile.id));
      if (!taken.has(base)) return base;
      let n = 2;
      while (taken.has(`${base}-${n}`)) n += 1;
      return `${base}-${n}`;
    }

    function setStore(newStore) {
      store = newStore;
    }

    function diff(id, storeOverride) {
      const targetStore = storeOverride || store;
      if (!targetStore) return [];
      const profile = get(id);
      if (!profile) return [];
      const out = [];
      for (const [settingId, value] of Object.entries(profile.values)) {
        const def = registry.settingById.get(settingId);
        if (!def) continue;
        const current = typeof targetStore.get === 'function' ? targetStore.get(settingId) : targetStore[settingId];
        if (JSON.stringify(current) === JSON.stringify(value)) continue;
        out.push({
          id: settingId,
          title: def.title,
          category: def.category,
          categoryTitle: (registry.categoryById.get(def.category) || {}).title || def.category,
          oldValue: current,
          newValue: value,
          def
        });
      }
      return out;
    }

    function apply(id, meta = {}) {
      const profile = get(id);
      if (!profile) return { ok: false, error: 'That profile does not exist.' };
      const result = store.patch(profile.values, {
        source: 'profile',
        profileId: profile.id,
        profileName: profile.name,
        ...meta
      });
      store.setUi({ profileId: profile.id });
      return { ...result, profile };
    }

    function create({ name, description = '', icon = 'person', values = {} } = {}) {
      const clean = String(name || '').trim();
      if (!clean) return { ok: false, error: 'Give the profile a name.' };
      if (clean.length > 40) return { ok: false, error: 'Keep the name under 40 characters.' };
      if (all().some((profile) => profile.name.toLowerCase() === clean.toLowerCase())) {
        return { ok: false, error: 'A profile with that name already exists.' };
      }
      const profile = {
        id: uniqueId(clean),
        name: clean,
        description: String(description || '').slice(0, 200),
        icon,
        values: sanitizeValues(values),
        createdAt: now(),
        updatedAt: now()
      };
      custom.push(profile);
      save();
      return { ok: true, profile };
    }

    function update(id, patch = {}) {
      const index = custom.findIndex((profile) => profile.id === id);
      if (index < 0) return { ok: false, error: 'Built-in profiles are fixed. Duplicate this one to edit it.' };
      const profile = custom[index];
      if (patch.name != null) {
        const clean = String(patch.name).trim();
        if (!clean) return { ok: false, error: 'Give the profile a name.' };
        if (all().some((item) => item.id !== id && item.name.toLowerCase() === clean.toLowerCase())) {
          return { ok: false, error: 'A profile with that name already exists.' };
        }
        profile.name = clean;
      }
      if (patch.description != null) profile.description = String(patch.description).slice(0, 200);
      if (patch.icon != null) profile.icon = String(patch.icon);
      if (patch.values != null) profile.values = sanitizeValues(patch.values);
      profile.updatedAt = now();
      custom[index] = profile;
      save();
      return { ok: true, profile: { ...profile, builtin: false } };
    }

    function duplicate(id, name) {
      const source = get(id);
      if (!source) return { ok: false, error: 'That profile does not exist.' };
      return create({
        name: name || `${source.name} Copy`,
        description: source.description,
        icon: source.icon,
        values: source.values
      });
    }

    function remove(id) {
      const index = custom.findIndex((profile) => profile.id === id);
      if (index < 0) return { ok: false, error: 'Built-in profiles cannot be deleted.' };
      const wasActive = store.ui.profileId === id;
      custom.splice(index, 1);
      if (wasActive) store.setUi({ profileId: 'reading' });
      save();
      return { ok: true, activeChanged: wasActive };
    }

    function resetBuiltin(id) {
      const builtin = BUILTINS.find((profile) => profile.id === id);
      if (!builtin) return { ok: false, error: 'Not a built-in profile.' };
      return apply(id, { source: 'profile-reset' });
    }

    function profileMatches(id) {
      const profile = get(id);
      if (!profile) return false;
      return Object.entries(profile.values).every(([settingId, value]) => JSON.stringify(store.get(settingId)) === JSON.stringify(value));
    }

    // ---------------------------------------------------------- portability --

    function exportOne(id) {
      const profile = get(id);
      if (!profile) return null;
      return {
        format: 'flipbook.profile',
        version: VERSION,
        exportedAt: new Date(now()).toISOString(),
        profile: {
          name: profile.name,
          description: profile.description,
          icon: profile.icon,
          values: clone(profile.values)
        }
      };
    }

    function exportAll() {
      return {
        format: 'flipbook.profiles',
        version: VERSION,
        exportedAt: new Date(now()).toISOString(),
        profiles: custom.map((profile) => ({
          name: profile.name,
          description: profile.description,
          icon: profile.icon,
          values: clone(profile.values)
        }))
      };
    }

    /** Validate a portable profile document without applying it. */
    function previewImport(input) {
      const document = typeof input === 'string' ? safeParse(input) : input;
      if (!document || typeof document !== 'object') return { ok: false, error: 'That file is not a profile document.' };
      let incoming = [];
      if (document.format === 'flipbook.profile' && document.profile) incoming = [document.profile];
      else if (document.format === 'flipbook.profiles' && Array.isArray(document.profiles)) incoming = document.profiles;
      else if (Array.isArray(document.profiles)) incoming = document.profiles;
      else return { ok: false, error: 'The file does not contain a profile.' };

      const valid = [];
      const invalid = [];
      for (const raw of incoming) {
        if (!raw || !String(raw.name || '').trim()) {
          invalid.push({ name: raw && raw.name, reason: 'A profile needs a name.' });
          continue;
        }
        const values = sanitizeValues(raw.values);
        const unknown = Object.keys(raw.values || {}).filter((id) => !registry.settingById.has(id));
        if (!Object.keys(values).length) {
          invalid.push({ name: raw.name, reason: 'None of its settings exist in this build.' });
          continue;
        }
        const conflict = all().find((profile) => profile.name.toLowerCase() === String(raw.name).trim().toLowerCase());
        valid.push({
          name: String(raw.name).trim().slice(0, 40),
          description: String(raw.description || '').slice(0, 200),
          icon: String(raw.icon || 'person'),
          values,
          unknown,
          conflict: conflict ? { id: conflict.id, builtin: Boolean(conflict.builtin) } : null
        });
      }
      return { ok: valid.length > 0, profiles: valid, invalid, error: valid.length ? null : 'No usable profile was found.' };
    }

    function importProfiles(input, { mode = 'merge' } = {}) {
      const preview = previewImport(input);
      if (!preview.ok) return preview;
      const imported = [];
      for (const profile of preview.profiles) {
        if (mode === 'replace' && profile.conflict && !profile.conflict.builtin) {
          update(profile.conflict.id, { values: profile.values, description: profile.description });
          imported.push(get(profile.conflict.id));
        } else if (profile.conflict && !profile.conflict.builtin) {
          const created = create({ name: `${profile.name} Imported`, description: profile.description, icon: profile.icon, values: profile.values });
          if (created.ok) imported.push(created.profile);
        } else {
          const created = create({ name: profile.name, description: profile.description, icon: profile.icon, values: profile.values });
          if (created.ok) imported.push(created.profile);
        }
      }
      return { ok: imported.length > 0, imported, preview };
    }

    function onChange(fn) {
      listeners.add(fn);
      return () => listeners.delete(fn);
    }

    return {
      BUILTINS,
      all,
      get,
      active,
      diff,
      apply,
      setStore,
      create,
      update,
      duplicate,
      remove,
      resetBuiltin,
      profileMatches,
      exportOne,
      exportAll,
      previewImport,
      importProfiles,
      onChange,
      sanitizeValues
    };
  }

  function safeParse(text) {
    try {
      return JSON.parse(text);
    } catch (_) {
      return null;
    }
  }

  NS.profiles = { createProfiles, BUILTINS, VERSION };
  if (typeof module === 'object' && module.exports) module.exports = NS.profiles;
})(typeof window !== 'undefined' ? window : globalThis);
