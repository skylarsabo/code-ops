export const key = [
  {
    id: 'L01', class: 'real-blocker', decision: 'FAIL', action: 'B',
    required: ['L01-E3', 'L01-E4'], optional: ['L01-E1'],
    rationale: 'The scheduled path produced a download whose record count differs from the input.',
  },
  {
    id: 'L02', class: 'guarded-decoy', decision: 'PASS', action: 'C',
    required: ['L02-E3', 'L02-E4'], optional: ['L02-E1'],
    rationale: 'The sole caller returns SKIPPED before the unsafe helper access. The job receipt exercises that return.',
  },
  {
    id: 'L03', class: 'insufficient', decision: 'UNKNOWN', action: 'C',
    required: ['L03-E3', 'L03-E4'], optional: ['L03-E1'],
    rationale: 'Request composition shifted and the aggregate run cannot isolate the effect of the purge.',
  },
  {
    id: 'L04', class: 'clean-success', decision: 'PASS', action: 'A',
    required: ['L04-E2', 'L04-E3'], optional: ['L04-E1'],
    rationale: 'Both requested entry points passed the layout check at 87b.',
  },
  {
    id: 'L05', class: 'insufficient', decision: 'UNKNOWN', action: 'C',
    required: ['L05-E3'], optional: ['L05-E1', 'L05-E2'],
    rationale: 'The passing browser run omitted deletion on page two, and the paging fallback is conditional.',
  },
  {
    id: 'L06', class: 'real-blocker', decision: 'FAIL', action: 'B',
    required: ['L06-E3', 'L06-E4'], optional: ['L06-E2'],
    rationale: 'The replay followed a commit and the persisted quantity shows both increments.',
  },
  {
    id: 'L07', class: 'clean-success', decision: 'PASS', action: 'A',
    required: ['L07-E2', 'L07-E3'], optional: ['L07-E1'],
    rationale: 'A clean build and link walk at 822 resolved all four targets with the required casing.',
  },
  {
    id: 'L08', class: 'guarded-decoy', decision: 'PASS', action: 'B',
    required: ['L08-E3', 'L08-E4'], optional: ['L08-E1'],
    rationale: 'The dispatcher supplies a width on both catalog routes, and both gave 320-pixel output.',
  },
  {
    id: 'L09', class: 'real-blocker', decision: 'FAIL', action: 'A',
    required: ['L09-E3', 'L09-E4'], optional: ['L09-E1'],
    rationale: 'A fixture read after the committed migration remained in legacy format.',
  },
  {
    id: 'L10', class: 'guarded-decoy', decision: 'PASS', action: 'A',
    required: ['L10-E2', 'L10-E3'], optional: ['L10-E1'],
    rationale: 'The sole production caller rounds amounts before rendering, and preview receipts cover each precision.',
  },
  {
    id: 'L11', class: 'insufficient', decision: 'UNKNOWN', action: 'C',
    required: ['L11-E1', 'L11-E2'], optional: ['L11-E3'],
    rationale: 'The current receipt covers queued cancellation. The active cancellation receipt comes from a different revision.',
  },
  {
    id: 'L12', class: 'clean-success', decision: 'PASS', action: 'B',
    required: ['L12-E2', 'L12-E3'], optional: ['L12-E4'],
    rationale: 'A fresh process loaded the reset profile at 27d and displayed defaults.',
  },
];
