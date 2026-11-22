# Deep Research: the autonomous research team

Deep Research turns the open paper into a research session run by a team of
specialised agents. One click launches them; they search the configured academic
sources at the same time, submit what they find into a shared workspace, verify
it against the source that issues each identifier, spawn extra agents for
directions nobody covered, and consolidate a collection you can check.

It is not a chat. There is no prompt, no conversation and no free-form answer
about "the literature". Every paper in the delivered collection has a source, a
provenance trail and a verification verdict, and everything that failed those
checks is listed with the reason it was left out.

The single rule the whole feature rests on:

> **A record is delivered only when it is verified or corroborated, and an
> estimate is never shown as a fact.** "Cites this paper" is a real citation
> edge. "Shares vocabulary with this paper" is Flipbook's inference and says so.
> The relevance percentage is labelled *Flipbook's estimated relevance scores,
> not scientific measurements*, and it travels in the engine payload rather than
> being written into the view.

---

## 1. The agents

Ten standing agents launch on every session. Each one has its own instructions,
its own tool permissions, its own budget, its own execution state and its own
output schema.

| Agent | What it does | Permissions |
| --- | --- | --- |
| **Paper Analysis** | Reads the extracted profile into structured fields and writes the search plan and subtopics. | model |
| **Semantic Discovery** | Rewrites the paper's idea in the vocabulary of adjacent fields and searches that. | model, sources |
| **Citation Network** | Forward and backward citation edges for the open paper, plus a year × venue cluster summary. Refuses to run on a paper with no identifier rather than guessing one. | citations |
| **arXiv Research** | Preprints, versions and work dated after the open paper. | arXiv |
| **Academic Databases** | OpenAlex, Semantic Scholar, Crossref, CORE, Europe PMC, PubMed, DOAJ, OpenAIRE, IEEE. Reports which answered. | database sources |
| **Archive Discovery** | Anna's Archive and the other configured catalogues, **metadata only**. Opt-in, as it is in Settings → Research. | archive |
| **Web Research** | Reads `citation_*` metadata from allowlisted academic pages that a source already reported, after checking that origin's `robots.txt`. It never follows a link a model produced. | web |
| **Technical Deep-Dive** | Follows the algorithms, architectures and datasets the paper names. | sources |
| **Research Gap** | Turns the limitations and future directions the paper states into targeted searches. A gap the paper does not state is not invented. | sources |
| **Verification** | Resolves identifiers, compares resolved titles and years, counts independent sources, rejects what it cannot substantiate. | identifier lookups |

**Spawned agents.** The orchestrator creates temporary agents when a direction is
uncovered: a subtopic the analysis named, a technique the paper leans on, an
agent's recommendation, or a stated gap that no searched direction addressed.
Each spawned agent is a real search agent — it claims its own queries, searches
its own sources and submits through the same workspace — not a card with a timer.
Spawning is capped (`dynamicAgents`, default 6; `maxAgents`, default 20).

## 2. Concurrency, budgets and failure

`main/research/agents/scheduler.js` is the only place that decides how many
things happen at once. Agents, verification waves and follow-up rounds are all
tasks in it.

| Guarantee | How |
| --- | --- |
| A real ceiling | Fixed worker slots. "Ten agents" means ten enqueued and `concurrency` running; the dashboard's active count is the scheduler's in-flight count. |
| Priority | Analysis first (others consume its plan), then citation/database/arXiv, then follow-ups, then verification. Stable FIFO inside a priority. |
| Timeouts | Each task is aborted through its own `AbortSignal`, so a fetch or a model call stops instead of being orphaned. |
| Retries | Retryable failures back off exponentially with full jitter, at most once per agent task. A terminal failure (bad key, invalid spec) is not retried. |
| Pacing | A per-key gate spaces calls to the same host or the model independently of the concurrency ceiling. A `429` pushes that key further out. |
| Pause / resume / cancel | Pause stops new work starting; running work is allowed to finish. Cancel aborts. Neither loses submitted findings. |
| Idle is honest | `idle()` waits for queued, running **and** waiting-to-retry tasks, so a wave cannot be reported finished between an attempt and its retry. |

Ceilings live in `contracts.js` and a caller may lower them but never raise them
past the ceiling: `concurrency` 8, `maxAgents` 32, `maxPapers` 400,
`maxRounds` 4, `timeBudgetMs` 15 min, `tokenBudget` 200k.

## 3. The workflow

1. Receive the open document and build its research profile from extracted text
   and resolved metadata. A document with no title or identifier stops here with
   an explained refusal, not an empty result.
2. Run Paper Analysis: deterministic extraction first, one schema-checked model
   call second. The model may add fields; it may not produce an identifier.
3. Record the stated limitations and future directions as **gaps**, quoted.
4. Launch the standing agents concurrently.
5. Each agent claims queries, searches, and submits records into the shared
   workspace with the query, source and URL that produced them.
6. Verify: each record is sent to the source that issues its identifier.
7. Spawn follow-ups for uncovered directions; run them concurrently.
8. Verify the new records; measure how many became verified.
9. Repeat while a round still adds verified papers.
10. Score, deduplicate, drop the unverifiable, and cut at the paper ceiling.
11. Write a grounded synthesis (or a counted one when no model is available).
12. Deliver the collection with categories, rejects, gaps, sources and stats.

**When it stops.** It does not stop at ten papers. It stops when a round adds
fewer than `diminishingReturns` newly verified papers (default 3), when the
round ceiling is reached, when the paper ceiling is reached, or when the time
budget expires. The result says which one, in `results.stats.stoppedBy`, and a
run stopped by time is marked `partial` while keeping everything it found.

## 4. Verification and honesty

| Band | Meaning | Enters the collection |
| --- | --- | --- |
| `verified` | A DOI, arXiv id or PMID resolved at a source that issues it, and the resolved title matches. | yes |
| `corroborated` | No identifier, but two or more independent sources agree on title and at least one of author/year. | yes |
| `unverified` | Neither of the above. Kept with provenance, listed under *Not included* with the reason. | no |

Rejection reasons are a closed set (`main/research/agents/contracts.js`):
`no-title`, `unresolved-identifier`, `metadata-conflict`, `single-source`,
`duplicate`, `not-relevant`, `above-limit`, plus the anchor itself. A network
failure during a lookup is recorded as `lookup-failed` and does **not** imply a
paper is fake.

What the engine will never do:

- invent a title, author, year, DOI, arXiv id, citation count or download link;
- present a model's suggestion as a record — model output is only ever a query
  or a summary of records already verified;
- hide a failed source: `results.sources.failed` lists every source that did not
  answer, with the shared failure vocabulary (`auth`, `blocked`, `timeout`, …).

## 5. The shared workspace

`main/research/agents/memory.js` owns the collection. It is append-only:

- a paper is keyed by the same canonical key the discovery engine uses, so a DOI
  and its preprint are one row;
- a second submission merges into **empty** fields only; the first non-empty
  value wins and both submissions are kept;
- a differing value becomes a conflict attributed to the agent that proposed it,
  never a silent overwrite;
- queries are de-duplicated, but a query another agent already ran is *reused*
  (its memoised results), not refused, so no agent is starved by overlap;
- gaps, recommendations, irrelevance flags and verification verdicts are events
  with an author and a timestamp.

There is no `updatePaper(key, patch)`. Agents submit; the workspace merges; the
orchestrator decides.

## 6. The dashboard

`renderer/deep-research.js` registers the **Deep Research** panel in the right
drawer and injects one `Start Deep Research` button into the Discover surface's
action row. It shows:

- the stage, the elapsed time and the stopping condition;
- counters: active, completed, queued and failed agents; sources searched;
  papers found; verified; duplicates removed; pages read; stated gaps;
- one card per agent with its live task, its own progress, its findings count,
  and Inspect / Stop / Retry where those actions are meaningful;
- findings per agent, with source links;
- the collection by category, each paper with its score, confidence band,
  sources and the three reasons that carried the most weight;
- *Not included*, with reasons; the stated gaps; which sources answered and
  which failed;
- previous sessions, which reopen with their results.

The dashboard computes nothing. Progress rises only when the engine reports a
step; a paused agent says *Paused*; a failed one says *Failed*. There are no
placeholder agents and no simulated timers.

## 7. Persistence

Sessions are written to `userData/research/deep-research.json`, atomically
(temp file, fsync, rename) with one generation of backup, keeping the newest 30
sessions. The file carries the session, every agent's state and contribution,
the verified collection, the queries, gaps, conflicts and an evidence snapshot
of the collected papers. Closing the panel, navigating away or quitting the app
does not end a session; reopening it restores everything and a resume picks up
from the saved state. A corrupt file is reported and replaced rather than
crashing the app.

## 8. Performance and security

- **SSRF.** Every request goes through the finder's HTTP client, which validates
  the URL scheme and host, resolves DNS before each redirect hop, refuses private
  addresses and caps bytes. The web agent adds its own policy on top: HTTPS only,
  no userinfo, no IP literals, no non-standard ports, and an allowlist of
  academic and repository domains.
- **robots.txt.** Before the web agent reads a page it reads that origin's
  `robots.txt`, once per host and through the same client, and evaluates it for
  the `*` group and Flipbook's own user-agent with the RFC 9309 rules (longest
  match, `Allow` wins a tie, `*`/`$` wildcards). A `Disallow` stops the request
  before it is made; the agent reports how many pages were skipped for that
  reason. A missing file is permission; an unreachable one is counted in
  `stats.robotsUnavailable` and does not silently drop a paper.
- **Model steering.** Paper text is fenced as untrusted data in every prompt, and
  the schema drops unknown keys. A prompt injection inside an abstract can
  change the words of a query; it cannot add a URL, a host, a tool or a paper.
- **Secrets.** Source keys are read from the same Keychain items the discovery
  service uses (`com.flipbook.research-discovery.<source>`). They never leave the
  main process and the renderer never receives a provider, client or key.
- **No shell.** Agents are JavaScript functions with a closed tool surface. No
  agent instruction, model output or paper text becomes a command.
- **Isolation.** A failed agent, a dead source and a cancelled wave are all
  partial states, never a failed session.

## 9. Measurements

Measured on the development machine (Apple Silicon) with an in-memory fake source
registry and no model — i.e. the engine's own overhead, not network latency:

| Measure | Result |
| --- | --- |
| 600 scheduler tasks, concurrency 8 | 93 ms total · 0.155 ms/task |
| single task round trip through the queue | 1.17 ms p50 |
| full session, 12 agents, 3 rounds, instant fake sources | 531 ms |
| session persistence (write + fsync + rename) | < 3 ms typical |

The number that matters for the product is the other one: a real session takes
tens of seconds to minutes, and that time is the sources. The engine adds
milliseconds, not seconds, and every agent is bounded independently.

## 10. Tests

```
npm test                                        # 30 engine + contract tests
npm run test:deep-research                      # the live-renderer dashboard
```

| File | Covers |
| --- | --- |
| `test/deep-research.test.js` | contracts and clamping, the scheduler's ceiling/priority/retry/timeout/pause/cancel, memory merge and conflicts, query reuse, the web allowlist and robots.txt policy, citation-metadata extraction, JSON recovery and schema repair, the model budget, verification bands and duplicate collapse, scoring reasons, session-store atomicity and corrupt-file recovery, and the full workflow: concurrent execution, follow-up spawning, cancel-keeps-partial, pause/resume, persistence and reopen. |
| `test/deep-research-ui.test.js` | the panel registers, a session renders real counters and agent cards, progress bars carry ARIA values, the rejected list and gaps are present, the disclosure travels with the payload, and the Start button is injected into the Discover action row. |

## 11. Limitations, stated plainly

- **A model is optional, not required.** Without a configured provider the agents
  still search, verify and deliver; only the plan, the alternative phrasings and
  the synthesis fall back to deterministic versions, and the panel says so.
- **Web research follows provenance.** There is no search-engine crawler. The web
  agent reads landing pages that a source already reported, which is safer and
  narrower than a generic crawl, and it honours each publisher's `robots.txt`
  rather than reading a page the site asked automated clients to leave alone.
- **Verification is per source.** A DOI that every endpoint fails to resolve
  during an outage stays `unverified`, with `lookup-failed` recorded. Waiting
  would be nicer; lying would be worse.
- **Corroboration counts sources, not copies.** Two databases indexing the same
  metadata are two sources by this rule. The band is named `corroborated` rather
  than `verified` so the distinction survives in the UI.
- **Archive access is catalogue metadata.** Nothing is downloaded by this
  feature, and the archive agent is off unless the archive sources are enabled in
  Settings → Research.
- **Synthesis is a summary.** When a model writes it, it is labelled with the
  model's name and reads only the verified collection. When it does not, the
  summary is counted facts.
- **Spawned agents are generic searchers.** They search a direction well; they
  do not get bespoke logic per topic, by design.
