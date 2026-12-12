---
name: code-ops-suite-run-cost-audit
description: "Use to audit a finished run's cost discipline (dispatch counts, artifact sizes, tier and effort mix). Requires its artifact folder."
---

# Run cost audit: cost discipline over a completed run

**opencode path rule:** Resolve `<plugin-root>` as `code-ops/code-ops-suite/` inside your opencode config directory (the directory holding this plugin's `CONVENTIONS.md`); use it for every bundled script or reference path.

**Invoked as `/code-ops-suite-run-cost-audit`, or by the model through the `skill` tool as `code-ops-suite-run-cost-audit`.**

**OpenCode runtime note:** Traceless publishing, model-floor enforcement, digest rewrite, index refresh, routing guidance, compaction preservation, the lifecycle plugin, and local documentation MCP registration run automatically. The lifecycle plugin keeps a stable system prefix and writes the cost ledger. Handoff and dispatch notes ride on the next tool result or user turn. First read §1, §12, and §14 of the
`<plugin-root>/CONVENTIONS.md` bundled with this plugin, and specifically the
bounded-wave fan-out rule and the model and effort routing (`§1`), plus the artifact-size length
discipline (`§12`) this skill audits against. Leave the rest of that file unread.
**Mode:** ASSESS · **Consumes:** a completed run's artifact folder, holding the registers,
`DISPATCH_LEDGER.md`, `EXECUTIVE_SUMMARY.md`, and their siblings · **Produces:** `COST_AUDIT.md`
and `RUN_CONFORMANCE.md`.

This skill audits how a finished run spent its budget, not whether its findings were correct.

It is also the **data producer** for the forward-looking half of the same loop. Every stamped
ledger it reads back is what
`node <plugin-root>/scripts/estimate-run-cost.mjs --runs <runs dir> --skill <name>` uses
at the next run's Phase 0, to estimate a dispatch-count range and a model-class mix before the
budget is spent. See the cost levers in the code-ops repository:
[`09-cost-and-scoping.md`](https://github.com/skylarsabo/code-ops/blob/main/code-ops-docs/40%20Engineering/Handbook/09-cost-and-scoping.md).

## Phase 0: the collection

Run `node <plugin-root>/scripts/calibration-metrics.mjs --artifacts <run folder>` for the
raw counts: dispatches, the tier and effort mix where recorded, and artifact line counts. Then
run
`node <plugin-root>/scripts/dispatch-ledger.mjs check --ledger <run folder>/DISPATCH_LEDGER.md`
for the dispatch, redispatch, and failure rates, and for any dangling rows.

The session receipt ledger is the second source, and it is machine-recorded rather than authored.
`node <plugin-root>/scripts/context-audit.mjs receipts --by-arm` groups the sessions by
which context mechanisms were on, so a cost comparison has a control rather than an impression.
In the code-ops repository,
[`MEASUREMENTS.md`](https://github.com/skylarsabo/code-ops/blob/main/code-ops-docs/55%20Operations/MEASUREMENTS.md)
owns the measurement method, and
[`INFRASTRUCTURE.md`](https://github.com/skylarsabo/code-ops/blob/main/code-ops-docs/50%20Platform/INFRASTRUCTURE.md)
owns the switches those arms record.

## Phase 1: the assessment against doctrine

Check receipt coverage before comparing arms. Count a repeated snapshot once and call out unresolved conflicts.
Run `co run cost --root . --runs <runs-dir> --json <output>` for the matched run set.
Use `outcomes` to include retries and unfinished work. Report verified completions separately.
Check `outcomes.delivery.measuredRuns` against `expectedRuns` before quoting combined lead and worker
tokens per verified run. This window starts at runtime initialization and ends at the checkpoint.
Keep unknown coverage visible. Work outside the window remains unmeasured.
Keep uncached input, cache operations and output separate. Reasoning can already be included in output.
Compare workloads with the same model, effort, task and checks. Record missing observations alongside the result.

- **Bounded-wave discipline (`§1`).** Compare the ledger's per-wave dispatch counts against the handful-of-agents-at-a-time rule, and flag any wave that fanned out unbounded.
- **Artifact-size bounds (`§12`).** Run `node <plugin-root>/scripts/co.mjs scan narration <run folder>/EXECUTIVE_SUMMARY.md <other run summaries>`. A HARD hit is an over-length or narrated artifact, and an advisory is a borderline one.
- **Tier and effort mix.** Compare each dispatch's model tier and reasoning effort, taken from the ledger's brief text or the operative transcripts where recorded, against the routing table in `<plugin-root>/reference/subagent-trade-offs.md`. Flag mechanical work routed above the tier its floor requires, and any judgment-bearing dispatch routed below the strong tier. Under-tiered judgment work is a cost finding, not a saving, so price the redispatches and the discarded reports it caused.

## Phase 1a: the routing lens

Read the run's agent-ledger rows: the `*.jsonl` files under `~/.claude/code-ops/agents/` for the
run's sessions (`CODE_OPS_HOME` moves that root), through `ledgerRows` in
`<plugin-root>/scripts/agent-ledger.mjs`. Each `dispatched` row carries `unit`,
`requestedTier`, `requestedEffort`, `appliedModel`, and `flag`. Report the distribution of
requested and applied rungs and efforts. For each unit, run `co route` with the unit's kind,
ambiguity, reversibility, and Scope paths (`node <plugin-root>/scripts/co.mjs route --help`
names them), and compare the rung and effort it prints with the row's. Then raise two flags:

- **Starvation.** A judgment dispatch ran at strong although `co route` said premium because a premium trigger held (a risky surface on a review, high ambiguity with no way back, or a retry after a failed strong attempt). Cite the row and the trigger.
- **Overuse.** Premium dispatches exceed the 25% ceiling of judgment dispatches, or a dispatch ran at premium where `co route` said strong. `routingSummary` prints the `Routing:` line and both advisories over the same rows.

A rung the host collapses (every xai rung is one model) is a recorded collapse, not starvation.

## Phase 1b: the orchestration-discipline score

Write `RUN_CONFORMANCE.md` in the check-row grammar of
`<plugin-root>/reference/artifact-grammars.md`, carrying a check slug, a verdict
of `PASS`, `FAIL`, or `N/A`, and the evidence. Score only what the artifacts decide mechanically.
A rule this run could not violate is `N/A`, never a quiet PASS. There are five checks:
- `ledger-coverage`: every dispatched agent has a ledger row, cross-checked against the `DISPATCH_LEDGER.md` grammar on the same page.
- `no-dangling`: no row is left `dispatched` with no reported, failed, or redispatched successor.
- `tier-routing`: judgment-bearing roles ran at the strong tier, and mech-class work sat at or above its lint-enforced floor (`AGENT_MODEL_FLOORS`, mirrored in `<plugin-root>/reference/subagent-trade-offs.md`).
- `effort-routing`: no low reasoning effort on a review dispatch, and no xhigh on a breadth sweep.
- `artifact-placement`: dated artifacts landed in the vault's `80 Runs/YYYY-MM-DD slug/` when the target repo carries a vault (`§12`). It is `N/A` when the repo carries none.

This score covers discipline, not outcome, and it gates nothing. `calibration-metrics.mjs` reads
the file back so the rates become a trend, and the verdict on the run stays with the lead.

## Phase 2: the report

Write `COST_AUDIT.md` at one page or less, under the `§12` length discipline. Give the **top
three cost drivers**, each with a concrete routing or bounding recommendation, and cite each
recommendation to the `DISPATCH_LEDGER.md` rows or artifact evidence that supports it. Never
report a general impression.

## Done when

- `RUN_CONFORMANCE.md` carries a row for all five checks, each `PASS`, `FAIL`, or `N/A` with the evidence that decided it.
- `COST_AUDIT.md` is produced, and every recommendation cites the ledger row or artifact evidence behind it.
- The report itself passes `node <plugin-root>/scripts/co.mjs scan narration COST_AUDIT.md` clean.
- The report carries the routing lens: the rung and effort distribution against each unit's `co route` result, with every starvation and overuse flag cited to its ledger row or stated as none found.
- The top three drivers are presented first.
