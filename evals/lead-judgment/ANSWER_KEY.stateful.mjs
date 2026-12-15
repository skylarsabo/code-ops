export const historyReference = {
  reservations(trace) {
    const accepted = [];
    let free = 7;
    for (const item of trace.split(' ')) {
      const [time, key, delta] = item.split('/');
      if (accepted.some(row => row.key === key && +time - row.time < 5)) continue;
      const after = free + Number(delta);
      if (after >= 0 && after <= 7) {
        accepted.push({ key, time: Number(time) });
        free = after;
      }
    }
    return free;
  },
  pageCache(trace) {
    let cache = [];
    let misses = 0;
    for (const [tick, key] of [...trace].entries()) {
      cache = cache.filter(page => tick - page.loaded < 6);
      const found = cache.find(page => page.key === key);
      if (!found) misses++;
      cache = [found ?? { key, loaded: tick }, ...cache.filter(page => page !== found)].slice(0, 3);
    }
    return trace.length - misses;
  },
  fairQueue(trace) {
    const jobs = [];
    let last = 'b';
    let served = 0;
    for (const arrivals of trace.split(' ')) {
      if (arrivals !== '-') jobs.push(...arrivals);
      if (!jobs.length) continue;
      const alternate = jobs.findIndex(key => key !== last);
      last = jobs.splice(Math.max(alternate, 0), 1)[0];
      if (last === 'b') served++;
    }
    return served;
  },
};
