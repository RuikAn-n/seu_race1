const NOTE_OFF = 0x80;
const NOTE_ON = 0x90;
const CONTROL_CHANGE = 0xb0;
const CC_EXPRESSION = 11;
const CC_ALL_SOUND_OFF = 120;
const CC_ALL_NOTES_OFF = 123;

/**
 * Turns the MIDI messages MidiRenderer sends into calls on sound sources, the
 * way a hardware sound module would.
 *
 * @param {object} options
 * @param {Map<number, { instrument: { start(event): (time?: number) => void }, range: [number, number] }>} options.channels
 *   pitched instruments by MIDI channel (1-16). Notes outside `range` are
 *   ignored: they are the articulation keyswitches written for Logic's
 *   Studio Horns, which sit below every playing range and must not sound.
 * @param {number} options.drumChannel
 * @param {{ play(note, velocity, time): void, stopAll(time): void }} options.drums
 * @param {(value: number, time: number) => void} [options.onExpression] CC11, 0..127
 */
export const createMidiRouter = ({ channels, drumChannel, drums, onExpression = () => {} }) => {
  /** `${channel}:${note}` -> stop functions of the voices sounding, oldest first */
  const voices = new Map();
  let played = 0;
  let skipped = 0;

  const release = (channel, note, time) => {
    const key = `${channel}:${note}`;
    const stops = voices.get(key);
    if (!stops?.length) return;
    stops.shift()(time);
    if (!stops.length) voices.delete(key);
  };

  const releaseChannel = (channel, time) => {
    const prefix = `${channel}:`;
    [...voices.keys()].filter((key) => key.startsWith(prefix)).forEach((key) => {
      voices.get(key).forEach((stop) => stop(time));
      voices.delete(key);
    });
    if (channel === drumChannel) drums.stopAll(time);
  };

  /** @param {number[]} bytes one MIDI message; @param {number} time AudioContext time */
  const handle = (bytes, time) => {
    const status = bytes[0] & 0xf0;
    const channel = (bytes[0] & 0x0f) + 1;
    const [, data1, data2] = bytes;

    if (status === NOTE_ON && data2 > 0) {
      if (channel === drumChannel) {
        drums.play(data1, data2, time);
        played += 1;
        return;
      }
      const target = channels.get(channel);
      if (!target || data1 < target.range[0] || data1 > target.range[1]) {
        skipped += 1;
        return;
      }
      const stop = target.instrument.start({ note: data1, velocity: data2, time });
      const key = `${channel}:${data1}`;
      if (!voices.has(key)) voices.set(key, []);
      voices.get(key).push(stop);
      played += 1;
      return;
    }

    if (status === NOTE_OFF || status === NOTE_ON) {
      if (channel !== drumChannel) release(channel, data1, time);
      return;
    }

    if (status === CONTROL_CHANGE) {
      if (data1 === CC_EXPRESSION) onExpression(data2, time);
      else if (data1 === CC_ALL_NOTES_OFF || data1 === CC_ALL_SOUND_OFF) releaseChannel(channel, time);
    }
  };

  const stats = () => ({
    played,
    skipped,
    sounding: [...voices.values()].reduce((sum, stops) => sum + stops.length, 0),
  });

  return { handle, stats };
};
