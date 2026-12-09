#!/usr/bin/env node
// Regression eval for scripts/atlas-check.mjs — pins every subcommand against real git
// repos built at runtime (git init + commits in temp dirs; evals/register-staleness/run.mjs
// is the precedent for git-backed evals).
//
// Covered: init scaffolds a version 2 manifest and refuses to overwrite; the citation verdicts
// fresh, moved, drifted, and gone against the baseline (the commit that last changed the prose
// file), including a line that never existed at the baseline; the working-tree baseline for an
// edited, staged, or untracked prose file; the baseline after a merge commit and after a squash;
// scope age as an advisory that never changes an exit code; a version 1 manifest loading with its
// stamp fields ignored and one advisory naming `migrate`; a version 2 manifest with a stamp field
// failing; `migrate` (style kept, idempotent, repairs a version 2 manifest with retired fields);
// `stamp` exiting 2; the shallow-history failure under --gate, the --shallow-ok existence-only
// pass and its `gone` failure, and --shallow-ok changing nothing in a full clone; --claims-gate as
// an alias of --gate; CRLF worktrees; cited line text never printed. Plus the rules that did not
// change: unmapped advisories, the coverage rule, dead scopes and dead entries (with the
// atlas-only diagnosis), scope mismatches, malformed manifests, a missing prose file reading
// STALE, add, inbox, retarget, the uncited-comparison advisory, scope suggestions, `-z` listings,
// the git-process budget, the atlas-at-the-root's-parent edge, and usage errors.
//
//   node evals/atlas-check/run.mjs   (exit 0 = pass)

import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, rmSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import { join, resolve, dirname } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { tally, trimmed } from '../harness.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = resolve(HERE, '..', '..');
const SCRIPT = join(REPO, 'scripts', 'atlas-check.mjs');

const { fails, check } = tally(trimmed(400));

const runScript = (script, args, cwd, env) => {
  try {
    const stdout = execFileSync(process.execPath, [script, ...args], { encoding: 'utf8', timeout: 120000, cwd: cwd ?? REPO, env: env ?? process.env, stdio: ['ignore', 'pipe', 'pipe'] });
    return { status: 0, out: stdout };
  } catch (e) {
    return { status: e.status ?? 1, out: (e.stdout || '') + (e.stderr || '') };
  }
};
const run = (args, cwd, env) => runScript(SCRIPT, args, cwd, env);

// ---- scratch git repos ------------------------------------------------------
const cleanupDirs = [];
const g = (cwd, args) => execFileSync('git', args, { cwd, encoding: 'utf8', timeout: 30000, stdio: ['ignore', 'pipe', 'pipe'] });

function identity(dir) {
  // Local identity: CI runners have no global user.name/user.email, so commits would fail.
  g(dir, ['config', 'user.name', 'Atlas Eval']);
  g(dir, ['config', 'user.email', 'atlas-eval@example.invalid']);
  g(dir, ['config', 'commit.gpgsign', 'false']);
  // A fixture writes LF and some cases write CRLF on purpose; no conversion either way.
  g(dir, ['config', 'core.autocrlf', 'false']);
}
function newRepo(tag) {
  const dir = mkdtempSync(join(tmpdir(), `atlas-${tag}-`));
  cleanupDirs.push(dir);
  // -c init.defaultBranch keeps the hint quiet without needing a git >= 2.28 `-b` flag.
  g(dir, ['-c', 'init.defaultBranch=main', 'init', '-q']);
  identity(dir);
  return dir;
}
function put(dir, rel, text) {
  const abs = join(dir, rel);
  mkdirSync(dirname(abs), { recursive: true });
  writeFileSync(abs, text);
}
function commit(dir, msg, paths) {
  g(dir, paths ? ['add', '--', ...paths] : ['add', '-A']);
  g(dir, ['commit', '-q', '-m', msg]);
  return g(dir, ['rev-parse', 'HEAD']).trim();
}
const manifestPath = (dir) => join(dir, 'docs', 'atlas', 'MANIFEST.json');
const writeManifest = (dir, obj) => writeFileSync(manifestPath(dir), typeof obj === 'string' ? obj : JSON.stringify(obj, null, 2) + '\n');
const readManifest = (dir) => JSON.parse(readFileSync(manifestPath(dir), 'utf8'));
const short = (sha) => sha.slice(0, 7);
const verdictLines = (out, slug) => out.split(/\r?\n/).filter((l) => new RegExp(`^\\s*(?:ok|!!)\\s+(?:FRESH|STALE)\\s+${slug}\\b`).test(l));

// A repo with `files`, an atlas at docs/atlas holding `sections` ({ slug, scope, prose, extra }),
// and one commit of all of it.
function fixture(tag, files, sections, version = 2) {
  const dir = newRepo(tag);
  for (const [rel, text] of Object.entries(files)) put(dir, rel, text);
  for (const s of sections) put(dir, `docs/atlas/sections/${s.slug}.md`, s.prose ?? `# ${s.slug}\n`);
  writeManifest(dir, { version, sections: sections.map(({ slug, scope, extra }) => ({ slug, file: `sections/${slug}.md`, scope, ...extra })) });
  const sha = commit(dir, 'fixture');
  return { dir, atlas: join(dir, 'docs', 'atlas'), sha };
}

try {
  // ============================================================ A. main repo
  const A = newRepo('main');
  put(A, 'src/app.js', 'export const app = 1;\nexport function boot() { return app; }\n');
  put(A, 'src/util.js', 'export const util = 1;\n');
  put(A, 'docs/guide.md', '# guide\n');
  put(A, 'tools/build.sh', 'echo build\n');
  put(A, 'README.md', '# repo\n');
  commit(A, 'initial');
  const atlasA = join(A, 'docs', 'atlas');

  // ---- a. init scaffolds ----------------------------------------------------
  const a = run(['init', '--atlas', atlasA]);
  check('a. init exits 0', a.status === 0, a.out);
  check('a. init writes a version 2 MANIFEST.json with an empty section list',
    existsSync(manifestPath(A)) && readFileSync(manifestPath(A), 'utf8') === '{\n  "version": 2,\n  "sections": []\n}\n',
    existsSync(manifestPath(A)) ? readFileSync(manifestPath(A), 'utf8') : '(no manifest)');
  check('a. init writes INBOX.md', existsSync(join(atlasA, 'INBOX.md')), a.out);
  check('a. init creates sections/', existsSync(join(atlasA, 'sections')), a.out);

  // ---- b. init refuses to overwrite an existing manifest --------------------
  const b = run(['init', '--atlas', atlasA]);
  check('b. re-running init exits 1', b.status === 1, b.out);
  check('b. it says it refuses to overwrite', /refusing to overwrite an existing atlas/.test(b.out), b.out);

  run(['add', '--atlas', atlasA, '--section', 'core', '--scope', 'src/**']);
  run(['add', '--atlas', atlasA, '--section', 'documentation', '--scope', 'docs/guide.md']);
  check('b. add writes slug, file, and scope and no stamp field',
    JSON.stringify(readManifest(A).sections) === JSON.stringify([
      { slug: 'core', file: 'sections/core.md', scope: ['src/**'] },
      { slug: 'documentation', file: 'sections/documentation.md', scope: ['docs/guide.md'] }]), readFileSync(manifestPath(A), 'utf8'));
  const coreProse = '# Core\n\nCharter: the src tree.\n\nBoot resolves the module constant, at src/app.js:2.\n'
    + 'The sibling constant is deliberately separate, at src/util.js:1.\n';
  put(A, 'docs/atlas/sections/core.md', coreProse);
  const c1 = commit(A, 'atlas');

  // ---- c. FRESH against the commit that last changed the prose ---------------
  const c = run(['check', '--atlas', atlasA]);
  check('c. check exits 0 on a fresh atlas', c.status === 0, c.out);
  check('c. core is FRESH against the prose commit',
    new RegExp(`ok\\s+FRESH\\s+core\\s+\\(baseline ${short(c1)}; 2 citation\\(s\\); scope: src/\\*\\*\\)`).test(c.out), c.out);
  check('c. documentation is FRESH', /ok\s+FRESH\s+documentation\b/.test(c.out), c.out);
  check('c. every citation reads fresh', /citations: 2 fresh, 0 moved, 0 drifted, 0 gone/.test(c.out), c.out);
  check('c. a section that cites nothing reports `citations: none`', /citations: none/.test(c.out), c.out);
  check('c. summary counts 2 sections, 0 stale', /2 section\(s\), 0 stale, 2 unmapped\./.test(c.out), c.out);
  check('c. the summary counts the citations', /2 citation\(s\), 0 drifted or gone\./.test(c.out), c.out);
  check('c. the report names HEAD', /# atlas .*\(HEAD [0-9a-f]{7}\)/.test(c.out), c.out);
  check('c. a version 2 manifest prints no migrate advisory', !/migrate/.test(c.out), c.out);
  // The runs above execute with cwd = this repo, so an identical result here proves the repo
  // root is derived from the atlas dir's own git toplevel, not from the caller's cwd.
  const cRoot = run(['check', '--atlas', atlasA, '--root', A]);
  check('c. an explicit --root gives the same report as the derived one', cRoot.status === 0 && cRoot.out === c.out, cRoot.out);

  // ---- d. unmapped top-level paths are advisories, exit still 0 -------------
  check('d. an unmapped top-level DIR is advised', /advisory: unmapped top-level path 'tools'/.test(c.out), c.out);
  check('d. an unmapped top-level FILE is advised', /advisory: unmapped top-level path 'README\.md'/.test(c.out), c.out);
  check('d. a mapped top-level path is NOT advised', !/unmapped top-level path 'src'/.test(c.out) && !/unmapped top-level path 'docs'/.test(c.out), c.out);
  check('d. the advisory calls itself a scoping todo, not a trust violation', /scoping todo, not a trust violation/.test(c.out), c.out);

  // ---- e. --gate does NOT fail on unmapped-only ----------------------------
  const e = run(['check', '--atlas', atlasA, '--gate']);
  check('e. --gate exits 0 when the only findings are unmapped advisories', e.status === 0, e.out);
  check('e. --gate still prints the unmapped advisory', /unmapped top-level path 'tools'/.test(e.out), e.out);

  // ---- f. scope age is advisory ---------------------------------------------
  put(A, 'src/util.js', 'export const util = 1;\nexport const more = 2;\n');
  commit(A, 'grow util', ['src/util.js']);
  const f = run(['check', '--atlas', atlasA, '--gate']);
  check('f. a commit in scope is counted as scope age',
    new RegExp(`scope age: 1 commit\\(s\\) changed the scope since ${short(c1)}`).test(f.out), f.out);
  check('f. scope age changes neither the verdict nor the --gate exit code', f.status === 0 && /ok\s+FRESH\s+core\b/.test(f.out), f.out);
  check('f. the untouched section has scope age 0', /scope age: 0 commit\(s\)/.test(f.out), f.out);

  // ---- g. moved: the text is elsewhere in the file --------------------------
  put(A, 'src/app.js', '// header\nexport const app = 1;\nexport function boot() { return app; }\n');
  commit(A, 'header', ['src/app.js']);
  const gm = run(['check', '--atlas', atlasA, '--gate']);
  check('g. a cited line pushed down is moved, and the section stays FRESH', gm.status === 0 && /ok\s+FRESH\s+core\b/.test(gm.out)
    && /citations: 1 fresh, 1 moved, 0 drifted, 0 gone/.test(gm.out), gm.out);
  check('g. the moved citation names the line that now holds the text',
    /^ {8}->  MOVED  src\/app\.js:2  — the cited text is now at line 3$/m.test(gm.out), gm.out);

  // ---- h. drifted: the file exists and the text is gone ---------------------
  put(A, 'src/app.js', '// header\nexport const app = 1;\nexport function boot(flag) { return flag ? app : 0; }\n');
  commit(A, 'boot flag', ['src/app.js']);
  const h = run(['check', '--atlas', atlasA]);
  check('h. a drifted citation makes the section STALE on one line',
    verdictLines(h.out, 'core').length === 1 && /!!\s+STALE\s+core\s+— 1 citation\(s\) drifted or gone since the prose was last changed/.test(h.out), h.out);
  check('h. the drifted citation is named with its file and line', /^ {8}!!  DRIFTED  src\/app\.js:2$/m.test(h.out), h.out);
  check('h. the fresh citation is not listed', !/src\/util\.js:1/.test(h.out), h.out);
  check('h. plain check is still exit 0', h.status === 0, h.out);
  const h2 = run(['check', '--atlas', atlasA, '--gate']);
  check('h. --gate exits 1 on a drifted citation, saying leads, not facts', h2.status === 1 && /leads, not facts/.test(h2.out), h2.out);
  check('h. --claims-gate gives the same result as --gate', run(['check', '--atlas', atlasA, '--claims-gate']).status === 1);

  // ---- i. gone: the file is gone ---------------------------------------------
  rmSync(join(A, 'src', 'util.js'));
  const i1 = run(['check', '--atlas', atlasA]);
  check('i. a deleted cited file is gone', /citations: 0 fresh, 0 moved, 1 drifted, 1 gone/.test(i1.out) && /!!  GONE  src\/util\.js:1/.test(i1.out), i1.out);

  // ---- j. the working tree is the baseline while the prose is uncommitted ---
  const fixedProse = '# Core\n\nCharter: the src tree.\n\nBoot takes a flag, at src/app.js:3.\n';
  put(A, 'docs/atlas/sections/core.md', fixedProse);
  const j1 = run(['check', '--atlas', atlasA, '--gate']);
  check('j. an edited, uncommitted prose file is checked against the working tree',
    j1.status === 0 && /ok\s+FRESH\s+core\s+\(baseline working tree; 1 citation\(s\)/.test(j1.out), j1.out);
  check('j. its scope age is 0', /scope age: 0 commit\(s\) \(the prose is newer than HEAD\)/.test(j1.out), j1.out);
  g(A, ['add', '--', 'docs/atlas/sections/core.md']);
  check('j. a staged prose file is still checked against the working tree',
    /ok\s+FRESH\s+core\s+\(baseline working tree/.test(run(['check', '--atlas', atlasA]).out));
  const c2 = commit(A, 're-verify core');
  const j2 = run(['check', '--atlas', atlasA, '--gate']);
  check('j. committing the prose moves the baseline to that commit',
    j2.status === 0 && new RegExp(`ok\\s+FRESH\\s+core\\s+\\(baseline ${short(c2)};`).test(j2.out), j2.out);

  // ---- k. a line that does not exist at the baseline is gone ---------------
  put(A, 'docs/atlas/sections/core.md', `${fixedProse}A wish, at src/app.js:9.\n`);
  commit(A, 'cite past the end');
  const k1 = run(['check', '--atlas', atlasA]);
  check('k. a cited line past the end of the baseline file is gone',
    /!!  GONE  src\/app\.js:9/.test(k1.out) && /!!\s+STALE\s+core\b/.test(k1.out), k1.out);
  put(A, 'docs/atlas/sections/core.md', fixedProse);
  commit(A, 'drop the wish');

  // ---- k2. a bare name or a path suffix resolves to its one tracked file ----
  put(A, 'docs/atlas/sections/core.md', `${fixedProse}Again by its bare name, at app.js:3.\n`);
  commit(A, 'cite by bare name');
  const k2 = run(['check', '--atlas', atlasA, '--gate']);
  check('k2. a bare filename with one tracked match reads fresh',
    k2.status === 0 && /citations: 2 fresh, 0 moved, 0 drifted, 0 gone/.test(k2.out), k2.out);
  put(A, 'lib/app.js', 'export const other = 1;\n');
  commit(A, 'a second app.js');
  const k3 = run(['check', '--atlas', atlasA, '--gate']);
  check('k2. a bare filename with two tracked matches is gone, never guessed',
    k3.status === 1 && /!!  GONE  app\.js:3/.test(k3.out), k3.out);
  rmSync(join(A, 'lib', 'app.js'));
  put(A, 'docs/atlas/sections/core.md', fixedProse);
  commit(A, 'drop the bare citation');

  // ---- l. untracked prose and inbox ----------------------------------------
  run(['add', '--atlas', atlasA, '--section', 'tools', '--scope', 'tools/**']);
  const l1 = run(['check', '--atlas', atlasA, '--gate']);
  check('l. a freshly added, untracked section is checked against the working tree and reads FRESH',
    l1.status === 0 && /ok\s+FRESH\s+tools\s+\(baseline working tree; 0 citation\(s\)/.test(l1.out), l1.out);
  const k = run(['inbox', '--atlas', atlasA, '--note', 'the retry loop in src/app.js is load-bearing']);
  check('l. inbox exits 0', k.status === 0, k.out);
  const inbox = readFileSync(join(atlasA, 'INBOX.md'), 'utf8');
  check('l. the entry is `- <YYYY-MM-DD> <short-sha>: <text>`',
    /^- \d{4}-\d{2}-\d{2} [0-9a-f]{7}: the retry loop in src\/app\.js is load-bearing$/m.test(inbox), inbox);
  run(['inbox', '--atlas', atlasA, '--note', 'second observation']);
  const inbox2 = readFileSync(join(atlasA, 'INBOX.md'), 'utf8');
  check('l. inbox is append-only (both entries present)', /: the retry loop/.test(inbox2) && /: second observation$/m.test(inbox2), inbox2);
  check('l. an empty note is refused (exit 2 — blank flag value)', run(['inbox', '--atlas', atlasA, '--note', '   ']).status === 2);
  const k4 = run(['inbox', '--atlas', atlasA, '--note', 'line one\nline two']);
  check('l. a multi-line note is refused (exit 1)', k4.status === 1 && /single line/.test(k4.out), k4.out);
  const r1 = run(['inbox', '--atlas', atlasA, '--note', '--gate is load-bearing in the closing phase']);
  check('l. a note starting with a flag-shaped token is accepted verbatim', r1.status === 0
    && /^- \d{4}-\d{2}-\d{2} [0-9a-f]{7}: --gate is load-bearing in the closing phase$/m.test(readFileSync(join(atlasA, 'INBOX.md'), 'utf8')), r1.out);
  // The exemption is scoped to --note: a flag-shaped value for a path flag is still refused, and
  // it must be a token cmdCheck does not strip positionally, or this proves nothing.
  const r2 = run(['check', '--atlas', '--root', 'x']);
  check('l. a flag-shaped value for a non-free-text flag is refused (exit 2)', r2.status === 2 && /--atlas needs a value/.test(r2.out), r2.out);

  // ============================================================ M. merge and squash baselines
  // A merge where only the side branch touched the prose: git's default history simplification
  // follows the side whose content the merge kept, so the baseline is the side commit.
  const MG = fixture('merge', { 'src/a.js': 'one\ntwo\n', 'src/b.js': 'bee\n' },
    [{ slug: 'core', scope: ['src/**'], prose: '# Core\n\nTwo is at src/a.js:2. Bee is at src/b.js:1.\n' }]);
  g(MG.dir, ['checkout', '-q', '-b', 'side']);
  put(MG.dir, 'docs/atlas/sections/core.md', '# Core\n\nTwo is at src/a.js:2. Bee is at src/b.js:1. Reworded.\n');
  const side = commit(MG.dir, 'side rewords the prose');
  g(MG.dir, ['checkout', '-q', 'main']);
  put(MG.dir, 'src/a.js', 'zero\none\ntwo\n');
  put(MG.dir, 'src/b.js', 'BEE\n');
  commit(MG.dir, 'main moves a and rewrites b');
  g(MG.dir, ['merge', '-q', '--no-ff', '--no-edit', 'side']);
  const mg = run(['check', '--atlas', MG.atlas]);
  check('m. after a merge the baseline is the side commit that last changed the prose',
    new RegExp(`STALE\\s+core\\b`).test(mg.out) && run(['check', '--atlas', MG.atlas]).out === mg.out
    && g(MG.dir, ['log', '-1', '--format=%H', '--', 'docs/atlas/sections/core.md']).trim() === side, mg.out);
  check('m. the tool reads the side commit as the baseline', new RegExp(`since ${short(side)}`).test(mg.out), mg.out);
  check('m. a line the other parent moved reads moved, one it rewrote reads drifted',
    /citations: 0 fresh, 1 moved, 1 drifted, 0 gone/.test(mg.out) && /MOVED  src\/a\.js:2/.test(mg.out) && /DRIFTED  src\/b\.js:1/.test(mg.out), mg.out);

  // A squash merge: the squash commit changes the prose, so it is the baseline.
  const SQ = fixture('squash', { 'src/a.js': 'one\ntwo\n' }, [{ slug: 'core', scope: ['src/**'], prose: '# Core\n\nTwo is at src/a.js:2.\n' }]);
  g(SQ.dir, ['checkout', '-q', '-b', 'feat']);
  put(SQ.dir, 'src/a.js', 'zero\none\ntwo\n');
  commit(SQ.dir, 'feat moves two');
  put(SQ.dir, 'docs/atlas/sections/core.md', '# Core\n\nTwo is at src/a.js:3.\n');
  commit(SQ.dir, 'feat re-cites two');
  g(SQ.dir, ['checkout', '-q', 'main']);
  g(SQ.dir, ['merge', '-q', '--squash', 'feat']);
  const squash = commit(SQ.dir, 'squash feat');
  g(SQ.dir, ['branch', '-q', '-D', 'feat']);
  const sq = run(['check', '--atlas', SQ.atlas, '--gate']);
  check('m. after a squash merge the baseline is the squash commit and the section is FRESH',
    sq.status === 0 && new RegExp(`ok\\s+FRESH\\s+core\\s+\\(baseline ${short(squash)};`).test(sq.out) && /citations: 1 fresh/.test(sq.out), sq.out);

  // ============================================================ N. CRLF and secrets
  const CR = fixture('crlf', { 'src/a.js': 'const a = 1;\nconst api_key = "sk-eval-0000-not-real";\n' },
    [{ slug: 'core', scope: ['src/**'], prose: '# Core\n\nA is at src/a.js:1. The key is read at src/a.js:2.\n' }]);
  put(CR.dir, 'src/a.js', 'const a = 1;\r\nconst api_key = "sk-eval-0000-not-real";\r\n');
  const cr1 = run(['check', '--atlas', CR.atlas, '--gate']);
  check('n. a CRLF worktree over an LF blob still reads fresh', cr1.status === 0 && /citations: 2 fresh/.test(cr1.out), cr1.out);
  put(CR.dir, 'src/a.js', 'const a = 1;\n');
  put(CR.dir, 'src/b.js', 'const api_key = "sk-eval-0000-not-real";\n');
  const cr2 = run(['check', '--atlas', CR.atlas]);
  check('n. a cited line whose text left the file is drifted, and its text is never printed', /DRIFTED  src\/a\.js:2/.test(cr2.out) && !/sk-eval/.test(cr2.out), cr2.out);

  // ============================================================ O. versions, migrate, stamp
  const V1 = fixture('v1', { 'src/a.js': 'a\n' }, [{ slug: 'one', scope: ['src/**'], prose: '# One\n\nA at src/a.js:1.\n',
    // Every one of these would have been malformed in version 1; now nothing reads them.
    extra: { verifiedAt: 'HEAD', verifiedDigest: 'not-a-digest', claims: [{ file: 'src/a.js', line: 0 }] } }], 1);
  const v1Text = JSON.stringify(readManifest(V1.dir), null, 4).replace(/\n/g, '\r\n') + '\r\n';
  writeManifest(V1.dir, v1Text);
  commit(V1.dir, 'restyle');
  const o1 = run(['check', '--atlas', V1.atlas, '--gate']);
  check('o. a version 1 manifest loads with its stamp fields ignored', o1.status === 0 && /ok\s+FRESH\s+one\b/.test(o1.out) && !/MALFORMED/.test(o1.out), o1.out);
  check('o. it prints one advisory line naming migrate',
    (o1.out.match(/^ {2}advisory: MANIFEST\.json is version 1 .*atlas-check\.mjs migrate/gm) ?? []).length === 1, o1.out);
  const o2 = run(['migrate', '--atlas', V1.atlas]);
  const migrated = readFileSync(manifestPath(V1.dir), 'utf8');
  check('o. migrate rewrites the manifest as version 2 without the stamp fields',
    o2.status === 0 && /migrated .* from version 1 to 2 \(1 section\(s\), 3 stamp field\(s\) removed\)/.test(o2.out)
    && JSON.stringify(JSON.parse(migrated)) === JSON.stringify({ version: 2, sections: [{ slug: 'one', file: 'sections/one.md', scope: ['src/**'] }] }), o2.out + migrated);
  check('o. migrate keeps the four-space CRLF style', /\r\n {4}"version": 2,/.test(migrated) && !/(?<!\r)\n/.test(migrated), JSON.stringify(migrated));
  const o3 = run(['migrate', '--atlas', V1.atlas]);
  check('o. a second migrate writes nothing', o3.status === 0 && /already version 2/.test(o3.out) && readFileSync(manifestPath(V1.dir), 'utf8') === migrated, o3.out);
  check('o. the migrated manifest checks with no advisory', !/advisory: MANIFEST/.test(run(['check', '--atlas', V1.atlas]).out));
  for (const key of ['verifiedAt', 'verifiedDigest', 'claims']) {
    const m = readManifest(V1.dir); m.sections[0][key] = key === 'claims' ? [] : 'x'; writeManifest(V1.dir, m);
    const r = run(['check', '--atlas', V1.atlas]);
    check(`o. a version 2 manifest with ${key} is MALFORMED and names migrate`,
      r.status === 1 && new RegExp(`!!\\s+MALFORMED\\s+sections\\[0\\]\\.${key} is retired in version 2 .*migrate`).test(r.out), r.out);
    const fix = run(['migrate', '--atlas', V1.atlas]);
    check(`o. migrate removes ${key} from a version 2 manifest`, fix.status === 0 && !(key in readManifest(V1.dir).sections[0]), fix.out);
  }
  writeManifest(V1.dir, { version: 1, sections: [{ slug: 'one', file: 'sections/one.md', scope: ['src/**'] }, { slug: 'one', file: 'sections/one.md', scope: ['src/**'] }] });
  const o4 = run(['migrate', '--atlas', V1.atlas]);
  check('o. migrate refuses a manifest malformed in another way', o4.status === 1 && /duplicated/.test(o4.out) && readManifest(V1.dir).version === 1, o4.out);
  const st = run(['stamp', '--atlas', V1.atlas, '--section', 'one']);
  check('o. stamp is retired: exit 2 and it says how a section is re-verified', st.status === 2 && /stamp is retired: a section is re-verified by editing its prose file/.test(st.out), st.out);
  check('o. stamp exits 2 with no arguments too', run(['stamp']).status === 2);

  // ============================================================ P. shallow history
  const SH = fixture('shallow', { 'src/a.js': 'one\ntwo\n' }, [{ slug: 'core', scope: ['src/**'], prose: '# Core\n\nTwo is at src/a.js:2.\n' }]);
  put(SH.dir, 'tools/x.sh', 'x\n');
  commit(SH.dir, 'unrelated');
  const clone = mkdtempSync(join(tmpdir(), 'atlas-shallow-clone-'));
  cleanupDirs.push(clone);
  g(clone, ['clone', '-q', '--config', 'core.autocrlf=false', '--depth', '1', pathToFileURL(SH.dir).href, 'c']);
  const shallowDir = join(clone, 'c');
  const shAtlas = join(shallowDir, 'docs', 'atlas');
  const p1 = run(['check', '--atlas', shAtlas, '--gate']);
  check('p. a shallow clone fails --gate naming full history and --shallow-ok',
    p1.status === 1 && /full history/.test(p1.out) && /--shallow-ok/.test(p1.out) && /!!\s+STALE\s+core\s+— history unavailable/.test(p1.out), p1.out);
  check('p. it never passes silently: no FRESH line', !/FRESH\s+core/.test(p1.out), p1.out);
  const p2 = run(['check', '--atlas', shAtlas, '--gate', '--shallow-ok']);
  check('p. --shallow-ok checks existence only and passes',
    p2.status === 0 && /ok\s+FRESH\s+core\s+\(history unavailable, text not compared;/.test(p2.out)
    && /1 section\(s\), 0 stale, .*1 without history \(text not compared\)\./.test(p2.out), p2.out);
  put(shallowDir, 'src/a.js', 'one\n');
  const p3 = run(['check', '--atlas', shAtlas, '--gate', '--shallow-ok']);
  check('p. under --shallow-ok a missing line is still gone and fails --gate',
    p3.status === 1 && /!!  GONE  src\/a\.js:2/.test(p3.out) && /!!\s+STALE\s+core\s+— .*\(history unavailable, text not compared\)$/m.test(p3.out)
    && /1 without history \(text not compared\)\./.test(p3.out), p3.out);
  check('p. without a shallow repository --shallow-ok changes nothing',
    run(['check', '--atlas', SH.atlas, '--shallow-ok']).out === run(['check', '--atlas', SH.atlas]).out);
  // A prose change inside the fetched depth is not a boundary, so its history reads normally.
  put(SH.dir, 'docs/atlas/sections/core.md', '# Core\n\nTwo is still at src/a.js:2.\n');
  const shHead = commit(SH.dir, 're-verify');
  g(clone, ['clone', '-q', '--config', 'core.autocrlf=false', '--depth', '2', pathToFileURL(SH.dir).href, 'd']);
  const p4 = run(['check', '--atlas', join(clone, 'd', 'docs', 'atlas'), '--gate']);
  check('p. a prose commit inside the fetched depth is a readable baseline',
    p4.status === 0 && new RegExp(`ok\\s+FRESH\\s+core\\s+\\(baseline ${short(shHead)};`).test(p4.out), p4.out);

  // ============================================================ B. coverage rule
  // A scope that matches NO tracked file may not launder its top-level segment as mapped:
  // `src/auth/**` covers segment `src` only when such a file actually exists.
  const B = fixture('coverage', { 'src/app.js': 'app\n', 'tools/x.js': 'x\n' }, [{ slug: 'auth', scope: ['src/auth/**'] }]);
  const bcov = run(['check', '--atlas', B.atlas]);
  check('q. a scope matching no tracked file leaves its top segment unmapped', /unmapped top-level path 'src'/.test(bcov.out), bcov.out);
  check('q. sibling top-level paths are unmapped too', /unmapped top-level path 'tools'/.test(bcov.out), bcov.out);
  check("q. the atlas's own tree is not swept at all (no 'docs' advisory)", !/unmapped top-level path 'docs'/.test(bcov.out), bcov.out);
  check('q. a scope matching nothing is a DEAD scope, reported STALE',
    /!!\s+STALE\s+auth\s+— scope matches no tracked file \(dead scope: a typo or a moved tree; re-scope it\)/.test(bcov.out), bcov.out);
  check('q. it is a per-section trust failure, exit 0 without --gate', /1 section\(s\), 1 stale, 2 unmapped\./.test(bcov.out) && bcov.status === 0 && !/MALFORMED/.test(bcov.out), bcov.out);
  check('q. --gate fails on a dead scope', run(['check', '--atlas', B.atlas, '--gate']).status === 1);
  put(B.dir, 'src/auth/token.js', 'token\n');
  commit(B.dir, 'add auth');
  const bcov2 = run(['check', '--atlas', B.atlas, '--gate']);
  check('q. once a tracked file matches the scope, its segment is mapped and the section FRESH',
    bcov2.status === 0 && !/unmapped top-level path 'src'/.test(bcov2.out) && /ok\s+FRESH\s+auth\b/.test(bcov2.out), bcov2.out);

  // ============================================================ C. malformed manifests
  const C = fixture('malformed', { 'src/a.js': 'a\n' }, [{ slug: 'one', scope: ['src/**'] }]);
  const good = { slug: 'one', file: 'sections/one.md', scope: ['src/**'] };
  const bad = [
    ['bad JSON', '{ "version": 2, "sections": [ '],
    ['unknown version', { version: 3, sections: [good] }],
    ['sections not an array', { version: 2, sections: {} }],
    ['non-kebab slug', { version: 2, sections: [{ ...good, slug: 'Not_Kebab' }] }],
    ['duplicate slugs', { version: 2, sections: [good, { ...good }] }],
    ['section file escaping the atlas dir', { version: 2, sections: [{ ...good, file: '../../src/a.js' }] }],
    ['empty scope', { version: 2, sections: [{ ...good, scope: [] }] }],
    ['pathspec magic in scope', { version: 2, sections: [{ ...good, scope: [':(exclude)src'] }] }],
    ['a version 2 stamp field', { version: 2, sections: [{ ...good, verifiedAt: 'a'.repeat(40) }] }],
  ];
  for (const [label, body] of bad) {
    writeManifest(C.dir, body);
    const r = run(['check', '--atlas', C.atlas]);
    check(`r. malformed manifest (${label}) exits 1 without --gate and reads MALFORMED`, r.status === 1 && /!!\s+MALFORMED/.test(r.out), r.out);
  }
  writeManifest(C.dir, { version: 2, sections: [{ ...good, file: 'sections/gone.md' }] });
  const mp = run(['check', '--atlas', C.atlas]);
  check('r. a missing prose file is STALE, not MALFORMED, and plain check exits 0',
    mp.status === 0 && /!!\s+STALE\s+one\s+— prose file 'sections\/gone\.md' is missing/.test(mp.out) && !/MALFORMED/.test(mp.out), mp.out);
  check('r. --gate fails on a missing prose file', run(['check', '--atlas', C.atlas, '--gate']).status === 1);
  writeManifest(C.dir, { version: 2, sections: [good] });
  check('r. the repaired manifest passes', /ok\s+FRESH\s+one\b/.test(run(['check', '--atlas', C.atlas, '--gate']).out));
  const missing = run(['check', '--atlas', join(C.dir, 'docs', 'no-atlas-here')]);
  check('r. a missing manifest exits 1 naming init', missing.status === 1 && /no MANIFEST\.json/.test(missing.out) && /init/.test(missing.out), missing.out);
  // A scope dead only because of the atlas exclusion names that cause rather than a typo — both
  // for a scope inside the atlas dir and for one a level up whose only tracked content is the atlas.
  writeManifest(C.dir, { version: 2, sections: [{ ...good, scope: ['docs/atlas/**'] }] });
  const ia = run(['check', '--atlas', C.atlas]);
  check('r. a scope inside the atlas dir names the exclusion as the cause',
    ia.status === 0 && /scope matches only the atlas directory/.test(ia.out) && !/a typo or a moved tree/.test(ia.out), ia.out);
  writeManifest(C.dir, { version: 2, sections: [{ ...good, scope: ['docs/**'] }] });
  const ia2 = run(['check', '--atlas', C.atlas]);
  check('r. a scope one level up whose only tracked content is the atlas also names the exclusion',
    ia2.status === 0 && /scope matches only the atlas directory/.test(ia2.out) && !/a typo or a moved tree/.test(ia2.out), ia2.out);
  writeManifest(C.dir, { version: 2, sections: [good] });

  // ============================================================ E. add
  const E = newRepo('add');
  put(E, 'src/a.js', 'a\n');
  put(E, 'lib/b.js', 'b\n');
  commit(E, 'init');
  const atlasE = join(E, 'docs', 'atlas');
  run(['init', '--atlas', atlasE]);
  const s1 = run(['add', '--atlas', atlasE, '--section', 'core', '--scope', 'src/**']);
  check('s. add exits 0', s1.status === 0, s1.out);
  const stub = existsSync(join(atlasE, 'sections', 'core.md')) ? readFileSync(join(atlasE, 'sections', 'core.md'), 'utf8') : '';
  check('s. add writes the section file with a title and a charter placeholder',
    /^# core$/m.test(stub) && /Charter:/.test(stub) && /deliberately leaves out/.test(stub), stub);
  const s3 = run(['add', '--atlas', atlasE, '--section', 'libs', '--scope', 'lib/**', '--scope', 'src/shared/**']);
  check('s. --scope is repeatable', s3.status === 0
    && JSON.stringify(readManifest(E).sections.find((s) => s.slug === 'libs').scope) === '["lib/**","src/shared/**"]', s3.out);
  const s4 = run(['add', '--atlas', atlasE, '--section', 'core', '--scope', 'src/**']);
  check('s. add refuses a duplicate slug (exit 1)', s4.status === 1 && /already exists/.test(s4.out) && readManifest(E).sections.length === 2, s4.out);
  const s5 = run(['add', '--atlas', atlasE, '--section', 'sneaky', '--scope', ':(exclude)src']);
  check('s. add refuses pathspec magic in --scope and writes nothing', s5.status === 1 && /pathspec magic/.test(s5.out)
    && readManifest(E).sections.length === 2 && !existsSync(join(atlasE, 'sections', 'sneaky.md')), s5.out);
  // A formatter may own the manifest's style; add keeps it.
  writeManifest(E, JSON.stringify(readManifest(E), null, 4).replace(/\n/g, '\r\n') + '\r\n');
  const s6 = run(['add', '--atlas', atlasE, '--section', 'more', '--scope', 'lib/b.js']);
  const restyled = readFileSync(manifestPath(E), 'utf8');
  check('s. add over a four-space CRLF manifest keeps that style', s6.status === 0 && /\r\n {4}"version": 2,/.test(restyled) && !/(?<!\r)\n/.test(restyled), JSON.stringify(restyled.slice(0, 160)));

  // ============================================================ F. the atlas is not its own scope
  // Atlas at docs/atlas, a section scoped `docs/**`: re-verifying the prose is not a change in scope.
  const F = fixture('selfinv', { 'docs/guide.md': '# guide\n' }, [{ slug: 'documentation', scope: ['docs/**'], prose: '# Docs\n\nTitle at docs/guide.md:1.\n' }]);
  put(F.dir, 'docs/atlas/sections/documentation.md', '# Docs\n\nThe title is at docs/guide.md:1.\n');
  const fProse = commit(F.dir, 'reword');
  put(F.dir, 'docs/atlas/INBOX.md', 'note\n');
  commit(F.dir, 'inbox');
  const fs1 = run(['check', '--atlas', F.atlas, '--gate']);
  check('t. a commit inside the atlas dir is not counted as scope age',
    fs1.status === 0 && new RegExp(`scope age: 0 commit\\(s\\) changed the scope since ${short(fProse)}`).test(fs1.out), fs1.out);
  put(F.dir, 'docs/guide.md', '# guide\n\nmore\n');
  commit(F.dir, 'guide');
  check('t. a real commit inside the scope is counted', /scope age: 1 commit\(s\)/.test(run(['check', '--atlas', F.atlas]).out));

  // ============================================================ I. atlas as the root's parent
  // relative() returns exactly '..' when the atlas dir IS the repo root's parent. That is outside
  // the repo, so no self-exclusion is needed or possible; handing git `:(exclude)..` makes it
  // bail out with a fatal. The prose lies outside the repo, so its baseline is the working tree.
  const P = mkdtempSync(join(tmpdir(), 'atlas-parent-'));
  cleanupDirs.push(P);
  const PR = join(P, 'repo');
  mkdirSync(PR, { recursive: true });
  g(PR, ['-c', 'init.defaultBranch=main', 'init', '-q']);
  identity(PR);
  put(PR, 'a.js', 'a\n');
  put(PR, 'src/b.js', 'b\n');
  commit(PR, 'init');
  put(P, 'sections/one.md', '# One\n\nB at src/b.js:1.\n');
  writeFileSync(join(P, 'MANIFEST.json'), JSON.stringify({ version: 2, sections: [{ slug: 'one', file: 'sections/one.md', scope: ['src/**'] }] }, null, 2) + '\n');
  const v1 = run(['check', '--atlas', P, '--root', PR]);
  check('u. an atlas dir at the repo root\'s parent runs without a git fatal', !/fatal:/.test(v1.out), v1.out);
  check('u. the section gets a real verdict against the working tree', v1.status === 0 && /ok\s+FRESH\s+one\s+\(baseline working tree; 1 citation/.test(v1.out), v1.out);
  check('u. the coverage sweep still runs (the root\'s own files are swept)', /unmapped top-level path 'a\.js'/.test(v1.out), v1.out);

  // ============================================================ W. whole paths
  // Whole dot-led and spaced paths must win over plausible suffix decoys, in both trees.
  const WP = fixture('whole-path', {
    '.github/workflows/build.yml': 'name: whole-dot\n', 'github/workflows/build.yml': 'name: whole-dot\n',
    'docs/My Folder/guide.md': '# Whole spaced path\n', 'Folder/guide.md': '# Whole spaced path\n',
  }, [{ slug: 'core', scope: ['.github/**', 'docs/My Folder/**'],
    prose: '# Core\n\nCharter: whole paths.\n\nDot is `.github/workflows/build.yml:1`. Spaced is `docs/My Folder/guide.md:1`.\n' }]);
  const wp1 = run(['check', '--atlas', WP.atlas, '--gate']);
  check('w. whole dot-led and spaced citations read fresh', wp1.status === 0 && /citations: 2 fresh/.test(wp1.out), wp1.out);
  put(WP.dir, '.github/workflows/build.yml', 'name: changed-dot\n');
  const wp2 = run(['check', '--atlas', WP.atlas, '--gate']);
  check('w. whole dot citation drift fails the gate', wp2.status === 1 && /DRIFTED  \.github\/workflows\/build\.yml:1/.test(wp2.out), wp2.out);
  put(WP.dir, '.github/workflows/build.yml', '\nname: whole-dot\n');
  put(WP.dir, 'docs/My Folder/guide.md', '\n# Whole spaced path\n');
  const wpProse = readFileSync(join(WP.atlas, 'sections', 'core.md'), 'utf8');
  const retargetWP = run(['retarget', '--atlas', WP.atlas]);
  const wholeProse = readFileSync(join(WP.atlas, 'sections', 'core.md'), 'utf8');
  check('w. retarget moves whole dot-led and spaced citations', retargetWP.status === 0
    && wholeProse.includes('.github/workflows/build.yml:2') && wholeProse.includes('docs/My Folder/guide.md:2'), retargetWP.out);
  put(WP.dir, 'docs/atlas/sections/core.md', wpProse);
  rmSync(join(WP.dir, 'docs/My Folder/guide.md'));
  const wp3 = run(['check', '--atlas', WP.atlas, '--gate']);
  check('w. a missing spaced literal never rebinds to an identical suffix decoy', wp3.status === 1 && /GONE  docs\/My Folder\/guide\.md:1/.test(wp3.out), wp3.out);
  rmSync(join(WP.dir, '.github/workflows/build.yml'));
  check('w. a missing whole dot path never rebinds to its suffix decoy', /GONE  \.github\/workflows\/build\.yml:1/.test(run(['check', '--atlas', WP.atlas]).out));

  // ============================================================ R. retarget
  // A moved citation is a line-number edit, not a judgment. retarget rewrites it and leaves a
  // deleted or repeated text for a person. It writes prose only.
  const RT = fixture('retarget', { 'src/app.js': 'export const app = 1;\nexport function boot() { return app; }\n' },
    [{ slug: 'core', scope: ['src/**'], prose: '# Core\n\nCharter: the src tree.\n\nBoot is src/app.js:2.\n' }]);
  const rtCommitted = readFileSync(join(RT.atlas, 'sections', 'core.md'), 'utf8');
  const rtManifest = readFileSync(manifestPath(RT.dir), 'utf8');
  put(RT.dir, 'src/app.js', 'export const app = 1;\nexport const extra = 2;\nexport function boot() { return app; }\n');
  const rtProse = () => readFileSync(join(RT.atlas, 'sections', 'core.md'), 'utf8');
  const rtDry = run(['retarget', '--atlas', RT.atlas, '--dry-run']);
  check('x. dry-run names the moved citation and writes nothing', rtDry.status === 0 && /src\/app\.js:2 -> 3/.test(rtDry.out) && rtProse() === rtCommitted, rtDry.out);
  const rt = run(['retarget', '--atlas', RT.atlas]);
  check('x. a unique move rewrites the citation', rt.status === 0 && /src\/app\.js:2 -> 3/.test(rt.out) && rtProse().includes('src/app.js:3') && !rtProse().includes('src/app.js:2'), rt.out);
  check('x. retarget does not touch the manifest', readFileSync(manifestPath(RT.dir), 'utf8') === rtManifest);
  const rtAgain = run(['retarget', '--atlas', RT.atlas]);
  check('x. a second run is a no-op once the prose cites the new line', rtAgain.status === 0 && /0 citation\(s\) moved/.test(rtAgain.out), rtAgain.out);
  put(RT.dir, 'docs/atlas/sections/core.md', rtCommitted);
  put(RT.dir, 'src/app.js', 'export const app = 1;\nexport const extra = 2;\nexport function start() { return app; }\n');
  const rtGone = run(['retarget', '--atlas', RT.atlas]);
  check('x. a deleted text stays for judgment and the prose is unchanged', rtGone.status === 1 && /anchor is not in the file/.test(rtGone.out) && rtProse() === rtCommitted, rtGone.out);
  put(RT.dir, 'src/app.js', 'export const moved = 0;\nexport const also = 1;\nexport function boot() { return app; }\nexport function boot() { return app; }\n');
  const rtMany = run(['retarget', '--atlas', RT.atlas]);
  check('x. a text on two lines stays for judgment', rtMany.status === 1 && /anchor is on 2 lines/.test(rtMany.out) && rtProse() === rtCommitted, rtMany.out);

  // ============================================================ AB. uncited comparison advisory
  // A sentence comparing two code sites is only checkable when both sides are cited. Advisory only.
  const UC = fixture('uncited', { 'src/a.js': 'export const a = 1;\n', 'src/b.js': 'export const b = 1;\n' }, [{ slug: 'core', scope: ['src/**'] }]);
  const ucProse = (body) => put(UC.dir, 'docs/atlas/sections/core.md', `# Core\n\nCharter: the src tree.\n\n${body}\n`);
  ucProse('The two guards are identical, at src/a.js:1.');
  const m1 = run(['check', '--atlas', UC.atlas]);
  check('ab. a comparison carrying one citation prints the advisory under its section',
    /!! uncited comparison: The two guards are identical, at src\/a\.js:1\./.test(m1.out), m1.out);
  check('ab. the summary line counts it', /1 uncited comparison\(s\)\./.test(m1.out), m1.out);
  check('ab. the advisory alone still passes --gate', run(['check', '--atlas', UC.atlas, '--gate']).status === 0);
  ucProse('The two guards are identical, at src/a.js:1 and src/b.js:1.');
  check('ab. the same sentence citing both sites prints nothing', !/uncited comparison/.test(run(['check', '--atlas', UC.atlas]).out));
  ucProse('The two copies ship byte-identical, at src/a.js:1.');
  check('ab. a byte-identical parity statement is not a comparison of two sites', !/uncited comparison/.test(run(['check', '--atlas', UC.atlas]).out));
  ucProse('```\nThe two guards are identical, at src/a.js:1.\n```');
  check('ab. a comparison cue inside a fenced block prints nothing', !/uncited comparison/.test(run(['check', '--atlas', UC.atlas]).out));

  // ============================================================ K. graph-derived scope suggestion
  const SC = fixture('scope-suggest', {
    'lib/core.js': 'export const core = 1;\n',
    'src/a.js': "import { core } from '../lib/core.js';\nexport const a = core;\n",
    'src/b.js': "import { core } from '../lib/core.js';\nexport const b = core;\n",
  }, [{ slug: 'core', scope: ['lib/**'] }]);
  const emptyIndex = mkdtempSync(join(tmpdir(), 'atlas-noindex-'));
  cleanupDirs.push(emptyIndex);
  const z1 = run(['scope', 'core', '--atlas', SC.atlas, '--suggest', '--root', SC.dir], SC.dir, { ...process.env, CODE_OPS_INDEX_DIR: emptyIndex });
  check('z. a missing symbol index exits 1 and says which command builds one', z1.status === 1 && /no symbol index/.test(z1.out) && /context-query\.mjs refresh/.test(z1.out), z1.out);
  const indexDir = mkdtempSync(join(tmpdir(), 'atlas-index-'));
  cleanupDirs.push(indexDir);
  const built = runScript(join(REPO, 'scripts', 'context-query.mjs'), ['refresh', '--root', SC.dir], SC.dir, { ...process.env, CODE_OPS_INDEX_DIR: indexDir });
  check('z. the symbol index builds over the fixture', built.status === 0, built.out);
  const z2 = run(['scope', 'core', '--atlas', SC.atlas, '--suggest', '--root', SC.dir], SC.dir, { ...process.env, CODE_OPS_INDEX_DIR: indexDir });
  check('z. both importing files are suggested as a pathspec list', z2.status === 0 && /--scope src\/a\.js --scope src\/b\.js/.test(z2.out), z2.out);
  check('z. a file already inside the scope is never suggested', !/--scope lib\/core\.js/.test(z2.out), z2.out);
  check('z. the suggestion writes nothing', readManifest(SC.dir).sections[0].scope.join(',') === 'lib/**');
  const z3 = run(['scope', 'not-a-section', '--atlas', SC.atlas, '--suggest', '--root', SC.dir], SC.dir, { ...process.env, CODE_OPS_INDEX_DIR: indexDir });
  check('z. an unknown slug exits 1 naming the known ones', z3.status === 1 && /unknown section slug: not-a-section/.test(z3.out), z3.out);
  check('z. scope without --suggest exits 2', run(['scope', 'core', '--atlas', SC.atlas], SC.dir).status === 2);
  check('z. scope without a slug exits 2', run(['scope', '--atlas', SC.atlas, '--suggest'], SC.dir).status === 2);

  // ============================================================ L. per-entry dead scope and scope mismatch
  const SP = newRepo('scope-precision');
  put(SP, 'src/a.js', 'a\n');
  put(SP, 'src/sub/c.js', 'c\n');
  put(SP, 'src/app/[industry]/page.js', 'p\n');
  put(SP, 'lib/b.js', 'b\n');
  commit(SP, 'init');
  const atlasSP = join(SP, 'docs', 'atlas');
  run(['init', '--atlas', atlasSP]);
  const spSection = (slug, scope) => { put(SP, `docs/atlas/sections/${slug}.md`, `# ${slug}\n`); return { slug, file: `sections/${slug}.md`, scope }; };
  const spWrite = (sections) => { writeManifest(SP, { version: 2, sections }); commit(SP, 'atlas'); };
  spWrite([spSection('legacy', ['src/a.js', 'nope/**', 'lib/**']), spSection('digest', ['lib/**', 'gone/**', 'docs/atlas/sections/**'])]);
  const ae1 = run(['check', '--atlas', atlasSP]);
  check('ae. one dead entry among live ones reads STALE, naming the section and the entry',
    verdictLines(ae1.out, 'legacy').length === 1
    && /!!\s+STALE\s+legacy\s+— scope entry 'nope\/\*\*' matches no tracked file \(dead entry: a typo or a moved tree; re-scope it\)/.test(ae1.out), ae1.out);
  check('ae. --gate exits non-zero on a dead entry', run(['check', '--atlas', atlasSP, '--gate']).status === 1);
  check('ae. two dead entries read STALE on exactly one verdict line, the atlas-only one diagnosed',
    verdictLines(ae1.out, 'digest').length === 1 && /scope entry 'gone\/\*\*' matches no tracked file/.test(verdictLines(ae1.out, 'digest')[0] ?? '')
    && /scope entry 'docs\/atlas\/sections\/\*\*' matches only the atlas directory \('docs\/atlas'\)/.test(verdictLines(ae1.out, 'digest')[0] ?? ''), ae1.out);
  spWrite([spSection('legacy', ['src/a.js', 'lib/**']), spSection('digest', ['lib/**'])]);
  const ae4 = run(['check', '--atlas', atlasSP, '--gate']);
  check('ae. removing the dead entries reads FRESH', /ok\s+FRESH\s+digest\b/.test(ae4.out) && /ok\s+FRESH\s+legacy\b/.test(ae4.out) && ae4.status === 0, ae4.out);
  check('ae. a clean atlas prints no mismatch line and no mismatch count', !/scope mismatch/.test(ae4.out), ae4.out);

  // git's `*` crosses '/', the context tools' does not: a mismatch, the verdict unchanged.
  spWrite([spSection('legacy', ['src/a.js', 'lib/**']), spSection('digest', ['lib/**']), spSection('star', ['src/*.js']), spSection('bracket', ['src/app/[industry]'])]);
  const ae5 = run(['check', '--atlas', atlasSP]);
  check('ae. a mismatching entry prints the mismatch line with both counts',
    /^ {6}!! scope mismatch: 'src\/\*\.js' — git pathspec matches 3 file\(s\), the context tools match 1; first difference: src\/app\/\[industry\]\/page\.js$/m.test(ae5.out), ae5.out);
  check('ae. the mismatch leaves the verdict FRESH, on one verdict line', verdictLines(ae5.out, 'star').length === 1 && /ok\s+FRESH\s+star\b/.test(ae5.out), ae5.out);
  check('ae. the summary counts the mismatch, and plain check exits 0', /4 section\(s\), 0 stale, \d+ unmapped, 1 scope mismatch\(es\)\./.test(ae5.out) && ae5.status === 0, ae5.out);
  const ae5g = run(['check', '--atlas', atlasSP, '--gate']);
  check('ae. --gate exits non-zero on a mismatch', ae5g.status === 1 && /--gate: 1 scope mismatch/.test(ae5g.out), ae5g.out);
  check('ae. a literal bracket directory both readings agree on prints no mismatch',
    /ok\s+FRESH\s+bracket\b/.test(ae5.out) && !/scope mismatch: 'src\/app\/\[industry\]'/.test(ae5.out), ae5.out);
  const before7 = readFileSync(manifestPath(SP), 'utf8');
  const ae7 = run(['add', '--atlas', atlasSP, '--section', 'wide', '--scope', 'lib/**', '--scope', 'src/app/[!a]*']);
  check('ae. add rejects a mismatching entry with both counts and writes nothing',
    ae7.status === 1 && /scope mismatch: 'src\/app\/\[!a\]\*' — git pathspec matches 1 file\(s\), the context tools match 0/.test(ae7.out)
    && readFileSync(manifestPath(SP), 'utf8') === before7 && !existsSync(join(atlasSP, 'sections', 'wide.md')), ae7.out);

  // The exact report for a clean manifest, byte for byte, shas normalized.
  spWrite([spSection('legacy', ['src/a.js', 'lib/**']), spSection('digest', ['lib/**']), spSection('bracket', ['src/app/[industry]'])]);
  const ae8 = run(['check', '--atlas', atlasSP]);
  const headSP = short(g(SP, ['rev-parse', 'HEAD']));
  const norm = ae8.out.replace(/(baseline|since) [0-9a-f]{7}/g, '$1 X');
  const sectionReport = (slug, scope) => [`  ok  FRESH  ${slug}  (baseline X; 0 citation(s); scope: ${scope})`, '      citations: none', '      scope age: 0 commit(s) changed the scope since X'];
  const expected8 = [`# atlas ${atlasSP}  (HEAD ${headSP})`,
    ...sectionReport('legacy', 'src/a.js, lib/**'), ...sectionReport('digest', 'lib/**'), ...sectionReport('bracket', 'src/app/[industry]'),
    '', '3 section(s), 0 stale, 0 unmapped.', ''].join('\n');
  check('ae. a clean manifest prints the exact report', norm === expected8, ae8.out);

  // add --root reads the scope against the code repository, not the atlas's own repository.
  const AO = newRepo('atlas-own');
  const atlasAO = join(AO, 'atlas');
  run(['init', '--atlas', atlasAO], AO);
  commit(AO, 'atlas');
  const CRR = newRepo('code-root');
  put(CRR, 'src/a/b.js', 'b\n');
  commit(CRR, 'code');
  const beforeAO = readFileSync(join(atlasAO, 'MANIFEST.json'), 'utf8');
  const ae9 = run(['add', '--atlas', atlasAO, '--root', CRR, '--section', 's', '--scope', 'src/*'], AO);
  check('ae. add --root rejects an entry that mismatches in the code repository and writes nothing',
    ae9.status === 1 && /scope mismatch: 'src\/\*' — git pathspec matches 1 file\(s\), the context tools match 0/.test(ae9.out)
    && readFileSync(join(atlasAO, 'MANIFEST.json'), 'utf8') === beforeAO && !existsSync(join(atlasAO, 'sections', 's.md')), ae9.out);
  const ae9b = run(['add', '--atlas', atlasAO, '--root', CRR, '--section', 's', '--scope', 'src'], AO);
  check('ae. add --root accepts an entry both readings agree on (exit 0)', ae9b.status === 0
    && JSON.stringify(JSON.parse(readFileSync(join(atlasAO, 'MANIFEST.json'), 'utf8')).sections.map((s) => s.scope)) === '[["src"]]', ae9b.out);

  // An atlas outside any repository, run from outside any repository: add proceeds.
  const NR = mkdtempSync(join(tmpdir(), 'atlas-norepo-'));
  cleanupDirs.push(NR);
  let nrInRepo = true;
  try { g(NR, ['rev-parse', '--show-toplevel']); } catch { nrInRepo = false; }
  if (nrInRepo) console.log(`  skip ae10: the temp directory ${NR} sits inside a git repository`);
  else {
    run(['init', '--atlas', join(NR, 'atlas')], NR);
    const ae10 = run(['add', '--atlas', join(NR, 'atlas'), '--section', 's', '--scope', 'src/**'], NR);
    check('ae. add with no repository and no --root still exits 0', ae10.status === 0 && existsSync(join(NR, 'atlas', 'sections', 's.md')), ae10.out);
  }

  // Two sections sharing one mismatching entry: one reading, and each section keeps its own
  // verdict line and its own mismatch line.
  const SE = fixture('shared-entry', { 'src/a.js': 'a\n', 'src/sub/c.js': 'c\n' }, [{ slug: 'one', scope: ['src/*.js'] }, { slug: 'two', scope: ['src/*.js'] }]);
  const ae11 = run(['check', '--atlas', SE.atlas, '--stats']);
  const sharedMismatch = ae11.out.match(/^ {6}!! scope mismatch: 'src\/\*\.js' — git pathspec matches 2 file\(s\), the context tools match 1;/gm) ?? [];
  check('ae. two sections sharing an entry each print one verdict and one mismatch line',
    verdictLines(ae11.out, 'one').length === 1 && verdictLines(ae11.out, 'two').length === 1
    && /ok\s+FRESH\s+one\b/.test(ae11.out) && /ok\s+FRESH\s+two\b/.test(ae11.out) && sharedMismatch.length === 2, ae11.out);
  // The budget: toplevel, HEAD, repo facts, one status for every prose file, one cat-file batch,
  // the tracked listing (which the sweep reuses), the sweep's scope listing, and per section one
  // log and one rev-list: 7 + 2x2 = 11, plus one per distinct entry. A reading per section would make it 13.
  check('ae. a shared entry costs one per-entry git call', /git subprocesses: 12\b/.test(ae11.out), ae11.out.match(/git subprocesses: \d+/)?.[0] ?? ae11.out);
  // A space-and-bracket file name stays a live scope entry, and a missing object whose name holds
  // one space (git answers `<name> missing`, three words) does not shift the batch reader.
  const OD = fixture('odd-path', { 'src/odd name [v1].js': 'odd\n', 'src/a.js': 'a\n' },
    [{ slug: 'odd', scope: ['src/odd name [v1].js', 'src/a.js'], prose: '# Odd\n\nAbsent at `src/no such.js:1`. A at src/a.js:1.\n' }]);
  const od = run(['check', '--atlas', OD.atlas]);
  check('ae. a space-and-bracket file name keeps its scope entry alive', !/dead entry/.test(od.out) && !/scope mismatch/.test(od.out), od.out);
  check('ae. a one-space missing path reads gone and the next citation still reads fresh',
    /citations: 1 fresh, 0 moved, 0 drifted, 1 gone/.test(od.out) && /GONE  src\/no such\.js:1/.test(od.out), od.out);
  // Many citations still cost one cat-file process.
  const many = Array.from({ length: 30 }, (_, i) => `line ${i + 1}`).join('\n') + '\n';
  const BT = fixture('batch', { 'src/a.js': many, 'src/b.js': many },
    [{ slug: 'one', scope: ['src/a.js'], prose: `# One\n\n${Array.from({ length: 30 }, (_, i) => `src/a.js:${i + 1} src/b.js:${i + 1}`).join('\n')}\n` }]);
  const bt = run(['check', '--atlas', BT.atlas, '--stats']);
  check('ae. sixty citations cost one cat-file process', /citations: 60 fresh/.test(bt.out) && /git subprocesses: 10\b/.test(bt.out), bt.out.match(/citations: .*|git subprocesses: \d+/g)?.join(' | ') ?? bt.out);

  // ============================================================ AF. listings read with -z, atlas filtered in JS
  // (1) Without `-z`, git C-quotes a non-ASCII path. (2) `git ls-files -- <entries> :(exclude)<atlas>`
  // can return no file when the exclusion is shorter, in bytes, than the literal directory prefix the
  // entries share (confirmed on git 2.49.0.windows.1). Every listing is `-z` with no exclusion.
  const CAFE = 'src/café dir/a b.js';
  const LS = newRepo('listing');
  put(LS, 'src/plain.js', 'export const plain = 1;\n');
  put(LS, CAFE, 'export const cafe = 1;\n');
  put(LS, 'top/plain.js', 'export const top = 1;\n');
  put(LS, 'top/naïve.js', 'export const naive = 1;\n');
  put(LS, 'lib/MyFolder/a.js', 'export const a = 1;\n');
  put(LS, 'lib/MyFolder/sub/b.js', 'export const b = 1;\n');
  commit(LS, 'init');
  const atlasLS = join(LS, 'docs', 'atlas');
  run(['init', '--atlas', atlasLS]);
  const lsAdds = [
    ['plain', ['src/plain.js']],
    ['top', ['top/plain.js']],              // covers segment `top`; no entry matches its non-ASCII sibling
    ['cafedir', ['src/café dir']],          // short shared prefix (`src/`): isolates the quoting defect
    ['cafeglob', ['src/café dir/**']],      // 14-byte prefix against the 10-byte `docs/atlas`
    ['single', ['lib/MyFolder/**']],        // the single-entry shape, 13-byte prefix
    ['shared', ['lib/MyFolder/a.js', 'lib/MyFolder/sub/**']], // two entries sharing that prefix
  ].map(([slug, scope]) => run(['add', '--atlas', atlasLS, '--section', slug, ...scope.flatMap((x) => ['--scope', x])]));
  check('af. add accepts every listing-fixture scope', lsAdds.every((r) => r.status === 0), lsAdds.map((r) => r.out).join('\n'));
  const lsBase = commit(LS, 'atlas');
  const af1 = run(['check', '--atlas', atlasLS, '--gate']);
  const fresh = (out, slug) => new RegExp(`ok\\s+FRESH\\s+${slug}\\s+\\(baseline `).test(out);
  check('af. a scope over a non-ASCII spaced directory reads FRESH', fresh(af1.out, 'cafedir') && fresh(af1.out, 'cafeglob'), af1.out);
  check('af. a single-entry scope with a long literal prefix reads FRESH, not atlas-only', fresh(af1.out, 'single') && !/matches only the atlas directory/.test(af1.out), af1.out);
  check('af. two entries sharing a long literal prefix read FRESH', fresh(af1.out, 'shared'), af1.out);
  check('af. the sweep reports no quoted top-level segment', !/unmapped top-level path '"/.test(af1.out) && /6 section\(s\), 0 stale, 0 unmapped\./.test(af1.out) && af1.status === 0, af1.out);
  put(LS, CAFE, 'export const cafe = 2;\n');
  put(LS, 'lib/MyFolder/sub/b.js', 'export const b = 2;\n');
  commit(LS, 'edits');
  const af2 = run(['check', '--atlas', atlasLS]);
  const ageOf = (out, slug) => out.split(/\r?\n/).slice(out.split(/\r?\n/).indexOf(verdictLines(out, slug)[0])).find((l) => /scope age:/.test(l)) ?? '';
  const aged = (slug) => ageOf(af2.out, slug).includes(`scope age: 1 commit(s) changed the scope since ${short(lsBase)}`);
  check('af. a commit under a non-ASCII scope counts toward its scope age', aged('cafedir') && aged('cafeglob'), af2.out);
  check('af. a commit under the long-prefix scopes counts toward their scope age', aged('single') && aged('shared'), af2.out);
  check('af. a section the commit does not touch has scope age 0', ageOf(af2.out, 'plain').includes('scope age: 0 commit(s)'), af2.out);

  // ============================================================ D. usage errors
  check('n. no subcommand exits 2', run([]).status === 2);
  check('n. an unknown subcommand exits 2', run(['frobnicate', '--atlas', C.atlas]).status === 2);
  check('n. an unknown flag exits 2', run(['check', '--atlas', C.atlas, '--bogus', 'x']).status === 2);
  check('n. a flag with no value exits 2', run(['check', '--atlas']).status === 2);
  check('n. check without --atlas exits 2', run(['check']).status === 2);
  check('n. migrate without --atlas exits 2', run(['migrate']).status === 2);
  check('n. inbox without --note exits 2', run(['inbox', '--atlas', C.atlas]).status === 2);
  check('n. add without --scope exits 2', run(['add', '--atlas', C.atlas, '--section', 'two']).status === 2);
  check('n. add without --section exits 2', run(['add', '--atlas', C.atlas, '--scope', 'src/**']).status === 2);
} finally {
  for (const d of cleanupDirs) {
    try { rmSync(d, { recursive: true, force: true, maxRetries: 3 }); } catch { /* windows file locks — scratch dir, harmless */ }
  }
}

if (fails.length) {
  console.error(`\nFAIL — ${fails.length} atlas-check regression check(s) failed:`);
  for (const f of fails) console.error('  x ' + f);
  process.exit(1);
}
console.log('\nOK — all atlas-check regression checks passed.');
