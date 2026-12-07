#!/usr/bin/env node
// Regression eval for scripts/atlas-check.mjs — pins every subcommand against real git
// repos built at runtime (git init + commits in temp dirs; evals/register-staleness/run.mjs
// is the precedent for git-backed evals).
//
// Covered: init scaffolds and refuses to overwrite; FRESH when nothing in scope moved since
// the stamp; STALE naming the triggering path(s) when a scoped file changed; an unknown sha
// reports STALE with a reason instead of erroring; an unmapped top-level path is an advisory
// that still exits 0; --gate exits 1 on STALE but NOT on unmapped-only; a malformed manifest
// exits 1 in every shape (bad JSON, wrong version, dup slug, missing section file, empty
// scope, pathspec magic, a moving-ref verifiedAt) even without --gate; stamp moves verifiedAt
// to HEAD (and to an explicit --at) and turns the section FRESH; stamp refuses an unknown slug
// and an unresolvable sha; inbox appends the dated short-sha line and refuses empty/multi-line
// notes; usage errors exit 2. Plus the coverage RULE itself: a scope that matches no tracked
// file may not launder its top-level segment as mapped; the pin SHAPE rule (lowercase hex 7-40
// or the 'unverified' placeholder, which is fail-safe STALE and not MALFORMED); `add`
// registering a STALE-until-stamped section; and working-tree staleness — an uncommitted edit
// to a scoped tracked file is STALE, and reverting it is FRESH again. Plus the two rules that
// keep a verdict honest: the atlas dir is excluded from its own diff and coverage sweep, so a
// section scoped over the atlas (docs/** with the atlas at docs/atlas) can actually converge to
// FRESH while a real edit in scope still flips it; and a scope matching no tracked file is a
// DEAD scope reported STALE rather than a permanent false FRESH. Plus the moving-pin hazard that
// the shape rule alone does NOT catch: a branch NAMED like a sha ('deadbeef') is refused at
// resolution time in both check and stamp, while stamp's default HEAD still resolves; and the
// exclusion-path edge where the atlas dir is the repo root's own parent.
//
//   node evals/atlas-check/run.mjs   (exit 0 = pass)

import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, rmSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import { join, resolve, dirname } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { tally, trimmed } from '../harness.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = resolve(HERE, '..', '..');
const SCRIPT = join(REPO, 'scripts', 'atlas-check.mjs');

const { fails, check } = tally(trimmed(400));

const runScript = (script, args, cwd, env) => {
  try {
    const stdout = execFileSync(process.execPath, [script, ...args], { encoding: 'utf8', timeout: 120000, cwd: cwd ?? REPO, env: env ?? process.env });
    return { status: 0, out: stdout };
  } catch (e) {
    return { status: e.status ?? 1, out: (e.stdout || '') + (e.stderr || '') };
  }
};
const run = (args, cwd, env) => runScript(SCRIPT, args, cwd, env);

// ---- scratch git repos ------------------------------------------------------
const cleanupDirs = [];
const g = (cwd, args) => execFileSync('git', args, { cwd, encoding: 'utf8', timeout: 30000, stdio: ['ignore', 'pipe', 'pipe'] });

function newRepo(tag) {
  const dir = mkdtempSync(join(tmpdir(), `atlas-${tag}-`));
  cleanupDirs.push(dir);
  // -c init.defaultBranch keeps the hint quiet without needing a git >= 2.28 `-b` flag.
  g(dir, ['-c', 'init.defaultBranch=main', 'init', '-q']);
  // Local identity: CI runners have no global user.name/user.email, so commits would fail.
  g(dir, ['config', 'user.name', 'Atlas Eval']);
  g(dir, ['config', 'user.email', 'atlas-eval@example.invalid']);
  g(dir, ['config', 'commit.gpgsign', 'false']);
  return dir;
}
function put(dir, rel, text) {
  const abs = join(dir, rel);
  mkdirSync(dirname(abs), { recursive: true });
  writeFileSync(abs, text);
}
function commit(dir, msg, paths) {
  // Explicit-path staging when `paths` is given: a scenario that means to touch ONE scope must
  // not sweep in an unrelated worktree edit (a manifest rewritten between commits) and make a
  // second section stale for the wrong reason.
  g(dir, paths ? ['add', '--', ...paths] : ['add', '-A']);
  g(dir, ['commit', '-q', '-m', msg]);
  return g(dir, ['rev-parse', 'HEAD']).trim();
}
const manifestPath = (dir) => join(dir, 'docs', 'atlas', 'MANIFEST.json');
const writeManifest = (dir, obj) => writeFileSync(manifestPath(dir), typeof obj === 'string' ? obj : JSON.stringify(obj, null, 2) + '\n');
const readManifest = (dir) => JSON.parse(readFileSync(manifestPath(dir), 'utf8'));

try {
  // ============================================================ A. main repo
  const A = newRepo('main');
  put(A, 'src/app.js', 'export const app = 1;\n');
  put(A, 'src/util.js', 'export const util = 1;\n');
  put(A, 'docs/guide.md', '# guide\n');
  put(A, 'tools/build.sh', 'echo build\n');
  put(A, 'README.md', '# repo\n');
  commit(A, 'initial');

  const atlasA = join(A, 'docs', 'atlas');

  // ---- a. init scaffolds ----------------------------------------------------
  const a = run(['init', '--atlas', atlasA]);
  check('a. init exits 0', a.status === 0, a.out);
  check('a. init writes MANIFEST.json with an empty section list',
    existsSync(manifestPath(A)) && readManifest(A).version === 1 && Array.isArray(readManifest(A).sections) && readManifest(A).sections.length === 0,
    existsSync(manifestPath(A)) ? readFileSync(manifestPath(A), 'utf8') : '(no manifest)');
  check('a. init writes INBOX.md', existsSync(join(atlasA, 'INBOX.md')), a.out);
  check('a. init creates sections/', existsSync(join(atlasA, 'sections')), a.out);

  // ---- b. init refuses to overwrite an existing manifest --------------------
  const b = run(['init', '--atlas', atlasA]);
  check('b. re-running init exits 1', b.status === 1, b.out);
  check('b. it says it refuses to overwrite', /refusing to overwrite an existing atlas/.test(b.out), b.out);

  // Seed two sections by hand (the eval is the fixture author; stamp is exercised below).
  // `documentation` is scoped narrowly to the guide so this fixture's assertions stay about one
  // file; the wide `docs/**` scope that also covers the atlas dir is exercised in F below, where
  // the self-invalidation rule is the point. Working-tree staleness gets scenario E.
  put(A, 'docs/atlas/sections/core.md', '# Core\n\nCharter: the src tree.\n');
  put(A, 'docs/atlas/sections/documentation.md', '# Documentation\n\nCharter: the docs tree.\n');
  writeManifest(A, {
    version: 1,
    sections: [
      { slug: 'core', file: 'sections/core.md', scope: ['src/**'], verifiedAt: '0'.repeat(40) },
      { slug: 'documentation', file: 'sections/documentation.md', scope: ['docs/guide.md'], verifiedAt: '0'.repeat(40) },
    ],
  });
  const c1 = commit(A, 'add atlas');
  // Both sections start pinned at the atlas commit.
  const mA = readManifest(A);
  mA.sections.forEach((s) => { s.verifiedAt = c1; });
  writeManifest(A, mA);

  // ---- c. FRESH when nothing in scope moved --------------------------------
  const c = run(['check', '--atlas', atlasA]);
  check('c. check exits 0 on a fresh atlas', c.status === 0, c.out);
  check('c. core is FRESH', /ok\s+FRESH\s+core\b/.test(c.out), c.out);
  check('c. documentation is FRESH', /ok\s+FRESH\s+documentation\b/.test(c.out), c.out);
  check('c. summary counts 2 sections, 0 stale', /2 section\(s\), 0 stale, 2 unmapped\./.test(c.out), c.out);
  check('c. the report names HEAD', /# atlas .*\(HEAD [0-9a-f]{7}\)/.test(c.out), c.out);

  // The runs above execute with cwd = this repo, so an identical result here proves the repo
  // root is derived from the atlas dir's own git toplevel, not from the caller's cwd.
  const cRoot = run(['check', '--atlas', atlasA, '--root', A]);
  check('c. an explicit --root gives the same verdict as the derived one',
    cRoot.status === 0 && /ok\s+FRESH\s+core\b/.test(cRoot.out) && /2 section\(s\), 0 stale, 2 unmapped\./.test(cRoot.out), cRoot.out);

  // ---- d. unmapped top-level paths are advisories, exit still 0 -------------
  check('d. an unmapped top-level DIR is advised', /advisory: unmapped top-level path 'tools'/.test(c.out), c.out);
  check('d. an unmapped top-level FILE is advised', /advisory: unmapped top-level path 'README\.md'/.test(c.out), c.out);
  check('d. a mapped top-level path is NOT advised', !/unmapped top-level path 'src'/.test(c.out) && !/unmapped top-level path 'docs'/.test(c.out), c.out);
  check('d. the advisory calls itself a scoping todo, not a trust violation', /scoping todo, not a trust violation/.test(c.out), c.out);

  // ---- e. --gate does NOT fail on unmapped-only ----------------------------
  const e = run(['check', '--atlas', atlasA, '--gate']);
  check('e. --gate exits 0 when the only findings are unmapped advisories', e.status === 0, e.out);
  check('e. --gate still prints the unmapped advisory', /unmapped top-level path 'tools'/.test(e.out), e.out);

  // ---- f. STALE when a scoped file changed ---------------------------------
  put(A, 'src/app.js', 'export const app = 2;\n');
  const c2 = commit(A, 'touch app', ['src/app.js']);
  const f = run(['check', '--atlas', atlasA]);
  check('f. check without --gate still exits 0 with a stale section', f.status === 0, f.out);
  check('f. core is STALE and names the triggering path',
    /!!\s+STALE\s+core\s+— 1 scoped path\(s\) changed since [0-9a-f]{7}: src\/app\.js/.test(f.out), f.out);
  check('f. the untouched section stays FRESH', /ok\s+FRESH\s+documentation\b/.test(f.out), f.out);
  check('f. summary counts 1 stale', /2 section\(s\), 1 stale, 2 unmapped\./.test(f.out), f.out);

  // ---- g. --gate exits 1 on STALE ------------------------------------------
  const gg = run(['check', '--atlas', atlasA, '--gate']);
  check('g. --gate exits 1 when a section is STALE', gg.status === 1, gg.out);
  check('g. the gate message says leads, not facts', /leads, not facts/.test(gg.out), gg.out);

  // ---- h. stamp moves verifiedAt to HEAD; check turns FRESH ----------------
  const h = run(['stamp', '--atlas', atlasA, '--section', 'core']);
  check('h. stamp exits 0', h.status === 0, h.out);
  check('h. stamp reports the move', /\(atlas\) stamped core: [0-9a-f]{7} -> [0-9a-f]{7}/.test(h.out), h.out);
  check('h. verifiedAt is now HEAD', readManifest(A).sections.find((s) => s.slug === 'core').verifiedAt === c2, readFileSync(manifestPath(A), 'utf8'));
  const h2 = run(['check', '--atlas', atlasA, '--gate']);
  check('h. check turns FRESH after the stamp and --gate passes', h2.status === 0 && /ok\s+FRESH\s+core\b/.test(h2.out), h2.out);
  const hExplicit = run(['stamp', '--atlas', atlasA, '--section', 'core', '--at', 'HEAD']);
  check('h. explicit --at HEAD remains commit-semantic and clears digest', hExplicit.status === 0 && !('verifiedDigest' in readManifest(A).sections.find((s) => s.slug === 'core')), hExplicit.out);
  run(['stamp', '--atlas', atlasA, '--section', 'core']);

  // stamp --at <sha> pins an explicit commit (and resolves a short sha to the full one).
  const h3 = run(['stamp', '--atlas', atlasA, '--section', 'core', '--at', c1.slice(0, 8)]);
  check('h. stamp --at accepts a short sha', h3.status === 0, h3.out);
  check('h. historical --at clears the current-state digest', !('verifiedDigest' in readManifest(A).sections.find((s) => s.slug === 'core')), readFileSync(manifestPath(A), 'utf8'));
  check('h. --at is stored as the resolved full sha', readManifest(A).sections.find((s) => s.slug === 'core').verifiedAt === c1, readFileSync(manifestPath(A), 'utf8'));
  const h4 = run(['check', '--atlas', atlasA]);
  check('h. rolling the stamp back makes the section STALE again', /!!\s+STALE\s+core\b/.test(h4.out), h4.out);
  run(['stamp', '--atlas', atlasA, '--section', 'core']); // restore to HEAD

  // ---- i. stamp refuses an unknown slug and an unresolvable sha ------------
  const i1 = run(['stamp', '--atlas', atlasA, '--section', 'not-a-section']);
  check('i. stamp on an unknown slug exits 1', i1.status === 1, i1.out);
  check('i. it names the unknown slug and lists the known ones', /unknown section slug: not-a-section.*known slugs: core, documentation/s.test(i1.out), i1.out);
  const i2 = run(['stamp', '--atlas', atlasA, '--section', 'core', '--at', 'deadbee']);
  check('i. stamp with an unresolvable sha exits 1', i2.status === 1, i2.out);
  check('i. the manifest is untouched by the refused stamp', readManifest(A).sections.find((s) => s.slug === 'core').verifiedAt === c2, readFileSync(manifestPath(A), 'utf8'));

  // ---- j. unknown sha in the manifest -> STALE with a reason ---------------
  const mj = readManifest(A);
  mj.sections.find((s) => s.slug === 'core').verifiedAt = 'deadbee'; delete mj.sections.find((s) => s.slug === 'core').verifiedDigest;
  writeManifest(A, mj);
  const j = run(['check', '--atlas', atlasA]);
  check('j. an unresolvable verifiedAt is STALE, not an error (fail-safe)', j.status === 0, j.out);
  check('j. the reason names the sha', /!!\s+STALE\s+core\s+— verifiedAt 'deadbee' does not resolve to a commit/.test(j.out), j.out);
  const j2 = run(['check', '--atlas', atlasA, '--gate']);
  check('j. --gate fails on the unknown-sha section', j2.status === 1, j2.out);
  writeManifest(A, (() => { const m = readManifest(A); m.sections.find((s) => s.slug === 'core').verifiedAt = c2; return m; })());

  // ---- k. inbox appends the dated line -------------------------------------
  const k = run(['inbox', '--atlas', atlasA, '--note', 'the retry loop in src/app.js is load-bearing']);
  check('k. inbox exits 0', k.status === 0, k.out);
  const inbox = readFileSync(join(atlasA, 'INBOX.md'), 'utf8');
  check('k. the entry is `- <YYYY-MM-DD> <short-sha>: <text>`',
    /^- \d{4}-\d{2}-\d{2} [0-9a-f]{7}: the retry loop in src\/app\.js is load-bearing$/m.test(inbox), inbox);
  run(['inbox', '--atlas', atlasA, '--note', 'second observation']);
  const inbox2 = readFileSync(join(atlasA, 'INBOX.md'), 'utf8');
  check('k. inbox is append-only (both entries present)',
    /: the retry loop/.test(inbox2) && /: second observation$/m.test(inbox2), inbox2);
  const k3 = run(['inbox', '--atlas', atlasA, '--note', '   ']);
  check('k. an empty note is refused (exit 2 — blank flag value)', k3.status === 2, k3.out);
  const k4 = run(['inbox', '--atlas', atlasA, '--note', 'line one\nline two']);
  check('k. a multi-line note is refused (exit 1)', k4.status === 1 && /single line/.test(k4.out), k4.out);

  // ============================================================ B. coverage rule
  // A scope that matches NO tracked file may not launder its top-level segment as mapped:
  // `src/auth/**` covers segment `src` only when such a file actually exists.
  const B = newRepo('coverage');
  put(B, 'src/app.js', 'app\n');
  put(B, 'tools/x.js', 'x\n');
  put(B, 'docs/atlas/sections/auth.md', '# Auth\n');
  writeManifest(B, { version: 1, sections: [{ slug: 'auth', file: 'sections/auth.md', scope: ['src/auth/**'], verifiedAt: '0'.repeat(40) }] });
  const bSha = commit(B, 'init');
  writeManifest(B, { version: 1, sections: [{ slug: 'auth', file: 'sections/auth.md', scope: ['src/auth/**'], verifiedAt: bSha }] });
  const bcov = run(['check', '--atlas', join(B, 'docs', 'atlas')]);
  check('l. a scope matching no tracked file leaves its top segment unmapped',
    /unmapped top-level path 'src'/.test(bcov.out), bcov.out);
  check('l. sibling top-level paths are unmapped too', /unmapped top-level path 'tools'/.test(bcov.out), bcov.out);
  // The atlas's own tree is out of the sweep on both sides: `docs` holds nothing but the atlas
  // here, so it is neither mapped nor advised as unmapped.
  check("l. the atlas's own tree is not swept at all (no 'docs' advisory)",
    !/unmapped top-level path 'docs'/.test(bcov.out), bcov.out);
  check('l. a scope matching nothing is a DEAD scope, reported STALE',
    /!!\s+STALE\s+auth\s+— scope matches no tracked file \(dead scope/.test(bcov.out), bcov.out);
  check('l. unmapped count is 2, exit 0 without --gate', /1 section\(s\), 1 stale, 2 unmapped\./.test(bcov.out) && bcov.status === 0, bcov.out);
  check('l. --gate fails on a dead scope', run(['check', '--atlas', join(B, 'docs', 'atlas'), '--gate']).status === 1);

  // Now create the file the scope pointed at: the segment becomes mapped.
  put(B, 'src/auth/token.js', 'token\n');
  commit(B, 'add auth');
  const bcov2 = run(['check', '--atlas', join(B, 'docs', 'atlas')]);
  check('l. once a tracked file matches the scope, its top segment is mapped',
    !/unmapped top-level path 'src'/.test(bcov2.out) && /unmapped top-level path 'tools'/.test(bcov2.out), bcov2.out);

  // ============================================================ C. malformed manifests
  const C = newRepo('malformed');
  put(C, 'src/a.js', 'a\n');
  put(C, 'docs/atlas/sections/one.md', '# One\n');
  writeManifest(C, { version: 1, sections: [] });
  const cSha = commit(C, 'init');
  const atlasC = join(C, 'docs', 'atlas');
  const good = { slug: 'one', file: 'sections/one.md', scope: ['src/**'], verifiedAt: cSha };
  const bad = [
    ['bad JSON', '{ "version": 1, "sections": [ '],
    ['wrong version', { version: 2, sections: [good] }],
    ['sections not an array', { version: 1, sections: {} }],
    ['non-kebab slug', { version: 1, sections: [{ ...good, slug: 'Not_Kebab' }] }],
    ['duplicate slugs', { version: 1, sections: [good, { ...good }] }],
    ['missing section file', { version: 1, sections: [{ ...good, file: 'sections/gone.md' }] }],
    ['section file escaping the atlas dir', { version: 1, sections: [{ ...good, file: '../../src/a.js' }] }],
    ['empty scope', { version: 1, sections: [{ ...good, scope: [] }] }],
    ['pathspec magic in scope', { version: 1, sections: [{ ...good, scope: [':(exclude)src'] }] }],
    ['non-string verifiedAt', { version: 1, sections: [{ ...good, verifiedAt: 12345 }] }],
    ['malformed verifiedDigest', { version: 1, sections: [{ ...good, verifiedDigest: 'not-a-digest' }] }],
    // Moving refs are fail-CLOSED, not fail-safe STALE: a pin that re-resolves on every run can
    // never report stale, so the manifest lies rather than ages.
    ['moving-ref verifiedAt (HEAD)', { version: 1, sections: [{ ...good, verifiedAt: 'HEAD' }] }],
    ['moving-ref verifiedAt (@)', { version: 1, sections: [{ ...good, verifiedAt: '@' }] }],
    // `main` is caught by the SHAPE rule (not hex). The hex-NAMED ref ('deadbeef') passes shape
    // and is caught by the RESOLUTION rule instead — scenario H below. Two separate rules, both
    // pinned, because either one alone leaves a moving pin reachable.
    ['moving-ref verifiedAt (branch)', { version: 1, sections: [{ ...good, verifiedAt: 'main' }] }],
    ['uppercase-hex verifiedAt', { version: 1, sections: [{ ...good, verifiedAt: 'DEADBEEF' }] }],
    ['too-short verifiedAt', { version: 1, sections: [{ ...good, verifiedAt: good.verifiedAt.slice(0, 6) }] }],
  ];
  for (const [label, body] of bad) {
    writeManifest(C, body);
    const r1 = run(['check', '--atlas', atlasC]);
    const r2 = run(['stamp', '--atlas', atlasC, '--section', 'one']);
    check(`m. malformed manifest (${label}) exits 1 without --gate`, r1.status === 1, r1.out);
    check(`m. malformed manifest (${label}) is reported MALFORMED`, /!!\s+MALFORMED/.test(r1.out), r1.out);
    check(`m. stamp refuses a malformed manifest (${label})`, r2.status === 1, r2.out);
  }
  writeManifest(C, { version: 1, sections: [good] });
  const cOk = run(['check', '--atlas', atlasC]);
  check('m. the repaired manifest passes', cOk.status === 0 && /ok\s+FRESH\s+one\b/.test(cOk.out), cOk.out);

  // A missing manifest is a fail-closed error too (never "0 sections, all fresh").
  const missing = run(['check', '--atlas', join(C, 'docs', 'no-atlas-here')]);
  check('m. a missing manifest exits 1 naming init', missing.status === 1 && /no MANIFEST\.json/.test(missing.out) && /init/.test(missing.out), missing.out);

  // The moving-ref refusal must NAME the rule, not just fail — an author who wrote `HEAD` has to
  // learn why it is not a pin.
  writeManifest(C, { version: 1, sections: [{ ...good, verifiedAt: 'HEAD' }] });
  const mv = run(['check', '--atlas', atlasC]);
  check('o. the moving-ref refusal names the shape rule and the placeholder',
    mv.status === 1 && /lowercase hex, 7-40 chars/.test(mv.out) && /'unverified'/.test(mv.out), mv.out);
  check('o. the moving-ref refusal explains the hazard (a moving ref never goes stale)',
    /moving ref/.test(mv.out) && /never be reported stale/.test(mv.out), mv.out);

  // The one designated placeholder is fail-SAFE, not a schema violation: an unstamped section is
  // an honest STALE, not a broken manifest.
  writeManifest(C, { version: 1, sections: [{ ...good, verifiedAt: 'unverified' }] });
  const uv = run(['check', '--atlas', atlasC]);
  check("o. verifiedAt 'unverified' exits 0 and is STALE, not MALFORMED",
    uv.status === 0 && /!!\s+STALE\s+one\b/.test(uv.out) && !/MALFORMED/.test(uv.out), uv.out);
  const uv2 = run(['check', '--atlas', atlasC, '--gate']);
  check("o. --gate fails on an 'unverified' section", uv2.status === 1, uv2.out);

  // The placeholder must never reach rev resolution: a ref NAMED 'unverified' would otherwise
  // resolve and hand every never-stamped section a moving FRESH pin.
  g(C, ['branch', 'unverified']);
  const uv3 = run(['check', '--atlas', atlasC]);
  check("o. a ref named 'unverified' does not make the placeholder resolve",
    uv3.status === 0 && /!!\s+STALE\s+one\s+— never stamped/.test(uv3.out) && !/FRESH\s+one\b/.test(uv3.out), uv3.out);
  const uvStamp = run(['stamp', '--atlas', atlasC, '--section', 'one', '--at', 'unverified']);
  check("o. stamp --at 'unverified' is refused as a category error",
    uvStamp.status === 1 && /never-stamped placeholder, not a rev/.test(uvStamp.err + uvStamp.out), uvStamp.err + uvStamp.out);
  g(C, ['branch', '-D', 'unverified']);

  // A digest-backed scope gets liveness from `ls-files -s -z`. A space-and-bracket path proves
  // that the NUL-delimited index record is not treated like quoted line-oriented output.
  // Both sections deliberately share the same pin, exercising the per-check resolution cache.
  const R = newRepo('cached-pin-unusual-path');
  put(R, 'src/ordinary.js', 'ordinary\n');
  put(R, 'src/odd name [v1].js', 'odd\n');
  put(R, 'docs/atlas/sections/ordinary.md', '# Ordinary\n');
  put(R, 'docs/atlas/sections/odd.md', '# Odd\n');
  writeManifest(R, {
    version: 1,
    sections: [
      { slug: 'ordinary', file: 'sections/ordinary.md', scope: ['src/ordinary.js'], verifiedAt: '0'.repeat(40) },
      { slug: 'odd', file: 'sections/odd.md', scope: ['src/odd name [v1].js'], verifiedAt: '0'.repeat(40) },
    ],
  });
  commit(R, 'seed cached pin fixture');
  const atlasR = join(R, 'docs', 'atlas');
  run(['stamp', '--atlas', atlasR, '--section', 'ordinary']);
  run(['stamp', '--atlas', atlasR, '--section', 'odd']);
  const cachedPin = readManifest(R).sections;
  const cachedPinCheck = run(['check', '--atlas', atlasR, '--gate', '--stats']);
  check('o. an unusual tracked path still keeps its digest-backed scope alive',
    cachedPinCheck.status === 0 && /ok\s+FRESH\s+odd\b/.test(cachedPinCheck.out), cachedPinCheck.out);
  check('o. repeated verifiedAt pins keep every section FRESH',
    cachedPin[0].verifiedAt === cachedPin[1].verifiedAt && /ok\s+FRESH\s+ordinary\b/.test(cachedPinCheck.out), cachedPinCheck.out);
  // 12 before the scope-mismatch check (the coverage sweep reuses the tracked-tree listing
  // instead of running its own), plus one tracked-tree listing per run and one
  // `ls-files` per scope entry (two entries here).
  check('o. digest liveness and repeated pins stay inside the Git-process budget',
    /git subprocesses: 15\b/.test(cachedPinCheck.out), cachedPinCheck.out);

  // A scope dead only because of the atlas exclusion must name that cause rather than suggest
  // a typo — both for a scope inside the atlas dir and for one a level up whose only tracked
  // content is the atlas.
  writeManifest(C, { version: 1, sections: [{ ...good, scope: ['docs/atlas/**'] }] });
  const ia = run(['check', '--atlas', atlasC]);
  check('o. a scope inside the atlas dir names the exclusion as the cause',
    ia.status === 0 && /scope matches only the atlas directory/.test(ia.out) && !/a typo or a moved tree/.test(ia.out), ia.out);
  writeManifest(C, { version: 1, sections: [{ ...good, scope: ['docs/**'] }] });
  const ia2 = run(['check', '--atlas', atlasC]);
  check('o. a scope one level up whose only tracked content is the atlas also names the exclusion',
    ia2.status === 0 && /scope matches only the atlas directory/.test(ia2.out) && !/a typo or a moved tree/.test(ia2.out), ia2.out);
  writeManifest(C, { version: 1, sections: [good] });

  // ============================================================ E. add + working tree
  const E = newRepo('add');
  put(E, 'src/a.js', 'a\n');
  put(E, 'lib/b.js', 'b\n');
  commit(E, 'init');
  const atlasE = join(E, 'docs', 'atlas');
  run(['init', '--atlas', atlasE]);

  const p1 = run(['add', '--atlas', atlasE, '--section', 'core', '--scope', 'src/**']);
  check('p. add exits 0', p1.status === 0, p1.out);
  const eSec = readManifest(E).sections.find((s) => s.slug === 'core');
  check('p. add appends a schema-valid entry pinned to the placeholder',
    eSec && eSec.file === 'sections/core.md' && JSON.stringify(eSec.scope) === '["src/**"]' && eSec.verifiedAt === 'unverified',
    JSON.stringify(eSec));
  const stub = existsSync(join(atlasE, 'sections', 'core.md')) ? readFileSync(join(atlasE, 'sections', 'core.md'), 'utf8') : '';
  check('p. add writes the section file with a title and a charter placeholder',
    /^# core$/m.test(stub) && /Charter:/.test(stub) && /deliberately leaves out/.test(stub), stub);

  const p2 = run(['check', '--atlas', atlasE]);
  check('p. a freshly added section is STALE until stamped', /!!\s+STALE\s+core\b/.test(p2.out) && p2.status === 0, p2.out);
  check('p. --gate fails on it', run(['check', '--atlas', atlasE, '--gate']).status === 1);

  // Repeatable --scope collects; other flags stay single-valued.
  const p3 = run(['add', '--atlas', atlasE, '--section', 'libs', '--scope', 'lib/**', '--scope', 'src/shared/**']);
  check('p. --scope is repeatable', p3.status === 0
    && JSON.stringify(readManifest(E).sections.find((s) => s.slug === 'libs').scope) === '["lib/**","src/shared/**"]', p3.out);

  const p4 = run(['add', '--atlas', atlasE, '--section', 'core', '--scope', 'src/**']);
  check('p. add refuses a duplicate slug (exit 1)', p4.status === 1 && /already exists/.test(p4.out), p4.out);
  check('p. the refused duplicate did not touch the manifest', readManifest(E).sections.length === 2, readFileSync(manifestPath(E), 'utf8'));

  const p5 = run(['add', '--atlas', atlasE, '--section', 'sneaky', '--scope', ':(exclude)src']);
  check('p. add refuses pathspec magic in --scope (exit 1)', p5.status === 1 && /pathspec magic/.test(p5.out), p5.out);
  check('p. the refused scope created no section file and no entry',
    readManifest(E).sections.length === 2 && !existsSync(join(atlasE, 'sections', 'sneaky.md')), readFileSync(manifestPath(E), 'utf8'));

  // stamp alone is mechanically enough to turn an added section FRESH.
  run(['stamp', '--atlas', atlasE, '--section', 'core']);
  run(['stamp', '--atlas', atlasE, '--section', 'libs']);
  const p6 = run(['check', '--atlas', atlasE]);
  check('p. stamping an added section turns it FRESH', /ok\s+FRESH\s+core\b/.test(p6.out) && p6.status === 0, p6.out);

  // ---- q. working-tree staleness (uncommitted edits count) ------------------
  writeFileSync(join(E, 'src', 'a.js'), 'a2\n');
  const q1 = run(['check', '--atlas', atlasE]);
  check('q. an UNCOMMITTED edit to a scoped tracked file flips FRESH -> STALE',
    /!!\s+STALE\s+core\s+— 1 scoped path\(s\) changed since [0-9a-f]{7}: src\/a\.js/.test(q1.out), q1.out);
  check('q. the message says changed-since, not committed-since', !/committed/.test(q1.out), q1.out);
  writeFileSync(join(E, 'src', 'a.js'), 'a\n');
  const q2 = run(['check', '--atlas', atlasE]);
  check('q. reverting the edit flips it back to FRESH', /ok\s+FRESH\s+core\b/.test(q2.out) && q2.status === 0, q2.out);

  // An UNTRACKED file is outside git's diff by construction — the documented boundary.
  put(E, 'src/untracked.js', 'new\n');
  const q3 = run(['check', '--atlas', atlasE]);
  check('q. an untracked file in scope does not make the section stale', /ok\s+FRESH\s+core\b/.test(q3.out), q3.out);
  rmSync(join(E, 'src', 'untracked.js'), { force: true });

  // ---- r. a free-text note may begin with a flag-shaped token ---------------
  const r1 = run(['inbox', '--atlas', atlasE, '--note', '--gate is load-bearing in the closing phase']);
  check('r. a note starting with a flag-shaped token is accepted', r1.status === 0, r1.out);
  check('r. it is appended verbatim',
    /^- \d{4}-\d{2}-\d{2} [0-9a-f]{7}: --gate is load-bearing in the closing phase$/m.test(readFileSync(join(atlasE, 'INBOX.md'), 'utf8')),
    readFileSync(join(atlasE, 'INBOX.md'), 'utf8'));
  // The exemption is scoped to --note: a flag-shaped value for a path/slug flag is still refused.
  // This must exercise the `v.startsWith('--') && !FREE_TEXT_FLAGS.has(a)` branch, not the
  // missing-value one — so the flag-shaped value has to be a token cmdCheck does NOT strip
  // (`--gate` is filtered out positionally before parseFlags ever sees it, which would make this
  // a plain missing-value rejection and prove nothing about the exemption).
  const r2 = run(['check', '--atlas', '--root', 'x']);
  check('r. a flag-shaped value for a non-free-text flag is refused (exit 2)',
    r2.status === 2 && /--atlas needs a value/.test(r2.out), r2.out);
  const r3 = run(['inbox', '--atlas', atlasE, '--note', 'a\nb']);
  check('r. a flag-shaped exemption does not bypass the single-line rule', r3.status === 1 && /single line/.test(r3.out), r3.out);

  // ============================================================ F. self-invalidation
  // The atlas lives INSIDE a scope (atlas at docs/atlas, section scoped `docs/**`). Every stamp
  // rewrites MANIFEST.json under docs/atlas, so without excluding the atlas dir from the diff the
  // section is made stale by the very write meant to freshen it and can never read FRESH.
  const F = newRepo('selfinv');
  put(F, 'docs/guide.md', '# guide\n');
  put(F, 'src/a.js', 'a\n');
  const atlasF = join(F, 'docs', 'atlas');
  run(['init', '--atlas', atlasF]);
  run(['add', '--atlas', atlasF, '--section', 'documentation', '--scope', 'docs/**']);
  run(['add', '--atlas', atlasF, '--section', 'core', '--scope', 'src/**']);
  commit(F, 'init with atlas');
  run(['stamp', '--atlas', atlasF, '--section', 'documentation']);
  const s1 = run(['check', '--atlas', atlasF]);
  check('s. a section whose scope covers the atlas dir reaches FRESH after a stamp',
    /ok\s+FRESH\s+documentation\b/.test(s1.out), s1.out);
  // Stamping a SIBLING section rewrites the same MANIFEST.json — still inside `docs/**`.
  run(['stamp', '--atlas', atlasF, '--section', 'core']);
  const s2 = run(['check', '--atlas', atlasF, '--gate']);
  check('s. it stays FRESH after a sibling stamp rewrites the manifest under its scope',
    s2.status === 0 && /ok\s+FRESH\s+documentation\b/.test(s2.out), s2.out);
  // The exclusion is surgical: a real file in the scope still flips it.
  writeFileSync(join(F, 'docs', 'guide.md'), '# guide v2\n');
  const s3 = run(['check', '--atlas', atlasF]);
  check('s. a real edit inside the scope still flips it STALE',
    /!!\s+STALE\s+documentation\s+— 1 scoped path\(s\) changed since [0-9a-f]{7}: docs\/guide\.md/.test(s3.out), s3.out);
  check('s. and the manifest path is NOT among the triggering paths', !/MANIFEST\.json/.test(s3.out), s3.out);

  // ============================================================ G. dead scope repair
  const G = newRepo('deadscope');
  put(G, 'src/auth/token.js', 'token\n');
  put(G, 'docs/atlas/sections/auth.md', '# Auth\n');
  writeManifest(G, { version: 1, sections: [{ slug: 'auth', file: 'sections/auth.md', scope: ['srcc/auth/**'], verifiedAt: '0'.repeat(40) }] });
  const gSha = commit(G, 'init');
  const atlasG = join(G, 'docs', 'atlas');
  writeManifest(G, { version: 1, sections: [{ slug: 'auth', file: 'sections/auth.md', scope: ['srcc/auth/**'], verifiedAt: gSha }] });
  const t1 = run(['check', '--atlas', atlasG]);
  check('t. a typo\'d scope reads STALE naming the dead scope, not FRESH',
    /!!\s+STALE\s+auth\s+— scope matches no tracked file \(dead scope: a typo or a moved tree; re-scope and re-stamp\)/.test(t1.out), t1.out);
  check('t. --gate fires on it', run(['check', '--atlas', atlasG, '--gate']).status === 1);
  check('t. it is a per-section trust failure, not a manifest schema violation',
    t1.status === 0 && !/MALFORMED/.test(t1.out), t1.out);
  // Repair: fix the scope and re-stamp -> FRESH.
  writeManifest(G, { version: 1, sections: [{ slug: 'auth', file: 'sections/auth.md', scope: ['src/auth/**'], verifiedAt: gSha }] });
  run(['stamp', '--atlas', atlasG, '--section', 'auth']);
  const t2 = run(['check', '--atlas', atlasG, '--gate']);
  check('t. re-scoping and re-stamping turns it FRESH', t2.status === 0 && /ok\s+FRESH\s+auth\b/.test(t2.out), t2.out);

  // ============================================================ H. hex-named ref pin
  // The shape rule only proves a value LOOKS like an object name. `git branch deadbeef` makes a
  // REF whose name passes it, and rev-parse prefers refs over abbreviated object names — so the
  // pin would follow the branch and the section would read FRESH forever. Caught at RESOLUTION
  // (the full sha must extend the given value), fail-closed like any other moving pin.
  const H = newRepo('hexref');
  put(H, 'src/a.js', 'a\n');
  put(H, 'docs/atlas/sections/one.md', '# One\n');
  writeManifest(H, { version: 1, sections: [] });
  const hSha = commit(H, 'init');
  const atlasH = join(H, 'docs', 'atlas');
  const hGood = { slug: 'one', file: 'sections/one.md', scope: ['src/**'], verifiedAt: hSha };
  g(H, ['branch', 'deadbeef']);

  writeManifest(H, { version: 1, sections: [hGood] });
  run(['stamp', '--atlas', atlasH, '--section', 'one']);
  const movingDigest = readManifest(H); movingDigest.sections[0].verifiedAt = 'deadbeef'; writeManifest(H, movingDigest);
  const u1 = run(['check', '--atlas', atlasH]);
  check('u. a hex-NAMED branch as verifiedAt exits 1 (fail-closed, not FRESH)', u1.status === 1, u1.out);
  check('u. it is reported MALFORMED, naming the ref/moving-pin hazard',
    /!!\s+MALFORMED\s+sections\[0\]\.verifiedAt "deadbeef" looks like an object name but resolves to a REF/.test(u1.out)
    && /could never be reported stale/.test(u1.out), u1.out);
  check('u. it is not silently FRESH', !/FRESH/.test(u1.out), u1.out);
  // The corresponding write path refuses too, so the hazard cannot be stamped in.
  const u2 = run(['stamp', '--atlas', atlasH, '--section', 'one', '--at', 'deadbeef']);
  check('u. stamp --at on a hex-named branch is refused (exit 1)', u2.status === 1, u2.out);
  check('u. the refusal names the same rule', /refusing to stamp: --at "deadbeef" looks like an object name but resolves to a REF/.test(u2.out), u2.out);
  check('u. the refused stamp left verifiedAt untouched', readManifest(H).sections[0].verifiedAt === 'deadbeef', readFileSync(manifestPath(H), 'utf8'));

  // The guard is scoped to sha-CLAIMED values: stamp's default HEAD is legitimately symbolic and
  // still resolves normally.
  const u3 = run(['stamp', '--atlas', atlasH, '--section', 'one']);
  check('u. the default HEAD stamp is unaffected by the guard', u3.status === 0 && readManifest(H).sections[0].verifiedAt === hSha, u3.out);

  // With the ref gone, 'deadbeef' is no longer resolvable at all in this repo, so the value falls
  // through to the ordinary fail-SAFE path: STALE with a reason, exit 0 without --gate. (It would
  // only be a true abbreviated object name if a commit's sha happened to start with those 8 hex
  // digits, which no fixture commit does.)
  g(H, ['branch', '-D', 'deadbeef']);
  writeManifest(H, { version: 1, sections: [{ ...hGood, verifiedAt: 'deadbeef' }] });
  const u4 = run(['check', '--atlas', atlasH]);
  check('u. once the ref is deleted the same value is STALE-unresolvable, not MALFORMED',
    u4.status === 0 && /!!\s+STALE\s+one\s+— verifiedAt 'deadbeef' does not resolve to a commit/.test(u4.out) && !/MALFORMED/.test(u4.out), u4.out);

  // ============================================================ I. atlas as the root's parent
  // relative() returns exactly '..' (no trailing slash) when the atlas dir IS the repo root's
  // parent. That is outside the repo, so no self-exclusion is needed or possible; handing git
  // `:(exclude)..` instead makes it bail out with a fatal.
  const P = mkdtempSync(join(tmpdir(), 'atlas-parent-'));
  cleanupDirs.push(P);
  const PR = join(P, 'repo');
  mkdirSync(PR, { recursive: true });
  g(PR, ['-c', 'init.defaultBranch=main', 'init', '-q']);
  g(PR, ['config', 'user.name', 'Atlas Eval']);
  g(PR, ['config', 'user.email', 'atlas-eval@example.invalid']);
  g(PR, ['config', 'commit.gpgsign', 'false']);
  writeFileSync(join(PR, 'a.js'), 'a\n');
  mkdirSync(join(PR, 'src'), { recursive: true });
  writeFileSync(join(PR, 'src', 'b.js'), 'b\n');
  g(PR, ['add', '-A']);
  g(PR, ['commit', '-q', '-m', 'init']);
  const pSha = g(PR, ['rev-parse', 'HEAD']).trim();
  mkdirSync(join(P, 'sections'), { recursive: true });
  writeFileSync(join(P, 'sections', 'one.md'), '# One\n');
  writeFileSync(join(P, 'MANIFEST.json'),
    JSON.stringify({ version: 1, sections: [{ slug: 'one', file: 'sections/one.md', scope: ['src/**'], verifiedAt: pSha }] }, null, 2) + '\n');
  const v1 = run(['check', '--atlas', P, '--root', PR]);
  check('v. an atlas dir at the repo root\'s parent runs without a git fatal', !/fatal:/.test(v1.out), v1.out);
  check('v. the exclusion is skipped and the section still gets a real verdict',
    v1.status === 0 && /ok\s+FRESH\s+one\b/.test(v1.out), v1.out);
  check('v. the coverage sweep still runs (the root\'s own files are swept)',
    /unmapped top-level path 'a\.js'/.test(v1.out), v1.out);

  // A current-state digest survives moving identical scoped content from worktree to HEAD.
  const W = newRepo('worktree-stamp'); put(W, 'src/app.js', 'export const app = 1;\n'); commit(W, 'base'); const atlasW = join(W, 'docs', 'atlas'); run(['init', '--atlas', atlasW]); run(['add', '--atlas', atlasW, '--section', 'core', '--scope', 'src/**']); put(W, 'src/app.js', 'export const app = 2;\n'); g(W, ['add', 'src/app.js']); run(['stamp', '--atlas', atlasW, '--section', 'core']); commit(W, 'commit identical visible content');
  const worktreeFresh = run(['check', '--atlas', atlasW]); check('w. staged scoped stamp remains FRESH after identical content is committed', worktreeFresh.status === 0 && /ok\s+FRESH\s+core\b/.test(worktreeFresh.out), worktreeFresh.out);
  put(W, 'src/app.js', 'export const app = 3;\n'); g(W, ['add', 'src/app.js']); put(W, 'src/app.js', 'export const app = 2;\n'); const hidden = run(['check', '--atlas', atlasW]); check('w. staged content hidden by restored worktree is STALE', hidden.status === 0 && /!!\s+STALE\s+core\b/.test(hidden.out), hidden.out);
  const refuse = run(['stamp', '--atlas', atlasW, '--section', 'core']); check('w. default stamp refuses scoped unstaged changes', refuse.status === 1 && /unstaged/.test(refuse.out), refuse.out);

  const SM = newRepo('submodule'); const child = newRepo('submodule-child'); put(child, 'a.txt', 'a\n'); const childA = commit(child, 'a'); put(child, 'a.txt', 'b\n'); const childB = commit(child, 'b'); g(child, ['checkout', '-q', childA]); g(SM, ['-c', 'protocol.file.allow=always', 'submodule', 'add', child, 'vendor/child']); commit(SM, 'submodule a'); const atlasSM = join(SM, 'docs', 'atlas'); run(['init', '--atlas', atlasSM]); run(['add', '--atlas', atlasSM, '--section', 'vendor', '--scope', 'vendor/**']); run(['stamp', '--atlas', atlasSM, '--section', 'vendor']); commit(SM, 'stamp vendor'); g(join(SM, 'vendor', 'child'), ['checkout', '-q', childB]); g(SM, ['config', 'diff.ignoreSubmodules', 'all']); const subStale = run(['check', '--atlas', atlasSM]); const subRefuse = run(['stamp', '--atlas', atlasSM, '--section', 'vendor']); check('w. submodule checkout divergence ignores diff.ignoreSubmodules and is STALE', subStale.status === 0 && /!!\s+STALE\s+vendor\b/.test(subStale.out), subStale.out); check('w. default stamp refuses visible submodule divergence', subRefuse.status === 1 && /unstaged/.test(subRefuse.out), subRefuse.out);
  g(W, ['reset', '--hard', 'HEAD']);
  g(W, ['update-index', '--assume-unchanged', 'src/app.js']); put(W, 'src/app.js', 'export const app = 4;\n');
  const assumed = run(['check', '--atlas', atlasW]); check('w. assume-unchanged cannot hide a scoped edit from digest freshness', assumed.status === 0 && /!!\s+STALE\s+core\b/.test(assumed.out), assumed.out);
  const assumedStamp = run(['stamp', '--atlas', atlasW, '--section', 'core']); check('w. default stamp refuses assume-unchanged ambiguity', assumedStamp.status === 1 && /cannot calculate scoped tracked-state digest/.test(assumedStamp.out), assumedStamp.out);
  g(W, ['update-index', '--no-assume-unchanged', 'src/app.js']); g(W, ['checkout', '--', 'src/app.js']);
  g(W, ['update-index', '--skip-worktree', 'src/app.js']);
  const skipped = run(['check', '--atlas', atlasW]); check('w. skip-worktree state cannot yield digest FRESH', skipped.status === 0 && /!!\s+STALE\s+core\b/.test(skipped.out), skipped.out);
  g(W, ['update-index', '--no-skip-worktree', 'src/app.js']);

  // Exact scope declarations are part of the digest even when they currently select the same files.
  const T = newRepo('scope-binding'); put(T, 'src/app.js', 'export const app = 1;\n'); commit(T, 'base'); const atlasT = join(T, 'docs', 'atlas'); run(['init', '--atlas', atlasT]); run(['add', '--atlas', atlasT, '--section', 'core', '--scope', 'src/**']); run(['stamp', '--atlas', atlasT, '--section', 'core']); commit(T, 'stamp');
  const narrowed = readManifest(T); narrowed.sections[0].scope = ['src/app.js']; writeManifest(T, narrowed);
  const scopeChanged = run(['check', '--atlas', atlasT]); check('w. changing a scope declaration is STALE even when it selects the same file', scopeChanged.status === 0 && /!!\s+STALE\s+core\b/.test(scopeChanged.out), scopeChanged.out);

  // A digest stamp survives a squash-like commit that has identical content but unrelated history.
  const S = newRepo('squash');
  put(S, 'src/app.js', 'export const app = 1;\n'); commit(S, 'base');
  const atlasS = join(S, 'docs', 'atlas'); run(['init', '--atlas', atlasS]);
  run(['add', '--atlas', atlasS, '--section', 'core', '--scope', 'src/**']);
  run(['stamp', '--atlas', atlasS, '--section', 'core']); commit(S, 'feature stamp');
  const stamped = readManifest(S).sections[0]; const tree = g(S, ['rev-parse', 'HEAD^{tree}']).trim();
  const squash = g(S, ['commit-tree', tree, '-m', 'squash equivalent tree']).trim(); g(S, ['reset', '--hard', squash]);
  g(S, ['reflog', 'expire', '--expire=now', '--all']); g(S, ['gc', '--prune=now']);
  let originalPinGone = false; try { g(S, ['cat-file', '-e', `${stamped.verifiedAt}^{commit}`]); } catch { originalPinGone = true; }
  check('w. squash proof removes the original verifiedAt commit', originalPinGone, stamped.verifiedAt);
  const squashFresh = run(['check', '--atlas', atlasS]);
  check('w. verifiedDigest remains FRESH after an equivalent-tree squash commit with an unresolvable commit pin', squashFresh.status === 0 && /ok\s+FRESH\s+core\b/.test(squashFresh.out) && readManifest(S).sections[0].verifiedDigest === stamped.verifiedDigest, squashFresh.out);
  put(S, 'src/app.js', 'export const app = 2;\n');
  const squashStale = run(['check', '--atlas', atlasS]);
  check('w. verifiedDigest remains scope-aware and goes STALE on scoped content change', squashStale.status === 0 && /!!\s+STALE\s+core\b/.test(squashStale.out), squashStale.out);

  // ============================================================ J. claims
  // A claim is a `path:line` citation in a section's prose. `stamp` records one per citation with
  // an anchor copied verbatim from the cited line; `check` classifies them through the register
  // classifier, so a section whose scope moved keeps the claims that did not.
  const CL = newRepo('claims');
  put(CL, 'src/app.js', 'export const app = 1;\nexport function boot() { return app; }\n');
  put(CL, 'src/util.js', 'export const util = 1;\n');
  put(CL, 'tools/build.sh', 'echo build\n');
  commit(CL, 'init');
  const atlasCL = join(CL, 'docs', 'atlas');
  run(['init', '--atlas', atlasCL]);
  run(['add', '--atlas', atlasCL, '--section', 'core', '--scope', 'src/**']);
  run(['add', '--atlas', atlasCL, '--section', 'tools', '--scope', 'tools/**']);
  put(CL, 'docs/atlas/sections/core.md',
    '# Core\n\nCharter: the src tree.\n\nBoot resolves the module constant, at src/app.js:2.\n'
    + 'The sibling constant is deliberately separate, at src/util.js:1.\n');
  commit(CL, 'atlas');
  const y1 = run(['stamp', '--atlas', atlasCL, '--section', 'core']);
  run(['stamp', '--atlas', atlasCL, '--section', 'tools']);
  check('y. stamp reports the claim count it recorded', /\(atlas\) stamped core: \S+ -> [0-9a-f]{7} \(2 claim\(s\)\)/.test(y1.out), y1.out);
  const clClaims = JSON.parse(readFileSync(join(atlasCL, 'MANIFEST.json'), 'utf8')).sections.find((s) => s.slug === 'core').claims;
  check('y. a section citing two lines records two claims',
    Array.isArray(clClaims) && clClaims.length === 2
    && clClaims[0].file === 'src/app.js' && clClaims[0].line === 2
    && clClaims[1].file === 'src/util.js' && clClaims[1].line === 1, JSON.stringify(clClaims));
  check('y. each claim carries an anchor that is a verbatim substring of its cited line',
    clClaims.every((c) => typeof c.anchor === 'string' && c.anchor.length > 0 && c.anchor.length <= 80 && !c.anchor.includes('`'))
    && readFileSync(join(CL, 'src', 'app.js'), 'utf8').split('\n')[1].includes(clClaims[0].anchor)
    && readFileSync(join(CL, 'src', 'util.js'), 'utf8').split('\n')[0].includes(clClaims[1].anchor), JSON.stringify(clClaims));
  const y2 = run(['check', '--atlas', atlasCL]);
  check('y. every claim reads fresh right after the stamp', /claims: 2 fresh, 0 moved, 0 drifted, 0 gone/.test(y2.out), y2.out);
  check('y. a section that cites nothing reports `claims: none`', /claims: none/.test(y2.out), y2.out);
  check('y. the summary counts the claims', /2 claim\(s\), 0 needing re-verification\./.test(y2.out), y2.out);
  check('y. --claims-gate passes while every claim is fresh', run(['check', '--atlas', atlasCL, '--claims-gate']).status === 0);

  // Rewrite the cited line so it still exists but no longer carries the anchor: DRIFTED, the
  // status the register classifier owns.
  put(CL, 'src/app.js', 'export const app = 1;\nexport function boot(flag) { return flag ? app : 0; }\n');
  const y3 = run(['check', '--atlas', atlasCL]);
  check('y. the plain check still reports the digest verdict', y3.status === 0 && /!!\s+STALE\s+core\b/.test(y3.out), y3.out);
  check('y. one claim is drifted and the rest stay fresh', /claims: 1 fresh, 0 moved, 1 drifted, 0 gone/.test(y3.out), y3.out);
  check('y. the drifted claim is named with its file and line', /!!\s+DRIFTED\s+src\/app\.js:2\b/.test(y3.out), y3.out);
  check('y. the untouched claim is not listed as an offender', !/src\/util\.js:1/.test(y3.out), y3.out);
  check('y. the summary counts the drifted claim', /2 claim\(s\), 1 needing re-verification\./.test(y3.out), y3.out);
  const y4 = run(['check', '--atlas', atlasCL, '--claims-gate']);
  check('y. --claims-gate exits 1 on a drifted claim', y4.status === 1 && /--claims-gate: 1 claim/.test(y4.out), y4.out);
  const y5 = run(['check', '--atlas', atlasCL]);
  check('y. without a gate flag a drifted claim is still exit 0 (report-only)', y5.status === 0, y5.out);

  // A cited line that no longer exists is MOVED, and a cited file that is gone is GONE — both come
  // from the same classifier, so the atlas cannot disagree with a findings register about either.
  put(CL, 'src/app.js', 'export const app = 1;\n');
  const y6 = run(['check', '--atlas', atlasCL, '--claims-gate']);
  check('y. a cited line past the end of its file is moved', /claims: 1 fresh, 1 moved, 0 drifted, 0 gone/.test(y6.out) && y6.status === 1, y6.out);
  rmSync(join(CL, 'src', 'util.js'), { force: true });
  const y7 = run(['check', '--atlas', atlasCL]);
  check('y. a cited file that is gone is reported gone', /claims: 0 fresh, 1 moved, 0 drifted, 1 gone/.test(y7.out), y7.out);

  // Whole dot-led and spaced paths must win over plausible suffix decoys.
  const WP = newRepo('whole-path');
  put(WP, '.github/workflows/build.yml', 'name: whole-dot\n');
  put(WP, 'github/workflows/build.yml', 'name: suffix-decoy\n');
  put(WP, 'docs/My Folder/guide.md', '# Whole spaced path\n');
  put(WP, 'Folder/guide.md', '# Suffix decoy\n');
  commit(WP, 'whole path fixtures');
  const atlasWP = join(WP, 'docs', 'atlas');
  run(['init', '--atlas', atlasWP]);
  run(['add', '--atlas', atlasWP, '--section', 'core', '--scope', '.github/**', '--scope', 'docs/My Folder/**']);
  put(WP, 'docs/atlas/sections/core.md', '# Core\n\nCharter: whole paths.\n\nDot is `.github/workflows/build.yml:1`. Spaced is `docs/My Folder/guide.md:1`.\n');
  commit(WP, 'whole path atlas');
  run(['stamp', '--atlas', atlasWP, '--section', 'core']);
  const wholeClaims = readManifest(WP).sections[0].claims;
  check('wp. stamp preserves whole dot-led and spaced paths despite suffix decoys', wholeClaims?.length === 2
    && wholeClaims[0].file === '.github/workflows/build.yml' && wholeClaims[1].file === 'docs/My Folder/guide.md', JSON.stringify(wholeClaims));
  check('wp. whole path claims pass immediately after stamp', run(['check', '--atlas', atlasWP, '--claims-gate']).status === 0);
  put(WP, '.github/workflows/build.yml', 'name: changed-dot\n');
  check('wp. whole dot claim drift fails the claims gate', run(['check', '--atlas', atlasWP, '--claims-gate']).status === 1);
  put(WP, '.github/workflows/build.yml', '\nname: whole-dot\n');
  put(WP, 'docs/My Folder/guide.md', '\n# Whole spaced path\n');
  const retargetWP = run(['retarget', '--atlas', atlasWP]);
  const wholeProse = readFileSync(join(atlasWP, 'sections/core.md'), 'utf8');
  check('wp. retarget moves whole dot-led and spaced citations', retargetWP.status === 0
    && wholeProse.includes('.github/workflows/build.yml:2') && wholeProse.includes('docs/My Folder/guide.md:2'), retargetWP.out);
  put(WP, 'Folder/guide.md', '\n# Whole spaced path\n');
  commit(WP, 'retarget whole paths');
  run(['stamp', '--atlas', atlasWP, '--section', 'core']);
  rmSync(join(WP, 'docs/My Folder/guide.md'));
  check('wp. a missing spaced literal never rebinds to an identical suffix decoy', run(['check', '--atlas', atlasWP, '--claims-gate']).status === 1);
  run(['stamp', '--atlas', atlasWP, '--section', 'core', '--at', 'HEAD']);
  const missingClaims = readManifest(WP).sections[0].claims;
  check('wp. restamping a missing quoted spaced literal preserves its whole path', missingClaims?.some((claim) => claim.file === 'docs/My Folder/guide.md'), JSON.stringify(missingClaims));
  rmSync(join(WP, '.github/workflows/build.yml'));
  check('wp. a missing whole path remains gated despite its suffix decoy', run(['check', '--atlas', atlasWP, '--claims-gate']).status === 1);

  // A malformed claim is a manifest that cannot be read, not a section that aged out: fail closed.
  const clm = JSON.parse(readFileSync(join(atlasCL, 'MANIFEST.json'), 'utf8'));
  clm.sections.find((s) => s.slug === 'core').claims = [{ file: 'src/app.js', line: 0 }];
  writeFileSync(join(atlasCL, 'MANIFEST.json'), JSON.stringify(clm, null, 2) + '\n');
  const y8 = run(['check', '--atlas', atlasCL]);
  check('y. a claim with a non-positive line is MALFORMED and exits 1',
    y8.status === 1 && /!!\s+MALFORMED\s+sections\[0\]\.claims\[0\]\.line/.test(y8.out), y8.out);
  clm.sections.find((s) => s.slug === 'core').claims = [{ file: 'src/app.js', line: 1, anchor: 'has a ` backtick' }];
  writeFileSync(join(atlasCL, 'MANIFEST.json'), JSON.stringify(clm, null, 2) + '\n');
  const y9 = run(['check', '--atlas', atlasCL]);
  check('y. a backtick in an anchor is MALFORMED (the register delimits anchors with backticks)',
    y9.status === 1 && /!!\s+MALFORMED\s+sections\[0\]\.claims\[0\]\.anchor/.test(y9.out), y9.out);

  // A moved anchor is a line-number edit, not a judgment. retarget rewrites that citation and
  // leaves a deleted or repeated anchor for a person. It does not stamp and it does not rewrite
  // the manifest.
  const RT = newRepo('retarget');
  put(RT, 'src/app.js', 'export const app = 1;\nexport function boot() { return app; }\n');
  commit(RT, 'init');
  const atlasRT = join(RT, 'docs', 'atlas');
  run(['init', '--atlas', atlasRT]);
  run(['add', '--atlas', atlasRT, '--section', 'core', '--scope', 'src/**']);
  put(RT, 'docs/atlas/sections/core.md', '# Core\n\nCharter: the src tree.\n\nBoot is src/app.js:2.\n');
  commit(RT, 'atlas');
  run(['stamp', '--atlas', atlasRT, '--section', 'core']);
  put(RT, 'src/app.js', 'export const app = 1;\nexport const extra = 2;\nexport function boot() { return app; }\n');
  const rtDry = run(['retarget', '--atlas', atlasRT, '--dry-run']);
  const rtProse = () => readFileSync(join(atlasRT, 'sections', 'core.md'), 'utf8');
  check('rt. dry-run names the moved citation and writes nothing',
    rtDry.status === 0 && /src\/app\.js:2 -> 3/.test(rtDry.out) && rtProse().includes('src/app.js:2'), rtDry.out);
  const rt = run(['retarget', '--atlas', atlasRT]);
  check('rt. a unique anchor move rewrites the citation',
    rt.status === 0 && /src\/app\.js:2 -> 3/.test(rt.out) && rtProse().includes('src/app.js:3') && !rtProse().includes('src/app.js:2'), rt.out);
  check('rt. retarget does not rewrite the manifest claim',
    JSON.parse(readFileSync(join(atlasRT, 'MANIFEST.json'), 'utf8')).sections[0].claims[0].line === 2);
  const rtAgain = run(['retarget', '--atlas', atlasRT]);
  check('rt. a second run is a no-op once the prose cites the new line',
    rtAgain.status === 0 && /0 citation\(s\) moved/.test(rtAgain.out) && rtProse().includes('src/app.js:3'), rtAgain.out);
  put(RT, 'docs/atlas/sections/core.md', '# Core\n\nCharter: the src tree.\n\nBoot is src/app.js:2.\n');
  put(RT, 'src/app.js', 'export const app = 1;\nexport const extra = 2;\nexport function start() { return app; }\n');
  const rtGone = run(['retarget', '--atlas', atlasRT]);
  check('rt. a deleted anchor stays for judgment and the prose is unchanged',
    rtGone.status === 1 && /anchor is not in the file/.test(rtGone.out) && rtProse().includes('src/app.js:2'), rtGone.out);
  put(RT, 'src/app.js', 'export const moved = 0;\nexport const also = 1;\nexport function boot() { return app; }\nexport function boot() { return app; }\n');
  const rtMany = run(['retarget', '--atlas', atlasRT]);
  check('rt. an anchor on two lines stays for judgment',
    rtMany.status === 1 && /anchor is on 2 lines/.test(rtMany.out) && rtProse().includes('src/app.js:2'), rtMany.out);

  // ============================================================ AA. manifest style preservation
  // A target repo's formatter or linter may own JSON style, and the atlas writer creates the
  // manifest, so a rewrite lands in the style the file already carries rather than imposing one.
  const ST = newRepo('style');
  put(ST, 'src/app.js', 'export const app = 1;\n');
  commit(ST, 'init');
  const atlasST = join(ST, 'docs', 'atlas');
  run(['init', '--atlas', atlasST]);
  const stInit = readFileSync(join(atlasST, 'MANIFEST.json'), 'utf8');
  check('aa. a fresh init writes two-space indent, LF, and exactly one trailing newline',
    stInit === '{\n  "version": 1,\n  "sections": []\n}\n', JSON.stringify(stInit));
  run(['add', '--atlas', atlasST, '--section', 'core', '--scope', 'src/**']);
  put(ST, 'docs/atlas/sections/core.md', '# Core\n\nCharter: the src tree.\n\nThe constant lives at src/app.js:1.\n');
  commit(ST, 'atlas');
  // Re-style the manifest the way a four-space CRLF formatter would leave it.
  writeFileSync(join(atlasST, 'MANIFEST.json'),
    JSON.stringify(JSON.parse(readFileSync(join(atlasST, 'MANIFEST.json'), 'utf8')), null, 4).replace(/\n/g, '\r\n') + '\r\n');
  const l1 = run(['stamp', '--atlas', atlasST, '--section', 'core', '--root', ST], ST);
  check('aa. stamp over a four-space CRLF manifest exits 0', l1.status === 0, l1.out);
  const stAfter = readFileSync(join(atlasST, 'MANIFEST.json'), 'utf8');
  check('aa. stamp preserves the four-space indent', /\r\n {4}"version": 1,/.test(stAfter), JSON.stringify(stAfter.slice(0, 160)));
  check('aa. stamp preserves CRLF and leaves no lone LF behind', !/(?<!\r)\n/.test(stAfter), JSON.stringify(stAfter.slice(0, 240)));
  check('aa. the restyled manifest still parses and carries the new stamp',
    /^[0-9a-f]{7,40}$/.test(JSON.parse(stAfter).sections[0].verifiedAt), stAfter);

  // ============================================================ AB. uncited comparison advisory
  // A sentence comparing two code sites is only checkable when both sides are cited: one
  // citation registers one claim, and the uncited half can drift with nothing to notice.
  // Advisory only: it changes no verdict and no exit code.
  const UC = newRepo('uncited');
  put(UC, 'src/a.js', 'export const a = 1;\n');
  put(UC, 'src/b.js', 'export const b = 1;\n');
  commit(UC, 'init');
  const atlasUC = join(UC, 'docs', 'atlas');
  run(['init', '--atlas', atlasUC]);
  run(['add', '--atlas', atlasUC, '--section', 'core', '--scope', 'src/**']);
  const ucProse = (body) => put(UC, 'docs/atlas/sections/core.md', `# Core\n\nCharter: the src tree.\n\n${body}\n`);

  ucProse('The two guards are identical, at src/a.js:1.');
  const m1 = run(['check', '--atlas', atlasUC]);
  check('ab. a comparison carrying one citation prints the advisory under its section',
    /!! uncited comparison: The two guards are identical, at src\/a\.js:1\./.test(m1.out), m1.out);
  check('ab. the summary line counts it', /1 uncited comparison\(s\)\./.test(m1.out), m1.out);
  check('ab. the advisory alone still exits 0', m1.status === 0, m1.out);
  check('ab. --claims-gate is unmoved by the advisory',
    run(['check', '--atlas', atlasUC, '--claims-gate']).status === 0);

  ucProse('The two guards are identical, at src/a.js:1 and src/b.js:1.');
  const m2 = run(['check', '--atlas', atlasUC]);
  check('ab. the same sentence citing both sites prints nothing', !/uncited comparison/.test(m2.out), m2.out);

  ucProse('The two copies ship byte-identical, at src/a.js:1.');
  const m4 = run(['check', '--atlas', atlasUC]);
  check('ab. a byte-identical parity statement is not a comparison of two sites', !/uncited comparison/.test(m4.out), m4.out);

  ucProse('```\nThe two guards are identical, at src/a.js:1.\n```');
  const m3 = run(['check', '--atlas', atlasUC]);
  check('ab. a comparison cue inside a fenced block prints nothing', !/uncited comparison/.test(m3.out), m3.out);

  // ============================================================ K. graph-derived scope suggestion
  const SC = newRepo('scope-suggest');
  put(SC, 'lib/core.js', 'export const core = 1;\n');
  put(SC, 'src/a.js', "import { core } from '../lib/core.js';\nexport const a = core;\n");
  put(SC, 'src/b.js', "import { core } from '../lib/core.js';\nexport const b = core;\n");
  commit(SC, 'init');
  const atlasSC = join(SC, 'docs', 'atlas');
  run(['init', '--atlas', atlasSC]);
  run(['add', '--atlas', atlasSC, '--section', 'core', '--scope', 'lib/**']);
  commit(SC, 'atlas');
  const emptyIndex = mkdtempSync(join(tmpdir(), 'atlas-noindex-'));
  cleanupDirs.push(emptyIndex);
  const z1 = run(['scope', 'core', '--atlas', atlasSC, '--suggest', '--root', SC], SC, { ...process.env, CODE_OPS_INDEX_DIR: emptyIndex });
  check('z. a missing symbol index exits 1 and says which command builds one',
    z1.status === 1 && /no symbol index/.test(z1.out) && /context-query\.mjs refresh/.test(z1.out), z1.out);
  const indexDir = mkdtempSync(join(tmpdir(), 'atlas-index-'));
  cleanupDirs.push(indexDir);
  const built = runScript(join(REPO, 'scripts', 'context-query.mjs'), ['refresh', '--root', SC], SC, { ...process.env, CODE_OPS_INDEX_DIR: indexDir });
  check('z. the symbol index builds over the fixture', built.status === 0, built.out);
  const z2 = run(['scope', 'core', '--atlas', atlasSC, '--suggest', '--root', SC], SC, { ...process.env, CODE_OPS_INDEX_DIR: indexDir });
  check('z. both importing files are suggested', z2.status === 0 && /\bsrc\/a\.js\b/.test(z2.out) && /\bsrc\/b\.js\b/.test(z2.out), z2.out);
  check('z. they are printed as a pathspec list for `add --scope`', /--scope src\/a\.js --scope src\/b\.js/.test(z2.out), z2.out);
  check('z. a file already inside the scope is never suggested', !/--scope lib\/core\.js/.test(z2.out), z2.out);
  check('z. the suggestion writes nothing',
    JSON.parse(readFileSync(join(atlasSC, 'MANIFEST.json'), 'utf8')).sections[0].scope.join(',') === 'lib/**',
    readFileSync(join(atlasSC, 'MANIFEST.json'), 'utf8'));
  const z3 = run(['scope', 'not-a-section', '--atlas', atlasSC, '--suggest', '--root', SC], SC, { ...process.env, CODE_OPS_INDEX_DIR: indexDir });
  check('z. an unknown slug exits 1 naming the known ones', z3.status === 1 && /unknown section slug: not-a-section/.test(z3.out), z3.out);
  check('z. scope without --suggest exits 2', run(['scope', 'core', '--atlas', atlasSC], SC).status === 2);
  check('z. scope without a slug exits 2', run(['scope', '--atlas', atlasSC, '--suggest'], SC).status === 2);

  // ============================================================ L. per-entry dead scope and scope mismatch
  // A dead entry beside a live one reads STALE on one verdict line; an entry git and the context
  // tools (pathMatchesGlob) read differently prints a mismatch line, never a second verdict.
  const verdictLines = (out, slug) => out.split(/\r?\n/).filter((l) => new RegExp(`^\\s*(?:ok|!!)\\s+(?:FRESH|STALE)\\s+${slug}\\b`).test(l));
  const SP = newRepo('scope-precision');
  put(SP, 'src/a.js', 'a\n');
  put(SP, 'src/sub/c.js', 'c\n');
  put(SP, 'src/app/[industry]/page.js', 'p\n');
  put(SP, 'lib/b.js', 'b\n');
  commit(SP, 'init');
  const atlasSP = join(SP, 'docs', 'atlas');
  run(['init', '--atlas', atlasSP]);
  const spSection = (slug, scope) => {
    put(SP, `docs/atlas/sections/${slug}.md`, `# ${slug}\n`);
    return { slug, file: `sections/${slug}.md`, scope, verifiedAt: 'unverified' };
  };
  const spWrite = (sections) => { writeManifest(SP, { version: 1, sections }); commit(SP, 'atlas'); };

  // ae1. legacy (sha-pinned) section with one dead entry among live ones
  spWrite([spSection('legacy', ['src/a.js', 'nope/**', 'lib/**'])]);
  run(['stamp', '--atlas', atlasSP, '--section', 'legacy', '--at', g(SP, ['rev-parse', 'HEAD']).trim()]);
  const ae1 = run(['check', '--atlas', atlasSP]);
  check('ae. one dead entry among live ones reads STALE, naming the section and the entry',
    verdictLines(ae1.out, 'legacy').length === 1
    && /!!\s+STALE\s+legacy\s+— scope entry 'nope\/\*\*' matches no tracked file \(dead entry: a typo or a moved tree; re-scope and re-stamp\)/.test(ae1.out), ae1.out);
  check('ae. --gate exits non-zero on a dead entry', run(['check', '--atlas', atlasSP, '--gate']).status === 1);

  // ae2. digest-backed section, plus an entry that matches only the atlas directory
  const spDigest = readManifest(SP).sections.map((s) => s);
  spDigest.push(spSection('digest', ['lib/**', 'gone/**', 'docs/atlas/sections/**']));
  writeManifest(SP, { version: 1, sections: spDigest }); commit(SP, 'digest section');
  run(['stamp', '--atlas', atlasSP, '--section', 'digest']);
  commit(SP, 'stamp');
  const ae2 = run(['check', '--atlas', atlasSP, '--gate']);
  check('ae. a digest-backed section with a dead entry reads STALE on exactly one verdict line',
    verdictLines(ae2.out, 'digest').length === 1 && /!!\s+STALE\s+digest\s+— scope entry 'gone\/\*\*' matches no tracked file/.test(ae2.out) && ae2.status === 1, ae2.out);
  check('ae. an entry matching only the atlas dir gets the atlas-directory diagnosis on the same line',
    /scope entry 'docs\/atlas\/sections\/\*\*' matches only the atlas directory \('docs\/atlas'\)/.test(verdictLines(ae2.out, 'digest')[0] ?? ''), ae2.out);

  // ae4. remove the dead entries and restamp: FRESH
  const fixed = readManifest(SP);
  fixed.sections.find((s) => s.slug === 'digest').scope = ['lib/**'];
  fixed.sections.find((s) => s.slug === 'legacy').scope = ['src/a.js', 'lib/**'];
  writeManifest(SP, fixed); commit(SP, 'rescope');
  run(['stamp', '--atlas', atlasSP, '--section', 'digest']);
  run(['stamp', '--atlas', atlasSP, '--section', 'legacy']);
  commit(SP, 'restamp');
  const ae4 = run(['check', '--atlas', atlasSP, '--gate']);
  check('ae. removing the dead entries and restamping reads FRESH',
    /ok\s+FRESH\s+digest\b/.test(ae4.out) && /ok\s+FRESH\s+legacy\b/.test(ae4.out) && ae4.status === 0, ae4.out);
  check('ae. a clean atlas prints no mismatch line and no mismatch count', !/scope mismatch/.test(ae4.out), ae4.out);

  // ae5. git's `*` crosses '/', the context tools' does not: a mismatch, the verdict unchanged
  const mm = readManifest(SP);
  mm.sections.push(spSection('star', ['src/*.js']));
  mm.sections.push(spSection('bracket', ['src/app/[industry]']));
  writeManifest(SP, mm); commit(SP, 'mismatch');
  run(['stamp', '--atlas', atlasSP, '--section', 'star']);
  run(['stamp', '--atlas', atlasSP, '--section', 'bracket']);
  commit(SP, 'stamp mismatch');
  const ae5 = run(['check', '--atlas', atlasSP]);
  check('ae. a mismatching entry prints the mismatch line with both counts',
    /^ {6}!! scope mismatch: 'src\/\*\.js' — git pathspec matches 3 file\(s\), the context tools match 1; first difference: src\/app\/\[industry\]\/page\.js$/m.test(ae5.out), ae5.out);
  check('ae. the mismatch leaves the verdict FRESH, on one verdict line',
    verdictLines(ae5.out, 'star').length === 1 && /ok\s+FRESH\s+star\b/.test(ae5.out), ae5.out);
  check('ae. the summary counts the mismatch, and plain check exits 0',
    /4 section\(s\), 0 stale, \d+ unmapped, 1 scope mismatch\(es\)\./.test(ae5.out) && ae5.status === 0, ae5.out);
  const ae5g = run(['check', '--atlas', atlasSP, '--gate']);
  check('ae. --gate exits non-zero on a mismatch', ae5g.status === 1 && /--gate: 1 scope mismatch/.test(ae5g.out), ae5g.out);
  // ae6. a literal bracket directory with no one-character sibling reads the same both ways
  check('ae. a literal bracket directory both readings agree on prints no mismatch',
    /ok\s+FRESH\s+bracket\b/.test(ae5.out) && !/scope mismatch: 'src\/app\/\[industry\]'/.test(ae5.out), ae5.out);

  // ae7. add refuses a mismatching entry and writes nothing
  const before7 = readFileSync(manifestPath(SP), 'utf8');
  const ae7 = run(['add', '--atlas', atlasSP, '--section', 'wide', '--scope', 'lib/**', '--scope', 'src/app/[!a]*']);
  check('ae. add rejects a mismatching entry with both counts (exit 1)',
    ae7.status === 1 && /scope mismatch: 'src\/app\/\[!a\]\*' — git pathspec matches 1 file\(s\), the context tools match 0/.test(ae7.out), ae7.out);
  check('ae. the rejected add wrote nothing',
    readFileSync(manifestPath(SP), 'utf8') === before7 && !existsSync(join(atlasSP, 'sections', 'wide.md')), ae7.out);

  // ae8. no dead and no mismatching entry: the exact report the tool printed before this check
  // existed (compared byte-for-byte against the pre-change tool when this test was written).
  const clean = readManifest(SP);
  clean.sections = clean.sections.filter((s) => s.slug !== 'star');
  writeManifest(SP, clean); commit(SP, 'drop star');
  const ae8 = run(['check', '--atlas', atlasSP]);
  const headSP = g(SP, ['rev-parse', 'HEAD']).trim().slice(0, 7);
  const norm = ae8.out.replace(/verified (digest|at) [0-9a-f]{7}/g, 'verified $1 X');
  const expected8 = [`# atlas ${atlasSP}  (HEAD ${headSP})`,
    '  ok  FRESH  legacy  (verified digest X; scope: src/a.js, lib/**)', '      claims: none',
    '  ok  FRESH  digest  (verified digest X; scope: lib/**)', '      claims: none',
    '  ok  FRESH  bracket  (verified digest X; scope: src/app/[industry])', '      claims: none',
    '', '3 section(s), 0 stale, 0 unmapped.', ''].join('\n');
  check('ae. a clean manifest prints the pre-change report byte for byte', norm === expected8, ae8.out);

  // ae9. add --root reads the scope against the code repository, not the atlas's own repository.
  // In the atlas repository 'src/*' matches nothing on both readings, so only --root finds the mismatch.
  const AO = newRepo('atlas-own');
  const atlasAO = join(AO, 'atlas');
  run(['init', '--atlas', atlasAO], AO);
  commit(AO, 'atlas');
  const CR = newRepo('code-root');
  put(CR, 'src/a/b.js', 'b\n');
  commit(CR, 'code');
  const beforeAO = readFileSync(join(atlasAO, 'MANIFEST.json'), 'utf8');
  const ae9 = run(['add', '--atlas', atlasAO, '--root', CR, '--section', 's', '--scope', 'src/*'], AO);
  check('ae. add --root rejects an entry that mismatches in the code repository (exit 1)',
    ae9.status === 1 && /scope mismatch: 'src\/\*' — git pathspec matches 1 file\(s\), the context tools match 0/.test(ae9.out), ae9.out);
  check('ae. the rejected add --root wrote nothing',
    readFileSync(join(atlasAO, 'MANIFEST.json'), 'utf8') === beforeAO && !existsSync(join(atlasAO, 'sections', 's.md')), ae9.out);
  const ae9b = run(['add', '--atlas', atlasAO, '--root', CR, '--section', 's', '--scope', 'src'], AO);
  check('ae. add --root accepts an entry both readings agree on (exit 0)', ae9b.status === 0
    && JSON.stringify(JSON.parse(readFileSync(join(atlasAO, 'MANIFEST.json'), 'utf8')).sections.map((s) => s.scope)) === '[["src"]]', ae9b.out);

  // ae10. an atlas outside any repository, run from outside any repository: add proceeds as before.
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

  // ae11. two sections sharing one mismatching entry: one reading, one per-entry git call, and each
  // section keeps its own verdict line and its own mismatch line.
  const SH = newRepo('shared-entry');
  put(SH, 'src/a.js', 'a\n');
  put(SH, 'src/sub/c.js', 'c\n');
  commit(SH, 'init');
  const atlasSH = join(SH, 'docs', 'atlas');
  run(['init', '--atlas', atlasSH]);
  put(SH, 'docs/atlas/sections/one.md', '# one\n');
  put(SH, 'docs/atlas/sections/two.md', '# two\n');
  writeManifest(SH, { version: 1, sections: ['one', 'two'].map((slug) => ({ slug, file: `sections/${slug}.md`, scope: ['src/*.js'], verifiedAt: 'unverified' })) });
  commit(SH, 'atlas');
  run(['stamp', '--atlas', atlasSH, '--section', 'one']);
  run(['stamp', '--atlas', atlasSH, '--section', 'two']);
  commit(SH, 'stamp');
  const ae11 = run(['check', '--atlas', atlasSH, '--stats']);
  const sharedMismatch = ae11.out.match(/^ {6}!! scope mismatch: 'src\/\*\.js' — git pathspec matches 2 file\(s\), the context tools match 1;/gm) ?? [];
  check('ae. two sections sharing an entry each print one verdict and one mismatch line',
    verdictLines(ae11.out, 'one').length === 1 && verdictLines(ae11.out, 'two').length === 1
    && /ok\s+FRESH\s+one\b/.test(ae11.out) && /ok\s+FRESH\s+two\b/.test(ae11.out) && sharedMismatch.length === 2, ae11.out);
  // 12 for two digest-backed sections, one tracked-tree listing that the sweep reuses, and one
  // `ls-files` for the one distinct entry; a reading per section would make it 15.
  check('ae. a shared entry costs one per-entry git call', /git subprocesses: 14\b/.test(ae11.out), ae11.out.match(/git subprocesses: \d+/)?.[0] ?? ae11.out);

  // ============================================================ AF. listings read with -z, atlas filtered in JS
  // Two listing defects. (1) Without `-z`, git C-quotes a path with a non-ASCII character, so the
  // sweep saw a top-level segment named `"src` and a STALE line named a quoted path. (2) `git
  // ls-files -- <entries> :(exclude)<atlas>` can return no file when the exclusion is shorter, in
  // bytes, than the literal directory prefix the entries share (confirmed on git 2.49.0.windows.1), so a
  // live stamped scope read "matches only the atlas directory". Every listing is now `-z` with no
  // exclusion, and atlas paths are removed in JavaScript.
  const CAFE = 'src/café dir/a b.js';
  const LS = newRepo('listing');
  g(LS, ['config', 'core.autocrlf', 'false']);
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
    ['cafedir', ['src/café dir']],     // short shared prefix (`src/`): isolates the quoting defect
    ['cafeglob', ['src/café dir/**']], // 14-byte prefix against the 10-byte `docs/atlas`
    ['single', ['lib/MyFolder/**']],        // the single-entry shape, 13-byte prefix
    ['shared', ['lib/MyFolder/a.js', 'lib/MyFolder/sub/**']], // two entries sharing that prefix
  ].map(([slug, scope]) => run(['add', '--atlas', atlasLS, '--section', slug, ...scope.flatMap((e) => ['--scope', e])]));
  check('af. add accepts every listing-fixture scope', lsAdds.every((r) => r.status === 0), lsAdds.map((r) => r.out).join('\n'));
  commit(LS, 'atlas');
  const lsStamps = ['plain', 'top', 'cafedir', 'cafeglob', 'single', 'shared'].map((slug) => run(['stamp', '--atlas', atlasLS, '--section', slug]));
  check('af. every listing-fixture section stamps', lsStamps.every((r) => r.status === 0), lsStamps.map((r) => r.out).join('\n'));
  commit(LS, 'stamp');
  const af1 = run(['check', '--atlas', atlasLS, '--gate']);
  const freshDigest = (out, slug) => new RegExp(`ok\\s+FRESH\\s+${slug}\\s+\\(verified digest `).test(out);
  check('af. a stamped scope over a non-ASCII spaced directory reads FRESH', freshDigest(af1.out, 'cafedir') && freshDigest(af1.out, 'cafeglob'), af1.out);
  check('af. a single-entry scope with a long literal prefix reads FRESH, not atlas-only', freshDigest(af1.out, 'single') && !/matches only the atlas directory/.test(af1.out), af1.out);
  check('af. two entries sharing a long literal prefix read FRESH', freshDigest(af1.out, 'shared'), af1.out);
  // `top` is covered through top/plain.js. Read without `-z`, the unscoped sibling arrived in
  // git's quoted form, so the sweep saw a second, uncovered segment named `"top`.
  check('af. the sweep reports no quoted top-level segment', !/unmapped top-level path '"/.test(af1.out) && /, 0 unmapped\./.test(af1.out), af1.out.split(/\r?\n/).filter((l) => /advisory|section\(s\)/.test(l)).join('\n'));
  check('af. the listing fixture passes --gate with nothing stale', af1.status === 0 && /6 section\(s\), 0 stale, 0 unmapped\./.test(af1.out), af1.out);
  // The digest and the staleness diff must cover the scoped files: an edit under each scope is
  // STALE, and the line names the real path, not git's quoted form.
  put(LS, CAFE, 'export const cafe = 2;\n');
  put(LS, 'lib/MyFolder/sub/b.js', 'export const b = 2;\n');
  const af2 = run(['check', '--atlas', atlasLS]);
  const staleNaming = (out, slug, path) => verdictLines(out, slug).some((l) => /!!\s+STALE/.test(l) && l.includes(`1 scoped path(s) changed since`) && l.endsWith(`: ${path}`));
  check('af. a STALE line names a non-ASCII path unquoted', staleNaming(af2.out, 'cafedir', CAFE), verdictLines(af2.out, 'cafedir').join('\n'));
  check('af. an edit under the long-prefix non-ASCII scope is STALE and names the path', staleNaming(af2.out, 'cafeglob', CAFE), verdictLines(af2.out, 'cafeglob').join('\n'));
  check('af. an edit under the long-prefix scopes is STALE and names the path', staleNaming(af2.out, 'single', 'lib/MyFolder/sub/b.js') && staleNaming(af2.out, 'shared', 'lib/MyFolder/sub/b.js'), af2.out);
  check('af. a section the edits do not touch stays FRESH', freshDigest(af2.out, 'plain'), af2.out);

  // ---- ag. a digest stamped by the tool before this change still matches --------
  // Both digests below were written by `stamp` from scripts/atlas-check.mjs at b918ae22, the commit
  // before the listings changed, over exactly this fixture. Neither scope is in the affected
  // region: `src/**` matches no atlas file, and `docs/**` covers the atlas directory, which git's
  // exclusion removed then and the JavaScript filter removes now. Byte-identical input, same digest.
  const PIN = newRepo('digest-pin');
  g(PIN, ['config', 'core.autocrlf', 'false']);
  put(PIN, 'src/app.js', 'export const app = 1;\n');
  put(PIN, 'src/util.js', 'export const util = 1;\n');
  put(PIN, 'docs/guide.md', '# guide\n');
  commit(PIN, 'init');
  const atlasPIN = join(PIN, 'docs', 'atlas');
  run(['init', '--atlas', atlasPIN]);
  run(['add', '--atlas', atlasPIN, '--section', 'core', '--scope', 'src/**']);
  run(['add', '--atlas', atlasPIN, '--section', 'documentation', '--scope', 'docs/**']);
  commit(PIN, 'atlas');
  const BASE_DIGESTS = {
    core: '27b36e43851b2ac990e1a02bc780aa2a2763b4898089c368ac25d396efd29a86',
    documentation: 'd4f6ff36f51806c6226b04cf594455e112d768a687ae5e38fb730cfa221a776f',
  };
  const pinned = readManifest(PIN);
  const pinHead = g(PIN, ['rev-parse', 'HEAD']).trim();
  for (const s of pinned.sections) { s.verifiedAt = pinHead; s.verifiedDigest = BASE_DIGESTS[s.slug]; }
  writeManifest(PIN, pinned);
  const ag1 = run(['check', '--atlas', atlasPIN, '--gate']);
  check('ag. digests stamped at the base commit still read FRESH', ag1.status === 0 && freshDigest(ag1.out, 'core') && freshDigest(ag1.out, 'documentation'), ag1.out);
  const restamp = ['core', 'documentation'].map((slug) => run(['stamp', '--atlas', atlasPIN, '--section', slug]));
  const restamped = Object.fromEntries(readManifest(PIN).sections.map((s) => [s.slug, s.verifiedDigest]));
  check('ag. a restamp writes the same digests the base commit wrote', restamp.every((r) => r.status === 0) && restamped.core === BASE_DIGESTS.core && restamped.documentation === BASE_DIGESTS.documentation, JSON.stringify(restamped));

  // ============================================================ D. usage errors
  check('n. no subcommand exits 2', run([]).status === 2);
  check('n. an unknown subcommand exits 2', run(['frobnicate', '--atlas', atlasC]).status === 2);
  check('n. an unknown flag exits 2', run(['check', '--atlas', atlasC, '--bogus', 'x']).status === 2);
  check('n. a flag with no value exits 2', run(['check', '--atlas']).status === 2);
  check('n. check without --atlas exits 2', run(['check']).status === 2);
  check('n. stamp without --section exits 2', run(['stamp', '--atlas', atlasC]).status === 2);
  check('n. inbox without --note exits 2', run(['inbox', '--atlas', atlasC]).status === 2);
  check('n. add without --scope exits 2', run(['add', '--atlas', atlasC, '--section', 'two']).status === 2);
  check('n. add without --section exits 2', run(['add', '--atlas', atlasC, '--scope', 'src/**']).status === 2);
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
