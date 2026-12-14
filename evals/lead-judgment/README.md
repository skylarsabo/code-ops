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
