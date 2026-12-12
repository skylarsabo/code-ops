#!/usr/bin/env node
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { sha256 } from '../../scripts/context-index-lib.mjs';
import { tally, withDetail } from '../harness.mjs';

const repo = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const snapshotScript = join(repo, 'scripts', 'context-snapshot.mjs');
const bundleScript = join(repo, 'scripts', 'context-bundle.mjs');
const outer = mkdtempSync(join(tmpdir(), 'coh-bundle-'));
const root = join(outer, 'repo');
const runDir = join(root, 'run');
const cache = join(outer, 'cache');
const { fails: failures, check } = tally(withDetail);
const run = (script, args) => { try { return { status: 0, out: execFileSync(process.execPath, [script, ...args], { encoding: 'utf8' }) }; } catch (error) { return { status: error.status ?? 1, out: `${error.stdout || ''}${error.stderr || ''}` }; } };
try {
  mkdirSync(join(root, 'src'), { recursive: true }); mkdirSync(join(root, 'other')); mkdirSync(runDir); mkdirSync(join(root, 'docs', 'atlas', 'sections'), { recursive: true });
  writeFileSync(join(root, '.gitignore'), 'run/\n');
  writeFileSync(join(root, 'src', 'a.js'), "import { b } from './b.js';\nexport function a() {\n  return b;\n}\n");
  writeFileSync(join(root, 'src', 'b.js'), 'export const b = 1;\n'); writeFileSync(join(root, 'other', 'c.js'), 'export const c = 2;\n');
  const hidden = 'other/hidden.js';
  const hiddenDefinitions = Array.from({ length: 12 }, (_, i) => `export const neighboringDefinition${i} = ${i};`);
  writeFileSync(join(root, hidden), [
    "import { a } from '../src/a.js';",
    'export function invokeScoped() {', '  return a();', '}',
    ...hiddenDefinitions, '',
  ].join('\n'));
  execFileSync('git', ['init', '-q'], { cwd: root }); execFileSync('git', ['config', 'user.email', 'eval@example.test'], { cwd: root }); execFileSync('git', ['config', 'user.name', 'Eval'], { cwd: root }); execFileSync('git', ['add', '.'], { cwd: root }); execFileSync('git', ['commit', '-qm', 'initial'], { cwd: root }); const initialHead = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim();
  writeFileSync(join(root, 'docs', 'atlas', 'sections', 'source.md'), 'fresh atlas excerpt\n'); writeFileSync(join(root, 'docs', 'atlas', 'MANIFEST.json'), JSON.stringify({ version: 1, sections: [{ slug: 'source', file: 'sections/source.md', scope: ['src/a.js'], verifiedAt: initialHead }] })); execFileSync('git', ['add', 'docs'], { cwd: root }); execFileSync('git', ['commit', '-qm', 'atlas'], { cwd: root });
  const snapshotPath = join(runDir, 'CONTEXT_SNAPSHOT.json'); let result = run(snapshotScript, ['prepare', '--root', root, '--out', snapshotPath, '--cache', cache, '--atlas', 'docs/atlas']);
  check('snapshot prepares', result.status === 0, result.out); const snapshot = JSON.parse(readFileSync(snapshotPath, 'utf8'));
  const base = {
    version: 2, revision: 1, runId: 'bundle-eval', head: snapshot.head, objective: 'Evaluate bounded context bundles.', nonGoals: ['No implementation.'],
    lead: { model: 'gpt-5.6-sol', tier: 'frontier', effort: 'high' }, quality: { dimensions: ['correctness'], criteria: [{ id: 'Q-001', dimension: 'correctness', description: 'Bundle is scoped.', oracle: 'command', proof: 'Eval passes.', blocking: true, owner: 'tool' }] },
    budget: { maxDispatches: 1, maxParallel: 1, maxRetriesPerUnit: 1 }, sharedContext: ['README.md'], replanOn: ['scope-change', 'new-dependency', 'failed-dispatch', 'quality-gate-failure', 'context-drift'],
    context: { snapshot: 'CONTEXT_SNAPSHOT.json', snapshotId: snapshot.snapshotId, bundleDir: 'bundles', untrackedPolicy: 'metadata', maxBundleBytes: 20000, maxAtlasExcerptBytes: 1000 },
    units: [{ id: 'D-001', phase: 'test', wave: 1, lens: 'scope', mode: 'read', role: 'explorer', kind: 'breadth', model: 'gpt-5.6-terra', tier: 'strong', effort: 'medium', brief: 'Inspect scoped imports', scope: ['src/a.js'], artifact: 'reports/D-001.md', dependsOn: [], qualityCriteria: ['Q-001'] }],
  };
  const contractPath = join(runDir, 'RUN_CONTRACT.json'); writeFileSync(contractPath, `${JSON.stringify(base, null, 2)}\n`);
  const out = join(runDir, 'bundles', 'D-001.json'); result = run(bundleScript, ['build', '--root', root, '--contract', contractPath, '--unit', 'D-001', '--cache', cache, '--out', out]);
  const bundle = existsSync(out) ? JSON.parse(readFileSync(out, 'utf8')) : null;
  check('bundle includes scope and direct dependency only', result.status === 0 && bundle.context.files.some((file) => file.path === 'src/a.js') && bundle.context.files.some((file) => file.path === 'src/b.js') && !bundle.context.files.some((file) => file.path === 'other/c.js'), result.out);
  check('bundle actualBytes equals its final serialized byte length', bundle.actualBytes === Buffer.byteLength(readFileSync(out)), JSON.stringify({ actualBytes: bundle.actualBytes }));
  check('fresh atlas output includes a bounded excerpt', bundle.context.atlas[0]?.verdict === 'FRESH' && bundle.context.atlas[0]?.excerpt === 'fresh atlas excerpt\n', JSON.stringify(bundle.context.atlas));
  const viewPath = join(runDir, 'bundles', 'D-001.view.json');
  const viewArgs = ['view', '--root', root, '--contract', contractPath, '--unit', 'D-001', '--bundle', out, '--out', viewPath, '--max-bytes', '20000'];
  result = run(bundleScript, viewArgs);
  const viewBytes = readFileSync(viewPath); const view = JSON.parse(viewBytes);
  const restoredFiles = view.rows.filter((row) => row[1] !== null).map(([path, metadata]) => ({ path, ...metadata }));
  const restoredGraph = Object.fromEntries(view.rows.filter((row) => row[2] !== null).map(([path, , edges]) => [path, edges]));
  check('compact view preserves all metadata, edges and completeness', result.status === 0 && JSON.stringify(restoredFiles) === JSON.stringify(bundle.context.files)
    && JSON.stringify(restoredGraph) === JSON.stringify(bundle.context.importGraph) && JSON.stringify(view.completeness) === JSON.stringify(bundle.completeness)
    && JSON.stringify(view.context.atlas) === JSON.stringify(bundle.context.atlas) && view.canonical.bundleId === bundle.bundleId, result.out);
  check(`compact view reduces fixture bytes (${viewBytes.length} vs ${readFileSync(out).length})`, viewBytes.length < readFileSync(out).length);
  result = run(bundleScript, viewArgs);
  check('compact view repeats byte identically', result.status === 0 && readFileSync(viewPath).equals(viewBytes), result.out);
  const conciseArgs = [...viewArgs, '--detail', 'concise'];
  result = run(bundleScript, conciseArgs);
  const conciseBytes = readFileSync(viewPath);
  const concise = JSON.parse(conciseBytes);
  const scopedRow = concise.rows?.find(([path]) => path === 'src/a.js');
  const hiddenRow = concise.rows?.find(([path]) => path === hidden);
  const { definitions: hiddenSymbols, ...hiddenMetadata } = view.rows.find(([path]) => path === hidden)[1];
  const callerResult = execFileSync(process.execPath, [join(repo, 'scripts', 'context-query.mjs'), 'callers', 'src/a.js:a', '--root', root, '--json'],
    { cwd: root, encoding: 'utf8', env: { ...process.env, CODE_OPS_INDEX_DIR: join(outer, 'symbol-index') } });
  check('concise view points to a caller outside its scope and the canonical file retains its symbols', result.status === 0
    && JSON.parse(callerResult).callers.some(({ file, from, how }) => file === hidden && from === 'invokeScoped' && how === 'import')
    && scopedRow?.[2]?.importedBy?.includes(hidden) && hiddenRow?.[2]?.imports?.includes('src/a.js')
    && hiddenSymbols.some(({ name }) => name === 'invokeScoped') && JSON.stringify(hiddenRow?.[1]) === JSON.stringify(hiddenMetadata)
    && concise.canonical.path === out && concise.canonical.sha256 === sha256(readFileSync(out)), result.out);
  const { rows: fullRows, ...fullFields } = view;
  const { detail, omittedDetails, rows: conciseRows, ...conciseFields } = concise;
  const projectedRows = fullRows.map(([path, metadata, edges]) => {
    if (path === 'src/a.js' || metadata === null) return [path, metadata, edges];
    const { definitions, ...remaining } = metadata;
    return [path, remaining, edges];
  });
  check(`concise view names the omitted definitions and reduces bytes (${conciseBytes.length} vs ${viewBytes.length})`,
    detail === 'concise' && omittedDetails?.includes('adjacent file definitions') && conciseBytes.length < viewBytes.length
    && JSON.stringify(conciseRows) === JSON.stringify(projectedRows) && JSON.stringify(conciseFields) === JSON.stringify(fullFields), result.out);
  result = run(bundleScript, [...conciseArgs, '--sections', 'context']);
  check('concise view respects required sections without overwriting prior output', result.status === 1
    && /omitted by --sections/.test(result.out) && readFileSync(viewPath).equals(conciseBytes), result.out);
  const tightViewArgs = [...viewArgs.slice(0, -1), String(conciseBytes.length - 1)];
  result = run(bundleScript, [...tightViewArgs, '--detail', 'concise']);
  check('concise view enforces the byte ceiling without overwriting prior output', result.status === 1
    && /exceeds max-bytes/.test(result.out) && readFileSync(viewPath).equals(conciseBytes), result.out);
  result = run(bundleScript, [...viewArgs, '--detail', 'full']);
  check('explicit full view matches the default bytes', result.status === 0 && readFileSync(viewPath).equals(viewBytes), result.out);
  const selectedViewPath = join(runDir, 'bundles', 'D-001.selected.json');
  result = run(bundleScript, [...viewArgs.slice(0, -4), '--out', selectedViewPath, '--max-bytes', '20000', '--sections', 'context', '--require-sections', 'binding,completeness,context']);
  check('default contract rejects omitting required worker rows', result.status === 1 && /omitted by --sections/.test(result.out) && !existsSync(selectedViewPath), result.out);
  base.context.requiredViewSections = ['context']; writeFileSync(contractPath, `${JSON.stringify(base, null, 2)}\n`);
  result = run(bundleScript, [...viewArgs.slice(0, -4), '--out', selectedViewPath, '--max-bytes', '20000', '--sections', 'context', '--require-sections', 'binding,completeness,context']);
  const selectedView = JSON.parse(readFileSync(selectedViewPath, 'utf8'));
  check('contract opt-in permits rows-only omission while preserving mandatory identity', result.status === 0
    && selectedView.binding?.unitId === 'D-001' && selectedView.completeness?.repositoryIndex === 'EXACT-SNAPSHOT'
    && selectedView.context && !('rows' in selectedView) && selectedView.omittedSections?.join(',') === 'rows', result.out);
  result = run(bundleScript, [...viewArgs.slice(0, -4), '--out', selectedViewPath, '--max-bytes', '20000', '--require-sections', 'binding,completeness']);
  const requiredDefaultBytes = readFileSync(selectedViewPath); const requiredDefaultView = JSON.parse(requiredDefaultBytes);
  check('CLI requirements retain both default payloads and unique required metadata', result.status === 0
    && requiredDefaultView.rows && requiredDefaultView.context
    && requiredDefaultView.requiredSections?.filter((section) => section === 'binding').length === 1
    && requiredDefaultView.requiredSections?.filter((section) => section === 'completeness').length === 1, result.out);
  result = run(bundleScript, [...viewArgs.slice(0, -4), '--out', selectedViewPath, '--max-bytes', '20000', '--sections', 'rows', '--require-sections', 'rows']);
  check('CLI cannot override contract-required context before overwriting output', result.status === 1 && /omitted by --sections/.test(result.out)
    && readFileSync(selectedViewPath).equals(requiredDefaultBytes), result.out);
  result = run(bundleScript, [...viewArgs.slice(0, -4), '--out', selectedViewPath, '--max-bytes', '20000', '--sections', 'unknown']);
  check('selected view rejects invalid sections before overwriting output', result.status === 1 && /unsupported section/.test(result.out)
    && readFileSync(selectedViewPath).equals(requiredDefaultBytes), result.out);
  const bundleBytes = readFileSync(out); const caseAliasViewArgs = viewArgs.slice();
  caseAliasViewArgs[caseAliasViewArgs.indexOf('--out') + 1] = out.toUpperCase();
  result = run(bundleScript, caseAliasViewArgs);
  check('compact view portable alias cannot overwrite a binding input', result.status === 1
    && /must not overwrite/.test(result.out) && readFileSync(out).equals(bundleBytes), result.out);
  const oversizedViewArgs = viewArgs.slice(); oversizedViewArgs[oversizedViewArgs.length - 1] = '1';
  result = run(bundleScript, oversizedViewArgs);
  check('compact view overflow preserves previous output', result.status === 1 && /exceeds max-bytes/.test(result.out) && readFileSync(viewPath).equals(viewBytes), result.out);
  const tamperedBundle = { ...bundle, status: 'OTHER' }; writeFileSync(out, JSON.stringify(tamperedBundle));
  result = run(bundleScript, conciseArgs);
  check('concise view requires canonical verification', result.status === 1 && /not READY/.test(result.out)
    && readFileSync(viewPath).equals(viewBytes), result.out);
  writeFileSync(out, `${JSON.stringify(bundle, null, 2)}\n`);
  base.context.maxAtlasExcerptBytes = 1; writeFileSync(contractPath, `${JSON.stringify(base, null, 2)}\n`); result = run(bundleScript, ['build', '--root', root, '--contract', contractPath, '--unit', 'D-001', '--cache', cache, '--out', out]); const overflowAtlas = JSON.parse(readFileSync(out, 'utf8')); check('fresh atlas excerpt respects its independent budget', result.status === 0 && overflowAtlas.context.atlas[0]?.verdict === 'FRESH' && overflowAtlas.context.atlas[0]?.excerpt === null, result.out); base.context.maxAtlasExcerptBytes = 1000; writeFileSync(contractPath, `${JSON.stringify(base, null, 2)}\n`);
  result = run(bundleScript, viewArgs); const omittedView = JSON.parse(readFileSync(viewPath, 'utf8'));
  check('compact view retains explicit atlas omission reasons', result.status === 0 && omittedView.context.atlas[0]?.excerpt === null && omittedView.context.atlas[0]?.omitted === overflowAtlas.context.atlas[0]?.omitted, result.out);
  const previousPath = join(runDir, 'PREVIOUS_SNAPSHOT.json'); writeFileSync(previousPath, JSON.stringify(snapshot)); const deltaPath = join(runDir, 'CONTEXT_DELTA.json'); result = run(snapshotScript, ['delta', '--from', previousPath, '--to', snapshotPath, '--out', deltaPath]); const forged = JSON.parse(readFileSync(deltaPath, 'utf8')); forged.payload = 'must-not-pass'; writeFileSync(deltaPath, JSON.stringify(forged)); result = run(bundleScript, ['build', '--root', root, '--contract', contractPath, '--unit', 'D-001', '--cache', cache, '--out', out, '--previous', previousPath, '--delta', deltaPath]); check('schema-valid forged delta fails closed', result.status === 1 && /delta does not match/.test(result.out), result.out);
  result = run(snapshotScript, ['delta', '--from', previousPath, '--to', snapshotPath, '--out', deltaPath]); result = run(bundleScript, ['build', '--root', root, '--contract', contractPath, '--unit', 'D-001', '--cache', cache, '--out', out, '--previous', previousPath, '--delta', deltaPath]); const deltaBundle = JSON.parse(readFileSync(out, 'utf8')); check('bound delta emits no arbitrary records outside scope', result.status === 0 && deltaBundle.context.delta.relevant.length === 0 && !JSON.stringify(deltaBundle.context.delta).includes('payload'), result.out);
  const forgedReceipt = { ...snapshot, state: { ...snapshot.state, staged: [{ status: 'A', path: 'src/a.js' }] } }; const forgedBoundDelta = JSON.parse(readFileSync(deltaPath, 'utf8')); forgedBoundDelta.changed.staged = forgedReceipt.state.staged; writeFileSync(snapshotPath, JSON.stringify(forgedReceipt)); writeFileSync(deltaPath, JSON.stringify(forgedBoundDelta)); result = run(bundleScript, ['build', '--root', root, '--contract', contractPath, '--unit', 'D-001', '--cache', cache, '--out', out, '--previous', previousPath, '--delta', deltaPath]); check('tampered receipt state cannot authorize fabricated delta', result.status === 1 && /self-inconsistent/.test(result.out), result.out); writeFileSync(snapshotPath, JSON.stringify(snapshot));
  result = run(bundleScript, ['verify', '--root', root, '--contract', contractPath, '--unit', 'D-001', '--bundle', out]); check('bundle verifies against contract', result.status === 0, result.out);
  base.units[0].scope = ['missing']; writeFileSync(contractPath, `${JSON.stringify(base, null, 2)}\n`); rmSync(out, { force: true }); result = run(bundleScript, ['build', '--root', root, '--contract', contractPath, '--unit', 'D-001', '--cache', cache, '--out', out]); check('empty scope fails closed without a READY bundle', result.status === 1 && existsSync(`${out}.EMPTY_SCOPE`) && !existsSync(out), result.out);
  base.units[0].scope = ['src/a.js']; writeFileSync(contractPath, `${JSON.stringify(base, null, 2)}\n`); result = run(bundleScript, ['build', '--root', root, '--contract', contractPath, '--unit', 'D-001', '--cache', cache, '--out', out]);
  check('later READY build clears stale empty-scope marker', result.status === 0 && !existsSync(`${out}.EMPTY_SCOPE`) && existsSync(out), result.out);
  base.units[0].scope = ['src']; writeFileSync(contractPath, `${JSON.stringify(base, null, 2)}\n`); result = run(bundleScript, ['build', '--root', root, '--contract', contractPath, '--unit', 'D-001', '--cache', cache, '--out', out]);
  check('broad scope fails with explicit marker', result.status === 1 && existsSync(`${out}.BROAD_CONTEXT_REQUIRED`), result.out);
  base.context.maxScopeShare = 0.9; writeFileSync(contractPath, `${JSON.stringify(base, null, 2)}\n`); result = run(bundleScript, ['build', '--root', root, '--contract', contractPath, '--unit', 'D-001', '--cache', cache, '--out', out]);
  check('a raised maxScopeShare lets the same scope build READY', result.status === 0 && !existsSync(`${out}.BROAD_CONTEXT_REQUIRED`) && JSON.parse(readFileSync(out, 'utf8')).status === 'READY', result.out);
  base.context.maxScopeShare = 1.5; writeFileSync(contractPath, `${JSON.stringify(base, null, 2)}\n`); result = run(bundleScript, ['build', '--root', root, '--contract', contractPath, '--unit', 'D-001', '--cache', cache, '--out', out]);
  check('an out-of-range maxScopeShare fails the bundle closed', result.status === 1 && /maxScopeShare/.test(result.out), result.out);
  delete base.context.maxScopeShare;
  base.units[0].scope = ['src/a.js']; writeFileSync(contractPath, JSON.stringify(base));
  result = run(bundleScript, conciseArgs);
  check('concise view rejects a bundle for a different scope at the same contract revision', result.status === 1 && /binding does not match/.test(result.out), result.out);
  base.units[0].scope = ['src/a.js']; base.context.maxBundleBytes = 250; writeFileSync(contractPath, `${JSON.stringify(base, null, 2)}\n`); result = run(bundleScript, ['build', '--root', root, '--contract', contractPath, '--unit', 'D-001', '--cache', cache, '--out', out]);
  check('byte overflow fails instead of truncating', result.status === 1 && existsSync(`${out}.BUDGET_EXCEEDED`), result.out);
  base.context.maxBundleBytes = 20000; writeFileSync(contractPath, JSON.stringify(base));
  writeFileSync(join(root, hidden), "import { a } from '../src/a.js';\nexport const changedNeighbor = a();\n");
  result = run(snapshotScript, ['verify', '--root', root, '--snapshot', snapshotPath]);
  check('snapshot drift fails verification', result.status === 1, result.out);
  const beforeDrift = readFileSync(viewPath);
  result = run(bundleScript, conciseArgs);
  check('concise view rejects a stale adjacent file and preserves previous output', result.status === 1
    && /drift/i.test(result.out) && readFileSync(viewPath).equals(beforeDrift), result.out);
} finally { rmSync(outer, { recursive: true, force: true }); }
if (failures.length) { console.error(`\n${failures.join('\n')}`); process.exit(1); }
console.log('\ncontext-bundle eval passed');
