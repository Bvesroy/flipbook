# Feature 41 — accessibility notes

**Status: requirements and design constraints; implementation pending.** There is
no `renderer/batch5/workspace-tabs/` UI on disk yet, so nothing here can be
claimed as verified. The house standard is `docs/ldr/a11y.md`: separate what is
compliant by construction from what still needs a real-window check.

## 1. Constraints inherited from the repo

- **Page-turn is sacred.** `renderer/tabs/document-pane.js`,
  `renderer/paper/**`, `renderer/open-effect.js`,
  `renderer/leon-vasari-effects.css/js` and `renderer/panelui*.js/css` must not be
  modified, and new UI must not restyle their selectors (CONTRACT §0.2:12-15).
  The existing invariants are checked by `npm run test:leon-vasari` and
  `npm run test:panelui` (repo `AGENTS.md`).
- **Scoped DOM.** The feature root is `[data-b5="workspace-tabs"]` with `b5-`
  class prefixes and its own `renderer/batch5/workspace-tabs/*.css`; no global
  IDs, no `document.write`, no untrusted `innerHTML`, no `eval`
  (CONTRACT §3:133-141). Use `window.Batch5Util.el` / `esc` / `featureRoot`
  from `renderer/batch5/contract.js:8-35, 37-44, 114-141`.
- **Listener cleanup.** `init(ctx)` must be idempotent and safe when the reader
  is closed; listeners on `window`, `document` or shared globals must be removed
  in `destroy()` (CONTRACT §3:131-138).

## 2. Keyboard (existing accelerators must not regress)

From docs/tabs.md:171-185: `⌘T` new tab, `⌘W` close, `⌘⇧T` reopen, `⌘1…9`
select (9 = last), `⌘⌥←`/`⌘⌥→` and `⌃⇥`/`⌃⇧⇥` previous/next, `⌘\` split,
`⌥⌘S` save. Duplicate delivery is collapsed inside 140 ms (docs/tabs.md:198).

Required for the Batch 5 UI (**Pending**):

- The tab strip follows the ARIA tablist pattern: `role="tablist"`, one
  `role="tab"` per tab with `aria-selected`, arrow-key navigation, and a
  associated tabpanel for the active document.
- Every action reachable by mouse (rename, colour, pin, group, close, reopen,
  suspend/resume) has a keyboard path and a visible focus ring.
- Enter/Activation commits an inline rename; Escape cancels; empty clears back
  to the filename — matching the shipped interaction (docs/tabs.md:154-155).
- `Esc` closes any new popover/menu without closing the tab.

## 3. Status, colour and motion

- **Never colour alone.** Tab colour is an accent, not a surface
  (docs/tabs.md:94-96). `status`, `pinned`, `dirty` and group membership must
  each have a text or accessible-name equivalent. Reuse the house pattern:
  status word + decorative dot (docs/ldr/a11y.md:9-11).
- **Honest progress.** A `loading` tab may show an indeterminate marker; do not
  invent a percentage or `aria-valuenow` there (docs/ldr/a11y.md:12-14).
- **Live region.** State transitions (`loading → ready/error/missing`,
  suspend/resume, unsaved guard prompts) should be announced politely without
  stealing focus (docs/ldr/a11y.md:15-16).
- **Reduced motion.** `@media (prefers-reduced-motion: reduce)` applies to the
  new UI's transitions. The Leon Vasari effects and page-flip engine must not be
  altered (CONTRACT §0.2:12-15; docs/ldr/a11y.md:24-25).
- **Target size.** Interactive controls meet a 24×24 CSS-pixel minimum
  (docs/ldr/a11y.md:26). The strip's 92–210 px tabs already clear this
  (docs/tabs.md:152).
- **Zoom.** At 200% the strip scrolls horizontally rather than wrapping into
  the document pane; verify this in a real window.

## 4. Untrusted text

Titles, group names, error strings and notes may come from a PDF, a cloud source
or another feature. Render them as text nodes through `Batch5Util.el(..., {text})`
or escape with `Batch5Util.esc` (`renderer/batch5/contract.js:8-19, 37-44`).
Never build markup with untrusted strings (CONTRACT §3:135-136).

## 5. The unsaved-change guard

The guard required by CONTRACT §9:221-222 is an accessibility concern as well:
a modal confirm must be keyboard reachable, have an accessible name and
description, return focus to the control that triggered the close on cancel,
and state plainly what will be lost. No such UI exists yet — **Pending**.

## 6. Needs a real-window check

1. Contrast of the nine named tab colours (tab-model.js:35-57) as 2 px edge
   marks and group-chip tints, in both light and dark paper.
2. Focus-ring visibility on the strip, group chips and every new menu item in
   both themes.
3. Screen-reader announcement order when several tabs finish loading in quick
   succession.
4. 200% zoom: strip scrolling, group-chip labels, and the unsaved guard.
5. Screen-reader pass over the suspend/resume controls with `prefers-reduced-motion`.

## 7. Checklist for the quality gate

- [ ] `npm run test:leon-vasari` passes (effects untouched).
- [ ] `npm run test:panelui` passes (PanelUI animations intact).
- [ ] `npm run test:settings` unchanged from baseline.
- [ ] `npm run test:tabs` passes (existing tab strip intact).
- [ ] No focusable control without an accessible name.
- [ ] No status conveyed by colour alone.
- [ ] No fabricated progress numbers.
- [ ] All listeners removed by `destroy()`; `init()` called twice is harmless.

These are gates to run, not results. None were run for this manual.
