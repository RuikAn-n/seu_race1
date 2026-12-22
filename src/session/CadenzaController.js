import { PROJECT } from '../config/project.js';
import { clamp, lerp } from '../lib/math.js';
import { CHORUS_BEATS } from '../score/bigBandScore.js';
import { CADENZA_BEATS, createCadenzaGuide } from '../score/cadenza.js';
import { CADENZAS, DEFAULT_CADENZA, cadenzaById } from '../score/cadenzas.js';
import { SCENES, isCadenzaScene, keyById } from '../score/form.js';
import { performanceControls } from '../score/dynamics.js';
import { secondsPerBeat } from '../transport/musicalTime.js';

const SPB = secondsPerBeat(PROJECT.bpm);
const BAR = SPB * PROJECT.beatsPerBar;
// Covers the steepest ordinary one-bar ramp. Limit sharper changes from
// a late soloist switch or a newly detected beat during the handoff.
const MAX_TEMPO_RATE = 60 / PROJECT.bpm;
// Ease in score time. Both ends have zero slope, even when the MIDI
// service and the conductor deliver updates at different frame rates.
const ease = (fraction) => {
  const t = clamp(fraction, 0, 1);
  return t * t * (3 - 2 * t);
};
/** Scheduler rule ids the cadenza books: its start, the band's return, the soloist rejoining. */
const CADENZA_RULES = ['cadenza', 'cadenza-end'];

/** The cadenza's part of the session state. */
export const initialCadenzaState = () => ({
  randomCadenzas: true,
  randomCadenzaPending: false,
  cadenzaAllowed: false,
  // Who plays it: 'piano' | 'sax' (score/cadenzas.js).
  cadenzaSoloist: DEFAULT_CADENZA,
  // 'off' | 'armed' (waiting for the chosen phrase) | 'playing' | 'done'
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
 * A random solo enters on a phrase boundary, a manual one at the next
 * chorus at least one bar away. There the soloist's section steps out of the band and plays its
 * written part on a clock of its own, while the rest of the band answers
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
    this.drawAt = null;
    this.random = Math.random;
    this.ramp = null;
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
    return this.run?.rejoin == null ? this.run?.cadenza.sectionId ?? null : null;
  }

  /** The section the cues must leave alone: the soloist's, and, until it rejoins, the one under the cadenza. */
  get lockedSection() {
    if (this.run) return this.soloistSection;
    if (!isCadenzaScene(this.session.band.scene)) return null;
    return CADENZAS.find(({ scene }) => scene.id === this.session.band.scene)?.sectionId ?? null;
  }

  /** A pickup gesture can address the returning section on beat one. */
  blocksCue(section, target = -Infinity) {
    if (section !== this.lockedSection) return false;
    return !this.run || target < this.run.startAbs + CADENZA_BEATS * SPB - 1e-6;
  }

  /**
   * Allow the cadenza: at the top of the next chorus the soloist takes eight
   * bars on its own clock while the band answers it. Once it has started
   * it cannot be called off; switching off before that cancels it.
   */
  setAllowed(allowed) {
    if (!this.session.isBand || this.active) return;
    this.drawAt = null;
    this.session.scheduler.cancel('cadenza');
    const cancelled = this.at;
    this.at = null;
    if (!allowed) {
      if (this.ramp?.entering) this.easeBack(this.ramp.returnTempo);
      this.store.setState({ cadenzaAllowed: false, cadenzaPhase: 'off', cadenzaBarsToGo: null, randomCadenzaPending: false });
      this.planDraw({ skip: cancelled });
      return;
    }
    this.store.setState({ cadenzaAllowed: true, cadenzaPhase: 'armed', randomCadenzaPending: false, cadenzaResult: null, cadenzaLive: null, cadenzaVerdicts: [] });
    this.queue();
  }

  /** Choose who plays the cadenza. Not while one is playing; an armed one keeps its place. */
  setSoloist(id) {
    if (this.active || !CADENZAS.some((cadenza) => cadenza.id === id) || id === this.state.cadenzaSoloist) return;
    if (this.ramp?.entering) this.approach(cadenzaById(id));
    this.store.setState({
      cadenzaSoloist: id,
      cadenzaTargetBpm: cadenzaById(id).rubato.bpmAt(0),
      ...(this.state.cadenzaPhase === 'done' ? { cadenzaPhase: 'off', cadenzaResult: null, cadenzaVerdicts: [] } : {}),
    });
  }

  setRandom(enabled) {
    if (enabled === this.state.randomCadenzas) return;
    this.store.setState({ randomCadenzas: enabled });
    this.drawAt = null;
    if (enabled) this.planDraw();
    else if (this.state.randomCadenzaPending) this.setAllowed(false);
  }

  /** First solo after one or two four-bar phrases, then leave at least
   * eight bars for the band. Advance on musical time, including tempo changes. */
  planDraw({ returnedAt, skip } = {}) {
    const { transport, renderer, isBand } = this.session;
    if (!isBand || !transport.running || !this.state.randomCadenzas || this.active
      || this.at != null || this.state.cadenzaPhase === 'armed' || renderer.cutoffAt < Infinity) return;
    const phrase = SPB * PROJECT.beatsPerBar * PROJECT.phraseBars;
    const earliest = returnedAt != null ? returnedAt + 2 * phrase : transport.absolute + 0.5 * phrase;
    const index = Math.ceil(Math.max(earliest, skip == null ? 0 : skip + phrase) / phrase - 1e-6);
    this.drawAt = (index + (this.random() < 0.55 ? 0 : 1)) * phrase;
  }

  /** Book a manual solo on the next chorus, or plan the automatic draw. */
  queue() {
    const { transport, scheduler, renderer } = this.session;
    if (!transport.running || this.at != null) return;
    if (this.state.cadenzaPhase !== 'armed') {
      this.planDraw();
      return;
    }
    const position = transport.advance(renderer.now);
    const chorus = transport.duration;
    let boundary = (Math.floor(position / chorus + 1e-9) + 1) * chorus;
    if (boundary - position < SPB * PROJECT.beatsPerBar) boundary += chorus;
    // If the conductor has already called an ending, leave it armed for
    // the next performance instead of starting a solo on the cutoff.
    if (transport.absolute + boundary - position >= renderer.cutoffAt - 1e-6) return;
    this.at = transport.absolute + (boundary - position);
    scheduler.enqueueAt({ ruleId: 'cadenza', actions: [{ type: 'startCadenza', at: this.at }] }, this.at);
    this.update(renderer.now);
  }

  /** Save the ensemble tempo before slowing down. Switching soloist during
   * the approach retargets the remaining beats without losing that tempo. */
  approach(cadenza) {
    const { params, transport } = this.session;
    this.ramp = {
      entering: true, lastTime: transport.clock, start: transport.absolute, end: this.at,
      from: params.tempo, to: cadenza.rubato.bpmAt(0) / PROJECT.bpm,
      returnTempo: this.ramp?.returnTempo ?? params.tempo,
    };
  }

  /** Start the returning chorus on the actual last tempo, including any
   * correction used to land the backing on the soloist's final downbeat. */
  easeBack(returnTempo) {
    const { params, transport } = this.session;
    this.ramp = {
      entering: false, lastTime: transport.clock, start: transport.absolute, end: transport.absolute + BAR,
      from: params.tempo, to: returnTempo,
    };
  }

  begin(startAbs, when) {
    const { session } = this;
    const cadenza = this.chosen;
    const returnTempo = this.ramp?.returnTempo ?? session.params.tempo;
    this.ramp = null;
    this.at = null;
    session.engines.midi.soloStart = startAbs;
    this.returnScene = session.band.scene;
    const auto = this.state.cameraState !== 'ready';
    this.run = {
      cadenza,
      startAbs,
      startTime: when,
      endTime: when + cadenza.rubato.seconds,
      guide: createCadenzaGuide({ bpm: PROJECT.bpm, cadenza }),
      requested: session.params.tempo,
      entryTempo: session.params.tempo,
      returnTempo,
      rejoin: null,
      auto,
    };
    // No cue tail, tom fill or answer booked in the previous chorus may
    // enter the soloist's space. Keep already played notes until the change.
    session.engines.midi.cancelFigures(() => true, startAbs - 0.001);
    session.band.scene = cadenza.scene.id;
    session.applyBand(when);
    // The soloist plays in the band's key (its articulation key stays where it is).
    const semitones = keyById(session.band.key).semitones;
    const notes = cadenza.perform(when).map((event) => ({
      ...event, sectionId: cadenza.sectionId,
      note: event.keyswitch ? event.note : event.note + semitones,
    }));
    // Stage mix changes are suspended on this channel until the rejoin.
    notes.push({ on: when, channel: cadenza.channel, controller: 7, value: 96 });
    // The breath-controlled alto must not inherit the last section's air.
    // Generate the curve in score beats, then follow the soloist's own rubato.
    if (cadenza.id === 'sax') {
      const line = cadenza.notes.map(({ beat, length, velocity }) => ({
        part: 'alto1', sectionId: 'saxes', channel: cadenza.channel,
        start: beat, duration: length * 0.94, velocity,
      }));
      for (const { start, controller, channel, value } of performanceControls(line)) {
        if (controller === 2) notes.push({ on: when + cadenza.rubato.secondsAt(start), controller, channel, value });
      }
    }
    session.engines.midi.playSolo(notes, cadenza.channel);
    // The band plays one chorus under the soloist, then goes back to its tune.
    session.scheduler.enqueueAt(
      { ruleId: 'cadenza-end', actions: [{ type: 'endCadenza' }] },
      startAbs + CHORUS_BEATS * SPB,
    );
    this.store.setState({
      cadenzaPhase: 'playing',
      randomCadenzaPending: false,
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
    if (!this.run || this.run.rejoin != null) return;
    this.run.rejoin = when;
    this.session.engines.midi.cancelFigures(() => true, this.run.startAbs + CADENZA_BEATS * SPB - 0.001);
    this.session.engines.midi.cancelSolo({ silence: false, when: when - 0.012 });
    this.session.band.scene = this.returnScene ?? SCENES[0].id;
    this.session.applyBand(when);
  }

  /** Follow the written entrance, then let fresh hand beats steer the return. */
  govern(requested, now) {
    const { run, ramp } = this;
    if (ramp) {
      if (!ramp.entering) ramp.to = requested;
      const progress = (this.session.transport.absolute - ramp.start) / (ramp.end - ramp.start);
      const desired = lerp(ramp.from, ramp.to, ease(progress));
      const maxStep = Math.max(0, now - ramp.lastTime) * MAX_TEMPO_RATE;
      ramp.lastTime = now;
      const current = this.session.params.tempo;
      const next = clamp(desired, current - maxStep, current + maxStep);
      if (progress >= 1 && Math.abs(next - ramp.to) < 1e-6) this.ramp = null;
      return next;
    }
    if (!run) return requested;
    // The scheduler books the solo just ahead of its audible downbeat.
    if (now < run.startTime) return run.entryTempo;
    if (!run.auto) run.requested = requested;
    const guided = run.guide.govern(run.requested);
    // The last bar closes the two clocks together. Interpolate into a
    // tempo that spends precisely the remaining beats before the solo ends.
    const remaining = run.endTime - now;
    const left = CADENZA_BEATS - (this.session.transport.absolute - run.startAbs) / SPB;
    // Give the guide one beat to take over instead of jumping to the edge
    // of its allowed tempo range when a fast hand is still beating.
    if (left > CADENZA_BEATS - 1) return lerp(run.entryTempo, guided, ease(CADENZA_BEATS - left));
    if (left > 4) return guided;
    if (remaining <= 0.02 || left <= 0) return this.session.params.tempo;
    const blend = clamp((4 - left) / 2.5, 0, 1);
    return guided * (1 - blend) + clamp(left * SPB / remaining, 0.55, 1.5) * blend;
  }

  /** Follow the soloist: score the band against it, or (no camera) steer the band onto it. */
  update(now) {
    const { session } = this;
    if (this.drawAt != null && this.drawAt - session.transport.absolute <= 2 * PROJECT.beatsPerBar * SPB) {
      const at = this.drawAt;
      this.drawAt = null;
      if (at >= session.renderer.cutoffAt) return;
      this.at = at;
      this.setSoloist(CADENZAS[Math.floor(this.random() * CADENZAS.length)].id);
      this.store.setState({
        cadenzaAllowed: true, cadenzaPhase: 'armed', randomCadenzaPending: true,
        cadenzaResult: null, cadenzaLive: null, cadenzaVerdicts: [],
      });
      session.scheduler.enqueueAt({ ruleId: 'cadenza', actions: [{ type: 'startCadenza', at }] }, at);
    }
    if (this.state.cadenzaPhase === 'armed' && this.at != null) {
      const bars = Math.ceil((this.at - session.transport.absolute) / (SPB * PROJECT.beatsPerBar) - 1e-6);
      this.store.setState({ cadenzaBarsToGo: Math.max(0, bars) });
      if (!this.ramp?.entering && bars === 1) this.approach(this.chosen);
    }
    if (this.ramp) session.setParam('tempo', this.ramp.to);
    const { run } = this;
    if (!run || now < run.startTime) return;
    if (run.rejoin != null && now >= run.rejoin) {
      this.finish();
      return;
    }
    if (now > run.endTime + 0.2) {
      // Catch up after a suspended tab or a late scheduler tick.
      session.scheduler.cancel('cadenza-end');
      this.end(now);
      this.finish();
      return;
    }
    const { rubato } = run.cadenza;
    const soloBeat = Math.min(CADENZA_BEATS, rubato.beatAt(now - run.startTime));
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
    this.returnScene = null;
    this.session.features.resetPulse();
    this.easeBack(run.returnTempo);
    run.guide.finish();
    this.store.setState({
      cadenzaPhase: 'done',
      ...(this.state.audioNotice.startsWith('独奏进行中') || this.state.audioNotice.startsWith('华彩进行中')
        ? { audioNotice: '' } : {}),
      cadenzaAllowed: false,
      cadenzaBeat: CADENZA_BEATS,
      cadenzaBandBeat: CADENZA_BEATS,
      cadenzaAssist: 'free',
      cadenzaVerdicts: [...run.guide.verdicts],
      cadenzaResult: run.auto ? { demo: true, who: run.cadenza.who } : {
        ...run.guide.scorer.result(),
        who: run.cadenza.who,
        steady: run.guide.verdicts.filter(({ kind }) => kind === 'steady').length,
      },
    });
    this.planDraw({ returnedAt: run.startAbs + CADENZA_BEATS * SPB });
  }

  /** The performance stopped: an unfinished cadenza is lost; an armed one waits for the next start. */
  abort({ ending = false } = {}) {
    const { session } = this;
    CADENZA_RULES.forEach((ruleId) => session.scheduler.cancel(ruleId));
    this.at = null;
    this.drawAt = null;
    const interrupted = this.run != null;
    const returnTempo = this.run?.returnTempo ?? this.ramp?.returnTempo ?? this.ramp?.to;
    this.ramp = null;
    if (this.run) session.engines.midi.cancelSolo();
    this.run = null;
    if (isCadenzaScene(session.band.scene)) {
      session.band.scene = this.returnScene ?? SCENES[0].id;
      session.applyBand();
    }
    this.returnScene = null;
    // A cutoff is booked before the last beat sounds. Don't snap back
    // while that beat is still audible.
    if (returnTempo != null) {
      if (ending) this.easeBack(returnTempo);
      else session.setParam('tempo', returnTempo, { force: true });
    }
    if (interrupted) {
      session.features.resetPulse();
      this.store.setState({ cadenzaPhase: 'off', cadenzaAllowed: false, cadenzaResult: null, cadenzaLive: null, audioNotice: '华彩被中断，没有评分' });
    } else if (this.state.randomCadenzaPending) {
      this.store.setState({ cadenzaPhase: 'off', cadenzaAllowed: false, randomCadenzaPending: false, cadenzaBarsToGo: null });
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
    this.ramp = null;
    this.drawAt = null;
    this.run = null;
    this.at = null;
    this.returnScene = null;
  }
}
