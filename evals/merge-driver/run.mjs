#!/usr/bin/env node
// Regression eval for the derived-file merge driver (scripts/derived-merge.mjs) and the commit hooks.
//
//   node evals/merge-driver/run.mjs   (exit 0 = pass)
//
// Each scenario builds a throwaway repository, installs the driver through install-git-hooks.mjs,
// and merges two branches that regenerated the same derived file. The repository carries the real
// pre-commit, pre-merge-commit, and post-merge hooks. The host renderers are stubs that write one
// line from two plugin source files, so two branches that each change one source both regenerate the
// same line and conflict on it without the driver. The atlas gate and the manifest check are stubs
// that fail on a flag file in .git, because evals/atlas-check and evals/docs-manifest cover the real
// ones; here only the hook's reaction to their verdict is under test.
import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { tally, withDetail } from '../harness.mjs';

const ROOT = process.cwd();
const work = mkdtempSync(join(tmpdir(), 'coh-merge-driver-'));
const { fails, check } = tally(withDetail);
const HUB = 'code-ops-docs';
const INTAKE = `${HUB}/98 System/Records/intake.jsonl`;
const ATLAS_DIR = `${HUB}/98 System/Atlas`;
const DOCS_MANIFEST = `${HUB}/98 System/DOCS_MANIFEST.json`;
const ATLAS_MANIFEST = `${ATLAS_DIR}/MANIFEST.json`;
const SCRIPTS = ['derived-merge.mjs', 'install-git-hooks.mjs'];
const HOOKS = ['pre-commit', 'pre-push', 'pre-merge-commit', 'post-merge'];
const SOURCES = ['plugins/pa/src/a.txt', 'plugins/pa/src/b.txt'];
const OUTPUTS = ['codex-marketplace/out.txt', 'opencode-dist/out.txt'];
const OUT = OUTPUTS[0];

const git = (cwd, ...args) => {
  const result = spawnSync('git', ['-c', 'core.autocrlf=false', '-c', 'user.email=eval@example.com', '-c', 'user.name=Eval', ...args], { cwd, encoding: 'utf8' });
  return { status: result.status ?? 1, out: `${result.stdout || ''}${result.stderr || ''}`.trim() };
};
const node = (cwd, ...args) => {
  const result = spawnSync(process.execPath, args, { cwd, encoding: 'utf8' });
  return { status: result.status ?? 1, out: `${result.stdout || ''}${result.stderr || ''}`.trim() };
};
const put = (repo, path, text) => { mkdirSync(resolve(repo, path, '..'), { recursive: true }); writeFileSync(join(repo, path), text); };
const read = (repo, path) => readFileSync(join(repo, path), 'utf8');
const commit = (repo, message) => { git(repo, 'add', '-A'); return git(repo, 'commit', '--no-verify', '-qm', message); };
const unmerged = (repo) => [...new Set(git(repo, 'ls-files', '-u').out.split('\n').filter(Boolean).map((line) => line.split('\t')[1]))];
const clean = (repo) => git(repo, 'status', '--porcelain').out === '';
const parentsOf = (repo) => git(repo, 'rev-list', '--parents', '-n1', 'HEAD').out.split(' ').length - 1;
const flag = (repo, name) => writeFileSync(join(repo, '.git', name), '');

// A host renderer stub: one output line from the two plugin sources, joined. A file plugins/pa/broken
// makes it fail, for the fail-closed cases.
const rendererStub = (out, extra = '') => [
  "import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';",
  "if (existsSync('plugins/pa/broken')) { console.error('stub renderer: plugins/pa/broken is present'); process.exit(1); }",
  `const line = ${JSON.stringify(SOURCES)}.map((file) => readFileSync(file, 'utf8').trim()).join('+');`,
  `mkdirSync(${JSON.stringify(out.split('/')[0])}, { recursive: true });`,
  `writeFileSync(${JSON.stringify(out)}, line + '\\n');`,
  extra,
].join('\n');
// The gate stubs. Each fails while its flag file exists and prints what the real tool prints.
const ATLAS_GATE_STUB = [
  "import { existsSync } from 'node:fs';",
  "if (existsSync('.git/atlas-stale')) { console.log('  !!  STALE  core  — 1 citation(s) drifted or gone since the prose was last changed'); process.exit(1); }",
  "console.log('  ok  FRESH  core  (stub)');",
].join('\n');
const MANIFEST_STUB = [
  "import { existsSync } from 'node:fs';",
  "if (existsSync('.git/manifest-stale')) { console.error('x documentation manifest invalid:\\n  - manifest carries retired key digestStore; run docs-manifest.mjs sync to remove it'); process.exit(1); }",
  "console.log('ok documentation manifest (stub)');",
].join('\n');

// With `vendored`, the real sync-vendored.mjs keeps plugins/pa/scripts/tool.mjs a copy of scripts/tool.mjs.
function fixture(name, { install = true, scriptsDir = join(ROOT, 'scripts'), hooksDir = join(ROOT, '.githooks'), vendored = false } = {}) {
  const repo = join(work, name);
  mkdirSync(join(repo, 'scripts'), { recursive: true });
  for (const file of SCRIPTS) cpSync(join(scriptsDir, file), join(repo, 'scripts', file));
  put(repo, 'scripts/build-codex-marketplace.mjs', rendererStub(OUTPUTS[0], "writeFileSync('.agents/plugins/marketplace.json', 'stub\\n');"));
  put(repo, 'scripts/build-opencode-dist.mjs', rendererStub(OUTPUTS[1]));
  if (vendored) {
    cpSync(join(ROOT, 'scripts', 'sync-vendored.mjs'), join(repo, 'scripts', 'sync-vendored.mjs'));
    put(repo, 'scripts/vendored-manifest.mjs', "export const RUNTIME_SCRIPTS = [{ name: 'tool.mjs', plugins: ['pa'] }];\n");
    put(repo, 'scripts/tool.mjs', 'export const v = 1;\n');
    put(repo, 'plugins/pa/scripts/tool.mjs', 'export const v = 1;\n');
  } else {
    put(repo, 'scripts/sync-vendored.mjs', 'process.exit(0);\n');
    put(repo, 'scripts/vendored-manifest.mjs', 'export const RUNTIME_SCRIPTS = [];\n');
  }
  put(repo, 'scripts/atlas-check.mjs', ATLAS_GATE_STUB);
  put(repo, 'scripts/docs-manifest.mjs', MANIFEST_STUB);
  put(repo, '.agents/plugins/marketplace.json', 'stub\n');
  mkdirSync(join(repo, '.githooks'), { recursive: true });
  for (const hook of HOOKS) cpSync(join(hooksDir, hook), join(repo, '.githooks', hook));
  cpSync(join(ROOT, '.gitattributes'), join(repo, '.gitattributes'));
  put(repo, SOURCES[0], 'a\n');
  put(repo, SOURCES[1], 'b\n');
  put(repo, `${ATLAS_DIR}/sections/core.md`, '# core\n');
  put(repo, INTAKE, '{"line":"base"}\n');
  put(repo, 'notes/n.md', 'one\ntwo\nthree\n');
  git(repo, 'init', '-q', '-b', 'main');
  git(repo, 'config', 'user.email', 'eval@example.com');
  git(repo, 'config', 'user.name', 'Eval');
  render(repo);
  commit(repo, 'seed');
  if (install) node(repo, 'scripts/install-git-hooks.mjs');
  return repo;
}
function render(repo, dir = join(repo, 'scripts')) {
  for (const tool of ['build-codex-marketplace.mjs', 'build-opencode-dist.mjs']) node(repo, join(dir, tool));
}

// Branch `left` and `right` each change one source and regenerate, so both rewrite the output line.
function diverge(repo, { leftFile = SOURCES[0], rightFile = SOURCES[1], leftText = 'A\n', rightText = 'B\n', renderWith = (cwd) => render(cwd) } = {}) {
  git(repo, 'checkout', '-qb', 'right');
  put(repo, rightFile, rightText);
  renderWith(repo);
  commit(repo, 'right');
  git(repo, 'checkout', '-q', 'main');
  git(repo, 'checkout', '-qb', 'left');
  put(repo, leftFile, leftText);
  renderWith(repo);
  commit(repo, 'left');
}

// True when a fresh regeneration of the working tree changes nothing, so the outputs match the sources.
function freshProblems(repo, renderWith = (cwd) => render(cwd)) {
  const before = OUTPUTS.map((path) => read(repo, path));
  renderWith(repo);
  const after = OUTPUTS.map((path) => read(repo, path));
  return OUTPUTS.filter((path, index) => before[index] !== after[index] || before[index].includes('<<<<<<<')).map((path) => `${path} differs from a fresh regeneration`);
}

// Merge `right` into `left` and state what a correct driver leaves behind. Returns failures.
function mergeIsCleanAndFresh(repo) {
  const problems = [];
  const merge = git(repo, 'merge', '--no-edit', 'right');
  if (merge.status !== 0) problems.push(`merge exited ${merge.status}: ${merge.out.split('\n').slice(-3).join(' | ')}`);
  if (unmerged(repo).length) problems.push(`unmerged paths remain: ${unmerged(repo).join(', ')}`);
  if (existsSync(join(repo, '.git', 'MERGE_HEAD'))) problems.push('merge still in progress');
  if (read(repo, OUT).trim() !== 'A+B') problems.push(`${OUT} reads ${read(repo, OUT).trim()}, not the merged A+B`);
  problems.push(...freshProblems(repo));
  if (!clean(repo)) problems.push(`tree is not clean after the merge: ${git(repo, 'status', '--porcelain').out}`);
  return problems;
}

// The failing-generator setup: `right` regenerates, then adds the file that breaks the renderer, so the
// merged output cannot regenerate.
function divergeBroken(repo) {
  git(repo, 'checkout', '-qb', 'right');
  put(repo, SOURCES[1], 'B\n');
  render(repo);
  put(repo, 'plugins/pa/broken', 'x\n');
  commit(repo, 'right breaks the renderer');
  git(repo, 'checkout', '-q', 'main');
  git(repo, 'checkout', '-qb', 'left');
  put(repo, SOURCES[0], 'A\n');
  render(repo);
  commit(repo, 'left');
}

// Merge the broken branch and state what a fail-closed driver leaves behind. Returns failures.
function failureStaysClosed(repo) {
  const problems = [];
  const before = git(repo, 'rev-parse', 'HEAD').out;
  const result = git(repo, 'merge', '--no-edit', 'right');
  if (result.status === 0) problems.push('the merge completed');
  if (git(repo, 'rev-parse', 'HEAD').out !== before) problems.push('HEAD moved');
  if (!unmerged(repo).includes(OUT)) problems.push(`${OUT} is not conflicted in the index (unmerged: ${unmerged(repo).join() || 'none'})`);
  if (git(repo, 'commit', '--no-edit').status === 0) problems.push('git commit succeeded with a stale derived file');
  if (!/regeneration failed/.test(result.out) || !/derived-merge\.mjs regenerate/.test(result.out)) problems.push(`the message lacks the cause or the fix: ${result.out.slice(-200)}`);
  return problems;
}

// A hook set with one line of pre-commit broken, for the mutant checks.
function mutateHook(name, from, to) {
  const dir = join(work, `mutant-hook-${name}`);
  mkdirSync(dir, { recursive: true });
  for (const hook of HOOKS) cpSync(join(ROOT, '.githooks', hook), join(dir, hook));
  const source = readFileSync(join(dir, 'pre-commit'), 'utf8');
  if (!source.includes(from)) throw new Error(`hook mutant ${name}: anchor not found, the eval is stale`);
  writeFileSync(join(dir, 'pre-commit'), source.replace(from, () => to));
  return dir;
}
// A merge with no derived conflict, so only the merge trigger can run the final check.
function plainMerge(repo) {
  git(repo, 'checkout', '-qb', 'right');
  put(repo, 'notes/n.md', 'one\ntwo\nTHREE\n');
  commit(repo, 'right note');
  git(repo, 'checkout', '-q', 'main');
  git(repo, 'checkout', '-qb', 'left');
  put(repo, 'notes/other.md', 'left\n');
  commit(repo, 'left note');
  return git(repo, 'merge', '--no-edit', 'right');
}

// Version-field resolution. The plugin.json and marketplace.json formats follow the repository files.
const fileText = (doc) => `${JSON.stringify(doc, null, 2)}\n`;
const pluginDoc = (version, description = 'pa') => ({ name: 'pa', version, description });
const marketDoc = (versions, description = 'market') => ({ name: 'm', description, plugins: Object.entries(versions).map(([name, version]) => ({ name, version, source: `./plugins/${name}` })) });
const VERSION_PATH = 'plugins/pa/.claude-plugin/plugin.json';
const MARKET_PATH = '.claude-plugin/marketplace.json';
// Run the driver directly on three files, the way git does, and return its exit status and the merged text.
function runDriver(script, path, base, ours, theirs) {
  const dir = mkdtempSync(join(work, 'drv-'));
  const [b, o, t] = ['base', 'ours', 'theirs'].map((name, index) => { const file = join(dir, name); writeFileSync(file, [base, ours, theirs][index]); return file; });
  const result = spawnSync(process.execPath, [script, 'driver', b, o, t, path], { cwd: dir, encoding: 'utf8' });
  return { status: result.status ?? 1, text: readFileSync(o, 'utf8') };
}
// The rule table. Each row: base, ours, theirs, expected merged version. Returns the rows that fail.
function versionRuleProblems(script) {
  const rows = [
    ['2.69.0', '2.70.0', '2.69.0', '2.70.0', 'only ours bumped'],
    ['2.69.0', '2.69.0', '2.69.1', '2.69.1', 'only theirs bumped'],
    ['2.69.0', '2.70.0', '2.70.0', '2.70.0', 'identical bumps'],
    ['2.69.0', '2.70.0', '2.69.1', '2.70.1', 'minor vs patch'],
    ['2.69.0', '2.69.1', '2.70.0', '2.70.1', 'patch vs minor'],
    ['2.69.5', '3.0.0', '2.69.6', '3.0.1', 'major vs patch'],
  ];
  const problems = [];
  for (const [base, ours, theirs, want, label] of rows) {
    // The marketplace entry carries the same three versions, so both files must give one answer.
    const plugin = runDriver(script, VERSION_PATH, fileText(pluginDoc(base)), fileText(pluginDoc(ours)), fileText(pluginDoc(theirs)));
    const market = runDriver(script, MARKET_PATH, fileText(marketDoc({ pa: base, pb: '1.0.0' })), fileText(marketDoc({ pa: ours, pb: '1.0.0' })), fileText(marketDoc({ pa: theirs, pb: '1.0.0' })));
    if (plugin.status !== 0 || plugin.text !== fileText(pluginDoc(want))) problems.push(`${label}: plugin.json exit ${plugin.status}`);
    if (market.status !== 0 || market.text !== fileText(marketDoc({ pa: want, pb: '1.0.0' }))) problems.push(`${label}: marketplace.json exit ${market.status}`);
  }
  return problems;
}
// Anything but a version field changing on both sides must stay a conflict: exit non-zero, markers in the file.
function versionRefusalProblems(script) {
  const problems = [];
  const refuse = (label, path, base, ours, theirs) => {
    const run = runDriver(script, path, base, ours, theirs);
    if (run.status === 0 || !run.text.includes('<<<<<<<')) problems.push(`${label}: exit ${run.status}`);
  };
  refuse('description conflict beside a version', VERSION_PATH, fileText(pluginDoc('1.0.0', 'base')), fileText(pluginDoc('1.1.0', 'ours')), fileText(pluginDoc('1.0.1', 'theirs')));
  refuse('marketplace field conflict beside versions', MARKET_PATH, fileText(marketDoc({ pa: '1.0.0' }, 'base')), fileText(marketDoc({ pa: '1.1.0' }, 'ours')), fileText(marketDoc({ pa: '1.0.1' }, 'theirs')));
  refuse('version below the base', VERSION_PATH, fileText(pluginDoc('1.1.0')), fileText(pluginDoc('1.0.0')), fileText(pluginDoc('1.1.1')));
  refuse('version that is not x.y.z', VERSION_PATH, fileText(pluginDoc('1.0.0')), fileText(pluginDoc('1.1.0-rc1')), fileText(pluginDoc('1.0.1')));
  refuse('file not in the repository JSON format', VERSION_PATH, fileText(pluginDoc('1.0.0')), JSON.stringify(pluginDoc('1.1.0')), fileText(pluginDoc('1.0.1')));
  return problems;
}

try {
  // 1. The control proves the scenario conflicts without the driver, so the passes below mean something.
  const control = fixture('control', { install: false });
  git(control, 'config', 'core.hooksPath', '.githooks');
  diverge(control);
  const controlMerge = git(control, 'merge', '--no-edit', 'right');
  check('control: without the driver the same merge conflicts on the derived output', controlMerge.status !== 0 && unmerged(control).includes(OUT), controlMerge.out.slice(-200));

  // 2. Both branches regenerated the output. The merge ends clean, equals a fresh regeneration, and
  // post-merge folds the regeneration into the merge commit.
  const both = fixture('both');
  diverge(both);
  const problems = mergeIsCleanAndFresh(both);
  check('clean auto-merge: the output regenerates, the merge commits, the tree is clean', problems.length === 0, problems.join('; '));
  check('clean auto-merge: the merge commit has two parents and holds the regenerated output', parentsOf(both) === 2 && git(both, 'show', `HEAD:${OUT}`).out === 'A+B', `${parentsOf(both)} / ${git(both, 'show', `HEAD:${OUT}`).out}`);
  check('check: install-git-hooks --check reports the driver', node(both, 'scripts/install-git-hooks.mjs', '--check').status === 0);
  check('install: no post-rewrite hook is installed or required', !existsSync(join(both, '.githooks', 'post-rewrite')) && node(both, 'scripts/install-git-hooks.mjs').status === 0);

  // 2b. core.hooksPath may name this checkout's .githooks by absolute path, in the short or the long
  // spelling of a Windows temp folder. That is ours: it passes --check, install leaves it alone, and
  // the driver still registers. A path that resolves elsewhere is foreign.
  const hooksPath = (repo) => git(repo, 'config', '--local', '--get', 'core.hooksPath').out;
  for (const [label, spell] of [['absolute path', (p) => p], ['canonical absolute path', (p) => realpathSync.native(p)]]) {
    const abs = fixture(`abs-${label.split(' ')[0]}`, { install: false });
    const value = spell(join(abs, '.githooks'));
    git(abs, 'config', '--local', 'core.hooksPath', value);
    const installed = node(abs, 'scripts/install-git-hooks.mjs');
    const verdict = node(abs, 'scripts/install-git-hooks.mjs', '--check');
    check(`hooksPath (${label}): install succeeds, --check passes, the value is unchanged`, installed.status === 0 && verdict.status === 0 && hooksPath(abs) === value, `${installed.status}/${verdict.status} ${installed.out.slice(-120)} / ${verdict.out.slice(-120)} / ${hooksPath(abs)}`);
    check(`hooksPath (${label}): the merge driver is registered`, git(abs, 'config', '--local', '--get', 'merge.code-ops-derived.driver').out.includes('derived-merge.mjs'), git(abs, 'config', '--local', '--get-regexp', '^merge\\.').out);
  }
  const foreign = fixture('foreign-hooks', { install: false });
  const elsewhere = join(work, 'other-hooks');
  mkdirSync(elsewhere, { recursive: true });
  git(foreign, 'config', '--local', 'core.hooksPath', elsewhere);
  const foreignCheck = node(foreign, 'scripts/install-git-hooks.mjs', '--check');
  const foreignInstall = node(foreign, 'scripts/install-git-hooks.mjs');
  check('hooksPath (elsewhere): --check fails, install exits 2 without --force, the value is unchanged', foreignCheck.status === 1 && foreignInstall.status === 2 && hooksPath(foreign) === elsewhere, `${foreignCheck.status}/${foreignInstall.status} / ${hooksPath(foreign)}`);
  const missing = fixture('missing-hooks', { install: false });
  git(missing, 'config', '--local', 'core.hooksPath', join(work, 'no-such-folder'));
  check('hooksPath (nonexistent): --check fails without throwing', node(missing, 'scripts/install-git-hooks.mjs', '--check').status === 1);

  // 2c. An older install wrote merge attributes for the documentation and atlas manifests, which are
  // no longer derived. check names them, install deletes exactly those lines, and a second install
  // changes nothing.
  const { RETIRED_ATTRIBUTES, attributeLines } = await import(pathToFileURL(join(ROOT, 'scripts', 'derived-merge.mjs')).href);
  check('attributes: no attribute line names the documentation or atlas manifest', !attributeLines().some((line) => /DOCS_MANIFEST|Atlas\/MANIFEST/.test(line)), attributeLines().join(' | '));
  const stale = fixture('stale-attributes', { install: false });
  const ownLine = 'docs/*.md diff=markdown';
  put(stale, '.gitattributes', `${read(stale, '.gitattributes')}${RETIRED_ATTRIBUTES[0]}\n${ownLine}\n${RETIRED_ATTRIBUTES[1]}\n`);
  commit(stale, 'an older install');
  git(stale, 'config', 'core.hooksPath', '.githooks');
  const driverInstall = node(stale, 'scripts/derived-merge.mjs', 'install');
  const afterDriverInstall = read(stale, '.gitattributes').split('\n').map((line) => line.trim());
  check('attributes: derived-merge install deletes the retired lines an older install wrote', driverInstall.status === 0 && !RETIRED_ATTRIBUTES.some((line) => afterDriverInstall.includes(line)) && afterDriverInstall.includes(ownLine), afterDriverInstall.join(' | '));
  put(stale, '.gitattributes', `${read(stale, '.gitattributes')}${RETIRED_ATTRIBUTES.join('\n')}\n`);
  const staleCheck = node(stale, 'scripts/derived-merge.mjs', 'check');
  const staleHooksCheck = node(stale, 'scripts/install-git-hooks.mjs', '--check');
  check('attributes: check and --check fail while a retired line remains, and name it', staleCheck.status === 1 && staleHooksCheck.status === 1 && staleCheck.out.includes('DOCS_MANIFEST.json') && /retired/.test(staleHooksCheck.out), `${staleCheck.status}/${staleHooksCheck.status} ${staleCheck.out} / ${staleHooksCheck.out}`);
  const reinstall = node(stale, 'scripts/install-git-hooks.mjs');
  const cleaned = read(stale, '.gitattributes');
  const cleanedLines = cleaned.split('\n').map((line) => line.trim());
  check('attributes: install deletes every retired line and keeps every other line once', reinstall.status === 0 && !RETIRED_ATTRIBUTES.some((line) => cleanedLines.includes(line)) && cleanedLines.includes(ownLine) && attributeLines().every((line) => cleanedLines.filter((l) => l === line).length === 1), cleaned);
  check('attributes: after install, check passes', node(stale, 'scripts/derived-merge.mjs', 'check').status === 0 && node(stale, 'scripts/install-git-hooks.mjs', '--check').status === 0);
  node(stale, 'scripts/install-git-hooks.mjs');
  check('attributes: a second install leaves .gitattributes byte-identical', read(stale, '.gitattributes') === cleaned);

  // 2d. The two manifests merge as text, as any authored file does: the driver owns no group for them.
  const lines = (edit) => ['{', '  "a": 1,', '  "b": 2,', '  "c": 3,', '  "d": 4,', '  "e": 5', '}', ''].map((line, index) => edit(line, index)).join('\n');
  const driverScript = join(ROOT, 'scripts', 'derived-merge.mjs');
  for (const path of [DOCS_MANIFEST, ATLAS_MANIFEST]) {
    const base = lines((line) => line);
    const disjoint = runDriver(driverScript, path, base, lines((line, i) => (i === 1 ? '  "a": 10,' : line)), lines((line, i) => (i === 5 ? '  "e": 50' : line)));
    const fight = runDriver(driverScript, path, base, lines((line, i) => (i === 3 ? '  "c": 30,' : line)), lines((line, i) => (i === 3 ? '  "c": 31,' : line)));
    check(`text merge (${path.split('/').pop()}): disjoint edits join, one line edited twice stays a conflict`, disjoint.status === 0 && disjoint.text.includes('"a": 10') && disjoint.text.includes('"e": 50') && fight.status !== 0 && fight.text.includes('<<<<<<<'), `${disjoint.status}/${fight.status}`);
  }

  // 3. A real source conflict plus a derived conflict: the driver defers the output, a person
  // resolves the source, and the commit regenerates against the resolved tree.
  const mixed = fixture('mixed');
  diverge(mixed, { leftFile: SOURCES[0], rightFile: SOURCES[0], leftText: 'LEFT\n', rightText: 'RIGHT\n' });
  const stop = git(mixed, 'merge', '--no-edit', 'right');
  check('mixed: the merge stops on the source file only', stop.status !== 0 && unmerged(mixed).join() === SOURCES[0], `${stop.out.slice(-160)} / unmerged: ${unmerged(mixed).join()}`);
  put(mixed, SOURCES[0], 'RESOLVED\n');
  git(mixed, 'add', SOURCES[0]);
  const finish = git(mixed, 'commit', '--no-edit');
  check('mixed: the commit regenerates the output against the resolved tree', finish.status === 0 && read(mixed, OUT).trim() === 'RESOLVED+b' && !freshProblems(mixed).length && clean(mixed), `${finish.out.slice(-200)} / ${read(mixed, OUT).trim()}`);

  // 4. A regeneration that fails leaves the conflict in place and the merge uncommitted.
  const broken = fixture('broken');
  divergeBroken(broken);
  const closed = failureStaysClosed(broken);
  check('regeneration failure: the conflict stays, nothing commits, the message names cause and fix', closed.length === 0, closed.join('; '));
  // The person fixes the cause, stages the fix, and the same command finishes the job.
  git(broken, 'rm', '-qf', 'plugins/pa/broken');
  const retry = node(broken, 'scripts/derived-merge.mjs', 'regenerate');
  check('regeneration failure: after the fix, regenerate resolves the conflict', retry.status === 0 && !unmerged(broken).length, `${retry.out.slice(0, 400)} / ${git(broken, 'status', '--porcelain').out}`);
  const done = git(broken, 'commit', '--no-edit');
  check('regeneration failure: the merge then commits with a fresh output', done.status === 0 && parentsOf(broken) === 2 && read(broken, OUT).trim() === 'A+B' && clean(broken), done.out.slice(-200));

  // 5. Intake files keep both sides' lines.
  const intake = fixture('intake');
  git(intake, 'checkout', '-qb', 'right');
  put(intake, INTAKE, `${read(intake, INTAKE)}{"line":"right"}\n`);
  commit(intake, 'right intake');
  git(intake, 'checkout', '-q', 'main');
  git(intake, 'checkout', '-qb', 'left');
  put(intake, INTAKE, `${read(intake, INTAKE)}{"line":"left"}\n`);
  commit(intake, 'left intake');
  const union = git(intake, 'merge', '--no-edit', 'right');
  const intakeLines = read(intake, INTAKE).split('\n').filter(Boolean);
  check('intake: both appended lines survive and the merge is clean', union.status === 0 && intakeLines.length === 3 && intakeLines.some((l) => l.includes('left')) && intakeLines.some((l) => l.includes('right')), `${union.out.slice(-160)} / ${intakeLines.join(' ')}`);

  // 6. A rebase never runs the commit hooks mid-pick, so it must not take a side silently.
  const rebase = fixture('rebase');
  diverge(rebase);
  const rebased = git(rebase, 'rebase', 'right');
  check('rebase: a conflicting derived output stops the rebase', rebased.status !== 0 && unmerged(rebase).includes(OUT), `${rebased.out.slice(-160)} / unmerged: ${unmerged(rebase).join()}`);
  git(rebase, 'rebase', '--abort');

  // 7. An adopter runs the driver from a plugin cache outside the repository and merges inside a
  // linked worktree nested under it. Git runs the driver from that worktree's top level and every
  // worktree shares one config, so only an absolute path reaches the script from there.
  let adopters = 0;
  const adopterMerge = (scriptsDir) => {
    const name = `adopter-${adopters++}`;
    const repo = fixture(name, { install: false, scriptsDir });
    const cache = join(work, `${name} plugin cache`, 'scripts');
    cpSync(join(repo, 'scripts'), cache, { recursive: true });
    rmSync(join(repo, 'scripts'), { recursive: true, force: true });
    const self = `node "${join(cache, 'derived-merge.mjs').split('\\').join('/')}"`;
    for (const [hook, command] of [['pre-commit', 'regenerate'], ['pre-merge-commit', 'regenerate --amend-after'], ['post-merge', 'amend']]) put(repo, `.githooks/${hook}`, `#!/bin/sh\n${self} ${command}\n`);
    put(repo, '.gitignore', '.claude/\n');
    commit(repo, 'adopter layout');
    git(repo, 'config', 'core.hooksPath', '.githooks');
    const installed = node(repo, join(cache, 'derived-merge.mjs'), 'install');
    commit(repo, 'driver attributes');
    const renderWith = (cwd) => render(cwd, cache);
    diverge(repo, { renderWith });
    git(repo, 'checkout', '-q', 'main');
    const tree = join(repo, '.claude', 'worktrees', 'nested');
    git(repo, 'worktree', 'add', '-q', tree, 'left');
    const merge = git(tree, 'merge', '--no-edit', 'right');
    return { repo, tree, cache, installed, merge, fresh: freshProblems(tree, renderWith) };
  };
  const adopter = adopterMerge(join(ROOT, 'scripts'));
  check('adopter worktree: install registers the driver', adopter.installed.status === 0, adopter.installed.out.slice(-200));
  check('adopter worktree: the driver runs, with no MODULE_NOT_FOUND', adopter.merge.status === 0 && !/MODULE_NOT_FOUND|Cannot find module/.test(adopter.merge.out), adopter.merge.out.slice(-300));
  check('adopter worktree: the merge leaves no conflict and a fresh output in HEAD', !unmerged(adopter.tree).length && !adopter.fresh.length && git(adopter.tree, 'show', `HEAD:${OUT}`).out === 'A+B', `unmerged: ${unmerged(adopter.tree).join() || 'none'} / ${adopter.fresh.join('; ')}`);
  const adopterCheck = (cwd) => node(cwd, join(adopter.cache, 'derived-merge.mjs'), 'check');
  check('adopter check: passes from the main checkout and from the worktree', adopterCheck(adopter.repo).status === 0 && adopterCheck(adopter.tree).status === 0, `${adopterCheck(adopter.repo).out} / ${adopterCheck(adopter.tree).out}`);

  // 7b. check resolves the registered script. A missing file or a relative path fails it loudly.
  const setDriver = (value) => git(adopter.repo, 'config', '--local', 'merge.code-ops-derived.driver', value);
  setDriver(`node "${join(work, 'gone', 'derived-merge.mjs').split('\\').join('/')}" driver %O %A %B %P`);
  const goneCheck = adopterCheck(adopter.tree);
  check('check: a registered script that does not exist fails and names the path', goneCheck.status === 1 && /does not exist/.test(goneCheck.out) && goneCheck.out.includes('gone/derived-merge.mjs'), goneCheck.out);
  setDriver('node ../../../scripts/derived-merge.mjs driver %O %A %B %P');
  const relativeCheck = adopterCheck(adopter.repo);
  check('check: a relative driver path fails', relativeCheck.status === 1 && /not a quoted absolute path/.test(relativeCheck.out), relativeCheck.out);

  // 8. The staged-result gate. The hook writes no documentation file, fails closed on either check,
  // and its guidance names the new fixes: edit the prose, or sync away a retired digest. No stamp.
  const noStamp = (out) => !/atlas-check\.mjs stamp|--section/.test(out);
  const gateMerge = fixture('gate-merge');
  diverge(gateMerge);
  flag(gateMerge, 'atlas-stale');
  const gateTip = git(gateMerge, 'rev-parse', 'HEAD').out;
  const gateRun = git(gateMerge, 'merge', '--no-edit', 'right');
  check('gate: a driver merge with a STALE atlas section is refused, HEAD stays', gateRun.status !== 0 && git(gateMerge, 'rev-parse', 'HEAD').out === gateTip && /atlas-check --gate/.test(gateRun.out) && /STALE\s+core/.test(gateRun.out), `${gateRun.status} ${gateRun.out.slice(-300)}`);
  check('gate: the STALE guidance says to edit the prose file and names no stamp command', /prose file/.test(gateRun.out) && noStamp(gateRun.out), gateRun.out.slice(-400));

  const plain = fixture('gate-plain-merge');
  flag(plain, 'atlas-stale');
  const plainRun = plainMerge(plain);
  check('gate: a merge with no derived conflict still meets the gate and is refused', plainRun.status !== 0 && parentsOf(plain) === 1, `${plainRun.status} ${plainRun.out.slice(-200)}`);

  const retired = fixture('gate-retired-digest');
  flag(retired, 'manifest-stale');
  put(retired, `${ATLAS_DIR}/sections/core.md`, '# core\n\nEdited.\n');
  git(retired, 'add', '-A');
  const retiredRun = git(retired, 'commit', '-qm', 'edit a section');
  check('gate: a retired digest refuses the commit and the guidance names docs-manifest.mjs sync', retiredRun.status !== 0 && /docs-manifest\.mjs sync/.test(retiredRun.out) && noStamp(retiredRun.out) && git(retired, 'diff', '--cached', '--quiet', 'HEAD', '--', `${HUB}/98 System/Atlas`).status !== 0, `${retiredRun.status} ${retiredRun.out.slice(-300)}`);
  rmSync(join(retired, '.git', 'manifest-stale'));
  const retiredRetry = git(retired, 'commit', '-qm', 'edit a section');
  check('gate: once the check passes the same commit goes through and the hook wrote no manifest', retiredRetry.status === 0 && clean(retired) && !existsSync(join(retired, DOCS_MANIFEST)), `${retiredRetry.status} ${retiredRetry.out.slice(-200)}`);

  const unrelated = fixture('gate-unrelated');
  flag(unrelated, 'atlas-stale');
  put(unrelated, 'notes/n.md', 'edited\n');
  git(unrelated, 'add', '-A');
  check('gate: a commit that touches no derived path, atlas file, or merge does no check', git(unrelated, 'commit', '-qm', 'note').status === 0);

  // A squash merge writes no MERGE_HEAD and no merge commit, so the person's commit meets the gate
  // only through the regeneration the driver flagged (force_check).
  const squash = fixture('gate-squash');
  diverge(squash);
  const squashRun = git(squash, 'merge', '--squash', 'right');
  flag(squash, 'atlas-stale');
  const squashRefused = git(squash, 'commit', '--no-edit');
  check('gate: a squash merge regenerates the flagged output and its commit meets the gate', squashRun.status === 0 && squashRefused.status !== 0 && /atlas-check --gate/.test(squashRefused.out), `${squashRun.status}/${squashRefused.status} ${squashRefused.out.slice(-200)}`);
  rmSync(join(squash, '.git', 'atlas-stale'));
  const squashDone = git(squash, 'commit', '--no-edit');
  check('gate: the squash commit then holds the regenerated output on one parent', squashDone.status === 0 && parentsOf(squash) === 1 && git(squash, 'show', `HEAD:${OUT}`).out === 'A+B' && clean(squash), `${squashDone.status} ${squashDone.out.slice(-200)}`);

  // A staged canonical script: the hook re-vendors its plugin copy, stages it, then meets the gate.
  const revendor = fixture('gate-revendor', { vendored: true });
  const stageTool = () => { put(revendor, 'scripts/tool.mjs', 'export const v = 2;\n'); git(revendor, 'add', 'scripts/tool.mjs'); return git(revendor, 'commit', '-qm', 'script change'); };
  flag(revendor, 'atlas-stale');
  const revendorRefused = stageTool();
  check('gate: a re-vendored copy is staged and the gate still refuses the commit', revendorRefused.status !== 0 && git(revendor, 'diff', '--cached', '--name-only').out.split('\n').includes('plugins/pa/scripts/tool.mjs') && /plugins\/pa\/scripts\/tool\.mjs/.test(revendorRefused.out), `${revendorRefused.status} ${revendorRefused.out.slice(-300)}`);
  rmSync(join(revendor, '.git', 'atlas-stale'));
  const revendorDone = stageTool();
  check('gate: once the gate passes the commit holds the canonical script and its copy alike', revendorDone.status === 0 && git(revendor, 'show', 'HEAD:plugins/pa/scripts/tool.mjs').out === 'export const v = 2;' && clean(revendor), `${revendorDone.status} ${revendorDone.out.slice(-200)}`);

  // 8b. The marker: a commit the hook re-rendered fails the gate, and the retry, which by then changes
  // no staged byte, must meet the same gate.
  const retried = fixture('gate-marker');
  flag(retried, 'atlas-stale');
  put(retried, SOURCES[0], 'EDITED\n');
  git(retried, 'add', SOURCES[0]);
  const firstTry = git(retried, 'commit', '-qm', 'source edit');
  const secondTry = git(retried, 'commit', '-qm', 'source edit');
  check('gate: the hook re-renders, the gate refuses, and the retry is refused too', firstTry.status !== 0 && /derived paths/.test(firstTry.out) && secondTry.status !== 0, `${firstTry.status}/${secondTry.status} ${secondTry.out.slice(-200)}`);
  rmSync(join(retried, '.git', 'atlas-stale'));
  check('gate: once the gate passes the retry commits the rendered output', git(retried, 'commit', '-qm', 'source edit').status === 0 && git(retried, 'show', `HEAD:${OUT}`).out === 'EDITED+b' && clean(retried));

  // 8c. A commit made partway through a rebase holds an intermediate tree, so staged atlas files do
  // not trigger the gate there.
  const mid = fixture('gate-mid-rebase');
  git(mid, 'checkout', '-qb', 'topic');
  put(mid, `${ATLAS_DIR}/sections/core.md`, '# core\n\nTopic.\n');
  put(mid, 'notes/n.md', 'TOPIC\ntwo\nthree\n');
  commit(mid, 'topic');
  git(mid, 'checkout', '-q', 'main');
  put(mid, 'notes/n.md', 'MAIN\ntwo\nthree\n');
  commit(mid, 'main moved');
  git(mid, 'checkout', '-q', 'topic');
  git(mid, 'rebase', 'main');
  flag(mid, 'atlas-stale');
  put(mid, 'notes/n.md', 'RESOLVED\ntwo\nthree\n');
  git(mid, 'add', '-A');
  const midContinue = git(mid, '-c', 'core.editor=true', 'rebase', '--continue');
  check('gate: a conflict commit mid-rebase that stages atlas files is not refused', midContinue.status === 0 && git(mid, 'rev-list', '--count', 'main..HEAD').out === '1', `${midContinue.status} ${midContinue.out.slice(-300)}`);

  // 8d. Hook mutants. Each broken hook must fail the scenario that guards it.
  const mergeMutant = fixture('mutant-merge-trigger', { hooksDir: mutateHook('merge-trigger', '  merging=1\n', '  merging=0\n') });
  flag(mergeMutant, 'atlas-stale');
  check('mutant: a merge that never triggers the final check is caught', plainMerge(mergeMutant).status === 0, 'the merge was still refused');
  const forceMutant = fixture('mutant-force', { hooksDir: mutateHook('force', '  force_check=1', '  force_check=0') });
  diverge(forceMutant);
  git(forceMutant, 'merge', '--squash', 'right');
  flag(forceMutant, 'atlas-stale');
  check('mutant: a merge regeneration that never triggers the final check is caught', git(forceMutant, 'commit', '--no-edit').status === 0, 'the squash commit was still refused');
  const markerMutant = fixture('mutant-marker', { hooksDir: mutateHook('marker', 'if [ -e "$pending_marker" ] || ', 'if ') });
  flag(markerMutant, 'atlas-stale');
  put(markerMutant, SOURCES[0], 'EDITED\n');
  git(markerMutant, 'add', SOURCES[0]);
  git(markerMutant, 'commit', '-qm', 'source edit');
  check('mutant: a retry that skips the check an earlier attempt failed is caught', git(markerMutant, 'commit', '-qm', 'source edit').status === 0, 'the retry was still refused');
  const openMutant = fixture('mutant-manifest-open', { hooksDir: mutateHook('manifest-open', '&& manifest_ok=1 || manifest_ok=0', '|| :; manifest_ok=1') });
  flag(openMutant, 'manifest-stale');
  put(openMutant, `${ATLAS_DIR}/sections/core.md`, '# core\n\nEdited.\n');
  git(openMutant, 'add', '-A');
  check('mutant: a hook that ignores a failing manifest check is caught', git(openMutant, 'commit', '-qm', 'edit a section').status === 0, 'the commit was still refused');

  // 9. Two PRs that each bump a plugin merge without a hand edit, and the files keep version parity.
  const ruleProblems = versionRuleProblems(driverScript);
  check('versions: the rule table resolves in plugin.json and marketplace.json alike', ruleProblems.length === 0, ruleProblems.join('; '));
  const refusalProblems = versionRefusalProblems(driverScript);
  check('versions: a change beyond version fields, or a doubtful version, stays a conflict', refusalProblems.length === 0, refusalProblems.join('; '));
  const putVersions = (repo, pa, pb) => {
    put(repo, VERSION_PATH, fileText(pluginDoc(pa)));
    put(repo, 'plugins/pb/.claude-plugin/plugin.json', fileText({ ...pluginDoc(pb), name: 'pb' }));
    put(repo, MARKET_PATH, fileText(marketDoc({ pa, pb })));
  };
  // Branch right and left from one base, each with its own plugin versions, and merge right into left.
  const versionMerge = (name, options, base, right, left) => {
    const repo = fixture(name, options);
    putVersions(repo, ...base);
    commit(repo, 'plugins');
    git(repo, 'checkout', '-qb', 'right');
    putVersions(repo, ...right);
    commit(repo, 'right');
    git(repo, 'checkout', '-q', 'main');
    git(repo, 'checkout', '-qb', 'left');
    putVersions(repo, ...left);
    commit(repo, 'left');
    return { repo, merge: git(repo, 'merge', '--no-edit', 'right') };
  };
  const verRun = versionMerge('versions', {}, ['2.69.0', '1.0.0'], ['2.69.1', '1.1.0'], ['2.70.0', '1.0.0']);
  const mergedPa = JSON.parse(read(verRun.repo, VERSION_PATH)).version;
  const mergedPb = JSON.parse(read(verRun.repo, 'plugins/pb/.claude-plugin/plugin.json')).version;
  const mergedMarket = Object.fromEntries(JSON.parse(read(verRun.repo, MARKET_PATH)).plugins.map((entry) => [entry.name, entry.version]));
  check('versions: a git merge of two bumps ends clean, with the minor-vs-patch result', verRun.merge.status === 0 && !unmerged(verRun.repo).length && mergedPa === '2.70.1' && mergedPb === '1.1.0', `${verRun.merge.status} ${mergedPa} ${mergedPb} ${verRun.merge.out.slice(-200)}`);
  check('versions: each marketplace entry matches its plugin.json after the merge', mergedMarket.pa === mergedPa && mergedMarket.pb === mergedPb, JSON.stringify(mergedMarket));
  const verControl = versionMerge('versions-control', { install: false }, ['2.69.0', '1.0.0'], ['2.69.1', '1.1.0'], ['2.70.0', '1.0.0']);
  check('versions: control, without the driver the same merge conflicts', verControl.merge.status !== 0 && unmerged(verControl.repo).includes(VERSION_PATH), unmerged(verControl.repo).join());

  // 10. Driver mutants. Each broken driver must fail the scenario that guards it, or the eval proves nothing.
  const mutate = (name, from, to) => {
    const dir = join(work, `mutant-${name}`);
    mkdirSync(dir, { recursive: true });
    for (const file of SCRIPTS) cpSync(join(ROOT, 'scripts', file), join(dir, file));
    const source = readFileSync(join(dir, 'derived-merge.mjs'), 'utf8');
    if (!source.includes(from)) throw new Error(`mutant ${name}: anchor not found, the eval is stale`);
    writeFileSync(join(dir, 'derived-merge.mjs'), source.replace(from, () => to));
    return dir;
  };
  // Mutant A: regeneration reports success without running any generator.
  const noRegen = fixture('mutant-no-regen', { scriptsDir: mutate('no-regen', 'spawnSync(process.execPath, [join(SCRIPTS, tool), ...args]', "spawnSync(process.execPath, ['-e', '0', ...args]") });
  diverge(noRegen);
  check('mutant: a regeneration that runs no generator is caught', mergeIsCleanAndFresh(noRegen).length > 0, 'the merged output passed as fresh');
  // Mutant B: a failed regeneration is ignored instead of restoring the conflict.
  const failOpen = fixture('mutant-fail-open', { scriptsDir: mutate('fail-open', 'if (!failures.length) {', 'if (!failures.length || true) {') });
  divergeBroken(failOpen);
  check('mutant: a fail-open regeneration is caught', failureStaysClosed(failOpen).length > 0, 'the failure scenario passed against a driver that ignores a failed regeneration');
  // Mutant C: the 2.40.0 registration, a path relative to the checkout that ran install.
  const relativeDriver = adopterMerge(mutate('relative-driver', '`node ${quote(forward(driverScript(root, scriptsDir)))} ${DRIVER_ARGS}`', '`node ${forward(relative(root, driverScript(root, scriptsDir)))} ${DRIVER_ARGS}`'));
  check('mutant: a relative driver path fails the nested-worktree merge', relativeDriver.merge.status !== 0 || unmerged(relativeDriver.tree).length > 0, relativeDriver.merge.out.slice(-200));
  // Mutant D: check trusts the registered value without looking for the file.
  const blindCheck = adopterMerge(mutate('blind-check', 'if (!existsSync(script)) return', 'if (false) return'));
  git(blindCheck.repo, 'config', '--local', 'merge.code-ops-derived.driver', `node "${join(work, 'gone', 'derived-merge.mjs').split('\\').join('/')}" driver %O %A %B %P`);
  check('mutant: a check that skips the existence test is caught', node(blindCheck.tree, join(blindCheck.cache, 'derived-merge.mjs'), 'check').status === 0, 'check still failed on a missing script');
  // Mutant E: the lower side no longer sets the bump level.
  const wrongLevel = mutate('wrong-level', 'const lower = compareVersions(o, t) <= 0 ? o : t;', 'const lower = compareVersions(o, t) >= 0 ? o : t;');
  check('mutant: a bump level taken from the higher side is caught', versionRuleProblems(join(wrongLevel, 'derived-merge.mjs')).length > 0, 'the rule table passed');
  // Mutant F: a changed field other than a version no longer forces the text merge.
  const looseRest = mutate('loose-rest', 'if (JSON.stringify(b.rest) !== JSON.stringify(o.rest) || JSON.stringify(b.rest) !== JSON.stringify(t.rest)) return false;', '');
  check('mutant: a driver that ignores non-version fields is caught', versionRefusalProblems(join(looseRest, 'derived-merge.mjs')).length > 0, 'the refusal cases passed');
  // Mutant G: a version below the base is accepted.
  const lowVersion = mutate('low-version', 'compareVersions(o, b) <= 0 || compareVersions(t, b) <= 0', 'false');
  check('mutant: a driver that accepts a version below the base is caught', versionRefusalProblems(join(lowVersion, 'derived-merge.mjs')).length > 0, 'the refusal cases passed');
  // Mutant H: install keeps the retired attribute lines. Case 2c must catch it.
  const keepRetired = fixture('mutant-keep-retired', { install: false, scriptsDir: mutate('keep-retired', '.filter((line) => !RETIRED_ATTRIBUTES.includes(line.trim()))', '') });
  put(keepRetired, '.gitattributes', `${read(keepRetired, '.gitattributes')}${RETIRED_ATTRIBUTES.join('\n')}\n`);
  node(keepRetired, 'scripts/derived-merge.mjs', 'install');
  check('mutant: an install that keeps the retired lines is caught by check', node(keepRetired, 'scripts/derived-merge.mjs', 'check').status === 1, 'check passed with retired lines present');

  // 11. A generator that never answers. The driver runs inside a git command, so a hung tool must read as a
  // failed regeneration (the conflict stays, nothing commits) and must not hang the merge. The copy has its
  // 300-second tool limit cut to one second, and the repository's renderer becomes a stub that ends itself
  // after 20 seconds with exit 0: a driver that lost its bound would regenerate "successfully" and fail the
  // case instead of hanging the eval. The branches are built with the real stub first. The merge has its
  // own 60-second limit.
  const slow = fixture('tool-timeout', { scriptsDir: mutate('tool-timeout', 'const TOOL_MS = 300_000;', 'const TOOL_MS = 1_000;') });
  diverge(slow);
  put(slow, 'scripts/build-codex-marketplace.mjs', 'setTimeout(() => process.exit(0), 20000);\n');
  const slowHead = git(slow, 'rev-parse', 'HEAD').out;
  const slowStart = Date.now();
  const slowMerge = spawnSync('git', ['-c', 'core.autocrlf=false', '-c', 'user.email=eval@example.com', '-c', 'user.name=Eval', 'merge', '--no-edit', 'right'], { cwd: slow, encoding: 'utf8', timeout: 60_000, killSignal: 'SIGKILL' });
  const slowOut = `${slowMerge.stdout || ''}${slowMerge.stderr || ''}`.trim();
  const slowProblems = [];
  if (slowMerge.status === 0) slowProblems.push('the merge completed');
  if (git(slow, 'rev-parse', 'HEAD').out !== slowHead) slowProblems.push('HEAD moved');
  if (!unmerged(slow).includes(OUT)) slowProblems.push(`${OUT} is not conflicted in the index (unmerged: ${unmerged(slow).join() || 'none'})`);
  if (!/regeneration failed/.test(slowOut) || !/build-codex-marketplace\.mjs did not finish within 1 seconds/.test(slowOut)) slowProblems.push(`the message lacks the cause: ${slowOut.slice(-240)}`);
  check('tool timeout: a generator that outlasts its limit leaves the conflict, commits nothing, and names the limit', slowProblems.length === 0, slowProblems.join('; '));
  check('tool timeout: the hung generator is cut at the limit, not at its own end', Date.now() - slowStart < 15_000, `${Date.now() - slowStart} ms`);
} finally {
  rmSync(work, { recursive: true, force: true });
}

if (fails.length) {
  console.error(`\n${fails.length} merge-driver check(s) failed:`);
  for (const failure of fails) console.error(`  - ${failure}`);
  process.exit(1);
}
console.log('\nOK merge-driver eval');
