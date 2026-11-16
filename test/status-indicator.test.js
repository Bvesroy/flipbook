// test/status-indicator.test.js
// Verification for the universal online-only visual indicator and status logic.
const { test, describe, beforeEach } = require('node:test');
const assert = require('node:assert');

// Minimal DOM shim for unit testing renderer DOM components in Node/Electron test runner
function setupMinimalDOM() {
  class MockElement {
    constructor(tagName) {
      this.tagName = tagName.toUpperCase();
      this.className = '';
      this.textContent = '';
      this.title = '';
      this.attributes = {};
      this.dataset = {};
      this.children = [];
      this.parentNode = null;
      this.classList = {
        add: (...cls) => {
          const set = new Set(this.className.split(/\s+/).filter(Boolean));
          for (const c of cls) set.add(c);
          this.className = [...set].join(' ');
        },
        remove: (...cls) => {
          const set = new Set(this.className.split(/\s+/).filter(Boolean));
          for (const c of cls) set.delete(c);
          this.className = [...set].join(' ');
        },
        contains: (c) => this.className.split(/\s+/).includes(c),
        toggle: (c, force) => {
          if (force === undefined) {
            if (this.classList.contains(c)) this.classList.remove(c);
            else this.classList.add(c);
          } else if (force) {
            this.classList.add(c);
          } else {
            this.classList.remove(c);
          }
        }
      };
    }

    setAttribute(name, val) {
      this.attributes[name] = String(val);
      if (name.startsWith('data-')) {
        const key = name.slice(5).replace(/-([a-z])/g, (_, l) => l.toUpperCase());
        this.dataset[key] = String(val);
      }
    }

    getAttribute(name) {
      return this.attributes[name] ?? null;
    }

    appendChild(child) {
      if (typeof child === 'string') {
        this.textContent += child;
        return child;
      }
      child.parentNode = this;
      this.children.push(child);
      return child;
    }

    querySelector(selector) {
      const clsMatch = selector.match(/^\.([a-zA-Z0-9_-]+)/);
      if (clsMatch) {
        const cls = clsMatch[1];
        for (const ch of this.children) {
          if (ch.classList && ch.classList.contains(cls)) return ch;
          const found = ch.querySelector?.(selector);
          if (found) return found;
        }
      }
      return null;
    }

    querySelectorAll(selector) {
      const results = [];
      const clsMatch = selector.match(/^\.([a-zA-Z0-9_-]+)/);
      if (clsMatch) {
        const cls = clsMatch[1];
        for (const ch of this.children) {
          if (ch.classList && ch.classList.contains(cls)) results.push(ch);
          if (ch.querySelectorAll) results.push(...ch.querySelectorAll(selector));
        }
      }
      return results;
    }

    remove() {
      if (this.parentNode) {
        const idx = this.parentNode.children.indexOf(this);
        if (idx !== -1) this.parentNode.children.splice(idx, 1);
        this.parentNode = null;
      }
    }
  }

  global.document = {
    createElement: (tag) => new MockElement(tag)
  };
  global.window = global.window || {};
  global.window.Store = {
    state: {
      books: [],
      folderListing: null
    },
    fileStateOf: (b) => null
  };
}

setupMinimalDOM();

const StatusIndicator = require('../renderer/status-indicator.js');

describe('StatusIndicator: Status Resolution Logic', () => {
  test('correctly identifies ordinary local files', () => {
    const localBook = { id: 1, title: 'Local Book.pdf', origin: 'local', path: '/Users/bves/books/1.pdf' };
    assert.equal(StatusIndicator.resolveStatus(localBook), StatusIndicator.STATUS.LOCAL);
    assert.equal(StatusIndicator.isOnlineOnly(localBook), false);

    const linkedBook = { id: 2, title: 'Linked.pdf', origin: 'linked', path: '/Users/bves/Downloads/linked.pdf' };
    assert.equal(StatusIndicator.resolveStatus(linkedBook), StatusIndicator.STATUS.LOCAL);
    assert.equal(StatusIndicator.isOnlineOnly(linkedBook), false);

    const legacyLocalBook = { id: 3, title: 'Old.pdf', source: 'local', path: '/books/old.pdf' };
    assert.equal(StatusIndicator.resolveStatus(legacyLocalBook), StatusIndicator.STATUS.LOCAL);
    assert.equal(StatusIndicator.isOnlineOnly(legacyLocalBook), false);
  });

  test('correctly identifies online-only cloud files', () => {
    const onlineCloudBook = {
      id: 10,
      title: 'Cloud Doc.pdf',
      origin: 'remote',
      remote_provider: 'gdrive',
      remote_id: 'gdrive-123',
      remote_url: 'https://drive.google.com/uc?id=123',
      offline_state: 'none'
    };
    assert.equal(StatusIndicator.resolveStatus(onlineCloudBook), StatusIndicator.STATUS.ONLINE_ONLY);
    assert.equal(StatusIndicator.isOnlineOnly(onlineCloudBook), true);

    const legacyRemoteBook = {
      id: 11,
      title: 'Remote Stream.pdf',
      source: 'remote',
      path: 'https://example.com/stream.pdf',
      offline_state: 'none'
    };
    assert.equal(StatusIndicator.resolveStatus(legacyRemoteBook), StatusIndicator.STATUS.ONLINE_ONLY);
    assert.equal(StatusIndicator.isOnlineOnly(legacyRemoteBook), true);
  });

  test('correctly identifies downloading files', () => {
    const downloadingBook = {
      id: 20,
      title: 'Downloading Doc.pdf',
      origin: 'remote',
      remote_url: 'https://example.com/book.pdf',
      offline_state: 'downloading'
    };
    assert.equal(StatusIndicator.resolveStatus(downloadingBook), StatusIndicator.STATUS.DOWNLOADING);
    assert.equal(StatusIndicator.isOnlineOnly(downloadingBook), false);
  });

  test('correctly identifies available-offline files', () => {
    const offlineBook = {
      id: 30,
      title: 'Cached Cloud Doc.pdf',
      origin: 'remote',
      remote_url: 'https://example.com/book.pdf',
      offline_state: 'complete',
      offline_copy_path: '/Users/bves/flipbook/.flipbook/offline/30.offline-copy.pdf'
    };
    assert.equal(StatusIndicator.resolveStatus(offlineBook), StatusIndicator.STATUS.AVAILABLE_OFFLINE);
    assert.equal(StatusIndicator.isOnlineOnly(offlineBook), false);
  });

  test('correctly identifies missing or dead-link files', () => {
    const missingLocal = {
      id: 40,
      title: 'Vanished.pdf',
      origin: 'local',
      storage_status: 'missing'
    };
    assert.equal(StatusIndicator.resolveStatus(missingLocal), StatusIndicator.STATUS.MISSING);
    assert.equal(StatusIndicator.isOnlineOnly(missingLocal), false);

    const deadRemote = {
      id: 41,
      title: 'Dead.pdf',
      origin: 'remote',
      storage_status: 'missing'
    };
    assert.equal(StatusIndicator.resolveStatus(deadRemote), StatusIndicator.STATUS.MISSING);
    assert.equal(StatusIndicator.isOnlineOnly(deadRemote), false);
  });

  test('correctly identifies failed downloads', () => {
    const failedDownloadBook = {
      id: 50,
      title: 'Failed.pdf',
      origin: 'remote',
      remote_url: 'https://example.com/fail.pdf',
      offline_state: 'none',
      offline_error: 'Network connection lost'
    };
    assert.equal(StatusIndicator.resolveStatus(failedDownloadBook), StatusIndicator.STATUS.FAILED_DOWNLOAD);
    assert.equal(StatusIndicator.isOnlineOnly(failedDownloadBook), false);
  });

  test('correctly identifies folder items: local folder vs cloud folder', () => {
    // Local folder item
    const localFolderItem = {
      type: 'file',
      name: 'Local Chapter.pdf',
      path: '/Users/bves/Documents/Manuals/Local Chapter.pdf',
      provider: null
    };
    assert.equal(StatusIndicator.resolveStatus(localFolderItem), StatusIndicator.STATUS.LOCAL);
    assert.equal(StatusIndicator.isOnlineOnly(localFolderItem), false);

    // Cloud folder item
    const cloudFolderItem = {
      type: 'file',
      name: 'Google Drive Document.pdf',
      remoteId: 'drv-999',
      provider: 'gdrive',
      url: 'https://drive.google.com/uc?export=download&id=drv-999',
      path: null
    };
    assert.equal(StatusIndicator.resolveStatus(cloudFolderItem), StatusIndicator.STATUS.ONLINE_ONLY);
    assert.equal(StatusIndicator.isOnlineOnly(cloudFolderItem), true);

    // Cloud folder item whose book was downloaded offline in the library
    global.window.Store.state.books = [
      {
        id: 999,
        remote_id: 'drv-999',
        origin: 'remote',
        offline_state: 'complete',
        offline_copy_path: '/path/to/offline.pdf'
      }
    ];
    assert.equal(StatusIndicator.resolveStatus(cloudFolderItem), StatusIndicator.STATUS.AVAILABLE_OFFLINE);
    assert.equal(StatusIndicator.isOnlineOnly(cloudFolderItem), false);
    global.window.Store.state.books = [];
  });
});

describe('StatusIndicator: Visual Indicator Component & Accessibility', () => {
  test('creates green dot with exact tooltip and accessibility attributes for online-only files', () => {
    const onlineBook = { id: 100, title: 'Online File.pdf', origin: 'remote' };
    const dot = StatusIndicator.createIndicator(onlineBook);

    assert.ok(dot, 'indicator element must be created for online-only file');
    assert.ok(dot.classList.contains('file-status-dot'), 'has base class');
    assert.ok(dot.classList.contains('file-status-dot--online'), 'has online modifier class');
    assert.equal(dot.getAttribute('role'), 'status', 'role="status" for accessibility');
    assert.equal(dot.getAttribute('aria-label'), StatusIndicator.TOOLTIP_TEXT, 'exact aria-label');
    assert.equal(dot.title, 'Online only — Internet connection required', 'exact tooltip on hover');
    assert.equal(dot.dataset.status, 'online-only');
  });

  test('does not create indicator for local or completed offline files', () => {
    const localBook = { id: 101, title: 'Local.pdf', origin: 'local', path: '/local.pdf' };
    assert.equal(StatusIndicator.createIndicator(localBook), null, 'never create for local files');

    const offlineBook = { id: 102, title: 'Offline.pdf', origin: 'remote', offline_state: 'complete' };
    assert.equal(StatusIndicator.createIndicator(offlineBook), null, 'never create for completed offline downloads');

    const downloadingBook = { id: 103, title: 'Down.pdf', origin: 'remote', offline_state: 'downloading' };
    assert.equal(StatusIndicator.createIndicator(downloadingBook), null, 'no indicator for downloading files');
  });
});

describe('StatusIndicator: Layout Consistency across All Views', () => {
  test('Grid View (.book__title): indicator is appended at end of filename', () => {
    const container = document.createElement('div');
    container.className = 'book__title';
    const onlineBook = { id: 201, title: 'Grid Cloud.pdf', origin: 'remote' };

    StatusIndicator.attachToFilename(container, onlineBook, onlineBook.title, { textClassName: 'book__title-text' });

    assert.equal(container.children.length, 2);
    assert.equal(container.children[0].className, 'book__title-text');
    assert.equal(container.children[0].textContent, 'Grid Cloud.pdf');
    assert.ok(container.children[1].classList.contains('file-status-dot'));
    assert.equal(container.children[1].title, 'Online only — Internet connection required');

    // Local file has no indicator
    const localContainer = document.createElement('div');
    localContainer.className = 'book__title';
    const localBook = { id: 202, title: 'Grid Local.pdf', origin: 'local' };
    StatusIndicator.attachToFilename(localContainer, localBook, localBook.title, { textClassName: 'book__title-text' });

    assert.equal(localContainer.children.length, 1);
    assert.equal(localContainer.children[0].textContent, 'Grid Local.pdf');
    assert.equal(localContainer.querySelector('.file-status-dot'), null);
  });

  test('List View (.bookrow__title): indicator is appended at end of filename', () => {
    const container = document.createElement('div');
    container.className = 'bookrow__title';
    const onlineBook = { id: 301, title: 'List Cloud.pdf', origin: 'remote' };

    StatusIndicator.attachToFilename(container, onlineBook, onlineBook.title, { textClassName: 'bookrow__title-text' });

    assert.equal(container.children.length, 2);
    assert.equal(container.children[0].className, 'bookrow__title-text');
    assert.equal(container.children[0].textContent, 'List Cloud.pdf');
    assert.ok(container.children[1].classList.contains('file-status-dot'));
  });

  test('Home View Continue Reading (.continuecard__title): indicator is appended at end of filename', () => {
    const container = document.createElement('div');
    container.className = 'continuecard__title';
    const onlineBook = { id: 401, title: 'Continue Cloud.pdf', origin: 'remote' };

    StatusIndicator.attachToFilename(container, onlineBook, onlineBook.title, { textClassName: 'continuecard__title-text' });

    assert.equal(container.children.length, 2);
    assert.equal(container.children[0].textContent, 'Continue Cloud.pdf');
    assert.ok(container.children[1].classList.contains('file-status-dot'));
  });

  test('Folder Contents: Grid and List views', () => {
    // Folder Grid View (.filecard__title)
    const cardTitle = document.createElement('div');
    cardTitle.className = 'filecard__title';
    const cloudItem = { type: 'file', name: 'Cloud Drive.pdf', provider: 'gdrive', remoteId: 'f-1' };
    StatusIndicator.attachToFilename(cardTitle, cloudItem, cloudItem.name, { textClassName: 'filecard__title-text' });

    assert.equal(cardTitle.children.length, 2);
    assert.equal(cardTitle.children[0].textContent, 'Cloud Drive.pdf');
    assert.ok(cardTitle.children[1].classList.contains('file-status-dot'));

    // Folder List View (.filerow__name)
    const rowName = document.createElement('span');
    rowName.className = 'filerow__name';
    StatusIndicator.attachToFilename(rowName, cloudItem, cloudItem.name, { textClassName: 'filerow__name-text' });

    assert.equal(rowName.children.length, 2);
    assert.equal(rowName.children[0].textContent, 'Cloud Drive.pdf');
    assert.ok(rowName.children[1].classList.contains('file-status-dot'));
  });
  test('Inspector Title (.inspector__title): indicator is attached for online-only books', () => {
    const inspectorTitle = document.createElement('div');
    inspectorTitle.className = 'inspector__title';
    const onlineBook = { id: 601, title: 'Inspector Online.pdf', origin: 'remote' };

    StatusIndicator.attachToFilename(inspectorTitle, onlineBook, onlineBook.title, { textClassName: 'inspector__title-text' });

    assert.equal(inspectorTitle.children.length, 2);
    assert.equal(inspectorTitle.children[0].textContent, 'Inspector Online.pdf');
    assert.ok(inspectorTitle.children[1].classList.contains('file-status-dot'));

    // Local book in inspector
    const localInspectorTitle = document.createElement('div');
    localInspectorTitle.className = 'inspector__title';
    const localBook = { id: 602, title: 'Inspector Local.pdf', origin: 'local' };

    StatusIndicator.attachToFilename(localInspectorTitle, localBook, localBook.title, { textClassName: 'inspector__title-text' });
    assert.equal(localInspectorTitle.children.length, 1);
    assert.equal(localInspectorTitle.querySelector('.file-status-dot'), null);
  });

  test('Search Results: displays indicator for matching online files and none for local files', () => {
    const allBooks = [
      { id: 701, title: 'Network Security Handbook.pdf', origin: 'remote', author: 'A. Stone' },
      { id: 702, title: 'Local Algorithms.pdf', origin: 'local', author: 'B. Smith' },
      { id: 703, title: 'Network Routing Protocols.pdf', origin: 'local', author: 'C. Davis' },
      { id: 704, title: 'Advanced Network Architectures.pdf', origin: 'remote', offline_state: 'complete' }
    ];

    // Query for "Network"
    const query = 'network';
    const searchResults = allBooks.filter(b => b.title.toLowerCase().includes(query));
    assert.equal(searchResults.length, 3);

    // 701 is online-only: MUST have green dot
    const card701 = document.createElement('div');
    card701.className = 'book__title';
    StatusIndicator.attachToFilename(card701, searchResults[0], searchResults[0].title);
    assert.ok(card701.querySelector('.file-status-dot'), 'online-only search match has green dot');

    // 703 is local: MUST NOT have green dot
    const card703 = document.createElement('div');
    card703.className = 'book__title';
    StatusIndicator.attachToFilename(card703, searchResults[1], searchResults[1].title);
    assert.equal(card703.querySelector('.file-status-dot'), null, 'local search match has no green dot');

    // 704 is downloaded offline: MUST NOT have green dot
    const card704 = document.createElement('div');
    card704.className = 'book__title';
    StatusIndicator.attachToFilename(card704, searchResults[2], searchResults[2].title);
    assert.equal(card704.querySelector('.file-status-dot'), null, 'downloaded offline search match has no green dot');
  });
});

describe('StatusIndicator: Dynamic Status Updates without Restarting Flipbook', () => {
  test('indicator lifecycle through download, complete, and eviction states', () => {
    const container = document.createElement('div');
    const book = { id: 501, title: 'Lifecycle.pdf', origin: 'remote', offline_state: 'none' };

    // 1. Initial State: Online only -> indicator shown
    StatusIndicator.attachToFilename(container, book, book.title);
    assert.ok(container.querySelector('.file-status-dot'), '1. online-only file displays green dot');

    // 2. Download starts: State = downloading -> indicator removed
    book.offline_state = 'downloading';
    StatusIndicator.updateContainer(container, book);
    assert.equal(container.querySelector('.file-status-dot'), null, '2. downloading file does not display green dot');

    // 3. Download fails: State = failed -> indicator removed (failed state)
    book.offline_state = 'none';
    book.offline_error = 'Timeout';
    StatusIndicator.updateContainer(container, book);
    assert.equal(container.querySelector('.file-status-dot'), null, '3. failed download does not display green dot');

    // 4. Retry and succeed: State = complete -> indicator removed (available offline)
    book.offline_error = null;
    book.offline_state = 'complete';
    book.offline_copy_path = '/path/to/downloaded.pdf';
    StatusIndicator.updateContainer(container, book);
    assert.equal(container.querySelector('.file-status-dot'), null, '4. completed offline download loses green dot');

    // 5. User removes offline copy: State = none -> indicator restored immediately
    book.offline_state = 'none';
    book.offline_copy_path = null;
    StatusIndicator.updateContainer(container, book);
    assert.ok(container.querySelector('.file-status-dot'), '5. returned to online-only: green dot restored');
  });
});
