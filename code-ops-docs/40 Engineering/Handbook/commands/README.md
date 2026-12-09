# Command Reference: Index and Task Router

This page routes a goal to a command. It says how to read a command entry, maps the goal
you actually have to the commands that serve it in the right order, and points at the
per-plugin reference for detail. Read it when you know what you want and not which
command does it.

The code-ops marketplace ships **60 commands** across four plugins. Call any command as
`/<plugin>:<skill>` in Claude Code, or name `<plugin>:<skill>` in a Codex request. The
model can also route to a command per the standard-operating-mode routing card. Either
way, side-effect-bearing phases keep their developer-in-the-loop checkpoints, and nothing
ever auto-merges.

If you are new, read the [getting-started guide](../01-getting-started.md) and the
[mental model](../02-mental-model.md) first. If you already know the four plugins, jump
straight to the [router table](#the-task--command-router) below.

> The four plugins, one line each:
> - **code-ops-suite** is the spine: broad engineering for any repo, plus reference-doc generators, plus the cross-cutting orchestrators.
> - **rigor** is the verification layer: prove it or do not report it. Evidence tiers, a disconfirmation pass, runnable repros, root-cause fixes under a regression guard.
> - **privacy-opsec-suite** is the anonymity track: threat model, parallel leak audits, fail-closed hardening, and PR and authorship gates (only for projects with anonymity or opsec needs).
> - **researcher** is the proposal layer: code-grounded, local-first research with disclosed, fail-closed egress. It proposes and hands off, and never edits code.

---

## How to read a command entry

Each per-plugin reference describes a command with the same fixed shape, so you can scan
any one of them the same way:

| Field | What it tells you |
| --- | --- |
| **Invoke** | The exact workflow name. Claude Code uses `/code-ops-suite:codebase-audit`, and Codex uses `code-ops-suite:codebase-audit`. |
| **One-liner** | The single sentence from the plugin's own `README.md` Skills list. |
| **Mode** | The operating mode the skill declares (AUDIT, IMPLEMENT/writes code, DISCOVERY, REVIEW, DOCUMENT). DISCOVERY, REVIEW, and DOCUMENT never edit source. |
| **Produces** | The real artifacts it writes: registers (`FINDINGS_REGISTER.md`, `LEAK_REGISTER.md`, `RESEARCH_FINDINGS.md`, `IDEAS_REGISTER.md`), threat models, design briefs, logs, or a verdict. |
| **Checkpoints** | Where it pauses for you. Every command is developer-in-the-loop, and orchestrators pause at each phase boundary. |
| **Composes / hands off to** | Which other commands it calls or feeds, so chains are explicit. |
| **Conventions** | The `CONVENTIONS.md` section(s) it reads first (each plugin bundles its own at the plugin root). |

That shape mirrors the generated host-specific `SKILL.md` header each command carries,
which is a `description` and a `Mode · Produces` line. The description's "Use when…"
clause is what the model reads to decide whether to route to the skill. The routing
discipline itself lives in that description, the session routing card, and each skill's
own checkpoints. What you read in the reference is what the skill declares about itself,
never a paraphrase.

A few conventions hold for every command in every plugin. They are the shared backbone,
described in [the mental model](../02-mental-model.md):

- **Developer-in-the-loop.** Nothing irreversible happens without your say-so at a checkpoint.
- **Evidence at `file:line`.** Findings cite their location, and claims name a source and a tier.
- **Behavior-preserving.** Changes preserve observable behavior unless you approve otherwise.
- **Registers are the single source of truth**, stamped `Verified-at <sha>`. The bundled `revalidate-register.mjs` re-checks freshness against the current tree before any hand-off.
- **The automation ladder** runs gated, auto-safe, or auto-all, with always-gated categories: security and authentication, secrets, data migrations, public contracts, and destructive operations. See [choosing an automation level](../../Techniques/choosing-an-automation-level.md).

---

## The task → command router

Find the row that matches what you want. The **Run** column lists real command names in
the order to run them. `→` means "then", `+` means "in parallel, both", and
`(orchestrator)` marks a single command that strings the others together for you.

The four plugins install independently, so a row can name a command from a plugin you did
not install. The **Notes** column marks every such row:

- **Requires `<plugin>`** means the route does not run without it. The skill declares the prerequisite and stops.
- **Optional: `<plugin>`** means the route runs without it, and the cross-plugin step is skipped or replaced by a fallback the skill names.

A row with neither marking stays inside the plugin its **Plugin(s)** column names. For
which routes each plugin set supports, see
[partial installs](../01-getting-started.md#partial-installs).

| I want to… | Run (in order) | Plugin(s) | Notes |
| --- | --- | --- | --- |
| **Audit an unfamiliar or drifting codebase** (breadth) | `/code-ops-suite:codebase-audit` → `/code-ops-suite:remediation` → `/rigor:deep-review bar: standard` | code-ops-suite | Broad multi-lens review → fix the backlog → gate the diff. Writes `FINDINGS_REGISTER.md`. |
| **Audit a risky subsystem and trust the result** (depth + proof) | `/rigor:ground-truth` → `/rigor:test-suite-audit` → `/rigor:bug-hunt` + `/rigor:quality-scan` → `/rigor:safety-net` → `/rigor:fix-verified` | rigor | The verification journey. See [audit-a-risky-subsystem](../../../70 Guides/audit-a-risky-subsystem.md). |
| **Prove a bug is real (not just asserted)** | `/rigor:ground-truth` → `/rigor:bug-hunt` | rigor | Only `CONFIRMED` (reproduced) findings drive fixes. Read [evidence and tiers](../05-evidence-and-tiers.md). |
| **Find when a bug was introduced** | `/rigor:regression-hunt` | rigor | VCS-bisects a confirmed bug to its origin commit and sweeps recent changes. |
| **Fix a confirmed bug at root cause** | `/rigor:fix-verified` | rigor | Failing→passing regression test, regression guard, sibling sweep, enforcement. |
| **Drive a bug from symptom to proven fix** | `/code-ops-suite:debug` (orchestrator) | code-ops-suite (+ rigor) | reproduce → isolate → confirm cause → `rigor:fix-verified` → traceless PR. **Requires `rigor`**; **Optional:** `privacy-opsec-suite`: without it the leak check is skipped and the bundled `scan-ai-tells.mjs` runs as the traceless gate. |
| **Ship one change end-to-end at full rigor** | `/code-ops-suite:ship` (orchestrator) | code-ops-suite + rigor + privacy | design-check → safety-net → implement → prove → local deep/OpSec receipts → traceless PR. See [ship-a-verified-fix](../../../70 Guides/ship-a-verified-fix.md). |
| **Build a feature from scratch** | `/code-ops-suite:feature-discovery` → `/code-ops-suite:feature-implementation` → `/rigor:deep-review bar: standard` | code-ops-suite | Discover + spec grounded features → build smallest slice behind flags → gate. |
| **Make something measurably faster** | `/rigor:ground-truth` → `/code-ops-suite:performance` | code-ops-suite (+ rigor) | **Requires `rigor`** for the ground-truth baseline. Optimize only what is proven hot; prove it with before/after numbers. `/rigor:improve-measured` for measured deltas. |
| **Add meaningful test coverage** | `/rigor:ground-truth` → `/rigor:test-suite-audit` → `/code-ops-suite:test-hardening` | code-ops-suite (+ rigor) | **Requires `rigor`** for the first two steps; `/code-ops-suite:test-hardening` runs alone without it. Validate the suite (mutation/flaky) first, then harden critical paths. |
| **Pin behavior before a refactor** | `/rigor:safety-net` | rigor | Characterization tests lock observable behavior on blind spots first. |
| **Upgrade dependencies / clear CVEs safely** | `/code-ops-suite:dependency-upgrade` | code-ops-suite | Staged upgrades, never bulk-bumps. Pair with `researcher:ecosystem-watch`. |
| **Review a PR before merge** (breadth) | `/rigor:deep-review bar: standard` | rigor | Rigorous pre-merge review across all lenses; prioritized comments + verdict. |
| **Review a PR at the verification bar** (depth) | `/rigor:deep-review` | rigor | Blocks only on `CONFIRMED` defects/regressions. The default bar; `bar: standard` is the all-lens review. |
| **Review locally before opening a PR** | `/code-ops-suite:local-review-gate` → `/rigor:deep-review` + `/privacy-opsec-suite:opsec-pr-gate` | code-ops-suite + rigor + privacy | Binds local deep review and OpSec reports to the exact base, HEAD, and diff; can publish required commit statuses before PR creation. Also plans local judgment evals. |
| **Normalize a repo to one consistent style** | `/code-ops-suite:normalize` | code-ops-suite | Behavior-preserving; removes the artifacts of hasty/generated code. |
| **Split a big branch into clean small PRs** | `/code-ops-suite:pr-split` | code-ops-suite (+ privacy) | **Optional:** `privacy-opsec-suite`: composes `authorship-hygiene` (fail-closed) when installed, else the bundled `scan-ai-tells.mjs` is the mechanical floor. Never auto-merges. |
| **Bank what a run learned about a repo** | `/code-ops-suite:atlas` | code-ops-suite | Builds/refreshes `code-ops-docs/98 System/Atlas/`: judgment prose per section, each mechanically checked FRESH or STALE from its citations. |
| **Check whether a repo is on the standard at all** | `/code-ops-suite:conform` | code-ops-suite | Assesses the standards contract, the vault, the atlas, and doc drift in one read-only pass, then repairs surface by surface under checkpoint. |
| **Give design notes and decisions a standard home** | `/code-ops-suite:vault` | code-ops-suite | Scaffolds, migrates, or checks `<repo>-docs/`: the numbered Obsidian layout, a versioned `Standard.md`, and note frontmatter, checked fail-closed. |
| **Hand a long run to a fresh session** | `/code-ops-suite:handoff` | code-ops-suite | Write verifiable state (decisions, dead ends, anchored pointers) before a context limit; Resume re-verifies every claim before continuing. |
| **Cut a program ledger down to its finish line** | `/code-ops-suite:distill program <slug>` | code-ops-suite | Rewrites one `PROGRAM.md` into its finish line, at most 12 active items, live decisions with dispositions, and a backlog. Moved lines land in the archive, never deleted. Vault mode (`vault <hub>`) back-fills a docs vault through eight phases with a no-loss check, writes a baseline at phase 8, and then runs a budgeted maintain pass. |
| **Close an inconsistency so it cannot return** | `/code-ops-suite:normalize concept <name>` | code-ops-suite | Pick a canonical form, migrate every site, add a lint/test enforcement. |
| **Model how a user could be deanonymized** | `/privacy-opsec-suite:anonymity-threat-model` | privacy-opsec-suite | The keystone artifact every leak audit frames against. |
| **Find anonymity leaks across the surface** | `/privacy-opsec-suite:anonymity-threat-model` → `/privacy-opsec-suite:tor-egress-audit` + `/privacy-opsec-suite:metadata-leak-audit` + `/privacy-opsec-suite:anon-session-audit` + `/privacy-opsec-suite:fingerprint-resistance` + `/privacy-opsec-suite:traffic-analysis-resistance` + `/privacy-opsec-suite:supply-chain-trust` | privacy-opsec-suite | The six parallel leak audits → `LEAK_REGISTER.md`. |
| **Harden the leaks I found** | `/privacy-opsec-suite:opsec-hardening` | privacy-opsec-suite | Implements the leak backlog; each leak gets a regression test, fail-closed. |
| **Respond to a suspected leak** | `/privacy-opsec-suite:leak-incident-response` → `/privacy-opsec-suite:opsec-hardening` | privacy-opsec-suite | Triage, contain, scope blast radius, plan remediation, without making it worse. |
| **Design a privacy/trust feature** | `/privacy-opsec-suite:privacy-feature-design` → `/code-ops-suite:feature-implementation` | privacy-opsec-suite (+ code-ops-suite) | **Optional:** `code-ops-suite`: the design pass stands alone; without it the build hand-off has no route. Each feature gated against the anonymity model. |
| **Run the whole anonymity track** | `/code-ops-suite:everything plugins: privacy` (orchestrator) | code-ops-suite + privacy-opsec-suite | model → audits → harden → docs/gate, pausing at each phase boundary. |
| **Choose a library / decide "adopt X?"** | `/researcher:library-eval` → `/code-ops-suite:adr` | researcher (+ code-ops-suite) | **Optional:** `code-ops-suite`: the evaluation stands alone; without it the ADR hand-off has no route. A-vs-B-vs-build grounded in your code and sources. |
| **Research an approach before building** | `/researcher:research-spike` → `/code-ops-suite:feature-implementation` | researcher (+ code-ops-suite) | **Optional:** `code-ops-suite`: the brief stands alone; without it the build hand-off has no route. Cited design brief + recommendation. |
| **Gather grounded improvement ideas** | `/researcher:research-improve` → `/code-ops-suite:remediation` | researcher (+ code-ops-suite) | **Optional:** `code-ops-suite`, `rigor`: the research stands alone; without them the implementation hand-offs have no route. External best practices grounded in your code → `RESEARCH_FINDINGS.md`. |
| **Generate net-new feature ideas** | `/researcher:research-ideate` → `/code-ops-suite:feature-discovery` | researcher (+ code-ops-suite) | **Optional:** `code-ops-suite`: ideation stands alone; without it the discovery and build hand-offs have no route. Code + domain + (opt-in) trends → `IDEAS_REGISTER.md` with a smallest valuable slice. |
| **Fact-check a claim or proposed approach** | `/researcher:research-verify` | researcher | Adversarial claim-check against sources and your code; tiers the verdict. Gates other research output. |
| **Watch the ecosystem for what changed** | `/researcher:ecosystem-watch` → `/code-ops-suite:dependency-upgrade` | researcher (+ code-ops-suite, privacy) | **Optional:** `code-ops-suite`, `privacy-opsec-suite`: the watch stands alone; without them the upgrade and supply-chain hand-offs have no route. Updates, CVEs, deprecations, new capabilities; schedulable. |
| **Run the whole research pipeline** | `/researcher:research-sweep` (orchestrator) | researcher | **Optional:** `code-ops-suite`, `rigor`, `privacy-opsec-suite`: the sweep requires nothing beyond `researcher` and composes the others only when installed, for hand-off. ground → gather → verify → propose, surfacing the egress manifest at every checkpoint. |
| **Generate an architecture reference** | `/code-ops-suite:architecture` | code-ops-suite | C4 structure + critical-path sequence flows + key decisions, code-grounded. |
| **Generate an API/interface reference** | `/code-ops-suite:api-docs` | code-ops-suite | Endpoints/exports, signatures, request/response shapes, auth, errors, examples. |
| **Generate a data-model reference** | `/code-ops-suite:data-model` | code-ops-suite | ER diagram + per-entity fields, relationships, constraints, invariants. |
| **Record an architecture decision** | `/code-ops-suite:adr` | code-ops-suite | Backfill load-bearing past decisions or author a new one (context/options/decision/consequences). |
| **Generate an operator's runbook** | `/code-ops-suite:ops-docs` | code-ops-suite | Deploy/rollback, config reference, incident runbooks, health/observability. |
| **Onboard onto a codebase** | `/code-ops-suite:onboarding` | code-ops-suite | Verified, code-grounded orientation guide with an architecture diagram. |
| **Reconcile docs against the code** | `/code-ops-suite:doc-alignment` | code-ops-suite | Establish a clean single source of truth; fixes doc drift. (`/privacy-opsec-suite:privacy-doc-alignment` reconciles privacy/anonymity promises.) |
| **Refresh repository docs from changed source** | `/code-ops-suite:repo-docs` | code-ops-suite | Uses one exact context index and the documentation manifest to update only affected domains. |
| **Bootstrap or verify a repo's CLAUDE.md standards contract** | `/code-ops-suite:conform` (repo scope, surface 1) | code-ops-suite | Writes or re-verifies `CLAUDE.md` against reality: commands run, gate chain matches CI, citations resolve. |
| **Re-verify the Claude and Codex global contracts against suite doctrine** | `/code-ops-suite:conform global` | code-ops-suite | Diffs both host contracts against the SSOT; classifies drift, preserves a shared core, and writes deliberate host deltas under checkpoint. |
| **Get version-accurate docs for a dependency** | `/code-ops-suite:current-docs` | code-ops-suite | Local-first, no third-party. It is the in-house Context7 alternative (also the `code-ops-docs` MCP). |
| **Threat-model the attack surface** | `/code-ops-suite:security-privacy-audit` | code-ops-suite | Adversarial STRIDE + LINDDUN; writes `THREAT_MODEL.md` + findings. |
| **Run the full intra-suite engineering pass** | `/code-ops-suite:everything plugins: suite` (orchestrator) | code-ops-suite | scope → ground truth → assess → safety-net → fix → deep-dives → consistency → document → ship. |
| **Run the most thorough cross-plugin pass** | `/code-ops-suite:everything` (orchestrator) | code-ops-suite (+ rigor, privacy-opsec-suite) | map → ground-truth → prove → leak-audit → safety-net → review → remediate → close → improve → normalize-and-document → verify-and-ship. **Optional:** `rigor` and `privacy-opsec-suite`: phase 0 confirms which are installed, and the run skips and names the phases of a missing plugin. See [the-everything-pass](../../../70 Guides/the-everything-pass.md). |
| **Run the rigor pipeline end-to-end** | `/code-ops-suite:everything plugins: rigor` (orchestrator) | code-ops-suite + rigor | Start with `assess-only` to get proven findings before changing anything. |
| **Calibrate the suite against a real repo** | `/code-ops-suite:calibration-run` | code-ops-suite | **Optional:** `rigor`: needed only when `code-ops-suite:everything plugins: rigor` is the mechanism under calibration. Isolated, assess-only; only a sanitized note crosses back into `evals/CALIBRATION_TABLE.md`. |
| **Audit a completed run's cost discipline** | `/code-ops-suite:run-cost-audit` | code-ops-suite | Dispatch counts, artifact sizes, tier/effort mix vs. the suite's own routing doctrine → `COST_AUDIT.md`. |
| **Audit provider parity across every suite surface** | `/code-ops-suite:provider-parity-audit` | code-ops-suite | Classifies canonical behavior, both renderers, generated distributions, installed Grok evidence, fallbacks, and API gaps across Claude, Codex, Grok, and OpenCode. |
| **Keep judgment off hosted CI** | `/code-ops-suite:local-review-gate` before PR creation | code-ops-suite + rigor + privacy | Run both judgment gates locally and leave deterministic lint, build, and tests in CI. The shipped action examples remain an opt-in portability fallback. |
| **Scrub AI/tooling trace before publishing** | `/privacy-opsec-suite:authorship-hygiene` | privacy-opsec-suite | Metadata, prose voice, code idiom (bundled `scan-ai-tells.mjs`); fail-closed before publish. |

> Composition rule of thumb: **researcher proposes → code-ops-suite builds → rigor proves
> → privacy gates.** When in doubt, start broad with code-ops-suite. Reach for `rigor`
> when you need proof, `privacy-opsec-suite` when the project has anonymity needs, and
> `researcher` when the answer requires knowledge from outside the repo. The orchestrators
> in [chapter 03](../03-orchestrators.md) sequence these for you.

### The tool router

The rows above name skills. These rows name bundled command-line tools, reached through
the `co` entrypoint that `code-ops-suite` vendors. They are not skills, so they take no
checkpoint and write nothing you did not ask for. Run them directly, or let a skill run
them for you.

| I want to… | Run | Notes |
| --- | --- | --- |
| **Skim a file before reading it** | `co context skim <file>` then `co context skim <file> --range A,B` | Prints an outline: headings with section spans, code definitions with import and export rows, top-level JSON keys. Never prints bodies. |
| **Answer a structural question without reading a map** | `co context query find\|callers\|callees\|blast <symbol>` | Answers with `file:line` anchors and edge lists from a home-directory symbol index. `co context query status` reports the index and its providers. |
| **Compress a command's output before it enters the context** | `co context digest -- <cmd>` | Shape-keyed compression with a must-keep contract. The child's exit code becomes the digest's, and every elided region prints the `sed` that recovers it. |
| **Check a diff for over-building** | `co scan overbuild --git <range>` | Eight deterministic tells against the code-economy ladder. Advisory on every tell except an unrecorded dependency, which exits 1. |
| **Find every deliberate simplification** | `co scan deferrals` | Collects `deferred(<ceiling>, <upgrade path>)` markers into `DEFERRALS_REGISTER.md`, in the grammar `revalidate-register.mjs` re-greps. `--check` reports drift. |
| **Read what a session cost** | `co context audit receipts` | Summarizes the session-receipt ledger. Add `--by-arm` to compare an on-by-default mechanism against its control, and `--purge-before <ISO date>` to trim the ledger. |
| **Check that an atlas section's citations still hold** | `co atlas check --atlas <dir> --gate` | Compares every `path:line` citation in a section's prose with the cited line in the commit that last changed the prose file. Exits 1 on any STALE section. Needs full git history; pass `--shallow-ok` in a depth-1 clone. |

The digest, symbol index, ladder card, and session receipt run by default where the host
supports their event contracts. Claude and Codex support all four; installed Grok 1.0.13
supports digest, index, and receipt; OpenCode has no ladder or receipt callback. Their switches
are `CODE_OPS_DIGEST`, `CODE_OPS_INDEX`, `CODE_OPS_LADDER_CARD`, and `CODE_OPS_RECEIPTS`.
Set any of them to `off`, `0`, or `false` in the canonical environment; rendered hosts use
their documented process environment. See
[09-cost-and-scoping.md](../09-cost-and-scoping.md) for how to read the cost these
mechanisms move, and [INFRASTRUCTURE.md](../../../50 Platform/INFRASTRUCTURE.md) for the
switches themselves.

---

## Per-plugin command references

Full entries for every command, grouped by plugin and in invocation order:

- [code-ops-suite.md](code-ops-suite.md) carries **31 commands**: the engineering spine (assess, build, deep-dives, local review, gate and consistency, docs and knowledge, the documentation generators, suite self-audit, and the orchestrators `everything`, `ship`, `debug`).
- [rigor.md](rigor.md) carries **9 commands**: the verification layer (`ground-truth`, `test-suite-audit`, `safety-net`, `bug-hunt`, `regression-hunt`, `quality-scan`, `improve-measured`, `fix-verified`, `deep-review`).
- [privacy-opsec-suite.md](privacy-opsec-suite.md) carries **13 commands**: the anonymity track (the threat model, the six leak audits, `opsec-hardening`, `privacy-feature-design`, `leak-incident-response`, `authorship-hygiene`, `privacy-doc-alignment`, `opsec-pr-gate`).
- [researcher.md](researcher.md) carries **7 commands**: the proposal layer (`research-spike`, `research-improve`, `research-ideate`, `ecosystem-watch`, `research-verify`, `library-eval`, `research-sweep`).

For the concepts the commands assume, see
[registers and freshness](../04-registers-and-freshness.md) and
[evidence and tiers](../05-evidence-and-tiers.md). For when to reach for an orchestrator,
see [chapter 03](../03-orchestrators.md).

*Verified-at: b0ffede*
