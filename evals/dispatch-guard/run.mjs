#!/usr/bin/env node
// Regression eval for plugins/code-ops-suite/hooks/dispatch-guard.mjs, the default-on
// PreToolUse backstop for the brief's Round budget and for two dispatch-level context leaks.
// It pins the contract the hook promises:
//   - a main-thread tool call that is not a dispatch is silent, whatever the tool;
//   - inside a subagent (`agent_id` present) the hook counts tool calls, stays silent under the
//     budget, warns exactly at the budget and at every further 20 rounds, and names both the
//     rounds used, the call the stop lands on, and the checkpoint-and-return instruction: start
//     no new edit, settle the partial one, and write done items, each dirty path marked complete
//     or partial, the exact next edit, and gates run to the Report path;
//   - at 1.5 times the budget, rounded down and at least one call past the budget, it denies
//     with a reason telling the operative to report now with that checkpoint (the old 2x call is
//     no longer the stop), and
//     `CODE_OPS_DISPATCH_GUARD=warn` lifts only that hard stop;
//   - concurrent subagents never share a counter, and `CODE_OPS_ROUND_BUDGET` overrides 40;
//   - the `Round budget:` line of the subagent's brief, the first line of its own transcript,
//     binds its counter (60 warns at 60 and 80 and stops at 90), clamps above 120 with one advisory,
//     falls back on zero or conflicting values with an advisory, and keeps the default without a
//     line or a readable transcript; later transcript text never moves the cached value, and a
//     controller binding outranks the brief;
//   - a dispatch (tool_name Agent, and legacy Task) with a wide-surface, context-inheriting, or
//     missing type is denied unless the brief carries a "Wide-surface reason:" line, and a
//     Workflow script is checked per agent() call (an untyped or wide-typed call denies even beside
//     a typed one, the denial names the failing count and the first call), a literal effort of
//     xhigh or max denies with no reason escape, an options variable is an advisory, a parse
//     surprise falls back to the script-wide test, and a mutant that reverts to it fails; a `model`
//     override (naming the agent's declared tier when a definition declares one) and a prompt
//     with no Round budget stay advisory clauses in the same output, and warn mode downgrades
//     every denial to an advisory;
//   - a dispatch to a suite agent (`<plugin>:<agent>` in any of the four plugins, resolved in the
//     repo layout and the installed cache layout) whose prompt lacks a field its `## Contract`
//     `Brief requires:` line lists is denied, warn mode downgrades it, and unknown, bare,
//     non-suite, and contract-less agents pass; the denial names the exact `co brief <type>`
//     command and opens with one `Label:` line per missing field, and with every field missing
//     those lines equal the template `co brief` prints;
//   - a malformed controller binding and an unavailable bound counter deny with the fix: report
//     now, then re-dispatch under a new agent id bound by the exact `register` command;
//   - a dispatch that names a narrow agent, no model, and a complete brief is silent;
//   - at and past the context ceiling (on by default on Grok only; elsewhere CODE_OPS_CONTEXT_CEILING turns it on, and
//     it overrides or disables it on Grok), a main-thread dispatch is denied until a handoff Skill call or the
//     `assessed` CLI verb records the current 150,000-token band, and the next band re-gates;
//   - an edit tool (Write, Edit, NotebookEdit, apply_patch, a camelCase search_replace) whose target
//     lies under a manifest `removed` legacy path is denied with the root and the FORWARDING.json
//     location; relocated roots, prefix siblings, outside paths, and every non-edit tool pass; the
//     off values of `CODE_OPS_LEGACY_PATHS` and the whole-hook switch silence it, `warn` makes it
//     advisory, a denied subagent call counts a round, and a corrupt, wrong-version, or absent
//     manifest fails open;
//   - a subagent shell call (not the main thread) that runs git checkout, switch, reset, restore,
//     clean, or stash (any subcommand but list or show) in any command segment is denied; read-only
//     git, echoed text, and other tools pass; `CODE_OPS_SUBAGENT_GIT` off values and the whole-hook
//     switch silence it, `warn` makes it advisory, and a denied call counts a round;
//   - the lead inline-streak guard (behaviour 10) counts main-thread hands-on calls per session,
//     warns at CODE_OPS_LEAD_STREAK (8) and every multiple, never counts a subagent, resets on a
//     dispatch or a new real user prompt in the transcript tail, ignores other tools, denies under
//     CODE_OPS_LEAD_GUARD=deny, and goes silent under its off values or the whole-hook switch;
//   - the off switch silences every branch, and bad JSON, another event name, empty stdin, and a
//     missing agent id all fail open with no output and exit 0.
//
//   node evals/dispatch-guard/run.mjs

import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdtempSync, rmSync, readFileSync, readdirSync, writeFileSync, mkdirSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { dirname, join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { repoIdentity } from '../../scripts/handoff-state.mjs';
import { tally } from '../harness.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, '..', '..');
const suite = join(root, 'plugins', 'code-ops-suite');
const hook = join(suite, 'hooks', 'dispatch-guard.mjs');
const rules = join(suite, 'hooks', 'brief-rules.mjs');
// The files a copied dispatch-guard.mjs imports beside it; a copy without them crashes at import and prints nothing,
// which every "stays open" and "allows" predicate would read as a pass.
const HOOK_SIBLINGS = ['agent-file.mjs', 'brief-rules.mjs'];
const copySiblings = (dir) => HOOK_SIBLINGS.forEach((name) => writeFileSync(join(dir, name), readFileSync(join(suite, 'hooks', name), 'utf8')));
// A mutant of the guard, or of brief-rules.mjs (inModule), as `<dir>/hooks/<name>.mjs`. A module mutant is a copy of the
// module under its own name, and the guard copy imports that one. The other siblings sit in <dir>/hooks already.
function writeMutant(dir, name, from, to, inModule = false) {
  const guardText = readFileSync(hook, 'utf8');
  const rulesText = readFileSync(rules, 'utf8');
  expect((inModule ? rulesText : guardText).includes(from), `${name}: the mutation target is gone from ${inModule ? 'brief-rules.mjs' : 'the hook'}`);
  const mutantHook = join(dir, 'hooks', `${name}.mjs`);
  if (inModule) {
    writeFileSync(join(dir, 'hooks', `${name}-rules.mjs`), rulesText.replace(from, () => to));
    writeFileSync(mutantHook, guardText.replace("'./brief-rules.mjs'", () => `'./${name}-rules.mjs'`));
  } else writeFileSync(mutantHook, guardText.replace(from, () => to));
  return mutantHook;
}

const { fails, expect } = tally();

// Each case gets its own fake HOME so the round counters never touch the real operator's
// `~/.claude/code-ops/dispatch/`, the isolation evals/handoff-card/run.mjs uses for its markers.
function fakeHome() {
  const home = mkdtempSync(join(tmpdir(), 'dispatch-home-'));
  return { home, cleanup: () => rmSync(home, { recursive: true, force: true }) };
}

// Every hook run below writes its decision rows beside this receipts path, so the last section can
// compare the rows with the outputs the cases saw.
const rowsDir = mkdtempSync(join(tmpdir(), 'guard-rows-'));
const receiptsFile = join(rowsDir, 'session-receipts.jsonl');
const rowsFile = join(rowsDir, 'guard-decisions.jsonl');
let expectedRows = 0;

// True for a PreToolUse output that denies or advises, the outputs that earn one row.
function decides(stdout) {
  try {
    const out = JSON.parse(stdout)?.hookSpecificOutput;
    return out?.hookEventName === 'PreToolUse' && (out.permissionDecision === 'deny' || (typeof out.additionalContext === 'string' && out.additionalContext !== ''));
  } catch { return false; }
}

function runHook(payload, { home, guard, budget, ceiling, grok = false, pluginRoot = suite, env: extra = {}, hookFile = hook } = {}) {
  const env = { ...process.env };
  delete env.CODE_OPS_DISPATCH_GUARD;
  delete env.CODE_OPS_ROUND_BUDGET;
  delete env.CODE_OPS_CONTEXT_CEILING;
  delete env.GROK_PLUGIN_ROOT;
  delete env.CODE_OPS_LEGACY_PATHS;
  delete env.CODE_OPS_SUBAGENT_GIT;
  delete env.CODE_OPS_WORKFLOW_ARGS;
  delete env.CODE_OPS_LEAD_GUARD;
  // Cases for other branches make many main-thread hands-on calls in one home; the lead-streak
  // section below passes its own threshold through `env`.
  env.CODE_OPS_LEAD_STREAK = '100000';
  env.CODE_OPS_RECEIPTS = receiptsFile;
  Object.assign(env, extra);
  if (guard !== undefined) env.CODE_OPS_DISPATCH_GUARD = guard;
  if (ceiling !== undefined) env.CODE_OPS_CONTEXT_CEILING = ceiling;
  if (budget !== undefined) env.CODE_OPS_ROUND_BUDGET = String(budget);
  if (grok) env.GROK_PLUGIN_ROOT = pluginRoot;
  if (home) { env.HOME = home; env.USERPROFILE = home; }
  env.CLAUDE_PLUGIN_ROOT = pluginRoot;
  const input = typeof payload === 'string' ? payload : JSON.stringify(payload);
  const result = spawnSync('node', [hookFile], { input, encoding: 'utf8', env });
  if (env.CODE_OPS_RECEIPTS === receiptsFile && decides(result.stdout)) expectedRows++;
  return result;
}

function runControl(args, { home, budget, cwd = root } = {}) {
  const env = { ...process.env };
  delete env.CODE_OPS_ROUND_BUDGET;
  if (budget !== undefined) env.CODE_OPS_ROUND_BUDGET = String(budget);
  if (home) { env.HOME = home; env.USERPROFILE = home; }
  return spawnSync('node', [hook, ...args], { encoding: 'utf8', env, cwd });
}

const stateKey = (value) => createHash('sha256').update(String(value)).digest('hex');
const legacySlug = (value) => String(value).replace(/[^A-Za-z0-9]/g, '-');

const subagentCall = (agentId, extra = {}) => ({
  hook_event_name: 'PreToolUse', session_id: 'sess-1', cwd: 'C:/fixture-project',
  tool_name: 'Read', tool_input: { file_path: 'a.txt' }, tool_use_id: 'tu-1',
  agent_id: agentId, agent_type: 'implementer', ...extra,
});

const dispatchCall = (toolInput, extra = {}) => ({
  hook_event_name: 'PreToolUse', session_id: 'sess-1', cwd: 'C:/fixture-project',
  tool_name: 'Agent', tool_input: toolInput, tool_use_id: 'tu-2', ...extra,
});

// A `Run contract:` comment line over a contract file in `home` that parses as JSON with a runId,
// so a Workflow case with two or more agent() calls reaches the contract check with the line present.
function contractLine(home, body = { runId: 'run-1' }, name = 'RUN_CONTRACT.json') {
  const file = join(home, name);
  writeFileSync(file, typeof body === 'string' ? body : JSON.stringify(body));
  return `// Run contract: ${file}`;
}

// A brief that carries every field the suite agents' `Brief requires:` lines name.
const FULL_BRIEF = 'Scope: one file.\nObjective: fix it.\nRound budget: 25 tool rounds\n'
  + 'Report cap: 200 words.\nReport path: r.md\nExpected return: a verdict line.\n'
  // Routing lines from `co route --kind judgment --ambiguity h --reversible yes --agent code-ops-suite:implementer`.
  + 'Unit: fix-one-file\nTier: strong\nEffort: high\nRoute basis: judgment; surface=none; ambiguity=high; reversible=yes';

function parseOut(r) {
  if (r.stdout.trim() === '') return null;
  try { return JSON.parse(r.stdout); } catch { return 'unparsable'; }
}

// Every added context opens with this sentence; contextOf strips it, and leaves a context without it
// marked so the comparisons below fail.
const INTRO = 'This session received the following from the code-ops plugin while you were working.\n';
const contextOf = (out) => {
  const text = out && out !== 'unparsable' ? out.hookSpecificOutput?.additionalContext : undefined;
  if (typeof text !== 'string') return text;
  return text.startsWith(INTRO) ? text.slice(INTRO.length) : `MISSING INTRO: ${text}`;
};
const reasonOf = (out) => (out && out !== 'unparsable' ? out.hookSpecificOutput?.permissionDecisionReason : undefined);

// ---------------------------------------------------------------- main thread, ordinary tool call

{
  const { home, cleanup } = fakeHome();
  for (const tool of ['Read', 'Bash', 'Edit', 'Grep']) {
    const r = runHook({ hook_event_name: 'PreToolUse', cwd: 'C:/fixture-project', tool_name: tool, tool_input: {} }, { home });
    expect(r.status === 0 && r.stdout === '', `a main-thread ${tool} call must be silent, got ${r.status}/${JSON.stringify(r.stdout)}`);
  }
  cleanup();
  console.log('ok   a main-thread tool call that is not a dispatch is silent');
}

// ---------------------------------------------------------------- the round counter

{
  const { home, cleanup } = fakeHome();
  const budget = 4;
  const outputs = [];
  for (let i = 1; i <= budget * 2; i++) outputs.push(parseOut(runHook(subagentCall('agent-A'), { home, budget })));

  for (let i = 1; i < budget; i++) {
    expect(outputs[i - 1] === null, `round ${i} under the budget must be silent, got ${JSON.stringify(outputs[i - 1])}`);
  }
  const atBudget = contextOf(outputs[budget - 1]);
  expect(typeof atBudget === 'string' && atBudget.includes(`${budget} tool rounds used`), `the budget round must warn, got ${JSON.stringify(outputs[budget - 1])}`);
  expect(typeof atBudget === 'string' && /checkpoint/i.test(atBudget) && atBudget.includes('file:line') && /fresh operative/.test(atBudget),
    `the warning must name the checkpoint, the evidence shape, and the fresh operative, got ${atBudget}`);
  expect(!Object.hasOwn(outputs[budget - 1]?.hookSpecificOutput ?? {}, 'permissionDecision'), 'a warning must carry no permissionDecision');
  expect(outputs[budget - 1]?.hookSpecificOutput?.hookEventName === 'PreToolUse', 'the warning must name hookEventName PreToolUse');
  expect(outputs[budget] === null, `the round after the budget must be silent, got ${JSON.stringify(outputs[budget])}`);

  // The budget-round checkpoint line arrives exactly once before the stop.
  expect(outputs.slice(0, 5).filter((out) => contextOf(out)).length === 1,
    `the checkpoint line must arrive once before the stop, got ${JSON.stringify(outputs.slice(0, 5))}`);

  // At 1.5 times the budget (call 6), and not one round earlier: deny, with a reason that tells
  // the operative to report now. The old stop at twice the budget (call 8) is not the first deny.
  const firstDeny = outputs.findIndex((out) => out?.hookSpecificOutput?.permissionDecision === 'deny') + 1;
  expect(firstDeny === 6 && firstDeny !== budget * 2, `the first deny must land on call 6, not the old 2x call 8, got call ${firstDeny}`);
  const stop = outputs[5];
  const hso = stop && stop !== 'unparsable' ? stop.hookSpecificOutput ?? {} : {};
  expect(hso.permissionDecision === 'deny', `1.5 times the budget must deny, got ${JSON.stringify(stop)}`);
  expect(/6 tool rounds used, the hard stop at 1\.5 times the 4-round budget, rounded down/.test(hso.permissionDecisionReason ?? ''),
    `the stop reason must cite the 1.5x multiple, got ${hso.permissionDecisionReason}`);
  expect(typeof hso.permissionDecisionReason === 'string' && /report now/i.test(hso.permissionDecisionReason),
    `the deny reason must tell the operative to return its report now, got ${hso.permissionDecisionReason}`);
  expect(!/[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/u.test(JSON.stringify(outputs)), 'no hook output carries an emoji');
  cleanup();
  console.log('ok   under the budget is silent, the budget round warns once, and 1.5 times the budget denies');

  // The warning asks for a written checkpoint before the stop, and the stop requires the same
  // checkpoint in the final report, so a stopped operative never leaves unrecorded dirty work.
  const checkpointFields = [/each dirty \(uncommitted\) path marked complete or partial/, /exact next edit/, /each gate run with its result/, /file:line/];
  for (const field of checkpointFields) {
    expect(field.test(atBudget ?? ''), `the warning must require the checkpoint field ${field}, got ${atBudget}`);
    expect(field.test(hso.permissionDecisionReason ?? ''), `the stop must require the checkpoint field ${field}, got ${hso.permissionDecisionReason}`);
  }
  expect(/start no new edit/i.test(atBudget ?? '') && /finish or revert the partial edit/i.test(atBudget ?? ''),
    `the warning must stop new edits and settle the partial one, got ${atBudget}`);
  expect(/write a checkpoint to the brief's Report path \(or the run folder\)/i.test(atBudget ?? ''),
    `the warning must direct the checkpoint to the Report path before the stop, got ${atBudget}`);
  expect((atBudget ?? '').includes('hard stop denies every tool call from call 6'),
    `the warning must name the call the stop lands on, got ${atBudget}`);
  expect(/Make no further edits/.test(hso.permissionDecisionReason ?? '') && /checkpoint/.test(hso.permissionDecisionReason ?? ''),
    `the stop must forbid further edits and name the checkpoint, got ${hso.permissionDecisionReason}`);
  console.log('ok   the warning requires a written checkpoint before the stop, and the stop requires it in the report');
}

// The default 40-round budget warns once at 40 and stops at 60, before a 20-round repeat.
{
  const { home, cleanup } = fakeHome();
  const warned = [];
  const denied = [];
  for (let i = 1; i <= 61; i++) {
    const out = parseOut(runHook(subagentCall('agent-B'), { home }));
    if (contextOf(out)) warned.push(i);
    if (out?.hookSpecificOutput?.permissionDecision === 'deny') denied.push(i);
  }
  expect(JSON.stringify(warned) === JSON.stringify([40]), `the default budget must warn at 40 only, got ${JSON.stringify(warned)}`);
  expect(JSON.stringify(denied) === JSON.stringify([60, 61]), `the default budget must deny from call 60, got ${JSON.stringify(denied)}`);
  cleanup();
  console.log('ok   the default 40-round budget warns once at 40 and denies from call 60');
}

// A fractional 1.5x product rounds down, and the stop always lands past the budget round.
{
  const { home, cleanup } = fakeHome();
  for (const [budget, stopAt] of [[3, 4], [5, 7], [1, 2]]) {
    const id = `agent-round-${budget}`;
    const outs = [];
    for (let i = 1; i <= stopAt; i++) outs.push(parseOut(runHook(subagentCall(id), { home, budget })));
    const firstDeny = outs.findIndex((out) => out?.hookSpecificOutput?.permissionDecision === 'deny') + 1;
    expect(firstDeny === stopAt, `a ${budget}-round budget must first deny at call ${stopAt}, got ${firstDeny}`);
    expect(/checkpoint/.test(contextOf(outs[budget - 1]) ?? '') && (contextOf(outs[budget - 1]) ?? '').includes(`from call ${stopAt}`),
      `a ${budget}-round budget must warn at its budget and name stop call ${stopAt}, got ${JSON.stringify(outs[budget - 1])}`);
    expect(outs.slice(0, budget - 1).every((out) => out === null), `a ${budget}-round budget must be silent below the budget`);
  }
  cleanup();
  console.log('ok   the 1.5x stop rounds down (3 -> 4, 5 -> 7) and stays one past a 1-round budget');
}

// ---------------------------------------------------------------- warn mode lifts only the stop

{
  const { home, cleanup } = fakeHome();
  const budget = 3;
  const outputs = [];
  for (let i = 1; i <= budget * 4; i++) outputs.push(parseOut(runHook(subagentCall('agent-C'), { home, budget, guard: 'warn' })));
  expect(outputs.every((out) => !Object.hasOwn(out?.hookSpecificOutput ?? {}, 'permissionDecision')),
    `warn mode must never deny, got ${JSON.stringify(outputs)}`);
  expect(typeof contextOf(outputs[budget - 1]) === 'string' && contextOf(outputs[budget - 1]).includes('3 tool rounds used'),
    `warn mode still warns at the budget, got ${JSON.stringify(outputs[budget - 1])}`);
  expect(!/hard stop/.test(contextOf(outputs[budget - 1]) ?? '') && /checkpoint/.test(contextOf(outputs[budget - 1]) ?? ''),
    `warn mode has no stop to name but still asks for the checkpoint, got ${contextOf(outputs[budget - 1])}`);
  cleanup();
  console.log('ok   CODE_OPS_DISPATCH_GUARD=warn keeps the warnings and lifts the hard stop');
}

// ---------------------------------------------------------------- one counter per subagent

{
  const { home, cleanup } = fakeHome();
  const budget = 3;
  // Two subagents interleave their calls; neither reaches the budget on its own.
  for (let i = 0; i < budget - 1; i++) {
    for (const id of ['agent-D', 'agent-E']) {
      const r = runHook(subagentCall(id), { home, budget });
      expect(r.stdout === '', `interleaved subagents must not share a counter, ${id} spoke at round ${i + 1}: ${r.stdout}`);
    }
  }
  const d = parseOut(runHook(subagentCall('agent-D'), { home, budget }));
  expect(typeof contextOf(d) === 'string' && contextOf(d).includes('3 tool rounds used'), `the third call of one subagent warns, got ${JSON.stringify(d)}`);
  // A different project path is a different counter store, too.
  const other = runHook(subagentCall('agent-D', { cwd: 'C:/other-project' }), { home, budget });
  expect(other.stdout === '', `a different cwd must start a fresh counter, got ${other.stdout}`);
  cleanup();
  console.log('ok   each subagent, and each project path, counts rounds on its own');
}

// ---------------------------------------------------------------- dispatch advisories

{
  const { home, cleanup } = fakeHome();

  // All three leaks at once: an override, a wide type, and no Round budget. The wide type
  // denies, and the reason still carries the two advisory clauses.
  const leaky = { description: 'do a thing', prompt: 'Fix the parser.', subagent_type: 'general-purpose', model: 'haiku' };
  let out = parseOut(runHook(dispatchCall(leaky), { home }));
  let text = reasonOf(out);
  expect(out?.hookSpecificOutput?.permissionDecision === 'deny' && typeof text === 'string', `a wide dispatch with no reason must deny, got ${JSON.stringify(out)}`);
  expect(!/model override/i.test(text ?? ''), `the blanket model-override advisory is gone, got ${text}`);
  expect(/general-purpose/.test(text ?? '') && /code-ops-suite:implementer/.test(text ?? '') && /Wide-surface reason: <why>/.test(text ?? ''),
    `the reason must flag the wide type, name the narrow choice, and name the escape line, got ${text}`);
  expect(/Round budget/.test(text ?? '') && /warns at 40 rounds, stops at 60\./.test(text ?? '') && !/80|120/.test(text ?? ''),
    `the reason must flag the missing Round budget and name both limits at 1.5x, got ${text}`);
  expect(!/[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/u.test(text ?? ''), 'the deny reason carries no emoji');

  // Warn mode keeps the same clauses as one short advisory, never a decision.
  out = parseOut(runHook(dispatchCall(leaky), { home, guard: 'warn' }));
  text = contextOf(out);
  expect(typeof text === 'string' && !Object.hasOwn(out?.hookSpecificOutput ?? {}, 'permissionDecision') && /general-purpose/.test(text),
    `warn mode must downgrade the wide deny to an advisory, got ${JSON.stringify(out)}`);
  expect((text ?? '').length <= 400, `the combined advisory must stay short, got ${(text ?? '').length} characters`);

  // A same-line Wide-surface reason allows the wide type; the other clauses stay advisory.
  out = parseOut(runHook(dispatchCall({ ...leaky, prompt: 'Fix the parser.\nWide-surface reason: needs the MCP browser tools.' }), { home }));
  text = contextOf(out) ?? '';
  expect(!Object.hasOwn(out?.hookSpecificOutput ?? {}, 'permissionDecision') && !/model override/i.test(text) && /No Round budget/.test(text) && !/general-purpose/.test(text),
    `a stated Wide-surface reason must allow the dispatch and drop the wide clause, got ${JSON.stringify(out)}`);
  out = parseOut(runHook(dispatchCall({ ...leaky, prompt: 'Fix the parser.\nWide-surface reason:\n' }), { home }));
  expect(out?.hookSpecificOutput?.permissionDecision === 'deny', `an empty Wide-surface reason must still deny, got ${JSON.stringify(out)}`);
  out = parseOut(runHook(dispatchCall({ ...leaky, prompt: 'Round budget: 5\n  Wide-surface reason: indented' }), { home }));
  expect(out?.hookSpecificOutput?.permissionDecision === 'deny', `the reason must start its own line, got ${JSON.stringify(out)}`);

  // The blanket override advisory is deleted: an override on an agent with no Tier requirement
  // passes silently, whatever the agent's declared tier, and so does one on an unreadable definition.
  let quiet = runHook(dispatchCall({ prompt: FULL_BRIEF, subagent_type: 'code-ops-suite:explorer', model: 'opus' }), { home });
  expect(quiet.status === 0 && quiet.stdout === '', `an override on a narrow agent with a budget must be silent, got ${JSON.stringify(quiet.stdout)}`);
  // An unrouted agent's Agent effort is capped at high too (OI-26): max, xhigh, and a miscased
  // value deny; a valid effort stays silent.
  for (const [type, effort] of [['code-ops-suite:explorer', 'max'], ['code-ops-suite:probe', 'xhigh'], ['code-ops-suite:mech', 'High']]) {
    out = parseOut(runHook(dispatchCall({ prompt: FULL_BRIEF, subagent_type: type, effort }), { home }));
    expect(out?.hookSpecificOutput?.permissionDecision === 'deny' && new RegExp(`passes effort "${effort}"; pass low, medium, or high`).test(reasonOf(out) ?? ''),
      `${type} with Agent effort ${effort} must deny, got ${JSON.stringify(out)}`);
  }
  quiet = runHook(dispatchCall({ prompt: FULL_BRIEF, subagent_type: 'code-ops-suite:explorer', effort: 'medium' }), { home });
  expect(quiet.status === 0 && quiet.stdout === '', `an unrouted agent with Agent effort medium must be silent, got ${JSON.stringify(quiet.stdout)}`);
  quiet = runHook(dispatchCall({ prompt: 'Round budget: 20 rounds', subagent_type: 'no-such-agent', model: 'opus' }), { home, pluginRoot: join(home, 'missing') });
  expect(quiet.status === 0 && quiet.stdout === '', `an override on a missing definition must be silent, got ${JSON.stringify(quiet.stdout)}`);

  // A missing subagent_type reads as the default surface, and denies.
  out = parseOut(runHook(dispatchCall({ prompt: 'Round budget: 10 rounds' }), { home }));
  text = reasonOf(out) ?? '';
  expect(out?.hookSpecificOutput?.permissionDecision === 'deny' && /An unnamed type starts from a large default or inherited context/.test(text),
    `an absent subagent_type must deny, got ${JSON.stringify(out)}`);

  // Legacy tool name.
  out = parseOut(runHook(dispatchCall({ prompt: 'Round budget: 10 rounds', subagent_type: 'fork' }, { tool_name: 'Task' }), { home }));
  expect(out?.hookSpecificOutput?.permissionDecision === 'deny' && /inherited context/.test(reasonOf(out) ?? ''),
    `the legacy Task tool name must be denied too, got ${JSON.stringify(out)}`);

  // Workflow: an agent() call with no agentType denies; agentType or a stated reason allows.
  const workflow = (script, guard) => parseOut(runHook(dispatchCall({ script }, { tool_name: 'Workflow' }), { home, guard }));
  out = workflow("const r = await agent({ prompt: 'scan the repo' });");
  expect(out?.hookSpecificOutput?.permissionDecision === 'deny' && /no agentType/.test(reasonOf(out) ?? ''),
    `a Workflow agent() call without agentType must deny, got ${JSON.stringify(out)}`);
  out = workflow("const r = await agent({ prompt: 'scan the repo' });", 'warn');
  expect(/no agentType/.test(contextOf(out) ?? '') && !Object.hasOwn(out?.hookSpecificOutput ?? {}, 'permissionDecision'),
    `warn mode must downgrade the Workflow deny, got ${JSON.stringify(out)}`);
  for (const allowed of [
    "const r = await agent({ agentType: 'code-ops-suite:explorer', prompt: 'scan' });",
    "// Wide-surface reason: needs browser tools\nconst r = await agent({ prompt: 'scan' });",
    "const x = 1;",
  ]) {
    const r = runHook(dispatchCall({ script: allowed }, { tool_name: 'Workflow' }), { home });
    expect(r.status === 0 && r.stdout === '', `a Workflow with agentType, a stated reason, or no agent() call must be silent, got ${JSON.stringify(r.stdout)}`);
  }

  // Workflow, per call: each agent() call is checked on its own, so one typed call no longer
  // covers an untyped one; a literal effort above high is denied with no reason escape.
  const typed = "agent({ agentType: 'code-ops-suite:explorer', prompt: 'scan' })";
  const untyped = "agent({ prompt: `look ${path} over`, effort: 'high' })";
  const denies = (script, pattern, label, guard) => {
    const res = workflow(script, guard);
    expect(res?.hookSpecificOutput?.permissionDecision === 'deny' && pattern.test(reasonOf(res) ?? ''),
      `${label}: must deny matching ${pattern}, got ${JSON.stringify(res)}`);
  };
  const silent = (script, label) => {
    const r = runHook(dispatchCall({ script }, { tool_name: 'Workflow' }), { home });
    expect(r.status === 0 && r.stdout === '', `${label}: must be silent, got ${JSON.stringify(r.stdout)}`);
  };
  denies(`${typed};\n${untyped};`, /1 of 2 Workflow agent\(\) calls.*first is call 2/, 'one typed and one untyped call');
  denies(`${untyped};\n${typed};\n${untyped};`, /2 of 3 Workflow agent\(\) calls.*first is call 1/, 'two untyped calls name the count and the first');
  const contract = contractLine(home);
  silent(`${contract}\n${typed};\nawait agent({ agentType: "rigor:tracer", prompt: 'x' });`, 'two typed calls');
  denies("agent({ agentType: 'general-purpose', prompt: 'x' });", /1 of 1 .*first is call 1/, 'a wide literal agentType');
  denies("agent({ agentType: \"code-ops-suite:Fork\", prompt: 'x' });", /first is call 1/, 'a wide literal agentType after a plugin prefix, any case');
  silent(`${contract}\n// Wide-surface reason: needs browser tools\n${untyped};\nagent({ agentType: 'claude' });`, 'a Wide-surface reason');
  silent(`${contract}\nagent({ agentType: kind, prompt: 'x' }); agent({ agentType, prompt: 'x' });`, 'a variable agentType');
  silent("agent({ prompt: 'agent({ in a string', agentType: 'code-ops-suite:probe', nested: { agentType: 'fork' } });", 'agentType read at the top level of the options only');
  for (const effort of ["'max'", '"xhigh"', '`max`']) {
    const script = `agent({ agentType: 'code-ops-suite:reviewer', effort: ${effort} });`;
    denies(script, /call 1 sets an effort above high/, `literal effort ${effort}`);
    denies(`// Wide-surface reason: wide on purpose\n${script}`, /call 1 sets an effort above high/, `literal effort ${effort} with a reason line`);
  }
  denies(`${typed};\nagent({ agentType: 'code-ops-suite:reviewer', effort: 'max' });`, /call 2 sets an effort above high \(1 of 2/, 'effort names its own call');
  silent("agent({ agentType: 'code-ops-suite:reviewer', effort: 'high' });", "literal effort 'high'");
  // A non-literal model or effort cannot be checked against the floor or the ceiling: advisory, never a denial.
  const nonLiteral = (script, label) => {
    const res = workflow(script);
    expect(!Object.hasOwn(res?.hookSpecificOutput ?? {}, 'permissionDecision') && /1 of 1 Workflow agent\(\) calls pass a model or effort that is not a literal string/.test(contextOf(res) ?? ''),
      `${label}: must earn the non-literal advisory and no denial, got ${JSON.stringify(res)}`);
  };
  nonLiteral("agent({ agentType: 'code-ops-suite:reviewer', effort: level });", 'a variable effort');
  nonLiteral("agent({ agentType: 'code-ops-suite:reviewer', prompt: 'max', effort });", 'a shorthand effort');
  nonLiteral("agent({ agentType: 'code-ops-suite:reviewer', model: pick });", 'a variable model');
  out = workflow(`const opts = { prompt: 'x' };\nawait agent(opts);\n${typed};`);
  expect(!Object.hasOwn(out?.hookSpecificOutput ?? {}, 'permissionDecision') && /1 of 2 Workflow agent\(\) calls pass options the guard cannot read/.test(contextOf(out) ?? ''),
    `an options variable earns an advisory and no denial, got ${JSON.stringify(out)}`);
  out = workflow("agent({ ...base, prompt: 'x' });");
  expect(!Object.hasOwn(out?.hookSpecificOutput ?? {}, 'permissionDecision') && /cannot read/.test(contextOf(out) ?? ''),
    `a spread without agentType earns an advisory, got ${JSON.stringify(out)}`);
  // Warn mode downgrades both per-call denials to context.
  for (const script of [`${typed};\n${untyped};`, "agent({ agentType: 'code-ops-suite:reviewer', effort: 'max' });"]) {
    out = workflow(script, 'warn');
    expect(Object.hasOwn(out?.hookSpecificOutput ?? {}, 'additionalContext') && !Object.hasOwn(out?.hookSpecificOutput ?? {}, 'permissionDecision'),
      `warn mode must downgrade the per-call Workflow denial, got ${JSON.stringify(out)}`);
  }
  // A parse surprise falls back to the script-wide test: an unclosed options literal.
  denies("agent({ prompt: 'never closed", /no agentType/, 'an unparsable script with no agentType falls back to the script-wide deny');
  silent("agent({ agentType: 'code-ops-suite:probe', prompt: 'never closed", 'an unparsable script with an agentType falls back to pass');
  // Second-argument options: agent(brief, { agentType, effort, ... }) binds the same checks as the inline form.
  const secondWide = 'agent(brief(x), {agentType: "general-purpose"})';
  denies(secondWide, /1 of 1 .*first is call 1/, 'a wide agentType in the second argument');
  silent('agent(brief(x), {agentType: "code-ops-suite:probe", effort: "medium"})', 'a narrow second-argument agentType');
  denies('agent(brief(x), { agentType: "code-ops-suite:reviewer", effort: "max" })', /call 1 sets an effort above high/, 'a literal max effort in the second argument');
  nonLiteral('agent(brief(x), { agentType: "code-ops-suite:reviewer", effort: level })', 'a variable effort in the second argument');
  denies('agent(`a { b ( ${f({ k: "}" })} ${`in ${1} )`} `, { agentType: "general-purpose" })', /first is call 1/, 'a template first argument with braces, parens and nested ${}');
  denies('agent("lone ) { [ \\" ", { agentType: "fork" })', /first is call 1/, 'a double-quoted first argument with unbalanced punctuation');
  denies("agent('it\\'s ( [', { agentType: 'fork' })", /first is call 1/, 'a single-quoted first argument with unbalanced punctuation');
  denies(`agent(brief(\`${'x'.repeat(25_000)}\`), { agentType: "general-purpose" })`, /first is call 1/, 'a first argument over 20,000 characters');
  denies('agent({ prompt: "x" }, { agentType: "general-purpose" })', /first is call 1/, 'second-argument options win over an inline first argument');
  silent("agent({ agentType: 'code-ops-suite:explorer', prompt: 'x' }, extra)", 'the first-argument object form with a variable second argument');
  denies("agent({ prompt: 'x' }, extra)", /first is call 1/, 'the first-argument object form still denies an untyped call');
  out = workflow('agent(opts, base);');
  expect(!Object.hasOwn(out?.hookSpecificOutput ?? {}, 'permissionDecision') && /cannot read/.test(contextOf(out) ?? ''),
    `two variables earn an advisory and no denial, got ${JSON.stringify(out)}`);
  const replica = [contract, ...['plan', 'build', 'check'].map((phase) =>
    `await agent(brief({ unit: '${phase}', scope: [\`a/\${${phase}}.mjs\`] }), { label: '${phase}', phase: '${phase}', agentType: 'code-ops-suite:implementer', effort: 'high', schema: { type: 'object', properties: { ok: { type: 'boolean' } } } });`)].join('\n');
  // The implementer prompt is a brief(...) call, so only the anchors note (prompt unreadable) is expected.
  out = workflow(replica);
  expect(!Object.hasOwn(out?.hookSpecificOutput ?? {}, 'permissionDecision') && !/pass options the guard cannot read/.test(contextOf(out) ?? '')
    && /Anchors note: 3 pass a prompt the guard cannot read/.test(contextOf(out) ?? ''),
  `a script of the brief(...) plus options shape reads with no unreadable options and only the unreadable-prompt anchors note, got ${JSON.stringify(out)}`);
  denies(`${replica}\nagent(brief(y), { label: 'z', agentType: 'general-purpose' });`, /1 of 4 .*first is call 4/, 'the replica shape plus one wide call');
  // CODE_OPS_WORKFLOW_ARGS=first restores first-argument-only parsing.
  out = parseOut(runHook(dispatchCall({ script: secondWide }, { tool_name: 'Workflow' }), { home, env: { CODE_OPS_WORKFLOW_ARGS: 'first' } }));
  expect(!Object.hasOwn(out?.hookSpecificOutput ?? {}, 'permissionDecision') && /1 of 1 Workflow agent\(\) calls pass options the guard cannot read/.test(contextOf(out) ?? ''),
    `CODE_OPS_WORKFLOW_ARGS=first must leave a second-argument call unreadable, got ${JSON.stringify(out)}`);
  out = parseOut(runHook(dispatchCall({ script: "agent({ prompt: 'x' })" }, { tool_name: 'Workflow' }), { home, env: { CODE_OPS_WORKFLOW_ARGS: 'first' } }));
  expect(out?.hookSpecificOutput?.permissionDecision === 'deny', `CODE_OPS_WORKFLOW_ARGS=first must still read the first-argument form, got ${JSON.stringify(out)}`);
  console.log('ok   Workflow options are read from the second argument, the first-argument form stays, and CODE_OPS_WORKFLOW_ARGS=first restores the old reading');
  // Run contract advisory: two or more agent() calls, or any call the guard cannot read, without a
  // readable `Run contract:` line earn one advisory that states the call count against the guideline of
  // 10 and the calls with no effort. It never denies; a one-call script, a parse failure, and a
  // script with a readable contract stay silent.
  const advises = (script, pattern, label, extra = {}) => {
    const res = parseOut(runHook(dispatchCall({ script }, { tool_name: 'Workflow', ...extra }), { home }));
    expect(!Object.hasOwn(res?.hookSpecificOutput ?? {}, 'permissionDecision') && pattern.test(contextOf(res) ?? ''),
      `${label}: must advise matching ${pattern} and not deny, got ${JSON.stringify(res)}`);
  };
  const effortCall = (n) => `agent({ agentType: 'code-ops-suite:explorer', effort: 'medium', prompt: '${n}' })`;
  const NO_LINE = /has no script-wide "Run contract: <path>" line; add that line naming the run's RUN_CONTRACT\.json\. It is never denied\./;
  const BAD_LINE = /"Run contract: <path>" line names a file that is missing or is not JSON with a runId/;
  advises(`${typed};\n${typed};`, /makes 2 agent\(\) call\(s\) against the guideline of 10, 2 of them set no effort, and it /, 'two calls with no line state the count and the missing effort');
  advises(`${typed};\n${typed};`, NO_LINE, 'two calls with no line name the missing line');
  advises(`${effortCall(1)};\n${typed};`, /makes 2 .*, 1 of them set no effort/, 'one of two calls sets an effort');
  const eleven = Array.from({ length: 11 }, (_, i) => effortCall(i)).join(';\n');
  advises(eleven, /makes 11 agent\(\) call\(s\) against the guideline of 10, 0 of them set no effort/, 'eleven calls, none without effort');
  advises("const opts = { prompt: 'x' };\nawait agent(opts);", /makes 1 agent\(\) call\(s\).*"Run contract: <path>" line/, 'one unreadable call with no line');
  silent(typed, 'one readable call needs no line');
  silent(`${contract}\n${eleven}`, 'eleven calls with a readable contract');
  silent(`${typed};\nagent({ agentType: 'code-ops-suite:probe', prompt: 'never closed`, 'a parse failure with two calls is unchanged');
  // The line is script-wide: a comment or a bare line counts, a string that merely contains it does not.
  const file = contract.slice('// Run contract: '.length);
  for (const line of [`Run contract: ${file}`, `/* Run contract: ${file} */`, ` * Run contract: ${file}`, `\t// Run contract: ${file}  `]) {
    silent(`${line}\n${typed};\n${typed};`, `the line form ${JSON.stringify(line.replace(file, '<file>'))}`);
  }
  advises(`const s = "Run contract: ${file.replace(/\\/g, '/')}";\n${typed};\n${typed};`, NO_LINE, 'a string holding the line does not count');
  // With the line present only the path is checked: it must exist and parse as JSON with a runId.
  advises(`// Run contract: ${join(home, 'missing.json')}\n${typed};\n${typed};`, BAD_LINE, 'a path that does not exist');
  advises(`${contractLine(home, { head: 'abc' }, 'norun.json')}\n${typed};\n${typed};`, BAD_LINE, 'a contract with no runId');
  advises(`${contractLine(home, { runId: '' }, 'emptyrun.json')}\n${typed};\n${typed};`, BAD_LINE, 'a contract with an empty runId');
  advises(`${contractLine(home, 'not json {', 'notjson.json')}\n${typed};\n${typed};`, BAD_LINE, 'a contract that is not JSON');
  advises(`// Run contract: ${home}\n${typed};\n${typed};`, BAD_LINE, 'a directory');
  // A relative path resolves against the session directory.
  advises(`// Run contract: RUN_CONTRACT.json\n${typed};\n${typed};`, BAD_LINE, 'a relative path with the wrong session directory');
  const relative = runHook(dispatchCall({ script: `// Run contract: RUN_CONTRACT.json\n${typed};\n${typed};` }, { tool_name: 'Workflow', cwd: home }), { home });
  expect(relative.status === 0 && relative.stdout === '', `a relative path must resolve against the session cwd, got ${JSON.stringify(relative.stdout)}`);
  console.log('ok   the Workflow run contract advisory states the count and no-effort calls, checks only the path, and never denies');
  // Mutation: a hook that reverts to the script-wide test must pass the mixed script, and so fail the case above.
  const mutantDir = join(home, 'mutant');
  mkdirSync(mutantDir);
  const source = readFileSync(hook, 'utf8');
  const mutated = source.replace('const calls = workflowCalls(script);', 'const calls = null;');
  expect(mutated !== source, 'the mutation must change the hook source');
  writeFileSync(join(mutantDir, 'dispatch-guard.mjs'), mutated);
  copySiblings(mutantDir);
  const mutant = spawnSync('node', [join(mutantDir, 'dispatch-guard.mjs')], {
    input: JSON.stringify(dispatchCall({ script: `${typed};\n${untyped};` }, { tool_name: 'Workflow' })),
    encoding: 'utf8', env: { ...process.env, HOME: home, USERPROFILE: home, CODE_OPS_DISPATCH_GUARD: '' },
  });
  expect(mutant.status === 0 && mutant.stdout === '', `the script-wide mutant must let a mixed script through, got ${JSON.stringify(mutant.stdout)}`);
  // Mutants of the second-argument reading: no second-argument path, and a skip that ignores template literals.
  const mutate = (name, from, to, script) => {
    const dir = join(home, name);
    mkdirSync(dir);
    const changed = source.replace(from, to);
    expect(changed !== source, `the ${name} mutation must change the hook source`);
    writeFileSync(join(dir, 'dispatch-guard.mjs'), changed);
    copySiblings(dir);
    const res = spawnSync('node', [join(dir, 'dispatch-guard.mjs')], {
      input: JSON.stringify(dispatchCall({ script }, { tool_name: 'Workflow' })),
      encoding: 'utf8', env: { ...process.env, HOME: home, USERPROFILE: home, CODE_OPS_DISPATCH_GUARD: '', CODE_OPS_WORKFLOW_ARGS: '' },
    });
    expect(res.status === 0 && !/"permissionDecision":\s*"deny"/.test(res.stdout), `the ${name} mutant must let the wide call through, got ${JSON.stringify(res.stdout)}`);
  };
  mutate('mutant-no-second', "const second = workflowArgsMode() === 'second';", 'const second = false;', secondWide);
  mutate('mutant-no-template', 'const QUOTE = /["\'`]/;', 'const QUOTE = /["\']/;', 'agent(`unbalanced ) { `, { agentType: "general-purpose" })');
  console.log('ok   a Workflow is checked per agent() call, effort above high denies, an options variable is an advisory, and the script-wide and second-argument mutants fail');

  // A clean dispatch: narrow agent, no override, a Round budget in the brief.
  const clean = runHook(dispatchCall({ description: 'build it', prompt: FULL_BRIEF, subagent_type: 'code-ops-suite:implementer', effort: 'high' }), { home });
  expect(clean.status === 0 && clean.stdout === '', `a clean dispatch must be silent, got ${clean.status}/${JSON.stringify(clean.stdout)}`);
  cleanup();
  console.log('ok   a wide dispatch denies unless it states a reason, warn downgrades it, and a clean dispatch is silent');
}

// ---------------------------------------------------------------- brief contract fields

{
  const { home, cleanup } = fakeHome();
  const deny = (out) => out?.hookSpecificOutput?.permissionDecision === 'deny';
  const brief = (drop) => FULL_BRIEF.split('\n').filter((line) => !line.startsWith(drop)).join('\n');

  // A missing field denies and names it; the other fields are not named.
  let out = parseOut(runHook(dispatchCall({ prompt: brief('Report path'), subagent_type: 'code-ops-suite:implementer', effort: 'high' }), { home }));
  let text = reasonOf(out) ?? '';
  expect(deny(out) && /missing: Report path;/.test(text) && /code-ops-suite:implementer Contract/.test(text),
    `a brief missing a Contract field must deny and name it, got ${JSON.stringify(out)}`);
  // The denial opens with a skeleton of only the missing labels, one per line, and names the
  // exact `co brief <type>` command for the full template. The labels lead because Grok keeps
  // the start of a denial and drops the tail.
  expect(text.startsWith('Report path:\n') && text.split('\n').length === 2,
    `the field denial must open with one skeleton line per missing label, got ${JSON.stringify(text)}`);
  expect(text.includes(`"${join(suite, 'scripts', 'co.mjs')}" brief code-ops-suite:implementer\``),
    `the field denial must name the exact co brief command, got ${JSON.stringify(text)}`);

  // With every field missing, the skeleton is the full template `co brief` prints, in contract
  // order, and the Round budget advisory does not split it.
  out = parseOut(runHook(dispatchCall({ prompt: 'no labels here', subagent_type: 'code-ops-suite:implementer', model: 'x' }), { home }));
  const template = spawnSync('node', [join(root, 'scripts', 'co.mjs'), 'brief', 'code-ops-suite:implementer'], { encoding: 'utf8' });
  // `co brief` follows its label lines with a legend and a `co route` hint, and prefills the Round
  // budget value; the denial carries the labels only, so the value is dropped before comparing.
  const templateLabels = template.stdout.split('\n').filter((line) => /^[A-Z][A-Za-z ]*:( \d+)?$/.test(line))
    .map((line) => line.replace(/: \d+$/, ':')).join('\n');
  const skeleton = (reasonOf(out) ?? '').split('\n').slice(0, -1).join('\n');
  expect(deny(out) && template.status === 0 && skeleton === templateLabels
    && skeleton === 'Scope:\nObjective:\nRound budget:\nReport cap:\nReport path:\nExpected return:\nUnit:\nTier:\nEffort:\nRoute basis:',
    `the full skeleton must equal co brief's label lines, got ${JSON.stringify(skeleton)} vs ${JSON.stringify(template.stdout)}`);
  // An advisory-only output carries no skeleton.
  out = parseOut(runHook(dispatchCall({ prompt: 'Fix it.', subagent_type: 'code-ops-suite:no-such-agent' }), { home }));
  expect(!deny(out) && /No Round budget/.test(contextOf(out) ?? '') && !(contextOf(out) ?? '').includes('\n'),
    `an advisory-only dispatch must carry no skeleton, got ${JSON.stringify(out)}`);

  // Every field present passes, including loose forms: case, bold, a parenthetical, list
  // markers, leading whitespace, and a markdown heading.
  const loose = 'scope (edit authority): one file.\n## Objective\nfix it.\n**Round budget:** 10\n'
    + '- Report cap: 100 words.\n  1. Report path: r.md\n* EXPECTED RETURN: a line.\n'
    + '**Unit:** loose-unit\n- TIER: strong\n  effort (high only): high\n1. Route basis: judgment; surface=none; ambiguity=high; reversible=yes';
  let r = runHook(dispatchCall({ prompt: loose, subagent_type: 'code-ops-suite:implementer', effort: 'high' }), { home });
  expect(r.status === 0 && r.stdout === '', `a brief with every field in loose form must pass, got ${JSON.stringify(r.stdout)}`);

  // A label inside a longer word, or with no colon, does not count.
  out = parseOut(runHook(dispatchCall({ prompt: brief('Scope').replace('Objective:', 'Microscope: x\nObjective is'), subagent_type: 'code-ops-suite:implementer', effort: 'high' }), { home }));
  expect(deny(out) && /missing: Scope, Objective;/.test(reasonOf(out) ?? ''), `an embedded or colonless label must not count, got ${JSON.stringify(out)}`);

  // The label must start its line: `Out of scope:`, an inline mid-sentence `Scope:`, and a
  // field placed after another field on the same line do not count.
  for (const [label, line] of [
    ['Out of scope', 'Out of scope: docs'],
    ['mid-sentence', 'Edit only the files relevant to Scope: a path'],
    ['after another field', 'Objective: fix it. Scope: one file.'],
  ]) {
    out = parseOut(runHook(dispatchCall({ prompt: `${brief('Scope')}\n${line}`, subagent_type: 'code-ops-suite:implementer', effort: 'high' }), { home }));
    expect(deny(out) && /missing: Scope;/.test(reasonOf(out) ?? ''), `${label} must not satisfy Scope, got ${JSON.stringify(out)}`);
  }
  // A bold list item with a parenthetical, and a heading, do count.
  // Changed: a bare `## Scope` heading used to satisfy Scope with no value anywhere; a heading counts only
  // with a value inline or below it, so the heading case carries one.
  for (const line of ['- **Scope (edit authority):** x', '## Scope\nx', '## Scope: x', 'Scope:\n  x']) {
    r = runHook(dispatchCall({ prompt: `${brief('Scope')}\n${line}`, subagent_type: 'code-ops-suite:implementer', effort: 'high' }), { home });
    expect(r.status === 0 && r.stdout === '', `${JSON.stringify(line)} must satisfy Scope, got ${JSON.stringify(r.stdout)}`);
  }
  // A Scope label or heading with no value is denied as a missing field that says so, wherever it sits.
  for (const line of ['## Scope', 'Scope:', '## Scope\n\nReport cap: 1 word.']) {
    out = parseOut(runHook(dispatchCall({ prompt: `${brief('Scope')}\n${line}`, subagent_type: 'code-ops-suite:implementer', effort: 'high' }), { home }));
    expect(deny(out) && /requires these brief fields, missing: Scope; Scope has a label but no value on its line or below it;/.test(reasonOf(out) ?? '') && (reasonOf(out) ?? '').startsWith('Scope:\n'),
      `${JSON.stringify(line)} must deny as a Scope with no value, got ${JSON.stringify(out)}`);
  }

  // A field denial that names Round budget carries no separate Round budget advisory.
  out = parseOut(runHook(dispatchCall({ prompt: brief('Round budget'), subagent_type: 'code-ops-suite:implementer', effort: 'high' }), { home }));
  text = reasonOf(out) ?? '';
  expect(deny(out) && /missing: Round budget;/.test(text) && !/No Round budget/.test(text),
    `a Round budget field denial must not repeat as an advisory, got ${JSON.stringify(out)}`);

  // Warn mode downgrades the denial to an advisory.
  out = parseOut(runHook(dispatchCall({ prompt: brief('Objective'), subagent_type: 'code-ops-suite:implementer', effort: 'high' }), { home, guard: 'warn' }));
  expect(!deny(out) && /missing: Objective;/.test(contextOf(out) ?? '') && (contextOf(out) ?? '').startsWith('Objective:\n'),
    `warn mode must downgrade the field denial and keep its skeleton, got ${JSON.stringify(out)}`);

  // A sibling plugin's agent resolves from the repo layout.
  out = parseOut(runHook(dispatchCall({ prompt: brief('Scope'), subagent_type: 'rigor:tracer' }), { home }));
  expect(deny(out) && /rigor:tracer Contract.*missing: Scope;/.test(reasonOf(out) ?? ''), `rigor:tracer must resolve across plugins, got ${JSON.stringify(out)}`);
  r = runHook(dispatchCall({ prompt: FULL_BRIEF, subagent_type: 'researcher:gatherer' }), { home });
  expect(r.stdout === '', `a complete brief to researcher:gatherer must pass, got ${JSON.stringify(r.stdout)}`);

  // Unknown, bare, and non-suite types pass unchanged.
  for (const type of ['code-ops-suite:no-such-agent', 'implementer', 'other-plugin:implementer', 'rigor:../tracer']) {
    r = runHook(dispatchCall({ prompt: 'Round budget: 5', subagent_type: type }), { home });
    expect(r.stdout === '', `${type} must pass with no contract check, got ${JSON.stringify(r.stdout)}`);
  }

  // The installed cache layout: sibling plugins at <marketplace>/<plugin>/<version>/, the
  // highest numeric version wins (10.0.0 over 9.0.0, which a string sort would pick), and an
  // agent without a Contract passes.
  const cache = join(home, 'cache', 'code-ops');
  const suiteRoot = join(cache, 'code-ops-suite', '2.0.0');
  const agent = (plugin, version, name, body) => {
    mkdirSync(join(cache, plugin, version, 'agents'), { recursive: true });
    writeFileSync(join(cache, plugin, version, 'agents', `${name}.md`), body);
  };
  agent('code-ops-suite', '2.0.0', 'implementer', '---\nname: implementer\n---\nBody.\n\n## Contract\n\nBrief requires: Widget\n');
  agent('rigor', '9.0.0', 'tracer', '## Contract\n\nBrief requires: Old field\n');
  agent('rigor', '10.0.0', 'tracer', '## Contract\r\n\r\nBrief requires: Scope, Gadget\r\nEdits: none\r\n\r\n## Later\r\nBrief requires: Ignored\r\n');
  agent('rigor', '10.0.0', 'bare', '---\nname: bare\n---\nNo contract here.\nBrief requires: Outside\n');
  out = parseOut(runHook(dispatchCall({ prompt: 'Scope: x', subagent_type: 'rigor:tracer' }), { home, pluginRoot: suiteRoot }));
  expect(deny(out) && /missing: Gadget;/.test(reasonOf(out) ?? ''), `the cache layout must resolve rigor 10.0.0, got ${JSON.stringify(out)}`);
  r = runHook(dispatchCall({ prompt: 'Scope: x\nGadget: y\nRound budget: 5', subagent_type: 'rigor:tracer' }), { home, pluginRoot: suiteRoot });
  expect(r.stdout === '', `only the Contract section's line binds, got ${JSON.stringify(r.stdout)}`);
  out = parseOut(runHook(dispatchCall({ prompt: 'Round budget: 5', subagent_type: 'code-ops-suite:implementer', effort: 'high' }), { home, pluginRoot: suiteRoot }));
  expect(deny(out) && /missing: Widget;/.test(reasonOf(out) ?? ''), `the hook's own cached plugin must resolve, got ${JSON.stringify(out)}`);
  r = runHook(dispatchCall({ prompt: 'Round budget: 5', subagent_type: 'rigor:bare' }), { home, pluginRoot: suiteRoot });
  expect(r.stdout === '', `an agent without a Contract must pass, got ${JSON.stringify(r.stdout)}`);
  cleanup();
  console.log('ok   a suite agent\'s Contract fields deny when missing, resolve across plugins in the repo and the cache, and warn mode downgrades');
}

// ---------------------------------------------------------------- explicit controller bindings

{
  const { home, cleanup } = fakeHome();
  const boundId = 'bound-agent';
  const otherId = 'same-type-but-unbound';
  const cwd = root;
  const registered = runControl(['register', '--agent-id', boundId, '--budget', '2', '--allowance', '2'], { home, budget: 3, cwd });
  expect(registered.status === 0 && registered.stdout === '', `registration must be local and silent, got ${registered.status}/${registered.stdout}`);

  // Lead dispatch events have no child agent id. A matching type after this event must not
  // inherit the registration by timing or type; it remains on the legacy fallback.
  const lead = runHook(dispatchCall({ prompt: FULL_BRIEF, subagent_type: 'code-ops-suite:implementer', effort: 'high' }, { cwd }), { home, budget: 3 });
  expect(lead.stdout === '', `a clean lead dispatch must not auto-bind a future worker, got ${lead.stdout}`);
  for (let i = 0; i < 2; i++) expect(runHook(subagentCall(otherId, { cwd }), { home, budget: 3 }).stdout === '', 'an unregistered same-type worker must retain its own legacy counter');
  const fallbackWarning = contextOf(parseOut(runHook(subagentCall(otherId, { cwd }), { home, budget: 3 })));
  expect(typeof fallbackWarning === 'string' && !/controller-bound/.test(fallbackWarning), `no guessed binding may alter the fallback, got ${fallbackWarning}`);

  const bound = [];
  // A fallback of 4 (stop at call 6) leaves room for the 2-round budget and its 2-call allowance.
  for (let i = 0; i < 5; i++) bound.push(parseOut(runHook(subagentCall(boundId, { cwd }), { home, budget: 4 })));
  expect(/controller-bound 2-round budget/.test(contextOf(bound[1]) ?? ''), `a registered id must warn at its declared budget, got ${JSON.stringify(bound[1])}`);
  expect(bound[2] === null && bound[3] === null, `the two-call allowance must execute after the bound budget, got ${JSON.stringify(bound.slice(2, 4))}`);
  expect(bound[4]?.hookSpecificOutput?.permissionDecision === 'deny' && /attempted tool calls/.test(bound[4]?.hookSpecificOutput?.permissionDecisionReason ?? ''),
    `the call after the allowance must deny and label attempted calls, got ${JSON.stringify(bound[4])}`);
  const boundWarning = contextOf(bound[1]) ?? '';
  expect(boundWarning.includes('hard stop denies every tool call from call 5') && /controller replan/.test(boundWarning)
    && /marked complete or partial/.test(boundWarning) && /Report path/.test(boundWarning),
    `the bound warning must name its stop call, the replan, and the checkpoint, got ${boundWarning}`);
  expect(boundWarning.includes('Start no new edit. Finish or revert the partial edit to reach a consistent state, then write a checkpoint to the brief\'s Report path (or the run folder): ')
    && boundWarning.endsWith('Then request a controller replan and return, so the lead continues this unit in a fresh operative from the checkpoint.')
    && !/can finish before call/.test(boundWarning),
  `the bound warning text must stay unchanged, got ${boundWarning}`);
  expect(/marked complete or partial/.test(bound[4]?.hookSpecificOutput?.permissionDecisionReason ?? ''),
    `the bound stop must require the checkpoint, got ${JSON.stringify(bound[4])}`);

  const receipt = parseOut(runControl(['read', '--agent-id', boundId], { home, cwd }));
  const measured = receipt?.measurement ?? {};
  expect(measured.declaredBudget === 2 && measured.effectiveBudget === 'UNKNOWN' && measured.allowance === 2 && measured.calls === 5
    && measured.source === 'controller-registration' && measured.status === 'BOUND', `the receipt must expose bound local measurements without inventing hook-environment limits, got ${JSON.stringify(receipt)}`);
  expect(receipt?.unobserved?.model === 'UNKNOWN' && receipt?.unobserved?.requests === 'UNKNOWN' && receipt?.unobserved?.tokens === 'UNKNOWN'
    && receipt?.unobserved?.cache === 'UNKNOWN' && receipt?.unobserved?.context === 'UNKNOWN',
  `unobserved model/request/token/cache/context fields must stay UNKNOWN, got ${JSON.stringify(receipt)}`);
  expect(!JSON.stringify(receipt).includes(boundId) && !JSON.stringify(receipt).includes(cwd) && !/prompt|command/i.test(JSON.stringify(receipt)),
    `receipt must not expose the agent id, cwd, prompt, or command, got ${JSON.stringify(receipt)}`);
  cleanup();
  console.log('ok   only an exact controller registration binds a worker, with a bounded allowance and sanitized receipt');
}

// ---------------------------------------------------------------- controller conflicts, malformed records, and legacy migration

{
  const { home, cleanup } = fakeHome();
  const cwd = root;
  const id = 'conflict-agent';
  runControl(['register', '--agent-id', id, '--budget', '2'], { home, budget: 3, cwd });
  const duplicate = runControl(['register', '--agent-id', id, '--budget', '99', '--allowance', '4'], { home, budget: 3, cwd });
  expect(duplicate.status === 2 && duplicate.stderr.trim() === 'dispatch-guard CONFLICT',
    `a conflicting registration must return a concise nonsecret failure, got ${duplicate.status}/${JSON.stringify(duplicate.stderr)}`);
  const conflict = parseOut(runControl(['receipt', '--agent-id', id], { home, budget: 3, cwd }));
  expect(conflict?.measurement?.declaredBudget === 2 && conflict?.measurement?.allowance === 2,
    `a conflicting registration must not enlarge the first binding, got ${JSON.stringify(conflict)}`);

  const malformedId = 'malformed-agent';
  const state = join(home, '.claude', 'code-ops', 'dispatch', stateKey(cwd));
  mkdirSync(state, { recursive: true });
  writeFileSync(join(state, `${stateKey(malformedId)}.binding.json`), '{not json');
  const malformed = parseOut(runHook(subagentCall(malformedId, { cwd }), { home, budget: 3 }));
  expect(malformed?.hookSpecificOutput?.permissionDecision === 'deny' && /binding is malformed/i.test(malformed?.hookSpecificOutput?.permissionDecisionReason ?? ''),
    `a malformed explicit binding must fail closed, got ${JSON.stringify(malformed)}`);
  // The denial states the mechanical fix: report now, then re-dispatch under a new id bound
  // with the exact register command.
  const malformedReason = malformed?.hookSpecificOutput?.permissionDecisionReason ?? '';
  expect(malformedReason.includes('Return your report now with the checkpoint: ')
    && malformedReason.includes(`node "${hook}" register --agent-id <new agent id> --budget <rounds>`),
    `a malformed binding denial must state the fix, got ${JSON.stringify(malformed)}`);
  const malformedWarn = parseOut(runHook(subagentCall(malformedId, { cwd }), { home, budget: 3, guard: 'warn' }));
  expect(malformedWarn?.hookSpecificOutput?.permissionDecision === 'deny',
    `warn mode must not fail open a malformed explicit binding, got ${JSON.stringify(malformedWarn)}`);
  const invalidReceipt = parseOut(runControl(['receipt', '--agent-id', malformedId], { home, budget: 3, cwd }));
  expect(invalidReceipt?.measurement?.status === 'INVALID' && invalidReceipt?.measurement?.calls === 'UNKNOWN',
    `a malformed binding receipt must not invent measurements, got ${JSON.stringify(invalidReceipt)}`);

  const legacyId = 'legacy-agent';
  const legacy = join(home, '.claude', 'code-ops', 'dispatch', legacySlug(cwd));
  mkdirSync(legacy, { recursive: true });
  writeFileSync(join(legacy, `${legacySlug(legacyId)}.rounds`), '.'.repeat(59));
  const migrated = parseOut(runHook(subagentCall(legacyId, { cwd }), { home, budget: 40 }));
  expect(migrated?.hookSpecificOutput?.permissionDecision === 'deny', `a legacy count of 59 must deny on its next call, the 60-call stop, after hashed-state rollout, got ${JSON.stringify(migrated)}`);
  const invalid = runControl(['register', '--agent-id', 'invalid-agent', '--budget', '0'], { home, budget: 3, cwd });
  expect(invalid.status === 2 && invalid.stderr.trim() === 'dispatch-guard INVALID_ARGUMENT',
    `an invalid registration must return a concise nonsecret failure, got ${invalid.status}/${JSON.stringify(invalid.stderr)}`);
  const unavailable = runControl(['register', '--agent-id', 'unavailable-agent', '--budget', '2'], { home: hook, budget: 3, cwd });
  expect(unavailable.status === 2 && unavailable.stderr.trim() === 'dispatch-guard UNAVAILABLE',
    `an unavailable controller state directory must fail nonzero and sanitized, got ${unavailable.status}/${JSON.stringify(unavailable.stderr)}`);
  cleanup();
  console.log('ok   conflicting and malformed registrations never enlarge a budget, and legacy counters retain their stop');
}

// ---------------------------------------------------------------- bound cap and concurrent registration isolation

{
  const { home, cleanup } = fakeHome();
  const cwd = root;
  for (const id of ['bound-A', 'bound-B']) runControl(['register', '--agent-id', id, '--budget', '99', '--allowance', '4'], { home, budget: 3, cwd });
  // A fallback of 3 stops at call 4, so the bound cap permits 3 calls whatever the registration asks.
  for (let i = 0; i < 3; i++) {
    for (const id of ['bound-A', 'bound-B']) {
      const out = parseOut(runHook(subagentCall(id, { cwd }), { home, budget: 3 }));
      expect(out?.hookSpecificOutput?.permissionDecision !== 'deny', `concurrent bound counters must not share a cap for ${id}, got ${JSON.stringify(out)}`);
    }
  }
  for (const id of ['bound-A', 'bound-B']) {
    const stopped = parseOut(runHook(subagentCall(id, { cwd }), { home, budget: 3 }));
    expect(stopped?.hookSpecificOutput?.permissionDecision === 'deny', `the bound cap must not exceed the legacy fallback cap for ${id}, got ${JSON.stringify(stopped)}`);
    const view = parseOut(runControl(['read', '--agent-id', id], { home, budget: 3, cwd }));
    expect(view?.measurement?.effectiveBudget === 'UNKNOWN' && view?.measurement?.allowance === 4,
      `the read view must expose the declared allowance without inventing a hook-environment effective budget for ${id}, got ${JSON.stringify(view)}`);
  }
  cleanup();
  console.log('ok   concurrent registered workers stay isolated and their allowance cannot extend the legacy cap');
}

// ---------------------------------------------------------------- a capped bound budget is reported, never silent

{
  const { home, cleanup } = fakeHome();
  const cwd = root;
  // The 40-round default stops at call 60, so a 90-round registration warns at 57 and denies from 60.
  const capped = runControl(['register', '--agent-id', 'capped-90', '--budget', '90'], { home, cwd });
  expect(capped.status === 0 && capped.stdout === ''
    && /^dispatch-guard CAPPED: the 90-round budget exceeds the 60-call stop of the 40-round default, so the hook warns at 57 and denies from call 60\./.test(capped.stderr),
    `a bound budget above the unregistered stop must report the cap on stderr, got ${capped.status}/${capped.stdout}/${capped.stderr}`);
  const inside = runControl(['register', '--agent-id', 'inside-40', '--budget', '40'], { home, cwd });
  expect(inside.status === 0 && inside.stdout === '' && inside.stderr === '', `a bound budget inside the stop must register silently, got ${inside.status}/${inside.stderr}`);
  // A fallback of 4 stops at call 6, so a 10-round registration warns at 3 and names both budgets.
  runControl(['register', '--agent-id', 'capped-10', '--budget', '10'], { home, budget: 4, cwd });
  const calls = [];
  for (let i = 0; i < 6; i++) calls.push(parseOut(runHook(subagentCall('capped-10', { cwd }), { home, budget: 4 })));
  const warning = contextOf(calls[2]) ?? '';
  expect(calls[0] === null && calls[1] === null && /controller-bound 3-round budget \(registered 10, capped by the 4-round default's stop\)/.test(warning)
    && warning.includes('from call 6'), `a capped binding must warn at its effective budget and name the registered one, got ${JSON.stringify(calls.slice(0, 3))}`);
  expect(calls[5]?.hookSpecificOutput?.permissionDecision === 'deny', `a capped binding must still deny at the unregistered stop, got ${JSON.stringify(calls[5])}`);
  cleanup();
  console.log('ok   a bound budget above the unregistered stop is capped and reported at register and at the warning');
}

// ---------------------------------------------------------------- registered counter I/O fails closed

{
  const { home, cleanup } = fakeHome();
  const cwd = root;
  const id = 'bound-counter-unavailable';
  runControl(['register', '--agent-id', id, '--budget', '2'], { home, budget: 3, cwd });
  runHook(subagentCall(id, { cwd }), { home, budget: 3 });
  const roundPath = join(home, '.claude', 'code-ops', 'dispatch', stateKey(cwd), `${stateKey(id)}.rounds`);
  rmSync(roundPath, { force: true });
  mkdirSync(roundPath);
  const unavailable = parseOut(runHook(subagentCall(id, { cwd }), { home, budget: 3 }));
  expect(unavailable?.hookSpecificOutput?.permissionDecision === 'deny' && /counter is unavailable/i.test(unavailable?.hookSpecificOutput?.permissionDecisionReason ?? ''),
    `a registered counter I/O failure must deny instead of bypassing its cap, got ${JSON.stringify(unavailable)}`);
  const counterReason = unavailable?.hookSpecificOutput?.permissionDecisionReason ?? '';
  expect(counterReason.includes(join(home, '.claude', 'code-ops', 'dispatch', stateKey(cwd)))
    && counterReason.includes(`Return your report now with the checkpoint: `)
    && counterReason.includes(`node "${hook}" register --agent-id <new agent id> --budget <rounds>`),
    `an unavailable counter denial must name its directory and state the fix, got ${JSON.stringify(counterReason)}`);
  const receipt = parseOut(runControl(['receipt', '--agent-id', id], { home, cwd }));
  expect(receipt?.measurement?.status === 'UNAVAILABLE' && receipt?.measurement?.calls === 'UNKNOWN',
    `a receipt must report unavailable counter state as UNKNOWN, got ${JSON.stringify(receipt)}`);
  cleanup();
  console.log('ok   a registered counter I/O failure denies and its receipt stays unknown');
}

// ---------------------------------------------------------------- the context ceiling gate

// A one-line Claude transcript whose last assistant usage record sums to `context` tokens.
function transcriptAt(dir, context, name = 'transcript.jsonl') {
  const path = join(dir, name);
  writeFileSync(path, JSON.stringify({
    type: 'assistant',
    message: { id: 'msg_1', model: 'claude-test', usage: {
      input_tokens: 1000, cache_read_input_tokens: context - 1000, cache_creation_input_tokens: 0, output_tokens: 5,
    } },
  }) + '\n');
  return path;
}

{
  const { home, cleanup } = fakeHome();
  const dir = mkdtempSync(join(tmpdir(), 'dispatch-ceiling-'));
  const cwd = root;
  const session = 'sess-ceil';
  const clean = { description: 'build it', prompt: FULL_BRIEF, subagent_type: 'code-ops-suite:implementer', effort: 'high' };
  const dispatchAt = (context, opts = {}, sessionId = session) => runHook(dispatchCall(clean, {
    cwd, session_id: sessionId, transcript_path: transcriptAt(dir, context, `t-${context}.jsonl`),
  }), { home, ceiling: '300000', ...opts });
  const skillAt = (context, skill) => runHook({
    hook_event_name: 'PreToolUse', cwd, session_id: session, tool_name: 'Skill', tool_use_id: 'tu-3',
    tool_input: { skill, args: 'assess' }, transcript_path: transcriptAt(dir, context, `s-${context}.jsonl`),
  }, { home, ceiling: '300000' });

  // With the variable unset the gate is off on a non-Grok host, whatever the context size.
  let r = dispatchAt(320_000, { ceiling: undefined }, 'sess-default-off');
  expect(r.status === 0 && r.stdout === '', `with CODE_OPS_CONTEXT_CEILING unset a 320,000-token dispatch must be allowed, got ${JSON.stringify(r.stdout)}`);

  // Under the ceiling a clean dispatch stays silent; at and past it, it denies.
  r = dispatchAt(290_000);
  expect(r.status === 0 && r.stdout === '', `a clean dispatch under the ceiling must be silent, got ${JSON.stringify(r.stdout)}`);
  let out = parseOut(dispatchAt(310_000));
  let reason = reasonOf(out) ?? '';
  expect(out?.hookSpecificOutput?.permissionDecision === 'deny', `a dispatch past the ceiling must deny, got ${JSON.stringify(out)}`);
  expect(/about 10,000 tokens past the 300,000-token context ceiling/.test(reason)
    && reason.includes('/code-ops-suite:handoff assess (CONTINUE, COMPACT, or HANDOFF) before dispatching new work')
    && /unlocks dispatch until the next 150,000-token band/.test(reason),
  `the ceiling reason must name the overage, the assessment, and the band unlock, got ${reason}`);
  expect(!/\/compact|stay blocked/i.test(reason), `a non-Grok ceiling reason must not tell the operator to run /compact, got ${reason}`);
  expect(reason.includes(`\`node "${hook}" assessed --session ${session} --band 1\`.`),
    `the ceiling reason must carry the exact CLI unlock command, got ${reason}`);
  out = parseOut(dispatchAt(300_000));
  expect(out?.hookSpecificOutput?.permissionDecision === 'deny', `exactly the ceiling must deny, got ${JSON.stringify(out)}`);
  out = parseOut(dispatchAt(310_000, { guard: 'warn' }));
  expect(/context ceiling/.test(contextOf(out) ?? '') && !Object.hasOwn(out?.hookSpecificOutput ?? {}, 'permissionDecision'),
    `warn mode must downgrade the ceiling deny to an advisory, got ${JSON.stringify(out)}`);

  // A non-handoff skill unlocks nothing; the handoff skill records the band and unlocks it.
  expect(skillAt(310_000, 'code-ops-suite:repo-docs').stdout === '', 'another skill call must stay silent');
  expect(parseOut(dispatchAt(310_000))?.hookSpecificOutput?.permissionDecision === 'deny', 'another skill must not unlock dispatch');
  r = skillAt(310_000, 'code-ops-suite:handoff');
  expect(r.status === 0 && r.stdout === '', `the handoff skill call itself must be silent, got ${JSON.stringify(r.stdout)}`);
  const marker = join(home, '.claude', 'code-ops', 'dispatch', stateKey(cwd), `${stateKey(session)}.assessed.json`);
  let stored = null;
  try { stored = JSON.parse(readFileSync(marker, 'utf8')); } catch { /* checked below */ }
  expect(stored?.version === 1 && stored?.band === 1, `the handoff skill must record band 1, got ${JSON.stringify(stored)}`);
  r = dispatchAt(440_000);
  expect(r.stdout === '', `an assessed band must unlock dispatch until the next band, got ${JSON.stringify(r.stdout)}`);

  // The next 150,000-token band re-gates, with the new band in the unlock command.
  out = parseOut(dispatchAt(460_000));
  expect(out?.hookSpecificOutput?.permissionDecision === 'deny' && (reasonOf(out) ?? '').includes(`--session ${session} --band 2`),
    `the next band must re-gate and name band 2, got ${JSON.stringify(out)}`);

  // The CLI verb unlocks from the project root, only ever raises the marker, and validates input.
  r = runControl(['assessed', '--session', session, '--band', '2'], { home, cwd });
  expect(r.status === 0 && r.stdout === '', `the assessed verb must be silent on success, got ${r.status}/${r.stdout}/${r.stderr}`);
  expect(dispatchAt(460_000).stdout === '', 'the CLI assessment must unlock band 2');
  runControl(['assessed', '--session', session, '--band', '1'], { home, cwd });
  expect(dispatchAt(460_000).stdout === '', 'a lower CLI band must never lower the recorded assessment');
  expect(skillAt(310_000, 'code-ops-suite:handoff').stdout === '' && dispatchAt(460_000).stdout === '',
    'a lower handoff-skill band must never lower the recorded assessment');
  for (const args of [
    ['assessed', '--session', session],
    ['assessed', '--session', session, '--band', '0'],
    ['assessed', '--session', session, '--band', 'two'],
    ['assessed', '--session', 'bad session', '--band', '1'],
    ['assessed', '--band', '1'],
  ]) {
    const bad = runControl(args, { home, cwd });
    expect(bad.status === 2 && bad.stderr.trim() === 'dispatch-guard INVALID_ARGUMENT',
      `invalid assessed arguments must fail concisely, got ${bad.status}/${JSON.stringify(bad.stderr)} for ${args.join(' ')}`);
  }

  // A second session in the same project is gated on its own.
  out = parseOut(dispatchAt(460_000, {}, 'sess-other'));
  expect(out?.hookSpecificOutput?.permissionDecision === 'deny', `another session must not inherit an assessment, got ${JSON.stringify(out)}`);

  // CODE_OPS_CONTEXT_CEILING: off values disable, an integer of at least 150,000 overrides, and
  // anything else reads as the host default, which is off on a non-Grok host.
  for (const value of ['off', '0', 'false', 'OFF']) {
    expect(dispatchAt(900_000, { ceiling: value }, 'sess-env').stdout === '', `CODE_OPS_CONTEXT_CEILING=${value} must disable the gate`);
  }
  expect(dispatchAt(460_000, { ceiling: '500000' }, 'sess-env').stdout === '', 'an overridden ceiling must admit context under it');
  out = parseOut(dispatchAt(510_000, { ceiling: '500000' }, 'sess-env'));
  expect(/about 10,000 tokens past the 500,000-token context ceiling/.test(reasonOf(out) ?? ''), `an overridden ceiling must gate at its own value, got ${JSON.stringify(out)}`);
  out = parseOut(dispatchAt(160_000, { ceiling: '150000' }, 'sess-env'));
  expect(out?.hookSpecificOutput?.permissionDecision === 'deny', `the 150,000 minimum override must gate, got ${JSON.stringify(out)}`);
  for (const value of ['abc', '100000', '2.5', '-400000', '']) {
    expect(dispatchAt(900_000, { ceiling: value }, 'sess-env').stdout === '', `CODE_OPS_CONTEXT_CEILING=${JSON.stringify(value)} must read as off on a non-Grok host`);
  }

  // The ceiling and a wide type deny together in one reason; the off switch silences both.
  out = parseOut(runHook(dispatchCall({ prompt: 'Round budget: 5', subagent_type: 'general-purpose' }, {
    cwd, session_id: 'sess-both', transcript_path: transcriptAt(dir, 310_000, 'both.jsonl'),
  }), { home, ceiling: '300000' }));
  reason = reasonOf(out) ?? '';
  expect(/context ceiling/.test(reason) && /general-purpose/.test(reason), `one deny must carry both reasons, got ${reason}`);
  expect(dispatchAt(900_000, { guard: 'off' }, 'sess-both').stdout === '', 'CODE_OPS_DISPATCH_GUARD=off must silence the ceiling gate');

  // Fail open: unreadable context, an absent or unsafe session id, and subagent calls.
  r = runHook(dispatchCall(clean, { cwd, session_id: session, transcript_path: join(dir, 'missing.jsonl') }), { home });
  expect(r.status === 0 && r.stdout === '', `an unreadable transcript must fail open, got ${JSON.stringify(r.stdout)}`);
  writeFileSync(join(dir, 'no-usage.jsonl'), JSON.stringify({ type: 'user', message: { content: 'hi' } }) + '\n');
  r = runHook(dispatchCall(clean, { cwd, session_id: session, transcript_path: join(dir, 'no-usage.jsonl') }), { home });
  expect(r.status === 0 && r.stdout === '', `a transcript with no usage must fail open, got ${JSON.stringify(r.stdout)}`);
  for (const sessionId of [undefined, 'bad session id', '']) {
    r = runHook(dispatchCall(clean, { cwd, session_id: sessionId, transcript_path: transcriptAt(dir, 900_000, 'big.jsonl') }), { home });
    expect(r.status === 0 && r.stdout === '', `session id ${JSON.stringify(sessionId)} must fail open, got ${JSON.stringify(r.stdout)}`);
  }
  r = runHook(subagentCall('agent-ceil', { tool_name: 'Agent', tool_input: clean, transcript_path: transcriptAt(dir, 900_000, 'big.jsonl') }), { home });
  expect(r.status === 0 && r.stdout === '', `a subagent call must not meet the main-thread ceiling gate, got ${JSON.stringify(r.stdout)}`);

  // A compact boundary newer than the last usage record makes the pre-compaction size stale:
  // the context reads as unknown, and the first post-boundary usage record gates again.
  const boundary = JSON.stringify({ type: 'system', subtype: 'compact_boundary', content: 'Conversation compacted', compactMetadata: { trigger: 'manual', preTokens: 900_000 } }) + '\n';
  const compacted = join(dir, 'compacted.jsonl');
  writeFileSync(compacted, readFileSync(transcriptAt(dir, 900_000, 'pre.jsonl'), 'utf8') + boundary);
  r = runHook(dispatchCall(clean, { cwd, session_id: 'sess-compact', transcript_path: compacted }), { home });
  expect(r.status === 0 && r.stdout === '', `a stale pre-compaction size must not gate, got ${JSON.stringify(r.stdout)}`);
  writeFileSync(compacted, readFileSync(compacted, 'utf8') + readFileSync(transcriptAt(dir, 310_000, 'post.jsonl'), 'utf8'));
  out = parseOut(runHook(dispatchCall(clean, { cwd, session_id: 'sess-compact', transcript_path: compacted }), { home, ceiling: '300000' }));
  expect(out?.hookSpecificOutput?.permissionDecision === 'deny', `a post-boundary usage record past the ceiling must deny, got ${JSON.stringify(out)}`);

  // Grok: camelCase keys and `spawn_subagent`, whose schema has no agent-type field. The
  // ceiling still gates it; the missing type alone is not a wide-type deny.
  const grokSpawn = (context, sessionId, toolInput = { prompt: 'Round budget: 5' }) => runHook({
    hook_event_name: 'PreToolUse', hookEventName: 'pre_tool_use', sessionId, cwd,
    toolName: 'spawn_subagent', toolInput, transcriptPath: transcriptAt(dir, context, `g-${context}.jsonl`),
  }, { home, ceiling: '300000' });
  out = parseOut(grokSpawn(310_000, 'sess-grok'));
  reason = reasonOf(out) ?? '';
  expect(out?.hookSpecificOutput?.permissionDecision === 'deny' && /context ceiling/.test(reason) && !/unnamed type/i.test(reason),
    `a Grok spawn past the ceiling must deny on the ceiling alone, got ${JSON.stringify(out)}`);
  r = grokSpawn(290_000, 'sess-grok');
  expect(r.status === 0 && r.stdout === '', `a Grok spawn with no agent type under the ceiling must be silent, got ${JSON.stringify(r.stdout)}`);
  out = parseOut(grokSpawn(290_000, 'sess-grok', { prompt: 'Round budget: 5', subagent_type: 'general-purpose' }));
  expect(/general-purpose/.test(reasonOf(out) ?? ''), `a Grok spawn naming a wide type must still deny, got ${JSON.stringify(out)}`);
  out = parseOut(runHook(dispatchCall({ prompt: 'Round budget: 5' }, { cwd, session_id: session, transcript_path: transcriptAt(dir, 290_000, 'claude.jsonl') }), { home }));
  expect(/unnamed type/i.test(reasonOf(out) ?? ''), `a Claude Agent call with no subagent_type must still deny, got ${JSON.stringify(out)}`);

  rmSync(dir, { recursive: true, force: true });
  cleanup();
  console.log('ok   the context ceiling denies dispatch until a handoff assessment records the band, and each switch behaves');
}

// ---------------------------------------------------------------- ceiling assessment keyed by repository root
// A lead whose shell changes directory reports a different payload cwd on each call. The
// assessment marker keys on the repository root (nearest ancestor holding `.git`), so an
// assessment recorded from a subdirectory unlocks a dispatch from the root, and another repository
// root stays gated on its own.

{
  const { home, cleanup } = fakeHome();
  const dir = mkdtempSync(join(tmpdir(), 'dispatch-stateroot-'));
  const repoA = join(dir, 'repo-a');
  const repoB = join(dir, 'repo-b');
  const sub = join(repoA, 'pkg', 'deep');
  mkdirSync(sub, { recursive: true });
  mkdirSync(repoB, { recursive: true });
  // `.git` is a file in a worktree and a directory in a clone; the walk accepts both.
  writeFileSync(join(repoA, '.git'), 'gitdir: elsewhere\n');
  mkdirSync(join(repoB, '.git'));
  const session = 'sess-stateroot';
  const clean = { description: 'build it', prompt: FULL_BRIEF, subagent_type: 'code-ops-suite:implementer', effort: 'high' };
  const dispatchFrom = (cwd, context = 310_000) => runHook(dispatchCall(clean, {
    cwd, session_id: session, transcript_path: transcriptAt(dir, context, `t-${context}.jsonl`),
  }), { home, ceiling: '300000' });
  const denied = (r) => parseOut(r)?.hookSpecificOutput?.permissionDecision === 'deny';

  expect(denied(dispatchFrom(repoA)), 'a dispatch past the ceiling must deny before any assessment');
  const skill = runHook({
    hook_event_name: 'PreToolUse', cwd: sub, session_id: session, tool_name: 'Skill', tool_use_id: 'tu-root',
    tool_input: { skill: 'code-ops-suite:handoff', args: 'assess' }, transcript_path: transcriptAt(dir, 310_000, 's-310000.jsonl'),
  }, { home, ceiling: '300000' });
  expect(skill.status === 0 && skill.stdout === '', `the handoff skill call from a subdirectory must be silent, got ${JSON.stringify(skill.stdout)}`);
  expect(dispatchFrom(repoA).stdout === '', 'an assessment recorded from a subdirectory must unlock a dispatch from the repository root');
  expect(dispatchFrom(sub).stdout === '', 'the same assessment must unlock a dispatch from the subdirectory itself');
  expect(denied(dispatchFrom(repoB)), 'another repository root must not inherit the assessment');

  // The CLI verb run from a subdirectory lands on the same marker.
  expect(denied(dispatchFrom(repoA, 460_000)), 'the next band must re-gate from the repository root');
  const cli = runControl(['assessed', '--session', session, '--band', '2'], { home, cwd: sub });
  expect(cli.status === 0 && cli.stdout === '', `the assessed verb from a subdirectory must succeed, got ${cli.status}/${cli.stderr}`);
  expect(dispatchFrom(repoA, 460_000).stdout === '', 'a CLI assessment from a subdirectory must unlock a dispatch from the repository root');

  // No `.git` anywhere above the cwd: the cwd itself keys the marker, as before.
  const loose = join(dir, 'loose');
  mkdirSync(loose);
  runControl(['assessed', '--session', session, '--band', '1'], { home, cwd: loose });
  expect(existsSync(join(home, '.claude', 'code-ops', 'dispatch', stateKey(loose), `${stateKey(session)}.assessed.json`)),
    'a cwd with no repository root above it must key its own marker');

  rmSync(dir, { recursive: true, force: true });
  cleanup();
  console.log('ok   a ceiling assessment recorded from a subdirectory unlocks the repository root, and another root stays gated');
}

// ---------------------------------------------------------------- Grok: host ceiling and child-session counter

{
  const { home, cleanup } = fakeHome();
  const dir = mkdtempSync(join(tmpdir(), 'dispatch-grok-'));
  const cwd = root;
  // Grok's session log: cumulative usage snapshots whose inputTokens is the resident context.
  const updatesAt = (context) => {
    mkdirSync(join(dir, String(context)), { recursive: true });
    const path = join(dir, String(context), 'updates.jsonl');
    writeFileSync(path, JSON.stringify({ timestamp: 1, params: { update: { prompt_id: 'p1', usage: {
      inputTokens: context, cachedReadTokens: 10, cacheCreationTokens: 0, outputTokens: 5, totalTokens: context + 5,
    } } } }) + '\n');
    return path;
  };
  const spawnAt = (context, opts = {}) => runHook({
    hook_event_name: 'PreToolUse', hookEventName: 'pre_tool_use', sessionId: 'sess-grok-host', cwd,
    toolName: 'spawn_subagent', toolInput: { prompt: 'Round budget: 5' }, transcriptPath: updatesAt(context),
  }, { home, grok: true, ...opts });

  // Grok bills double above 200,000 tokens, so its default ceiling sits there; the override wins.
  let out = parseOut(spawnAt(210_000));
  expect(/^Dispatch guard: Run \/compact\./.test(reasonOf(out) ?? '') && /about 10,000 tokens past the 200,000-token context ceiling/.test(reasonOf(out) ?? ''),
    `a Grok spawn past 200,000 must deny at the Grok ceiling and lead with /compact, got ${JSON.stringify(out)}`);
  let r = spawnAt(190_000);
  expect(r.status === 0 && r.stdout === '', `a Grok spawn under 200,000 must be silent, got ${JSON.stringify(r.stdout)}`);
  expect(spawnAt(210_000, { ceiling: '300000' }).stdout === '', 'CODE_OPS_CONTEXT_CEILING must override the Grok default');
  const lib = await import(pathToFileURL(join(root, 'scripts', 'transcript-lib.mjs')).href);
  expect(lib.contextCeiling('', true) === 200_000 && lib.contextCeiling('', false) === null
    && lib.contextCeiling('junk', false) === null && lib.contextCeiling('300000', false) === 300_000
    && lib.contextCeiling('250000', true) === 250_000 && lib.contextCeiling('off', true) === null,
  'contextCeiling must default to 200,000 on Grok and off elsewhere, and honour the override');

  // The resident size is the last main-model iteration when a server-side advisor call made the
  // top-level usage a sum; a record without iterations keeps the top-level figure.
  const usageTranscript = (name, usage) => {
    const path = join(dir, name);
    writeFileSync(path, JSON.stringify({ type: 'assistant', message: { id: 'msg_it', model: 'claude-test', usage } }) + '\n');
    return { transcript_path: path };
  };
  const iter = (type, input, cacheRead, cacheCreate) => ({ type, input_tokens: input, cache_read_input_tokens: cacheRead, cache_creation_input_tokens: cacheCreate });
  const flat = { input_tokens: 5, cache_read_input_tokens: 229_792, cache_creation_input_tokens: 0, output_tokens: 9 };
  expect(lib.residentContext(usageTranscript('it-advisor.jsonl', { ...flat, iterations: [
    iter('message', 3, 113_900, 61), iter('advisor_message', 900, 0, 0), iter('message', 5, 115_800, 28),
  ] }), { home }) === 115_833, 'an advisor turn must report the last message iteration, not the summed top level');
  expect(lib.residentContext(usageTranscript('it-flat.jsonl', flat), { home }) === 229_797, 'a record without iterations must keep the top-level sum');
  expect(lib.residentContext(usageTranscript('it-only-advisor.jsonl', { ...flat, iterations: [iter('advisor_message', 1, 2, 3)] }), { home }) === 229_797,
    'iterations with no message entry must keep the top-level sum');
  expect(lib.residentContext(usageTranscript('it-partial.jsonl', { ...flat, iterations: [iter('message', 3, 113_900, 61), { type: 'message', input_tokens: 'x' }] }), { home }) === 113_964,
    'a malformed last iteration must fall back to the last well-formed message iteration');

  // No agent_id on Grok: a subagent's tool call carries subagentType and its child sessionId,
  // which keys the round counter; the main thread (no subagentType) is never counted.
  const budget = 2;
  const childCall = (sessionId) => runHook({
    hook_event_name: 'PreToolUse', hookEventName: 'pre_tool_use', sessionId, cwd, subagentType: 'code-ops-suite-implementer',
    toolName: 'read_file', toolInput: { path: 'a.txt' },
  }, { home, budget, grok: true });
  const seen = [];
  for (let i = 0; i < 3; i++) seen.push(parseOut(childCall('child-1')));
  expect(/2 tool rounds used against a 2-round budget/.test(contextOf(seen[budget - 1]) ?? ''),
    `a Grok subagent must warn at its budget, got ${JSON.stringify(seen[budget - 1])}`);
  expect(seen[2]?.hookSpecificOutput?.permissionDecision === 'deny',
    `a Grok subagent must stop at 1.5 times its budget (call 3), got ${JSON.stringify(seen[2])}`);
  expect(childCall('child-2').stdout === '', 'another Grok subagent must keep its own counter');
  for (let i = 0; i < budget * 2; i++) {
    r = runHook({ hook_event_name: 'PreToolUse', sessionId: 'main-grok', cwd, toolName: 'read_file', toolInput: {} }, { home, budget, grok: true });
    expect(r.stdout === '', `a Grok main-thread tool call must never be counted, got ${JSON.stringify(r.stdout)}`);
  }

  rmSync(dir, { recursive: true, force: true });
  cleanup();
  console.log('ok   Grok gates at its 200,000-token ceiling and counts rounds per child session');
}

// ---------------------------------------------------------------- the brief's Round budget binds

{
  const { home, cleanup } = fakeHome();
  const project = join(home, 'project');
  const leadTranscript = join(project, 'sess-1.jsonl');
  // The host layout: the lead transcript arrives as transcript_path, and the subagent's own
  // transcript sits under `<session id>/subagents/`, its first line the lead's brief.
  const transcriptOf = (id) => join(project, 'sess-1', 'subagents', `agent-${id}.jsonl`);
  const briefEntry = (id, content) => JSON.stringify({ parentUuid: null, isSidechain: true, agentId: id, type: 'user', message: { role: 'user', content } });
  const writeBrief = (id, content, rest = '') => {
    mkdirSync(dirname(transcriptOf(id)), { recursive: true });
    writeFileSync(transcriptOf(id), `${briefEntry(id, content)}\n${rest}`);
  };
  const briefCall = (id) => subagentCall(id, { transcript_path: leadTranscript });

  // Brief 60: silent to 59, warns at 60 as brief-bound, denies first at 90.
  writeBrief('brief-60', `${FULL_BRIEF.replace('Round budget: 25 tool rounds', 'Round budget: 60')}`);
  const outs = [];
  for (let i = 1; i <= 90; i++) outs.push(parseOut(runHook(briefCall('brief-60'), { home })));
  expect(outs.slice(0, 59).every((out) => out === null), `rounds 1-59 of a 60-round brief must be silent, got ${JSON.stringify(outs.slice(0, 59).find((o) => o !== null))}`);
  const warn60 = contextOf(outs[59]);
  expect(typeof warn60 === 'string' && warn60.includes('60 tool rounds used against a brief-bound 60-round budget') && warn60.includes('from call 90'),
    `a 60-round brief must warn at 60 and name stop call 90, got ${warn60}`);
  expect(typeof warn60 === 'string' && !warn60.includes('If your brief names a larger budget'), 'a brief-bound warning must not invite a larger brief budget');
  expect(typeof warn60 === 'string' && warn60.includes('Write a checkpoint to the brief\'s Report path (or the run folder) now:')
    && warn60.includes('If the unit can finish before call 90, finish it and keep the checkpoint current.')
    && /Otherwise start no new edit/.test(warn60) && !/Then return/.test(warn60),
  `a brief-bound warning must say finish before call 90 and not return unconditionally, got ${warn60}`);
  expect(outs.slice(0, 89).every((out) => out?.hookSpecificOutput?.permissionDecision !== 'deny'), 'no call before 90 may deny under a 60-round brief');
  expect(/90 tool rounds used, the hard stop at 1\.5 times the 60-round budget/.test(reasonOf(outs[89]) ?? ''), `call 90 must deny, got ${JSON.stringify(outs[89])}`);
  expect(contextOf(outs[79])?.includes('80 tool rounds used against a brief-bound 60-round budget'),
    `a 60-round brief warns again at 80 rather than stopping there, got ${JSON.stringify(outs[79])}`);
  console.log('ok   a 60-round brief warns at 60 and stops at 90, not at the 40-round default');

  // Above the maximum: clamped to 120, with one advisory on the first call only.
  writeBrief('brief-500', 'Scope: x\nRound budget: 500 rounds\n');
  const first = contextOf(parseOut(runHook(briefCall('brief-500'), { home })));
  expect(typeof first === 'string' && first.includes("brief's 500-round budget exceeds the 120-round maximum") && first.includes('uses 120'),
    `a brief above the maximum must clamp with an advisory, got ${first}`);
  const second = runHook(briefCall('brief-500'), { home });
  expect(second.stdout === '', `the clamp advisory must appear once, got ${second.stdout}`);
  const cache = JSON.parse(readFileSync(join(home, '.claude', 'code-ops', 'dispatch', stateKey('C:/fixture-project'), `${stateKey('brief-500')}.brief.json`), 'utf8'));
  expect(cache.budget === 120 && cache.status === 'CLAMPED' && !JSON.stringify(cache).includes('Scope'),
    `the cache must hold the clamped number and no brief text, got ${JSON.stringify(cache)}`);
  console.log('ok   a brief budget above 120 clamps to 120 with one advisory');

  // Zero and two different values keep the environment budget, with an advisory.
  for (const [id, content] of [['brief-zero', 'Round budget: 0'], ['brief-two', 'Round budget: 5\n- **Round budget:** 9']]) {
    writeBrief(id, content);
    const out = contextOf(parseOut(runHook(briefCall(id), { home, budget: 1 })));
    expect(typeof out === 'string' && out.includes('not one whole number from 1 to 120') && out.includes('1 tool rounds used against a 1-round budget'),
      `${id}: an invalid brief budget must fall back to the environment budget with an advisory, got ${out}`);
  }
  console.log('ok   a zero or conflicting brief budget keeps the environment budget with an advisory');

  // No Round budget line, a missing transcript, and a missing transcript_path keep the default.
  writeBrief('brief-none', 'Scope: x\nObjective: y');
  for (const [name, payload] of [['no line', briefCall('brief-none')], ['missing transcript', briefCall('brief-absent')], ['no transcript_path', subagentCall('brief-nopath')]]) {
    const runs = [1, 2, 3].map(() => parseOut(runHook(payload, { home, budget: 3 })));
    expect(runs[0] === null && runs[1] === null && contextOf(runs[2])?.includes('3 tool rounds used against a 3-round budget'),
      `${name}: must keep the environment budget silently, got ${JSON.stringify(runs)}`);
  }
  console.log('ok   no budget line or no readable transcript keeps the default budget');

  // A workflow agent's transcript sits under `subagents/workflows/<workflow id>/`; the flat file wins.
  const workflowTranscript = (id, wf = 'wf-1') => join(project, 'sess-1', 'subagents', 'workflows', wf, `agent-${id}.jsonl`);
  const writeWorkflowBrief = (id, content, wf) => {
    mkdirSync(dirname(workflowTranscript(id, wf)), { recursive: true });
    writeFileSync(workflowTranscript(id, wf), `${briefEntry(id, content)}\n`);
  };
  const runWorkflow = (id, calls, extraHook = hook) => {
    const dir = extraHook === hook ? null : dirname(extraHook);
    const outs = [];
    for (let i = 0; i < calls; i++) {
      const res = dir ? spawnSync('node', [extraHook], { input: JSON.stringify(briefCall(id)), encoding: 'utf8',
        env: { ...process.env, HOME: home, USERPROFILE: home, CODE_OPS_DISPATCH_GUARD: '', CODE_OPS_ROUND_BUDGET: '', CODE_OPS_RECEIPTS: receiptsFile } })
        : runHook(briefCall(id), { home });
      outs.push(parseOut(res));
    }
    return outs;
  };
  writeWorkflowBrief('wf-15', 'Scope: x\nRound budget: 15 tool rounds\n', 'wf-a');
  mkdirSync(join(project, 'sess-1', 'subagents', 'workflows', 'wf-empty'), { recursive: true });
  const wfOuts = runWorkflow('wf-15', 22);
  expect(wfOuts.slice(0, 14).every((out) => out === null), 'rounds 1-14 of a workflow agent with a 15-round brief must be silent');
  const wfWarn = contextOf(wfOuts[14]);
  expect(typeof wfWarn === 'string' && wfWarn.includes('15 tool rounds used against a brief-bound 15-round budget')
    && wfWarn.includes('(read from the workflow subagent transcript)') && wfWarn.includes('from call 22'),
  `a workflow agent's brief must bind 15 rounds and name its source, got ${wfWarn}`);
  expect(wfOuts.slice(0, 21).every((out) => out?.hookSpecificOutput?.permissionDecision !== 'deny'), 'no call before 22 may deny under a 15-round workflow brief');
  expect(/22 tool rounds used, the hard stop at 1\.5 times the 15-round budget/.test(reasonOf(wfOuts[21]) ?? ''), `call 22 must deny, got ${JSON.stringify(wfOuts[21])}`);
  writeBrief('flat-wins', 'Round budget: 5');
  writeWorkflowBrief('flat-wins', 'Round budget: 9', 'wf-a');
  const flatWarn = contextOf(runWorkflow('flat-wins', 5)[4]);
  expect(typeof flatWarn === 'string' && flatWarn.includes('5-round budget (read from the flat subagent transcript)'), `the flat file must win over a workflow copy, got ${flatWarn}`);
  const missing = [1, 2, 3].map(() => parseOut(runHook(briefCall('wf-nowhere'), { home, budget: 3 })));
  expect(missing[0] === null && missing[1] === null && contextOf(missing[2])?.includes('3 tool rounds used against a 3-round budget'),
    `a workflow directory without the agent must keep the default, got ${JSON.stringify(missing)}`);
  // Mutant: no workflows subtree search, so the 15-round brief reads as missing and the 40 default binds.
  const wfMutantDir = join(home, 'mutant-no-workflows');
  mkdirSync(wfMutantDir);
  const hookSource = readFileSync(hook, 'utf8');
  const wfMutated = hookSource.replace("join(dir, 'workflows')", "join(dir, 'no-workflows')");
  expect(wfMutated !== hookSource, 'the no-workflows mutation must change the hook source');
  writeFileSync(join(wfMutantDir, 'dispatch-guard.mjs'), wfMutated);
  copySiblings(wfMutantDir);
  writeWorkflowBrief('wf-mut', 'Scope: x\nRound budget: 15 tool rounds\n', 'wf-a');
  const mutantOuts = runWorkflow('wf-mut', 22, join(wfMutantDir, 'dispatch-guard.mjs'));
  expect(mutantOuts[21]?.hookSpecificOutput?.permissionDecision !== 'deny' && contextOf(mutantOuts[14]) === undefined,
    'the no-workflows mutant must leave the 15-round brief unbound, so the eval kills it');
  console.log('ok   a workflow agent brief under subagents/workflows binds its budget, the flat file wins, a missing file keeps 40, and the no-subtree mutant fails');

  // Array content blocks carry the brief too; later transcript text never moves the bound value.
  writeBrief('brief-late', [{ type: 'text', text: 'Round budget: 3' }]);
  runHook(briefCall('brief-late'), { home });
  writeBrief('brief-late', 'Round budget: 999', `${JSON.stringify({ type: 'user', message: { content: 'tool output: Round budget: 999' } })}\n`);
  const late = [2, 3].map(() => contextOf(parseOut(runHook(briefCall('brief-late'), { home }))));
  expect(late[0] === undefined && late[1]?.includes('3 tool rounds used against a brief-bound 3-round budget'),
    `a later "Round budget: 999" must not change the cached budget, got ${JSON.stringify(late)}`);
  console.log('ok   the first call binds the brief budget; later transcript text does not move it');

  // A controller binding outranks the brief and never reads it.
  writeBrief('brief-bound', 'Round budget: 60');
  runControl(['register', '--agent-id', 'brief-bound', '--budget', '2', '--allowance', '1'], { home, cwd: root });
  const boundOuts = [1, 2].map(() => contextOf(parseOut(runHook(subagentCall('brief-bound', { cwd: root, transcript_path: leadTranscript }), { home }))));
  expect(boundOuts[0] === undefined && boundOuts[1]?.includes('against a controller-bound 2-round budget'),
    `a register binding must override the brief, got ${JSON.stringify(boundOuts)}`);
  expect(!existsSync(join(home, '.claude', 'code-ops', 'dispatch', stateKey(root), `${stateKey('brief-bound')}.brief.json`)), 'a bound agent must not read its brief');
  console.log('ok   a controller binding overrides the brief budget');
  cleanup();
}

// ---------------------------------------------------------------- the off switch

{
  const { home, cleanup } = fakeHome();
  const budget = 2;
  for (const value of ['off', '0', 'false', 'OFF', 'False']) {
    for (let i = 0; i < budget * 3; i++) {
      const r = runHook(subagentCall(`agent-off-${value}`), { home, budget, guard: value });
      expect(r.status === 0 && r.stdout === '', `CODE_OPS_DISPATCH_GUARD=${value} must silence the counter, got ${JSON.stringify(r.stdout)}`);
    }
    const r = runHook(dispatchCall({ prompt: 'no budget here', subagent_type: 'general-purpose', model: 'haiku' }), { home, guard: value });
    expect(r.status === 0 && r.stdout === '', `CODE_OPS_DISPATCH_GUARD=${value} must silence the advisories, got ${JSON.stringify(r.stdout)}`);
  }
  for (const value of [undefined, 'on', '1', 'true', '']) {
    const r = runHook(dispatchCall({ prompt: 'no budget here', subagent_type: 'general-purpose', model: 'haiku' }), { home, guard: value });
    expect(r.status === 0 && r.stdout !== '', `unset or a non-off value leaves the hook on, got ${JSON.stringify(r.stdout)} for ${value}`);
  }
  cleanup();
  console.log('ok   off, 0, and false silence every branch; unset and non-off values leave it on');
}

// ---------------------------------------------------------------- an invalid budget falls back

{
  const { home, cleanup } = fakeHome();
  for (const bad of ['0', '-5', 'many', '2.5', '']) {
    const r = runHook(dispatchCall({ prompt: 'no budget here', subagent_type: 'general-purpose' }), { home, budget: bad });
    expect(r.stdout.includes('40 rounds'), `CODE_OPS_ROUND_BUDGET=${bad} must fall back to 40, got ${JSON.stringify(r.stdout)}`);
  }
  cleanup();
  console.log('ok   an invalid CODE_OPS_ROUND_BUDGET falls back to the 40-round default');
}

// ---------------------------------------------------------------- subagent git guard (behaviour 7)

{
  const { home, cleanup } = fakeHome();
  let calls = 0; // a fresh agent per call keeps the round counter under the hard stop
  const shell = (command, extra = {}, tool = 'Bash') => ({
    hook_event_name: 'PreToolUse', session_id: 'sess-G', cwd: 'C:/fixture-project',
    tool_name: tool, tool_input: { command }, tool_use_id: 'tu-g', agent_id: `agent-G${calls++}`, ...extra,
  });
  const out = (r) => parseOut(r)?.hookSpecificOutput;

  for (const command of ['git stash', 'git stash push -u', 'git stash pop', 'git checkout main', 'git switch -c topic',
    'git reset --hard', 'git restore src/a.mjs', 'git clean -fd', '/usr/bin/git.exe reset', 'GIT_DIR=x git checkout .',
    'git -c core.pager=cat -C repo --no-pager reset', 'git --git-dir=.git --work-tree=. clean -f',
    'cd a && git -C b reset --hard', 'echo ok; git stash', 'git status | git checkout .',
    '(cd sub && git stash)', '(git reset)', '{ git stash; }', 'if true; then git checkout -- x; fi',
    'for f in a; do git restore "$f"; done', 'sleep 1 & git stash', '& git stash', 'git -C repo \\\n  reset --hard',
    'git -C repo \\\r\n  reset --hard', 'git merge topic', 'git rebase main', 'git pull', 'git cherry-pick abc', 'git am x.patch',
    'git pull --autostash', 'git log --autostash', 'git --config-env core.x=Y stash', '! git reset', 'time git stash']) {
    const o = out(runHook(shell(command), { home }));
    expect(o?.permissionDecision === 'deny' && o.permissionDecisionReason.startsWith('Subagent git guard: `git ')
      && o.permissionDecisionReason.includes('git worktree add'), `a subagent \`${command}\` must be denied, got ${JSON.stringify(o)}`);
  }
  const verbs = ['checkout', 'switch', 'reset', 'restore', 'clean', 'stash', 'merge', 'rebase', 'pull', 'cherry-pick', 'am'];
  for (const verb of verbs) {
    const o = out(runHook(shell(`git ${verb}`), { home }));
    expect(o?.permissionDecisionReason?.includes(`\`git ${verb}\` rewrites`), `the denial must name git ${verb}, got ${JSON.stringify(o)}`);
  }
  console.log('ok   a subagent shell call to a tree-rewriting git verb is denied in every segment and option form');

  for (const command of ['git stash list', 'git stash show -p', 'git status', 'git diff', 'git show HEAD:src/a.mjs', 'git log --oneline',
    'git worktree add ../scratch HEAD', 'echo git reset', 'echo "git stash"', 'ls && git branch',
    'git merge-base HEAD main', 'git rebase --help', 'git reset -h', 'git stash --help', 'git clean -n', 'git clean -nd',
    'git clean --dry-run -f', 'git clean -fdn', 'git status 2>&1 | head', '(cd sub && git status)']) {
    const r = runHook(shell(command), { home });
    expect(r.status === 0 && r.stdout === '', `a subagent \`${command}\` must pass, got ${JSON.stringify(r.stdout)}`);
  }
  for (const tool of ['Read', 'Write']) {
    const r = runHook({ ...shell('git stash'), tool_name: tool, tool_input: { file_path: 'a.txt', content: 'git stash' } }, { home });
    expect(r.stdout === '', `${tool} must not be inspected, got ${JSON.stringify(r.stdout)}`);
  }
  console.log('ok   read-only git, worktree add, echoed text, and non-shell tools pass');

  const main = runHook(shell('git stash', { agent_id: undefined }), { home });
  expect(main.status === 0 && main.stdout === '', `the main thread may stash, got ${JSON.stringify(main.stdout)}`);
  const grok = out(runHook({ hookEventName: 'pre_tool_use', hook_event_name: 'PreToolUse', sessionId: 'sess-GK', cwd: 'C:/fixture-project',
    toolName: 'run_terminal_command', toolInput: { command: 'git reset --hard' }, subagentType: 'implementer', agent_id: undefined }, { home, grok: true }));
  expect(grok?.permissionDecision === 'deny' && grok.permissionDecisionReason.includes('Subagent git guard:'), `a Grok subagent must be denied, got ${JSON.stringify(grok)}`);
  const pwsh = out(runHook({ ...shell('git stash'), tool_name: 'PowerShell' }, { home }));
  expect(pwsh?.permissionDecision === 'deny', `a subagent PowerShell call must be denied, got ${JSON.stringify(pwsh)}`);
  console.log('ok   the main thread is untouched, and Grok and PowerShell subagent calls are denied');

  for (const value of ['off', '0', 'FALSE']) {
    const r = runHook(shell('git stash'), { home, env: { CODE_OPS_SUBAGENT_GIT: value } });
    expect(r.status === 0 && r.stdout === '', `CODE_OPS_SUBAGENT_GIT=${value} must allow, got ${JSON.stringify(r.stdout)}`);
  }
  const wholeOff = runHook(shell('git stash'), { home, guard: 'off' });
  expect(wholeOff.stdout === '', `CODE_OPS_DISPATCH_GUARD=off must allow, got ${JSON.stringify(wholeOff.stdout)}`);
  console.log('ok   CODE_OPS_SUBAGENT_GIT off values and the whole-hook switch allow the call');

  const warn = out(runHook(shell('git stash'), { home, guard: 'warn' }));
  expect(warn?.permissionDecision === undefined && warn?.additionalContext?.includes('Subagent git guard:'),
    `warn mode must give advisory context, got ${JSON.stringify(warn)}`);
  console.log('ok   warn mode downgrades the git guard to advisory context');

  const cwd = 'C:/fixture-git-round';
  const child = out(runHook(shell('git clean -fd', { cwd, agent_id: 'agent-GR' }), { home, budget: 1 }));
  expect(child?.permissionDecision === 'deny' && child.permissionDecisionReason.includes('Subagent git guard:')
    && child.permissionDecisionReason.includes('1 tool rounds used'), `a denied call must merge the round advisory, got ${JSON.stringify(child)}`);
  expect(readFileSync(join(home, '.claude', 'code-ops', 'dispatch', stateKey(cwd), `${stateKey('agent-GR')}.rounds`)).length === 1,
    'the denied call must count as one round');
  console.log('ok   a denied git call counts one round and merges the round advisory');
  cleanup();
}

// ---------------------------------------------------------------- legacy path deny (behaviour 6)

// A throwaway repository whose hub lists one removed legacy root (docs/old, forwarded to hub/new),
// one relocated root, and a second removed root with no forwarding entry.
function legacyRepo({ manifest, forwarding = true, noManifest = false, generators = true } = {}) {
  const repo = mkdtempSync(join(tmpdir(), 'legacy-repo-'));
  mkdirSync(join(repo, '.git'));
  if (generators) {
    mkdirSync(join(repo, 'scripts'));
    for (const name of ['build-codex-marketplace.mjs', 'build-opencode-dist.mjs']) writeFileSync(join(repo, 'scripts', name), '');
  }
  const system = join(repo, 'hub', '98 System');
  mkdirSync(system, { recursive: true });
  const evidence = [{ kind: 'external', ref: 'fixture' }];
  if (!noManifest) writeFileSync(join(system, 'DOCS_MANIFEST.json'), manifest ?? JSON.stringify({
    version: 3, hub: 'hub', recordCollections: [],
    legacyPaths: [
      { path: 'docs/old', disposition: 'removed', requiredBy: evidence },
      { path: 'docs/orphan', disposition: 'removed', requiredBy: evidence },
      { path: 'docs/moved', disposition: 'relocated', target: 'hub/moved', requiredBy: evidence },
    ],
  }));
  if (forwarding) {
    writeFileSync(join(system, 'FORWARDING.json'), JSON.stringify({
      version: 1, forwards: [{ from: 'docs/old', to: 'hub/new', movedAt: '2026-09-30', reason: 'vault move' }],
    }));
  }
  return { repo, cleanup: () => rmSync(repo, { recursive: true, force: true }) };
}

{
  const { home, cleanup } = fakeHome();
  const fixture = legacyRepo();
  const edit = (tool, input, extra = {}) => ({
    hook_event_name: 'PreToolUse', session_id: 'sess-L', cwd: fixture.repo, tool_name: tool, tool_input: input, ...extra,
  });
  const denial = (r) => parseOut(r)?.hookSpecificOutput;

  const deny = denial(runHook(edit('Write', { file_path: 'docs/old/guide/a.md', content: 'x' }), { home }));
  expect(deny?.permissionDecision === 'deny' && deny.hookEventName === 'PreToolUse'
    && deny.permissionDecisionReason.includes('docs/old') && deny.permissionDecisionReason.includes('hub/new/guide/a.md'),
  `a Write under a removed root must be denied with the root and its forwarded path, got ${JSON.stringify(deny)}`);
  console.log('ok   an edit under a removed legacy root is denied, naming the root and the forwarded path');

  const absolute = denial(runHook(edit('Edit', { file_path: join(fixture.repo, 'docs', 'old', 'b.md'), old_string: 'a', new_string: 'b' }), { home }));
  expect(absolute?.permissionDecision === 'deny', `an absolute path under the root must be denied, got ${JSON.stringify(absolute)}`);
  const folded = denial(runHook(edit('NotebookEdit', { notebook_path: 'docs/old/n.ipynb' }), { home }));
  expect(folded?.permissionDecision === 'deny', `NotebookEdit must be denied, got ${JSON.stringify(folded)}`);
  const patch = denial(runHook(edit('apply_patch', { input: '*** Begin Patch\n*** Update File: docs/old/c.md\n@@\n-a\n+b\n*** End Patch' }), { home }));
  expect(patch?.permissionDecision === 'deny' && patch.permissionDecisionReason.includes('hub/new/c.md'),
    `an apply_patch target under the root must be denied, got ${JSON.stringify(patch)}`);
  const grokEdit = denial(runHook({ hookEventName: 'pre_tool_use', hook_event_name: 'PreToolUse', sessionId: 'sess-L', cwd: fixture.repo,
    toolName: 'search_replace', toolInput: { path: 'docs/old/d.md' } }, { home }));
  expect(grokEdit?.permissionDecision === 'deny', `a camelCase edit payload must be denied, got ${JSON.stringify(grokEdit)}`);
  console.log('ok   absolute paths, NotebookEdit, apply_patch targets, and camelCase payloads are denied');

  const orphan = denial(runHook(edit('Write', { file_path: 'docs/orphan/a.md', content: 'x' }), { home }));
  expect(orphan?.permissionDecision === 'deny' && orphan.permissionDecisionReason.includes('docs/orphan')
    && orphan.permissionDecisionReason.includes('maps no new location'),
  `a removed root with no forwarding entry must say so, got ${JSON.stringify(orphan)}`);
  console.log('ok   a removed root with no FORWARDING.json entry is denied without a new location');

  for (const [name, input] of [
    ['a relocated (not removed) root', { file_path: 'docs/moved/a.md' }],
    ['a path outside every legacy root', { file_path: 'src/a.mjs' }],
    ['a sibling that shares the root prefix', { file_path: 'docs/older/a.md' }],
    ['a path outside the repository', { file_path: join(tmpdir(), 'docs', 'old', 'a.md') }],
  ]) {
    const r = runHook(edit('Write', input), { home });
    expect(r.status === 0 && r.stdout === '', `${name} must pass silently, got ${JSON.stringify(r.stdout)}`);
  }
  console.log('ok   relocated roots, unrelated paths, prefix siblings, and outside paths pass');

  for (const tool of ['Read', 'Grep', 'Bash', 'Glob']) {
    const r = runHook(edit(tool, { file_path: 'docs/old/a.md', path: 'docs/old', command: 'cat docs/old/a.md' }), { home });
    expect(r.status === 0 && r.stdout === '', `${tool} under a removed root must stay untouched, got ${JSON.stringify(r.stdout)}`);
  }
  console.log('ok   non-edit tools under a removed root are untouched');

  for (const value of ['0', 'off', 'FALSE']) {
    const r = runHook(edit('Write', { file_path: 'docs/old/a.md' }), { home, env: { CODE_OPS_LEGACY_PATHS: value } });
    expect(r.status === 0 && r.stdout === '', `CODE_OPS_LEGACY_PATHS=${value} must silence the deny, got ${JSON.stringify(r.stdout)}`);
  }
  const wholeOff = runHook(edit('Write', { file_path: 'docs/old/a.md' }), { home, guard: 'off' });
  expect(wholeOff.stdout === '', `CODE_OPS_DISPATCH_GUARD=off must silence the deny, got ${JSON.stringify(wholeOff.stdout)}`);
  console.log('ok   CODE_OPS_LEGACY_PATHS off values and the whole-hook switch silence the deny');

  const warn = denial(runHook(edit('Write', { file_path: 'docs/old/a.md' }), { home, guard: 'warn' }));
  expect(warn?.permissionDecision === undefined && warn?.additionalContext?.includes('docs/old'),
    `warn mode must downgrade the deny to context, got ${JSON.stringify(warn)}`);
  console.log('ok   warn mode downgrades the legacy deny to advisory context');

  // A denied subagent call still counts a round and keeps its round advisory in the same output.
  const child = denial(runHook(edit('Write', { file_path: 'docs/old/a.md' }, { agent_id: 'agent-L' }), { home, budget: 1 }));
  expect(child?.permissionDecision === 'deny' && child.permissionDecisionReason.includes('docs/old')
    && child.permissionDecisionReason.includes('1 tool rounds used'),
  `a denied subagent call must count and merge the round advisory, got ${JSON.stringify(child)}`);
  expect(readFileSync(join(home, '.claude', 'code-ops', 'dispatch', stateKey(fixture.repo), `${stateKey('agent-L')}.rounds`)).length === 1,
    'the denied subagent call must count as one round');
  console.log('ok   a denied subagent call counts one round and merges the round advisory');
  fixture.cleanup();

  for (const [name, options] of [
    ['a corrupt manifest', { manifest: '{not json "removed"' }],
    ['a manifest of another version', { manifest: JSON.stringify({ version: 2, hub: 'hub', legacyPaths: [{ path: 'docs/old', disposition: 'removed' }] }) }],
    ['a manifest with no removed root', { manifest: JSON.stringify({ version: 3, hub: 'hub', legacyPaths: [] }) }],
    ['an empty manifest', { manifest: '' }],
  ]) {
    const broken = legacyRepo(options);
    const r = runHook({ hook_event_name: 'PreToolUse', session_id: 'sess-L', cwd: broken.repo, tool_name: 'Write', tool_input: { file_path: 'docs/old/a.md' } }, { home });
    expect(r.status === 0 && r.stdout === '', `${name} must fail open, got ${r.status}/${JSON.stringify(r.stdout)}`);
    broken.cleanup();
  }
  const noForwarding = legacyRepo({ forwarding: false });
  const bare = denial(runHook({ hook_event_name: 'PreToolUse', session_id: 'sess-L', cwd: noForwarding.repo, tool_name: 'Write', tool_input: { file_path: 'docs/old/a.md' } }, { home }));
  expect(bare?.permissionDecision === 'deny' && bare.permissionDecisionReason.includes('maps no new location'),
    `a missing FORWARDING.json must still deny, got ${JSON.stringify(bare)}`);
  noForwarding.cleanup();
  const noHub = mkdtempSync(join(tmpdir(), 'legacy-nohub-'));
  mkdirSync(join(noHub, '.git'));
  const none = runHook({ hook_event_name: 'PreToolUse', session_id: 'sess-L', cwd: noHub, tool_name: 'Write', tool_input: { file_path: 'docs/old/a.md' } }, { home });
  expect(none.status === 0 && none.stdout === '', `a repository with no hub must fail open, got ${JSON.stringify(none.stdout)}`);
  rmSync(noHub, { recursive: true, force: true });
  console.log('ok   a corrupt, wrong-version, empty, or removal-free manifest and a missing hub fail open; a missing FORWARDING.json still denies');
  cleanup();
}

// ---------------------------------------------------------------- derived path deny (behaviour 6)

// The manifest names its own derived trees when it lists any; the built-in list is the fallback for
// a hub whose manifest is missing, unreadable, or lists none, and a repository with no hub is never
// denied. docs-manifest.mjs does not yet accept the derived disposition, so a real manifest lists none.
{
  const { home, cleanup } = fakeHome();
  const GEN = 'node scripts/build-gen.mjs';
  const derivedManifest = JSON.stringify({
    version: 2, hub: 'hub', runs: { tracking: 'ignored' }, recordCollections: [],
    legacyPaths: [{ path: 'gen-out/', disposition: 'derived', generator: GEN }, { path: 'bare-out', disposition: 'derived' }],
  });
  const edit = (repo, tool, input) => ({ hook_event_name: 'PreToolUse', session_id: 'sess-D', cwd: repo, tool_name: tool, tool_input: input });
  const reasonFor = (repo, tool, input, options) => reasonOf(parseOut(runHook(edit(repo, tool, input), { home, ...options })));
  const silent = (repo, input, label, options) => {
    const r = runHook(edit(repo, 'Write', input), { home, ...options });
    expect(r.status === 0 && r.stdout === '', `${label} must pass silently, got ${JSON.stringify(r.stdout)}`);
  };

  // A manifest entry triggers the deny, with its generator named.
  const declared = legacyRepo({ manifest: derivedManifest });
  const a = reasonFor(declared.repo, 'Write', { file_path: 'gen-out/x/a.md', content: 'x' });
  expect(typeof a === 'string' && a.startsWith('Derived path guard:') && a.includes('gen-out/x/a.md') && a.includes(`\`${GEN}\``)
    && a.includes('the documentation manifest marks derived'), `a manifest entry must deny an edit under it, naming the generator, got ${a}`);
  const noGenerator = reasonFor(declared.repo, 'Edit', { file_path: join(declared.repo, 'bare-out', 'b.js'), old_string: 'a', new_string: 'b' });
  expect(/its generator instead/.test(noGenerator ?? ''), `an entry with no generator must still deny, got ${noGenerator}`);
  const patched = reasonFor(declared.repo, 'apply_patch', { input: '*** Begin Patch\n*** Update File: gen-out/c.md\n@@\n-a\n+b\n*** End Patch' });
  expect(/Derived path guard:/.test(patched ?? ''), `an apply_patch target under a derived entry must deny, got ${patched}`);
  console.log('ok   a manifest derived entry denies Write, Edit, and apply_patch targets under it, naming its generator');

  // The manifest replaces the built-in list, so a hub that does not declare opencode-dist/ may edit it.
  silent(declared.repo, { file_path: 'opencode-dist/a.js' }, 'a path the readable manifest does not list');
  silent(declared.repo, { file_path: 'gen-outer/a.md' }, 'a prefix sibling of a derived entry');
  silent(declared.repo, { file_path: 'src/a.mjs' }, 'an unrelated path');
  for (const tool of ['Read', 'Grep', 'Bash']) {
    const r = runHook(edit(declared.repo, tool, { file_path: 'gen-out/a.md', command: 'node scripts/build-gen.mjs > gen-out/a.md' }), { home });
    expect(r.status === 0 && r.stdout === '', `${tool} under a derived tree must stay untouched, got ${JSON.stringify(r.stdout)}`);
  }
  silent(declared.repo, { file_path: 'gen-out/a.md' }, 'CODE_OPS_LEGACY_PATHS=off', { env: { CODE_OPS_LEGACY_PATHS: 'off' } });
  const warned = parseOut(runHook(edit(declared.repo, 'Write', { file_path: 'gen-out/a.md' }), { home, guard: 'warn' }));
  expect(warned?.hookSpecificOutput?.permissionDecision === undefined && /Derived path guard:/.test(contextOf(warned) ?? ''),
    `warn mode must downgrade the derived deny to context, got ${JSON.stringify(warned)}`);
  declared.cleanup();
  console.log('ok   the readable manifest replaces the fallback list; prefix siblings, other tools, the off switch, and warn mode behave as for removed roots');

  // A readable manifest that lists no derived path uses the built-in list: version 1 declares no
  // legacy paths, a version 2 manifest may list none, and the default version 3 fixture lists only
  // removed and relocated roots (the shape the real manifest has today).
  for (const [name, options] of [
    ['a version 2 manifest with no derived entry', { manifest: JSON.stringify({ version: 2, hub: 'hub', legacyPaths: [] }) }],
    ['a version 1 manifest', { manifest: JSON.stringify({ version: 1, hub: 'hub', domains: [] }) }],
    ['a version 3 manifest with removed roots only', {}],
  ]) {
    const repo = legacyRepo(options);
    const reason = reasonFor(repo.repo, 'Write', { file_path: 'opencode-dist/a.js', content: 'x' });
    expect(typeof reason === 'string' && reason.startsWith('Derived path guard:') && reason.includes('this repository treats as derived')
      && reason.includes('`node scripts/build-opencode-dist.mjs`'), `${name} must fall back and deny an edit under opencode-dist/, got ${reason}`);
    silent(repo.repo, { file_path: 'src/a.mjs' }, `${name} must not deny an unrelated path`);
    repo.cleanup();
  }
  console.log('ok   a readable manifest with no derived entry falls back to the built-in derived list');

  // The fallback list denies when the manifest is missing, corrupt, empty, or of an unknown shape.
  const FALLBACK = [['opencode-dist/x/a.js', 'node scripts/build-opencode-dist.mjs'], ['codex-marketplace/plugins/a.json', 'node scripts/build-codex-marketplace.mjs'],
    ['.agents/plugins/marketplace.json', 'node scripts/build-codex-marketplace.mjs']];
  for (const [name, options] of [
    ['a missing manifest', { noManifest: true }],
    ['a corrupt manifest', { manifest: '{not json' }],
    ['an empty manifest', { manifest: '' }],
    ['a manifest of an unknown version', { manifest: JSON.stringify({ version: 9, hub: 'hub', legacyPaths: [] }) }],
    ['a version 2 manifest whose legacyPaths is not an array', { manifest: JSON.stringify({ version: 2, hub: 'hub', legacyPaths: 'x' }) }],
  ]) {
    const repo = legacyRepo(options);
    for (const [file, generator] of FALLBACK) {
      const reason = reasonFor(repo.repo, 'Write', { file_path: file, content: 'x' });
      expect(typeof reason === 'string' && reason.startsWith('Derived path guard:') && reason.includes(`\`${generator}\``)
        && reason.includes('this repository treats as derived'), `${name} must fall back to the built-in list for ${file}, got ${reason}`);
    }
    silent(repo.repo, { file_path: 'src/a.mjs' }, `${name} must not deny an unrelated path`);
    repo.cleanup();
  }
  console.log('ok   a missing, corrupt, empty, or unrecognised manifest falls back to the built-in derived list');

  // A fallback entry applies only where its generator script exists, so an adopting repository with a
  // hub keeps its own hand-authored .agents/ tree, and a repository with one generator gets only its trees.
  for (const [name, options] of [['a hub with a readable manifest', {}], ['a hub with no manifest', { noManifest: true }]]) {
    const bare = legacyRepo({ ...options, generators: false });
    for (const [file] of FALLBACK) silent(bare.repo, { file_path: file }, `${name} and no generator script, for ${file}`);
    bare.cleanup();
  }
  const partial = legacyRepo({ generators: false });
  mkdirSync(join(partial.repo, 'scripts'));
  writeFileSync(join(partial.repo, 'scripts', 'build-opencode-dist.mjs'), '');
  expect(/Derived path guard:/.test(reasonFor(partial.repo, 'Write', { file_path: 'opencode-dist/a.js' }) ?? ''), 'a present generator must keep its tree denied');
  silent(partial.repo, { file_path: '.agents/plugins/marketplace.json' }, 'a tree whose generator script is absent');
  partial.cleanup();
  console.log('ok   a fallback entry applies only where its generator script exists');

  // Without a hub the fallback never applies, so another repository may edit its own .agents/ file.
  const noHub = mkdtempSync(join(tmpdir(), 'derived-nohub-'));
  mkdirSync(join(noHub, '.git'));
  silent(noHub, { file_path: '.agents/plugins/marketplace.json' }, 'a repository with no hub');
  rmSync(noHub, { recursive: true, force: true });
  console.log('ok   a repository with no documentation hub is never denied');
  cleanup();
}

// ---------------------------------------------------------------- peer note (behaviour 5)

// One live peer claims a path on the repository's presence board; an edit of that path by another
// session earns a Collision note, which the decision rows record under the peer-note gate.
{
  const { home, cleanup } = fakeHome();
  const repo = mkdtempSync(join(tmpdir(), 'peer-repo-'));
  const init = spawnSync('git', ['init', '-q', '-b', 'main', repo], { encoding: 'utf8' });
  expect(init.status === 0, `git init must succeed, got ${init.stderr}`);
  const boardDir = join(home, '.claude', 'code-ops', 'board', repoIdentity(repo).key);
  mkdirSync(boardDir, { recursive: true });
  writeFileSync(join(boardDir, 'Alpha.json'), JSON.stringify({
    v: 1, sessionId: 'Alpha', hostSessionId: 'local_Alpha', name: 'Alpha', branch: 'main', worktree: '.',
    claims: ['src/claimed.js'], edits: [], heartbeat: new Date(Date.now() - 120_000).toISOString(), ended: null,
  }));
  const claimed = (extra = {}) => runHook({ hook_event_name: 'PreToolUse', session_id: 'sess-P', cwd: repo, tool_name: 'Edit',
    tool_input: { file_path: join(repo, 'src', 'claimed.js') } }, { home, env: { CODE_OPS_HOME: home, CODE_OPS_PEER_GUARD: '', ...extra } });
  const note = contextOf(parseOut(claimed()));
  expect((note ?? '').startsWith('Collision note (warn only') && note.includes('"Alpha"'), `an edit of a claimed path must warn naming the peer, got ${note}`);
  const again = claimed();
  expect(again.status === 0 && again.stdout === '', `the same path warns once per session, got ${JSON.stringify(again.stdout)}`);
  const off = runHook({ hook_event_name: 'PreToolUse', session_id: 'sess-Q', cwd: repo, tool_name: 'Edit',
    tool_input: { file_path: join(repo, 'src', 'claimed.js') } }, { home, env: { CODE_OPS_HOME: home, CODE_OPS_PEER_GUARD: 'off' } });
  expect(off.status === 0 && off.stdout === '', `CODE_OPS_PEER_GUARD=off must silence the note, got ${JSON.stringify(off.stdout)}`);
  console.log('ok   an edit of a path a live peer claimed earns one Collision note, and the board switch silences it');
  rmSync(repo, { recursive: true, force: true });
  cleanup();
}

// ---------------------------------------------------------------- tier routing (slice 4)

// Fake agent definitions in a temp cache layout, so these cases read only the guard and the vendored
// router, never the real agents' Contract lines. `reviewer` and `implementer` pin the strong model at
// high effort; `steady` pins medium effort; `plain` has no `Tier` in its Contract. The strong pin is the
// full Opus id, as the real agents have it; a full Sonnet id ranks mid.
{
  const { home, cleanup } = fakeHome();
  const suiteRoot = join(home, 'cache', 'code-ops', 'code-ops-suite', '2.0.0');
  mkdirSync(join(suiteRoot, 'agents'), { recursive: true });
  const ROUTED = 'Scope, Objective, Round budget, Report cap, Report path, Expected return, Unit, Tier, Effort, Route basis';
  const fake = (name, model, effort, requires) => writeFileSync(join(suiteRoot, 'agents', `${name}.md`),
    `---\nname: ${name}\nmodel: ${model}\neffort: ${effort}\n---\nBody.\n\n## Contract\n\nBrief requires: ${requires}\nEdits: none\n`);
  fake('reviewer', 'claude-opus-5-5', 'high', ROUTED);
  fake('implementer', 'claude-opus-5-5', 'high', ROUTED);
  fake('steady', 'claude-opus-5-5', 'medium', ROUTED);
  fake('plain', 'sonnet', 'low', 'Scope, Objective, Round budget, Report cap, Report path, Expected return');

  const brief = (o = {}) => {
    const v = { scope: 'src/app.js only.', unit: 'u1', tier: 'strong', effort: 'high', basis: 'judgment; surface=none; ambiguity=low; reversible=yes', ...o };
    return [`Scope: ${v.scope}`, 'Objective: x', 'Round budget: 25', 'Report cap: 200 words.', 'Report path: r.md', 'Expected return: a line.',
      `Unit: ${v.unit}`, `Tier: ${v.tier}`, `Effort: ${v.effort}`, `Route basis: ${v.basis}`, ...(v.override ? [`Route override: ${v.override}`] : []), ...(v.extra ?? [])].join('\n');
  };
  const agents = join(home, '.claude', 'code-ops', 'agents');
  const seed = (rows, session = 'sess-1') => {
    mkdirSync(agents, { recursive: true });
    writeFileSync(join(agents, `${stateKey(session)}.jsonl`), rows.map((row) => JSON.stringify(row)).join('\n') + '\n');
  };
  const sendRaw = (type, over, input = {}, opts = {}) => parseOut(runHook(dispatchCall({ subagent_type: type, prompt: brief(over), ...input }),
    { home, pluginRoot: suiteRoot, env: { CODE_OPS_HOME: home }, ...opts }));
  // The reviewer's minimum kind is review, so a reviewer brief here declares review where it would say judgment.
  // `sendRaw` sends the declared kind as given.
  const send = (type, over = {}, input = {}, opts = {}) => sendRaw(type, type === 'code-ops-suite:reviewer'
    ? { ...over, basis: (over.basis ?? 'judgment; surface=none; ambiguity=low; reversible=yes').replace(/^judgment/, 'review') } : over, input, opts);
  const denied = (out, pattern, label) => expect(out?.hookSpecificOutput?.permissionDecision === 'deny' && pattern.test(reasonOf(out) ?? ''),
    `${label}: must deny matching ${pattern}, got ${JSON.stringify(out)}`);
  const quiet = (out, label) => expect(out === null, `${label}: must be silent, got ${JSON.stringify(out)}`);
  const advised = (out, pattern, label) => expect(!Object.hasOwn(out?.hookSpecificOutput ?? {}, 'permissionDecision') && pattern.test(contextOf(out) ?? ''),
    `${label}: must advise matching ${pattern} and not deny, got ${JSON.stringify(out)}`);
  const REV = 'code-ops-suite:reviewer';
  const IMP = 'code-ops-suite:implementer';

  // Baseline and the silent override: strong with no override, and an override that matches Tier.
  quiet(send(REV), 'strong, no override');
  quiet(send(REV, {}, { model: 'claude-opus-5-5' }), 'an override at strong matches Tier strong');
  quiet(send(REV, {}, { model: 'opus' }), 'opus is strong, so an explicit opus matches Tier strong');
  const hard = { basis: 'judgment; surface=none; ambiguity=high; reversible=no' };
  // Premium is the Fable model; the brief Tier alone tells it from a frontier peer.
  quiet(send(REV, { ...hard, tier: 'premium' }, { model: 'fable' }), 'a triggered premium with fable');
  quiet(send(REV, { ...hard, tier: 'premium', override: 'x' }, { model: 'fable' }), 'a triggered premium with fable and an override line');

  // Tier and the effective rung must agree.
  // Replaced: premium with no model once demanded model "opus"; premium now runs on "fable" and strong is the frontmatter pin.
  denied(send(REV, { ...hard, tier: 'premium' }), /Tier: premium but the dispatch runs at strong.*pass model "fable"/, 'premium with no model');
  denied(send(REV, { ...hard, tier: 'premium' }, { model: 'opus' }), /Tier: premium but the dispatch runs at strong \(model "opus"\); pass model "fable"/, 'premium with opus gets the fable fix text');
  // Replaced: strong with opus once denied as premium; opus is strong now, so it matches Tier strong (the case above).
  // The stricter form: strong on the Fable model is a mismatch.
  denied(send(REV, { tier: 'strong' }, { model: 'fable' }), /Tier: strong but the dispatch runs at frontier \(model "fable"\).*omit the model override/, 'strong with fable');
  denied(send(REV, { tier: 'frontier' }, { model: 'opus' }), /Tier: frontier but the dispatch runs at strong \(model "opus"\); pass model "fable"/, 'frontier with opus');
  denied(send(REV, { tier: 'mid' }), /Tier: mid but the dispatch runs at strong/, 'a Tier below the agent floor');
  denied(send(REV, { tier: 'ultra' }), /"ultra" is not a rung/, 'an unknown Tier');

  // An override below the agent floor, in the AGENT_MODEL_FLOORS sense: sonnet ranks mid.
  denied(send(REV, { tier: 'mid' }, { model: 'sonnet' }), /"sonnet" runs code-ops-suite:reviewer at mid, below its strong floor/, 'sonnet on reviewer');
  denied(send(IMP, { tier: 'light' }, { model: 'haiku' }), /"haiku" runs code-ops-suite:implementer at light, below its strong floor/, 'haiku on implementer');
  expect(!/Tier: mid but/.test(reasonOf(send(REV, { tier: 'mid' }, { model: 'sonnet' })) ?? ''), 'a below-floor override is reported once, not again as a Tier mismatch');

  // A bounded implementer unit may run on Sonnet. Each case after the first two drops one condition.
  const bounded = { tier: 'mid', effort: 'medium', basis: 'execution; surface=none; ambiguity=low; reversible=yes', extra: ['Size: S', 'Tests: add cases to test/app.test.js', 'Anchors: src/app.js:1'] };
  const onSonnet = { model: 'sonnet', effort: 'medium' };
  const sonnetDenied = (over, label, input = onSonnet) => denied(send(IMP, { ...bounded, ...over }, input), /runs code-ops-suite:implementer at mid, below its strong floor/, label);
  quiet(send(IMP, { ...bounded, unit: 'bounded-1' }, onSonnet), 'a bounded unit on sonnet');
  quiet(send(IMP, { ...bounded, unit: 'bounded-2' }, { ...onSonnet, model: 'claude-sonnet-5-6' }), 'a bounded unit on the full Sonnet id');
  sonnetDenied({ extra: ['Size: S', 'Anchors: src/app.js:1'] }, 'sonnet with no Tests line');
  sonnetDenied({ extra: ['Size: S', 'Tests: none', 'Anchors: src/app.js:1'] }, 'sonnet with Tests: none');
  sonnetDenied({ extra: ['Size: M', 'Tests: add cases', 'Anchors: src/app.js:1'] }, 'sonnet on a medium unit');
  sonnetDenied({ extra: ['Tests: add cases', 'Anchors: src/app.js:1'] }, 'sonnet with no Size line');
  sonnetDenied({ basis: 'execution; surface=none; ambiguity=medium; reversible=yes' }, 'sonnet at medium ambiguity');
  sonnetDenied({ basis: 'execution; surface=none; ambiguity=low; reversible=no' }, 'sonnet on an irreversible unit');
  sonnetDenied({ basis: 'judgment; surface=none; ambiguity=low; reversible=yes' }, 'sonnet on a judgment unit');
  sonnetDenied({ scope: 'src/auth/login.ts only.' }, 'sonnet on a derived surface');
  sonnetDenied({ basis: 'execution; surface=egress; ambiguity=low; reversible=yes' }, 'sonnet on a declared surface');
  sonnetDenied({ basis: 'execution; surface=none; ambiguity=medium; reversible=yes', override: 'cheaper' }, 'a Route override does not lower the floor');
  denied(send(IMP, { ...bounded, effort: 'low' }, { ...onSonnet, effort: 'low' }), /below mid at medium effort \(rule 3a/, 'a bounded unit at low effort');
  denied(send(IMP, { ...bounded, tier: 'light' }, { model: 'haiku', effort: 'medium' }), /at light, below its strong floor/, 'a bounded unit on haiku');
  denied(send(REV, bounded, onSonnet), /runs code-ops-suite:reviewer at mid, below its strong floor/, 'a bounded brief does not lower the reviewer');
  // Surface is derived from Scope. A declared surface that contradicts it is denied, with or without an override.
  const gate = { scope: 'plugins/code-ops-suite/hooks/dispatch-guard.mjs and evals/dispatch-guard/.', basis: 'judgment; surface=none; ambiguity=low; reversible=yes' };
  denied(send(IMP, gate), /says surface=none but the Scope paths derive surface=gate-script/, 'a gate-script Scope with surface=none');
  denied(send(IMP, { ...gate, override: 'the lead knows better' }), /derive surface=gate-script.*does not clear a surface mismatch/, 'the same with a Route override');
  quiet(send(IMP, { ...gate, basis: 'judgment; surface=gate-script; ambiguity=low; reversible=yes' }), 'the declared surface matches Scope');
  // A derived none never contradicts a declared surface: routing up is allowed and earns an advisory at most.
  const dir = { scope: 'plugins/code-ops-suite/hooks/ and evals/dispatch-guard/', basis: 'judgment; surface=gate-script; ambiguity=low; reversible=yes' };
  advised(send(IMP, dir), /surface=gate-script but the Scope paths derive no surface; routing up is allowed/, 'a directory-level Scope declaring gate-script');
  advised(send(IMP, { basis: 'judgment; surface=security; ambiguity=low; reversible=yes' }), /surface=security but the Scope paths derive no surface/, 'a surface declared with no Scope path behind it');
  advised(send(IMP, { ...dir, override: 'the lead knows the surface' }), /derive no surface/, 'a directory-level Scope declaring a surface, with a Route override');
  // The other direction stays denied: a Scope file that derives a surface, declared none, even with an override.
  denied(send(IMP, { scope: 'plugins/code-ops-suite/hooks/dispatch-guard.mjs', basis: 'judgment; surface=none; ambiguity=low; reversible=yes', override: 'x' }),
    /says surface=none but the Scope paths derive surface=gate-script.*does not clear a surface mismatch/, 'a gate-script file declared none with a Route override');
  denied(send(IMP, { basis: 'judgment; ambiguity=low; reversible=yes' }), /names no surface=/, 'a basis with no surface');
  denied(send(IMP, { basis: 'sorcery; surface=none; ambiguity=low; reversible=yes' }), /Route basis is not valid: kind must be one of/, 'an unknown kind');
  // A Scope path with spaces reaches the pattern whole, and a bare word never matches.
  const contract = { scope: 'Edit only the code-ops-docs/35 Contracts and Data/CONTRACTS.md file.', basis: 'judgment; surface=none; ambiguity=low; reversible=yes' };
  denied(send(IMP, contract), /derive surface=public-contract/, 'a Scope path with spaces derives public-contract');
  quiet(send(IMP, { scope: 'fix the auth flow in the parser; secrets are out of scope' }), 'prose with a bare auth word derives no surface');
  quiet(send(IMP, { scope: 'src/app.js.\nOut of scope: plugins/code-ops-suite/hooks/dispatch-guard.mjs' }), 'a path under Out of scope does not count');
  denied(send(IMP, { scope: 'src/app.js.\n  - plugins/code-ops-suite/hooks/dispatch-guard.mjs' }), /derive surface=gate-script/, 'a Scope path on a continuation line counts');
  // A line anchor on a Scope path never hides its surface.
  for (const anchored of ['scripts/lint-plugins.mjs:120-180', 'scripts/lint-plugins.mjs:120', 'scripts/lint-plugins.mjs#L120', 'scripts/lint-plugins.mjs#L120-L180',
    'see (scripts/lint-plugins.mjs:120).', 'code-ops-docs/35 Contracts and Data/CONTRACTS.md:10-20']) {
    denied(send(IMP, { scope: anchored }), /derive surface=(?:gate-script|public-contract)/, `an anchored Scope path (${anchored}) derives its surface`);
  }
  // The gate-script and public-contract paths match any case and either separator.
  for (const variant of ['Scripts/Lint-Plugins.mjs', 'scripts\\lint-plugins.mjs', '.GITHUB/Workflows/validate.yml', 'code-ops-docs\\35 Contracts and Data\\CONTRACTS.md']) {
    denied(send(IMP, { scope: variant }), /derive surface=(?:gate-script|public-contract)/, `a case or separator variant (${variant}) derives its surface`);
  }
  // A Scope with an empty colon value reads the bullets after its blank lines.
  denied(send(IMP, { scope: '\n\n- plugins/code-ops-suite/hooks/dispatch-guard.mjs' }), /derive surface=gate-script/, 'a blank-line Scope reads its bullets');
  // Changed: this was quiet. An empty Scope followed by a label still reads no bullets, so no surface derives from
  // them, and the brief now also denies as a Scope with no value.
  const emptyScope = reasonOf(send(IMP, { scope: '\n\nObjective: x\n- plugins/code-ops-suite/hooks/dispatch-guard.mjs' })) ?? '';
  expect(/missing: Scope; Scope has a label but no value/.test(emptyScope) && !/derive surface/.test(emptyScope),
    `an empty Scope followed by a label must deny as no value and derive no surface, got ${emptyScope}`);
  // Any Label: line ends the Scope block, not only the closed list; a drive-letter path is no label.
  quiet(send(IMP, { scope: 'src/app.js.\nContext: see plugins/code-ops-suite/hooks/dispatch-guard.mjs for background' }), 'a non-stop label ends the Scope');
  quiet(send(IMP, { scope: 'src/app.js.\n- Notes (read only): scripts/lint-plugins.mjs' }), 'a bulleted label with a qualifier ends the Scope');
  denied(send(IMP, { scope: 'src/app.js.\nC:/work/code-ops/scripts/lint-plugins.mjs' }), /derive surface=gate-script/, 'a drive-letter continuation line still counts');
  // A declared surface that is not a surface is malformed.
  denied(send(IMP, { basis: 'judgment; surface=everywhere; ambiguity=low; reversible=yes' }), /surface=everywhere, which is not a surface/, 'an unknown declared surface');
  // The reviewer declared as a lower kind is raised to review before routing, then denied when under-routed.
  const swap = { scope: 'src/auth/login.js', basis: 'judgment; surface=security; ambiguity=low; reversible=yes' };
  denied(sendRaw(REV, swap), /below premium at high effort \(rule 7a/, 'a reviewer declared as judgment on a security surface routes as a review');
  advised(sendRaw(REV, { basis: 'execution; surface=none; ambiguity=low; reversible=yes' }), /kind=execution is below the minimum for code-ops-suite:reviewer; routing it as review/, 'the kind raise is advised');
  quiet(sendRaw(IMP, swap), 'an agent with no minimum kind keeps its declared kind');
  // Review routes strong at medium effort below high ambiguity (rule 6a) and at high effort at high ambiguity (rule 6b).
  const reviewMedium = send(REV, { effort: 'medium', basis: 'review; surface=none; ambiguity=medium; reversible=yes' });
  expect(reviewMedium?.hookSpecificOutput?.permissionDecision !== 'deny' && !/is below strong at/.test(JSON.stringify(reviewMedium)),
    `a strong review at medium effort must not be below the routed rung, got ${JSON.stringify(reviewMedium)}`);
  denied(send(REV, { effort: 'low' }), /below strong at medium effort \(rule 6a/, 'a review at low effort');
  denied(send(REV, { effort: 'medium', basis: 'review; surface=none; ambiguity=high; reversible=yes' }), /below strong at high effort \(rule 6b/, 'a high-ambiguity review at medium effort');
  // An override that cannot be ranked leaves Tier unchecked, and the guard says so.
  for (const model of ['inherit', 'default', 'gpt-x']) {
    advised(send(IMP, {}, { model }), new RegExp(`override "${model}" cannot be ranked`), `an unrankable override (${model}) with Tier set`);
  }

  // Premium triggers. 7a (review on a surface) is never cleared by a Route override.
  const secReview = { scope: 'src/auth/login.js', basis: 'review; surface=security; ambiguity=low; reversible=yes' };
  denied(send(REV, secReview), /below premium at high effort \(rule 7a/, 'a security review at strong');
  denied(send(REV, { ...secReview, override: 'cost' }), /below premium at high effort \(rule 7a.*does not clear a surface trigger/, 'a security review at strong with a Route override');
  quiet(send(REV, { ...secReview, tier: 'premium' }, { model: 'fable' }), 'a security review at premium');
  // 7d (public-contract judgment at high ambiguity) is a surface trigger too.
  const pc = { scope: 'code-ops-docs/35 Contracts and Data/CONTRACTS.md', basis: 'judgment; surface=public-contract; ambiguity=high; reversible=yes' };
  denied(send(IMP, { ...pc, override: 'cost' }), /rule 7d.*does not clear a surface trigger/, 'a 7d unit with a Route override');
  // 7b (high ambiguity, not reversible) is cleared by an override; effort is the other half of the check.
  denied(send(IMP, hard), /below premium at high effort \(rule 7b/, 'a 7b unit at strong');
  quiet(send(IMP, { ...hard, override: 'one more strong try first' }), 'a 7b unit at strong with a Route override');
  denied(send(IMP, { basis: 'judgment; surface=none; ambiguity=high; reversible=yes', effort: 'medium' }), /below strong at high effort \(rule 5/, 'effort below the routed effort');
  advised(send(IMP, { basis: 'judgment; surface=none; ambiguity=high; reversible=yes', effort: 'medium', override: 'small unit' }), /^Dispatch guard: Effort: medium is below the high that code-ops-suite:implementer runs at[^\n]*$/,
    'effort below the routed effort with a Route override earns only the frontmatter-effort advisory');
  // 7c, from the ledger: a failed strong attempt on this unit makes the next attempt 2.
  seed([
    { status: 'dispatched', agent_id: 'a1', agent_type: IMP, session_id: 'sess-1', unit: 'u-retry', requestedTier: 'strong' },
    { status: 'failed', agent_id: 'a1', agent_type: IMP, session_id: 'sess-1' },
  ]);
  denied(send(IMP, { unit: 'u-retry' }), /below premium at high effort \(rule 7c/, 'attempt 2 after a failed strong attempt');
  quiet(send(IMP, { unit: 'u-retry', override: 'the failure was the harness' }), 'attempt 2 with a Route override');
  quiet(send(IMP, { unit: 'u-retry', tier: 'premium' }, { model: 'fable' }), 'attempt 2 at premium');
  quiet(send(IMP, { unit: 'u-other' }), 'a different unit is still attempt 1');

  // Premium is Fable at twice the strong price, so a unit that earns no trigger (7a to 7d) is denied, and no
  // Route override clears it. Replaced: this was an advisory ("it costs more and is never denied"), a stricter gate now.
  const NO_TRIGGER = /Tier: premium is above the routed strong \(rule 4\), and premium needs a trigger: 7a .*7b .*7c .*7d .*A Route override line does not clear this\. Correct the Route basis if it is wrong, or dispatch at Tier: strong\./;
  denied(send(IMP, { tier: 'premium' }, { model: 'fable' }), NO_TRIGGER, 'premium on a unit that routes strong');
  denied(send(IMP, { tier: 'premium', override: 'the lead wants the best model' }, { model: 'fable' }), NO_TRIGGER, 'the same with a Route override line');
  const both = reasonOf(send(IMP, { tier: 'premium', override: 'x' }, { model: 'opus' })) ?? '';
  expect(NO_TRIGGER.test(both) && /Tier: premium but the dispatch runs at strong \(model "opus"\); pass model "fable"/.test(both),
    `an untriggered premium with the wrong model must report both shortfalls, got ${both}`);
  // A rung above the route stays an advisory for frontier.

  // Effort the Agent tool can deliver.
  denied(send('code-ops-suite:steady', { effort: 'high' }), /Effort: high is above the medium that code-ops-suite:steady runs at.*Workflow agent\(/, 'Agent Effort above the frontmatter effort');
  advised(send('code-ops-suite:steady', { effort: 'low', override: 'small unit' }),/Effort: low is below the medium that code-ops-suite:steady runs at.*Workflow agent\(\)/, 'Agent Effort below the frontmatter effort');
  quiet(send('code-ops-suite:steady', { effort: 'medium' }), 'Agent Effort equal to the frontmatter effort');
  // The Agent call's own effort (CLI 2.1.292 and later) replaces the frontmatter effort.
  quiet(send('code-ops-suite:steady', { effort: 'high' }, { effort: 'high' }), 'Agent effort that raises the run to the brief Effort');
  quiet(send('code-ops-suite:steady', { effort: 'low', override: 'small unit' }, { effort: 'low' }), 'Agent effort that lowers the run to the brief Effort');
  denied(send('code-ops-suite:steady', { effort: 'high' }, { effort: 'medium' }), /Effort: high is above the medium that the Agent call passes\. Pass effort: "high"/, 'Agent effort below the brief Effort');
  denied(send('code-ops-suite:steady', { effort: 'medium' }, { effort: 'xhigh' }), /The Agent call passes effort "xhigh"; pass low, medium, or high/, 'Agent effort above high');
  denied(send(IMP, { effort: 'xhigh' }), /Effort: xhigh is above high/, 'a brief Effort of xhigh');
  denied(send(IMP, { effort: 'max', override: 'x' }), /Effort: max is above high/, 'a brief Effort of max with a Route override');

  // One frontier dispatch per run, counted from the ledger.
  advised(send(IMP, { tier: 'frontier' }, { model: 'fable' }), /Tier: frontier is above the routed strong/, 'the first frontier dispatch');
  seed([{ status: 'dispatched', agent_id: 'f1', agent_type: IMP, session_id: 'sess-1', unit: 'u9', requestedTier: 'frontier', appliedModel: 'fable' }]);
  denied(send(IMP, { tier: 'frontier' }, { model: 'fable' }), /frontier dispatch already ran in this session/, 'a second frontier dispatch');
  quiet(send(IMP, { tier: 'premium', basis: hard.basis }, { model: 'fable' }), 'a triggered premium dispatch after a frontier one');
  quiet(send(IMP, {}, { model: 'opus' }), 'a strong dispatch after a frontier one');
  // A ledger row counts on its applied model alone, with no requestedTier.
  seed([{ status: 'dispatched', agent_id: 'f3', agent_type: IMP, session_id: 'sess-1', unit: 'u10', appliedModel: 'fable' }]);
  denied(send(IMP, { tier: 'frontier' }, { model: 'fable' }), /frontier dispatch already ran in this session \(1 in the ledger\)/, 'a frontier row matched on appliedModel alone');
  // The effective rung counts when the brief Tier is empty, so no Tier check fires first.
  denied(send(IMP, { tier: '' }, { model: 'fable' }), /frontier dispatch already ran in this session/, 'a frontier override with an empty Tier');
  seed([]);
  // Changed: this was quiet. An empty Tier is a field with no value, denied as such; with no prior frontier row the cap adds nothing.
  const emptyTier = reasonOf(send(IMP, { tier: '' }, { model: 'fable' })) ?? '';
  expect(/missing: Tier; Tier has a label but no value/.test(emptyTier) && !/frontier dispatch already ran/.test(emptyTier),
    `an empty Tier with no prior frontier dispatch must deny as no value only, got ${emptyTier}`);
  seed([]);
  seed([{ status: 'dispatched', agent_id: 'f1', agent_type: IMP, session_id: 'other-session', requestedTier: 'frontier' }], 'other-session');
  advised(send(IMP, { tier: 'frontier' }, { model: 'fable' }), /Tier: frontier is above/, 'a frontier dispatch in another session does not count');

  // Premium repeats the frontier model, so it is told apart by the brief Tier and never counts toward the one-peer cap.
  const premium = { tier: 'premium', basis: hard.basis };
  const premiumRow = (id, unit, extra = {}) => ({ status: 'dispatched', agent_id: id, agent_type: IMP, session_id: 'sess-1', unit, requestedTier: 'premium', appliedModel: 'fable', ...extra });
  const frontierRow = premiumRow('fr1', 'u20', { requestedTier: 'frontier' });
  seed([frontierRow]);
  quiet(send(IMP, premium, { model: 'fable' }), '(a) a triggered premium on fable is allowed after a frontier peer and is not blocked by the cap');
  seed([premiumRow('p1', 'u21')]);
  quiet(send(IMP, premium, { model: 'fable' }), '(a) a second triggered premium on fable is not counted toward the cap');
  advised(send(IMP, { tier: 'frontier' }, { model: 'fable' }), /Tier: frontier is above the routed strong/, '(b) a frontier peer after a premium dispatch is still allowed once');
  seed([premiumRow('p1', 'u21'), frontierRow]);
  denied(send(IMP, { tier: 'frontier' }, { model: 'fable' }), /frontier dispatch already ran in this session \(1 in the ledger\)/, '(c) a second frontier peer after a premium dispatch is denied, and the premium row is not in the count');
  // Fail closed: a frontier model with no recorded Tier, or a Tier other than premium, is a frontier peer.
  seed([premiumRow('p2', 'u22', { requestedTier: undefined })]);
  denied(send(IMP, { tier: 'frontier' }, { model: 'fable' }), /\(1 in the ledger\)/, 'a row with no requestedTier on fable counts as frontier');
  seed([premiumRow('p3', 'u23', { requestedTier: 'strong' })]);
  denied(send(IMP, { tier: 'frontier' }, { model: 'fable' }), /\(1 in the ledger\)/, 'a row that asked for strong but ran on fable counts as frontier');
  // (d) The dispatch itself: fable with no Tier line (so the Tier-line field denial also fires) counts as a frontier peer.
  const noTier = (over = {}, input = { model: 'fable' }) => parseOut(runHook(dispatchCall({ subagent_type: IMP, prompt: brief(over).replace(/\nTier: .*/, ''), ...input }),
    { home, pluginRoot: suiteRoot, env: { CODE_OPS_HOME: home } }));
  seed([frontierRow]);
  denied(noTier(), /frontier dispatch already ran in this session/, '(d) fable with no Tier line counts as a frontier dispatch');
  denied(send(IMP, { tier: 'strong' }, { model: 'fable' }), /Tier: strong but the dispatch runs at frontier/, 'fable on a strong brief is a mismatch');
  seed([premiumRow('p4', 'u24')]);
  expect(!/frontier dispatch already ran/.test(reasonOf(noTier()) ?? ''), '(d) a prior premium row does not make the first frontier peer a second one');
  // The cap exemption holds only for a premium whose route computed to premium: a basis that cannot route
  // is denied, with or without a prior frontier row. A heading or an empty `Route basis:` line with no value
  // cannot be routed. One with the value below it (or inline after a colon) is read like the one-line form, so a
  // triggered premium there is allowed and uncapped exactly as the one-line form is; a null pattern asserts that.
  const CAP = /frontier dispatch already ran in this session \(1 in the ledger\)/;
  const UNROUTED = /premium runs the frontier model, but its Route basis cannot be routed.*Route basis: <kind>; surface=<s>; ambiguity=<a>; reversible=<yes\|no>/;
  const basisForms = [
    ['no Route basis line', (text) => text.replace(/\nRoute basis: .*/, ''), /missing: .*Route basis/],
    ['a Route basis heading with no value', (text) => text.replace(/\nRoute basis: .*/, '\n## Route basis'), UNROUTED],
    // Changed: these were denied as unrouted while the guard did not read a value below a heading or an empty label.
    ['a Route basis heading with the value below it', (text) => text.replace(/\nRoute basis: (.*)/, '\n## Route basis\n$1'), null],
    ['a Route basis heading with an inline value', (text) => text.replace(/\nRoute basis: (.*)/, '\n## Route basis: $1'), null],
    ['an empty Route basis line', (text) => text.replace(/\nRoute basis: .*/, '\nRoute basis:'), UNROUTED],
    ['an empty Route basis line with the value below it', (text) => text.replace(/\nRoute basis: (.*)/, '\nRoute basis:\n  $1'), null],
    ['an unparsable Route basis kind', (text) => text.replace(/\nRoute basis: .*/, '\nRoute basis: sorcery; surface=none; ambiguity=high; reversible=no'), /Route basis is not valid: kind must be one of/],
  ];
  const premiumOnFable = (edit) => parseOut(runHook(dispatchCall({ subagent_type: IMP, prompt: edit(brief(premium)), model: 'fable' }),
    { home, pluginRoot: suiteRoot, env: { CODE_OPS_HOME: home } }));
  for (const [label, edit, pattern] of basisForms) {
    if (pattern === null) {
      for (const rows of [[], [frontierRow], [frontierRow, premiumRow('pr', 'u40')]]) {
        seed(rows);
        quiet(premiumOnFable(edit), `a triggered premium on fable with ${label} is read and allowed, as the one-line form is (${rows.length} ledger rows)`);
      }
      continue;
    }
    seed([]);
    denied(premiumOnFable(edit), pattern, `a premium on fable with ${label} and no frontier row`);
    seed([frontierRow]);
    const withRow = premiumOnFable(edit);
    denied(withRow, pattern, `a premium on fable with ${label} and a frontier row`);
    // The no-line form is also a field denial, which returns before the cap reads the ledger's count; the rest reach it.
    if (label !== 'no Route basis line') denied(withRow, CAP, `a premium on fable with ${label} is capped like a frontier peer`);
    // Repeats never slip through: a ledger row written for an allowed premium does not make a denied one free.
    seed([frontierRow, premiumRow('pr', 'u40')]);
    denied(premiumOnFable(edit), pattern, `a premium on fable with ${label} after a premium row`);
  }
  seed([]);
  // Frontier is unchanged: an unreadable basis neither exempts it nor adds the premium ask; the cap decides.
  const frontierOnFable = (edit) => parseOut(runHook(dispatchCall({ subagent_type: IMP, prompt: edit(brief({ tier: 'frontier', basis: hard.basis })), model: 'fable' }),
    { home, pluginRoot: suiteRoot, env: { CODE_OPS_HOME: home } }));
  const emptyBasis = (text) => text.replace(/\nRoute basis: .*/, '\nRoute basis:');
  // Changed: this was allowed. An empty Route basis is a field with no value, denied as such, so the first frontier
  // dispatch is now denied for that alone: no premium ask, and no cap text, which is the frontier behaviour that did not change.
  const firstFrontier = reasonOf(frontierOnFable(emptyBasis)) ?? '';
  expect(/missing: Route basis; Route basis has a label but no value/.test(firstFrontier) && !/Route basis cannot be routed|frontier dispatch already ran/.test(firstFrontier),
    `a first frontier dispatch with an empty Route basis must deny as no value only, got ${firstFrontier}`);
  seed([frontierRow]);
  denied(frontierOnFable(emptyBasis), CAP, 'a second frontier dispatch with an empty Route basis is still capped');
  denied(frontierOnFable((text) => text), CAP, 'a second frontier dispatch with a readable basis is still capped');
  // A triggered premium stays allowed and uncapped, with every trigger form the guard forces.
  quiet(send(IMP, premium, { model: 'fable' }), 'a triggered premium (7b) after a frontier row stays allowed and uncapped');
  quiet(send(REV, { ...hard, tier: 'premium' }, { model: 'fable' }), 'a triggered premium reviewer after a frontier row stays allowed and uncapped');
  seed([]);

  // One reader for every routed field (brief-rules.mjs readField). A heading or an empty label that carries a value is read
  // and checked like the one-line form; a label with no value is denied as one. Before, such a brief skipped the tier,
  // effort, attempt, surface, and Anchors checks: a presence check passed it while the value read as null.
  {
    const lineOf = (label) => new RegExp(`^${label}: (.*)$`, 'm');
    const valued = {
      'a heading with the value below it': (text, label) => text.replace(lineOf(label), (_, v) => `## ${label}\n${v}`),
      'a heading with an inline value': (text, label) => text.replace(lineOf(label), (_, v) => `## ${label}: ${v}`),
      'an empty label with the value below it': (text, label) => text.replace(lineOf(label), (_, v) => `${label}:\n  ${v}`),
    };
    const empty = {
      'a heading before another label': (text, label) => text.replace(lineOf(label), () => `## ${label}`),
      'an empty label before another label': (text, label) => text.replace(lineOf(label), () => `${label}:`),
      'an empty label on the last line': (text, label) => `${text.replace(lineOf(label), '')}\n${label}:`,
      'a heading on the last line': (text, label) => `${text.replace(lineOf(label), '')}\n## ${label}`,
    };
    const withAnchors = (over, anchors) => (anchors === undefined ? brief(over) : brief(over).replace('\nUnit:', () => `\nAnchors: ${anchors}\nUnit:`));
    const EXEC = { basis: 'execution; surface=none; ambiguity=low; reversible=yes' };
    const retry = [
      { status: 'dispatched', agent_id: 'a1', agent_type: IMP, session_id: 'sess-1', unit: 'u-retry', requestedTier: 'strong' },
      { status: 'failed', agent_id: 'a1', agent_type: IMP, session_id: 'sess-1' },
    ];
    const run = (type, prompt, rows) => {
      seed(rows);
      return parseOut(runHook(dispatchCall({ subagent_type: type, prompt }), { home, pluginRoot: suiteRoot, env: { CODE_OPS_HOME: home } }));
    };
    const REVIEW = { basis: 'review; surface=none; ambiguity=low; reversible=yes' };
    // [field, agent, brief with a bad value, brief with a good one, Anchors value bad/good, ledger rows, the one-line denial]
    const fields = [
      ['Tier', IMP, { tier: 'mid' }, {}, undefined, undefined, [], /Tier: mid but the dispatch runs at strong/],
      ['Effort', IMP, { effort: 'xhigh' }, {}, undefined, undefined, [], /Effort: xhigh is above high/],
      ['Unit', IMP, { unit: 'u-retry' }, {}, undefined, undefined, retry, /below premium at high effort \(rule 7c/],
      ['Route basis', IMP, gate, { ...gate, basis: 'judgment; surface=gate-script; ambiguity=low; reversible=yes' }, undefined, undefined, [], /derive surface=gate-script/],
      ['Route basis', REV, secReview, REVIEW, undefined, undefined, [], /below premium at high effort \(rule 7a/],
      ['Anchors', IMP, EXEC, EXEC, 'none', 'src/app.js:1-20', [], /Anchors required: .*has no Anchors block/],
    ];
    for (const [label, type, bad, good, badAnchors, goodAnchors, rows, pattern] of fields) {
      const tag = `${label} (${pattern.source.slice(0, 24)})`;
      quiet(run(type, withAnchors(good, goodAnchors), []), `${tag}: the one-line form with a valid value is allowed`);
      denied(run(type, withAnchors(bad, badAnchors), rows), pattern, `${tag}: the one-line form`);
      for (const [form, edit] of Object.entries(valued)) {
        quiet(run(type, edit(withAnchors(good, goodAnchors), label), []), `${tag} as ${form}: a valid value is allowed`);
        denied(run(type, edit(withAnchors(bad, badAnchors), label), rows), pattern, `${tag} as ${form}: the same denial as the one-line form`);
      }
      const noValue = label === 'Anchors' ? /Anchors required: .*Anchors label with no value on its line or below it/
        : new RegExp(`requires these brief fields, missing: ${label}; ${label} has a label but no value on its line or below it`);
      for (const [form, edit] of Object.entries(empty)) {
        denied(run(type, edit(withAnchors(good, goodAnchors), label), []), noValue, `${tag} as ${form}: denied as a field with no value`);
      }
    }
    seed([]);

    // The reader itself, with no spawn.
    const { readField, anchorsGiven } = await import(pathToFileURL(rules).href);
    const reads = (prompt, field, state, value) => {
      const got = readField(prompt, field);
      expect(got.state === state && got.value === value, `readField(${JSON.stringify(prompt)}, ${field}): want ${state}/${value}, got ${JSON.stringify(got)}`);
    };
    reads('Tier: strong', 'Tier', 'value', 'strong');
    reads('**Tier:** strong', 'Tier', 'value', 'strong');
    reads('  - tier (rung): strong', 'Tier', 'value', 'strong');
    reads('1. TIER: "strong"', 'Tier', 'value', 'strong');
    reads('Scope: a\r\nTier: strong\r\n', 'Tier', 'value', 'strong');
    reads('## Tier\nstrong', 'Tier', 'value', 'strong');
    reads('## Tier: strong', 'Tier', 'value', 'strong');
    reads('## Tier (rung)\n- strong', 'Tier', 'value', 'strong');
    reads('Tier:\n\n  strong\n\nmore prose', 'Tier', 'value', 'strong');
    reads('Anchors:\n- Makefile:12\n- a.js', 'Anchors', 'value', 'Makefile:12 - a.js');
    reads('Scope:\nC:/work/x.js', 'Scope', 'value', 'C:/work/x.js');
    reads('Tier: mid\nTier: strong', 'Tier', 'value', 'mid');
    reads('## Tiers\nx', 'Tier', 'absent', null);
    reads('Out of scope: x\nMicroscope: y', 'Scope', 'absent', null);
    reads('no label at all', 'Tier', 'absent', null);
    reads('Tier:', 'Tier', 'malformed', null);
    reads('Tier: **', 'Tier', 'malformed', null);
    reads('Tier:\nEffort: high', 'Tier', 'malformed', null);
    reads('Tier:\nTier: strong', 'Tier', 'malformed', null);
    reads('## Tier\n## Effort', 'Tier', 'malformed', null);
    reads('## Tier\n\n\n', 'Tier', 'malformed', null);
    expect(!anchorsGiven('Anchors: none') && !anchorsGiven('Anchors: none ()') && !anchorsGiven('Anchors:') && !anchorsGiven('## Anchors\nnone')
      && anchorsGiven('Anchors: none (new file)') && anchorsGiven('## Anchors\nsrc/a.js') && !anchorsGiven('Objective: x'), 'anchorsGiven: a bare none or no value is not given anchors');
    console.log('ok   every routed field is read as one-line, heading, and empty-label forms with the same denial, and a label with no value is denied as one');
  }

  // (f) The strong floor ranks by the full id: a full Sonnet id is mid and fails it, the full Opus id passes.
  denied(send(IMP, { tier: 'mid' }, { model: 'claude-sonnet-5-6' }), /"claude-sonnet-5-6" runs code-ops-suite:implementer at mid, below its strong floor/, '(f) a full Sonnet id fails a strong floor');
  quiet(send(IMP, {}, { model: 'claude-opus-5-6' }), '(f) a full Opus id passes a strong floor');
  seed([]);

  // Mutants for the premium rules: each removal must change the outcome of the case that guards it.
  {
    const mutantRoot = join(home, 'mutant-premium');
    mkdirSync(join(mutantRoot, 'hooks'), { recursive: true });
    cpSync(join(suite, 'scripts'), join(mutantRoot, 'scripts'), { recursive: true });
    copySiblings(join(mutantRoot, 'hooks'));
    const mutate = (name, from, to, rows, over, killed, inModule = false) => {
      const mutantHook = writeMutant(mutantRoot, name, from, to, inModule);
      seed(rows);
      const out = parseOut(runHook(dispatchCall({ subagent_type: IMP, prompt: brief(over), model: 'fable' }),
        { home, pluginRoot: suiteRoot, env: { CODE_OPS_HOME: home }, hookFile: mutantHook }));
      expect(killed(out), `the ${name} mutant must change the outcome, got ${JSON.stringify(out)}`);
      seed([]);
    };
    const denies = (out) => out?.hookSpecificOutput?.permissionDecision === 'deny';
    const allows = (out) => !denies(out);
    const trigger = "tier === 'premium' && libs.rungRank.premium > libs.rungRank[full.rung]";
    mutate('mutant-premium-advisory', `if (${trigger}) {`, 'if (false) {', [], { tier: 'premium' }, allows, true);
    mutate('mutant-premium-override', trigger, `!hasOverride && ${trigger}`, [], { tier: 'premium', override: 'x' }, allows, true);
    mutate('mutant-premium-counts', "(effective === 'frontier' && !earned)", "effective === 'frontier'", [frontierRow], premium, denies);
    // An empty Route basis is also a field denial, so the kill predicates read the message each clause owns, not allow or deny.
    const noCap = (out) => !CAP.test(reasonOf(out) ?? '');
    const noUnrouted = (out) => !UNROUTED.test(reasonOf(out) ?? '');
    const emptyBasisPremium = { ...premium, basis: '' };
    mutate('mutant-premium-unrouted-exempt', "const earned = tier === 'premium' && route?.rung === 'premium';", "const earned = tier === 'premium';", [frontierRow], emptyBasisPremium, noCap);
    mutate('mutant-premium-unrouted-allowed', "if (tier === 'premium' && effective === 'frontier' && !route) denials.push(UNROUTED_PREMIUM);", '', [], emptyBasisPremium, noUnrouted);
    // A route-less return that names a premium route would exempt the premium from the cap and from the unrouted ask.
    mutate('mutant-premium-early-return', 'if (basisLine === null) return { tier, effective, route: null };', "if (basisLine === null) return { tier, effective, route: { rung: 'premium' } };", [frontierRow], emptyBasisPremium, (out) => noCap(out) && noUnrouted(out), true);
    mutate('mutant-premium-mismatch', " && !(tier === 'premium' && effective === 'frontier')", '', [], premium, denies, true);
    mutate('mutant-row-premium-counts', "row.requestedTier !== 'premium' && ", '', [premiumRow('pm', 'u30')], { tier: 'frontier' }, denies);
    mutate('mutant-row-no-tier-free', "row.requestedTier !== 'premium' && ", "row.requestedTier !== 'premium' && row.requestedTier !== undefined && ", [premiumRow('pn', 'u31', { requestedTier: undefined })], { tier: 'frontier' }, allows);
  }

  // Behaviour 8: a repeat of a finished dispatch (same description and Scope hash) earns one advisory
  // naming its report. The ledger row stores `scopeHash`; the eval computes it as the hook does.
  const scopeHash = (text) => createHash('sha256').update(text).digest('hex').slice(0, 16);
  const done = { status: 'dispatched', agent_id: 'r1', agent_type: IMP, session_id: 'sess-1', description: 'build the thing', scopeHash: scopeHash('src/app.js only.'), report_path: 'reports/R1.md' };
  const reported = { status: 'reported', agent_id: 'r1', agent_type: IMP, session_id: 'sess-1' };
  const NOTE = /Redispatch note: .*finished and left reports\/R1\.md; a retry should cite that report/;
  const again = { description: 'build the thing' };
  seed([]);
  quiet(send(IMP, {}, again), 'an empty ledger earns no redispatch note');
  seed([done, reported]);
  advised(send(IMP, {}, again), NOTE, 'the same description and Scope twice');
  advised(send(IMP, { scope: 'src/app.js   only.' }, again), NOTE, 'whitespace in the Scope does not change the key');
  quiet(send(IMP, { scope: 'src/other.js only.' }, again), 'the same description with a different Scope');
  quiet(send(IMP, {}, { description: 'another thing' }), 'a different description with the same Scope');
  quiet(send(IMP, {}, again, { env: { CODE_OPS_HOME: home, CODE_OPS_REDISPATCH_NOTE: 'off' } }), 'CODE_OPS_REDISPATCH_NOTE=off');
  seed([done]);
  quiet(send(IMP, {}, again), 'a prior dispatch that never reported');
  seed([done, reported, { ...reported, status: 'failed' }]);
  quiet(send(IMP, {}, again), 'a failed prior dispatch earns no note');
  seed([{ ...done, report_path: undefined }, reported]);
  quiet(send(IMP, {}, again), 'a prior dispatch with no report path');
  seed([{ ...done, scopeHash: undefined }, reported]);
  quiet(send(IMP, {}, again), 'a ledger row with no scope hash never matches');
  // A failed prior row still routes through attemptOf: attempt 2 denies at strong, exactly as before.
  seed([{ ...done, unit: 'u-redo', requestedTier: 'strong' }, { ...reported, status: 'failed' }]);
  denied(send(IMP, { unit: 'u-redo' }, again), /below premium at high effort \(rule 7c/, 'a failed prior row still raises the attempt');
  seed([]);
  // Mutants. The note must stay advisory, and the Scope hash and the failed row must both gate it.
  {
    const hookText = readFileSync(hook, 'utf8');
    const mutantRoot = join(home, 'mutant-redispatch');
    mkdirSync(join(mutantRoot, 'hooks'), { recursive: true });
    cpSync(join(suite, 'scripts'), join(mutantRoot, 'scripts'), { recursive: true });
    copySiblings(join(mutantRoot, 'hooks'));
    const mutate = (name, from, to, rows, over, killed) => {
      expect(hookText.includes(from), `${name}: the mutation target is gone from the hook`);
      const mutantHook = join(mutantRoot, 'hooks', `${name}.mjs`);
      writeFileSync(mutantHook, hookText.replace(from, to));
      seed(rows);
      const out = parseOut(runHook(dispatchCall({ subagent_type: IMP, prompt: brief(over), description: 'build the thing' }),
        { home, pluginRoot: suiteRoot, env: { CODE_OPS_HOME: home }, hookFile: mutantHook }));
      expect(killed(out), `the ${name} mutant must change the outcome, got ${JSON.stringify(out)}`);
    };
    const denies = (out) => out?.hookSpecificOutput?.permissionDecision === 'deny';
    mutate('mutant-deny', 'hardStop && denials.length', 'hardStop && (denials.length || advisories.length)', [done, reported], {}, denies);
    mutate('mutant-no-scope', ' && r.scopeHash === hash', '', [done, reported], { scope: 'src/other.js only.' }, (out) => NOTE.test(contextOf(out) ?? ''));
    mutate('mutant-failed-counts', ' && !failed.has(r.agent_id)', '', [done, reported, { ...reported, status: 'failed' }], {}, (out) => NOTE.test(contextOf(out) ?? ''));
  }
  console.log('ok   a repeated finished dispatch earns one advisory note naming its report, and the deny, scope-hash, and failed-row mutants fail');

  // Behaviour 9: an execution brief for the implementer with no usable Anchors line is denied. The denial
  // names the fix, a bare `Anchors: none` does not count, and `warn` downgrades it to an advisory.
  {
    const EXEC = { basis: 'execution; surface=none; ambiguity=low; reversible=yes' };
    const JUDG = { basis: 'judgment; surface=none; ambiguity=low; reversible=yes' };
    const ANCH = /Anchors required: .*co brief code-ops-suite:implementer --anchors <path\[:line\]>.*Anchors: none \(<reason>\)/;
    const envOf = (env = {}) => ({ home, pluginRoot: suiteRoot, env: { CODE_OPS_HOME: home, ...env } });
    const withBrief = (extra, over = EXEC, type = IMP, env) => {
      const text = brief(over) + extra;
      return parseOut(runHook(dispatchCall({ subagent_type: type, prompt: text }), envOf(env)));
    };
    const blocked = (out) => out?.hookSpecificOutput?.permissionDecision === 'deny' && ANCH.test(reasonOf(out) ?? '');
    expect(blocked(withBrief('')), 'an execution implementer brief with no Anchors line must be denied with the fix');
    expect(withBrief('\nAnchors:\nsrc/app.js:1-20') === null, 'an Anchors block must clear the anchors denial');
    expect(withBrief('\nAnchors: src/app.js:1-20') === null, 'an Anchors line with a path must clear the anchors denial');
    expect(withBrief('\nAnchors: none (new file, no existing code)') === null, 'Anchors: none (reason) must clear the anchors denial');
    expect(blocked(withBrief('\nAnchors: none')), 'a bare Anchors: none (no reason) must stay denied');
    expect(blocked(withBrief('\nAnchors: none ()')), 'Anchors: none () (empty reason) must stay denied');
    // A heading or an empty label line holds its value on the next line; briefHas counts it, briefValue does not read it.
    expect(blocked(withBrief('\n## Anchors\nnone')), 'an Anchors heading followed by a bare none must be denied');
    expect(blocked(withBrief('\n## Anchors\n\r\n  none.')), 'an Anchors heading, a blank line, and a bare none with a period must be denied');
    expect(blocked(withBrief('\nAnchors:\nnone')), 'an empty Anchors line followed by a bare none must be denied');
    expect(withBrief('\n## Anchors\nsrc/app.js:1-20\nsrc/lib.js') === null, 'an Anchors heading followed by path lines must clear the anchors denial');
    expect(withBrief('\n## Anchors\nnone (new file, no existing code)') === null, 'an Anchors heading followed by none (reason) must clear the anchors denial');
    expect(!/Anchors/.test(JSON.stringify(withBrief('', JUDG))), 'a judgment implementer brief must not be denied for anchors');
    // A Route basis heading holds its kind on the next line; the anchors denial still reads it.
    const headingBasis = parseOut(runHook(dispatchCall({ subagent_type: IMP, prompt: brief(EXEC).replace(/\nRoute basis: (.*)/, '\n## Route basis\n$1') }), envOf()));
    expect(blocked(headingBasis), `an execution brief with a Route basis heading and no Anchors must be denied, got ${JSON.stringify(headingBasis)}`);
    const noBasis = parseOut(runHook(dispatchCall({ subagent_type: IMP, prompt: brief(EXEC).split('\n').filter((line) => !line.startsWith('Route basis')).join('\n') }), envOf()));
    expect(!/Anchors/.test(reasonOf(noBasis) ?? ''), 'a brief with no Route basis line is not covered by the anchors denial on the Agent path');
    const other = withBrief('', { ...EXEC, effort: 'medium' }, 'code-ops-suite:steady');
    expect(!/Anchors/.test(JSON.stringify(other)), 'a dispatch to another agent type must not be denied for anchors');
    const warned = withBrief('', EXEC, IMP, { CODE_OPS_DISPATCH_GUARD: 'warn' });
    expect(ANCH.test(contextOf(warned) ?? '') && !Object.hasOwn(warned?.hookSpecificOutput ?? {}, 'permissionDecision'), 'CODE_OPS_DISPATCH_GUARD=warn must downgrade the anchors denial to an advisory');
    const offRun = runHook(dispatchCall({ subagent_type: IMP, prompt: brief(EXEC) }), envOf({ CODE_OPS_DISPATCH_GUARD: 'off' }));
    expect(offRun.stdout === '', `CODE_OPS_DISPATCH_GUARD=off must silence the anchors denial, got ${offRun.stdout}`);
  }
  console.log('ok   an execution implementer brief with no usable Anchors line is denied; an Anchors line or Anchors: none (reason) clears it, a bare none, a judgment brief, no Route basis, another agent, warn, and off behave as stated');

  // Behaviour 9, Workflow: the prompt argument of each implementer agent() call is read statically.
  {
    const EXEC = { basis: 'execution; surface=none; ambiguity=low; reversible=yes' };
    const JUDG = { basis: 'judgment; surface=none; ambiguity=low; reversible=yes' };
    const WF_DENY = /Anchors required: (.*?)\. Run `co brief code-ops-suite:implementer --anchors/;
    const WF_NOTE = /Anchors note: (.*?)\. Run `co brief code-ops-suite:implementer --anchors/;
    const opts = `{ agentType: '${IMP}', effort: 'medium' }`;
    const run = (script, env = {}) => runHook(dispatchCall({ script }, { tool_name: 'Workflow' }), { home, pluginRoot: suiteRoot, env: { CODE_OPS_HOME: home, ...env } });
    // The denial text, or null when the call is not denied for anchors.
    const denialOf = (script, env) => {
      const out = parseOut(run(script, env));
      return out?.hookSpecificOutput?.permissionDecision === 'deny' ? (WF_DENY.exec(reasonOf(out) ?? '')?.[1] ?? null) : null;
    };
    // The advisory text. A call is never both denied and advised for the same reason.
    const noteOf = (script, env) => {
      const out = parseOut(run(script, env));
      return WF_NOTE.exec(contextOf(out) ?? reasonOf(out) ?? '')?.[1] ?? null;
    };
    const call = (prompt, o = opts) => `await agent(${prompt}, ${o});`;
    const lit = (extra, over = EXEC) => JSON.stringify(brief(over) + extra);
    const denied = denialOf(call(lit('')));
    expect(denied && /1 of 1 .*no Anchors block \(call 1\)/.test(denied), `a literal execution prompt with no Anchors must be denied naming call 1, got ${denied}`);
    expect(denialOf(call(lit('\nAnchors:\nsrc/app.js:1-20'))) === null && run(call(lit('\nAnchors:\nsrc/app.js:1-20'))).stdout === '', 'a literal prompt with an Anchors block must stay silent');
    expect(denialOf(call(lit('\nAnchors: none (x)'))) === null, 'Anchors: none (x) must not be denied');
    expect(denialOf(call(lit('\nAnchors: none'))), 'a bare Anchors: none must be denied');
    expect(denialOf(call('`' + (brief(EXEC) + '\nAnchors: src/a.js').replaceAll('`', '') + ' ${extra}`')) === null, 'a template literal with a hole and Anchors must not be denied');
    expect(denialOf(call(`${lit('\n')} + '\\nAnchors: none (x)'`)) === null, 'a concatenation that ends in an Anchors line must not be denied');
    expect(denialOf(call('`' + brief(EXEC).replaceAll('`', '') + '${extra}`')), 'a template literal with a hole and no Anchors must be denied');
    const unread = noteOf(call('prompt'));
    expect(unread && /cannot read.*call 1/.test(unread) && !/no Anchors block/.test(unread) && denialOf(call('prompt')) === null,
      `a variable prompt must stay an advisory and not deny, got ${unread}`);
    expect(noteOf(call('makePrompt(unit)')) !== null && denialOf(call('makePrompt(unit)')) === null, 'a function-call prompt must stay an advisory and not deny');
    const noBasis = lit('').replace(/\\nRoute basis: [^\\"]*/, '');
    expect(!noBasis.includes('Route basis'), 'the no-Route-basis fixture must drop the line');
    const basisless = noteOf(call(noBasis));
    expect(basisless && /no Route basis line and no Anchors block \(call 1\)/.test(basisless) && denialOf(call(noBasis)) === null, `a readable prompt with no Route basis line must stay an advisory, got ${basisless}`);
    expect(denialOf(call(lit(''), `{ agentType: 'code-ops-suite:steady', effort: 'medium' }`)) === null, 'a non-implementer agentType must not be denied for anchors');
    expect(denialOf(call(lit('', JUDG))) === null && noteOf(call(lit('', JUDG))) === null, 'a non-execution Route basis must stay silent');
    expect(denialOf(call(lit(''), opts), { CODE_OPS_DISPATCH_GUARD: 'off' }) === null && run(call(lit('')), { CODE_OPS_DISPATCH_GUARD: 'off' }).stdout === '', 'CODE_OPS_DISPATCH_GUARD=off must silence the Workflow anchors denial');
    const warnedOut = parseOut(run(call(lit('')), { CODE_OPS_DISPATCH_GUARD: 'warn' }));
    expect(WF_DENY.test(contextOf(warnedOut) ?? '') && !Object.hasOwn(warnedOut?.hookSpecificOutput ?? {}, 'permissionDecision'), 'CODE_OPS_DISPATCH_GUARD=warn must downgrade the Workflow anchors denial');
    const mixed = [
      call(lit('\nAnchors: none (x)')), call(lit('')), call('prompt'), call(lit('', JUDG)),
      call(lit(''), `{ agentType: 'code-ops-suite:steady', effort: 'medium' }`), call(lit('')), call(noBasis),
    ].join('\n');
    const mixedDeny = denialOf(mixed);
    const mixedNote = noteOf(mixed);
    expect(mixedDeny && /2 of 7 .*no Anchors block \(call 2, 6\)/.test(mixedDeny), `mixed calls must deny and list the right indexes, got ${mixedDeny}`);
    expect(mixedNote && /1 have a prompt with no Route basis line.*\(call 7\)/.test(mixedNote) && /1 pass a prompt.*\(call 3\)/.test(mixedNote), `mixed calls must advise on the rest in one note, got ${mixedNote}`);
  }
  console.log('ok   a Workflow implementer call with an execution brief and no Anchors is denied by call index; Anchors, another kind or agent, warn, and off stay clear; an unreadable prompt or a missing Route basis stays an advisory');

  // Mutants for behaviour 9: the Agent denial, the strict bare `none`, and the Workflow denial each gate an outcome.
  {
    const hookText = readFileSync(hook, 'utf8');
    const mutantRoot = join(home, 'mutant-anchors');
    mkdirSync(join(mutantRoot, 'hooks'), { recursive: true });
    cpSync(join(suite, 'scripts'), join(mutantRoot, 'scripts'), { recursive: true });
    copySiblings(join(mutantRoot, 'hooks'));
    const EXEC = { basis: 'execution; surface=none; ambiguity=low; reversible=yes' };
    const mutate = (name, from, to, dispatch, killed, inModule = false) => {
      const mutantHook = writeMutant(mutantRoot, name, from, to, inModule);
      const out = parseOut(runHook(dispatch, { home, pluginRoot: suiteRoot, env: { CODE_OPS_HOME: home }, hookFile: mutantHook }));
      expect(killed(out), `the ${name} mutant must change the outcome, got ${JSON.stringify(out)}`);
    };
    const agentCall = (extra) => dispatchCall({ subagent_type: IMP, prompt: brief(EXEC) + extra });
    const wfCall = dispatchCall({ script: `await agent(${JSON.stringify(brief(EXEC))}, { agentType: '${IMP}', effort: 'medium' });` }, { tool_name: 'Workflow' });
    const notDenied = (out) => out?.hookSpecificOutput?.permissionDecision !== 'deny';
    const given = "field.state === 'value' && !BARE_NONE.test(field.value)";
    mutate('mutant-anchors-advisory', 'if (anchors) denials.push(anchors);', 'if (anchors) advisories.push(anchors);', agentCall(''), notDenied, true);
    mutate('mutant-anchors-bare-none', given, "field.state === 'value' && !BARE_NONE.test('x')", agentCall('\nAnchors: none'), notDenied, true);
    // A label with no value at all is not a given anchor; a value below a heading is read, so a reader that skips the block denies it.
    mutate('mutant-anchors-malformed-given', given, "field.state !== 'absent' && !BARE_NONE.test(field.value ?? '')", agentCall('\n## Anchors'), notDenied, true);
    mutate('mutant-reader-skips-below', 'for (const line of prompt.slice(hit.index + hit[0].length).split(/\\r?\\n/).slice(1)) {', 'for (const line of []) {',
      agentCall('\n## Anchors\nsrc/app.js:1-20'), (out) => !notDenied(out), true);
    mutate('mutant-anchors-workflow-advisory', 'denials.push(`Anchors required: ${missing.length}', 'advisories.push(`Anchors required: ${missing.length}', wfCall, notDenied);
  }
  console.log('ok   the anchors advisory, bare-none, and Workflow advisory mutants fail');

  // The ledger writes the hash the guard compares, and the guard calls the ledger library's scopeHashOf
  // (one function, no copy). For each brief shape a row carrying the library's hash earns the note. A
  // mutant library whose scopeHashOf changes stops the note matching, so the guard cannot be hashing
  // on its own; a library that fails to export it leaves the guard silent, never denying. End to end:
  // a row written by the real ledger hook, then a repeat dispatch, earns the note.
  {
    const { scopeHashOf: ledgerHash, rowsFromPayload } = await import(pathToFileURL(join(root, 'scripts', 'agent-ledger.mjs')).href);
    const LNOTE = /Redispatch note: .*finished and left r\.md; a retry should cite that report/;
    const shapes = {
      colon: brief(),
      'multi-line block': brief({ scope: 'src/app.js\n  scripts/x.mjs\n\nOut of scope: docs' }),
      'bold list label': brief().replace('Scope:', '- **Scope**:'),
      heading: ['## Scope', 'src/app.js only.', '', 'Objective: x', 'Round budget: 25', 'Report cap: 200 words.', 'Report path: r.md', 'Expected return: a line.', 'Unit: u1', 'Tier: strong', 'Effort: high', 'Route basis: judgment; surface=none; ambiguity=low; reversible=yes'].join('\n'),
      crlf: brief().replace(/\n/g, '\r\n'),
    };
    const hookText = readFileSync(hook, 'utf8');
    const mutantRoot = join(home, 'mutant-parity');
    mkdirSync(join(mutantRoot, 'hooks'), { recursive: true });
    cpSync(join(suite, 'scripts'), join(mutantRoot, 'scripts'), { recursive: true });
    copySiblings(join(mutantRoot, 'hooks'));
    const mutantHook = join(mutantRoot, 'hooks', 'mutant-hash.mjs');
    expect(!/function scopeHashOf|function scopeText/.test(hookText), 'the guard must not keep its own copy of the Scope hash');
    writeFileSync(mutantHook, hookText);
    const ledgerFile = join(mutantRoot, 'scripts', 'agent-ledger.mjs');
    const ledgerText = readFileSync(ledgerFile, 'utf8');
    const hashTail = '.digest(\'hex\').slice(0, 16) : null';
    expect(ledgerText.includes(hashTail) && ledgerText.includes('export function scopeHashOf'), 'the library mutation targets are gone from the ledger');
    const useLibrary = (text) => writeFileSync(ledgerFile, text);
    for (const [name, prompt] of Object.entries(shapes)) {
      const hash = ledgerHash(prompt);
      expect(/^[0-9a-f]{16}$/.test(hash ?? ''), 'the ledger hashes the ' + name + ' brief');
      seed([{ ...done, report_path: 'r.md', scopeHash: hash }, reported]);
      const call = (file) => parseOut(runHook(dispatchCall({ subagent_type: IMP, prompt, description: 'build the thing' }),
        { home, pluginRoot: suiteRoot, env: { CODE_OPS_HOME: home }, ...(file && { hookFile: file }) }));
      expect(LNOTE.test(contextOf(call()) ?? ''), 'parity: the guard and the ledger hash the ' + name + ' brief alike');
      useLibrary(ledgerText.replace(hashTail, '.digest(\'hex\').slice(0, 15) : null'));
      expect(!LNOTE.test(contextOf(call(mutantHook)) ?? ''), 'a library whose scopeHashOf changes must stop the note matching on the ' + name + ' brief');
      useLibrary(ledgerText.replace('export function scopeHashOf', 'function scopeHashOf'));
      const failOpen = call(mutantHook);
      expect(!LNOTE.test(contextOf(failOpen) ?? '') && failOpen?.hookSpecificOutput?.permissionDecision !== 'deny', 'a library without scopeHashOf must leave the guard silent, not denying, on the ' + name + ' brief');
      useLibrary(ledgerText);
    }
    seed([]);
    const stateOf = (input) => spawnSync(process.execPath, [join(suite, 'hooks', 'agent-ledger.mjs')], { input: JSON.stringify(input), encoding: 'utf8', env: { ...process.env, CODE_OPS_HOME: home, CODE_OPS_AGENT_LEDGER: '' }, timeout: 20000 });
    const e2eBrief = brief().replace('Report path: r.md', 'Report path: reports/R1.md');
    const first = stateOf({ hook_event_name: 'PostToolUse', session_id: 'sess-1', cwd: home, tool_name: 'Agent',
      tool_input: { subagent_type: IMP, description: 'build the thing', prompt: e2eBrief }, tool_response: { status: 'completed', agentId: 'e2e1' } });
    expect(first.status === 0, 'the real ledger hook ran: ' + first.stderr);
    expect(rowsFromPayload({ hook_event_name: 'PostToolUse', session_id: 'sess-1', cwd: home, tool_name: 'Agent', tool_input: { subagent_type: IMP, description: 'x', prompt: brief() }, tool_response: { status: 'completed', agentId: 'e2e2' } })[0]?.scopeHash === ledgerHash(brief()),
      'the dispatched row carries the Scope hash');
    advised(send(IMP, {}, { description: 'build the thing' }), NOTE, 'a row written by the real ledger hook earns the redispatch note on a repeat dispatch');
    seed([]);
    // The premium cap exemption reads the ledger's own requestedTier, so prove it on rows the real parser builds.
    const realRow = (tier, id) => rowsFromPayload({ hook_event_name: 'PostToolUse', session_id: 'sess-1', cwd: home, tool_name: 'Agent',
      tool_input: { subagent_type: IMP, description: 'x', prompt: brief({ tier, basis: hard.basis }), model: 'fable' }, tool_response: { status: 'completed', agentId: id } })[0];
    const realPremium = realRow('premium', 'e2e3');
    expect(realPremium?.requestedTier === 'premium' && realPremium?.appliedModel === 'fable', `the real ledger row for Tier: premium on fable must record both, got ${JSON.stringify(realPremium)}`);
    seed([realPremium]);
    advised(send(IMP, { tier: 'frontier' }, { model: 'fable' }), /Tier: frontier is above the routed strong/, 'a frontier peer after a real premium ledger row is allowed');
    seed([realRow('frontier', 'e2e4')]);
    denied(send(IMP, { tier: 'frontier' }, { model: 'fable' }), /(1 in the ledger)/, 'a real frontier ledger row still counts');
    seed([]);
  }
  console.log('ok   the guard uses the ledger library Scope hash, the real ledger path earns the note, and the changed-library and missing-export mutants fail');

  // D-025. A routed field appears exactly once, the frontier cap never depends on the guard and the ledger reading one line,
  // and a value block ends only at a known label or a heading.
  {
    const { readField, fieldCount, premiumLabelled, word, KNOWN_LABELS } = await import(pathToFileURL(rules).href);
    const { rowsFromPayload } = await import(pathToFileURL(join(suite, 'scripts', 'agent-ledger.mjs')).href);
    const denies = (out) => out?.hookSpecificOutput?.permissionDecision === 'deny';
    const repeatOf = (names, subject = 'The brief') => new RegExp(`${subject} has ${names} more than once; each of Unit, Tier, Effort, and Route basis must appear exactly once, `
      + 'as one "Label:" line or one heading, because the guard and the agent ledger read different occurrences\\. Remove the repeat\\. '
      + 'To mention a field name at the start of a line \\(a quoted rule, a code block\\), wrap it in backticks or begin the line with other words');
    const fire = (input, { tool = 'Agent', hookFile, rows } = {}) => {
      if (rows) seed(rows);
      return parseOut(runHook(dispatchCall(input, { tool_name: tool }), { home, pluginRoot: suiteRoot, env: { CODE_OPS_HOME: home }, hookFile }));
    };
    const hardBrief = brief(hard);
    const withTier = (text) => hardBrief.replace('\nTier: strong', () => text);
    const ROWS = [[], [frontierRow], [frontierRow, premiumRow('pr', 'u40')]];

    // Finding 1: the guard reads the first heading or label, the ledger the first inline line; a repeat in any form is denied.
    const bypass = {
      'a Tier heading with the value below it, then an inline premium': '\n## Tier\nfrontier\n\nTier: premium',
      'a Tier heading with a colon, then an inline premium': '\n## Tier: frontier\nTier: premium',
      'a Tier heading, a U+2028 line break, then an inline premium': '\n## Tier\nfrontier Tier: premium',
      'a Tier heading, a lone CR line break, then an inline premium': '\n## Tier\nfrontier\rTier: premium',
      'an empty Tier label with the value below it, then an inline premium': '\nTier:\n  frontier\nTier: premium',
      'two inline Tier lines': '\nTier: frontier\nTier: premium',
      'a bold Tier then a listed one': '\n**Tier:** frontier\n- Tier: premium',
      'an inline Tier then an indented one': '\nTier: frontier\n    Tier: premium',
    };
    for (const [label, text] of Object.entries(bypass)) {
      for (const rows of ROWS) denied(fire({ subagent_type: IMP, prompt: withTier(text), model: 'fable' }, { rows }), repeatOf('Tier'), `${label}, ${rows.length} prior ledger rows`);
    }
    const [firstBypass, secondBypass] = Object.values(bypass);
    for (const tool of ['Task', 'spawn_subagent', 'spawn_agent']) {
      for (const text of [firstBypass, secondBypass]) denied(fire({ subagent_type: IMP, prompt: withTier(text), model: 'fable' }, { tool, rows: [] }), repeatOf('Tier'), `a repeated Tier on ${tool}`);
    }
    // Every other routed field, and two at once, in the same way.
    const repeats = [
      ['Effort', 'Effort', hardBrief.replace('\nEffort: high', '\nEffort: high\n## Effort\nhigh')],
      ['Unit', 'Unit', hardBrief.replace('\nUnit: u1', '\nUnit: u1\n**Unit:** u1b')],
      ['Route basis', 'Route basis', hardBrief.replace(/\nRoute basis: (.*)/, '\nRoute basis: $1\n- Route basis: $1')],
      ['Route basis heading', 'Route basis', hardBrief.replace(/\nRoute basis: (.*)/, '\nRoute basis: $1\n## Route basis')],
      ['Unit and Effort', 'Unit, Effort', hardBrief.replace('\nUnit: u1', '\nUnit: u1\nUnit: u2').replace('\nEffort: high', '\nEffort: high\nEffort: high')],
    ];
    for (const [label, names, prompt] of repeats) denied(fire({ subagent_type: IMP, prompt }, { rows: [] }), repeatOf(names), `a repeated ${label}`);
    // The Workflow path reads Route basis from each literal implementer prompt.
    const wfPrompt = (extra) => `await agent(${JSON.stringify(brief({ basis: 'judgment; surface=none; ambiguity=low; reversible=yes' }) + extra)}, { agentType: '${IMP}', effort: 'medium' });`;
    const wfRun = (script, hookFile) => fire({ script }, { tool: 'Workflow', hookFile });
    denied(wfRun(wfPrompt('\n## Route basis\nexecution; surface=none; ambiguity=low; reversible=yes')), repeatOf('Route basis', "Workflow agent\\(\\) call 1's brief"), 'a repeated Route basis in a Workflow prompt');
    expect(wfRun(wfPrompt('')) === null, 'a Workflow prompt with one Route basis stays silent');

    // The count sees a label only at the start of a line, in the readers' own line semantics.
    const counts = (text, field, n) => expect(fieldCount(text, field) === n, `fieldCount(${JSON.stringify(text)}, ${field}): want ${n}, got ${fieldCount(text, field)}`);
    counts('Tier: strong', 'Tier', 1);
    counts('Objective: keep Tier: strong.\nThe Tier: line and the Route basis: line are read.', 'Tier', 0);
    counts('Objective: x\n- `Tier:` is a field\n"Tier: strong" is quoted\nsee Tier: x', 'Tier', 0);
    counts('## Tier\nx\nTier: y', 'Tier', 2);
    counts('## Tiers\nx\n## Tier-by-tier', 'Tier', 1);
    counts('1. **Tier**: x\n  tier (rung): y', 'Tier', 2);
    counts('a Tier: x\rTier: y', 'Tier', 2);
    counts('Route  basis: x\nroute BASIS (a): y', 'Route basis', 2);

    // The realistic long brief: several multi-line fields and rules that mention Tier and Route basis mid-sentence stay allowed.
    const LONG = [
      'Unit: D-025', 'Tier: strong', 'Effort: high', 'Route basis: judgment; surface=gate-script; ambiguity=medium; reversible=yes',
      'Scope (edit authority): plugins/code-ops-suite/hooks/brief-rules.mjs, plugins/code-ops-suite/hooks/dispatch-guard.mjs, evals/dispatch-guard/run.mjs. '
      + 'Another unit is editing scripts/procs.mjs now: do NOT touch it, scripts/**, or derived trees. No commit, branch, or push.',
      'Anchors:', '- plugins/code-ops-suite/hooks/brief-rules.mjs:30-110', '- scripts/agent-ledger.mjs:135-150',
      'Objective: Fix two confirmed defects an independent review found in the uncommitted guard change.',
      'Finding 1, a repeatable frontier-cap bypass: the guard reads a brief field with `readField` (first heading or label wins), while the ledger hook reads only inline lines.',
      'Finding 4, false denials: the block reader ends the value block under an empty label at any line shaped like `Words:`.',
      'Deterministic rules:',
      '1. A brief in which any routed field (Tier, Effort, Unit, Route basis) appears more than once is denied; the word "Tier:" inside a sentence of the Objective must not count.',
      '2. Count only a label that starts a line. A rule that mentions Tier or Route basis mid-sentence stays allowed.',
      '3. Finding 4: the value block ends only at a known field label or a heading.',
      'Risks: a gate script; a new false-deny class on long real briefs is as harmful as the bypass.',
      'Expected evidence: `node evals/dispatch-guard/run.mjs` and a direct reproduction.',
      'Round budget: 50', 'Report cap: 500 words', 'Report path: reports/D-025.md', 'Expected return: files changed with file:line, the table, confidence.',
    ].join('\n');
    quiet(fire({ subagent_type: IMP, prompt: LONG }, { rows: [] }), 'a realistic long brief with field names mid-sentence');
    denied(fire({ subagent_type: IMP, prompt: LONG.replace('\n2. Count only', '\nTier: premium needs a trigger.\n2. Count only') }, { rows: [] }), repeatOf('Tier'), 'a line in the rules that starts with Tier: is read as the field');
    quiet(fire({ subagent_type: IMP, prompt: LONG.replace('\n2. Count only', '\n`Tier: premium` needs a trigger.\n2. Count only') }, { rows: [] }), 'the same rule with the name in backticks is allowed');

    // Finding 4: a value under an empty label or a heading ends only at a known label or a heading.
    const f4 = {
      objColon: ['Objective:\nReview the guard: check X.\n', 'Objective', 'Review the guard: check X.'],
      rulesNumbered: ['Deterministic rules:\n1. Guard after the refactor: is there any form?\n2. Parity: try five.\n', 'Deterministic rules', 'Guard after the refactor: is there any form? 2. Parity: try five.'],
      scopeNote: ['Scope:\nNote: read-only.\n- plugins/a.mjs\n', 'Scope', 'Note: read-only. - plugins/a.mjs'],
    };
    for (const [name, [text, field, value]] of Object.entries(f4)) {
      const got = readField(text, field);
      expect(got.state === 'value' && got.value === value, `finding 4 ${name}: readField must read ${JSON.stringify(value)}, got ${JSON.stringify(got)}`);
    }
    const objBrief = brief().replace('Objective: x', () => f4.objColon[0].trim());
    const retBrief = brief().replace('Expected return: a line.', () => 'Expected return:\n1. Files changed: list them.\n2. Verdicts: DONE or BLOCKED.');
    const scopeBrief = brief().replace('Scope: src/app.js only.', () => 'Scope:\nNote: read-only.\n- src/app.js');
    for (const [label, prompt] of [['an Objective under an empty label', objBrief], ['numbered Words: lines under an empty Expected return', retBrief], ['a Scope with a Note: line', scopeBrief]]) {
      quiet(fire({ subagent_type: IMP, prompt }, { rows: [] }), `${label} is a value, not a malformed field`);
    }
    // A known label or a heading still ends the block, so the D-011 and D-015 malformed-field denials hold.
    for (const [text, field] of [['Objective:\nTier: strong', 'Objective'], ['Objective:\nReport cap: 5', 'Objective'], ['Anchors:\nRoute override: x', 'Anchors'], ['## Tier\n## Effort', 'Tier'], ['Tier:\nEffort: high', 'Tier']]) {
      expect(readField(text, field).state === 'malformed', `${JSON.stringify(text)} must still read ${field} as malformed`);
    }
    denied(fire({ subagent_type: IMP, prompt: brief().replace('Objective: x', 'Objective:\nRound budget: 25') }, { rows: [] }), /missing: Objective; Objective has a label but no value/, 'an empty Objective before a known label is still denied');
    // The Scope readers differ (the ledger's scopeText ends at any Label: line, readField at a known one); the surface counts both.
    denied(send(REV, { scope: '\nNote: read-only.\n- src/auth/login.js' }), /derive surface=security/, 'a security path below a Note: line in a reviewer Scope still derives its surface');
    denied(send(IMP, { scope: '\nNote: read-only.\n- plugins/code-ops-suite/hooks/dispatch-guard.mjs' }), /derive surface=gate-script/, 'a gate-script path below a Note: line still derives its surface');
    // Every shipped Contract field is a known label, so the static list cannot drift from the agents.
    const plugins = join(root, 'plugins');
    const contractFields = new Set();
    for (const plugin of readdirSync(plugins)) {
      const agentsDir = join(plugins, plugin, 'agents');
      if (!existsSync(agentsDir)) continue;
      for (const file of readdirSync(agentsDir).filter((name) => name.endsWith('.md'))) {
        const line = /^Brief requires:[ \t]*(.+)$/m.exec(readFileSync(join(agentsDir, file), 'utf8'))?.[1];
        for (const field of (line ?? '').split(',').map((part) => part.trim()).filter(Boolean)) contractFields.add(field);
      }
    }
    const unknownFields = [...contractFields].filter((field) => !KNOWN_LABELS.some((known) => known.toLowerCase() === field.toLowerCase()));
    expect(contractFields.size >= 10 && !unknownFields.length, `every Contract field must be a known label, missing: ${unknownFields.join(', ')} (of ${contractFields.size})`);

    // Unrouted agents: a Tier: premium line on the frontier model would exempt its ledger row from the cap with no routing check behind it.
    const PLAIN = 'code-ops-suite:plain';
    denied(send(PLAIN, { tier: 'premium' }, { model: 'fable' }), /Tier: premium on an agent whose Contract does not require Tier gets no routing check/, 'premium on the frontier model for an agent with no Tier Contract');
    quiet(send(PLAIN, { tier: 'premium' }, { model: 'opus' }), 'premium text on a non-frontier model for an agent with no Tier Contract');
    quiet(send(PLAIN, { tier: 'strong' }, { model: 'fable' }), 'a non-premium Tier on the frontier model for an agent with no Tier Contract');
    quiet(fire({ subagent_type: PLAIN, prompt: brief().replace('\nTier: strong', '\n## Tier\npremium'), model: 'fable' }, { rows: [] }), 'a heading-form premium on an unrouted agent is recorded with no Tier, so the ledger counts it');

    // The executed form table: for every single-occurrence Tier form, what the guard reads, what the real ledger parser records,
    // and whether the next frontier dispatch counts the row. The ledger may record the same Tier or none; premium is exempt only
    // when the ledger recorded premium, and a null Tier on the frontier model counts as frontier.
    const FORMS = [
      ['inline', (v) => `Tier: ${v}`], ['bold label', (v) => `**Tier:** ${v}`], ['bold name', (v) => `**Tier**: ${v}`], ['bulleted', (v) => `- Tier: ${v}`],
      ['numbered', (v) => `1. Tier: ${v}`], ['indented', (v) => `    Tier: ${v}`], ['parenthetical', (v) => `Tier (routed): ${v}`], ['quoted value', (v) => `Tier: \`${v}\``],
      ['heading with colon', (v) => `## Tier: ${v}`], ['heading, value below', (v) => `## Tier\n${v}`], ['heading, bulleted value below', (v) => `## Tier\n- ${v}`],
      ['empty label, value below', (v) => `Tier:\n  ${v}`],
    ];
    const table = [];
    let formId = 0;
    for (const crlf of [false, true]) {
      for (const [label, form] of FORMS) {
        for (const value of ['frontier', 'premium']) {
          let prompt = withTier(`\n${form(value)}`);
          if (crlf) prompt = prompt.replace(/\n/g, '\r\n');
          const name = `${label}${crlf ? ' (CRLF)' : ''}, ${value}`;
          const guardTier = word(readField(prompt, 'Tier').value);
          const row = rowsFromPayload({ hook_event_name: 'PostToolUse', session_id: 'sess-1', cwd: home, tool_name: 'Agent', tool_input: { subagent_type: IMP, description: 'x', prompt, model: 'fable' },
            tool_response: { status: 'async_launched', agentId: `form-${formId++}` } })[0];
          const ledgerTier = row?.requestedTier ?? null;
          expect(fieldCount(prompt, 'Tier') === 1, `${name}: one Tier occurrence`);
          expect(guardTier === value, `${name}: the guard must read ${value}, got ${guardTier}`);
          expect(ledgerTier === null || ledgerTier === guardTier, `${name}: the ledger must record the guard's Tier or none, got ${ledgerTier}`);
          expect(ledgerTier !== 'premium' || premiumLabelled(prompt), `${name}: a ledger-recorded premium must be one the guard's premium check sees`);
          const counted = CAP.test(reasonOf(fire({ subagent_type: IMP, prompt: brief({ tier: 'frontier' }), model: 'fable' }, { rows: [row] })) ?? '');
          expect(counted === (ledgerTier !== 'premium'), `${name}: counted as frontier must be ${ledgerTier !== 'premium'}, got ${counted}`);
          table.push(`${name.padEnd(46)} guard=${guardTier.padEnd(9)} ledger=${String(ledgerTier).padEnd(9)} ${counted ? 'frontier peer' : 'exempt'}`);
        }
      }
    }
    seed([]);
    console.log(`     form table (single Tier occurrence; guard reads / ledger records / next frontier dispatch counts it):\n       ${table.join('\n       ')}`);

    // The real round trip: the guard decides, the real ledger hook records, and the next frontier dispatch meets the cap.
    const ledgerEnv = { ...process.env, CODE_OPS_HOME: home, CODE_OPS_AGENT_LEDGER: '' };
    const dispatchReal = (prompt, id, model = 'fable') => {
      const input = { subagent_type: IMP, description: 'real', prompt, model };
      const out = fire(input);
      if (!denies(out)) {
        const ran = spawnSync(process.execPath, [join(suite, 'hooks', 'agent-ledger.mjs')], { encoding: 'utf8', env: ledgerEnv, timeout: 20000,
          input: JSON.stringify({ hook_event_name: 'PostToolUse', session_id: 'sess-1', cwd: home, tool_name: 'Agent', tool_input: input, tool_response: { status: 'async_launched', agentId: id } }) });
        expect(ran.status === 0, `the real ledger hook ran: ${ran.stderr}`);
      }
      return out;
    };
    const FRONTIER_ADVICE = /Tier: frontier is above the routed strong/;
    seed([]);
    advised(dispatchReal(brief({ unit: 'rl1' }).replace('\nTier: strong', '\n## Tier\nfrontier'), 'rl1'), FRONTIER_ADVICE, 'real ledger: a heading-form frontier peer is allowed once');
    denied(dispatchReal(brief({ unit: 'rl2', tier: 'frontier' }), 'rl2'), CAP, 'real ledger: the next frontier dispatch is capped after a heading-form frontier peer');
    seed([]);
    quiet(dispatchReal(brief({ unit: 'rl3', tier: 'premium', basis: hard.basis }), 'rl3'), 'real ledger: a triggered inline premium is allowed');
    quiet(dispatchReal(brief({ unit: 'rl4', tier: 'premium', basis: hard.basis }), 'rl4'), 'real ledger: a second triggered premium is not counted');
    advised(dispatchReal(brief({ unit: 'rl5', tier: 'frontier' }), 'rl5'), FRONTIER_ADVICE, 'real ledger: the first frontier peer after premiums is allowed');
    denied(dispatchReal(brief({ unit: 'rl6', tier: 'frontier' }), 'rl6'), CAP, 'real ledger: the second frontier peer is capped');
    seed([]);
    // A triggered premium written as a heading is recorded with no Tier, so it counts as a frontier peer: it costs the lead one
    // peer, and it never admits a second.
    quiet(dispatchReal(brief({ unit: 'rl7', basis: hard.basis }).replace('\nTier: strong', '\n## Tier\npremium'), 'rl7'), 'real ledger: a triggered heading-form premium is allowed');
    denied(dispatchReal(brief({ unit: 'rl8', tier: 'frontier' }), 'rl8'), CAP, 'real ledger: a heading-form premium counts as a frontier peer (fail closed)');
    seed([]);

    // Mutants: each rule's removal must change the outcome of the case that guards it.
    const mutantRoot = join(home, 'mutant-d025');
    mkdirSync(join(mutantRoot, 'hooks'), { recursive: true });
    cpSync(join(suite, 'scripts'), join(mutantRoot, 'scripts'), { recursive: true });
    copySiblings(join(mutantRoot, 'hooks'));
    const mutate = (name, from, to, input, killed, { inModule = true, tool } = {}) => {
      const mutantHook = writeMutant(mutantRoot, name, from, to, inModule);
      const out = fire(input, { tool, hookFile: mutantHook, rows: [] });
      expect(killed(out), `the ${name} mutant must change the outcome, got ${JSON.stringify(out)}`);
    };
    const allows = (out) => !denies(out);
    const bypassInput = (label) => ({ subagent_type: IMP, prompt: withTier(bypass[label]), model: 'fable' });
    mutate('mutant-d025-no-repeat-denial', 'if (repeated.length) denials.push(duplicateDenial(repeated));', 'void repeated;', bypassInput('a Tier heading with the value below it, then an inline premium'), allows);
    mutate('mutant-d025-no-heading-count', 'return [...prompt.matchAll(colon)].length + [...prompt.matchAll(heading)].length;', 'return [...prompt.matchAll(colon)].length;',
      bypassInput('a Tier heading with the value below it, then an inline premium'), allows);
    mutate('mutant-d025-line-split-count', 'return [...prompt.matchAll(colon)].length + [...prompt.matchAll(heading)].length;',
      "return prompt.split(/\\r?\\n/).filter((line) => new RegExp(colon.source, 'i').test(line) || new RegExp(heading.source, 'i').test(line)).length;",
      bypassInput('a Tier heading, a U+2028 line break, then an inline premium'), allows);
    mutate('mutant-d025-any-label-ends-block', 'KNOWN_LABEL_LINE.test(line) || HEADING_LINE.test(line)', '/^[ \\t]*[A-Za-z][A-Za-z\\t -]{0,40}:/.test(line) || HEADING_LINE.test(line)',
      { subagent_type: IMP, prompt: objBrief }, denies);
    mutate('mutant-d025-unrouted-premium', 'ctx.frontierModel && premiumLabelled(prompt)', 'false', { subagent_type: PLAIN, prompt: brief({ tier: 'premium' }), model: 'fable' }, allows);
    mutate('mutant-d025-scope-readers', "`${libs.scopeText(prompt)} ${readField(prompt, 'Scope').value ?? ''}`", 'libs.scopeText(prompt)',
      { subagent_type: REV, prompt: brief({ scope: '\nNote: read-only.\n- src/auth/login.js', basis: 'review; surface=none; ambiguity=low; reversible=yes' }) }, allows);
    mutate('mutant-d025-workflow-repeat', "if (fieldCount(call.prompt, 'Route basis') > 1) repeatedBasis.push(index + 1);", '',
      { script: wfPrompt('\n## Route basis\nexecution; surface=none; ambiguity=low; reversible=yes') }, allows, { inModule: false, tool: 'Workflow' });
    seed([]);
  }
  console.log('ok   a repeated routed field is denied in every form and path, the frontier cap holds across the guard and the real ledger, a value block ends only at a known label or a heading, and the repeat, count, terminator, unrouted-premium, Scope, and Workflow mutants fail');

  // An agent whose Contract does not list Tier keeps today's behavior exactly.
  const plainBrief = 'Scope: plugins/code-ops-suite/hooks/dispatch-guard.mjs\nObjective: x\nRound budget: 9\nReport cap: 1\nReport path: r.md\nExpected return: x\n'
    + 'Tier: ultra\nEffort: xhigh\nRoute basis: nonsense';
  for (const model of ['haiku', 'opus', 'fable', 'x']) {
    quiet(parseOut(runHook(dispatchCall({ subagent_type: 'code-ops-suite:plain', prompt: plainBrief, model }), { home, pluginRoot: suiteRoot, env: { CODE_OPS_HOME: home } })),
      `an agent with no Tier requirement and model ${model}`);
  }

  // Workflow: a literal model below the floor of its literal agentType denies; the floor and above pass.
  const runContract = contractLine(home);
  const wf = (script, guard) => parseOut(runHook(dispatchCall({ script }, { tool_name: 'Workflow' }), { home, pluginRoot: suiteRoot, guard }));
  denied(wf(`agent({ agentType: '${REV}', model: 'sonnet', prompt: 'x' });`), /call 1 sets model "sonnet" \(mid\), below the strong floor of code-ops-suite:reviewer/, 'a Workflow model below the floor');
  denied(wf(`agent({ agentType: '${REV}', model: 'claude-sonnet-5-5', prompt: 'x' });`), /call 1 sets model "claude-sonnet-5-5" \(mid\), below the strong floor/, '(f) a Workflow full Sonnet id below the strong floor');
  denied(wf(`agent({ agentType: '${REV}', prompt: 'x' });\nagent({ agentType: 'code-ops-suite:plain', model: 'haiku', prompt: 'x' });`), /call 2 sets model "haiku" \(light\), below the mid floor/, 'the failing call is named');
  quiet(wf(`${runContract}\nagent({ agentType: '${REV}', model: 'claude-opus-5-5', effort: 'high' }); agent({ agentType: '${REV}', model: 'opus' }); agent({ agentType: 'code-ops-suite:plain', model: 'sonnet' });`), 'Workflow models at or above their floors');
  quiet(wf(`${runContract}\nagent({ agentType: 'no-such:agent', model: 'haiku' }); agent({ agentType: '${REV}', model: 'unknown-model' });`), 'a model or agent the guard cannot rank');
  advised(wf(`agent({ agentType: '${REV}', model: choice });`), /not a literal string/, 'a Workflow model that is a variable');
  // One frontier dispatch per run covers a Workflow: literal frontier models in the script plus frontier ledger rows.
  seed([]);
  const fableCall = `agent({ agentType: '${REV}', model: 'fable' });`;
  quiet(wf(fableCall), 'one literal frontier Workflow call');
  denied(wf(`${fableCall}\n${fableCall}`), /frontier model on 2 agent\(\) call\(s\) and 0 frontier dispatch/, 'two literal frontier Workflow calls');
  quiet(wf(`${runContract}\n${fableCall}\nagent({ agentType: '${REV}', model: 'opus' });`), 'one frontier and one strong (opus) Workflow call');
  seed([{ status: 'dispatched', agent_id: 'f4', agent_type: IMP, session_id: 'sess-1', unit: 'u11', appliedModel: 'fable' }]);
  denied(wf(fableCall), /frontier model on 1 agent\(\) call\(s\) and 1 frontier dispatch\(es\) already ran/, 'a frontier Workflow call after a frontier ledger row');
  quiet(wf(`agent({ agentType: '${REV}', model: 'opus' });`), 'a strong (opus) Workflow call after a frontier ledger row');
  // A Workflow call has no Tier line, so it fails closed: a prior ledger row that asked for premium is not counted, a Workflow fable call is.
  seed([{ status: 'dispatched', agent_id: 'f5', agent_type: IMP, session_id: 'sess-1', unit: 'u12', requestedTier: 'premium', appliedModel: 'fable' }]);
  quiet(wf(fableCall), 'a literal fable Workflow call after a premium ledger row is the first frontier peer');
  denied(wf(`${fableCall}\n${fableCall}`), /frontier model on 2 agent\(\) call\(s\) and 0 frontier dispatch/, 'two fable Workflow calls still deny after a premium ledger row');
  seed([]);
  const warned = wf(`agent({ agentType: '${REV}', model: 'sonnet' });`, 'warn');
  expect(Object.hasOwn(warned?.hookSpecificOutput ?? {}, 'additionalContext') && !Object.hasOwn(warned?.hookSpecificOutput ?? {}, 'permissionDecision'),
    `warn mode must downgrade the Workflow model denial, got ${JSON.stringify(warned)}`);

  // spawn_subagent and spawn_agent: a literal xhigh or max effort denies; high passes.
  const spawn = (tool, input) => parseOut(runHook(dispatchCall({ prompt: 'Round budget: 5', ...input }, { tool_name: tool }), { home, pluginRoot: suiteRoot }));
  denied(spawn('spawn_subagent', { effort: 'xhigh' }), /spawn_subagent sets effort above high/, 'spawn_subagent xhigh');
  denied(spawn('spawn_agent', { reasoning_effort: 'max' }), /spawn_agent sets reasoning_effort above high/, 'spawn_agent max');
  quiet(spawn('spawn_subagent', { effort: 'high' }), 'spawn_subagent high');
  quiet(spawn('spawn_agent', { reasoning_effort: 'low' }), 'spawn_agent low');

  // spawn_subagent and spawn_agent run the Tier and surface checks. Grok does not run the
  // Claude model named in the agent file, so a valid Tier is not rejected for that mismatch.
  const grokSpawn = (type, over) => parseOut(runHook(dispatchCall({
    subagent_type: type, prompt: brief(over),
  }, { tool_name: 'spawn_subagent' }), { home, pluginRoot: suiteRoot, grok: true, env: { CODE_OPS_HOME: home } }));
  quiet(grokSpawn(IMP, {}), 'a Grok implementer at Tier strong is silent');
  advised(grokSpawn(IMP, { tier: 'frontier' }), /Tier: frontier is above the routed strong/, 'a Grok frontier Tier does not demand a Claude model');
  expect(!/pass model/.test(contextOf(grokSpawn(IMP, { tier: 'frontier' })) ?? ''), 'a Grok frontier Tier must not ask for a Claude model');
  // The premium trigger check is host-independent: the route decides it on Grok too, with no model to compare.
  quiet(grokSpawn(IMP, { tier: 'premium', basis: hard.basis }), 'a triggered premium Tier on Grok with no model is silent');
  denied(grokSpawn(IMP, { tier: 'premium' }), /Tier: premium is above the routed strong \(rule 4\), and premium needs a trigger/, 'an untriggered premium Tier on Grok is denied');
  denied(grokSpawn(REV, { scope: 'src/auth/login.js', basis: 'review; surface=security; ambiguity=low; reversible=yes', tier: 'strong' }),
    /below premium at high effort \(rule 7a/, 'a Grok security review at strong still routes up');
  denied(parseOut(runHook(dispatchCall({
    subagent_type: IMP, prompt: brief({ tier: 'premium' }),
  }, { tool_name: 'spawn_agent' }), { home, pluginRoot: suiteRoot, env: { CODE_OPS_HOME: home } })),
    /Tier: premium but the dispatch runs at strong/, 'spawn_agent premium without a model still matches the frontmatter rung');

  // Warn mode downgrades every routing denial to context.
  const lax = send(REV, { tier: 'mid' }, { model: 'sonnet' }, { guard: 'warn' });
  expect(Object.hasOwn(lax?.hookSpecificOutput ?? {}, 'additionalContext') && !Object.hasOwn(lax?.hookSpecificOutput ?? {}, 'permissionDecision'),
    `warn mode must downgrade a routing denial, got ${JSON.stringify(lax)}`);

  // Fail open: with the vendored libraries absent, the routing checks skip and the field denial stays.
  const iso = join(home, 'iso', 'hooks');
  mkdirSync(iso, { recursive: true });
  for (const file of ['dispatch-guard.mjs', ...HOOK_SIBLINGS]) writeFileSync(join(iso, file), readFileSync(join(suite, 'hooks', file), 'utf8'));
  const bare = (input) => spawnSync('node', [join(iso, 'dispatch-guard.mjs')], {
    input: JSON.stringify(dispatchCall(input)), encoding: 'utf8',
    env: { ...process.env, HOME: home, USERPROFILE: home, CODE_OPS_HOME: home, CODE_OPS_DISPATCH_GUARD: '', CLAUDE_PLUGIN_ROOT: suiteRoot },
  });
  let res = bare({ subagent_type: REV, prompt: brief({ tier: 'mid' }), model: 'sonnet' });
  expect(res.status === 0 && res.stdout === '', `a missing routing library must skip the routing checks, got ${res.status}/${JSON.stringify(res.stdout)}`);
  res = bare({ subagent_type: REV, prompt: 'Round budget: 5', model: 'sonnet' });
  expect(/missing: Scope/.test(parseOut(res)?.hookSpecificOutput?.permissionDecisionReason ?? ''), `the field denial must survive a missing routing library, got ${JSON.stringify(res.stdout)}`);
  // Each library alone: a copy of the suite scripts with one file removed skips the routing checks; the full copy denies.
  const isolated = (name, without, sabotage) => {
    const root = join(home, name);
    mkdirSync(join(root, 'hooks'), { recursive: true });
    for (const file of ['dispatch-guard.mjs', ...HOOK_SIBLINGS]) writeFileSync(join(root, 'hooks', file), readFileSync(join(suite, 'hooks', file), 'utf8'));
    cpSync(join(suite, 'scripts'), join(root, 'scripts'), { recursive: true });
    if (without) rmSync(join(root, 'scripts', without));
    if (sabotage) sabotage(join(root, 'scripts'));
    return (input) => spawnSync('node', [join(root, 'hooks', 'dispatch-guard.mjs')], {
      input: JSON.stringify(dispatchCall(input)), encoding: 'utf8',
      env: { ...process.env, HOME: home, USERPROFILE: home, CODE_OPS_HOME: home, CODE_OPS_DISPATCH_GUARD: '', CLAUDE_PLUGIN_ROOT: suiteRoot },
    });
  };
  const below = { subagent_type: REV, prompt: brief({ tier: 'mid' }), model: 'sonnet' };
  expect(parseOut(isolated('iso-full')(below))?.hookSpecificOutput?.permissionDecision === 'deny', 'the isolated full copy of the scripts must still deny, or the fail-open cases prove nothing');
  for (const missing of ['route-unit.mjs', 'agent-ledger.mjs']) {
    res = isolated(`iso-no-${missing}`, missing)(below);
    expect(res.status === 0 && res.stdout === '', `a missing ${missing} must skip the routing checks, got ${res.status}/${JSON.stringify(res.stdout)}`);
  }
  // The one exception to fail open: a premium on the frontier model whose route cannot be computed is denied, and its
  // neighbours (a strong dispatch, a frontier peer) stay open. A route that throws is the same case as a missing library.
  const premiumFable = { subagent_type: IMP, prompt: brief({ tier: 'premium', basis: hard.basis }), model: 'fable' };
  const strongOpus = { subagent_type: IMP, prompt: brief({}), model: 'claude-opus-5-5' };
  const frontierFable = { subagent_type: IMP, prompt: brief({ tier: 'frontier' }), model: 'fable' };
  const throwing = isolated('iso-throws', null, (scripts) => {
    const file = join(scripts, 'route-unit.mjs');
    const text = readFileSync(file, 'utf8');
    expect(text.includes('export function routeUnit(basis) {'), 'the routeUnit sabotage target is gone');
    writeFileSync(file, text.replace('export function routeUnit(basis) {', "export function routeUnit(basis) {\n  throw new Error('boom');"));
  });
  const isoRuns = [['a missing route-unit.mjs', isolated('iso-p-no-route', 'route-unit.mjs')], ['a missing agent-ledger.mjs', isolated('iso-p-no-ledger', 'agent-ledger.mjs')],
    ['a routeUnit that throws', throwing]];
  for (const [label, run] of isoRuns) {
    denied(parseOut(run(premiumFable)), /premium runs the frontier model, but its Route basis cannot be routed/, `a premium on fable with ${label}`);
    res = run(strongOpus);
    expect(res.status === 0 && res.stdout === '', `a strong dispatch with ${label} must stay fail open, got ${res.status}/${JSON.stringify(res.stdout)}`);
    res = run(frontierFable);
    expect(!/permissionDecision/.test(res.stdout), `a frontier peer with ${label} must stay fail open, got ${res.stdout}`);
  }
  cleanup();
  console.log('ok   routing: tier against rung, floor, surface from Scope, 7a-7d with the override rule, effort, frontier count, Workflow model, spawn effort, and an agent without Tier is untouched');
}

// ---------------------------------------------------------------- fail open

{
  const { home, cleanup } = fakeHome();
  const cases = [
    ['bad JSON', '{not json'],
    ['empty stdin', ''],
    ['a JSON scalar', '42'],
    ['another event name', JSON.stringify({ ...subagentCall('agent-F'), hook_event_name: 'PostToolUse' })],
    ['no tool name and no agent id', JSON.stringify({ hook_event_name: 'PreToolUse', cwd: 'C:/fixture-project' })],
    ['a dispatch with no tool_input', JSON.stringify({ hook_event_name: 'PreToolUse', tool_name: 'Agent', cwd: 'C:/fixture-project' })],
    ['an empty agent id', JSON.stringify(subagentCall(''))],
  ];
  for (const [name, input] of cases) {
    const r = runHook(input, { home, budget: 1 });
    expect(r.status === 0 && r.stdout === '', `${name}: must exit 0 with no output, got ${r.status}/${JSON.stringify(r.stdout)}`);
  }
  console.log(`ok   ${cases.length} malformed or missing-evidence payloads fail open`);

  const bom = runHook(`\uFEFF${JSON.stringify(subagentCall('agent-G'))}`, { home, budget: 1 });
  expect(bom.status === 0 && bom.stdout !== '', `a BOM-prefixed payload is still read, got ${JSON.stringify(bom.stdout)}`);
  console.log('ok   a BOM-prefixed payload is still read');

  // An unwritable state directory fails open rather than blocking the tool call.
  const blocked = join(home, 'blocked');
  mkdirSync(blocked, { recursive: true });
  writeFileSync(join(blocked, '.claude'), 'not a directory');
  const r = runHook(subagentCall('agent-H'), { home: blocked, budget: 1 });
  expect(r.status === 0 && r.stdout === '', `an unwritable counter store must fail open, got ${r.status}/${JSON.stringify(r.stdout)}`);
  console.log('ok   an unwritable counter store fails open');
  cleanup();
}

// ---------------------------------------------------------------- lead inline-streak guard

{
  const { home, cleanup } = fakeHome();
  const transcript = join(home, 'lead.jsonl');
  const userLine = (uuid, content) => JSON.stringify({ type: 'user', uuid, message: { role: 'user', content } });
  const toolResult = JSON.stringify({ type: 'user', uuid: 'u-result', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't', content: 'x' }] } });
  const lead = (tool = 'Bash', extra = {}) => ({
    hook_event_name: 'PreToolUse', session_id: 'sess-lead', cwd: 'C:/fixture-project', transcript_path: transcript,
    tool_name: tool, tool_input: { command: 'SECRET-LEAD-COMMAND' }, tool_use_id: 'tu-l', ...extra,
  });
  const streakOf = (r) => /Lead inline streak: (\d+) hands-on/.exec(contextOf(parseOut(r)) ?? parseOut(r)?.hookSpecificOutput?.permissionDecisionReason ?? '')?.[1];
  // Runs `n` calls and returns the streak number each reported, or '-' for a silent call.
  const run = (n, call = lead(), opts = {}) => Array.from({ length: n }, () => streakOf(runHook(call, { home, ...opts })) ?? '-');
  writeFileSync(transcript, `${userLine('u-1', 'first prompt')}\n`);

  let seen = run(8, lead(), { env: { CODE_OPS_LEAD_STREAK: '' } });
  expect(seen.slice(0, 7).every((v) => v === '-') && seen[7] === '8', `the lead must warn at call 8 only, got ${seen}`);
  const ninth = runHook(lead(), { home, env: { CODE_OPS_LEAD_STREAK: '' } });
  expect(ninth.stdout === '' && !/SECRET-LEAD-COMMAND/.test(readFileSync(rowsFile, 'utf8')), 'call 9 is silent and no row carries command text');
  console.log('ok   the lead warns at the eighth hands-on call and logs no command text');

  expect(run(24, lead(), { env: { CODE_OPS_LEAD_STREAK: '' } }).every((v) => v === '-'), 'the advisory must be sent once per session');
  console.log('ok   the advisory is sent once per session');

  // Deny mode speaks at every multiple, so it exposes the streak count for the cases below.
  const opts = { env: { CODE_OPS_LEAD_STREAK: '3', CODE_OPS_LEAD_GUARD: 'deny' } };
  seen = run(3, lead('Grep', { session_id: 'sess-rep' }), opts);
  expect(seen.join() === '-,-,3', `CODE_OPS_LEAD_STREAK=3 must warn at call 3, got ${seen}`);
  seen = run(3, lead('Read', { session_id: 'sess-rep' }), opts);
  expect(seen.join() === '-,-,6', `the denial must repeat at 6, got ${seen}`);
  console.log('ok   the threshold is configurable and the denial repeats every multiple');

  const sub = run(6, { ...lead('Bash', { session_id: 'sess-agent' }), agent_id: 'agent-L', agent_type: 'implementer' }, { ...opts, budget: 99 });
  expect(sub.every((v) => v === '-'), `a subagent must never see the lead guard, got ${sub}`);
  expect(run(2, lead('Bash', { session_id: 'sess-agent' }), opts).join() === '-,-', 'a subagent call must not count toward the lead streak');
  console.log('ok   a subagent neither sees nor feeds the lead streak');

  const other = lead('Bash', { session_id: 'sess-other' });
  run(2, other, opts);
  for (const tool of ['update_plan', 'SendMessage', 'ToolSearch', 'Monitor', 'mcp__x__y']) runHook(lead(tool, { session_id: 'sess-other' }), { home, ...opts });
  expect(streakOf(runHook(other, { home, ...opts })) === '3', 'other tools must neither count nor reset the streak');
  console.log('ok   other tools neither count nor reset');

  const dispatch = lead('Agent', { session_id: 'sess-reset', tool_input: { subagent_type: 'code-ops-suite:probe', prompt: FULL_BRIEF } });
  run(2, lead('Bash', { session_id: 'sess-reset' }), opts);
  runHook(dispatch, { home, ...opts });
  seen = run(3, lead('Bash', { session_id: 'sess-reset' }), opts);
  expect(seen.join() === '-,-,3', `a dispatch must reset the streak, got ${seen}`);
  console.log('ok   a dispatch resets the streak');

  const prompted = lead('Bash', { session_id: 'sess-turn' });
  run(2, prompted, opts);
  writeFileSync(transcript, `${userLine('u-1', 'first prompt')}\n${toolResult}\n${userLine('u-2', [{ type: 'text', text: 'next' }])}\n${toolResult}\n`);
  seen = run(3, prompted, opts);
  expect(seen.join() === '-,-,3', `a new real prompt must reset the streak (a tool result must not), got ${seen}`);
  writeFileSync(transcript, `${userLine('u-2', 'next')}\n${toolResult}\n`);
  expect(run(3, prompted, opts).join() === '-,-,6', 'a tail whose latest prompt is unchanged must keep the streak');
  writeFileSync(transcript, `${toolResult}\n`);
  expect(run(3, prompted, opts).join() === '-,-,9', 'a tail with no prompt must keep the stored uuid and the streak');
  console.log('ok   a new user prompt in the transcript tail resets; tool results and an empty tail do not');

  // Entries that sit in the transcript as `user` rows but are not operator prompts: none may reset.
  const noise = {
    'a task notification': JSON.stringify({ type: 'user', uuid: 'u-note', origin: { kind: 'task-notification' }, message: { role: 'user', content: '<task-notification>done</task-notification>' } }),
    'a compact summary': JSON.stringify({ type: 'user', uuid: 'u-sum', isCompactSummary: true, message: { role: 'user', content: 'This session is being continued from a summary' } }),
    'a system-reminder entry': userLine('u-rem', '<system-reminder>context</system-reminder>'),
    'a local-command-stdout entry': userLine('u-out', '<local-command-stdout>ok</local-command-stdout>'),
  };
  for (const [name, line] of Object.entries(noise)) {
    const call = lead('Bash', { session_id: `sess-noise-${name.replaceAll(' ', '-')}` });
    writeFileSync(transcript, `${userLine('u-1', 'first prompt')}
`);
    run(2, call, opts);
    writeFileSync(transcript, `${userLine('u-1', 'first prompt')}
${line}
${toolResult}
`);
    seen = run(1, call, opts);
    expect(seen.join() === '3', `${name} must not reset the streak, got ${seen}`);
  }
  console.log('ok   task notifications, compact summaries, system reminders, and command output do not reset the streak');

  // A denial already on the call carries the advisory (and its decision row) instead of dropping it.
  {
    const fixture = legacyRepo();
    const write = lead('Write', { session_id: 'sess-legacy', cwd: fixture.repo, tool_input: { file_path: 'docs/old/a.md', content: 'x' } });
    const held = parseOut(runHook(write, { home, env: { CODE_OPS_LEAD_STREAK: '1' } }))?.hookSpecificOutput;
    expect(held?.permissionDecision === 'deny' && /Legacy path guard:/.test(held.permissionDecisionReason) && /Lead inline streak: 1/.test(held.permissionDecisionReason),
      `a legacy-path denial must carry the streak line, got ${JSON.stringify(held)}`);
    fixture.cleanup();
    console.log('ok   a held denial carries the streak advisory');
  }

  // A dispatch the ceiling gate denies does not reset the streak.
  {
    const ceilingTranscript = transcriptAt(home, 310_000, 'ceiling.jsonl');
    const sess = 'sess-ceil-streak';
    run(2, lead('Bash', { session_id: sess }), opts);
    const clean = { description: 'build it', prompt: FULL_BRIEF, subagent_type: 'code-ops-suite:implementer', effort: 'high' };
    const blocked = parseOut(runHook(dispatchCall(clean, { cwd: 'C:/fixture-project', session_id: sess, transcript_path: ceilingTranscript }), { home, ceiling: '300000', ...opts }));
    expect(blocked?.hookSpecificOutput?.permissionDecision === 'deny', `the dispatch must be denied by the ceiling, got ${JSON.stringify(blocked)}`);
    seen = run(1, lead('Bash', { session_id: sess }), opts);
    expect(seen.join() === '3', `a denied dispatch must not reset the streak, got ${seen}`);
    console.log('ok   a dispatch denied by the ceiling gate leaves the streak alone');
  }

  const deny = runHook(lead('Bash', { session_id: 'sess-deny' }), { home, env: { CODE_OPS_LEAD_STREAK: '1', CODE_OPS_LEAD_GUARD: 'deny' } });
  expect(/"permissionDecision":"deny"/.test(deny.stdout) && /Lead inline streak: 1/.test(deny.stdout), `deny mode must deny at the threshold, got ${deny.stdout}`);
  const warned = runHook(lead('Bash', { session_id: 'sess-deny2' }), { home, guard: 'warn', env: { CODE_OPS_LEAD_STREAK: '1', CODE_OPS_LEAD_GUARD: 'deny' } });
  expect(!/permissionDecision/.test(warned.stdout) && /Lead inline streak: 1/.test(warned.stdout), 'CODE_OPS_DISPATCH_GUARD=warn must downgrade deny to an advisory');
  console.log('ok   deny mode denies, and the whole-hook warn mode downgrades it');

  const silenced = [['CODE_OPS_LEAD_GUARD=OFF', { env: { CODE_OPS_LEAD_GUARD: 'OFF' } }], ['CODE_OPS_LEAD_GUARD=0', { env: { CODE_OPS_LEAD_GUARD: '0' } }], ['CODE_OPS_DISPATCH_GUARD=off', { guard: 'off' }]];
  for (const [name, o] of silenced) {
    const r = runHook(lead('Bash', { session_id: `sess-${name}` }), { home, ...o, env: { CODE_OPS_LEAD_STREAK: '1', ...o.env } });
    expect(r.status === 0 && r.stdout === '', `${name} must silence the lead guard, got ${r.stdout}`);
  }
  console.log('ok   the lead guard off values and the whole-hook switch silence it');

  for (const bad of ['{"tool_name":"Bash","session_id":"s","transcript_path":5,"cwd":7}', '{"tool_name":"Bash","session_id":["x"]}', '[]']) {
    const r = runHook(bad, { home, env: { CODE_OPS_LEAD_STREAK: '1' } });
    expect(r.status === 0 && !/permissionDecision/.test(r.stdout), `a malformed payload must fail open, got ${r.status}/${r.stdout}`);
  }
  console.log('ok   a malformed payload fails open');
  cleanup();
}

// ---------------------------------------------------------------- workspace note (behaviour 11)

// A write outside the repository, the temp directory, and every host home earns one advisory line
// under the workspace-note gate, once per session and directory. The full contract is pinned in
// evals/workspace-layout/run.mjs; this block keeps the gate table's "every gate fires" rule honest.
{
  const { home, cleanup } = fakeHome();
  // Beside the main checkout: from a linked worktree, dirname(root) can still lie inside that checkout.
  const { resolveLayout } = await import('../../scripts/workspace-layout.mjs');
  const outside = join(dirname(resolveLayout(root, 'claude')?.mainTop ?? root), 'ws-outside', 'note.md');
  const write = (file, session = 'sess-ws', env = {}) => runHook({ hook_event_name: 'PreToolUse', tool_name: 'Write', tool_input: { file_path: file }, session_id: session, cwd: root },
    { home, env: { CODE_OPS_WORKSPACE_GUARD: '', ...env } });
  const first = write(outside);
  const body = parseOut(first)?.hookSpecificOutput;
  expect(first.status === 0 && /Workspace note:/.test(body?.additionalContext ?? ''), `a write outside the repository must earn a workspace note, got ${first.stdout}`);
  expect(body && body.permissionDecision === undefined && body.updatedInput === undefined && !/permissionDecision|updatedInput/.test(first.stdout),
    `the workspace note must carry no permissionDecision or updatedInput, got ${first.stdout}`);
  expect(write(join(dirname(outside), 'again.md')).stdout === '', 'a second write to the same directory in the session must be silent');
  expect(write(outside, 'sess-ws-off', { CODE_OPS_WORKSPACE_GUARD: 'off' }).stdout === '', 'CODE_OPS_WORKSPACE_GUARD=off must silence the note');
  expect(write(join(root, 'README.md'), 'sess-ws-in').stdout === '', 'a write inside the repository must be silent');
  const patch = runHook({ hook_event_name: 'PreToolUse', tool_name: 'apply_patch', tool_input: { input: `*** Begin Patch\n*** Add File: ${outside}\n+x\n*** End Patch` }, session_id: 'sess-ws-patch', cwd: root },
    { home, env: { CODE_OPS_WORKSPACE_GUARD: '' } });
  const patchBody = parseOut(patch)?.hookSpecificOutput;
  expect(patch.status === 0 && /Workspace note:/.test(patchBody?.additionalContext ?? '') && patchBody.permissionDecision === undefined && patchBody.updatedInput === undefined,
    `an apply_patch target outside the repository must earn the note and only the note, got ${patch.stdout}`);
  const relativePatch = runHook({ hook_event_name: 'PreToolUse', tool_name: 'apply_patch', tool_input: { input: '*** Begin Patch\n*** Add File: ../ws-outside/rel.md\n+x\n*** End Patch' }, session_id: 'sess-ws-patch-rel', cwd: root },
    { home, env: { CODE_OPS_WORKSPACE_GUARD: '' } });
  expect(relativePatch.stdout === '', `a relative apply_patch target stays silent, got ${relativePatch.stdout}`);
  console.log('ok   a write outside the repository earns one workspace note, with no decision or rewrite');
  cleanup();
}

// ---------------------------------------------------------------- decision rows

// Every case above wrote rows to the shared file. One row per deny or advisory output, ids and
// counts only, and every gate in the hook's table fired at least once across the cases.
{
  const rows = existsSync(rowsFile) ? readFileSync(rowsFile, 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line)) : [];
  expect(rows.length === expectedRows && rows.length > 0, `one row per deny or advisory output: expected ${expectedRows}, wrote ${rows.length}`);

  const KEYS = ['decision', 'gates', 'ledger', 'subagent', 'tool', 'ts', 'sessionId', 'v'].sort();
  const known = [...readFileSync(hook, 'utf8').slice(readFileSync(hook, 'utf8').indexOf('const GATES = ['))
    .split('\n];')[0].matchAll(/^ {2}\['([a-z-]+)', \//gm)].map((match) => match[1]);
  expect(known.length >= 12, `the eval must read the gate table from the hook, found ${known.length} ids`);
  const bad = rows.filter((row) => {
    const keys = Object.keys(row).filter((key) => key !== 'workflow').sort();
    return JSON.stringify(keys) !== JSON.stringify(KEYS) || row.v !== 1 || !['deny', 'advisory'].includes(row.decision)
      || !Number.isFinite(Date.parse(row.ts)) || !Array.isArray(row.gates) || !row.gates.length || !Array.isArray(row.ledger)
      || row.gates.some((id) => !known.includes(id)) || row.ledger.some((id) => !/^[A-Z0-9]+-\d+$/.test(id))
      || typeof row.subagent !== 'boolean' || (row.sessionId !== null && typeof row.sessionId !== 'string');
  });
  expect(!bad.length, `every row must carry exactly the contract fields and known ids, got ${JSON.stringify(bad[0])}`);
  const unclassified = rows.filter((row) => row.gates.includes('other'));
  expect(!unclassified.length, `no output may fall outside the gate table, got ${JSON.stringify(unclassified[0])}`);
  const fired = new Set(rows.flatMap((row) => row.gates));
  const silentGates = known.filter((id) => !fired.has(id));
  expect(!silentGates.length, `every gate must fire in at least one case, never fired: ${silentGates.join(', ')}`);
  expect(rows.some((row) => row.decision === 'deny') && rows.some((row) => row.decision === 'advisory'), 'the rows must include both denials and advisories');
  expect(rows.some((row) => row.subagent) && rows.some((row) => !row.subagent), 'the rows must mark subagent and main-thread decisions');
  console.log(`ok   ${rows.length} decision rows match ${expectedRows} deny or advisory outputs; ${known.length} gates fired, none outside the table`);

  // A Workflow row carries the call counts and nothing else of the script.
  const { home, cleanup } = fakeHome();
  const before = rows.length;
  const secret = 'SENTINEL-ROW-TEXT-8841';
  const script = `agent({ agentType: 'code-ops-suite:implementer', prompt: '${secret}' });\nagent(options);\nagent({ prompt: '${secret}' });`;
  const r = runHook(dispatchCall({ script }, { tool_name: 'Workflow', session_id: 'sess-W', cwd: 'C:/secret-project-dir' }), { home });
  const after = readFileSync(rowsFile, 'utf8').split('\n').filter(Boolean);
  const last = JSON.parse(after.at(-1) ?? 'null');
  expect(after.length === before + 1 && r.stdout !== '', `a denied Workflow must write one row, wrote ${after.length - before}`);
  expect(last?.tool === 'Workflow' && last.decision === 'deny' && last.sessionId === 'sess-W' && last.gates.includes('wide-type')
    && last.workflow?.calls === 3 && last.workflow.unreadable === 1 && last.workflow.contract === false && last.workflow.workflowArgs === 'second',
    `the Workflow row must carry the call and unreadable counts and no contract line, got ${JSON.stringify(last)}`);
  runHook(dispatchCall({ script: `// Run contract: x.json\n${script}` }, { tool_name: 'Workflow', session_id: 'sess-W', cwd: 'C:/secret-project-dir' }), { home });
  const afterLine = readFileSync(rowsFile, 'utf8').split('\n').filter(Boolean);
  const withLine = JSON.parse(afterLine.at(-1) ?? 'null');
  expect(withLine?.workflow?.contract === true && withLine.gates.includes('workflow-contract'),
    `a Workflow with a bad contract line must record the flag and the advisory gate, got ${JSON.stringify(withLine)}`);
  expect(!/SENTINEL|secret-project-dir|agentType|prompt/.test(readFileSync(rowsFile, 'utf8')), 'a row must carry no script, brief, or path text');
  console.log('ok   a Workflow row carries the call and unreadable counts and no script or path text');

  // The off switch, the default location, and a write failure.
  const offRun = runHook(dispatchCall({ subagent_type: 'general-purpose', prompt: 'x' }), { home, env: { CODE_OPS_RECEIPTS: 'off' } });
  expect(offRun.stdout !== '' && !existsSync(join(home, '.claude', 'code-ops', 'guard-decisions.jsonl')) && readFileSync(rowsFile, 'utf8').split('\n').filter(Boolean).length === afterLine.length,
    'CODE_OPS_RECEIPTS=off must still decide but write no row');
  const defaulted = runHook(dispatchCall({ subagent_type: 'general-purpose', prompt: 'x' }), { home, env: { CODE_OPS_RECEIPTS: '' } });
  const homeRows = join(home, '.claude', 'code-ops', 'guard-decisions.jsonl');
  expect(defaulted.stdout !== '' && existsSync(homeRows) && JSON.parse(readFileSync(homeRows, 'utf8').trim()).gates.includes('wide-type'),
    'with no CODE_OPS_RECEIPTS the row goes to ~/.claude/code-ops/guard-decisions.jsonl');
  writeFileSync(join(home, 'file-not-dir'), 'x');
  const unwritable = runHook(dispatchCall({ subagent_type: 'general-purpose', prompt: 'x' }), { home, env: { CODE_OPS_RECEIPTS: join(home, 'file-not-dir', 'r.jsonl') } });
  expect(unwritable.status === 0 && /"permissionDecision":"deny"/.test(unwritable.stdout), `an unwritable rows directory must fail open and still deny, got ${unwritable.status}/${unwritable.stdout}`);
  console.log('ok   CODE_OPS_RECEIPTS=off writes no row, the default location holds the row, and a write failure still decides');
  cleanup();
}

rmSync(rowsDir, { recursive: true, force: true });

if (fails.length) {
  for (const f of fails) console.log(`  x ${f}`);
  console.log(`\ndispatch-guard eval FAILED (${fails.length})`);
  process.exit(1);
}
console.log('\ndispatch-guard eval passed');
