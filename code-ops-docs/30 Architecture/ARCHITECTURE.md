---
type: reference
status: current
updated: 2026-09-18
---

# Architecture

This page describes the shape of the repository: what the layers are, what runs at
session time, and where each mechanism's own reference lives. Read it before changing a
layer boundary, adding a host hook, or moving a script between plugins. Architecture-changing
work must update it in the same commit.

## Purpose

Code-ops is a dependency-free marketplace of agent skills, agents, runtime scripts, and regression evals. Canonical plugin packages live under `plugins/`. Host packages are generated projections, not independent implementations. The zero-dependency guard rejects non-`node:` imports. Evidence: `scripts/check-no-deps.mjs:24-28`.

## System boundaries

The repository has four behavior-bearing layers:

- `plugins/` contains the canonical Claude-format packages, skills, agents, conventions, and runtime scripts.
- `scripts/` contains canonical repository tooling, including renderers, validation, orchestration receipts, and repository-context compilation.
- `evals/` contains executable regression fixtures and score checks.
- `.github/workflows/` runs the merge gates on pull requests and the complete validation set on `main`.

The two host distributions are rendered from canonical packages. Both renderers expose a `--check` mode that fails on drift. Evidence: `AGENTS.md:95-104` and `scripts/build-opencode-dist.mjs:933-946`.

## Execution flow

```text
canonical plugin and script source
            |
            +--> first host renderer --------> first host projection
            |
            +--> opencode renderer ----------> opencode-dist/
            |
            +--> structural lint and evals --> CI verdict
```

The `validate` workflow runs on pull requests, on pushes to `main`, on a weekly schedule, and on manual dispatch. It uses a per-ref concurrency group that cancels superseded validation runs. The [CI and delivery reference](../50%20Platform/CI_DELIVERY.md) owns the job layout. Evidence: `.github/workflows/validate.yml:3-27`.

## Script entrypoint

`scripts/co.mjs` is one entrypoint over the canonical scripts. A static verb table maps `<domain> <verb>` to a sibling script name across eleven domains: `context`, `run`, `scan`, `check`, `docs`, `atlas`, `register`, `calibrate`, `review`, `research`, and `build`. The entrypoint rewrites `process.argv` to the argument list the script would have received directly, then imports that sibling. It starts no child process and duplicates no logic. The five shell-turn commands (`co gh`, `co fetch`, `co until`, `co each`, and `co show`) are the exception: `co-run.mjs` spawns their child and keeps its exit code. A plugin vendors only the scripts its skills use, so a verb naming an absent script exits 2 and says so. The direct `node scripts/<name>.mjs` paths stay valid. The [contracts reference](../35%20Contracts%20and%20Data/CONTRACTS.md) owns the exit codes and the subcommand rule. Evidence: `scripts/co.mjs:34-106`, `scripts/co.mjs:184-201`, and `scripts/vendored-manifest.mjs:13-22`.

## Host hooks

The canonical manifest registers eight commands across six events. Three commands run at
`PreToolUse`: `enforce-traceless.mjs` blocks publishing commands that carry an attribution
trace, `digest-rewrite.mjs` wraps an allowlisted command with `digest.mjs` through the
host's input-rewrite contract, and `dispatch-guard.mjs` holds a subagent to its brief's Round
budget and gates the lead's own dispatch. It denies a wide-surface agent type whose brief names no
reason, and a new dispatch past the context ceiling until the handoff assessment runs. `index-refresh.mjs` runs after supported edit tools.
`handoff-card.mjs` runs at `UserPromptSubmit`, once per operator prompt, and nudges toward
`/code-ops-suite:handoff` once resident context crosses 150,000 tokens and again every further
150,000-token band. `routing-card.mjs`, `session-receipt.mjs`, and `ladder-card.mjs` run at
`SessionStart`, `SessionEnd`, and `SubagentStart`. On a fresh session the routing card also names
the newest pending handoff, so a written handoff reaches the next session. There is no `PreCompact` command: Claude and
Codex ignore plain `PreCompact` stdout, so their `SessionStart` projection adds a durable-state
restore instruction when `source=compact` instead.

Host parity is capability-based. Claude and Codex consume routing, ladder, and handoff-card
context. The installed Grok 1.0.13 command-hook contract consumes the digest `updatedInput` and
runs the index and receipt side effects. Passive routing and ladder stdout is unavailable, and the
handoff note arrives as `PostToolUse` context instead; paired `CLAUDE.md` and `AGENTS.md` files carry that doctrine. OpenCode ports
traceless publishing, model floors, digest, index, routing, compaction, and the documentation
MCP. Its generated lifecycle plugin also carries the ladder, a handoff note, a cost ledger, and a
dispatch guard with the round stop, the context-ceiling gate, and a suite-only Task allowlist,
all computed from `message.updated` usage rather than a transcript. Its routing card ships as
text baked at build time, and the lifecycle plugin adds the pending-handoff line on the first lead
system transform. The [infrastructure
reference](../50%20Platform/INFRASTRUCTURE.md) owns this matrix and the switches. The
[contracts reference](../35%20Contracts%20and%20Data/CONTRACTS.md) owns exact payload and
failure behavior. Evidence: `plugins/code-ops-suite/hooks/hooks.json`,
`plugins/code-ops-suite/hooks/routing-card.mjs`, and the generated host compatibility files.

## Symbol index and query server

`scripts/context-query.mjs` answers structural questions with `file:line` anchors. The CLI also accepts `read` for bounded source spans across files. It checks the source bytes against the index before returning any lines from that file. Its index is one JSON document under `~/.claude/code-ops/index/<project slug>/` or `$CODE_OPS_INDEX_DIR`, keyed by the repository root, so nothing is committed and no query crosses repositories. `scripts/symbol-lib.mjs` is the single source of the definition rules and the import extraction for all four readers, so `repo-map.mjs`, `import-graph.mjs`, `skim.mjs`, and `context-query.mjs` cannot disagree about what a definition or an import edge is. `scripts/context-query-mcp.mjs` serves the structural queries as a newline-delimited JSON-RPC 2.0 stdio server, registered as `code-ops-query` in the plugin manifest with the tools `context_query` and `context_refresh`, so a host with no shell reaches them. The [contracts reference](../35%20Contracts%20and%20Data/CONTRACTS.md) owns the resolution rules and the stale banner. Evidence: `scripts/context-query.mjs:8-24`, `scripts/symbol-lib.mjs:45-76`, and `plugins/code-ops-suite/.claude-plugin/plugin.json:30-35`.

## Atlas freshness and claims

The atlas is the repository's durable cache of code-grounded judgment. `scripts/atlas-check.mjs check` reports each section as malformed, stale, or fresh. Nothing is stamped: the check compares each `path:line` citation in a section's prose with the cited line's text in the commit that last changed that prose file, and a drifted or gone citation makes the section STALE. `--gate` makes a stale section a job failure; it needs full git history, and `--shallow-ok` allows an existence-only check in a depth-1 clone. Scope age is advisory. `atlas-check.mjs scope <slug> --suggest` reads `context-query.mjs blast --json` over the section's scoped files and prints the depth-1 importers the scope does not yet cover. The [atlas technique page](../40%20Engineering/Techniques/atlas.md) owns the trust doctrine and the re-verification workflow. Evidence: `scripts/atlas-check.mjs:346-430`, `scripts/atlas-check.mjs:648-857`, and `scripts/atlas-check.mjs:877-947`.

## Measurement loop

The suite measures context spend from local host records, with no model in the parser and no
egress. Claude receipts follow the transcript's `subagents/` directory. Codex receipts find
child rollouts through `parent_thread_id`. Grok receipts normalize cumulative usage snapshots
from the session's `updates.jsonl`; its ladder arm is always false because the host ignores
passive ladder output. OpenCode has no automatic session receipt. `context-audit.mjs
receipts --by-arm` groups recorded sessions, but an arm comparison becomes a causal claim only
after a pre-registered matched control run. The [measurements
reference](../55%20Operations/MEASUREMENTS.md) owns the host-qualified instruments and claim
boundary. Evidence: `plugins/code-ops-suite/hooks/session-receipt.mjs` and
`scripts/transcript-lib.mjs`.

## Planned agent work

`scripts/run-contract.mjs` validates a bounded run contract before reconciliation,
acceptance recording, or finalization. Version 4 also enforces a frontier orchestrator,
multiple lower-tier operatives, a real parallel wave, explicit independent validation, and
nonempty operative artifacts. Evidence: `scripts/run-contract.mjs`.

Version 4 is mandatory for every new substantive run. Versions 1 through 3 remain readable
only for replay and historical verification; they are not valid templates for new work. The
contract rejects concurrent write scopes or artifacts that overlap in one wave. It also
rejects duplicate non-review work with the same phase, lens, and scope. Evidence:
`scripts/run-contract.mjs`.

`scripts/attack-chain-graph.mjs` owns the separate security hypothesis graph. It binds each
campaign to the run contract, dispatch ledger, journal, and hash-matched operative artifacts.
Ordinary checks permit in-progress planned units, while `--final` requires strict all-unit
reconciliation. The graph enforces family diversity and realistic chain closure, then reverses
shared locations and traces them to terminal impact or an open chain. Evidence:
`scripts/attack-chain-graph.mjs`.

The dispatch ledger records planned work and state transitions. A failed dispatch can move only to `redispatched`. A reported dispatch is terminal. The writer checks both transitions against the shared grammar (`scripts/dispatch-ledger.mjs:624`, `scripts/ledger-grammar.mjs:77-81`).

## Context compiler

The context compiler separates an exact repository snapshot from a per-unit bundle. A snapshot hashes visible Git state and generator identities, then reuses a content-addressed structural cache. Evidence: `scripts/context-index-lib.mjs:141-201` and `scripts/context-snapshot.mjs:72-124`.

A bundle selects files in the unit scope, direct import neighbors, visible changes, and freshness-gated Atlas excerpts. It fails with a marker when scope is broad or the byte budget is exceeded. Evidence: `scripts/context-bundle.mjs:52-83` and `scripts/context-bundle.mjs:85-164`.

The dispatch path verifies the canonical bundle, projects a deterministic unit view, then frames stable invariants before unit-specific files. `worker-brief.mjs` binds source and output digests under separate prefix, unit, and total limits. A breach fails before dispatch, so context economy cannot silently remove evidence.

## Long-horizon runtime

Run Contract v3 adds a runtime boundary to the v2 context binding. The contract names a
host-capability receipt, a JSONL runtime receipt chain, ordered stable-prefix source
files, a prefix byte limit, and a policy for prompt caching, compaction, context editing,
host memory, and task budget. The contract validator verifies the context snapshot and
the runtime configuration before runtime work starts. Capability and receipt paths must
differ portably and physically. Runtime heads use exact SHA-1 or SHA-256 object IDs. Evidence:
`scripts/run-contract.mjs:11-27`, `scripts/run-contract.mjs:60-72`, and
`scripts/runtime-lib.mjs:77-115` and `scripts/runtime-lib.mjs:176-193`.

`host-capabilities.mjs` writes one explicit descriptor. It records host, provider, model,
evidence source, observation time, and one state per capability. The descriptor does not
infer host behavior from the model name. Initialization requires an ignored path without
linked components before writing. Evidence: `scripts/host-capabilities.mjs:12-22` and
`scripts/host-capabilities.mjs:37-79`.

The stable-prefix compiler accepts only exact tracked UTF-8 text paths. It emits a framed,
ordered byte payload and records its digest, total bytes, and per-file digests. It rejects
invalid paths, NUL bytes, and payloads over the contract limit. Evidence:
`scripts/runtime-lib.mjs:149-175`.

The runtime creates an `init` receipt, then appends checkpoints, resumes, replans, and
optional observations under a runtime mutation lock. A checkpoint binds the verified
ledger, optional acceptance and handoff files, verified context bundles, and named
artifacts. Resume revalidates the latest checkpoint references. Replan retains the run ID
and advances exactly one revision. The runtime enforces these checks in
`scripts/run-runtime.mjs:114-170`, `scripts/run-runtime.mjs:220-273`, and `scripts/run-runtime.mjs:618-655`.

Receipt replay verifies contiguous sequence numbers, predecessor digests, receipt digests,
binding stability, checkpoint requirements, and resume replay. The receipt chain is the runtime
continuity record. Source code remains authoritative for behavior. Evidence:
`scripts/runtime-lib.mjs:307-355`.

The runtime exposes a bounded, read-only status projection for continuation after compaction or operator transfer. Partial acceptance may be checkpointed, but final acceptance remains fail-closed on every blocking criterion. Unit-attributed observations connect actual token use to optional contract envelopes and surface overruns without replaying the full receipt chain.

## Local judgment before a pull request

Model judgment happens locally before a pull request, and it runs only when the operator opts
in. `local-review-gate.mjs` prepares a
review plan only from a clean, unambiguous-index, non-default feature branch whose base is an ancestor of
`HEAD`. The plan binds base and head SHAs, a binary diff digest, and sorted changed paths.
Plan, report, and receipt paths must be ignored by Git. Evidence:
`scripts/context-index-lib.mjs:72-84`, `scripts/local-review-gate.mjs:84-182`, and
`scripts/local-review-gate.mjs:353-379`.

The local gate has exactly two review domains: `local-deep-review` and
`local-opsec-gate`. Each report receipt is chained and binds the review plan, reviewer and
model label, tier, effort, verdict, confirmed and blocking finding counts, and report
digest. A check requires one passing receipt for each domain. Evidence:
`scripts/local-review-gate.mjs:36-44`, `scripts/local-review-gate.mjs:190-265`, and
`scripts/local-review-gate.mjs:370-464`.

Ignored authority paths cannot alias tracked Git paths, and the two gates must name different
reviewer identities. The same boundary covers the local judgment-eval planner's plans, findings,
and score receipts. The [contracts reference](../35%20Contracts%20and%20Data/CONTRACTS.md) owns
the alias and physical-identity rules.

Hosted CI remains the deterministic backstop. The `validate` workflow runs structural
checks and regression evals on pull requests, main pushes, a weekly schedule, and manual dispatch. It also
runs the local-review and judgment-orchestration fixture evals. It does not run a hosted
model-review service. The optional status publisher first verifies the local receipt chain and
both remote branch tips, then posts one success status per gate. The
[CI and delivery reference](../50%20Platform/CI_DELIVERY.md) owns the job layout and the
branch-protection rule. Evidence: `.github/workflows/validate.yml:3-27` and
`scripts/local-review-gate.mjs:270-340`.

## Authority

Code is authoritative for behavior. The contract author chooses policy. The host descriptor
states only observed or operator-supplied capability evidence. Runtime receipts prove the
bound inputs and their sequence, not provider execution, elapsed time, or unreported cache
savings. Local judgment receipts prove the reviewed diff, report bytes, and receipt order.
They do not authenticate their reviewer or model labels. GitHub statuses are optional
external evidence and require write authority. The documentation manifest identifies
the canonical documentation records and their source evidence.

## Documentation evidence boundary

`docs-manifest.mjs` validates the authored hub and its required domains. Manifest v2 also registers permanent record collections without transferring authored authority to their historical paths.

`records.mjs` owns collection classification, admission, permanent identity, citation state, curation, history verification, and semantic projections. Inventory v3 keeps one authority-batch chain for membership and provenance. The separate curation ledger owns status and supersession.

Every authority writer uses one clone-wide lock beneath Git's common directory. Optimistic bindings reject stale work from another clone. `docs-extract.mjs` gives affected documentation work only the collection inventory and semantic index. It never injects full record bodies by default.

That separation keeps the hub authoritative while preserving immutable evidence. It also keeps large repositories bounded: one context snapshot serves the run, and unchanged collections create no model dispatch.
