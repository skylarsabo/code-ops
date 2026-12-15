// @ts-check

/** @typedef {'PASS' | 'FAIL' | 'UNKNOWN'} Verdict */
/** @typedef {{id: string, checks: string[], staleSources?: string[]}} Criterion */
/** @typedef {{kind: string, effort: string, validates: string[], independentOf: string[], dependsOn: string[]}} Resolver */
/** @typedef {Resolver & {id: string, actorId: string | null, text: string | null}} Unit */
/** @typedef {{unitId: string, line: number, kind: 'CHECK' | 'RESOLVE', verdict: Verdict, sourceId: string | null}} Evidence */
/** @typedef {{issue: string, next: string, unitId?: string, line?: number}} Gap */

export const CHECK_ID_RE = /^[a-z][a-z0-9-]{0,47}$/;
export const SOURCE_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,79}$/;
const VERDICTS = new Set(['PASS', 'FAIL', 'UNKNOWN']);

/** @param {Resolver} unit @param {{id: string}[]} others */
export function isResolver(unit, others) {
  return (unit.kind === 'review' || unit.kind === 'refutation') && unit.effort === 'high'
    && others.length > 0 && others.every(({ id }) => unit.validates.includes(id)
      && unit.independentOf.includes(id) && unit.dependsOn.includes(id));
}

// Follow raw spans across prose and adjacent blocks, even when they start mid-line.
/** @param {string} line @param {string} end */
function pendingRawEnd(line, end) {
  const open = /\\.|\x60+|<!--|<(pre|code|script|style|textarea)(?=[\s>]|$)/gi;
  const lower = line.toLowerCase();
  for (;;) {
    if (end) {
      const close = lower.indexOf(end, open.lastIndex);
      if (close < 0) return end;
      open.lastIndex = close + end.length;
    }
    const next = open.exec(line);
    if (!next) return '';
    end = '';
    if (next[0].startsWith('\\')) continue;
    if (next[0].startsWith('`')) {
      const close = line.indexOf(next[0], open.lastIndex);
      if (close >= 0) open.lastIndex = close + next[0].length;
      continue;
    }
    end = next[1] ? '</' + next[1].toLowerCase() + '>' : '-->';
  }
}

/** @param {Criterion} criterion @param {Unit} unit */
function parseReport(criterion, unit) {
  /** @type {Map<string, Evidence[]>} */
  const rows = new Map();
  /** @type {{checkId?: string, gap: Gap}[]} */
  const problems = [];
  const lines = (unit.text ?? '').replace(/^\uFEFF/, '').split(/\r\n?|\n/);
  let fence = '';
  let rawEnd = '';
  for (const [index, line] of lines.entries()) {
    if (rawEnd) {
      rawEnd = pendingRawEnd(line, rawEnd);
      continue;
    }
    // A list item can indent its opening fence farther than its contents.
    const [, marker = '', tail = ''] = /^[ \t]*(`{3,}|~{3,})(.*)$/.exec(line) ?? [];
    if (fence) {
      if (marker.startsWith(fence) && /^[ \t]*$/.test(tail)) fence = '';
      continue;
    }
    if (marker && (marker[0] === '~' || !tail.includes('`'))) { fence = marker; continue; }
    // Never credit sample rows hidden in comments or raw example blocks.
    rawEnd = pendingRawEnd(line, '');
    // Require top-level rows. A partially indented claim cannot override a real row.
    if (!/^ {0,3}(?:CHECK|RESOLVE)(?:[ \t]|$)/.test(line)) continue;
    const tokens = line.trim().split(/[ \t]+/);
    const [kind = '', criterionId = '', checkId = '', verdict = '', sourceId = ''] = tokens;
    const lineNumber = index + 1;
    const validSource = SOURCE_ID_RE.test(sourceId) || (verdict === 'UNKNOWN' && sourceId === '-');
    const identified = /^Q-[0-9]{3,}$/.test(criterionId);
    if (identified && criterionId !== criterion.id) continue;
    const validRow = !line.startsWith(' ') && tokens.length === 5 && identified && CHECK_ID_RE.test(checkId)
      && VERDICTS.has(verdict) && validSource && (kind === 'CHECK' || verdict !== 'UNKNOWN');
    const declared = criterionId === criterion.id && criterion.checks.includes(checkId);
    if (!validRow || !declared) {
      problems.push({
        checkId: declared ? checkId : undefined,
        gap: {
          issue: validRow ? 'undeclared-check' : 'malformed-row', unitId: unit.id, line: lineNumber,
          next: `Correct or remove the evidence row in ${unit.id} at line ${lineNumber}.`,
        },
      });
      continue;
    }
    const row = /** @type {Evidence} */ ({
      unitId: unit.id, line: lineNumber, kind, verdict, sourceId: sourceId === '-' ? null : sourceId,
    });
    const checkRows = rows.get(checkId) ?? [];
    checkRows.push(row);
    rows.set(checkId, checkRows);
  }
  return { unit, rows, problems };
}

/**
 * @param {Evidence} resolution
 * @param {Evidence[]} originals
 * @param {Unit[]} units
 */
function resolutionGap(resolution, originals, units) {
  const { unitId, line, sourceId, verdict } = resolution;
  const unit = units.find(({ id }) => id === unitId);
  const others = units.filter(({ id }) => id !== unitId);
  let requirement;
  if (!unit || !isResolver(unit, others)) requirement = 'a high-effort review or refutation linked to every other assigned unit';
  else if (!unit.actorId || others.some(({ actorId }) => !actorId || actorId === unit.actorId)) requirement = 'an actor distinct from all other assigned actors';
  else if (originals.some((row) => row.sourceId === sourceId)) requirement = 'a source distinct from the original evidence';
  if (requirement) return { issue: 'ineligible-resolution', unitId, line, next: `Obtain ${requirement} to resolve the check.` };
  const originalVerdicts = new Set(originals.map((row) => row.verdict));
  if (originalVerdicts.size === 1 && !originalVerdicts.has('UNKNOWN') && !originalVerdicts.has(verdict)) {
    return {
      issue: 'unsupported-reversal', unitId, line,
      next: 'Obtain original CHECK evidence that disputes the unanimous verdict or replan the check.',
    };
  }
  return null;
}

/** @typedef {(check: string, row: Evidence) => boolean} SourceCheck */
/** @param {string} id @param {ReturnType<typeof parseReport>[]} reports @param {Unit[]} units
 * @param {Set<string>} stale @param {SourceCheck | undefined} validSource */
function reconcileCheck(id, reports, units, stale, validSource) {
  /** @type {Evidence[]} */
  const evidence = [];
  /** @type {Gap[]} */
  const gaps = [];
  for (const { unit, rows, problems } of reports) {
    const checkRows = rows.get(id) ?? [];
    evidence.push(...checkRows);
    gaps.push(...problems.filter(({ checkId }) => !checkId || checkId === id).map(({ gap }) => gap));
    if (unit.text === null) {
      gaps.push({ issue: 'missing-report', unitId: unit.id, next: `Obtain the completed report from ${unit.id}.` });
    } else if (!checkRows.length) {
      gaps.push({ issue: 'missing-row', unitId: unit.id, next: `Obtain a valid ${id} row from ${unit.id}.` });
    } else if (checkRows[1]) {
      gaps.push({ issue: 'duplicate-row', unitId: unit.id, line: checkRows[1].line, next: `Keep exactly one ${id} row in ${unit.id}.` });
    }
  }
  if (!units.length) gaps.push({ issue: 'no-assigned-units', next: `Assign a unit to report ${id}.` });
  for (const row of evidence) {
    if (row.sourceId && stale.has(row.sourceId)) {
      gaps.push({ issue: 'stale-source', unitId: row.unitId, line: row.line,
        next: 'Replace the expired source with fresh evidence through the dispatch lifecycle.' });
    } else if (row.verdict !== 'UNKNOWN' && validSource && !validSource(id, row)) {
      gaps.push({ issue: 'unverified-observation', unitId: row.unitId, line: row.line,
        next: 'Record a current observation for this exact check and replace the stale report through the dispatch lifecycle.' });
    }
  }
  const originals = evidence.filter(({ kind }) => kind === 'CHECK');
  const resolutions = evidence.filter(({ kind }) => kind === 'RESOLVE');
  if (!originals.length && resolutions.length) gaps.push({ issue: 'no-original-evidence', next: `Obtain original CHECK evidence for ${id}.` });
  if (resolutions.length > 1) gaps.push({ issue: 'multiple-resolutions', next: `Obtain a single independent resolution for ${id}.` });
  for (const resolution of resolutions) {
    const gap = resolutionGap(resolution, originals, units);
    if (gap) gaps.push(gap);
  }

  const resolution = gaps.length === 0 ? resolutions[0] : undefined;
  const decisive = new Set(originals.filter(({ verdict }) => verdict !== 'UNKNOWN').map(({ verdict }) => verdict));
  if (!resolution && decisive.size > 1) {
    gaps.push({ issue: 'conflicting-verdicts', next: `Obtain an independent resolution of the conflicting ${id} verdicts.` });
  }
  if (!resolution) {
    for (const row of originals.filter(({ verdict }) => verdict === 'UNKNOWN')) {
      gaps.push({ issue: 'unknown-verdict', unitId: row.unitId, line: row.line, next: `Obtain decisive evidence for ${id} from ${row.unitId} or an independent resolver.` });
    }
  }
  // A missing observation calls for collection first. Escalate only a fully
  // reported disagreement, never a missing row or an already resolved dispute.
  const conflict = gaps.some(gap => gap.issue === 'conflicting-verdicts')
    && gaps.every(gap => ['conflicting-verdicts', 'unknown-verdict'].includes(gap.issue));
  return {
    id,
    verdict: resolution?.verdict ?? (gaps.length ? 'UNKNOWN' : originals[0]?.verdict ?? 'UNKNOWN'),
    issue: gaps[0]?.issue ?? null,
    evidence,
    uniqueSourceCount: new Set(evidence.map(({ sourceId }) => sourceId).filter(Boolean)).size,
    next: gaps[0]?.next ?? null,
    escalation: conflict ? { kind: 'review', effort: 'high', validates: units.map(unit => unit.id) } : null,
    gaps,
  };
}

/** @param {Criterion} criterion @param {Unit[]} units @param {SourceCheck} [validSource] */
export function synthesize(criterion, units, validSource) {
  const reports = units.map((unit) => parseReport(criterion, unit));
  const stale = new Set(criterion.staleSources);
  const checks = criterion.checks.map((id) => reconcileCheck(id, reports, units, stale, validSource));
  /** @type {Verdict} */
  const verdict = checks.some((check) => check.verdict === 'FAIL') ? 'FAIL'
    : checks.length && checks.every((check) => check.verdict === 'PASS') ? 'PASS' : 'UNKNOWN';
  return { verdict, checks };
}
