#!/usr/bin/env node
// One entrypoint over the canonical scripts: `co <domain> <verb> [args...]`.
//
// WHY: skills, evals, and the handbook each spell out `node <root>/scripts/<name>.mjs`, and a
// model that wants a script's flags reads that script's header comment to find them. A single
// verb table replaces both costs: `co --help` lists every entrypoint in one screen, and
// `co scan narration <file>` replaces the long path in every SKILL.md.
//
//   node scripts/co.mjs <domain> <verb> [args...]
//   node scripts/co.mjs <command> [args...]      (a command has no verbs: `co brief <agent>`)
//   node scripts/co.mjs --help | <domain> --help
//   node scripts/co.mjs --version
//
// This is a façade, not a rewrite. It moves no logic: it resolves the verb to a SIBLING script
// in its own directory, rewrites `process.argv` to what that script would have seen when
// invoked directly, and imports it. No child process, so start-up cost is one module load and
// the wrapped script's exit code, stdout, and stderr are its own.
//
// A plugin vendors only the scripts its skills use, so a verb can name a script this copy does
// not carry. That is reported, never guessed at.
//
// Exit: 2 = unknown domain, unknown verb, or a verb whose script is not bundled beside this
// file; 0 for --help and --version; otherwise the wrapped script's own exit code.

import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));

// The verb table. Each verb names a canonical script in scripts/. `sub` marks a
// subcommand-driven script and gives the subcommand to insert when the caller supplied none,
// so `co atlas check --atlas <dir>` reaches `atlas-check.mjs check --atlas <dir>` while
// `co atlas check init --atlas <dir>` passes `init` through untouched. `cmd` marks a verb that
// IS a subcommand and always inserts it, so `co handoff resume <file>` reaches
// `handoff-state.mjs resume <file>`.
const TABLE = {
  context: {
    snapshot: 'context-snapshot.mjs',
    bundle: 'context-bundle.mjs',
    brief: 'worker-brief.mjs',
    map: 'repo-map.mjs',
    graph: 'import-graph.mjs',
    audit: 'context-audit.mjs',
    skim: 'skim.mjs',
    digest: 'digest.mjs',
    query: { script: 'context-query.mjs', sub: 'status' },
  },
  run: {
    preflight: 'preflight.mjs',
    prepare: { script: 'worker-brief.mjs', cmd: 'prepare' },
    register: { script: 'dispatch-ledger.mjs', cmd: 'register' },
    ledger: 'dispatch-ledger.mjs',
    receipt: 'run-proof.mjs',
    contract: 'run-contract.mjs',
    runtime: 'run-runtime.mjs',
    capabilities: 'host-capabilities.mjs',
    cost: 'estimate-run-cost.mjs',
    bench: 'benchmark-command.mjs',
    open: { script: 'handoff-state.mjs', cmd: 'open' },
    retention: { script: 'handoff-state.mjs', cmd: 'retention' },
    'retention-check': { script: 'handoff-state.mjs', cmd: 'retention-check' },
  },
  security: {
    chains: 'attack-chain-graph.mjs',
  },
  scan: {
    'ai-tells': 'scan-ai-tells.mjs',
    narration: 'scan-narration.mjs',
    redaction: 'scan-redaction.mjs',
    injection: 'scan-injection-tells.mjs',
    autofix: 'check-autofix-scope.mjs',
    overbuild: 'scan-overbuild.mjs',
    deferrals: 'harvest-deferrals.mjs',
  },
  check: {
    vault: 'check-vault-standard.mjs',
    fleet: 'check-fleet.mjs',
    deps: 'check-no-deps.mjs',
    pins: 'check-action-pins.mjs',
    models: 'check-model-registry.mjs',
    bump: 'check-plugin-bump.mjs',
    proofs: 'check-proof-integrity.mjs',
    links: 'check-doc-links.mjs',
    citations: 'check-doc-citations.mjs',
    handoff: 'check-handoff.mjs',
  },
  agents: {
    pending: { script: 'agent-ledger.mjs', cmd: 'pending' },
    settle: { script: 'agent-ledger.mjs', cmd: 'settle' },
  },
  docs: {
    manifest: 'docs-manifest.mjs',
    extract: 'docs-extract.mjs',
    lib: 'lib-docs.mjs',
    records: 'records.mjs',
    gate: 'docs-gate.mjs',
    relocate: 'docs-relocate.mjs',
    distill: 'distill-check.mjs',
  },
  atlas: {
    check: { script: 'atlas-check.mjs', sub: 'check' },
  },
  register: {
    revalidate: 'revalidate-register.mjs',
  },
  handoff: {
    draft: { script: 'handoff-state.mjs', cmd: 'draft' },
    resume: { script: 'handoff-state.mjs', cmd: 'resume' },
    live: { script: 'handoff-state.mjs', cmd: 'live' },
  },
  program: {
    archive: { script: 'handoff-state.mjs', cmd: 'program-archive' },
    split: { script: 'handoff-state.mjs', cmd: 'program-split' },
    merge: { script: 'handoff-state.mjs', cmd: 'program-merge' },
    close: { script: 'program-lifecycle.mjs', cmd: 'close' },
  },
  decide: {
    promote: { script: 'program-lifecycle.mjs', cmd: 'promote' },
  },
  board: {
    list: { script: 'handoff-state.mjs', cmd: 'board' },
    claim: { script: 'handoff-state.mjs', cmd: 'board-claim' },
    release: { script: 'handoff-state.mjs', cmd: 'board-release' },
    task: { script: 'handoff-state.mjs', cmd: 'board-task' },
  },
  calibrate: {
    graph: 'calibration-graph.mjs',
    metrics: 'calibration-metrics.mjs',
    judgment: 'judgment-evals.mjs',
  },
  review: {
    gate: 'local-review-gate.mjs',
  },
  research: {
    manifest: 'research-manifest.mjs',
  },
  build: {
    codex: 'build-codex-marketplace.mjs',
    opencode: 'build-opencode-dist.mjs',
    lint: 'lint-plugins.mjs',
    vendored: 'sync-vendored.mjs',
    bump: 'bump-plugin-version.mjs',
    hooks: 'install-git-hooks.mjs',
  },
  // A command: one script and no verbs, so `co brief <plugin>:<agent>` passes every argument
  // after `brief` to brief-template.mjs. `co context brief` is a different verb.
  brief: 'brief-template.mjs',
  // A command: `co burndown [--program <slug>] [--run <dir>] [--json]` prints a program's active
  // count against the cap of 12, its backlog, and GROWING or OVER CAP flags. Read-only.
  burndown: 'burndown.mjs',
  // A command: `co churn [<rev | A..B>] [--since <date>] [--until <date>] [--runs <dir>] [--json]`
  // reports re-fixes, reverts, fix-of-fix commits per merged PR, repeated Next lines, and reopened
  // items over a git window and the run folders. Report-only.
  churn: 'churn.mjs',
  // A command: `co workspace <path [tmp|worktrees]|ensure|check [--strict]> [--host <h>] [--cwd <dir>]`
  // prints or creates the host's scratch and worktree folders for this repository, and lists
  // worktrees as in-layout, host-managed, or stray. Never blocks anything.
  workspace: 'workspace-layout.mjs',
  // A command: `co clean [--apply] [--scope state|tmp|runs|worktrees|branches]... [--store <name>]...
  // [--older-than <days>] [--json]` reports reclaimable state, scratch, run folders, and merged
  // worktrees and branches. A dry run unless `--apply --scope <name>` is given. `CODE_OPS_CLEAN=off`
  // silences its SessionStart advisory.
  clean: 'clean.mjs',
  // A command: `co ps [--json] [--all] [--sample <s>] [--reap [--older-than <min>] [--pid <n>]...]`
  // lists code-ops related processes with the evidence for each, and the stale lock files. Read-only
  // unless `--reap`, which ends stray candidates only (dead parent, no live host, older than 30 minutes).
  // `CODE_OPS_PROCS=off` silences its SessionStart advisory.
  ps: 'procs.mjs',
  // A command: `co route --kind <k> --ambiguity <l|m|h> --reversible <yes|no> [--scope <path>]...
  // [--attempt <n>] [--agent <plugin:agent>] [--json]` prints the paste-ready Tier, Effort, and
  // Route basis lines for one unit and its binding on each host. Read-only.
  route: 'route-unit.mjs',
  // A command: `co snapshot [--session <id>] [--transcript <file>] [--run <dir>] [--json]` writes
  // COMPACT_SNAPSHOT.md, the operator words, running work, active items, and peers that host
  // compaction loses. It needs `--session` or `--run`.
  snapshot: 'compact-snapshot.mjs',
  // A command: `co recall <status|outline|search|zoom|build> --session <id> [--transcript <file>]
  // [--id <@off+len>|--line <n>] [--terms <text>] [--kind text|tool|error] [--depth <n>] [--page <n>]
  // [--budget <bytes>] [--json]` recovers exact earlier detail from the session's host transcript
  // through a byte-anchored index, checked by sha256 and masked. `CODE_OPS_RECALL=off` disables it.
  recall: 'transcript-recall.mjs',
  // A command: `co build-graph <check|plan> <graph.json>` validates a program's BUILD_GRAPH.json
  // (exit 1 lists every problem) and `plan` prints its dependency waves. Read-only.
  'build-graph': 'build-graph.mjs',
  // Commands over co-run.mjs, which takes the command name as its first argument (COMMAND_CMD).
  // `co gh <args>` runs gh and prints exit code plus capped tails; `co fetch [remote]` fetches and
  // prints branch, ahead/behind, dirty count; `co until --every <s> --timeout <s> -- <cmd>` polls;
  // `co each <cmd> -- <items>` prints one status line per item; `co show <ref> [paths]` is a
  // compact git show. Each exits with the child's own nonzero code.
  gh: 'co-run.mjs',
  fetch: 'co-run.mjs',
  until: 'co-run.mjs',
  each: 'co-run.mjs',
  show: 'co-run.mjs',
};

// A command that shares its script with others names itself as the script's first argument.
const COMMAND_CMD = new Set(['gh', 'fetch', 'until', 'each', 'show']);

// A domain named here runs this verb when the caller gives none, so `co board` lists the board.
const DEFAULT_VERB = { board: 'list' };

const entryOf = (v) => (typeof v === 'string' ? { script: v, sub: null, cmd: null } : v);
const domains = () => Object.keys(TABLE);
const isCommand = (domain) => typeof TABLE[domain] === 'string';
const verbs = (domain) => (isCommand(domain) ? [] : Object.keys(TABLE[domain]));
const bundledNote = (script) => (existsSync(join(HERE, script)) ? '' : '   (not bundled here)');

function helpLines(only = null) {
  const lines = [
    'usage: co <domain> <verb> [args...] | co <command> [args...]',
    '       co --help | co <domain> --help | co --version',
    '',
  ];
  for (const domain of domains()) {
    if (only && domain !== only) continue;
    if (isCommand(domain)) {
      lines.push(`  ${domain.padEnd(14)} ${TABLE[domain]} (command)${bundledNote(TABLE[domain])}`);
      continue;
    }
    lines.push(`  ${domain}`);
    for (const verb of verbs(domain)) {
      const { script, sub, cmd } = entryOf(TABLE[domain][verb]);
      lines.push(`    ${verb.padEnd(12)} ${script}${sub ? ` (${sub} is the default subcommand)` : ''}${cmd ? ` ${cmd}` : ''}${bundledNote(script)}`);
    }
  }
  lines.push('');
  lines.push('Arguments after the verb reach the resolved script unchanged.');
  return lines;
}

function fail(lines) {
  for (const line of lines) console.error(line);
  process.exit(2);
}

// The version of the package this copy of co.mjs ships in: the nearest .claude-plugin/plugin.json
// walking up from this file. The repository checkout has no plugin manifest above scripts/, so it
// reports `repo`.
function version() {
  let dir = HERE;
  for (;;) {
    const manifest = join(dir, '.claude-plugin', 'plugin.json');
    if (existsSync(manifest)) {
      try {
        const parsed = JSON.parse(readFileSync(manifest, 'utf8'));
        if (parsed && parsed.version) return `${parsed.name || 'plugin'} ${parsed.version}`;
      } catch { /* an unreadable manifest is not a version claim */ }
    }
    const up = dirname(dir);
    if (up === dir) return 'repo';
    dir = up;
  }
}

const argv = process.argv.slice(2);

if (argv.length === 0) fail(helpLines());
if (argv[0] === '--help' || argv[0] === '-h') {
  console.log(helpLines().join('\n'));
  process.exit(0);
}
if (argv[0] === '--version' || argv[0] === '-v') {
  console.log(version());
  process.exit(0);
}

const domain = argv[0];
if (!Object.hasOwn(TABLE, domain)) {
  fail([`co: unknown domain: ${domain}`, `domains: ${domains().join(', ')}`]);
}
// A command takes no verb; its script answers its own --help.
const command = isCommand(domain);
if (!command && (argv[1] === '--help' || argv[1] === '-h')) {
  console.log(helpLines(domain).join('\n'));
  process.exit(0);
}
const verb = command ? null : argv[1] ?? DEFAULT_VERB[domain];
if (!command && (verb === undefined || !Object.hasOwn(TABLE[domain], verb))) {
  fail([
    verb === undefined ? `co: ${domain} needs a verb` : `co: unknown verb: ${domain} ${verb}`,
    `${domain} verbs: ${verbs(domain).join(', ')}`,
  ]);
}

const { script, sub, cmd } = entryOf(command ? TABLE[domain] : TABLE[domain][verb]);
const target = resolve(HERE, script);
if (!existsSync(target)) {
  fail([`co: ${command ? domain : `${domain} ${verb}`} is not bundled in this plugin (${script})`]);
}

const rest = argv.slice(command ? 1 : 2);
// A subcommand-driven script keeps its own grammar. Insert the default subcommand only when the
// caller opened with a flag or supplied nothing, so an explicit subcommand always wins.
if (sub && (rest.length === 0 || rest[0].startsWith('-'))) rest.unshift(sub);
if (cmd) rest.unshift(cmd);
if (command && COMMAND_CMD.has(domain)) rest.unshift(domain);

// What the script would have seen if the caller had run it directly. Scripts that detect being
// the entry point compare argv[1] against their own module URL, so it must be the resolved path.
process.argv = [process.argv[0], target, ...rest];

// Deliberately unguarded: the wrapped script owns its exit code and its exceptions. The only
// failure this file translates is the missing sibling, checked above.
await import(pathToFileURL(target).href);
