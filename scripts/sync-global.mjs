#!/usr/bin/env node
// Keep this machine current with the marketplace: install the user-wide agent contracts from
// global-contracts/ and refresh the installed code-ops plugin caches for Claude Code, Codex, and
// Grok Build. Run it after every merge to main, because the caches pull merged main from GitHub.
//
//   node scripts/sync-global.mjs [--dry-run | --check] [--only contracts|caches]
//                                [--hosts claude,codex,grok] [--force | --capture]
//
// Contracts. Each host has fixed targets, and each source is a derived render of
// global-contracts/AGENTS.source.md (scripts/render-global-contracts.mjs writes them):
//   claude  ~/.claude/CLAUDE.md and ~/.claude/AGENTS.md    <- global-contracts/AGENTS.claude.md
//           (byte-identical, verified after the write)
//   codex   $CODEX_HOME/AGENTS.md (default ~/.codex)        <- global-contracts/AGENTS.codex.md
//   grok    $GROK_HOME/rules/code-ops-global.md             <- global-contracts/AGENTS.grok.md
//           (default ~/.grok; Grok loads every rules/*.md as a global rule)
// This script reads only the derived files and never runs the renderer.
// A host whose home directory does not exist is skipped. Content is compared and written with
// LF line endings, so a CRLF checkout on Windows never reads as drift.
//
// Safety: another user's own global contract is never silently replaced. The state file
// ~/.claude/code-ops/global-sync.json records the sha256 this script last wrote per target. A
// target is overwritten only when it is absent, already equal to the source, or still equal to
// the last-written sha. Otherwise the host is refused until the operator picks --force (back up
// and overwrite) or --capture (copy the live file into the repo source, then sync). Different
// content is always backed up to <file>.bak-YYYY-MM-DD before an overwrite.
//
// Caches. Per host, only the code-ops plugins already installed there are refreshed:
//   claude  plugin marketplace update code-ops, then plugin update <p>@code-ops
//   codex   plugin marketplace upgrade code-ops, then install new versions in an isolated home.
//           Publish verified version directories beside active copies and check CLI selection.
//           Running services keep their original scripts until the host starts new ones.
//   grok    plugin marketplace update code-ops (the name; the URL is refused), then plugin update <p>
// A missing host CLI is a skip, not a failure. Every CLI runs with a fixed argv; a .cmd/.bat
// shim on Windows runs through cmd.exe only after every argument passes a strict character check.
//
// --dry-run writes nothing and runs only the read-only list commands; it prints each change and
// each command it would run. --check compares contracts only, writes nothing, and exits 1 on
// drift. CODE_OPS_SYNC_HOME overrides the home directory (the eval uses a temp home).
//
// Exit: 0 = every step passed or was skipped; 1 = a step failed, a target was refused, or
// --check found drift; 2 = bad invocation.

import { spawnSync } from 'node:child_process';
import { accessSync, constants, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, statSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { delimiter, dirname, extname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseOrDie, sha256 as sha, spawnSpec, usage } from './cli-lib.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const SOURCE_DIR = join(ROOT, 'global-contracts');
const MARKETPLACE = 'code-ops';
const HOSTS = ['claude', 'codex', 'grok'];
const CMD_TIMEOUT_MS = 300000;
const USAGE = 'usage: sync-global.mjs [--dry-run | --check] [--only contracts|caches] [--hosts claude,codex,grok] [--force | --capture]';

const { flags } = parseOrDie(process.argv.slice(2), {
  'dry-run': { value: false }, check: { value: false }, force: { value: false }, capture: { value: false },
  only: { value: true }, hosts: { value: true },
}, USAGE);
if (flags.only !== undefined && !['contracts', 'caches'].includes(flags.only)) usage([`x --only must be contracts or caches`, USAGE]);
if (flags.force && flags.capture) usage(['x --force and --capture are exclusive', USAGE]);
if (flags.check && (flags['dry-run'] || flags.force || flags.capture || flags.only === 'caches')) {
  usage(['x --check compares contracts only and takes no --dry-run, --force, --capture, or --only caches', USAGE]);
}
const hosts = flags.hosts === undefined ? HOSTS : flags.hosts.split(',').map((h) => h.trim()).filter(Boolean);
if (!hosts.length || hosts.some((h) => !HOSTS.includes(h))) usage([`x --hosts takes a comma list of ${HOSTS.join(', ')}`, USAGE]);
const dryRun = flags['dry-run'];
const doContracts = flags.only !== 'caches';
const doCaches = flags.only !== 'contracts' && !flags.check;

const HOME = resolve(process.env.CODE_OPS_SYNC_HOME || homedir());
const STATE_PATH = join(HOME, '.claude', 'code-ops', 'global-sync.json');
let failed = false;
const line = (tag, host, text) => console.log(`${tag.padEnd(5)} ${host.padEnd(6)} ${text}`);
const fail = (host, text) => { failed = true; line('FAIL', host, text); };

// ---------------------------------------------------------------- hosts

function hostHome(host) {
  if (host === 'claude') return join(HOME, '.claude');
  if (host === 'codex') return resolve(process.env.CODEX_HOME || join(HOME, '.codex'));
  return resolve(process.env.GROK_HOME || join(HOME, '.grok'));
}

function contractTargets(host) {
  const dir = hostHome(host);
  if (host === 'claude') return { source: 'AGENTS.claude.md', files: [join(dir, 'CLAUDE.md'), join(dir, 'AGENTS.md')] };
  if (host === 'codex') return { source: 'AGENTS.codex.md', files: [join(dir, 'AGENTS.md')] };
  return { source: 'AGENTS.grok.md', files: [join(dir, 'rules', 'code-ops-global.md')] };
}

const isDir = (p) => { try { return statSync(p).isDirectory(); } catch { return false; } };

// ---------------------------------------------------------------- contracts

const lf = (text) => text.replace(/\r\n/g, '\n');
const readLf = (path) => (existsSync(path) ? lf(readFileSync(path, 'utf8')) : null);

function loadState() {
  try {
    const state = JSON.parse(readFileSync(STATE_PATH, 'utf8'));
    return state && typeof state.targets === 'object' && state.targets ? state : { version: 1, targets: {} };
  } catch { return { version: 1, targets: {} }; }
}

function backupPath(file) {
  const base = `${file}.bak-${new Date().toISOString().slice(0, 10)}`;
  let candidate = base;
  for (let n = 2; existsSync(candidate); n++) candidate = `${base}-${n}`;
  return candidate;
}

// Classify one live file against its source: current, create, update (safe overwrite), or drift.
function classify(file, source, state) {
  const live = readLf(file);
  if (live === null) return { file, live, kind: 'create' };
  if (live === source) return { file, live, kind: readFileSync(file, 'utf8') === source ? 'current' : 'update' };
  if (state.targets[file] === sha(live)) return { file, live, kind: 'update' };
  return { file, live, kind: 'drift' };
}

function syncContracts(activeHosts) {
  const state = loadState();
  const sources = {};
  const readSource = (name) => (sources[name] ??= readLf(join(SOURCE_DIR, name)));
  const plans = [];
  for (const host of activeHosts) {
    const { source, files } = contractTargets(host);
    if (readSource(source) === null) { fail(host, `source missing: ${join(SOURCE_DIR, source)}`); continue; }
    plans.push({ host, source, files });
  }

  // --capture: a drifted live file becomes the new repo source. Two different live edits for
  // one source cannot both win, so that source fails instead of picking one silently.
  const refusedSources = new Set();
  if (flags.capture) {
    const captured = new Map();
    for (const plan of plans) {
      for (const file of plan.files) {
        const c = classify(file, readSource(plan.source), state);
        if (c.kind !== 'drift') continue;
        const candidate = captured.get(plan.source);
        if (candidate && candidate.live !== c.live) {
          fail(plan.host, `${file}: conflicts with another live edit of ${plan.source}; capture one by hand`);
          refusedSources.add(plan.source);
          continue;
        }
        if (!candidate) captured.set(plan.source, { host: plan.host, file, live: c.live });
      }
    }
    for (const [name, { host, file, live }] of captured) {
      if (refusedSources.has(name)) continue;
      if (!dryRun) writeFileSync(join(SOURCE_DIR, name), live);
      sources[name] = live;
      line(dryRun ? 'would' : 'ok', host, `capture ${file} -> ${join(SOURCE_DIR, name)}`);
      line('warn', host, `${name} is a derived render: port this edit into ${join(SOURCE_DIR, 'AGENTS.source.md')}, or render-global-contracts.mjs --check rejects it`);
    }
  }

  let stateChanged = false;
  for (const plan of plans) {
    if (refusedSources.has(plan.source)) continue;
    const source = readSource(plan.source);
    const checks = plan.files.map((file) => classify(file, source, state));
    const drifted = checks.filter((c) => c.kind === 'drift');
    if (flags.check) {
      for (const c of checks) {
        if (c.kind === 'current') line('ok', plan.host, `${c.file} current`);
        else fail(plan.host, `${c.file} ${c.kind === 'create' ? 'absent' : 'differs from'} ${plan.source}`);
      }
      continue;
    }
    // The host is all-or-nothing, so the Claude pair never ends up half-written.
    if (drifted.length && !flags.force) {
      for (const c of drifted) fail(plan.host, `${c.file} has local edits this script did not write; rerun with --force to back up and overwrite, or --capture to copy it into ${join(SOURCE_DIR, plan.source)}`);
      continue;
    }
    for (const c of checks) {
      if (c.kind === 'current') {
        // Record a matching file too, or the next source change would read it as a local edit.
        if (!dryRun && state.targets[c.file] !== sha(source)) { state.targets[c.file] = sha(source); stateChanged = true; }
        line('ok', plan.host, `${c.file} current`);
        continue;
      }
      const backup = c.live !== null && c.live !== source ? backupPath(c.file) : null;
      const note = `${c.kind === 'create' ? 'create' : 'update'} ${c.file}${backup ? ` (backup ${backup})` : ''}`;
      if (dryRun) { line('would', plan.host, note); continue; }
      if (backup) writeFileSync(backup, readFileSync(c.file));
      mkdirSync(dirname(c.file), { recursive: true });
      writeFileSync(c.file, source);
      state.targets[c.file] = sha(source);
      stateChanged = true;
      line('ok', plan.host, note);
    }
    if (!dryRun && plan.files.length > 1) {
      const [first, ...rest] = plan.files.map((f) => readFileSync(f));
      if (rest.some((b) => !b.equals(first))) fail(plan.host, `${plan.files.join(' and ')} are not byte-identical`);
    }
  }
  if (stateChanged && !dryRun) {
    mkdirSync(dirname(STATE_PATH), { recursive: true });
    writeFileSync(STATE_PATH, `${JSON.stringify(state, null, 2)}\n`);
  }
}

// ---------------------------------------------------------------- host CLIs

// PATH lookup without a shell. On Windows only PATHEXT extensions resolve, which is how a
// shell would resolve a bare name too.
function which(name) {
  const exts = process.platform === 'win32' ? (process.env.PATHEXT || '.COM;.EXE;.BAT;.CMD').split(';').filter(Boolean) : [''];
  for (const dir of (process.env.PATH || '').split(delimiter).filter(Boolean)) {
    for (const ext of exts) {
      const candidate = resolve(dir, name + ext.toLowerCase());
      try {
        if (!statSync(candidate).isFile()) continue;
        if (process.platform !== 'win32') accessSync(candidate, constants.X_OK);
        return candidate;
      } catch { /* not here */ }
    }
  }
  return null;
}

// Every argument is a fixed token or a value checked here, so nothing a host CLI printed can
// reach cmd.exe as syntax. A value outside this set fails the step instead of being escaped.
const SAFE_ARG = /^[A-Za-z0-9@._:/+-]+$/;

function run(exe, args, options = {}) {
  if (args.some((a) => !SAFE_ARG.test(a))) return { status: null, error: `unsafe argument in ${JSON.stringify(args)}` };
  // Stricter than the shared rewrite, which escapes: a shim path carrying cmd metacharacters is
  // refused outright, because every path here comes from PATH and none should need escaping.
  if (process.platform === 'win32' && /^\.(cmd|bat)$/i.test(extname(exe)) && /["%^&|<>]/.test(exe)) {
    return { status: null, error: `shim path has cmd metacharacters: ${exe}` };
  }
  // Node refuses to spawn a .cmd/.bat shim without a shell (CVE-2024-27980 hardening).
  const spec = spawnSpec(exe, args);
  const r = spawnSync(spec.file, spec.args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: CMD_TIMEOUT_MS, maxBuffer: 64 * 1024 * 1024, ...spec.options, ...options });
  if (r.error) return { status: null, error: r.error.message };
  return { status: r.status, stdout: r.stdout || '', stderr: r.stderr || '' };
}

const lastLine = (text) => (text || '').trim().split(/\r?\n/).pop() || '';

function parseJson(text) { try { return JSON.parse(text); } catch { return undefined; } }

function runStep(host, exe, args, options = {}) {
  const shown = `$ ${host} ${args.join(' ')}${options.env ? ' (isolated home)' : ''}`;
  if (dryRun) { line('would', host, shown); return; }
  const r = run(exe, args, options);
  if (r.status !== 0) {
    // Git errors can include the configured remote. Keep isolated diagnostics local.
    const detail = options.env ? (r.error ? 'could not run' : 'exit ' + r.status)
      : r.error || `exit ${r.status}: ${lastLine(r.stderr) || lastLine(r.stdout)}`;
    throw new Error(`${shown} -> ${detail}`);
  }
  line('ok', host, shown);
}

function installedCodex(exe) {
  const r = run(exe, ['plugin', 'list', '--marketplace', MARKETPLACE, '--json']);
  const list = r.status === 0 ? parseJson(r.stdout) : undefined;
  if (!Array.isArray(list?.installed)) throw new Error(`plugin list --json failed: ${r.error || lastLine(r.stderr)}`);
  return list.installed.filter((p) => p?.marketplaceName === MARKETPLACE);
}

// Never follow links on the way into a cache or inside a package. A version that
// already exists belongs to its current readers, even if its manifest is gone.
function directory(root, ...parts) {
  let path = root;
  for (const part of parts) {
    path = join(path, part);
    if (!lstatSync(path).isDirectory()) throw new Error(`expected a regular directory at ${part}`);
  }
  return path;
}

// A host command can run for several minutes. Before a rename or recursive
// cleanup, confirm that the directory still belongs to this operation.
function guardDirectory(path) {
  const before = lstatSync(path, { bigint: true });
  if (!before.isDirectory()) throw new Error('expected a regular directory');
  return () => {
    const after = lstatSync(path, { bigint: true });
    if (!after.isDirectory() || before.dev !== after.dev || before.ino !== after.ino) {
      throw new Error('directory replaced during plugin installation, refusing to modify it');
    }
  };
}

function treeHash(root) {
  const entries = readdirSync(root).sort().map((name) => {
    const path = join(root, name);
    const stat = lstatSync(path);
    if (stat.isDirectory()) return [name, 'dir', treeHash(path)];
    if (!stat.isFile()) throw new Error('plugin contains a link or special file');
    return [name, 'file', sha(readFileSync(path))];
  });
  return sha(JSON.stringify(entries));
}

const cacheParts = ['plugins', 'cache', MARKETPLACE];
const release = /^(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)$/;

// A live "plugin add" can delete the scripts used by a running server, even
// when the command succeeds. Let the CLI install in a private home instead.
// Publish just the verified version directory, never its configuration.
function installCodexVersion(exe, plugin, home, stage, step) {
  const { name, version, enabled } = plugin;
  const from = directory(home, '.tmp', 'marketplaces', MARKETPLACE, 'codex-marketplace', 'plugins', name);
  const hash = treeHash(from);
  const manifest = parseJson(readFileSync(join(from, '.codex-plugin', 'plugin.json'), 'utf8'));
  const next = manifest?.version;
  if (manifest?.name !== name || typeof next !== 'string' || !release.test(next)
      || next.localeCompare(version, 'en', { numeric: true }) < 0) {
    throw new Error(`invalid release or downgrade for ${name}`);
  }
  const parent = directory(home, ...cacheParts, name);
  const current = directory(parent, version);
  if (next === version) {
    if (treeHash(current) !== hash) throw new Error(`${name} ${version} differs from the marketplace, leaving it untouched`);
    line('ok', 'codex', `${name} ${version} already current`);
    return;
  }

  const target = join(parent, next);
  if (lstatSync(target, { throwIfNoEntry: false })) throw new Error(`${name} ${next} already exists, leaving it untouched`);
  const checkParent = guardDirectory(parent);
  step(['plugin', 'add', `${name}@${MARKETPLACE}`]);
  const staged = directory(stage, ...cacheParts, name, next);
  if (treeHash(staged) !== hash) throw new Error(`staged ${name} ${next} differs from the marketplace`);
  directory(home, ...cacheParts, name);
  checkParent();
  if (lstatSync(target, { throwIfNoEntry: false })) throw new Error(`${name} ${next} appeared during installation`);
  renameSync(staged, target);
  const selected = installedCodex(exe).filter((row) => row.name === name);
  if (selected.length !== 1 || selected[0].version !== next || selected[0].enabled !== enabled) {
    throw new Error(`could not verify ${name} ${next} and its enabled state after sync`);
  }
  line('ok', 'codex', `${name} ${next} selected, earlier versions retained`);
}

// The CLI writes a section header on its own line. The same line inside a
// multiline TOML string is prose, even if the real registration uses an
// unsupported inline table. Track only quotes, escapes and comments here.
function insideString(lines, end) {
  let delimiter = '';
  for (const line of lines.slice(0, end)) {
    for (let i = 0; i < line.length; i++) {
      const c = line[i];
      if (!delimiter) {
        if (c === '#') break;
        if (c !== '"' && c !== "'") continue;
        delimiter = line.startsWith(c.repeat(3), i) ? c.repeat(3) : c;
        i += delimiter.length - 1;
      } else if (c === '\\' && delimiter[0] === '"') {
        i++;
      } else if (line.startsWith(delimiter, i)) {
        i += delimiter.length - 1;
        // TOML permits up to two quotes just before a closing triple.
        if (delimiter.length === 3) while (line[i + 1] === c) i++;
        delimiter = '';
      }
    }
  }
  return !!delimiter;
}

// Only the Git registration belongs in the temporary home. Use the CLI's
// generated scalar and list forms, and refuse unfamiliar settings instead
// of guessing a ref or copying the operator's configuration.
function marketplaceConfig(home, installed) {
  const config = join(home, 'config.toml');
  if (!lstatSync(config).isFile()) throw new Error('expected a regular host configuration');
  const lines = readFileSync(config, 'utf8').split(/\r?\n/).map((line) => line.trim());
  // A multiline instruction can contain an example registration. Refuse
  // ambiguous headers before a command can fetch the wrong revision.
  const headers = lines.filter((line) => /^\[\s*marketplaces\s*\.\s*(?:code-ops|"code-ops"|'code-ops')\s*\]\s*(?:#.*)?$/.test(line));
  if (headers.length !== 1) throw new Error('expected one code-ops Git marketplace configuration');
  const start = lines.indexOf(headers[0]);
  if (insideString(lines, start)) throw new Error('marketplace header appears inside a string');
  const fields = new Map();
  for (const line of lines.slice(start + 1)) {
    if (line.startsWith('[')) break;
    if (!line || line.startsWith('#')) continue;
    const [, key, value] = /^(source_type|source|ref|sparse_paths)\s*=\s*(.+)$/.exec(line) ?? [];
    const parsed = parseJson(value);
    if (!key || fields.has(key) || (key === 'sparse_paths'
      ? !Array.isArray(parsed) || !parsed.every((item) => typeof item === 'string')
      : typeof parsed !== 'string' || !parsed)) {
      throw new Error('unsupported code-ops marketplace configuration');
    }
    fields.set(key, parsed);
  }
  if (fields.get('source_type') !== 'git' || !fields.get('source') || installed.some(({ marketplaceSource: source }) =>
    source?.sourceType !== 'git' || source.source !== fields.get('source'))) {
    throw new Error('configured Git marketplace differs from installed source');
  }
  return ['[marketplaces.code-ops]', ...Array.from(fields, ([key, value]) => key + ' = ' + JSON.stringify(value)), ''].join('\n');
}

// Marketplace upgrade itself can reinstall plugins. Share only the managed
// marketplace snapshots, never the live plugin cache or user settings.
function syncCodex(exe, installed) {
  const upgrade = ['plugin', 'marketplace', 'upgrade', MARKETPLACE];
  if (dryRun) {
    runStep('codex', exe, upgrade);
    for (const { name } of installed) line('would', 'codex', `$ codex plugin add ${name}@${MARKETPLACE} (isolated home if newer)`);
    return;
  }
  const home = hostHome('codex');
  const config = marketplaceConfig(home, installed);
  const markets = directory(home, '.tmp', 'marketplaces');
  const market = directory(markets, MARKETPLACE);
  for (const { name, version, enabled, source } of installed) {
    if (!/^[a-z0-9-]+$/.test(name) || typeof version !== 'string' || !release.test(version) || typeof enabled !== 'boolean') {
      throw new Error('invalid installed plugin identity');
    }
    if (source?.source !== 'local' || source.path !== join(market, 'codex-marketplace', 'plugins', name)) {
      throw new Error(`unexpected marketplace source for ${name}`);
    }
  }
  const stage = mkdtempSync(join(home, '.code-ops-sync-'));
  const checkStage = guardDirectory(stage);
  const link = join(stage, '.tmp', 'marketplaces');
  let linked = false;
  try {
    mkdirSync(dirname(link));
    writeFileSync(join(stage, 'config.toml'), config, { flag: 'wx', mode: 0o600 });
    symlinkSync(markets, link, process.platform === 'win32' ? 'junction' : 'dir');
    linked = true;
    const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => key.toUpperCase() !== 'CODEX_HOME'));
    env.CODEX_HOME = stage;
    const step = (args) => {
      checkStage();
      runStep('codex', exe, args, { env });
      checkStage();
    };
    step(upgrade);
    for (const plugin of installed) installCodexVersion(exe, plugin, home, stage, step);
  } finally {
    checkStage();
    if (linked) {
      // A failed upgrade may already have removed its link or temp directory.
      const temp = lstatSync(dirname(link), { throwIfNoEntry: false });
      if (temp && !temp.isDirectory()) throw new Error('temporary marketplace parent was replaced');
      const entry = temp && lstatSync(link, { throwIfNoEntry: false });
      if (entry && !entry.isSymbolicLink()) throw new Error('temporary marketplace link was replaced');
      if (entry) unlinkSync(link);
    }
    rmSync(stage, { recursive: true, force: true });
  }
}

// Each host: the read-only probes that decide the plan, then the mutating commands.
const CACHE_HOSTS = {
  claude(exe, plugins) {
    const r = run(exe, ['plugin', 'list', '--json']);
    const list = r.status === 0 ? parseJson(r.stdout) : undefined;
    if (!Array.isArray(list)) return { error: `plugin list --json failed: ${r.error || lastLine(r.stderr)}` };
    const names = list.map((p) => String(p?.id || '')).filter((id) => id.endsWith(`@${MARKETPLACE}`))
      .map((id) => id.slice(0, -MARKETPLACE.length - 1)).filter((n) => plugins.includes(n));
    return { names, commands: [['plugin', 'marketplace', 'update', MARKETPLACE], ...names.map((n) => ['plugin', 'update', `${n}@${MARKETPLACE}`])] };
  },
  codex(exe, plugins) {
    const installed = installedCodex(exe).filter((p) => plugins.includes(p.name));
    const names = installed.map((p) => p.name);
    if (new Set(names).size !== names.length) throw new Error('duplicate installed plugin identity');
    return { names, installed };
  },
  grok(exe, plugins) {
    const m = run(exe, ['plugin', 'marketplace', 'list']);
    if (m.status !== 0) return { error: `plugin marketplace list failed: ${m.error || lastLine(m.stderr)}` };
    const url = m.stdout.split(/\r?\n/).map((l) => l.match(new RegExp(`^\\s*${MARKETPLACE}:\\s*(\\S+)\\s*$`))).find(Boolean)?.[1];
    if (!url) return { names: [], skip: `marketplace ${MARKETPLACE} is not configured` };
    const r = run(exe, ['plugin', 'list', '--json']);
    const list = r.status === 0 ? parseJson(r.stdout) : undefined;
    if (!Array.isArray(list)) return { error: `plugin list --json failed: ${r.error || lastLine(r.stderr)}` };
    const names = list.filter((p) => p?.marketplace === MARKETPLACE && plugins.includes(p?.name)).map((p) => p.name);
    return { names, commands: [['plugin', 'marketplace', 'update', MARKETPLACE], ...names.map((n) => ['plugin', 'update', n])] };
  },
};

function syncCaches(activeHosts) {
  let plugins;
  try {
    plugins = JSON.parse(readFileSync(join(ROOT, '.claude-plugin', 'marketplace.json'), 'utf8')).plugins.map((p) => p.name);
  } catch (error) { fail('caches', `cannot read .claude-plugin/marketplace.json: ${error.message}`); return; }
  for (const host of activeHosts) {
    const exe = which(host);
    if (!exe) { line('skip', host, `${host} CLI not on PATH; caches not refreshed`); continue; }
    try {
      const plan = CACHE_HOSTS[host](exe, plugins);
      if (plan.error) { fail(host, plan.error); continue; }
      if (plan.skip || !plan.names.length) { line('skip', host, plan.skip || `no ${MARKETPLACE} plugins installed`); continue; }
      if (host === 'codex') syncCodex(exe, plan.installed);
      else for (const args of plan.commands) runStep(host, exe, args);
    } catch (error) { fail(host, error.message); }
  }
}

// ---------------------------------------------------------------- main

const activeHosts = hosts.filter((host) => {
  if (isDir(hostHome(host))) return true;
  line('skip', host, `${hostHome(host)} does not exist`);
  return false;
});
if (doContracts) syncContracts(activeHosts);
if (doCaches) syncCaches(activeHosts);
if (dryRun) console.log('dry run: nothing was written');
process.exit(failed ? 1 : 0);
