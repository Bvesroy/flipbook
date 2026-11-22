# CAP data model

One record per annotation, one array per book, two files on disk. Everything in
this document is read from the code; the JSON examples were produced by calling
the model and the storage module directly, so they are the bytes the program
writes, not an illustration of them.

## 1. Where the model is defined

| Concern | File | Line |
|---|---|---|
| Schema version constant | `renderer/annotate/model.js` | 18 |
| Record factory | `renderer/annotate/model.js` | 823 |
| Load-time normalizer | `renderer/annotate/model.js` | 867 |
| Sticky-note factory | `renderer/annotate/model.js` | 1007 |
| Handwriting factory | `renderer/annotate/model.js` | 215 |
| Sidecar read/write | `main/annotations.js` | 193, 211 |

`SCHEMA_VERSION` is `2` (`model.js:18`). There is no field-level schema file and
no validator; `normalizeAnnotation` is the entire contract, and it accepts a
record with most fields missing.

## 2. Record fields (schema v2)

Every record carries all 29 fields below. `createAnnotation` fills them
(`model.js:823-863`); a missing value on load is replaced with the default
listed here.

| Field | Type | Unit / domain | Default |
|---|---|---|---|
| `id` | string | `<prefix>_<base36 time>_<6 random chars>`; prefixes `an_`, `sn_`, `hw_` | generated (`model.js:480-482`) |
| `schemaVersion` | number | version tag | `2` |
| `documentId` | string \| null | book id, copied from the engine's `bookId` | `null` |
| `page` | integer | 1-based PDF page number | `1` |
| `type` | enum string | `freehand`, `shape`, `arrow`, `connector`, `text`, `sticky`, `highlight`, `underline`, `handwriting` | `freehand` |
| `x` | number | normalized page width, `0..1`, origin top-left | `0` |
| `y` | number | normalized page height, `0..1`, origin top-left | `0` |
| `width` | number | normalized page width, `0..1` | `0` |
| `height` | number | normalized page height, `0..1` | `0` |
| `rotation` | number | degrees clockwise about the box center, 2 decimal places | `0` |
| `color` | string | `#rrggbb` or `rgba(...)`; stroke color, text color, note paper | `#007aff` |
| `fillColor` | string | `#rrggbb`, `rgba(...)`, or `transparent` | `transparent` |
| `opacity` | number | `0..1` | `1` |
| `strokeWidth` | number | CSS px at an 800 px-wide reference page; the painter multiplies by `W / 800` | `2.5` |
| `strokeCap` | string | `round`, `butt`, `square` | `round` |
| `strokeJoin` | string | `round`, `bevel`, `miter` | `round` |
| `dashArray` | number[] | dash/gap lengths; scaled by `W / 800` for freehand, raw device px for shapes and arrows | `[]` |
| `toolType` | string | the tool that produced the record; usually equals `type` | `type` |
| `locked` | boolean | refuses selection and mutation | `false` |
| `collapsed` | boolean | sticky notes only: body hidden | `false` |
| `hidden` | boolean | per-object visibility | `false` |
| `zIndex` | integer | paint rank within the page, inside the layer band | `0` |
| `layerId` | enum string | `ink`, `shape`, `connector`, `note`, `text`, `ai` | `layerForType(type)` |
| `groupId` | string \| null | grouping token; groups are members sharing a value | `null` |
| `visible` | boolean | master per-object flag, redundant with `hidden` | `true` |
| `createdAt` | number | epoch milliseconds | `Date.now()` |
| `updatedAt` | number | epoch milliseconds | `Date.now()` |
| `data` | object | per-type payload, see §3 | `{}` |

Notes that the table cannot carry:

- `x`/`y`/`width`/`height` are the record's own bounding box, and for a shape the
  box **is** the geometry. For `freehand`, `arrow`, `connector` and `line`
  shapes the box is derived from the point list and must be recomputed when the
  points move (`computeBoundsFromPoints`, `model.js:534-560`).
- `rotation` is stored on every type but painted only by the shape renderer
  (`renderer.js:231-341`) and the handwriting renderer (`renderer.js:438-511`).
  Hit-testing applies it only to shapes (`model.js:1223-1232`).
- `strokeWidth` and `dashArray` are scaled to the live surface for freehand
  (`renderer.js:60`, `renderer.js:88`) but used raw for arrows
  (`renderer.js:147`) and shapes (`renderer.js:251`). A dashed shape therefore
  has thicker dashes on a large canvas than a dashed stroke of the same stored
  value.
- `visible` and `hidden` differ in origin, not in effect: `hidden` is the Phase 2
  note flag, `visible` the Phase 3 object flag. Both are honored by
  `sortForRender` (`model.js:662-667`).

## 3. `data` per type

| `type` | Keys | Types | Meaning |
|---|---|---|---|
| `freehand` | `points` | `[x, y, pressure, time][]` | Sampled path; `x`/`y` normalized, `pressure` `0..1` (`0.5` when unknown), `time` epoch ms |
| | `toolType` | string | Duplicate of the top-level `toolType` for renderer convenience |
| | `pressureUsed` | boolean | True when any sample deviated from `0.5` |
| `shape` | `shapeKind` | enum | `rectangle`, `square`, `circle`, `ellipse`, `rounded_rect`, `polygon`, `line` |
| | `polygonSides` | integer | Regular-polygon side count; read by the painter (`renderer.js:312`), never written by the engine, so it is absent and the painter falls back to 3 |
| | `polygonPoints` | `{x,y}[]` | Only for an imported free-form polygon; the engine never writes it |
| | `lineStart` / `lineEnd` | `{x,y}` | Only for `shapeKind: 'line'` |
| `arrow` | `arrowKind` | enum | `straight`, `curved`, `double`, `elbow`, `dashed` |
| | `arrowStart` / `arrowEnd` | `{x,y}` | Normalized endpoints; also bound the record's box |
| | `controlPoint` | `{x,y}` | Quadratic control point, `curved` only; draggable (`engine.js:1439`) |
| | `doubleHeaded` | boolean | True when `arrowKind` is `double` (`engine.js:1206`) |
| | `headSize` | number | Arrowhead length in px at an 800 px page width; `4..32`, default `12` |
| `connector` | `arrowStart` / `arrowEnd` | `{x,y}` | Stored endpoints, used when an end is not attached |
| | `fromShapeId` / `toShapeId` | string \| null | Attached shape ids; when set, the anchor wins over the stored point (`model.js:1173-1205`) |
| | `fromAnchor` / `toAnchor` | enum | `top`, `bottom`, `left`, `right`, `center` (`model.js:1136-1150`) |
| | `headSize` | number | As above; connector default uses `strokeWidth * 3.5` when absent |
| `text` | `text` | string | Plain text, `\n` separated |
| | `fontSize` | number | px at an 800 px page width; default `16` (`engine.js:2084`) |
| | `fontWeight` | string \| number | Optional; painter falls back to `normal` (`renderer.js:529`) |
| `sticky` | `text` | string | Note body |
| | `fontSize` | number | `12.5` |
| | `paletteId` | enum | `cream`, `beige`, `lavender`, `blue`, `sage`, `rose`, `peach`, `grey`; the paper color is also in the top-level `color` |
| `highlight` | `rects` | `{x,y,w,h}[]` | One normalized rect per text line. Legacy format; the painter draws each at 35 % alpha (`renderer.js:541-551`) |
| `underline` | `rects` | `{x,y,w,h}[]` | Legacy; the painter strokes the bottom edge of each rect (`renderer.js:553-568`) |
| `handwriting` | `text` | string | Body text, wrapped to the box |
| | `fontSlug` | string | Catalogue slug, e.g. `caveat`; resolves to the `FB Hand <slug>` family |
| | `fontFamily` | string \| null | Human family name, second fallback in the CSS stack |
| | `fontFile` | string \| null | Reference to the font resource |
| | `fontSize` | number | Page-relative units against a 1000 px reference page (`model.js:107`) |
| | `weight` | number | `400` |
| | `lineSpacing` | number | Multiple of the font size, `1.32` |
| | `letterSpacing` | number | Page-relative units, `0` |
| | `align` | enum | `left`, `center`, `right` |
| | `mode` | enum | `exact` (plain typesetting) or `natural` (seeded jitter) |
| | `variation` | number | `0..1` jitter intensity, `1` |
| | `inkTexture` | boolean | Deterministic per-glyph alpha variation |
| | `seed` | integer | Deterministic layout seed, generated per object (`model.js:185-187`) |

`highlight` and `underline` are the only types with no live producer. Text
highlights are a separate sidecar (`<id>.highlights.json`, written through the
`highlights:*` channels by `renderer/highlight/index.js:155-175`); the `highlight`
tool in the reader arms the `highlighter` drawing tool instead
(`annotate.js:359`). The two types exist so a pre-CAP sidecar still renders.

### Real examples

`freehand` — as `_onPointerUp` builds it (`engine.js:1356-1384`):

```json
{
  "id": "an_m8x2k1_4a9f2c",
  "schemaVersion": 2,
  "documentId": "bk_7f3a9c",
  "page": 12,
  "type": "freehand",
  "x": 0.212,
  "y": 0.318,
  "width": 0.089,
  "height": 0.023,
  "rotation": 0,
  "color": "#1c1c1e",
  "fillColor": "transparent",
  "opacity": 1,
  "strokeWidth": 2.5,
  "strokeCap": "round",
  "strokeJoin": "round",
  "dashArray": [],
  "toolType": "pen",
  "locked": false,
  "collapsed": false,
  "hidden": false,
  "zIndex": 4,
  "layerId": "ink",
  "groupId": null,
  "visible": true,
  "createdAt": 1763500000000,
  "updatedAt": 1763500000000,
  "data": {
    "points": [
      [0.212, 0.318, 0.5, 1763500000000],
      [0.238, 0.322, 0.62, 1763500000000],
      [0.266, 0.330, 0.48, 1763500000000],
      [0.301, 0.341, 0.55, 1763500000000]
    ],
    "toolType": "pen",
    "pressureUsed": true
  }
}
```

`shape` — a rounded rectangle with a 20 % tint fill:

```json
{
  "id": "an_m8x2k1_5b1e7d",
  "schemaVersion": 2,
  "documentId": "bk_7f3a9c",
  "page": 12,
  "type": "shape",
  "x": 0.42,
  "y": 0.26,
  "width": 0.18,
  "height": 0.12,
  "rotation": 0,
  "color": "#007aff",
  "fillColor": "rgba(0,122,255,0.2)",
  "opacity": 1,
  "strokeWidth": 2,
  "strokeCap": "round",
  "strokeJoin": "round",
  "dashArray": [],
  "toolType": "shape",
  "locked": false,
  "collapsed": false,
  "hidden": false,
  "zIndex": 0,
  "layerId": "shape",
  "groupId": null,
  "visible": true,
  "createdAt": 1763500000000,
  "updatedAt": 1763500000000,
  "data": { "shapeKind": "rounded_rect" }
}
```

`arrow` — curved with an explicit control point:

```json
{
  "id": "an_m8x2k1_6c3a9e",
  "schemaVersion": 2,
  "documentId": "bk_7f3a9c",
  "page": 12,
  "type": "arrow",
  "x": 0.24,
  "y": 0.52,
  "width": 0.2,
  "height": 0.1,
  "rotation": 0,
  "color": "#ff3b30",
  "fillColor": "transparent",
  "opacity": 1,
  "strokeWidth": 2.5,
  "strokeCap": "round",
  "strokeJoin": "round",
  "dashArray": [],
  "toolType": "arrow",
  "locked": false,
  "collapsed": false,
  "hidden": false,
  "zIndex": 0,
  "layerId": "connector",
  "groupId": null,
  "visible": true,
  "createdAt": 1763500000000,
  "updatedAt": 1763500000000,
  "data": {
    "arrowKind": "curved",
    "arrowStart": { "x": 0.24, "y": 0.62 },
    "arrowEnd": { "x": 0.44, "y": 0.52 },
    "controlPoint": { "x": 0.31, "y": 0.48 },
    "doubleHeaded": false,
    "headSize": 12
  }
}
```

`connector` — attached right anchor to top anchor:

```json
{
  "id": "an_m8x2k1_7d4b1f",
  "schemaVersion": 2,
  "documentId": "bk_7f3a9c",
  "page": 12,
  "type": "connector",
  "x": 0.6,
  "y": 0.26,
  "width": 0,
  "height": 0.26,
  "rotation": 0,
  "color": "#007aff",
  "fillColor": "transparent",
  "opacity": 1,
  "strokeWidth": 2,
  "strokeCap": "round",
  "strokeJoin": "round",
  "dashArray": [],
  "toolType": "connector",
  "locked": false,
  "collapsed": false,
  "hidden": false,
  "zIndex": 0,
  "layerId": "connector",
  "groupId": null,
  "visible": true,
  "createdAt": 1763500000000,
  "updatedAt": 1763500000000,
  "data": {
    "arrowStart": { "x": 0.6, "y": 0.32 },
    "arrowEnd": { "x": 0.6, "y": 0.52 },
    "fromShapeId": "an_m8x2k1_5b1e7d",
    "fromAnchor": "right",
    "toShapeId": "an_m8x2k1_9f6d3b",
    "toAnchor": "top",
    "headSize": 12
  }
}
```

`text`:

```json
{
  "id": "an_m8x2k1_8e5c2a",
  "schemaVersion": 2,
  "documentId": "bk_7f3a9c",
  "page": 12,
  "type": "text",
  "x": 0.12,
  "y": 0.72,
  "width": 0.26,
  "height": 0.05,
  "rotation": 0,
  "color": "#1c1c1e",
  "fillColor": "transparent",
  "opacity": 1,
  "strokeWidth": 2.5,
  "strokeCap": "round",
  "strokeJoin": "round",
  "dashArray": [],
  "toolType": "text",
  "locked": false,
  "collapsed": false,
  "hidden": false,
  "zIndex": 0,
  "layerId": "text",
  "groupId": null,
  "visible": true,
  "createdAt": 1763500000000,
  "updatedAt": 1763500000000,
  "data": { "text": "Check the 1974 revision." }
}
```

`sticky` — the default card size, cream paper:

```json
{
  "id": "sn_m8x2k1_9f6d3b",
  "schemaVersion": 2,
  "documentId": "bk_7f3a9c",
  "page": 12,
  "type": "sticky",
  "x": 0.62,
  "y": 0.6,
  "width": 0.26,
  "height": 0.2,
  "rotation": 0,
  "color": "#faf3e3",
  "fillColor": "transparent",
  "opacity": 1,
  "strokeWidth": 0,
  "strokeCap": "round",
  "strokeJoin": "round",
  "dashArray": [],
  "toolType": "sticky",
  "locked": false,
  "collapsed": false,
  "hidden": false,
  "zIndex": 0,
  "layerId": "note",
  "groupId": null,
  "visible": true,
  "createdAt": 1763500000000,
  "updatedAt": 1763500000000,
  "data": {
    "text": "Compare with chapter 4.",
    "fontSize": 12.5,
    "paletteId": "cream"
  }
}
```

`highlight` — a legacy text-range record after normalization. Note `x`, `y`,
`width` and `height` were computed from `rects` because the input had none:

```json
{
  "id": "an_legacy_h1",
  "schemaVersion": 2,
  "documentId": "bk_7f3a9c",
  "page": 12,
  "type": "highlight",
  "x": 0.12,
  "y": 0.4,
  "width": 0.18,
  "height": 0.05,
  "rotation": 0,
  "color": "#ffd60a",
  "fillColor": "transparent",
  "opacity": 1,
  "strokeWidth": 2.5,
  "strokeCap": "round",
  "strokeJoin": "round",
  "dashArray": [],
  "toolType": "highlight",
  "locked": false,
  "collapsed": false,
  "hidden": false,
  "zIndex": 0,
  "layerId": "ink",
  "groupId": null,
  "visible": true,
  "createdAt": 1763500000000,
  "updatedAt": 1763500000000,
  "data": {
    "rects": [
      { "x": 0.12, "y": 0.4, "w": 0.18, "h": 0.022 },
      { "x": 0.12, "y": 0.428, "w": 0.11, "h": 0.022 }
    ]
  }
}
```

`underline` — same shape, one rect, and the painter strokes its bottom edge:

```json
{
  "id": "an_legacy_u1",
  "schemaVersion": 2,
  "documentId": "bk_7f3a9c",
  "page": 12,
  "type": "underline",
  "x": 0.12,
  "y": 0.5,
  "width": 0.24,
  "height": 0.018,
  "rotation": 0,
  "color": "#ff9500",
  "fillColor": "transparent",
  "opacity": 1,
  "strokeWidth": 2.5,
  "strokeCap": "round",
  "strokeJoin": "round",
  "dashArray": [],
  "toolType": "underline",
  "locked": false,
  "collapsed": false,
  "hidden": false,
  "zIndex": 0,
  "layerId": "ink",
  "groupId": null,
  "visible": true,
  "createdAt": 1763500000000,
  "updatedAt": 1763500000000,
  "data": {
    "rects": [
      { "x": 0.12, "y": 0.5, "w": 0.24, "h": 0.018 }
    ]
  }
}
```

## 4. Legacy normalization

`normalizeAnnotation(raw, bookId)` (`model.js:867-969`) never throws and never
returns `null` for a truthy input. The rules, in the order it applies them:

| Input shape | Transformation | Line |
|---|---|---|
| Bare array from disk | Accepted by the store, returned as the annotation list | `main/annotations.js:193-205` |
| Envelope `{ schemaVersion, documentId, annotations, layers }` | `annotations` is used; `layers` is split off to the layer file | `main/annotations.js:211-231` |
| `type` missing | Treated as `freehand` | `model.js:869` |
| `highlight` / `underline` with `data.rects` and no box | `x`/`y` = min corner; `width`/`height` = extent with a `0.01` floor | `model.js:882-895` |
| `freehand` with `data.points` and no box | Same, with a `0.002` floor so a dot stays selectable | `model.js:899-911` |
| Any type with no box | `0`, except `sticky`, which gets `0.26 × 0.2` | `model.js:914-917` |
| Any type with no `color` | `#ffd60a` — a legacy freehand therefore loads highlighter-yellow | `model.js:950` |
| `sticky` from Phase 1 (a 0.05 × 0.04 pin) | Box clamped to `0.1..0.9` per axis and to the readable minimum; text `''`, `fontSize 12.5`, `paletteId` derived from the color | `model.js:919-936` |
| `sticky` `collapsed` / `hidden` stored inside `data` | Lifted to the top-level flags and deleted from `data` | `model.js:933-934` |
| `handwriting` | Routed to `normalizeHandwriting`, which regenerates any missing seed, font and size | `model.js:874`, `model.js:278-314` |
| `documentId` missing | Filled from the `bookId` argument | `model.js:942` |
| `page` missing or `0` | `1` | `model.js:943` |

Two things normalization does **not** do: it does not invent ids (it calls
`genId` when `raw.id` is absent, so a record without an id gets a new one on
every load), and it does not preserve an unknown top-level field — only the
fields in §2 plus `data` survive a load/save cycle.

## 5. Layers

Six layers, bottom to top by default (`model.js:34`):

| Layer id | Default order | Holds | Default for types |
|---|---|---|---|
| `ink` | 0 | Freehand strokes, legacy highlights and underlines | `freehand`, `highlight`, `underline` |
| `shape` | 1 | Geometric shapes | `shape` |
| `connector` | 2 | Arrows and intelligent connectors | `arrow`, `connector` |
| `note` | 3 | Sticky notes | `sticky` |
| `text` | 4 | Text boxes and handwriting | `text`, `handwriting` |
| `ai` | 5 | Reserved; nothing writes an object to it today | — |

The mapping is `TYPE_TO_LAYER` (`model.js:36-46`) applied by `layerForType`
(`model.js:48-50`), and it is the fallback whenever a record arrives without a
`layerId`. A record keeps whatever `layerId` it was last assigned, so moving an
object to another layer is a field change, not a type change.

The PDF page is not a layer. `LAYER_ORDER` lists annotation layers only.

Layer *state* — `{ visible, locked, order }` per layer — is engine state, not
record state (`engine.js:47-54`), and it lives in its own file (§6.2).

## 6. On disk

Both files live in the books directory and are named from the sanitized book id
(`main/annotations.js:183-191`).

### 6.1 `<id>.annotations.json`

A bare JSON array of the records in §2, written with two-space indentation by
`writeJsonAtomic` (`main/annotations.js:77-114`, called from
`saveAnnotations` at `main/annotations.js:211-216`). The array — not an
envelope — is what lands on disk even when the renderer sent an envelope,
because `splitSavePayload` extracts the list first
(`main/annotations.js:227-236`). A two-record file starts exactly like this:

```json
[
  {
    "id": "an_m8x2k1_4a9f2c",
    "schemaVersion": 2,
    "documentId": "bk_7f3a9c",
    "page": 12,
    "type": "freehand",
    "x": 0.212,
    "y": 0.318,
    "width": 0.089,
    "height": 0.023,
    "rotation": 0,
    "color": "#1c1c1e",
    "fillColor": "transparent",
    "opacity": 1,
    "strokeWidth": 2.5,
    "strokeCap": "round",
    "strokeJoin": "round",
    "dashArray": [],
    "toolType": "pen",
    "locked": false,
    "collapsed": false,
    "hidden": false,
    "zIndex": 4,
    "layerId": "ink",
    "groupId": null,
    "visible": true,
    "createdAt": 1763500000000,
    "updatedAt": 1763500000000,
    "data": {
      "points": [
        [
          0.212,
          0.318,
          0.5,
          1763500000000
        ],
        [
          0.301,
          0.341,
          0.55,
          1763500000000
        ]
      ],
      "toolType": "pen",
      "pressureUsed": true
    }
  },
  {
    "id": "an_m8x2k1_5b1e7d",
    "schemaVersion": 2,
    "documentId": "bk_7f3a9c",
    "page": 12,
    "type": "shape",
    "x": 0.42,
    "y": 0.26,
    "width": 0.18,
    "height": 0.12,
    "rotation": 0,
    "color": "#007aff",
    "fillColor": "rgba(0,122,255,0.2)",
    "opacity": 1,
    "strokeWidth": 2,
    "strokeCap": "round",
    "strokeJoin": "round",
    "dashArray": [],
    "toolType": "shape",
    "locked": false,
    "collapsed": false,
    "hidden": false,
    "zIndex": 0,
    "layerId": "shape",
    "groupId": null,
    "visible": true,
    "createdAt": 1763500000000,
    "updatedAt": 1763500000000,
    "data": {
      "shapeKind": "rounded_rect"
    }
  }
]
```

Every numeric array element is printed on its own line, so a 200-point stroke
costs ~800 lines. That is the current on-disk cost of pretty-printing; the file
size is unaffected.

The previous contents are kept as `<id>.annotations.json.bak`
(`main/annotations.js:78-105`), and a corrupt primary is skipped in favor of the
backup (`main/annotations.js:120-145`). Files above 32 MiB are refused without
being read (`main/annotations.js:39`).

### 6.2 `<id>.layers.json`

Written by `persistLayerState` (`main/annotations.js:238-251`) through
`saveLayerState`, and normalized by `normaliseLayerState`
(`main/annotations.js:255-265`). The complete file for a book whose `text` layer
is hidden and locked:

```json
{
  "version": 1,
  "order": [
    "ink",
    "shape",
    "connector",
    "note",
    "text",
    "ai"
  ],
  "layers": {
    "ink": { "visible": true, "locked": false },
    "shape": { "visible": true, "locked": false },
    "connector": { "visible": true, "locked": false },
    "note": { "visible": true, "locked": false },
    "text": { "visible": false, "locked": true },
    "ai": { "visible": true, "locked": false }
  }
}
```

(The real file is pretty-printed at two spaces; the layer objects are shown
inline here for readability.)

Facts about this file that matter:

- `order` is written as the fixed constant `LAYER_IDS_FOR_SAVE.slice()`
  (`main/annotations.js:240`), not the live order. Re-ordering layers in the
  panel never reaches disk.
- Each `layers` entry carries only `visible` and `locked`. There is no per-layer
  `order` key, so `applyLayers`'s `'order' in state` branch
  (`annotate.js:201`) never fires.
- Nothing in the renderer reads this file back. The only caller of
  `annotations:loadLayers` in the tree is `tools/cap-check.js:253`.
- `version` is `1`, independent of the annotation `schemaVersion`.

## 7. Versioning

### How a v1 file loads under v2

There is no version dispatch. `normalizeAnnotation` ignores the incoming
`schemaVersion` and `createAnnotation` stamps `2` on the way out
(`model.js:833`), so:

1. The store accepts a bare array (the v1 shape) or an envelope
   (`main/annotations.js:193-205`).
2. Each record goes through `normalizeAnnotation`, which fills every missing
   field from the defaults in §2 and applies the legacy rules in §4.
3. The next save writes v2 records, because that is what the in-memory array
   now holds.

That migration is one-way and lossless for the fields in §2. It is lossy for
anything else: unknown top-level keys, and a v1 sticky note's original pin
geometry (lifted to the card size on the first load and never restored).

### What a v3 would have to do

- Bump `SCHEMA_VERSION` at `model.js:18` and nowhere else; every writer reads
  that constant (`model.js:833`, `annotate.js:130`, `annotate.js:518`).
- Keep `normalizeAnnotation` able to read a v2 record unchanged. There is no
  migration table to add to, so the function itself is the migration.
- Add no required field. A record that omits every new field must still load and
  paint, because v2 files on users' disks will not have them.
- Keep `data` additive and per type. A new key must be ignorable by a v2 build
  without changing how the object paints.
- Keep the sidecar a bare array, or keep the loader's array-or-envelope
  tolerance (`main/annotations.js:193-205`) — external tools and the PDF
  exporter both read the array.
- Handle the downgrade hazard explicitly. Today a file written by a newer build
  loses its extra fields silently and is rewritten as v2 on the first save, with
  no warning and no backup of the newer content beyond the single `.bak` slot.
  A v3 needs a version check before the first write, not after.
- Leave the layers `version: 1` alone unless the layer file's shape changes; it
  versions separately (`main/annotations.js:247`).
