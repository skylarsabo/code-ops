#!/usr/bin/env node
// Rotate four workflows across identical two-wave tasks. Each caller can batch
// all its commands. Time only recording, grading and verification. No CI threshold.
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const script = name => resolve(import.meta.dirname, '../../scripts', name + '.mjs');
const contract = 'run/RUN_CONTRACT.json';
const ledger = 'run/DISPATCH_LEDGER.md';
const common = root => ['--root', root, '--contract', contract];
const model = 'gpt-6.3-astra';

function command(root, name, args) {
  return execFileSync(process.execPath, [script(name), ...args], { cwd: root, timeout: 30000, encoding: 'utf8' });
}

export function dispatch(root, wave) {
  const { units } = JSON.parse(readFileSync(join(root, contract)));
  for (const unit of units.filter(u => u.wave === wave)) {
    command(root, 'dispatch-ledger', ['add', ...common(root), '--ledger', ledger, '--unit', unit.id,
      '--role', unit.role, '--brief', unit.brief, '--artifact', unit.artifact,
      '--model', unit.model, '--actor-id', 'fixture-' + unit.id]);
    writeFileSync(join(root, unit.artifact), '# Fixture ' + unit.id + '\n\n## Evidence\n\n' + unit.brief + ' in the disposable fixture.\n\n## Limits\n\nSynthetic evidence only.\n', { flag: 'wx' });
  }
}

export function seed(root) {
  if (Object.keys(process.env).some(k => /^GIT_(DIR|WORK_TREE|INDEX_FILE|COMMON_DIR|OBJECT_DIRECTORY)$/i.test(k))) throw Error('Unset Git directory overrides first');
  const git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8', timeout: 10000 }).trim();
  const write = (path, data) => writeFileSync(join(root, path), data, { flag: 'wx' });
  mkdirSync(root);
  mkdirSync(join(root, 'run'));
  git('init', '-q');
  git('config', 'core.autocrlf', 'false');
  write('.gitignore', 'run/\n');
  write('CLAUDE.md', '# Stable instructions\n\nKeep durable state on disk.\n');
  write('source.txt', 'one\n');
  write('run/grade.cjs', [
    "const { readFileSync } = require('node:fs');",
    "const assert = require('node:assert/strict');",
    "const { createHash } = require('node:crypto');",
    "const events = readFileSync('run/DISPATCH_LEDGER.md.journal.jsonl', 'utf8').trim().split('\\n').map(JSON.parse);",
    "const reports = events.filter(e => e.to === 'reported');",
    "assert.equal(reports.length, Number(process.argv[2]) * 2);",
    "for (const entry of reports) {",
    "  const bytes = readFileSync(entry.report.path);",
    "  assert.equal(createHash('sha256').update(bytes).digest('hex'), entry.report.sha256);",
    "  assert.ok(bytes.includes('Fixture ' + entry.id));",
    "  console.log(entry.id, 'report and digest agree');",
    "}",
  ].join('\n'));
  git('add', '.gitignore', 'CLAUDE.md', 'source.txt');
  git('-c', 'user.name=Runtime Eval', '-c', 'user.email=runtime-eval@example.invalid', 'commit', '-qm', 'fixture');

  const capabilities = 'run/HOST_CAPABILITIES.json';
  command(root, 'host-capabilities', ['init', '--root', root, '--out', capabilities, '--host', 'codex-desktop',
    '--provider', 'openai', '--model', model, '--source', 'operator',
    '--prompt-caching', 'managed-unobservable', '--compaction', 'managed-unobservable',
    '--context-editing', 'unsupported', '--host-memory', 'managed-unobservable', '--task-budget', 'unsupported']);
  const snapshot = 'CONTEXT_SNAPSHOT.json';
  const snapshotPath = join(root, 'run', snapshot);
  command(root, 'context-snapshot', ['prepare', '--root', root, '--out', snapshotPath,
    '--cache', join(root, 'run/cache'), '--untracked', 'exclude']);
  const { snapshotId } = JSON.parse(readFileSync(snapshotPath));
  const units = ['gatherer', 'tracer', 'reviewer', 'reviewer'].map((role, i) => {
    const review = i > 1;
    const id = 'D-00' + (i + 1);
    const lens = ['runtime', 'boundaries', 'correctness', 'coverage'][i];
    const previous = review ? ['D-001', 'D-002'] : [];
    return {
      id, phase: review ? 'review' : 'map', wave: review ? 2 : 1, lens, role, mode: 'read',
      model, tier: 'strong', kind: review ? 'review' : 'judgment', effort: review ? 'high' : 'medium',
      brief: 'examine runtime ' + lens + ' evidence', scope: [i % 2 ? 'source.txt' : 'CLAUDE.md'],
      artifact: 'run/' + id + '.md', reportSections: ['Evidence', 'Limits'],
      dependsOn: previous, validates: previous, independentOf: previous, qualityCriteria: ['Q-001'],
      tokenBudget: { input: 1000, output: 90, reasoning: 30 },
    };
  });
  write(contract, JSON.stringify({
    version: 4, revision: 1, runId: 'wave-fixture', head: git('rev-parse', 'HEAD'),
    objective: 'Measure completion of two parallel waves.', nonGoals: ['No provider API calls.'],
    lead: { model: model, tier: 'frontier', effort: 'high' },
    quality: { dimensions: ['correctness'], criteria: [{ id: 'Q-001', dimension: 'correctness', description: 'Runtime checks pass.', oracle: 'command', proof: 'node eval', blocking: true, owner: 'tool' }] },
    budget: { maxDispatches: 4, maxParallel: 2, maxRetriesPerUnit: 1 },
    orchestration: { mode: 'lead-and-operatives', minOperatives: 2, minParallel: 2 },
    sharedContext: ['CLAUDE.md'],
    replanOn: ['scope-change', 'new-dependency', 'failed-dispatch', 'quality-gate-failure', 'context-drift', 'runtime-drift'],
    units, context: { snapshot, snapshotId, bundleDir: 'run/bundles', untrackedPolicy: 'exclude', maxBundleBytes: 65536, maxAtlasExcerptBytes: 8192 },
    runtime: { capabilities, receipts: 'run/RUN_RUNTIME_RECEIPTS.jsonl', stablePrefix: ['CLAUDE.md'], maxStablePrefixBytes: 8192,
      policy: { promptCaching: 'prefer', compaction: 'prefer', contextEditing: 'prefer', hostMemory: 'prefer', taskBudget: 'prefer' } },
  }, null, 2) + '\n');
  command(root, 'run-contract', ['check', ...common(root)]);
  command(root, 'run-runtime', ['init', ...common(root)]);
  dispatch(root, 1);
  return root;
}

const arms = ['separate', 'verbose', 'compact', 'reuse'];
const hash = path => createHash('sha256').update(readFileSync(path)).digest('hex');

function measure(root, arm, wave) {
  if (wave === 2) dispatch(root, wave);
  const ids = wave === 1 ? 'D-001,D-002' : 'D-003,D-004';
  const grade = ['--receipts', 'run/grade-' + wave + '.md', '--', 'node', 'run/grade.cjs', String(wave)];
  const reports = Array.from({ length: wave * 2 }, (_, i) => 'run/D-00' + (i + 1) + '.md');
  const grades = Array.from({ length: wave }, (_, i) => 'run/grade-' + (i + 1) + '.md');
  const files = ['source.txt', ...reports, ...grades];
  const base = [...common('.'), '--ledger', ledger];
  const reuse = arm === 'reuse' && wave === 2;
  const extra = reuse ? ['--since', '2'] : ['--artifact', 'source.txt', ...grades.slice(0, -1).flatMap(p => ['--artifact', p])];
  const commands = arm === 'separate' ? [
    ['dispatch-ledger', 'collect', ...base, '--ids', ids],
    ['run-proof', 'record', ...grade],
    ['run-runtime', 'checkpoint', ...base, ...files.flatMap(p => ['--artifact', p])],
    ['run-runtime', 'verify', ...common('.')],
    ['run-runtime', 'status', ...common('.')],
  ] : [
    ['run-runtime', 'wave', ...base, '--ids', ids, ...extra, ...(arm === 'verbose' ? ['--verbose'] : []), ...grade],
  ];
  const start = performance.now();
  const output = commands.map(([name, ...args]) => {
    const result = spawnSync(process.execPath, [script(name), ...args], { cwd: root, timeout: 60000, encoding: 'utf8' });
    assert.equal(result.status, 0, result.error?.message || result.stderr + result.stdout);
    return result.stdout + result.stderr;
  }).join('');
  const ms = performance.now() - start;
  assert.ok(output.includes('checkpoint ' + (wave + 1)) && output.includes('verified'));
  assert.match(output, /unresolved acceptance:? 1\/1/);
  assert.equal(output.includes('read: source.txt'), !reuse);
  const chain = readFileSync(join(root, 'run/RUN_RUNTIME_RECEIPTS.jsonl'), 'utf8').trim().split('\n').map(JSON.parse);
  const refs = chain.at(-1).references;
  assert.equal(chain.length, wave + 1);
  assert.equal(refs.acceptance, null);
  assert.deepEqual(refs.artifacts.map(item => item.path).sort(), files.sort());
  for (const ref of refs.artifacts) assert.equal(ref.sha256, hash(join(root, ref.path)));
  assert.match(readFileSync(join(root, grades.at(-1)), 'utf8'), /\| RCPT-001 .* \| 0 \|/);
  const status = JSON.parse(command(root, 'run-runtime', ['status', ...common('.'), '--json']));
  assert.ok(status.checkpoint.verified && status.drift.total === 0 && status.acceptance.unresolved.total === 1);
  assert.equal(status.pendingDispatches.total, wave === 1 ? 2 : 0);
  assert.equal(output.includes('read: ' + reports.at(-1)), true);
  command(root, 'run-runtime', ['verify', ...common('.')]);
  return { arm, wave, commands: commands.length, bytes: Buffer.byteLength(output), ms };
}

function compare(parent) {
  const scratch = join(resolve(parent), 'waves-' + randomUUID().slice(0, 8));
  mkdirSync(scratch);
  const runtime = hash(script('run-runtime'));
  const samples = [];
  for (let round = 0; round < arms.length; round++) {
    for (const arm of [...arms.slice(round), ...arms.slice(0, round)]) {
      const root = seed(join(scratch, arm + '-' + round));
      for (const wave of [1, 2]) samples.push({ round, ...measure(root, arm, wave) });
    }
  }
  assert.equal(hash(script('run-runtime')), runtime);
  const results = { runtime, node: process.version, samples };
  writeFileSync(join(scratch, 'results.json'), JSON.stringify(results, null, 2) + '\n');
  console.log(join(basename(scratch), 'results.json'));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  if (process.argv.length !== 3) throw new Error('usage: node evals/run-runtime/benchmark.mjs <existing-scratch-dir>');
  compare(process.argv[2]);
}
