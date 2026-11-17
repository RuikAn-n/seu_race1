import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { BIG_BAND_PARTS, DRUM_CHANNEL } from '../src/config/bigBand.js';
import { PATCH_BY_PART, PATCH_MIX, patchRanges } from '../src/config/sampler.js';
import { createMidiRouter } from '../src/renderers/sampler/midiRouter.js';
import { BAND_EVENTS } from '../src/score/bigBandScore.js';

const fakeInstrument = () => {
  const log = [];
  return {
    log,
    start(event) {
      log.push({ type: 'start', ...event });
      return (time) => log.push({ type: 'stop', note: event.note, time });
    },
  };
};

const setup = () => {
  const sax = fakeInstrument();
  const piano = fakeInstrument();
  const hits = [];
  const damped = [];
  const expression = [];
  const router = createMidiRouter({
    channels: new Map([[1, { instrument: sax, range: [56, 80] }], [15, { instrument: piano, range: [36, 96] }]]),
    drumChannel: DRUM_CHANNEL,
    drums: { play: (note, velocity, time) => hits.push({ note, velocity, time }), stopAll: (time) => damped.push(time) },
    onExpression: (value, time) => expression.push({ value, time }),
  });
  return { router, sax, piano, hits, damped, expression };
};

describe('built-in sampler: patches', () => {
  it('every pitched part has a patch with a mix; only the drums are synthesised', () => {
    BIG_BAND_PARTS.forEach(({ id, channel }) => {
      if (channel === DRUM_CHANNEL) {
        assert.equal(PATCH_BY_PART[id], undefined, id);
        return;
      }
      assert.ok(PATCH_BY_PART[id], `${id} has no patch`);
      assert.ok(PATCH_MIX[PATCH_BY_PART[id]], `${PATCH_BY_PART[id]} has no mix`);
    });
  });

  it('the samples kept cover every part range', () => {
    const ranges = patchRanges();
    BIG_BAND_PARTS.filter(({ id }) => PATCH_BY_PART[id]).forEach(({ id, range }) => {
      const [low, high] = ranges[PATCH_BY_PART[id]];
      assert.ok(low <= range[0] && high >= range[1], `${id} ${range} outside ${low}-${high}`);
    });
  });

  it('every keyswitch the score sends lies below its part, so the sampler can drop it by range', () => {
    const byChannel = new Map(BIG_BAND_PARTS.map((part) => [part.channel, part]));
    const switches = BAND_EVENTS.filter((event) => event.keyswitch != null);
    assert.ok(switches.length > 0);
    switches.forEach(({ channel, keyswitch }) => {
      assert.ok(keyswitch < byChannel.get(channel).range[0], `keyswitch ${keyswitch} on channel ${channel}`);
    });
  });
});

describe('built-in sampler: MIDI router', () => {
  it('plays a note on its channel at the given time and releases it on note off', () => {
    const h = setup();
    h.router.handle([0x90, 60, 100], 1.5);
    h.router.handle([0x80, 60, 0], 2);
    assert.deepEqual(h.sax.log, [
      { type: 'start', note: 60, velocity: 100, time: 1.5 },
      { type: 'stop', note: 60, time: 2 },
    ]);
    assert.equal(h.router.stats().sounding, 0);
  });

  it('treats note on with velocity 0 as note off', () => {
    const h = setup();
    h.router.handle([0x9e, 50, 90], 0);
    h.router.handle([0x9e, 50, 0], 0.5);
    assert.deepEqual(h.piano.log.map(({ type }) => type), ['start', 'stop']);
  });

  it('drops the articulation keyswitches below the playing range', () => {
    const h = setup();
    [24, 26, 28, 29, 33].forEach((note) => h.router.handle([0x90, note, 80], 0));
    assert.equal(h.sax.log.length, 0);
    assert.equal(h.router.stats().skipped, 5);
  });

  it('releases repeated notes on one key oldest first', () => {
    const h = setup();
    h.router.handle([0x90, 64, 80], 0);
    h.router.handle([0x90, 64, 90], 0.25);
    h.router.handle([0x80, 64, 0], 0.5);
    h.router.handle([0x80, 64, 0], 0.75);
    assert.deepEqual(h.sax.log.filter(({ type }) => type === 'stop').map(({ time }) => time), [0.5, 0.75]);
  });

  it('sends channel 10 to the drum kit', () => {
    const h = setup();
    h.router.handle([0x99, 51, 70], 3);
    h.router.handle([0x89, 51, 0], 3.2);
    assert.deepEqual(h.hits, [{ note: 51, velocity: 70, time: 3 }]);
    assert.equal(h.sax.log.length + h.piano.log.length, 0);
  });

  it('passes expression (CC11) on and silences a channel on all notes off (CC123)', () => {
    const h = setup();
    h.router.handle([0xb0, 11, 100], 1);
    assert.deepEqual(h.expression, [{ value: 100, time: 1 }]);
    h.router.handle([0x90, 60, 100], 1);
    h.router.handle([0x90, 67, 100], 1);
    h.router.handle([0xb0, 123, 0], 2);
    h.router.handle([0xb9, 123, 0], 2);
    assert.deepEqual(h.sax.log.filter(({ type }) => type === 'stop').map(({ note }) => note).sort(), [60, 67]);
    assert.deepEqual(h.damped, [2]);
    assert.equal(h.router.stats().sounding, 0);
  });

  it('ignores channels with no instrument', () => {
    const h = setup();
    h.router.handle([0x93, 60, 100], 0);
    assert.equal(h.router.stats().played, 0);
  });
});
