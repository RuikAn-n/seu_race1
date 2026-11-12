export const clamp = (value, min, max) => Math.min(Math.max(value, min), max);

export const lerp = (from, to, amount) => from + (to - from) * amount;

/** Wrap a position into [0, duration). */
export const wrapTime = (value, duration) => {
  const wrapped = value % duration;
  return wrapped < 0 ? wrapped + duration : wrapped;
};

export const formatTime = (seconds) => {
  const safeSeconds = Math.max(0, Math.floor(seconds || 0));
  const minutes = Math.floor(safeSeconds / 60);
  const remainder = String(safeSeconds % 60).padStart(2, '0');
  return `${minutes}:${remainder}`;
};

export const median = (values) => {
  if (!values.length) return NaN;
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
};
