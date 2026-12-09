#!/usr/bin/env node
// Regression coverage for generic manifest discovery, interior globs, installed extraction, the
// structural checks, the retired digest store, and the page digest helpers.
import { execFileSync, spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdtempSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { tally, withDetail } from '../harness.mjs';
import { DIGEST_RULES, RUN_TIER_DAYS, digestPaths, digestRuleOf, hashPaths, listRunTiers, runRetentionTier } from '../../scripts/docs-manifest.mjs';

const ROOT = process.cwd();
const work = mkdtempSync(join(tmpdir(), 'coh-docs-manifest-'));
const { fails: failures, check } = tally(withDetail);
const run = (script, args, cwd) => {
  try { return { status: 0, out: execFileSync(process.execPath, [script, ...args], { cwd, encoding: 'utf8' }) }; }
  catch (error) { return { status: error.status ?? 1, out: `${error.stdout || ''}${error.stderr || ''}` }; }
};
const git = (args, cwd) => execFileSync('git', ['-c', 'core.autocrlf=false', ...args], { cwd, encoding: 'utf8' });
try {
  const repo = join(work, 'fixture');
  mkdirSync(join(repo, 'scripts'), { recursive: true });
  mkdirSync(join(repo, 'plugins', 'alpha', 'skills', 'sample'), { recursive: true });
  mkdirSync(join(repo, 'project-docs', '98 System'), { recursive: true });
  mkdirSync(join(repo, 'project-docs', '40 Engineering'), { recursive: true });
  mkdirSync(join(repo, 'evidence'), { recursive: true });
  for (const file of ['docs-manifest.mjs', 'docs-extract.mjs', 'context-index-lib.mjs', 'record-lib.mjs']) {
    cpSync(join(ROOT, 'scripts', file), join(repo, 'scripts', file));
  }
  writeFileSync(join(repo, 'plugins', 'alpha', 'skills', 'sample', 'SKILL.md'), '# Sample\n');
  const required = ['architecture', 'contracts', 'data-model', 'engineering-standards', 'api-reference', 'ci-delivery', 'infrastructure', 'observability', 'design-system', 'guides', 'atlas'];
  for (const id of required) writeFileSync(join(repo, 'project-docs', '40 Engineering', `${id}.md`), `# ${id}\n`);
  writeFileSync(join(repo, 'evidence', 'one.md'), '# Evidence\n');
  const manifestPath = join(repo, 'project-docs', '98 System', 'DOCS_MANIFEST.json');
  writeFileSync(manifestPath, `${JSON.stringify({
    version: 1,
    hub: 'project-docs',
    domains: required.map((id) => ({
      id, path: `40 Engineering/${id}.md`, status: 'current',
      sources: id === 'api-reference' ? ['plugins/*/skills/**'] : ['scripts/**'], sourceDigest: '', contentDigest: '',
    })),
  }, null, 2)}\n`);
  git(['init', '--quiet', '-b', 'main'], repo);
  git(['add', '-A'], repo);
  git(['-c', 'user.email=eval@example.com', '-c', 'user.name=Eval', 'commit', '-qm', 'seed'], repo);

  let result = run(join(repo, 'scripts', 'docs-manifest.mjs'), ['sync', '--root', repo], repo);
  check('non-code-ops hub syncs', result.status === 0, result.out);
  result = run(join(repo, 'scripts', 'docs-manifest.mjs'), ['check', '--root', repo], repo);
  check('non-code-ops hub validates', result.status === 0, result.out);

  const completeManifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
  const standardPath = join(repo, 'project-docs', 'Standard.md');
  writeFileSync(standardPath, '---\nstandard-version: 4\n---\n\n# Standard\n');
  result = run(join(repo, 'scripts', 'docs-manifest.mjs'), ['check', '--root', repo], repo);
  check('manifest v1 remains valid under vault standard v4', result.status === 0, result.out);

  const versionTwo = { version: 2, hub: completeManifest.hub, runs: { tracking: 'ignored' }, recordCollections: [], legacyPaths: [], domains: completeManifest.domains };
  const validCollection = (id = 'evidence', uuid = '11111111-1111-4111-8111-111111111111', root = 'evidence', suffix = id) => ({
    id, collectionUuid: uuid, identityVersion: 1, root,
    inventory: `98 System/Records/${suffix}/inventory.json`, citations: `98 System/Records/${suffix}/citations.json`,
    curationLedger: `98 System/Records/${suffix}/curation.jsonl`, index: `98 System/Records/${suffix}/index.md`,
    scopes: [{ pattern: '**/*.md', kind: 'record', policy: 'append-only' }],
  });
  const expectV2Error = (name, mutate, fragment) => {
    const candidate = structuredClone(versionTwo);
    candidate.recordCollections = [validCollection()];
    mutate(candidate);
    writeFileSync(manifestPath, `${JSON.stringify(candidate, null, 2)}\n`);
    const probe = run(join(repo, 'scripts', 'docs-manifest.mjs'), ['check', '--root', repo], repo);
    check(name, probe.status === 1 && probe.out.includes(fragment), probe.out);
  };
  writeFileSync(standardPath, '---\nstandard-version: 3\n---\n\n# Standard\n');
  writeFileSync(manifestPath, `${JSON.stringify(versionTwo, null, 2)}\n`);
  result = run(join(repo, 'scripts', 'docs-manifest.mjs'), ['check', '--root', repo], repo);
  check('manifest v2 fails under vault standard v3', result.status === 1 && result.out.includes('requires Standard.md standard-version 4'), result.out);
  writeFileSync(standardPath, '---\nstandard-version: 4\n---\n\n# Standard\n');
  result = run(join(repo, 'scripts', 'docs-manifest.mjs'), ['check', '--root', repo], repo);
  check('manifest v2 is valid under vault standard v4 without records', result.status === 0, result.out);
  const invalidRuns = structuredClone(versionTwo); invalidRuns.runs.tracking = 'sometimes';
  writeFileSync(manifestPath, `${JSON.stringify(invalidRuns, null, 2)}\n`);
  result = run(join(repo, 'scripts', 'docs-manifest.mjs'), ['check', '--root', repo], repo);
  check('manifest v2 run tracking is explicit and closed', result.status === 1 && result.out.includes('runs.tracking must be tracked or ignored'), result.out);
  const validationCases = [
    ['recordCollections must be an array', (m) => { m.recordCollections = {}; }, 'recordCollections must be an array'],
    ['legacyPaths must be an array', (m) => { m.legacyPaths = {}; }, 'legacyPaths must be an array'],
    ['record collections are objects', (m) => { m.recordCollections = [null]; }, 'record collection <unknown> must be an object'],
    ['collection keys are closed', (m) => { m.recordCollections[0].extra = true; }, 'has unknown key extra'],
    ['collection keys are complete', (m) => { delete m.recordCollections[0].index; }, 'is missing index'],
    ['collection ids use the stable slug form', (m) => { m.recordCollections[0].id = 'Bad ID'; }, 'invalid or duplicate record collection id'],
    ['collection ids are unique', (m) => { m.recordCollections.push(validCollection('evidence', '22222222-2222-4222-8222-222222222222', 'other', 'other')); }, 'invalid or duplicate record collection id'],
    ['collection UUIDs are valid', (m) => { m.recordCollections[0].collectionUuid = 'not-a-uuid'; }, 'invalid or duplicate collectionUuid'],
    ['collection UUIDs are unique', (m) => { m.recordCollections.push(validCollection('other', m.recordCollections[0].collectionUuid, 'other', 'other')); }, 'invalid or duplicate collectionUuid'],
    ['identity versions are explicit', (m) => { m.recordCollections[0].identityVersion = 2; }, 'identityVersion must be 1'],
    ['collection roots are repository relative', (m) => { m.recordCollections[0].root = '../evidence'; }, 'root must be a safe repository-relative path'],
    ['collection roots reject whitespace and dot segments', (m) => { m.recordCollections[0].root = 'evidence/ .'; }, 'root must be a safe repository-relative path'],
    ['collection roots cannot overlap', (m) => { m.recordCollections.push(validCollection('other', '22222222-2222-4222-8222-222222222222', 'evidence/nested', 'other')); }, 'root overlaps another record collection'],
    ['collection root casing follows the Git index', (m) => { m.recordCollections[0].root = 'EVIDENCE'; }, 'root casing differs from Git index'],
    ['collections require total scopes', (m) => { m.recordCollections[0].scopes = []; }, 'needs scopes'],
    ['scope keys are closed', (m) => { m.recordCollections[0].scopes[0].extra = true; }, 'scope 1 has unknown key extra'],
    ['scope keys are complete', (m) => { delete m.recordCollections[0].scopes[0].policy; }, 'scope 1 is missing policy'],
    ['scope patterns are safe', (m) => { m.recordCollections[0].scopes[0].pattern = '/**/*.md'; }, 'scope 1 has an invalid pattern'],
    ['scope kind and policy pairs are closed', (m) => { m.recordCollections[0].scopes[0].policy = 'mutable'; }, 'scope 1 has an invalid kind/policy pair'],
    ['scope kind and policy values cannot exploit string coercion', (m) => {
      m.recordCollections[0].scopes[0].kind = ['record'];
      m.recordCollections[0].scopes[0].policy = ['append-only'];
    }, 'scope 1 has an invalid kind/policy pair'],
    ['generated record paths cannot be reused', (m) => { m.recordCollections.push(validCollection('other', '22222222-2222-4222-8222-222222222222', 'other', 'evidence')); }, 'reuses generated record path'],
    ['legacy path keys are closed', (m) => { m.legacyPaths = [{ path: 'docs/old.md', disposition: 'pointer', target: 'project-docs/Standard.md', requiredBy: [{ kind: 'commit', ref: 'abc' }], extra: true }]; }, 'legacy path 1 has unknown key extra'],
    ['legacy paths are unique', (m) => { const e = { path: 'docs/old.md', disposition: 'pointer', target: 'project-docs/Standard.md', requiredBy: [{ kind: 'commit', ref: 'abc' }] }; m.legacyPaths = [e, structuredClone(e)]; }, 'invalid or duplicate path'],
    ['legacy dispositions are closed', (m) => { m.legacyPaths = [{ path: 'docs/old.md', disposition: 'move', target: 'project-docs/Standard.md', requiredBy: [{ kind: 'commit', ref: 'abc' }] }]; }, 'invalid disposition'],
    ['legacy paths cannot overlap records', (m) => { m.legacyPaths = [{ path: 'evidence/old.md', disposition: 'pointer', target: 'project-docs/Standard.md', requiredBy: [{ kind: 'commit', ref: 'abc' }] }]; }, 'overlaps an immutable record root'],
    ['legacy paths cannot overlap generated metadata', (m) => { m.legacyPaths = [{ path: `${m.hub}/${m.recordCollections[0].index}`, disposition: 'pointer', target: 'project-docs/Standard.md', requiredBy: [{ kind: 'commit', ref: 'abc' }] }]; }, 'overlaps generated record metadata'],
    ['legacy targets stay in the hub', (m) => { m.legacyPaths = [{ path: 'docs/old.md', disposition: 'pointer', target: 'README.md', requiredBy: [{ kind: 'commit', ref: 'abc' }] }]; }, 'target must be inside the documentation hub'],
    ['legacy evidence has a strict schema', (m) => { m.legacyPaths = [{ path: 'docs/old.md', disposition: 'pointer', target: 'project-docs/Standard.md', requiredBy: [{ kind: 'guess', ref: 'abc' }] }]; }, 'needs qualifying requiredBy evidence'],
    ['record-backed legacy evidence uses a record ID prefix', (m) => { m.legacyPaths = [{ path: 'docs/old.md', disposition: 'pointer', target: 'project-docs/Standard.md', requiredBy: [{ kind: 'record', ref: 'missing' }] }]; }, 'record evidence must use a record ID prefix'],
  ];
  for (const [name, mutate, fragment] of validationCases) expectV2Error(name, mutate, fragment);

  // Manifest v3 (vault standard v5). v2 stays valid unchanged, and v3 values need the v3 opt-in.
  const checkManifest = (candidate) => {
    writeFileSync(manifestPath, `${JSON.stringify(candidate, null, 2)}\n`);
    return run(join(repo, 'scripts', 'docs-manifest.mjs'), ['check', '--root', repo], repo);
  };
  writeFileSync(standardPath, '---\nstandard-version: 5\n---\n\n# Standard\n');
  result = checkManifest(versionTwo);
  check('upgrade-without-conform-adds-no-failure: v2 manifest passes unchanged under standard v5', result.status === 0, result.out);
  const v2WithRecords = structuredClone(versionTwo); v2WithRecords.recordCollections = [validCollection()];
  result = checkManifest(v2WithRecords);
  check('v2 manifest with a record collection passes unchanged under standard v5', result.status === 0, result.out);
  for (const [name, mutate, fragment] of [
    ['v2 rejects the v3 closeout value', (m) => { m.runs.tracking = 'closeout'; }, 'runs.tracking must be tracked or ignored'],
    ['v2 rejects the v3 retain key', (m) => { m.runs.retain = []; }, 'runs has unknown key retain'],
    ['v2 rejects the v3 drafts block', (m) => { m.drafts = { maxAgeDays: 21, statuses: ['draft'] }; }, 'manifest has unknown key drafts'],
    ['v2 rejects the v3 state block', (m) => { m.state = {}; }, 'manifest has unknown key state'],
    ['v2 rejects the v3 relocated disposition', (m) => { m.legacyPaths = [{ path: 'docs/old', disposition: 'relocated', target: 'project-docs/40 Engineering', requiredBy: [{ kind: 'commit', ref: 'abc' }] }]; }, 'invalid disposition'],
    ['v2 rejects the v3 removed disposition', (m) => { m.legacyPaths = [{ path: 'docs/old', disposition: 'removed', requiredBy: [{ kind: 'commit', ref: 'abc' }] }]; }, 'invalid disposition'],
  ]) expectV2Error(name, mutate, fragment);
  const versionThree = {
    ...structuredClone(versionTwo), version: 3,
    runs: { tracking: 'closeout', retain: ['2026-09-11-migration/P4/**/RECEIPT*.md'] },
    drafts: { maxAgeDays: 21, statuses: ['draft', 'current', 'accepted', 'superseded'] },
    state: { '20 Decisions/REGISTER.md': { budgetWords: 3000 }, '10 Design/INDEX.md': { budgetWords: 3000 } },
  };
  versionThree.recordCollections = [validCollection()];
  result = checkManifest(versionThree);
  check('manifest v3 is valid under vault standard v5', result.status === 0, result.out);
  const digitSlug = structuredClone(versionThree); digitSlug.drafts.statuses = ['9-lives'];
  result = checkManifest(digitSlug);
  check('manifest v3 accepts a digit-led draft status slug', result.status === 0, result.out);
  for (const [tracking, label] of [['tracked', 'tracked'], ['ignored', 'ignored']]) {
    const plain = structuredClone(versionThree); plain.runs = { tracking, retain: [] }; plain.state = {};
    result = checkManifest(plain);
    check(`manifest v3 accepts ${label} runs with no retain globs and no state surfaces`, result.status === 0, result.out);
  }
  const relocatedEntry = { path: 'docs/old-root', disposition: 'relocated', target: 'project-docs/40 Engineering', requiredBy: [{ kind: 'commit', ref: 'abc' }] };
  const removedEntry = { path: 'docs/gone', disposition: 'removed', requiredBy: [{ kind: 'commit', ref: 'abc' }] };
  const withLegacy = structuredClone(versionThree); withLegacy.legacyPaths = [relocatedEntry, removedEntry];
  result = checkManifest(withLegacy);
  check('manifest v3 accepts relocated and removed legacy dispositions', result.status === 0, result.out);
  writeFileSync(standardPath, '---\nstandard-version: 4\n---\n\n# Standard\n');
  result = checkManifest(versionThree);
  check('manifest v3 fails under vault standard v4', result.status === 1 && result.out.includes('manifest version 3 requires Standard.md standard-version 5'), result.out);
  writeFileSync(standardPath, '---\nstandard-version: 5\n---\n\n# Standard\n');
  result = checkManifest({ ...structuredClone(versionThree), version: 4 });
  check('unknown manifest versions fail closed', result.status === 1 && result.out.includes('manifest must use version 1, 2, or 3'), result.out);
  const v3Cases = [
    ['v3 requires the drafts block', (m) => { delete m.drafts; }, 'manifest is missing drafts'],
    ['v3 requires the state block', (m) => { delete m.state; }, 'manifest is missing state'],
    ['v3 run tracking is closed', (m) => { m.runs.tracking = 'sometimes'; }, 'runs.tracking must be tracked, closeout, or ignored'],
    ['v3 runs keys are closed', (m) => { m.runs.extra = true; }, 'runs has unknown key extra'],
    ['v3 runs require retain', (m) => { delete m.runs.retain; }, 'runs is missing retain'],
    ['v3 retain is an array', (m) => { m.runs.retain = 'RECEIPT*.md'; }, 'runs.retain must be an array of unique safe run-relative globs'],
    ['v3 retain globs are safe', (m) => { m.runs.retain = ['../escape/**']; }, 'runs.retain must be an array of unique safe run-relative globs'],
    ['v3 retain globs are strings', (m) => { m.runs.retain = [7]; }, 'runs.retain must be an array of unique safe run-relative globs'],
    ['v3 retain globs are unique', (m) => { m.runs.retain = ['a/**', 'a/**']; }, 'runs.retain must be an array of unique safe run-relative globs'],
    ['v3 retain applies only under closeout', (m) => { m.runs.tracking = 'tracked'; }, 'runs.retain applies only when runs.tracking is closeout'],
    ['v3 drafts keys are closed', (m) => { m.drafts.extra = true; }, 'drafts has unknown key extra'],
    ['v3 drafts is an object', (m) => { m.drafts = []; }, 'drafts must be an object'],
    ['v3 drafts max age is positive', (m) => { m.drafts.maxAgeDays = 0; }, 'drafts.maxAgeDays must be a positive integer'],
    ['v3 drafts max age is an integer', (m) => { m.drafts.maxAgeDays = 1.5; }, 'drafts.maxAgeDays must be a positive integer'],
    ['v3 drafts max age is not a string', (m) => { m.drafts.maxAgeDays = '21'; }, 'drafts.maxAgeDays must be a positive integer'],
    ['v3 draft statuses are non-empty', (m) => { m.drafts.statuses = []; }, 'drafts.statuses must be a non-empty array of unique slug statuses'],
    ['v3 draft statuses are slugs', (m) => { m.drafts.statuses = ['Draft']; }, 'drafts.statuses must be a non-empty array of unique slug statuses'],
    // Same slugs as evals/vault-standard/run.mjs, which pins check-vault-standard.mjs to this rule.
    ['v3 draft statuses reject a trailing hyphen', (m) => { m.drafts.statuses = ['a-']; }, 'drafts.statuses must be a non-empty array of unique slug statuses'],
    ['v3 draft statuses reject a doubled hyphen', (m) => { m.drafts.statuses = ['a--b']; }, 'drafts.statuses must be a non-empty array of unique slug statuses'],
    ['v3 draft statuses are unique', (m) => { m.drafts.statuses = ['draft', 'draft']; }, 'drafts.statuses must be a non-empty array of unique slug statuses'],
    ['v3 state is an object', (m) => { m.state = []; }, 'state must be an object'],
    ['v3 state surfaces are safe', (m) => { m.state = { '../escape.md': { budgetWords: 10 } }; }, 'must be a unique hub-relative Markdown path'],
    ['v3 state surfaces are Markdown', (m) => { m.state = { '98 System/TRIAGE.txt': { budgetWords: 10 } }; }, 'must be a unique hub-relative Markdown path'],
    ['v3 state surfaces are not globs', (m) => { m.state = { '20 Decisions/*.md': { budgetWords: 10 } }; }, 'must be a unique hub-relative Markdown path'],
    ['v3 state surfaces are unique under case folding', (m) => { m.state = { 'Home.md': { budgetWords: 10 }, 'HOME.md': { budgetWords: 10 } }; }, 'must be a unique hub-relative Markdown path'],
    ['v3 state budget keys are closed', (m) => { m.state['10 Design/INDEX.md'].extra = 1; }, 'state surface 10 Design/INDEX.md has unknown key extra'],
    ['v3 state budget is required', (m) => { m.state['10 Design/INDEX.md'] = {}; }, 'state surface 10 Design/INDEX.md is missing budgetWords'],
    ['v3 state budget is positive', (m) => { m.state['10 Design/INDEX.md'].budgetWords = 0; }, 'budgetWords must be a positive integer'],
    ['v3 state budget is not a string', (m) => { m.state['10 Design/INDEX.md'].budgetWords = '3000'; }, 'budgetWords must be a positive integer'],
    ['v3 legacy dispositions stay closed', (m) => { m.legacyPaths = [{ ...relocatedEntry, disposition: 'move' }]; }, 'invalid disposition'],
    ['v3 relocated needs a target', (m) => { const entry = structuredClone(relocatedEntry); delete entry.target; m.legacyPaths = [entry]; }, 'legacy path 1 is missing target'],
    ['v3 relocated target stays in the hub', (m) => { m.legacyPaths = [{ ...relocatedEntry, target: 'evidence' }]; }, 'target must be inside the documentation hub'],
    ['v3 relocated target must exist', (m) => { m.legacyPaths = [{ ...relocatedEntry, target: 'project-docs/missing-root' }]; }, 'relocated target does not exist'],
    ['v3 relocated source must be gone', (m) => { m.legacyPaths = [{ ...relocatedEntry, path: 'scripts' }]; }, 'is relocated but still exists on disk'],
    ['v3 removed path must not exist', (m) => { m.legacyPaths = [{ ...removedEntry, path: 'scripts' }]; }, 'is removed but still exists on disk'],
    ['v3 removed carries no target', (m) => { m.legacyPaths = [{ ...removedEntry, target: 'project-docs/Standard.md' }]; }, 'legacy path 1 has unknown key target'],
    ['v3 removed keeps the evidence rule', (m) => { m.legacyPaths = [{ ...removedEntry, requiredBy: [] }]; }, 'needs qualifying requiredBy evidence'],
  ];
  for (const [name, mutate, fragment] of v3Cases) {
    const candidate = structuredClone(versionThree); mutate(candidate);
    const probe = checkManifest(candidate);
    check(name, probe.status === 1 && probe.out.includes(fragment), probe.out);
  }
  for (const [label, base] of [['v2', v2WithRecords], ['v3', versionThree]]) {
    const nullEntry = structuredClone(base); nullEntry.legacyPaths = [null];
    const probe = checkManifest(nullEntry);
    check(`${label} null legacy path entry is a validation error, not a crash`, probe.status === 1
      && probe.out.includes('legacy path 1 has an invalid or duplicate path') && !probe.out.includes('TypeError'), probe.out);
  }
  writeFileSync(join(repo, 'evidence', 'one.md'), '# Evidence\n\nv3 change\n');
  checkManifest(versionThree);
  const v3Output = join(repo, 'v3-plan.json');
  result = run(join(repo, 'scripts', 'docs-extract.mjs'), ['plan', '--root', repo, '--out', v3Output], repo);
  const v3Receipt = result.status === 0 ? JSON.parse(readFileSync(v3Output, 'utf8')) : null;
  check('manifest v3 extraction keeps bounded record context', result.status === 0 && v3Receipt?.version === 3
    && v3Receipt.records?.length === 1 && v3Receipt.records[0].affectedSources?.includes('evidence/one.md'), result.out);
  writeFileSync(join(repo, 'evidence', 'one.md'), '# Evidence\n');
  writeFileSync(standardPath, '---\nstandard-version: 4\n---\n\n# Standard\n');

  const validScopeV2 = validCollection();
  validScopeV2.classificationVersion = 2;
  validScopeV2.scopes = [
    { id: 'markdown-default', match: ['**/*.md'], paths: [], kind: 'record', policy: 'append-only' },
    { id: 'one-exact', match: [], paths: ['one.md'], kind: 'record', policy: 'append-only' },
  ];
  const scopeV2Manifest = structuredClone(versionTwo); scopeV2Manifest.recordCollections = [validScopeV2];
  writeFileSync(manifestPath, `${JSON.stringify(scopeV2Manifest, null, 2)}\n`);
  result = run(join(repo, 'scripts', 'docs-manifest.mjs'), ['check', '--root', repo], repo);
  check('scope v2 accepts a broad glob with an exact tracked-path exception', result.status === 0, result.out);
  writeFileSync(join(repo, 'evidence', 'untracked.md'), '# Correctly cased untracked evidence\n');
  result = run(join(repo, 'scripts', 'docs-manifest.mjs'), ['check', '--root', repo], repo);
  check('correctly cased untracked collection files do not affect index classification', result.status === 0, result.out);
  rmSync(join(repo, 'evidence', 'untracked.md'), { force: true });
  const untrackedExactManifest = structuredClone(scopeV2Manifest);
  untrackedExactManifest.recordCollections[0].scopes[1].paths = ['untracked-exact.md'];
  writeFileSync(join(repo, 'evidence', 'untracked-exact.md'), '# Untracked exact selector\n');
  writeFileSync(manifestPath, `${JSON.stringify(untrackedExactManifest, null, 2)}\n`);
  result = run(join(repo, 'scripts', 'docs-manifest.mjs'), ['check', '--root', repo], repo);
  check('scope v2 exact selectors remain Git-index authoritative', result.status === 1
    && result.out.includes('exact path is not tracked'), result.out);
  rmSync(join(repo, 'evidence', 'untracked-exact.md'), { force: true });
  writeFileSync(manifestPath, `${JSON.stringify(scopeV2Manifest, null, 2)}\n`);
  if (process.platform !== 'win32') {
    mkdirSync(join(repo, 'EVIDENCE'), { recursive: true });
    writeFileSync(join(repo, 'EVIDENCE', 'untracked.md'), '# Mis-cased untracked evidence\n');
    result = run(join(repo, 'scripts', 'docs-manifest.mjs'), ['check', '--root', repo], repo);
    check('untracked collection-root casing aliases remain fail-closed', result.status === 1
      && result.out.includes('root casing differs from Git index'), result.out);
    rmSync(join(repo, 'EVIDENCE'), { recursive: true, force: true });
  }
  const scopeV2Before = structuredClone(scopeV2Manifest.recordCollections[0]);
  result = run(join(repo, 'scripts', 'docs-manifest.mjs'), ['sync', '--root', repo], repo);
  const scopeV2After = JSON.parse(readFileSync(manifestPath, 'utf8')).recordCollections[0];
  check('manifest sync preserves scope v2 policy byte-for-byte', result.status === 0
    && JSON.stringify(scopeV2After) === JSON.stringify(scopeV2Before), result.out);
  const expectScopeV2Error = (name, mutate, fragment) => {
    const candidate = structuredClone(scopeV2Manifest); mutate(candidate.recordCollections[0]);
    writeFileSync(manifestPath, `${JSON.stringify(candidate, null, 2)}\n`);
    const probe = run(join(repo, 'scripts', 'docs-manifest.mjs'), ['check', '--root', repo], repo);
    check(name, probe.status === 1 && probe.out.includes(fragment), probe.out);
  };
  expectScopeV2Error('classificationVersion is explicit when v2 is selected', (collection) => { collection.classificationVersion = 1; }, 'classificationVersion must be 2 when present');
  expectScopeV2Error('scope v2 ids are unique slugs', (collection) => { collection.scopes[1].id = collection.scopes[0].id; }, 'invalid or duplicate id');
  expectScopeV2Error('scope v2 selector arrays reject duplicates', (collection) => { collection.scopes[0].match.push('**/*.md'); }, 'duplicate match selectors');
  expectScopeV2Error('scope v2 requires at least one selector', (collection) => { collection.scopes[0].match = []; }, 'needs at least one match or path selector');
  expectScopeV2Error('scope v2 exact paths reject wildcard syntax', (collection) => { collection.scopes[1].paths = ['*.md']; }, 'invalid exact path selector');
  expectScopeV2Error('scope v2 exact paths must exist in the Git index', (collection) => { collection.scopes[1].paths = ['missing.md']; }, 'exact path is not tracked');
  expectScopeV2Error('scope v2 exact paths use exact Git casing', (collection) => { collection.scopes[1].paths = ['ONE.md']; }, 'exact path casing differs from Git index');
  expectScopeV2Error('scope v2 exact owners cannot collide', (collection) => { collection.scopes[0].paths = ['one.md']; }, 'duplicates exact path');
  expectScopeV2Error('scope v2 kind and policy values cannot exploit string coercion', (collection) => {
    collection.scopes[0].kind = ['record']; collection.scopes[0].policy = ['append-only'];
  }, 'invalid kind/policy pair');
  const unverifiedLegacy = structuredClone(versionTwo);
  unverifiedLegacy.legacyPaths = [{ path: 'docs/old.md', disposition: 'pointer', target: 'project-docs/Standard.md', requiredBy: [{ kind: 'external', ref: 'missing.txt' }] }];
  writeFileSync(manifestPath, `${JSON.stringify(unverifiedLegacy, null, 2)}\n`);
  result = run(join(repo, 'scripts', 'docs-manifest.mjs'), ['check', '--root', repo], repo);
  check('legacy exemptions require a collection-backed CI verifier', result.status === 1
    && result.out.includes('legacyPaths require a record collection'), result.out);
  writeFileSync(manifestPath, `${JSON.stringify(versionTwo, null, 2)}\n`);
  const overlappingRecords = structuredClone(versionTwo);
  overlappingRecords.recordCollections = [{
    id: 'evidence', collectionUuid: '11111111-1111-4111-8111-111111111111', identityVersion: 1,
    root: 'PROJECT-DOCS', inventory: '98 System/Records/inventory.json', citations: '98 System/Records/citations.json',
    curationLedger: '98 System/Records/curation.jsonl', index: '98 System/Records/index.md',
    scopes: [{ pattern: '**/*.md', kind: 'record', policy: 'append-only' }],
  }];
  writeFileSync(manifestPath, `${JSON.stringify(overlappingRecords, null, 2)}\n`);
  result = run(join(repo, 'scripts', 'docs-manifest.mjs'), ['check', '--root', repo], repo);
  check('generated record metadata cannot case-fold into its immutable root', result.status === 1 && result.out.includes('overlaps its immutable root'), result.out);
  const outsideRecords = structuredClone(versionTwo);
  outsideRecords.recordCollections = [{
    id: 'evidence', collectionUuid: '11111111-1111-4111-8111-111111111111', identityVersion: 1,
    root: 'docs/evidence', inventory: '98 System/Elsewhere/inventory.json', citations: '98 System/Records/citations.json',
    curationLedger: '98 System/Records/curation.jsonl', index: '98 System/Records/index.md', scopes: [{ pattern: '**/*.md', kind: 'record', policy: 'append-only' }],
  }];
  writeFileSync(manifestPath, `${JSON.stringify(outsideRecords, null, 2)}\n`);
  result = run(join(repo, 'scripts', 'docs-manifest.mjs'), ['check', '--root', repo], repo);
  check('generated record paths stay inside the reserved Records directory', result.status === 1 && result.out.includes('must be inside 98 System/Records/'), result.out);
  const extractionManifest = structuredClone(versionTwo);
  extractionManifest.recordCollections = [validCollection()];
  writeFileSync(manifestPath, `${JSON.stringify(extractionManifest, null, 2)}\n`);
  writeFileSync(join(repo, 'evidence', 'one.md'), '# Evidence\n\nchanged\n');
  const v2Output = join(repo, 'v2-plan.json');
  result = run(join(repo, 'scripts', 'docs-extract.mjs'), ['plan', '--root', repo, '--out', v2Output], repo);
  const v2Receipt = result.status === 0 ? JSON.parse(readFileSync(v2Output, 'utf8')) : null;
  check('manifest v2 extraction carries bounded record context', result.status === 0 && v2Receipt?.version === 2
    && v2Receipt.records?.length === 1
    && v2Receipt.records[0].affectedSources?.includes('evidence/one.md'), result.out);
  writeFileSync(manifestPath, `${JSON.stringify(completeManifest, null, 2)}\n`);

  writeFileSync(manifestPath, `${JSON.stringify({ ...completeManifest, profile: 'generic', domains: completeManifest.domains.filter((domain) => domain.id !== 'architecture') }, null, 2)}\n`);
  result = run(join(repo, 'scripts', 'docs-manifest.mjs'), ['check', '--root', repo], repo);
  check('profile flag cannot bypass required domains', result.status === 1 && result.out.includes('unknown key profile') && result.out.includes('missing required documentation domain architecture'), result.out);
  result = run(join(repo, 'scripts', 'docs-manifest.mjs'), ['plan', '--root', repo], repo);
  check('plan fails closed on structural manifest errors', result.status === 1 && result.out.includes('unknown key profile') && result.out.includes('missing required documentation domain architecture'), result.out);

  const vacuousManifest = structuredClone(completeManifest);
  vacuousManifest.domains.find((domain) => domain.id === 'architecture').sources = ['missing-sources/**'];
  writeFileSync(manifestPath, `${JSON.stringify(vacuousManifest, null, 2)}\n`);
  result = run(join(repo, 'scripts', 'docs-manifest.mjs'), ['sync', '--root', repo], repo);
  check('sync rejects source patterns that match no repository files', result.status === 1 && result.out.includes('architecture source patterns match no repository files'), result.out);
  result = run(join(repo, 'scripts', 'docs-manifest.mjs'), ['check', '--root', repo], repo);
  check('check rejects source patterns that match no repository files', result.status === 1 && result.out.includes('architecture source patterns match no repository files'), result.out);
  result = run(join(repo, 'scripts', 'docs-manifest.mjs'), ['plan', '--root', repo], repo);
  check('plan rejects source patterns that match no repository files', result.status === 1 && result.out.includes('architecture source patterns match no repository files'), result.out);
  writeFileSync(manifestPath, `${JSON.stringify(completeManifest, null, 2)}\n`);

  writeFileSync(join(repo, 'plugins', 'alpha', 'skills', 'sample', 'SKILL.md'), '# Sample\nchanged\n');
  result = run(join(repo, 'scripts', 'docs-manifest.mjs'), ['plan', '--root', repo], repo);
  const plan = result.status === 0 ? JSON.parse(result.out) : null;
  const api = plan?.domains.find((domain) => domain.id === 'api-reference');
  check('interior wildcard matches skill source', result.status === 0 && api?.affectedSources.includes('plugins/alpha/skills/sample/SKILL.md'), result.out);

  const output = join(repo, 'plan.json');
  result = run(join(repo, 'scripts', 'docs-extract.mjs'), ['plan', '--root', repo, '--out', output], repo);
  const receipt = result.status === 0 ? JSON.parse(readFileSync(output, 'utf8')) : null;
  check('installed extractor resolves sibling manifest script', result.status === 0 && receipt?.hub === 'project-docs' && receipt.tasks?.some((task) => task.target === 'project-docs/40 Engineering/api-reference.md'), result.out);

  // upgrade-without-conform-adds-no-failure (guarantee 1 of the rollout): a repository whose manifest is
  // still v2 passes the previous gate chain and the current one alike, even when its notes would break
  // every manifest-v3 draft rule. The previous chain is HEAD's own scripts, read with git show. The
  // outcome is asserted directly as well, so the case still guards the tree when HEAD already holds
  // the current scripts (a merge commit in CI), where the old-versus-new comparison is trivially equal.
  const upgrade = join(work, 'upgrade');
  const chainScripts = ['docs-manifest.mjs', 'context-index-lib.mjs', 'record-lib.mjs', 'check-vault-standard.mjs', 'cli-lib.mjs'];
  const headScripts = join(work, 'head-scripts');
  mkdirSync(headScripts, { recursive: true });
  for (const file of chainScripts) writeFileSync(join(headScripts, file), execFileSync('git', ['show', `HEAD:scripts/${file}`], { cwd: ROOT }));
  const hub = join(upgrade, 'docs-hub');
  const dormantNote = (type, status, updated, extra = '', body = '') => `---\ntype: ${type}\nstatus: ${status}\nupdated: ${updated}\n${extra}---\n\n${body}# Note\n`;
  const upgradeFiles = {
    'src/code.txt': 'source\n',
    'docs-hub/Standard.md': '---\ntype: standard\nstatus: current\nupdated: 2026-08-18\nstandard-version: 4\n---\n\n# Standard\n',
    'docs-hub/00 Home.md': dormantNote('home', 'current', '2026-08-18'),
    'docs-hub/README.md': '# Readme\n',
    'docs-hub/10 Design/Superseded without link.md': dormantNote('design', 'superseded', '2020-01-01'),
    'docs-hub/10 Design/Promoted draft.md': dormantNote('design', 'draft', '2020-01-01', '', 'PROMOTED long ago\n\n'),
    'docs-hub/10 Design/Sourced page.md': dormantNote('synthesis', 'current', '2020-01-01', 'sources: src/**\n'),
    'docs-hub/10 Design/Unsourced synthesis.md': dormantNote('synthesis', 'current', '2020-01-01'),
    ...Object.fromEntries(['00 Inbox', '90 Templates', '95 Attachments', '99 Archive'].map((d) => [`docs-hub/${d}/.gitkeep`, ''])),
    ...Object.fromEntries(required.map((id) => [`docs-hub/40 Engineering/${id}.md`, `# ${id}\n`])),
    'docs-hub/98 System/DOCS_MANIFEST.json': `${JSON.stringify({
      version: 2, hub: 'docs-hub', runs: { tracking: 'ignored' }, recordCollections: [], legacyPaths: [],
      domains: required.map((id) => ({ id, path: `40 Engineering/${id}.md`, status: 'current', sources: ['src/**'], sourceDigest: '', contentDigest: '' })),
    }, null, 2)}\n`,
  };
  for (const [path, body] of Object.entries(upgradeFiles)) {
    mkdirSync(join(upgrade, path, '..'), { recursive: true });
    writeFileSync(join(upgrade, path), body);
  }
  git(['init', '--quiet', '-b', 'main'], upgrade);
  git(['add', '-A'], upgrade);
  // The previous docs-manifest check needs the digests the previous sync stamps, and the current
  // check refuses them, so each chain runs on its own copy of the fixture: the previous chain on a
  // copy stamped by HEAD's sync, the current chain on a copy synced by the current script.
  const upgradeOld = join(work, 'upgrade-old');
  cpSync(upgrade, upgradeOld, { recursive: true });
  result = run(join(headScripts, 'docs-manifest.mjs'), ['sync', '--root', upgradeOld], upgradeOld);
  check('v2 upgrade fixture syncs under the previous scripts', result.status === 0, result.out);
  result = run(join(ROOT, 'scripts', 'docs-manifest.mjs'), ['sync', '--root', upgrade], upgrade);
  check('v2 upgrade fixture syncs', result.status === 0, result.out);
  git(['add', '-A'], upgradeOld);
  git(['add', '-A'], upgrade);
  const chain = (scripts, dir) => [
    run(join(scripts, 'docs-manifest.mjs'), ['check', '--root', dir], dir),
    run(join(scripts, 'check-vault-standard.mjs'), [join(dir, 'docs-hub')], dir),
  ];
  const oldChain = chain(headScripts, upgradeOld);
  const newChain = chain(join(ROOT, 'scripts'), upgrade);
  check('upgrade-without-conform-adds-no-failure: the current chain passes a v2 vault whose notes break every v3 draft rule',
    newChain.every((r) => r.status === 0), newChain.map((r) => r.out).join('\n'));
  check('upgrade-without-conform-adds-no-failure: the previous chain (HEAD scripts) reaches the same outcome',
    oldChain.every((r, i) => r.status === newChain[i].status), `old ${oldChain.map((r) => r.status)} new ${newChain.map((r) => r.status)}\n${oldChain.map((r) => r.out).join('\n')}`);
  const renderSkipped = run(join(ROOT, 'scripts', 'check-vault-standard.mjs'), [hub, '--render'], upgrade);
  check('upgrade-without-conform-adds-no-failure: --render on the v2 vault writes nothing', renderSkipped.status === 0
    && !existsSync(join(hub, '98 System', 'TRIAGE.md')) && !existsSync(join(hub, '10 Design', 'INDEX.md')), renderSkipped.out);

  // The retired digest store. One fixture with distinct sources per domain: `atlas` reads src/**,
  // `architecture` src/a/**, and `contracts` src/b/**. The rest read scripts/**.
  const modes = join(work, 'modes');
  const script = join(modes, 'scripts', 'docs-manifest.mjs');
  const modesManifest = join(modes, 'project-docs', '98 System', 'DOCS_MANIFEST.json');
  const digestsDir = join(modes, 'project-docs', '98 System', 'Digests');
  const sourcesOf = { architecture: ['src/a/**'], contracts: ['src/b/**'], atlas: ['src/**'] };
  const both = (args) => {
    const r = spawnSync(process.execPath, [script, ...args, '--root', modes], { cwd: modes, encoding: 'utf8' });
    return { status: r.status, out: r.stdout, err: r.stderr, all: `${r.stdout}${r.stderr}` };
  };
  const ident = ['-c', 'user.email=eval@example.com', '-c', 'user.name=Eval'];
  const commitAll = (message) => { git(['add', '-A'], modes); git([...ident, 'commit', '-qm', message], modes); return git(['rev-parse', 'HEAD'], modes).trim(); };
  const resetTo = (rev) => { git(['reset', '--hard', '--quiet', rev], modes); git(['clean', '-fdq'], modes); };
  const modesBytes = () => readFileSync(modesManifest, 'utf8');
  const writeModes = (manifest) => writeFileSync(modesManifest, `${JSON.stringify(manifest, null, 2)}\n`);
  const SYNC_HINT = 'run docs-manifest.mjs sync';
  mkdirSync(join(modes, 'scripts'), { recursive: true });
  mkdirSync(join(modes, 'src', 'a'), { recursive: true });
  mkdirSync(join(modes, 'src', 'b'), { recursive: true });
  mkdirSync(join(modes, 'project-docs', '98 System'), { recursive: true });
  mkdirSync(join(modes, 'project-docs', '40 Engineering'), { recursive: true });
  for (const file of ['docs-manifest.mjs', 'context-index-lib.mjs', 'record-lib.mjs']) cpSync(join(ROOT, 'scripts', file), join(modes, 'scripts', file));
  writeFileSync(join(modes, 'src', 'a', 'x.txt'), 'a0\n');
  writeFileSync(join(modes, 'src', 'b', 'x.txt'), 'b0\n');
  for (const id of required) writeFileSync(join(modes, 'project-docs', '40 Engineering', `${id}.md`), `# ${id}\n`);
  writeModes({ version: 1, hub: 'project-docs', domains: required.map((id) => ({ id, path: `40 Engineering/${id}.md`, status: 'current', sources: sourcesOf[id] || ['scripts/**'] })) });
  git(['init', '--quiet', '-b', 'main'], modes);
  const clean = modesBytes();
  let r = both(['check']);
  check('retired: a manifest with no retired item checks clean', r.status === 0 && r.out.includes('ok documentation manifest (11 domains)'), r.all);
  r = both(['sync']);
  check('retired: sync on a clean manifest removes nothing and keeps every byte', r.status === 0 && modesBytes() === clean
    && r.out.includes('removed 0 retired key(s) and 0 digest file(s)') && !existsSync(digestsDir), r.all);
  const seed = commitAll('seed');
  writeFileSync(join(modes, 'src', 'a', 'x.txt'), 'a1\n');
  writeFileSync(join(modes, 'project-docs', '40 Engineering', 'architecture.md'), '# architecture\n\nEdited.\n');
  r = both(['check']);
  check('retired: a source edit and a page edit leave check at exit 0, with no digest to drift', r.status === 0, r.all);
  resetTo(seed);

  // Each retired item alone fails check with the sync hint and is not an unknown key. sync removes it.
  for (const [label, mutate, line] of [
    ['top-level digestStore', (m) => { m.digestStore = 'files'; }, 'manifest carries retired key digestStore'],
    ['top-level digestRule', (m) => { m.digestRule = 'git-clean-object-v1'; }, 'manifest carries retired key digestRule'],
    ['a digestRule no script knows', (m) => { m.digestRule = 'sha1'; }, 'manifest carries retired key digestRule'],
    ['domain sourceDigest', (m) => { m.domains[0].sourceDigest = 'a'.repeat(64); }, 'architecture carries retired key sourceDigest'],
    ['domain contentDigest', (m) => { m.domains[0].contentDigest = ''; }, 'architecture carries retired key contentDigest'],
  ]) {
    const manifest = JSON.parse(clean); mutate(manifest); writeModes(manifest);
    r = both(['check']);
    check(`retired: ${label} fails check and names sync as the fix`, r.status === 1 && r.all.includes(`${line}; ${SYNC_HINT} to remove it`) && !r.all.includes('unknown key'), r.all);
    r = both(['sync']);
    check(`retired: sync removes ${label} and check then passes`, r.status === 0 && modesBytes() === clean && r.out.includes('removed 1 retired key(s)') && both(['check']).status === 0, r.all);
  }
  for (const [label, file] of [['a digest file', 'architecture.source.0123456789abcdef'], ['a file of any name in a subfolder', 'sub/notes.txt']]) {
    mkdirSync(join(digestsDir, file, '..'), { recursive: true });
    writeFileSync(join(digestsDir, file), 'x\n');
    r = both(['check']);
    check(`retired: ${label} left under 98 System/Digests fails check and names sync as the fix`, r.status === 1
      && r.all.includes('1 retired digest file(s) remain under project-docs/98 System/Digests/') && r.all.includes(`${SYNC_HINT} to delete them`), r.all);
    r = both(['sync']);
    check(`retired: sync deletes ${label} and the folder, and check then passes`, r.status === 0 && !existsSync(digestsDir)
      && r.out.includes('and 1 digest file(s)') && modesBytes() === clean && both(['check']).status === 0, r.all);
  }

  // A manifest of the stamped design: both top-level keys, both keys on every domain, and 22 digest files.
  const stamped = JSON.parse(clean);
  stamped.digestStore = 'files'; stamped.digestRule = 'git-clean-object-v1';
  for (const domain of stamped.domains) Object.assign(domain, { sourceDigest: 'a'.repeat(64), contentDigest: 'b'.repeat(64) });
  writeModes(stamped);
  mkdirSync(digestsDir, { recursive: true });
  for (const id of required) for (const kind of ['source', 'content']) writeFileSync(join(digestsDir, `${id}.${kind}.${'c'.repeat(16)}`), `${'c'.repeat(64)}\n`);
  const stampedRev = commitAll('stamped design');
  const stampedBytes = modesBytes();
  r = both(['check']);
  check('retired: check lists every retired item of a stamped manifest', r.status === 1 && r.all.includes('manifest carries retired key digestStore')
    && r.all.includes('manifest carries retired key digestRule') && required.every((id) => r.all.includes(`${id} carries retired key sourceDigest`) && r.all.includes(`${id} carries retired key contentDigest`))
    && r.all.includes('22 retired digest file(s)') && r.all.split('\n').filter((l) => l.startsWith('  - ')).length === 25, r.all);
  r = both(['check', '--index']);
  check('retired: check --index fails on a stamped manifest in the index', r.status === 1 && r.all.includes('manifest carries retired key digestStore'), r.all);
  r = both(['plan']);
  check('retired: plan does not depend on digests and runs on a stamped manifest', r.status === 0 && JSON.parse(r.out).hub === 'project-docs', r.all);
  r = both(['sync']);
  check('retired: sync removes every retired key and file and writes the canonical manifest', r.status === 0 && modesBytes() === clean && !existsSync(digestsDir)
    && r.out.includes('ok documentation manifest synced (11 domains, removed 24 retired key(s) and 22 digest file(s))'), r.all);
  r = both(['check']);
  check('retired: check passes after sync while the deletions are unstaged', r.status === 0, r.all);
  check('retired: check --index still fails until the sync is staged', both(['check', '--index']).status === 1, both(['check', '--index']).all);
  r = both(['sync']);
  check('retired: sync is idempotent', r.status === 0 && modesBytes() === clean && r.out.includes('removed 0 retired key(s) and 0 digest file(s)'), r.all);
  git(['add', '-A'], modes);
  check('retired: check --index passes once the sync is staged', both(['check', '--index']).status === 0, both(['check', '--index']).all);
  const unstagedKey = JSON.parse(clean); unstagedKey.digestRule = 'raw-bytes-v1'; writeModes(unstagedKey);
  check('retired: check --index reads the staged manifest, not an unstaged retired key', both(['check']).status === 1 && both(['check', '--index']).status === 0, both(['check', '--index']).all);

  // sync accepts and ignores the flags of the stamped design, so an older caller does not fail on one.
  for (const flags of [['--base', 'no-such-ref'], ['--all'], ['--index'], ['--only', 'no-such-domain'], ['--attested', 'no-such-rev'],
    ['--attested', `${seed},`], ['--attested', seed, '--all'], ['--base', seed, '--all', '--index', '--only', 'atlas', '--attested', `${seed},${stampedRev}`]]) {
    resetTo(stampedRev);
    r = both(['sync', ...flags]);
    check(`retired: sync ${flags.join(' ')} is ignored and still removes the store`, r.status === 0 && modesBytes() === clean && !existsSync(digestsDir) && both(['check']).status === 0, r.all);
  }
  resetTo(stampedRev);
  both(['sync', '--index']);
  check('retired: sync --index edits the working tree and leaves the index alone', git(['diff', '--cached', '--name-only'], modes) === '' && modesBytes() === clean, git(['diff', '--cached', '--name-only'], modes));

  // sync refuses a structurally invalid manifest and then removes nothing.
  resetTo(stampedRev);
  const invalid = JSON.parse(stampedBytes); invalid.domains[0].status = 'bogus'; writeModes(invalid);
  const invalidBytes = modesBytes();
  r = both(['sync']);
  check('retired: sync refuses a structural error and removes no retired key or file', r.status === 1 && r.all.includes('architecture has invalid status')
    && !r.all.includes('retired') && modesBytes() === invalidBytes && readdirSync(digestsDir).length === 22, r.all);
  r = both(['check']);
  check('retired: check reports the structural error and the retired items together', r.status === 1 && r.all.includes('architecture has invalid status') && r.all.includes('manifest carries retired key digestStore'), r.all);
  r = both(['plan']);
  check('retired: plan still refuses a structural error', r.status === 1 && r.all.includes('architecture has invalid status'), r.all);
  resetTo(seed);

  for (const [name, args, code] of [
    ['--attested is sync only', ['check', '--attested', seed], 2],
    ['--only is sync only', ['check', '--only', 'atlas'], 2],
    ['--index is not valid for plan', ['plan', '--index'], 2],
    ['a value flag without its value is a usage error', ['sync', '--base'], 2],
    ['an unknown subcommand is a usage error', ['stamp'], 2],
  ]) { r = both(args); check(name, r.status === code, r.all); }
  r = both(['migrate']);
  check('migrate is retired, exits 2, and names sync', r.status === 2 && r.all.includes('migrate is retired') && r.all.includes(SYNC_HINT) && modesBytes() === clean, r.all);

  // Run retention tiers: age from the YYYY-MM-DD name prefix, mtime when the name has no valid date,
  // and the day constants pinned on both sides of each boundary. The fixture "today" is 2026-10-07.
  check('the tier constants keep the documented ages', RUN_TIER_DAYS.active === 30 && RUN_TIER_DAYS.distillReady === 180, JSON.stringify(RUN_TIER_DAYS));
  const DAY = 86_400_000; const NOW = Date.UTC(2026, 9, 7, 12);
  const dated = (days) => `${new Date(NOW - days * DAY).toISOString().slice(0, 10)}-run`;
  for (const [days, tier] of [[0, 'active'], [30, 'active'], [31, 'distill-ready'], [180, 'distill-ready'], [181, 'archive'], [400, 'archive']]) {
    const got = runRetentionTier(dated(days), 0, NOW);
    check(`a name dated ${days} days ago is ${tier}`, got.tier === tier && got.ageDays === days && got.source === 'name', JSON.stringify(got));
  }
  const lateSameDay = runRetentionTier('2026-10-07-run', 0, Date.UTC(2026, 9, 7, 23, 59));
  check('age counts whole UTC days, so a same-day run is age 0 at 23:59', lateSameDay.ageDays === 0 && lateSameDay.tier === 'active', JSON.stringify(lateSameDay));
  check('a future-dated name clamps to age 0', runRetentionTier('2026-12-25-run', 0, NOW).ageDays === 0, 'future');
  check('a date prefix followed by a space still dates the folder', runRetentionTier('2026-09-13 audit', 0, NOW).source === 'name', 'space');
  check('the name date wins over a fresh mtime', runRetentionTier('2026-01-01-old', NOW, NOW).tier === 'archive', 'name over mtime');
  const undated = runRetentionTier('scratch', NOW - 3 * DAY, NOW);
  check('an undated name uses the mtime', undated.source === 'mtime' && undated.ageDays === 3 && undated.tier === 'active', JSON.stringify(undated));
  check('the mtime fallback uses the same boundaries', [30, 31, 180, 181].map((days) => runRetentionTier('scratch', NOW - days * DAY, NOW).tier).join()
    === 'active,distill-ready,distill-ready,archive', 'mtime boundaries');
  for (const bad of ['2026-02-30-run', '2026-13-01-run', '2026-9-1-run', '20260901-run', '12026-09-01-run', '2026-09-011-run']) {
    check(`${bad} is not a valid date prefix and falls back to mtime`, runRetentionTier(bad, NOW - 40 * DAY, NOW).source === 'mtime', bad);
  }
  check('a path argument ages by its last segment', runRetentionTier('project-docs/80 Runs/2026-08-01-x', 0, NOW).name === '2026-08-01-x', 'basename');

  const runsHub = join(modes, 'project-docs', '80 Runs');
  const expected = {
    '2026-10-07-today': 'active/0/name', '2026-09-07-edge-active': 'active/30/name', '2026-09-06-edge-ready': 'distill-ready/31/name',
    '2026-04-10-edge-ready-top': 'distill-ready/180/name', '2026-04-09-edge-archive': 'archive/181/name',
    'undated-fresh': 'active/6/mtime', 'undated-old': 'archive/644/mtime', '2026-02-30-bad-date': 'distill-ready/67/mtime',
  };
  const stamps = { 'undated-fresh': '2026-10-01T12:00:00Z', 'undated-old': '2025-01-01T12:00:00Z', '2026-02-30-bad-date': '2026-08-01T12:00:00Z' };
  for (const name of Object.keys(expected)) {
    mkdirSync(join(runsHub, name), { recursive: true });
    writeFileSync(join(runsHub, name, 'RUN_LOG.md'), '# log\n');
    if (stamps[name]) utimesSync(join(runsHub, name), new Date(stamps[name]), new Date(stamps[name]));
  }
  writeFileSync(join(runsHub, 'INDEX.md'), '# index\n');
  const listing = readdirSync(runsHub, { recursive: true }).sort().join('|');
  const got = Object.fromEntries(listRunTiers(runsHub, NOW).map((row) => [row.name, `${row.tier}/${row.ageDays}/${row.source}`]));
  check('the fixture runs get the expected tiers, ages, and sources', Object.keys(expected).every((name) => got[name] === expected[name])
    && Object.keys(got).length === Object.keys(expected).length, JSON.stringify(got));
  r = both(['runs', '--now', '2026-10-07']);
  const lineOf = (name) => r.out.split('\n').find((line) => line.endsWith(` ${name}`)) || '';
  const tierOf = (name) => { const at = r.out.indexOf(lineOf(name)); return ['active', 'distill-ready', 'archive'].filter((tier) => r.out.indexOf(`${tier} (`) <= at).pop(); };
  check('runs prints each folder under its tier with age and source, and skips plain files', r.status === 0
    && r.out.includes('active (3)') && r.out.includes('distill-ready (3)') && r.out.includes('archive (2)') && !r.out.includes('INDEX.md')
    && Object.keys(expected).every((name) => tierOf(name) === expected[name].split('/')[0] && lineOf(name).includes(`${expected[name].split('/')[1]}d  ${expected[name].split('/')[2]}`)), r.all);
  check('runs changes nothing on disk', readdirSync(runsHub, { recursive: true }).sort().join('|') === listing, 'listing changed');
  for (const [name, args] of [['--now is runs only', ['check', '--now', '2026-10-07']], ['runs rejects --all', ['runs', '--all']],
    ['runs rejects --index', ['runs', '--index']], ['--now rejects a non-date', ['runs', '--now', 'today']],
    ['--now rejects an impossible date', ['runs', '--now', '2026-02-30']]]) {
    r = both(args); check(name, r.status === 2, r.all);
  }
  resetTo(seed);

  // Deleted tracked file: `git ls-files -co` still lists a tracked file that is gone from disk while
  // the deletion is unstaged. The working snapshot must drop it, so check never reads a missing file.
  // An uncaught exception also exits 1, so every case asserts the verdict line and the absence of an
  // error trace.
  {
    const noTrace = (res) => !res.all.includes('ENOENT') && !/\n\s+at /.test(res.all);
    const guides = join(modes, 'project-docs', '40 Engineering', 'guides');
    mkdirSync(guides);
    renameSync(`${guides}.md`, join(guides, 'a.md'));
    writeFileSync(join(guides, 'b.md'), '# b\n');
    const manifest = JSON.parse(modesBytes());
    manifest.domains.find((d) => d.id === 'guides').path = '40 Engineering/guides';
    writeModes(manifest);
    writeFileSync(join(modes, 'src', 'a', 'y.txt'), 'y\n');
    commitAll('deleted base');
    check('deleted source: the fixture checks', both(['check']).status === 0, both(['check']).all);
    rmSync(join(modes, 'src', 'a', 'y.txt'));
    r = both(['check']);
    check('deleted source: an unstaged deletion of one of several matches leaves check at exit 0, with no error trace', r.status === 0 && noTrace(r), r.all);
    r = both(['check', '--index']);
    check('deleted source: check --index reads the index and stays exit 0', r.status === 0, r.all);
    r = both(['plan']);
    const plannedArch = r.status === 0 ? JSON.parse(r.out).domains.find((d) => d.id === 'architecture') : undefined;
    check('deleted source: plan lists the deleted file as an affected source', noTrace(r) && JSON.stringify(plannedArch?.affectedSources) === '["src/a/y.txt"]', r.all);
    rmSync(join(guides, 'b.md'));
    r = both(['check']);
    check('deleted content: a folder domain with one file left still checks', r.status === 0 && noTrace(r), r.all);
    rmSync(join(guides, 'a.md'));
    r = both(['check']);
    check('deleted content: a folder domain with every file gone is missing or empty', r.status === 1 && noTrace(r)
      && r.all.includes('guides target is missing or empty: 40 Engineering/guides'), r.all);
    rmSync(join(modes, 'src', 'b', 'x.txt'));
    r = both(['check']);
    check('deleted source: a pattern whose only match is deleted is a dead pattern, not a read error', r.status === 1 && noTrace(r)
      && r.all.includes("contracts source pattern 'src/b/**' matches no repository files"), r.all);
    resetTo(seed);
  }

  // Scope precision: per-entry dead checks, exclusions `!<glob>`, and path-only `paths:<prefix>@<depth>`.
  {
    const dir = join(work, 'scope');
    const manifestFile = join(dir, 'project-docs', '98 System', 'DOCS_MANIFEST.json');
    for (const sub of ['scripts', 'src/keep', 'src/gen', 'src/tree/sub/deep', 'project-docs/98 System', 'project-docs/40 Engineering']) mkdirSync(join(dir, sub), { recursive: true });
    for (const file of ['docs-manifest.mjs', 'context-index-lib.mjs', 'record-lib.mjs']) cpSync(join(ROOT, 'scripts', file), join(dir, 'scripts', file));
    const seedFiles = { 'src/keep/a.txt': 'a\n', 'src/gen/b.txt': 'b\n', 'src/tree/x.txt': 'x\n', 'src/tree/sub/y.txt': 'y\n', 'src/tree/sub/deep/z.txt': 'z\n' };
    for (const [file, text] of Object.entries(seedFiles)) writeFileSync(join(dir, file), text);
    for (const id of required) writeFileSync(join(dir, 'project-docs', '40 Engineering', `${id}.md`), `# ${id}\n`);
    git(['init', '--quiet', '-b', 'main'], dir);
    const tool = (args) => {
      const p = spawnSync(process.execPath, [join(dir, 'scripts', 'docs-manifest.mjs'), ...args, '--root', dir], { cwd: dir, encoding: 'utf8' });
      return { status: p.status, out: p.stdout, all: `${p.stdout}${p.stderr}` };
    };
    const commitIn = (message) => { git(['add', '-A'], dir); git([...ident, 'commit', '-qm', message], dir); };
    const bytesNow = () => readFileSync(manifestFile, 'utf8');
    const setSources = (sources) => writeFileSync(manifestFile, `${JSON.stringify({
      version: 1, hub: 'project-docs',
      domains: required.map((id) => ({ id, path: `40 Engineering/${id}.md`, status: 'current', sources: { architecture: sources, contracts: ['src/keep/**'] }[id] || ['scripts/**'] })),
    }, null, 2)}\n`);
    const deadLine = (pattern) => `architecture source pattern '${pattern}' matches no repository files`;
    const restore = () => { git(['checkout', '--', 'src'], dir); git(['clean', '-fdq', '--', 'src'], dir); };

    setSources(['src/keep/**', 'src/typo/**']);
    let bytes = bytesNow();
    r = tool(['check']);
    check('scope: one dead pattern among live ones fails check, naming the domain and the pattern', r.status === 1 && r.all.includes(deadLine('src/typo/**'))
      && !r.all.includes(deadLine('src/keep/**')) && !r.all.includes('architecture source patterns match no repository files'), r.all);
    r = tool(['sync']);
    check('scope: sync refuses a dead pattern and writes nothing', r.status === 1 && r.all.includes(deadLine('src/typo/**')) && bytesNow() === bytes, r.all);
    r = tool(['plan']);
    check('scope: plan refuses a dead pattern', r.status === 1 && r.all.includes(deadLine('src/typo/**')), r.all);
    setSources(['src/typo/**']);
    r = tool(['check']);
    check('scope: an all-dead domain keeps the whole-domain error', r.status === 1 && r.all.includes('architecture source patterns match no repository files') && r.all.includes(deadLine('src/typo/**')), r.all);
    setSources(['src/**', '!src/none/**']);
    bytes = bytesNow();
    r = tool(['check']);
    check('scope: a dead exclusion fails check with the same error', r.status === 1 && r.all.includes(deadLine('!src/none/**')), r.all);
    r = tool(['sync']);
    check('scope: sync refuses a dead exclusion and writes nothing', r.status === 1 && r.all.includes(deadLine('!src/none/**')) && bytesNow() === bytes, r.all);
    setSources(['!src/gen/**']);
    r = tool(['check']);
    check('scope: a domain of exclusions only is a structural error', r.status === 1 && r.all.includes('architecture needs an include or path-only source entry'), r.all);
    for (const entry of ['paths:src/tree@0', 'paths:src/tree@33', 'paths:src/tree@01', 'paths:src/*@1', 'paths:../src@1', 'paths:src/tree/@1', 'paths:src/tree', 'paths:@2']) {
      setSources(['src/keep/**', entry]);
      r = tool(['sync']);
      check(`scope: the malformed path-only entry ${entry} is a structural error naming it`, r.status === 1 && r.all.includes(`architecture has a malformed path-only source entry '${entry}'`), r.all);
    }
    setSources(['src/keep/**', 'paths:src/none@1']);
    r = tool(['check']);
    check('scope: a path-only entry with no file below its prefix is dead', r.status === 1 && r.all.includes(deadLine('paths:src/none@1')), r.all);

    // Exclusions.
    setSources(['src/**', '!src/gen/**']);
    r = tool(['sync']);
    commitIn('exclusion base');
    check('scope: an exclusion domain syncs and checks', r.status === 0 && tool(['check']).status === 0, r.all);
    writeFileSync(join(dir, 'src', 'gen', 'b.txt'), 'b1\n');
    writeFileSync(join(dir, 'src', 'keep', 'a.txt'), 'a1\n');
    r = tool(['check']);
    check('scope: changed included and excluded sources leave check at exit 0', r.status === 0, r.all);
    r = tool(['plan']);
    const planned = r.status === 0 ? JSON.parse(r.out).domains : [];
    const arch = planned.find((d) => d.id === 'architecture'); const contracts = planned.find((d) => d.id === 'contracts');
    check('scope: plan shows exclusions and leaves out the excluded changed file', JSON.stringify(arch?.exclusions) === '["src/gen/**"]'
      && JSON.stringify(arch?.affectedSources) === '["src/keep/a.txt"]' && JSON.stringify(arch?.excludedSources) === '["src/gen/b.txt"]'
      && !('pathSources' in (arch || {})), r.all);
    git(['checkout', '--', 'src/keep'], dir);
    const onlyExcluded = JSON.parse(tool(['plan']).out).domains.find((d) => d.id === 'architecture');
    check('scope: plan keeps a domain whose only changed sources are excluded', JSON.stringify(onlyExcluded?.affectedSources) === '[]'
      && JSON.stringify(onlyExcluded?.excludedSources) === '["src/gen/b.txt"]', JSON.stringify(onlyExcluded));
    check('scope: plan adds no key to a domain that declares neither form', JSON.stringify(Object.keys(contracts || {})) === '["id","path","affectedSources","status"]', r.all);
    restore();

    // Path-only.
    setSources(['paths:src/tree@2']);
    r = tool(['sync']);
    commitIn('path-only base');
    check('scope: a path-only domain syncs and checks', r.status === 0 && tool(['check']).status === 0, r.all);
    renameSync(join(dir, 'src', 'tree', 'x.txt'), join(dir, 'src', 'tree', 'x2.txt'));
    check('scope: a rename under a path-only prefix leaves check at exit 0', tool(['check']).status === 0, tool(['check']).all);
    restore();
    rmSync(join(dir, 'src', 'tree'), { recursive: true });
    r = tool(['check']);
    check('scope: deleting every file under a path-only prefix makes the entry dead', r.status === 1 && r.all.includes(deadLine('paths:src/tree@2'))
      && r.all.includes('architecture source patterns match no repository files'), r.all);
    check('scope: check --index still sees the staged files under the prefix', tool(['check', '--index']).status === 0, tool(['check', '--index']).all);
    restore();

    // plan lists a new file two segments below a depth-1 prefix: it adds a folder the entry names.
    setSources(['paths:src/tree@1']);
    r = tool(['sync']);
    commitIn('path-only depth-1 base');
    check('scope: a depth-1 path-only domain syncs and checks', r.status === 0 && tool(['check']).status === 0, r.all);
    mkdirSync(join(dir, 'src', 'tree', 'newdir'));
    writeFileSync(join(dir, 'src', 'tree', 'newdir', 'f.txt'), 'f\n');
    r = tool(['plan']);
    const deepArch = r.status === 0 ? JSON.parse(r.out).domains.find((d) => d.id === 'architecture') : undefined;
    check('scope: plan lists a file below the path-only depth in affectedSources', JSON.stringify(deepArch?.affectedSources) === '["src/tree/newdir/f.txt"]'
      && JSON.stringify(deepArch?.pathSources) === '["paths:src/tree@1"]', r.all);
    restore();
  }

  // Page digest helpers. check-vault-standard.mjs imports them to digest the sources a state page
  // declares. One commit is cloned twice, once with LF and once with CRLF working files (`* text=auto`
  // plus core.eol, so the result does not depend on this machine's git config). The pinned literals
  // are the digests the stamped design gave a domain whose only source was src/a/x.txt, under each rule.
  {
    const CLEAN = 'git-clean-object-v1';
    const seedDir = join(work, 'rule-seed');
    for (const [path, text] of Object.entries({ '.gitattributes': '* text=auto\n', 'src/a/x.txt': 'line one\nline two\n' })) {
      mkdirSync(join(seedDir, path, '..'), { recursive: true }); writeFileSync(join(seedDir, path), text);
    }
    git(['init', '--quiet', '-b', 'main'], seedDir);
    git(['add', '-A'], seedDir);
    git([...ident, 'commit', '-qm', 'seed'], seedDir);
    const checkout = (eol) => {
      const dir = join(work, `rule-${eol}`);
      execFileSync('git', ['clone', '-q', '-c', 'core.autocrlf=false', '-c', `core.eol=${eol}`, seedDir, dir], { encoding: 'utf8' });
      return dir;
    };
    const lf = checkout('lf'); const crlf = checkout('crlf');
    const bytesOf = (dir, path) => readFileSync(join(dir, path), 'utf8');
    check('digest rule: the two checkouts hold different bytes for one commit', bytesOf(crlf, 'src/a/x.txt') === 'line one\r\nline two\r\n' && bytesOf(lf, 'src/a/x.txt') === 'line one\nline two\n'
      && git(['rev-parse', 'HEAD'], lf) === git(['rev-parse', 'HEAD'], crlf) && git(['status', '--porcelain'], crlf) === '', JSON.stringify(bytesOf(crlf, 'src/a/x.txt')));
    const sample = ['src/a/x.txt'];
    check('digest rule: hashPaths keeps the pinned raw digest', hashPaths(lf, sample) === 'b000e9d871382b4349c79f8bffbbdf69009c2a58cae6718e4bc8564fbbb5aa7c', hashPaths(lf, sample));
    check('digest rule: digestPaths with the clean-object rule keeps the pinned digest', digestPaths(lf, sample, CLEAN) === '4e6696e1839ffdd1ba50b56e7f24db4938b81ddec07da8a70f9e0421bf54b7ab', digestPaths(lf, sample, CLEAN));
    check('digest rule: digestPaths with the raw rule equals hashPaths', digestPaths(crlf, sample, 'raw-bytes-v1') === hashPaths(crlf, sample) && digestPaths(crlf, sample) === hashPaths(crlf, sample)
      && hashPaths(crlf, sample) !== hashPaths(lf, sample), '');
    check('digest rule: digestPaths with the clean-object rule is the same on both checkouts', digestPaths(crlf, sample, CLEAN) === digestPaths(lf, sample, CLEAN) && digestPaths(lf, sample, CLEAN) !== hashPaths(lf, sample), '');
    let refused = false; try { digestPaths(lf, sample, 'sha1'); } catch { refused = true; }
    check('digest rule: digestPaths refuses an unknown rule', refused, '');
    check('digest rule: digestRuleOf defaults to raw and returns null for an unknown value', digestRuleOf({}) === 'raw-bytes-v1' && digestRuleOf({ digestRule: CLEAN }) === CLEAN
      && digestRuleOf({ digestRule: 'sha1' }) === null && digestRuleOf({ digestRule: null }) === null && DIGEST_RULES.join() === `raw-bytes-v1,${CLEAN}`, '');
  }
} finally { rmSync(work, { recursive: true, force: true }); }
if (failures.length) { console.error(`\n${failures.join('\n')}`); process.exit(1); }
console.log('\ndocs-manifest eval passed');
