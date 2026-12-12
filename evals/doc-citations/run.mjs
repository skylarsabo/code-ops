#!/usr/bin/env node
// Regression coverage for manifest-routed line and commit citation checks.
import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, mkdirSync, readFileSync, rmSync } from 'node:fs';
import { join, resolve, dirname } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { tally, withDetail } from '../harness.mjs';

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const SCRIPT = join(REPO, 'scripts', 'check-doc-citations.mjs');
const RECORD_LIB = join(REPO, 'scripts', 'record-lib.mjs');
const work = mkdtempSync(join(tmpdir(), 'coh-doc-citations-'));
const { fails: failures, check } = tally(withDetail);
const run = (script, cwd, args = [], nodeArgs = []) => {
  try { return { status: 0, out: execFileSync(process.execPath, [...nodeArgs, script, ...args], { cwd, encoding: 'utf8' }) }; }
  catch (error) { return { status: error.status ?? 1, out: `${error.stdout || ''}${error.stderr || ''}` }; }
};
const git = (args, cwd) => execFileSync('git', ['-c', 'core.autocrlf=false', ...args], { cwd, encoding: 'utf8' }).trim();
function buildCase(name, currentBody, ignoredBody = '') {
  const root = join(work, name);
  mkdirSync(join(root, 'scripts'), { recursive: true });
  mkdirSync(join(root, 'project-docs', '98 System'), { recursive: true });
  mkdirSync(join(root, 'project-docs', 'Reference'), { recursive: true });
  mkdirSync(join(root, 'project-docs', 'Ignored'), { recursive: true });
  mkdirSync(join(root, 'source', 'Interior Space'), { recursive: true });
  writeFileSync(join(root, 'scripts', 'check-doc-citations.mjs'), readFileSync(SCRIPT));
  writeFileSync(join(root, 'scripts', 'record-lib.mjs'), readFileSync(RECORD_LIB));
  writeFileSync(join(root, 'scripts', 'target.mjs'), Array.from({ length: 10 }, (_, i) => `// ${i + 1}`).join('\n') + '\n');
  writeFileSync(join(root, 'source', 'Interior Space', 'target.mjs'), '// spaced directory\n');
  writeFileSync(join(root, 'project-docs', 'Reference', 'test.md'), currentBody);
  writeFileSync(join(root, 'project-docs', 'Ignored', 'ignored.md'), ignoredBody);
  writeFileSync(join(root, 'project-docs', '98 System', 'DOCS_MANIFEST.json'), `${JSON.stringify({ version: 1, hub: 'project-docs', domains: [
    { id: 'reference', path: 'Reference', status: 'current', sources: [], sourceDigest: '', contentDigest: '' },
    { id: 'ignored', path: 'Ignored', status: 'not-applicable', evidence: 'The ignored target is deliberately included in this regression fixture.', sources: [], sourceDigest: '', contentDigest: '' },
  ] }, null, 2)}\n`);
  git(['init', '--quiet', '-b', 'main'], root);
  git(['add', '-A'], root);
  git(['-c', 'user.email=eval@example.com', '-c', 'user.name=Eval', 'commit', '-qm', 'seed'], root);
  return { root, script: join(root, 'scripts', 'check-doc-citations.mjs'), head: git(['rev-parse', 'HEAD'], root) };
}
const TARGET = (f) => join(f.root, 'scripts', 'target.mjs');
const DOC = (f) => join(f.root, 'project-docs', 'Reference', 'test.md');
function commitTopic(f, message) {
  git(['add', '-A'], f.root);
  git(['-c', 'user.email=eval@example.com', '-c', 'user.name=Eval', 'commit', '-qm', message], f.root);
}
function insertAbove(f, lines) {
  const rows = readFileSync(TARGET(f), 'utf8').split('\n');
  rows.splice(0, 0, ...lines);
  writeFileSync(TARGET(f), rows.join('\n'));
}
function editTarget(f, from, to) { writeFileSync(TARGET(f), readFileSync(TARGET(f), 'utf8').replace(from, to)); }
function setCurrentBody(fixture, body) { writeFileSync(join(fixture.root, 'project-docs', 'Reference', 'test.md'), body); }
try {
  {
    const f = buildCase('valid', 'See `scripts/target.mjs:3`, `scripts/target.mjs:2-9`, and `source/Interior Space/target.mjs:1`.\n');
    const r = run(f.script, f.root);
    check('manifest targets pass valid citations', r.status === 0 && r.out.includes('manifest-owned'), r.out);
  }
  {
    const f = buildCase('manifest-v2', 'See `scripts/target.mjs:3`.\n');
    const path = join(f.root, 'project-docs', '98 System', 'DOCS_MANIFEST.json');
    const manifest = JSON.parse(readFileSync(path, 'utf8'));
    Object.assign(manifest, { version: 2, runs: { tracking: 'ignored' }, recordCollections: [], legacyPaths: [] });
    writeFileSync(path, `${JSON.stringify(manifest, null, 2)}\n`);
    check('manifest v2 targets receive the same citation gate', run(f.script, f.root).status === 0);
  }
  {
    const f = buildCase('manifest-v3', 'See `scripts/target.mjs:3`.\n');
    const path = join(f.root, 'project-docs', '98 System', 'DOCS_MANIFEST.json');
    const manifest = JSON.parse(readFileSync(path, 'utf8'));
    Object.assign(manifest, { version: 3, runs: { tracking: 'ignored', retain: [] }, recordCollections: [], legacyPaths: [],
      drafts: { maxAgeDays: 21, statuses: ['draft'] }, state: {} });
    writeFileSync(path, `${JSON.stringify(manifest, null, 2)}\n`);
    const ok = run(f.script, f.root);
    check('manifest v3 targets receive the same citation gate', ok.status === 0 && ok.out.includes('manifest-owned'), ok.out);
    setCurrentBody(f, 'See `scripts/nope.mjs:1`.\n');
    const bad = run(f.script, f.root);
    check('manifest v3 targets still fail closed on a broken citation', bad.status === 1 && bad.out.includes('target file does not exist'), bad.out);
    writeFileSync(path, `${JSON.stringify({ ...manifest, version: 4 }, null, 2)}\n`);
    const unknown = run(f.script, f.root);
    check('unknown manifest versions still fail closed', unknown.status === 2 && unknown.out.includes('invalid version'), unknown.out);
  }
  {
    const f = buildCase('not-applicable', '# Current\n', 'Broken `scripts/nope.mjs:999` in recorded non-applicability evidence.\n');
    const r = run(f.script, f.root);
    check('not-applicable target remains citation-gated', r.status === 1 && r.out.includes('target file does not exist'), r.out);
  }
  {
    const f = buildCase('oob', 'See `scripts/target.mjs:11`.\n');
    const r = run(f.script, f.root);
    check('out-of-bounds citation fails closed', r.status === 1 && r.out.includes("exceeds target's 10 line(s)"), r.out);
  }
  {
    const f = buildCase('missing', 'See `scripts/nope.mjs:1`.\n');
    const r = run(f.script, f.root);
    check('missing citation target fails closed', r.status === 1 && r.out.includes('target file does not exist'), r.out);
  }
  {
    const f = buildCase('bracket-missing', 'See [scripts/nope.mjs:1] for details.\n');
    const r = run(f.script, f.root);
    check('bracketed citation is detected', r.status === 1 && r.out.includes('scripts/nope.mjs:1'), r.out);
  }
  {
    const f = buildCase('bare-prose', 'See scripts/target.mjs:3 for details.\n');
    check('preceding prose is not swallowed into bare citation', run(f.script, f.root).status === 0);
  }
  {
    const f = buildCase('spaced-filename', 'A filename with spaces is prose, not a citation: `scripts/missing target.mjs:1`.\n');
    check('spaces are allowed only in interior directory segments', run(f.script, f.root).status === 0);
  }
  {
    const f = buildCase('fence', '```text\nscripts/nope.mjs:999\n```\n');
    check('fenced line citation is ignored', run(f.script, f.root).status === 0);
  }
  {
    const f = buildCase('range', 'See `scripts/target.mjs:9-2`.\n');
    const r = run(f.script, f.root);
    check('inverted range fails closed', r.status === 1 && r.out.includes('range end 2 is before start 9'), r.out);
  }
  {
    const f = buildCase('flag', '# Fixture\n');
    check('unknown flag exits two', run(f.script, f.root, ['--verbose']).status === 2);
  }
  {
    const f = buildCase('commit-forms', '# Evidence\n');
    setCurrentBody(f, `Verified-at: ${f.head}\nOBSOLETE-AT: ${f.head.slice(0, 7)}\nImplementation evidence: commit \`${f.head}\`\n`);
    check('reachable commits pass all three field forms', run(f.script, f.root).status === 0);
  }

  // Count actual reads and Git calls in a throwaway checkout. Let the real operations
  // run, including the failures. A fixture may edit the target just after the first read.
  function observedRun(f, afterRead = '') {
    const probe = join(f.root, 'probe.cjs');
    writeFileSync(probe, `
      const fs = require('node:fs'), cp = require('node:child_process');
      const read = fs.readFileSync, exec = cp.execFileSync;
      const counts = { reads: 0, lookups: 0, ancestors: 0 };
      fs.readFileSync = function (file, ...rest) {
        const value = read(file, ...rest);
        if (typeof file === 'string' && require('node:path').basename(file) === 'target.mjs' && ++counts.reads === 1) {
          ${afterRead}
        }
        return value;
      };
      cp.execFileSync = function (cmd, args, ...rest) {
        if (cmd === 'git' && args[0] === 'rev-parse' && args.at(-1).endsWith('^{commit}') && !args.at(-1).startsWith('HEAD')) counts.lookups++;
        if (cmd === 'git' && args.includes('--is-ancestor')) counts.ancestors++;
        return exec(cmd, args, ...rest);
      };
      require('node:module').syncBuiltinESMExports();
      process.on('exit', () => fs.writeFileSync('counts.json', JSON.stringify(counts)));
    `);
    const result = run(f.script, f.root, [], ['--require', probe]);
    return { ...result, ...JSON.parse(readFileSync(join(f.root, 'counts.json'), 'utf8')) };
  }
  {
    const f = buildCase('repeated-citations', '', 'scripts/target.mjs:10\n');
    setCurrentBody(f, `scripts/target.mjs:1-9\nscripts/target.mjs:4\nVerified-at: ${f.head}\nOBSOLETE-AT: ${f.head}\nVerified-at: ${f.head}\n`);
    const clean = observedRun(f);
    check('one scan rechecks each shared count and successful commit once',
      clean.status === 0 && clean.reads === 2 && clean.lookups === 2 && clean.ancestors === 2, JSON.stringify(clean));
    const drift = observedRun(f, "fs.writeFileSync(file, '// one line');");
    check('a changed target invalidates the count during a scan', drift.status === 1
      && drift.out.includes('line 9 exceeds') && drift.out.includes('line 4 exceeds'), drift.out);
    const repeat = observedRun(f);
    check('the next scan reloads every input and reports each broken range', repeat.status === 1
      && repeat.lookups === 2 && repeat.out.includes('3 violation(s)'), repeat.out);
    setCurrentBody(f, `Verified-at: ${f.head}\nVerified-at: ${f.head} trailing\nVerified-at: deadbee\nOBSOLETE-AT: deadbee\n`);
    const bad = run(f.script, f.root);
    check('a valid citation never masks malformed or repeated failures', bad.status === 1 && bad.out.includes('trailing content')
      && (bad.out.match(/does not resolve/g) ?? []).length === 2, bad.out);
  }
  {
    const f = buildCase('same-metadata', 'scripts/target.mjs:1\nscripts/target.mjs:10\n');
    const drift = observedRun(f, `
      const stat = fs.statSync, old = stat(file, { bigint: true });
      fs.statSync = (path, options) => path === file ? old : stat(path, options);
      require('node:module').syncBuiltinESMExports();
      fs.writeFileSync(file, 'x'.repeat(value.length));
    `);
    check('stale metadata cannot make a shortened target pass', drift.status === 2 && drift.out.includes('line count changed'), drift.out);
  }
  {
    const f = buildCase('head-drift', '# Fixture\n');
    setCurrentBody(f, `Verified-at: ${f.head}\nscripts/target.mjs:1\nOBSOLETE-AT: ${f.head}\n`);
    const moved = observedRun(f, "exec('git', ['-c','user.name=eval','-c','user.email=eval@example.com','commit','--allow-empty','-qm','move']);");
    check('a HEAD change while reusing commit checks fails closed', moved.status === 2 && moved.out.includes('HEAD changed'), moved.out);
  }
  for (const shadow of [true, false]) {
    const f = buildCase(shadow ? 'tag-drift' : 'ancestry-drift', '# Fixture\n');
    const id = shadow ? f.head.slice(0, 7) : f.head;
    setCurrentBody(f, `Verified-at: ${id}\nscripts/target.mjs:1\nOBSOLETE-AT: ${id}\n`);
    commitTopic(f, 'cite parent');
    const before = git(['rev-parse', 'HEAD'], f.root);
    const changed = observedRun(f, shadow
      ? `exec('git', ['update-ref', 'refs/tags/${id}', 'HEAD']);`
      : "fs.writeFileSync('.git/shallow', exec('git', ['rev-parse', 'HEAD']));");
    check(`revalidate ${shadow ? 'short ID resolution' : 'ancestry'} even when HEAD stays fixed`,
      git(['rev-parse', 'HEAD'], f.root) === before && changed.status === 2 && changed.out.includes('commit evidence changed'), changed.out);
  }
  {
    const f = buildCase('missing-commit', 'Verified-at: 0000000000000000000000000000000000000000\n');
    const r = run(f.script, f.root);
    check('missing commit fails closed', r.status === 1 && r.out.includes('does not resolve'), r.out);
  }
  {
    const f = buildCase('malformed-commit', 'Verified-at:\nVerified-at: abcdef\nOBSOLETE-AT: deadbeeZ\nImplementation evidence: commit `1234567` trailing\n');
    const r = run(f.script, f.root);
    check('missing, malformed, and trailing values fail closed', r.status === 1 && r.out.includes('is missing') && r.out.includes('at least 7') && r.out.includes('must be hexadecimal') && r.out.includes('trailing content'), r.out);
  }
  {
    const f = buildCase('overlong-commit', '# Evidence\n');
    setCurrentBody(f, `Verified-at: ${f.head}0\n`);
    const r = run(f.script, f.root);
    check('overlong full object ID fails closed', r.status === 1 && r.out.includes('exceeds this repository'), r.out);
  }
  {
    const f = buildCase('unreachable-commit', '# Evidence\n');
    git(['checkout', '--orphan', 'orphan'], f.root);
    git(['rm', '-rf', '.'], f.root);
    writeFileSync(join(f.root, 'orphan.txt'), 'orphan\n');
    git(['add', 'orphan.txt'], f.root);
    git(['-c', 'user.email=eval@example.com', '-c', 'user.name=Eval', 'commit', '-qm', 'orphan'], f.root);
    const orphan = git(['rev-parse', 'HEAD'], f.root);
    git(['checkout', '--quiet', 'main'], f.root);
    setCurrentBody(f, `Verified-at: ${orphan}\n`);
    const r = run(f.script, f.root);
    check('present but unreachable commit fails durable reachability', r.status === 1 && r.out.includes('not a durable ancestor'), r.out);
  }
  {
    const f = buildCase('commit-fence-pin', '```text\nVerified-at: deadbeef\n```\n~~~text\nVerified-at: deadbeef\n~~~\n````text\n```\nVerified-at: deadbeef\n````\nDependency pin: package@deadbeef\n');
    check('backtick and tilde fences plus third-party at-pins are inert', run(f.script, f.root).status === 0);
  }
  {
    const f = buildCase('commit-inline-code', 'Literal `Verified-at: deadbeef` remains an example.\n');
    check('closed inline-code fields are inert', run(f.script, f.root).status === 0);
    setCurrentBody(f, 'Unmatched ` then Verified-at: deadbeef\n');
    const r = run(f.script, f.root);
    check('unmatched backticks cannot suppress live fields', r.status === 1 && r.out.includes('does not resolve'), r.out);
  }
  {
    const f = buildCase('shallow-history', 'Verified-at: 0000000000000000000000000000000000000000\n');
    writeFileSync(join(f.root, '.git', 'shallow'), `${f.head}\n`);
    const r = run(f.script, f.root);
    check('shallow missing history is a distinct infrastructure failure', r.status === 2 && r.out.includes('infrastructure failure: shallow repository'), r.out);
  }
  {
    const f = buildCase('base-shift', 'See `scripts/target.mjs:5-6`.\n');
    git(['checkout', '-q', '-b', 'topic'], f.root);
    insertAbove(f, ['// new a', '// new b']);
    commitTopic(f, 'insert above');
    const r = run(f.script, f.root, ['--base', 'main']);
    check('base shift prints the remap advisory and exits zero', r.status === 0 && /^! project-docs\/Reference\/test\.md:1 cites scripts\/target\.mjs:5-6 \u2014 base content now at 7-8 \(\+2\) since [0-9a-f]{7}$/m.test(r.out) && /1 citation advisory line\(s\) since/.test(r.out), r.out);
    const plain = run(f.script, f.root);
    check('no flag prints no advisory even when lines shifted', plain.status === 0 && !/^! /m.test(plain.out) && plain.out.startsWith('OK \u2014 2 manifest-owned doc(s) scanned; every path:line and commit citation resolves.'), plain.out);
    editTarget(f, '// 5\n', '// five\n');
    const dirty = run(f.script, f.root, ['--base', 'main']);
    check('uncommitted edit in the cited range is an edited advisory', dirty.status === 0 && /^! .* cites scripts\/target\.mjs:5-6 \u2014 cited lines edited since [0-9a-f]{7}; re-verify$/m.test(dirty.out), dirty.out);
  }
  {
    const f = buildCase('base-edit', 'See `scripts/target.mjs:3`.\n');
    git(['checkout', '-q', '-b', 'topic'], f.root);
    editTarget(f, '// 3\n', '// three\n');
    commitTopic(f, 'edit cited line');
    const r = run(f.script, f.root, ['--base', 'main']);
    check('edit inside the cited range is an edited advisory', r.status === 0 && /^! .* cites scripts\/target\.mjs:3 \u2014 cited lines edited since [0-9a-f]{7}; re-verify$/m.test(r.out), r.out);
  }
  {
    const f = buildCase('base-insert-inside', 'See `scripts/target.mjs:4-6`.\n');
    git(['checkout', '-q', '-b', 'topic'], f.root);
    editTarget(f, '// 5\n', '// 5\n// extra\n');
    commitTopic(f, 'insert inside');
    const r = run(f.script, f.root, ['--base', 'main']);
    check('insertion inside the cited range is an edited advisory', r.status === 0 && r.out.includes('cited lines edited'), r.out);
  }
  {
    const f = buildCase('base-untouched', 'See `scripts/target.mjs:5`.\n');
    git(['checkout', '-q', '-b', 'topic'], f.root);
    writeFileSync(join(f.root, 'unrelated.txt'), 'x\n');
    commitTopic(f, 'unrelated');
    const r = run(f.script, f.root, ['--base', 'main']);
    check('unchanged cited file prints no advisory', r.status === 0 && !/^! /m.test(r.out) && !r.out.includes('advisory'), r.out);
  }
  {
    const f = buildCase('base-oob', 'See `scripts/target.mjs:11`.\n');
    git(['checkout', '-q', '-b', 'topic'], f.root);
    const r = run(f.script, f.root, ['--base', 'main']);
    check('out-of-range citation still fails with --base', r.status === 1 && r.out.includes("exceeds target's 10 line(s)"), r.out);
  }
  {
    const f = buildCase('base-bad-ref', 'See `scripts/target.mjs:3`.\n');
    check('--base without a value exits two', run(f.script, f.root, ['--base']).status === 2);
    check('--base with an unresolvable ref exits two', run(f.script, f.root, ['--base', 'nosuchref']).status === 2);
  }
  {
    const f = buildCase('base-doc-rewritten', 'See `scripts/target.mjs:5-6`.\n');
    git(['checkout', '-q', '-b', 'topic'], f.root);
    insertAbove(f, ['// new a', '// new b']);
    writeFileSync(DOC(f), 'See `scripts/target.mjs:7-8`.\n');
    commitTopic(f, 'insert and remap doc');
    const r = run(f.script, f.root, ['--base', 'main']);
    check('a doc line rewritten on the branch gets no advisory', r.status === 0 && !/^! /m.test(r.out), r.out);
  }
} finally { rmSync(work, { recursive: true, force: true }); }
if (failures.length) { console.error(`\n${failures.join('\n')}`); process.exit(1); }
console.log('\ndoc-citations eval passed');
