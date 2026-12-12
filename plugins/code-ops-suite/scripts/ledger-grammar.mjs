// @ts-check
// Shared DISPATCH_LEDGER.md grammar and journal replay.
//
// WHY: the row shape had three character-identical copies (dispatch-ledger.mjs, which writes
// it; calibration-metrics.mjs and estimate-run-cost.mjs, which read it) and nothing pinned
// them to one another. Each reader treats a non-matching row as `malformed`, so an edit to one
// copy would not crash the others — it would quietly undercount dispatches in whichever tool
// still carried the old shape, and undercounted dispatches are exactly the number the cost
// machinery exists to report. One module removes the drift instead of policing it.
//
// The writer could not serve as the SSOT: scripts/dispatch-ledger.mjs dispatches on argv at
// module load, so importing it runs its CLI. This module has no side effects, which lets every
// ledger consumer share the grammar and journal replay without invoking the writer.
//
// Three consumers:
//   - scripts/dispatch-ledger.mjs    — writes and validates rows.
//   - scripts/calibration-metrics.mjs — scores a finished run's ledger.
//   - scripts/estimate-run-cost.mjs   — estimates the next run from prior ledgers.
//
// The phase marker (`> phase: <title> · lead@<model>`) is deliberately NOT here: the writer
// and the readers hold intentionally different tolerances for its whitespace, and collapsing
// them would be a behavior change rather than a dedupe.

// `| id | role | brief | expected artifact | status |`, capture groups in column order.
export const LEDGER_ROW_RE = /^\|\s*(D-\d+)\s*\|\s*([^|]*?)\s*\|\s*([^|]*?)\s*\|\s*([^|]*?)\s*\|\s*([^|]*?)\s*\|$/;

// The closed set of values the status column may carry.
export const LEDGER_STATUSES = ['dispatched', 'reported', 'failed', 'redispatched'];

// `> not-dispatched: D-NNN · <reason>` declares a planned unit that will never run, so a ledger can
// close it without a dispatch and without inventing an actor id. A declaration names no row, so an
// id that also has a row, or that the contract never planned, is a conflict the readers report.
export const NOT_DISPATCHED_PREFIX = '> not-dispatched:';
const NOT_DISPATCHED_RE = /^> not-dispatched: (D-\d+) · (\S.*)$/;

/**
 * Reads the not-dispatched declarations from ledger text.
 * @param {string} text
 * @returns {{ declared: Map<string, string>, malformed: string[] }}
 */
export function parseNotDispatched(text) {
  const declared = new Map();
  /** @type {string[]} */
  const malformed = [];
  text.split('\n').forEach((raw, index) => {
    const line = raw.replace(/\r$/, '').trim();
    if (!line.startsWith(NOT_DISPATCHED_PREFIX)) return;
    const match = NOT_DISPATCHED_RE.exec(line);
    if (!match) malformed.push(`L${index + 1}: malformed not-dispatched marker (expected \`${NOT_DISPATCHED_PREFIX} D-NNN · <reason>\`): ${line.slice(0, 100)}`);
    else if (declared.has(match[1])) malformed.push(`L${index + 1}: ${match[1]} is declared not-dispatched twice`);
    else declared.set(match[1], match[2]);
  });
  return { declared, malformed };
}

// The table header a ledger opens with, written by dispatch-ledger.mjs.
export const LEDGER_HEADER = '| id | role | brief | expected artifact | status |\n'
  + '| --- | --- | --- | --- | --- |\n';

/** @typedef {{ path: string, attempt: number, actorId: string, sha256: string, reportRootSha256?: string }} ReportBinding */
/** @typedef {{ attempt: number, actorId: string | null, runId?: string, reportPath?: string, reportRootSha256?: string, reportSections?: string[] }} DispatchAttempt */

/** @param {unknown} value @returns {value is string[]} */
export function validReportSections(value) {
  return Array.isArray(value) && value.length > 0
    && value.every((name) => typeof name === 'string' && name.length > 0 && name === name.trim() && !/[,\r\n]/.test(name))
    && new Set(value.map((name) => name.toLowerCase())).size === value.length;
}

/** @param {unknown} value @returns {value is string} */
export function validDispatchReportPath(value) {
  return typeof value === 'string' && !/[:\\\x00-\x1f]/.test(value)
    && value.split('/').every((part) => part !== '' && part === part.trim() && !part.endsWith('.'));
}

/** @param {string} from @param {string} to */
export function dispatchTransitionAllowed(from, to) {
  if (from === 'reported') return false;
  if (from === 'failed') return to === 'redispatched';
  return ['reported', 'failed', 'redispatched'].includes(to);
}

/** @param {string} text */
export function replayDispatchJournal(text) {
  const expected = new Map();
  /** @type {Map<string, DispatchAttempt>} */
  const attempts = new Map();
  /** @type {Map<string, ReportBinding>} */
  const reports = new Map();
  /** @type {Map<string, Set<string>>} */
  const priorReports = new Map();
  const violations = [];
  /** @type {any[]} */
  const events = [];
  text.split('\n').forEach((raw, index) => {
    const line = raw.replace(/\r$/, '').trim();
    if (!line) return;
    const at = `J${index + 1}`;
    let entry;
    try { entry = JSON.parse(line); } catch { violations.push(`${at}: unparseable journal line: ${line.slice(0, 100)}`); return; }
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) { violations.push(`${at}: journal entry is not an object: ${line.slice(0, 100)}`); return; }
    if (entry.op === 'phase') {
      if (typeof entry.title !== 'string' || !entry.title) violations.push(`${at}: phase entry needs a non-empty title: ${line.slice(0, 100)}`);
      else events.push(entry);
      return;
    }
    if (entry.op === 'add') {
      if (typeof entry.id !== 'string' || !/^D-\d+$/.test(entry.id) || entry.status !== 'dispatched') { violations.push(`${at}: malformed add entry: ${line.slice(0, 100)}`); return; }
      if ('actorId' in entry && (typeof entry.actorId !== 'string' || !/^\S{1,200}$/u.test(entry.actorId))) { violations.push(`${at}: malformed add actorId: ${line.slice(0, 100)}`); return; }
      // `runId` marks the add as bound to a version 4 contract run (dispatch-ledger.mjs `add
      // --contract`, calibration lessons L-053/L-054); optional, kebab-case like the contract's
      // own runId when present.
      if ('runId' in entry && (typeof entry.runId !== 'string' || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(entry.runId))) { violations.push(`${at}: malformed add runId: ${line.slice(0, 100)}`); return; }
      if (('reportPath' in entry && (!entry.runId || !entry.actorId || !validDispatchReportPath(entry.reportPath)))
        || ('reportRootSha256' in entry && (!entry.reportPath || typeof entry.reportRootSha256 !== 'string' || !/^[a-f0-9]{64}$/.test(entry.reportRootSha256)))
        || ('reportSections' in entry && (!entry.reportPath || !validReportSections(entry.reportSections)))) {
        violations.push(`${at}: malformed add report binding for ${entry.id}`); return;
      }
      if ('delivery' in entry) {
        const d = entry.delivery;
        if (!entry.reportPath || !d || Object.keys(d).length !== 3
          || !['observed', 'unobserved'].includes(d.observability)
          || ![d.receiptId, d.promptSha256].every((value) => typeof value === 'string' && /^[0-9a-f]{64}$/.test(value))) {
          violations.push(`${at}: invalid delivery receipt for ${entry.id}`); return;
        }
      }
      if (expected.has(entry.id)) { violations.push(`${at}: duplicate add for ${entry.id}`); return; }
      expected.set(entry.id, entry.status);
      attempts.set(entry.id, { attempt: 1, actorId: entry.actorId || null, runId: entry.runId, reportPath: entry.reportPath,
        reportRootSha256: entry.reportRootSha256, reportSections: entry.reportSections });
      events.push(entry); return;
    }
    if (entry.op === 'update' || entry.op === 'bind-report') {
      const backfill = entry.op === 'bind-report';
      if (typeof entry.id !== 'string' || !/^D-\d+$/.test(entry.id) || (backfill ? 'to' in entry : !LEDGER_STATUSES.includes(entry.to))) { violations.push(`${at}: malformed ${entry.op} entry: ${line.slice(0, 100)}`); return; }
      if ('actorId' in entry && (typeof entry.actorId !== 'string' || !/^\S{1,200}$/u.test(entry.actorId))) { violations.push(`${at}: malformed update actorId: ${line.slice(0, 100)}`); return; }
      const active = attempts.get(entry.id);
      if (!active) { violations.push(`${at}: ${entry.op} for ${entry.id}, which was never added`); return; }
      const from = expected.get(entry.id);
      if (backfill ? from !== 'reported' || active.reportPath || reports.has(entry.id) : !dispatchTransitionAllowed(from, entry.to)) {
        violations.push(backfill ? `${at}: bind-report requires a legacy reported row without a digest for ${entry.id}` : `${at}: invalid transition ${from} -> ${entry.to} for ${entry.id}`); return;
      }
      if (entry.to !== 'redispatched' && entry.actorId && active.actorId && entry.actorId !== active.actorId) {
        violations.push(`${at}: outcome actorId for ${entry.id} differs from its active dispatch`); return;
      }
      // Preserve legacy history. A retry that predates sampling has no trustworthy
      // baseline, so start another attempt before issuing a new delivery receipt.
      if ((backfill || 'report' in entry) && active.attempt > 1 && !active.reportRootSha256) {
        const action = backfill ? 'collect fresh evidence in a new unit' : 'redispatch before reporting';
        violations.push(`${at}: retry for ${entry.id} has no report baseline, ${action}`); return;
      }
      if ('reportPath' in entry || 'reportRootSha256' in entry) {
        if (!active.runId || active.reportRootSha256 || !validDispatchReportPath(entry.reportPath)
          || (active.reportPath && active.reportPath !== entry.reportPath)
          || typeof entry.reportRootSha256 !== 'string' || !/^[a-f0-9]{64}$/.test(entry.reportRootSha256)) {
          violations.push(`${at}: invalid legacy report binding for ${entry.id}`); return;
        }
        active.reportPath = entry.reportPath;
        active.reportRootSha256 = entry.reportRootSha256;
      }
      if (active.reportPath && (entry.to === 'failed' || entry.to === 'redispatched')) {
        if (!active.reportRootSha256) {
          violations.push(`${at}: missing report root for retry of ${entry.id}`); return;
        }
        const digest = entry.priorReportSha256;
        if (digest !== null && (typeof digest !== 'string' || !/^[a-f0-9]{64}$/.test(digest))) {
          violations.push(`${at}: missing or invalid prior report state for ${entry.id}`); return;
        }
        if (digest) {
          const seen = priorReports.get(entry.id) ?? new Set();
          priorReports.set(entry.id, seen.add(digest));
        }
      }
      if (backfill || 'report' in entry || (entry.to === 'reported' && active.reportPath)) {
        const report = entry.report;
        if (!active.runId || (!backfill && entry.to !== 'reported') || !report || typeof report !== 'object' || Object.keys(report).length !== 4
          || !validDispatchReportPath(report.path) || (active.reportPath && report.path !== active.reportPath)
          || report.attempt !== active.attempt || !active.actorId || report.actorId !== active.actorId
          || typeof report.sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(report.sha256)) {
          violations.push(`${at}: invalid or missing dispatch report binding for ${entry.id}`); return;
        }
        if (priorReports.get(entry.id)?.has(report.sha256)) {
          violations.push(`${at}: unchanged report from an earlier attempt for ${entry.id}, supply fresh evidence`); return;
        }
        reports.set(entry.id, active.reportRootSha256 ? { ...report, reportRootSha256: active.reportRootSha256 } : report);
      }
      if (!backfill) {
        if (entry.to === 'redispatched') attempts.set(entry.id, { ...active, attempt: active.attempt + 1, actorId: entry.actorId || null });
        expected.set(entry.id, entry.to);
      }
      events.push(entry); return;
    }
    violations.push(`${at}: unknown journal op: ${line.slice(0, 100)}`);
  });
  // A version 4 binding (calibration lessons L-053/L-054) stamps `runId` on every add event
  // once a ledger commits to a contract run — a journal straddling bound and unbound adds, or
  // naming more than one run, cannot be trusted to say which run a dispatch belongs to.
  const addEvents = events.filter((e) => e.op === 'add');
  const boundAdds = addEvents.filter((e) => e.runId);
  const unboundAdds = addEvents.filter((e) => !e.runId);
  if (boundAdds.length && unboundAdds.length) violations.push('dispatch journal mixes runId-bound and unbound add events');
  const runIds = new Set(boundAdds.map((e) => e.runId));
  if (runIds.size > 1) violations.push(`dispatch journal add events carry different runIds: ${[...runIds].sort().join(', ')}`);
  return { expected, violations, events, attempts, reports };
}
