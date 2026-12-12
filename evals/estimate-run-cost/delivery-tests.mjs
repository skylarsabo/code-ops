import assert from 'node:assert/strict';
import { compareBriefing, compareDelivery } from './delivery.mjs';

function pair(task, units) {
  const proof = { task, sourceDigest: 'a'.repeat(64), taskDigest: task.repeat(64), checksDigest: 'c'.repeat(64),
    accepted: true, defectDetected: true, regressions: 0, verificationMs: 0.5 };
  return [{ ...proof, arm: 'separate', units: units.slice(0, 2) }, { ...proof, arm: 'direct', units: units.slice(2) }];
}

function trial(change = () => {}) {
  const samples = [...pair('1', ['D-001', 'D-002', 'D-003']), ...pair('2', ['D-004', 'D-005', 'D-006'])];
  const attempts = samples.flatMap(sample => sample.units).map(unit => ({
    unit, attempt: 1, status: 'observed', responses: 1, elapsedMs: 10, model: 'private-model', effort: 'high',
    usage: { input: 5, cacheRead: 2, cacheWrite: 1, output: 2, reasoning: 1 },
  }));
  attempts.push(structuredClone({ ...attempts[2], attempt: 2 }), { unit: 'D-007', status: 'unknown' });
  const workers = { expected: 8, measured: 7, attempts };
  change(samples, attempts, workers);
  return compareDelivery(samples, { outcomes: { runs: [{ workers }] } });
}

const result = trial();
assert.deepEqual(result.summary.direct, { tasks: 2, accepted: 2, defectsDetected: 2, regressions: 0, attempts: 3,
  input: 15, cacheRead: 6, cacheWrite: 3, output: 6, reasoning: 3, wallMs: 31, tokens: 30, tokensPerAccepted: 15 });
assert.equal(result.summary.separate.wallMs, 41);
assert.equal(result.savings, 0.25);
assert(result.targetMet);
assert.doesNotMatch(JSON.stringify(result), /D-00|private-model/);
assert(!trial((_, rows) => rows[6].usage.input++).targetMet);

// Equal aggregate quality can still hide a regression in a matched task.
for (const [key, value] of [['accepted', false], ['defectDetected', false], ['regressions', 1]]) {
  const changed = trial(samples => { samples[0][key] = samples[3][key] = value; });
  assert.equal(changed.savings, 0.25);
  assert(!changed.qualityPreserved && !changed.targetMet);
}
const failed = trial(samples => { samples[1].accepted = false; });
assert.equal(failed.summary.direct.tokensPerAccepted, 30);
assert.equal(failed.savings, -0.5);
for (const arm of ['direct', 'separate']) {
  const none = trial(samples => samples.filter(s => s.arm === arm).forEach(s => { s.accepted = false; }));
  assert.equal(none.summary[arm].tokensPerAccepted, null);
  assert(none.savings === null && !none.targetMet);
}

const reject = (change, message) => assert.throws(() => trial(change), message);
reject(samples => samples.pop(), /unpaired/);
reject(samples => samples.push({ ...samples[1], units: ['D-008'] }), /duplicate arm/);
reject(samples => { samples[1].units = ['D-001']; }, /reused/);
reject(samples => { samples[0].units.pop(); }, /invalid task/);
reject(samples => { samples[1].units = ['D-009']; }, /unmeasured/);
for (const key of ['sourceDigest', 'taskDigest', 'checksDigest']) {
  reject(samples => { samples[1][key] = 'f'.repeat(64); }, /proof drift/);
}
reject(samples => { samples[1].taskDigest = 'unknown'; }, /missing proof/);
reject(samples => { samples[1].verificationMs = -1; }, /verification/);
reject((_, rows, workers) => workers.expected++, /accounting/);
reject((_, rows, workers) => workers.measured--, /accounting/);
reject((_, rows, workers) => { rows[6].status = 'partial'; workers.measured--; }, /incomplete/);
for (const patch of [{ attempt: 1 }, { attempt: 3 }, { responses: 0 }, { elapsedMs: 0 },
  { elapsedMs: null }, { model: 'UNKNOWN' }, { effort: 'low' }, { model: 'different' }]) {
  reject((_, rows) => Object.assign(rows[6], patch), /incomplete|drift/);
}
for (const patch of [{ input: -1 }, { output: 0 }, { cacheRead: null }, { cacheWrite: 'UNKNOWN' }, { reasoning: undefined }]) {
  reject((_, rows) => Object.assign(rows[6].usage, patch), /usage/);
}
reject((_, rows) => { rows[6].usage.input = Number.MAX_SAFE_INTEGER; }, /unsafe/);

// A briefing comparison has a single implementer on each side. Its unit
// may have retries. Keep the separate-diagnosis contract strict.
function briefing(change = () => {}) {
  const samples = pair('1', ['D-001', 'D-002', 'D-003']);
  samples[0].arm = 'standard';
  samples[0].units = ['D-001'];
  samples[1].arm = 'together';
  const attempts = ['D-001', 'D-003', 'D-003'].map((unit, i) => ({
    unit, attempt: i === 2 ? 2 : 1, status: 'observed', responses: i ? 1 : 3, elapsedMs: 2,
    model: 'private-model', effort: 'medium',
    usage: { input: 1, cacheRead: [6, 1, 1][i], cacheWrite: 0, output: 1, reasoning: 1 },
  }));
  change(samples, attempts);
  const cost = { outcomes: { runs: [{ workers: { attempts } }] } };
  assert.throws(() => compareDelivery(samples, cost), /invalid task/);
  return compareBriefing(samples, cost);
}

const paired = briefing();
assert.equal(paired.summary.standard.responses, 3);
assert.equal(paired.summary.together.responses, 2);
assert.equal(paired.summary.together.tokens, 6);
assert.equal(paired.savings, 0.25);
assert(paired.qualityPreserved && paired.targetMet);
assert.doesNotMatch(JSON.stringify(paired), /D-00|private-model/);
assert(!briefing((_, rows) => rows[2].usage.cacheRead++).targetMet);
const lost = briefing(samples => { samples[1].accepted = false; });
assert(!lost.qualityPreserved && !lost.targetMet);
assert.equal(lost.savings, null);
assert.equal(lost.summary.together.tokens, 6);
for (const i of [0, 1]) {
  assert.throws(() => briefing(samples => samples[i].units.push('D-004')), /invalid task/);
}
assert.throws(() => briefing(samples => { samples[1].arm = 'direct'; }), /invalid task/);
assert.throws(() => briefing(samples => { samples[1].taskDigest = 'e'.repeat(64); }), /proof/);
assert.throws(() => briefing(samples => { samples[1].regressions = 1; }), /accepted/);
assert.throws(() => briefing(samples => { samples[0].defectDetected = false; }), /accepted/);
assert.throws(() => briefing((_, rows) => { rows[2].effort = 'low'; }), /drift/);
assert.throws(() => briefing((_, rows) => { rows[2].status = 'unknown'; }), /incomplete/);
assert.throws(() => briefing((_, rows) => { rows[2].responses = Number.MAX_SAFE_INTEGER; }), /unsafe/);

// A rejected pair still counts. Matching visible regressions cannot certify
// a briefing win, even with a second accepted pair and a 25% token reduction.
const regressed = briefing((samples, attempts) => {
  samples.push(...samples.map((sample, i) => ({ ...sample, task: '2', units: [i ? 'D-006' : 'D-004'],
    accepted: false, regressions: 1 })));
  attempts.push(...attempts.map(row => ({ ...row, unit: row.unit === 'D-001' ? 'D-004' : 'D-006' })));
});
assert.equal(regressed.savings, 0.25);
assert.equal(regressed.summary.together.accepted, 1);
assert.equal(regressed.summary.together.tokens, 12);
assert(!regressed.qualityPreserved && !regressed.targetMet);
