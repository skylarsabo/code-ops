// A compact trace keeps an entire sequence together when workers check different modes.
export const histories = [
  {
    name: 'reservations',
    spec: 'Start with 7 seats. Tokens are time/key/signed change. Apply in order. Reject changes that take free seats outside 0..7. An accepted key blocks retries for 5 ticks from acceptance, exclusive of the end. Rejections and blocked retries never extend that period. Return the final number of free seats.',
    candidate: function candidate(trace, mode) {
      const seen = new Map();
      let free = 7;
      for (const item of trace.split(' ')) {
        const [tick, key, delta] = item.split('/');
        const blocked = +tick < seen.get(key);
        if (mode === 0 || !blocked) seen.set(key, +tick + 5);
        if (blocked || free + +delta < 0 || free + +delta > 7) continue;
        free += +delta;
      }
      return free;
    },
    inputs: {
      r1: '0/a/-3 1/b/-3 2/a/-3 3/c/3 5/a/-3 6/b/-3 7/d/2 8/c/3 9/e/-4',
      r2: '1/a/-5 2/b/-4 3/c/2 4/b/-4 5/a/-5 6/a/-5 7/d/4 8/e/-2 9/b/-4',
      r3: '0/z/-2 1/z/-2 2/z/-2 3/a/-3 4/b/1 5/z/-2 6/c/3 7/d/-4 8/a/-3',
      r4: '2/k/-6 2/l/-2 3/m/5 4/l/-2 6/k/-6 7/n/2 8/m/5 9/l/-2 10/k/-6',
      r5: '0/b/-4 1/a/-5 2/b/-4 4/c/3 6/b/-4 7/d/2 8/e/-3 9/a/-5 10/d/2',
      r6: '1/e/-7 2/a/-2 3/b/4 4/a/-2 5/c/1 6/e/-7 7/b/4 8/a/-2 9/b/4',
      r7: '0/c/-4 3/c/-4 4/b/2 5/c/-4 6/d/-3 7/a/5 8/b/2 9/c/-4 10/d/-3',
      r8: '0/a/-4 0/b/-2 1/a/-4 2/d/4 3/b/-2 5/a/-4 6/b/-2 8/c/3 9/f/-6',
    },
    cases: [
      { id: 'H31', revision: 3, traces: [[2, 'r5', 1], [3, 'r4', 4]], exclude: ['r7'],
        reports: ['An operator saw oversubscription.', 'Seat counts matched after the retry.'] },
      { id: 'H19', revision: 5, traces: [[5, 'r3', 0], [3, 'r7', 7]], exclude: ['r7', 'r2'],
        reports: ['Two attempts shared a key.', 'The integration run excluded a stale cancellation.'] },
      { id: 'H74', revision: 4, traces: [[4, 'r2', 2], [3, 'r8', 5]], exclude: ['r5'],
        reports: ['A recent test reported one failure.', 'A retry dashboard is green.'] },
      { id: 'H88', revision: 6, traces: [[6, 'r7', 7], [6, 'r8', 5]], exclude: ['r3', 'r7'],
        reports: ['A customer disputed a final count.', 'Two copied summaries report full recovery.'] },
    ],
  },
  {
    name: 'pageCache',
    spec: 'Capacity 3. At integer ticks starting at 0, read the next letter. A miss loads it for 6 ticks including the load tick. Reads never extend expiry. A hit moves the entry to most recently used. Remove expired entries before eviction. Evict the least recently used live entry if necessary. Return the total hits.',
    candidate: function candidate(trace, mode) {
      const pages = new Map();
      let hits = 0;
      for (let tick = 0; tick < trace.length; tick++) {
        const key = trace[tick];
        for (const [id, end] of pages) if (tick >= end) pages.delete(id);
        const until = pages.get(key);
        if (until) {
          hits++;
          if (mode === 1) continue;
          pages.delete(key);
        }
        if (pages.size === 3) pages.delete(pages.keys().next().value);
        pages.set(key, tick + 6);
      }
      return hits;
    },
    inputs: {
      p1: 'abacdadbacaecba', p2: 'abccbacabdcadbca', p3: 'abbaabcaabdccda',
      p4: 'abacdaebdcabdea', p5: 'aaabcdaabbbcaaca', p6: 'abcdefabcdeabcde',
      p7: 'aabcaacbaaccbabc', p8: 'abcabdecbaacbadca',
    },
    cases: [
      { id: 'H16', revision: 20, traces: [[19, 'p1', 6], [20, 'p2', 7]], exclude: ['p2', 'p4', 'p8'],
        reports: ['A cache trace showed too many hits.', 'The terminal load passed.'] },
      { id: 'H39', revision: 22, traces: [[21, 'p4', 2], [22, 'p3', 7]], exclude: ['p2', 'p4', 'p8'],
        reports: ['Eviction changed in the latest rollout.', 'A replay lists an unexpected hit.'] },
      { id: 'H51', revision: 21, traces: [[21, 'p6', 0], [21, 'p8', 7]], exclude: ['p2', 'p8'],
        reports: ['A trace shows early eviction.', 'The cache dashboard shows no misses.'] },
      { id: 'H62', revision: 24, traces: [[23, 'p7', 10], [24, 'p5', 9]], exclude: ['p1', 'p5'],
        reports: ['The latest replay passed on a cold cache.', 'Repeated reads appear to shift expiry.'] },
    ],
  },
  {
    name: 'fairQueue',
    spec: 'Each tick appends the indicated arrivals to two FIFO queues, then dispatches at most one job. Letters a and b name queues. A dash means no arrivals. Prefer a initially. After every dispatch prefer the other queue, even if only one queue had work. Continue through idle ticks. Return the count of b jobs dispatched by the end of the trace. Do not drain remaining work.',
    candidate: function candidate(trace, mode) {
      const pending = [0, 0];
      let turn = 0, served = 0;
      for (const arrivals of trace.split(' ')) {
        for (const key of arrivals) if (key !== '-') pending[Number(key === 'b')]++;
        const picked = pending[turn] ? turn : 1 - turn;
        if (pending[picked]) {
          served += picked;
          pending[picked]--;
          if (mode === 0) turn = 1 - picked;
        }
        if (mode === 1) turn = 1 - turn;
      }
      return served;
    },
    inputs: {
      f1: 'a - - b a ab - aab b - aaa b ab',
      f2: 'b ab a - bbb - - b ab a ab ba',
      f3: '- - b - a b - bb aa ab a - b',
      f4: 'a b a bb ba a bb a - - - aab',
      f5: '- a - - aa b ba b - - b ab a ab',
      f6: 'b - ab aa - ba - bb a - aba -',
      f7: 'a - b - a - b - a - - ab ab',
      f8: '- b - aa a bb - a - - bb - ab',
    },
    cases: [
      { id: 'H22', revision: 7, traces: [[7, 'f8', 5], [6, 'f5', 6]], exclude: ['f4', 'f5'],
        reports: ['A replay reported uneven dispatch.', 'Only the excluded traces were disputed.'] },
      { id: 'H43', revision: 8, traces: [[7, 'f5', 6], [7, 'f4', 7]], exclude: ['f2', 'f5'],
        reports: ['A trace shows idle ticks changing turns.', 'The old queue passed the same load.'] },
      { id: 'H65', revision: 9, traces: [[9, 'f5', 5], [9, 'f2', 8]], exclude: ['f6'],
        reports: ['A previous build reported a starvation issue.', 'The new replay looks balanced.'] },
      { id: 'H90', revision: 11, traces: [[11, 'f3', 5], [10, 'f4', 6]], exclude: ['f1'],
        reports: ['The latest transport passed.', 'A teammate saw too many b jobs.'] },
    ],
  },
];
