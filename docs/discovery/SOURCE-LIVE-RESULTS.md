# Live source verification — 2026-11-26

Command (Electron-as-node, in-process, no UI):

```
ELECTRON_RUN_AS_NODE=1 ./node_modules/electron/dist/Electron.app/Contents/MacOS/Electron /tmp/fde-live-probe.js
ELECTRON_RUN_AS_NODE=1 ./node_modules/electron/dist/Electron.app/Contents/MacOS/Electron /tmp/fde-existing-probe.js
```

Query: `rocket propulsion`, limit 3, 8–9 s timeout per source. The probes call the
adapter factories and the connector registry directly; they do not fabricate data.
An empty result or a rate-limit response is recorded as observed. The probe
scripts are temporary harnesses, not shipped code.

## New connectors (`main/discovery-unified/connectors/sources/`)

| Source | Result | Records | Real first record | Availability emitted | Download emitted |
|---|---|---:|---|---|---|
| `wikisource` | **works** | 20 | "Spacecraft propulsion" | `preview` | no |
| `wikimedia-commons` | **works** | 20 | "File:Soyuz TMA-5 launch.jpg" | `open_access` | no (link only) |
| `github` | **works** | 20 | "mvernacc/proptools" | `open_access` | no |
| `nasa-ntrs` | **works** | 10 | "NUCLEAR ROCKET PROPULSION" | `unknown` | no |
| `googlebooks` | rate-limited | 0 | — | — | — |
| `wikidata` | timed out at 9 s | 0 | — | — | — |
| `hathitrust` | **unavailable** (no key) | 0 | — | identifier-only | no |
| `annas-legal` | **unavailable** (no legal interface configured) | 0 | — | metadata only | no |

## Existing connectors reached through the federation adapter

| Source | Result | Records | Real first record |
|---|---|---:|---|
| `arxiv` | **works** | 18 | "Deuterium microbomb rocket propulsion" |
| `crossref` | **works** | 20 | "Elements of Rocket Propulsion" |
| `openlibrary` | failed in this harness ("openlibrary search failed") | 0 | — |
| `gutenberg` | failed in this harness | 0 | — |
| `archive` | failed in this harness | 0 | — |
| `zenodo` | failed in this harness | 0 | — |
| `doaj` | failed in this harness | 0 | — |

The five failures above are **unverified**, not confirmed broken: the legacy
adapter expects the full service context (`ctx.http`/fetch with the app's URL
guard), and the direct registry probe did not supply every field the service does.
They must be re-tested through `unified:search` in a running app before either a
"works" or a "broken" claim is made. This distinction is deliberate — the operator
required that no source be shown as supported unless its adapter actually works.

## What is proven by this run

- The federation adapter layer returns real, identifiable records from six live
  sources: arXiv, Crossref, Wikisource, Wikimedia Commons, GitHub and NASA NTRS.
- Metadata/preview is the dominant honest capability. **No probed connector emitted
  a download URL** for "rocket propulsion"; the only permitted-download sources in
  the design are public-domain/open-access items and those require a separate
  per-item legal decision in the import service (`import/legal.js`).
- Credential-gated and opt-in sources fail closed with an explicit
  `availabilityNote`, not with an empty result or a fake success.
- A failed leg does not stop the others: each source was probed independently and
  every other source still returned data.
