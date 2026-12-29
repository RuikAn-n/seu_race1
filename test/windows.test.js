import { test } from 'node:test';
import assert from 'node:assert/strict';
import { MidiRenderer } from '../src/renderers/MidiRenderer.js';
import { generalMidiSetup } from '../src/config/generalMidi.js';
import { AMPLE_BASS } from '../src/score/ampleBass.js';
import { Transport } from '../src/transport/Transport.js';

test('GM uses independent programs in the current big band channel order', () => {
  const programs = generalMidiSetup().filter(([s]) => (s & 240) === 192);
  assert.deepEqual(
    programs,
    [65, 65, 66, 66, 67, 56, 56, 56, 56, 32, 57, 57, 57, 57, 0, 32].map((p, i) => [192 + i, p]),
  );
  for (const controller of [7, 10, 91])
    assert.equal(generalMidiSetup().filter((m) => m.length === 3 && m[1] === controller).length, 16);
});

const newBand = async (gm) => {
  const live = [],
    tap = [];
  const output = { id: 'v', name: 'VirtualMIDISynth #1', send: (m, t) => live.push([...m, t]) };
  const transport = new Transport({ bpm: 60, beatsPerBar: 4, loopBars: 1 }, 4);
  const renderer = new MidiRenderer({
    sections: [{ id: 'bass' }, { id: 'trumpets' }],
    instruments: { bass: AMPLE_BASS },
    events: [
      { sectionId: 'bass', start: 0, duration: 0.2, channel: 16, note: 38, velocity: 92 },
      { sectionId: 'trumpets', start: 0, duration: 0.2, channel: 6, note: 67, velocity: 88, keyswitch: 24 },
    ],
    loopSeconds: 4,
    secondsPerBeat: 1,
    transport,
    clock: () => 0,
    timers: { set: () => 1, clear: () => {} },
    requestAccess: async () => ({ outputs: new Map([['v', output]]) }),
  });
  await renderer.connect(false);
  assert.equal(renderer.portId, null);
  renderer.selectPort('v', gm, 35);
  await renderer.ready();
  renderer.tap = (m, t) => tap.push([...m, t]);
  transport.start(0, 0.07);
  renderer.start('bass', 0, 0.07);
  renderer.start('trumpets', 0, 0.07);
  renderer.playSolo(
    [
      { channel: 1, on: 0.03, off: 0.04, note: 26, velocity: 80, keyswitch: true },
      { channel: 1, on: 0.07, off: 0.1, note: 63, velocity: 80 },
    ],
    1,
  );
  return { live, tap, renderer };
};
const attacks = (a) => a.filter((m) => (m[0] & 240) === 144);
test('Windows skips horn, solo and bass switches and plays concert bass, adjusting device time only', async () => {
  const { live, tap, renderer } = await newBand(true);
  assert.deepEqual(
    attacks(live).map((m) => m[1]),
    [38, 67, 63],
  );
  assert.equal(attacks(live)[0][3], 35);
  assert.equal(attacks(tap)[0][3], 0.07);
  renderer.setLatency(500);
  assert.equal(renderer.latency, 0.06);
  renderer.setLatency(-10);
  assert.equal(renderer.latency, 0);
  renderer.stopAll();
  assert.equal(live.filter((m) => m[1] === 123).length, 16);
});
test('Logic still triggers its switches and ABU notes and ignores the GM delay', async () => {
  const { live, renderer } = await newBand(false);
  assert.deepEqual(
    attacks(live).map((m) => m[1]),
    [24, 50, 24, 67, 26, 63],
  );
  assert.equal(renderer.latency, 0);
  assert.equal(renderer.recordingSetup().length, 0);
});
test('GM records independent controller state during a performance', async () => {
  const { renderer } = await newBand(true);
  renderer.send([0xb1, 10, 33], 0);
  renderer.send([0xb2, 11, 83], 0);
  const msgs = renderer.recordingSetup();
  assert.deepEqual(
    msgs.findLast((m) => m[0] === 0xb1 && m[1] === 10),
    [0xb1, 10, 33],
  );
  assert.deepEqual(
    msgs.findLast((m) => m[0] === 0xb2 && m[1] === 11),
    [0xb2, 11, 83],
  );
});
