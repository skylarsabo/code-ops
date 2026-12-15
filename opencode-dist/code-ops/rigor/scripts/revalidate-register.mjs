#!/usr/bin/env node
// Register freshness checker for the code-ops suite.
//
//   node scripts/revalidate-register.mjs <register.md> [...more] [--root <repo>] [--report-only]
//
// WHY: registers are live backlogs (CONVENTIONS SSOT). The proven field failure is
// a register that re-lists items already fixed in code — stale findings get re-ranked
// and re-shown. This re-greps each item's cited `file:line` against the CURRENT tree
// so a skill (or CI) can drop/re-tier anything that no longer reproduces BEFORE acting
// on it. It is a FLOOR, not a proof: PRESENT means the location still exists, not that
// the original defect is still there — confirm survivors by reading them.
//
// Statuses per item:
//   FRESH      every cited file:line still exists and is in range (and, if an Anchor is given, still carries it)
//   MOVED      file exists but the cited line is now out of range (code shifted/shrank)
//   DRIFTED    the cited line still exists but no longer contains the item's `Anchor:` substring — the
//              code under the citation changed (a hallucinated or stale citation). Only checked when the
//              item carries an `Anchor:` (a verbatim substring copied from the cited line, CONVENTIONS §9/§E).
//   GONE       a cited file no longer exists anywhere in the tree (likely resolved/moved)
//   AMBIGUOUS  the literal path is gone but >1 file matches its name, or a ref escapes root — verify by hand
//   NO-REF     the item cites no file:line (can't be auto-checked — verify by hand)
// Plus advisories (non-gating): an item's `Verified-at:` sha != the repo's current HEAD, and an
// item whose `Anchor:` value is not backtick/quote-delimited (unparseable, so its DRIFTED check is skipped).
//
// Exit: non-zero if any item is MOVED/DRIFTED/GONE/AMBIGUOUS/NO-REF (needs re-triage), unless
// --report-only. Exit 2 on a usage error: no register given, a bad/blank flag value, or an
// unrecognized --flag (rejected before it could be misread as a filename).
//
// STRICT MODE (opt-in; default behavior above is unchanged without these flags):
//   --strict --profile <finding|finding-rigor|leak|research|idea|consistency>
//     A fail-closed SCHEMA gate for the register's labeled per-item fields (weak-model floor:
//     an executing model that omits Tier/Disconfirmation/Proof no longer passes silently).
//     Per profile, each item block must carry the mandatory `Field:` labels with non-empty
//     values; under `finding-rigor`, a Tier CONFIRMED item must also carry a Proof: that
//     RESOLVES to evidence of an executed run or a kept artifact — an `RCPT-NNN` receipt id
//     present in the run's RUN_RECEIPTS.md (an `exit N` right after it must match the recorded
//     exit code), a cited file that exists in the tree (never the register itself), or a
//     backtick/quoted test name found in a test/spec file. An unexecuted backticked command is
//     NOT a proof. Otherwise the report says "attach a resolvable proof or downgrade to
//     PROBABLE" and the run fails. Under `consistency` (CONSISTENCY_REGISTER.md, artifact
//     grammar §(j)), the Enforcement: value must also cite an existing file in the tree.
//     A register file that carries schema labels but zero parseable item IDs fails under
//     strict (a mangled register otherwise
//     vacates every per-item gate); a file with no labels at all passes with an explicit
//     "(empty register)" notice. Severity floor: an item citing a sensitive path (auth/
//     session/token/secret/crypto/migration/deletion/payment) or a security/privacy Lens
//     whose Severity sits below high must carry a `Panel-exempt: <reason>` line.
//   --receipts <RUN_RECEIPTS.md>   (strict, finding-rigor)
//     The receipt ledger (scripts/run-proof.mjs row grammar) that an RCPT-NNN proof is looked up
//     in. Default: RUN_RECEIPTS.md beside the register, then at --root. A cited receipt with no
//     ledger, or absent from it, does not resolve.
//   --min-items <n>
//     Fails a register that carries fewer than n ANCHORED items (an item with a file:line
//     citation and a parsed Anchor:), so a citation-less or empty register cannot pass a
//     producer's Done-when. Opt-in; default behavior is unchanged without it.
//   --refutation-log <REFUTATION_LOG.md>   (strict, finding/finding-rigor profiles)
//     Validates panel receipts: a critical/high item not proven by an executed repro needs
//     >=1 log line for its ID; a critical item needs an odd panel of >=3; a REFUTED line must
//     carry file:line + a delimited anchor that still greps on the cited line; majority-
//     REFUTED items must appear only as SPECULATIVE.
//   --consumed <pre-run-register.md>
//     Terminal-state gate for consuming skills: every ID present before the run must still
//     exist after it, and a closure claim must use one of the pinned terminal forms —
//     `closed-with-proof <ref>`, `deferred-with-reason <reason>`, `OBSOLETE-AT <sha>`.
//   --dispatch-ledger <DISPATCH_LEDGER.md>
//     Advisory-only check (never affects the exit code): flags rows still `dispatched` — a
//     dangling row means the operative may have died or hung and the unit should be
//     re-dispatched or marked failed before resuming. Row grammar (CONVENTIONS §12/§10/§11):
//     `| D-NNN | role | brief | expected artifact | status |`, status one of
//     `dispatched | reported | failed | redispatched`.
// An Anchor value is delimited by doubled backticks, a backtick, a double quote, or a single
// quote. The doubled form is the only one that can carry a backtick inside the anchor.
// An Anchor of `<REDACTED-LINE>` skips the DRIFTED comparison (line-existence only, advisory)
// so the anchor rule never forces a secret substring into the register.

import { readFileSync, existsSync, statSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { resolve, isAbsolute, sep, dirname } from 'node:path';
// The citation grammar and its resolver live in one place, shared with check-handoff.mjs, so the
// register gate and the handoff gate read a `file:line · Anchor:` pointer identically. Imported by
// relative specifier because both scripts ship vendored into plugins/<name>/scripts/.
import {
  REF_RE, VERIFIED_RE, ANCHOR_RE, anchorValue, extractRefs, readLineAt,
  restoreCitationPrefix, createResolver, resolveRef, escalate,
} from './citation-lib.mjs';

const argv = process.argv.slice(2);
const reportOnly = argv.includes('--report-only');
const strict = argv.includes('--strict');
let root = '.';
let profile = null;
let refutationLogPath = null;
let consumedPath = null;
let ledgerPath = null;
let receiptsPath = null;
let minItems = 0;
const files = [];
for (let i = 0; i < argv.length; i++) {
  if (argv[i] === '--root') {
    root = argv[++i];
    if (root === undefined || root.trim() === '' || root.startsWith('--')) { console.error('x --root needs a path'); process.exit(2); }
  } else if (argv[i] === '--profile') {
    profile = argv[++i];
    if (!['finding', 'finding-rigor', 'leak', 'research', 'idea', 'consistency'].includes(profile ?? '')) { console.error('x --profile needs one of: finding, finding-rigor, leak, research, idea, consistency'); process.exit(2); }
  } else if (argv[i] === '--receipts') {
    receiptsPath = argv[++i];
    if (receiptsPath === undefined || receiptsPath.trim() === '' || receiptsPath.startsWith('--')) { console.error('x --receipts needs a path'); process.exit(2); }
  } else if (argv[i] === '--min-items') {
    const v = argv[++i];
    if (!/^[1-9]\d*$/.test(v ?? '')) { console.error('x --min-items needs a positive integer'); process.exit(2); }
    minItems = Number(v);
  } else if (argv[i] === '--refutation-log') {
    refutationLogPath = argv[++i];
    if (refutationLogPath === undefined || refutationLogPath.trim() === '' || refutationLogPath.startsWith('--')) { console.error('x --refutation-log needs a path'); process.exit(2); }
  } else if (argv[i] === '--consumed') {
    consumedPath = argv[++i];
    if (consumedPath === undefined || consumedPath.trim() === '' || consumedPath.startsWith('--')) { console.error('x --consumed needs a path'); process.exit(2); }
  } else if (argv[i] === '--dispatch-ledger') {
    ledgerPath = argv[++i];
    if (ledgerPath === undefined || ledgerPath.trim() === '' || ledgerPath.startsWith('--')) { console.error('x --dispatch-ledger needs a path'); process.exit(2); }
  } else if (argv[i] === '--report-only' || argv[i] === '--strict') continue;
  // SCR-021: an unrecognized --flag must not silently fall through to "treat it as a filename" —
  // a typo'd flag (e.g. --roto) would otherwise be read as a register path and misreport NOT FOUND.
  else if (argv[i].startsWith('--')) { console.error(`x unknown argument: ${argv[i]}`); process.exit(2); }
  else files.push(argv[i]);
}
if (files.length === 0 && !ledgerPath) {
  console.error('usage: revalidate-register.mjs <register.md> [...] [--root <repo>] [--report-only] [--strict --profile <type>] [--receipts <RUN_RECEIPTS.md>] [--min-items <n>] [--refutation-log <log>] [--consumed <pre-run register>] [--dispatch-ledger <DISPATCH_LEDGER.md>]');
  process.exit(2);
}
if (strict && !profile) { console.error('x --strict needs --profile <finding|finding-rigor|leak|research|idea|consistency>'); process.exit(2); }
root = resolve(root);
// PAR-003: root itself may be reached through a symlink (a tmp mount, e.g.), so the resolver
// realpaths it once up front — a citation's real target is compared against that, not the literal
// `root` string. The resolver also owns the lazily built file index behind a bare-name lookup.
const resolver = createResolver(root);
const { indexFiles, realpathContained } = resolver;

// Strict-mode schema profiles: the labeled fields every item block must carry, per register type.
const PROFILES = {
  finding: ['Tier', 'Location', 'Anchor', 'Verified-at', 'Disconfirmation', 'Refutation', 'Track'],
  'finding-rigor': ['Tier', 'Location', 'Anchor', 'Verified-at', 'Disconfirmation', 'Refutation', 'Track', 'Proof'],
  leak: ['Tier', 'Location', 'Anchor', 'Verified-at', 'Disconfirmation', 'Adversary', 'Leak-class', 'Track'],
  research: ['Tier', 'Verified-at'],
  idea: ['Evidence', 'Verified-at'],
  consistency: ['Concept', 'Canonical', 'Sites', 'Anchor', 'Enforcement', 'Verified-at'],
};
const SENSITIVE_PATH_RE = /auth|authz|session|token|secret|credential|crypt|migrat|delet|payment/i;
const SCHEMA_LABEL_RE = /^\s*[-|*·]*\s*\**(Tier|Location|Leak-class|Anchor|Track|Adversary|Proof|Canonical|Enforcement)\**\s*:/im;
const hasField = (block, field) => new RegExp(`\\b${field}\\s*:\\s*\\S`, 'i').test(block);
// L-062: the Severity FIELD VALUE, lowercased, or '' when the block carries no Severity label.
// The value is the first word after the label, so a composite line such as
// `- Severity: medium · Confidence: high · Risk if fixed: low` reads `medium` and nothing else.
// Scanning the rest of the line instead made that one line read as load-bearing (`high`) AND
// deflated (`medium`, `low`) at once, so a medium finding on a sensitive lens demanded panel
// receipts while a high one was treated as deflated. Bold markers and spaces around the label are
// tolerated; the value ends at the first non-word character, such as `·`, `|`, or the newline.
const SEVERITY_RE = /\bSeverity\b\**\s*:\s*\**\s*([A-Za-z-]+)/i;
const severityOf = (block) => (block.match(SEVERITY_RE)?.[1] ?? '').toLowerCase();

let headSha = null;
try { headSha = execFileSync('git', ['rev-parse', '--short', 'HEAD'], { cwd: root, stdio: ['ignore', 'pipe', 'ignore'], timeout: 10000 }).toString().trim(); } catch { /* not a git repo */ }

// Item IDs like BUG-007, PERF-003, FND-A12 (the optional letter before the serial admits a
// reviewer-round-lettered ID that the digits-only form made invisible; the prefix stays at 2+
// chars so a single letter can't start one). Skip common standards/identifiers (RFC-2616,
// CVE-2021-44228, ISO-8601, UTF-8, SHA-256) that legitimately appear in a finding's prose.
const ID_RE = /\b([A-Z][A-Z0-9]{1,}-[A-Z]?\d{1,6})\b/g;
const ID_IGNORE = new Set(['RFC', 'ISO', 'CVE', 'CWE', 'CAPEC', 'GHSA', 'UTF', 'SHA', 'MD', 'AES', 'RGB', 'HTTP', 'HTTPS', 'IEEE', 'ANSI', 'FIPS', 'NIST', 'PEP', 'ECMA', 'UTC', 'GMT', 'IPV']);

function isItemId(id, after, afterNext) {
  if (ID_IGNORE.has(id.split('-')[0].toUpperCase())) return false;
  // SCR-015: only a digit after the trailing '-' marks a longer numeric token (CVE-2021-44228);
  // a slug suffix (BUG-042-auth-bypass) is still a real item ID.
  if (after === '-' && /\d/.test(afterNext || '')) return false;
  return true;
}

// An item block begins only at an ENTRY-HEADING POSITION: the start of a line, optionally behind
// markdown heading markers or a table row's leading pipe (the entry forms in
// code-ops-docs/40 Engineering/Techniques/artifact-grammars.md §(b)). An ID cited mid-line in a finding's own prose
// ("duplicate of BUG-003") is a reference, not a new item — the unanchored scan split blocks on
// every such mention and invented items out of body-text domain tags. Composed from ID_RE's own
// source so the ID shape cannot drift between its two anchored uses (entry heads and receipts).
const ENTRY_ID_RE = new RegExp('^[ \\t]*(?:#{1,6}[ \\t]+|\\|[ \\t]*)?' + ID_RE.source);

// Entry heads of a register, in order: [{ 1: id, index }] — shaped like a RegExp match so the
// existing block-slicing (text.slice(ids[i].index, ids[i+1].index)) reads unchanged.
function findEntryIds(text) {
  const out = [];
  let offset = 0;
  for (const raw of text.split('\n')) {
    const line = raw.replace(/\r$/, '');
    const m = ENTRY_ID_RE.exec(line);
    if (m && isItemId(m[1], line[m[0].length], line[m[0].length + 1]))
      out.push({ 1: m[1], index: offset + m[0].length - m[1].length });
    offset += raw.length + 1;
  }
  return out;
}

// A path names an in-tree FILE: not a directory such as `.`, and not a register this run checks,
// because a register citing itself must never stand in for evidence.
const registerPaths = new Set(files.map((f) => resolve(f)));
function inTreeFile(p) {
  const abs = resolve(root, p);
  if (!(abs === root || abs.startsWith(root + sep)) || registerPaths.has(abs)) return false;
  try { return statSync(abs).isFile() && realpathContained(abs); } catch { return false; }
}
// A field value cites an in-tree file through a file:line citation, a backtick or quoted span,
// or a bare path-shaped word.
function citesInTreeFile(value) {
  // A raw match can omit a leading path prefix and credit an unrelated in-tree namesake.
  for (const ref of extractRefs(value, root)) if (!ref.escaping && inTreeFile(ref.path)) return true;
  for (const m of value.matchAll(/`([^`\n]+)`|"([^"\n]+)"|'([^'\n]+)'|(?<![\w./-])([\w./-]+\.\w+)(?![\w/-])/g)) {
    const tok = (m[1] ?? m[2] ?? m[3] ?? m[4] ?? '').trim();
    if (tok && inTreeFile(tok)) return true;
  }
  return false;
}

// RUN_RECEIPTS.md rows, in the scripts/run-proof.mjs grammar:
//   | RCPT-NNN | <ISO timestamp> | <git HEAD sha> | <exit code> | <sha256 of output> | <command> |
// Loaded once per ledger path. A row that does not parse is not a receipt.
const receiptCache = new Map();
function loadReceipts(regPath) {
  const candidates = receiptsPath ? [resolve(receiptsPath)]
    : [resolve(dirname(regPath), 'RUN_RECEIPTS.md'), resolve(root, 'RUN_RECEIPTS.md')];
  const found = candidates.find((c) => existsSync(c));
  if (!found) return null;
  if (!receiptCache.has(found)) {
    const rows = new Map();
    for (const raw of readFileSync(found, 'utf8').split('\n')) {
      const cells = raw.replace(/\r$/, '').trim().replace(/^\|/, '').replace(/\|$/, '').split('|').map((c) => c.trim());
      if (cells.length !== 6 || !/^RCPT-\d+$/.test(cells[0]) || !/^-?\d+$/.test(cells[3])
        || !/^[0-9a-f]{64}$/i.test(cells[4]) || !cells[5]) continue;
      rows.set(cells[0], { exit: Number(cells[3]) });
    }
    receiptCache.set(found, rows);
  }
  return receiptCache.get(found);
}

// A Proof: value RESOLVES only to evidence that a run happened or an artifact was kept:
//   - an RCPT-NNN receipt present in the run's RUN_RECEIPTS.md. An `exit N` written right after
//     the id must equal the recorded exit code, because the exit code is run-proof's contract.
//   - a cited file that exists in the tree (a kept repro or test), never the register itself.
//   - a backtick or quoted test name found in a test/spec file.
// A backticked multi-word command no longer resolves by its shape alone, because nothing proves
// it ran. Returns null when the proof resolves, else the reason it does not.
function proofProblem(value, regPath) {
  const cited = [...value.matchAll(/\b(RCPT-\d+)\b(?:[^\n\w]{0,4}exit(?:\s*code)?\s*[:=]?\s*(-?\d+))?/gi)];
  if (cited.length) {
    const rows = loadReceipts(regPath);
    if (!rows) return 'cites a receipt but no RUN_RECEIPTS.md was found';
    for (const m of cited) {
      const row = rows.get(m[1].toUpperCase());
      if (!row) return `receipt ${m[1]} is not in RUN_RECEIPTS.md`;
      if (m[2] !== undefined && Number(m[2]) !== row.exit) return `receipt ${m[1]} recorded exit ${row.exit}, proof claims exit ${m[2]}`;
    }
    return null;
  }
  if (citesInTreeFile(value)) return null;
  const testish = indexFiles().filter((f) => /test|spec/i.test(f) && !registerPaths.has(resolve(f)));
  for (const m of value.matchAll(/`([^`\n]+)`|"([^"\n]+)"|'([^'\n]+)'/g)) {
    const tok = (m[1] ?? m[2] ?? m[3] ?? '').trim();
    if (!tok) continue;
    for (const f of testish) {
      try { if (statSync(f).size < 524288 && readFileSync(f, 'utf8').includes(tok)) return null; } catch { /* unreadable */ }
    }
  }
  return 'no receipt, in-tree file, or test name';
}

// Refutation log: one verdict per line, keyed by the finding's own ID at the START of the line
// (e.g. "BUG-007 · r2 · REFUTED · reviewer · src/api/limits.ts:88 · Anchor: `clamp(size, MAX)`").
// Receipt position mirrors the entry-heading position above (artifact-grammars §(b)/§(c)): a
// round note citing findings mid-sentence is prose, not a receipt. Keyed mid-line, such a note
// attached itself to the finding it cited as an extra verdict — a REFUTED word in explanatory
// prose then failed a strict item whose actual panel line said SURVIVED.
let refutationLog = null;
if (refutationLogPath) {
  const p = isAbsolute(refutationLogPath) ? refutationLogPath : resolve(refutationLogPath);
  if (!existsSync(p)) { console.error(`x refutation log not found: ${refutationLogPath}`); process.exit(2); }
  refutationLog = new Map();
  for (const raw of readFileSync(p, 'utf8').split('\n')) {
    const line = raw.replace(/\r$/, '');
    const m = ENTRY_ID_RE.exec(line);
    if (!m || !isItemId(m[1], line[m[0].length], line[m[0].length + 1])) continue;
    if (!/\b(REFUTED|SURVIVED)\b/.test(line)) continue;
    if (!refutationLog.has(m[1])) refutationLog.set(m[1], []);
    refutationLog.get(m[1]).push(line);
  }
}

let totalStale = 0;
let totalItems = 0;

for (const file of files) {
  const regPath = isAbsolute(file) ? file : resolve(file);
  if (!existsSync(regPath)) { console.error(`x register not found: ${file}`); totalStale++; continue; }
  const text = readFileSync(regPath, 'utf8');
  const ids = findEntryIds(text);
  console.log(`\n# ${file}${headSha ? `  (HEAD ${headSha})` : ''}`);
  if (ids.length === 0) {
    // Under strict, a file carrying schema labels but no parseable IDs is a mangled register —
    // exiting 0 here would silently vacate every per-item gate (the verified fail-open).
    if (strict && SCHEMA_LABEL_RE.test(text)) {
      console.log('  !! schema labels present but zero parseable item IDs — mangled register (strict)');
      totalStale++;
    } else {
      console.log(strict ? '  (empty register — no items, no schema labels)' : '  (no item IDs found — not a register, or a free-form doc)');
    }
    // Do NOT skip the --consumed gate: an updated register with every item vanished is the
    // worst case the gate exists for, not an exemption from it. The same holds for --min-items.
    if (!consumedPath && !minItems) continue;
  }

  // Merge blocks by ID (an ID may recur; take the union of refs across its occurrences).
  const items = new Map();
  for (let i = 0; i < ids.length; i++) {
    const id = ids[i][1];
    const block = text.slice(ids[i].index, ids[i + 1]?.index ?? text.length);
    const cur = items.get(id) ?? { refs: [], verifiedAt: null, anchor: null, anchorUnparsed: false, block: '' };
    cur.block += block;
    // extractRefs applies the SEC-004/PAR-003 prefix restore and the L-045 spaced-path widen.
    cur.refs.push(...extractRefs(block, root));
    const v = block.match(VERIFIED_RE);
    if (v && !cur.verifiedAt) cur.verifiedAt = v[1];
    const a = block.match(ANCHOR_RE);
    if (a && !cur.anchor) cur.anchor = anchorValue(a);
    if (!a && /\bAnchor:/i.test(block)) cur.anchorUnparsed = true; // labeled but undelimited — unparseable
    items.set(id, cur);
  }

  for (const [id, item] of items) {
    totalItems++;
    let status = 'FRESH';
    const notes = [];
    // Anchor check (only when the item carries one): the anchor must appear on at least one of the
    // item's still-in-range cited lines, else the citation has DRIFTED off the code it named.
    let anchorCheckable = false, anchorHit = false;
    if (item.refs.length === 0) {
      status = 'NO-REF';
    } else {
      for (const r of item.refs) {
        // resolveRef owns every confinement and existence rule (SEC-004, PAR-003, BUG-008) and
        // returns the resolved file whose cited line the anchor can be compared against, which is
        // null for every non-FRESH status.
        const { status: refStatus, note, target } = resolveRef(resolver, r);
        if (refStatus !== 'FRESH') status = escalate(status, refStatus);
        if (note) notes.push(note);
        if (item.anchor && item.anchor !== '<REDACTED-LINE>' && target) {
          const lineText = readLineAt(target, r.line);
          if (lineText != null) { anchorCheckable = true; if (lineText.includes(item.anchor)) anchorHit = true; }
        }
      }
      // The cited line(s) still exist but none carries the anchor → the citation drifted off its code.
      if (item.anchor && item.anchor !== '<REDACTED-LINE>' && anchorCheckable && !anchorHit) {
        status = escalate(status, 'DRIFTED');
        notes.push(`anchor ${JSON.stringify(item.anchor)} not on cited line`);
      }
      // A secret-bearing line may not put any part of its value in the register: `<REDACTED-LINE>`
      // downgrades this item's anchor gate to line-existence only, and says so (advisory).
      if (item.anchor === '<REDACTED-LINE>')
        notes.push('redacted anchor — line-existence check only');
    }
    // Advisory: an `Anchor:` whose value is not backtick/quote-delimited is invisible to ANCHOR_RE —
    // say so instead of silently degrading the DRIFTED gate to plain line-existence checking.
    if (item.anchorUnparsed && !item.anchor)
      notes.push('Anchor present but not backtick/quote-delimited — unparseable, DRIFTED check skipped');
    if (item.verifiedAt && headSha && item.verifiedAt !== 'HEAD' && item.verifiedAt !== headSha)
      notes.push(`Verified-at ${item.verifiedAt} != HEAD ${headSha} — re-confirm`); // advisory only (non-gating)

    // ---- strict-mode schema + proof + severity-floor + refutation legs (opt-in) ----
    let schemaFail = false;
    if (strict) {
      const required = PROFILES[profile].filter((f) => !(profile === 'research' && (f === 'Anchor' || f === 'Location') && item.refs.length === 0));
      const missing = required.filter((f) => !hasField(item.block, f));
      if (missing.length) { schemaFail = true; notes.push(`missing field(s): ${missing.join(', ')} (strict/${profile})`); }
      const confirmed = /\bTier\b[^\n]*\bCONFIRMED\b/i.test(item.block);
      const proofLine = item.block.match(/\bProof\s*:\s*([^\n]+)/i);
      // Resolved only for a CONFIRMED item: the proof walk may grep the tree's test files.
      const proofWhy = !confirmed ? 'not CONFIRMED' : proofLine ? proofProblem(proofLine[1], regPath) : 'no Proof line';
      if (confirmed && profile === 'finding-rigor' && proofWhy) {
        schemaFail = true;
        notes.push(`CONFIRMED without a resolvable Proof (${proofWhy}) — attach a resolvable proof or downgrade to PROBABLE`);
      }
      // The enforcement that keeps a closed divergence closed must exist in the tree.
      if (profile === 'consistency') {
        const enf = item.block.match(/\bEnforcement\s*:\s*([^\n]+)/i);
        if (enf && !citesInTreeFile(enf[1])) {
          schemaFail = true;
          notes.push('Enforcement cites no existing file in the tree; name the lint rule, check, type, or test that prevents recurrence');
        }
      }
      // Severity floor: sensitive path or security/privacy lens at sub-high severity needs an
      // explicit Panel-exempt justification — deflation may not silently dodge the panel.
      if (profile !== 'research' && profile !== 'idea' && profile !== 'consistency') {
        const sensitive = item.refs.some((r) => SENSITIVE_PATH_RE.test(r.path)) || /\bLens\b[^\n]*(security|privacy)/i.test(item.block);
        const subHigh = ['low', 'medium', 'nit'].includes(severityOf(item.block));
        if (sensitive && subHigh && !hasField(item.block, 'Panel-exempt')) {
          schemaFail = true;
          notes.push('sensitive-path finding below high severity without Panel-exempt: <reason> — deflation may not dodge the panel');
        }
      }
      // Refutation receipts: a load-bearing item not proven by an executed repro needs panel lines.
      if (refutationLog && (profile === 'finding' || profile === 'finding-rigor')) {
        const severity = severityOf(item.block);
        const loadBearing = severity === 'critical' || severity === 'high';
        // The executed-repro exemption holds only for a proof that resolves, so an unresolvable
        // Proof line cannot also buy a load-bearing item out of its panel.
        const repro = confirmed && !proofWhy;
        if (loadBearing && !repro) {
          const lines = refutationLog.get(id) ?? [];
          const critical = severity === 'critical';
          if (lines.length === 0) { schemaFail = true; notes.push('critical/high item with no refutation-log line (strict)'); }
          else if (critical && (lines.length < 3 || lines.length % 2 === 0)) { schemaFail = true; notes.push(`critical item needs an odd panel of >=3 (log has ${lines.length})`); }
          else {
            const refuted = lines.filter((l) => /\bREFUTED\b/.test(l));
            for (const l of refuted) {
              // REF_RE is global, so String#match would return bare match strings with no captures.
              // Take the first match, and restore its prefix as the item-ref path does (SEC-004/PAR-003).
              const rm = l.matchAll(REF_RE).next().value;
              const restored = rm && restoreCitationPrefix(l.slice(0, rm.index), rm[1]);
              const ref = rm && [rm[0], restored.path, rm[2]];
              const anc = l.match(ANCHOR_RE);
              const val = anchorValue(anc);
              const abs = ref && !restored.escaping && resolve(root, ref[1]);
              const ok = ref && val && abs && (abs === root || abs.startsWith(root + sep)) && realpathContained(abs) && (readLineAt(abs, Number(ref[2])) ?? '').includes(val);
              if (!ok) { schemaFail = true; notes.push('REFUTED verdict without a re-greppable file:line + anchor for the killing guard'); break; }
            }
            if (refuted.length > lines.length / 2 && !/\bTier\b[^\n]*\bSPECULATIVE\b/i.test(item.block)) {
              schemaFail = true;
              notes.push(`majority-REFUTED (${refuted.length}/${lines.length}) but item is not SPECULATIVE — drop or downgrade`);
            }
          }
        }
      }
    }

    if (status !== 'FRESH' || schemaFail) totalStale++;
    const flag = status === 'FRESH' && !schemaFail ? 'ok ' : '!! ';
    console.log(`  ${flag}${(schemaFail && status === 'FRESH' ? 'SCHEMA' : status).padEnd(9)} ${id}${notes.length ? '  — ' + notes.join('; ') : ''}`);
  }

  // ---- --min-items: a producer's register must carry anchored evidence -----------
  if (minItems) {
    const anchored = [...items.values()].filter((it) => it.refs.length > 0 && it.anchor).length;
    if (anchored < minItems) {
      totalStale++;
      console.log(`  !! TOO-FEW   ${anchored} anchored item(s), --min-items ${minItems}; each item needs a file:line citation and a delimited Anchor:`);
    }
  }

  // ---- --consumed: terminal-state gate for register-consuming skills -------------
  if (consumedPath) {
    const prePath = isAbsolute(consumedPath) ? consumedPath : resolve(consumedPath);
    if (!existsSync(prePath)) { console.error(`x pre-run register not found: ${consumedPath}`); totalStale++; }
    else {
      const preText = readFileSync(prePath, 'utf8');
      const preIds = new Set(findEntryIds(preText).map((m) => m[1]));
      const TERMINAL_RE = /closed-with-proof\s+\S|deferred-with-reason\s+\S|OBSOLETE-AT\s+[0-9a-f]{7,40}/i;
      // A closure CLAIM is a status-position token (start of a line/cell, optionally behind a
      // Status/Resolution/Track/State label or the item heading dash) — free prose like
      // 'not yet resolved' or 'the deferred discussion' must not demand a terminal form.
      const CLAIM_RE = /(?:^|\n)\s*(?:[|>*-]\s*)*(?:\*\*)?(?:status|resolution|track|state)?(?:\*\*)?\s*[:\u2014-]?\s*(closed|resolved|deferred|obsoleted?)\b|\u00b7[^\n]{0,40}\u2014\s*(closed|resolved|deferred|obsoleted?)\b/i;
      for (const id of preIds) {
        if (!items.has(id)) { totalStale++; console.log(`  !! VANISHED  ${id}  — present before the run, absent after; a consumed item must end in a pinned terminal state, never disappear`); continue; }
        const blk = items.get(id).block;
        if (CLAIM_RE.test(blk) && !TERMINAL_RE.test(blk)) {
          totalStale++;
          console.log(`  !! UNTERMED  ${id}  — closure claim without a pinned terminal form (closed-with-proof <ref> | deferred-with-reason <reason> | OBSOLETE-AT <sha>)`);
        }
      }
    }
  }
}

// ---- --dispatch-ledger: dangling-dispatch advisory (never gates the exit code) --------
if (ledgerPath) {
  const ledgerAbs = isAbsolute(ledgerPath) ? ledgerPath : resolve(ledgerPath);
  if (!existsSync(ledgerAbs)) {
    console.log(`\n  advisory: ${ledgerAbs}: dispatch ledger not found — nothing to check`);
  } else {
    let ledgerText = null;
    try { ledgerText = readFileSync(ledgerAbs, 'utf8'); }
    catch (e) { console.log(`\n  advisory: ${ledgerAbs}: dispatch ledger unreadable: ${e.message}`); }
    if (ledgerText != null) {
      const rows = ledgerText.split('\n')
        .map((l) => /^\|\s*(D-\d+)\s*\|.*\|\s*(dispatched|reported|failed|redispatched)\s*\|\s*$/.exec(l))
        .filter(Boolean);
      const dangling = rows.filter((m) => m[2] === 'dispatched');
      if (rows.length === 0) console.log(`\n  advisory: ${ledgerAbs}: no parseable ledger rows`);
      for (const m of dangling)
        console.log(`  advisory: ${ledgerAbs}: ${m[1]} still 'dispatched' — operative may have died or hung; re-dispatch or mark failed before resuming`);
    }
  }
}

console.log(`\n${totalItems} item(s), ${totalStale} needing re-triage.`);
if (totalStale > 0 && !reportOnly) {
  console.error('Stale or unverifiable items found — re-confirm against current code before acting on this register.');
  process.exit(1);
}
