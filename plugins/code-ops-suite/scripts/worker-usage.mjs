// Read-only join. A report proves delivery, not usage. Only a host meter attached
// to the same checkout, parent thread, dispatch actor and time window can supply it.
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { checkedPath, repoRelative, sha256 } from './context-index-lib.mjs';
import { collectCodexUsage } from './codex-usage.mjs';
import { replayDispatchJournal } from './ledger-grammar.mjs';
import { defaultTranscriptDir } from './transcript-lib.mjs';

const UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

function parentThread(session, explicit) {
  const id = session.hostSessionId || session.sessionId;
  if (typeof id !== 'string') return null;
  if (UUID.test(id)) return !explicit || explicit === id ? id : null;
  // Older runs recorded an eight-character session label. Never search by prefix.
  return explicit && UUID.test(explicit) && /^[0-9a-f]{8}$/i.test(id) && explicit.startsWith(id) ? explicit : null;
}

function checkedText(root, path, digest) {
  const data = readFileSync(checkedPath(root, path));
  if (sha256(data) !== digest) throw new Error('worker evidence changed');
  return data.toString('utf8');
}

function dispatches(journal, contract) {
  const attempts = [];
  const counts = new Map();
  if (journal.violations.length) throw new Error('invalid worker journal');
  for (const event of journal.events) {
    const initial = event.op === 'add';
    if (!initial && !(event.op === 'update' && event.to === 'redispatched')) continue;
    if ((initial && event.runId !== contract.runId) || !contract.units.some(unit => unit.id === event.id)
      || !event.actorId) throw new Error('unbound worker dispatch');
    const attempt = (counts.get(event.id) ?? 0) + 1;
    counts.set(event.id, attempt);
    attempts.push({ unit: event.id, attempt, actor: event.actorId });
  }
  return attempts;
}

export function readWorkerMeters(root, run, explicit) {
  const { contract, replayed } = run;
  const checkpoint = replayed?.latestCheckpoint;
  const ledger = checkpoint?.references.ledger;
  if (contract?.version !== 4 || !ledger?.journalPath || !contract.runtime.capabilities
    || /^(off|0|false)$/i.test(process.env.CODE_OPS_RECEIPTS || '')) return null;
  try {
    const capabilities = JSON.parse(checkedText(root, contract.runtime.capabilities, replayed.activeBinding.hostCapabilities.sha256));
    if (capabilities.host !== 'codex') return null;
    const sessionPath = repoRelative(root, join(run.folder, 'SESSION.json'));
    const session = JSON.parse(readFileSync(checkedPath(root, sessionPath), 'utf8'));
    const parentThreadId = parentThread(session, explicit);
    if (session.name !== contract.runId || !parentThreadId) return null;
    const path = join(run.folder, 'DISPATCH_LEDGER.md');
    if (checkedPath(root, ledger.path) !== path || checkedPath(root, ledger.journalPath) !== path + '.journal.jsonl') return null;
    checkedText(root, ledger.path, ledger.sha256);
    const journal = replayDispatchJournal(checkedText(root, ledger.journalPath, ledger.journalSha256));
    const attempts = dispatches(journal, contract);
    if (!attempts.length) return null;
    const meters = collectCodexUsage({
      root, parentThreadId, actors: attempts.map(a => a.actor), sessionsDir: resolve(defaultTranscriptDir(root, 'codex')),
      from: replayed.events[0].recordedAt, to: checkpoint.recordedAt,
    });
    return attempts.map(({ actor, ...attempt }) => ({ ...attempt, ...meters.get(actor) }));
  } catch {
    // Host logs can rotate independently of a verified result. Never fall back to
    // planned model tokens, change run acceptance, or print a private file path.
    return null;
  }
}

// Hashes stay inside the collision check. A thread can be unique even when
// its response records overlap work in another run.
export function workerObservations(meters, conflicts) {
  const observations = [];
  const attempts = meters.map(({ unit, attempt, status, threadHash, responseHashes, model, effort, usage, responses, duplicates }) => {
    if (status !== 'observed') return { unit, attempt, status };
    if (conflicts.has(threadHash) || responseHashes.some(hash => conflicts.has(hash))) return { unit, attempt, status: 'overlap' };
    const { input, cacheRead, cacheWrite, output, reasoning } = usage;
    observations.push({ unitId: unit, model, source: 'host-telemetry', observability: 'observed',
      inputTokens: input, cacheReadInputTokens: cacheRead, cacheWriteInputTokens: cacheWrite,
      outputTokens: output, reasoningTokens: reasoning });
    return { unit, attempt, status, model, effort, usage, responses, duplicates };
  });
  return { observations, workers: { expected: attempts.length, measured: observations.length, attempts } };
}
