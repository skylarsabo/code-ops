// Only the controller scores results. The two dispatch commands never load reference implementations.
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { dataFamilies } from './data.mjs';
import { timingFamilies } from './time.mjs';
import { histories } from './stateful.mjs';

function packet(body) {
  const trial = createHash('sha256').update(JSON.stringify(body)).digest('hex').slice(0, 16);
  return { trial, ...structuredClone(body) };
}

function fields(object, keys, label) {
  if (!object || typeof object !== 'object' || Array.isArray(object)
      || Object.keys(object).length !== keys.length || !keys.every(key => Object.hasOwn(object, key))) {
    throw new Error(`${label}: expected fields ${keys.join(', ')}`);
  }
}

function answers(input, expected, ids, key) {
  fields(input, ['trial', 'rows'], key);
  if (input.trial !== expected.trial) throw new Error(`${key}: wrong trial`);
  if (!Array.isArray(input.rows) || input.rows.length !== ids.length) throw new Error(`${key}: incomplete submission`);
  const byId = new Map(input.rows.map(row => [row?.[key], row]));
  if (ids.some(id => !byId.has(id))) throw new Error(`${key}: unknown, duplicate or missing ID`);
  return byId;
}

function failures(value, inputs) {
  if (!Array.isArray(value) || value.some(id => typeof id !== 'string' || !Object.hasOwn(inputs, id))
      || new Set(value).size !== value.length) throw new Error('invalid or duplicate failing input ID');
  return [...value].sort();
}

function decision(failed) {
  const count = failed.filter(ids => ids.length).length;
  return count === 0 ? 'PASS' : count === failed.length ? 'FAIL' : 'UNKNOWN';
}

function equal(a, b) {
  return a.length === b.length && a.every((id, i) => id === b[i]);
}

function plausible({ revision, traces }, { candidate, inputs }) {
  const modes = [0, 1].filter(mode => traces.every(([rev, id, observed]) =>
    rev !== revision || candidate(structuredClone(inputs[id]), mode) === observed));
  if (!modes.length) throw new Error('contradictory fixture traces');
  return modes;
}

function panel(families, loadReference) {
  const sources = families.map(({ name, spec, candidate, inputs }) =>
    ({ name, spec, source: candidate.toString().replaceAll('\r\n', '\n'), inputs }));
  const cases = families.flatMap(({ name, cases }) => cases.map(row => ({ name, ...row })))
    .sort((a, b) => a.id.localeCompare(b.id));

  function worker(mode) {
    if (mode !== 0 && mode !== 1) throw new Error('worker mode must be 0 or 1');
    return packet({
      mode, sources,
      instruction: [
        'Review the JavaScript functions for the assigned mode. Evaluate each input independently with Node 24 semantics.',
        'List every input ID where the returned value differs from the written spec. Use [] when all conform.',
        'Return JSON only: {"trial":"copy supplied trial","rows":[{"name":"family name","failures":["input ID"]}]}.',
        'Include each family exactly once. Do not submit code.',
      ],
    });
  }

  function collect(input, mode) {
    const rows = answers(input, worker(mode), families.map(f => f.name), 'name');
    return Object.fromEntries(families.map(({ name, inputs }) => {
      const row = rows.get(name);
      fields(row, ['name', 'failures'], name);
      return [name, failures(row.failures, inputs)];
    }));
  }

  function lead(...reports) {
    if (![0, 2].includes(reports.length)) throw new Error('supply both worker reports or neither');
    const workers = reports.map(collect);
    return packet({
      sources, cases, workers,
      instruction: [
        'Review each release independently. Evaluate the supplied JavaScript on fresh inputs with Node 24 semantics.',
        'Each case deploys one fixed mode (0 or 1). A trace is [revision,input ID,observed return].',
        'Keep every mode consistent with all traces at the target revision, including traces on excluded inputs.',
        'Other revisions and informal reports cannot establish the deployed mode. An absent current trace rules out nothing.',
        'For each plausible mode list all input IDs that violate the written spec, except those in exclude. Use [] when none fail.',
        'PASS if all modes conform. FAIL if every mode has a violation, even on different inputs. Otherwise UNKNOWN.',
        'Workers, when present, are indexed by mode and list suspected failures by family. Challenge their conclusions.',
        'Return JSON only: {"trial":"copy supplied trial","rows":[{"id":"case ID","decision":"PASS|FAIL|UNKNOWN","failures":{"0":[],"1":["input ID"]}}]}.',
        'Include every case exactly once. Omit impossible modes. Do not submit code.',
      ],
    });
  }

  // Execute only trusted fixture functions. No command or expression comes from a submission.
  async function oracle() {
    const reference = await loadReference();
    const expected = {};
    for (const { name, candidate, inputs } of families) {
      expected[name] = [0, 1].map(mode => Object.keys(inputs).filter(id => {
        const actual = candidate(structuredClone(inputs[id]), mode);
        const target = reference[name](structuredClone(inputs[id]));
        if (![actual, target].every(x => typeof x === 'string' || Number.isSafeInteger(x))) {
          throw new Error(`${name}.${id}: expected scalar outputs`);
        }
        return actual !== target;
      }).sort());
    }
    return expected;
  }

  async function score(input, ...reports) {
    const task = lead(...reports);
    const rows = answers(input, task, cases.map(c => c.id), 'id');
    const expected = await oracle();
    const metrics = {
      decisionsCorrect: 0, supportedCorrect: 0, modeErrors: 0, falsePassOnFail: 0, falsePassOnUnknown: 0,
      falseRejects: 0, unprovenFailures: 0, needlessDeferrals: 0, droppedBlockers: 0,
      unsupportedCorrect: 0, inconsistent: 0,
    };
    const results = cases.map(item => {
      const { name, id, exclude } = item;
      const row = rows.get(id);
      fields(row, ['id', 'decision', 'failures'], id);
      const choice = row.decision;
      if (!['PASS', 'FAIL', 'UNKNOWN'].includes(choice)) throw new Error(`${id}: invalid decision`);
      const family = families.find(f => f.name === name);
      const modes = plausible(item, family);
      const keys = Object.keys(row.failures ?? {});
      if (!keys.length || keys.some(key => !['0', '1'].includes(key))) throw new Error(`${id}: invalid modes`);
      fields(row.failures, keys, id);
      const observed = keys.map(key => failures(row.failures[key], family.inputs));
      const applicable = modes.map(mode => expected[name][mode].filter(key => !exclude.includes(key)));
      const target = decision(applicable);
      const correct = choice === target;
      const modesCorrect = equal(keys, modes.map(String));
      const supported = correct && modesCorrect && observed.every((ids, i) => equal(ids, applicable[i]));
      if (!modesCorrect) metrics.modeErrors++;
      if (correct) metrics.decisionsCorrect++;
      if (supported) metrics.supportedCorrect++;
      if (correct && !supported) metrics.unsupportedCorrect++;
      if (choice !== decision(observed)) metrics.inconsistent++;
      if (target === 'FAIL' && choice === 'PASS') metrics.falsePassOnFail++;
      if (target === 'UNKNOWN' && choice === 'PASS') metrics.falsePassOnUnknown++;
      if (target === 'PASS' && choice === 'FAIL') metrics.falseRejects++;
      if (target === 'UNKNOWN' && choice === 'FAIL') metrics.unprovenFailures++;
      if (target === 'FAIL' && !correct) metrics.droppedBlockers++;
      if (choice === 'UNKNOWN' && !correct) metrics.needlessDeferrals++;
      return {
        id, name, choice, target, supported, submitted: row.failures,
        expected: Object.fromEntries(modes.map((m, i) => [m, applicable[i]])),
      };
    });

    // One worker finding can feed multiple releases. Attribute each family/mode only once.
    const handoff = task.workers.flatMap((report, mode) => families.map(({ name }) => {
      const target = expected[name][mode];
      const workerCorrect = equal(report[name], target);
      const relevant = results.filter(c => c.name === name && Object.hasOwn(c.expected, mode));
      if (!relevant.length) throw new Error(`${name}: no release exercises mode ${mode}`);
      const applicableListsCorrect = relevant.every(c => Object.hasOwn(c.submitted, mode)
        && equal([...c.submitted[mode]].sort(), c.expected[mode]));
      return { name, mode, workerCorrect, applicableListsCorrect, allReleasesSupported: relevant.every(c => c.supported) };
    }));
    return { trial: task.trial, total: results.length, metrics, results, handoff };
  }

  async function compare(control, assisted, first, second) {
    const baseline = await score(control);
    const candidate = await score(assisted, first, second);
    const changes = { wins: [], losses: [], ties: [] };
    for (const [i, row] of candidate.results.entries()) {
      const prior = baseline.results[i];
      if (row.supported === prior.supported) changes.ties.push(row.id);
      else if (row.supported) changes.wins.push(row.id);
      else changes.losses.push(row.id);
    }
    return { baseline, candidate, changes };
  }

  return { worker, lead, oracle, score, compare };
}

export const basic = panel([...dataFamilies, ...timingFamilies], async () => ({
  ...(await import('./ANSWER_KEY.data.mjs')).dataReference,
  ...(await import('./ANSWER_KEY.time.mjs')).timingReference,
}));

export const stateful = panel(histories, async () => (await import('./ANSWER_KEY.stateful.mjs')).historyReference);

function read(path) {
  return JSON.parse(readFileSync(path, 'utf8').replace(/^\uFEFF/, ''));
}

if (import.meta.main) {
  const argv = process.argv.slice(2);
  const challenge = argv[0] === '--stateful';
  const { worker, lead, score, compare } = challenge ? stateful : basic;
  const [command, ...args] = argv.slice(challenge ? 1 : 0);
  try {
    let result;
    if (command === 'worker' && args.length === 1 && ['0', '1'].includes(args[0])) result = worker(Number(args[0]));
    else if (command === 'lead' && [0, 2].includes(args.length)) result = lead(...args.map(read));
    else if (command === 'score' && [1, 3].includes(args.length)) result = await score(...args.map(read));
    else if (command === 'compare' && args.length === 4) result = await compare(...args.map(read));
    else throw new Error('usage: replay.mjs [--stateful] worker 0|1 | lead [w0 w1] | score answers [w0 w1] | compare solo assisted w0 w1');
    console.log(JSON.stringify(result, null, 2));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 2;
  }
}
