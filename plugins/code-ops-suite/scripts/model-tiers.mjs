// Data-only map of the suite's provider-agnostic model tiers.
//
// WHY: code-ops-docs/40 Engineering/Techniques/subagent-trade-offs.md states the routing rule in provider-agnostic
// terms (frontier > strong > mid), but the gate that enforced it hardcoded Anthropic's
// alias ladder. A reader on another host could not tell which of their models satisfied a
// floor. This module is the single source of truth for both readings, so the doctrine and
// the gate cannot describe different ladders.
//
// Two consumers:
//   - scripts/lint-plugins.mjs        — resolves agent frontmatter aliases to a rank and
//     compares against AGENT_MODEL_FLOORS. Ordering is unchanged from the hardcoded
//     { haiku: 0, sonnet: 1, opus: 2 } scale it replaced.
//   - scripts/build-opencode-dist.mjs — renders the per-provider binding table that ships
//     with the opencode distribution.
//
// Adding a provider means adding one PROVIDER_TIERS entry. Agent frontmatter keeps using
// Anthropic aliases, because Claude Code reads that field directly; the canonical rung is
// what travels to other hosts.

// The canonical capability rungs, weakest first. `light` names the rung the doctrine
// describes but never named — the mechanical, execution-only tier below `mid`.
export const TIER_ORDER = ['light', 'mid', 'strong', 'frontier'];

export const TIER_RANK = Object.fromEntries(TIER_ORDER.map((tier, index) => [tier, index]));

// The launch ledger also runs in the compact snapshot hook. Share dispatch vocabulary
// without pulling the routing CLI or its agent-file readers into that hook.
export const DISPATCH_RUNGS = ['light', 'mid', 'strong', 'premium', 'frontier'];
export const UNIT_SIZES = ['S', 'M', 'L'];

// Agent frontmatter vocabulary (Anthropic aliases) resolved to canonical rungs. This is
// the only alias set `model:` may carry in plugins/*/agents/*.md.
export const CLAUDE_ALIAS_TIER = {
  haiku: 'light',
  sonnet: 'mid',
  opus: 'strong',
  // Full model id, not an alias: operator decision 2026-12-21 rebinds the Claude strong
  // rung to Opus 5.6 (it was Opus 5.5 from 2026-11-09). Agent frontmatter names it directly
  // (Claude Code reads `model:` verbatim), so it must resolve here too, alongside the short
  // aliases above. The floor gate ranks the declared label, not the model behind it: the
  // `opus` alias and the full id both rank strong. A full Sonnet id is not listed: no agent
  // pins one, and an unknown label fails the floor gate, which errs toward refusing.
  'claude-opus-5-6': 'strong',
  // The previous pin stays valid for an operator who cannot use Opus 5.6, which requires 30-day
  // data retention.
  'claude-opus-5-5': 'strong',
  // Full model id for the same reason: the `haiku` alias resolved to claude-haiku-4-5-20251001 in
  // recent transcripts and stays on 4.5 on cloud hosts, so the light agents pin the id directly.
  'claude-haiku-5-5': 'light',
};

// Which concrete model serves each rung, per provider. A provider whose lineup has no
// distinct model for a rung repeats the nearest one above it; that collapse is deliberate
// and documented rather than hidden behind an invented tier.
//
// REGISTRY_VERIFIED_AT records the last registry-wide models.dev check. Provider notes
// name host-catalog verification for pins newer than that check. They are pinned, not
// fetched, so the renderer and the gate stay offline and deterministic. Re-verify them with
// `node scripts/check-model-registry.mjs --fetch`, which is opt-in for exactly that reason.
//
// Adding a provider is one entry here plus one PROVIDER_SLUG_PATTERNS line. Nothing else in
// the suite hardcodes a model name.
// Held at 2026-10-01: on 2026-12-21 models.dev listed every Anthropic pin, but `--fetch` still failed for
// `grok-build-0.1` and the Copilot `gemini-3.8-flash` and `mai-code-1.1-flash` pins. Bump the date
// after a passing `--fetch`.
export const REGISTRY_VERIFIED_AT = '2026-10-01';

// `premium` is a dispatch-only binding, never a rung. It ranks `strong`, so it clears only
// strong floors, and TIER_ORDER, CLAUDE_ALIAS_TIER, and the agent floors do not name it. A unit
// selects it per dispatch (scripts/route-unit.mjs) when a routing trigger fires; a premium model
// costs about twice the strong pin (Fable 5.2 is $8/$40 against the Opus 5.6 pin at $4/$20), so
// it is never a default. Each provider records
// `models.premium` and `premiumCollapse`: the rung whose model premium repeats, or null when the
// lineup has a distinct premium model. The collapse is stated here, not left to inference.
// `dispatchAlias` appears only where the host takes a short alias in its dispatch parameter.

export const PROVIDER_TIERS = {
  anthropic: {
    id: 'anthropic',
    label: 'Anthropic (Claude)',
    aliases: { light: 'haiku', mid: 'sonnet', strong: 'opus', frontier: 'fable' },
    // The `model` a dispatch passes. `strong: null` omits the parameter so the agent's frontmatter
    // pin applies; `premium: 'fable'` repeats the frontier alias, because premium and frontier
    // share one model here and only the brief's `Tier:` line tells them apart.
    dispatchAlias: { light: 'haiku', mid: 'sonnet', strong: null, premium: 'fable', frontier: 'fable' },
    models: {
      light: 'claude-haiku-5-5',
      mid: 'claude-sonnet-5-6',
      strong: 'claude-opus-5-6',
      premium: 'claude-fable-5-2',
      frontier: 'claude-fable-5-2',
    },
    premiumCollapse: 'frontier',
    notes: 'The reference ladder — the one agent frontmatter aliases resolve against. Operator decision 2026-12-21: `mid` binds to Claude Sonnet 5.6 (`claude-sonnet-5-6`, the model the `sonnet` alias resolves to), $2/$10 per million tokens, cache reads $0.10, cache writes $2.50 (5-minute) or $4 (1-hour), batch $1/$5, 1M context. The same decision binds `strong` to Claude Opus 5.6 (`claude-opus-5-6`, the model the `opus` alias resolves to), $4/$20 per million tokens, cache reads $0.20, cache writes $5 (5-minute) or $8 (1-hour), batch $2/$10, 1M context, 128K output; the five strong-floor agents pin that id in frontmatter. Both 5.6 models keep the 5.5 prices, default to effort `medium`, and need Claude Code 2.1.354 or later. Opus 5.6 requires 30-day data retention, so an organization under zero data retention keeps `claude-opus-5-5`, which stays an accepted strong id. Operator decision 2026-11-09 binds `premium` and `frontier` to Claude Fable 5.2 (`claude-fable-5-2`, a dateless pinned snapshot the `fable` alias resolves to), $8/$40 per million tokens, cache reads $0.20, cache writes $10 (5-minute) or $16 (1-hour), batch $4/$20, 1M context, 128K output. Premium is dispatch-only, ranks strong, and repeats the frontier model (`premiumCollapse: frontier`), so a dispatch selects it through a routing trigger with the `fable` alias and only the `Tier:` line of the brief tells it from a frontier peer. Fable 5.1 (`claude-fable-5-1`, $10/$50) stays accepted for historical stamps. Every bundled operative caps its `effort:` frontmatter at `high`. Decision 2026-10-07: `light` binds Claude Haiku 5.5 (`claude-haiku-5-5`, a dateless pinned snapshot the `haiku` alias resolves to on the Anthropic API only), $0.10/$0.50 per million tokens up to a 100,000-token prompt and $0.50/$2.50 above it, cache reads $0.01 ($0.05 above), cache writes $0.125 (5-minute) or $0.20 (1-hour) ($0.625 and $1 above), 1M context, 128K output, default effort `medium`. Its tokenizer yields about 30 percent more tokens than Haiku 4.5, so the real saving is smaller than the list drop. Bedrock, Google Cloud, and Foundry still serve Haiku 4.5 (`claude-haiku-4-5-20251001`), which Anthropic retires no sooner than 2026-10-15. `frontier` is Fable 5.2, lead-only; no bundled agent declares frontier as a floor.',
  },
  xai: {
    id: 'xai',
    label: 'xAI (Grok)',
    models: { light: 'grok-4.7', mid: 'grok-4.7', strong: 'grok-4.7', premium: 'grok-4.7', frontier: 'grok-4.7' },
    premiumCollapse: 'strong',
    notes:
      'Every rung binds to `grok-4.7` by deliberate choice. It replaces `grok-4.6` at the same $2/$6 list price and keeps the low/medium/high/xhigh effort dial, so effort stays the live dial and no rung routes below the floor. Input, output, and cache reads double above 200,000 tokens, which is why the host compacts near 184,000 tokens, at 72 percent of the 256,000-token window. `grok-build-0.1` is the fast coding specialist, not a default rung.',
  },
  openai: {
    id: 'openai',
    label: 'OpenAI (GPT)',
    models: {
      light: 'gpt-6-luna',
      mid: 'gpt-6.2-sol',
      strong: 'gpt-6.2-sol',
      premium: 'gpt-6.3-astra',
      frontier: 'gpt-6.2-sol',
    },
    premiumCollapse: null,
    notes:
      '`gpt-6.2-sol` serves `mid`, `strong`, and the default `frontier` binding. Choose `gpt-6.3-astra` for a premium dispatch or one bounded frontier decision. The Codex host catalog listed both models on 2026-12-11. Record the selected tier and effort with each dispatch.',
  },
  google: {
    id: 'google',
    label: 'Google (Gemini)',
    models: {
      light: 'gemini-3.1-flash-lite',
      mid: 'gemini-3.6-flash',
      strong: 'gemini-3.1-pro-preview',
      premium: 'gemini-3.1-pro-preview',
      frontier: 'gemini-3.1-pro-preview',
    },
    premiumCollapse: 'strong',
    notes: 'The only Pro-class id in the registry carries a `-preview` suffix, so `strong`, `premium`, and `frontier` share it. Re-pin once a stable Pro id ships.',
  },
  zai: {
    id: 'zai',
    label: 'Z.AI (GLM)',
    models: { light: 'glm-5', mid: 'glm-5.1', strong: 'glm-5.2', premium: 'glm-5.2', frontier: 'glm-5.2' },
    premiumCollapse: 'strong',
    notes: 'A tight lineup: the top model serves `strong`, `premium`, and `frontier`.',
  },
  moonshotai: {
    id: 'moonshotai',
    label: 'Moonshot AI (Kimi)',
    models: { light: 'kimi-k2.6', mid: 'kimi-k2.7-code', strong: 'kimi-k3', premium: 'kimi-k3', frontier: 'kimi-k3' },
    premiumCollapse: 'strong',
    notes: '`kimi-k2.6` is the general agent-loop light rung, `kimi-k2.7-code` is the coding-specialized mid rung, and `kimi-k3` serves `strong`, `premium`, and `frontier`.',
  },
  deepseek: {
    id: 'deepseek',
    label: 'DeepSeek',
    models: {
      light: 'deepseek-v4-flash',
      mid: 'deepseek-v4-flash',
      strong: 'deepseek-v4-pro',
      premium: 'deepseek-v4-pro',
      frontier: 'deepseek-v4-pro',
    },
    premiumCollapse: 'strong',
    notes: 'A two-model lineup, so each of its models covers several rungs. The cheapest ladder here by a wide margin.',
  },
  mistral: {
    id: 'mistral',
    label: 'Mistral',
    models: {
      light: 'mistral-small-2603',
      mid: 'mistral-medium-latest',
      strong: 'magistral-medium-latest',
      premium: 'magistral-medium-latest',
      frontier: 'magistral-medium-latest',
    },
    premiumCollapse: 'strong',
    notes: 'Only the `magistral` line reasons, so the upper rungs are built from it. `magistral-small` left the models.dev registry, so the light rung binds `mistral-small-2603`, the current dated small id (verified 2026-10-01).',
  },
  opencode: {
    id: 'opencode',
    label: 'OpenCode Zen (free tier)',
    // Ids come from `opencode models`, the host's own list, because models.dev does not carry
    // the Zen catalogue. `registry: 'cli'` tells the checker to verify them there, and
    // `frontier: null` leaves the lead unset so it inherits the operator's session model.
    registry: 'cli',
    verifiedAt: '2026-09-17',
    models: {
      light: 'muse-spark-1.3-contributor-free',
      mid: 'muse-spark-1.3-contributor-free',
      strong: 'muse-spark-1.3-contributor-free',
      premium: 'muse-spark-1.3-contributor-free',
      frontier: null,
    },
    premiumCollapse: 'strong',
    notes: 'Zero account cost with a single operative model. Light, mid, strong, and premium all bind to `muse-spark-1.3-contributor-free`, so no operative dispatch routes below its floor and tier-routing is not a variable on this provider. No free model holds a cited frontier result, so the lead stays unset and inherits the session model. Free-tier rate limits appear as 429s under a wide fan-out; shrink the wave before blaming the ladder.',
  },
  'github-copilot': {
    id: 'github-copilot',
    label: 'GitHub Copilot (AI Credits)',
    verifiedAt: '2026-09-23',
    models: { light: 'gpt-6-luna', mid: 'gemini-3.8-flash', strong: 'gpt-6-sol', premium: 'claude-opus-5.5', frontier: 'gpt-6-sol' },
    premiumCollapse: null,
    notes: 'Copilot bills GitHub AI Credits (1 credit = $0.01) from input, cached, cache-write, and output tokens. Each rung binds the lowest-cost verified model that meets it. Sol serves both top rungs because it is the calibrated frontier on the OpenAI ladder and costs less than Opus 5.5 or Grok 4.7 on a standard operative workload. The dispatch-only `premium` binding is Opus 5.5 (`claude-opus-5.5`), the same model as the `opus` specialist below. PROVIDER_PRICES carries the per-million rates the live chooser and the cost report read.',
  },
};

// Explicit alternatives do not replace a provider's cost-disciplined default ladder.
// A run selects one explicitly for a bounded specialist unit, and the contract records
// that choice. This keeps a generated provider config from spending the premium on every
// lead turn while still letting the capability and acceptance gates recognize the model.
export const PROVIDER_SPECIALISTS = {
  openai: [
    {
      name: 'astra',
      model: 'gpt-6.3-astra',
      tier: 'frontier',
      premium: true,
      uses: ['difficult architecture', 'independent refutation', 'mathematics', 'cross-domain synthesis'],
      verifiedAt: '2026-12-11',
      notes: 'Select one bounded peer explicitly when architecture, refutation, mathematics, or synthesis justifies it. Record the rationale, stopping criterion, and lead-owned blocking criterion. Ordinary judgment stays on Sol at the strong tier, and final acceptance stays with the session lead.',
    },
    {
      name: 'astra-6-2',
      model: 'gpt-6.2-astra',
      tier: 'frontier',
      historical: true,
      premium: true,
      replayOnly: true,
      uses: ['historical contracts and dispatch records'],
      verifiedAt: '2026-11-18',
      notes: 'Preserve the rank and strong authorization of historical records. Exclude this model from new automatic choices.',
    },
    {
      name: 'astra-historical',
      model: 'gpt-6-astra',
      tier: 'frontier',
      historical: true,
      premium: true,
      uses: ['difficult architecture', 'independent refutation', 'cross-domain synthesis'],
      verifiedAt: '2026-09-22',
      notes: 'Retained for historical stamps, explicit frontier dispatches, and premium fallback when the host does not offer Astra 6.3. Ordinary automatic selection excludes it.',
    },
  ],
  xai: [
    {
      name: 'build',
      model: 'grok-build-0.1',
      tier: 'light',
      uses: ['mechanical breadth', 'high-volume file and log triage'],
      verifiedAt: '2026-09-22',
      notes: 'Fast coding model at $1/$2 per million tokens, with no effort dial and a 256k window. The live OpenCode chooser may bind a light agent to it when the host lists it. It is not the default light pin, and it never satisfies a mid, strong, or frontier floor.',
    },
  ],
  'github-copilot': [
    {
      name: 'opus',
      model: 'claude-opus-5.5',
      tier: 'strong',
      uses: ['quality-first judgment', 'review'],
      verifiedAt: '2026-09-23',
      notes: 'Opus 5.5 at $4/$20 per million tokens, cache reads $0.20 and cache writes $5. Select it for a unit where review quality outweighs the premium over Sol.',
    },
    {
      name: 'grok',
      model: 'grok-4.7',
      tier: 'strong',
      uses: ['short high-output units'],
      verifiedAt: '2026-09-23',
      notes: 'Grok 4.7 at $2/$6 per million tokens, but cached input costs $0.50, 2.5 times Sol and Opus 5.5, and every rate doubles above 200,000 tokens. It suits short units with a large output, not a long lead.',
    },
    {
      name: 'haiku',
      model: 'claude-haiku-4.5',
      tier: 'light',
      uses: ['mechanical breadth'],
      verifiedAt: '2026-09-23',
      notes: 'Haiku 4.5 at $1/$5 per million tokens. A light alternative to Luna when the unit needs a Claude model.',
    },
    {
      name: 'mai-code',
      model: 'mai-code-1.1-flash',
      tier: 'light',
      uses: ['mechanical breadth', 'high-volume file and log triage'],
      verifiedAt: '2026-09-23',
      notes: 'MAI Code 1.1 Flash at $0.20/$1.20 per million tokens. It never satisfies a mid, strong, or frontier floor.',
    },
  ],
};

// Per-million-token USD prices for a provider whose bill is token-priced, so the live
// OpenCode chooser can rank models by cost and the cost report can price a flat-rate row
// offline. `cacheWrite` is present only where the provider lists it; without it a cache
// write bills at `input`. `longContext` rates apply to a request above `above` tokens.
// Prices are pinned with their source, not fetched, for the same reason model ids are.
const COPILOT_PRICING = 'https://docs.github.com/en/copilot/reference/copilot-billing/models-and-pricing';
const copilot = (rates) => ({ ...rates, verifiedAt: '2026-09-23', source: COPILOT_PRICING });
export const PROVIDER_PRICES = {
  'github-copilot': {
    'grok-4.7': copilot({ input: 2, cached: 0.5, output: 6, longContext: { above: 200_000, input: 4, cached: 1, output: 12 } }),
    'gpt-6-sol': copilot({ input: 2, cached: 0.2, cacheWrite: 2.5, output: 10, longContext: { above: 272_000, input: 4, cached: 0.4, cacheWrite: 5, output: 15 } }),
    'gpt-6-luna': copilot({ input: 0.1, cached: 0.01, cacheWrite: 0.125, output: 0.5, longContext: { above: 272_000, input: 0.2, cached: 0.02, cacheWrite: 0.25, output: 0.75 } }),
    // Promotional price through 2026-12-31.
    'gemini-3.8-flash': copilot({ input: 0.75, cached: 0.075, output: 3.75 }),
    'mai-code-1.1-flash': copilot({ input: 0.2, cached: 0.02, output: 1.2 }),
    'claude-haiku-4.5': copilot({ input: 1, cached: 0.1, cacheWrite: 1.25, output: 5 }),
    'claude-opus-5.5': copilot({ input: 4, cached: 0.2, cacheWrite: 5, output: 20 }),
  },
};

// Hosts keep binding the previous pin, or a reseller spelling of a current one, after the
// default moved. Ready-made configs ignore this map. `modelClassOf` still sees it, so a
// historical stamp keeps the rung it had. A spelling alias takes the tier of the model it
// names and never creates a rung.
export const ACCEPTED_MODELS = {
  'claude-opus-5': ['strong'],
  'gpt-5.1': ['mid'],
  'gpt-5.6-luna': ['light'],
  // Historical operative receipts retain their declared strong tier after the Codex pin moves.
  'gpt-5.6-terra': ['strong'],
  'gpt-5.6-sol': ['frontier'],
  // Previous OpenAI frontier pin, replaced by `gpt-6.1-sol` 2026-10-01. Copilot still binds it
  // to strong and frontier, so this entry also keeps its class a single rung, not `ambiguous`.
  'gpt-6-sol': ['frontier'],
  // Historical receipts depend on all three rungs and their shared classification.
  'gpt-6.1-sol': ['mid', 'strong', 'frontier'],
  'grok-4.6': ['light', 'mid', 'strong', 'frontier'],
  // Previous `light` pin, kept for a historical stamp and for the cloud hosts that still serve Haiku 4.5.
  'claude-haiku-4-5-20251001': ['light'],
  'claude-haiku-4-5': ['light'],
  'claude-haiku-4.5': ['light'],
  // Previous `strong` pin, replaced by `claude-opus-5-6` 2026-12-21. The dotted reseller form is
  // still the current Copilot spelling.
  'claude-opus-5.5': ['strong'],
  'claude-opus-5-5': ['strong'],
  // Previous `frontier` pin, replaced by `claude-fable-5-2` 2026-11-09. Both spellings stay for
  // historical stamps; the dotted one is the reseller form.
  'claude-fable-5.1': ['frontier'],
  'claude-fable-5-1': ['frontier'],
  // Previous `mid` pins, kept for historical stamps now that `mid` moved to Sonnet 5.6.
  'claude-sonnet-5-5': ['mid'],
  'claude-sonnet-5': ['mid'],
};

export function modelSupportsTier(modelId, tier) {
  if (typeof modelId !== 'string' || !TIER_ORDER.includes(tier)) return false;
  return Object.values(PROVIDER_TIERS).some((provider) => provider.models[tier] === modelId)
    // Premium has a strong floor. A distinct premium model such as Astra may serve a
    // strong unit only when a separate frontier placement already recognizes that id.
    || (tier === 'strong' && (Object.values(PROVIDER_TIERS).some((provider) => provider.models.premium === modelId)
      || Object.values(PROVIDER_SPECIALISTS).flat().some((entry) => entry.model === modelId && entry.premium))
      && modelSupportsTier(modelId, 'frontier'))
    || Object.values(PROVIDER_SPECIALISTS).flat().some((entry) => entry.model === modelId && entry.tier === tier)
    || (ACCEPTED_MODELS[modelId]?.includes(tier) ?? false);
}

// A provider whose `frontier` is null renders no top-level `model`, so the lead inherits the
// session model. Every other rung must still name a model.
export const leadInherits = (provider) => provider.models.frontier === null;

// The provider the tracked example config binds to: the free ladder, so a fresh install costs
// nothing and keeps the tier routing. Not the reference ladder, which is always `anthropic`,
// because agent frontmatter aliases resolve against it. Every other provider's config ships
// beside it under `configs/`.
export const DEFAULT_PROVIDER = 'opencode';

// Calibration runs record their orchestration as free-form kebab model-class slugs
// (`opus-5`, `gpt-5-6-sol-xhigh`). Attributing those to a provider is what lets the
// calibration graph ask the question that matters for improving every model at once: did
// this lesson recur under more than one provider?
//
// Prefix patterns rather than a slug allowlist, because the slug set grows every run and a
// stale allowlist would silently report "unattributed" for a provider already in the store.
// A slug matching nothing stays unattributed — never guessed, because a wrong attribution
// would merge two providers' evidence and invent corroboration that does not exist.
const PROVIDER_SLUG_PATTERNS = [
  ['anthropic', /^(claude|opus|sonnet|haiku|fable)\b/],
  ['xai', /^grok\b/],
  ['opencode', /^(ling|mimo|nemotron|muse)\b/],
  ['github-copilot', /^(github-copilot|copilot|mai)\b/],
  ['openai', /^(gpt|codex|o[0-9])\b/],
  ['google', /^gemini\b/],
  ['zai', /^glm\b/],
  ['moonshotai', /^kimi\b/],
  ['deepseek', /^deepseek\b/],
  ['mistral', /^(mistral|magistral)\b/],
  ['meta', /^llama\b/],
  ['alibaba', /^qwen\b/],
];

// The provider a calibration `config.lead` / `config.operatives` slug belongs to, or null
// when nothing matches. Note that a provider may be attributable here without appearing in
// PROVIDER_TIERS: identity is knowable from the slug, but a tier ladder is only recorded
// for providers whose model lineup has been verified.
export function providerOfConfigSlug(slug) {
  if (typeof slug !== 'string') return null;
  for (const [provider, pattern] of PROVIDER_SLUG_PATTERNS) {
    if (pattern.test(slug)) return provider;
  }
  return null;
}

// Reverse index of PROVIDER_TIERS: a concrete model id -> the set of canonical rungs it
// serves. Built from the table above so the ladder and the classifier can never describe
// different tiers.
const RUNGS_BY_MODEL_ID = (() => {
  const index = new Map();
  for (const provider of Object.values(PROVIDER_TIERS)) {
    // `premium` is a dispatch binding, not a rung, so it never enters the rung index.
    for (const [tier, id] of Object.entries(provider.models).filter(([tier]) => tier in TIER_RANK)) {
      if (!index.has(id)) index.set(id, new Set());
      index.get(id).add(tier);
    }
  }
  for (const specialists of Object.values(PROVIDER_SPECIALISTS)) {
    for (const specialist of specialists) {
      if (!index.has(specialist.model)) index.set(specialist.model, new Set());
      index.get(specialist.model).add(specialist.tier);
    }
  }
  for (const [id, tiers] of Object.entries(ACCEPTED_MODELS)) {
    if (!index.has(id)) index.set(id, new Set());
    for (const tier of tiers) index.get(id).add(tier);
  }
  return index;
})();

// The classes a dispatch's model half can resolve to, in report order. The four canonical
// rungs, then the two honest non-answers.
export const MODEL_CLASS_ORDER = [...TIER_ORDER, 'ambiguous', 'unclassified'];

// The canonical rung a stamped model id belongs to.
//
// Three answers, and the last two are deliberate refusals rather than guesses:
//   - a rung name, when the id serves exactly one rung in PROVIDER_TIERS;
//   - `ambiguous`, when the id serves several rungs — a single-model ladder (xai) or a
//     lineup that collapses two rungs onto one id (google, zai) carries no tier signal at
//     all, and naming one of its rungs would invent a distinction the provider does not make;
//   - `unclassified`, when the id is in no ladder. A model this repo has not pinned cannot
//     be placed on the ladder by shape, and a wrong placement would read as a routing
//     verdict — the same reason providerOfConfigSlug leaves an unmatched slug unattributed.
// A ladder or accepted entry that binds the id to several rungs carries no class signal of its
// own, so a lineup that collapses rungs (Copilot binds `gpt-6-sol` to strong and frontier) does
// not erase the single rung another ladder gives the id. Specialist rungs are role placements
// on one host, so they classify only an id no ladder or accepted entry places.
const CLASS_BY_MODEL_ID = (() => {
  const placed = new Map();
  const signal = new Map();
  const note = (id, tiers) => {
    if (!placed.has(id)) placed.set(id, new Set());
    for (const tier of tiers) placed.get(id).add(tier);
    if (tiers.length !== 1) return;
    if (!signal.has(id)) signal.set(id, new Set());
    signal.get(id).add(tiers[0]);
  };
  for (const provider of Object.values(PROVIDER_TIERS)) {
    const byId = new Map();
    for (const [tier, id] of Object.entries(provider.models)) {
      if (tier in TIER_RANK) byId.set(id, [...(byId.get(id) ?? []), tier]);
    }
    for (const [id, tiers] of byId) note(id, tiers);
  }
  for (const [id, tiers] of Object.entries(ACCEPTED_MODELS)) note(id, tiers);
  const classes = new Map();
  for (const [id, rungs] of RUNGS_BY_MODEL_ID) {
    const basis = signal.get(id) ?? placed.get(id) ?? rungs;
    classes.set(id, basis.size === 1 ? [...basis][0] : 'ambiguous');
  }
  return classes;
})();

export function modelClassOf(modelId) {
  if (typeof modelId !== 'string') return 'unclassified';
  return CLASS_BY_MODEL_ID.get(modelId.trim()) ?? 'unclassified';
}

// Authorization needs the highest rung a model can serve. Reporting keeps returning
// `ambiguous` for collapsed ladders, because one id still carries no unique class signal.
export function modelRankOf(modelId) {
  if (typeof modelId !== 'string') return undefined;
  const rungs = RUNGS_BY_MODEL_ID.get(modelId.trim());
  if (!rungs?.size) return undefined;
  return Math.max(...[...rungs].map((tier) => TIER_RANK[tier]));
}

// Preflight and recorded decisions must apply the same floor to the actual signer.
export function canSignAcceptance(modelId) {
  const rank = modelRankOf(modelId);
  const floor = TIER_RANK.strong;
  return typeof floor === 'number' && typeof rank === 'number' && Number.isInteger(rank) && rank >= floor;
}

// The rank an agent frontmatter alias resolves to, or undefined when the alias is unknown.
export function rankOfAlias(alias) {
  const tier = CLAUDE_ALIAS_TIER[alias];
  return tier === undefined ? undefined : TIER_RANK[tier];
}
