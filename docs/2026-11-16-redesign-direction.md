# Flipbook — Design Direction

## Design read

Reading this as: a **personal library**, not a file manager and not a dashboard.
The product's job is to make a person want to open a book. The interface is the
shelf, the light in the room, and the quiet between pages — it is never the
subject.

Not a template: no card grid of six equal tiles, no purple-to-indigo gradient,
no glass stacked on glass, no emoji as icons, no oversized rounded rectangles.

## Thesis

**Paper and ink.** Two materials, one idea. The chrome is opaque and calm like
bookcloth; the content is paper, and the only place real motion happens is when
a cover lifts toward you and when a page turns. Colour is not decoration — it
comes from the covers themselves. The app is a neutral, warm-grey stage, and the
books supply every hue on the screen.

The one thing this design will be remembered by: **the cover lifts.** A book
cover on the shelf rises out of the grid with a real shadow, a slight rotation
toward the light, and its spine deepening — the same feeling as pulling a book
off a shelf with two fingers.

## Signature and restraint

- Signature: cover lift on hover, and the floating inspector that slides in
  from the trailing edge with spring physics.
- Everything else is quiet: flat surfaces, hairline separators, no gradients in
  chrome, no colour that isn't from a book cover or the system accent.
- Boldness is spent once — on the book covers at large size on Home.

## Colour

Semantic only. The app follows the system appearance; there is no app-specific
appearance switch (Apple HIG `dark-mode.md` › Best practices: "Avoid offering an
app-specific appearance setting"). Light and dark are both first-class.

- Chrome and background: warm neutral greys, not blue-greys. Slate-blue greys
  are the default LLM palette; warm grey reads as paper and lets cover art sit
  in front without competing.
- Text: system semantic label colours, so contrast and vibrancy work
  automatically in both appearances.
- Accent: the macOS system accent colour, respected as the HIG requires for
  selection and focus. Fixed colour only where it carries meaning (favourite).
- Reading themes are separate from app appearance: the reader gets Light /
  Sepia / Dark paper, because that is a property of the page, not of the app.

## Typography

One family — the system font (SF Pro) — with hierarchy from size, weight and
tracking, exactly as Apple builds its own apps. A second face would be costume,
not craft. Personality comes from *scale and spacing*, not from a novelty font.

- Display (Home greeting, empty states): large, tight tracking, regular weight.
- Titles: 15px semibold, tracking -0.01em.
- Body: 13px, the macOS default.
- Labels and eyebrows: 11px, uppercase, +0.06em tracking, tertiary colour.
- Reader body: the serif stack for long-form reading — New York / Georgia at
  large sizes, where reading comfort beats consistency with chrome.

## Spacing, radius, elevation

- 4px base scale: 4, 8, 12, 16, 24, 32, 48, 64.
- Radius: 6px controls, 10px panels, 4px covers (books are almost square-edged).
- Elevation is a shadow *and* a hairline, never a glow. Shadows are warm and
  low-opacity, never black at high alpha.

## Motion (Emil Kowalski rules applied)

- Motion never runs on a 100+/day action. Command shortcuts switch views with
  no animation.
- Cover hover: transform + shadow only, 180ms `cubic-bezier(0.23, 1, 0.32, 1)`.
- Inspector: spring, `duration 0.38, bounce 0.12`.
- View transitions: 220ms ease-out opacity, never a slide across the whole app.
- Page turn: spring in the reader, unchanged (it already carries velocity).
- `prefers-reduced-motion` gets a gentler variant, not zero.
- Everything gated on `@media (hover: hover) and (pointer: fine)`.

## What this replaces

The existing UI is a dark slate-blue shell (#2b2b3e) with indigo accents
(#6c63ff), emoji icons, `transition: all`, and `ease` defaults — a web app
wearing a Mac costume. It has no appearance support, no keyboard focus states,
and no information hierarchy on the home view.
