# Batch 5 — final page-turn verification

- Date: 2026-11-26
- Repo: `/Users/bves/Developer/Projects/flipbook`
- Scope: read-only checks only. This report is the single file written; no source, CSS, JS, or test file was modified.

Three gates were required: (1) run the page-turn contract test, (2) verify the checksum of the sacred `document-pane.js`, (3) confirm Batch 5 CSS/JS does not restyle `.reader__book`, `.stf__*`, `.page`, or `textLayer` selectors. All three pass.

---

## 1. Contract test — `node --test test/pageturn-contract.test.js`

Command (run from repo root):

```
node --test test/pageturn-contract.test.js 2>&1
```

Verbatim output:

```
✔ flip speed constants match contract (0.411166ms)
✔ view modes are exactly the five canonical values (0.594917ms)
✔ scroll and grid modes do not use the flip engine (0.062875ms)
✔ usePortrait is true only in single-page mode (0.052583ms)
✔ showCover is false — spread opens from leaf 0, not a lone hard cover (0.041333ms)
✔ goToPage shim tries flip() then turnToPage() then noops gracefully (0.097917ms)
✔ anchorPage returns the page the reader asked for across a spread (0.066917ms)
✔ pendingAnchor is consumed once by the flip event (0.037125ms)
✔ first and last pages get data-density=hard, middle pages do not (0.072416ms)
✔ each page element has the correct class names and data attributes (0.085584ms)
✔ textLayer events stop propagation to protect flip gesture from text drags (0.082208ms)
✔ page dimensions are floored at safe minimums (0.040958ms)
✔ maxShadowOpacity is 0.7 (0.034958ms)
✔ swipeDistance threshold is 20px (0.031209ms)
✔ renderPageAtIndex skips already-rendered or in-progress pages (0.044958ms)
✔ reattach restores the pane element to its host after flip.destroy() (0.052ms)
ℹ tests 16
ℹ suites 0
ℹ pass 16
ℹ fail 0
ℹ cancelled 0
ℹ skipped 0
ℹ todo 0
ℹ duration_ms 96.641042
```

Result: **16 tests / 16 pass / 0 fail / 0 skipped**. Exit status 0.

---

## 2. Sacred-file checksum — `renderer/tabs/document-pane.js`

Command and expected hash (expected value taken from `reports/batch5/gate.js:32`, `BASELINE_SHA256`):

```
shasum -a 256 renderer/tabs/document-pane.js
```

Verbatim output:

```
f24fb054f0f6c6dcbb691cbc8aea386004dcf6361064857f152e29541daf7c38  renderer/tabs/document-pane.js
```

Expected: `f24fb054f0f6c6dcbb691cbc8aea386004dcf6361064857f152e29541daf7c38`
Actual:   `f24fb054f0f6c6dcbb691cbc8aea386004dcf6361064857f152e29541daf7c38`

**Match: YES.** No byte drift in the 3D page-curl engine file.

---

## 3. Batch 5 CSS/JS selector non-restyle confirmation

Files scanned: every `.css` and `.js` file under `main/batch5/`, `renderer/batch5/`, `test/batch5/`, and `reports/batch5/`. The renderer tree contains 10 feature CSS files plus `contract.css` (`selection-toolbar`, `bookmarks`, `reading-trails`, `split-view`, `handwriting`, `cross-links`, `sticky-notes`, `workspace-tabs`, `ai-assistant`, `drawing-studio`); these are the only files that could plausibly restyle reader selectors.

### 3a. No forbidden selector appears in any Batch 5 CSS rule

Command:

```
grep -rEni --include='*.css' 'reader__book|stf__|\.page|text.?layer' main/batch5 renderer/batch5 test/batch5 reports/batch5
```

Verbatim output: *(none — exit status 1, i.e. zero matches)*

```
CSS_EXIT=1
```

No `.reader__book`, `.stf__*`, `.page`, or `textLayer` CSS rule exists in any Batch 5 stylesheet.

### 3b. No literal `reader__book`, `stf__`, or `textLayer` string anywhere in Batch 5 CSS/JS

Command:

```
grep -rEni --include='*.css' --include='*.js' 'reader__book|stf__|text.?layer' main/batch5 renderer/batch5 test/batch5 reports/batch5
```

Verbatim output:

```
renderer/batch5/drawing-studio/index.js:6:   page container. Nothing inside the PDF (canvas/img/text layer) is touched.
test/batch5/selection-toolbar/fixtures.js:241:  'text-layer': 'PDF text layer',
SEL_EXIT=0
```

Both hits are plain English, not selectors or style operations: one is a file-header comment stating the drawing layer does **not** touch the PDF text layer; the other is a fixture label string. Neither references `reader__book`, `stf__*`, or the camelCase `textLayer`, and neither applies any style.

### 3c. `.page` appears only as a read-only DOM lookup, never as a style rule

The broad scan (`grep -rEn --include='*.css' --include='*.js' 'reader__book|stf__|textLayer|\.page' ...`) produced a large result set. Every match is one of:

- a JS **object property read** (`record.page`, `x.page`, `src.page`, `tab.page`, `p.page`, …) — data normalization, not a selector;
- the single DOM **query list** at `renderer/batch5/drawing-studio/index.js:45-48`, reproduced verbatim from the file:

```
45:  const PAGE_SELECTORS = [
46:    '[data-b5-page-host]', '.an-page', '.pdf-page', '.document-page',
47:    '[data-page-number]', '[data-page]', '.page', '.flipbook-page'
48:  ];
```

Usage of that list, verbatim from `grep -n -B3 -A12 'PAGE_SELECTORS'`:

```
1007-    if (!D || !S.ctx) return [];
1008-    const scope = S.ctx.host && S.ctx.host.querySelectorAll ? S.ctx.host : D;
1009-    const found = [];
1010:    for (const selector of PAGE_SELECTORS) {
1011-      let nodes = [];
1012-      try { nodes = Array.from(scope.querySelectorAll(selector)); } catch (_) { continue; }
1013-      for (const node of nodes) {
1014-        if (!node || found.indexOf(node) >= 0) continue;
1015-        if (S.root && (node === S.root || S.root.contains(node))) continue;
1016-        if (typeof node.getAttribute === 'function' && node.getAttribute('data-b5')) continue;
1017-        found.push(node);
1018-      }
1019-    }
1020-    return found;
1021-  }
1022-  function attachPages(pages) {
```

This is `querySelectorAll` used to **locate** page containers so Batch 5 can attach its own SVG annotation overlay and read their geometry (`attachPages`). It writes no style to those nodes: the only `style`/`classList` mutations in the file target Batch 5's own overlay and controls, verbatim from `grep -nE 'PAGE_SELECTORS|\.style|cssText|setProperty|classList\.(add|remove|toggle)'`:

```
45:  const PAGE_SELECTORS = [
524:      node.classList.add('b5-ds-tone-' + (a.data && a.data.tone || 'butter'));
525:      node.style.minHeight = Math.max(34, a.height * 600) + 'px';
527:    if (a.data && a.data.fontSize) node.style.fontSize = a.data.fontSize + 'px';
1010:    for (const selector of PAGE_SELECTORS) {
1199:      b.classList.toggle('is-active', on);
1263:      case 'hide': if (S.root) S.root.classList.toggle('is-collapsed'); break;
1319:      S.root.classList.toggle('is-armed', next);
1321:      S.bindings.forEach((b) => b.svg.classList.toggle('is-armed', next));
```

Lines 524–527 style Batch 5's own annotation nodes (`b5-ds-tone-*`, `minHeight`, `fontSize`); lines 1199–1321 toggle Batch 5's own UI state classes (`is-active`, `is-collapsed`, `is-armed`). None of them touch `.reader__book`, `.stf__*`, `.page`, or `textLayer`.

**Conclusion: Batch 5 CSS/JS does not restyle `.reader__book`, `.stf__*`, `.page`, or `textLayer` selectors.** The page-turn surface and engine remain under the exclusive ownership of `renderer/tabs/document-pane.js` and `renderer/app.css`.

---

## Verdict

| Gate | Result |
|---|---|
| `node --test test/pageturn-contract.test.js` | PASS — 16/16, 0 fail |
| `document-pane.js` SHA-256 vs baseline | PASS — exact match `f24fb054…c38` |
| Batch 5 CSS/JS non-restyle of reader selectors | PASS — no rule, no literal, no style write |

No BLOCKER, MAJOR, MINOR, or NIT finding. Nothing was written outside this report.
