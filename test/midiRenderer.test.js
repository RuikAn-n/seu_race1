import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { MidiRenderer, pickPort } from '../src/renderers/MidiRenderer.js';
import { Transport } from '../src/transport/Transport.js';

const PROJECT = { bpm: 60, beatsPerBar: 4, loopBars: 1 };
const sections = [{ id: 'a' }, { id: 'b' }];
const events = [
  { start: 0, duration: 0.5, note: 60, velocity: 100, channel: 1, sectionId: 'a' },
  { start: 1, duration: 0.5, note: 62, velocity: 100, channel: 2, sectionId: 'b' },
  { start: 3, duration: 0.9, note: 64, velocity: 100, channel: 1, sectionId: 'a' },
];

const setup = () => {
  let now = 0;
  const sent = [];
  const transport = new Transport(PROJECT, 4);
  const output = { id: 'p', name: 'IAC', state: 'connected', send: (bytes, ms) => sent.push({ bytes, ms }) };
  const renderer = new MidiRenderer({
    sections,
    events,
    transport,
    secondsPerBeat: 1,
    loopSeconds: 4,
    lookAhead: 0.08,
    timers: { set: () => 1, clear: () => {} },
    clock: () => now,
    requestAccess: async () => ({ outputs: new Map([['p', output]]) }),
  });
  const notes = () => sent.filter(({ bytes }) => (bytes[0] & 0xf0) !== 0xb0);
  const run = (until) => {
    while (now < until) {
      now = Math.round((now + 0.02) * 1000) / 1000;
      renderer.pump();
    }
  };
  return { renderer, transport, sent, notes, run, setNow: (value) => { now = value; } };
};

const near = (actual, expected, message) =>
  assert.ok(Math.abs(actual - expected) < 1e-6, message ?? `${actual} !≈ ${expected}`);

describe('MidiRenderer', () => {
  it('sends notes ahead of time at their exact score time, and loops', async () => {
    const h = setup();
    await h.renderer.connect();
    h.transport.start(0, 0);
    h.renderer.start('a', 0, 0);
    h.renderer.start('b', 0, 0);
    h.run(4.5);
    const ons = h.notes().filter(({ bytes }) => (bytes[0] & 0xf0) === 0x90);
    assert.deepEqual(ons.map(({ bytes }) => bytes[1]), [60, 62, 64, 60]);
    [0, 1000, 3000, 4000].forEach((ms, index) => near(ons[index].ms, ms));
    assert.equal(ons[1].bytes[0], 0x91);
  });

  it('keeps the downbeat when started with a lead time', async () => {
    const h = setup();
    await h.renderer.connect();
    h.transport.start(0, 0.03);
    h.renderer.start('a', 0, 0.03);
    h.run(0.2);
    const on = h.notes().find(({ bytes }) => bytes[1] === 60 && (bytes[0] & 0xf0) === 0x90);
    near(on.ms, 30);
  });

  it('sections started one after another all keep the downbeat', async () => {
    const h = setup();
    h.renderer.table.push({ ...h.renderer.table[1], onSeconds: 0, offSeconds: 0.5, note: 65 });
    await h.renderer.connect();
    h.transport.start(0, 0.03);
    h.renderer.start('a', 0, 0.03);
    h.renderer.start('b', 0, 0.03);
    h.run(0.2);
    const ons = h.notes().filter(({ bytes }) => (bytes[0] & 0xf0) === 0x90);
    assert.deepEqual(ons.map(({ bytes }) => bytes[1]).sort(), [60, 65]);
    ons.forEach(({ ms }) => near(ms, 30));
  });

  it('a section joining inside the look-ahead window misses no notes', async () => {
    const h = setup();
    await h.renderer.connect();
    h.transport.start(0, 0);
    h.renderer.start('a', 0, 0);
    h.setNow(0.97);
    h.renderer.pump(); // already looked past beat 1
    h.renderer.start('b', 0, 0.99);
    const on = h.notes().find(({ bytes }) => bytes[1] === 62);
    assert.ok(on);
    near(on.ms, 1000);
  });

  it('a tempo change retimes everything not yet sent, including note-offs', async () => {
    const h = setup();
    await h.renderer.connect();
    h.transport.start(0, 0);
    h.renderer.start('a', 0, 0);
    h.run(1);
    h.transport.setTempo(2, 1);
    h.run(3);
    // Remaining 2 score seconds to beat 3 take 1 s at double tempo.
    const on = h.notes().find(({ bytes }) => bytes[1] === 64 && (bytes[0] & 0xf0) === 0x90);
    near(on.ms, 2000);
    const off = h.notes().find(({ bytes }) => bytes[1] === 64 && (bytes[0] & 0xf0) === 0x80);
    near(off.ms, 2450);
  });

  it('a disabled section stops at the given time; re-enabling joins from that point', async () => {
    const h = setup();
    await h.renderer.connect();
    h.transport.start(0, 0);
    h.renderer.start('a', 0, 0);
    h.run(0.2);
    h.renderer.stop('a', { when: 0.3 });
    const off = h.notes().find(({ bytes }) => (bytes[0] & 0xf0) === 0x80);
    near(off.ms, 300);
    h.renderer.start('b', 0, 2.5); // after beat 1: b must not fire this loop
    h.run(3);
    assert.equal(h.notes().filter(({ bytes }) => bytes[1] === 62).length, 0);
  });

  it('stopAll releases sounding notes and sends all-notes-off on all channels', async () => {
    const h = setup();
    await h.renderer.connect();
    h.transport.start(0, 0);
    h.renderer.start('a', 0, 0);
    h.run(0.2);
    h.transport.stop(0.2);
    h.renderer.stopAll();
    assert.ok(h.notes().some(({ bytes }) => bytes[1] === 60 && (bytes[0] & 0xf0) === 0x80));
    const panic = h.sent.filter(({ bytes }) => bytes[1] === 123);
    assert.equal(panic.length, 16);
    assert.equal(h.renderer.activeTrackIds().length, 0);
  });

  it('volume scales velocity and sends CC11 on every channel', async () => {
    const h = setup();
    await h.renderer.connect();
    h.renderer.setVolume(0.2);
    assert.equal(h.sent.filter(({ bytes }) => bytes[1] === 11).length, 16);
    h.transport.start(0, 0);
    h.renderer.start('a', 0, 0);
    assert.equal(h.notes()[0].bytes[2], Math.round(100 * (0.78 + 0.3 * 0.2)));
  });

  it('prefers an IAC port, including localized names', () => {
    const ports = [{ id: '1', name: 'Impact GX61' }, { id: '2', name: 'IAC驱动程序 总线1' }];
    assert.equal(pickPort(ports).id, '2');
    assert.equal(pickPort([ports[0]]).id, '1');
    assert.equal(pickPort([]), null);
  });

  it('ready() fails without an output', async () => {
    const h = setup();
    await assert.rejects(h.renderer.ready(), /No MIDI output/);
  });

  describe('passages', () => {
    const passages = [
      { start: 0, duration: 3.5, note: 60, velocity: 80, channel: 1, sectionId: 'a', variant: 'soft', keyswitch: 24 },
      { start: 2, duration: 0.5, note: 61, velocity: 80, channel: 1, sectionId: 'a', variant: 'soft', keyswitch: 24 },
      { start: 0, duration: 0.5, note: 72, velocity: 110, channel: 1, sectionId: 'a', variant: 'loud', keyswitch: 28 },
      { start: 2, duration: 0.5, note: 74, velocity: 110, channel: 1, sectionId: 'a', variant: 'loud', keyswitch: 28 },
      { start: 1, duration: 0.5, note: 36, velocity: 90, channel: 10, sectionId: 'b' },
    ];
    const start = async () => {
      const h = setup();
      h.renderer.table = passages.map((event) => ({
        onSeconds: event.start, offSeconds: event.start + event.duration, channel: event.channel - 1,
        note: event.note, velocity: event.velocity, sectionId: event.sectionId, variant: event.variant, keyswitch: event.keyswitch,
      }));
      await h.renderer.connect();
      h.renderer.setVolume(0.7333333);
      h.renderer.setVariant('a', 'soft');
      h.transport.start(0, 0);
      h.renderer.start('a', 0, 0);
      h.renderer.start('b', 0, 0);
      return h;
    };
    const ons = (h) => h.notes().filter(({ bytes }) => (bytes[0] & 0xf0) === 0x90 && bytes[1] >= 34);
    const keys = (h) => h.notes().filter(({ bytes }) => (bytes[0] & 0xf0) === 0x90 && bytes[1] < 34);

    it('plays only the passage a section is set to; untagged events always play', async () => {
      const h = await start();
      h.run(3.5);
      assert.deepEqual(ons(h).map(({ bytes }) => bytes[1]), [60, 36, 61]);
    });

    it('switches passage at the given time and releases what was sounding', async () => {
      const h = await start();
      h.run(1.5);
      h.renderer.setVariant('a', 'loud', 2);
      h.run(4.5);
      assert.deepEqual(ons(h).map(({ bytes }) => bytes[1]), [60, 36, 74, 72]);
      const off = h.notes().find(({ bytes }) => (bytes[0] & 0xf0) === 0x80 && bytes[1] === 60);
      assert.ok(Math.abs(off.ms - 2000) < 0.01, 'the long soft note ends where the loud passage begins');
      near(ons(h)[2].ms, 2000);
    });

    it('a switch inside the look-ahead window still plays the new passage on time', async () => {
      const h = await start();
      h.setNow(1.96);
      h.renderer.pump(); // already committed up to beat 2.04 with the soft passage
      h.renderer.setVariant('a', 'loud', 1.99);
      const loud = ons(h).find(({ bytes }) => bytes[1] === 74);
      assert.ok(loud);
      near(loud.ms, 2000);
    });

    it('a section set to no passage rests but stays in the band', async () => {
      const h = await start();
      h.renderer.setVariant('a', null, 0.5);
      h.run(3.5);
      assert.deepEqual(ons(h).map(({ bytes }) => bytes[1]), [60, 36]);
      assert.deepEqual(h.renderer.activeTrackIds(), ['a', 'b']);
    });

    it('sends the articulation key ahead of a note only when it changes', async () => {
      const h = await start();
      h.run(1.5);
      h.renderer.setVariant('a', 'loud', 2);
      h.run(3);
      assert.deepEqual(keys(h).map(({ bytes }) => bytes[1]), [24, 28]);
      const loud = ons(h).find(({ bytes }) => bytes[1] === 74);
      assert.ok(keys(h)[1].ms < loud.ms && loud.ms - keys(h)[1].ms <= 31);
    });

    it('remembers the passages across a stop, and starts on them', async () => {
      const h = await start();
      h.run(0.5);
      h.renderer.setVariant('a', 'loud', 1);
      h.run(1.5);
      h.transport.stop(1.5, true);
      h.renderer.stopAll();
      h.sent.length = 0;
      h.transport.start(1.5, 1.5);
      h.renderer.start('a', 0, 1.5);
      h.run(2);
      assert.deepEqual(ons(h).map(({ bytes }) => bytes[1]), [72]);
      assert.deepEqual(keys(h).map(({ bytes }) => bytes[1]), [28], 'the key is sent again after a stop');
    });

    it('plays one-shot notes at their place, for sections that are in', async () => {
      const h = await start();
      h.run(0.5);
      h.renderer.scheduleOneShots([
        { at: 1.5, duration: 0.2, channel: 10, note: 49, velocity: 100, sectionId: 'b' },
        { at: 1.5, duration: 0.2, channel: 3, note: 50, velocity: 100, sectionId: 'missing' },
      ]);
      h.run(2);
      const crash = ons(h).find(({ bytes }) => bytes[1] === 49);
      near(crash.ms, 1500);
      assert.equal(crash.bytes[0], 0x99);
      assert.ok(!ons(h).some(({ bytes }) => bytes[1] === 50));
    });
  });
  it('a soloist plays on its own clock, whatever the band tempo, and keeps its own expression', async () => {
    const h = setup();
    await h.renderer.connect();
    h.transport.start(0, 0);
    h.renderer.start('a', 0, 0);
    h.renderer.playSolo([
      { on: 0.5, off: 0.9, channel: 3, note: 72, velocity: 90 },
      { on: 1.5, off: 1.9, channel: 3, note: 74, velocity: 200 },
    ], 3);
    h.run(0.6);
    h.transport.setTempo(1.5, 0.6);
    h.renderer.setVolume(0.2);
    h.run(2);
    const solo = h.sent.filter(({ bytes }) => (bytes[0] & 0x0f) === 2);
    const ons = solo.filter(({ bytes }) => (bytes[0] & 0xf0) === 0x90);
    assert.deepEqual(ons.map(({ bytes }) => [bytes[1], bytes[2]]), [[72, 90], [74, 127]]);
    near(ons[0].ms, 500);
    near(ons[1].ms, 1500);
    const expression = solo.filter(({ bytes }) => bytes[0] === 0xb2 && bytes[1] === 11);
    assert.equal(expression.length, 1, 'the conductor\'s volume does not reach the soloist');
    assert.equal(h.renderer.soloRemaining, 0);
  });

  it('cancelling the soloist silences its channel and gives the expression back', async () => {
    const h = setup();
    await h.renderer.connect();
    h.transport.start(0, 0);
    h.renderer.start('a', 0, 0);
    await h.renderer.ready();
    h.renderer.playSolo([{ on: 2, off: 2.5, channel: 3, note: 72, velocity: 90 }], 3);
    h.run(0.5);
    h.renderer.cancelSolo();
    h.run(3);
    const solo = h.sent.filter(({ bytes }) => (bytes[0] & 0x0f) === 2);
    assert.equal(solo.filter(({ bytes }) => (bytes[0] & 0xf0) === 0x90).length, 0);
    assert.ok(solo.some(({ bytes }) => bytes[0] === 0xb2 && bytes[1] === 123));
    // The conductor's level on ready(), the soloist's, then the conductor's again.
    assert.equal(solo.filter(({ bytes }) => bytes[0] === 0xb2 && bytes[1] === 11).length, 3);
  });
});

describe('MidiRenderer key', () => {
  const ON = 0x90;
  const OFF = 0x80;
  const keyEvents = [
    { start: 0, duration: 3, note: 60, velocity: 100, channel: 1, sectionId: 'a' },
    { start: 2, duration: 0.5, note: 64, velocity: 100, channel: 1, sectionId: 'a' },
    { start: 2, duration: 0.25, note: 36, velocity: 100, channel: 10, sectionId: 'd' },
    { start: 3, duration: 0.5, note: 79, velocity: 100, channel: 2, sectionId: 'b' },
  ];
  const keySetup = () => {
    let now = 0;
    const sent = [];
    const transport = new Transport(PROJECT, 4);
    const output = { id: 'p', name: 'IAC', state: 'connected', send: (bytes, ms) => sent.push({ bytes, ms }) };
    const renderer = new MidiRenderer({
      sections: [{ id: 'a' }, { id: 'b' }, { id: 'd' }],
      events: keyEvents,
      transport,
      secondsPerBeat: 1,
      loopSeconds: 4,
      lookAhead: 0.08,
      timers: { set: () => 1, clear: () => {} },
      clock: () => now,
      requestAccess: async () => ({ outputs: new Map([['p', output]]) }),
      ranges: { 1: [40, 90], 2: [56, 80] },
      unpitched: [10],
    });
    const of = (status) => sent.filter(({ bytes }) => (bytes[0] & 0xf0) === status).map(({ bytes, ms }) => ({ note: bytes[1], ms }));
    const run = (until) => {
      while (now < until) {
        now = Math.round((now + 0.02) * 1000) / 1000;
        renderer.pump();
      }
    };
    const begin = async () => {
      await renderer.connect();
      transport.start(0, 0);
      ['a', 'b', 'd'].forEach((id) => renderer.start(id, 0, 0));
    };
    return { renderer, ons: () => of(ON), offs: () => of(OFF), run, begin };
  };

  it('in the written key nothing moves', async () => {
    const h = keySetup();
    await h.begin();
    h.run(3.9);
    assert.deepEqual(h.ons().map(({ note }) => note), [60, 64, 36, 79]);
  });

  it('a key set before playing moves every pitched note, leaves the drums, and folds what leaves the range', async () => {
    const h = keySetup();
    h.renderer.setTranspose(2);
    await h.begin();
    h.run(3.9);
    // 79 + 2 = 81 is above the part's 80: it is played an octave down.
    assert.deepEqual(h.ons().map(({ note }) => note), [62, 66, 36, 69]);
  });

  it('a change mid-play moves what comes after it and releases what is held over it', async () => {
    const h = keySetup();
    await h.begin();
    h.run(1.5);
    h.renderer.setTranspose(1, 2);
    h.run(3.9);
    assert.deepEqual(h.ons().map(({ note }) => note), [60, 65, 36, 80]);
    const held = h.offs().find(({ note }) => note === 60);
    assert.ok(Math.abs(held.ms - 2000) < 0.01, `released at ${held.ms}`);
  });

  it('a change the look-ahead has already passed takes the old note back and sends the new one on time', async () => {
    const h = keySetup();
    await h.begin();
    h.run(1.96);
    assert.ok(h.ons().some(({ note }) => note === 64), 'the note at 2 s is already on its way');
    h.renderer.setTranspose(1, 2);
    h.run(2.2);
    assert.ok(Math.abs(h.offs().find(({ note }) => note === 64).ms - 2000) < 0.01);
    near(h.ons().find(({ note }) => note === 65).ms, 2000);
    assert.equal(h.ons().filter(({ note }) => note === 36).length, 1, 'the drums are not played twice');
  });

  it('keeps the key across a stop', async () => {
    const h = keySetup();
    await h.begin();
    h.run(0.5);
    h.renderer.setTranspose(1, 1);
    h.run(1.2);
    h.renderer.stopAll();
    assert.equal(h.renderer.semitonesAt(0), 1);
  });
});
