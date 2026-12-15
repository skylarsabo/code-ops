#!/usr/bin/env node
// Regression eval for scripts/context-query.mjs, scripts/symbol-lib.mjs, and the opt-in
// PostToolUse hook plugins/code-ops-suite/hooks/index-refresh.mjs.
//
//   node evals/context-query/run.mjs
//
// Builds a throwaway git repository from fixture/ in the OS temp dir, points the index store at
// a temp dir through CODE_OPS_INDEX_DIR, and pins the contract:
//   - refresh indexes every tracked code file and re-parses only what changed;
//   - find answers exact names, `path:name` pins, and --fuzzy substrings;
//   - read returns only fresh, unambiguous indexed spans within a UTF-8 byte budget;
//   - ranges validates every live selection before printing the largest whole prefix that fits;
//   - callers resolves same-file first, then an imported name (an `as` alias included), and a
//     local shadow never claims a call meant for the import;
//   - callees lists a body's calls with their resolution and marks builtins unresolved;
//   - Python relative imports resolve;
//   - blast lists importers by depth and definitions with caller counts;
//   - the shared extraction in symbol-lib.mjs resolves a relative Go import and a Rust `mod`
//     declaration, so blast sees the importer in both;
//   - explore ranks definitions, then lines, stops at --budget with BUDGET_EXCEEDED, and
//     --with-source appends bodies within the budget;
//   - a file edited after the index carries a stale banner until refreshed, and
//     --no-stale-check suppresses it;
//   - unknown symbols exit 1, bad flags exit 2, --json parses;
//   - the hook is on by default, silent under off, re-indexes the edited file, and fails open;
//   - a byte-identical vendored copy under plugins/*/scripts/ is indexed once;
//   - `--provider none` spawns nothing, a missing provider says so on stderr and still indexes,
//     and a provider definition joins a file only on a line the rules left free.

import { spawnSync } from 'node:child_process';
import { chmodSync, cpSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { tally } from '../harness.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, '..', '..');
const query = join(root, 'scripts', 'context-query.mjs');
const hook = join(root, 'plugins', 'code-ops-suite', 'hooks', 'index-refresh.mjs');
const { fails, expect } = tally();

const work = mkdtempSync(join(tmpdir(), 'context-query-'));
const store = mkdtempSync(join(tmpdir(), 'context-index-'));
const providerStore = mkdtempSync(join(tmpdir(), 'context-index-provider-'));
const stubStore = mkdtempSync(join(tmpdir(), 'context-index-stub-'));
const stubBin = mkdtempSync(join(tmpdir(), 'context-ctags-bin-'));
const env = { ...process.env, CODE_OPS_INDEX_DIR: store };
delete env.CODE_OPS_INDEX;
const git = (...args) => {
  const r = spawnSync('git', ['-c', 'user.name=q', '-c', 'user.email=q@example.invalid', '-c', 'core.autocrlf=false', ...args], { cwd: work, encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`git ${args[0]} failed: ${r.stderr}`);
  return r.stdout.trim();
};
const q = (...args) => spawnSync('node', [query, ...args], { cwd: work, encoding: 'utf8', env });
const qj = (...args) => { const r = q(...args, '--json'); let j = null; try { j = JSON.parse(r.stdout); } catch { /* reported by caller */ } return { r, j }; };

try {
  git('init', '-q');
  cpSync(join(here, 'fixture'), work, { recursive: true });
  git('add', '-A');
  git('commit', '-q', '-m', 'fixture');

  // ---------------------------------------------------------------- ranges, before any index exists
  const live = join(work, 'src/text.js');
  const original = readFileSync(live);
  const wideLine = 'é'.repeat(140);
  writeFileSync(live, `${wideLine}\r\nlive edit\r\nlast line\r\n`);
  const spans = ['src/text.js:2-3', 'src/text.js:1-1', 'src/lib/page.js:1-1'];
  const ranges = qj('ranges', ...spans);
  expect(ranges.r.status === 0 && ranges.j?.complete === true && ranges.j.omitted === 0
    && ranges.j.results.map(row => row.range).join() === spans.join()
    && ranges.j.results[0].lines.join('\n') === 'live edit\nlast line'
    && ranges.j.results[1].lines[0] === wideLine && ranges.j.results[2].lines[0] === 'export const MAX_PAGE = 10;',
  'ranges reads inclusive working-tree lines in priority order across files');
  const prefix = '--- src/text.js:2-3\n2 live edit\n3 last line\n';
  const oneRange = q('ranges', spans[0]);
  expect(oneRange.status === 0 && oneRange.stdout === prefix, 'one range keeps original line numbers');
  for (const flags of [[], ['--json']]) {
    const answer = flags.length ? ranges.r : q('ranges', ...spans);
    const bytes = Buffer.byteLength(answer.stdout);
    const exact = q('ranges', ...spans, ...flags, '--budget', String(bytes));
    expect(exact.status === 0 && exact.stdout === answer.stdout, 'ranges fits an exact UTF-8 budget');
    const request = ['ranges', ...spans, '--budget', '200'];
    const { r: limited, j: partial } = flags.length ? qj(...request) : { r: q(...request) };
    expect(limited.status === 1 && Buffer.byteLength(limited.stdout) <= 200 && (flags.length
      ? partial?.complete === false && partial.omitted === 2
        && JSON.stringify(partial.results) === JSON.stringify(ranges.j?.results.slice(0, 1))
      : limited.stdout === prefix + '!! BUDGET_EXCEEDED: 2 omitted, resume at selection 2\n'),
    'ranges stops before a wide second selection even when the third fits');
    const short = q('ranges', ...spans, ...flags, '--budget', String(bytes - 1));
    expect(short.status === 1 && Buffer.byteLength(short.stdout) < bytes && !short.stdout.includes('MAX_PAGE'),
      'ranges charges the final newline and the full UTF-8 width');
  }
  const noFit = qj('ranges', spans[1], spans[0], '--budget', '200');
  expect(noFit.r.status === 1 && noFit.j?.complete === false && noFit.j.omitted === 2 && !noFit.j.results.length,
    'an oversized first range yields an empty prefix');
  const eightRanges = [...spans, ...[2, 3, 4, 5, 6].map(n => `src/lib/page.js:${n}-${n}`)];
  expect(qj('ranges', ...eightRanges).j?.results.length === 8, 'eight distinct selections fit');
  writeFileSync(join(work, 'loose.js'), 'untracked\n');
  for (const invalid of [
    [], [...eightRanges, 'src/text.js:2-2'], [spans[0], spans[0]], [spans[0], '--fuzzy'],
    ...['src/../src/text.js:1-1', 'loose.js:1-1', 'README.md:1-1', 'src/text.js:0-1', 'src/text.js:2-1',
      'src/text.js:2', 'src/text.js:3-4'].map(bad => [spans[0], spans[1], bad]),
  ]) {
    const refused = q('ranges', ...invalid, '--json', '--budget', '200');
    expect(refused.status === 2 && !refused.stdout && !refused.stderr.includes('live edit'),
      `invalid ranges withhold all source even beyond the budget: ${invalid.join(' ')}`);
  }
  for (const invalid of [
    ['--budget', '9007199254740992'], ['--budget', '500', '--budget', '800'], ['--json', '--json'],
  ]) {
    const refused = q('ranges', spans[0], ...invalid);
    expect(refused.status === 2 && !refused.stdout, 'unsafe budgets and repeated options withhold source');
  }
  writeFileSync(live, 'live edit\n'.repeat(35000));
  const tooLong = 'src/text.js:1-35000';
  const overflow = q('ranges', tooLong, 'src/text.js:35001-35001', '--budget', '200');
  expect(overflow.status === 2 && !overflow.stdout, 'a range beyond the budget must still exist');
  for (const badBytes of [Buffer.from([0xff]), Buffer.from([0]), Buffer.alloc(512 * 1024 + 1, 65)]) {
    writeFileSync(live, badBytes);
    const refused = q('ranges', spans[2], spans[1], '--json');
    expect(refused.status === 2 && !refused.stdout && !refused.stderr.includes('MAX_PAGE'),
      'malformed UTF-8, binary and oversized files withhold earlier source');
  }
  rmSync(join(work, 'loose.js'));
  writeFileSync(live, original);
  console.log('ok   ranges validates all selections and budgets whole live spans without an index');

  // ---------------------------------------------------------------- refresh
  const cold = qj('read', 'src/text.js:slugify');
  expect(cold.r.status === 1 && cold.j?.error === 'NO_INDEX' && !cold.j.complete, 'read needs an existing index');
  const first = qj('refresh');
  expect(first.r.status === 0 && first.j?.files === 11 && first.j.parsed === 11, `refresh must index the eleven code files, got ${first.r.stdout}${first.r.stderr}`);
  const again = qj('refresh');
  expect(again.j?.parsed === 0 && again.j.reused === 11, `a second refresh must reuse every entry, got ${again.r.stdout}`);
  console.log('ok   refresh indexes eleven files and reuses them unchanged');

  // ---------------------------------------------------------------- find
  const found = qj('find', 'slugify');
  expect(found.j?.definitions.length === 2 && found.j.definitions.every((d) => d.name === 'slugify'), `find slugify must return the two definitions, got ${found.r.stdout}`);
  const pinned = qj('find', 'src/text.js:slugify');
  expect(pinned.j?.definitions.length === 1 && pinned.j.definitions[0].file === 'src/text.js' && pinned.j.definitions[0].end === 3, `a path:name pin returns one definition with its span, got ${pinned.r.stdout}`);
  const fuzzy = qj('find', 'slug', '--fuzzy');
  expect(fuzzy.j?.definitions.length === 2, `--fuzzy slug finds both slugify definitions, got ${fuzzy.r.stdout}`);
  const missing = q('find', 'nothingHere');
  expect(missing.status === 1 && /no definition named nothingHere/.test(missing.stdout), `an unknown symbol exits 1, got ${missing.status}: ${missing.stdout}`);
  console.log('ok   find answers names, pins, fuzzy matches, and unknowns');

  const pins = ['src/text.js:helper', 'src/text.js:slugify', 'src/text.js:truncate'];
  const group = qj('find', ...pins);
  expect(group.r.status === 0 && group.j?.complete === true && group.j.stale.length === 0
    && group.j.results.length === pins.length && group.j.results.every((row, i) =>
      row.symbol === pins[i] && row.status === 'found' && row.definitions.length === 1
      && row.definitions[0].line === [9, 1, 5][i]), 'grouped find returns one exact match per pin in request order');
  const suffix = qj('find', 'text.js:slugify');
  expect(suffix.r.status === 0 && suffix.j?.symbol === 'text.js:slugify' && !('results' in suffix.j)
    && JSON.stringify(suffix.j.definitions) === JSON.stringify(pinned.j?.definitions), 'single find retains suffix matching and shape');
  const noSuffix = qj('find', 'text.js:slugify', 'text.js:truncate');
  expect(noSuffix.r.status === 1 && noSuffix.j?.complete === false && noSuffix.j.results.length === 2
    && noSuffix.j.results.every((row) => row.status === 'missing' && !row.definitions.length), 'groups never resolve a path suffix');
  const partial = qj('find', pins[0], 'src/text.js:absent');
  expect(partial.r.status === 1 && partial.j?.complete === false
    && partial.j.results.map((row) => row.status).join() === 'found,missing', 'one missing pin fails the group');
  const tiny = qj('find', ...pins, '--budget', '200');
  expect(tiny.r.status === 1 && tiny.j?.complete === false && tiny.j.error === 'BUDGET_EXCEEDED'
    && !tiny.j.results.length && Buffer.byteLength(tiny.r.stdout) <= 200, 'the failure fits the minimum budget');
  for (const invalid of [
    [pins[0], pins[0]], [pins[0], 'src/other.js:slugify'], [pins[0], 'helper'], [pins[0], 'src/text.js:'],
    [...pins, '--fuzzy'], [...pins, '--no-stale-check'], Array.from({ length: 9 }, (_, i) => `src/text.js:f${i}`),
    ...['./src', 'src/../src', 'src/.', 'src/', '/src', 'C:/src', 'x\\src', '-src'].map((p) => [`${p}/a.js:f`, `${p}/a.js:g`]),
  ]) {
    expect(q('find', ...invalid).status === 2, `invalid group must exit 2: ${invalid.join(' ')}`);
  }
  console.log('ok   grouped find requires distinct exact pins in one file');

  // ---------------------------------------------------------------- callers and callees
  const callers = qj('callers', 'src/text.js:slugify');
  const sites = (callers.j?.callers ?? []).map((c) => `${c.file}:${c.from}:${c.how}`);
  expect(sites.includes('src/users.js:getUser:import') && sites.includes('src/text.js:helper:local'), `callers of text.js slugify are getUser (import) and helper (local), got ${sites.join(' ')}`);
  expect(!sites.some((s) => s.startsWith('src/other.js')), `the local shadow in other.js must not count as a caller, got ${sites.join(' ')}`);
  const alias = qj('callers', 'src/text.js:truncate');
  expect((alias.j?.callers ?? []).some((c) => c.file === 'src/users.js' && c.from === 'getUser' && c.how === 'import'), `a call through an as-alias resolves to the import, got ${alias.r.stdout}`);
  const shadow = qj('callers', 'src/other.js:slugify');
  expect(shadow.j?.callers.length === 1 && shadow.j.callers[0].from === 'run' && shadow.j.callers[0].how === 'local', `the shadow's only caller is run (local), got ${shadow.r.stdout}`);
  const callees = qj('callees', 'src/users.js:getUser');
  const outs = (callees.j?.callees ?? []).map((c) => `${c.name}:${c.how}`);
  expect(outs.includes('fetchUser:local') && outs.includes('slugify:import') && outs.includes('cut:import'), `getUser calls fetchUser (local), slugify and cut (import), got ${outs.join(' ')}`);
  const py = qj('callers', 'py/util.py:read_json');
  const pySites = (py.j?.callers ?? []).map((c) => `${c.file}:${c.from}:${c.how}`);
  expect(pySites.includes('py/app.py:load:import') && pySites.includes('py/util.py:summarize:local'), `Python relative imports resolve, got ${pySites.join(' ')}`);
  const text = q('callers', 'src/text.js:slugify');
  expect(/ceiling: line regexes/.test(text.stdout) && /src\/users\.js:10  in getUser  \[import\]/.test(text.stdout), `the text report carries anchors and the ceiling, got:\n${text.stdout}`);
  console.log('ok   callers and callees resolve local, imported, aliased, and Python edges');

  // ---------------------------------------------------------------- blast
  const blast = qj('blast', 'src/text.js');
  expect(blast.j?.importers.some((i) => i.file === 'src/users.js' && i.depth === 1) && !blast.j.importers.some((i) => i.file === 'src/other.js'), `blast lists users.js at depth 1 and not other.js, got ${blast.r.stdout}`);
  const counts = Object.fromEntries((blast.j?.definitions ?? []).map((d) => [d.name, d.callers]));
  expect(counts.slugify === 2 && counts.truncate === 1 && counts.helper === 0, `blast counts callers per definition, got ${JSON.stringify(counts)}`);
  const notCode = q('blast', 'README.md');
  expect(notCode.status === 1, `blast on a non-code path exits 1, got ${notCode.status}`);
  console.log('ok   blast lists importers by depth and caller counts');

  // The Go and Rust edges the graph generator already read, now read from the same library, so
  // the index side pins them too.
  const goBlast = qj('blast', 'go/util.go');
  expect(goBlast.j?.importers.some((i) => i.file === 'go/main.go' && i.depth === 1), `a relative Go import makes main.go an importer of util.go, got ${goBlast.r.stdout}`);
  const rsBlast = qj('blast', 'rs/util.rs');
  expect(rsBlast.j?.importers.some((i) => i.file === 'rs/main.rs' && i.depth === 1), `a Rust mod declaration makes main.rs an importer of util.rs, got ${rsBlast.r.stdout}`);
  console.log('ok   blast sees the Go and Rust edges the shared extraction resolves');

  // ---------------------------------------------------------------- explore
  const wide = qj('explore', 'slug', '--budget', '4000');
  expect(wide.j && !wide.j.truncated && wide.j.results.some((l) => l.startsWith('src/text.js:1-3')) && wide.j.results.some((l) => /src\/users\.js:10 /.test(l)), `explore ranks the definition first and then matching lines, got ${wide.r.stdout}`);
  const tight = q('explore', 'slug', '--budget', '200');
  expect(/BUDGET_EXCEEDED at 200 bytes/.test(tight.stdout) && Buffer.byteLength(tight.stdout) < 500, `a tight budget stops with the marker, got ${tight.stdout}`);
  const withSource = qj('explore', 'paginate', '--with-source', '--budget', '4000');
  expect(withSource.j?.source.some((s) => s.startsWith('--- src/lib/page.js:3-6')) && /rows\.slice/.test(withSource.j?.source.join('\n') ?? ''), `--with-source appends the body within budget, got ${withSource.r.stdout}`);
  console.log('ok   explore ranks, budgets, and appends source on request');

  // ---------------------------------------------------------------- staleness
  writeFileSync(join(work, 'src', 'text.js'), readFileSync(join(work, 'src', 'text.js'), 'utf8') + '\nexport function extra() {\n  return 1;\n}\n');
  const stale = q('find', 'slugify');
  expect(/!! stale: src\/text\.js changed since the index/.test(stale.stdout), `an edited file carries the stale banner, got ${stale.stdout}`);
  const staleGroup = qj('find', pins[0], 'src/text.js:extra');
  expect(staleGroup.r.status === 1 && staleGroup.j?.complete === false && staleGroup.j.stale.length === 1
    && staleGroup.j.stale[0].why === 'changed' && staleGroup.j.results.length === 2
    && staleGroup.j.results.every((row) => row.status === 'stale' && !row.definitions.length),
  'one digest marks all pins stale, including a name missing from the old index');
  const quiet = q('find', 'slugify', '--no-stale-check');
  expect(!/stale/.test(quiet.stdout), '--no-stale-check suppresses the banner');
  const status = qj('status');
  expect(status.j?.stale.length === 1 && status.j.stale[0].file === 'src/text.js', `status names the changed file, got ${status.r.stdout}`);
  const newPath = 'src/added.js';
  writeFileSync(join(work, newPath), 'export const newlyTracked = 42;\n');
  git('add', newPath);
  const full = qj('status');
  const expectedStale = [{ file: newPath, why: 'new' }, { file: 'src/text.js', why: 'changed' }];
  expect(JSON.stringify(full.j?.stale) === JSON.stringify(expectedStale) && !full.j?.pagination,
    `unflagged CLI JSON returns each stale file once and in full, got ${full.r.stdout}`);
  const firstPage = qj('status', '--page-size', '1');
  const cursor = firstPage.j?.pagination?.nextCursor;
  const secondPage = qj('status', '--cursor', cursor ?? 'missing');
  expect(firstPage.j?.pagination?.total === 2 && firstPage.j?.pagination?.omitted === 1
    && secondPage.j?.pagination?.nextCursor === null
    && JSON.stringify([...(firstPage.j?.stale ?? []), ...(secondPage.j?.stale ?? [])]) === JSON.stringify(expectedStale),
  `CLI paging covers the full status exactly, got ${firstPage.r.stdout}${secondPage.r.stdout}`);
  git('rm', '-q', '--cached', newPath);
  rmSync(join(work, newPath));
  const one = qj('refresh', 'src/text.js');
  expect(one.j?.parsed === 1, `refresh <path> re-parses only that file, got ${one.r.stdout}`);
  const fresh = q('find', 'extra');
  expect(fresh.status === 0 && !/stale/.test(fresh.stdout) && /src\/text\.js:13-15/.test(fresh.stdout), `after refresh the new definition is found with no banner, got ${fresh.stdout}`);
  console.log('ok   the stale banner appears after an edit and clears after refresh');

  // ---------------------------------------------------------------- usage
  const bad = q('find', 'x', '--depth', 'zero');
  expect(bad.status === 2, `a bad flag value exits 2, got ${bad.status}`);
  const none = q();
  expect(none.status === 2, `no command exits 2, got ${none.status}`);
  console.log('ok   usage errors exit 2');

  // ---------------------------------------------------------------- the hook
  const indexPath = join(store, 'index.json');
  const before = readFileSync(indexPath, 'utf8');
  writeFileSync(join(work, 'src', 'other.js'), readFileSync(join(work, 'src', 'other.js'), 'utf8') + '\nexport function added() {\n  return run();\n}\n');
  const payload = JSON.stringify({ hook_event_name: 'PostToolUse', tool_name: 'Edit', cwd: work, tool_input: { file_path: join(work, 'src', 'other.js') }, tool_response: {} });
  const off = spawnSync('node', [hook], { input: payload, encoding: 'utf8', cwd: work, env: { ...env, CODE_OPS_INDEX: 'off' } });
  expect(off.status === 0 && off.stdout === '' && readFileSync(indexPath, 'utf8') === before, 'under off the hook prints nothing and the index is unchanged');
  const on = spawnSync('node', [hook], { input: payload, encoding: 'utf8', cwd: work, env });
  expect(on.status === 0 && on.stdout === '', `with the switch on the hook prints nothing, got ${on.status}/${JSON.stringify(on.stdout)}`);
  const added = qj('find', 'src/other.js:added');
  expect(added.j?.definitions.length === 1 && !added.j.stale.length, `the hook re-indexed the edited file, got ${added.r.stdout}`);
  writeFileSync(join(work, 'src', 'other.js'), 'export const hookAdded = 2;\nexport const patchAdded = 3;\n');
  const patchPayload = JSON.stringify({ toolName: 'functions.apply_patch', cwd: work, input: { patch: `*** Begin Patch\n*** Update File: ${join(work, 'src', 'other.js')}\n*** End Patch` } });
  const patched = spawnSync('node', [hook], { input: patchPayload, encoding: 'utf8', cwd: work, env });
  const patchAdded = qj('find', 'patchAdded');
  expect(patched.status === 0 && patchAdded.j?.definitions.length === 1 && !patchAdded.j.stale.length, 'Codex apply_patch payload re-indexes each named file');
  writeFileSync(join(work, 'src', 'other.js'), 'export const grokAdded = 4;\n');
  const grokPayload = JSON.stringify({ hookEventName: 'post_tool_use', toolName: 'search_replace', cwd: work,
    toolInput: { file_path: join(work, 'src', 'other.js'), old_string: 'x', new_string: 'y' }, toolResult: {} });
  const grokIndexed = spawnSync('node', [hook], { input: grokPayload, encoding: 'utf8', cwd: work, env: { ...env, GROK_PLUGIN_ROOT: root } });
  const grokAdded = qj('find', 'grokAdded');
  expect(grokIndexed.status === 0 && grokIndexed.stdout === '' && grokAdded.j?.definitions.length === 1 && !grokAdded.j.stale.length,
    'Grok search_replace PostToolUse silently re-indexes its file');
  for (const [name, input] of [['bad JSON', '{'], ['another tool', JSON.stringify({ tool_name: 'Bash', tool_input: { command: 'ls' } })], ['no path', JSON.stringify({ tool_name: 'Write', tool_input: {} })]]) {
    const r = spawnSync('node', [hook], { input, encoding: 'utf8', cwd: work, env });
    expect(r.status === 0 && r.stdout === '', `${name}: the hook fails open, got ${r.status}/${JSON.stringify(r.stdout)}`);
  }
  console.log('ok   the refresh hook is on by default, silent under off, re-indexes on Edit, and fails open');

  // ---------------------------------------------------------------- providers
  const noProvider = qj('refresh', '--provider', 'none');
  expect(noProvider.r.status === 0 && noProvider.j?.providers.length === 0 && !/^provider /m.test(noProvider.r.stderr),
    `--provider none spawns nothing and records no provider, got ${JSON.stringify(noProvider.r.stderr)}`);
  const badProvider = q('refresh', '--provider', 'nope');
  expect(badProvider.status === 2, `an unknown provider exits 2, got ${badProvider.status}`);
  expect(/^providers: none \(line rules only\)$/m.test(q('status').stdout), `status names the providers, got ${q('status').stdout}`);

  // A full index under the provider, in its own store, so the not-installed path is proven to
  // index rather than to fall through a no-op refresh.
  const provider = (...args) => { const r = spawnSync('node', [query, ...args, '--json'], { cwd: work, encoding: 'utf8', env: { ...env, CODE_OPS_INDEX_DIR: providerStore } }); let j = null; try { j = JSON.parse(r.stdout); } catch { /* reported by caller */ } return { r, j }; };
  const version = spawnSync('ctags', ['--version'], { encoding: 'utf8' });
  const realCtags = version.status === 0 && /Universal Ctags/i.test(version.stdout ?? '');
  const withCtags = provider('refresh', '--provider', 'ctags');
  expect(withCtags.r.status === 0 && withCtags.j?.files === 11, `--provider ctags still indexes every file, got ${withCtags.r.stdout}${withCtags.r.stderr}`);
  if (realCtags) {
    expect(/^provider ctags: Universal Ctags/m.test(withCtags.r.stderr) && withCtags.j.providers.includes('ctags'), `an installed ctags is named and recorded, got ${withCtags.r.stderr}`);
  } else {
    // A machine may carry no ctags at all or a ctags that is not Universal Ctags (a Windows
    // runner ships one); either way the tool names the case and the rules stand alone.
    expect(/^provider ctags: (not installed|not Universal Ctags), line rules only$/m.test(withCtags.r.stderr) && !withCtags.j.providers.includes('ctags'), `an absent or foreign ctags says so and proceeds without recording a provider, got ${JSON.stringify(withCtags.r.stderr)}`);
    console.log('note no Universal Ctags here — the shim leg below proves the merge where the platform allows a shim');
  }
  const merged = JSON.parse(readFileSync(join(providerStore, 'index.json'), 'utf8'));
  for (const [file, entry] of Object.entries(merged.files)) {
    const lines = entry.defs.map((d) => d.line);
    expect(new Set(lines).size === lines.length, `${file}: a provider definition must never double a line the rules already claimed`);
  }
  const codegraph = provider('refresh', '--provider', 'codegraph');
  expect(codegraph.r.status === 0 && /^provider codegraph: (detected, ingest not implemented|not installed, line rules only)$/m.test(codegraph.r.stderr),
    `codegraph reports detection either way and never fails the refresh, got ${JSON.stringify(codegraph.r.stderr)}`);
  console.log('ok   providers are opt-in, absence is a note, and no merged line doubles a rule');

  // A shim on PATH proves the merge, the kind map, and the line rule without installing a tool.
  // Windows resolves an executable through PATHEXT and Node refuses a .cmd without a shell, so
  // the shim is POSIX-only and Windows relies on the assertions above.
  if (process.platform === 'win32') {
    console.log('skip the ctags shim leg: Windows cannot place an extensionless shim on PATH');
  } else {
    const tag = (name, line, end, kind, pattern) => JSON.stringify({ _type: 'tag', name, path: 'src/text.js', pattern, line, end, kind });
    writeFileSync(join(stubBin, 'ctags'), [
      '#!/bin/sh',
      'if [ "$1" = "--version" ]; then echo "Universal Ctags 6.1.0, Copyright (C) 2015 Universal Ctags Team"; exit 0; fi',
      'cat > /dev/null',
      `echo '${tag('slugify', 1, 3, 'function', '/^export function slugify(text) {$/')}'`,
      `echo '${tag('planted', 6, 6, 'variable', '/^  return text.length > max ? 1 : 2;$/')}'`,
      '',
    ].join('\n'));
    chmodSync(join(stubBin, 'ctags'), 0o755);
    const shim = spawnSync('node', [query, 'refresh', '--provider', 'ctags', '--json'],
      { cwd: work, encoding: 'utf8', env: { ...env, CODE_OPS_INDEX_DIR: stubStore, PATH: `${stubBin}:${process.env.PATH}` } });
    const shimJson = JSON.parse(shim.stdout);
    expect(shim.status === 0 && shimJson.providers.includes('ctags'), `the index records the provider it merged, got ${shim.stdout}${shim.stderr}`);
    const defs = JSON.parse(readFileSync(join(stubStore, 'index.json'), 'utf8')).files['src/text.js'].defs;
    const planted = defs.find((d) => d.name === 'planted');
    expect(planted?.source === 'ctags' && planted.kind === 'const' && planted.line === 6 && planted.end === 6 && planted.sig === 'return text.length > max ? 1 : 2;',
      `a merged definition carries its source, its mapped kind, and its signature, got ${JSON.stringify(planted)}`);
    expect(defs.filter((d) => d.line === 1).length === 1 && defs.find((d) => d.line === 1).source === undefined,
      `the line rules keep line 1, got ${JSON.stringify(defs.filter((d) => d.line === 1))}`);
    console.log('ok   a ctags shim merges only free lines, mapped to the index kinds');
  }

  // A byte-identical vendored copy under plugins/*/scripts/ is one definition, not two; a
  // diverged copy is its own code and is indexed.
  const dup = 'export function vendoredOnce() {\n  return 1;\n}\n';
  for (const dir of ['scripts', 'plugins/p/scripts']) {
    mkdirSync(join(work, dir), { recursive: true });
    writeFileSync(join(work, dir, 'dup.mjs'), dup);
  }
  git('add', '-A');
  git('commit', '-q', '-m', 'vendored copy');
  q('refresh');
  const once = qj('find', 'vendoredOnce').j;
  expect(once?.definitions?.length === 1 && JSON.stringify(once.definitions).includes('scripts/dup.mjs') && !JSON.stringify(once.definitions).includes('plugins/'),
    `a vendored copy identical to scripts/ is indexed once at the canonical path, got ${JSON.stringify(once)}`);
  writeFileSync(join(work, 'plugins/p/scripts/dup.mjs'), `${dup}// diverged\n`);
  git('add', '-A');
  git('commit', '-q', '-m', 'diverge');
  q('refresh');
  const twice = qj('find', 'vendoredOnce').j;
  expect(twice?.definitions?.length === 2, `a diverged copy is indexed beside the canonical file, got ${JSON.stringify(twice)}`);
  console.log('ok   a byte-identical vendored copy is indexed once');

  // Import resolution follows the tracked paths even if the importer never changes on disk.
  const importer = 'src/path-user.js';
  const preferred = 'src/path-target.js';
  const fallback = 'src/path-target/index.js';
  const targetContents = 'export const pathValue = 42;\n';
  const cleanStore = join(store, 'clean');
  const importGraph = (dir) => {
    const { files } = JSON.parse(readFileSync(join(dir, 'index.json'), 'utf8'));
    return Object.keys(files).sort().map((path) => [path, files[path].imports]);
  };
  const resolvedTarget = () => importGraph(store).find(([path]) => path === importer)?.[1][0]?.target;
  const expectImportGraph = (target, reason) => {
    const refreshed = qj('refresh');
    rmSync(join(cleanStore, 'index.json'), { force: true });
    const rebuilt = spawnSync('node', [query, 'refresh'], {
      cwd: work, encoding: 'utf8', env: { ...env, CODE_OPS_INDEX_DIR: cleanStore },
    });
    expect(refreshed.r.status === 0 && rebuilt.status === 0 && resolvedTarget() === target
      && JSON.stringify(importGraph(store)) === JSON.stringify(importGraph(cleanStore)),
    `${reason}: incremental and clean imports should agree on ${target}, got ${resolvedTarget()}`);
    return refreshed.j;
  };
  writeFileSync(join(work, importer), "import { pathValue } from './path-target';\n");
  git('add', importer);
  expectImportGraph(null, 'initially unresolved');
  mkdirSync(join(work, 'src/path-target'));
  writeFileSync(join(work, fallback), targetContents);
  git('add', fallback);
  expectImportGraph(fallback, 'new tracked target');
  writeFileSync(join(work, preferred), targetContents);
  git('add', preferred);
  const partialTarget = qj('refresh', preferred);
  expect(partialTarget.j?.parsed === 1, 'a targeted refresh indexes the newly tracked preferred target');
  expect(qj('blast', preferred).j?.importers.some(({ file }) => file === importer),
    'target-only refresh should resolve a cached importer before the next full refresh');
  expectImportGraph(preferred, 'higher-priority addition after a targeted refresh');
  const preferredBlast = qj('blast', preferred);
  expect(preferredBlast.j?.importers.some(({ file, depth }) => file === importer && depth === 1),
    'blast shows the unchanged importer of the preferred target');

  // Start removal checks from a resolved edge even if the addition checks fail.
  cpSync(join(cleanStore, 'index.json'), join(store, 'index.json'));
  git('rm', '-q', '--cached', preferred);
  expect(qj('refresh', preferred).j?.dropped === 1, 'target-only refresh drops the untracked target');
  expect(resolvedTarget() === fallback, 'target-only removal should restore the cached fallback edge');
  expectImportGraph(fallback, 'preferred target untracked with bytes still present');

  git('add', preferred);
  qj('refresh', importer);
  expect(resolvedTarget() === preferred, 'a targeted importer refresh resolves against the current tracked paths');
  git('rm', '-q', '--cached', preferred);
  expectImportGraph(fallback, 'tracked paths reverted after a targeted importer refresh');

  // Simulate an old index with stale imports and a provider definition.
  const legacyPath = join(store, 'index.json');
  const legacy = JSON.parse(readFileSync(legacyPath, 'utf8'));
  const legacyImporter = legacy.files[importer];
  delete legacy.trackedHash;
  legacyImporter.imports[0].target = null;
  legacyImporter.defs.push({ name: 'providerOnly', kind: 'const', line: 1, end: 1, sig: '', source: 'ctags' });
  writeFileSync(legacyPath, JSON.stringify(legacy));
  expect(expectImportGraph(fallback, 'older index without lookup inputs')?.providers.includes('ctags'),
    'refreshing only the imports preserves provider definitions');

  git('rm', '-q', '--cached', fallback);
  const removedTarget = expectImportGraph(null, 'final target untracked');
  const reusedGraph = qj('refresh');
  expect(reusedGraph.j?.parsed === 0 && reusedGraph.j.reused === removedTarget?.files,
    'an unchanged tracked set and unchanged bytes reuse the whole index');
  console.log('ok   tracked additions and removals converge on clean imports after targeted refreshes');

  // Non-ASCII paths distinguish bytes from characters even in the text renderer.
  const file = 'src/café.py';
  const names = Array.from({ length: 8 }, (_, i) => `func${i}`);
  const eight = names.map((name) => `${file}:${name}`);
  writeFileSync(join(work, file), [...names, 'repeat', 'repeat'].map((name) => `def ${name}():\n    pass\n`).join(''));
  git('add', file);
  q('refresh', file);
  const ambiguous = qj('find', eight[0], `${file}:repeat`);
  expect(ambiguous.r.status === 1 && ambiguous.j?.complete === false && ambiguous.j.results[1].status === 'ambiguous'
    && ambiguous.j.results[1].definitions.length === 2, 'duplicate definitions fail the group and show both matches');
  for (const flags of [[], ['--json']]) {
    const answer = q('find', ...eight, ...flags);
    const bytes = Buffer.byteLength(answer.stdout);
    expect(answer.status === 0 && bytes > answer.stdout.length && answer.stdout.endsWith('\n')
      && eight.every((pin) => answer.stdout.includes(pin)), 'eight pins fit the default byte budget');
    const exact = q('find', ...eight, ...flags, '--budget', String(bytes));
    expect(exact.status === 0 && exact.stdout === answer.stdout, 'an exact byte budget fits including the final newline');
    const short = q('find', ...eight, ...flags, '--budget', String(bytes - 1));
    expect(short.status === 1 && Buffer.byteLength(short.stdout) < bytes && short.stdout.includes('BUDGET_EXCEEDED')
      && !short.stdout.includes(file), 'one byte short fails without partial results');
  }
  const oversized = qj('find', ...eight.map((pin) => pin + 'x'.repeat(600)));
  expect(oversized.r.status === 1 && oversized.j?.complete === false && oversized.j.error === 'BUDGET_EXCEEDED'
    && !oversized.j.results.length && Buffer.byteLength(oversized.r.stdout) <= 4000, 'default JSON budget fails closed');
  console.log('ok   grouped find rejects ambiguity and enforces UTF-8 budgets');

  // ---------------------------------------------------------------- read
  const page = 'src/lib/page.js:paginate';
  const ordered = [eight[6], page, eight[0]];
  const read = qj('read', ...ordered);
  const rows = read.j?.results ?? [];
  expect(read.r.status === 0 && read.j?.complete === true && rows.length === 3
    && rows.every((row, i) => row.symbol === ordered[i] && row.status === 'found')
    && rows[0].source === 'def func6():\n    pass' && rows[1].file === 'src/lib/page.js'
    && rows[1].line === 3 && rows[1].end === 6 && rows[1].source.includes('rows.slice')
    && !rows[1].source.includes('export const') && rows[2].line === 1, 'read returns the indexed ranges in pin order');
  const single = q('read', page);
  expect(single.status === 0 && single.stdout.includes('src/lib/page.js:3-6') && single.stdout.includes('5   return rows.slice')
    && !single.stdout.includes('export const'), 'single read anchors only the requested span');
  const mixed = qj('read', page, `${file}:repeat`, 'lib/page.js:paginate', 'src/lib/page.js:absent');
  expect(mixed.r.status === 1 && mixed.j?.complete === false
    && mixed.j.results.map((row) => row.status).join() === 'found,ambiguous,missing,missing'
    && mixed.j.results.slice(1).every((row) => !('source' in row)), 'read never guesses between definitions or matches a suffix');
  for (const invalid of [
    [], [page, page], [...eight, page], [page, '--fuzzy'], [page, '--no-stale-check'], [page, '--budget', '199'],
    [page, 'paginate'], [page, 'src/page.js:'], [page, 'src/page.js:*'], [page, 'C:paginate'],
    ...['./src', 'src/../src', 'src/.', 'src/', '/src', 'C:/src', 'C:src', 'x\\src', '-src'].map((path) => [page, `${path}/a.js:f`]),
  ]) {
    const badRead = q('read', ...invalid);
    expect(badRead.status === 2 && !badRead.stdout, `invalid read must exit 2 without source: ${invalid.join(' ')}`);
  }
  for (const flags of [[], ['--json']]) {
    const answer = q('read', ...eight, ...flags);
    const bytes = Buffer.byteLength(answer.stdout);
    expect(answer.status === 0 && bytes > answer.stdout.length && answer.stdout.endsWith('\n'), 'eight UTF-8 spans fit');
    if (!flags.length) expect(answer.stdout.includes('16     pass'), 'the measured text includes original line numbers');
    const exact = q('read', ...eight, ...flags, '--budget', String(bytes));
    expect(exact.status === 0 && exact.stdout === answer.stdout, 'read counts the final newline in the byte budget');
    const short = q('read', ...eight, ...flags, '--budget', String(bytes - 1));
    expect(short.status === 1 && Buffer.byteLength(short.stdout) <= 200 && short.stdout.includes('BUDGET_EXCEEDED')
      && !short.stdout.includes(file), 'one byte short drops all spans');
  }
  const huge = qj('read', ...eight.map((pin) => pin + 'x'.repeat(600)));
  expect(huge.r.status === 1 && huge.j?.error === 'BUDGET_EXCEEDED' && !huge.j.complete
    && !huge.j.results.length && Buffer.byteLength(huge.r.stdout) <= 4000, 'read enforces the default byte budget');
  // Change one file immediately after the read. A second read would return
  // different lines even though the first buffer passed the digest check.
  const probe = join(store, 'probe.cjs');
  writeFileSync(probe, `
    const fs = require('node:fs');
    const read = fs.readFileSync;
    const counts = { 'index.json': 0, 'page.js': 0, 'café.py': 0 };
    fs.readFileSync = (path, ...args) => {
      const bytes = read(path, ...args);
      const name = typeof path === 'string' && require('node:path').basename(path);
      if (name === 'page.js' && process.argv[2] === 'ranges') {
        throw Object.assign(new Error('locked file: ' + path), { code: 'EBUSY', path });
      }
      if (Object.hasOwn(counts, name)) counts[name]++;
      if (name === 'café.py') fs.writeFileSync(path, 'def func0(): return 500');
      return bytes;
    };
    require('node:module').syncBuiltinESMExports();
    process.on('exit', () => fs.writeFileSync('counts.json', JSON.stringify(counts)));
  `);
  const observed = spawnSync('node', ['--require', probe, query, 'read', ...ordered, '--json'], { cwd: work, encoding: 'utf8', env });
  const countsRead = JSON.parse(readFileSync(join(work, 'counts.json'), 'utf8'));
  expect(observed.status === 0 && observed.stdout === read.r.stdout && Object.values(countsRead).every((n) => n === 1),
    'read loads one index and serves all pins from the single verified buffer for each source');
  const locked = spawnSync('node', ['--require', probe, query, 'ranges', spans[0], spans[2]], { cwd: work, encoding: 'utf8', env });
  expect(locked.status === 2 && !locked.stdout && locked.stderr.includes('cannot access tracked range files')
    && !locked.stderr.includes('locked file:') && !locked.stderr.includes(work),
    'ranges withholds earlier source and the absolute path on a filesystem error');
  const changed = qj('read', ...ordered);
  expect(changed.r.status === 1 && changed.j?.complete === false && changed.j.stale.length === 1
    && changed.j.stale[0].why === 'changed' && changed.j.results.map((row) => row.status).join() === 'stale,found,stale'
    && !changed.r.stdout.includes('def func'), 'a changed file withholds every affected source span');
  const saved = readFileSync(indexPath, 'utf8');
  const malformed = JSON.parse(saved);
  malformed.files['src/lib/page.js'].defs.find((def) => def.name === 'paginate').end = 999;
  writeFileSync(indexPath, JSON.stringify(malformed));
  const overrun = qj('read', page);
  expect(overrun.r.status === 1 && overrun.j?.complete === false && overrun.j.results[0].status === 'invalid'
    && !overrun.r.stdout.includes('rows.slice'), 'an out-of-bounds span cannot silently return clipped source');
  writeFileSync(indexPath, saved);
  renameSync(join(work, 'src/lib'), join(store, 'outside'));
  const gone = qj('read', page);
  expect(gone.r.status === 1 && gone.j?.stale[0].why === 'gone' && !gone.r.stdout.includes('rows.slice'), 'gone source is stale');
  symlinkSync(join(store, 'outside'), join(work, 'src/lib'), 'junction');
  const escape = q('read', page);
  expect(escape.status === 2 && !escape.stdout, 'even matching bytes outside the repository must be rejected');
  const linked = q('ranges', spans[0], spans[2]);
  expect(linked.status === 2 && !linked.stdout, 'a linked second path withholds the entire range response');
  // A dangling link still makes the whole request invalid, even with a fresh first pin.
  const sibling = 'src/text.js:slugify';
  expect(q('read', sibling).status === 0, 'the sibling pin is fresh');
  renameSync(join(store, 'outside'), join(store, 'retired'));
  const dangling = q('read', sibling, page, '--json');
  expect(dangling.status === 2 && !dangling.stdout, 'a dangling parent link must reject the request before printing any source');
  console.log('ok   read checks exact pins, spans, byte budgets, drift, and symlink escapes');
} finally {
  for (const dir of [work, store, providerStore, stubStore, stubBin]) rmSync(dir, { recursive: true, force: true });
}

if (fails.length) {
  for (const f of fails) console.log(`  x ${f}`);
  console.log(`\ncontext-query eval FAILED (${fails.length})`);
  process.exit(1);
}
console.log('\ncontext-query eval passed');
