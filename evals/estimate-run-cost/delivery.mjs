#!/usr/bin/env node
// Compare a separate diagnosis against a direct repair, or use --briefing
// to compare two single-owner deliveries. Include retries and failed work.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const known = value => typeof value === 'string' && value.trim() && !/^unknown$/i.test(value.trim());
const count = value => Number.isSafeInteger(value) && value >= 0;
const buckets = ['input', 'cacheRead', 'cacheWrite', 'output', 'reasoning'];

function pairTrials(samples, baseline, candidate) {
  assert(Array.isArray(samples) && samples.length, 'expected paired trials');
  const pairs = new Map(), selected = new Set();
  for (const sample of samples) {
    const { task, arm, units, sourceDigest, taskDigest, checksDigest } = sample;
    assert(known(task) && Array.isArray(units) && (arm === baseline || arm === candidate), 'invalid task or arm');
    assert(arm === 'separate' ? units.length >= 2 : units.length === 1, 'invalid task or arm');
    for (const id of units) {
      assert(typeof id === 'string' && /^D-\d{3}$/.test(id) && !selected.has(id), 'invalid or reused unit');
      selected.add(id);
    }
    assert(typeof sample.accepted === 'boolean' && typeof sample.defectDetected === 'boolean'
      && count(sample.regressions) && Number.isFinite(sample.verificationMs)
      && sample.verificationMs >= 0, 'invalid verification result');
    if (baseline === 'standard' && sample.accepted) {
      assert(sample.defectDetected && sample.regressions === 0, 'accepted briefing needs a proven test and no regressions');
    }
    const proofs = [sourceDigest, taskDigest, checksDigest];
    assert(proofs.every(value => typeof value === 'string' && /^[a-f0-9]{64}$/i.test(value)), 'missing proof');
    const proof = proofs.join('/');
    const pair = pairs.get(task) ?? { proof };
    assert(pair.proof === proof && !pair[arm], 'proof drift or duplicate arm');
    pair[arm] = sample;
    pairs.set(task, pair);
  }
  const tasks = [...pairs.values()];
  assert(tasks.every(pair => pair[baseline] && pair[candidate]), 'unpaired task');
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
    if (result.responses !== undefined) result.responses += row.responses;
    result.attempts++;
    result.wallMs += row.elapsedMs;
  }
}

function summarize(samples, attempts, subject, briefing) {
  const result = { tasks: samples.length, accepted: 0, defectsDetected: 0, regressions: 0, attempts: 0,
    input: 0, cacheRead: 0, cacheWrite: 0, output: 0, reasoning: 0, wallMs: 0 };
  if (briefing) result.responses = 0;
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
  if (briefing) assert(count(result.responses), 'unsafe response total');
  result.tokensPerAccepted = result.accepted ? result.tokens / result.accepted : null;
  return result;
}

function compare(samples, cost, baseline, candidate) {
  const briefing = baseline === 'standard';
  const tasks = pairTrials(samples, baseline, candidate);
  const runs = cost?.outcomes?.runs;
  assert(Array.isArray(runs) && runs.length === 1, 'expected a single run');
  const workers = runs[0].workers;
  assert(Array.isArray(workers?.attempts), 'missing worker attempts');
  const observed = workers.attempts.filter(row => row.status === 'observed').length;
  assert((workers.expected === undefined || workers.expected === workers.attempts.length)
    && (workers.measured === undefined || workers.measured === observed), 'inconsistent attempt accounting');
  const attempts = Map.groupBy(workers.attempts, row => row.unit);
  const subject = {};
  const before = summarize(tasks.map(pair => pair[baseline]), attempts, subject, briefing);
  const after = summarize(tasks.map(pair => pair[candidate]), attempts, subject, briefing);
  const qualityPreserved = tasks.every(pair => {
    const first = pair[baseline], second = pair[candidate];
    if (briefing && (first.regressions || second.regressions)) return false;
    return (!first.accepted || second.accepted) && (!first.defectDetected || second.defectDetected)
      && second.regressions <= first.regressions;
  });
  const savings = before.tokensPerAccepted && after.accepted
    ? 1 - after.tokensPerAccepted / before.tokensPerAccepted : null;
  // Test the unrounded ratio at the 25% boundary.
  const targetMet = savings !== null && qualityPreserved
    && 4n * BigInt(after.tokens) * BigInt(before.accepted) <= 3n * BigInt(before.tokens) * BigInt(after.accepted);
  return { summary: { [baseline]: before, [candidate]: after }, savings, qualityPreserved, targetMet };
}

export function compareDelivery(samples, cost) {
  return compare(samples, cost, 'separate', 'direct');
}

export function compareBriefing(samples, cost) {
  return compare(samples, cost, 'standard', 'together');
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const briefing = process.argv[2] === '--briefing';
    assert(process.argv.length === (briefing ? 5 : 4));
    const compareSamples = briefing ? compareBriefing : compareDelivery;
    const read = file => JSON.parse(readFileSync(file, 'utf8'));
    console.log(JSON.stringify(compareSamples(read(process.argv.at(-2)), read(process.argv.at(-1))), null, 2));
  } catch {
    console.error('Cannot compare delivery. Check samples, paired proofs and complete worker meters.');
    process.exitCode = 1;
  }
}
