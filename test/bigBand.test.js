import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import { BIG_BAND_PARTS, BIG_BAND_SECTIONS, MAX_LEVEL, SWING_BPM, TIERS, tierFor } from '../src/config/bigBand.js';
import { auditionNotes, BAND_EVENTS, CHORUS_BEATS, chordAt, n, passageEvents, renderArrangement } from '../src/score/bigBandScore.js';
import { CADENZA_SCENES, KEYS, SCENES, isCadenzaScene, keyById, nextKey } from '../src/score/form.js';
import { closeVoicing, parseChord, transposeSymbol, transposeText, voiceLead } from '../src/score/harmony.js';
import { performanceControls } from '../src/score/dynamics.js';
import { logicNotes, logicTracks } from '../src/score/logicScore.js';
import { writeMidiFile } from '../src/score/smf.js';

const WIND_SECTIONS = ['saxes', 'trumpets', 'trombones'];
const LEVELS = Array.from({ length: MAX_LEVEL }, (_, index) => index + 1);
const everyPassage = () => SCENES.flatMap((scene) => BIG_BAND_SECTIONS.flatMap((section) =>
  LEVELS.map((level) => ({ scene, section, level, events: passageEvents(scene.id, section.id, level) }))));
const mean = (values) => values.reduce((sum, value) => sum + value, 0) / values.length;

describe('big band material', () => {
  it('uses each of the 16 MIDI channels exactly once', () => {
    assert.deepEqual(BIG_BAND_PARTS.map((part) => part.channel).sort((a, b) => a - b),
      Array.from({ length: 16 }, (_, index) => index + 1));
  });

  it('has two eight-bar choruses that both turn around on A7alt', () => {
    assert.equal(CHORUS_BEATS, 32);
    assert.equal(SCENES.length, 2);
    for (const scene of SCENES) {
      assert.equal(scene.bars.length, 8);
      assert.equal(chordAt(scene.id, CHORUS_BEATS - 1).symbol, 'A7alt');
      assert.equal(chordAt(scene.id, 0).root, parseChord('Dmaj9').root, 'both choruses start from D');
    }
    assert.notEqual(chordAt('A', 0).symbol, chordAt('B', 0).symbol);
  });

  it('writes three passages for every section in every chorus', () => {
    for (const { scene, section, level, events } of everyPassage()) {
      assert.ok(events.length >= 12, `${scene.id} ${section.id} ${level} has ${events.length} notes`);
      assert.equal(section.passages.length, MAX_LEVEL);
    }
    const backing = BAND_EVENTS.filter((event) => isCadenzaScene(event.variant.split(':')[0])).length;
    assert.equal(BAND_EVENTS.length, everyPassage().reduce((sum, { events }) => sum + events.length, 0) + backing);
  });

  it('keeps every note inside its instrument and inside the chorus', () => {
    const ranges = new Map(BIG_BAND_PARTS.map((part) => [part.id, part.range]));
    for (const event of BAND_EVENTS) {
      const [low, high] = ranges.get(event.part);
      assert.ok(event.note >= low && event.note <= high, `${event.part} note ${event.note} in ${event.variant}`);
      assert.ok(event.start >= 0 && event.start + event.duration <= CHORUS_BEATS, `${event.part} leaves the chorus at ${event.start}`);
      assert.ok(event.velocity >= 1 && event.velocity <= 127);
    }
  });

  it('keeps downbeat attacks in the incoming bar and bass pickups monophonic', () => {
    for (const { section, events } of everyPassage()) {
      for (const event of events) assert.ok(event.start % 4 < 3.99, event.part);
      if (section.id !== 'bass') continue;
      events.slice(1).forEach((next, i) => assert.ok(events[i].start + events[i].duration <= next.start));
    }
  });

  it('resolves walking bass by semitone and plays each drum stroke once', () => {
    for (const scene of SCENES) {
      for (const level of [2, 3]) {
        const bass = passageEvents(scene.id, 'bass', level);
        assert.equal(Math.abs(bass.at(-1).note - n('D2')), 1);
        const last = new Map();
        for (const hit of passageEvents(scene.id, 'drums', level)) {
          assert.ok(hit.start - (last.get(hit.note) ?? -1) > 0.02);
          last.set(hit.note, hit.start);
        }
      }
    }
  });

  it('wind parts are playable monophonically within a passage', () => {
    for (const { scene, section, level, events } of everyPassage().filter(({ section: item }) => WIND_SECTIONS.includes(item.id))) {
      for (const part of section.parts) {
        const line = events.filter((event) => event.part === part.id).sort((a, b) => a.start - b.start);
        line.slice(1).forEach((event, index) => assert.ok(line[index].start + line[index].duration <= event.start + 1e-6,
          `${scene.id} ${part.id} level ${level} overlaps at beat ${event.start}`));
      }
    }
  });

  it('any combination agrees on the harmony: wind notes on the beat belong to the sounding chord', () => {
    const stray = BAND_EVENTS.filter((event) => WIND_SECTIONS.includes(event.sectionId) && event.duration >= 0.7)
      .filter((event) => Math.abs(event.start - Math.round(event.start)) < 0.02)
      .filter((event) => {
        const { voicing, scale, root, fifth } = chordAt(event.variant.split(':')[0], Math.round(event.start));
        return ![...voicing, ...scale, root, fifth].includes(event.note % 12);
      });
    assert.deepEqual(stray.map(({ part, start, note, variant }) => `${variant} ${part}@${start}:${note}`), []);
  });

  it('piano and bass follow the same changes as the horns', () => {
    for (const scene of SCENES) {
      for (const level of LEVELS) {
        const offChord = passageEvents(scene.id, 'piano', level).filter((event) => {
          const chord = chordAt(scene.id, event.start);
          // The last upbeat is a pickup to the common D of both choruses.
          if (event.start > 31.5 && event.note === n('D5')) return false;
          return ![...chord.voicing, ...chord.scale].includes(event.note % 12);
        });
        assert.deepEqual(offChord.map(({ start, note }) => `${start}:${note}`), [], `${scene.id} piano ${level}`);
        const downbeats = passageEvents(scene.id, 'bass', level).filter((event) => Math.abs(event.start - Math.round(event.start / 4) * 4) < 0.02);
        assert.equal(downbeats.length, 8);
        downbeats.forEach((event) => assert.equal(event.note % 12, chordAt(scene.id, Math.round(event.start)).root));
      }
    }
  });

  it('each level is busier and louder than the one below it', () => {
    for (const scene of SCENES) {
      for (const section of BIG_BAND_SECTIONS) {
        const [low, middle, high] = LEVELS.map((level) => passageEvents(scene.id, section.id, level));
        const loudness = (events) => mean(events.map((event) => event.velocity));
        assert.ok(loudness(middle) > loudness(low) + 5, `${scene.id} ${section.id} 2 vs 1`);
        assert.ok(loudness(high) > loudness(middle) + 5, `${scene.id} ${section.id} 3 vs 2`);
        assert.ok(high.length >= low.length);
      }
    }
  });

  it('trades short horn phrases, reverses the call in B and saves a shared hit for the turnaround', () => {
    for (const scene of SCENES) {
      const groups = new Map();
      for (const id of WIND_SECTIONS) {
        const line = passageEvents(scene.id, id, 3);
        assert.ok(line.every(({ duration }) => duration < 1.1));
        for (const { start } of line) {
          const beat = Math.round(start * 2) / 2;
          if (!groups.has(beat)) groups.set(beat, new Set());
          groups.get(beat).add(id);
        }
      }
      assert.deepEqual([...groups.get(0)], [scene.id === 'A' ? 'saxes' : 'trombones']);
      assert.deepEqual([...groups.get(30)], WIND_SECTIONS);
      assert.ok([...groups.values()].filter((g) => g.size === 3).length <= 2);
      for (const id of WIND_SECTIONS) {
        assert.ok([...groups.values()].filter((g) => g.size === 1 && g.has(id)).length >= 6);
      }
    }
  });

  it('lets the alto play through while the inner chairs breathe and rejoin on accents', () => {
    for (const scene of SCENES) {
      const lines = ['alto1', 'alto2', 'tenor1', 'tenor2', 'bari'].map((part) =>
        passageEvents(scene.id, 'saxes', 2).filter((event) => event.part === part));
      for (const line of lines.slice(1)) {
        assert.ok(line.length >= 4 && line.length < lines[0].length);
        for (const note of line) {
          const lead = lines[0].find((event) => Math.abs(event.start - note.start) < 0.02);
          assert.ok(lead && lead.note > note.note);
          assert.ok(lead.velocity - note.velocity >= 2 && lead.velocity - note.velocity <= 11);
        }
      }
    }
  });

  it('avoids long minor seconds or ninths across all playable combinations of levels', () => {
    for (const scene of [...SCENES, ...CADENZA_SCENES]) {
      const notes = BAND_EVENTS.filter((e) => e.variant.startsWith(scene.id) && e.sectionId !== 'drums');
      notes.forEach((a, i) => {
        for (let j = i + 1; j < notes.length; j++) {
          const b = notes[j];
          if (b.start + 0.125 > a.start + a.duration) break;
          if (a.sectionId === b.sectionId && a.variant !== b.variant) continue;
          if (b.duration < 0.125) continue;
          assert.ok(![1, 13].includes(Math.abs(a.note - b.note)), `${a.part} / ${b.part} at ${b.start}`);
        }
      });
    }
  });

  it('keeps sounding pitches in the chart and sends ABU the corresponding engine notes', () => {
    const events = auditionNotes();
    const prepared = logicNotes(events).filter((e) => e.part === 'bass');
    assert.equal(prepared.filter((e) => e.isKeyswitch).length, 32);
    assert.deepEqual(prepared.filter((e) => !e.isKeyswitch).map((e) => e.note - 12),
      events.filter((e) => e.part === 'bass').map((e) => e.note));
    assert.equal(prepared[1].note, 50);
    assert.equal(prepared.at(-1).note, 50);
    assert.ok(events.every((e) => e.duration > 0 && e.start + e.duration <= 128));
  });

  it('leaves headroom: the loudest gesture does not pin the shout at 127', () => {
    const pinned = BAND_EVENTS.filter((event) => event.velocity * (0.78 + 0.3) >= 127);
    assert.deepEqual(pinned.map(({ part, start }) => `${part}@${start}`), []);
  });

  it('gives wind notes an articulation key below every playing range, and nobody else one', () => {
    const lowest = Math.min(...BAND_EVENTS.filter((event) => WIND_SECTIONS.includes(event.sectionId)).map((event) => event.note));
    for (const event of BAND_EVENTS) {
      if (WIND_SECTIONS.includes(event.sectionId)) assert.ok(event.keyswitch >= 24 && event.keyswitch < lowest);
      else assert.equal(event.keyswitch, undefined);
    }
    assert.ok(new Set(BAND_EVENTS.map((event) => event.keyswitch)).size >= 5);
  });

  it('parses pitch names with C4 = 60', () => {
    assert.equal(n('C4'), 60);
    assert.equal(n('F#4'), 66);
    assert.equal(n('Bb3'), 58);
  });
});

describe('tiers', () => {
  it('every tier names a level for every section, never falling as intensity rises', () => {
    BIG_BAND_SECTIONS.forEach(({ id }) => TIERS.slice(1).forEach((tier, index) =>
      assert.ok(tier.levels[id] >= TIERS[index].levels[id] && tier.levels[id] <= MAX_LEVEL)));
    assert.ok(Object.values(TIERS.at(-1).levels).every((level) => level === MAX_LEVEL));
    assert.ok(Object.values(TIERS[0].levels).some((level) => level > 0), 'the quietest tier is not silence');
  });

  it('maps intensity to tiers with a dead band at the borders', () => {
    assert.equal(tierFor(0.1, null), 0);
    assert.equal(tierFor(0.95, null), 3);
    assert.equal(tierFor(1, 3), 3);
    assert.equal(tierFor(0.51, 1), 1, 'just over the border: stay');
    assert.equal(tierFor(0.56, 1), 2);
    assert.equal(tierFor(0.49, 2), 2, 'just under the border: stay');
    assert.equal(tierFor(0.44, 2), 1);
  });
});

describe('renderArrangement', () => {
  it('lays choruses end to end with a keyswitch note before each change of articulation', () => {
    const events = renderArrangement([{ scene: 'A', levels: TIERS[1].levels }, { scene: 'B', levels: TIERS[3].levels }]);
    assert.ok(events.some((event) => event.start >= CHORUS_BEATS && event.part === 'trumpet1'));
    assert.ok(!events.some((event) => event.start < CHORUS_BEATS && event.part === 'trumpet1'), 'trumpets rest in the head tier');
    const first = events.filter((event) => event.part === 'alto1').slice(0, 2);
    assert.equal(first[0].isKeyswitch, true);
    assert.ok(!first[1].isKeyswitch);
  });
});

describe('voice leading', () => {
  it('moves pads by small steps across a ii-V-I', () => {
    const range = [50, 68];
    const steps = ['Em9', 'A13', 'Dmaj9'].map(parseChord).map((chord) => chord.voicing.slice(0, 3));
    const first = voiceLead([], steps[0], range);
    const second = voiceLead(first, steps[1], range);
    const third = voiceLead(second, steps[2], range);
    const movement = (a, b) => a.reduce((sum, note, index) => sum + Math.abs(note - b[index]), 0);
    assert.ok(movement(first, second) <= 9, `${first} -> ${second}`);
    assert.ok(movement(second, third) <= 9, `${second} -> ${third}`);
  });

  it('keeps close voicings below the lead without repeats', () => {
    const voices = closeVoicing(n('E5'), parseChord('Dmaj9'), 4);
    assert.equal(voices[0], n('E5'));
    assert.equal(new Set(voices.map((note) => note % 12)).size, 4);
    voices.slice(1).forEach((note, index) => assert.ok(voices[index] - note >= 2));
  });

  it('rejects chord symbols the arranger cannot voice', () => {
    assert.throws(() => parseChord('Dsus4'), /Unknown chord quality/);
  });
});

describe('writeMidiFile', () => {
  it('keeps the bundled Logic score byte-for-byte in sync with the audition arrangement', () => {
    const score = auditionNotes();
    const tracks = logicTracks(score);
    const bytes = writeMidiFile({ bpm: SWING_BPM, beatsPerBar: 4, tracks });
    assert.deepEqual(Buffer.from(bytes), readFileSync(new URL('../logic/bigband-template.mid', import.meta.url)));
    const mix = logicTracks(score, { mix: true });
    const lanes = logicTracks(score, { fadersOnly: true });
    for (const [i, track] of tracks.entries()) {
      assert.deepEqual(mix[i].notes, track.notes);
      assert.deepEqual(lanes[i].notes, []);
      assert.deepEqual(mix[i].controls, [...track.controls, ...lanes[i].controls]);
      assert.equal(lanes[i].controls.at(-1).start, 128);
    }
  });

  it('writes a format 1 header and one chunk per track plus the tempo track', () => {
    const bytes = writeMidiFile({
      bpm: 90,
      beatsPerBar: 4,
      tracks: [{ name: 'T', channel: 2, notes: [{ start: 1, duration: 0.5, note: 60, velocity: 90 }] }],
    });
    const text = Buffer.from(bytes);
    assert.equal(text.toString('ascii', 0, 4), 'MThd');
    assert.equal(text.readUInt16BE(8), 1);
    assert.equal(text.readUInt16BE(10), 2);
    assert.equal(text.toString('latin1').split('MTrk').length - 1, 2);
    assert.ok(text.includes(Buffer.from([0x91, 60, 90])));
    assert.ok(text.includes(Buffer.from([0x81, 60, 0])));
    assert.ok(text.includes(Buffer.from([0xff, 0x51, 0x03, 0x0a, 0x2c, 0x2b])));
  });
});

describe('keys', () => {
  it('goes from the written D up a half step, and back', () => {
    assert.deepEqual(KEYS.map(({ id, semitones }) => [id, semitones]), [['D', 0], ['Eb', 1]]);
    assert.equal(nextKey('D'), 'Eb');
    assert.equal(nextKey('Eb'), 'D');
    assert.equal(keyById('nowhere').id, 'D');
  });

  it('respells chord symbols for the key, and leaves them alone in D', () => {
    const lift = (symbol) => transposeSymbol(symbol, 1, { flats: true });
    assert.deepEqual(['Dmaj9', 'Em9', 'A13', 'F#m11', 'B7alt', 'Bbmaj7#11', 'Gmaj7#11'].map(lift),
      ['Ebmaj9', 'Fm9', 'Bb13', 'Gm11', 'C7alt', 'Bmaj7#11', 'Abmaj7#11']);
    assert.equal(transposeSymbol('F#m11', 0), 'F#m11');
    assert.equal(transposeSymbol('Bbmaj7#11', 2), 'Cmaj7#11');
  });

  it('every chord of every chorus still parses after the lift', () => {
    SCENES.forEach((scene) => scene.bars.forEach((bar) => bar.split(' ').forEach((symbol) => {
      const lifted = parseChord(transposeSymbol(symbol, 1, { flats: true }));
      assert.equal((lifted.root - parseChord(symbol).root + 12) % 12, 1, symbol);
    })));
  });

  it('respells key names in text', () => {
    assert.equal(transposeText('D 大调', 1, { flats: true }), 'E♭ 大调');
    assert.equal(transposeText('D 小调 → C', 1, { flats: true }), 'E♭ 小调 → D♭');
    assert.equal(transposeText('萨克斯独奏', 1, { flats: true }), '萨克斯独奏');
  });

  it('a half step up takes few notes of the band out of their instruments\' range', () => {
    const pitched = BAND_EVENTS.filter((event) => event.sectionId !== 'drums');
    const out = pitched.filter((event) => event.note + 1 > BIG_BAND_PARTS.find((part) => part.channel === event.channel).range[1]);
    assert.ok(out.length / pitched.length < 0.02, `${out.length} of ${pitched.length}`);
  });
});

describe('section dynamics', () => {
  const score = renderArrangement(TIERS.map(({ levels }, i) => ({ scene: i === 2 ? 'B' : 'A', levels })));
  const controls = performanceControls(score);

  it('writes independent expression and reed breath envelopes', () => {
    for (const { id, sectionId } of BIG_BAND_PARTS) {
      const lane = controls.filter((event) => event.part === id);
      for (const cc of sectionId === 'saxes' ? [11, 2] : [11]) {
        const points = lane.filter((event) => event.controller === cc);
        assert.ok(new Set(points.map((event) => event.value)).size >= 6, id);
        assert.ok(points.every(({ start, value }) => start >= 0 && start < 128 && value >= 1 && value <= 127));
      }
    }
    const bytes = writeMidiFile({ bpm: 90, beatsPerBar: 4,
      tracks: [{ name: 'Alto', channel: 1, notes: [], controls: controls.filter((event) => event.channel === 1) }] });
    for (const cc of [11, 2]) assert.ok(Buffer.from(bytes).includes(Buffer.from([0xb0, cc])));
  });

  it('keeps sustained seconds and minor ninths out of the sax section', () => {
    const reeds = score.filter((event) => event.sectionId === 'saxes' && !event.isKeyswitch);
    for (const a of reeds) {
      for (const b of reeds) {
        if (b.start < a.start || b.start + 0.125 > a.start + a.duration) continue;
        assert.ok(![1, 13].includes(a.note - b.note) && ![1, 13].includes(b.note - a.note));
      }
    }
  });
});
