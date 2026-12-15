#!/usr/bin/env node
// Regression eval for scripts/sync-global.mjs. It copies the script into a scratch repo layout,
// points it at temp homes with CODE_OPS_SYNC_HOME, and puts stub claude/codex/grok CLIs first on
// PATH (a sh script on POSIX, a .cmd shim on Windows). It asserts a fresh install, an idempotent
// re-run, refusal on a local edit, --force with a backup, --capture, --check exit codes, the
// byte-identical Claude pair, host skips, a dry run that writes nothing, the exact argv each
// stub CLI receives, and the survival of old Codex server paths across upgrades.
//
//   node evals/sync-global/run.mjs   (exit 0 = all assertions pass)

import { spawnSync } from 'node:child_process';
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isDeepStrictEqual } from 'node:util';

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const WIN = process.platform === 'win32';
const fails = [];
const check = (name, cond, detail = '') => { console.log(`${cond ? 'ok  ' : 'FAIL'} ${name}`); if (!cond) { fails.push(name); if (detail) console.log(detail); } };
const tmp = mkdtempSync(join(tmpdir(), 'sync-global-'));

// Scratch repo: the script, its helper, a marketplace manifest, and two contract sources.
const repo = join(tmp, 'repo');
mkdirSync(join(repo, 'scripts'), { recursive: true });
mkdirSync(join(repo, 'global-contracts'));
mkdirSync(join(repo, '.claude-plugin'));
for (const f of ['sync-global.mjs', 'cli-lib.mjs']) copyFileSync(join(REPO, 'scripts', f), join(repo, 'scripts', f));
writeFileSync(join(repo, '.claude-plugin', 'marketplace.json'), JSON.stringify({ name: 'code-ops', plugins: ['code-ops-suite', 'rigor', 'researcher', 'privacy-opsec-suite'].map((name) => ({ name })) }));
const SRC_CLAUDE = '# Global contract\n\nClaude host rule.\n';
const SRC_CODEX = '# Global contract\n\nCodex host rule.\n';
const SRC_GROK = '# Global contract\n\nGrok host rule.\n';
const srcClaude = join(repo, 'global-contracts', 'AGENTS.claude.md');
const srcCodex = join(repo, 'global-contracts', 'AGENTS.codex.md');
const srcGrok = join(repo, 'global-contracts', 'AGENTS.grok.md');
writeFileSync(srcClaude, SRC_CLAUDE);
writeFileSync(srcCodex, SRC_CODEX);
writeFileSync(srcGrok, SRC_GROK);

// Model the marketplace checkout and the version paths still used by running clients.
const suite = 'code-ops-suite';
const marketplace = (dir) => join(dir, '.tmp', 'marketplaces', 'code-ops');
const source = (dir, name = suite) => join(marketplace(dir), 'codex-marketplace', 'plugins', name);
const cache = (dir, version, name = suite) => join(dir, 'plugins', 'cache', 'code-ops', name, version);
const modulePath = (root) => join(root, 'scripts', 'server.mjs');
function plugin(root, version, name = suite) {
  mkdirSync(join(root, '.codex-plugin'), { recursive: true });
  mkdirSync(dirname(modulePath(root)), { recursive: true });
  writeFileSync(join(root, '.codex-plugin', 'plugin.json'), JSON.stringify({ name, version }));
  writeFileSync(modulePath(root), `export default '${version}';\n`);
}
const configText = [
  'unrelated = "local value"', '[marketplaces.code-ops]', 'source_type = "git"',
  'source = "https://example.test/code-ops.git"', 'ref = "release/main"',
  '[plugins."rigor@code-ops"]', 'enabled = false', '',
].join('\n');
function seedCodex(dir) {
  plugin(cache(dir, '1.0.0'), '1.0.0');
  plugin(source(dir), '1.1.0');
  plugin(cache(dir, '1.0.0', 'rigor'), '1.0.0', 'rigor');
  plugin(source(dir, 'rigor'), '1.0.0', 'rigor');
  writeFileSync(join(dir, 'config.toml'), configText);
}

// The stub accepts adds only in a fresh staging home registered against the live checkout.
const bin = join(tmp, 'bin');
mkdirSync(bin);
const stub = join(tmp, 'stub.mjs');
const log = join(tmp, 'argv.log');
writeFileSync(stub, `import { appendFileSync, cpSync, mkdirSync, readFileSync, readdirSync, realpathSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import assert from 'node:assert/strict';
const env = process.env;
const [host, ...args] = process.argv.slice(2);
appendFileSync(env.SYNC_STUB_LOG, JSON.stringify([host, ...args]) + '\\n');
const cmd = args.join(' ');
if (env.SYNC_STUB_FAIL && cmd.startsWith(env.SYNC_STUB_FAIL)) { console.error('stub failure'); process.exit(3); }
const live = env.SYNC_STUB_LIVE;
const home = env.CODEX_HOME || join(env.CODE_OPS_SYNC_HOME, '.codex');
const root = join(live, '.tmp', 'marketplaces', 'code-ops');
const source = (name) => join(root, 'codex-marketplace', 'plugins', name);
const cache = (dir, name) => join(dir, 'plugins', 'cache', 'code-ops', name);
function installed(name, enabled) {
  const version = readdirSync(cache(live, name)).sort().at(-1);
  return { name, enabled, version, marketplaceName: 'code-ops', marketplaceSource: { sourceType: 'git', source: 'https://example.test/code-ops.git' },
    source: { source: 'local', path: source(name) } };
}
if (host === 'codex') {
  const registration = join(home, 'registration');
  if (cmd === 'plugin marketplace upgrade code-ops' || cmd.startsWith('plugin add ')) {
    if (home === live) { console.error('refusing a live mutation that could prune older versions'); process.exit(3); }
    assert.equal(realpathSync(join(home, '.tmp', 'marketplaces', 'code-ops')), realpathSync(root));
  } else assert.equal(home, live);
  if (cmd === 'plugin marketplace upgrade code-ops') {
    assert.deepEqual(readdirSync(home).sort(), ['.tmp', 'config.toml']);
    const config = readFileSync(join(home, 'config.toml'), 'utf8');
    assert(config.includes('source = "https://example.test/code-ops.git"') && config.includes('ref = "release/main"'));
    assert(!config.includes('unrelated') && !config.includes('[plugins'));
    writeFileSync(live + '.stage', home);
    writeFileSync(registration, root);
    if (env.SYNC_STUB_UNLINK) { unlinkSync(join(home, '.tmp', 'marketplaces')); process.exit(3); }
  } else if (cmd.startsWith('plugin add ')) {
    assert.equal(readFileSync(registration, 'utf8'), root);
    const name = args[2].split('@')[0];
    const { version } = JSON.parse(readFileSync(join(source(name), '.codex-plugin', 'plugin.json')));
    const stage = join(cache(home, name), version);
    cpSync(source(name), stage, { recursive: true });
    if (env.SYNC_STUB_CORRUPT) writeFileSync(join(stage, 'scripts', 'server.mjs'), 'corrupt');
    if (env.SYNC_STUB_RACE) mkdirSync(join(cache(live, name), version));
    if (env.SYNC_STUB_REPLACE) {
      renameSync(home, home + '.retired');
      mkdirSync(home);
      writeFileSync(join(home, 'owner'), 'other');
    }
  } else if (cmd === 'plugin list --marketplace code-ops --json') {
    const suite = installed('code-ops-suite', !env.SYNC_STUB_DISABLED);
    if (env.SYNC_STUB_PIN) suite.version = env.SYNC_STUB_PIN;
    if (env.SYNC_STUB_FLIP && suite.version === '1.1.0') suite.enabled = !suite.enabled;
    console.log(JSON.stringify({ installed: [suite, installed('rigor', false), { name: 'x', marketplaceName: 'other' }],
      available: [{ name: 'researcher', marketplaceName: 'code-ops' }] }));
  }
}
const out = {
  'claude plugin list --json': JSON.stringify([{ id: 'code-ops-suite@code-ops' }, { id: 'rigor@code-ops' }, { id: 'other@elsewhere' }]),
  'grok plugin marketplace list': '  xAI Official: https://github.com/xai-org/plugin-marketplace.git\\n  code-ops: https://github.com/skylarsabo/code-ops.git',
  'grok plugin list --json': JSON.stringify([{ name: 'researcher', marketplace: 'code-ops' }, { name: 'x', marketplace: 'other' }]),
}[host + ' ' + cmd];
if (out !== undefined) console.log(out);
`);
function writeStub(host) {
  if (WIN) writeFileSync(join(bin, `${host}.cmd`), `@"${process.execPath}" "${stub}" ${host} %*\r\n`);
  else { writeFileSync(join(bin, host), `#!/bin/sh\nexec "${process.execPath}" "${stub}" ${host} "$@"\n`); chmodSync(join(bin, host), 0o755); }
}
const HOSTS = ['claude', 'codex', 'grok'];
for (const h of HOSTS) writeStub(h);

function makeHome(name, hosts = HOSTS) {
  const home = join(tmp, name);
  for (const h of hosts) mkdirSync(join(home, `.${h}`), { recursive: true });
  if (hosts.includes('codex')) seedCodex(join(home, '.codex'));
  return home;
}
function sync(home, args, extraEnv = {}) {
  const env = { ...process.env };
  for (const k of Object.keys(env)) if (/^(path|codex_home|grok_home|sync_stub_.*)$/i.test(k)) delete env[k];
  Object.assign(env, { PATH: bin, CODE_OPS_SYNC_HOME: home, SYNC_STUB_LOG: log,
    SYNC_STUB_LIVE: extraEnv.CODEX_HOME || join(home, '.codex') }, extraEnv);
  writeFileSync(log, '');
  const r = spawnSync(process.execPath, [join(repo, 'scripts', 'sync-global.mjs'), ...args], { env, encoding: 'utf8' });
  const argv = readFileSync(log, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l).join(' '));
  return { code: r.status, out: `${r.stdout}${r.stderr}`, argv };
}
const read = (p) => (existsSync(p) ? readFileSync(p, 'utf8') : null);
const paths = (home) => ({
  claudeMd: join(home, '.claude', 'CLAUDE.md'), claudeAgents: join(home, '.claude', 'AGENTS.md'),
  codex: join(home, '.codex', 'AGENTS.md'), grok: join(home, '.grok', 'rules', 'code-ops-global.md'),
  state: join(home, '.claude', 'code-ops', 'global-sync.json'),
});
const backups = (file) => readdirSync(dirname(file)).filter((f) => f.startsWith(`${file.split(/[\\/]/).pop()}.bak-`));

try {
  // Fresh install.
  const home = makeHome('home');
  const p = paths(home);
  let r = sync(home, ['--only', 'contracts']);
  check('fresh install exits 0', r.code === 0, r.out);
  check('fresh install writes the Claude pair', read(p.claudeMd) === SRC_CLAUDE && read(p.claudeAgents) === SRC_CLAUDE);
  check('Claude pair is byte-identical', readFileSync(p.claudeMd).equals(readFileSync(p.claudeAgents)));
  check('fresh install writes the Codex variant', read(p.codex) === SRC_CODEX);
  check('fresh install creates the Grok rules file', read(p.grok) === SRC_GROK);
  check('fresh install records state', existsSync(p.state));
  check('contracts-only runs no host CLI', r.argv.length === 0, r.argv.join('\n'));

  // Idempotent re-run and --check.
  r = sync(home, ['--only', 'contracts']);
  check('re-run exits 0 and reports current', r.code === 0 && /current/.test(r.out) && !/create|update/.test(r.out), r.out);
  check('re-run writes no backup', backups(p.codex).length === 0);
  check('--check exits 0 when current', sync(home, ['--check']).code === 0);

  // A source change propagates to targets this script wrote, with a backup.
  writeFileSync(srcClaude, `${SRC_CLAUDE}Second rule.\n`);
  writeFileSync(srcGrok, `${SRC_GROK}Second rule.\n`);
  r = sync(home, ['--only', 'contracts']);
  check('source change updates recorded targets', r.code === 0 && read(p.claudeMd) === `${SRC_CLAUDE}Second rule.\n` && read(p.grok) === `${SRC_GROK}Second rule.\n`, r.out);
  check('source change backs up the old content', backups(p.claudeMd).length === 1);
  writeFileSync(srcClaude, SRC_CLAUDE);
  writeFileSync(srcGrok, SRC_GROK);
  sync(home, ['--only', 'contracts']);

  // Refusal on a local edit, then --check drift, then --force.
  writeFileSync(p.codex, 'my own contract\n');
  r = sync(home, ['--only', 'contracts']);
  check('local edit is refused with exit 1', r.code === 1 && /--force/.test(r.out) && /--capture/.test(r.out), r.out);
  check('refused target is untouched', read(p.codex) === 'my own contract\n');
  check('--check exits 1 on drift', sync(home, ['--check']).code === 1);
  r = sync(home, ['--only', 'contracts', '--force']);
  check('--force overwrites', r.code === 0 && read(p.codex) === SRC_CODEX, r.out);
  const codexBackups = backups(p.codex);
  check('--force writes a dated backup of the edit', codexBackups.length === 1 && /\.bak-\d{4}-\d{2}-\d{2}$/.test(codexBackups[0])
    && read(join(dirname(p.codex), codexBackups[0])) === 'my own contract\n');

  // --capture copies a live edit into its derived source file and syncs the host's other target.
  // The Claude edit updates the Claude source and the pair; Grok is untouched.
  writeFileSync(p.claudeMd, `${SRC_CLAUDE}Claude-side edit.\n`);
  r = sync(home, ['--only', 'contracts', '--capture']);
  check('--capture exits 0', r.code === 0, r.out);
  check('--capture updates the Claude source', read(srcClaude) === `${SRC_CLAUDE}Claude-side edit.\n`);
  check('--capture syncs the Claude pair', read(p.claudeAgents) === `${SRC_CLAUDE}Claude-side edit.\n` && readFileSync(p.claudeMd).equals(readFileSync(p.claudeAgents)));
  check('--capture leaves Grok untouched', read(srcGrok) === SRC_GROK && read(p.grok) === SRC_GROK);
  check('--capture warns to port the edit into AGENTS.source.md', /warn\s+claude\s+.*AGENTS\.source\.md/.test(r.out), r.out);
  check('--check exits 0 after capture', sync(home, ['--check']).code === 0);
  writeFileSync(srcClaude, SRC_CLAUDE);
  sync(home, ['--only', 'contracts']);

  // Conflicting edits refuse only the shared source, including during a dry run.
  const captureHome = makeHome('capture-conflict', ['claude', 'grok']);
  const cp = paths(captureHome);
  sync(captureHome, ['--only', 'contracts']);
  const originalClaude = SRC_CLAUDE.replace(/\n/g, '\r\n');
  const firstEdit = 'First local edit.\r\n';
  const secondEdit = 'Second local edit.\n';
  const grokEdit = 'Independent local edit.\n';
  const captureArgs = ['--only', 'contracts', '--capture'];
  const beforeCapture = read(cp.state);
  const conflictIntact = () => read(srcClaude) === originalClaude && read(cp.claudeMd) === firstEdit
    && read(cp.claudeAgents) === secondEdit && backups(cp.claudeMd).length === 0 && backups(cp.claudeAgents).length === 0;
  writeFileSync(srcClaude, originalClaude);
  writeFileSync(cp.claudeMd, firstEdit);
  writeFileSync(cp.claudeAgents, secondEdit);
  writeFileSync(cp.grok, grokEdit);
  r = sync(captureHome, [...captureArgs, '--dry-run']);
  check('dry capture refuses the conflict and previews only the independent capture', r.code === 1
    && /FAIL\s+claude\s+.*conflicts/.test(r.out) && !/(?:ok|would)\s+claude\s+capture/.test(r.out)
    && /would\s+grok\s+capture/.test(r.out), r.out);
  check('dry capture preserves source, targets and state', conflictIntact() && read(srcGrok) === SRC_GROK
    && read(cp.grok) === grokEdit && read(cp.state) === beforeCapture);
  r = sync(captureHome, [...captureArgs, '--hosts', 'claude']);
  check('conflicting capture exits 1 without reporting a capture', r.code === 1
    && /FAIL\s+claude\s+.*conflicts/.test(r.out) && !/ok\s+claude\s+capture/.test(r.out), r.out);
  check('refused capture preserves source, targets, backups and state', conflictIntact() && read(cp.state) === beforeCapture);
  r = sync(captureHome, captureArgs);
  check('independent capture still succeeds alongside a conflict', r.code === 1 && conflictIntact()
    && read(srcGrok) === grokEdit && read(cp.grok) === grokEdit && sync(captureHome, ['--check', '--hosts', 'grok']).code === 0, r.out);
  const mixedState = JSON.parse(read(cp.state)).targets;
  const originalState = JSON.parse(beforeCapture).targets;
  check('mixed capture preserves refused targets in state', mixedState[cp.claudeMd] === originalState[cp.claudeMd]
    && mixedState[cp.claudeAgents] === originalState[cp.claudeAgents] && mixedState[cp.grok] !== originalState[cp.grok]);
  writeFileSync(cp.claudeAgents, firstEdit.replace(/\r\n/g, '\n'));
  r = sync(captureHome, captureArgs);
  check('equal live edits capture and sync to LF', r.code === 0 && read(srcClaude) === read(cp.claudeMd)
    && read(srcClaude) === read(cp.claudeAgents) && read(srcClaude) === firstEdit.replace(/\r\n/g, '\n')
    && sync(captureHome, ['--check']).code === 0, r.out);
  writeFileSync(srcClaude, SRC_CLAUDE);
  writeFileSync(srcGrok, SRC_GROK);

  // A CRLF checkout of the source is not drift.
  writeFileSync(srcClaude, SRC_CLAUDE.replace(/\n/g, '\r\n'));
  check('CRLF source reads as current', sync(home, ['--check']).code === 0);
  writeFileSync(srcClaude, SRC_CLAUDE);

  // Dry run on a fresh home writes nothing and runs only the read-only list commands.
  const dryHome = makeHome('dry');
  r = sync(dryHome, ['--dry-run']);
  const dp = paths(dryHome);
  check('dry run exits 0', r.code === 0, r.out);
  check('dry run writes nothing', [dp.claudeMd, dp.claudeAgents, dp.codex, dp.grok, dp.state].every((f) => !existsSync(f)));
  check('dry run leaves the Codex cache alone', !existsSync(cache(dirname(dp.codex), '1.1.0')));
  check('dry run prints the mutating commands', /would\s+codex\s+\$ codex plugin add code-ops-suite@code-ops/.test(r.out), r.out);
  check('dry run runs only list commands', r.argv.length > 0 && r.argv.every((a) => / list( |$)/.test(a)), r.argv.join('\n'));

  // Caches: exact argv per host, installed code-ops plugins only.
  const live = dirname(p.codex);
  const oldServer = modulePath(cache(live, '1.0.0'));
  const oldBytes = read(oldServer);
  const nextServer = modulePath(cache(live, '1.1.0'));
  const nextBytes = read(modulePath(source(live)));
  mkdirSync(cache(live, '0.9.0'));
  r = sync(home, ['--only', 'caches']);
  check('caches exit 0', r.code === 0, r.out);
  const list = 'codex plugin list --marketplace code-ops --json';
  const refresh = [list, 'codex plugin marketplace upgrade code-ops'];
  const upgrade = [...refresh, 'codex plugin add code-ops-suite@code-ops', list];
  const want = [
    'claude plugin list --json', 'claude plugin marketplace update code-ops',
    'claude plugin update code-ops-suite@code-ops', 'claude plugin update rigor@code-ops',
    ...upgrade,
    'grok plugin marketplace list', 'grok plugin list --json',
    'grok plugin marketplace update code-ops', 'grok plugin update researcher',
  ];
  check('stub CLIs receive the expected argv', isDeepStrictEqual(r.argv, want), r.argv.join('\n'));
  check('Codex keeps the original server and stale remnant and installs the new server',
    read(oldServer) === oldBytes && existsSync(cache(live, '0.9.0')) && read(nextServer) === nextBytes);
  check('isolating marketplace refresh preserves host configuration', read(join(live, 'config.toml')) === configText);
  const codexOnly = ['--only', 'caches', '--hosts', 'codex'];
  r = sync(home, codexOnly);
  check('--hosts limits the run and unchanged Codex plugins skip add', r.code === 0 && isDeepStrictEqual(r.argv, refresh), r.out);
  plugin(source(live), '1.2.0');
  r = sync(home, codexOnly, { SYNC_STUB_DISABLED: '1' });
  check('a disabled plugin upgrades without disturbing either running version', r.code === 0
    && isDeepStrictEqual(r.argv, upgrade) && read(oldServer) === oldBytes && read(nextServer) === nextBytes
    && read(modulePath(cache(live, '1.2.0'))) === read(modulePath(source(live))), r.out);
  r = sync(home, ['--only', 'caches'], { SYNC_STUB_FAIL: 'plugin update' });
  check('a failing CLI command exits 1', r.code === 1 && /FAIL/.test(r.out), r.out);

  // Failures before promotion must not publish. After promotion the selection must be checked.
  for (const [label, env, targetState] of [
    ['failed add', { SYNC_STUB_FAIL: 'plugin add' }, 'absent'],
    ['wrong staged bytes', { SYNC_STUB_CORRUPT: '1' }, 'absent'],
    ['destination created during add', { SYNC_STUB_RACE: '1' }, 'empty'],
    ['stale selected version', { SYNC_STUB_PIN: '1.0.0' }, 'published'],
    ['changed enabled state', { SYNC_STUB_FLIP: '1' }, 'published'],
  ]) {
    const dir = join(tmp, label);
    seedCodex(dir);
    r = sync(home, codexOnly, { CODEX_HOME: dir, ...env });
    const target = cache(dir, '1.1.0');
    const stage = read(`${dir}.stage`);
    const expected = targetState === 'published' ? upgrade : upgrade.slice(0, -1);
    let intact = !existsSync(target);
    if (targetState === 'empty') intact = existsSync(target) && !readdirSync(target).length;
    if (targetState === 'published') intact = read(modulePath(target)) === nextBytes;
    check(`Codex rejects ${label}`, r.code === 1 && isDeepStrictEqual(r.argv, expected)
      && read(modulePath(cache(dir, '1.0.0'))) === oldBytes && intact && stage && !existsSync(stage), r.out);
  }
  const ambiguous = join(tmp, 'ambiguous');
  seedCodex(ambiguous);
  const example = configText.slice(configText.indexOf('[marketplaces.')).replace('release/main', 'example');
  writeFileSync(join(ambiguous, 'config.toml'), ['developer_instructions = """', example, '"""', configText].join('\n'));
  r = sync(home, codexOnly, { CODEX_HOME: ambiguous });
  check('a marketplace example in a multiline string cannot select a different ref',
    r.code === 1 && isDeepStrictEqual(r.argv, [list]) && !existsSync(`${ambiguous}.stage`), r.out);

  const inline = join(tmp, 'inline');
  seedCodex(inline);
  const realTable = '[marketplaces]\ncode-ops = {source_type = "git", source = "https://example.test/code-ops.git", ref = "release/main"}';
  for (const delimiter of ['"""', "'''"]) {
    const instructions = ['developer_instructions = ' + delimiter, example, delimiter].join('\n');
    writeFileSync(join(inline, 'config.toml'), instructions + '\n' + realTable);
    r = sync(home, codexOnly, { CODEX_HOME: inline });
    check(`a ${delimiter} example cannot supply the only matching header`, r.code === 1
      && isDeepStrictEqual(r.argv, [list]) && !existsSync(`${inline}.stage`), r.out);
  }
  const prose = ['# """ comment', 'developer_instructions = """', "One developer's guide. # A heading", '"""'];
  writeFileSync(join(inline, 'config.toml'), [...prose, configText].join('\n'));
  r = sync(home, codexOnly, { CODEX_HOME: inline });
  check('ordinary multiline instructions allow the real registration', r.code === 0
    && isDeepStrictEqual(r.argv, upgrade), r.out);
  const unlinked = join(tmp, 'unlinked');
  seedCodex(unlinked);
  r = sync(home, codexOnly, { CODEX_HOME: unlinked, SYNC_STUB_UNLINK: '1' });
  check('a missing staging link preserves the refresh error and cleans up the registration',
    r.code === 1 && isDeepStrictEqual(r.argv, refresh) && /exit 3/.test(r.out) && !/ENOENT/.test(r.out)
    && !readdirSync(unlinked).some((name) => name.startsWith('.code-ops-sync-')), r.out);
  const mismatch = join(tmp, 'mismatch');
  seedCodex(mismatch);
  writeFileSync(join(mismatch, 'config.toml'), configText.replace('example.test', 'elsewhere.test'));
  r = sync(home, codexOnly, { CODEX_HOME: mismatch });
  check('a different Git registration fails before any mutation', r.code === 1
    && isDeepStrictEqual(r.argv, [list]) && !existsSync(`${mismatch}.stage`), r.out);

  const failedRefresh = join(tmp, 'failed refresh');
  seedCodex(failedRefresh);
  r = sync(home, codexOnly, { CODEX_HOME: failedRefresh, SYNC_STUB_FAIL: 'plugin marketplace upgrade' });
  check('a failed isolated refresh leaves no install or temporary home', r.code === 1
    && isDeepStrictEqual(r.argv, refresh) && read(modulePath(cache(failedRefresh, '1.0.0'))) === oldBytes
    && !readdirSync(failedRefresh).some((name) => name.startsWith('.code-ops-sync-')), r.out);

  const linked = join(tmp, 'linked source');
  seedCodex(linked);
  symlinkSync(source(linked, 'rigor'), join(source(linked), 'unexpected'), WIN ? 'junction' : 'dir');
  r = sync(home, codexOnly, { CODEX_HOME: linked });
  check('a link inside the source package stops installation', r.code === 1
    && isDeepStrictEqual(r.argv, refresh) && !existsSync(cache(linked, '1.1.0')), r.out);
  const swapped = join(tmp, 'swapped');
  seedCodex(swapped);
  r = sync(home, codexOnly, { CODEX_HOME: swapped, SYNC_STUB_REPLACE: '1' });
  const replacement = read(`${swapped}.stage`);
  check('a replaced staging directory is neither published nor removed', r.code === 1
    && replacement && read(join(replacement, 'owner')) === 'other' && !existsSync(cache(swapped, '1.1.0')), r.out);

  const rollback = join(tmp, 'rollback');
  seedCodex(rollback);
  plugin(source(rollback), '0.9.0');
  r = sync(home, codexOnly, { CODEX_HOME: rollback });
  check('an older marketplace release cannot displace a newer installation', r.code === 1
    && isDeepStrictEqual(r.argv, refresh) && !existsSync(cache(rollback, '0.9.0')), r.out);
  const custom = join(tmp, 'custom home');
  seedCodex(custom);
  const original = modulePath(cache(custom, '1.0.0'));
  writeFileSync(original, 'local edit');
  plugin(source(custom), '1.0.0');
  r = sync(home, codexOnly, { CODEX_HOME: custom });
  check('Codex refuses same-version drift', r.code === 1 && read(original) === 'local edit'
    && isDeepStrictEqual(r.argv, refresh), r.out);
  const outside = join(tmp, 'outside');
  mkdirSync(outside);
  plugin(source(custom), '1.2.0');
  symlinkSync(outside, cache(custom, '1.2.0'), WIN ? 'junction' : 'dir');
  r = sync(home, codexOnly, { CODEX_HOME: custom, SYNC_STUB_PIN: '1.0.0' });
  check('Codex refuses a linked destination', r.code === 1 && !readdirSync(outside).length
    && read(original) === 'local edit' && isDeepStrictEqual(r.argv, refresh), r.out);

  // Host skips: a missing home directory and a missing CLI are notes, not failures.
  const partial = makeHome('partial', ['claude', 'codex']);
  rmSync(join(bin, WIN ? 'grok.cmd' : 'grok'));
  r = sync(partial, []);
  check('missing host home is skipped', r.code === 0 && /skip\s+grok\s+.*does not exist/.test(r.out) && !existsSync(paths(partial).grok), r.out);
  r = sync(home, ['--only', 'caches']);
  check('missing CLI is skipped', r.code === 0 && /skip\s+grok\s+grok CLI not on PATH/.test(r.out), r.out);
  writeStub('grok');

  // Bad invocations.
  check('--force with --capture is exit 2', sync(home, ['--force', '--capture']).code === 2);
  check('unknown host is exit 2', sync(home, ['--hosts', 'cursor']).code === 2);
  check('--check with --only caches is exit 2', sync(home, ['--check', '--only', 'caches']).code === 2);
} finally {
  rmSync(tmp, { recursive: true, force: true });
}

console.log(fails.length ? `\n${fails.length} assertion(s) failed` : '\nall sync-global assertions pass');
process.exit(fails.length ? 1 : 0);
