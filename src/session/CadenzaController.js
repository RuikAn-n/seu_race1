import { PROJECT } from '../config/project.js';
import { clamp } from '../lib/math.js';
import { CHORUS_BEATS } from '../score/bigBandScore.js';
import { CADENZA_BEATS, createCadenzaGuide } from '../score/cadenza.js';
import { CADENZAS, DEFAULT_CADENZA, cadenzaById } from '../score/cadenzas.js';
import { SCENES, isCadenzaScene, keyById } from '../score/form.js';
import { secondsPerBeat } from '../transport/musicalTime.js';

const SPB = secondsPerBeat(PROJECT.bpm);
/** Scheduler rule ids the cadenza books: its start, the band's return, the soloist rejoining. */
const CADENZA_RULES = ['cadenza', 'cadenza-end', 'cadenza-rejoin'];

/** The cadenza's part of the session state. */
export const initialCadenzaState = () => ({
  cadenzaAllowed: false,
  // Who plays it: 'piano' | 'sax' (score/cadenzas.js).
  cadenzaSoloist: DEFAULT_CADENZA,
  // 'off' | 'armed' (waiting for the next chorus) | 'playing' | 'done'
  cadenzaPhase: 'off',
  cadenzaBarsToGo: null,
  // Beats from the top of the cadenza: where the soloist is, and where the band is.
  cadenzaBeat: 0,
  cadenzaBandBeat: 0,
  cadenzaTargetBpm: cadenzaById(DEFAULT_CADENZA).rubato.bpmAt(0),
  // Score so far (0..100), null before anything was judged.
  cadenzaLive: null,
  // Without a camera the band follows the soloist by itself, and nothing is scored.
  cadenzaAuto: false,
  cadenzaResult: null,
  // What the conductor's beat asks of the band, before the guide steps in.
  cadenzaRequestedBpm: null,
  // 'free' | 'limit' (held at the wall) | 'calibrate' (brought back after a checkpoint)
  cadenzaAssist: 'free',
  // One per two bars: { fromBar, toBar, drift, kind: 'rush' | 'drag' | 'steady' }
  cadenzaVerdicts: [],
});

/**
 * The cadenza, from the switch that allows it to the grade at the end.
 *
 * Once allowed, it is booked for the top of the next chorus at least a bar
 * away. There the soloist's section steps out of the band and plays its
 * written part on a clock of its own, while the rest of the band pads under
 * it for one chorus and then goes back to its tune. While the soloist plays,
 * the conductor's tempo is only a request: the guide (score/cadenza.js) keeps
 * the band near the soloist and scores how well the conductor followed.
 *
 * The controller works the session's transport, scheduler and MIDI renderer;
 * the session asks it what to do with tempo changes and cues in the meantime.
 */
export class CadenzaController {
  /** @param {import('./ConductorSession.js').ConductorSession} session */
  constructor(session) {
    this.session = session;
    /** The cadenza being played: which one, when it started, and how the band is doing. */
    this.run = null;
    /** Where the armed cadenza will start (unwrapped transport position). */
    this.at = null;
    /** The chorus the band goes back to after the cadenza. */
    this.returnScene = null;
  }

  get store() {
    return this.session.store;
  }

  get state() {
    return this.session.state;
  }

  /** The cadenza chosen on the switch (not necessarily the one playing). */
  get chosen() {
    return cadenzaById(this.state.cadenzaSoloist);
  }

  /** The band is under a cadenza, or the soloist is still playing. */
  get active() {
    return this.run != null || isCadenzaScene(this.session.band.scene);
  }

  /** The section playing its own part right now, or null. */
  get soloistSection() {
    return this.run?.cadenza.sectionId ?? null;
  }

  /** The section the cues must leave alone: the soloist's, and, until it rejoins, the one under the cadenza. */
  get lockedSection() {
    if (this.run) return this.run.cadenza.sectionId;
    if (!isCadenzaScene(this.session.band.scene)) return null;
    return CADENZAS.find(({ scene }) => scene.id === this.session.band.scene)?.sectionId ?? null;
  }

  /**
   * Allow the cadenza: at the top of the next chorus the soloist takes eight
   * bars on its own clock while the band pads under it. Once it has started
   * it cannot be called off; switching off before that cancels it.
   */
  setAllowed(allowed) {
    if (!this.session.isBand || this.active) return;
    this.session.scheduler.cancel('cadenza');
    this.at = null;
    if (!allowed) {
      this.store.setState({ cadenzaAllowed: false, cadenzaPhase: 'off', cadenzaBarsToGo: null });
      return;
    }
    this.store.setState({ cadenzaAllowed: true, cadenzaPhase: 'armed', cadenzaResult: null, cadenzaLive: null, cadenzaVerdicts: [] });
    this.queue();
  }

  /** Choose who plays the cadenza. Not while one is playing; an armed one keeps its place. */
  setSoloist(id) {
    if (this.active || !CADENZAS.some((cadenza) => cadenza.id === id) || id === this.state.cadenzaSoloist) return;
    this.store.setState({
      cadenzaSoloist: id,
      cadenzaTargetBpm: cadenzaById(id).rubato.bpmAt(0),
      ...(this.state.cadenzaPhase === 'done' ? { cadenzaPhase: 'off', cadenzaResult: null, cadenzaVerdicts: [] } : {}),
    });
  }

  /** Book the armed cadenza for the next chorus top at least a bar away. */
  queue() {
    const { transport, scheduler, renderer } = this.session;
    if (!transport.running || this.state.cadenzaPhase !== 'armed' || this.at != null) return;
    const position = transport.advance(renderer.now);
    const chorus = transport.duration;
    let boundary = (Math.floor(position / chorus + 1e-9) + 1) * chorus;
    if (boundary - position < SPB * PROJECT.beatsPerBar) boundary += chorus;
    this.at = transport.absolute + (boundary - position);
    scheduler.enqueueAt({ ruleId: 'cadenza', actions: [{ type: 'startCadenza', at: this.at }] }, this.at);
    this.update(renderer.now);
  }

  begin(startAbs, when) {
    const { session } = this;
    const cadenza = this.chosen;
    this.at = null;
    this.returnScene = session.band.scene;
    const auto = this.state.cameraState !== 'ready';
    this.run = {
      cadenza,
      startAbs,
      startTime: when,
      endTime: when + cadenza.rubato.seconds,
      guide: createCadenzaGuide({ bpm: PROJECT.bpm, cadenza }),
      requested: session.params.tempo,
      auto,
    };
    session.band.scene = cadenza.scene.id;
    session.applyBand(when);
    // The soloist plays in the band's key (its articulation key stays where it is).
    const semitones = keyById(session.band.key).semitones;
    const notes = cadenza.perform(when).map((note) => (note.keyswitch || !semitones ? note : { ...note, note: note.note + semitones }));
    session.engines.midi.playSolo(notes, cadenza.channel);
    // The band plays one chorus under the soloist, then goes back to its tune.
    session.scheduler.enqueueAt(
      { ruleId: 'cadenza-end', actions: [{ type: 'endCadenza' }] },
      startAbs + CHORUS_BEATS * SPB,
    );
    this.store.setState({
      cadenzaPhase: 'playing',
      cadenzaAuto: auto,
      cadenzaBarsToGo: null,
      cadenzaLive: null,
      cadenzaBeat: 0,
      cadenzaBandBeat: 0,
      cadenzaVerdicts: [],
      cadenzaAssist: 'free',
      cadenzaTargetBpm: Math.round(cadenza.rubato.bpmAt(0)),
    });
  }

  /** The band's chorus under the cadenza is over: back to the tune it left. */
  end(when) {
    this.session.band.scene = this.returnScene ?? SCENES[0].id;
    this.returnScene = null;
    this.session.applyBand(when);
  }

  /**
   * What the conductor's tempo becomes while the soloist plays: the guide
   * keeps the band near the soloist. Before and after, it passes unchanged.
   */
  govern(requested, now) {
    const { run } = this;
    if (!run || now < run.startTime) return requested;
    run.requested = requested;
    return run.guide.govern(requested);
  }

  /** Follow the soloist: score the band against it, or (no camera) steer the band onto it. */
  update(now) {
    const { session } = this;
    if (this.state.cadenzaPhase === 'armed' && this.at != null) {
      const bars = Math.ceil((this.at - session.transport.absolute) / (SPB * PROJECT.beatsPerBar) - 1e-6);
      this.store.setState({ cadenzaBarsToGo: Math.max(0, bars) });
    }
    const { run } = this;
    if (!run || now < run.startTime) return;
    if (now >= run.endTime) {
      this.finish();
      return;
    }
    const { rubato } = run.cadenza;
    const soloBeat = rubato.beatAt(now - run.startTime);
    const bandBeat = (session.transport.absolute - run.startAbs) / SPB;
    const drift = bandBeat - soloBeat;
    // No camera: nobody to follow the soloist but the band itself.
    if (run.auto) run.requested = (rubato.bpmAt(soloBeat) / PROJECT.bpm) * (1 - clamp(drift * 0.25, -0.08, 0.08));
    const verdict = run.guide.step({ soloBeat, drift, requested: run.requested });
    // Re-apply the conductor's last request: the walls move as the band drifts,
    // even when the hand has stopped beating.
    const requested = run.requested;
    session.setParam('tempo', requested);
    const governed = session.params.tempo;
    const assist = run.guide.calibrating ? 'calibrate' : Math.abs(governed - requested) > 0.005 ? 'limit' : 'free';
    this.store.setState({
      cadenzaBeat: Math.round(soloBeat * 20) / 20,
      cadenzaBandBeat: Math.round(bandBeat * 20) / 20,
      cadenzaTargetBpm: Math.round(rubato.bpmAt(soloBeat)),
      cadenzaRequestedBpm: Math.round(requested * PROJECT.bpm),
      cadenzaLive: run.guide.scorer.score,
      cadenzaAssist: assist,
      ...(verdict ? { cadenzaVerdicts: [...run.guide.verdicts] } : {}),
    });
  }

  finish() {
    const { run } = this;
    this.run = null;
    this.session.engines.midi.cancelSolo({ silence: false });
    run.guide.finish();
    this.store.setState({
      cadenzaPhase: 'done',
      cadenzaAllowed: false,
      cadenzaBeat: CADENZA_BEATS,
      cadenzaAssist: 'free',
      cadenzaVerdicts: [...run.guide.verdicts],
      cadenzaResult: run.auto ? { demo: true, who: run.cadenza.who } : {
        ...run.guide.scorer.result(),
        who: run.cadenza.who,
        steady: run.guide.verdicts.filter(({ kind }) => kind === 'steady').length,
      },
    });
    // The soloist rejoins the band on the next bar line.
    this.session.scheduler.enqueue({ ruleId: 'cadenza-rejoin', quantize: 'bar', actions: [{ type: 'refreshBand' }] });
  }

  /** The performance stopped: an unfinished cadenza is lost; an armed one waits for the next start. */
  abort() {
    const { session } = this;
    CADENZA_RULES.forEach((ruleId) => session.scheduler.cancel(ruleId));
    this.at = null;
    const interrupted = this.run != null;
    if (this.run) session.engines.midi.cancelSolo();
    this.run = null;
    if (isCadenzaScene(session.band.scene)) {
      session.band.scene = this.returnScene ?? SCENES[0].id;
      session.applyBand();
    }
    this.returnScene = null;
    if (interrupted) {
      this.store.setState({ cadenzaPhase: 'off', cadenzaAllowed: false, cadenzaResult: null, cadenzaLive: null, audioNotice: '华彩被中断，没有评分' });
    } else if (this.state.cadenzaPhase === 'armed') {
      this.store.setState({ cadenzaBarsToGo: null });
    }
  }

  /**
   * A cue arriving while the cadenza holds the stage. Returns true when it is
   * refused: the soloist takes no cues, and the band neither changes chorus
   * nor stops under it.
   */
  refuses(action) {
    if (!this.active) return false;
    if ((action.type === 'setLevel' || action.type === 'releaseLevel') && action.track === this.lockedSection) return true;
    if (action.type === 'setScene') return true;
    if (action.type === 'setKey' || action.type === 'nextKey') {
      this.store.setState({ audioNotice: '华彩进行中：要等华彩奏完才能转调' });
      return true;
    }
    if (action.type === 'stopPlayback') {
      this.store.setState({ audioNotice: '华彩进行中：要等华彩奏完才能收束' });
      return true;
    }
    return false;
  }

  /** For the debug snapshot. */
  snapshot() {
    const { run } = this;
    return run && {
      ...run,
      cadenza: run.cadenza.id,
      guide: undefined,
      score: run.guide.scorer.score,
      verdicts: run.guide.verdicts,
    };
  }

  /** Forget everything (the session is being disposed). */
  reset() {
    this.run = null;
    this.at = null;
    this.returnScene = null;
  }
}
