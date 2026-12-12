#!/usr/bin/env node
// Phase-0 environment preflight for orchestrated runs.
// WHY: env/permission failures should stop a run BEFORE the fan-out, not strand it
// mid-wave. Hard-fails only on requirements no run can proceed without; everything
// OS-specific is an advisory. Never invoked mid-run (must not become a hang source).
//
// It also prints the bundled agents' tier floors. WHY: some hosts do not parse an agent's
// `model:` frontmatter, so the lint-enforced floors have no mechanical carrier there and the
// agents silently inherit the session model. A script cannot introspect which model a host
// session runs, so the carrier is split: this step surfaces what the floors ARE on every
// host, and the orchestrator doctrine makes the lead route dispatches at or above them.
// The step never fails the preflight — a missing agents dir is normal off-plugin.
//   node scripts/preflight.mjs [--need gh] [--artifact-dir <dir>] [--lead-model <id>]
// Exit 0 = go (advisories allowed), 1 = hard requirement missing or bad invocation (unknown
// flag, or a missing/blank value for --need / --artifact-dir). `--help` prints usage and exits 0.

import { execFileSync } from 'node:child_process';
import { writeFileSync, rmSync, mkdirSync, readFileSync, readdirSync, existsSync, statSync } from 'node:fs';
import { join, dirname, basename, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { exitOnHelp } from './cli-lib.mjs';
import { canSignAcceptance } from './model-tiers.mjs';

const argv = process.argv.slice(2);
exitOnHelp(argv, 'usage: preflight.mjs [--need <tool>]... [--artifact-dir <dir>] [--lead-model <id>]');
const needs = [];
let artifactDir = null;
let leadModel;
for (let i = 0; i < argv.length; i++) {
  if (argv[i] === '--need') {
    const v = argv[++i];
    if (v === undefined || v.trim() === '' || v.startsWith('--')) { console.error('x --need needs a value'); process.exit(1); }
    needs.push(v);
  } else if (argv[i] === '--lead-model') {
    const id = argv[++i];
    if (leadModel || !id?.trim() || id.startsWith('--')) { console.error('x --lead-model needs one model id'); process.exit(1); }
    leadModel = id.trim();
  } else if (argv[i] === '--artifact-dir') {
    artifactDir = argv[++i];
    if (artifactDir === undefined || artifactDir.trim() === '' || artifactDir.startsWith('--')) { console.error('x --artifact-dir needs a value'); process.exit(1); }
  } else {
    // An unrecognized flag (or stray positional — this script takes none) must not be silently
    // ignored: a typo'd gate flag would otherwise pass preflight while meaning something else.
    console.error(`x unknown argument: ${argv[i]}`);
    process.exit(1);
  }
}

const errors = [];
if (leadModel) {
  if (!canSignAcceptance(leadModel)) {
    console.error('x model cannot sign lead acceptance. Select a registered strong or frontier signer before preparing work.');
    process.exit(1);
  }
  console.log(`  eligible lead signer: ${leadModel}`);
}
const advise = (m) => console.log(`  advisory: ${m}`);
// Every child process carries a timeout so a prompting or shimmed binary degrades
// like a nonzero exit instead of hanging the gate (the no-hang invariant, enforced).
const has = (cmd, args = ['--version']) => {
  try { execFileSync(cmd, args, { stdio: 'ignore', timeout: 5000 }); return true; }
  catch {
    // Node refuses .cmd/.bat shims without a shell (CVE-2024-27980 hardening), so npm-style
    // tools throw EINVAL here; a where.exe PATH probe resolves them with no shell involved.
    if (process.platform !== 'win32') return false;
    try { execFileSync('where', [cmd], { stdio: 'ignore', timeout: 5000 }); return true; }
    catch { return false; }
  }
};

if (!has('git')) errors.push('git not resolvable on PATH');
else {
  try {
    // Require literal `true`: a bare repo exits 0 printing `false` and must not pass.
    const out = execFileSync('git', ['rev-parse', '--is-inside-work-tree'], { stdio: ['ignore', 'pipe', 'ignore'], timeout: 5000 }).toString().trim();
    if (out !== 'true') errors.push('not inside a git work tree');
  } catch { errors.push('not inside a git work tree'); }
}
if (!has('node')) errors.push('node not resolvable on PATH');

for (const n of needs) if (!has(n)) errors.push(`required tool not resolvable: ${n}`);

if (artifactDir) {
  const probe = join(artifactDir, '.preflight-probe');
  let wrote = false;
  try {
    mkdirSync(artifactDir, { recursive: true });
    writeFileSync(probe, 'ok');
    wrote = true;
  } catch (e) {
    errors.push(`artifact dir not writable: ${artifactDir} (${e.code ?? e.message})`);
  }
  if (wrote) {
    try { rmSync(probe); }
    catch (e) { advise(`probe cleanup failed — stray ${probe} left behind (${e.code ?? e.message})`); }
  }
}

if (process.platform === 'win32') {
  advise('Windows: prefer POSIX sh (Bash tool) over PowerShell for quoting-sensitive commands');
  advise('Windows: 260-char path limit can break deep worktrees; keep artifact paths short');
  try {
    const crlf = execFileSync('git', ['config', '--get', 'core.autocrlf'], { timeout: 5000 }).toString().trim();
    if (crlf === 'true') advise('core.autocrlf=true: diffs may show phantom CRLF churn');
  } catch { /* unset is fine */ }
}

// ---- optional index providers --------------------------------------------------------
// Reported as data, never as a requirement: context-query.mjs spawns one only when
// `--provider` names it, and an absent provider costs the index fidelity, not a run. So an
// absence is printed here and never joins `errors`.
console.log('optional index providers (data, not requirements):');
for (const provider of ['ctags', 'codegraph']) console.log(`  ${provider.padEnd(9)} ${has(provider) ? 'present' : 'absent'}`);
console.log('  context-query.mjs refresh --provider <name> uses one; without it the line rules stand alone.');

// ---- tier-floor manifest ------------------------------------------------------------
// Agent floors come from native agent frontmatter or a rendered model-floors.json carrier,
// so the files beside this script are the source of truth wherever it runs — vendored into a plugin
// (<plugin>/scripts/preflight.mjs, agents at ../agents) or canonical in this repo
// (scripts/preflight.mjs, agents under ../plugins/*/agents).
const SELF_DIR = dirname(fileURLToPath(import.meta.url));

const isDir = (p) => { try { return statSync(p).isDirectory(); } catch { return false; } };

function agentDirs() {
  const vendored = resolve(SELF_DIR, '..', 'agents');
  if (isDir(vendored)) return [[basename(resolve(SELF_DIR, '..')), vendored]];
  const pluginsRoot = resolve(SELF_DIR, '..', 'plugins');
  if (!isDir(pluginsRoot)) return [];
  const out = [];
  for (const name of readdirSync(pluginsRoot).sort()) {
    const dir = join(pluginsRoot, name, 'agents');
    if (isDir(dir)) out.push([name, dir]);
  }
  return out;
}

function tierFloors() {
  const rows = [];
  for (const [plugin, dir] of agentDirs()) {
    const manifest = join(dir, 'model-floors.json');
    if (existsSync(manifest)) {
      try {
        const value = JSON.parse(readFileSync(manifest, 'utf8'));
        if (value.version === 1 && Array.isArray(value.roles)) {
          for (const role of value.roles) if (typeof role.name === 'string' && typeof role.minimumTier === 'string') {
            rows.push({ agent: `${plugin}/${role.name}`, floor: role.minimumTier });
          }
          continue;
        }
      } catch { /* fall through to frontmatter */ }
    }
    for (const file of readdirSync(dir).sort()) {
      if (!file.endsWith('.md')) continue;
      let text;
      try { text = readFileSync(join(dir, file), 'utf8').replace(/^﻿/, ''); } catch { continue; }
      const fm = text.match(/^---\r?\n([\s\S]*?)\r?\n---/);
      if (!fm) continue;
      const name = fm[1].match(/^name:[ \t]*(\S+)/m);
      const model = fm[1].match(/^model:[ \t]*(\S+)/m);
      rows.push({
        agent: `${plugin}/${name ? name[1] : file.slice(0, -3)}`,
        floor: model ? model[1] : '(undeclared)',
      });
    }
  }
  return rows.sort((a, b) => (a.agent < b.agent ? -1 : a.agent > b.agent ? 1 : 0));
}

const floors = tierFloors();
console.log('tier floors (agent contract — route every dispatch at or above its floor):');
if (floors.length === 0) {
  console.log('  (no bundled agent definitions beside this script — floors unknown here)');
} else {
  const width = Math.max(...floors.map((r) => r.agent.length));
  for (const r of floors) console.log(`  ${r.agent.padEnd(width)}  ${r.floor}`);
  console.log('  On a host that ignores agent model metadata, the lead routes these by hand;');
  console.log("  a below-floor dispatch FAILs run-cost-audit's tier-routing check.");
}

if (errors.length) {
  for (const e of errors) console.error(`  x ${e}`);
  console.error('preflight FAIL — fix before fanning out');
  process.exit(1);
}
console.log('preflight OK');
