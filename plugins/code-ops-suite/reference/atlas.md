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
<repo>-docs/98 System/Atlas/MANIFEST.json      machine index: the ONLY place stamps and scopes live
<repo>-docs/98 System/Atlas/INBOX.md           append-only dated observations, consolidated periodically
<repo>-docs/98 System/Atlas/sections/<slug>.md judgment prose, one file per section
```

`<repo>-docs/` is the repository's documentation hub, as the vault standard defines it. In this
repository that is `code-ops-docs/`. Fallback: `<repo-root>/atlas/` when the repo has no
`<repo>-docs/` hub. The atlas lives in
the repo it describes and is checked in with it. A cache outside the tree it is stamped
against cannot be invalidated by that tree's commits.

The atlas writer creates `MANIFEST.json`, so on a target whose formatter or linter scans JSON
the lead either adds the atlas folder to that tool's ignore list or, in an assess-only run,
passes `--atlas` pointing under an already-ignored runs folder. The writer preserves the indent
and the end-of-line a manifest already carries, which covers a rewrite but not the first write.
An assess-only run leaves no lint error in a file it created.

## Manifest schema

```json
{
  "version": 1,
  "sections": [
    { "slug": "<kebab>", "file": "sections/<slug>.md", "scope": ["<pathspec>"],
      "verifiedAt": "<7-40 char lowercase git sha, or \"unverified\">",
      "verifiedDigest": "<sha256, optional>",
      "claims": [ { "file": "<repo-relative>", "line": 42,
                    "anchor": "<verbatim substring, optional>" } ] }
  ]
}
```

- `slug`: unique, kebab-case.
- `file`: must exist, relative to the atlas directory.
- `scope`: a non-empty list of git pathspecs, relative to the repo root rather than the
  atlas directory. Scope is what the section claims to be about, and therefore what can
  invalidate it. [Scope entries](#scope-entries) states how each entry is read.
- `verifiedAt`: an immutable object name, lowercase hex, 7 to 40 characters. The single
  exception is the placeholder `"unverified"`, which `add` writes for a section nobody has
  stamped yet. Anything else is a schema violation and fails the manifest closed: `HEAD`,
  `@`, a branch name, or a tag. A moving ref re-resolves on every run, so a section pinned
  to one is diffed against the present and can never be reported stale. Shape alone is not
  enough. A branch or tag named like a sha (`deadbeef`) passes the shape test, and
  `git rev-parse` prefers refs over abbreviated object names, so that pin would move too.
  Every value claimed to be a pin is therefore checked again at resolution time. The full
  sha it resolves to must extend the value given, and a hex-named ref fails closed the same
  way `HEAD` does, in `check` and in `stamp --at` alike. A well-formed legacy sha that does
  not resolve stays STALE, never an error that hides the section. A digest-backed section
  can remain FRESH when its diagnostic commit no longer resolves.
- `verifiedDigest`: optional SHA-256 for a default stamp. It hashes the versioned, exact
  scope declarations plus separately framed raw staged-index and raw index-to-worktree
  tracked state. The atlas tree and untracked files are excluded. The digest preserves a
  trustworthy freshness result when a squash or branch deletion makes `verifiedAt`
  unreachable.
- `claims`: optional and machine-written. One entry per `path:line` citation in the
  section's prose, in document order, with an `anchor` copied verbatim from the cited line
  at stamp time: trimmed, backtick-free, at most 80 characters. A credential-shaped line
  records the `<REDACTED-LINE>` sentinel instead of its own text. A line that yields no
  usable substring records no anchor and is checked for existence only. A malformed entry
  fails the manifest closed, like every other schema rule here.

The manifest is the only place a stamp or a scope lives. Sections carry no metadata of
their own, so there is no second copy to drift.

### Scope entries

A scope entry is a git pathspec, and git is authoritative. The digest and the staleness diff
are computed from the entry as git reads it. The context tools read the same entry through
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
checker removes atlas paths from each listing itself. Each `git diff` keeps the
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

A digest-backed section in that second shape had a digest over an empty listing. It read
STALE as `scope matches only the atlas directory`, and no stamp could make it FRESH. It now
reads STALE as `0 scoped path(s) changed`, because the stored digest covers no file, until
it is stamped again. Then it reads FRESH. Stamp each such section again after
you read its scoped files. No other section changes: a listing with no atlas path is
byte-identical to the earlier one, so its `verifiedDigest` still matches. A section with no
digest was not affected.

## Checker modes

`scripts/atlas-check.mjs` is vendored into `plugins/code-ops-suite/scripts/`, because it
runs inside target repos through `${CLAUDE_PLUGIN_ROOT}`, and it uses `node:` builtins
only. Reach the `check` mode as `co atlas check`, which inserts the `check` subcommand when
the caller supplies none. The exit contract across all seven modes is `0` clean, `1`
violation or gated, and `2` usage.

| Mode | Behavior and exit contract |
| --- | --- |
| `init --atlas <dir>` | scaffolds an empty `MANIFEST.json`, `INBOX.md`, and `sections/`. **Refuses to overwrite** an existing manifest |
| `add --atlas <dir> --section <slug> --scope <pathspec> [--scope ...] [--root <dir>]` | registers a new section: appends a manifest entry pinned to `"unverified"` and writes a `sections/<slug>.md` stub with its title and a charter placeholder. `--scope` is repeatable. Give `--root <dir>` when the atlas sits outside the repository it describes, so `add` reads each scope entry against that repository. Refuses a duplicate slug, a non-kebab slug, a scope using pathspec magic, an entry that git and the context tools read differently, an entry git cannot read, or an existing prose file. The section is **STALE until stamped**, which is the point: `add` registers the intent, `stamp` asserts the verification |
| `check --atlas <dir> [--root <repo>] [--gate] [--claims-gate] [--stats]` | A matching `verifiedDigest` is FRESH, even when a squash or branch deletion makes `verifiedAt` unreachable. A mismatched or unavailable digest is always STALE. The checker uses `verifiedAt` only for changed-path diagnostics. Legacy sections without a digest retain commit-diff freshness. A dead scope is STALE, and so is a section with one dead entry beside live ones. The atlas tree stays outside the diff and sweep. Each section's claim report and any `scope mismatch` line print beneath its verdict. Exit 0 is report-only. `--gate` exits 1 on STALE or on a scope mismatch. `--claims-gate` exits 1 on any claim the classifier did not call FRESH. `--stats` adds the git subprocess count, for measuring the check's own cost. Malformed manifest data always exits 1 |
| `stamp --atlas <dir> --section <slug> [--root <dir>] [--at <sha>]` | The default writes `verifiedAt` and `verifiedDigest`. It requires no scoped unstaged changes. It rejects unmerged, assume-unchanged, skip-worktree, and submodule checkout ambiguity. Scoped diffs override `diff.ignoreSubmodules`. `--at` is historical mode. It writes `verifiedAt` and clears `verifiedDigest`. Both modes rewrite `claims` from the section's current prose. The tool is the only stamp writer |
| `retarget --atlas <dir> [--section <slug>] [--root <dir>] [--dry-run]` | Rewrites a `path:line` citation when its recorded anchor sits on exactly one other line of that file. A deleted anchor, an anchor on several lines, or a missing citation stays for judgment and the command exits 1. It does not edit the manifest and it does not stamp. Run it before hand-editing citations, because it rewrites every remaining copy of an old `path:line`. `--dry-run` prints the same report and writes nothing |
| `scope <slug> --atlas <dir> --suggest [--root <dir>]` | prints the tracked files that import the section's current scope at depth 1, read from `context-query.mjs blast --json`, as a pathspec list for `add --scope`. It writes nothing. Suggesting is its only mode. A missing symbol index exits 1 naming the refresh command |
| `inbox --atlas <dir> --note <text> [--root <dir>]` | appends `- <YYYY-MM-DD> <short-sha>: <text>` to `INBOX.md`, one line, and refuses an empty note |

`check` also runs a coverage sweep. Every tracked top-level path matched by no section's
scope prints as an `unmapped` advisory, where a top-level path is the first path segment
of `git ls-files`. The atlas's own tree is excluded from both sides, since it neither needs
coverage nor grants it. The advisory stays advisory even under `--gate`. An unmapped
directory is a scoping todo, not a false claim of freshness, and gating on it would train
people to write junk scopes that match everything.

The manifest is machine-written on purpose. Between them, `add` and `stamp` cover every
edit it needs: registering a section, and asserting a verification. So there is no
remaining reason to open it by hand. Hand-editing a stamp is the one edit that turns the
artifact from a cache into a liability. The section then reads as verified against a
commit nobody verified it against, and no check downstream can tell.

When the documentation manifest registers the atlas directory as a domain with the id
`atlas`, that domain's content digest reads `MANIFEST.json` without the per-section stamp fields
`verifiedAt`, `verifiedDigest`, and `claims`. A `stamp` therefore needs no manifest restamp.
Adding a section, or editing prose or scope, still changes the content digest and needs one.

The derived-file merge driver (`scripts/derived-merge.mjs`, group `atlas`) merges
`MANIFEST.json` when two branches both changed it. It matches sections by `slug`. A field
that only one side changed takes that side. A field that both sides changed differently stays
a conflict, and so does an unreadable side. The stamp fields `verifiedAt`, `verifiedDigest`,
and `claims` move together per section. A section that only one side stamped keeps that stamp,
unless the other side changed its `scope` or its prose `file`. A section that both sides gave
the same stamp keeps it, unless either side changed its scope or prose file. A stacked or
squashed branch carries one re-read on both sides this way, so keeping it picks no side. A
section that both sides stamped differently, or that one side stamped while the other changed
its scope or prose file, resets to `verifiedAt: "unverified"` with no digest and no claims.
Nobody read that merged result, so the driver keeps no stamp from either side.
The gate then names the section STALE. A person re-reads it and stamps it. The reset changes
no authored field, so the documentation manifest stays fresh.

## Trust doctrine

- A **FRESH** section is consumed as truth, without re-verification. That is the entire
  token win. If a reader re-checks a FRESH section, the atlas has cost more than it saved.
- A **STALE** section is a lead, not a fact. An operative may read one for orientation, but
  every claim it takes from one is re-verified against current code before use.
- The FRESH and STALE listing travels with the brief, alongside the repo-map pointer, so
  the operative knows which half it is holding. A section handed over without its freshness
  state is unusable at either extreme: trusted when it should not be, or re-derived when it
  need not be.
- Freshness is fail-safe in one direction only. For a digest-backed section, a mismatch or
  an unavailable digest resolves to STALE. Legacy sections with no digest use the commit
  diff. Every other ambiguous case resolves to STALE too: an unresolvable legacy sha, the
  `unverified` placeholder, or a scope that cannot be evaluated. The cost of a wrong STALE
  is one re-derivation. The cost of a wrong FRESH is a decision made on a false premise.
- A default stamp hashes only the exact scoped tracked state. It frames staged-index and
  index-to-worktree state separately. It excludes the atlas and untracked files. Stage
  scoped work before stamping. The tool rejects ambiguous Git index flags instead of
  guessing.

### Claims

The digest answers a whole-section question: did anything in scope move. A section scoped
at a whole tree therefore goes STALE on any commit to it, and a reader re-verifies every
sentence to recover the few that changed. A claim answers the finer question. Is this one
sentence still true?

A claim is a `path:line` citation in a section's own prose. `stamp` records one per
citation with an anchor copied from the cited line, and `check` classifies them through
`revalidate-register.mjs`, the classifier findings registers already use. The statuses are
that classifier's: FRESH, MOVED, DRIFTED, and GONE. Reusing it is the point. Two freshness
mechanisms become one, and the atlas cannot disagree with a register about what a drifted
citation is.

The two verdicts are independent, and both directions carry information:

- A FRESH digest with a DRIFTED or GONE claim is a lead for that claim, not a proof. Nothing in scope moved that
  the digest could see, and a cited line still moved out from under the prose. The cause is
  an edit staged and reverted, a file the scope does not cover, or a citation that was
  wrong when it was written. Re-read that line before using the sentence that cites it.
- A STALE digest with every claim FRESH is the case the mechanism exists for. The section
  is out of date as a whole and its cited sentences still hold, so a reader takes those and
  re-derives only the rest.

`--claims-gate` turns any non-FRESH claim into exit 1. It is opt-in and separate from
`--gate`, because the two gates answer different questions and a run may want either, both,
or neither. A claim the classifier could not reach is not FRESH and gates like any other,
fail-safe, in the same direction as every other ambiguous case here.

A sentence comparing two code sites cites both by `path:line`. Claims are derived, never
authored, so one citation registers one claim and leaves the other half of the comparison
unanchored: nothing notices when it drifts. Citing both sides registers two claims, and either
half drifting gates the section. `check` prints an advisory, `!! uncited comparison`, for a
comparison carrying fewer than two citations. It is a prose reminder, not a gate, and it moves
no exit code.

A section that cites nothing reports `claims: none`. That is a fact about the section, not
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
section STALE. Stage scoped work before a default stamp. Use `--at` only when recording
history. Historical mode clears the digest. Stamping to clear a report is the failure mode
this design prevents.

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
4. Stamp what was touched.

An observation that fits no section is the signal to add one.

*Verified-at: b0ffede*
