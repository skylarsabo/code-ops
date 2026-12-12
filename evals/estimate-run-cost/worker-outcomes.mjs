// Exercise the real CLI against a signed-off fixture, including a failed first attempt.
import { execFileSync } from 'node:child_process';
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { ACCEPT_HEADER, acceptanceBinding, renderAcceptance } from '../../scripts/acceptance-lib.mjs';
import { digestJson, sha256 } from '../../scripts/context-index-lib.mjs';
import { replayDispatchJournal } from '../../scripts/ledger-grammar.mjs';
import { receiptSha256 } from '../../scripts/runtime-lib.mjs';
import { compareTrials } from './benchmark.mjs';

export function checkWorkerOutcomes({ work, script, binding, init, emptyRefs, observation, check }) {
  const runs = join(work, 'worker-fixture');
  const sessions = join(work, 'private', 'sessions', '2026', '08', '20');
  mkdirSync(sessions, { recursive: true });
  const parent = '00000000-0000-7000-8000-000000000001';
  const env = { ...process.env, CODEX_HOME: join(work, 'private'), CODE_OPS_RECEIPTS: '' };
  const resultPath = join(work, 'measured.json');
  const estimate = (opts = [], overrides = {}) => {
    execFileSync(process.execPath, [script, '--root', work, '--runs', runs, '--json', resultPath, ...opts],
      { env: { ...env, ...overrides }, stdio: 'pipe' });
    return JSON.parse(readFileSync(resultPath, 'utf8'));
  };
  const row = (type, payload) => JSON.stringify({ type, payload });
  function child(n, owner = parent, suffix = n, response = n) {
    const id = parent.slice(0, -1) + suffix;
    const agent_path = '/root/private-worker-' + n;
    const turn = { turn_id: 'private-turn', model: 'metered-model' };
    const usage = { input_tokens: 100 * n, cached_input_tokens: 20 * n, cache_write_input_tokens: 10 * n,
      output_tokens: 7 * n, reasoning_output_tokens: 3 * n, total_tokens: 107 * n };
    const record = row('token_usage_record', { ...turn, thread_id: id, response_id: 'private-response-' + response, usage });
    writeFileSync(join(sessions, 'rollout-' + suffix + '.jsonl'), [
      row('session_meta', { timestamp: '2026-08-20T00:00:30.000Z', cwd: work, id, agent_path,
        source: { subagent: { thread_spawn: { parent_thread_id: owner, agent_path } } } }),
      row('turn_context', { ...turn, effort: 'high' }), record, record,
      row('event_msg', { type: 'token_count', info: { total_token_usage: usage } }),
      JSON.stringify({ type: 'event_msg', timestamp: '2026-08-20T00:00:40.000Z',
        payload: { type: 'task_complete', turn_id: turn.turn_id } }),
    ].join('\n') + '\n');
  }
  function fixture(runId, { declared = false, session = parent, finalized = true } = {}) {
    const folder = join(runs, runId);
    mkdirSync(folder, { recursive: true });
    const save = (name, text) => {
      const file = join(folder, name);
      const data = typeof text === 'string' ? text : JSON.stringify(text);
      writeFileSync(file, data);
      return { path: relative(work, file).replaceAll('\\', '/'), sha256: sha256(data) };
    };
    const cap = save('HOST_CAPABILITIES.json', { host: 'codex' });
    save('SESSION.json', { v: 1, name: runId, sessionId: session });
    const ledger = save('DISPATCH_LEDGER.md', '| D-001 | reviewer@planned-model | trace flow | report.md | reported |\n');
    const report = save('report.md', 'measured');
    const id = 'D-001';
    const events = [
      { op: 'add', id, status: 'dispatched', runId, actorId: '/root/private-worker-2', reportPath: report.path, reportRootSha256: sha256(realpathSync.native(work)) },
      { op: 'update', id, to: 'failed', priorReportSha256: null },
      { op: 'update', id, to: 'redispatched', actorId: '/root/private-worker-3', priorReportSha256: null },
      { op: 'update', id, to: 'reported', report: { ...report, actorId: '/root/private-worker-3', attempt: 2 } },
    ];
    const log = events.map(e => JSON.stringify(e)).join('\n') + '\n';
    const journal = save('DISPATCH_LEDGER.md.journal.jsonl', log);
    const criterion = { id: 'Q-001', owner: 'tool', oracle: 'command', blocking: true };
    const contract = { version: 4, runId, head: binding.head, revision: 1, context: { snapshotId: binding.snapshotId },
      runtime: { receipts: relative(work, join(folder, 'runtime.jsonl')).replaceAll('\\', '/'), capabilities: cap.path },
      units: [{ id, qualityCriteria: [criterion.id], artifact: report.path, brief: 'trace flow', scope: ['target'], dependsOn: [], kind: 'review' }],
      quality: { criteria: [criterion] } };
    const saved = save('RUN_CONTRACT.json', contract);
    const bound = { ...binding, runId, contractSha256: saved.sha256, hostCapabilities: { ...binding.hostCapabilities, sha256: cap.sha256 } };
    const decision = { criterion: criterion.id, verdict: 'PASS', proof: 'check', actor: 'tool', reason: '', attempt: 1 };
    const proof = acceptanceBinding(work, contract, criterion, replayDispatchJournal(log)).binding;
    const acceptance = save('acceptance.md', ACCEPT_HEADER + renderAcceptance(decision, proof));
    const result = save('result.json', { version: 1, runId, revision: 1, head: binding.head, status: 'PASS', completedAt: '2026-08-20T00:00:50.000Z',
      criteria: [{ id: criterion.id, verdict: 'PASS', decisionSha256: digestJson({ ...decision, binding: proof }) }], dispatch: { planned: 1, reported: 1 } });
    const refs = { ...emptyRefs, acceptance, ledger: { ...ledger, journalPath: journal.path, journalSha256: journal.sha256 }, ...(finalized && { result }) };
    const chain = [{ ...init, binding: bound }];
    if (declared) chain.push({ ...init, kind: 'observation', binding: bound, observation });
    chain.push({ ...init, kind: 'checkpoint', recordedAt: '2026-08-20T00:01:00.000Z', binding: bound, references: refs });
    for (const [i, event] of chain.entries()) {
      event.sequence = i + 1;
      event.previousReceiptSha256 = chain[i - 1]?.receiptSha256 ?? null;
      event.receiptSha256 = receiptSha256(event);
    }
    save('runtime.jsonl', chain.map(e => JSON.stringify(e)).join('\n') + '\n');
  }
  child(2);
  fixture('worker-run');
  const partial = estimate();
  check('a verified run can have missing worker evidence and keeps partial coverage visible',
    partial.outcomes.verifiedRuns === 1 && partial.outcomes.runs[0].workers?.measured === 1
    && partial.outcomes.runs[0].workers?.expected === 2 && partial.outcomes.observed.input === 140);
  child(3);
  const both = estimate();
  check('worker counters include failed attempts, deduplicate responses and use the observed model',
    both.outcomes.observed.input === 350 && both.outcomes.observed.output === 35 && both.outcomes.observed.reasoning === 15
    && both.actualUsage.models['metered-model']?.cacheRead === 100 && both.actualUsage.models['metered-model']?.cacheWrite === 50
    && both.outcomes.runs[0].workers?.attempts[1].attempt === 2 && both.outcomes.completeTaskCoverage === 'UNKNOWN');
  const prices = join(work, 'worker-rates.json');
  writeFileSync(prices, JSON.stringify({ version: 1, currency: 'USD', effectiveAt: '2026-08-20',
    perMillionTokens: { 'metered-model': { input: 10, cacheRead: 1, cacheWrite: 2, output: 20 } } }));
  const priced = estimate(['--prices', prices]);
  check('a worker subtotal prices the observed categories once and keeps whole-task cost unknown',
    priced.actualCost.attributedObservedSubtotal === 0.0044 && priced.actualCost.completeTaskCost === 'UNKNOWN'
    && priced.actualCost.observedPerVerifiedRun === 0.0044);
  check('cost per verified run includes retry work but never promotes partial coverage',
    both.outcomes.observedPerVerifiedRun?.input === 350 && partial.outcomes.observedPerVerifiedRun?.input === 'UNKNOWN');
  check('cost JSON excludes parent, agent, response and turn identifiers',
    ![parent, 'private-worker-', 'private-turn', 'private-response-', 'responseHashes', sha256('private-response-2')].some(s => JSON.stringify(both).includes(s)));
  check('switching receipts off skips local meters', estimate([], { CODE_OPS_RECEIPTS: 'off' }).outcomes.observed.input === 'UNKNOWN');
  fixture('worker-run', { declared: true });
  check('declared observation wins over local telemetry without summing twice', estimate().outcomes.observed.input === observation.inputTokens);
  fixture('worker-run', { finalized: false });
  const unfinished = estimate();
  check('unfinished attempts stay visible outside verified totals', unfinished.outcomes.observed.input === 350
    && unfinished.actualUsage.runsWithUsage === 0 && unfinished.outcomes.verifiedRuns === 0);
  check('pricing has no per-result denominator without a verified completion',
    estimate(['--prices', prices]).actualCost.observedPerVerifiedRun === 'UNKNOWN');
  fixture('worker-run', { session: parent.slice(0, 8) });
  check('an abbreviated session cannot identify a thread automatically', estimate().outcomes.observed.input === 'UNKNOWN');
  check('an explicit matching full parent permits a legacy audit', estimate(['--codex-thread', parent]).outcomes.observed.input === 350);
  check('a full parent must match a legacy label', estimate(['--codex-thread', 'ab' + parent.slice(2)]).outcomes.observed.input === 'UNKNOWN');
  fixture('worker-run');
  fixture('another-run');
  check('a worker claimed by two runs cannot count for either', estimate().outcomes.observed.input === 'UNKNOWN');
  const other = parent.slice(0, -1) + '4';
  fixture('another-run', { session: other });
  child(2, other, 5);
  child(3, other, 6);
  const overlap = estimate();
  check('response identity conflicts exclude both owners even across distinct parent and child threads',
    overlap.outcomes.observed.input === 'UNKNOWN' && overlap.outcomes.runs.every(run => run.workers.measured === 0));
  child(2, other, 5, 5);
  child(3, other, 6, 6);
  fixture('another-run', { session: other, finalized: false });
  const cohort = estimate(['--prices', prices]);
  check('the cohort rate includes unfinished work while the finalized subtotal stays separate',
    cohort.outcomes.verifiedRuns === 1 && cohort.outcomes.observedPerVerifiedRun.input === 700
    && cohort.actualCost.attributedObservedSubtotal === 0.0044 && cohort.actualCost.observedPerVerifiedRun === 0.0088);

  function lead(response = 'private-lead-response', owner = parent) {
    const timestamp = '2026-08-20T00:00:24.000Z';
    const turn = { turn_id: 'private-lead-turn', model: 'metered-model' };
    const usage = { input_tokens: 150, cached_input_tokens: 40, cache_write_input_tokens: 10,
      output_tokens: 20, reasoning_output_tokens: 5, total_tokens: 170 };
    const record = (response_id, at) => JSON.stringify({ type: 'token_usage_record', timestamp: at,
      payload: { ...turn, response_id, thread_id: owner, usage } });
    writeFileSync(join(sessions, 'rollout-' + owner + '.jsonl'), [
      row('session_meta', { id: owner, cwd: work, timestamp: '2026-08-20T00:00:00.000Z' }),
      JSON.stringify({ type: 'turn_context', timestamp, payload: { ...turn, effort: 'high' } }),
      record(response, timestamp), record(response, timestamp), record('late-private', '2026-08-20T00:01:05.000Z'),
    ].join('\n') + '\n');
  }
  lead();
  const mixed = estimate();
  check('mixed lead coverage cannot yield an all-run delivery rate',
    mixed.outcomes.delivery?.measuredRuns === 1 && mixed.outcomes.delivery.tokensPerVerifiedRun === 'UNKNOWN');
  const joined = mixed.outcomes.runs.find(r => r.state === 'verified');
  check('the checkpoint window includes lead responses and worker retries exactly once',
    joined.lead?.responses === 1 && joined.lead.usage.input === 100 && joined.delivery?.tokens === 705
      && joined.delivery.leadTokens === 170 && joined.delivery.workerTokens === 535
      && joined.delivery.elapsedMs === 60000 && mixed.actualUsage.groups.lead?.['metered-model']?.output === 20);
  check('the host join exports no lead identifiers or response fingerprints',
    ![parent, 'private-lead', 'late-private', 'responseHashes', 'threadHash', sha256('private-lead-response')].some(s => JSON.stringify(mixed).includes(s)));
  check('receipt opt-out suppresses both roles', estimate([], { CODE_OPS_RECEIPTS: 'off' }).outcomes.runs.every(r => !r.lead && !r.workers));
  lead('private-other-lead', other);
  const complete = estimate(['--prices', prices]);
  check('lead and worker costs include unsuccessful work without counting reasoning twice',
    complete.outcomes.delivery.tokensPerVerifiedRun === 1410 && complete.outcomes.delivery.measuredRuns === 2
      && complete.actualCost.attributedObservedSubtotal === 0.00586 && complete.actualCost.observedPerVerifiedRun === 0.01172
      && complete.actualCost.completeTaskCost === 'UNKNOWN');
  lead('private-lead-response', other);
  const doubleLead = estimate();
  check('overlapping lead responses cannot count in either run', doubleLead.outcomes.runs.every(r =>
    r.lead?.status === 'overlap' && r.delivery?.tokens === 'UNKNOWN' && r.workers.measured === 2));
  fixture('another-run', { session: other, declared: true });
  fixture('worker-run', { declared: true });
  check('manual observations never add automatic lead or worker counts', estimate().outcomes.runs.every(r => !r.lead && !r.workers));
  fixture('worker-run');
  lead('private-response-2');
  const conflict = estimate().outcomes.runs.find(r => r.workers);
  check('a lead response reused by a worker invalidates both claims',
    conflict?.lead?.status === 'overlap' && conflict.workers.measured === 1 && conflict.delivery.tokens === 'UNKNOWN');
}

// Reject easier, cheaper or incomplete comparison arms, and retain wrong answers.
const plan = ['full', 'concise'].map((arm, i) => ({ arm, id: 'D-00' + (i + 1), task: 'case', question: 'count', expected: '42' }));
const attempt = { status: 'observed', model: 'm', effort: 'high', attempt: 1, responses: 2,
  usage: { input: 5, cacheRead: 2, cacheWrite: 0, output: 3, reasoning: 1 } };
const meters = plan.map(({ id }) => ({ ...attempt, unit: id }));
const read = id => ({ view: { binding: { unitId: id, runId: 'study', snapshotId: 's' }, scope: ['src'],
  rows: [['src', {}, []]], detail: id === 'D-001' ? 'full' : 'concise' }, answer: id === 'D-001' ? '42' : '24', bytes: 20 });
const comparison = compareTrials(plan, [...meters, { ...meters[1], attempt: 2 }], read);
assert.deepEqual(comparison.subject, { model: 'm', effort: 'high' });
assert.equal(comparison.summary.full.total, 10);
assert.equal(comparison.summary.concise.correct, 0);
assert.equal(comparison.summary.concise.total, 20);
assert.throws(() => compareTrials(plan, [meters[0]], read), /unmeasured/);
assert.throws(() => compareTrials(plan, [meters[0], { ...meters[1], effort: 'low' }], read), /drift/);
assert.throws(() => compareTrials([plan[0], { ...plan[1], expected: '24' }], meters, read), /drift/);
