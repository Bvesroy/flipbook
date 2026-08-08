# FlipBook Desktop App — Design Spec

**Date:** 2026-08-08
**Status:** Approved by user

## Goal

Turn the existing single-file PDF flip viewer (`/Users/bves/flipbook/index.html`) into a full macOS desktop app: an Electron application that lets the user **organise, read, and edit** PDF books, preserving the flip-page reading experience.

## Current State

- Single static HTML file using St.PageFlip 2.0.7 + pdf.js 3.11.174 (CDN).
- Features: drag/drop PDF, canvas rendering, flip animation, flip sound, dark modes (invert/charcoal), fullscreen, page dots, keyboard nav, page-number input.
- No backend, no persistence, no library.

## Architecture

- **Electron** app (main process = backend; renderer = UI).
- **Frontend:** existing flip viewer preserved as reader core, extended with library/editor views in the same dark styling.
- **PDF ops:** `pdf-lib` (page ops, annotations, text insertion) + `pdf.js` (rendering, text extraction for search).
- **Storage:** `better-sqlite3` for library metadata (books, folders, tags, reading progress, bookmarks, notes). PDFs stored on disk under app data dir (`~/Library/Application Support/FlipBook/books/`).
- **IPC:** `contextBridge` + preload script. `contextIsolation: true`, `nodeIntegration: false`.
- **No CDN:** pdf.js, page-flip bundled locally via `node_modules` (offline-safe).

## Tech Stack

- Electron (latest stable), electron-builder (packaging)
- pdf-lib, pdf.js, St.PageFlip
- better-sqlite3
- vanilla JS frontend (no framework) — matches existing code style

## Data Model (SQLite)

- `books(id, title, author, path, cover_path, page_count, size_bytes, created_at, last_opened_at, last_page, folder_id, format)` — format: `pdf` | `epub` (future)
- `folders(id, name, parent_id)`
- `tags(id, name)`, `book_tags(book_id, tag_id)`
- `bookmarks(id, book_id, page, label, created_at)`
- `notes(id, book_id, page, content, created_at)` — per-book text notes
- `annotations(id, book_id, page, type, data_json, created_at)` — highlight/underline/freehand/sticky; stored as sidecar JSON files per book (simpler than PDF-injection for now), referenced by `data_json` or sidecar path

## Core Flows

1. **Import:** file picker, drag-drop onto library window, folder scan. PDF copied into app books dir, cover thumbnail rendered via pdf.js first page.
2. **Library:** grid of cover thumbnails, folder tree sidebar, sort (title/date/size), recent section, search by title/tag.
3. **Read:** flip viewer (existing code) loading PDF from disk via IPC; reading progress auto-saved; bookmarks; notes side panel.
4. **Edit (page ops):** open editor view → rotate page, delete page, reorder (drag), extract pages, split PDF, merge two PDFs. Uses pdf-lib; result written back to file.
5. **Edit (text):** text insertion/deletion where pdf-lib supports (embedded text replacement is limited; implement insertion of text overlays + extraction via pdf.js `getTextContent`). Scope: text overlay insertion + search; full text replacement only where pdf-lib supports.
6. **Annotate:** highlight, underline, freehand draw, sticky notes rendered as overlays in reader; persisted in sidecar JSON.
7. **Search:** full-text search over extracted text (sqlite FTS5 index on extracted page text, built on import in background).

## Error Handling & Safety

- All PDF writes are atomic: write to temp file, then rename.
- Backups: before any destructive edit, copy original to `backups/` in project dir.
- Errors surfaced via IPC error channel; renderer shows toast/alert consistent with existing style.

## Testing

- Unit tests for pdf-lib page ops (pure Node, vitest or node:test).
- Manual smoke test checklist per phase.
- No flaky UI test harness in scope.

## Backup Rule (User Requirement)

Every time a development phase completes (or before leaving a session), copy the current working project state into `/Users/bves/flipbook/backups/<YYYY-MM-DD>-<phase-name>/`. This is the fallback mechanism.

## Out of Scope (v1)

- EPUB support (format field reserved)
- Cloud sync / multi-device
- OCR
- Paid features / auth
