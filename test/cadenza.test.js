import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { BIG_BAND_PARTS, BIG_BAND_SECTIONS, MAX_LEVEL } from '../src/config/bigBand.js';
import { BAND_EVENTS, chordAt, passageEvents } from '../src/score/bigBandScore.js';
import {
  CADENZA_BEATS, CADENZA_NOTES, CADENZA_SECONDS, TEMPO_MAP, beatAt, bpmAt, cadenzaAbc, cadenzaPerformance,
  GUIDE, createCadenzaGuide, createCadenzaScorer, gradeFor, secondsAt,
} from '../src/score/cadenza.js';
import { CADENZA_SCENE } from '../src/score/form.js';

const piano = BIG_BAND_PARTS.find(({ id }) => id === 'piano');

describe('piano cadenza', () => {
  it('is one eight-bar chorus that starts from D and turns around on A7alt', () => {
    assert.equal(CADENZA_SCENE.bars.length, 8);
    assert.equal(CADENZA_BEATS, 32);
    assert.equal(chordAt('C', 0).symbol, 'Dmaj9');
    assert.equal(chordAt('C', CADENZA_BEATS - 1).symbol, 'A7alt');
  });

  it('times the rubato as the integral of its tempo map', () => {
    // Numerical integral of 60 / bpm.
    let seconds = 0;
    const step = 1 / 2000;
    for (let beat = 0; beat < CADENZA_BEATS; beat += step) seconds += (60 / bpmAt(beat + step / 2)) * step;
    assert.ok(Math.abs(seconds - CADENZA_SECONDS) < 1e-3, `${seconds} vs ${CADENZA_SECONDS}`);
    for (const beat of [0, 3.3, 12, 17.75, 31.9]) assert.ok(Math.abs(beatAt(secondsAt(beat)) - beat) < 1e-6);
    assert.equal(bpmAt(0), TEMPO_MAP[0][1]);
    assert.equal(bpmAt(16), 104);
    assert.ok(bpmAt(31) < bpmAt(24), 'it broadens into the turnaround');
  });

  it('keeps the piano inside its range, inside the eight bars, and on the harmony', () => {
    const [low, high] = piano.range;
    for (const note of CADENZA_NOTES) {
      assert.ok(note.pitch >= low && note.pitch <= high, `${note.pitch} at ${note.beat}`);
      assert.ok(note.beat >= 0 && note.beat + note.length <= CADENZA_BEATS + 1e-6);
      assert.ok(note.velocity >= 1 && note.velocity <= 127);
      const chord = chordAt('C', note.beat);
      const allowed = note.length >= 1 || note.hand === 'lh' ? [chord.root, ...chord.voicing] : chord.scale;
      assert.ok(allowed.includes(note.pitch % 12), `${note.pitch} on ${chord.symbol} at ${note.beat}`);
    }
    assert.ok(CADENZA_NOTES.filter(({ hand }) => hand === 'rh').length >= 60, 'a cadenza has notes to show off');
  });

  it('plays in context time from the moment it starts', () => {
    const notes = cadenzaPerformance(10, 15);
    assert.equal(notes.length, CADENZA_NOTES.length);
    assert.equal(Math.min(...notes.map(({ on }) => on)), 10);
    assert.ok(Math.max(...notes.map(({ off }) => off)) <= 10 + CADENZA_SECONDS + 1e-6);
    notes.forEach(({ on, off, channel }) => assert.ok(off > on && channel === 15));
  });

  it('writes the score as ABC with every bar complete and the chord symbols above it', () => {
    const abc = cadenzaAbc();
    for (const bar of CADENZA_SCENE.bars) for (const symbol of bar.split(' ')) assert.ok(abc.includes(`"${symbol}"`), symbol);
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
    const bars = abc.split('\n').filter((line) => line.startsWith('[V:'))
      .flatMap((line) => line.replace(/^\[V:\w+\]/, '').replace('|]', '').split('|').map((bar) => bar.trim()).filter(Boolean));
    assert.equal(bars.length, 16);
    bars.forEach((bar) => assert.ok(Math.abs(eighths(bar) - 8) < 1e-6, `${bar} has ${eighths(bar)} eighths`));
  });

  it('gives the band three levels of backing and the piano nothing to play under the soloist', () => {
    for (const section of BIG_BAND_SECTIONS) {
      for (let level = 1; level <= MAX_LEVEL; level += 1) {
        const events = passageEvents('C', section.id, level);
        if (section.id === 'piano' || (section.id === 'trumpets' && level === 1)) assert.equal(events.length, 0);
        else assert.ok(events.length > 0, `${section.id} ${level}`);
      }
    }
    const loudest = Math.max(...BAND_EVENTS.filter(({ variant, sectionId }) => variant.startsWith('C:') && sectionId !== 'drums').map(({ velocity }) => velocity));
    assert.ok(loudest < 80, `the backing stays under the soloist (${loudest})`);
  });
});

describe('cadenza scoring', () => {
  it('a conductor right with the soloist is perfect', () => {
    const scorer = createCadenzaScorer();
    for (let beat = 0; beat < CADENZA_BEATS; beat += 0.1) scorer.add({ soloBeat: beat, drift: 0, bpm: bpmAt(beat) });
    const result = scorer.result();
    assert.equal(result.score, 100);
    assert.equal(result.title, 'BRAVISSIMO!');
  });

  it('ignores the first beat, before anyone could know the tempo', () => {
    const scorer = createCadenzaScorer();
    assert.equal(scorer.add({ soloBeat: 0.5, drift: 3, bpm: 200 }), null);
    assert.equal(scorer.score, null);
  });

  it('grades by score', () => {
    assert.equal(gradeFor(85).id, 'perfect');
    assert.equal(gradeFor(84).id, 'great');
    assert.equal(gradeFor(10).id, 'fair');
  });
});

/**
 * The band under a conductor, as the session plays it: every 40 ms the band
 * moves at the tempo the guide allows, and the guide looks at where it is.
 * `conduct(soloBeat)` is the tempo (BPM) the conductor's beat asks for.
 */
const simulate = (conduct) => {
  const guide = createCadenzaGuide({ bpm: 90 });
  const dt = 0.04;
  let band = 0;
  let tempo = conduct(0) / 90;
  let worst = 0;
  const drifts = [];
  for (let time = dt; time < CADENZA_SECONDS; time += dt) {
    band += (tempo * 90 / 60) * dt;
    const soloBeat = beatAt(time);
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
  it('a conductor who follows the soloist exactly is steady in every two bars and perfect', () => {
    const { guide, worst, result } = simulate((beat) => bpmAt(beat));
    assert.deepEqual(guide.verdicts.map(({ kind }) => kind), ['steady', 'steady', 'steady', 'steady']);
    assert.ok(worst < 0.05, `${worst}`);
    assert.equal(result.id, 'perfect', `${result.score}`);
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
    for (const conduct of [() => 145, () => 65, (beat) => (Math.floor(beat) % 2 ? 145 : 65), (beat) => bpmAt(beat) * 1.3]) {
      const { worst } = simulate(conduct);
      assert.ok(worst <= GUIDE.maxDrift + 0.02, `drifted ${worst.toFixed(3)} beats`);
    }
  });

  it('brings the band back onto the soloist after each checkpoint', () => {
    const { drifts } = simulate(() => 120);
    for (const checkpoint of [8, 16, 24]) {
      const after = drifts.find(({ soloBeat }) => soloBeat >= checkpoint + GUIDE.calibrateBeats);
      const at = drifts.find(({ soloBeat }) => soloBeat >= checkpoint);
      assert.ok(Math.abs(at.drift) > 0.2, `there was something to correct at ${checkpoint}`);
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
});
