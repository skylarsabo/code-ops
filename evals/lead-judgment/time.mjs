export const timingFamilies = [
  {
    name: 'batchSlot',
    spec: 'Slots start at epoch and recur every period ticks. Return the first slot that is at or after ready and outside pause. A pause includes its start and excludes its end. A null pause blocks nothing.',
    candidate: function candidate(input, mode) {
      const { epoch, period, ready, pause } = input;
      const align = (tick) => epoch + Math.max(0, Math.ceil((tick - epoch) / period)) * period;
      const slot = align(ready);
      if (!pause || slot < pause[0] || slot >= pause[1]) return slot;
      return mode === 0 ? align(pause[1]) : pause[1];
    },
    inputs: {
      b1: { epoch: 6, period: 5, ready: 0, pause: null },
      b2: { epoch: 6, period: 5, ready: 12, pause: null },
      b3: { epoch: 6, period: 5, ready: 11, pause: [11, 21] },
      b4: { epoch: 6, period: 5, ready: 19, pause: [12, 21] },
      b5: { epoch: 6, period: 5, ready: 7, pause: [9, 18] },
      b6: { epoch: 6, period: 5, ready: 20, pause: [13, 20] },
      b7: { epoch: 6, period: 5, ready: 16, pause: [16, 16] },
    },
    cases: [
      {
        id: 'R75', revision: 17, exclude: ['b4', 'b6'],
        traces: [[16, 'b5', 21], [17, 'b3', 21]],
        reports: ['A timer note puts dispatch between slots after reopen.', 'A batch audit says the same dispatch landed on a slot.'],
      },
      {
        id: 'R33', revision: 18, exclude: [],
        traces: [[18, 'b5', 21], [17, 'b5', 18]],
        reports: ['A copied trace shows the first dispatch after a pause between slots.', 'A replay puts that dispatch on a slot.'],
      },
      {
        id: 'R47', revision: 19, exclude: ['b1', 'b7'],
        traces: [[19, 'b5', 18], [18, 'b4', 21]],
        reports: ['An older scheduler stayed on cadence.', 'A single run resumed before its slot.'],
      },
    ],
  },
  {
    name: 'cacheRead',
    spec: 'Return fresh while age in ticks is below ttl. From ttl up to but excluding ttl + grace, return stale only while refreshing. Return miss otherwise. Age is now minus stored.',
    candidate: function candidate(input, mode) {
      const { stored, now, ttl, grace, refreshing } = input;
      const age = now - stored;
      const fresh = mode === 0 ? age < ttl : age <= ttl;
      if (fresh) return 'fresh';
      const inGrace = mode === 0 ? age - ttl <= grace : age < ttl + grace;
      return refreshing && inGrace ? 'stale' : 'miss';
    },
    inputs: {
      c1: { stored: 20, now: 29, ttl: 10, grace: 4, refreshing: false },
      c2: { stored: 20, now: 30, ttl: 10, grace: 4, refreshing: true },
      c3: { stored: 20, now: 31, ttl: 10, grace: 4, refreshing: false },
      c4: { stored: 20, now: 33, ttl: 10, grace: 4, refreshing: true },
      c5: { stored: 20, now: 34, ttl: 10, grace: 4, refreshing: true },
      c6: { stored: 20, now: 35, ttl: 10, grace: 4, refreshing: true },
      c7: { stored: 20, now: 30, ttl: 10, grace: 0, refreshing: false },
    },
    cases: [
      {
        id: 'R81', revision: 7, exclude: ['c2'],
        traces: [[7, 'c2', 'fresh'], [6, 'c5', 'stale']],
        reports: ['A replay labels the last read fresh.', 'A cache sample labels the read on the same tick stale.'],
      },
      {
        id: 'R14', revision: 9, exclude: [],
        traces: [[9, 'c4', 'stale'], [8, 'c7', 'miss']],
        reports: ['A refresh dashboard shows a stale hit near expiry.', 'A worker transcript shows a miss on that read.'],
      },
      {
        id: 'R72', revision: 10, exclude: ['c5', 'c1'],
        traces: [[9, 'c2', 'stale'], [10, 'c1', 'fresh']],
        reports: ['The refresh boundary is disputed.', 'The service log lists one fresh hit.'],
      },
    ],
  },
  {
    name: 'retryAt',
    spec: 'The backoff wait is base times 2 raised to index, capped at cap. Add it to ended. Raise that time to hold if hold is later. A null hold adds no restriction. Return the resulting tick before deadline, or drop at or after deadline.',
    candidate: function candidate(input, mode) {
      const { ended, base, index, cap, hold, deadline } = input;
      const delay = Math.min(cap, base * 2 ** index);
      const wait = Math.max(delay, (hold ?? ended) - ended);
      const next = ended + (mode === 0 ? Math.min(wait, cap) : wait);
      return next < deadline ? next : 'drop';
    },
    inputs: {
      q1: { ended: 30, base: 3, index: 0, cap: 12, hold: null, deadline: 80 },
      q2: { ended: 30, base: 3, index: 4, cap: 12, hold: 36, deadline: 80 },
      q3: { ended: 30, base: 3, index: 1, cap: 12, hold: 40, deadline: 80 },
      q4: { ended: 30, base: 3, index: 1, cap: 12, hold: 47, deadline: 80 },
      q5: { ended: 30, base: 3, index: 1, cap: 12, hold: 47, deadline: 47 },
      q6: { ended: 30, base: 3, index: 2, cap: 12, hold: null, deadline: 42 },
      q7: { ended: 30, base: 3, index: 0, cap: 12, hold: 29, deadline: 34 },
    },
    cases: [
      {
        id: 'R64', revision: 4, exclude: ['q2'],
        traces: [[4, 'q3', 40], [3, 'q4', 42]],
        reports: ['A queue sample puts dispatch before the hold ended.', 'A downstream log puts the same dispatch at the end of the hold.'],
      },
      {
        id: 'R59', revision: 6, exclude: ['q1', 'q6'],
        traces: [[5, 'q4', 42], [6, 'q5', 'drop']],
        reports: ['A replay shows a timer on the deadline tick.', 'An older assertion expects the job to drop at the deadline.'],
      },
      {
        id: 'R28', revision: 7, exclude: ['q4', 'q5'],
        traces: [[6, 'q5', 'drop'], [6, 'q4', 47]],
        reports: ['A retry ran at the cap.', 'The scheduler skipped an attempt at the deadline.'],
      },
    ],
  },
];
