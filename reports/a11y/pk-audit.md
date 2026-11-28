# PK Accessibility Audit — WCAG 2.2 AA

Scope: the ten PK views in the flipbook renderer and the shared helper at
`renderer/pk/a11y.js` (`window.PK_A11Y`). Target conformance: **WCAG 2.2 Level AA**.

> `PK_A11Y.audit()` is an **advisory** static check. It flags common defects but
> cannot determine focus order quality, meaningful alt text, reading order,
> whether an announcement is useful, or how a screen reader actually renders a
> view. It does **not** replace manual testing with a keyboard and a screen
> reader. See section 8.

## 1. Requirements across the ten PK views

The ten PK views are referred to below as V1–V10. Map them to the shipped view
names before sign-off; the requirements apply identically to each view.

| View | Dominant widgets | AA criteria that must pass in this view |
| --- | --- | --- |
| V1 — Cover / landing | headings, hero art, CTA | 1.1.1, 1.4.3, 2.4.6, 2.5.8, 4.1.2 |
| V2 — Navigation / index | nav links, current-state marker | 1.3.1, 2.4.3, 2.4.7, 2.4.8, 4.1.2 |
| V3 — Reader / flip canvas | canvas, page controls, zoom | 1.1.1, 2.1.1, 2.4.3, 2.4.7, 4.1.2 |
| V4 — Graph / map view | `<canvas>` graph, node list, arrows | 1.1.1, 2.1.1, 2.4.3, 2.4.7, 4.1.2 |
| V5 — Search & filters | text inputs, comboboxes, chips | 1.3.1, 1.4.3, 3.3.2, 4.1.2, 4.1.3 |
| V6 — Data table / list | table, sort headers, pagination | 1.3.1, 1.4.3, 2.4.7, 4.1.2 |
| V7 — Editor / forms | labels, validation, autosave | 1.3.1, 1.4.3, 3.3.1, 3.3.2, 3.3.3, 4.1.3 |
| V8 — Media / gallery | images, thumbnails, captions | 1.1.1, 1.4.3, 2.4.7, 4.1.2 |
| V9 — Save / export dialog | modal, focus trap, progress | 2.1.1, 2.1.2, 2.4.3, 2.4.11, 4.1.3 |
| V10 — Settings / consent / help | toggles, consent text, help links | 1.3.1, 1.4.3, 2.4.7, 3.2.6, 3.3.8, 4.1.2 |

### Criteria and the required implementation

- **1.1.1 Non-text Content (A)** — every `<canvas>` needs `role="img"` plus
  `aria-label`/`aria-describedby`, or an adjacent text alternative. Decorative
  art uses `aria-hidden="true"`.
- **1.3.1 Info and Relationships (A)** — real headings, lists, tables, and
  `<label for>` associations. Visual grouping alone is not structure.
- **1.4.3 Contrast (Minimum) (AA)** — 4.5:1 for normal text, 3:1 for large text
  (≥ 24 px, or ≥ 18.66 px bold). `audit()` checks *inline* colors only;
  stylesheet colors must be checked by hand.
- **1.4.11 Non-text Contrast (AA)** — 3:1 for focus indicators, control
  boundaries, and meaningful graphics.
- **1.4.13 Content on Hover or Focus (AA)** — tooltips must be dismissible,
  hoverable, and persistent.
- **2.1.1 Keyboard (A) / 2.1.2 No Keyboard Trap (A)** — every control is
  reachable and operable; the only intentional trap is an open dialog, and
  Escape must release it.
- **2.4.3 Focus Order (A) / 2.4.7 Focus Visible (AA)** — DOM order matches visual
  order; `.pk-*:focus-visible` outline is supplied by `PK_A11Y.styles()`.
- **2.4.11 Focus Not Obscured (Minimum) (AA)** — sticky bars and dialogs must not
  hide the focused element.
- **2.5.8 Target Size (Minimum) (AA)** — pointer targets at least 24 × 24 CSS px
  unless spacing or inline-text exceptions apply.
- **3.2.6 Consistent Help (A)** — help entry point in the same relative place
  across all ten views.
- **3.3.1–3.3.3 (A)** — error identification, labels/instructions, and error
  suggestions on forms.
- **3.3.7 Redundant Entry (A) / 3.3.8 Accessible Authentication (AA)** — do not
  re-ask for data already provided; no cognitive-function test for login.
- **4.1.2 Name, Role, Value (A)** — native controls preferred; custom widgets
  expose name, role, and state.
- **4.1.3 Status Messages (AA)** — navigation, refresh, save, error, and consent
  outcomes are announced without moving focus (see section 4).

## 2. Helper API — exact contract

Script is a classic IIFE (no modules). Load it before view code; call
`PK_A11Y.styles()` once during bootstrap.

| Member | Signature | Behavior |
| --- | --- | --- |
| `announce` | `announce(message, politeness = 'polite')` | Creates or reuses a single `#pk-live-region` (`role="status"`, `aria-live` set to `polite` or `assertive`, `aria-atomic="true"`, visually hidden by `clip: rect(0 0 0 0)`). Appends `message` to `textContent`. Clears after **1500 ms**; each call re-arms the timer. Returns the region. |
| `trapFocus` | `trapFocus(container)` | Accepts an element or selector. Stores the previously focused element, focuses the first visible focusable, cycles Tab / Shift+Tab inside the container, and releases on Escape. Releases any existing trap first. Returns an idempotent `release()` function that restores prior focus. |
| `releaseFocus` | `releaseFocus()` | Releases the current trap, if any, restoring prior focus. |
| `styles` | `styles()` | Idempotent injection of `<style data-pk-a11y>` containing: `.pk-*:focus-visible` outline `2px solid var(--accent, #6aa9ff)` with `outline-offset: 2px`; `.pk-sr-only` clip-rect hiding; and `@media (prefers-reduced-motion: reduce)` disabling animation/transition on `.pk-*`. Returns the style element. |
| `audit` | `audit(root)` | Read-only DOM inspection. Returns `[{ node, issue, fix }]` for: unlabeled inputs/selects/textareas and buttons, `<canvas>` without `role`, missing `aria-live` in scope, low-contrast inline colors (< 4.5:1, < 3:1 for large text), and clickable `div`/`span` without `tabindex` or `role`. Never mutates the DOM. |

```js
PK_A11Y.styles();                       // bootstrap, once
var release = PK_A11Y.trapFocus(dialog);// dialog opens
PK_A11Y.announce('Chart refreshed');    // status update
release();                              // dialog closes (or press Escape)
var findings = PK_A11Y.audit(document); // advisory report
```

Implementation note: the wildcard notation `.pk-*` is not valid CSS. The helper
emits the equivalent attribute selector `[class*="pk-"]` so the focus ring and
reduced-motion rules actually apply to every `pk-` prefixed component.

## 3. Keyboard map

| Key | Expected behavior | Applies to |
| --- | --- | --- |
| `Tab` | Move to next focusable in DOM order; wrap from last to first inside an open dialog | All ten views; dialogs via `trapFocus` |
| `Shift+Tab` | Move to previous focusable; wrap from first to last inside an open dialog | All ten views; dialogs via `trapFocus` |
| `Enter` | Activate links and buttons; confirm a focused text input | V2, V5, V7, V9, V10 |
| `Space` | Activate `role="button"` custom controls; toggle checkboxes; scroll page when not on a control | V5, V7, V10 |
| `Escape` | Close the current dialog, release the focus trap, restore prior focus; clear transient menus/tooltips | V4, V9, all overlays |
| Arrow keys | Move between nodes/neighbors in the graph canvas (Left/Right/Up/Down); move between items in composite widgets | V4 graph, V6 table, V8 gallery |
| `Home` / `End` | First / last item in a graph node list or composite widget | V4, V6, V8 |

Graph specifics: the canvas itself is one tab stop (`tabindex="0"`,
`role="application"` or `role="img"` with a described-by instructions node).
Arrow keys move the logical selection; each move calls
`PK_A11Y.announce(nodeLabel)` so the screen reader tracks position without a
focus change. Tab exits the graph to the node list.

## 4. Screen-reader announcement points

All of these use `PK_A11Y.announce(...)` and must **not** move focus.

| Event | Announcement | Politeness |
| --- | --- | --- |
| Navigation between PK views | `"View <name> loaded"` | `polite` |
| Refresh / re-render of the graph or page | `"Graph refreshed, <n> nodes"` | `polite` |
| Save / export completed | `"Changes saved"` or `"Export ready"` | `polite` |
| Error (failed save, invalid form, failed load) | `"Error: <short reason>"` | `assertive` |
| Consent accepted or rejected | `"Preferences saved"` / `"Consent declined"` | `polite` |

Additional points: search result counts (`"12 results"`), async load start
(`"Loading"`) followed by completion, and validation errors on blurred fields.
Keep messages short, specific, and non-duplicative; do not announce raw error
stacks.

## 5. Reduced motion

- `PK_A11Y.styles()` injects `@media (prefers-reduced-motion: reduce) {
  [class*="pk-"] { animation: none !important; transition: none !important } }`.
- View code must also gate scripted animation (flip transitions, graph camera
  moves, scroll-driven reveals) on
  `window.matchMedia('(prefers-reduced-motion: reduce)').matches`, swapping to an
  instant state change.
- Provide a static equivalent: hide or expose all content without requiring
  animation to complete. Never use motion as the only indicator of a state
  change.

## 6. Focus ownership in dialogs

1. Opening a dialog calls `PK_A11Y.trapFocus(dialog)`. It stores the triggering
   element as `previous`, focuses the first visible focusable, and owns Tab,
   Shift+Tab, and Escape.
2. Only one dialog may own focus at a time. A second `trapFocus()` call releases
   the first trap; nested dialogs are avoided in favor of replacing content.
3. Escape, the close button, and backdrop dismissal all call the same
   `release()` function, which removes the document listener and restores focus
   to `previous` if it is still connected.
4. The dialog has `role="dialog"`, `aria-modal="true"`, and
   `aria-labelledby` pointing at its title. Background content is `inert` or
   `aria-hidden="true"` while open.
5. Long-running operations inside a dialog announce progress via the live
   region rather than shifting focus to a spinner.

## 7. Manual verification checklist

Run on **each** of the ten views, with the mouse unplugged or ignored.

- [ ] Every interactive element is reachable by Tab; none requires a pointer.
- [ ] Focus is always visible (2 px accent outline, 2 px offset).
- [ ] Tab order matches the visual reading order; no focus lands off-screen or
      behind sticky chrome (2.4.3, 2.4.11).
- [ ] Buttons and links have names that make sense in a list of all controls.
- [ ] Every input has a persistent visible label; validation errors are named
      and described.
- [ ] Canvas graph announces its purpose and instructions; arrow-key traversal
      is announced and Tab exits cleanly.
- [ ] Dialog traps Tab/Shift+Tab, Escape closes, and focus returns to the
      trigger.
- [ ] Navigation, refresh, save, error, and consent are announced with a screen
      reader (NVDA + Firefox, VoiceOver + Safari).
- [ ] Text contrast ≥ 4.5:1 (3:1 large); focus rings and control borders ≥ 3:1.
- [ ] Targets ≥ 24 × 24 CSS px or adequately spaced.
- [ ] With `prefers-reduced-motion: reduce` enabled, no flip/scroll animation
      runs and all content remains available.
- [ ] Zoom to 200% and 400%; no content is lost, clipped, or overlapping
      (1.4.10).
- [ ] Automated `PK_A11Y.audit(document)` findings reviewed; each false positive
      documented, each real finding fixed.

## 8. Status of automated audit

`PK_A11Y.audit(root)` only inspects the DOM for a fixed set of detectable
patterns. It cannot judge whether an accessible name is *meaningful*, whether
the focus order is *logical*, whether an announcement is *useful*, or whether a
screen reader actually exposes a widget correctly. It reports low contrast only
for **inline** colors, so stylesheet-defined colors must be measured by hand.
A clean `audit()` result is not evidence of conformance. Manual keyboard and
screen-reader testing per section 7 is required before any WCAG 2.2 AA claim.
