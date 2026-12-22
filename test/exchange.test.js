import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { BIG_BAND_PARTS, BIG_BAND_SECTIONS } from '../src/config/bigBand.js';
import { BAND_EVENTS, CHORUS_BEATS, SWING } from '../src/score/bigBandScore.js';
import { SCENES } from '../src/score/form.js';
import { CADENZAS, soloPitches } from '../src/score/cadenzas.js';
import { cueFigure, afterFigure, soloReply } from '../src/score/responses.js';
import { performanceControls } from '../src/score/dynamics.js';
import { liveMix, scoreCurve, volumeLane } from '../src/score/mix.js';

const starts = Array.from({ length: CHORUS_BEATS * 2 }, (_, i) =>
  CHORUS_BEATS + Math.floor(i / 2) + (i % 2 ? SWING : 0));

function verify(notes, parts, beat) {
  assert.equal(notes[0].start, beat);
  const controls = performanceControls(notes);
  assert.ok(controls.some((cc) => cc.controller === 11));
  for (const note of notes) {
    const part = parts.find((item) => item.id === note.part);
    assert.equal(part.channel, note.channel);
    assert.ok(note.note >= part.range[0] && note.note <= part.range[1]);
    assert.ok(note.velocity < 120 && note.duration > 0 && note.duration < 0.6);
    if (note.sectionId === 'saxes') {
      const breath = controls.filter((cc) => cc.channel === note.channel && cc.controller === 2
        && cc.start >= note.start && cc.start < note.start + note.duration);
      assert.equal(breath[0].start, note.start);
      if (note.duration >= 0.25) assert.ok(breath.length >= 2);
    }
  }
}

describe('big band mix', () => {
  it('sets levels even for a resting chair the guest may bring in', () => {
    const lanes = liveMix(BAND_EVENTS);
    const states = new Map();
    for (const point of lanes) {
      if (point.start === 0) states.set([point.variant, point.part, point.controller].join('/'), point.value);
    }
    for (const variant of new Set(BAND_EVENTS.map((note) => note.variant))) {
      for (const part of BIG_BAND_PARTS) {
        const lane = variant + '/' + part.id;
        assert.ok(states.get(lane + '/7') > 0);
        assert.ok(states.get(lane + '/10') > 0);
      }
    }
    assert.ok(states.get('C:1/trumpet1/7') < states.get('A:3/trumpet1/7'));
  });

  it('gives all sixteen chairs independent fader curves, balance and phrase dynamics', () => {
    const curves = new Set();
    for (const part of BIG_BAND_PARTS) {
      const { points, pan } = scoreCurve(part);
      assert.equal(points.length, 51);
      assert.equal(points[0][0], 0);
      assert.equal(points.at(-1)[0], 128);
      assert.ok(points.every(([beat], i) => !i || points[i - 1][0] < beat));
      curves.add(JSON.stringify(points.map(([, db]) => (db - points[0][1]).toFixed(2))));
      for (const variant of [undefined, 'A:2', 'B:3', 'C:1', 'S:1']) {
        const sequence = volumeLane(part, variant);
        assert.equal(sequence[0].controller, 10);
        assert.equal(sequence[0].value, 64 + pan);
        assert.equal(sequence[1].start, 0);
        assert.ok(sequence.every((e) => e.channel === part.channel && e.value > 0 && e.value < 127));
        assert.ok(sequence.slice(1).every((e) => e.controller === 7));
        assert.ok(new Set(sequence.slice(1).map((e) => e.value)).size >= 4);
      }
    }
    assert.equal(curves.size, 16);
  });
});

describe('answers to conducting gestures', () => {
  it('resolves a cue at the loop seam onto the new harmony, including under a soloist', () => {
    for (const scene of ['A', 'B', 'C', 'S']) {
      const make = scene === 'A' || scene === 'B' ? cueFigure : soloReply;
      const pitches = (beat) => make({ scene, sectionId: 'trombones', level: 2, beat }).map((n) => n.note);
      assert.deepEqual(pitches(3 * CHORUS_BEATS - 1e-10), pitches(0));
    }
  });

  for (const { id: scene } of SCENES) {
    it(`plays one, two or three articulated attacks from every swung entrance in ${scene}`, () => {
      for (const { id: sectionId, parts } of BIG_BAND_SECTIONS) {
        for (const beat of starts) {
          for (const level of [1, 2, 3]) {
            const notes = cueFigure({ scene, sectionId, level, beat });
            verify(notes, parts, beat);
            const attacks = notes.filter((n, i) => !i || n.start - notes[i - 1].start > 0.1);
            assert.equal(attacks.length, level);
            const answer = afterFigure(notes);
            assert.ok(notes.every((n) => n.start + n.duration < answer));
            assert.ok(Math.abs(answer - beat - level / 2) <= 0.121);
          }
        }
      }
    });
  }
  for (const solo of CADENZAS) {
    const scene = solo.scene.id;
    it(`leaves the ${solo.id} alone and answers under the solo in the other sections`, () => {
      for (const { id: sectionId, parts } of BIG_BAND_SECTIONS) {
        for (const beat of starts) {
          const notes = soloReply({ scene, sectionId, beat, level: 3, source: 'guest' });
          if (sectionId === solo.sectionId) {
            assert.deepEqual(notes, []);
            continue;
          }
          verify(notes, parts, beat);
          assert.ok(notes.length <= 2);
          for (const n of notes) {
            assert.equal(n.respondsTo, solo.sectionId);
            assert.ok(n.velocity <= 60);
            if (sectionId === 'drums') continue;
            const start = n.start - CHORUS_BEATS;
            const line = soloPitches(scene, start, start + n.duration);
            assert.ok(line.every((pitch) => ![1, 13].includes(Math.abs(n.note - pitch))));
          }
        }
      }
    });
  }
});
