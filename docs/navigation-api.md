# Navigation API — AGENT 2

*Branch: dev/feature-expansion*

All navigation globals are set by the time `DOMContentLoaded` fires.
Other agents can call these at any point after that.

---

## 1. Top-level `window.Nav`

The single integration point for all other agents.

```js
// Navigate to a section
window.Nav.go('journal');
window.Nav.go('chemistry');           // placeholder surface until Agent 7 builds it

// Navigate using the Store view name (backward-compat)
window.Nav.goView('research', { researchView: 'search' });

// History
window.Nav.back();
window.Nav.forward();

// Overlays
window.Nav.palette();                 // open command palette

// Register a command palette entry
window.Nav.command('myFeature.doThing', {
  label:    'My Feature: Do the Thing',
  group:    'My Feature',
  icon:     'sparkles',
  keywords: ['thing', 'feature'],
  shortcut: 'Meta+Shift+T',           // display only
  run:      () => myFeature.doThing()
});

// Register a universal search provider
window.Nav.search('myFeature', {
  label:    'My Feature',
  priority: 8,
  search:   async (query) => {
    // return an array of SearchResult objects
    return [{ id: '1', title: 'Result 1', subtitle: 'detail', icon: 'book', onClick: () => {} }];
  }
});

// Register a keyboard shortcut
window.Nav.shortcut('myFeature.action', {
  label:    'My Feature: Action',
  group:    'My Feature',
  shortcut: 'Meta+Shift+T',
  handler:  (event) => myFeature.action()
});

// Pin something to the sidebar Pinned group
window.Nav.pin('section:chemistry', {
  type:    'section',
  label:   'Chemistry Explorer',
  icon:    'sparkles',
  payload: { sectionId: 'chemistry' }
});
window.Nav.unpin('section:chemistry');

// Theme
window.Nav.theme.set('dark');         // 'light' | 'dark' | 'auto'
window.Nav.theme.toggle();
window.Nav.theme.active();            // 'light' | 'dark'

// Section switcher
window.Nav.switcher.show();
window.Nav.switcher.close();
window.Nav.switcher.toggle();
```

---

## 2. `window.NavRouter` — Section registry

### Register a section

```js
window.NavRouter.register({
  id:       'chemistry',          // unique section id
  label:    'Chemistry Explorer', // display name
  icon:     'sparkles',           // icon key from window.Icons
  view:     'chemistry',          // Store view name that this section owns
  group:    'switcher',           // 'library' | 'switcher' | 'custom'
  pinnable: true,
  activate: (opts) => {           // called when navigated to
    window.ChemistryExplorer.show();
  }
});
```

Built-in section ids: `home`, `all`, `reading`, `favorites`, `archives`,
`journal`, `analytics`, `reader`, `discovery`, `research`, `graph`,
`chemistry`, `settings`.

### Navigate

```js
window.NavRouter.go('journal');
window.NavRouter.goView('research', { researchView: 'categories' });
window.NavRouter.back();
window.NavRouter.forward();
window.NavRouter.canBack();         // boolean
window.NavRouter.canForward();      // boolean
```

### Query

```js
const sections = window.NavRouter.sections();   // all registered sections
const section  = window.NavRouter.get('graph'); // one section by id
```

### React to changes

```js
const unsub = window.NavRouter.onSectionsChange((sections) => { ... });
unsub(); // detach
```

---

## 3. `window.NavPalette` — Command palette

```js
// Register a command
window.NavPalette.register('agent4.newJournalEntry', {
  label:    'New Journal Entry',
  group:    'Journal',
  icon:     'note',
  keywords: ['journal', 'write', 'entry', 'new'],
  shortcut: 'Meta+Shift+N',   // display only
  run:      () => JournalView.newEntry()
});

window.NavPalette.unregister('agent4.newJournalEntry');

// Search programmatically
const results = window.NavPalette.search('journal'); // CommandEntry[]

// Programmatic open/close
window.NavPalette.open();
window.NavPalette.close();
window.NavPalette.toggle();
window.NavPalette.isOpen(); // boolean
```

---

## 4. `window.ShortcutRegistry` — Keyboard shortcuts

```js
// Register (handler fires on keydown, skipped when typing in input/textarea)
window.ShortcutRegistry.register('agent7.focusPeriodicTable', {
  label:    'Focus Periodic Table',
  group:    'Chemistry Explorer',
  shortcut: 'Meta+Shift+C',
  handler:  (event) => { ChemistryExplorer.focusTable(); }
});

// User customisation (also called by settings panel)
window.ShortcutRegistry.setShortcut('agent7.focusPeriodicTable', 'Meta+Alt+C');
window.ShortcutRegistry.resetShortcut('agent7.focusPeriodicTable');
window.ShortcutRegistry.resetAll();

// Query
const all = window.ShortcutRegistry.list();  // ShortcutEntry[]

// Subscribe to changes (for settings panel re-render)
const unsub = window.ShortcutRegistry.onShortcutsChange((entries) => { ... });
```

Shortcut string format: `"Meta+K"` / `"Meta+Shift+P"` / `"Alt+1"`.
`Meta` = Cmd on Mac.

---

## 5. `window.UniversalSearch` — Search providers

```js
// Register a provider
window.UniversalSearch.registerProvider('knowledge', {
  label:    'Knowledge Graph',
  priority: 7,
  search:   async (query) => {
    const nodes = await GraphService.search(query);
    return nodes.map((n) => ({
      id:       `graph-${n.id}`,
      title:    n.label,
      subtitle: n.type,
      icon:     'tree',
      section:  'Knowledge Graph',
      onClick:  () => GraphView.focusNode(n.id)
    }));
  }
});

window.UniversalSearch.unregisterProvider('knowledge');

// Programmatic open/close
window.UniversalSearch.open();
window.UniversalSearch.close();
window.UniversalSearch.isOpen(); // boolean
```

**SearchResult shape:**

| Field | Type | Required | Description |
|-------|------|----------|-------------|
| `id` | string | ✓ | Unique within provider |
| `title` | string | ✓ | Primary display text |
| `subtitle` | string | | Secondary line |
| `icon` | string | | Icon key |
| `section` | string | | Section badge (top-right) |
| `onClick` | function | ✓ | Called when item is chosen |

---

## 6. `window.ContextMenu` — Contextual action menus

```js
// Show from a contextmenu event
element.addEventListener('contextmenu', (e) => {
  window.ContextMenu.showFromEvent(e, [
    { label: 'Open',         icon: 'book',  run: () => open() },
    { separator: true },
    { label: 'Remove',       danger: true,  run: () => remove() },
    { label: 'Share',        hint: '⌘S',   run: () => share() },
    {
      label:   'More',
      submenu: [
        { label: 'Info',    run: () => info() },
        { label: 'Archive', run: () => archive() }
      ]
    }
  ]);
});

// Build manually (for non-event triggers)
const menu = window.ContextMenu.build([{ label: 'Action', run: () => {} }]);
menu.show(x, y);
menu.remove();
```

---

## 7. `window.NavFavorites` — Pinned sidebar items

```js
window.NavFavorites.pin('section:journal', {
  type:    'section',      // 'section' | 'folder' | 'collection' | 'custom'
  label:   'Journals',
  icon:    'note',
  payload: { sectionId: 'journal', view: 'journal' }
});

window.NavFavorites.unpin('section:journal');
window.NavFavorites.isPinned('section:journal');  // boolean
window.NavFavorites.list();                        // PinnedItem[]
```

Pinned items are persisted to `localStorage['flipbook.nav.pinned']`.
They support drag-to-reorder within the Pinned group.

---

## 8. `window.NavTheme` — Light/dark theme

```js
window.NavTheme.set('dark');     // 'light' | 'dark' | 'auto'
window.NavTheme.get();           // stored preference
window.NavTheme.active();        // resolved: 'light' | 'dark'
window.NavTheme.toggle();

const unsub = window.NavTheme.onChange((actual, pref) => { ... });
```

Theme is applied as `data-theme="dark"` on `<html>`.  Tokens in `tokens.css`
handle all colour changes.

---

## 9. `window.SidebarResize`

```js
window.SidebarResize.reset(); // reset to 232px default
```

Persists to `localStorage['flipbook.nav.sidebarWidth']`.
Range: 160–400 px.

---

## 10. Keyboard shortcuts quick reference

| Action | Default |
|--------|---------|
| Command Palette | ⌘K |
| Universal Search | ⌘⇧F |
| Section Switcher | ⌘⇧S |
| Go Back | ⌘[ |
| Go Forward | ⌘] |
| Toggle Sidebar | ⌘⌃S |
| Go to Home | ⌘1 |
| Go to PDF Reader | ⌘2 |
| Go to Journal | ⌘3 |
| Go to Discovery | ⌘4 |
| Go to Research | ⌘5 |
| Go to Knowledge Graph | ⌘6 |
| Open Settings | ⌘, |

All shortcuts are user-customisable via Settings → Shortcuts.

---

## 11. Section transition animations

Add `.content--transitioning` to `#content` to trigger the cross-fade
animation defined in `nav/nav.css`:

```js
const content = document.getElementById('content');
content.classList.add('content--transitioning');
content.addEventListener('animationend', () => {
  content.classList.remove('content--transitioning');
}, { once: true });
```

---

*Written by AGENT 2.  Questions: file issues against `renderer/nav/`.*
