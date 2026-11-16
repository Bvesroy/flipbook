# Contributing

Flipbook is a single-operator project, but contributions are welcome. If you are considering something non-trivial, open an issue first so the approach is agreed before the work is written — the codebase is small and the maintainer is the only reviewer.

## Development setup

```bash
git clone https://github.com/Bvesroy/flipbook.git
cd flipbook
npm install
npm start
```

`better-sqlite3` and `canvas` compile on install, so Xcode Command Line Tools are required on macOS.

## Running tests

Always use the Electron-resident command. `npm test` runs against your system Node's ABI and will fail with a `NODE_MODULE_VERSION` mismatch, which is expected and not a bug in the suite.

```bash
npm run test:electron
```

48 tests cover the store, PDF editor operations, EPUB parsing and library queries.

## Visual QA

Screenshots are produced through the real renderer, not a stub:

```bash
npx electron tools/shoot.js
SHOT_THEME=dark SHOT_W=1200 npx electron tools/shoot.js
```

Output lands in `shots/`, which is gitignored.

## Pull request checklist

- [ ] Tests pass: `npm run test:electron`
- [ ] New behaviour is tested; a failing test that describes the change is a good first commit
- [ ] No raw colour values in component files — extend `renderer/tokens.css` instead
- [ ] README claims are backed by the code; no invented badges or metrics
- [ ] No secrets, `.env` files or library databases committed