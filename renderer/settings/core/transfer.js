/* ============================================================================
   Settings transfer.

   A portable document carries values, custom profiles and (optionally) the
   change log. Import is two-phase: preview validates everything and reports
   conflicts, then apply writes only the sections the reader chose. A rollback
   token restores the exact previous state.
   ========================================================================== */
(function (root) {
  'use strict';

  const NS = (root.FlipbookSettings = root.FlipbookSettings || {});
  const FORMAT = 'flipbook.settings';
  const VERSION = 1;

  function createTransfer({ store, profiles, history, registry, appInfo = () => ({}) } = {}) {
    function build({ includeSettings = true, includeProfiles = true, includeHistory = false } = {}) {
      const doc = {
        format: FORMAT,
        version: VERSION,
        exportedAt: new Date().toISOString(),
        app: appInfo() || {},
        values: includeSettings ? store.exportValues() : {},
        profiles: includeProfiles ? profiles.exportAll().profiles : [],
        history: includeHistory && history ? history.all().slice(0, 600) : []
      };
      return doc;
    }

    function serialize(options) {
      return JSON.stringify(build(options), null, 2);
    }

    function safeParse(input) {
      if (input && typeof input === 'object') return { doc: input };
      try {
        return { doc: JSON.parse(String(input)) };
      } catch (err) {
        return { error: 'That file is not valid JSON.' };
      }
    }

    function preview(input) {
      const parsed = safeParse(input);
      if (parsed.error) return { ok: false, error: parsed.error };
      const doc = parsed.doc;
      if (!doc || typeof doc !== 'object') return { ok: false, error: 'That file is empty.' };
      if (doc.format && doc.format !== FORMAT) {
        return { ok: false, error: `This is a “${doc.format}” file, not a Flipbook settings export.` };
      }
      if (Number(doc.version) > VERSION) {
        return { ok: false, error: 'This file was written by a newer version of Flipbook. Update the app first.' };
      }
      if (!doc.values && !doc.profiles && !doc.history) {
        return { ok: false, error: 'The file contains no settings, profiles or history.' };
      }

      const values = {};
      const unknown = [];
      const invalid = [];
      for (const [id, value] of Object.entries(doc.values || {})) {
        const def = registry.settingById.get(id);
        if (!def) {
          unknown.push(id);
          continue;
        }
        if (def.readOnly) {
          invalid.push({ id, error: 'Fixed in this build.' });
          continue;
        }
        const check = registry.validate(id, value);
        if (!check.ok) invalid.push({ id, error: check.error });
        else values[id] = check.value;
      }

      const changed = Object.entries(values)
        .filter(([id, value]) => JSON.stringify(store.get(id)) !== JSON.stringify(value))
        .map(([id, value]) => {
          const def = registry.settingById.get(id);
          return {
            id,
            title: def.title,
            category: def.category,
            categoryTitle: (registry.categoryById.get(def.category) || {}).title || def.category,
            oldValue: store.get(id),
            newValue: value,
            def
          };
        });

      let profilePreview = null;
      if (doc.profiles && doc.profiles.length) {
        profilePreview = profiles.previewImport({ format: 'flipbook.profiles', version: VERSION, profiles: doc.profiles });
      }

      const historyPreview = history && Array.isArray(doc.history)
        ? {
            count: doc.history.length,
            valid: doc.history.filter((entry) => entry && registry.settingById.has(entry.settingId) && !history.isSecretId(entry.settingId)).length
          }
        : { count: 0, valid: 0 };

      return {
        ok: true,
        document: doc,
        exportedAt: doc.exportedAt || null,
        app: doc.app || null,
        values,
        changed,
        unknown,
        invalid,
        profiles: profilePreview,
        history: historyPreview,
        sections: {
          settings: Object.keys(values).length > 0,
          profiles: Boolean(profilePreview && profilePreview.ok),
          history: historyPreview.valid > 0
        }
      };
    }

    function apply(previewResult, { sections = {}, profileMode = 'merge' } = {}) {
      if (!previewResult || !previewResult.ok) return { ok: false, error: 'Preview the file first.' };
      const doc = previewResult.document;
      const want = {
        settings: sections.settings !== false && previewResult.sections.settings,
        profiles: sections.profiles !== false && previewResult.sections.profiles,
        history: sections.history === true && previewResult.sections.history
      };

      const before = {
        values: store.exportValues(),
        profiles: profiles.exportAll(),
        at: Date.now()
      };

      const result = { ok: true, settings: null, profiles: null, history: null, errors: [] };

      if (want.settings) {
        result.settings = store.importValues(previewResult.values, { source: 'import' });
        if (!result.settings.ok) result.errors.push(...(result.settings.errors || []));
      }

      if (want.profiles) {
        result.profiles = profiles.importProfiles(
          { format: 'flipbook.profiles', version: VERSION, profiles: doc.profiles || [] },
          { mode: profileMode }
        );
        if (!result.profiles.ok) result.errors.push({ id: 'profiles', error: result.profiles.error || 'Profiles could not be imported.' });
      }

      if (want.history && history) {
        result.history = history.importEntries(doc.history || []);
      }

      const token = {
        at: Date.now(),
        before,
        importedProfileIds: (result.profiles && result.profiles.imported || []).map((profile) => profile && profile.id).filter(Boolean),
        importedHistoryIds: (result.history && result.history.ids) || []
      };
      result.ok = result.errors.length === 0;
      result.token = token;
      result.applied = {
        settings: result.settings ? result.settings.applied.length : 0,
        profiles: token.importedProfileIds.length,
        history: token.importedHistoryIds.length
      };
      return result;
    }

    function rollback(token) {
      if (!token || !token.before) return { ok: false, error: 'There is nothing to roll back.' };
      const valueResult = store.patch(token.before.values, { source: 'rollback' });
      if (history) history.remove(token.importedHistoryIds || []);
      for (const id of token.importedProfileIds || []) profiles.remove(id);
      return { ok: valueResult.ok, result: valueResult };
    }

    return { build, serialize, preview, apply, rollback, FORMAT, VERSION };
  }

  NS.transfer = { createTransfer, FORMAT, VERSION };
  if (typeof module === 'object' && module.exports) module.exports = NS.transfer;
})(typeof window !== 'undefined' ? window : globalThis);
