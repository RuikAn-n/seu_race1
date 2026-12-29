import { DrawingUtils, HandLandmarker } from '@mediapipe/tasks-vision';
import { CONDUCTING, HAND_TRACKING, LOOP_SECONDS, PARAMS, PROJECT, TRACKS } from '../config/project.js';
import { BIG_BAND_PARTS, BIG_BAND_SECTIONS, DRUM_CHANNEL, MAX_LEVEL, SWING_BPM, TIERS, tierFor } from '../config/bigBand.js';
import { createFeatureExtractor } from '../features/handFeatures.js';
import { createSideStabiliser } from '../features/handSides.js';
import { createParticipants, guestLevelFor } from '../features/participants.js';
import { HandTracker } from '../input/HandTracker.js';
import { clamp } from '../lib/math.js';
import { createStore } from '../lib/store.js';
import { startAudioRecording } from '../export/AudioRecorder.js';
import { createMidiRecording } from '../export/midiRecording.js';
import { encodeWav } from '../export/wav.js';
import { isVirtualMidiSynth } from '../config/generalMidi.js';
import { MidiRenderer, pickPort } from '../renderers/MidiRenderer.js';
import { StemRenderer } from '../renderers/StemRenderer.js';
import { createRuleEngine, validateRules } from '../rules/ruleEngine.js';
import { PRESET_BY_ENGINE } from '../rules/presets.js';
import { Scheduler } from '../scheduler/Scheduler.js';
import { BAND_EVENTS, CHORUS_BEATS, DRUM, SWING, variantOf } from '../score/bigBandScore.js';
import { AMPLE_BASS } from '../score/ampleBass.js';
import { BandReactions, HORNS, cuePosition, guestLevels } from './BandReactions.js';
import { performanceControls } from '../score/dynamics.js';
import { liveMix } from '../score/mix.js';
import { KEYS, SCENES, keyById, nextKey } from '../score/form.js';
import { secondsPerBeat } from '../transport/musicalTime.js';
import { Transport } from '../transport/Transport.js';
import { CadenzaController, initialCadenzaState } from './CadenzaController.js';

const START_LEAD_SECONDS = 0.03;
const JOIN_LEAD_SECONDS = 0.02;
const PLAYHEAD_UI_INTERVAL_MS = 40;
const TRAIL_LENGTH = 26;
const PARAM_UI_THRESHOLD = 0.006;
const METER_UI_THRESHOLD = 0.008;
/** Longest take kept in memory (seconds). */
const MAX_TAKE_SECONDS = 300;

const SECTION_IDS = BIG_BAND_SECTIONS.map((section) => section.id);
const SPB = secondsPerBeat(PROJECT.bpm);
const tempoFor = (engine) => engine === 'midi' ? SWING_BPM / PROJECT.bpm : PARAMS.tempo.initial;

const initialBand = () => ({ scene: SCENES[0].id, tier: tierFor(PARAMS.energy.initial, null), pins: {}, key: KEYS[0].id, guest: null });
const isKeyChange = (action) => action.type === 'setKey' || action.type === 'nextKey';
/** The key the band will be in once the key changes still waiting have happened, or null if none wait. */
const pendingKeyOf = (key, actions) => {
  const changes = actions.filter(isKeyChange);
  if (!changes.length) return null;
  return changes.reduce((current, action) => (action.type === 'setKey' ? keyById(action.key).id : nextKey(current)), key);
};
export const GUEST_SECTIONS = HORNS;
const GUEST_JOIN_LEVEL = 2;
const GUEST_HOLD_MS = 260;
const guestHold = (level) => level === 0 ? 180 : GUEST_HOLD_MS;
const GUEST_FOCUS = { point: 'saxes', two: 'trumpets', three: 'trombones' };
const guestLead = (scene, focus) => scene === 'S' && focus === 'saxes' ? 'trombones' : focus;
// At a shared downbeat, select the harmony and instrumentation before
// writing a cue for either conductor. A cue in the old scene would be lost.
const DOWNBEAT_PRIORITY = {
  endCadenza: 5, setKey: 4, nextKey: 4, setScene: 4, startCadenza: 3,
  setTier: 2, releaseAll: 2, guestJoin: 1, guestLevel: 1, guestLeave: 1,
};
const levelsOf = ({ tier, pins, guest, scene }) => ({
  ...TIERS[tier].levels, ...pins, ...(guest ? guestLevels({ ...guest, focus: guestLead(scene, guest.focus) }) : {}),
});

const initialState = () => ({
  engine: 'stems',
  // ── big band ──
  energy: PARAMS.energy.initial,
  tier: initialBand().tier,
  pendingTier: null,
  scene: initialBand().scene,
  pendingScene: null,
  key: initialBand().key,
  pendingKey: null,
  people: 1,
  guest: null,
  guestPreview: null,
  sounding: {},
  exchange: null,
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
  windowsBand: false,
  latencyMs: 0,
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
  // ── cadenza (CadenzaController.js) ──
  ...initialCadenzaState(),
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
 * own. A cue lands on the next available swing subdivision. Changes to the
 * whole band are shared on a beat, bar or four-bar phrase.
 *
 * React only reads `session.store` and calls the public commands below.
 */
export class ConductorSession {
  constructor() {
    this.store = createStore(initialState());
    this.params = Object.fromEntries(Object.entries(PARAMS).map(([name, spec]) => [name, spec.initial]));
    this.band = initialBand();
    /** The cadenza: allowing it, playing it with the soloist, scoring it. */
    this.cadenzas = new CadenzaController(this);
    this.reactions = new BandReactions(this);
    this.requestedTier = this.band.tier;

    this.transport = new Transport(PROJECT, LOOP_SECONDS);
    this.engines = {
      stems: new StemRenderer({ tracks: TRACKS, loopSeconds: LOOP_SECONDS }),
      midi: new MidiRenderer({
        sections: BIG_BAND_SECTIONS,
        events: BAND_EVENTS,
        instruments: { bass: AMPLE_BASS },
        onAttack: (event) => this.reactions.attack(event),
        lookAhead: 0.055,
        intervalMs: 15,
        controls: performanceControls(BAND_EVENTS),
        mix: liveMix(BAND_EVENTS),
        transport: this.transport,
        secondsPerBeat: SPB,
        loopSeconds: LOOP_BY_ENGINE.midi,
        ranges: Object.fromEntries(BIG_BAND_PARTS.map(({ channel, range }) => [channel, range])),
        unpitched: [DRUM_CHANNEL],
      }),
    };
    this.renderer.setVolume(this.params.volume);
    this.engines.midi.onPortsChanged = () => this.syncMidiPorts();
    this.scheduler = new Scheduler({
      transport: this.transport,
      project: { ...PROJECT, swing: SWING },
      lookAhead: 0.12,
      now: () => this.renderer.now,
      dispatch: (intent, when) => this.executeIntent(intent, when),
      priority: (intent) => DOWNBEAT_PRIORITY[intent.actions[0]?.type] ?? 0,
    });

    this.engines.midi.beforePump = (now) => {
      this.transport.advance(now);
      this.scheduler.tick();
      this.cadenzas.update(now);
    };

    const tracks = [...TRACKS, ...BIG_BAND_SECTIONS].map((track) => track.id);
    this.ruleEngines = Object.fromEntries(Object.entries(PRESET_BY_ENGINE).map(([engine, preset]) =>
      [engine, createRuleEngine(validateRules(preset.rules, { params: PARAMS, tracks }))]));
    this.applyBand();
    this.features = createFeatureExtractor();
    this.sides = createSideStabiliser();
    /** Who is in the picture: the conductor, and maybe a guest leading the horns. */
    this.participants = createParticipants();
    this.guestAsk = null;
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
    // Identifies a single start, from the first load through the last track rejoin.
    this.playbackRun = null;
    /** A final cut-off waiting for the end of its bar (setTimeout id), or null. */
    this.cutoffTimer = null;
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

  /** Both band modes share the score and transport. Only their outputs differ. */
  async setEngine(engine, windowsBand = false) {
    const sameEngine = engine === this.state.engine && windowsBand === this.state.windowsBand;
    if (this.state.midiConnecting || (sameEngine && (!this.isBand || this.state.midiPortId))) return;
    if (this.take || this.takeStarting) {
      this.store.setState({ audioNotice: '正在录制，请先停止录制再切换音源' });
      return;
    }
    const midi = this.engines.midi;
    let id;
    if (engine === 'midi') {
      this.store.setState({ midiConnecting: true, audioNotice: '' });
      try {
        if (MidiRenderer.supported) await midi.connect(false);
      } catch {
        if (!windowsBand) {
          this.store.setState({ midiConnecting: false, audioNotice: 'MIDI 访问被拒绝，请允许 MIDI 权限或改用本机合成' });
          return;
        }
        // The local synthesizer requires no system MIDI.
      }
      const ports = midi.listPorts();
      id = windowsBand
        ? ports.find(isVirtualMidiSynth)?.id ?? midi.local.id
        : pickPort(ports.filter((port) => !isVirtualMidiSynth(port)))?.id;
      if (!id) {
        this.store.setState({ midiConnecting: false, audioNotice: '没有可用的 MIDI 端口，请先启用 IAC 驱动程序。可改用 Windows 大乐队' });
        return;
      }
      if (id === midi.local.id && !(await this.prepareLocal())) return;
    }
    if (this.playbackRun) this.stopPlayback(false);
    this.playbackRun = null;
    if (engine === 'midi') midi.selectPort(id, windowsBand, this.savedLatency(id));
    else if (midi.portId) midi.selectPort(null, false);
    this.ruleEngine.reset();
    this.participants.reset();
    this.sides.reset();
    this.features.reset();
    this.guestAsk = null;
    this.band.guest = null;
    this.reactions.reset();
    this.applyBand();
    const tracks = engine === 'midi' ? BIG_BAND_SECTIONS : TRACKS;
    this.transport.setDuration(LOOP_BY_ENGINE[engine]);
    this.store.setState({
      engine,
      windowsBand,
      midiConnecting: false,
      midiPortId: midi.portId,
      midiPorts: this.availablePorts(windowsBand),
      latencyMs: Math.round(midi.latency * 1000),
      tracks,
      people: 1,
      guestPreview: null,
      sounding: {},
      exchange: null,
      armingRule: '',
      armingProgress: 0,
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
      randomCadenzaPending: false,
      cadenzaPhase: 'off',
      cadenzaBarsToGo: null,
      cadenzaResult: null,
    });
    this.renderer.setVolume(this.params.volume);
    this.setParam('tempo', tempoFor(engine), { force: true });
  }

  savedLatency(id) {
    try { return Number(localStorage.getItem('band.latency.' + id)) || 0; } catch { return 0; }
  }

  setLatency(ms) {
    if (!this.state.windowsBand || this.playbackRun || this.take) return;
    const midi = this.engines.midi;
    midi.setLatency(ms);
    const latencyMs = Math.round(midi.latency * 1000);
    this.store.setState({ latencyMs });
    try { localStorage.setItem('band.latency.' + midi.portId, String(latencyMs)); } catch { /* private mode */ }
  }

  availablePorts(windowsBand) {
    const midi = this.engines.midi;
    return windowsBand ? [...midi.listPorts(), { id: midi.local.id, name: midi.local.name }] : midi.listPorts();
  }

  async prepareLocal() {
    this.store.setState({ midiConnecting: true, audioNotice: '正在加载 GeneralUser GS…' });
    try {
      await this.engines.midi.local.prepare();
      return true;
    } catch (error) {
      console.error(error);
      this.store.setState({ midiConnecting: false, audioNotice: '本机音色加载失败，请确认 bank 文件夹完整。源码运行请先执行 npm run prepare:windows' });
      return false;
    }
  }

  async selectMidiPort(id) {
    if (this.take || this.takeStarting || this.state.midiConnecting) return;
    const midi = this.engines.midi;
    if (id === midi.local.id && !(await this.prepareLocal())) return;
    if (this.isBand && this.playbackRun) this.stopPlayback(false);
    midi.selectPort(id, this.state.windowsBand, this.savedLatency(id));
    this.store.setState({ midiConnecting: false, audioNotice: '', latencyMs: Math.round(midi.latency * 1000) });
    this.syncMidiPorts();
  }

  syncMidiPorts() {
    const midi = this.engines.midi;
    this.store.setState({ midiPorts: this.availablePorts(this.state.windowsBand), midiPortId: midi.portId });
    if (this.state.engine === 'midi' && !midi.portId) {
      if (this.playbackRun) this.stopPlayback(false);
      this.store.setState({ audioNotice: 'MIDI 端口已断开，请重新选择' });
    }
  }

  // ── parameters ────────────────────────────────────────────────────────

  setParam(name, value, { force = false } = {}) {
    const spec = PARAMS[name];
    if (!spec) return;
    let next = clamp(value, spec.min, spec.max);
    // Under a cadenza the conductor's tempo is a request: the guide keeps the band near the soloist.
    if (name === 'tempo') {
      // The alto ritardando reaches 60 BPM, below the normal conducting floor.
      const now = this.renderer.now;
      // Hand frames can precede the next MIDI tick. Measure remaining
      // beats and seconds on the same clock for the rubato handback.
      const followingSolo = this.cadenzas.run || this.cadenzas.ramp;
      if (followingSolo) this.transport.advance(now);
      const floor = followingSolo ? 0.55 : spec.min;
      next = clamp(this.cadenzas.govern(next, now), floor, spec.max);
      this.transport.setTempo(next, now);
      this.renderer.setTempo(next);
    }
    this.params[name] = next;

    if (name === 'volume') {
      this.renderer.setVolume(next);
    } else if (name === 'energy') {
      this.requestTier(tierFor(next, this.requestedTier), !force);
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
    const soloist = this.cadenzas.soloistSection;
    SECTION_IDS.forEach((id) => {
      // While the soloist plays, its section is the soloist's, whatever the band does.
      const variant = id === soloist ? null : variantOf(this.band.scene, levels[id]);
      this.engines.midi.setVariant(id, variant, when);
    });
    this.engines.midi.setTranspose(keyById(this.band.key).semitones, when);
    const guest = this.band.guest && {
      ...this.band.guest, lead: guestLead(this.band.scene, this.band.guest.focus),
      sections: GUEST_SECTIONS.filter((id) => id !== soloist),
    };
    this.store.setState({ levels, pins: this.band.pins, tier: this.band.tier, scene: this.band.scene, key: this.band.key, guest });
  }

  /** Hand height changes the texture on the next beat. A manually chosen
   * tier still gets a full bar-line setup, as on the original ladder. */
  requestTier(tier, gesture = false) {
    if (tier === this.requestedTier) return;
    const rising = tier > this.band.tier;
    this.requestedTier = tier;
    this.scheduler.cancel('tier');
    this.engines.midi.cancelFigures(({ source }) => source === 'tier');
    if (tier !== this.band.tier || !gesture) {
      const intent = { ruleId: 'tier', quantize: 'bar', actions: [{ type: 'setTier', tier, gesture }] };
      const arrival = gesture && this.transport.running
        ? this.scheduler.enqueueAt(intent, cuePosition(this.engines.midi, 'beat'))
        : this.scheduler.enqueue(intent);
      if (rising && !gesture && arrival != null) this.announceArrival(arrival, tier, 'tier');
    }
    this.syncPendingRules();
  }

  setTierManual(tier) {
    this.setParam('energy', (tier + 0.5) / TIERS.length, { force: true });
  }

  /** The drummer hears a lift coming: a fill into the bar line and a crash on it. */
  announceArrival(arrival, tier, source = 'key') {
    const midi = this.engines.midi;
    if (!this.isBand || !this.transport.running || this.cadenzas.active || levelsOf(this.band).drums === 0) return;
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
      sectionId: 'drums', source, kind: 'fill',
    }));
    // The fill takes over the drummer's hands. Keep the feet marking time
    // until the accented kick on arrival. Include the score's small timing offsets.
    midi.scheduleOneShots(notes, {
      sectionId: 'drums', source, kind: 'fill',
      from: notes[0].at - 0.01 * SPB,
      until: arrival + 0.01 * SPB,
      keep: (note, at) => note === DRUM.hatFoot || (note === DRUM.kick && at < arrival - 0.01 * SPB),
    });
  }

  /**
   * Put one section on a passage of the conductor's choosing (0 = rest). It
   * stays there, whatever the rest of the band does, until it is released.
   */
  setSectionLevel(sectionId, level) {
    if (!SECTION_IDS.includes(sectionId)) return;
    this.enqueue({
      ruleId: `manual-${sectionId}`,
      quantize: 'swing',
      actions: [{ type: 'setLevel', track: sectionId, level: clamp(Math.round(level), 0, MAX_LEVEL) }],
    });
    this.syncPendingRules();
  }

  /** Hand a section back to the band: it follows the tiers again. */
  releaseSection(sectionId) {
    this.enqueue({ ruleId: `manual-${sectionId}`, quantize: 'swing', actions: [{ type: 'releaseLevel', track: sectionId }] });
    this.syncPendingRules();
  }

  setScene(scene) {
    if (!SCENES.some(({ id }) => id === scene) || this.cadenzas.active) return;
    this.enqueue({ ruleId: `scene-${scene}`, quantize: 'phrase', actions: [{ type: 'setScene', scene }] });
    this.syncPendingRules();
  }

  /** Change key ('D' | 'Eb') at the next four-bar phrase. */
  setKey(key) {
    if (!KEYS.some(({ id }) => id === key) || this.cadenzas.active) return;
    this.enqueue({ ruleId: `key-${key}`, quantize: 'phrase', actions: [{ type: 'setKey', key }] });
    this.syncPendingRules();
  }

  /**
   * Book an intent; a key change gets the drummer's fill into it, like a lift
   * in tier, so the band hears it coming.
   */
  enqueue(intent) {
    const stop = intent.actions.find(({ type }) => type === 'stopPlayback');
    if (stop && this.isBand && this.transport.running) {
      const arrival = cuePosition(this.engines.midi, 'bar');
      if (this.cadenzas.refuses(stop)) return null;
      if (this.engines.midi.cutoffAt !== Infinity) return null;
      // A pending solo stays armed for the next take. A solo that already
      // owns the stage has refused the cut above.
      if (this.cadenzas.at != null) this.cadenzas.abort({ ending: true });
      this.reactions.close(arrival);
      return this.scheduler.enqueueAt(intent, arrival);
    }
    const section = intent.actions.find(({ type }) => type === 'setLevel' || type === 'releaseLevel')?.track;
    const target = intent.quantize === 'swing' && this.isBand && this.transport.running
      ? cuePosition(this.engines.midi) : undefined;
    if (section) {
      if (this.cadenzas.blocksCue(section, target)) {
        this.store.setState({ audioNotice: '独奏进行中，乐队在换气处回应' });
        return null;
      }
      if ((this.band.guest || this.guestAsk) && HORNS.includes(section)) {
        this.store.setState({ audioNotice: '管乐三组现在由第二位指挥带领，等第二位指挥离开后再提示' });
        return null;
      }
      this.scheduler.cancelWhere((pending) => pending.actions.some((action) =>
        action.track === section && ['setLevel', 'releaseLevel'].includes(action.type)));
    }
    if (intent.actions.some((a) => a.type === 'setScene')) {
      this.scheduler.cancelWhere((pending) => pending.actions.some((a) => a.type === 'setScene'));
    }
    if (target != null) return this.scheduler.enqueueAt(intent, target);
    const arrival = this.scheduler.enqueue(intent);
    if (arrival != null && intent.actions.some(isKeyChange) && !this.cadenzas.active) this.announceArrival(arrival, this.band.tier);
    return arrival;
  }

  // ── big band: a second player ──────────────────────────────────────────

  /** A single pending ownership change prevents a level or a fist from
   * racing ahead of the join, or sounding after the guest has left. */
  scheduleGuest(guest) {
    this.scheduler.cancelWhere(({ ruleId }) => ruleId?.startsWith('guest-'));
    if (guest) {
      this.scheduler.cancelWhere(({ actions }) => actions.some((a) => HORNS.includes(a.track)));
    }
    const type = !guest ? 'guestLeave' : this.band.guest ? 'guestLevel' : 'guestJoin';
    if (guest || this.band.guest) {
      const ruleId = { guestJoin: 'guest-join', guestLevel: 'guest-level', guestLeave: 'guest-leave' }[type];
      this.enqueue({ ruleId, quantize: 'swing', actions: [{ type, ...guest }] });
    }
    this.syncPendingRules();
  }

  followGuest({ joined, left, guest }, time) {
    if (left) {
      this.guestAsk = null;
      this.scheduleGuest(null);
      return;
    }
    if (!guest?.present) {
      if (this.guestAsk) this.guestAsk.target = null;
      return;
    }
    const ask = this.guestAsk;
    if (!joined && !ask) return;
    const level = guestLevelFor(guest, ask?.level ?? GUEST_JOIN_LEVEL);
    const focus = GUEST_FOCUS[guest.pose] ?? null;
    if (joined) {
      this.guestAsk = { level, focus, target: null };
      this.scheduleGuest({ level, focus });
    } else if (level === ask.level && focus === ask.focus) {
      ask.target = null;
    } else if (ask.target?.level !== level || ask.target.focus !== focus) {
      ask.target = { level, focus, since: time };
    } else if (time - ask.target.since >= guestHold(level)) {
      this.guestAsk = { level, focus, target: null };
      this.scheduleGuest({ level, focus });
    }
  }

  // ── big band: the cadenza (CadenzaController.js) ──────────────────────

  /** Allow the cadenza at the top of the next chorus, or call off one still waiting. */
  setCadenzaAllowed(allowed) {
    this.cadenzas.setAllowed(allowed);
  }

  setRandomCadenzas(enabled) {
    this.cadenzas.setRandom(enabled);
  }

  /** Who plays the cadenza: 'piano' | 'sax'. */
  setCadenzaSoloist(id) {
    this.cadenzas.setSoloist(id);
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
    if (this.playbackRun) this.stopPlayback(true);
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

    if (!this.transport.running) return;
    this.reactions.pulse(frame.features, now);
    // Keep accents responsive, but don't phase-correct a deliberate ritardando
    // or accelerando against a still-steady conducting hand.
    if (!pulseBpm || this.cadenzas.ramp || (this.cadenzas.run && this.state.cadenzaBeat < 1)) return;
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
    if (this.state.midiConnecting || this.playbackRun || !this.state.selectedTrackIds.length) return;
    const renderer = this.renderer;
    const run = Symbol('playback');
    this.playbackRun = run;
    // A cut-off asked of an earlier performance must not end this one.
    this.cancelCutoff();
    if (fromTop) this.transport.stop(renderer.now, true);
    this.store.setState({ audioNotice: this.isBand ? '' : '正在解析音轨…', standby: false });
    try {
      await renderer.ready();
      if (this.playbackRun !== run) return;
      const trackIds = this.state.selectedTrackIds;
      await Promise.all(trackIds.map((id) => renderer.load(id)));
      if (this.playbackRun !== run) return;

      const now = renderer.now;
      const when = Math.max(requested ?? 0, now + START_LEAD_SECONDS, renderer.earliestStart ?? 0);
      const position = this.transport.start(now, when);
      trackIds.forEach((id) => renderer.start(id, position, when));

      this.startPlayheadLoop();
      this.store.setState({
        isPlaying: true,
        audioNotice: '',
        activeTrackIds: renderer.activeTrackIds(),
      });
      if (this.isBand) this.cadenzas.queue();
    } catch (error) {
      if (this.playbackRun !== run) return;
      this.playbackRun = null;
      console.error(error);
      this.transport.stop(renderer.now);
      renderer.stopAll({ immediate: true });
      this.stopPlayheadLoop();
      this.store.setState({ isPlaying: false, audioNotice: this.state.engine === 'midi' ? 'MIDI 端口不可用，请检查连接' : '音轨加载失败，请检查本地音频文件', activeTrackIds: [] });
    }
  }

  stopPlayback(resetPosition = false) {
    this.playbackRun = null;
    this.cancelCutoff();
    // Before the flush: a cadenza still waiting must not start now.
    this.cadenzas.abort();
    const position = this.transport.stop(this.renderer.now, resetPosition);
    this.scheduler.flush();
    this.stopPlayheadLoop();
    this.renderer.stopAll();
    this.reactions.reset();
    this.store.setState({
      sounding: {}, exchange: null,
      isPlaying: false,
      playhead: clamp(position / this.transport.duration, 0, 1),
      activeTrackIds: [],
      ...this.barBeat(position),
    });
    // With no camera there is nobody left to give a tempo: the next start is at
    // the written tempo, not at whatever the last conductor left behind.
    if (this.state.cameraState !== 'ready') this.setParam('tempo', tempoFor(this.state.engine), { force: true });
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
        const elapsed = this.transport.advance(this.renderer.now);
        const position = this.isBand ? this.renderer.scorePosition(this.transport.absolute) : elapsed;
        this.store.setState({ playhead: clamp(position / this.transport.duration, 0, 1), ...this.barBeat(position) });
        if (this.isBand) {
          this.reactions.update(this.renderer.now);
        }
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

    if (this.playbackRun && !this.state.isPlaying) {
      // Rebuild the wait list immediately. StemRenderer reuses pending requests and
      // decoded buffers, so an unselected track can neither delay nor fail this start.
      this.playbackRun = null;
      if (nextSelected.length) return this.startPlayback();
      return;
    }

    if (!enabled) {
      this.renderer.stop(trackId, { when });
      if (nextSelected.length === 0 && this.state.isPlaying) this.stopPlayback(false);
      else this.store.setState({ activeTrackIds: this.renderer.activeTrackIds() });
      return;
    }

    if (!this.state.isPlaying) return;

    const run = this.playbackRun;
    const renderer = this.renderer;
    const stillWanted = () => this.playbackRun === run && this.state.selectedTrackIds.includes(trackId);
    const needsLoad = !renderer.isLoaded(trackId);
    if (needsLoad) this.store.setState({ audioNotice: '正在载入音轨…' });
    try {
      await renderer.ready();
      if (!stillWanted()) return;
      await renderer.load(trackId);
      if (!stillWanted() || renderer.activeTrackIds().includes(trackId)) return;

      const now = renderer.now;
      const joinAt = Math.max(when ?? 0, now + JOIN_LEAD_SECONDS);
      renderer.start(trackId, this.transport.positionAt(joinAt, now), joinAt);
      this.store.setState({ audioNotice: '', activeTrackIds: renderer.activeTrackIds() });
    } catch (error) {
      if (!stillWanted()) return;
      console.error(error);
      this.store.setState({ audioNotice: '音轨加载失败，请检查本地音频文件' });
    }
  }

  // ── rule intents ──────────────────────────────────────────────────────

  executeIntent(intent, when) {
    intent.actions.forEach((action) => {
      // The cadenza, once begun, is played to the end.
      if (this.cadenzas.refuses(action)) return;
      // The horns are the guest's while there is one: the conductor's cues for them wait.
      if (this.band.guest && (action.type === 'setLevel' || action.type === 'releaseLevel') && GUEST_SECTIONS.includes(action.track)) {
        this.store.setState({ audioNotice: '管乐三组现在由第二位指挥带领，等第二位指挥离开后再提示' });
        return;
      }
      switch (action.type) {
        case 'startCadenza':
          this.cadenzas.begin(action.at, when);
          break;
        case 'endCadenza':
          this.cadenzas.end(when);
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
          this.reactions.cue(action.track, when);
          break;
        case 'releaseLevel': {
          this.engines.midi.cancelFigures((item) => item.kind !== 'ending'
            && (item.sectionId === action.track || item.respondsTo === action.track),
            this.engines.midi.absoluteAt(when) - 0.002);
          const { [action.track]: released, ...pins } = this.band.pins;
          this.band.pins = pins;
          this.applyBand(when);
          break;
        }
        case 'setTier':
          this.band.tier = action.tier;
          // Taking the whole band to a whisper or to the shout takes everyone along.
          if (!action.gesture && (action.tier === 0 || action.tier === TIERS.length - 1)) this.band.pins = {};
          this.applyBand(when);
          if (action.gesture && !this.cadenzas.soloistSection) {
            const lead = this.band.guest ? 'drums' : action.tier >= 2 ? 'trumpets' : 'saxes';
            if (this.band.pins[lead] == null) this.reactions.cue(lead, when);
          }
          break;
        case 'setScene':
          this.band.scene = action.scene;
          this.applyBand(when);
          break;
        case 'setKey':
          this.band.key = keyById(action.key).id;
          this.applyBand(when);
          break;
        case 'nextKey':
          this.band.key = nextKey(this.band.key);
          this.applyBand(when);
          break;
        case 'guestJoin':
        case 'guestLevel': {
          const focus = action.focus ?? null;
          const level = action.level ?? GUEST_JOIN_LEVEL;
          this.engines.midi.cancelFigures((item) => HORNS.includes(item.sectionId) && item.kind !== 'ending',
            this.engines.midi.absoluteAt(when) - 0.002);
          this.band.guest = { level, focus };
          this.applyBand(when);
          // When the first alto has the floor, its guest cue summons a
          // low brass reply. The guest's choice survives the return.
          const lead = this.state.guest.lead ?? (['B', 'S'].includes(this.band.scene) ? 'trombones' : 'trumpets');
          if (level) this.reactions.cue(lead, when, 'guest');
          break;
        }
        case 'guestLeave':
          this.engines.midi.cancelFigures((item) => item.source === 'guest', this.engines.midi.absoluteAt(when) - 0.002);
          this.band.guest = null;
          this.applyBand(when);
          if (this.state.audioNotice.startsWith('管乐三组')) this.store.setState({ audioNotice: '' });
          break;
        case 'releaseAll':
          this.engines.midi.cancelFigures((item) => item.source === 'conductor', this.engines.midi.absoluteAt(when) - 0.002);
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
      if (action.type === 'guestJoin' || action.type === 'guestLevel') {
        Object.assign(pendingLevels, guestLevels({ level: action.level ?? GUEST_JOIN_LEVEL, focus: guestLead(this.band.scene, action.focus) }));
      }
      if (action.type === 'guestLeave') {
        GUEST_SECTIONS.forEach((id) => { pendingLevels[id] = this.band.pins[id] ?? TIERS[this.band.tier].levels[id]; });
      }
    });
    const same = JSON.stringify(pendingLevels) === JSON.stringify(this.state.pendingLevels);
    this.store.setState({
      pendingRules: [...new Set(pending)].join(','),
      pendingTier: last('setTier')?.tier ?? null,
      pendingScene: last('setScene')?.scene ?? null,
      pendingKey: pendingKeyOf(this.band.key, actions),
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
    this.participants.reset();
    if (this.band.guest || this.guestAsk) this.scheduleGuest(null);
    this.guestAsk = null;
    this.store.setState({ people: 1, guestPreview: null });
    Object.values(this.ruleEngines).forEach((engine) => engine.reset());
    // Mid-performance the band keeps the tempo it was last given; a sudden jump
    // back to the written tempo would sound like a mistake.
    if (!this.transport.running) this.setParam('tempo', tempoFor(this.state.engine), { force: true });
  }

  releaseStream() {
    this.stream?.getTracks().forEach((track) => track.stop());
    this.stream = null;
    if (this.video) this.video.srcObject = null;
  }

  handleHandFrame(raw) {
    // Only the conductor's hands conduct; a guest beside them is followed apart.
    const people = this.participants.update(raw);
    // The band is conducted with two hands doing different jobs, so which hand
    // is which must not flicker; the audio loops keep the tracker's own labels.
    const result = this.isBand ? this.sides.update(people.frame) : people.frame;
    const frame = this.features.update(result, { bandBpm: PROJECT.bpm * this.params.tempo });
    this.drawOverlay(result.hands, frame, people.guest?.hands ?? []);
    if (this.isBand) this.followGuest(people, raw.timestamp);
    // Smooth new hand beats against the destination, not the partly restored
    // tempo, or each camera frame would pull the ramp back toward its start.
    const ramp = this.cadenzas.ramp;
    const controls = ramp && !ramp.entering ? { ...this.params, tempo: ramp.to } : this.params;
    const { params, intents, active, arming } = this.ruleEngine.evaluate(frame, controls);
    Object.entries(params).forEach(([name, value]) => this.setParam(name, value));
    intents.forEach((intent) => this.enqueue(intent));
    if (intents.length) this.syncPendingRules();
    if (this.isBand && frame.events.pulse) this.handlePulse(frame);

    const left = frame.hands.left.present;
    const right = frame.hands.right.present;
    const state = this.state;
    const update = {};

    if (state.handState.left !== left || state.handState.right !== right || state.handState.count !== raw.hands.length) {
      update.handState = { left, right, count: raw.hands.length };
    }
    if (state.people !== people.people) update.people = people.people;
    const preview = this.guestAsk?.target;
    if (preview) {
      const progress = Math.round(10 * (raw.timestamp - preview.since) / guestHold(preview.level)) / 10;
      update.guestPreview = { level: preview.level, lead: guestLead(this.band.scene, preview.focus), progress };
    } else if (state.guestPreview) update.guestPreview = null;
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

  drawOverlay(hands, frame, guestHands = []) {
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
    guestHands.forEach(({ landmarks }) => {
      this.drawingUtils?.drawConnectors(landmarks, HandLandmarker.HAND_CONNECTIONS, { color: '#ff8e76', lineWidth: 3 });
      this.drawingUtils?.drawLandmarks(landmarks, { color: '#f9f7ef', fillColor: '#ff8e76', lineWidth: 1, radius: 4 });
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
    if (this.take || this.takeStarting || this.state.midiConnecting) return;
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
        for (const msg of midi.recordingSetup()) recording.add(msg, startedAt);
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
      cadenza: this.cadenzas.snapshot(),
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
    this.playbackRun = null;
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
    this.cadenzas.reset();
    this.reactions.reset();
    this.participants.reset();
    this.guestAsk = null;
    this.requestedTier = this.band.tier;
    this.params.energy = PARAMS.energy.initial;
    this.applyBand();
    this.params.tempo = PARAMS.tempo.initial;
    this.transport.setTempo(PARAMS.tempo.initial, 0);
    this.engines.stems.tempo = PARAMS.tempo.initial;
  }
}
