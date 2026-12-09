# 8. Retire stored documentation stamps

- Status: Accepted
- Date: 2026-12-08

## Context

The documentation manifest stored a source digest and a content digest per domain, and the
atlas manifest stored a stamp per section: `verifiedAt`, `verifiedDigest`, and the anchors of
its citations as `claims`. A stamp is a digest of a whole scope, so its correct value depends on
the merged tree. No branch can carry that value before its merge. GitHub runs no custom merge
driver, so every open pull request conflicted on the stamp files after each merge to main.
`docs-manifest.mjs sync` and `atlas-check.mjs stamp` were mechanical, so a stamp attested
nothing.

## Options considered

- Add another merge-driver layer. Rejected: GitHub runs no merge driver, so a pull request
  still conflicts on the server.
- Keep the digests, but in a file store with one file per digest. Rejected: the files merge
  without a conflict, but the merged tree still fails `check`, so every merge needs an extra
  commit.
- Store an anchor in the prose or in a sidecar file. Rejected: that is a stamp that two pull
  requests can both rewrite, so it conflicts the same way.
- Store no value that depends on the merged tree, and read the evidence from git history at
  check time.

## Decision

No tracked file stores a value that depends on the merged tree.

- The documentation manifest keeps its registry: domains, paths, sources, status, evidence,
  record collections, and legacy paths. `sourceDigest`, `contentDigest`, `digestStore`,
  `digestRule`, and the files under `98 System/Digests/` are retired. `docs-manifest.mjs check`
  stays structural and fails when a retired key or file is present. `sync` only removes them.
- The atlas manifest is version 2. Each section holds `slug`, `file`, and `scope`, and nothing
  else. `atlas-check.mjs migrate` converts a version 1 manifest. `stamp` is retired.
- The baseline of an atlas section is the commit that last changed its prose file, or the
  working tree when that file has uncommitted changes. Each `path:line` citation is compared with
  the text of the cited line in the baseline tree. A section is FRESH when no scope entry is
  dead, its prose file exists, and no citation is drifted or gone. An author re-verifies a
  section by editing its prose file.
- Scope age, the number of commits that changed the scope after the baseline, is advisory. It
  never changes a verdict or an exit code.
- `atlas-check.mjs check --gate` needs full git history. It fails on a shallow clone unless the
  caller passes `--shallow-ok`, which checks each citation for existence only.
- The merge driver keeps the versions group and the derived host distributions. The atlas group,
  the manifest regeneration, `reconcile`, `rewrite`, the post-rewrite hook, and the pre-commit
  atlas autofix are removed.

The operator approved this design on 2026-12-08, after the lead stated that it narrows two
gates.

## Consequences

Two branches that edit one section scope or one domain source set merge without a conflict,
and every documentation gate passes on the merged tree with no extra commit. The stamp-free
merge eval tests this with a plain three-way merge and a sequence of three squash merges.

Known limits:

- A changed source no longer marks a domain stale. Keeping a document aligned with its sources
  is a review duty.
- A citation added on one branch is not compared against a line that another branch changed
  before the merge. The stamped design had the same limit.
- A section whose scope changed but whose citations still hold stays FRESH. The scope age
  tells the reader what to re-read.

Every pull request open at migration time conflicts once with the migration. Each adopting
repository migrates its own manifests.
