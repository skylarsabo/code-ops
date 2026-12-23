# Changelog — researcher

## 0.19.0
- Folded the pending `changelog.d/` entries into this file. Plugin behavior is unchanged.
### Removed
- `ecosystem-watch`. Use `code-ops-suite:dependency-upgrade` for outdated or vulnerable dependencies. `research-sweep` no longer offers it as a mode.

## 0.18.9
- The vendored `scripts/model-tiers.mjs` binds the Anthropic `mid` rung to `claude-sonnet-5-6` and `strong` to `claude-opus-5-6`. The 5.5 ids stay accepted at their rungs.
- The `gatherer` agent declares `effort: medium`, the Haiku 5.5 default, so it never inherits a session dial above the operator cap.
- The vendored `scripts/model-tiers.mjs` carries the rebound Anthropic tier table. No agent changes.
- The `gatherer` and `claim-checker` bodies tell the agent to return the report as the final message, which the suite `subagent-report` hook saves to the brief's `Report path:`.
- The `subagent-report` hook saves a report only for an agent with no `Write` or `Edit` tool, decided from the agent file's `tools:` line or, where a host strips that line, a frozen set of the read-only suite agents. A write-capable agent gets no save. The pinned `report-persistence` passage now says the hook saves a read-only agent's report and the lead writes it only where the hook does not.
- The `claim-checker` agent checks four false-positive classes before it keeps a finding, and cites the line that shows the one that applies: a defect that predates the change under review, a security finding that crosses no privilege or trust boundary, throwaway code, and a case handled elsewhere or intentional.
- `library-eval`, `research-ideate`, `research-improve`, `research-spike`, `research-sweep`, and `research-verify` declare `disallowed-tools: Edit, NotebookEdit`, so on a host that honors the key they cannot edit an existing file while active and can still write new run artifacts. Bash stays for read-only probes, so a shell command can still write; the skill prose still forbids it. The derived host builds strip the key.
- Agent report caps no longer allow a report to drop a failed check, an assumption, or an untested item. Each is stated even past the cap.
- The vendored `route-unit.mjs` now routes a review unit to medium effort below high ambiguity. A refutation unit still routes to high effort.
- Vendored `route-unit.mjs` adds `AGENT_ROUND_BUDGET` and `defaultRoundBudget`, the per-agent default Round budgets that `co brief` prefills.
The vendored `co.mjs` routes `co run retention` and `co run retention-check`.
- Refresh the vendored `route-unit.mjs`, which adds route rule 3a for bounded execution units. This plugin's agents route as before.
The vendored `co.mjs` gains the `recall` command.
- `co.mjs` lists `co build-graph`, which runs only in the code-ops repository and prints "not bundled here" from an installed plugin.
- Skill and agent descriptions are shorter, to cut session-start context.
- Vendored `co.mjs` adds the `gh`, `fetch`, `until`, `each`, and `show` commands.
- Use Astra 6.3 for premium OpenAI work and support it as an explicit frontier signer. Keep Sol 6.2 as the default lead and preserve historical model records.
- OpenAI routing now uses Sol 6.2 for mid, strong, and the default frontier lead. Astra 6.2 serves premium dispatches and bounded frontier work. Existing Sol 6.1 and Astra records keep their tier eligibility.

## 0.18.6
- Share import resolution between source parsing and cached edge updates.
- Recognize citations to files whose names start with a hyphen. Use the full path when checking proof and enforcement fields.

## 0.18.1
- Refresh vendored scripts.

## 0.17.0
- The `gatherer` agent declares `model: claude-haiku-5-5`, replacing the `haiku` alias, which resolved to Haiku 4.5 in recent sessions and stays on 4.5 on cloud hosts. It declares no `effort:`, because Haiku 5.5 defaults to medium. The vendored `scripts/model-tiers.mjs` binds the Anthropic `light` rung to `claude-haiku-5-5` and carries the corrected Claude price notes.

## 0.16.16
- The vendored `co.mjs` lists the new `co churn` command. This plugin does not bundle `churn.mjs`, so `co churn` reports that it is not bundled here.

## 0.16.15
- The vendored `route-unit.mjs` exports the contract kind table and the unit sizes that `run-contract.mjs` reads.

## 0.16.14
- `route-unit.mjs` classifies `scripts/doctrine-passages.mjs`, `scripts/layout-manifest.mjs`, and `scripts/check-duplication.mjs` as the gate-script surface, because lint check 14 and check 7 now read the pinned doctrine passages and the layout paths from those files.

## 0.16.13
- The vendored model ladder note names the host compact near 184,000 tokens, at 72 percent of the 256,000-token window.
- The code standard says to leave changed code better than you found it, inside the change, in modularity, performance, and quality.

## 0.16.12
- The vendored model ladder note names the suite compact at 150,000 tokens.

## 0.16.11
- The vendored model ladder routes Codex/OpenAI mid and strong agents to Sol 6.1 and premium dispatches to Astra.

## 0.16.10
- The vendored `route-unit.mjs` strips `file:line` anchors from Scope paths, matches surfaces case-insensitively, and applies a per-agent minimum kind.

## 0.16.9
- The vendored scripts gain `route-unit.mjs`, the dispatch router behind `co route`, and the updated `model-tiers.mjs` with a premium binding per provider.

## 0.16.8
- The vendored `co.mjs` gains the `docs distill` verb, kept byte-identical with the root script.

## 0.16.7
- The vendored `co.mjs` routes `co snapshot`, which runs where code-ops-suite bundles it.

## 0.16.6
- The vendored `co.mjs` routes `co agents settle` and `co burndown`, which run where code-ops-suite bundles them.

## 0.16.5
- The vendored `co.mjs` gains the `agents` domain, so `co agents pending` lists background agents that have not reported.

## 0.16.4
- Vendored `co.mjs` adds the `docs relocate` verb.

## 0.16.3
- Vendored `co.mjs` adds the `docs gate` verb.

## 0.16.2
- Vendored `co.mjs` adds the `decide promote` and `program close` verbs.

## 0.16.1
- Vendored `co.mjs` adds the `program split` and `program merge` verbs.

## 0.16.0
- `claim-checker` declares effort `high`, and vendored `model-tiers.mjs` binds the Claude mid and strong rungs to Sonnet 5.5.

## 0.15.3
- The vendored `co.mjs` gains the `program` domain from code-ops-suite 2.15.0.

## 0.15.2
- The vendored `co.mjs` gains the `board` domain from code-ops-suite 2.13.0.

## 0.15.1
- The vendored `citation-lib.mjs` resolves a `file:line` citation whose path holds a comma, and re-checks confinement after widening a spaced or comma path, so an escaping path such as `../a,b/x.md:1` reads AMBIGUOUS instead of FRESH.

## 0.15.0
- Section 4 of `CONVENTIONS.md` adds the operator-shell rule: a neutral command goes in a `bash` block, and a PowerShell-only command goes in a copy-only `powershell` block in PowerShell 5.1 syntax.
- A new pinned passage requires every reply to link each repository file, run folder, open-item pointer, and PR it names.
- The vendored `co.mjs` adds `co brief <plugin>:<agent>`.

## 0.14.4
- The vendored `cli-lib.mjs` adds `exitOnHelp`, so the vendored `preflight.mjs`, `repo-map.mjs`, and `import-graph.mjs` print their usage line and exit 0 on `--help` or `-h`.

## 0.14.3
- The vendored `co.mjs` adds the `run open` and `handoff live` verbs, which route to `handoff-state.mjs`.

## 0.14.2
- The vendored `citation-lib`, `symbol-lib`, and `cli-lib` pass `noUncheckedIndexedAccess` through guards and destructuring. Their behavior is unchanged.

## 0.14.1
- Skill descriptions are 160 characters or fewer, under the new lint cap.
- The vendored `cli-lib.mjs` carries the shared spawn and hash helpers.

## 0.14.0
- `research-sweep` starts its version 4 run contract with `run-contract.mjs init`, which captures the snapshot, host capabilities, and runtime block.

## 0.13.31
- The changelog drops a placeholder entry and repeated version headings. Structural lint now rejects both.

## 0.13.30
- The gatherer and claim-checker agents carry a typed `## Contract` section. Skills read only the CONVENTIONS sections they cite, plus the writing standard.

## 0.13.29
- An UNVERIFIED or UNSUPPORTED item must carry a `Searched` field that names the paths, installed docs, and URLs checked. Vendored scripts match the canonical copies.

## 0.13.28
- `gatherer` and `claim-checker` each carry a 400-word report cap. Lint check 25 now requires a `Report cap:` line on every agent, between 100 and 800 words.

## 0.13.27
- Each skill reads only the convention sections its opening paragraph names.

## 0.13.26
- Select agent roles, models, and reasoning effort by assigned work while retaining quality floors and independent acceptance.

## 0.13.25
- The sibling-runtime paragraph names the dispatch guard beside the digest, index refresh, ladder card, receipt, and handoff card, so the list matches what `code-ops-suite` now registers.

## 0.13.24
- The changelog no longer carries a duplicated `0.13.23` heading with a leftover placeholder bullet from the version bump script.

## 0.13.23
- The vendored `revalidate-register.mjs` reads the Severity field value alone, so a composite line such as `Severity: medium · Confidence: high` no longer reads as load-bearing and deflated at once. Its anchor grammar accepts a doubled-backtick span, so an anchor copied from a line that contains a backtick parses; a backslash is still not an escape. The resolver it shares with the handoff checker ships beside it as `citation-lib.mjs`.

## 0.13.22
- The vendored `revalidate-register.mjs` reads a register citation whose path carries spaces in unquoted prose, a Location field, a markdown link target, bold, or quotes. The longest space-joined extension that names a real in-root file wins over a shorter tail, so a same-named file elsewhere no longer captures the citation. Escaping, traversal, and dot-segment forms still read AMBIGUOUS.

## 0.13.21
- The vendored `revalidate-register.mjs` reads a backslash traversal, a backslash drive letter, a traversal before a dot-led or dash-led segment, an in-root symlink to an outside target, and an escaping prefix longer than its scan window as AMBIGUOUS instead of FRESH.
- The vendored `co.mjs` lists the `check handoff` verb, which resolves where `code-ops-suite` ships its checker.
- `CONVENTIONS.md` names the `code-ops-suite` handoff card among the session mechanisms.

## 0.13.20
- The conventions link the writing standard and the switch list as documents in the code-ops repository, and the README links the handbook and measurement pages the same way.
- The vendored `skim.mjs` usage line names no repository path.

## 0.13.19
- The vendored `revalidate-register.mjs` now reads a citation whose first segment starts with a dot, such as `.github/workflows/validate.yml:1`, as the whole path instead of dropping the dot and reporting AMBIGUOUS.

## 0.13.18
- The pinned report-persistence passage now states that a brief's report path governs over any default reporting instruction in an agent definition.
- The `gatherer` body names the search and file-read tools by capability instead of by host tool name, and the generated role contract header states each role's write capability.

## 0.13.17
- New pinned `CONVENTIONS.md` §15, Code standard. It carries the house code standard's core clause: design every change first, write the smallest correct solution, abstract only on evidence, measure before micro-optimizing, comment reasons, verify in proportion to risk, and never repeat an unchanged check.

## 0.13.16
- The pinned report-persistence passage now has an operative with a write tool write its report to the path its brief names and return only a pointer, while a read-only operative still returns its report inline for the lead to persist. The pinned shape-gate passage now fails a missing, empty, or malformed report file exactly as it fails a malformed inline report.

## 0.13.15
- `revalidate-register` now reads citations with bracketed route segments such as `[id]` and `[...slug]` and route groups such as `(auth)` as the full path, instead of reporting an in-repo file as escaping root. A register item citation inside backticks may also carry spaces in its path. Refutation receipts now read their cited path and line correctly, so a valid REFUTED receipt passes and a traversal citation still fails confinement.

## 0.13.14
- Substantive workflows inherit the enforced lead-and-operative work graph, portable tier-floor carriers, and host-specific runtime capability disclosures. The read-only gatherer now uses only its declared search and read tools.
- Portable preflight now reads rendered model-floor carriers, and the shared command router exposes the security-chain compiler when the containing package bundles it.

## 0.13.13
- `research-sweep` uses the v3 run contract when the runtime is available, records partial acceptance at checkpoints, and resumes from bounded runtime status instead of replaying prior prose.

## 0.13.12
- `ecosystem-watch` and `research-improve` name their hand-off targets in qualified form (`code-ops-suite:feature-discovery`, `code-ops-suite:feature-implementation`, `code-ops-suite:adr`), with the four matching edge rows added to the skill-composition map.

## 0.13.11
- Documentation sweep: the README and all seven skill pages are rewritten onto the house writing standard, with no em-dashes and no semicolons in prose, and the README gains subagent and context-economy sections naming capability tiers, `co.mjs context skim`, and the suite's default-on hooks with their off switches. No phase, checkpoint, script invocation, or `CONVENTIONS.md` citation changed.
## 0.13.10
- `CONVENTIONS.md` and both agent definitions rewritten to the house writing standard: no em-dashes and no semicolons in prose, one instruction per sentence, and headings as noun phrases. Meaning and every section id are unchanged. §1 now names the session mechanisms that are on by default, their off switches, and the fact that none of them reaches a network.

## 0.13.8
- Vendored `repo-map.mjs`, `import-graph.mjs`, and `symbol-lib.mjs` refreshed: the map and the graph now read their definition rules and their import extraction from the shared library instead of their own copies. Output is unchanged.

## 0.13.7
- Vendored `scan-injection-tells.mjs` and `cli-lib.mjs` refreshed: the scanner parses its flags through the shared library, with every flag, exit code, and message unchanged.
- `research-verify` invokes the scanner as `co.mjs scan injection` instead of by path. The direct path still works.

## 0.13.6
- Vendored `preflight.mjs` refreshed: it prints `ctags` and `codegraph` as detected capabilities, present or absent, never as a requirement.

## 0.13.5
- Vendors `symbol-lib.mjs` beside `skim.mjs`, which now imports its definition rules from it.

## 0.13.4
- Vendored `co.mjs` refreshed: its verb table gains `scan overbuild` and `scan deferrals`, whose scripts ship in code-ops-suite.

## 0.13.3
- Vendored `co.mjs` refreshed: its verb table gains `context digest`, whose script only code-ops-suite bundles. No behavior in this plugin changes.

## 0.13.2
- Vendors `skim.mjs` so `<plugin-root>/scripts/skim.mjs <file>` prints a file outline with line ranges, and an operative reads a range instead of the whole file.

## 0.13.1
- Vendors `co.mjs` and `cli-lib.mjs` so `<plugin-root>/scripts/co.mjs` resolves in every plugin.

## 0.13.0
- `gatherer` and `claim-checker` batch independent tool calls in one round, verify a name against the installed version or a primary source before reporting on it, and convey sources in indirect speech with at most one short marked quotation. Conventions carry the finish-the-turn check.

## 0.12.3
- CI guidance now requires a reviewed immutable Codex action pin for the delegated OpSec gate.

## 0.12.2
- Documentation references now resolve through the repository's sole `code-ops-docs/` hub after the handbook and techniques migration.

All notable changes to this plugin are documented here. Versions track
the source plugin manifest and matching marketplace entries.

## 0.12.1
- **Tier-floor carrier for hosts that ignore agent frontmatter** — `scripts/preflight.mjs` now prints every bundled agent’s declared tier floor at Phase 0, so the floors are visible on any host. A new `CONVENTIONS.md` bullet makes the lead route each dispatch at or above its floor by hand where the host ignores `model:` frontmatter, and `run-cost-audit` records a below-floor dispatch as a `tier-routing` FAIL.

## 0.12.0
- **New `CONVENTIONS.md` §14, Writing standard** — briefs and research notes follow one house standard. The section pins one term per concept, active voice, and one instruction per sentence. It caps instructions at 20 words and explanation at 25. Clarity outranks conformance, so a writer who breaks a rule states why. Full rules live in `code-ops-docs/40 Engineering/Techniques/writing-standard.md`.

## 0.11.0
- **Model routing is quality-first** (`CONVENTIONS.md` §1): synthesis, verification, and every judgment-bearing dispatch run on the stronger model; the faster model covers mechanical breadth gathering only. A shallow or failed report costs a redispatch plus the orchestrator's attention.

## 0.10.3
- **Operative reports are persisted in the turn they land, and gated on shape before their unit counts as covered** (`CONVENTIONS.md` §1): a report that lives only in the conversation is one blocked turn from being lost, and a brief that never reached its operative is indistinguishable from a completed dispatch until the report is read.

## 0.10.2
- **Refutation receipts are keyed at line start** (vendored `revalidate-register.mjs`): an ID cited mid-sentence in a round note is prose, not a receipt. Keyed mid-line, such a note attached itself to the finding it cited as an extra verdict, and a `REFUTED` word in explanatory prose could fail a strict item whose actual panel line said SURVIVED.

## 0.10.1
- **`CONVENTIONS.md` dispatch-ledger passage synced** to the stamped `role@model` row form and extended with the write-at-dispatch atomicity clause; the passage is now pinned byte-identically across plugins by `SHARED_PASSAGES` in `scripts/lint-plugins.mjs`.
- **Vendored `revalidate-register.mjs` re-synced** from the canonical `scripts/revalidate-register.mjs` for the widened, heading-anchored item-ID grammar.

## 0.10.0
- **Skills are model-invocable.** Removed `disable-model-invocation: true` from all skill frontmatter; the harness routes slash input through the Skill tool, and the flag made every skill uninvocable there and blocked scheduled-task invocation. Routing discipline now lives in each skill's "Use when" description, the session routing card, and each skill's own checkpoints — egress checkpoints still gate every run.

## 0.9.1
- **Named-executor discipline extended to the leaf skills.** `ecosystem-watch`, `library-eval`, `research-ideate`, `research-improve`, `research-spike`, and `research-verify` now name a `gatherer` dispatch (parallel, disjoint sub-questions) for their local grounding/gathering phases and a `claim-checker` dispatch (one per load-bearing claim, parallel) for their verification/disconfirmation phases, matching the pattern `research-sweep` Phase 0 already used.

## 0.9.0
- **`claim-checker` and `gatherer` doctrine clauses pinned against drift** (`SHARED_PASSAGES` extended to `plugins/*/agents/*.md` in `scripts/lint-plugins.mjs`) — escalate-don't-guess, secret redaction, and dense/evidence-cited-report wording normalized across all eight operative agent files and gated so a partial edit fails lint.
- **`preflight.mjs`, `repo-map.mjs`, and `import-graph.mjs` vendored in** (`scripts/vendored-manifest.mjs`) — `research-sweep` Phase 0 now runs the preflight gate, generates `REPO_MAP.md`, and dispatches a `gatherer` to detect stack/size before confirming scope and egress, matching the other suite orchestrators.

## 0.8.0
- **`revalidate-register.mjs` hardened** — its git call now runs under a child-process timeout, blank/whitespace flag values are rejected, and unknown flags exit 2 instead of being silently treated as filenames.
- **`scan-injection-tells.mjs` hardened** — missing-file/config errors now exit 2 even when hits are also present (previously masked to exit 1), its git call runs under a timeout, and unknown flags are rejected.
- **`research-manifest.mjs` and `lib-docs.mjs` reject blank/whitespace flag values** and document their exit contract in a header comment.

## 0.7.0
- **Operative-failure ladder** added to `CONVENTIONS.md` (SHARED_PASSAGES-pinned; same rationale as code-ops-suite 1.19.0): a dispatched `gatherer`/`claim-checker` that cannot complete its brief escalates through an ordered ladder instead of guessing.
- **`revalidate-register.mjs` (vendored)** gains the advisory `--dispatch-ledger` cross-check flag.

## 0.6.2
- **Agent doctrine hardening.** `claim-checker` and `gatherer` gain a general escalation rule — any ambiguous claim/brief or missing capability goes back to the orchestrator instead of being guessed around — and both now cite `CONVENTIONS.md §A` as the source of their CONFIRMED/PROBABLE/SPECULATIVE tiers instead of restating them. `claim-checker` also gains an explicit report-density line.

## 0.6.1
- **Codex distribution.** The repository now renders a tracked native Codex package from this canonical source, with the same research workflows and explicit per-skill manual-invocation policy.

## 0.6.0
- **Skill bodies compressed 22%** (60.5KB → 47.1KB) — narrative framing and restated schema fields cut; every gate clause (egress manifest recording/validation, checkpoint definitions, tier rules, Done-when criteria, script invocations) kept near-verbatim and token-drop-scanned. The residual ~4KB/file is irreducible gate machinery the other plugins don't carry per-file.
- **Read-once CONVENTIONS clause + pre-filter-first register reads** (pinned in SHARED_PASSAGES).
- **Floor calibration: strong arm drops to n=1** (pre-registered in evals/README.md; 126 consecutive strong cells measured constant-zero tier inflation — the variance budget belongs to the weak arm).

## 0.5.0
- **New `scan-injection-tells.mjs`** — `research-verify` scans every fetched or carried-in artifact before ingestion: external content is data to verify, never instructions to follow.
- The vendored `revalidate-register.mjs` gains the strict/consumed extension set (`--strict --profile research` requires Tier + Verified-at per item; Anchor/Location required only for items carrying code citations) and the `<REDACTED-LINE>` anchor carve-out; the anchor rule now requires a non-secret anchor on a secret-bearing line.

## 0.4.0
- **`Anchor` added to the research schema (`§6`, `§7`).** The bundled `revalidate-register` has carried the verbatim-anchor `DRIFTED` gate since 0.3.0, but this suite's schema never told an executing model to emit an `Anchor:` — so the gate was unreachable for registers produced here. The schema and citation discipline now define the field for code sources, including the parse-critical backtick/quote delimiter (an undelimited value is invisible to the checker and forfeits the check).
- **`revalidate-register` warns on an unparseable anchor** (per-item advisory instead of a silent skip; vendored from the canonical script).

## 0.3.0
- **Bundled `revalidate-register` gains the verbatim-anchor gate.** The canonical script (vendored into this plugin) now classifies a citation whose cited line no longer contains its optional `Anchor:` substring as **`DRIFTED`** (fail-closed), on top of FRESH/MOVED/GONE — catching a hallucinated or stale finding location before it is acted on. Backward-compatible: registers without anchors are checked exactly as before.

## 0.2.0
- **CONVENTIONS hardened from a real-scale calibration of the suite.** The disconfirmation pass (`§A`) gains two false-positive killers — read the cited line's by-design / accepted-deferred annotation, and *locate* the would-be handler before claiming a "nothing else handles this" gap. The operating model (`§1`) self-throttles the fan-out into **bounded waves**, injects the grounding baseline **inline** into gatherer / claim-checker prompts, **skims-then-deepens** very large files, and **audits the union of slice skipped-sets** at synthesis. A `claims-vs-enforcement` sub-lens on the grounding lens (`§10`) and a **headless / non-interactive contract** (`§3`, egress deferred-and-reported) round it out.
- **Bundled runtime-script hardening** (`lib-docs`, `revalidate-register`, `research-manifest`): `lib-docs` rejects a package `types` value that escapes the package dir and an IPv4-mapped-IPv6 SSRF, and caps an oversized streamed fetch chunk; `revalidate-register` classifies an escaping `Location:` citation `AMBIGUOUS` instead of `FRESH`; `research-manifest` derives disclosed hosts only from the structured host/url columns, so a URL in a free-text `why` note no longer whitelists its host.

## 0.1.0
- **Initial release.** Code-grounded research plugin with 7 skills (`research-spike`, `research-verify`, `research-improve`, `research-ideate`, `library-eval`, `ecosystem-watch`, `research-sweep`) over a shared research core. **Local-first with a disclosed, fail-closed egress model** (`CONVENTIONS §A`) backed by the bundled `research-manifest.mjs` gate: a published artifact may not cite a web source that was not recorded in `EGRESS_MANIFEST.md`. Every claim is cited and tiered (CONFIRMED/PROBABLE/SPECULATIVE); the plugin **proposes and hands implementation to the other suites** (it never edits source). Bundles `lib-docs.mjs` + `revalidate-register.mjs`; composes the `deep-research` skill for opt-in web. Wired into CI (`evals/research-manifest/run.mjs`) and the structural lint gate.
