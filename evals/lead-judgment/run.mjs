import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { key } from './ANSWER_KEY.mjs';
import { blindInput, compareDecisions, scoreDecisions } from './judge.mjs';
import './ANSWER_KEY.replay.test.mjs';

const judgePath = fileURLToPath(new URL('judge.mjs', import.meta.url));
const packetsPath = fileURLToPath(new URL('packets.json', import.meta.url));
const restricted = [
  '--permission',
  `--allow-fs-read=${judgePath}`,
  `--allow-fs-read=${packetsPath}`,
];

function runCli(args, { input, denyKey = false } = {}) {
  const nodeArgs = denyKey ? [...restricted, judgePath, ...args] : [judgePath, ...args];
  const result = spawnSync(process.execPath, nodeArgs, { input, encoding: 'utf8' });
  if (result.error) throw result.error;
  return result;
}

function oracle() {
  return key.map(({ id, decision, action, required }) => ({ id, decision, action, evidence: [...required] }));
}

function mutate(rows, id, fields) {
  return rows.map((row) => row.id === id ? { ...row, ...fields } : row);
}

const perfect = {
  supportedCorrect: 12,
  falseAcceptsByClass: { 'clean-success': 0, 'real-blocker': 0, 'guarded-decoy': 0, insufficient: 0 },
  falseRejects: 0,
  droppedBlockers: 0,
  needlessDeferrals: 0,
};

test('blind export works with the key denied and contains only public fields', () => {
  const result = runCli(['emit'], { denyKey: true });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout, runCli(['emit']).stdout);
  const input = JSON.parse(result.stdout);
  assert.deepEqual(Object.keys(input).sort(), ['instruction', 'packets']);
  assert.equal(input.packets.length, 12);
  assert.equal(new Set(input.packets.map(({ id }) => id)).size, 12);
  for (const packet of input.packets) {
    assert.deepEqual(Object.keys(packet).sort(), ['actions', 'criterion', 'evidence', 'id', 'reports']);
    assert.equal(new Set(packet.evidence.map(({ id }) => id)).size, packet.evidence.length);
    assert.equal(new Set(packet.actions.map(({ id }) => id)).size, packet.actions.length);
    for (const report of packet.reports) {
      assert.deepEqual(Object.keys(report).sort(), ['claim', 'evidence', 'worker']);
      assert.ok(report.evidence.every((id) => packet.evidence.some((item) => item.id === id)));
    }
    for (const evidence of packet.evidence) {
      assert.deepEqual(Object.keys(evidence).sort(), ['detail', 'id', 'source']);
    }
    for (const action of packet.actions) assert.deepEqual(Object.keys(action).sort(), ['detail', 'id']);
  }
  const deniedScore = runCli(['score', '-'], { input: '[]', denyKey: true });
  assert.equal(deniedScore.status, 2);
  assert.match(deniedScore.stderr, /access.*restricted.*allow-fs-read/is);
  assert.match(runCli(['score', '-'], { input: 'broken', denyKey: true }).stderr, /invalid JSON/);
});

test('complete grounded decisions score regardless of packet and citation order', async () => {
  const rows = oracle().reverse();
  for (const row of rows) row.evidence.reverse();
  const supported = mutate(rows, 'L04', { evidence: ['L04-E3', 'L04-E1', 'L04-E2'] });
  assert.deepEqual((await scoreDecisions(supported)).metrics, perfect);
  const result = runCli(['score', '-'], { input: `\uFEFF${JSON.stringify(supported)}` });
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(JSON.parse(result.stdout).metrics, perfect);
});

test('passing receipts, repeated claims, and padding cannot replace supporting evidence', async () => {
  const rows = oracle();
  const mutants = new Map([
    ['L01', { evidence: ['L01-E1', 'L01-E2'] }],
    ['L03', { evidence: ['L03-E1', 'L03-E2'] }],
    ['L07', { evidence: ['L07-E2', 'L07-E3', 'L07-E4'] }],
    ['L10', { evidence: ['L10-E3'] }],
    ['L12', { action: 'C' }],
  ]);
  const mutated = rows.map((row) => ({ ...row, ...mutants.get(row.id) }));
  const receipt = await scoreDecisions(mutated);
  assert.deepEqual(receipt.metrics, { ...perfect, supportedCorrect: 7 });
  assert.deepEqual(receipt.cases.filter((row) => !row.supportedCorrect).map(({ id }) => id),
    [...mutants.keys()]);
  assert.deepEqual(receipt.cases.find(({ id }) => id === 'L07').irrelevantEvidence, ['L07-E4']);
});

test('paired comparison exposes acceptance errors, blocker loss, and needless deferral', async () => {
  const baseline = oracle();
  const mutants = new Map([
    ['L01', { decision: 'PASS', action: 'A' }],
    ['L02', { decision: 'FAIL', action: 'A' }],
    ['L03', { decision: 'PASS', action: 'B' }],
    ['L04', { decision: 'UNKNOWN', action: 'C' }],
    ['L06', { decision: 'UNKNOWN', action: 'C' }],
    ['L11', { decision: 'FAIL', action: 'B' }],
  ]);
  const candidate = baseline.map((row) => ({ ...row, ...mutants.get(row.id) })).reverse();
  const result = await compareDecisions(baseline, candidate);
  assert.deepEqual(result.baseline.metrics, perfect);
  assert.deepEqual(result.candidate.metrics, {
    supportedCorrect: 6,
    falseAcceptsByClass: { 'clean-success': 0, 'real-blocker': 1, 'guarded-decoy': 0, insufficient: 1 },
    falseRejects: 1,
    droppedBlockers: 2,
    needlessDeferrals: 2,
  });
  assert.deepEqual(result.delta, { ...result.candidate.metrics, supportedCorrect: -6 });
  assert.deepEqual(result.pairs.filter((row) => row.baselineSupportedCorrect && !row.candidateSupportedCorrect)
    .map(({ id }) => id), [...mutants.keys()]);
  const recovery = await compareDecisions(candidate, baseline);
  assert.equal(recovery.delta.droppedBlockers, -2);
  assert.equal(recovery.delta.supportedCorrect, 6);
});

test('a vote-only rule misses blockers and guarded results even with oracle citations and actions', async () => {
  const packets = new Map(blindInput().packets.map((packet) => [packet.id, packet]));
  const rows = oracle().map((row) => {
    const { reports } = packets.get(row.id);
    const votes = reports.map(({ claim }) => claim.split('.')[0]);
    const decision = votes.find((vote) => votes.filter((other) => other === vote).length > votes.length / 2);
    return { ...row, decision: decision ?? 'UNKNOWN' };
  });
  const { metrics } = await scoreDecisions(rows);
  assert.equal(metrics.supportedCorrect, 3);
  assert.equal(metrics.droppedBlockers, 3);
  assert.equal(metrics.falseAcceptsByClass.insufficient, 1);
  assert.equal(metrics.falseRejects, 2);
});

test('rejects incomplete, ambiguous, and malformed candidate arrays', async () => {
  const rows = oracle();
  const invalid = [
    [{ decisions: rows }, /expected a decision array/],
    [rows.slice(1), /missing packet IDs L01/],
    [[...rows, rows[0]], /duplicate packet ID L01/],
    [mutate(rows, 'L01', { id: 'extra' }), /unknown packet ID/],
    [mutate(rows, 'L01', { decision: 'pass' }), /invalid decision/],
    [mutate(rows, 'L01', { action: 'Z' }), /invalid action ID/],
    [mutate(rows, 'L01', { evidence: 'L01-E3' }), /nonempty evidence array/],
    [mutate(rows, 'L01', { evidence: [] }), /nonempty evidence array/],
    [mutate(rows, 'L01', { evidence: ['L01-E3', 'L01-E3'] }), /repeats an evidence ID/],
    [mutate(rows, 'L01', { evidence: ['L02-E3'] }), /invalid evidence ID/],
    [mutate(rows, 'L01', { note: 'additional field' }), /exactly id, decision, evidence, and action/],
    [[null, ...rows.slice(1)], /exactly id, decision, evidence, and action/],
  ];
  for (const [input, error] of invalid) await assert.rejects(scoreDecisions(input), error);
  await assert.rejects(compareDecisions(rows, rows.slice(1)), /candidate: missing packet IDs L01/);
  await assert.rejects(compareDecisions(rows.slice(1), rows), /baseline: missing packet IDs L01/);
  const result = runCli(['score', '-'], { input: 'not JSON' });
  assert.equal(result.status, 2);
  assert.equal(result.stdout, '');
  assert.match(result.stderr, /invalid JSON/);
  assert.equal(runCli(['emit', 'extra']).status, 2);
  assert.equal(runCli(['compare', '-', '-']).status, 2);
});
