#!/usr/bin/env node
// Compare measured worker attempts from one frozen study. Each task uses a fresh
// dispatch per arm. Read answers only after dispatch and include every retry.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { digestJson, sha256 } from '../../scripts/context-index-lib.mjs';
import { replayDispatchJournal } from '../../scripts/ledger-grammar.mjs';

const counters = ['input', 'cacheRead', 'cacheWrite', 'output', 'reasoning', 'responses'];
const sum = (rows, key) => {
  const total = rows.reduce((n, row) => n + row[key], 0);
  assert(Number.isSafeInteger(total) && total >= 0, 'unsafe or missing usage total');
  return total;
};
const totals = rows => Object.fromEntries(counters.map(key => [key, sum(rows, key)]));

export function compareTrials(plan, attempts, readSample) {
  const tasks = new Map(), ids = new Set(), arms = new Set();
  const samples = [];
  let subject;
  for (const { id, arm, task, question, expected } of plan) {
    assert(/^D-\d{3}$/.test(id) && !ids.has(id), 'invalid or reused trial unit');
    assert([task, question, expected, arm].every(text => typeof text === 'string' && text.trim()), 'incomplete trial');
    ids.add(id);
    arms.add(arm);
    const { view, bytes, answer } = readSample(id);
    assert(view.binding?.unitId === id && view.binding.snapshotId && view.rows?.length, 'unbound trial view');
    assert.equal(view.detail ?? 'full', arm === 'full' ? 'full' : 'concise', 'incorrect context arm');
    const rows = attempts.filter(row => row.unit === id);
    assert(rows.length, 'unmeasured trial');
    for (const [i, row] of rows.entries()) {
      assert(row.status === 'observed' && row.attempt === i + 1 && row.model && row.effort, 'incomplete attempt');
      assert(counters.every(key => Number.isSafeInteger(key === 'responses' ? row.responses : row.usage[key])
        && (key === 'responses' ? row.responses > 0 : row.usage[key] >= 0)), 'missing meter');
      const binding = { run: view.binding.runId, snapshot: view.binding.snapshotId, model: row.model, effort: row.effort };
      subject ??= binding;
      assert.deepEqual(binding, subject, 'model, effort, run or snapshot drift');
    }
    // Adjacent definitions are the intervention. Scoped symbols and every edge must match.
    const graph = view.rows.map(([path, meta, edges]) => [path, view.scope.includes(path) ? meta : null, edges]);
    const key = digestJson({ question, expected, scope: view.scope, graph });
    if (!tasks.has(task)) tasks.set(task, { key, arms: new Set() });
    const pair = tasks.get(task);
    assert(pair.key === key && !pair.arms.has(arm), 'task, oracle, scope or graph drift, or duplicate arm');
    pair.arms.add(arm);
    samples.push({ task, arm, unit: id, correct: answer === expected, bytes, attempts: rows.length,
      ...totals(rows.map(row => ({ ...row.usage, responses: row.responses }))) });
  }
  assert(arms.has('full') && arms.size > 1 && [...tasks.values()].every(t => t.arms.size === arms.size), 'unpaired task');
  const summary = {};
  for (const arm of arms) {
    const rows = samples.filter(row => row.arm === arm);
    const correct = rows.filter(row => row.correct).length;
    const counts = totals(rows);
    summary[arm] = { tasks: rows.length, correct, attempts: sum(rows, 'attempts'), bytes: sum(rows, 'bytes'), ...counts,
      total: counts.input + counts.cacheRead + counts.cacheWrite + counts.output,
      uncachedPerCorrect: correct ? counts.input / correct : null };
  }
  return { subject: { model: subject.model, effort: subject.effort }, summary, samples };
}

function benchmark(folder) {
  const read = file => readFileSync(join(folder, file), 'utf8');
  const plan = JSON.parse(read('trials.json'));
  const journal = replayDispatchJournal(read('DISPATCH_LEDGER.md.journal.jsonl'));
  assert.deepEqual(journal.violations, []);
  const scratch = mkdtempSync(join(folder, '.comparison-'));
  try {
    const output = join(scratch, 'cost.json');
    const root = resolve(import.meta.dirname, '../..');
    execFileSync(process.execPath, [join(root, 'scripts/estimate-run-cost.mjs'), '--root', root,
      '--runs', folder, '--json', output], { stdio: 'pipe' });
    const runs = JSON.parse(readFileSync(output, 'utf8')).outcomes?.runs;
    assert(runs?.length === 1 && runs[0].workers, 'expected one locally metered run');
    return compareTrials(plan, runs[0].workers.attempts, id => {
      const viewText = read(`bundles/${id}.json`);
      const report = read(`trial-${id}.md`);
      const binding = journal.reports.get(id);
      assert(binding && binding.sha256 === sha256(report) && resolve(root, binding.path) === join(folder, `trial-${id}.md`),
        'trial report differs from delivery');
      const answers = [...report.matchAll(/^Answer:[ \t]*(.+)$/gm)];
      return { view: JSON.parse(viewText), bytes: Buffer.byteLength(viewText),
        answer: answers.length === 1 ? answers[0][1].trim() : null };
    });
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    assert(process.argv.length === 3);
    console.log(JSON.stringify(benchmark(resolve(process.argv[2])), null, 2));
  } catch {
    console.error('Cannot compare workers. Check the run folder, paired tasks, views, reports and local usage coverage.');
    process.exitCode = 1;
  }
}
