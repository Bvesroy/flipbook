# Security Policy

Flipbook is a local desktop application. It does not run a server, does not accept remote connections, and does not transmit your library anywhere. That shape removes a lot of the usual attack surface, but it does process untrusted files — PDFs and EPUBs — so parsing bugs matter.

## Reporting a vulnerability

Report privately via GitHub's [private vulnerability reporting](https://github.com/Bvesroy/flipbook/security/advisories/new) for this repository. Please do not open a public issue for a security problem.

Include what you can: affected version or commit, which file triggers it, and the smallest reproduction you can build. A crashing PDF is more useful than a description of one.

## Scope

In scope:

- Crashes or memory-safety issues caused by malformed PDF or EPUB input processed by `pdf-lib`, `pdf.js`, `adm-zip` or `canvas`
- Path traversal through book import, cover paths, annotation sidecars or EPUB archive entries
- Anything that escapes the renderer sandbox — the app runs with `contextIsolation: true` and `nodeIntegration: false`, and that boundary is meant to hold
- Unauthorised filesystem access through the IPC surface in `preload.js`

Out of scope:

- Vulnerabilities in the underlying dependencies with no path to reach them from Flipbook — report those upstream
- Physical access to an unlocked machine
- Issues that require an already-compromised Electron binary

## Design notes relevant to security

Every privileged action goes through `preload.js`'s `contextBridge` surface and is handled by a named IPC handler in `main/ipc.js`. File reads are restricted to known book ids rather than arbitrary caller-supplied paths. PDF mutations write to a temp file and rename into place, so a failed write cannot corrupt the original.

Archive entry names in EPUB files are validated: `buildPaginationFiles` resolves each entry against the output directory and skips any entry that would land outside it. This closes a path-traversal write that previously existed — a crafted EPUB with a `../` entry name could write a file outside the pagination directory. If you are running a build from before this fix, upgrade.

Reports are reviewed on a best-effort basis; this is a single-maintainer project.