const { test } = require('node:test');
const assert = require('node:assert/strict');
const Policy = require('../renderer/journal/window-policy.js');

test('journal window accepts journal, reader, and app-settings commands only', () => {
  for (const action of ['settings', 'newJournal', 'addBookmark', 'nextPage', 'prevPage', 'newTab', 'closeTab', 'closeAllTabs', 'reopenTab', 'selectTab', 'nextTab', 'prevTab', 'splitView', 'toggleTabBar']) {
    assert.equal(Policy.allows(action), true, `${action} should remain available`);
  }

  for (const action of ['import', 'importFolder', 'newCollection', 'view', 'layout', 'toggleSidebar', 'exportBackup', 'restoreSession']) {
    assert.equal(Policy.allows(action), false, `${action} should be blocked`);
  }
});