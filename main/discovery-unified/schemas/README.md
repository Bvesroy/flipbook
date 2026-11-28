# Discovery schema guide

`../schema.json` is the JSON Schema **Draft 2020-12** interface lock for the
Flipbook Discovery Engine. Its authority is
`contracts/INTERFACE.md` in the swarm run directory: field names, types and
enumerations here mirror that document. Unknown source-specific properties are
preserved (`additionalProperties: true` on every named type) and `raw` is an
open object holding the untouched source payload.

## Type index

All nine canonical types are named definitions in one bundle. Validate with a
`$ref` to the absolute or local id:

| Type | Reference |
| --- | --- |
| `UnifiedDocument` | `https://flipbook.local/schemas/discovery-unified.json#/$defs/UnifiedDocument` |
| `ConnectorDescriptor` | `...#/$defs/ConnectorDescriptor` |
| `SearchQuery` | `...#/$defs/SearchQuery` |
| `SearchEvent` | `...#/$defs/SearchEvent` |
| `GraphNode` | `...#/$defs/GraphNode` |
| `GraphEdge` | `...#/$defs/GraphEdge` |
| `ImportResult` | `...#/$defs/ImportResult` |
| `Recommendation` | `...#/$defs/Recommendation` |
| `SearchResponse` | `...#/$defs/SearchResponse` |

Supporting definitions: `RankedDocument` (post-ranking document with mandatory
`score`/`explanations`), plus small reusable types for kinds, categories,
availability, URLs, ISO timestamps, evidence, provenance and explanations.

Each named type carries at least one inline `examples` entry usable as a test
fixture. `SearchEvent` is a discriminated `oneOf` on `type`, with an example per
variant.

## Validating payloads in a connector

Preferred validator: Ajv 8 with the 2020-12 dialect
(`require('ajv/dist/2020')` + `require('ajv-formats')` for `format: uri` and
`date-time`). The repo's top-level Ajv is v6; it has no 2020-12 entry point, but
these definitions use only keywords it understands and JSON-Pointer `$ref`s,
so it also works with `new Ajv({ allErrors: true })` when the bundle is added as
a schema and the validator is fetched by `id#/$defs/<Name>`. Enable format
assertion (`formats: true` in Ajv 8) if URL/timestamp formats must be enforced
rather than annotated.

```js
const schema = require('../schema.json');
const Ajv2020 = require('ajv/dist/2020');
const addFormats = require('ajv-formats');

const ajv = addFormats(new Ajv2020({ allErrors: true, formats: true }));
ajv.addSchema(schema);
const validateDocument = ajv.getSchema(`${schema.$id}#/$defs/UnifiedDocument`);

function normalizeAndValidate(payload) {
  const doc = normalize(payload); // connector-local translation; raw stays untouched
  if (!validateDocument(doc)) {
    const detail = ajv.errorsText(validateDocument.errors, { separator: '; ' });
    throw Object.assign(new Error(`SCHEMA_VALIDATION_FAILED: ${detail}`), {
      code: 'SCHEMA_VALIDATION_FAILED',
    });
  }
  return doc;
}
```

Validation order in the pipeline:

1. Before registration, validate the serializable `ConnectorDescriptor` fields;
   then check that `search`, `health` and `normalize` are functions with
   `typeof` — JSON Schema cannot validate JS functions.
2. Normalize each source payload into `UnifiedDocument` and validate it. A
   connector must never fabricate a value to satisfy the schema: use `null`
   for unknown optional values and keep every original field in `raw`.
3. The ranker fills `score` and `explanations`; validate ranked documents as
   `RankedDocument` and ranked events via `SearchEvent`. The `wC <= 0.10`
   ranking constraint is enforced by the ranker, not by payload shape.
4. Failures become `ConnectorError` with a stable `code`, and IPC handlers
   return `{ ok: false, error, warnings: [] }` (`SearchResponse`) instead of
   throwing across the boundary.

`ImportResult` encodes the legal rule: only `availability === 'open_access'`
(or an authorized credential) permits a download; otherwise return the source
or preview link. `GraphNode`/`GraphEdge` require `evidence` citing a field in
`UnifiedDocument.raw` or extracted text — no fabricated edges.

## Extending the schema for a new source

1. **New connector, existing vocabulary.** Add a NEW file in
   `main/research/sources/` and register an additive adapter in
   `main/discovery-unified/connectors/`. Give the descriptor a unique `id`, a
   category from `SourceCategory`, and only capabilities you actually
   implement. No schema edit is needed.
2. **New source-specific fields.** Put them in `raw` verbatim. If a field is
   useful in normalized documents, add a new *optional* key under
   `identifiers`, `props`, `signals`, `advanced`, `facets` or another
   `additionalProperties: true` bag — never invent a new `kind`,
   `availability`, `intent` or `status` locally.
3. **New enum value or new required field.** That is a breaking interface
   change, not a connector-local decision. Update `INTERFACE.md`, the
   `type-system-architect`'s `contracts.js`/`constants.js`, this
   `schema.json`, and the fixtures/tests in the same change. Keep enum values
   identical across all three artifacts (past drift between uppercase schema
   enums and lowercase runtime enums has caused false validation failures).
4. **New payload type.** Add a named `$defs` entry with `title`, `type`,
   `required`, `additionalProperties: true` where metadata is preserved, and
   at least one `examples` entry. Reference it from the pipeline only after
   the interface contract is updated.
5. **Versioning.** Adding optional properties or new open-bag keys is backward
   compatible. Changing a `required` array, narrowing a type, or changing an
   enum is not: it needs a new `$id` version and a migration note.

`Recommendation` is the one type not pinned by `INTERFACE.md`; its proposed
fields are a schema-lock assumption and must be reconciled with
`contracts.js` before implementation.
