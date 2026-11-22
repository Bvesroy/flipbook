/* ============================================================================
   Settings: profiles.

   A profile is a *diff*, not a snapshot: it holds only the ids it changes.
   That is the requirement "switching profiles must preserve unrelated settings"
   expressed structurally rather than as a promise — nothing outside `overrides`
   can be touched by an activation.

   Built-ins are ordinary profiles with `builtin: true`: they can be edited and
   duplicated, they cannot be deleted. Four of them exist because the app already
   has four ways of being used (study, research, reading, journal), and the
   overrides below are the ones each mode actually needs today. Agents add
   overrides as their descriptors land; nothing here is invented.
   ========================================================================== */

const KEY_PREFIX = 'profile.';
const ACTIVE_KEY = 'prefs.profile.active';

const BUILTIN_ORDER = ['study', 'research', 'reading', 'journal'];

function nowIso(now) {
  return new Date(now()).toISOString();
}

function builtins(now) {
  const at = nowIso(now);
  return [
    {
      id: 'study',
      name: 'Study',
      description: 'Long sessions, structured notes, page turn off the way.',
      icon: 'graduationcap',
      builtin: true,
      overrides: { 'library.defaultLayout': 'list', 'reader.pageTurn.speed': 'normal' },
      createdAt: at,
      updatedAt: at
    },
    {
      id: 'research',
      name: 'Research',
      description: 'Split view, discovery first, generous tabs.',
      icon: 'magnifyingglass',
      builtin: true,
      overrides: { 'library.defaultLayout': 'list' },
      createdAt: at,
      updatedAt: at
    },
    {
      id: 'reading',
      name: 'Reading',
      description: 'Shelf first, quieter chrome, a soft turn.',
      icon: 'book',
      builtin: true,
      overrides: { 'library.defaultLayout': 'grid', 'reader.pageTurn.speed': 'slow' },
      createdAt: at,
      updatedAt: at
    },
    {
      id: 'journal',
      name: 'Journal',
      description: 'Writing surface, autosave, page turn kept.',
      icon: 'pencil',
      builtin: true,
      overrides: {},
      createdAt: at,
      updatedAt: at
    }
  ];
}

function createProfileStore({ store, now = () => Date.now() }) {
  function readOne(id) {
    const raw = store.getState(KEY_PREFIX + id);
    if (!raw) return null;
    try {
      const parsed = JSON.parse(raw);
      return parsed && typeof parsed === 'object' && parsed.id ? parsed : null;
    } catch (_) {
      return null;
    }
  }

  function writeOne(profile) {
    const record = { ...profile, updatedAt: nowIso(now) };
    store.setState(KEY_PREFIX + record.id, JSON.stringify(record));
    return record;
  }

  /** Built-ins that have never been edited exist only in code until written. */
  function list() {
    const seeded = builtins(now);
    const out = [];
    for (const base of seeded) {
      const stored = readOne(base.id);
      out.push(stored || base);
    }
    for (const key of Object.keys(store.statePrefix(KEY_PREFIX))) {
      const id = key.slice(KEY_PREFIX.length);
      if (BUILTIN_ORDER.includes(id)) continue;
      const profile = readOne(id);
      if (profile) out.push(profile);
    }
    return out.sort((a, b) => {
      const aIndex = BUILTIN_ORDER.indexOf(a.id);
      const bIndex = BUILTIN_ORDER.indexOf(b.id);
      if (aIndex !== -1 || bIndex !== -1) {
        if (aIndex === -1) return 1;
        if (bIndex === -1) return -1;
        return aIndex - bIndex;
      }
      return String(a.name).localeCompare(String(b.name));
    });
  }

  function get(id) {
    return readOne(id) || builtins(now).find((profile) => profile.id === id) || null;
  }

  function sanitiseOverrides(overrides) {
    const out = {};
    if (!overrides || typeof overrides !== 'object') return out;
    for (const [id, value] of Object.entries(overrides)) out[id] = value;
    return out;
  }

  function create({ name, description = '', icon = 'person_crop_square', overrides = {}, from = null } = {}) {
    const label = String(name || '').trim();
    if (!label) throw new Error('A profile needs a name.');
    if (list().some((profile) => profile.name.toLowerCase() === label.toLowerCase())) {
      throw new Error(`There is already a profile called "${label}".`);
    }
    const source = from ? get(from) : null;
    const id = `custom:${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
    return writeOne({
      id,
      name: label,
      description: String(description || ''),
      icon,
      builtin: false,
      overrides: { ...(source ? sanitiseOverrides(source.overrides) : {}), ...sanitiseOverrides(overrides) },
      createdAt: nowIso(now)
    });
  }

  function duplicate(id, name) {
    const source = get(id);
    if (!source) throw new Error('That profile no longer exists.');
    return create({ name: name || `${source.name} copy`, description: source.description, icon: source.icon, overrides: source.overrides });
  }

  function update(id, patch = {}) {
    const existing = get(id);
    if (!existing) throw new Error('That profile no longer exists.');
    const next = { ...existing };
    if (patch.name != null) {
      const label = String(patch.name).trim();
      if (!label) throw new Error('A profile needs a name.');
      const clash = list().find((profile) => profile.id !== id && profile.name.toLowerCase() === label.toLowerCase());
      if (clash) throw new Error(`There is already a profile called "${label}".`);
      next.name = label;
    }
    if (patch.description != null) next.description = String(patch.description);
    if (patch.icon != null) next.icon = String(patch.icon);
    if (patch.overrides != null) next.overrides = sanitiseOverrides(patch.overrides);
    return writeOne(next);
  }

  function remove(id) {
    const existing = get(id);
    if (!existing) return false;
    if (existing.builtin) throw new Error('Built-in profiles cannot be deleted. Edit it or make a copy.');
    store.setState(KEY_PREFIX + id, '');
    if (activeId() === id) setActive('reading');
    return true;
  }

  /** Set one override without rewriting the whole diff. */
  function setOverride(id, settingId, value) {
    const existing = get(id);
    if (!existing) throw new Error('That profile no longer exists.');
    const overrides = { ...existing.overrides, [settingId]: value };
    return writeOne({ ...existing, overrides });
  }

  function clearOverride(id, settingId) {
    const existing = get(id);
    if (!existing) return null;
    const overrides = { ...existing.overrides };
    delete overrides[settingId];
    return writeOne({ ...existing, overrides });
  }

  function activeId() {
    return store.getState(ACTIVE_KEY) || 'reading';
  }

  function setActive(id) {
    store.setState(ACTIVE_KEY, String(id));
    return id;
  }

  function exportProfile(id) {
    const profile = get(id);
    if (!profile) throw new Error('That profile no longer exists.');
    return { format: 'flipbook-profile', schemaVersion: 1, profile };
  }

  function importProfile(document) {
    if (!document || document.format !== 'flipbook-profile') throw new Error('That is not a Flipbook profile.');
    const profile = document.profile;
    if (!profile || typeof profile.name !== 'string') throw new Error('The profile document is incomplete.');
    return create({
      name: profile.name,
      description: profile.description || '',
      icon: profile.icon || 'person_crop_square',
      overrides: profile.overrides || {}
    });
  }

  return {
    list,
    get,
    create,
    duplicate,
    update,
    remove,
    setOverride,
    clearOverride,
    activeId,
    setActive,
    exportProfile,
    importProfile,
    BUILTIN_ORDER
  };
}

module.exports = { createProfileStore, BUILTIN_ORDER };
