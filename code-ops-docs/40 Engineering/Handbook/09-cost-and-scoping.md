# Cost and Scoping: Fitting a Run to a Budget

This chapter decides how much a run costs and how you hold that cost down. It covers the
four levers you set at Phase 0, the estimate you can read before a run, and the
mechanisms that compress a session's context while it runs. Read it before starting an
orchestrator on an unfamiliar repository.

> Part of the [code-ops handbook](README.md). Companion chapters:
> [03-orchestrators.md](03-orchestrators.md) for the seven orchestrators and their phases,
> and [subagent-trade-offs.md](../Techniques/subagent-trade-offs.md) for when context
> isolation is worth the extra cost.

## Executive summary (stop here if you only need the gist)

Cost in code-ops is a control you hold, not a fixed price. You set it at Phase 0 of any
orchestrator by choosing the orchestrator, the scope, the track, and the check-in
frequency. Two rules cover most of the decision.

1. **Pick the narrowest thing that covers your goal.** Relative cost, largest to smallest:

   ```
   everything (all plugins)  >  everything (one plugin) ≈ research-sweep  >  ship / debug  >  a single skill
   (all 3 plugins)              (one plugin, whole suite)                            (one scoped change)   (one task)
   ```

2. **Start read-only, scope to the riskiest subsystem, then let the consolidated
   checkpoint say what is worth fixing.** A read-only assessment is far cheaper than a
   code-changing run, and it de-risks every downstream phase.

No absolute token numbers appear here on purpose. They age, and real cost scales with
repository size, scope, track, and check-in frequency, all of which you set per run. What
is stable is the ordering and the levers. Measured numbers live in
[MEASUREMENTS.md](../../55 Operations/MEASUREMENTS.md), which is the page that owns them.

---

## 1 · The cost ladder

The orchestrators form a strict cost ladder. From
[03-orchestrators.md](03-orchestrators.md#relative-cost-and-depth):

| Tier | What runs | Relative cost |
| --- | --- | --- |
| `everything` | The cross-plugin superset: all three engineering plugins (code-ops-suite, rigor, privacy-opsec-suite), deduplicated, one consolidated go/no-go | **most expensive** |
| `everything plugins: suite` · `everything plugins: rigor` · `everything plugins: privacy` · `research-sweep` | One plugin's whole suite, end to end | a tier below `everything`, and roughly comparable to one another |
| `ship` / `debug` | One scoped change or one symptom, run at full rigor | much cheaper than a sweep |
| A single skill | One task (`codebase-audit`, `bug-hunt`, `tor-egress-audit`) | **cheapest unit** |

```mermaid
flowchart TD
    E["everything<br/>(cross-plugin superset)"] --> S1["everything plugins: suite"]
    E --> S2["everything plugins: rigor"]
    E --> S3["everything plugins: privacy"]
    E --> S4["research-sweep"]
    S1 --> C["ship / debug<br/>(one scoped change)"]
    S2 --> C
    S3 --> C
    S4 --> C
    C --> K["a single skill<br/>(one task)"]
    classDef big fill:#7c3aed,stroke:#4c1d95,color:#fff
    classDef mid fill:#2563eb,stroke:#1e3a8a,color:#fff
    classDef small fill:#059669,stroke:#064e3b,color:#fff
    class E big
    class S1,S2,S3,S4 mid
    class C,K small
```

The orchestrators do not replace the skills they chain. They sequence them. So the
cheapest correct move is often to run one constituent skill directly. Reach up the ladder
only when the breadth is genuinely needed. When two tiers both fit, prefer the narrowest.

`everything` sits alone at the top because it is the only orchestrator that requires all
three engineering plugins installed, and its own `SKILL.md` calls it "deliberately the
most thorough and most token-expensive option." Reach for it only on a critical
repository.

---

## 2 · The four levers you set at Phase 0

Every orchestrator opens with a scoping checkpoint before any work starts. Four levers
there determine cost. You set them once, up front.

### Lever 1. Track: start read-only

Every sweep offers a read-only track that changes no code. That track is the biggest cost
lever and the biggest risk lever. The name differs by plugin. The shape does not.

| Orchestrator | Read-only track | Full track |
| --- | --- | --- |
| `everything plugins: suite` | `assess-only` (read + document) | `full` (assess → safety net → fix → polish → document) |
| `everything plugins: rigor` | `assess-only` (facts + proven findings) | `full` (also fix / close / improve) |
| `everything plugins: privacy` | `audit-only` (read + document) | `full` (audit → harden → docs/gate) |
| `research-sweep` | local-first, never edits by design | proposes and hands off, still never edits |

A read-only pass skips the safety-net, fix, close, and improve phases entirely, and it
produces the register that tells you whether the expensive phases are worth running at
all. Always assess before you change. Run the read-only track first, then promote to
`full` for the parts the assessment proves worth it.

`research-sweep` is the extreme case: the proposal layer never edits code under any
track. It produces registers and design briefs and hands off to the other three plugins.
Its cost lever is egress, covered under Lever 4.

### Lever 2. Scope: the riskiest subsystem first

Cost scales with how much code each phase reads and reasons over. Narrowing scope cuts
cost close to linearly.

The Phase 0 of `everything` makes the recommendation explicit: scope to "the whole repo,
or the riskiest subsystems first (recommended for large repos; bug-hunting goes deep per
subsystem)." The same applies to every sweep. On a large repository:

- Identify the one or two subsystems where a defect hurts most: authentication, payments, the egress path, the data layer.
- Scope the run to those first.
- Expand only if the first pass surfaces a reason to.

Lever 2 pairs with Lever 1. A read-only assessment scoped to the riskiest subsystem is
the cheapest high-signal starting move in the whole suite.

### Lever 3. Defer the optional deep-dives

Some phases run only if you select them at Phase 0. The two most expensive optional
phases are performance and dependency-upgrade:

- In `everything`, Phase 9 (the improvements) runs only if selected, and `assess-only` skips it.
- In that phase, `performance`, `dependency-upgrade`, and rigor's `improve-measured` ship measured deltas only.

Defer these on a first pass. They are valuable and rarely urgent, and each adds cost
without changing your correctness or security verdict. Run them later, scoped, once the
cheaper phases have shown where they would pay off.

### Lever 4. Check-in level, and egress for research

`everything` sets a check-in level at Phase 0. *Normal* pauses at every phase. *Minimal*
pauses only at the consolidated review and at always-gated items. *Minimal* reduces the
round-trips you mediate and does not loosen the always-gated categories. Security and
authentication, secrets, data migrations, destructive operations, and public contract
changes still stop for approval at any level (code-ops-suite `CONVENTIONS.md §4`). The
lever trades your attention, never safety.

For `research-sweep`, the equivalent lever is egress. The plugin is local-first by
default, and a documentation lookup reads the installed version with no query egress. Web
research is opt-in, granted only at Phase 0, gated behind a checkpoint before any network
request, and logged in `EGRESS_MANIFEST.md`. Leaving web egress off keeps a research run
both cheaper and fully local. See [07-researcher-egress.md](07-researcher-egress.md).

---

## 3 · Pre-run estimation: set the levers against a number

The four levers are judgment calls. `calibration-metrics.mjs` and
[`/code-ops-suite:run-cost-audit`](../../../plugins/code-ops-suite/skills/run-cost-audit/SKILL.md)
both measure a finished run. `scripts/estimate-run-cost.mjs` reads the same evidence
forward. Run it at Phase 0, before you set the levers:

```
node scripts/estimate-run-cost.mjs --runs "<vault>/80 Runs" --root . --skill ship [--model gpt-6.3-astra] [--repo-size 40]
```

Pass the repository root for version 4 estimates. Include the result, dispatch ledger and acceptance ledger in the final checkpoint.
The estimator verifies the saved evidence against the historical contract before counting the run. A result header alone cannot qualify it.

It walks prior run folders, parses their `DISPATCH_LEDGER.md` files with grammar (a) from
[artifact-grammars.md](../Techniques/artifact-grammars.md), and prints two things:

- a dispatch-count range: the minimum, median, and maximum over comparable prior runs.
- a model-class mix: how those dispatches split across the `light`, `mid`, `strong`, and `frontier` rungs, plus `ambiguous`, `unstamped`, and `unclassified` where the record does not say.

Read the range as the shape of the run you are about to start, then choose scope against
it. If the median already sits above the effort you meant to spend, narrow the scope
(Lever 2) or drop to the read-only track (Lever 1) before Phase 1, not at the checkpoint
after the spend. If the mix is heavy on `strong` for work you expected to be mechanical,
the routing is the lever, not the scope.

The tool states four limits itself rather than leaving them to the reader:

1. **It carries no built-in prices.** Finalized v3 runtime receipts can supply observed usage by model. Add `--root <repo> --prices <dated-snapshot.json>` to value that usage with an operator-owned snapshot. The chain must match the finalized contract identity and digest. The result is an attributed observed subtotal, not a provider invoice or proof that every call was observed. Missing usage coverage never becomes numeric zero. Reasoning remains visible for control but is not double-billed on top of output. An unmatched `--model` reports no model-specific estimate instead of falling back to unrelated runs.
2. **Fewer than three comparable runs is a guess, and it says so.** A range drawn from one or two observations is a sample, not a distribution, so the tool prints a caveat block rather than a quiet number. The count is runs that yielded dispatch rows. A run folder whose ledger has no rows is an aborted run, excluded from the range and named, never counted as a run that cost zero.
3. **It learns only from completed contract runs.** A folder carrying `RUN_CONTRACT.json` enters the range only after `RUN_CONTRACT_RESULT.json` records `PASS`. An active or failed contract run is named and excluded, so a partial fan-out cannot become the next run's baseline. Legacy run folders without a contract remain usable.
4. **It never fails a run.** An absent or empty runs directory prints "no prior runs, no estimate" and exits 0. The estimator is advisory by construction, so adopting it costs nothing.

The audit produces the data and the estimator consumes it. Every run that writes a
stamped ledger makes the next run's estimate better. `run-cost-audit` scores the run that
finished, and `estimate-run-cost` prices the one about to start.

For a resumable run, place positive `input`, `output`, and `reasoning` caps in each unit's optional `tokenBudget`. Attribute provider observations with `run-runtime.mjs observe --unit D-NNN --model <id>`. `run-runtime.mjs status` reports observed totals and overruns without loading the receipt history into the model context. A cap is a control signal, not proof that a provider enforced it.

---

## 4 · Measured cost: session receipts and the four context mechanisms

For a checkpointed Codex run, use `node scripts/co.mjs run cost --root . --runs "<run-folder>" --json "<output>"`.
Check the lead status and measured and expected worker counts. Use `outcomes.delivery.tokensPerVerifiedRun`
for combined usage within the run boundaries. `observedPerVerifiedRun` can cover only part of a task.
Keep cache reads, cache writes and uncached input separate.
The [accounting contract](../../35%20Contracts%20and%20Data/CONTRACTS.md#local-worker-accounting)
defines matching, opt-out, conflict handling and legacy recovery.

When a short view omits a needed fact, narrow the source check to its definition and call site.
If the evidence is still incomplete, mark the claim unknown. Include the extra read in the comparison.

The levers above bound a run before it starts. Four mechanisms compress what a session
spends while it runs, and one ledger measures whether they worked. All four are on by
default, and each has one named off switch. A user or a repository sets a switch in the
`env` block of a `.claude/settings.json`, and any of `off`, `0`, or `false` turns the
mechanism off.

| Mechanism | What it does | Reach it with | Off switch |
| --- | --- | --- | --- |
| Session receipt | Appends one row per session to `~/.claude/code-ops/session-receipts.jsonl`: tokens by class, tool calls, model mix, wall time, and which arms ran | `co context audit receipts` | `CODE_OPS_RECEIPTS` |
| Output digest | Rewrites an allowlisted Bash command into a `digest.mjs` run, so tool output enters the context compressed and receipted | `co context digest -- <cmd>` | `CODE_OPS_DIGEST` |
| Symbol index | Answers a structural question with `file:line` anchors instead of a file read, and re-indexes an edited file after every write | `co context query find\|callers\|callees\|blast <symbol>` | `CODE_OPS_INDEX` |
| Ladder card | Hands an implementer-class subagent the code-economy ladder as a card of at most ten lines | (automatic, at `SubagentStart`) | `CODE_OPS_LADDER_CARD` |

The session receipt is the measurement instrument for the other three. Its row records
`arms`, meaning which of `CODE_OPS_DIGEST`, `CODE_OPS_LADDER_CARD`, and `CODE_OPS_INDEX`
the session ran under, plus `contextAtEnd`, the tokens the last assistant message carried
in. `co context audit receipts --by-arm` groups rows by that record and prints per-session
means, so an arm reads against its control, which is a run with the switches off. Add
`--all` to read across every project directory, and `--json` for machine-readable output.

The ledger is a home-directory file on purpose, so it can never be committed by accident.
It sends nothing off the machine and it fails open. Nothing purges on its own. Run
`co context audit receipts --purge-before <ISO date>` to rewrite the ledger keeping rows
at or after a date, which reports the count removed.

Read the whole session rather than the ledger with `co context audit`, which parses the
host's local session transcripts and reports exact token usage by class, context
characters by tool, Bash output by command family, repeat reads, and the largest results.
Output is sanitized by default, and `--raw` keeps truncated commands and paths for local
inspection.

Two further habits cut spend at the source. Read a file's outline before its body with
`co context skim <file>`, then read `--range A,B`. Check a diff against the code-economy
ladder with `co scan overbuild --git <range>`, which is advisory on every tell except an
unrecorded dependency.

For the switch values and the store paths, see
[INFRASTRUCTURE.md](../../50 Platform/INFRASTRUCTURE.md). For the exact contracts, see
[CONTRACTS.md](../../35 Contracts and Data/CONTRACTS.md). For the measured baseline and
the pre-registered comparison, see
[MEASUREMENTS.md](../../55 Operations/MEASUREMENTS.md).

---

## 5 · Let the consolidated checkpoint decide what to fix

The cheapest fix run is the one you scope after you have seen the findings. Every
orchestrator separates finding, which is read-only and cheap, from fixing, which changes
code and is expensive, with a checkpoint in between.

`everything` makes this its centerpiece. Phase 6, the consolidated review, is the main
go/no-go. By then every assessment and preparation phase has run: map (Phase 1),
ground-truth and test-trust (Phase 2), prove (Phase 3), leak-audit (Phase 4), and
safety-net (Phase 5, which writes characterization tests and changes no production code).
They produce one prioritized, CONFIRMED-led picture with every register re-validated
against current `HEAD`. You approve a remediation plan and an automation level there, and
only the approved items reach the expensive fix phases from Phase 7 onward.

```mermaid
flowchart LR
    A["Read-only phases<br/>(cheaper)"] --> B{"Consolidated<br/>checkpoint"}
    B -->|"approve subset"| C["Fix only what's<br/>worth it (expensive)"]
    B -->|"defer / drop"| D["Stop or narrow"]
    classDef ro fill:#059669,stroke:#064e3b,color:#fff
    classDef gate fill:#d97706,stroke:#78350f,color:#fff
    classDef fix fill:#dc2626,stroke:#7f1d1d,color:#fff
    class A ro
    class B gate
    class C,D fix
```

The workflow this enables:

1. Run the read-only track (Lever 1), scoped to the riskiest subsystem (Lever 2), with deep-dives deferred (Lever 3).
2. Read the register at the consolidated checkpoint. Findings arrive ranked and CONFIRMED-led, each on a track: `NOW-SAFE`, `NEEDS-REVIEW`, or `NEEDS-DESIGN`.
3. Approve only the subset worth the spend. The fix phases then run against that subset alone, per the automation level.

See [04-registers-and-freshness.md](04-registers-and-freshness.md) and
[05-evidence-and-tiers.md](05-evidence-and-tiers.md) for the tracks and the tiers. Keeping
the registers fresh is also a cost control. A finding fixed earlier in a run is stamped
`OBSOLETE-AT <sha>` and never re-shown, so you never pay to re-work something already
closed.

---

## 6 · Subagents: cheaper context, not free

The orchestrators run an adaptive loop that fans out parallel subagents per unit of work
(code-ops-suite `CONVENTIONS.md §1`, and the same loop in rigor `§1`, privacy `§1`, and
researcher `§1`). Read-only analysis parallelizes freely. Code edits are conflict-aware,
running in parallel on disjoint file sets and serially on shared or dependent ones.

Subagents isolate context. Each specialist works in its own window, so a deep
investigation into one subsystem does not crowd out the rest of the run, and a breadth
sweep can run at a lower tier while synthesis and review stay at a higher one (rigor
`§A`). That isolation is what makes deep, per-subsystem work tractable.

Isolation is not free. Spinning up a subagent re-establishes its working context, so more
agents means more total tokens even when each one is focused. The trade-off:

- **Isolation pays off** when the units of work are genuinely independent and each is large enough that keeping them separate avoids context thrash. Examples are `bug-hunt` going deep per subsystem, and the five privacy leak audits running in parallel.
- **Isolation costs more than it saves** when the work is small, tightly coupled, or could be one focused pass. Spawning many small agents multiplies setup cost for little independence gained.

So narrowing scope (Lever 2) is doubly economical. Fewer subsystems means fewer subagents
and less code per subagent. For the full decision framework, see
[subagent-trade-offs.md](../Techniques/subagent-trade-offs.md). For keeping spend linear
across a long run, see [context-hygiene.md](../Techniques/context-hygiene.md).

---

## 7 · A budgeted run, end to end

Putting the levers together for a large, unfamiliar repository on a tight budget:

1. **Do not start with `everything`.** Start with the one plugin whose lens matches your goal: `everything plugins: rigor` for proven correctness, code-ops `everything plugins: suite` for breadth hardening, `everything plugins: privacy` only if the repository has anonymity or opsec needs.
2. **Take the read-only track** (`assess-only` or `audit-only`), scoped to the riskiest subsystem, with deep-dives deferred and web egress off.
3. **Read the register at the checkpoint.** Approve only the subset worth fixing.
4. **Promote to `full` for that subset only.** Run the fix phases under `gated`, or `auto-safe` for NOW-SAFE items. Always-gated categories still stop for you.
5. **Run the deferred deep-dives later, scoped**, only where the assessment showed they would pay off.
6. **Reach for `everything` only when** you genuinely need all three plugins on a critical repository. Even then, narrow scope at Phase 0 and consider *minimal* check-ins to bound your own time, never the safety gates.

Every level above a single skill is checkpointed. You can lower depth and check-in
frequency at Phase 0 and stop at any phase boundary, which is why cost is a control you
hold rather than a fixed price.

---

*Verified-at: b0ffede*
