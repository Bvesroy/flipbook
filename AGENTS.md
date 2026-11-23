# Repository Guidelines & Invariants

## Core Invariants: Do Not Break or Remove

### 1. Leon Vasari Film Archive Aesthetic & Effects (MANDATORY & PERMANENT)
All tactile archival effects ported from `leon-vasari-—-film-archive 2` and `leon-vasari` are permanent architectural features of FlipBook:
- **`renderer/leon-vasari-effects.css`**: Defines `--lv-*` archival tokens, `.paper-grain` SVG fractal noise overlay, `.floor-shadow` radial perspective shadow, `.v-cursor` tactile custom cursor, and dynamic `--tilt-x` / `--tilt-y` 3D parallax tilt.
- **`renderer/leon-vasari-effects.js`**: Drives the cursor smoothing lerp loop, interactive hover states (`OPEN`, `INDEX`, `btn`), floor shadow auto-mount, and pointer parallax tilt on book covers.
- **`renderer/index.html`**: Must ALWAYS link `leon-vasari-effects.css` and `leon-vasari-effects.js`.
- **Test suite**: `npm run test:leon-vasari` (`test/leon-vasari-effects.test.js`) verifies these invariants.
**WARNING TO AGENTS**: NEVER delete, overwrite, un-link, or disable `leon-vasari-effects.css` or `leon-vasari-effects.js`. Any modification must preserve or enhance these effects, never strip them.

### 2. PanelUI Components & Animations
- `renderer/panelui-components.css` and `renderer/panelui.js` provide the PanelUI components and animations.
- Verified by `npm run test:panelui` (`test/panelui-animations.test.js`).

### 3. Settings Ecosystem
- Verified by `npm run test:settings` (`test/settings-ecosystem.test.js`).
- All 10 invariant checks must pass.

### 4. 3D Page Curl & Turn Engine
- St.PageFlip 3D physics engine in `renderer/tabs/document-pane.js` must remain functional and not blocked by outer click interceptors.
