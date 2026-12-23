# Changelog — privacy-opsec-suite

## 2.9.0
- Folded the pending `changelog.d/` entries into this file. Plugin behavior is unchanged.
### Changed
- `fingerprint-resistance` covers two surfaces, `identity` and `traffic`. The second replaces the `traffic-analysis-resistance` skill.

### Removed
- `traffic-analysis-resistance`, merged into `fingerprint-resistance`.
- `privacy-feature-design`. Use `code-ops-suite:feature-discovery`, which gates ideas against the anonymity threat model.

## 2.8.2
- The `privacy-reviewer` agent pins `claude-opus-5-6`. Opus 5.6 needs host CLI 2.1.354 or later and 30-day data retention. The vendored `scripts/model-tiers.mjs` binds the Anthropic `mid` rung to `claude-sonnet-5-6` and `strong` to `claude-opus-5-6`. The 5.5 ids stay accepted at their rungs.
- The `explorer` agent declares `effort: medium`, the Haiku 5.5 default, so it never inherits a session dial above the operator cap.
**Changed**
- Refresh the vendored artifact-grammars reference with the not-dispatched marker section.
- The `privacy-reviewer` agent pins `claude-opus-5-5`, matching the rebound Anthropic strong rung. The vendored `scripts/model-tiers.mjs` carries the new tier table.
- The `explorer` and `privacy-reviewer` bodies tell the agent to return the report as the final message, which the suite `subagent-report` hook saves to the brief's `Report path:`.
- The `subagent-report` hook saves a report only for an agent with no `Write` or `Edit` tool, decided from the agent file's `tools:` line or, where a host strips that line, a frozen set of the read-only suite agents. A write-capable agent gets no save. The pinned `report-persistence` passage now says the hook saves a read-only agent's report and the lead writes it only where the hook does not.
- The privacy-reviewer agent body adds shell guidance: plain single commands, an explicit timeout for long commands, no background process left running. Vendored scripts refreshed.
- `opsec-pr-gate` and `privacy-feature-design` declare `disallowed-tools: Edit, NotebookEdit`, so on a host that honors the key they cannot edit an existing file while active and can still write new run artifacts. Bash stays for read-only probes, so a shell command can still write; the skill prose still forbids it. The derived host builds strip the key.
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
- Use Astra 6.3 for premium OpenAI work and support it as an explicit frontier signer. Keep Sol 6.2 as the default lead and preserve historical model records.
- OpenAI routing now uses Sol 6.2 for mid, strong, and the default frontier lead. Astra 6.2 serves premium dispatches and bounded frontier work. Existing Sol 6.1 and Astra records keep their tier eligibility.

## 2.7.7
- Share import resolution between source parsing and cached edge updates.
- Recognize citations to files whose names start with a hyphen. Use the full path when checking proof and enforcement fields.

## 2.7.1
- Refresh vendored scripts.

## 2.6.0
- The `explorer` agent declares `model: claude-haiku-5-5`, replacing the `haiku` alias, which resolved to Haiku 4.5 in recent sessions and stays on 4.5 on cloud hosts. It declares no `effort:`, because Haiku 5.5 defaults to medium. The vendored `scripts/model-tiers.mjs` binds the Anthropic `light` rung to `claude-haiku-5-5` and carries the corrected Claude price notes.

## 2.5.3
- The vendored `co.mjs` lists the new `co churn` command. This plugin does not bundle `churn.mjs`, so `co churn` reports that it is not bundled here.

## 2.5.2
- The vendored `route-unit.mjs` exports the contract kind table and the unit sizes that `run-contract.mjs` reads, and the bundled `artifact-grammars.md` reference lists the optional unit `size` and `roundBudget` fields.

## 2.5.1
- `route-unit.mjs` classifies `scripts/doctrine-passages.mjs`, `scripts/layout-manifest.mjs`, and `scripts/check-duplication.mjs` as the gate-script surface, because lint check 14 and check 7 now read the pinned doctrine passages and the layout paths from those files.

## 2.5.0
- The implementation loop replaces the report-never-fix rule with the touch-improve rule. An operative leaves every touched file better in modularity, performance, and quality. It fixes defects found in touched code in the same change. It reports problems outside touched files as follow-ups. Privacy findings still route to LEAK_REGISTER.md.

## 2.4.3
- The vendored model ladder note names the host compact near 184,000 tokens, at 72 percent of the 256,000-token window.
- The code standard says to leave changed code better than you found it, inside the change, in modularity, performance, and quality.

## 2.4.2
- The vendored model ladder note names the suite compact at 150,000 tokens.

## 2.4.1
- The vendored model ladder routes Codex/OpenAI mid and strong agents to Sol 6.1 and premium dispatches to Astra.

## 2.4.0
- The privacy-reviewer Contract requires `Unit:`, `Tier:`, `Effort:`, and `Route basis:` brief lines, so the lead sets the rung and effort per dispatch. It routes as review at minimum.
- The vendored `route-unit.mjs` strips `file:line` anchors from Scope paths, matches surfaces case-insensitively, and applies a per-agent minimum kind.

## 2.3.10
- The vendored scripts gain `route-unit.mjs`, the dispatch router behind `co route`, and the updated `model-tiers.mjs` with a premium binding per provider.

## 2.3.9
- The vendored `co.mjs` gains the `docs distill` verb, kept byte-identical with the root script.

## 2.3.8
- New `CONVENTIONS.md` §14, Workflow fan-out: when a Workflow may run, how batches enter the dispatch ledger, and the per-call rules.

## 2.3.7
- The vendored `co.mjs` routes `co snapshot`, which runs where code-ops-suite bundles it.

## 2.3.6
- The vendored `co.mjs` routes `co agents settle` and `co burndown`, which run where code-ops-suite bundles them.

## 2.3.5
- The vendored `co.mjs` gains the `agents` domain, so `co agents pending` lists background agents that have not reported.

## 2.3.4
- Vendored `co.mjs` adds the `docs relocate` verb.

## 2.3.3
- Vendored `co.mjs` adds the `docs gate` verb.

## 2.3.2
- Vendored `co.mjs` adds the `decide promote` and `program close` verbs.

## 2.3.1
- Vendored `co.mjs` adds the `program split` and `program merge` verbs.

## 2.3.0
- `privacy-reviewer` declares `claude-sonnet-5-5` at effort `high`, the Claude strong rung. Vendored `model-tiers.mjs` binds that rung to Sonnet 5.5.

## 2.2.3
- The vendored `co.mjs` gains the `program` domain from code-ops-suite 2.15.0.

## 2.2.2
- The vendored `co.mjs` gains the `board` domain from code-ops-suite 2.13.0.

## 2.2.1
- The vendored `citation-lib.mjs` resolves a `file:line` citation whose path holds a comma, and re-checks confinement after widening a spaced or comma path, so an escaping path such as `../a,b/x.md:1` reads AMBIGUOUS instead of FRESH.

## 2.2.0
- Section 4 of `CONVENTIONS.md` adds the operator-shell rule: a neutral command goes in a `bash` block, and a PowerShell-only command goes in a copy-only `powershell` block in PowerShell 5.1 syntax.
- A new pinned passage requires every reply to link each repository file, run folder, open-item pointer, and PR it names.
- The vendored `co.mjs` adds `co brief <plugin>:<agent>`.

## 2.1.4
- The vendored `cli-lib.mjs` adds `exitOnHelp`, so the vendored `preflight.mjs`, `repo-map.mjs`, and `import-graph.mjs` print their usage line and exit 0 on `--help` or `-h`.

## 2.1.3
- The vendored `co.mjs` adds the `run open` and `handoff live` verbs, which route to `handoff-state.mjs`.

## 2.1.2
- The vendored `citation-lib`, `symbol-lib`, and `cli-lib` pass `noUncheckedIndexedAccess` through guards and destructuring. Their behavior is unchanged.

## 2.1.1
- Skill descriptions are 160 characters or fewer, under the new lint cap.
- The vendored `cli-lib.mjs` carries the shared spawn and hash helpers.

## 2.1.0
- The vendored artifact grammar reference now starts `RUN_CONTRACT.json` with `run-contract.mjs init`.

## 2.0.0
- Breaking: `full-sweep` is removed, and the plugin ships 13 skills. Use `code-ops-suite:everything` with `plugins: privacy`, which carries the leak incident path.

## 1.20.28
- The changelog drops a placeholder entry and repeated version headings. Structural lint now rejects both.

## 1.20.27
- The explorer and privacy-reviewer agents carry a typed `## Contract` section. Skills read only the CONVENTIONS sections they cite, plus the writing standard.

## 1.20.26
- Vendored scripts match the canonical copies.

## 1.20.25
- `explorer` carries a 400-word report cap and `privacy-reviewer` a 600-word cap. Lint check 25 now requires a `Report cap:` line on every agent, between 100 and 800 words.
- The artifact-grammars reference documents the optional Run Contract `orchestration.singleUnitReason`, which lowers the two-operative floor to one.

## 1.20.24
- Each skill reads only the convention sections its opening paragraph names.

## 1.20.23
- Select agent roles, models, and reasoning effort by assigned work while retaining quality floors and independent acceptance.

## 1.20.22
- The sibling-runtime paragraph names the dispatch guard beside the digest, index refresh, ladder card, receipt, and handoff card, so the list matches what `code-ops-suite` now registers.

## 1.20.21
- The changelog no longer carries a duplicated `1.20.20` heading with a leftover placeholder bullet from the version bump script.

## 1.20.20
- The vendored `revalidate-register.mjs` reads the Severity field value alone, so a composite line such as `Severity: medium · Confidence: high` no longer reads as load-bearing and deflated at once. Its anchor grammar accepts a doubled-backtick span, so an anchor copied from a line that contains a backtick parses; a backslash is still not an escape. The resolver it shares with the handoff checker ships beside it as `citation-lib.mjs`.
- The bundled `reference/artifact-grammars.md` reserves the `LEAD-` prefix for lead-authored findings, because nothing mints ids at merge time and a lead-filed finding collided with a slice id, and documents the optional `context.maxScopeShare` contract field.

## 1.20.19
- The vendored `revalidate-register.mjs` reads a register citation whose path carries spaces in unquoted prose, a Location field, a markdown link target, bold, or quotes. The longest space-joined extension that names a real in-root file wins over a shorter tail, so a same-named file elsewhere no longer captures the citation. Escaping, traversal, and dot-segment forms still read AMBIGUOUS.
- The bundled `reference/artifact-grammars.md` states that a version 4 contract-bound `add` records `runId` in the dispatch journal, and that replay rejects a journal mixing bound and unbound adds.

## 1.20.18
- The vendored `revalidate-register.mjs` reads a backslash traversal, a backslash drive letter, a traversal before a dot-led or dash-led segment, an in-root symlink to an outside target, and an escaping prefix longer than its scan window as AMBIGUOUS instead of FRESH.
- The vendored `co.mjs` lists the `check handoff` verb, which resolves where `code-ops-suite` ships its checker.
- `CONVENTIONS.md` names the `code-ops-suite` handoff card among the session mechanisms.

## 1.20.17
- The plugin now bundles the artifact grammars as `reference/artifact-grammars.md`, and `CONVENTIONS.md` cites that copy for the ledger grammar.
- The conventions link the writing standard and the switch list as documents in the code-ops repository, and the README links the handbook and measurement pages the same way.
- The vendored `skim.mjs` usage line names no repository path.

## 1.20.16
- The vendored `revalidate-register.mjs` now reads a citation whose first segment starts with a dot, such as `.github/workflows/validate.yml:1`, as the whole path instead of dropping the dot and reporting AMBIGUOUS.

## 1.20.15
- The pinned report-persistence passage now states that a brief's report path governs over any default reporting instruction in an agent definition.
- The `privacy-reviewer` and `explorer` bodies name the shell, search, and file-read tools by capability instead of by host tool name, and the generated role contract header states each role's write capability.

## 1.20.14
- The vendored `scan-ai-tells.mjs` gains a `--command <file>` mode. It scans a shell command string and, as a second target, each message, trailer, title, body, and field value that `git commit`, `gh pr create|edit|merge`, or `gh api` would publish, each on its own line. File and `--git` scans are unchanged.

## 1.20.13
- New pinned `CONVENTIONS.md` §13, Code standard. It carries the house code standard's core clause: design every change first, write the smallest correct solution, abstract only on evidence, measure before micro-optimizing, comment reasons, verify in proportion to risk, and never repeat an unchanged check.

## 1.20.12
- The pinned report-persistence passage now has an operative with a write tool write its report to the path its brief names and return only a pointer, while a read-only operative still returns its report inline for the lead to persist. The pinned shape-gate passage now fails a missing, empty, or malformed report file exactly as it fails a malformed inline report.

## 1.20.11
- `revalidate-register` now reads citations with bracketed route segments such as `[id]` and `[...slug]` and route groups such as `(auth)` as the full path, instead of reporting an in-repo file as escaping root. A register item citation inside backticks may also carry spaces in its path. Refutation receipts now read their cited path and line correctly, so a valid REFUTED receipt passes and a traversal citation still fails confinement.

## 1.20.10
- Substantive workflows inherit the enforced lead-and-operative work graph, portable tier-floor carriers, and host-specific runtime capability disclosures. The read-only explorer now uses only its declared search and read tools.
- Portable preflight now reads rendered model-floor carriers, and the shared command router exposes the security-chain compiler when the containing package bundles it.

## 1.20.9
- `full-sweep` uses the v3 run contract when the runtime is available, records partial acceptance at checkpoints, and resumes from bounded runtime status instead of replaying prior prose.

## 1.20.8
- Documentation sweep: the README and all fourteen skill pages are rewritten onto the house writing standard, with no em-dashes and no semicolons in prose, and the README gains a context-economy section naming `co.mjs context skim` and the suite's default-on hooks with their off switches. The subagent entries now name capability tiers instead of model names. No phase, checkpoint, script invocation, or `CONVENTIONS.md` citation changed.
## 1.20.7
- `CONVENTIONS.md` and both agent definitions rewritten to the house writing standard: no em-dashes and no semicolons in prose, one instruction per sentence, and headings as noun phrases. Meaning and every section id are unchanged. §1 now names the session mechanisms that are on by default, their off switches, and the fact that none of them writes to the tree or reaches a network.

## 1.20.5
- Vendored `repo-map.mjs`, `import-graph.mjs`, and `symbol-lib.mjs` refreshed: the map and the graph now read their definition rules and their import extraction from the shared library instead of their own copies. Output is unchanged.

## 1.20.4
- Vendored `scan-ai-tells.mjs`, `scan-redaction.mjs`, `scan-injection-tells.mjs`, `check-autofix-scope.mjs`, and `cli-lib.mjs` refreshed: the scan scripts parse their flags through the shared library, with every flag, exit code, and message unchanged.
- `authorship-hygiene` and `supply-chain-trust` invoke those scripts as `co.mjs scan <verb>` instead of by path. The direct paths still work.

## 1.20.3
- Vendored `preflight.mjs` refreshed: it prints `ctags` and `codegraph` as detected capabilities, present or absent, never as a requirement.

## 1.20.2
- Vendors `symbol-lib.mjs` beside `skim.mjs`, which now imports its definition rules from it.

## 1.20.1
- Vendored `co.mjs` refreshed: its verb table gains `scan overbuild` and `scan deferrals`, whose scripts ship in code-ops-suite.

## 1.20.0
- The implementation loop carries the ordered objective and the code-economy ladder, pinned byte-identically with the code-ops-suite and rigor conventions.

## 1.19.3
- Vendored `co.mjs` refreshed: its verb table gains `context digest`, whose script only code-ops-suite bundles. No behavior in this plugin changes.

## 1.19.2
- Vendors `skim.mjs` so `<plugin-root>/scripts/skim.mjs <file>` prints a file outline with line ranges, and an operative reads a range instead of the whole file.

## 1.19.1
- Vendors `co.mjs` and `cli-lib.mjs` so `<plugin-root>/scripts/co.mjs` resolves in every plugin. The implementation line names `LEAK_REGISTER.md` as the follow-up route for a privacy finding.

## 1.19.0
- Both operatives batch independent tool calls in one round. Conventions carry the finish-the-turn check and the scope-discipline rule for implementation work.

## 1.18.4
- The shipped OpSec workflow example now pins checkout and the Codex action to reviewed immutable commits.

## 1.18.3
- The traceless scanner uses bounded Unicode emoji properties instead of treating box-drawing glyphs as emoji. Bare text-presentation pictographs, emoji presentation, flags, and keycaps remain blocking. `--emdash-baseline-rev` measures net dash-count growth against the same tracked path at an ancestor commit while every hard tell still scans the complete current text. Arbitrary baseline files are rejected.

## 1.18.2
- Documentation references now resolve through the repository's sole `code-ops-docs/` hub after the handbook and techniques migration.

All notable changes to this plugin are documented here. Versions track
the source plugin manifest and matching marketplace entries.

## 1.18.1
- **Tier-floor carrier for hosts that ignore agent frontmatter** — `scripts/preflight.mjs` now prints every bundled agent’s declared tier floor at Phase 0, so the floors are visible on any host. A new `CONVENTIONS.md` bullet makes the lead route each dispatch at or above its floor by hand where the host ignores `model:` frontmatter, and `run-cost-audit` records a below-floor dispatch as a `tier-routing` FAIL.

## 1.18.0
- **New `CONVENTIONS.md` §12, Writing standard** — threat models, leak registers, and runbooks follow one house standard. The section pins one term per concept, active voice, and one instruction per sentence. It caps instructions at 20 words and explanation at 25. Clarity outranks conformance, so a writer who breaks a rule states why. Full rules live in `code-ops-docs/40 Engineering/Techniques/writing-standard.md`.

## 1.17.0
- **Model routing is quality-first** (`CONVENTIONS.md` §1): threat reasoning, synthesis, review, and any dispatch carrying a judgment call run on the stronger model; the faster model covers mechanical breadth sweeps and transcription-style work only. A missed leak or a redispatched report costs more than the stronger model does.

## 1.16.4
- **Tier discipline is enforced at the operative boundary** (`agents/privacy-reviewer.md`): a finding is labelled CONFIRMED only on executed evidence in the reviewer's own transcript; static reading caps at PROBABLE.
- **Operative reports are persisted in the turn they land, and gated on shape before their unit counts as covered** (`CONVENTIONS.md` §1).

## 1.16.3
- **Refutation receipts are keyed at line start** (vendored `revalidate-register.mjs`): an ID cited mid-sentence in a round note is prose, not a receipt. Keyed mid-line, such a note attached itself to the finding it cited as an extra verdict, and a `REFUTED` word in explanatory prose could fail a strict item whose actual panel line said SURVIVED.

## 1.16.2
- **`CONVENTIONS.md` dispatch-ledger passage synced** to the stamped `role@model` row form and extended with the write-at-dispatch atomicity clause; the passage is now pinned byte-identically across plugins by `SHARED_PASSAGES` in `scripts/lint-plugins.mjs`.
- **Vendored `revalidate-register.mjs` re-synced** from the canonical `scripts/revalidate-register.mjs` for the widened, heading-anchored item-ID grammar.

## 1.16.1
- **`scan-redaction.mjs` gains directory support** (vendored copy re-synced from the canonical `scripts/scan-redaction.mjs`).

## 1.16.0
- **Skills are model-invocable.** Removed `disable-model-invocation: true` from all skill frontmatter; the harness routes slash input through the Skill tool, and the flag made every skill uninvocable there and blocked scheduled-task invocation. Routing discipline now lives in each skill's "Use when" description, the session routing card, and each skill's own checkpoints — anonymity-affecting phases stay gated at every automation level.

## 1.15.1
- **Named-executor discipline extended to the leaf skills** — the investigation/hunt/inventory phases of `anon-session-audit`, `anonymity-threat-model`, `fingerprint-resistance`, `leak-incident-response`, `metadata-leak-audit`, `opsec-hardening`, `privacy-doc-alignment`, `privacy-feature-design`, `supply-chain-trust`, `tor-egress-audit`, and `traffic-analysis-resistance` now explicitly dispatch the `explorer` subagent, matching the pattern already used by `full-sweep` and `opsec-pr-gate`. `authorship-hygiene` stays inline (bounded, diff-scoped mechanical work); `opsec-pr-gate` already named `privacy-reviewer`.

## 1.15.0
- **`explorer` and `privacy-reviewer` doctrine clauses pinned against drift** (`SHARED_PASSAGES` extended to `plugins/*/agents/*.md` in `scripts/lint-plugins.mjs`) — escalate-don't-guess, secret redaction, and dense/evidence-cited-report wording normalized across all eight operative agent files and gated so a partial edit fails lint.
- **`preflight.mjs`, `repo-map.mjs`, and `import-graph.mjs` vendored in** (`scripts/vendored-manifest.mjs`) — `full-sweep` Phase 0 now runs the preflight gate, generates `REPO_MAP.md`, and dispatches the `explorer` subagent to detect stack/size before confirming scope, matching the other suite orchestrators.

## 1.14.0
- **`revalidate-register.mjs` hardened** — its git call now runs under a child-process timeout, blank/whitespace flag values are rejected, and unknown flags exit 2 instead of being silently treated as filenames.
- **`scan-ai-tells.mjs`, `scan-injection-tells.mjs`, and `scan-redaction.mjs` hardened** — missing-file/config errors now exit 2 even when hits are also present (previously masked to exit 1), their git calls run under a timeout, and unknown flags are rejected.
- **`check-autofix-scope.mjs` and `lib-docs.mjs` reject blank/whitespace flag values** and document their exit contract in a header comment.

## 1.13.0
- **Operative-failure ladder** added to `CONVENTIONS.md` (SHARED_PASSAGES-pinned; same rationale as code-ops-suite 1.19.0): a dispatched `explorer`/`privacy-reviewer` that cannot complete its brief escalates through an ordered ladder instead of guessing.
- **`DISPATCH_LEDGER.md` convention** — `revalidate-register.mjs` (vendored) gains the advisory `--dispatch-ledger` cross-check.

## 1.12.2 — 2026-07-13
- **Agent doctrine hardening (`explorer`, `privacy-reviewer`).** Both now escalate an ambiguous or out-of-scope brief back to the orchestrator instead of guessing; evidence citation is pinned to `CONVENTIONS.md` §8. `privacy-reviewer` adds an explicit never-fabricate sentence (previously only marked unconfirmed items `UNVERIFIED`) and returns findings dense and evidence-cited, no raw dumps.

## 1.12.1
- **Codex distribution.** The repository now renders a tracked native Codex package from this canonical source, preserving manual invocation through per-skill policy and using the same bundled runtime scripts.
- **Traceless scanner recognizes Codex/OpenAI attribution.** The bundled `scan-ai-tells.mjs` now rejects Codex/OpenAI trailers, generation claims, and `Codex CLI` tool markers before publication.

## 1.12.0
- **Token economy.** Read-once CONVENTIONS clause and pre-filter-first register reads (pinned in SHARED_PASSAGES). Descriptions trimmed with every trigger/disambiguator kept verbatim.

## 1.11.1
- **Tier-honesty line moved in-phase** in the three leak audits (same measured rationale as code-ops-suite 1.15.1).

## 1.11.0
- **CONVENTIONS `§1` operating model bulleted** (was a single wall of text) with the pinned throttle/skim/skipped-set cores byte-unchanged, mirroring code-ops-suite `§1`.
- **Tier honesty inlined at point of use** in `metadata-leak-audit`, `tor-egress-audit`, and `anon-session-audit` — the baseline model-floor calibration measured weak-model tier inflation in the leak audits (8 fake CONFIRMED across reps) while inlined-discipline skills emitted zero; a leak not reproduced or directly observed is PROBABLE at most.

## 1.10.0
- **New `scan-injection-tells.mjs`** — the deterministic floor under the `supply-chain-trust` agent-ingested-content lens: ZEROWIDTH/COMMENT/OVERRIDE/IMPERATIVE/BLOB/TOOLCALL tells reported before any payload is read raw; hits are triage input, never auto-findings; report-only by default with opt-in `--fail-on` for near-zero-FP categories. Emoji ZWJ sequences and integrity/`Verified-at` hashes are exempt by design.
- **New `scan-redaction.mjs`** — fail-closed secret shapes (AWS/GitHub tokens, PEM, JWT, bearer, key=value literals) over the suite's own output artifacts; `authorship-hygiene` publishes nothing with a fail-closed hit. The anchor rule in all four plugins now REQUIRES a non-secret anchor on a secret-bearing line (`<REDACTED-LINE>` when none exists — checked as line-existence-only).
- **`opsec-hardening`** gates its updated `LEAK_REGISTER.md` on `--consumed` terminal states; the vendored `revalidate-register.mjs` carries the full strict/consumed/severity-floor/refutation-receipt extension set.
- **`check-autofix-scope.mjs`** wired into the §4 auto-safe lane.

## 1.9.1
- **Doctrine line untethered from a model name** (CONVENTIONS line 3, as in code-ops-suite 1.13.1).

## 1.9.0
- **`Anchor` added to the leak schema (`§6`, `§8`).** The bundled `revalidate-register` has carried the verbatim-anchor `DRIFTED` gate since 1.6.0, but this suite's schema never told an executing model to emit an `Anchor:` — so the gate was unreachable for registers produced here. The schema and evidence standard now define the field, including the parse-critical backtick/quote delimiter (an undelimited value is invisible to the checker and forfeits the check). `§11`'s status list now names `DRIFTED` and `AMBIGUOUS`.
- **`revalidate-register` warns on an unparseable anchor** (per-item advisory instead of a silent skip; vendored from the canonical script).

## 1.8.0
- **`opsec-pr-gate` names its real subagent.** Phase 0 said "fan out to the reviewer subagent", but this plugin bundles `explorer` and `privacy-reviewer` — `reviewer` is a code-ops-suite agent, so the tuned `privacy-reviewer` was never invoked by name. The prose now says `privacy-reviewer`. Guarded going forward by two new repo-level lint checks (`scripts/lint-plugins.mjs` #9/#10): every `§<id>` citation in a SKILL.md/agent must resolve to a real CONVENTIONS section, and "the X subagent" prose must name an agent actually bundled in the plugin.

## 1.7.0
- **`supply-chain-trust` gains an agent-ingested-content (prompt-injection) audit axis.** Anything an agent will *read* from a dependency — a vendored skill/plugin, an MCP server's tool descriptions, rules files (`.claude/`, `.cursor/`), READMEs surfaced by doc lookups — is treated as untrusted input, never instructions, and audited for instruction-override/role-hijack phrasing, hidden zero-width/bidi or HTML-comment directives, encoded payloads, exfiltration prompts, and credential-path references inside the payload. A working injection→egress chain files as a critical `egress`/`secret` leak against the compromised-dependency adversary (`§A`) and blocks adoption (`§4`). The `§9` secrets & supply-chain lens is extended to match, operationalizing the prompt-injection vector of the compromised-dependency adversary (`§A`) — prior coverage stopped at phone-home/telemetry, CVEs, lockfile integrity, and postinstall exfiltration.

## 1.6.0
- **Bundled `revalidate-register` gains the verbatim-anchor gate.** The canonical script (vendored into this plugin) now classifies a citation whose cited line no longer contains its optional `Anchor:` substring as **`DRIFTED`** (fail-closed), on top of FRESH/MOVED/GONE — catching a hallucinated or stale finding location before it is acted on. Backward-compatible: registers without anchors are checked exactly as before.

## 1.5.0
- **CONVENTIONS hardened from a real-scale calibration of the suite.** Disconfirmation (`§8`) gains two false-positive killers — read the cited line's by-design / accepted-deferred annotation, and *locate* the would-be handler before claiming a "nothing else handles this" gap. The operating model (`§1`) self-throttles the fan-out into **bounded waves**, injects the tool-enforced ruleset **inline** into reviewer prompts, **skims-then-deepens** very large files, and **audits the union of slice skipped-sets** at synthesis. A `claims-vs-enforcement` documentation sub-lens (`§9`) and a **headless / non-interactive contract** (`§3`) round it out.
- **Bundled runtime-script hardening** (`lib-docs`, `revalidate-register`, `scan-ai-tells`): `lib-docs` rejects a package `types` value that escapes the package dir and an IPv4-mapped-IPv6 SSRF, and caps an oversized streamed fetch chunk; `revalidate-register` classifies an escaping `Location:` citation `AMBIGUOUS` instead of `FRESH`; `scan-ai-tells` rejects option-injecting `--git` range tokens.

## 1.4.0
- **`scan-ai-tells` hardened.** Replaced the shell-string `git log` call with a no-shell `execFileSync` (removes a command-injection sink), made `--emdash-max` fail closed on a malformed value instead of silently disabling the check, widened emoji coverage (regional-indicator flags + the low symbol band) and the tool/vendor list, and dropped an over-broad two-letter token that false-matched `.ai` addresses.
- **`revalidate-register` hardened** (off-by-one EOF, standards-token/version mis-parse, bare-path resolution with a new `AMBIGUOUS` status, reference-path confinement); `lib-docs` is now local-only by default.

## 1.3.0
- **New skill `authorship-hygiene`** + bundled `scripts/scan-ai-tells.mjs` — remove AI/tooling trace from commits/PRs/code across three surfaces: L1 metadata (attribution trailers, identity), L2 prose voice (match the author's style; kill assistant tells), L3 code-idiom blend-in (behavior-preserving; delegates repo-wide style to `normalize`, concept-divergence to `consistency-closure`). New CONVENTIONS §A non-negotiable: no tooling/AI trace in published work, fail-closed before push.

## 1.2.0
- **Register freshness:** CONVENTIONS §11 now mandates re-validating a leak before it is written, carried across a phase boundary, or consumed; added `Verified-at: <sha>` to the §6 leak schema and bundled `scripts/revalidate-register.mjs`; `opsec-hardening` runs it at Phase 0.
- **Evidence tiers + disconfirmation** added to the §6 leak schema (CONFIRMED/PROBABLE/SPECULATIVE).
- **Automation-level ladder** promoted into CONVENTIONS §4 (any anonymity-posture/egress/logging/identifier/default change is always gated; never auto-merge).
- **Multi-boundary control-coverage** rule added to the Egress & routing lens (§9).
- **Descriptions** rewritten to lead with `Use when…` triggers + lane-ownership clauses that disambiguate the overlapping audits (metadata-leak-audit vs fingerprint-resistance vs traffic-analysis-resistance vs anon-session-audit).

## 1.1.1
- **Docs:** the README now lists the `full-sweep` orchestrator (previously
  absent from the Skills section); the root README skill count is corrected to 13.
- **Packaging:** added an MIT `LICENSE` and a `license` field to the manifest.
- **Tooling:** covered by the new marketplace structural linter
  (`scripts/lint-plugins.mjs`) + CI.

## 1.1.0
- Privacy/anonymity & OpSec suite: `anonymity-threat-model`, `anon-session-audit`,
  `tor-egress-audit`, `metadata-leak-audit`, `fingerprint-resistance`,
  `traffic-analysis-resistance`, `supply-chain-trust`, `opsec-hardening`,
  `privacy-feature-design`, `leak-incident-response`, `privacy-doc-alignment`,
  `opsec-pr-gate`, plus the `full-sweep` orchestrator. `explorer` +
  `privacy-reviewer` subagents; shared `CONVENTIONS.md` with the §A anonymity model.
