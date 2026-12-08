import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { LOOP_SECONDS, PROJECT } from '../src/config/project.js';
import { wrapTime } from '../src/lib/math.js';
import { Scheduler } from '../src/scheduler/Scheduler.js';
import { bbtToSeconds, loopSeconds, nextBoundary, secondsToBBT } from '../src/transport/musicalTime.js';
import { Transport } from '../src/transport/Transport.js';

const close = (actual, expected, epsilon = 1e-9, message) =>
  assert.ok(Math.abs(actual - expected) < epsilon, message ?? `${actual} !≈ ${expected}`);

describe('musical time', () => {
  it('derives the loop length from the grid (8 bars of 4/4 at 90 BPM)', () => {
    close(loopSeconds(PROJECT), 21.333333333);
    close(LOOP_SECONDS, 32 * (60 / 90));
  });

  it('converts between seconds and bar:beat:tick', () => {
    assert.deepEqual(secondsToBBT(0, PROJECT), { bar: 1, beat: 1, tick: 0 });
    assert.deepEqual(secondsToBBT(60 / 90, PROJECT), { bar: 1, beat: 2, tick: 0 });
    assert.deepEqual(secondsToBBT(4 * (60 / 90) + 30 / 90, PROJECT), { bar: 2, beat: 1, tick: 240 });
    for (const bbt of [{ bar: 3, beat: 2, tick: 120 }, { bar: 8, beat: 4, tick: 479 }]) {
      assert.deepEqual(secondsToBBT(bbtToSeconds(bbt, PROJECT), PROJECT), bbt);
    }
  });

  it('finds the next beat/bar boundary strictly after a position', () => {
    const beat = 60 / 90;
    close(nextBoundary(0, 'beat', PROJECT), beat);
    close(nextBoundary(beat, 'beat', PROJECT), 2 * beat);
    close(nextBoundary(beat * 1.5, 'bar', PROJECT), 4 * beat);
    close(nextBoundary(LOOP_SECONDS - 0.01, 'bar', PROJECT), LOOP_SECONDS);
    assert.equal(nextBoundary(1.234, 'now', PROJECT), 1.234);
  });
});

describe('Transport', () => {
  it('anchors to the scheduled audio start so later joins line up (regression)', () => {
    const transport = new Transport(PROJECT, LOOP_SECONDS);
    const now = 10;
    const lead = 0.03;
    const audioOffset = transport.start(now, now + lead);

    // Audio track A plays `audioOffset` at `now + lead`. A track joining later
    // at context time t is started from transport.positionAt(t). Both must
    // agree at any time: audio position(t) = audioOffset + (t - start) * tempo.
    const joinNow = 12.5;
    const joinAt = joinNow + 0.02;
    const joinOffset = transport.positionAt(joinAt, joinNow);
    const trackAPositionAtJoin = wrapTime(audioOffset + (joinAt - (now + lead)), LOOP_SECONDS);
    close(joinOffset, trackAPositionAtJoin, 1e-9, 'joined track is out of phase with the running track');
  });

  it('plays the start position exactly at the scheduled time (keeps the downbeat)', () => {
    const transport = new Transport(PROJECT, LOOP_SECONDS);
    assert.equal(transport.start(10, 10.03), 0);
    assert.equal(transport.advance(10.03), 0);
    close(transport.advance(11.03), 1);
  });

  it('integrates tempo changes piecewise without jumps', () => {
    const transport = new Transport(PROJECT, LOOP_SECONDS);
    transport.start(0, 0);
    transport.advance(2);
    close(transport.position, 2);
    transport.setTempo(1.5, 4); // 2 more seconds at 1x, then 1.5x
    close(transport.position, 4);
    close(transport.advance(6), 7);
    close(transport.absolute, 7);
  });

  it('aligns joins and scheduled beats with a tempo ramp, including an interrupted ramp', () => {
    const transport = new Transport(PROJECT, LOOP_SECONDS);
    transport.start(0, 0);
    transport.setTempo(1.4, 2, 0.1);
    close(transport.tempoAt(2.05), 1.2);
    close(transport.positionAt(2.05, 2), 2.053828125);
    close(transport.timeOfAbsolute(2.053828125, 2), 2.05);
    transport.setTempo(0.8, 2.05, 0.1);
    close(transport.tempoAt(2.1), 1);
    close(transport.positionAt(2.15, 2.05), 2.153828125);
    close(transport.timeOfAbsolute(2.153828125, 2.05), 2.15);
  });

  it('eases into and out of a tempo change without losing its timing', () => {
    const transport = new Transport(PROJECT, LOOP_SECONDS);
    transport.start(0, 0);
    transport.setTempo(1.4, 2, 0.32);
    close(transport.tempoAt(2.08), 1.0625);
    close(transport.tempoAt(2.24), 1.3375);
    for (const time of [2.03, 2.08, 2.17, 2.29, 2.4]) {
      const position = transport.positionAt(time, 2);
      close(transport.timeOfAbsolute(position, 2), time);
    }
  });

  it('wraps at the loop length while absolute keeps counting', () => {
    const transport = new Transport(PROJECT, LOOP_SECONDS);
    transport.start(0, 0);
    transport.advance(LOOP_SECONDS + 1);
    close(transport.position, 1);
    close(transport.absolute, LOOP_SECONDS + 1);
  });

  it('stop keeps the position; stop(reset) rewinds; restart continues', () => {
    const transport = new Transport(PROJECT, LOOP_SECONDS);
    transport.start(0, 0);
    close(transport.stop(5), 5);
    close(transport.start(100, 100.03), 5);
    assert.equal(transport.stop(101, true), 0);
  });
});

/** Fake clock + manual timer so the scheduler is tested deterministically. */
const createHarness = () => {
  let now = 0;
  const transport = new Transport(PROJECT, LOOP_SECONDS);
  const dispatched = [];
  const timers = { set: () => 1, clear: () => {} };
  const scheduler = new Scheduler({
    transport,
    project: PROJECT,
    now: () => now,
    dispatch: (intent, when) => dispatched.push({ id: intent.id, when, at: now }),
    timers,
  });
  return {
    transport,
    scheduler,
    dispatched,
    setNow: (value) => {
      now = value;
    },
    runUntil: (end, step = 0.025) => {
      while (now < end) {
        now = Math.min(end, now + step);
        scheduler.tick();
      }
    },
  };
};

describe('Scheduler', () => {
  const bar = 4 * (60 / 90);

  it('dispatches immediately for quantize "now" or when stopped', () => {
    const h = createHarness();
    h.scheduler.enqueue({ id: 'stopped', quantize: 'bar' });
    h.transport.start(0, 0);
    h.setNow(1);
    h.scheduler.enqueue({ id: 'now', quantize: 'now' });
    assert.deepEqual(h.dispatched.map((d) => d.id), ['stopped', 'now']);
  });

  it('dispatches a bar-quantized intent ahead of time with the exact bar-line time', () => {
    const h = createHarness();
    h.transport.start(0, 0);
    h.setNow(1);
    h.scheduler.enqueue({ id: 'cue', quantize: 'bar' });
    h.runUntil(bar + 1);
    assert.equal(h.dispatched.length, 1);
    close(h.dispatched[0].when, bar);
    assert.ok(h.dispatched[0].at < bar && h.dispatched[0].at >= bar - 0.1 - 1e-9);
  });

  it('accounts for tempo changes while waiting', () => {
    const h = createHarness();
    h.transport.start(0, 0);
    h.setNow(0.5);
    h.scheduler.enqueue({ id: 'cue', quantize: 'bar' }); // target: score position `bar`
    h.setNow(1);
    h.transport.setTempo(2, 1); // remaining (bar - 1) score seconds now take half as long
    h.runUntil(5);
    close(h.dispatched[0].when, 1 + (bar - 1) / 2);
  });

  it('targets the bar line after the loop wrap', () => {
    const h = createHarness();
    h.transport.start(0, 0);
    h.setNow(LOOP_SECONDS - 0.5);
    h.scheduler.enqueue({ id: 'wrap', quantize: 'bar' });
    h.runUntil(LOOP_SECONDS + 1);
    close(h.dispatched[0].when, LOOP_SECONDS);
  });

  it('dispatches overdue intents immediately after a stalled timer', () => {
    const h = createHarness();
    h.transport.start(0, 0);
    h.setNow(0.1);
    h.scheduler.enqueue({ id: 'late', quantize: 'beat' });
    h.setNow(5); // timer starved for seconds (e.g. background tab)
    h.scheduler.tick();
    assert.equal(h.dispatched.length, 1);
    assert.equal(h.dispatched[0].when, 5);
  });

  it('flushes pending intents unquantized when the transport stops', () => {
    const h = createHarness();
    h.transport.start(0, 0);
    h.setNow(0.1);
    h.scheduler.enqueue({ id: 'pending', quantize: 'bar' });
    h.transport.stop(0.2);
    h.setNow(0.2);
    h.scheduler.tick();
    assert.deepEqual(h.dispatched.map((d) => [d.id, d.when]), [['pending', 0.2]]);
    assert.equal(h.scheduler.pendingCount(), 0);
  });
});
