#!/usr/bin/env node
// Compare the two writers from one caller. Time only the recording commands.
// Keep the samples under the caller's scratch directory. Timing never gates CI.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';
import { sha256 } from '../../scripts/context-index-lib.mjs';

if (process.argv.length !== 3) throw new Error('usage: node evals/dispatch-ledger/benchmark.mjs <existing-scratch-dir>');
const work = mkdtempSync(join(resolve(process.argv[2]), 'collection-'));
const script = resolve(import.meta.dirname, '../../scripts/dispatch-ledger.mjs');
const revision = sha256(readFileSync(script));
const invoke = args => execFileSync(process.execPath, [script, ...args], { windowsHide: true, timeout: 10000 });
const repeat = 8;

function median(samples) {
  const sorted = samples.toSorted((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

function stats(samples) {
  const center = median(samples);
  return { min: Math.min(...samples), max: Math.max(...samples), median: center,
    mad: median(samples.map(v => Math.abs(v - center))) };
}

function benchmark(n) {
  const root = join(work, String(n));
  mkdirSync(join(root, 'reports'), { recursive: true });
  const ledger = join(root, 'DISPATCH_LEDGER.md');
  const journal = ledger + '.journal.jsonl';
  const contract = join(root, 'RUN_CONTRACT.json');
  const common = ['--root', root, '--ledger', ledger];
  const ids = Array.from({ length: n }, (_, i) => 'D-' + String(i + 1).padStart(3, '0'));
  const units = ids.map(id => ({
    id, role: 'rigor:verifier', model: 'gpt-6.3-astra', artifact: 'reports/' + id + '.md',
    brief: 'Verify synthetic sample ' + id, reportSections: ['Evidence', 'Recommendations', 'Limits'],
  }));
  // Only the fields consumed by dispatch-ledger. This is not a full run contract.
  writeFileSync(contract, JSON.stringify({ version: 4, runId: 'synthetic-wave-' + n, units }));
  for (const unit of units) {
    invoke(['add', ...common, '--contract', contract, '--unit', unit.id, '--actor-id', 'actor-' + unit.id,
      '--model', unit.model, '--role', unit.role, '--brief', unit.brief, '--artifact', unit.artifact]);
    writeFileSync(join(root, unit.artifact), [
      '## Evidence', 'Synthetic sample ' + unit.id + ' passed the shape check.',
      '## Recommendations', 'Retain the current report sections.',
      '## Limits', 'This fixture covers one synthetic report only.', '',
    ].join('\n'));
  }
  const commands = {
    update: ids.map(id => ['update', ...common, '--id', id, '--status', 'reported']),
    collect: [['collect', ...common, '--ids', ids.join(','), '--contract', contract]],
  };
  const state = () => [readFileSync(ledger), readFileSync(journal)];
  const start = state();
  const rows = [];
  let expected;
  for (let i = 0; i < repeat; i++) {
    const order = Object.keys(commands);
    if (i % 2) order.reverse();
    for (const kind of order) {
      writeFileSync(ledger, start[0]);
      writeFileSync(journal, start[1]);
      assert.deepEqual(state(), start);
      const before = performance.now();
      const outputs = commands[kind].map(invoke);
      const ms = performance.now() - before;
      const after = state();
      if (!expected) {
        const updates = after[1].toString().trim().split('\n').map(JSON.parse).slice(n);
        assert.deepEqual(updates.map(event => event.id), ids);
        for (const [index, event] of updates.entries()) {
          assert.equal(event.to, 'reported');
          assert.equal(event.report.actorId, 'actor-' + event.id);
          assert.equal(event.report.sha256, sha256(readFileSync(join(root, units[index].artifact))));
        }
        expected = after;
      }
      assert.deepEqual(after, expected);
      invoke(['check', '--ledger', ledger, '--strict']);
      rows.push({ i, kind, ms, stdoutBytes: Buffer.concat(outputs).length });
    }
  }
  const summary = {};
  for (const kind of Object.keys(commands)) {
    const samples = rows.filter(row => row.kind === kind);
    summary[kind] = { commands: commands[kind].length, stdoutBytes: [...new Set(samples.map(s => s.stdoutBytes))],
      ms: stats(samples.map(s => s.ms)) };
  }
  return { n, summary, rows };
}

const groups = [2, 4, 8].map(benchmark);
assert.equal(sha256(readFileSync(script)), revision, 'script changed during benchmark');
const output = join(basename(work), 'results.json');
writeFileSync(join(work, 'results.json'), JSON.stringify({ revision, node: process.version, repeat, groups }, null, 2) + '\n');
console.log(JSON.stringify({ output, groups: groups.map(({ n, summary }) => ({ n, summary })) }, null, 2));
