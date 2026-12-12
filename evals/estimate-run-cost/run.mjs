#!/usr/bin/env node
// Regression eval for scripts/estimate-run-cost.mjs — pins the PRE-run estimator's three
// honesty contracts:
//
//   a-c. Three comparable prior runs produce a real estimate: a min/median/max dispatch range
//        read from their DISPATCH_LEDGER.md files, a model-class mix resolved through
//        scripts/model-tiers.mjs, and NO caveat block.
//   d-e. One comparable prior run produces the same shape PLUS the loud n<3 caveat. The failure
//        this pins is a lead reading a median off a single observation as a plan.
//   f-g. An empty runs dir and an absent one both print "no prior runs, no estimate" and exit 0.
//        An estimator that failed a run for having no history would make adopting it a risk.
//   h-j. A --skill filter that matches nothing falls back to every run and SAYS so; a run whose
//        ledger half-parses is reported with its unparseable rows; --repo-size is recorded and
//        explicitly not applied, because a ledger records no repo size to regress against.
//   k-l. No token-price math appears anywhere in the output, and a usage error exits 2 while
//        every readable request exits 0.
//   n-p. A run folder whose ledger has no dispatch rows — what `dispatch-ledger.mjs phase`
//        leaves behind when a run opens a phase and dies — is EXCLUDED from the range and
//        named, never counted as a run that cost 0; the n<3 guess caveat fires on the count of
//        runs that yielded rows, not on the count of folders; and a ledger below the walk's
//        depth cap is disclosed rather than dropped behind "no ledger found under this tree".
//   q.   Grammar (a) — the ledger row shape — is declared once in scripts/ledger-grammar.mjs
//        and imported by the writer and both readers, never re-declared.
//   r.   A contract-backed run does not enter historical estimates until its compiler result
//        records PASS. In-progress work is named and counted separately, never learned from.
//
// Fixtures are built in a throwaway tmp tree rather than committed, following
// evals/dispatch-ledger/run.mjs: one of the cases IS an empty directory, which git cannot track.
//
//   node evals/estimate-run-cost/run.mjs   (exit 0 = pass)

import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { join, resolve, dirname, relative } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { receiptSha256 } from '../../scripts/runtime-lib.mjs';
import { sha256 } from '../../scripts/context-index-lib.mjs';
import { tally, trimmed } from '../harness.mjs';
import { checkWorkerOutcomes } from './worker-outcomes.mjs';
import './codex-usage.mjs';
import './delivery-tests.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = resolve(HERE, '..', '..');
const SCRIPT = join(REPO, 'scripts', 'estimate-run-cost.mjs');

const { fails, check } = tally(trimmed(300));

const run = (args) => {
  try {
    const outp = execFileSync(process.execPath, [SCRIPT, ...args], { encoding: 'utf8', timeout: 10000 });
    return { status: 0, stdout: outp, stderr: '' };
  } catch (e) {
    return { status: e.status ?? 1, stdout: e.stdout || '', stderr: e.stderr || '' };
  }
};

const HEADER = '| id | role | brief | expected artifact | status |\n| --- | --- | --- | --- | --- |\n';
// Writes one prior-run folder in the vault's `80 Runs/YYYY-MM-DD slug/` shape.
const seedRun = (root, folder, rows) => {
  const dir = join(root, folder);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'DISPATCH_LEDGER.md'), HEADER + rows.map((r) => `| ${r} |\n`).join(''));
  return dir;
};

const cleanupDirs = [];
try {
  const work = mkdtempSync(join(tmpdir(), 'coh-estimate-'));
  cleanupDirs.push(work);

  // ---- three comparable runs: 2, 4, and 3 dispatches -> min 2, median 3, max 4 ----
  const runs = join(work, 'runs');
  mkdirSync(runs, { recursive: true });
  seedRun(runs, '2026-08-01 ship auth', [
    'D-001 | explorer@claude-sonnet-5 | map auth | AUTH_MAP.md | reported',
    'D-002 | reviewer@claude-opus-5 | review the diff | REVIEW.md | reported',
  ]);
  seedRun(runs, '2026-08-05 ship cache', [
    'D-001 | explorer@claude-sonnet-5 | map the cache layer | MAP.md | reported',
    'D-002 | mech@claude-haiku-4-5-20251001 | rename the config field | diff | reported',
    'D-003 | reviewer@claude-opus-5 | review the diff | REVIEW.md | reported',
    'D-004 | verifier@claude-opus-5 | run the gate chain | RECEIPTS.md | reported',
  ]);
  seedRun(runs, '2026-08-12 ship parser', [
    'D-001 | explorer@claude-sonnet-5 | map the parser | MAP.md | reported',
    'D-002 | reviewer@claude-opus-5 | review the diff | REVIEW.md | reported',
    'D-003 | mech@claude-sonnet-5 | re-sync the vendored copies | diff | reported',
  ]);
  // A fourth run of a different shape, so the --skill filter has something to exclude.
  seedRun(runs, '2026-08-09 bug-hunt payments', [
    'D-001 | tracer@grok-4.6 | trace the race condition | TRACE.md | reported',
    'D-002 | verifier | run the repro | RECEIPTS.md | reported',
  ]);

  const a = run(['--runs', runs, '--skill', 'ship']);
  check('a. three comparable runs exit 0', a.status === 0, a.stdout + a.stderr);
  check('a. the basis names the skill filter and its count',
    /basis: 3 prior run\(s\) whose folder names carry "ship"/.test(a.stdout), a.stdout);
  check('b. the dispatch-count range is min 2, median 3, max 4',
    /dispatch-count range: min 2, median 3, max 4/.test(a.stdout), a.stdout);
  check('b. every comparable run is listed with its own count',
    /2026-08-01 ship auth: 2 dispatch\(es\)/.test(a.stdout)
    && /2026-08-05 ship cache: 4 dispatch\(es\)/.test(a.stdout)
    && /2026-08-12 ship parser: 3 dispatch\(es\)/.test(a.stdout), a.stdout);
  check('b. the non-matching run is excluded', !/bug-hunt payments/.test(a.stdout), a.stdout);
  check('c. the model-class mix resolves rungs with shares',
    /light: 1 \(11\.1%\)/.test(a.stdout) && /mid: 4 \(44\.4%\)/.test(a.stdout) && /strong: 4 \(44\.4%\)/.test(a.stdout), a.stdout);
  check('c. n>=3 prints NO caveat block', !/CAVEAT/.test(a.stdout), a.stdout);

  // ---- one comparable run: same shape, plus the loud n<3 caveat -----------------
  const d = run(['--runs', runs, '--skill', 'bug-hunt']);
  check('d. one comparable run still exits 0', d.status === 0, d.stdout + d.stderr);
  check('d. the range is drawn from that single run', /dispatch-count range: min 2, median 2, max 2/.test(d.stdout), d.stdout);
  check('e. n<3 prints the guess caveat, naming n', /CAVEAT — THIS IS A GUESS, NOT AN ESTIMATE/.test(d.stdout)
    && /Drawn from 1 comparable run\(s\)/.test(d.stdout), d.stdout);
  check('e. an unstamped row is its own class, never folded onto a rung', /unstamped: 1/.test(d.stdout), d.stdout);
  check('e. an id serving several rungs reads `ambiguous`', /ambiguous: 1/.test(d.stdout), d.stdout);

  // ---- empty and absent runs dirs: no estimate, exit 0 -------------------------
  const emptyDir = join(work, 'empty');
  mkdirSync(emptyDir, { recursive: true });
  const f = run(['--runs', emptyDir]);
  check('f. an empty runs dir exits 0', f.status === 0, f.stdout + f.stderr);
  check('f. an empty runs dir says no prior runs, no estimate',
    /no prior runs, no estimate — no DISPATCH_LEDGER\.md found/.test(f.stdout), f.stdout);
  check('f. an empty runs dir prints no range', !/dispatch-count range/.test(f.stdout), f.stdout);

  const g = run(['--runs', join(work, 'does-not-exist')]);
  check('g. an absent runs dir exits 0 (never fails the run it is advising)', g.status === 0, g.stdout + g.stderr);
  check('g. an absent runs dir says no prior runs, no estimate',
    /no prior runs, no estimate — .*does not exist or is not a directory/.test(g.stdout), g.stdout);

  // ---- a --skill filter matching nothing falls back, and says so ---------------
  const h = run(['--runs', runs, '--skill', 'tor-egress-audit']);
  check('h. an unmatched skill filter exits 0', h.status === 0, h.stdout + h.stderr);
  check('h. the fallback is stated in the basis line',
    /basis: all 4 prior run\(s\) — none carry "tor-egress-audit" in their folder name/.test(h.stdout), h.stdout);
  check('h. and repeated as a caveat', /CAVEAT — no prior run folder names "tor-egress-audit"/.test(h.stdout), h.stdout);

  // ---- a half-parsing ledger is reported, not silently counted low -------------
  const broken = join(work, 'broken');
  mkdirSync(broken, { recursive: true });
  seedRun(broken, '2026-08-14 ship widget', ['D-001 | explorer@claude-sonnet-5 | map it | MAP.md | reported']);
  writeFileSync(join(broken, '2026-08-14 ship widget', 'DISPATCH_LEDGER.md'),
    HEADER
    + '| D-001 | explorer@claude-sonnet-5 | map it | MAP.md | reported |\n'
    + '| D-002 | reviewer | too few columns | reported |\n');
  const i = run(['--runs', broken]);
  check('i. a half-parsing ledger exits 0', i.status === 0, i.stdout + i.stderr);
  check('i. its unparseable rows are named beside its count',
    /2026-08-14 ship widget: 1 dispatch\(es\), 1 unparseable row\(s\)/.test(i.stdout), i.stdout);
  check('i. and raise their own caveat', /CAVEAT — 1 comparable run\(s\) carry unparseable ledger rows/.test(i.stdout), i.stdout);

  // ---- --repo-size is recorded, never applied ---------------------------------
  const j = run(['--runs', runs, '--skill', 'ship', '--repo-size', '40']);
  check('j. --repo-size exits 0', j.status === 0, j.stdout + j.stderr);
  check('j. --repo-size is recorded and explicitly NOT applied',
    /--repo-size 40 MB is recorded and NOT applied/.test(j.stdout), j.stdout);
  check('j. the range is unchanged by it', /dispatch-count range: min 2, median 3, max 4/.test(j.stdout), j.stdout);

  // ---- no built-in token-price math -------------------------------------------
  check('k. the output carries no currency or per-token figure', !/[$€£]|per 1M|cost: \d/.test(a.stdout), a.stdout);
  check('k. and requires an explicit dated operator snapshot for price math',
    /Price math runs solely from an explicit dated\s+operator snapshot/.test(a.stdout), a.stdout);

  // ---- --json emits the same numbers ------------------------------------------
  const jsonPath = join(work, 'estimate.json');
  const jr = run(['--runs', runs, '--skill', 'ship', '--json', jsonPath]);
  check('l. --json exits 0 and leaves the prose intact', jr.status === 0 && /dispatch-count range/.test(jr.stdout), jr.stdout + jr.stderr);
  let mj = null;
  try { mj = JSON.parse(readFileSync(jsonPath, 'utf8')); } catch (e) { mj = { parseError: String(e.message) }; }
  check('l. --json parses', mj && !mj.parseError, JSON.stringify(mj));
  check('l. the machine shape carries the same range',
    mj?.estimate?.min === 2 && mj?.estimate?.median === 3 && mj?.estimate?.max === 4, JSON.stringify(mj?.estimate));
  check('l. and the same class mix and counts',
    mj?.comparableRuns === 3 && mj?.priorRuns === 4 && mj?.modelClassMix?.strong === 4, JSON.stringify(mj));
  check('l. a clean n>=3 estimate carries no caveats', Array.isArray(mj?.caveats) && mj.caveats.length === 0, JSON.stringify(mj?.caveats));

  // ---- contract-backed runs become history only after successful finalization -------
  const lifecycle = join(work, 'lifecycle');
  mkdirSync(lifecycle, { recursive: true });
  const completed = seedRun(lifecycle, '2026-08-01 ship completed', [
    'D-001 | explorer@claude-sonnet-5 | map auth | MAP.md | reported',
    'D-002 | reviewer@claude-opus-5 | review auth | REVIEW.md | reported',
  ]);
  writeFileSync(join(completed, 'RUN_CONTRACT.json'), JSON.stringify({ version: 1, runId: 'completed', revision: 2, head: 'abc' }));
  writeFileSync(join(completed, 'RUN_CONTRACT_RESULT.json'), JSON.stringify({ version: 1, runId: 'completed', revision: 2, head: 'abc', status: 'PASS' }));
  const completedV2 = seedRun(lifecycle, '2026-08-03 ship completed-v2', [
    'D-001 | explorer@claude-sonnet-5 | map v2 | MAP.md | reported',
    'D-002 | implementer@claude-sonnet-5 | change v2 | diff | reported',
    'D-003 | reviewer@claude-opus-5 | review v2 | REVIEW.md | reported',
  ]);
  writeFileSync(join(completedV2, 'RUN_CONTRACT.json'), JSON.stringify({ version: 2, runId: 'completed-v2', revision: 1, head: 'v2' }));
  writeFileSync(join(completedV2, 'RUN_CONTRACT_RESULT.json'), JSON.stringify({ version: 1, runId: 'completed-v2', revision: 1, head: 'v2', status: 'PASS' }));
  const live = seedRun(lifecycle, '2026-08-05 ship live', [
    'D-001 | explorer@claude-sonnet-5 | map cache | MAP.md | reported',
    'D-002 | implementer@claude-sonnet-5 | change cache | diff | reported',
    'D-003 | reviewer@claude-opus-5 | review cache | REVIEW.md | reported',
    'D-004 | verifier@claude-opus-5 | run gates | RECEIPTS.md | dispatched',
  ]);
  writeFileSync(join(live, 'RUN_CONTRACT.json'), JSON.stringify({ runId: 'live' }));
  const stale = seedRun(lifecycle, '2026-08-07 ship stale-result', [
    'D-001 | explorer@claude-sonnet-5 | map stale | MAP.md | reported',
    'D-002 | explorer@claude-sonnet-5 | map stale two | MAP2.md | reported',
    'D-003 | explorer@claude-sonnet-5 | map stale three | MAP3.md | reported',
    'D-004 | explorer@claude-sonnet-5 | map stale four | MAP4.md | reported',
    'D-005 | explorer@claude-sonnet-5 | map stale five | MAP5.md | reported',
    'D-006 | explorer@claude-sonnet-5 | map stale six | MAP6.md | reported',
    'D-007 | reviewer@claude-opus-5 | review stale | REVIEW.md | reported',
  ]);
  writeFileSync(join(stale, 'RUN_CONTRACT.json'), JSON.stringify({ version: 1, runId: 'stale', revision: 2, head: 'new' }));
  writeFileSync(join(stale, 'RUN_CONTRACT_RESULT.json'), JSON.stringify({ version: 1, runId: 'stale', revision: 1, head: 'old', status: 'PASS' }));
  seedRun(lifecycle, '2026-08-09 ship legacy', [
    'D-001 | explorer@claude-sonnet-5 | map parser | MAP.md | reported',
    'D-002 | implementer@claude-sonnet-5 | change parser | diff | reported',
    'D-003 | reviewer@claude-opus-5 | review parser | REVIEW.md | reported',
    'D-004 | verifier@claude-opus-5 | run gates | RECEIPTS.md | reported',
  ]);
  const lifecycleJson = join(work, 'lifecycle.json');
  const r = run(['--runs', lifecycle, '--skill', 'ship', '--json', lifecycleJson]);
  let rj = null;
  try { rj = JSON.parse(readFileSync(lifecycleJson, 'utf8')); } catch (e) { rj = { parseError: String(e.message) }; }
  check('r. an in-progress contract run is excluded from the range',
    /dispatch-count range: min 2, median 3, max 4/.test(r.stdout), r.stdout);
  check('r. the in-progress contract run is named in a lifecycle caveat',
    /CAVEAT — 2 contract-backed run\(s\) have no successful final result/.test(r.stdout)
    && /2026-08-05 ship live/.test(r.stdout) && /2026-08-07 ship stale-result/.test(r.stdout), r.stdout);
  check('r. the machine shape separates live contracts from usable history',
    rj?.priorRuns === 5 && rj?.comparableRuns === 5 && rj?.usableRuns === 3
    && rj?.inProgressRuns === 2, JSON.stringify(rj));

  // A PASS header cannot stand in for evidence when the criterion or its report changed.
  const unbound = seedRun(lifecycle, '2026-08-10 ship unbound', [
    'D-001 | reviewer@gpt-6.2-sol | check delivery | REVIEW.md | reported',
  ]);
  const identity = { runId: 'unbound', revision: 1, head: 'a'.repeat(40) };
  writeFileSync(join(unbound, 'RUN_CONTRACT.json'), JSON.stringify({ version: 4, ...identity }));
  writeFileSync(join(unbound, 'RUN_CONTRACT_RESULT.json'), JSON.stringify({ version: 1, ...identity, status: 'PASS' }));
  const unboundRun = run(['--runs', lifecycle, '--skill', 'ship', '--root', work, '--json', lifecycleJson]);
  const unboundSummary = JSON.parse(readFileSync(lifecycleJson, 'utf8'));
  check('r. a version 4 header without a verified result checkpoint stays out of the baseline',
    unboundRun.status === 0 && unboundSummary.usableRuns === 3 && unboundSummary.inProgressRuns === 3,
    unboundRun.stdout);

  // ---- attributed runtime usage and operator-supplied prices -----------------
  const priced = join(work, 'priced'); mkdirSync(priced, { recursive: true });
  const pricedRun = seedRun(priced, '2026-08-20 ship astra', [
    'D-001 | reviewer@gpt-6-astra | refute architecture | REVIEW.md | reported',
  ]);
  const receiptRel = relative(work, join(pricedRun, 'RUN_RUNTIME_RECEIPTS.jsonl')).replace(/\\/g, '/');
  const pricedHead = 'a'.repeat(40);
  const pricedContract = { version: 3, runId: 'priced', revision: 1, head: pricedHead, runtime: { receipts: receiptRel } };
  const pricedContractBytes = Buffer.from(JSON.stringify(pricedContract));
  writeFileSync(join(pricedRun, 'RUN_CONTRACT.json'), pricedContractBytes);
  writeFileSync(join(pricedRun, 'RUN_CONTRACT_RESULT.json'), JSON.stringify({ version: 1, runId: 'priced', revision: 1, head: pricedHead, status: 'PASS' }));
  const binding = { runId: 'priced', contractRevision: 1, contractSha256: sha256(pricedContractBytes), head: pricedHead, snapshotId: '2'.repeat(64), snapshotReceiptSha256: '3'.repeat(64),
    hostCapabilities: { sha256: '4'.repeat(64), states: { promptCaching: 'managed-observable', compaction: 'managed-observable', contextEditing: 'unsupported', hostMemory: 'unsupported', taskBudget: 'unsupported' }, outcomes: { promptCaching: 'available', compaction: 'available', contextEditing: 'durable-fallback', hostMemory: 'durable-fallback', taskBudget: 'durable-fallback' } },
    stablePrefix: { sha256: '5'.repeat(64), bytes: 1, entries: [{ path: 'CLAUDE.md', sha256: '6'.repeat(64), bytes: 1 }] } };
  const emptyRefs = { ledger: null, acceptance: null, handoff: null, bundles: [], artifacts: [] };
  const init = { version: 1, sequence: 1, kind: 'init', recordedAt: '2026-08-20T00:00:00.000Z', previousReceiptSha256: null, binding, references: emptyRefs, observation: null, receiptSha256: null };
  init.receiptSha256 = receiptSha256(init);
  const observation = { observability: 'observed', cacheEvents: ['hit', 'write'], source: 'provider-usage', cacheReadInputTokens: 1_000_000, cacheWriteInputTokens: 1_000_000, inputTokens: 1_000_000, outputTokens: 1_000_000, unitId: 'D-001', model: 'gpt-6-astra', reasoningTokens: 500_000 };
  const observed = { version: 1, sequence: 2, kind: 'observation', recordedAt: '2026-08-20T00:01:00.000Z', previousReceiptSha256: init.receiptSha256, binding, references: emptyRefs, observation, receiptSha256: null };
  observed.receiptSha256 = receiptSha256(observed);
  const tinyObservation = { ...observation, model: 'gpt-6-sol', cacheReadInputTokens: 0, cacheWriteInputTokens: 0, outputTokens: 0, inputTokens: 1, reasoningTokens: 0 };
  const observedTiny = { version: 1, sequence: 3, kind: 'observation', recordedAt: '2026-08-20T00:02:00.000Z', previousReceiptSha256: observed.receiptSha256, binding, references: emptyRefs, observation: tinyObservation, receiptSha256: null };
  observedTiny.receiptSha256 = receiptSha256(observedTiny);
  writeFileSync(join(work, receiptRel), `${JSON.stringify(init)}\n${JSON.stringify(observed)}\n${JSON.stringify(observedTiny)}\n`);
  const prices = join(work, 'prices.json');
  writeFileSync(prices, JSON.stringify({ version: 1, currency: 'USD', effectiveAt: '2026-08-20', perMillionTokens: { 'gpt-6-astra': { input: 10, cacheRead: 1, cacheWrite: 10, output: 50 }, 'gpt-6-sol': { input: 0.1, cacheRead: 0, cacheWrite: 0, output: 0 } } }));
  const pricedJson = join(work, 'priced.json');
  const pricedResult = run(['--runs', priced, '--root', work, '--prices', prices, '--json', pricedJson]);
  const pricedMachine = JSON.parse(readFileSync(pricedJson, 'utf8'));
  check('s. attributed runtime usage is reported by model', pricedResult.status === 0
    && pricedMachine.actualUsage?.models?.['gpt-6-astra']?.reasoning === 500_000, pricedResult.stdout + pricedResult.stderr);
  check('s. dated operator prices expose each charge component and retain the exact subtotal without double-billing reasoning', pricedMachine.actualCost?.attributedObservedSubtotal === 71
    && pricedMachine.actualCost?.scope === 'attributed-runtime-observations-only'
    && pricedMachine.actualCost?.byModel?.['gpt-6-astra'] === 71
    && pricedMachine.actualCost?.byModel?.['gpt-6-sol'] === 0
    && pricedMachine.actualCost?.componentsByModel?.['gpt-6-astra']?.input === 10
    && pricedMachine.actualCost?.componentsByModel?.['gpt-6-astra']?.cacheRead === 1
    && pricedMachine.actualCost?.componentsByModel?.['gpt-6-astra']?.cacheWrite === 10
    && pricedMachine.actualCost?.componentsByModel?.['gpt-6-astra']?.output === 50
    && Math.abs((pricedMachine.actualCost?.componentsByModel?.['gpt-6-sol']?.input ?? 0) - 0.0000001) < 1e-15
    && /not a provider invoice/.test(pricedResult.stdout)
    && /reasoning tokens are reported for control only/.test(pricedResult.stdout), JSON.stringify(pricedMachine.actualCost));
  check('s. a price snapshot without root fails closed', run(['--runs', priced, '--prices', prices]).status === 2);
  check('legacy usage is explicitly incomplete task coverage', pricedMachine.actualUsage?.completeTaskCoverage === 'UNKNOWN'
    && pricedMachine.actualCost?.completeTaskCost === 'UNKNOWN');
  const custom = join(work, 'custom'); mkdirSync(custom);
  const seedBound = (id, recordIds = ['c'.repeat(64)]) => {
    const folder = seedRun(custom, `2026-08-20 ship ${id}`, ['D-001 | reviewer@gpt-6-astra | bounded task | REVIEW.md | reported']);
    const rel = (path) => relative(work, path).replace(/\\/g, '/');
    const receiptPath = join(folder, 'runtime.jsonl');
    const acceptancePath = join(folder, 'custom-acceptance.md');
    const resultPath = join(folder, 'custom-result.json');
    const ledgerPath = join(folder, 'DISPATCH_LEDGER.md');
    const contract = { ...pricedContract, runId: id, runtime: { receipts: rel(receiptPath) },
      units: [{ id: 'D-001', qualityCriteria: ['Q-001'] }], quality: { criteria: [{ id: 'Q-001', owner: 'tool', oracle: 'command', blocking: true }] } };
    const contractBytes = Buffer.from(JSON.stringify(contract));
    writeFileSync(join(folder, 'RUN_CONTRACT.json'), contractBytes);
    writeFileSync(acceptancePath, '| criterion | attempt | verdict | proof | accepted by | reason |\n| --- | --- | --- | --- | --- | --- |\n| Q-001 | 1 | PASS | synthetic check | tool | |\n');
    const result = { version: 1, runId: id, revision: 1, head: pricedHead, status: 'PASS', completedAt: '2026-08-20T00:10:00.000Z',
      criteria: [{ id: 'Q-001', verdict: 'PASS' }], dispatch: { planned: 1, reported: 1 } };
    writeFileSync(resultPath, JSON.stringify(result));
    writeFileSync(join(folder, 'RUN_CONTRACT_RESULT.json'), JSON.stringify(result));
    const bound = { ...binding, runId: id, contractSha256: sha256(contractBytes) };
    const reference = (path) => ({ path: rel(path), sha256: sha256(readFileSync(path)) });
    const references = { ...emptyRefs, result: reference(resultPath), acceptance: reference(acceptancePath),
      ledger: { ...reference(ledgerPath), journalPath: null, journalSha256: null } };
    const linked = { ...observation, linkage: { runId: id, contractRevision: 1, taskId: 'bounded-task', attemptId: 'attempt-one', parentAttemptId: null,
      relation: 'initial', sourceKind: 'operator', recordIds } };
    const events = [{ ...init, binding: bound, receiptSha256: null }, { ...observed, binding: bound, observation: linked },
      { ...observed, binding: bound, observation: linked }, { ...observed, binding: bound, kind: 'checkpoint', observation: null, references }];
    const save = () => {
      events.forEach((event, index) => { event.sequence = index + 1; event.previousReceiptSha256 = index ? events[index - 1].receiptSha256 : null; event.receiptSha256 = receiptSha256(event); });
      writeFileSync(receiptPath, events.map((event) => JSON.stringify(event)).join('\n') + '\n');
    };
    save(); return { events, save, acceptancePath, resultPath, receiptPath, references, folder };
  };
  const boundRun = seedBound('custom-one');
  const customJson = join(work, 'custom.json');
  const estimateCustom = () => {
    const result = run(['--runs', custom, '--root', work, '--prices', prices, '--json', customJson]);
    return { result, machine: JSON.parse(readFileSync(customJson, 'utf8')) };
  };
  let customReadback = estimateCustom();
  check('custom digest-bound result and acceptance paths finalize the run', customReadback.machine.usableRuns === 1, JSON.stringify(customReadback.machine));
  check('linked reimports are unique in cost and remain distinct from legacy usage', customReadback.machine.actualCost?.attributedObservedSubtotal === 71
    && customReadback.machine.actualUsage?.duplicateImports === 1 && customReadback.machine.actualUsage?.linkedObservations === 1
    && customReadback.machine.actualUsage?.legacyObservations === 0, JSON.stringify(customReadback.machine.actualUsage));
  const originalAttempt = boundRun.events[1].observation;
  for (const index of [1, 2]) boundRun.events[index].observation = { ...originalAttempt, model: null };
  boundRun.save();
  const noModel = estimateCustom().machine;
  check('a completed run without model labels counts its usage once without pricing it',
    noModel.actualUsage?.unattributedObservations === 1 && noModel.actualUsage.duplicateImports === 1
    && noModel.actualUsage.linkedObservations === 1 && noModel.actualUsage.runsWithUsage === 0
    && noModel.outcomes?.observed.input === 1_000_000 && Object.keys(noModel.actualUsage.models).length === 0,
    JSON.stringify(noModel.actualUsage));
  for (const index of [1, 2]) boundRun.events[index].observation = originalAttempt;
  const retry = { ...originalAttempt, model: 'gpt-6.2-sol', inputTokens: 100,
    linkage: { ...originalAttempt.linkage, attemptId: 'second-attempt', parentAttemptId: 'attempt-one',
      relation: 'retry', recordIds: ['d'.repeat(64)] } };
  boundRun.events.splice(3, 0, { ...boundRun.events[1], observation: retry });
  boundRun.save();
  const withRetry = estimateCustom().machine.outcomes;
  const attempts = withRetry?.runs?.[0]?.attempts;
  check('attempt accounting joins the verified outcome, preserves retry cost and suppresses duplicate observations',
    withRetry?.verifiedRuns === 1 && attempts?.length === 2 && attempts[0].unit === 'D-001'
    && attempts[0].task === attempts[1].task && attempts[1].relation === 'retry' && attempts[1].parent === 1
    && attempts[1].models['gpt-6.2-sol'].input === 100 && withRetry.observed.input === 1_000_100
    && !JSON.stringify(withRetry).includes('second-attempt'), JSON.stringify(withRetry));
  const terminal = boundRun.events.pop();
  rmSync(join(boundRun.folder, 'RUN_CONTRACT_RESULT.json'));
  boundRun.save();
  const unfinished = estimateCustom().machine;
  check('open work retains observed costs but cannot count as a completed task',
    unfinished.usableRuns === 0 && unfinished.outcomes?.verifiedRuns === 0
    && unfinished.outcomes.observed.input === 1_000_100 && unfinished.outcomes.runs[0].state === 'unverified',
    JSON.stringify(unfinished.outcomes));
  boundRun.events.splice(3, 1, terminal);
  writeFileSync(join(boundRun.folder, 'RUN_CONTRACT_RESULT.json'), readFileSync(boundRun.resultPath));
  boundRun.save();
  const savedResult = readFileSync(boundRun.resultPath); const savedAcceptance = readFileSync(boundRun.acceptancePath);
  writeFileSync(boundRun.resultPath, Buffer.concat([savedResult, Buffer.from('\n')]));
  check('explicit result digest drift refuses the conventional result fallback', estimateCustom().machine.usableRuns === 0);
  writeFileSync(boundRun.resultPath, savedResult);
  writeFileSync(boundRun.acceptancePath, Buffer.concat([savedAcceptance, Buffer.from('\n')]));
  check('explicit acceptance digest drift refuses the conventional result fallback', estimateCustom().machine.usableRuns === 0);
  writeFileSync(boundRun.acceptancePath, savedAcceptance);
  const staleResult = JSON.parse(savedResult); staleResult.revision = 2;
  writeFileSync(boundRun.resultPath, JSON.stringify(staleResult));
  boundRun.references.result.sha256 = sha256(readFileSync(boundRun.resultPath)); boundRun.save();
  check('digest-matching stale result is rejected', estimateCustom().machine.usableRuns === 0);
  writeFileSync(boundRun.resultPath, savedResult); boundRun.references.result.sha256 = sha256(savedResult); boundRun.save();
  writeFileSync(boundRun.acceptancePath, savedAcceptance.toString().replace('| PASS |', '| FAIL |'));
  boundRun.references.acceptance.sha256 = sha256(readFileSync(boundRun.acceptancePath)); boundRun.save();
  check('digest-matching failed acceptance cannot claim successful result', estimateCustom().machine.usableRuns === 0);
  writeFileSync(boundRun.acceptancePath, savedAcceptance); boundRun.references.acceptance.sha256 = sha256(savedAcceptance); boundRun.save();
  boundRun.events.at(-1).receiptSha256 = 'f'.repeat(64);
  writeFileSync(boundRun.receiptPath, boundRun.events.map((event) => JSON.stringify(event)).join('\n') + '\n');
  check('corrupt explicit receipt does not revive conventional finalization', estimateCustom().machine.usableRuns === 0);
  boundRun.save();
  seedBound('custom-two');
  customReadback = estimateCustom();
  check('overlapping record coverage across loaded runs fails attribution closed', customReadback.machine.actualUsage?.runsWithUsage === 0
    && customReadback.machine.actualUsage?.crossRunCoverageConflicts === 1 && customReadback.machine.actualCost?.attributedObservedSubtotal === null,
  JSON.stringify(customReadback.machine.actualUsage));
  const noUsageJson = join(work, 'no-usage-price.json');
  const noUsagePrice = run(['--runs', runs, '--root', work, '--prices', prices, '--json', noUsageJson]);
  const noUsageMachine = JSON.parse(readFileSync(noUsageJson, 'utf8'));
  check('s. missing usage coverage cannot become a numeric zero cost', noUsagePrice.status === 0
    && noUsageMachine.actualCost?.comparableRunCoverageComplete === false
    && noUsageMachine.actualCost?.attributedObservedSubtotal === null, JSON.stringify(noUsageMachine.actualCost));
  const foreign = join(work, 'foreign'); mkdirSync(foreign, { recursive: true });
  const foreignRun = seedRun(foreign, '2026-08-21 ship astra foreign', [
    'D-001 | reviewer@gpt-6-astra | refute architecture | REVIEW.md | reported',
  ]);
  const foreignContract = { version: 3, runId: 'foreign', revision: 1, head: pricedHead, runtime: { receipts: receiptRel } };
  writeFileSync(join(foreignRun, 'RUN_CONTRACT.json'), JSON.stringify(foreignContract));
  writeFileSync(join(foreignRun, 'RUN_CONTRACT_RESULT.json'), JSON.stringify({ version: 1, runId: 'foreign', revision: 1, head: pricedHead, status: 'PASS' }));
  const foreignJson = join(work, 'foreign.json');
  const foreignResult = run(['--runs', foreign, '--root', work, '--prices', prices, '--json', foreignJson]);
  const foreignMachine = JSON.parse(readFileSync(foreignJson, 'utf8'));
  check('s. a valid receipt chain from another contract is not attributed', foreignResult.status === 0
    && foreignMachine.actualUsage?.runsWithUsage === 0
    && foreignMachine.actualCost?.attributedObservedSubtotal === null, JSON.stringify(foreignMachine));
  const absentModelJson = join(work, 'absent-model.json');
  const absentModel = run(['--runs', priced, '--model', 'not-observed', '--json', absentModelJson]);
  const absentModelMachine = JSON.parse(readFileSync(absentModelJson, 'utf8'));
  check('s. an unmatched model filter does not fall back to unrelated runs', absentModel.status === 0
    && absentModelMachine.comparableRuns === 0 && absentModelMachine.modelFilterEmpty === true
    && absentModelMachine.estimate === null && /No model-specific range/.test(absentModel.stdout),
  absentModel.stdout + absentModel.stderr);

  // ---- a zero-row ledger is excluded from the basis, not counted as a 0-cost run ----
  // The fixture is exactly what `dispatch-ledger.mjs phase` writes for a run that opened a
  // phase and died before its first dispatch: header, rule, phase marker, no rows.
  const aborted = join(work, 'aborted-tree');
  mkdirSync(aborted, { recursive: true });
  seedRun(aborted, '2026-08-01 ship auth', [
    'D-001 | explorer@claude-sonnet-5 | map auth | AUTH_MAP.md | reported',
    'D-002 | reviewer@claude-opus-5 | review the diff | REVIEW.md | reported',
  ]);
  seedRun(aborted, '2026-08-05 ship cache', [
    'D-001 | explorer@claude-sonnet-5 | map the cache layer | MAP.md | reported',
    'D-002 | mech@claude-haiku-4-5-20251001 | rename the config field | diff | reported',
    'D-003 | reviewer@claude-opus-5 | review the diff | REVIEW.md | reported',
    'D-004 | verifier@claude-opus-5 | run the gate chain | RECEIPTS.md | reported',
  ]);
  mkdirSync(join(aborted, '2026-08-07 ship aborted'), { recursive: true });
  writeFileSync(join(aborted, '2026-08-07 ship aborted', 'DISPATCH_LEDGER.md'),
    HEADER + '> phase: recon · lead@claude-opus-5\n');

  const abortedJson = join(work, 'aborted.json');
  const n = run(['--runs', aborted, '--json', abortedJson]);
  check('n. a tree carrying an aborted run exits 0', n.status === 0, n.stdout + n.stderr);
  check('n. the zero-row ledger does not pull the range to min 0',
    /dispatch-count range: min 2, median 3, max 4/.test(n.stdout), n.stdout);
  check('n. the zero-row run is not listed as a 0-dispatch comparable run',
    !/2026-08-07 ship aborted: 0 dispatch\(es\)/.test(n.stdout), n.stdout);
  check('n. it is named in its own caveat instead',
    /CAVEAT — 1 run folder\(s\) carry a ledger with no parseable dispatch rows \(an\s+aborted or not-yet-started run, or rows the grammar cannot read\)/.test(n.stdout)
    && /2026-08-07 ship aborted/.test(n.stdout), n.stdout);
  check('o. the n<3 guess caveat fires on the honest count of 2, not the 3 folders',
    /CAVEAT — THIS IS A GUESS, NOT AN ESTIMATE/.test(n.stdout)
    && /Drawn from 2 comparable run\(s\)/.test(n.stdout), n.stdout);
  let nj = null;
  try { nj = JSON.parse(readFileSync(abortedJson, 'utf8')); } catch (e) { nj = { parseError: String(e.message) }; }
  check('o. the machine shape separates usable runs from run folders',
    nj?.usableRuns === 2 && nj?.emptyLedgerRuns === 1 && nj?.comparableRuns === 3, JSON.stringify(nj));
  check('o. and the estimate rests on the usable ones',
    nj?.estimate?.min === 2 && nj?.estimate?.median === 3, JSON.stringify(nj?.estimate));
  check('o. the machine caveat states the observation, not a single diagnosis',
    Array.isArray(nj?.caveats)
    && nj.caveats.some((c) => /run\(s\) carry no parseable dispatch rows — excluded from the range/.test(c))
    && !nj.caveats.some((c) => /recorded no dispatches/.test(c)), JSON.stringify(nj?.caveats));

  // Every comparable ledger empty: no estimate at all, rather than a range of zeroes.
  const allEmpty = join(work, 'all-empty');
  mkdirSync(join(allEmpty, '2026-08-07 ship aborted'), { recursive: true });
  writeFileSync(join(allEmpty, '2026-08-07 ship aborted', 'DISPATCH_LEDGER.md'),
    HEADER + '> phase: recon · lead@claude-opus-5\n');
  const nn = run(['--runs', allEmpty]);
  check('n. a tree of only zero-row ledgers prints no range', !/dispatch-count range/.test(nn.stdout), nn.stdout);
  check('n. and says why', /every comparable ledger parsed to zero dispatch rows/.test(nn.stdout), nn.stdout);

  // ---- the depth cap is disclosed, never silent -------------------------------
  const deep = join(work, 'deep');
  mkdirSync(join(deep, 'a', 'b', 'c', 'd', 'e'), { recursive: true });
  writeFileSync(join(deep, 'a', 'b', 'c', 'd', 'e', 'DISPATCH_LEDGER.md'),
    HEADER + '| D-001 | explorer@claude-sonnet-5 | map it | MAP.md | reported |\n');
  const pcap = run(['--runs', deep]);
  check('p. a tree whose only ledger sits below the cap exits 0', pcap.status === 0, pcap.stdout + pcap.stderr);
  check('p. the not-found message is qualified by the cap, not stated as absolute',
    /no DISPATCH_LEDGER\.md found within 3 levels of this tree/.test(pcap.stdout)
    && !/found under this tree/.test(pcap.stdout), pcap.stdout);
  check('p. and the unsearched directory is named',
    /CAVEAT — the walk stops at 3 levels below --runs/.test(pcap.stdout), pcap.stdout);
  check('p. an unbounded-enough tree still says "under this tree" with no cap caveat',
    /no DISPATCH_LEDGER\.md found under this tree/.test(f.stdout) && !/the walk stops at/.test(f.stdout), f.stdout);

  // ---- grammar (a) has one source, not three copies ---------------------------
  // The row shape was duplicated across the writer and both readers. Each treats a
  // non-matching row as `malformed`, so a drifted copy would undercount dispatches quietly
  // instead of failing. This pins the structural fix: nobody re-declares the pattern.
  const grammarSrc = readFileSync(join(REPO, 'scripts', 'ledger-grammar.mjs'), 'utf8');
  check('q. the shared grammar exports the row pattern and its status set',
    /export const LEDGER_ROW_RE\b/.test(grammarSrc) && /export const LEDGER_STATUSES\b/.test(grammarSrc), grammarSrc.slice(0, 200));
  check('q. and imports nothing, so the argv-dispatching writer can read from it too',
    !/^\s*import\s/m.test(grammarSrc), grammarSrc.slice(0, 200));
  for (const consumer of ['estimate-run-cost.mjs', 'calibration-metrics.mjs', 'dispatch-ledger.mjs']) {
    const src = readFileSync(join(REPO, 'scripts', consumer), 'utf8');
    check(`q. ${consumer} imports the row grammar instead of re-declaring it`,
      /from '\.\/ledger-grammar\.mjs'/.test(src)
      && !/^const\s+(LEDGER_ROW_RE|ROW_RE)\s*=\s*\//m.test(src)
      && !/^const\s+(LEDGER_STATUSES|STATUSES)\s*=\s*\[/m.test(src), consumer);
  }

  checkWorkerOutcomes({ work, script: SCRIPT, binding, init, emptyRefs, observation, check });

  // ---- usage errors fail closed at exit 2 -------------------------------------
  check('m. no --runs exits 2', run([]).status === 2);
  check('m. an unknown flag exits 2', run(['--runs', runs, '--bogus', 'x']).status === 2);
  check('m. a non-numeric --repo-size exits 2', run(['--runs', runs, '--repo-size', 'big']).status === 2);
  check('m. a non-finite --repo-size exits 2 too', run(['--runs', runs, '--repo-size', 'Infinity']).status === 2);
} finally {
  for (const d of cleanupDirs) rmSync(d, { recursive: true, force: true });
}

if (fails.length) {
  console.error(`\nFAIL — ${fails.length} estimate-run-cost regression check(s) failed:`);
  for (const f of fails) console.error('  x ' + f);
  process.exit(1);
}
console.log('\nOK — all estimate-run-cost regression checks passed.');
