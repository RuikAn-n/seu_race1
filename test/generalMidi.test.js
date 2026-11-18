import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { BIG_BAND_PARTS, DRUM_CHANNEL } from '../src/config/bigBand.js';
import { GM_DRUM_KIT, GM_PROGRAM_BY_PART, generalMidiSetup, isGeneralMidiPort } from '../src/config/generalMidi.js';
import { MidiRenderer } from '../src/renderers/MidiRenderer.js';
import { Transport } from '../src/transport/Transport.js';

describe('General MIDI mode: setup', () => {
  it('gives every pitched part a GM program of the right family', () => {
    const family = { saxes: [64, 71], trumpets: [56, 63], trombones: [56, 63], piano: [0, 7], bass: [32, 39] };
    BIG_BAND_PARTS.filter(({ channel }) => channel !== DRUM_CHANNEL).forEach(({ id, sectionId }) => {
      const program = GM_PROGRAM_BY_PART[id];
      const [low, high] = family[sectionId];
      assert.ok(program >= low && program <= high, `${id}: program ${program}`);
    });
  });

  it('sets up all 16 channels, each with a program after its controllers are reset', () => {
    const setup = generalMidiSetup();
    const programs = setup.filter(([status]) => (status & 0xf0) === 0xc0);
    assert.equal(programs.length, 16);
    assert.deepEqual(programs.find(([status]) => (status & 0x0f) === DRUM_CHANNEL - 1), [0xc0 | (DRUM_CHANNEL - 1), GM_DRUM_KIT]);
    programs.forEach(([status]) => {
      const channel = status & 0x0f;
      const reset = setup.findIndex(([s, controller]) => s === (0xb0 | channel) && controller === 121);
      const program = setup.findIndex(([s]) => s === status);
      assert.ok(reset >= 0 && reset < program, `channel ${channel + 1}`);
    });
    setup.flat().forEach((byte) => assert.ok(Number.isInteger(byte) && byte >= 0 && byte <= 255));
  });

  it('recognises GM sound modules by port name, and leaves DAW ports alone', () => {
    ['VirtualMIDISynth #1', 'Microsoft GS Wavetable Synth', 'FluidSynth virtual port (1234)'].forEach((name) => assert.ok(isGeneralMidiPort(name), name));
    ['IAC驱动程序 总线1', 'IAC Driver Bus 1', 'loopMIDI Port', 'Impact GX61'].forEach((name) => assert.ok(!isGeneralMidiPort(name), name));
  });
});

describe('General MIDI mode: MidiRenderer', () => {
  const setup = () => {
    let now = 0;
    const sent = [];
    const transport = new Transport({ bpm: 60, beatsPerBar: 4, loopBars: 1 }, 4);
    const output = { id: 'p', name: 'VirtualMIDISynth #1', state: 'connected', send: (bytes, ms) => sent.push({ bytes, ms }) };
    const renderer = new MidiRenderer({
      sections: [{ id: 'a' }],
      events: [
        { start: 0, duration: 0.5, note: 60, velocity: 100, channel: 1, sectionId: 'a', keyswitch: 24 },
        { start: 1, duration: 0.5, note: 62, velocity: 100, channel: 1, sectionId: 'a', keyswitch: 28 },
      ],
      transport,
      secondsPerBeat: 1,
      loopSeconds: 4,
      timers: { set: () => 1, clear: () => {} },
      clock: () => now,
      requestAccess: async () => ({ outputs: new Map([['p', output]]) }),
    });
    const run = (until) => {
      while (now < until) {
        now = Math.round((now + 0.02) * 1000) / 1000;
        renderer.pump();
      }
    };
    const ons = () => sent.filter(({ bytes }) => (bytes[0] & 0xf0) === 0x90);
    return { renderer, transport, sent, run, ons };
  };

  it('sends the setup when it gets ready, and leaves the keyswitches out', async () => {
    const h = setup();
    await h.renderer.connect();
    h.renderer.setGeneralMidi([[0xc0, 65]]);
    await h.renderer.ready();
    assert.ok(h.sent.some(({ bytes }) => bytes[0] === 0xc0 && bytes[1] === 65));
    h.transport.start(0, 0);
    h.renderer.start('a', 0, 0);
    h.run(1.5);
    assert.deepEqual(h.ons().map(({ bytes }) => bytes[1]), [60, 62]);
  });

  it('without GM mode the keyswitches still go out ahead of their notes, for Logic', async () => {
    const h = setup();
    await h.renderer.connect();
    await h.renderer.ready();
    h.transport.start(0, 0);
    h.renderer.start('a', 0, 0);
    h.run(1.5);
    assert.deepEqual(h.ons().map(({ bytes }) => bytes[1]), [24, 60, 28, 62]);
  });

  it('sends every note early by the output latency, so it sounds on the beat', async () => {
    const h = setup();
    await h.renderer.connect();
    h.renderer.setGeneralMidi([]);
    h.renderer.setOutputLatency(0.2);
    h.transport.start(0, 0.5);
    h.renderer.start('a', 0, 0.5);
    h.run(1.6);
    const [first, second] = h.ons();
    assert.ok(Math.abs(first.ms - 300) < 1e-6, `first note sent at ${first.ms} ms`);
    assert.ok(Math.abs(second.ms - 1300) < 1e-6, `second note sent at ${second.ms} ms`);
  });
});
