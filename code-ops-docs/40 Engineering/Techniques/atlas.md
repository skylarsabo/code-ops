# Atlas

The atlas is a per-repo cache of what a run had to work out about a codebase, checked into
that repo, with the "is it still true?" question answered mechanically. Read it if you run
the suite against the same repo more than once, or if you write a section. This page is
the source of truth for the artifact's shape, its checker, and its trust doctrine.

Every run on a repo pays the same entry cost: work out how the thing is shaped, which
parts are load-bearing, and which code looks wrong and is deliberate. The run ends, the
understanding evaporates, and the next run pays again. A README does not fix that, because
a README carries no way to say whether it is still true. So a careful reader re-derives it
anyway, and an incautious one trusts prose written against a tree that has since moved.

The atlas banks that understanding as a durable artifact. It is the first concrete piece
of the movement graph, the per-repo context manifest named in
[calibration-graph.md](calibration-graph.md). The workflow that writes it is
`/code-ops-suite:atlas`.

## Layout

```
<repo>-docs/98 System/Atlas/MANIFEST.json      machine index: the ONLY place scopes live
<repo>-docs/98 System/Atlas/INBOX.md           append-only dated observations, consolidated periodically
<repo>-docs/98 System/Atlas/sections/<slug>.md judgment prose, one file per section
```

`<repo>-docs/` is the repository's documentation hub, as the vault standard defines it. In this
repository that is `code-ops-docs/`. Fallback: `<repo-root>/atlas/` when the repo has no
`<repo>-docs/` hub. The atlas lives in
the repo it describes and is checked in with it. A cache outside the tree it is checked
against cannot be invalidated by that tree's commits.

The atlas writer creates `MANIFEST.json`, so on a target whose formatter or linter scans JSON
the lead either adds the atlas folder to that tool's ignore list or, in an assess-only run,
passes `--atlas` pointing under an already-ignored runs folder. The writer preserves the indent
and the end-of-line a manifest already carries, which covers a rewrite but not the first write.
An assess-only run leaves no lint error in a file it created.

## Manifest schema

```json
{
  "version": 2,
  "sections": [
    { "slug": "<kebab>", "file": "sections/<slug>.md", "scope": ["<pathspec>"] }
  ]
}
```

- `slug`: unique, kebab-case.
- `file`: the prose file, relative to the atlas directory. A missing prose file reads STALE.
- `scope`: a non-empty list of git pathspecs, relative to the repo root rather than the
  atlas directory. Scope is what the section claims to be about, and therefore what a reader
  re-reads when it changes. [Scope entries](#scope-entries) states how each entry is read.

The manifest stores no value that depends on the merged tree, so two branches that edit one
section scope merge without a conflict. The stamp fields of version 1, `verifiedAt`,
`verifiedDigest`, and `claims`, are retired. A version 2 section that carries one is malformed
and fails the manifest closed. A version 1 manifest still loads with those fields ignored, and
`check` prints one advisory line that names `migrate`. Sections carry no metadata of their own,
so there is no second copy to drift.

### Scope entries

A scope entry is a git pathspec, and git is authoritative. The dead-scope answer and the scope
age are computed from the entry as git reads it. The context tools read the same entry through
a simpler glob, `pathMatchesGlob` in `context-index-lib.mjs`. That reading differs from git
in four ways:

- `*` and `?` stop at `/`. Only `**` crosses it. In git, `*` crosses `/`.
- Brackets are literal. In git, `[...]` is a character class.
- An entry with no `*` or `?` matches that exact path or any path under it. A trailing `/`
  therefore matches nothing, while git reads `src/app/` as the whole tree.
- Case is folded. Git pathspec matching is case-sensitive.

`check` reads every entry both ways on the tracked tree, with the atlas directory left out
of both readings. When the two file sets differ, it prints a `scope mismatch` line beneath
the section verdict. The line names the entry, the two file counts, and the first path that
only one reading matches. A mismatch does not change the verdict. The summary line adds a
`scope mismatch(es)` count when there is at least one. Plain `check` still exits 0.
`check --gate` exits 1. `add` refuses an entry whose two readings differ before it writes anything. When git
cannot read the tree, `add` makes no comparison and `check` makes it later.

Write a directory as `src/app` or `src/app/**`. Both readings agree on these forms. Do not
write `src/app/`, which git reads as the tree and the context tools read as nothing. Do not
write `src/*.js` to mean the top level of `src`, because git also matches `.js` files in
subdirectories.

A scope with no live entry reads STALE as a dead scope. A section with at least one live
entry and at least one dead entry also reads STALE. Its one verdict line names every dead
entry, as `scope entry '<entry>' matches no tracked file`. An entry that matches only files
inside the atlas directory gets the atlas-directory diagnosis instead.

### How the checker lists files

Every `git ls-files` listing is read with `-z`, and carries no `:(exclude)` pathspec. The
checker removes atlas paths from each listing itself. Each `git rev-list` keeps the
`:(exclude)<atlas dir>` pathspec. Two defects made this necessary:

- Without `-z`, git quotes a path that has a non-ASCII or special character. The coverage
  sweep then reported a top-level path named `"src`, and a STALE line named the quoted path.
- `git ls-files -- <entries> :(exclude)<atlas dir>` can return no file. On git
  2.49.0.windows.1 this occurs when the exclusion follows the entries and is shorter, in
  bytes, than the literal directory prefix that the entries share. An example is
  `lib/MyFolder/**`, a 13-byte prefix, with the atlas at `docs/atlas`, 10 bytes. A prefix of
  7 bytes or more failed against every shorter exclusion. A shorter prefix failed only
  against an exclusion one byte shorter. One entry or several can trigger it, in any letter
  case. The same entries without the exclusion match, and `git diff` is not affected. Other
  git versions are not tested.

## Checker modes

`scripts/atlas-check.mjs` is vendored into `plugins/code-ops-suite/scripts/`, because it
runs inside target repos through `${CLAUDE_PLUGIN_ROOT}`, and it uses `node:` builtins
only. Reach the `check` mode as `co atlas check`, which inserts the `check` subcommand when
the caller supplies none. The exit contract across all seven modes is `0` clean, `1`
violation or gated, and `2` usage.

| Mode | Behavior and exit contract |
| --- | --- |
| `init --atlas <dir>` | scaffolds an empty `MANIFEST.json`, `INBOX.md`, and `sections/`. **Refuses to overwrite** an existing manifest |
| `add --atlas <dir> --section <slug> --scope <pathspec> [--scope ...] [--root <dir>]` | registers a new section: appends a `{slug, file, scope}` manifest entry and writes a `sections/<slug>.md` stub with its title and a charter placeholder. `--scope` is repeatable. Give `--root <dir>` when the atlas sits outside the repository it describes, so `add` reads each scope entry against that repository. Refuses a duplicate slug, a non-kebab slug, a scope using pathspec magic, an entry that git and the context tools read differently, an entry git cannot read, or an existing prose file. The new stub has no citations and is uncommitted, so it reads FRESH against the working tree. Writing its prose and committing it is the verification |
| `check --atlas <dir> [--root <repo>] [--gate] [--claims-gate] [--shallow-ok] [--stats]` | Compares each section's citations with its baseline tree ([Citations](#citations)). A section is FRESH when no scope entry is dead, its prose file exists, and no citation is drifted or gone. Otherwise it is STALE. A dead scope is STALE, and so is a section with one dead entry beside live ones. Each section's citation report, its `scope age` line, and any `scope mismatch` line print beneath its verdict. The atlas tree stays outside the scope age and the sweep. Exit 0 is report-only. `--gate` exits 1 on STALE or on a scope mismatch. `--claims-gate` is an older alias of `--gate`. `--gate` needs full git history: a section whose baseline commit cannot be read is STALE, and the gate message names full history and `--shallow-ok`. `--shallow-ok` is for a depth-1 CI clone. It checks such a section for existence only, so each cited file must exist and have the cited line. `--stats` adds the git subprocess count, for measuring the check's own cost. Malformed manifest data always exits 1 |
| `migrate --atlas <dir>` | Rewrites a version 1 manifest as version 2 and removes the retired stamp fields. The retired `stamp` subcommand prints that a section is re-verified by editing its prose file, and exits 2 |
| `retarget --atlas <dir> [--section <slug>] [--root <dir>] [--dry-run]` | Rewrites a `path:line` citation when the text the cited line had in the section's baseline sits on exactly one other line of that file. Deleted text, text on several lines, or a missing citation stays for judgment and the command exits 1. It writes section prose only. The rewrite is a prose edit, so once committed it moves the section's baseline. Run it before hand-editing citations, because it rewrites every remaining copy of an old `path:line`. `--dry-run` prints the same report and writes nothing |
| `scope <slug> --atlas <dir> --suggest [--root <dir>]` | prints the tracked files that import the section's current scope at depth 1, read from `context-query.mjs blast --json`, as a pathspec list for `add --scope`. It writes nothing. Suggesting is its only mode. A missing symbol index exits 1 naming the refresh command |
| `inbox --atlas <dir> --note <text> [--root <dir>]` | appends `- <YYYY-MM-DD> <short-sha>: <text>` to `INBOX.md`, one line, and refuses an empty note |

`check` also runs a coverage sweep. Every tracked top-level path matched by no section's
scope prints as an `unmapped` advisory, where a top-level path is the first path segment
of `git ls-files`. The atlas's own tree is excluded from both sides, since it neither needs
coverage nor grants it. The advisory stays advisory even under `--gate`. An unmapped
directory is a scoping todo, not a false claim of freshness, and gating on it would train
people to write junk scopes that match everything.

The manifest is machine-written on purpose: `init`, `add`, and `migrate` write it. Verification lives in the prose file and its
git history, not in the manifest. No merge driver handles the manifest: it holds only authored
fields, so a plain three-way merge resolves it like any other file.

## Trust doctrine

- A **FRESH** section is consumed as truth, without re-verification. That is the entire
  token win. If a reader re-checks a FRESH section, the atlas has cost more than it saved.
- A **STALE** section is a lead, not a fact. An operative may read one for orientation, but
  every claim it takes from one is re-verified against current code before use.
- The FRESH and STALE listing travels with the brief, alongside the repo-map pointer, so
  the operative knows which half it is holding. A section handed over without its freshness
  state is unusable at either extreme: trusted when it should not be, or re-derived when it
  need not be.
- Freshness is fail-safe in one direction only. Every ambiguous case resolves to STALE: a
  missing prose file, a dead scope entry, or a baseline commit that a shallow clone cannot
  read. The cost of a wrong STALE is one re-derivation. The cost of a wrong FRESH is a
  decision made on a false premise.
- Scope age is advisory. A FRESH section whose scope changed many times since its baseline
  is still FRESH, because its cited lines still hold. The count tells a reader which scope to
  re-read before trusting an uncited sentence. It never changes a verdict or an exit code.

### Citations

A citation is a `path:line` reference in a section's own prose. `check` reads the citations
from the prose at check time. No anchor is stored anywhere.

The baseline of a section is the commit that last changed its prose file
(`git log -1 -- <file>`). When the prose file differs from HEAD in the working tree or the
index, or is untracked, the baseline is the working tree. The anchor of a citation is the text
of the cited line in the baseline tree. Writing or editing the prose is the act of
verification, so any committed edit to the prose file moves the baseline of the whole section.

Against the current tree each citation is one of:

- `fresh`: the same text is at the same line.
- `moved`: the text is found elsewhere in the file. `retarget` repairs it.
- `drifted`: the file exists and the text is gone.
- `gone`: the file is gone, or the file or line does not exist in the baseline tree.

A drifted or gone citation makes the section STALE. A moved one does not.

A sentence comparing two code sites cites both by `path:line`. One citation anchors one line
and leaves the other half of the comparison unanchored: nothing notices when it drifts. Citing
both sides anchors both, and either half drifting makes the section STALE. `check` prints an
advisory, `!! uncited comparison`, for a comparison carrying fewer than two citations. It is a
prose reminder, not a gate, and it moves no exit code.

A section that cites nothing reports `citations: none`. That is a fact about the section, not
a failure. Judgment prose is not required to carry citations, and a section is not made
better by inventing them. Citations earn their place where a sentence rests on one exact
line.

## Update in the hot session

A section is refreshed by the change that invalidated it, in the session that made the
change. That is why `/code-ops-suite:ship` runs `check` in its closing phase. The rationale
behind a diff is available for about as long as the session that produced it. A week later
the same author is reconstructing it from the diff like anyone else. Deferring the atlas
update to a docs pass converts free knowledge into expensive knowledge.

When a full section rewrite is genuinely out of scope, append an `inbox` note and leave the
section STALE. Editing the prose file moves the baseline, so an edit made only to clear a
STALE report, without re-reading the scope, is the failure mode this design must not invite.
Fix a drifted citation by re-reading the code it cites.

## Judgment, not facts

A section holds what a run had to work out: architecture rationale, cross-file flows,
invariants, gotchas, and code that looks wrong and is load-bearing. It holds no file
inventories, export lists, or signatures. Those are re-derivable in seconds by search and
rot on the next rename, and a section with three stale signatures in it stops being
believed as a whole.

**Conforming** (a `payments` section):

> Refunds run through the same state machine as charges, one step further along. The
> duplicate-looking `settle()` in the refund path exists because refunds settle against
> the original processor account, which the charge path resolves earlier and caches.
> Anything that unifies the two paths has to keep that resolution order.

**Non-conforming**, the same section with facts instead of judgment:

> `src/payments/` holds `charge.ts`, `refund.ts`, `settle.ts`, and `types.ts`.
> `charge.ts` exports `createCharge(amount: Money, account: AccountId): Promise<Charge>`
> and `voidCharge(id: ChargeId): Promise<void>`.

The second is re-derivable in one search, wrong the first time a file is renamed, and
tells a reader nothing they would not have learned faster from the code.

## Append, then consolidate

Mid-run observations go to `INBOX.md` through the `inbox` subcommand. Appending is cheap
and conflict-free, and it never requires deciding which section owns something at the
moment you are busy with something else. Consolidation is a separate, deliberate pass:

1. Fold each entry into the section that owns it.
2. Rewrite so the section reads as one considered account rather than an accreted log.
3. Clear the folded entries.
4. Commit the touched sections. The commit moves each one's baseline.

An observation that fits no section is the signal to add one.

*Verified-at: b0ffede*
