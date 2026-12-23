# Changelog — rigor

## 3.9.3
- Folded the pending `changelog.d/` entries into this file. Plugin behavior is unchanged.

## 3.9.2
- The `tracer` and `verifier` agents pin `claude-opus-5-6`. Opus 5.6 needs host CLI 2.1.354 or later and 30-day data retention. The vendored `scripts/model-tiers.mjs` binds the Anthropic `mid` rung to `claude-sonnet-5-6` and `strong` to `claude-opus-5-6`. The 5.5 ids stay accepted at their rungs.
**Changed**
- Refresh the vendored artifact-grammars reference with the not-dispatched marker section.
- The `tracer` and `verifier` agents pin `claude-opus-5-5`, matching the rebound Anthropic strong rung. The vendored `scripts/model-tiers.mjs` carries the new tier table.
- The `tracer` body tells the agent to return its report as the final message, which the suite `subagent-report` hook saves to the brief's `Report path:`.
- The `subagent-report` hook saves a report only for an agent with no `Write` or `Edit` tool, decided from the agent file's `tools:` line or, where a host strips that line, a frozen set of the read-only suite agents. A write-capable agent gets no save. The pinned `report-persistence` passage now says the hook saves a read-only agent's report and the lead writes it only where the hook does not.
- The verifier agent body adds shell guidance: scripts from a file under the host .tmp, an explicit timeout for long commands, no background process left running. Vendored scripts refreshed.
- The `tracer` agent checks four false-positive classes before it keeps a finding, and cites the line that shows the one that applies: a defect that predates the change under review, a security finding that crosses no privilege or trust boundary, throwaway code, and a case handled elsewhere or intentional. The `verifier` agent is unchanged, because an executed repro outranks a class.
- `deep-review` refutes each concern with three refuters, one per lens (reachability, impact, defenses). The vendored `scripts/refutation-tally.mjs` counts their votes. A concern below PROBABLE is not Blocking, and each drop or downgrade cites the refuting guard.
- Agent report caps no longer allow a report to drop a failed check, an assumption, or an untested item. Each is stated even past the cap.
- The vendored `route-unit.mjs` now routes a review unit to medium effort below high ambiguity. A refutation unit still routes to high effort.
- Vendored `route-unit.mjs` adds `AGENT_ROUND_BUDGET` and `defaultRoundBudget`, the per-agent default Round budgets that `co brief` prefills.
The vendored `co.mjs` routes `co run retention` and `co run retention-check`.
- Refresh the vendored `route-unit.mjs`, which adds route rule 3a for bounded execution units. This plugin's agents route as before.
- `reference/artifact-grammars.md` states that a documentation manifest domain stores no digest. Documentation digests are retired (ADR 0008).
The vendored `co.mjs` gains the `recall` command.
- `co.mjs` lists `co build-graph`, which runs only in the code-ops repository and prints "not bundled here" from an installed plugin.
- The Workflow fan-out section admits an opt-in from an operator-invoked skill whose own instructions call Workflow, for fan-outs of three or more independent units. Every `agent()` call names a suite agent type.
- Skill and agent descriptions are shorter, to cut session-start context.
- Vendored `co.mjs` adds the `gh`, `fetch`, `until`, `each`, and `show` commands.
- The `verifier` agent body now carries the run-proof receipt rule for every repro, mutation, or benchmark.
- Use Astra 6.3 for premium OpenAI work and support it as an explicit frontier signer. Keep Sol 6.2 as the default lead and preserve historical model records.
- OpenAI routing now uses Sol 6.2 for mid, strong, and the default frontier lead. Astra 6.2 serves premium dispatches and bounded frontier work. Existing Sol 6.1 and Astra records keep their tier eligibility.

## 3.8.1
- Share import resolution between source parsing and cached edge updates.
- Stream command output during receipt verification so verbose commands retain their actual exit status.
- Recognize citations to files whose names start with a hyphen. Use the full path when checking proof and enforcement fields.

## 3.8.0
- Match a recorded execution receipt against an expected command, revision and exit status without running the command.
- Record an unknown revision when HEAD changes during a check.

## 3.7.1
- Point verifier scratch at the host folder's `.tmp`; refresh vendored scripts.

## 3.6.2
- The vendored `scripts/model-tiers.mjs` binds the Anthropic `light` rung to `claude-haiku-5-5` and carries the corrected Claude price notes.

## 3.6.1
- The vendored `co.mjs` lists the new `co churn` command. This plugin does not bundle `churn.mjs`, so `co churn` reports that it is not bundled here.

## 3.6.0
- The vendored `scan-overbuild.mjs` reads removed lines and prints a touched-file delta advisory after its tells. Each touched source file reads `IMPROVED`, `WORSE`, `MIXED`, or unchanged by the pass-through shape and the exported-helper pattern in its removed lines. The advisory adds no hit and never changes the exit code.

## 3.5.2
- The vendored `route-unit.mjs` exports the contract kind table and the unit sizes that `run-contract.mjs` reads, and the bundled `artifact-grammars.md` reference lists the optional unit `size` and `roundBudget` fields.

## 3.5.1
- `route-unit.mjs` classifies `scripts/doctrine-passages.mjs`, `scripts/layout-manifest.mjs`, and `scripts/check-duplication.mjs` as the gate-script surface, because lint check 14 and check 7 now read the pinned doctrine passages and the layout paths from those files.

## 3.5.0
- The fix-prove-guard loop replaces the report-never-fix rule with the touch-improve rule. An operative leaves every touched file better in modularity, performance, and quality. It fixes defects found in touched code in the same change. It reports problems outside touched files as follow-ups.

## 3.4.3
- The vendored model ladder note names the host compact near 184,000 tokens, at 72 percent of the 256,000-token window.
- The code standard says to leave changed code better than you found it, inside the change, in modularity, performance, and quality.

## 3.4.2
- The vendored model ladder note names the suite compact at 150,000 tokens.

## 3.4.1
- The vendored model ladder routes Codex/OpenAI mid and strong agents to Sol 6.1 and premium dispatches to Astra.

## 3.4.0
- The tracer and verifier Contracts require `Unit:`, `Tier:`, `Effort:`, and `Route basis:` brief lines, so the lead sets the rung and effort per dispatch. The verifier routes as refutation and the tracer as judgment at minimum.
- The vendored `route-unit.mjs` strips `file:line` anchors from Scope paths, matches surfaces case-insensitively, and applies a per-agent minimum kind.

## 3.3.10
- The vendored scripts gain `route-unit.mjs`, the dispatch router behind `co route`, and the updated `model-tiers.mjs` with a premium binding per provider.

## 3.3.9
- The vendored `co.mjs` gains the `docs distill` verb, kept byte-identical with the root script.

## 3.3.8
- New `CONVENTIONS.md` §13, Workflow fan-out: when a Workflow may run, how batches enter the dispatch ledger, and the per-call rules.

## 3.3.7
- The vendored `co.mjs` routes `co snapshot`, which runs where code-ops-suite bundles it.

## 3.3.6
- The vendored `co.mjs` routes `co agents settle` and `co burndown`, which run where code-ops-suite bundles them.

## 3.3.5
- The vendored `co.mjs` gains the `agents` domain, so `co agents pending` lists background agents that have not reported.

## 3.3.4
- Vendored `co.mjs` adds the `docs relocate` verb.

## 3.3.3
- Vendored `co.mjs` adds the `docs gate` verb.

## 3.3.2
- Vendored `co.mjs` adds the `decide promote` and `program close` verbs.

## 3.3.1
- Vendored `co.mjs` adds the `program split` and `program merge` verbs.

## 3.3.0
- `tracer` and `verifier` declare `claude-sonnet-5-5` at effort `high`, the Claude strong rung. Vendored `model-tiers.mjs` binds that rung to Sonnet 5.5.

## 3.2.3
- The vendored `co.mjs` gains the `program` domain from code-ops-suite 2.15.0.

## 3.2.2
- The vendored `co.mjs` gains the `board` domain from code-ops-suite 2.13.0.

## 3.2.1
- The vendored `citation-lib.mjs` resolves a `file:line` citation whose path holds a comma, and re-checks confinement after widening a spaced or comma path, so an escaping path such as `../a,b/x.md:1` reads AMBIGUOUS instead of FRESH.

## 3.2.0
- Section 4 of `CONVENTIONS.md` adds the operator-shell rule: a neutral command goes in a `bash` block, and a PowerShell-only command goes in a copy-only `powershell` block in PowerShell 5.1 syntax.
- A new pinned passage requires every reply to link each repository file, run folder, open-item pointer, and PR it names.
- The vendored `co.mjs` adds `co brief <plugin>:<agent>`.

## 3.1.4
- The vendored `cli-lib.mjs` adds `exitOnHelp`, so the vendored `preflight.mjs`, `repo-map.mjs`, and `import-graph.mjs` print their usage line and exit 0 on `--help` or `-h`.

## 3.1.3
- The vendored `co.mjs` adds the `run open` and `handoff live` verbs, which route to `handoff-state.mjs`.

## 3.1.2
- The vendored `citation-lib`, `symbol-lib`, and `cli-lib` pass `noUncheckedIndexedAccess` through guards and destructuring. Their behavior is unchanged.

## 3.1.1
- The verifier agent always writes its report to the brief's Report path, which its Contract requires.
- Skill descriptions are 160 characters or fewer, under the new lint cap.
- The vendored `cli-lib.mjs` owns the shared spawn and hash helpers; `run-proof` and `check-proof-integrity` use them.

## 3.1.0
- The vendored artifact grammar reference now starts `RUN_CONTRACT.json` with `run-contract.mjs init`.

## 3.0.0
- Breaking: the plugin ships 9 skills.
- `deep-review` takes `bar: verified` (the default) or `bar: standard`, which absorbs the former `code-ops-suite:pr-review`. `scan-overbuild` is now vendored with the plugin.
- `consistency-closure` is removed. Use `code-ops-suite:normalize concept <name>`.
- `rigor-sweep` is removed. Use `code-ops-suite:everything` with `plugins: rigor`.

## 2.20.1
- The changelog drops a placeholder entry and repeated version headings. Structural lint now rejects both.

## 2.20.0
- The tracer and verifier agents carry a typed `## Contract` section.
- Skills read only the CONVENTIONS sections they cite, plus the writing standard. bug-hunt, quality-scan, ground-truth, and regression-hunt consult the atlas and the symbol index when code-ops-suite is installed.

## 2.19.0
- A strict CONFIRMED proof must resolve to an `RCPT-NNN` receipt in `RUN_RECEIPTS.md` with a matching exit code, an in-tree file other than the register, or a quoted test name in a test file. An unexecuted command no longer counts. `--receipts` names the ledger.
- `bug-hunt`, `quality-scan`, and `deep-review` end on a strict `finding-rigor` check that lint pins. `deep-review` now writes `FINDINGS_REGISTER.md`.
- The checker adds a `consistency` profile and `--min-items`. `fix-verified` re-tiers a CONFIRMED item to PROBABLE unless a kept repro still fails. `improve-measured` keeps a change only when the ranges sit more than one median absolute deviation apart or the delta clears the stated threshold.
- Convention §6 states what a Proof holds for CONFIRMED and lower tiers.

## 2.18.24
- `tracer` and `verifier` each carry a 400-word report cap; the verifier's cap binds a report it returns inline. Lint check 25 now requires a `Report cap:` line on every agent, between 100 and 800 words.
- The artifact-grammars reference documents the optional Run Contract `orchestration.singleUnitReason`, which lowers the two-operative floor to one.

## 2.18.23
- Each skill reads only the convention sections its opening paragraph names.

## 2.18.22
- Select agent roles, models, and reasoning effort by assigned work while retaining quality floors and independent acceptance.

## 2.18.21
- The sibling-runtime paragraph names the dispatch guard beside the digest, index refresh, ladder card, receipt, and handoff card, so the list matches what `code-ops-suite` now registers.

## 2.18.20
- The changelog no longer carries a duplicated `2.18.19` heading or the leftover placeholder bullets from the version bump script.

## 2.18.19
- The vendored `revalidate-register.mjs` reads the Severity field value alone, so a composite line such as `Severity: medium · Confidence: high` no longer reads as load-bearing and deflated at once. Its anchor grammar accepts a doubled-backtick span, so an anchor copied from a line that contains a backtick parses; a backslash is still not an escape. The resolver it shares with the handoff checker ships beside it as `citation-lib.mjs`.
- The bundled `reference/artifact-grammars.md` reserves the `LEAD-` prefix for lead-authored findings, because nothing mints ids at merge time and a lead-filed finding collided with a slice id, and documents the optional `context.maxScopeShare` contract field.

## 2.18.18
- The vendored `revalidate-register.mjs` reads a register citation whose path carries spaces in unquoted prose, a Location field, a markdown link target, bold, or quotes. The longest space-joined extension that names a real in-root file wins over a shorter tail, so a same-named file elsewhere no longer captures the citation. Escaping, traversal, and dot-segment forms still read AMBIGUOUS.
- The bundled `reference/artifact-grammars.md` states that a version 4 contract-bound `add` records `runId` in the dispatch journal, and that replay rejects a journal mixing bound and unbound adds.

## 2.18.17
- The vendored `revalidate-register.mjs` reads a backslash traversal, a backslash drive letter, a traversal before a dot-led or dash-led segment, an in-root symlink to an outside target, and an escaping prefix longer than its scan window as AMBIGUOUS instead of FRESH.
- The vendored `co.mjs` lists the `check handoff` verb, which resolves where `code-ops-suite` ships its checker.
- `CONVENTIONS.md` names the `code-ops-suite` handoff card among the session mechanisms.

## 2.18.16
- The plugin now bundles the artifact grammars as `reference/artifact-grammars.md`, and `CONVENTIONS.md` cites that copy for the register and ledger grammars.
- The conventions link the writing standard and the switch list as documents in the code-ops repository, and the README links the handbook and measurement pages the same way.
- The vendored `run-proof.mjs` writes a plugin-relative replay command into `RUN_RECEIPTS.md`, and the vendored `skim.mjs` usage line names no repository path.

## 2.18.15
- The vendored `revalidate-register.mjs` now reads a citation whose first segment starts with a dot, such as `.github/workflows/validate.yml:1`, as the whole path instead of dropping the dot and reporting AMBIGUOUS.

## 2.18.14
- The pinned report-persistence passage now states that a brief's report path governs over any default reporting instruction in an agent definition.
- The `verifier` writes its full report to a report path its brief names and returns only a pointer, and otherwise returns the report inline. It still never edits the source under evaluation.
- The `verifier` and `tracer` bodies name the shell, file-write, search, and file-read tools by capability instead of by host tool name, and the generated role contract header states each role's write capability.

## 2.18.13
- New pinned `CONVENTIONS.md` §12, Code standard. It carries the house code standard's core clause: design every change first, write the smallest correct solution, abstract only on evidence, measure before micro-optimizing, comment reasons, verify in proportion to risk, and never repeat an unchanged check.

## 2.18.12
- The pinned report-persistence passage now has an operative with a write tool write its report to the path its brief names and return only a pointer, while a read-only operative still returns its report inline for the lead to persist. The pinned shape-gate passage now fails a missing, empty, or malformed report file exactly as it fails a malformed inline report.

## 2.18.11
- `revalidate-register` now reads citations with bracketed route segments such as `[id]` and `[...slug]` and route groups such as `(auth)` as the full path, instead of reporting an in-repo file as escaping root. A register item citation inside backticks may also carry spaces in its path. Refutation receipts now read their cited path and line correctly, so a valid REFUTED receipt passes and a traversal citation still fails confinement.

## 2.18.10
- Substantive workflows inherit the enforced lead-and-operative work graph, portable tier-floor carriers, and host-specific runtime capability disclosures. The read-only tracer now uses only its declared search and read tools.
- Portable preflight now reads rendered model-floor carriers, and the shared command router exposes the security-chain compiler when the containing package bundles it.

## 2.18.9
- `rigor-sweep` uses the v3 run contract when the runtime is available, records partial acceptance at checkpoints, and resumes from bounded runtime status instead of replaying prior prose.

## 2.18.8
- Documentation sweep: the README and all eleven skill pages are rewritten onto the house writing standard, with no em-dashes and no semicolons in prose, and the README gains a context-economy section naming `co.mjs context skim` and the suite's default-on hooks with their off switches. No phase, checkpoint, script invocation, or `CONVENTIONS.md` citation changed.
## 2.18.7
- `CONVENTIONS.md` and both agent definitions rewritten to the house writing standard: no em-dashes and no semicolons in prose, one instruction per sentence, and headings as noun phrases. Meaning and every section id are unchanged. §1 now names the session mechanisms that are on by default and their off switches, and `skim.mjs` is named where the skim rule asks for it.

## 2.18.5
- Vendored `repo-map.mjs`, `import-graph.mjs`, and `symbol-lib.mjs` refreshed: the map and the graph now read their definition rules and their import extraction from the shared library instead of their own copies. Output is unchanged.

## 2.18.4
- Vendored `check-autofix-scope.mjs` and `cli-lib.mjs` refreshed: the gate parses its flags through the shared library, with every flag, exit code, and message unchanged.

## 2.18.3
- Vendored `preflight.mjs` refreshed: it prints `ctags` and `codegraph` as detected capabilities, present or absent, never as a requirement.

## 2.18.2
- Vendors `symbol-lib.mjs` beside `skim.mjs`, which now imports its definition rules from it.

## 2.18.1
- Vendored `co.mjs` refreshed: its verb table gains `scan overbuild` and `scan deferrals`, whose scripts ship in code-ops-suite.

## 2.18.0
- The fix loop carries the ordered objective and the code-economy ladder, pinned byte-identically with the code-ops-suite and privacy-opsec-suite conventions.

## 2.17.3
- Vendored `co.mjs` refreshed: its verb table gains `context digest`, whose script only code-ops-suite bundles. No behavior in this plugin changes.

## 2.17.2
- Vendors `skim.mjs` so `<plugin-root>/scripts/skim.mjs <file>` prints a file outline with line ranges, and an operative reads a range instead of the whole file.

## 2.17.1
- Vendors `co.mjs` and `cli-lib.mjs` so `<plugin-root>/scripts/co.mjs` resolves in every plugin.

## 2.17.0
- Every operative batches independent tool calls in one round, `tracer` carries the dense-report clause the other agents already had, and `verifier` phrases repro questions as bug questions and strips base64 from quoted output.
- Conventions carry the finish-the-turn check, and the fix loop keeps changes and committed tests to what the task asks.

## 2.16.4
- The shipped deep-review workflow example now pins checkout and the Codex action to reviewed immutable commits.

## 2.16.3
- Documentation references now resolve through the repository's sole `code-ops-docs/` hub after the handbook and techniques migration.

All notable changes to this plugin are documented here. Versions track
the source plugin manifest and matching marketplace entries.

## 2.16.2
- **`run-proof.mjs` spawns npm-style `.cmd`/`.bat` shims on Windows** — same fix as code-ops-suite 1.43.6 (the script is vendored into both plugins): `record`/`verify` now rewrite a resolved `.cmd`/`.bat` shim to `cmd.exe /d /s /c` with escaped arguments, so a verifier's `npm run ...` gate chain writes its receipt on win32 instead of failing with 127/EINVAL. Original tokens are recorded, replay screening is unchanged, and a missing command still exits 127 with no receipt.

## 2.16.1
- **Tier-floor carrier for hosts that ignore agent frontmatter** — `scripts/preflight.mjs` now prints every bundled agent’s declared tier floor at Phase 0, so the floors are visible on any host. A new `CONVENTIONS.md` bullet makes the lead route each dispatch at or above its floor by hand where the host ignores `model:` frontmatter, and `run-cost-audit` records a below-floor dispatch as a `tier-routing` FAIL.

## 2.16.0
- **New `CONVENTIONS.md` §11, Writing standard** — findings, registers, and summaries follow one house standard. The section pins one term per concept, active voice, and one instruction per sentence. It caps instructions at 20 words and explanation at 25. Clarity outranks conformance, so a writer who breaks a rule states why. Full rules live in `code-ops-docs/40 Engineering/Techniques/writing-standard.md`.

## 2.15.0
- **Model routing is quality-first** (`CONVENTIONS.md` §1): invariant reasoning, bug hunting, root-cause analysis, review, and every other judgment-bearing dispatch run on the stronger model; the faster model is reserved for mechanical breadth sweeps and transcription-style migration. A weak trace or a redispatched report costs more than the stronger model does.

## 2.14.4
- **Tier discipline is enforced at the operative boundary** (`CONVENTIONS.md` §A, `agents/tracer.md`, `agents/verifier.md`): CONFIRMED requires an executed repro or trace in the operative's own transcript; a statically-argued finding caps at PROBABLE and promotion is the orchestrator's call.
- **Refutation panels are staffed by distinct lenses** (`CONVENTIONS.md` §I): identical skeptics repeat one another's misreads, so panel seats are assigned by lens — correctness, configuration-reading, reachability — rather than duplicated.
- **Operative reports are persisted in the turn they land, and gated on shape before their unit counts as covered** (`CONVENTIONS.md` §1).

## 2.14.3
- **Refutation receipts are keyed at line start** (vendored `revalidate-register.mjs`): an ID cited mid-sentence in a round note is prose, not a receipt. Keyed mid-line, such a note attached itself to the finding it cited as an extra verdict, and a `REFUTED` word in explanatory prose could fail a strict item whose actual panel line said SURVIVED.

## 2.14.2
- **`CONVENTIONS.md` dispatch-ledger passage synced** to the stamped `role@model` row form and extended with the write-at-dispatch atomicity clause; the passage is now pinned byte-identically across plugins by `SHARED_PASSAGES` in `scripts/lint-plugins.mjs`.
- **Vendored `revalidate-register.mjs` re-synced** from the canonical `scripts/revalidate-register.mjs` for the widened, heading-anchored item-ID grammar.

## 2.14.1
- `CONVENTIONS.md` §10 notes that a `FINDINGS_REGISTER.md`-shaped artifact is checked against its own per-entry length budget rather than the flat `EXECUTIVE_SUMMARY.md`-style cap, cross-referencing the new `code-ops-docs/40 Engineering/Techniques/artifact-grammars.md`.

## 2.14.0
- **Skills are model-invocable.** Removed `disable-model-invocation: true` from all skill frontmatter; the harness routes slash input through the Skill tool, and the flag made every skill uninvocable there and blocked scheduled-task invocation. Routing discipline now lives in each skill's "Use when" description, the session routing card, and each skill's own checkpoints — no auto-merge, ever.

## 2.13.2
- **Named executors extended to the remaining leaf skills.** `safety-net`, `regression-hunt`, `quality-scan`, `test-suite-audit`, `improve-measured`, `consistency-closure`, and `fix-verified` now name `tracer`/`verifier` for their investigation, repro, and measurement phases, matching the pattern already applied to `rigor-sweep`/`bug-hunt`; `ground-truth` (bounded toolchain runs) and `deep-review` (already named) are unchanged.

## 2.13.1
- **`bug-hunt` Phase 1/2 name the `tracer`** for invariant extraction and the control/data-flow trace, matching the executor-naming already used in the orchestrators' Phase 0.

## 2.13.0
- **`tracer` and `verifier` doctrine clauses pinned against drift** (`SHARED_PASSAGES` extended to `plugins/*/agents/*.md` in `scripts/lint-plugins.mjs`) — escalate-don't-guess, secret redaction, and dense/evidence-cited-report wording normalized across all eight operative agent files and gated so a partial edit fails lint.
- **Phase-0 detection named to an operative.** `rigor-sweep` now dispatches a `tracer` to detect the stack/size, whose summary plus `REPO_MAP.md` feed the next phase — matching the bundled-subagent voice already used elsewhere in these conventions (`§1`).
- **`EXECUTIVE_SUMMARY.md` length bound added to `§10`.** The run summary caps at roughly one page — top findings and coverage only; detail lives in `FINDINGS_REGISTER.md`.
- **New `import-graph.mjs` vendored in** (`scripts/vendored-manifest.mjs`), alongside `preflight.mjs` and `repo-map.mjs`.

## 2.12.0
- **`revalidate-register.mjs` hardened** — its git call now runs under a child-process timeout, blank/whitespace flag values are rejected, and unknown flags exit 2 instead of being silently treated as filenames.
- **`preflight.mjs` rejects unknown flags** (exit 1) instead of ignoring them.
- **`run-proof.mjs`, `check-proof-integrity.mjs`, `check-autofix-scope.mjs`, and `lib-docs.mjs` reject blank/whitespace flag values** and document their exit contract in a header comment; `run-proof`'s proof-command execution stays deliberately unbounded.

## 2.11.0
- **New `scripts/repo-map.mjs` generator** (vendored from code-ops-suite) — produces a per-repo inventory (`git ls-files -z`) with per-language top-level definition extraction at exact line numbers, announced truncation/binary/unreadable-file handling, and a HEAD-sha freshness stamp.
- **`Map once, search to deepen`** doctrine bullet added to `CONVENTIONS.md` (SHARED_PASSAGES-pinned, id `map-once`) — Phase 0 generates `REPO_MAP.md` once per run and every operative brief gets its path, consulting it before search.
- **`universal-ctags` optional-tool mention** added to `CONVENTIONS.md` §2 — an optional accelerant for symbol-to-location lookups, used if installed, never required.
- **Phase-0 repo-map wiring** — `rigor-sweep` runs `repo-map.mjs` after `preflight.mjs` passes and hands the resulting `REPO_MAP.md` path to every operative brief; a failed generation is a noted advisory, not a blocker.
- **`repo-map.mjs` and `preflight.mjs` reject empty or whitespace-only flag values at parse** — previously `--max-file-kb ""` produced an all-skipped map with exit 0, and `--artifact-dir ""` silently skipped the writability probe.
- **`preflight.mjs`'s tool probe falls back to a `where` PATH lookup on Windows** so `.cmd`/`.bat` shims (npm-style tools) resolve without a shell.
- **`REPO_MAP.md` added to the Standard filenames artifact list.**

## 2.10.0
- **Operative-failure ladder** added to `CONVENTIONS.md` (SHARED_PASSAGES-pinned; same rationale as code-ops-suite 1.19.0): a dispatched `tracer`/`verifier` that cannot complete its brief escalates through an ordered ladder instead of guessing.
- **`DISPATCH_LEDGER.md` convention** — `revalidate-register.mjs` (vendored) gains the advisory `--dispatch-ledger` cross-check.
- **Report-ingestion gates** added to `rigor-sweep`.
- **`scripts/preflight.mjs`** (vendored from code-ops-suite) wired into `rigor-sweep` as a Phase-0 gate.

## 2.9.2
- **Agent doctrine hardening.** `tracer` now tiers its findings CONFIRMED/PROBABLE/SPECULATIVE (`§A`), cites the verbatim-Anchor evidence format (`§E`) alongside its `file:line` rule, and cross-references its refutation mode to the disconfirmation pass (`§B`). Both `tracer` and `verifier` escalate ambiguity or out-of-scope work to the orchestrator instead of guessing; `verifier` reports stay dense and evidence-cited, no raw output dumps beyond the receipt.

## 2.9.1
- **Codex distribution.** The repository now renders a tracked native Codex package from this canonical source, with the same workflow content and an explicit per-skill manual-invocation policy.

## 2.9.0
- **Token economy.** Read-once CONVENTIONS clause; pre-filter-first register reads; refutation-panel economy in `§I` (receipt-verified SURVIVED verdicts are not re-paneled on re-runs; panelist handoff is the finding block + cited region, never the full register). Cores pinned in SHARED_PASSAGES.

## 2.8.0
- **CONVENTIONS restructured for clause visibility.** `§B` (disconfirmation) and `§I` (independent refutation) are now numbered protocols — one kill-question / one rule per line — with the intent-annotation and locate-the-handler bodies byte-identical across the three plugins that carry them (pinned by lint #14). Two worked micro-examples added: a correctly-tiered finding contrast in `§A` and a panel-tally line in `§I`.

## 2.7.0
- **Weak-model gate batch.** The vendored `revalidate-register.mjs` gains `--strict --profile finding-rigor` — schema completeness plus **CONFIRMED requires a resolvable Proof** (cited file exists, backticked command, or a test name that greps in the tree; else "attach a resolvable proof or downgrade to PROBABLE"), the Panel-exempt severity floor, refutation receipts, `--consumed` terminal states, and the `<REDACTED-LINE>` anchor carve-out.
- **New `run-proof.mjs`** — the `verifier` records every repro/mutation/benchmark through it (`RUN_RECEIPTS.md`); `fix-verified` Phase 0 replays receipts and fails a fix whose repro no longer exits the same way. Fabricated tool output stops being cheap.
- **New `check-proof-integrity.mjs`** — `safety-net` pins its characterization tests in `PROOF_MANIFEST.md`; the §H regression guard verifies pins, so the canonical weak-agent cheat (edit the failing proof test until green) is a loud `PROOF-AMENDED` event that demotes the fix to NEEDS-REVIEW, never a silent pass.
- **`check-autofix-scope.mjs`** wired into the §4 auto-safe lane with `--require-test`.
- **Producers self-check:** `bug-hunt`, `quality-scan`, and `consistency-closure` gate their Done-when on a clean revalidate pass of the finished register (lint #13 guards the wiring); `fix-verified` gates its updated register on `--consumed`.

## 2.6.1
- **Doctrine line untethered from a model name** (CONVENTIONS line 3, as in code-ops-suite 1.13.1). The verification bar is enforced by tiers, proofs, and the register gates — not by naming a model generation.

## 2.6.0
- **Anchor delimiter promoted from script comment to spec (`§6` schema, `§E`).** `revalidate-register.mjs` can only parse an `Anchor:` value that is backtick- or quote-delimited; that requirement lived solely in a script comment, so an executing model following CONVENTIONS could emit an undelimited anchor and silently lose the `DRIFTED` gate — the item fell open to plain line-existence checking. The schema and `§E` now state the syntax with a micro-example (`` Anchor: `given == expected` ``); `verifier` carries it inline.
- **`revalidate-register` warns on an unparseable anchor.** An `Anchor:` label whose value has no delimiter now earns a per-item advisory (`unparseable, DRIFTED check skipped`) instead of being silently ignored. Non-gating; anchor-less registers are checked exactly as before.

## 2.5.0
- **Cascade circuit-breaker (`§H`).** Three or more fixes in a single run rejected by the regression guard or themselves spawning new CONFIRMED findings now stop the fix loop — a cascading cluster is evidence of an architectural problem, not a bug collection. The affected items reclassify as NEEDS-DESIGN (`§6`) with the cascade chain recorded in the register/log and options presented at a checkpoint (deferred and reported in headless runs, `§3`). Wired into `fix-verified`; mirrored in code-ops-suite `§11`.
- **Explicit cold paths (generate, not degrade).** `bug-hunt` and `quality-scan` now state the missing-`GROUND_TRUTH.md` path — run `rigor:ground-truth` first (recommended) or harvest the `§C` toolchain baseline for the scoped area yourself; never reason ahead of the toolchain. `fix-verified` stops and routes to `bug-hunt` when `FINDINGS_REGISTER.md` is absent — never synthesize a register from memory.
- **`deep-review` ranks by demonstrated reach.** Changed exported symbols and shared contracts get their dependents traced (tracer) so ranking reflects demonstrated reach (`§D`), not diff size.

## 2.4.0
- **Independent refutation (new `§I`).** The verification-first complement to the (self-run) disconfirmation pass (`§B`): a fix-driving or blocking finding whose confidence rests on static reachability reasoning — rather than an executed repro — is handed to an *independent* adversary (a `tracer`/`reviewer` in **refutation mode**) that did not find it, tasked solely with killing it by locating a dominating guard/handler in a different function/file/boundary; a majority-REFUTED finding drops or downgrades to SPECULATIVE with the cited guard. A CONFIRMED item already backed by an executed repro skips the panel — the repro outranks refutation. Wired into `bug-hunt` (Phase 3), `deep-review` (Phase 1), and `fix-verified` (Phase 0). `tracer` gains a refutation mode; `verifier` records the anchor and notes that an executed repro needs no panel.
- **Verbatim-anchor citation gate (`§6` schema, `§E`).** Findings carry an `Anchor` (a verbatim substring of the cited line); the bundled `revalidate-register.mjs` flags a citation whose line no longer contains its anchor as **`DRIFTED`** (fail-closed), making "no invented locations" a deterministic check rather than a promise. Backward-compatible with anchor-less registers.

## 2.3.0
- **CONVENTIONS hardened from a real-scale calibration of the suite.** The disconfirmation pass (`§B`) gains two false-positive killers — read the cited line's by-design / accepted-deferred annotation, and *locate* the would-be handler before claiming a "nothing else handles this" gap. The operating model (`§1`) self-throttles the fan-out into **bounded waves**, injects the tool-enforced ruleset **inline** into reviewer prompts, **skims-then-deepens** very large files, and **audits the union of slice skipped-sets** at synthesis. A `claims-vs-enforcement` sub-lens on the interface-consistency lens (`§7`) and a **headless / non-interactive contract** (`§3`) round it out.
- **Bundled runtime-script hardening** (`lib-docs`, `revalidate-register`): `lib-docs` rejects a package `types` value that escapes the package dir and an IPv4-mapped-IPv6 SSRF, and caps an oversized streamed fetch chunk; `revalidate-register` classifies an escaping `Location:` citation `AMBIGUOUS` instead of re-rooting it `FRESH`.

## 2.2.0
- **`revalidate-register` hardened:** correct line count (off-by-one EOF), stop parsing standards tokens (RFC/CVE/ISO) and version/host strings as references, resolve bare-filename references (new `AMBIGUOUS` status), confine reference paths to the repo root, and a clear error when `--root` is given no value. `lib-docs` (bundled) is now local-only by default.

## 2.1.0
- **Register freshness:** §10 SSOT now requires re-confirming a finding's proof still fails before it is written, carried across a phase boundary, or consumed; added `Verified-at: <sha>` to the §6 finding schema and bundled `scripts/revalidate-register.mjs` as a fast pre-filter; `fix-verified` runs it at Phase 0.
- **Automation-level ladder** (`gated` / `auto-safe` = CONFIRMED+NOW-SAFE / `auto-all`; always-gated categories; never auto-merge) promoted into CONVENTIONS §4.
- **Descriptions** rewritten to lead with `Use when…` triggers + scope clauses (orchestrator scope; deep-review as the high-rigor counterpart to code-ops-suite:pr-review).
- **Slimmed boilerplate:** the repeated ~50-word §-index recital in all 11 skill intros replaced with a concise methodology pointer (the full index lives in CONVENTIONS); a new lint guards against any skill copying a 40+ word passage verbatim from CONVENTIONS.

## 2.0.1
- **Packaging:** added an MIT `LICENSE` and a `license` field to the manifest.
- **Tooling:** covered by the new marketplace structural linter
  (`scripts/lint-plugins.mjs`) + CI. No skill behavior changes.

## 2.0.0
- Verification-first methodology v2: test-suite validation (flaky + mutation),
  characterization safety nets (`safety-net`), root-cause sibling sweeps,
  regression bisection (`regression-hunt`), and the regression guard. Skills:
  `ground-truth`, `test-suite-audit`, `safety-net`, `bug-hunt`, `regression-hunt`,
  `quality-scan`, `consistency-closure`, `improve-measured`, `fix-verified`,
  `deep-review`, and the `rigor-sweep` orchestrator. `tracer` + `verifier`
  subagents (verifier executes repros/mutations).
