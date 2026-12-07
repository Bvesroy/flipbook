// test/discovery-hub-ux.test.js
//
// Contract checks for the Discovery hub UX pass. The renderer is a classic
// script (no module boundary) and the hub's DOM is built at runtime, so these
// pin the source-level contracts that make search and exploration behave:
// focus survival across repaints, keyboard parity, ARIA state and honest
// fallback styling. No line numbers are asserted.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
function read(rel) {
  return fs.readFileSync(path.join(ROOT, rel), 'utf8');
}
function has(text, re, message) {
  assert.match(text, re, message);
}

const js = read('renderer/discovery-hub.js');

test('Explore and Export use live, personalized public-source results', () => {
  has(js, /function buildExploreDashboard\(\)/, 'the Explore homepage is a dedicated view');
  has(js, /function buildExportPane\(\)/, 'Export is a dedicated Discovery destination');
  has(js, /recommender\.buildProfile\(activityForProfile\(reading\)\)/, 'reading and activity signals form the profile');
  has(js, /api\.papers\(\{\s*query: paperQuery[\s\S]{0,180}sources: \['arxiv'\]/, 'papers come from the live arXiv bridge');
  has(js, /wiki\.search\(\{ query: articleQuery/, 'articles come from the existing Wikipedia bridge');
  has(js, /exploreSection\('Related reference articles'/, 'Export includes importable encyclopedia references');
  has(js, /reading\.onChanged/, 'reading activity refreshes the recommendation profile');
  has(js, /upload\.wikimedia\.org[\s\S]{0,80}wikimedia\.org/, 'only approved public image hosts render');
  has(js, /host\.endsWith\('\.arxiv\.org'\)/, 'arXiv HTML thumbnails are supported when available');
  has(js, /flipbook\.discovery\.exploreCache/, 'public-source results are cached locally');
  const profileSource = js.match(/function activityForProfile\(reading\)\s*\{([\s\S]*?)\n  \}/);
  assert.ok(profileSource, 'the recommendation inputs are isolated in one profile builder');
  assert.doesNotMatch(profileSource[1], /Store\.state\.query/, 'private library searches are not sent as recommendation queries');
  const activationSource = js.match(/async activate\(pane\)\s*\{([\s\S]*?)\n    \},/);
  assert.ok(activationSource, 'the app route has a dedicated activation handler');
  assert.doesNotMatch(activationSource[1], /Store\.state\.query/, 'opening Explore does not forward the library search');
  assert.doesNotMatch(js, /Attention Is All You Need|Test-Time Computing Dynamics in Deep Generative Reasoners/, 'recommendations are not hard-coded examples');
  const html = read('renderer/index.html');
  const preload = read('preload.js');
  has(html, /discovery-recommendations\.js/, 'the profile ranker loads before the hub');
  has(html, /data-discovery="export"/, 'Export is reachable from the app navigation');
  has(html, /https:\/\/\*\.arxiv\.org/, 'the content policy permits arXiv paper images');
  has(preload, /papers:\s*\(params\)\s*=>\s*ipcRenderer\.invoke\('discoveryHub:papers',\s*params\s*\|\|\s*\{\}\)/, 'arXiv options pass through the existing IPC bridge');
  has(preload, /documents:\s*\(opts\)\s*=>\s*ipcRenderer\.invoke\('reading:documents',\s*opts\s*\|\|\s*\{\}\)/, 'reading history comes through the existing read API');
  has(preload, /onChanged:\s*\(handler\)\s*=>\s*\{[\s\S]{0,160}reading:changed/, 'reading changes can invalidate recommendations');
});

test('repaints keep focus on the control the reader was using', () => {
  has(js, /document\.activeElement/, 'paint() looks at the current focus');
  has(js, /dataset\.focusKey/, 'the focus key is read from the active node');
  has(js, /querySelectorAll\(['"]\[data-focus-key\]/, 'the new shell is searched for a focus target');
  has(js, /focus\(\{\s*preventScroll:\s*true\s*\}/, 'restored focus does not scroll the page');
  has(js, /data-focus-key/, 'focus keys are assigned to controls');
  for (const key of ['search-hero', 'search-results-', 'rail-', 'browse-address']) {
    assert.ok(js.includes(key), `focus key ${key} is assigned`);
  }
});

test('suggestion dropdowns support arrow keys, Enter and Escape', () => {
  has(js, /function bindSuggestionKeys/, 'one keyboard helper serves both search bars');
  has(js, /bindSuggestionKeys\(input, suggBox/, 'both inputs are wired');
  for (const key of ['ArrowDown', 'ArrowUp', 'Enter', 'Escape']) {
    assert.ok(js.includes(`'${key}'`), `${key} is handled`);
  }
  has(js, /e\.preventDefault\(\);[\s\S]{0,160}chooseSuggestion/, 'Enter selects instead of submitting');
  has(js, /addEventListener\(['"]mousedown['"]/, 'the mouse path is kept');
  has(js, /aria-activedescendant/, 'the active suggestion is announced');
});

test('tabs, results and the reader sheet carry ARIA state', () => {
  has(js, /setAttribute\(['"]role['"], ['"]tablist['"]\)/, 'rail and top nav are tablists');
  has(js, /setAttribute\(['"]aria-selected['"]/, 'tabs expose selection');
  has(js, /btn\.tabIndex = isActive \? 0 : -1/, 'roving tabindex on the top nav');
  has(js, /aria-live['"], ['"]polite/, 'result changes are announced');
  has(js, /aria-busy['"], state\.loading\[kind\]/, 'loading state is exposed');
  has(js, /setAttribute\(['"]role['"], ['"]dialog['"]\)/, 'the sheet is a dialog');
  has(js, /aria-modal['"], ['"]true['"]/, 'the sheet is modal');
  has(js, /document\.addEventListener\(['"]keydown['"], onKey, true\)/, 'Escape closes the sheet');
});

test('clickable exploration cards are keyboard operable', () => {
  has(js, /function enableKeyboardClicks/, 'a single helper upgrades click-only nodes');
  for (const selector of ['.hub-topic-card', '.hub-category-card', '.hub-subtopic-tag', '.hub-recent-chip', '.hub-history-row']) {
    assert.ok(js.includes(selector), `${selector} is covered`);
  }
  has(js, /setAttribute\(['"]role['"], ['"]button['"]\)/, 'role=button is applied');
  has(js, /node\.tabIndex = 0/, 'nodes enter the tab order');
  has(js, /e\.key === 'Enter' \|\| e\.key === ' '/, 'Enter and Space activate');
});

test('search intelligence and failures are handled honestly', () => {
  has(js, /function suggestionList/, 'suggestion payloads are normalized');
  for (const field of ['suggestions', 'items', 'queries']) {
    assert.ok(js.includes(`value.${field}`), `${field} shape is accepted`);
  }
  has(js, /value\.typos && value\.typos\.didYouMean/, 'nested typo hint is read');
  has(js, /res && res\.error && res\.ok !== false/, 'an error without ok:false is surfaced');
  has(js, /state\.error\[kind\] = String\(res\.error\)/, 'the error reaches the error empty state');
});

const css = read('renderer/discovery-hub.css');

test('hub CSS defines its own tokens and keyboard affordances', () => {
  for (const token of ['--bg-sunken:', '--border-subtle:', '--shadow-lg:']) {
    assert.ok(css.includes(token), `${token} is defined`);
  }
  for (const selector of ['.hub-tab:focus-visible', '.hub-top-nav__item:focus-visible', '.hub-card:focus-visible', '.hub-suggestion-item:focus-visible']) {
    assert.ok(css.includes(selector), `${selector} exists`);
  }
  assert.ok(/\.hub \.btn--ghost\s*\{/.test(css), 'ghost button variant is defined');
  assert.ok(/\.hub \.btn--xs\s*\{/.test(css), 'extra-small button variant is defined');
  const chipDefinitions = css.match(/(^|[},])\s*\.hub-chip\s*\{/gm) || [];
  assert.equal(chipDefinitions.length, 1, 'hub-chip has one authoritative definition');
});

test('hub CSS respects reduced motion, sticky search and narrow windows', () => {
  has(css, /@media \(prefers-reduced-motion: reduce\)/, 'reduced motion is honoured');
  has(css, /animation-duration:\s*0\.01ms/, 'animation is effectively disabled');
  has(css, /\.hub-top-nav\s*\{[^}]*position:\s*sticky/s, 'the top nav stays visible while results scroll');
  has(css, /\.hub-pane--search > \.hub-search\s*\{[^}]*min-height:\s*0/s, 'Explore scrolls within the available pane height');
  has(css, /\.hub-explore-card__categories/, 'cards have a category-tag treatment');
  const breakpoints = Array.from(css.matchAll(/@media[^{]*max-width:\s*(\d+)px/g), (m) => Number(m[1]));
  assert.ok(breakpoints.some((n) => n > 860), 'a breakpoint above 860px exists');
  assert.ok(breakpoints.some((n) => n <= 600), 'a phone-width breakpoint exists');
});

test('sidebar active state is announced and the permanent effects stay linked', () => {
  const app = read('renderer/app.js');
  const html = read('renderer/index.html');
  has(app, /effectiveDiscovery/, 'the sidebar reads the hub subsection when available');
  has(app, /window\.DiscoveryHub\.state/, 'hub state is consulted');
  has(app, /setAttribute\(['"]aria-current['"], ['"]page['"]\)/, 'the active item is announced');
  const discoveryStart = html.indexOf('id="discoveryGroup"');
  assert.notEqual(discoveryStart, -1, '#discoveryGroup should be present in renderer/index.html');
  const nextGroup = html.indexOf('<div class="navgroup"', discoveryStart + 1);
  const discoverySection = html.slice(discoveryStart, nextGroup === -1 ? html.length : nextGroup);
  has(discoverySection, /data-view="unified-discovery"/, 'Unified Discovery is present in #discoveryGroup');
  const values = Array.from(discoverySection.matchAll(/data-discovery="([^"]+)"/g), (m) => m[1]);
  assert.deepEqual(values, ['search', 'export', 'libgen', 'zlib']);
  for (const moved of ['browse', 'engines', 'wiki', 'papers', 'books', 'ai', 'downloads']) {
    assert.equal(discoverySection.includes(`data-discovery="${moved}"`), false, `moved item ${moved} is no longer a separate sidebar button`);
  }
  for (const movedEngine of ['arxiv', 'pubmed', 'semantic-scholar', 'searxng']) {
    assert.equal(discoverySection.includes(`data-ldr-engine="${movedEngine}"`), false, `moved LDR engine ${movedEngine} is no longer a separate sidebar button`);
  }
  assert.match(html, /leon-vasari-effects\.css/, 'AGENTS.md invariant: effects stylesheet linked');
  assert.match(html, /leon-vasari-effects\.js/, 'AGENTS.md invariant: effects script linked');
});
