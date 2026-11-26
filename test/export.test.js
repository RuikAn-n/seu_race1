import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { PPQ, TICKS_PER_SECOND, createMidiRecording } from '../src/export/midiRecording.js';
import { encodeWav } from '../src/export/wav.js';

/** Reads a format 0 SMF back into { format, tracks, division, events: [{ tick, bytes }] }. */
const readSmf = (bytes) => {
  const text = (at) => String.fromCharCode(...bytes.subarray(at, at + 4));
  const u32 = (at) => ((bytes[at] << 24) | (bytes[at + 1] << 16) | (bytes[at + 2] << 8) | bytes[at + 3]) >>> 0;
  assert.equal(text(0), 'MThd');
  const format = (bytes[8] << 8) | bytes[9];
  const tracks = (bytes[10] << 8) | bytes[11];
  const division = (bytes[12] << 8) | bytes[13];
  assert.equal(text(14), 'MTrk');
  const end = 22 + u32(18);
  assert.equal(end, bytes.length);
  const events = [];
  let at = 22;
  let tick = 0;
  while (at < end) {
    let delta = 0;
    for (;;) {
      const byte = bytes[at++];
      delta = (delta << 7) | (byte & 0x7f);
      if (!(byte & 0x80)) break;
    }
    tick += delta;
    const status = bytes[at];
    if (status === 0xff) {
      const type = bytes[at + 1];
      const length = bytes[at + 2];
      events.push({ tick, meta: type, data: [...bytes.subarray(at + 3, at + 3 + length)] });
      at += 3 + length;
    } else {
      const size = (status & 0xf0) === 0xc0 || (status & 0xf0) === 0xd0 ? 2 : 3;
      events.push({ tick, bytes: [...bytes.subarray(at, at + size)] });
      at += size;
    }
  }
  return { format, tracks, division, events };
};

describe('export: WAV', () => {
  it('writes a 16-bit PCM header and the samples, clipping overs', () => {
    const wav = encodeWav({ sampleRate: 48000, channels: [Float32Array.from([0, 0.5, 2]), Float32Array.from([-0.5, -2, 0])] });
    const view = new DataView(wav.buffer);
    assert.equal(String.fromCharCode(...wav.subarray(0, 4)), 'RIFF');
    assert.equal(String.fromCharCode(...wav.subarray(8, 16)), 'WAVEfmt ');
    assert.equal(view.getUint16(22, true), 2);
    assert.equal(view.getUint32(24, true), 48000);
    assert.equal(view.getUint16(34, true), 16);
    assert.equal(view.getUint32(40, true), 3 * 2 * 2);
    assert.equal(wav.length, 44 + 12);
    assert.deepEqual([0, 1, 2, 3, 4, 5].map((i) => view.getInt16(44 + i * 2, true)), [0, -16383, 16384, -32767, 32767, 0]);
  });
});

describe('export: MIDI recording', () => {
  it('writes a format 0 file at 120 BPM that times events in real seconds from the start of the take', () => {
    const take = createMidiRecording({ startedAt: 10 });
    take.add([0x90, 60, 100], 11);
    take.add([0x80, 60, 0], 11.5);
    take.add([0x99, 36, 90], 12);
    const smf = readSmf(take.toFile(13));
    assert.equal(smf.format, 0);
    assert.equal(smf.tracks, 1);
    assert.equal(smf.division, PPQ);
    assert.deepEqual(smf.events.find(({ meta }) => meta === 0x51).data, [0x07, 0xa1, 0x20]);
    const notes = smf.events.filter(({ bytes }) => bytes && (bytes[0] & 0xe0) === 0x80);
    assert.deepEqual(notes.map(({ tick, bytes }) => [tick, ...bytes]), [
      [TICKS_PER_SECOND, 0x90, 60, 100],
      [1.5 * TICKS_PER_SECOND, 0x80, 60, 0],
      [2 * TICKS_PER_SECOND, 0x99, 36, 90],
      [3 * TICKS_PER_SECOND, 0x89, 36, 0], // still sounding when the take stopped
    ]);
    assert.equal(smf.events.at(-1).meta, 0x2f);
    assert.equal(smf.events.at(-1).tick, 3 * TICKS_PER_SECOND);
  });

  it('keeps every message as sent to Logic, keyswitches included, and adds nothing', () => {
    const take = createMidiRecording({ startedAt: 0 });
    take.add([0x90, 24, 80], 0.1); // Studio Horns keyswitch
    take.add([0x80, 24, 0], 0.15);
    take.add([0xb0, 11, 90], 0.2); // expression
    take.add([0xc0, 10], 0.3);
    take.add([0xf0, 0x7e, 0xf7], 0.4); // not a channel message
    take.add([0x90, 64, 90], 5); // after the end
    const smf = readSmf(take.toFile(1));
    const sent = smf.events.filter(({ bytes }) => bytes).map(({ tick, bytes }) => [tick, ...bytes]);
    assert.deepEqual(sent, [
      [Math.round(0.1 * TICKS_PER_SECOND), 0x90, 24, 80],
      [Math.round(0.15 * TICKS_PER_SECOND), 0x80, 24, 0],
      [Math.round(0.2 * TICKS_PER_SECOND), 0xb0, 11, 90],
      [Math.round(0.3 * TICKS_PER_SECOND), 0xc0, 10],
    ]);
  });

  it('stops keeping messages at the time limit and says so once', () => {
    let limits = 0;
    const take = createMidiRecording({ startedAt: 0, maxSeconds: 2, onLimit: () => { limits += 1; } });
    take.add([0x90, 60, 100], 1);
    take.add([0x90, 62, 100], 3);
    take.add([0x90, 64, 100], 4);
    assert.equal(limits, 1);
    assert.equal(take.count, 1);
    const smf = readSmf(take.toFile(10));
    assert.equal(smf.events.at(-1).tick, 2 * TICKS_PER_SECOND);
    const offs = smf.events.filter(({ bytes }) => bytes && (bytes[0] & 0xf0) === 0x80);
    assert.deepEqual(offs.map(({ tick, bytes }) => [tick, bytes[1]]), [[2 * TICKS_PER_SECOND, 60]]);
  });

  it('ends the notes still sounding when the take stops', () => {
    const take = createMidiRecording({ startedAt: 0 });
    take.add([0x90, 60, 100], 0.5);
    take.add([0x90, 62, 100], 0.5);
    take.add([0x80, 62, 0], 0.7);
    const smf = readSmf(take.toFile(2));
    const offs = smf.events.filter(({ bytes }) => bytes && (bytes[0] & 0xf0) === 0x80);
    assert.deepEqual(offs.map(({ tick, bytes }) => [tick, bytes[1]]), [[Math.round(0.7 * TICKS_PER_SECOND), 62], [2 * TICKS_PER_SECOND, 60]]);
  });
});
