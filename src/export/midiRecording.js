import { BIG_BAND_PARTS, DRUM_CHANNEL } from '../config/bigBand.js';

/**
 * Records what MidiRenderer sends during a performance and writes it as a
 * Standard MIDI File (format 0), so a conducted take of the big band can be
 * kept, shared, or opened in any DAW.
 *
 * The file is meant to play right anywhere: each channel gets its General
 * MIDI instrument at the start, and the Studio Horns keyswitches (notes below
 * the part's range, only meaningful to Logic's template) are left out.
 * Time is real time: the file runs at a fixed 120 BPM with
 * TICKS_PER_SECOND ticks per second, whatever tempo the conductor took.
 */

export const PPQ = 480;
export const TICKS_PER_SECOND = PPQ * 2; // 120 BPM

/** GM instrument (0-based) of each part, for players without the Logic template. */
const GM_PROGRAM_BY_PART = {
  alto1: 65, alto2: 65, tenor1: 66, tenor2: 66, bari: 67,
  trumpet1: 56, trumpet2: 56, trumpet3: 56, trumpet4: 56,
  trombone1: 57, trombone2: 57, trombone3: 57, bassTrombone: 57,
  piano: 0, bass: 32,
};

const NOTE_OFF = 0x80;
const NOTE_ON = 0x90;
const CONTROL_CHANGE = 0xb0;
const PROGRAM_CHANGE = 0xc0;

const vlq = (value) => {
  const bytes = [value & 0x7f];
  for (let rest = value >> 7; rest > 0; rest >>= 7) bytes.unshift((rest & 0x7f) | 0x80);
  return bytes;
};
const u32 = (value) => [(value >>> 24) & 255, (value >>> 16) & 255, (value >>> 8) & 255, value & 255];
const ascii = (text) => [...text].map((char) => char.charCodeAt(0));
const utf8 = (text) => [...new TextEncoder().encode(text)];

/**
 * @param {{ startedAt: number, parts?: object[], title?: string }} options
 *   `startedAt` is when recording began, on the clock MidiRenderer schedules with (seconds).
 */
export const createMidiRecording = ({ startedAt, parts = BIG_BAND_PARTS, title = '模拟指挥' }) => {
  const ranges = new Map(parts.filter(({ channel }) => channel !== DRUM_CHANNEL).map(({ channel, range }) => [channel - 1, range]));
  const events = [];

  /** One message as sent to the MIDI port, with the time it is meant to sound (seconds). */
  const add = (bytes, time) => {
    const status = bytes[0] & 0xf0;
    const channel = bytes[0] & 0x0f;
    if (status === NOTE_ON || status === NOTE_OFF) {
      const range = ranges.get(channel);
      if (range && (bytes[1] < range[0] || bytes[1] > range[1])) return; // a keyswitch
    } else if (status !== CONTROL_CHANGE) {
      return;
    }
    events.push({ time, bytes: [...bytes], order: events.length });
  };

  /** The take up to `endedAt` as SMF bytes; notes still sounding then are ended there. */
  const toFile = (endedAt) => {
    const tick = (time) => Math.max(0, Math.round((time - startedAt) * TICKS_PER_SECOND));
    const endTick = tick(endedAt);
    const kept = events
      .filter(({ time }) => time <= endedAt)
      .map((event) => ({ ...event, tick: tick(event.time) }))
      // Note-offs before note-ons at the same tick, so a repeated note is not cut short.
      .sort((a, b) => a.tick - b.tick || Number((b.bytes[0] & 0xf0) === NOTE_OFF) - Number((a.bytes[0] & 0xf0) === NOTE_OFF) || a.order - b.order);

    const sounding = new Map();
    kept.forEach(({ bytes }) => {
      const status = bytes[0] & 0xf0;
      const key = `${bytes[0] & 0x0f}:${bytes[1]}`;
      if (status === NOTE_ON && bytes[2] > 0) sounding.set(key, (sounding.get(key) ?? 0) + 1);
      else if (status === NOTE_OFF || status === NOTE_ON) sounding.set(key, Math.max(0, (sounding.get(key) ?? 0) - 1));
    });
    const closing = [...sounding].flatMap(([key, count]) => {
      const [channel, note] = key.split(':').map(Number);
      return Array.from({ length: count }, () => ({ tick: endTick, bytes: [NOTE_OFF | channel, note, 0] }));
    });

    const setup = [...new Set(parts.map(({ channel }) => channel))].sort((a, b) => a - b).flatMap((channel) => {
      const part = parts.find((item) => item.channel === channel);
      const program = channel === DRUM_CHANNEL ? 0 : GM_PROGRAM_BY_PART[part.id] ?? 0;
      return [[PROGRAM_CHANGE | (channel - 1), program], [CONTROL_CHANGE | (channel - 1), 7, 100]].map((bytes) => ({ tick: 0, bytes }));
    });

    const body = [
      0, 0xff, 0x03, ...vlq(utf8(title).length), ...utf8(title),
      0, 0xff, 0x51, 3, 0x07, 0xa1, 0x20, // 500000 µs per quarter note: 120 BPM
    ];
    let previous = 0;
    [...setup, ...kept, ...closing].forEach(({ tick: at, bytes }) => {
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
