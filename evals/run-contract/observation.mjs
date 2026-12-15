// @ts-check
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { matchesObservation, observe, validCommand } from '../../scripts/check-observation.mjs';
import { digestJson, sha256 } from '../../scripts/context-index-lib.mjs';

const root = resolve(fileURLToPath(new URL('../..', import.meta.url)));
const head = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8', timeout: 10_000 }).trim();

test('match accepts only recordable command specifications', () => {
  assert.ok(validCommand({ argv: ['node', '', 'a b'], failExit: 125 }));
  for (const spec of [null, {}, { argv: ['node'], shell: true }, { argv: [' '] }, { argv: [1] },
    { argv: ['node', '\n'] }, { argv: ['node', '\u009b'] }, { argv: ['node', 'a|b'] }, { argv: ['node'], failExit: 0 },
    { argv: ['node'], failExit: 126 }, { argv: ['node'], failExit: '2' }]) assert.equal(validCommand(spec), false);
});

/** @param {import('node:test').TestContext} t */
function fixture(t) {
  const scratch = join(root, '.codex-work', '.tmp');
  mkdirSync(scratch, { recursive: true });
  const run = mkdtempSync(join(scratch, 'observation-'));
  t.after(() => rmSync(run, { recursive: true, force: true }));
  const contractPath = join(run, 'RUN_CONTRACT.json');
  writeFileSync(contractPath, '{}');
  const observations = join(run, 'observations');
  const marker = join(run, 'executions');
  const contract = { runId: 'observation-fixture', head, context: { snapshotId: 'a'.repeat(64) } };
  const argv = [process.execPath, '-e', "require('node:fs').appendFileSync(process.argv[1], '1')", marker];
  const criterion = { id: 'Q-001', commands: { probe: { argv } } };
  const options = { root, contractPath, contract, criterion, check: 'probe', argv, verify: () => {} };
  return { run, observations, options, marker };
}

test('match records a decisive result once and matches without replay', t => {
  const { observations, options, marker } = fixture(t);
  let verifications = 0;
  const observation = observe({ ...options, verify: () => { verifications++; } });
  assert.equal(verifications, 1);
  assert.equal(observation.exit, 0);
  assert.equal(observation.verdict, 'PASS');
  const { sourceId } = observation;
  assert.ok(sourceId);
  assert.match(sourceId, /^obs-[0-9a-f]{64}$/);
  assert.ok(matchesObservation({ ...options, sourceId, verdict: 'PASS' }));
  assert.equal(matchesObservation({ ...options, sourceId, verdict: 'FAIL' }), false);
  assert.equal(readFileSync(marker, 'utf8'), '1');
  assert.deepEqual(readdirSync(observations), [`${sourceId}.md`]);
});

test('match accepts only the configured failure exit and leaves other failures unknown', t => {
  const { options, observations } = fixture(t);
  const argv = [process.execPath, '-e', 'process.exit(3)'];
  const failure = { ...options, argv, criterion: { id: 'Q-001', commands: { probe: { argv, failExit: 3 } } } };
  const { sourceId, verdict, exit } = observe(failure);
  assert.equal(exit, 3);
  assert.equal(verdict, 'FAIL');
  assert.ok(sourceId);
  assert.ok(matchesObservation({ ...failure, sourceId, verdict }));
  assert.equal(matchesObservation({ ...failure, sourceId, verdict: 'PASS' }), false);

  const unsupported = { ...failure, criterion: { id: 'Q-001', commands: { probe: { argv } } } };
  assert.deepEqual(observe(unsupported), { sourceId: null, exit: 3, verdict: 'UNKNOWN' });
  if (process.platform !== 'win32') {
    const signaled = [process.execPath, '-e', "process.kill(process.pid, 'SIGTERM')"];
    assert.equal(observe({ ...failure, argv: signaled, criterion: {
      id: 'Q-001', commands: { probe: { argv: signaled, failExit: 1 } },
    } }).verdict, 'UNKNOWN');
  }
  assert.deepEqual(readdirSync(observations), [`${sourceId}.md`]);
});

test('stale receipt identity rejects changes in snapshot, HEAD, run, criterion, check or argv', t => {
  const { options, observations } = fixture(t);
  const { sourceId } = observe(options);
  assert.ok(sourceId);
  const recorded = { ...options, sourceId, verdict: 'PASS' };
  const { contract, criterion } = options;
  assert.ok(matchesObservation({ ...recorded, criterion: { ...criterion, staleSources: ['other'] } }));
  const wrongArgv = [...options.argv, 'different'];
  for (const stale of [
    { contract: { ...contract, context: { snapshotId: 'b'.repeat(64) } } },
    { contract: { ...contract, head: '0'.repeat(head.length) } },
    { contract: { ...contract, runId: 'copied-run' } },
    { criterion: { ...criterion, id: 'Q-002' } },
    { criterion: { ...criterion, description: 'Different requirement, same command' } },
    { check: 'other', criterion: { ...criterion, commands: { other: { argv: options.argv } } } },
    { criterion: { ...criterion, commands: { probe: { argv: wrongArgv } } } },
    { criterion: { ...criterion, commands: { probe: { argv: options.argv, failExit: 3 } } } },
    { sourceId: '../' + sourceId },
    { sourceId: 'obs-' + '0'.repeat(64) },
  ]) assert.equal(matchesObservation({ ...recorded, ...stale }), false);

  const receipt = join(observations, `${sourceId}.md`);
  const bytes = readFileSync(receipt, 'utf8');
  writeFileSync(receipt, `${bytes}\n`);
  assert.equal(matchesObservation(recorded), false);

  /** @param {string} contents */
  function storeReceipt(contents) {
    const id = `obs-${digestJson({ runId: contract.runId, head, snapshotId: contract.context.snapshotId,
      criterion, check: options.check, receiptSha256: sha256(contents) })}`;
    writeFileSync(join(observations, `${id}.md`), contents);
    return id;
  }
  const row = bytes.split('\n').find(line => line.startsWith('| RCPT-001'));
  assert.ok(row);
  const duplicateId = storeReceipt(`${bytes}${row}\n`);
  assert.equal(matchesObservation({ ...recorded, sourceId: duplicateId }), false);
  const wrongHeadId = storeReceipt(bytes.replace(head, '0'.repeat(head.length)));
  assert.equal(matchesObservation({ ...recorded, sourceId: wrongHeadId }), false);
});

test('stale post-execution snapshot and unsafe paths cannot produce evidence', t => {
  const { options, observations, marker, run } = fixture(t);
  assert.throws(() => observe({ ...options, argv: [...options.argv, 'different'] }), /does not match/);
  assert.throws(() => observe({ ...options, contractPath: '/outside/run-contract.json' }), /Could not record/);
  assert.throws(() => observe({ ...options, verify: () => { throw new Error('internal detail'); } }),
    { message: 'Observation snapshot verification failed' });
  assert.equal(readFileSync(marker, 'utf8'), '1');
  assert.deepEqual(readdirSync(observations), []);

  const { sourceId } = observe(options);
  assert.ok(sourceId);
  const recordLink = join(run, 'linked-run');
  symlinkSync(run, recordLink, 'junction');
  const symlinked = { ...options, contractPath: join(recordLink, 'RUN_CONTRACT.json') };
  assert.equal(matchesObservation({ ...symlinked, sourceId, verdict: 'PASS' }), false);
  assert.throws(() => observe(symlinked), /Could not record/);
  assert.equal(readFileSync(marker, 'utf8'), '11');
});
