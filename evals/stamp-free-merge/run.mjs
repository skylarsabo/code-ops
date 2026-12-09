#!/usr/bin/env node
// Acceptance eval for the stamp-free documentation design: no tracked file stores a value that
// depends on the merged tree, so branches merge without a custom merge driver and the
// documentation gates pass on the merged tree with no extra commit.
//
// It builds a scratch repository in the OS temp folder with no merge driver, no attributes file,
// and an empty hooks folder. The repository holds a small hub: a documentation manifest whose
// domains cover src/**, and a version 2 atlas with one section scoped to src whose prose cites two
// lines in two source files. Then it asserts:
//   1. Two branches from one base that edit different files in that scope each pass
//      `docs-manifest.mjs check` and `atlas-check.mjs check --gate` alone.
//   2. A plain `git merge` of the two is conflict-free, and so are three squash merges in sequence,
//      each from a branch cut at the original base.
//   3. Both gates pass on every merged tree with no extra commit, and the gates write nothing.
//   4. Negative control: rewriting a cited line without touching the prose fails the atlas gate,
//      and a committed edit to the prose file passes it again.
//   5. Neither tracked manifest holds a digest or stamp field at any point.
//
//   node evals/stamp-free-merge/run.mjs   (exit 0 = pass)

import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { tally, trimmed } from '../harness.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = resolve(HERE, '..', '..');
const DOCS_MANIFEST = join(REPO, 'scripts', 'docs-manifest.mjs');
const ATLAS_CHECK = join(REPO, 'scripts', 'atlas-check.mjs');

const { fails, check } = tally(trimmed(400));

// A hook or integrate-branch may run this eval with git's repository variables set. Left in place
// they would point the scratch checkouts, merges, and commits at the real repository.
const ENV = { ...process.env };
for (const key of ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE', 'GIT_OBJECT_DIRECTORY', 'GIT_ALTERNATE_OBJECT_DIRECTORIES',
  'GIT_COMMON_DIR', 'GIT_PREFIX', 'GIT_NAMESPACE', 'GIT_CEILING_DIRECTORIES', 'GIT_DISCOVERY_ACROSS_FILESYSTEM']) delete ENV[key];

const work = mkdtempSync(join(tmpdir(), 'stamp-free-merge-'));
const root = join(work, 'repo');
const HUB = 'project-docs';
const ATLAS = join(root, HUB, '98 System', 'Atlas');
const MANIFESTS = [`${HUB}/98 System/DOCS_MANIFEST.json`, `${HUB}/98 System/Atlas/MANIFEST.json`];
// The required domain ids of the documentation manifest (the same list evals/docs-manifest uses).
const DOMAINS = ['architecture', 'contracts', 'data-model', 'engineering-standards', 'api-reference', 'ci-delivery', 'infrastructure', 'observability', 'design-system', 'guides', 'atlas'];

function gitRaw(args) {
  try { return { status: 0, out: execFileSync('git', args, { cwd: root, env: ENV, encoding: 'utf8', timeout: 30000, stdio: ['ignore', 'pipe', 'pipe'] }) }; }
  catch (e) { return { status: e.status ?? 1, out: (e.stdout || '') + (e.stderr || '') }; }
}
function git(args) {
  const r = gitRaw(args);
  if (r.status !== 0) throw new Error(`git ${args.join(' ')} failed: ${r.out.trim()}`);
  return r.out;
}
function runNode(script, args) {
  try { return { status: 0, out: execFileSync(process.execPath, [script, ...args], { cwd: root, env: ENV, encoding: 'utf8', timeout: 120000, stdio: ['ignore', 'pipe', 'pipe'] }) }; }
  catch (e) { return { status: e.status ?? 1, out: (e.stdout || '') + (e.stderr || '') }; }
}
function put(rel, text) {
  const abs = join(root, rel);
  mkdirSync(dirname(abs), { recursive: true });
  writeFileSync(abs, text);
}
function commit(msg) {
  git(['add', '-A']);
  git(['commit', '-q', '-m', msg]);
}

const docsGate = () => runNode(DOCS_MANIFEST, ['check', '--root', root]);
const atlasGate = () => runNode(ATLAS_CHECK, ['check', '--atlas', ATLAS, '--root', root, '--gate']);
const RETIRED_FIELD_RE = /digest|stamp|verified|claims/i;

// Runs both gates on the current tree and asserts (3) and (5): both pass, the tree stays clean,
// and the manifests hold no merge-dependent field.
function gatesPass(label) {
  const docs = docsGate();
  check(`${label}: docs-manifest.mjs check passes`, docs.status === 0, docs.out);
  const atlas = atlasGate();
  check(`${label}: atlas-check.mjs check --gate passes`, atlas.status === 0 && /ok\s+FRESH\s+core\b/.test(atlas.out), atlas.out);
  const status = git(['status', '--porcelain', '--untracked-files=all']);
  check(`${label}: the gates write nothing (git status --porcelain is empty)`, status === '', status);
  manifestsClean(label);
  return atlas.out;
}
function manifestsClean(label) {
  const offenders = MANIFESTS.filter((rel) => RETIRED_FIELD_RE.test(readFileSync(join(root, rel), 'utf8')));
  check(`${label}: neither manifest holds a digest or stamp field`, offenders.length === 0 && !existsSync(join(root, HUB, '98 System', 'Digests')), offenders.join(', '));
}
function noConflict(label, r) {
  const unmerged = git(['ls-files', '-u']);
  check(`${label}: conflict-free`, r.status === 0 && unmerged === '' && !/CONFLICT/.test(r.out), r.out + unmerged);
}

try {
  // ------------------------------------------------------------ the base
  mkdirSync(root, { recursive: true });
  // -c init.defaultBranch keeps the hint quiet without needing a git >= 2.28 `-b` flag.
  git(['-c', 'init.defaultBranch=main', 'init', '-q']);
  // Local identity: CI runners have no global user.name/user.email.
  git(['config', 'user.name', 'Stamp Free Eval']);
  git(['config', 'user.email', 'stamp-free-eval@example.invalid']);
  git(['config', 'commit.gpgsign', 'false']);
  git(['config', 'core.autocrlf', 'false']);
  // An empty hooks folder outside the work tree, so no hook of this machine runs or repairs a file.
  const hooks = join(work, 'no-hooks');
  mkdirSync(hooks);
  git(['config', 'core.hooksPath', hooks]);

  put('src/a.mjs', 'export const a = 1;\nexport const alpha = "cited alpha line";\nexport const a2 = 2;\n');
  put('src/b.mjs', 'export const b = 1;\nexport const b2 = 2;\nexport const beta = "cited beta line";\n');
  for (const id of DOMAINS) put(`${HUB}/40 Engineering/${id}.md`, `# ${id}\n`);
  put(MANIFESTS[0], `${JSON.stringify({
    version: 1,
    hub: HUB,
    domains: DOMAINS.map((id) => ({ id, path: `40 Engineering/${id}.md`, status: 'current', sources: ['src/**'] })),
  }, null, 2)}\n`);
  put(MANIFESTS[1], `${JSON.stringify({ version: 2, sections: [{ slug: 'core', file: 'sections/core.md', scope: ['src'] }] }, null, 2)}\n`);
  const prose = '# Core\n\nThe alpha value lives at `src/a.mjs:2` and the beta value at `src/b.mjs:3`.\n';
  put(`${HUB}/98 System/Atlas/sections/core.md`, prose);
  commit('base');
  const base = git(['rev-parse', 'HEAD']).trim();

  // No merge driver can apply: nothing assigns a merge attribute to either manifest.
  const attrs = git(['check-attr', 'merge', '--', ...MANIFESTS]);
  check('setup: no merge attribute applies to either manifest', attrs.split('\n').filter(Boolean).every((l) => l.endsWith(': merge: unspecified')), attrs);
  check('setup: the repository has no .gitattributes', !existsSync(join(root, '.gitattributes')));
  const baseAtlas = gatesPass('base');
  check('base: the section reads both citations fresh', /citations: 2 fresh, 0 moved, 0 drifted, 0 gone/.test(baseAtlas), baseAtlas);

  // ------------------------------------------------------------ (1) two branches, each alone
  // Each branch appends to a different file in the section scope and the domain source set.
  const branch = (name, edit) => {
    git(['checkout', '-q', '-b', name, base]);
    edit();
    commit(name);
    gatesPass(`branch ${name} alone`);
  };
  branch('edit-a', () => put('src/a.mjs', `${readFileSync(join(root, 'src/a.mjs'), 'utf8')}export const a3 = 3;\n`));
  branch('edit-b', () => put('src/b.mjs', `${readFileSync(join(root, 'src/b.mjs'), 'utf8')}export const b3 = 3;\n`));
  // A third branch edits the prose too: it adds a file in scope and cites it.
  branch('edit-c', () => {
    put('src/c.mjs', 'export const gamma = "cited gamma line";\n');
    put(`${HUB}/98 System/Atlas/sections/core.md`, `${prose}The gamma value lives at \`src/c.mjs:1\`.\n`);
  });

  // ------------------------------------------------------------ (2, 3) plain three-way merge
  git(['checkout', '-q', '-b', 'merged', 'edit-a']);
  const merge = gitRaw(['merge', '--no-edit', 'edit-b']);
  noConflict('plain merge of edit-a and edit-b', merge);
  const parents = git(['rev-list', '--parents', '-n', '1', 'HEAD']).trim().split(' ');
  check('plain merge: HEAD is a two-parent merge commit', parents.length === 3, parents.join(' '));
  gatesPass('plain merge');

  // ------------------------------------------------------------ (2, 3) three squash merges in sequence
  git(['checkout', '-q', '-b', 'squashed', base]);
  for (const name of ['edit-a', 'edit-b', 'edit-c']) {
    const squash = gitRaw(['merge', '--squash', name]);
    noConflict(`squash merge of ${name}`, squash);
    git(['commit', '-q', '-m', `squash ${name}`]);
    gatesPass(`after squash of ${name}`);
  }
  const finalAtlas = atlasGate().out;
  check('squash sequence: the merged prose reads all three citations fresh', /citations: 3 fresh, 0 moved, 0 drifted, 0 gone/.test(finalAtlas), finalAtlas);

  // ------------------------------------------------------------ (4) negative control
  // The rewritten text appears nowhere else in the file, so it reads drifted, not moved.
  git(['checkout', '-q', '-b', 'rewrite-cited', 'squashed']);
  put('src/a.mjs', readFileSync(join(root, 'src/a.mjs'), 'utf8').replace('"cited alpha line"', '"rewritten alpha line"'));
  commit('rewrite a cited line');
  const drifted = atlasGate();
  check('negative control: a rewritten cited line fails the atlas gate', drifted.status === 1 && /!!\s+STALE\s+core\b/.test(drifted.out), drifted.out);
  check('negative control: the report names the drifted citation', /!!\s+DRIFTED\s+src\/a\.mjs:2\b/.test(drifted.out), drifted.out);
  check('negative control: the documentation manifest check still passes', docsGate().status === 0);
  manifestsClean('negative control');
  const proseFile = `${HUB}/98 System/Atlas/sections/core.md`;
  put(proseFile, readFileSync(join(root, proseFile), 'utf8').replace('The alpha value', 'The rewritten alpha value'));
  commit('re-verify the core section');
  gatesPass('negative control after the prose edit');
} catch (e) {
  check('the eval ran to completion', false, e.stack || e.message);
} finally {
  try { rmSync(work, { recursive: true, force: true, maxRetries: 3 }); } catch { /* windows file locks: scratch dir, harmless */ }
}

if (fails.length) {
  console.error(`\nFAIL - ${fails.length} stamp-free merge check(s) failed:`);
  for (const f of fails) console.error('  x ' + f);
  process.exit(1);
}
console.log('\nOK - all stamp-free merge checks passed.');
