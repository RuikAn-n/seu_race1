/**
 * Pure helpers for converting between "score seconds" (position inside the
 * piece at its base tempo) and musical time (bar : beat : tick).
 *
 * Score seconds are what the audio buffers are indexed by, so they stay the
 * transport's canonical unit; musical time is derived from them.
 */

export const PPQ = 480;

export const secondsPerBeat = (bpm) => 60 / bpm;

export const loopSeconds = ({ bpm, beatsPerBar, loopBars }) =>
  loopBars * beatsPerBar * secondsPerBeat(bpm);

/** Score seconds -> { bar, beat, tick } (bar and beat are 1-based). */
export const secondsToBBT = (seconds, { bpm, beatsPerBar }) => {
  const totalTicks = Math.floor((seconds / secondsPerBeat(bpm)) * PPQ + 1e-6);
  const ticksPerBar = beatsPerBar * PPQ;
  const bar = Math.floor(totalTicks / ticksPerBar);
  const beat = Math.floor((totalTicks % ticksPerBar) / PPQ);
  const tick = totalTicks % PPQ;
  return { bar: bar + 1, beat: beat + 1, tick };
};

export const bbtToSeconds = ({ bar, beat = 1, tick = 0 }, { bpm, beatsPerBar }) =>
  ((bar - 1) * beatsPerBar + (beat - 1) + tick / PPQ) * secondsPerBeat(bpm);

const unitSeconds = (unit, { bpm, beatsPerBar, phraseBars = 4 }) => {
  switch (unit) {
    case 'beat':
      return secondsPerBeat(bpm);
    case 'bar':
      return secondsPerBeat(bpm) * beatsPerBar;
    case 'phrase':
      return secondsPerBeat(bpm) * beatsPerBar * phraseBars;
    default:
      throw new Error(`Unknown quantize unit: ${unit}`);
  }
};

/**
 * First grid boundary strictly after `seconds` (score time). The result may
 * equal the loop length; callers wrap it if they need a loop position.
 * `unit: 'now'` returns the input unchanged.
 */
export const nextBoundary = (seconds, unit, project) => {
  if (unit === 'now' || !unit) return seconds;
  if (unit === 'swing') {
    const beat = secondsPerBeat(project.bpm);
    const whole = Math.floor(seconds / beat + 1e-9);
    const off = whole + (project.swing ?? 2 / 3);
    return (seconds / beat + 1e-9 < off ? off : whole + 1) * beat;
  }
  const step = unitSeconds(unit, project);
  const index = Math.floor(seconds / step + 1e-9) + 1;
  return index * step;
};
