# Batch 6 — `pk:` IPC Contract

**Status of this document:** binding interface contract for the `pk:` namespace.
**Authority:** `docs/personal-knowledge/CONTRACT.md` §0, §1, §4, §5, §6, §7 is the
interface lock. `main/pk/service.js` is read-only evidence of the facade method
names. Where the lock is silent, this document fixes a value and labels it
`CONTRACT-SET`; where the lock states a value, it is labeled `LOCKED` and must
not be reinterpreted here.

**Implementation status legend (parallel-swarm honesty rule):**

| Label | Meaning | Evidence |
|---|---|---|
| `IMPLEMENTED` | Read on disk while writing this document. | `main/pk/service.js` (228 lines) |
| `LOCKED` | Prescribed by `CONTRACT.md` / `PLAN.md`; module may not exist yet. | `CONTRACT.md` §4/§5/§6/§7 |
| `CONTRACT-SET` | Fixed by this document because the lock left it open. | this file |

At authoring time the only file under `main/pk/` present on disk was `service.js`.
`main/pk/ipc.js`, `main/pk/index.js`, `main/pk/contracts.js`, all engines,
the `pk` block in `preload.js` and the registration in `main/ipc.js` were **not
present**. Every channel below is therefore documented from the lock and the
facade, not from an inspected handler. No channel shape in this document should
be read as "already shipped".

---

## 1. Transport envelope and notation

### 1.1 One argument, one envelope

Every invoke channel takes **one** `params` object (`{}` when there are no
inputs). The IPC handler calls `service.<method>(params || {})`; the facade calls
`engine.<method>(params || {})`. Positional arguments are never split across
channels — this differs from `kintel:ipc.js`, which uses `(query, options)`, and
from `knowledge:ipc.js`, which uses `(id)` and `(query, limit)`.

```
request  := ipcRenderer.invoke('pk:<verb>', paramsObject)
success  := { ok: true,  ...namedPayload }
failure  := { ok: false, code: <ErrorCode>, message: <non-empty string> }
event    := { type: <EventType>, ts: <ISO-8601 string>, data: <object> }  // pk:event only
```

- `ok` is **always** present and boolean. A channel never resolves to a bare
  array, a bare scalar, `null`, or `undefined` (`LOCKED` — `CONTRACT.md` §0.8).
- The facade may wrap a raw engine value as `{ ok:true, data:<value> }`
  (`main/pk/service.js:99-103`). A renderer must therefore read the named keys
  documented below when present and fall back to `data`; it must not assume a
  raw value.
- `message` is mandatory on failure and is displayable text, never a stack.
- No field is ever `null` where "absent" is meant. Omit the key. `0`, `''` and
  `[]` are real values.

### 1.2 Type notation

| Notation | Meaning |
|---|---|
| `string`, `number`, `boolean` | JSON primitives |
| `T[]` | JSON array of `T` |
| `T?` | optional key; omit or `null` means absent |
| `NodeId` | `string` with one of the canonical graph prefixes from §0.3: `book:`, `paper:`, `concept:`, `author:`, `topic:`, `subtopic:`, `subject:`, `collection:`, `note:`, `highlight:`, `venue:` |
| `PkId` | `string` matching `pk:<kind>:<12 hex>` (`pkId(kind, seed)`, §1) |
| `Ref` | `string`: a `NodeId`, or a `pk:` id where the engine accepts one |
| `ISO` | ISO-8601 timestamp `string` |
| `Enum<NAME>` | one member of the `contracts.js` constant `NAME`; the renderer imports no constants and must not hardcode closed sets that this document leaves open |
| `Rect` | `{ x: number, y: number }` |
| `CAVEATS.x` | exact verbatim string from `contracts.CAVEATS[x]` (§1); rendered as-is |

Known enums (`LOCKED`, `CONTRACT.md` §1): `IDEA_STATUSES = [captured, exploring,
researching, validating, developing, on-hold, completed, archived]`;
`RECALL_STATES = [suggested, saved, dismissed, snoozed]`; `VERDICTS = [
directly-supported, supported-by-multiple, partially-supported, contradicted,
inferred, unverified, insufficient-evidence]`; `ORIGINS = [library, catalogue,
metadata, extracted, user, citation, ai, reading, taxonomy, derived,
research-lab]`; relationship-kind ids `explains, depends-on, contradicts,
extends, cites, applies-to, similar-to, derived-from, discovered-through,
related-to`. `NODE_KINDS`, `IDEA_PRIORITIES`, `TIMELINE_KINDS`,
`TIMELINE_ACTORS`, `PROJECT_STATUSES`, `GAP_KINDS`, `LIMITS` and `DEFAULTS` are
named in §1 but their members/values are **not enumerated in the lock** — treat
them as `Enum<NAME>` / engine-supplied numbers, never as invented literals.

`timeBasis` is `LOCKED` (§4) to exactly `external-discovery`, `user-encounter`,
`user-authored`. `granularity` is `CONTRACT-SET` to `day | week | month |
long-term | subject | project`, matching the six timeline modes named in §6.

---

## 2. Error-code registry

The failure shape is fixed: `{ ok:false, code, message }` (`LOCKED` — §0.8 and
task). This is a deliberate divergence from house style: `knowledge/ipc.js:55-61`
emits `error` and a generic `code:'error'`, and `kintel/ipc.js:53` emits
`reason:'handler-error'`. `pk:` uses **only** the seven codes below; `guard()`
normalises anything else to `internal` so the renderer has one closed set.

| Code | Meaning | Typical channels | Renderer treatment |
|---|---|---|---|
| `invalid` | Missing, wrong-typed, or out-of-range input; disallowed URL; unknown enum member. | any channel with params; `graph:link`, `ideas:save`, `evidence:record` | Show `message` beside the field; do not retry unchanged. |
| `not-found` | Named id does not exist in the shared store or upstream service. | `*:get`, `graph:inspect`, `graph:unlink`, `evidence:trace`, `projects:report` | Show "no longer available"; refresh the list. |
| `unavailable` | Engine did not construct or has no method. Produced by `main/pk/service.js:92-97` when `engines[name]` is null. | any engine-backed channel | Disable that tile for the session; `pk:status.features` tells which. Never present as zero results. |
| `rate-limited` | An upstream catalogue/provider refused a call for pacing. | `graph:snapshot`, `gaps:refresh`, `connections:refresh`, `assistant:ask`, `evidence:verify` | Show a retry-later state; do not spin. |
| `no-provider` | No configured AI provider, or consent not granted. | `assistant:ask`, `ideas:suggest`, `graph:suggest`, `connections:explain`, `gaps:refresh` when AI-backed | Show the provider/setup surface; answer is never fabricated locally. |
| `no-evidence` | A claim, link, connection or answer would have no grounding. | `graph:link`, `ideas:connect`, `evidence:record`, `assistant:ask`, `graph:confirm` | Show `CAVEATS.evidence`; never render as verified. |
| `internal` | Unexpected throw; guard/facade last resort. `main/pk/service.js:103-109` maps engine throws here. | any channel | Log with correlation id; show generic failure text, not a stack. |

**Normalisation rule (`CONTRACT-SET`):** if a lower layer supplies a code outside
this table (including `error`, `handler-error`, `service-unavailable`,
`EACCES`), the bridge rewrites it to `internal` and preserves the original text
in `message`. An engine may legitimately return a *more specific* code from the
table; it may not invent a new one.

---

## 3. Channel catalog — all 57 channels from `CONTRACT.md` §7

Columns: **Params** are the exact keys and types of the single `params` object;
**Success** names the payload keys (detailed object shapes in §5); **Failure** is
always `{ok:false,code,message}` and the cell lists the codes that can arise;
**Delegates** is facade method → engine method (or service, for `status`);
**Consumer** is the renderer module from §6 (`L` = locked responsibility, `I` =
inferred from the dashboard/core responsibility because §6 defines no dedicated
view).

### 3.1 Bootstrap (2)

| Channel | Params | Success | Failure codes | Delegates | Renderer view |
|---|---|---|---|---|---|
| `pk:status` | `{}` (keys ignored) | `{ok:true, version:6, namespace:'pk', localFirst:true, features:object, failures:object, counts:object, caveats:object, limits:object}` | `internal` | `service.status()` → direct (`main/pk/service.js:112-136`), no engine | `pk-core.js` (I), `dashboard.js` (I) |
| `pk:dashboard` | `{ tiles?: string[] }` — members of `FEATURES`; default all ten | `{ok:true, dashboard:{graph,profile,ideas,timeline,assistant,recall,projects,evidence,gaps,connections}, generatedAt:ISO, caveats:object}` | `unavailable`, `internal` | `service.dashboard` → `dashboard.get` | `dashboard.js` (L) |

### 3.2 Graph (12)

| Channel | Params | Success | Failure codes | Delegates | Renderer view |
|---|---|---|---|---|---|
| `pk:graph:snapshot` | `{ root?:NodeId, depth?:number, kinds?:NODE_KINDS[], focus?:NodeId[], limit?:number }` — passed through to `services.graph.snapshot` | `{ok:true, view:'personal', nodes:GraphNode[], edges:GraphEdge[], caveats:{graph:string}, provenanceLegend:object, truncated:boolean}` plus the underlying snapshot's own keys (`LOCKED` §4) | `invalid`, `not-found`, `rate-limited`, `unavailable`, `internal` | `service.graphSnapshot` → `graph.snapshot` | `graph-view.js` (L), `dashboard.js` (I) |
| `pk:graph:expand` | `{ node:NodeId, depth?:number, kinds?:NODE_KINDS[], limit?:number }` | `{ok:true, root:NodeId, nodes:GraphNode[], edges:GraphEdge[], truncated:boolean}` | `invalid`, `not-found`, `unavailable`, `internal` | `service.graphExpand` → `graph.expand` | `graph-view.js` (L) |
| `pk:graph:inspect` | `{ node:NodeId }` | `{ok:true, node:GraphNode, neighbors:GraphNode[], edges:GraphEdge[], provenance:object[]}` | `invalid`, `not-found`, `unavailable`, `internal` | `service.graphInspect` → `graph.inspect` | `graph-view.js` (L) |
| `pk:graph:search` | `{ query:string, limit?:number, kinds?:NODE_KINDS[] }` | `{ok:true, query:string, results:GraphNode[], truncated:boolean}` | `invalid`, `unavailable`, `internal` | `service.graphSearch` → `graph.search` | `graph-view.js` (L) |
| `pk:graph:link` | `{ from:NodeId, to:NodeId, kind:Enum<RELATIONSHIP_KINDS>, origin:Enum<ORIGINS>, evidence:string, strength?:number, actor?:string }` — `strength` in `[0,1]`; `evidence` non-empty | `{ok:true, edge:GraphEdge, history:HistoryEntry}` | `invalid`, `not-found`, `no-evidence`, `unavailable`, `internal` | `service.graphLink` → `graph.link` | `graph-view.js` (L) |
| `pk:graph:suggest` | `{ subject:NodeId, limit?:number }` | `{ok:true, suggestions:Suggestion[], caveat:string, provider?:string, model?:string}` — every suggestion `origin:'ai'`, `verdict:'inferred'` | `invalid`, `not-found`, `no-provider`, `no-evidence`, `unavailable`, `internal` | `service.graphSuggest` → `graph.suggest` | `graph-view.js` (L) |
| `pk:graph:confirm` | `{ suggestionId:PkId|string }` — identifier only, never a suggestion object | `{ok:true, edge:GraphEdge, confirmed:true, reversible:true, history:HistoryEntry}` | `invalid`, `not-found`, `no-evidence`, `unavailable`, `internal` | `service.graphConfirm` → `graph.confirm` | `graph-view.js` (L) |
| `pk:graph:unlink` | `{ edgeId:string }` | `{ok:true, edgeId:string, removed:true, history:HistoryEntry}` | `invalid`, `not-found`, `unavailable`, `internal` | `service.graphUnlink` → `graph.unlink` | `graph-view.js` (L) |
| `pk:graph:history` | `{ node?:NodeId, limit?:number }` | `{ok:true, history:HistoryEntry[], truncated:boolean}` | `invalid`, `unavailable`, `internal` | `service.graphHistory` → `graph.history` | `graph-view.js` (L) |
| `pk:graph:clusters` | `{ limit?:number, minSize?:number }` | `{ok:true, clusters:Cluster[], truncated:boolean}` | `invalid`, `unavailable`, `internal` | `service.graphClusters` → `graph.clusters` | `graph-view.js` (L) |
| `pk:graph:layout` | `{ name?:string }` — no `name` lists all | `{ok:true, layouts:[{id,name,positions:Record<NodeId,Rect>,created_at:ISO}]}` | `invalid`, `not-found`, `unavailable`, `internal` | `service.graphLayout` → `graph.layouts` | `graph-view.js` (L) |
| `pk:graph:layout:save` | `{ name:string, positions:Record<NodeId,Rect> }` — ids only, no node objects | `{ok:true, layout:{id,name,positions,created_at}}` | `invalid`, `unavailable`, `internal` | `service.graphLayoutSave` → `graph.saveLayout` | `graph-view.js` (L) |

`graph.link/suggest/confirm/unlink` delegate to the existing graph service so
rows land in `graph_edges`, and each appends a `pk_graph_history` row naming
actor, origin and evidence (`LOCKED` §4). No `pk:` channel creates a second
graph.

### 3.3 Profile (5)

| Channel | Params | Success | Failure codes | Delegates | Renderer view |
|---|---|---|---|---|---|
| `pk:profile:get` | `{}` | `{ok:true, profile:{mainInterests,emergingInterests,disciplines,depth,relatedDisciplines,progress,unexplored,themes,explanations,lastUpdated}, caveat:string, editable:true}` (`LOCKED` §4) | `unavailable`, `internal` | `service.profileGet` → `profile.get` | `profile-view.js` (L) |
| `pk:profile:refresh` | `{}` | `{ok:true, profile:Profile, refreshedAt:ISO, caveat:string}` | `rate-limited`, `no-provider`, `unavailable`, `internal` | `service.profileRefresh` → `profile.refresh` | `profile-view.js` (L) |
| `pk:profile:edit` | `{ key:string, value:string\|string[]\|object, rationale?:string, origin?:'user' }` | `{ok:true, entry:{key,value,rationale,origin:'user',explicitly_edited:1,updated_at:ISO}, caveat:string}` — `explicitly_edited=1` is `LOCKED` §4 | `invalid`, `not-found`, `unavailable`, `internal` | `service.profileEdit` → `profile.edit` | `profile-view.js` (L) |
| `pk:profile:exclude` | `{ subject:string, excluded:boolean }` | `{ok:true, subject:string, excluded:boolean, signals:Signal[]}` | `invalid`, `not-found`, `unavailable`, `internal` | `service.profileExclude` → `profile.exclude` | `profile-view.js` (L) |
| `pk:profile:signals` | `{ limit?:number }` | `{ok:true, signals:Signal[], truncated:boolean, caveat:string}` | `invalid`, `unavailable`, `internal` | `service.profileSignals` → `profile.signals` | `profile-view.js` (L) |

`Profile` never contains a sensitive personal attribute (`LOCKED` §0.11);
`explanations` names the signals behind each inferred interest (§4 "why").

### 3.4 Ideas (6)

| Channel | Params | Success | Failure codes | Delegates | Renderer view |
|---|---|---|---|---|---|
| `pk:ideas:list` | `{ status?:Enum<IDEA_STATUSES>, tag?:string, limit?:number }` | `{ok:true, ideas:Idea[], total:number, truncated:boolean}` | `invalid`, `unavailable`, `internal` | `service.ideasList` → `ideas.list` | `ideas-view.js` (L) |
| `pk:ideas:get` | `{ id:PkId }` | `{ok:true, idea:Idea}` | `invalid`, `not-found`, `unavailable`, `internal` | `service.ideasGet` → `ideas.get` | `ideas-view.js` (L) |
| `pk:ideas:save` | `{ id?:PkId, title:string, description?:string, tags?:string[], status?:Enum<IDEA_STATUSES>, priority?:Enum<IDEA_PRIORITIES>, evidence?:string[], sourceLinks?:string[], applications?:string[], nextSteps?:string[], origin?:Enum<ORIGINS>, bookId?:string }` — whitelisted only; `bookId` is an id string, not a book object | `{ok:true, idea:Idea, created:boolean}` | `invalid`, `not-found`, `unavailable`, `internal` | `service.ideasSave` → `ideas.save` | `ideas-view.js` (L) |
| `pk:ideas:remove` | `{ id:PkId }` | `{ok:true, id:PkId, removed:true}` | `invalid`, `not-found`, `unavailable`, `internal` | `service.ideasRemove` → `ideas.remove` | `ideas-view.js` (L) |
| `pk:ideas:connect` | `{ from:PkId, to:PkId\|NodeId, kind:Enum<RELATIONSHIP_KINDS>, origin:Enum<ORIGINS>, evidence:string, strength?:number }` | `{ok:true, link:{from_id,to_id,kind,strength,evidence,origin}}` | `invalid`, `not-found`, `no-evidence`, `unavailable`, `internal` | `service.ideasConnect` → `ideas.connect` | `ideas-view.js` (L) |
| `pk:ideas:suggest` | `{ id:PkId, limit?:number }` | `{ok:true, suggestions:Suggestion[], caveat:string, provider?:string, model?:string}` | `invalid`, `not-found`, `no-provider`, `no-evidence`, `unavailable`, `internal` | `service.ideasSuggest` → `ideas.suggest` | `ideas-view.js` (L) |

AI suggestions never overwrite the original idea text (`LOCKED` §4).

### 3.5 Timeline (2)

| Channel | Params | Success | Failure codes | Delegates | Renderer view |
|---|---|---|---|---|---|
| `pk:timeline:get` | `{ granularity:'day'\|'week'\|'month'\|'long-term'\|'subject'\|'project', subject?:string, project?:PkId, from?:ISO, to?:ISO }` — first five keys are `LOCKED` §4 | `{ok:true, granularity, events:TimelineEvent[], buckets:[{key,count,from,to}], caveat:string}` | `invalid`, `not-found`, `unavailable`, `internal` | `service.timelineGet` → `timeline.get` | `timeline-view.js` (L) |
| `pk:timeline:point` | `{ at?:ISO, granularity?:'day'\|'week'\|'month'\|'long-term'\|'subject'\|'project' }` | `{ok:true, point:{ts,kind,label,detail,timeBasis}, events:TimelineEvent[]}` | `invalid`, `not-found`, `unavailable`, `internal` | `service.timelinePoint` → `timeline.point` | `timeline-view.js` (L) |

Every event carries `actor` and `timeBasis` (`LOCKED` §4) so an external
publication date is never shown as the moment the reader encountered it.

### 3.6 Assistant (4)

| Channel | Params | Success | Failure codes | Delegates | Renderer view |
|---|---|---|---|---|---|
| `pk:assistant:ask` | `{ question:string, conversationId?:string }` (`LOCKED` §4) | `{ok:true, answer:string, sources:Source[], followUps:string[], conversationId:string, caveat:string, provider?:string, model?:string}` (`LOCKED` §4 + metadata keys `CONTRACT-SET`) | `invalid`, `not-found`, `rate-limited`, `no-provider`, `no-evidence`, `unavailable`, `internal` | `service.assistantAsk` → `assistant.ask` | `assistant-view.js` (L) |
| `pk:assistant:history` | `{ conversationId:string, limit?:number }` | `{ok:true, conversationId:string, messages:Message[], truncated:boolean}` | `invalid`, `not-found`, `unavailable`, `internal` | `service.assistantHistory` → `assistant.history` | `assistant-view.js` (L) |
| `pk:assistant:conversations` | `{ limit?:number }` | `{ok:true, conversations:[{id,title,created_at,updated_at}], truncated:boolean}` | `invalid`, `unavailable`, `internal` | `service.assistantConversations` → `assistant.conversations` | `assistant-view.js` (L) |
| `pk:assistant:clear` | `{ conversationId:string }` | `{ok:true, conversationId:string, cleared:true}` | `invalid`, `not-found`, `unavailable`, `internal` | `service.assistantClear` → `assistant.clear` | `assistant-view.js` (L) |

With no grounded source, `answer` states that explicitly and `sources` is `[]`
(`LOCKED` §4). `provider`/`model` are recorded on each stored message (§0.5).

### 3.7 Recall (5)

| Channel | Params | Success | Failure codes | Delegates | Renderer view |
|---|---|---|---|---|---|
| `pk:recall:list` | `{ limit?:number, state?:Enum<RECALL_STATES> }` | `{ok:true, items:RecallItem[], caveat:string, truncated:boolean}` | `invalid`, `unavailable`, `internal` | `service.recallList` → `recall.list` | `recall-view.js` (L) |
| `pk:recall:dismiss` | `{ id:PkId }` | `{ok:true, item:RecallItem}` — `state:'dismissed'` | `invalid`, `not-found`, `unavailable`, `internal` | `service.recallDismiss` → `recall.dismiss` | `recall-view.js` (L) |
| `pk:recall:snooze` | `{ id:PkId, until:ISO }` | `{ok:true, item:RecallItem}` — `state:'snoozed'` | `invalid`, `not-found`, `unavailable`, `internal` | `service.recallSnooze` → `recall.snooze` | `recall-view.js` (L) |
| `pk:recall:save` | `{ id?:PkId, ref:Ref, reason:string, score?:number }` | `{ok:true, item:RecallItem}` — `state:'saved'` | `invalid`, `not-found`, `no-evidence`, `unavailable`, `internal` | `service.recallSave` → `recall.save` | `recall-view.js` (L) |
| `pk:recall:settings` | `{ patch?:{ frequency?:string, [key:string]:unknown } }` — no `patch` reads, `patch` writes | `{ok:true, settings:{frequency:string, [key:string]:unknown}, caveat:string}` | `invalid`, `unavailable`, `internal` | `service.recallSettings` → `recall.settings` | `recall-view.js` (L); host settings (I) |

Only items with a relevance reason and a caveat are returned (`LOCKED` §4);
a dismissed or snoozed item is not re-suggested for the decided window.

### 3.8 Projects (6)

| Channel | Params | Success | Failure codes | Delegates | Renderer view |
|---|---|---|---|---|---|
| `pk:projects:list` | `{ status?:Enum<PROJECT_STATUSES>, limit?:number }` | `{ok:true, projects:Project[], total:number, truncated:boolean}` | `invalid`, `unavailable`, `internal` | `service.projectsList` → `projects.list` | `projects-view.js` (L) |
| `pk:projects:get` | `{ id:PkId }` | `{ok:true, project:Project, refs:ProjectRef[]}` | `invalid`, `not-found`, `unavailable`, `internal` | `service.projectsGet` → `projects.get` | `projects-view.js` (L) |
| `pk:projects:save` | `{ id?:PkId, title:string, description?:string, status?:Enum<PROJECT_STATUSES>, questions?:string[], refs?:Ref[], tasks?:object[], milestones?:object[] }` — references only, no document copies | `{ok:true, project:Project, created:boolean}` | `invalid`, `not-found`, `unavailable`, `internal` | `service.projectsSave` → `projects.save` | `projects-view.js` (L) |
| `pk:projects:remove` | `{ id:PkId }` | `{ok:true, id:PkId, removed:true}` | `invalid`, `not-found`, `unavailable`, `internal` | `service.projectsRemove` → `projects.remove` | `projects-view.js` (L) |
| `pk:projects:link` | `{ projectId:PkId, refId:Ref, refKind:string }` | `{ok:true, ref:ProjectRef}` | `invalid`, `not-found`, `unavailable`, `internal` | `service.projectsLink` → `projects.link` | `projects-view.js` (L) |
| `pk:projects:report` | `{ id:PkId }` | `{ok:true, report:{project,progress:number,tasks,milestones,refs,caveat:string}}` | `invalid`, `not-found`, `unavailable`, `internal` | `service.projectsReport` → `projects.report` | `projects-view.js` (L) |

A document can belong to many projects without copies (`LOCKED` §4);
`pk_project_refs` stores ids only.

### 3.9 Evidence (4)

| Channel | Params | Success | Failure codes | Delegates | Renderer view |
|---|---|---|---|---|---|
| `pk:evidence:record` | `{ claimId?:PkId, text:string, verdict?:Enum<VERDICTS>, classification?:Enum<VERDICTS>, sourceRef:Ref, quote:string, page?:string\|number, publishedAt?:string, author?:string, kind?:string, url?:string, evidenceKind?:string, rationale?:string }` — exact passage/page/date/author from one source; `quote` non-empty | `{ok:true, claim:Claim, evidence:EvidenceRow}` | `invalid`, `not-found`, `no-evidence`, `unavailable`, `internal` | `service.evidenceRecord` → `evidence.record` | `evidence-view.js` (L) |
| `pk:evidence:claims` | `{ subject?:Ref, verdict?:Enum<VERDICTS>, limit?:number }` | `{ok:true, claims:Claim[], total:number, truncated:boolean}` | `invalid`, `unavailable`, `internal` | `service.evidenceClaims` → `evidence.claims` | `evidence-view.js` (L) |
| `pk:evidence:trace` | `{ claimId:PkId }` | `{ok:true, trace:{claim:Claim, evidence:EvidenceRow[], sources:object[]}, caveat:string}` | `invalid`, `not-found`, `no-evidence`, `unavailable`, `internal` | `service.evidenceTrace` → `evidence.trace` | `evidence-view.js` (L) |
| `pk:evidence:verify` | `{ claimId:PkId }` | `{ok:true, verification:{verdict, rationale, evidence, source, provider, model}, caveat:string}` | `invalid`, `not-found`, `rate-limited`, `no-provider`, `no-evidence`, `unavailable`, `internal` | `service.evidenceVerify` → `evidence.verify` (delegates to research-lab verification) | `evidence-view.js` (L) |

`classification` is one of `VERDICTS` (`LOCKED` §4). `verify` delegates to
research-lab; pk does not build a second verifier.

### 3.10 Gaps (2)

| Channel | Params | Success | Failure codes | Delegates | Renderer view |
|---|---|---|---|---|---|
| `pk:gaps:list` | `{ kind?:'library-gap'\|'knowledge-gap'\|Enum<GAP_KINDS>, subject?:string, limit?:number }` | `{ok:true, gaps:Gap[], caveat:string}` — `caveat === CAVEATS.gap` (`LOCKED` §4) | `invalid`, `unavailable`, `internal` | `service.gapsList` → `gaps.list` | `gaps-view.js` (L) |
| `pk:gaps:refresh` | `{ subject?:string }` | `{ok:true, gaps:Gap[], refreshedAt:ISO, caveat:string}` | `invalid`, `rate-limited`, `no-provider`, `unavailable`, `internal` | `service.gapsRefresh` → `gaps.refresh` | `gaps-view.js` (L) |

`library-gap` (not in the library) and `knowledge-gap` (in the library but not
understood) are distinct kinds (`LOCKED` §4). Absence in the library is not
evidence of ignorance — the caveat is always present and displayed verbatim
(§0.10).

### 3.11 Connections (3)

| Channel | Params | Success | Failure codes | Delegates | Renderer view |
|---|---|---|---|---|---|
| `pk:connections:list` | `{ limit?:number, minScore?:number }` | `{ok:true, connections:Connection[], caveat:string}` | `invalid`, `unavailable`, `internal` | `service.connectionsList` → `connections.list` | `connections-view.js` (L) |
| `pk:connections:refresh` | `{}` | `{ok:true, connections:Connection[], refreshedAt:ISO, caveat:string}` | `rate-limited`, `no-provider`, `no-evidence`, `unavailable`, `internal` | `service.connectionsRefresh` → `connections.refresh` | `connections-view.js` (L) |
| `pk:connections:explain` | `{ id:PkId }` | `{ok:true, explanation:{principle,evidence,references,verdict,score,confidence}, caveat:string}` | `invalid`, `not-found`, `rate-limited`, `no-provider`, `no-evidence`, `unavailable`, `internal` | `service.connectionsExplain` → `connections.explain` | `connections-view.js` (L) |

Only connections with an explicit shared principle and ≥1 source reference are
returned; unverified ones carry `verdict:'inferred'` (`LOCKED` §4).

### 3.12 Privacy (5)

No dedicated privacy view is defined in §6; these are consumed by the shared
core and the host settings surface (`I`).

| Channel | Params | Success | Failure codes | Delegates | Renderer view |
|---|---|---|---|---|---|
| `pk:privacy:settings` | `{}` | `{ok:true, settings:{localFirst:true, [key:string]:unknown}, caveat:string}` — `caveat === CAVEATS.privacy` | `unavailable`, `internal` | `service.privacySettings` → `privacy.settings` | `pk-core.js` (I), host settings (I) |
| `pk:privacy:update` | `{ patch:{ [key:string]:unknown } }` | `{ok:true, settings:{...}, caveat:string}` | `invalid`, `unavailable`, `internal` | `service.privacyUpdate` → `privacy.update` | `pk-core.js` (I), host settings (I) |
| `pk:privacy:export` | `{ format?:'json' }` | `{ok:true, format:'json', document?:object, path?:string, exportedAt:ISO, caveat:string}` — `path`, when present, is app-owned; renderer never chooses it | `invalid`, `unavailable`, `internal` | `service.privacyExport` → `privacy.export` | `pk-core.js` (I), host settings (I) |
| `pk:privacy:clear` | `{ scope:'all'\|'ideas'\|'profile'\|'assistant'\|'recall'\|'evidence'\|'connections'\|'timeline'\|'projects'\|'gaps'\|'graph-history' }` | `{ok:true, scope:string, cleared:string[], caveat:string}` | `invalid`, `unavailable`, `internal` | `service.privacyClear` → `privacy.clear` | `pk-core.js` (I), host settings (I) |
| `pk:privacy:audit` | `{ limit?:number }` | `{ok:true, entries:[{id,ts,actor,action,ref,detail}], truncated:boolean, caveat:string}` | `invalid`, `unavailable`, `internal` | `service.privacyAudit` → `privacy.audit` | `pk-core.js` (I), host settings (I) |

### 3.13 Background work (1)

| Channel | Params | Success | Failure codes | Delegates | Renderer view |
|---|---|---|---|---|---|
| `pk:jobs:status` | `{ kind?:string }` | `{ok:true, jobs:[{id,kind,state,payload,result,created_at,updated_at}], counts:object}` | `invalid`, `unavailable`, `internal` | `service.jobsStatus` → `background.status` | `pk-core.js` (I), `dashboard.js` (I) |

**No other channel exists.** Engines `privacy` has no `pk:privacy:*` beyond the
five above, `background` exposes only status to the renderer (`enqueue`, `drain`,
`stop` stay main-internal). Telemetry is deliberately not exposed to the
renderer; it is reported through `reports/pk-telemetry.md` (PLAN §3 agent 31).

---

## 4. Request / response examples — the 12 critical channels

Placeholders `"<CAVEATS.x>"` stand for the exact verbatim string exported by
`contracts.CAVEATS[x]`; they are **not** invented copy. `pk:` ids show the
`pk:<kind>:<12 hex>` shape. Every response below is the resolved value of
`ipcRenderer.invoke(...)`; no `try/catch` is needed in the renderer.

### 4.1 `pk:graph:snapshot`

Request (preload: `window.flipbook.pk.graph.snapshot(params)`):

```json
{ "root": "book:4f1a", "depth": 2, "kinds": ["concept", "topic"], "limit": 300 }
```

Success:

```json
{
  "ok": true,
  "view": "personal",
  "nodes": [
    { "id": "book:4f1a", "kind": "book", "label": "The Structure of Scientific Revolutions" },
    { "id": "concept:c-42", "kind": "concept", "label": "paradigm shift", "origin": "extracted" }
  ],
  "edges": [
    { "id": "e-771", "from": "book:4f1a", "to": "concept:c-42", "kind": "explains", "strength": 0.72, "origin": "extracted", "evidence": "pk_evidence:ev-18" }
  ],
  "provenanceLegend": { "library": "from your library", "extracted": "from page text", "ai": "suggestion — not verified" },
  "caveats": { "graph": "<CAVEATS.graph>" },
  "truncated": false
}
```

Failure:

```json
{ "ok": false, "code": "unavailable", "message": "The graph feature is not available in this build." }
```

### 4.2 `pk:graph:expand`

Request:

```json
{ "node": "concept:c-42", "depth": 1, "kinds": ["paper", "author"], "limit": 80 }
```

Success:

```json
{
  "ok": true,
  "root": "concept:c-42",
  "nodes": [
    { "id": "paper:p-9", "kind": "paper", "label": "On the structure of scientific revolutions", "origin": "catalogue" },
    { "id": "author:a-7", "kind": "author", "label": "Thomas S. Kuhn", "origin": "metadata" }
  ],
  "edges": [
    { "id": "e-772", "from": "paper:p-9", "to": "concept:c-42", "kind": "cites", "strength": 1, "origin": "citation", "evidence": "bibliography of paper:p-9" }
  ],
  "truncated": false
}
```

Failure:

```json
{ "ok": false, "code": "not-found", "message": "No graph node named concept:c-42 exists." }
```

### 4.3 `pk:graph:link`

Request:

```json
{
  "from": "concept:c-42",
  "to": "concept:c-77",
  "kind": "extends",
  "origin": "ai",
  "evidence": "Both appear in the same paragraph of book:4f1a, p. 112.",
  "strength": 0.64,
  "actor": "user"
}
```

Success:

```json
{
  "ok": true,
  "edge": {
    "id": "e-773",
    "from": "concept:c-42",
    "to": "concept:c-77",
    "kind": "extends",
    "strength": 0.64,
    "origin": "ai",
    "verdict": "inferred",
    "evidence": "Both appear in the same paragraph of book:4f1a, p. 112."
  },
  "history": { "id": "pk:history:1a2b3c4d5e6f", "ts": "2026-11-26T10:15:00.000Z", "action": "link", "node_id": "concept:c-42", "edge_id": "e-773", "origin": "ai", "actor": "user" }
}
```

Failure (missing grounding — inferred links are never free-floating):

```json
{ "ok": false, "code": "no-evidence", "message": "A link needs a passage or reference that supports it." }
```

### 4.4 `pk:profile:get`

Request: `{}`

Success (`LOCKED` §4 shape):

```json
{
  "ok": true,
  "profile": {
    "mainInterests": ["epistemology", "complex systems"],
    "emergingInterests": ["historiography of science"],
    "disciplines": ["philosophy of science"],
    "depth": { "epistemology": "advanced" },
    "relatedDisciplines": ["sociology of knowledge"],
    "progress": { "epistemology": { "seen": 6, "cited": 3 } },
    "unexplored": ["philosophy of technology"],
    "themes": ["paradigm shifts", "incommensurability"],
    "explanations": [
      { "interest": "epistemology", "why": "Named in 6 library subjects and 3 highlights.", "signals": ["subject:epistemology", "highlight:h-12"] }
    ],
    "lastUpdated": "2026-11-26T09:00:00.000Z"
  },
  "caveat": "<CAVEATS.profile>",
  "editable": true
}
```

Failure:

```json
{ "ok": false, "code": "unavailable", "message": "The profile feature is not available in this build." }
```

### 4.5 `pk:profile:edit`

Request:

```json
{
  "key": "mainInterests",
  "value": ["epistemology", "complex systems", "information theory"],
  "rationale": "Added after reading Shannon's paper.",
  "origin": "user"
}
```

Success:

```json
{
  "ok": true,
  "entry": {
    "key": "mainInterests",
    "value": ["epistemology", "complex systems", "information theory"],
    "rationale": "Added after reading Shannon's paper.",
    "origin": "user",
    "explicitly_edited": 1,
    "updated_at": "2026-11-26T10:20:00.000Z"
  },
  "caveat": "<CAVEATS.profile>"
}
```

Failure:

```json
{ "ok": false, "code": "invalid", "message": "Profile key must be one of the editable fields." }
```

### 4.6 `pk:ideas:save`

Request (new idea; `bookId` is an id, not a book object):

```json
{
  "title": "Paradigm shifts as information bottlenecks",
  "description": "Could Kuhn's incommensurability be modelled as a lossy channel?",
  "tags": ["epistemology", "information-theory"],
  "status": "exploring",
  "priority": "normal",
  "evidence": ["book:4f1a#p112"],
  "sourceLinks": ["paper:p-9"],
  "applications": ["reading-recommendation"],
  "nextSteps": ["find a source on lossy channels"],
  "origin": "user",
  "bookId": "4f1a"
}
```

Success:

```json
{
  "ok": true,
  "created": true,
  "idea": {
    "id": "pk:idea:0f3a9c2b7e14",
    "title": "Paradigm shifts as information bottlenecks",
    "description": "Could Kuhn's incommensurability be modelled as a lossy channel?",
    "tags": ["epistemology", "information-theory"],
    "status": "exploring",
    "priority": "normal",
    "evidence": ["book:4f1a#p112"],
    "source_links": ["paper:p-9"],
    "applications": ["reading-recommendation"],
    "next_steps": ["find a source on lossy channels"],
    "origin": "user",
    "book_id": "4f1a",
    "node_ref": null,
    "created_at": "2026-11-26T10:25:00.000Z",
    "updated_at": "2026-11-26T10:25:00.000Z"
  }
}
```

Failure (unknown status is not silently coerced):

```json
{ "ok": false, "code": "invalid", "message": "status must be one of the idea statuses." }
```

`node_ref: null` in this example is a real stored SQL NULL, not an absent key —
it is the one deliberate exception to the "omit, don't null" rule, because the
`pk_ideas` row physically carries the column (CONTRACT §2).

### 4.7 `pk:timeline:get`

Request:

```json
{
  "granularity": "subject",
  "subject": "paradigm shift",
  "from": "2020-01-01T00:00:00.000Z",
  "to": "2026-11-26T00:00:00.000Z"
}
```

Success:

```json
{
  "ok": true,
  "granularity": "subject",
  "buckets": [{ "key": "2026-11", "count": 2, "from": "2026-11-01T00:00:00.000Z", "to": "2026-12-01T00:00:00.000Z" }],
  "events": [
    {
      "id": "pk:eventrow:8a1c4e902b31",
      "ts": "1962-01-01T00:00:00.000Z",
      "kind": "publication",
      "subject": "paradigm shift",
      "ref": "book:4f1a",
      "book_id": "4f1a",
      "actor": "catalogue",
      "label": "The Structure of Scientific Revolutions published",
      "detail": "External publication date from the catalogue.",
      "timeBasis": "external-discovery"
    },
    {
      "id": "pk:eventrow:9b2d5f013c42",
      "ts": "2026-11-26T08:30:00.000Z",
      "kind": "encounter",
      "subject": "paradigm shift",
      "ref": "book:4f1a",
      "book_id": "4f1a",
      "actor": "reader",
      "label": "Opened chapter 4",
      "detail": "Page 112 highlighted.",
      "timeBasis": "user-encounter"
    }
  ],
  "caveat": "<CAVEATS.timeline>"
}
```

`<CAVEATS.timeline>` is illustrative: §1 locks only the eight named `CAVEATS`
keys (`graph, profile, gap, recommendation, evidence, connection, recall,
privacy`). If no `timeline` key exists in `contracts.CAVEATS`, omit `caveat`
from this response rather than inventing one.

Failure:

```json
{ "ok": false, "code": "invalid", "message": "granularity must be day, week, month, long-term, subject or project." }
```

### 4.8 `pk:assistant:ask`

Request:

```json
{ "question": "How does Kuhn's paradigm shift relate to information theory?", "conversationId": "pk:conversation:3c1d0a5f8821" }
```

Success:

```json
{
  "ok": true,
  "answer": "Kuhn describes incommensurability as a break in shared vocabulary; the linked information-theory reading frames that break as a lossy channel. This is a connection between your sources, not a claim made by Kuhn.",
  "sources": [
    { "ref": "book:4f1a", "label": "The Structure of Scientific Revolutions", "page": 112, "type": "book", "passage": "…the transfer of allegiance from one paradigm to another…" },
    { "ref": "paper:p-9", "label": "On the structure of scientific revolutions", "page": 4, "type": "paper", "passage": "…successive paradigms are incommensurable…" }
  ],
  "followUps": ["What evidence supports the lossy-channel analogy?", "Which of my books discusses incommensurability?"],
  "conversationId": "pk:conversation:3c1d0a5f8821",
  "provider": "gemini",
  "model": "gemini-3.5-flash",
  "caveat": "<CAVEATS.recommendation>"
}
```

Failure (no provider configured, or nothing grounded):

```json
{ "ok": false, "code": "no-provider", "message": "No AI provider is configured. The answer was not generated." }
```

```json
{ "ok": false, "code": "no-evidence", "message": "No passage in your library supports an answer to that question." }
```

When retrieval finds nothing but the provider works, the *success* path is used
with `answer` saying so and `sources: []` (`LOCKED` §4) — `no-evidence` is for
the engine refusing to produce an ungrounded answer.

### 4.9 `pk:recall:list`

Request: `{}`

Success:

```json
{
  "ok": true,
  "items": [
    {
      "id": "pk:recall:7d2e4b6a1c90",
      "ref": "concept:c-42",
      "ref_kind": "concept",
      "reason": "You highlighted this concept in book:4f1a and have not revisited it in 90 days.",
      "score": 0.81,
      "state": "suggested",
      "snoozed_until": null,
      "shown_count": 1,
      "caveat": "<CAVEATS.recall>"
    }
  ],
  "caveat": "<CAVEATS.recall>",
  "truncated": false
}
```

Failure:

```json
{ "ok": false, "code": "unavailable", "message": "The recall feature is not available in this build." }
```

`null` here is the stored `snoozed_until` SQL column, not an absent key — the
same deliberate exception as `node_ref` in §4.6.

### 4.10 `pk:projects:save`

Request:

```json
{
  "title": "Incommensurability and lossy channels",
  "description": "Reading project; references only, no document copies.",
  "status": "active",
  "questions": ["Does a paradigm break lose information or change the code?"],
  "refs": ["book:4f1a", "paper:p-9", "concept:c-42"],
  "tasks": [{ "id": "t1", "label": "Read chapter 4", "done": true }],
  "milestones": [{ "id": "m1", "label": "Draft comparison", "due": "2026-12-15" }]
}
```

Success:

```json
{
  "ok": true,
  "created": true,
  "project": {
    "id": "pk:project:5e8f0a1b2c33",
    "title": "Incommensurability and lossy channels",
    "description": "Reading project; references only, no document copies.",
    "status": "active",
    "questions": ["Does a paradigm break lose information or change the code?"],
    "refs": ["book:4f1a", "paper:p-9", "concept:c-42"],
    "tasks": [{ "id": "t1", "label": "Read chapter 4", "done": true }],
    "milestones": [{ "id": "m1", "label": "Draft comparison", "due": "2026-12-15" }],
    "progress": 0.25,
    "created_at": "2026-11-26T10:40:00.000Z",
    "updated_at": "2026-11-26T10:40:00.000Z"
  }
}
```

Failure (document id that is not in the library):

```json
{ "ok": false, "code": "not-found", "message": "paper:p-9 is not in the library or catalogue." }
```

### 4.11 `pk:evidence:record`

Request:

```json
{
  "text": "Successive paradigms are incommensurable.",
  "classification": "directly-supported",
  "sourceRef": "book:4f1a",
  "quote": "…successive paradigms are incommensurable…",
  "page": 112,
  "publishedAt": "1962-01-01",
  "author": "Thomas S. Kuhn",
  "kind": "book",
  "url": "https://example.org/catalog/kuhn-1962",
  "evidenceKind": "exact-passage",
  "rationale": "Verbatim passage on p. 112 of the library copy."
}
```

Success:

```json
{
  "ok": true,
  "claim": {
    "id": "pk:claim:aa11bb22cc33",
    "text": "Successive paradigms are incommensurable.",
    "verdict": "directly-supported",
    "classification": "directly-supported",
    "status": "open",
    "source_ids": ["pk:evidence:dd44ee55ff66"],
    "quote": "…successive paradigms are incommensurable…",
    "page": 112,
    "published_at": "1962-01-01",
    "author": "Thomas S. Kuhn",
    "evidence_kind": "exact-passage",
    "rationale": "Verbatim passage on p. 112 of the library copy.",
    "provider": null,
    "model": null,
    "created_at": "2026-11-26T10:45:00.000Z",
    "updated_at": "2026-11-26T10:45:00.000Z"
  },
  "evidence": {
    "id": "pk:evidence:dd44ee55ff66",
    "claim_id": "pk:claim:aa11bb22cc33",
    "source_ref": "book:4f1a",
    "source_type": "book",
    "quote": "…successive paradigms are incommensurable…",
    "page": 112,
    "published_at": "1962-01-01",
    "author": "Thomas S. Kuhn",
    "kind": "exact-passage",
    "url": "https://example.org/catalog/kuhn-1962",
    "created_at": "2026-11-26T10:45:00.000Z"
  }
}
```

`provider: null` / `model: null` are real SQL NULLs meaning "human-authored, no
model produced this" (§0.5 requires the columns). Failure:

```json
{ "ok": false, "code": "no-evidence", "message": "A claim needs an exact passage from a source." }
```

### 4.12 `pk:gaps:list`

Request:

```json
{ "kind": "library-gap", "subject": "information theory", "limit": 20 }
```

Success:

```json
{
  "ok": true,
  "gaps": [
    {
      "id": "pk:gap:991122334455",
      "subject": "information theory",
      "kind": "library-gap",
      "reason": "Referenced by 3 library books but no document on the subject is in the library.",
      "priority": 0.7,
      "refs": ["book:4f1a", "paper:p-9"],
      "caveat": "<CAVEATS.gap>"
    }
  ],
  "caveat": "<CAVEATS.gap>"
}
```

Failure:

```json
{ "ok": false, "code": "invalid", "message": "kind must be library-gap, knowledge-gap, or a known gap kind." }
```

---

## 5. Shared response objects

| Object | Fields (source) |
|---|---|
| `GraphNode` | `id` (`NodeId`), `kind`, `label`, `origin` ∈ `ORIGINS`, plus service-owned projection fields passed through unchanged — pk never builds its own nodes (`CONTRACT.md` §4). |
| `GraphEdge` | `id`, `from`, `to`, `kind` ∈ `RELATIONSHIP_KINDS`, `strength:number`, `evidence:string`, `origin` ∈ `ORIGINS`, `verdict?`. Every edge has `origin` and `evidence` (§0.9). Only `cites` with a bibliographic `origin` is a fact (§1). |
| `Suggestion` | `from`, `to`, `kind`, `label`, `score:number`, `origin:'ai'`, `verdict:'inferred'`, `evidence:string`, `confidence:confidenceLabel(score)` → `{level:'high'\|'medium'\|'low', score, explanation}` (§1). Never a bare score. |
| `HistoryEntry` | `id`, `ts`, `action`, `node_id`, `edge_id`, `detail`, `origin`, `actor` — matches `pk_graph_history` (§2). |
| `Cluster` | service-owned cluster projection; forwarded, never recomputed by pk. |
| `Profile` | the ten keys listed for `pk:profile:get` plus `explanations[].signals` naming evidence (§4). No sensitive attributes (§0.11). |
| `Signal` | `id`, `kind`, `subject`, `weight:number`, `source`, `observed_at:ISO`, `excluded:boolean` — matches `pk_signals` (§2). |
| `Idea` | `id`, `title`, `description`, `tags[]`, `status`, `priority`, `evidence[]`, `source_links[]`, `applications[]`, `next_steps[]`, `origin`, `book_id?`, `node_ref?`, `created_at`, `updated_at` (§2). |
| `TimelineEvent` | `id`, `ts`, `kind`, `subject`, `ref`, `book_id?`, `actor`, `label`, `detail`, `timeBasis` ∈ three locked values (§4). |
| `Source` | `ref`, `label`, `page`, `type`, `passage` (§4 — exact keys). |
| `Message` | `id`, `conversation_id`, `role`, `content`, `sources[]`, `provider`, `model`, `created_at` (§2, §0.5). |
| `RecallItem` | `id`, `ref`, `ref_kind`, `reason`, `score:number`, `state` ∈ `RECALL_STATES`, `snoozed_until`, `shown_count:number`, `caveat` (§2, §4). |
| `Project` / `ProjectRef` | `Project`: §2 columns; `ProjectRef`: `id`, `project_id`, `ref_id`, `ref_kind` — ids only, no copies (§4). |
| `Claim` / `EvidenceRow` | §2 columns; `verdict`/`classification` ∈ `VERDICTS`; `provider`/`model` always present on model output. |
| `Gap` | `id`, `subject`, `kind`, `reason`, `priority:number`, `refs[]`, `caveat` (§2, §4). |
| `Connection` | `id`, `from_subject`, `to_subject`, `principle` (non-empty), `evidence`, `references[]` (≥1), `applications[]`, `score:number`, `verdict`, `provider`, `model` (§2, §4). |

All arrays are bounded by `contracts.boundedList` against `LIMITS` (§1); the
response carries `truncated:true` when a bound was hit. Never silently truncate
without the flag.

---

## 6. Bridge rules (mandatory)

### 6.1 Nothing is thrown across the bridge

1. `main/pk/ipc.js` wraps **every** handler in `guard(fn)` (`CONTRACT.md` §7).
   `guard` awaits the facade call, returns an object envelope unchanged, wraps a
   non-object return as `{ok:true,value}`, and converts a throw into
   `{ok:false, code, message}`.
2. `guard` normalises `err.code` against the seven-code registry (§2). Unknown
   codes become `internal`. `message` always uses `err.message` or a fixed
   sentence, never `err.stack`.
3. The facade adds a second layer (`main/pk/service.js:90-110`): a missing engine
   yields `unavailable`, an engine throw yields `internal`. Two layers are
   intentional; neither is removed because "the other one catches it".
4. The renderer does not attach a blanket `catch` to invoke calls and does not
   treat a rejection as a normal outcome. A rejection means the bridge itself
   broke, not a business failure; log it, do not render it as data.
5. `pk:event` is a push channel, not a request; it has no envelope and must not
   be registered with `ipcMain.handle`.

### 6.2 Renderer passes identifiers, never objects

- Mutations take ids: `graphId`/`node`/`from`/`to`/`edgeId`/`suggestionId`,
  `PkId` for ideas/projects/claims/recall/connections, `conversationId` for
  assistant, `bookId` as a string where a FK is stored.
- The renderer never sends a graph, a node object, a book row, a claim row, a
  recommendation object, a file path, a provider key, or a URL to be stored.
  Main re-resolves everything from `store.getDb()` and the Batches 1–5 services
  (`CONTRACT.md` §0.2, §5; `knowledge/ipc.js:9-13` house rule).
- `positions` in `pk:graph:layout:save` is `Record<NodeId,Rect>` — id keys and
  plain numbers, not node instances.
- `settings`/`privacy` patches are shallow plain objects of scalars/arrays;
  `store.js` whitelists column names, so an object can never inject SQL
  (§3).

### 6.3 External links: public http(s) only

- `pk:` exposes **no** open-external channel (§7 list is closed). Assistant
  `sources[].ref`, evidence `url`, connection `references[]` and idea
  `sourceLinks[]` are data for display, not commands.
- Before any pk-derived URL reaches `shell.openExternal` through the host's
  existing guarded opener, it must pass the same guard as
  `knowledge/ipc.js:71-89`: parse with `new URL`, allow only `http:`/`https:`,
  reject `localhost`, `127.0.0.1`, `::1` and `10.`/`192.168.`/`169.254.`/
  `172.16-31.` hosts, and reject a non-string or unparseable input as
  `invalid`. A rejected URL is shown as plain text, never opened.
- A renderer may not build a `file:`, `javascript:`, `data:` or loopback link
  from a pk payload. Evidence `url` values that fail the guard are returned as
  empty string and the source is identified by `sourceRef` instead.

### 6.4 AI output is always labelled

- Every model-produced row carries `provider` and `model` (§0.5). Responses echo
  them where the shape permits (`assistant:ask`, suggestions, connection
  explanations, evidence verification).
- An inferred relationship carries `origin:'ai'` (or `derived`/`extracted`) and
  `verdict:'inferred'`; it is **never** rendered as verified (§0.9).
  `originIsInferred(origin)` is true for `ai`/`derived`/`extracted` (§1).
- `confidenceLabel(score)` is an object with `level`, `score` and `explanation`;
  the renderer shows the explanation, not a naked percentage.
- User confirmation is a separate, reversible row/history entry
  (`pk:graph:confirm`, `pk:graph:unlink`). Confirmation does not rewrite the
  original AI text — `ideas.save` "never mutates the original text on AI
  suggestion" (§4).
- Gaps, recommendations, recall items and assistant answers carry their caveat
  verbatim (§0.10). Absence in the library is not evidence of ignorance.
- User-authored content and model output live in separate columns/tables and
  display with distinct labels (§0.12). No sensitive personal attribute is
  inferred from reading activity (§0.11); profile keys stay within
  interests/disciplines/depth/progress themes.

---

## 7. Broadcast events — `pk:event`

`pk:event` is a **send-only** channel: main calls
`webContents.send('pk:event', {type, ts, data})` for each open, non-destroyed
window; the preload exposes `pk.onEvent(handler)` backed by
`ipcRenderer.on('pk:event', ...)` returning an unsubscribe function. Engines
emit through `ctx.emit(type, payload)` (§4); the facade passes `emit` through
(`main/pk/service.js:50,64`). It is not in `CHANNELS` and has no handler.

| `type` | Emitting engine | `data` keys | Consumer |
|---|---|---|---|
| `status:changed` | facade / orchestrator on construction or feature availability change | `{ features, failures }` | `pk-core.js`, `dashboard.js` |
| `graph:changed` | `graph` (link/confirm/unlink) | `{ action, node_id?, edge_id?, origin, actor }` | `graph-view.js`, `dashboard.js` |
| `graph:layout-saved` | `graph` (saveLayout) | `{ id, name }` | `graph-view.js` |
| `profile:refreshed` | `profile` (refresh) | `{ lastUpdated, caveat }` | `profile-view.js` |
| `profile:edited` | `profile` (edit/exclude) | `{ key, origin:'user', explicitly_edited:1 }` | `profile-view.js` |
| `ideas:changed` | `ideas` (save/remove/connect) | `{ id, action:'saved'\|'removed'\|'connected' }` | `ideas-view.js` |
| `timeline:recorded` | `timeline` (record) | `{ id, ts, timeBasis }` | `timeline-view.js` |
| `assistant:message` | `assistant` (ask) | `{ conversationId, role:'assistant', provider, model }` — never the full answer text in a broadcast | `assistant-view.js` |
| `recall:decided` | `recall` (dismiss/snooze/save) | `{ id, state }` | `recall-view.js` |
| `projects:changed` | `projects` (save/remove/link) | `{ id, action }` | `projects-view.js` |
| `evidence:recorded` | `evidence` (record/verify) | `{ claimId, verdict }` | `evidence-view.js` |
| `gaps:refreshed` | `gaps` (refresh) | `{ count, refreshedAt }` | `gaps-view.js` |
| `connections:refreshed` | `connections` (refresh) | `{ count, refreshedAt }` | `connections-view.js` |
| `privacy:updated` / `privacy:cleared` | `privacy` (update/clear) | `{ scope?, keys? }` | `pk-core.js`, host settings |
| `jobs:status` | `background` (state transition) | `{ id, kind, state }` | `pk-core.js`, `dashboard.js` |

`type` values above are `CONTRACT-SET` (§4 fixes only the `emit(type, payload)`
signature, not the vocabulary). Engines must use these literals; a new type
requires amending this table. Events are best-effort: a dropped event never
invalidates a subsequent `pk:*` read, so every view can `refresh()` to converge.
No event carries a secret, a file path, or a raw provider response.

---

## 8. Seam requirements and mechanical verification

The seam is asserted by `test/integration-seams.test.js:74-98` through
`tools/integration-audit.js`. Four conditions are mandatory:

1. **Literal parity.** Every one of the 57 channel strings above appears
   literally in **both** `main/pk/ipc.js` (as a value in the literal `CHANNELS`
   map, per §7: "`CHANNELS` is a literal map") **and** `preload.js` (as
   `ipcRenderer.invoke('pk:…')`). No computed prefix, no `'pk:' + suffix`:
   `integration-audit.js:331-348` deliberately treats a trailing-colon literal
   as a *dynamic* prefix and excludes it from the channel set, so a generated
   channel would be reported as unhandled.
2. **Exactly one handler each.** A second `ipcMain.handle` on an occupied
   channel throws. Grep the channel before registering; the `pk:` namespace was
   confirmed absent from both `preload.js` and `main/ipc.js` at authoring time,
   so it collides with nothing. `pk:event` must not be registered as a handler.
3. **Reachability.** `main/ipc.js` must `require` the pk registration module and
   call it inside `registerIpc()`, and `main.js` must require `main/ipc.js`
   (`CONTRACT.md` §7: "required from `main/ipc.js` so reachability holds";
   §5: `main/pk/index.js` exports `{createPkService, registerPkIpc, CHANNELS}`).
   The audit resolves `CHANNELS` indirection across local imports
   (`integration-audit.js:368-416,426-449`), so the map may live in
   `main/pk/ipc.js` or be imported from `main/pk/index.js` — but the literal
   strings must still be present in both files as required by condition 1.
4. **Facade parity.** All 57 facade methods exist on `createPkService()`
   (`main/pk/service.js:138-208`), one per channel. Adding a channel without a
   facade method, or a facade method without a channel, is a contract break.

Verification commands (read-only; run after the orchestrator wires the seam):

```sh
cd /Users/bves/Developer/Projects/flipbook
# 57 unique channel strings in the lock
grep -oE "pk:[a-z:-]+" docs/personal-knowledge/CONTRACT.md | sort -u | grep -v '^pk:event$' | wc -l
# each must be a literal in both files (substitute each channel, or diff the two sorted sets)
grep -oE "ipcRenderer\.invoke\('pk:[^']+'" preload.js | sed "s/.*'\(pk:[^']*\)'/\1/" | sort -u
grep -oE "'pk:[a-z:-]+'" main/pk/ipc.js | tr -d "'" | sort -u
# reachability
grep -n "pk" main/ipc.js | grep -E "require|register"
node --check main/pk/ipc.js
```

`test/pk-integration.test.js` also owns "IPC symmetry, reachability, regression
seams" (PLAN §3 agent 36) and `test/integration-seams.test.js` is
orchestrator-owned (PLAN §5). Neither is writable by this document's owner.

---

## 9. Open items not fixed by the interface lock

These are explicitly **not** decided here; an agent needing a value must ask the
orchestrator rather than invent one.

1. Members of `NODE_KINDS`, `IDEA_PRIORITIES`, `TIMELINE_KINDS`,
   `TIMELINE_ACTORS`, `PROJECT_STATUSES`, `GAP_KINDS` and numeric `LIMITS` /
   `DEFAULTS` (§1 names them, does not enumerate them). `status`, `priority` and
   `kind` field names are fixed; their allowed values come from
   `contracts.js`.
2. The exact `CAVEATS` strings and whether a `timeline` caveat key exists
   (§1 locks eight keys; §4.7 shows an illustrative ninth).
3. The exact upstream `services.graph.snapshot()` shape; pk passes it through
   and adds `view`, `caveats.graph` and `provenanceLegend` (§4).
4. Service-owned aggregate shapes (`Cluster`, `Project.report`, dashboard tile
   payloads). Handle as pass-through; do not re-derive fields in the renderer.
5. Whether `privacy.export` returns a document to the renderer or writes an
   app-owned file and returns a path; §5 names `privacy.export` but not its
   transport. Both response keys are declared optional above.
6. Which channels (if any) additionally emit which `pk:event` types — the table
   in §7 is a required vocabulary, not a per-method assignment beyond the named
   triggers.
