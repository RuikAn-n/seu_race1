import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { BIG_BAND_PARTS, BIG_BAND_SECTIONS, MAX_LEVEL, TIERS, tierFor } from '../src/config/bigBand.js';
import { BAND_EVENTS, CHORUS_BEATS, chordAt, n, passageEvents, renderArrangement } from '../src/score/bigBandScore.js';
import { KEYS, SCENES, isCadenzaScene, keyById, nextKey } from '../src/score/form.js';
import { closeVoicing, parseChord, transposeSymbol, transposeText, voiceLead } from '../src/score/harmony.js';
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
          const chord = chordAt(scene.id, event.start % 1 > 0.4 ? Math.ceil(event.start) : event.start);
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

  it('the top level is one tutti: all three horn sections attack together', () => {
    const attacks = (sectionId) => [...new Set(passageEvents('A', sectionId, 3).map((event) => event.start.toFixed(1)))];
    assert.deepEqual(attacks('saxes'), attacks('trumpets'));
    assert.deepEqual(attacks('trombones'), attacks('trumpets'));
  });

  it('keeps a section together: chairs differ by balance, not by chance', () => {
    const lines = ['alto1', 'alto2', 'tenor1', 'tenor2'].map((part) =>
      passageEvents('A', 'saxes', 2).filter((event) => event.part === part).sort((a, b) => a.start - b.start));
    lines[0].forEach((lead, index) => {
      const chord = lines.map((line) => line[index]);
      assert.ok(chord.every((event) => Math.abs(event.start - lead.start) < 0.02));
      chord.slice(1).forEach((event) => assert.ok(lead.velocity - event.velocity >= 2 && lead.velocity - event.velocity <= 11,
        `${event.part} ${event.velocity} under lead ${lead.velocity}`));
    });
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
