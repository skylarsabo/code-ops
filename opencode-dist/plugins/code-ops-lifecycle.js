// Copied into opencode-dist/plugins by scripts/build-opencode-dist.mjs. Do not edit the copy.
//
// OpenCode ports of the lifecycle mechanisms the host events can carry:
// ladder card, session receipt, handoff assess/nudge/pickup,
// dispatch guard (subagent round stop at 1.5 times the budget, rounded down, and at
// least one call past it), context-ceiling
// dispatch gate on the lead, Task-tool suite allowlist, compact checkpoint,
// chooser-aware cheapest-at-floor agent bindings, the deny of an edit under a manifest `removed`
// legacy path, and the history read notice for a record that is not in force.
//
// WHY: OpenCode has no SubagentStart, SessionEnd transcript_path, or PreToolUse
// agent_id. This plugin approximates them with sessionID, parentID, chat.params,
// system.transform, tool.execute, session.idle, tool.definition, and config.
// It ships in the generated distribution. It is not a claim that OpenCode has the
// Claude hook events. Fail-open on every path except a bound dispatch-guard stop,
// an unassessed dispatch past the context ceiling, a non-suite Task dispatch, an unauthorized
// model selection, or an edit under a removed legacy path.

import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { basename, dirname, join, relative, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { homedir } from 'node:os';

const THRESHOLD = 150_000;
const MIN_THRESHOLD = 50_000;
// Tool output the lead pulls inline is re-read on every later turn. One band is
// about 30k tokens at four characters a token.
const INLINE_BAND = 120_000;
const REPORT_CHARS = 16_000;
const DEFAULT_BUDGET = 40;
const WARN_EVERY = 20;
const STOP_MULTIPLE = 1.5;
// The first denied call: STOP_MULTIPLE times the budget, rounded down so a fractional
// product never moves the stop later, and at least one call past the budget so the
// budget-round checkpoint line always lands before the stop.
const stopCall = (budget) => Math.max(budget + 1, Math.floor(budget * STOP_MULTIPLE));
// Past this context size the lead must run the handoff assessment before it
// dispatches new work. Each later THRESHOLD-sized band gates again. Grok
// prices double above 200,000 tokens, so a session on a Grok model gates there.
// Other models gate only when CODE_OPS_CONTEXT_CEILING names a size, since host
// auto-compaction holds their context.
const GROK_CEILING = 200_000;
const GROK_MODEL = /(^|\/)grok-/i;
const PENDING_DAYS = 14;
const DISPATCH_TOOLS = new Set(['task', 'Task', 'agent', 'Agent']);
const WIDE_TYPES = new Set(['general-purpose', 'general', 'claude', 'fork', 'explore', 'scout']);
const READ_ONLY = new Set([
  'explorer', 'reviewer', 'tracer', 'verifier', 'gatherer', 'claim-checker',
  'privacy-reviewer', 'mech-review', 'web-researcher', 'probe', 'plan', 'explore',
]);
const PLUGIN_PREFIXES = ['code-ops-suite-', 'privacy-opsec-suite-', 'rigor-', 'researcher-'];
const SUITE_TASK = {
  '*': 'deny',
  'code-ops-suite-*': 'allow',
  'privacy-opsec-suite-*': 'allow',
  'rigor-*': 'allow',
  'researcher-*': 'allow',
};
const SUITE_AGENTS = [
  'code-ops-suite-explorer — read-only map, locate, trace; never edits',
  'code-ops-suite-implementer — one bounded build, fix, or refactor; never general',
  'code-ops-suite-reviewer — skeptical review of a diff or file group; never edits',
  'privacy-opsec-suite-explorer — leak-aware read-only investigation',
  'privacy-opsec-suite-privacy-reviewer — anonymity/opsec review; regressions block',
  'rigor-tracer — end-to-end path or invariant trace; never executes',
  'rigor-verifier — write and run a minimal repro; never edits source under test',
  'researcher-claim-checker — refute one claim against code and sources',
  'researcher-gatherer — local-only evidence gather on one scoped question',
];
const TASK_ROUTE = [
  'code-ops subagent choice: dispatch only a suite agent through the Task tool.',
  'Build, fix, refactor -> code-ops-suite-implementer. Map/search -> code-ops-suite-explorer.',
  'Review -> code-ops-suite-reviewer. Trace -> rigor-tracer. Prove -> rigor-verifier.',
  'Never general, explore, scout, or general-purpose: those start from a wide tool surface.',
  'Name a Round budget in every brief. Fresh operative per unit, never fork or resume one.',
  'Ask each operative for a conclusion of at most 40 lines plus a Report path. Its reply lands in your context, and every later turn re-reads it.',
].join('\n');
const ASSESS_CARD = [
  'code-ops handoff assess: CONTINUE, COMPACT, or HANDOFF at a phase or workstream boundary.',
  'CONTINUE when the bounded objective progresses without urgent context pressure or a required transfer.',
  'COMPACT when the same task needs context relief. Persist decisions, rejected approaches, authority, dirty work, verification, open items, and worker ownership in run artifacts first.',
  'OpenCode compact is callable through the host compacting hook after that checkpoint. Do not claim a compact ran from a shell.',
  'HANDOFF for a new workstream, host or operator change, explicit session end, or recovery after failed compaction. Write HANDOFF.md only then.',
  'Do not create HANDOFF.md for CONTINUE or COMPACT. A v3/v4 run checkpoints with run-runtime.mjs before COMPACT or HANDOFF.',
  'Startup lists up to 3 pending handoffs by session name; the session is new work unless the operator resumes one. Resume is /code-ops-suite-handoff resume "<path>".',
].join('\n');
const COMPACT_CHECKPOINT = [
  'Before this compact summary is used, durable run artifacts are the authority.',
  'A v3/v4 contract must already have run-runtime.mjs checkpoint recorded; if it has not, name that as pending operator work and do not invent a checkpoint.',
  'Preserve CONTINUE/COMPACT/HANDOFF only as already-recorded assess outcomes. Do not create HANDOFF.md from compaction.',
  'Reload bounded durable state after compact. Do not restore redacted values. Do not treat resume or fork as a fresh reset.',
].join('\n');
const AGENT_FLOORS = {
  'code-ops-suite-explorer': 'light',
  'code-ops-suite-implementer': 'strong',
  'code-ops-suite-reviewer': 'strong',
  'privacy-opsec-suite-explorer': 'light',
  'privacy-opsec-suite-privacy-reviewer': 'strong',
  'rigor-tracer': 'strong',
  'rigor-verifier': 'strong',
  'researcher-claim-checker': 'mid',
  'researcher-gatherer': 'light',
};
const TIER_RANK = { light: 0, mid: 1, strong: 2, frontier: 3 };
const TIER_NAMES = ['light', 'mid', 'strong', 'frontier'];
// `premium` is a routing rung between strong and frontier, not a capability tier: its clone
// binds a second enabled strong-class model, so the gate and the floors never rank it.
const ROUTE_TIERS = ['light', 'mid', 'strong', 'premium', 'frontier'];
const PREMIUM_COLLAPSED = 'premium collapsed to strong: no distinct enabled model';
// `lead` is a tier clone with no model, so it inherits whatever the operator
// picked for the orchestrator session.
const TIER_SUFFIX = /-(light|mid|strong|premium|frontier|lead)$/;
// Operator rule: effort never runs above high on any host. A request for a level above it
// clamps to high, and the dispatch and the subagent's first turn both carry a visible note.
const EFFORTS = ['low', 'medium', 'high'];
const ABOVE_HIGH = ['xhigh', 'max'];
const BREADTH = new Set(['explorer', 'gatherer']);
const REVIEW = new Set(['reviewer', 'privacy-reviewer', 'tracer', 'verifier', 'claim-checker']);
const EFFORT_DEFAULT = { breadth: 'low', build: 'medium', review: 'high', reviewer: 'medium', 'claim-checker': 'medium' };
const HANDOFF_RE = /code-ops-suite[-:]handoff/;
const LADDER_CARD = [
  'Code-economy ladder (code-ops):',
  '1. Objective order: correctness and the safety floor, module boundaries, measured performance on hot paths, readability, then size. Fewer lines wins only between candidates equal on the first four.',
  '2. Does it need to exist? Scope is the request.',
  '3. Does it exist here? Search before you write.',
  '4. Does the standard library, the platform, or an installed dependency do it? Verify against current docs, never memory.',
  '5. Does it fit inside the owning module? Extend before you add a file.',
  '6. Extract only on evidence: a second caller, a unit that needs its own test, or a file past the repository\'s own size norm.',
  '7. Then write the minimum edge-case-correct implementation.',
  '8. Never trade algorithmic complexity for brevity on a measured hot path.',
  '9. Mark a deliberate simplification with a deferred(<ceiling>, <upgrade path>) comment.',
].join('\n');

const on = (name) => !/^(off|0|false)$/i.test(process.env[name] ?? '');
const slug = (value) => String(value).replace(/[^A-Za-z0-9]/g, '-');
const stateKey = (value) => createHash('sha256').update(String(value)).digest('hex');
const roundBudget = () => {
  const raw = Number(process.env.CODE_OPS_ROUND_BUDGET);
  return Number.isSafeInteger(raw) && raw > 0 ? raw : DEFAULT_BUDGET;
};
const hardStop = () => !/^warn$/i.test(process.env.CODE_OPS_DISPATCH_GUARD ?? '');

// The hub guards: a denial of an edit under a removed legacy path, and a notice when a Read,
// Grep, or shell call opens a record that is not in force. scripts/legacy-paths-lib.mjs owns
// both lookups, shared with the Claude hooks. The distribution carries it beside the suite
// scripts, and the source tree beside this file. A missing library is no guard (fail open).
const EDIT_TOOL = /(?:^|\.)(?:edit|write|multiedit|patch|apply_patch)$/i;
const NOTICE_TOOL = /(?:^|\.)(?:read|grep)$/i;
const SHELL_TOOL = /(?:^|\.)(?:bash|shell)$/i;
let hubLibrary;
const hubLib = () => {
  hubLibrary ??= (async () => {
    const here = dirname(fileURLToPath(import.meta.url));
    for (const path of [join(here, '..', 'code-ops', 'code-ops-suite', 'scripts', 'legacy-paths-lib.mjs'), join(here, 'legacy-paths-lib.mjs')]) {
      try { if (existsSync(path)) return await import(pathToFileURL(path).href); } catch { /* fail open */ }
    }
    return null;
  })();
  return hubLibrary;
};

// A tier clone is the same role as its base agent. Every role check resolves
// the base first, so a clone never escapes a floor, a card, or the allowlist.
function baseAgent(name) {
  if (typeof name !== 'string') return '';
  const s = name.trim().toLowerCase();
  const base = s.replace(TIER_SUFFIX, '');
  return AGENT_FLOORS[base] !== undefined ? base : s;
}

function leafName(agentType) {
  if (typeof agentType !== 'string' || !agentType.trim()) return '';
  const s = baseAgent(agentType);
  if (s.includes(':')) return s.split(':').pop();
  for (const prefix of PLUGIN_PREFIXES) {
    if (s.startsWith(prefix)) return s.slice(prefix.length);
  }
  return s;
}

function implementerClass(agentType) {
  const leaf = leafName(agentType);
  if (!leaf) return false;
  if (READ_ONLY.has(leaf)) return false;
  return !/(explorer|reviewer)$/.test(leaf);
}

function localDate(ms) {
  const d = new Date(ms);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

// Pending handoffs, newest first, at most PENDING_LIST. This mirrors pendingHandoffs() and
// sessionName() in plugins/code-ops-suite/hooks/routing-card.mjs, which this standalone plugin
// cannot import: two bounded directory levels, a sibling HANDOFF.consumed of any body retires a
// handoff, and a handoff older than PENDING_DAYS is history.
const PENDING_LIST = 3;
function pendingHandoffs(cwd) {
  const roots = [cwd];
  let entries;
  try { entries = readdirSync(cwd, { withFileTypes: true }); } catch { return []; }
  for (const entry of entries) {
    if (entry.isDirectory() && entry.name.endsWith('-docs')) roots.push(join(cwd, entry.name));
  }
  const cutoff = Date.now() - PENDING_DAYS * 86_400_000;
  const found = [];
  for (const root of roots) {
    const runs = join(root, '80 Runs');
    let folders;
    try { folders = readdirSync(runs, { withFileTypes: true }); } catch { continue; }
    for (const folder of folders) {
      if (!folder.isDirectory()) continue;
      const dir = join(runs, folder.name);
      if (existsSync(join(dir, 'HANDOFF.consumed'))) continue;
      const file = join(dir, 'HANDOFF.md');
      let mtime;
      try { mtime = statSync(file).mtimeMs; } catch { continue; }
      if (mtime >= cutoff) found.push({ file, folder: folder.name, mtime });
    }
  }
  return found.sort((a, b) => b.mtime - a.mtime).slice(0, PENDING_LIST).map((h) => ({
    path: relative(cwd, h.file).split(sep).join('/'), written: localDate(h.mtime), name: sessionName(h.file) ?? h.folder,
  }));
}

// The `Session:` name under the handoff's `## Program` heading, or null for a legacy handoff.
// Only the first SESSION_SCAN_BYTES are read. A name longer than SESSION_NAME_CHARS, still a
// `[FILL:` placeholder, or holding a control character is left off the pickup line.
const SESSION_SCAN_BYTES = 8192;
const SESSION_NAME_CHARS = 120;
function sessionName(file) {
  let text;
  try { text = readFileSync(file, 'utf8').slice(0, SESSION_SCAN_BYTES); } catch { return null; }
  const section = /^##[ \t]+Program[ \t]*\r?$([\s\S]*?)(?=^##[ \t]|(?![\s\S]))/m.exec(text)?.[1] ?? '';
  const value = /^[-*\t ]*Session:[^\S\r\n]*(.*)$/m.exec(section)?.[1].trim().replace(/^`(.*)`$/, '$1').trim();
  if (!value || value.length > SESSION_NAME_CHARS || value.includes('[FILL:') || /[\u0000-\u001f\u007f]/.test(value)) return null;
  return value;
}

// The compaction push. OpenCode has no PreCompact hook port, so the compacting hook adds what a
// summary would lose: the session run folder's unchecked TASKS.md lines, its pending
// DISPATCH_LEDGER.md rows, and the snapshot path. The run folder is the one whose SESSION.json
// names the session in `sessionId` or `hostSessionId`, found as sessionRunFolder() in
// plugins/code-ops-suite/hooks/routing-card.mjs finds it (bounded hub scan, newest 200 folders).
// It also carries the four RUN_LOG.md tags the snapshot carries (CARRIED_FIELDS in
// scripts/compact-snapshot.mjs): the newest Decision: lines, the Grant: lines up to a cap, the
// In flight: lines, and the latest Next: line. The tag rules mirror readRunLog() there. Every line
// copied from the run folder (items, dispatch rows, tags) first passes SECRET_SHAPES. This build
// bundles no snapshot library, so a missing snapshot file becomes the line `run co snapshot`. The
// push stays bounded and any failure is no lines.
const COMPACT_ITEMS = 12;
const COMPACT_ROWS = 8;
const COMPACT_CHARS = 200;
const COMPACT_SCAN = 200;
const COMPACT_BYTES = 65_536;
const COMPACT_LOG_BYTES = 1_048_576;
const COMPACT_TAG_CHARS = 600; // a grant or the next command stays whole up to the snapshot's own cap
const COMPACT_DECISIONS = 4;
const COMPACT_FLIGHT = 4;
const COMPACT_GRANTS = 12;
const SNAPSHOT_FILE = 'COMPACT_SNAPSHOT.md';
const PENDING_ROW = /^\|\s*(D-\d+)\s*\|\s*([^|]*?)\s*\|\s*([^|]*?)\s*\|\s*([^|]*?)\s*\|\s*(?:re)?dispatched\s*\|\s*$/;
const cardLine = (text, cap = COMPACT_CHARS) => String(text).replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, cap);
// The colon may sit inside the bold (`**Decision:**`) or outside it (`**Decision**:`).
const TAG_LINE = /^[ \t]*(?:[-*][ \t]+)?(?:\*\*)?(Decision|Grant|In flight|Next)(?::(?:\*\*)?|\*\*:)[ \t]*(\S.*)$/;
// A small secret-shape floor for the run-folder text this push copies (it mirrors the fail-closed
// shapes of scripts/scan-redaction.mjs: AWS keys, GitHub tokens, private key headers, bearer
// tokens, and a password, secret, token, or api_key value). A match becomes <REDACTED:secret>.
const SECRET_SHAPES = /\b(?:AKIA|ASIA)[A-Z0-9]{16}\b|\b(?:gh[posu]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,})\b|-----BEGIN (?:[A-Z0-9 ]+ )?PRIVATE KEY-----|\bBearer\s+[A-Za-z0-9._~+/=-]{20,}|\b(?:password|passwd|secret|token|api[_-]?key)\b\s*(?:=\s*["']?|:\s*["'])[^\s"']{8,}/gi;
const maskSecrets = (text) => String(text).replace(SECRET_SHAPES, '<REDACTED:secret>');

// The tagged RUN_LOG.md lines from the last COMPACT_LOG_BYTES of the log. `In flight: none` clears
// the in-flight lines above it, the last `Next:` wins, and a repeated line keeps its first place.
function runLogTags(dir) {
  let text;
  try { text = readFileSync(join(dir, 'RUN_LOG.md'), 'utf8'); } catch { return null; }
  const out = { decisions: [], grants: [], flight: [], next: null };
  const add = (list, value) => { if (!list.includes(value)) list.push(value); };
  for (const line of text.slice(-COMPACT_LOG_BYTES).split(/\r?\n/)) {
    const hit = TAG_LINE.exec(line);
    if (!hit) continue;
    const value = cardLine(maskSecrets(hit[2].replace(/\s+/g, ' ')), COMPACT_TAG_CHARS);
    if (hit[1] === 'Decision') add(out.decisions, value);
    else if (hit[1] === 'Grant') add(out.grants, value);
    else if (hit[1] === 'Next') out.next = value;
    else if (/^none\.?$/i.test(value)) out.flight = [];
    else add(out.flight, value);
  }
  return out;
}

function sessionRunDir(cwd, sessionId) {
  let entries;
  try { entries = readdirSync(cwd, { withFileTypes: true }); } catch { return null; }
  const hubs = [cwd, ...entries.filter((e) => e.isDirectory() && e.name.endsWith('-docs')).map((e) => join(cwd, e.name))];
  const folders = [];
  for (const hub of hubs) {
    const runs = join(hub, '80 Runs');
    try {
      for (const f of readdirSync(runs, { withFileTypes: true })) if (f.isDirectory()) folders.push({ dir: join(runs, f.name), name: f.name });
    } catch { /* no runs here */ }
  }
  folders.sort((a, b) => (a.name < b.name ? 1 : a.name > b.name ? -1 : 0));
  for (const { dir } of folders.slice(0, COMPACT_SCAN)) {
    let session;
    try { session = JSON.parse(readFileSync(join(dir, 'SESSION.json'), 'utf8')); } catch { continue; }
    if (session?.sessionId === sessionId || session?.hostSessionId === sessionId) return dir;
  }
  return null;
}

function compactionPush(cwd, sessionId) {
  try {
    const dir = typeof sessionId === 'string' && sessionId ? sessionRunDir(cwd, sessionId) : null;
    if (!dir) return null;
    const rel = relative(cwd, dir).split(sep).join('/');
    const lines = [];
    const read = (name) => { try { return readFileSync(join(dir, name), 'utf8').slice(0, COMPACT_BYTES).split(/\r?\n/); } catch { return []; } };
    const open = read('TASKS.md').map((line) => /^[ \t]*[-*][ \t]+\[ \][ \t]+(.*)$/.exec(line)?.[1]).filter(Boolean);
    if (open.length) {
      const shown = open.slice(0, COMPACT_ITEMS);
      lines.push(`Open items in ${rel}/TASKS.md (${shown.length} of ${open.length} shown):`, ...shown.map((item) => cardLine(maskSecrets(item))));
    }
    const rows = read('DISPATCH_LEDGER.md').map((line) => PENDING_ROW.exec(line)).filter(Boolean);
    if (rows.length) {
      const shown = rows.slice(0, COMPACT_ROWS);
      lines.push(`Pending dispatches in ${rel}/DISPATCH_LEDGER.md (${shown.length} of ${rows.length} shown):`,
        ...shown.map(([, id, role, brief, artifact]) => cardLine(maskSecrets(`${id} ${role}: ${brief} -> ${artifact}`))));
    }
    const log = runLogTags(dir);
    if (log?.decisions.length) {
      const shown = log.decisions.slice(-COMPACT_DECISIONS);
      lines.push(`Decisions in ${rel}/RUN_LOG.md (newest ${shown.length} of ${log.decisions.length}):`, ...shown.map((d) => cardLine(d)));
    }
    if (log?.grants.length) {
      const shown = log.grants.slice(0, COMPACT_GRANTS);
      lines.push(`Authority grants in ${rel}/RUN_LOG.md (${shown.length} of ${log.grants.length} shown, verbatim):`, ...shown.map((g) => cardLine(g, COMPACT_TAG_CHARS)));
    }
    if (log?.flight.length) lines.push(`In flight in ${rel}/RUN_LOG.md:`, ...log.flight.slice(0, COMPACT_FLIGHT).map((f) => cardLine(f)));
    if (log?.next) lines.push(`Next: ${log.next}`);
    lines.push(existsSync(join(dir, SNAPSHOT_FILE))
      ? `Compaction snapshot: ${rel}/${SNAPSHOT_FILE}`
      : `Compaction snapshot: ${rel}/${SNAPSHOT_FILE} is not written; run co snapshot`);
    return lines.map((line) => cardLine(line, COMPACT_TAG_CHARS + 8)).join('\n'); // grants and Next: keep their own cap; other lines were cut above
  } catch { return null; }
}

function ledgerPath() {
  const named = process.env.CODE_OPS_RECEIPTS;
  if (named && !/^(off|0|false)$/i.test(named)) return named;
  return join(homedir(), '.claude', 'code-ops', 'session-receipts.jsonl');
}

// One cumulative row per session per idle. A reader keeps the last row of each
// session, so a long session is measured at its end, not at its first pause.
function costLedgerPath() {
  const named = process.env.CODE_OPS_COST_LEDGER;
  if (named && /^(off|0|false)$/i.test(named)) return null;
  return named || join(homedir(), '.claude', 'code-ops', 'opencode-cost.jsonl');
}

function hostHome() {
  return join(homedir(), '.claude');
}

function handoffMarkerPath(cwd, sessionId) {
  return join(hostHome(), 'code-ops', 'handoff', slug(cwd), `${slug(sessionId)}.json`);
}

function lastBand(path) {
  try { return Math.max(0, Number(JSON.parse(readFileSync(path, 'utf8')).band) || 0); } catch { return 0; }
}

function peakBand(path) {
  try {
    const m = JSON.parse(readFileSync(path, 'utf8'));
    return Math.max(0, Number(m.peak) || 0, Number(m.band) || 0);
  } catch { return 0; }
}

function writeBand(path, band, peak) {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, JSON.stringify({ v: 1, band, peak: Math.max(peak, band), ts: new Date().toISOString() }));
}

function contextSize(tokens) {
  if (!tokens || typeof tokens !== 'object') return null;
  const input = Number(tokens.input) || 0;
  const cacheRead = Number(tokens.cache?.read ?? tokens.cacheRead) || 0;
  const cacheWrite = Number(tokens.cache?.write ?? tokens.cacheCreate) || 0;
  const total = input + cacheRead + cacheWrite;
  return Number.isFinite(total) && total >= 0 ? total : null;
}

// The profile may lower the handoff band for a credit-metered host. It never
// goes below MIN_THRESHOLD, so a typo cannot make the card fire every turn.
function contextThreshold(profile) {
  const raw = Number(process.env.CODE_OPS_CONTEXT_THRESHOLD ?? profile?.context_threshold);
  return Number.isSafeInteger(raw) && raw >= MIN_THRESHOLD ? raw : THRESHOLD;
}

// CODE_OPS_CONTEXT_CEILING: off|0|false disables the gate, an integer of at
// least THRESHOLD turns it on at that size, anything else keeps the default for
// the session's latest model: the Grok ceiling on a Grok model, off elsewhere.
// The ceiling never sits below the handoff band the profile set.
function contextCeiling(profile, row) {
  const raw = String(process.env.CODE_OPS_CONTEXT_CEILING ?? '').trim();
  if (/^(off|0|false)$/i.test(raw)) return null;
  const n = Number(raw);
  const ceiling = raw && Number.isSafeInteger(n) && n >= THRESHOLD ? n
    : GROK_MODEL.test(row?.model ?? '') ? GROK_CEILING : null;
  return ceiling === null ? null : Math.max(ceiling, contextThreshold(profile));
}

function gateBand(context, ceiling) {
  if (!ceiling || !(context >= ceiling)) return 0;
  return 1 + Math.floor((context - ceiling) / THRESHOLD);
}

// Host-reported spend, converted by the operator's own measured rate. A host
// that reports zero cost yields no line rather than a false zero.
function spendLine(usd, profile) {
  if (!(usd > 0)) return '';
  const rate = Number(profile?.credits_per_usd);
  const cap = Number(profile?.budget_credits);
  if (!(rate > 0)) return `Host-reported spend so far: about $${usd.toFixed(2)}. `;
  const credits = usd * rate;
  const share = cap > 0 ? `, ${(credits / cap * 100).toFixed(1)}% of the ${cap.toLocaleString('en-US')}-credit budget` : '';
  return `Host-reported spend so far: about $${usd.toFixed(2)} (about ${Math.round(credits)} credits${share}). `;
}

// Appended to a text part the host already stores, so the note sits at the tail
// of the conversation and the cached prefix above it stays valid.
function appendToUserText(output, notes) {
  if (!notes.length || !Array.isArray(output?.parts)) return false;
  const texts = output.parts.filter((part) => part?.type === 'text' && typeof part.text === 'string');
  const last = texts[texts.length - 1];
  if (!last) return false;
  last.text = `${last.text}\n\n${notes.join('\n')}`;
  return true;
}

function emptyUsage() {
  return { input: 0, cacheRead: 0, cacheCreate: 0, output: 0, thinking: 0, total: 0 };
}

function addUsage(into, tokens) {
  if (!tokens || typeof tokens !== 'object') return;
  into.input += Number(tokens.input) || 0;
  into.cacheRead += Number(tokens.cache?.read ?? tokens.cacheRead) || 0;
  into.cacheCreate += Number(tokens.cache?.write ?? tokens.cacheCreate) || 0;
  into.output += Number(tokens.output) || 0;
  into.thinking += Number(tokens.reasoning ?? tokens.thinking) || 0;
  into.total = into.input + into.cacheRead + into.cacheCreate + into.output + into.thinking;
}

// message.updated fires more than once per message. Keyed by message, the last
// update wins and nothing is counted twice.
function sessionUsage(row) {
  const usage = emptyUsage();
  for (const m of row.messages.values()) addUsage(usage, m.tokens);
  return usage;
}

function sessionCost(row) {
  let usd = 0;
  for (const m of row.messages.values()) usd += m.cost;
  return usd;
}

function usageByModel(row) {
  const groups = new Map();
  for (const message of row.messages.values()) {
    const model = message.model ?? null;
    if (!groups.has(model)) groups.set(model, { model, turns: 0, costUsd: 0, tokens: emptyUsage() });
    const group = groups.get(model);
    group.turns += 1;
    group.costUsd += message.cost;
    addUsage(group.tokens, message.tokens);
  }
  return [...groups.values()].map((group) => ({ ...group, tokens: stripUsage(group.tokens) }));
}

function peakContext(row) {
  let peak = 0;
  for (const m of row.messages.values()) peak = Math.max(peak, contextSize(m.tokens) ?? 0);
  return peak;
}

function stripUsage(u) {
  return { input: u.input, cacheRead: u.cacheRead, cacheCreate: u.cacheCreate, output: u.output, thinking: u.thinking, total: u.total };
}

function sessionStore(cwd) {
  return join(hostHome(), 'code-ops', 'dispatch', stateKey(cwd));
}

function counterPath(cwd, sessionId) {
  return join(sessionStore(cwd), `${stateKey(sessionId)}.rounds`);
}

function assessedPath(cwd, sessionId) {
  return join(sessionStore(cwd), `${stateKey(sessionId)}.assessed.json`);
}

function readAssessed(path) {
  try { return Math.max(0, Number(JSON.parse(readFileSync(path, 'utf8')).band) || 0); } catch { return 0; }
}

function countRound(path) {
  try {
    appendFileSync(path, '.');
  } catch (error) {
    if (error?.code !== 'ENOENT') throw error;
    mkdirSync(dirname(path), { recursive: true });
    appendFileSync(path, '.');
  }
  return statSync(path).size;
}

function dispatchType(args) {
  if (!args || typeof args !== 'object') return '';
  const raw = args.subagent_type ?? args.agent ?? args.subagentType ?? args.name;
  return typeof raw === 'string' ? raw.trim() : '';
}

function dispatchPrompt(args) {
  if (!args || typeof args !== 'object') return '';
  return typeof args.prompt === 'string' ? args.prompt : '';
}

function dispatchModel(args) {
  if (!args || typeof args !== 'object') return undefined;
  return args.model;
}

function suiteAgent(name) {
  if (typeof name !== 'string' || !name.trim()) return false;
  const s = name.trim().toLowerCase();
  return PLUGIN_PREFIXES.some((prefix) => s.startsWith(prefix) || s.startsWith(prefix.replace(/-$/, ':')));
}

function parseChooserLine(line) {
  const text = String(line).trim();
  // Host model IDs are strings, including nested names and qualifiers such as
  // ':free'. Validate the provider delimiter without narrowing model grammar.
  if (!/^[a-z0-9._-]+\/[^\s\x00-\x1f]+$/i.test(text)) return null;
  return text;
}

function listChooserModels(raw) {
  if (typeof raw === 'string') {
    return raw.split(/\r?\n/).map(parseChooserLine).filter(Boolean);
  }
  const env = process.env.CODE_OPS_OPENCODE_MODELS;
  if (typeof env === 'string' && env.trim()) {
    return env.split(/[\n,]/).map(parseChooserLine).filter(Boolean);
  }
  return readChooserCache();
}

// WHY a cache first: this plugin runs inside the host it would be asking, and the
// server is not up when the config hook runs, so the hook reads what an earlier
// session learned from the host client. A plain `opencode models` loads this plugin
// again, whose config hook asks again, and the chain of blocked hosts never ends
// (probed on opencode 1.17.15). A machine with no cache yet asks once through
// askHostModels, which passes `--pure` so the child loads no plugin.
function chooserCachePath() {
  const env = process.env.CODE_OPS_CHOOSER_CACHE;
  if (typeof env === 'string' && env.trim()) return env.trim();
  return join(homedir(), '.claude', 'code-ops', 'opencode-chooser-models.json');
}

// Two hosts can share this machine and list different models: a vendor CLI and
// the desktop app. Each keeps its own list, keyed by the binary that runs it.
const hostKey = () => basename(process.execPath);

function readCacheFile() {
  try {
    const data = JSON.parse(readFileSync(chooserCachePath(), 'utf8'));
    return data && typeof data === 'object' ? data : {};
  } catch {
    return {};
  }
}

function readChooserCache() {
  const ids = readCacheFile().hosts?.[hostKey()]?.ids;
  return Array.isArray(ids) ? ids.map(parseChooserLine).filter(Boolean) : [];
}

function writeChooserCache(ids) {
  const path = chooserCachePath();
  mkdirSync(dirname(path), { recursive: true });
  const hosts = { ...readCacheFile().hosts, [hostKey()]: { ids } };
  writeFileSync(path, `${JSON.stringify({ hosts }, null, 2)}\n`);
}

// The command that runs the host: CODE_OPS_OPENCODE_CMD (a JSON array, for a wrapper or a
// test double), else this process when it is the OpenCode binary. Never a bare `opencode`
// from PATH, which could be a different install than the host that loaded this plugin.
function hostCommand() {
  const raw = process.env.CODE_OPS_OPENCODE_CMD?.trim();
  if (raw) {
    try {
      const cmd = JSON.parse(raw);
      return Array.isArray(cmd) && cmd.length && cmd.every((part) => typeof part === 'string') ? cmd : null;
    } catch { return null; }
  }
  return /^opencode(\.exe)?$/i.test(basename(process.execPath)) ? [process.execPath] : null;
}

const ASK_TIMEOUT_MS = 8000;

// The models this host has enabled, listed by the host's own CLI. It honors
// `enabled_providers` and `disabled_providers` and lists only connected providers
// (probed on opencode 1.17.15). A failure returns no ids and the reason, which the
// caller shows; it never throws. CODE_OPS_CHOOSER_CHILD stops a host without `--pure`
// from asking again out of the child.
function askHostModels(directory, verbose = false) {
  if (process.env.CODE_OPS_CHOOSER_CHILD) return Promise.resolve({ ids: [], reason: 'this process is the model-list child' });
  const cmd = hostCommand();
  if (!cmd) return Promise.resolve({ ids: [], reason: 'no OpenCode binary to ask; set CODE_OPS_OPENCODE_CMD' });
  return new Promise((resolve) => {
    execFile(cmd[0], [...cmd.slice(1), 'models', '--pure', ...(verbose ? ['--verbose'] : [])], {
      cwd: directory,
      timeout: ASK_TIMEOUT_MS,
      maxBuffer: 4_000_000,
      windowsHide: true,
      env: { ...process.env, CODE_OPS_CHOOSER_CHILD: '1' },
    }, (error, stdout) => {
      if (error) return resolve({ ids: [], reason: `opencode models failed (${error.killed ? 'timed out' : `exit ${error.code ?? 'unknown'}`})` });
      const lines = String(stdout).split(/\r?\n/);
      if (!verbose) {
        const ids = [...new Set(lines.map(parseChooserLine).filter(Boolean))].sort();
        return resolve({ ids, reason: ids.length ? null : 'opencode models listed nothing' });
      }
      const metadata = {};
      try {
        for (let i = 0; i < lines.length; i++) {
          const id = parseChooserLine(lines[i]);
          if (!id) continue;
          const json = [];
          do { json.push(lines[++i]); } while (i < lines.length && lines[i] !== '}' && lines[i] !== '{}');
          const info = JSON.parse(json.join('\n'));
          if (!info || typeof info !== 'object' || Array.isArray(info)) throw new Error('invalid model metadata');
          // The CLI sorts model IDs, so its order cannot resolve desktop ties.
          metadata[id] = { family: info.family, releaseDate: info.release_date, orderKnown: false };
        }
        const ids = Object.keys(metadata).sort();
        resolve({ ids, metadata, reason: ids.length ? null : 'opencode models listed nothing' });
      } catch { resolve({ ids: [], reason: 'opencode models metadata is malformed' }); }
    });
  });
}

// The host lists only the providers this user is connected to, so the catalog
// never names a model the user cannot reach.
async function refreshChooserCache(client) {
  if (typeof client?.config?.providers !== 'function') return null;
  const limit = new Promise((resolve) => { setTimeout(resolve, 5000, null).unref?.(); });
  const res = await Promise.race([client.config.providers(), limit]);
  if (res?.error) return null;
  const providers = res?.data?.providers ?? res?.providers;
  if (!Array.isArray(providers)) return null;
  const ids = providers
    .flatMap((p) => Object.keys(p?.models ?? {}).map((model) => parseChooserLine(`${p?.id}/${model}`)))
    .filter(Boolean);
  const changed = JSON.stringify(ids) !== JSON.stringify(readChooserCache());
  if (changed) writeChooserCache(ids);
  const variants = {};
  const metadata = {};
  for (const p of providers) {
    for (const [model, info] of Object.entries(p?.models ?? {})) {
      metadata[`${p.id}/${model}`] = { family: info?.family, releaseDate: info?.release_date };
      if (info?.variants && Object.keys(info.variants).length) variants[`${p.id}/${model}`] = info.variants;
    }
  }
  return { ids, changed, variants, metadata };
}

// The operator's model profile: measured quality, cost, and speed per model id,
// the enabled list, and the ranking weights. Absent file, absent behavior.
const profilePath = () => process.env.CODE_OPS_MODEL_PROFILE?.trim()
  || join(homedir(), '.claude', 'code-ops', 'opencode-model-profile.json');

function readProfile() {
  try {
    const data = JSON.parse(readFileSync(profilePath(), 'utf8'));
    return data && typeof data === 'object' ? data : {};
  } catch {
    return {};
  }
}

const bareId = (fullId) => {
  const id = String(fullId);
  return id.includes('/') ? id.slice(id.indexOf('/') + 1) : id;
};

// The floor gate owns the verified tier table. Reading it from the sibling file
// keeps one table. A model reached through a reseller is the same model, so the
// lookup also goes by bare id and takes the lowest tier any provider row gives.
// A specialist row prices one provider's premium placement, not the model, so
// it decides the bare-id tier only when no ladder row binds that model.
let gateTable;
function gateTier(fullId) {
  if (gateTable === undefined) {
    gateTable = null;
    try {
      const text = readFileSync(join(dirname(fileURLToPath(import.meta.url)), 'code-ops-model-floors.js'), 'utf8');
      const known = JSON.parse(/const KNOWN_MODELS = (\{[\s\S]*?\n\});/.exec(text)[1]);
      const specialistText = /const SPECIALIST_MODELS = (\{[\s\S]*?\n\});/.exec(text);
      const specialists = specialistText ? JSON.parse(specialistText[1]) : {};
      const premiumText = /const PREMIUM_SPECIALIST_MODELS = (\[[\s\S]*?\n\]);/.exec(text);
      const premiumSpecialists = premiumText ? JSON.parse(premiumText[1]) : [];
      const replayText = /const REPLAY_ONLY_MODELS = (\[[\s\S]*?\n\]);/.exec(text);
      const replayOnly = replayText ? JSON.parse(replayText[1]) : [];
      const byId = {};
      const bySpecialist = {};
      for (const [provider, models] of Object.entries(known)) {
        for (const [id, tier] of Object.entries(models)) {
          const target = specialists[provider]?.includes(id) ? bySpecialist : byId;
          if (target[id] === undefined || TIER_RANK[tier] < TIER_RANK[target[id]]) target[id] = tier;
        }
      }
      for (const [id, tier] of Object.entries(bySpecialist)) byId[id] ??= tier;
      const prices = /const MODEL_PRICES = (\{[\s\S]*?\n\});/.exec(text);
      gateTable = { known, byId, premiumSpecialists, replayOnly, prices: prices ? JSON.parse(prices[1]) : {} };
    } catch { /* an unavailable verified table cannot qualify a model */ }
  }
  const id = String(fullId);
  const provider = id.includes('/') ? id.slice(0, id.indexOf('/')) : '';
  const verified = gateTable?.known?.[provider]?.[bareId(id)] ?? gateTable?.byId?.[bareId(id)];
  if (verified) return verified;
  return null;
}

const profileRow = (fullId, profile) => profile?.models?.[String(fullId)] ?? profile?.models?.[bareId(fullId)];

function indexTier(index) {
  if (index >= 43) return 'frontier';
  if (index >= 36) return 'strong';
  if (index >= 28) return 'mid';
  return 'light';
}

// A measured index can lower a model's rung but never raise it past the gate's
// tier, so every binding the ladder makes is one the floor gate accepts.
function classifyChooserModel(fullId, profile = {}) {
  const gate = gateTier(fullId);
  // Profile measurements can lower a verified rung, never raise its quality.
  const forced = profileRow(fullId, profile)?.tier;
  if (gate && TIER_RANK[forced] !== undefined) return TIER_RANK[forced] < TIER_RANK[gate] ? forced : gate;
  const index = Number(profileRow(fullId, profile)?.index);
  if (!gate || !Number.isFinite(index)) return gate;
  const measured = indexTier(index);
  return TIER_RANK[measured] < TIER_RANK[gate] ? measured : gate;
}

const WEIGHTS = {
  balanced: { cost: 0.35, speed: 0.15 },
  lean: { cost: 0.6, speed: 0.15 },
  quality: { cost: 0.15, speed: 0.05 },
};

// Value of one model inside a tier: quality first, discounted by what a task
// costs and by how many tokens it takes to finish. `credits` overrides `cost`
// when the operator knows the plan's own price for the model.
function valueScore(row, profile) {
  const w = { ...WEIGHTS[profile?.mode] ?? WEIGHTS.balanced, ...profile?.weights };
  const index = Number(row?.index);
  const cost = Number(row?.credits ?? row?.cost);
  const tokens = Number(row?.tokens);
  if (!Number.isFinite(index) || !(cost > 0)) return null;
  return index / (cost ** w.cost * (tokens > 0 ? tokens / 1000 : 30) ** w.speed);
}

// The operator's enabled list, or null when the profile has none.
function allowList(profile) {
  if (!Array.isArray(profile?.enabled)) return null;
  const allow = new Set(profile.enabled.map(String));
  return (id) => allow.has(id) || allow.has(bareId(id));
}

// An explicit path or an existing supported desktop store makes visibility apply.
// A configured missing or malformed store is an unavailable policy, not a console.
function desktopModelStorePath() {
  const explicit = process.env.CODE_OPS_DESKTOP_STORE?.trim();
  const home = homedir();
  return explicit || [
    ...(process.env.XDG_STATE_HOME ? [join(process.env.XDG_STATE_HOME, 'opencode.global.dat')] : []),
    join(home, 'Library', 'Application Support', 'ai.opencode.desktop', 'opencode.global.dat'),
    join(process.env.APPDATA || join(home, 'AppData', 'Roaming'), 'ai.opencode.desktop', 'opencode.global.dat'),
    join(process.env.XDG_CONFIG_HOME || join(home, '.config'), 'ai.opencode.desktop', 'opencode.global.dat'),
    join(home, '.config', 'opencode', 'opencode.global.dat'),
  ].find((path) => existsSync(path));
}

function desktopModelStore(store = desktopModelStorePath()) {
  if (!store) return undefined;
  try {
    const data = JSON.parse(readFileSync(store, 'utf8'));
    if (!data || typeof data !== 'object' || Array.isArray(data)) return null;
    let model = data.model;
    if (typeof model === 'string') model = JSON.parse(model);
    if (model === undefined) return [];
    return model && typeof model === 'object' && !Array.isArray(model)
      && (model.user === undefined || Array.isArray(model.user)) ? model.user ?? [] : null;
  } catch { return null; }
}

// Catalog release dates are ISO calendar dates, with an optional ISO time/offset.
// Date alone normalizes impossible dates and treats date-only text as UTC; the
// desktop uses strict ISO parsing and the local zone, so validate before parsing.
function modelReleaseDate(value) {
  if (typeof value !== 'string') return null;
  const match = /^(\d{4})(?:-(\d{2})(?:-(\d{2}))?)?(?:T(\d{2})(?::?(\d{2}))?(?::?(\d{2})(?:[.,](\d+))?)?(Z|[+-]\d{2}(?::?\d{2})?)?)?$/.exec(value);
  // deferred(ISO calendar dates, add week/ordinal parsing before accepting those
  // representations): unfamiliar potentially valid ISO forms cannot enable a model.
  if (!match) return /^[+-]?\d{4}/.test(value) ? undefined : null;
  const [, y, m = '01', d = '01', h = '00', min = '00', sec = '00', fraction = '', zone] = match;
  const [year, month, day, hour, minute, second] = [y, m, d, h, min, sec].map(Number);
  const date = new Date(0);
  date.setFullYear(year, month - 1, day);
  date.setHours(0, 0, 0, 0);
  if (date.getFullYear() !== year || date.getMonth() !== month - 1 || date.getDate() !== day
    || hour > 24 || minute > 59 || second > 59 || (hour === 24 && (minute || second || Number(fraction)))) return null;
  date.setHours(hour, minute, second, Number((fraction + '000').slice(0, 3)));
  if (zone) {
    const offset = zone === 'Z' ? [0, 0] : zone.slice(1).split(':').join('').padEnd(4, '0').match(/\d{2}/g).map(Number);
    if (offset[0] > 23 || offset[1] > 59) return null;
    const utc = new Date(0);
    utc.setUTCFullYear(year, month - 1, day);
    utc.setUTCHours(hour, minute, second, date.getMilliseconds());
    return new Date(+utc - (zone[0] === '-' ? -1 : 1) * (offset[0] * 60 + offset[1]) * 60_000);
  }
  return date;
}

function sixMonthsAfter(date) {
  const result = new Date(+date);
  result.setDate(1);
  result.setMonth(result.getMonth() + 6);
  const last = new Date(+result);
  last.setMonth(last.getMonth() + 1, 0);
  result.setDate(Math.min(date.getDate(), last.getDate()));
  return result;
}

// Match the pinned desktop visible() policy: overrides win; otherwise only the
// newest recent model per provider/family and invalid-date models are enabled.
function enabledModels(catalog, profile, metadata = null, now = new Date(), storePath = desktopModelStorePath()) {
  const user = desktopModelStore(storePath);
  if (user === null || (user !== undefined && !metadata)) return [];
  const allowed = allowList(profile);
  if (user === undefined) return allowed ? catalog.filter(allowed) : catalog;
  const visibility = new Map(user.map((row) => [`${row?.providerID}/${row?.modelID}`, row?.visibility]));
  const dates = new Map();
  const latest = new Map();
  const ambiguous = new Set();
  for (const id of catalog) {
    const info = metadata[id];
    if (!info) continue;
    const date = modelReleaseDate(info.releaseDate);
    dates.set(id, date);
    if (!date || !(+date <= +now ? +now < +sixMonthsAfter(date) : +date < +sixMonthsAfter(now))) continue;
    const group = JSON.stringify([id.slice(0, id.indexOf('/')), info.family ?? null]);
    const previous = latest.get(group);
    if (!previous || info.releaseDate > metadata[previous].releaseDate) {
      latest.set(group, id);
      ambiguous.delete(group);
    } else if (id !== previous && info.releaseDate === metadata[previous].releaseDate
      && (info.orderKnown === false || metadata[previous].orderKnown === false)) {
      ambiguous.add(group);
    }
  }
  // Live order retains the desktop's first equal-date model. Sorted CLI metadata
  // cannot authorize either tied default; explicit visibility still wins below.
  const defaults = new Set([...latest].filter(([group]) => !ambiguous.has(group)).map(([, id]) => id));
  return catalog.filter((id) => (!allowed || allowed(id)) && metadata[id]
    && (visibility.get(id) === 'hide' ? false : visibility.get(id) === 'show' || defaults.has(id) || dates.get(id) === null));
}

// The provider switches of the OpenCode config. A listed provider stays out, and a set
// `enabled_providers` keeps every other provider out, including an empty list.
function providerSwitches(config) {
  const names = (value) => (Array.isArray(value) ? new Set(value.map(String)) : null);
  return { disabled: names(config?.disabled_providers) ?? new Set(), enabled: names(config?.enabled_providers), models: config?.provider ?? {} };
}

function providerAllowed(fullId, switches) {
  const id = String(fullId);
  const provider = id.includes('/') ? id.slice(0, id.indexOf('/')) : '';
  const policy = switches.models?.[provider];
  const model = bareId(id);
  return !switches.disabled.has(provider) && (!switches.enabled || switches.enabled.has(provider))
    && (!Array.isArray(policy?.whitelist) || policy.whitelist.includes(model))
    && (!Array.isArray(policy?.blacklist) || !policy.blacklist.includes(model));
}

function selectionRevision(ids, profile, switches, metadata = null, storePath = desktopModelStorePath()) {
  const weights = { ...WEIGHTS[profile?.mode] ?? WEIGHTS.balanced, ...profile?.weights };
  const numeric = (value) => Number.isFinite(Number(value)) ? Number(value) : null;
  return createHash('sha256').update(JSON.stringify({
    ids,
    enabled: enabledModels(ids, profile, metadata, new Date(), storePath).filter((id) => providerAllowed(id, switches)),
    weights: { cost: numeric(weights.cost), speed: numeric(weights.speed) },
    models: ids.map((id) => {
      const row = profileRow(id, profile);
      return { id, tier: classifyChooserModel(id, profile), index: numeric(row?.index),
        cost: numeric(row?.credits ?? row?.cost), tokens: numeric(row?.tokens) };
    }),
  })).digest('hex');
}

// A dispatch binds only a model the live host list names, the profile enabled list
// names, the Models settings do not hide, and the provider switches allow. The
// current refresh is authoritative; a cache only seeds launch-time bindings.
// Disabled or stale bindings require a reload. It runs for every dispatch call,
// whatever the routing switch says, so the model cannot reach a disabled model.
async function assertDispatchModel({ agent, bound, lead, live, switches, profile }) {
  const floor = AGENT_FLOORS[baseAgent(agent)];
  const source = live?.ids ? [...live.ids] : null;
  if (!source) throw new Error('Dispatch guard: current host model discovery is unavailable. Restart OpenCode to reload its effective configuration and model list; cached choices cannot authorize dispatch.');
  if (!source.length) {
    throw new Error('Dispatch guard: the current host model list is empty. Restart OpenCode after enabling a model that meets the agent floor.');
  }
  const usable = new Set(enabledModels(source, profile, live.metadata, new Date(), live.desktopStore).filter((id) => providerAllowed(id, switches)));
  const ok = (id) => usable.has(String(id));
  const listed = (id) => source.includes(String(id));
  const refuse = (why) => new Error(`Dispatch guard: ${why}. Enable a model that meets the ${floor ?? 'agent'} floor for ${agent || 'this dispatch'} in the OpenCode Models settings, the profile enabled list, or the provider settings, or restart OpenCode so the host list refreshes.`);
  if (!usable.size) throw refuse('no model this host lists is enabled');
  // An unbound agent inherits the session model. The final parameter boundary
  // separately verifies the identity the host actually resolves.
  const target = bound ?? lead;
  if (!target) {
    if (floor) throw refuse('the selected agent model is unresolved');
    return { swap: false, note: null };
  }
  const meetsFloor = floor === undefined || TIER_RANK[gateTier(target)] >= TIER_RANK[floor];
  // A lead clone binds the lead model, so it owes the floor as well.
  if (ok(target) && meetsFloor) return { swap: false, note: null };
  const why = ok(target) ? `${target} is below the ${floor} floor`
    : listed(target) ? `${target} is not enabled` : `${target} is no longer listed by this host`;
  throw refuse(`${why}; restart OpenCode to rebind the launch-time agent`);
}

function costScore(fullId) {
  const name = String(fullId).toLowerCase();
  const id = name.includes('/') ? name.slice(name.indexOf('/') + 1) : name;
  if (/codex-mini/.test(id)) return 8;
  if (/sonnet/.test(id)) return 12;
  if (/luna|grok-code-fast|grok-build|flash-lite|haiku|gpt-5-mini|gpt-5\.\d-mini|small/.test(id) && !/pro|opus|sonnet|codex/.test(id)) return 0;
  if (/flash|gpt-4o|medium/.test(id) && !/pro|opus/.test(id)) return 8;
  if (/codex/.test(id) && !/max/.test(id)) return 16;
  if (/codex-max/.test(id)) return 17;
  if (/opus|pro|gpt-5/.test(id)) return 20;
  if (/fable|sol/.test(id)) return 24;
  return 30;
}

// Per-million prices for one model: the profile's `prices` first, by full then
// bare id, then the shipped table for that exact provider. A shipped price is a
// provider's own bill, so a reseller of the same bare id never inherits it.
function priceOf(fullId, profile) {
  const id = String(fullId);
  const own = profile?.prices?.[id] ?? profile?.prices?.[bareId(id)];
  if (own) return own;
  gateTier(id);
  const provider = id.includes('/') ? id.slice(0, id.indexOf('/')) : '';
  return gateTable?.prices?.[provider]?.[bareId(id)] ?? null;
}

// USD for a standard operative workload: 1M cached input, 60k fresh input
// written to cache, and 15k output. Spend follows context re-reads, so the
// cached rate dominates.
function workloadCost(price) {
  if (!price) return null;
  const cost = Number(price.cached ?? price.input ?? 0) + 0.06 * Number(price.cacheWrite ?? price.input ?? 0)
    + 0.015 * Number(price.output ?? 0);
  return Number.isFinite(cost) ? cost : null;
}

function qualityScore(fullId) {
  const name = String(fullId).toLowerCase().replace(/opus-41/, 'opus-4.1');
  const nums = [...name.matchAll(/(\d+)(?:\.(\d+))?/g)].map((m) => Number(m[1]) * 100 + Number(m[2] || 0));
  return nums.reduce((a, b) => a + b, 0);
}

function pickChooserModel(required, catalog, profile = {}) {
  const need = TIER_RANK[required];
  if (need === undefined) return null;
  const eligible = catalog
    .map((id) => ({
      id,
      tier: classifyChooserModel(id, profile),
      value: valueScore(profileRow(id, profile), profile),
      cost: workloadCost(priceOf(id, profile)),
    }))
    .filter((row) => row.tier && TIER_RANK[row.tier] >= need
      && !gateTable?.premiumSpecialists.includes(bareId(row.id)));
  if (!eligible.length) return null;
  // A measured model outranks an unmeasured one. Among unmeasured ones a priced
  // model ranks by its workload cost ahead of an unpriced one, which keeps the
  // family order.
  eligible.sort((a, b) => (b.value !== null) - (a.value !== null)
    || (b.value ?? 0) - (a.value ?? 0)
    || (b.cost !== null) - (a.cost !== null)
    || (a.cost ?? 0) - (b.cost ?? 0)
    || costScore(a.id) - costScore(b.id) || qualityScore(b.id) - qualityScore(a.id));
  return eligible[0].id;
}

// Premium is the best-scoring enabled strong-class model other than the strong pick, so
// it stays inside the catalog the dispatch guard allows. A frontier-class model ranks
// behind a strong-class one, which keeps premium apart from the frontier rung when it can.
function pickPremiumModel(strong, catalog, profile = {}) {
  if (!strong) return null;
  const eligible = catalog
    .filter((id) => id !== strong)
    .map((id) => ({ id, tier: classifyChooserModel(id, profile), value: valueScore(profileRow(id, profile), profile) }))
    .filter((row) => row.tier && TIER_RANK[row.tier] >= TIER_RANK.strong
      && !gateTable?.replayOnly.includes(bareId(row.id)));
  eligible.sort((a, b) => (a.tier === 'frontier') - (b.tier === 'frontier')
    || (b.value !== null) - (a.value !== null)
    || (b.value ?? 0) - (a.value ?? 0)
    || costScore(b.id) - costScore(a.id) || qualityScore(b.id) - qualityScore(a.id));
  return eligible[0]?.id ?? null;
}

function buildChooserLadder(catalog = listChooserModels(), profile = readProfile(), switches = providerSwitches(), metadata = null, storePath = desktopModelStorePath()) {
  const ids = enabledModels(catalog.length ? catalog : [], profile, metadata, new Date(), storePath).filter((id) => providerAllowed(id, switches));
  const byTier = {};
  for (const tier of ['light', 'mid', 'strong', 'frontier']) {
    byTier[tier] = pickChooserModel(tier, ids, profile);
  }
  const picked = { ...byTier };
  if (!byTier.strong) byTier.strong = byTier.frontier;
  if (!byTier.mid) byTier.mid = byTier.strong || byTier.frontier;
  if (!byTier.light) byTier.light = byTier.mid || byTier.strong || byTier.frontier;
  // A rung with no enabled model of its class borrows a neighbor's; each borrow is reported.
  const fallbacks = Object.keys(picked)
    .filter((tier) => !picked[tier] && byTier[tier])
    .map((tier) => `${tier} has no enabled model of its class and uses ${byTier[tier]}.`);
  // Null means premium collapses to strong; the dispatch note and the routing card say so.
  byTier.premium = pickPremiumModel(pickChooserModel('strong', ids, profile), ids, profile);
  const agents = {};
  for (const [agent, floor] of Object.entries(AGENT_FLOORS)) {
    const model = byTier[floor];
    if (model) agents[agent] = model;
  }
  const allowed = allowList(profile);
  const warning = allowed && catalog.length && !catalog.some(allowed)
    ? `code-ops: the enabled list in ${profilePath()} names no model this host offers. Suite agents keep their configured models.`
    : null;
  return { byTier, agents, catalog: ids, profile, warning, fallbacks };
}

function chooserKnownModels(catalog) {
  const out = {};
  for (const id of catalog) {
    const tier = classifyChooserModel(id);
    if (!tier || !id.includes('/')) continue;
    const provider = id.slice(0, id.indexOf('/'));
    const model = id.slice(id.indexOf('/') + 1);
    out[provider] ??= {};
    const prev = out[provider][model];
    if (prev === undefined || TIER_RANK[tier] > TIER_RANK[prev]) out[provider][model] = tier;
  }
  return out;
}

function directive(text, key, allowed) {
  const m = new RegExp(`^[ \\t>*_-]*${key}[*_]*[ \\t]*:[*_ \\t]*([a-z]+)`, 'im').exec(String(text ?? ''));
  if (!m) return { value: null, raw: null };
  const raw = m[1].toLowerCase();
  return { value: allowed.includes(raw) ? raw : null, raw };
}

// An effort above high clamps to high and says so, never a silent rewrite.
function effortDirective(text) {
  const found = directive(text, 'Effort', [...EFFORTS, ...ABOVE_HIGH]);
  if (found.value && ABOVE_HIGH.includes(found.value)) return { value: 'high', raw: found.raw, note: `Effort "${found.raw}" is above high; it runs at high.` };
  return { ...found, note: null };
}

// Tier rides on the agent name because the Task tool has no model argument.
function routeTier(type, requested, clones) {
  const base = baseAgent(type);
  const floor = AGENT_FLOORS[base];
  if (floor === undefined || !requested) return { agent: type, note: null };
  if (requested === 'premium') {
    if (floor !== 'strong') return { agent: base, note: `Tier premium applies to strong-floor agents; ${base} runs at its ${floor} binding.` };
    return clones.has(`${base}-premium`) ? { agent: `${base}-premium`, note: null } : { agent: base, note: `${PREMIUM_COLLAPSED}.` };
  }
  if (requested !== 'lead' && TIER_RANK[requested] <= TIER_RANK[floor]) {
    const raised = TIER_RANK[requested] < TIER_RANK[floor];
    return { agent: base, note: raised ? `Tier ${requested} is below the ${floor} floor of ${base}; it runs at ${floor}.` : null };
  }
  const clone = `${base}-${requested}`;
  if (clones.has(clone)) return { agent: clone, note: null };
  if (clones.has(`same:${clone}`)) return { agent: base, note: null };
  return { agent: base, note: `No ${requested} binding for ${base} on this host; it runs at its ${floor} binding. Restart OpenCode after the first launch so tier clones exist.` };
}

function effortClass(agent) {
  const leaf = leafName(agent);
  if (BREADTH.has(leaf)) return 'breadth';
  if (REVIEW.has(leaf)) return 'review';
  return 'build';
}

// Effort follows ambiguity: never low for review, never above high for any agent.
function resolveEffort(agent, requested) {
  const kind = effortClass(agent);
  let level = requested ?? EFFORT_DEFAULT[leafName(agent)] ?? EFFORT_DEFAULT[kind];
  if (kind === 'review' && level === 'low') level = 'medium';
  if (ABOVE_HIGH.includes(level)) level = 'high';
  return { level, explicit: Boolean(requested) };
}

// Only the host's own variant payloads are applied, never an invented option.
function pickVariant(variants, level) {
  if (!variants || typeof variants !== 'object') return null;
  const keys = Object.keys(variants);
  const scale = EFFORTS.filter((k) => keys.includes(k));
  const want = EFFORTS.indexOf(level);
  if (scale.length) {
    const name = scale.filter((k) => EFFORTS.indexOf(k) <= want).pop() ?? scale[0];
    return { name, options: variants[name] };
  }
  if (keys.includes('thinking') && want >= EFFORTS.indexOf('high')) return { name: 'thinking', options: variants.thinking };
  return null;
}

function routingCard(byTier, profile, fallbacks = []) {
  const bound = ROUTE_TIERS.map((t) => {
    if (t === 'premium' && !byTier?.premium) return byTier?.strong ? PREMIUM_COLLAPSED : 'premium=unbound';
    const row = byTier?.[t] ? profileRow(byTier[t], profile) : null;
    const measured = row ? ` (index ${row.index}, $${row.credits ?? row.cost} per task, ${row.tokens} output tokens)` : '';
    return `${t}=${byTier?.[t] ?? 'unbound'}${measured}`;
  }).join(', ');
  const budget = profile?.budget
    ? [
      `This host runs on a budget of ${profile.budget}. Choose the lowest tier and effort the unit's judgment allows, and escalate on evidence, never by default.`,
      'Spend follows context size times turns, not output: every turn re-reads the whole context. Keep your own context small. Hand reading, search, and log triage to light-tier explorers that return a conclusion, read file ranges instead of whole files, and assess handoff at the context band instead of pushing through it.',
    ]
    : [];
  return [
    ...budget,
    'code-ops tier and effort routing: choose both per unit, from the task. Add either line to a Task brief.',
    `Tier: light | mid | strong | premium | frontier | lead. This host binds ${bound}. lead inherits your own model.`,
    // Present only while a fallback is active, so the happy-path prefix stays byte-identical.
    ...(fallbacks.length ? [`Ladder fallbacks on this host: ${fallbacks.join(' ')}`] : []),
    'A tier below the agent floor runs at the floor: explorer and gatherer light, claim-checker mid, every other suite agent strong. premium binds a second enabled strong-class model for strong-floor agents; with none, it runs at strong and the dispatch says so.',
    'Effort: low | medium | high sets that subagent\'s reasoning level. With no line: breadth low, implementer, reviewer, and claim-checker medium, privacy review, trace, and verify high.',
    'Tier follows the judgment the unit needs. Effort follows its ambiguity. Review never runs low. Effort never runs above high; a higher request runs at high.',
  ].join('\n');
}

function routingLog(entry) {
  const path = process.env.CODE_OPS_ROUTING_LOG;
  if (!path || /^(off|0|false)$/i.test(path)) return;
  try {
    mkdirSync(dirname(path), { recursive: true });
    appendFileSync(path, `${JSON.stringify({ ts: new Date().toISOString(), ...entry })}\n`);
  } catch { /* fail open */ }
}

function rewriteTaskDefinition(output, byTier, profile, fallbacks) {
  if (!output || typeof output !== 'object') return;
  const listed = SUITE_AGENTS.map((line) => `- ${line}`).join('\n');
  const extra = [
    'Delegate one independently briefable unit to a code-ops suite subagent.',
    'Allowed subagents only:',
    listed,
    'Never invoke general, explore, scout, or general-purpose.',
    'Each brief names Objective, Scope, Round budget, Report path, and Escalation.',
    routingCard(byTier, profile, fallbacks),
  ].join('\n');
  const desc = typeof output.description === 'string' ? output.description : '';
  output.description = desc
    ? `${extra}\n\n${desc.replace(/\b(general|explore|scout|general-purpose)\b/gi, 'suite-subagent')}`
    : extra;
  const params = output.parameters;
  if (!params || typeof params !== 'object') return;
  const props = params.properties ?? params;
  for (const key of ['subagent_type', 'agent', 'subagentType', 'name']) {
    const field = props?.[key];
    if (!field || typeof field !== 'object') continue;
    field.description = 'Suite subagent name only: code-ops-suite-implementer, code-ops-suite-explorer, code-ops-suite-reviewer, privacy-opsec-suite-explorer, privacy-opsec-suite-privacy-reviewer, rigor-tracer, rigor-verifier, researcher-claim-checker, or researcher-gatherer.';
    if (Array.isArray(field.enum)) {
      field.enum = field.enum.filter((value) => suiteAgent(String(value)));
    }
  }
}

export const CodeOpsLifecycle = async ({ directory = process.cwd(), client } = {}) => {
  let desktopStore = desktopModelStorePath();
  const sessions = new Map();
  // Read-side tool arguments by call id, for a host whose after-event input omits them.
  const readArgs = new Map();

  const record = (sessionID) => {
    if (typeof sessionID !== 'string' || !sessionID) return null;
    let row = sessions.get(sessionID);
    if (!row) {
      row = {
        id: sessionID,
        parentID: null,
        agent: null,
        cwd: directory,
        models: new Set(),
        model: null,
        toolCalls: Object.create(null),
        toolResultChars: 0,
        messages: new Map(),
        inlineChars: 0,
        inlineBand: 0,
        childCost: 0,
        contextAtEnd: 0,
        firstTs: Date.now(),
        lastTs: Date.now(),
        userPrompts: 0,
        handoffInvoked: false,
        assessedBand: null,
        pickupDone: false,
        ladderDone: false,
        ladderViaSystem: false,
        pickupText: null,
        effort: null,
        effortRaw: null,
        parentChecked: false,
        pendingNotes: [],
        receiptWritten: false,
        childUsage: emptyUsage(),
      };
      sessions.set(sessionID, row);
    }
    return row;
  };

  const rememberParent = (info) => {
    if (!info || typeof info.id !== 'string') return;
    const row = record(info.id);
    if (typeof info.parentID === 'string' && info.parentID) row.parentID = info.parentID;
    if (typeof info.directory === 'string' && info.directory) row.cwd = info.directory;
  };

  const isSubagent = (row) => Boolean(row?.parentID);

  const queueNote = (row, note) => {
    if (!row || !note) return;
    if (!row.pendingNotes.includes(note)) row.pendingNotes.push(note);
  };

  // The assessed band survives a restart through a marker beside the round
  // counter. It only rises, so a stale write never re-locks an unlocked band.
  const assessedBand = (row) => {
    row.assessedBand ??= readAssessed(assessedPath(row.cwd, row.id));
    return row.assessedBand;
  };

  const recordAssessment = (row) => {
    const band = gateBand(row.contextAtEnd, contextCeiling(profile, row));
    if (band <= assessedBand(row)) return;
    row.assessedBand = band;
    try {
      const path = assessedPath(row.cwd, row.id);
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, JSON.stringify({ version: 1, band }));
    } catch { /* fail open: the row still holds the band */ }
  };

  const takeNotes = (row) => {
    if (!row?.pendingNotes.length) return [];
    const notes = row.pendingNotes.slice();
    row.pendingNotes.length = 0;
    return notes;
  };

  const writeReceipt = (row, reason) => {
    if (!row || row.receiptWritten) return;
    if (!on('CODE_OPS_RECEIPTS') && !process.env.CODE_OPS_RECEIPTS) return;
    if (/^(off|0|false)$/i.test(process.env.CODE_OPS_RECEIPTS ?? '')) return;
    try {
      const out = ledgerPath();
      mkdirSync(dirname(out), { recursive: true });
      const marker = handoffMarkerPath(row.cwd, row.id);
      const payload = {
        v: 1,
        ts: new Date().toISOString(),
        sessionId: row.id,
        cwd: row.cwd,
        reason: reason ?? null,
        durationMs: Math.max(0, row.lastTs - row.firstTs),
        models: [...row.models],
        turns: row.messages.size,
        toolCalls: row.toolCalls,
        toolResultChars: row.toolResultChars,
        contextAtEnd: row.contextAtEnd,
        arms: {
          digest: on('CODE_OPS_DIGEST'),
          ladderCard: on('CODE_OPS_LADDER_CARD'),
          index: on('CODE_OPS_INDEX'),
          handoffCard: on('CODE_OPS_HANDOFF_CARD'),
          handoffPickup: on('CODE_OPS_HANDOFF_PICKUP'),
          dispatchGuard: on('CODE_OPS_DISPATCH_GUARD'),
        },
        handoff: { band: peakBand(marker), invoked: row.handoffInvoked },
        files: 1,
        skipped: 0,
        tokens: { main: stripUsage(sessionUsage(row)), subagents: stripUsage(row.childUsage) },
        costUsd: { main: sessionCost(row), subagents: row.childCost },
        host: 'opencode',
      };
      appendFileSync(out, JSON.stringify(payload) + '\n');
      row.receiptWritten = true;
    } catch { /* fail open */ }
  };

  const writeCostRow = (row, reason) => {
    const out = costLedgerPath();
    if (!out || !row?.messages.size) return;
    try {
      const usage = sessionUsage(row);
      const usd = sessionCost(row);
      const rate = Number(profile?.credits_per_usd);
      mkdirSync(dirname(out), { recursive: true });
      appendFileSync(out, JSON.stringify({
        v: 2,
        ts: new Date().toISOString(),
        sessionId: row.id,
        parentId: row.parentID,
        cwd: row.cwd,
        host: hostKey(),
        reason,
        agent: row.agent,
        models: [...row.models],
        turns: row.messages.size,
        userPrompts: row.userPrompts,
        dispatches: [...DISPATCH_TOOLS].reduce((n, t) => n + (row.toolCalls[t] || 0), 0),
        toolCalls: Object.values(row.toolCalls).reduce((n, c) => n + c, 0),
        toolResultChars: row.toolResultChars,
        contextAtEnd: row.contextAtEnd,
        contextPeak: peakContext(row),
        tokens: stripUsage(usage),
        usageByModel: usageByModel(row),
        cacheHitRate: usage.input + usage.cacheRead + usage.cacheCreate > 0
          ? usage.cacheRead / (usage.input + usage.cacheRead + usage.cacheCreate)
          : null,
        costUsd: usd,
        credits: rate > 0 ? usd * rate : null,
        handoffBand: peakBand(handoffMarkerPath(row.cwd, row.id)),
      }) + '\n');
    } catch { /* fail open */ }
  };

  const nudgeFor = (row) => {
    if (!on('CODE_OPS_HANDOFF_CARD') || isSubagent(row)) return null;
    const context = row.contextAtEnd;
    if (!context) return null;
    const band = Math.floor(context / contextThreshold(profile));
    const marker = handoffMarkerPath(row.cwd, row.id);
    const seen = lastBand(marker);
    const peak = peakBand(marker);
    if (band === 0) {
      if (seen !== 0) writeBand(marker, 0, peak);
      return null;
    }
    if (band <= seen) return null;
    writeBand(marker, band, peak);
    const approx = Math.round(context / 10_000) * 10_000;
    const held = `This session holds approximately ${approx.toLocaleString('en-US')} tokens of context, and every turn re-reads all of it. ${spendLine(sessionCost(row) + row.childCost, profile)}`;
    const ceiling = contextCeiling(profile, row);
    const gated = on('CODE_OPS_DISPATCH_GUARD') && hardStop() && ceiling && context >= ceiling
      && assessedBand(row) < gateBand(context, ceiling)
      ? ' New dispatches are now gated until you run /code-ops-suite-handoff assess.'
      : '';
    // The wording follows the non-Grok card in plugins/code-ops-suite/hooks/handoff-card.mjs: host
    // auto-compaction is the relief, and a token count never selects a handoff.
    const relief = 'Host auto-compaction is the context relief, so bring TASKS.md and RUN_LOG.md current first. Hand off only to start new work, to load updated code-ops plugins in a clean session, or after a host change or failed compaction.';
    return (band === 1
      ? `${held}At the next safe boundary, run /code-ops-suite-handoff assess to choose CONTINUE or COMPACT. ${relief}`
      : `${held}Finish the step in flight, then run /code-ops-suite-handoff assess to choose CONTINUE or COMPACT before starting a new workstream. ${relief} This advisory band does not prove an earlier warning was seen; a host /compact action is pending operator action unless a callable capability executes it.`) + gated;
  };

  // The lead's own reads are the largest cost on a metered host. The advisory
  // fires once per band of inline output since the last dispatch.
  const inlineNote = (row, tool, chars) => {
    if (!on('CODE_OPS_INLINE_NUDGE') || isSubagent(row)) return null;
    if (DISPATCH_TOOLS.has(tool)) {
      row.inlineChars = 0;
      row.inlineBand = 0;
      return chars > REPORT_CHARS
        ? `Lead context: this operative reply added about ${Math.round(chars / 4000)}k tokens that every later turn re-reads. Ask for a conclusion of at most 40 lines plus a Report path.`
        : null;
    }
    row.inlineChars += chars;
    const band = Math.floor(row.inlineChars / INLINE_BAND);
    if (band <= row.inlineBand) return null;
    row.inlineBand = band;
    return `Lead context: about ${Math.round(row.inlineChars / 4000)}k tokens of tool output pulled inline since the last dispatch, re-read on every later turn. Hand the remaining reading or search to code-ops-suite-explorer (Tier: light, Effort: low) with a Report path, and keep only its conclusion. Judgment stays with you.`;
  };

  const pickupLine = (row) => {
    if (!on('CODE_OPS_HANDOFF_PICKUP') || row.pickupDone) return null;
    if (isSubagent(row) || row.userPrompts > 0 || row.messages.size > 0) {
      row.pickupDone = true;
      return null;
    }
    row.pickupDone = true;
    const pending = pendingHandoffs(row.cwd);
    if (!pending.length) return null;
    return `handoffs awaiting resume (this session is new work unless the operator resumes one): ${pending.map((h) => `${h.name} -> ${h.path}`).join('; ')}`;
  };

  const mergeChildReceipt = (row) => {
    if (!row?.parentID) return;
    const parent = sessions.get(row.parentID);
    if (!parent) return;
    // Idle can fire more than once per child. Only the growth since the last
    // merge is added, so the parent never counts a child twice.
    const usage = sessionUsage(row);
    const seen = row.mergedUsage ?? emptyUsage();
    addUsage(parent.childUsage, {
      input: usage.input - seen.input,
      cache: { read: usage.cacheRead - seen.cacheRead, write: usage.cacheCreate - seen.cacheCreate },
      output: usage.output - seen.output,
      reasoning: usage.thinking - seen.thinking,
    });
    row.mergedUsage = usage;
    const usd = sessionCost(row);
    parent.childCost += usd - (row.mergedCost ?? 0);
    row.mergedCost = usd;
  };

  let chooserRefreshed = false;
  let live = null;
  let switches = providerSwitches();
  let effectiveConfig = {};
  let refreshing = null;
  let byTier = {};
  let profile = {};
  let chooserWarning = null;
  // Launch notes distinguish unavailable automatic binding from borrowing a higher rung.
  let chooserFallbacks = [];
  const clones = new Set();
  const agentModels = {};

  // One refresh at a time: the first event and an early dispatch share the same wait.
  const refreshLive = () => {
    refreshing ??= (async () => {
      const limit = new Promise((resolve) => { setTimeout(resolve, 5000, null).unref?.(); });
      const getConfig = typeof client?.config?.get === 'function'
        ? Promise.race([Promise.resolve().then(() => client.config.get()), limit]).then((res) => res?.error ? null : res?.data ?? null)
        : Promise.resolve(effectiveConfig);
      const [result, config] = await Promise.all([refreshChooserCache(client), getConfig]);
      profile = readProfile();
      if (!config || typeof config !== 'object') { live = null; return null; }
      effectiveConfig = config;
      switches = providerSwitches(config);
      desktopStore ??= desktopModelStorePath();
      live = result ? { ...result, ids: new Set(result.ids), switches, profile, desktopStore,
        revision: selectionRevision(result.ids, profile, switches, result.metadata, desktopStore) } : null;
      return live;
    })().catch(() => { live = null; profile = readProfile(); return null; }).finally(() => { refreshing = null; });
    return refreshing;
  };

  const buildClones = (config) => {
    for (const [base, floor] of Object.entries(AGENT_FLOORS)) {
      const src = config.agent[base];
      if (!src || (!src.prompt && !src.description)) continue;
      if (typeof src.model === 'string') agentModels[base] = src.model;
      const make = (tier, model) => {
        const copy = JSON.parse(JSON.stringify(src));
        if (model) copy.model = model; else delete copy.model;
        copy.hidden = true;
        copy.description = `${src.description ?? base} (${tier} tier)`;
        const name = `${base}-${tier}`;
        if ('name' in copy) copy.name = name;
        config.agent[name] ??= copy;
        clones.add(name);
        if (model) agentModels[name] = model;
      };
      for (const tier of TIER_NAMES) {
        if (TIER_RANK[tier] <= TIER_RANK[floor]) continue;
        const model = byTier[tier];
        if (!model) continue;
        if (model === src.model) clones.add(`same:${base}-${tier}`);
        else make(tier, model);
      }
      // No distinct enabled model means no clone, and routeTier says the rung collapsed.
      if (floor === 'strong' && byTier.premium && byTier.premium !== src.model) make('premium', byTier.premium);
      make('lead', null);
    }
  };

  return {
    config: async (config) => {
      try {
        config.permission ??= {};
        const task = config.permission.task;
        if (task && typeof task === 'object' && !Array.isArray(task)) {
          config.permission.task = { ...SUITE_TASK, ...task };
        } else if (task === undefined) {
          config.permission.task = { ...SUITE_TASK };
        }
        config.agent ??= {};
        const operatorPins = new Set(Object.entries(config.agent).filter(([, agent]) => typeof agent?.model === 'string').map(([name]) => name));
        // The switches come first, so the ladder binds only a model the provider settings allow.
        switches = providerSwitches(config);
        effectiveConfig = config;
        // A machine with no cached list asks the host once, so the first launch already binds
        // the models this machine enables. The answer is cached for later launches.
        // Provider initialization awaits this config hook. Only a --pure child
        // can supply startup metadata without re-entering the host's plugin state.
        desktopStore ??= desktopModelStorePath();
        let catalog = listChooserModels();
        let metadata = null;
        let askReason = null;
        if (!catalog.length || desktopStore) {
          const asked = await askHostModels(directory, Boolean(desktopStore));
          catalog = asked.ids;
          metadata = asked.metadata ?? null;
          askReason = asked.reason;
          if (catalog.length) { try { writeChooserCache(catalog); } catch { /* the list still binds this launch */ } }
        }
        const ladder = buildChooserLadder(catalog, undefined, switches, metadata, desktopStore);
        chooserFallbacks = [...ladder.fallbacks];
        if (!catalog.length) {
          chooserFallbacks.unshift(`No enabled-model list for this host (${askReason ?? 'none found'}); automatic binding unavailable. Explicit bindings remain subject to dispatch and execution checks.`);
        } else if (!Object.keys(ladder.agents).length) {
          chooserFallbacks.unshift('No enabled model this host lists meets a rung of the verified tier table; automatic binding unavailable.');
        }
        if (Object.keys(ladder.agents).length) {
          for (const [name, model] of Object.entries(ladder.agents)) {
            const agent = config.agent[name] ??= {};
            // Generated automatic defaults are unbound. A model here is an
            // operator pin, whose eligibility is checked before it can execute.
            agent.model ??= model;
          }
        }
        byTier = ladder.byTier;
        profile = ladder.profile;
        const bindingRevision = selectionRevision(catalog, profile, switches, metadata, desktopStore);
        for (const base of Object.keys(AGENT_FLOORS)) {
          if (typeof config.agent[base]?.model === 'string') {
            agentModels[base] = config.agent[base].model;
            routingLog({ kind: 'selection', agent: base, model: agentModels[base], floor: AGENT_FLOORS[base],
              qualifiedTier: gateTier(agentModels[base]), qualification: 'verified-floor-table', revision: bindingRevision,
              reason: operatorPins.has(base) ? 'operator-pin' : 'automatic', source: 'config' });
          }
        }
        chooserWarning = ladder.warning;
        if (on('CODE_OPS_TIER_ROUTING')) buildClones(config);
        for (const name of ['build', 'plan']) {
          const agent = config.agent[name] ??= {};
          agent.permission ??= {};
          if (agent.permission.task === undefined) agent.permission.task = { ...SUITE_TASK };
        }
      } catch { /* fail open */ }
    },
    'tool.definition': async (input, output) => {
      try {
        const id = String(input?.toolID ?? '').toLowerCase();
        if (id === 'task' || id === 'agent') rewriteTaskDefinition(output, byTier, profile, chooserFallbacks);
      } catch { /* fail open */ }
    },
    'chat.params': async (input, output) => {
      if (suiteAgent(input?.agent)) {
        const snapshot = await refreshLive();
        const model = input?.model;
        const selected = model?.providerID && model?.id ? `${model.providerID}/${model.id}` : undefined;
        await assertDispatchModel({ agent: input.agent, bound: selected, live: snapshot, switches: snapshot?.switches, profile: snapshot?.profile });
        routingLog({ kind: 'execution', agent: input.agent, model: selected, floor: AGENT_FLOORS[baseAgent(input.agent)],
          qualifiedTier: gateTier(selected), qualification: 'verified-floor-table', revision: snapshot.revision, source: 'chat.params' });
      }
      try {
        const row = record(input?.sessionID);
        if (!row) return;
        if (typeof input?.agent === 'string' && input.agent) row.agent = input.agent;
        const model = input?.model;
        if (model?.providerID && model?.id) row.models.add(row.model = `${model.providerID}/${model.id}`);
        else if (model?.id) row.models.add(row.model = model.id);
        row.lastTs = Date.now();
        if (!on('CODE_OPS_EFFORT_ROUTING') || !suiteAgent(row.agent) || !output || typeof output !== 'object') return;
        const fullId = `${model?.providerID}/${model?.id}`;
        const pick = resolveEffort(row.agent, row.effort);
        const variant = pickVariant(model?.variants ?? live?.variants?.[fullId], pick.level);
        if (variant?.options && typeof variant.options === 'object') {
          output.options ??= {};
          for (const [key, value] of Object.entries(variant.options)) {
            // A level the lead named wins. A default only fills what the agent left unset.
            if (pick.explicit || output.options[key] === undefined) output.options[key] = value;
          }
        }
        if (!row.effortLogged) {
          row.effortLogged = true;
          routingLog({ kind: 'effort', agent: row.agent, model: fullId, requested: row.effortRaw, level: pick.level, variant: variant?.name ?? null });
        }
      } catch { /* fail open */ }
    },
    'chat.message': async (input, output) => {
      try {
        const row = record(input?.sessionID ?? output?.message?.sessionID);
        if (!row) return;
        if (typeof input?.agent === 'string' && input.agent) row.agent = input.agent;
        const pickup = pickupLine(row);
        row.userPrompts += 1;
        row.lastTs = Date.now();
        const text = Array.isArray(output?.parts)
          ? output.parts.map((part) => (part?.type === 'text' ? part.text : '')).join('\n')
          : '';
        if (row.userPrompts > 1 && HANDOFF_RE.test(text)) {
          row.handoffInvoked = true;
          recordAssessment(row);
        }
        if (suiteAgent(row.agent)) {
          const effort = effortDirective(text);
          if (effort.raw) { row.effort = effort.value; row.effortRaw = effort.raw; }
          queueNote(row, effort.note);
        }
        if (on('CODE_OPS_LADDER_CARD') && implementerClass(row.agent) && !row.ladderDone) {
          const first = Array.isArray(output?.parts)
            ? output.parts.find((part) => part?.type === 'text' && typeof part.text === 'string')
            : null;
          if (first) {
            first.text = `${LADDER_CARD}\n\n${first.text}`;
            row.ladderDone = true;
          }
        }
        const nudge = nudgeFor(row);
        if (nudge) queueNote(row, nudge);
        // Notes ride on the user turn, at the tail. A note in the system prompt
        // rewrites the prefix and forfeits the cache for the whole context.
        const tail = [...(pickup ? [pickup] : []), ...takeNotes(row)];
        if (!appendToUserText(output, tail)) {
          if (pickup) row.pickupText = pickup;
          for (const note of tail.slice(pickup ? 1 : 0)) queueNote(row, note);
        }
      } catch { /* fail open */ }
    },
    'experimental.chat.system.transform': async (input, output) => {
      try {
        const row = record(input?.sessionID);
        if (!row || !Array.isArray(output?.system)) return;
        // The host rebuilds the system prompt on every model call and keeps
        // nothing a plugin added. The cards go in on every call, byte-identical,
        // so the lead keeps its guidance and the prefix stays cacheable.
        const push = (card) => { if (card && !output.system.includes(card)) output.system.push(card); };
        row.pickupText ??= pickupLine(row);
        push(row.pickupText);
        if (!isSubagent(row)) {
          push(ASSESS_CARD);
          push(TASK_ROUTE);
          if (on('CODE_OPS_TIER_ROUTING') || on('CODE_OPS_EFFORT_ROUTING')) push(routingCard(byTier, profile, chooserFallbacks));
        }
        if (on('CODE_OPS_LADDER_CARD') && implementerClass(row.agent) && (!row.ladderDone || row.ladderViaSystem)) {
          push(LADDER_CARD);
          row.ladderDone = true;
          row.ladderViaSystem = true;
        }
      } catch { /* fail open */ }
    },
    'tool.execute.before': async (input, output) => {
      try {
        const row = record(input?.sessionID);
        if (!row) return;
        const tool = typeof input?.tool === 'string' ? input.tool : '';
        row.toolCalls[tool] = (row.toolCalls[tool] || 0) + 1;
        row.lastTs = Date.now();
        if (typeof input?.callID === 'string' && output?.args && typeof output.args === 'object'
          && (NOTICE_TOOL.test(tool) || SHELL_TOOL.test(tool))) {
          if (readArgs.size >= 64) readArgs.delete(readArgs.keys().next().value);
          readArgs.set(input.callID, output.args);
        }
        // The model loads a skill through the host's `skill` tool. Loading the
        // handoff skill is the assessment that unlocks the context ceiling.
        if (tool.toLowerCase() === 'skill' && output?.args && typeof output.args === 'object'
          && Object.values(output.args).some((v) => typeof v === 'string' && HANDOFF_RE.test(v))) {
          row.handoffInvoked = true;
          recordAssessment(row);
        }
        if (DISPATCH_TOOLS.has(tool) && output?.args && typeof output.args === 'object') {
          const args = output.args;
          const key = ['subagent_type', 'agent', 'subagentType', 'name'].find((k) => typeof args[k] === 'string' && args[k].trim());
          const type = key ? args[key].trim() : '';
          const notes = [];
          let target = type;
          let routing = null;
          if (key && suiteAgent(type) && on('CODE_OPS_TIER_ROUTING')) {
            const brief = dispatchPrompt(args);
            const tier = directive(brief, 'Tier', [...ROUTE_TIERS, 'lead']);
            const effort = effortDirective(brief);
            if (tier.raw && !tier.value) notes.push(`Tier "${tier.raw}" is not light, mid, strong, premium, frontier, or lead; the agent's own binding runs.`);
            if (effort.raw && !effort.value) notes.push(`Effort "${effort.raw}" is not low, medium, or high; the default for the role runs.`);
            if (effort.note) notes.push(effort.note);
            const routed = routeTier(type, tier.value, clones);
            if (routed.note) notes.push(routed.note);
            target = routed.agent;
            routing = { tier, effort };
          }
          // The live list, the profile, the Models settings, and the provider switches
          // decide the bound model, whatever the routing switch says.
          const snapshot = await refreshLive();
          const verdict = await assertDispatchModel({
            agent: target,
            bound: agentModels[target],
            lead: row.model ?? undefined,
            live: snapshot,
            switches: snapshot?.switches,
            profile: snapshot?.profile,
          });
          if (verdict.note) notes.push(verdict.note);
          if (target !== type) args[key] = target;
          if (routing) routingLog({ kind: 'tier', from: type, to: target, tier: routing.tier.raw, effort: routing.effort.raw, model: agentModels[target] ?? 'inherit' });
          if (notes.length) queueNote(row, `Routing: ${notes.join(' ')}`);
        }
        if (!on('CODE_OPS_DISPATCH_GUARD')) return;
        if (!row.parentID && !row.parentChecked && client?.session?.get) {
          row.parentChecked = true;
          try {
            const res = await client.session.get({ path: { id: row.id } });
            const info = res?.data ?? res;
            if (typeof info?.parentID === 'string' && info.parentID) row.parentID = info.parentID;
          } catch { /* fail open */ }
        }
        if (on('CODE_OPS_LEGACY_PATHS') && EDIT_TOOL.test(tool)) {
          const denial = (await hubLib())?.legacyDenial(row.cwd, output?.args);
          if (denial && hardStop()) {
            // A denied call still counts, so a subagent that keeps retrying it meets the round stop.
            if (isSubagent(row)) try { countRound(counterPath(row.cwd, row.id)); } catch { /* fail open */ }
            throw new Error(denial);
          }
          queueNote(row, denial);
        }
        const budget = roundBudget();
        if (!isSubagent(row) && DISPATCH_TOOLS.has(tool)) {
          const args = output?.args;
          const type = dispatchType(args);
          const leaf = leafName(type);
          const wide = !type || WIDE_TYPES.has(leaf) || WIDE_TYPES.has(type.toLowerCase()) || !suiteAgent(type);
          if (wide) {
            throw new Error(
              `Dispatch guard: ${type || 'an unnamed type'} is not a suite subagent. Dispatch code-ops-suite-implementer, code-ops-suite-explorer, code-ops-suite-reviewer, rigor-tracer, rigor-verifier, privacy-opsec-suite-explorer, privacy-opsec-suite-privacy-reviewer, researcher-claim-checker, or researcher-gatherer.`,
            );
          }
          const ceiling = contextCeiling(profile, row);
          const band = gateBand(row.contextAtEnd, ceiling);
          if (band >= 1 && assessedBand(row) < band) {
            const approx = Math.round(row.contextAtEnd / 10_000) * 10_000;
            const gate = `Dispatch guard: this session holds about ${approx.toLocaleString('en-US')} tokens, past the ${ceiling.toLocaleString('en-US')}-token context ceiling. Run /code-ops-suite-handoff assess to choose CONTINUE, COMPACT, or HANDOFF before dispatching new work. The assessment unlocks dispatch until the next ${THRESHOLD.toLocaleString('en-US')}-token band.`;
            if (hardStop()) throw new Error(gate);
            queueNote(row, gate);
          }
          const clauses = [];
          const model = dispatchModel(args);
          if (model !== undefined && model !== null && model !== '') {
            clauses.push('A model override replaces the agent\'s declared tier; verify task rationale and tier floor.');
          }
          if (!/round budget/i.test(dispatchPrompt(args))) {
            clauses.push(`No Round budget in the brief; the guard warns at ${budget} rounds, stops at ${stopCall(budget)}.`);
          }
          if (clauses.length) queueNote(row, `Dispatch guard: ${clauses.join(' ')}`);
          return;
        }
        if (!isSubagent(row)) return;
        let used;
        try { used = countRound(counterPath(row.cwd, row.id)); } catch { return; }
        if (hardStop() && used >= stopCall(budget)) {
          throw new Error(
            `Dispatch guard: ${used} tool rounds used, the hard stop at ${STOP_MULTIPLE} times the ${budget}-round budget, rounded down. Return your report now: what is done with file:line evidence, what remains, the exact next action, and any uncommitted state.`,
          );
        }
        if (used === budget || (used > budget && (used - budget) % WARN_EVERY === 0)) {
          queueNote(
            row,
            `Dispatch guard: ${used} tool rounds used against a ${budget}-round budget. Checkpoint to your report now, even if your brief names a larger budget: what is done with file:line evidence, what remains, and the exact next action. ${hardStop() ? `If the unit can finish before call ${stopCall(budget)}, finish it` : 'If the unit is close to done, finish it'} and keep the checkpoint current. Otherwise stop at the next consistent state and return, so the lead continues this unit in a fresh operative.`,
          );
        }
      } catch (error) {
        if (error instanceof Error && /^(?:Dispatch guard|Legacy path guard):/.test(error.message)) throw error;
      }
    },
    'tool.execute.after': async (input, output) => {
      try {
        const row = record(input?.sessionID);
        if (!row) return;
        const seen = typeof input?.tool === 'string' && on('CODE_OPS_READ_NOTICE') && (NOTICE_TOOL.test(input.tool) || SHELL_TOOL.test(input.tool));
        if (seen) {
          const args = input.args ?? readArgs.get(input.callID);
          readArgs.delete(input.callID);
          const lib = args && typeof args === 'object' ? await hubLib() : null;
          for (const line of lib?.readNotices(row.cwd, args, SHELL_TOOL.test(input.tool)) ?? []) queueNote(row, line);
        }
        const text = typeof output?.output === 'string' ? output.output : '';
        row.toolResultChars += text.length;
        const tool = typeof input?.tool === 'string' ? input.tool : '';
        queueNote(row, inlineNote(row, tool, text.length));
        // A long run on one prompt never reaches chat.message again, so the
        // context band is checked here too.
        queueNote(row, nudgeFor(row));
        const notes = takeNotes(row);
        if (notes.length && typeof output.output === 'string') {
          output.output = `${output.output}\n${notes.join('\n')}`;
        } else {
          for (const note of notes) queueNote(row, note);
        }
      } catch { /* fail open */ }
    },
    event: async ({ event }) => {
      if (!chooserRefreshed) {
        // Any event means the host finished startup. Not awaited: discovery must
        // never hold up the host.
        chooserRefreshed = true;
        const shown = [chooserWarning, ...chooserFallbacks].filter(Boolean).map((note) => (note.startsWith('code-ops:') ? note : `code-ops: ${note}`)).join(' ');
        if (shown) {
          Promise.resolve()
            .then(() => client?.tui?.showToast?.({ body: { message: shown, variant: 'warning' } }))
            .catch(() => { /* fail open */ });
        }
        refreshLive().then((result) => {
          if (!result?.changed || process.env.CODE_OPS_OPENCODE_MODELS) return;
          return client?.tui?.showToast?.({
            body: { message: 'code-ops: host model list changed. Restart OpenCode to rebind suite agents.', variant: 'info' },
          });
        }).catch(() => { /* fail open */ });
      }
      try {
        const type = event?.type;
        const props = event?.properties ?? {};
        if (type === 'session.created' || type === 'session.updated') {
          rememberParent(props.info);
          return;
        }
        if (type === 'message.updated') {
          const info = props.info;
          if (!info || info.role !== 'assistant') return;
          const row = record(info.sessionID);
          if (!row) return;
          const key = info.id ?? `at-${info.time?.created ?? row.messages.size}`;
          const previous = row.messages.get(key);
          const model = info.providerID && info.modelID ? `${info.providerID}/${info.modelID}` : previous?.model ?? null;
          if (model) row.models.add(row.model = model);
          row.messages.set(key, { model, tokens: info.tokens, cost: Number(info.cost) > 0 ? Number(info.cost) : 0 });
          const size = contextSize(info.tokens);
          if (typeof size === 'number') row.contextAtEnd = size;
          if (typeof info.time?.created === 'number') {
            row.firstTs = Math.min(row.firstTs, info.time.created);
            row.lastTs = Math.max(row.lastTs, info.time.completed ?? info.time.created);
          }
          return;
        }
        if (type === 'session.idle' || type === 'session.deleted') {
          const id = props.sessionID ?? props.info?.id;
          const row = record(id);
          if (row) {
            mergeChildReceipt(row);
            writeCostRow(row, type === 'session.deleted' ? 'deleted' : 'idle');
            writeReceipt(row, type === 'session.deleted' ? 'deleted' : 'idle');
          }
        }
      } catch { /* fail open */ }
    },
    'experimental.session.compacting': async (input, output) => {
      try {
        if (!Array.isArray(output?.context)) return;
        output.context.push(ASSESS_CARD);
        output.context.push(COMPACT_CHECKPOINT);
        const row = record(input?.sessionID);
        if (row) {
          const [pending] = pendingHandoffs(row.cwd);
          if (pending) output.context.push(`Named durable artifact: ${pending.path} (written ${pending.written}). Point at it; do not restate it.`);
          const push = compactionPush(row.cwd, row.id);
          if (push) output.context.push(push);
        }
      } catch { /* fail open */ }
    },
  };
};

// WHY one export: OpenCode calls every export of a plugin module as a plugin
// factory. A helper exported beside the factory runs with the plugin input and
// its return value lands in the host's hook list. The proof reaches helpers here.
CodeOpsLifecycle.internals = {
  enabledModels,
  selectionRevision,
  listChooserModels,
  refreshChooserCache,
  classifyChooserModel,
  pickChooserModel,
  pickPremiumModel,
  buildChooserLadder,
  baseAgent,
  routeTier,
  resolveEffort,
  pickVariant,
  pendingHandoffs,
};
