export const dataReference = {
  events(events) {
    const ranked = [...events].reverse().sort((left, right) => right[1] - left[1]);
    return ranked.filter(([id, , active], index) => (
      active && ranked.findIndex(([rankedId]) => rankedId === id) === index
    )).length;
  },
  exports(pages) {
    function collectRows(index) {
      if (index === null) return [];
      const [rows, next] = pages[index];
      return [...rows, ...collectRows(next)];
    }

    const rows = collectRows(0);
    return rows
      .filter(([id], index) => rows.findIndex(([rowId]) => rowId === id) === index)
      .map(([id, label]) => `${id}=${label}`)
      .join('|');
  },
  totals(lines) {
    let total = 0n;
    for (const [price, quantity] of lines) {
      const negative = price.startsWith('-');
      const [whole, fraction] = (negative ? price.slice(1) : price).split('.');
      const thousandths = BigInt(quantity) * (1000n * BigInt(whole) + BigInt(fraction));
      const cents = thousandths / 10n + (thousandths % 10n >= 5n ? 1n : 0n);
      total += negative ? -cents : cents;
    }
    return Number(total);
  },
};
