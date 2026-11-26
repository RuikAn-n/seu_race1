import { DrawingUtils, HandLandmarker } from '@mediapipe/tasks-vision';
import { CONDUCTING, HAND_TRACKING, LOOP_SECONDS, PARAMS, PROJECT, TRACKS } from '../config/project.js';
import { BIG_BAND_SECTIONS, DRUM_CHANNEL, MAX_LEVEL, TIERS, tierFor } from '../config/bigBand.js';
import { createFeatureExtractor } from '../features/handFeatures.js';
import { createSideStabiliser } from '../features/handSides.js';
import { HandTracker } from '../input/HandTracker.js';
import { clamp } from '../lib/math.js';
import { createStore } from '../lib/store.js';
import { startAudioRecording } from '../export/AudioRecorder.js';
import { createMidiRecording } from '../export/midiRecording.js';
import { encodeWav } from '../export/wav.js';
import { MidiRenderer } from '../renderers/MidiRenderer.js';
import { StemRenderer } from '../renderers/StemRenderer.js';
import { createRuleEngine, validateRules } from '../rules/ruleEngine.js';
import { PRESET_BY_ENGINE } from '../rules/presets.js';
import { Scheduler } from '../scheduler/Scheduler.js';
import { BAND_EVENTS, CHORUS_BEATS, DRUM, variantOf } from '../score/bigBandScore.js';
import { CADENZA_SCENE, SCENES } from '../score/form.js';
import {
  CADENZA_SECONDS, TEMPO_MAP, beatAt, bpmAt, cadenzaPerformance, createCadenzaGuide,
} from '../score/cadenza.js';
import { secondsPerBeat } from '../transport/musicalTime.js';
import { Transport } from '../transport/Transport.js';

const START_LEAD_SECONDS = 0.03;
const JOIN_LEAD_SECONDS = 0.02;
const PLAYHEAD_UI_INTERVAL_MS = 40;
const TRAIL_LENGTH = 26;
const SWING = 0.62;
const PARAM_UI_THRESHOLD = 0.006;
const METER_UI_THRESHOLD = 0.008;
/** Longest take kept in memory (seconds). */
const MAX_TAKE_SECONDS = 300;

const SECTION_IDS = BIG_BAND_SECTIONS.map((section) => section.id);
/** The section that plays the cadenza, and its MIDI channel. */
const SOLOIST = 'piano';
const SOLOIST_CHANNEL = BIG_BAND_SECTIONS.find(({ id }) => id === SOLOIST).parts[0].channel;
const CADENZA_RULES = ['cadenza', 'cadenza-end', 'cadenza-piano'];
const SPB = secondsPerBeat(PROJECT.bpm);

const initialBand = () => ({ scene: SCENES[0].id, tier: tierFor(PARAMS.energy.initial, null), pins: {} });
const levelsOf = ({ tier, pins }) =>
  Object.fromEntries(SECTION_IDS.map((id) => [id, pins[id] ?? TIERS[tier].levels[id]]));

const initialState = () => ({
  engine: 'stems',
  // ── big band ──
  energy: PARAMS.energy.initial,
  tier: initialBand().tier,
  pendingTier: null,
  scene: initialBand().scene,
  pendingScene: null,
  levels: levelsOf(initialBand()),
  pendingLevels: {},
  pins: {},
  bar: 0,
  beat: 0,
  conductedBeat: null,
  pulseCount: 0,
  beatSize: null,
  leftZone: null,
  // The cue being held but not yet given: rule id and how far along (0..1, in tenths).
  armingRule: '',
  armingProgress: 0,
  standby: false,
  countIn: 0,
  recording: false,
  // A take of the performance being recorded for download, and how long so far.
  takeRecording: false,
  takeSeconds: 0,
  // The beating hand fills so much of the picture that its strokes leave the frame.
  tooClose: false,
  tracks: TRACKS,
  midiSupported: MidiRenderer.supported,
  midiPorts: [],
  midiPortId: null,
  midiConnecting: false,
  selectedTrackIds: TRACKS.map((track) => track.id),
  activeTrackIds: [],
  isPlaying: false,
  tempo: PARAMS.tempo.initial,
  volume: PARAMS.volume.initial,
  playhead: 0,
  rightSpeed: 0,
  leftHeight: 0.52,
  beatBpm: null,
  cameraState: 'idle',
  cameraMessage: '摄像头未连接',
  modelState: 'idle',
  trackerBackend: null,
  inferenceMs: null,
  handState: { left: false, right: false, count: 0 },
  gestureLabel: '等待摄像头',
  audioNotice: '',
  presetLabel: PRESET_BY_ENGINE.stems.label,
  lastTrigger: null,
  // Comma-joined rule ids (strings keep store updates cheap to compare).
  activeRules: '',
  pendingRules: '',
  leftPose: '',
  loopSeconds: LOOP_SECONDS,
  // ── piano cadenza ──
  cadenzaAllowed: false,
  // 'off' | 'armed' (waiting for the next chorus) | 'playing' | 'done'
  cadenzaPhase: 'off',
  cadenzaBarsToGo: null,
  // Beats from the top of the cadenza: where the soloist is, and where the band is.
  cadenzaBeat: 0,
  cadenzaBandBeat: 0,
  cadenzaTargetBpm: TEMPO_MAP[0][1],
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

const gestureLabelFor = (left, right, engine) => {
  if (right && left) return '双手 · 指挥中';
  if (right) return engine === 'midi' ? '右手 · 打拍' : '右手 · 速度';
  if (left) return engine === 'midi' ? '左手 · 提示' : '左手 · 音量';
  return '等待手势';
};

const LOOP_BY_ENGINE = {
  stems: LOOP_SECONDS,
  midi: CHORUS_BEATS * SPB,
};

/**
 * Wires the layers together:
 *
 *   HandTracker ─► FeatureExtractor ─► RuleEngine ─► params / intents
 *                                                     │         │
 *                                     setParam ◄──────┘         ▼
 *                                         │                 Scheduler (quantize)
 *                                         ▼                     │
 *                              Transport + StemRenderer ◄───────┘
 *
 * With the big band (MIDI engine) the conductor does not switch tracks on and
 * off: every section has three written passages and the session decides which
 * one each plays. `band.tier` follows how much the conductor asks for and sets
 * all sections at once; a cue aimed at one section pins it to a level of its
 * own until the band is taken to either extreme. All of it lands on a bar
 * line, so the band changes together.
 *
 * React only reads `session.store` and calls the public commands below.
 */
export class ConductorSession {
  constructor() {
    this.store = createStore(initialState());
    this.params = Object.fromEntries(Object.entries(PARAMS).map(([name, spec]) => [name, spec.initial]));
    this.band = initialBand();
    this.requestedTier = this.band.tier;

    this.transport = new Transport(PROJECT, LOOP_SECONDS);
    this.engines = {
      stems: new StemRenderer({ tracks: TRACKS, loopSeconds: LOOP_SECONDS }),
      midi: new MidiRenderer({
        sections: BIG_BAND_SECTIONS,
        events: BAND_EVENTS,
        transport: this.transport,
        secondsPerBeat: SPB,
        loopSeconds: LOOP_BY_ENGINE.midi,
      }),
    };
    this.renderer.setVolume(this.params.volume);
    this.engines.midi.onPortsChanged = () => this.syncMidiPorts();
    this.scheduler = new Scheduler({
      transport: this.transport,
      project: PROJECT,
      now: () => this.renderer.now,
      dispatch: (intent, when) => this.executeIntent(intent, when),
    });

    const tracks = [...TRACKS, ...BIG_BAND_SECTIONS].map((track) => track.id);
    this.ruleEngines = Object.fromEntries(Object.entries(PRESET_BY_ENGINE).map(([engine, preset]) =>
      [engine, createRuleEngine(validateRules(preset.rules, { params: PARAMS, tracks }))]));
    this.applyBand();
    this.features = createFeatureExtractor();
    this.sides = createSideStabiliser();
    this.tracker = new HandTracker(HAND_TRACKING);

    this.stream = null;
    this.video = null;
    this.canvas = null;
    this.drawingUtils = null;
    this.playheadFrame = 0;
    this.playheadUiTick = 0;
    this.inferenceUiTick = 0;
    this.trail = [];
    this.countIn = 0;
    /** A final cut-off waiting for the end of its bar (setTimeout id), or null. */
    this.cutoffTimer = null;
    /** The cadenza being played: when it started, and how the band is doing. */
    this.cadenza = null;
    /** Where the armed cadenza will start (unwrapped transport position). */
    this.cadenzaAt = null;
    /** The chorus the band goes back to after the cadenza. */
    this.cadenzaReturn = null;
  }

  get state() {
    return this.store.getState();
  }

  get renderer() {
    return this.engines[this.state.engine];
  }

  get ruleEngine() {
    return this.ruleEngines[this.state.engine];
  }

  get isBand() {
    return this.state.engine === 'midi';
  }

  get trackIds() {
    return this.state.tracks.map((track) => track.id);
  }

  // ── sound engine ──────────────────────────────────────────────────────

  /** 'stems' = bundled audio loops (works anywhere); 'midi' = big band via Web MIDI. */
  async setEngine(engine) {
    if (engine === this.state.engine || this.state.midiConnecting) return;
    if (this.take) {
      this.store.setState({ audioNotice: '正在录制，请先停止录制再切换音源' });
      return;
    }

    if (engine === 'midi') {
      this.store.setState({ midiConnecting: true, audioNotice: '' });
      try {
        await this.engines.midi.connect();
      } catch (error) {
        console.error(error);
        this.store.setState({ midiConnecting: false, audioNotice: 'MIDI 访问被拒绝，继续使用内置音轨' });
        return;
      }
      this.store.setState({ midiConnecting: false });
      this.syncMidiPorts();
      if (!this.engines.midi.portId) {
        this.store.setState({ audioNotice: '没有可用的 MIDI 端口，请先启用 IAC 驱动程序。继续使用内置音轨' });
        return;
      }
    }

    if (this.state.isPlaying) this.stopPlayback(false);
    this.ruleEngine.reset();
    const tracks = engine === 'midi' ? BIG_BAND_SECTIONS : TRACKS;
    this.transport.setDuration(LOOP_BY_ENGINE[engine]);
    this.store.setState({
      engine,
      tracks,
      loopSeconds: LOOP_BY_ENGINE[engine],
      playhead: 0,
      selectedTrackIds: tracks.map((track) => track.id),
      activeTrackIds: [],
      audioNotice: '',
      presetLabel: PRESET_BY_ENGINE[engine].label,
      standby: false,
      bar: 0,
      beat: 0,
      cadenzaAllowed: false,
      cadenzaPhase: 'off',
      cadenzaBarsToGo: null,
      cadenzaResult: null,
    });
    this.renderer.setVolume(this.params.volume);
    this.renderer.setTempo(this.params.tempo);
  }

  selectMidiPort(id) {
    if (this.state.isPlaying) this.stopPlayback(false);
    this.engines.midi.selectPort(id);
    this.syncMidiPorts();
  }

  syncMidiPorts() {
    const midi = this.engines.midi;
    this.store.setState({ midiPorts: midi.listPorts(), midiPortId: midi.portId });
    if (this.state.engine === 'midi' && !midi.portId) {
      if (this.state.isPlaying) this.stopPlayback(false);
      this.store.setState({ audioNotice: 'MIDI 端口已断开，请重新选择' });
    }
  }

  // ── parameters ────────────────────────────────────────────────────────

  setParam(name, value, { force = false } = {}) {
    const spec = PARAMS[name];
    if (!spec) return;
    let next = clamp(value, spec.min, spec.max);
    // Under the cadenza the conductor's tempo is a request: the guide keeps the band near the soloist.
    const run = this.cadenza;
    if (name === 'tempo' && run && this.renderer.now >= run.startTime) {
      run.requested = next;
      next = clamp(run.guide.govern(next), spec.min, spec.max);
    }
    this.params[name] = next;

    if (name === 'tempo') {
      this.transport.setTempo(next, this.renderer.now);
      this.renderer.setTempo(next);
    } else if (name === 'volume') {
      this.renderer.setVolume(next);
    } else if (name === 'energy') {
      this.requestTier(tierFor(next, this.requestedTier));
    }

    const shown = this.state[name];
    if (force || Math.abs(shown - next) > PARAM_UI_THRESHOLD) this.store.setState({ [name]: next });
  }

  setVolumeManual(value) {
    this.setParam('volume', value, { force: true });
  }

  // ── big band: who plays what ──────────────────────────────────────────

  /** Send every section the passage it should be on from context time `when`. */
  applyBand(when) {
    const levels = levelsOf(this.band);
    SECTION_IDS.forEach((id) => {
      // While the soloist plays, its section is the soloist's, whatever the band does.
      const variant = id === SOLOIST && this.cadenza ? null : variantOf(this.band.scene, levels[id]);
      this.engines.midi.setVariant(id, variant, when);
    });
    this.store.setState({ levels, pins: this.band.pins, tier: this.band.tier, scene: this.band.scene });
  }

  /** The whole band moves to `tier` on the next bar line. */
  requestTier(tier) {
    if (tier === this.requestedTier) return;
    const rising = tier > this.requestedTier;
    this.requestedTier = tier;
    const arrival = this.scheduler.enqueue({ ruleId: 'tier', quantize: 'bar', actions: [{ type: 'setTier', tier }] });
    if (rising && arrival != null) this.announceArrival(arrival, tier);
    this.syncPendingRules();
  }

  setTierManual(tier) {
    this.setParam('energy', (tier + 0.5) / TIERS.length, { force: true });
  }

  /** The drummer hears a lift coming: a fill into the bar line and a crash on it. */
  announceArrival(arrival, tier) {
    const midi = this.engines.midi;
    if (!this.isBand || !this.transport.running || levelsOf(this.band).drums === 0) return;
    this.transport.advance(midi.now);
    const beatsLeft = (arrival - this.transport.absolute) / SPB;
    const level = 62 + tier * 8;
    const fill = [
      [-2, DRUM.snare, -6], [-2 + SWING, DRUM.snare, -2], [-1, DRUM.tomHigh, 0], [-1 + SWING, DRUM.tomLow, 5],
    ].filter(([beat]) => -beat < beatsLeft - 0.1);
    const notes = [...fill, [0, DRUM.crash, 12], [0, DRUM.kick, 4]].map(([beat, note, accent]) => ({
      at: arrival + beat * SPB,
      duration: (beat === 0 ? 0.75 : 0.25) * SPB,
      channel: DRUM_CHANNEL,
      note,
      velocity: level + accent,
      sectionId: 'drums',
    }));
    midi.scheduleOneShots(notes);
  }

  /**
   * Put one section on a passage of the conductor's choosing (0 = rest). It
   * stays there, whatever the rest of the band does, until it is released.
   */
  setSectionLevel(sectionId, level) {
    if (!SECTION_IDS.includes(sectionId)) return;
    this.scheduler.enqueue({
      ruleId: `manual-${sectionId}`,
      quantize: level === 0 ? 'beat' : 'bar',
      actions: [{ type: 'setLevel', track: sectionId, level: clamp(Math.round(level), 0, MAX_LEVEL) }],
    });
    this.syncPendingRules();
  }

  /** Hand a section back to the band: it follows the tiers again. */
  releaseSection(sectionId) {
    this.scheduler.enqueue({ ruleId: `manual-${sectionId}`, quantize: 'bar', actions: [{ type: 'releaseLevel', track: sectionId }] });
    this.syncPendingRules();
  }

  setScene(scene) {
    if (!SCENES.some(({ id }) => id === scene) || this.inCadenza) return;
    this.scheduler.enqueue({ ruleId: `scene-${scene}`, quantize: 'phrase', actions: [{ type: 'setScene', scene }] });
    this.syncPendingRules();
  }

  // ── big band: the piano cadenza ───────────────────────────────────────

  /** The band is under the cadenza, or the soloist is still playing. */
  get inCadenza() {
    return this.cadenza != null || this.band.scene === CADENZA_SCENE.id;
  }

  /**
   * Allow the cadenza: at the top of the next chorus the piano takes eight bars
   * on its own clock while the band pads under it. Once it has started it
   * cannot be called off; switching off before that cancels it.
   */
  setCadenzaAllowed(allowed) {
    if (!this.isBand || this.inCadenza) return;
    this.scheduler.cancel('cadenza');
    this.cadenzaAt = null;
    if (!allowed) {
      this.store.setState({ cadenzaAllowed: false, cadenzaPhase: 'off', cadenzaBarsToGo: null });
      return;
    }
    this.store.setState({ cadenzaAllowed: true, cadenzaPhase: 'armed', cadenzaResult: null, cadenzaLive: null, cadenzaVerdicts: [] });
    this.queueCadenza();
  }

  /** Book the armed cadenza for the next chorus top at least a bar away. */
  queueCadenza() {
    if (!this.transport.running || this.state.cadenzaPhase !== 'armed' || this.cadenzaAt != null) return;
    const position = this.transport.advance(this.renderer.now);
    const chorus = this.transport.duration;
    let boundary = (Math.floor(position / chorus + 1e-9) + 1) * chorus;
    if (boundary - position < SPB * PROJECT.beatsPerBar) boundary += chorus;
    this.cadenzaAt = this.transport.absolute + (boundary - position);
    this.scheduler.enqueueAt({ ruleId: 'cadenza', actions: [{ type: 'startCadenza', at: this.cadenzaAt }] }, this.cadenzaAt);
    this.updateCadenza(this.renderer.now);
  }

  beginCadenza(startAbs, when) {
    this.cadenzaAt = null;
    this.cadenzaReturn = this.band.scene;
    const auto = this.state.cameraState !== 'ready';
    this.cadenza = {
      startAbs,
      startTime: when,
      endTime: when + CADENZA_SECONDS,
      guide: createCadenzaGuide({ bpm: PROJECT.bpm }),
      requested: this.params.tempo,
      auto,
    };
    this.band.scene = CADENZA_SCENE.id;
    this.applyBand(when);
    this.engines.midi.playSolo(cadenzaPerformance(when, SOLOIST_CHANNEL), SOLOIST_CHANNEL);
    // The band plays one chorus under the soloist, then goes back to its tune.
    this.scheduler.enqueueAt(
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
    });
  }

  /** Follow the soloist: score the band against it, or (no camera) steer the band onto it. */
  updateCadenza(now) {
    const { cadenzaPhase } = this.state;
    if (cadenzaPhase === 'armed' && this.cadenzaAt != null) {
      const bars = Math.ceil((this.cadenzaAt - this.transport.absolute) / (SPB * PROJECT.beatsPerBar) - 1e-6);
      this.store.setState({ cadenzaBarsToGo: Math.max(0, bars) });
    }
    const run = this.cadenza;
    if (!run || now < run.startTime) return;
    if (now >= run.endTime) {
      this.finishCadenza();
      return;
    }
    const soloBeat = beatAt(now - run.startTime);
    const bandBeat = (this.transport.absolute - run.startAbs) / SPB;
    const drift = bandBeat - soloBeat;
    // No camera: nobody to follow the soloist but the band itself.
    if (run.auto) run.requested = (bpmAt(soloBeat) / PROJECT.bpm) * (1 - clamp(drift * 0.25, -0.08, 0.08));
    const verdict = run.guide.step({ soloBeat, drift, requested: run.requested });
    // Re-apply the conductor's last request: the walls move as the band drifts,
    // even when the hand has stopped beating.
    const requested = run.requested;
    this.setParam('tempo', requested);
    const governed = this.params.tempo;
    const assist = run.guide.calibrating ? 'calibrate' : Math.abs(governed - requested) > 0.005 ? 'limit' : 'free';
    this.store.setState({
      cadenzaBeat: Math.round(soloBeat * 20) / 20,
      cadenzaBandBeat: Math.round(bandBeat * 20) / 20,
      cadenzaTargetBpm: Math.round(bpmAt(soloBeat)),
      cadenzaRequestedBpm: Math.round(requested * PROJECT.bpm),
      cadenzaLive: run.guide.scorer.score,
      cadenzaAssist: assist,
      ...(verdict ? { cadenzaVerdicts: [...run.guide.verdicts] } : {}),
    });
  }

  finishCadenza() {
    const run = this.cadenza;
    this.cadenza = null;
    this.engines.midi.cancelSolo({ silence: false });
    run.guide.finish();
    this.store.setState({
      cadenzaPhase: 'done',
      cadenzaAllowed: false,
      cadenzaBeat: 32,
      cadenzaAssist: 'free',
      cadenzaVerdicts: [...run.guide.verdicts],
      cadenzaResult: run.auto ? { demo: true } : {
        ...run.guide.scorer.result(),
        steady: run.guide.verdicts.filter(({ kind }) => kind === 'steady').length,
      },
    });
    // The pianist rejoins the band on the next bar line.
    this.scheduler.enqueue({ ruleId: 'cadenza-piano', quantize: 'bar', actions: [{ type: 'refreshBand' }] });
  }

  /** The performance stopped: an unfinished cadenza is lost; an armed one waits for the next start. */
  abortCadenza() {
    CADENZA_RULES.forEach((ruleId) => this.scheduler.cancel(ruleId));
    this.cadenzaAt = null;
    const interrupted = this.cadenza != null;
    if (this.cadenza) this.engines.midi.cancelSolo();
    this.cadenza = null;
    if (this.band.scene === CADENZA_SCENE.id) {
      this.band.scene = this.cadenzaReturn ?? SCENES[0].id;
      this.applyBand();
    }
    this.cadenzaReturn = null;
    if (interrupted) {
      this.store.setState({ cadenzaPhase: 'off', cadenzaAllowed: false, cadenzaResult: null, cadenzaLive: null, audioNotice: '华彩被中断，没有评分' });
    } else if (this.state.cadenzaPhase === 'armed') {
      this.store.setState({ cadenzaBarsToGo: null });
    }
  }

  // ── big band: starting on the conductor's beat ────────────────────────

  /**
   * Wait for a count-in: the conductor beats one bar and the band enters on
   * the following downbeat, at the tempo that was shown.
   */
  armCountIn() {
    if (!this.isBand) return;
    if (this.state.standby) {
      this.store.setState({ standby: false, countIn: 0 });
      return;
    }
    if (this.state.cameraState !== 'ready') {
      this.store.setState({ audioNotice: '先启动摄像头，再用右手打一小节预备拍' });
      return;
    }
    if (this.state.isPlaying) this.stopPlayback(true);
    this.countIn = 0;
    this.store.setState({ standby: true, countIn: 0, audioNotice: '' });
  }

  handlePulse(frame) {
    const { pulseBpm, beatInBar } = frame.features;
    const now = this.renderer.now;
    const ictusAt = (frame.events.pulseTime - CONDUCTING.gestureLatencyMs) / 1000;
    this.store.setState({ pulseCount: this.state.pulseCount + 1 });

    if (this.state.standby) {
      this.countIn += 1;
      this.store.setState({ countIn: this.countIn });
      const lastBeat = beatInBar === PROJECT.beatsPerBar || (beatInBar == null && this.countIn >= CONDUCTING.countInBeats);
      if (!pulseBpm || !lastBeat) return;
      this.setParam('tempo', pulseBpm / PROJECT.bpm, { force: true });
      this.store.setState({ standby: false });
      void this.startPlayback({ when: Math.max(now + START_LEAD_SECONDS, ictusAt + 60 / pulseBpm), fromTop: true });
      return;
    }

    if (!this.transport.running || !pulseBpm) return;
    // Where was the band when the hand touched the beat? Lean the tempo so the
    // next beat lands closer; the tempo rule then eases it back to the pulse.
    this.transport.advance(now);
    const beats = (this.transport.absolute - Math.max(0, now - ictusAt) * this.transport.tempo) / SPB;
    const ahead = beats - Math.round(beats);
    if (Math.abs(ahead) < 0.4) {
      this.setParam('tempo', this.params.tempo * (1 - clamp(ahead * CONDUCTING.phaseGain, -0.1, 0.1)));
    }
  }

  // ── transport ─────────────────────────────────────────────────────────

  async togglePlayback() {
    const { selectedTrackIds, isPlaying } = this.state;
    if (!selectedTrackIds.length) {
      this.store.setState({ audioNotice: '至少选择一条音轨后才能播放' });
      return;
    }
    if (isPlaying) {
      this.stopPlayback(false);
      return;
    }
    await this.startPlayback();
  }

  /** `when` (context time) lets a count-in place the downbeat; `fromTop` rewinds first. */
  async startPlayback({ when: requested, fromTop = false } = {}) {
    if (this.state.isPlaying) return;
    // A cut-off asked of an earlier performance must not end this one.
    this.cancelCutoff();
    if (fromTop) this.transport.stop(this.renderer.now, true);
    this.store.setState({ audioNotice: this.isBand ? '' : '正在解析音轨…', standby: false });
    try {
      await this.renderer.ready();
      const trackIds = this.trackIds.filter((id) => this.state.selectedTrackIds.includes(id));
      await Promise.all(trackIds.map((id) => this.renderer.load(id)));

      const now = this.renderer.now;
      const when = Math.max(requested ?? 0, now + START_LEAD_SECONDS);
      const position = this.transport.start(now, when);
      trackIds.forEach((id) => this.renderer.start(id, position, when));

      this.startPlayheadLoop();
      this.store.setState({
        isPlaying: true,
        audioNotice: '',
        activeTrackIds: this.renderer.activeTrackIds(),
      });
      if (this.isBand) this.queueCadenza();
    } catch (error) {
      console.error(error);
      this.transport.stop(this.renderer.now);
      this.renderer.stopAll({ immediate: true });
      this.stopPlayheadLoop();
      this.store.setState({ audioNotice: this.state.engine === 'midi' ? 'MIDI 端口不可用，请检查连接' : '音轨加载失败，请检查本地音频文件', activeTrackIds: [] });
    }
  }

  stopPlayback(resetPosition = false) {
    this.cancelCutoff();
    // Before the flush: a cadenza still waiting must not start now.
    this.abortCadenza();
    const position = this.transport.stop(this.renderer.now, resetPosition);
    this.scheduler.flush();
    this.stopPlayheadLoop();
    this.renderer.stopAll();
    this.store.setState({
      isPlaying: false,
      playhead: clamp(position / this.transport.duration, 0, 1),
      activeTrackIds: [],
      ...this.barBeat(position),
    });
    // With no camera there is nobody left to give a tempo: the next start is at
    // the written tempo, not at whatever the last conductor left behind.
    if (this.state.cameraState !== 'ready') this.setParam('tempo', 1, { force: true });
    this.syncPendingRules();
  }

  /** Forget a cut-off that is still waiting for its bar line. */
  cancelCutoff() {
    if (this.cutoffTimer == null) return;
    clearTimeout(this.cutoffTimer);
    this.cutoffTimer = null;
  }

  barBeat(position) {
    const beats = Math.floor(position / SPB + 1e-6);
    return { bar: Math.floor(beats / PROJECT.beatsPerBar), beat: beats % PROJECT.beatsPerBar };
  }

  startPlayheadLoop() {
    if (this.playheadFrame) return;
    const frame = (time) => {
      if (!this.transport.running) {
        this.playheadFrame = 0;
        return;
      }
      if (time - this.playheadUiTick > PLAYHEAD_UI_INTERVAL_MS) {
        const position = this.transport.advance(this.renderer.now);
        this.store.setState({ playhead: clamp(position / this.transport.duration, 0, 1), ...this.barBeat(position) });
        if (this.isBand) this.updateCadenza(this.renderer.now);
        this.playheadUiTick = time;
      }
      this.playheadFrame = requestAnimationFrame(frame);
    };
    this.playheadFrame = requestAnimationFrame(frame);
  }

  stopPlayheadLoop() {
    if (this.playheadFrame) cancelAnimationFrame(this.playheadFrame);
    this.playheadFrame = 0;
  }

  // ── tracks ────────────────────────────────────────────────────────────

  toggleTrack(trackId) {
    if (this.isBand) {
      // A section of the band is never switched off; it is cut, or given back to the band.
      if (this.state.levels[trackId] > 0) this.setSectionLevel(trackId, 0);
      else if (TIERS[this.band.tier].levels[trackId] > 0) this.releaseSection(trackId);
      else this.setSectionLevel(trackId, 1);
      return undefined;
    }
    const enabled = this.state.selectedTrackIds.includes(trackId);
    return this.setTrackEnabled(trackId, !enabled);
  }

  /**
   * Arm or disarm a track. While playing, an armed track joins at `when`
   * (default: right away) in phase with the transport.
   */
  async setTrackEnabled(trackId, enabled, when) {
    if (!this.trackIds.includes(trackId)) return;
    const selected = this.state.selectedTrackIds;
    if (selected.includes(trackId) === enabled) return;

    const nextSelected = enabled
      ? this.trackIds.filter((id) => id === trackId || selected.includes(id))
      : selected.filter((id) => id !== trackId);
    this.store.setState({ selectedTrackIds: nextSelected, audioNotice: '' });

    if (!enabled) {
      this.renderer.stop(trackId, { when });
      if (nextSelected.length === 0 && this.state.isPlaying) this.stopPlayback(false);
      else this.store.setState({ activeTrackIds: this.renderer.activeTrackIds() });
      return;
    }

    if (!this.state.isPlaying) return;

    const needsLoad = !this.renderer.isLoaded(trackId);
    if (needsLoad) this.store.setState({ audioNotice: '正在载入音轨…' });
    try {
      await this.renderer.ready();
      await this.renderer.load(trackId);
      // The user may have disarmed the track or stopped while it loaded.
      if (!this.state.selectedTrackIds.includes(trackId) || !this.transport.running) return;

      const now = this.renderer.now;
      const joinAt = Math.max(when ?? 0, now + JOIN_LEAD_SECONDS);
      this.renderer.start(trackId, this.transport.positionAt(joinAt, now), joinAt);
      this.store.setState({ audioNotice: '', activeTrackIds: this.renderer.activeTrackIds() });
    } catch (error) {
      console.error(error);
      this.store.setState({ audioNotice: '音轨加载失败，请检查本地音频文件' });
    }
  }

  // ── rule intents ──────────────────────────────────────────────────────

  executeIntent(intent, when) {
    intent.actions.forEach((action) => {
      // The cadenza, once begun, is played to the end: the soloist takes no
      // cues, and the band neither changes chorus nor stops under it.
      if (this.inCadenza) {
        if ((action.type === 'setLevel' || action.type === 'releaseLevel') && action.track === SOLOIST) return;
        if (action.type === 'setScene') return;
        if (action.type === 'stopPlayback') {
          this.store.setState({ audioNotice: '华彩进行中：要等华彩奏完才能收束' });
          return;
        }
      }
      switch (action.type) {
        case 'startCadenza':
          this.beginCadenza(action.at, when);
          break;
        case 'endCadenza':
          this.band.scene = this.cadenzaReturn ?? SCENES[0].id;
          this.cadenzaReturn = null;
          this.applyBand(when);
          break;
        case 'refreshBand':
          this.applyBand(when);
          break;
        case 'enableTrack':
          this.setTrackEnabled(action.track, true, when);
          break;
        case 'disableTrack':
          this.setTrackEnabled(action.track, false, when);
          break;
        case 'toggleTrack':
          this.setTrackEnabled(action.track, !this.state.selectedTrackIds.includes(action.track), when);
          break;
        case 'setParam':
          this.setParam(action.target, action.value, { force: true });
          break;
        case 'setLevel':
          this.band.pins = { ...this.band.pins, [action.track]: action.level };
          this.applyBand(when);
          break;
        case 'releaseLevel': {
          const { [action.track]: released, ...pins } = this.band.pins;
          this.band.pins = pins;
          this.applyBand(when);
          break;
        }
        case 'setTier':
          this.band.tier = action.tier;
          // Taking the whole band to a whisper or to the shout takes everyone along.
          if (action.tier === 0 || action.tier === TIERS.length - 1) this.band.pins = {};
          this.applyBand(when);
          break;
        case 'setScene':
          this.band.scene = action.scene;
          this.applyBand(when);
          break;
        case 'releaseAll':
          this.band.pins = {};
          this.applyBand(when);
          break;
        case 'stopPlayback':
          // Let the bar finish sounding, then put the band down.
          if (this.transport.running) {
            this.cancelCutoff();
            this.cutoffTimer = setTimeout(() => {
              this.cutoffTimer = null;
              this.stopPlayback(true);
            }, Math.max(0, (when - this.renderer.now) * 1000));
          }
          break;
        default:
          console.warn('[ConductorSession] unknown action', action);
      }
    });
    this.syncPendingRules();
    if (intent.ruleId) this.store.setState({ lastTrigger: { ruleId: intent.ruleId, at: when } });
  }

  syncPendingRules() {
    const intents = this.scheduler.pendingIntents();
    const pending = intents.map((intent) => intent.ruleId).filter(Boolean);
    const actions = intents.flatMap((intent) => intent.actions);
    const last = (type) => actions.filter((action) => action.type === type).at(-1);
    const pendingLevels = {};
    actions.forEach((action) => {
      if (action.type === 'setLevel') pendingLevels[action.track] = action.level;
      if (action.type === 'releaseLevel') pendingLevels[action.track] = TIERS[this.band.tier].levels[action.track];
    });
    const same = JSON.stringify(pendingLevels) === JSON.stringify(this.state.pendingLevels);
    this.store.setState({
      pendingRules: [...new Set(pending)].join(','),
      pendingTier: last('setTier')?.tier ?? null,
      pendingScene: last('setScene')?.scene ?? null,
      ...(same ? {} : { pendingLevels }),
    });
  }

  // ── camera & gestures ─────────────────────────────────────────────────

  async startCamera(video, canvas) {
    const { cameraState } = this.state;
    if (cameraState === 'ready' || cameraState === 'loading') return;

    if (!navigator.mediaDevices?.getUserMedia) {
      this.store.setState({ cameraState: 'error', cameraMessage: '当前浏览器不支持摄像头' });
      return;
    }

    this.store.setState({ cameraState: 'loading', cameraMessage: '正在连接摄像头', audioNotice: '' });
    this.video = video;
    this.canvas = canvas;

    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        // A high frame rate matters more than detail: it shortens the exposure, so a
        // moving hand is less of a smear, and gives the tracker more frames to work with.
        video: { facingMode: 'user', width: { ideal: 960 }, height: { ideal: 540 }, frameRate: { ideal: 60 } },
        audio: false,
      });
      this.stream = stream;
      video.srcObject = stream;
      await video.play();

      if (!this.tracker.backend) this.store.setState({ modelState: 'loading' });
      const backend = await this.tracker.init();

      this.store.setState({
        modelState: 'ready',
        trackerBackend: backend,
        cameraState: 'ready',
        cameraMessage: '实时识别中',
        gestureLabel: '等待手势',
      });
      this.tracker.start(video, (frame) => this.handleHandFrame(frame));
    } catch (error) {
      console.error(error);
      this.releaseStream();
      this.store.setState({
        cameraState: 'error',
        cameraMessage: error?.name === 'NotAllowedError' ? '摄像头权限被拒绝' : '摄像头启动失败',
        gestureLabel: '请检查摄像头',
        modelState: this.tracker.backend ? 'ready' : 'idle',
      });
    }
  }

  stopCamera() {
    this.tracker.stop();
    this.releaseStream();
    this.clearOverlay();
    this.features.reset();
    this.store.setState({
      cameraState: 'idle',
      cameraMessage: '摄像头未连接',
      handState: { left: false, right: false, count: 0 },
      gestureLabel: '等待摄像头',
      rightSpeed: 0,
      beatBpm: null,
      activeRules: '',
      leftPose: '',
      leftZone: null,
      armingRule: '',
      armingProgress: 0,
      conductedBeat: null,
      beatSize: null,
      standby: false,
    });
    this.trail = [];
    this.sides.reset();
    Object.values(this.ruleEngines).forEach((engine) => engine.reset());
    // Mid-performance the band keeps the tempo it was last given; a sudden jump
    // back to the written tempo would sound like a mistake.
    if (!this.transport.running) this.setParam('tempo', 1, { force: true });
  }

  releaseStream() {
    this.stream?.getTracks().forEach((track) => track.stop());
    this.stream = null;
    if (this.video) this.video.srcObject = null;
  }

  handleHandFrame(raw) {
    // The band is conducted with two hands doing different jobs, so which hand
    // is which must not flicker; the audio loops keep the tracker's own labels.
    const result = this.isBand ? this.sides.update(raw) : raw;
    const frame = this.features.update(result, { bandBpm: PROJECT.bpm * this.params.tempo });
    this.drawOverlay(result.hands, frame);
    const { params, intents, active, arming } = this.ruleEngine.evaluate(frame, this.params);
    Object.entries(params).forEach(([name, value]) => this.setParam(name, value));
    intents.forEach((intent) => this.scheduler.enqueue(intent));
    if (intents.length) this.syncPendingRules();
    if (this.isBand && frame.events.pulse) this.handlePulse(frame);

    const left = frame.hands.left.present;
    const right = frame.hands.right.present;
    const state = this.state;
    const update = {};

    if (state.handState.left !== left || state.handState.right !== right || state.handState.count !== frame.count) {
      update.handState = { left, right, count: frame.count };
    }
    update.gestureLabel = gestureLabelFor(left, right, state.engine);
    update.leftZone = left ? frame.hands.left.zone : null;
    if (right && this.isBand) {
      const [wrist, , , , , , , , , knuckle] = frame.hands.right.landmarks;
      const length = Math.hypot(wrist.x - knuckle.x, wrist.y - knuckle.y);
      // Hysteresis, so the hint does not blink at the threshold.
      update.tooClose = length > (state.tooClose ? 0.13 : 0.16);
    }
    update.armingRule = arming?.ruleId ?? '';
    update.armingProgress = arming ? Math.round(arming.progress * 10) / 10 : 0;
    update.leftPose = left ? frame.hands.left.pose : '';
    // Triggers are one-frame impulses; only continuous rules are shown as active.
    update.activeRules = active.filter((id) => !intents.some((intent) => intent.ruleId === id)).join(',');

    const { rightMotion, leftHeightSmoothed, pulseBpm, beatInBar, beatSize } = frame.features;
    const beatBpm = this.isBand ? pulseBpm : frame.features.beatBpm;
    update.conductedBeat = beatInBar;
    if (beatSize == null || state.beatSize == null || Math.abs(state.beatSize - beatSize) > 0.03) update.beatSize = beatSize;
    if (Math.abs(state.rightSpeed - rightMotion) > METER_UI_THRESHOLD || (rightMotion === 0 && state.rightSpeed !== 0)) {
      update.rightSpeed = rightMotion;
    }
    if (Math.abs(state.leftHeight - leftHeightSmoothed) > METER_UI_THRESHOLD) {
      update.leftHeight = leftHeightSmoothed;
    }
    update.beatBpm = beatBpm == null ? null : Math.round(beatBpm);

    if (result.timestamp - this.inferenceUiTick > 500) {
      update.inferenceMs = Math.round(result.inferenceMs);
      this.inferenceUiTick = result.timestamp;
    }

    this.store.setState(update);
  }

  drawOverlay(hands, frame) {
    const canvas = this.canvas;
    const video = this.video;
    if (!canvas || !video) return;

    const width = video.videoWidth || 640;
    const height = video.videoHeight || 360;
    if (canvas.width !== width || canvas.height !== height || !this.drawingUtils) {
      canvas.width = width;
      canvas.height = height;
      const context = canvas.getContext('2d');
      this.drawingUtils = context ? new DrawingUtils(context) : null;
    }

    const context = canvas.getContext('2d');
    context?.clearRect(0, 0, canvas.width, canvas.height);
    hands.forEach(({ landmarks, side }) => {
      const color = side === 'right' ? '#f0b84d' : '#78d7c7';
      this.drawingUtils?.drawConnectors(landmarks, HandLandmarker.HAND_CONNECTIONS, { color, lineWidth: 3 });
      this.drawingUtils?.drawLandmarks(landmarks, { color: '#f9f7ef', fillColor: color, lineWidth: 1, radius: 4 });
    });
    if (context && this.isBand) this.drawConducting(context, frame, canvas.width, canvas.height);
  }

  /**
   * What the tracker makes of the hands, drawn where they are: the path of the
   * beating hand with each ictus it counted, and where the left hand points.
   * The canvas is mirrored by CSS, so x is flipped back to camera space.
   */
  drawConducting(context, frame, width, height) {
    const { left, right } = frame.hands;
    if (right.present) {
      this.trail.push({ x: (1 - right.x) * width, y: right.y * height, pulse: frame.events.pulse, beat: frame.features.beatInBar });
      if (this.trail.length > TRAIL_LENGTH) this.trail.shift();
    } else {
      this.trail = [];
    }
    context.lineCap = 'round';
    this.trail.forEach((point, index) => {
      const age = (index + 1) / this.trail.length;
      const previous = this.trail[index - 1];
      if (previous) {
        context.strokeStyle = `rgba(232, 180, 90, ${age * 0.9})`;
        context.lineWidth = 2 + age * 7;
        context.beginPath();
        context.moveTo(previous.x, previous.y);
        context.lineTo(point.x, point.y);
        context.stroke();
      }
      if (point.pulse) {
        context.fillStyle = `rgba(255, 244, 214, ${0.35 + age * 0.65})`;
        context.beginPath();
        context.arc(point.x, point.y, point.beat === 1 ? 18 : 12, 0, Math.PI * 2);
        context.fill();
      }
    });
    if (left.present) {
      const cueing = left.pose !== 'open' && left.pose !== 'unknown';
      context.strokeStyle = cueing ? '#ff7a59' : 'rgba(241, 228, 200, 0.85)';
      context.lineWidth = cueing ? 6 : 3;
      context.beginPath();
      context.arc((1 - left.x) * width, left.y * height, cueing ? 34 : 26, 0, Math.PI * 2);
      context.stroke();
    }
  }

  clearOverlay() {
    const canvas = this.canvas;
    canvas?.getContext('2d')?.clearRect(0, 0, canvas.width, canvas.height);
  }

  // ── lifecycle & debug ─────────────────────────────────────────────────

  // ── recording a take ──────────────────────────────────────────────────

  /**
   * Record what is played, to keep it: the audio loops as a WAV, sample for
   * sample as heard; the big band as a MIDI file of every note it is sent.
   */
  async startTake() {
    if (this.take || this.takeStarting) return;
    this.takeStarting = true;
    try {
      if (this.isBand) {
        const midi = this.engines.midi;
        const startedAt = midi.now;
        const recording = createMidiRecording({
          startedAt,
          maxSeconds: MAX_TAKE_SECONDS,
          onLimit: () => this.store.setState({ audioNotice: `录音已满 ${MAX_TAKE_SECONDS / 60} 分钟，点「停止并下载」保存` }),
        });
        midi.tap = (bytes, time) => recording.add(bytes, time);
        this.take = { kind: 'midi', recording, seconds: () => Math.min(midi.now - startedAt, MAX_TAKE_SECONDS) };
      } else {
        const stems = this.engines.stems;
        await stems.ready();
        const audio = await startAudioRecording(stems.master, {
          maxSeconds: MAX_TAKE_SECONDS,
          onLimit: () => this.store.setState({ audioNotice: `录音已满 ${MAX_TAKE_SECONDS / 60} 分钟，点「停止并下载」保存` }),
        });
        this.take = { kind: 'wav', audio, seconds: () => audio.seconds };
      }
      this.takeTimer = setInterval(() => {
        if (this.take) this.store.setState({ takeSeconds: Math.floor(this.take.seconds()) });
      }, 250);
      this.store.setState({ takeRecording: true, takeSeconds: 0, audioNotice: '' });
    } catch (error) {
      console.error(error);
      this.store.setState({ audioNotice: '无法开始录制' });
    } finally {
      this.takeStarting = false;
    }
  }

  /** Stop recording. Resolves to { blob, extension } of the take, or null if nothing was recorded. */
  async stopTake() {
    const { take } = this;
    if (!take) return null;
    this.take = null;
    clearInterval(this.takeTimer);
    this.store.setState({ takeRecording: false, takeSeconds: 0 });
    if (take.kind === 'midi') {
      const midi = this.engines.midi;
      midi.tap = null;
      if (!take.recording.count) {
        this.store.setState({ audioNotice: '录制期间乐队没有演奏，没有录到内容' });
        return null;
      }
      return { blob: new Blob([take.recording.toFile(midi.now)], { type: 'audio/midi' }), extension: 'mid' };
    }
    const data = await take.audio.stop();
    return { blob: new Blob([encodeWav(data)], { type: 'audio/wav' }), extension: 'wav' };
  }

  debugSnapshot() {
    const now = this.renderer.now;
    return {
      now,
      transport: {
        running: this.transport.running,
        position: this.transport.advance(now),
        tempo: this.transport.tempo,
        bbt: this.transport.bbt(now),
      },
      renderer: this.renderer.debugSnapshot(),
      band: { ...this.band, levels: levelsOf(this.band) },
      cadenza: this.cadenza && { ...this.cadenza, guide: undefined, score: this.cadenza.guide.scorer.score, verdicts: this.cadenza.guide.verdicts },
      pendingIntents: this.scheduler.pendingCount(),
      trackerBackend: this.tracker.backend,
    };
  }

  /**
   * Record what the camera sees of the hands, for tuning the recognisers
   * against real conducting. Second call stops and returns the frames.
   */
  toggleRecording() {
    if (!this.state.recording) {
      this.tracker.startRecording();
      this.store.setState({ recording: true });
      return null;
    }
    this.store.setState({ recording: false });
    return this.tracker.stopRecording();
  }

  /** Idempotent; the session can be used again afterwards (React StrictMode). */
  dispose() {
    this.cancelCutoff();
    if (this.take) {
      clearInterval(this.takeTimer);
      this.engines.midi.tap = null;
      void this.take.audio?.stop();
      this.take = null;
    }
    this.tracker.dispose();
    this.releaseStream();
    this.scheduler.dispose();
    this.stopPlayheadLoop();
    this.transport.stop(this.renderer.now);
    Object.values(this.engines).forEach((renderer) => void renderer.dispose());
    this.features.reset();
    Object.values(this.ruleEngines).forEach((engine) => engine.reset());
    // The engine resets to stems: MIDI access is requested again on demand.
    const { volume } = this.state;
    this.store.setState({ ...initialState(), volume });
    this.band = initialBand();
    this.cadenza = null;
    this.cadenzaAt = null;
    this.cadenzaReturn = null;
    this.requestedTier = this.band.tier;
    this.params.energy = PARAMS.energy.initial;
    this.applyBand();
    this.params.tempo = PARAMS.tempo.initial;
    this.transport.setTempo(PARAMS.tempo.initial, 0);
    this.engines.stems.tempo = PARAMS.tempo.initial;
  }
}
