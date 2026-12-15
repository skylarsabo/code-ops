// @ts-check
import assert from 'node:assert/strict';
import test from 'node:test';
import { isResolver, synthesize } from '../../scripts/synthesis-lib.mjs';

/** @typedef {Parameters<typeof synthesize>[1][number]} Unit */
const criterion = { id: 'Q-001', checks: ['coverage'] };

/** @param {string} id @param {string | null} text @param {Partial<Unit>} [overrides] @returns {Unit} */
function unit(id, text, overrides = {}) {
  return {
    id, text, kind: 'judgment', effort: 'medium', actorId: id,
    validates: [], independentOf: [], dependsOn: [], ...overrides,
  };
}

/** @param {string} text @param {Partial<Unit>} [overrides] */
function review(text, overrides = {}) {
  const targets = ['D-001', 'D-002'];
  return unit('D-003', text, {
    kind: 'review', effort: 'high', validates: targets, independentOf: targets, dependsOn: targets,
    ...overrides,
  });
}

const first = unit('D-001', 'CHECK Q-001 coverage PASS receipt:abcd');
const second = unit('D-002', 'CHECK Q-001 coverage FAIL query.second');

test('an audit invalidates every copy of an expired source and leaves unrelated failures intact', () => {
  const audited = { ...criterion, checks: ['flush', 'purge'], staleSources: ['expired'] };
  const copies = ['D-001', 'D-002'].map(id => unit(id, 'CHECK Q-001 flush FAIL expired\nCHECK Q-001 purge FAIL current'));
  const partial = synthesize(audited, copies);
  assert.equal(partial.verdict, 'FAIL');
  assert.deepEqual(partial.checks.map(c => c.verdict), ['UNKNOWN', 'FAIL']);
  assert.equal(partial.checks[0]?.issue, 'stale-source');
  assert.equal(synthesize({ ...audited, staleSources: ['expired', 'current'] }, copies).verdict, 'UNKNOWN');
  const resolver = review('RESOLVE Q-001 coverage PASS expired');
  assert.equal(synthesize({ ...criterion, staleSources: ['expired'] }, [first, second, resolver]).verdict, 'UNKNOWN');
});

test('stale originals and resolutions cannot decide a check in either direction', () => {
  for (const verdict of ['PASS', 'FAIL']) {
    const stale = 'CHECK Q-001 coverage ' + verdict + ' old';
    const copies = [unit('D-001', stale), unit('D-002', stale)];
    const dispute = [first, second, review('RESOLVE Q-001 coverage ' + verdict + ' old')];
    for (const reports of [copies, dispute]) {
      const result = synthesize(criterion, reports, (_, row) => row.sourceId !== 'old');
      assert.equal(result.verdict, 'UNKNOWN');
      assert.equal(onlyCheck(result).issue, 'unverified-observation');
    }
  }
});

test('escalate only the disputed check after collecting all assigned rows', () => {
  const result = synthesize(criterion, [first, second]);
  assert.deepEqual(onlyCheck(result).escalation, {
    kind: 'review', effort: 'high', validates: ['D-001', 'D-002'],
  });
  for (const extra of [unit('D-003', null), review('RESOLVE Q-001 coverage FAIL receipt:rerun')]) {
    assert.equal(onlyCheck(synthesize(criterion, [first, second, extra])).escalation, null);
  }
});

/** @param {ReturnType<typeof synthesize>} result */
function onlyCheck(result) {
  assert.equal(result.checks.length, 1);
  const [check] = result.checks;
  assert.ok(check);
  return check;
}

test('synthesis counts an origin once and returns row references without prose', () => {
  const copy = unit('D-002', 'Sensitive report prose\r\nCHECK Q-002 unrelated FAIL other\r\nCHECK Q-001 coverage PASS receipt:abcd');
  const result = synthesize(criterion, [first, copy]);
  const check = onlyCheck(result);
  assert.equal(result.verdict, 'PASS');
  assert.equal(check.issue, null);
  assert.equal(check.uniqueSourceCount, 1);
  assert.deepEqual(check.evidence.map(({ unitId, line, sourceId }) => [unitId, line, sourceId]), [
    ['D-001', 1, 'receipt:abcd'], ['D-002', 3, 'receipt:abcd'],
  ]);
  assert.doesNotMatch(JSON.stringify(result), /Sensitive|unrelated/);
});

test('synthesis ignores rows inside fences matched by marker and length', () => {
  const report = [
    '````markdown', '~~~', '```', 'CHECK Q-001 coverage FAIL ignored', '````',
    '   ~~~', 'CHECK Q-001 coverage FAIL ignored', '   ~~~~', '    CHECK Q-001 coverage FAIL ignored',
    'CHECK Q-001 coverage PASS receipt:abcd',
  ].join('\n');
  const result = synthesize(criterion, [unit('D-001', report)]);
  assert.equal(result.verdict, 'PASS');
  assert.deepEqual(onlyCheck(result).evidence.map(({ line }) => line), [10]);
});

test('synthesis distinguishes absent reports, absent rows, and an explicit UNKNOWN', () => {
  const result = synthesize(criterion, [
    second, unit('D-003', null, { actorId: null }), unit('D-004', '## Evidence'),
    unit('D-005', 'CHECK Q-001 coverage UNKNOWN -'),
  ]);
  assert.equal(result.verdict, 'UNKNOWN');
  const check = onlyCheck(result);
  assert.equal(check.uniqueSourceCount, 1);
  assert.deepEqual(check.gaps.map(({ issue, unitId }) => [issue, unitId]), [
    ['missing-report', 'D-003'], ['missing-row', 'D-004'], ['unknown-verdict', 'D-005'],
  ]);
  assert.ok(check.gaps.every(({ next }) => next.length));
  assert.equal(onlyCheck(synthesize(criterion, [])).issue, 'no-assigned-units');
});

test('nested examples and indented claims cannot establish a verdict', () => {
  const nested = '- Example:\n\n    ~~~text\n  CHECK Q-001 coverage PASS sample\n  ~~~';
  for (const text of [nested, nested + '\n\n~~~\nCHECK Q-001 coverage PASS sample\n~~~',
    '  CHECK Q-001 coverage PASS sample', first.text + '\n  CHECK Q-001 coverage FAIL other']) {
    assert.equal(synthesize(criterion, [unit('D-001', text)]).verdict, 'UNKNOWN');
  }
});

test('a malformed row with an identifiable criterion leaves other criteria independent', () => {
  const report = unit('D-001', 'CHECK Q-001 coverage PASS\nCHECK Q-002 coverage PASS query');
  assert.equal(synthesize(criterion, [report]).verdict, 'UNKNOWN');
  assert.equal(synthesize({ ...criterion, id: 'Q-002' }, [report]).verdict, 'PASS');
});

test('comments and raw examples never count as checked evidence', () => {
  for (const prose of ['A literal `<!--` marker', 'Escape \\<pre> when quoting it.']) {
    assert.equal(synthesize(criterion, [unit('D-001', prose + '\n' + first.text)]).verdict, 'PASS');
  }
  for (const [start, end] of [['<!--', '-->'], ['<PRE class="example">', '</pre>'], ['<code>', '</code>'],
    ['Analysis prose <!--', '-->'], ['<!--closed--> <!--', '-->'], ['<!--\n--> notes <pre>', '</pre>']]) {
    const example = [start, first.text, end].join('\n');
    assert.equal(synthesize(criterion, [unit('D-001', example)]).verdict, 'UNKNOWN');
    assert.equal(synthesize(criterion, [unit('D-001', example + '\n' + second.text)]).verdict, 'FAIL');
  }
});

test('synthesis keeps malformed, undeclared, and duplicate rows from passing', () => {
  for (const [extra, issue] of [
    ['CHECK Q-001 coverage PASS -', 'malformed-row'],
    ['CHECK Q-001 coverage PASS invalid/source', 'malformed-row'],
    ['CHECK Q-001 coverage PASS receipt:abcd appended-prose', 'malformed-row'],
    ['CHECK Q-001 typo PASS receipt:abcd', 'undeclared-check'],
    ['CHECK Q-001 coverage PASS receipt:abcd', 'duplicate-row'],
  ]) {
    const result = synthesize(criterion, [unit('D-001', `${first.text}\n${extra}`)]);
    assert.equal(result.verdict, 'UNKNOWN', extra);
    const check = onlyCheck(result);
    assert.equal(check.issue, issue, extra);
    assert.equal(check.gaps[0]?.line, 2);
  }
});

test('synthesis does not let one check hide another and aggregates decisive failure', () => {
  const checks = { ...criterion, checks: ['coverage', 'latency'] };
  const report = unit('D-001', 'CHECK Q-001 coverage FAIL probe\nCHECK Q-001 latency UNKNOWN -');
  const result = synthesize(checks, [report]);
  assert.equal(result.verdict, 'FAIL');
  assert.deepEqual(result.checks.map(({ id, verdict }) => [id, verdict]), [['coverage', 'FAIL'], ['latency', 'UNKNOWN']]);
  assert.equal(onlyCheck(synthesize(criterion, [first, second])).issue, 'conflicting-verdicts');
});

test('synthesis uses a decisive independent resolution after original conflict or uncertainty', () => {
  const passed = review('RESOLVE Q-001 coverage PASS independent-query');
  assert.equal(isResolver(passed, [first, second]), true);
  const resolved = synthesize(criterion, [first, second, passed]);
  assert.equal(resolved.verdict, 'PASS');
  const check = onlyCheck(resolved);
  assert.deepEqual(check.gaps, []);
  assert.equal(check.uniqueSourceCount, 3);
  const unknown = unit('D-002', 'CHECK Q-001 coverage UNKNOWN -');
  const failed = review('RESOLVE Q-001 coverage FAIL independent-query');
  assert.equal(synthesize(criterion, [first, unknown, failed]).verdict, 'FAIL');
});

test('synthesis rejects weak, incomplete, same-actor, or copied-source resolutions', () => {
  const row = 'RESOLVE Q-001 coverage PASS independent-query';
  for (const resolver of [
    review(row, { kind: 'judgment' }), review(row, { effort: 'medium' }),
    review(row, { validates: ['D-001'] }), review(row, { independentOf: ['D-001'] }),
    review(row, { dependsOn: ['D-001'] }), review(row, { actorId: first.actorId }),
    review(row, { actorId: null }), review('RESOLVE Q-001 coverage PASS receipt:abcd'),
  ]) {
    const result = synthesize(criterion, [first, second, resolver]);
    assert.equal(result.verdict, 'UNKNOWN');
    assert.equal(onlyCheck(result).issue, 'ineligible-resolution');
  }
});

test('a resolution cannot reverse unanimous decisive original evidence', () => {
  const original = unit('D-002', 'CHECK Q-001 coverage PASS query.second');
  const agreeing = review('RESOLVE Q-001 coverage PASS independent-query');
  assert.equal(synthesize(criterion, [first, original, agreeing]).verdict, 'PASS');
  const reversing = review('RESOLVE Q-001 coverage FAIL independent-query');
  const result = synthesize(criterion, [first, original, reversing]);
  assert.equal(result.verdict, 'UNKNOWN');
  assert.equal(onlyCheck(result).issue, 'unsupported-reversal');
});

test('synthesis rejects resolution without complete usable originals or with a competing resolution', () => {
  const row = 'RESOLVE Q-001 coverage PASS independent-query';
  const resolver = review(row);
  const empty = unit('D-002', null, { actorId: null });
  assert.equal(onlyCheck(synthesize(criterion, [first, empty, resolver])).issue, 'missing-report');
  const missing = unit('D-002', 'CHECK Q-002 coverage FAIL unrelated');
  assert.equal(onlyCheck(synthesize(criterion, [first, missing, resolver])).issue, 'missing-row');
  const malformed = unit('D-002', 'CHECK Q-001 coverage UNKNOWN wrong/source');
  assert.equal(onlyCheck(synthesize(criterion, [first, malformed, resolver])).issue, 'malformed-row');
  assert.equal(onlyCheck(synthesize(criterion, [resolver])).issue, 'no-original-evidence');
  const competing = unit('D-004', 'RESOLVE Q-001 coverage FAIL another-query', { kind: 'refutation', effort: 'high' });
  assert.ok(onlyCheck(synthesize(criterion, [first, second, resolver, competing])).gaps
    .some(({ issue }) => issue === 'multiple-resolutions'));
});
