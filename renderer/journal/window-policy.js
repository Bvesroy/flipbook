const journalWindowActions = new Set([
  'settings',
  'newJournal',
  'addBookmark',
  'nextPage',
  'prevPage',
  'newTab',
  'closeTab',
  'closeAllTabs',
  'reopenTab',
  'selectTab',
  'nextTab',
  'prevTab',
  'splitView',
  'toggleTabBar'
]);

const JournalWindowPolicy = Object.freeze({
  allows: (action) => journalWindowActions.has(String(action))
});

if (typeof module !== 'undefined' && module.exports) module.exports = JournalWindowPolicy;
if (typeof window !== 'undefined') window.JournalWindowPolicy = JournalWindowPolicy;