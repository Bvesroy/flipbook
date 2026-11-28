# PK Telemetry — Local-Only, Content-Free Design

## Overview

The PK telemetry engine (`main/pk/engine/telemetry.js`) records only operational
metadata about how features are used. It is designed so that no user content and
no identifying data can enter the event stream, and so that nothing is ever
transmitted off the machine.

## Privacy guarantee

- **Local-only.** There is no network transport. Events are read from and written
  to local state only; no HTTP, socket, or external service is contacted.
- **Content-free.** Only the fields listed below are constructed into an event.
  Content fields are never read from the caller.
- **Default-off.** Recording is gated by an explicit user opt-in.
- **No emission.** The engine never emits a `pk:event` from `record()` (or at all).

## Exact recorded fields

Each event contains only these six fields:

| Field | Type | Meaning |
| --- | --- | --- |
| `feature` | string | Feature name (known name or any short string, <= 64 chars) |
| `action` | string | Short action label (<= 64 chars) |
| `ok` | boolean | Whether the operation succeeded |
| `duration_ms` | finite number >= 0 | Operation duration in milliseconds |
| `counts` | plain object | Non-negative finite numeric counts under short string keys |
| `at` | ISO 8601 string | UTC timestamp (`new Date().toISOString()`) |

`counts` is sanitized: only finite, non-negative numbers under short string keys
are kept; nested objects, arrays, and strings are discarded. This prevents any
text content from being smuggled in through the counts field.

## Explicitly excluded fields

The following are never recorded:

- content
- notes
- passages
- queries
- document titles
- document ids
- personal attributes

## Default-off gate (`analyticsEnabled`)

Recording is denied by default. On every `record()` call the engine reads:

```
settings.get('pk.privacy.settings', { analyticsEnabled: false })
```

If `analyticsEnabled !== true`, the call returns
`{ ok: true, recorded: false, reason: 'analytics-disabled' }` and **nothing is
stored**. A missing settings service, a thrown getter, or any non-`true` value
also results in denied recording (fail-closed).

### How to disable

Set `pk.privacy.settings` to `{ "analyticsEnabled": false }` (or remove/omit the
setting, since the default is `false`). Because the check happens on every call,
disabling takes effect immediately — no restart or flush is required. Existing
locally stored events are not deleted by toggling the flag; clear the stored key
to remove them (see below).

## Storage and retention

- **Where:** local state under the key `pk.telemetry.events` in `pk_state`
  (via `ctx.store.getState` / `ctx.store.setState`).
- **Retention cap:** `MAX = 500`. Once the list exceeds 500 it is trimmed with
  `slice(-500)`, keeping only the 500 most recent events.
- **Clearing:** set `pk.telemetry.events` to `[]` in `pk_state`, or point the
  engine at a fresh store.

## Reporting

`report()` reads the stored events and returns:

- `events` — the recorded event list
- `summary` — `total`, `errors`, `byFeature` (per-feature count and error count),
  and `medianDurationMs`
- `privacyNote` — "Local-only, content-free telemetry. No network transport.
  Disabled unless the user opts in."

`describe()` returns the recorded field names and the excluded field names.

## Failure model

All engine methods never throw. They return `{ ok: true, ... }` on success or
`{ ok: false, code, message }` on invalid input/internal failure. Contracts are
loaded defensively from `../contracts` with a local `ok`/`fail` fallback if that
module is unavailable.
