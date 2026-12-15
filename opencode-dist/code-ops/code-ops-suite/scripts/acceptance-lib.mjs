// @ts-check
// Shared partial acceptance semantics; completion remains the finalizer's concern.
import { existsSync, readFileSync } from 'node:fs';
import { canSignAcceptance } from './model-tiers.mjs';
import { digestJson } from './context-index-lib.mjs';
import { requireDistinctReports, readVerifiedReport } from './report-evidence.mjs';
import { synthesize } from './synthesis-lib.mjs';
import { matchesObservation } from './check-observation.mjs';

export const ACCEPT_HEADER = '| criterion | attempt | verdict | proof | accepted by | reason |\n| --- | --- | --- | --- | --- | --- |\n';

/** @typedef {Record<string, { argv: string[], failExit?: number }>} Commands */
/** @typedef {{ id: string, owner: string, dimension: string, description: string, oracle: string, proof: string, blocking: boolean, checks?: string[], commands?: Commands, staleSources?: string[] }} Criterion */
/** @typedef {{ criterion: string, attempt: number, verdict: string, proof: string, actor: string, reason: string }} Decision */
/** @typedef {{ owner: string, inputs: string }} Binding */
/** @typedef {Decision & { binding: Binding | null }} AcceptanceRow */
/** @typedef {{ id: string, kind: string, effort: string, validates: string[], independentOf: string[], brief: string, decision?: string, artifact: string, scope: string[], reportSections?: string[], dependsOn: string[], qualityCriteria: string[] }} Unit */
/** @typedef {Map<string, ReturnType<typeof verifiedInput>>} Reports */
/** @typedef {ReturnType<typeof synthesize>} Synthesis */
/** @typedef {{ version: number, runId: string, head: string, quality: { criteria: Criterion[] }, context?: { snapshotId: string }, units: Unit[] }} Contract */
/** @typedef {ReturnType<typeof import('./ledger-grammar.mjs').replayDispatchJournal>} Journal */

const OWNERS = ['tool', 'user', 'lead', 'reviewer'];
const BINDING_SUFFIX = /^(.*\|) <!-- acceptance-v1 (tool|user|lead|reviewer) ([0-9a-f]{64}) ([0-9a-f]{64}) -->$/;

/**
 * @param {{ owner: string }} criterion
 * @param {string} actor
 */
export function actorError(criterion, actor) {
  if (!OWNERS.includes(criterion.owner)) return 'unknown criterion owner';
  if (criterion.owner === 'tool' && actor !== 'tool') return 'actor does not match criterion owner';
  if (criterion.owner === 'user' && actor !== 'user') return 'actor does not match criterion owner';
  if (['lead', 'reviewer'].includes(criterion.owner)) {
    const match = actor.match(/^([^@]+)@(.+)$/);
    if (!match?.[2] || match[1] !== criterion.owner || !canSignAcceptance(match[2])) return 'actor must be owner@strong-or-better-model';
  }
  return null;
}

/**
 * @param {Decision} row
 * @param {Binding | null} binding
 */
export function renderAcceptance(row, binding) {
  const line = `| ${row.criterion} | ${row.attempt} | ${row.verdict} | ${row.proof} | ${row.actor} | ${row.reason} |`;
  const suffix = binding ? ` <!-- acceptance-v1 ${binding.owner} ${binding.inputs} ${digestJson({ row, binding })} -->` : '';
  return `${line}${suffix}\n`;
}

/**
 * @param {string} path
 * @param {Contract} contract
 * @returns {AcceptanceRow[]}
 */
export function parseAcceptance(path, contract) {
  if (!existsSync(path)) return [];
  const text = readFileSync(path, 'utf8');
  if (!text.startsWith(ACCEPT_HEADER)) throw new Error(`acceptance ledger has invalid header: ${path}`);
  const rows = [];
  const attempts = new Map();
  const criteria = new Map(contract.quality.criteria.map((criterion) => [criterion.id, criterion]));
  let boundHistory = false;
  for (const [index, line] of text.slice(ACCEPT_HEADER.length).split(/\r?\n/).entries()) {
    if (!line) continue;
    const suffix = BINDING_SUFFIX.exec(line);
    const tableRow = suffix?.[1] ?? line;
    const cells = tableRow.split('|').slice(1, -1).map((cell) => cell.trim());
    const label = `acceptance ledger row ${index + 3}`;
    // The defaults never apply to a row that passes the six-cell check below.
    const [criterionId = '', attempt = '', verdict = '', proof = '', actor = '', reason = ''] = cells;
    if (!tableRow.startsWith('|') || !tableRow.endsWith('|') || cells.length !== 6 || !/^Q-\d{3}$/.test(criterionId)
      || !/^\d+$/.test(attempt) || !['PASS', 'FAIL', 'UNKNOWN', 'N/A'].includes(verdict)) {
      throw new Error(`acceptance ledger has malformed row ${index + 3}`);
    }
    const row = { criterion: criterionId, attempt: Number(attempt), verdict, proof, actor, reason };
    const criterion = criteria.get(row.criterion);
    const binding = suffix ? { owner: suffix[2] ?? '', inputs: suffix[3] ?? '' } : null;
    if (binding && (contract.version < 4 || digestJson({ row, binding }) !== suffix?.[4])) throw new Error(`${label} has invalid acceptance binding`);
    if (!binding && boundHistory) throw new Error(`${label} has an unbound decision after bound history`);
    boundHistory ||= Boolean(binding);
    const recordedOwner = binding ?? criterion;
    if (!recordedOwner) throw new Error(`${label} names unknown criterion ${row.criterion}`);
    const expected = (attempts.get(row.criterion) || 0) + 1;
    if (row.attempt !== expected) throw new Error(`${label} breaks attempt sequence for ${row.criterion}`);
    attempts.set(row.criterion, row.attempt);
    if (!row.proof) throw new Error(`${label} has empty proof`);
    const problem = actorError(recordedOwner, actor);
    if (problem) throw new Error(`${label}: ${problem}`);
    rows.push({ ...row, binding });
  }
  return rows;
}

/** @param {string} root @param {Contract} contract @param {Unit} unit @param {Journal} journal */
function verifiedInput(root, contract, unit, journal) {
  const { report, bytes } = readVerifiedReport(root, unit.artifact, journal.reports.get(unit.id), unit.reportSections);
  // Retain prose only for the reports that feed named checks, never for legacy runs.
  const needed = contract.quality.criteria.some(c => c.checks && unit.qualityCriteria.includes(c.id));
  return { report, text: needed ? bytes.toString('utf8') : null };
}

/**
 * @param {string} root
 * @param {Contract} contract
 * @param {Criterion} criterion
 * @param {Journal | null} journal
 * @param {Reports} verifiedReports
 * @param {string | null} [contractPath]
 * @returns {{ binding: Binding, complete: boolean, synthesis: Synthesis | null }}
 */
export function acceptanceBinding(root, contract, criterion, journal, verifiedReports = new Map(), contractPath = null) {
  if (!journal || journal.violations.length || !contract.context?.snapshotId
    || journal.events.some((event) => event.op === 'add' && event.runId !== contract.runId)) {
    throw new Error('acceptance requires a valid dispatch journal and context snapshot for this run');
  }
  const units = new Map(contract.units.map((unit) => [unit.id, unit]));
  const direct = contract.units.filter(unit => unit.qualityCriteria.includes(criterion.id));
  const relevant = new Set(direct.map(unit => unit.id));
  for (const id of relevant) for (const dependency of units.get(id)?.dependsOn ?? []) relevant.add(dependency);
  let complete = true;
  const inputs = [...relevant].sort().map((id) => {
    const unit = units.get(id);
    if (!unit) throw new Error(`acceptance depends on unknown unit ${id}`);
    const { artifact, kind, brief, reportSections = [] } = unit;
    if (journal.expected.get(id) !== 'reported') complete = false;
    else if (!verifiedReports.has(id)) {
      verifiedReports.set(id, verifiedInput(root, contract, unit, journal));
    }
    return { id, artifact, kind, brief, ...('decision' in unit ? { decision: unit.decision } : {}),
      scope: [...unit.scope].sort(), sections: [...reportSections].sort(),
      direct: unit.qualityCriteria.includes(criterion.id), dependsOn: [...unit.dependsOn].sort(),
      ...(criterion.checks ? { effort: unit.effort, validates: [...unit.validates].sort(), independentOf: [...unit.independentOf].sort() } : {}),
      report: verifiedReports.get(id)?.report ?? null };
  });
  // Copies of a receipt share verification within a single decision. Never cache across reads.
  const observed = new Map();
  const { context } = contract;
  const { commands } = criterion;
  /** @type {import('./synthesis-lib.mjs').SourceCheck} */
  const validSource = (check, { sourceId, verdict }) => {
    if (!sourceId) return false;
    if (!['command', 'receipt'].includes(criterion.oracle)) return !/^(obs-|RCPT-)/i.test(sourceId);
    if (!contractPath || !commands || !Object.hasOwn(commands, check)) return false;
    const key = JSON.stringify([check, sourceId, verdict]);
    if (!observed.has(key)) observed.set(key, matchesObservation({
      root, contractPath, contract: { ...contract, context }, criterion: { ...criterion, commands }, check, sourceId, verdict,
    }));
    return observed.get(key);
  };
  // Use the same bytes that passed the dispatch digest check. Dependencies bind the
  // decision but only units explicitly assigned to this criterion supply its observations.
  const synthesis = criterion.checks ? synthesize({ ...criterion, checks: criterion.checks }, direct.map(unit => {
    const verified = verifiedReports.get(unit.id);
    return { ...unit, actorId: verified?.report.actorId ?? null, text: verified?.text ?? null };
  }), validSource) : null;
  // Use the whole checked snapshot because free-text oracles cannot prove their source dependencies.
  const binding = { owner: criterion.owner, inputs: digestJson({ criterion, runId: contract.runId, head: contract.head, snapshotId: contract.context.snapshotId, inputs }) };
  return { binding, complete, synthesis };
}

/** @param {Synthesis} synthesis */
export function checkSummary(synthesis) {
  return '[' + synthesis.checks.map(check => `${check.id}=${check.verdict}`).join(' ') + ']';
}

/** @param {ReturnType<typeof acceptanceBinding>} evidence @param {string} verdict */
export function supportsVerdict(evidence, verdict) {
  if (!evidence.synthesis) return evidence.complete || !['PASS', 'N/A'].includes(verdict);
  return verdict === 'UNKNOWN' || (evidence.complete && verdict === evidence.synthesis.verdict);
}

/**
 * @param {AcceptanceRow[]} rows
 * @param {Contract} contract
 * @param {string} root
 * @param {Journal | null} journal
 * @param {Reports} verifiedReports
 * @param {string | null} [contractPath]
 */
export function latestAcceptance(rows, contract, root, journal, verifiedReports = new Map(), contractPath = null) {
  if (contract.version < 4) return new Map(rows.map((row) => [row.criterion, row]));
  const expected = new Map();
  const criteria = new Map(contract.quality.criteria.map((criterion) => [criterion.id, criterion]));
  const latest = new Map();
  for (const row of rows) {
    const criterion = criteria.get(row.criterion);
    if (!criterion || !row.binding) continue;
    if (!expected.has(criterion.id)) {
      try { expected.set(criterion.id, acceptanceBinding(root, contract, criterion, journal, verifiedReports, contractPath)); }
      catch { expected.set(criterion.id, null); }
    }
    const evidence = expected.get(criterion.id);
    if (row.binding.inputs !== evidence?.binding.inputs || row.binding.owner !== criterion.owner) continue;
    if (!supportsVerdict(evidence, row.verdict)
      || (evidence.synthesis && !row.proof.endsWith(checkSummary(evidence.synthesis)))) {
      // A later unsupported decision on the same evidence cannot resurrect an older PASS.
      if (evidence.synthesis) latest.delete(criterion.id);
      continue;
    }
    latest.set(criterion.id, row);
  }
  return latest;
}

/**
 * @param {string} root
 * @param {Contract} contract
 * @param {Journal} journal
 */
export function verifyAcceptanceReports(root, contract, journal) {
  requireDistinctReports(root, contract.units);
  const reports = new Map();
  for (const unit of contract.units) {
    try { reports.set(unit.id, verifiedInput(root, contract, unit, journal)); }
    catch (error) {
      throw new Error(`invalid operative artifact for ${unit.id}: ${error instanceof Error ? error.message : String(error)}`, { cause: error });
    }
  }
  return reports;
}

/**
 * @param {Contract} contract
 * @param {Map<string, AcceptanceRow>} latest
 */
export function acceptanceVerdicts(contract, latest) {
  return contract.quality.criteria.map(({ id }) => {
    const row = latest.get(id);
    const verdict = row?.verdict ?? 'MISSING';
    return { id, verdict, ...(contract.version >= 4 ? { decisionSha256: row ? digestJson(row) : null } : {}) };
  });
}
