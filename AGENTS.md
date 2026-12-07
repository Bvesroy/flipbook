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

### 5. Thumbnail DOM Globals (pdf.js + node-canvas)
`main/thumb/transport.js` installs `DOMMatrix`, `DOMPoint`, `ImageData`, `CanvasRenderingContext2D` and `Path2D` on `globalThis` before `pdf.js` is required, from **the same `canvas` module the page is drawn into**.
- **Why**: pdf.js builds a `DOMMatrix` to place a **tiling pattern** — the construct behind watermarks, dotted rules, boxed answer tables, and scanned exam-paper headers. pdf.js only installs that global from inside its own Node canvas factory, i.e. the module it evaluates when nobody passes a `canvasFactory`. Flipbook always passes one (`createCanvasFactory`), so that module never loads.
- **Second trap**: pdf.js ships its own nested `node_modules/canvas`. A matrix from that copy is rejected by our context (`TypeError: Expected DOMMatrix`), so installing *any* `DOMMatrix` is not enough — it must be ours.
- **Symptom when broken**: pages that use a pattern render nothing, the book is reported as unrenderable (`code: 'render'`, detail `Expected DOMMatrix`), and the shelf shows a placeholder instead of a cover.
- **Never** remove the `installRenderGlobals()` call or replace the globals with a hand-written matrix class.
- **Test suite**: `ELECTRON_RUN_AS_NODE=1 ./node_modules/electron/dist/Electron.app/Contents/MacOS/Electron --test test/thumbnails-tiling-pattern.test.js`

### 6. MEGA Shares (`main/mega/`)
MEGA is a supported folder provider, read-only, with **no new dependency**: `main/mega/crypto.js` (key scrambling, attribute blobs, CTR content), `main/mega/api.js` (the two API calls), `main/mega/shared-folder.js` (share cache, listing, download).
- **Folder links carry a 16-byte key**; file node keys are 32 bytes, delivered **AES-128-ECB encrypted under the share key** and condensed by XORing their halves. Attributes are **AES-128-CBC** (zero IV, `MEGA` prefix stripped); content is **AES-128-CTR** with bytes 16..24 of the node key as the nonce. Getting any of these subtly wrong produces garbage rather than an error, so change them only against `test/mega-shared-folder.test.js`, which builds a real share in reverse.
- **Downloading one node of a folder share** asks `{"a":"g","g":1,"ssl":2,"n":<node>}` with `?n=<share root>`; asking with `p` instead answers `-9`, which looks like "the file is gone" and is not. The URL arrives in `g` (`fa` is a failover spec, not a URL).
- **MEGA errors are shown in MEGA's terms**: `-9` → gone (`state: 'missing'`), `-11` → the link is missing its key. A dead share must never be reported as "unsupported".
- **Rows imported before this existed** carry the `mega://` link in `books.path`. Opening one downloads the file once, imports it like any other book, and **repairs that row in place** (`store.findBookBySourceUrl`) instead of adding a duplicate.
- The thumbnail engine draws a MEGA cover by downloading once into a scratch path (`main/thumb/engine.js` → `renderMegaFirstPage`), because MEGA has no byte-range endpoint to hand pdf.js.
- **Test suite**: `ELECTRON_RUN_AS_NODE=1 ./node_modules/electron/dist/Electron.app/Contents/MacOS/Electron --test test/mega-shared-folder.test.js` (offline, builds its own share). Live check: `MEGA_LIVE=1` with the test above.
