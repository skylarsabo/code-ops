#!/usr/bin/env node
// Per-PR integration runner: the mechanical steps CLAUDE.md requires of every change, so a
// helper (human or agent) only has to make the judgment calls this script cannot make for it.
//
//   node scripts/integrate-branch.mjs [--base <ref>] [--bump <plugin>:<major|minor|patch>]...
//                                      [--changelog <plugin>=<file>]... [--full] [--dry-run] [--jobs <n>]
//
// --changelog <plugin>=<file> (repeatable, one per plugin) writes the file's text as a NEW changelog
// fragment, plugins/<plugin>/changelog.d/<branch-slug>.md, inside step 1, before the host
// distributions regenerate. The bump runs with --fragment, so CHANGELOG.md is never edited and two
// PRs never share a changelog line. The Codex distribution renders the fragment with the changelog,
// so authoring it afterwards would change derived bytes after the regeneration and the gates ran.
// The file is bullets only, no "## <version>" heading. The slug is the current branch name
// (a detached HEAD, main, or master exits 2). An empty file, one that still holds **TODO**, or an
// unreadable one exits 2 before any write. A plugin whose CHANGELOG.md still carries the bump
// script's TODO stub (an earlier bump without --changelog) has that stub replaced instead, so no
// placeholder outlives the run. A re-run rewrites the same fragment.
//
// Default --base is origin/main. Steps, in order:
//   1. Plugin version bump - any plugins/<name>/ path in the changed set whose version still
//      equals <base>'s needs a bump (§ CLAUDE.md "After editing anything under plugins/<name>/").
//      A matching --bump <plugin>:<spec> runs it through bump-plugin-version.mjs; an unmatched
//      one is a failure naming the plugin. Already-bumped plugins are skipped - re-running never
//      double-bumps.
//   2. Regenerate the host distributions: build-codex-marketplace.mjs and build-opencode-dist.mjs
//      in write mode.
//   3. Documentation manifest: first `docs-relocate.mjs forward --base <ref>` when the manifest is
//      version 3, names a `removed` legacy root, and FORWARDING.json exists (no other repository sees
//      it); then docs-manifest.mjs check, then `docs-gate.mjs --check` when the manifest is
//      version 3. No tracked file stores a value that depends on the merged tree, so nothing is
//      synced or stamped. The gate never writes its baseline and never seals.
//   4. Atlas citations for this repo's own atlas: atlas-check.mjs check --gate (read-only). A STALE
//      section is a pending judgment item: the helper re-reads the section against its drifted or
//      gone citations and fixes its prose file, and that committed prose edit re-verifies it. Any
//      other gate failure (a malformed manifest, a crashed or timed-out check) fails the step.
//   5. Gates: the structural chain from CLAUDE.md "Before declaring any change done" always runs,
//      plus every applicable step from the required structural-lint job of
//      .github/workflows/validate.yml and the shard jobs its `needs:` lists - applicable meaning its `run:` text names a changed path,
//      or it runs an eval under evals/<dir>/ where either a changed file lives under that dir or
//      a file in that dir references a changed scripts/<name>.mjs basename. --full runs every
//      runnable step regardless of the changed set. A step naming an ALWAYS_SELECT entry (the doc
//      line-citation, vault, and link gates) is selected on every change, and the citation gate
//      receives --base; a gate's `! ` advisory lines print even when it passes. A step guarded by `if:`, one that needs
//      env/secrets, or one whose `run:` is not a plain sequence of `node ...` invocations is
//      skipped and named, because this runner never shells out - every command is spawned via
//      execFile or execFileSync on process.execPath, so quoting is argv-exact and identical on Windows and
//      POSIX (see the atlas step's quoted `"code-ops-docs/98 System/Atlas"` path).
//
//      Gates run as a pool of --jobs concurrent processes (default: up to 4, bounded by the
//      available CPUs). Each is a read-only check or an eval that builds its fixtures in a private
//      temporary or pid-scoped directory, and --jobs 1 restores serial execution.
//
// A pending judgment item (a plugin needing a --bump nobody supplied, a stale atlas section, or a
// plugin CHANGELOG.md still carrying bump-plugin-version.mjs's "- **TODO** - describe the
// change." stub) is reported but never auto-resolved.
//
// Before the verdict line, a `links:` block of markdown links names each touched plugin's
// plugin.json and CHANGELOG.md and each STALE atlas section file, the paths a relayed summary
// cites. The formatter is handoff-state.mjs linksBlock(), shared with `co handoff resume`.
//
// --dry-run performs no write and runs no build, docs-manifest check, or gate step: it prints the
// changed set, the bump plan, and the selected/skipped gate steps, using only git plumbing and the two read-only
// checkers (check-plugin-bump.mjs, atlas-check.mjs check --gate) to keep that preview accurate.
//
// Exit: 0 = every step passed and no judgment item is pending (including under --dry-run, where
// this is a verdict on the preview); 1 = a step failed or a judgment item is pending; 2 = bad
// invocation.

import { execFile, execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { availableParallelism } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { parseOrDie, walkFiles } from './cli-lib.mjs';
import { linksBlock } from './handoff-state.mjs';
import { hubOf } from './promotion-lib.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
// This repository's own atlas (CLAUDE.md "The documentation hub"; the same path
// .github/workflows/validate.yml's "Atlas freshness" step checks).
const ATLAS_DIR = 'code-ops-docs/98 System/Atlas';
const USAGE = 'usage: integrate-branch.mjs [--base <ref>] [--bump <plugin>:<major|minor|patch>]... [--changelog <plugin>=<file>]... [--full] [--dry-run] [--jobs <n>]';

// ---------------------------------------------------------------- git plumbing

function git(args, opts = {}) {
  return execFileSync('git', args, { cwd: ROOT, encoding: 'utf8', timeout: 20000, maxBuffer: 64 * 1024 * 1024, ...opts });
}
function gitTry(args, opts = {}) {
  try { return { ok: true, out: git(args, opts) }; }
  catch (e) { return { ok: false, out: '', err: String(e.stderr || e.message).trim() }; }
}

// git diff --name-only <mergeBase> (one ref, no HEAD) diffs the merge-base against the working
// tree directly - committed changes since the merge-base AND uncommitted/staged edits in one
// call. Untracked non-ignored files never appear in a diff, so they are unioned in separately.
function changedSet(base) {
  const mb = gitTry(['merge-base', base, 'HEAD']);
  if (!mb.ok) return null;
  const mergeBase = mb.out.trim();
  const tracked = git(['diff', '--name-only', '-z', mergeBase]).split('\0').filter(Boolean);
  const untracked = git(['ls-files', '--others', '--exclude-standard', '-z']).split('\0').filter(Boolean);
  return [...new Set([...tracked, ...untracked])].sort();
}

// ---------------------------------------------------------------- step 1: plugin version bump

const PLUGIN_TOUCHED_RE = /^plugins\/([^/]+)\//;
const TODO_STUB = '- **TODO** — describe the change.'; // exact stub bump-plugin-version.mjs writes

function touchedPlugins(paths) {
  const set = new Set();
  for (const p of paths) { const m = PLUGIN_TOUCHED_RE.exec(p); if (m) set.add(m[1]); }
  return [...set].sort();
}

function stripBom(text) { return text.charCodeAt(0) === 0xFEFF ? text.slice(1) : text; }

function readVersionSafe(text) {
  try {
    const parsed = JSON.parse(stripBom(text));
    return typeof parsed?.version === 'string' ? parsed.version : null;
  } catch { return null; }
}

function pluginVersionAtBase(base, name) {
  const r = gitTry(['show', `${base}:plugins/${name}/.claude-plugin/plugin.json`]);
  return r.ok ? readVersionSafe(r.out) : null;
}
function pluginVersionOnDisk(name) {
  const abs = join(ROOT, 'plugins', name, '.claude-plugin', 'plugin.json');
  if (!existsSync(abs)) return null;
  try { return readVersionSafe(readFileSync(abs, 'utf8')); } catch { return null; }
}

// Mirrors check-plugin-bump.mjs's own version-comparison rule exactly (a plugin.json absent at
// <base> - a brand-new plugin - counts as already differing). Pure and git-free so the eval can
// pin idempotence without a fixture repo: once a plugin is bumped, its base/current versions
// differ and this returns false, so a second run of the same plan never re-bumps it.
export function pluginNeedsBump(baseVersion, currentVersion) {
  if (typeof currentVersion !== 'string') return null; // can't read HEAD's plugin.json - not this gate's call
  if (typeof baseVersion !== 'string') return false; // absent at base: brand-new, already differs
  return baseVersion === currentVersion;
}

function callCheckPluginBump(base) {
  const script = join(ROOT, 'scripts', 'check-plugin-bump.mjs');
  try {
    const out = execFileSync(process.execPath, [script, '--base', base], { cwd: ROOT, encoding: 'utf8', timeout: 30000 });
    return { status: 0, stdout: out, stderr: '' };
  } catch (e) {
    return { status: e.status ?? 1, stdout: e.stdout || '', stderr: e.stderr || '' };
  }
}

// A `--changelog <plugin>=<file>` entry replaces the bump script's TODO stub, so the authored text
// is in place before regeneration copies the changelog into the derived host trees. Pure and
// git-free. Returns the reason an entry is unusable, or null. The entry must be non-empty and
// must not itself carry the stub marker.
export function changelogEntryProblem(entry) {
  if (entry.trim() === '') return 'is empty';
  if (entry.includes('**TODO**')) return 'still contains **TODO**';
  return null;
}

// Returns the changelog text with the stub line replaced by `entry`, or null when the text carries
// no stub (already filled in, or no bump ran), so a re-run is a no-op. The entry takes the file's
// own line ending.
export function replaceChangelogStub(text, entry) {
  if (!text.includes(TODO_STUB)) return null;
  const body = entry.replace(/\r?\n/g, text.includes('\r\n') ? '\r\n' : '\n').trim();
  return text.replace(TODO_STUB, () => body);
}

// The fragment file name for a branch: lowercase, every run of characters outside [a-z0-9._-]
// becomes one "-", edge dashes and dots dropped. Returns null for a branch that names no topic
// (empty, detached HEAD, main, master), so two PRs never share one fragment name. Pure.
export function fragmentSlug(branch) {
  const slug = String(branch ?? '').toLowerCase().replace(/[^a-z0-9._-]+/g, '-').replace(/^[-.]+|[-.]+$/g, '');
  return slug === '' || ['head', 'main', 'master'].includes(slug) ? null : slug;
}

function applyChangelogEntry(name, entry, slug, dryRun, log) {
  const abs = join(ROOT, 'plugins', name, 'CHANGELOG.md');
  const text = existsSync(abs) ? readFileSync(abs, 'utf8') : '';
  const next = replaceChangelogStub(text, entry);
  if (next !== null) {
    if (dryRun) { log(`  would replace the ${name} CHANGELOG.md TODO stub - --dry-run, not writing`); return; }
    writeFileSync(abs, next);
    log(`  replaced the ${name} CHANGELOG.md TODO stub with the --changelog entry`);
    return;
  }
  const fragmentRel = `plugins/${name}/changelog.d/${slug}.md`;
  if (dryRun) { log(`  would write ${fragmentRel} - --dry-run, not writing`); return; }
  mkdirSync(join(ROOT, 'plugins', name, 'changelog.d'), { recursive: true });
  writeFileSync(join(ROOT, ...fragmentRel.split('/')), `${entry.replace(/\r\n/g, '\n').trim()}\n`);
  log(`  wrote ${fragmentRel}`);
}

function todoStub(name) {
  const abs = join(ROOT, 'plugins', name, 'CHANGELOG.md');
  if (!existsSync(abs)) return false;
  try { return readFileSync(abs, 'utf8').includes(TODO_STUB); } catch { return false; }
}

// Read-only: computes the bump plan without writing anything. check-plugin-bump.mjs's own
// touched-plugin detection is scoped to committed history (`<base>...HEAD`), which cannot see a
// plugin touched only in the working tree or as an untracked file - the working-tree-inclusive
// changed set this script deliberately uses (see changedSet above). It is still called here, for
// parity with the CI gate and to surface its exact diagnostics (including the changelog-content
// check this script does not re-derive); its output is unioned with a local fallback, using the
// identical version-comparison rule (pluginNeedsBump), for any touched plugin it never mentions.
function planBump(base, changed) {
  const touched = touchedPlugins(changed);
  const plan = { touched, needing: [], clean: [], gateDiagnostics: '' };
  if (touched.length === 0) return plan;

  const gate = callCheckPluginBump(base);
  plan.gateDiagnostics = (gate.stdout + gate.stderr).trim();
  const mentioned = new Set();
  for (const line of plan.gateDiagnostics.split('\n')) {
    const m = /^x (\S[^:]*): /.exec(line);
    if (m) mentioned.add(m[1]);
  }
  const okList = /\(([^)]+)\)\.$/.exec(gate.stdout.trim());
  if (okList) for (const name of okList[1].split(',').map((s) => s.trim())) mentioned.add(name);

  for (const name of touched) {
    const versionUnchanged = new RegExp(`^x ${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}: .*version unchanged`, 'm').test(plan.gateDiagnostics);
    let needs;
    if (mentioned.has(name)) {
      needs = versionUnchanged;
    } else {
      // Not in the gate's committed-history view at all - touched only via the working tree or
      // an untracked file. Fall back to the identical comparison directly.
      needs = pluginNeedsBump(pluginVersionAtBase(base, name), pluginVersionOnDisk(name));
    }
    if (needs) plan.needing.push(name); else plan.clean.push(name);
  }
  return plan;
}

function runBumpStep({ base, changed, bumpMap, changelogMap, slug, dryRun, log }) {
  const plan = planBump(base, changed);
  const result = { failed: [], bumped: [], skippedAlreadyBumped: [], judgmentItems: [] };
  if (plan.touched.length === 0) { log('  no plugins/<name>/ paths in the changed set.'); return result; }
  log(`  touched: ${plan.touched.join(', ')}`);
  if (plan.gateDiagnostics) for (const line of plan.gateDiagnostics.split('\n')) log(`    [check-plugin-bump] ${line}`);

  for (const name of plan.clean) result.skippedAlreadyBumped.push(name);
  if (result.skippedAlreadyBumped.length) log(`  already bumped since ${base}: ${result.skippedAlreadyBumped.join(', ')} (skipping - idempotent)`);

  for (const name of plan.needing) {
    const spec = bumpMap.get(name);
    if (!spec) {
      log(`  x ${name} needs a version bump - pass --bump ${name}:<major|minor|patch>`);
      result.failed.push(name);
      continue;
    }
    if (dryRun) { log(`  would bump ${name} (${spec}) - --dry-run, not writing`); result.bumped.push(name); continue; }
    const script = join(ROOT, 'scripts', 'bump-plugin-version.mjs');
    try {
      const out = execFileSync(process.execPath, [script, name, spec, ...(changelogMap.has(name) ? ['--fragment'] : [])], { cwd: ROOT, encoding: 'utf8', timeout: 20000 });
      for (const line of out.trim().split('\n')) log(`    ${line}`);
      result.bumped.push(name);
    } catch (e) {
      log(`  x bump-plugin-version.mjs failed for ${name}: ${String(e.stderr || e.message).trim().split('\n')[0]}`);
      result.failed.push(name);
    }
  }

  for (const [name, entry] of changelogMap) {
    if (plan.touched.includes(name)) applyChangelogEntry(name, entry, slug, dryRun, log);
    else { log(`  x --changelog names ${name}, which has no plugins/${name}/ path in the changed set`); result.failed.push(name); }
  }

  for (const name of plan.touched) {
    if (todoStub(name)) result.judgmentItems.push(`plugins/${name}/CHANGELOG.md still carries the bump script's TODO stub - fill in the change description`);
  }
  return result;
}

// ---------------------------------------------------------------- steps 2-4: build, docs, atlas

function runNode(args, { label, log }) {
  try {
    const out = execFileSync(process.execPath, args, { cwd: ROOT, encoding: 'utf8', timeout: 300000, maxBuffer: 64 * 1024 * 1024 });
    log(`  ok ${label}`);
    return { ok: true, out };
  } catch (e) {
    const out = (e.stdout || '') + (e.stderr || '');
    log(`  FAIL ${label}`);
    for (const line of out.trim().split('\n').slice(-20)) log(`    ${line}`);
    return { ok: false, out };
  }
}

function runBuildStep(log) {
  const a = runNode([join(ROOT, 'scripts', 'build-codex-marketplace.mjs')], { label: 'build-codex-marketplace.mjs', log });
  const b = runNode([join(ROOT, 'scripts', 'build-opencode-dist.mjs')], { label: 'build-opencode-dist.mjs', log });
  return a.ok && b.ok;
}

function runDocsStep(log, base) {
  const forward = runRelocateForwardStep(log, base);
  const b = runNode([join(ROOT, 'scripts', 'docs-manifest.mjs'), 'check'], { label: 'docs-manifest.mjs check', log });
  const c = runDocsGateStep(log);
  return forward && b.ok && c;
}

// A wave that removed a legacy root leaves a branch cut before it holding old paths. Forward
// repairs them through FORWARDING.json (docs-relocate.mjs forward). The step applies only when the
// manifest is version 3, names a `removed` legacy root, and FORWARDING.json exists, so a
// repository that has run no wave sees no change: no output and no process beyond the manifest read.
export function relocateForwardApplies(root) {
  const hub = hubOf(root);
  if (hub === null) return false;
  try {
    const manifest = JSON.parse(readFileSync(join(root, hub, '98 System', 'DOCS_MANIFEST.json'), 'utf8'));
    return manifest.version === 3 && Array.isArray(manifest.legacyPaths) && manifest.legacyPaths.some((entry) => entry?.disposition === 'removed')
      && existsSync(join(root, hub, '98 System', 'FORWARDING.json'));
  } catch { return false; }
}
function runRelocateForwardStep(log, base) {
  const script = join(ROOT, 'scripts', 'docs-relocate.mjs');
  if (!relocateForwardApplies(ROOT)) return true;
  if (!existsSync(script)) {
    log('  FAIL docs-relocate.mjs forward (docs-relocate.mjs is not bundled here)');
    return false;
  }
  return runNode([script, 'forward', '--base', base], { label: 'docs-relocate.mjs forward', log }).ok;
}

// The docs gate joins the step only where the repository opted in with a v3 manifest. It runs
// with --check, so it never writes the baseline and never seals: a feature branch cannot seal (W2).
export function manifestVersion(root) {
  const hub = hubOf(root);
  try { return JSON.parse(readFileSync(join(root, hub, '98 System', 'DOCS_MANIFEST.json'), 'utf8')).version ?? null; } catch { return null; }
}
function runDocsGateStep(log) {
  const version = manifestVersion(ROOT);
  if (version !== 3) {
    log(`  skip docs-gate.mjs --check (documentation manifest version ${version ?? 'unknown'}, the gate needs 3)`);
    return true;
  }
  return runNode([join(ROOT, 'scripts', 'docs-gate.mjs'), '--check'], { label: 'docs-gate.mjs --check', log }).ok;
}

// The STALE section slugs in an atlas-check report and one judgment item per slug. Pure, so the
// eval pins the wording. No stamp or sync exists: an edit to the prose file re-verifies a section.
export function atlasJudgment(reportText) {
  const stale = [...reportText.matchAll(/!!\s+STALE\s+(\S+)/g)].map((m) => m[1]);
  const judgmentItems = stale.map(
    (slug) => `atlas section '${slug}' is STALE - re-read it against its drifted or gone citations, then fix and commit its prose file ${ATLAS_DIR}/sections/${slug}.md`
  );
  return { stale, judgmentItems };
}

// Read-only in every mode: atlas-check.mjs check writes nothing. --gate exits 1 on a STALE
// section, which stays a judgment item. A failure with no STALE section (a malformed manifest, a
// crashed or timed-out check) is a failed step, so it cannot hide behind an empty judgment list.
function runAtlasStep(log) {
  const script = join(ROOT, 'scripts', 'atlas-check.mjs');
  const r = execTry([script, 'check', '--atlas', ATLAS_DIR, '--root', ROOT, '--gate'], { timeout: 60000 });
  const text = (r.out || '') + (r.err || '');
  for (const line of text.trim().split('\n')) log(`  [atlas] ${line}`);
  const { stale, judgmentItems } = atlasJudgment(text);
  return { ok: r.ok || stale.length > 0, judgmentItems, stale };
}

// The `links:` entries, as [label, repo-relative path], for the files this run names: each touched
// plugin's manifest and changelog, then each STALE atlas section. A path `exists` rejects is left out.
export function integrationLinks({ touched, stale, exists }) {
  return [
    ...touched.flatMap((name) => [
      [`${name} manifest`, `plugins/${name}/.claude-plugin/plugin.json`],
      [`${name} changelog`, `plugins/${name}/CHANGELOG.md`],
    ]),
    ...stale.map((slug) => [`atlas section ${slug}`, `${ATLAS_DIR}/sections/${slug}.md`]),
  ].filter(([, path]) => exists(path));
}

function execTry(args, opts = {}) {
  // The one caller passes its own 60 s; the default keeps a future caller bounded. A timeout throws, so it lands in the catch as ok:false, like a non-zero exit.
  try { return { ok: true, out: execFileSync(process.execPath, args, { cwd: ROOT, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, timeout: 60000, killSignal: 'SIGKILL', ...opts }) }; }
  catch (e) { return { ok: false, out: e.stdout || '', err: e.stderr || '' }; }
}

// ---------------------------------------------------------------- step 5: workflow step selection

// Extracts one job's run-steps from the workflow YAML by line-oriented scanning (fixed 2-space
// indent per nesting level, matching this file's own shape - see the header comment). Not a
// general YAML parser; it only has to survive this repository's one workflow file, which the
// eval pins with a fixture of the same shape.
export function parseWorkflowJobSteps(yamlText, jobName) {
  const lines = yamlText.split('\n').map((l) => l.replace(/\r$/, ''));
  const jobHeaderRe = new RegExp(`^ {2}${jobName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}:\\s*$`);
  const start = lines.findIndex((l) => jobHeaderRe.test(l));
  if (start === -1) return [];
  let end = lines.length;
  for (let i = start + 1; i < lines.length; i++) if (/^ {2}\S/.test(lines[i])) { end = i; break; }
  const block = lines.slice(start, end);

  const stepsIdx = block.findIndex((l) => /^ {4}steps:\s*$/.test(l));
  if (stepsIdx === -1) return [];
  const body = block.slice(stepsIdx + 1);

  const items = [];
  let cur = null;
  for (const line of body) {
    if (/^ {6}-\s/.test(line)) { if (cur) items.push(cur); cur = [line]; }
    else if (cur) cur.push(line);
  }
  if (cur) items.push(cur);

  const steps = [];
  for (const itemLines of items) {
    const nameM = /^ {6}- name: (.+)$/.exec(itemLines[0]);
    if (!nameM) continue; // an action step (uses:) or anything unnamed is not a run: step
    const name = nameM[1].trim();
    const hasIf = itemLines.some((l) => /^ {8}if: /.test(l));
    const hasEnv = itemLines.some((l) => /^ {8}env:\s*$/.test(l));

    let run = null;
    const single = itemLines.find((l) => /^ {8}run: (?!\|\s*$).+$/.test(l));
    if (single) {
      run = /^ {8}run: (.+)$/.exec(single)[1].trim();
    } else {
      const blockAt = itemLines.findIndex((l) => /^ {8}run: \|\s*$/.test(l));
      if (blockAt !== -1) {
        const runLines = [];
        for (let i = blockAt + 1; i < itemLines.length; i++) {
          const l = itemLines[i];
          if (l.trim() === '') { runLines.push(''); continue; }
          if (!/^ {10}/.test(l)) break;
          runLines.push(l.slice(10));
        }
        while (runLines.length && runLines[runLines.length - 1] === '') runLines.pop();
        run = runLines.join('\n');
      }
    }
    steps.push({ name, run, hasIf, hasEnv });
  }
  return steps;
}

// Reads one job's `needs:` list, in either the flow form (`needs: [a, b]`), the scalar form
// (`needs: a`), or the block form (`needs:` followed by `- a` items). Same fixed-indent
// scanning as parseWorkflowJobSteps.
export function parseWorkflowJobNeeds(yamlText, jobName) {
  const lines = yamlText.split('\n').map((l) => l.replace(/\r$/, ''));
  const start = lines.indexOf(`  ${jobName}:`);
  if (start === -1) return [];
  for (let i = start + 1; i < lines.length && !/^ {2}\S/.test(lines[i]); i++) {
    const m = /^ {4}needs:\s*(.*?)\s*$/.exec(lines[i]);
    if (!m) continue;
    if (m[1].startsWith('[')) return m[1].replace(/^\[|\]$/g, '').split(',').map((s) => s.trim()).filter(Boolean);
    if (m[1]) return [m[1]];
    const items = [];
    for (let j = i + 1; j < lines.length && /^ {6}- /.test(lines[j]); j++) items.push(lines[j].replace(/^ {6}- /, '').trim());
    return items;
  }
  return [];
}

// The steps a gate job covers: the steps of every job it needs (its shards), in `needs:` order,
// then its own. A needed job that has no steps is an error, so a renamed shard cannot silently
// drop its steps out of selection.
export function parseWorkflowGateSteps(yamlText, jobName) {
  const steps = [];
  for (const need of parseWorkflowJobNeeds(yamlText, jobName)) {
    const shardSteps = parseWorkflowJobSteps(yamlText, need);
    if (!shardSteps.length) throw new Error(`workflow job ${jobName} needs ${need}, which has no named steps`);
    steps.push(...shardSteps);
  }
  return steps.concat(parseWorkflowJobSteps(yamlText, jobName));
}

// Whether a step's run: text is something this runner can execute: no if:/env: guard, no
// unresolved `${{ }}` expression, and every non-blank/non-comment line is a plain `node ...`
// invocation - this runner never shells out, so a bash construct (a for-loop, `command -v`, a
// glob) is out of scope, named as such rather than silently skipped.
export function classifyStep(step) {
  if (!step.run) return { runnable: false, reason: 'no run: directive (an action step)' };
  if (step.hasIf) return { runnable: false, reason: 'if: guard - needs workflow-event context this tool does not have' };
  if (step.hasEnv) return { runnable: false, reason: 'needs env/secrets this tool does not provide' };
  if (step.run.includes('${{')) return { runnable: false, reason: 'contains an unresolved GitHub Actions expression' };
  const codeLines = step.run.split('\n').map((l) => l.trim()).filter((l) => l !== '' && !l.startsWith('#'));
  if (codeLines.length === 0) return { runnable: false, reason: 'empty run: body' };
  const nonNode = codeLines.find((l) => !/^node\b/.test(l));
  if (nonNode) return { runnable: false, reason: `needs a shell/non-node construct: ${nonNode.slice(0, 60)}` };
  return { runnable: true, reason: null };
}

// Gates selected on every change: any change can break a citation, a hub note, or a link, and each check is cheap.
export const ALWAYS_SELECT = ['scripts/check-doc-citations.mjs', 'scripts/check-vault-standard.mjs code-ops-docs', 'scripts/check-doc-links.mjs'];

// Pure selection over already-parsed steps and an already-computed changed set. `evalDirRefersToScript(dir, basename)`
// is injected so the eval can test the reference rule with fabricated content, and the real CLI
// backs it with a file-content scan under evals/<dir>/.
export function selectSteps({ steps, changedPaths, full, evalDirRefersToScript, alwaysSelect = ALWAYS_SELECT }) {
  for (const path of alwaysSelect) {
    if (!steps.some((s) => s.run && s.run.includes(path))) throw new Error(`always-selected gate ${path} matches no workflow step`);
  }
  // Any changed module, not only scripts/: a hook's eval names hooks/<x>.mjs. run.mjs is excluded
  // because every eval has one; the evals/<dir>/ rule below covers a changed eval runner.
  const changedScriptBasenames = [...new Set(
    changedPaths.map((p) => p.split('/').pop()).filter((b) => b.endsWith('.mjs') && b !== 'run.mjs')
  )];
  const selected = [];
  const skipped = [];
  for (const step of steps) {
    const cls = classifyStep(step);
    if (!cls.runnable) { skipped.push({ step, reason: cls.reason }); continue; }
    if (full) { selected.push({ step, reason: '--full' }); continue; }
    const always = alwaysSelect.find((p) => step.run.includes(p));
    if (always) { selected.push({ step, reason: `always: ${always} runs on every change` }); continue; }

    const directHit = changedPaths.find((p) => step.run.includes(p));
    if (directHit) { selected.push({ step, reason: `run: references changed path ${directHit}` }); continue; }

    const dirs = [...new Set([...step.run.matchAll(/evals\/([^/\s"'|]+)\//g)].map((m) => m[1]))];
    let matched = null;
    for (const dir of dirs) {
      if (changedPaths.some((p) => p.startsWith(`evals/${dir}/`))) { matched = `changed file under evals/${dir}/`; break; }
      const viaScript = changedScriptBasenames.find((b) => evalDirRefersToScript(dir, b));
      if (viaScript) { matched = `evals/${dir}/ references changed scripts/${viaScript}`; break; }
    }
    if (matched) { selected.push({ step, reason: matched }); continue; }
    skipped.push({ step, reason: NO_MATCH });
  }
  return { selected, skipped };
}

// Real (non-pure) backing for evalDirRefersToScript: does any file under evals/<dir>/ contain
// `basename` as a substring. Cheap enough per call - the number of distinct evals/<dir>/ names a
// job1 run: text references is small, and there are at most a handful of changed script basenames.
function makeEvalDirRefersToScript() {
  const cache = new Map();
  return (dir, basename) => {
    const abs = join(ROOT, 'evals', dir);
    if (!existsSync(abs)) return false;
    if (!cache.has(dir)) {
      const text = walkFiles(abs).map((f) => { try { return readFileSync(f, 'utf8'); } catch { return ''; } }).join('\n');
      cache.set(dir, text);
    }
    return cache.get(dir).includes(basename);
  };
}

function tokenizeRunLine(line) {
  const tokens = [];
  let i = 0;
  const n = line.length;
  while (i < n) {
    while (i < n && /\s/.test(line[i])) i++;
    if (i >= n) break;
    let tok = '';
    while (i < n && !/\s/.test(line[i])) {
      const c = line[i];
      if (c === '"' || c === "'") {
        const q = c;
        i++;
        while (i < n && line[i] !== q) { tok += line[i]; i++; }
        i++;
      } else { tok += c; i++; }
    }
    tokens.push(tok);
  }
  return tokens;
}

// One CI step may run for up to 30 minutes. The record-collections eval alone takes about
// 10 minutes on Windows, where each fixture spawns many git processes.
const STEP_TIMEOUT_MS = 30 * 60 * 1000;

const execFileAsync = promisify(execFile);

// Runs one gate's node invocations in order and stops at the first failure. The pass or fail
// line and its failure excerpt print as one block, so concurrent gates never interleave output.
async function runGate(name, commands, timeout) {
  let output = '';
  const advisories = [];
  for (const args of commands) {
    try {
      const done = await execFileAsync(process.execPath, args, { cwd: ROOT, encoding: 'utf8', timeout, maxBuffer: 64 * 1024 * 1024 });
      output += done.stdout;
      advisories.push(...(done.stdout + done.stderr).split('\n').filter((l) => l.startsWith('! ')));
    } catch (e) {
      output += (e.stdout || '') + (e.stderr || '') + (e.killed ? `\ntimed out after ${timeout} ms\n` : '');
      console.log([`  FAIL ${name}`, ...output.trim().split('\n').slice(-20).map((l) => `    ${l}`)].join('\n'));
      return { name, ok: false };
    }
  }
  console.log([`  ok ${name}`, ...advisories.map((l) => `    ${l}`)].join('\n'));
  return { name, ok: true };
}

// The doc line-citation gate takes --base so it can limit its advisories to this change; no other step does.
function selectedStepCommands(step, base) {
  const codeLines = step.run.split('\n').map((l) => l.trim()).filter((l) => l !== '' && !l.startsWith('#'));
  return codeLines.map((line) => {
    const args = tokenizeRunLine(line).slice(1); // tokens[0] is the literal "node" from the workflow text
    return args[0] && args[0].endsWith('scripts/check-doc-citations.mjs') ? [...args, '--base', base] : args;
  });
}

// A bounded worker pool. Results keep the input order whatever order the tasks finish in.
async function runPool(tasks, jobs) {
  const results = new Array(tasks.length); let next = 0;
  const worker = async () => { while (next < tasks.length) { const index = next++; results[index] = await tasks[index](); } };
  await Promise.all(Array.from({ length: Math.min(jobs, tasks.length) }, worker));
  return results;
}

const STRUCTURAL_CHAIN = [
  { label: 'lint-plugins.mjs', args: [join(ROOT, 'scripts', 'lint-plugins.mjs')] },
  { label: 'check-no-deps.mjs', args: [join(ROOT, 'scripts', 'check-no-deps.mjs')] },
  { label: 'build-codex-marketplace.mjs --check', args: [join(ROOT, 'scripts', 'build-codex-marketplace.mjs'), '--check'] },
  { label: 'build-opencode-dist.mjs --check', args: [join(ROOT, 'scripts', 'build-opencode-dist.mjs'), '--check'] },
  { label: 'render-global-contracts.mjs --check', args: [join(ROOT, 'scripts', 'render-global-contracts.mjs'), '--check'] },
];

// ---------------------------------------------------------------- CLI

const NO_MATCH = 'no changed path or evals/<dir> reference matched';

// Leave every guard or unsupported command visible. The read-only preview is
// also the complete inventory of runnable steps outside this change.
export function skippedLines(skipped, dryRun) {
  const lines = [];
  let unmatched = 0;
  for (const { step, reason } of skipped) {
    if (!dryRun && reason === NO_MATCH) unmatched++;
    else lines.push(`  skip    ${step.name}  - ${reason}`);
  }
  if (unmatched) lines.push(`  skip    ${unmatched} unmatched workflow steps (list with --dry-run)`);
  return lines;
}

async function main() {
  const { flags } = parseOrDie(process.argv.slice(2), {
    base: { value: true, default: 'origin/main' },
    bump: { value: true, many: true },
    changelog: { value: true, many: true },
    full: { value: false },
    'dry-run': { value: false },
    jobs: { value: true },
  }, USAGE);

  const base = flags.base;
  const dryRun = Boolean(flags['dry-run']);
  const full = Boolean(flags.full);
  const jobs = flags.jobs === undefined ? Math.max(1, Math.min(4, availableParallelism())) : Number(flags.jobs);
  if (!Number.isInteger(jobs) || jobs < 1) { console.error(`x --jobs ${flags.jobs} must be a positive integer`); process.exit(2); }
  const bumpMap = new Map();
  for (const spec of flags.bump) {
    const m = /^([^:]+):(major|minor|patch)$/.exec(spec);
    if (!m) { console.error(`x --bump ${spec} must be <plugin>:<major|minor|patch>`); process.exit(2); }
    bumpMap.set(m[1], m[2]);
  }
  const changelogMap = new Map();
  for (const spec of flags.changelog) {
    const m = /^([^=]+)=(.+)$/.exec(spec);
    if (!m) { console.error(`x --changelog ${spec} must be <plugin>=<file>`); process.exit(2); }
    if (changelogMap.has(m[1])) { console.error(`x --changelog names ${m[1]} twice`); process.exit(2); }
    let entry;
    try { entry = readFileSync(resolve(m[2]), 'utf8'); } catch (e) { console.error(`x --changelog ${m[1]}: cannot read ${m[2]}: ${e.message}`); process.exit(2); }
    const problem = changelogEntryProblem(entry);
    if (problem) { console.error(`x --changelog ${m[1]}=${m[2]} ${problem}`); process.exit(2); }
    changelogMap.set(m[1], entry);
  }
  let slug = null;
  if (changelogMap.size > 0) {
    slug = fragmentSlug(gitTry(['rev-parse', '--abbrev-ref', 'HEAD']).out.trim());
    if (slug === null) { console.error('x --changelog needs a topic branch: its name becomes the fragment file name (not main, master, or a detached HEAD)'); process.exit(2); }
  }
  if (!gitTry(['rev-parse', '--verify', '--quiet', `${base}^{commit}`]).ok) {
    console.error(`x --base ${base} does not resolve to a commit`);
    process.exit(2);
  }

  const changed = changedSet(base);
  const printLinks = (stale) => {
    const entries = integrationLinks({ touched: touchedPlugins(changed), stale, exists: (p) => existsSync(join(ROOT, p)) });
    if (entries.length) console.log(['', ...linksBlock(entries)].join('\n'));
  };
  console.log(`# integrate-branch  base=${base}${dryRun ? '  (dry-run)' : ''}`);
  console.log(`changed set (${changed.length}):`);
  for (const p of changed) console.log(`  ${p}`);

  let anyFailed = false;
  const judgmentItems = [];

  console.log('\n== step 1: plugin version bump ==');
  const bumpResult = runBumpStep({ base, changed, bumpMap, changelogMap, slug, dryRun, log: (l) => console.log(l) });
  if (bumpResult.failed.length) anyFailed = true;
  judgmentItems.push(...bumpResult.judgmentItems);

  console.log('\n== step 5 selection (workflow steps) ==');
  const workflowPath = join(ROOT, '.github', 'workflows', 'validate.yml');
  const steps = parseWorkflowGateSteps(readFileSync(workflowPath, 'utf8'), 'structural-lint');
  const { selected, skipped } = selectSteps({ steps, changedPaths: changed, full, evalDirRefersToScript: makeEvalDirRefersToScript() });
  for (const { step, reason } of selected) console.log(`  select  ${step.name}  - ${reason}`);
  for (const line of skippedLines(skipped, dryRun)) console.log(line);

  if (dryRun) {
    console.log('\n== step 4: atlas (read-only preview) ==');
    const atlas = runAtlasStep((l) => console.log(l));
    if (!atlas.ok) anyFailed = true;
    judgmentItems.push(...atlas.judgmentItems);
    console.log('\n--dry-run: no build, docs-manifest check, or gate step was executed.');
    const pending = judgmentItems.length > 0;
    if (pending) { console.log('\npending judgment item(s):'); for (const j of judgmentItems) console.log(`  - ${j}`); }
    printLinks(atlas.stale);
    process.exit(anyFailed || pending ? 1 : 0);
  }

  console.log('\n== step 2: regenerate host distributions ==');
  if (!runBuildStep((l) => console.log(l))) anyFailed = true;

  console.log('\n== step 3: documentation manifest ==');
  if (!runDocsStep((l) => console.log(l), base)) anyFailed = true;

  console.log('\n== step 4: atlas citations ==');
  const atlas = runAtlasStep((l) => console.log(l));
  if (!atlas.ok) anyFailed = true;
  judgmentItems.push(...atlas.judgmentItems);

  console.log(`\n== step 5: gates (${jobs} concurrent) ==`);
  const gateResults = await runPool([
    ...STRUCTURAL_CHAIN.map((gate) => () => runGate(gate.label, [gate.args], 300000)),
    ...selected.map(({ step }) => () => runGate(step.name, selectedStepCommands(step, base), STEP_TIMEOUT_MS)),
  ], jobs);
  const failedGates = gateResults.filter((g) => !g.ok);
  if (failedGates.length) anyFailed = true;

  console.log('\n== summary ==');
  for (const g of gateResults) console.log(`  ${g.ok ? 'PASS' : 'FAIL'}  ${g.name}`);
  const pending = judgmentItems.length > 0;
  if (pending) { console.log('\npending judgment item(s):'); for (const j of judgmentItems) console.log(`  - ${j}`); }
  printLinks(atlas.stale);
  console.log(`\n${anyFailed ? 'FAILED' : 'OK'} - ${anyFailed ? 'one or more steps failed' : 'every step passed'}${pending ? '; judgment item(s) pending' : ''}.`);
  process.exit(anyFailed || pending ? 1 : 0);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await main();
}
