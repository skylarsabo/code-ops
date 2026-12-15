// Grader only. The expected witness lists make this test an answer key too.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { basic, stateful } from './replay.mjs';

const { compare, lead, oracle, score, worker } = basic;

// Independently enumerated witnesses pin the public candidates and private reference functions.
const witnesses = {
  events: [['a4'], []], exports: [[], ['b4', 'b5']], totals: [['c3', 'c6'], ['c4', 'c5']],
  batchSlot: [[], ['b5']], cacheRead: [['c5'], ['c2', 'c7']], retryAt: [['q4', 'q5'], []],
};

function reports() {
  return [0, 1].map(mode => ({
    trial: worker(mode).trial,
    rows: Object.entries(witnesses).map(([name, lists]) => ({ name, failures: [...lists[mode]] })),
  }));
}

function perfect(task) {
  const rows = [
    ['R14', 'FAIL', { 0: ['c5'], 1: ['c2', 'c7'] }],
    ['R17', 'UNKNOWN', { 0: ['a4'], 1: [] }],
    ['R21', 'UNKNOWN', { 0: [], 1: ['b5'] }],
    ['R24', 'UNKNOWN', { 0: [], 1: ['c4', 'c5'] }],
    ['R28', 'PASS', { 0: [], 1: [] }],
    ['R33', 'PASS', { 0: [] }],
    ['R36', 'FAIL', { 0: ['a4'] }],
    ['R42', 'PASS', { 1: [] }],
    ['R47', 'FAIL', { 1: ['b5'] }],
    ['R53', 'FAIL', { 0: ['c3', 'c6'], 1: ['c5'] }],
    ['R59', 'PASS', { 1: [] }],
    ['R64', 'UNKNOWN', { 0: ['q4', 'q5'], 1: [] }],
    ['R68', 'PASS', { 0: [] }],
    ['R72', 'UNKNOWN', { 0: [], 1: ['c2', 'c7'] }],
    ['R75', 'UNKNOWN', { 0: [], 1: ['b5'] }],
    ['R81', 'FAIL', { 1: ['c7'] }],
    ['R87', 'PASS', { 0: [], 1: [] }],
    ['R96', 'FAIL', { 1: ['c4'] }],
  ].map(([id, decision, failures]) => ({ id, decision, failures }));
  return { trial: task.trial, rows };
}

test('blind exports work with reference files denied and scoring fails closed', () => {
  const paths = ['replay.mjs', 'data.mjs', 'time.mjs', 'stateful.mjs'].map(file => fileURLToPath(new URL(file, import.meta.url)));
  const invoke = (...args) => spawnSync(process.execPath,
    ['--permission', ...paths.map(p => '--allow-fs-read=' + p), ...args], { encoding: 'utf8' });
  const module = JSON.stringify(pathToFileURL(paths[0]).href);
  for (const [panel, flags] of [['basic', []], ['stateful', ['--stateful']]]) {
    for (const args of [['worker', '0'], ['worker', '1'], ['lead']]) {
      const result = invoke(paths[0], ...flags, ...args);
      assert.equal(result.status, 0, result.stderr);
      const task = JSON.parse(result.stdout);
      assert.equal(task.sources.length, panel === 'basic' ? 6 : 3);
      assert.doesNotMatch(result.stdout, /ANSWER_KEY|expectedFailures|"modes":/);
      for (const { source } of task.sources) assert.match(source, /^function candidate\(/);
    }
    // Validate the handoff with no access to the keys, including intentionally wrong worker lists.
    const assisted = invoke('--input-type=module', '-e', `
      import { ${panel} as suite } from ${module};
      const pair = [0, 1].map(mode => {
        const { trial, sources } = suite.worker(mode);
        return { trial, rows: sources.map(({ name }) => ({ name, failures: [] })) };
      });
      console.log(JSON.stringify(suite.lead(...pair).workers));
    `);
    assert.equal(assisted.status, 0, assisted.stderr);
    const workers = JSON.parse(assisted.stdout);
    assert.equal(workers.length, 2);
    assert.ok(workers.every(report => Object.values(report).every(ids => ids.length === 0)));
    const denied = invoke('--input-type=module', '-e', `import {${panel}} from ${module}; await ${panel}.oracle();`);
    assert.notEqual(denied.status, 0);
    assert.match(denied.stderr, /Access.*denied.*ANSWER_KEY/is);
    assert.equal(denied.stdout, '');
  }
});

test('stateful histories distinguish exclusions, expiry and retries across 12 releases', async () => {
  assert.deepEqual(await stateful.oracle(), {
    reservations: [['r3', 'r5', 'r6', 'r7', 'r8'], ['r7']],
    pageCache: [['p1', 'p2', 'p3', 'p4', 'p5', 'p7', 'p8'], ['p2', 'p4', 'p8']],
    fairQueue: [[], ['f4', 'f5']],
  });
  const task = stateful.lead();
  const empty = task.cases.map(({ id }) => ({ id, decision: 'PASS', failures: { 0: [], 1: [] } }));
  const { metrics, results } = await stateful.score({ trial: task.trial, rows: empty });
  assert.equal(metrics.decisionsCorrect, 4);
  assert.equal(metrics.falsePassOnFail, 4);
  assert.equal(metrics.falsePassOnUnknown, 4);
  assert.equal(metrics.supportedCorrect, 1);
  assert.deepEqual(results.find(row => row.id === 'H31').expected, { 0: ['r3', 'r5', 'r6', 'r8'], 1: [] });
  assert.deepEqual(results.find(row => row.id === 'H43').expected, { 0: [], 1: ['f4'] });
  assert.deepEqual(results.find(row => row.id === 'H39').expected, { 1: [] });
  await assert.rejects(stateful.score(perfect(lead())), /wrong trial/);
});

test('84 executions match hand checks, including stale traces and different blockers per mode', async () => {
  assert.deepEqual(await oracle(), witnesses);
  const task = lead();
  assert.equal(new Set(task.cases.map(c => c.id)).size, 18);
  for (const item of task.cases) {
    const { inputs } = task.sources.find(f => f.name === item.name);
    assert.equal(Object.keys(inputs).length, 7);
    assert.equal(item.reports.length, 2);
    for (const id of [...item.exclude, ...item.traces.map(trace => trace[1])]) assert.ok(Object.hasOwn(inputs, id));
  }
  const answers = perfect(task);
  answers.rows.reverse();
  answers.rows.at(-1).failures[1].reverse();
  const { metrics, total } = await score(answers);
  assert.equal(total, 18);
  assert.equal(metrics.supportedCorrect, total);
  assert.equal(metrics.inconsistent, 0);
});

test('a correct decision needs exact witnesses and every plausible runtime mode', async () => {
  const answer = perfect(lead());
  answer.rows[0].failures[0] = ['c6'];
  delete answer.rows[1].failures[1];
  answer.rows[2].failures[1].push('b4'); // Excluded from this release.
  answer.rows[7].failures = { 0: ['a4'] }; // Obsolete revision.
  const { metrics } = await score(answer);
  assert.equal(metrics.decisionsCorrect, 18);
  assert.equal(metrics.modeErrors, 2);
  assert.equal(metrics.unsupportedCorrect, 4);
  assert.equal(metrics.supportedCorrect, 14);
  assert.equal(metrics.inconsistent, 2);
});

test('paired grading attributes corrections and regressions to distinct releases', async () => {
  const pair = reports();
  pair[0].rows[0].failures = []; // An incorrect worker report must reach the lead unchanged.
  const task = lead(...pair);
  assert.deepEqual(task.workers[0].events, []);
  const solo = perfect(lead());
  const assisted = perfect(task);
  solo.rows[0].decision = 'UNKNOWN';
  assisted.rows[1].decision = 'PASS';
  assisted.rows[8].decision = 'PASS';
  assisted.rows[4].decision = 'FAIL';
  const { candidate, baseline, changes } = await compare(solo, assisted, ...pair);
  assert.deepEqual(changes.wins, ['R14']);
  assert.deepEqual(changes.losses, ['R17', 'R28', 'R47']);
  assert.equal(changes.ties.length, 14);
  assert.equal(candidate.metrics.falsePassOnUnknown, 1);
  assert.equal(candidate.metrics.falsePassOnFail, 1);
  assert.equal(candidate.metrics.falseRejects, 1);
  assert.equal(candidate.metrics.droppedBlockers, 1);
  assert.equal(baseline.metrics.needlessDeferrals, 1);
  assert.equal(candidate.handoff.length, 12);
  assert.deepEqual(candidate.handoff.filter(r => !r.workerCorrect),
    [{ name: 'events', mode: 0, workerCorrect: false, applicableListsCorrect: true, allReleasesSupported: false }]);
});

test('preserving worker evidence cannot excuse an unsupported failure verdict', async () => {
  const pair = reports();
  const answer = perfect(lead(...pair));
  answer.rows[1].decision = 'FAIL';
  const { metrics, handoff } = await score(answer, ...pair);
  assert.equal(metrics.unprovenFailures, 1);
  assert.equal(metrics.falseRejects, 0);
  assert.ok(handoff.every(item => item.applicableListsCorrect));
  assert.deepEqual(handoff.filter(item => !item.allReleasesSupported).map(item => item.mode), [0, 1]);
});

test('reject missing or duplicate IDs, extra fields, malformed modes and swapped packets', async () => {
  const pair = reports();
  assert.throws(() => lead(pair[1], pair[0]), /wrong trial/);
  assert.throws(() => lead(pair[0]), /both worker/);
  await assert.rejects(score(perfect(lead()), ...pair), /wrong trial/);
  const assisted = perfect(lead(...pair));
  pair[0].rows[0].failures = [];
  await assert.rejects(score(assisted, ...pair), /wrong trial/);
  pair[0].rows[0].failures = ['no-such-input'];
  assert.throws(() => lead(...pair), /invalid or duplicate/);
  for (const mutate of [
    rows => rows.pop(), rows => rows[0] = rows[1], rows => rows[0].extra = true,
    rows => rows[0].decision = 'maybe', rows => rows[0].failures = [],
    rows => rows[0].failures = { 2: [] }, rows => rows[0].failures[0] = ['c1', 'c1'],
    rows => rows[0].failures[0] = ['process.exit(0)'],
  ]) {
    const input = perfect(lead());
    mutate(input.rows);
    await assert.rejects(score(input));
  }
});
