# FDE unified discovery — WCAG 2.2 AA audit

Scope: `renderer/discovery-v2/components/**` only. CSS is owned by another agent. All four files pass `node -e "new Function(readFileSync(f))"`; no Electron GUI tests run.

## Fixes applied

- **search-bar.js** — input is now `role="combobox"` with `aria-autocomplete="list"`, `aria-controls` and `aria-expanded` (`:72-75`). Suggestions get unique option ids and a polite status region announces suggestion counts, submission, clearing and empty results (`:62, :209, :218, :234, :401`). Arrow keys move one `aria-selected` option and set `aria-activedescendant` (`:258`); Escape closes and clears it (`:240`); Enter now commits the *active* option instead of the first child. Filters/Advanced toggles gained `aria-controls` to uniquely-id'd panels (`:112, :116, :125`).
- **result-card.js** — abstract expander wired with `aria-controls` (`:163`); availability badge has `aria-label` (`:187`); disabled actions expose the reason in `aria-label` while retaining the visible label (`:206`). Cover images already had `alt`.
- **source-filter.js** — source toggles expose name + result count + category via `aria-label` (`:70`), preserving the visible label; `aria-pressed` retained.
- **graph-panel.js** — polite status region announces the inspected node (`:76, :103`); concept expander `aria-controls` (`:129`); disabled "Open source" exposes why (`:157`).

## Focus styles

Already present; no CSS edit needed: `.fde-root button:focus-visible, input:focus-visible, select:focus-visible` at `renderer/discovery-v2/discovery-v2.css:45-47` using `--fde-focus` (`:23`); active option styled at `:121`.

## Remaining items

- Contrast of `--fde-focus` / `--fde-accent-soft` not machine-measured — CSS owner.
- Live regions use inline clip styles; if a CSS owner adds `.fde-*-live`, keep `position:absolute` (never `display:none`).
- Source-filter rows and graph rows are native buttons (Enter/Space); no extra key handling required.
- Screen-reader runtime verification intentionally deferred (no GUI tests).
