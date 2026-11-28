# Feature 49 — Handwriting, Typography & Visual Annotation Tools

Feature manual and data dictionary for Batch 5 feature key `handwriting`.

> **Status of this document (read first).**
> This manual is written against the **binding** Batch 5 contract
> ([`docs/batch5/CONTRACT.md`](../CONTRACT.md)) and against the **existing, already
> shipped** handwriting subsystem in `renderer/annotate/`. At the time of writing,
> the Batch 5 core/UI/test modules for feature 49 (`main/batch5/handwriting/`,
> `renderer/batch5/handwriting/`, `test/batch5/handwriting/`) **do not exist yet** —
> only `main/batch5/contract.js`, `renderer/batch5/contract.js` and the contract are
> on disk. Contract-defined interfaces are therefore marked **PENDING** below.
>
> **This document makes no claim of any change to pre-existing code**, including
> `renderer/annotate/handwriting-fonts.js`, which is a *generated* file
> (`do not edit`, header at `renderer/annotate/handwriting-fonts.js:2`). Batch 5 is
> additive-only (`CONTRACT.md §0.1`). Where this manual cites `renderer/annotate/*`,
> it cites it as the **reference source / existing behaviour**, not as work done by
> this feature.

---

## 1. Mental model

Handwriting is **page-anchored typed text rendered in a hand-drawn face**. The user
clicks a spot on the page and types; a floating text box appears at that exact
point in the document and stays there through zoom, scroll, window resize, split
view and reopen. The words are real text (editable, selectable in the editor), not
an image, and they can be printed into an annotated PDF.

Three invariants define the feature (all verifiable in the reference source):

1. **One store, many projections.** A handwriting item is an ordinary annotation
   record — `type: 'handwriting'` on the shared `text` layer — persisted through the
   per-book annotation sidecar. The DOM layer is a *projection* of that record, not
   a second store (`renderer/annotate/handwriting-layer.js:6-9`).
2. **Normalized placement.** Geometry is stored as fractions of the **original**
   PDF page in `[0, 1]`; the renderer multiplies by the live page rectangle. No
   pixel coordinate from the current zoom is ever written
   (`renderer/annotate/handwriting-layer.js:23-25`, `CONTRACT.md §5`).
3. **Overlay only.** Ink is drawn in a DOM overlay above the page. It never
   mutates the source PDF; PDF output is a separate, explicit export step
   (`docs/flipbook-handwriting.md:148-171`).

Batch 5 feature 49 is the contract-level surface for this capability: a new
`b5_handwriting` table and `batch5:handwriting:*` ops (see §8–§9). The shipped
subsystem is the implementation reference the Batch 5 modules are built against —
the contract explicitly permits using it (`CONTRACT.md §9`, feature 49).

---

## 2. Font style gallery

### 2.1 Curated gallery (8 styles from 8 categories)

The font catalogue is compiled into `renderer/annotate/handwriting-fonts.js`
(`CATALOG`, lines 16–510; `familyCount: 15`, line 22). It ships **15 families /
16 faces**, which exceeds the contract's 5–10 minimum
(`CONTRACT.md:250-253`). The gallery below is a curated subset; the full licensed
inventory is in §2.3. All previews use the catalogue sample sentence
`"The quick brown fox jumps over the lazy dog 0123456789"`
(`handwriting-fonts.js:19`).

| # | Style | Family (`slug`) | Category | Default weight | Variable? | Good for |
|---|-------|-----------------|----------|----------------|-----------|----------|
| 1 | Clean note | Caveat (`caveat`) | natural | 400 | yes | General margin notes, the default hand |
| 2 | Notebook | Kalam (`kalam`) | notebook | 400 | no (400/700) | Longer study notes needing a bold option |
| 3 | Technical print-hand | Architects Daughter (`architects-daughter`) | technical | 400 | no | Diagram labels, equations, annotated figures |
| 4 | Marker | Permanent Marker (`permanent-marker`) | marker | 400 | no | Callouts and emphasis |
| 5 | Messy student | Gloria Hallelujah (`gloria-hallelujah`) | messy | 400 | no | "Scribbled in class" framing |
| 6 | Messy informal | Indie Flower (`indie-flower`) | messy | 400 | no | Light marginalia |
| 7 | Cursive | Dancing Script (`dancing-script`) | cursive | 500 | yes | Titles, personal annotations |
| 8 | Quick scribble | Reenie Beanie (`reenie-beanie`) | quick | 400 | no | Fast, small labels and pointers |

Category labels are defined at `handwriting-fonts.js:512-521`; default weights and
variable flags come from each catalog entry (e.g. Caveat 21–86, Kalam 308–353,
Reenie Beanie 448–477). The default font is Caveat
(`handwriting-fonts.js:548-550`).

### 2.2 Clear vs messy

"Clear" and "messy" are **category filters in the picker**, not a rendering flag.
The eight categories are `natural`, `messy`, `notebook`, `cursive`, `quick`,
`marker`, `technical`, `decorative` (`handwriting-fonts.js:512-521`), surfaced as
category chips in the picker (`renderer/annotate/font-picker.js:318-331`).

- **Clear styles** — `notebook`, `technical`, `natural`, `cursive`. Legible at
  small sizes, good for diagram labels and long notes (e.g. Caveat, Kalam,
  Architects Daughter, Dancing Script, Patrick Hand, Nothing You Could Do).
- **Messy styles** — `messy`, `quick`, `marker`. Deliberately informal; best at
  larger sizes and short text (Gloria Hallelujah, Indie Flower, Reenie Beanie,
  Just Another Hand, Permanent Marker).

Visual roughness is independent of the **rendering mode** (§4.2): even a messy
face can be typeset in *exact* mode, and a clean face can be jittered in *natural*
mode. The picker exposes each family on the same sample sentence so the choice is
made on the actual glyphs, not on a name
(`renderer/annotate/font-picker.js:382-385`).

### 2.3 License & attribution table (all shipped families)

**These are open-source fonts, not system stacks.** Every shipped family was
fetched from the upstream Google Fonts repository (`raw.githubusercontent.com/
google/fonts/main/...`), or from `fonts.gstatic.com` for the one family whose
repository copy is not a valid TTF (Reenie Beanie). The generated catalog records
the license id, license file, source URL, SHA-256 and byte size per file
(`handwriting-fonts.js:37-52` and each subsequent `files[]` entry). The license
texts were **verified present on disk** at authoring time: all 15 families have a
`OFL.txt` or `LICENSE.txt` beside the binary in
`renderer/assets/fonts/handwriting/<slug>/`; `catalog.json` is also present.

| Family | Category | License (verified in catalog) | License file on disk | Faces |
|--------|----------|-------------------------------|----------------------|-------|
| Architects Daughter | technical | **SIL OFL 1.1** | `architects-daughter/OFL.txt` | 1 |
| Caveat | natural | **SIL OFL 1.1** | `caveat/OFL.txt` | 1 variable |
| Caveat Brush | marker | **SIL OFL 1.1** | `caveat-brush/OFL.txt` | 1 |
| Dancing Script | cursive | **SIL OFL 1.1** | `dancing-script/OFL.txt` | 1 variable |
| Gloria Hallelujah | messy | **SIL OFL 1.1** | `gloria-hallelujah/OFL.txt` | 1 |
| Gochi Hand | decorative | **SIL OFL 1.1** | `gochi-hand/OFL.txt` | 1 |
| Homemade Apple | cursive | **Apache-2.0** | `homemade-apple/LICENSE.txt` | 1 |
| Indie Flower | messy | **SIL OFL 1.1** | `indie-flower/OFL.txt` | 1 |
| Just Another Hand | quick | **Apache-2.0** | `just-another-hand/LICENSE.txt` | 1 |
| Kalam | notebook | **SIL OFL 1.1** | `kalam/OFL.txt` | 2 (400, 700) |
| Nothing You Could Do | natural | **SIL OFL 1.1** | `nothing-you-could-do/OFL.txt` | 1 |
| Patrick Hand | notebook | **SIL OFL 1.1** | `patrick-hand/OFL.txt` | 1 |
| Permanent Marker | marker | **Apache-2.0** | `permanent-marker/LICENSE.txt` | 1 |
| Reenie Beanie | quick | **SIL OFL 1.1** | `reenie-beanie/OFL.txt` | 1 (`repaired: true`) |
| Shadows Into Light | natural | **SIL OFL 1.1** | `shadows-into-light/OFL.txt` | 1 |

Paths above are relative to `renderer/assets/fonts/handwriting/`. License ids are
quoted verbatim from the catalog (`license: "OFL-1.1"` / `"Apache-2.0"`, e.g.
lines 28, 218, 280, 420). No license has been inferred from a family name or from
a README claim. The distributor is recorded as
`"Google Fonts (google/fonts, SIL OFL 1.1 / Apache 2.0)"` (`handwriting-fonts.js:20`).
Both licenses permit redistribution inside an application provided the notice
travels with the font (`docs/flipbook-handwriting.md:39-40`).

**System stacks (NOT bundled, no license obligation introduced).** The DOM
projection's CSS fallback is `"Bradley Hand", cursive`
(`renderer/annotate/handwriting-layer.js:355-357`), and the picker previews fall
back to `cursive` (`font-picker.js:383-385`, `:483-497`). These are **system font
stacks** used only while a face is loading or if a face fails to load — no font
file is shipped for them. A record may also name a user-supplied family via
`data.fontFamily`; that is a reference to a font already available to the system,
not a bundled binary. The contract forbids bundling unlicensed font files
(`CONTRACT.md §9`); feature 49 adds none.

Reenie Beanie is the single upstream file that failed sfnt validation: the fetch
tool appends an empty glyph header, grows `glyf`, recomputes the table checksum and
`head.checkSumAdjustment`, and the catalog flags it `repaired: true`
(`handwriting-fonts.js:473-474`; `docs/flipbook-handwriting.md:42-48`).

---

## 3. Visual annotation roles — text boxes, margin notes, callouts, diagram labels

**Honest scoping.** The reference source implements one typographic object type:
`type: 'handwriting'` (and a separate plain `type: 'text'` annotation in
`renderer/annotate/engine.js:2133+`). It does **not** define distinct object classes
named "callout", "margin note" or "diagram label"; a grep of
`renderer/annotate/` finds no such type. The contract acceptance line lists these
as deliverables of feature 49 (`CONTRACT.md:252-253`), so:

- **Available now** (from the existing subsystem): every one of these *roles* can
  be produced by placing and styling a handwriting box — they differ by geometry,
  font, size and rotation, not by a separate data model.
- **PENDING** (Batch 5 feature 49): one-click named presets/templates for these
  roles, if the implementing UI agent adds them. No such preset exists on disk at
  authoring time; do not assume one.

| Role | How to produce it with the current object | Suggested settings |
|------|-------------------------------------------|--------------------|
| Text box | Default handwriting box; type multi-line text | `mode: exact`, Caveat/Kalam, auto-wrap to box width |
| Margin note | Narrow box anchored near the page edge, smaller type | `width ≈ 0.14–0.22`, `fontSize 14–18`, `align: left`, natural mode |
| Callout | Short, bold, slightly rotated box | Permanent Marker / Caveat Brush, `rotation 5–15°`, higher `variation` |
| Diagram label | Small exact-mode box over a figure | Architects Daughter/Gochi Hand, `fontSize 10–14`, `mode: exact`, `inkTexture: false` |

Line wrapping uses the same measured-advance function for the DOM, canvas and PDF
paths (`hwWrapText`, `renderer/annotate/model.js:347+`), so a boxed label prints as
it appeared on screen. A very long unbreakable token overflows rather than
shrinking the type (`docs/flipbook-handwriting.md:258-259`).

---

## 4. Typography & visual controls

### 4.1 Controls and ranges

Every mutation goes through a single clamped path —
`engine.updateHandwriting(id, patch)` (`renderer/annotate/engine.js:1942-2004`).
The picker (`renderer/annotate/font-picker.js:144-198`) exposes:

| Control | Range / values | Stored in | Clamp source |
|---------|----------------|-----------|--------------|
| Size (`fontSize`) | 8–96 in the picker; engine clamp 4–240 page-relative units | `data.fontSize` | `engine.js:1956-1958` |
| Weight (`weight`) | 100–900, stepped by 100; only real faces offered per family | `data.weight` | `engine.js:1959`, `font-picker.js:425-441` |
| Colour (`color`) | 8 named swatches + custom colour input | top-level `color` | `model.js:52-61`, `font-picker.js:446-458` |
| Opacity / transparency (`opacity`) | picker 0.1–1 (step 0.05); engine clamp 0–1. `0` = fully transparent | top-level `opacity` | `engine.js:1972`, `font-picker.js:156-158` |
| Line spacing (`lineSpacing`) | 0.9–2.4 picker; engine clamp 0.6–4 | `data.lineSpacing` | `engine.js:1960-1962` |
| Character spacing (`letterSpacing`) | −0.06–0.3 em picker; engine clamp −0.2–0.6 em | `data.letterSpacing` | `engine.js:1963-1965` |
| Variation (`variation`) | 0–1 (0 = no jitter) | `data.variation` | `engine.js:1968` |
| Alignment (`align`) | `left`, `center`, `right` | `data.align` | `engine.js:1966`, `model.js:120` |
| Rendering mode (`mode`) | `exact`, `natural` | `data.mode` | `engine.js:1967`, `model.js:121` |
| Ink texture (`inkTexture`) | boolean — per-glyph opacity jitter | `data.inkTexture` | `engine.js:1969` |
| Rotation (`rotation`) | 0–360°, 2 decimals; Shift-drag snaps to 15° | top-level `rotation` | `engine.js:1973-1976`, `handwriting-layer.js:659` |
| Geometry (`x,y,width,height`) | page-clamped to `[0,1]`, min box 44 px | top-level | `engine.js:1981-1992`, `handwriting-layer.js:684-686` |
| Lock (`locked`) | boolean — **text stays editable, position fixed** | top-level `locked` | `handwriting-layer.js:335-340`, `engine.js:1977` |

Defaults are `HW_DEFAULTS` (`model.js:102-118`): width `0.34`, height `0.09`,
`fontSize 20`, weight `400`, line spacing `1.32`, align `left`, mode `natural`,
variation `1`, colour `#1f2a44`, opacity `1`, `inkTexture false`, font slug
`caveat`. The picker keeps its own last-used settings in localStorage under
`flipbook.handwriting.settings` and inherits them into the next object
(`handwriting-fonts.js:525, 723-756`; `font-picker.js:553-579`).

### 4.2 Exact vs natural (clear vs messy is a font choice, not a mode)

- **Exact** — one text run per line; glyphs are the font's own design and the
  canvas/PDF use `ctx.letterSpacing`. Output is typographically identical to the
  face (`docs/flipbook-handwriting.md:87-90`; `handwriting-layer.js:402-412`).
- **Natural** — deterministic per-glyph offsets, rotation and scale derived from
  the record's stored `seed`, plus per-line baseline drift and optional ink-texture
  opacity jitter. The hash is a portable 32-bit mix, so the same seed renders the
  same hand at every zoom, in both panes, on reload and in export
  (`model.js:140-183`; `handwriting-layer.js:414-447`). Natural mode is a transform
  of one static face, not a multi-glyph handwriting engine — repeated letters keep
  the face's design (`docs/flipbook-handwriting.md:250-255`).

### 4.3 Manipulation

Create with the **✍ Write** tool (`H`): one click drops a box, the tool returns to
Select, and the inline editor opens with existing text selected
(`engine.js:1880-1924`). Or call `window.flipbook.annotations.write(page, x, y)`
(`renderer/annotate.js:447-449`).

Edit in a real `<textarea>` overlay; keystrokes are debounced 380 ms and the
ornamented projection is not rebuilt while the caret is in the box. Blur **or** a
click away flushes pending text and produces exactly **one** undo entry for the
whole editing session (`handwriting-fonts.js:37`, `handwriting-layer.js:492-534`).

Manipulate with drag, **eight resize handles**, a **rotate knob**, arrow-key nudge,
context menu (edit / change font / switch mode / duplicate / lock / delete),
duplicate with a re-scattered seed, and delete — all undoable
(`handwriting-layer.js:185-205, 545-733, 739-803`; `engine.js:2006-2111`;
nudge at `engine.js:2735-2745`). Resizing changes the box and never the type size
(`handwriting-layer.js:712-715`).

---

## 5. Placement & overlay-only guarantee

- Coordinates are **normalized 0..1 on the original PDF page**, never screen
  pixels (`CONTRACT.md:184-187`; `handwriting-layer.js:23-25`). The DOM projects
  them as `left/top/width/height` percentages of the page element
  (`handwriting-layer.js:294-305`).
- Font size is expressed against a notional 1000-unit page height; the live page
  height supplies the scale factor (`model.js:100, 124-133`). The typography system
  is therefore page-relative at every zoom and pane width
  (`handwriting-layer.js:301-305`).
- Geometry is clamped so a box cannot leave the page and cannot shrink below a
  44 px floor (`model.js:199-209`; `handwriting-layer.js:684-686`).
- Objects are sorted by `zIndex` inside their page holder
  (`handwriting-layer.js:135-137, 346`).
- **Overlay only:** the object's DOM stops pointer events from reaching the page
  flip or the drawing canvas (`pointerdown/click/dblclick` swallowed at
  `handwriting-layer.js:224-228`). It never writes into the source PDF. Hiding
  (`setHandwritingVisible` / the layer toggle) only toggles visibility — nothing is
  deleted (`engine.js:2113-2118`; `handwriting-layer.js:163-168`).
- **Export is a separate, explicit action**, not an implicit page mutation: the
  annotated-PDF painter embeds each face once as a subset TrueType via
  `@pdf-lib/fontkit`, keyed by slug and weight, and an unembeddable family degrades
  to Helvetica with a warning rather than aborting
  (`docs/flipbook-handwriting.md:164-171`). Batch 5 does not add a new PDF writer.

---

## 6. Data dictionary

### 6.1 `b5_handwriting` (Batch 5 contract table — PENDING)

Per `CONTRACT.md §2` (`main/batch5/handwriting/index.js`, `migrate(db)`), the
Batch 5 core module will create a table named `b5_handwriting` — idempotent
`CREATE TABLE IF NOT EXISTS` only, no `ALTER` of any pre-existing table. Standard
columns required of every Batch 5 table (`CONTRACT.md:96-99`):

| Column | Type | Meaning / contract rule |
|--------|------|-------------------------|
| `id` | `INTEGER PRIMARY KEY AUTOINCREMENT` | Row id |
| `created_at` | `TEXT NOT NULL DEFAULT (datetime('now'))` | Creation time |
| `updated_at` | `TEXT` | Last-write time |
| `book_id` | `INTEGER REFERENCES books(id) ON DELETE SET NULL` | Owning book, where applicable |
| *(payload)* | `TEXT` JSON | Complex values stored as documented JSON (`CONTRACT.md:99`) |

**PENDING / not invented:** the exact column list and JSON payload shape of
`b5_handwriting` are **not specified in the contract** and the module is not on
disk at authoring time. This manual deliberately does not fabricate them. The
payload is expected to carry the documented handwriting record of §6.2, but that
mapping is a design decision for the core owner, not a verified fact.

### 6.2 Existing `type: 'handwriting'` record (verified reference shape)

Persisted in the per-book annotation sidecar via `annotations:save` →
`main/annotations.js`; no new sidecar or envelope is introduced
(`docs/flipbook-handwriting.md:110-115`). Full example in
`docs/flipbook-handwriting.md:118-141`.

| Field | Type | Meaning | Source |
|-------|------|---------|--------|
| `id` | string (`hw_…`) | Stable object id | `model.js:229` |
| `type` | `'handwriting'` | Discriminator on shared `text` layer | `model.js:232, 45` |
| `documentId` / `bookId` | number \| null | Owning book | `model.js:230`, `normalizeHandwriting` `:283` |
| `page` | integer ≥ 1 | 1-based PDF page | `model.js:231` |
| `x`, `y` | number 0..1 | Normalized top-left | `model.js:218-223` |
| `width`, `height` | number 0..1 | Normalized box size | `model.js:218-223` |
| `rotation` | number 0..360 (2 dp) | Degrees | `model.js:237`, `engine.js:1973-1976` |
| `color` | hex string | Ink colour | `model.js:238` |
| `opacity` | number 0..1 | Transparency | `model.js:239-241` |
| `strokeWidth` | `0` | Handwriting carries no stroke | `model.js:242` |
| `toolType` | `'handwriting'` | Creation tool marker | `model.js:243` |
| `locked` | boolean | Position lock (text remains editable) | `model.js:244`, `handwriting-layer.js:335-340` |
| `hidden` | boolean | Visibility, non-destructive | `model.js:246`, `engine.js:2113-2118` |
| `zIndex` | number | Stacking within the page | `model.js:247`, `engine.js:1895` |
| `layerId` | text layer | Shared annotation layer | `model.js:248` |
| `createdAt`, `updatedAt` | number (ms) | Timestamps | `model.js:249-250, 1994` |
| `data.text` | string | The typed text (multi-line) | `model.js:225-226, 252` |
| `data.fontSlug` | string | Catalog slug (default `caveat`) | `model.js:253` |
| `data.fontFamily` | string \| null | Optional user/system family override | `model.js:254` |
| `data.fontFile` | string \| null | Resolved TTF path for export | `model.js:255`, `font-picker.js:539` |
| `data.fontSize` | number | Page-relative size (4–240) | `model.js:256`, `engine.js:1956-1958` |
| `data.weight` | number (100–900) | Font weight | `model.js:257`, `engine.js:1959` |
| `data.lineSpacing` | number | Leading (0.6–4) | `model.js:258`, `engine.js:1960-1962` |
| `data.letterSpacing` | number (em) | Tracking (−0.2–0.6) | `model.js:259`, `engine.js:1963-1965` |
| `data.align` | `left`\|`center`\|`right` | Alignment | `model.js:260` |
| `data.mode` | `exact`\|`natural` | Rendering mode | `model.js:261` |
| `data.variation` | number 0..1 | Natural-mode jitter strength | `model.js:262-264` |
| `data.inkTexture` | boolean | Per-glyph opacity jitter | `model.js:265` |
| `data.seed` | non-negative integer | Deterministic jitter seed | `model.js:266-268` |

`createHandwriting()` supplies defaults for everything except `page`
(`model.js:211-271`); `normalizeHandwriting()` never throws and never yields a
record with a missing seed/font/size, so a sidecar written by an older or newer
build still opens (`model.js:273-314`). A duplicate gets a new id and a fresh seed
at a small offset (`model.js:316-332`).

---

## 7. Op reference

### 7.1 Batch 5 contract surface (PENDING implementation)

Defined in `CONTRACT.md §5` (data-sharing table) and prefix rules in `CONTRACT.md §2/§4`:

| Op | Purpose | Status |
|----|---------|--------|
| `batch5:handwriting:list` | List handwriting items for a book/page | Contract-defined; core module pending |
| `batch5:handwriting:upsert` | Create or update a handwriting item | Contract-defined; core module pending |

Rules that will apply when implemented:

- Ops are invoked through `window.batch5.call(op, payload)`; the main registry
  whitelists ops from registered feature modules and rejects unknown ops with
  `Unknown batch5 op` (`CONTRACT.md:146-163`).
- Handlers are registered with `ipcMain.handle` under the `batch5:handwriting:`
  prefix and nothing else; duplicate channel registration throws at runtime
  (`CONTRACT.md:103-107`).
- Location payloads are plain objects
  `{ bookId, page, chapter, section, quote, rect: {x,y,w,h}, note }` with page
  coordinates normalized 0..1 (`CONTRACT.md:184-187`).
- Renderer modules must treat every `call` as rejectable and degrade quietly
  (`CONTRACT.md:163`).

**A removal op (`batch5:handwriting:remove`) is NOT in the contract table** — only
`list` and `upsert` are documented for this feature. Do not assume one; the
contract's CRUD examples in §5 list `remove` only for drawing-studio and
sticky-notes (`CONTRACT.md:175-177`).

### 7.2 Existing pre-Batch-5 bridge (reference, not Batch 5 work)

`renderer/annotate.js` exposes `handwriting()`, `write(page, x, y, overrides)`,
`fonts()`, `updateHandwriting(id, patch, options)` and `exportPdf()` under
`window.flipbook.annotations` (`renderer/annotate.js:438-484`). These are the
shipped API the reference subsystem uses; they are documented here as **existing
behaviour**, not touched by feature 49.

---

## 8. Keyboard & accessibility

### 8.1 Keyboard model (from `renderer/annotate/shortcuts.js`)

- **Tool selection:** `H` selects the handwriting tool (`tool_handwriting`,
  `shortcuts.js:39, 157`). The whole CAP keymap is inert unless the annotation
  surface owns the keyboard (toolbar open / annotation pane focused / no modal
  above it) (`shortcuts.js:6-10, 444-473`).
- **Typing guard:** keys pressed inside `INPUT`, `TEXTAREA`, `SELECT` or a
  contenteditable never trigger an annotation action, except `Escape` — so typing
  handwriting text cannot accidentally switch tools (`shortcuts.js:425-432, 451-456`).
- **Editor keys:** `Escape` blurs the editor; `Cmd/Ctrl+Enter` commits and blurs
  (`handwriting-layer.js:266-275`). Document-level `Escape` also closes the
  context menu or the font picker first
  (`handwriting-layer.js:93-105`; `font-picker.js:218-224`).
- **Nudge:** arrow keys move the selection by 0.2 % of the page, 2 % with Shift,
  one undo entry per gesture; locked objects are skipped
  (`engine.js:2735-2745`).
- **Rebinding:** the CAP shortcut editor lets the user rebind every action and
  flags collisions against accelerators Flipbook already owns
  (`shortcuts.js:479-628`, conflict detection `:365-381`, reserved list `:74-139`).
  Defaults avoid app-owned chords: duplicate is `meta+alt+d` (not `meta+d`), and
  select-all is `meta+alt+a` (not `meta+a`) (`shortcuts.js:168-172`).

### 8.2 Accessibility features (verified in source)

- Each object is `role="group"` with `aria-label="Handwriting text, page N"`; the
  ink is `aria-hidden="true"` and the `<textarea>` is labelled
  `"Handwriting text"` (`handwriting-layer.js:185-193, 347`).
- Resize handles and rotate knob are visible only when the object is selected and
  unlocked (`handwriting-layer.js:342-344`); they are supplementary — geometry is
  also reachable via arrow-key nudge and via the data model.
- Context menu is `role="menu"` with `role="menuitem"` children and moves focus to
  its first item on open; `aria-expanded` on the menu button tracks state
  (`handwriting-layer.js:750-771, 799-813`).
- Font picker is a `role="dialog"` with `aria-label`, tablist/tab roles, a
  listbox of font options, labelled controls, `aria-live="polite"` preview, and
  focus moved to the search field on open (`font-picker.js:108-204, 64-67`).
- `prefers-reduced-motion` is honoured: `reveal()` uses `behavior: 'auto'` when
  reduced motion is requested (`handwriting-layer.js:40-44, 819-831`), and the CSS
  has a `@media (prefers-reduced-motion: reduce)` block (`handwriting.css:836-846`).
- `:focus-visible` styling exists for menu items and font rows
  (`handwriting.css:287-288, 498`); a dark-theme block adjusts handles, rotate
  knob and menu button (`handwriting.css:847-856`).
- **No new global listeners are introduced by feature 49:** the reference layer
  removes its document/window listeners in `destroy()`
  (`handwriting-layer.js:833-849`). Any Batch 5 renderer module must follow
  `CONTRACT.md §3` (scoped DOM, `data-b5="handwriting"`, `b5-` CSS prefix, teardown
  on `destroy()`).

---

## 9. Migration & rollback

- **Additive only.** No pre-existing file may be edited by Batch 5 agents except
  the four coordinator-owned seam files (`CONTRACT.md §0.1, §1.3`). Feature 49
  writes only inside `main/batch5/handwriting/**`, `renderer/batch5/handwriting/**`,
  `test/batch5/handwriting/**` and `docs/batch5/handwriting/**`
  (`CONTRACT.md §1.1`). This manual and its REPORT are the only feature-49 files
  written by the docs role.
- **Schema:** `b5_handwriting` is created with `CREATE TABLE IF NOT EXISTS`; no
  pre-existing table is `ALTER`ed (`CONTRACT.md §2`). In particular the existing
  annotation sidecar and its `type: 'handwriting'` records are untouched.
- **Backward compatibility of records:** `normalizeHandwriting()` accepts raw
  records with missing/older fields and fills defaults, so existing handwriting
  notes open unchanged (`model.js:273-314`).
- **No new runtime dependency:** the fonts already ship in the bundle and the
  loader uses the browser `FontFace` API with local `file://` URLs — no network,
  no `fetch()`, no new npm package (`handwriting-fonts.js:4-11`; `CONTRACT.md §0.5`).
- **Rollback:** removing the feature's registration lines (IPC registration,
  preload bridge entry, renderer bootstrap include) makes the Batch 5 subsystem
  inert. No schema drop is required; `b5_handwriting` may be left in place as an
  unreferenced table. The existing handwriting subsystem in `renderer/annotate/`
  continues to function independently — feature 49 adds a parallel contract
  surface rather than replacing it.
- **Preservation test requirement:** each feature test module must assert that the
  module does not mutate pre-existing exports (`CONTRACT.md §7`). For handwriting
  this specifically means `window.HandwritingFonts` / `window.HandwritingLayer` /
  `window.HandwritingFontPicker` and the `renderer/annotate/*` exports stay as-is.

---

## 10. Acceptance matrix — CONTRACT §9, feature 49

Acceptance text: *"49 handwriting: 5–10 open-licensed fonts (use system font stacks
or the repo's existing `renderer/annotate/handwriting-fonts.js` catalog — do NOT
bundle unlicensed font files); clear/messy, size/color, rotate/drag/resize,
transparent, text boxes/margin notes/callouts/labels; overlay only."*
(`CONTRACT.md:250-253`).

| # | Acceptance clause | Status | Evidence / notes |
|---|-------------------|--------|------------------|
| A1 | 5–10 open-licensed fonts | **MET** (existing catalog) | 15 families, all OFL-1.1 or Apache-2.0, license files verified on disk (§2.3); exceeds 5–10 minimum. Batch 5 bundles none. |
| A2 | Use existing catalog / system stacks, no unlicensed bundling | **MET** | `handwriting-fonts.js` is the named reference; fallback stacks are system-only (§2.3). No new font binary from feature 49. |
| A3 | Clear / messy styles | **MET** | 8 category filters including `messy`, `notebook`, `technical` (§2.2); `handwriting-fonts.js:512-521`, `font-picker.js:318-331`. |
| A4 | Size / colour | **MET** | Size 4–240 page-relative; 8 swatches + custom colour (§4.1). |
| A5 | Rotate / drag / resize | **MET** | Eight handles, rotate knob (15° Shift snap), drag, arrow nudge (§4.3). |
| A6 | Transparent | **MET** | `opacity` 0–1 (engine), 0.1–1 in picker (§4.1). |
| A7 | Text boxes / margin notes / callouts / labels | **PARTIAL** | Roles achievable by styling a box (§3); **dedicated one-click presets PENDING** — none on disk. |
| A8 | Overlay only | **MET** | Normalized page coords, projection overlay, pointer events swallowed, source PDF never mutated (§5). |
| A9 | Batch 5 `b5_handwriting` table + `batch5:handwriting:list/upsert` ops | **PENDING** | Contract-defined (`CONTRACT.md:96, 181-182`); core module not present at authoring time (§6.1, §7.1). |

**MATRIX SUMMARY:** 7 clauses met by the existing reference subsystem, 1 partial
(presets pending), 1 pending (Batch 5 core table/ops). No clause is claimed met by
code that does not exist.

---

## 11. Limits, stated plainly

- This manual documents an **existing, shipped** handwriting system plus a
  **pending** Batch 5 contract surface. It does not claim that feature 49's core,
  UI or test modules were implemented by this docs task.
- Dedicated margin-note / callout / diagram-label presets are not present in the
  reference source; §3 gives the settings to produce those roles manually.
- The `b5_handwriting` payload schema is intentionally left undocumented rather
  than invented (§6.1). Check the core owner's module when it lands.
- Natural mode is deterministic per-glyph jitter of one static face, not true
  handwriting synthesis; two families are variable and are used at their default
  instance; weight applies only where a real face ships (Kalam 400/700)
  (`docs/flipbook-handwriting.md:250-258`).
- Font-family and weight availability depends on the shipped catalog; an unknown
  slug falls back through the settings normaliser rather than crashing
  (`handwriting-fonts.js:742-744`, `handwriting-layer.js:355-357`).
- License statements above are limited to what the generated catalog, the checked
  license files and the existing feature note substantiate. No license is inferred.

---

## 12. Source index (all read-only references)

| Topic | File |
|-------|------|
| Font catalog, loader, settings, license ids | `renderer/annotate/handwriting-fonts.js` (generated, do not edit) |
| Record model, defaults, variation math, wrapping | `renderer/annotate/model.js` |
| DOM projection, editor, drag/resize/rotate, menu | `renderer/annotate/handwriting-layer.js` |
| Picker panel and live style apply | `renderer/annotate/font-picker.js` |
| CRUD, clamps, undo, export bridge | `renderer/annotate/engine.js` |
| Keyboard model and shortcut editor | `renderer/annotate/shortcuts.js` |
| Existing feature note (inventory, licenses, tests, limits) | `docs/flipbook-handwriting.md` |
| Styles, focus, dark mode, reduced motion | `renderer/annotate/handwriting.css` |
| Contract (binding) | `docs/batch5/CONTRACT.md` |
