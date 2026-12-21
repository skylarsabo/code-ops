# Model tiers

Generated in the code-ops repository by `scripts/build-opencode-dist.mjs`. Do not edit.

The suite routes operative work by capability tier, not by model name. The ladder is
provider-agnostic — `frontier > strong > mid > light` — so any host can tell which of its
models satisfies an agent’s floor. That is what makes the orchestration doctrine portable:
the briefs, the fan-out rules, and the verification bar are identical everywhere, and only
this table changes between providers.

Model ids are pinned. The last registry-wide models.dev check was 2026-10-01.
Provider notes record newer host-catalog checks. CLI-verified providers record their own dates.
Re-verify with `node scripts/check-model-registry.mjs --fetch` in the code-ops repository.

## Tier bindings

| Provider | `light` | `mid` | `strong` | `frontier` |
| --- | --- | --- | --- | --- |
| Anthropic (Claude) | `anthropic/claude-haiku-5-5` | `anthropic/claude-sonnet-5-6` | `anthropic/claude-opus-5-6` | `anthropic/claude-fable-5-2` |
| xAI (Grok) | `xai/grok-4.7` | `xai/grok-4.7` | `xai/grok-4.7` | `xai/grok-4.7` |
| OpenAI (GPT) | `openai/gpt-6-luna` | `openai/gpt-6.2-sol` | `openai/gpt-6.2-sol` | `openai/gpt-6.2-sol` |
| Google (Gemini) | `google/gemini-3.1-flash-lite` | `google/gemini-3.6-flash` | `google/gemini-3.1-pro-preview` | `google/gemini-3.1-pro-preview` |
| Z.AI (GLM) | `zai/glm-5` | `zai/glm-5.1` | `zai/glm-5.2` | `zai/glm-5.2` |
| Moonshot AI (Kimi) | `moonshotai/kimi-k2.6` | `moonshotai/kimi-k2.7-code` | `moonshotai/kimi-k3` | `moonshotai/kimi-k3` |
| DeepSeek | `deepseek/deepseek-v4-flash` | `deepseek/deepseek-v4-flash` | `deepseek/deepseek-v4-pro` | `deepseek/deepseek-v4-pro` |
| Mistral | `mistral/mistral-small-2603` | `mistral/mistral-medium-latest` | `mistral/magistral-medium-latest` | `mistral/magistral-medium-latest` |
| OpenCode Zen (free tier) | `opencode/muse-spark-1.3-contributor-free` | `opencode/muse-spark-1.3-contributor-free` | `opencode/muse-spark-1.3-contributor-free` | session model (lead unset) |
| GitHub Copilot (AI Credits) | `github-copilot/gpt-6-luna` | `github-copilot/gemini-3.8-flash` | `github-copilot/gpt-6-sol` | `github-copilot/gpt-6-sol` |

Where a provider repeats a model across two rungs, its lineup has no distinct model for
the lower one. The collapse is recorded rather than papered over with an invented tier.

## Provider notes

- **Anthropic (Claude)** — The reference ladder — the one agent frontmatter aliases resolve against. Operator decision 2026-12-21: `mid` binds to Claude Sonnet 5.6 (`claude-sonnet-5-6`, the model the `sonnet` alias resolves to), $2/$10 per million tokens, cache reads $0.10, cache writes $2.50 (5-minute) or $4 (1-hour), batch $1/$5, 1M context. The same decision binds `strong` to Claude Opus 5.6 (`claude-opus-5-6`, the model the `opus` alias resolves to), $4/$20 per million tokens, cache reads $0.20, cache writes $5 (5-minute) or $8 (1-hour), batch $2/$10, 1M context, 128K output; the five strong-floor agents pin that id in frontmatter. Both 5.6 models keep the 5.5 prices, default to effort `medium`, and need Claude Code 2.1.354 or later. Opus 5.6 requires 30-day data retention, so an organization under zero data retention keeps `claude-opus-5-5`, which stays an accepted strong id. Operator decision 2026-11-09 binds `premium` and `frontier` to Claude Fable 5.2 (`claude-fable-5-2`, a dateless pinned snapshot the `fable` alias resolves to), $8/$40 per million tokens, cache reads $0.20, cache writes $10 (5-minute) or $16 (1-hour), batch $4/$20, 1M context, 128K output. Premium is dispatch-only, ranks strong, and repeats the frontier model (`premiumCollapse: frontier`), so a dispatch selects it through a routing trigger with the `fable` alias and only the `Tier:` line of the brief tells it from a frontier peer. Fable 5.1 (`claude-fable-5-1`, $10/$50) stays accepted for historical stamps. Every bundled operative caps its `effort:` frontmatter at `high`. Decision 2026-10-07: `light` binds Claude Haiku 5.5 (`claude-haiku-5-5`, a dateless pinned snapshot the `haiku` alias resolves to on the Anthropic API only), $0.10/$0.50 per million tokens up to a 100,000-token prompt and $0.50/$2.50 above it, cache reads $0.01 ($0.05 above), cache writes $0.125 (5-minute) or $0.20 (1-hour) ($0.625 and $1 above), 1M context, 128K output, default effort `medium`. Its tokenizer yields about 30 percent more tokens than Haiku 4.5, so the real saving is smaller than the list drop. Bedrock, Google Cloud, and Foundry still serve Haiku 4.5 (`claude-haiku-4-5-20251001`), which Anthropic retires no sooner than 2026-10-15. `frontier` is Fable 5.2, lead-only; no bundled agent declares frontier as a floor.
- **xAI (Grok)** — Every rung binds to `grok-4.7` by deliberate choice. It replaces `grok-4.6` at the same $2/$6 list price and keeps the low/medium/high/xhigh effort dial, so effort stays the live dial and no rung routes below the floor. Input, output, and cache reads double above 200,000 tokens, which is why the host compacts near 184,000 tokens, at 72 percent of the 256,000-token window. `grok-build-0.1` is the fast coding specialist, not a default rung.
- **OpenAI (GPT)** — `gpt-6.2-sol` serves `mid`, `strong`, and the default `frontier` binding. Choose `gpt-6.3-astra` for a premium dispatch or one bounded frontier decision. The Codex host catalog listed both models on 2026-12-11. Record the selected tier and effort with each dispatch.
- **Google (Gemini)** — The only Pro-class id in the registry carries a `-preview` suffix, so `strong`, `premium`, and `frontier` share it. Re-pin once a stable Pro id ships.
- **Z.AI (GLM)** — A tight lineup: the top model serves `strong`, `premium`, and `frontier`.
- **Moonshot AI (Kimi)** — `kimi-k2.6` is the general agent-loop light rung, `kimi-k2.7-code` is the coding-specialized mid rung, and `kimi-k3` serves `strong`, `premium`, and `frontier`.
- **DeepSeek** — A two-model lineup, so each of its models covers several rungs. The cheapest ladder here by a wide margin.
- **Mistral** — Only the `magistral` line reasons, so the upper rungs are built from it. `magistral-small` left the models.dev registry, so the light rung binds `mistral-small-2603`, the current dated small id (verified 2026-10-01).
- **OpenCode Zen (free tier)** — Zero account cost with a single operative model. Light, mid, strong, and premium all bind to `muse-spark-1.3-contributor-free`, so no operative dispatch routes below its floor and tier-routing is not a variable on this provider. No free model holds a cited frontier result, so the lead stays unset and inherits the session model. Free-tier rate limits appear as 429s under a wide fan-out; shrink the wave before blaming the ladder.
- **GitHub Copilot (AI Credits)** — Copilot bills GitHub AI Credits (1 credit = $0.01) from input, cached, cache-write, and output tokens. Each rung binds the lowest-cost verified model that meets it. Sol serves both top rungs because it is the calibrated frontier on the OpenAI ladder and costs less than Opus 5.5 or Grok 4.7 on a standard operative workload. The dispatch-only `premium` binding is Opus 5.5 (`claude-opus-5.5`), the same model as the `opus` specialist below. PROVIDER_PRICES carries the per-million rates the live chooser and the cost report read.

## Premium specialists

Specialists are explicit bounded alternatives. They never replace a ready-made config’s
default lead or operative binding:

- `openai/gpt-6.3-astra` — `frontier` for difficult architecture, independent refutation, mathematics, cross-domain synthesis. Select one bounded peer explicitly when architecture, refutation, mathematics, or synthesis justifies it. Record the rationale, stopping criterion, and lead-owned blocking criterion. Ordinary judgment stays on Sol at the strong tier, and final acceptance stays with the session lead.
- Legacy fallback `openai/gpt-6.2-astra`. Preserve the rank and strong authorization of historical records. Exclude this model from new automatic choices.
- Legacy fallback `openai/gpt-6-astra`. Retained for historical stamps, explicit frontier dispatches, and premium fallback when the host does not offer Astra 6.3. Ordinary automatic selection excludes it.
- `xai/grok-build-0.1` — `light` for mechanical breadth, high-volume file and log triage. Fast coding model at $1/$2 per million tokens, with no effort dial and a 256k window. The live OpenCode chooser may bind a light agent to it when the host lists it. It is not the default light pin, and it never satisfies a mid, strong, or frontier floor.
- `github-copilot/claude-opus-5.5` — `strong` for quality-first judgment, review. Opus 5.5 at $4/$20 per million tokens, cache reads $0.20 and cache writes $5. Select it for a unit where review quality outweighs the premium over Sol.
- `github-copilot/grok-4.7` — `strong` for short high-output units. Grok 4.7 at $2/$6 per million tokens, but cached input costs $0.50, 2.5 times Sol and Opus 5.5, and every rate doubles above 200,000 tokens. It suits short units with a large output, not a long lead.
- `github-copilot/claude-haiku-4.5` — `light` for mechanical breadth. Haiku 4.5 at $1/$5 per million tokens. A light alternative to Luna when the unit needs a Claude model.
- `github-copilot/mai-code-1.1-flash` — `light` for mechanical breadth, high-volume file and log triage. MAI Code 1.1 Flash at $0.20/$1.20 per million tokens. It never satisfies a mid, strong, or frontier floor.

## Ready-made configs

One config per provider ships under `configs/`, each binding every agent to its tier:

- `configs/opencode.anthropic.json`
- `configs/opencode.xai.json`
- `configs/opencode.openai.json`
- `configs/opencode.google.json`
- `configs/opencode.zai.json`
- `configs/opencode.moonshotai.json`
- `configs/opencode.deepseek.json`
- `configs/opencode.mistral.json`
- `configs/opencode.opencode.json`
- `configs/opencode.github-copilot.json`
- `configs/model-profile.github-copilot.json` — a starter chooser profile with prices and cost gates. Copy it to `~/.claude/code-ops/opencode-model-profile.json`.

`opencode.json` at the root leaves agent models unset for dynamic selection from your enabled models.
Desktop selection honors explicit show/hide overrides and recent provider/family defaults in live
insertion order; unreadable applicable stores deny. Sorted startup metadata refuses tied automatic
defaults until live order is available. Startup uses a guarded `models --pure --verbose` child, and current
host discovery authorizes dispatch and execution. Alternate desktop stores need `CODE_OPS_DESKTOP_STORE`.
The lead inherits the session model. Merge whichever config you want into your own config rather
than overwriting a config you already have, and keep your own copy out of a refresh.

## Run contracts

`run-contract.mjs` requires a `frontier` lead in every version 4 `RUN_CONTRACT.json`.
The `opencode` ladder leaves the lead unset and binds no frontier model. Its contracts need a session model that another provider binds to `frontier`.

A `calibration` block is the only exception. It serves calibration arms (b) and (c) on the
assess-only track, and it admits a `strong` lead such as `muse-spark-1.3-contributor-free`. The validator rejects
the block when the lead model also serves the `frontier` rung, because that arm cannot
measure a strong-versus-frontier gap. That rules out a strong lead from: xAI (Grok), OpenAI (GPT), Google (Gemini), Z.AI (GLM), Moonshot AI (Kimi), DeepSeek, Mistral, GitHub Copilot (AI Credits).

Contracts take bare model ids. Write `muse-spark-1.3-contributor-free`, not `opencode/muse-spark-1.3-contributor-free`. The
provider-prefixed form in the table above and in `opencode.json` fails the tier check.

## Agent floors

Each bundled agent states its required tier in its own file. For reference:

| Agent | Required tier |
| --- | --- |
| `code-ops-suite-explorer` | `light` |
| `code-ops-suite-implementer` | `strong` |
| `code-ops-suite-mech-review` | `mid` |
| `code-ops-suite-mech` | `mid` |
| `code-ops-suite-probe` | `mid` |
| `code-ops-suite-reviewer` | `strong` |
| `code-ops-suite-web-researcher` | `mid` |
| `privacy-opsec-suite-explorer` | `light` |
| `privacy-opsec-suite-privacy-reviewer` | `strong` |
| `rigor-tracer` | `strong` |
| `rigor-verifier` | `strong` |
| `researcher-claim-checker` | `mid` |
| `researcher-gatherer` | `light` |

Reasoning effort is a separate dial and routes by ambiguity, not by tier: low for
mechanical work, medium for implementation and verification execution, high for review.
The major providers expose the same low/medium/high/xhigh scale, so the effort doctrine
transfers unchanged alongside the tier table.
