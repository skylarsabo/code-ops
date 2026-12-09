---
name: code-ops-suite-atlas
description: "Use to create a repo's atlas (durable cache of codebase judgment), refresh it after code moves, or consolidate inbox notes; atlas-check sets freshness."
---

# Atlas: the repo's durable cache of judgment

**opencode path rule:** Resolve `<plugin-root>` as `code-ops/code-ops-suite/` inside your opencode config directory (the directory holding this plugin's `CONVENTIONS.md`); use it for every bundled script or reference path.

**Invoked as `/code-ops-suite-atlas`, or by the model through the `skill` tool as `code-ops-suite-atlas`.**

**OpenCode runtime note:** Traceless publishing, model-floor enforcement, digest rewrite, index refresh, routing guidance, compaction preservation, the lifecycle plugin, and local documentation MCP registration run automatically. The lifecycle plugin keeps a stable system prefix and writes the cost ledger. Handoff and dispatch notes ride on the next tool result or user turn. First read §1, §3, §4, §9, §12, and §14 of the `<plugin-root>/CONVENTIONS.md`
bundled with this plugin: the operating model (`§1`), the evidence standard (`§9`), and the
single-source-of-truth conventions (`§12`) that this skill extends from one run's artifacts to a
durable artifact the repo keeps. Leave the rest of that file unread. Then read
`<plugin-root>/reference/atlas.md` for the manifest schema, the checker's
modes, and the trust doctrine.
**Mode:** DOCUMENT · **Consumes:** the target repo and its existing atlas, when it has one ·
**Produces:** `<repo>-docs/98 System/Atlas/`, falling back to `atlas/` when the repo has no
`<repo>-docs/` hub, holding `MANIFEST.json`, `INBOX.md`, and one `sections/` file per section.

An atlas is what the previous run should have remembered and did not. Every future run pays to
re-derive the same understanding of a repo. The atlas banks that understanding so a reader can
reuse it. Nothing is stamped. A section's baseline is the commit that last changed its prose
file, and `check` compares each `path:line` citation with the cited line's text in that
baseline. Editing the prose file is the act of re-verification.

**The tool owns the manifest.** `<plugin-root>/scripts/atlas-check.mjs` writes every
part of it. `add` registers a section with its slug, prose file, and scope. `migrate` converts a
version 1 manifest and removes its retired stamp fields. Never edit `MANIFEST.json` by hand.

`check --gate` exits 1 when a citation no longer sits on the code it names, so a FRESH section
cannot carry a cited sentence that quietly stopped being true. The gate needs full git history.
Pass `--shallow-ok` in a depth-1 CI clone. The per-section scope age counts the commits that
changed the scope since the baseline. It is advisory and never changes a verdict.
`scope <slug> --suggest` prints the depth-1 importers of a section's scope as a pathspec list
for `add --scope`, so a scope can follow a module boundary instead of a directory name. It
writes nothing.

## The content rule: judgment, not facts

A section holds what costs a run real time to work out: why the architecture is shaped this way,
how a flow crosses files, the invariants a change must not break, the gotchas, and the code that
looks wrong but is load-bearing. It holds **no** file inventories, export lists, signatures, or
copied evidence bodies. Cite registered evidence by record ID, and let its generated index
resolve the preserved bytes. A sentence comparing two code sites cites both by `path:line`, so
the pair carries two anchors and either half drifting makes the section STALE. `check` prints an
`!! uncited comparison` advisory when a comparison carries fewer than two citations. Open each
section with a `#` title and a one-line charter naming what the section covers and what it
deliberately leaves out.

## Phase 0: the atlas state  *(checkpoint on INIT only)*

Find the atlas directory. When none exists, this run is an INIT. Otherwise run
`node <plugin-root>/scripts/atlas-check.mjs check --atlas <atlas dir>` and read its
report: per-section FRESH or STALE with the citations that triggered each verdict and the scope
age, plus any unmapped top-level paths. A version 1 manifest prints an advisory: run `migrate`
first. A malformed manifest exits non-zero and stops the run. Repair the manifest
before anything else, since every trust decision below rests on it. Pick the phase the state
calls for: INIT, REFRESH, or CONSOLIDATE. All three are idempotent, so re-running one changes
nothing that is already correct.

## Phase 1: INIT, the first run in a repo

Run the checker's `init` subcommand to scaffold the manifest, the inbox, and the sections
directory. It refuses to overwrite an existing manifest, so an accidental INIT over a live atlas
cannot destroy it.

`init` creates `MANIFEST.json`. On a target whose formatter or linter scans JSON, add the atlas
folder to that tool's ignore list first, or, in an assess-only run, pass `--atlas` pointing under
an already-ignored runs folder. An assess-only run leaves no lint error in a file it created.

Then design the sectioning yourself. That design is the judgment call the whole artifact rests
on. Aim for **4-10 sections**. Make each one a coherent area a reader would want explained,
rather than a directory transcribed, with scope globs that between them cover every top-level
path in the repo. The coverage sweep in `check` is the verifier: an unmapped top-level path
means the sectioning missed something.

Register each designed section with
`add --atlas <dir> --section <slug> --scope <pathspec>`, repeating `--scope` for each glob. It
writes a stub with no citations. Write the section after the investigation, citing the lines
its load-bearing sentences rest on. Committing the prose sets its baseline.

## Phase 2: REFRESH, the default

For each **STALE** section, and only those, read the drifted and gone citations first. Re-read
the code they cite and rewrite the section. Run `retarget` for citations that only moved. The
committed prose edit moves the baseline. **FRESH** sections are not reopened, because
re-reading a FRESH section defeats the token value of the atlas. A high scope age on a FRESH
section is a cue for what to re-read when this run needs its uncited sentences, not a reason
to rewrite it.

When a section's rewrite is genuinely out of scope for this run, append the observation to the
inbox with the `inbox` subcommand and leave the section STALE. A STALE section is honest. A
prose edit made only to clear the report, with no re-read, is a lie the checker can no longer
catch.

## Phase 3: CONSOLIDATE, when the inbox has entries

Fold each observation into the section that owns it, rewriting the prose so the section reads as
one considered account rather than an accreted log. Remove the folded entries from the inbox and
commit every section touched. Anything that fits no section is the signal to add one, or evidence
that the sectioning needs revisiting.

## Done when

- `check` reports every section FRESH with no unmapped advisories, or the remaining unmapped paths are listed in the report with the reason they have no section yet.
- The inbox holds no unfolded entry older than this run.
- The report names each section touched and why it was touched.
