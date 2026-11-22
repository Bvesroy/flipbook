/* ============================================================================
   Flipbook PanelUI Components & Animations Test Suite
   Verifies:
   - PanelUI spring physics & constants (stiffness 300, damping 20, mass 0.4)
   - Token completeness & reduced-motion accessibility overrides
   - Stylesheet syntax, AnimatedPressable classes, and spring switches
   - PanelUI runtime API and Toast system
   ========================================================================== */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const panelui = require('../renderer/panelui.js');

test('1. PanelUI Spring Physics: Valid Reanimated Spring Constants', () => {
  const config = panelui.springConfig;
  assert.ok(config, 'springConfig must be exported');
  assert.equal(config.stiffness, 300, 'Stiffness must match PanelUI default (300)');
  assert.equal(config.damping, 20, 'Damping must match PanelUI default (20)');
  assert.equal(config.mass, 0.4, 'Mass must match PanelUI default (0.4)');
  assert.equal(config.pressScale, 0.97, 'Tactile pressScale must be 0.97');
  assert.equal(config.pressScaleIcon, 0.94, 'Icon pressScale must be 0.94');
  assert.equal(config.pressScaleCard, 0.985, 'Card pressScale must be 0.985');
});

test('2. Token Completeness: PanelUI spring curves & duration tokens in tokens.css', () => {
  const tokensPath = path.join(ROOT, 'renderer', 'tokens.css');
  const tokensContent = fs.readFileSync(tokensPath, 'utf8');

  assert.ok(tokensContent.includes('--ease-spring-snappy:'), 'Must define --ease-spring-snappy');
  assert.ok(tokensContent.includes('--ease-spring-bounce:'), 'Must define --ease-spring-bounce');
  assert.ok(tokensContent.includes('--ease-spring-smooth:'), 'Must define --ease-spring-smooth');
  assert.ok(tokensContent.includes('--duration-press:'), 'Must define --duration-press');
  assert.ok(tokensContent.includes('--duration-switch:'), 'Must define --duration-switch');
  assert.ok(tokensContent.includes('--duration-toast:'), 'Must define --duration-toast');
  assert.ok(tokensContent.includes('--press-scale-btn:'), 'Must define --press-scale-btn');

  // Verify reduced-motion coverage
  assert.ok(tokensContent.includes('prefers-reduced-motion: reduce'), 'Must have prefers-reduced-motion media query');
  assert.ok(tokensContent.includes('--duration-press: 0ms;'), 'Reduced motion must zero out press duration');
  assert.ok(tokensContent.includes('--press-scale-btn: 1;'), 'Reduced motion must disable scaling');
});

test('3. PanelUI Components Stylesheet: Class coverage & physical transitions', () => {
  const cssPath = path.join(ROOT, 'renderer', 'panelui-components.css');
  assert.ok(fs.existsSync(cssPath), 'panelui-components.css must exist');
  const cssContent = fs.readFileSync(cssPath, 'utf8');

  // AnimatedPressable coverage
  assert.ok(cssContent.includes('.btn:not(:disabled):active'), 'Must handle tactile button active press');
  assert.ok(cssContent.includes('var(--press-scale-btn, 0.97)'), 'Must apply 0.97 press scale');

  // Spring switch coverage
  assert.ok(cssContent.includes('.set-switch__thumb'), 'Must style switch thumb');
  assert.ok(cssContent.includes('translateX(18px)'), 'Switch must travel 18px');
  assert.ok(cssContent.includes('scaleX(1.15)'), 'Switch thumb must stretch on active press');

  // Segmented pop & Tab pop
  assert.ok(cssContent.includes('@keyframes panelui-pill-pop'), 'Must have segmented pill pop keyframes');
  assert.ok(cssContent.includes('@keyframes panelui-tab-pop'), 'Must have tab pop keyframes');

  // Dialog & Toast keyframes
  assert.ok(cssContent.includes('@keyframes panelui-modal-in'), 'Must have modal entrance keyframes');
  assert.ok(cssContent.includes('@keyframes panelui-toast-in'), 'Must have toast entrance keyframes');

  // Shimmer skeleton
  assert.ok(cssContent.includes('@keyframes panelui-shimmer'), 'Must have shimmer skeleton keyframes');
});

test('4. HTML Integration: Stylesheet and script included in index.html', () => {
  const htmlPath = path.join(ROOT, 'renderer', 'index.html');
  const htmlContent = fs.readFileSync(htmlPath, 'utf8');

  assert.ok(htmlContent.includes('panelui-components.css'), 'index.html must link panelui-components.css');
  assert.ok(htmlContent.includes('panelui.js'), 'index.html must load panelui.js');
  assert.ok(htmlContent.includes('id="readerScrubPreview"'), 'index.html must contain readerScrubPreview element');
});

test('5. 3D Page Curl Dynamics: Dynamic Shadow Falloff & Spine Crease', () => {
  const cssPath = path.join(ROOT, 'renderer', 'panelui-components.css');
  const css = fs.readFileSync(cssPath, 'utf8');

  assert.ok(css.includes('.reader .stf__outerShadow'), 'Must style .reader .stf__outerShadow');
  assert.ok(css.includes('--flip-shadow-intensity'), 'Must use dynamic --flip-shadow-intensity');
  assert.ok(css.includes('.reader .stf__innerShadow'), 'Must style .reader .stf__innerShadow');
  assert.ok(css.includes('.reader .reader__stage::after'), 'Must render spine specular crease');

  const panePath = path.join(ROOT, 'renderer', 'tabs', 'document-pane.js');
  const pane = fs.readFileSync(panePath, 'utf8');
  assert.ok(pane.includes('is-page-flipping'), 'Must toggle is-page-flipping class');
  assert.ok(pane.includes('--flip-shadow-intensity'), 'Must update --flip-shadow-intensity on state change');
});

test('6. Book Cover Opening & Closing Choreography: 3D Shared-Axis Transitions', () => {
  const cssPath = path.join(ROOT, 'renderer', 'panelui-components.css');
  const css = fs.readFileSync(cssPath, 'utf8');

  assert.ok(css.includes('.book-opening-proxy'), 'Must define .book-opening-proxy class');
  assert.ok(css.includes('@keyframes book-cover-open'), 'Must define book-cover-open keyframes');
  assert.ok(css.includes('.reader-entering'), 'Must define .reader-entering class');
  assert.ok(css.includes('.reader-closing'), 'Must define .reader-closing class');

  const appPath = path.join(ROOT, 'renderer', 'app.js');
  const app = fs.readFileSync(appPath, 'utf8');
  assert.ok(app.includes('book-opening-proxy'), 'app.js must construct proxy for cover opening');

  const viewerPath = path.join(ROOT, 'renderer', 'viewer.js');
  const viewer = fs.readFileSync(viewerPath, 'utf8');
  assert.ok(viewer.includes('reader-closing'), 'viewer.js must apply reader-closing on exit');
});

test('7. Fullscreen Chrome Autohide & Momentum Peek', () => {
  const cssPath = path.join(ROOT, 'renderer', 'panelui-components.css');
  const css = fs.readFileSync(cssPath, 'utf8');

  assert.ok(css.includes('.reader.is-full.peek-top:not(.edge-top) .reader__chrome--top'), 'Must define peek-top styles');
  assert.ok(css.includes('.reader.is-full.peek-bottom:not(.edge-bottom) .reader__chrome--bottom'), 'Must define peek-bottom styles');
  assert.ok(css.includes('.reader.is-full.edge-top .reader__chrome--top'), 'Must define edge-top reveal styles');
  assert.ok(css.includes('.reader.is-full.edge-bottom .reader__chrome--bottom'), 'Must define edge-bottom reveal styles');

  const viewerPath = path.join(ROOT, 'renderer', 'viewer.js');
  const viewer = fs.readFileSync(viewerPath, 'utf8');
  assert.ok(viewer.includes('peek-top'), 'viewer.js must calculate peek-top');
  assert.ok(viewer.includes('peek-bottom'), 'viewer.js must calculate peek-bottom');
});

test('8. Page Scrub & Thumbnail Filmstrip Preview: Inertial Scrubbing', () => {
  const cssPath = path.join(ROOT, 'renderer', 'panelui-components.css');
  const css = fs.readFileSync(cssPath, 'utf8');

  assert.ok(css.includes('.scrub-preview'), 'Must define .scrub-preview');
  assert.ok(css.includes('.scrub-preview__card'), 'Must define .scrub-preview__card');
  assert.ok(css.includes('.scrub-preview__thumb'), 'Must define .scrub-preview__thumb');
  assert.ok(css.includes('.reader__scrub:hover::-webkit-slider-thumb'), 'Must define thumb hover scaling');

  const viewerPath = path.join(ROOT, 'renderer', 'viewer.js');
  const viewer = fs.readFileSync(viewerPath, 'utf8');
  assert.ok(viewer.includes('updateScrubPreview'), 'viewer.js must implement updateScrubPreview');
  assert.ok(viewer.includes('renderScrubThumbnail'), 'viewer.js must implement renderScrubThumbnail');
  assert.ok(viewer.includes('scrubThumbCache'), 'viewer.js must maintain scrubThumbCache');
  assert.ok(viewer.includes('scrubInertiaTimer'), 'viewer.js must maintain scrubInertiaTimer');
});

test('9. Horizontal Sliding Page Transition Engine: Fluid Slide Navigation & Spring Physics', () => {
  const cssPath = path.join(ROOT, 'renderer', 'panelui-components.css');
  const css = fs.readFileSync(cssPath, 'utf8');

  assert.ok(css.includes('reader-page-slide-out-left'), 'Must define reader-page-slide-out-left keyframes');
  assert.ok(css.includes('reader-page-slide-in-right'), 'Must define reader-page-slide-in-right keyframes');
  assert.ok(css.includes('.reader__book.reader-slide-out-left'), 'Must define .reader-slide-out-left');
  assert.ok(css.includes('.reader__book.reader-slide-in-right'), 'Must define .reader-slide-in-right');

  const panePath = path.join(ROOT, 'renderer', 'tabs', 'document-pane.js');
  const pane = fs.readFileSync(panePath, 'utf8');
  assert.ok(pane.includes('slidePageTo'), 'document-pane.js must implement slidePageTo');
  assert.ok(pane.includes('reader-slide-out-left'), 'document-pane.js must toggle slide-out classes');
  assert.ok(pane.includes('reader-slide-in-right'), 'document-pane.js must toggle slide-in classes');
});

test('10. Document Tabs & Strip: FLIP reordering, collapse exit & audio/AI wave badge', () => {
  const cssPath = path.join(ROOT, 'renderer', 'panelui-components.css');
  const css = fs.readFileSync(cssPath, 'utf8');
  assert.ok(css.includes('.tab.is-closing'), 'Must define .tab.is-closing for collapse exit');
  assert.ok(css.includes('.tab__wave'), 'Must define .tab__wave');
  assert.ok(css.includes('tab-wave-pulse'), 'Must define tab-wave-pulse keyframes');

  const tabBarPath = path.join(ROOT, 'renderer', 'tabs', 'tab-bar.js');
  const tabBar = fs.readFileSync(tabBarPath, 'utf8');
  assert.ok(tabBar.includes('animateCloseTab'), 'tab-bar.js must implement animateCloseTab');
  assert.ok(tabBar.includes('firstPositions'), 'tab-bar.js must calculate FLIP firstPositions');
  assert.ok(tabBar.includes('tab__wave'), 'tab-bar.js must mount tab__wave for live processing');
});

test('11. Library Grid & Book Shelves: Stagger entrance, 3D tilt sheen & trash paper-toss', () => {
  const cssPath = path.join(ROOT, 'renderer', 'panelui-components.css');
  const css = fs.readFileSync(cssPath, 'utf8');
  assert.ok(css.includes('book-cascade-in'), 'Must define book-cascade-in animation');
  assert.ok(css.includes('paper-toss-arc'), 'Must define paper-toss-arc disposal animation');

  const libPath = path.join(ROOT, 'renderer', 'library.js');
  const lib = fs.readFileSync(libPath, 'utf8');
  assert.ok(lib.includes('animationDelay'), 'library.js must assign staggered animationDelay to book cards');

  const removeSheetPath = path.join(ROOT, 'renderer', 'remove-sheet.js');
  const removeSheet = fs.readFileSync(removeSheetPath, 'utf8');
  assert.ok(removeSheet.includes('is-tossing'), 'remove-sheet.js must apply is-tossing during removal');
});

test('12. AI Drawer & Research Inspector: Edge push, streaming shimmer & accordion grid interpolation', () => {
  const cssPath = path.join(ROOT, 'renderer', 'panelui-components.css');
  const css = fs.readFileSync(cssPath, 'utf8');
  assert.ok(css.includes('.reader.has-drawer-open .reader__stage'), 'Must define edge push padding on drawer open');
  assert.ok(css.includes('ai-glow-sweep'), 'Must define ai-glow-sweep shimmer');
  assert.ok(css.includes('grid-template-rows: 0fr'), 'Must define 0fr accordion collapsed state');
  assert.ok(css.includes('grid-template-rows: 1fr'), 'Must define 1fr accordion expanded state');

  const aiPath = path.join(ROOT, 'renderer', 'ai.js');
  const ai = fs.readFileSync(aiPath, 'utf8');
  assert.ok(ai.includes('has-drawer-open'), 'ai.js must toggle has-drawer-open class');
  assert.ok(ai.includes('ai-text--shimmer'), 'ai.js must apply ai-text--shimmer during streaming');
});

test('13. Settings, Controls & Modals: Slider expansion, category slide & segmented sliding pill', () => {
  const cssPath = path.join(ROOT, 'renderer', 'panelui-components.css');
  const css = fs.readFileSync(cssPath, 'utf8');
  assert.ok(css.includes('.set-slider::-webkit-slider-thumb'), 'Must define set-slider thumb');
  assert.ok(css.includes('slide-left'), 'Must define slide-left directional category switch');
  assert.ok(css.includes('slide-right'), 'Must define slide-right directional category switch');
  assert.ok(css.includes('.segmented__pill'), 'Must define .segmented__pill');

  const setUiPath = path.join(ROOT, 'renderer', 'settings', 'ui.js');
  const setUi = fs.readFileSync(setUiPath, 'utf8');
  assert.ok(setUi.includes('previousCategoryIndex'), 'ui.js must compute directional index difference');

  const panelUiPath = path.join(ROOT, 'renderer', 'panelui.js');
  const panelUi = fs.readFileSync(panelUiPath, 'utf8');
  assert.ok(panelUi.includes('initSegmentedPillTracking'), 'panelui.js must track and position segmented pill');
});
