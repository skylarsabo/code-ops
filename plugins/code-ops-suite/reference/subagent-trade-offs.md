# Subagent trade-offs

This page is the routing table for subagent work: which agents exist, when a skill fans out to them, and what each dispatch costs. Read it before planning a fan-out, and before routing any dispatch to a tier or an effort level. It is the one page in this set that names concrete models, because a host needs the binding.

The skills in this suite rarely do their work in a single thread. A task with independent parts makes a skill *fan out*: it spawns scoped **subagents**, each with its own context window and its own narrow tools, and it synthesizes their reports. Independent parts are several areas to map, several diffs to review, or several claims to check.

## The short version

A subagent is a worker the orchestrator spawns with a precise question and a minimal toolset. It runs in an isolated context and hands back a tight, evidence-cited report. The orchestrator merges those reports. The suite ships thirteen subagents, and they split into two kinds. Lint check 12 compares this count and the table rows with `plugins/*/agents/*.md`, so a new agent needs a row here.

| Kind | Agents | Tools | Fan-out rule |
| --- | --- | --- | --- |
| **Read-only** — investigate, never change anything | code-ops `explorer`, rigor `tracer`, privacy-opsec `explorer`, researcher `gatherer`, researcher `claim-checker`, code-ops `reviewer`, privacy-opsec `privacy-reviewer`, code-ops `mech-review`, code-ops `web-researcher`, code-ops `probe` | `Read, Grep, Glob` (the two reviewers and `mech-review` add `Bash` for read-only checks, `probe` swaps in `Bash` for read-only probes, and `web-researcher` adds `WebSearch, WebFetch`) | Parallelize freely over disjoint areas. |
| **Write / execute** — produce artifacts or run code | rigor `verifier`, code-ops `implementer`, code-ops `mech` | `Read, Grep, Glob, Bash, Write` (the `implementer` and `mech` add `Edit`) | Used carefully, on disjoint files. The `verifier` never edits the source under evaluation, the `implementer` edits only inside its brief's Scope, and the `mech` applies only an exact spec. |

One rule governs all of them, and it lives in code-ops-suite [`CONVENTIONS.md` §1](../../../plugins/code-ops-suite/CONVENTIONS.md). **Read-only analysis parallelizes freely. Anything that edits code runs in parallel only on disjoint file sets, and the orchestrator serializes work that touches shared files or dependency edges.** Every subagent grounds its report in `file:line` evidence ([§9](../../../plugins/code-ops-suite/CONVENTIONS.md)). The orchestrator keeps developer-in-the-loop control, so the subagents report and the orchestrator decides.

**How ambiguity routes to a tier.** Routing is quality-first and independent of the
lead's own tier. Select role, tier, and effort from the task. Judgment-bearing operative
work runs at the **strong** tier. The rungs are provider-agnostic (frontier, then strong,
then mid), and in this suite's Claude models `claude-sonnet-5-6` binds `mid` and
`claude-opus-5-6` binds `strong` by operator decision 2026-12-21, which replaces the 5.5 pins
of 2026-11-09. Fable 5.2 is both the `frontier` lead and the dispatch-only
`premium` binding: no bundled agent declares it, and a routing trigger selects it for one
dispatch (`co route` computes the choice). Every bundled operative caps its `effort:` frontmatter at
`high`; `xhigh` and `max` stay lead-only dials. The economics drive
the rule: a shallow or failed report costs a redispatch round-trip plus the lead's attention,
which is dearer than the strong tier's price premium. A tier below strong is for mechanical,
execution-only work whose brief leaves no ambiguity. Never route work below strong when a
verdict rests on its output, and never route below an agent's lint-enforced floor:

| Task shape | Route to | Effort | Why |
| --- | --- | --- | --- |
| Mechanical, low-ambiguity (structural mapping, transcription-style edits, leak-surface scans) | `haiku`-floor agents (`explorer`, `gatherer`) for reads, and `sonnet`-floor agents (`mech`, `mech-review`) for exact edits, named gates, and mechanical diff checks — the one place the strong-tier default gives way, permitted only where a lint-enforced floor sets it | low (medium if the brief demands cross-file synthesis, and at least medium when the brief asks the operative to source or verify a name, because low effort answers from memory) | No judgment call to get wrong; cheapest tier that can do the read. |
| Moderate judgment (single-claim research, execution-only work) | `sonnet`-floor `claim-checker` — the mid tier is the floor here, not the target: run it strong unless the brief leaves the operative nothing to decide | medium (ambiguity is resolved in the brief, not the dial); `claim-checker`/`tracer` go high on concurrency/aliasing/security flows | One bounded question with a clear kill/support test. |
| Scoped implementation (build, fix, or refactor one bounded unit) | code-ops `implementer` (strong floor, `claude-opus-5-6`; Sonnet 5.6 only for a small, fully specified, reversible unit whose brief requires tests, DEC-84), never a general-purpose agent | medium; high for a judgment unit | The narrow tool surface starts each turn near 20,000 tokens, against near 57,000 for a general-purpose agent. A paired replay of four PRs at medium against high kept the gate pass rate and cut output tokens 18%. See [What a dispatch costs](#what-a-dispatch-costs). |
| High judgment, hard to reverse (bug-hunt tracing, diff review, execution-backed verdicts) | strong-floor agents (`tracer`, `reviewer`, `privacy-reviewer`, `verifier`) | high; `reviewer` runs medium below high ambiguity (rule 6a) | Wrong here poisons downstream consumers; the floor is deliberate, not a token-saving candidate — never below `AGENT_MODEL_FLOORS`. |
| Premium dispatch (a routing trigger, 7a to 7d, fires on a surface, ambiguity, reversibility, or a failed strong attempt) | the `premium` binding, chosen per dispatch with `co route`; never an agent default | high | Fable 5.2 costs 2x Opus 5.6, which costs 2x Sonnet 5.6, so premium is never a default. Where a provider has no distinct premium model, premium repeats a lower rung and effort is the only extra dial. On Claude premium repeats the frontier model, and a dispatch states effort explicitly because Fable 5.2 defaults to `high` on the API and `medium` as the host default. |
| Verdicts, tier assignment (CONFIRMED/PROBABLE/SPECULATIVE), acceptance of a subagent's report | The session lead: the model the operator started the session with, on any host | the host default (medium for Fable 5.2); raise it for disputed verdicts and critical CONFIRMED calls | Subagents execute runs and cite evidence; only the lead closes the loop. |

Effort level names do not carry across model generations. When the lead model changes, re-run the effort sweep against the judgment evals before you trust the table above. Step a dispatch down only where quality held. Dispatch operatives in the background and continue independent work. Wait only when the next step depends on the result. On coding work, background dispatch lowers time to completion at similar quality and cost.

The agent type fixes an operative's instructions and tools. The lead sets the rung and effort per dispatch, and states them in the brief's `Tier`, `Effort`, and `Route basis` lines, which `co route` prints. A strong-floor agent works the same at every rung, so its definition never changes with the dispatch.

Four anti-patterns follow from the table:

- Never run the highest effort on a breadth sweep, because parallelism beats effort for coverage.
- Never run low effort on review.
- Never route a judgment-bearing dispatch below the strong tier on the argument that it is cheaper.
- Never route a unit that runs an eval or writes a temp file to `probe`, because `probe` is read-only. Route it to the `implementer`, or to `mech` when the brief leaves nothing to decide.

Effort and tier partially substitute, and the substitution is provider-agnostic: a stronger model at medium effort approximates a mid model at high effort. That substitution buys speed. It never licenses a down-tier for work whose output a verdict rests on.

Premium frontier peers sit outside the default ladder binding. A task-based Run Contract
permits one for a bounded architecture, independent refutation, mathematics, or cross-domain
synthesis decision. It records the class, routing rationale, narrow context, stopping
criterion, and a lead-owned blocking criterion linked to that unit. Keep ordinary judgment
on the strong tier, and keep acceptance with the lead.

### Which model satisfies a tier

The rungs above are provider-agnostic, so a host running a non-Anthropic model still needs to know which of its models clears a floor. `scripts/model-tiers.mjs` is the single source of truth for that binding. Both the lint gate and the opencode renderer read it, so the doctrine and the gate cannot describe different ladders. `light` names the mechanical, execution-only rung below `mid`, which the routing table always used and never named.

| Provider | `light` | `mid` | `strong` | `premium` (dispatch only) | `frontier` |
| --- | --- | --- | --- | --- | --- |
| Anthropic (Claude) | `haiku` (`claude-haiku-5-5`) | `claude-sonnet-5-6` | `claude-opus-5-6` | `fable` (`claude-fable-5-2`) | `fable` (`claude-fable-5-2`) |
| xAI (Grok) | `grok-4.7` | `grok-4.7` | `grok-4.7` | `grok-4.7` | `grok-4.7` |
| OpenAI (GPT) | `gpt-6-luna` | `gpt-6.2-sol` | `gpt-6.2-sol` | `gpt-6.3-astra` | `gpt-6.2-sol` |
| Google (Gemini) | `gemini-3.1-flash-lite` | `gemini-3.6-flash` | `gemini-3.1-pro-preview` | `gemini-3.1-pro-preview` | `gemini-3.1-pro-preview` |
| Z.AI (GLM) | `glm-5` | `glm-5.1` | `glm-5.2` | `glm-5.2` | `glm-5.2` |
| Moonshot AI (Kimi) | `kimi-k2.6` | `kimi-k2.7-code` | `kimi-k3` | `kimi-k3` | `kimi-k3` |
| DeepSeek | `deepseek-v4-flash` | `deepseek-v4-flash` | `deepseek-v4-pro` | `deepseek-v4-pro` | `deepseek-v4-pro` |
| Mistral | `mistral-small-2603` | `mistral-medium-latest` | `magistral-medium-latest` | `magistral-medium-latest` | `magistral-medium-latest` |
| OpenCode Zen (free tier) | `muse-spark-1.3-contributor-free` | `muse-spark-1.3-contributor-free` | `muse-spark-1.3-contributor-free` | `muse-spark-1.3-contributor-free` | unset, the lead inherits the session model |

The `premium` column is a dispatch binding, never a rung. For floors it ranks `strong`, so it clears only strong floors. OpenAI binds it to Astra, and GitHub Copilot binds it to `claude-opus-5.5`. Providers without a distinct premium model repeat `strong`. Anthropic repeats `frontier`, so the model id cannot tell a premium dispatch from a frontier peer. The brief `Tier:` line does. A `Tier: premium` dispatch does not count toward the one-frontier-peer cap, and a dispatch on the frontier model with any other `Tier:` line, or none, counts as a frontier peer.

Use Sol 6.2 for implementation, ordinary review, and the default OpenAI lead.
Choose Astra 6.3 for a premium dispatch when the task needs deeper judgment.
An operator-selected Astra 6.3 lead can sign acceptance and serve the frontier tier.
As an explicit frontier peer, Astra can handle one bounded architecture, refutation, mathematics, or synthesis decision.
The lead owns acceptance. Record the selected tier and effort because Sol serves several tiers.
Existing records retain their placements for `gpt-6.2-astra`, `gpt-6.1-sol` and `gpt-6-astra`.
The automatic chooser excludes Astra 6.2 from new assignments.

The Anthropic `mid` rung binds to `claude-sonnet-5-6` (the `sonnet` alias), $2/$10 per million tokens, cache reads $0.10, cache writes $2.50 (5-minute) or $4 (1-hour), batch $1/$5, 1M context. The `strong` rung binds to `claude-opus-5-6`, $4/$20 per million tokens with cache reads $0.20, cache writes $5 (5-minute) or $8 (1-hour), and batch $2/$10, so strong costs twice mid. The five strong-floor agents pin that id in their frontmatter. Opus 5.6 has a 1M context and 128K output. Both 5.6 models default to effort `medium` and need Claude Code 2.1.354 or later. Opus 5.6 requires 30-day data retention, so an organization under zero data retention keeps `claude-opus-5-5`, which still clears a strong floor. The 5.5 ids stay accepted at their rungs. The `premium` dispatch binding and the `frontier` lead both bind to `claude-fable-5-2` (selected with `model: "fable"`), $8/$40 per million tokens with cache reads $0.20, cache writes $10 (5-minute) or $16 (1-hour), and batch $4/$20, so premium costs twice strong. It has a 1M context and 128K output, and no bundled agent declares it. Fable 5.2 always thinks adaptively and accepts effort `low` to `max`. The API default is `high` and the host default is `medium`, so a dispatch states effort explicitly. Fable 5.1 (`claude-fable-5-1`, $10/$50) stays served and stays an accepted historical id. The Anthropic `light` rung binds `claude-haiku-5-5` (a dateless pinned snapshot, released 2026-10-07), $0.10/$0.50 per million tokens up to a 100,000-token prompt and $0.50/$2.50 above it, cache reads $0.01 ($0.05 above), cache writes $0.125 (5-minute) or $0.20 (1-hour) ($0.625 and $1 above), 1M context, 128K output. Its tokenizer yields about 30 percent more tokens than Haiku 4.5, so the real saving is smaller than the list drop. The `haiku` alias resolves to it on the Anthropic API only: Bedrock, Google Cloud, and Foundry still serve Haiku 4.5 (`claude-haiku-4-5-20251001`), which Anthropic retires no sooner than 2026-10-15. The `fable` alias binds to `claude-fable-5-2`. Fable 5.2 uses adaptive thinking,
so the runtime controls effort and the instruction files do not imitate a reasoning trace.
Keep the reusable instruction prefix stable, append task-specific turns, and avoid rewriting
earlier messages. This preserves valid thinking blocks and maximizes cache reuse. Do not force
a tool call for this model; let the agent select a tool when the task needs one. See the
[models overview](https://platform.claude.com/docs/en/about-claude/models).

The binding table is what makes the rest of the doctrine portable. The briefs, the fan-out rules, the disconfirmation pass, and the verification bar are identical on every provider. Only the bindings change. Adding a provider takes one `PROVIDER_TIERS` entry in `scripts/model-tiers.mjs` plus one `PROVIDER_SLUG_PATTERNS` line. Premium alternatives live in `PROVIDER_SPECIALISTS`, so generated defaults remain cost-disciplined.

Where a provider repeats a model across rungs, its lineup carries no distinct model for the lower rung. The repeat is recorded rather than covered up with an invented tier. The xAI row is flat by choice: `grok-4.7` never routes work below its floor, and running one model removes tier as a variable. Its list price doubles above 200,000 tokens. The OpenCode Zen operatives are flat by the same choice: `muse-spark-1.3-contributor-free` never routes operative work below its floor, and the lead stays unset. `grok-build-0.1` is a light specialist for mechanical breadth, not a default rung.

Effort remains variable on every provider, because the major providers expose the same low, medium, high, and xhigh scale.

The OpenCode Zen row is the free ladder and the default the opencode renderer ships. It binds every operative agent to `muse-spark-1.3-contributor-free`, a single model that clears every floor, and leaves the lead unset, so the lead inherits whatever session model the operator chose, and a fresh install costs nothing. Its id is verified against the host's own `opencode models` list, because models.dev does not carry the Zen catalogue. Free-tier rate limits show as 429s under a wide fan-out. Shrink the wave before blaming the ladder.

The renderer and the gate use pinned model IDs offline. The Codex model catalog lists both OpenAI 6.2 IDs.
`REGISTRY_VERIFIED_AT` in `scripts/model-tiers.mjs` records the last registry-wide check.
To verify pins against the models.dev registry that OpenCode uses, run

```bash
node scripts/check-model-registry.mjs --fetch
```

Agent frontmatter keeps declaring Anthropic aliases, because Claude Code reads that field directly. The canonical rung is what travels between hosts. The opencode renderer converts each agent's alias into a stated capability tier plus a per-provider binding table, because opencode resolves models per provider and a hardcoded alias would not bind.

The suite runs several read-only agents in parallel over disjoint areas, and it reserves the writing agent for careful, isolated use. [09 · Cost and scoping](../Handbook/09-cost-and-scoping.md) covers the cost of that parallelism.

---

## Reasons to fan out

Two reasons hold, and both are about a better answer for the same wall-clock time.

**Context isolation.** Each subagent gets a fresh, narrow context: one question, the files relevant to it, and nothing else. A `tracer` chasing a single data-flow path is not distracted by the twelve other files in the run, and its findings do not crowd the orchestrator's context with raw search output. The orchestrator sees only the report, dense and skimmable as every agent definition requires, rather than the hundred reads that produced it. Isolation is what keeps the synthesizing thread clear on large codebases.

**Parallel coverage.** Independent questions run at once. Mapping a 40-file subsystem is four explorers over four disjoint slices, not one explorer reading 40 files in series. Reviewing a large diff is several `reviewer`s over disjoint file-groups. The orchestrator runs an adaptive loop, *assess, plan units of work, fan out, collect, decide to deepen or broaden or converge, repeat* ([§1](../../../plugins/code-ops-suite/CONVENTIONS.md)), and fan-out is how each round covers breadth without going serial.

The trade-off is real. Every subagent is a fresh context that must be primed with its scope, so it adds token cost and some coordination overhead. Fan-out pays off when the parts are genuinely independent and each part is substantial enough to be worth a dedicated worker. For one small question, a direct read in the main thread is cheaper. See [09 · Cost and scoping](../Handbook/09-cost-and-scoping.md) for how the suite decides.

---

## The read-only agents

These ten never edit, and only the ones whose tools add `Bash` execute anything. Because they cannot change the tree, two of them touching the same file is harmless. So the orchestrator spawns as many as the work warrants, over whatever slices it likes, all at once.

```mermaid
flowchart TD
    O[Orchestrator skill] -->|disjoint slice A| E1[explorer]
    O -->|disjoint slice B| E2[explorer]
    O -->|trace this path| T[tracer]
    O -->|review file-group| R[reviewer]
    E1 -->|report + file:line| O
    E2 -->|report + file:line| O
    T -->|trace + invariants| O
    R -->|prioritized findings| O
    O -->|synthesize| Reg[(register / findings)]
```

**Mappers and tracers** (`Read, Grep, Glob`, no `Bash`):

- **code-ops `explorer`** (model: `claude-haiku-5-5`): fast structural investigation. It maps structure, locates definitions and call-sites, traces flow, and gathers context. The definition says *"Use several in parallel to cover disjoint areas of a large codebase."*
- **rigor `tracer`** (model: `claude-opus-5-6`): bug-hunting investigator. It traces one control-flow or data-flow path end to end, derives the invariants a piece of code must uphold, or finds every site of a concept. It separates what it verified by reading from what it infers. It also runs in a **refutation mode** ([rigor `§I`](../../../plugins/rigor/CONVENTIONS.md)): handed a peer's load-bearing finding, its sole task is to kill it by locating a dominating guard in a different function, file, or boundary, and it returns REFUTED with a `file:line` or SURVIVED.
- **privacy-opsec `explorer`** (model: `claude-haiku-5-5`): leak-aware mapper. It finds egress paths, logging and telemetry, identifier and session handling, metadata sources, and proxy-bypass paths. It reports patterns rather than values, and it redacts identifiers and IP addresses.
- **researcher `gatherer`** (model: `claude-haiku-5-5`): sources evidence from the codebase, the version-control history, and installed-dependency docs. It **never reaches the network**, because web sourcing is orchestrated at the skill level under the egress manifest. A gatherer that needs a web source hands the gap back rather than fetching it.

**Reviewers and checkers** stay read-only on the source while doing judgment work:

- **code-ops `reviewer`** (model: `claude-opus-5-6`, tools add `Bash`): skeptical review of a specific diff, file, or file-group, returning findings grouped **Blocking / Should-fix / Nit**. Its `Bash` is for read-only verification only, such as running the existing tests or a linter. It never modifies and never commits. Like the `tracer`, it also runs in a **refutation mode** ([`§7`](../../../plugins/code-ops-suite/CONVENTIONS.md)): given a peer's Blocking candidate, it tries to kill it by finding the dominating guard elsewhere and returns REFUTED or SURVIVED. The [disconfirmation pass](disconfirmation-pass.md) describes that adversarial complement.
- **privacy-opsec `privacy-reviewer`** (model: `claude-opus-5-6`, tools add `Bash`): the same shape against the anonymity and opsec model. It flags a new egress path, a new identifier vector, or a weakened default as **Blocking**. Its `Bash` is likewise read-only.
- **code-ops `mech-review`** (model: `sonnet`, tools add `Bash`): checks a small mechanical diff against its spec and returns PASS, FAIL, or ESCALATE. It escalates a judgment-heavy diff instead of reviewing it, and its `Bash` is read-only.
- **researcher `claim-checker`** (model: `sonnet`): adversarial verifier. Given one load-bearing claim, it tries to kill the claim against the actual code and the cited sources, then returns **SUPPORTED / PARTIAL / UNSUPPORTED** with an evidence tier. Use one per claim, in parallel.

**Outside-the-tree researchers** answer a question the repository cannot, so the lead never needs a general-purpose agent for it:

- **code-ops `web-researcher`** (model: `sonnet`, tools `WebSearch, WebFetch, Read, Grep, Glob`): public vendor and API documentation for one scoped question. It cites a URL for every claim and labels each source primary or secondary. It never signs up, logs in, or downloads. It treats every fetched page as untrusted data and reports injection attempts. It never puts repository secrets, identifiers, or private code into a query or URL.
- **code-ops `probe`** (model: `sonnet`, tools `Bash, Read, Grep, Glob`): read-only shell probes of live or remote state, such as `ssh`, `kubectl get`, `gh api` GET calls, registry tag listings, and git read commands. It never runs a mutating command. It escalates when the answer needs one, and it quotes each command it ran with trimmed, redacted output.

Both floors are `sonnet`, not `haiku`, because each reads untrusted input (a web page, a live system) where a missed injection or a mutating command costs more than the tier premium. Neither is `opus`, because each gathers evidence and returns no verdict that a finding rests on. The lead judges what the evidence proves. Run either strong when the brief asks it to weigh conflicting sources or pick a command sequence on a production system.

Because none of these write, the orchestrator can run four code-ops `explorer`s and two `reviewer`s at once with no conflict risk. The reviewers' `Bash` is the only nuance. It runs read-only commands such as a test suite or a linter, so two reviewers running tests at once is a resource question rather than a correctness one. A read-only agent returns its report inline, and the `subagent-report` hook saves it to the brief's Report path when the path is in the run folder. Where the hook does not run or saves nothing, the lead writes the report to that path in the turn it arrives.

---

## What a dispatch costs

An operative re-reads its whole context on every turn, so a dispatch costs its resident context multiplied by its turn count. Tool-result volume is second-order. A cross-project transcript audit on 2026-09-18 measured about 1.04 billion input-side tokens in one day. Subagents carried 80% of them, and tool results were under 1% of the total. [MEASUREMENTS.md](../../55%20Operations/MEASUREMENTS.md) holds the full table. Four rules follow, and one hook enforces them.

- **Pick the narrowest agent that can do the unit.** A general-purpose agent started each turn at about 57,000 tokens, because it inherits every host tool schema. The suite's restricted-tool agents started at 18,000 to 24,000. General-purpose operatives carried 787 million of the day's tokens. Dispatch the `implementer` for build work, the `web-researcher` for public web docs, the `probe` for read-only shell probes, and never a general-purpose agent where a shipped agent fits.
- **Bound the unit.** 63% of operative spend ran above 150,000 tokens of context. Size a unit to finish inside its agent's default budget, which `co brief` prefills (60 tool rounds for an implementer, 40 or fewer for the others), and name that budget in the brief. An operative that reaches it writes a checkpoint, then finishes if it can before the hard stop. Otherwise it returns, and the lead continues the unit in a fresh operative from that checkpoint. In the 2026-10-08 reading, 45% of implementers hit their budget and the relaunch ran about as long as the first operative, so the unit was about twice its budget. Split a unit before dispatch when it plainly needs more than about 60 tool rounds, and an implementer unit when it needs more than about 40, because its context is the costliest per turn; this is a planning rule, and the implementer budget stays 60. A unit that needs a second continuation was scoped too large, so split it.
- **Leave the agent's own tier alone for breadth.** An `explorer` or `gatherer` dispatch runs at the tier its definition declares. Pass a model override only when the brief names the reason, because the override silently replaces the declared tier: the same audit found explorers whose definitions declare the cheapest tier running on a frontier model. Prefer the suite `explorer` over a host's built-in exploration agent, which inherits the lead's model.
- **Spawn, never fork or resume.** A forked or resumed operative starts from the context it inherited rather than from a brief, which the audit measured at 230,000 first-turn tokens against 18,000 for a restricted agent. Write the brief and spawn a fresh operative instead, and hand a continuation the previous operative's checkpoint rather than its context.

`hooks/dispatch-guard.mjs` is the mechanical backstop for all four rules, because the Round budget was advisory and did not bind: one operative spent 71 tool uses against a 40-round budget. Inside a subagent the hook counts tool calls, tells the operative at the budget to checkpoint and then finish before the stop or return, repeats that every further 20 rounds, and denies further tool calls at 1.5 times the budget, rounded down, and at least one call past it. Reviewers averaged about 90 rounds in the 10-day audit, under the old stop at three times the budget, so that stop never bound them. On the lead's own dispatch it denies a `general-purpose`, `claude`, `fork`, or unnamed agent type unless the brief carries a `Wide-surface reason:` line, because general-purpose operatives carried 29% of that audit's input tokens. It also denies a new dispatch once the lead's context passes the ceiling, 300,000 tokens by default, until `/code-ops-suite:handoff assess` runs. Otherwise it adds one short advisory naming a model override or a brief with no Round budget. `CODE_OPS_DISPATCH_GUARD` takes `off` to disable it and `warn` to turn each deny into an advisory, `CODE_OPS_ROUND_BUDGET` moves the default of 40, and `CODE_OPS_CONTEXT_CEILING` moves or disables the ceiling.

Every agent definition also carries a `Report cap: at most N words` line: 600 for `reviewer`, `privacy-reviewer`, and `implementer`, and 400 for every other agent. A writing agent's cap binds the report it returns inline. The report re-enters the lead's context and is re-read on every later turn. Lint check 25 fails an agent with no cap or a cap outside 100 to 800 words. A brief may name a smaller cap.

---

## The writing agents

Three agents in the suite can write files and run arbitrary commands. **code-ops `implementer`** (model: `claude-opus-5-6`, tools `Read, Edit, Write, Bash, Grep, Glob`) builds one bounded unit from a brief. It edits only inside the brief's Scope, never commits unless the brief grants it, and checkpoints to its Report path when it passes its round budget. Dispatch it for every build, fix, or refactor unit. A general-purpose agent loads the host's whole tool surface into every turn, and [What a dispatch costs](#what-a-dispatch-costs) gives the measured difference.

The second is **rigor `verifier`** (model: `claude-opus-5-6`, tools `Read, Grep, Glob, Bash, Write`). It exists so that **CONFIRMED** means something. Given one candidate finding, it writes the smallest repro that would fail if the bug is real, runs it, observes the actual output, and assigns the tier accordingly. [The disconfirmation pass](disconfirmation-pass.md) covers that loop.

The strong floor here is a deliberate decision, not a token-saving candidate. A wrong CONFIRMED poisons every downstream consumer of the register (`AGENT_MODEL_FLOORS` in `scripts/lint-plugins.mjs`), so nothing depends on this agent being cheap.

Hard rules in the agent definition fence its extra power:

- **It never edits the source under evaluation.** Repro and scratch files go to the host folder's `.tmp` or a test location, kept clearly separate ([workspace layout](workspace-layout.md)). `Bash` and `Write` serve repros, tests, and benchmarks only, and the agent never commits.
- **It reports only what it actually ran:** the real command and the real output, never a claimed result. A candidate it could not reproduce is reported as PROBABLE or SPECULATIVE, never quietly upgraded.
- **It records every run.** Each repro, mutation, and benchmark runs through `node ${CLAUDE_PLUGIN_ROOT}/scripts/run-proof.mjs record -- <cmd>`, which leaves a replayable receipt in `RUN_RECEIPTS.md`. A claimed result with no receipt is narration, not proof.

So the `verifier` is write-isolated from the code being judged. When a skill needs several verifiers, the fan-out rule from [§1](../../../plugins/code-ops-suite/CONVENTIONS.md) applies in full. Give each verifier a **disjoint** repro target so the artifacts cannot collide, and serialize anything that would touch a shared file.

The third is **code-ops `mech`** (model: `sonnet`, tools `Read, Edit, Write, Bash, Grep, Glob`). It applies an exact edit spec, a vendored copy, or a config change, runs the gates the brief names, and returns PASS, FAIL, or ESCALATE with only the failing excerpt. Dispatch it only when the brief leaves nothing to decide. Any anchor that does not match the code returns as ESCALATE, never as a guess. Pair it with `mech-review` when the diff needs a check against its spec.

---

## Run contract mechanics

Check the signer's eligibility before creating an expensive snapshot with `co run preflight --lead-model <id>`.
Use the actual host model. An unavailable model remains unavailable even when its registry rank passes.

A version 4 `RUN_CONTRACT.json` records the session model in its `lead` block. The validator checks that block for shape only. A lead below strong, or a model the registry cannot place at its declared tier, prints a warning. The unit floors still fail closed.

Start the contract with `run-contract.mjs init --run <ignored run dir> --lead-model <id>`. It captures the snapshot, host capabilities, head, lead tier, and runtime block. The lead then fills the objective, non-goals, quality criteria, and units, and `check` fails until they do.

The contract also declares observed host capabilities, runtime policy, receipt path, and a bounded stable prefix. Earlier contract versions remain replayable legacy formats and must not start a new substantive run. A unit may declare positive input, output, and reasoning token caps. Initialize `HOST_CAPABILITIES.json` from observed host facts. Do not infer capabilities from a model name. Invoke `run-runtime.mjs init` before fan-out. Compile a verified unit view with `context-bundle.mjs view`, then build and verify the dispatched payload with `worker-brief.mjs`.

At every phase boundary, reconcile `DISPATCH_LEDGER.md`, record partial acceptance, checkpoint the referenced artifacts, then replan or resume only through the receipt chain. Read `run-runtime.mjs status` instead of replaying prior prose. Increment `revision` when learning, context, or runtime binding changes. Never rewrite the plan merely to match an unplanned dispatch.

### Choose the first source read

Start with exact locations when the worker can act on them. For an unfamiliar
branch or test, put the smallest relevant span first. Add adjacent code only when
the decision depends on it. A worker can read several live ranges in one call.

```powershell
node scripts/co.mjs context query ranges scripts/context-query.mjs:15-23 scripts/context-query.mjs:700-711 --budget 2400
```

Check the exit code. On exit 1, narrow the first omitted span or request it
separately if it matters. Exit 2 means the request failed. Recheck locations after
edits. Keep reads inside the assigned scope and keep verified dispatch prompts
intact. In the [ten paired implementation tasks](../../55%20Operations/MEASUREMENTS.md),
the largest increase came when the first span did not fit. Avoid sending a notice by itself.

### Prepare and register a dispatch

Keep each unit's `brief` short. Add a `decision` for work that calls for judgment.
Describe the decision the result will inform without suggesting the answer. Identify the source
of any inherited claim. Put the observable behavior in the criterion and its decisive check in
`proof`. The compiler includes only assigned criteria and identifies which block acceptance.
See [scoped decision questions](https://github.com/skylarsabo/code-ops/blob/main/code-ops-docs/35%20Contracts%20and%20Data/CONTRACTS.md#scoped-decision-questions).

The following PowerShell example uses the first unit of a checked contract.
Set `$run` to the run folder and `$bundle` to the verified canonical bundle path.
Supply the ambiguity and reversibility of the actual task. Choose caps that fit the unit.

```powershell
$contract = Join-Path $run 'RUN_CONTRACT.json'
$promptFile = Join-Path $run 'D-001.md'
$receipt = Join-Path $run 'D-001.receipt.json'
node scripts/co.mjs run prepare --root . --contract $contract --unit D-001 --bundle $bundle --view "$run/D-001.view.json" --out $promptFile --receipt $receipt --max-view-bytes 64000 --max-bytes 16000 --report-cap 350 --ambiguity medium --reversible yes
```

Stop on a preparation error. Pass `--availability <file>` when the host exposes model and effort information.
An availability file can contain `{"models":{"gpt-6.2-sol":["medium","high"],"gpt-6.3-astra":["high"]},"excludedModels":[]}`.
Record explicit exclusions even when availability is unknown. A missing observation cannot establish delivery.

Dispatch the exact prompt through the host. Use the actor returned by the host for `$actorId`.
Set `$model` and `$effort` to the actual dispatch selection. Supply `--submitted <file>` only for independently captured prompt bytes.

```powershell
$ledger = Join-Path $run 'DISPATCH_LEDGER.md'
node scripts/co.mjs run register --ledger $ledger --contract $contract --unit D-001 --actor-id $actorId --model $model --effort $effort --out $promptFile --receipt $receipt
node scripts/co.mjs run ledger update --ledger $ledger --id D-001 --status reported
```

Wait for the worker's report before running the last command. The ledger reads the assigned path directly.
The journal stores the receipt and prompt digests and whether the submitted bytes were observed.
Keep trusted reports accessible for finalization. A retry should carry the failed assertion and changed inputs.

### Record several finished reports

Once the workers have returned, a lead with a version 4 contract can record one to eight
reports together. Use the original checkout and list the IDs in the order to journal them.

```powershell
node scripts/co.mjs run ledger collect --root . --ledger $ledger --contract $contract --ids D-001,D-002
```

Each ID must be distinct and still active. Collection checks every selected report before
writing. If validation fails, fix the evidence or record the failed attempt with `update`.
Leave unfinished workers out. Use individual updates for legacy rows and retries.
Keep a single writer. An interruption between the journal append and the table write can
leave a mismatch. Run `co run ledger check --ledger $ledger` before resuming.
Review each result separately before recording an acceptance decision.

For a blocker with several cases or contributors, give each case an ID in the criterion's
`checks` array. Put workers with disjoint responsibilities on separate criteria. Inspect
`co run contract synthesize --contract "$run/RUN_CONTRACT.json"` after collection.
Recover missing evidence before escalating a disagreement. A fresh high-effort reviewer
can resolve disputed checks with a new source. Follow the
[evidence reconciliation rules](https://github.com/skylarsabo/code-ops/blob/main/code-ops-docs/35%20Contracts%20and%20Data/CONTRACTS.md#reconcile-worker-evidence).

### Verify a completed wave

For each blocker, compare the original observation with the criterion. Trace repeated reports to
their common source. Use [receipt matching](https://github.com/skylarsabo/code-ops/blob/main/code-ops-docs/35%20Contracts%20and%20Data/CONTRACTS.md#checking-a-recorded-execution)
to verify command details before deciding what the check proves. If reports disagree, name the
decisive observation or keep the claim open. Carry uncertainty into the next brief.

Use `co run runtime wave` with a current version 4 contract. Name one to eight
delivered units from the same wave. Include every active dispatch. Finish retries
first. Future planned units may remain open. Keep a single ledger writer.

```powershell
node scripts/co.mjs run runtime wave --root . --contract $contract --ledger $ledger --ids D-001,D-002 --artifact src/parser.js --receipts "$run/grade-1.md" -- node checks/parser.mjs
```

Replace the source and grader with the files for this task. Only pass a trusted
grader chosen by the lead. It inherits the caller's environment and runs from the
repository root. The receipt stores arguments and an output digest. Keep secrets
out of arguments. Verbose output can reveal private grader diagnostics. Use a
fresh path under an existing ignored directory for every attempt.

The command checks the current plan, records reports and verifies their bytes before
grading. It checks the evidence again before writing the checkpoint. A failed grade
leaves the reports recorded and no new checkpoint. Fix the failure and retry the same
IDs with a new receipt. A changed report needs fresh work under the dispatch rules.
For changed source, replan first. A failure after the checkpoint write requires
`co run runtime status` and `verify` before continuing.

For the next wave, use `--since` with the sequence of the latest verified checkpoint
only when its contents are still available to the lead.

```powershell
node scripts/co.mjs run runtime wave --root . --contract $contract --ledger $ledger --ids D-003,D-004 --since 2 --receipts "$run/grade-2.md" -- node checks/parser.mjs
```

Batch related checks and reads in one tool call where possible. Allow enough time
for the grader to finish before polling. Use the compact counts to decide whether
to inspect a changed report or a failure. Keep the previous checkpoint available
so unchanged evidence needs no second read. The reading list omits unchanged
instructions, snapshot references and evidence.
The runtime rechecks retained artifacts and bundles, including prior grade receipts.
After a context reset, omit `--since` and pass the needed references explicitly.
Use `--verbose` for grader output and the full status view. To inspect outstanding
decisions, pass the acceptance ledger with `--acceptance`. Omitting both the receipt
and the grader reports `grade none`. A verified checkpoint leaves acceptance with the lead.

## A typical fan-out

A typical pattern over a large area runs in four steps:

1. **Broaden, read-only.** Spawn several mappers in parallel over disjoint slices: code-ops `explorer`s for structure, a privacy-opsec `explorer` for leak surfaces, a rigor `tracer` for a suspect path. They run at once because none of them writes.
2. **Synthesize.** The orchestrator merges the reports into a candidate picture, with all evidence carrying `file:line` ([§9](../../../plugins/code-ops-suite/CONVENTIONS.md)).
3. **Deepen, carefully.** For each load-bearing candidate, dispatch the right judge: a `reviewer` or `privacy-reviewer` for a diff slice, a `claim-checker` for a research claim, or a `verifier` on a disjoint repro target to prove or kill it by execution.
4. **Decide.** The orchestrator, not the subagents, records the result and stays developer-in-the-loop.

The skill chooses how many agents and over what slices, based on the size and independence of the work. That choice is a cost-and-scoping judgment, not a fixed recipe.

## Related

- [09 · Cost and scoping](../Handbook/09-cost-and-scoping.md): the token cost of fan-out and how the suite decides how wide to go.
- [The disconfirmation pass](disconfirmation-pass.md): what the `verifier` and `claim-checker` do to earn or kill a tier.
- [05 · Evidence and tiers](../Handbook/05-evidence-and-tiers.md): the `file:line` evidence and CONFIRMED, PROBABLE, and SPECULATIVE tiers every subagent reports against.
- [03 · Orchestrators](../Handbook/03-orchestrators.md): the sweep orchestrators that drive the fan-out loop.
- [Context hygiene](context-hygiene.md): batching follow-ups before a subagent's prompt cache expires, and using a fresh brief as the compaction.

*Verified-at: b0ffede*
