#!/usr/bin/env node
// Offline comparison of serial repair trials. Samples list diagnostics first
// and the implementer last. Failed work stays in the numerator.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const known = value => typeof value === 'string' && value.trim() && !/^unknown$/i.test(value.trim());
const count = value => Number.isSafeInteger(value) && value >= 0;
const buckets = ['input', 'cacheRead', 'cacheWrite', 'output', 'reasoning'];

function pairTrials(samples) {
  assert(Array.isArray(samples) && samples.length, 'expected paired trials');
  const pairs = new Map(), selected = new Set();
  for (const sample of samples) {
    const { task, arm, units, sourceDigest, taskDigest, checksDigest } = sample;
    assert(known(task) && Array.isArray(units) && ((arm === 'direct' && units.length === 1)
      || (arm === 'separate' && units.length >= 2)), 'invalid task or arm');
    for (const id of units) {
      assert(typeof id === 'string' && /^D-\d{3}$/.test(id) && !selected.has(id), 'invalid or reused unit');
      selected.add(id);
    }
    assert(typeof sample.accepted === 'boolean' && typeof sample.defectDetected === 'boolean'
      && count(sample.regressions) && Number.isFinite(sample.verificationMs)
      && sample.verificationMs >= 0, 'invalid verification result');
    const proofs = [sourceDigest, taskDigest, checksDigest];
    assert(proofs.every(value => typeof value === 'string' && /^[a-f0-9]{64}$/i.test(value)), 'missing proof');
    const proof = proofs.join('/');
    const pair = pairs.get(task) ?? { proof };
    assert(pair.proof === proof && !pair[arm], 'proof drift or duplicate arm');
    pair[arm] = sample;
    pairs.set(task, pair);
  }
  const tasks = [...pairs.values()];
  assert(tasks.every(pair => pair.separate && pair.direct), 'unpaired task');
  return tasks;
}

function measureUnit(rows, subject, result) {
  assert(rows?.length, 'unmeasured unit');
  for (const [i, row] of rows.entries()) {
    assert(row.status === 'observed' && row.attempt === i + 1 && known(row.model) && known(row.effort)
      && count(row.responses) && row.responses > 0 && Number.isFinite(row.elapsedMs)
      && row.elapsedMs > 0, 'incomplete attempt');
    subject.model ??= row.model;
    subject.effort ??= row.effort;
    assert(subject.model === row.model && subject.effort === row.effort, 'model or effort drift');
    assert(buckets.every(key => count(row.usage?.[key])) && row.usage.reasoning <= row.usage.output,
      'incomplete or inconsistent usage');
    for (const key of buckets) result[key] += row.usage[key];
    result.attempts++;
    result.wallMs += row.elapsedMs;
  }
}

function summarize(samples, attempts, subject) {
  const result = { tasks: samples.length, accepted: 0, defectsDetected: 0, regressions: 0, attempts: 0,
    input: 0, cacheRead: 0, cacheWrite: 0, output: 0, reasoning: 0, wallMs: 0 };
  for (const sample of samples) {
    result.accepted += Number(sample.accepted);
    result.defectsDetected += Number(sample.defectDetected);
    result.regressions += sample.regressions;
    result.wallMs += sample.verificationMs;
    for (const id of sample.units) measureUnit(attempts.get(id), subject, result);
  }
  // Reasoning is already included in output.
  result.tokens = result.input + result.cacheRead + result.cacheWrite + result.output;
  assert(count(result.tokens) && count(result.regressions) && result.wallMs <= Number.MAX_SAFE_INTEGER,
    'unsafe totals');
  result.tokensPerAccepted = result.accepted ? result.tokens / result.accepted : null;
  return result;
}

export function compareDelivery(samples, cost) {
  const tasks = pairTrials(samples);
  const runs = cost?.outcomes?.runs;
  assert(Array.isArray(runs) && runs.length === 1, 'expected a single run');
  const workers = runs[0].workers;
  assert(Array.isArray(workers?.attempts), 'missing worker attempts');
  const observed = workers.attempts.filter(row => row.status === 'observed').length;
  assert((workers.expected === undefined || workers.expected === workers.attempts.length)
    && (workers.measured === undefined || workers.measured === observed), 'inconsistent attempt accounting');
  const attempts = Map.groupBy(workers.attempts, row => row.unit);
  const subject = {};
  const separate = summarize(tasks.map(pair => pair.separate), attempts, subject);
  const direct = summarize(tasks.map(pair => pair.direct), attempts, subject);
  const qualityPreserved = tasks.every(({ separate: before, direct: after }) =>
    (!before.accepted || after.accepted) && (!before.defectDetected || after.defectDetected)
    && after.regressions <= before.regressions);
  const savings = separate.tokensPerAccepted && direct.accepted
    ? 1 - direct.tokensPerAccepted / separate.tokensPerAccepted : null;
  // Test the unrounded ratio at the 25% boundary.
  const targetMet = savings !== null && qualityPreserved
    && 4n * BigInt(direct.tokens) * BigInt(separate.accepted) <= 3n * BigInt(separate.tokens) * BigInt(direct.accepted);
  return { summary: { separate, direct }, savings, qualityPreserved, targetMet };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    assert(process.argv.length === 4);
    const read = file => JSON.parse(readFileSync(file, 'utf8'));
    console.log(JSON.stringify(compareDelivery(read(process.argv[2]), read(process.argv[3])), null, 2));
  } catch {
    console.error('Cannot compare delivery. Check samples, paired proofs and complete worker meters.');
    process.exitCode = 1;
  }
}
