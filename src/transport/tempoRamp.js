const SEGMENTS = 8;

export function createTempoRamp(from, to, start, duration) {
  const points = Array.from({ length: SEGMENTS + 1 }, (_, index) => {
    const progress = index / SEGMENTS;
    // Smoothstep starts and ends with a gentle change in speed.
    const weight = progress * progress * (3 - 2 * progress);
    return { time: start + duration * progress, rate: from + (to - from) * weight };
  });
  return { points, start, end: points.at(-1).time };
}

export function rateAt(ramp, time) {
  const { points } = ramp;
  const next = points.findIndex((point) => point.time > time);
  if (next === -1) return points.at(-1).rate;
  if (next === 0) return points[0].rate;
  const a = points[next - 1];
  const b = points[next];
  return a.rate + (b.rate - a.rate) * (time - a.time) / (b.time - a.time);
}
