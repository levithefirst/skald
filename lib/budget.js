// Time budgets for model calls. They are measured on the monotonic clock: wall-clock time (Date.now) can step
// backwards or forwards (a Sprite's clock is corrected after it wakes), which turned a remaining-budget sum
// negative or huge and left a request hanging. Every budget is also clamped to a floor and a hard ceiling.
const MIN_MS = 1500;
const mono = () => performance.now();
// Non-numbers (NaN, undefined, negative) fall back to `dflt` (or the ceiling) and are then clamped to [min, max].
function clampBudget(ms, { min = MIN_MS, max, dflt } = {}) {
  let n = Number(ms);
  if (!Number.isFinite(n)) n = dflt ?? max;
  return Math.min(max, Math.max(min, n));
}
module.exports = { MIN_MS, mono, clampBudget };
