/**
 * Records what MidiRenderer sends during a performance and writes it as a
 * Standard MIDI File (format 0), so a conducted take of the big band can be
 * kept, shared, or dragged back into Logic.
 *
 * The file is a faithful copy of what went to the port: the Studio Horns
 * keyswitches are kept and nothing is added, so played through the Logic
 * template it sounds as the performance did. (A plain GM player will not pick
 * the right instruments and will sound the keyswitches as very low notes.)
 * Time is real time: the file runs at a fixed 120 BPM with
 * TICKS_PER_SECOND ticks per second, whatever tempo the conductor took.
 */

export const PPQ = 480;
export const TICKS_PER_SECOND = PPQ * 2; // 120 BPM

const NOTE_OFF = 0x80;
const NOTE_ON = 0x90;

/** Data bytes after a channel status byte. */
const dataLength = (status) => ((status & 0xf0) === 0xc0 || (status & 0xf0) === 0xd0 ? 1 : 2);

const vlq = (value) => {
  const bytes = [value & 0x7f];
  for (let rest = value >> 7; rest > 0; rest >>= 7) bytes.unshift((rest & 0x7f) | 0x80);
  return bytes;
};
const u32 = (value) => [(value >>> 24) & 255, (value >>> 16) & 255, (value >>> 8) & 255, value & 255];
const ascii = (text) => [...text].map((char) => char.charCodeAt(0));
const utf8 = (text) => [...new TextEncoder().encode(text)];

/**
 * @param {{ startedAt: number, title?: string, maxSeconds?: number, onLimit?: () => void }} options
 *   `startedAt` is when recording began, on the clock MidiRenderer schedules with (seconds).
 *   Messages meant to sound more than `maxSeconds` after it are not kept; `onLimit` is
 *   called the first time one is dropped.
 */
export const createMidiRecording = ({ startedAt, title = '模拟指挥', maxSeconds = Infinity, onLimit }) => {
  const limitAt = startedAt + maxSeconds;
  const events = [];
  let full = false;

  /** One message as sent to the MIDI port, with the time it is meant to sound (seconds). */
  const add = (bytes, time) => {
    const status = bytes[0];
    // Channel messages only: no system messages are sent, and SMF stores SysEx differently.
    if (status < 0x80 || status >= 0xf0 || bytes.length !== 1 + dataLength(status)) return;
    if (time > limitAt) {
      if (!full) onLimit?.();
      full = true;
      return;
    }
    events.push({ time, bytes: [...bytes], order: events.length });
  };

  /** The take up to `endedAt` as SMF bytes; notes still sounding then are ended there. */
  const toFile = (endedAt) => {
    const end = Math.min(endedAt, limitAt);
    const tick = (time) => Math.max(0, Math.round((time - startedAt) * TICKS_PER_SECOND));
    const endTick = tick(end);
    const isOff = ({ bytes }) => (bytes[0] & 0xf0) === NOTE_OFF || ((bytes[0] & 0xf0) === NOTE_ON && bytes[2] === 0);
    const kept = events
      .filter(({ time }) => time <= end)
      .map((event) => ({ ...event, tick: tick(event.time) }))
      // Note-offs before note-ons at the same tick, so a repeated note is not cut short.
      .sort((a, b) => a.tick - b.tick || Number(isOff(b)) - Number(isOff(a)) || a.order - b.order);

    const sounding = new Map();
    kept.forEach((event) => {
      const status = event.bytes[0] & 0xf0;
      if (status !== NOTE_ON && status !== NOTE_OFF) return;
      const key = `${event.bytes[0] & 0x0f}:${event.bytes[1]}`;
      sounding.set(key, Math.max(0, (sounding.get(key) ?? 0) + (isOff(event) ? -1 : 1)));
    });
    const closing = [...sounding].flatMap(([key, count]) => {
      const [channel, note] = key.split(':').map(Number);
      return Array.from({ length: count }, () => ({ tick: endTick, bytes: [NOTE_OFF | channel, note, 0] }));
    });

    const body = [
      0, 0xff, 0x03, ...vlq(utf8(title).length), ...utf8(title),
      0, 0xff, 0x51, 3, 0x07, 0xa1, 0x20, // 500000 µs per quarter note: 120 BPM
    ];
    let previous = 0;
    [...kept, ...closing].forEach(({ tick: at, bytes }) => {
      body.push(...vlq(at - previous), ...bytes);
      previous = at;
    });
    body.push(...vlq(Math.max(0, endTick - previous)), 0xff, 0x2f, 0);

    return Uint8Array.from([
      ...ascii('MThd'), ...u32(6), 0, 0, 0, 1, (PPQ >> 8) & 255, PPQ & 255,
      ...ascii('MTrk'), ...u32(body.length), ...body,
    ]);
  };

  return {
    add,
    toFile,
    get count() {
      return events.length;
    },
  };
};
