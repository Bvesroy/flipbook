# Batch 4 — Threat Model

## Trust boundaries

1. **Renderer → main (IPC):** the renderer is untrusted. Every `ipcMain.handle`
   in `main/bookintel/ipc.js` validates/coerces arguments and answers with a
   JSON envelope. No file handles, raw SQL rows or absolute user paths cross.
2. **PDF → extractors:** all document content is untrusted.
3. **Main → external APIs:** user-supplied DOI/URL/title are untrusted inputs
   to network code.
4. **Main → SQLite:** filter values are untrusted SQL inputs.

## STRIDE + privacy analysis

| Surface | Threat | Mitigation | Owner module |
|---|---|---|---|
| Metadata lookup | SSRF via DOI/URL | main-only fetch, https-only, scheme/private-host guard, no credentials in renderer, timeouts, response cap | `metadata.js` via existing `main/discovery-unified/security/url-guard.js` pattern |
| PDF parsing | decompression bomb / huge page | `text.pages` caps page range; job handlers check `shouldCancel`; add max file size guard | `text.js`, `jobs.js`, `validators.js` |
| PDF parsing | embedded JS / eval | pdf.js loaded with `isEvalSupported:false`, `disableFontFace:true`, worker fetch off | `text.js:44` |
| Figure images | path traversal in `image_path` | `sanitize.sanitizeImagePath` rejects absolute/drive/UNC/traversal/URL paths; only app-owned relative paths survive | `sanitize.js`, `figures.js` |
| Captions/tables | XSS in renderer | Renderer writes via `textContent`/`el({text})`, never `innerHTML`; `stripDangerous` neutralizes schemes | all panels, `sanitize.js` |
| IPC | argument injection / prototype pollution | `validators.js` rejects `__proto__/constructor/prototype`, NaN, negative ids, overlong strings | `validators.js`, `ipc.js` |
| SQLite | SQL injection via filters | all values bound with `?`; column names from fixed allowlists only | `queries.js`, `store.js`, `jobs.js` |
| Reading history | privacy leak | local-first: no upload path; `analytics.enabled` default true locally, `privacy.localOnly` default true; purge via configure; logs redact paths/contents | `analytics.js`, `telemetry.js`, `index.js` |
| Job payloads | unbounded memory / log leak | idempotency dedupe, retry cap 3, bounded message/error, telemetry ring cap 500 with path/email/token redaction | `jobs.js`, `telemetry.js` |
| User metadata | silent overwrite | `original_metadata_json` and `user_overrides_json` never overwritten by reconciliation | `store.js:37,77` |

## Residual risks

- External resolvers are optional; when enabled they receive a DOI/title, never
  file contents or reading history. Terms of each API still apply.
- OCR/vision adapters, if injected, are the caller's responsibility to sandbox;
  Batch 4 only calls their documented interface.
- The renderer can request scans of any library book id; this is equivalent to
  the existing reader opening that book and is not an escalation.

## Integration checklist

- [x] All IPC handlers wrapped in `C.ok`/`C.fail` with try/catch.
- [x] Preload exposes only fixed invoke methods, no arbitrary channel sender.
- [x] `bookIntel:event` broadcast carries only `{type, jobId, status, progress, message}`.
- [x] Local-first analytics defaults; no upload code exists.
- [x] Figure image paths sanitized; missing images show placeholders.
- [x] Telemetry redacts paths/emails/tokens and omits content keys.
