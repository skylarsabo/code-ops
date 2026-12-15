#!/usr/bin/env node
// Regression eval for scripts/run-runtime.mjs and scripts/runtime-lib.mjs, including
// the provider-neutral long-horizon runtime contract.
import { createHash } from 'node:crypto';
import { execFileSync, spawnSync } from 'node:child_process';
import {
  existsSync,
  linkSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { compileStablePrefix, replayRuntimeReceipts, runtimeMetrics, runtimeUsage } from '../../scripts/runtime-lib.mjs';
import { ACCEPT_HEADER, parseAcceptance, renderAcceptance } from '../../scripts/acceptance-lib.mjs';
import { tally, withDetail } from '../harness.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = resolve(HERE, '..', '..');
const RUNTIME = join(REPO, 'scripts', 'run-runtime.mjs');
const CAPABILITIES = join(REPO, 'scripts', 'host-capabilities.mjs');
const CONTRACT = join(REPO, 'scripts', 'run-contract.mjs');
const SNAPSHOT = join(REPO, 'scripts', 'context-snapshot.mjs');
const LEDGER = join(REPO, 'scripts', 'dispatch-ledger.mjs');
const { fails: failures, check } = tally(withDetail);


function run(script, args, cwd) {
  const result = spawnSync(process.execPath, [script, ...args], { cwd, encoding: 'utf8' });
  return { status: result.status ?? 1, stdout: result.stdout || '', out: `${result.stdout || ''}${result.stderr || ''}` };
}

function git(root, args) {
  return execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim();
}

function canonical(value) {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value && typeof value === 'object') {
    return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${canonical(value[key])}`).join(',')}}`;
  }
  return JSON.stringify(value);
}

function receiptDigest(receipt) {
  const body = structuredClone(receipt);
  delete body.receiptSha256;
  return createHash('sha256').update(canonical(body)).digest('hex');
}

const outer = mkdtempSync(join(tmpdir(), 'code-ops-runtime-'));
const root = join(outer, 'repo');
const runDir = join(root, 'run');
const contractPath = join(runDir, 'RUN_CONTRACT.json');
const capabilityPath = join(runDir, 'HOST_CAPABILITIES.json');
const runtimePath = join(runDir, 'RUN_RUNTIME_RECEIPTS.jsonl');
const snapshotPath = join(runDir, 'CONTEXT_SNAPSHOT.json');
const ledgerPath = join(runDir, 'DISPATCH_LEDGER.md');
const acceptancePath = join(runDir, 'ACCEPTANCE_LEDGER.md');

function writeContract(revision, head, snapshotId, overrides = {}) {
  const runtime = {
    capabilities: 'run/HOST_CAPABILITIES.json',
    receipts: 'run/RUN_RUNTIME_RECEIPTS.jsonl',
    stablePrefix: ['CLAUDE.md'],
    maxStablePrefixBytes: 8192,
    policy: {
      promptCaching: 'prefer',
      compaction: 'prefer',
      contextEditing: 'prefer',
      hostMemory: 'prefer',
      taskBudget: 'prefer',
    },
    ...(overrides.runtime || {}),
  };
  const contract = {
    version: 3,
    revision,
    runId: 'runtime-eval',
    head,
    objective: 'Pin durable long-horizon runtime behavior.',
    nonGoals: ['No provider API calls.'],
    lead: { model: 'gpt-5.6-sol', tier: 'frontier', effort: 'high' },
    quality: {
      dimensions: ['correctness'],
      criteria: [{ id: 'Q-001', dimension: 'correctness', description: 'Runtime checks pass.', oracle: 'command', proof: 'node eval', blocking: true, owner: 'tool' }],
    },
    budget: { maxDispatches: 1, maxParallel: 1, maxRetriesPerUnit: 1 },
    sharedContext: ['CLAUDE.md'],
    replanOn: ['scope-change', 'new-dependency', 'failed-dispatch', 'quality-gate-failure', 'context-drift', 'runtime-drift'],
    units: [{
      id: 'D-001', phase: 'map', wave: 1, lens: 'runtime', mode: 'read', role: 'gatherer', kind: 'judgment',
      model: 'gpt-5.6-terra', tier: 'strong', effort: 'medium', brief: 'map runtime state', scope: ['CLAUDE.md'],
      artifact: 'run/REPORT.md', dependsOn: [], qualityCriteria: ['Q-001'], tokenBudget: { input: 1000, output: 90, reasoning: 30 },
    }],
    context: {
      snapshot: 'CONTEXT_SNAPSHOT.json', snapshotId, bundleDir: 'run/bundles', untrackedPolicy: 'exclude',
      maxBundleBytes: 65536, maxAtlasExcerptBytes: 8192,
    },
    runtime,
  };
  writeFileSync(contractPath, `${JSON.stringify(contract, null, 2)}\n`);
  return contract;
}

function capabilityInit(out) {
  return [
    'init', '--root', root, '--out', out, '--host', 'codex-desktop',
    '--provider', 'openai', '--model', 'gpt-5.6-sol', '--source', 'operator',
    '--prompt-caching', 'managed-unobservable', '--compaction', 'managed-unobservable',
    '--context-editing', 'unsupported', '--host-memory', 'managed-unobservable', '--task-budget', 'unsupported',
  ];
}

function checkWave(plan) {
  const contract = structuredClone(plan);
  contract.runtime.receipts = 'run/WAVE_RUNTIME.jsonl';
  for (const unit of contract.units) unit.artifact = 'run/' + unit.id + '.md';
  const path = join(runDir, 'WAVE_CONTRACT.json');
  const ledger = join(runDir, 'WAVE_LEDGER.md');
  const journal = ledger + '.journal.jsonl';
  const read = (file) => readFileSync(file, 'utf8');
  const chain = () => read(join(root, contract.runtime.receipts));
  const runtime = (command, ...args) => run(RUNTIME, [command, '--root', root, '--contract', path, ...args], root);
  const wave = (ids, ...args) => runtime('wave', '--ledger', ledger, '--ids', ids,
    '--acceptance', 'run/WAVE_ACCEPTANCE.md', '--artifact', 'run/grade.cjs', ...args);
  const dispatch = (unit) => {
    const result = run(LEDGER, ['add', '--ledger', ledger, '--contract', path, '--unit', unit.id, '--actor-id', 'agent-' + unit.id,
      '--role', unit.role, '--brief', unit.brief, '--model', unit.model, '--artifact', unit.artifact], root);
    check('dispatch wave fixture ' + unit.id, result.status === 0, result.out);
  };
  writeFileSync(path, JSON.stringify(contract));
  writeFileSync(join(runDir, 'WAVE_ACCEPTANCE.md'), ACCEPT_HEADER);
  let r = runtime('init');
  check('wave runtime initializes', r.status === 0, r.out);
  dispatch(contract.units[0]);
  dispatch(contract.units[1]);
  const ids = 'D-001,D-002';
  const initial = chain();
  const active = read(journal);
  const report = join(runDir, 'D-001.md');
  // An exit of 7 proves the grader observed both deliveries, even on the failure path.
  writeFileSync(join(runDir, 'grade.cjs'), [
    "const ledger = require('node:fs').readFileSync('run/WAVE_LEDGER.md', 'utf8');",
    "if (ledger.split('| reported |').length !== 3) process.exit(8);",
    "console.error('diagnostic-sentinel');",
    "if (process.argv[3] === 'collision') require('node:fs').writeFileSync('run/race.md', 'keep this file');",
    "if (process.argv[3] === 'change') require('node:fs').appendFileSync('run/D-001.md', 'changed');",
    'process.exit(Number(process.argv[2]));',
  ].join('\n'));
  writeFileSync(report, '# First\n');
  r = wave(ids);
  check('missing second report prevents partial collection', r.status !== 0 && /D-002/.test(r.out)
    && read(journal) === active && chain() === initial, r.out);
  writeFileSync(join(runDir, 'D-002.md'), '# Second\n');
  for (const selection of ['D-001', 'D-001,D-001', 'D-001,D-002,D-003', 'D-001,D-002,D-999']) {
    r = wave(selection);
    check('wave rejects invalid selection ' + selection, r.status !== 0 && read(journal) === active && chain() === initial, r.out);
  }
  writeFileSync(path, JSON.stringify({ ...contract, revision: 2 }));
  r = wave(ids);
  check('wave checks binding before collecting', r.status !== 0 && /binding drift/.test(r.out)
    && read(journal) === active && chain() === initial, r.out);
  writeFileSync(path, JSON.stringify(contract));

  const grade = (receipt, code, ...args) => wave(ids, '--receipts', receipt, '--', process.execPath, 'run/grade.cjs', String(code), ...args);
  r = grade('visible.md', 0);
  check('wave refuses a Git-visible receipt before dispatch updates', r.status !== 0 && !existsSync(join(root, 'visible.md'))
    && read(journal) === active && chain() === initial, r.out);
  const failure = 'run/failed.md';
  r = grade(failure, 7);
  const collected = read(journal);
  const receipt = existsSync(join(root, failure)) && read(join(root, failure));
  check('failed grade leaves both reports collected and no checkpoint', r.status !== 0 && collected !== active
    && chain() === initial && receipt && /\| RCPT-001 .* \| 7 \|/.test(receipt), r.out);
  r = grade(failure, 0);
  check('retry cannot overwrite the failed receipt', r.status !== 0 && chain() === initial
    && receipt && read(join(root, failure)) === receipt, r.out);
  r = grade('run/race.md', 0, 'collision');
  check('grade preserves a competing file and suppresses compact diagnostics', r.status !== 0
    && read(join(runDir, 'race.md')) === 'keep this file' && !r.out.includes('diagnostic-sentinel')
    && chain() === initial, r.out);

  const success = 'run/passed.md';
  r = grade('run/changed.md', 0, 'change');
  check('a passing grader cannot certify changed evidence', r.status !== 0 && read(report).endsWith('changed')
    && /\| RCPT-001 .* \| 0 \|/.test(read(join(runDir, 'changed.md'))) && chain() === initial, r.out);
  r = grade(success, 0);
  check('retry rejects changed reports before grading', r.status !== 0 && !existsSync(join(root, success))
    && read(journal) === collected && chain() === initial, r.out);
  writeFileSync(report, '# First\n');
  r = grade(success, 0);
  check('retry grades again and checkpoints without reporting twice', r.status === 0 && !r.out.includes('diagnostic-sentinel') && read(journal) === collected
    && existsSync(join(root, success)) && /\| RCPT-001 .* \| 0 \|/.test(read(join(root, success))), r.out);
  check('compact wave names reports, checkpoint, remaining work and grade', /wave D-001,D-002/.test(r.stdout)
    && /checkpoint 2 verified/.test(r.stdout) && /pending 1/.test(r.stdout) && /unresolved acceptance 1\/1/.test(r.stdout)
    && /grade passed/.test(r.stdout) && /read: run\/D-001\.md/.test(r.stdout) && !/pending dispatches:/.test(r.stdout), r.out);
  const checkpoint = JSON.parse(chain().trim().split('\n').at(-1));
  check('checkpoint binds reports and proof without recording acceptance', checkpoint.kind === 'checkpoint'
    && ['run/D-001.md', 'run/D-002.md', 'run/grade.cjs', success].every((file) => checkpoint.references.artifacts.some((ref) =>
      ref.path === file && ref.sha256 === createHash('sha256').update(read(join(root, file))).digest('hex')))
    && read(join(runDir, 'WAVE_ACCEPTANCE.md')) === ACCEPT_HEADER, r.out);
  if (r.status !== 0) return;

  const proof = read(join(root, success));
  writeFileSync(join(root, success), proof + '\nchanged\n');
  r = runtime('verify');
  check('wave checkpoint detects changed proof', r.status !== 0 && /passed\.md/.test(r.out), r.out);
  dispatch(contract.units[2]);
  writeFileSync(join(runDir, 'D-003.md'), '# Review\n');
  const first = chain();
  const review = read(journal);
  r = wave('D-003', '--since', '2');
  check('wave checks prior proof before collecting new reports', r.status !== 0 && /passed\.md/.test(r.out)
    && chain() === first && read(journal) === review, r.out);
  writeFileSync(join(root, success), proof);
  r = wave('D-001,D-003');
  check('reported and active IDs cannot cross waves', r.status !== 0 && chain() === first && read(journal) === review, r.out);
  r = wave('D-003', '--since', '1');
  check('wave refuses an invalid comparison before collection', r.status !== 0 && chain() === first && read(journal) === review, r.out);
  // A different valid actor in every event still rewrites earlier dispatch history.
  writeFileSync(journal, review.replaceAll('agent-D-001', 'replacement-D-001'));
  r = wave('D-003', '--since', '2');
  check('wave refuses a rewritten journal prefix', r.status !== 0 && /journal no longer extends/.test(r.out)
    && chain() === first, r.out);
  writeFileSync(journal, review);
  r = wave('D-003', '--verbose', '--since', '2');
  check('ungraded wave shows new evidence and omits unchanged pointers', r.status === 0 && /grade none/.test(r.stdout)
    && /read: run\/D-003\.md/.test(r.stdout) && /read: run\/WAVE_LEDGER\.md/.test(r.stdout)
    && !/read: run\/(D-001\.md|grade\.cjs|WAVE_CONTRACT\.json)/.test(r.stdout)
    && /unresolved acceptance 1\/1/.test(r.stdout) && /pending dispatches: 0/.test(r.stdout), r.out);
  const last = chain();
  r = wave('D-003', '--since', '2');
  check('an older checkpoint cannot mask changes', r.status !== 0 && chain() === last, r.out);
  r = runtime('verify');
  check('wave checkpoint independently verifies', r.status === 0, r.out);
}

try {
  mkdirSync(root);
  mkdirSync(runDir);
  git(root, ['init', '-q']);
  git(root, ['config', 'user.email', 'runtime-eval@example.invalid']);
  git(root, ['config', 'user.name', 'Runtime Eval']);
  writeFileSync(join(root, '.gitignore'), 'run/\n');
  writeFileSync(join(root, 'CLAUDE.md'), '# Stable instructions\n\nKeep durable state on disk.\n');
  writeFileSync(join(root, 'source.txt'), 'one\n');
  git(root, ['add', '.']);
  git(root, ['commit', '-qm', 'fixture']);

  let r = run(CAPABILITIES, capabilityInit('HOST_CAPABILITIES.json'), root);
  check('capability initialization rejects Git-visible output without writing', r.status === 1
    && /ignored by Git/.test(r.out) && !existsSync(join(root, 'HOST_CAPABILITIES.json')), r.out);
  const capabilityLink = join(root, 'capability-link');
  symlinkSync(runDir, capabilityLink, process.platform === 'win32' ? 'junction' : 'dir');
  r = run(CAPABILITIES, capabilityInit('capability-link/HOST_CAPABILITIES.json'), root);
  check('capability initialization rejects linked output without writing', r.status === 1
    && /symbolic-link components/.test(r.out) && !existsSync(capabilityPath), r.out);
  rmSync(capabilityLink, { force: true });
  rmSync(capabilityPath, { force: true });
  r = run(CAPABILITIES, capabilityInit('run/HOST_CAPABILITIES.json'), root);
  check('capability descriptor initializes', r.status === 0, r.out);
  r = run(CAPABILITIES, ['check', '--root', root, '--file', 'run/HOST_CAPABILITIES.json'], root);
  check('capability descriptor validates', r.status === 0 && /capabilities/.test(r.out), r.out);

  r = run(SNAPSHOT, ['prepare', '--root', root, '--out', snapshotPath, '--cache', join(runDir, 'cache'), '--untracked', 'exclude'], root);
  check('fixture snapshot prepares', r.status === 0, r.out);
  const firstSnapshot = JSON.parse(readFileSync(snapshotPath, 'utf8'));
  writeContract(1, git(root, ['rev-parse', 'HEAD']), firstSnapshot.snapshotId);

  r = run(CONTRACT, ['check', '--contract', contractPath, '--root', root], root);
  check('version 3 runtime contract validates', r.status === 0, r.out);

  const orchestrated = writeContract(1, git(root, ['rev-parse', 'HEAD']), firstSnapshot.snapshotId);
  orchestrated.version = 4;
  orchestrated.budget = { maxDispatches: 3, maxParallel: 2, maxRetriesPerUnit: 1 };
  orchestrated.orchestration = { mode: 'lead-and-operatives', minOperatives: 2, minParallel: 2 };
  orchestrated.units[0].validates = [];
  orchestrated.units[0].independentOf = [];
  orchestrated.units.push({
    ...orchestrated.units[0], id: 'D-002', lens: 'runtime-boundaries', role: 'tracer',
    brief: 'trace runtime boundaries', scope: ['source.txt'], artifact: 'run/TRACE.md',
  });
  orchestrated.units.push({
    ...orchestrated.units[0], id: 'D-003', phase: 'review', wave: 2, lens: 'independent-review',
    role: 'reviewer', kind: 'review', effort: 'high', brief: 'review runtime evidence',
    artifact: 'run/REVIEW.md', dependsOn: ['D-001', 'D-002'], validates: ['D-001', 'D-002'],
    independentOf: ['D-001', 'D-002'],
  });
  writeFileSync(contractPath, `${JSON.stringify(orchestrated, null, 2)}\n`);
  r = run(CONTRACT, ['check', '--contract', contractPath, '--root', root], root);
  check('version 4 enforces a parallel operative plan', r.status === 0, r.out);
  checkWave(orchestrated);
  const sharedRole = structuredClone(orchestrated);
  sharedRole.units[1].role = sharedRole.units[0].role;
  writeFileSync(contractPath, `${JSON.stringify(sharedRole, null, 2)}\n`);
  r = run(CONTRACT, ['check', '--contract', contractPath, '--root', root], root);
  check('version 4 permits independent actors to share a role and model', r.status === 0, r.out);
  const sharedValidatorRole = structuredClone(orchestrated);
  sharedValidatorRole.units[2].role = sharedValidatorRole.units[0].role;
  writeFileSync(contractPath, `${JSON.stringify(sharedValidatorRole, null, 2)}\n`);
  r = run(CONTRACT, ['check', '--contract', contractPath, '--root', root], root);
  check('version 4 permits a validator to share a declared role with validated work', r.status === 0, r.out);
  const sharedReport = structuredClone(orchestrated);
  for (const artifact of ['run/REPORT.md', 'run/report.md']) {
    sharedReport.units[2].artifact = artifact;
    writeFileSync(contractPath, JSON.stringify(sharedReport));
    r = run(CONTRACT, ['check', '--contract', contractPath, '--root', root], root);
    check(`a later validator cannot reuse the operative report at ${artifact}`,
      r.status === 1 && /share a report/.test(r.out), r.out);
  }
  const validatorHeavy = structuredClone(orchestrated);
  validatorHeavy.units[1].kind = 'review';
  validatorHeavy.units[1].effort = 'high';
  writeFileSync(contractPath, `${JSON.stringify(validatorHeavy, null, 2)}\n`);
  r = run(CONTRACT, ['check', '--contract', contractPath, '--root', root], root);
  check('version 4 minimum counts work operatives, not validators', r.status === 1 && /planned work operatives/.test(r.out), r.out);
  const validatorParallel = structuredClone(orchestrated);
  validatorParallel.units[1].wave = 2;
  writeFileSync(contractPath, `${JSON.stringify(validatorParallel, null, 2)}\n`);
  r = run(CONTRACT, ['check', '--contract', contractPath, '--root', root], root);
  check('version 4 parallel minimum counts work operatives, not validators', r.status === 1 && /work-operative plan/.test(r.out), r.out);
  const unvalidated = structuredClone(orchestrated);
  unvalidated.units[2].validates = [];
  unvalidated.units[2].independentOf = [];
  writeFileSync(contractPath, `${JSON.stringify(unvalidated, null, 2)}\n`);
  r = run(CONTRACT, ['check', '--contract', contractPath, '--root', root], root);
  check('version 4 requires independent validation of every operative unit', r.status === 1 && /D-001 lacks an independent/.test(r.out) && /D-002 lacks an independent/.test(r.out), r.out);
  writeFileSync(contractPath, `${JSON.stringify(orchestrated, null, 2)}\n`);
  const v4Ledger = join(runDir, 'V4_DISPATCH_LEDGER.md');
  const v4Acceptance = join(runDir, 'V4_ACCEPTANCE_LEDGER.md');
  const v4Result = join(runDir, 'V4_RESULT.json');
  writeFileSync(v4Ledger, '| id | role | brief | expected artifact | status |\n| --- | --- | --- | --- | --- |\n| D-001 | gatherer@gpt-5.6-terra | map runtime state | run/REPORT.md | reported |\n| D-002 | tracer@gpt-5.6-terra | trace runtime boundaries | run/TRACE.md | reported |\n| D-003 | reviewer@gpt-5.6-terra | review runtime evidence | run/REVIEW.md | reported |\n');
  writeFileSync(v4Acceptance, `${ACCEPT_HEADER}| Q-001 | 1 | PASS | v4 fixture | tool | |\n`);
  writeFileSync(join(runDir, 'REPORT.md'), '# Report\n');
  writeFileSync(join(runDir, 'TRACE.md'), '# Trace\n');
  r = run(CONTRACT, ['finalize', '--contract', contractPath, '--acceptance', v4Acceptance, '--dispatch-ledger', v4Ledger, '--result', v4Result, '--root', root], root);
  check('version 4 finalization rejects a hand-written reported ledger without a journal', r.status === 1 && /requires a dispatch journal/.test(r.out) && !existsSync(v4Result), r.out);
  rmSync(v4Ledger, { force: true });
  const addV4 = (unitId, role, brief, artifact, actor) => run(LEDGER, ['add', '--ledger', v4Ledger, '--role', role, '--brief', brief, '--artifact', artifact, '--model', 'gpt-5.6-terra', '--actor-id', actor, '--contract', contractPath, '--unit', unitId], root);
  const addLegacyV4 = (role, brief, artifact) => run(LEDGER, ['add', '--ledger', v4Ledger, '--role', role, '--brief', brief, '--artifact', artifact, '--model', 'gpt-5.6-terra'], root);
  // Unbound but with a real actor id: dispatch-ledger.mjs's own --contract path now refuses to
  // reuse an actor across units at add time, so the actor-reuse fixture below must dispatch
  // outside that binding to still reach run-contract.mjs's own independent distinct-actor check.
  const addV4Unbound = (role, brief, artifact, actor) => run(LEDGER, ['add', '--ledger', v4Ledger, '--role', role, '--brief', brief, '--artifact', artifact, '--model', 'gpt-5.6-terra', '--actor-id', actor], root);
  const reportV4 = (id) => run(LEDGER, ['update', '--ledger', v4Ledger, '--id', id, '--status', 'reported'], root);
  addLegacyV4('gatherer', 'map runtime state', 'run/REPORT.md');
  addLegacyV4('tracer', 'trace runtime boundaries', 'run/TRACE.md');
  reportV4('D-001'); reportV4('D-002');
  addLegacyV4('reviewer', 'review runtime evidence', 'run/REVIEW.md'); reportV4('D-003');
  r = run(CONTRACT, ['finalize', '--contract', contractPath, '--acceptance', v4Acceptance, '--dispatch-ledger', v4Ledger, '--result', v4Result, '--root', root], root);
  check('version 4 rejects a legacy journal with no actor identities', r.status === 1 && /lacks actorId/.test(r.out) && !existsSync(v4Result), r.out);
  rmSync(v4Ledger, { force: true });
  rmSync(`${v4Ledger}.journal.jsonl`, { force: true });
  addV4('D-001', 'gatherer', 'map runtime state', 'run/REPORT.md', 'agent-gatherer');
  addV4('D-002', 'tracer', 'trace runtime boundaries', 'run/TRACE.md', 'agent-tracer');
  reportV4('D-001'); reportV4('D-002');
  writeFileSync(join(runDir, 'REVIEW.md'), '# Review\n');
  addV4('D-003', 'reviewer', 'review runtime evidence', 'run/REVIEW.md', 'agent-reviewer'); reportV4('D-003');
  rmSync(join(runDir, 'REVIEW.md'));
  r = run(CONTRACT, ['finalize', '--contract', contractPath, '--acceptance', v4Acceptance, '--dispatch-ledger', v4Ledger, '--result', v4Result, '--root', root], root);
  check('version 4 finalization still rejects a missing operative artifact', r.status === 1 && /D-003/.test(r.out) && !existsSync(v4Result), r.out);
  writeFileSync(join(runDir, 'REVIEW.md'), '# Review\n');
  rmSync(v4Ledger, { force: true });
  rmSync(`${v4Ledger}.journal.jsonl`, { force: true });
  addV4('D-001', 'gatherer', 'map runtime state', 'run/REPORT.md', 'agent-gatherer'); reportV4('D-001');
  addV4('D-002', 'tracer', 'trace runtime boundaries', 'run/TRACE.md', 'agent-tracer'); reportV4('D-002');
  addV4('D-003', 'reviewer', 'review runtime evidence', 'run/REVIEW.md', 'agent-reviewer'); reportV4('D-003');
  r = run(CONTRACT, ['finalize', '--contract', contractPath, '--acceptance', v4Acceptance, '--dispatch-ledger', v4Ledger, '--result', v4Result, '--root', root], root);
  check('version 4 rejects serialized work presented as parallel', r.status === 1 && /records at most 1 overlapping active work intervals/.test(r.out) && !existsSync(v4Result), r.out);
  rmSync(v4Ledger, { force: true });
  rmSync(`${v4Ledger}.journal.jsonl`, { force: true });
  addV4Unbound('gatherer', 'map runtime state', 'run/REPORT.md', 'agent-reused');
  addV4Unbound('tracer', 'trace runtime boundaries', 'run/TRACE.md', 'agent-reused');
  reportV4('D-001'); reportV4('D-002');
  addV4Unbound('reviewer', 'review runtime evidence', 'run/REVIEW.md', 'agent-reviewer'); reportV4('D-003');
  r = run(CONTRACT, ['finalize', '--contract', contractPath, '--acceptance', v4Acceptance, '--dispatch-ledger', v4Ledger, '--result', v4Result, '--root', root], root);
  check('version 4 rejects distinct declared roles backed by one actor', r.status === 1 && /dispatch actors must be distinct/.test(r.out) && !existsSync(v4Result), r.out);
  rmSync(v4Ledger, { force: true });
  rmSync(`${v4Ledger}.journal.jsonl`, { force: true });
  addV4('D-001', 'gatherer', 'map runtime state', 'run/REPORT.md', 'agent-gatherer');
  addV4('D-002', 'tracer', 'trace runtime boundaries', 'run/TRACE.md', 'agent-tracer');
  reportV4('D-001'); reportV4('D-002');
  addV4('D-003', 'reviewer', 'review runtime evidence', 'run/REVIEW.md', 'agent-reviewer'); reportV4('D-003');
  const dependencyEvents = readFileSync(`${v4Ledger}.journal.jsonl`, 'utf8').trim().split('\n').map(JSON.parse);
  const reviewerAdd = dependencyEvents.find((event) => event.op === 'add' && event.id === 'D-003');
  writeFileSync(`${v4Ledger}.journal.jsonl`, `${[reviewerAdd, ...dependencyEvents.filter((event) => event !== reviewerAdd)].map(JSON.stringify).join('\n')}\n`);
  r = run(CONTRACT, ['finalize', '--contract', contractPath, '--acceptance', v4Acceptance, '--dispatch-ledger', v4Ledger, '--result', v4Result, '--root', root], root);
  check('version 4 rejects validator dispatch before dependencies report', r.status === 1 && /activates D-003 before dependency D-001 is reported/.test(r.out) && !existsSync(v4Result), r.out);
  rmSync(v4Ledger, { force: true });
  rmSync(`${v4Ledger}.journal.jsonl`, { force: true });
  addV4('D-001', 'gatherer', 'map runtime state', 'run/REPORT.md', 'agent-gatherer');
  addV4('D-002', 'tracer', 'trace runtime boundaries', 'run/TRACE.md', 'agent-tracer');
  reportV4('D-001'); reportV4('D-002');
  addV4('D-003', 'reviewer', 'review runtime evidence', 'run/REVIEW.md', 'agent-reviewer'); reportV4('D-003');
  const finalizeV4 = (result = v4Result) => run(CONTRACT, ['finalize', '--contract', contractPath, '--acceptance', v4Acceptance, '--dispatch-ledger', v4Ledger, '--result', result, '--root', root], root);
  r = finalizeV4();
  check('version 4 finalization rejects a legacy PASS without checked evidence', r.status === 1 && /blocking criteria not PASS.*Q-001/.test(r.out) && !existsSync(v4Result), r.out);
  const recordV4 = (id, verdict, actor, proof) => run(CONTRACT, ['record', '--contract', contractPath, '--acceptance', v4Acceptance, '--dispatch-ledger', v4Ledger, '--criterion', id, '--verdict', verdict, '--actor', actor, '--proof', proof, '--root', root], root);
  r = recordV4('Q-001', 'PASS', 'tool', 'v4 fixture was checked again');
  check('fresh acceptance appends after a legacy decision', r.status === 0 && /attempt 2/.test(r.out), r.out);
  r = finalizeV4();
  check('version 4 finalization requires recorded overlapping work intervals and artifacts', r.status === 0 && existsSync(v4Result), r.out);

  // Keep the unstructured ledger above intact for legacy replay. These reports
  // exercise the same contract through the public dispatch and acceptance CLIs.
  {
    const plan = structuredClone(orchestrated);
    const subject = join(runDir, 'NAMED.json');
    const log = join(runDir, 'NAMED.md');
    const decisions = join(runDir, 'DECISIONS.md');
    const criterion = plan.quality.criteria[0];
    criterion.checks = ['mode', 'expiry'];
    const argv = ['node', '--version'];
    criterion.commands = { mode: { argv }, expiry: { argv } };
    for (const unit of plan.units) unit.artifact = `run/${unit.id}-named.md`;
    const savePlan = () => writeFileSync(subject, JSON.stringify(plan));
    savePlan();
    const observe = (id, cmd = argv) => run(CONTRACT, ['observe', '--contract', subject,
      '--criterion', 'Q-001', '--check', id, '--', ...cmd], root);
    r = observe('mode', ['node', '-v']);
    check('cannot substitute an undeclared command', r.status !== 0 && /differs from the declared/.test(r.out), r.out);
    const observation = id => {
      const result = observe(id);
      const source = result.stdout.match(/^CHECK Q-001 \S+ PASS (obs-[a-f0-9]{64})$/m)?.[1];
      check('record current execution for ' + id, result.status === 0 && !!source, result.out);
      return source;
    };
    const mode = observation('mode');
    const expiry = observation('expiry');
    const replay = observation('mode');
    const reports = [
      `CHECK Q-001 mode PASS ${mode}\nCHECK Q-001 expiry PASS ${expiry}`,
      `CHECK Q-001 mode UNKNOWN -\nCHECK Q-001 expiry PASS ${expiry}`,
      `RESOLVE Q-001 mode PASS ${replay}\nCHECK Q-001 expiry PASS ${expiry}`,
    ];
    const dispatch = (unit) => run(LEDGER, ['add', '--ledger', log, '--contract', subject, '--unit', unit.id,
      '--role', unit.role, '--model', unit.model, '--brief', unit.brief, '--artifact', unit.artifact, '--actor-id', unit.id], root);
    const report = (i) => {
      const unit = plan.units[i];
      writeFileSync(join(root, unit.artifact), reports[i]);
      return run(LEDGER, ['update', '--ledger', log, '--id', unit.id, '--status', 'reported'], root);
    };
    const cli = (action, ...args) => run(CONTRACT, [action, '--contract', subject, '--dispatch-ledger', log, '--root', root, ...args], root);
    const record = verdict => cli('record', '--acceptance', decisions, '--criterion', 'Q-001', '--verdict', verdict,
      '--proof', 'checked the release', '--actor', 'tool');
    const finish = name => cli('finalize', '--acceptance', decisions, '--result', join(runDir, name));
    for (const unit of plan.units.slice(0, 2)) {
      r = dispatch(unit);
      check(`dispatch named check ${unit.id}`, r.status === 0, r.out);
    }
    report(0); report(1);
    r = cli('synthesize');
    check('pending independent report keeps a disputed mode unknown', r.status === 1 && /missing-report/.test(r.stdout)
      && JSON.parse(r.stdout).criteria[0].verdict === 'UNKNOWN', r.out);
    check('a pending unit cannot be bypassed with a pass', record('PASS').status === 1 && !existsSync(decisions));
    dispatch(plan.units[2]); report(2);
    r = cli('synthesize', '--criterion', 'Q-001');
    check('independent resolution settles the dispute and counts copied evidence once', r.status === 0
      && JSON.parse(r.stdout).criteria[0].checks[1].uniqueSourceCount === 1, r.out);
    check('inconsistent verdicts cannot be recorded', record('FAIL').status === 1 && record('N/A').status === 1);
    r = record('PASS');
    check('every check survives into the recorded decision', r.status === 0
      && readFileSync(decisions, 'utf8').includes('[mode=PASS expiry=PASS]'), r.out);
    r = finish('named-pass.json');
    check('a supported decision finalizes', r.status === 0, r.out);
    const proofPath = join(runDir, 'observations', replay + '.md');
    const savedProof = readFileSync(proofPath);
    writeFileSync(proofPath, readFileSync(join(runDir, 'observations', expiry + '.md')));
    r = cli('synthesize');
    check('copying a receipt across checks invalidates resolution and finalization',
      r.status === 1 && /unverified-observation/.test(r.stdout) && record('PASS').status === 1
      && finish('stale-proof.json').status === 1, r.out);
    writeFileSync(proofPath, savedProof);
    const original = readFileSync(decisions, 'utf8');
    const { binding, ...row } = parseAcceptance(decisions, plan)[0];
    writeFileSync(decisions, original + renderAcceptance({ ...row, attempt: 2, proof: 'mode only' }, binding));
    r = finish('omitted-check.json');
    check('even a digest-bound decision cannot drop a check or fall back to the earlier pass',
      r.status === 1 && /blocking criteria not PASS/.test(r.out), r.out);
    writeFileSync(decisions, original);
    plan.units[2].effort = 'medium';
    savePlan();
    r = cli('synthesize');
    check('changing resolver eligibility reopens the decision', r.status === 1 && /ineligible-resolution/.test(r.stdout)
      && finish('stale.json').status === 1 && record('PASS').status === 1 && record('FAIL').status === 1, r.out);
    check('the lead can preserve uncertainty', record('UNKNOWN').status === 0);
    const { binding: unresolved, ...unknown } = parseAcceptance(decisions, plan)[1];
    writeFileSync(decisions, original + renderAcceptance({ ...unknown, verdict: 'PASS' }, unresolved));
    r = finish('unsupported-pass.json');
    check('finalization recomputes uncertainty even with a matching snapshot and decision digest',
      r.status === 1 && /blocking criteria not PASS/.test(r.out), r.out);
    writeFileSync(decisions, original);
    plan.units[2].effort = 'high';
    criterion.checks.push('missing-input');
    criterion.commands['missing-input'] = { argv };
    savePlan();
    r = cli('synthesize');
    check('omitted inputs remain visible and prevent acceptance', r.status === 1 && /missing-row/.test(r.stdout)
      && record('PASS').status === 1 && finish('missing.json').status === 1, r.out);
    writeFileSync(join(root, plan.units[0].artifact), reports[0] + '\nCHECK Q-001 missing-input PASS another');
    r = cli('synthesize');
    check('synthesis rejects report drift before interpreting the new row', r.status === 1 && /digest mismatch/.test(r.out), r.out);
  }

  const evidenceContract = structuredClone(orchestrated);
  evidenceContract.runtime.receipts = 'run/EVIDENCE_RECEIPTS.jsonl';
  evidenceContract.quality.criteria.push({ ...evidenceContract.quality.criteria[0], id: 'Q-002', description: 'Independent review passes.', oracle: 'review', proof: 'independent report', owner: 'reviewer' });
  for (const unit of evidenceContract.units.slice(1)) unit.qualityCriteria = ['Q-002'];
  const writeEvidenceContract = () => writeFileSync(contractPath, `${JSON.stringify(evidenceContract, null, 2)}\n`);
  const evidenceRuntime = (command, flags = []) => run(RUNTIME, [command, '--root', root, '--contract', contractPath, ...flags], root);
  const evidenceRefs = ['--ledger', v4Ledger, '--acceptance', v4Acceptance];
  const unresolvedEvidence = () => JSON.parse(evidenceRuntime('status', ['--json']).stdout).acceptance.unresolved.items;
  const onlyQ002 = (verdict) => JSON.stringify(unresolvedEvidence()) === JSON.stringify([{ criterionId: 'Q-002', verdict }]);
  const nextEvidenceResult = join(runDir, 'NEXT_EVIDENCE_RESULT.json');
  writeEvidenceContract();
  r = recordV4('Q-001', 'PASS', 'tool', 'source check');
  check('criterion remapping accepts fresh checked evidence', r.status === 0 && /attempt 3/.test(r.out), r.out);
  r = recordV4('Q-002', 'PASS', 'reviewer@gpt-5.6-terra', 'review checked report');
  check('independent reviewer binds its checked report', r.status === 0 && /attempt 1/.test(r.out), r.out);
  r = evidenceRuntime('init');
  check('evidence fixture runtime initializes', r.status === 0, r.out);
  r = evidenceRuntime('checkpoint', evidenceRefs);
  check('runtime status resolves both current criteria', r.status === 0 && unresolvedEvidence().length === 0, r.out);

  evidenceContract.revision++;
  evidenceContract.units[2].wave++;
  writeEvidenceContract();
  r = evidenceRuntime('replan', evidenceRefs);
  check('administrative replan preserves both matching decisions', r.status === 0 && unresolvedEvidence().length === 0, r.out);

  evidenceContract.units[2].decision = 'Can we accept the new behavior?';
  writeEvidenceContract();
  check('a changed worker decision reopens the affected criterion', onlyQ002('MISSING'));
  delete evidenceContract.units[2].decision;
  writeEvidenceContract();

  // D-002 is already a dependency of D-003. The evidence set stays the same when
  // D-002 ceases to directly validate Q-002, but its responsibility has changed.
  evidenceContract.units[1].qualityCriteria = ['Q-001'];
  writeEvidenceContract();
  check('a direct requirement becoming only a dependency invalidates the earlier proof',
    unresolvedEvidence().some((item) => item.criterionId === 'Q-002' && item.verdict === 'MISSING'));
  evidenceContract.units[1].qualityCriteria = ['Q-002'];
  writeEvidenceContract();

  evidenceContract.revision++;
  Object.assign(evidenceContract.quality.criteria[1], { description: 'Manual inspection passes.', oracle: 'artifact', proof: 'inspection', owner: 'lead' });
  const boundHistory = readFileSync(v4Acceptance, 'utf8');
  writeEvidenceContract();
  r = evidenceRuntime('replan', evidenceRefs);
  check('criterion replan reopens only the changed definition and preserves its former owner', r.status === 0 && onlyQ002('MISSING'), r.out);
  r = finalizeV4(nextEvidenceResult);
  check('finalization rejects the obsolete criterion PASS after replan', r.status === 1 && /blocking criteria not PASS: Q-002/.test(r.out) && !existsSync(nextEvidenceResult), r.out);
  const leadReview = (verdict, proof) => recordV4('Q-002', verdict, 'lead@gpt-5.6-sol', proof);
  r = leadReview('PASS', 'fresh inspection');
  check('new owner appends a decision while preserving earlier evidence', r.status === 0 && /attempt 2/.test(r.out) && readFileSync(v4Acceptance, 'utf8').startsWith(boundHistory), r.out);
  r = leadReview('FAIL', 'new inspection found a failure');
  check('latest eligible FAIL supersedes PASS in status', r.status === 0 && /attempt 3/.test(r.out) && onlyQ002('FAIL'), r.out);
  r = finalizeV4(nextEvidenceResult);
  check('latest eligible FAIL blocks finalization', r.status === 1 && /blocking criteria not PASS: Q-002/.test(r.out), r.out);
  r = leadReview('PASS', 'fresh inspection after resolving the failure');
  check('a later eligible attempt can resolve the failure', r.status === 0 && /attempt 4/.test(r.out), r.out);
  r = finalizeV4(nextEvidenceResult);
  check('new evidence finalizes the replanned criteria', r.status === 0, r.out);
  const resultRefs = [...evidenceRefs, '--result', nextEvidenceResult];
  r = evidenceRuntime('checkpoint', resultRefs);
  check('runtime accepts the result with the same checked decisions', r.status === 0, r.out);

  const reviewPath = join(runDir, 'REVIEW.md');
  const savedReview = readFileSync(reviewPath);
  rmSync(reviewPath);
  try {
    linkSync(join(runDir, 'REPORT.md'), reviewPath);
    r = run(CONTRACT, ['check', '--contract', contractPath, '--root', root], root);
    check('a hard link cannot turn a work report into independent review evidence',
      r.status === 1 && /share a report/.test(r.out), r.out);
  } finally {
    rmSync(reviewPath, { force: true });
    writeFileSync(reviewPath, savedReview);
  }

  const tracePath = join(runDir, 'TRACE.md');
  const trace = readFileSync(tracePath);
  writeFileSync(tracePath, '# Edited report\n');
  check('report byte drift reopens only its dependent criterion', onlyQ002('MISSING'));
  r = evidenceRuntime('verify');
  check('runtime refuses to verify a result with changed report bytes', r.status === 1 && /D-002.*digest mismatch/.test(r.out), r.out);
  writeFileSync(tracePath, trace);
  r = evidenceRuntime('verify');
  check('runtime verifies the result when the exact report is present', r.status === 0, r.out);
  r = leadReview('PASS', 'separate later inspection');
  check('proof can be recorded again against identical checked inputs', r.status === 0 && /attempt 5/.test(r.out), r.out);
  r = evidenceRuntime('checkpoint', resultRefs);
  check('an old result cannot be rebound to a new PASS attempt', r.status === 1 && /bound result acceptance criteria mismatch/.test(r.out), r.out);

  evidenceContract.quality.criteria[1].blocking = false;
  writeEvidenceContract();
  const optionalResult = join(runDir, 'OPTIONAL_EVIDENCE_RESULT.json');
  writeFileSync(tracePath, '# Edited optional report\n');
  r = finalizeV4(optionalResult);
  check('finalization still checks a report for optional criteria', r.status === 1 && /D-002.*digest mismatch/.test(r.out) && !existsSync(optionalResult), r.out);
  writeFileSync(tracePath, trace);
  r = finalizeV4(optionalResult);
  check('optional criterion may remain unresolved with an intact report', r.status === 0, r.out);
  evidenceContract.quality.criteria[1].blocking = true;
  writeEvidenceContract();

  const sourcePath = join(root, 'source.txt');
  const originalSource = readFileSync(sourcePath);
  writeFileSync(sourcePath, 'source dependency changed\n');
  check('status does not claim PASS against an unchecked source change', unresolvedEvidence().length === 2);
  const changedSnapshotPath = join(runDir, 'EVIDENCE_SNAPSHOT.json');
  r = run(SNAPSHOT, ['prepare', '--root', root, '--out', changedSnapshotPath, '--cache', join(runDir, 'cache'), '--untracked', 'exclude'], root);
  check('changed source snapshot prepares', r.status === 0, r.out);
  evidenceContract.revision++;
  evidenceContract.context.snapshot = 'EVIDENCE_SNAPSHOT.json';
  evidenceContract.context.snapshotId = JSON.parse(readFileSync(changedSnapshotPath, 'utf8')).snapshotId;
  writeEvidenceContract();
  r = evidenceRuntime('replan', evidenceRefs);
  check('source replan reopens both criteria with unknown transitive coverage', r.status === 0 && unresolvedEvidence().length === 2, r.out);
  writeFileSync(sourcePath, originalSource);

  orchestrated.units[1].tier = 'frontier';
  orchestrated.units[1].model = 'gpt-5.6-sol';
  writeFileSync(contractPath, `${JSON.stringify(orchestrated, null, 2)}\n`);
  r = run(CONTRACT, ['check', '--contract', contractPath, '--root', root], root);
  check('version 4 permits an operative at the lead tier', r.status === 0, r.out);
  writeContract(1, git(root, ['rev-parse', 'HEAD']), firstSnapshot.snapshotId);

  const indexedLink = join(root, 'prefix-link.txt');
  const ignoredPrefix = join(runDir, 'ignored-prefix.txt');
  const linkPayload = join(outer, 'prefix-link-payload.txt');
  writeFileSync(ignoredPrefix, 'ignored target sentinel\n');
  writeFileSync(linkPayload, 'run/ignored-prefix.txt');
  const indexedLinkOid = git(root, ['hash-object', '-w', linkPayload]);
  rmSync(linkPayload);
  try { symlinkSync('run/ignored-prefix.txt', indexedLink, 'file'); }
  catch { writeFileSync(indexedLink, 'run/ignored-prefix.txt'); }
  git(root, ['update-index', '--add', '--cacheinfo', `120000,${indexedLinkOid},prefix-link.txt`]);
  const linkedPrefix = writeContract(1, git(root, ['rev-parse', 'HEAD']), firstSnapshot.snapshotId, {
    runtime: { stablePrefix: ['prefix-link.txt'] },
  });
  let linkedPrefixRejected = false;
  try { compileStablePrefix(root, linkedPrefix.runtime); }
  catch (error) { linkedPrefixRejected = /regular Git stage-0 file/.test(error.message); }
  check('stable prefix rejects tracked links before reading an ignored target', linkedPrefixRejected);
  git(root, ['update-index', '--force-remove', 'prefix-link.txt']);
  rmSync(indexedLink);
  writeContract(1, linkedPrefix.head, firstSnapshot.snapshotId);

  const caseAliased = writeContract(1, git(root, ['rev-parse', 'HEAD']), firstSnapshot.snapshotId, {
    runtime: { receipts: 'run/host_capabilities.json' },
  });
  r = run(CONTRACT, ['check', '--contract', contractPath, '--root', root], root);
  check('runtime authority paths must differ portably', r.status === 1 && /must differ portably/.test(r.out), r.out);
  writeContract(1, caseAliased.head, firstSnapshot.snapshotId);

  const receiptAlias = join(runDir, 'receipt-alias.jsonl');
  linkSync(capabilityPath, receiptAlias);
  const physicalAlias = writeContract(1, git(root, ['rev-parse', 'HEAD']), firstSnapshot.snapshotId, {
    runtime: { receipts: 'run/receipt-alias.jsonl' },
  });
  r = run(CONTRACT, ['check', '--contract', contractPath, '--root', root], root);
  check('runtime authority paths must not share one physical file', r.status === 1 && /same physical file/.test(r.out), r.out);
  rmSync(receiptAlias);
  writeContract(1, physicalAlias.head, firstSnapshot.snapshotId);

  const unignored = writeContract(1, git(root, ['rev-parse', 'HEAD']), firstSnapshot.snapshotId, { runtime: { receipts: 'RUNTIME.jsonl' } });
  r = run(CONTRACT, ['check', '--contract', contractPath, '--root', root], root);
  check('runtime state must use an ignored path', r.status === 1 && /repository-ignored/.test(r.out), r.out);
  writeContract(1, unignored.head, firstSnapshot.snapshotId);

  const tooSmall = writeContract(1, git(root, ['rev-parse', 'HEAD']), firstSnapshot.snapshotId, { runtime: { maxStablePrefixBytes: 1 } });
  r = run(CONTRACT, ['check', '--contract', contractPath, '--root', root], root);
  check('stable-prefix byte budget fails closed', r.status === 1 && /stable prefix exceeds/.test(r.out), r.out);
  writeContract(1, tooSmall.head, firstSnapshot.snapshotId);

  const capabilityBytes = readFileSync(capabilityPath);
  const unsupported = JSON.parse(capabilityBytes.toString('utf8'));
  unsupported.capabilities.promptCaching = 'unsupported';
  writeFileSync(capabilityPath, `${JSON.stringify(unsupported, null, 2)}\n`);
  const required = writeContract(1, git(root, ['rev-parse', 'HEAD']), firstSnapshot.snapshotId, {
    runtime: { policy: { promptCaching: 'require', compaction: 'prefer', contextEditing: 'prefer', hostMemory: 'prefer', taskBudget: 'prefer' } },
  });
  r = run(CONTRACT, ['check', '--contract', contractPath, '--root', root], root);
  check('required unavailable capability fails closed', r.status === 1 && /promptCaching/.test(r.out), r.out);
  writeFileSync(capabilityPath, capabilityBytes);
  writeContract(1, required.head, firstSnapshot.snapshotId);

  const visibleBundles = writeContract(1, git(root, ['rev-parse', 'HEAD']), firstSnapshot.snapshotId);
  visibleBundles.context.bundleDir = 'bundles';
  visibleBundles.context.snapshot = 'run/CONTEXT_SNAPSHOT.json';
  const visibleBundleContractPath = join(root, 'VISIBLE_BUNDLE_CONTRACT.json');
  writeFileSync(visibleBundleContractPath, `${JSON.stringify(visibleBundles, null, 2)}\n`);
  r = run(RUNTIME, ['init', '--root', root, '--contract', visibleBundleContractPath], root);
  check('runtime init refuses a Git-visible bundle directory', r.status === 1
    && /context\.bundleDir must use a repository-ignored path/.test(r.out) && !existsSync(runtimePath), r.out);
  rmSync(visibleBundleContractPath);
  visibleBundles.context.snapshot = 'CONTEXT_SNAPSHOT.json';
  for (const bundleDir of ['../../outside', '/outside']) {
    visibleBundles.context.bundleDir = bundleDir;
    writeFileSync(contractPath, `${JSON.stringify(visibleBundles, null, 2)}\n`);
    r = run(RUNTIME, ['init', '--root', root, '--contract', contractPath], root);
    check(`runtime init refuses unsafe bundle directory ${bundleDir}`, r.status === 1 && !existsSync(runtimePath), r.out);
  }
  visibleBundles.context.bundleDir = 'bundles';
  writeFileSync(contractPath, `${JSON.stringify(visibleBundles, null, 2)}\n`);
  r = run(RUNTIME, ['init', '--root', root, '--contract', contractPath], root);
  check('runtime init accepts the contract-relative default bundle directory', r.status === 0 && existsSync(runtimePath), r.out);
  rmSync(runtimePath, { force: true });
  const visibleContractPath = join(root, 'VISIBLE_RUN_CONTRACT.json');
  const visibleSnapshotPath = join(root, 'VISIBLE_SNAPSHOT.json');
  const snapshotBytes = readFileSync(snapshotPath);
  writeFileSync(visibleSnapshotPath, snapshotBytes);
  const visibleSnapshot = writeContract(1, git(root, ['rev-parse', 'HEAD']), firstSnapshot.snapshotId);
  visibleSnapshot.context.snapshot = 'VISIBLE_SNAPSHOT.json';
  writeFileSync(visibleContractPath, `${JSON.stringify(visibleSnapshot, null, 2)}\n`);
  r = run(RUNTIME, ['init', '--root', root, '--contract', visibleContractPath], root);
  check('runtime init refuses a Git-visible snapshot receipt', r.status === 1
    && /context\.snapshot must use a repository-ignored path/.test(r.out) && !existsSync(runtimePath), r.out);
  rmSync(visibleContractPath, { force: true });
  rmSync(visibleSnapshotPath, { force: true });
  writeContract(1, git(root, ['rev-parse', 'HEAD']), firstSnapshot.snapshotId);

  const tamperedSnapshot = JSON.parse(snapshotBytes.toString('utf8'));
  tamperedSnapshot.state.staged = [{ status: 'A', path: 'source.txt' }];
  writeFileSync(snapshotPath, `${JSON.stringify(tamperedSnapshot, null, 2)}\n`);
  r = run(CONTRACT, ['check', '--contract', contractPath, '--root', root], root);
  check('a self-inconsistent receipt is not reported as context snapshot drift', r.status === 1
    && /self-inconsistent/.test(r.out) && /not context snapshot drift/.test(r.out), r.out);
  writeFileSync(snapshotPath, snapshotBytes);
  writeFileSync(join(root, 'source.txt'), 'two\n');
  r = run(CONTRACT, ['check', '--contract', contractPath, '--root', root], root);
  check('a tracked edit is still reported as context snapshot drift', r.status === 1
    && /context snapshot drift; prepare a new receipt/.test(r.out), r.out);
  writeFileSync(join(root, 'source.txt'), 'one\n');

  r = run(RUNTIME, ['init', '--root', root, '--contract', contractPath], root);
  check('runtime chain initializes', r.status === 0 && /sequence 1/.test(r.out), r.out);
  const initializedChain = readFileSync(runtimePath, 'utf8');
  r = run(RUNTIME, ['status', '--root', root, '--contract', contractPath, '--limit', '1', '--json'], root);
  const initialStatus = r.status === 0 ? JSON.parse(r.stdout) : null;
  check('status bounds pointers and reports planned work without mutating', initialStatus?.checkpoint === null
    && initialStatus?.pendingDispatches?.items[0]?.status === 'planned'
    && initialStatus?.acceptance?.unresolved?.items[0]?.verdict === 'MISSING'
    && initialStatus?.readPointers?.items.length === 1 && initialStatus?.readPointers?.omitted === 4
    && readFileSync(runtimePath, 'utf8') === initializedChain, r.out);
  r = run(RUNTIME, ['prefix', '--root', root, '--contract', contractPath], root);
  check('stable prefix emits exact bounded payload', r.status === 0 && /Stable instructions/.test(r.out) && /CODE-OPS-STABLE-PREFIX 1/.test(r.out), r.out);

  writeFileSync(join(runDir, 'REPORT.md'), '# Report\n\nComplete.\n');
  r = run(LEDGER, ['add', '--ledger', ledgerPath, '--role', 'gatherer', '--brief', 'map runtime state', '--artifact', 'run/REPORT.md', '--model', 'gpt-5.6-terra'], root);
  check('fixture dispatch records', r.status === 0, r.out);
  r = run(LEDGER, ['update', '--ledger', ledgerPath, '--id', 'D-001', '--status', 'reported'], root);
  check('fixture dispatch reports', r.status === 0, r.out);
  const checkpointArgs = ['checkpoint', '--root', root, '--contract', contractPath, '--ledger', 'run/DISPATCH_LEDGER.md', '--artifact', 'run/REPORT.md', '--acceptance', 'run/ACCEPTANCE_LEDGER.md'];
  for (const [name, content, pattern] of [
    ['header', 'invalid\n', /invalid header/],
    ['unknown criterion', `${ACCEPT_HEADER}| Q-002 | 1 | PASS | evidence | tool | |\n`, /unknown criterion/],
    ['attempt gap', `${ACCEPT_HEADER}| Q-001 | 2 | PASS | evidence | tool | |\n`, /attempt sequence/],
    ['empty proof', `${ACCEPT_HEADER}| Q-001 | 1 | PASS | | tool | |\n`, /empty proof/],
    ['wrong owner', `${ACCEPT_HEADER}| Q-001 | 1 | PASS | evidence | user | |\n`, /actor does not match/],
  ]) {
    writeFileSync(acceptancePath, content);
    r = run(RUNTIME, checkpointArgs, root);
    check(`checkpoint rejects acceptance ${name} without appending`, r.status === 1 && pattern.test(r.out)
      && readFileSync(runtimePath, 'utf8') === initializedChain, r.out);
  }
  const partialAcceptance = `${ACCEPT_HEADER}| Q-001 | 1 | UNKNOWN | pending tool execution | tool | |\n`;
  writeFileSync(acceptancePath, partialAcceptance);
  r = run(RUNTIME, checkpointArgs, root);
  check('checkpoint accepts incomplete acceptance state', r.status === 0 && /sequence 2/.test(r.out), r.out);
  r = run(RUNTIME, ['resume', '--root', root, '--contract', contractPath], root);
  check('resume revalidates and appends', r.status === 0 && /sequence 3/.test(r.out), r.out);
  r = run(RUNTIME, [
    'observe', '--root', root, '--contract', contractPath, '--observability', 'observed', '--cache-event', 'hit', '--cache-event', 'write', '--source', 'provider-usage',
    '--cache-read-input-tokens', '1200', '--cache-write-input-tokens', '400', '--input-tokens', '1600', '--output-tokens', '100',
    '--unit', 'D-001', '--model', 'gpt-5.6-terra', '--reasoning-tokens', '40',
  ], root);
  check('provider cache telemetry appends', r.status === 0 && /sequence 4/.test(r.out), r.out);
  const attributedObservation = replayRuntimeReceipts(readFileSync(runtimePath, 'utf8')).events.at(-1).observation;
  check('observation preserves actual unit model and reasoning usage', attributedObservation.unitId === 'D-001'
    && attributedObservation.model === 'gpt-5.6-terra' && attributedObservation.reasoningTokens === 40);
  r = run(RUNTIME, ['observe', '--root', root, '--contract', contractPath, '--observability', 'observed', '--source', 'provider-usage', '--input-tokens', '1', '--unit', 'D-999'], root);
  check('observation rejects attribution to an unknown unit', r.status === 1 && /not in the current contract/.test(r.out), r.out);
  r = run(RUNTIME, ['status', '--root', root, '--contract', contractPath, '--json'], root);
  const cleanStatus = r.status === 0 ? JSON.parse(r.stdout) : null;
  check('status verifies checkpoint with partial acceptance coverage', cleanStatus?.checkpoint?.verified
    && cleanStatus?.pendingDispatches?.total === 0 && cleanStatus?.acceptance?.unresolved?.items[0]?.verdict === 'UNKNOWN'
    && cleanStatus?.tokenBudgets?.overruns?.items[0]?.unitId === 'D-001'
    && cleanStatus?.tokenBudgets?.overruns?.items[0]?.exceeded?.includes('input')
    && cleanStatus?.tokenBudgets?.overruns?.items[0]?.exceeded?.includes('output')
    && cleanStatus?.tokenBudgets?.overruns?.items[0]?.exceeded?.includes('reasoning'), r.out);
  const beforeResultCheckpoint = readFileSync(runtimePath, 'utf8');
  const customAcceptancePath = join(runDir, 'CUSTOM_ACCEPTANCE.md');
  const customResultPath = join(runDir, 'CUSTOM_RESULT.json');
  writeFileSync(customAcceptancePath, ACCEPT_HEADER + '| Q-001 | 1 | PASS | synthetic check | tool | |\n');
  r = run(CONTRACT, ['finalize', '--root', root, '--contract', contractPath, '--acceptance', customAcceptancePath,
    '--dispatch-ledger', ledgerPath, '--result', customResultPath], root);
  check('fixture finalizes at custom result and acceptance paths', r.status === 0, r.out);
  r = run(RUNTIME, ['checkpoint', '--root', root, '--contract', contractPath, '--ledger', 'run/DISPATCH_LEDGER.md',
    '--acceptance', 'run/CUSTOM_ACCEPTANCE.md', '--result', 'run/CUSTOM_RESULT.json'], root);
  check('checkpoint binds a custom result with its exact digest', r.status === 0
    && replayRuntimeReceipts(readFileSync(runtimePath, 'utf8')).latestCheckpoint.references.result.path === 'run/CUSTOM_RESULT.json', r.out);
  writeFileSync(customResultPath, readFileSync(customResultPath, 'utf8') + '\n');
  r = run(RUNTIME, ['resume', '--root', root, '--contract', contractPath], root);
  check('resume refuses custom result digest drift', r.status === 1 && /result digest mismatch/.test(r.out), r.out);
  writeFileSync(runtimePath, beforeResultCheckpoint);
  const savedContract = readFileSync(contractPath);
  const savedLedger = readFileSync(ledgerPath);
  const savedJournal = readFileSync(`${ledgerPath}.journal.jsonl`);
  const expandedContract = JSON.parse(savedContract);
  expandedContract.budget.maxDispatches = 2;
  expandedContract.units.push({ ...expandedContract.units[0], id: 'D-002', phase: 'trace', wave: 2,
    brief: 'trace pending runtime state', artifact: 'run/PENDING.md', dependsOn: ['D-001'] });
  writeFileSync(contractPath, `${JSON.stringify(expandedContract, null, 2)}\n`);
  r = run(LEDGER, ['add', '--ledger', ledgerPath, '--role', 'gatherer', '--brief', 'trace pending runtime state', '--artifact', 'run/PENDING.md', '--model', 'gpt-5.6-terra'], root);
  check('fixture adds an in-flight dispatch after checkpoint', r.status === 0, r.out);
  const inFlightChain = readFileSync(runtimePath, 'utf8');
  r = run(RUNTIME, ['status', '--root', root, '--contract', contractPath, '--json'], root);
  const pendingStatus = r.status === 0 ? JSON.parse(r.stdout) : null;
  check('status reads current in-flight dispatches despite checkpoint drift', pendingStatus?.pendingDispatches?.total === 1
    && pendingStatus?.pendingDispatches?.items[0]?.unitId === 'D-002'
    && pendingStatus?.pendingDispatches?.items[0]?.status === 'dispatched'
    && pendingStatus?.drift?.items.some((item) => item.category === 'dispatch-ledger-changed')
    && readFileSync(runtimePath, 'utf8') === inFlightChain, r.out);
  writeFileSync(contractPath, savedContract);
  writeFileSync(ledgerPath, savedLedger);
  writeFileSync(`${ledgerPath}.journal.jsonl`, savedJournal);
  writeFileSync(acceptancePath, `${partialAcceptance}| Q-001 | 2 | N/A | not applicable claim | tool | deferred |\n`);
  r = run(RUNTIME, ['status', '--root', root, '--contract', contractPath, '--json'], root);
  const naStatus = r.status === 0 ? JSON.parse(r.stdout) : null;
  check('status keeps blocking N/A unresolved while reporting current coverage', naStatus?.acceptance?.valid
    && naStatus?.acceptance?.unresolved?.items[0]?.verdict === 'N/A'
    && naStatus?.drift?.items.some((item) => item.category === 'acceptance-changed'), r.out);
  rmSync(acceptancePath);
  r = run(RUNTIME, ['status', '--root', root, '--contract', contractPath, '--json'], root);
  const missingAcceptanceStatus = r.status === 0 ? JSON.parse(r.stdout) : null;
  check('status marks a missing checkpoint acceptance ledger invalid', missingAcceptanceStatus?.acceptance?.valid === false
    && missingAcceptanceStatus?.acceptance?.unresolved?.items[0]?.verdict === 'UNKNOWN', r.out);
  writeFileSync(acceptancePath, partialAcceptance);
  r = run(RUNTIME, ['metrics', '--root', root, '--contract', contractPath, '--json'], root);
  const metrics = r.status === 0 ? JSON.parse(r.stdout) : null;
  check('metrics preserve combined cache events and totals', metrics?.promptCache?.cacheReadInputTokens === 1200
    && metrics?.promptCache?.cacheWriteInputTokens === 400 && metrics?.promptCache?.events?.hit === 1
    && metrics?.promptCache?.events?.write === 1 && metrics?.resumes === 1 && metrics?.checkpoints === 1, r.out);
  const rawCapabilityFields = ['host', 'provider', 'model', 'source', 'observedAt'];
  const capabilityBinding = metrics?.hostCapabilities;
  check('runtime metrics minimize raw host provenance', capabilityBinding
    && rawCapabilityFields.every((field) => !(field in capabilityBinding))
    && Object.keys(capabilityBinding).sort().join(',') === 'outcomes,sha256,states', JSON.stringify(capabilityBinding));

  r = run(RUNTIME, [
    'observe', '--root', root, '--contract', contractPath, '--observability', 'unobservable', '--source', 'operator', '--input-tokens', '1',
  ], root);
  check('unobservable cache receipt rejects invented metrics', r.status === 1 && /cannot carry/.test(r.out), r.out);
  r = run(RUNTIME, ['observe', '--root', root, '--contract', contractPath, '--observability', 'unobservable', '--source', 'operator', '--reasoning-tokens', '1'], root);
  check('unobservable receipt also rejects invented reasoning metrics', r.status === 1 && /cannot carry/.test(r.out), r.out);

  const reportBytes = readFileSync(join(runDir, 'REPORT.md'));
  writeFileSync(join(runDir, 'REPORT.md'), '# Report\n\nChanged.\n');
  r = run(RUNTIME, ['resume', '--root', root, '--contract', contractPath], root);
  check('resume refuses checkpoint artifact drift', r.status === 1 && /artifact drift/.test(r.out), r.out);
  r = run(RUNTIME, ['status', '--root', root, '--contract', contractPath, '--json'], root);
  const driftStatus = r.status === 0 ? JSON.parse(r.stdout) : null;
  check('status reports artifact drift as a bounded pointer', driftStatus?.checkpoint?.verified === false
    && driftStatus?.drift?.items.some((item) => item.category === 'artifact' && item.path === 'run/REPORT.md')
    && !r.out.includes('Changed.'), r.out);
  writeFileSync(join(runDir, 'REPORT.md'), reportBytes);

  const goodChain = readFileSync(runtimePath, 'utf8');
  const legacyObservations = goodChain.trimEnd().split('\n').map((line) => JSON.parse(line));
  for (const event of legacyObservations) if (event.observation) {
    delete event.observation.unitId; delete event.observation.model; delete event.observation.reasoningTokens;
  }
  for (const [index, event] of legacyObservations.entries()) {
    event.previousReceiptSha256 = index ? legacyObservations[index - 1].receiptSha256 : null;
    event.receiptSha256 = receiptDigest(event);
  }
  let legacyReplays = false;
  try { replayRuntimeReceipts(`${legacyObservations.map((entry) => JSON.stringify(entry)).join('\n')}\n`); legacyReplays = true; } catch {}
  check('legacy observation schema still replays', legacyReplays);
  writeFileSync(acceptancePath, `${ACCEPT_HEADER}| Q-001 | 1 | PASS | evidence | user | |\n`);
  const invalidAcceptanceChain = goodChain.trimEnd().split('\n').map((line) => JSON.parse(line));
  const invalidAcceptanceDigest = createHash('sha256').update(readFileSync(acceptancePath)).digest('hex');
  for (const [index, event] of invalidAcceptanceChain.entries()) {
    if (event.references.acceptance) event.references.acceptance.sha256 = invalidAcceptanceDigest;
    event.previousReceiptSha256 = index ? invalidAcceptanceChain[index - 1].receiptSha256 : null;
    event.receiptSha256 = receiptDigest(event);
  }
  const invalidAcceptanceText = `${invalidAcceptanceChain.map((entry) => JSON.stringify(entry)).join('\n')}\n`;
  writeFileSync(runtimePath, invalidAcceptanceText);
  r = run(RUNTIME, ['resume', '--root', root, '--contract', contractPath], root);
  check('resume validates acceptance semantics beyond matching hashes', r.status === 1 && /actor does not match/.test(r.out)
    && readFileSync(runtimePath, 'utf8') === invalidAcceptanceText, r.out);
  writeFileSync(runtimePath, goodChain);
  writeFileSync(acceptancePath, partialAcceptance);
  const firstReceipt = JSON.parse(goodChain.split('\n')[0]);
  const linkedObservation = { ...attributedObservation, linkage: {
    runId: firstReceipt.binding.runId, contractRevision: 1, taskId: 'task-one', attemptId: 'attempt-one',
    parentAttemptId: null, relation: 'initial', sourceKind: 'operator', recordIds: ['a'.repeat(64)],
  } };
  const linkedChain = (observations) => {
    const events = [structuredClone(firstReceipt)];
    for (const observation of observations) {
      const event = { ...structuredClone(firstReceipt), kind: 'observation', sequence: events.length + 1,
        previousReceiptSha256: events.at(-1).receiptSha256, observation };
      event.receiptSha256 = receiptDigest(event); events.push(event);
    }
    return events.map((event) => JSON.stringify(event)).join('\n') + '\n';
  };
  let linkedReplay;
  try { linkedReplay = replayRuntimeReceipts(linkedChain([linkedObservation, linkedObservation])); } catch { /* assertion below records red */ }
  check('linked identical imports replay without double counting', linkedReplay?.attribution?.linked.length === 1
    && linkedReplay?.attribution?.duplicates === 1);
  const retry = { ...linkedObservation, model: 'gpt-6-sol', linkage: { ...linkedObservation.linkage,
    attemptId: 'attempt-two', parentAttemptId: 'attempt-one', relation: 'retry', recordIds: ['b'.repeat(64)] } };
  let retryReplay;
  try { retryReplay = replayRuntimeReceipts(linkedChain([linkedObservation, retry])); } catch { /* assertion below records red */ }
  check('provider retry needs no dispatch redispatch and preserves both models', retryReplay?.attribution?.linked.length === 2);
  const uniqueMetrics = linkedReplay && runtimeMetrics(linkedReplay, linkedChain([linkedObservation, linkedObservation]));
  check('metrics and budgets share unique record attribution', uniqueMetrics?.promptCache.inputTokens === linkedObservation.inputTokens
    && runtimeUsage(linkedReplay.attribution, 'unitId').get('D-001')?.input === linkedObservation.inputTokens);
  const nullUsageReplay = replayRuntimeReceipts(linkedChain([{ ...linkedObservation, outputTokens: null }]));
  check('null output stays unknown in shared model usage', runtimeUsage(nullUsageReplay.attribution).get(linkedObservation.model)?.unknown.has('output'));
  const replanEvents = linkedChain([linkedObservation]).trimEnd().split('\n').map(JSON.parse);
  const replanEvent = { ...structuredClone(firstReceipt), sequence: 3, kind: 'replan', previousReceiptSha256: replanEvents.at(-1).receiptSha256,
    binding: { ...firstReceipt.binding, contractRevision: 2 }, references: JSON.parse(goodChain.split('\n')[1]).references };
  replanEvent.receiptSha256 = receiptDigest(replanEvent); replanEvents.push(replanEvent);
  const continued = { ...structuredClone(replanEvent), sequence: 4, kind: 'observation', references: firstReceipt.references,
    previousReceiptSha256: replanEvent.receiptSha256, observation: { ...retry, linkage: { ...retry.linkage, contractRevision: 2 } } };
  continued.receiptSha256 = receiptDigest(continued); replanEvents.push(continued);
  let continuity;
  try { continuity = replayRuntimeReceipts(replanEvents.map((event) => JSON.stringify(event)).join('\n') + '\n'); } catch { /* assertion below */ }
  check('replan preserves the prior task and parent attempt across revisions', continuity?.attribution.linked.length === 2);
  for (const [name, changed] of [
    ['identity conflict', { ...linkedObservation, inputTokens: 7 }],
    ['record overlap', { ...retry, linkage: { ...retry.linkage, recordIds: ['a'.repeat(64), 'b'.repeat(64)] } }],
    ['missing parent', { ...retry, linkage: { ...retry.linkage, parentAttemptId: 'missing' } }],
    ['invalid repair', { ...retry, linkage: { ...retry.linkage, relation: 'repair' } }],
    ['unknown metadata', { ...retry, linkage: { ...retry.linkage, surprise: true } }],
    ['foreign run', { ...retry, linkage: { ...retry.linkage, runId: 'foreign' } }],
    ['future revision', { ...retry, linkage: { ...retry.linkage, contractRevision: 2 } }],
  ]) {
    let refused = false;
    try { replayRuntimeReceipts(linkedChain([linkedObservation, changed])); } catch { refused = true; }
    check(`linked ${name} is rejected`, refused);
  }
  const linkagePath = join(runDir, 'LINKAGE.json');
  const observeLinked = ['observe', '--root', root, '--contract', contractPath, '--observability', 'observed', '--source', 'operator',
    '--unit', 'D-001', '--model', 'gpt-6-sol', '--input-tokens', '10', '--output-tokens', '4', '--linkage', 'run/LINKAGE.json'];
  writeFileSync(linkagePath, JSON.stringify(linkedObservation.linkage));
  writeFileSync(runtimePath, linkedChain([linkedObservation]));
  const smallLinkage = readFileSync(linkagePath);
  writeFileSync(linkagePath, Buffer.alloc(1024 * 1024 + 1, 32));
  r = run(RUNTIME, observeLinked, root);
  check('linkage metadata size is bounded before JSON parsing', r.status === 1 && /exceeds 1 MiB/.test(r.out), r.out);
  writeFileSync(linkagePath, smallLinkage);
  r = run(RUNTIME, observeLinked.map((item, index) => index === observeLinked.indexOf('--unit') + 1 ? 'D-999' : item), root);
  check('linked CLI rejects an unknown unit', r.status === 1 && /not in the current contract/.test(r.out), r.out);
  const repairAcceptance = join(runDir, 'FAILED_ACCEPTANCE.md');
  writeFileSync(repairAcceptance, ACCEPT_HEADER + '| Q-001 | 1 | FAIL | synthetic failure | tool | |\n');
  const repairLink = { ...retry.linkage, relation: 'repair', failedAcceptance: { path: 'run/FAILED_ACCEPTANCE.md',
    sha256: createHash('sha256').update(readFileSync(repairAcceptance)).digest('hex'), criterion: 'Q-001', attempt: 1 } };
  writeFileSync(linkagePath, JSON.stringify(repairLink));
  r = run(RUNTIME, observeLinked, root);
  check('repair CLI binds an actual failed criterion without a fabricated redispatch', r.status === 0, r.out);
  writeFileSync(runtimePath, linkedChain([linkedObservation]));
  writeFileSync(repairAcceptance, ACCEPT_HEADER + '| Q-001 | 1 | PASS | synthetic success | tool | |\n');
  repairLink.failedAcceptance.sha256 = createHash('sha256').update(readFileSync(repairAcceptance)).digest('hex');
  writeFileSync(linkagePath, JSON.stringify(repairLink));
  r = run(RUNTIME, observeLinked, root);
  check('repair CLI rejects a digest-matching successful acceptance attempt', r.status === 1 && /failed acceptance attempt/.test(r.out), r.out);
  writeFileSync(linkagePath, JSON.stringify({ ...retry.linkage, dispatchActivation: { path: 'run/FAILED_ACCEPTANCE.md',
    sha256: repairLink.failedAcceptance.sha256, sequence: 1 } }));
  r = run(RUNTIME, observeLinked, root);
  check('claimed dispatch activation must resolve to a valid bound activation', r.status === 1 && /dispatch activation is invalid/.test(r.out), r.out);
  writeFileSync(runtimePath, goodChain);
  const rejectsInvalidOidLength = [39, 41, 63, 65].every((length) => {
    const invalid = structuredClone(firstReceipt);
    invalid.binding.head = 'a'.repeat(length);
    invalid.receiptSha256 = receiptDigest(invalid);
    try { replayRuntimeReceipts(`${JSON.stringify(invalid)}\n`); return false; }
    catch { return true; }
  });
  check('receipt replay rejects non-exact Git object ID lengths', rejectsInvalidOidLength);
  const acceptsSupportedOidLength = [40, 64].every((length) => {
    const valid = structuredClone(firstReceipt);
    valid.binding.head = 'a'.repeat(length);
    valid.receiptSha256 = receiptDigest(valid);
    try { replayRuntimeReceipts(`${JSON.stringify(valid)}\n`); return true; }
    catch { return false; }
  });
  check('receipt replay accepts exact SHA-1 and SHA-256 object ID lengths', acceptsSupportedOidLength);
  writeFileSync(runtimePath, goodChain.trimEnd());
  r = run(RUNTIME, ['verify', '--root', root, '--contract', contractPath], root);
  check('torn receipt tail fails closed', r.status === 1 && /torn tail/.test(r.out), r.out);
  writeFileSync(runtimePath, goodChain);

  const tampered = goodChain.trimEnd().split('\n').map((line) => JSON.parse(line));
  tampered.at(-1).observation.inputTokens = 1601;
  writeFileSync(runtimePath, `${tampered.map((entry) => JSON.stringify(entry)).join('\n')}\n`);
  r = run(RUNTIME, ['verify', '--root', root, '--contract', contractPath], root);
  check('tampered receipt body fails closed', r.status === 1 && /receipt digest/.test(r.out), r.out);

  const sequenceGap = goodChain.trimEnd().split('\n').map((line) => JSON.parse(line));
  sequenceGap.at(-1).sequence += 1;
  sequenceGap.at(-1).receiptSha256 = receiptDigest(sequenceGap.at(-1));
  writeFileSync(runtimePath, `${sequenceGap.map((entry) => JSON.stringify(entry)).join('\n')}\n`);
  r = run(RUNTIME, ['verify', '--root', root, '--contract', contractPath], root);
  check('receipt sequence gap fails closed', r.status === 1 && /sequence/.test(r.out), r.out);
  writeFileSync(runtimePath, goodChain);

  const changedCapabilities = JSON.parse(capabilityBytes.toString('utf8'));
  changedCapabilities.capabilities.promptCaching = 'managed-observable';
  writeFileSync(capabilityPath, `${JSON.stringify(changedCapabilities, null, 2)}\n`);
  r = run(RUNTIME, ['verify', '--root', root, '--contract', contractPath], root);
  check('capability drift requires replan', r.status === 1 && /runtime binding drift/.test(r.out), r.out);
  writeFileSync(capabilityPath, capabilityBytes);

  writeFileSync(join(root, 'source.txt'), 'two\n');
  git(root, ['add', 'source.txt']);
  git(root, ['commit', '-qm', 'advance fixture']);
  r = run(SNAPSHOT, ['prepare', '--root', root, '--out', snapshotPath, '--cache', join(runDir, 'cache'), '--untracked', 'exclude'], root);
  check('replanned snapshot prepares', r.status === 0, r.out);
  const secondSnapshot = JSON.parse(readFileSync(snapshotPath, 'utf8'));
  writeContract(2, git(root, ['rev-parse', 'HEAD']), secondSnapshot.snapshotId);
  writeFileSync(acceptancePath, `${ACCEPT_HEADER}| Q-001 | 2 | UNKNOWN | pending | tool | |\n`);
  r = run(RUNTIME, ['replan', '--root', root, '--contract', contractPath, '--ledger', 'run/DISPATCH_LEDGER.md', '--acceptance', 'run/ACCEPTANCE_LEDGER.md'], root);
  check('replan rejects malformed partial acceptance without appending', r.status === 1 && /attempt sequence/.test(r.out)
    && readFileSync(runtimePath, 'utf8') === goodChain, r.out);
  writeFileSync(acceptancePath, partialAcceptance);
  r = run(RUNTIME, ['replan', '--root', root, '--contract', contractPath, '--ledger', 'run/DISPATCH_LEDGER.md', '--artifact', 'run/REPORT.md'], root);
  check('next contract revision appends a replan', r.status === 0 && /sequence 5/.test(r.out), r.out);
  r = run(RUNTIME, ['verify', '--root', root, '--contract', contractPath], root);
  check('replanned chain verifies', r.status === 0, r.out);

  const stableBytes = readFileSync(join(root, 'CLAUDE.md'));
  writeFileSync(join(root, 'CLAUDE.md'), `${stableBytes.toString('utf8')}drift\n`);
  r = run(RUNTIME, ['verify', '--root', root, '--contract', contractPath], root);
  check('stable-prefix or snapshot drift blocks resume', r.status === 1 && /drift/.test(r.out), r.out);
  writeFileSync(join(root, 'CLAUDE.md'), stableBytes);

  r = run(RUNTIME, ['checkpoint', '--root', root, '--contract', contractPath, '--ledger', 'run/DISPATCH_LEDGER.md', '--artifact', '../outside'], root);
  check('unsafe artifact path is rejected clearly', r.status === 1 && /repository-relative/.test(r.out), r.out);

  const outside = join(outer, 'outside');
  mkdirSync(outside);
  writeFileSync(join(outside, 'secret.txt'), 'outside\n');
  let linked = true;
  try { symlinkSync(outside, join(runDir, 'escape'), 'junction'); } catch { linked = false; }
  if (linked) {
    r = run(RUNTIME, ['checkpoint', '--root', root, '--contract', contractPath, '--ledger', 'run/DISPATCH_LEDGER.md', '--artifact', 'run/escape/secret.txt'], root);
    check('symlink escape artifact is rejected', r.status === 1 && /escapes root/.test(r.out), r.out);
  } else console.log('ok  symlink escape artifact is rejected (platform could not create fixture link)');

  // ---- L-055: a two-wave version 4 run must bind mid-run contract revisions -------------
  // Its own dispatch ledger, journal, and runtime receipts, so none of the prior single-wave
  // fixture state above interferes with the wave-2-still-open scenarios below.
  const l055Ledger = join(runDir, 'L055_DISPATCH_LEDGER.md');
  const l055Journal = `${l055Ledger}.journal.jsonl`;
  const l055Receipts = join(runDir, 'L055_RUNTIME_RECEIPTS.jsonl');
  const l055Result = join(runDir, 'L055_RESULT.json');
  const l055Base = writeContract(1, git(root, ['rev-parse', 'HEAD']), secondSnapshot.snapshotId, {
    runtime: { receipts: 'run/L055_RUNTIME_RECEIPTS.jsonl' },
  });
  const l055 = structuredClone(l055Base);
  l055.version = 4;
  l055.budget = { maxDispatches: 3, maxParallel: 2, maxRetriesPerUnit: 1 };
  l055.orchestration = { mode: 'lead-and-operatives', minOperatives: 2, minParallel: 2 };
  l055.units[0].validates = [];
  l055.units[0].independentOf = [];
  l055.units[0].artifact = 'run/L055_REPORT.md';
  l055.units.push({
    ...l055.units[0], id: 'D-002', lens: 'runtime-boundaries-l055', role: 'tracer',
    brief: 'trace runtime boundaries', scope: ['source.txt'], artifact: 'run/L055_TRACE.md',
  });
  l055.units.push({
    ...l055.units[0], id: 'D-003', phase: 'review', wave: 2, lens: 'independent-review-l055',
    role: 'reviewer', kind: 'review', effort: 'high', brief: 'review runtime evidence',
    artifact: 'run/L055_REVIEW.md', dependsOn: ['D-001', 'D-002'], validates: ['D-001', 'D-002'],
    independentOf: ['D-001', 'D-002'],
  });
  writeFileSync(contractPath, `${JSON.stringify(l055, null, 2)}\n`);
  r = run(CONTRACT, ['check', '--contract', contractPath, '--root', root], root);
  check('L-055 two-wave v4 contract validates', r.status === 0, r.out);

  r = run(RUNTIME, ['init', '--root', root, '--contract', contractPath], root);
  check('L-055 runtime chain initializes', r.status === 0 && /sequence 1/.test(r.out), r.out);

  const addL055 = (unitId, role, brief, artifact, actor) => run(LEDGER, ['add', '--ledger', l055Ledger, '--role', role, '--brief', brief, '--artifact', artifact, '--model', 'gpt-5.6-terra', '--actor-id', actor, '--contract', contractPath, '--unit', unitId], root);
  const reportL055 = (id) => run(LEDGER, ['update', '--ledger', l055Ledger, '--id', id, '--status', 'reported'], root);
  for (const unit of l055.units) writeFileSync(join(root, unit.artifact), '# Fixture evidence\n');
  addL055('D-001', 'gatherer', 'map runtime state', 'run/L055_REPORT.md', 'agent-l055-gatherer');
  addL055('D-002', 'tracer', 'trace runtime boundaries', 'run/L055_TRACE.md', 'agent-l055-tracer');
  // Active operatives retain the ledger's dispatched status until they report.

  r = run(CONTRACT, ['reconcile', '--contract', contractPath, '--ledger', l055Ledger, '--root', root, '--strict'], root);
  check('strict reconcile refuses wave 2 before it is dispatched', r.status === 1, r.out);
  r = run(CONTRACT, ['reconcile', '--contract', contractPath, '--ledger', l055Ledger, '--root', root, '--in-flight'], root);
  check('in-flight reconcile tolerates wave 2 still planned', r.status === 0, r.out);
  r = run(CONTRACT, ['reconcile', '--contract', contractPath, '--ledger', l055Ledger, '--root', root, '--in-flight', '--strict'], root);
  check('reconcile rejects --in-flight combined with --strict', r.status === 2, r.out);

  r = run(RUNTIME, ['checkpoint', '--root', root, '--contract', contractPath, '--ledger', 'run/L055_DISPATCH_LEDGER.md'], root);
  check('mid-run checkpoint appends with journaled active units and a planned unit', r.status === 0 && /sequence 2/.test(r.out), r.out);
  r = run(RUNTIME, ['resume', '--root', root, '--contract', contractPath], root);
  check('resume replays the in-flight checkpoint', r.status === 0 && /sequence 3/.test(r.out), r.out);
  r = run(RUNTIME, ['verify', '--root', root, '--contract', contractPath], root);
  check('verify accepts the in-flight chain', r.status === 0, r.out);

  const l055Rev2 = { ...l055, revision: 2 };
  writeFileSync(contractPath, `${JSON.stringify(l055Rev2, null, 2)}\n`);
  r = run(RUNTIME, ['replan', '--root', root, '--contract', contractPath, '--ledger', 'run/L055_DISPATCH_LEDGER.md'], root);
  check('mid-run replan binds the next revision despite unreported wave 2', r.status === 0 && /sequence 4/.test(r.out), r.out);

  r = run(CONTRACT, ['finalize', '--contract', contractPath, '--acceptance', join(runDir, 'L055_ACCEPTANCE_LEDGER.md'), '--dispatch-ledger', l055Ledger, '--result', l055Result, '--root', root], root);
  check('finalize still refuses the same partial dispatch state', r.status === 1 && !existsSync(l055Result), r.out);
  reportL055('D-001'); reportL055('D-002');

  // ---- a planned unit that will never run is declared, not given an invented actor id -------
  // D-003 is still planned with no row. Save the ledger and receipts bytes so the chain the
  // later cases assert against stays exactly as it was.
  const l055LedgerPlain = readFileSync(l055Ledger, 'utf8');
  const l055ChainPlain = readFileSync(l055Receipts, 'utf8');
  const l055Rel = 'run/L055_DISPATCH_LEDGER.md';
  const statusL055 = () => JSON.parse(run(RUNTIME, ['status', '--root', root, '--contract', contractPath, '--json'], root).stdout);
  const pendingIds = (status) => status.pendingDispatches.items.map((item) => item.unitId);
  const notDispatchedIds = (status) => (status.notDispatched?.items || []).map((item) => item.unitId);
  const restoreL055 = () => { writeFileSync(l055Ledger, l055LedgerPlain); writeFileSync(l055Receipts, l055ChainPlain); };
  const reconcileL055 = (flag) => run(CONTRACT, ['reconcile', '--contract', contractPath, '--ledger', l055Ledger, '--root', root, flag], root);
  const declareByHand = (id, reason) => writeFileSync(l055Ledger, `${l055LedgerPlain.trimEnd()}\n> not-dispatched: ${id} · ${reason}\n`);

  let status = statusL055();
  check('status lists an undeclared planned unit as pending', pendingIds(status).includes('D-003')
    && status.pendingDispatches.items.find((item) => item.unitId === 'D-003').status === 'planned' && notDispatchedIds(status).length === 0, JSON.stringify(status.pendingDispatches));

  declareByHand('D-003', 'review folded into the lead read');
  status = statusL055();
  check('status moves a declared unit from pending to notDispatched', !pendingIds(status).includes('D-003')
    && notDispatchedIds(status).join() === 'D-003' && status.notDispatched.items[0].reason === 'review folded into the lead read', JSON.stringify(status));
  r = run(RUNTIME, ['status', '--root', root, '--contract', contractPath], root);
  check('status text names the declared unit and its reason', /not dispatched D-003: review folded into the lead read/.test(r.out), r.out);
  r = reconcileL055('--in-flight');
  check('in-flight reconcile accepts a declared never-run unit', r.status === 0 && !/missing planned ledger row D-003/.test(r.out), r.out);
  r = reconcileL055('--strict');
  check('strict reconcile still refuses a declared unit still in the contract', r.status === 1 && /D-003 is declared not dispatched; drop it from the contract with a replan before finalizing/.test(r.out), r.out);
  r = run(CONTRACT, ['finalize', '--contract', contractPath, '--acceptance', join(runDir, 'L055_ACCEPTANCE_LEDGER.md'), '--dispatch-ledger', l055Ledger, '--result', l055Result, '--root', root], root);
  check('finalize refuses a declared unit and writes no result', r.status === 1 && !existsSync(l055Result), r.out);
  r = run(RUNTIME, ['checkpoint', '--root', root, '--contract', contractPath, '--ledger', l055Rel], root);
  check('checkpoint succeeds with a declared never-run unit', r.status === 0 && /sequence 5/.test(r.out), r.out);
  restoreL055();

  // The command path writes the same marker the hand-written cases above use.
  r = run(LEDGER, ['skip', '--ledger', l055Ledger, '--id', 'D-003', '--reason', 'review folded into the lead read', '--contract', contractPath], root);
  check('dispatch-ledger skip declares the unit', r.status === 0 && notDispatchedIds(statusL055()).join() === 'D-003', r.out);
  r = reconcileL055('--in-flight');
  check('in-flight reconcile accepts a unit declared through skip', r.status === 0 && !/missing planned ledger row D-003/.test(r.out), r.out);
  restoreL055();

  declareByHand('D-009', 'not in the contract');
  r = reconcileL055('--in-flight');
  check('reconcile refuses a declaration for an unplanned unit', r.status === 1 && /D-009 is declared not dispatched but the contract does not plan it/.test(r.out), r.out);
  status = statusL055();
  check('status keeps an undeclared planned unit pending beside a stray declaration', pendingIds(status).includes('D-003'), JSON.stringify(status.pendingDispatches));
  r = run(RUNTIME, ['checkpoint', '--root', root, '--contract', contractPath, '--ledger', l055Rel], root);
  check('checkpoint refuses a stray declaration and appends nothing', r.status === 1 && readFileSync(l055Receipts, 'utf8') === l055ChainPlain, r.out);
  restoreL055();

  declareByHand('D-001', 'also has a row');
  r = reconcileL055('--in-flight');
  check('reconcile refuses a declaration for a unit that has a row', r.status === 1 && /D-001 is declared not dispatched and has a ledger row/.test(r.out), r.out);
  restoreL055();

  writeFileSync(l055Ledger, `${l055LedgerPlain.trimEnd()}\n> not-dispatched: D-003\n`);
  r = reconcileL055('--in-flight');
  check('reconcile refuses a malformed declaration', r.status === 1 && /malformed not-dispatched marker/.test(r.out), r.out);
  restoreL055();

  const l055GoodChain = readFileSync(l055Receipts, 'utf8');
  const readJournal = () => readFileSync(l055Journal, 'utf8').trim().split('\n').map((line) => JSON.parse(line));
  const writeJournal = (events) => writeFileSync(l055Journal, `${events.map((event) => JSON.stringify(event)).join('\n')}\n`);
  const checkpointL055 = () => run(RUNTIME, ['checkpoint', '--root', root, '--contract', contractPath, '--ledger', 'run/L055_DISPATCH_LEDGER.md'], root);

  const l055SavedJournal = readJournal();
  writeJournal(l055SavedJournal.map((event) => {
    if (event.id !== 'D-001') return event;
    // Use a structurally valid legacy journal to reach reconciliation's actor check.
    const { actorId: _actor, reportPath: _path, reportRootSha256: _root, reportSections: _sections, report: _report, ...legacy } = event;
    return legacy;
  }));
  r = checkpointL055();
  check('in-flight rejects an activation lacking actorId without appending', r.status === 1 && /lacks actorId/.test(r.out)
    && readFileSync(l055Receipts, 'utf8') === l055GoodChain, r.out);
  writeJournal(l055SavedJournal);

  const d001ActorId = l055SavedJournal.find((event) => event.op === 'add' && event.id === 'D-001').actorId;
  writeJournal(l055SavedJournal.map((event) => {
    if (event.id !== 'D-002') return event;
    if (!event.report) return { ...event, actorId: d001ActorId };
    return { ...event, actorId: d001ActorId, report: { ...event.report, actorId: d001ActorId } };
  }));
  r = checkpointL055();
  check('in-flight rejects an actor reused across units without appending', r.status === 1 && /reused across/.test(r.out)
    && readFileSync(l055Receipts, 'utf8') === l055GoodChain, r.out);
  writeJournal(l055SavedJournal);

  addL055('D-003', 'reviewer', 'review runtime evidence', 'run/L055_REVIEW.md', 'agent-l055-reviewer');
  reportL055('D-003');
  const withD003Journal = readJournal();
  const reviewerAddL055 = withD003Journal.find((event) => event.op === 'add' && event.id === 'D-003');
  writeJournal([reviewerAddL055, ...withD003Journal.filter((event) => event !== reviewerAddL055)]);
  r = checkpointL055();
  check('in-flight rejects a dispatch before its dependency reports without appending', r.status === 1
    && /activates D-003 before dependency D-001 is reported/.test(r.out) && readFileSync(l055Receipts, 'utf8') === l055GoodChain, r.out);
  writeJournal(withD003Journal);

  const skipRevision = { ...l055Rev2, revision: 4 };
  writeFileSync(contractPath, `${JSON.stringify(skipRevision, null, 2)}\n`);
  r = run(RUNTIME, ['replan', '--root', root, '--contract', contractPath, '--ledger', 'run/L055_DISPATCH_LEDGER.md'], root);
  check('replan refuses a skipped revision and names the bound and required revisions', r.status === 1
    && /bound to revision 2/.test(r.out) && /presented revision 4/.test(r.out) && /renumber the current contract to revision 3/.test(r.out)
    && readFileSync(l055Receipts, 'utf8') === l055GoodChain, r.out);

  // ---- L-053: reconcile must require the ledger's own contract binding, not just an actor --
  // The skip-revision case above left contractPath at a revision the runtime chain never bound;
  // restore it to the revision the chain is actually bound to before checkpointing again.
  writeFileSync(contractPath, `${JSON.stringify(l055Rev2, null, 2)}\n`);
  const l055UnboundLedger = join(runDir, 'L055_UNBOUND_LEDGER.md');
  const addUnboundL055 = (role, brief, artifact, actor) => run(LEDGER, ['add', '--ledger', l055UnboundLedger, '--role', role, '--brief', brief, '--artifact', artifact, '--model', 'gpt-5.6-terra', '--actor-id', actor], root);
  addUnboundL055('gatherer', 'map runtime state', 'run/L055_REPORT.md', 'agent-l055-unbound-gatherer');
  addUnboundL055('tracer', 'trace runtime boundaries', 'run/L055_TRACE.md', 'agent-l055-unbound-tracer');
  run(LEDGER, ['update', '--ledger', l055UnboundLedger, '--id', 'D-001', '--status', 'reported'], root);
  run(LEDGER, ['update', '--ledger', l055UnboundLedger, '--id', 'D-002', '--status', 'reported'], root);

  r = run(CONTRACT, ['reconcile', '--contract', contractPath, '--ledger', l055UnboundLedger, '--root', root, '--in-flight'], root);
  check('in-flight refuses a real actor id dispatched without --contract binding', r.status === 1
    && /dispatch journal add for D-001 is not bound to contract run runtime-eval; dispatch with dispatch-ledger\.mjs add --contract --unit/.test(r.out), r.out);

  const l055UnboundResult = join(runDir, 'L055_UNBOUND_RESULT.json');
  r = run(CONTRACT, ['finalize', '--contract', contractPath, '--acceptance', join(runDir, 'L055_UNBOUND_ACCEPTANCE.md'), '--dispatch-ledger', l055UnboundLedger, '--result', l055UnboundResult, '--root', root], root);
  check('finalize refuses the same unbound ledger with the binding message', r.status === 1
    && /is not bound to contract run runtime-eval/.test(r.out) && !existsSync(l055UnboundResult), r.out);

  const beforeUnboundCheckpoint = readFileSync(l055Receipts, 'utf8');
  r = run(RUNTIME, ['checkpoint', '--root', root, '--contract', contractPath, '--ledger', 'run/L055_UNBOUND_LEDGER.md'], root);
  check('checkpoint refuses an unbound ledger and appends nothing', r.status === 1
    && /is not bound to contract run runtime-eval/.test(r.out) && readFileSync(l055Receipts, 'utf8') === beforeUnboundCheckpoint, r.out);

  const foreignRunJournal = withD003Journal.map((event) => (event.op === 'add' && event.id === 'D-002') ? { ...event, runId: 'some-other-run' } : event);
  writeJournal(foreignRunJournal);
  r = run(CONTRACT, ['reconcile', '--contract', contractPath, '--ledger', l055Ledger, '--root', root, '--in-flight'], root);
  check('in-flight rejects a journal add naming a foreign contract run', r.status === 1
    && /dispatch journal add for D-002 names run some-other-run, not contract run runtime-eval/.test(r.out), r.out);
  writeJournal(withD003Journal);
} finally {
  rmSync(outer, { recursive: true, force: true });
}

if (failures.length) {
  console.error(`\n${failures.length} failure(s):\n${failures.join('\n')}`);
  process.exit(1);
}
console.log('\nrun-runtime eval passed');
