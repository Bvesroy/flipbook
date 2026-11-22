# Agent 3 — Reader, page-turn, Journal, writing: handoff

Status: **not started.** This file is pre-seeded by Agent 0 with the baseline you
must not regress.

## Baseline (captured by Agent 0, `master` @ `35ad5bb`)

`npm run test:pageturn` — **8/8 ok**:

```
ok 1 - the engine keeps the original reader contract
ok 2 - a spread is two full pages at the document aspect
ok 3 - a turn bends a soft leaf and draws both shadows
ok 4 - the very first leaf turns as a soft page
ok 5 - dragging folds the leaf continuously and springs back when released early
ok 6 - single mode is a one-page portrait surface
ok 7 - two panes turn independently
ok 8 - closing a pane stops the engine and removes its surface
```

Reproduce with `npm run test:pageturn` inside your worktree (/tmp/fb-agent3).

## Your bound contract

`SETTINGS_CONTRACTS.md` §8 — four exposable settings (`enabled`, `speed`, `sound`,
`gestureSensitivity`), five that must not be registered (`curvature`,
`shadowIntensity`, `pageThickness`, `turningDirection`, and any second shadow
control), and the frozen constructor values verified by subtest 1.

Voice/dictation: no microphone capture exists in this tree. Register the category
with `unavailable: { reason }` and disabled controls, or leave it out. Do not ship
live-looking switches.

## Fill in when you finish

- [ ] descriptors + ids
- [ ] adapter file and the exact lines of `document-pane.js` touched
- [ ] `npm run test:pageturn` result after the change (must be 8/8)
- [ ] `npm run test:settings:reader` result
- [ ] `shots/pageturn-mid.png` path
- [ ] known limits
