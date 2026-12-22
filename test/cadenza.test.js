import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { BIG_BAND_PARTS, BIG_BAND_SECTIONS, MAX_LEVEL } from '../src/config/bigBand.js';
import { BAND_EVENTS, KEYSWITCH, chordAt, passageEvents } from '../src/score/bigBandScore.js';
import {
  CADENZA_BEATS, GUIDE, createCadenzaGuide, createCadenzaScorer, createRubato, gradeFor,
} from '../src/score/cadenza.js';
import { CADENZAS, cadenzaById, cadenzaForScene, soloPitches } from '../src/score/cadenzas.js';
import { PIANO_CADENZA } from '../src/score/pianoCadenza.js';
import { SAX_CADENZA } from '../src/score/saxCadenza.js';

const partOf = (id) => BIG_BAND_PARTS.find((part) => part.id === id);
const PLAYER = { piano: partOf('piano'), sax: partOf('alto1') };

/** Total length in eighths of one bar of ABC (L:1/8). */
const eighths = (body) => body.replace(/"[^"]*"/g, '').replace(/\[[^\]]*\]/g, 'C').replace(/\(3/g, '§').split(/(?=[_^=]?[A-Ga-gz][,']*)|(?=\[)|(?=§)/)
  .reduce((state, token) => {
    if (token.startsWith('§')) return { ...state, triplet: 3 };
    const chord = token.match(/^\[[^\]]*\]([\d/]*)/);
    const length = (chord ? chord[1] : token.match(/^[_^=]?[A-Ga-gz][,']*([\d/]*)/)?.[1]) ?? null;
    if (length == null) return state;
    let value = length === '' ? 1 : length === '/2' ? 0.5 : length.endsWith('/2') ? Number(length.slice(0, -2)) / 2 : Number(length);
    if (state.triplet) value *= 2 / 3;
    return { total: state.total + value, triplet: Math.max(0, state.triplet - 1) };
  }, { total: 0, triplet: 0 }).total;

for (const cadenza of CADENZAS) {
  const { rubato, scene, notes } = cadenza;
  const lead = notes.filter(({ hand }) => hand !== 'lh');

  describe(`${cadenza.id} cadenza`, () => {
    it('is one eight-bar chorus of its own that starts from D and turns around on A7alt', () => {
      assert.equal(scene.bars.length, 8);
      assert.equal(CADENZA_BEATS, 32);
      assert.equal(chordAt(scene.id, 0).symbol, 'Dmaj9');
      assert.equal(chordAt(scene.id, CADENZA_BEATS - 1).symbol, 'A7alt');
      assert.equal(cadenzaForScene(scene.id), cadenza);
      assert.equal(cadenzaById(cadenza.id), cadenza);
    });

    it('times the rubato as the integral of its tempo map', () => {
      let seconds = 0;
      const step = 1 / 2000;
      for (let beat = 0; beat < CADENZA_BEATS; beat += step) seconds += (60 / rubato.bpmAt(beat + step / 2)) * step;
      assert.ok(Math.abs(seconds - rubato.seconds) < 1e-3, `${seconds} vs ${rubato.seconds}`);
      for (const beat of [0, 3.3, 12, 17.75, 31.9]) assert.ok(Math.abs(rubato.beatAt(rubato.secondsAt(beat)) - beat) < 1e-6);
      assert.equal(rubato.bpmAt(0), rubato.tempoMap[0][1]);
      assert.ok(rubato.bpmAt(31) < rubato.bpmAt(24), 'it broadens into the turnaround');
      assert.ok(Math.max(...rubato.tempoMap.map(([, bpm]) => bpm)) >= 100, 'it presses on to a climax');
    });

    it('keeps the soloist inside its range, inside the eight bars, and on the harmony', () => {
      const [low, high] = PLAYER[cadenza.id].range;
      for (const note of notes) {
        assert.ok(note.pitch >= low && note.pitch <= high, `${note.pitch} at ${note.beat}`);
        assert.ok(note.beat >= 0 && note.beat + note.length <= CADENZA_BEATS + 1e-6);
        assert.ok(note.velocity >= 1 && note.velocity <= 127);
        const chord = chordAt(scene.id, note.beat);
        const allowed = note.length >= 1 || note.hand === 'lh' ? [chord.root, ...chord.voicing] : chord.scale;
        assert.ok(allowed.includes(note.pitch % 12), `${note.pitch} on ${chord.symbol} at ${note.beat}`);
      }
      assert.ok(lead.length >= 40, 'a cadenza has notes to show off');
    });

    it('plays in context time from the moment it starts, on its own channel', () => {
      const played = cadenza.perform(10).filter(({ note }) => note >= PLAYER[cadenza.id].range[0]);
      assert.equal(played.length, notes.length);
      assert.equal(Math.min(...played.map(({ on }) => on)), 10 + rubato.secondsAt(notes[0].beat));
      assert.ok(Math.max(...played.map(({ off }) => off)) <= 10 + rubato.seconds + 1e-6);
      played.forEach(({ on, off, channel }) => assert.ok(off > on && channel === PLAYER[cadenza.id].channel));
    });

    it('writes the score as ABC with every bar complete and the chord symbols above it', () => {
      const abc = cadenza.abc();
      for (const bar of scene.bars) for (const symbol of bar.split(' ')) assert.ok(abc.includes(`"${symbol}"`), symbol);
      const lines = abc.split('\n').filter((line) => line.startsWith('[V:'));
      const staves = new Set(lines.map((line) => line.match(/^\[V:(\w+)\]/)[1])).size;
      const bars = lines.flatMap((line) => line.replace(/^\[V:\w+\]/, '').replace('|]', '').split('|').map((bar) => bar.trim()).filter(Boolean));
      assert.equal(bars.length, 8 * staves);
      bars.forEach((bar) => assert.ok(Math.abs(eighths(bar) - 8) < 1e-6, `${bar} has ${eighths(bar)} eighths`));
    });

    it('gives the band three levels of backing and the soloist\'s section nothing to play under it', () => {
      for (const section of BIG_BAND_SECTIONS) {
        for (let level = 1; level <= MAX_LEVEL; level += 1) {
          const events = passageEvents(scene.id, section.id, level);
          if (section.id === cadenza.sectionId) assert.equal(events.length, 0, `${section.id} ${level}`);
          else if (section.id !== 'trumpets') assert.ok(events.length > 0, `${section.id} ${level}`);
        }
      }
      const backing = BAND_EVENTS.filter(({ variant, sectionId }) => variant.startsWith(`${scene.id}:`) && sectionId !== 'drums');
      const loudest = Math.max(...backing.map(({ velocity }) => velocity));
      assert.ok(loudest < 80, `the backing stays under the soloist (${loudest})`);
    });
  });
}

describe('piano cadenza', () => {
  it('uses playable left hand grips and leaves space for every right hand attack', () => {
    const { notes, changes } = PIANO_CADENZA;
    for (const { start, length } of changes) {
      const left = notes.filter((n) => n.hand === 'lh' && n.beat === start).map((n) => n.pitch);
      assert.equal(left.length, 3);
      assert.ok(Math.max(...left) - Math.min(...left) <= 12);
      for (const { pitch } of notes.filter((n) => n.hand === 'rh' && n.beat >= start && n.beat < start + length)) {
        assert.ok(left.every((p) => ![0, 1, 13].includes(Math.abs(pitch - p))), `${left} vs ${pitch} at ${start}`);
      }
    }
  });

  it('holds back to 80, presses on to 104 at bar 5 and broadens to 68', () => {
    const { bpmAt } = PIANO_CADENZA.rubato;
    assert.equal(bpmAt(4), 80);
    assert.equal(bpmAt(16), 104);
    assert.equal(bpmAt(32), 68);
    assert.ok(PIANO_CADENZA.notes.some(({ hand }) => hand === 'lh'), 'both hands play');
  });
});

describe('sax cadenza', () => {
  it('is one line: a wind player has one mouth', () => {
    const { notes } = SAX_CADENZA;
    notes.forEach((note, index) => {
      const next = notes[index + 1];
      if (next) assert.ok(note.beat + note.length <= next.beat + 1e-6, `overlap at ${note.beat}`);
    });
  });

  it('moves by step or small leap within a run or arpeggio, never jumping an octave', () => {
    const { notes } = SAX_CADENZA;
    notes.forEach((note, index) => {
      const next = notes[index + 1];
      if (!next || next.length !== note.length || note.length >= 0.5) return;
      assert.ok(Math.abs(next.pitch - note.pitch) <= 7, `${note.pitch} -> ${next.pitch} at ${note.beat}`);
    });
  });

  it('breathes: it opens on a pickup and rests at the top of bar 4', () => {
    const { notes } = SAX_CADENZA;
    assert.ok(notes[0].beat > 0, 'a pickup, not a downbeat');
    assert.ok(!notes.some(({ beat }) => beat >= 12 && beat < 13), 'a breath before the climb');
  });

  it('puts the alto on its expressive articulation just before the first note', () => {
    const [keyswitch, first] = SAX_CADENZA.perform(5);
    assert.equal(keyswitch.note, KEYSWITCH.expressive);
    assert.ok(keyswitch.on < first.on && keyswitch.off <= first.on);
  });

  it('reaches the top of the horn at the climax in bar 5 and plays it loudest there', () => {
    const { notes } = SAX_CADENZA;
    const top = Math.max(...notes.map(({ pitch }) => pitch));
    const loudest = notes.reduce((best, note) => (note.velocity > best.velocity ? note : best));
    assert.ok(notes.some(({ pitch, beat }) => pitch === top && beat >= 16 && beat < 20));
    assert.ok(loudest.beat >= 16 && loudest.beat < 20, `loudest at ${loudest.beat}`);
  });

  it('has a wider rubato than the piano: slower at both ends', () => {
    const sax = SAX_CADENZA.rubato.tempoMap;
    const piano = PIANO_CADENZA.rubato.tempoMap;
    assert.ok(sax[0][1] < piano[0][1]);
    assert.ok(sax.at(-1)[1] < piano.at(-1)[1]);
  });
});

describe('cadenza scoring', () => {
  const { bpmAt } = PIANO_CADENZA.rubato;

  it('a conductor right with the soloist is perfect', () => {
    const scorer = createCadenzaScorer(PIANO_CADENZA);
    for (let beat = 0; beat < CADENZA_BEATS; beat += 0.1) scorer.add({ soloBeat: beat, drift: 0, bpm: bpmAt(beat) });
    const result = scorer.result();
    assert.equal(result.score, 100);
    assert.equal(result.title, 'BRAVISSIMO!');
    assert.match(result.line, /钢琴/);
  });

  it('ignores the first beat, before anyone could know the tempo', () => {
    const scorer = createCadenzaScorer(PIANO_CADENZA);
    assert.equal(scorer.add({ soloBeat: 0.5, drift: 3, bpm: 200 }), null);
    assert.equal(scorer.score, null);
  });

  it('grades by score, speaking of the soloist', () => {
    assert.equal(gradeFor(85).id, 'perfect');
    assert.equal(gradeFor(84).id, 'great');
    assert.equal(gradeFor(10).id, 'fair');
    assert.match(gradeFor(10, '萨克斯').line, /萨克斯/);
  });

  it('scores against the tempo of the cadenza being played', () => {
    const constant = { rubato: createRubato([[0, 70], [32, 70]]) };
    const scorer = createCadenzaScorer(constant);
    for (let beat = 1; beat < CADENZA_BEATS; beat += 0.5) scorer.add({ soloBeat: beat, drift: 0, bpm: 70 });
    assert.equal(scorer.score, 100);
  });
});

/**
 * The band under a conductor, as the session plays it: every 40 ms the band
 * moves at the tempo the guide allows, and the guide looks at where it is.
 * `conduct(soloBeat)` is the tempo (BPM) the conductor's beat asks for.
 */
const simulate = (conduct, cadenza = PIANO_CADENZA) => {
  const { rubato } = cadenza;
  const guide = createCadenzaGuide({ bpm: 90, cadenza });
  const dt = 0.04;
  let band = 0;
  let tempo = conduct(0) / 90;
  let worst = 0;
  const drifts = [];
  for (let time = dt; time < rubato.seconds; time += dt) {
    band += (tempo * 90 / 60) * dt;
    const soloBeat = rubato.beatAt(time);
    const requested = conduct(soloBeat) / 90;
    guide.step({ soloBeat, drift: band - soloBeat, requested });
    tempo = guide.govern(requested);
    worst = Math.max(worst, Math.abs(band - soloBeat));
    drifts.push({ soloBeat, drift: band - soloBeat });
  }
  guide.finish();
  return { guide, worst, drifts, result: guide.scorer.result() };
};

describe('cadenza guide', () => {
  it('leaves room for solo passing tones throughout the whole drift allowance', () => {
    for (const { scene } of CADENZAS) {
      for (const e of BAND_EVENTS.filter((n) => n.variant.startsWith(scene.id) && n.sectionId !== 'drums')) {
        const others = soloPitches(scene.id, e.start, e.start + e.duration);
        assert.ok(others.every((pitch) => ![1, 13].includes(Math.abs(pitch - e.note))), `${e.part} at ${e.start}`);
      }
    }
  });
  const { bpmAt } = PIANO_CADENZA.rubato;

  it('a conductor who follows the soloist exactly is steady in every two bars and perfect', () => {
    for (const cadenza of CADENZAS) {
      const { guide, worst, result } = simulate((beat) => cadenza.rubato.bpmAt(beat), cadenza);
      assert.deepEqual(guide.verdicts.map(({ kind }) => kind), ['steady', 'steady', 'steady', 'steady'], cadenza.id);
      assert.ok(worst < 0.05, `${cadenza.id} ${worst}`);
      assert.equal(result.id, 'perfect', `${cadenza.id} ${result.score}`);
    }
  });

  it('reports rushing and dragging every two bars against a steady 90 that ignores the rubato', () => {
    const { guide, result } = simulate(() => 90);
    assert.equal(guide.verdicts.length, 4);
    assert.deepEqual(guide.verdicts.map(({ fromBar, toBar }) => [fromBar, toBar]), [[1, 2], [3, 4], [5, 6], [7, 8]]);
    // The soloist holds back to 80 at first, presses to 104 in the middle and broadens at the end.
    assert.equal(guide.verdicts[0].kind, 'rush');
    assert.equal(guide.verdicts[2].kind, 'drag');
    assert.equal(guide.verdicts[3].kind, 'rush');
    assert.notEqual(result.id, 'perfect');
  });

  it('never lets the band stray past the wall, whatever the conductor does', () => {
    for (const cadenza of CADENZAS) {
      const follow = (beat) => cadenza.rubato.bpmAt(beat) * 1.3;
      for (const conduct of [() => 145, () => 65, (beat) => (Math.floor(beat) % 2 ? 145 : 65), follow]) {
        const { worst } = simulate(conduct, cadenza);
        assert.ok(worst <= GUIDE.maxDrift + 0.02, `${cadenza.id} drifted ${worst.toFixed(3)} beats`);
      }
    }
  });

  it('brings the band back onto the soloist after each checkpoint', () => {
    const { drifts } = simulate(() => 120);
    for (const checkpoint of [8, 16, 24]) {
      const after = drifts.find(({ soloBeat }) => soloBeat >= checkpoint + GUIDE.calibrateBeats);
      const at = drifts.find(({ soloBeat }) => soloBeat >= checkpoint);
      assert.ok(Math.abs(at.drift) > GUIDE.maxDrift * 0.75, `there was something to correct at ${checkpoint}`);
      assert.ok(Math.abs(after.drift) < Math.abs(at.drift) / 2, `${at.drift.toFixed(2)} -> ${after.drift.toFixed(2)} after beat ${checkpoint}`);
    }
  });

  it('does not carry a mistake into the next two bars', () => {
    // Rushes through the first two bars, then follows the soloist exactly.
    const { guide, result } = simulate((beat) => (beat < 8 ? 110 : bpmAt(beat)));
    assert.deepEqual(guide.verdicts.map(({ kind }) => kind), ['rush', 'steady', 'steady', 'steady']);
    assert.equal(result.id, 'great', `${result.score}`);
  });

  it('judges the tempo the conductor asked for, not the help the band got', () => {
    const wild = simulate(() => 145).result;
    assert.equal(wild.id, 'fair', `${wild.score}`);
    assert.ok(wild.score < 30, `${wild.score}`);
  });

  it('a steady 90 under the sax rushes the ballad opening and the broad ending, and drags the climax', () => {
    const { guide } = simulate(() => 90, SAX_CADENZA);
    assert.deepEqual(guide.verdicts.map(({ kind }) => kind), ['rush', 'steady', 'drag', 'rush']);
  });
});

describe('cadenzas in another key', () => {
  for (const cadenza of CADENZAS) {
    it(`the ${cadenza.id} cadenza still fits its instrument a half step up`, () => {
      const [low, high] = PLAYER[cadenza.id].range;
      cadenza.perform(0).filter((note) => !note.keyswitch).forEach(({ note }) => {
        assert.ok(note + 1 >= low && note + 1 <= high, `${note + 1} outside ${low}-${high}`);
      });
    });
  }

  it('the sax articulation key is marked, so the key change leaves it alone', () => {
    const marked = SAX_CADENZA.perform(0).filter((note) => note.keyswitch);
    assert.deepEqual(marked.map(({ note }) => note), [KEYSWITCH.expressive]);
  });
});
