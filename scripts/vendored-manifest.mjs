// Data-only manifest of runtime scripts vendored (byte-identical copies) into plugin
// scripts/ dirs, because skills invoke them via ${CLAUDE_PLUGIN_ROOT}/scripts/.
//
// Single source of truth for two consumers:
//   - scripts/lint-plugins.mjs   — fails CI when a vendored copy drifts from the canonical
//     scripts/<name>, or a plugin that must carry a script is missing it.
//   - scripts/sync-vendored.mjs — copies the canonical scripts/<name> over each listed
//     plugins/<plugin>/scripts/<name> (and is what the pre-commit hook runs).
//
// Add/remove a vendored script or change which plugins bundle it here; both consumers
// pick it up automatically.

export const RUNTIME_SCRIPTS = [
  // The single entrypoint over every other script here, so `${CLAUDE_PLUGIN_ROOT}/scripts/co.mjs`
  // resolves in every plugin. It imports no sibling of its own: a plugin vendors only the scripts
  // its skills use, and co.mjs has to report a verb whose script is absent rather than fail to load.
  { name: 'co.mjs', plugins: ['code-ops-suite', 'privacy-opsec-suite', 'rigor', 'researcher'] },
  // The shell-turn commands (co gh, fetch, until, each, show) behind co.mjs; it ships wherever co.mjs does.
  { name: 'co-run.mjs', plugins: ['code-ops-suite', 'privacy-opsec-suite', 'rigor', 'researcher'] },
  // The shared CLI primitives the canonical scripts migrate onto one domain at a time. It ships
  // beside co.mjs everywhere so the first migration needs no new vendoring.
  { name: 'cli-lib.mjs', plugins: ['code-ops-suite', 'privacy-opsec-suite', 'rigor', 'researcher'] },
  // The shared citation resolver. revalidate-register.mjs imports it as a SIBLING, and so does
  // check-handoff.mjs, so it ships wherever either of them does: all four plugins.
  { name: 'citation-lib.mjs', plugins: ['code-ops-suite', 'privacy-opsec-suite', 'rigor', 'researcher'] },
  { name: 'revalidate-register.mjs', plugins: ['code-ops-suite', 'privacy-opsec-suite', 'rigor', 'researcher'] },
  { name: 'scan-ai-tells.mjs', plugins: ['privacy-opsec-suite', 'code-ops-suite'] },
  // The branch-name rule. hooks/enforce-traceless.mjs imports it as ../scripts/branch-name.mjs.
  { name: 'branch-name.mjs', plugins: ['code-ops-suite'] },
  { name: 'lib-docs.mjs', plugins: ['code-ops-suite', 'privacy-opsec-suite', 'rigor', 'researcher'] },
  { name: 'lib-docs-mcp.mjs', plugins: ['code-ops-suite'] },
  { name: 'research-manifest.mjs', plugins: ['researcher'] },
  { name: 'check-autofix-scope.mjs', plugins: ['code-ops-suite', 'rigor', 'privacy-opsec-suite'] },
  { name: 'run-proof.mjs', plugins: ['code-ops-suite', 'rigor'] },
  { name: 'refutation-tally.mjs', plugins: ['code-ops-suite', 'rigor'] },
  { name: 'check-proof-integrity.mjs', plugins: ['rigor'] },
  { name: 'scan-redaction.mjs', plugins: ['code-ops-suite', 'privacy-opsec-suite'] },
  { name: 'scan-injection-tells.mjs', plugins: ['privacy-opsec-suite', 'researcher'] },
  { name: 'preflight.mjs', plugins: ['code-ops-suite', 'rigor', 'privacy-opsec-suite', 'researcher'] },
  { name: 'repo-map.mjs', plugins: ['code-ops-suite', 'rigor', 'privacy-opsec-suite', 'researcher'] },
  { name: 'import-graph.mjs', plugins: ['code-ops-suite', 'rigor', 'privacy-opsec-suite', 'researcher'] },
  { name: 'calibration-metrics.mjs', plugins: ['code-ops-suite'] },
  { name: 'dispatch-ledger.mjs', plugins: ['code-ops-suite'] },
  { name: 'estimate-run-cost.mjs', plugins: ['code-ops-suite'] },
  { name: 'codex-usage.mjs', plugins: ['code-ops-suite'] },
  { name: 'worker-usage.mjs', plugins: ['code-ops-suite'] },
  { name: 'run-contract.mjs', plugins: ['code-ops-suite'] },
  { name: 'attack-chain-graph.mjs', plugins: ['code-ops-suite'] },
  { name: 'context-snapshot.mjs', plugins: ['code-ops-suite'] },
  { name: 'context-bundle.mjs', plugins: ['code-ops-suite'] },
  { name: 'worker-brief.mjs', plugins: ['code-ops-suite'] },
  { name: 'context-index-lib.mjs', plugins: ['code-ops-suite'] },
  { name: 'host-capabilities.mjs', plugins: ['code-ops-suite'] },
  { name: 'run-runtime.mjs', plugins: ['code-ops-suite'] },
  { name: 'runtime-lib.mjs', plugins: ['code-ops-suite'] },
  { name: 'acceptance-lib.mjs', plugins: ['code-ops-suite'] },
  { name: 'synthesis-lib.mjs', plugins: ['code-ops-suite'] },
  { name: 'check-observation.mjs', plugins: ['code-ops-suite'] },
  { name: 'local-review-gate.mjs', plugins: ['code-ops-suite'] },
  { name: 'judgment-evals.mjs', plugins: ['code-ops-suite'] },
  { name: 'docs-manifest.mjs', plugins: ['code-ops-suite'] },
  { name: 'docs-extract.mjs', plugins: ['code-ops-suite'] },
  { name: 'records.mjs', plugins: ['code-ops-suite'] },
  { name: 'record-lib.mjs', plugins: ['code-ops-suite'] },
  // Imported by the three above for the model-class resolver; it ships as their dependency,
  // not because a skill invokes it directly.
  // `route-unit.mjs` imports it too, and ships in all four plugins, so it ships there as well.
  { name: 'model-tiers.mjs', plugins: ['code-ops-suite', 'privacy-opsec-suite', 'rigor', 'researcher'] },
  // The tier-routing rubric behind `co route`. It imports cli-lib.mjs and model-tiers.mjs as
  // SIBLINGS, and reads a bundled agent's frontmatter for its floor, so it ships wherever
  // co.mjs does.
  { name: 'route-unit.mjs', plugins: ['code-ops-suite', 'privacy-opsec-suite', 'rigor', 'researcher'] },
  // Imported by the same three for grammar (a) — the DISPATCH_LEDGER.md row shape — so the
  // writer and the two readers cannot drift apart. A dependency, not a skill entry point.
  { name: 'ledger-grammar.mjs', plugins: ['code-ops-suite'] },
  { name: 'report-evidence.mjs', plugins: ['code-ops-suite'] },
  { name: 'scan-narration.mjs', plugins: ['code-ops-suite'] },
  { name: 'atlas-check.mjs', plugins: ['code-ops-suite'] },
  { name: 'check-vault-standard.mjs', plugins: ['code-ops-suite'] },
  // check-fleet.mjs spawns check-vault-standard.mjs as a SIBLING, so the two must ship into
  // the same plugin scripts/ dir or the fleet run's vault surface is UNKNOWN everywhere.
  { name: 'check-fleet.mjs', plugins: ['code-ops-suite'] },
  // transcript-lib.mjs is imported by the SessionEnd receipt hook (hooks/session-receipt.mjs)
  // as ../scripts/transcript-lib.mjs, and context-audit.mjs is its CLI reader.
  { name: 'transcript-lib.mjs', plugins: ['code-ops-suite'] },
  { name: 'context-audit.mjs', plugins: ['code-ops-suite'] },
  // Every plugin's operatives read files, and the read-side outline is what keeps a large
  // file from entering a context whole, so skim.mjs ships wherever briefs are executed.
  { name: 'skim.mjs', plugins: ['code-ops-suite', 'rigor', 'privacy-opsec-suite', 'researcher'] },
  // skim.mjs imports symbol-lib.mjs as a sibling, so the library ships wherever skim does;
  // context-query.mjs imports it too and ships with the hook that refreshes its index.
  { name: 'symbol-lib.mjs', plugins: ['code-ops-suite', 'rigor', 'privacy-opsec-suite', 'researcher'] },
  { name: 'context-query.mjs', plugins: ['code-ops-suite'] },
  // The MCP wrapper spawns context-query.mjs as a SIBLING, so the two ship into the same plugin
  // scripts/ dir or the manifest's code-ops-query server starts and answers nothing.
  { name: 'context-query-mcp.mjs', plugins: ['code-ops-suite'] },
  // digest.mjs imports digest-lib.mjs as a SIBLING, so the two ship into the same plugin
  // scripts/ dir or the digest cannot load its detectors.
  { name: 'digest.mjs', plugins: ['code-ops-suite'] },
  { name: 'digest-lib.mjs', plugins: ['code-ops-suite'] },
  // The over-build scanner and the deferral harvest back the code-economy ladder; `co scan
  // overbuild` and `co scan deferrals` reach them from the suite's skills; rigor:deep-review
  // runs the over-build scan at its standard bar.
  { name: 'scan-overbuild.mjs', plugins: ['code-ops-suite', 'rigor'] },
  { name: 'harvest-deferrals.mjs', plugins: ['code-ops-suite'] },
  // The structural floor under the handoff skill's write contract; only code-ops-suite ships
  // the handoff skill, so no other plugin needs this copy.
  { name: 'check-handoff.mjs', plugins: ['code-ops-suite'] },
  { name: 'handoff-state.mjs', plugins: ['code-ops-suite'] },
  // The change feed. hooks/handoff-card.mjs, hooks/index-refresh.mjs, and records.mjs import it
  // lazily, and it imports handoff-state.mjs as a SIBLING, so it ships beside both.
  { name: 'change-feed.mjs', plugins: ['code-ops-suite'] },
  // Collision notes (C2). hooks/dispatch-guard.mjs imports it lazily on edit tools and git
  // pull, merge, rebase, and push; it imports handoff-state.mjs as a SIBLING.
  { name: 'collision-lib.mjs', plugins: ['code-ops-suite'] },
  // The legacy-path deny and the history read notice (W3, W8). hooks/dispatch-guard.mjs and
  // hooks/handoff-card.mjs import it lazily; it imports only node builtins.
  { name: 'legacy-paths-lib.mjs', plugins: ['code-ops-suite'] },
  // The per-host scratch and worktree folders and their advisory note. hooks/dispatch-guard.mjs and
  // hooks/routing-card.mjs import it lazily; it imports only node builtins; `co workspace` runs it.
  { name: 'workspace-layout.mjs', plugins: ['code-ops-suite'] },
  // `co clean` and the once-a-day cleanup advisory. hooks/routing-card.mjs imports it lazily at
  // startup and clear; it imports workspace-layout.mjs as a SIBLING (vendored above).
  { name: 'clean.mjs', plugins: ['code-ops-suite'] },
  // `co ps` and the once-a-day stray-process advisory. hooks/routing-card.mjs imports it lazily at
  // startup and clear; it imports clean.mjs and workspace-layout.mjs as SIBLINGS (vendored above).
  { name: 'procs.mjs', plugins: ['code-ops-suite'] },
  // `co decide promote` and `co program close`. Both import promotion-lib.mjs as a SIBLING and spawn
  // records.mjs (already vendored above), so the pair ships wherever handoff-state.mjs does.
  { name: 'program-lifecycle.mjs', plugins: ['code-ops-suite'] },
  { name: 'promotion-lib.mjs', plugins: ['code-ops-suite'] },
  // `co brief`, which the dispatch guard's field denial names; only code-ops-suite ships the
  // guard, as with the handoff scripts above.
  { name: 'brief-template.mjs', plugins: ['code-ops-suite'] },
  // `co docs gate`. It spawns docs-manifest.mjs, records.mjs, check-vault-standard.mjs, and
  // check-handoff.mjs as SIBLINGS (all vendored above) and imports promotion-lib.mjs and cli-lib.mjs.
  { name: 'docs-gate.mjs', plugins: ['code-ops-suite'] },
  // `co docs relocate`; docs-gate.mjs step 6 imports it as a SIBLING.
  { name: 'docs-relocate.mjs', plugins: ['code-ops-suite'] },
  // `co docs distill`; imports cli-lib, record-lib, and context-index-lib as SIBLINGS.
  { name: 'distill-check.mjs', plugins: ['code-ops-suite'] },
  // The agent ledger. hooks/agent-ledger.mjs imports it as ../scripts/agent-ledger.mjs, and
  // `co agents pending` runs it.
  { name: 'agent-ledger.mjs', plugins: ['code-ops-suite'] },
  // `co burndown`, the read-only active-items counter beside the handoff scripts.
  { name: 'burndown.mjs', plugins: ['code-ops-suite'] },
  // `co churn`, the read-only circling measures from git history and run folders.
  { name: 'churn.mjs', plugins: ['code-ops-suite'] },
  // `co snapshot` and the PreCompact writer. It imports agent-ledger.mjs, cli-lib.mjs, and
  // transcript-lib.mjs as SIBLINGS and spawns scan-redaction.mjs, all vendored above.
  { name: 'compact-snapshot.mjs', plugins: ['code-ops-suite'] },
  // `co recall`, the transcript_recall MCP tool, and the PreCompact and SessionEnd prebuilds.
  // It imports cli-lib.mjs, compact-snapshot.mjs, context-index-lib.mjs, and transcript-lib.mjs
  // as SIBLINGS, all vendored above.
  { name: 'transcript-recall.mjs', plugins: ['code-ops-suite'] },
  // The derived-file merge driver. conform installs it in an adopter repository, and the git
  // hooks run its `regenerate` and `amend` steps. It spawns the generators as SIBLINGS and skips
  // any group whose generator is absent, so it needs no other script here.
  { name: 'derived-merge.mjs', plugins: ['code-ops-suite'] },
];

// Execution specifications vendored from the documentation hub into plugins/<plugin>/reference/.
// A skill fills or checks these pages at runtime, and an installed plugin cannot reach the hub,
// so each ships byte-identical inside every plugin whose skills execute against it. The hub page
// under REFERENCE_SOURCE_DIR stays the source of truth; lint check 24 fails on drift.
export const REFERENCE_SOURCE_DIR = 'code-ops-docs/40 Engineering/Techniques';
export const VENDORED_REFERENCES = [
  { name: 'artifact-grammars.md', plugins: ['code-ops-suite', 'rigor', 'privacy-opsec-suite'] },
  { name: 'atlas.md', plugins: ['code-ops-suite'] },
  { name: 'calibration-protocol.md', plugins: ['code-ops-suite'] },
  { name: 'fleet-standard.md', plugins: ['code-ops-suite'] },
  { name: 'subagent-trade-offs.md', plugins: ['code-ops-suite'] },
  { name: 'vault-standard.md', plugins: ['code-ops-suite'] },
];
