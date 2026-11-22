/* ============================================================================
   Flipbook Settings — Search Engine.

   Indexes all 21 categories, settings, options, descriptions, keywords and
   shortcuts. Provides instant fuzzy/token matching, text highlighting,
   breadcrumbs, and direct navigation targeting.
   ========================================================================== */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) {
    root.FlipbookSettings = root.FlipbookSettings || {};
    root.FlipbookSettings.search = api;
  }
})(typeof window !== 'undefined' ? window : globalThis, function () {
  'use strict';

  function escapeRegex(str) {
    return String(str || '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  }

  function highlightMatches(text, query) {
    if (!text || !query) return String(text || '');
    const tokens = query.trim().split(/\s+/).filter(Boolean);
    if (!tokens.length) return String(text);
    const pattern = new RegExp(`(${tokens.map(escapeRegex).join('|')})`, 'gi');
    return String(text).replace(pattern, '<mark class="set-match">$1</mark>');
  }

  function createSearchIndex({ registry, store } = {}) {
    if (!registry) throw new Error('Search index requires a registry');

    const documents = [];

    // 1. Index categories
    for (const cat of registry.categories) {
      documents.push({
        type: 'category',
        id: cat.id,
        categoryId: cat.id,
        settingId: null,
        title: cat.title,
        description: cat.description,
        keywords: cat.keywords || [],
        group: null,
        breadcrumb: [cat.title],
        icon: cat.icon || 'gear',
        targetId: `cat-${cat.id}`
      });
    }

    // 2. Index all settings
    for (const s of registry.settings) {
      const cat = registry.categoryById.get(s.category) || { title: s.category, icon: 'gear' };
      const optionsText = Array.isArray(s.options) ? s.options.map(o => o.label || o.value).join(' ') : '';
      documents.push({
        type: 'setting',
        id: s.id,
        categoryId: s.category,
        settingId: s.id,
        title: s.title,
        description: s.description || '',
        keywords: [...(s.keywords || []), optionsText],
        group: s.group || 'General',
        breadcrumb: [cat.title, s.group || 'General', s.title],
        icon: cat.icon || 'gear',
        targetId: `setting-${s.id}`
      });
    }

    // 3. Index shortcuts
    for (const sc of registry.shortcuts || []) {
      documents.push({
        type: 'shortcut',
        id: `shortcut-${sc.id || sc.name}`,
        categoryId: 'shortcuts',
        settingId: null,
        title: sc.name || sc.id,
        description: sc.description || sc.category || '',
        keywords: [sc.accelerator || '', sc.category || '', 'shortcut', 'key'],
        group: sc.category || 'Shortcuts',
        breadcrumb: ['Shortcuts', sc.category || 'Shortcuts', sc.name || sc.id],
        icon: 'keyboard',
        targetId: `shortcut-${sc.id || sc.name}`
      });
    }

    function search(query) {
      const raw = String(query || '').trim().toLowerCase();
      if (!raw) return [];
      const tokens = raw.split(/\s+/).filter(Boolean);

      const scored = [];

      for (const doc of documents) {
        let score = 0;
        const titleLower = doc.title.toLowerCase();
        const descLower = doc.description.toLowerCase();
        const idLower = doc.id.toLowerCase();
        const groupLower = (doc.group || '').toLowerCase();
        const kwText = doc.keywords.join(' ').toLowerCase();

        // Exact matches
        if (titleLower === raw) score += 100;
        else if (titleLower.startsWith(raw)) score += 60;
        else if (titleLower.includes(raw)) score += 40;

        if (idLower === raw) score += 80;
        else if (idLower.includes(raw)) score += 35;

        // Token matches
        let allTokensMatched = true;
        for (const token of tokens) {
          let tokenMatched = false;
          if (titleLower.includes(token)) {
            score += 25;
            tokenMatched = true;
          }
          if (kwText.includes(token)) {
            score += 20;
            tokenMatched = true;
          }
          if (descLower.includes(token)) {
            score += 15;
            tokenMatched = true;
          }
          if (groupLower.includes(token)) {
            score += 10;
            tokenMatched = true;
          }
          if (!tokenMatched) {
            allTokensMatched = false;
          }
        }

        if (allTokensMatched && score > 0) {
          scored.push({
            ...doc,
            score,
            highlightedTitle: highlightMatches(doc.title, raw),
            highlightedDescription: highlightMatches(doc.description, raw)
          });
        }
      }

      scored.sort((a, b) => b.score - a.score);
      return scored.slice(0, 30);
    }

    function recordRecent(query) {
      const text = String(query || '').trim();
      if (!text || !store || typeof store.pushSearch !== 'function') return;
      store.pushSearch(text);
    }

    function getRecents() {
      if (store && store.ui && Array.isArray(store.ui.searchRecent)) {
        return store.ui.searchRecent;
      }
      return [];
    }

    function clearRecents() {
      if (store && typeof store.clearSearchHistory === 'function') {
        store.clearSearchHistory();
      }
    }

    return {
      search,
      highlightMatches,
      recordRecent,
      getRecents,
      clearRecents,
      documents
    };
  }

  return {
    createSearchIndex,
    highlightMatches
  };
});
