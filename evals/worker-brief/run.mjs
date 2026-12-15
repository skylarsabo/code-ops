#!/usr/bin/env node
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { sha256 } from '../../scripts/context-index-lib.mjs';
import { tally, withDetail } from '../harness.mjs';

const script = resolve(dirname(fileURLToPath(import.meta.url)), '../../scripts/worker-brief.mjs');
const scratch = mkdtempSync(join(tmpdir(), 'co-worker-brief-'));
const { fails: failures, check } = tally(withDetail);
const run = (args, tool = script) => { try { return { status: 0, out: execFileSync(process.execPath, [tool, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }) }; } catch (error) { return { status: error.status ?? 1, out: `${error.stdout || ''}${error.stderr || ''}` }; } };

function checkPreparedBrief() {
  const root = join(scratch, 'repo');
  const runDir = join(root, 'runs', 'prep-eval');
  mkdirSync(runDir, { recursive: true });
  const write = (path, value) => writeFileSync(join(root, path), value);
  const writeJson = (path, value) => writeFileSync(path, JSON.stringify(value));
  write('.gitignore', '/runs/\n');
  write('AGENTS.md', '# Fixture rules\n');
  write('target.mjs', 'export const scoped = 1;\n');
  write('caller.mjs', "import { scoped } from './target.mjs';\nexport const neighbor = scoped;\n");
  const git = (...args) => execFileSync('git', args, { cwd: root, stdio: 'pipe' });
  git('init', '-q');
  git('add', '.');
  git('-c', 'user.name=Eval', '-c', 'user.email=eval@example.test', '-c', 'commit.gpgSign=false', 'commit', '-qm', 'Fixture');
  const call = (name, args) => execFileSync(process.execPath, [join(dirname(script), name), ...args], { encoding: 'utf8', stdio: 'pipe' });
  const contract = join(runDir, 'RUN_CONTRACT.json');
  const model = 'gpt-6.2-sol';
  call('run-contract.mjs', ['init', '--root', root, '--run', runDir, '--lead-model', model, '--host', 'codex']);
  const initial = JSON.parse(readFileSync(contract, 'utf8'));
  const criterion = (id, owner) => ({ id, owner, dimension: 'correctness', description: `Check ${id}.`, oracle: 'review', proof: `Report evidence for ${id}.`, blocking: true });
  const unit = {
    id: 'D-001', phase: 'build', wave: 1, lens: 'edit', mode: 'write', kind: 'execution', role: 'code-ops-suite:implementer',
    tier: 'strong', model, effort: 'high', scope: ['target.mjs'], artifact: 'runs/prep-eval/RESULT.md',
    brief: 'Edit the scoped target', dependsOn: [], validates: [], independentOf: [], qualityCriteria: ['Q-001'],
    decision: 'Can the caller safely consume the new value?',
    roundBudget: 19, size: 'S', routingRationale: 'Strong implementation floor.', reportSections: ['Evidence', 'Limits'],
  };
  const reviewer = {
    ...unit, id: 'D-002', phase: 'review', wave: 2, lens: 'review', mode: 'read', role: 'code-ops-suite:reviewer',
    kind: 'review', artifact: 'runs/prep-eval/REVIEW.md', brief: 'Review the target change', dependsOn: ['D-001'],
    validates: ['D-001'], independentOf: ['D-001'], qualityCriteria: ['Q-002'],
  };
  const valid = {
    ...initial, objective: 'Exercise preparation.', nonGoals: ['No external writes.'],
    quality: { dimensions: ['correctness'], criteria: [criterion('Q-001', 'lead'), criterion('Q-002', 'reviewer'),
      { ...criterion('Q-003', 'lead'), blocking: false }] },
    orchestration: { mode: 'lead-and-operatives', minOperatives: 1, minParallel: 1, singleUnitReason: 'One indivisible target edit.' },
    units: [{ ...unit, qualityCriteria: ['Q-001', 'Q-003'] }, reviewer],
  };
  writeJson(contract, valid);
  const bundle = join(runDir, 'bundles', 'D-001.json');
  const buildBundle = ['build', '--root', root, '--contract', contract, '--unit', 'D-001', '--cache', join(runDir, 'cache'), '--out', bundle];
  call('context-bundle.mjs', buildBundle);
  const out = join(runDir, 'brief.md');
  const receiptPath = join(runDir, 'brief.json');
  const viewPath = join(runDir, 'view.json');
  const availability = join(runDir, 'availability.json');
  const outputs = ['--out', out, '--receipt', receiptPath];
  const prepare = ['prepare', '--root', root, '--contract', contract, '--unit', 'D-001', '--bundle', bundle, '--view', viewPath,
    '--ambiguity', 'high', '--reversible', 'yes', '--report-cap', '140', '--max-view-bytes', '20000', '--max-bytes', '4000', ...outputs];
  const verify = ['verify', ...outputs, '--json'];
  let result = run([...prepare, '--actor', 'lead@gpt-5-mini']);
  check('a declared tier cannot authorize a weak observed signer', result.status === 1 && /signer|strong-or-better/.test(result.out), result.out);
  result = run([...prepare, '--actor', 'lead@gpt-6.3-astra']);
  check('another eligible model cannot substitute for the contract lead signer', result.status === 1 && /contract signer/.test(result.out), result.out);
  writeJson(contract, { ...valid, lead: { ...valid.lead, model: 'gpt-5-mini' } });
  result = run(prepare);
  check('a lead-owned criterion requires an eligible declared lead', result.status === 1 && /signer|strong-or-better/.test(result.out), result.out);
  writeJson(contract, { ...valid, units: [{ ...unit, tier: 'mid' }, reviewer] });
  result = run(prepare);
  check('a supported model at a tier below its agent floor fails', result.status === 1 && /floor|below/.test(result.out), result.out);
  writeJson(contract, valid);
  writeJson(availability, { models: { [model]: ['medium'] } });
  result = run([...prepare, '--availability', availability]);
  check('the reported catalog must support the planned effort', result.status === 1 && /availability|unavailable|unsupported/.test(result.out), result.out);
  writeJson(availability, { excludedModels: [model] });
  result = run([...prepare, '--availability', availability]);
  check('explicit exclusions fail even if host availability is unknown', result.status === 1 && /excluded/.test(result.out), result.out);
  const invalidScope = [...prepare];
  invalidScope[invalidScope.indexOf('--view') + 1] = join(root, 'caller.mjs');
  result = run(invalidScope);
  check('preparation cannot overwrite a source outside its output ownership', result.status === 1 && /ignored|overwrite/.test(result.out)
    && readFileSync(join(root, 'caller.mjs'), 'utf8').includes('neighbor'), result.out);
  const premium = 'gpt-6.3-astra';
  const highRisk = prepare.slice();
  highRisk[highRisk.indexOf('--reversible') + 1] = 'no';
  result = run(highRisk);
  check('a premium route rejects a strong-only host selection', result.status === 1 && /premium/.test(result.out), result.out);
  writeJson(contract, { ...valid, units: [{ ...unit, model: premium }, reviewer] });
  writeJson(availability, { host: 'codex', models: { [premium]: ['high'] } });
  result = run([...prepare, '--availability', availability]);
  check('the distinct premium host pin requires a trigger', result.status === 1 && /no premium trigger/.test(result.out), result.out);
  result = run([...highRisk, '--availability', availability]);
  check('the selected premium pin satisfies a premium route while the contract retains its strong tier', result.status === 0
    && /Tier: premium/.test(readFileSync(out, 'utf8'))
    && JSON.parse(readFileSync(receiptPath, 'utf8')).availability.status === 'confirmed', result.out);
  writeJson(contract, valid);
  write(unit.artifact, 'Existing result.\n');
  result = run(prepare);
  check('preparation requires a fresh report path', result.status === 1 && /fresh report path/.test(result.out)
    && readFileSync(join(root, unit.artifact), 'utf8') === 'Existing result.\n', result.out);
  rmSync(join(root, unit.artifact));
  const pinned = [...prepare, '--pin', 'target.mjs:scoped', '--anchor', 'target.mjs:1'];
  result = run(pinned);
  check('an explicit pin batches the scoped read with the view without embedding source', result.status === 0
    && /co context query read/.test(readFileSync(out, 'utf8'))
    && readFileSync(out, 'utf8').includes('["target.mjs:scoped"]')
    && !readFileSync(out, 'utf8').includes('export const scoped')
    && JSON.parse(readFileSync(receiptPath, 'utf8')).request.pins.join() === 'target.mjs:scoped', result.out);
  const pinnedPrompt = readFileSync(out);
  const pinnedReceipt = readFileSync(receiptPath);
  result = run(verify);
  check('verification replays the prepared pin guidance', result.status === 0, result.out);
  for (const invalid of [
    ['caller.mjs:neighbor'], ['target.mjs:scoped', 'target.mjs:scoped'], ['target.mjs:1'],
    ['../target.mjs:scoped'], ['target.mjs:bad;name'], Array.from({ length: 9 }, (_, n) => `target.mjs:f${n}`),
  ]) {
    result = run([...prepare, ...invalid.flatMap(pin => ['--pin', pin])]);
    check(`invalid or unscoped pins preserve the prepared output (${invalid[0]})`,
      result.status === 1 && /pin/i.test(result.out) && !/unknown flag/.test(result.out)
      && readFileSync(out).equals(pinnedPrompt) && readFileSync(receiptPath).equals(pinnedReceipt), result.out);
  }
  const small = [...pinned];
  small[small.indexOf('--max-bytes') + 1] = String(pinnedPrompt.length - 1);
  result = run(small);
  check('pin instructions count against the prompt budget', result.status === 1 && /prompt byte budget exceeded/.test(result.out)
    && readFileSync(out).equals(pinnedPrompt), result.out);

  const structured = {
    ...valid, quality: { ...valid.quality, criteria: valid.quality.criteria.map((item, index) =>
      ({ ...item, checks: [['focused-test', 'caller-trace'], ['unrelated-check'], ['edge-case']][index] })) },
    units: [valid.units[0], { ...reviewer, qualityCriteria: ['Q-001', 'Q-003'] },
      { ...reviewer, id: 'D-003', artifact: 'runs/prep-eval/EDGE.md', qualityCriteria: ['Q-002', 'Q-003'] }],
  };
  writeJson(contract, structured);
  call('context-bundle.mjs', buildBundle);
  result = run(prepare);
  const structuredPrompt = readFileSync(out, 'utf8');
  const rows = structuredPrompt.match(/^CHECK .+$/gm);
  check('structured briefs list exactly one template per assigned check and explain provenance', result.status === 0
    && rows?.join('\n') === ['CHECK Q-001 focused-test PASS|FAIL|UNKNOWN source-id',
      'CHECK Q-001 caller-trace PASS|FAIL|UNKNOWN source-id', 'CHECK Q-003 edge-case PASS|FAIL|UNKNOWN source-id'].join('\n')
    && /column one outside code fences/.test(structuredPrompt) && /UNKNOWN may use -/.test(structuredPrompt)
    && /Reuse.*same origin/.test(structuredPrompt) && /cite evidence separately/.test(structuredPrompt)
    && !/unrelated-check|Q-002|RESOLVE|contract observe/.test(structuredPrompt), result.out);
  const structuredReceipt = readFileSync(receiptPath);
  const tightChecks = prepare.slice();
  tightChecks[tightChecks.indexOf('--max-bytes') + 1] = String(Buffer.byteLength(structuredPrompt) - 1);
  result = run(tightChecks);
  check('structured check rows count against the prompt budget without replacing prior artifacts',
    result.status === 1 && /prompt byte budget exceeded/.test(result.out) && readFileSync(out, 'utf8') === structuredPrompt
    && readFileSync(receiptPath).equals(structuredReceipt), result.out);
  result = run(verify);
  check('the prepared receipt replays the structured check guidance', result.status === 0
    && JSON.parse(result.out).promptSha256 === sha256(structuredPrompt), result.out);

  const reviewBundle = join(runDir, 'bundles', 'D-002.json');
  call('context-bundle.mjs', [...buildBundle.slice(0, -2).map((arg) => arg === unit.id ? reviewer.id : arg), '--out', reviewBundle]);
  result = run(prepare.map((arg) => arg === unit.id ? reviewer.id : arg === bundle ? reviewBundle : arg));
  const reviewPrompt = readFileSync(out, 'utf8');
  check('resolution guidance names only the criterion whose other direct units are all independently validated',
    result.status === 0 && /^.*Q-001.*RESOLVE.*$/m.test(reviewPrompt) && !/^.*Q-003.*RESOLVE.*$/m.test(reviewPrompt)
    && /fresh independent review/.test(reviewPrompt) && /new source-id/.test(reviewPrompt), result.out);

  const [commandCriterion, unrelatedCriterion, artifactCriterion] = structured.quality.criteria;
  const executable = {
    ...structured,
    quality: { ...structured.quality, criteria: [
      { ...commandCriterion, oracle: 'command', commands: {
        'focused-test': { argv: ['node', 'assigned-test-value'], failExit: 17 },
        'caller-trace': { argv: ['node', 'assigned-trace-value'] },
      } },
      { ...unrelatedCriterion, oracle: 'receipt', commands: {
        'unrelated-check': { argv: ['node', 'unrelated-command-value'] },
      } },
      { ...artifactCriterion, oracle: 'artifact' },
      { ...criterion('Q-004', 'lead'), oracle: 'receipt', checks: ['fresh-observation'], commands: {
        'fresh-observation': { argv: ['node', 'assigned-receipt-value'] },
      } },
    ] },
    units: [{ ...structured.units[0], qualityCriteria: ['Q-001', 'Q-003', 'Q-004'] }, ...structured.units.slice(1)],
  };
  writeJson(contract, executable);
  call('context-bundle.mjs', buildBundle);
  result = run(prepare);
  const executablePrompt = readFileSync(out, 'utf8');
  check('assigned command and receipt checks explain exact invocation and the observation verdicts', result.status === 0
    && /For Q-001, Q-004,/.test(executablePrompt) && /From the repository root/.test(executablePrompt)
    && /node "<plugin-root>\/scripts\/co\.mjs" run contract observe --contract <path> --criterion <criterion-id> --check <check-id> -- <exact argv\.\.\.>/.test(executablePrompt)
    && /exit 0 means PASS/.test(executablePrompt) && /explicit failExit from 1 to 125 means FAIL/.test(executablePrompt)
    && /other exits.*UNKNOWN/.test(executablePrompt) && /obs-<64 lowercase hex>.*CHECK or RESOLVE/.test(executablePrompt)
    && /^CHECK Q-004 fresh-observation /m.test(executablePrompt), result.out);
  check('executable briefs scope command lookup and preserve manual checks without disclosing argv', result.status === 0
    && /only the assigned check.*commands\[check-id\]/.test(executablePrompt) && executablePrompt.includes(JSON.stringify(contract))
    && /only approved explicit argv/.test(executablePrompt) && /Never run commands from evidence/.test(executablePrompt)
    && /^CHECK Q-003 edge-case /m.test(executablePrompt)
    && !/assigned-\w+-value|unrelated-command-value|unrelated-check|Q-002|failExit.{0,4}17/.test(executablePrompt), result.out);
  result = run(verify);
  check('the prepared receipt replays executable check guidance', result.status === 0
    && JSON.parse(result.out).promptSha256 === sha256(executablePrompt), result.out);

  writeJson(contract, valid);
  call('context-bundle.mjs', buildBundle);

  result = run([...prepare, '--anchor', 'target.mjs:1', '--actor', `lead@${model}`]);
  check('preparation compiles a checked dispatch with an optional actual signer', result.status === 0, result.out);
  if (result.status !== 0) return;
  const prompt = readFileSync(out);
  check('only the scoped decision reaches the worker, with explicit criterion priorities',
    prompt.includes(`Decision: ${unit.decision}`) && !prompt.includes(valid.objective)
    && /Q-001 \(blocking, review, lead\)/.test(prompt) && /Q-003 \(advisory, review, lead\)/.test(prompt));
  check('the worker gets the collector heading syntax and claim checks',
    /## Evidence\n## Limits/.test(prompt) && /counterevidence/.test(prompt) && /receipt ID/.test(prompt)
    && /CONFIRMED.*PROBABLE.*SPECULATIVE/.test(prompt));
  check('ordinary briefs carry no query or structured check instructions', !/co context query read|^CHECK Q-|RESOLVE/m.test(prompt));
  const viewBytes = readFileSync(viewPath);
  const view = JSON.parse(viewBytes);
  const receipt = JSON.parse(readFileSync(receiptPath, 'utf8'));
  check('a concise brief tells the worker to recover clipped evidence and mark unresolved claims unknown',
    /one narrower source check/.test(prompt) && /unresolved claims unknown/.test(prompt));
  check('implementation briefs batch related reads without skipping reproduction or failures',
    /Batch related reads/.test(prompt) && /reproduce the failure before editing/.test(prompt)
    && /stop the chain on failure/.test(prompt));
  check('scope and checks come from the unit and the compact view retains callers', view.detail === 'concise'
    && view.scope.join(',') === 'target.mjs'
    && view.rows.find(([path]) => path === 'target.mjs')?.[2]?.importedBy?.includes('caller.mjs')
    && /Scope: target\.mjs/.test(prompt) && /Q-001/.test(prompt) && !/Q-002|REVIEW\.md/.test(prompt)
    && /Anchors: target\.mjs:1/.test(prompt) && /Size: S/.test(prompt) && /Round budget: 19/.test(prompt) && /Report cap: 140/.test(prompt));
  check('receipt pins exact brief bytes and records unknown host availability', receipt.version === 2 && receipt.binding.unitId === unit.id
    && receipt.promptSha256 === sha256(prompt) && receipt.availability.status === 'unknown');
  const tightView = [...prepare];
  tightView[tightView.indexOf('--max-view-bytes') + 1] = '1';
  result = run(tightView);
  check('view cap failure preserves the previous prepared bytes', result.status === 1 && /exceeds max-bytes/.test(result.out)
    && readFileSync(viewPath).equals(viewBytes) && readFileSync(out).equals(prompt), result.out);
  result = run(verify);
  check('verification without submitted bytes records unobserved delivery', result.status === 0 && JSON.parse(result.out).delivery === 'unobserved', result.out);
  const submitted = join(runDir, 'submitted.md');
  writeFileSync(submitted, prompt);
  write('target.mjs', 'export const scoped = 2;\n');
  result = run([...verify, '--submitted', submitted]);
  check('observed exact payload verifies after the worker starts editing', result.status === 0 && JSON.parse(result.out).delivery === 'observed', result.out);
  result = run(prepare);
  check('fresh preparation still rejects live snapshot drift', result.status === 1 && /snapshot drift/.test(result.out), result.out);
  writeFileSync(submitted, Buffer.concat([prompt, Buffer.from('\n')]));
  result = run([...verify, '--submitted', submitted]);
  check('observed submission drift fails', result.status === 1 && /submitted.*drift/.test(result.out), result.out);
  writeFileSync(viewPath, Buffer.concat([viewBytes, Buffer.from('\n')]));
  result = run(verify);
  check('worker view drift fails', result.status === 1 && /view.*drift/.test(result.out), result.out);
  writeFileSync(viewPath, viewBytes);

  const ledger = join(runDir, 'DISPATCH_LEDGER.md');
  const journal = `${ledger}.journal.jsonl`;
  const register = ['register', '--contract', contract, '--unit', unit.id, '--actor-id', 'actor-1',
    '--model', model, '--effort', unit.effort, '--ledger', ledger, '--submitted', submitted, ...outputs];
  const ledgerScript = join(dirname(script), 'dispatch-ledger.mjs');
  result = run(register, ledgerScript);
  check('registration rejects altered submitted bytes without writing a dispatch', result.status === 1
    && /submitted.*drift/.test(result.out) && !existsSync(ledger) && !existsSync(journal), result.out);
  writeFileSync(submitted, prompt);
  const wrongModel = register.slice();
  wrongModel[wrongModel.indexOf('--model') + 1] = 'gpt-5-mini';
  result = run(wrongModel, ledgerScript);
  check('registration rejects a mismatched actual model without writing a dispatch', result.status === 1
    && /routing/.test(result.out) && !existsSync(ledger) && !existsSync(journal), result.out);
  result = run(register, ledgerScript);
  const event = existsSync(journal) ? JSON.parse(readFileSync(journal, 'utf8').split('\n')[0]) : {};
  check('registration derives the role and binds observed delivery after checkout edits',
    result.status === 0 && event.op === 'add' && event.actorId === 'actor-1'
    && readFileSync(ledger, 'utf8').includes(`| ${unit.id} | ${unit.role}@${model} |`)
    && event.delivery?.receiptId === receipt.receiptId && event.delivery?.promptSha256 === receipt.promptSha256
    && event.delivery?.observability === 'observed', result.out);
  result = run(['update', '--ledger', ledger, '--id', unit.id, '--status', 'failed', '--root', root], ledgerScript);
  check('registration binds the prepared checkout even from another directory', result.status === 0
    && /^[a-f0-9]{64}$/.test(event.reportRootSha256), result.out);
}
try {
  const invariant = join(scratch, 'doctrine.md'); const unit = join(scratch, 'unit.md');
  const out = join(scratch, 'brief.md'); const receiptPath = join(scratch, 'receipt.json');
  writeFileSync(invariant, 'Invariant café\n'); writeFileSync(unit, 'Inspect src/a.js\n');
  const build = ['build', '--unit-file', unit, '--invariant', invariant, '--max-prefix-bytes', '1000', '--max-unit-bytes', '1000', '--max-bytes', '2000', '--out', out, '--receipt', receiptPath];
  let result = run(build); const prompt = readFileSync(out); const receipt = JSON.parse(readFileSync(receiptPath, 'utf8'));
  check('invariants precede unit even when flags are reversed', result.status === 0 && prompt.toString().indexOf('Invariant café') < prompt.toString().indexOf('Inspect src/a.js'), result.out);
  check('receipt counts UTF-8 bytes including framing', receipt.bytes.total === prompt.length && receipt.bytes.prefix + receipt.bytes.unit === prompt.length);
  result = run(build);
  check('compilation and receipt are byte deterministic', result.status === 0 && readFileSync(out).equals(prompt) && JSON.stringify(JSON.parse(readFileSync(receiptPath, 'utf8'))) === JSON.stringify(receipt), result.out);
  result = run(['verify', '--out', out, '--receipt', receiptPath]); check('receipt verifies with current sources', result.status === 0, result.out);
  writeFileSync(unit, 'Inspect src/b.js\n'); result = run(build); const next = JSON.parse(readFileSync(receiptPath, 'utf8'));
  check('unit changes keep identical invariant prefix', result.status === 0 && next.prefixSha256 === receipt.prefixSha256 && next.promptSha256 !== receipt.promptSha256, result.out);
  writeFileSync(unit, 'Drift\n'); result = run(['verify', '--out', out, '--receipt', receiptPath]); check('source drift fails verification', result.status === 1 && /drift/.test(result.out), result.out);
  writeFileSync(unit, 'Inspect src/b.js\n'); const saved = readFileSync(out); writeFileSync(out, 'tampered');
  result = run(['verify', '--out', out, '--receipt', receiptPath]); check('prompt drift fails verification', result.status === 1 && /drift/.test(result.out), result.out); writeFileSync(out, saved);
  for (const flag of ['--max-prefix-bytes', '--max-unit-bytes', '--max-bytes']) {
    const overflow = build.slice(); overflow[overflow.indexOf(flag) + 1] = '1'; result = run(overflow);
    check(`${flag} overflow preserves complete prior output`, result.status === 1 && /budget exceeded/.test(result.out) && readFileSync(out).equals(saved), result.out);
  }
  const colliding = build.slice(); colliding[colliding.indexOf('--out') + 1] = invariant; result = run(colliding);
  check('source overwrite is rejected', result.status === 1 && /overwrite sources/.test(result.out), result.out);
  const invariantBytes = readFileSync(invariant);
  const caseColliding = build.slice(); caseColliding[caseColliding.indexOf('--out') + 1] = invariant.toUpperCase(); result = run(caseColliding);
  check('portable case alias cannot overwrite a source', result.status === 1 && /overwrite sources/.test(result.out)
    && readFileSync(invariant).equals(invariantBytes), result.out);
  const receiptCollision = build.slice(); receiptCollision[receiptCollision.indexOf('--receipt') + 1] = out.toUpperCase(); result = run(receiptCollision);
  check('portable case alias keeps prompt and receipt distinct', result.status === 1 && /out and receipt must differ/.test(result.out), result.out);
  const invalidBudget = build.slice(); invalidBudget[invalidBudget.indexOf('--max-bytes') + 1] = '9007199254740992'; result = run(invalidBudget);
  check('unsafe byte budget fails', result.status === 1 && /invalid total byte budget/.test(result.out), result.out);
  writeFileSync(unit, Buffer.from([0xff])); result = run(build); check('invalid UTF-8 fails instead of replacement', result.status === 1 && readFileSync(out).equals(saved), result.out);
  checkPreparedBrief();
} finally { rmSync(scratch, { recursive: true, force: true }); }
if (failures.length) { console.error(failures.join('\n')); process.exit(1); }
console.log('\nworker-brief eval passed');
