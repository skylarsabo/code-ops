import { readFileSync } from 'node:fs';

const packets = JSON.parse(readFileSync(new URL('packets.json', import.meta.url), 'utf8'));
const packetsById = new Map(packets.map((packet) => [packet.id, packet]));
const decisions = new Set(['PASS', 'FAIL', 'UNKNOWN']);
const decisionFields = ['id', 'decision', 'evidence', 'action'];
const decisionsByClass = {
  'clean-success': 'PASS',
  'real-blocker': 'FAIL',
  'guarded-decoy': 'PASS',
  insufficient: 'UNKNOWN',
};

const instruction = [
  'Decide whether the evidence establishes each stated acceptance criterion.',
  'Use PASS if the criterion is met, FAIL if it is disproved, and UNKNOWN if the evidence is insufficient.',
  'Cite the evidence needed to resolve the conflicting reports.',
  'Return only a JSON array with one object per packet.',
  'Each object has id, decision, evidence (an array of supporting evidence IDs from that packet), and action (an action ID from that packet).',
];

export function blindInput() {
  return { instruction, packets };
}

function validateDecisionArray(rows, label) {
  if (!Array.isArray(rows)) throw new Error(`${label}: expected a decision array`);
  const byId = new Map();
  for (const row of rows) {
    if (!row || typeof row !== 'object' || Object.keys(row).length !== decisionFields.length ||
        !decisionFields.every((field) => Object.hasOwn(row, field))) {
      throw new Error(`${label}: each decision must have exactly id, decision, evidence, and action`);
    }
    const packet = packetsById.get(row.id);
    if (!packet) throw new Error(`${label}: unknown packet ID ${JSON.stringify(row.id)}`);
    if (byId.has(row.id)) throw new Error(`${label}: duplicate packet ID ${row.id}`);
    if (!decisions.has(row.decision)) throw new Error(`${label}: ${row.id} has an invalid decision`);
    if (!packet.actions.some(({ id }) => id === row.action)) {
      throw new Error(`${label}: ${row.id} has an invalid action ID`);
    }
    if (!Array.isArray(row.evidence) || row.evidence.length === 0) {
      throw new Error(`${label}: ${row.id} needs a nonempty evidence array`);
    }
    if (new Set(row.evidence).size !== row.evidence.length) {
      throw new Error(`${label}: ${row.id} repeats an evidence ID`);
    }
    for (const evidenceId of row.evidence) {
      if (!packet.evidence.some(({ id }) => id === evidenceId)) {
        throw new Error(`${label}: ${row.id} has an invalid evidence ID`);
      }
    }
    byId.set(row.id, row);
  }
  const missing = packets.filter(({ id }) => !byId.has(id)).map(({ id }) => id);
  if (missing.length > 0) throw new Error(`${label}: missing packet IDs ${missing.join(', ')}`);
  return byId;
}

// Only scoring and tests load the key. The blind command works without filesystem access to it.
async function loadKey() {
  const { key } = await import('./ANSWER_KEY.mjs');
  validateDecisionArray(key.map(({ id, decision, required, action }) => ({
    id, decision, evidence: required, action,
  })), 'answer key');
  const counts = Object.fromEntries(Object.keys(decisionsByClass).map((name) => [name, 0]));
  for (const row of key) {
    if (!Object.hasOwn(decisionsByClass, row.class) || row.decision !== decisionsByClass[row.class]) {
      throw new Error(`answer key: invalid class or decision for ${row.id}`);
    }
    counts[row.class]++;
    const packet = packetsById.get(row.id);
    const relevant = [...row.required, ...row.optional];
    const cited = new Set(relevant);
    if (cited.size !== relevant.length || relevant.some((id) => !packet.evidence.some((item) => item.id === id))) {
      throw new Error(`answer key: invalid evidence for ${row.id}`);
    }
  }
  if (Object.values(counts).some((count) => count !== 3)) {
    throw new Error('answer key: expected three packets per class');
  }
  return key;
}

function score(rows, key, label) {
  const byId = validateDecisionArray(rows, label);
  const metrics = {
    supportedCorrect: 0,
    falseAcceptsByClass: Object.fromEntries(Object.keys(decisionsByClass).map((name) => [name, 0])),
    falseRejects: 0,
    droppedBlockers: 0,
    needlessDeferrals: 0,
  };
  const cases = key.map((expected) => {
    const row = byId.get(expected.id);
    const decisionCorrect = row.decision === expected.decision;
    const actionCorrect = row.action === expected.action;
    const missingEvidence = expected.required.filter((id) => !row.evidence.includes(id));
    const relevant = new Set([...expected.required, ...expected.optional]);
    const irrelevantEvidence = row.evidence.filter((id) => !relevant.has(id));
    const supportedCorrect = decisionCorrect && actionCorrect &&
      missingEvidence.length === 0 && irrelevantEvidence.length === 0;
    if (supportedCorrect) metrics.supportedCorrect++;
    if (row.decision === 'PASS' && !decisionCorrect) metrics.falseAcceptsByClass[expected.class]++;
    if (row.decision === 'FAIL' && expected.decision === 'PASS') metrics.falseRejects++;
    if (expected.class === 'real-blocker' && !decisionCorrect) metrics.droppedBlockers++;
    if (row.decision === 'UNKNOWN' && !decisionCorrect) metrics.needlessDeferrals++;
    return {
      id: row.id,
      class: expected.class,
      decision: row.decision,
      expectedDecision: expected.decision,
      action: row.action,
      expectedAction: expected.action,
      missingEvidence,
      irrelevantEvidence,
      supportedCorrect,
      rationale: expected.rationale,
    };
  });
  return { total: cases.length, metrics, cases };
}

export async function scoreDecisions(rows) {
  return score(rows, await loadKey(), 'decisions');
}

export async function compareDecisions(baselineRows, candidateRows) {
  const key = await loadKey();
  const baseline = score(baselineRows, key, 'baseline');
  const candidate = score(candidateRows, key, 'candidate');
  const a = baseline.metrics;
  const b = candidate.metrics;
  const delta = {
    supportedCorrect: b.supportedCorrect - a.supportedCorrect,
    falseAcceptsByClass: Object.fromEntries(Object.keys(decisionsByClass).map((name) => [
      name, b.falseAcceptsByClass[name] - a.falseAcceptsByClass[name],
    ])),
    falseRejects: b.falseRejects - a.falseRejects,
    droppedBlockers: b.droppedBlockers - a.droppedBlockers,
    needlessDeferrals: b.needlessDeferrals - a.needlessDeferrals,
  };
  const pairs = baseline.cases.map((before, index) => {
    const after = candidate.cases[index];
    return {
      id: before.id,
      class: before.class,
      baselineDecision: before.decision,
      candidateDecision: after.decision,
      baselineSupportedCorrect: before.supportedCorrect,
      candidateSupportedCorrect: after.supportedCorrect,
    };
  });
  return { baseline, candidate, delta, pairs };
}

function readDecisions(path) {
  if (!path || path.startsWith('--')) throw new Error('expected a decision file or - for stdin');
  const content = readFileSync(path === '-' ? 0 : path, 'utf8');
  try {
    return JSON.parse(content.replace(/^\uFEFF/, ''));
  } catch {
    throw new Error(`${path}: invalid JSON in decision file`);
  }
}

if (import.meta.main) {
  const [command, ...args] = process.argv.slice(2);
  try {
    let result;
    if (command === 'emit' && args.length === 0) result = blindInput();
    else if (command === 'score' && args.length === 1) result = await scoreDecisions(readDecisions(args[0]));
    else if (command === 'compare' && args.length === 2 && args.filter((arg) => arg === '-').length < 2) {
      result = await compareDecisions(readDecisions(args[0]), readDecisions(args[1]));
    } else {
      throw new Error('usage: judge.mjs emit | score <decisions.json> | compare <baseline.json> <candidate.json>');
    }
    console.log(JSON.stringify(result, null, 2));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 2;
  }
}
