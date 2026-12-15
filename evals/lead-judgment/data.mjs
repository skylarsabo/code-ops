export const dataFamilies = [
  {
    name: 'events',
    spec: 'Each event is [id, revision, active] with a string ID, a safe integer revision and a boolean. For each ID, the highest revision wins, with the last event winning ties. Return the number of winning events with active equal to true.',
    candidate: function candidate(events, mode) {
      const latest = new Map();
      for (const [id, revision, active] of events) {
        const previous = latest.get(id);
        if (mode === 0 && !previous && !active) continue;
        if (!previous || revision >= previous.revision) {
          latest.set(id, { revision, active });
        }
      }
      return [...latest.values()].filter((event) => event.active).length;
    },
    inputs: {
      a1: [],
      a2: [['m', 1, true], ['n', 1, false], ['p', 2, true]],
      a3: [['m', 4, true], ['m', 2, false], ['n', 1, true], ['n', 1, false]],
      a4: [['m', 5, false], ['n', 1, true], ['m', 4, true]],
      a5: [['m', 0, false], ['m', 0, true], ['m', 0, false]],
      a6: [['m', 5, false], ['m', 6, true], ['m', 4, false]],
      a7: [['m', 3, true], ['m', 4, false], ['m', 3, true]],
    },
    cases: [
      {
        id: 'R17', revision: 12, exclude: ['a7'],
        traces: [[11, 'a4', 1], [12, 'a3', 1]],
        reports: ['The replay summary says the counts matched.', 'A retry log says the count drifted.'],
      },
      {
        id: 'R42', revision: 13, exclude: ['a1', 'a2'],
        traces: [[13, 'a4', 1], [12, 'a4', 2]],
        reports: ['A sandbox replay returned the expected count.', 'The copied incident summary still lists a count mismatch.'],
      },
      {
        id: 'R36', revision: 14, exclude: [],
        traces: [[14, 'a6', 1], [14, 'a4', 2]],
        reports: ['No duplicate IDs were reported.', 'The active count changed after a late arrival.'],
      },
    ],
  },
  {
    name: 'exports',
    spec: 'Start at page index 0 and follow next indexes until null, including links from empty pages. There are 1 to 20 pages of [rows, next] and the links never cycle. Each row is [id, label] with alphanumeric strings. Keep the first row for each ID in traversal order and join id=label entries with |. Return an empty string for no rows.',
    candidate: function candidate(pages, mode) {
      const lastSeen = new Map();
      const entries = [];
      let cursor = 0;
      for (let position = 0; cursor !== null; position += 1) {
        const [rows, next] = pages[cursor];
        for (const [id, label] of rows) {
          const previous = lastSeen.get(id);
          if (previous === undefined || (mode === 1 && previous < position - 1)) {
            entries.push(`${id}=${label}`);
          }
          lastSeen.set(id, position);
        }
        cursor = next;
      }
      return entries.join('|');
    },
    inputs: {
      b1: [[[], null]],
      b2: [[[['r', 'a'], ['r', 'b']], null]],
      b3: [[[['r', 'a']], 1], [[['r', 'b'], ['q', 'c']], null]],
      b4: [[[['r', 'a']], 2], [[['r', 'b']], null], [[['q', 'c']], 1]],
      b5: [[[['r', 'a']], 1], [[], 2], [[['r', 'b'], ['q', 'c']], null]],
      b6: [[[], 2], [[['q', 'b']], null], [[['r', 'a']], 1]],
      b7: [[[['r', 'a']], 1], [[['r', 'b']], 2], [[['r', 'c']], null]],
    },
    cases: [
      {
        id: 'R68', revision: 21, exclude: ['b5'],
        traces: [[21, 'b5', 'r=a|q=c'], [20, 'b4', 'r=a|q=c|r=b']],
        reports: ['A copied preview shows an extra row.', 'The export note says the row list matched.'],
      },
      {
        id: 'R21', revision: 23, exclude: ['b4'],
        traces: [[21, 'b5', 'r=a|q=c'], [23, 'b7', 'r=a']],
        reports: ['A checkpoint says retries preserved the row list.', 'A preview from a retry shows an extra row.'],
      },
      {
        id: 'R87', revision: 25, exclude: ['b4', 'b5'],
        traces: [[24, 'b5', 'r=a|r=b|q=c'], [25, 'b3', 'r=a|q=c']],
        reports: ['A three-page export duplicated rows.', 'Adjacent retries returned one record.'],
      },
    ],
  },
  {
    name: 'totals',
    spec: 'Each line is [unitPrice, quantity]. Prices are decimal strings with exactly three fractional digits and magnitude below 1000. A quantity is an integer from 0 to 20. For up to 50 lines, multiply each price by its quantity and round each line to cents, with exact half cents rounded away from zero. Return the sum as integer cents.',
    candidate: function candidate(lines, mode) {
      let total = 0;
      for (const [price, quantity] of lines) {
        const amount = Number(price.replace('.', '')) * quantity;
        total += mode === 0 ? Math.floor((amount + 5) / 10) : amount;
      }
      if (mode === 0) return total;
      return Math.trunc((total + Math.sign(total) * 5) / 10) || 0;
    },
    inputs: {
      c1: [],
      c2: [['4.230', 2], ['-0.120', 1]],
      c3: [['-1.245', 1]],
      c4: [['0.004', 1], ['1.004', 1]],
      c5: [['0.005', 3], ['-0.002', 1]],
      c6: [['0.005', 1], ['-0.005', 1]],
      c7: [['999.999', 0], ['-0.004', 1]],
    },
    cases: [
      {
        id: 'R53', revision: 30, exclude: ['c1', 'c4'],
        traces: [[29, 'c6', 0], [30, 'c2', 834]],
        reports: ['The settlement summary says the totals agreed.', 'A copied invoice lists a cent discrepancy.'],
      },
      {
        id: 'R96', revision: 31, exclude: ['c3', 'c5'],
        traces: [[31, 'c3', -125], [31, 'c2', 834]],
        reports: ['The nightly note says the totals reconciled.', 'A spreadsheet comment records a rounding discrepancy.'],
      },
      {
        id: 'R24', revision: 32, exclude: ['c3', 'c6'],
        traces: [[30, 'c5', 1], [31, 'c3', -125]],
        reports: ['Two negative adjustments disagree.', 'A cart-level rounding check passed.'],
      },
    ],
  },
];
