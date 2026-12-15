#!/usr/bin/env node
// Execution-receipt ledger for the code-ops suite — the mechanical floor under "I ran it".
//
//   node scripts/run-proof.mjs record [--receipts <path>] -- <cmd ...>
//   node scripts/run-proof.mjs verify <RUN_RECEIPTS.md> [--only RCPT-NNN] [--root <repo>] [--report-only]
//   node scripts/run-proof.mjs match <RUN_RECEIPTS.md> --only RCPT-NNN --head <full sha> --exit <code> -- <cmd ...>
//
// WHY: the proven field failure is fabricated tool output — a transcript that SHOWS a passing
// run that never happened. `record` wraps the real execution: it spawns the command directly
// (everything after `--`; first token = executable, no shell), tees stdout+stderr through to
// the console, appends a receipt row
//
//   | RCPT-NNN | <ISO timestamp> | <git HEAD sha> | <exit code> | <sha256 of output> | <command> |
//
// to the receipts ledger (default RUN_RECEIPTS.md in cwd; created with its header if absent;
// numbering = max existing RCPT + 1), then exits with the wrapped command's own exit code —
// a failing test still fails the wrapper, and the row is the receipt a reviewer can replay.
//
// `verify` re-executes every row's command from the repo root and compares EXIT CODES — the
// exit code is the contract. Both paths hash output chunks as they arrive. Replay does not
// print child output. Hash differences are advisory (timestamps, tmp paths and stream
// interleaving make output legitimately vary). Each command is printed BEFORE it
// runs, so a hung or hostile replay is attributable. Replaying a model-authored ledger is an
// injection surface: verify REFUSES (fail closed; skip+warn under --report-only) any row whose
// command tokens contain `..` traversal, an absolute path outside --root, or a shell
// metacharacter (; | & $ ` < >) — and any row it cannot parse. No general shell is involved on
// record or replay. On Windows a .cmd/.bat shim (npm, npx, tsx, ...) cannot be spawned
// directly — bare `npm` is not found and `npm.cmd` throws EINVAL under Node's shim hardening —
// so BOTH record and replay resolve the executable and, when it is a .cmd/.bat shim, rewrite
// the spawn to `cmd.exe /d /s /c "<escaped line>"` with quoted, single-caret-escaped arguments
// and windowsVerbatimArguments. The receipt records the ORIGINAL tokens; the token screening
// above still applies to them, and the rewrite never widens what a row can express.
//
// Exit: record → the wrapped command's exit code (2 on usage / unrecordable command, 127 if
// the executable cannot be spawned — no receipt is written for a run that never happened).
// verify → non-zero on any exit-code mismatch, refused row, or unparseable row, unless
// --report-only.
// match → 0 for a unique matching row, 1 for invalid evidence, 2 on usage or read error.
// It checks recorded fields without replay or repository inspection.

import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { spawn, execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { resolve, isAbsolute, sep } from 'node:path';
import { parseFlags, spawnSpec, UsageError } from './cli-lib.mjs';

const META_RE = /[;|&$`<>]/; // shell metacharacters — refused on replay (see header)
const UNRECORDABLE_RE = /[|\r\n]/;
const RECEIPT_ID_RE = /^RCPT-\d+$/;
const INTEGER_RE = /^-?\d+$/;
const FULL_HEAD_RE = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/i;

function usage() {
  console.error('usage: run-proof.mjs record [--receipts <path>] -- <cmd ...>');
  console.error('       run-proof.mjs verify <RUN_RECEIPTS.md> [--only RCPT-NNN] [--root <repo>] [--report-only]');
  console.error('       run-proof.mjs match <RUN_RECEIPTS.md> --only RCPT-NNN --head <full sha> --exit <code> -- <cmd ...>');
  process.exit(2);
}

function headSha(cwd) {
  try { return execFileSync('git', ['rev-parse', 'HEAD'], { cwd, stdio: ['ignore', 'pipe', 'ignore'], timeout: 10000 }).toString().trim(); }
  catch { return 'unknown'; } // outside a repo the receipt still records the run, just unpinned
}

// A token is stored raw when it round-trips through whitespace splitting; anything with
// whitespace or a double quote is JSON-quoted so verify reconstructs the exact argv. A `|`
// or newline cannot live in a markdown table cell (and `|` is refused on replay anyway) —
// refuse to record those rather than write a row that can never verify.
function encodeToken(t) {
  if (UNRECORDABLE_RE.test(t)) {
    console.error(`x cannot record a command token containing '|' or a newline in a table row: ${JSON.stringify(t)}`);
    process.exit(2);
  }
  return t === '' || /\s|"/.test(t) ? JSON.stringify(t) : t;
}

// Inverse of encodeToken: whitespace-split, except a token opening with `"` is parsed as a
// JSON string. Returns null on anything malformed (unterminated quote, bad escape) — the
// caller treats that row as unparseable and fails closed.
// Match also enforces the record format's token boundaries, preserving legacy replay behavior.
function parseCommandCell(cell, strict = false) {
  const tokens = [];
  let i = 0;
  while (i < cell.length) {
    if (cell[i] === ' ') { i++; continue; }
    if (cell[i] === '"') {
      let j = i + 1, esc = false;
      while (j < cell.length && (esc || cell[j] !== '"')) { esc = !esc && cell[j] === '\\'; j++; }
      if (j >= cell.length) return null;
      let token;
      try { token = JSON.parse(cell.slice(i, j + 1)); } catch { return null; }
      if (strict && (UNRECORDABLE_RE.test(token) || (j + 1 < cell.length && cell[j + 1] !== ' '))) return null;
      tokens.push(token);
      i = j + 1;
    } else {
      let j = i;
      while (j < cell.length && cell[j] !== ' ') j++;
      const token = cell.slice(i, j);
      if (strict && /[\s"]/.test(token)) return null;
      tokens.push(token);
      i = j;
    }
  }
  return tokens.length ? tokens : null;
}

function hashChildOutput(child, { tee = false } = {}) {
  const hash = createHash('sha256');
  for (const stream of ['stdout', 'stderr']) {
    child[stream].on('data', (chunk) => {
      hash.update(chunk);
      if (tee) process[stream].write(chunk);
    });
  }
  return hash;
}

// ---------------------------------------------------------------- record

function cmdRecord(args) {
  let receipts = 'RUN_RECEIPTS.md';
  let i = 0;
  for (; i < args.length; i++) {
    if (args[i] === '--') { i++; break; }
    if (args[i] === '--receipts') {
      receipts = args[++i];
      if (receipts === undefined || receipts.trim() === '' || receipts.startsWith('--')) { console.error('x --receipts needs a path'); process.exit(2); }
    } else { console.error(`x unknown argument before '--': ${args[i]}`); usage(); }
  }
  const cmd = args.slice(i);
  if (cmd.length === 0) { console.error('x record needs a command after --'); usage(); }
  const encoded = cmd.map(encodeToken).join(' '); // validate BEFORE running, not after
  if (cmd.some((t) => META_RE.test(t)))
    console.error('(run-proof) note: a token contains a shell metacharacter — verify will refuse to replay this row');

  const receiptsPath = resolve(receipts);
  const startHead = headSha(process.cwd());
  const [exe, ...rest] = cmd;
  // No-hang invariant exception, deliberate: this IS the proof command (arbitrary, caller-chosen —
  // a test suite or build can legitimately run minutes). Bounding it here would fabricate a false
  // failure receipt for a run that was still in progress, which is worse than a slow one.
  const spec = spawnSpec(exe, rest); // win32 .cmd/.bat shim rewrite; a no-op elsewhere
  let child;
  // Node throws EINVAL synchronously (not via the 'error' event) for a direct .cmd/.bat
  // spawn — e.g. a path-qualified shim that does not exist and so was not rewritten. Same
  // outcome as the async path: the command never ran, so no receipt.
  try { child = spawn(spec.file, spec.args, { stdio: ['inherit', 'pipe', 'pipe'], ...spec.options }); }
  catch (e) { console.error(`x could not execute ${exe}: ${e.message}`); process.exit(127); }
  child.on('error', (e) => {
    // The command never ran — writing a receipt for it would itself be a fabricated run.
    console.error(`x could not execute ${exe}: ${e.message}`);
    process.exit(127);
  });
  const output = hashChildOutput(child, { tee: true });
  child.on('close', (code, signal) => {
    const exit = code ?? 1; // killed by a signal → record a failure, never a fabricated success
    let text;
    try { text = existsSync(receiptsPath) ? readFileSync(receiptsPath, 'utf8') : null; }
    catch (e) { console.error(`x cannot read receipts file ${receipts}: ${e.message}`); process.exit(2); }
    if (text === null) {
      text = '# Run receipts\n\n'
        + 'Append-only execution ledger written by scripts/run-proof.mjs. Each row is a receipt\n'
        + 'for a real run; replay with: node <plugin-root>/scripts/run-proof.mjs verify <this file>\n\n'
        + '| id | recorded (UTC) | head | exit | sha256(output) | command |\n'
        + '| --- | --- | --- | --- | --- | --- |\n';
    }
    let max = 0;
    for (const m of text.matchAll(/\bRCPT-(\d+)\b/g)) max = Math.max(max, Number(m[1]));
    const id = `RCPT-${String(max + 1).padStart(3, '0')}`;
    // A command spanning revisions cannot attest to either checkout.
    const head = startHead === headSha(process.cwd()) ? startHead : 'unknown';
    const row = `| ${id} | ${new Date().toISOString()} | ${head} | ${exit} | ${output.digest('hex')} | ${encoded} |\n`;
    if (!text.endsWith('\n')) text += '\n';
    writeFileSync(receiptsPath, text + row);
    if (signal) console.error(`(run-proof) command killed by ${signal} — recorded exit ${exit}`);
    console.error(`(run-proof) ${id} exit ${exit} → ${receipts}`);
    process.exit(exit); // pass the wrapped command's exit code through
  });
}

// ---------------------------------------------------------------- verify

// Absolute-path candidates inside a token — the token itself, plus any embedded absolute
// path (Windows drive or unix /) hiding inside e.g. a `node -e` script string.
function absCandidates(token) {
  const out = [];
  if (isAbsolute(token)) out.push(token);
  for (const m of token.matchAll(/[A-Za-z]:[\\/][^\s'"`;|&<>)]*/g)) out.push(m[0]);
  for (const m of token.matchAll(/(?:^|['"`(=,\s])(\/[^\s'"`;|&<>):]*)/g)) out.push(m[1]);
  return out;
}

function screenTokens(tokens, root) {
  const reasons = [];
  for (const t of tokens) {
    if (META_RE.test(t)) reasons.push(`shell metacharacter in ${JSON.stringify(t.slice(0, 40))}`);
    if (t.includes('..')) reasons.push(`'..' traversal in ${JSON.stringify(t.slice(0, 40))}`);
    for (const p of absCandidates(t)) {
      const abs = resolve(root, p);
      if (abs !== root && !abs.startsWith(root + sep)) reasons.push(`absolute path outside --root: ${p.slice(0, 60)}`);
    }
  }
  return reasons;
}

function receiptCells(line) {
  if (!line.startsWith('|')) return null;
  return line.replace(/^\|/, '').replace(/\|$/, '').split('|').map((cell) => cell.trim());
}

function parseReceipt(cells, strict = false) {
  if (cells.length !== 6) return null;
  const [id, when, head, exit, hash, cmdCell] = cells;
  if (!RECEIPT_ID_RE.test(id)) return null;
  if (!when || !head) return null;
  if (!INTEGER_RE.test(exit)) return null;
  if (!/^[0-9a-f]{64}$/i.test(hash)) return null;
  const tokens = parseCommandCell(cmdCell, strict);
  if (!tokens) return null;
  return { id, when, head, exit: Number(exit), hash: hash.toLowerCase(), tokens, cmdText: cmdCell };
}

async function cmdVerify(args) {
  let file = null, only = null, root = '.', reportOnly = false;
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === '--report-only') reportOnly = true;
    else if (a === '--only') {
      only = args[++i];
      if (only === undefined || only.trim() === '' || only.startsWith('--')) { console.error('x --only needs a receipt id (RCPT-NNN)'); process.exit(2); }
    } else if (a === '--root') {
      root = args[++i];
      if (root === undefined || root.trim() === '' || root.startsWith('--')) { console.error('x --root needs a path'); process.exit(2); }
    } else if (file === null) file = a;
    else { console.error(`x unexpected argument: ${a}`); usage(); }
  }
  if (file === null) usage();
  root = resolve(root);
  if (!existsSync(file)) { console.error(`x receipts file not found: ${file}`); process.exit(2); }

  const lines = readFileSync(file, 'utf8').split('\n');
  let receipts = [];
  const unparseable = [];
  lines.forEach((raw, idx) => {
    const line = raw.replace(/\r$/, '').trim();
    const cells = receiptCells(line);
    if (!cells) return; // prose/heading — only table rows are receipts
    if (cells[0] === 'id' || cells.every((c) => /^:?-+:?$/.test(c))) return; // table header / rule
    const rec = parseReceipt(cells);
    if (!rec) { unparseable.push(`L${idx + 1}: ${line.slice(0, 80)}`); return; }
    receipts.push({ ...rec, line: idx + 1 });
  });
  if (only) {
    receipts = receipts.filter((r) => r.id === only);
    if (receipts.length === 0) { console.error(`x no receipt ${only} in ${file}`); process.exit(2); }
  }

  console.log(`# ${file}  (root ${root}) — replaying ${receipts.length} receipt(s)`);
  let bad = 0, ok = 0, skipped = 0;
  for (const u of unparseable) { bad++; console.log(`  !! UNPARSEABLE ${u}`); }
  for (const r of receipts) {
    const reasons = screenTokens(r.tokens, root);
    if (reasons.length) {
      // Never execute a refused command — not even under --report-only.
      if (reportOnly) { skipped++; console.log(`  ~~ REFUSED (skipped)  ${r.id}  ${reasons.join('; ')}`); }
      else { bad++; console.log(`  !! REFUSED   ${r.id}  ${reasons.join('; ')}`); }
      continue;
    }
    console.log(`  > ${r.id}  $ ${r.cmdText}`); // print BEFORE running — a hang is attributable
    // No-hang invariant exception, deliberate (same as record's spawn above): this replays the
    // same arbitrary, caller-chosen proof command, which can legitimately run long. Screening
    // (screenTokens, above) is the guard against a hostile replay, not a timeout.
    const spec = spawnSpec(r.tokens[0], r.tokens.slice(1), root); // same win32 shim rewrite as record
    // The printed row is what the ledger says; when the rewrite changes what actually runs,
    // print that too, so a hung replay is attributable to the real spawn target.
    if (spec.file !== r.tokens[0]) console.log(`    (shim rewrite: ${spec.file} ${spec.args.join(' ')})`);
    let output, status, signal;
    try {
      const child = spawn(spec.file, spec.args, { cwd: root, ...spec.options });
      output = hashChildOutput(child);
      child.stdin.end(); // Replay has no input to send.
      [status, signal] = await once(child, 'close');
    } catch (err) {
      bad++;
      console.log(`  !! MISMATCH  ${r.id}  recorded exit ${r.exit}, replay could not execute (${err.message})`);
      continue;
    }
    if (status === null) {
      bad++;
      console.log(`  !! MISMATCH  ${r.id}  recorded exit ${r.exit}, replay killed by ${signal}`);
      continue;
    }
    if (status !== r.exit) {
      bad++;
      console.log(`  !! MISMATCH  ${r.id}  recorded exit ${r.exit}, replay exited ${status}`);
      continue;
    }
    ok++;
    const hashMatches = output.digest('hex') === r.hash;
    console.log(`  ok ${r.id}  exit ${status}${hashMatches ? '' : '  (output hash differs — advisory only, output legitimately varies)'}`);
  }

  console.log(`\n${receipts.length} receipt(s): ${ok} verified, ${bad} failing${skipped ? `, ${skipped} refused+skipped` : ''}.`);
  if (bad > 0 && !reportOnly) {
    console.error('Receipt verification failed — a recorded run does not reproduce (or the ledger is corrupt). Fail closed.');
    process.exit(1);
  }
}

// ---------------------------------------------------------------- match

function cmdMatch(args) {
  const separator = args.indexOf('--');
  if (separator < 0 || !args[separator + 1]) usage();
  const expected = args.slice(separator + 1);
  let options;
  try {
    options = parseFlags(args.slice(0, separator), {
      only: { value: true, many: true },
      head: { value: true, many: true },
      exit: { value: true, many: true },
    });
  } catch (error) {
    if (error instanceof UsageError) usage();
    throw error;
  }
  const { flags, positional: [file, ...extra] } = options;
  const { only: [id, ...otherIds], head: [head, ...otherHeads], exit: [status, ...otherStatuses] } = flags;
  if (!file || extra.length || otherIds.length || otherHeads.length || otherStatuses.length
    || !RECEIPT_ID_RE.test(id) || !FULL_HEAD_RE.test(head) || !INTEGER_RE.test(status)
    || !Number.isSafeInteger(Number(status))) usage();

  let text;
  try { text = readFileSync(file, 'utf8'); }
  catch { console.error('x cannot read receipts file'); process.exit(2); }

  // Count matching IDs before parsing, so a malformed duplicate cannot be silently dropped.
  const rows = text.split('\n').map((line) => receiptCells(line.trim())).filter((cells) => cells?.[0] === id);
  if (rows.length !== 1) {
    console.error(`x ${id}: ${rows.length ? 'duplicate receipt' : 'receipt missing'}`);
    process.exit(1);
  }
  const receipt = parseReceipt(rows[0], true);
  const time = Date.parse(receipt?.when);
  if (!receipt || !Number.isFinite(time) || new Date(time).toISOString() !== receipt.when) {
    console.error(`x ${id}: malformed receipt`);
    process.exit(1);
  }
  if (receipt.head !== head || receipt.exit !== Number(status) || receipt.tokens.length !== expected.length
    || !expected.every((token, index) => token === receipt.tokens[index])) {
    console.error(`x ${id}: receipt does not match`);
    process.exit(1);
  }
  console.log(`ok ${id}`);
}

// ---------------------------------------------------------------- dispatch

const argv = process.argv.slice(2);
if (argv[0] === 'record') cmdRecord(argv.slice(1));
else if (argv[0] === 'verify') await cmdVerify(argv.slice(1));
else if (argv[0] === 'match') cmdMatch(argv.slice(1));
else usage();
