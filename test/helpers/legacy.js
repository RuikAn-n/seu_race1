/**
 * Verbatim port of the gesture maths from the original App.jsx detectFrame()
 * (commit 8f9b260), used as an oracle: the refactored feature extractor +
 * DEFAULT_PRESET rules must produce identical tempo/volume sequences.
 */

const clamp = (value, min, max) => Math.min(Math.max(value, min), max);
const lerp = (from, to, amount) => from + (to - from) * amount;

export const createLegacyConductor = () => {
  const state = { tempo: 1, volume: 0.72, motion: 0, previousRightWrist: null };

  const updateTempo = (next) => {
    state.tempo = clamp(next, 0.72, 1.62);
  };
  const updateVolume = (next) => {
    state.volume = clamp(next, 0.05, 1);
  };

  const step = ({ timestamp, hands }) => {
    const rightHand = hands.find((hand) => hand.side === 'right');
    const leftHand = hands.find((hand) => hand.side === 'left');

    if (rightHand) {
      const wrist = rightHand.landmarks[0];
      const previousWrist = state.previousRightWrist;
      if (previousWrist) {
        const elapsedSeconds = Math.max((timestamp - previousWrist.time) / 1000, 0.016);
        const movementPerSecond = Math.abs(wrist.y - previousWrist.y) / elapsedSeconds;
        state.motion = lerp(state.motion, movementPerSecond, 0.18);
      }
      state.previousRightWrist = { time: timestamp, y: wrist.y };

      const normalizedMotion = clamp(state.motion / 0.72, 0, 1);
      const nextTempo = normalizedMotion > 0.055 ? 0.78 + normalizedMotion * 0.84 : 1;
      updateTempo(lerp(state.tempo, nextTempo, 0.18));
    } else {
      state.previousRightWrist = null;
      state.motion = lerp(state.motion, 0, 0.08);
      updateTempo(lerp(state.tempo, 1, 0.08));
    }

    if (leftHand) {
      const wrist = leftHand.landmarks[0];
      const palmBase = leftHand.landmarks[9];
      const palmY = (wrist.y + palmBase.y) / 2;
      const nextHeight = clamp(1.08 - palmY, 0.08, 1);
      updateVolume(lerp(state.volume, nextHeight, 0.16));
    }

    return { tempo: state.tempo, volume: state.volume };
  };

  return { step };
};
