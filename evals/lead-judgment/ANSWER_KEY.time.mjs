export const timingReference = {
  batchSlot({ epoch, period, ready, pause }) {
    for (let tick = epoch; ; tick += period) {
      if (tick < ready) continue;
      if (pause && tick >= pause[0] && tick < pause[1]) continue;
      return tick;
    }
  },

  cacheRead({ stored, now, ttl, grace, refreshing }) {
    const staleFrom = stored + ttl;
    const evictAt = staleFrom + grace;
    if (now >= evictAt) return 'miss';
    if (now < staleFrom) return 'fresh';
    return refreshing ? 'stale' : 'miss';
  },

  retryAt({ ended, base, index, cap, hold, deadline }) {
    let wait = base;
    for (let attempt = 0; attempt < index && wait < cap; attempt += 1) {
      wait += wait;
    }
    const backedOff = ended + (wait > cap ? cap : wait);
    const eligibleAt = hold !== null && hold > backedOff ? hold : backedOff;
    return deadline <= eligibleAt ? 'drop' : eligibleAt;
  },
};
