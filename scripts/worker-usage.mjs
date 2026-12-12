// Read-only join. A report proves delivery, not usage. Only a host meter attached
// to the same checkout, parent thread, dispatch actor and time window can supply it.
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { checkedPath, repoRelative, sha256 } from './context-index-lib.mjs';
import { collectCodexLeadUsage, collectCodexUsage } from './codex-usage.mjs';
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

export function readHostMeters(root, run, explicit) {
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
    const from = replayed.events[0].recordedAt, to = checkpoint.recordedAt;
    const query = { root, parentThreadId, sessionsDir: resolve(defaultTranscriptDir(root, 'codex')), from, to };
    const meters = collectCodexUsage({ ...query, actors: attempts.map(a => a.actor) });
    const workers = attempts.map(({ actor, ...attempt }) => ({ ...attempt, ...meters.get(actor) }));
    return { workers, lead: collectCodexLeadUsage(query), elapsedMs: Date.parse(to) - Date.parse(from) };
  } catch {
    // Host logs can rotate independently of a verified result. Never fall back to
    // planned model tokens, change run acceptance, or print a private file path.
    return null;
  }
}

// A lead can own disjoint windows of one conversation. Worker threads, unlike
// lead threads, belong to a single attempt. No response can belong to both.
export function meterClaims({ lead, workers }) {
  const claims = workers.flatMap(w => w.status === 'observed' ? [w.threadHash, ...w.responseHashes] : []);
  return lead.status === 'observed' ? claims.concat(lead.responseHashes) : claims;
}

function summarize(meter, conflicts, observations) {
  const { status, threadHash, responseHashes, model, effort, usage, responses, duplicates, elapsedMs } = meter;
  if (status !== 'observed') return { status };
  if (conflicts.has(threadHash) || responseHashes.some(hash => conflicts.has(hash))) return { status: 'overlap' };
  observations.push({ unitId: meter.unit ?? null, model, source: 'host-telemetry', observability: 'observed',
    inputTokens: usage.input, cacheReadInputTokens: usage.cacheRead, cacheWriteInputTokens: usage.cacheWrite,
    outputTokens: usage.output, reasoningTokens: usage.reasoning });
  return { status, model, effort, usage, responses, duplicates, elapsedMs };
}

// Codex reports reasoning as a subset of output. A missing bucket is not zero.
function tokensIn(rows) {
  let total = 0;
  for (const row of rows) {
    if (row.status !== 'observed') return 'UNKNOWN';
    const { input, cacheRead, cacheWrite, output } = row.usage;
    if (![input, cacheRead, cacheWrite, output].every(Number.isSafeInteger)) return 'UNKNOWN';
    total += input + cacheRead + cacheWrite + output;
  }
  return Number.isSafeInteger(total) ? total : 'UNKNOWN';
}

export function hostObservations(meters, conflicts) {
  const lead = [], workers = [];
  const attempts = meters.workers.map(meter => ({
    unit: meter.unit, attempt: meter.attempt, ...summarize(meter, conflicts, workers),
  }));
  const summary = summarize(meters.lead, conflicts, lead);
  const bounded = attempts.every(row => Number.isSafeInteger(row.elapsedMs)) && meters.elapsedMs > 0;
  const tokens = bounded ? tokensIn([summary, ...attempts]) : 'UNKNOWN';
  return { lead, workers, report: {
    lead: summary, workers: { expected: attempts.length, measured: workers.length, attempts },
    delivery: { tokens, leadTokens: tokensIn([summary]), workerTokens: tokensIn(attempts),
      elapsedMs: meters.elapsedMs > 0 ? meters.elapsedMs : 'UNKNOWN' },
  } };
}
