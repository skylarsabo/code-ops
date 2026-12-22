#!/usr/bin/env node
// PreToolUse hook: on-by-default rewrite of a simple shell command into a digest run, so tool output
// enters the context compressed and receipted instead of whole.
//
// Reads a coding-agent PreToolUse payload from stdin. The digest itself prints a short output raw
// (see PASS-THROUGH in scripts/digest.mjs). A small result stays raw, but the rewrite still adds
// its command wrapper and one line of context. When the switch is on and the command
// meets the simple-command contract below, the hook returns `updatedInput` carrying
// `node "<plugin>/scripts/digest.mjs" [--cwd "<dir>"] -- <original tokens verbatim>` plus one
// line of `additionalContext`. Everything else passes through untouched.
//
// ONE NOTICE PER THREAD. With the store on, that line is sent once per session and subagent, marked by
// an empty file under `~/.claude/code-ops/digest/notice/`, because each digest already prints its own
// recovery hints. With the store off it is sent every time, since the hook then writes nothing and the
// output names no recovery path. No usable session id, or a failed write, sends the line.
//
//   node hooks/digest-rewrite.mjs   (reads the PreToolUse JSON payload on stdin)
//
// ON BY DEFAULT, OFF PER REPOSITORY OR USER. The hook does nothing when `CODE_OPS_DIGEST` is
// `off`, `0`, or `false` (case-insensitive) in its environment. The host supplies these switches
// through its documented process-environment configuration. With the hook on, every rewritten command's complete raw output is
// written under `~/.claude/code-ops/digest/<slug of this directory>/` and kept until the
// operator deletes it; `CODE_OPS_DIGEST_STORE=off` keeps the compression and writes nothing.
// Any value other than `off`, `0`, or `false`, including unset, keeps the hook on.
//
// SIMPLE-COMMAND CONTRACT. A rewrite happens only when every one of these holds:
//   - the command is at most 2000 characters;
//   - after an optional single leading `cd <dir> && `, the rest carries no `|`, `&`, `;`, `<`,
//     `>`, backtick, `$`, or newline, in any position — so no pipe, list, redirect, subshell,
//     expansion, or heredoc can survive;
//   - every token is bare (`[A-Za-z0-9_./\:@%+=,~^-]+`) or one double-quoted string holding
//     none of `"`, `$`, backtick, backslash, or newline;
//   - the first token names an allowlisted family, under the subcommand and second-token rules
//     in FAMILIES below;
//   - the command is not already a digest run.
// The `cd` directory token additionally carries no backslash: the hook hands it to `--cwd` as a
// path, where a POSIX shell would have read a backslash as an escape and reached a different
// directory. Every other token is appended verbatim into the same shell position it came from,
// which is why the contract can promise the shell reads it the same way in both positions.
//
// PERMISSION. For a rewrite the hook returns no `permissionDecision`. The installed host re-runs its whole
// permission evaluation against the rewritten command, so the operator's own rules decide the
// digest run as they would decide any other `node` call. The CONTRACTS section "Digest rewrite
// hook" carries the bundle evidence for that.
//
// WRITE GUARD. The one non-Bash input is a `Write` (whole-file overwrite), matched by its own
// hooks.json entry so a Write spawns no other hook. With `CODE_OPS_DIGEST_READ=lead`, the post-output
// digest records each digested Read; a `Write` to a path whose latest Read on the same thread was
// digested is denied until a ranged or whole Read of that path follows (writeDenial in
// scripts/digest-lib.mjs). Under `on` a ranged Read is digested again, so the guard stays unarmed.
// `Edit` is never denied. With any other switch value, the hook returns before it imports anything.
//
// FAIL-OPEN on every path: bad JSON, a missing command, another tool, or any thrown error exits
// 0 with no output. The hook never exits 2 and never spawns anything. A Bash call imports nothing,
// because it sits in front of every Bash call and owns a latency budget in the tens of
// milliseconds; only a `Write` with the Read switch on imports the library.

import { readFileSync, writeSync, writeFileSync, mkdirSync, existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const MAX_COMMAND = 2000;

// A bare token, and a double-quoted token whose body cannot change meaning between two
// positions on one command line.
const BARE_RE = /^[A-Za-z0-9_./\\:@%+=,~^-]+$/;
const QUOTED_RE = /^"[^"$`\\\n]*"$/;
// The `cd` target drops `\`, `~`, and a leading `-` from the bare set: `--cwd` takes it as a
// literal path, so a token the shell would expand (`~`, `~user`) or resolve (`-` for the previous
// directory) must pass through untouched rather than reach the digest as text.
const CD_BARE_RE = /^[A-Za-z0-9_./:@%+=,^][A-Za-z0-9_./:@%+=,^-]*$/;
// Any of these anywhere in the remainder means the shell would do more than run one command.
const METACHAR_RE = /[|&;<>`$\n\r]/;

// Command word to rule. `null` means the bare word is enough; a Set means the second token must
// be in it; a function decides the cases a list cannot.
const FAMILIES = {
  git: new Set(['diff', 'show', 'status', 'log', 'ls-files', 'blame']),
  gh: new Set(['pr', 'issue', 'run']),
  npm: new Set(['test', 'run']),
  pnpm: new Set(['test', 'run']),
  cargo: new Set(['test', 'build', 'check', 'clippy']),
  go: new Set(['test', 'build', 'vet']),
  grep: null,
  rg: null,
  cat: null,
  ls: null,
  find: null,
  tree: null,
  pytest: null,
  tsc: null,
  eslint: null,
  ruff: null,
  // `sed -n` reads and prints; an in-place flag anywhere makes it a write, which no digest may
  // silently run through.
  // GNU sed accepts any unambiguous abbreviation of --in-place (`--i`, `--in-p`), so every option
  // that starts with `i` after one or two dashes is a write, as is `i` inside a bundle.
  sed: (t) => (t[1] ?? '').startsWith('-n') && !t.slice(1).some((a) => /^--?i/.test(a) || /^-[a-hj-zA-Z]*i/.test(a)),
  node: (t) => /\.(mjs|js)$/.test(t[1] ?? '') || t[1] === '--test',
};

// `gh` writes structured output on request, and digesting structured output is the wrong tool:
// the caller asked for something a parser reads, not something a person reads.
const GH_STRUCTURED = new Set(['--json', '--jq', '--template']);

const unquote = (t) => (t.startsWith('"') ? t.slice(1, -1) : t);

// Splits on runs of spaces and tabs, keeping one double-quoted span per token and every token's
// bytes exactly as written. Returns null when a quote opens mid-token, closes mid-token, or
// never closes, and when any token fails the contract — each of those is a pass-through, never
// a repair.
function tokenize(command) {
  const tokens = [];
  const end = command.length;
  let i = 0;
  while (i < end) {
    while (i < end && (command[i] === ' ' || command[i] === '\t')) i++;
    if (i >= end) break;
    const start = i;
    let quoted = false;
    while (i < end && command[i] !== ' ' && command[i] !== '\t') {
      if (command[i] === '"') {
        if (i !== start) return null; // a quote may only open a token
        quoted = true;
        i++;
        while (i < end && command[i] !== '"') i++;
        if (i >= end) return null; // never closed
        i++;
        if (i < end && command[i] !== ' ' && command[i] !== '\t') return null; // closed mid-token
        break;
      }
      i++;
    }
    const token = command.slice(start, i);
    if (quoted ? !QUOTED_RE.test(token) : !BARE_RE.test(token)) return null;
    tokens.push(token);
  }
  return tokens;
}

function allowedFamily(tokens) {
  const values = tokens.map(unquote);
  const head = values[0];
  if (!Object.hasOwn(FAMILIES, head)) return false;
  const rule = FAMILIES[head];
  if (rule === null) return true;
  if (typeof rule === 'function') return rule(values);
  if (!rule.has(values[1] ?? '')) return false;
  if (head === 'gh' && values.some((v) => GH_STRUCTURED.has(v))) return false;
  return true;
}

// Returns the rewritten command, or null to pass through.
function rewrite(command, scriptPath) {
  const trimmed = command.trim();
  if (trimmed === '' || trimmed.length > MAX_COMMAND) return null;

  // Exactly one leading `cd <dir> && ` is allowed; whatever follows it must be metachar-free.
  let dir = null;
  let rest = trimmed;
  const cd = /^cd[ \t]+("[^"\n]*"|[^ \t\n]+)[ \t]*&&[ \t]*/.exec(trimmed);
  if (cd) {
    dir = cd[1];
    if (!CD_BARE_RE.test(dir) && !QUOTED_RE.test(dir)) return null;
    rest = trimmed.slice(cd[0].length);
  }
  if (rest === '' || METACHAR_RE.test(rest)) return null;

  const tokens = tokenize(rest);
  if (tokens === null || tokens.length === 0) return null;
  // Never double-wrap: a command that already runs the digest passes through as it stands.
  if (unquote(tokens[0]) === 'node' && unquote(tokens[1] ?? '').endsWith('digest.mjs')) return null;
  if (!allowedFamily(tokens)) return null;

  const cwd = dir === null ? '' : ` --cwd ${dir.startsWith('"') ? dir : `"${dir}"`}`;
  // CODE_OPS_DIGEST_STORE=off keeps the compression and writes no raw file and no receipt row;
  // the elision hints then carry no path and name only the line counts.
  const store = STORE_OFF ? ' --no-store' : '';
  return `node "${scriptPath}"${store}${cwd} -- ${tokens.join(' ')}`;
}

const STORE_OFF = /^(off|0|false)$/i.test(process.env.CODE_OPS_DIGEST_STORE ?? '');
const INTRO = 'This session received the following from the code-ops plugin while you were working. ';
const CONTEXT = `${INTRO}Output runs through the code-ops digest: a short output arrives raw, and a long one `
  + 'arrives compressed, with a sed hint per elided region into the raw file named in the trailer. '
  + 'Run the original command only if you need the whole output.';
const CONTEXT_NO_STORE = `${INTRO}Output digested by code-ops with the raw store off: elided regions are not `
  + 'recoverable. Run the original command if you need the whole output.';

// True the first time this session and subagent get a rewrite, or when that cannot be recorded.
const THREAD_ID = /^[A-Za-z0-9_-]{1,100}$/;
function firstNotice(payload) {
  const ids = [payload.session_id ?? payload.sessionId, payload.agent_id].filter((id) => id !== undefined && id !== null);
  if (!ids.length || !ids.every((id) => typeof id === 'string' && THREAD_ID.test(id))) return true;
  const dir = join(homedir(), '.claude', 'code-ops', 'digest', 'notice');
  try { mkdirSync(dir, { recursive: true }); } catch { return true; } // a file there throws EEXIST too
  try {
    writeFileSync(join(dir, ids.join('.')), '', { flag: 'wx' });
    return true;
  } catch (error) { return error?.code !== 'EEXIST'; }
}

// Prints a deny for a full Write over a digested Read. The library import is dynamic so a Bash call
// never pays for it.
async function guardWrite(payload) {
  if (!/^lead$/i.test(process.env.CODE_OPS_DIGEST_READ ?? '')) return;
  const filePath = payload?.tool_input?.file_path;
  if (typeof filePath !== 'string' || filePath === '') return;
  const libPath = join(dirname(fileURLToPath(import.meta.url)), '..', 'scripts', 'digest-lib.mjs');
  if (!existsSync(libPath)) return;
  const { writeDenial } = await import(pathToFileURL(libPath).href);
  const reason = writeDenial({
    sessionId: typeof payload.session_id === 'string' && payload.session_id !== '' ? payload.session_id : undefined,
    agentId: typeof payload.agent_id === 'string' && payload.agent_id !== '' ? payload.agent_id : undefined,
    cwd: typeof payload.cwd === 'string' ? payload.cwd : undefined,
    filePath,
  });
  if (reason) writeSync(1, `${JSON.stringify({ hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: reason } })}
`);
}

async function main() {
  if (/^(off|0|false)$/i.test(process.env.CODE_OPS_DIGEST ?? '')) return;

  let raw = '';
  try { raw = readFileSync(0, 'utf8'); } catch { return; }
  let payload;
  try { payload = JSON.parse(raw.replace(/^\uFEFF/, '')); } catch { return; }
  if (payload?.tool_name === 'Write') { await guardWrite(payload); return; }
  const name = String(payload?.tool_name ?? payload?.toolName ?? payload?.tool?.name ?? '').toLowerCase();
  if (!['bash', 'shell', 'exec_command', 'functions.exec_command', 'run_terminal_command'].some((tool) => name === tool || name.endsWith(`.${tool}`))) return;
  const toolInput = payload?.tool_input ?? payload?.toolInput ?? payload?.input;
  if (!toolInput || typeof toolInput !== 'object') return;
  const commandKey = typeof toolInput.command === 'string' ? 'command' : typeof toolInput.cmd === 'string' ? 'cmd' : null;
  if (!commandKey) return;
  const command = toolInput[commandKey];

  // Resolved from this file, the way enforce-traceless.mjs resolves the scanner. Forward slashes
  // so the quoted path carries no backslash for the shell to read as an escape.
  const scriptPath = join(dirname(fileURLToPath(import.meta.url)), '..', 'scripts', 'digest.mjs')
    .replaceAll('\\', '/');
  if (/["$`]/.test(scriptPath) || !existsSync(scriptPath)) return;

  const rewritten = rewrite(command, scriptPath);
  if (rewritten === null) return;

  // The whole tool input carries forward with the command replaced, so a caller's description,
  // timeout, or background flag survives the rewrite.
  writeSync(1, `${JSON.stringify({
    hookSpecificOutput: {
      hookEventName: 'PreToolUse',
      updatedInput: { ...toolInput, [commandKey]: rewritten },
      ...(STORE_OFF ? { additionalContext: CONTEXT_NO_STORE } : firstNotice(payload) ? { additionalContext: CONTEXT } : {}),
    },
  })}\n`);
}

try { await main(); } catch { /* fail open: a hook error must never cost the operator a tool call */ }
process.exit(0);
