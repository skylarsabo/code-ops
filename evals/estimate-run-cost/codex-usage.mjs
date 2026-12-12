// Synthetic Codex rollouts only. Keep the test isolated from the host sessions directory.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { collectCodexLeadUsage, collectCodexUsage } from '../../scripts/codex-usage.mjs';

const scratch = resolve(import.meta.dirname, '../../.codex-work/.tmp');
mkdirSync(scratch, { recursive: true });
const sessionsDir = mkdtempSync(join(scratch, 'codex-usage-'));
const root = join(sessionsDir, 'project');
const parent = '00000000-0000-7000-8000-000000000001';
const child = '00000000-0000-7000-8000-000000000002';
const other = '00000000-0000-7000-8000-000000000003';
const actor = '/root/worker';
const from = '2026-01-01T00:00:00.000Z';
const to = '2026-01-01T01:00:00.000Z';
const options = { sessionsDir, root, parentThreadId: parent, actors: [actor], from, to };
const read = (overrides) => collectCodexUsage({ ...options, ...overrides }).get(actor);
const dir = join(sessionsDir, '2025', '12', '31');
const row = (type, payload) => ({ type, payload });
const source = (agent_path = actor, parent_thread_id = parent) => ({
  subagent: { thread_spawn: { parent_thread_id, agent_path } },
});
const header = (fields) => row('session_meta', {
  id: child, cwd: root, timestamp: from, source: source(), agent_path: actor, ...fields,
});
const turn = { turn_id: 'test-turn', model: 'test-model' };
const context = row('turn_context', { ...turn, effort: 'high' });
const usage = {
  input_tokens: 100, cached_input_tokens: 40, cache_write_input_tokens: 10,
  output_tokens: 30, reasoning_output_tokens: 20, total_tokens: 130,
};
const record = (fields) => row('token_usage_record', {
  ...turn, thread_id: child, response_id: 'test-response', usage, ...fields,
});
const snapshot = (total_token_usage) => row('event_msg', { type: 'token_count', info: { total_token_usage } });
const complete = row('event_msg', { type: 'task_complete', turn_id: turn.turn_id });
const itemComplete = row('event_msg', { type: 'item_completed', turn_id: turn.turn_id });
const rows = [context, record(), complete];
function write(events, name = 'worker', tail = '\n', directory = dir) {
  writeFileSync(join(directory, `rollout-${name}.jsonl`), events.map(e => JSON.stringify(e)).join('\n') + tail);
}

try {
  mkdirSync(dir, { recursive: true });
  for (const [index, fields] of [
    { source: source(actor, other) }, { source: source(actor, parent.slice(0, 8)) },
    { cwd: join(root, 'nested') }, { timestamp: '2025-12-31T23:59:59Z' },
    { timestamp: '2026-01-01T01:00:01Z' }, { source: undefined, parent_thread_id: parent },
  ].entries()) write([header(fields)], `unrelated-${index}`, '\n{');
  assert.deepEqual(read(), { status: 'missing' });
  const doubled = Object.fromEntries(Object.entries(usage).map(([k, v]) => [k, 2 * v]));
  write([header(), context, record(), { ...complete, timestamp: to }]);
  assert.equal(read().elapsedMs, 3_600_000);
  write([header(), context, record(), { ...complete, timestamp: '2026-01-01T01:00:01Z' }]);
  assert.equal(read().status, 'invalid');
  write([header(), context, { ...record(), timestamp: '2025-12-31T23:59:59Z' }, { ...complete, timestamp: to }]);
  assert.equal(read().status, 'invalid');
  write([header(), context, record(), { ...complete, timestamp: from }]);
  assert.equal(read().elapsedMs, undefined);
  write([header(), context, { ...record(), timestamp: to }, { ...complete, timestamp: '2026-01-01T00:30:00Z' }]);
  assert.equal(read().status, 'invalid', 'a response cannot follow completion');
  write([header(), row('turn_context', { ...turn, cwd: join(root, 'different') }), record(), complete]);
  assert.equal(read().status, 'invalid', 'a worker cannot silently change checkout');
  write([header(), context, row('response_item', { text: 'private text' }), record(), snapshot(usage),
    record(), record({ response_id: 'second' }), snapshot(doubled), complete, itemComplete]);
  assert.deepEqual(read(), {
    status: 'observed', threadHash: createHash('sha256').update(child).digest('hex'),
    responseHashes: ['test-response', 'second'].map(id => createHash('sha256').update(id).digest('hex')),
    model: turn.model, effort: 'high', responses: 2, duplicates: 1,
    usage: { input: 100, cacheRead: 80, cacheWrite: 20, output: 60, reasoning: 40 },
  });
  for (const field of ['turn_token_usage', 'thread_token_usage']) {
    write([header(), context, record({ [field]: doubled }), complete]);
    assert.equal(read().status, 'invalid', `a single response cannot explain a larger ${field}`);
    const first = record({ [field]: usage });
    write([header(), context, first, first, record({ response_id: 'second', [field]: doubled }), complete]);
    assert.equal(read().responses, 2, 'an identical replay does not advance the cumulative count');
    write([header(), context, first, record({ [field]: doubled }), complete]);
    assert.equal(read().status, 'invalid', 'a duplicate cannot change its cumulative totals');
  }
  for (const overrides of [
    { parentThreadId: parent.slice(0, 8) }, { from: to, to: from }, { from: 'bad' },
    { to: '2026-04-01T00:00:00Z' }, { sessionsDir: '.' },
  ]) assert.deepEqual(read(overrides), { status: 'invalid' });

  write([header({ source: undefined, thread_source: source(), timestamp: to }), context,
    snapshot(usage), snapshot(doubled), complete]);
  assert.equal(read().responses, null);
  assert.equal(read().usage.output, 60);
  write([header(), context, snapshot(usage), snapshot({ output_tokens: 40 }), complete]);
  assert.deepEqual(read().usage, { input: null, cacheRead: null, cacheWrite: null, output: 40, reasoning: null });
  const mismatched = [
    [context, row('event_msg', { ...snapshot(usage).payload, turn_id: 'wrong' })],
    [row('event_msg', { type: 'task_started', turn_id: 'wrong' }), context, record()],
    [context, snapshot(doubled), snapshot({ output_tokens: 60 }), snapshot({ input_tokens: 10, output_tokens: 60 })],
  ];
  assert.deepEqual(mismatched.map(events => {
    write([header(), ...events, complete]);
    return read().status;
  }), ['invalid', 'invalid', 'invalid']);
  write([header(), context, record({ usage: { input_tokens: 10, output_tokens: 0 } }), complete]);
  assert.deepEqual(read().usage, { input: null, cacheRead: null, cacheWrite: null, output: 0, reasoning: null });
  write([header(), context, record(), record({ response_id: 'partial', usage: { output_tokens: 1 } }), complete]);
  assert.deepEqual(read().usage, { input: null, cacheRead: null, cacheWrite: null, output: 31, reasoning: null });

  for (const invalid of [
    [header({ id: child.slice(0, 8) }), ...rows],
    [header({ agent_path: '/root/different' }), ...rows],
    [header({ thread_source: source(actor, other) }), ...rows],
    [header(), context, record()], [header(), ...rows, record()],
    [header(), ...rows, itemComplete, row('event_msg', { type: 'task_started' })],
    [header(), ...rows, row('event_msg', { type: 'item_completed', turn_id: 'wrong' })],
    [header(), context, record(), snapshot(doubled), complete],
    [header(), context, snapshot(doubled), snapshot(usage), complete],
    [header(), context, record(), row('event_msg', { ...complete.payload, thread_id: other })],
    [header(), context, record(), row('event_msg', { type: 'task_complete', turn_id: 'wrong' })],
    [header(), context, record(), record({ usage: doubled }), complete],
    [header(), context, record({ thread_id: other }), complete],
    [header(), context, record({ turn_id: 'wrong' }), complete],
    [header(), context, record({ response_id: '' }), snapshot(usage), complete],
    [header(), context, record({ model: 'another-model' }), complete],
    [header(), context, record({ usage: { output_tokens: -1 } }), complete],
    [header(), context, record({ usage: { ...usage, cached_input_tokens: 99 } }), complete],
    [header(), context, record({ usage: { ...usage, reasoning_output_tokens: 31 } }), complete],
    [header(), context, record({ usage: { ...usage, total_tokens: 131 } }), complete],
  ]) {
    write(invalid);
    assert.deepEqual(read(), { status: 'invalid' });
  }
  for (const tail of ['\n{', '']) {
    write([header(), ...rows], 'worker', tail);
    assert.deepEqual(read(), { status: 'invalid' });
  }
  write([header(), ...rows]);
  const external = join(sessionsDir, 'elsewhere');
  const linkedDate = join(external, '01', '01');
  mkdirSync(linkedDate, { recursive: true });
  write([header(), ...rows], 'linked', '\n', linkedDate);
  symlinkSync(external, join(sessionsDir, '2026'), 'junction');
  assert.equal(read().status, 'observed');
  write([header({ id: other }), context, record({ thread_id: other, response_id: 'another' }), complete], 'second');
  assert.deepEqual(read(), { status: 'ambiguous' });
  const second = '/root/second';
  write([header({ id: other, source: source(second), agent_path: second }),
    context, record({ thread_id: other }), complete], 'second');
  const overlap = collectCodexUsage({ ...options, actors: [actor, second] });
  assert.deepEqual([...overlap.values()], [{ status: 'invalid' }, { status: 'invalid' }]);

  // An active parent can span several runs. The first occurrence owns a response.
  const old = join(sessionsDir, '2025', '10', '01');
  mkdirSync(old, { recursive: true });
  const name = '2025-10-01T06-00-00-' + parent;
  const meta = row('session_meta', { id: parent, cwd: root, timestamp: '2025-10-01T06:00:00Z' });
  const middle = '2026-01-01T00:30:00.000Z';
  const token = (timestamp, fields) => ({ timestamp, ...record({ thread_id: parent, ...fields }) });
  const prior = token(from, { response_id: 'prior', turn_id: 'old', model: 'old-model', thread_token_usage: usage });
  const current = token(middle, { thread_token_usage: doubled, turn_token_usage: usage });
  const triple = Object.fromEntries(Object.entries(usage).map(([k, v]) => [k, 3 * v]));
  const last = token(to, { response_id: 'last', turn_id: 'second', thread_token_usage: triple, turn_token_usage: usage });
  const lead = (overrides) => collectCodexLeadUsage({ ...options, ...overrides });
  const save = (events, tail) => write([meta, ...events], name, tail, old);
  write([meta, current], name, '\n', linkedDate);
  write([meta, current], name + '-extra', '\n', old);
  assert.deepEqual(lead(), { status: 'missing' });
  const different = row('turn_context', { ...context.payload, cwd: join(root, 'different') });
  save([different, token(middle)]);
  assert.deepEqual(lead(), { status: 'invalid' }, 'a selected turn names another checkout');
  save([row('turn_context', { ...different.payload, turn_id: 'old', model: 'old-model' }), prior, context, current]);
  assert.equal(lead().responses, 1, 'a different earlier checkout is not part of this run');
  const fresh = row('session_meta', { ...meta.payload, timestamp: from });
  for (const events of [
    [token(middle, { thread_token_usage: doubled })],
    [token(middle, { turn_token_usage: doubled })],
    [token(middle), { ...snapshot(doubled), timestamp: to }],
  ]) {
    write([fresh, context, ...events], name, '\n', old);
    assert.deepEqual(lead(), { status: 'invalid' }, 'a fresh thread cannot start with missing responses');
  }
  save([prior, context, current, { ...snapshot(triple), timestamp: to }]);
  assert.deepEqual(lead(), { status: 'invalid' }, 'a newer snapshot reveals a missing response');
  const started = { ...row('event_msg', { type: 'task_started', turn_id: turn.turn_id }), timestamp: middle };
  save([prior, started, context, token(to, { turn_token_usage: doubled })]);
  assert.deepEqual(lead(), { status: 'invalid' }, 'a new turn cannot borrow usage from a previous turn');
  save([prior, started, context, token(to, { turn_token_usage: usage })]);
  assert.equal(lead().responses, 1);
  save([prior, context, current, { ...snapshot(usage), timestamp: to }]);
  assert.equal(lead().responses, 1, 'a lagging snapshot is not another response');
  save([prior, context, snapshot(doubled)]);
  assert.deepEqual(lead(), { status: 'missing' });
  save([prior, context, { ...prior, timestamp: middle }, current, current,
    row('turn_context', { ...context.payload, turn_id: 'second' }), last,
    token('2026-01-01T01:00:00.001Z', { response_id: 'after' })]);
  assert.deepEqual(lead(), {
    status: 'observed', threadHash: createHash('sha256').update(parent).digest('hex'),
    responseHashes: ['test-response', 'last'].map(id => createHash('sha256').update(id).digest('hex')),
    model: turn.model, effort: 'high', responses: 2, duplicates: 2,
    usage: { input: 100, cacheRead: 80, cacheWrite: 20, output: 60, reasoning: 40 },
  });
  assert.equal(lead({ from: middle }).responses, 1);
  assert.equal(lead({ to: middle }).responses, 1);
  assert.deepEqual(lead({ root: join(root, 'nested') }), { status: 'missing' });
  assert.deepEqual(lead({ parentThreadId: child }), { status: 'missing' });
  assert.deepEqual(lead({ from: to, to: from }), { status: 'invalid' });
  write([header(), current], name, '\n', old);
  assert.deepEqual(lead(), { status: 'invalid' });
  save([row('turn_context', { ...context.payload, turn_id: 'unrelated' }), token(middle)]);
  assert.equal(lead().effort, null);
  save([context, current, last]);
  assert.equal(lead().effort, null);
  assert.equal(lead().usage.output, 60);
  save([token(middle, { usage: { output_tokens: 7 } }), snapshot(doubled)]);
  assert.deepEqual(lead().usage, { input: null, cacheRead: null, cacheWrite: null, output: 7, reasoning: null });
  for (const events of [
    [token(undefined)], [token('invalid')], [token(to, { thread_id: other })],
    [token(to, { turn_id: '' })], [token(to, { response_id: ' ' })],
    [token(to, { usage: { output_tokens: -1 } })], [context, token(to, { model: 'conflict' })],
    [prior, token(to, { thread_token_usage: usage })], [prior, token(to, { thread_token_usage: triple })],
    [current, token(to, { usage: doubled })], [current, token(to, { turn_id: 'different' })],
    [current, token(to, { response_id: 'two', turn_token_usage: usage })],
    [current, token(to, { response_id: 'two', turn_id: 'two', model: 'different' })],
  ]) {
    save(events);
    assert.deepEqual(lead(), { status: 'invalid' });
  }
  save([current], '\n{');
  assert.deepEqual(lead(), { status: 'invalid' });
  save([current]);
  write([meta, current], parent, '\n', dir);
  assert.deepEqual(lead(), { status: 'ambiguous' });
} finally {
  rmSync(sessionsDir, { recursive: true, force: true });
}
