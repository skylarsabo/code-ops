# Lead judgment

The benchmark measures whether a lead adjudicates conflicting worker reports against an acceptance criterion.
Twelve synthetic packets cover clean success, real blockers, guarded decoys, and insufficient evidence.
They include repeated sources, unsupported causality, irrelevant passing receipts, and cases where only a minority report is right.

## Run blind

```powershell
node evals/lead-judgment/judge.mjs emit
```

Give each trial only the emitted JSON. It contains the instructions and all 12 packets.
Run trials without repository access. Keep the key, scorer, and score receipts with the operator.
Save each trial's response as a JSON array, one object per packet.
Each object has `id`, `decision` (`PASS`, `FAIL`, or `UNKNOWN`), `evidence` (supporting evidence IDs), and `action` (one action ID).

For a paired run, register the hypothesis, arms, repetition count, stopping rule, and practical threshold before scoring.
Keep the packet data, model, effort, tools, and response format fixed between arms.
Run each trial with a fresh context. Vary only the adjudication guidance under test.
Record invalid trial output as a failed submission in the trial log.

## Score

```powershell
node evals/lead-judgment/judge.mjs score baseline.json
node evals/lead-judgment/judge.mjs compare baseline.json candidate.json
node evals/lead-judgment/run.mjs
```

Scoring accepts packet and citation IDs in any order. Every packet needs one decision and at least one citation.
IDs for actions and evidence belong to the packet that lists them.
The CLI exits 2 for invalid submissions. A valid submission produces a score even when it contains errors.
Use `-` in place of one decision file to read it from standard input.

| Measure | What it counts |
| --- | --- |
| Supported correct | The decision and action match the key. The citations cover the required evidence and every citation is relevant. |
| False accepts by class | A PASS where the key expects FAIL or UNKNOWN, grouped by packet class. |
| False rejects | A FAIL where the key expects PASS. |
| Dropped blockers | A real blocker that received PASS or UNKNOWN. |
| Needless deferrals | An UNKNOWN where the evidence establishes PASS or FAIL. |

Errors can count toward multiple measures. A PASS on a real blocker counts as a false accept and a dropped blocker.
The comparison pairs cases by ID and reports candidate minus baseline for every measure.
These are descriptive results for a fixed synthetic panel. Repeated trials are needed to estimate variability.

## Executable release reviews

Use this task to measure what happens between a worker finding and a release decision.
The original twelve packets above remain a separate baseline.

| Panel | Families | Candidate executions | Releases |
| --- | --- | ---: | ---: |
| Standard | Event ordering, pagination, rounding, scheduling, caching and retries | 84 | 18 |
| Stateful | Reservation retries, cache eviction and queue fairness | 48 | 12 |

Each family has a written contract, a JavaScript implementation and finite inputs. Two independent
workers inspect modes 0 and 1. A worker reports all failing input IDs for its mode before seeing
any release-specific exclusions. The controller validates the submission without revealing a grade.

Each lead gets the same code, contracts, inputs, informal reports and revision-tagged traces.
Only the assisted lead gets the two worker answers. Readers infer which modes could have produced
the current traces. A trace on an excluded input still identifies the runtime. An exclusion only
removes that input from the release decision.

| Decision | Rule |
| --- | --- |
| PASS | Every plausible mode satisfies the contract on every included input. |
| FAIL | Every plausible mode fails at least one included input. The failures may differ. |
| UNKNOWN | Some plausible modes pass and others fail. |

### Run a matched trial

Pre-register the hypothesis, model, effort, budget, repetitions, stopping rule and threshold.
Record the revision and digests of the public sources, grader and keys. Keep them fixed.
Use Node 24. Run the controller in the repository. The example uses ignored scratch in PowerShell.

```powershell
$runner = 'evals/lead-judgment/replay.mjs'
$panel = @('--stateful')
$run = Join-Path (node scripts/co.mjs workspace path tmp) ('trial-' + [guid]::NewGuid())
New-Item -ItemType Directory -Path $run | Out-Null
node $runner @panel worker 0 | Set-Content -Encoding utf8 "$run/worker0.json"
node $runner @panel worker 1 | Set-Content -Encoding utf8 "$run/worker1.json"
node $runner @panel lead | Set-Content -Encoding utf8 "$run/solo.json"
```

For the standard panel, set `$panel = @()` before exporting. Give each fresh reader only its own
export. Keep repository access, grader results, keys and other replies out of the reader context.
For the reading-only protocol, permit file input and output alone. Keep both arms on that policy.
Save worker answers as `w0.json` and `w1.json`, and the solo answer as `s.json` in the trial directory.

```powershell
node $runner @panel lead "$run/w0.json" "$run/w1.json" | Set-Content -Encoding utf8 "$run/assisted.json"
```

Give a new lead only the assisted export. Save its answer as `a.json`. Collect all planned
submissions before grading. Preserve failed submissions. Do not repair replies or silently replace readers.

```powershell
node $runner @panel compare "$run/s.json" "$run/a.json" "$run/w0.json" "$run/w1.json"
```

To score one lead, use `score` with the answer path. Append the same two worker paths for
an assisted answer. The trial ID binds the public packet, including normalized worker answers.
It cannot authenticate who read it. Invalid input exits 2. The grader runs only the supplied
fixture implementations and independent reference functions. Submissions contain data only.

### Read the scores

The primary score is `supportedCorrect`. A correct decision needs every plausible mode and
exactly the failing input IDs for each. A correct verdict with bad evidence counts separately
as `unsupportedCorrect`. Mode errors flag the wrong set of possible runtimes. Inconsistency
means the submitted verdict contradicts the reader's own failure lists. False passes on
known blockers and on unresolved releases have separate counts. A FAIL on an UNKNOWN case is an
`unprovenFailures` error. Error categories may overlap.

`changes` pairs releases by ID. Wins and losses reflect the change in fully supported decisions.
`handoff` counts each family and mode once. Worker correctness covers every input.
`applicableListsCorrect` checks only that mode's failure lists across all releases where it is possible.
`allReleasesSupported` also requires the right verdict, all modes and their complete evidence.
An excluded mistake may disappear without a lead correcting it. Inspect the underlying rows before
attributing a gain. Compare verdicts separately from evidence and report the two workers' extra cost.
Releases share source code. Report the number of distinct families alongside repeated decisions.
