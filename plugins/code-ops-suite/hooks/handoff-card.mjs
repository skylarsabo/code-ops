#!/usr/bin/env node
// UserPromptSubmit hook: reminds the operator and the lead to checkpoint as a session's resident
// context nears host auto-compaction. On Claude and Codex the card fires twice per arm, at 60
// percent and at 80 percent of the auto-compaction window, and the relief is host
// auto-compaction. On Grok it fires once the context crosses 150,000 tokens, and again every
// further 150,000-token band; the relief there is the host compact near 184,000 tokens, before
// the 200,000-token price line. It is not a host limit or a cost claim.
// The Grok threshold moved from 200k to 150k on 2026-09-18, when a transcript audit found 71% of
// lead input-side tokens spent above 200k. The exact value stays SPECULATIVE until session
// receipts calibrate it. See the "Handoff card" pre-registration in MEASUREMENTS.md.
//
// The message escalates with the band. On Claude and Codex the second stage asks the lead to
// write the final checkpoint now. On Grok a higher band says to start a new session pointed at the
// newest compaction segment. The marker proves only that this hook wrote earlier advice, not that a
// host displayed it or a boundary was available.
//
// ON BY DEFAULT, OFF PER REPOSITORY OR USER. The hook does nothing when `CODE_OPS_HANDOFF_CARD`
// is `off`, `0`, or `false` (case-insensitive) in its environment, which the `env` block of a
// `.claude/settings.json` sets at user or repository scope; rendered hosts use their documented
// process environment. The Grok 150,000-token threshold is fixed by design, not tunable. The
// Claude and Codex stages move with the window (see ONCE PER CROSSING).
//
// CEILING SENTENCE. When the nudge fires at or above the dispatch guard's context ceiling
// (`contextCeiling` in scripts/transcript-lib.mjs: 200,000 on Grok, off elsewhere by default,
// set or disabled by `CODE_OPS_CONTEXT_CEILING`), the message gains one sentence saying new
// dispatches are gated. On Grok it names /compact or the handoff assessment. Elsewhere it names
// the assessment and the host compaction, never /compact. That variable changes only this
// sentence, never the stages or bands.
//
// METRIC. The context size is the last assistant turn's usage record: input plus cache-read
// plus cache-creation tokens, read from only the last 256 KiB of the transcript the payload
// names, never the whole file, so the hook stays inside a tens-of-milliseconds budget
// regardless of transcript size. `residentContext` (scripts/transcript-lib.mjs) owns that
// bounded tail read and the per-host usage parsing, shared with hooks/dispatch-guard.mjs;
// `handoffMarkerPath` there owns the storage-path convention.
//
// ONCE PER CROSSING. A small per-session marker under `<host home>/code-ops/handoff/<project
// slug>/<session id>.json` remembers the highest band already nudged. On Grok
// `band = floor(context / 150000)`. On Claude and Codex the band is the stage: 0 below 60
// percent of the window W, 1 from 0.60 W, and 2 from 0.80 W. W is `CODE_OPS_COMPACT_WINDOW`
// when it is a positive integer; else on Claude `CLAUDE_CODE_AUTO_COMPACT_WINDOW` when it is a
// positive safe integer; else 200,000. The hook nudges again only when the band goes up, so a
// jump straight past 0.80 W shows stage 2 only. It re-arms (band 0) once context falls back
// under the first threshold (150,000 tokens on Grok, 0.60 W elsewhere), which a compaction
// typically causes. Marker `peak` keeps the highest band for the session receipt.
//
// HOST COVERAGE. Claude and Codex both document `UserPromptSubmit` with `session_id` on stdin;
// every other hook this plugin ships also reads `transcript_path` there, but Codex's own hook
// reference does not list it as an event-specific field for this event, so a Codex payload that
// omits it degrades silently to no nudge, exactly like a missing transcript file. Grok discards
// UserPromptSubmit stdout, so on that host the same script runs at PostToolUse and emits
// `additionalContext`, which the model reads beside the tool result. Usage comes from the
// session `updates.jsonl` (the payload's transcript path, its `chat_history.jsonl` sibling, or
// `~/.grok/sessions/<encoded cwd>/<session id>/updates.jsonl`). Resident context there is the
// `contextTokensUsed` in `signals.json`, else the last snapshot's `inputTokens`.
// That path covers the TUI, headless `grok -p`, and the ACP agent (`grok agent`). A turn with
// no tool call never fires it, so the instruction files still tell the lead to checkpoint
// before the host compact near 184,000 tokens. OpenCode has no transcript callback; its lifecycle plugin
// carries the note instead.
//
// COMPACTION IS THE DEFAULT RELIEF (DEC-73). On Claude and Codex, routine context relief is host
// auto-compaction, never a handoff, and the card asks for a checkpoint, not an assessment. No
// Claude or Codex card asks anyone to run /compact. Stage 1 (early checkpoint, from 60 percent of
// the window) says compaction is near and is the relief, and to keep TASKS.md current and append
// the four tagged RUN_LOG.md lines the compaction snapshot reads: `Decision:`, `Grant:`,
// `In flight:`, and `Next:` (CHECKPOINT_TAGS). Stage 2 (final checkpoint before auto-compaction,
// from 80 percent) says to finish or park the step in flight and write those lines now. The
// PreCompact snapshot carries them on Claude; on Codex, where PreCompact does not fire, the card
// says to run `co snapshot`. No card says to hand off on a token count (DEC-76). The hook has no
// Codex signal, so Claude is `CLAUDECODE=1` or `CLAUDE_PROJECT_DIR` set and any other non-Grok
// host reads as Codex. Claude Code compacts itself near the size in
// `CLAUDE_CODE_AUTO_COMPACT_WINDOW`; on Claude with that variable unset, the card adds one line
// naming it and the 200,000-token window it assumes. Codex gets no line.
//
// PRICE LINE, GROK ONLY. The host compacts near 184,000 tokens, 72 percent of the 256,000-token
// window. Band 1 under the price line checkpoints and waits for that compact. It does not ask
// the operator to type /compact. The card fires once more when context first reaches
// `HANDOFF_POINT` (200,000, where the price doubles). That card means the host compact did not
// run, and it asks the operator to run /compact. A session that already compacted is told to
// start a new session pointed at the newest compaction segment. The hook writes
// COMPACT_SNAPSHOT.md and, on the next tool result after compaction, names that segment.
// When no operator prompt arrived since the last card of this arm, the session runs
// autonomously, and the card says to checkpoint and stop new work so the operator can run
// /compact. It does not say to write a handoff for the token count. A typed prompt past the
// line is blocked until /compact, a handoff command, or a live Continue-until bound. Those
// commands, and a Grok PreCompact, record the ceiling assessment. A Grok compact also admits the next blocked
// prompt, which records the band that prompt sits in. The marker counts prompts: each
// UserPromptSubmit that shows no card adds
// one, and each shown card resets the count. Claude and Codex have no price line. Their card
// fires on an operator prompt, so the hook cannot see an autonomous run there.
//
// CONTINUE-UNTIL, GROK ONLY. The session record (`sessionRecordPath` in transcript-lib.mjs) names
// the run folder. When the last 64 KiB of its RUN_LOG.md end in a `Continue-until: <N> tokens` or
// `Continue-until: <N> turns` line, the card stays quiet until the bound passes, then fires
// once more. Tokens compare with resident context; a turn is one tool call. Calls are counted
// from the first call that saw the line. The line's
// byte offset keys the bound, so a passed bound never suppresses again. A malformed latest line
// sets no bound, and a missing record or log reads as no bound. Claude and Codex ignore the line.
//
// CHANGE FEED (C3, DEC-66 of the program-state design). The same process carries the change
// feed, so no hook process is added. On PostToolUse of a Bash `git push` or `gh pr merge` it
// records an event through scripts/change-feed.mjs, and on every UserPromptSubmit and
// PostToolUse it appends one line per new event from another session that intersects this
// session's branch or edits. The lines join the card's `additionalContext`, or stand alone when
// no card fires; the card's own text, bands, and `systemMessage` never change. Grok delivers at
// PostToolUse only, because it discards UserPromptSubmit output. `CODE_OPS_FEED` and
// `CODE_OPS_PEER_GUARD` turn the feed off (rationale in scripts/change-feed.mjs);
// `CODE_OPS_HANDOFF_CARD=off` silences the card and leaves the feed on. A push event reads the range, branch,
// and commit from the push summary in the tool result and runs one `git diff` for the paths; a
// summary it cannot read falls back to up to three git calls. Nothing else spawns.
//
// HISTORY READ NOTICE (W8 of the program-state design). The same process, so no hook process is
// added. On PostToolUse of Read, Grep, or a shell tool, `readNotices` in
// scripts/legacy-paths-lib.mjs, imported lazily and only for those tools, extracts the opened
// path from the tool input (a shell tool: any record path the command text names). When it is
// a decision or amendment record that `<hub>/98 System/Records/state.json` lists as amended,
// superseded, or historical, one line joins the `additionalContext`, naming the status, the
// records that replace it (those sharing its decision key), and the register path. A path it
// cannot extract gets nothing, and the register and the AGENTS.md pointer remain the backstop.
// Read tool names: Claude `Read` and `Grep`, Grok `read_file` and `grep` (names from the Grok
// tool-name aliases in its hooks guide; the read tool's input field is UNVERIFIED, so the
// extractor tries the common keys), OpenCode `read` and `grep`, and Codex's shell tool. The
// notice is independent of the card and the feed: `CODE_OPS_READ_NOTICE` takes `off`, `0`, or
// `false`, and neither of those switches silences it.
//
// FAIL-OPEN on every path: bad JSON, a missing or unreadable transcript, a transcript whose
// tail window carries no assistant usage, a missing or failing feed library, or any thrown
// error exits 0 with no output. The hook never blocks a prompt (never exits 2).

import { closeSync, fstatSync, mkdirSync, openSync, readFileSync, readSync, writeFileSync, writeSync } from 'node:fs';
import { join, dirname, resolve } from 'node:path';
import { homedir } from 'node:os';
import { fileURLToPath, pathToFileURL } from 'node:url';

const THRESHOLD = 150_000;
const HANDOFF_POINT = 200_000; // Grok only; Claude and Codex compact instead (DEC-73)
const DEFAULT_WINDOW = 200_000; // Claude and Codex auto-compaction window when none is set
const STAGE_EARLY = 60; // percent of the window for the early checkpoint
const STAGE_FINAL = 80; // percent of the window for the final checkpoint
const RUN_LOG_TAIL =64 * 1024;
const HANDOFF_COMMAND = /code-ops-suite[:-]handoff/;
const BOUND_LINE = /^[ \t>*-]*Continue-until:[ \t]*(.*?)[ \t]*$/gm;
const BOUND_VALUE = /^(\d{1,3}(?:,\d{3})+|\d+)\s+(tokens|turns)$/i;
// The four RUN_LOG.md tags the compaction snapshot reads (CARRIED_FIELDS in compact-snapshot.mjs).
const CHECKPOINT_TAGS = 'append tagged lines to RUN_LOG.md: `Decision:` (id, choice, rejected options), `Grant:` (operator authority, verbatim), `In flight:` (file:line, done or partial), and `Next:` (the step in flight and its next command)';

// The marker body. `band` is the live band, which a re-arm resets to 0; `handoffPeakBand`
// (transcript-lib.mjs) reads `peak`, the highest band the session ever reached. `point` and
// `fired` record the handoff-point card and any shown card of this arm, `prompts` counts
// operator prompts since the last shown card, and `until` tracks the Continue-until bound.
function readMarker(path) {
  let m = {};
  try { m = JSON.parse(readFileSync(path, 'utf8')) || {}; } catch { /* missing or malformed */ }
  const until = m.until && typeof m.until.key === 'string'
    ? { key: m.until.key, turns: Math.max(0, Number(m.until.turns) || 0), done: m.until.done === true } : null;
  return {
    band: Math.max(0, Number(m.band) || 0), point: m.point === true, fired: m.fired === true,
    prompts: Math.max(0, Number(m.prompts) || 0), until,
  };
}

// `peak` only ever rises, so a session that compacted back under the threshold still tells the
// receipt it was nudged. Evidence: the handoff-card row in MEASUREMENTS.md.
function writeMarker(path, state, peak) {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, JSON.stringify({ v: 1, ...state, peak: Math.max(peak, state.band), ts: new Date().toISOString() }));
}

// The auto-compaction window the Claude and Codex stages measure against: on Claude the host's
// own `CLAUDE_CODE_AUTO_COMPACT_WINDOW`, on any non-Grok host `CODE_OPS_COMPACT_WINDOW` first,
// else 200,000. Only a positive safe integer counts; anything else falls through.
function compactWindow(claude) {
  const positive = (v) => { const n = /^\d+$/.test(v ?? '') ? Number(v) : 0; return Number.isSafeInteger(n) && n > 0 ? n : null; };
  return positive(process.env.CODE_OPS_COMPACT_WINDOW) ?? (claude ? positive(process.env.CLAUDE_CODE_AUTO_COMPACT_WINDOW) : null) ?? DEFAULT_WINDOW;
}

// Stage 0 below 60 percent of the window, 1 from 60 percent, 2 from 80 percent.
function checkpointStage(context, window) {
  return context * 100 >= STAGE_FINAL * window ? 2 : context * 100 >= STAGE_EARLY * window ? 1 : 0;
}

// The latest `Continue-until:` line of the run's RUN_LOG.md, read from a bounded tail as latin1
// so a string index is a byte offset. Returns `{ key, kind, n }`, or null for no record, no log,
// no line, or a malformed latest line.
function continueBound(cwd, sessionId, sessionRecordPath) {
  let runDir;
  try { runDir = JSON.parse(readFileSync(sessionRecordPath(cwd, sessionId, homedir()), 'utf8'))?.runDir; } catch { return null; }
  if (typeof runDir !== 'string' || !runDir) return null;
  let fd;
  try {
    fd = openSync(join(resolve(cwd, runDir), 'RUN_LOG.md'), 'r');
    const size = fstatSync(fd).size;
    const start = Math.max(0, size - RUN_LOG_TAIL);
    const buf = Buffer.alloc(size - start);
    readSync(fd, buf, 0, buf.length, start);
    let text = buf.toString('latin1');
    let skip = 0;
    // A window that starts mid-line drops the fragment, so a line tail never parses as a bound.
    if (start > 0) { skip = text.indexOf('\n') + 1; if (skip === 0) return null; text = text.slice(skip); }
    let last = null;
    for (const m of text.matchAll(BOUND_LINE)) last = m;
    if (!last) return null;
    const value = BOUND_VALUE.exec(last[1]);
    if (!value) return null;
    const n = Number(value[1].replace(/,/g, ''));
    if (!Number.isSafeInteger(n) || n <= 0) return null;
    return { key: `${start + skip + last.index}:${last[1]}`, kind: value[2].toLowerCase(), n };
  } catch { return null; } finally { if (fd !== undefined) try { closeSync(fd); } catch { /* fail open */ } }
}

// Opens every added context, as in dispatch-guard.mjs. The operator-facing `systemMessage` omits it.
const INTRO = 'This session received the following from the code-ops plugin while you were working.';
const off = (name) => /^(off|0|false)$/i.test(process.env[name] ?? '');
const scriptsDir = join(dirname(fileURLToPath(import.meta.url)), '..', 'scripts');
const commandOf = (payload) => {
  const input = payload?.tool_input ?? payload?.toolInput ?? payload?.input;
  return typeof input?.command === 'string' ? input.command : typeof input?.cmd === 'string' ? input.cmd : '';
};
const SHELL_TOOLS = new Set(['bash', 'shell', 'run_terminal_command', 'exec_command']);
const isShellTool = (payload) => SHELL_TOOLS.has(String(payload?.tool_name ?? payload?.toolName ?? payload?.tool?.name ?? '').toLowerCase().split('.').at(-1));

// The change feed step: records this session's own push or merge, then returns the lines other
// sessions' events earn. Returns [] on any failure or when the feed is off.
async function feedLines(payload, sessionId, cwd, event) {
  try {
    const feed = await import(pathToFileURL(join(scriptsDir, 'change-feed.mjs')).href);
    const home = process.env.CODE_OPS_HOME || homedir();
    if (event === 'PostToolUse' && isShellTool(payload)) {
      const kind = feed.commandKind(commandOf(payload));
      const response = payload.tool_response ?? payload.toolResponse ?? payload.tool_output;
      if (kind && !feed.moveFailed(response)) await feed.recordMove(cwd, sessionId, kind, home, response);
    }
    return await feed.deliver(cwd, sessionId, home);
  } catch { return []; }
}

const READ_TOOLS = new Set(['read', 'read_file', 'grep']);
const toolLeaf = (payload) => String(payload?.tool_name ?? payload?.toolName ?? payload?.tool?.name ?? '').toLowerCase().split('.').at(-1);

// The history read notice lines for a Read, Grep, or shell call. Any failure is no line.
async function noticeLines(payload, cwd) {
  const shell = isShellTool(payload);
  if (!shell && !READ_TOOLS.has(toolLeaf(payload))) return [];
  try {
    const lib = await import(pathToFileURL(join(scriptsDir, 'legacy-paths-lib.mjs')).href);
    return lib.readNotices(cwd, payload.tool_input ?? payload.toolInput ?? payload.input, shell);
  } catch { return []; }
}

const PROMPT_KEYS = ['prompt', 'userPrompt', 'user_prompt', 'message'];
const COMPACT_PROMPT = /(^|\s)\/compact\b/i;
const promptText = (payload) => {
  for (const key of PROMPT_KEYS) if (typeof payload?.[key] === 'string') return payload[key];
  return null;
};

// A typed prompt past the price line is blocked. /compact and a handoff command still pass,
// and each records the ceiling assessment. A recorded assessment for this ceiling band lets
// later prompts through. The next 150,000-token band blocks again. An open Continue-until
// bound passes too. A missing prompt field fails open.
async function grokPriceBlock(payload, sessionId, cwd) {
  const prompt = promptText(payload);
  if (prompt === null) return null;
  const libPath = join(dirname(fileURLToPath(import.meta.url)), '..', 'scripts', 'transcript-lib.mjs');
  const {
    residentContext, contextCeiling, ceilingBand, ceilingAssessmentBand, recordCeilingAssessment, takeCompactAdmission, sessionRecordPath,
  } = await import(pathToFileURL(libPath).href);
  const home = homedir();
  const context = residentContext(payload, { grok: true, home });
  const ceiling = contextCeiling();
  if (HANDOFF_COMMAND.test(prompt) || COMPACT_PROMPT.test(prompt)) {
    if (typeof context === 'number') {
      try { recordCeilingAssessment(cwd, sessionId, context, ceiling, home); } catch { /* fail open */ }
    }
    return null;
  }
  if (/continue-until\s*:/i.test(prompt)) return null;
  if (typeof context !== 'number' || context < HANDOFF_POINT) return null;
  const bound = continueBound(cwd, sessionId, sessionRecordPath);
  if (bound?.kind === 'turns') return null;
  if (bound?.kind === 'tokens' && context < bound.n) return null;
  if (ceiling !== null && ceilingAssessmentBand(cwd, sessionId, home) >= ceilingBand(context, ceiling)) return null;
  if (takeCompactAdmission(cwd, sessionId, context, ceiling, home)) return null;
  return {
    decision: 'block',
    reason: 'This session is past 200,000 tokens, where Grok bills double. Run /compact. The host compact did not run. Then read the newest compaction segment. A handoff is for new work or a failed compact.',
  };
}

async function main() {
  const cardOn = !off('CODE_OPS_HANDOFF_CARD');
  const feedOn = !off('CODE_OPS_FEED') && !off('CODE_OPS_PEER_GUARD');
  const noticeOn = !off('CODE_OPS_READ_NOTICE');
  if (!cardOn && !feedOn && !noticeOn) return;
  let raw = '';
  try { raw = readFileSync(0, 'utf8'); } catch { return; }
  let payload;
  try { payload = JSON.parse(raw.replace(/^﻿/, '')); } catch { return; }
  const grok = Boolean(process.env.GROK_PLUGIN_ROOT);
  const event = payload?.hook_event_name;
  // Grok discards UserPromptSubmit output, so that call only records the operator prompt.
  const promptOnly = grok && event === 'UserPromptSubmit';
  if (grok) {
    if (event !== 'PostToolUse' && !promptOnly) return;
  } else if (event && event !== 'UserPromptSubmit' && event !== 'PostToolUse') return;
  const sessionId = payload?.session_id ?? payload?.sessionId;
  if (typeof sessionId !== 'string' || !sessionId) return;
  const cwd = typeof payload.cwd === 'string' && payload.cwd ? payload.cwd : process.cwd();

  // Off Grok the card runs on prompts only; a PostToolUse call there carries the feed alone.
  const message = cardOn && (grok || event !== 'PostToolUse') ? await card(payload, sessionId, cwd, grok, promptOnly).catch(() => null) : null;
  if (promptOnly) {
    const blocked = await grokPriceBlock(payload, sessionId, cwd).catch(() => null);
    if (blocked) {
      writeSync(1, `${JSON.stringify(blocked)}\n`);
      return;
    }
  }
  const feed = feedOn && !promptOnly ? await feedLines(payload, sessionId, cwd, event) : [];
  const notice = noticeOn && event === 'PostToolUse' ? await noticeLines(payload, cwd) : [];
  const lines = [...notice, ...feed];
  if (!message && !lines.length) return;
  const context = [INTRO, message, ...lines].filter(Boolean).join('\n');
  const body = grok || event === 'PostToolUse'
    ? { hookSpecificOutput: { hookEventName: 'PostToolUse', additionalContext: context } }
    : {
      ...(message ? { systemMessage: message } : {}),
      hookSpecificOutput: { hookEventName: 'UserPromptSubmit', additionalContext: context },
    };
  writeSync(1, `${JSON.stringify(body)}\n`);
}

// The line delivered once after a Grok compact. The segment file is the host record.
// The suite snapshot stays on disk and is not what this line names.
function grokRestoreLine(state) {
  if (state.segment) {
    const once = state.count >= 1
      ? ' This session has compacted once. A later climb toward 184,000 tokens is a new session pointed at that segment.'
      : '';
    return `Read ${state.segment} before trusting the host summary. It holds the earlier work.${once}`;
  }
  if (state.count >= 1) {
    return 'Read the newest segment_*.md in this session\'s compaction folder before trusting the host summary. It holds the earlier work. This session has compacted once. A later climb toward 184,000 tokens is a new session pointed at that segment.';
  }
  return 'After the host compact, read the newest segment_*.md in this session\'s compaction folder before trusting the host summary.';
}

// The context card. Returns its message when one is due, else null; writes only the marker.
async function card(payload, sessionId, cwd, grok, promptOnly) {
  const libPath = join(dirname(fileURLToPath(import.meta.url)), '..', 'scripts', 'transcript-lib.mjs');
  const { residentContext, contextCeiling, handoffMarkerPath, handoffPeakBand, recordCeilingAssessment, sessionRecordPath, grokCompactState } = await import(pathToFileURL(libPath).href);
  const marker = handoffMarkerPath(cwd, sessionId, homedir());
  if (promptOnly) {
    const state = readMarker(marker);
    if (state.fired) writeMarker(marker, { ...state, prompts: state.prompts + 1 }, handoffPeakBand(marker));
    return null;
  }
  const context = residentContext(payload, { grok, home: homedir() });
  if (typeof context !== 'number') return null;
  const compactState = grok ? grokCompactState(payload, homedir()) : { count: 0, segment: null };

  // The hook has no Codex signal of its own (the usage parser in transcript-lib.mjs does not
  // report its host), so Claude is `CLAUDECODE=1` or `CLAUDE_PROJECT_DIR` and every other
  // non-Grok host reads as Codex.
  const claude = process.env.CLAUDECODE === '1' || Boolean(process.env.CLAUDE_PROJECT_DIR);
  const band = grok ? Math.floor(context / THRESHOLD) : checkpointStage(context, compactWindow(claude));
  // A typed handoff command expands without a Skill tool call, so the dispatch guard never sees
  // it. Recording it here unlocks the context-ceiling gate the same way.
  if (!grok && typeof payload.prompt === 'string' && HANDOFF_COMMAND.test(payload.prompt)) {
    try { recordCeilingAssessment(cwd, sessionId, context, contextCeiling(), homedir()); } catch { /* fail open */ }
  }
  const state = readMarker(marker);
  const peak = handoffPeakBand(marker);

  if (band === 0) {
    // Re-armed: context fell back under the threshold. The Continue-until state survives, so a
    // passed bound stays passed.
    if (state.band !== 0 || state.point || state.fired || state.prompts) {
      writeMarker(marker, { band: 0, point: false, fired: false, prompts: 0, until: state.until }, peak);
    }
    return null;
  }

  const pastPoint = grok && context >= HANDOFF_POINT;
  const bound = grok ? continueBound(cwd, sessionId, sessionRecordPath) : null;
  let until = state.until;
  if (bound && until?.key !== bound.key) until = { key: bound.key, turns: 0, done: false };
  const open = Boolean(bound) && !until.done;
  if (open) until = { ...until, turns: until.turns + 1 };
  const passed = open && (bound.kind === 'tokens' ? context >= bound.n : until.turns > bound.n);
  const due = band > state.band || (pastPoint && !state.point);
  const fire = open ? passed : due;
  if (fire && open) until = { ...until, done: true };
  // A held card still records its band and point, so it does not fire late once the bound passes
  // unless the bound itself passes.
  const next = {
    band: Math.max(band, state.band), point: state.point || pastPoint,
    fired: state.fired || fire, prompts: fire ? 0 : state.prompts + (grok ? 0 : 1), until,
  };
  writeMarker(marker, next, peak);
  if (!fire) {
    if (!grok || promptOnly) return null;
    try {
      const snapLib = await import(pathToFileURL(join(dirname(fileURLToPath(import.meta.url)), '..', 'scripts', 'compact-snapshot.mjs')).href);
      const pending = snapLib.takeCompactLine(marker);
      return pending ? grokRestoreLine(compactState) : null;
    } catch { return null; }
  }

  const approx = Math.round(context / 10_000) * 10_000;
  const held = `This session holds approximately ${approx.toLocaleString('en-US')} tokens of context. `;
  const after = open ? 'The Continue-until bound in the run log has passed. ' : '';
  // The dispatch guard gates Agent, Task, Workflow, and Grok's spawn_subagent dispatches at and
  // past the ceiling, so every host gets the sentence.
  const ceiling = contextCeiling();
  const gated = ceiling !== null && context >= ceiling
    ? (grok ? ' New dispatches are now gated until you run /compact or /code-ops-suite:handoff assess.'
      : ' New dispatches are now gated until you run /code-ops-suite:handoff assess or the host compacts.') : '';
  // Autonomous: an earlier card of this arm was shown and no operator prompt followed it. Only
  // Grok counts prompts apart from cards; elsewhere the call showing this card is itself a prompt.
  const autonomous = grok && pastPoint && state.fired && state.prompts === 0;
  const again = grok && compactState.count >= 1;
  let advice;
  if (!grok) {
    // Claude and Codex: host auto-compaction is the relief and the lead checkpoints; a token count
    // never selects a handoff and no card asks anyone to run /compact. `band` is the stage here.
    const setting = claude && !process.env.CLAUDE_CODE_AUTO_COMPACT_WINDOW
      ? ' CLAUDE_CODE_AUTO_COMPACT_WINDOW is unset, so this card assumes a 200,000-token window; set it (250000 recommended) in the env block of your Claude Code settings so the host compacts near that size.' : '';
    const snapshot = claude
      ? 'The PreCompact snapshot carries these lines, operator words, running work, and peers.'
      : 'Then run `co snapshot` to carry them, because the Codex PreCompact hook does not fire.';
    advice = band === 1
      ? `Early checkpoint: host auto-compaction is near and is the relief, so no handoff is needed. At the next safe boundary, keep TASKS.md current and ${CHECKPOINT_TAGS}.${setting}`
      : `Final checkpoint before auto-compaction. Finish or park the step in flight, then ${CHECKPOINT_TAGS} now. ${snapshot}${setting}`;
  } else if (autonomous) {
    advice = `This session is past the 200,000-token price line, and no operator prompt has arrived since the last card. At the next phase boundary, checkpoint and stop new work so the operator can run /compact. Do not write a handoff for the token count.`;
  } else if (band === 1 && pastPoint && again) {
    advice = 'This session is past the 200,000-token price line and has already compacted. Start a new session and point it at the newest compaction segment. Ask the operator to run /compact only when that session cannot be started.';
  } else if (band === 1 && pastPoint) {
    advice = 'This session is past the 200,000-token price line, where input is billed double. The host compact did not run. Finish the step in flight, checkpoint, and ask the operator to run /compact. Then read the newest compaction segment. Hand off only when a compact has failed or the next step is new work.';
  } else if (band === 1 && again) {
    advice = `This session already compacted once. Start a new session and point it at the newest compaction segment. Another compact summarizes a summary. Checkpoint first: keep TASKS.md current and ${CHECKPOINT_TAGS}.`;
  } else if (band === 1) {
    advice = `At the next safe boundary, checkpoint before the 200,000-token price line: keep TASKS.md current and ${CHECKPOINT_TAGS}. The host compacts near 184,000 tokens. After it, read the newest compaction segment before trusting the host summary. A token count does not select a handoff.`;
  } else if (again) {
    advice = 'Finish the step in flight and checkpoint. This session already compacted once. Start a new session and point it at the newest compaction segment. Ask the operator to run /compact only when that session cannot be started.';
  } else {
    advice = 'Finish the step in flight and checkpoint. Start a new session and point it at the newest compaction segment. Ask the operator to run /compact only when the host compact did not run. Hand off only when a compact has failed or the next step is new work.';
  }
  let restore = null;
  if (grok) {
    try {
      const snapLib = await import(pathToFileURL(join(dirname(fileURLToPath(import.meta.url)), '..', 'scripts', 'compact-snapshot.mjs')).href);
      const transcript = payload.transcript_path ?? payload.transcriptPath;
      const snap = snapLib.createSnapshot({ sessionId, transcriptPath: transcript, cwd, home: homedir() });
      if (snap?.path) snapLib.markCompactPending(marker, snap.path);
      const pending = snapLib.takeCompactLine(marker);
      if (pending && compactState.count >= 1) restore = grokRestoreLine(compactState);
    } catch { /* the compact advice still stands */ }
  }
  return held + after + advice + gated + (restore ? ` ${restore}` : '');
}

main().catch(() => { /* fail open */ });
