# LDR panel — UX review

**Status:** review complete. Read-only; no code was edited. The renderer file
`renderer/ldr/ldr.js` was not present at review time (owned by a parallel agent),
so this review is against the interface lock (`docs/ldr-integration.md:159-165`),
the runtime contracts (`main/ldr/contracts.js`, `main/ldr/runner.js`) and the
existing Deep Research dashboard (`renderer/deep-research.js`) that the LDR panel
is required to match. Every finding below is a concrete change request for the
panel author, not a description of shipped behaviour.

**Method:** compared the six-tab plan against (a) the product rules the app
already enforces in `renderer/deep-research.js:9-16`, (b) the real run state
machine in `main/ldr/runner.js:38-49`, and (c) the existing in-app notification
system (`renderer/discovery.js:918-948`, `renderer/settings.js:1959-1984`).

---

## Severity summary

| ID | Severity | Finding | Action owner |
| --- | --- | --- | --- |
| C-1 | Critical | Default tab and first-run path are backwards: open on **Research**, usable with zero configuration | panel author |
| C-2 | Critical | No invented percentages — LDR progress is event-based; a copied `agent.progress` bar would fabricate data | panel author |
| H-3 | High | `retrying` has no word, so a healthy retry looks like a hung run | panel author |
| H-4 | High | Subscriptions/digests must not be presented as the existing notification system | panel author |
| H-5 | High | Cancellation copy must state that reported findings are kept; partial results must stay visible | panel author |
| H-6 | High | `CODES` must be mapped to human error sentences, never shown raw | panel author |
| M-7 | Medium | Six-tab IA needs grouping; Engines vs Settings configuration boundary is undefined | panel author |
| M-8 | Medium | Consistency with Deep Research: reuse the view primitives, drop its document gating | panel author |
| M-9 | Medium | Result honesty: tag model-written summaries, split collection from rejected/failed sources | panel author |
| L-10 | Low | Tabular figures, reduced motion, word+dot status keep counters and status legible | panel author |

---

## Findings (ranked)

### C-1 — Critical — Where a first-time user starts

The contract lists tabs as *Engines, Research, Chat, Subscriptions, Analytics,
Settings* (`docs/ldr-integration.md:163-164`). That order is a registration
list, not an onboarding order. Opening on **Engines** makes a first-timer
configure sources and credentials before they have seen any value — and it
implies configuration is required before a run can start. It is not: strategies
"still work deterministically without a model" (`docs/ldr-integration.md:130-132`),
and `normalizeQuery` only needs a question (`main/ldr/contracts.js:123-127`).

**Action:** make **Research** the default tab (first in visual order, first in
the tab strip, `order` weight raised above the others in `registerPanel`).
Keep Engines and Settings as secondary tabs but do not gate the Research action
on them. Put a single reassurance line under the question field: *"Works as-is
with the sources already enabled; add more under Engines for broader results."*
Only the `document-analysis` strategy needs a document (strategies ctx carries
`book`, `docs/ldr-integration.md:115`); show an inline document hint for that
strategy alone, never a global "open a paper first" gate — that gate is correct
for Deep Research (`renderer/deep-research.js:239-243, 336`) but wrong for a
query-driven feature.

Add a one-line subtitle to each tab so a first-timer can self-route before
clicking (see the IA table below).

### C-2 — Critical — Progress without fake numbers

Non-negotiables forbid a fabricated progress value
(`docs/ldr-integration.md:182-183`), and the runner enforces it: *"No simulated
progress: only `ctx.emit()` from the task produces progress"*
(`main/ldr/runner.js:28`, forwarded at `:266-290`). Strategies emit a `stage`
string and named events with a payload; there is no guaranteed numeric fraction
or denominator. The existing dashboard does render a determinate bar from
`agent.progress` (`renderer/deep-research.js:516-526`), but that field is a
different engine's contract. Copying it into LDR and deriving a percent from
elapsed time, event count, or engine count would be a fabricated number.

**Action:**
- Show progress as **stage word + real counts** — `stage` string from the run
  snapshot (`main/ldr/runner.js:222-223`), plus reported findings
  (`run.findings`, `:271-275`), and the `counters` broadcast in every event
  (`:281-287`). All of these are values the main process actually reported.
- Use an **indeterminate** activity dot/line while active, not a
  `role="progressbar"` with an invented `aria-valuenow`. Never animate a bar to
  "90%" and stall.
- Only render a percentage if a strategy explicitly emits a numeric `progress`
  field together with a documented total; otherwise omit it entirely.
- Elapsed time is honest because it is derived from a real timestamp: reuse
  `formatDuration` and the `createdAt`/`finishedAt`-based ticker from
  `renderer/deep-research.js:90-95, 774-789`. Stop the ticker at a terminal
  state; do not let it count past completion.
- Show zero as zero. Empty counters are information ("0 sources answered so
  far"), not a reason to hide the panel behind a spinner. Empty states are
  sentences, per `docs/ldr-integration.md:164-165`.

### H-3 — High — `retrying`, cancellation and failure vocabulary

The run state machine has six states: `queued, running, retrying, completed,
failed, cancelled` (`main/ldr/runner.js:38-49`). `retrying` is explicitly
non-terminal and counts as active (`:48`, `:327-333`), with a backoff gap of up
to 2 s (`:53-54, :102-106`). The Deep Research word maps have no `retrying`
entry (`renderer/deep-research.js:108-131`), so an LDR panel that reuses them
will render a raw code or "Working" through a silent retry — indistinguishable
from a hang.

**Action:**
- Extend the status word map with `retrying: 'Retrying'` and `queued: 'Queued'`,
  `completed: 'Complete'`, `failed: 'Failed'`, `cancelled: 'Cancelled'`.
  `retrying` gets a detail line: *"A source slowed down; trying again in a
  moment."* Its dot stays live (not terminal) so the user knows to wait.
- Treat only `completed / failed / cancelled` as terminal (`runner.js:49`) and
  show control buttons from the correct set: Cancel in `queued/running/retrying`;
  "Run again" / "Clear" in terminal states.
- Distinguish **operator pause/resume** from a run state: `pause()` and
  `resume()` broadcast events with `runId: null` (`runner.js:455-469`). If the
  panel surfaces these, present them as a queue-level banner ("New runs are
  paused") with a Resume control, not as a per-run status.

### H-4 — High — Subscriptions/digests vs. the existing notification system

FlipBook already has in-app discovery notifications: off by default, tied to
the library, appearing under "New since you last looked" with an unread count
(`renderer/discovery.js:918-948`), controlled by `notifications.enabled /
newerWork / gaps` and explicitly documented as app-only with "no desktop
banners, emails or system notifications" (`renderer/settings.js:1959-1984`).

LDR subscriptions are a different product: user-authored, recurring queries
that produce `digests` (`main/ldr/contracts.js:34-39, 58`), with their own
`EVENTS.digest` channel (`:55-59`). Reusing the word *notifications* or the
`notifications` badges/settings for them would conflate automatic library
discovery with scheduled user research and imply delivery that does not exist.

**Action:**
- Call them **Subscriptions** and **Digests** everywhere in the panel; never
  "notifications", "alerts", or "new notices".
- Do not feed LDR digests into the discovery unread count or badge, and do not
  add LDR switches under Settings → Discovery notifications.
- Each subscription row must show: the question, cadence, last run, next run,
  and **Run now** + **Edit** + **Remove** actions; each digest shows its run
  time and findings. State the delivery boundary once in the tab subtitle:
  *"Digests appear here only — nothing is emailed or sent to a device."*
- Empty state and errors must be sentences, not a spinner
  (`docs/ldr-integration.md:164-165`); see copy strings S3/S5.

### H-5 — High — Cancellation and partial results

Cancellation is cooperative and **preserves the findings reported before the
abort** (`main/ldr/runner.js:437-452`, and the same guarantee in the event
doc at `:18`). A cancelled run therefore has useful content. The Deep Research
panel already models the right confirmation — *"Results already verified are
kept"* (`renderer/deep-research.js:426-429`).

**Action:**
- Cancel button label: **Cancel run**. Confirmation must say what survives:
  *"Cancel this run? Findings already reported are kept; the rest stops."*
- After cancellation, render the run as terminal but keep its findings and a
  short note: *"Cancelled. Showing the N findings reported before you stopped
  it."* Never replace them with a blank panel or a spinner.
- Failed runs show the error sentence (H-6) plus any partial findings, with a
  **Run again** action. Distinguish failure from cancellation in both word and
  dot (`failed` vs `cancelled`); never colour alone
  (`docs/ldr-integration.md:164-165`).

### H-6 — High — Error copy from the closed code vocabulary

The bridge returns a closed code set: `invalid, not-found, blocked, offline,
rate-limited, cancelled, unavailable, error` (`main/ldr/contracts.js:90-100`),
and `describeError` produces `{ message, code }` (`main/ldr/runner.js:88-92`).
Raw codes leaking into the UI ("rate-limited", "unavailable") are jargon, and
the runner retries retryable codes once before failing (`:60, :321-336`) — the
user needs to know a retry already happened.

**Action:** map every code to a short sentence in the panel; use the main
process `message` only as a secondary detail line. Minimum map:
`invalid → "That question couldn't be read. Try a shorter one."`;
`blocked → "That source is outside the allowed egress scope."`;
`offline → "No network connection; the run did not reach its sources."`;
`rate-limited → "A source slowed down. The run retried once and stopped; try again shortly."`;
`unavailable → "No research provider is available right now."`;
`not-found → "Nothing matched that question."`;
`cancelled → "This run was stopped."`;
`error → "The run could not be completed."`
Use `toast(..., {kind:'error'})` for failed one-shot actions, matching the
app's convention (`renderer/quelle.js:102`, `renderer/settings.js:714`).

### M-7 — Medium — Six-tab information architecture

Group the tabs by user intent so the strip reads as a flow rather than a list.
Proposed order after the default-tab change (C-1):

| Tab | Job it does | First-timer sees | Empty state (sentence) |
| --- | --- | --- | --- |
| **Research** | Ask a question, watch a run, read the collection | Default landing; question field + recent runs | S1 |
| **Chat** | Multi-turn follow-up with accumulated context | "Continue a thread or start one" | "No conversations yet. Ask a follow-up question to start a thread." |
| **Subscriptions** | Recurring questions and their digests | Scheduled research, not notifications | S3 |
| **Engines** | Source catalogue, keys, enable/disable, egress hints | Secondary; reachable from Research note | "No sources are enabled. Local documents still work; enable a web source for broader results." |
| **Analytics** | Cost, usage, latency, source health | Secondary; explanation of what is measured | "No runs yet — usage and source health appear after the first run." |
| **Settings** | Egress scope, provider, encryption, REST/MCP opt-in | Secondary; advanced | n/a (form, not a collection) |

Draw a hard boundary between **Engines** and **Settings**: Engines owns the
source list, keys and per-source switching; Settings owns egress scope,
provider/model, encrypted store, and the opt-in REST API/MCP toggles. Duplicating
source or provider controls across both tabs is the main IA risk.

### M-8 — Medium — Consistency with the Deep Research dashboard

Keep the view primitives the app already enforces
(`renderer/deep-research.js:9-16`):
- status as **word + dot**, never colour alone (`:108-131, 409-412`);
- empty states as sentences, not spinners (`:321-360`);
- relative time and duration via `when()` / `formatDuration()` (`:90-106`);
- safe external links through `discovery.openExternal` / `noopener`
  (`:287-296`);
- disclosure notes that explain where numbers come from (`:350, 641-645,
  692-705`).

Intentionally differ where the products differ: LDR is **not** bound to the
open document (query-driven via `normalizeQuery`), so drop `activeBookId()`
gating and the injected Discover start button; there is no single "session" to
watch — there is a run queue with up to six concurrent workers and 30 persisted
runs (`main/ldr/runner.js:51, 119`). Offer a recent-runs list instead of one
session view, and let several runs be active at once.

### M-9 — Medium — Result honesty in the collection

Mirror the dashboard's result structure: a collection separated from a
"Not included / Failed sources" disclosure with reasons
(`renderer/deep-research.js:622-731`). For LDR, sources that returned `[]` or
failed set `ctx.log` rather than throwing (`docs/ldr-integration.md:96-98`), so
show them with their reason rather than silently dropping them. Tag any
model-written summary exactly as the dashboard does — *"Written by … from the
reported findings. Read it as a summary, not as a finding."*
(`renderer/deep-research.js:641-645`). Never render a relevance/score that the
main process did not supply.

### L-10 — Low — Legibility details

Use `font-mono`/tabular figures for elapsed time and counters so ticking numbers
do not jitter (`renderer/tokens.css:39`, memory lesson from timer UIs). Respect
`prefers-reduced-motion` tokens (`renderer/tokens.css:267-283`) for the live
activity dot. Keep control hit areas at or above the app's sizing tokens
(`renderer/tokens.css:102-106`) and preserve the focus ring (`:167`).

---

## Five copy strings (drop-in)

| # | Category | Placement | Exact string |
| --- | --- | --- | --- |
| **S1** | Empty state | Research tab, no runs | "No research yet. Ask a question to search the sources you've enabled and build a summary you can check. The first run usually finishes in under a minute." |
| **S2** | Button | Active run, controls row | "Cancel run" — confirmation: "Cancel this run? Findings already reported are kept; the rest stops." |
| **S3** | Empty state | Subscriptions tab | "No subscriptions yet. A subscription re-runs a question on a schedule and keeps each result as a digest here. Nothing is emailed or sent to a device." |
| **S4** | Error (rate-limited) | Failed run detail | "A source slowed down. The run retried once and stopped. Try again in a little while." |
| **S5** | Error (blocked / egress) | Failed run detail or toast | "That source is outside the current egress scope. Check the scope under Settings, then run it again." |

Voice: calm, plain, specific about what happened and what the user can do —
matching `renderer/settings.js:1979-1983` and the dashboard's notes. Avoid "Oops",
"Something went wrong", exclamation marks, and any promise of email/push.

---

## Follow-ups

- **LDR panel author** (`renderer/ldr/ldr.js`, parallel agent): apply C-1, C-2,
  H-3–H-6 and the five strings; this is a plan, not shipped code.
- **Orchestrator**: keep `Research` as the panel's default/primary tab in the
  registration entry even though the contract lists Engines first
  (`docs/ldr-integration.md:163-164`); no shared-file edit is needed for that.
- **accessibility-expert** (hand-off): verify status word+dot is announced and
  not colour-only, and that the indeterminate activity indicator has a correct
  accessible name without a fabricated `aria-valuenow`.
- **frontend-specialist** (hand-off): reuse the dashboard's `when()`,
  `formatDuration`, `openExternal` and `toast` helpers rather than reimplementing.

## Evidence

`docs/ldr-integration.md:9-13, 22-37, 115, 130-132, 159-165, 182-183`;
`main/ldr/contracts.js:34-39, 55-59, 90-100, 123-127`;
`main/ldr/runner.js:18, 28, 38-49, 51, 53-60, 88-106, 222-223, 266-290,
321-336, 437-469`;
`renderer/deep-research.js:9-16, 90-131, 239-243, 287-296, 321-360, 409-412,
426-429, 478-526, 622-731, 774-828`;
`renderer/tokens.css:39, 102-106, 167, 267-283`;
`renderer/discovery.js:918-948`; `renderer/settings.js:1959-1984`.
