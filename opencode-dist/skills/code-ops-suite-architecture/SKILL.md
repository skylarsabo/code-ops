---
name: code-ops-suite-architecture
description: "Use for a code-grounded reference for senior engineers: system architecture (default), the API or interface surface (api), or the data model (data)."
---

# Architecture: the system, its interfaces, and its data, explained for a senior engineer

**opencode path rule:** Resolve `<plugin-root>` as `code-ops/code-ops-suite/` inside your opencode config directory (the directory holding this plugin's `CONVENTIONS.md`); use it for every bundled script or reference path.

**Invoked as `/code-ops-suite-architecture`, or by the model through the `skill` tool as `code-ops-suite-architecture`.**

**OpenCode runtime note:** Traceless publishing, model-floor enforcement, digest rewrite, index refresh, routing guidance, compaction preservation, the lifecycle plugin, and local documentation MCP registration run automatically. The lifecycle plugin keeps a stable system prefix and writes the cost ledger. Handoff and dispatch notes ride on the next tool result or user turn. Add `api` or `data` for the other two references. First read the
`<plugin-root>/CONVENTIONS.md`: the operating model, the quality lenses, the
**documentation quality standard (`§13`)** this doc obeys, and the SSOT and freshness rules
(`§12`). For this DOCUMENT-mode skill the binding sections are §2 (tools and in-house docs
lookup), §3 (interaction), §4 (safety rails), §12 (SSOT and registers), §13 (doc standard), and §14 (writing standard).
Read those six. The fan-out and fix machinery (§1, §5 to §8, §11) does not apply here. Leave the rest of that file unread.
**Mode:** DOCUMENT. This skill writes docs only. Log any code issue as a finding rather than
fixing it here. **Produces:** one code-grounded reference per mode, in the repo's docs location.

## Modes

| Mode | Documents | Produces |
| --- | --- | --- |
| `system` (default) | Structure, runtime flows, cross-cutting concerns, and key decisions | `ARCHITECTURE.md` |
| `api` | The public surface: HTTP routes, a GraphQL schema, RPC or gRPC services, or a library's exports | `API.md`, or one file per service |
| `data` | The persistent data: SQL migrations, ORM models, a schema file, or NoSQL document shapes | `DATA-MODEL.md` |

Run one mode per invocation unless the developer names more. Run only the section for the chosen
mode, then the shared assembly.

## The shared assembly, per `§13`

Lead with an executive summary of one page or less, then give the reference. Cite `file:line`
throughout. Mark inferences `UNVERIFIED`. Stamp the generated-at SHA.

## The `system` mode

### Phase 0: the inventory  *(checkpoint)*

Before broad reads, check the repo atlas when present with
`node <plugin-root>/scripts/atlas-check.mjs check --atlas <atlas dir>` (`<repo>-docs/98
System/Atlas/`, fallback `atlas/`), and query the symbol index with
`node <plugin-root>/scripts/co.mjs context query find <symbol>` before loading a map.
Dispatch an `explorer` operative to detect the stack and build the real inventory: deployable
units, modules, entrypoints, public surfaces, external systems, datastores, and deployment
topology. Hand its summary onward. Pick the **3-5 runtime flows** that matter most to document.
Confirm the scope and the docs location.

### Phase 1: the C4 ascent

Write three layers. Give each one a Mermaid diagram plus a narrative explaining the
responsibilities, the boundaries, and **why the system is split this way**:
- **System context:** the system as one box among external actors and systems.
- **Containers:** the deployable or runnable units, their responsibilities, and how they communicate, including protocols and synchronous against asynchronous calls.
- **Components:** the key internals of each significant container.

### Phase 2: the critical flows

For each chosen flow, write a Mermaid **sequence diagram** plus a step narrative. Cover what
happens, why it happens, the invariants that hold it together, and how it fails and recovers.

### Phase 3: the cross-cutting concerns

Cover data flow, auth and trust boundaries, error and failure handling, concurrency and
ordering, configuration, and observability. Then name the **load-bearing invariants** a change
must not break.

### Phase 4: the decisions

Cover the handful of architectural decisions that shaped the system, with their trade-offs and
consequences. Seed or link `adr` for the full records. Put one orienting diagram in the
executive summary.

## The `api` mode

### Phase 0: the public surface  *(checkpoint)*

Dispatch an `explorer` operative to find the public surface. When there is no real external
surface, say so and stop. Confirm which surfaces to cover, and the docs location.

### Phase 1: the reference, one entry per operation

Generate each entry from the handlers and the types or schema, never from memory. For each
endpoint, operation, or export, record the signature, the parameters, the request and response
**shapes** with the type or schema `file:line` linked, the auth and permissions, the error
responses and status codes, the side effects, and the rate limits. Group entries logically, and
use a table for the matrix.

### Phase 2: the orientation that makes it usable

Write a short "how to call it" orientation covering the base URL, auth, and versioning. Add one
**real** example per common operation, drawn from tests or call-sites and never invented. Add a
Mermaid sequence diagram for any multi-call flow that is not trivial. The executive summary
names what the API does, the auth model, and the entry points.

## The `data` mode

### Phase 0: the schema source of truth  *(checkpoint)*

Dispatch an `explorer` operative to find the source of truth for data. When there is no
persistent data model, say so and stop. Confirm the scope and the docs location.

### Phase 1: the map

Draw a Mermaid **erDiagram** of the entities and their relationships, with cardinality and
foreign-key direction. Keep it legible, and split it into domain clusters when it is large. The
executive summary names the core entities and carries this diagram.

### Phase 2: the per-entity reference

For each entity, taken from the schema and cited, record the fields and types, the keys and
indexes, the constraints, the relationships, and the **invariants the code relies on** that the
raw schema does not show, such as uniqueness, soft-delete, ownership, and retention.

### Phase 3: evolution and lifecycle

Record how the schema has evolved through its migration history, the data lifecycle (creation,
mutation, retention, deletion), and any denormalization or derived data along with the reason
for it.

## Done when

In every mode, each documented item maps to real code, cited, every diagram renders, nothing is
invented, and the freshness stamp is set. Then, per mode:

- **`system`:** the executive summary stands alone. A senior engineer new to the system could navigate it and change it safely from this document.
- **`api`:** the shapes come from the types or schema, auth and errors are covered, and every example is real. An integrating engineer could call the API correctly from this doc alone.
- **`data`:** the ER diagram matches the schema, and the non-obvious invariants are stated. An engineer could write a query or a migration safely from this doc.
