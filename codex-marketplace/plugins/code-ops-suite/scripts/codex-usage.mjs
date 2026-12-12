// @ts-check
// Read completed direct workers and exact parent windows. Keep transcript text and provider IDs local.
import { createHash } from 'node:crypto';
import { isUtf8 } from 'node:buffer';
import { closeSync, constants, fstatSync, lstatSync, openSync, opendirSync, readSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';
import { normalizeUsage, walkLines } from './transcript-lib.mjs';

const day = 86_400_000;
const MiB = 1024 * 1024;
const uuid = /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i;
const fields = ['input_tokens', 'cached_input_tokens', 'cache_write_input_tokens',
  'output_tokens', 'reasoning_output_tokens', 'total_tokens'];

/** @typedef {{sessionsDir: string, root: string, parentThreadId: string, actors: string[], from: string, to: string}} Query */
/** @typedef {Record<string, number | null>} Counts */
/** @typedef {{status: 'observed', threadHash: string, responseHashes: string[], model: string | null, effort: string | null,
 * usage: Counts, responses: number | null, duplicates: number, elapsedMs?: number} | {status: 'missing' | 'invalid' | 'ambiguous'}} Result */
/** @typedef {{model: string | null, effort: string | null}} Settings */

/** @param {unknown} condition
 * @returns {asserts condition} */
function check(condition) {
  if (!condition) throw new Error('Invalid Codex usage evidence');
}

/** @param {unknown} value */
function timestamp(value) {
  return typeof value === 'string' && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?(?:Z|[+-]\d\d:\d\d)$/.test(value)
    ? Date.parse(value) : NaN;
}

/** @param {string} base @param {number} start @param {number} end */
function* rollouts(base, start, end) {
  const first = Math.floor(start / day), last = Math.floor(end / day);
  check(start <= end && last - first < 31 && isAbsolute(base));
  if (!lstatSync(base, { throwIfNoEntry: false })?.isDirectory()) return;
  let entries = 0;
  dates: for (let d = first - 1; d <= last + 1; d++) {
    let dir = base;
    for (const part of new Date(d * day).toISOString().slice(0, 10).split('-')) {
      dir = join(dir, part);
      if (!lstatSync(dir, { throwIfNoEntry: false })?.isDirectory()) continue dates;
    }
    const handle = opendirSync(dir);
    try {
      for (let entry; (entry = handle.readSync());) {
        check(++entries <= 4096);
        if (entry.isFile() && entry.name.endsWith('.jsonl')) yield join(dir, entry.name);
      }
    } finally { handle.closeSync(); }
  }
}

/** @param {number} fd @param {{bytes: number}} budget */
function readHeader(fd, budget) {
  const chunks = [];
  for (let length = 0; length < 8 * MiB;) {
    const chunk = Buffer.allocUnsafe(16384);
    const n = readSync(fd, chunk);
    check((budget.bytes -= n) >= 0);
    if (!n) return null;
    const lf = chunk.subarray(0, n).indexOf(10);
    chunks.push(chunk.subarray(0, lf < 0 ? n : lf));
    length += n;
    if (lf < 0) continue;
    const header = Buffer.concat(chunks);
    check(isUtf8(header));
    const row = JSON.parse(header.toString('utf8').replace(/^\uFEFF/, ''));
    if (row?.type === 'session_meta') return { meta: row.payload, offset: length - n + lf + 1 };
    return null;
  }
  throw new Error('Oversized Codex header');
}

/** @param {number} fd @param {number} size @param {number} mtimeMs @param {number} offset */
function readBody(fd, size, mtimeMs, offset) {
  check(size <= 64 * MiB && offset < size);
  const body = Buffer.allocUnsafe(size - offset);
  check(readSync(fd, body, 0, body.length, offset) === body.length && body.at(-1) === 10 && isUtf8(body));
  const after = fstatSync(fd);
  check(after.size === size && after.mtimeMs === mtimeMs);
  return body;
}

/** @param {Settings} settings @param {{model?: unknown, effort?: unknown}} p */
function bindSettings(settings, p) {
  if (p.model != null) {
    check(typeof p.model === 'string' && /^[\w.-]{1,128}$/.test(p.model)
      && (!settings.model || settings.model === p.model));
    settings.model = p.model;
  }
  if (p.effort != null) {
    check(typeof p.effort === 'string' && /^[\w-]{1,32}$/.test(p.effort)
      && (!settings.effort || settings.effort === p.effort));
    settings.effort = p.effort;
  }
}

/** @param {Record<string, unknown>} raw @returns {Counts} */
function counters(raw) {
  check(raw && typeof raw === 'object');
  const counts = Object.fromEntries(fields.map(key => {
    const n = raw[key] ?? null;
    check(n === null || (typeof n === 'number' && Number.isSafeInteger(n) && n >= 0));
    return [key, n];
  }));
  check(Object.values(counts).some(n => n !== null));
  const { input_tokens: input, cached_input_tokens: read, cache_write_input_tokens: write,
    output_tokens: output, reasoning_output_tokens: reasoning, total_tokens: total } = counts;
  check(input == null || input >= (read ?? 0) + (write ?? 0));
  check(output == null || reasoning == null || output >= reasoning);
  check(total == null || input == null || output == null || total === input + output);
  return counts;
}

// Compare the deltas and both cumulative records before accepting a replay.
/** @param {{response_id: unknown, turn_id: unknown, usage: Counts, thread_token_usage?: Counts, turn_token_usage?: Counts}} p
 * @param {Map<string, string>} seen */
function uniqueResponse(p, seen) {
  const key = p.response_id;
  check(typeof key === 'string' && key.length && key.trim() === key);
  const usage = counters(p.usage);
  const cumulative = p.thread_token_usage == null ? null : counters(p.thread_token_usage);
  const turnTotal = p.turn_token_usage == null ? null : counters(p.turn_token_usage);
  const signature = JSON.stringify([p.turn_id, usage, cumulative, turnTotal]);
  if (seen.has(key)) {
    check(seen.get(key) === signature);
    return null;
  }
  seen.set(key, signature);
  return { key, usage, cumulative, turnTotal };
}

/** @param {Buffer} body @param {string} id @param {(key: string) => void} claim @param {number} created @param {number} end @param {string} root @returns {Result} */
function worker(body, id, claim, created, end, root) {
  const seen = new Map(), thread = new Map(), turnProgress = new Map();
  /** @type {Map<string, Counts>} */
  const responses = new Map();
  /** @type {Map<string, number>} */
  const highWater = new Map();
  let eventTurn = null;
  let lastMeter = created;
  const settings = { model: null, effort: null };
  let turn = null, snapshot = null, duplicates = 0, complete = false, elapsedMs = NaN;
  for (const { text } of walkLines(body)) {
    const { type, payload: p, timestamp: at } = JSON.parse(text);
    check(typeof type === 'string' && type !== 'session_meta' && p && typeof p === 'object' && !Array.isArray(p));
    check(p.thread_id == null || p.thread_id === id);
    if (at != null && (type === 'token_usage_record' || (type === 'event_msg' && ['token_count', 'task_complete'].includes(p.type)))) {
      const time = timestamp(at);
      check(time >= created && time <= end);
      if (p.type === 'task_complete') check(time >= lastMeter);
      else lastMeter = Math.max(lastMeter, time);
    }
    if (p.turn_id != null) {
      check(typeof p.turn_id === 'string' && p.turn_id.length && (!eventTurn || p.turn_id === eventTurn));
      eventTurn = p.turn_id;
    }
    // Codex can flush the last item marker after task completion.
    if (complete) {
      check(type === 'event_msg' && p.type === 'item_completed');
      continue;
    }
    if (type === 'turn_context' || type === 'token_usage_record') {
      check(p.cwd == null || p.cwd === root);
      check(typeof p.turn_id === 'string' && p.turn_id && (!turn || turn === p.turn_id));
      turn = p.turn_id;
      bindSettings(settings, p);
    }
    if (type === 'token_usage_record') {
      check(p.thread_id === id);
      const response = uniqueResponse(p, seen);
      if (!response) { duplicates++; continue; }
      const { key, usage, cumulative, turnTotal } = response;
      // Direct workers have one complete turn, with no preceding usage.
      advance(thread, usage, cumulative, true);
      advance(turnProgress, usage, turnTotal, true);
      claim('response:' + key);
      responses.set(key, usage);
    } else if (type === 'event_msg' && p.type === 'token_count' && p.info?.total_token_usage != null) {
      const next = counters(p.info.total_token_usage);
      for (const key of fields) {
        const value = next[key];
        if (value == null) continue;
        check(value >= (highWater.get(key) ?? 0));
        highWater.set(key, value);
      }
      snapshot = next;
    } else if (type === 'event_msg' && p.type === 'task_complete') {
      check(turn && p.turn_id === turn);
      complete = true;
      elapsedMs = timestamp(at) - created;
    }
  }
  check(complete && (responses.size || snapshot));
  return { ...observed(id, settings, responses, snapshot, duplicates),
    ...(Number.isSafeInteger(elapsedMs) && elapsedMs > 0 ? { elapsedMs } : {}) };
}

/** @param {string} id @param {Settings} settings @param {Map<string, Counts>} responses
 * @param {Counts | null} snapshot @param {number} duplicates */
function observed(id, settings, responses, snapshot, duplicates) {
  return { status: /** @type {const} */ ('observed'),
    threadHash: createHash('sha256').update(id.toLowerCase()).digest('hex'),
    responseHashes: Array.from(responses.keys(), key => createHash('sha256').update(key).digest('hex')),
    ...settings, usage: reconcile(responses, snapshot), responses: responses.size || null, duplicates };
}

/** @param {Map<string, Counts>} responses @param {Counts | null} snapshot */
function reconcile(responses, snapshot) {
  // Snapshots cover the same responses. Check comparable totals and never fill missing buckets.
  const totals = { ...snapshot };
  if (responses.size) {
    for (const key of fields) {
      let sum = 0, known = true;
      for (const counts of responses.values()) {
        const n = counts[key];
        if (n == null) known = false;
        else sum += n;
      }
      const reported = snapshot?.[key];
      check(Number.isSafeInteger(sum) && (reported == null || (known ? reported === sum : reported >= sum)));
      totals[key] = known ? sum : null;
    }
  }
  const u = normalizeUsage(totals, 'codex');
  check(u);
  const usage = Object.fromEntries(Object.entries({
    input: u.input, cacheRead: u.cacheRead, cacheWrite: u.cacheCreate, output: u.output, reasoning: u.thinking,
  }).map(([key, n]) => [key, typeof n === 'number' ? n : null]));
  check(Object.values(usage).some(n => n != null));
  return usage;
}

/** @param {Query} query @returns {Map<string, Result>} */
export function collectCodexUsage({ sessionsDir, root, parentThreadId, actors, from, to }) {
  /** @type {Map<string, Result>} */
  const results = new Map(actors.map(actor => [actor, { status: 'missing' }]));
  /** @type {Map<string, string>} */
  const owners = new Map();
  const budget = { bytes: 256 * MiB };
  const start = timestamp(from), end = timestamp(to);
  try {
    check(isAbsolute(root) && uuid.test(parentThreadId) && actors.length === results.size);
    if (!actors.length) return results;
    for (const path of rollouts(sessionsDir, start, end)) {
      const fd = openSync(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
      try {
        const { size, mtimeMs } = fstatSync(fd);
        const header = readHeader(fd, budget);
        const meta = header?.meta;
        if (!header || meta?.cwd !== root) continue;
        const sources = [meta.source, meta.thread_source].map(s => s?.subagent?.thread_spawn).filter(Boolean);
        if (!sources.some(s => s.parent_thread_id === parentThreadId)) continue;
        const paths = [meta.agent_path, ...sources.map(s => s.agent_path)].filter(a => a != null);
        const created = timestamp(meta.timestamp);
        if (created < start || created > end) continue;
        for (const actor of new Set(paths)) {
          const prior = results.get(actor);
          if (!prior) continue;
          if (prior.status !== 'missing') {
            results.set(actor, { status: 'ambiguous' });
            continue;
          }
          try {
            check(Number.isFinite(created) && paths.every(a => a === actor)
              && sources.every(s => s.parent_thread_id === parentThreadId));
            check(typeof meta.id === 'string' && uuid.test(meta.id) && meta.id.toLowerCase() !== parentThreadId.toLowerCase());
            /** @param {string} key */
            function claim(key) {
              const previous = owners.get(key);
              if (previous) results.set(previous, { status: 'invalid' });
              check(!previous);
              owners.set(key, actor);
            }
            claim('thread:' + meta.id.toLowerCase());
            check((budget.bytes -= size - header.offset) >= 0);
            results.set(actor, worker(readBody(fd, size, mtimeMs, header.offset), meta.id, claim, created, end, root));
          } catch { results.set(actor, { status: 'invalid' }); }
        }
      } finally { closeSync(fd); }
    }
    check(budget.bytes >= 0);
  } catch {
    // A partial scan cannot establish uniqueness.
    for (const actor of actors) results.set(actor, { status: 'invalid' });
  }
  return results;
}

// A resumed thread may be months older than the requested window. Search only
// date directories, and never open an unrelated rollout to discover its ID.
/** @param {string} base @param {string} id */
function parentRollouts(base, id) {
  /** @type {string[]} */
  const paths = [];
  if (!lstatSync(base, { throwIfNoEntry: false })?.isDirectory()) return [];
  let entries = 0;
  /** @param {string} dir @param {number} depth */
  function visit(dir, depth) {
    const handle = opendirSync(dir);
    try {
      for (let entry; (entry = handle.readSync());) {
        check(++entries <= 65_536);
        if (depth < 3) {
          if (entry.isDirectory() && (depth === 0 ? /^\d{4}$/ : /^\d\d$/).test(entry.name))
            visit(join(dir, entry.name), depth + 1);
        } else if (entry.isFile() && entry.name.startsWith('rollout-') && entry.name.endsWith('-' + id + '.jsonl')) {
          paths.push(join(dir, entry.name));
        }
      }
    } finally { handle.closeSync(); }
  }
  visit(base, 0);
  return paths;
}

// Cumulative counters constrain the deltas, but never contribute to the bill.
// Only a resumed thread or turn can have history before its first observed response.
/** @typedef {Map<string, {sum: number, exact: boolean}>} Progress */
/** @param {Progress} progress @param {Counts} usage @param {Counts | null} total */
function advance(progress, usage, total, fresh = false) {
  for (const key of fields) {
    const state = progress.get(key) ?? { sum: 0, exact: fresh };
    const n = usage[key], reported = total?.[key];
    if (n == null) state.exact = false;
    else state.sum += n;
    check(Number.isSafeInteger(state.sum));
    if (reported != null) {
      check(state.exact ? reported === state.sum : reported >= state.sum);
      state.sum = reported;
      state.exact = true;
    }
    progress.set(key, state);
  }
}

/** @param {Buffer} body @param {string} id @param {number} start @param {number} end @param {string} root @param {boolean} fresh @returns {Result} */
function leadWindow(body, id, start, end, root, fresh) {
  /** @type {Map<string, Settings & {progress: Progress, selected: boolean, foreign: boolean}>} */
  const turns = new Map();
  /** @type {Map<string, string>} */
  const seen = new Map();
  /** @type {Map<string, Counts>} */
  const responses = new Map();
  const thread = new Map();
  const starts = new Set();
  const highWater = new Map();
  let duplicates = 0;
  for (const { text } of walkLines(body)) {
    const { type, payload: p, timestamp: at } = JSON.parse(text);
    check(typeof type === 'string' && type !== 'session_meta');
    const time = timestamp(at);
    if (type === 'event_msg' && time >= start && time <= end) {
      if (p.type === 'task_started') starts.add(p.turn_id);
      if (p.type === 'token_count' && p.info?.total_token_usage != null) {
        const snapshot = counters(p.info.total_token_usage);
        for (const key of fields) {
          const value = snapshot[key];
          if (value != null) highWater.set(key, Math.max(value, highWater.get(key) ?? 0));
        }
      }
    }
    if (type !== 'turn_context' && type !== 'token_usage_record') continue;
    const context = type === 'turn_context';
    if (!context) check(Number.isFinite(time));
    if (time > end) continue;
    const turn = p.turn_id;
    check(typeof turn === 'string' && turn.length && turn.trim() === turn);
    check(p.thread_id === id || (context && p.thread_id == null));
    const state = turns.get(turn) ?? { model: null, effort: null, progress: new Map(), selected: false, foreign: false };
    if (p.cwd != null && p.cwd !== root) state.foreign = true;
    turns.set(turn, state);
    bindSettings(state, p);
    if (context) continue;
    const response = uniqueResponse(p, seen);
    if (!response) {
      if (time > start) duplicates++;
      continue;
    }
    const { key, usage, cumulative, turnTotal } = response;
    advance(thread, usage, cumulative, fresh);
    advance(state.progress, usage, turnTotal, fresh || starts.has(turn));
    if (time > start) {
      state.selected = true;
      responses.set(key, usage);
    }
  }
  if (!responses.size) return { status: 'missing' };
  // Session snapshots can lag response records. An excess over a known
  // cumulative counter signals missing usage, never extra billable input.
  for (const [key, value] of highWater) {
    const total = thread.get(key);
    if (total?.exact) check(total.sum >= value);
  }
  const selected = [...turns.values()].filter(turn => turn.selected);
  check(selected.every(turn => !turn.foreign));
  const settings = { model: null, effort: null };
  for (const turn of selected) bindSettings(settings, turn);
  // A setting from a different turn cannot supply a missing observation.
  if (selected.some(turn => !turn.model)) settings.model = null;
  if (selected.some(turn => !turn.effort)) settings.effort = null;
  return observed(id, settings, responses, null, duplicates);
}

/** @param {Omit<Query, 'actors'>} query @returns {Result} */
export function collectCodexLeadUsage({ sessionsDir, root, parentThreadId, from, to }) {
  try {
    const start = timestamp(from), end = timestamp(to);
    check(isAbsolute(sessionsDir) && isAbsolute(root) && uuid.test(parentThreadId) && start < end);
    const paths = parentRollouts(sessionsDir, parentThreadId);
    if (paths.length > 1) return { status: 'ambiguous' };
    const path = paths[0];
    if (!path) return { status: 'missing' };
    const file = lstatSync(path);
    check(file.isFile());
    const fd = openSync(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
    try {
      const { size, mtimeMs, dev, ino } = fstatSync(fd);
      check(file.dev === dev && file.ino === ino);
      const header = readHeader(fd, { bytes: 8 * MiB });
      check(header && header.meta.id === parentThreadId && timestamp(header.meta.timestamp) <= end);
      if (header.meta.cwd !== root || header.offset === size) return { status: 'missing' };
      return leadWindow(readBody(fd, size, mtimeMs, header.offset), parentThreadId, start, end, root,
        timestamp(header.meta.timestamp) >= start);
    } finally { closeSync(fd); }
  } catch { return { status: 'invalid' }; }
}
