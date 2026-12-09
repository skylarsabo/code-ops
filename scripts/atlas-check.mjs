#!/usr/bin/env node
// Atlas checker for the code-ops suite — the per-repo knowledge cache with mechanical
// staleness (code-ops-docs/40 Engineering/Techniques/atlas.md). Runs INSIDE a target repo, never against this one.
//
//   node scripts/atlas-check.mjs init  --atlas <dir>
//   node scripts/atlas-check.mjs add   --atlas <dir> --section <slug> --scope <pathspec> [--scope <pathspec> ...] [--root <dir>]
//   node scripts/atlas-check.mjs check --atlas <dir> [--root <repo>] [--gate] [--claims-gate] [--shallow-ok] [--stats]
//   node scripts/atlas-check.mjs migrate --atlas <dir>
//   node scripts/atlas-check.mjs retarget --atlas <dir> [--section <slug>] [--root <dir>] [--dry-run]
//   node scripts/atlas-check.mjs scope <slug> --atlas <dir> --suggest [--root <dir>]
//   node scripts/atlas-check.mjs inbox --atlas <dir> --note <text> [--root <dir>]
//
// `stamp` is retired. It prints how a section is re-verified and exits 2.
//
// WHY: a written-down understanding of a repo is only worth reading if you can tell,
// mechanically, whether it still describes the code. No tracked file stores a value that depends
// on the merged tree: a stamp over a whole scope cannot be correct on a branch before its merge,
// so every open branch conflicted on the stamps after each merge, and a mechanical restamp attested
// nothing. The evidence is read from git history at check time instead. FRESH sections are
// consumed as truth without re-verification; STALE ones are leads, not facts. The staleness
// signal is deliberately fail-SAFE, while the manifest schema is fail-CLOSED (a malformed
// manifest exits 1 even without --gate — a manifest that cannot be parsed vacates every
// freshness claim in it).
//
// MANIFEST.json (hands never edit it — `init`, `add`, and `migrate` do):
//   { "version": 2,
//     "sections": [ { "slug": "<kebab>", "file": "sections/<slug>.md",
//                     "scope": ["<git pathspec>", ...] } ] }
// A version 2 section that carries a retired stamp field (verifiedAt, verifiedDigest, claims) is
// malformed. A version 1 manifest still loads with those fields ignored, and `check` prints one
// advisory line naming `migrate`, which rewrites the manifest as version 2.
//
// CITATIONS: every `path:line` citation in a section's prose is read at check time. Its anchor
// is the text of the cited line in the section's BASELINE tree: the commit that last changed the
// prose file (`git log -1 -- <file>`), or the working tree when the prose file differs from HEAD
// in the worktree or the index, is untracked, or lies outside the repo. Writing or editing the
// prose is the act of verification, so any committed edit moves the baseline of the whole
// section. Against the current tree a citation is `fresh` (same text at the same line), `moved`
// (the text is elsewhere in the file), `drifted` (the file exists and the text is gone), or `gone`
// (the file is gone, or the file or line does not exist in the baseline tree). Cited paths are
// literal in both trees, because a by-name relocation has no baseline-tree equivalent. Every
// baseline blob is read by one `git cat-file --batch` process per run.
//
// A section is FRESH when no scope entry is dead, its prose file exists, and no citation is
// drifted or gone. Otherwise it is STALE, and `--gate` (or its older alias `--claims-gate`) exits 1.
//
// SCOPE AGE: per section, the number of commits after the baseline that changed the scope, the
// atlas folder excluded. Advisory: it tells a reader what to re-read, and it never changes a
// verdict or an exit code.
//
// HISTORY: in a shallow clone `git log` reports the shallow boundary as the last change to every
// file, so a baseline that is a boundary commit, or whose tree cannot be read, is unavailable.
// That section is STALE, and `--gate` fails naming full history and `--shallow-ok`: a missing
// history never passes silently. With `--shallow-ok` such a section is checked for existence only
// (each cited file exists and has the cited line); a missing file or line is still `gone`.
//
// A scope entry is a git pathspec, and git stays authoritative: the dead-scope answer and the
// scope age are computed from it. The context tools read the same entry through `pathMatchesGlob`
// (context-index-lib.mjs), whose `*` stops at '/' and which treats '[' literally, while git's `*`
// crosses '/' and '[...]' is a character class. So `check` reads every entry both ways on the
// tracked tree, atlas excluded from both, and prints a `scope mismatch` line beneath the section
// verdict when the two file sets differ. A mismatch never changes the verdict; it fails `--gate`,
// and `add` refuses such an entry.
//
// The atlas cannot describe itself: `check` adds one internal pathspec of its own to each
// `git rev-list`, `:(exclude)<atlas dir>`, and removes atlas paths from each `git ls-files -z`
// listing in JavaScript; see the notes in cmdCheck and on atlasPathTest.
//
// A scope that matches no tracked file at all is a DEAD scope (a typo, or a tree that moved),
// reported STALE: it silently reports FRESH forever otherwise, since nothing can ever change
// inside a scope that covers nothing. It is a per-section trust failure, not a malformed
// manifest, so it is fail-safe STALE rather than fail-closed. The same holds per entry: one dead
// entry beside live ones reads STALE and is named on the section's one verdict line.
//
// Coverage sweep (the atlas's own tree excluded from both sides): every first path segment of
// `git ls-files` that no section's scope actually
// MATCHES A TRACKED FILE UNDER is reported "unmapped" — advisory only, even under --gate,
// because an unmapped path is a scoping todo, not a trust violation.
//
// Exit: 0 clean (check without --gate or --claims-gate is always 0 unless the manifest is
//         malformed);
//       1 violation-or-gated (malformed manifest, refused write, unknown slug, a scope
//         suggestion with no symbol index, --gate with at least one STALE section or scope
//         mismatch, `add` with a mismatching or unreadable entry);
//       2 usage error (unknown subcommand, unknown flag, missing/blank flag value, `stamp`).

import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync, statSync, appendFileSync, realpathSync } from 'node:fs';
import { resolve, join, sep, relative, isAbsolute, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { extractRefs, REF_RE } from './citation-lib.mjs';
import { pathMatchesGlob } from './context-index-lib.mjs';

const SLUG_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const MANIFEST_VERSION = 2;
// Per-section keys version 1 carried and version 2 retires. See the stamp note in the header.
const RETIRED_KEYS = ['verifiedAt', 'verifiedDigest', 'claims'];
const INBOX_HEADER = '# Atlas inbox\n\n'
  + 'Append-only dated observations. Fold them into their sections, then clear the folded lines.\n\n';

function usage() {
  console.error('usage: atlas-check.mjs init  --atlas <dir>');
  console.error('       atlas-check.mjs add   --atlas <dir> --section <slug> --scope <pathspec> [--scope <pathspec> ...] [--root <dir>]');
  console.error('       atlas-check.mjs check --atlas <dir> [--root <repo>] [--gate] [--claims-gate] [--shallow-ok] [--stats]');
  console.error('       atlas-check.mjs migrate --atlas <dir>');
  console.error('       atlas-check.mjs retarget --atlas <dir> [--section <slug>] [--root <dir>] [--dry-run]');
  console.error('       atlas-check.mjs scope <slug> --atlas <dir> --suggest [--root <dir>]');
  console.error('       atlas-check.mjs inbox --atlas <dir> --note <text> [--root <dir>]');
  process.exit(2);
}

// Flags whose value is free text an author chose, not a path or a slug, and may therefore
// legitimately begin with a flag-shaped token ("--gate is load-bearing here"). The blank and
// missing-value checks still apply, as do the subcommand's own content rules.
const FREE_TEXT_FLAGS = new Set(['--note']);

// Shared flag parser (dispatch-ledger.mjs house form): --flag value pairs, rejecting a
// missing/blank value or one that looks like another flag, so a typo'd flag cannot swallow
// the next one and be misread as a path. Flags named in `repeatable` collect into an array
// instead; every other flag stays single-valued, last-wins.
function parseFlags(args, known, repeatable = new Set()) {
  const out = {};
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (!known.has(a)) { console.error(`x unknown argument: ${a}`); usage(); }
    const v = args[++i];
    if (v === undefined || v.trim() === '' || (v.startsWith('--') && !FREE_TEXT_FLAGS.has(a))) {
      console.error(`x ${a} needs a value`); process.exit(2);
    }
    if (repeatable.has(a)) (out[a] ??= []).push(v);
    else out[a] = v;
  }
  return out;
}

// Every git call is explicit about cwd and bounded by a timeout — a hung git must not hang a
// gate. Never throws: callers decide whether a failure is fail-safe (STALE) or fail-closed.
let gitCallCount = 0;
function git(args, cwd) {
  gitCallCount++;
  try {
    const out = execFileSync('git', args, {
      cwd, encoding: 'utf8', timeout: 20000, maxBuffer: 64 * 1024 * 1024,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    return { ok: true, out, err: '' };
  } catch (e) {
    return { ok: false, out: e.stdout ? String(e.stdout) : '', err: (e.stderr ? String(e.stderr) : '') || e.message };
  }
}
function gitBuffer(args, cwd) {
  gitCallCount++;
  try { return { ok: true, out: execFileSync('git', args, { cwd, encoding: 'buffer', timeout: 20000, maxBuffer: 64 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'] }) }; }
  catch { return { ok: false, out: null }; }
}

const lines = (s) => s.split('\n').map((l) => l.replace(/\r$/, '')).filter((l) => l !== '');

// Resolve a rev to a full commit sha, or null. `^{commit}` so a tag or tree-ish that is not a
// commit is rejected.
function resolveCommit(root, rev) {
  const r = git(['rev-parse', '--verify', '--quiet', `${rev}^{commit}`], root);
  const sha = r.ok ? r.out.trim() : '';
  return /^[0-9a-f]{40}$/.test(sha) ? sha : null;
}

// The paths of a `-z` listing. `-z` because git C-quotes a path with a non-ASCII or special
// character, and a quoted path fails every glob and splits wrongly on '/'.
const nulPaths = (out) => out.split('\0').filter(Boolean);

// Tracked paths matching `pathspec`, or null when git fails.
function lsFilesZ(root, pathspec) {
  const r = gitBuffer(['ls-files', '-z', '--', ...pathspec], root);
  return r.ok ? nulPaths(r.out.toString('utf8')) : null;
}

// The atlas exclusion as a path test, for every `git ls-files` listing. WHY not `:(exclude)`:
// `git ls-files` (confirmed on 2.49.0.windows.1) can return no file when the exclusion follows the
// entries and is shorter, in bytes, than the literal directory prefix the entries share, such as
// `lib/MyFolder/** :(exclude)docs/atlas`. The same entries without the exclusion match. One entry
// or several, and any letter case; `git rev-list` is not affected. A listing that carried the
// exclusion would then call a live scope dead.
const atlasPathTest = ({ atlasRel, exclude }) =>
  (path) => exclude.length > 0 && (path === atlasRel || path.startsWith(`${atlasRel}/`));

// Both readings of one scope entry on the tracked tree, the atlas excluded from both: git's
// pathspec (authoritative, since the dead-scope answer and the scope age use it) and
// `pathMatchesGlob` (what the context tools use). One git call per entry. `git` is null when git
// rejects the entry; `tools` is null when either side is unknown. `atlasOnly` marks a dead entry
// whose only matches are atlas files.
function readScopeEntry(root, entry, inAtlas, tracked) {
  const raw = lsFilesZ(root, [entry]);
  const gitPaths = raw && raw.filter((path) => !inAtlas(path));
  const tools = gitPaths && tracked ? tracked.filter((path) => pathMatchesGlob(entry, path)) : null;
  return { entry, git: gitPaths, tools, atlasOnly: gitPaths?.length === 0 && raw.length > 0 };
}

// The disagreement between the two readings, or null. A set comparison, not a count comparison:
// two readings can match the same number of different files.
function scopeMismatch({ entry, git: gitPaths, tools }) {
  if (!gitPaths || !tools) return null;
  const gitSet = new Set(gitPaths);
  const toolSet = new Set(tools);
  const differ = [...gitPaths.filter((p) => !toolSet.has(p)), ...tools.filter((p) => !gitSet.has(p))].sort();
  if (differ.length === 0) return null;
  return `scope mismatch: '${entry}' — git pathspec matches ${gitPaths.length} file(s), the context tools match ${tools.length}; first difference: ${differ[0]}`;
}

function atlasDirOf(flags) {
  const dir = resolve(flags['--atlas']);
  return dir;
}

// The repo the scopes are relative to: --root if given, else the git toplevel containing the
// atlas dir (the normal case — code-ops-docs/98 System/Atlas lives inside the repo it describes), else cwd.
function repoRootOf(atlasDir, explicit) {
  if (explicit) return resolve(explicit);
  if (existsSync(atlasDir)) {
    const r = git(['rev-parse', '--show-toplevel'], atlasDir);
    if (r.ok && r.out.trim()) return resolve(r.out.trim());
  }
  return resolve('.');
}
// Canonicalize both sides first: on Windows one side may arrive as an 8.3 short name (RUNNER~1)
// while git reports the long form, and relative() across the two aliases yields a ../-prefixed
// path that silently disables the exclusion.
const canonical = (path) => { try { return realpathSync.native(path); } catch { return path; } };
function atlasExclusion(root, atlasDir) {
  const atlasRel = relative(canonical(root), canonical(atlasDir)).split(sep).join('/');
  return { atlasRel, exclude: (atlasRel === '' || atlasRel === '..' || atlasRel.startsWith('../') || isAbsolute(atlasRel)) ? [] : [`:(exclude)${atlasRel}`] };
}

// ---------------------------------------------------------------- citations

const here = dirname(fileURLToPath(import.meta.url));

// The lines of a text, `\r` dropped so a CRLF checkout and an LF blob compare equal. A trailing
// newline does not add a line, so a citation one past the last line does not exist.
function textLines(text) {
  const rows = text.split('\n').map((row) => row.replace(/\r$/, ''));
  if (text.endsWith('\n')) rows.pop();
  return rows;
}

// Every citation in a section's prose, in document order, deduplicated by `file:line`. A citation
// that escapes the repo root is dropped: it is not a claim ABOUT this repo, and resolving it would
// read a path outside the tree the atlas describes.
function atlasRefs(prose, root) {
  const refs = extractRefs(prose, root);
  let index = 0;
  for (const match of prose.matchAll(REF_RE)) {
    const ref = refs[index++];
    // Atlas claims pin a literal directory path. Preserve an explicitly quoted path even
    // when the shared prose parser cannot widen it because the whole file is missing.
    const before = prose.slice(Math.max(0, match.index - 256), match.index);
    const quote = before.lastIndexOf('`');
    const literal = quote < 0 ? '' : before.slice(quote + 1) + match[1];
    if (prose[match.index + match[0].length] !== '`' || !literal.includes('/')
      || !/^[\w.\-/ ,]+$/.test(literal) || literal !== literal.trim()) continue;
    ref.path = literal;
    ref.escaping ||= literal.startsWith('/') || literal.split('/').includes('..');
  }
  return refs;
}

function sectionCitations(prose, root) {
  const out = [];
  const seen = new Set();
  for (const ref of atlasRefs(prose, root)) {
    if (ref.escaping) continue;
    const key = `${ref.path}:${ref.line}`;
    if (!Number.isSafeInteger(ref.line) || ref.line < 1 || seen.has(key)) continue;
    seen.add(key);
    const abs = resolve(root, ref.path);
    if (abs !== root && !abs.startsWith(root + sep)) continue;
    out.push({ file: ref.path, line: ref.line });
  }
  return out;
}

// Paths under `rels` that differ from HEAD in the worktree or the index, or are untracked. One
// `git status` for every prose file. `--literal-pathspecs` because a prose path is a file name,
// never a pattern.
function changedPaths(root, rels) {
  if (rels.length === 0) return new Set();
  const r = gitBuffer(['--literal-pathspecs', 'status', '--porcelain=v1', '-z', '--untracked-files=all', '--', ...rels], root);
  const out = new Set();
  if (!r.ok) return out;
  const entries = r.out.toString('utf8').split('\0');
  for (let i = 0; i < entries.length; i++) {
    const entry = entries[i];
    if (entry.length < 4) continue;
    out.add(entry.slice(3));
    // A rename or copy record carries its source path as the next entry.
    if (/[RC]/.test(entry.slice(0, 2))) i++;
  }
  return out;
}

// The shallow boundary commits, and the path prefix of `root` inside its repository (a
// `<commit>:<path>` name is relative to the repository top, while citations are relative to root).
function repoFacts(root) {
  const r = git(['rev-parse', '--is-shallow-repository', '--git-path', 'shallow', '--show-prefix'], root);
  const [shallowFlag = '', shallowFile = '', prefix = ''] = r.ok ? r.out.split('\n').map((s) => s.replace(/\r$/, '')) : [];
  const boundary = new Set();
  if (shallowFlag === 'true') {
    try { for (const sha of lines(readFileSync(resolve(root, shallowFile), 'utf8'))) boundary.add(sha.trim()); } catch { /* unreadable: no boundary known */ }
  }
  return { boundary, prefix };
}

// Reads every named object with one `git cat-file --batch` process. Returns a Map from name to
// { type, data }, with null for a missing object; the whole Map is null when git fails. The
// output is parsed as bytes by each header's size, because a blob may hold any byte.
function readObjects(root, names) {
  const result = new Map();
  if (names.length === 0) return result;
  gitCallCount++;
  let out;
  try {
    out = execFileSync('git', ['cat-file', '--batch'], {
      cwd: root, input: names.join('\n') + '\n', timeout: 60000, maxBuffer: 512 * 1024 * 1024,
      stdio: ['pipe', 'pipe', 'pipe'],
    });
  } catch { return null; }
  let pos = 0;
  for (const name of names) {
    const end = out.indexOf(10, pos);
    if (end < 0) return null;
    // Anything but `<oid> <type> <size>` is `<name> missing` or `<name> ambiguous`, and a name
    // may hold spaces, so the header is matched whole rather than split.
    const header = /^[0-9a-f]+ (\w+) (\d+)$/.exec(out.toString('utf8', pos, end));
    pos = end + 1;
    if (!header) { result.set(name, null); continue; }
    const size = Number(header[2]);
    result.set(name, { type: header[1], data: out.subarray(pos, pos + size) });
    pos += size + 1;
  }
  return result;
}

// The baseline of every section and the verdict of each of its citations. `baseline.kind` is
// `commit` (the commit that last changed the prose file), `worktree`, or `unavailable` (no
// readable history: a shallow boundary or an unreadable tree). A section whose prose file is
// missing has prose null and no citations.
function readCitations(root, atlasDir, sections) {
  const facts = repoFacts(root);
  const rows = sections.map((s) => {
    const abs = resolve(atlasDir, s.file);
    let prose = null;
    try { if (statSync(abs).isFile()) prose = readFileSync(abs, 'utf8'); } catch { /* missing: STALE below */ }
    const rel = relative(canonical(root), canonical(abs)).split(sep).join('/');
    const inRepo = rel !== '' && rel !== '..' && !rel.startsWith('../') && !isAbsolute(rel);
    return { section: s, prose, rel: inRepo ? rel : null, citations: prose === null ? [] : sectionCitations(prose, root) };
  });
  const changed = changedPaths(root, rows.filter((r) => r.prose !== null && r.rel).map((r) => r.rel));

  for (const row of rows) {
    if (row.prose === null) row.baseline = { kind: 'worktree' };
    // Porcelain status paths are relative to the repository top, never to the cwd.
    else if (!row.rel || changed.has(facts.prefix + row.rel)) row.baseline = { kind: 'worktree' };
    else {
      const log = git(['--literal-pathspecs', 'log', '-1', '--format=%H', '--', row.rel], root);
      const sha = log.ok ? log.out.trim() : '';
      if (!log.ok) row.baseline = { kind: 'unavailable', why: log.err.trim().split('\n')[0] };
      // An ignored prose file has no history: its current text is the author's statement.
      else if (sha === '') row.baseline = { kind: 'worktree' };
      else if (facts.boundary.has(sha)) row.baseline = { kind: 'unavailable', sha, why: `${sha.slice(0, 7)} is a shallow boundary` };
      else row.baseline = { kind: 'commit', sha };
    }
  }

  // A section names a file in full once and then cites it by bare name or by a path suffix
  // (`pageview-counter.ts:48`, `bbb/index.ts:217`). Such a citation resolves to the one tracked file
  // that ends with it, in the baseline tree and the working tree alike. No tracked match, or more
  // than one, leaves the path as written, and the citation then reads gone.
  let tracked = null;
  const trackedPaths = () => {
    if (tracked === null) {
      const listing = git(['ls-files', '-z', '--'], root);
      tracked = listing.ok ? listing.out.split('\0').filter(Boolean) : [];
    }
    return tracked;
  };
  const onDisk = (file) => { try { return statSync(resolve(root, file)).isFile(); } catch { return false; } };
  const resolved = new Map();
  const pathOf = (file) => {
    if (!resolved.has(file)) {
      let path = file;
      if (!/[\r\n]/.test(file) && !onDisk(file)) {
        const matches = trackedPaths().filter((p) => p.endsWith(`/${file}`));
        if (matches.length === 1) path = matches[0];
      }
      resolved.set(file, path);
    }
    return resolved.get(file);
  };
  for (const row of rows) for (const c of row.citations) c.path = pathOf(c.file);

  // One batch for every baseline object: each commit's tree, to prove it is readable, and each
  // cited file at that commit. A name holding a newline cannot be asked for and reads as missing.
  const names = new Set();
  const blobName = (sha, file) => `${sha}:${facts.prefix}${file}`;
  for (const row of rows) {
    if (row.baseline.kind !== 'commit') continue;
    names.add(`${row.baseline.sha}^{tree}`);
    for (const c of row.citations) if (!/[\r\n]/.test(c.path)) names.add(blobName(row.baseline.sha, c.path));
  }
  const objects = readObjects(root, [...names]);
  for (const row of rows) {
    if (row.baseline.kind === 'commit' && !objects?.get(`${row.baseline.sha}^{tree}`))
      row.baseline = { kind: 'unavailable', sha: row.baseline.sha, why: `the tree of ${row.baseline.sha.slice(0, 7)} cannot be read` };
  }

  const current = new Map();
  const currentLines = (file) => {
    if (!current.has(file)) {
      let rowsOf = null;
      try { const abs = resolve(root, file); if (statSync(abs).isFile()) rowsOf = textLines(readFileSync(abs, 'utf8')); } catch { /* gone */ }
      current.set(file, rowsOf);
    }
    return current.get(file);
  };
  for (const row of rows) {
    for (const c of row.citations) {
      const now = currentLines(c.path);
      let anchor;
      if (row.baseline.kind === 'commit') {
        const blob = objects.get(blobName(row.baseline.sha, c.path));
        anchor = blob?.type === 'blob' ? textLines(blob.data.toString('utf8'))[c.line - 1] : undefined;
      } else anchor = now?.[c.line - 1];
      // Existence only: with no readable history there is no anchor to compare, only a line.
      if (row.baseline.kind === 'unavailable') { c.verdict = now && c.line <= now.length ? 'fresh' : 'gone'; continue; }
      if (anchor === undefined || now === null) { c.verdict = 'gone'; continue; }
      c.anchor = anchor;
      if (now[c.line - 1] === anchor) { c.verdict = 'fresh'; continue; }
      c.at = now.flatMap((text, i) => (text === anchor ? [i + 1] : []));
      c.verdict = c.at.length ? 'moved' : 'drifted';
    }
  }
  return rows;
}

// Cues that mark a sentence as comparing two code sites. Deliberately small and literal: a wider
// list would flag ordinary prose, and this advisory earns its place only while it stays quiet.
// `byte-identical` is a parity statement about whole files, not a claim about two code sites, so
// a hyphen before `identical` is excluded; `matches` is too common in ordinary prose to keep.
const COMPARISON_CUE_RE = /\b(?:same as|(?<!-)identical|differs?|unlike|disagrees?|mirrors)\b/i;
// How much of a flagged sentence the advisory echoes back.
const MAX_ADVISORY_ECHO = 80;

// Sentences that compare two code sites while citing fewer than two of them. Advisory only: it
// changes no verdict and no exit code. WHY: a claim is derived from a citation, so a comparison
// carrying one citation registers as one claim, and the uncited half can drift with nothing to
// notice. Citing both sides makes the pair two claims, and either half drifting gates the
// section. Fenced blocks and headings are skipped, because quoted output and a title are not
// prose making a claim.
function uncitedComparisons(root, prose) {
  if (prose === null) return [];
  let fenced = false;
  const kept = [];
  for (const line of prose.split(/\r?\n/)) {
    if (/^\s*(?:```|~~~)/.test(line)) { fenced = !fenced; continue; }
    kept.push(fenced || /^\s*#/.test(line) ? '' : line.trim());
  }
  const out = [];
  // A blank line ends a paragraph, so a sentence never runs across one. Within a paragraph the
  // line wrapping is arbitrary, so join before splitting on sentence ends.
  for (const para of kept.join('\n').split(/\n\s*\n/)) {
    for (const sentence of para.replace(/\n/g, ' ').split(/(?<=[.!?])\s+/)) {
      if (!COMPARISON_CUE_RE.test(sentence)) continue;
      const cited = new Set();
      for (const ref of atlasRefs(sentence, root)) if (!ref.escaping) cited.add(`${ref.path}:${ref.line}`);
      if (cited.size < 2) out.push(sentence.trim().slice(0, MAX_ADVISORY_ECHO));
    }
  }
  return out;
}

// ---------------------------------------------------------------- manifest

// Rewrites the manifest in the style the file already carries. A target repo's formatter or
// linter may own JSON style, and an assess-only run must not leave a lint error in a file it
// created. Detects the existing indent (two spaces, four spaces, or a tab) and end-of-line
// (LF or CRLF); with no existing file it writes two spaces and LF. Key order is never touched:
// the manifest's meaning lives in the keys, not in their layout.
function serializeManifest(existingText, manifest) {
  let indent = 2;
  let crlf = false;
  if (typeof existingText === 'string' && existingText !== '') {
    crlf = existingText.includes('\r\n');
    // The first indented line of a JSON object sits exactly one level deep, so its leading run
    // is the file's indent unit.
    const lead = existingText.match(/^[ \t]+(?=\S)/m);
    if (lead) indent = lead[0].startsWith('\t') ? '\t' : (lead[0].length === 4 ? 4 : 2);
  }
  const body = JSON.stringify(manifest, null, indent) + '\n';
  return crlf ? body.replace(/\r?\n/g, '\r\n') : body;
}

// Loads and schema-validates MANIFEST.json. Returns { manifest, raw, violations, retired } —
// violations is a list of human-readable schema failures; a non-empty list is always fatal for
// the caller (fail closed), never a downgraded advisory. `retired` is the subset that names a
// retired stamp field in a version 2 manifest, the one kind `migrate` repairs. `raw` is the file's
// own text, which `serializeManifest` reads a rewrite's style from.
function loadManifest(atlasDir) {
  const path = join(atlasDir, 'MANIFEST.json');
  const violations = [];
  const retired = [];
  if (!existsSync(path)) return { path, manifest: null, violations: [`no MANIFEST.json at ${path} — run \`atlas-check init --atlas ${atlasDir}\` first`], retired };
  let raw;
  try { raw = readFileSync(path, 'utf8'); }
  catch (e) { return { path, manifest: null, violations: [`cannot read ${path}: ${e.message}`], retired }; }
  let manifest;
  try { manifest = JSON.parse(raw); }
  catch (e) { return { path, manifest: null, raw, violations: [`MANIFEST.json is not valid JSON: ${e.message}`], retired }; }
  if (manifest === null || typeof manifest !== 'object' || Array.isArray(manifest))
    return { path, manifest: null, raw, violations: ['MANIFEST.json must be a JSON object'], retired };
  if (manifest.version !== 1 && manifest.version !== MANIFEST_VERSION) violations.push(`version must be ${MANIFEST_VERSION}, or 1 for a manifest not yet migrated (got ${JSON.stringify(manifest.version)})`);
  if (!Array.isArray(manifest.sections)) {
    violations.push('sections must be an array');
    return { path, manifest, raw, violations, retired };
  }

  const seen = new Set();
  manifest.sections.forEach((s, i) => {
    const at = `sections[${i}]`;
    if (s === null || typeof s !== 'object' || Array.isArray(s)) { violations.push(`${at} must be an object`); return; }
    const slug = s.slug;
    if (typeof slug !== 'string' || !SLUG_RE.test(slug)) violations.push(`${at}.slug must be kebab-case (got ${JSON.stringify(slug)})`);
    else if (seen.has(slug)) violations.push(`${at}.slug '${slug}' is duplicated — slugs must be unique`);
    else seen.add(slug);

    // A missing prose file is a STALE section, reported by `check`, not a malformed manifest. A
    // path that escapes the atlas dir is malformed: the section would describe itself from a file
    // the atlas does not own.
    if (typeof s.file !== 'string' || s.file.trim() === '') violations.push(`${at}.file must be a non-empty string`);
    else {
      const abs = resolve(atlasDir, s.file);
      if (abs !== atlasDir && !abs.startsWith(atlasDir + sep)) violations.push(`${at}.file '${s.file}' escapes the atlas dir`);
    }

    if (!Array.isArray(s.scope) || s.scope.length === 0) violations.push(`${at}.scope must be a non-empty array of git pathspecs`);
    else s.scope.forEach((g, j) => {
      if (typeof g !== 'string' || g.trim() === '') violations.push(`${at}.scope[${j}] must be a non-empty string`);
      // ':' opens git's pathspec-magic syntax (:(exclude), :/, ...) — a scope may not smuggle
      // one in, or the checker's "what does this section cover" answer stops being auditable.
      else if (g.startsWith(':')) violations.push(`${at}.scope[${j}] '${g}' uses git pathspec magic (leading ':') — not allowed`);
    });

    // Version 1 stamp fields are ignored, never validated: nothing reads them. In version 2 one is
    // a stale tool or a hand edit writing a value that depends on the merged tree, so fail closed.
    if (manifest.version === MANIFEST_VERSION) {
      for (const key of RETIRED_KEYS) {
        if (!(key in s)) continue;
        const v = `${at}.${key} is retired in version ${MANIFEST_VERSION} — a section is re-verified by editing its prose file; run \`atlas-check.mjs migrate --atlas <dir>\` to remove it`;
        violations.push(v);
        retired.push(v);
      }
    }
  });
  return { path, manifest, raw, violations, retired };
}

function reportViolations(violations) {
  for (const v of violations) console.log(`  !!  MALFORMED  ${v}`);
  console.log(`\n${violations.length} manifest schema violation(s) — fix the manifest before trusting any section.`);
  process.exit(1);
}

// ---------------------------------------------------------------- init

function cmdInit(args) {
  const f = parseFlags(args, new Set(['--atlas']));
  if (!('--atlas' in f)) { console.error('x init needs --atlas'); usage(); }
  const atlasDir = atlasDirOf(f);
  const manifestPath = join(atlasDir, 'MANIFEST.json');
  // Refuse to overwrite: the manifest carries every section and scope in the repo, so a re-run
  // of init must never be able to silently blank them.
  if (existsSync(manifestPath)) {
    console.error(`x refusing to overwrite an existing atlas: ${manifestPath} already exists`);
    process.exit(1);
  }
  try {
    mkdirSync(join(atlasDir, 'sections'), { recursive: true });
    writeFileSync(manifestPath, serializeManifest(null, { version: MANIFEST_VERSION, sections: [] }));
    if (!existsSync(join(atlasDir, 'INBOX.md'))) writeFileSync(join(atlasDir, 'INBOX.md'), INBOX_HEADER);
  } catch (e) {
    console.error(`x cannot scaffold atlas at ${atlasDir}: ${e.message}`);
    process.exit(1);
  }
  console.log(`(atlas) scaffolded ${manifestPath} (0 sections), INBOX.md, sections/`);
}

// ---------------------------------------------------------------- add

// Registers a new section: manifest entry plus a stub prose file. The stub cites nothing, so the
// section is verified by the prose an author then writes and commits.
function cmdAdd(args) {
  const f = parseFlags(args, new Set(['--atlas', '--section', '--scope', '--root']), new Set(['--scope']));
  for (const req of ['--atlas', '--section', '--scope'])
    if (!(req in f)) { console.error(`x add needs ${req}`); usage(); }
  const atlasDir = atlasDirOf(f);
  const slug = f['--section'];
  const scope = f['--scope'];

  if (!SLUG_RE.test(slug)) { console.error(`x --section '${slug}' must be kebab-case (a-z, 0-9, single hyphens)`); process.exit(1); }
  // Same rule the schema enforces, applied at the door: a scope carrying git pathspec magic
  // would make "what does this section cover" unauditable.
  for (const g of scope)
    if (g.startsWith(':')) { console.error(`x --scope '${g}' uses git pathspec magic (leading ':') — not allowed`); process.exit(1); }

  const { path, manifest, raw, violations } = loadManifest(atlasDir);
  if (violations.length) reportViolations(violations);
  if (manifest.sections.some((s) => s.slug === slug)) {
    console.error(`x section '${slug}' already exists — pick another slug, or edit its prose`);
    process.exit(1);
  }
  // An entry the two matchers read differently would make `check --gate` fail from the moment
  // the section exists, so refuse it here, before anything is written. When git cannot read the
  // tree (an atlas outside any repository), there is nothing to compare and `add` proceeds as it
  // always has; `check` makes the comparison once a tree exists.
  const root = repoRootOf(atlasDir, f['--root']);
  const inAtlas = atlasPathTest(atlasExclusion(root, atlasDir));
  const tracked = lsFilesZ(root, [])?.filter((path) => !inAtlas(path)) ?? null;
  for (const g of scope) {
    const reading = readScopeEntry(root, g, inAtlas, tracked);
    const mismatch = scopeMismatch(reading);
    if (mismatch) { console.error(`x ${mismatch} — rewrite the entry so both read the same files`); process.exit(1); }
  }

  const rel = `sections/${slug}.md`;
  const abs = join(atlasDir, 'sections', `${slug}.md`);
  if (existsSync(abs)) { console.error(`x refusing to overwrite existing prose at ${abs}`); process.exit(1); }
  const stub = `# ${slug}\n\nCharter: replace this line with one sentence naming what this section covers and what it deliberately leaves out.\n`;
  try {
    mkdirSync(join(atlasDir, 'sections'), { recursive: true });
    writeFileSync(abs, stub);
    manifest.sections.push({ slug, file: rel, scope: [...scope] });
    writeFileSync(path, serializeManifest(raw, manifest));
  } catch (e) {
    console.error(`x cannot add section '${slug}': ${e.message}`);
    process.exit(1);
  }
  console.log(`(atlas) added ${slug} -> ${rel} (scope: ${scope.join(', ')}; write the prose and commit it: its citations are checked against that commit)`);
}

// ---------------------------------------------------------------- migrate

// Rewrites a manifest as version 2 without the stamp fields. Idempotent: a clean version 2
// manifest is left byte-for-byte alone.
function cmdMigrate(args) {
  const f = parseFlags(args, new Set(['--atlas']));
  if (!('--atlas' in f)) { console.error('x migrate needs --atlas'); usage(); }
  const atlasDir = atlasDirOf(f);
  const { path, manifest, raw, violations, retired } = loadManifest(atlasDir);
  // The retired fields are what migrate removes, so they alone never block it.
  if (violations.length > retired.length) reportViolations(violations.filter((v) => !retired.includes(v)));
  let removed = 0;
  for (const s of manifest.sections)
    for (const key of RETIRED_KEYS) if (key in s) { delete s[key]; removed++; }
  if (manifest.version === MANIFEST_VERSION && removed === 0) {
    console.log(`(atlas) ${path} is already version ${MANIFEST_VERSION}; nothing to migrate`);
    return;
  }
  const from = manifest.version;
  manifest.version = MANIFEST_VERSION;
  try { writeFileSync(path, serializeManifest(raw, manifest)); }
  catch (e) { console.error(`x cannot write ${path}: ${e.message}`); process.exit(1); }
  console.log(`(atlas) migrated ${path} from version ${from} to ${MANIFEST_VERSION} (${manifest.sections.length} section(s), ${removed} stamp field(s) removed)`);
}

// ---------------------------------------------------------------- check

function cmdCheck(args) {
  // `--claims-gate` gated citations when they were a separate verdict. Citations now decide the
  // section verdict, so the older flag is an alias of `--gate`.
  const gate = args.includes('--gate') || args.includes('--claims-gate');
  const shallowOk = args.includes('--shallow-ok');
  const stats = args.includes('--stats');
  const rest = args.filter((a) => !['--gate', '--claims-gate', '--shallow-ok', '--stats'].includes(a));
  const f = parseFlags(rest, new Set(['--atlas', '--root']));
  if (!('--atlas' in f)) { console.error('x check needs --atlas'); usage(); }
  const atlasDir = atlasDirOf(f);
  const root = repoRootOf(atlasDir, f['--root']);

  // The atlas dir is excluded from its own scope age and coverage sweep. WHY: editing a section's
  // prose is how it is re-verified, so a section whose scope covers the atlas dir (the ordinary
  // case — atlas at code-ops-docs/98 System/Atlas, a section scoped `docs/**`) would otherwise
  // count its own re-verification as a change in scope. `:(exclude)` is git's own pathspec magic;
  // the manifest's ban on a leading ':' governs manifest CONTENT (what a human wrote as a scope,
  // which must stay auditable), not the checker's internal pathspecs.
  // Edge: if the atlas dir is outside the repo root, or IS the root, no relative path usable as
  // an exclusion exists — outside the root nothing in the repo is being rewritten so none is
  // needed, and at the root an exclusion would blank every scope. Skip it in both cases.
  // `'..'` is the exact-parent case and carries no trailing slash, so a startsWith('../') test
  // alone misses it and hands git `:(exclude)..`, which git rejects outright.
  const { atlasRel, exclude: excludeAtlas } = atlasExclusion(root, atlasDir);

  const { manifest, violations } = loadManifest(atlasDir);
  const head = resolveCommit(root, 'HEAD');
  console.log(`# atlas ${atlasDir}${head ? `  (HEAD ${head.slice(0, 7)})` : '  (HEAD unresolved)'}`);
  if (violations.length) reportViolations(violations);
  // A repo with no resolvable HEAD has no history to read a baseline from — that is a broken
  // checkout, not a fresh atlas. Fail closed rather than report everything FRESH.
  if (!head) {
    console.log(`  !!  MALFORMED  cannot resolve HEAD in ${root} — not a git repo, or a repo with no commits`);
    console.log('\n1 manifest schema violation(s) — fix the manifest before trusting any section.');
    process.exit(1);
  }
  if (manifest.version === 1)
    console.log(`  advisory: MANIFEST.json is version 1 — its stamp fields are ignored; run \`atlas-check.mjs migrate --atlas "${atlasDir}"\` to rewrite it as version ${MANIFEST_VERSION}`);

  let stale = 0;
  let noHistory = 0;
  let textNotCompared = 0;
  let citationsTotal = 0;
  let citationsBad = 0;
  const rows = readCitations(root, atlasDir, manifest.sections);

  // The verdict for one section, on one line: every reason it is STALE joins that line, because
  // the report keeps one verdict line per slug.
  const reportSection = (row, readings) => {
    const s = row.section;
    const reasons = [];
    if (row.prose === null) reasons.push(`prose file '${s.file}' is missing (write it, or remove the section)`);
    // A scope matching zero tracked files can never change, so it would report FRESH forever on a
    // claim nobody can invalidate. git ORs the entries of one pathspec list, so the scope is dead
    // exactly when every entry read empty.
    const deadEntries = readings.filter((r) => r.git?.length === 0);
    if (deadEntries.length === readings.length) {
      // Diagnose causally: if the same scope DOES match tracked files once the atlas exclusion
      // is lifted, the exclusion is the cause — the scope only covers the atlas's own tree,
      // which freshness tracking deliberately does not cover — not a typo. This catches both a
      // scope inside the atlas dir and one a level up whose only tracked content is the atlas.
      const woExclude = excludeAtlas.length > 0 ? lsFilesZ(root, s.scope) : null;
      reasons.push(woExclude?.length > 0
        ? `scope matches only the atlas directory ('${atlasRel}'), which is excluded from freshness tracking: the atlas does not describe itself; re-scope it at the code`
        : 'scope matches no tracked file (dead scope: a typo or a moved tree; re-scope it)');
    } else {
      // One dead entry beside live ones is the same trust failure at a finer grain.
      for (const { entry, atlasOnly } of deadEntries) reasons.push(atlasOnly
        ? `scope entry '${entry}' matches only the atlas directory ('${atlasRel}'), which is excluded from freshness tracking: the atlas does not describe itself; re-scope it at the code`
        : `scope entry '${entry}' matches no tracked file (dead entry: a typo or a moved tree; re-scope it)`);
    }
    const { baseline } = row;
    const unread = baseline.kind === 'unavailable';
    if (unread && !shallowOk) {
      noHistory++;
      reasons.push(`history unavailable: the baseline of '${s.file}' cannot be read (${baseline.why}) — check with full history, or pass --shallow-ok for an existence-only check`);
    }
    const bad = row.citations.filter((c) => c.verdict === 'drifted' || c.verdict === 'gone');
    if (bad.length && !(unread && !shallowOk)) reasons.push(`${bad.length} citation(s) drifted or gone since the prose was last changed`);
    // Every section checked for existence only says so and is counted, whatever its verdict.
    if (unread && shallowOk) textNotCompared++;
    if (reasons.length) {
      stale++;
      const note = unread && shallowOk ? ' (history unavailable, text not compared)' : '';
      console.log(`  !!  STALE  ${s.slug}  — ${reasons.join('; ')}${note}`);
      return;
    }
    const from = unread ? 'history unavailable, text not compared'
      : baseline.kind === 'commit' ? `baseline ${baseline.sha.slice(0, 7)}` : 'baseline working tree';
    console.log(`  ok  FRESH  ${s.slug}  (${from}; ${row.citations.length} citation(s); scope: ${s.scope.join(', ')})`);
  };

  // Printed beneath the verdict. A section citing nothing prints `citations: none`: it makes no
  // claim a reader could check, which is a fact about the section, not a failure. Line text is
  // never printed, because a cited line may hold a credential.
  const reportCitations = (row) => {
    if (row.prose === null) return;
    if (row.baseline.kind === 'unavailable' && !shallowOk) return;
    if (row.citations.length === 0) { console.log('      citations: none'); return; }
    const counts = { fresh: 0, moved: 0, drifted: 0, gone: 0 };
    for (const c of row.citations) counts[c.verdict]++;
    citationsTotal += row.citations.length;
    citationsBad += counts.drifted + counts.gone;
    console.log(`      citations: ${counts.fresh} fresh, ${counts.moved} moved, ${counts.drifted} drifted, ${counts.gone} gone`);
    for (const c of row.citations) {
      if (c.verdict === 'moved') console.log(`        ->  MOVED  ${c.file}:${c.line}  — the cited text is now at line ${c.at.join(', ')}`);
      if (c.verdict === 'drifted' || c.verdict === 'gone') console.log(`        !!  ${c.verdict.toUpperCase()}  ${c.file}:${c.line}`);
    }
  };

  // Advisory: how many commits changed the scope after the baseline. It never moves a verdict.
  const reportAge = (row) => {
    const { baseline } = row;
    if (baseline.kind === 'unavailable') { console.log('      scope age: unknown (history unavailable)'); return; }
    if (baseline.kind === 'worktree') { console.log('      scope age: 0 commit(s) (the prose is newer than HEAD)'); return; }
    const r = git(['rev-list', '--count', `${baseline.sha}..HEAD`, '--', ...row.section.scope, ...excludeAtlas], root);
    console.log(r.ok
      ? `      scope age: ${r.out.trim()} commit(s) changed the scope since ${baseline.sha.slice(0, 7)}`
      : `      scope age: unknown (${r.err.trim().split('\n')[0]})`);
  };

  // Advisory, never a gate: it reports a prose habit, not a trust failure.
  let uncited = 0;
  const reportComparisons = (row) => {
    for (const sentence of uncitedComparisons(root, row.prose)) {
      uncited++;
      console.log(`      !! uncited comparison: ${sentence}`);
    }
  };

  // A mismatch is reported on every verdict path, because it is a fact about the entry. It is its
  // own line and never a verdict: the report keeps one verdict line per slug.
  // deferred(entries x tracked files pathMatchesGlob calls, prefilter candidates by the entry's literal prefix if a large atlas measures slow)
  const inAtlas = atlasPathTest({ atlasRel, exclude: excludeAtlas });
  const trackedListing = git(['ls-files', '-z', '--'], root);
  const tracked = trackedListing.ok ? nulPaths(trackedListing.out).filter((path) => !inAtlas(path)) : null;
  let mismatches = 0;
  const readingCache = new Map();
  for (const row of rows) {
    // One reading per distinct entry: sections often share an entry, and each reading is a git call.
    const readings = row.section.scope.map((entry) => {
      if (!readingCache.has(entry)) readingCache.set(entry, readScopeEntry(root, entry, inAtlas, tracked));
      return readingCache.get(entry);
    });
    reportSection(row, readings);
    for (const reading of readings) {
      const mismatch = scopeMismatch(reading);
      if (!mismatch) continue;
      mismatches++;
      console.log(`      !! ${mismatch}`);
    }
    reportCitations(row);
    reportAge(row);
    reportComparisons(row);
  }

  // ---- coverage sweep (advisory, even under --gate) --------------------------
  // Same exclusion on both sides of the sweep: the atlas's own tree neither needs coverage nor
  // grants it, so it is neither reported unmapped nor able to mark a segment mapped.
  // Both sides are `-z` listings filtered through `inAtlas`; the tracked side is the listing the
  // per-entry readings already paid for.
  const unmapped = [];
  let sweepRan = true;
  if (tracked === null) {
    sweepRan = false;
    console.log(`  advisory: coverage sweep skipped — git ls-files failed in ${root}: ${trackedListing.err.trim().split('\n')[0]}`);
  } else {
    const topOf = (p) => p.split('/')[0]; // git always reports forward slashes, on every platform
    const allTop = new Set(tracked.map(topOf));
    const allScopes = manifest.sections.flatMap((s) => s.scope);
    // Covered = a top-level segment that some scope matches a TRACKED FILE under. A scope of
    // `src/auth/**` therefore covers segment `src` only if such a file actually exists — a
    // scope pointing at nothing may not launder a whole top-level tree as mapped.
    const covered = new Set();
    if (allScopes.length) {
      const m = git(['ls-files', '-z', '--', ...allScopes], root);
      if (!m.ok) {
        console.log(`  !!  MALFORMED  a scope pathspec was rejected by git: ${m.err.trim().split('\n')[0]}`);
        console.log('\n1 manifest schema violation(s) — fix the manifest before trusting any section.');
        process.exit(1);
      }
      for (const p of nulPaths(m.out)) if (!inAtlas(p)) covered.add(topOf(p));
    }
    for (const t of [...allTop].sort()) if (!covered.has(t)) unmapped.push(t);
    for (const t of unmapped)
      console.log(`  advisory: unmapped top-level path '${t}' — no section scope matches a tracked file under it (scoping todo, not a trust violation)`);
  }

  // The summary must not claim coverage a skipped sweep never established.
  const unmappedCell = sweepRan ? `${unmapped.length} unmapped` : 'unmapped unknown (sweep skipped)';
  const uncitedCell = uncited ? `, ${uncited} uncited comparison(s)` : '';
  const mismatchCell = mismatches ? `, ${mismatches} scope mismatch(es)` : '';
  const shallowCell = textNotCompared ? `, ${textNotCompared} without history (text not compared)` : '';
  console.log(`\n${manifest.sections.length} section(s), ${stale} stale, ${unmappedCell}${uncitedCell}${mismatchCell}${shallowCell}.`);
  if (citationsTotal) console.log(`${citationsTotal} citation(s), ${citationsBad} drifted or gone.`);
  if (stats) console.log(`git subprocesses: ${gitCallCount}`);
  // A scope mismatch fails `--gate` like a stale section: the atlas and the context tools would
  // otherwise disagree about which files a section covers. Plain `check` stays exit 0, as for stale.
  if (!gate || (!stale && !mismatches)) return;
  if (noHistory)
    console.error(`--gate: ${noHistory} section(s) have no readable baseline commit (a shallow clone) — run with full history (git fetch --unshallow), or pass --shallow-ok to check their citations for existence only.`);
  if (stale)
    console.error('--gate: stale section(s) present — re-read them against the code and edit their prose, or treat their claims as leads, not facts.');
  if (mismatches)
    console.error(`--gate: ${mismatches} scope mismatch(es) — git and the context tools read those entries differently; rewrite each entry so both read the same files.`);
  process.exit(1);
}

// ---------------------------------------------------------------- stamp

function cmdStamp() {
  console.error('x stamp is retired: a section is re-verified by editing its prose file. A committed edit moves the baseline of the whole section; `check` reads the citations against it.');
  process.exit(2);
}

// ---------------------------------------------------------------- scope

// How many scoped files one suggestion queries. Each one costs a child process that loads the
// symbol index, so a scope covering a whole tree is bounded rather than left to run for minutes.
const MAX_SCOPE_BLAST = 200;

// Derives a section's neighbors from the symbol index's import edges, so a scope can be drawn at a
// module boundary instead of at whatever directory a hand typed. It reads `context-query.mjs blast
// --json` and writes nothing: the output is a pathspec list for the operator to pass to
// `add --scope`.
//
// Ceiling: `blast --json` reports the IMPORTER direction only (scripts/context-query.mjs, case
// 'blast'), so a suggestion names the files that import the scope, not the ones the scope imports.
// Depth is 1, because a file two hops out is a neighboring section rather than a wider scope.
function cmdScope(args) {
  const rest = args.filter((a) => a !== '--suggest');
  const suggest = args.includes('--suggest');
  const slug = rest[0] !== undefined && !rest[0].startsWith('--') ? rest.shift() : null;
  const f = parseFlags(rest, new Set(['--atlas', '--root']));
  if (!('--atlas' in f)) { console.error('x scope needs --atlas'); usage(); }
  if (slug === null) { console.error('x scope needs a section slug'); usage(); }
  if (!suggest) { console.error('x scope needs --suggest — suggesting is its only mode, and it never writes'); usage(); }
  const atlasDir = atlasDirOf(f);
  const root = repoRootOf(atlasDir, f['--root']);

  const { manifest, violations } = loadManifest(atlasDir);
  if (violations.length) reportViolations(violations);
  const target = manifest.sections.find((s) => s.slug === slug);
  if (!target) {
    const known = manifest.sections.map((s) => s.slug).join(', ') || '(none)';
    console.error(`x unknown section slug: ${slug} — known slugs: ${known}`);
    process.exit(1);
  }

  const query = join(here, 'context-query.mjs');
  if (!existsSync(query)) { console.error(`x context-query.mjs is not beside ${here}`); process.exit(1); }
  const ask = (queryArgs) => {
    try {
      return { ok: true, out: execFileSync(process.execPath, [query, ...queryArgs, '--root', root, '--json', '--no-stale-check'],
        { cwd: root, encoding: 'utf8', timeout: 120000, maxBuffer: 64 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'] }) };
    } catch { return { ok: false, out: '' }; }
  };
  // `status` is the one query command that does NOT build an index on demand, so it is the honest
  // test for "is there an index". Building one here would hide the operator's real state behind a
  // slow side effect they did not ask for.
  if (!ask(['status']).ok) {
    console.error(`x no symbol index for this repo — run \`node ${query} refresh\` first, then re-run this suggestion`);
    process.exit(1);
  }

  const scoped = git(['ls-files', '-z', '--', ...target.scope], root);
  if (!scoped.ok) { console.error(`x cannot list the scope of '${slug}': ${scoped.err.trim().split('\n')[0]}`); process.exit(1); }
  const inAtlas = atlasPathTest(atlasExclusion(root, atlasDir));
  const files = nulPaths(scoped.out).filter((path) => !inAtlas(path));
  const inScope = new Set(files);
  const queried = files.slice(0, MAX_SCOPE_BLAST);
  const neighbors = new Map();
  for (const file of queried) {
    const r = ask(['blast', file, '--depth', '1']);
    if (!r.ok) continue; // not an indexed code file — the index covers code, a scope covers anything
    let data;
    try { data = JSON.parse(r.out); } catch { continue; }
    for (const importer of data.importers ?? []) {
      if (typeof importer?.file !== 'string' || inScope.has(importer.file)) continue;
      if (!neighbors.has(importer.file)) neighbors.set(importer.file, new Set());
      neighbors.get(importer.file).add(file);
    }
  }

  console.log(`# atlas scope suggestion for ${slug}  (current scope: ${target.scope.join(', ')})`);
  console.log(`  ${files.length} tracked file(s) in scope; ${queried.length} queried for import edges at depth 1`);
  if (queried.length < files.length)
    console.log(`  advisory: capped at ${MAX_SCOPE_BLAST} scoped file(s) — narrow the scope for a complete answer`);
  const suggested = [...neighbors.keys()].sort();
  for (const p of suggested) {
    const via = [...neighbors.get(p)].sort();
    const shown = via.slice(0, 3).join(', ');
    console.log(`  ${p}  (imports ${shown}${via.length > 3 ? `, +${via.length - 3} more` : ''})`);
  }
  console.log(`\n${suggested.length} neighbor(s) outside the current scope. Pass them to \`add --scope\`:`);
  console.log(suggested.length ? `  ${suggested.map((p) => `--scope ${p}`).join(' ')}` : '  (none — the scope already covers every depth-1 importer)');
}

// ---------------------------------------------------------------- inbox

function cmdInbox(args) {
  const f = parseFlags(args, new Set(['--atlas', '--note', '--root']));
  for (const req of ['--atlas', '--note'])
    if (!(req in f)) { console.error(`x inbox needs ${req}`); usage(); }
  const atlasDir = atlasDirOf(f);
  const note = f['--note'].trim();
  if (note === '') { console.error('x --note must not be empty'); process.exit(1); }
  // One line: a multi-line note breaks the append-only `- <date> <sha>: <text>` grammar that
  // makes consolidation (fold the entry, delete the line) mechanical.
  if (/[\r\n]/.test(note)) { console.error('x --note must be a single line'); process.exit(1); }
  if (!existsSync(atlasDir)) { console.error(`x atlas dir not found: ${atlasDir}`); process.exit(1); }

  const root = repoRootOf(atlasDir, f['--root']);
  const head = resolveCommit(root, 'HEAD');
  const sha = head ? head.slice(0, 7) : 'unknown';
  if (!head) console.log('  advisory: HEAD did not resolve — the entry names commit \'unknown\' (an inbox note is a log, not a gate)');
  const now = new Date();
  const date = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;

  const inboxPath = join(atlasDir, 'INBOX.md');
  const line = `- ${date} ${sha}: ${note}\n`;
  try {
    if (!existsSync(inboxPath)) writeFileSync(inboxPath, INBOX_HEADER);
    else {
      const cur = readFileSync(inboxPath, 'utf8');
      if (cur !== '' && !cur.endsWith('\n')) appendFileSync(inboxPath, '\n');
    }
    appendFileSync(inboxPath, line);
  } catch (e) {
    console.error(`x cannot append to ${inboxPath}: ${e.message}`);
    process.exit(1);
  }
  console.log(`(atlas) inbox += ${date} ${sha}: ${note}`);
}

// ---------------------------------------------------------------- retarget

// Rewrites a section citation from its line to the single line that now holds the text the
// cited line had at the section's baseline. When code above a cited line moves it, `check`
// reports MOVED; this command is the mechanical repair. It writes section prose only, and the
// rewrite is itself a prose edit, so once committed it moves the section's baseline.
function cmdRetarget(args) {
  const dry = args.includes('--dry-run');
  const rest = args.filter((a) => a !== '--dry-run');
  const f = parseFlags(rest, new Set(['--atlas', '--section', '--root']));
  if (!('--atlas' in f)) { console.error('x retarget needs --atlas'); usage(); }
  const atlasDir = atlasDirOf(f);
  const root = repoRootOf(atlasDir, f['--root']);
  const { manifest, violations } = loadManifest(atlasDir);
  if (violations.length) reportViolations(violations);

  let sections = manifest.sections;
  if ('--section' in f) {
    sections = manifest.sections.filter((s) => s.slug === f['--section']);
    if (!sections.length) {
      const known = manifest.sections.map((s) => s.slug).join(', ') || '(none)';
      console.error(`x unknown section slug: ${f['--section']} — known slugs: ${known}`);
      process.exit(1);
    }
  }

  const refRe = new RegExp(REF_RE.source, 'gi');
  let moved = 0;
  let judgment = 0;
  for (const row of readCitations(root, atlasDir, sections)) {
    const slug = row.section.slug;
    if (row.prose === null) { console.log(`(atlas) retarget ${slug}: cannot read ${row.section.file}`); judgment++; continue; }
    if (row.baseline.kind === 'unavailable') { console.log(`(atlas) retarget ${slug}: history unavailable (${row.baseline.why})`); judgment++; continue; }
    const moves = new Map();
    for (const c of row.citations) {
      const where = `${c.file}:${c.line}`;
      if (c.verdict === 'fresh') continue;
      if (c.verdict === 'gone') { console.log(`(atlas) retarget ${slug}: ${where} — the file or line is gone`); judgment++; continue; }
      if (c.verdict === 'drifted') { console.log(`(atlas) retarget ${slug}: ${where} — anchor is not in the file`); judgment++; continue; }
      // A blank cited line names no place: any blank line would match it.
      if (c.anchor.trim() === '') continue;
      if (c.at.length !== 1) { console.log(`(atlas) retarget ${slug}: ${where} — anchor is on ${c.at.length} lines`); judgment++; continue; }
      moves.set(where, c.at[0]);
      console.log(`(atlas) retarget ${slug}: ${where} -> ${c.at[0]}`);
    }
    if (!moves.size) continue;
    const refs = atlasRefs(row.prose, root);
    let refIndex = 0;
    const nextProse = row.prose.replace(refRe, (full, file) => {
      // extractRefs returns one whole-path ref for each REF_RE match in the same order.
      // Replace only the matched tail; a widened path's prefix stays in the original prose.
      const ref = refs[refIndex++];
      const hit = ref.escaping ? undefined : moves.get(`${ref.path}:${ref.line}`);
      return hit === undefined ? full : `${file}:${hit}`;
    });
    refRe.lastIndex = 0;
    moved += moves.size;
    if (!dry && nextProse !== row.prose) writeFileSync(resolve(atlasDir, row.section.file), nextProse);
  }
  const mode = dry ? ' (dry-run)' : '';
  console.log(`(atlas) retarget${mode}: ${moved} citation(s) moved, ${judgment} left for judgment.`);
  if (judgment) process.exit(1);
}

// ---------------------------------------------------------------- dispatch

const argv = process.argv.slice(2);
if (argv[0] === 'init') cmdInit(argv.slice(1));
else if (argv[0] === 'add') cmdAdd(argv.slice(1));
else if (argv[0] === 'check') cmdCheck(argv.slice(1));
else if (argv[0] === 'migrate') cmdMigrate(argv.slice(1));
else if (argv[0] === 'stamp') cmdStamp();
else if (argv[0] === 'retarget') cmdRetarget(argv.slice(1));
else if (argv[0] === 'scope') cmdScope(argv.slice(1));
else if (argv[0] === 'inbox') cmdInbox(argv.slice(1));
else usage();
