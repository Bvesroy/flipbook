# Batch 4 — License & Compliance Summary

Batch 4 adds **no new runtime dependency**. It uses only packages already present
in `package.json` and Node/Electron built-ins. The full evaluation with verdicts
is in `DEPENDENCIES.md`.

| Package (installed) | License | Source checked |
|---|---|---|
| `better-sqlite3` | BSD-3-Clause | `node_modules/better-sqlite3/LICENSE` |
| `pdfjs-dist` | Apache-2.0 | `node_modules/pdfjs-dist/LICENSE` |
| `pdf-lib` | MIT | `node_modules/pdf-lib/LICENSE` |
| `canvas` | MIT | `node_modules/canvas/LICENSE` |
| `zod` | MIT | `node_modules/zod/LICENSE` |
| `adm-zip` | MIT | `node_modules/adm-zip/LICENSE` |
| `@modelcontextprotocol/sdk` | MIT | `node_modules/@modelcontextprotocol/sdk/LICENSE` |
| `electron` (dev) | MIT | `node_modules/electron/LICENSE` |
| `electron-builder` (dev) | MIT | `node_modules/electron-builder/LICENSE` |
| `page-flip` | MIT | `node_modules/page-flip/LICENSE` |

The application itself is MIT (see root `LICENSE` and `NOTICE`). No copyleft
dependency is introduced, no third-party notice obligations change, and the
external metadata/citation APIs are called as public web services with no
embedded third-party code.

If a future batch adds an OCR, vision or embedding adapter, its license must be
evaluated before integration following the `DEPENDENCIES.md` rubric.
