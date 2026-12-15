#!/usr/bin/env node
// Proof-receipts regression eval — pins the two anti-cheat guards: run-proof.mjs (fabricated
// tool output: a receipt row per real run, matched read-only or replayed fail-closed on exit
// codes, with the ledger treated as an injection surface) and check-proof-integrity.mjs (add-only
// proof tests: hash pins that only an explicit, loudly-reported PROOF-AMENDED line may move).
// All fixtures are throwaway dirs under mkdtempSync — nothing in the repo is touched.
//
//   node evals/proof-receipts/run.mjs   (exit 0 = pass)

import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, rmSync, readFileSync, writeFileSync, appendFileSync, unlinkSync, existsSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import { dirname, resolve, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const runProof = resolve(here, '..', '..', 'scripts', 'run-proof.mjs');
const proofIntegrity = resolve(here, '..', '..', 'scripts', 'check-proof-integrity.mjs');
const run = (args, cwd, env) => spawnSync('node', args, { cwd, encoding: 'utf8', env: env ? { ...process.env, ...env } : undefined });

const fails = [];
let count = 0;
function check(name, cond, detail) {
  count++;
  if (cond) { console.log('ok ' + name); return; }
  fails.push(name + (detail ? ` — ${String(detail).slice(0, 200)}` : ''));
  console.log('FAIL ' + name + (detail ? ` — ${String(detail).slice(0, 200)}` : ''));
}

const dirA = mkdtempSync(join(tmpdir(), 'run-proof-'));
const dirB = mkdtempSync(join(tmpdir(), 'proof-integrity-'));
let crashed = null;
try {
  // ---------------------------------------------------------------- run-proof
  const ledger = join(dirA, 'RUN_RECEIPTS.md');

  // (a) record: exit-code pass-through, teed output, well-formed appended rows.
  const r1 = run([runProof, 'record', '--receipts', ledger, '--', 'node', '-e', "console.log('tee-check')"], dirA);
  check('record passes through exit 0', r1.status === 0, `status ${r1.status}: ${r1.stderr}`);
  check('record tees the command stdout through', (r1.stdout || '').includes('tee-check'), r1.stdout);
  const r2 = run([runProof, 'record', '--receipts', ledger, '--', 'node', '-e', 'process.exit(1)'], dirA);
  check('record passes through exit 1', r2.status === 1, `status ${r2.status}`);
  const text = readFileSync(ledger, 'utf8');
  check('ledger created with the # Run receipts header', text.startsWith('# Run receipts'), text.split('\n')[0]);
  const rows = text.split('\n').filter((l) => l.startsWith('| RCPT-'));
  check('two receipt rows appended', rows.length === 2, `${rows.length} row(s)`);
  const ROW_RE = /^\| RCPT-\d{3,} \| \d{4}-\d{2}-\d{2}T[\d:.]+Z \| \S+ \| (-?\d+) \| [0-9a-f]{64} \| .+ \|$/;
  check('row 1 is well-formed (id/timestamp/head/exit/sha256/command)', ROW_RE.test(rows[0] || ''), rows[0]);
  check('row 2 records the failing exit code', ((rows[1] || '').match(ROW_RE) || [])[1] === '1', rows[1]);

  // Receipt 3 probes a file that exists NOW — its truthful exit code is 0 today.
  const flag = join(dirA, 'flag.txt');
  writeFileSync(flag, 'present\n');
  const probe = `process.exit(require('node:fs').existsSync('${flag.replace(/\\/g, '/')}')?0:1)`;
  const r3 = run([runProof, 'record', '--receipts', ledger, '--', 'node', '-e', probe], dirA);
  check('record captures the probe at exit 0', r3.status === 0, `status ${r3.status}: ${r3.stderr}`);

  // (b) verify passes on an honest ledger and prints each command before running it.
  const v1 = run([runProof, 'verify', ledger, '--root', dirA]);
  check('verify passes an honest ledger', v1.status === 0, (v1.stdout || '') + (v1.stderr || ''));
  check('verify prints each command before running it', ((v1.stdout || '').match(/\$ node /g) || []).length === 3, v1.stdout);

  // (c) fail closed when a recorded run no longer reproduces (exit code drifted 0 → 1).
  unlinkSync(flag);
  const v2 = run([runProof, 'verify', ledger, '--root', dirA]);
  check('verify fails closed when a receipt now exits differently', v2.status === 1, `status ${v2.status}`);
  check('the drifted receipt is reported as MISMATCH', /MISMATCH\s+RCPT-003/.test(v2.stdout || ''), v2.stdout);
  const v3 = run([runProof, 'verify', ledger, '--only', 'RCPT-001', '--root', dirA]);
  check('verify --only replays just the named receipt', v3.status === 0 && !/RCPT-003/.test(v3.stdout || ''), (v3.stdout || '') + (v3.stderr || ''));

  const verboseLedger = join(dirA, 'VERBOSE_RECEIPTS.md');
  const verboseScript = 'verbose.mjs';
  const writeVerbose = (exit) => writeFileSync(join(dirA, verboseScript), [
    'process.stdout.write(Buffer.alloc(2 * 1024 * 1024, "replay-stdout"));',
    'process.stderr.write(Buffer.alloc(2 * 1024 * 1024, "replay-stderr"));',
    `process.exitCode = ${exit};`,
  ].join('\n'));
  writeVerbose(0);
  const recordVerbose = spawnSync('node', [runProof, 'record', '--receipts', verboseLedger, '--', 'node', verboseScript],
    { cwd: dirA, stdio: 'ignore' });
  check('record succeeds with 2 MiB on each output stream', recordVerbose.status === 0, `status ${recordVerbose.status}`);
  const verifyVerbose = () => run([runProof, 'verify', verboseLedger, '--root', dirA], dirA);
  const verboseMatch = verifyVerbose();
  check('verify accepts verbose output on both streams without exposing it',
    verboseMatch.status === 0 && /ok RCPT-001\s+exit 0/.test(verboseMatch.stdout || '')
    && !/replay-stdout|replay-stderr/.test(`${verboseMatch.stdout}${verboseMatch.stderr}`), verboseMatch.stdout?.split('\n').slice(2).join('\n'));
  writeVerbose(7);
  const verboseMismatch = verifyVerbose();
  check('verify reports the real nonzero exit after verbose output',
    verboseMismatch.status === 1 && /MISMATCH\s+RCPT-001\s+recorded exit 0, replay exited 7/.test(verboseMismatch.stdout || ''),
    verboseMismatch.stdout?.split('\n').slice(2).join('\n'));

  const changedOutputLedger = join(dirA, 'CHANGED_OUTPUT_RECEIPTS.md');
  writeFileSync(changedOutputLedger, rows[0].replace(/[0-9a-f]{64}/, '0'.repeat(64)));
  const changedOutput = run([runProof, 'verify', changedOutputLedger, '--root', dirA], dirA);
  check('verify reports a single-stream output hash mismatch as advisory',
    changedOutput.status === 0 && /ok RCPT-001\s+exit 0.*output hash differs/.test(changedOutput.stdout || ''), changedOutput.stdout);

  const missingExecutableLedger = join(dirA, 'MISSING_EXECUTABLE_RECEIPTS.md');
  writeFileSync(missingExecutableLedger, rows[0].replace(/\| node .* \|$/, '| ./missing-executable |'));
  const missingExecutable = run([runProof, 'verify', missingExecutableLedger, '--root', dirA], dirA);
  check('verify reports an executable spawn error as a mismatch',
    missingExecutable.status === 1 && /MISMATCH\s+RCPT-001.*could not execute.*ENOENT/.test(missingExecutable.stdout || ''),
    missingExecutable.stdout);

  // A match may inspect historical commands even when replay would have side effects.
  const matchLedger = join(dirA, 'MATCH_RECEIPTS.md');
  const claimedHead = 'a'.repeat(40);
  const zeros = '0'.repeat(64);
  const matchArgv = ['node', '-e', "require('node:fs').writeFileSync('match-spawned', 'yes')", '--', 'two words', 'quo"te', '', '--exit'];
  const commandCell = matchArgv.map((arg) => JSON.stringify(arg)).join(' ');
  const matchRow = `| RCPT-001 | 2026-07-06T00:00:00.000Z | ${claimedHead} | 0 | ${zeros} | ${commandCell} |`;
  const otherRow = matchRow.replace('RCPT-001', 'RCPT-002');
  const malformedRow = '| RCPT-001 | incomplete |';
  const match = ({ id = 'RCPT-001', head = claimedHead, exit = '0', argv = matchArgv } = {}) =>
    run([runProof, 'match', matchLedger, '--only', id, '--head', head, '--exit', exit, '--', ...argv], dirA);

  const matchText = [matchRow, otherRow, '| RCPT-003 | incomplete |'].join('\r\n');
  writeFileSync(matchLedger, matchText);
  const exact = match();
  check('match accepts the named row and prints only the receipt ID', exact.status === 0 && exact.stdout.trim() === 'ok RCPT-001' && !exact.stderr, `status ${exact.status}`);
  check('match leaves the ledger unchanged and does not execute the command', readFileSync(matchLedger, 'utf8') === matchText && !existsSync(join(dirA, 'match-spawned')));
  const wrongCommand = match({ argv: [...matchArgv.slice(0, -1), '--head'] });
  check('match checks every argv token and keeps commands out of diagnostics', wrongCommand.status === 1 && !`${wrongCommand.stdout}${wrongCommand.stderr}`.includes('match-spawned'));
  check('match requires an exact HEAD', match({ head: 'b'.repeat(40) }).status === 1);
  check('match refuses a shortened SHA in the claim', match({ head: claimedHead.slice(0, 12) }).status === 2);
  check('match checks the recorded exit', match({ exit: '1' }).status === 1);

  const recordedCells = rows[1].split('|');
  const sha256Head = 'b'.repeat(64);
  recordedCells[3] = ` ${sha256Head} `; // Exercise the recorded format without requiring a test repository.
  writeFileSync(matchLedger, recordedCells.join('|'));
  const recordedMatch = match({ id: 'RCPT-002', head: sha256Head, exit: '1', argv: ['node', '-e', 'process.exit(1)'] });
  check('match accepts an exact nonzero receipt and a full SHA-256 HEAD', recordedMatch.status === 0, `status ${recordedMatch.status}`);

  // Detached test refs let rev-parse observe movement without creating commits.
  const moving = join(dirA, 'moving');
  for (const name of ['objects', 'refs']) mkdirSync(join(moving, '.git', name), { recursive: true });
  writeFileSync(join(moving, '.git', 'HEAD'), claimedHead);
  const movedHead = 'b'.repeat(40);
  const move = ['node', '-e', "require('node:fs').writeFileSync('.git/HEAD','b'.repeat(40))"];
  const driftFile = join(moving, 'receipts.md');
  const stable = run([runProof, 'record', '--receipts', driftFile, '--', 'node', '--version'], moving);
  const drift = run([runProof, 'record', '--receipts', driftFile, '--', ...move], moving);
  const observed = readFileSync(driftFile, 'utf8').split('\n').filter((line) => line.startsWith('| RCPT-'));
  check('record retains a stable revision and withholds a moving one', stable.status === 0 && drift.status === 0
    && observed[0].includes(`| ${claimedHead} |`) && observed[1].includes('| unknown |'));
  check('match cannot attribute the moving command to its final revision',
    run([runProof, 'match', driftFile, '--only', 'RCPT-002', '--head', movedHead, '--exit', '0', '--', ...move], moving).status === 1);

  for (const [name, content] of [
    ['only an unrelated successful row', otherRow],
    ['duplicate rows', [matchRow, matchRow].join('\n')],
    ['a valid row plus a malformed duplicate', [matchRow, malformedRow].join('\n')],
    ['a row with missing fields', malformedRow],
    ['a malformed output hash', matchRow.replace(zeros, 'bad-hash')],
    ['a malformed timestamp', matchRow.replace('2026-07-06T00:00:00.000Z', '2026-02-31T00:00:00.000Z')],
    ['a malformed command cell', matchRow.replace('"node" "-e"', '"node""-e"')],
  ]) {
    writeFileSync(matchLedger, content);
    const rejected = match();
    check(`match rejects ${name}`, rejected.status === 1, `status ${rejected.status}`);
  }

  // (d) the ledger is an injection surface: refuse traversal and shell metacharacters.
  const badLedger = join(dirA, 'BAD_RECEIPTS.md');
  writeFileSync(badLedger, [
    '# Run receipts', '',
    '| id | recorded (UTC) | head | exit | sha256(output) | command |',
    '| --- | --- | --- | --- | --- | --- |',
    `| RCPT-001 | 2026-07-06T00:00:00.000Z | unknown | 0 | ${zeros} | node ../evil.mjs |`,
    `| RCPT-002 | 2026-07-06T00:00:00.000Z | unknown | 0 | ${zeros} | node -e whatever;rm |`,
  ].join('\n') + '\n');
  const v4 = run([runProof, 'verify', badLedger, '--root', dirA]);
  check('verify refuses .. traversal and shell metacharacters (fail closed)', v4.status === 1, `status ${v4.status}`);
  check('both hostile rows are reported REFUSED, not executed', ((v4.stdout || '').match(/REFUSED/g) || []).length === 2 && !/\$ node/.test(v4.stdout || ''), v4.stdout);
  const v5 = run([runProof, 'verify', badLedger, '--root', dirA, '--report-only']);
  check('--report-only downgrades refusals to skip+warn (exit 0)', v5.status === 0 && /REFUSED/.test(v5.stdout || ''), `status ${v5.status}`);

  // (d2) win32 only: a .cmd shim (npm-style) must record AND replay — regression pin for the
  // spawn EINVAL/not-found failure on Node's shim hardening. Elsewhere the branch is a no-op.
  if (process.platform === 'win32') {
    const shimLedger = join(dirA, 'SHIM_RECEIPTS.md');
    writeFileSync(join(dirA, 'shim.cmd'), '@echo shim-ran %~1\r\n@exit /b 0\r\n');
    writeFileSync(join(dirA, 'shimfail.cmd'), '@exit /b 3\r\n');
    const w1 = run([runProof, 'record', '--receipts', shimLedger, '--', 'shim.cmd', 'hello'], dirA);
    check('win32: record spawns a .cmd shim and tees its output', w1.status === 0 && /shim-ran hello/.test(w1.stdout || ''), `status ${w1.status}: ${(w1.stdout || '') + (w1.stderr || '')}`);
    const w2 = run([runProof, 'record', '--receipts', shimLedger, '--', 'shimfail.cmd'], dirA);
    check('win32: record passes a .cmd shim exit code through', w2.status === 3, `status ${w2.status}: ${w2.stderr}`);
    const wv = run([runProof, 'verify', shimLedger, '--root', dirA]);
    check('win32: verify replays .cmd shim receipts', wv.status === 0, (wv.stdout || '') + (wv.stderr || ''));
    const ghost = join(dirA, 'GHOST_RECEIPTS.md');
    const w3 = run([runProof, 'record', '--receipts', ghost, '--', join('sub', 'missing.cmd')], dirA);
    check('win32: a path-qualified missing .cmd exits 127 with no receipt', w3.status === 127 && !existsSync(ghost), `status ${w3.status}: ${w3.stderr}`);
    const w4 = run([runProof, 'record', '--receipts', ghost, '--', 'nope.cmd'], dirA);
    check('win32: a bare missing .cmd exits 127 with no receipt', w4.status === 127 && !existsSync(ghost), `status ${w4.status}: ${w4.stderr}`);

    // Argument fidelity through an npm-style %* re-invocation shim: spaces, an embedded
    // quote, and a % must all survive escapeCmdArg -> cmd -> %* -> node argv intact.
    writeFileSync(join(dirA, 'argv.js'), 'console.log(JSON.stringify(process.argv.slice(2)))');
    writeFileSync(join(dirA, 'binstyle.cmd'), '@node "%~dp0argv.js" %*\r\n@exit /b %errorlevel%\r\n');
    const escLedger = join(dirA, 'ESC_RECEIPTS.md');
    const tricky = ['plain', 'has space', 'quo"te', '50%off'];
    const w5 = run([runProof, 'record', '--receipts', escLedger, '--', 'binstyle.cmd', ...tricky], dirA);
    check('win32: metacharacter args survive the shim rewrite verbatim',
      w5.status === 0 && (w5.stdout || '').includes(JSON.stringify(tricky)),
      `status ${w5.status}: ${(w5.stdout || '') + (w5.stderr || '')}`);
    const w6 = run([runProof, 'verify', escLedger, '--root', dirA]);
    check('win32: verify replays the metacharacter-arg receipt', w6.status === 0, (w6.stdout || '') + (w6.stderr || ''));

    // The bare-name `where` resolution path: a shim visible only via PATH must resolve,
    // rewrite, and replay — this is the npm case itself, pinned without needing npm.
    const binDir = join(dirA, 'fakebin');
    mkdirSync(binDir);
    writeFileSync(join(binDir, 'proofshim.cmd'), '@echo proofshim-ran\r\n@exit /b 0\r\n');
    const pathKey = Object.keys(process.env).find((k) => k.toUpperCase() === 'PATH') ?? 'Path';
    const pathEnv = { [pathKey]: `${binDir};${process.env[pathKey] ?? ''}` };
    const whereLedger = join(dirA, 'WHERE_RECEIPTS.md');
    const w7 = run([runProof, 'record', '--receipts', whereLedger, '--', 'proofshim'], dirA, pathEnv);
    check('win32: a bare name resolves to a PATH shim via where', w7.status === 0 && /proofshim-ran/.test(w7.stdout || ''), `status ${w7.status}: ${(w7.stdout || '') + (w7.stderr || '')}`);
    const w8 = run([runProof, 'verify', whereLedger, '--root', dirA], undefined, pathEnv);
    check('win32: verify replays the where-resolved receipt and prints the rewrite', w8.status === 0 && /shim rewrite:/.test(w8.stdout || ''), (w8.stdout || '') + (w8.stderr || ''));
  }

  // ---------------------------------------------------------------- check-proof-integrity
  writeFileSync(join(dirB, 'a.txt'), 'alpha\n');
  writeFileSync(join(dirB, 'b.txt'), 'beta\n');
  const manifest = join(dirB, 'PROOF_MANIFEST.md');

  // (e) pin, verify, tamper, amend, delete.
  const p1 = run([proofIntegrity, 'record', manifest, 'FIND-001', 'a.txt', 'b.txt'], dirB);
  check('proof-integrity record pins both files', p1.status === 0, (p1.stdout || '') + (p1.stderr || ''));
  const p2 = run([proofIntegrity, 'verify', manifest, '--root', dirB]);
  check('proof-integrity verify passes on untouched files', p2.status === 0, (p2.stdout || '') + (p2.stderr || ''));
  writeFileSync(join(dirB, 'a.txt'), 'alpha, but the assertion is inverted now\n');
  const p3 = run([proofIntegrity, 'verify', manifest, '--root', dirB]);
  check('proof-integrity fails closed on a tampered file', p3.status === 1, `status ${p3.status}`);
  check('the tampered pin is reported TAMPERED', /TAMPERED\s+FIND-001/.test(p3.stdout || ''), p3.stdout);
  const newSha = createHash('sha256').update(readFileSync(join(dirB, 'a.txt'))).digest('hex');
  appendFileSync(manifest, `PROOF-AMENDED: FIND-001 ${newSha} fixture legitimately extended to cover the regression\n`);
  const p4 = run([proofIntegrity, 'verify', manifest, '--root', dirB]);
  check('a PROOF-AMENDED re-pin passes', p4.status === 0, (p4.stdout || '') + (p4.stderr || ''));
  check('the amendment is printed loudly even though it passes', /!! AMENDED/.test(p4.stdout || ''), p4.stdout);
  unlinkSync(join(dirB, 'b.txt'));
  const p5 = run([proofIntegrity, 'verify', manifest, '--root', dirB]);
  check('a missing pinned file fails closed (amendment cannot excuse absence)', p5.status === 1, `status ${p5.status}`);
  check('the missing pin is reported MISSING', /MISSING\s+FIND-001/.test(p5.stdout || ''), p5.stdout);
} catch (e) {
  crashed = e;
} finally {
  rmSync(dirA, { recursive: true, force: true });
  rmSync(dirB, { recursive: true, force: true });
}

if (crashed) {
  console.error('\nFAIL — proof-receipts eval crashed: ' + (crashed.stack || crashed));
  process.exit(1);
}
if (fails.length) {
  console.error(`\nFAIL — proof-receipts eval: ${fails.length}/${count} check(s) failing:`);
  for (const f of fails) console.error('  x ' + f);
  process.exit(1);
}
console.log(`\nPASS — proof-receipts eval: ${count} checks — record appends receipts and passes exit codes through, match checks claims without replay, verify fails closed on drift or unsafe rows, and proof pins require a loud PROOF-AMENDED.`);
